import { z } from 'zod';

// .env は npm start と npm run dev が Node.js の --env-file で読み込む。ここで読むと、
// テストやプレビューにまで手元の認証情報が入ってしまう。

const booleanEnvironmentVariable = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().default(10000),
    DISCORD_BOT_TOKEN: z.string().min(1),
    DISCORD_LOG_CHANNEL_ID: z
      .string()
      .regex(/^\d{17,20}$/)
      .optional(),
    NOTION_TOKEN: z.string().min(1),
    NOTION_CONFIGURATION_DATABASEID: z.string().min(1),
    SESAME_ENABLED: booleanEnvironmentVariable,
    NOTION_AUTOMATION_ENABLED: booleanEnvironmentVariable,
    NOTION_AUTOMATION_VERIFICATION_TOKEN: z.string().min(1).optional(),
    NOTION_AUTOMATION_ALLOWED_AUTOMATION_IDS: z.string().min(1).optional(),
    NOTION_AUTOMATION_ALLOWED_ACTION_IDS: z.string().min(1).optional(),
    NOTION_AUTOMATION_ALLOWED_DATABASE_IDS: z.string().min(1).optional(),
    // フォームの重複した回答を削除するデータベース。指定しなければ削除は行わない。
    NOTION_AUTOMATION_FORM_DATABASE_IDS: z.string().optional(),
    ADMIN_ENABLED: booleanEnvironmentVariable,
    ADMIN_BASE_URL: z.string().url().optional(),
    ADMIN_AUTH_SECRET: z.string().min(32).optional(),
    ADMIN_NOTION_LOGIN_BLOCK_ID: z.string().min(1).optional(),
    ADMIN_TOKEN_ROTATION_CRON: z.string().min(1).default('5 4 * * *'),
    ADMIN_TOKEN_TTL_HOURS: z.coerce.number().int().positive().default(48),
    ADMIN_SESSION_TTL_HOURS: z.coerce.number().int().positive().default(12),
    // 不正な値でも起動は止めず、ログイン回数を共通の枠で数える。
    TRUSTED_PROXY_SOURCE_IP: z.string().trim().optional(),
    BRANCH: z.string().default('refs/heads/main'),
    DISCORD_VOID_GUILD_ID: z.string().trim().optional(),
  })
  .superRefine((value, context) => {
    if (!value.ADMIN_ENABLED) return;
    for (const key of [
      'ADMIN_BASE_URL',
      'ADMIN_AUTH_SECRET',
      'ADMIN_NOTION_LOGIN_BLOCK_ID',
    ] as const) {
      if (!value[key]) {
        context.addIssue({
          code: 'custom',
          path: [key],
          message: `${key} is required when ADMIN_ENABLED=true`,
        });
      }
    }
    if (value.ADMIN_BASE_URL) {
      const adminUrl = new URL(value.ADMIN_BASE_URL);
      if (
        adminUrl.protocol !== 'https:' ||
        adminUrl.username ||
        adminUrl.password ||
        adminUrl.pathname !== '/' ||
        adminUrl.search ||
        adminUrl.hash
      ) {
        context.addIssue({
          code: 'custom',
          path: ['ADMIN_BASE_URL'],
          message: 'ADMIN_BASE_URL must be an HTTPS origin without credentials, path, or query',
        });
      }
    }
  });

const _env = envSchema.safeParse(process.env);

if (!_env.success) {
  console.error('❌ Invalid environment variables:', _env.error.format());
  process.exit(1);
}

export const env = _env.data;

export function parseCommaSeparatedIds(value: string): string[] {
  return value
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
}
