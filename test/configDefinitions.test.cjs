const assert = require('node:assert/strict');
const test = require('node:test');

const {
  CONFIG_DEFINITIONS,
  ConfigValidationError,
  isSensitiveConfigKey,
  normalizeConfigValue,
} = require('../dist/config/definitions.js');
const {
  ConfigService,
  ConfigEffectError,
  ConfigPartialUpdateError,
} = require('../dist/config/service.js');
const { ConfigStore } = require('../dist/config/store.js');

const existingPages = () => new Map(Object.keys(CONFIG_DEFINITIONS).map((key) => [key, {}]));

test('defines every configuration key currently consumed by the application', () => {
  const expected = [
    'bashotori_remind_threadid',
    'countdown_channelid',
    'countdown_date',
    'countdown_message',
    'countdown_notify_days',
    'countdown_title',
    'discord_and_notion_pairs_databaseid',
    'discord_general_channelid',
    'facility_databaseid',
    'practice_announcement_template_page_id',
    'practice_databaseid',
    'practice_remind_threadid',
    'reminder_databaseid',
    'sesame_app_api_key',
    'sesame_app_api_url',
    'sesame_device_publickey',
    'sesame_device_uuid',
    'sesame_enabled',
    'sesame_message_when_loading',
    'sesame_message_when_locked',
    'sesame_message_when_unlocked',
    'shukin_databaseid',
  ];

  assert.deepEqual(Object.keys(CONFIG_DEFINITIONS).sort(), expected);
});

test('normalizes shared countdown inputs and rejects invalid identifiers', () => {
  assert.equal(normalizeConfigValue('countdown_notify_days', '1, 30,1,0'), '30,1,0');
  assert.equal(normalizeConfigValue('countdown_date', '2028-02-29'), '2028-02-29');
  assert.throws(() => normalizeConfigValue('countdown_date', '2027-02-29'), ConfigValidationError);
  assert.throws(
    () => normalizeConfigValue('practice_remind_threadid', 'not-a-discord-id'),
    ConfigValidationError
  );
  assert.equal(
    normalizeConfigValue('practice_databaseid', '0123456789abcdef0123456789abcdef'),
    '0123456789abcdef0123456789abcdef'
  );
  assert.equal(
    normalizeConfigValue(
      'reminder_databaseid',
      'https://app.notion.com/p/11111111111111111111111111111111'
    ),
    '11111111111111111111111111111111'
  );
  assert.equal(
    normalizeConfigValue(
      'practice_databaseid',
      'https://app.notion.com/p/example-workspace/22222222222222222222222222222222?v=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&source=copy_link'
    ),
    '22222222222222222222222222222222'
  );
  assert.throws(
    () =>
      normalizeConfigValue(
        'practice_databaseid',
        'https://example.com/22222222222222222222222222222222?v=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
      ),
    ConfigValidationError
  );
  assert.equal(normalizeConfigValue('sesame_enabled', 'true'), 'true');
  assert.throws(() => normalizeConfigValue('sesame_enabled', 'yes'), ConfigValidationError);
});

test('classifies secrets without exposing their values', () => {
  assert.equal(isSensitiveConfigKey('sesame_app_api_key'), true);
  assert.equal(isSensitiveConfigKey('sesame_device_publickey'), true);
  assert.equal(isSensitiveConfigKey('countdown_title'), false);
  assert.equal(isSensitiveConfigKey('future_webhook_secret'), true);
});

test('validates all updates before writing and runs only relevant effects', async () => {
  const updates = [];
  const effects = [];
  const repository = {
    pages: existingPages(),
    load: async () => ({ values: new Map(), pages: new Map() }),
    update: async (key, value) => updates.push([key, value]),
  };
  const service = new ConfigService(repository, new ConfigStore());
  service.setEffectHandlers({
    'bot-profile': () => effects.push('bot-profile'),
    sesame: () => effects.push('sesame'),
  });

  await service.updateMany({
    countdown_title: '演奏会',
    countdown_date: '2028-02-29',
  });
  assert.deepEqual(updates, [
    ['countdown_title', '演奏会'],
    ['countdown_date', '2028-02-29'],
  ]);
  assert.deepEqual(effects, ['bot-profile']);

  updates.length = 0;
  await assert.rejects(
    service.updateMany({ countdown_title: '変更前', countdown_date: '2027-02-29' }),
    ConfigValidationError
  );
  assert.deepEqual(updates, []);
});

test('reloads persistent state after a partial multi-update failure', async () => {
  let writes = 0;
  let loads = 0;
  const repository = {
    pages: existingPages(),
    load: async () => {
      loads++;
      return { values: new Map([['countdown_title', 'Notion上の値']]), pages: new Map() };
    },
    update: async () => {
      writes++;
      if (writes === 2) throw new Error('Notion unavailable');
    },
  };
  const store = new ConfigStore();
  store.values.set('countdown_title', '古い値');
  const service = new ConfigService(repository, store);

  await assert.rejects(
    service.updateMany({ countdown_title: '新しい値', countdown_date: '2028-02-29' }),
    ConfigPartialUpdateError
  );
  assert.equal(loads, 1);
  assert.equal(store.get('countdown_title'), 'Notion上の値');
});

test('reports effect failures separately after persisting settings and runs remaining effects', async () => {
  const updates = [];
  const effects = [];
  const repository = {
    pages: existingPages(),
    load: async () => ({ values: new Map(), pages: new Map() }),
    update: async (key, value) => updates.push([key, value]),
  };
  const store = new ConfigStore();
  const service = new ConfigService(repository, store);
  service.setEffectHandlers({
    'bot-profile': async () => {
      effects.push('bot-profile');
      throw new Error('Discord unavailable');
    },
    'practice-template': () => effects.push('practice-template'),
  });

  await assert.rejects(
    service.updateMany({
      countdown_title: '保存済み',
      practice_announcement_template_page_id: '0123456789abcdef0123456789abcdef',
    }),
    (error) => error instanceof ConfigEffectError && error.failedEffects.includes('bot-profile')
  );
  assert.equal(store.get('countdown_title'), '保存済み');
  assert.equal(updates.length, 2);
  assert.deepEqual(effects.sort(), ['bot-profile', 'practice-template']);
});

test('refreshes changed shared settings and applies each relevant effect once', async () => {
  const effects = [];
  const store = new ConfigStore();
  store.values.set('countdown_title', '古い演奏会');
  store.values.set('countdown_date', '2028-02-29');
  store.values.set('sesame_enabled', 'false');
  const repository = {
    pages: existingPages(),
    load: async () => ({
      values: new Map([
        ['countdown_title', '新しい演奏会'],
        ['countdown_date', '2028-03-01'],
        ['sesame_enabled', 'true'],
      ]),
      pages: new Map(),
    }),
  };
  const service = new ConfigService(repository, store);
  service.setEffectHandlers({
    'bot-profile': () => effects.push('bot-profile'),
    sesame: () => effects.push('sesame'),
  });

  const changed = await service.refresh();

  assert.deepEqual(changed.sort(), ['countdown_date', 'countdown_title', 'sesame_enabled']);
  assert.equal(store.get('countdown_title'), '新しい演奏会');
  assert.deepEqual(effects.sort(), ['bot-profile', 'sesame']);

  effects.length = 0;
  assert.deepEqual(await service.refresh(), []);
  assert.deepEqual(effects, []);
});
