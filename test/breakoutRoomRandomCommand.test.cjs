const assert = require('node:assert/strict');
const test = require('node:test');

const { Collection } = require('discord.js');
const { breakoutRoomCommand } = require('../dist/services/discord/commands/BreakoutRoomCommand.js');
const { createCommandContext } = require('./helpers/commandContext.cjs');

function makeContext(confirm = true) {
  const moves = [];
  const breakoutRoom = {
    id: 'breakout-room',
    name: 'BR-1',
    isVoiceBased: () => true,
  };
  const voiceMembers = new Collection([
    [
      'member-1',
      {
        displayName: 'Member One',
        voice: {
          setChannel: async (channel) => {
            moves.push(['member-1', channel.id]);
          },
        },
      },
    ],
    [
      'member-2',
      {
        displayName: 'Member Two',
        voice: {
          setChannel: async (channel) => {
            moves.push(['member-2', channel.id]);
          },
        },
      },
    ],
  ]);
  const voiceChannel = { members: voiceMembers };
  const channels = new Collection([['breakout-room', breakoutRoom]]);

  const guild = {
    channels: { cache: channels },
    voiceStates: { cache: new Map([['caller', { channel: voiceChannel }]]) },
  };
  return {
    context: createCommandContext({ subcommand: 'random', options: { confirm }, guild }),
    moves,
  };
}

test('requires confirmation before moving members', async () => {
  const { context, moves } = makeContext(false);

  await breakoutRoomCommand.execute(context);

  assert.deepEqual(moves, []);
  assert.deepEqual(context.replies, ['実行するには `confirm` をオンにしてください。']);
});

test('moves members after confirmation', async () => {
  const { context, moves } = makeContext();

  await breakoutRoomCommand.execute(context);

  assert.deepEqual(
    moves.toSorted(),
    [
      ['member-1', 'breakout-room'],
      ['member-2', 'breakout-room'],
    ].toSorted()
  );
  assert.deepEqual(context.replies, ['メンバーをランダムにブレイクアウトルームに分配しました']);
});

test('waits for the moves and reports members that could not be moved', async () => {
  const { context, moves } = makeContext();
  const members = context.interaction.guild.voiceStates.cache.get('caller').channel.members;
  members.get('member-1').voice.setChannel = async () => {
    await new Promise((resolve) => globalThis.setImmediate(resolve));
    throw new Error('Missing Permissions');
  };

  await breakoutRoomCommand.execute(context);

  assert.deepEqual(moves, [['member-2', 'breakout-room']]);
  assert.deepEqual(context.replies, [
    'メンバー 2 人のうち 1 人を、ブレイクアウトルームへ移動できませんでした',
  ]);
});
