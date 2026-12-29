import { Router } from 'express';
import { CONFIG_DEFINITIONS, ConfigCategory, ConfigValidationError } from '../../../config';
import { logger } from '../../../utils/logger';
import { AdminConsoleService, AdminOperationError } from '../adminConsoleService';
import { safeAdminError, sendNotFound } from './errors';
import { readSubmittedSettings, renderSettingsPage } from './settingsPage';

const PRACTICE_TEMPLATE_BODY_FIELD = 'practice_template_body';
const PRACTICE_TEMPLATE_PAGE_ID_FIELD = 'practice_template_page_id';

/** /admin/settings の表示と保存。 */
export function createSettingsRouter(consoleService: AdminConsoleService): Router {
  const router = Router();
  router.get('/', (req, res) => {
    renderSettingsPage(req, res, consoleService);
  });

  router.post('/', async (req, res) => {
    const input = readSubmittedSettings(req.body);
    const body = input[PRACTICE_TEMPLATE_BODY_FIELD];
    const pageId = input[PRACTICE_TEMPLATE_PAGE_ID_FIELD];
    delete input[PRACTICE_TEMPLATE_BODY_FIELD];
    delete input[PRACTICE_TEMPLATE_PAGE_ID_FIELD];
    const practiceTemplate = typeof body === 'string' ? { body, pageId } : undefined;
    try {
      const updatedKeys = await consoleService.updateAllSettings(input, practiceTemplate);
      logger.info(
        `管理画面から設定を保存しました: ${updatedKeys.join(', ') || '設定の変更なし'}（actor: notion-admin-session）`
      );
      res.redirect(303, '/admin/settings?result=saved');
    } catch (error) {
      const status = settingsErrorStatus(error);
      renderSettingsPage(req, res, consoleService, status, safeAdminError(error), {
        fieldErrors: error instanceof ConfigValidationError ? { [error.key]: error.message } : {},
        submittedInput: input,
        submittedPracticeTemplate: practiceTemplate,
      });
    }
  });

  router.get('/:category', (req, res) => {
    if (req.params.category === 'system') {
      res.redirect(302, '/admin/settings#system');
      return;
    }
    const category = parseCategory(req.params.category);
    if (!category) {
      sendNotFound(res, '指定された設定画面はありません。');
      return;
    }
    res.redirect(
      302,
      `/admin/settings#${category === 'practice-template' ? 'practice' : category}`
    );
  });

  router.post('/:category', async (req, res) => {
    const category = parseCategory(req.params.category);
    if (!category) {
      sendNotFound(res, '指定された設定画面はありません。');
      return;
    }
    const input = readSubmittedSettings(req.body);
    try {
      const updatedKeys = await consoleService.updateSettings(category, input);
      logger.info(
        `管理画面から設定を保存しました: ${updatedKeys.join(', ') || '設定の変更なし'}（actor: notion-admin-session）`
      );
      res.redirect(303, `/admin/settings?result=saved#${category}`);
    } catch (error) {
      const status = settingsErrorStatus(error);
      renderSettingsPage(req, res, consoleService, status, safeAdminError(error), {
        category,
        fieldErrors: error instanceof ConfigValidationError ? { [error.key]: error.message } : {},
        submittedInput: input,
      });
    }
  });
  return router;
}

function parseCategory(value: string): ConfigCategory | undefined {
  return Object.values(CONFIG_DEFINITIONS).find(({ category }) => category === value)?.category;
}

/** 設定を保存できなかったときの応答コード。入力の誤りでなければ、原因をログに残す。 */
function settingsErrorStatus(error: unknown): number {
  if (error instanceof ConfigValidationError || error instanceof AdminOperationError) return 400;
  logger.error('管理画面からの設定の保存に失敗しました', { error });
  return 503;
}
