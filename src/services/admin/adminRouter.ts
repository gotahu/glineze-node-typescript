import { Router } from 'express';
import helmet from 'helmet';
import { AdminConsoleService } from './adminConsoleService';
import { AdminLoginLinkService } from './adminLoginLinkService';
import { renderDashboard, renderPage } from './adminViews';
import { createActionsRouter } from './routes/actions';
import { createAssetsRouter } from './routes/assets';
import { AdminAuthOptions, createAuthRouter, generateToken } from './routes/auth';
import { handleAdminError, sendNotFound } from './routes/errors';
import { createSettingsRouter } from './routes/settings';
import { getNotice } from './routes/settingsPage';

type DashboardSnapshot = Parameters<typeof renderDashboard>[0];

export type AdminRouterOptions = AdminAuthOptions & {
  consoleService: AdminConsoleService;
  loginLinks?: AdminLoginLinkService;
  dashboard: () => DashboardSnapshot;
};

/** 登録の順序に意味がある。アセットだけを認証の前に置き、画面と操作は認証と CSRF の検査の後に置く。 */
export function createAdminRouter(options: AdminRouterOptions): {
  router: Router;
  /** 裏で動くタイマーを止める。Web サーバーを停止するときに呼ぶ。 */
  close(): void;
} {
  const router = Router();
  const auth = createAuthRouter(options);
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
  router.use('/assets', createAssetsRouter());
  router.use(auth.router);

  router.get('/', (req, res) => {
    const reload = options.consoleService.getConfigReloadStatus();
    const link = options.loginLinks?.getStatus() ?? {};
    const content = renderDashboard(options.dashboard(), {
      configReloadAt: reload.at?.toISOString(),
      configReloadError: reload.error,
      loginLinkExpiresAt: link.expiresAt?.toISOString(),
      loginLinkNextRotationAt: link.nextRotationAt?.toISOString(),
      loginLinkError: link.error,
    });
    res.type('html').send(
      renderPage({
        title: '稼働状況',
        active: 'dashboard',
        content,
        csrfToken: generateToken(req),
        authenticated: true,
        notice: getNotice(req.query.result),
      })
    );
  });

  router.use('/settings', createSettingsRouter(options.consoleService));
  router.use('/actions', createActionsRouter(options.consoleService));

  router.use((_req, res) => sendNotFound(res));
  router.use(handleAdminError);
  return { router, close: auth.close };
}
