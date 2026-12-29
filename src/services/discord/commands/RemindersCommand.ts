import { ChannelType, SlashCommandBuilder } from 'discord.js';
import { configService } from '../../../config';
import { SlashCommand, SlashCommandContext } from './slashCommand';

export const remindersCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('reminders')
    .setDescription('練習連絡と場所取り通知の送信先を設定します')
    .addSubcommand((command) =>
      command
        .setName('setup')
        .setDescription('練習連絡と場所取り通知の送信先をまとめて設定します')
        .addChannelOption((option) =>
          option
            .setName('practice-channel')
            .setDescription('毎日17時の練習連絡を送るチャンネルまたはスレッド')
            .setRequired(true)
            .addChannelTypes(
              ChannelType.GuildText,
              ChannelType.GuildAnnouncement,
              ChannelType.PublicThread,
              ChannelType.PrivateThread
            )
        )
        .addChannelOption((option) =>
          option
            .setName('place-channel')
            .setDescription('毎日8時の場所取り通知を送るチャンネルまたはスレッド')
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
  visibility: 'ephemeral',
  execute: setUpReminders,
};

async function setUpReminders({ interaction, reply }: SlashCommandContext): Promise<void> {
  const practiceChannel = interaction.options.getChannel('practice-channel', true);
  const placeChannel = interaction.options.getChannel('place-channel', true);

  await configService.updateMany({
    practice_remind_threadid: practiceChannel.id,
    bashotori_remind_threadid: placeChannel.id,
  });

  await reply(
    [
      '通知先を更新しました。',
      `• 練習連絡（毎日17時）: <#${practiceChannel.id}>`,
      `• 場所取り通知（毎日8時）: <#${placeChannel.id}>`,
    ].join('\n')
  );
}
