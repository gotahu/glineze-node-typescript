import { Client } from '@notionhq/client';
import {
  CreatePageParameters,
  PageObjectResponse,
  QueryDataSourceParameters,
} from '@notionhq/client/build/src/api-endpoints';
import { BoundedSet } from '../../utils/boundedSet';
import { logger } from '../../utils/logger';
import { iterateDatabasePages, resolveDataSourceId } from '../../utils/notionUtils';

/** 1人が同時に登録できる予定の件数。一覧にもすべて表示する。 */
export const MAX_PENDING_PER_CREATOR = 20;
/** 1回の配信処理で扱う件数。 */
const MAX_DUE_PER_DISPATCH = 50;
const MAX_REPORTED_PAGES = 1_000;

export type ReminderStatus = 'pending' | 'processing' | 'sent' | 'failed' | 'cancelled';
export type ReminderDestinationType = 'channel' | 'thread';

export interface Reminder {
  pageId: string;
  name: string;
  message: string;
  scheduledAt: Date;
  guildId: string;
  destinationId: string;
  destinationType: ReminderDestinationType;
  creatorId: string;
  mentionRoleId?: string;
  status: ReminderStatus;
  attempts: number;
  nextRetryAt?: Date;
  lockedAt?: Date;
}

export interface CreateReminderInput {
  name: string;
  message: string;
  scheduledAt: Date;
  guildId: string;
  destinationId: string;
  destinationType: ReminderDestinationType;
  creatorId: string;
  mentionRoleId?: string;
}

const text = (value: string) => [{ type: 'text' as const, text: { content: value } }];

export class ReminderRepository {
  /** 毎分の検索で同じ警告を繰り返さないよう、記録済みの不正な行を覚えておく。 */
  private readonly reportedInvalidPageIds = new BoundedSet<string>(MAX_REPORTED_PAGES);

  constructor(
    private readonly client: Client,
    private readonly databaseId: string
  ) {}

  public async create(input: CreateReminderInput): Promise<Reminder> {
    const properties: NonNullable<CreatePageParameters['properties']> = {
      Name: { title: text(input.name) },
      Message: { rich_text: text(input.message) },
      'Scheduled At': { date: { start: input.scheduledAt.toISOString() } },
      'Guild ID': { rich_text: text(input.guildId) },
      'Destination ID': { rich_text: text(input.destinationId) },
      'Destination Type': { select: { name: input.destinationType } },
      'Creator ID': { rich_text: text(input.creatorId) },
      Status: { select: { name: 'pending' } },
      Attempts: { number: 0 },
      ...(input.mentionRoleId
        ? { 'Mention Role ID': { rich_text: text(input.mentionRoleId) } }
        : {}),
    };
    const page = await this.client.pages.create({
      parent: {
        type: 'data_source_id',
        data_source_id: await resolveDataSourceId(this.client, this.databaseId),
      },
      properties,
    });
    if (!('properties' in page)) throw new Error('作成したリマインダーを取得できませんでした。');
    return this.toReminder(page);
  }

  public async listPendingByCreator(
    creatorId: string,
    limit = MAX_PENDING_PER_CREATOR
  ): Promise<Reminder[]> {
    return this.query(
      {
        and: [
          { property: 'Creator ID', rich_text: { equals: creatorId } },
          { property: 'Status', select: { equals: 'pending' } },
        ],
      },
      { limit }
    );
  }

  public async findDue(now: Date): Promise<Reminder[]> {
    // 再試行待ちの予定が並んでいても、その後ろにある配信できる予定まで探す。
    return this.query(
      {
        and: [
          { property: 'Status', select: { equals: 'pending' } },
          { property: 'Scheduled At', date: { on_or_before: now.toISOString() } },
        ],
      },
      {
        limit: MAX_DUE_PER_DISPATCH,
        accept: ({ nextRetryAt }) => !nextRetryAt || nextRetryAt <= now,
      }
    );
  }

  public async findStaleProcessing(before: Date): Promise<Reminder[]> {
    return this.query({
      and: [
        { property: 'Status', select: { equals: 'processing' } },
        { property: 'Locked At', date: { on_or_before: before.toISOString() } },
      ],
    });
  }

  public async cancel(pageId: string, creatorId: string): Promise<boolean> {
    const page = await this.client.pages.retrieve({ page_id: pageId });
    if (!('properties' in page)) return false;
    const reminder = this.toReminder(page);
    if (reminder.creatorId !== creatorId || reminder.status !== 'pending') return false;
    await this.update(pageId, { Status: { select: { name: 'cancelled' } } });
    return true;
  }

  public async markProcessing(reminder: Reminder, now: Date): Promise<void> {
    await this.update(reminder.pageId, {
      Status: { select: { name: 'processing' } },
      'Locked At': { date: { start: now.toISOString() } },
    });
  }

  public async restorePending(reminder: Reminder): Promise<void> {
    await this.update(reminder.pageId, {
      Status: { select: { name: 'pending' } },
      'Locked At': { date: null },
      'Last Error': { rich_text: text('前回の配信処理が完了しなかったため再実行します。') },
    });
  }

  public async markSent(
    reminder: Pick<Reminder, 'pageId' | 'attempts'>,
    messageId: string,
    now: Date,
    warning?: string
  ): Promise<void> {
    await this.update(reminder.pageId, {
      Status: { select: { name: 'sent' } },
      Attempts: { number: reminder.attempts + 1 },
      'Sent At': { date: { start: now.toISOString() } },
      'Discord Message ID': { rich_text: text(messageId) },
      'Last Error': { rich_text: warning ? text(warning.slice(0, 1900)) : [] },
    });
  }

  public async markDeliveryFailure(
    reminder: Reminder,
    error: string,
    now: Date,
    retryAt?: Date
  ): Promise<void> {
    const attempts = reminder.attempts + 1;
    await this.update(reminder.pageId, {
      Status: { select: { name: retryAt ? 'pending' : 'failed' } },
      Attempts: { number: attempts },
      'Next Retry At': retryAt ? { date: { start: retryAt.toISOString() } } : { date: null },
      'Last Error': { rich_text: text(error.slice(0, 1900)) },
      'Locked At': { date: null },
    });
  }

  /** 予定日時の早い順に返す。limit 件が集まるか最終ページに達するまで、カーソルをたどる。 */
  private async query(
    filter: QueryDataSourceParameters['filter'],
    {
      limit = Infinity,
      accept = () => true,
    }: { limit?: number; accept?: (reminder: Reminder) => boolean } = {}
  ): Promise<Reminder[]> {
    const reminders: Reminder[] = [];
    const batches = iterateDatabasePages(this.client, this.databaseId, {
      filter,
      sorts: [{ property: 'Scheduled At', direction: 'ascending' }],
      page_size: 100,
    });
    for await (const pages of batches) {
      reminders.push(...this.toReminders(pages).filter(accept));
      if (reminders.length >= limit) break;
    }
    return reminders.slice(0, limit);
  }

  private async update(
    pageId: string,
    properties: NonNullable<CreatePageParameters['properties']>
  ): Promise<void> {
    await this.client.pages.update({ page_id: pageId, properties });
  }

  /** 読み取れない行だけを除く。1件の不備で、ほかの人の通知まで止めないため。 */
  private toReminders(pages: PageObjectResponse[]): Reminder[] {
    return pages.flatMap((page) => {
      try {
        const reminder = this.toReminder(page);
        this.reportedInvalidPageIds.delete(page.id);
        return [reminder];
      } catch (error) {
        if (this.reportedInvalidPageIds.add(page.id)) {
          logger.error(`リマインダー ${page.id} を読み取れないため、対象から除外します`, { error });
        }
        return [];
      }
    });
  }

  private toReminder(page: PageObjectResponse): Reminder {
    const stringValue = (key: string): string => {
      const property = page.properties[key];
      if (!property) return '';
      if (property.type === 'title') return property.title.map((item) => item.plain_text).join('');
      if (property.type === 'rich_text')
        return property.rich_text.map((item) => item.plain_text).join('');
      if (property.type === 'select') return property.select?.name ?? '';
      return '';
    };
    const dateValue = (key: string): Date | undefined => {
      const property = page.properties[key];
      return property?.type === 'date' && property.date ? new Date(property.date.start) : undefined;
    };
    const attempts = page.properties.Attempts;
    const scheduledAt = dateValue('Scheduled At');
    if (!scheduledAt || !stringValue('Message') || !stringValue('Destination ID')) {
      throw new Error(`リマインダー ${page.id} の必須項目が不足しています。`);
    }
    return {
      pageId: page.id,
      name: stringValue('Name'),
      message: stringValue('Message'),
      scheduledAt,
      guildId: stringValue('Guild ID'),
      destinationId: stringValue('Destination ID'),
      destinationType: stringValue('Destination Type') as ReminderDestinationType,
      creatorId: stringValue('Creator ID'),
      mentionRoleId: stringValue('Mention Role ID') || undefined,
      status: stringValue('Status') as ReminderStatus,
      attempts: attempts?.type === 'number' ? (attempts.number ?? 0) : 0,
      nextRetryAt: dateValue('Next Retry At'),
      lockedAt: dateValue('Locked At'),
    };
  }
}
