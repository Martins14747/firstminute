# FirstMinute — MVP Web App

**Brand:** FirstMinute
**Files:** `download/firstminute.html` (frontend, ~140 KB) + `server/` (modular Node.js backend — AI doctor, vision, video, REST API, persistence) + `scripts/generate-videos.js` (offline batch video generator)

## What it is

A mobile-first web app that helps ordinary Nigerians respond to medical emergencies with practical, step-by-step first-aid guidance. It includes an **AI on-site doctor** you can chat with at the scene, **camera vision analysis** that looks at a captured wound/burn image, and **AI-generated video walkthroughs** for every emergency. The frontend is fully responsive — it works on small phones (320px), tablets, and large desktop monitors (a vertical sidebar nav and multi-column grids appear on wide screens).

## Quick start

### 1. Install dependencies

```bash
npm install
```

This installs the official `@google/genai` SDK for doctor classification, general chat, and image analysis, plus `z-ai-web-dev-sdk` for video generation. The router, logger, persistence, and static file server use Node.js built-ins.

> Requires Node.js 20 or newer.

### 2. Run the full app (recommended)

```bash
npm start
# or: node server/server.js
```

Then open **http://localhost:8787/firstminute.html** in your browser.

To use it from your phone on the same Wi-Fi, find your machine's LAN IP (e.g. `192.168.x.x`) and open `http://192.168.x.x:8787/firstminute.html`. Camera, mic, and geolocation require a secure context — see "Browser support" below; on a real deployment, host behind HTTPS.

## Product boundaries

This repository contains multiple connected products, not one app with several
modes:

- **FirstMinute medical guidance** is a separate first-aid product. It owns its
  guidance and medical-assistant experience and does not require distress
  services or an agency-dashboard login.
- **Distress response** is a separate user-facing product for raising medical
  or security alerts. `apps/user-web` is its device-key-authenticated SOS UI;
  `services/alert-api` owns distress alert data and routing.
- **Agency dashboard** is a separate, privileged product for dispatchers and
  agencies. `apps/dashboard` owns that interface and its server.

Integration rule: connect products through explicit service APIs and shared
contracts, not by merging their screens or responsibilities. Keep
product-specific workflows and access controls with their owning app/service;
share only the data and capabilities needed for an authorized cross-product
workflow.

## Distress services (local demo)

The FirstMinute first-aid app runs separately at `http://localhost:8787`.

### Target cross-product workflows

- **Medical:** A person uses FirstMinute for first-aid steps or the AI doctor,
  or calls emergency services directly. A separate SOS action can create a
  medical distress alert for the agency dashboard, which sounds an alert and
  displays the available location. Calling emergency services directly and
  creating a dashboard alert are distinct actions.
- **Security:** A person can submit a suspicious-activity report with location
  for a separate, non-urgent agency review queue, or trigger a security SOS
  for the dashboard. Reports require separate consent, do not notify contacts
  or trigger an alarm/dispatch, and are deleted after seven days. A four-press
  power-button shortcut is a target for a native Android companion only if it
  is supported by Android and the target device; do not assume an app can
  intercept the system power button.

**Android target:** Android 9 (API 28) and later, subject to device-level
validation. Provide an in-app SOS fallback on every supported device; do not
make emergency alerting depend on a power-button shortcut.

Setup will request location, microphone, and camera permissions, which the user
must approve through Android. Those grants are necessary, but do not override
Android's background-use restrictions: a dashboard alert cannot silently start
remote capture. Media sharing must remain visible, time-limited, and revocable;
if Android requires the app to be foregrounded before capture can start,
preserve the alert and location flow and ask the user to start media sharing in
the app. Validate behavior on Android 9 and newer versions/devices before
promising it.

### Start all local servers (PowerShell)

The local demo has four Node servers: the in-memory alert API, agency
dashboard, SOS user web, and the separate first-aid app. Install dependencies
once from the project root. If `.env` does not exist, copy `.env.example` to
`.env`; add optional Google Maps, Gemini, or LiveKit settings there as needed.
Keep each server running in its own PowerShell terminal, opened at the project
root (`firstminute - Copy`).

**Prepare the project once:**

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
npm.cmd install
```

**Terminal 1 — alert API (in-memory demo):**

```powershell
$env:NODE_ENV = 'development'
$env:PORT = '4000'
$env:ALLOWED_ORIGINS = 'http://localhost:3002'
$env:DASHBOARD_SERVICE_KEY = 'local-dashboard-key-change-me'
$env:DEMO_PASSWORD = 'DemoOnlyLocal2026'
$env:DEMO_TOTP_SECRET = 'JBSWY3DPEHPK3PXP'
npm.cmd run dev:memory
```

**Terminal 2 — agency dashboard:**

```powershell
$env:PORT = '3001'
$env:ALERT_API_URL = 'http://127.0.0.1:4000'
$env:DASHBOARD_SERVICE_KEY = 'local-dashboard-key-change-me'
npm.cmd run dev:dashboard
```

**Terminal 3 — SOS user web:**

```powershell
$env:NODE_ENV = 'development'
$env:PORT = '3002'
$env:ALERT_API_URL = 'http://localhost:4000'
$env:DEV_HTTPS_PROXY_PORT = '3443'
$env:FIRSTMINUTE_APP_URL = 'http://localhost:8787/firstminute.html'
npm.cmd run dev:user-web
```

**Terminal 4 — first-aid app:**

```powershell
$env:PORT = '8787'
npm.cmd run dev
```

Open the apps at <http://localhost:3001> (dashboard),
<http://localhost:3002> (SOS user web), and
<http://localhost:8787/firstminute.html> (first-aid guidance). The API health
endpoints are <http://localhost:4000/health>,
<http://localhost:3001/health>, <http://localhost:3002/health>, and
<http://localhost:8787/api/health>. `dev:memory`, `dev:dashboard`,
`dev:user-web`, and the first-aid server load the root `.env`; values already
set in the terminal take precedence.

The dashboard demo uses the `demo-police` account; password and authenticator
setup are documented in [LOCAL-RUN.md](./LOCAL-RUN.md). The in-memory API uses
dummy data only, does not contact emergency services, and loses its state when
it stops. Use the Neon-backed workflow in [LOCAL-RUN.md](./LOCAL-RUN.md) if
reports must survive API restarts.

To configure an optional platform superadmin, set
`PLATFORM_SUPERADMIN_EMAIL`, `PLATFORM_SUPERADMIN_NAME`,
`PLATFORM_SUPERADMIN_PASSWORD`, and `PLATFORM_SUPERADMIN_TOTP_SECRET` in the
root `.env` before starting the API. The email is the sign-in ID; passwords
must be at least 12 characters. See [LOCAL-RUN.md](./LOCAL-RUN.md) for details.

For a physical Android phone, `localhost` points to the phone, not this PC.
Use the development HTTPS proxy and a certificate trusted by the phone; follow
[LOCAL-RUN.md](./LOCAL-RUN.md) and [android/README.md](./android/README.md) for
the phone-specific setup. Do not use the development certificate or proxy in
production. See also [DEMO.md](./DEMO.md), [DEPLOYMENT.md](./DEPLOYMENT.md),
[SECURITY-SCOPE.md](./SECURITY-SCOPE.md), and [DB-DEBT.md](./DB-DEBT.md).

Run service tests with `npm run test:workspaces`. Generate shared API types from the OpenAPI contract using `npm run generate --workspace @firstminute/shared`. The alert-api workspace tests use an in-memory PostgreSQL-compatible test database; the standalone local demo can use either `InMemoryRepository` or PostgreSQL. Only the security-report path has been verified against real PostgreSQL so far.

**Configuration**: `NODE_ENV=production` and `FIRSTMINUTE_PUBLIC_ORIGIN` (required in production; exact HTTPS origin) · `PORT` (8787) · `HOST` (0.0.0.0) · `TRUSTED_PROXIES` (comma-separated proxy IPs permitted to supply `X-Forwarded-For`) · `LOG_LEVEL` (info/debug/warn/error) · `LOG_FILE` (optional file path) · `DB_DIR` (data directory, defaults to `server/data`). Set environment variables in your shell or hosting platform. Local server startup also loads `.env`; process environment variables take precedence. See `.env.example` and [DEPLOYMENT.md](./DEPLOYMENT.md).

**Gemini configuration:** Set `GEMINI_API_KEY` on the backend host for Gemini doctor classification, non-medical conversation, and camera image analysis. `GEMINI_MODEL` optionally overrides the default `gemini-flash-lite-latest`. Never put this key in frontend code or logs. Deterministic Doc. Jr retrieval and reviewed emergency guidance continue to work if the key is missing or the provider is unavailable.

The doctor keeps its deterministic life-threat checks, protocol retrieval, and structured response path. General conversation receives only the bounded recent chat history and optional style preferences; conversations and images are not stored by this app. Image analysis sends only the user-triggered still image and returns a conservative visual description for the user to confirm. Requests use the official `@google/genai` SDK, a 30-second timeout, bounded retries, and token-usage logging without prompt content. Existing server rate limits apply.

The configured Gemini model defaults to `gemini-flash-lite-latest`, with `GEMINI_MODEL` available for an explicit replacement. Cleared on-demand videos continue to use the existing separate `z-ai-web-dev-sdk` provider. Configure its `.z-ai-config` file or `ZAI_BASE_URL`/`ZAI_API_KEY` only when enabling that feature.

Implementation references: [Gemini model capabilities](https://ai.google.dev/gemini-api/docs/models), [text generation](https://ai.google.dev/gemini-api/docs/text-generation), [image understanding](https://ai.google.dev/gemini-api/docs/image-understanding), [structured outputs](https://ai.google.dev/gemini-api/docs/structured-output), and the [official JavaScript SDK](https://github.com/googleapis/js-genai).

Optional communication preferences can be saved and forgotten in the Doctor tab. They are stored in the browser's local storage and sent with general chat requests for style only; chat transcripts are not saved as a user profile or used by this app to train a model.

When Doc. Jr cannot match a non-urgent medical question to a local protocol, it can look up short reference snippets through the U.S. National Library of Medicine's MedlinePlus search service. It shows links and background summaries only; web content never becomes first-aid instructions. Life-threatening or escalating cases skip web lookup. This sends the current message (not chat history) to MedlinePlus after removing common question words, email addresses, URLs, phone-like numbers, and simple name phrases. Successful results are cached in memory for 12 hours and external requests are capped below MedlinePlus's 85-requests-per-minute limit. Set `FIRSTMINUTE_REFERENCE_LOOKUP=false` to disable online reference lookup; without a network connection, the assistant abstains rather than guessing.

Keep credentials private; `.env` and `.z-ai-config` are ignored by Git. Without a Gemini key, doctor classification falls back to deterministic retrieval, general chat is unavailable, and image analysis returns a service-unavailable response. Uncached video generation separately requires video-provider credentials and access.

### 3. Static fallback (offline, no AI)

Opening `download/firstminute.html` directly or serving it without the API does not provide first-aid steps. Emergency categories and approved guidance load from the server; if the API is unavailable or a guide is not approved, the app displays a calm escalation message with Call 112 and nearest-hospital options. The client-side report builder and basic camera capture remain usable, but server-backed reminders and incident APIs require the backend and an anonymous browser session.

### 4. Run the tests

```bash
# AI service, conversation, and vision behavior (provider requests are mocked)
node --import tsx --test server/test/ai.test.js server/test/conversation.test.js server/test/analyze.test.js

# All tests (unit + integration, spawns its own test server)
npm test
# or: node --test server/test/*.test.js

# Just the unit tests (data + lib, no server needed)
npm run test:unit

# Just the integration tests (spawns a server on port 9799)
npm run test:integration
```

### 5. Pre-generate cleared AI videos (optional)

```bash
npm run generate-videos
```

Builds only videos with complete clearance records in `server/data/media-catalog.js`; skips uncleared items and anything already cached in `download/videos/`.

### 6. Deploy with Docker

The included Dockerfile builds a production Node 22 image, runs as the unprivileged `node` user, and checks `/api/health`. Docker volumes persist the JSON database and generated video cache.

```bash
docker build -t firstminute .
docker volume create firstminute-data
docker volume create firstminute-videos
docker run -d --name firstminute --restart unless-stopped -p 8787:8787 --env-file .env --mount type=volume,source=firstminute-data,target=/app/server/data --mount type=volume,source=firstminute-videos,target=/app/download/videos firstminute
```

Copy `.env.example` to `.env` and set AI credentials if using AI features. The two bundled videos are copied into a new Docker video volume. For non-Docker hosts, use Node 22+, run `npm ci --omit=dev` and `npm start`, configure the platform's `PORT`, and attach persistent storage for `DB_DIR` and `download/videos`.

**Deployment limits:** the JSON database is designed for one server process/instance; do not scale horizontally without replacing it with a shared database. Serve production behind HTTPS, set `FIRSTMINUTE_PUBLIC_ORIGIN` to the canonical origin (for example `https://firstminute.example`), and configure persistent storage for `DB_DIR`. The app uses anonymous, browser-bound sessions for patient-data APIs, exact-origin checks, and per-IP rate limits. Emergency, hospital, and health endpoints bypass the app limiter to preserve access, so apply generous edge-level abuse protection without throttling emergency lookups. See [DEPLOYMENT.md](./DEPLOYMENT.md).

**Classification evaluation:** the merged synthetic corpus contains 150 reports (15 per supported protocol). The deterministic, LLM-disabled path scored 150/150 exact protocol matches and escalated all 132 cases labeled for emergency services. See [CLASSIFICATION-EVALUATION.md](./CLASSIFICATION-EVALUATION.md) for the confusion matrix and limitations; this is not clinical validation.

## Features (all functional)

| # | Feature | Status |
|---|---|---|
| 1 | **Emergency selection** — tap a category or describe by voice (Web Speech API, `en-NG`) | ✅ |
| 2 | **Step-by-step guidance** — 12 emergencies, numbered checklist, tap to mark done | ✅ |
| 3 | **Alternative supplies** — what to use when standard kit is unavailable | ✅ |
| 4 | **CPR assistant** — audio+visual metronome at 110 bpm, 30:2 cycle, count + timer | ✅ |
| 5 | **Hospital finder** — 38 Nigerian hospitals, geolocation sort, click-to-call + map | ✅ |
| 6 | **Incident report** — structured form → shareable text for WhatsApp/SMS/email/copy | ✅ |
| 7 | **Follow-up reminders** — session-owned, server-backed reminders with browser notifications | ✅ |
| 8 | **Camera aid** — wound/burn framing overlay, capture to device (stays local) | ✅ |
| 9 | **AI on-site doctor** — Doc. Jr governed triage with deterministic protocol instructions; life-threatening cases lead with "call 112" | ✅ *(needs backend)* |
| 10 | **Camera aid** — user-triggered snapshot → conservative visual description → user review/correction → protocol-based AI Doctor guidance; no continuous image streaming | ✅ *(requires configured vision provider)* |
| 11 | **AI video walkthroughs** — supplementary media is hidden and blocked until the catalog records clinical review, source, and licence clearance | ✅ *(needs backend and cleared media)* |
| 12 | **Top 12 emergencies for Nigeria** + emergency numbers (112, 767, NEMA) | ✅ |

## How the AI works

**AI Doctor chat** (`POST /api/doctor`): uses the integrated Doc. Jr engine (`server/docjr/`). Its deterministic safety checks and RAG retriever select from ten governed protocol files; the optional LLM classifies non-urgent messages and suggests clarification questions. When deterministic checks recognize a life-threatening signal, the request skips both hosted classification and MedlinePlus lookup and retrieves any matching steps locally. The LLM does not write first-aid instructions. A 100-case synthetic corpus is used for offline evaluation, not model fine-tuning. The endpoint returns the existing `{ reply }` field plus structured `triage` metadata.

Current Doc. Jr protocol records are marked approved based on the project owner's report that Dr. Olawale Ogunlana approved them on 2026-11-04; reviewer credentials and institution were not provided. Production serves approved records and continues to withhold drafts. When no eligible protocol matches (including stroke and heat stroke, which are not covered by Doc. Jr yet), the doctor does not invent instructions and instead advises emergency escalation where appropriate. Set `FIRSTMINUTE_DOCJR_USE_LLM=false` to use offline deterministic retrieval only; the z-ai SDK remains used only by video generation.

**Camera aid** (`POST /api/analyze` → `POST /api/doctor`): camera preview stays local. Each explicit Analyze tap sends one captured image to Gemini through the official JavaScript SDK. The vision prompt limits output to clearly visible details and explicitly states what cannot be determined; it does not diagnose, assess severity, or recommend treatment. The user must review/correct and confirm the description before sending it to the AI Doctor for protocol-based guidance. No frames are sent continuously. Camera tracks stop when leaving Camera Aid or hiding the page. Missing/invalid credentials, provider rate limits, and network failures return service errors without exposing provider details.
A vision request has a 30-second SDK timeout (plus the existing route timeout) and returns a timeout message instead of leaving the camera screen loading indefinitely.

Both run through the backend, which also serves the static frontend and this README.

Streaming is not exposed by the current doctor API: it returns a complete JSON reply with triage metadata, while urgent medical guidance is assembled from deterministic checks and reviewed protocols. Partial streamed output is not appropriate for this atomic safety response. Model tool/function calling is also not enabled; the assistant has no external actions that should bypass the deterministic protocol and privacy controls.

**AI video walkthroughs** are governed by `server/data/media-catalog.js`. Every current item is `NOT_CLEARED`, so videos are hidden from the UI and status, generation, list, and stream requests are blocked by the single backend. Cached files do not bypass the gate. A video can be enabled only after its catalog record has status `CLEARED`, contains the exact file's SHA-256 digest, and records that a reviewer watched that final file, with reviewer name, credentials and review date, an HTTPS source record, and an HTTPS licence record. Regenerated or replaced files no longer match the reviewed digest and are blocked automatically.

After clearance, the curated prompt (`server/data/video-prompts.js`) can generate a short demonstration. The UI shows the media reviewer and date, and the video remains supplementary to written guidance. The on-demand server generator and `scripts/generate-videos.js` both consult the catalog before generation; the batch script skips and reports uncleared items. Streams use `Cache-Control: private, no-store` so a browser cache does not preserve playback after clearance is withdrawn.

## Backend architecture

The backend in `server/` is a modular Node.js application with no web framework or database server. It is organised into clear layers:

```
firstminute/
├── package.json            Scripts + Gemini and video-provider SDK dependencies
├── .env.example            Optional env-var template (copy to .env)
├── README.md               This file
├── server/
│   ├── server.js           Entry point: wires the router with all routes + static serving
│   ├── config.js           Central configuration (ports, dirs, limits, video options)
│   ├── lib/
│   │   ├── router.js       Method+pattern router with :params and /* wildcard
│   │   ├── http.js         readBody, readJSON, sendJSON, sendFile, haversine, pathId
│   │   ├── logger.js       Structured JSON logger (stdout + optional file)
│   │   ├── db.js           JSON-file persistence for incidents + reminders (atomic writes)
│   │   ├── videoStore.js   Video cache, marker files, generation jobs
│   │   ├── ai.js           Central Gemini text, structured output, and vision service
│   │   └── zai.js          Video-generation provider adapter
│   ├── data/
│   │   ├── emergencies.js   Emergency catalogue/search metadata and legacy context
│   │   ├── hospitals.js    38 Nigerian hospitals + state/distance queries
│   │   ├── video-prompts.js 12 curated clinical video-generation prompts + captions
│   │   ├── prompts.js      Doctor system prompt + vision-analyzer base prompt
│   │   └── db.json         Persistent incidents + reminders (auto-created)
│   ├── routes/
│   │   ├── doctor.js       POST /api/doctor          — Doc. Jr governed triage + protocol reply
│   │   ├── analyze.js      POST /api/analyze          — VLM camera-vision analysis
│   │   ├── video.js        GET/POST video endpoints   — status, start, stream MP4
│   │   ├── emergencies.js  GET /api/emergencies       — catalogue + search
│   │   ├── hospitals.js    GET /api/hospitals         — list, filter by state, sort by distance
│   │   ├── incidents.js    CRUD /api/incidents        — report + track incidents
│   │   ├── reminders.js    CRUD /api/reminders        — follow-up reminders
│   │   ├── health.js       GET /api/health + /stats   — liveness + counts
│   │   └── static.js       Serves the frontend + README (path-traversal safe)
│   ├── test/
│   │   ├── data.test.js        Unit tests for the data layer (11 tests)
│   │   ├── lib.test.js         Unit tests for router/http/db/videoStore (19 tests)
│   │   └── integration.test.js HTTP integration tests against a live server (43 tests)
│   └── docjr/
│       ├── src/                Integrated deterministic engine, retriever, safety, and classifier
│       └── protocols/          Ten governed protocol JSON files (currently draft)
├── download/
│   ├── firstminute.html    The responsive frontend (single file, ~140 KB)
│   ├── README.md           Copy of this README (served at /README.md)
│   └── videos/             Cached AI-generated MP4 walkthroughs (cpr.mp4, snake.mp4)
└── scripts/
    ├── generate-videos.js  Offline batch video generator (resumable)
    ├── video-prompts.js    Video prompt source (mirrors server/data/video-prompts.js)
    └── analyze-ui-reference.js  UI-reference analysis helper
```

> `server/server.js` is the only backend entry point. Patient-data APIs use an anonymous, browser-bound session; emergency guidance and hospital lookup remain public.

### REST API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Liveness probe |
| GET | `/api/health/stats` | Counts + uptime + video cache status |
| POST | `/api/auth/session` | Create or reuse an anonymous browser session |
| DELETE | `/api/me` | Delete this session's incidents/reminders and revoke the session |
| POST | `/api/doctor` | Doc. Jr governed triage (`{message, history, context}` → `{reply, triage}`) |
| POST | `/api/analyze` | Camera-vision analysis (`{image, question?}` → `{description}`) |
| GET | `/api/emergencies` | List emergency metadata and publication status (optional `?q=search`) |
| GET | `/api/emergencies/:id` | Approved protocol guidance, publication metadata, and escalation fallback |
| GET | `/api/hospitals` | List (optional `?state=&lat=&lng=&limit=`) |
| GET | `/api/hospitals/states` | Distinct states that have a hospital |
| GET | `/api/hospitals/:id` | One hospital |
| GET | `/api/incidents` | List incidents for the current browser session (session required) |
| POST | `/api/incidents` | Create a session-owned incident report |
| GET | `/api/incidents/:id` | Read a session-owned incident |
| PUT | `/api/incidents/:id` | Update a session-owned incident |
| DELETE | `/api/incidents/:id` | Delete a session-owned incident |
| GET | `/api/reminders` | List reminders for the current browser session (session required) |
| POST | `/api/reminders` | Create a session-owned reminder |
| GET | `/api/reminders/:id` | Read a session-owned reminder |
| DELETE | `/api/reminders/:id` | Delete a session-owned reminder |
| POST | `/api/reminders/:id/delivered` | Mark a session-owned reminder delivered |
| GET | `/api/videos` | List all videos + cache status |
| GET | `/api/video/:id` | Status of one video |
| POST | `/api/video/:id` | Start video generation (idempotent) |
| GET | `/api/video-status/:id` | Poll video status (alias) |
| GET | `/videos/:id.mp4` | Stream the cached MP4 (HTTP range supported) |

The frontend creates an anonymous browser session through `POST /api/auth/session`. The opaque random cookie is `HttpOnly`, `Secure`, and `SameSite=Strict`; only a SHA-256 token hash and session metadata are persisted. Patient-data routes require that cookie, and records are filtered by its owner. Emergency guidance and hospital lookup remain public without a session. CORS allows only the configured same origin; mutating cookie-authenticated requests require a matching `Origin`.

**Stored data and retention:** incident records contain an emergency type, severity, optional location/coordinates, victim count, description, status, and timestamps; reporter names and phone numbers are not accepted. Reminders contain only a short title, optional emergency type, due/delivery state, and timestamps. Sessions contain an owner ID, token hash, last-seen time, and expiry. Incidents are removed after 90 days, reminders after 30 days, and inactive sessions after 30 days; cleanup runs at startup and every six hours. Legacy records without a valid owner are kept in an isolated quarantine, never returned by patient-data APIs, and expire under the same retention limits. `DELETE /api/me` removes the current session's incidents, reminders, and session. The UI also removes its saved communication preference, consent flag, and legacy local reminder key. Doctor messages and images are not stored by this app, but are sent to configured AI/reference providers when those features are used; the one-time browser notice requires consent before those AI requests. Check provider retention and training terms before deployment.

Legacy incident/reminder rows without a valid owner are isolated from active user data and expire after the configured retention period; legacy reporter-name and phone fields are removed with count-only logging. The anonymous session is not an account: losing its cookie loses access to its records. The JSON database is plaintext and depends on host-volume permissions and disk security; at-rest encryption is not provided.

API request limits are 64 KiB for JSON, 12 MiB decoded for images, and 17 MiB for image-analysis JSON. Per-IP limits are 120 requests/minute generally, 10/minute for doctor requests, and 3/minute for image analysis. Health, hospital, and emergency endpoints are excluded from these app-level limits. Behind a reverse proxy, configure `TRUSTED_PROXIES` with exact proxy IPs; the server uses `X-Forwarded-For` only when the direct peer is one of those addresses. The proxy must strip/overwrite client-supplied forwarding headers.

### Design notes

- **Zero external dependencies** beyond `z-ai-web-dev-sdk`. The router, logger, persistence, and static file server are all built from Node built-ins — nothing else to install, nothing to break in an upgrade.
- **Single source of truth for data.** The 12 emergencies and 38 hospitals live in `server/data/` and are served via the API; the frontend carries its own copy for offline fallback, but the backend is authoritative.
- **Idempotent video generation.** Marker files (`.id.generating`) coordinate generation across the server process and the batch generator, so the status endpoint always reports the true state. Cached MP4s are streamed with HTTP range support for instant seeking.
- **Safety-first AI prompts.** The doctor system prompt enforces call-112-first for life-threatening cases, forbids recommending invasive procedures, and caps reply length. The vision prompt forbids diagnosis and demands a retake for unclear images.
- **Path-traversal safe.** Static file serving resolves and checks that the resolved path stays inside the download directory.
- **Fully responsive frontend.** Six breakpoints (≤360px small phones → ≥1440px large desktop). On wide screens the bottom nav becomes a vertical left sidebar and content grids expand to 2–4 columns.

## Emergency categories covered

1. Cardiac Arrest / CPR *(life-threatening)*
2. Cuts & Bleeding
3. Burns & Scalds
4. Head Injury *(life-threatening)*
5. Falls & Fractures
6. Poisoning *(life-threatening)*
7. Snake Bite *(life-threatening)*
8. Scorpion Sting
9. Choking *(life-threatening)*
10. Heat Stroke *(life-threatening)*
11. Stroke *(life-threatening)*
12. Seizure / Convulsion

Each includes: what it is, when to call 112, 6–8 numbered steps, 3–4 alternative-supply suggestions, and next-step buttons (start report / find hospital / set reminder / ask AI doctor).

## Browser support

| Feature | Chrome/Edge | Safari (iOS) | Firefox |
|---|---|---|---|
| All UI, search, checklist, report, reminders | ✅ | ✅ | ✅ |
| Voice input (Web Speech API) | ✅ | ✅ (iOS 14.5+) | ⚠ partial |
| Camera aid + vision analysis | ✅ (HTTPS) | ✅ (HTTPS) | ✅ (HTTPS) |
| Geolocation hospital sort | ✅ (HTTPS) | ✅ (HTTPS) | ✅ (HTTPS) |
| Notifications (reminders) | ✅ | ✅ (iOS 16.4+) | ✅ |
| CPR audio metronome | ✅ | ✅ (user gesture) | ✅ |
| AI doctor chat | ✅ | ✅ | ✅ |
| AI video walkthroughs | ✅ | ✅ | ✅ |

HTTPS is required by browsers for camera, mic, and geolocation. The AI doctor chat works over plain HTTP on localhost, but for a phone on the same Wi-Fi you should serve over HTTPS (or use a tunnel like `ngrok`/`cloudflared` for testing) so camera features unlock.

## What's intentionally NOT in this MVP

- **Account / login.** Reports and reminders are local to the device for now.
- **Hospital dashboard.** The report is shared peer-to-peer (WhatsApp/SMS/email) for now; a hospital-facing dashboard is a later phase.
- **iOS native app.** Web first, then Android, then iOS.
- **AI as a replacement for a clinician.** The AI doctor and vision analysis support, but never replace, professional care. They never diagnose and always defer to 112 / a hospital for serious cases.

## Medical disclaimer

FirstMinute provides general first-aid guidance for lay responders. It is **not a substitute for professional medical care**. The AI doctor and camera-vision analysis are decision-support tools, not diagnostic tools — they never replace a trained clinician. Always call **112** for serious or life-threatening situations. Every screen carries this reminder.

## Roadmap to the Android app (next phase)

1. **Wrap this web build** in a WebView (Capacitor / TWA) for an instant installable Android APK — gets the app into hands in days. The Node backend becomes a small cloud service the app calls.
2. **Native CPR metronome** using a foreground service so it keeps running when the screen is off.
3. **Offline bundle** of all emergency content + hospital list (already all client-side, so this is mostly a packaging step). AI features gracefully degrade when offline.
4. **Background reminders** via Android WorkManager instead of browser Notifications.
5. **Camera AR overlay** for CPR hand position (ARCore) and wound measurement — the "AR-like visual guidance" we discussed.
6. **Hospital dashboard** backend: a simple API hospitals log into to receive incident reports, with bed/triage status.
7. **AI model fine-tuning** on Nigerian emergency-response protocols and local language support (Hausa, Yoruba, Igbo, Pidgin) for the doctor chat.
8. **Partnerships**: integrate certified hospital directories per state, link to state emergency services (LASAMBUS, etc.), then expand beyond Nigeria.

## Source data note

First-aid steps are based on Red Cross / WHO lay first-aid principles. Hospital coordinates are approximate centroids of major teaching hospitals and Federal Medical Centres; phone numbers are illustrative and **must be verified** before any production release — they change and many hospitals publish multiple lines. A real release needs a maintained hospital directory, ideally in partnership with NEMA or the Federal Ministry of Health.
