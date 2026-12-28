const assert = require('node:assert/strict');
const test = require('node:test');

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

const PARENTS = {
  database_id: (databaseId) => ({ type: 'database_id', database_id: databaseId }),
};

function createSubject({ page }) {
  const calls = [];
  const client = {
    pages: {
      retrieve: async ({ page_id }) => {
        if (page_id === page.id) return page;
        calls.push(['retrieve', page_id]);
        throw new Error(`unexpected page: ${page_id}`);
      },
      update: async (request) => calls.push(['update', request]),
    },
  };
  const security = new NotionWebhookSecurity({
    verificationToken: 'token',
    allowedAutomationIds: ['automation'],
    allowedActionIds: ['action'],
    allowedDatabaseIds: [SHUKIN_DB, FORM_DB, UNREGISTERED_DB],
  });
  const service = new NotionAutomationService({ notion: { client } }, security);
  const handle = () =>
    service.handleNotionAutomationWebhookEvent({ source: {}, data: { id: page.id } });
  return { calls, handle };
}

test.beforeEach(() => {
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
