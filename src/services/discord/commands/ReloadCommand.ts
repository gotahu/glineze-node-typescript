import { SlashCommandBuilder } from 'discord.js';
import { ConfigEffectError, configService } from '../../../config';
import { logger } from '../../../utils/logger';
import { SlashCommand, SlashCommandContext } from './slashCommand';

export const reloadCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('reload')
    .setDescription('Notion から Bot 設定を再読み込みします'),
  access: 'admin',
  visibility: 'ephemeral',
  execute: reload,
};

/** config を再読込し、Bot のプロフィール、テンプレート、Sesame、リマインダーへ反映する。 */
async function reload({ services, reply }: SlashCommandContext): Promise<void> {
  const { practiceTemplateService } = services.notion;
  try {
    await configService.reload();
  } catch (error) {
    if (error instanceof ConfigEffectError) {
      const templateFailed = error.failedEffects.includes('practice-template');
      await reply(
        [
          error.message,
          ...(templateFailed ? [practiceTemplateService.getLastReloadResult().message] : []),
        ].join('\n')
      );
      return;
    }
    logger.error('config リロード時にエラーが発生しました', { error });
    await reply('config リロード時にエラーが発生しました: ' + error);
    return;
  }

  await reply(
    `config をリロードしました\n${practiceTemplateService.getLastReloadResult().message}`
  );
}
