# FirstMinute distress-service demo

This is a local demonstration, not an emergency-response service. Do not enter real contacts or rely on it for emergencies. Call 112 directly if someone needs immediate help. No real SMS or third-party contacts are used.

## Start the stack

From the repository root, run:

```sh
docker compose up
```

Open the SOS application at `http://user.localhost:3002`, the agency dashboard at `http://dashboard.localhost:3001`, and the existing FirstMinute first-aid application at `http://localhost:8787/firstminute.html`. The distinct app hostnames keep dashboard cookies scoped away from the user app. The first-aid application and 112 link remain available without logging in or granting distress consent.

Local-only dashboard accounts are seeded by the alert API:

| Username | Agency | Routes |
|---|---|---|
| `demo-police` | Demo Police Dispatch | Security (police, LASTMA, FRSC roles) |
| `demo-ambulance` | Demo Ambulance Dispatch | Medical |
| `demo-hospital` | Demo Hospital Dispatch | Medical |

The local Compose defaults are `DEMO_PASSWORD=DemoOnlyLocal2026` and `DEMO_TOTP_SECRET=JBSWY3DPEHPK3PXP`. To get a current authenticator code, run:

```sh
node --input-type=module -e "import {generateTotp} from './services/alert-api/src/agency-auth.js'; console.log(generateTotp(process.env.DEMO_TOTP_SECRET || 'JBSWY3DPEHPK3PXP'))"
```

These are public local-development credentials, not real agency accounts. Do not use them outside a local demo. The seeder refuses to run when `NODE_ENV=production`.

## Three-minute walkthrough

1. **0:00–0:30 — Safety and consent.** Point out that 112 and first-aid guidance are available before setup. In the SOS app, read the consent text, add a dummy contact if desired, enter distinct cancel and duress PINs, check the explicit consent box, and save.
2. **0:30–1:10 — Security alert.** Sign in to `demo-police` with the local password and current TOTP code. Tap SOS three times within two seconds and wait for the counter window to close. Show the routed security alert, location coordinates, timer, audible alarm, and banner. Accept it; only this agency can now access it.
3. **1:10–1:55 — Medical alert and retention.** Trigger four taps for a medical alert. Sign in as `demo-ambulance` or `demo-hospital`, accept, and close. Confirm that the active coordinates and contact snapshot are deleted while the minimal audit remains.
4. **1:55–2:35 — Cancel and duress.** Trigger another alert and enter the regular PIN to cancel. Then trigger one more and enter the duress PIN: the user sees the cancellation acknowledgement, while the alert remains active with a silent duress flag for the accepting agency.
5. **2:35–3:00 — Service boundaries.** Show the disabled “Request live audio/video – pilot feature” control. Explain that delivery uses a masked SMS stub, there is no power-button listener or streaming, and all accounts and secrets are local demo values.

Use only dummy coordinates and contact details. See [SECURITY-SCOPE.md](./SECURITY-SCOPE.md) before any non-local deployment.
