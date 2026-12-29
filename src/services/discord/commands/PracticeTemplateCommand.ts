import { SlashCommandBuilder } from 'discord.js';
import { replyInChunks, SlashCommand, SlashCommandContext } from './slashCommand';

export const practiceTemplateCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('practice-template')
    .setDescription('練習連絡テンプレートの確認・再読み込みを行います')
    .addSubcommand((command) =>
      command
        .setName('preview')
        .setDescription('指定日数後の練習データでテンプレートをプレビューします')
        .addIntegerOption((option) =>
          option
            .setName('days')
            .setDescription('今日からの日数（省略時は翌日）')
            .setMinValue(0)
            .setMaxValue(30)
        )
    )
    .addSubcommand((command) =>
      command.setName('reload').setDescription('Notionから検証済みテンプレートを再読み込みします')
    )
    .addSubcommand((command) =>
      command.setName('status').setDescription('現在使用中のテンプレート取得元を表示します')
    ),
  access: 'admin',
  visibility: 'ephemeral',
  execute: executePracticeTemplate,
};

async function executePracticeTemplate(context: SlashCommandContext): Promise<void> {
  const { interaction, services, reply } = context;
  const subcommand = interaction.options.getSubcommand();
  const { practiceService, practiceTemplateService } = services.notion;

  if (subcommand === 'reload') {
    await reply((await practiceTemplateService.reload()).message);
    return;
  }

  if (subcommand === 'status') {
    await reply(practiceTemplateService.getStatus().message);
    return;
  }

  const daysFromToday = interaction.options.getInteger('days') ?? 1;
  const practices = await practiceService.retrievePracticesForRelativeDay(daysFromToday);
  if (practices.length === 0) {
    await reply(`${daysFromToday} 日後の練習はありません。`);
    return;
  }

  const preview = practices
    .map(
      (practice, index) =>
        `【プレビュー ${index + 1}/${practices.length}】\n` +
        (practice.announceError
          ? `「${practice.title}」の連絡文を生成できません: ${practice.announceError.message}`
          : practice.announceText)
    )
    .join('\n\n');
  await replyInChunks(context, preview);
}
