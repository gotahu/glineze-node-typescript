const assert = require('node:assert/strict');
const test = require('node:test');

const { config } = require('../dist/config.js');
const { PracticeService } = require('../dist/services/notion/practiceService.js');
const {
  notifyPractice,
  remindPracticesToChannel,
} = require('../dist/services/notion/practiceFunctions.js');
const { logger } = require('../dist/utils/logger.js');
const queryUtils = require('../dist/utils/notion/queryUtils.js');
const propertyUtils = require('../dist/utils/notion/propertyUtils.js');

function patchNotionUtilities(t, { query, getString, getRelation }) {
  const originalQuery = queryUtils.queryAllDatabasePages;
  const originalGetString = propertyUtils.getStringPropertyValue;
  const originalGetRelation = propertyUtils.getRelationPropertyValue;
  queryUtils.queryAllDatabasePages = query;
  propertyUtils.getStringPropertyValue = getString;
  propertyUtils.getRelationPropertyValue = getRelation;
  t.after(() => {
    queryUtils.queryAllDatabasePages = originalQuery;
    propertyUtils.getStringPropertyValue = originalGetString;
    propertyUtils.getRelationPropertyValue = originalGetRelation;
  });
}

test.beforeEach(() => config.notionConfigs.clear());
test.after(() => config.notionConfigs.clear());

test('maps a Notion practice page to the current Practice model', async (t) => {
  config.notionConfigs.set('practice_databaseid', 'practice-db');
  let receivedFilter;
  const page = {
    id: 'practice-1',
    url: 'https://notion.example/practice-1',
    values: {
      タイトル: '合奏',
      時間: '18:00–21:00',
      練習内容: '全曲',
      練習連絡: '次回は (Mon) です',
    },
  };
  const place = { values: { タイトル: '市民ホール' } };
  patchNotionUtilities(t, {
    query: async (_client, databaseId, filter) => {
      assert.equal(databaseId, 'practice-db');
      receivedFilter = filter;
      return [page];
    },
    getString: (target, key) => target.values[key],
    getRelation: async (_client, target, key) => {
      assert.equal(target, page);
      assert.equal(key, '練習場所');
      return [place];
    },
  });

  const service = new PracticeService(
    {},
    {
      renderPractice: async (target) => target.values['練習連絡'],
    }
  );
  const practices = await service.retrievePracticesForRelativeDay(1);

  assert.match(receivedFilter.date.equals, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(receivedFilter.property, '日付');
  assert.equal(practices.length, 1);
  assert.deepEqual(
    { ...practices[0], date: undefined },
    {
      id: 'practice-1',
      url: 'https://notion.example/practice-1',
      title: '合奏',
      date: undefined,
      time: '18:00–21:00',
      content: '全曲',
      place: '市民ホール',
      announceText: '次回は (月) です',
    }
  );
  assert.ok(practices[0].date instanceof Date);
});

test('preserves the original Notion failure as the cause', async (t) => {
  config.notionConfigs.set('practice_databaseid', 'practice-db');
  const notionFailure = new Error('Notion unavailable');
  patchNotionUtilities(t, {
    query: async () => {
      throw notionFailure;
    },
    getString: () => undefined,
    getRelation: async () => [],
  });

  await assert.rejects(new PracticeService({}, {}).retrievePracticesForRelativeDay(1), (error) => {
    assert.equal(error.message, 'Failed to retrieve practices');
    assert.equal(error.cause, notionFailure);
    return true;
  });
});

test('sends all practice announcement texts to the requested channel', async () => {
  const sends = [];
  const services = {
    notion: {
      practiceService: {
        retrievePracticesForRelativeDay: async (days) => {
          assert.equal(days, 1);
          return [{ announceText: '連絡A' }, { announceText: '連絡B' }];
        },
      },
    },
    discord: {
      sendStringsToChannel: async (messages, channelId) => sends.push({ messages, channelId }),
    },
  };

  const result = await notifyPractice(services, {
    channelId: 'practice-channel',
    daysFromToday: 1,
  });

  assert.deepEqual(sends, [{ messages: ['連絡A', '連絡B'], channelId: 'practice-channel' }]);
  assert.deepEqual(result, { practiceCount: 2, sentCount: 2, failedCount: 0 });
});

test('does not send when there is no practice to announce', async () => {
  const services = {
    notion: {
      practiceService: { retrievePracticesForRelativeDay: async () => [] },
    },
    discord: {
      sendStringsToChannel: async () => assert.fail('should not send an empty notification'),
    },
  };

  const result = await notifyPractice(services, {
    channelId: 'practice-channel',
    daysFromToday: 1,
  });

  assert.deepEqual(result, { practiceCount: 0, sentCount: 0, failedCount: 0 });
});

test('does not send a failure-looking message when practice announcement text is empty', async () => {
  const services = {
    notion: {
      practiceService: { retrievePracticesForRelativeDay: async () => [{ announceText: '' }] },
    },
    discord: {
      sendStringsToChannel: async () => assert.fail('should not send an empty notification'),
    },
  };

  const result = await notifyPractice(services, {
    channelId: 'practice-channel',
    daysFromToday: 1,
  });

  assert.deepEqual(result, { practiceCount: 1, sentCount: 0, failedCount: 0 });
});

const practiceA = {
  title: '練習A',
  url: 'https://example.com/a',
  place: 'ホールA',
  date: new Date('2026-08-10T00:00:00+09:00'),
};
const practiceB = {
  title: '練習B',
  url: 'https://example.com/b',
  place: 'ホールB',
  date: new Date('2026-08-10T00:00:00+09:00'),
};

function createReminderSubject(t, { facilities, practices, send = async () => {} }) {
  config.notionConfigs.set('facility_databaseid', 'facility-db');
  patchNotionUtilities(t, {
    query: async (_client, databaseId) => {
      assert.equal(databaseId, 'facility-db');
      return facilities.map(([name, days]) => ({ values: { タイトル: name, リマインド: days } }));
    },
    getString: (target, key) => target.values[key],
    getRelation: async () => [],
  });
  const sends = [];
  const requestedDays = [];
  const services = {
    notion: {
      client: {},
      practiceService: {
        findPracticesForRelativeDay: async (days) => {
          requestedDays.push(days);
          return practices(days);
        },
      },
    },
    discord: {
      sendStringsToChannel: async (messages, channelId) => {
        await send(messages[0]);
        sends.push({ messages, channelId });
      },
    },
  };
  return { services, sends, requestedDays };
}

test('sends one place reminder per practice with only its own link', async (t) => {
  const { services, sends, requestedDays } = createReminderSubject(t, {
    facilities: [
      ['ホールA', '7'],
      ['ホールB', '14'],
    ],
    practices: (days) => (days === 7 ? [practiceA] : [practiceB]),
  });

  const result = await remindPracticesToChannel(services, 'reminder-channel');

  assert.deepEqual(result, {
    practiceCount: 2,
    sentCount: 2,
    failedCount: 0,
    invalidFacilityCount: 0,
  });
  assert.deepEqual(requestedDays, [7, 14]);
  assert.ok(sends.every(({ channelId }) => channelId === 'reminder-channel'));
  assert.deepEqual(
    sends.map(({ messages }) => messages.join().match(/\[.*\)/g)),
    [['[練習A](https://example.com/a)'], ['[練習B](https://example.com/b)']]
  );
});

test('queries practices once per reminder day and ignores duplicated facilities', async (t) => {
  const { services, sends, requestedDays } = createReminderSubject(t, {
    facilities: [
      ['ホールA', '7'],
      ['ホールB', '7'],
      ['ホールA', '7'],
      ['ホールC', 'なし'],
    ],
    practices: () => [practiceA, practiceB, { ...practiceA, url: 'other', place: '別の会場' }],
  });

  const result = await remindPracticesToChannel(services, 'reminder-channel');

  assert.deepEqual(requestedDays, [7]);
  assert.equal(sends.length, 2);
  assert.equal(result.invalidFacilityCount, 1);
});

test('accepts only non-negative integers as reminder days', async (t) => {
  const { services, requestedDays } = createReminderSubject(t, {
    facilities: [
      ['ホールA', ' 0 '],
      ['ホールB', '-3'],
      ['ホールC', '7, 14'],
      ['ホールD', '7日前'],
      ['ホールE', '1.5'],
      ['ホールF', '99999999999'],
    ],
    practices: () => [],
  });

  const result = await remindPracticesToChannel(services, 'reminder-channel');

  assert.deepEqual(requestedDays, [0]);
  assert.equal(result.invalidFacilityCount, 5);
});

test('identifies practices by page ID when their URLs are not unique', async (t) => {
  const { services, sends } = createReminderSubject(t, {
    facilities: [['ホールA', '7']],
    practices: () => [
      { ...practiceA, id: 'practice-1' },
      { ...practiceA, id: 'practice-2', title: '練習A2' },
    ],
  });

  await remindPracticesToChannel(services, 'reminder-channel');

  assert.equal(sends.length, 2);
});

/** 「長い練習」だけ連絡文が2,000文字を超える、同じ日の練習2件。 */
function createOversizedSubject(t) {
  config.notionConfigs.set('practice_databaseid', 'practice-db');
  config.notionConfigs.set('facility_databaseid', 'facility-db');
  const pages = ['長い練習', '普通の練習'].map((title) => ({
    id: title,
    url: `https://example.com/${title}`,
    properties: {
      タイトル: { type: 'title', title: [{ plain_text: title }] },
      練習内容: {
        type: 'rich_text',
        rich_text: [{ plain_text: title === '長い練習' ? 'あ'.repeat(2_000) : '全曲' }],
      },
    },
  }));
  const place = { properties: { タイトル: { type: 'title', title: [{ plain_text: 'ホールA' }] } } };
  const facility = { values: { タイトル: 'ホールA', リマインド: '1' } };
  patchNotionUtilities(t, {
    query: async (_client, databaseId) => (databaseId === 'practice-db' ? pages : [facility]),
    getString: (page, key) =>
      page.values
        ? page.values[key]
        : (page.properties[key]?.title ?? page.properties[key]?.rich_text)?.[0].plain_text,
    getRelation: async () => [place],
  });
  const sends = [];
  return {
    sends,
    services: {
      notion: { client: {}, practiceService: new PracticeService({}) },
      discord: { sendStringsToChannel: async (messages) => sends.push(...messages) },
    },
  };
}

test('sends the other announcements when one exceeds the message limit', async (t) => {
  const errors = t.mock.method(logger, 'error', async () => {});
  const { services, sends } = createOversizedSubject(t);

  const result = await notifyPractice(services, { channelId: 'channel', daysFromToday: 1 });

  assert.deepEqual(result, { practiceCount: 2, sentCount: 1, failedCount: 1 });
  assert.equal(sends.length, 1);
  assert.match(sends[0], /全曲/);
  assert.match(errors.mock.calls[0].arguments[0], /長い練習.*2000 文字を超えています/);
});

test('sends place reminders without rendering announcements', async (t) => {
  const errors = t.mock.method(logger, 'error', async () => {});
  const { services, sends } = createOversizedSubject(t);

  const result = await remindPracticesToChannel(services, 'channel');

  assert.equal(result.sentCount, 2);
  assert.match(sends.join(), /長い練習.*普通の練習/s);
  assert.equal(errors.mock.callCount(), 0);
});

test('reports zero reminders without sending anything', async (t) => {
  const { services, sends } = createReminderSubject(t, {
    facilities: [['ホールA', '7']],
    practices: () => [],
  });

  const result = await remindPracticesToChannel(services, 'reminder-channel');

  assert.equal(result.practiceCount, 0);
  assert.equal(result.sentCount, 0);
  assert.deepEqual(sends, []);
});

test('continues after a failed place reminder and counts the failure', async (t) => {
  const { services, sends } = createReminderSubject(t, {
    facilities: [
      ['ホールA', '7'],
      ['ホールB', '7'],
    ],
    practices: () => [practiceA, practiceB],
    send: async (message) => {
      if (message.includes('練習A')) throw new Error('Missing Access');
    },
  });

  const result = await remindPracticesToChannel(services, 'reminder-channel');

  assert.equal(result.sentCount, 1);
  assert.equal(result.failedCount, 1);
  assert.match(sends[0].messages[0], /練習B/);
});

test('propagates a lookup failure before sending any place reminder', async (t) => {
  const failure = new Error('Notion unavailable');
  const { services, sends } = createReminderSubject(t, {
    facilities: [
      ['ホールA', '7'],
      ['ホールB', '14'],
    ],
    practices: (days) => {
      if (days === 14) throw failure;
      return [practiceA];
    },
  });

  await assert.rejects(remindPracticesToChannel(services, 'reminder-channel'), failure);
  assert.deepEqual(sends, []);
});
