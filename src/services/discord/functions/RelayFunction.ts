import {
  ChannelType,
  Client,
  escapeMarkdown,
  Guild,
  Message,
  MessageType,
  TextChannel,
  ThreadAutoArchiveDuration,
  ThreadChannel,
} from 'discord.js';
import { env } from '../../../env';
import { logger } from '../../../utils/logger';
import { getWebhookInChannel } from './WebhookFunctions';

const parentChannelMap = new Map<string, TextChannel>();
const WEBHOOK_CONTENT_LIMIT = 2000;

function formatRelayContent(message: Message) {
  const { content, guild, mentions, client } = message;
  // Prefer a shorter ID when a display name would push the relay over the webhook limit.
  let remaining = WEBHOOK_CONTENT_LIMIT - content.length;

  return content.replace(/<(@[!&]?|#)(\d{17,20})>/g, (match, type, id) => {
    let name: string | undefined;
    if (type === '#') {
      const channel = mentions.channels.get(id);
      name =
        (channel && 'name' in channel ? channel.name : undefined) ??
        mentions.crosspostedChannels.get(id)?.name;
    } else if (type === '@&') {
      name = guild?.roles.cache.get(id)?.name;
    } else {
      name =
        guild?.members.cache.get(id)?.displayName ??
        mentions.users.get(id)?.displayName ??
        client.users.cache.get(id)?.displayName;
    }

    const prefix = type === '#' ? '#' : '@';
    const display = name && `${prefix}${escapeMarkdown(name).replaceAll('<', '\\<')}`;
    const text = display && display.length - match.length <= remaining ? display : `${prefix}${id}`;
    remaining += match.length - text.length;
    return text;
  });
}

function generateParentChannelName(message: Message) {
  const { guild, channel } = message;

  if (channel.isDMBased() || !guild) {
    return 'dm';
  } else {
    return guild.name.replaceAll(' ', '-').toLowerCase();
  }
}

function generateThreadName(message: Message) {
  const channel = message.channel;

  let channelName: string;

  if (channel.isThread()) {
    const parent = channel.parent;
    channelName = parent ? `${parent.name}>${channel.name}` : `unknown>${channel.name}`;
  } else if (channel.isDMBased()) {
    channelName = message.author.displayName;
  } else {
    channelName = channel.name || 'unknown';
  }

  return channelName;
}

async function retrieveParentChannel(channelName: string, guild: Guild) {
  if (parentChannelMap.has(channelName)) {
    return parentChannelMap.get(channelName);
  }

  try {
    let channel = guild.channels.cache.find(
      (c) => c.type === ChannelType.GuildText && c.name === channelName
    ) as TextChannel | undefined;

    if (!channel) {
      const channels = await guild.channels.fetch();
      channel = channels.find(
        (c) => c?.type === ChannelType.GuildText && c.name === channelName
      ) as TextChannel | undefined;
    }

    if (channel) {
      parentChannelMap.set(channelName, channel);
      return channel;
    }
  } catch (error) {
    logger.error('中継先のチャンネルを検索できませんでした', { error });
  }

  return null;
}

/** 中継先サーバーのID。未設定または不正なら undefined を返す。 */
export function getRelayGuildId(): string | undefined {
  const guildId = env.DISCORD_VOID_GUILD_ID;
  return guildId && /^\d{17,20}$/.test(guildId) ? guildId : undefined;
}

/**
 * 中継が無効な理由を起動時に1回だけ記録する。
 * メッセージごとに記録すると、未設定の環境でログがあふれるため。
 */
export function logRelayAvailability(): void {
  if (getRelayGuildId()) return;
  if (env.DISCORD_VOID_GUILD_ID) {
    logger.error('DISCORD_VOID_GUILD_ID が不正なため、メッセージの中継を停止します');
  } else {
    logger.info('DISCORD_VOID_GUILD_ID が未設定のため、メッセージの中継は無効です');
  }
}

async function getRelayGuild(client: Client): Promise<Guild | null> {
  const guildId = getRelayGuildId();
  if (!guildId) return null;

  const guild = await client.guilds.fetch({ guild: guildId }).catch(() => null);

  if (!guild) {
    logger.error('DISCORD_VOID_GUILD_ID からギルドを取得できませんでした');
    return null;
  }

  return guild;
}

async function getRelayGuildMember(client: Client) {
  const guild = await getRelayGuild(client);
  if (!guild) return [];

  const members = await guild.members.fetch();

  return members;
}

async function getParentChannel(message: Message): Promise<TextChannel | null> {
  try {
    const guild = await getRelayGuild(message.client);
    if (!guild) return null;

    // TextChannel を取得
    const parentChannelName = generateParentChannelName(message);

    let parentChannel = await retrieveParentChannel(parentChannelName, guild);

    // TextChannel がない場合は作成
    if (!parentChannel) {
      parentChannel = await guild.channels.create({
        name: parentChannelName,
        type: ChannelType.GuildText,
      });

      parentChannelMap.set(parentChannelName, parentChannel);
    }

    return parentChannel;
  } catch (error) {
    logger.error('中継先のチャンネルを用意できませんでした', { error });
  }
  return null;
}

async function getThreadChannel(message: Message): Promise<ThreadChannel | null> {
  try {
    const parentChannel = await getParentChannel(message);
    if (!parentChannel) return null;

    // ThreadChannel を取得
    const threadName = generateThreadName(message);

    let thread = parentChannel.threads.cache.find((t) => t.name === threadName) as ThreadChannel;

    // ThreadChannel がない場合は作成
    if (!thread) {
      thread = await parentChannel.threads.create({
        name: threadName,
        autoArchiveDuration: ThreadAutoArchiveDuration.ThreeDays,
        reason: 'Creating thread for message relay',
      });

      // スレッドにメンバーを追加
      // 親チャンネルにいるメンバーを追加する
      const members = await getRelayGuildMember(message.client);
      members.forEach((member) => {
        thread.members.add(member.id); //
      });
    }

    return thread;
  } catch (error) {
    logger.error('中継先のスレッドを用意できませんでした', { error });
  }
  return null;
}

export async function relayMessage(message: Message) {
  if (
    message.type === MessageType.ThreadCreated ||
    message.type === MessageType.ThreadStarterMessage
  ) {
    return;
  }
  if (!getRelayGuildId()) return;

  try {
    const { author } = message;
    const content = formatRelayContent(message);
    const threadChannel = await getThreadChannel(message);
    if (!threadChannel) return;

    const webhook = await getWebhookInChannel(threadChannel);

    await webhook.send({
      content,
      allowedMentions: { parse: [], repliedUser: false },
      username: author.globalName ?? message.author.username,
      avatarURL: author.displayAvatarURL(),
      threadId: threadChannel.id,
      files: message.attachments.map((attachment) => attachment.url),
    });

    // 本文・表示名・添付URLは個人情報を含むため、ログには残さない。
    logger.info(
      `メッセージを中継しました: message=${message.id}, attachments=${message.attachments.size}`
    );
  } catch (error) {
    logger.error(`メッセージ ${message.id} を中継できませんでした`, { error });
  }
}
