# FirstMinute distress-service demo

This is a local demonstration, not an emergency-response service. Do not enter real contacts or rely on it for emergencies. Call 112 directly if someone needs immediate help. No real SMS or third-party contacts are used.

## Start the stack

For the database-free local workflow, see [LOCAL-RUN.md](./LOCAL-RUN.md).
Run alert-api with `npm run dev:memory`, then start dashboard and user-web in
separate terminals. The Docker Compose stack below is optional. The memory
repository resets when alert-api exits; the workflow is **verified in memory
only**.

From the repository root, run:

```sh
docker compose up
```

Open the SOS application at `http://user.localhost:3002`, the agency dashboard at `http://dashboard.localhost:3001`, and the existing FirstMinute first-aid application at `http://localhost:8787/firstminute.html`. The distinct app hostnames keep dashboard cookies scoped away from the user app. The first-aid application and 112 link remain available without logging in or granting distress consent.

Development-only dashboard accounts are seeded by the alert API's memory-mode
startup; seeding is disabled outside `NODE_ENV=development`:

| Username | Agency | Routes |
|---|---|---|
| `demo-police` | Police | Security |
| `demo-lastma` | LASTMA | Security |
| `demo-frsc` | FRSC | Security |
| `demo-civil-defence` | Civil Defence | Security |
| `demo-hotline` | National Emergency Hotline | Security and medical |
| `demo-ambulance` | Ambulance | Medical |
| `demo-hospital` | Hospital | Medical |
| `demo-fire-service` | Fire Service | Medical |

The memory-mode defaults are `DEMO_PASSWORD=DemoOnlyLocal2026` and `DEMO_TOTP_SECRET=JBSWY3DPEHPK3PXP`. To get a current authenticator code, run:

```sh
node --input-type=module -e "import {generateTotp} from './services/alert-api/src/agency-auth.js'; console.log(generateTotp(process.env.DEMO_TOTP_SECRET || 'JBSWY3DPEHPK3PXP'))"
```

These are public local-development credentials, not real agency accounts. Do not use them outside a local demo. The memory seed refuses to run unless `NODE_ENV=development`.

## Three-minute walkthrough

1. **0:00–0:30 — Safety and consent.** Point out that 112 and first-aid guidance are available before setup. In the SOS app, read the consent text, add a dummy contact if desired, enter distinct cancel and duress PINs, check the explicit consent box, and save.
2. **0:30–1:10 — Security alert.** Sign in to `demo-police` with the development password and current TOTP code. Tap SOS three times within two seconds and wait for the counter window to close. Show the routed security alert, location, timer, alarm, and flashing banner. Acknowledge the alarm, accept the alert, and confirm the other agencies no longer see it.
3. **1:10–1:55 — Medical alert and close.** Trigger four taps for a medical alert. Sign in as `demo-ambulance` or `demo-hospital`, accept, and close. Confirm that the active coordinates and contact snapshot are deleted while a minimal audit record remains.
4. **1:55–2:35 — Cancel, duress, and escalation.** Trigger another alert and enter the regular PIN to cancel; it remains visible as “Cancelled by user” until the accepting agency closes it. Trigger one more and enter the duress PIN: the user sees the same cancellation acknowledgement, while the agency dashboard silently shows the duress flag. For escalation, use a short test timeout and verify routing to the hotline.
5. **2:35–3:00 — Service boundaries.** Show the disabled “Request live audio/video – pilot feature” control. Explain that delivery uses a masked SMS stub, there is no power-button listener or streaming, and all accounts and secrets are local demo values.

Use only dummy coordinates and contact details. All platform behaviors are **verified in memory only**. See [DB-DEBT.md](./DB-DEBT.md) for the later PostgreSQL verification checklist and [SECURITY-SCOPE.md](./SECURITY-SCOPE.md) before any deployment.
