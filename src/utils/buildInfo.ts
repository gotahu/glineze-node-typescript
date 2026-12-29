import { readFileSync } from 'node:fs';
import path from 'node:path';

/** src/utils と dist/utils のどちらから見ても、2つ上にある。 */
const PACKAGE_JSON_PATH = path.join(__dirname, '../../package.json');

let packageVersion: string | undefined;

/**
 * 稼働中のビルドを識別する情報。
 * バージョンは package.json、コミットは Coolify がビルド時に渡す SOURCE_COMMIT から取得する。
 * コンテナは npm を介さず起動するため、npm_package_version には頼らない。
 */
export function getBuildInfo(): { version: string; commit: string } {
  packageVersion ??= String(JSON.parse(readFileSync(PACKAGE_JSON_PATH, 'utf8')).version);
  const commit = process.env.SOURCE_COMMIT?.trim().slice(0, 7) || 'unknown';
  return { version: packageVersion, commit };
}
