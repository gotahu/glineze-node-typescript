import { ChannelType, ChatInputCommandInteraction, SlashCommandBuilder } from 'discord.js';
import { config } from '../../../config';
import { notifyPractice } from '../../notion/practiceFunctions';
import { SlashCommand, SlashCommandContext } from './slashCommand';

export const practiceNotifyCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('practice-notify')
    .setDescription('翌日の練習連絡を送信します')
    .addSubcommand((command) =>
      command.setName('current').setDescription('実行中のチャンネルへ送信します')
    )
    .addSubcommand((command) =>
      command.setName('configured').setDescription('設定されているチャンネルへ送信します')
    )
    .addSubcommand((command) =>
      command
        .setName('channel')
        .setDescription('指定したチャンネルへ送信します')
        .addChannelOption((option) =>
          option
            .setName('destination')
            .setDescription('練習連絡の送信先チャンネルまたはスレッド')
            .setRequired(true)
            .addChannelTypes(
              ChannelType.GuildText,
              ChannelType.GuildAnnouncement,
              ChannelType.PublicThread,
              ChannelType.PrivateThread
            )
        )
    ),
  access: 'admin',
  visibility: 'public',
  execute: notifyTomorrowPractices,
};

async function notifyTomorrowPractices({
  interaction,
  services,
  reply,
}: SlashCommandContext): Promise<void> {
  const channelId = getDestinationId(interaction);
  const { practiceCount, sentCount, failedCount } = await notifyPractice(services, {
    channelId,
    daysFromToday: 1,
  });

  if (practiceCount === 0) {
    await reply('翌日の練習はありません。');
  } else if (sentCount === 0 && failedCount > 0) {
    await reply(
      `翌日の練習は ${practiceCount} 件ありますが、${failedCount} 件の練習連絡を生成できず、送信しませんでした。\`/practice-template preview\` で理由を確認してください。`
    );
  } else if (sentCount === 0) {
    await reply(
      `翌日の練習は ${practiceCount} 件ありますが、生成された練習連絡が空のため送信しませんでした。`
    );
  } else {
    const skippedCount = practiceCount - sentCount - failedCount;
    await reply(
      `翌日の練習連絡を <#${channelId}> へ ${sentCount} 件送信しました。` +
        (skippedCount > 0 ? `（未入力の ${skippedCount} 件は送信していません）` : '') +
        (failedCount > 0 ? `（${failedCount} 件は練習連絡を生成できず、送信していません）` : '')
    );
  }
}

function getDestinationId({ options, channelId }: ChatInputCommandInteraction): string {
  const subcommand = options.getSubcommand();
  if (subcommand === 'configured') return config.getConfig('practice_remind_threadid');
  if (subcommand === 'channel') return options.getChannel('destination', true).id;
  if (!channelId) throw new Error('送信先チャンネルを取得できませんでした。');
  return channelId;
}
