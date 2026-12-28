// Discord と Notion に接続せずに、ステータスページと管理画面を手元で表示する検証用サーバー。
// 実行前に npm run build が必要。npm run preview でビルドと起動をまとめて行う。
// 設定値はメモリ上だけで保持し、保存しても Notion には書き込まない。

// dotenv は既存の環境変数を上書きしないため、.env の本番値より先にダミー値を入れる。
Object.assign(globalThis.process.env, {
  NODE_ENV: 'test',
  PORT: globalThis.process.env.PREVIEW_PORT || '4310',
  DISCORD_BOT_TOKEN: 'preview-only-token',
  DISCORD_RELAY_WEBHOOK: 'https://example.com/webhook',
  NOTION_TOKEN: 'preview-only-token',
  NOTION_CONFIGURATION_DATABASEID: 'preview-database',
  ADMIN_ENABLED: 'false',
  SESAME_ENABLED: 'false',
  NOTION_AUTOMATION_ENABLED: 'false',
});
// DISCORD_LOG_CHANNEL_ID は .env から読まれても、Discord のクライアントを作らないため送信されない。

const { ConfigService } = require('../dist/config/service.js');
const { ConfigStore } = require('../dist/config/store.js');
const { AdminConsoleService } = require('../dist/services/admin/adminConsoleService.js');
const { AdminLoginTokenService } = require('../dist/services/admin/adminLoginTokenService.js');
const { WebServerService } = require('../dist/services/webapi/webServerService.js');

const SAMPLE_VALUES = {
  countdown_title: '定期演奏会',
  countdown_channelid: '123456789012345678',
  practice_databaseid: '11111111111111111111111111111111',
};

class InMemoryConfigRepository {
  constructor(values) {
    this.values = new Map(Object.entries(values));
    this.pages = new Map([...this.values.keys()].map((key) => [key, { pageId: key }]));
  }
  async load() {
    return { values: new Map(this.values), pages: new Map(this.pages) };
  }
  async update(key, value) {
    this.values.set(key, value);
  }
  async create(key, value) {
    this.values.set(key, value);
    this.pages.set(key, { pageId: key });
  }
}

async function main() {
  const configs = new ConfigService(new InMemoryConfigRepository(SAMPLE_VALUES), new ConfigStore());
  await configs.initialize();

  let sesameEnabled = false;
  const runtime = {
    notion: {
      client: {
        databases: {
          retrieve: async ({ database_id }) => ({
            id: database_id,
            title: [{ plain_text: 'プレビュー用データベース' }],
          }),
        },
      },
      practiceTemplateService: {
        getStatus: () => ({
          source: 'builtin',
          updated: false,
          message: '組み込みテンプレートを使用中です。',
        }),
        getTemplatePreview: () => '{{date}} の練習連絡（プレビュー）',
        reload: async () => ({
          source: 'builtin',
          updated: false,
          message: '組み込みテンプレートを使用中です。',
        }),
        updateTemplate: async () => ({
          source: 'builtin',
          updated: true,
          message: '更新しました（プレビュー）。',
        }),
      },
    },
    discord: {
      client: {
        isReady: () => true,
        channels: {
          fetch: async (id) =>
            id.startsWith('0')
              ? null
              : {
                  name: 'プレビュー',
                  guild: { name: 'プレビューサーバー' },
                  isSendable: () => true,
                },
        },
      },
      stats: {
        dailyMessages: new Map(),
        dailyReactions: new Map(),
        popularEmojis: new Map([['👍', 3]]),
      },
    },
    sesame: {
      isEnabled: () => sesameEnabled,
      reloadConfiguration: () => {
        sesameEnabled = configs.getAll().get('sesame_enabled') === 'true';
      },
    },
  };

  configs.setEffectHandlers({
    'practice-template': () => runtime.notion.practiceTemplateService.reload(),
    sesame: () => runtime.sesame.reloadConfiguration(),
  });

  const sessionSecret = 'preview-only-session-secret-with-enough-length';
  const webServer = new WebServerService(runtime, {
    admin: {
      tokenService: new AdminLoginTokenService(sessionSecret, 60 * 60 * 1_000),
      consoleService: new AdminConsoleService(configs, runtime),
      sessionSecret,
      sessionTtlMs: 60 * 60 * 1_000,
      secureCookies: false,
      developmentAccess: true,
    },
  });

  const port = globalThis.process.env.PORT;
  globalThis.console.log(`preview: http://localhost:${port}/ と http://localhost:${port}/admin`);
  const stop = async () => {
    await webServer.stop();
    globalThis.process.exit(0);
  };
  globalThis.process.on('SIGINT', stop);
  globalThis.process.on('SIGTERM', stop);
}

main().catch((error) => {
  globalThis.console.error(error);
  globalThis.process.exit(1);
});
