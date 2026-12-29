const assert = require('node:assert/strict');
const test = require('node:test');
const { DiscordAPIError } = require('discord.js');

const SHUKIN_DB = '11111111-1111-1111-1111-111111111111';
const FORM_DB = '22222222-2222-2222-2222-222222222222';
const UNREGISTERED_DB = '33333333-3333-3333-3333-333333333333';
const OUTSIDE_DB = '44444444-4444-4444-4444-444444444444';

// 集金DBを誤ってフォームとしても指定した場合に、ページを消さないことも確かめる。
Object.assign(globalThis.process.env, {
  NOTION_AUTOMATION_FORM_DATABASE_IDS: `${FORM_DB.replaceAll('-', '')},${SHUKIN_DB}`,
});

const { config } = require('../dist/config.js');
const { NotionAutomationService } = require('../dist/services/webapi/notionAutomationService.js');
const { NotionWebhookSecurity } = require('../dist/services/webapi/notionWebhookSecurity.js');

const { clearStatusPropertyCache } = require('../dist/utils/notion/propertyUtils.js');
const { logger } = require('../dist/utils/logger.js');
const { MemberService } = require('../dist/services/notion/memberService.js');
const { ShukinService } = require('../dist/services/notion/shukinService.js');
const { isNotionAutomationWebhookEvent } = require('../dist/types/notion.js');

const PARENTS = {
  database_id: (databaseId) => ({ type: 'database_id', database_id: databaseId }),
  data_source_id: (databaseId) => ({
    type: 'data_source_id',
    data_source_id: `source-of-${databaseId}`,
    database_id: databaseId,
  }),
};

const title = (value) => ({ type: 'title', title: value ? [{ plain_text: value }] : [] });
const richText = (value) => ({ type: 'rich_text', rich_text: [{ plain_text: value }] });
const relation = (...ids) => ({ type: 'relation', relation: ids.map((id) => ({ id })) });

function createMember(name = '団員A') {
  return {
    object: 'page',
    id: 'member',
    properties: {
      名前: title(name),
      Discord: richText('discord-user'),
      期: richText('1'),
      '4パート': richText('S'),
      '8パート': richText('S1'),
    },
  };
}

function createAnswer(id, overrides = {}) {
  return {
    object: 'page',
    id,
    created_time: '2026-12-28T10:00:00.000Z',
    in_trash: false,
    parent: PARENTS.data_source_id(FORM_DB),
    properties: { 名前: title('団員A'), 団員: relation('member') },
    ...overrides,
  };
}

function createShukinPage(parent) {
  return {
    object: 'page',
    id: 'shukin',
    parent,
    properties: {
      団員: relation('member'),
      団費: { type: 'number', number: 3000 },
      団費ステータス: { type: 'status', status: { id: 'unpaid', name: '未払い' } },
    },
  };
}

function createSubject({ page, member = createMember(), stored = [], send }) {
  const calls = [];
  const client = {
    pages: {
      retrieve: async ({ page_id }) => {
        if (page_id === page.id) return page;
        if (page_id === member.id) return member;
        calls.push(['retrieve', page_id]);
        throw new Error(`unexpected page: ${page_id}`);
      },
      update: async (request) => calls.push(['update', request]),
    },
    databases: {
      retrieve: async ({ database_id }) => ({ data_sources: [{ id: `source-of-${database_id}` }] }),
    },
    dataSources: {
      query: async (request) => {
        calls.push(['query', request.data_source_id, request.filter]);
        return { results: stored, has_more: false };
      },
      retrieve: async ({ data_source_id }) => {
        assert.equal(data_source_id, `source-of-${SHUKIN_DB}`);
        return {
          properties: {
            団費ステータス: {
              type: 'status',
              status: { groups: [{ name: 'To-do', option_ids: ['unpaid'] }] },
            },
          },
        };
      },
    },
  };
  const security = new NotionWebhookSecurity({
    verificationToken: 'token',
    allowedAutomationIds: ['automation'],
    allowedActionIds: ['action'],
    allowedDatabaseIds: [SHUKIN_DB, FORM_DB, UNREGISTERED_DB],
  });
  const messages = [];
  const services = {
    notion: {
      client,
      memberService: new MemberService(client),
      shukinService: new ShukinService(client),
    },
    discord: {
      client: {
        users: {
          fetch: async (id) => ({
            send: async (message) => {
              await send?.();
              messages.push([id, message]);
            },
          }),
        },
      },
    },
  };
  const service = new NotionAutomationService(services, security);
  const handle = () =>
    service.handleNotionAutomationWebhookEvent({ source: {}, data: { id: page.id } });
  const trashed = () => calls.filter(([name]) => name === 'update').map(([, request]) => request);
  return { calls, handle, messages, trashed };
}

test.beforeEach(() => {
  clearStatusPropertyCache();
  config.notionConfigs.clear();
  config.notionConfigs.set('shukin_databaseid', SHUKIN_DB);
});
test.after(() => config.notionConfigs.clear());

test('does nothing for an allowed database without a registered handler', async () => {
  for (const [type, parent] of Object.entries(PARENTS)) {
    const page = { id: 'page', parent: parent(UNREGISTERED_DB), properties: {} };
    const { calls, handle } = createSubject({ page });
    await handle();
    assert.deepEqual(calls, [], type);
  }
});

test('rejects pages outside the allowlist or without a database parent', async () => {
  for (const parent of [PARENTS.database_id(OUTSIDE_DB), { type: 'page_id', page_id: 'x' }]) {
    const { calls, handle } = createSubject({ page: { id: 'page', parent, properties: {} } });
    await assert.rejects(handle(), /allowlist|database page/);
    assert.deepEqual(calls, []);
  }
});

test('notifies the member of the payment status for both parent types', async () => {
  for (const [type, parent] of Object.entries(PARENTS)) {
    clearStatusPropertyCache();
    const { handle, messages, trashed } = createSubject({
      page: createShukinPage(parent(SHUKIN_DB)),
    });
    await handle();

    assert.equal(messages.length, 1, type);
    assert.equal(messages[0][0], 'discord-user');
    assert.match(messages[0][1], /未払い\n- 団費: 3,000円/);
    assert.deepEqual(trashed(), []);
  }
});

test('propagates a failed payment notification instead of reporting success', async () => {
  const failure = new Error('Cannot send messages to this user');
  const { handle } = createSubject({
    page: createShukinPage(PARENTS.data_source_id(SHUKIN_DB)),
    send: async () => {
      throw failure;
    },
  });
  await assert.rejects(handle(), failure);
});

const discordError = (code, status) =>
  new DiscordAPIError(
    { code, message: 'failed' },
    code,
    status,
    'POST',
    'https://discord.test',
    {}
  );

test('consumes payment notifications that no retry can deliver', async (t) => {
  const errors = t.mock.method(logger, 'error', async () => {});
  const withProperties = (properties) => {
    const page = createShukinPage(PARENTS.data_source_id(SHUKIN_DB));
    return { page: { ...page, properties: { ...page.properties, ...properties } } };
  };
  const withoutDiscord = createMember();
  withoutDiscord.properties.Discord = { type: 'rich_text', rich_text: [] };
  const cases = {
    'DM refused': { ...withProperties({}), failure: discordError(50007, 403) },
    'unknown user': { ...withProperties({}), failure: discordError(10013, 404) },
    'no member': withProperties({ 団員: relation() }),
    'no Discord user ID': { ...withProperties({}), member: withoutDiscord },
    'empty status': withProperties({ 団費ステータス: { type: 'status', status: null } }),
  };
  for (const [name, { failure, ...options }] of Object.entries(cases)) {
    errors.mock.resetCalls();
    const { handle, messages } = createSubject({
      ...options,
      send: async () => {
        if (failure) throw failure;
      },
    });
    await handle();
    assert.deepEqual(messages, [], name);
    assert.equal(errors.mock.callCount(), 1, name);
    assert.match(errors.mock.calls[0].arguments[0], /通知できませんでした/, name);
  }
});

test('propagates temporary Discord failures so that Notion retries', async () => {
  for (const failure of [discordError(0, 503), discordError(50001, 403), new Error('timeout')]) {
    const { handle } = createSubject({
      page: createShukinPage(PARENTS.data_source_id(SHUKIN_DB)),
      send: async () => {
        throw failure;
      },
    });
    await assert.rejects(handle(), failure);
  }
});

test('moves the one older answer of the same member to the trash for both parent types', async () => {
  for (const [type, parent] of Object.entries(PARENTS)) {
    const page = createAnswer('new', { parent: parent(FORM_DB) });
    const older = createAnswer('old', { created_time: '2026-12-01T10:00:00.000Z' });
    const { handle, trashed, calls } = createSubject({ page, stored: [page, older] });
    await handle();

    assert.deepEqual(trashed(), [{ page_id: 'old', in_trash: true }], type);
    assert.deepEqual(
      calls.find(([name]) => name === 'query'),
      ['query', `source-of-${FORM_DB}`, { property: '名前', title: { equals: '団員A' } }]
    );
  }
});

test('never trashes answers that are newer, ambiguous or from another member', async (t) => {
  t.mock.method(logger, 'error', async () => {});
  const old = { created_time: '2026-12-01T10:00:00.000Z' };
  const cases = {
    newer: [createAnswer('newer', { created_time: '2026-12-28T10:01:00.000Z' })],
    'same minute': [createAnswer('same-minute')],
    'same name but another member': [
      createAnswer('namesake', {
        ...old,
        properties: { 名前: title('団員A'), 団員: relation('other-member') },
      }),
    ],
    'no relation': [createAnswer('unlinked', { ...old, properties: { 名前: title('団員A') } })],
    'shared with another member': [
      createAnswer('shared', {
        ...old,
        properties: { 名前: title('団員A'), 団員: relation('member', 'other-member') },
      }),
    ],
    'several older answers': [createAnswer('old-1', old), createAnswer('old-2', old)],
  };
  for (const [name, stored] of Object.entries(cases)) {
    const page = createAnswer('new');
    const { handle, trashed } = createSubject({ page, stored: [page, ...stored] });
    await handle();
    assert.deepEqual(trashed(), [], name);
  }
});

test('does not treat an answer without exactly one member as a duplicate', async (t) => {
  const errors = t.mock.method(logger, 'error', async () => {});
  const older = createAnswer('old', { created_time: '2026-12-01T10:00:00.000Z' });
  for (const ids of [[], ['member', 'other-member']]) {
    errors.mock.resetCalls();
    const page = createAnswer('new', {
      properties: { 名前: title('団員A'), 団員: relation(...ids) },
    });
    const { handle, calls } = createSubject({ page, stored: [page, older] });
    await handle();
    assert.deepEqual(calls, []);
    assert.match(errors.mock.calls[0].arguments[0], /1人に決まらない/);
  }
});

test('does not search with an empty name or act on an answer already in the trash', async (t) => {
  t.mock.method(logger, 'error', async () => {});
  for (const options of [
    { page: createAnswer('new'), member: createMember('') },
    { page: createAnswer('new', { in_trash: true }) },
  ]) {
    const { handle, calls } = createSubject(options);
    await handle();
    assert.deepEqual(calls, []);
  }
});

test('requires a page ID in the webhook body', () => {
  const source = {
    type: 'automation',
    automation_id: 'automation',
    action_id: 'action',
    event_id: 'event',
    attempt: 1,
  };
  assert.equal(isNotionAutomationWebhookEvent({ source, data: { id: 'page' } }), true);
  for (const data of [{}, { id: 1 }, { id: '' }, null]) {
    assert.equal(isNotionAutomationWebhookEvent({ source, data }), false);
  }
});
