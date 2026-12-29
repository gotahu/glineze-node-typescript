import { Request, RequestHandler, Response, Router } from 'express';
import { ConfigEffectError, ConfigKey, ConfigValidationError, isConfigKey } from '../../../config';
import { logger } from '../../../utils/logger';
import { AdminConsoleService, AdminOperationError } from '../adminConsoleService';
import { safeAdminError } from './errors';
import { readSubmittedSettings, renderSettingsPage } from './settingsPage';

type Verification = {
  message: string;
  /** 入力欄に戻す値。URL から取り出した ID など、入力と異なるときに指定する。 */
  value?: string;
};

/** /admin/actions 以下の、確認・再読込・ログインリンクの更新。 */
export function createActionsRouter(consoleService: AdminConsoleService): Router {
  const router = Router();
  router.post(
    '/verify-channel',
    createVerifyHandler(consoleService, async (key, input) => {
      const { serverName, name } = await consoleService.verifyDiscordChannel(key, input);
      return { message: `${serverName}・${name}` };
    })
  );
  router.post(
    '/verify-notion-database',
    createVerifyHandler(consoleService, async (key, input) => {
      const { id, name } = await consoleService.verifyNotionDatabase(key, input);
      return { message: name, value: id };
    })
  );

  router.post('/reload-config', async (req, res, next) => {
    try {
      await consoleService.reloadConfig();
      logger.info('管理画面から設定を再読込しました（actor: notion-admin-session）。');
      res.redirect(303, '/admin/settings?result=config-reloaded#system');
    } catch (error) {
      if (error instanceof ConfigEffectError) {
        renderSettingsPage(req, res, consoleService, 503, safeAdminError(error));
        return;
      }
      next(error);
    }
  });
  router.post('/reload-template', async (req, res, next) => {
    try {
      await consoleService.reloadPracticeTemplate();
      res.redirect(303, '/admin/settings?result=template-reloaded#practice');
    } catch (error) {
      if (error instanceof AdminOperationError) {
        renderSettingsPage(req, res, consoleService, 503, safeAdminError(error));
        return;
      }
      next(error);
    }
  });
  router.post('/rotate-login-link', async (_req, res, next) => {
    try {
      await consoleService.rotateLoginLink();
      res.redirect(303, '/admin/settings?result=link-rotated#system');
    } catch (error) {
      next(error);
    }
  });
  return router;
}

/** 1項目を確かめ、その項目の下に結果を出した設定画面を返す。画面の JavaScript は結果欄だけを使う。 */
function createVerifyHandler(
  consoleService: AdminConsoleService,
  verify: (key: ConfigKey, input: string) => Promise<Verification>
): RequestHandler {
  return async (req: Request, res: Response) => {
    const submittedInput = readSubmittedSettings(req.body);
    const key = submittedInput._verify ?? '';
    if (!isConfigKey(key)) {
      renderSettingsPage(req, res, consoleService, 400, '確認する設定を特定できませんでした。');
      return;
    }

    try {
      const { message, value } = await verify(key, submittedInput[key] ?? '');
      renderSettingsPage(req, res, consoleService, 200, undefined, {
        submittedInput: value === undefined ? submittedInput : { ...submittedInput, [key]: value },
        channelChecks: { [key]: { ok: true, message: `確認できました: ${message}` } },
      });
    } catch (error) {
      const message = safeAdminError(error);
      renderSettingsPage(req, res, consoleService, 400, message, {
        submittedInput,
        ...(error instanceof ConfigValidationError
          ? { fieldErrors: { [key]: error.message } }
          : { channelChecks: { [key]: { ok: false, message } } }),
      });
    }
  };
}
