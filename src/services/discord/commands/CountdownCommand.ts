import { ChannelType, SlashCommandBuilder } from 'discord.js';
import { CONFIG_DEFINITIONS, config, configService } from '../../../config';
import {
  calculateDiffBetweenTodayAndEventDate,
  forceSendCountdownMessage,
} from '../functions/CountdownFunctions';
import { COMMAND_DONE, SlashCommand, SlashCommandContext } from './slashCommand';

export const countdownCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('countdown')
    .setDescription('カウントダウンの情報確認や通知送信を行います')
    .addSubcommand((command) =>
      command.setName('info').setDescription('全設定と残り日数を表示します')
    )
    .addSubcommand((command) =>
      command.setName('send').setDescription('現在のカウントダウン通知を送信します')
    )
    .addSubcommand((command) =>
      command.setName('days').setDescription('イベントまでの残り日数を表示します')
    )
    .addSubcommand((command) =>
      command.setName('date').setDescription('イベントの日付を表示します')
    )
    .addSubcommand((command) =>
      command.setName('message').setDescription('通知メッセージのひな形を表示します')
    )
    .addSubcommand((command) =>
      command.setName('title').setDescription('イベントのタイトルを表示します')
    )
    .addSubcommand((command) =>
      command.setName('channel').setDescription('通知先チャンネルを表示します')
    )
    .addSubcommand((command) =>
      command
        .setName('setup')
        .setDescription('イベント情報をまとめて設定します')
        .addStringOption((option) =>
          option
            .setName('date')
            .setDescription('開催日（例: 2026-12-20）')
            .setRequired(true)
            .setMinLength(10)
            .setMaxLength(10)
        )
        .addStringOption((option) =>
          option
            .setName('title')
            .setDescription('イベント名（例: 第10回定期演奏会）')
            .setRequired(true)
            .setMaxLength(100)
        )
        .addChannelOption((option) =>
          option
            .setName('channel')
            .setDescription('カウントダウン通知の送信先（省略時は変更しません）')
            .addChannelTypes(
              ChannelType.GuildText,
              ChannelType.GuildAnnouncement,
              ChannelType.PublicThread,
              ChannelType.PrivateThread
            )
        )
        .addStringOption((option) =>
          option
            .setName('notify-days')
            .setDescription('通知する残り日数（例: 30,14,7,3,1,0）')
            .setMaxLength(100)
        )
        .addStringOption((option) =>
          option
            .setName('message')
            .setDescription('通知文。{title} と {days} が使えます（省略時は変更しません）')
            .setMaxLength(1000)
        )
    ),
  access: 'admin',
  visibility: (interaction) =>
    interaction.options.getSubcommand(false) === 'setup' ? 'ephemeral' : 'public',
  execute: executeCountdown,
};

async function executeCountdown(context: SlashCommandContext): Promise<void> {
  const { interaction, services, reply } = context;
  // 別プロセスの管理画面で保存された設定も、応答前に必ず取り込む。
  await configService.refresh();
  const subcommand = interaction.options.getSubcommand();
  if (subcommand === 'setup') {
    await setUpCountdown(context);
    return;
  }

  const daysLeft = calculateDiffBetweenTodayAndEventDate();
  const date = config.getConfig('countdown_date');
  // 表示だけの項目は、未設定でもほかの情報を確認できるようにする。
  const message = config.getOptional('countdown_message') ?? '未設定';
  const title = config.getOptional('countdown_title') ?? '未設定';
  const channel =
    config.getOptional('countdown_channelid') ??
    config.getOptional('discord_general_channelid') ??
    '未設定';

  switch (subcommand) {
    case 'info':
      await reply(
        `カウントダウンの情報\n日数: ${daysLeft}\n日付: ${date}\nメッセージ: ${message}\nタイトル: ${title}\nチャンネル: ${channel}`
      );
      return;
    case 'send':
      await forceSendCountdownMessage(services);
      await reply(COMMAND_DONE);
      return;
    case 'days':
      await reply(`カウントダウンの日数: ${daysLeft}`);
      return;
    case 'date':
      await reply(`カウントダウンの日付: ${date}`);
      return;
    case 'message':
      await reply(`カウントダウンメッセージ: ${message}`);
      return;
    case 'title':
      await reply(`カウントダウンのタイトル: ${title}`);
      return;
    case 'channel':
      await reply(`カウントダウンメッセージを送信するチャンネル: ${channel}`);
      return;
    default:
      throw new Error(`未対応のサブコマンドです: ${subcommand}`);
  }
}

async function setUpCountdown({ interaction, reply }: SlashCommandContext): Promise<void> {
  const date = interaction.options.getString('date', true);
  const title = interaction.options.getString('title', true).trim();
  const channel = interaction.options.getChannel('channel');
  const notifyDaysInput = interaction.options.getString('notify-days');
  const message = interaction.options.getString('message')?.trim();

  if (!isValidCountdownDate(date)) {
    await reply('日付は実在する日を `YYYY-MM-DD` 形式で入力してください。');
    return;
  }
  if (!title) {
    await reply('イベント名を入力してください。');
    return;
  }

  const notifyDays = notifyDaysInput ? normalizeNotifyDays(notifyDaysInput) : undefined;
  if (notifyDaysInput && !notifyDays) {
    await reply(
      '通知日は0以上3650以下の整数をカンマ区切りで入力してください（例: `30,14,7,3,1,0`）。'
    );
    return;
  }
  if (message !== undefined && !message) {
    await reply('通知文を変更する場合は、空でない文章を入力してください。');
    return;
  }

  await configService.updateMany({
    countdown_date: date,
    countdown_title: title,
    ...(channel ? { countdown_channelid: channel.id } : {}),
    ...(notifyDays ? { countdown_notify_days: notifyDays } : {}),
    ...(message ? { countdown_message: message } : {}),
  });

  // ここまでで保存は済んでいるため、ほかの項目が未設定でもエラーにしない。
  const currentChannelId =
    channel?.id ??
    config.getOptional('countdown_channelid') ??
    config.getOptional('discord_general_channelid');
  const currentNotifyDays = notifyDays ?? config.getOptional('countdown_notify_days');
  await reply(
    [
      'カウントダウン設定を更新しました。',
      `• イベント: **${title}**`,
      `• 開催日: **${date}**`,
      `• 通知先: ${currentChannelId ? `<#${currentChannelId}>` : '未設定'}`,
      `• 通知日: ${currentNotifyDays ? `残り **${currentNotifyDays}** 日` : '未設定'}`,
      message ? `• 通知文: ${message}` : '• 通知文: 変更なし',
    ].join('\n')
  );
}

export function isValidCountdownDate(value: string): boolean {
  return CONFIG_DEFINITIONS.countdown_date.schema.safeParse(value).success;
}

export function normalizeNotifyDays(value: string): string | undefined {
  const parsed = CONFIG_DEFINITIONS.countdown_notify_days.schema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
