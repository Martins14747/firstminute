# Agency platform roadmap

## Platform Phase 2 checkpoint

This checkpoint is scoped to the agency platform and runs against the
`InMemoryRepository`. Every completed behavior below is **verified in memory
only**; nothing is considered complete for production until its PostgreSQL
implementation and real-database verification are done. See [`DB-DEBT.md`](./DB-DEBT.md).

### Phase 2 behaviors

1. **Development mode:** `npm run dev:memory` starts alert-api without a
   database. It seeds the eight demo agencies and their dispatcher accounts
   only when `NODE_ENV=development`; other modes fail closed. **Verified in
   memory only.**
2. **User cancel:** a valid normal PIN marks an alert “Cancelled by user” and
   stops location updates and media-token access. Its last location remains
   visible until the accepting agency closes it. **Verified in memory only.**
3. **Duress PIN:** the user sees the same cancellation acknowledgement as a
   normal PIN; the alert remains active and the duress indicator appears only
   on the agency dashboard. Media-token access is revoked. **Verified in
   memory only.**
4. **Routing and acceptance:** security routes to Police, LASTMA, FRSC, Civil
   Defence, and the National Emergency Hotline; medical routes to Ambulance,
   Hospital, Hotline, and Fire Service. All eligible agencies see an
   unaccepted alert; after acceptance, only the accepting agency sees it.
   Concurrent in-memory accepts produce one winner. **Verified in memory only.**
5. **Escalation:** after the configurable timeout (45 seconds by default),
   unaccepted alerts route to the Hotline and are marked escalated. Tests use an
   injected clock. **Verified in memory only.**
6. **Close and retention:** only the accepting agency can close. The close
   records dispatcher and outcome, removes locations, contact snapshots,
   outbox entries, and media tokens, and leaves a minimal audit. Open alerts
   older than 24 hours are flagged for supervisor review, not deleted.
   **Verified in memory only.**
7. **Agency security:** individual accounts, dispatcher/supervisor/admin roles,
   password verification, TOTP MFA with one-use counters, tenant isolation,
   rate-limited logins, and dispatcher view/accept/close/escalation audit
   entries are exercised in memory. **Verified in memory only.**
8. **Dashboard:** the pending-alert banner flashes until acceptance; an
   acknowledge control silences the alarm without hiding the banner. Local
   Leaflet displays OpenStreetMap tiles, latest location updates, elapsed
   time, and Cancelled by user, Duress, Escalated, and Stale badges.
   **Verified in memory only.**
9. **Rate limits:** alert creation has no request-count quota; dashboard
   routes and authentication retain their own limits. **Verified in memory only.**
10. **Service stubs:** API SMS is a masked local stub (Android offers a
    prefilled composer only). There is no live media streaming or real
    emergency-service dispatch. **Verified in memory only.**

### Checkpoint exit gate

- Full tests, typecheck, and lint pass against the in-memory implementations.
- Local browser walkthrough exercises demo security/medical alerts through
  agency acceptance, normal cancel, duress, close, and timeout escalation.
  The Android power-transition trigger is a separate device-specific prototype
  and must be validated on supported hardware.
- No production readiness is implied. PostgreSQL schema/transaction work,
  race tests, privacy/deletion checks, backup/recovery, and operational review
  remain outstanding as listed in `DB-DEBT.md`.

## Next phase (blocked on this checkpoint)

Do not treat this plan as authorization to connect to a database. When
explicitly resumed, implement the items in `DB-DEBT.md` behind the existing
repository contract, run the real-Postgres verification suite on a dedicated
test database, and update each behavior's verification label only after its
real-database evidence is captured.
