const REDACTED = '[REDACTED]';
const MAX_DEPTH = 5;
const MAX_ITEMS = 50;
const MAX_TEXT_LENGTH = 4_000;
const MIN_SECRET_LENGTH = 8;

const SENSITIVE_KEY =
  /(authorization|cookie|token|api[_-]?key|secret|password|credential|private[_-]?key|public[_-]?key|signature|webhook)/i;

const SENSITIVE_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/(authorization["']?\s*[:=]\s*["']?(?:Bearer|Basic|Bot)\s+)[^\s"',}]+/gi, `$1${REDACTED}`],
  // "Bearer authentication" のような普通の文を残すため、数字・記号・大小文字の混在を条件にする。
  [
    /\b([Bb]earer|BEARER|[Bb]asic|BASIC)\s+(?=[\w.~+/=-]*(?:[\d._~+/=-]|[a-z][A-Z]))[\w.~+/=-]{8,}/g,
    `$1 ${REDACTED}`,
  ],
  // Discord の Bot トークン（ID.時刻.署名）。
  [/\b[\w-]{23,30}\.[\w-]{6,7}\.[\w-]{27,}/g, REDACTED],
  [/(\/api\/(?:v\d+\/)?webhooks\/\d+\/)[\w-]+/gi, `$1${REDACTED}`],
  [/([?&](?:token|key|api_?key|secret|signature|sig|a)=)[^&\s"']+/gi, `$1${REDACTED}`],
];

/** 既知の秘密値と、認証情報に見える文字列を伏せる。 */
export function redactSecrets(text: string, secrets: readonly (string | undefined)[] = []): string {
  let result = text;
  for (const secret of secrets) {
    if (secret && secret.length >= MIN_SECRET_LENGTH) {
      result = result.replaceAll(secret, REDACTED);
    }
  }
  for (const [pattern, replacement] of SENSITIVE_PATTERNS) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

/**
 * ログの metadata を標準出力用の文字列にする。
 *
 * 外部ライブラリの例外は、リクエストのヘッダーや本文を独自のプロパティに持つことがある。
 * そのため Error は決まった項目だけを出し、クラスのインスタンスは中身を展開しない。
 */
export function formatLogMetadata(metadata?: Record<string, unknown>): string {
  if (!metadata) return '';
  return (
    Object.entries(metadata)
      // debug は Discord へ転送するかどうかの指定で、記録する情報ではない。
      .filter(([key, value]) => key !== 'debug' && value !== undefined)
      .map(([key, value]) => `\n  ${key}: ${formatValue(key, value)}`)
      .join('')
  );
}

function formatValue(key: string, value: unknown): string {
  if (SENSITIVE_KEY.test(key)) return REDACTED;
  if (value instanceof Error) return formatError(value, 0, new Set());
  const plain = toPlain(value, 0, new Set());
  return truncate(typeof plain === 'string' ? plain : (JSON.stringify(plain) ?? String(plain)));
}

function formatError(error: Error, depth: number, seen: Set<unknown>): string {
  if (seen.has(error)) return '[Circular]';
  seen.add(error);

  const summary = `${error.name}: ${error.message}`;
  // message を後から書き換えた例外では、stack に最新の message が含まれない。
  const stack = error.stack?.includes(error.message) ? error.stack : undefined;
  const details = (['code', 'status'] as const).flatMap((key) => {
    const value = (error as unknown as Record<string, unknown>)[key];
    return typeof value === 'string' || typeof value === 'number' ? [`${key}=${value}`] : [];
  });
  let text = truncate(stack ?? [summary, error.stack].filter(Boolean).join('\n'));
  if (details.length > 0) text += `\n    [${details.join(', ')}]`;
  if (depth >= MAX_DEPTH) return text;

  const nested = (value: unknown): string =>
    value instanceof Error
      ? formatError(value, depth + 1, seen)
      : truncate(JSON.stringify(toPlain(value, depth + 1, seen)) ?? String(value));
  if (error.cause !== undefined) text += `\n  cause: ${nested(error.cause)}`;
  if (error instanceof AggregateError) {
    for (const item of error.errors.slice(0, MAX_ITEMS)) text += `\n  errors: ${nested(item)}`;
  }
  return text;
}

function toPlain(value: unknown, depth: number, seen: Set<unknown>): unknown {
  if (typeof value === 'bigint' || typeof value === 'symbol') return String(value);
  if (typeof value === 'function') return '[Function]';
  if (typeof value !== 'object' || value === null) return value;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? 'Invalid Date' : value;
  if (value instanceof Error) return formatError(value, depth, seen);
  if (seen.has(value)) return '[Circular]';
  if (depth >= MAX_DEPTH) return '[Truncated]';

  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.slice(0, MAX_ITEMS).map((item) => toPlain(item, depth + 1, seen));
    }
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== null && prototype !== Object.prototype) {
      return `[${value.constructor?.name ?? 'Object'}]`;
    }
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, MAX_ITEMS)
        .map(([key, item]) => [
          key,
          SENSITIVE_KEY.test(key) ? REDACTED : toPlain(item, depth + 1, seen),
        ])
    );
  } finally {
    seen.delete(value);
  }
}

function truncate(text: string): string {
  return text.length > MAX_TEXT_LENGTH ? `${text.slice(0, MAX_TEXT_LENGTH)}…（省略）` : text;
}
