const assert = require('node:assert/strict');
const test = require('node:test');

const { config } = require('../dist/config.js');
const { CronService } = require('../dist/services/cron/CronService.js');
const countdownFunctions = require('../dist/services/discord/functions/CountdownFunctions.js');
const practiceFunctions = require('../dist/services/notion/practiceFunctions.js');
const allMembersRole = require('../dist/services/discord/allMembersRole.js');
const { logger } = require('../dist/utils/logger.js');

function patch(t, object, key, value) {
  const original = object[key];
  object[key] = value;
  t.after(() => {
    object[key] = original;
  });
}

test.beforeEach((t) => {
  config.notionConfigs.clear();
  t.mock.method(logger, 'info', async () => {});
});
test.after(() => config.notionConfigs.clear());

const tick = () => new Promise((resolve) => globalThis.setImmediate(resolve));

/** 起動時に外部へ触れる処理を差し替え、登録された定期処理を名前で取り出せるようにする。 */
async function startCron(t, { services = {}, loginLinks, nextRun = null } = {}) {
  const calls = { profile: 0, roles: 0 };
  patch(t, countdownFunctions, 'updateBotProfile', () => {
    calls.profile++;
  });
  patch(t, allMembersRole, 'synchronizeAllMembersRole', async () => {
    calls.roles++;
  });
  const errors = t.mock.method(logger, 'error', async () => {});
  const jobs = new Map();
  const destroyed = [];
  const schedule = (expression, task, options) => {
    assert.equal(jobs.has(options.name), false, `${options.name} is registered twice`);
    jobs.set(options.name, { expression, run: task, options });
    return { getNextRun: () => nextRun, destroy: () => destroyed.push(options.name) };
  };
  const cron = new CronService({ discord: { client: {} }, notion: {}, ...services }, loginLinks);
  await cron.start(schedule);
  return { calls, cron, destroyed, errors, jobs, schedule };
}

test('registers every job once in JST without overlapping runs', async (t) => {
  const { calls, cron, jobs, schedule } = await startCron(t, {
    services: { discord: { client: {}, sesameDiscordService: {} }, sesame: {} },
    loginLinks: { rotate: async () => {}, setNextRotationAt: () => {} },
  });
  await cron.start(schedule);
  await tick();

  assert.deepEqual(Object.fromEntries([...jobs].map(([name, job]) => [name, job.expression])), {
    Botのプロフィール更新: '1 0 * * *',
    カウントダウン通知: '1 0 * * *',
    設定の同期: '* * * * *',
    練習連絡: '0 17 * * *',
    場所取り通知: '0 8 * * *',
    リマインダーの配信: '* * * * *',
    '「全員」ロールの同期': '0 4 * * *',
    Sesameの状態更新: '*/5 * * * *',
    管理画面のログインリンク更新: '5 4 * * *',
  });
  for (const [name, { options }] of jobs) {
    assert.deepEqual(options, { name, timezone: 'Asia/Tokyo', noOverlap: true });
  }
  assert.deepEqual(calls, { profile: 1, roles: 1 }, 'only these jobs also run at startup');
});

test('leaves out the jobs of integrations that are not available', async (t) => {
  const { jobs } = await startCron(t);
  assert.equal(jobs.size, 7);
  assert.equal(jobs.has('Sesameの状態更新'), false);
  assert.equal(jobs.has('管理画面のログインリンク更新'), false);
});

test('passes the configured destinations to the practice jobs', async (t) => {
  config.notionConfigs.set('practice_remind_threadid', 'practice-thread');
  config.notionConfigs.set('bashotori_remind_threadid', 'place-thread');
  const sent = [];
  patch(t, practiceFunctions, 'notifyPractice', async (_services, options) => sent.push(options));
  patch(t, practiceFunctions, 'remindPracticesToChannel', async (_services, id) => sent.push(id));
  const { errors, jobs } = await startCron(t);

  await jobs.get('練習連絡').run();
  await jobs.get('場所取り通知').run();

  assert.deepEqual(sent, [{ channelId: 'practice-thread', daysFromToday: 1 }, 'place-thread']);
  assert.equal(errors.mock.callCount(), 0);
});

test('uses the reminder service that is current when the job runs', async (t) => {
  const notion = {};
  const { errors, jobs } = await startCron(t, { services: { notion } });
  const reminders = jobs.get('リマインダーの配信');
  await reminders.run();

  const clients = [];
  notion.reminderService = { dispatchDue: async (client) => clients.push(client) };
  await reminders.run();

  assert.equal(clients.length, 1);
  assert.equal(errors.mock.callCount(), 0);
});

test('rotates the login link at startup and reports each next rotation', async (t) => {
  let rotations = 0;
  const reported = [];
  const nextRun = new Date('2026-08-08T19:05:00.000Z');
  const { errors, jobs } = await startCron(t, {
    nextRun,
    loginLinks: {
      rotate: async () => {
        rotations++;
        throw new Error('already logged without secrets');
      },
      setNextRotationAt: (value) => reported.push(value),
    },
  });
  await tick();
  await jobs.get('管理画面のログインリンク更新').run();

  assert.equal(rotations, 2);
  assert.deepEqual(reported, [nextRun, nextRun]);
  assert.equal(errors.mock.callCount(), 0);
});

test('waits for asynchronous jobs and contains their failures', async (t) => {
  const updates = [];
  let failure;
  patch(t, countdownFunctions, 'sendCountdownMessage', async () => {
    await tick();
    throw new Error('Discord unavailable');
  });
  const { errors, jobs } = await startCron(t, {
    services: {
      discord: {
        client: {},
        sesameDiscordService: {
          updateSesameStatusAllVoiceChannels: async (status) => {
            await tick();
            if (failure === 'update') throw new Error('Discord unavailable');
            updates.push(status);
          },
        },
      },
      sesame: {
        isEnabled: () => failure !== 'disabled',
        getSesameDeviceStatus: async () => {
          if (failure === 'status') throw new Error('Sesame unavailable');
          return 'locked';
        },
      },
    },
  });
  const sesame = jobs.get('Sesameの状態更新');

  await sesame.run();
  failure = 'disabled';
  await sesame.run();
  assert.deepEqual(updates, ['locked']);
  assert.equal(errors.mock.callCount(), 0);
  for (failure of ['status', 'update']) await sesame.run();
  await jobs.get('カウントダウン通知').run();

  assert.deepEqual(
    errors.mock.calls.map(({ arguments: [message, { error }] }) => [message, error.message]),
    [
      [
        '定期処理「Sesameの状態更新」に失敗しました: Error: Sesame unavailable',
        'Sesame unavailable',
      ],
      [
        '定期処理「Sesameの状態更新」に失敗しました: Error: Discord unavailable',
        'Discord unavailable',
      ],
      [
        '定期処理「カウントダウン通知」に失敗しました: Error: Discord unavailable',
        'Discord unavailable',
      ],
    ]
  );
});

test('stops every task and waits for the job that is still running', async (t) => {
  let finish;
  let dispatches = 0;
  const reminderService = {
    dispatchDue: () => {
      dispatches++;
      return new Promise((resolve) => (finish = resolve));
    },
  };
  const { cron, destroyed, jobs } = await startCron(t, {
    services: { notion: { reminderService } },
  });
  const reminders = jobs.get('リマインダーの配信');
  const running = reminders.run();
  await reminders.run(); // 重なった実行は、何もせずに終わる。
  assert.equal(dispatches, 1);

  let stopped = false;
  const stopping = cron.stop().then(() => (stopped = true));
  await tick();
  assert.deepEqual(destroyed, [...jobs.keys()]);
  assert.equal(stopped, false);
  finish();
  await Promise.all([running, stopping]);
  assert.equal(stopped, true);
});

test('leaves no node-cron task behind after stopping', async (t) => {
  patch(t, countdownFunctions, 'updateBotProfile', () => {});
  patch(t, allMembersRole, 'synchronizeAllMembersRole', async () => {});
  // CronService と同じ ESM 版を読む。CommonJS 版とは、登録の一覧を共有しない。
  const nodeCron = await import('node-cron');
  const cron = new CronService({ discord: { client: {} }, notion: {} });
  t.after(() => cron.stop());
  await cron.start();
  assert.equal(nodeCron.getTasks().size, 7);
  await cron.stop();
  assert.equal(nodeCron.getTasks().size, 0);
});
