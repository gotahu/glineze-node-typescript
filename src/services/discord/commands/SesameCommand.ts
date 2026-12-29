import { tz } from '@date-fns/tz';
import { format } from 'date-fns';
import { Message } from 'discord.js';
import { Services } from '../../../types/types';
import { logger } from '../../../utils/logger';

export async function handleSesameStatusCommand(
  message: Message,
  args: string[],
  services: Services
) {
  try {
    const { sesame } = services;
    if (!sesame?.isEnabled()) {
      await message.reply('Sesame 連携は停止中です');
      return;
    }
    const status = await sesame.getSesameDeviceStatus();
    // 履歴を取得できなかったときの timestamp は 0 になる。
    const dateStr =
      status.timestamp.getTime() > 0
        ? format(status.timestamp, 'yyyy-MM-dd HH:mm:ss', { in: tz('Asia/Tokyo') })
        : '不明';
    await message.reply(
      `施錠状態: ${sesame.getSesameLockStatusMessage(status.lockStatus)}, タイムスタンプ：${dateStr}`
    );
  } catch (error) {
    logger.error('施錠状態を取得できませんでした ' + error, { error });
    await message.reply('施錠状態を取得できませんでした。時間をおいて再度お試しください。');
  }
}
