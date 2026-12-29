const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');

const envModule = path.resolve(globalThis.process.cwd(), 'dist/env.js');

function evaluateEnv(
  overrides,
  { cwd = '/tmp', nodeOptions = [], code = `require(${JSON.stringify(envModule)})` } = {}
) {
  const childEnv = {
    PATH: globalThis.process.env.PATH,
    NODE_ENV: 'test',
    DISCORD_BOT_TOKEN: 'test-only-token',
    NOTION_TOKEN: 'test-only-notion-token',
    NOTION_CONFIGURATION_DATABASEID: 'test-database-id',
    SESAME_ENABLED: 'false',
    NOTION_AUTOMATION_ENABLED: 'false',
    ADMIN_ENABLED: 'false',
    ...overrides,
  };
  return spawnSync(globalThis.process.execPath, [...nodeOptions, '-e', code], {
    cwd,
    env: childEnv,
    encoding: 'utf8',
  });
}

test('reads .env only through the Node option that the start scripts use', (t) => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'glineze-env-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(
    path.join(cwd, '.env'),
    'DISCORD_BOT_TOKEN=file-token\nNOTION_TOKEN="file-token # quoted"\nNOTION_CONFIGURATION_DATABASEID=file-database\n'
  );
  const overrides = { NOTION_TOKEN: undefined, NOTION_CONFIGURATION_DATABASEID: undefined };

  // テストやプレビューに、手元の .env の認証情報が入らない。
  const ignored = evaluateEnv(overrides, { cwd });
  assert.equal(ignored.status, 1);
  assert.match(ignored.stderr, /NOTION_TOKEN/);

  const result = evaluateEnv(overrides, {
    cwd,
    nodeOptions: ['--env-file-if-exists=.env'],
    code: `const { env } = require(${JSON.stringify(envModule)}); console.log(JSON.stringify({ discordToken: env.DISCORD_BOT_TOKEN, notionToken: env.NOTION_TOKEN, databaseId: env.NOTION_CONFIGURATION_DATABASEID }));`,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    discordToken: 'test-only-token',
    notionToken: 'file-token # quoted',
    databaseId: 'file-database',
  });
  const { scripts } = require('../package.json');
  assert.match(scripts.start, /--env-file-if-exists=\.env /);
  assert.match(scripts['start:dev'], /--env-file=\.env /);
});

test('keeps the admin console disabled without requiring admin credentials', () => {
  const result = evaluateEnv({ ADMIN_ENABLED: 'false' });
  assert.equal(result.status, 0, result.stderr);
});

test('accepts an optional Discord log channel and rejects malformed channel IDs', () => {
  assert.equal(evaluateEnv({}).status, 0);
  const valid = evaluateEnv({ DISCORD_LOG_CHANNEL_ID: '123456789012345678' });
  assert.equal(valid.status, 0, valid.stderr);
  const invalid = evaluateEnv({ DISCORD_LOG_CHANNEL_ID: 'not-a-channel-id' });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /DISCORD_LOG_CHANNEL_ID/);
});

test('ignores a removed relay webhook variable left in the environment', () => {
  for (const value of ['', 'not-a-url', 'https://example.com/webhook']) {
    const result = evaluateEnv({ DISCORD_RELAY_WEBHOOK: value });
    assert.equal(result.status, 0, result.stderr);
  }
});

test('normalizes whitespace around the relay guild ID', () => {
  const result = evaluateEnv(
    { DISCORD_VOID_GUILD_ID: ' 123456789012345678\r' },
    {
      code: `const { env } = require(${JSON.stringify(envModule)}); console.log(JSON.stringify(env.DISCORD_VOID_GUILD_ID));`,
    }
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout), '123456789012345678');
});

test('requires complete HTTPS admin configuration only when enabled', () => {
  const missing = evaluateEnv({ ADMIN_ENABLED: 'true' });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /ADMIN_BASE_URL/);

  const insecure = evaluateEnv({
    ADMIN_ENABLED: 'true',
    ADMIN_BASE_URL: 'http://admin.example.com',
    ADMIN_AUTH_SECRET: 'test-only-admin-secret-with-more-than-thirty-two-bytes',
    ADMIN_NOTION_LOGIN_BLOCK_ID: 'test-login-block',
  });
  assert.equal(insecure.status, 1);
  assert.match(insecure.stderr, /HTTPS/);

  const valid = evaluateEnv({
    ADMIN_ENABLED: 'true',
    ADMIN_BASE_URL: 'https://admin.example.com',
    ADMIN_AUTH_SECRET: 'test-only-admin-secret-with-more-than-thirty-two-bytes',
    ADMIN_NOTION_LOGIN_BLOCK_ID: 'test-login-block',
  });
  assert.equal(valid.status, 0, valid.stderr);
});

test('starts without a trusted proxy source and never stops on an invalid one', () => {
  for (const [value, expected] of [
    [undefined, undefined],
    ['invalid', 'invalid'],
    [' 192.0.2.10 ', '192.0.2.10'],
  ]) {
    const result = evaluateEnv(
      { TRUSTED_PROXY_SOURCE_IP: value },
      {
        code: `const { env } = require(${JSON.stringify(envModule)}); console.log(JSON.stringify({ value: env.TRUSTED_PROXY_SOURCE_IP }));`,
      }
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).value, expected);
  }
});

test('the container always starts in production mode', (t) => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'glineze-env-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(path.join(cwd, '.env'), 'NODE_ENV=development\n');
  const command = JSON.parse(readFileSync('Dockerfile', 'utf8').match(/^CMD (.+)$/m)[1]);
  assert.equal(command.pop(), 'dist/app.js');

  const [file, ...args] = [...command, '-p', 'process.env.NODE_ENV'];
  const result = spawnSync(file, args, {
    cwd,
    env: { PATH: globalThis.process.env.PATH, NODE_ENV: 'development' },
    encoding: 'utf8',
  });
  assert.equal(result.stdout.trim(), 'production', result.stderr);
});
