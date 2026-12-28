import { Message } from 'discord.js';
import { Services } from '../../../types/types';
import { updateBotProfile } from '../functions/CountdownFunctions';

export async function handleUpdateBotProfileCommand(
  message: Message,
  args: string[],
  services: Services
) {
  const { discord } = services;

  if (!discord) {
    await message.reply('Discord service not available');
    return;
  }

  const updated = updateBotProfile(discord);

  await message.reply(
    updated
      ? 'BOTプロフィールを更新しました'
      : 'カウントダウンのタイトルまたは日付が未設定のため、BOTプロフィールは更新していません'
  );
}
