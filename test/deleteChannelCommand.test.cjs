const assert = require('node:assert/strict');
const test = require('node:test');

const {
  deleteChannelCommand,
} = require('../dist/services/discord/commands/DeleteChannelCommand.js');
const { logger } = require('../dist/utils/logger.js');
const { createCommandContext } = require('./helpers/commandContext.cjs');

function makeContext(confirm, channelId = 'target-channel') {
  const deletedChannels = [];
  const channel = {
    delete: async () => {
      deletedChannels.push('target-channel');
    },
  };
  const context = createCommandContext({
    options: { confirm, channel: { id: channelId } },
    guild: { channels: { cache: new Map([['target-channel', channel]]) } },
  });
  return { channel, context, deletedChannels };
}

test('requires explicit confirmation', async () => {
  const { context, deletedChannels } = makeContext(false);

  await deleteChannelCommand.execute(context);

  assert.deepEqual(deletedChannels, []);
  assert.deepEqual(context.replies, ['削除するには `confirm` をオンにしてください。']);
});

test('deletes the channel after confirmation', async () => {
  const { context, deletedChannels } = makeContext(true);

  await deleteChannelCommand.execute(context);

  assert.deepEqual(deletedChannels, ['target-channel']);
  assert.deepEqual(context.replies, ['チャンネルを削除しました']);
});

test('reports a missing channel and a failed deletion', async (t) => {
  t.mock.method(logger, 'error', async () => {});
  const missing = makeContext(true, 'other-channel');
  await deleteChannelCommand.execute(missing.context);
  assert.deepEqual(missing.context.replies, ['チャンネルが見つかりません']);

  const failing = makeContext(true);
  failing.channel.delete = async () => {
    throw new Error('Missing Permissions');
  };
  await deleteChannelCommand.execute(failing.context);
  assert.match(failing.context.replies[0], /エラーが発生しました: .*Missing Permissions/);
});
