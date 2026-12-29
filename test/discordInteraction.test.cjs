const assert = require('node:assert/strict');
const test = require('node:test');

const { ChannelType, DiscordAPIError, RESTJSONErrorCodes } = require('discord.js');
const { handleReactionAdd } = require('../dist/services/discord/discordInteraction.js');
const { logger } = require('../dist/utils/logger.js');

const services = { discord: { incrementReactionCount() {}, recordEmojiUsage() {} } };
const user = { id: 'member-id', tag: 'member', bot: false };

const apiError = (code, status) =>
  new DiscordAPIError({ code, message: 'failed' }, code, status, 'GET', '/members', {});
const unknownMember = apiError(RESTJSONErrorCodes.UnknownMember, 404);

function createReaction({
  roles,
  authorId = 'bot-id',
  emoji = '🗑️',
  overrides = {},
  fetchError = roles ? undefined : unknownMember,
}) {
  const deleted = [];
  const message = {
    id: 'message-id',
    partial: false,
    author: { id: authorId },
    client: { user: { id: 'bot-id' } },
    channel: { type: ChannelType.GuildText },
    cleanContent: '公式通知',
    guild: {
      name: 'サーバー',
      members: {
        fetch: async (id) => {
          assert.equal(id, 'member-id');
          if (fetchError) throw fetchError;
          return { roles: { cache: new Map(roles.map((name) => [name, { name }])) } };
        },
      },
    },
    delete: async () => deleted.push('message-id'),
    ...overrides,
  };
  return { deleted, reaction: { message, emoji: { name: emoji } } };
}

test('deletes bot messages by wastebasket reaction only for admin roles', async () => {
  for (const [roles, expected] of [
    [['運営'], 1],
    [['団員', '技術'], 1],
    [['団員'], 0],
    [[], 0],
    [undefined, 0],
  ]) {
    const { deleted, reaction } = createReaction({ roles });
    await handleReactionAdd(reaction, user, services);
    assert.equal(deleted.length, expected, String(roles));
  }
});

test('never deletes messages from other authors or for other emojis', async () => {
  for (const options of [{ authorId: 'someone' }, { emoji: '👍' }]) {
    const { deleted, reaction } = createReaction({ roles: ['運営'], ...options });
    await handleReactionAdd(reaction, user, services);
    assert.deepEqual(deleted, []);
  }
});

test('distinguishes a Discord failure from missing permission without deleting', async (t) => {
  const errors = t.mock.method(logger, 'error', async () => {});
  const infos = t.mock.method(logger, 'info', async () => {});
  const lastInfo = () => infos.mock.calls.at(-1).arguments[0];

  const absent = createReaction({});
  await handleReactionAdd(absent.reaction, user, services);
  assert.equal(errors.mock.callCount(), 0);
  assert.match(lastInfo(), /管理ロールがないため/);

  const outage = createReaction({ fetchError: apiError(0, 500) });
  await handleReactionAdd(outage.reaction, user, services);
  assert.deepEqual([...absent.deleted, ...outage.deleted], []);
  assert.equal(errors.mock.callCount(), 1);
  assert.match(lastInfo(), /確認できなかったため/);
});

test('contains failures to fetch or delete the reacted message', async (t) => {
  const errors = t.mock.method(logger, 'error', async () => {});
  const partial = createReaction({
    roles: ['運営'],
    overrides: {
      partial: true,
      fetch: async () => {
        throw new Error('Unknown Message');
      },
    },
  });
  await handleReactionAdd(partial.reaction, user, services);

  const undeletable = createReaction({
    roles: ['運営'],
    overrides: {
      delete: async () => {
        throw new Error('Unknown Message');
      },
    },
  });
  await handleReactionAdd(undeletable.reaction, user, services);

  assert.ok(errors.mock.callCount() >= 2);
});
