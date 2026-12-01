/**
 * 稼働中のビルドを識別する情報。
 * バージョンは npm 経由の起動時に設定される npm_package_version、
 * コミットは Coolify がビルド時に渡す SOURCE_COMMIT から取得する。
 */
export function getBuildInfo(): { version: string; commit: string } {
  const version = process.env.npm_package_version?.trim() || 'unknown';
  const commit = process.env.SOURCE_COMMIT?.trim().slice(0, 7) || 'unknown';
  return { version, commit };
}
