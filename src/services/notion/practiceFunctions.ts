import { format } from 'date-fns';
import { config } from '../../config';
import { Practice, Services } from '../../types/types';
import { logger } from '../../utils/logger';
import { getStringPropertyValue, queryAllDatabasePages } from '../../utils/notionUtils';
import { NotionService } from './notionService';

export type PracticeNotificationResult = {
  practiceCount: number;
  sentCount: number;
};

export async function notifyPractice(
  service: Services,
  settings: { channelId: string; daysFromToday: number }
): Promise<PracticeNotificationResult> {
  try {
    const { notion, discord } = service;
    const { channelId, daysFromToday } = settings;
    const practiceService = notion.practiceService;
    const practices = await practiceService.retrievePracticesForRelativeDay(daysFromToday);

    if (practices.length === 0) {
      logger.info(`${daysFromToday} 日後の練習は見つかりませんでした`);
      return { practiceCount: 0, sentCount: 0 };
    }

    const announcements = practices
      .map((practice) => practice.announceText.trim())
      .filter((announceText) => announceText.length > 0);

    if (announcements.length === 0) {
      logger.info(`${daysFromToday} 日後の練習連絡はすべて空でした`);
      return { practiceCount: practices.length, sentCount: 0 };
    }

    logger.info(`練習連絡を ${channelId} に送信します`, { debug: true });

    // 送信する
    await discord.sendStringsToChannel(announcements, channelId);

    logger.info(`練習連絡の送信が正常に完了しました`, { debug: true });
    return { practiceCount: practices.length, sentCount: announcements.length };
  } catch (err) {
    logger.error('Error in announcePractice: ' + err);
    throw err;
  }
}

export type PracticeReminderResult = {
  /** リマインド対象の練習の件数 */
  practiceCount: number;
  sentCount: number;
  failedCount: number;
  /** リマインド日数を読み取れず、確認できなかった施設の件数 */
  invalidFacilityCount: number;
};

async function fetchRemindablePractices(
  notion: NotionService
): Promise<{ practices: Practice[]; invalidFacilityCount: number }> {
  const facilityDatabaseId = config.getConfig('facility_databaseid');
  const facilities = await queryAllDatabasePages(notion.client, facilityDatabaseId, {
    property: 'リマインド',
    rich_text: { is_not_empty: true },
  });

  if (facilities.length === 0) {
    logger.info('リマインド日数が設定されている施設は見つかりませんでした', { debug: true });
  }

  // 同じ日数の施設が複数あっても、練習DBの検索は日数ごとに1回で済ませる。
  const practicesByDay = new Map<number, Practice[]>();
  const remindablePractices = new Map<string, Practice>();
  let invalidFacilityCount = 0;

  for (const facility of facilities) {
    const facilityName = getStringPropertyValue(facility, 'タイトル');
    const daysFromToday = Number.parseInt(getStringPropertyValue(facility, 'リマインド') ?? '', 10);

    if (!facilityName || Number.isNaN(daysFromToday)) {
      logger.error(`施設名またはリマインド日数が取得できませんでした: ${facilityName}`);
      invalidFacilityCount++;
      continue;
    }

    let practices = practicesByDay.get(daysFromToday);
    if (!practices) {
      practices = await notion.practiceService.retrievePracticesForRelativeDay(daysFromToday);
      practicesByDay.set(daysFromToday, practices);
    }

    for (const practice of practices) {
      if (practice.place === facilityName) remindablePractices.set(practice.url, practice);
    }
  }

  return { practices: [...remindablePractices.values()], invalidFacilityCount };
}

/**
 * 場所取りのリマインドを、対象の練習ごとに1通ずつ送信する。
 * 対象の取得に失敗した場合は、何も送信せずに例外を投げる。
 * 一部の送信に失敗した場合は、残りの送信を続けて件数を返す。
 */
export async function remindPracticesToChannel(
  service: Services,
  channelId: string
): Promise<PracticeReminderResult> {
  const { notion, discord } = service;
  const { practices, invalidFacilityCount } = await fetchRemindablePractices(notion);
  let sentCount = 0;

  logger.info(`リマインド対象の練習は ${practices.length} 件です`, { debug: true });

  for (const practice of practices) {
    const { place, title, url } = practice;
    const date = format(practice.date, 'yyyy/MM/dd');
    const message =
      `## 場所取りリマインド\nリマインド対象の「${place}」で ${date} に練習があります。\n` +
      `- [${title}](${url})`;

    try {
      await discord.sendStringsToChannel([message], channelId);
      sentCount++;
    } catch (error) {
      logger.error(`${place}で${date}に行われる練習のリマインドを送信できませんでした`, { error });
    }
  }

  const failedCount = practices.length - sentCount;
  logger.info(`場所取りリマインドを終了しました: 送信 ${sentCount} 件、失敗 ${failedCount} 件`, {
    debug: true,
  });
  return { practiceCount: practices.length, sentCount, failedCount, invalidFacilityCount };
}
