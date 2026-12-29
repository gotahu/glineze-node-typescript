import { TZDate } from '@date-fns/tz';
import { Client as NotionClient } from '@notionhq/client';
import { Client as DiscordClient, Guild, GuildBasedChannel } from 'discord.js';
import { logger } from '../../utils/logger';
import { BoundedSet } from '../../utils/boundedSet';
import {
  CreateReminderInput,
  MAX_PENDING_PER_CREATOR,
  Reminder,
  ReminderRepository,
} from './ReminderRepository';

const JST = 'Asia/Tokyo';
const MAX_FUTURE_MS = 365 * 24 * 60 * 60 * 1000;
const RETRY_DELAYS_MS = [60_000, 5 * 60_000];
const MAX_RECORD_RETRY_DELAY_MS = 60 * 60_000;
const MAX_RECORD_RETRIES_PER_TICK = 5;
const RECORD_GIVE_UP_MS = 24 * 60 * 60_000;
/**
 * 記録を終えてから、送信済みであることを覚えておく時間。
 * 記録の直後は検索結果に古い状態で現れることがあり、忘れると送信済みの記録を上書きしてしまう。
 * 予定から30分を過ぎた予定は再送されないため、それより長ければ二重送信にもならない。
 */
const DELIVERY_RETENTION_MS = 60 * 60_000;
const MAX_REPORTED_FAILURES = 1_000;

/** 送信は済んだが、Notion に記録できていない内容。本文などは持たない。 */
type UnrecordedDelivery = {
  attempts: number;
  messageId: string;
  warning?: string;
  failures: number;
  nextRecordAt: Date;
};

/**
 * Discord への送信が完了したリマインダー。
 * 記録済み、または記録をあきらめたら、unrecorded を消して recordedAt にその時刻を入れる。
 */
type Delivery = { sentAt: Date; recordedAt?: Date; unrecorded?: UnrecordedDelivery };

/** ページの削除や項目の不一致など、待っても成功しない Notion のエラー。 */
function isPermanentRecordError(error: unknown): boolean {
  const status = (error as { status?: unknown } | null | undefined)?.status;
  return status === 400 || status === 404;
}

export function parseJstDateTime(value: string, now = new Date()): Date | undefined {
  const normalized = value
    .trim()
    .replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0));
  const match = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(normalized);
  if (!match) return undefined;
  const [, yearText, monthText, dayText, hourText, minuteText] = match;
  const parts = [yearText, monthText, dayText, hourText, minuteText].map(Number);
  const [year, month, day, hour, minute] = parts;
  if (hour > 23 || minute > 59) return undefined;
  const date = new TZDate(year, month - 1, day, hour, minute, 0, JST);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  )
    return undefined;
  if (date.getTime() < now.getTime() + 60_000 || date.getTime() > now.getTime() + MAX_FUTURE_MS)
    return undefined;
  return new Date(date.getTime());
}

export function tomorrowAtNine(now = new Date()): Date {
  const current = new TZDate(now, JST);
  return new Date(
    new TZDate(
      current.getFullYear(),
      current.getMonth(),
      current.getDate() + 1,
      9,
      0,
      0,
      JST
    ).getTime()
  );
}

export class ReminderService {
  public readonly repository: ReminderRepository;
  /** 二重送信を防ぐための送信済みの控え。プロセス内だけで保持し、再起動すると失われる。 */
  private readonly deliveries = new Map<string, Delivery>();
  private readonly reportedFailures = new BoundedSet<string>(MAX_REPORTED_FAILURES);

  constructor(client: NotionClient, databaseId: string) {
    this.repository = new ReminderRepository(client, databaseId);
  }

  public create(input: CreateReminderInput): Promise<Reminder> {
    return this.repository.create(input);
  }

  public list(creatorId: string): Promise<Reminder[]> {
    return this.repository.listPendingByCreator(creatorId);
  }

  public async canCreate(creatorId: string): Promise<boolean> {
    const reminders = await this.repository.listPendingByCreator(creatorId);
    return reminders.length < MAX_PENDING_PER_CREATOR;
  }

  public cancel(pageId: string, creatorId: string): Promise<boolean> {
    return this.repository.cancel(pageId, creatorId);
  }

  public async resolveAllRole(guild: Guild): Promise<string[]> {
    const roles = await guild.roles.fetch();
    return [...roles.values()].filter((role) => role.name === '全員').map((role) => role.id);
  }

  public async dispatchDue(discord: DiscordClient, now = new Date()): Promise<void> {
    await this.retryUnrecordedDeliveries(now);

    const stale = await this.repository.findStaleProcessing(new Date(now.getTime() - 10 * 60_000));
    for (const reminder of stale) {
      if (this.deliveries.has(reminder.pageId)) continue;
      await this.attempt(reminder, '待機状態に戻せませんでした', () =>
        this.repository.restorePending(reminder)
      );
    }

    const reminders = await this.repository.findDue(now);
    for (const reminder of reminders) {
      if (this.deliveries.has(reminder.pageId)) continue;
      if (now.getTime() - reminder.scheduledAt.getTime() > 30 * 60_000) {
        await this.attempt(reminder, '期限切れを記録できませんでした', () =>
          this.repository.markDeliveryFailure(
            reminder,
            '通知予定時刻から30分以上経過しました。',
            now
          )
        );
        continue;
      }
      await this.dispatchOne(discord, reminder, now);
    }
  }

  private async dispatchOne(discord: DiscordClient, reminder: Reminder, now: Date): Promise<void> {
    const locked = await this.attempt(reminder, '配信中の状態を記録できませんでした', () =>
      this.repository.markProcessing(reminder, now)
    );
    if (!locked) return;

    let sent: Awaited<ReturnType<typeof this.send>>;
    try {
      sent = await this.send(discord, reminder);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const retryDelay = RETRY_DELAYS_MS[reminder.attempts];
      const retryAt = retryDelay ? new Date(now.getTime() + retryDelay) : undefined;
      logger.error(`Reminder delivery failed for ${reminder.pageId}: ${message}`);
      await this.attempt(reminder, '配信の失敗を記録できませんでした', () =>
        this.repository.markDeliveryFailure(reminder, message, now, retryAt)
      );
      return;
    }

    // ここから先の失敗は記録だけの問題なので、再送の対象に戻さない。
    const { pageId, attempts } = reminder;
    this.deliveries.set(pageId, {
      sentAt: now,
      unrecorded: { attempts, ...sent, failures: 0, nextRecordAt: now },
    });
    await this.recordDelivery(pageId, now);
  }

  private async send(
    discord: DiscordClient,
    reminder: Reminder
  ): Promise<Pick<UnrecordedDelivery, 'messageId' | 'warning'>> {
    const channel = await discord.channels.fetch(reminder.destinationId);
    if (!channel?.isSendable() || !('guild' in channel)) {
      throw new Error('通知先チャンネルまたはスレッドへ送信できません。');
    }
    const guildChannel = channel as GuildBasedChannel & { send: typeof channel.send };
    if (guildChannel.guild.id !== reminder.guildId)
      throw new Error('通知先サーバーが一致しません。');

    let message = reminder.message;
    let warning: string | undefined;
    let roleId: string | undefined;
    if (message.includes('@全員') && reminder.mentionRoleId) {
      const role = await guildChannel.guild.roles.fetch(reminder.mentionRoleId).catch(() => null);
      if (role) {
        roleId = role.id;
        message = message.replaceAll('@全員', `<@&${role.id}>`);
      } else {
        warning = '登録時の「全員」ロールが削除されたため、@全員を文字列のまま送信しました。';
      }
    }

    const sent = await channel.send({
      content: `⏰ **リマインダー**\n\n${message}\n\n登録者: <@${reminder.creatorId}>`,
      allowedMentions: { parse: [], users: [reminder.creatorId], roles: roleId ? [roleId] : [] },
    });
    return { messageId: sent.id, warning };
  }

  private async recordDelivery(pageId: string, now: Date): Promise<void> {
    const delivery = this.deliveries.get(pageId);
    const unrecorded = delivery?.unrecorded;
    if (!delivery || !unrecorded) return;
    const { attempts, messageId, warning } = unrecorded;

    try {
      await this.repository.markSent({ pageId, attempts }, messageId, delivery.sentAt, warning);
      delivery.unrecorded = undefined;
      delivery.recordedAt = now;
    } catch (error) {
      if (
        isPermanentRecordError(error) ||
        now.getTime() - delivery.sentAt.getTime() >= RECORD_GIVE_UP_MS
      ) {
        delivery.unrecorded = undefined;
        delivery.recordedAt = now;
        logger.error(
          `リマインダー ${pageId} は送信済みですが、記録をあきらめました。Notion の状態を確認してください（メッセージID: ${messageId}）`,
          { error }
        );
        return;
      }
      const delay = Math.min(60_000 * 2 ** unrecorded.failures, MAX_RECORD_RETRY_DELAY_MS);
      unrecorded.failures++;
      unrecorded.nextRecordAt = new Date(now.getTime() + delay);
      logger.error(
        `リマインダー ${pageId} は送信済みですが、記録に失敗しました。再送せず、記録だけを再試行します`,
        { error }
      );
    }
  }

  private async retryUnrecordedDeliveries(now: Date): Promise<void> {
    const due = [...this.deliveries]
      .flatMap(([pageId, { unrecorded }]) =>
        unrecorded && unrecorded.nextRecordAt <= now
          ? [{ pageId, at: unrecorded.nextRecordAt.getTime() }]
          : []
      )
      .sort((left, right) => left.at - right.at)
      .slice(0, MAX_RECORD_RETRIES_PER_TICK);
    for (const { pageId } of due) await this.recordDelivery(pageId, now);

    for (const [pageId, { recordedAt }] of this.deliveries) {
      if (recordedAt && now.getTime() - recordedAt.getTime() > DELIVERY_RETENTION_MS) {
        this.deliveries.delete(pageId);
      }
    }
  }

  /**
   * 1件分の状態更新を行い、成否を返す。失敗しても、ほかのリマインダーの処理は続ける。
   * 同じ失敗が毎分続くことがあるため、ログは成功するまで1回だけ出す。
   */
  private async attempt(
    reminder: Reminder,
    failureMessage: string,
    action: () => Promise<void>
  ): Promise<boolean> {
    const key = `${reminder.pageId}:${failureMessage}`;
    try {
      await action();
      this.reportedFailures.delete(key);
      return true;
    } catch (error) {
      if (this.reportedFailures.add(key)) {
        logger.error(`リマインダー ${reminder.pageId}: ${failureMessage}`, { error });
      }
      return false;
    }
  }
}
