import { ChannelType, DMChannel, Message, MessageType, PartialMessage } from 'discord.js';
import { Services } from '../../types/types';
import { logger } from '../../utils/logger';
import { handleNotifyPracticesCommand } from './commands/PracticeCommand';
import { replyShukinStatus } from './commands/ShukinCommand';
import { getRelayGuildId, relayMessage } from './functions/RelayFunction';

/** 中継先サーバーのIDが未設定のとき、サーバー不明のメッセージと誤って一致させない。 */
function isRelayDestinationGuild(guildId: string | undefined): boolean {
  const relayGuildId = getRelayGuildId();
  return relayGuildId !== undefined && guildId === relayGuildId;
}

export class MessageHandler {
  constructor(private readonly services: Services) {}

  public async handleMessageCreate(message: Message) {
    try {
      if (message.author.bot) {
        if (message.channel.isDMBased()) {
          logger.info(
            `DM message ignored: author is bot, channel=${message.channel.id}, author=${message.author.tag}`
          );
        }
        return;
      }

      this.services.discord.incrementMessageCount();

      if (message.channel.isDMBased()) {
        logger.info(
          `DM message received: channel=${message.channel.id}, author=${message.author.tag}`
        );
        await this.handleDMMessage(message);
      } else if (message.channel) {
        if (isRelayDestinationGuild(message.guild?.id)) return;
        await this.handleGuildMessage(message);
      }
    } catch (error) {
      logger.error(`message create handling failed: ${error}`);
    }
  }

  private async handleDMMessage(message: Message) {
    const { notion } = this.services;
    const dmChannel = message.channel as DMChannel;

    logger.info(
      `DM handling started: message=${message.id}, channel=${message.channel.id}, author=${message.author.tag}, contentLength=${message.content.length}`
    );

    // 「メッセージを送信中」を表示
    await dmChannel.sendTyping().catch((error) => {
      logger.error(`DM typing indicator failed: ${error}`);
    });

    void relayMessage(message).catch((error) => {
      logger.error(`DM relay failed: ${error}`);
    });

    await replyShukinStatus(notion, message);

    logger.info(`DM handling finished: message=${message.id}`);
  }

  /**
   * ギルドメッセージの処理
   * @param message Discord Message
   */
  private async handleGuildMessage(message: Message) {
    const { notion } = this.services;

    await relayMessage(message);

    // システムメッセージの場合
    if (message.type !== MessageType.Default && message.type !== MessageType.Reply) {
      logger.info(`system message, type: ${message.type}`);
      return;
    }

    // メッセージに「練習連絡」が含まれており、BOT のみがメンションされている場合
    if (
      message.content.includes('練習連絡') &&
      message.mentions.has(message.client.user) &&
      message.mentions.members?.size === 1 // これを追加しないと @everyone や @全員 に反応してしまう
    ) {
      await handleNotifyPracticesCommand(notion, message);
      return;
    }

    // それ以外の場合（通常のチャンネルやスレッドでのメッセージ）
  }

  /**
   * メッセージが編集された場合の処理
   * @param oldMessage
   * @param newMessage
   */
  public async handleMessageUpdate(
    oldMessage: Message | PartialMessage,
    newMessage: Message | PartialMessage
  ): Promise<void> {
    if (isRelayDestinationGuild(newMessage.guild?.id)) return;
    if (newMessage.channel?.type !== ChannelType.GuildText) return;

    // MessageUpdate also fires for metadata changes such as thread state and link previews.
    const editedAt = newMessage.editedTimestamp;
    if (editedAt === null || editedAt <= (oldMessage.editedTimestamp ?? 0)) return;

    try {
      const fullMsg = newMessage.partial ? await newMessage.fetch() : newMessage;
      await relayMessage(fullMsg);
    } catch (error) {
      logger.error(`message update handling failed: ${error}`);
    }
  }
}
