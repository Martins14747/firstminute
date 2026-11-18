# FirstMinute deployment guide

## Distress-service local stack

The distress workspaces are separate services; they are not the first-aid app's JSON-file store. For local development, `docker compose up` runs PostgreSQL, a separate test-only PostgreSQL database, the alert API, the agency dashboard, the device-authenticated user app, and the existing FirstMinute web app. Open `http://user.localhost:3002` for SOS, `http://dashboard.localhost:3001` for the dashboard, and `http://localhost:8787/firstminute.html` for first-aid guidance. The distinct local hostnames keep browser cookies scoped to the dashboard host. The 112 link in the user app is available before distress setup.

Compose starts Postgres, applies SQL migrations, then seeds the three local demo agency tenants. The seed requires `DEMO_PASSWORD` and `DEMO_TOTP_SECRET` and refuses `NODE_ENV=production`. The checked-in Compose defaults are intentionally local-only; do not expose these ports or values to the internet.

### Service configuration for a deployment

| Service | Required configuration |
|---|---|
| `alert-api` | `DATABASE_URL`, `AGENCY_TOKEN_SECRET`, `MEDIA_TOKEN_SECRET`, `DASHBOARD_SERVICE_KEY`, `ALLOWED_ORIGINS`, `USER_WEB_PUBLIC_URL`, `ALERT_RETENTION_MS`, and a private listener. Production startup rejects empty, short, development-default, or reused service secrets. |
| `dashboard` | `ALERT_API_URL` (private API endpoint), `DASHBOARD_SERVICE_KEY`, `DASHBOARD_SESSION_SECRET`, `DASHBOARD_PUBLIC_URL`, `USER_WEB_PUBLIC_URL`, and `DASHBOARD_ALLOWED_ORIGINS`. Production requires strong non-default secrets, HTTPS, and distinct dashboard/user origins. |
| `user-web` | `ALERT_API_URL` (browser-reachable API origin), `FIRSTMINUTE_APP_URL`, `USER_WEB_PUBLIC_URL`, and `DASHBOARD_PUBLIC_URL`. Production requires HTTPS and distinct API, user, and dashboard origins. The user-web server intentionally has no service/session secret: device private keys remain on the user's device and the browser signs its API requests. |
| `firstminute-web` | Existing app settings below, including `FIRSTMINUTE_PUBLIC_ORIGIN` and `TRUSTED_PROXIES` as applicable. Its JSON persistence remains only for the existing first-aid app's unrelated records. |

Deploy each service on its own origin, use TLS between public clients and services, restrict service-to-service network access, and use unique randomly generated secrets from a secret manager. Never reuse Compose secrets or demo accounts. The in-process pub/sub and dashboard memory sessions are single-instance prototypes; use a shared broker and durable session strategy before scaling. Configure Postgres backups, encryption, key rotation, monitoring, and restore procedures independently.

The alert API runs migrations during startup. The workspace command `npm run migrate --workspace @firstminute/alert-api` applies pending numbered migrations; `npm run seed:demo --workspace @firstminute/alert-api` is development-only. Workspace tests default to isolated `pg-mem`; to use isolated schemas in the dedicated PostgreSQL test database, start only `postgres-test`, set `ALERT_API_TEST_DATABASE_URL` to its `_test` database, and run `npm run test:postgres --workspace @firstminute/alert-api` followed by the dashboard equivalent. The helper refuses database names without a `_test` suffix and drops its per-run schema.

```powershell
docker compose up -d postgres-test
$env:ALERT_API_TEST_DATABASE_URL = 'postgres://firstminute_test:local-test-only@localhost:5433/firstminute_test'
npm run test:postgres --workspace '@firstminute/alert-api'
npm run test:postgres --workspace '@firstminute/dashboard'
Remove-Item Env:\ALERT_API_TEST_DATABASE_URL
```

## Required configuration

The Docker image and `npm start` run the compiled application from `dist/`. Use `npm run dev` for the source development server. `npm run start:source` is available for compatibility during migration. CI runs tests against both source and compiled output.

Set environment variables in the hosting platform or container; Node does not load `.env` automatically.

| Variable | Requirement |
|---|---|
| `NODE_ENV` | Set to `production` for deployment so draft guidance is withheld. Production has no draft-content override. |
| `PORT` | Set by most hosting platforms; defaults to `8787`. |
| `HOST` | Defaults to `0.0.0.0` for container hosting. |
| `FIRSTMINUTE_PUBLIC_ORIGIN` | Required in production. Set the exact canonical HTTPS origin, with no path or trailing slash. |
| `DB_DIR` | Persistent writable directory for the JSON database; defaults to `server/data`. Use a single application process with this file-backed store. |
| `TRUSTED_PROXIES` | Optional comma-separated exact IP literals of reverse proxies. Only these direct peers may supply client IPs through `X-Forwarded-For`. Leave unset for direct access. |

Optional operational settings are `LOG_LEVEL`, `LOG_FILE`, `FIRSTMINUTE_DOCJR_USE_LLM`, and `FIRSTMINUTE_REFERENCE_LOOKUP`. Production always withholds draft protocols; there is no production override. Configure AI credentials (`ZAI_BASE_URL` and `ZAI_API_KEY`, or the supported private provider config file) only when using provider-backed features. Never commit credentials or include them in logs.

## HTTPS and reverse proxy

1. Terminate TLS at a maintained reverse proxy or hosting load balancer. Redirect HTTP to HTTPS and set `FIRSTMINUTE_PUBLIC_ORIGIN` to the browser-visible HTTPS origin.
2. Keep the application listener private to the proxy where possible. Do not expose an internal listener that bypasses the proxy.
3. If client-IP rate limits must distinguish visitors, set `TRUSTED_PROXIES` to the proxy's exact source IP address(es). The app ignores `X-Forwarded-For` from any other peer.
4. Configure the trusted proxy to remove inbound client-supplied forwarding headers and set or append the actual connection IP. Do not trust a proxy that forwards an arbitrary client-provided `X-Forwarded-For` unchanged.
5. Apply network-level abuse controls to all public routes. Emergency, hospital, and health routes intentionally bypass the app's per-IP limiter to keep urgent guidance reachable; use a high, carefully monitored edge limit rather than a restrictive shared quota.
6. Confirm the browser receives the secure session cookie, same-origin CORS behavior, and security headers through the proxy.

## Back up and restore patient data

The JSON database supports one server process and is not encrypted at rest by the application.

1. Restrict `DB_DIR` to the service account. Protect backups with encryption and access controls appropriate for patient data.
2. For a consistent backup, stop the application (or use a filesystem snapshot), copy `db.json`, and restart it. Do not use `db.json.tmp` as a backup; it is only an atomic-write staging file.
3. Store backups in an access-controlled location with a defined expiry. Apply the same retention and deletion policy to backup copies.
4. To restore, stop the service, preserve a copy of the current data directory, restore the selected `db.json` into `DB_DIR`, verify ownership and permissions, then restart.
5. Check `/api/health`, confirm a known account-less browser session behaves as expected, and verify that no quarantined legacy record is exposed through incident or reminder APIs.

Incidents expire after 90 days, reminders after 30 days, and anonymous sessions after 30 days. Legacy unowned records are isolated from APIs and expire under the corresponding retention policy. A browser session is anonymous rather than an account; losing its cookie loses access to its records. `DELETE /api/me` deletes the current session's server-side incidents, reminders, and session, but cannot erase copies in backups or third-party systems.

## Verify AI provider privacy and retention

Before enabling doctor chat, reference search, or image analysis, verify the configured provider's current terms and settings:

- Whether prompts, conversation context, and images are retained, and for how long.
- Whether data is used for model training or product improvement, and how to disable that use.
- Available zero-retention controls, deletion workflows, processing region, and subprocessors.
- Whether provider support staff can access submitted content and how incidents are handled.
- Whether each feature is routed to a different provider or endpoint.

FirstMinute does not persist doctor conversations or uploaded images on its server. AI requests may nevertheless be sent to the configured provider; eligible reference lookups may send a non-urgent query to MedlinePlus. Provider-side retention is outside the application's control. The browser presents a consent notice before the first doctor message or image analysis and remembers acceptance locally. Emergency guidance and the 112 control do not require consent.

## Staging-to-production checklist

- [ ] Deploy the exact release to staging with production-like HTTPS, proxy, and persistent-storage settings.
- [ ] Confirm `FIRSTMINUTE_PUBLIC_ORIGIN`, `TRUSTED_PROXIES`, and provider credentials are correct; verify secrets are not in source control or logs.
- [ ] Keep draft protocols disabled. Confirm every intended production protocol has clinical approval and publication metadata; confirm uncleared media remains blocked.
- [ ] Test emergency guidance, 112 and hospital controls without a session and without AI-provider access.
- [ ] Test anonymous session creation, owner isolation, patient-data deletion, retention cleanup, and a backup/restore rehearsal.
- [ ] Test rate limits from multiple clients behind the configured proxy. Confirm emergency/hospital/health endpoints remain available after doctor and analyze limits are reached.
- [ ] Review provider retention/training settings and complete the privacy notice and consent flow on a real mobile browser.
- [ ] Check that logs contain operational counts and request metadata only, never prompts, names, phone numbers, or images.
- [ ] Confirm the public app uses HTTPS and the proxy cannot be bypassed.
- [ ] Roll out gradually, monitor service health and error rates, and retain a tested rollback path.
