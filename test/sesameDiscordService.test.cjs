const assert = require('node:assert/strict');
const test = require('node:test');

const { ChannelType, Collection } = require('discord.js');
const { SesameDiscordService } = require('../dist/services/discord/sesameDiscordService.js');
const { logger } = require('../dist/utils/logger.js');

test('still updates the channel name when the permission update is rejected', async (t) => {
  const errors = t.mock.method(logger, 'error', async () => {});
  const names = [];
  const channel = {
    id: 'voice',
    name: '倉庫｜取得中',
    type: ChannelType.GuildVoice,
    guild: { id: 'guild' },
    permissionOverwrites: {
      edit: async () => {
        throw new Error('Missing Permissions');
      },
    },
    setName: async (name) => names.push(name),
  };
  const guild = { channels: { cache: new Collection([['voice', channel]]) } };
  const service = new SesameDiscordService({
    discord: { client: { guilds: { cache: new Map([['guild', guild]]) } } },
    sesame: { getSesameLockStatusMessage: () => '施錠中' },
  });

  await service.updateSesameStatusVoiceChannel('guild', 'locked');

  assert.deepEqual(names, ['倉庫｜施錠中']);
  assert.equal(errors.mock.callCount(), 1);
});
