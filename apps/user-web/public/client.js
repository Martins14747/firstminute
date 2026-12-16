const API = window.FIRSTMINUTE_CONFIG.alertApiUrl.replace(/\/+$/, '');
const DB_NAME = 'firstminute-device';
const DB_STORE = 'identity';
const ACTIVE_ALERT_KEY = 'firstminute_active_alert';
const contactsElement = document.querySelector('#contacts');
const addContactButton = document.querySelector('#add-contact');
const setupForm = document.querySelector('#setup-form');
const setupStatus = document.querySelector('#setup-status');
const setupPanel = document.querySelector('#setup');
const sosPanel = document.querySelector('#sos-panel');
const sosButton = document.querySelector('#sos');
const tapCount = document.querySelector('#tap-count');
const alertStatus = document.querySelector('#alert-status');
const cancelPanel = document.querySelector('#cancel-panel');
const cancelPinInput = document.querySelector('#cancel-pin');
const editSetupButton = document.querySelector('#edit-setup');
let identity;
let taps = 0;
let tapTimer;
let activeAlertId = sessionStorage.getItem(ACTIVE_ALERT_KEY);
let triggering = false;

document.querySelector('#first-aid-link').href = window.FIRSTMINUTE_CONFIG.firstAidUrl;

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(DB_STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function getIdentity() {
  const db = await openDb();
  const record = await new Promise((resolve, reject) => {
    const request = db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).get('current');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  if (record) return record;
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'],
  );
  const publicDer = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
  const publicKey = `-----BEGIN PUBLIC KEY-----\n${btoa(String.fromCharCode(...publicDer)).match(/.{1,64}/g).join('\n')}\n-----END PUBLIC KEY-----`;
  const privateDer = await crypto.subtle.exportKey('pkcs8', pair.privateKey);
  const privateKey = await crypto.subtle.importKey(
    'pkcs8', privateDer, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'],
  );
  const value = { deviceId: crypto.randomUUID(), privateKey, publicKey };
  await new Promise((resolve, reject) => {
    const transaction = db.transaction(DB_STORE, 'readwrite');
    transaction.objectStore(DB_STORE).put(value, 'current');
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
  });
  return value;
}

function base64Url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function registerDevice() {
  const response = await fetch(`${API}/v1/devices`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: identity.deviceId, publicKey: identity.publicKey }),
  });
  if (!response.ok) throw new Error('device registration failed');
}

async function signedRequest(path, body = null, method = 'POST') {
  const rawBody = body === null ? '' : JSON.stringify(body);
  const timestamp = Date.now();
  const nonceBytes = crypto.getRandomValues(new Uint8Array(18));
  const nonce = base64Url(nonceBytes);
  const bodyHash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rawBody)));
  const hashString = Array.from(bodyHash, (byte) => byte.toString(16).padStart(2, '0')).join('');
  const message = `${method}\n${path}\n${timestamp}\n${nonce}\n${hashString}`;
  const signature = new Uint8Array(await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    identity.privateKey,
    new TextEncoder().encode(message),
  ));
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-device-id': identity.deviceId,
      'x-device-timestamp': String(timestamp),
      'x-device-nonce': nonce,
      'x-device-signature': base64Url(signature),
    },
    ...(body === null ? {} : { body: rawBody }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'alert service unavailable');
  return result;
}

function addContactRow(contact = {}) {
  if (contactsElement.children.length >= 5) return;
  const row = document.createElement('div');
  row.className = 'contact';
  row.innerHTML = `<label>Name<input name="contactName" maxlength="80" required></label>
    <label>Phone<input name="contactPhone" inputmode="tel" maxlength="24" required></label>
    <button type="button" class="secondary remove-contact">Remove</button>`;
  row.querySelector('[name="contactName"]').value = contact.name || '';
  row.querySelector('[name="contactPhone"]').value = contact.phone || '';
  row.querySelector('.remove-contact').addEventListener('click', () => row.remove());
  contactsElement.append(row);
  addContactButton.disabled = contactsElement.children.length >= 5;
}

function collectContacts() {
  return Array.from(contactsElement.children, (row) => ({
    name: row.querySelector('[name="contactName"]').value.trim(),
    phone: row.querySelector('[name="contactPhone"]').value.trim(),
  }));
}

addContactButton.addEventListener('click', () => addContactRow());
addContactRow();

setupForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  setupStatus.textContent = 'Saving consent and setup…';
  const form = new FormData(setupForm);
  const contacts = collectContacts();
  try {
    await signedRequest('/v1/device/setup', {
      consent: true,
      state: form.get('state').trim(),
      lga: form.get('lga').trim(),
      contacts,
      pin: form.get('pin'),
      duressPin: form.get('duressPin'),
    });
    setupStatus.textContent = 'Consent saved. Your setup is ready.';
    setupForm.classList.add('hidden');
    sosPanel.classList.remove('hidden');
  } catch (error) {
    setupStatus.textContent = error.message;
  }
});

async function createAlert(tapCount) {
  if (triggering) return;
  triggering = true;
  alertStatus.textContent = `Requesting current location for ${tapCount === 3 ? 'security' : 'medical'} alert…`;
  try {
    const location = await new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(
        ({ coords }) => resolve({ lat: coords.latitude, lng: coords.longitude }),
        reject,
        { enableHighAccuracy: true, timeout: 12_000, maximumAge: 0 },
      );
    });
    const form = new FormData(setupForm);
    const state = form.get('state')?.trim() || setupForm.querySelector('[name="state"]').value.trim();
    const lga = form.get('lga')?.trim() || setupForm.querySelector('[name="lga"]').value.trim();
    const alert = await signedRequest('/v1/alerts', {
      tapCount,
      location: { ...location, state, lga },
      idempotencyKey: crypto.randomUUID(),
    });
    activeAlertId = alert.id;
    sessionStorage.setItem(ACTIVE_ALERT_KEY, activeAlertId);
    cancelPanel.classList.remove('hidden');
    alertStatus.textContent = `${alert.type.toUpperCase()} alert active. Location sent to the routed agency.`;
  } catch (error) {
    alertStatus.textContent = error.code === 1
      ? 'Location permission is needed to create an alert. If in immediate danger, call 112.'
      : `Alert not created: ${error.message}. If in immediate danger, call 112.`;
  } finally {
    triggering = false;
  }
}

sosButton.addEventListener('click', () => {
  if (taps === 0) {
    tapTimer = setTimeout(() => {
      const count = taps;
      taps = 0;
      tapCount.textContent = 'Taps: 0 / 4';
      if (count === 3 || count === 4) void createAlert(count);
      else {
        alertStatus.textContent = 'No alert triggered. Use 3 taps for security or 4 for medical.';
      }
    }, 6000);
  }
  taps += 1;
  tapCount.textContent = `Taps: ${taps} / 4`;
  if (taps > 4) {
    clearTimeout(tapTimer);
    taps = 0;
    tapCount.textContent = 'Tap count reset';
    return;
  }
});

editSetupButton.addEventListener('click', () => {
  setupForm.classList.remove('hidden');
  editSetupButton.classList.add('hidden');
});

document.querySelector('#cancel-alert').addEventListener('click', async () => {
  if (!activeAlertId) return;
  try {
    const result = await signedRequest(`/v1/alerts/${activeAlertId}/cancel`, {
      pin: cancelPinInput.value,
    });
    alertStatus.textContent = result.duress
      ? 'Alert cancelled.'
      : 'Alert cancelled and contacts and dashboard notified.';
    activeAlertId = null;
    sessionStorage.removeItem(ACTIVE_ALERT_KEY);
    cancelPanel.classList.add('hidden');
    cancelPinInput.value = '';
  } catch (error) {
    alertStatus.textContent = `Could not cancel: ${error.message}`;
  }
});

try {
  identity = await getIdentity();
  await registerDevice();
  const setupResult = await signedRequest('/v1/device/setup', null, 'GET');
  setupPanel.classList.remove('hidden');
  if (setupResult.consented) {
    setupForm.querySelector('[name="state"]').value = setupResult.state || '';
    setupForm.querySelector('[name="lga"]').value = setupResult.lga || '';
    contactsElement.replaceChildren();
    setupResult.contacts.forEach(addContactRow);
    sosPanel.classList.remove('hidden');
    setupStatus.textContent = 'Consent is saved. You can edit contacts and details.';
    editSetupButton.classList.remove('hidden');
    setupForm.classList.add('hidden');
    if (activeAlertId) cancelPanel.classList.remove('hidden');
  }
} catch {
  setupStatus.textContent = 'Device registration unavailable. Emergency guidance and 112 remain available.';
}
