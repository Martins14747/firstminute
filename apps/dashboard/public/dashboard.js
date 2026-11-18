const loginPanel = document.querySelector('#login-panel');
const dashboardPanel = document.querySelector('#dashboard-panel');
const loginForm = document.querySelector('#login-form');
const loginError = document.querySelector('#login-error');
const logoutButton = document.querySelector('#logout');
const enableSoundButton = document.querySelector('#enable-sound');
const alertsElement = document.querySelector('#alerts');
const emptyElement = document.querySelector('#empty');
const alarmElement = document.querySelector('#alarm');
const connectionElement = document.querySelector('#connection');
let previousAlertIds = new Set();
let refreshTimer;
let audioContext;

function playAlarm() {
  if (!audioContext) return;
  const oscillator = audioContext.createOscillator();
  const gain = audioContext.createGain();
  oscillator.type = 'sawtooth';
  oscillator.frequency.value = 880;
  gain.gain.value = 0.08;
  oscillator.connect(gain);
  gain.connect(audioContext.destination);
  oscillator.start();
  oscillator.stop(audioContext.currentTime + 0.45);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...options,
    headers: { 'content-type': 'application/json', ...options.headers },
  });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(value.error || 'Request failed');
  return value;
}

function escapeText(value) {
  const node = document.createElement('span');
  node.textContent = String(value ?? '');
  return node.innerHTML;
}

function mapMarkup(alert) {
  return `<div class="map" role="img" aria-label="Alert location at ${alert.lat}, ${alert.lng}">
    <span class="pin"></span><span class="map-caption">${alert.lat.toFixed(5)}, ${alert.lng.toFixed(5)}</span>
  </div>`;
}

function elapsed(createdAt) {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(createdAt).getTime()) / 1000));
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

function renderAlerts(alerts) {
  emptyElement.classList.toggle('hidden', alerts.length > 0);
  alertsElement.replaceChildren();
  const nextIds = new Set(alerts.map((alert) => alert.id));
  const isNew = alerts.some((alert) => !previousAlertIds.has(alert.id) && !alert.acceptedAt);
  if (isNew) {
    alarmElement.classList.remove('hidden');
    playAlarm();
    setTimeout(() => alarmElement.classList.add('hidden'), 12_000);
  }
  previousAlertIds = nextIds;
  for (const alert of alerts) {
    const card = document.createElement('article');
    card.className = `alert-card ${alert.type}`;
    card.innerHTML = `
      <h2>${escapeText(alert.type)} alert</h2>
      <div class="alert-meta">
        <span>Elapsed: <strong data-created="${escapeText(alert.createdAt)}">${elapsed(alert.createdAt)}</strong></span>
        <span>Alert ID: ${escapeText(alert.id)}</span>
        <span>${alert.escalated ? 'Escalated' : 'Awaiting response'}</span>
        ${alert.duress ? '<strong>Silent duress flag</strong>' : ''}
      </div>
      ${mapMarkup(alert)}
      <p>Jurisdiction: ${escapeText(alert.state)}, ${escapeText(alert.lga)}</p>
      <div class="actions">
        <button data-action="accept" data-id="${escapeText(alert.id)}" ${alert.acceptedAt ? 'disabled' : ''}>
          ${alert.acceptedAt ? 'Accepted' : 'Accept'}
        </button>
        <button class="close-button" data-action="close" data-id="${escapeText(alert.id)}" ${alert.acceptedAt ? '' : 'disabled'}>
          Close
        </button>
      </div>`;
    alertsElement.append(card);
  }
}

async function refreshAlerts() {
  try {
    renderAlerts(await api('/api/alerts'));
    connectionElement.textContent = 'Live';
  } catch (error) {
    if (error.message === 'unauthenticated') showLogin();
    connectionElement.textContent = 'Reconnecting';
  }
}

function showLogin() {
  loginPanel.classList.remove('hidden');
  dashboardPanel.classList.add('hidden');
  logoutButton.classList.add('hidden');
  enableSoundButton.classList.add('hidden');
}

function showDashboard(principal) {
  loginPanel.classList.add('hidden');
  dashboardPanel.classList.remove('hidden');
  logoutButton.classList.remove('hidden');
  enableSoundButton.classList.remove('hidden');
  document.querySelector('#agency-label').textContent = `Signed in: ${principal.agencyId} · ${principal.role}`;
  refreshAlerts();
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = setInterval(refreshAlerts, 5000);
  const events = new EventSource('/api/events');
  events.onopen = () => { connectionElement.textContent = 'Live'; };
  events.onmessage = () => { refreshAlerts(); };
  events.onerror = () => { connectionElement.textContent = 'Reconnecting'; };
  logoutButton.addEventListener('click', () => events.close(), { once: true });
}

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await enableAlarmAudio();
  } catch {
    enableSoundButton.textContent = 'Tap to enable audible alarm';
  }
  loginError.textContent = '';
  const credentials = Object.fromEntries(new FormData(loginForm));
  try {
    const result = await api('/api/login', {
      method: 'POST',
      body: JSON.stringify(credentials),
    });
    loginForm.reset();
    showDashboard(result.principal);
  } catch {
    loginError.textContent = 'Sign-in failed. Check your credentials and authenticator code.';
  }
});

async function enableAlarmAudio() {
  audioContext = audioContext || new AudioContext();
  await audioContext.resume();
  enableSoundButton.textContent = 'Alarm sound enabled';
}

enableSoundButton.addEventListener('click', () => {
  enableAlarmAudio().catch(() => {
    enableSoundButton.textContent = 'Tap to enable audible alarm';
  });
});

logoutButton.addEventListener('click', async () => {
  clearInterval(refreshTimer);
  try { await api('/api/logout', { method: 'POST', body: '{}' }); } finally { showLogin(); }
});

alertsElement.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  button.disabled = true;
  try {
    const action = button.dataset.action;
    await api(`/api/alerts/${encodeURIComponent(button.dataset.id)}/${action}`, {
      method: 'POST',
      body: JSON.stringify(action === 'close' ? { outcome: 'resolved' } : {}),
    });
    await refreshAlerts();
  } catch {
    button.disabled = false;
  }
});

api('/api/session').then(({ principal }) => showDashboard(principal)).catch(showLogin);
