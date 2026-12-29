const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');

globalThis.process.env.SESAME_ENABLED = 'false';
globalThis.process.env.NOTION_AUTOMATION_ENABLED = 'false';
globalThis.process.env.PORT = '0';

const { WebServerService } = require('../dist/services/webapi/webServerService.js');

function createServices() {
  return {
    discord: {
      client: { isReady: () => true },
      stats: {
        dailyMessages: new Map(),
        dailyReactions: new Map(),
        popularEmojis: new Map([['👍', 2]]),
      },
    },
  };
}

test('serves health and status data and stops the listening server', async (t) => {
  const webServer = new WebServerService(createServices());
  t.after(async () => webServer.stop());
  if (!webServer.server.listening) await once(webServer.server, 'listening');

  const address = webServer.server.address();
  assert.equal(typeof address, 'object');
  const origin = `http://127.0.0.1:${address.port}`;

  const health = await globalThis.fetch(`${origin}/health`);
  assert.equal(health.status, 200);
  assert.match(await health.text(), /^This app is running\nversion: \S+\ncommit: \S+$/);

  const status = await globalThis.fetch(`${origin}/api/status`);
  assert.equal(status.status, 200);
  const snapshot = await status.json();
  assert.equal(snapshot.overall, 'operational');
  assert.equal(snapshot.services.find((service) => service.id === 'discord').state, 'operational');
  assert.deepEqual(snapshot.activity.popularReactions, [{ emoji: '👍', count: 2 }]);

  await webServer.stop();
  assert.equal(webServer.server, undefined);
});

test('reports a port that is already in use and can still be stopped', async (t) => {
  const { config } = require('../dist/config.js');
  const { logger } = require('../dist/utils/logger.js');
  const first = new WebServerService(createServices());
  t.after(async () => first.stop());
  if (!first.server.listening) await once(first.server, 'listening');
  t.mock.property(config.app, 'port', first.server.address().port);
  const reported = new Promise((resolve) =>
    t.mock.method(logger, 'error', async (m) => resolve(m))
  );

  const second = new WebServerService(createServices());

  assert.match(await reported, /起動できませんでした.*EADDRINUSE/);
  await second.stop();
});
