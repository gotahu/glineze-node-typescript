const assert = require('node:assert/strict');
const test = require('node:test');

const { config, configService } = require('../dist/config.js');
const {
  handleSlashCommand,
  slashCommandData,
} = require('../dist/services/discord/slashCommands.js');
const { logger } = require('../dist/utils/logger.js');
// 1コマンド1定義へ移行する前のコードから書き出した、登録データと、実行可否・公開範囲の一覧。
// コマンドを意図して変えたときは、差分を確かめてからこのファイルも直す。
const expected = require('./fixtures/slashCommands.json');

const SUBCOMMAND_OPTION = 1;
const REJECTED = /いずれかのロールが必要です/;

const ACTORS = {
  admin: { inGuild: true, roles: ['運営'] },
  member: { inGuild: true, roles: ['団員'] },
  dm: { inGuild: false },
};

/** コマンドを実行し、本人だけに見える応答か、実行を拒否されたかを調べる。引数の読み取りで処理を止める。 */
async function observe(commandName, subcommand, { inGuild, roles }) {
  const stop = () => {
    throw new Error('stop before side effects');
  };
  const defers = [];
  const replies = [];
  await handleSlashCommand(
    {
      commandName,
      user: { id: 'user' },
      options: {
        getSubcommand: () => subcommand,
        getString: stop,
        getInteger: stop,
        getBoolean: stop,
        getChannel: stop,
      },
      inGuild: () => inGuild,
      guild: inGuild ? {} : null,
      member: inGuild ? { roles: { cache: new Map(roles.map((name) => [name, { name }])) } } : null,
      deferReply: async (options) => defers.push(options),
      editReply: async (content) => replies.push(content),
      followUp: async () => {},
    },
    {}
  );
  assert.equal(defers.length, 1);
  assert.ok(replies.length > 0, `${commandName} ${subcommand ?? ''} should always answer`);
  return `${defers[0].flags ? 'ephemeral' : 'public'}/${REJECTED.test(replies[0]) ? 'rejected' : 'allowed'}`;
}

async function observeAll() {
  const observed = {};
  for (const { name, options = [] } of slashCommandData) {
    const subcommands = options.filter(({ type }) => type === SUBCOMMAND_OPTION);
    for (const subcommand of subcommands.length ? subcommands.map((item) => item.name) : [null]) {
      const row = {};
      for (const [actor, attributes] of Object.entries(ACTORS)) {
        row[actor] = await observe(name, subcommand, attributes);
      }
      observed[[name, subcommand].filter(Boolean).join(' ')] = row;
    }
  }
  return observed;
}

test('registers exactly the same command data as before the migration', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(slashCommandData)), expected.data);
});

test('keeps who may run each command and who can see its answer', async (t) => {
  config.notionConfigs.clear();
  t.mock.method(logger, 'error', async () => {});
  t.mock.method(logger, 'info', async () => {});
  t.mock.method(configService, 'refresh', async () => {});
  t.mock.method(configService, 'reload', async () => {});
  assert.deepEqual(await observeAll(), expected.access);
});
