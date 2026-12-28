const assert = require('node:assert/strict');
const test = require('node:test');

const { env } = require('../dist/env.js');
const { DiscordService } = require('../dist/services/discord/discordService.js');
const { logger } = require('../dist/utils/logger.js');

function createService(t) {
  const service = new DiscordService({ notion: {} });
  t.after(() => service.client.destroy());
  return service;
}

test('logs the gateway events that discord.js v14 actually emits', (t) => {
  const errors = t.mock.method(logger, 'error', async () => {});
  const infos = t.mock.method(logger, 'info', async () => {});
  const { client } = createService(t);
  infos.mock.resetCalls();

  client.emit('shardDisconnect', { code: 4004 }, 0);
  client.emit('shardReconnecting', 0);

  assert.match(errors.mock.calls[0].arguments[0], /code=4004/);
  assert.match(infos.mock.calls[0].arguments[0], /再接続/);
});

test('clears the login timeout after the login settles', async (t) => {
  const originalToken = env.DISCORD_BOT_TOKEN;
  env.DISCORD_BOT_TOKEN = 'a.b.c';
  t.after(() => {
    env.DISCORD_BOT_TOKEN = originalToken;
  });
  t.mock.method(logger, 'error', async () => {});
  const service = createService(t);
  const cleared = t.mock.method(globalThis, 'clearTimeout');
  const timers = t.mock.method(globalThis, 'setTimeout');

  service.client.login = async () => 'a.b.c';
  await service.start();
  service.client.login = async () => {
    throw new Error('login failed');
  };
  await assert.rejects(service.start(), /login failed/);

  const loginTimers = timers.mock.calls
    .filter((call) => call.arguments[1] === 15_000)
    .map((call) => call.result);
  assert.equal(loginTimers.length, 2);
  const clearedTimers = cleared.mock.calls.map((call) => call.arguments[0]);
  assert.ok(loginTimers.every((timer) => clearedTimers.includes(timer)));
});
