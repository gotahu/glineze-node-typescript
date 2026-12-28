import { Message } from 'discord.js';
import { ConfigEffectError, configService } from '../../../config';
import { Services } from '../../../types/types';
import { logger } from '../../../utils/logger';

/**
 * config を再読込し、Bot のプロフィール、テンプレート、Sesame、リマインダーへ反映する
 */
export async function handleReloadCommand(message: Message, args: string[], services: Services) {
  const { practiceTemplateService } = services.notion;
  try {
    await configService.reload();
  } catch (error) {
    if (error instanceof ConfigEffectError) {
      const templateFailed = error.failedEffects.includes('practice-template');
      await message.reply(
        [
          error.message,
          ...(templateFailed ? [practiceTemplateService.getLastReloadResult().message] : []),
        ].join('\n')
      );
      return;
    }
    logger.error('config リロード時にエラーが発生しました', { error });
    await message.reply('config リロード時にエラーが発生しました: ' + error);
    return;
  }

  await message.reply(
    `config をリロードしました\n${practiceTemplateService.getLastReloadResult().message}`
  );
}
