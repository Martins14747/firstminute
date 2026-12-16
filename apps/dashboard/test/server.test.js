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
    env: {
      ALERT_API_URL: 'http://127.0.0.1:9',
      DASHBOARD_SERVICE_KEY: 'test-key',
      LIVEKIT_URL: 'wss://firstminute-test.livekit.cloud',
    },
  });
  const origin = await listen(server);
  try {
    const response = await fetch(`${origin}/api/alerts`);
    assert.equal(response.status, 401);
    assert.equal((await response.json()).error, 'unauthenticated');
    const policy = response.headers.get('content-security-policy');
    assert.equal(policy.includes("frame-ancestors 'none'"), true);
    assert.equal(policy.includes('https://maps.googleapis.com'), true);
    assert.equal(policy.includes('https://maps.gstatic.com'), true);
    assert.equal(policy.includes('https://*.googleapis.com'), true);
    assert.equal(policy.includes("style-src 'self' 'unsafe-inline' https://fonts.googleapis.com"), true);
    assert.equal(policy.includes('https://firstminute-test.livekit.cloud'), true);
    assert.equal(policy.includes('wss://firstminute-test.livekit.cloud'), true);
    assert.equal(policy.includes('https://*.livekit.cloud'), true);
    assert.equal(policy.includes('wss://*.livekit.cloud'), true);
    assert.equal(response.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.equal(policy.includes('tiles.openfreemap.org'), false);
    assert.equal(policy.includes('tile.openstreetmap.org'), false);
    const stylesheet = await fetch(`${origin}/style.css`);
    assert.equal(stylesheet.status, 200);
    assert.match(await stylesheet.text(), /\.alert-card/);
    const dashboard = await fetch(`${origin}/`);
    assert.equal(dashboard.status, 200);
    assert.doesNotMatch(await dashboard.text(), /maplibre/);
    const script = await fetch(`${origin}/dashboard.js`);
    assert.equal(script.status, 200);
    const scriptText = await script.text();
    assert.match(scriptText, /maps\.googleapis\.com\/maps\/api\/js/);
    assert.doesNotMatch(scriptText, /from ['"]livekit-client['"]/);
    const mapConfig = await fetch(`${origin}/api/maps-config`);
    assert.equal(mapConfig.status, 401);
  } finally {
    await close(server);
  }
});

test('Google Maps API key is available only through an authenticated no-store config response', async () => {
  const key = 'google-maps-browser-key';
  const server = createDashboardServer({
    env: { ALERT_API_URL: 'http://alert-api.test', DASHBOARD_SERVICE_KEY: 'dashboard-key', GOOGLE_MAPS_API_KEY: key },
    fetchImpl: async () => new Response(JSON.stringify({
      principal: { userId: 'dispatcher', agencyId: 'police', role: 'dispatcher' },
      token: 'agency-api-token',
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  });
  const origin = await listen(server);
  try {
    const login = await fetch(`${origin}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'dispatcher', password: 'pass', totp: '123456' }),
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const config = await fetch(`${origin}/api/maps-config`, { headers: { cookie } });
    assert.equal(config.status, 200);
    assert.equal(config.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await config.json(), { apiKey: key });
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
      if (parsed.pathname === '/v1/agency/audit') {
        return new Response(JSON.stringify([{ action: 'accepted', dispatcherId: 'dispatcher-2' }]), {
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
    const audit = await fetch(`${origin}/api/audit/alert-1`, { headers: { cookie } });
    assert.equal(audit.status, 200);
    assert.deepEqual(await audit.json(), [{ action: 'accepted', dispatcherId: 'dispatcher-2' }]);
    assert.deepEqual(calls, [
      { host: 'alert-api.test', pathname: '/internal/agency/login', authorization: undefined },
      { host: 'alert-api.test', pathname: '/v1/agency/alerts', authorization: 'Bearer agency-api-token' },
      { host: 'alert-api.test', pathname: '/v1/agency/audit', authorization: 'Bearer agency-api-token' },
    ]);
  } finally {
    await close(server);
  }
});

test('only superadmin dashboard sessions can read and create agency users', async () => {
  const calls = [];
  const principals = {
    'platform-test-dispatcher': {
      userId: 'dispatcher-1', agencyId: 'police', role: 'dispatcher',
    },
    root: { userId: 'platform-root', role: 'superadmin' },
  };
  const server = createDashboardServer({
    env: { ALERT_API_URL: 'http://alert-api.test', DASHBOARD_SERVICE_KEY: 'dashboard-key' },
    fetchImpl: async (url, options) => {
      const parsed = new URL(url);
      calls.push({
        pathname: parsed.pathname,
        method: options.method || 'GET',
        authorization: options.headers.authorization,
        body: options.body,
      });
      if (parsed.pathname === '/internal/agency/login') {
        const username = JSON.parse(options.body).username;
        return new Response(JSON.stringify({
          principal: principals[username],
          token: `${username}-api-token`,
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (parsed.pathname === '/v1/platform/agencies') {
        return new Response(JSON.stringify([{ id: 'police', name: 'Police' }]), {
          status: 200, headers: { 'content-type': 'application/json' },
        });
      }
      if (parsed.pathname === '/v1/platform/agency-users' && options.method === 'POST') {
        return new Response(JSON.stringify({
          id: 'new-user',
          username: 'dispatcher-new',
          agencyId: 'police',
          agencyName: 'Police',
          role: 'dispatcher',
          totpSecret: 'ONETIMESECRET',
          otpauthUri: 'otpauth://totp/FirstMinute:dispatcher-new',
        }), { status: 201, headers: { 'content-type': 'application/json' } });
      }
      if (parsed.pathname === '/v1/platform/agency-users') {
        return new Response(JSON.stringify([{
          id: 'new-user',
          username: 'dispatcher-new',
          agencyId: 'police',
          agencyName: 'Police',
          role: 'dispatcher',
          enabled: true,
          agencyEnabled: true,
          createdAt: new Date(0).toISOString(),
        }]), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      throw new Error(`unexpected upstream request: ${parsed.pathname}`);
    },
  });
  const origin = await listen(server);
  try {
    const dispatcherLogin = await fetch(`${origin}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: 'platform-test-dispatcher', password: 'pass', totp: '123456',
      }),
    });
    const dispatcherCookie = dispatcherLogin.headers.get('set-cookie').split(';')[0];
    const denied = await fetch(`${origin}/api/platform/agency-users`, {
      headers: { cookie: dispatcherCookie },
    });
    assert.equal(denied.status, 403);
    assert.deepEqual(calls.map(({ pathname }) => pathname), ['/internal/agency/login']);

    const adminLogin = await fetch(`${origin}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'root', password: 'pass', totp: '123456' }),
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];
    const agencies = await fetch(`${origin}/api/platform/agencies`, {
      headers: { cookie: adminCookie },
    });
    assert.equal(agencies.status, 200);
    const users = await fetch(`${origin}/api/platform/agency-users`, {
      headers: { cookie: adminCookie },
    });
    assert.equal(users.status, 200);
    const created = await fetch(`${origin}/api/platform/agency-users`, {
      method: 'POST',
      headers: { cookie: adminCookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        agencyId: 'police',
        username: 'dispatcher-new',
        password: 'new-password',
        role: 'dispatcher',
      }),
    });
    assert.equal(created.status, 201);
    assert.equal((await created.json()).totpSecret, 'ONETIMESECRET');
    assert.deepEqual(calls.slice(-3).map(({ pathname, method, authorization }) => ({
      pathname, method, authorization,
    })), [
      {
        pathname: '/v1/platform/agencies',
        method: 'GET',
        authorization: 'Bearer root-api-token',
      },
      {
        pathname: '/v1/platform/agency-users',
        method: 'GET',
        authorization: 'Bearer root-api-token',
      },
      {
        pathname: '/v1/platform/agency-users',
        method: 'POST',
        authorization: 'Bearer root-api-token',
      },
    ]);
  } finally {
    await close(server);
  }
});

test('dashboard proxies LiveKit sessions only through its authenticated alert-api session', async () => {
  const calls = [];
  const principal = { userId: 'dispatcher-live', agencyId: 'demo-police', role: 'dispatcher' };
  const server = createDashboardServer({
    env: { ALERT_API_URL: 'http://alert-api.test', DASHBOARD_SERVICE_KEY: 'dashboard-key' },
    fetchImpl: async (url, options) => {
      const parsed = new URL(url);
      calls.push({
        pathname: parsed.pathname,
        method: options.method || 'GET',
        authorization: options.headers.authorization,
        body: options.body,
      });
      if (parsed.pathname === '/internal/agency/login') {
        return new Response(JSON.stringify({ principal, token: 'agency-api-token' }), {
          status: 200, headers: { 'content-type': 'application/json' },
        });
      }
      if (parsed.pathname.endsWith('/media-request')) {
        return new Response(JSON.stringify({ request: { requestId: 'request-1', status: 'accepted' } }), {
          status: 200, headers: { 'content-type': 'application/json' },
        });
      }
      if (parsed.pathname.endsWith('/media-session')) {
        return new Response(JSON.stringify({
          serverUrl: 'wss://test.livekit.invalid',
          token: 'short-lived-token',
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (parsed.pathname.endsWith('/media-request/stop')) {
        return new Response(JSON.stringify({ stopped: true }), {
          status: 200, headers: { 'content-type': 'application/json' },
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
    const status = await fetch(`${origin}/api/alerts/alert-1/media-request`, { headers: { cookie } });
    assert.equal((await status.json()).request.status, 'accepted');
    const session = await fetch(`${origin}/api/alerts/alert-1/media-session`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: 'request-1' }),
    });
    assert.equal((await session.json()).token, 'short-lived-token');
    const stopped = await fetch(`${origin}/api/alerts/alert-1/media-request/stop`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: 'request-1' }),
    });
    assert.equal((await stopped.json()).stopped, true);
    assert.deepEqual(calls.slice(1).map(({ pathname, method, authorization, body }) => ({
      pathname, method, authorization, body,
    })), [
      {
        pathname: '/v1/agency/alerts/alert-1/media-request',
        method: 'GET',
        authorization: 'Bearer agency-api-token',
        body: undefined,
      },
      {
        pathname: '/v1/agency/alerts/alert-1/media-session',
        method: 'POST',
        authorization: 'Bearer agency-api-token',
        body: '{"requestId":"request-1"}',
      },
      {
        pathname: '/v1/agency/alerts/alert-1/media-request/stop',
        method: 'POST',
        authorization: 'Bearer agency-api-token',
        body: '{"requestId":"request-1"}',
      },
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
