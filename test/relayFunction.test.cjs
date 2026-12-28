const assert = require('node:assert/strict');
const test = require('node:test');
const { inspect } = require('node:util');

const { ChannelType, Collection, MessageType } = require('discord.js');
const { env } = require('../dist/env.js');
const { logger } = require('../dist/utils/logger.js');
const relay = require('../dist/services/discord/functions/RelayFunction.js');
const { MessageHandler } = require('../dist/services/discord/messageHandler.js');
const { relayMessage } = relay;

test('does not fetch a guild list when DISCORD_VOID_GUILD_ID is missing', async (t) => {
  const originalGuildId = env.DISCORD_VOID_GUILD_ID;
  t.after(() => {
    env.DISCORD_VOID_GUILD_ID = originalGuildId;
  });

  env.DISCORD_VOID_GUILD_ID = '';
  const errors = t.mock.method(logger, 'error', async () => {});

  let fetchCalled = false;
  const message = {
    client: {
      guilds: {
        fetch: async () => {
          fetchCalled = true;
          return new Collection();
        },
      },
    },
    content: 'hello',
    author: {},
  };

  await relayMessage(message);

  assert.equal(fetchCalled, false);
  assert.equal(errors.mock.callCount(), 0);
});

test('reports a missing or malformed relay destination when asked at startup', (t) => {
  const originalGuildId = env.DISCORD_VOID_GUILD_ID;
  t.after(() => {
    env.DISCORD_VOID_GUILD_ID = originalGuildId;
  });
  const errors = t.mock.method(logger, 'error', async () => {});
  const infos = t.mock.method(logger, 'info', async () => {});

  env.DISCORD_VOID_GUILD_ID = undefined;
  relay.logRelayAvailability();
  assert.deepEqual([infos.mock.callCount(), errors.mock.callCount()], [1, 0]);

  env.DISCORD_VOID_GUILD_ID = 'not-an-id';
  relay.logRelayAvailability();
  assert.deepEqual([infos.mock.callCount(), errors.mock.callCount()], [1, 1]);

  env.DISCORD_VOID_GUILD_ID = '123456789012345678';
  relay.logRelayAvailability();
  assert.deepEqual([infos.mock.callCount(), errors.mock.callCount()], [1, 1]);
});

test('does not mistake a message without a guild for the relay destination', async (t) => {
  const originalGuildId = env.DISCORD_VOID_GUILD_ID;
  t.after(() => {
    env.DISCORD_VOID_GUILD_ID = originalGuildId;
  });
  env.DISCORD_VOID_GUILD_ID = undefined;
  const send = t.mock.method(relay, 'relayMessage', async () => {});

  await new MessageHandler({}).handleMessageUpdate(
    { editedTimestamp: null },
    { channel: { type: ChannelType.GuildText }, editedTimestamp: 1000 }
  );

  assert.equal(send.mock.callCount(), 1);
});

test('does not relay messages posted in the relay destination itself', async (t) => {
  const originalGuildId = env.DISCORD_VOID_GUILD_ID;
  t.after(() => {
    env.DISCORD_VOID_GUILD_ID = originalGuildId;
  });
  env.DISCORD_VOID_GUILD_ID = '123456789012345678';
  const send = t.mock.method(relay, 'relayMessage', async () => {});

  await new MessageHandler({}).handleMessageUpdate(
    { editedTimestamp: null },
    {
      guild: { id: '123456789012345678' },
      channel: { type: ChannelType.GuildText },
      editedTimestamp: 1000,
    }
  );

  assert.equal(send.mock.callCount(), 0);
});

test('sends relay failures through the redacting logger only', async (t) => {
  const originalGuildId = env.DISCORD_VOID_GUILD_ID;
  t.after(() => {
    env.DISCORD_VOID_GUILD_ID = originalGuildId;
  });
  env.DISCORD_VOID_GUILD_ID = '123456789012345678';
  const failure = new Error('Missing Access');
  const errors = t.mock.method(logger, 'error', async () => {});
  const direct = t.mock.method(globalThis.console, 'error', () => {});

  await relayMessage({
    id: 'message-id',
    content: '本文',
    author: {},
    guild: { name: 'relay-failure' },
    channel: { isDMBased: () => false, isThread: () => false, name: 'general' },
    client: {
      guilds: {
        fetch: async () => ({
          channels: {
            cache: new Collection(),
            fetch: async () => new Collection(),
            create: async () => {
              throw failure;
            },
          },
        }),
      },
    },
  });

  assert.equal(direct.mock.callCount(), 0);
  assert.equal(errors.mock.calls[0].arguments[1].error, failure);
});

test('never replies with the server address to a GLOBALIP post', async (t) => {
  t.mock.method(relay, 'relayMessage', async () => {});
  const fetch = t.mock.method(globalThis, 'fetch', async () => assert.fail('no external request'));
  const replies = [];
  await new MessageHandler({ discord: { incrementMessageCount() {} } }).handleMessageCreate({
    author: { bot: false },
    guild: { id: 'source-guild' },
    channel: { isDMBased: () => false },
    type: MessageType.Default,
    content: 'GLOBALIP',
    reply: async (content) => replies.push(content),
  });

  assert.deepEqual(replies, []);
  assert.equal(fetch.mock.callCount(), 0);
});

test('uses the fetched relay channel and sends mentions as plain text', async (t) => {
  const originalGuildId = env.DISCORD_VOID_GUILD_ID;
  t.after(() => {
    env.DISCORD_VOID_GUILD_ID = originalGuildId;
  });

  const relayGuildId = '123456789012345678';
  env.DISCORD_VOID_GUILD_ID = relayGuildId;

  let createCalled = false;
  let sentOptions;
  const webhook = {
    token: 'token',
    send: async (options) => {
      sentOptions = options;
    },
  };
  const parentChannel = {
    id: 'parent-channel',
    name: 'source-guild',
    type: ChannelType.GuildText,
    threads: {
      cache: new Collection(),
      create: async ({ name }) => ({
        id: 'thread-channel',
        name,
        parent: parentChannel,
        members: { add: async () => {} },
      }),
    },
    fetchWebhooks: async () => new Collection([['webhook', webhook]]),
  };
  const relayGuild = {
    channels: {
      cache: new Collection(),
      fetch: async () => new Collection([[parentChannel.id, parentChannel]]),
      create: async () => {
        createCalled = true;
        return parentChannel;
      },
    },
    members: {
      fetch: async () => new Collection(),
    },
  };
  const message = {
    client: {
      guilds: {
        fetch: async (options) => {
          assert.deepEqual(options, { guild: relayGuildId });
          return relayGuild;
        },
      },
    },
    guild: { name: 'Source Guild' },
    channel: {
      isDMBased: () => false,
      isThread: () => false,
      name: 'general',
    },
    content: 'relay me',
    author: {
      globalName: null,
      username: 'member',
      displayAvatarURL: () => 'https://example.com/avatar.png',
    },
    attachments: new Collection(),
  };

  message.attachments.set('attachment', { url: 'https://cdn.example.com/private.png' });
  const output = [];
  for (const method of ['log', 'info', 'error', 'warn']) {
    t.mock.method(globalThis.console, method, (...args) => output.push(inspect(args)));
  }
  await relayMessage(message);

  assert.equal(createCalled, false);
  assert.equal(sentOptions.content, 'relay me');
  assert.deepEqual(sentOptions.files, ['https://cdn.example.com/private.png']);
  assert.ok(output.length > 0);
  assert.doesNotMatch(output.join('\n'), /relay me|private\.png|general/);

  const userId = '111111111111111111';
  const otherUserId = '222222222222222222';
  const roleId = '333333333333333333';
  const channelId = '444444444444444444';
  const unknownId = '555555555555555555';
  message.guild.members = { cache: new Collection([[userId, { displayName: 'Nick' }]]) };
  message.guild.roles = { cache: new Collection([[roleId, { name: 'Class' }]]) };
  message.client.users = { cache: new Collection() };
  message.mentions = {
    users: new Collection([[otherUserId, { displayName: 'Display' }]]),
    channels: new Collection([[channelId, { name: 'general' }]]),
    crosspostedChannels: new Collection(),
  };
  message.content = `<@${userId}> <@!${otherUserId}> <@&${roleId}> <#${channelId}> <@${unknownId}> @everyone <:wave:${unknownId}>`;
  await relayMessage(message);

  assert.equal(
    sentOptions.content,
    `@Nick @Display @Class #general @${unknownId} @everyone <:wave:${unknownId}>`
  );
  assert.deepEqual(sentOptions.allowedMentions, { parse: [], repliedUser: false });

  const longName = 'a'.repeat(32);
  message.guild.members.cache.get(userId).displayName = longName;
  const padding = 'x'.repeat(2000 - `<@${userId}>`.length);
  message.content = `${padding}<@${userId}>`;
  await relayMessage(message);

  assert.equal(sentOptions.content, `${padding}@${userId}`);
});

test('ignores thread system messages before looking up a relay channel', async () => {
  for (const type of [MessageType.ThreadCreated, MessageType.ThreadStarterMessage]) {
    let lookedUpRelay = false;
    await relayMessage({
      type,
      content: 'Thread notice',
      author: {},
      get client() {
        lookedUpRelay = true;
        return {};
      },
    });
    assert.equal(lookedUpRelay, false);
  }
});

test('relays guild message edits and skips updates without a new edit timestamp', async (t) => {
  const send = t.mock.method(relay, 'relayMessage', async () => {});
  const handler = new MessageHandler({});
  const message = {
    guild: { id: 'source-guild' },
    channel: { type: ChannelType.GuildText },
    editedTimestamp: 1000,
  };
  const fetch = t.mock.fn(async () => message);

  await handler.handleMessageUpdate(message, { ...message, hasThread: true });
  await handler.handleMessageUpdate(
    { editedTimestamp: null },
    { ...message, editedTimestamp: null, partial: true, fetch }
  );
  assert.equal(send.mock.callCount(), 0);
  assert.equal(fetch.mock.callCount(), 0);

  const editedMessage = { ...message, editedTimestamp: 2000, content: 'edited' };
  await handler.handleMessageUpdate(message, editedMessage);
  assert.deepEqual(send.mock.calls[0].arguments, [editedMessage]);

  await handler.handleMessageUpdate(
    { editedTimestamp: null },
    { ...message, partial: true, fetch }
  );
  assert.equal(fetch.mock.callCount(), 1);
  assert.deepEqual(send.mock.calls[1].arguments, [message]);
});
