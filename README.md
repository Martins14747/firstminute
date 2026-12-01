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

This installs the only runtime dependency: `z-ai-web-dev-sdk` (the AI SDK for the doctor chat, vision analysis, and video generation). The backend uses **zero other dependencies** — the router, logger, persistence, and static file server are all built from Node.js built-ins.

> Requires Node.js 20 or newer.

### 2. Run the full app (recommended)

```bash
npm start
# or: node server/server.js
```

Then open **http://localhost:8787/firstminute.html** in your browser.

To use it from your phone on the same Wi-Fi, find your machine's LAN IP (e.g. `192.168.x.x`) and open `http://192.168.x.x:8787/firstminute.html`. Camera, mic, and geolocation require a secure context — see "Browser support" below; on a real deployment, host behind HTTPS.

## Distress services (local demo)

Security and medical distress now run as separate workspaces: `services/alert-api` owns alert data and routing in PostgreSQL, `apps/dashboard` is the agency-only UI/server, and `apps/user-web` is the device-key-authenticated SOS UI. The existing FirstMinute first-aid app remains separate at `http://localhost:8787`; its emergency and 112 guidance does not require the distress setup or dashboard login.

Run the local stack with `docker compose up`, then open the SOS app at `http://user.localhost:3002` and agency dashboard at `http://dashboard.localhost:3001`. The separate local hostnames keep dashboard cookies out of the user app. PostgreSQL migrations run on API startup and local-only police, ambulance, and hospital demo tenants are seeded. The stubs do not send SMS or contact emergency services. See [DEMO.md](./DEMO.md), [DEPLOYMENT.md](./DEPLOYMENT.md), and [SECURITY-SCOPE.md](./SECURITY-SCOPE.md).

Run service tests with `npm run test:workspaces`. Generate shared API types from the OpenAPI contract using `npm run generate --workspace @firstminute/shared`. Workspace tests use an isolated in-memory PostgreSQL-compatible test database; Docker Compose uses PostgreSQL.

**Configuration**: `NODE_ENV=production` and `FIRSTMINUTE_PUBLIC_ORIGIN` (required in production; exact HTTPS origin) · `PORT` (8787) · `HOST` (0.0.0.0) · `TRUSTED_PROXIES` (comma-separated proxy IPs permitted to supply `X-Forwarded-For`) · `LOG_LEVEL` (info/debug/warn/error) · `LOG_FILE` (optional file path) · `DB_DIR` (data directory, defaults to `server/data`). Set environment variables in your shell or hosting platform; Node does not load `.env` automatically. See `.env.example` and [DEPLOYMENT.md](./DEPLOYMENT.md).

**AI provider credentials are required for image analysis, on-demand video generation, and natural conversation.** The doctor uses Doc. Jr's offline retriever and deterministic safety checks; optional hosted classification uses `z-ai-web-dev-sdk` and falls back to retrieval if unavailable. For clearly non-medical messages, the same LLM can now hold a conversation using recent chat turns. Medical and emergency instructions remain on the reviewed protocol path. Configure either a `.z-ai-config` JSON file in the project root or home directory, or set both `ZAI_BASE_URL` and `ZAI_API_KEY` in the hosting environment. When environment variables are used and no config file exists, the server writes a mode-restricted config file in its home directory. Existing config files take precedence.

Optional communication preferences can be saved and forgotten in the Doctor tab. They are stored in the browser's local storage and sent with general chat requests for style only; chat transcripts are not saved as a user profile or used by this app to train a model.

When Doc. Jr cannot match a non-urgent medical question to a local protocol, it can look up short reference snippets through the U.S. National Library of Medicine's MedlinePlus search service. It shows links and background summaries only; web content never becomes first-aid instructions. Life-threatening or escalating cases skip web lookup. This sends the current message (not chat history) to MedlinePlus after removing common question words, email addresses, URLs, phone-like numbers, and simple name phrases. Successful results are cached in memory for 12 hours and external requests are capped below MedlinePlus's 85-requests-per-minute limit. Set `FIRSTMINUTE_REFERENCE_LOOKUP=false` to disable online reference lookup; without a network connection, the assistant abstains rather than guessing.

```json
{
  "baseUrl": "https://YOUR_PROVIDER_API/v1",
  "apiKey": "YOUR_API_KEY"
}
```

Replace both placeholders with real provider values; the `baseUrl` must include `/v1`. Keep credentials private; `.z-ai-config` and `.env` are ignored by Git. Without valid credentials and video-generation access, AI doctor, image analysis, and uncached video generation will not work.

### 3. Static fallback (offline, no AI)

Opening `download/firstminute.html` directly or serving it without the API does not provide first-aid steps. Emergency categories and approved guidance load from the server; if the API is unavailable or a guide is not approved, the app displays a calm escalation message with Call 112 and nearest-hospital options. The client-side report builder and basic camera capture remain usable, but server-backed reminders and incident APIs require the backend and an anonymous browser session.

### 4. Run the tests

```bash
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
| 5 | **Hospital finder** — 30 Nigerian teaching hospitals/FMCs, geolocation sort, click-to-call + map | ✅ |
| 6 | **Incident report** — structured form → shareable text for WhatsApp/SMS/email/copy | ✅ |
| 7 | **Follow-up reminders** — session-owned, server-backed reminders with browser notifications | ✅ |
| 8 | **Camera aid** — wound/burn framing overlay, capture to device (stays local) | ✅ |
| 9 | **AI on-site doctor** — Doc. Jr governed triage with deterministic protocol instructions; life-threatening cases lead with "call 112" | ✅ *(needs backend)* |
| 10 | **Camera aid** — user-triggered snapshot → conservative visual description → user review/correction → protocol-based AI Doctor guidance; no continuous image streaming | ✅ *(requires configured vision provider)* |
| 11 | **AI video walkthroughs** — supplementary media is hidden and blocked until the catalog records clinical review, source, and licence clearance | ✅ *(needs backend and cleared media)* |
| 12 | **Top 12 emergencies for Nigeria** + emergency numbers (112, 767, NEMA) | ✅ |

## How the AI works

**AI Doctor chat** (`POST /api/doctor`): uses the integrated Doc. Jr engine (`server/docjr/`). Its deterministic safety checks and RAG retriever select from ten governed protocol files; the optional LLM classifies non-urgent messages and suggests clarification questions. When deterministic checks recognize a life-threatening signal, the request skips both hosted classification and MedlinePlus lookup and retrieves any matching steps locally. The LLM does not write first-aid instructions. A 100-case synthetic corpus is used for offline evaluation, not model fine-tuning. The endpoint returns the existing `{ reply }` field plus structured `triage` metadata.

All current Doc. Jr protocols are drafts pending clinical review. Draft instructions are visibly marked during development; production (`NODE_ENV=production`) always withholds them, with no override. When no eligible protocol matches (including stroke and heat stroke, which are not covered by Doc. Jr yet), the doctor does not invent instructions and instead advises emergency escalation where appropriate. Set `FIRSTMINUTE_DOCJR_USE_LLM=false` to use offline deterministic retrieval only; the z-ai SDK remains used by vision and video features.

**Camera aid** (`POST /api/analyze` → `POST /api/doctor`): camera preview stays local. Each explicit Analyze tap sends one captured image to the configured GLM-4.6v vision provider. The vision prompt limits output to clearly visible details and explicitly states what cannot be determined; it does not diagnose, assess severity, or recommend treatment. The user must review/correct and confirm the description before sending it to the AI Doctor for protocol-based guidance. No frames are sent continuously. Camera tracks stop when leaving Camera Aid or hiding the page. A missing vision-provider configuration returns a clear service-unavailable message; text-only Doctor guidance remains available offline, but cannot interpret the image.
A vision request that takes longer than 45 seconds returns a timeout message instead of leaving the camera screen loading indefinitely.

Both run through the backend, which also serves the static frontend and this README.

**AI video walkthroughs** are governed by `server/data/media-catalog.js`. Every current item is `NOT_CLEARED`, so videos are hidden from the UI and status, generation, list, and stream requests are blocked by the single backend. Cached files do not bypass the gate. A video can be enabled only after its catalog record has status `CLEARED`, contains the exact file's SHA-256 digest, and records that a reviewer watched that final file, with reviewer name, credentials and review date, an HTTPS source record, and an HTTPS licence record. Regenerated or replaced files no longer match the reviewed digest and are blocked automatically.

After clearance, the curated prompt (`server/data/video-prompts.js`) can generate a short demonstration. The UI shows the media reviewer and date, and the video remains supplementary to written guidance. The on-demand server generator and `scripts/generate-videos.js` both consult the catalog before generation; the batch script skips and reports uncleared items. Streams use `Cache-Control: private, no-store` so a browser cache does not preserve playback after clearance is withdrawn.

## Backend architecture

The backend in `server/` is a modular Node.js application (zero dependencies beyond the AI SDK and Node built-ins — no Express, no database server). It is organised into clear layers:

```
firstminute/
├── package.json            Scripts + the single z-ai-web-dev-sdk dependency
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
│   │   └── zai.js          Singleton wrapper for z-ai-web-dev-sdk (LLM + VLM + video)
│   ├── data/
│   │   ├── emergencies.js   Emergency catalogue/search metadata and legacy context
│   │   ├── hospitals.js    30 Nigerian teaching hospitals + state/distance queries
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
- **Single source of truth for data.** The 12 emergencies and 30 hospitals live in `server/data/` and are served via the API; the frontend carries its own copy for offline fallback, but the backend is authoritative.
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
