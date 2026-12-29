import { randomBytes } from 'node:crypto';
import { config, ConfigEffectHandlers, configService } from './config';
import { env } from './env';
import { CronService } from './services/cron/CronService';
import { DiscordService } from './services/discord/discordService';
import { NotionService } from './services/notion/notionService';
import { SesameService } from './services/sesame/sesameService';
import { WebServerService } from './services/webapi/webServerService';
import { updateBotProfile } from './services/discord/functions/CountdownFunctions';
import { AdminConsoleService } from './services/admin/adminConsoleService';
import { AdminLoginLinkService } from './services/admin/adminLoginLinkService';
import { AdminLoginTokenService } from './services/admin/adminLoginTokenService';
import { LogMessage, Services } from './types/types';
import { registerShutdownSignals, ShutdownStep } from './shutdown';
import { logger } from './utils/logger';

export function formatDiscordLogMessage(logMessage: LogMessage): string {
  return `[${logMessage.level}] ${logMessage.message}`;
}

/** 設定の変更や再読込を、実行中の各サービスへ反映する処理。失敗は例外で伝える。 */
export function createConfigEffectHandlers({
  notion,
  discord,
  sesame,
}: Required<Services>): Required<ConfigEffectHandlers> {
  return {
    'bot-profile': () => updateBotProfile(discord),
    'practice-template': async () => {
      // reload は失敗しても例外を投げず、以前のテンプレートを使い続ける。
      const result = await notion.practiceTemplateService.reload();
      if (!result.updated) throw new Error(result.message);
    },
    sesame: () => sesame.reloadConfiguration(),
    reminder: () => notion.reloadReminderService(),
  };
}

// メイン処理
export const main = async (initialize: () => Promise<void> = initializeServices) => {
  logger.info('glineze アプリケーションを起動します');

  // サービスの初期化
  await initialize();
};

// 主要なサービスを束ねる変数
let services: Services;

/** 起動を始めたサービス。起動の途中で停止の合図を受けても、ここまでの分を止める。 */
const started: {
  web?: Pick<WebServerService, 'stop'>;
  cron?: Pick<CronService, 'stop'>;
  discord?: { client: Pick<DiscordService['client'], 'destroy'> };
} = {};

/** 受付を先に閉じ、新しい処理が始まらない状態にしてから、送信に使う Discord を切断する。 */
export function createShutdownSteps({ web, cron, discord }: typeof started): ShutdownStep[] {
  return [
    ...(web ? [{ name: 'HTTPの受付', stop: () => web.stop() }] : []),
    ...(cron ? [{ name: '定期処理', stop: () => cron.stop() }] : []),
    ...(discord
      ? [
          {
            name: 'Discordへの接続',
            stop: async () => {
              // 切断した後のログを、Discord へ送ろうとしない。
              logger.removeAllListeners('discordLog');
              await discord.client.destroy();
            },
          },
        ]
      : []),
  ];
}

export const initializeServices = async () => {
  try {
    // config の初期化
    await config.initializeConfig();

    // NotionService
    const notionService = new NotionService();
    await notionService.practiceTemplateService.reload();

    // SesameService is always constructed so the admin setting can enable it at runtime.
    const sesameService = new SesameService();

    // DiscordService
    const discordService = new DiscordService({
      notion: notionService,
      sesame: sesameService,
    });

    // ログイン直後の /reload でも反映されるよう、起動より先に登録する。
    configService.setEffectHandlers(
      createConfigEffectHandlers({
        notion: notionService,
        discord: discordService,
        sesame: sesameService,
      })
    );

    // DiscordService（Client を起動する）
    started.discord = discordService;
    await discordService.start();

    // Logger の Discord 出力を紐付け
    logger.on('discordLog', async (logMessage) => {
      try {
        const formattedMessage = formatDiscordLogMessage(logMessage);
        await discordService.sendStringsToChannel([formattedMessage], logger.getLoggerChannelId());
      } catch (err) {
        console.error('Failed to route log to DiscordService:', err);
      }
    });

    // サービスを束ねる
    services = {
      notion: notionService,
      discord: discordService,
      sesame: sesameService,
    };

    const developmentAdminEnabled = env.NODE_ENV === 'development' && !env.ADMIN_ENABLED;
    const adminEnabled = env.ADMIN_ENABLED || developmentAdminEnabled;
    let adminTokenService: AdminLoginTokenService | undefined;
    let adminLoginLinks: AdminLoginLinkService | undefined;
    let adminConsoleService: AdminConsoleService | undefined;
    let adminSessionSecret: string | undefined;
    if (adminEnabled) {
      adminSessionSecret = developmentAdminEnabled
        ? randomBytes(48).toString('base64url')
        : env.ADMIN_AUTH_SECRET!;
      adminTokenService = new AdminLoginTokenService(
        adminSessionSecret,
        env.ADMIN_TOKEN_TTL_HOURS * 60 * 60 * 1_000
      );
      if (!developmentAdminEnabled) {
        adminLoginLinks = new AdminLoginLinkService(
          notionService.client,
          adminTokenService,
          env.ADMIN_NOTION_LOGIN_BLOCK_ID!,
          env.ADMIN_BASE_URL!
        );
      }
      adminConsoleService = new AdminConsoleService(configService, services, adminLoginLinks);
    }

    // CronService
    const cronService = new CronService(services, adminLoginLinks);
    started.cron = cronService;
    await cronService.start();

    // WebService
    started.web = new WebServerService(services, {
      ...(adminTokenService && adminConsoleService && adminSessionSecret
        ? {
            admin: {
              tokenService: adminTokenService,
              loginLinks: adminLoginLinks,
              consoleService: adminConsoleService,
              sessionSecret: adminSessionSecret!,
              trustedProxySourceIp: env.TRUSTED_PROXY_SOURCE_IP,
              sessionTtlMs: env.ADMIN_SESSION_TTL_HOURS * 60 * 60 * 1_000,
              secureCookies: !developmentAdminEnabled,
              developmentAccess: developmentAdminEnabled,
            },
          }
        : {}),
    });

    logger.info(
      env.NODE_ENV === 'development' ? `開発環境が起動しました。` : `本番環境が起動しました。`,
      { debug: true }
    );
  } catch (error) {
    logger.error(`アプリの起動に失敗しました: ${error}`, { error });
    process.exit(1);
  }
};

// エラーハンドリング
process.on('unhandledRejection', (reason) => {
  logger.error(`Unhandled Rejection: ${reason}`, { error: reason });
});

if (require.main === module) {
  registerShutdownSignals(() => createShutdownSteps(started));
  main().then(() => {
    logger.info('glineze アプリケーションが起動しました');
  });
}
