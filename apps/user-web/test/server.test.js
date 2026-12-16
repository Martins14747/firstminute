import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createUserWebServer } from '../src/server.js';

test('user app keeps emergency guidance available before device setup', async () => {
  const server = createUserWebServer({
    env: {
      ALERT_API_URL: 'http://localhost:4000',
      FIRSTMINUTE_APP_URL: 'http://localhost:8787/firstminute.html',
      LIVEKIT_URL: 'wss://firstminute-test.livekit.cloud',
    },
  });

  test('user sees the same cancellation confirmation for normal and duress PINs', async () => {
    const client = await readFile(
      path.join(fileURLToPath(new URL('../public/', import.meta.url)), 'client.js'),
      'utf8',
    );
    assert.match(client, /alertStatus\.textContent = 'Alert cancelled\.'/);
    assert.doesNotMatch(client, /result\.duress/);
    assert.match(client, /navigator\.geolocation\.watchPosition/);
    assert.match(client, /clearWatch/);
    assert.match(client, /\/v1\/device\/alerts\/\$\{alertId\}\/location/);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const page = await fetch(origin);
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.match(html, /tel:112/);
    assert.match(html, /Consent and setup/);
    assert.match(html, /sharing continues with the screen off/i);
    assert.match(html, /ongoing notification/i);
    assert.equal(page.headers.get('permissions-policy'),
      'camera=(self), microphone=(self), geolocation=(self)');
    assert.match(page.headers.get('content-security-policy'),
      /https:\/\/firstminute-test\.livekit\.cloud/);
    assert.match(page.headers.get('content-security-policy'),
      /https:\/\/\*\.livekit\.cloud/);
    assert.match(page.headers.get('content-security-policy'),
      /wss:\/\/\*\.livekit\.cloud/);
    assert.match(page.headers.get('content-security-policy'), /wss:\/\/firstminute-test\.livekit\.cloud/);
    const client = await fetch(`${origin}/client.js`);
    const clientScript = await client.text();
    assert.equal(client.status, 200);
    assert.match(clientScript, /createLocalTracks/);
    assert.doesNotMatch(clientScript, /from ['"]livekit-client['"]/);
    assert.equal((await fetch(`${origin}/health`)).status, 200);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});

test('mobile HTTPS proxy uses same-origin API while desktop keeps the configured API URL', async () => {
  const server = createUserWebServer({
    env: {
      NODE_ENV: 'development',
      ALERT_API_URL: 'http://localhost:4000',
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const response = await fetch(`${origin}/config.js`);
    const script = await response.text();
    assert.equal(response.status, 200);

    const desktop = {};
    runInNewContext(script, {
      window: desktop,
      location: { protocol: 'http:', port: '3002', origin: 'http://localhost:3002' },
    });
    assert.equal(desktop.FIRSTMINUTE_CONFIG.alertApiUrl, 'http://localhost:4000');

    const phone = {};
    runInNewContext(script, {
      window: phone,
      URL,
      location: {
        protocol: 'https:',
        port: '3443',
        origin: 'https://10.0.0.10:3443',
        hostname: '10.0.0.10',
      },
    });
    assert.equal(phone.FIRSTMINUTE_CONFIG.alertApiUrl, 'https://10.0.0.10:3443');
    assert.equal(phone.FIRSTMINUTE_CONFIG.firstAidUrl,
      'http://10.0.0.10:8787/firstminute.html');
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});

test('native hardware trigger exposes a security SOS bridge', async () => {
  const publicRoot = fileURLToPath(new URL('../public/', import.meta.url));
  const [html, client] = await Promise.all([
    readFile(path.join(publicRoot, 'index.html'), 'utf8'),
    readFile(path.join(publicRoot, 'client.js'), 'utf8'),
  ]);
  assert.doesNotMatch(html, /\bid="sos"\b/);
  assert.doesNotMatch(client, /sosButton\.addEventListener|tapCount\.textContent|tapTimer/);
  assert.match(client, /window\.FirstMinuteHardware/);
  assert.match(client, /triggerSecurityAlert/);
  assert.match(client, /void createAlert\(\)/);
  assert.match(client, /AndroidFirstMinute\.sendEmergencySms/);
  assert.match(client, /\/v1\/device\/alerts\/\$\{alertId\}\/media-request/);
  assert.match(client, /createLocalTracks\(\{ audio: true, video: true \}\)/);
  assert.match(client, /decision: 'accepted'/);
  assert.match(client, /stopLiveMedia/);
  assert.doesNotMatch(client, /getUserMedia/);
  assert.match(html, /id="background-settings"/);
  assert.match(client, /AndroidFirstMinute\.openBackgroundSettings/);
});

test('removing a contact at the limit re-enables the add button', async () => {
  const clientPath = path.join(
    fileURLToPath(new URL('../public/', import.meta.url)),
    'client.js',
  );
  const client = await readFile(clientPath, 'utf8');
  const addContactRow = client.match(
    /function addContactRow\(contact = \{\}\) \{([\s\S]*?)\n\}/,
  );
  assert.ok(addContactRow, 'contact row helper should exist');

  const contactsElement = {
    children: [],
    append(row) { this.children.push(row); },
  };
  const context = {
    contactsElement,
    addContactButton: { disabled: false },
    document: {
      createElement() {
        const fields = {
          '[name="contactName"]': { value: '' },
          '[name="contactPhone"]': { value: '' },
          '.remove-contact': {
            addEventListener(_event, handler) { this.handler = handler; },
          },
        };
        const row = {
          querySelector(selector) { return fields[selector]; },
          remove() {
            contactsElement.children.splice(contactsElement.children.indexOf(this), 1);
          },
        };
        return row;
      },
    },
  };
  runInNewContext(`function addContactRow(contact = {}) {${addContactRow[1]}\n}`, context);

  for (let index = 0; index < 5; index++) context.addContactRow();
  assert.equal(contactsElement.children.length, 5);
  assert.equal(context.addContactButton.disabled, true);

  contactsElement.children[4].querySelector('.remove-contact').handler();
  assert.equal(context.addContactButton.disabled, false);

  context.addContactRow();
  assert.equal(contactsElement.children.length, 5);
  assert.equal(context.addContactButton.disabled, true);
});

test('native media prompt is shown only while an agency request is pending', async () => {
  const clientPath = path.join(
    fileURLToPath(new URL('../public/', import.meta.url)),
    'client.js',
  );
  const client = await readFile(clientPath, 'utf8');
  const helper = client.match(
    /function syncNativeMediaRequestAccess\(alertId, alertActive, request\) \{([\s\S]*?)\n\}/,
  );
  assert.ok(helper, 'native media notification helper should exist');

  const nativeCalls = [];
  const context = {
    window: {
      AndroidFirstMinute: {
        showMediaRequestAccess: (...args) => nativeCalls.push(['show', ...args]),
        clearMediaRequestAccess: () => nativeCalls.push(['clear']),
      },
    },
  };
  runInNewContext(
    `function syncNativeMediaRequestAccess(alertId, alertActive, request) {${helper[1]}\n}`,
    context,
  );
  context.syncNativeMediaRequestAccess('alert-1', true, {
    requestId: 'request-1',
    status: 'pending',
  });
  context.syncNativeMediaRequestAccess('alert-1', true, {
    requestId: 'request-1',
    status: 'accepted',
  });
  context.syncNativeMediaRequestAccess('alert-1', false, null);

  assert.deepEqual(nativeCalls, [
    ['show', 'alert-1', 'request-1'],
    ['clear'],
    ['clear'],
  ]);
});

test('screen-off media requires the Android foreground service and exposes a stop path', async () => {
  const clientPath = path.join(
    fileURLToPath(new URL('../public/', import.meta.url)),
    'client.js',
  );
  const client = await readFile(clientPath, 'utf8');
  const startHelper = client.match(
    /function startNativeMediaCapture\(\) \{([\s\S]*?)\n\}/,
  );
  const stopHelper = client.match(
    /function stopNativeMediaCapture\(\) \{([\s\S]*?)\n\}/,
  );
  assert.ok(startHelper, 'native foreground media start helper should exist');
  assert.ok(stopHelper, 'native foreground media stop helper should exist');

  const calls = [];
  const context = {
    window: {
      AndroidFirstMinute: {
        startLiveMediaCapture: () => {
          calls.push('start');
          return false;
        },
        stopLiveMediaCapture: () => calls.push('stop'),
      },
    },
  };
  runInNewContext(
    `function startNativeMediaCapture() {${startHelper[1]}}\n`
      + `function stopNativeMediaCapture() {${stopHelper[1]}}`,
    context,
  );
  assert.throws(() => context.startNativeMediaCapture(), /Android could not enable screen-off sharing/);
  context.window.AndroidFirstMinute.startLiveMediaCapture = () => {
    calls.push('start');
    return true;
  };
  assert.doesNotThrow(() => context.startNativeMediaCapture());
  context.stopNativeMediaCapture();
  assert.deepEqual(calls, ['start', 'start', 'stop']);
});

test('native Allow revalidates the pending request before continuing', async () => {
  const clientPath = path.join(
    fileURLToPath(new URL('../public/', import.meta.url)),
    'client.js',
  );
  const client = await readFile(clientPath, 'utf8');
  const helper = client.match(
    /async function processPendingNativeMediaDecision\(\) \{([\s\S]*?)\n\}/,
  );
  assert.ok(helper, 'native media decision handler should exist');

  const calls = [];
  const context = {
    deviceSetupReady: true,
    setupConsented: true,
    pendingNativeMediaDecision: {
      alertId: 'alert-1',
      requestId: 'request-1',
      decision: 'accepted',
    },
    processingNativeMediaDecision: false,
    signedRequest: async (...args) => {
      calls.push(['signedRequest', ...args]);
      return {
        alertActive: true,
        request: { requestId: 'request-1', status: 'pending' },
      };
    },
    respondToMediaRequest: async (decision) => calls.push(['respond', decision]),
    alertStatus: { textContent: '' },
    activeAlertId: null,
    currentMediaRequestId: null,
  };
  runInNewContext(
    `async function processPendingNativeMediaDecision() {${helper[1]}\n}`,
    context,
  );
  await context.processPendingNativeMediaDecision();

  assert.equal(context.currentMediaRequestId, 'request-1');
  assert.deepEqual(calls, [
    ['signedRequest', '/v1/device/alerts/alert-1/media-request', null, 'GET'],
    ['respond', 'accepted'],
  ]);
});

test('saving setup immediately enables the hardware SOS trigger', async () => {
  const clientPath = path.join(
    fileURLToPath(new URL('../public/', import.meta.url)),
    'client.js',
  );
  const client = await readFile(clientPath, 'utf8');
  const setupHandler = client.match(
    /setupForm\.addEventListener\('submit', async \(event\) => \{([\s\S]*?)\n\}\);/,
  );
  assert.ok(setupHandler, 'setup submit handler should exist');

  let submitHandler;
  let deviceRegistered = false;
  let editSetupShown = false;
  const context = {
    setupForm: {
      addEventListener(_type, handler) { submitHandler = handler; },
      classList: { add() {} },
    },
    setupStatus: { textContent: '' },
    sosPanel: { classList: { remove() {} } },
    editSetupButton: { classList: { remove() { editSetupShown = true; } } },
    setupConsented: false,
    collectContacts: () => [],
    FormData: class {
      get(name) {
        return { state: 'Lagos', lga: 'Ikeja', pin: '1234', duressPin: '5678' }[name];
      }
    },
    registerDevice: async () => { deviceRegistered = true; },
    signedRequest: async () => {
      assert.equal(deviceRegistered, true, 'device should be registered before setup is signed');
      return {};
    },
  };
  runInNewContext(
    `setupForm.addEventListener('submit', async (event) => {${setupHandler[1]}\n});`,
    context,
  );
  await submitHandler({ preventDefault() {} });

  assert.equal(context.setupConsented, true);
  assert.equal(deviceRegistered, true);
  assert.equal(editSetupShown, true);
  assert.equal(context.setupStatus.textContent, 'Consent saved. Your setup is ready.');
});

test('suspicious reports require separate consent and omit emergency contacts', async () => {
  const publicRoot = fileURLToPath(new URL('../public/', import.meta.url));
  const [html, client] = await Promise.all([
    readFile(path.join(publicRoot, 'index.html'), 'utf8'),
    readFile(path.join(publicRoot, 'client.js'), 'utf8'),
  ]);
  assert.match(html, /Report suspicious activity/);
  assert.match(html, /does not dispatch responders, notify contacts, or trigger the dashboard alarm/);
  assert.match(html, /Reports are deleted after 7 days/);
  assert.match(html, /name="consent" type="checkbox" required/);
  const reportHandler = client.slice(
    client.indexOf("reportForm.addEventListener('submit'"),
    client.indexOf('async function createAlert'),
  );
  assert.match(reportHandler, /signedRequest\('\/v1\/reports'/);
  assert.match(reportHandler, /consent: true/);
  assert.match(reportHandler, /!window\.isSecureContext/);
  assert.match(reportHandler, /Location permission requires HTTPS on your phone/);
  assert.match(reportHandler, /requestCurrentPosition\(\{\s*enableHighAccuracy: true,\s*timeout: 15_000/);
  assert.match(reportHandler, /error\.code !== 3/);
  assert.match(reportHandler, /enableHighAccuracy: false,\s*timeout: 30_000/);
  assert.match(reportHandler, /Location request timed out/);
  assert.match(reportHandler, /accuracyMeters: coords\.accuracy/);
  assert.doesNotMatch(reportHandler, /contacts\s*:/);
  assert.doesNotMatch(reportHandler, /form\.get\(['"]contact/);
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

test('mobile development certificate download is limited to explicit development configuration', async () => {
  const certificate = Buffer.from('public development certificate');
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const directory = await mkdtemp(path.join(tmpdir(), 'firstminute-dev-cert-'));
  const certificatePath = path.join(directory, 'ca.cer');
  await writeFile(certificatePath, certificate);
  const server = createUserWebServer({
    env: {
      NODE_ENV: 'development',
      ALERT_API_URL: 'http://localhost:4000',
      DEV_CA_CERT_FILE: certificatePath,
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const response = await fetch(`${origin}/dev-ca.cer`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/x-x509-ca-cert');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), certificate);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    await rm(directory, { recursive: true, force: true });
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
