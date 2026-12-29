import { tz, TZDate } from '@date-fns/tz';
import { differenceInDays, parseISO, startOfDay } from 'date-fns';
import { ActivityType } from 'discord.js';
import { config } from '../../../config';
import { Services } from '../../../types/types';
import { isValidDateString } from '../../../utils/dateUtils';
import { logger } from '../../../utils/logger';
import { DiscordService } from '../discordService';

// 定数を分離
const COUNTDOWN_MESSAGES = {
  future: (title: string, days: number) => `${title}まで ${days} 日`,
  today: (title: string) => `${title}は今日です！`,
  past: (title: string, days: number) => `${title}は ${-days} 日前に終了しました`,
} as const;

/**
 * イベントの状態を表す型
 */
type EventStatus = {
  message: string;
  daysLeft: number;
};

function renderCountdownMessage(template: string, title: string, days: number): string {
  const values = { title, days: days.toString() };
  return template.replace(
    /{{\s*(title|days)\s*}}|{\s*(title|days)\s*}/g,
    (_match, doubleKey, singleKey) => {
      const key = (doubleKey ?? singleKey) as keyof typeof values;
      return values[key];
    }
  );
}

/**
 * イベントの状態を計算する関数
 */
function calculateEventStatus(daysLeft: number, eventTitle: string): EventStatus {
  if (daysLeft > 0) {
    return { message: COUNTDOWN_MESSAGES.future(eventTitle, daysLeft), daysLeft };
  } else if (daysLeft === 0) {
    return { message: COUNTDOWN_MESSAGES.today(eventTitle), daysLeft };
  } else {
    return { message: COUNTDOWN_MESSAGES.past(eventTitle, daysLeft), daysLeft };
  }
}

/**
 * カウントダウン対象日までの日数を計算
 */
function calculateDiffBetweenTodayAndEventDate(): number {
  const eventDateString = config.getConfig('countdown_date');

  if (!isValidDateString(eventDateString)) {
    throw new Error('無効な日付文字列です');
  }

  const targetDate = startOfDay(new TZDate(parseISO(eventDateString), 'Asia/Tokyo'));
  const today = startOfDay(new TZDate(new Date(), 'Asia/Tokyo'));

  console.log(`targetDate: ${targetDate}, today: ${today}`);

  const diff = differenceInDays(targetDate, today, { in: tz('Asia/Tokyo') });

  console.log(`diff: ${diff}`);

  return diff;
}

/**
 * カウントダウン通知日かどうかを判定
 */
function isTodayTargetDate(): boolean {
  // カウントダウン通知日を取得
  // カウントダウン通知日はカンマ区切りで入力されるため、配列に変換
  const countdownDays = config
    .getConfig('countdown_notify_days')
    .split(',')
    .map((day) => parseInt(day, 10));

  // カウントダウン対象日までの日数を計算
  const daysLeft = calculateDiffBetweenTodayAndEventDate();

  logger.info(`isTodayTargetDate: daysLeft: ${daysLeft}, countdownDays: ${countdownDays}`, {
    debug: true,
  });

  // カウントダウン通知日に含まれる場合はtrue、それ以外の場合はfalse
  return countdownDays.includes(daysLeft);
}

/**
 * カウントダウンメッセージを送信
 */
async function sendCountdownMessage(services: Services): Promise<void> {
  try {
    if (!isTodayTargetDate()) {
      logger.info('今日はカウントダウンメッセージを送信する日ではありません');
      return;
    }

    await forceSendCountdownMessage(services);
  } catch (error) {
    logger.error('カウントダウンメッセージの送信に失敗しました', { error });
    throw error;
  }
}

/**
 * カウントダウンメッセージを強制送信
 */
async function forceSendCountdownMessage(services: Services): Promise<void> {
  const { discord } = services;
  const daysLeft = calculateDiffBetweenTodayAndEventDate();
  const eventTitle = config.getConfig('countdown_title');
  const message = renderCountdownMessage(
    config.getConfig('countdown_message'),
    eventTitle,
    daysLeft
  );

  const channelId =
    config.getOptional('countdown_channelid') ?? config.getConfig('discord_general_channelid');

  await discord.sendStringsToChannel([message], channelId);
  logger.info('カウントダウンメッセージを送信しました');
}

/**
 * ボットのプロフィールを更新する。
 * カウントダウンが未設定なら何もせず false を返す。設定値が不正な場合は例外を投げる。
 */
function updateBotProfile(discord: DiscordService): boolean {
  const configs = config.getAllConfigs();
  const eventTitle = configs.get('countdown_title')?.trim();
  if (!eventTitle || !configs.get('countdown_date')?.trim()) {
    logger.info('カウントダウンが未設定のため、ボットのステータスは更新しません');
    return false;
  }

  try {
    const { message } = calculateEventStatus(calculateDiffBetweenTodayAndEventDate(), eventTitle);

    discord.client.user?.setActivity(message, { type: ActivityType.Custom });
    logger.info(`ボットのステータスを更新しました: ${message}`);
    return true;
  } catch (error) {
    logger.error('ボットプロフィールの更新に失敗しました', { error });
    throw error;
  }
}

export {
  calculateDiffBetweenTodayAndEventDate,
  forceSendCountdownMessage,
  renderCountdownMessage,
  sendCountdownMessage,
  updateBotProfile,
};
