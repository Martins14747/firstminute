import { Room, RoomEvent, createLocalTracks } from 'livekit-client';

const API = window.FIRSTMINUTE_CONFIG.alertApiUrl.replace(/\/+$/, '');
const DB_NAME = 'firstminute-device';
const DB_STORE = 'identity';
const ACTIVE_ALERT_KEY = 'firstminute_active_alert';
const contactsElement = document.querySelector('#contacts');
const addContactButton = document.querySelector('#add-contact');
const setupForm = document.querySelector('#setup-form');
const setupStatus = document.querySelector('#setup-status');
const reportForm = document.querySelector('#report-form');
const reportStatus = document.querySelector('#report-status');
const setupPanel = document.querySelector('#setup');
const sosPanel = document.querySelector('#sos-panel');
const alertStatus = document.querySelector('#alert-status');
const cancelPanel = document.querySelector('#cancel-panel');
const cancelPinInput = document.querySelector('#cancel-pin');
const editSetupButton = document.querySelector('#edit-setup');
const mediaConsentPanel = document.querySelector('#media-consent');
const mediaConsentMessage = document.querySelector('#media-consent-message');
const allowMediaButton = document.querySelector('#allow-media');
const declineMediaButton = document.querySelector('#decline-media');
const stopMediaButton = document.querySelector('#stop-media');
const backgroundSettingsButton = document.querySelector('#background-settings');
let identity;
let activeAlertId = sessionStorage.getItem(ACTIVE_ALERT_KEY);
let triggering = false;
let deviceSetupReady = false;
let setupConsented = false;
let hardwareTriggerQueued = false;
let locationWatchId;
let pendingReportIdempotencyKey;
let mediaRequestTimer;
let lastMediaRequestId = sessionStorage.getItem('firstminute_media_request_seen');
let mediaRoom;
let currentMediaRequestId;
let mediaStarting = false;
let mediaStartAttempt = 0;
let pendingNativeMediaDecision;
let processingNativeMediaDecision = false;
let pendingMediaTracks = [];

function startNativeMediaCapture() {
  const bridge = window.AndroidFirstMinute;
  if (!bridge) return;
  if (typeof bridge.startLiveMediaCapture !== 'function'
      || bridge.startLiveMediaCapture() !== true) {
    throw new Error(
      'Android could not enable screen-off sharing. Start sharing with FirstMinute open and unlocked, and enable its notifications.',
    );
  }
}

function stopNativeMediaCapture() {
  window.AndroidFirstMinute?.stopLiveMediaCapture?.();
}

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

function stopLocationWatch() {
  if (locationWatchId !== undefined) {
    navigator.geolocation.clearWatch(locationWatchId);
    locationWatchId = undefined;
  }
}

function requestCurrentPosition(options) {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, options);
  });
}

function startLocationWatch(alertId, state, lga) {
  stopLocationWatch();
  if (!navigator.geolocation?.watchPosition) return;
  locationWatchId = navigator.geolocation.watchPosition(({ coords }) => {
    void signedRequest(`/v1/device/alerts/${alertId}/location`, {
      lat: coords.latitude,
      lng: coords.longitude,
      state,
      lga,
    }).catch(() => {
      alertStatus.textContent = 'Live location update unavailable. If in immediate danger, call 112.';
    });
  }, () => {
    alertStatus.textContent = 'Live location unavailable. If in immediate danger, call 112.';
  }, { enableHighAccuracy: true, maximumAge: 5000 });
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
  row.querySelector('.remove-contact').addEventListener('click', () => {
    row.remove();
    addContactButton.disabled = contactsElement.children.length >= 5;
  });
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
    await registerDevice();
    await signedRequest('/v1/device/setup', {
      consent: true,
      state: form.get('state').trim(),
      lga: form.get('lga').trim(),
      contacts,
      pin: form.get('pin'),
      duressPin: form.get('duressPin'),
    });
    setupConsented = true;
    setupStatus.textContent = 'Consent saved. Your setup is ready.';
    setupForm.classList.add('hidden');
    sosPanel.classList.remove('hidden');
    editSetupButton.classList.remove('hidden');
  } catch (error) {
    setupStatus.textContent = error.message;
  }
});

reportForm.addEventListener('input', () => {
  pendingReportIdempotencyKey = undefined;
});

reportForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  reportStatus.textContent = 'Requesting your current location…';
  const form = new FormData(reportForm);
  const state = form.get('state').trim();
  const lga = form.get('lga').trim();
  try {
    if (!window.isSecureContext) {
      throw new Error('Location permission requires HTTPS on your phone. An HTTP LAN address cannot request location.');
    }
    if (!navigator.geolocation?.getCurrentPosition) {
      throw new Error('Location is unavailable in this browser.');
    }
    let position;
    try {
      position = await requestCurrentPosition({
        enableHighAccuracy: true,
        timeout: 15_000,
        maximumAge: 0,
      });
    } catch (error) {
      if (error.code !== 3) throw error;
      reportStatus.textContent = 'GPS is taking longer than expected; trying network-based location…';
      position = await requestCurrentPosition({
        enableHighAccuracy: false,
        timeout: 30_000,
        maximumAge: 0,
      });
    }
    const { coords } = position;
    const location = {
      lat: coords.latitude,
      lng: coords.longitude,
      accuracyMeters: coords.accuracy,
    };
    if (!pendingReportIdempotencyKey) {
      pendingReportIdempotencyKey = crypto.randomUUID();
    }
    const report = await signedRequest('/v1/reports', {
      consent: true,
      description: form.get('description').trim(),
      location: { ...location, state, lga },
      idempotencyKey: pendingReportIdempotencyKey,
    });
    pendingReportIdempotencyKey = undefined;
    if (report.routed) {
      reportForm.elements.description.value = '';
      reportForm.elements.consent.checked = false;
      reportStatus.textContent = 'Report submitted for agency review. No emergency dispatch, contact notification, or alarm was triggered.';
    } else {
      reportStatus.textContent = 'Report not sent or stored because no security agency matches this area. If anyone is in immediate danger, call 112.';
    }
  } catch (error) {
    reportStatus.textContent = error.code === 1
      ? 'Location permission is needed to submit this report. Nothing was sent.'
      : error.code === 3
        ? 'Location request timed out. Turn on device Location and retry outdoors or near a window. Nothing was sent.'
      : `Report not sent: ${error.message}`;
  }
});

async function checkMediaRequest(alertId) {
  try {
    const result = await signedRequest(
      `/v1/device/alerts/${alertId}/media-request`, null, 'GET',
    );
    const request = result.request;
    syncNativeMediaRequestAccess(alertId, result.alertActive, request);
    if (!result.alertActive) {
      mediaConsentPanel.classList.add('hidden');
      await stopLiveMedia(false);
      currentMediaRequestId = null;
      return;
    }
    if (!request) {
      mediaConsentPanel.classList.add('hidden');
      if (mediaRoom) await stopLiveMedia(false);
      currentMediaRequestId = null;
      return;
    }
    const changedRequest = request.requestId !== currentMediaRequestId;
    currentMediaRequestId = request.requestId;
    if (request.status === 'pending') {
      mediaConsentPanel.classList.remove('hidden');
      allowMediaButton.classList.remove('hidden');
      declineMediaButton.classList.remove('hidden');
      stopMediaButton.classList.add('hidden');
      if (changedRequest) {
        mediaConsentMessage.textContent = 'Your assigned agency requested live media. If you allow, camera and microphone access will be requested. Sharing continues with the screen off; Android shows an ongoing notification and camera/microphone indicators. This uses extra battery.';
      }
      if (request.requestId !== lastMediaRequestId) {
        lastMediaRequestId = request.requestId;
        sessionStorage.setItem('firstminute_media_request_seen', request.requestId);
      }
    } else if (request.status === 'accepted' && (mediaRoom || mediaStarting)) {
      mediaConsentPanel.classList.remove('hidden');
      allowMediaButton.classList.add('hidden');
      declineMediaButton.classList.add('hidden');
      stopMediaButton.classList.remove('hidden');
      mediaConsentMessage.textContent = 'Live camera and microphone are being shared with your assigned agency, including with the screen off. Android shows an ongoing notification and camera/microphone indicators. Tap Stop sharing at any time.';
    } else if (request.status === 'accepted') {
      mediaConsentPanel.classList.remove('hidden');
      allowMediaButton.classList.add('hidden');
      declineMediaButton.classList.add('hidden');
      stopMediaButton.classList.remove('hidden');
      mediaConsentMessage.textContent = 'You approved this request, but the live stream is not connected. Tap Stop sharing to end the approval.';
    } else {
      mediaConsentPanel.classList.add('hidden');
      if (mediaRoom) await stopLiveMedia(false);
    }
  } catch (error) {
    alertStatus.textContent = `Could not check for agency media requests: ${error.message}`;
  }
}

async function respondToMediaRequest(decision) {
  const alertId = activeAlertId;
  const requestId = currentMediaRequestId;
  if (!alertId || !requestId) return;
  allowMediaButton.disabled = true;
  declineMediaButton.disabled = true;
  try {
    if (decision === 'declined') {
      await signedRequest(
        `/v1/device/alerts/${alertId}/media-request/${requestId}/respond`,
        { decision: 'declined' },
      );
      mediaConsentPanel.classList.add('hidden');
      alertStatus.textContent = 'You declined the live camera and microphone request.';
      return;
    }

    mediaStarting = true;
    mediaConsentMessage.textContent = 'Requesting camera and microphone permission…';
    const attempt = ++mediaStartAttempt;
    const tracks = await createLocalTracks({ audio: true, video: true });
    if (attempt !== mediaStartAttempt) {
      tracks.forEach((track) => track.stop());
      return;
    }
    pendingMediaTracks = tracks;
    let response;
    let room;
    try {
      startNativeMediaCapture();
      response = await signedRequest(
        `/v1/device/alerts/${alertId}/media-request/${requestId}/respond`,
        { decision: 'accepted' },
      );
      if (attempt !== mediaStartAttempt) {
        tracks.forEach((track) => track.stop());
        return;
      }
      room = new Room();
      room.on(RoomEvent.Disconnected, () => {
        if (mediaRoom !== room) return;
        mediaRoom = undefined;
        for (const publication of room.localParticipant.trackPublications.values()) {
          publication.track?.stop();
        }
        alertStatus.textContent = 'Live media disconnected. Camera and microphone were stopped.';
        void stopLiveMedia(false);
      });
      await room.connect(response.serverUrl, response.token);
      for (const track of tracks) await room.localParticipant.publishTrack(track);
      if (attempt !== mediaStartAttempt) {
        room.disconnect();
        tracks.forEach((track) => track.stop());
        return;
      }
      mediaRoom = room;
      mediaStarting = false;
      pendingMediaTracks = [];
    } catch (error) {
      room?.disconnect();
      stopNativeMediaCapture();
      mediaStarting = false;
      pendingMediaTracks = [];
      tracks.forEach((track) => track.stop());
      if (response?.accepted) {
        await signedRequest(
          `/v1/device/alerts/${alertId}/media-request/${requestId}/stop`, {},
        ).catch((stopError) => {
          alertStatus.textContent = `Live media failed to start, and the stop request could not be sent: ${stopError.message}`;
        });
      }
      throw error;
    }
    mediaConsentPanel.classList.remove('hidden');
    mediaConsentMessage.textContent = 'Live camera and microphone are being shared with your assigned agency, including with the screen off. Android shows an ongoing notification and camera/microphone indicators. Tap Stop sharing at any time.';
    allowMediaButton.classList.add('hidden');
    declineMediaButton.classList.add('hidden');
    stopMediaButton.classList.remove('hidden');
    alertStatus.textContent = 'Live media started after your approval.';
  } catch (error) {
    mediaConsentMessage.textContent = `Live media did not start: ${error.message}. Your camera and microphone are not being shared.`;
  } finally {
    mediaStarting = false;
    allowMediaButton.disabled = false;
    declineMediaButton.disabled = false;
  }
}

async function processPendingNativeMediaDecision() {
  if (!deviceSetupReady || !pendingNativeMediaDecision || processingNativeMediaDecision) return;
  if (!setupConsented) {
    pendingNativeMediaDecision = undefined;
    alertStatus.textContent = 'Complete emergency setup before responding to an agency request.';
    return;
  }
  const pending = pendingNativeMediaDecision;
  processingNativeMediaDecision = true;
  try {
    const result = await signedRequest(
      `/v1/device/alerts/${pending.alertId}/media-request`, null, 'GET',
    );
    if (!result.alertActive
        || result.request?.requestId !== pending.requestId
        || result.request.status !== 'pending') {
      pendingNativeMediaDecision = undefined;
      alertStatus.textContent = 'This agency media request is no longer active.';
      await checkMediaRequest(pending.alertId);
      return;
    }
    activeAlertId = pending.alertId;
    currentMediaRequestId = pending.requestId;
    pendingNativeMediaDecision = undefined;
    await respondToMediaRequest(pending.decision);
  } catch (error) {
    pendingNativeMediaDecision = undefined;
    alertStatus.textContent = `Could not verify the agency media request: ${error.message}`;
  } finally {
    processingNativeMediaDecision = false;
  }
}

async function stopLiveMedia(notify = true) {
  mediaStartAttempt += 1;
  mediaStarting = false;
  pendingMediaTracks.forEach((track) => track.stop());
  pendingMediaTracks = [];
  if (mediaRoom) {
    const room = mediaRoom;
    mediaRoom = undefined;
    for (const publication of room.localParticipant.trackPublications.values()) {
      publication.track?.stop();
    }
    room.disconnect();
  }
  stopNativeMediaCapture();
  mediaConsentPanel.classList.add('hidden');
  if (notify && activeAlertId && currentMediaRequestId) {
    await signedRequest(
      `/v1/device/alerts/${activeAlertId}/media-request/${currentMediaRequestId}/stop`, {},
    );
  }
}

allowMediaButton.addEventListener('click', () => void respondToMediaRequest('accepted'));
declineMediaButton.addEventListener('click', () => void respondToMediaRequest('declined'));
stopMediaButton.addEventListener('click', async () => {
  try {
    await stopLiveMedia();
    alertStatus.textContent = 'Live media stopped.';
  } catch (error) {
    alertStatus.textContent = `Live media stopped on this device, but the agency could not be notified: ${error.message}`;
  }
});

backgroundSettingsButton.addEventListener('click', () => {
  if (window.AndroidFirstMinute?.openBackgroundSettings) {
    window.AndroidFirstMinute.openBackgroundSettings();
  } else {
    alertStatus.textContent = 'Open Android app settings and allow background location and unrestricted battery use.';
  }
});

function startMediaRequestPolling(alertId) {
  if (mediaRequestTimer) clearInterval(mediaRequestTimer);
  void checkMediaRequest(alertId);
  mediaRequestTimer = setInterval(() => {
    if (activeAlertId === alertId) void checkMediaRequest(alertId);
  }, 5_000);
}

function syncNativeMediaRequestAccess(alertId, alertActive, request) {
  const bridge = window.AndroidFirstMinute;
  if (!bridge) return;
  if (alertActive && request?.status === 'pending') {
    bridge.showMediaRequestAccess?.(alertId, request.requestId);
  } else {
    bridge.clearMediaRequestAccess?.();
  }
}

async function createAlert() {
  if (triggering) return;
  triggering = true;
  alertStatus.textContent = 'Requesting current location and distress permissions…';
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
      tapCount: 3,
      location: { ...location, state, lga },
      idempotencyKey: crypto.randomUUID(),
    });
    activeAlertId = alert.id;
    sessionStorage.setItem(ACTIVE_ALERT_KEY, activeAlertId);
    cancelPanel.classList.remove('hidden');
    startLocationWatch(alert.id, state, lga);
    startMediaRequestPolling(alert.id);
    alertStatus.textContent = `${alert.type.toUpperCase()} alert active. Location sent to the routed agencies.`;
    if (window.AndroidFirstMinute?.sendEmergencySms) {
      window.AndroidFirstMinute.sendEmergencySms(JSON.stringify({
        alertId: alert.id,
        lat: location.lat,
        lng: location.lng,
        contacts: collectContacts(),
      }));
    }
  } catch (error) {
    alertStatus.textContent = error.code === 1
      ? 'Location permission is needed to create an alert. If in immediate danger, call 112.'
      : `Alert not created: ${error.message}. If in immediate danger, call 112.`;
  } finally {
    triggering = false;
  }

}

const sosButton = document.querySelector('#sos');
const tapCountElement = document.querySelector('#tap-count');
let sosTapCount = 0;
let sosTapTimer;

sosButton.addEventListener('click', () => {
  if (triggering) return;
  if (sosTapCount === 0) {
    sosTapTimer = setTimeout(() => {
      sosTapCount = 0;
      tapCountElement.textContent = 'Taps: 0 / 3';
      alertStatus.textContent = 'No alert sent. Tap SOS 3 times within 6 seconds.';
    }, 6000);
  }
  sosTapCount += 1;
  tapCountElement.textContent = `Taps: ${sosTapCount} / 3`;
  if (sosTapCount === 3) {
    clearTimeout(sosTapTimer);
    sosTapCount = 0;
    tapCountElement.textContent = 'Trigger accepted';
    void createAlert();
  }
});


window.FirstMinuteHardware = Object.freeze({
  openMediaRequest: (alertId, requestId, decision) => {
    if (typeof alertId !== 'string' || !alertId) return false;
    activeAlertId = alertId;
    sessionStorage.setItem(ACTIVE_ALERT_KEY, activeAlertId);
    cancelPanel.classList.remove('hidden');
    if (typeof requestId === 'string' && requestId) currentMediaRequestId = requestId;
    if ((decision === 'accepted' || decision === 'declined')
        && typeof requestId === 'string' && requestId) {
      pendingNativeMediaDecision = { alertId, requestId, decision };
    }
    if (deviceSetupReady && setupConsented) {
      startMediaRequestPolling(alertId);
      if (pendingNativeMediaDecision) void processPendingNativeMediaDecision();
    }
    return true;
  },
  stopLiveMediaFromAndroid: () => {
    stopMediaButton.click();
    return true;
  },
  triggerSecurityAlert: () => {
    if (triggering || hardwareTriggerQueued) return true;
    if (!deviceSetupReady) {
      hardwareTriggerQueued = true;
      alertStatus.textContent = 'Preparing emergency setup…';
      return true;
    }
    if (!setupConsented) {
      alertStatus.textContent = 'Complete emergency setup before using the hardware SOS trigger.';
      return false;
    }
    void createAlert();
    return true;
  },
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
    alertStatus.textContent = 'Alert cancelled.';
    stopLocationWatch();
    activeAlertId = null;
    sessionStorage.removeItem(ACTIVE_ALERT_KEY);
    if (mediaRequestTimer) clearInterval(mediaRequestTimer);
    mediaRequestTimer = undefined;
    await stopLiveMedia(false);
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
    setupConsented = true;
    setupForm.querySelector('[name="state"]').value = setupResult.state || '';
    setupForm.querySelector('[name="lga"]').value = setupResult.lga || '';
    reportForm.querySelector('[name="state"]').value = setupResult.state || '';
    reportForm.querySelector('[name="lga"]').value = setupResult.lga || '';
    contactsElement.replaceChildren();
    setupResult.contacts.forEach(addContactRow);
    sosPanel.classList.remove('hidden');
    setupStatus.textContent = 'Consent is saved. You can edit contacts and details.';
    editSetupButton.classList.remove('hidden');
    setupForm.classList.add('hidden');
    if (activeAlertId) cancelPanel.classList.remove('hidden');
    if (activeAlertId) startLocationWatch(activeAlertId, setupResult.state, setupResult.lga);
    if (activeAlertId) startMediaRequestPolling(activeAlertId);
  }
  deviceSetupReady = true;
  if (pendingNativeMediaDecision) void processPendingNativeMediaDecision();
  if (hardwareTriggerQueued) {
    hardwareTriggerQueued = false;
    if (setupConsented) void createAlert();
    else alertStatus.textContent = 'Complete emergency setup before using the hardware SOS trigger.';
  }
} catch {
  deviceSetupReady = true;
  hardwareTriggerQueued = false;
  alertStatus.textContent = 'SOS not sent: device setup is unavailable. Check your connection and try again.';
  setupStatus.textContent = 'Device registration unavailable. Emergency guidance and 112 remain available.';
}
