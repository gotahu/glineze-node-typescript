import { SlashCommandBuilder } from 'discord.js';
import { logger } from '../../../utils/logger';
import { SlashCommand, SlashCommandContext } from './slashCommand';

export const deleteChannelCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('delete-channel')
    .setDescription('指定したチャンネルを削除します')
    .addChannelOption((option) =>
      option.setName('channel').setDescription('削除するチャンネル').setRequired(true)
    )
    .addBooleanOption((option) =>
      option.setName('confirm').setDescription('削除を確認する場合はオン').setRequired(true)
    ),
  access: 'admin',
  visibility: 'ephemeral',
  execute: deleteChannel,
};

async function deleteChannel({ interaction, reply }: SlashCommandContext): Promise<void> {
  if (!interaction.options.getBoolean('confirm', true)) {
    await reply('削除するには `confirm` をオンにしてください。');
    return;
  }

  const channelId = interaction.options.getChannel('channel', true).id;
  const channel = interaction.guild?.channels.cache.get(channelId);
  if (!channel) {
    await reply('チャンネルが見つかりません');
    return;
  }

  try {
    await channel.delete();
  } catch (error) {
    logger.error('チャンネル削除時にエラーが発生しました: ' + error, { error });
    await reply('チャンネル削除時にエラーが発生しました: ' + error);
    return;
  }
  logger.info(`チャンネル ${channelId} を削除しました。`);
  await reply('チャンネルを削除しました');
}
