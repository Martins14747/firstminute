# FirstMinute audit

**Scope:** the FirstMinute app repository (`download/`, `server/`, `scripts/`, tests, deployment files, and docs). The sibling `firstminute-ai` research folder is separate and is not part of this app audit. The working tree already had modified README, frontend, prompt, and analysis-test files; this audit did not change those files.

**Implementation note:** despite the project description, the app has no first-party TypeScript source. The UI is a single HTML file with inline JavaScript; the backend and scripts are JavaScript/CommonJS. `package.json` has no TypeScript, lint, format, or type-check scripts.

## Implementation status update (Steps 3–4)

The findings below are the original audit snapshot. Since it was written, the video gate (Finding 3) and patient-data hardening (Findings 6–7) have been implemented. `scripts/server.js` and its test have been removed (Finding 9); the single backend is `server/server.js`. Incident and reminder APIs now require owner-scoped anonymous sessions, production CORS is exact-origin only, mutation requests require same-origin checks, request sizes and fields are validated, and fixed per-IP rate limits are applied. Logs now allow only a small safe metadata set. CSP nonce headers, browser-side deletion controls, and scheduled retention cleanup were added.

Remaining deployment caveats include the single-process JSON database, dependence on the configured reverse proxy for HTTPS and canonical `FIRSTMINUTE_PUBLIC_ORIGIN`, rate limits keyed to the direct peer IP, and third-party AI/reference-provider retention terms. The original implementation observations below should be read as historical findings, not the current behavior.

## Architecture and data flow

```text
Browser
  ├─ Home search / emergency cards ──> inline EMERGENCIES data in firstminute.html
  ├─ Doctor chat ──POST /api/doctor──> doctor route
  │                                      └─ Doc. Jr: safety patterns → local RAG
  │                                         → hosted LLM classification → protocol
  │                                         → optional MedlinePlus references
  ├─ Camera ──explicit browser permission + capture──> POST /api/analyze
  │                                                   └─ hosted vision model
  │                                      user reviews description → Doctor chat
  ├─ Video button ──POST/status/stream──> provider video generation → MP4 cache
  ├─ Hospital finder / emergency detail ──> frontend hardcoded data
  └─ Reports and reminders ──> browser state/localStorage and share targets

Node HTTP server
  ├─ Routes, JSON-file incident/reminder APIs, static file serving, video cache
  └─ Doc. Jr CommonJS engine + 10 JSON protocols
```

- The main server entry point is [`server/server.js`](server/server.js); it serves the static page and API. [`scripts/server.js`](scripts/server.js) is a second, older server entry point with overlapping doctor, vision, video, and static-serving code.
- The main emergency search is a local substring/tag filter. It does not submit the typed description to the doctor. Doctor requests include the current message, selected context, bounded recent history, and optional style preference.
- Doc. Jr loads ten protocol JSON files. It detects safety signals, retrieves candidate protocols locally, optionally asks the hosted LLM to classify, selects a deterministic protocol, and conditionally requests MedlinePlus background references when there is no protocol, no escalation, and the text looks like an information request. MedlinePlus results are shown as links/snippets, not protocol steps.
- Before Step 2, clinical instructions were duplicated in the frontend, `server/data/emergencies.js`, and Doc. Jr's JSON protocols. Step 2 removed the frontend emergency instructions and now loads guide content only through the gated emergency API. `server/data/emergencies.js` still contains legacy context, and video prompts/captions remain separate and ungated pending the video-clearance step.
- Camera preview/capture is initiated by a user action and browser permission. Choosing analysis sends the captured data URL to the configured vision provider; the user can review and confirm the description before asking the doctor. The UI states that the image is sent for analysis, but the code cannot establish the provider's retention or training policy.
- Reports are assembled and shared from the browser. The backend also exposes incident/reminder CRUD APIs backed by `server/data/db.json`; the current page does not call those APIs. Doctor conversation history is held in page memory for the session; communication preferences and reminders use browser localStorage. The app does not train a model on chats.
- Video prompts can create and persist MP4s in `download/videos/`; the repository currently contains cached CPR and snake videos. The media catalog/review status is not connected to the app's serving or generation path.

## Findings ranked by severity

**Step 1 update:** Finding 1 below was addressed after this baseline audit. Recognized life-threatening signals now bypass hosted classification; a regression test also verifies no reference search occurs and a direct choking report selects choking guidance.

**Step 2 update:** Finding 2's production UI/API bypass was addressed. The emergency detail API now exposes only gate-retrievable protocols, includes publication/reviewer/date metadata, and always provides escalation. The main UI no longer embeds emergency steps or a separate CPR instruction screen; it renders API guidance only when status is approved and otherwise shows Call 112 and nearest-hospital actions. All ten current protocols are still drafts, so production currently displays no protocol steps until clinician review and approval. Video content remains a separate unresolved release-gate risk (Finding 3).

### Safety-critical

1. **(Resolved in Step 1) Urgent requests previously waited for hosted classification.** Before the change, Doc. Jr computed `mustEscalatePre` but still awaited the LLM. It now skips classification when the deterministic safety layer detects a life-threatening signal. The focused regression test verifies a direct choking report returns local protocol steps without classifier or reference-search calls. Broader language coverage remains untested and belongs to the later classification step.
2. **(Production emergency UI/API gate addressed in Step 2; approval remains pending.)** All ten Doc. Jr protocols are marked `draft` (`server/docjr/protocols/index.json`). The emergency API now uses the same draft gate as Doc. Jr and the UI refuses to render draft guidance, always showing escalation instead. No protocol steps will appear in production until protocols have a named reviewer, valid review date, and approved status. Legacy server data and unreviewed media remain separate follow-up risks.
3. **Instructional video assets have no clearance gate.** The app serves bundled CPR and snake MP4s and can generate/retain additional instructional videos (`server/lib/videoStore.js`, `server/routes/video.js`). Neither the cached assets nor generated output are required to have a `CLEARED` catalog record or clinical approval before display. A disclaimer does not establish accuracy or clearance.

### High

4. **The main “describe what’s happening” input is search, not triage.** The home input only filters names, tags, and summaries (`download/firstminute.html`, around lines 1445–1462); no match produces a generic empty message. It does not classify free text, recognize misspellings or Nigerian languages, or automatically route an unknown description to emergency help. The user must discover and open the separate Doctor tab.
5. **Emergency presentation is not an immediate, guided flow.** The SOS bar is in normal document flow, not fixed/sticky (`download/firstminute.html`, `.sos` around line 137). Opening an emergency places the full list of steps on one page, with no one-action-per-screen progress flow (`openEmergency`, around lines 1494–1515). Step completion uses clickable `div`s rather than keyboard-operable controls. The 112 control can scroll away.
6. **Public APIs expose and mutate sensitive records without access controls.** Incident list/detail/create/update/delete and reminder endpoints have no authentication or ownership checks (`server/server.js`, `server/routes/incidents.js`, `server/routes/reminders.js`). The JSON database stores descriptions, locations, reporter names, and phone numbers (`server/lib/db.js`). JSON responses set `Access-Control-Allow-Origin: *` (`server/lib/http.js`). The README also warns that the APIs have no authentication or built-in rate limiting.
7. **Paid/large AI operations have no general abuse limit, and image size policy is not enforced as configured.** The server accepts a 15 MB JSON body; `maxImageBytes` is declared in `server/config.js` but `analyzeRoute` does not use it (`server/config.js`, lines 24–25; `server/routes/analyze.js`). Camera capture sends a full-resolution canvas image. Doctor, vision, and video-generation endpoints have no shared request rate/concurrency limit, creating cost and availability risks on a public deployment.
8. **Hospital contact data is explicitly unverified.** `server/data/hospitals.js` says phone numbers are illustrative and must be verified; the README repeats that caveat. Presenting an unverified facility number or emergency routing information during a crisis can misdirect users.
9. **A legacy server path can drift from the current safety behavior.** `scripts/server.js` duplicates API/server logic; its vision prompt asks the model to suggest a likely first-aid category, unlike the stricter main `server/routes/analyze.js` description-only flow. Tests still start this alternate server. Two entry points increase the chance that safety fixes and deployment behavior diverge.

### Medium

10. **Online reference lookup can add a long non-urgent wait and carries residual privacy risk.** The MedlinePlus client has an 8-second timeout (`server/docjr/src/reference_search.cjs`) and a failed lookup is handled as abstention, which is safe but can be slow. The current message is sent after basic identifier/query cleanup; this is not comprehensive de-identification. Doctor classification and general conversation also send user text/history to the configured external AI provider. Application code does not train on conversations, but provider retention/training terms are outside the repository's control.
11. **Reminder text is inserted into HTML without escaping.** `renderReminders()` interpolates localStorage-backed `name` and `note` into `innerHTML` (`download/firstminute.html`, around lines 1875–1888). Other paths, such as doctor text formatting and the camera description, do escape or use text nodes. Treating browser-stored user text as HTML creates a DOM-injection risk on shared devices or when storage is modified.
12. **Offline support is not a deployable PWA.** The HTML contains emergency data and can be opened as a local file, but there is no manifest or service worker to install the deployed app or cache a reliable offline shell/content set. API-dependent features fail without a backend/network. This is weaker than dependable offline use on intermittent Nigerian mobile data.
13. **Accessibility and emergency readability need validation.** Some controls have labels and reduced-motion CSS exists, but chat updates are not announced as a live region, screen changes/modal do not manage focus, and checklist actions are not semantic buttons. Many instruction and helper-text styles are small. No automated accessibility or assistive-technology tests protect these flows.
14. **TypeScript and strictness requirements are unmet.** The application source is JavaScript, the router JSDoc uses `any`, and CI has no type-check/lint/format stage. The project needs an explicit incremental TypeScript migration strategy before new safety-critical code can satisfy the stated standard.
15. **Validation and error handling are inconsistent.** `readJSON()` accepts valid JSON primitives; for example, `null` can cause property access errors in the doctor route rather than a clear 400. Incident updates copy values without the field validation used at creation. Some API error responses return upstream exception details. The static path guard uses a raw `startsWith(DOWNLOAD_DIR)` check, which is weaker than a path-boundary-aware containment check and merits hardening.

### Low

16. **Low-bandwidth/performance costs are not measured.** The inline HTML is about 150 KB and includes substantial CSS/JS; the two bundled videos add about 3.3 MB and generated 1280×720 videos can be expensive to stream. Video generation is user-triggered (good), but there is no data-saver mode, responsive media policy, or documented 3G performance budget. Blur/fixed-gradient effects may also be costly on low-end devices.
17. **Documentation is inconsistent and no clinician update guide exists.** The root README has newer safeguards, while `download/README.md` describes an older vision prompt/flow and older feature claims. There is no `CONTENT-GUIDE.md` describing clinical review, approval, versioning, and release procedure.

## Test coverage and gaps

**Observed validation:** `npm.cmd test` passed **89 tests** (0 failures) during this audit. CI runs `npm ci`, `npm test`, and a Docker build (`.github/workflows/ci.yml`).

**What is covered:** utility/data behavior; API integration for major routes; a synthetic 100-scenario Doc. Jr corpus with protocol-match and life-threat escalation assertions; reference URL allowlisting, sanitization, cache, failure and non-urgent gating; basic conversation boundaries; vision input/output helper validation; and one legacy-server doctor request.

**Important gaps:**

- Tests disable the hosted LLM for the integrated corpus. They do not prove an urgent request returns before a slow/hung classifier or that the live default configuration preserves the fastest path.
- The 100 scenarios are synthetic English cases; there is no labeled set for Nigerian English/Pidgin/Yoruba, misspellings, vague inputs, negation, confusing multiple emergencies, or weighted false-negative reporting.
- There are no browser end-to-end tests for any emergency scenario, UI call-first order, phone control persistence, keyboard/screen-reader operation, camera permission/explanation, or real offline behavior.
- No production-mode test proves every displayed instruction is clinician-approved and all non-cleared media is blocked.
- No tests cover abuse/rate limits, sensitive-data access controls, DOM injection, security headers, image byte/dimension caps, malformed-but-valid JSON, or report/reminder retention.
- Existing tests assert data shape and presence, not clinical correctness, source currency, Nigerian emergency-number reliability, or clinician sign-off.

## Existing safeguards worth preserving

- Production Doc. Jr configuration excludes draft protocols by default unless explicitly opted in (`server/routes/doctor.js`).
- The deterministic safety pattern layer can force emergency escalation independently of the LLM; MedlinePlus is gated off for matched protocols and escalation cases.
- MedlinePlus links are restricted to HTTPS `medlineplus.gov`; snippets are bounded and presented as background references.
- The vision UI explains that analysis is not a diagnosis and asks the user to review/confirm the generated description before continuing.
- Conversation preferences are user-controlled browser storage; chat history is not used by this app to train a model.
- The app has an unprivileged Docker runtime, and its JSON database documents its single-process limitation.
