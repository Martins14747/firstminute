# Distress services: security scope and pilot gaps

The distress stack is a demo. It must not be used to request real dispatch or as a substitute for emergency services. The existing FirstMinute emergency guidance and 112 escalation remain usable without logging in or consenting to distress setup.

Every implemented distress-platform behavior described below is **verified in
memory only**. The local `InMemoryRepository` is not durable, and no
PostgreSQL-backed behavior is considered done until real-database verification
is completed. See [DB-DEBT.md](./DB-DEBT.md).

## Architecture implemented

- `services/alert-api` owns alert lifecycle, jurisdiction routing, escalation, PIN/duress handling, retention, audit, SMS stubs, and realtime events. The `dev:memory` runtime uses `InMemoryRepository`; the PostgreSQL adapter is not used by that runtime. **Verified in memory only.**
- `apps/dashboard` is a separate-origin agency UI/server. Its HttpOnly/SameSite cookie session is independent from the user device identity; it calls the alert API using a scoped bearer token and has no access to the alert database.
- `apps/user-web` registers a P-256 device public key and signs requests with timestamp, nonce, method, path, and body digest. The dashboard does not share cookies with the user app.
- Routing considers alert type, agency role mapping, and state/LGA. The demo routes security to Police, LASTMA, FRSC, Civil Defence, and Hotline; medical goes to Ambulance, Hospital, Hotline, and Fire Service. Unaccepted alerts escalate to Hotline after the configured timeout. **Verified in memory only.**
- A separately consented suspicious-activity report includes a description, current coordinates, and the device-reported GPS accuracy estimate when available; the accuracy estimate may be inaccurate. It is visible only to enabled security agencies whose configured jurisdiction matches. It does not notify emergency contacts, create an SOS alert, or enter the audible alarm/dispatch workflow. Reports expire and are deleted after seven days. The memory implementation is used by the local demo; the PostgreSQL implementation requires real-database verification.
- Alert creation persists the alert and notification outbox before acknowledging. SMS and agency-push deliveries have retry state; realtime uses an in-process pub/sub interface.
- Alert close removes precise coordinates, location history, media tokens, and alert contact snapshots and preserves a minimal audit. A normal cancel retains the last known location until agency close and revokes media tokens; duress looks like a normal cancel to the user while silently flagging the still-active alert for the agency. PIN values are salted and hashed. Structured logs omit names, numbers, coordinates, PINs, and message bodies. **Verified in memory only.**
- Per-service CORS allowlists, CSP, signed device requests with replay nonces, separate endpoint rate limits, agency password hashing, TOTP replay protection, roles, and dispatcher action audits are implemented.
- The dashboard plots alert and report coordinates with Google Maps. Its browser-restricted API key is returned by the dashboard server only to an authenticated session; the key must be restricted to the dashboard's HTTP referrers and the Maps JavaScript API. Loading the map discloses the viewed map area to Google. Location updates are sent while an SOS alert is active; a cancel stops subsequent updates. The map does not show dispatch boundaries or navigation. Live media remains disabled and no audio/video is recorded or streamed. **Verified in memory only.**
- The FirstMinute hospital finder uses the same MapLibre GL JS and public OpenFreeMap Liberty style/vector tiles, with no API key or billing setup. The app CSP allows unpkg only for MapLibre script, style, and worker assets, and `tiles.openfreemap.org` for map image and data requests. The map plots the static list of 38 hospitals, including additional facilities mapped by OpenStreetMap contributors; it does not provide routing. The public map services do not provide an SLA.

## Known gaps — not production-ready

- **No automatic SMS or emergency dispatch.** The API SMS adapter remains a
  stub; Android can open a prefilled SMS composer but does not automatically
  deliver messages. There is no 112, police, ambulance, LASTMA, FRSC, or
  hospital integration.
- **Android power trigger is a prototype.** The native foreground service counts
  rapid screen-on/off transitions as a proxy for three power-button presses.
  Android does not expose a general power-key event to ordinary apps; behavior
  can vary by device/OS and has not been validated across supported phones.
- **No live media.** There is no capture, recording, or streaming. The short-lived media-token endpoint is only a placeholder and does not issue stream access.
- **Demo accounts and shared demo MFA seed.** The local seed creates eight public demo agency accounts with a shared local MFA seed. Seeding is prohibited in production; replace it with verified agency onboarding and individually provisioned MFA.
- **Prototype authentication and key lifecycle.** Device registration has no external identity proofing or recovery, revocation UI, secure hardware binding, or independent key-attestation. The browser stores a non-extractable signing key in IndexedDB but this does not protect against a compromised device/browser.
- **Availability limits.** The memory repository, pub/sub, dashboard sessions, and notification outbox are process-local. There is no multi-region deployment, external queue/broker, dead-letter workflow, or tested failover. Restarting alert-api discards demo state. **Verified in memory only.**
- **PostgreSQL operations are not production hardened.** Encryption at rest, managed secret/key rotation, backups/PITR, access reviews, tamper-evident audit, and restore drills are not configured here.
- **Escalation is operationally unverified.** Jurisdiction data, agency availability, priorities, and escalation timing require agency sign-off and field exercises.
- **Map and location limits.** The dashboard uses Google Maps, which receives requests for the viewed map area; the hospital finder uses OpenFreeMap. GPS can be stale or inaccurate, and geolocation may be unavailable. Live-location reporting is an unverified in-memory demo behavior, not a dispatch-grade tracking service. **Verified in memory only.**
- **No pilot governance.** Clinical/legal review, privacy impact assessment, agency contracts, dispatcher training, 24/7 operations, support, incident response, and an independent penetration test are outstanding.
- **No recording/streaming controls exist.** The disabled pilot placeholder must stay disabled until a separate consent, token, access, retention, safety, and auditing design is approved.

## Required before a real pilot

1. Obtain legal, privacy, clinical, and emergency-agency approval; define data controller/processor responsibilities, lawful basis, consent, retention, escalation, and breach processes.
2. Replace demo accounts with verified agency identities, per-user MFA enrollment, role administration, revocation, dispatcher attribution, and supervised access reviews.
3. Complete threat modeling and independent security testing of device enrollment/signatures, replay prevention, agency tenant isolation, CORS/CSP, session cookies, rate limits, audit, deletion, and denial-of-service resilience.
4. Contract approved notification/dispatch providers and implement delivery receipts, idempotency, tested retry/dead-letter handling, operational monitoring, and clear non-delivery states.
5. Deploy managed PostgreSQL with encryption, secret and key management, backup/PITR, restore tests, retention enforcement across logs/backups, and incident-response monitoring.
6. Validate jurisdictions, agency routing, escalation schedules, GPS accuracy, missing/stale location behavior, accessibility, device/browser compatibility, and network-loss handling with responders.
7. Define service ownership, 24/7 on-call coverage, training, tabletop exercises, support, and a rollback plan. Do not market the system as an emergency service until these conditions are met.
