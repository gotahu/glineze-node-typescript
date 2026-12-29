const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const test = require('node:test');

const { config } = require('../dist/config.js');
const { SesameService } = require('../dist/services/sesame/sesameService.js');
const { SesameLockStatus } = require('../dist/types/types.js');
const { sesameCommand } = require('../dist/services/discord/commands/SesameCommand.js');
const { logger } = require('../dist/utils/logger.js');
const { createCommandContext } = require('./helpers/commandContext.cjs');

const SETTINGS = {
  sesame_enabled: 'true',
  sesame_app_api_url: 'https://sesame.example/api/sesame2',
  sesame_app_api_key: 'api-key',
  sesame_device_uuid: 'device-uuid',
  sesame_device_publickey: 'public-key',
};

function configure(overrides = {}) {
  config.notionConfigs.clear();
  for (const [key, value] of Object.entries({ ...SETTINGS, ...overrides })) {
    if (value !== undefined) config.notionConfigs.set(key, value);
  }
}

test.beforeEach(() => configure());
test.after(() => config.notionConfigs.clear());

test('starts with the integration disabled when its settings are incomplete', (t) => {
  const errors = t.mock.method(logger, 'error', async () => {});
  for (const overrides of [
    { sesame_app_api_key: undefined, sesame_device_uuid: undefined },
    { sesame_app_api_url: 'not a url' },
  ]) {
    configure(overrides);
    assert.equal(new SesameService().isEnabled(), false);
  }
  assert.match(
    errors.mock.calls[0].arguments[1].error.message,
    /sesame_app_api_key, sesame_device_uuid/
  );
});

test('stops the running integration and reports settings that became incomplete', () => {
  const service = new SesameService();
  assert.equal(service.isEnabled(), true);
  assert.equal(service.getSesameLockStatusMessage(SesameLockStatus.Locked), '🔐施錠中');

  configure({ sesame_app_api_key: undefined, sesame_message_when_locked: 'しまっています' });
  assert.throws(() => service.reloadConfiguration(), /sesame_app_api_key/);
  assert.equal(service.isEnabled(), false);

  configure({ sesame_message_when_locked: 'しまっています' });
  service.reloadConfiguration();
  assert.equal(service.isEnabled(), true);
  assert.equal(service.getSesameLockStatusMessage(SesameLockStatus.Locked), 'しまっています');
});

test('keeps the whole API path with or without a trailing slash and sets a time limit', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push([new globalThis.URL(url), options]);
    return globalThis.Response.json({ histories: [], cursor: 0 });
  });

  for (const suffix of ['', '/']) {
    configure({ sesame_app_api_url: SETTINGS.sesame_app_api_url + suffix });
    await new SesameService().getSesameDeviceStatus();
  }

  for (const [url, options] of requests) {
    assert.equal(
      url.origin + url.pathname,
      'https://sesame.example/api/sesame2/device-uuid/history'
    );
    assert.equal(url.searchParams.get('a'), 'public-key');
    assert.equal(options.headers['x-api-key'], 'api-key');
    assert.ok(options.signal instanceof globalThis.AbortSignal);
  }
  assert.equal(requests.length, 2);
});

test('reads the latest history over HTTP and reports why a request failed', async (t) => {
  const errors = t.mock.method(logger, 'error', async () => {});
  const respond = {
    success: (res) =>
      res.end(JSON.stringify({ histories: [{ type: 1, timeStamp: 1_000 }], cursor: 1 })),
    rejected: (res) => {
      res.statusCode = 403;
      res.end('{}');
    },
    malformed: (res) => res.end('<html>'),
    unexpected: (res) => res.end('{}'),
    // 応答の途中で止まる。
    stalled: (res) => res.write('{'),
  };
  let mode = 'success';
  const server = createServer((_req, res) => respond[mode](res));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  configure({ sesame_app_api_url: `http://127.0.0.1:${server.address().port}/api` });
  const timeout = globalThis.AbortSignal.timeout;
  t.mock.method(globalThis.AbortSignal, 'timeout', (ms) => {
    assert.equal(ms, 10_000);
    return timeout.call(globalThis.AbortSignal, mode === 'stalled' ? 50 : ms);
  });
  const service = new SesameService();

  assert.deepEqual(await service.getSesameDeviceStatus(), {
    lockStatus: SesameLockStatus.Locked,
    latestType: 1,
    timestamp: new Date(1_000),
  });
  for (const [failure, reason] of [
    ['rejected', /HTTP 403/],
    ['malformed', /JSON/],
    ['unexpected', /Invalid Sesame API response/],
    ['stalled', /10秒以内に応答がありませんでした/],
  ]) {
    mode = failure;
    errors.mock.resetCalls();
    const { lockStatus } = await service.getSesameDeviceStatus();
    assert.equal(lockStatus, SesameLockStatus.Error, failure);
    assert.match(errors.mock.calls[0].arguments[0], reason);
  }
});

test('/sesame shows the time in Japan and hides internal errors', async (t) => {
  t.mock.method(logger, 'error', async () => {});
  let status = { lockStatus: 1, timestamp: new Date('2026-12-28T15:30:00.000Z') };
  const sesame = {
    isEnabled: () => true,
    getSesameLockStatusMessage: () => '施錠中',
    getSesameDeviceStatus: async () => {
      if (!status) throw new Error('internal detail');
      return status;
    },
  };

  const context = createCommandContext({ services: { sesame } });
  const { replies } = context;
  await sesameCommand.execute(context);
  status = { lockStatus: 3, timestamp: new Date(0) };
  await sesameCommand.execute(context);
  status = undefined;
  await sesameCommand.execute(context);

  assert.match(replies[0], /2026-12-29 00:30:00/);
  assert.match(replies[1], /不明/);
  assert.doesNotMatch(replies[2], /internal detail/);
});
