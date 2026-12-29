const assert = require('node:assert/strict');
const test = require('node:test');

const { config } = require('../dist/config.js');
const { ShukinService } = require('../dist/services/notion/shukinService.js');
const { clearStatusPropertyCache } = require('../dist/utils/notion/propertyUtils.js');
const { logger } = require('../dist/utils/logger.js');

const status = (id) => ({ type: 'status', status: { id, name: id } });
const amount = (number) => ({ type: 'number', number });

function createClient(properties, groups) {
  const calls = { retrieve: 0 };
  return {
    calls,
    databases: { retrieve: async () => ({ data_sources: [{ id: 'source' }] }) },
    dataSources: {
      query: async () => ({
        results: [
          {
            id: 'page',
            parent: { type: 'data_source_id', data_source_id: 'source', database_id: 'shukin-db' },
            properties,
          },
        ],
        has_more: false,
      }),
      retrieve: async () => {
        calls.retrieve++;
        const statusProperty = () => ({
          type: 'status',
          status: {
            groups: Object.entries(groups).map(([name, option_ids]) => ({ name, option_ids })),
          },
        });
        return {
          properties: { 団費ステータス: statusProperty(), 合宿ステータス: statusProperty() },
        };
      },
    },
  };
}

test.beforeEach(() => {
  clearStatusPropertyCache();
  config.notionConfigs.set('shukin_databaseid', 'shukin-db');
});
test.after(() => config.notionConfigs.clear());

test('ignores numeric columns without a status and reports each column once', async (t) => {
  const errors = t.mock.method(logger, 'error', async () => {});
  const client = createClient(
    {
      期: amount(12),
      団費: amount(3000),
      団費ステータス: status('unpaid'),
      合計: amount(3000),
      合計ステータス: { type: 'rich_text', rich_text: [] },
      合宿: amount(20000),
      合宿ステータス: status('paid'),
    },
    { 'To-do': ['unpaid'], Complete: ['paid'] }
  );
  const service = new ShukinService(client);

  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await service.retrieveShukinStatus({ name: '団員A', notionPageId: 'member' });
    assert.equal(reply.status, 'success');
    assert.match(reply.message, /未払い\n- 団費: 3,000円\n/);
    assert.match(reply.message, /支払済\n- 合宿: 20,000円\n/);
    assert.doesNotMatch(reply.message, /- (?:期|合計)/);
  }

  assert.equal(errors.mock.callCount(), 2);
  assert.match(errors.mock.calls[0].arguments[0], /「期」/);
  assert.equal(client.calls.retrieve, 1, 'status options are fetched once for all columns');
});

test('picks up a status option added after the options were cached', async () => {
  const groups = { 'To-do': ['unpaid'] };
  const properties = { 団費: amount(3000), 団費ステータス: status('unpaid') };
  const client = createClient(properties, groups);
  const service = new ShukinService(client);
  const member = { name: '団員A', notionPageId: 'member' };
  await service.retrieveShukinStatus(member);

  groups.Complete = ['transferred'];
  properties.団費ステータス = status('transferred');

  assert.match((await service.retrieveShukinStatus(member)).message, /支払済\n- 団費/);
});

test('reports an empty status instead of leaving the payment out', async (t) => {
  const errors = t.mock.method(logger, 'error', async () => {});
  const service = new ShukinService(
    createClient(
      {
        団費: amount(3000),
        団費ステータス: status('paid'),
        合宿: amount(20000),
        合宿ステータス: { type: 'status', status: null },
      },
      { Complete: ['paid'] }
    )
  );

  const reply = await service.retrieveShukinStatus({ name: '団員A', notionPageId: 'member' });
  assert.equal(reply.status, 'error');
  assert.match(reply.message, /「合宿ステータス」が未入力/);
  assert.equal(
    errors.mock.calls.some(({ arguments: [message] }) => /集金として扱いません/.test(message)),
    false
  );
});
