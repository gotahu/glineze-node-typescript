const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');

Object.assign(globalThis.process.env, {
  NODE_ENV: 'test',
  PORT: '0',
  ADMIN_ENABLED: 'false',
  NOTION_AUTOMATION_ENABLED: 'false',
});

const { AdminLoginTokenService } = require('../dist/services/admin/adminLoginTokenService.js');
const { trustAdjacentProxy } = require('../dist/services/webapi/clientAddress.js');
const { WebServerService } = require('../dist/services/webapi/webServerService.js');

const LIMIT = 20;
const CLOUDFLARE_A = '104.16.0.10';
const CLOUDFLARE_B = '172.64.0.20';
const SECRET = 'test-only-rate-limit-secret-with-enough-length';

async function startServer(t) {
  const tokenService = new AdminLoginTokenService(SECRET, 60 * 60 * 1_000);
  const webServer = new WebServerService(
    { notion: {}, discord: { client: { isReady: () => true }, stats: {} } },
    {
      admin: {
        tokenService,
        consoleService: {},
        sessionSecret: SECRET,
        sessionTtlMs: 60 * 60 * 1_000,
      },
    }
  );
  t.after(async () => webServer.stop());
  if (!webServer.server.listening) await once(webServer.server, 'listening');
  const url = `http://127.0.0.1:${webServer.server.address().port}/admin/login`;
  const login = async (headers, token = 'invalid') => {
    const response = await globalThis.fetch(`${url}?token=${encodeURIComponent(token)}`, {
      headers,
      redirect: 'manual',
    });
    await response.arrayBuffer();
    return response;
  };
  return { login, tokenService };
}

// headersFor(i) で送る内容を毎回変えても、上限の次の1回が止まることを確かめる。
async function assertLimited(login, headersFor) {
  for (let i = 0; i < LIMIT; i += 1) assert.equal((await login(headersFor(i))).status, 401);
  assert.equal((await login(headersFor(LIMIT))).status, 429);
}

test('counts visitors separately when the proxy reports only the Cloudflare address', async (t) => {
  const { login } = await startServer(t);
  await assertLimited(login, (i) => ({
    'x-forwarded-for': i % 2 ? CLOUDFLARE_A : CLOUDFLARE_B,
    'cf-connecting-ip': '203.0.113.1',
  }));
  const other = await login({
    'x-forwarded-for': CLOUDFLARE_A,
    'cf-connecting-ip': '203.0.113.2',
  });
  assert.equal(other.status, 401);
});

test('ignores forged X-Forwarded-For entries when the proxy keeps the incoming chain', async (t) => {
  const { login } = await startServer(t);
  await assertLimited(login, (i) => ({
    'x-forwarded-for': `198.51.100.${i + 1}, 203.0.113.1, ${CLOUDFLARE_A}`,
    'cf-connecting-ip': '203.0.113.1',
  }));
  const other = await login({
    'x-forwarded-for': `203.0.113.1, 203.0.113.2, ${CLOUDFLARE_A}`,
    'cf-connecting-ip': '203.0.113.2',
  });
  assert.equal(other.status, 401);
});

test('ignores forged headers from a client that bypasses Cloudflare', async (t) => {
  const { login } = await startServer(t);
  await assertLimited(login, (i) => ({
    'x-forwarded-for': `${CLOUDFLARE_A}, 203.0.113.1`,
    'cf-connecting-ip': `198.51.100.${i + 1}`,
  }));
  assert.equal((await login({ 'x-forwarded-for': '203.0.113.2' })).status, 401);
});

test('does not trust client headers when the reported address is internal', async (t) => {
  const { login } = await startServer(t);
  await assertLimited(login, (i) => ({
    'x-forwarded-for': `198.51.100.${i + 1}, 10.0.1.1`,
    'cf-connecting-ip': `198.51.100.${i + 1}`,
  }));
});

test('groups IPv6 visitors by network so that address rotation does not reset the limit', async (t) => {
  const { login } = await startServer(t);
  await assertLimited(login, (i) => ({
    'x-forwarded-for': CLOUDFLARE_A,
    'cf-connecting-ip': `2001:db8:1:1::${i + 1}`,
  }));
  const other = await login({
    'x-forwarded-for': CLOUDFLARE_A,
    'cf-connecting-ip': '2001:db8:2:1::1',
  });
  assert.equal(other.status, 401);
});

test('trusts only an adjacent proxy on an internal network', () => {
  for (const address of ['127.0.0.1', '10.0.1.2', '172.18.0.2', '::ffff:10.0.1.2', 'fd00::2']) {
    assert.equal(trustAdjacentProxy(address, 0), true, address);
    assert.equal(trustAdjacentProxy(address, 1), false, address);
  }
  for (const address of ['203.0.113.1', CLOUDFLARE_A, '172.32.0.1', '2001:db8::1', 'invalid']) {
    assert.equal(trustAdjacentProxy(address, 0), false, address);
  }
});

test('issues the secure session cookie only for requests forwarded over https', async (t) => {
  const { login, tokenService } = await startServer(t);
  const { token } = await tokenService.issue();
  const chain = { 'x-forwarded-for': CLOUDFLARE_A, 'cf-connecting-ip': '203.0.113.1' };

  const https = await login({ ...chain, 'x-forwarded-proto': 'https' }, token);
  assert.equal(https.status, 303);
  assert.equal(https.headers.get('location'), '/admin');
  assert.match(
    https.headers.get('set-cookie'),
    /^__Host-glineze-admin=.*; Secure; SameSite=Strict/
  );

  const http = await login({ ...chain, 'x-forwarded-proto': 'http' }, token);
  assert.equal(http.headers.get('set-cookie'), null);
});
