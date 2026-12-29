import { tz } from '@date-fns/tz';
import { Client } from '@notionhq/client';
import { PageObjectResponse } from '@notionhq/client/build/src/api-endpoints';
import { addDays, format } from 'date-fns';
import { config } from '../../config';
import { Practice, PracticeAnnouncement } from '../../types/types';
import { replaceEnglishDayWithJapanese } from '../../utils/dateUtils';
import { logger } from '../../utils/logger';
import {
  getRelationPropertyValue,
  getStringPropertyValue,
  queryAllDatabasePages,
} from '../../utils/notionUtils';
import { PracticeTemplateService } from './practiceTemplateService';

type FetchedPractice = {
  practice: Practice;
  page: PageObjectResponse;
  placeRelations: PageObjectResponse[];
};

export class PracticeService {
  private client: Client;

  constructor(
    client: Client,
    private readonly templateService = new PracticeTemplateService(client)
  ) {
    this.client = client;
  }

  /** 指定した日の練習を取得する。連絡文は生成しない。 */
  public async findPracticesForRelativeDay(daysFromToday: number): Promise<Practice[]> {
    return (await this.fetchPractices(daysFromToday)).map(({ practice }) => practice);
  }

  /**
   * 指定した日の練習を、連絡文とともに取得する。
   * 文字数の超過などで生成できなかった練習は、announceError に理由を入れて返す。
   */
  public async retrievePracticesForRelativeDay(
    daysFromToday: number
  ): Promise<PracticeAnnouncement[]> {
    const announcements: PracticeAnnouncement[] = [];
    for (const { practice, page, placeRelations } of await this.fetchPractices(daysFromToday)) {
      try {
        const rendered = await this.templateService.renderPractice(page, practice.date, {
          placeRelations,
        });
        announcements.push({ ...practice, announceText: replaceEnglishDayWithJapanese(rendered) });
      } catch (error) {
        logger.error(`練習「${practice.title}」の連絡文を生成できませんでした: ${error}`, {
          error,
        });
        announcements.push({
          ...practice,
          announceError: error instanceof Error ? error : new Error(String(error)),
        });
      }
    }
    return announcements;
  }

  private async fetchPractices(daysFromToday: number): Promise<FetchedPractice[]> {
    // タイムゾーンを日本時間に設定し、日付を取得
    const targetDate = addDays(new Date(), daysFromToday, { in: tz('Asia/Tokyo') });

    // 日付を yyyy-MM-dd 形式にフォーマット
    const formattedDate = format(targetDate, 'yyyy-MM-dd');

    logger.info(`${formattedDate} の練習を練習DBから取得します。`, { debug: true });

    try {
      const databaseId = config.getConfig('practice_databaseid');
      const pages = await queryAllDatabasePages(this.client, databaseId, {
        property: '日付',
        date: { equals: formattedDate },
      });
      const practices: FetchedPractice[] = [];

      for (const page of pages) {
        const placeRelations = await getRelationPropertyValue(this.client, page, '練習場所');
        const practice: Practice = {
          url: page.url,
          id: page.id,
          title: getStringPropertyValue(page, 'タイトル') || '',
          date: targetDate,
          time: getStringPropertyValue(page, '時間') || '',
          content: getStringPropertyValue(page, '練習内容') || '未定義',
          place:
            placeRelations.length > 0
              ? getStringPropertyValue(placeRelations[0], 'タイトル') || ''
              : '',
        };
        practices.push({ practice, page, placeRelations });
      }

      logger.info(`${practices.length} 件の練習を取得しました。`, { debug: true });

      return practices;
    } catch (error) {
      logger.error(`Failed to retrieve practices: ${error}`, { error });
      throw new Error('Failed to retrieve practices', { cause: error });
    }
  }
}
