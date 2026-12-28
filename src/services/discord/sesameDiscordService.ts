import { ChannelType, Guild, PermissionFlagsBits, VoiceChannel } from 'discord.js';
import { Services, SesameDeviceStatus, SesameLockStatus } from '../../types/types';
import { logger } from '../../utils/logger';
import { getRelayGuildId } from './functions/RelayFunction';

export class SesameDiscordService {
  /** 5分ごとに同じ警告を繰り返さないための記録。 */
  private reportedMissingChannel = false;

  constructor(private readonly services: Services) {}

  /**
   * ギルドIDを指定して、倉庫の施錠状態を表示するボイスチャンネルを取得します。
   * @param guildId
   * @returns {VoiceChannel}
   */
  public retrieveSesameStatusVoiceChannel(guildId: string): VoiceChannel | null {
    try {
      const { discord } = this.services;
      const guild = discord.client.guilds.cache.get(guildId);

      if (!guild) {
        throw new Error('指定されたサーバーが見つかりません');
      }

      // 名前が「倉庫｜」から始まるボイスチャンネルを取得
      const voiceChannel = guild.channels.cache.find(
        (channel) => channel.type === ChannelType.GuildVoice && channel.name.startsWith('倉庫｜')
      ) as VoiceChannel;

      return voiceChannel;
    } catch (error) {
      logger.error(`ボイスチャンネルの検索中にエラーが発生しました ${error}`);
      return null;
    }
  }

  /**
   * ボイスチャンネルの権限を全員の閲覧を許可し、接続を許可しないように更新します。
   * すでにその状態なら、Discord へは送信しません。
   * @param voiceChannel
   */
  public async updateChannelPermission(voiceChannel: VoiceChannel): Promise<void> {
    const { permissionOverwrites, guild } = voiceChannel;
    const everyone = permissionOverwrites.cache.get(guild.id);
    if (
      everyone?.allow.has(PermissionFlagsBits.ViewChannel) &&
      everyone.deny.has(PermissionFlagsBits.Connect)
    ) {
      return;
    }
    await permissionOverwrites.edit(guild.id, { ViewChannel: true, Connect: false });
  }

  /**
   * Sesameの施錠状態を表示するボイスチャンネルを更新します
   * @param guildId
   * @param createIfMissing ボイスチャンネルがないときに新しく作るか
   */
  public async updateSesameStatusVoiceChannel(
    guildId: string,
    lockStatus: SesameLockStatus,
    { createIfMissing = false }: { createIfMissing?: boolean } = {}
  ) {
    try {
      const { sesame } = this.services;
      if (!sesame) {
        logger.info('Sesame integration is disabled');
        return;
      }

      const channelName = `倉庫｜${sesame.getSesameLockStatusMessage(lockStatus)}`;
      let voiceChannel = this.retrieveSesameStatusVoiceChannel(guildId);
      if (!voiceChannel) {
        if (!createIfMissing) return;
        logger.info(
          `ボイスチャンネルが見つからなかったため、新規作成します: (guildid: ${guildId})`,
          { debug: true }
        );
        voiceChannel = await this.createSesameStatusVoiceChannel(guildId, channelName);
      }

      // ボイスチャンネルの権限を編集。失敗しても、施錠状態の表示は更新する
      try {
        await this.updateChannelPermission(voiceChannel);
      } catch (error) {
        logger.error(`ボイスチャンネル ${voiceChannel.id} の権限を更新できませんでした`, { error });
      }

      // ボイスチャンネルの名前を更新
      if (voiceChannel.name !== channelName) {
        await voiceChannel.setName(channelName);
        logger.info(`ボイスチャンネルの名前を ${channelName} に変更しました`);
      }
    } catch (error) {
      logger.error(`Sesame の状態を Discord に反映する際にエラーが発生しました: ${error}`, {
        error,
      });
    }
  }

  /**
   * 施錠状態を表示するボイスチャンネルを、すべてのサーバーで更新します。
   * 新しく作るのは、作る先が1つに決まるときだけです。
   */
  public async updateSesameStatusAllVoiceChannels(deviceStatus: SesameDeviceStatus) {
    const guilds = [...this.services.discord.client.guilds.cache.values()];
    const creationTarget = this.findCreationTarget(guilds);

    for (const guild of guilds) {
      await this.updateSesameStatusVoiceChannel(guild.id, deviceStatus.lockStatus, {
        createIfMissing: guild.id === creationTarget,
      });
    }
  }

  /**
   * ボイスチャンネルを新しく作るサーバーのIDを返す。
   * 無関係なサーバーに施錠状態を公開しないよう、メッセージの中継先を除いた参加サーバーが1つで、
   * まだ表示用のチャンネルがない場合に限る。
   */
  private findCreationTarget(guilds: Guild[]): string | undefined {
    const relayGuildId = getRelayGuildId();
    const candidates = guilds.filter((guild) => guild.id !== relayGuildId);
    // 障害で情報を取得できないサーバーでは、チャンネルがないように見える。
    if (candidates.some((guild) => !guild.available)) return undefined;
    if (candidates.some((guild) => this.retrieveSesameStatusVoiceChannel(guild.id))) {
      this.reportedMissingChannel = false;
      return undefined;
    }
    if (candidates.length === 1) return candidates[0].id;

    if (candidates.length > 1 && !this.reportedMissingChannel) {
      this.reportedMissingChannel = true;
      logger.error(
        '施錠状態を表示するサーバーを決められないため、ボイスチャンネルを作成しませんでした。表示するサーバーに、名前が「倉庫｜」で始まるボイスチャンネルを作成してください'
      );
    }
    return undefined;
  }

  /**
   * 指定したギルドに、倉庫の施錠状態を表示するボイスチャンネルを作成します
   * @param guildId
   * @returns {Promise<VoiceChannel>}
   */
  public async createSesameStatusVoiceChannel(
    guildId: string,
    name: string
  ): Promise<VoiceChannel> {
    const { discord } = this.services;
    const guild = discord.client.guilds.cache.get(guildId);

    if (!guild) {
      throw new Error(`指定された Guild が見つかりませんでした: (guildid: ${guildId})`);
    }

    const voiceChannel = await guild.channels.create({ name, type: ChannelType.GuildVoice });

    logger.info('倉庫施錠状態を表示するボイスチャンネルを作成しました');

    return voiceChannel;
  }
}
