const assert = require('node:assert/strict');
const test = require('node:test');

globalThis.process.env.SESAME_ENABLED = 'true';

const { ConfigService } = require('../dist/config/service.js');
const { ConfigStore } = require('../dist/config/store.js');
const { CONFIG_DEFINITIONS, ConfigValidationError } = require('../dist/config/definitions.js');
const { ConfigEffectError } = require('../dist/config/service.js');
const {
  PracticeTemplatePageChangedError,
  PracticeTemplateService,
} = require('../dist/services/notion/practiceTemplateService.js');
const {
  AdminConsoleService,
  AdminOperationError,
  AdminTemplateSaveError,
} = require('../dist/services/admin/adminConsoleService.js');

const PAGE_ID = '0123456789abcdef0123456789abcdef';
const OTHER_PAGE_ID = 'fedcba9876543210fedcba9876543210';

const shown = (body, pageId = PAGE_ID) => ({ body, pageId });

function createSubject(values = {}, discord, notionClient) {
  const updates = [];
  const templateUpdates = [];
  const store = new ConfigStore();
  for (const [key, value] of Object.entries(values)) store.values.set(key, value);
  const repository = {
    pages: new Map(Object.keys(CONFIG_DEFINITIONS).map((key) => [key, {}])),
    load: async () => ({ values: new Map(store.values), pages: new Map() }),
    update: async (key, value) => updates.push([key, value]),
  };
  const configs = new ConfigService(repository, store);
  const template = {
    getStatus: () => ({ source: 'notion', updated: false, message: '', pageId: PAGE_ID }),
    getTemplatePreview: () => 'template {{dateLabel}}',
    validateTemplate: (body) => new PracticeTemplateService({}).validateTemplate(body),
    reload: async () => ({ source: 'builtin', updated: true, message: '再読込済み' }),
    updateTemplate: async (body, { expectedPageId }) => {
      templateUpdates.push([body, expectedPageId]);
      return { source: 'notion', updated: true, message: '更新済み' };
    },
  };
  const runtime = {
    notion: {
      practiceTemplateService: template,
      ...(notionClient ? { client: notionClient } : {}),
    },
    ...(discord ? { discord } : {}),
  };
  const subject = new AdminConsoleService(configs, runtime);
  return { subject, runtime, updates, templateUpdates, template, configs };
}

test('never returns stored secret values in a settings view model', () => {
  const secret = 'a-secret-that-must-not-appear';
  const { subject } = createSubject({
    sesame_app_api_key: secret,
    sesame_device_publickey: 'public-key-secret',
    sesame_app_api_url: 'https://example.com',
  });

  const fields = subject.getSettings('sesame');
  const serialized = JSON.stringify(fields);
  assert.equal(serialized.includes(secret), false);
  assert.equal(serialized.includes('public-key-secret'), false);
  assert.equal(fields.find((field) => field.key === 'sesame_app_api_key').configured, true);
  assert.equal(fields.find((field) => field.key === 'sesame_app_api_key').value, undefined);
  assert.equal(
    fields.find((field) => field.key === 'sesame_app_api_url').value,
    'https://example.com'
  );
});

test('always exposes the persisted Sesame runtime toggle', () => {
  const { subject } = createSubject({ sesame_enabled: 'false' });
  const field = subject.getSettings('sesame').find((item) => item.key === 'sesame_enabled');

  assert.equal(field.input, 'boolean');
  assert.equal(field.value, 'false');
});

test('shows the environment value while the Sesame toggle has never been saved', () => {
  // 設定不足で自動的に止まっていても、SesameService が従う値を見せる。
  for (const stored of [{}, { sesame_enabled: '' }]) {
    const { subject, runtime } = createSubject(stored);
    runtime.sesame = { isEnabled: () => false };
    const field = subject.getSettings('sesame').find((item) => item.key === 'sesame_enabled');
    assert.equal(field.value, 'true');
    assert.equal(subject.getSystemStatus().sesameEnabled, false);
  }
});

test('verifies that a Discord channel exists and is sendable', async () => {
  const requested = [];
  const discord = {
    client: {
      isReady: () => true,
      channels: {
        fetch: async (id) => {
          requested.push(id);
          return {
            name: 'practice-room',
            guild: { name: 'Glanze Server' },
            isSendable: () => true,
            isThread: () => false,
          };
        },
      },
    },
  };
  const { subject } = createSubject({}, discord);

  assert.deepEqual(
    await subject.verifyDiscordChannel('practice_remind_threadid', '123456789012345678'),
    {
      id: '123456789012345678',
      name: 'practice-room',
      serverName: 'Glanze Server',
      kind: 'チャンネル',
    }
  );
  assert.deepEqual(requested, ['123456789012345678']);
});

test('verifies that a Notion database exists and returns its name', async () => {
  const requested = [];
  const notionClient = {
    databases: {
      retrieve: async ({ database_id }) => {
        requested.push(database_id);
        return { id: database_id, title: [{ plain_text: '練習DB' }] };
      },
    },
  };
  const { subject } = createSubject({}, undefined, notionClient);

  assert.deepEqual(
    await subject.verifyNotionDatabase('practice_databaseid', '0123456789abcdef0123456789abcdef'),
    { id: '0123456789abcdef0123456789abcdef', name: '練習DB' }
  );
  assert.deepEqual(requested, ['0123456789abcdef0123456789abcdef']);
  await assert.rejects(
    subject.verifyNotionDatabase('countdown_title', '0123456789abcdef0123456789abcdef'),
    /Notion データベース ID ではありません/
  );
});

test('rejects inaccessible or non-sendable Discord channels', async () => {
  const discord = {
    client: {
      isReady: () => true,
      channels: {
        fetch: async () => ({ name: 'voice', isSendable: () => false }),
      },
    },
  };
  const { subject } = createSubject({}, discord);

  await assert.rejects(
    subject.verifyDiscordChannel('countdown_channelid', '123456789012345678'),
    /メッセージを送信できない/
  );
  await assert.rejects(
    subject.verifyDiscordChannel('practice_databaseid', '123456789012345678'),
    /Discord チャンネル ID ではありません/
  );
});

test('keeps an existing secret when the submitted secret field is empty', async () => {
  const { subject, updates } = createSubject({ sesame_app_api_key: 'existing-secret' });

  await assert.rejects(
    subject.updateSettings('sesame', { sesame_app_api_key: '' }),
    AdminOperationError
  );
  assert.deepEqual(updates, []);
});

test('allows only keys belonging to the requested category', async () => {
  const { subject, updates } = createSubject();

  await assert.rejects(
    subject.updateSettings('countdown', { sesame_app_api_key: 'attempted-secret' }),
    /この画面から設定/
  );
  assert.deepEqual(updates, []);

  await subject.updateSettings('countdown', {
    countdown_title: '定期演奏会',
    countdown_date: '2028-02-29',
  });
  assert.deepEqual(updates, [
    ['countdown_title', '定期演奏会'],
    ['countdown_date', '2028-02-29'],
  ]);
});

test('updates settings from multiple sections in one save', async () => {
  const { subject, updates } = createSubject({ sesame_app_api_key: 'existing-secret' });

  await subject.updateAllSettings({
    countdown_title: '夏の演奏会',
    practice_remind_threadid: '123456789012345678',
    sesame_app_api_key: '',
  });

  assert.deepEqual(updates, [
    ['countdown_title', '夏の演奏会'],
    ['practice_remind_threadid', '123456789012345678'],
  ]);
});

test('saves an unrelated setting while optional settings are unset or no longer valid', async () => {
  const { subject, updates } = createSubject({
    countdown_title: '演奏会',
    countdown_message: '1行目\n2行目',
    practice_databaseid: 'stored-before-validation',
  });
  // JavaScript を使わない送信では、触っていない項目もすべて届く。
  const form = {
    countdown_title: '新しい演奏会',
    countdown_message: '1行目\r\n2行目',
    practice_databaseid: 'stored-before-validation',
    reminder_databaseid: '',
    practice_announcement_template_page_id: '',
    sesame_app_api_url: '',
    sesame_app_api_key: '',
  };

  assert.deepEqual(await subject.updateAllSettings(form), ['countdown_title']);
  assert.deepEqual(updates, [['countdown_title', '新しい演奏会']]);

  await assert.rejects(
    subject.updateAllSettings({ countdown_title: '' }),
    ConfigValidationError,
    'a configured value cannot be cleared'
  );
});

test('writes nothing when the practice template body is invalid', async () => {
  const { subject, updates, templateUpdates } = createSubject({
    practice_announcement_template_page_id: PAGE_ID,
  });

  await assert.rejects(
    subject.updateAllSettings({ countdown_title: '演奏会' }, shown('{{unknown}}')),
    (error) => error instanceof AdminOperationError && /未対応.*unknown/.test(error.message)
  );
  assert.deepEqual(updates, []);
  assert.deepEqual(templateUpdates, []);
});

test('never writes the displayed body to a template page changed in the same save', async () => {
  const { subject, updates, templateUpdates } = createSubject({
    practice_announcement_template_page_id: PAGE_ID,
  });

  await assert.rejects(
    subject.updateAllSettings(
      { practice_announcement_template_page_id: OTHER_PAGE_ID },
      shown('編集した本文')
    ),
    /同時に保存できません/
  );
  assert.deepEqual(updates, []);

  // 本文に触れていなければ、ページだけを変更する。
  await subject.updateAllSettings(
    { practice_announcement_template_page_id: OTHER_PAGE_ID },
    shown('template {{dateLabel}}')
  );
  assert.deepEqual(updates, [['practice_announcement_template_page_id', OTHER_PAGE_ID]]);
  // 新しいページの読込に失敗していれば、画面の本文は古いページのままである。
  await assert.rejects(subject.updateAllSettings({}, shown('編集した本文')), /読み込めていない/);
  assert.deepEqual(templateUpdates, []);
});

test('requires a template page before saving a body and accepts another ID notation', async () => {
  const unset = createSubject();
  await assert.rejects(
    unset.subject.updateAllSettings({}, shown('本文')),
    /先に.*テンプレートページ/
  );

  const { subject, templateUpdates } = createSubject({
    practice_announcement_template_page_id: PAGE_ID,
  });
  const hyphenated = '01234567-89ab-cdef-0123-456789abcdef';
  await subject.updateAllSettings(
    { practice_announcement_template_page_id: hyphenated },
    shown('1行目\r\n2行目')
  );
  assert.deepEqual(templateUpdates, [['1行目\n2行目', PAGE_ID]]);
});

test('tells which part was saved when only the template body fails', async () => {
  const { subject, updates, template, configs, templateUpdates } = createSubject({
    practice_announcement_template_page_id: PAGE_ID,
  });
  const saveTemplate = template.updateTemplate;
  template.updateTemplate = async () => {
    throw new Error('Notion unavailable');
  };
  await assert.rejects(
    subject.updateAllSettings({ countdown_title: '演奏会' }, shown('新しい本文')),
    (error) => error instanceof AdminTemplateSaveError && /ほかの設定は保存/.test(error.message)
  );
  assert.equal(updates.length, 1);

  template.updateTemplate = saveTemplate;
  configs.setEffectHandlers({
    'bot-profile': () => {
      throw new Error('Discord unavailable');
    },
  });
  await assert.rejects(
    subject.updateAllSettings({ countdown_title: '次の演奏会' }, shown('新しい本文')),
    ConfigEffectError
  );
  assert.deepEqual(templateUpdates, [['新しい本文', PAGE_ID]]);
});

test('exposes a safe system summary and practice-template preview', () => {
  const { subject } = createSubject();
  const system = subject.getSystemStatus();
  assert.equal(typeof system.notionTokenConfigured, 'boolean');
  assert.equal(Object.hasOwn(system, 'notionToken'), false);

  const template = subject.getPracticeTemplate();
  assert.equal(template.preview, 'template {{dateLabel}}');
});

test('updates the practice template only when its body changed and reports it as saved', async () => {
  const { subject, templateUpdates } = createSubject({
    practice_announcement_template_page_id: PAGE_ID,
  });

  assert.deepEqual(await subject.updateAllSettings({}, shown('template {{dateLabel}}')), []);
  assert.deepEqual(templateUpdates, []);

  assert.deepEqual(
    await subject.updateAllSettings({ countdown_title: '演奏会' }, shown('次回は {{timeText}}')),
    ['countdown_title', '練習連絡の本文']
  );
  assert.deepEqual(templateUpdates, [['次回は {{timeText}}', PAGE_ID]]);
});

test('rejects a body displayed from another template page before writing anything', async () => {
  const { subject, updates, templateUpdates, template } = createSubject({
    practice_announcement_template_page_id: PAGE_ID,
  });
  for (const pageId of [OTHER_PAGE_ID, '', undefined]) {
    await assert.rejects(
      subject.updateAllSettings({ countdown_title: '演奏会' }, { body: '古い本文', pageId }),
      (error) =>
        error instanceof AdminOperationError && /テンプレートページが変更された/.test(error.message)
    );
  }
  assert.deepEqual(updates, []);
  assert.deepEqual(templateUpdates, []);

  template.updateTemplate = async () => {
    throw new PracticeTemplatePageChangedError();
  };
  await assert.rejects(
    subject.updateAllSettings({ countdown_title: '演奏会' }, shown('編集した本文')),
    (error) =>
      error instanceof AdminTemplateSaveError &&
      /ほかの設定は保存しました.*テンプレートページが変更された/.test(error.message)
  );
});

test('reports a rejected template reload and no longer exposes the relay webhook status', async () => {
  const subject = new AdminConsoleService(
    {},
    {
      notion: {
        practiceTemplateService: {
          reload: async () => ({ updated: false, message: '採用できません' }),
        },
      },
    }
  );

  await assert.rejects(
    subject.reloadPracticeTemplate(),
    (error) => error instanceof AdminOperationError && error.message === '採用できません'
  );
  assert.equal('relayWebhookConfigured' in subject.getSystemStatus(), false);
});
