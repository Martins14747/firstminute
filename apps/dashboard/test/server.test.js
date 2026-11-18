import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDashboardServer } from '../src/server.js';
import { createUserWebServer } from '../../user-web/src/server.js';

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

async function close(server) {
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

test('agency API endpoints deny unauthenticated dashboard access', async () => {
  const server = createDashboardServer({
    env: { ALERT_API_URL: 'http://127.0.0.1:9', DASHBOARD_SERVICE_KEY: 'test-key' },
  });
  const origin = await listen(server);
  try {
    const response = await fetch(`${origin}/api/alerts`);
    assert.equal(response.status, 401);
    assert.equal((await response.json()).error, 'unauthenticated');
    assert.equal(response.headers.get('content-security-policy').includes("frame-ancestors 'none'"), true);
    const stylesheet = await fetch(`${origin}/style.css`);
    assert.equal(stylesheet.status, 200);
    assert.match(await stylesheet.text(), /\.alert-card/);
  } finally {
    await close(server);
  }
});

test('dashboard creates its own signed HttpOnly cookie session after API authentication', async () => {
  const principal = { userId: 'dispatcher-1', agencyId: 'demo-police', role: 'dispatcher' };
  const server = createDashboardServer({
    env: {
      NODE_ENV: 'production',
      ALERT_API_URL: 'https://alert-api.example.test',
      DASHBOARD_SERVICE_KEY: 'service-key-012345678901234567890123456789',
      DASHBOARD_SESSION_SECRET: 'session-key-012345678901234567890123456789',
      DASHBOARD_PUBLIC_URL: 'https://agency.example.test',
      USER_WEB_PUBLIC_URL: 'https://sos.example.test',
      DASHBOARD_ALLOWED_ORIGINS: 'https://agency.example.test',
    },
    fetchImpl: async (url, options) => {
      assert.equal(new URL(url).pathname, '/internal/agency/login');
      assert.equal(options.headers['x-service-key'], 'service-key-012345678901234567890123456789');
      return new Response(JSON.stringify({
        principal,
        token: 'api-token-not-a-browser-cookie',
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  const origin = await listen(server);
  try {
    const response = await fetch(`${origin}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'dispatcher', password: 'pass', totp: '123456' }),
    });
    assert.equal(response.status, 200);
    const cookie = response.headers.get('set-cookie');
    assert.match(cookie, /^__Host-dashboard=/);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /Secure/);
    assert.equal(cookie.includes('api-token-not-a-browser-cookie'), false);
    const session = await fetch(`${origin}/api/session`, {
      headers: { cookie: cookie.split(';')[0] },
    });
    assert.deepEqual((await session.json()).principal, principal);
    const [cookieName, cookieValue] = cookie.split(';')[0].split('=');
    const changedFinal = cookieValue.endsWith('A') ? 'B' : 'A';
    const tampered = `${cookieName}=${cookieValue.slice(0, -1)}${changedFinal}`;
    const denied = await fetch(`${origin}/api/session`, { headers: { cookie: tampered } });
    assert.equal(denied.status, 401);
  } finally {
    await close(server);
  }
});

test('dashboard reads alerts only through alert-api using its agency token', async () => {
  const calls = [];
  const principal = { userId: 'dispatcher-2', agencyId: 'demo-police', role: 'dispatcher' };
  const server = createDashboardServer({
    env: {
      ALERT_API_URL: 'http://alert-api.test',
      DASHBOARD_SERVICE_KEY: 'dashboard-service-key',
    },
    fetchImpl: async (url, options) => {
      const parsed = new URL(url);
      calls.push({ host: parsed.host, pathname: parsed.pathname, authorization: options.headers.authorization });
      if (parsed.pathname === '/internal/agency/login') {
        return new Response(JSON.stringify({ principal, token: 'agency-api-token' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (parsed.pathname === '/v1/agency/alerts') {
        return new Response(JSON.stringify([{ id: 'alert-1', type: 'security' }]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`unexpected upstream request: ${parsed.pathname}`);
    },
  });
  const origin = await listen(server);
  try {
    const login = await fetch(`${origin}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'dispatcher', password: 'pass', totp: '123456' }),
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const response = await fetch(`${origin}/api/alerts`, { headers: { cookie } });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), [{ id: 'alert-1', type: 'security' }]);
    assert.deepEqual(calls, [
      { host: 'alert-api.test', pathname: '/internal/agency/login', authorization: undefined },
      { host: 'alert-api.test', pathname: '/v1/agency/alerts', authorization: 'Bearer agency-api-token' },
    ]);
  } finally {
    await close(server);
  }
});

test('dashboard session cookie is not recognized or issued by user-web', async () => {
  const dashboard = createDashboardServer({
    env: { ALERT_API_URL: 'http://alert-api.test', DASHBOARD_SERVICE_KEY: 'dashboard-key' },
    fetchImpl: async () => new Response(JSON.stringify({
      principal: { userId: 'dispatcher', agencyId: 'police', role: 'dispatcher' },
      token: 'agency-api-token',
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  });
  const userWeb = createUserWebServer({
    env: { ALERT_API_URL: 'http://localhost:4000' },
  });
  const dashboardUrl = await listen(dashboard);
  const userWebUrl = await listen(userWeb);
  try {
    const login = await fetch(`${dashboardUrl}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'dispatcher', password: 'pass', totp: '123456' }),
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const dashboardSession = await fetch(`${dashboardUrl}/api/session`, { headers: { cookie } });
    assert.equal(dashboardSession.status, 200);

    const userSession = await fetch(`${userWebUrl}/api/session`, { headers: { cookie } });
    assert.equal(userSession.status, 404);
    const userPage = await fetch(`${userWebUrl}/`, { headers: { cookie } });
    assert.equal(userPage.status, 200);
    assert.equal(userPage.headers.get('set-cookie'), null);
  } finally {
    await Promise.all([close(dashboard), close(userWeb)]);
  }
});

test('production dashboard rejects missing, default, and short service/session secrets', () => {
  const valid = {
    NODE_ENV: 'production',
    ALERT_API_URL: 'https://alert-api.example.test',
    DASHBOARD_SERVICE_KEY: 'service-key-012345678901234567890123456789',
    DASHBOARD_SESSION_SECRET: 'session-key-012345678901234567890123456789',
    DASHBOARD_PUBLIC_URL: 'https://agency.example.test',
    USER_WEB_PUBLIC_URL: 'https://sos.example.test',
    DASHBOARD_ALLOWED_ORIGINS: 'https://agency.example.test',
  };
  assert.throws(() => createDashboardServer({
    env: { ...valid, DASHBOARD_SERVICE_KEY: undefined },
  }), /DASHBOARD_SERVICE_KEY/);
  assert.throws(() => createDashboardServer({
    env: { ...valid, DASHBOARD_SERVICE_KEY: 'local-dashboard-key-change-me' },
  }), /DASHBOARD_SERVICE_KEY/);
  assert.throws(() => createDashboardServer({
    env: { ...valid, DASHBOARD_SESSION_SECRET: 'short' },
  }), /DASHBOARD_SESSION_SECRET/);
  assert.throws(() => createDashboardServer({
    env: { ...valid, DASHBOARD_SESSION_SECRET: '' },
  }), /DASHBOARD_SESSION_SECRET/);
  assert.throws(() => createDashboardServer({
    env: {
      ...valid,
      DASHBOARD_SESSION_SECRET: valid.DASHBOARD_SERVICE_KEY,
    },
  }), /must be distinct/);
});
