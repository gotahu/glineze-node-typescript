import express, { Express, Request } from 'express';
import { Server } from 'node:http';
import { config } from '../../config';
import { env, parseCommaSeparatedIds } from '../../env';
import {
  isNotionAutomationWebhookEvent,
  NotionAutomationWebhookEvent,
  Services,
} from '../../types/types';
import { getBuildInfo } from '../../utils/buildInfo';
import { logger } from '../../utils/logger';
import { trustAdjacentProxy } from './clientAddress';
import {
  NotionAutomationService,
  UnsupportedNotionWebhookResourceError,
} from './notionAutomationService';
import { NotionWebhookSecurity } from './notionWebhookSecurity';
import { ServiceHealth, STATUS_PAGE_HTML, StatusSnapshot } from './statusPage';
import { AdminRouterOptions, createAdminRouter } from '../admin/adminRouter';

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAILY_STATS_RETENTION_DAYS = 14;
const FORCE_CLOSE_DELAY_MS = 2_000;

export class WebServerService {
  private readonly app: Express;
  private readonly notionAutomation?: NotionAutomationService;
  private readonly notionWebhookSecurity?: NotionWebhookSecurity;
  private server?: Server;
  private closeAdmin?: () => void;

  private readonly requestStats = {
    total: 0,
    daily: new Map<string, number>(),
    startTime: new Date(),
  };

  constructor(
    private readonly services: Services,
    private readonly options: { admin?: Omit<AdminRouterOptions, 'dashboard'> } = {}
  ) {
    logger.info('WebServerService の初期化を開始します。');

    if (env.NOTION_AUTOMATION_ENABLED) {
      const verificationToken = env.NOTION_AUTOMATION_VERIFICATION_TOKEN;
      const allowedAutomationIds = env.NOTION_AUTOMATION_ALLOWED_AUTOMATION_IDS;
      const allowedActionIds = env.NOTION_AUTOMATION_ALLOWED_ACTION_IDS;
      const allowedDatabaseIds = env.NOTION_AUTOMATION_ALLOWED_DATABASE_IDS;

      if (!verificationToken || !allowedAutomationIds || !allowedActionIds || !allowedDatabaseIds) {
        throw new Error('Notion automation configuration is incomplete');
      }

      this.notionWebhookSecurity = new NotionWebhookSecurity({
        verificationToken,
        allowedAutomationIds: parseCommaSeparatedIds(allowedAutomationIds),
        allowedActionIds: parseCommaSeparatedIds(allowedActionIds),
        allowedDatabaseIds: parseCommaSeparatedIds(allowedDatabaseIds),
      });
      this.notionAutomation = new NotionAutomationService(services, this.notionWebhookSecurity);
    } else {
      logger.info('Notion automation is disabled');
    }
    this.app = express();

    this.configureMiddleware();
    this.setupAPIEndpoints();
    this.start();

    logger.info('WebServerService の初期化が終了しました。');
  }

  private configureMiddleware() {
    this.app.disable('x-powered-by');
    this.app.set('trust proxy', trustAdjacentProxy);
    this.app.use((req, res, next) => {
      res.set({
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      });

      if (!this.isMonitoringRequest(req)) {
        this.incrementRequestCount();
      }
      next();
    });
    if (env.NOTION_AUTOMATION_ENABLED) {
      this.app.use(
        '/automation',
        express.json({
          limit: '256kb',
          verify: (req, _res, body) => {
            (req as Request & { rawBody?: Buffer }).rawBody = Buffer.from(body);
          },
        })
      );
    }
  }

  private setupAPIEndpoints() {
    this.app.get('/', (_req, res) => {
      res
        .set({
          'Cache-Control': 'public, max-age=300, stale-while-revalidate=86400',
          'Content-Security-Policy':
            "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        })
        .type('html')
        .send(STATUS_PAGE_HTML);
    });

    this.app.get('/api/status', (_req, res) => {
      res
        .set({
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
        })
        .json(this.getStatusSnapshot());
    });

    this.app.get('/health', (_req, res) => {
      const { version, commit } = getBuildInfo();
      res
        .set('Cache-Control', 'no-store')
        .status(200)
        .type('text')
        .send(`This app is running\nversion: ${version}\ncommit: ${commit}`);
    });

    const notionAutomation = this.notionAutomation;
    const notionWebhookSecurity = this.notionWebhookSecurity;

    if (!notionAutomation || !notionWebhookSecurity) {
      this.app.post('/automation', (_req, res) => {
        res.status(503).json({ error: 'service_disabled' });
      });
    } else {
      this.app.post('/automation', async (req, res) => {
        let reservedEventId: string | undefined;
        try {
          logger.debug('Received webhook request to /automation');

          const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
          const signature = req.get('X-Notion-Signature');
          if (!rawBody || !notionWebhookSecurity.verifySignature(rawBody, signature)) {
            res.status(401).json({ error: 'invalid_signature' });
            return;
          }

          if (!req.body) {
            res.status(400).json({ error: 'missing_body' });
            return;
          }

          if (!isNotionAutomationWebhookEvent(req.body)) {
            res.status(400).json({ error: 'invalid_body' });
            return;
          }

          const event: NotionAutomationWebhookEvent = req.body;
          const authorization = notionWebhookSecurity.reserveEvent(event);
          if (authorization === 'unsupported_source') {
            res.status(403).json({ error: 'unsupported_source' });
            return;
          }
          if (authorization === 'replay') {
            res.status(200).end();
            return;
          }

          reservedEventId = event.source.event_id;
          await notionAutomation.handleNotionAutomationWebhookEvent(event);
          res.status(200).end();
        } catch (error) {
          if (error instanceof UnsupportedNotionWebhookResourceError) {
            logger.error(`Rejected Notion webhook resource: ${error.message}`);
            res.status(403).json({ error: 'unsupported_resource' });
            return;
          }

          if (reservedEventId) notionWebhookSecurity.releaseEvent(reservedEventId);
          logger.error(`Error in API endpoint: ${error}`, { error });
          res.status(500).json({ error: 'internal_error' });
        }
      });
    }

    if (this.options.admin) {
      const admin = createAdminRouter({
        ...this.options.admin,
        dashboard: () => this.getStatusSnapshot(),
      });
      this.closeAdmin = admin.close;
      this.app.use('/admin', admin.router);
    }

    this.app.use((_req, res) => {
      res.status(404).json({ error: 'not_found' });
    });

    this.app.use(
      (
        error: unknown,
        _req: express.Request,
        res: express.Response,
        _next: express.NextFunction
      ) => {
        void _next;
        const status =
          typeof error === 'object' && error !== null && 'status' in error
            ? Number((error as { status?: unknown }).status)
            : 500;

        logger.error(
          `Web server request failed: ${error instanceof Error ? error.message : String(error)}`
        );
        if (!res.headersSent) {
          if (status === 400) {
            res.status(400).json({ error: 'invalid_json' });
          } else if (status === 413) {
            res.status(413).json({ error: 'payload_too_large' });
          } else {
            res.status(500).json({ error: 'internal_error' });
          }
        }
      }
    );
  }

  private start() {
    logger.info('Glineze API サーバーの起動を試みます……');

    const port = config.app.port;
    this.server = this.app.listen(port, (error) => {
      // Express 5 は、ポートが使用中のときなどもこの関数を呼ぶ。
      if (error) {
        logger.error(`ポート ${port} で API サーバーを起動できませんでした: ${error}`, { error });
        return;
      }
      logger.info(`Glineze API サーバーがポート ${port} で起動しました`);
    });

    this.server.requestTimeout = 15_000;
    this.server.headersTimeout = 16_000;
    this.server.keepAliveTimeout = 5_000;
  }

  /** 新しい接続の受付をやめ、処理中のリクエストが終わるのを待つ。長引く接続は切断する。 */
  public async stop(): Promise<void> {
    this.closeAdmin?.();
    const server = this.server;
    this.server = undefined;
    if (!server) return;

    // 応答を終えて再利用を待つだけの接続と、終わらない処理のために、停止を待たせない。
    const idleTimer = setInterval(() => server.closeIdleConnections(), 100);
    const forceTimer = setTimeout(() => server.closeAllConnections(), FORCE_CLOSE_DELAY_MS);
    try {
      // close が失敗するのは、ポートを使えず起動できていなかったときだけ。
      await new Promise<void>((resolve) => server.close(() => resolve()));
    } finally {
      clearInterval(idleTimer);
      clearTimeout(forceTimer);
    }
  }

  private isMonitoringRequest(req: Request): boolean {
    return (
      req.method === 'GET' &&
      (req.path === '/' || req.path === '/api/status' || req.path === '/health')
    );
  }

  private incrementRequestCount() {
    this.requestStats.total++;
    const today = this.getJstDateKey();
    this.requestStats.daily.set(today, (this.requestStats.daily.get(today) ?? 0) + 1);
    this.pruneDailyStats();
  }

  private pruneDailyStats() {
    if (this.requestStats.daily.size <= DAILY_STATS_RETENTION_DAYS) return;

    const oldestKeys = [...this.requestStats.daily.keys()]
      .sort()
      .slice(0, this.requestStats.daily.size - DAILY_STATS_RETENTION_DAYS);
    for (const key of oldestKeys) {
      this.requestStats.daily.delete(key);
    }
  }

  private getJstDateKey(): string {
    return new Date(Date.now() + JST_OFFSET_MS).toISOString().slice(0, 10);
  }

  public getStatusSnapshot(): StatusSnapshot {
    const today = this.getJstDateKey();
    const discordOnline = this.services.discord.client.isReady();
    const services = this.createServiceHealth(discordOnline);

    return {
      generatedAt: new Date().toISOString(),
      overall: services.some((service) => service.state === 'offline')
        ? 'offline'
        : services.some((service) => service.state === 'degraded')
          ? 'degraded'
          : 'operational',
      services,
      system: {
        uptimeSeconds: Math.floor(process.uptime()),
        requestsToday: this.requestStats.daily.get(today) ?? 0,
        requestsTotal: this.requestStats.total,
        memoryRssBytes: process.memoryUsage().rss,
        startedAt: this.requestStats.startTime.toISOString(),
      },
      activity: {
        discordMessagesToday: this.services.discord.stats.dailyMessages.get(today) ?? 0,
        discordReactionsToday: this.services.discord.stats.dailyReactions.get(today) ?? 0,
        popularReactions: [...this.services.discord.stats.popularEmojis.entries()]
          .sort((left, right) => right[1] - left[1])
          .slice(0, 5)
          .map(([emoji, count]) => ({ emoji, count })),
      },
    };
  }

  private createServiceHealth(discordOnline: boolean): ServiceHealth[] {
    const sesameEnabled = this.services.sesame?.isEnabled() ?? false;
    return [
      {
        id: 'discord',
        name: 'Discord',
        state: discordOnline ? 'operational' : 'offline',
        label: discordOnline ? '正常' : '停止',
        detail: discordOnline ? '接続中' : '未接続',
        meta: discordOnline ? 'Gateway ready' : '再接続を待機',
      },
      {
        id: 'web-api',
        name: 'Web API',
        state: 'operational',
        label: '正常',
        detail: '稼働中',
        meta: 'HTTP 200 OK',
      },
      {
        id: 'notion-automation',
        name: 'Notion 自動化',
        state: env.NOTION_AUTOMATION_ENABLED ? 'operational' : 'disabled',
        label: env.NOTION_AUTOMATION_ENABLED ? '正常' : '停止',
        detail: env.NOTION_AUTOMATION_ENABLED ? '受付可能' : '無効化済み',
        meta: env.NOTION_AUTOMATION_ENABLED ? 'Webhook ready' : 'Feature disabled',
      },
      {
        id: 'sesame',
        name: 'Sesame 連携',
        state: sesameEnabled ? (discordOnline ? 'operational' : 'degraded') : 'disabled',
        label: sesameEnabled ? (discordOnline ? '正常' : '確認中') : '停止',
        detail: sesameEnabled ? '定期更新' : '無効化済み',
        meta: sesameEnabled ? '5分間隔' : 'Feature disabled',
      },
      {
        id: 'webhook',
        name: 'Webhook API',
        state: env.NOTION_AUTOMATION_ENABLED ? 'operational' : 'disabled',
        label: env.NOTION_AUTOMATION_ENABLED ? '正常' : '停止',
        detail: env.NOTION_AUTOMATION_ENABLED ? '待機中' : '受付停止',
        meta: '/automation',
      },
    ];
  }
}
