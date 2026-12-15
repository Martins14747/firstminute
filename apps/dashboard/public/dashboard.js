import { Room, RoomEvent } from 'livekit-client';

const loginPanel = document.querySelector('#login-panel');
const dashboardPanel = document.querySelector('#dashboard-panel');
const platformPanel = document.querySelector('#platform-panel');
const platformAccountLabel = document.querySelector('#platform-account-label');
const loginForm = document.querySelector('#login-form');
const loginError = document.querySelector('#login-error');
const agencyUserForm = document.querySelector('#agency-user-form');
const agencySelect = document.querySelector('#agency-select');
const agencyUsersElement = document.querySelector('#agency-users');
const platformStatusElement = document.querySelector('#platform-status');
const provisionedMfa = document.querySelector('#provisioned-mfa');
const provisionedMfaSecret = document.querySelector('#provisioned-mfa-secret');
const provisionedMfaUri = document.querySelector('#provisioned-mfa-uri');
const logoutButton = document.querySelector('#logout');
const enableSoundButton = document.querySelector('#enable-sound');
const alertsElement = document.querySelector('#alerts');
const emptyElement = document.querySelector('#empty');
const reportsElement = document.querySelector('#reports');
const reportsEmptyElement = document.querySelector('#reports-empty');
const reportsStatusElement = document.querySelector('#reports-status');
const alarmElement = document.querySelector('#alarm');
const alarmMessage = document.querySelector('#alarm-message');
const acknowledgeAlarmButton = document.querySelector('#acknowledge-alarm');
const connectionElement = document.querySelector('#connection');
const alertActionStatusElement = document.querySelector('#alert-action-status');
const auditPanel = document.querySelector('#audit-panel');
const auditLog = document.querySelector('#audit-log');
const mediaPanel = document.querySelector('#media-panel');
const mediaSessionsElement = document.querySelector('#live-media-sessions');
let previousAlertIds = new Set();
let refreshTimer;
let elapsedTimer;
let alarmTimer;
let audioContext;
let eventStream;
let currentPrincipal;
let currentAlerts = [];
let currentAlertsSnapshot;
let currentReportsSnapshot;
const acknowledgedAlertIds = new Set();
const maps = new Map();
const mediaSessions = new Map();
let googleMapsPromise;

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

function mapMarkup(item, label = 'Alert') {
  const accuracy = Number.isFinite(item.accuracyMeters)
    ? `<br>Device-reported GPS accuracy: about ±${Math.ceil(item.accuracyMeters)} m (95% confidence)`
    : '';
  return `<div class="map" id="map-${label.toLowerCase()}-${escapeText(item.id)}"
    data-lat="${Number(item.lat)}" data-lng="${Number(item.lng)}"
    role="img" aria-label="${label} location at ${Number(item.lat)}, ${Number(item.lng)}"></div>
    <p class="map-caption">Reported coordinates: ${Number(item.lat).toFixed(5)}, ${Number(item.lng).toFixed(5)}${accuracy}</p>`;
}

function elapsed(createdAt) {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(createdAt).getTime()) / 1000));
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

function renderAlerts(alerts) {
  currentAlerts = alerts;
  emptyElement.classList.toggle('hidden', alerts.length > 0);
  const nextIds = new Set(alerts.map((alert) => alert.id));
  previousAlertIds = nextIds;
  for (const id of acknowledgedAlertIds) {
    if (!nextIds.has(id)) acknowledgedAlertIds.delete(id);
  }
  const pendingCount = alerts.filter((alert) => !alert.acceptedAt).length;
  const unacknowledgedCount = alerts.filter((alert) => !alert.acceptedAt
    && !acknowledgedAlertIds.has(alert.id)).length;
  alarmElement.classList.toggle('hidden', pendingCount === 0);
  alarmMessage.textContent = pendingCount
    ? `${pendingCount} NEW ALERT${pendingCount === 1 ? '' : 'S'} — CHECK DISPATCH`
    : 'NEW ALERT — CHECK DISPATCH';
  acknowledgeAlarmButton.disabled = unacknowledgedCount === 0;
  if (unacknowledgedCount && !alarmTimer) {
    playAlarm();
    alarmTimer = setInterval(playAlarm, 1_000);
  } else if (!pendingCount && alarmTimer) {
    clearInterval(alarmTimer);
    alarmTimer = null;
  }
  const orderedAlerts = [...alerts].sort(
    (left, right) => new Date(right.createdAt) - new Date(left.createdAt),
  );
  const snapshot = JSON.stringify(orderedAlerts);
  if (snapshot !== currentAlertsSnapshot) {
    currentAlertsSnapshot = snapshot;
    clearMaps(alertsElement);
    alertsElement.replaceChildren();
    for (const alert of orderedAlerts) {
      const badges = [];
      if (alert.cancelledAt) badges.push('<span class="badge cancelled">Cancelled by user</span>');
      if (alert.duress) badges.push('<span class="badge duress">Duress</span>');
      if (alert.escalated) badges.push('<span class="badge escalated">Escalated</span>');
      if (alert.supervisorFlaggedAt) badges.push('<span class="badge stale">Stale — supervisor review</span>');
      if (!badges.length) {
        badges.push(`<span class="badge">${alert.acceptedAt ? 'Accepted' : 'Awaiting response'}</span>`);
      }
      const card = document.createElement('article');
      card.className = `alert-card ${alert.type}`;
      card.innerHTML = `
        <h2>${escapeText(alert.type)} alert</h2>
        <div class="alert-meta">
          <span>Elapsed: <strong data-created="${escapeText(alert.createdAt)}">${elapsed(alert.createdAt)}</strong></span>
          <span>Alert ID: ${escapeText(alert.id)}</span>
          ${badges.join(' ')}
        </div>
        ${mapMarkup(alert)}
        <p>Jurisdiction: ${escapeText(alert.state)}, ${escapeText(alert.lga)}</p>
        <p>Victim device: <strong>${escapeText(alert.deviceId || 'Unavailable')}</strong></p>
        <div class="actions">
          <button data-action="accept" data-id="${escapeText(alert.id)}" ${alert.acceptedAt ? 'disabled' : ''}>
            ${alert.acceptedAt ? 'Accepted' : 'Accept'}
          </button>
          <button class="close-button" data-action="close" data-id="${escapeText(alert.id)}" ${alert.acceptedAt ? '' : 'disabled'}>
            Close
          </button>
          <button class="secondary" data-action="media-token" data-id="${escapeText(alert.id)}" ${alert.acceptedAt ? '' : 'disabled'}>
            Request mic/camera access
          </button>
          ${['supervisor', 'admin'].includes(currentPrincipal?.role)
    ? `<button class="secondary" data-action="audit" data-id="${escapeText(alert.id)}">Audit log</button>` : ''}
        </div>`;
      alertsElement.append(card);
    }
    void initializeMaps(alertsElement);
  }
  updateElapsed();
}

acknowledgeAlarmButton.addEventListener('click', () => {
  for (const alert of currentAlerts) {
    if (!alert.acceptedAt) acknowledgedAlertIds.add(alert.id);
  }
  if (alarmTimer) clearInterval(alarmTimer);
  alarmTimer = null;
  acknowledgeAlarmButton.disabled = true;
});

function updateElapsed() {
  for (const timer of document.querySelectorAll('[data-created]')) {
    timer.textContent = elapsed(timer.dataset.created);
  }
}

function clearMaps(container) {
  for (const element of container.querySelectorAll('.map[data-lat][data-lng]')) {
    const instance = maps.get(element.id);
    if (!instance) continue;
    instance.marker.setMap(null);
    window.google.maps.event.clearInstanceListeners(instance.map);
    window.google.maps.event.clearInstanceListeners(instance.marker);
    maps.delete(element.id);
  }
}

function initializeMaps(container) {
  const elements = [...container.querySelectorAll('.map[data-lat][data-lng]')];
  if (!elements.length) return;
  if (!googleMapsPromise) {
    googleMapsPromise = api('/api/maps-config').then(({ apiKey }) => {
      if (!apiKey) throw new Error('Google Maps API key is not configured');
      return new Promise((resolve, reject) => {
        const callbackName = 'firstMinuteGoogleMapsReady';
        window[callbackName] = () => {
          delete window[callbackName];
          resolve(window.google.maps);
        };
        const script = document.createElement('script');
        const params = new URLSearchParams({
          key: apiKey,
          callback: callbackName,
          loading: 'async',
          v: 'weekly',
        });
        script.src = `https://maps.googleapis.com/maps/api/js?${params}`;
        script.async = true;
        script.onerror = () => {
          delete window[callbackName];
          reject(new Error('Unable to load Google Maps'));
        };
        document.head.append(script);
      });
    }).catch((error) => {
      googleMapsPromise = null;
      throw error;
    });
  }
  googleMapsPromise.then((googleMaps) => {
    for (const element of elements) {
      if (!element.isConnected || maps.has(element.id)) continue;
      const lat = Number(element.dataset.lat);
      const lng = Number(element.dataset.lng);
      const map = new googleMaps.Map(element, {
        center: { lat, lng },
        zoom: 15,
      });
      const marker = new googleMaps.Marker({
        map,
        position: { lat, lng },
      });
      maps.set(element.id, { map, marker });
    }
  }).catch((error) => {
    console.error('Unable to load Google Maps for the dashboard:', error);
    elements.forEach(showMapError);
  });
}

function showMapError(element) {
  if (!element.isConnected || element.nextElementSibling?.classList.contains('map-error')) return;
  const status = document.createElement('p');
  status.className = 'map-error';
  status.textContent = 'Map unavailable. Reported coordinates are listed below.';
  element.after(status);
}

function renderReports(reports) {
  const snapshot = JSON.stringify(reports);
  if (snapshot === currentReportsSnapshot) return;
  currentReportsSnapshot = snapshot;
  clearMaps(reportsElement);
  reportsElement.replaceChildren();
  reportsEmptyElement.classList.toggle('hidden', reports.length > 0);
  for (const report of reports) {
    const card = document.createElement('article');
    card.className = 'report-card';
    card.innerHTML = `
      <h3>Suspicious activity — review only</h3>
      <div class="report-meta">
        <span>Submitted: ${escapeText(new Date(report.createdAt).toLocaleString())}</span>
        <span>Report ID: ${escapeText(report.id)}</span>
      </div>
      <p class="report-description">${escapeText(report.description)}</p>
      ${mapMarkup(report, 'Report')}
      <p>Jurisdiction: ${escapeText(report.state)}, ${escapeText(report.lga)}</p>`;
    reportsElement.append(card);
  }
  initializeMaps(reportsElement);
}

function renderAudit(actions) {
  auditLog.replaceChildren();
  for (const action of actions) {
    const entry = document.createElement('li');
    entry.textContent = `${new Date(action.createdAt).toLocaleString()} — ${action.action} — ${action.dispatcherId}`;
    auditLog.append(entry);
  }
  auditPanel.classList.remove('hidden');
}

function renderAgencyUsers(users) {
  agencyUsersElement.replaceChildren();
  for (const user of users) {
    const row = document.createElement('tr');
    const values = [
      user.agencyName,
      user.username,
      user.role,
      user.enabled ? (user.agencyEnabled ? 'Active' : 'Agency disabled') : 'Disabled',
      new Date(user.createdAt).toLocaleString(),
    ];
    for (const value of values) {
      const cell = document.createElement('td');
      cell.textContent = String(value ?? '');
      row.append(cell);
    }
    agencyUsersElement.append(row);
  }
}

async function loadPlatformAdmin() {
  platformStatusElement.textContent = 'Loading agencies and user directory…';
  try {
    const [agencies, users] = await Promise.all([
      api('/api/platform/agencies'),
      api('/api/platform/agency-users'),
    ]);
    agencySelect.replaceChildren();
    for (const agency of agencies.filter((item) => item.enabled)) {
      const option = document.createElement('option');
      option.value = agency.id;
      option.textContent = `${agency.name} — ${agency.state}${agency.lga ? `, ${agency.lga}` : ''}`;
      agencySelect.append(option);
    }
    agencySelect.disabled = agencySelect.options.length === 0;
    document.querySelector('#create-agency-user').disabled = agencySelect.disabled;
    renderAgencyUsers(users);
    platformStatusElement.textContent = agencySelect.disabled
      ? 'No enabled agencies are available for new users.'
      : `Loaded ${users.length} agency user${users.length === 1 ? '' : 's'}.`;
  } catch (error) {
    platformStatusElement.textContent = `Could not load platform data: ${error.message}`;
  }
}

function mediaStateText(state) {
    if (state.status === 'pending') return 'Waiting for the person on the device to approve or decline.';
    if (state.status === 'accepted') {
      return state.connected ? 'Connected to the live camera and microphone.' : 'Device approved. Connect to view the live feed.';
    }
    if (state.status === 'declined') return 'The person on the device declined this request.';
    if (state.status === 'expired') return 'This request expired before the device responded.';
    if (state.status === 'stopped') return 'Live media has been stopped.';
    return 'Live media status unavailable.';
  }

function setMediaRequestButton(alertId, queued) {
    const button = [...alertsElement.querySelectorAll('button[data-action="media-token"]')]
      .find((item) => item.dataset.id === alertId);
    if (!button) return;
    button.disabled = queued;
    button.textContent = queued ? 'Request queued for device' : 'Request mic/camera access';
  }

function renderMediaSessions() {
    mediaPanel.classList.toggle('hidden', mediaSessions.size === 0);
    mediaSessionsElement.replaceChildren();
    for (const state of mediaSessions.values()) {
      const card = document.createElement('article');
      card.className = 'media-session';
      const title = document.createElement('h3');
      title.textContent = `Alert ${state.alertId}`;
      const status = document.createElement('p');
      status.className = 'media-session-status';
      status.textContent = state.error || mediaStateText(state);
      const actions = document.createElement('div');
      actions.className = 'actions';
      const connect = document.createElement('button');
      connect.type = 'button';
      connect.textContent = state.connecting ? 'Connecting…' : state.connected ? 'Connected' : 'Connect to live feed';
      connect.disabled = state.status !== 'accepted' || state.connected || state.connecting;
      connect.dataset.mediaAction = 'connect';
      connect.dataset.alertId = state.alertId;
      connect.dataset.requestId = state.requestId;
      const stop = document.createElement('button');
      stop.type = 'button';
      stop.className = 'secondary';
      stop.textContent = 'Stop live media';
      stop.disabled = !['accepted', 'pending'].includes(state.status) || state.stopping;
      stop.dataset.mediaAction = 'stop';
      stop.dataset.alertId = state.alertId;
      stop.dataset.requestId = state.requestId;
      actions.append(connect, stop);
      const video = state.videoElement || document.createElement('video');
      video.autoplay = true;
      video.playsInline = true;
      video.controls = true;
      state.videoElement = video;
      const audio = state.audioElement || document.createElement('audio');
      audio.autoplay = true;
      audio.controls = true;
      state.audioElement = audio;
      card.append(title, status, actions, video, audio);
      mediaSessionsElement.append(card);
    }
  }

function attachMediaTrack(state, track) {
    const element = track.kind === 'video' ? state.videoElement : state.audioElement;
    if (!element) return;
    track.detach();
    track.attach(element);
    if (track.kind === 'audio') {
      void element.play().catch(() => {
        state.error = 'Audio playback is blocked. Use the audio controls to start playback.';
        renderMediaSessions();
      });
    }
  }

function attachSubscribedTracks(state) {
    if (!state.room) return;
    for (const participant of state.room.remoteParticipants.values()) {
      for (const publication of participant.trackPublications.values()) {
        if (publication.track) attachMediaTrack(state, publication.track);
      }
    }
  }

async function disconnectMedia(state) {
    if (state.room) {
      state.room.removeAllListeners();
      state.room.disconnect();
      state.room = null;
    }
    state.connected = false;
    state.connecting = false;
    if (state.videoElement) state.videoElement.srcObject = null;
    if (state.audioElement) state.audioElement.srcObject = null;
  }

async function refreshMediaSessions() {
    if (!currentPrincipal) return;
    const acceptedAlerts = currentAlerts.filter((alert) => alert.acceptedAt);
    const activeIds = new Set(acceptedAlerts.map((alert) => alert.id));
    for (const [alertId, state] of mediaSessions) {
      if (!activeIds.has(alertId)) {
        await disconnectMedia(state);
        mediaSessions.delete(alertId);
      }
    }
    for (const alert of acceptedAlerts) {
      try {
        const { request } = await api(`/api/alerts/${encodeURIComponent(alert.id)}/media-request`);
        let state = mediaSessions.get(alert.id);
        if (!request) {
          if (state) {
            await disconnectMedia(state);
            mediaSessions.delete(alert.id);
          }
          setMediaRequestButton(alert.id, false);
          continue;
        }
        if (!state || state.requestId !== request.requestId) {
          if (state) await disconnectMedia(state);
          state = { alertId: alert.id, requestId: request.requestId };
          mediaSessions.set(alert.id, state);
        }
        state.status = request.status;
        if (request.status === 'stopped' || request.status === 'declined'
            || request.status === 'expired') {
          await disconnectMedia(state);
          setMediaRequestButton(alert.id, false);
        } else {
          setMediaRequestButton(alert.id, true);
        }
      } catch (error) {
        if (error.message !== 'not_found' && error.message !== 'alert_not_accepted') {
          console.error('Unable to refresh live media status:', error);
        }
      }
    }
    renderMediaSessions();
  }

async function connectMedia(state) {
    state.connecting = true;
    state.error = '';
    renderMediaSessions();
    try {
      const { serverUrl, token } = await api(
        `/api/alerts/${encodeURIComponent(state.alertId)}/media-session`,
        { method: 'POST', body: JSON.stringify({ requestId: state.requestId }) },
      );
      const room = new Room();
      state.room = room;
      room.on(RoomEvent.TrackSubscribed, (track) => attachMediaTrack(state, track));
      room.on(RoomEvent.TrackUnsubscribed, (track) => track.detach());
      room.on(RoomEvent.Disconnected, () => {
        state.room = null;
        state.connected = false;
        state.connecting = false;
        if (state.videoElement) state.videoElement.srcObject = null;
        if (state.audioElement) state.audioElement.srcObject = null;
        renderMediaSessions();
      });
      await room.connect(serverUrl, token);
      state.connected = true;
      state.connecting = false;
      attachSubscribedTracks(state);
    } catch (error) {
      await disconnectMedia(state);
      state.error = `Could not connect to live media: ${error.message}`;
    }
    renderMediaSessions();
  }

async function stopMedia(state) {
    state.stopping = true;
    renderMediaSessions();
    try {
      await api(`/api/alerts/${encodeURIComponent(state.alertId)}/media-request/stop`, {
        method: 'POST',
        body: JSON.stringify({ requestId: state.requestId }),
      });
      state.status = 'stopped';
      state.error = '';
      await disconnectMedia(state);
    } catch (error) {
      state.error = `Could not stop live media: ${error.message}`;
    } finally {
      state.stopping = false;
      renderMediaSessions();
    }
}

async function refreshAlerts() {
  const principal = currentPrincipal;
  if (!principal) return;
  try {
    const alerts = await api('/api/alerts');
    if (currentPrincipal !== principal) return;
    renderAlerts(alerts);
    connectionElement.textContent = 'Live';
  } catch (error) {
    if (currentPrincipal !== principal) return;
    if (error.message === 'unauthenticated') showLogin();
    connectionElement.textContent = 'Reconnecting';
  }
}

async function refreshReports() {
  const principal = currentPrincipal;
  if (!principal) return;
  try {
    const reports = await api('/api/reports');
    if (currentPrincipal !== principal) return;
    renderReports(reports);
    reportsStatusElement.textContent = 'Review queue updated';
  } catch (error) {
    if (currentPrincipal !== principal) return;
    if (error.message === 'unauthenticated') showLogin();
    reportsStatusElement.textContent = 'Review queue unavailable';
  }
}

async function refreshQueues() {
  await refreshAlerts();
  void refreshReports();
  void refreshMediaSessions();
}

function showLogin() {
  loginPanel.classList.remove('hidden');
  dashboardPanel.classList.add('hidden');
  platformPanel.classList.add('hidden');
  logoutButton.classList.add('hidden');
  enableSoundButton.classList.add('hidden');
  provisionedMfa.classList.add('hidden');
  provisionedMfaSecret.textContent = '';
  provisionedMfaUri.removeAttribute('href');
  provisionedMfaUri.textContent = 'Authenticator setup URI';
  currentPrincipal = null;
  for (const state of mediaSessions.values()) void disconnectMedia(state);
  mediaSessions.clear();
  renderMediaSessions();
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = undefined;
  if (eventStream) eventStream.close();
  eventStream = undefined;
  clearMaps(alertsElement);
  alertsElement.replaceChildren();
  emptyElement.classList.remove('hidden');
  currentAlerts = [];
  currentAlertsSnapshot = undefined;
  acknowledgedAlertIds.clear();
  clearMaps(reportsElement);
  reportsElement.replaceChildren();
  reportsEmptyElement.classList.remove('hidden');
  reportsStatusElement.textContent = '';
  currentReportsSnapshot = undefined;
  if (alarmTimer) clearInterval(alarmTimer);
  alarmTimer = null;
  if (elapsedTimer) clearInterval(elapsedTimer);
  elapsedTimer = null;
  alarmElement.classList.add('hidden');
}

function showDashboard(principal) {
  currentPrincipal = principal;
  loginPanel.classList.add('hidden');
  logoutButton.classList.remove('hidden');
  if (principal.role === 'superadmin') {
    dashboardPanel.classList.add('hidden');
    platformPanel.classList.remove('hidden');
    enableSoundButton.classList.add('hidden');
    platformAccountLabel.textContent = principal.displayName
      ? `Signed in: ${principal.displayName}${principal.email ? ` · ${principal.email}` : ''}`
      : 'Signed in: platform superadmin';
    void loadPlatformAdmin();
    return;
  }
  platformPanel.classList.add('hidden');
  dashboardPanel.classList.remove('hidden');
  enableSoundButton.classList.remove('hidden');
  document.querySelector('#agency-label').textContent = `Signed in: ${principal.agencyId} · ${principal.role}`;
  refreshQueues();
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = setInterval(refreshQueues, 5000);
  if (elapsedTimer) clearInterval(elapsedTimer);
  elapsedTimer = setInterval(updateElapsed, 1000);
  const events = new EventSource('/api/events');
  eventStream = events;
  events.onopen = () => { connectionElement.textContent = 'Live'; };
  events.onmessage = () => { refreshQueues(); };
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

agencyUserForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const submitButton = document.querySelector('#create-agency-user');
  submitButton.disabled = true;
  platformStatusElement.textContent = 'Creating agency user…';
  provisionedMfa.classList.add('hidden');
  try {
    const user = await api('/api/platform/agency-users', {
      method: 'POST',
      body: JSON.stringify(Object.fromEntries(new FormData(agencyUserForm))),
    });
    provisionedMfaSecret.textContent = user.totpSecret;
    provisionedMfaUri.href = user.otpauthUri;
    provisionedMfaUri.textContent = user.otpauthUri;
    provisionedMfa.classList.remove('hidden');
    agencyUserForm.reset();
    await loadPlatformAdmin();
    platformStatusElement.textContent = `Created ${user.username} for ${user.agencyName} (${user.role}).`;
  } catch (error) {
    platformStatusElement.textContent = `Could not create agency user: ${error.message}`;
  } finally {
    submitButton.disabled = agencySelect.disabled;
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
  try {
    await Promise.all([...mediaSessions.values()].map((state) => stopMedia(state)));
    await api('/api/logout', { method: 'POST', body: '{}' });
  } finally {
    showLogin();
  }
});

alertsElement.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  button.disabled = true;
  try {
    const action = button.dataset.action;
    if (action === 'audit') {
      renderAudit(await api(`/api/audit/${encodeURIComponent(button.dataset.id)}`));
      button.disabled = false;
      return;
    }
    const result = await api(`/api/alerts/${encodeURIComponent(button.dataset.id)}/${action}`, {
      method: 'POST',
      body: JSON.stringify(action === 'close' ? { outcome: 'resolved' } : {}),
    });
    if (action === 'media-token') {
      button.textContent = 'Request queued for device';
      alertActionStatusElement.textContent = result.requestId
        ? 'Mic/camera request sent. The phone will ask for explicit consent before any media is shared.'
        : 'Mic/camera request was not queued.';
    }
    await refreshAlerts();
    void refreshMediaSessions();
  } catch (error) {
    button.disabled = false;
    if (button.dataset.action === 'media-token') {
      button.textContent = 'Request mic/camera access';
      alertActionStatusElement.textContent = `Mic/camera request failed: ${error.message}`;
    }
  }
});

mediaSessionsElement.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-media-action]');
  if (!button) return;
  const state = mediaSessions.get(button.dataset.alertId);
  if (!state || state.requestId !== button.dataset.requestId) return;
  if (button.dataset.mediaAction === 'connect') await connectMedia(state);
  if (button.dataset.mediaAction === 'stop') await stopMedia(state);
});

api('/api/session').then(({ principal }) => showDashboard(principal)).catch(showLogin);
