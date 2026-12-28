const assert = require('node:assert/strict');
const test = require('node:test');
const { inspect } = require('node:util');

const {
  ReminderService,
  parseJstDateTime,
  tomorrowAtNine,
} = require('../dist/services/reminder/ReminderService.js');
const { ReminderRepository } = require('../dist/services/reminder/ReminderRepository.js');
const { BoundedSet } = require('../dist/utils/boundedSet.js');
const { logger } = require('../dist/utils/logger.js');

test('parses strict reminder date-times in Asia/Tokyo', () => {
  const now = new Date('2026-08-10T00:00:00.000Z');
  assert.equal(parseJstDateTime('2026-08-11 19:30', now).toISOString(), '2026-08-11T10:30:00.000Z');
  assert.equal(
    parseJstDateTime('２０２６-０８-１１ １９:３０', now).toISOString(),
    '2026-08-11T10:30:00.000Z'
  );
  assert.equal(parseJstDateTime('2026-02-29 10:00', now), undefined);
  assert.equal(parseJstDateTime('2026/08/11 19:30', now), undefined);
  assert.equal(parseJstDateTime('2026-08-10 09:00', now), undefined);
});

test('calculates tomorrow 9:00 in Asia/Tokyo', () => {
  assert.equal(
    tomorrowAtNine(new Date('2026-08-10T14:30:00.000Z')).toISOString(),
    '2026-08-11T00:00:00.000Z'
  );
});

test('delivers a due reminder to a thread and safely expands @全員', async () => {
  const service = new ReminderService({}, 'database-id');
  const calls = [];
  const reminder = {
    pageId: 'page-id',
    name: '確認',
    message: '確認してください @全員',
    scheduledAt: new Date('2026-08-10T01:00:00.000Z'),
    guildId: 'guild-id',
    destinationId: 'thread-id',
    destinationType: 'thread',
    creatorId: 'creator-id',
    mentionRoleId: 'role-id',
    status: 'pending',
    attempts: 0,
  };
  service.repository.findStaleProcessing = async () => [];
  service.repository.findDue = async () => [reminder];
  service.repository.markProcessing = async (...args) => calls.push(['processing', ...args]);
  service.repository.markSent = async (...args) => calls.push(['sent', ...args]);
  service.repository.markDeliveryFailure = async (...args) => calls.push(['failed', ...args]);
  const sends = [];
  const discord = {
    channels: {
      fetch: async () => ({
        isSendable: () => true,
        guild: {
          id: 'guild-id',
          roles: { fetch: async () => ({ id: 'role-id' }) },
        },
        send: async (payload) => {
          sends.push(payload);
          return { id: 'message-id' };
        },
      }),
    },
  };

  await service.dispatchDue(discord, new Date('2026-08-10T01:00:10.000Z'));

  assert.match(sends[0].content, /<@&role-id>/);
  assert.deepEqual(sends[0].allowedMentions, {
    parse: [],
    users: ['creator-id'],
    roles: ['role-id'],
  });
  assert.equal(
    calls.some(([type]) => type === 'sent'),
    true
  );
  assert.equal(
    calls.some(([type]) => type === 'failed'),
    false
  );
});

test('retries a failed delivery without losing the reminder', async () => {
  const service = new ReminderService({}, 'database-id');
  const failures = [];
  const reminder = {
    pageId: 'page-id',
    name: '確認',
    message: '確認',
    scheduledAt: new Date('2026-08-10T01:00:00.000Z'),
    guildId: 'guild-id',
    destinationId: 'missing-channel',
    destinationType: 'channel',
    creatorId: 'creator-id',
    status: 'pending',
    attempts: 0,
  };
  service.repository.findStaleProcessing = async () => [];
  service.repository.findDue = async () => [reminder];
  service.repository.markProcessing = async () => {};
  service.repository.markDeliveryFailure = async (...args) => failures.push(args);

  await service.dispatchDue(
    { channels: { fetch: async () => null } },
    new Date('2026-08-10T01:00:10.000Z')
  );

  assert.equal(failures.length, 1);
  assert.equal(failures[0][3].toISOString(), '2026-08-10T01:01:10.000Z');
});

const NOW = new Date('2026-08-10T01:00:10.000Z');
const SCHEDULED_AT = '2026-08-10T01:00:00.000Z';
const minutesLater = (minutes) => new Date(NOW.getTime() + minutes * 60_000);

function createReminder(pageId, overrides = {}) {
  return {
    pageId,
    name: pageId,
    message: pageId,
    scheduledAt: new Date('2026-08-10T01:00:00.000Z'),
    guildId: 'guild-id',
    destinationId: 'channel-id',
    destinationType: 'channel',
    creatorId: 'creator-id',
    status: 'pending',
    attempts: 0,
    ...overrides,
  };
}

function createDispatchSubject(t, overrides = {}) {
  const errors = t.mock.method(logger, 'error', async () => {});
  const service = new ReminderService({}, 'database-id');
  Object.assign(service.repository, {
    findStaleProcessing: async () => [],
    findDue: async () => [],
    markProcessing: async () => {},
    markSent: async () => {},
    markDeliveryFailure: async () => {},
    restorePending: async () => {},
    ...overrides,
  });
  const sends = [];
  const discord = {
    channels: {
      fetch: async () => ({
        isSendable: () => true,
        guild: { id: 'guild-id' },
        send: async ({ content }) => {
          sends.push(content.split('\n')[2]);
          return { id: `message-${sends.length}` };
        },
      }),
    },
  };
  return { service, discord, sends, errors };
}

test('never resends a delivered reminder when recording it in Notion fails', async (t) => {
  const reminder = createReminder('delivered');
  const failures = [];
  const restored = [];
  const records = [];
  let notionDown = true;
  const { service, discord, sends } = createDispatchSubject(t, {
    // 記録できないあいだは、待機中・処理中のどちらの検索にも現れ続ける最悪の状態を再現する。
    findDue: async () => [reminder],
    restorePending: async (target) => restored.push(target),
    markDeliveryFailure: async (...args) => failures.push(args),
    markSent: async (...args) => {
      if (notionDown) throw new Error('Notion unavailable');
      records.push(args);
    },
  });

  await service.dispatchDue(discord, NOW);
  service.repository.findStaleProcessing = async () => [reminder];
  await service.dispatchDue(discord, minutesLater(1));
  await service.dispatchDue(discord, minutesLater(11));
  notionDown = false;
  await service.dispatchDue(discord, minutesLater(20));
  await service.dispatchDue(discord, minutesLater(21));

  assert.deepEqual(sends, ['delivered']);
  assert.deepEqual(failures, []);
  assert.deepEqual(restored, []);
  assert.equal(records.length, 1);
  assert.equal(records[0][1], 'message-1');
  assert.equal(records[0][2], NOW);
});

test('continues with other reminders when one cannot be locked or updated', async (t) => {
  const attempts = [];
  const failing = (name) => async (reminder) => {
    attempts.push([name, reminder.pageId]);
    if (reminder.pageId.startsWith('bad')) throw new Error('Notion unavailable');
  };
  const { service, discord, sends, errors } = createDispatchSubject(t, {
    findStaleProcessing: async () => [createReminder('bad-stale'), createReminder('good-stale')],
    findDue: async () => [
      createReminder('bad-expired', { scheduledAt: new Date('2026-08-10T00:00:00.000Z') }),
      createReminder('bad-lock'),
      createReminder('good'),
    ],
    restorePending: failing('restore'),
    markDeliveryFailure: failing('failure'),
    markProcessing: failing('lock'),
  });

  await service.dispatchDue(discord, NOW);

  assert.deepEqual(attempts, [
    ['restore', 'bad-stale'],
    ['restore', 'good-stale'],
    ['failure', 'bad-expired'],
    ['lock', 'bad-lock'],
    ['lock', 'good'],
  ]);
  assert.deepEqual(sends, ['good']);
  assert.equal(errors.mock.callCount(), 3);

  await service.dispatchDue(discord, minutesLater(1));
  assert.equal(errors.mock.callCount(), 3, 'the same failure is not logged every minute');
});

function createPage(
  id,
  { message = id, destination = 'channel-id', scheduledAt = SCHEDULED_AT, retryAt } = {}
) {
  const text = (value) => ({ type: 'rich_text', rich_text: value ? [{ plain_text: value }] : [] });
  return {
    id,
    properties: {
      Name: { type: 'title', title: [{ plain_text: id }] },
      Message: text(message),
      'Scheduled At': { type: 'date', date: { start: scheduledAt } },
      'Next Retry At': { type: 'date', date: retryAt ? { start: retryAt } : null },
      'Guild ID': text('guild-id'),
      'Destination ID': text(destination),
      'Creator ID': text('creator-id'),
      Status: { type: 'select', select: { name: 'pending' } },
      Attempts: { type: 'number', number: 0 },
    },
  };
}

test('skips unreadable Notion rows and reports each of them once', async (t) => {
  const errors = t.mock.method(logger, 'error', async () => {});
  let results = [createPage('broken', { message: '' }), createPage('valid')];
  const repository = new ReminderRepository(
    {
      databases: { retrieve: async () => ({ data_sources: [{ id: 'source-id' }] }) },
      dataSources: { query: async () => ({ results }) },
    },
    'database-id'
  );
  const ids = (reminders) => reminders.map(({ pageId }) => pageId);

  assert.deepEqual(ids(await repository.findDue(NOW)), ['valid']);
  assert.deepEqual(ids(await repository.findStaleProcessing(NOW)), ['valid']);
  assert.deepEqual(ids(await repository.listPendingByCreator('creator-id')), ['valid']);
  assert.equal(errors.mock.callCount(), 1);

  results = [createPage('broken'), createPage('valid')];
  assert.deepEqual(ids(await repository.findDue(NOW)), ['broken', 'valid']);
});

/** 絞り込み済みのページを、予定日時の順に pageSize 件ずつ返す Notion の代わり。 */
function createPagedRepository(pages) {
  const requests = [];
  const repository = new ReminderRepository(
    {
      databases: { retrieve: async () => ({ data_sources: [{ id: 'source-id' }] }) },
      dataSources: {
        query: async (request) => {
          requests.push(request);
          const start = Number(request.start_cursor ?? 0);
          const end = start + request.page_size;
          return {
            results: pages.slice(start, end),
            has_more: end < pages.length,
            next_cursor: end < pages.length ? String(end) : null,
          };
        },
      },
    },
    'database-id'
  );
  return { repository, requests };
}

test('finds deliverable reminders behind more than 100 waiting for a retry', async () => {
  const retryAt = minutesLater(5).toISOString();
  const waiting = Array.from({ length: 100 }, (_, index) =>
    createPage(`waiting-${index}`, { retryAt })
  );
  const { repository, requests } = createPagedRepository([...waiting, createPage('due-101')]);

  const due = await repository.findDue(NOW);

  assert.deepEqual(
    due.map(({ pageId }) => pageId),
    ['due-101']
  );
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0].sorts, [{ property: 'Scheduled At', direction: 'ascending' }]);
});

test('takes the 50 earliest due reminders without reading further pages', async () => {
  const pages = Array.from({ length: 250 }, (_, index) => createPage(`due-${index}`));
  const { repository, requests } = createPagedRepository(pages);

  const due = await repository.findDue(NOW);

  assert.equal(due.length, 50);
  assert.equal(due.at(-1).pageId, 'due-49');
  assert.equal(requests.length, 1);
});

test('restores every stale reminder and lists all 20 pending reminders', async () => {
  const { repository } = createPagedRepository(
    Array.from({ length: 101 }, (_, index) => createPage(`page-${index}`))
  );

  assert.equal((await repository.findStaleProcessing(NOW)).length, 101);
  assert.equal((await repository.listPendingByCreator('creator-id')).length, 20);
});

test('forgets the oldest reported problems instead of growing without limit', () => {
  const reported = new BoundedSet(2);
  assert.deepEqual(
    ['a', 'a', 'b', 'c', 'c', 'a'].map((value) => reported.add(value)),
    [true, false, true, true, false, true]
  );
  assert.equal(reported.size, 2);
});

test('remembers a delivery for an hour after it was finally recorded', async (t) => {
  const reminder = createReminder('delayed');
  const overwritten = [];
  let notionDown = true;
  const { service, discord, sends } = createDispatchSubject(t, {
    findDue: async () => [reminder],
    markSent: async () => {
      if (notionDown) throw new Error('Notion unavailable');
    },
    markDeliveryFailure: async ({ pageId }) => overwritten.push(pageId),
  });

  await service.dispatchDue(discord, NOW);
  notionDown = false;
  await service.dispatchDue(discord, minutesLater(120));
  // 記録の直後は、Notion の検索にまだ古い状態で現れることがある。
  await service.dispatchDue(discord, minutesLater(121));
  await service.dispatchDue(discord, minutesLater(180));
  assert.deepEqual(overwritten, []);
  assert.deepEqual(sends, ['delayed']);

  service.repository.findDue = async () => [];
  await service.dispatchDue(discord, minutesLater(181));
  assert.equal(service.deliveries.size, 0);
});

test('keeps no message body and limits how many records are retried per tick', async (t) => {
  let due = Array.from({ length: 12 }, (_, index) => createReminder(`secret-body-${index}`));
  due = due.map((reminder, index) => ({ ...reminder, pageId: `page-${index}` }));
  const recorded = [];
  const { service, discord, sends } = createDispatchSubject(t, {
    findDue: async () => due,
    markSent: async ({ pageId }) => {
      recorded.push(pageId);
      throw Object.assign(new Error('Notion unavailable'), { status: 503 });
    },
  });

  await service.dispatchDue(discord, NOW);
  assert.equal(sends.length, 12);
  assert.doesNotMatch(inspect(service.deliveries, { depth: 5 }), /secret-body/);

  due = [];
  const perTick = [];
  for (const minute of [1, 1, 1]) {
    recorded.length = 0;
    await service.dispatchDue(discord, minutesLater(minute));
    perTick.push([...recorded]);
  }
  assert.deepEqual(
    perTick.map((pages) => pages.length),
    [5, 5, 2]
  );
  assert.equal(new Set(perTick.flat()).size, 12);
});

test('gives up recording permanent errors at once and others after a day without resending', async (t) => {
  for (const [status, attemptsAfterFirst] of [
    [400, 0],
    [404, 0],
    [503, 1],
  ]) {
    const reminder = createReminder(`failure-${status}`);
    let attempts = 0;
    const { service, discord, sends, errors } = createDispatchSubject(t, {
      findDue: async () => [reminder],
      findStaleProcessing: async () => [reminder],
      markSent: async () => {
        attempts++;
        throw Object.assign(new Error('rejected'), { status });
      },
    });

    await service.dispatchDue(discord, NOW);
    await service.dispatchDue(discord, minutesLater(29));
    assert.equal(attempts, 1 + attemptsAfterFirst);

    await service.dispatchDue(discord, minutesLater(24 * 60));
    await service.dispatchDue(discord, minutesLater(25 * 60 + 1));
    assert.equal(attempts, 1 + attemptsAfterFirst * 2);
    assert.equal(service.deliveries.size, 0);
    assert.deepEqual(sends, [reminder.pageId]);
    assert.ok(errors.mock.calls.some(({ arguments: [message] }) => /あきらめました/.test(message)));
    errors.mock.restore();
  }
});
