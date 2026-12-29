const assert = require('node:assert/strict');
const test = require('node:test');

const { config, configService } = require('../dist/config.js');
const {
  ConfigEffectError,
  ConfigPartialUpdateError,
  ConfigService,
} = require('../dist/config/service.js');
const { ConfigStore } = require('../dist/config/store.js');
const { CONFIG_DEFINITIONS } = require('../dist/config/definitions.js');
const { AdminConsoleService } = require('../dist/services/admin/adminConsoleService.js');
const { reloadCommand } = require('../dist/services/discord/commands/ReloadCommand.js');
const { NotionService } = require('../dist/services/notion/notionService.js');
const { logger } = require('../dist/utils/logger.js');
const { createCommandContext } = require('./helpers/commandContext.cjs');

const EFFECTS = ['bot-profile', 'practice-template', 'reminder', 'sesame'];

function createConfigs(values = {}, overrides = {}) {
  const notion = new Map(Object.entries(values));
  const store = new ConfigStore();
  store.replace(notion);
  const repository = {
    pages: new Map(Object.keys(CONFIG_DEFINITIONS).map((key) => [key, {}])),
    load: async () => ({ values: new Map(notion), pages: new Map() }),
    update: async (key, value) => notion.set(key, value),
    ...overrides,
  };
  const configs = new ConfigService(repository, store);
  const effects = [];
  configs.setEffectHandlers(
    Object.fromEntries(EFFECTS.map((effect) => [effect, () => effects.push(effect)]))
  );
  return { configs, notion, effects };
}

test('applies every effect on reload even when no value has changed', async () => {
  const { configs, notion, effects } = createConfigs({ countdown_title: '旧' });

  await configs.reload();
  assert.deepEqual(effects.toSorted(), EFFECTS);

  notion.set('countdown_title', '新');
  await configs.reload();
  assert.equal(configs.get('countdown_title'), '新');
  assert.equal(effects.length, EFFECTS.length * 2);
});

test('runs the same effects from the admin console reload', async () => {
  const { configs, effects } = createConfigs();

  await new AdminConsoleService(configs, { notion: {} }).reloadConfig();

  assert.deepEqual(effects.toSorted(), EFFECTS);
});

test('names the services that could not be updated and still runs the others', async (t) => {
  const errors = t.mock.method(logger, 'error', async () => {});
  const { configs, effects } = createConfigs();
  configs.setEffectHandlers({
    sesame: () => {
      throw new Error('missing key');
    },
    reminder: () => effects.push('reminder'),
  });

  await assert.rejects(configs.reload(), (error) => {
    assert.ok(error instanceof ConfigEffectError);
    assert.match(error.message, /再読込しましたが.*Sesame/);
    return true;
  });
  assert.deepEqual(effects, ['reminder']);
  assert.equal(errors.mock.callCount(), 1);
});

test('applies effects for the settings saved before a partial update failure', async () => {
  let writes = 0;
  const { configs, notion, effects } = createConfigs(
    {},
    {
      update: async (key, value) => {
        if (++writes === 2) throw new Error('Notion unavailable');
        notion.set(key, value);
      },
    }
  );

  await assert.rejects(
    configs.updateMany({ countdown_title: '新', sesame_app_api_url: 'https://example.com' }),
    ConfigPartialUpdateError
  );
  assert.deepEqual(effects, ['bot-profile']);
});

test('keeps the original failure when the reload after a partial update also fails', async () => {
  const failure = new Error('write failed');
  let writes = 0;
  const { configs } = createConfigs(
    {},
    {
      load: async () => {
        throw new Error('load failed');
      },
      update: async () => {
        if (++writes === 2) throw failure;
      },
    }
  );

  await assert.rejects(
    configs.updateMany({ countdown_title: '新', countdown_date: '2028-02-29' }),
    (error) => {
      assert.ok(error instanceof ConfigPartialUpdateError);
      assert.equal(error.cause, failure);
      assert.match(error.message, /再読込にも失敗/);
      return true;
    }
  );
});

test('writes only changed settings and runs only their effects', async () => {
  const writes = [];
  const { configs, effects } = createConfigs(
    { countdown_title: '演奏会', sesame_app_api_url: 'https://example.com' },
    { update: async (key, value) => writes.push([key, value]) }
  );

  assert.deepEqual(
    await configs.updateMany({
      countdown_title: ' 演奏会 ',
      sesame_app_api_url: 'https://example.com',
    }),
    []
  );
  assert.deepEqual(
    await configs.updateMany({
      countdown_title: '新しい演奏会',
      sesame_app_api_url: 'https://example.com',
    }),
    ['countdown_title']
  );

  assert.deepEqual(writes, [['countdown_title', '新しい演奏会']]);
  assert.deepEqual(effects, ['bot-profile']);
});

test('serializes saves and refreshes so that stale values never replace saved ones', async () => {
  const tick = () => new Promise((resolve) => globalThis.setImmediate(resolve));
  const events = [];
  const notion = new Map([['countdown_title', '旧']]);
  const { configs } = createConfigs(
    { countdown_title: '旧' },
    {
      load: async () => {
        events.push('load:start');
        const values = new Map(notion);
        await tick();
        events.push('load:end');
        return { values, pages: new Map() };
      },
      update: async (key, value) => {
        events.push('update:start');
        await tick();
        notion.set(key, value);
        events.push('update:end');
      },
    }
  );

  await Promise.all([
    configs.refresh(),
    configs.updateMany({ countdown_title: '新' }),
    configs.refresh(),
    configs.updateMany({ countdown_title: '最新' }),
  ]);

  assert.equal(configs.get('countdown_title'), '最新');
  for (let index = 0; index < events.length; index += 2) {
    assert.equal(events[index].replace('start', 'end'), events[index + 1]);
  }
});

test('shares a queued refresh and keeps working after a failure', async () => {
  let loads = 0;
  let failure;
  const { configs } = createConfigs(
    {},
    {
      load: async () => {
        loads++;
        if (failure) throw failure;
        return { values: new Map([['countdown_title', '復旧']]), pages: new Map() };
      },
    }
  );

  await Promise.all([configs.refresh(), configs.refresh(), configs.refresh()]);
  assert.equal(loads, 1);

  failure = new Error('Notion unavailable');
  await assert.rejects(configs.refresh(), failure);
  failure = undefined;
  await configs.refresh();
  assert.equal(loads, 3);
  assert.equal(configs.get('countdown_title'), '復旧');
});

test('/reload applies the shared reload and reports the template result', async (t) => {
  const context = createCommandContext({
    services: {
      notion: { practiceTemplateService: { getLastReloadResult: () => ({ message: '読込済み' }) } },
    },
  });
  const { replies } = context;
  let failure;
  const reload = t.mock.method(configService, 'reload', async () => {
    if (failure) throw failure;
  });
  t.mock.method(logger, 'error', async () => {});

  await reloadCommand.execute(context);
  failure = new ConfigEffectError(['reminder']);
  await reloadCommand.execute(context);
  failure = new Error('Notion unavailable');
  await reloadCommand.execute(context);
  failure = new ConfigEffectError(['practice-template']);
  await reloadCommand.execute(context);

  assert.equal(reload.mock.callCount(), 4);
  assert.equal(replies[0], 'config をリロードしました\n読込済み');
  assert.match(replies[1], /リマインダー/);
  assert.match(replies[2], /エラーが発生しました/);
  assert.match(replies[3], /反映できませんでした.*練習連絡テンプレート\n読込済み/);
});

test('replaces the reminder service only when its database changes', (t) => {
  t.after(() => config.notionConfigs.clear());
  config.notionConfigs.set('reminder_databaseid', 'first');
  const notion = new NotionService();
  const first = notion.reminderService;
  assert.ok(first);

  notion.reloadReminderService();
  assert.equal(notion.reminderService, first);

  config.notionConfigs.set('reminder_databaseid', 'second');
  notion.reloadReminderService();
  assert.notEqual(notion.reminderService, first);

  config.notionConfigs.delete('reminder_databaseid');
  notion.reloadReminderService();
  assert.equal(notion.reminderService, undefined);
});
