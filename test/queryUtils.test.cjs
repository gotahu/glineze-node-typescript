const assert = require('node:assert/strict');
const test = require('node:test');
const { APIResponseError } = require('@notionhq/client');

const {
  clearDataSourceIdCache,
  iterateDatabasePages,
  queryAllDatabasePages,
} = require('../dist/utils/notion/queryUtils.js');

const DATABASE_ID = '11111111-1111-1111-1111-111111111111';

function createClient(pageCount = 1) {
  const calls = { retrieve: 0, queries: [] };
  let failure;
  return {
    calls,
    failWith: (error) => {
      failure = error;
    },
    client: {
      databases: {
        retrieve: async () => {
          calls.retrieve++;
          return { data_sources: [{ id: `source-${calls.retrieve}` }] };
        },
      },
      dataSources: {
        query: async (request) => {
          calls.queries.push(request);
          if (failure) throw failure;
          const index = Number(request.start_cursor ?? 0);
          const hasMore = index + 1 < pageCount;
          return {
            results: [{ id: `page-${index}`, properties: {} }],
            has_more: hasMore,
            next_cursor: hasMore ? String(index + 1) : null,
          };
        },
      },
    },
  };
}

test('resolves the data source once until the cache is cleared', async () => {
  const { client, calls } = createClient();

  await queryAllDatabasePages(client, DATABASE_ID);
  await queryAllDatabasePages(client, DATABASE_ID.replaceAll('-', ''));
  assert.equal(calls.retrieve, 1);

  clearDataSourceIdCache();
  await queryAllDatabasePages(client, DATABASE_ID);
  assert.equal(calls.retrieve, 2);
  assert.equal(calls.queries.at(-1).data_source_id, 'source-2');
});

test('resolves the data source again after it was not found', async () => {
  const { client, calls, failWith } = createClient();
  await queryAllDatabasePages(client, DATABASE_ID);

  failWith(
    new APIResponseError({
      code: 'object_not_found',
      status: 404,
      message: 'not found',
      headers: {},
      rawBodyText: '',
    })
  );
  await assert.rejects(queryAllDatabasePages(client, DATABASE_ID), /見つかりません/);
  failWith(undefined);
  await queryAllDatabasePages(client, DATABASE_ID);
  assert.equal(calls.retrieve, 2);
});

test('follows cursors but stops querying once the caller stops reading', async () => {
  const { client, calls } = createClient(3);
  assert.deepEqual(
    (await queryAllDatabasePages(client, DATABASE_ID)).map(({ id }) => id),
    ['page-0', 'page-1', 'page-2']
  );

  calls.queries.length = 0;
  for await (const batch of iterateDatabasePages(client, DATABASE_ID)) {
    assert.equal(batch.length, 1);
    break;
  }
  assert.equal(calls.queries.length, 1);
});
