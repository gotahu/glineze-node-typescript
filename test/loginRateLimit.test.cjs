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
const TUNNEL = '192.0.2.10';
const SECRET = 'test-only-rate-limit-secret-with-enough-length';

async function startServer(t, trustedProxySourceIp = TUNNEL) {
  const tokenService = new AdminLoginTokenService(SECRET, 60 * 60 * 1_000);
  const webServer = new WebServerService(
    { notion: {}, discord: { client: { isReady: () => true }, stats: {} } },
    {
      admin: {
        tokenService,
        consoleService: {},
        sessionSecret: SECRET,
        sessionTtlMs: 60 * 60 * 1_000,
        trustedProxySourceIp,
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

test('counts visitors separately when the proxy records the trusted source', async (t) => {
  const { login } = await startServer(t);
  await assertLimited(login, () => ({
    'x-forwarded-for': TUNNEL,
    'cf-connecting-ip': '203.0.113.1',
  }));
  const other = await login({ 'x-forwarded-for': TUNNEL, 'cf-connecting-ip': '203.0.113.2' });
  assert.equal(other.status, 401);
});

test('ignores forged X-Forwarded-For entries to the left of the recorded source', async (t) => {
  const { login } = await startServer(t);
  await assertLimited(login, (i) => ({
    'x-forwarded-for': `198.51.100.${i + 1}, ${TUNNEL}`,
    'cf-connecting-ip': '203.0.113.1',
  }));
});

test('ignores forged headers from a client that bypasses the tunnel', async (t) => {
  const { login } = await startServer(t);
  await assertLimited(login, (i) => ({
    'x-forwarded-for': `${TUNNEL}, 203.0.113.${i + 1}`,
    'cf-connecting-ip': `198.51.100.${i + 1}`,
  }));
});

test('shares one limit when the visitor address is missing or invalid', async (t) => {
  const { login } = await startServer(t);
  await assertLimited(login, (i) => ({
    'x-forwarded-for': TUNNEL,
    ...(i % 2 ? { 'cf-connecting-ip': `203.0.113.${i + 1}, 203.0.113.1` } : {}),
  }));
});

for (const [label, value] of [
  ['unset', ''],
  ['not an address', 'invalid'],
  ['a range', '0.0.0.0/0'],
  ['a list', `${TUNNEL},192.0.2.11`],
  ['a different address', '192.0.2.99'],
]) {
  test(`shares one limit when the trusted source is ${label}`, async (t) => {
    const { login } = await startServer(t, value);
    await assertLimited(login, (i) => ({
      'x-forwarded-for': TUNNEL,
      'cf-connecting-ip': `203.0.113.${i + 1}`,
    }));
  });
}

test('groups IPv6 visitors by network and accepts an IPv6 trusted source', async (t) => {
  const { login } = await startServer(t, '2001:db8:ffff::1');
  const source = '2001:0db8:ffff:0:0:0:0:1';
  await assertLimited(login, (i) => ({
    'x-forwarded-for': source,
    'cf-connecting-ip': `2001:db8:1:1::${i + 1}`,
  }));
  const other = await login({
    'x-forwarded-for': source,
    'cf-connecting-ip': '2001:db8:2:1::1',
  });
  assert.equal(other.status, 401);
});

test('trusts only an adjacent proxy on an internal network', () => {
  for (const address of ['127.0.0.1', '10.0.1.2', '172.18.0.2', '::ffff:10.0.1.2', 'fd00::2']) {
    assert.equal(trustAdjacentProxy(address, 0), true, address);
    assert.equal(trustAdjacentProxy(address, 1), false, address);
  }
  for (const address of ['203.0.113.1', TUNNEL, '172.32.0.1', '2001:db8::1', 'invalid']) {
    assert.equal(trustAdjacentProxy(address, 0), false, address);
  }
});

test('issues the secure session cookie only for requests forwarded over https', async (t) => {
  const { login, tokenService } = await startServer(t);
  const { token } = await tokenService.issue();
  const chain = { 'x-forwarded-for': TUNNEL, 'cf-connecting-ip': '203.0.113.1' };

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
