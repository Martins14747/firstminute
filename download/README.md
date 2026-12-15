# FirstMinute — MVP Web App

**Brand:** FirstMinute
**Files:** `firstminute.html` (frontend, ~140 KB) + `server/` (modular Node.js backend — AI doctor, vision, video, REST API, persistence) + `scripts/generate-videos.js` (offline batch video generator)

## What it is

A mobile-first web app that helps ordinary Nigerians respond to medical emergencies with practical, step-by-step first-aid guidance. It includes an **AI on-site doctor** you can chat with at the scene, **camera vision analysis** that looks at a captured wound/burn image, and **AI-generated video walkthroughs** for every emergency. The frontend is fully responsive — it works on small phones (320px), tablets, and large desktop monitors (a vertical sidebar nav and multi-column grids appear on wide screens).

## Quick start

The security/medical distress experience is a separate service stack, not part of this static first-aid UI. Run `docker compose up` from the repository root and use `http://localhost:3002` for SOS and `http://localhost:3001` for the agency dashboard. Emergency guidance and the 112 control on this app do not require a distress account or consent. See the repository's [DEMO.md](../DEMO.md) and [SECURITY-SCOPE.md](../SECURITY-SCOPE.md).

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

**Configuration**: `PORT` (8787) · `HOST` (0.0.0.0) · `FIRSTMINUTE_PUBLIC_ORIGIN` (required in production; exact HTTPS origin) · `LOG_LEVEL` (info/debug/warn/error) · `LOG_FILE` (optional file path) · `DB_DIR` (data directory, defaults to `server/data`). Set environment variables in your shell or hosting platform. Local server startup also loads `.env`; process environment variables take precedence. See `.env.example`.

**Gemini configuration:** Set `GEMINI_API_KEY` on the backend for Gemini doctor classification, general conversation, and camera image analysis. `GEMINI_MODEL` optionally overrides the default `gemini-flash-lite-latest`. Never put keys in frontend code or logs. Deterministic Doc. Jr retrieval and reviewed emergency guidance continue to work if Gemini is unavailable.

The integration follows the [Gemini model documentation](https://ai.google.dev/gemini-api/docs/models), [text generation](https://ai.google.dev/gemini-api/docs/text-generation), [image understanding](https://ai.google.dev/gemini-api/docs/image-understanding), [structured outputs](https://ai.google.dev/gemini-api/docs/structured-output), and [official JavaScript SDK](https://github.com/googleapis/js-genai).

The doctor preserves deterministic safety checks and protocol replies. General chat receives bounded conversation history and style-only preferences. Image analysis sends only the user-triggered still image and returns a conservative description for user confirmation. Gemini calls use the official JavaScript SDK, a 30-second timeout, bounded retries, `store: false`, and usage logging without prompt content. Existing server rate limits apply. Cleared on-demand videos retain the separate `z-ai-web-dev-sdk` integration and its `.z-ai-config` or `ZAI_BASE_URL`/`ZAI_API_KEY` settings.

### Deploy with Docker

The included Dockerfile builds a production Node 22 image, runs as the unprivileged `node` user, and checks `/api/health`. Docker volumes persist the JSON database and generated video cache.

```bash
docker build -t firstminute .
docker volume create firstminute-data
docker volume create firstminute-videos
docker run -d --name firstminute --restart unless-stopped -p 8787:8787 --env-file .env --mount type=volume,source=firstminute-data,target=/app/server/data --mount type=volume,source=firstminute-videos,target=/app/download/videos firstminute
```

Set AI credentials in `.env` if needed. The JSON database supports a single server instance only. Add suitable access controls, rate limits, privacy/retention policies, and backups before public deployment or storing patient information. Use HTTPS for camera, microphone, and geolocation.

### 3. Static fallback (offline, no AI)

Opening `firstminute.html` directly or serving it without the API does not provide first-aid steps. Emergency categories and approved guidance load from the server; if the API is unavailable or a guide is not approved, the app displays a calm escalation message with Call 112 and nearest-hospital options. The client-side report builder and basic camera capture remain usable, but server-backed reminders and incident APIs require the backend and an anonymous browser session.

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

## Features (all functional)

| # | Feature | Status |
|---|---|---|
| 1 | **Emergency selection** — tap a category or describe by voice (Web Speech API, `en-NG`) | ✅ |
| 2 | **Step-by-step guidance** — 12 emergencies, numbered checklist, tap to mark done | ✅ |
| 3 | **Alternative supplies** — what to use when standard kit is unavailable | ✅ |
| 4 | **CPR assistant** — audio+visual metronome at 110 bpm, 30:2 cycle, count + timer | ✅ |
| 5 | **Hospital finder** — 38 Nigerian hospitals/teaching hospitals/FMCs, geolocation sort, click-to-call + map | ✅ |
| 6 | **Incident report** — structured form → shareable text for WhatsApp/SMS/email/copy | ✅ |
| 7 | **Follow-up reminders** — session-owned, server-backed reminders with browser notifications | ✅ |
| 8 | **Camera aid** — wound/burn framing overlay, capture to device (stays local) | ✅ |
| 9 | **AI on-site doctor** — Doc. Jr governed triage with deterministic protocol instructions; life-threatening cases lead with "call 112" | ✅ *(needs backend)* |
| 10 | **Camera vision analysis** — captured image → VLM describes visible signs and suggests a first-aid category, with one tap to discuss with the AI doctor | ✅ *(needs backend)* |
| 11 | **AI video walkthroughs** — supplementary media is hidden and blocked until the catalog records clinical review, source, and licence clearance | ✅ *(needs backend and cleared media)* |
| 12 | **Top 12 emergencies for Nigeria** + emergency numbers (112, 767, NEMA) | ✅ |

## How the AI works

**AI Doctor chat** (`POST /api/doctor`): uses the integrated Doc. Jr engine (`server/docjr/`). Its deterministic safety checks and RAG retriever select from ten governed protocol files; the optional LLM only classifies the emergency and suggests clarification questions. The LLM does not write first-aid instructions. Life-threatening signals trigger a deterministic 112 escalation, and the endpoint returns the existing `{ reply }` field plus structured `triage` metadata.

Current Doc. Jr protocol records are marked approved based on the project owner's report that Dr. Olawale Ogunlana approved them on 2026-11-04; reviewer credentials and institution were not provided. Production serves approved records and continues to withhold drafts. When no eligible protocol matches (including stroke and heat stroke, which are not covered by Doc. Jr yet), the doctor does not invent instructions and instead advises emergency escalation where appropriate. Set `FIRSTMINUTE_DOCJR_USE_LLM=false` to use offline deterministic retrieval only; the z-ai SDK remains used only by video generation.

**Camera vision analysis** (`POST /api/analyze`): the captured image (base64 data URL) is sent to Gemini through the official JavaScript SDK. It describes only clearly visible features and what cannot be determined; it does not diagnose, assess severity, or recommend treatment. The user reviews/corrects the result before the doctor uses it for protocol-based guidance. The request has a 30-second SDK timeout and safe errors for missing credentials, rate limits, and network failures.

Both run through the backend, which also serves the static frontend and this README.

Streaming is not exposed by the current doctor API: it returns a complete JSON reply with triage metadata, while urgent medical guidance is assembled from deterministic checks and reviewed protocols. Model tool/function calling is not enabled because no external model action is appropriate for the governed first-aid flow.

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
│   │   ├── emergencies.js  GET /api/emergencies       — gated catalogue + search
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

The frontend creates an anonymous browser session through `POST /api/auth/session`. The opaque random cookie is `HttpOnly`, `Secure`, and `SameSite=Strict`; only a SHA-256 token hash and session metadata are persisted. Patient-data routes require that cookie and filter records by its owner. Emergency guidance and hospital lookup remain public without a session. CORS allows only the configured same origin; mutating cookie-authenticated requests require a matching `Origin`.

**Stored data and retention:** incident records contain an emergency type, severity, optional location/coordinates, victim count, description, status, and timestamps; reporter names and phone numbers are not accepted. Reminders contain only a short title, optional emergency type, due/delivery state, and timestamps. Sessions contain an owner ID, token hash, last-seen time, and expiry. Incidents are removed after 90 days, reminders after 30 days, and inactive sessions after 30 days; cleanup runs at startup and every six hours. `DELETE /api/me` removes the current session's incidents, reminders, and session. The UI also removes its saved communication preference and legacy local reminder key. Doctor messages and images are not stored by this app, but are sent to configured AI/reference providers when those features are used; check their retention and training terms before deployment.

On startup, legacy incident/reminder rows without an owner ID are discarded rather than exposed to a new browser session; legacy reporter-name and phone fields are stripped. The anonymous session is not an account: losing its cookie loses access to its records. The JSON database is plaintext and depends on host-volume permissions and disk security; at-rest encryption is not provided.

API request limits are 64 KiB for JSON, 12 MiB decoded for images, and 17 MiB for image-analysis JSON. Per-IP limits are 120 requests/minute generally, 10/minute for doctor requests, and 3/minute for image analysis. Behind a reverse proxy, confirm that network-level rate limiting also uses the real client IP; this server intentionally uses the direct peer address rather than trusting caller-supplied forwarding headers.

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
