import type { ScheduledTask, schedule as nodeCronSchedule } from 'node-cron';
import { config, configService } from '../../config';
import { env } from '../../env';
import { Services } from '../../types/types';
import { logger } from '../../utils/logger';
import { AdminLoginLinkService } from '../admin/adminLoginLinkService';
import { synchronizeAllMembersRole } from '../discord/allMembersRole';
import { sendCountdownMessage, updateBotProfile } from '../discord/functions/CountdownFunctions';
import { notifyPractice, remindPracticesToChannel } from '../notion/practiceFunctions';

type CronJob = {
  name: string;
  /** 日本時間で解釈する。 */
  expression: string;
  run(): unknown;
  /** 起動したときにも一度実行する。 */
  runAtStart?: boolean;
  /** 次回の予定が決まるたびに呼ばれる。 */
  onNextRun?(nextRun: Date): void;
};

/** 定期処理を一覧にまとめ、登録・実行・停止を共通の手順で行う。 */
export class CronService {
  private tasks: ScheduledTask[] = [];
  private readonly running = new Map<string, Promise<void>>();

  constructor(
    private readonly services: Services,
    private readonly adminLoginLinks?: AdminLoginLinkService
  ) {}

  private createJobs(): CronJob[] {
    const { discord, notion, sesame } = this.services;
    const { adminLoginLinks } = this;
    const { sesameDiscordService } = discord;
    const jobs: CronJob[] = [
      {
        name: 'Botのプロフィール更新',
        expression: '1 0 * * *',
        runAtStart: true,
        run: () => updateBotProfile(discord),
      },
      {
        name: 'カウントダウン通知',
        expression: '1 0 * * *',
        run: () => sendCountdownMessage(this.services),
      },
      {
        // 別プロセスの管理画面などで変えた設定を取り込む。
        name: '設定の同期',
        expression: '* * * * *',
        run: () => configService.refresh(),
      },
      {
        name: '練習連絡',
        expression: '0 17 * * *',
        run: async () => {
          const channelId = config.getConfig('practice_remind_threadid');
          await notifyPractice(this.services, { channelId, daysFromToday: 1 });
          logger.info('練習連絡送信の定期実行を終了しました。', { debug: true });
        },
      },
      {
        name: '場所取り通知',
        expression: '0 8 * * *',
        run: async () => {
          const channelId = config.getConfig('bashotori_remind_threadid');
          await remindPracticesToChannel(this.services, channelId);
          logger.info('場所取り通知の定期実行を終了しました。', { debug: true });
        },
      },
      {
        name: 'リマインダーの配信',
        expression: '* * * * *',
        // reminderService は設定の変更で差し替わるため、実行するたびに参照する。
        run: () => notion.reminderService?.dispatchDue(discord.client),
      },
      {
        name: '「全員」ロールの同期',
        expression: '0 4 * * *',
        runAtStart: true,
        run: () => synchronizeAllMembersRole(discord.client),
      },
    ];

    if (sesame && sesameDiscordService) {
      jobs.push({
        name: 'Sesameの状態更新',
        expression: '*/5 * * * *',
        run: async () => {
          if (!sesame.isEnabled()) return;
          const status = await sesame.getSesameDeviceStatus();
          await sesameDiscordService.updateSesameStatusAllVoiceChannels(status);
        },
      });
    }

    if (adminLoginLinks) {
      jobs.push({
        name: '管理画面のログインリンク更新',
        expression: env.ADMIN_TOKEN_ROTATION_CRON,
        runAtStart: true,
        run: async () => {
          try {
            await adminLoginLinks.rotate();
          } catch {
            // 秘密値を伏せたエラーを AdminLoginLinkService が記録している。
          }
        },
        onNextRun: (nextRun) => adminLoginLinks.setNextRotationAt(nextRun),
      });
    }
    return jobs;
  }

  /** すべての定期処理を登録する。登録済みなら何もしない。 */
  public async start(schedule?: typeof nodeCronSchedule): Promise<void> {
    if (this.tasks.length > 0) return;
    const register = schedule ?? (await import('node-cron')).schedule;

    for (const job of this.createJobs()) {
      const task = register(
        job.expression,
        async () => {
          await this.runJob(job);
          reportNextRun();
        },
        { name: job.name, timezone: 'Asia/Tokyo', noOverlap: true }
      );
      const reportNextRun = () => {
        const nextRun = job.onNextRun && task.getNextRun();
        if (nextRun) job.onNextRun?.(nextRun);
      };
      this.tasks.push(task);
      reportNextRun();
      if (job.runAtStart) void this.runJob(job);
    }
    logger.info(`${this.tasks.length} 件の定期処理を登録しました。`);
  }

  /** 新しい実行を止め、実行中の処理が終わるまで待つ。 */
  public async stop(): Promise<void> {
    const tasks = this.tasks;
    this.tasks = [];
    await Promise.all(tasks.map((task) => task.destroy()));
    await Promise.all(this.running.values());
  }

  /**
   * 1件の失敗で、ほかの定期処理やアプリを止めない。
   * noOverlap が防ぐのは定時の実行どうしの重なりだけなので、起動時の実行との重なりはここで防ぐ。
   */
  private async runJob(job: CronJob): Promise<void> {
    if (this.running.has(job.name)) return;
    const execution = (async () => {
      try {
        await job.run();
      } catch (error) {
        logger.error(`定期処理「${job.name}」に失敗しました: ${error}`, { error });
      }
    })();
    this.running.set(job.name, execution);
    await execution;
    this.running.delete(job.name);
  }
}
