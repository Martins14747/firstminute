# PostgreSQL follow-up debt

## Verification status

Migrations `001`–`005` have been applied to the long-lived, non-expiring Neon
`demo-persistence` development branch, and eight demo agencies/accounts have
been seeded there. A real-PostgreSQL check verified security-report creation,
idempotency, GPS accuracy, case-insensitive jurisdiction routing/listing,
read-after-reconnect persistence, and seven-day expiry in an isolated schema.
The branch is for development, not production.

A signed browser flow on Neon also created a dummy medical alert with no
contacts, sent two location updates using synthetic coordinates, verified the
persisted trail/latest coordinates, then cancelled it. Both update requests
returned success; the temporary alert and setup rows were removed afterward.
The broader checklist below remains open for alert, device, agency, audit, and
outbox behavior not specifically verified here.

## Repository and schema work to implement or confirm

1. **Agency directory and routing tables:** persist enabled agencies,
   jurisdiction, role-to-alert-type routes, priority, and their ordered
   candidates. Verify the exact five security and four medical destinations,
   jurisdiction filtering, and that accepted alerts disappear from every
   non-winning tenant.
2. **Device and setup data:** persist registered device public keys, revocation
   state, replay nonces, consent/PIN hashes, jurisdiction, and selected
   contacts. Verify nonce uniqueness/expiry and that raw PINs are never stored.
3. **Alert/idempotency state:** persist active/cancelled status, device and
   idempotency key, type, latest location, route order/current agency,
   accept deadline, acceptance dispatcher/time, duress, escalation, stale
   flag, and timestamps. Enforce unique `(device_id, idempotency_key)`.
   Canceled alerts are now excluded from escalation/rerouting and covered by
   regression tests. Verify concurrent duplicate alert creation returns one
   alert.
4. **Location trail:** `alert_locations` is present, and signed updates now
   atomically update the latest coordinates and append history. The Neon
   browser flow verified persistence; regression tests cover wrong-device and
   post-cancel rejection. Still verify event-stream/dashboard propagation and
   no new points after close against real Postgres.
5. **Contact snapshots and media tokens:** persist the alert-time contact
   snapshot and short-lived token hashes. Verify normal cancel and duress
   revoke media tokens immediately; close deletes tokens and contact snapshots.
6. **Dispatcher accounts and MFA:** persist users, agency, enabled state,
   role, password hash, TOTP secret, and last-used TOTP counter. Consume a TOTP
   counter with an atomic conditional update. Verify duplicate/replayed login
   codes cannot authenticate two sessions.
7. **Dispatcher audit and minimal close audit:** persist per-action
   `(alert, agency, dispatcher, role, action, time)` and a separate minimal
   closed-alert record containing only alert ID, type, created/closed times,
   agency, dispatcher, and outcome. Verify view, accept, close, escalation,
   denied cross-tenant actions, and that audit payloads contain no coordinates,
   contact details, PINs, or message content. Define durable deduplication for
   the in-memory 60-second view-audit cooldown across multiple API instances.
8. **Durable outbox:** persist alert/cancel/close agency events and SMS work,
   retry time/count, and delivery status. Claim work atomically so concurrent
   workers cannot deliver the same item; verify retries and no delivery after
   cancel/close. SMS remains a stub until separately approved.
9. **Dashboard sessions and limits:** decide explicitly whether sessions remain
   process-local or are stored/revoked durably. Verify cookie expiry/logout,
   login and dashboard rate limits, and that alert creation remains
   unthrottled under concurrent real requests.
10. **Schema migrations:** inspect existing migrations before adding schema.
    Add only the missing columns, constraints, indexes, or tables above; keep
    every data deletion and minimal-audit write in one transaction. Never
    widen access to personal data to simplify a query.

## Real-database tests required

- **Concurrent accepts:** launch two transactions for different eligible
  agencies at once; exactly one accepts and the loser cannot read the alert.
- **Concurrent escalation:** multiple workers process one deadline; exactly
  one reroute/event/audit transition occurs, to Hotline.
- **Timeouts:** exercise just-before, at, and after the configured deadline;
  include the 45-second default and cancellation/accept races.
- **Close/deletion:** close by the winning agency and assert location-trail,
  contact-snapshot, active alert, media-token, and outbox cleanup plus the
  minimal audit record; reject wrong-agency and unaccepted close attempts.
- **Cancel and duress:** normal cancel retains the last location until close;
  duress remains active and only the agency response reveals the flag; both
  revoke media tokens immediately and stop media access.
- **Stale alerts:** an open alert at 24 hours is flagged exactly once and is
  not deleted; a closed alert is not newly flagged.
- **Isolation and MFA:** prove tenant scoping, role permissions, single-use
  TOTP counters, and audit attribution across separate database connections.
- **Location updates:** verify signed ownership, ordered history, latest map
  coordinates, invalid inputs, and no writes after cancel/close.
- **Outbox and restart:** verify worker claims, retries, deduplication, and
  recovery after API/worker restart without exposing contact data in logs.
- **Idempotency and rate limiting:** verify repeated/concurrent create requests
  produce one alert and real alert creation has no request-rate quota while
  login/dashboard limits still apply.
- **Retention and failure paths:** induce transaction failures during close,
  device deletion, and stale flagging; verify rollback preserves a consistent
  state and no partial personal-data deletion.

## Known in-memory-mode limitations

- The memory repository loses agencies, accounts, alerts, sessions, audits,
  tokens, and pending work when its process exits. **Verified in memory only.**
- Its single-process accept operation is not evidence of cross-process or
  database transaction safety. **Verified in memory only.**
- In-process pub/sub is not durable and cannot deliver events across multiple
  API instances. **Verified in memory only.**
- Per-process view-audit cooldowns are not coordinated across instances.
  **Verified in memory only.**
