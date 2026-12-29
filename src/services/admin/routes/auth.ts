import express, { Request, Router } from 'express';
import { csrfSync } from 'csrf-sync';
import { MemoryStore as LoginAttemptStore, rateLimit } from 'express-rate-limit';
import session from 'express-session';
import createMemoryStore from 'memorystore';
import { logger } from '../../../utils/logger';
import { createLoginRateLimitKey } from '../../webapi/clientAddress';
import { AdminLoginTokenService } from '../adminLoginTokenService';
import { renderUnauthorized } from '../adminViews';

export type AdminAuthOptions = {
  tokenService: AdminLoginTokenService;
  sessionSecret: string;
  sessionTtlMs: number;
  secureCookies?: boolean;
  developmentAccess?: boolean;
  trustedProxySourceIp?: string;
};

const csrf = csrfSync({
  getTokenFromRequest: (request) =>
    typeof request.body?._csrf === 'string' ? request.body._csrf : undefined,
  errorConfig: {
    statusCode: 403,
    message: 'CSRF token validation failed',
    code: 'EBADCSRFTOKEN',
  },
});

/** 画面のフォームに埋め込む CSRF トークン。 */
export const generateToken = csrf.generateToken;

/** セッションの開始からログイン、CSRF の検査まで。これより後ろのルートは、認証済みの操作だけを受ける。 */
export function createAuthRouter(options: AdminAuthOptions): {
  router: Router;
  /** 期限切れのセッションとログイン回数を片付けるタイマーを止める。 */
  close(): void;
} {
  const router = Router();
  const MemoryStore = createMemoryStore(session);
  const store = new MemoryStore({ checkPeriod: 60 * 60 * 1_000 });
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

  const loginAttempts = new LoginAttemptStore();
  const loginLimiter = rateLimit({
    store: loginAttempts,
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
  router.use(csrf.csrfSynchronisedProtection);
  router.post('/logout', (req, res, next) => {
    csrf.revokeToken(req);
    req.session.destroy((error) => {
      if (error) return next(error);
      res.set('Clear-Site-Data', '"cache", "cookies", "storage"');
      res.redirect(303, '/admin');
    });
  });

  return {
    router,
    close: () => {
      store.stopInterval();
      loginAttempts.shutdown();
    },
  };
}

function isLoopbackAddress(address: string | undefined): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function regenerateSession(req: Request): Promise<void> {
  return new Promise((resolve, reject) => {
    req.session.regenerate((error) => (error ? reject(error) : resolve()));
  });
}
