const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const net = require('node:net');
const test = require('node:test');

const { createShutdownSteps } = require('../dist/app.js');
const { runShutdown } = require('../dist/shutdown.js');
const { logger } = require('../dist/utils/logger.js');

test('stops the HTTP server, the jobs and Discord in this order', async (t) => {
  t.mock.method(logger, 'info', async () => {});
  t.after(() => logger.removeAllListeners('discordLog'));
  logger.on('discordLog', () => {});
  const order = [];
  const stop = (name) => async () => {
    order.push(`${name}:start`);
    await new Promise((resolve) => globalThis.setImmediate(resolve));
    order.push(`${name}:end`);
  };
  const steps = createShutdownSteps({
    discord: { client: { destroy: stop('discord') } },
    cron: { stop: stop('cron') },
    web: { stop: stop('web') },
  });

  assert.equal(await runShutdown(steps), true);
  assert.deepEqual(order, [
    'web:start',
    'web:end',
    'cron:start',
    'cron:end',
    'discord:start',
    'discord:end',
  ]);
  assert.equal(logger.listenerCount('discordLog'), 0);
});

test('keeps stopping the rest after a failure or a step that never ends', async (t) => {
  t.mock.method(logger, 'info', async () => {});
  const errors = t.mock.method(logger, 'error', async () => {});
  let discordStopped = false;
  const succeeded = await runShutdown(
    [
      {
        name: 'web',
        stop: () => {
          throw new Error('broken');
        },
      },
      { name: 'cron', stop: () => new Promise(() => {}) },
      { name: 'discord', stop: () => void (discordStopped = true) },
    ],
    20
  );

  assert.equal(succeeded, false);
  assert.equal(discordStopped, true);
  assert.equal(errors.mock.callCount(), 2);
});

/** 実際の Web サーバー・管理画面・node-cron を動かす。Discord と Notion だけを差し替える。 */
const CHILD = `
  const { createShutdownSteps } = require('./dist/app.js');
  const { registerShutdownSignals, runShutdown } = require('./dist/shutdown.js');
  const { configService } = require('./dist/config.js');
  const { CronService } = require('./dist/services/cron/CronService.js');
  const { WebServerService } = require('./dist/services/webapi/webServerService.js');
  configService.refresh = async () => [];
  const intervals = new Set();
  // 同じ名前の const を作ると、ほかのモジュールからの参照先まで変わってしまう。
  const original = { set: setInterval, clear: clearInterval };
  globalThis.setInterval = (...args) => {
    const timer = original.set(...args);
    intervals.add(timer);
    return timer;
  };
  globalThis.clearInterval = (timer) => {
    intervals.delete(timer);
    original.clear(timer);
  };
  const discord = {
    client: {
      isReady: () => true,
      guilds: { cache: new Map(), fetch: async () => new Map() },
      destroy: async () => console.log('discord destroyed'),
    },
  };
  (async () => {
    const services = { discord, notion: {} };
    const cron = new CronService(services);
    await cron.start();
    const web = new WebServerService(services, {
      admin: { sessionSecret: 'x'.repeat(32), sessionTtlMs: 1000, consoleService: {} },
    });
    const steps = createShutdownSteps({ web, cron, discord });
    const announce = () => console.log('port=' + web.server.address().port);
    if (process.argv[1] === 'signal') registerShutdownSignals(() => steps);
    if (web.server.listening) announce();
    else web.server.once('listening', announce);
    if (process.argv[1] === 'natural') {
      if (intervals.size === 0) throw new Error('the session timer should be running');
      await runShutdown(steps);
      console.log('intervals=' + intervals.size);
    }
  })().catch((error) => {
    console.error(error);
    process.exit(1);
  });
`;

async function startChild(t, mode) {
  const child = spawn(globalThis.process.execPath, ['-e', CHILD, mode], {
    env: {
      PATH: globalThis.process.env.PATH,
      NODE_ENV: 'test',
      PORT: '0',
      DISCORD_BOT_TOKEN: 'test-only-token',
      NOTION_TOKEN: 'test-only-token',
      NOTION_CONFIGURATION_DATABASEID: 'test-database',
    },
  });
  t.after(() => child.kill('SIGKILL'));
  const state = { child, output: '' };
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk) => (state.output += chunk));
  }
  state.exited = once(child, 'exit');
  return state;
}

test('leaves no timer or handle that keeps the process alive', { timeout: 15_000 }, async (t) => {
  // process.exit を呼ばないので、止め忘れがあればプロセスが残り、時間切れになる。
  const state = await startChild(t, 'natural');
  const [code] = await state.exited;
  assert.equal(code, 0, state.output);
  assert.match(state.output, /intervals=0/);
});

test(
  'exits cleanly on SIGTERM and SIGINT with an open connection',
  { timeout: 15_000 },
  async (t) => {
    await Promise.all(
      ['SIGTERM', 'SIGINT'].map(async (signal) => {
        const state = await startChild(t, 'signal');
        while (!/port=\d+/.test(state.output)) await once(state.child.stdout, 'data');
        const port = Number(state.output.match(/port=(\d+)/)[1]);
        // 応答を受け取った後も接続を保つ、keep-alive のクライアント。
        const socket = net.connect(port, '127.0.0.1');
        t.after(() => socket.destroy());
        socket.on('error', () => {});
        socket.write('GET /health HTTP/1.1\r\nHost: localhost\r\n\r\n');
        await once(socket, 'data');

        state.child.kill(signal);
        const [code, killedBy] = await state.exited;
        assert.deepEqual([code, killedBy], [0, null], state.output);
        const order = ['HTTPの受付を停止', '定期処理を停止', 'discord destroyed'].map((text) =>
          state.output.indexOf(text)
        );
        assert.ok(order[0] >= 0 && order[0] < order[1] && order[1] < order[2], state.output);
      })
    );
  }
);
