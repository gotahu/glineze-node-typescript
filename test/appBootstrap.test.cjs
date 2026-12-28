const assert = require('node:assert/strict');
const test = require('node:test');

const { createConfigEffectHandlers, formatDiscordLogMessage, main } = require('../dist/app.js');
const { ConfigService } = require('../dist/config/service.js');
const { ConfigStore } = require('../dist/config/store.js');
const { logger } = require('../dist/utils/logger.js');

test('main delegates service initialization without starting services on module import', async (t) => {
  const originalInfo = logger.info;
  const messages = [];
  logger.info = async (message) => {
    messages.push(message);
  };
  t.after(() => {
    logger.info = originalInfo;
  });
  let initialized = false;

  await main(async () => {
    initialized = true;
  });

  assert.equal(initialized, true);
  assert.deepEqual(messages, ['glineze アプリケーションを起動します']);
});

test('formats Discord logs without a timestamp', () => {
  const timestamp = new Date('2026-08-04T09:52:40.070Z');

  assert.equal(
    formatDiscordLogMessage({ level: 'INFO', message: '練習を1件取得しました。', timestamp }),
    '[INFO] 練習を1件取得しました。'
  );
});

test('reports a rejected practice template as a failed config effect', async (t) => {
  t.mock.method(logger, 'error', async () => {});
  let updated = true;
  const configs = new ConfigService(
    { pages: new Map(), load: async () => ({ values: new Map(), pages: new Map() }) },
    new ConfigStore()
  );
  configs.setEffectHandlers(
    createConfigEffectHandlers({
      notion: {
        practiceTemplateService: { reload: async () => ({ updated, message: '採用できません' }) },
        reloadReminderService: () => {},
      },
      discord: { client: {} },
      sesame: { reloadConfiguration: () => {} },
    })
  );

  // カウントダウンが未設定でも、再読込は成功する。
  await configs.reload();

  updated = false;
  await assert.rejects(configs.reload(), (error) => {
    assert.deepEqual(error.failedEffects, ['practice-template']);
    assert.match(error.message, /練習連絡テンプレート/);
    return true;
  });
});
