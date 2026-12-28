import { Message } from 'discord.js';
import { ConfigEffectError, configService } from '../../../config';
import { Services } from '../../../types/types';
import { logger } from '../../../utils/logger';

/**
 * config を再読込し、Bot のプロフィール、テンプレート、Sesame、リマインダーへ反映する
 */
export async function handleReloadCommand(message: Message, args: string[], services: Services) {
  try {
    await configService.reload();
  } catch (error) {
    if (error instanceof ConfigEffectError) {
      await message.reply(error.message);
      return;
    }
    logger.error('config リロード時にエラーが発生しました', { error });
    await message.reply('config リロード時にエラーが発生しました: ' + error);
    return;
  }

  const template = services.notion.practiceTemplateService.getLastReloadResult();
  await message.reply(`config をリロードしました\n${template.message}`);
}
