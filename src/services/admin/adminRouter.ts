import path from 'node:path';
import express, { NextFunction, Request, Response, Router } from 'express';
import { csrfSync } from 'csrf-sync';
import { rateLimit } from 'express-rate-limit';
import session from 'express-session';
import helmet from 'helmet';
import createMemoryStore from 'memorystore';
import {
  ConfigCategory,
  ConfigEffectError,
  ConfigKey,
  ConfigPartialUpdateError,
  ConfigValidationError,
  isConfigKey,
} from '../../config';
import { logger } from '../../utils/logger';
import { createLoginRateLimitKey } from '../webapi/clientAddress';
import { ADMIN_CLIENT_JS } from './adminClient';
import {
  AdminConsoleService,
  AdminOperationError,
  AdminTemplateSaveError,
  PracticeTemplateSubmission,
} from './adminConsoleService';
import { AdminLoginLinkService } from './adminLoginLinkService';
import { AdminLoginTokenService } from './adminLoginTokenService';
import { ADMIN_STYLES } from './adminStyles';
import {
  renderDashboard,
  renderAllSettings,
  renderPage,
  renderPracticeTemplate,
  renderSettingsForm,
  renderSystemSettings,
  renderUnauthorized,
} from './adminViews';

type DashboardSnapshot = Parameters<typeof renderDashboard>[0];

export type AdminRouterOptions = {
  tokenService: AdminLoginTokenService;
  consoleService: AdminConsoleService;
  loginLinks?: AdminLoginLinkService;
  sessionSecret: string;
  sessionTtlMs: number;
  secureCookies?: boolean;
  developmentAccess?: boolean;
  trustedProxySourceIp?: string;
  dashboard: () => DashboardSnapshot;
};

const CATEGORY_TITLES: Record<ConfigCategory, string> = {
  countdown: 'カウントダウン設定',
  notifications: '通知先設定',
  'practice-template': '練習連絡テンプレート',
  advanced: '詳細設定',
  sesame: 'Sesame 設定',
};
const PRACTICE_TEMPLATE_BODY_FIELD = 'practice_template_body';
const PRACTICE_TEMPLATE_PAGE_ID_FIELD = 'practice_template_page_id';

export function createAdminRouter(options: AdminRouterOptions): Router {
  const router = Router();
  const MemoryStore = createMemoryStore(session);
  const store = new MemoryStore({ checkPeriod: 60 * 60 * 1_000 });
  const { csrfSynchronisedProtection, generateToken, revokeToken } = csrfSync({
    getTokenFromRequest: (request) =>
      typeof request.body?._csrf === 'string' ? request.body._csrf : undefined,
    errorConfig: {
      statusCode: 403,
      message: 'CSRF token validation failed',
      code: 'EBADCSRFTOKEN',
    },
  });

  router.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'"],
          connectSrc: ["'self'"],
          baseUri: ["'none'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: options.secureCookies === false ? null : [],
        },
      },
      referrerPolicy: { policy: 'no-referrer' },
    })
  );
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.get('/assets/tabler-icons.css', (_req, res) => {
    res
      .type('text/css')
      .sendFile(path.resolve(require.resolve('@tabler/icons-webfont/dist/tabler-icons.min.css')));
  });
  // 3.53 以降の tabler-icons.min.css は、分類ごとに分割した woff2 を参照する。
  const tablerFontsDirectory = path.join(
    path.dirname(require.resolve('@tabler/icons-webfont/dist/tabler-icons.min.css')),
    'fonts'
  );
  router.get('/assets/fonts/:file', (req, res, next) => {
    const file = String(req.params.file);
    if (!/^tabler-icons(?:\.[a-z0-9-]+)?\.woff2$/.test(file)) {
      next();
      return;
    }
    res.type('font/woff2').sendFile(file, { root: tablerFontsDirectory }, (error) => {
      if (error && !res.headersSent) next();
    });
  });
  router.get('/assets/admin.css', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.type('text/css').send(ADMIN_STYLES);
  });
  router.get('/assets/admin.js', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.type('text/javascript').send(ADMIN_CLIENT_JS);
  });
  router.get('/assets/htmx.min.js', (_req, res) => {
    res
      .type('text/javascript')
      .sendFile(path.resolve(require.resolve('htmx.org/dist/htmx.min.js')));
  });
  router.use(
    session({
      name: options.secureCookies === false ? 'glineze-admin-preview' : '__Host-glineze-admin',
      secret: options.sessionSecret,
      store,
      resave: false,
      saveUninitialized: false,
      proxy: true,
      cookie: {
        secure: options.secureCookies ?? true,
        httpOnly: true,
        sameSite: 'strict',
        path: '/',
        maxAge: options.sessionTtlMs,
      },
    })
  );
  router.use(express.urlencoded({ extended: false, limit: '64kb' }));

  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1_000,
    limit: 20,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: createLoginRateLimitKey(options.trustedProxySourceIp),
  });
  router.get('/login', loginLimiter, async (req, res) => {
    try {
      const token = typeof req.query.token === 'string' ? req.query.token : '';
      await options.tokenService.verify(token);
      await regenerateSession(req);
      req.session.adminAuthenticatedAt = Date.now();
      logger.info('管理画面へのログインに成功しました（actor: notion-admin-session）。');
      res.redirect(303, '/admin');
    } catch {
      logger.info('管理画面へのログインに失敗しました。');
      res.status(401).type('html').send(renderUnauthorized());
    }
  });

  router.use((req, res, next) => {
    if (options.developmentAccess && isLoopbackAddress(req.socket.remoteAddress)) {
      req.session.adminAuthenticatedAt ??= Date.now();
      next();
      return;
    }
    if (!req.session.adminAuthenticatedAt) {
      res.status(401).type('html').send(renderUnauthorized());
      return;
    }
    next();
  });
  router.use(csrfSynchronisedProtection);

  router.get('/', (req, res) => {
    const csrfToken = generateToken(req);
    const reload = options.consoleService.getConfigReloadStatus();
    const link = options.loginLinks?.getStatus() ?? {};
    const content = renderDashboard(options.dashboard(), {
      configReloadAt: reload.at?.toISOString(),
      configReloadError: reload.error,
      loginLinkExpiresAt: link.expiresAt?.toISOString(),
      loginLinkNextRotationAt: link.nextRotationAt?.toISOString(),
      loginLinkError: link.error,
    });
    sendPage(res, {
      title: '稼働状況',
      active: 'dashboard',
      content,
      csrfToken,
      authenticated: true,
      notice: getNotice(req.query.result),
    });
  });

  router.get('/settings', (req, res) => {
    renderAllSettingsPage(req, res, options.consoleService);
  });

  router.post('/settings', async (req, res) => {
    const input = bodyWithoutCsrf(req.body);
    const body = input[PRACTICE_TEMPLATE_BODY_FIELD];
    const pageId = input[PRACTICE_TEMPLATE_PAGE_ID_FIELD];
    delete input[PRACTICE_TEMPLATE_BODY_FIELD];
    delete input[PRACTICE_TEMPLATE_PAGE_ID_FIELD];
    const practiceTemplate = typeof body === 'string' ? { body, pageId } : undefined;
    try {
      const updatedKeys = await options.consoleService.updateAllSettings(input, practiceTemplate);
      logger.info(
        `管理画面から設定を保存しました: ${updatedKeys.join(', ') || '設定の変更なし'}（actor: notion-admin-session）`
      );
      res.redirect(303, '/admin/settings?result=saved');
    } catch (error) {
      const status = settingsErrorStatus(error);
      renderAllSettingsPage(req, res, options.consoleService, status, safeAdminError(error), {
        fieldErrors: error instanceof ConfigValidationError ? { [error.key]: error.message } : {},
        submittedInput: input,
        submittedPracticeTemplate: practiceTemplate,
      });
    }
  });

  router.get('/settings/:category', (req, res) => {
    if (req.params.category === 'system') {
      res.redirect(302, '/admin/settings#system');
      return;
    }
    const category = parseCategory(req.params.category);
    if (!category) {
      res
        .status(404)
        .type('html')
        .send(
          renderPage({
            title: '見つかりません',
            content: '<p>指定された設定画面はありません。</p>',
          })
        );
      return;
    }
    res.redirect(
      302,
      `/admin/settings#${category === 'practice-template' ? 'practice' : category}`
    );
  });

  router.post('/settings/:category', async (req, res) => {
    const category = parseCategory(req.params.category);
    if (!category) {
      res
        .status(404)
        .type('html')
        .send(
          renderPage({
            title: '見つかりません',
            content: '<p>指定された設定画面はありません。</p>',
          })
        );
      return;
    }
    const input = bodyWithoutCsrf(req.body);
    try {
      const updatedKeys = await options.consoleService.updateSettings(category, input);
      logger.info(
        `管理画面から設定を保存しました: ${updatedKeys.join(', ') || '設定の変更なし'}（actor: notion-admin-session）`
      );
      res.redirect(303, `/admin/settings?result=saved#${category}`);
    } catch (error) {
      const status = settingsErrorStatus(error);
      renderAllSettingsPage(req, res, options.consoleService, status, safeAdminError(error), {
        category,
        fieldErrors: error instanceof ConfigValidationError ? { [error.key]: error.message } : {},
        submittedInput: input,
      });
    }
  });

  router.post('/actions/verify-channel', async (req, res) => {
    const rawKey = typeof req.body?._verify === 'string' ? req.body._verify : '';
    if (!isConfigKey(rawKey)) {
      renderAllSettingsPage(
        req,
        res,
        options.consoleService,
        400,
        '確認する設定を特定できませんでした。'
      );
      return;
    }

    const key: ConfigKey = rawKey;
    const input = typeof req.body?.[key] === 'string' ? req.body[key] : '';
    try {
      const channel = await options.consoleService.verifyDiscordChannel(key, input);
      renderAllSettingsPage(req, res, options.consoleService, 200, undefined, {
        submittedInput: bodyWithoutCsrf(req.body),
        channelChecks: {
          [key]: {
            ok: true,
            message: `確認できました: ${channel.serverName}・${channel.name}`,
          },
        },
      });
    } catch (error) {
      const message = safeAdminError(error);
      const responseStatus = req.get('HX-Request') === 'true' ? 200 : 400;
      renderAllSettingsPage(req, res, options.consoleService, responseStatus, message, {
        submittedInput: bodyWithoutCsrf(req.body),
        fieldErrors: error instanceof ConfigValidationError ? { [key]: error.message } : {},
        channelChecks:
          error instanceof ConfigValidationError ? {} : { [key]: { ok: false, message } },
      });
    }
  });

  router.post('/actions/verify-notion-database', async (req, res) => {
    const rawKey = typeof req.body?._verify === 'string' ? req.body._verify : '';
    if (!isConfigKey(rawKey)) {
      renderAllSettingsPage(
        req,
        res,
        options.consoleService,
        400,
        '確認する設定を特定できませんでした。'
      );
      return;
    }

    const key: ConfigKey = rawKey;
    const input = typeof req.body?.[key] === 'string' ? req.body[key] : '';
    try {
      const database = await options.consoleService.verifyNotionDatabase(key, input);
      const submittedInput = bodyWithoutCsrf(req.body);
      submittedInput[key] = database.id;
      renderAllSettingsPage(req, res, options.consoleService, 200, undefined, {
        submittedInput,
        channelChecks: {
          [key]: { ok: true, message: `確認できました: ${database.name}` },
        },
      });
    } catch (error) {
      const message = safeAdminError(error);
      const responseStatus = req.get('HX-Request') === 'true' ? 200 : 400;
      renderAllSettingsPage(req, res, options.consoleService, responseStatus, message, {
        submittedInput: bodyWithoutCsrf(req.body),
        fieldErrors: error instanceof ConfigValidationError ? { [key]: error.message } : {},
        channelChecks:
          error instanceof ConfigValidationError ? {} : { [key]: { ok: false, message } },
      });
    }
  });

  router.post('/actions/reload-config', async (req, res, next) => {
    try {
      await options.consoleService.reloadConfig();
      logger.info('管理画面から設定を再読込しました（actor: notion-admin-session）。');
      res.redirect(303, '/admin/settings?result=config-reloaded#system');
    } catch (error) {
      if (error instanceof ConfigEffectError) {
        renderAllSettingsPage(req, res, options.consoleService, 503, safeAdminError(error));
        return;
      }
      next(error);
    }
  });
  router.post('/actions/reload-template', async (req, res, next) => {
    try {
      await options.consoleService.reloadPracticeTemplate();
      res.redirect(303, '/admin/settings?result=template-reloaded#practice');
    } catch (error) {
      if (error instanceof AdminOperationError) {
        renderAllSettingsPage(req, res, options.consoleService, 503, safeAdminError(error));
        return;
      }
      next(error);
    }
  });
  router.post('/actions/rotate-login-link', async (_req, res, next) => {
    try {
      await options.consoleService.rotateLoginLink();
      res.redirect(303, '/admin/settings?result=link-rotated#system');
    } catch (error) {
      next(error);
    }
  });
  router.post('/logout', (req, res, next) => {
    revokeToken(req);
    req.session.destroy((error) => {
      if (error) return next(error);
      res.set('Clear-Site-Data', '"cache", "cookies", "storage"');
      res.redirect(303, '/admin');
    });
  });

  router.use((_req, res) => {
    res
      .status(404)
      .type('html')
      .send(
        renderPage({ title: '見つかりません', content: '<p>指定されたページはありません。</p>' })
      );
  });
  router.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
    void _next;
    const status = isCsrfError(error) ? 403 : getHttpStatus(error) === 413 ? 413 : 503;
    logger.error(`管理画面の操作に失敗しました: ${safeAdminError(error)}`, { error });
    if (!res.headersSent) {
      res
        .status(status)
        .type('html')
        .send(
          renderPage({
            title: '操作に失敗しました',
            content: '<p>時間をおいて再度お試しください。</p>',
            error:
              status === 403
                ? 'フォームの有効期限が切れました。画面を再読込してください。'
                : status === 413
                  ? '送信内容が大きすぎます。'
                  : '外部サービスとの通信に失敗しました。',
            authenticated: Boolean(req.session?.adminAuthenticatedAt),
            csrfToken: req.session?.adminAuthenticatedAt ? generateToken(req) : undefined,
          })
        );
    }
  });

  return router;
}

type SettingsPageState = {
  category?: ConfigCategory;
  fieldErrors?: Readonly<Record<string, string>>;
  submittedInput?: Readonly<Record<string, string>>;
  submittedPracticeTemplate?: PracticeTemplateSubmission;
  channelChecks?: Readonly<Record<string, { ok: boolean; message: string }>>;
};

function renderAllSettingsPage(
  req: Request,
  res: Response,
  consoleService: AdminConsoleService,
  status = 200,
  error?: string,
  state?: SettingsPageState
): void {
  const csrfToken = req.csrfToken ? req.csrfToken() : '';
  const fieldsFor = (category: ConfigCategory) =>
    consoleService.getSettings(category).map((field) => ({
      ...field,
      ...((!state?.category || state.category === category) &&
      !field.secret &&
      typeof state?.submittedInput?.[field.key] === 'string'
        ? { value: state?.submittedInput?.[field.key] }
        : {}),
    }));

  const countdownFields = fieldsFor('countdown');
  const notificationFields = fieldsFor('notifications');
  const practiceDestination = notificationFields.filter(
    (field) => field.key === 'practice_remind_threadid'
  );
  const otherNotifications = notificationFields.filter(
    (field) => field.key !== 'practice_remind_threadid'
  );
  const templateFields = fieldsFor('practice-template');
  const sesameFields = fieldsFor('sesame');
  const errors = state?.fieldErrors ?? {};
  const channelChecks = state?.channelChecks ?? {};
  const practiceTemplate = consoleService.getPracticeTemplate();
  // 編集中の本文は表示元のページと組で戻す。今のページと組にすると、次の保存で上書きしてしまう。
  const displayedTemplate = state?.submittedPracticeTemplate ?? {
    body: practiceTemplate.preview,
    pageId: practiceTemplate.status.pageId,
  };
  const content = renderAllSettings({
    practiceDestination: renderSettingsForm(
      'notifications',
      practiceDestination,
      csrfToken,
      errors,
      channelChecks
    ),
    practiceTemplate: renderPracticeTemplate(
      {
        ...practiceTemplate,
        preview: displayedTemplate.body,
        pageId: displayedTemplate.pageId,
      },
      templateFields,
      csrfToken,
      errors
    ),
    countdown: renderSettingsForm('countdown', countdownFields, csrfToken, errors, channelChecks),
    notifications: renderSettingsForm(
      'notifications',
      otherNotifications,
      csrfToken,
      errors,
      channelChecks
    ),
    advanced: renderSettingsForm(
      'advanced',
      fieldsFor('advanced'),
      csrfToken,
      errors,
      channelChecks
    ),
    sesame: renderSettingsForm('sesame', sesameFields, csrfToken, errors),
    system: renderSystemSettings(consoleService.getSystemStatus(), csrfToken),
    csrfToken,
  });
  res
    .status(status)
    .type('html')
    .send(
      renderPage({
        title: '設定',
        active: 'settings',
        content,
        csrfToken,
        authenticated: true,
        notice: getNotice(req.query.result),
        error,
      })
    );
}

function sendPage(res: Response, options: Parameters<typeof renderPage>[0]): void {
  res.type('html').send(renderPage(options));
}

function parseCategory(value: string): ConfigCategory | undefined {
  return Object.hasOwn(CATEGORY_TITLES, value) ? (value as ConfigCategory) : undefined;
}

function bodyWithoutCsrf(body: unknown): Record<string, string> {
  if (typeof body !== 'object' || body === null) return {};
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(body)) {
    if (key === '_csrf') continue;
    if (typeof value === 'string') result[key] = value;
    else if (Array.isArray(value)) {
      for (let index = value.length - 1; index >= 0; index--) {
        if (typeof value[index] !== 'string') continue;
        result[key] = value[index];
        break;
      }
    }
  }
  return result;
}

function getNotice(value: unknown): string | undefined {
  const notices: Record<string, string> = {
    saved: '設定を保存しました。',
    'config-reloaded': '設定を Notion から再読込しました。',
    'template-reloaded': 'テンプレートを再読込しました。',
    'link-rotated': 'ログインリンクを更新しました。',
  };
  return typeof value === 'string' ? notices[value] : undefined;
}

/** 設定を保存できなかったときの応答コード。入力の誤りでなければ、原因をログに残す。 */
function settingsErrorStatus(error: unknown): number {
  if (error instanceof ConfigValidationError || error instanceof AdminOperationError) return 400;
  logger.error('管理画面からの設定の保存に失敗しました', { error });
  return 503;
}

function safeAdminError(error: unknown): string {
  if (
    error instanceof AdminTemplateSaveError ||
    error instanceof ConfigValidationError ||
    error instanceof ConfigEffectError ||
    error instanceof ConfigPartialUpdateError ||
    error instanceof AdminOperationError
  ) {
    return error.message;
  }
  return '管理画面の操作に失敗しました。';
}

function isLoopbackAddress(address: string | undefined): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function isCsrfError(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && 'code' in error && error.code === 'EBADCSRFTOKEN'
  );
}

function getHttpStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('status' in error)) return undefined;
  const status = Number(error.status);
  return Number.isInteger(status) ? status : undefined;
}

function regenerateSession(req: Request): Promise<void> {
  return new Promise((resolve, reject) => {
    req.session.regenerate((error) => (error ? reject(error) : resolve()));
  });
}
