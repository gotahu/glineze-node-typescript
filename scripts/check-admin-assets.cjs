// 起動中のプレビュー（npm run preview）から管理画面とステータスページを取得し、
// HTML と CSS が参照するアセット（フォントを含む）がすべて 200 で返るかを確かめる。
// 依存パッケージの更新でファイル名が変わり、配信ルートが追いつかない事故を検出する。

const origin = globalThis.process.argv[2] || 'http://localhost:4310';
const pages = ['/', '/admin/settings'];

const seen = new Set();
const failures = [];

async function get(url) {
  const response = await globalThis.fetch(url, { redirect: 'follow' });
  return {
    status: response.status,
    type: response.headers.get('content-type') || '',
    body: await response.text(),
  };
}

function collect(text, base, pattern) {
  const urls = [];
  for (const match of text.matchAll(pattern)) {
    const raw = match[1].trim().replace(/^['"]|['"]$/g, '');
    if (
      !raw ||
      raw.startsWith('data:') ||
      raw.startsWith('#') ||
      /^https?:\/\/(?!localhost)/.test(raw)
    ) {
      continue;
    }
    urls.push(new globalThis.URL(raw, base).href);
  }
  return urls;
}

async function check(url, from) {
  const key = url.split('?')[0];
  if (seen.has(key)) return;
  seen.add(key);
  const result = await get(url);
  if (result.status !== 200) {
    failures.push(`${result.status} ${url}（参照元: ${from}）`);
    return;
  }
  if (result.type.includes('text/css')) {
    for (const next of collect(result.body, url, /url\(([^)]+)\)/g)) await check(next, url);
  }
}

async function main() {
  for (const page of pages) {
    const url = new globalThis.URL(page, origin).href;
    const result = await get(url);
    if (result.status !== 200) {
      failures.push(`${result.status} ${url}`);
      continue;
    }
    const assets = collect(result.body, url, /<(?:link|script|img)\b[^>]*?(?:href|src)="([^"]+)"/g);
    for (const asset of assets) await check(asset, url);
  }

  globalThis.console.log(`確認したアセット: ${seen.size} 件`);
  if (failures.length > 0) {
    globalThis.console.error(`取得に失敗したアセット: ${failures.length} 件`);
    for (const failure of failures) globalThis.console.error(`  ${failure}`);
    globalThis.process.exit(1);
  }
  globalThis.console.log('すべて 200 で取得できました。');
}

main().catch((error) => {
  globalThis.console.error(
    `プレビューに接続できません（${origin}）。npm run preview で起動してください。`
  );
  globalThis.console.error(error);
  globalThis.process.exit(1);
});
