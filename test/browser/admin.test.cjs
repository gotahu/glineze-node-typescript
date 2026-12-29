const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const { chromium } = require('playwright-core');

Object.assign(globalThis.process.env, {
  DISCORD_BOT_TOKEN: 'test-only-token',
  NOTION_TOKEN: 'test-only-token',
  NOTION_CONFIGURATION_DATABASEID: 'test-database',
  ADMIN_ENABLED: 'false',
  SESAME_ENABLED: 'false',
  NOTION_AUTOMATION_ENABLED: 'false',
});

const { createAdminRouter } = require('../../dist/services/admin/adminRouter.js');
const { AdminOperationError } = require('../../dist/services/admin/adminConsoleService.js');

async function createSubject(t, { javaScriptEnabled = true } = {}) {
  const values = {
    countdown_title: '演奏会',
    countdown_message: '{{title}}まで{days}日',
    countdown_channelid: '123456789012345678',
    practice_databaseid: '11111111111111111111111111111111',
    sesame_enabled: 'false',
  };
  const operations = [];
  const template = { pageId: 'page-a', body: 'Aの本文' };
  const failures = [];
  const field = (key, extra = {}) => ({
    key,
    label: key,
    description: 'テスト用設定',
    input: 'text',
    value: values[key],
    configured: true,
    ...extra,
  });
  const consoleService = {
    getConfigReloadStatus: () => ({}),
    getSettings: (category) => {
      if (category === 'countdown') {
        return [
          field('countdown_title'),
          field('countdown_channelid', { discordChannel: true }),
          field('countdown_notify_days', { configured: false }),
          field('countdown_message', { input: 'textarea' }),
        ];
      }
      if (category === 'advanced') {
        return [field('practice_databaseid', { notionDatabase: true })];
      }
      if (category === 'sesame') return [field('sesame_enabled', { input: 'boolean' })];
      return [];
    },
    getPracticeTemplate: () => ({
      status: { message: 'テスト', pageId: template.pageId },
      preview: template.body,
    }),
    getSystemStatus: () => ({ nodeEnv: 'test' }),
    verifyDiscordChannel: async (key, value) => {
      operations.push(['verify-channel', key, value]);
      if (value === 'invalid') throw new AdminOperationError('チャンネルを確認できません。');
      return { name: 'テストチャンネル', serverName: 'テストサーバー' };
    },
    verifyNotionDatabase: async (key, value) => {
      operations.push(['verify-notion', key, value]);
      return { id: value, name: 'テストDB' };
    },
    updateAllSettings: async (input, practiceTemplate) => {
      operations.push(['save', input, practiceTemplate]);
      if (failures.length > 0) throw new AdminOperationError(failures.shift());
      Object.assign(values, input);
      return Object.keys(input);
    },
    reloadConfig: async () => operations.push(['reload-config']),
    reloadPracticeTemplate: async () => operations.push(['reload-template']),
    rotateLoginLink: async () => operations.push(['rotate-link']),
  };
  const app = express();
  const admin = createAdminRouter({
    consoleService,
    developmentAccess: true,
    secureCookies: false,
    sessionSecret: 'browser-test-only-session-secret',
    sessionTtlMs: 60_000,
    dashboard: () => ({
      overall: 'operational',
      generatedAt: new Date().toISOString(),
      services: [],
      system: { uptimeSeconds: 1, requestsToday: 0, startedAt: new Date().toISOString() },
    }),
  });
  t.after(() => admin.close());
  app.use('/admin', admin.router);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  await once(server, 'listening');
  const browser = await chromium.launch({
    executablePath:
      globalThis.process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium',
    args: ['--no-sandbox'],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled });
  page.setDefaultTimeout(5_000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  const documents = [];
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      documents.push(request.url());
    }
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { page, origin, documents, operations, values, template, failures };
}

async function edit(page, key, value) {
  const row = page.locator('.setting-row').filter({ has: page.locator(`[name="${key}"]`) });
  await row.locator('[data-edit-field]').click();
  await row.locator(`[name="${key}"]`).fill(value);
}

async function verify(page, key, message = '確認できました') {
  await page.locator(`button[name="_verify"][value="${key}"]`).click();
  await page.waitForFunction(
    ({ key, message }) =>
      globalThis.document.getElementById(`setting-feedback-${key}`).textContent.includes(message),
    { key, message }
  );
}

async function waitForSaved(page) {
  await page.waitForFunction(() =>
    globalThis.document.querySelector('.flash.success')?.textContent.includes('保存しました')
  );
}

test('checks work after navigation, save and system actions without document reloads', async (t) => {
  const { page, origin, documents, operations } = await createSubject(t);
  await page.goto(`${origin}/admin`);
  await page.locator('.primary-nav a[href="/admin/settings"]').click();
  await page.locator('#settings-form').waitFor();
  await edit(page, 'countdown_title', '未保存の演奏会');
  await page.locator('#setting-sesame_enabled').check();
  await page.evaluate(() => {
    globalThis.formBeforeCheck = globalThis.document.getElementById('settings-form');
  });
  await verify(page, 'countdown_channelid');
  await verify(page, 'practice_databaseid');
  assert.equal(await page.locator('#setting-countdown_title').inputValue(), '未保存の演奏会');
  assert.equal(await page.locator('#setting-sesame_enabled').isChecked(), true);
  assert.equal(await page.locator('[data-save-dock]').isVisible(), true);
  assert.equal(
    await page.evaluate(
      () => globalThis.formBeforeCheck === globalThis.document.getElementById('settings-form')
    ),
    true
  );

  await page.locator('[data-save-button]').click();
  await waitForSaved(page);
  assert.equal(await page.locator('[data-save-dock]').isVisible(), false);
  await verify(page, 'countdown_channelid');
  for (const action of ['reload-template', 'reload-config', 'rotate-login-link']) {
    await page.evaluate(() => {
      globalThis.formBeforeAction = globalThis.document.getElementById('settings-form');
    });
    await page.locator(`[formaction="/admin/actions/${action}"]`).click();
    await page.waitForFunction(
      () => globalThis.formBeforeAction !== globalThis.document.getElementById('settings-form')
    );
    await verify(page, 'practice_databaseid');
  }
  await page.goBack();
  await page.locator('.dashboard-content').waitFor();
  await page.goForward();
  await page.locator('#settings-form').waitFor();
  await verify(page, 'countdown_channelid');
  assert.equal(operations.filter(([name]) => name === 'save').length, 1);
  assert.equal(documents.length, 1, 'only the initial visit may load a document');
});

test('saving sends only edited fields so that other changes are not rolled back', async (t) => {
  const { page, origin, operations, values } = await createSubject(t);
  await page.goto(`${origin}/admin/settings`);
  values.countdown_channelid = '999999999999999999'; // 画面を開いた後の、ほかの人による変更。
  await edit(page, 'countdown_title', '編集した演奏会');
  await page.locator('[data-save-button]').click();
  await waitForSaved(page);
  await page.locator('#setting-sesame_enabled').check();
  await page.locator('[data-save-button]').click();
  await page.waitForFunction(() => globalThis.document.querySelector('[data-save-dock]').hidden);
  await waitForSaved(page);

  assert.deepEqual(operations, [
    ['save', { countdown_title: '編集した演奏会' }, undefined],
    ['save', { sesame_enabled: 'true' }, undefined],
  ]);
  assert.equal(
    await page.locator('#setting-countdown_channelid').inputValue(),
    '999999999999999999'
  );
});

test('verification failures keep edits and show feedback without submitting the form', async (t) => {
  const { page, origin, documents, operations } = await createSubject(t);
  await page.goto(`${origin}/admin/settings`);
  await edit(page, 'countdown_title', '未保存');
  await edit(page, 'countdown_channelid', 'invalid');
  await verify(page, 'countdown_channelid', 'チャンネルを確認できません');
  await page.route('**/admin/actions/verify-notion-database', (route) => route.abort('failed'));
  await verify(page, 'practice_databaseid', '通信に失敗しました');
  assert.equal(await page.locator('#setting-countdown_title').inputValue(), '未保存');
  assert.equal(await page.locator('[data-save-dock]').isVisible(), true);
  assert.equal(await page.locator('button[value="practice_databaseid"]').isEnabled(), true);
  assert.equal(operations.filter(([name]) => name === 'save').length, 0);
  assert.equal(documents.length, 1);
});

test('a failed save response never replays a committed POST and leaves the form editable', async (t) => {
  const { page, origin, documents, operations } = await createSubject(t);
  await page.goto(`${origin}/admin/settings`);
  await edit(page, 'countdown_title', '保存対象');
  await page.route('**/admin/settings', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await route.fetch(); // Commit the save, then simulate an unreadable proxy response.
    await route.fulfill({ status: 502, contentType: 'text/plain', body: 'Bad gateway' });
  });
  await page.locator('[data-save-button]').click();
  await page.locator('[data-request-error]').waitFor();
  assert.equal(await page.locator('#setting-countdown_title').inputValue(), '保存対象');
  assert.equal(await page.locator('[data-save-button]').isEnabled(), true);
  assert.equal(await page.locator('[data-save-dock]').isVisible(), true);
  assert.equal(operations.filter(([name]) => name === 'save').length, 1);
  assert.equal(documents.length, 1);
  await page.unroute('**/admin/settings');
  await page.locator('[data-save-button]').click();
  await waitForSaved(page);
  await verify(page, 'countdown_channelid');
  assert.equal(documents.length, 1);
});

test('repeated submit events while saving send a single POST', async (t) => {
  const { page, origin, operations, documents } = await createSubject(t);
  await page.goto(`${origin}/admin/settings`);
  await edit(page, 'countdown_title', '一度だけ保存');
  await page.evaluate(() => {
    const form = globalThis.document.getElementById('settings-form');
    const submitter = globalThis.document.querySelector('[data-save-button]');
    form.requestSubmit(submitter);
    form.requestSubmit(submitter);
  });
  await waitForSaved(page);
  assert.equal(operations.filter(([name]) => name === 'save').length, 1);
  assert.equal(documents.length, 1);
});

test('resubmitting after a rejected save still sends the changed toggle', async (t) => {
  const { page, origin, operations, failures } = await createSubject(t);
  await page.goto(`${origin}/admin/settings`);
  await page.locator('#setting-sesame_enabled').check();
  await edit(page, 'countdown_title', '不正な題');
  failures.push('題を確認してください。');
  await page.locator('[data-save-button]').click();
  await page.getByText('題を確認してください。').waitFor();
  assert.equal(await page.locator('#setting-sesame_enabled').isChecked(), true);

  await page.locator('#setting-countdown_title').fill('直した題');
  await page.locator('[data-save-button]').click();
  await waitForSaved(page);

  const saves = operations.map(([, input]) => ({ ...input }));
  assert.deepEqual(saves, [
    { countdown_title: '不正な題', sesame_enabled: 'true' },
    { countdown_title: '直した題', sesame_enabled: 'true' },
  ]);
});

test('an edited template body stays paired with the page it was displayed from', async (t) => {
  const { page, origin, operations, template, failures } = await createSubject(t);
  const reload = async () => {
    await page.evaluate(() => {
      globalThis.formBeforeAction = globalThis.document.getElementById('settings-form');
    });
    await page.locator('[formaction="/admin/actions/reload-template"]').click();
    await page.waitForFunction(
      () => globalThis.formBeforeAction !== globalThis.document.getElementById('settings-form')
    );
  };
  const body = page.locator('#practice-template-body');
  const pageId = page.locator('[name="practice_template_page_id"]');
  await page.goto(`${origin}/admin/settings`);
  await edit(page, 'countdown_title', '未保存');

  // 本文に触れていなければ、再読込した新しいページの本文を表示する。
  Object.assign(template, { pageId: 'page-b', body: 'Bの本文' });
  await reload();
  assert.equal(await body.inputValue(), 'Bの本文');
  assert.equal(await pageId.inputValue(), 'page-b');
  assert.equal(await page.locator('#setting-countdown_title').inputValue(), '未保存');

  await edit(page, 'practice_template_body', 'Bを編集');
  Object.assign(template, { pageId: 'page-c', body: 'Cの本文' });
  await reload();
  assert.equal(await body.inputValue(), 'Bを編集');
  assert.equal(await pageId.inputValue(), 'page-b');

  operations.length = 0;
  failures.push('ページが変更されました。');
  await page.locator('[data-save-button]').click();
  await page.getByText('ページが変更されました。').waitFor();
  await page.locator('[data-save-button]').click();
  await waitForSaved(page);
  const expected = ['save', { countdown_title: '未保存' }, { body: 'Bを編集', pageId: 'page-b' }];
  assert.deepEqual(operations, [expected, expected]);
});

test('an unset optional setting can be edited and left empty without blocking the save', async (t) => {
  const { page, origin, operations } = await createSubject(t);
  await page.goto(`${origin}/admin/settings`);
  const days = page.locator('#setting-countdown_notify_days');
  const warning = page.locator('[data-client-validation-for="countdown_notify_days"]');
  assert.equal(await warning.isVisible(), false);

  await edit(page, 'countdown_notify_days', 'あした');
  assert.equal(await warning.isVisible(), true);
  await days.fill('');
  assert.equal(await warning.isVisible(), false);
  await edit(page, 'countdown_title', '保存できる題');
  await page.locator('[data-save-button]').click();
  await waitForSaved(page);
  assert.deepEqual(operations, [['save', { countdown_title: '保存できる題' }, undefined]]);
});

test('previews use the shared samples and point out unsupported placeholders', async (t) => {
  const { page, origin } = await createSubject(t);
  await page.goto(`${origin}/admin/settings`);
  const countdown = page.locator('[data-preview-source="setting-countdown_message"]');
  assert.equal(await countdown.textContent(), '第12回定期演奏会まで8日');

  await edit(page, 'practice_template_body', '{{room}} {title} {{unknown}} ');
  await page.locator('[data-insert-placeholder="{{timeText}}"]').click();
  const practice = page.locator('[data-preview-source="practice-template-body"]');
  assert.equal(await practice.textContent(), '練習室A {title} {{unknown}} 18:00〜21:00');
  assert.deepEqual(await practice.locator('.invalid-placeholder').allTextContents(), [
    '{{unknown}}',
  ]);
});

test('discarding changes restores the values and a Notion URL becomes its database ID', async (t) => {
  const { page, origin } = await createSubject(t);
  await page.goto(`${origin}/admin/settings`);
  const id = 'abcdefabcdefabcdefabcdefabcdefab';
  await edit(page, 'practice_databaseid', `https://app.notion.com/p/workspace/${id}?v=1`);
  const database = page.locator('#setting-practice_databaseid');
  assert.equal(await database.inputValue(), id);

  await page.locator('#setting-sesame_enabled').check();
  await page.locator('[data-save-dock] button[type="reset"]').click();
  assert.equal(await database.inputValue(), '11111111111111111111111111111111');
  assert.equal(await page.locator('#setting-sesame_enabled').isChecked(), false);
  assert.equal(await page.locator('[data-save-dock]').isVisible(), false);
});

test('checks and system actions also work without JavaScript', async (t) => {
  const { page, origin, operations } = await createSubject(t, { javaScriptEnabled: false });
  await page.goto(`${origin}/admin/settings`);
  await page.locator('button[name="_verify"][value="countdown_channelid"]').click();
  await page.waitForURL('**/admin/actions/verify-channel');
  assert.match(
    await page.locator('#setting-feedback-countdown_channelid').textContent(),
    /確認できました: テストサーバー・テストチャンネル/
  );
  await page.locator('[formaction="/admin/actions/reload-config"]').click();
  await page.waitForURL('**/admin/settings?result=config-reloaded#system');
  assert.deepEqual(
    operations.map(([name]) => name),
    ['verify-channel', 'reload-config']
  );
});

test('an expired session or form during a check shows the page that explains it', async (t) => {
  const { page, origin, operations } = await createSubject(t);
  await page.goto(`${origin}/admin/settings`);
  await page.evaluate(() => {
    globalThis.document.querySelector('#settings-form [name="_csrf"]').value = 'expired';
  });
  await page.locator('button[name="_verify"][value="countdown_channelid"]').click();
  await page.getByText('フォームの有効期限が切れました').waitFor();
  assert.equal(await page.locator('[data-request-error]').count(), 0);
  assert.deepEqual(operations, []);

  // 案内どおりに再読込すると、設定画面に戻って確認できる。
  await page.reload();
  await verify(page, 'countdown_channelid');

  await page.route('**/admin/actions/verify-channel', (route) =>
    route.fulfill({
      status: 401,
      contentType: 'text/html; charset=utf-8',
      body: '<title>ログイン</title><header></header><main><h1>ログインが必要です</h1></main>',
    })
  );
  await page.locator('button[name="_verify"][value="countdown_channelid"]').click();
  await page.getByRole('heading', { name: 'ログインが必要です' }).waitFor();
  assert.equal(page.url(), `${origin}/admin/settings`);
});

test('a check that finishes after leaving the page changes nothing', async (t) => {
  const { page, origin } = await createSubject(t);
  for (const finish of [
    (route) => route.continue(),
    (route) => route.abort('failed'),
    (route) => route.fulfill({ status: 403, contentType: 'text/html', body: '<main></main>' }),
  ]) {
    await page.goto(`${origin}/admin/settings`);
    let held;
    const requested = new Promise((resolve) => {
      held = resolve;
    });
    await page.route('**/admin/actions/verify-channel', held);
    await page.locator('button[name="_verify"][value="countdown_channelid"]').click();
    const route = await requested;
    await page.locator('.primary-nav a[href="/admin"]').click();
    await page.locator('.dashboard-content').waitFor();
    const before = await page.locator('main').innerHTML();

    const settled = Promise.race([
      page.waitForEvent('requestfinished', (request) => request.url().includes('verify-channel')),
      page.waitForEvent('requestfailed', (request) => request.url().includes('verify-channel')),
    ]);
    await finish(route);
    await settled;
    await page.evaluate(() => new Promise((resolve) => globalThis.setTimeout(resolve, 50)));
    assert.equal(await page.locator('main').innerHTML(), before);
    await page.unroute('**/admin/actions/verify-channel');
  }
});
