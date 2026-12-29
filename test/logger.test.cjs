const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const test = require('node:test');
const { redactSecrets } = require('../dist/utils/logMetadata.js');

function checkLogRouting(channelId) {
  const loggerModule = path.resolve('dist/utils/logger.js');
  const script = `
    const assert = require('node:assert/strict');
    const { logger } = require(${JSON.stringify(loggerModule)});
    const messages = [];
    logger.on('discordLog', message => messages.push(message));
    Promise.all([
      logger.debug('debug message'),
      logger.info('info message', { debug: true }),
      logger.error('error message'),
    ]).then(() => {
      assert.equal(logger.getLoggerChannelId(), ${JSON.stringify(channelId || '')});
      assert.deepEqual(messages.map(message => message.message),
        ${JSON.stringify(channelId ? ['debug message', 'info message', 'error message'] : [])});
    }).catch(error => { console.error(error); process.exitCode = 1; });
  `;
  return spawnSync(globalThis.process.execPath, ['-e', script], {
    cwd: '/tmp',
    env: {
      PATH: globalThis.process.env.PATH,
      NODE_ENV: 'test',
      DISCORD_BOT_TOKEN: 'test-only-token',
      NOTION_TOKEN: 'test-only-notion-token',
      NOTION_CONFIGURATION_DATABASEID: 'test-database-id',
      ...(channelId ? { DISCORD_LOG_CHANNEL_ID: channelId } : {}),
    },
    encoding: 'utf8',
  });
}

test('keeps console logging active without forwarding when no Discord destination is set', () => {
  const result = checkLogRouting();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /debug message/);
  assert.match(result.stdout, /info message/);
  assert.match(result.stderr, /error message/);
});

test('forwards debug, opted-in info and error messages to the configured Discord destination', () => {
  const result = checkLogRouting('123456789012345678');
  assert.equal(result.status, 0, result.stderr);
});

function runLogger(body, env = {}) {
  const loggerModule = path.resolve('dist/utils/logger.js');
  const result = spawnSync(
    globalThis.process.execPath,
    ['-e', `const { logger } = require(${JSON.stringify(loggerModule)});\n${body}`],
    {
      cwd: '/tmp',
      env: {
        PATH: globalThis.process.env.PATH,
        NODE_ENV: 'test',
        DISCORD_BOT_TOKEN: 'discord-token-value',
        NOTION_TOKEN: 'notion-token-value',
        NOTION_CONFIGURATION_DATABASEID: 'test-database-id',
        ...env,
      },
      encoding: 'utf8',
    }
  );
  assert.equal(result.status, 0, result.stderr);
  return result;
}

test('prints the stack and the cause chain of errors passed as metadata', () => {
  const { stderr } = runLogger(`
    const root = Object.assign(new TypeError('root failure'), { code: 'ECONNRESET', status: 503 });
    logger.error('failed', { error: new Error('outer failure', { cause: root }) });
  `);

  assert.match(stderr, /\] failed\n {2}error: Error: outer failure\n\s+at /);
  assert.match(stderr, /cause: TypeError: root failure\n\s+at /);
  assert.match(stderr, /\[code=ECONNRESET, status=503\]/);
});

test('never prints credentials carried by errors or metadata', () => {
  const { stdout, stderr } = runLogger(`
    class Response { constructor() { this.body = 'leak-instance'; } }
    const error = Object.assign(new Error(
      'GET https://discord.com/api/webhooks/123/leak-webhook?a=leak-query failed with Bearer leak-bearer-value and notion-token-value'
    ), {
      config: { headers: { 'x-api-key': 'leak-config' } },
      requestBody: 'leak-body',
    });
    error.cause = { headers: { Authorization: 'leak-cause' }, detail: 'visible detail' };
    logger.error('discord-token-value rejected', { error, response: new Response(), token: 'leak-key' });
    logger.info('nested', {
      request: { cookie: 'leak-cookie', 'x-notion-signature': 'leak-signature', path: '/visible' },
    });
  `);
  const output = stdout + stderr;

  assert.doesNotMatch(output, /leak-|discord-token-value|notion-token-value/);
  assert.match(output, /visible detail/);
  assert.match(output, /"path":"\/visible"/);
  assert.match(output, /response: "?\[Response\]/);
});

test('survives circular metadata and keeps Discord routing flags out of the output', () => {
  const { stdout, stderr } = runLogger(`
    const loop = { name: 'loop' };
    loop.self = loop;
    const error = new Error('self');
    error.cause = error;
    logger.error('circular', { loop, error, big: 1n });
    logger.info('flag only', { debug: true });
  `);

  assert.match(stderr, /\[Circular\]/);
  assert.match(stdout, /flag only\n$/);
});

test('forwards only the redacted message to Discord', () => {
  const { stdout } = runLogger(
    `
    logger.on('discordLog', ({ message }) => console.log('FORWARDED ' + JSON.stringify(message)));
    logger.error('failed with notion-token-value', { error: new Error('detail') });
  `,
    { DISCORD_LOG_CHANNEL_ID: '123456789012345678' }
  );

  assert.equal(stdout, 'FORWARDED "failed with [REDACTED]"\n');
});

test('redacts authentication values without damaging ordinary sentences', () => {
  for (const sentence of [
    'Bot permission denied',
    'Bot connected-to-gateway',
    'Discord Bot initialized successfully',
    'Basic authentication required',
    'invalid Bearer authentication',
  ]) {
    assert.equal(redactSecrets(sentence), sentence);
  }

  const botToken = ['MTIzNDU2Nzg5MDEyMzQ1Njc4', 'GabcDE', 'x'.repeat(38)].join('.');
  for (const [text, secret] of [
    [`Bot ${botToken}`, botToken],
    [`token was ${botToken}`, botToken],
    ['Bearer ntn_abcdefgh', 'ntn_abcdefgh'],
    ['Basic dXNlcjpwYXNz', 'dXNlcjpwYXNz'],
    ['"authorization": "Bearer onlyletters"', 'onlyletters'],
    ['https://discord.com/api/webhooks/123/webhook-token', 'webhook-token'],
  ]) {
    const redacted = redactSecrets(text);
    assert.equal(redacted.includes(secret), false, text);
    assert.match(redacted, /\[REDACTED\]/);
  }
});
