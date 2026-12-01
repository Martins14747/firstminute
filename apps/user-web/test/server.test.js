import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createUserWebServer } from '../src/server.js';

test('user app keeps emergency guidance available before device setup', async () => {
  const server = createUserWebServer({
    env: {
      ALERT_API_URL: 'http://localhost:4000',
      FIRSTMINUTE_APP_URL: 'http://localhost:8787/firstminute.html',
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const page = await fetch(origin);
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.match(html, /tel:112/);
    assert.match(html, /Consent and setup/);
    assert.equal((await fetch(`${origin}/health`)).status, 200);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});

test('user app does not create or accept an agency dashboard session', async () => {
  const server = createUserWebServer({
    env: { ALERT_API_URL: 'http://localhost:4000' },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const response = await fetch(`${origin}/`, {
      headers: { cookie: 'dashboard_session=opaque-agency-session' },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('set-cookie'), null);
    const session = await fetch(`${origin}/api/session`, {
      headers: { cookie: 'dashboard_session=opaque-agency-session' },
    });
    assert.equal(session.status, 404);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});

test('production user app requires HTTPS service origins and distinct public app origins', () => {
  assert.doesNotThrow(() => createUserWebServer({
    env: {
      NODE_ENV: 'production',
      ALERT_API_URL: 'https://api.example.test',
      FIRSTMINUTE_APP_URL: 'https://firstminute.example.test',
      USER_WEB_PUBLIC_URL: 'https://sos.example.test',
      DASHBOARD_PUBLIC_URL: 'https://agency.example.test',
    },
  }));
  assert.throws(() => createUserWebServer({
    env: {
      NODE_ENV: 'production',
      ALERT_API_URL: 'http://alert-api.example.test',
      FIRSTMINUTE_APP_URL: 'https://firstminute.example.test',
      USER_WEB_PUBLIC_URL: 'https://sos.example.test',
      DASHBOARD_PUBLIC_URL: 'https://agency.example.test',
    },
  }), /ALERT_API_URL/);
  assert.throws(() => createUserWebServer({
    env: {
      NODE_ENV: 'production',
      ALERT_API_URL: 'https://alert-api.example.test',
      FIRSTMINUTE_APP_URL: 'https://firstminute.example.test',
      USER_WEB_PUBLIC_URL: 'https://same.example.test',
      DASHBOARD_PUBLIC_URL: 'https://same.example.test',
    },
  }), /separate origins/);
});
