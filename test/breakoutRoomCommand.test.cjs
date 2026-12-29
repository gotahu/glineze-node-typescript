const assert = require('node:assert/strict');
const test = require('node:test');

const { breakoutRoomCommand } = require('../dist/services/discord/commands/BreakoutRoomCommand.js');
const { createCommandContext } = require('./helpers/commandContext.cjs');

function makeContext(subcommand, options) {
  const deletedChannels = [];
  const channels = new Map([
    [
      'breakout-room',
      {
        name: 'BR-1',
        delete: async () => {
          deletedChannels.push('BR-1');
        },
      },
    ],
    [
      'general',
      {
        name: 'general',
        delete: async () => {
          deletedChannels.push('general');
        },
      },
    ],
  ]);

  const guild = { channels: { cache: channels } };
  return { deletedChannels, context: createCommandContext({ subcommand, options, guild }) };
}

test('requires explicit confirmation', async () => {
  const { deletedChannels, context } = makeContext('remove', { confirm: false });

  await breakoutRoomCommand.execute(context);

  assert.deepEqual(deletedChannels, []);
  assert.deepEqual(context.replies, ['実行するには `confirm` をオンにしてください。']);
});

test('removes breakout rooms after confirmation', async () => {
  const { deletedChannels, context } = makeContext('remove', { confirm: true });

  await breakoutRoomCommand.execute(context);

  assert.deepEqual(deletedChannels, ['BR-1']);
  assert.deepEqual(context.replies, ['コマンドを実行しました。']);
});

test('waits for every deletion and reports the rooms that could not be removed', async () => {
  const { deletedChannels, context } = makeContext('remove', { confirm: true });
  context.interaction.guild.channels.cache.set('locked-room', {
    name: 'BR-2',
    delete: async () => {
      throw new Error('Missing Permissions');
    },
  });
  context.interaction.guild.channels.cache.set('slow-room', {
    name: 'BR-3',
    delete: async () => {
      await new Promise((resolve) => globalThis.setImmediate(resolve));
      deletedChannels.push('BR-3');
    },
  });

  await breakoutRoomCommand.execute(context);

  assert.deepEqual(deletedChannels, ['BR-1', 'BR-3']);
  assert.deepEqual(context.replies, ['ブレイクアウトルーム 1 件を削除できませんでした']);
});

test('creates the requested number of rooms and always answers', async () => {
  const created = [];
  const context = createCommandContext({
    subcommand: 'create',
    options: { count: 2 },
    guild: { channels: { create: async ({ name }) => created.push(name) } },
  });

  await breakoutRoomCommand.execute(context);

  assert.deepEqual(created, ['BR-1', 'BR-2']);
  assert.deepEqual(context.replies, ['コマンドを実行しました。']);
});
