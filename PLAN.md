# FirstMinute improvement plan

This plan was approved with the requested ordering. Each implementation step is a small, reviewable change, with tests written first, existing tests kept green, and no push to `origin/main` without your approval.

## Prerequisite decision: TypeScript

The checked-out app is plain JavaScript with an inline JavaScript frontend, not TypeScript. To meet the strict-TypeScript requirement without a risky rewrite, the proposed approach is to establish strict TypeScript tooling and migrate safety-critical logic incrementally (starting with emergency classification/response boundaries), then extract and migrate the inline UI in small slices. Please approve this approach or clarify that the current JavaScript stack is intentional before Phase 3.

## Current approved execution sequence

1. **Urgent path before classification/web:** complete. Deterministic urgent cases bypass hosted classification and reference lookup.
2. **Publication gate for all UI guidance:** complete. Emergency UI/API are gated; drafts fall back to 112 and nearest hospital. Protocols still need clinician approval before any steps appear in production.
3. **Video clearance/review gate:** not started.
4. **Patient-data API security:** not started.
5. **Incremental TypeScript migration:** not started.

Do not begin other feature work until this approved sequence is complete. Do not push to `origin/main` without approval.

## Broader improvement roadmap (deferred)

### 1. Making urgent handling immediate

- Add tests that use a deliberately slow/failing classifier and prove urgent input returns the deterministic escalation without waiting for any LLM or web request.
- Use the deterministic safety result before any network-bound work; keep web references restricted to unanswered, non-urgent informational questions.
- Add explicit timeout/abort and visible failure behavior for non-urgent AI requests. Never let a provider failure block basic emergency guidance.
- **Exit checks:** urgent test cases make zero classifier/reference calls; escalation appears first; existing Doc. Jr and route tests pass.

### 2. Enforcing clinical-content and media release gates

- Inventory frontend, API, and Doc. Jr content; agree on the reviewed, version-controlled source of truth and clinician approver/ownership.
- Prevent unreviewed/draft instructions from appearing in the emergency UI or production fallback. Add a fail-closed test for every rendered scenario.
- Add a catalog status schema and make media serving/generation conditional on explicit rights clearance and clinical review. Keep all existing uncleared videos out of the shipped experience until their status is resolved.
- Verify Nigerian emergency contacts and hospital directory details before presenting them as actionable.
- Add the requested `CONTENT-GUIDE.md`, including source provenance, review/sign-off, revision/versioning, release and rollback steps.
- **Exit checks:** production UI/API expose only approved content; unapproved media is neither bundled nor served; content approval is auditable.

### 3. Securing patient-data and AI endpoints

- Decide whether incident/reminder server APIs are needed; otherwise remove them from public exposure. If retained, add appropriate authentication/authorization, per-user access, rate limits, input schemas, retention/deletion policy, and safe defaults.
- Add bounded AI request/concurrency limits and strict image type, dimension, and byte validation before provider calls.
- Harden static path containment, security headers, and error responses; fix unsafe DOM interpolation for stored reminder values.
- Document exactly what data is sent to external providers and make provider retention/model-training terms a deployment gate.
- **Exit checks:** automated tests prove cross-origin/unowned data cannot be read or changed, payload limits hold, and user-entered content is rendered as text.

### 4. Building the emergency-first interaction

- Convert scenario detail into a calm large-text flow with one action per screen, clear progress, an always-visible 112 control, and concise next/back controls.
- Put call/escalation and the first action ahead of secondary content. Keep call routing and basic steps available without the LLM.
- Cover CPR/cardiac, severe bleeding, burns, head injury, falls/fractures, poisoning, and snake/scorpion bites.
- Make controls keyboard/screen-reader operable, preserve focus on screen changes, announce status changes, and validate contrast/tap sizes.
- **Exit checks:** E2E tests for every scenario, including call-first ordering, persistent emergency action, and a complete forward/back path.

### 5. Hardening classification against Nigerian inputs

- Create a versioned, labeled set covering English, Nigerian English, Pidgin, Yoruba keywords, misspellings, vague descriptions, negation, and mixed symptoms.
- Make unclear/high-risk cases escalate or ask a concise clarifying question; do not allow a confident classifier to suppress deterministic escalation.
- Report overall and severity-weighted accuracy, especially false negatives for serious emergencies; review the data with local clinicians/language reviewers.
- **Exit checks:** repeatable evaluation with published counts and weighted results; no high-risk false negatives in the agreed acceptance set.

### 6. Improving input choices

- Keep text input, but route free-text descriptions into the emergency flow rather than treating them as a category-only search.
- Add one-tap emergency tiles for stressful/no-typing situations.
- Add opt-in voice input and read-aloud only after text flow is safe; explain microphone use, handle unavailable/offline speech, and never delay call/steps.
- **Exit checks:** E2E coverage for typed, tile, voice permission-denied, and read-aloud paths; urgent paths remain local and immediate.

### 7. Reviewing no-supplies alternatives

- Have clinicians review conservative alternatives for each scenario and common household materials in Nigeria; do not add an alternative just to satisfy a quota.
- Label alternatives clearly and include when not to improvise or when to seek emergency care.
- **Exit checks:** each released alternative has reviewer/source/version metadata and focused content-schema tests.

### 8. Supporting offline and low-bandwidth use

- Add a minimal installable PWA and service worker that cache only approved emergency content and the essential app shell; test cold start and updates with no network.
- Optimize image transfer and avoid automatic media downloads; add a data-conscious media option and measure payload/performance on a low-end Android/slow-network profile.
- **Exit checks:** offline tests for emergency content, bounded initial transfer, and verified cache update/rollback behavior.

### 9. Showing sources and uncertainty

- Show content source/version for each approved step and a clear, concise role disclaimer.
- Keep MedlinePlus citations visually separate from core guidance and preserve strict trusted-origin validation; show offline/unavailable states without blocking instructions.
- **Exit checks:** browser tests verify source labels, reference separation, trusted links, and no-reference urgent requests.

### 10. Improving follow-up and conversation safely

- Keep reminders and incident summaries local by default; make export/share explicit and avoid server persistence unless a user deliberately opts in.
- Add concise “what to watch for” follow-up from reviewed content; do not imply a diagnosis or that a reminder replaces care.
- Keep general conversation separate from medical triage, with safety routing taking priority and no training or silent retention.
- **Exit checks:** tests verify local-only defaults, user deletion, safe conversation boundaries, and that chat never delays emergency responses.

### 11. Adding an approved-media pipeline hook

- Add a typed catalog record/status gate for rights-holder/license review, provenance, privacy/consent, and clinical review.
- Build only the import/validation hook; do not add or train on any media during this step. Reject missing, pending, or `NOT_CLEARED` records.
- **Exit checks:** tests prove only explicitly cleared records can be referenced by a build; no media is added without separate approval.

### 12. Polishing and release checks

- Apply a consistent design system, light/dark modes, and clear loading/error/empty states without increasing emergency-path latency.
- Complete strict TypeScript migration for remaining application logic, remove `any`, and add lint/format/type-check jobs to CI.
- Update README, `CONTENT-GUIDE.md`, data/privacy notes, and deployment documentation. Review the full suite, E2E scenarios, accessibility checks, security checks, and Docker build.
- **Exit checks:** CI is green; no unreviewed medical instructions/media ship; release notes list remaining clinical and operational risks.

## Approval gate

Step 1 is complete. I will summarize its change, tests, and remaining risks, then wait before starting Step 2.
