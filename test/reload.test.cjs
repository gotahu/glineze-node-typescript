const assert = require('node:assert/strict');
const test = require('node:test');

const { config, configService } = require('../dist/config.js');
const {
  ConfigEffectError,
  ConfigPartialUpdateError,
  ConfigService,
} = require('../dist/config/service.js');
const { ConfigStore } = require('../dist/config/store.js');
const { AdminConsoleService } = require('../dist/services/admin/adminConsoleService.js');
const { handleReloadCommand } = require('../dist/services/discord/commands/ReloadCommand.js');
const { NotionService } = require('../dist/services/notion/notionService.js');
const { logger } = require('../dist/utils/logger.js');

const EFFECTS = ['bot-profile', 'practice-template', 'reminder', 'sesame'];

function createConfigs(values = {}, overrides = {}) {
  const notion = new Map(Object.entries(values));
  const store = new ConfigStore();
  store.replace(notion);
  const repository = {
    pages: new Map(),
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

test('/reload applies the shared reload and reports the template result', async (t) => {
  const replies = [];
  const message = { reply: async (content) => replies.push(content) };
  const services = {
    notion: { practiceTemplateService: { getLastReloadResult: () => ({ message: '読込済み' }) } },
  };
  let failure;
  const reload = t.mock.method(configService, 'reload', async () => {
    if (failure) throw failure;
  });
  t.mock.method(logger, 'error', async () => {});

  await handleReloadCommand(message, [], services);
  failure = new ConfigEffectError(['reminder']);
  await handleReloadCommand(message, [], services);
  failure = new Error('Notion unavailable');
  await handleReloadCommand(message, [], services);
  failure = new ConfigEffectError(['practice-template']);
  await handleReloadCommand(message, [], services);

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
