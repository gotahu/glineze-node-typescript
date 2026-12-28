import { Message } from 'discord.js';
import { getBuildInfo } from '../../../utils/buildInfo';

export async function handleVersionCommand(message: Message) {
  await message.reply(`v${getBuildInfo().version}`);
}
