# Distress services: security scope and pilot gaps

The distress stack is a demo. It must not be used to request real dispatch or as a substitute for emergency services. The existing FirstMinute emergency guidance and 112 escalation remain usable without logging in or consenting to distress setup.

## Architecture implemented

- `services/alert-api` owns alert lifecycle, jurisdiction routing, escalation, PIN/duress handling, retention, audit, SMS stubs, and realtime events. Active records, contacts, locations, and outbox entries use PostgreSQL migrations/repositories; tests use an isolated in-memory PostgreSQL-compatible database.
- `apps/dashboard` is a separate-origin agency UI/server. Its HttpOnly/SameSite cookie session is independent from the user device identity; it calls the alert API using a scoped bearer token and has no access to the alert database.
- `apps/user-web` registers a P-256 device public key and signs requests with timestamp, nonce, method, path, and body digest. The dashboard does not share cookies with the user app.
- Routing considers alert type, agency role mapping, and state/LGA. Acceptance is exclusive to the accepting tenant. Unaccepted alerts are re-routed after the configured timeout.
- Alert creation persists the alert and notification outbox before acknowledging. SMS and agency-push deliveries have retry state; realtime uses an in-process pub/sub interface.
- Alert close/cancel removes precise coordinates and alert contact snapshots and preserves a minimal audit. PIN values are salted and hashed. Structured logs omit names, numbers, coordinates, PINs, and message bodies.
- Per-service CORS allowlists, CSP, signed device requests with replay nonces, separate endpoint rate limits, agency password hashing, TOTP replay protection, roles, and dispatcher action audits are implemented.
- The dashboard's location plot is schematic and local. The exact coordinates are shown without sending them to an external map provider. Live media remains disabled and no audio/video is recorded or streamed.

## Known gaps — not production-ready

- **No real SMS or emergency dispatch.** The stub only writes a masked recipient line. There is no 112, police, ambulance, LASTMA, FRSC, or hospital integration.
- **No power-button detection.** SOS is an on-screen three-/four-tap simulation only.
- **No live media.** There is no capture, recording, or streaming. The short-lived media-token endpoint is only a placeholder and does not issue stream access.
- **Demo accounts and shared demo MFA seed.** The local seed creates public police/ambulance/hospital accounts. It is prohibited in production; replace it with verified agency onboarding and individually provisioned MFA.
- **Prototype authentication and key lifecycle.** Device registration has no external identity proofing or recovery, revocation UI, secure hardware binding, or independent key-attestation. The browser stores a non-extractable signing key in IndexedDB but this does not protect against a compromised device/browser.
- **Availability limits.** Pub/sub is process-local, dashboard sessions are in-memory, there is no multi-region deployment, external queue/broker, dead-letter workflow, or tested failover. Persistent outbox retries depend on the API worker running.
- **PostgreSQL operations are not production hardened.** Encryption at rest, managed secret/key rotation, backups/PITR, access reviews, tamper-evident audit, and restore drills are not configured here.
- **Escalation is operationally unverified.** Jurisdiction data, agency availability, priorities, and escalation timing require agency sign-off and field exercises.
- **Map and location limits.** The dashboard shows coordinates on a local schematic, not roads, dispatch boundaries, or navigation. GPS can be stale or inaccurate, and geolocation may be unavailable.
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
