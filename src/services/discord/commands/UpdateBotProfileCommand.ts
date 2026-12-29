import { SlashCommandBuilder } from 'discord.js';
import { updateBotProfile } from '../functions/CountdownFunctions';
import { SlashCommand } from './slashCommand';

export const updateBotProfileCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('update-bot-profile')
    .setDescription('カウントダウンに合わせて Bot のプロフィールを更新します'),
  access: 'admin',
  visibility: 'ephemeral',
  async execute({ services, reply }) {
    await reply(
      updateBotProfile(services.discord)
        ? 'BOTプロフィールを更新しました'
        : 'カウントダウンのタイトルまたは日付が未設定のため、BOTプロフィールは更新していません'
    );
  },
};
