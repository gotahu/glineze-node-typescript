const assert = require('node:assert/strict');
const test = require('node:test');

const RELAY_GUILD_ID = '999999999999999999';
globalThis.process.env.DISCORD_VOID_GUILD_ID = RELAY_GUILD_ID;

const { ChannelType, Collection, PermissionsBitField } = require('discord.js');
const { SesameDiscordService } = require('../dist/services/discord/sesameDiscordService.js');
const { logger } = require('../dist/utils/logger.js');

function createChannel(guildId, { name = '倉庫｜取得中', allow = [], deny = [], edit } = {}) {
  const calls = { names: [], edits: [] };
  const overwrite = { allow: new PermissionsBitField(allow), deny: new PermissionsBitField(deny) };
  return {
    calls,
    id: `voice-${guildId}`,
    name,
    type: ChannelType.GuildVoice,
    guild: { id: guildId },
    permissionOverwrites: {
      cache: new Collection([[guildId, overwrite]]),
      edit: edit ?? (async (...args) => calls.edits.push(args)),
    },
    setName: async (value) => calls.names.push(value),
  };
}

/** guilds は、サーバーIDと既存の表示用チャンネル（なければ undefined）の対応。 */
function createSubject(guilds, { unavailable = [] } = {}) {
  const created = [];
  const cache = new Map(
    Object.entries(guilds).map(([id, channel]) => [
      id,
      {
        id,
        available: !unavailable.includes(id),
        channels: {
          cache: new Collection(channel ? [[channel.id, channel]] : []),
          create: async ({ name }) => {
            created.push([id, name]);
            return createChannel(id, { name });
          },
        },
      },
    ])
  );
  const service = new SesameDiscordService({
    discord: { client: { guilds: { cache } } },
    sesame: { getSesameLockStatusMessage: () => '施錠中' },
  });
  return { service, created, update: () => service.updateSesameStatusAllVoiceChannels({}) };
}

test('still updates the channel name when the permission update is rejected', async (t) => {
  const errors = t.mock.method(logger, 'error', async () => {});
  const channel = createChannel('guild', {
    edit: async () => {
      throw new Error('Missing Permissions');
    },
  });
  const { service } = createSubject({ guild: channel });

  await service.updateSesameStatusVoiceChannel('guild', 'locked');

  assert.deepEqual(channel.calls.names, ['倉庫｜施錠中']);
  assert.equal(errors.mock.callCount(), 1);
});

test('sends nothing to Discord when the name and permissions are already correct', async () => {
  const channel = createChannel('guild', {
    name: '倉庫｜施錠中',
    allow: ['ViewChannel'],
    deny: ['Connect'],
  });
  await createSubject({ guild: channel }).update();
  assert.deepEqual(channel.calls, { names: [], edits: [] });

  const open = createChannel('guild', { name: '倉庫｜施錠中', allow: ['ViewChannel', 'Connect'] });
  await createSubject({ guild: open }).update();
  assert.deepEqual(open.calls.edits, [['guild', { ViewChannel: true, Connect: false }]]);
});

test('creates a channel only when a single server could show it', async (t) => {
  const errors = t.mock.method(logger, 'error', async () => {});

  const single = createSubject({ main: undefined, [RELAY_GUILD_ID]: undefined });
  await single.update();
  assert.deepEqual(single.created, [['main', '倉庫｜施錠中']]);

  const existing = createSubject({ main: createChannel('main'), other: undefined });
  await existing.update();
  assert.deepEqual(existing.created, []);

  const outage = createSubject({ main: undefined }, { unavailable: ['main'] });
  await outage.update();
  assert.deepEqual(outage.created, []);
  assert.equal(errors.mock.callCount(), 0);

  const ambiguous = createSubject({ main: undefined, other: undefined });
  await ambiguous.update();
  await ambiguous.update();
  assert.deepEqual(ambiguous.created, []);
  assert.equal(errors.mock.callCount(), 1);
});
