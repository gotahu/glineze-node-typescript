import {
  ChannelType,
  Message,
  MessageReaction,
  PartialMessage,
  PartialMessageReaction,
  PartialUser,
  User,
} from 'discord.js';

import { Services } from '../../types/types';
import { logger } from '../../utils/logger';
import { checkGuildAdmin } from './authorization';

export async function handleReactionAdd(
  reaction: MessageReaction | PartialMessageReaction,
  user: User | PartialUser,
  services: Services
) {
  const { discord } = services;
  if (user.bot) return;

  // React count and emoji usage tracking
  discord.incrementReactionCount();
  if (reaction.emoji.name) {
    discord.recordEmojiUsage(reaction.emoji.name);
  }

  const reactedMessage = reaction.message.partial
    ? await fetchPartialMessage(reaction.message)
    : (reaction.message as Message);

  if (!reactedMessage) {
    logger.error('メッセージオブジェクトが存在しませんでした。');
    return;
  }

  if (reactedMessage.channel.type === ChannelType.DM) {
    logger.info('ignore DM');
    return;
  }

  logger.info(
    `${reactedMessage.guild?.name ?? '不明なサーバー'} で ${user.tag} が ${reaction.emoji.name} を ${reactedMessage.cleanContent.slice(0, 50)} に対してリアクションしました`
  );

  if (reaction.emoji.name === '🗑️') await deleteBotMessage(reactedMessage, user.id);
}

/** Bot が送信したメッセージを、管理ロールを持つ人の操作に限って削除する。 */
async function deleteBotMessage(message: Message, userId: string): Promise<void> {
  if (message.author.id !== message.client.user.id) return;

  try {
    const check = message.guild ? await checkGuildAdmin(message.guild, userId) : 'not-admin';
    if (check !== 'admin') {
      const reason =
        check === 'unavailable' ? '管理ロールを確認できなかったため' : '管理ロールがないため';
      logger.info(`${reason}、メッセージ ${message.id} の削除を無視しました`);
      return;
    }
    await message.delete();
  } catch (error) {
    logger.error(`メッセージ ${message.id} を削除できませんでした`, { error });
  }
}

async function fetchPartialMessage(message: PartialMessage): Promise<Message | undefined> {
  if (message.partial) {
    try {
      const fullMessage = await message.fetch();
      return fullMessage;
    } catch (error) {
      logger.error(`Failed to fetch the message: ${message.id}, ${error}`);
    }
  } else {
    logger.error(`This message is not partial: ${message.id}`);
  }

  return undefined;
}
