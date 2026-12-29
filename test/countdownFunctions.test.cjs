const assert = require('node:assert/strict');
const test = require('node:test');

const { config, configService } = require('../dist/config.js');
const {
  calculateDiffBetweenTodayAndEventDate,
  forceSendCountdownMessage,
  sendCountdownMessage,
  renderCountdownMessage,
  updateBotProfile,
} = require('../dist/services/discord/functions/CountdownFunctions.js');
const { countdownCommand } = require('../dist/services/discord/commands/CountdownCommand.js');
const {
  updateBotProfileCommand,
} = require('../dist/services/discord/commands/UpdateBotProfileCommand.js');
const { createCommandContext } = require('./helpers/commandContext.cjs');

function jstDateString(daysFromToday) {
  return new Date(Date.now() + 9 * 60 * 60 * 1000 + daysFromToday * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
}

function setCountdownConfig(overrides = {}) {
  config.notionConfigs.clear();
  const values = {
    countdown_date: jstDateString(7),
    countdown_title: 'テスト演奏会',
    countdown_message: '{title}まであと{days}日',
    countdown_channelid: 'countdown-channel',
    countdown_notify_days: '30,7,1,0',
    discord_general_channelid: 'general-channel',
    ...overrides,
  };
  for (const [key, value] of Object.entries(values)) config.notionConfigs.set(key, value);
}

test.beforeEach(() => setCountdownConfig());
test.after(() => config.notionConfigs.clear());

test('calculates whole calendar days in Asia/Tokyo', (t) => {
  const originalLog = globalThis.console.log;
  globalThis.console.log = () => {};
  t.after(() => {
    globalThis.console.log = originalLog;
  });

  assert.equal(calculateDiffBetweenTodayAndEventDate(), 7);
  config.notionConfigs.set('countdown_date', jstDateString(0));
  assert.equal(calculateDiffBetweenTodayAndEventDate(), 0);
});

test('formats and sends a forced countdown notification', async (t) => {
  const originalLog = globalThis.console.log;
  globalThis.console.log = () => {};
  t.after(() => {
    globalThis.console.log = originalLog;
  });
  const sends = [];

  await forceSendCountdownMessage({
    discord: {
      sendStringsToChannel: async (messages, channelId) => sends.push({ messages, channelId }),
    },
  });

  assert.deepEqual(sends, [
    {
      messages: ['テスト演奏会まであと7日'],
      channelId: 'countdown-channel',
    },
  ]);
});

test('falls back to the general channel when no countdown channel is set', async (t) => {
  setCountdownConfig({ countdown_channelid: '' });
  const channels = [];
  await forceSendCountdownMessage({
    discord: { sendStringsToChannel: async (_messages, channelId) => channels.push(channelId) },
  });
  assert.deepEqual(channels, ['general-channel']);

  t.mock.method(configService, 'refresh', async () => {});
  const channel = createCommandContext({ subcommand: 'channel' });
  await countdownCommand.execute(channel);
  for (const key of ['discord_general_channelid', 'countdown_message']) {
    config.notionConfigs.delete(key);
  }
  const info = createCommandContext({ subcommand: 'info' });
  await countdownCommand.execute(info);
  assert.match(channel.replies[0], /general-channel/);
  assert.match(info.replies[0], /メッセージ: 未設定\n.*\nチャンネル: 未設定/);
});

test('renders both readable double-brace and legacy countdown placeholders', () => {
  assert.equal(
    renderCountdownMessage('{{title}}まであと{{days}}日', '定期演奏会', 8),
    '定期演奏会まであと8日'
  );
  assert.equal(renderCountdownMessage('{title}: {days}', '定期演奏会', 8), '定期演奏会: 8');
});

test('only sends scheduled notifications on configured remaining days', async (t) => {
  const originalLog = globalThis.console.log;
  globalThis.console.log = () => {};
  t.after(() => {
    globalThis.console.log = originalLog;
  });
  const sends = [];
  const services = {
    discord: {
      sendStringsToChannel: async (messages, channelId) => sends.push({ messages, channelId }),
    },
  };

  await sendCountdownMessage(services);
  assert.equal(sends.length, 1);

  config.notionConfigs.set('countdown_notify_days', '30,1,0');
  await sendCountdownMessage(services);
  assert.equal(sends.length, 1);
});

test('skips the bot profile without a countdown but rejects an invalid date', () => {
  const activities = [];
  const discord = { client: { user: { setActivity: (message) => activities.push(message) } } };

  for (const key of ['countdown_title', 'countdown_date']) {
    setCountdownConfig({ [key]: '' });
    assert.equal(updateBotProfile(discord), false);
    config.notionConfigs.delete(key);
    assert.equal(updateBotProfile(discord), false);
  }
  assert.deepEqual(activities, []);

  setCountdownConfig({ countdown_date: 'not-a-date' });
  assert.throws(() => updateBotProfile(discord), /無効な日付/);

  setCountdownConfig();
  assert.equal(updateBotProfile(discord), true);
  assert.deepEqual(activities, ['テスト演奏会まで 7 日']);
});

test('/update-bot-profile tells whether the profile was updated', async () => {
  const activities = [];
  const services = {
    discord: { client: { user: { setActivity: (message) => activities.push(message) } } },
  };
  const updated = createCommandContext({ services });
  await updateBotProfileCommand.execute(updated);
  assert.deepEqual(activities, ['テスト演奏会まで 7 日']);
  assert.deepEqual(updated.replies, ['BOTプロフィールを更新しました']);

  setCountdownConfig({ countdown_title: '' });
  const skipped = createCommandContext({ services });
  await updateBotProfileCommand.execute(skipped);
  assert.equal(activities.length, 1);
  assert.match(skipped.replies[0], /未設定のため/);
});
