import { NextFunction, Request, Response } from 'express';
import {
  ConfigEffectError,
  ConfigPartialUpdateError,
  ConfigValidationError,
} from '../../../config';
import { logger } from '../../../utils/logger';
import { AdminOperationError, AdminTemplateSaveError } from '../adminConsoleService';
import { renderPage } from '../adminViews';
import { generateToken } from './auth';

export function sendNotFound(res: Response, message = '指定されたページはありません。'): void {
  res
    .status(404)
    .type('html')
    .send(renderPage({ title: '見つかりません', content: `<p>${message}</p>` }));
}

/** 個別に扱わなかったエラーを、画面として返す。 */
export function handleAdminError(
  error: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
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
}

/** 画面に表示してよい説明。想定していないエラーの詳細は含めない。 */
export function safeAdminError(error: unknown): string {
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
