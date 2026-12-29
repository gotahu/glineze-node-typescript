import { SlashCommandBuilder } from 'discord.js';
import { getBuildInfo } from '../../../utils/buildInfo';
import { SlashCommand } from './slashCommand';

export const versionCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('version')
    .setDescription('稼働中の Bot バージョンを表示します'),
  access: 'admin',
  visibility: 'public',
  async execute({ reply }) {
    await reply(`v${getBuildInfo().version}`);
  },
};
