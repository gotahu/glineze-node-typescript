import { Message } from 'discord.js';
import { config } from '../../../config';
import {
  calculateDiffBetweenTodayAndEventDate,
  forceSendCountdownMessage,
} from '../functions/CountdownFunctions';
import { Services } from '../../../types/types';

export async function handleCountdownCommand(message: Message, args: string[], services: Services) {
  // countdown days 日数を取得
  // countdown date カウントダウンを行う日付を取得
  // countdown msg カウントダウンメッセージを取得
  // countdown title カウントダウンのタイトルを取得
  // countdown channel カウントダウンメッセージを送信するチャンネルを取得
  // countdown send カウントダウンメッセージを送信する
  // countdown send以外の情報をすべて表示する

  // カウントダウンの情報をすべて表示
  const daysLeft = calculateDiffBetweenTodayAndEventDate();
  const date = config.getConfig('countdown_date');
  // 表示だけの項目は、未設定でもほかの情報を確認できるようにする。
  const msg = config.getOptional('countdown_message') ?? '未設定';
  const title = config.getOptional('countdown_title') ?? '未設定';
  const sendChannel =
    config.getOptional('countdown_channelid') ??
    config.getOptional('discord_general_channelid') ??
    '未設定';

  // info サブコマンドの場合は全情報を表示
  if (!args.length) {
    const response = `カウントダウンの情報\n日数: ${daysLeft}\n日付: ${date}\nメッセージ: ${msg}\nタイトル: ${title}\nチャンネル: ${sendChannel}`;
    await message.reply(response);
    return;
  }

  const subCommand = args[0];
  const validSubCommands = ['send', 'days', 'date', 'msg', 'title', 'channel'];

  if (!validSubCommands.includes(subCommand)) {
    await message.reply(
      `無効なサブコマンドです。\n使用可能なサブコマンド: ${validSubCommands.join(', ')}`
    );
    return;
  }

  switch (subCommand) {
    case 'send':
      await forceSendCountdownMessage(services);
      break;
    case 'days':
      await message.reply(`カウントダウンの日数: ${daysLeft}`);
      break;
    case 'date':
      await message.reply(`カウントダウンの日付: ${date}`);
      break;
    case 'msg':
      await message.reply(`カウントダウンメッセージ: ${msg}`);
      break;
    case 'title':
      await message.reply(`カウントダウンのタイトル: ${title}`);
      break;
    case 'channel':
      await message.reply(`カウントダウンメッセージを送信するチャンネル: ${sendChannel}`);
      break;
  }
}
