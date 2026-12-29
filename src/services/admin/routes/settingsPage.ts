import { Request, Response } from 'express';
import { ConfigCategory } from '../../../config';
import { AdminConsoleService, PracticeTemplateSubmission } from '../adminConsoleService';
import {
  renderAllSettings,
  renderPage,
  renderPracticeTemplate,
  renderSettingsForm,
  renderSystemSettings,
} from '../adminViews';
import { generateToken } from './auth';

type SettingsPageState = {
  category?: ConfigCategory;
  fieldErrors?: Readonly<Record<string, string>>;
  submittedInput?: Readonly<Record<string, string>>;
  submittedPracticeTemplate?: PracticeTemplateSubmission;
  channelChecks?: Readonly<Record<string, { ok: boolean; message: string }>>;
};

export function renderSettingsPage(
  req: Request,
  res: Response,
  consoleService: AdminConsoleService,
  status = 200,
  error?: string,
  state?: SettingsPageState
): void {
  const csrfToken = generateToken(req);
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
      errors
    ),
    countdown: renderSettingsForm('countdown', countdownFields, errors, channelChecks),
    notifications: renderSettingsForm('notifications', otherNotifications, errors, channelChecks),
    advanced: renderSettingsForm('advanced', fieldsFor('advanced'), errors, channelChecks),
    sesame: renderSettingsForm('sesame', sesameFields, errors),
    system: renderSystemSettings(consoleService.getSystemStatus()),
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

/** 送信された設定値。同じ名前が複数あれば、最後の値を使う（チェックボックスの hidden 入力のため）。 */
export function readSubmittedSettings(body: unknown): Record<string, string> {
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

export function getNotice(value: unknown): string | undefined {
  const notices: Record<string, string> = {
    saved: '設定を保存しました。',
    'config-reloaded': '設定を Notion から再読込しました。',
    'template-reloaded': 'テンプレートを再読込しました。',
    'link-rotated': 'ログインリンクを更新しました。',
  };
  return typeof value === 'string' ? notices[value] : undefined;
}
