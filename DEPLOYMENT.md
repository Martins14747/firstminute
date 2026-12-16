# FirstMinute Render deployment

The included `render.yaml` deploys only the reviewed first-aid application.
The distress API, agency dashboard, and SOS user app are not included because
their persistence, agency operations, dispatch approvals, and media controls
remain incomplete. `/sos` does not redirect to localhost and returns `503`
when no SOS service is explicitly configured.

## Render setup

1. The Blueprint selects the `deploy/production-readiness-clean` branch.
   Confirm that branch is available in the repository before applying the
   Blueprint.
2. In Render, choose **Blueprint** and connect this GitHub repository.
3. Apply `render.yaml`. It creates one `firstminute-web` Docker web service in
   Frankfurt, with one instance and `/api/health` as the health check.
4. Enter the prompted secrets (`GEMINI_API_KEY`, `ZAI_BASE_URL`, and
   `ZAI_API_KEY` if those providers are enabled). Leave `USER_WEB_URL` unset;
   this keeps unverified SOS functionality disabled.
5. Do not assume a Render hostname. After Render establishes the service
   hostname, open the service environment settings and set
   `FIRSTMINUTE_PUBLIC_ORIGIN` to the exact canonical HTTPS origin assigned to
   that service, with no path or trailing slash. Redeploy after setting it.

The service uses the Dockerfile's Node 22 production image. The paid web
service plan is required for Render persistent disks. Keep `numInstances: 1`;
the JSON database is not safe for concurrent application processes.

## Required environment

| Variable | Required value |
|---|---|
| `NODE_ENV` | `production` |
| `FIRSTMINUTE_PUBLIC_ORIGIN` | Exact canonical HTTPS origin assigned by Render; set it after the service hostname is established |
| `DB_DIR` | `/var/data` |
| `PORT` | Render sets this automatically |

Optional:

| Variable | Purpose |
|---|---|
| `TRUSTED_PROXIES` | Exact comma-separated reverse-proxy IPs; leave empty for direct access |
| `GEMINI_API_KEY` | Enables configured text and image AI features |
| `GEMINI_MODEL` | Optional compatible Gemini model name |
| `ZAI_BASE_URL` / `ZAI_API_KEY` | Optional cleared-video provider credentials |
| `FIRSTMINUTE_REFERENCE_LOOKUP` | Set `false` to disable MedlinePlus lookup |
| `LOG_LEVEL` / `LOG_FILE` | Operational logging controls |

Do not set `USER_WEB_URL` until a separately reviewed and verified SOS service
exists. It must be a canonical HTTPS origin, never a localhost URL.

## Persistent storage

The Blueprint mounts a 1 GB Render disk at `/var/data`. The application stores
its JSON database at `/var/data/db.json`. Paid Render disk infrastructure is
required. The JSON store is appropriate only for the current MVP first-aid
records; it is not encrypted at rest by the application and must not be treated
as production-grade medical storage.

Before patient data is stored in a pilot, migrate to a managed PostgreSQL
service with encryption, access control, backups, point-in-time restore,
retention enforcement, and deletion procedures. The existing alert/distress
PostgreSQL work is not complete and must not be deployed as dispatch.

## Backups and restore

1. Stop or scale the service to one instance and maintain one process.
2. Create an encrypted snapshot or copy `/var/data/db.json`.
3. Store it in an access-controlled backup location with a documented retention
   and deletion period. Render disk snapshots are not sufficient as the only
   backup.
4. To restore, stop the app, preserve the current data directory, restore
   `db.json`, verify file ownership and `0600` permissions, then start the app.
5. Call `/api/health` and verify that `database` is `ok`.

`DELETE /api/me` deletes the current anonymous session's server records but
cannot erase copies already in backups or provider systems.

## Post-deploy verification

- `GET /api/health` returns `200` and `{"status":"ok","database":"ok"}`.
- `/firstminute.html` loads over HTTPS with no browser console CORS errors.
- 112 telephone links remain functional.
- `/api/emergencies`, `/api/hospitals`, and `/api/health` remain reachable.
- `/sos` returns `503` and no redirect until a real SOS integration is enabled.
- The app returns safe `503` responses when optional AI providers are absent.
- `npm audit --omit=dev` reports no production vulnerabilities.

Logs must not contain prompts, patient text, uploaded images, names, numbers,
or location data. Provider retention terms must be reviewed before enabling
Gemini or video features.
