import { tz } from '@date-fns/tz';
import { format } from 'date-fns';
import { SlashCommandBuilder } from 'discord.js';
import { logger } from '../../../utils/logger';
import { SlashCommand, SlashCommandContext } from './slashCommand';

export const sesameCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('sesame')
    .setDescription('Sesame の現在の施錠状態を表示します'),
  access: 'admin',
  visibility: 'public',
  execute: showSesameStatus,
};

async function showSesameStatus({ services, reply }: SlashCommandContext): Promise<void> {
  const { sesame } = services;
  if (!sesame?.isEnabled()) {
    await reply('Sesame 連携は停止中です');
    return;
  }
  try {
    const status = await sesame.getSesameDeviceStatus();
    // 履歴を取得できなかったときの timestamp は 0 になる。
    const dateStr =
      status.timestamp.getTime() > 0
        ? format(status.timestamp, 'yyyy-MM-dd HH:mm:ss', { in: tz('Asia/Tokyo') })
        : '不明';
    await reply(
      `施錠状態: ${sesame.getSesameLockStatusMessage(status.lockStatus)}, タイムスタンプ：${dateStr}`
    );
  } catch (error) {
    logger.error('施錠状態を取得できませんでした ' + error, { error });
    await reply('施錠状態を取得できませんでした。時間をおいて再度お試しください。');
  }
}
