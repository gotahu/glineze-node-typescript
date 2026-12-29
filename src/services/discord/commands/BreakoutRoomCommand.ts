import { SlashCommandBuilder } from 'discord.js';
import {
  createBreakoutRooms,
  randomBreakoutRooms,
  removeBreakoutRooms,
} from '../functions/BreakoutRoomFunctions';
import { COMMAND_DONE, SlashCommand, SlashCommandContext } from './slashCommand';

export const breakoutRoomCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('breakout')
    .setDescription('ブレイクアウトルームを作成・削除・割り当てします')
    .addSubcommand((command) =>
      command
        .setName('create')
        .setDescription('指定数のブレイクアウトルームを作成します')
        .addIntegerOption((option) =>
          option
            .setName('count')
            .setDescription('作成する部屋数')
            .setRequired(true)
            .setMinValue(1)
            .setMaxValue(50)
        )
    )
    .addSubcommand((command) =>
      command
        .setName('remove')
        .setDescription('すべてのブレイクアウトルームを削除します')
        .addBooleanOption((option) =>
          option.setName('confirm').setDescription('削除を確認する場合はオン').setRequired(true)
        )
    )
    .addSubcommand((command) =>
      command
        .setName('random')
        .setDescription('参加中のメンバーを各ルームへランダムに移動します')
        .addBooleanOption((option) =>
          option
            .setName('confirm')
            .setDescription('メンバー移動を確認する場合はオン')
            .setRequired(true)
        )
    ),
  access: 'admin',
  visibility: 'public',
  execute: executeBreakout,
};

async function executeBreakout({ interaction, reply }: SlashCommandContext): Promise<void> {
  const { guild, options, user } = interaction;
  if (!guild) throw new Error('サーバーを取得できませんでした。');

  const subcommand = options.getSubcommand();
  if (subcommand === 'create') {
    await createBreakoutRooms(guild, options.getInteger('count', true));
    await reply(COMMAND_DONE);
    return;
  }

  if (!options.getBoolean('confirm', true)) {
    await reply('実行するには `confirm` をオンにしてください。');
    return;
  }
  if (subcommand === 'random') {
    await reply(await randomBreakoutRooms(guild, user.id));
    return;
  }
  const failedCount = await removeBreakoutRooms(guild);
  await reply(
    failedCount > 0 ? `ブレイクアウトルーム ${failedCount} 件を削除できませんでした` : COMMAND_DONE
  );
}
