import { SlashCommandBuilder } from 'discord.js';
import { showReminderDashboard } from '../reminderInteractions';
import { SlashCommand } from './slashCommand';

export const remindCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('remind')
    .setDescription('日時を指定してチャンネルまたはスレッドへリマインドします'),
  access: 'guild-member',
  visibility: 'ephemeral',
  execute: ({ interaction, services }) => showReminderDashboard(interaction, services),
};
