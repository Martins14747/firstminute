import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));

test('dashboard renders Google Maps reports and alerts, elapsed timers, and a persistent alarm', async () => {
  const [html, script, style] = await Promise.all([
    readFile(path.join(PUBLIC, 'index.html'), 'utf8'),
    readFile(path.join(PUBLIC, 'dashboard.js'), 'utf8'),
    readFile(path.join(PUBLIC, 'style.css'), 'utf8'),
  ]);
  assert.doesNotMatch(html, /maplibre/);
  assert.match(html, /id="acknowledge-alarm"/);
  assert.match(html, /id="reports"/);
  assert.match(html, /id="media-panel"/);
  assert.match(html, /device explicitly approves/);
  assert.match(html, /Informational review queue only/);
  assert.match(script, /api\('\/api\/maps-config'\)/);
  assert.match(script, /maps\.googleapis\.com\/maps\/api\/js/);
  assert.match(script, /new googleMaps\.Map/);
  assert.match(script, /instance\.marker\.setMap\(null\)/);
  assert.match(script, /google\.maps\.event\.clearInstanceListeners/);
  assert.doesNotMatch(script, /\bmap\.remove\(\)/);
  assert.match(script, /Map unavailable\. Reported coordinates are listed below\./);
  assert.match(script, /Device-reported GPS accuracy: about/);
  assert.match(script, /setInterval\(updateElapsed/);
  assert.match(script, /setInterval\(playAlarm/);
  assert.match(script, /acknowledgedAlertIds/);
  assert.match(script, /media-session/);
  assert.match(script, /connectMedia/);
  assert.match(script, /Cancelled by user/);
  assert.match(script, /Stale — supervisor review/);
  assert.match(script, /acceptedAt/);
  assert.match(script, /api\('\/api\/reports'\)/);
  assert.match(script, /if \(currentPrincipal !== principal\) return;/);
  assert.match(script, /currentReportsSnapshot = undefined;/);
  assert.match(script, /currentAlertsSnapshot = undefined;/);
  const reportRenderer = script.slice(
    script.indexOf('function renderReports'),
    script.indexOf('function renderAudit'),
  );
  assert.doesNotMatch(reportRenderer, /alarmElement|playAlarm|alertsElement/);
  assert.match(style, /@keyframes flash/);
});

test('superadmin directory shows cross-agency metadata without stored authentication secrets', async () => {
  const [html, script] = await Promise.all([
    readFile(path.join(PUBLIC, 'index.html'), 'utf8'),
    readFile(path.join(PUBLIC, 'dashboard.js'), 'utf8'),
  ]);
  assert.match(html, /id="platform-panel"/);
  assert.match(html, /id="platform-account-label"/);
  assert.match(html, /Username or email/);
  assert.match(html, /id="agency-user-form"/);
  assert.match(html, /id="agency-users"/);
  assert.match(html, /Passwords and authenticator secrets are never displayed/);
  assert.match(script, /principal\.role === 'superadmin'/);
  assert.match(script, /principal\.displayName/);
  assert.match(script, /api\('\/api\/platform\/agencies'\)/);
  assert.match(script, /api\('\/api\/platform\/agency-users'\)/);
  assert.match(script, /provisionedMfaSecret\.textContent = user\.totpSecret/);
  const renderer = script.slice(
    script.indexOf('function renderAgencyUsers'),
    script.indexOf('async function loadPlatformAdmin'),
  );
  assert.match(renderer, /user\.agencyName/);
  assert.match(renderer, /user\.createdAt/);
  assert.doesNotMatch(renderer, /password|totp|secret/i);
});
