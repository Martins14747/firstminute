# Local alert demo

The alert-api, dashboard, and user-web run as three local Node processes. Use
the Neon-backed mode when reports need to survive API restarts, or the
in-memory mode for a disposable demo.

Use only dummy data. This prototype does not contact emergency services. Call
112 directly if someone needs immediate help.

## Persistent Neon development mode

The current workspace is linked to the `demo-persistence` development branch.
Its automatic expiration has been removed, so it remains until explicitly
deleted. New non-default branches still expire after seven days under
`neon.ts`. Do not switch this workflow to the `production` branch. The root
`.env` may contain a different database URL, so these commands load only
`.env.local`, which Neon populated for the development branch.

From the project root, apply migrations using the direct database endpoint:

```powershell
node --env-file=.env.local services/alert-api/src/migrate-cli.js
```

Seed demo agencies and accounts once. The seed is safe to rerun:

```powershell
$env:NODE_ENV = 'development'
$env:DEMO_PASSWORD = 'DemoOnlyLocal2026'
$env:DEMO_TOTP_SECRET = 'JBSWY3DPEHPK3PXP'
node --env-file=.env.local services/alert-api/src/seed-demo.js
```

Run the PostgreSQL-backed API in Terminal 1. Its startup migrations use the
direct endpoint; normal API traffic uses Neon's pooled endpoint.

```powershell
$env:NODE_ENV = 'development'
$env:PORT = '4000'
$env:ALLOWED_ORIGINS = 'http://localhost:3002'
$env:DASHBOARD_SERVICE_KEY = 'local-dashboard-key-change-me'
node --env-file=.env.local services/alert-api/src/server.js
```

For Android through the HTTPS development proxy, include its HTTPS origin in
`ALLOWED_ORIGINS` as well. Keep the existing in-memory API stopped while the
PostgreSQL-backed API uses port 4000. Reports from the in-memory process are
not copied into Neon; submit a new report after switching.

## In-memory local mode

This mode uses a fresh in-memory repository and needs no database, migrations,
or database environment variables. All stored state disappears when alert-api
stops. `docker-compose.yml` is an optional alternative and is not required.

## Optional platform superadmin

Set `PLATFORM_SUPERADMIN_EMAIL`, `PLATFORM_SUPERADMIN_NAME`,
`PLATFORM_SUPERADMIN_PASSWORD` (at least 12 characters), and
`PLATFORM_SUPERADMIN_TOTP_SECRET` (a unique 16–64 character Base32 secret)
before starting alert-api. All four values are required together; there is no
default superadmin account. Sign in at the agency dashboard with the email,
password, and current authenticator code. The profile name and email are shown
in the platform dashboard. The account is bootstrapped once in PostgreSQL and
is recreated at each start in in-memory mode. Never reuse the demo MFA secret.
The superadmin can see agency usernames, agencies, roles, enabled status, and
creation dates, but never password hashes or authenticator secrets.

The legacy `PLATFORM_SUPERADMIN_USERNAME` bootstrap remains supported when
`PLATFORM_SUPERADMIN_EMAIL` and `PLATFORM_SUPERADMIN_NAME` are unset. Passwords
must be unique and at least 12 characters; do not use the example demo
credentials for a superadmin account.

Superadmins create an agency user with an initial password. The dashboard
shows the new user's generated TOTP setup secret once; deliver it to that user
over a secure channel. It is not returned in later directory requests.

## Terminal 1: alert-api and development demo seed

From the project root:

```powershell
$env:NODE_ENV = 'development'
$env:PORT = '4000'
$env:ALLOWED_ORIGINS = 'http://localhost:3002'
$env:DASHBOARD_SERVICE_KEY = 'local-dashboard-key-change-me'
$env:DEMO_PASSWORD = 'DemoOnlyLocal2026'
$env:DEMO_TOTP_SECRET = 'JBSWY3DPEHPK3PXP'
npm.cmd run dev:memory
```

`dev:memory` refuses to start unless `NODE_ENV=development`; the memory seed
also refuses to create demo agencies or accounts in any other mode. It seeds
Police, LASTMA, FRSC, Civil Defence, the National Emergency Hotline, Ambulance,
Hospital, and Fire Service with the security/medical routes documented in
[`DEMO.md`](./DEMO.md).

## Terminal 2: dashboard

Set `GOOGLE_MAPS_API_KEY` in the project-root `.env` file. Restrict it to the
dashboard's HTTP referrers and to the Maps JavaScript API in Google Cloud. The
dashboard dev command loads this `.env` file automatically.

```powershell
$env:PORT = '3001'
$env:ALERT_API_URL = 'http://127.0.0.1:4000'
$env:DASHBOARD_SERVICE_KEY = 'local-dashboard-key-change-me'
npm.cmd run dev:dashboard
```

## Terminal 3: user-web

```powershell
$env:NODE_ENV = 'development'
$env:PORT = '3002'
$env:ALERT_API_URL = 'http://localhost:4000'
$env:DEV_HTTPS_PROXY_PORT = '3443'
$env:FIRSTMINUTE_APP_URL = 'http://localhost:8787/firstminute.html'
npm.cmd run dev:user-web
```

Open <http://localhost:3002> for the user app and
<http://localhost:3001> for the agency dashboard. Allow location access in the
browser to exercise the sample alert flow. Three SOS taps create a security
alert; four create a medical alert. Enter the displayed demo PINs during setup.
On an Android phone, browser geolocation requires HTTPS. `localhost` is trusted
only when opened on that same device; a LAN address such as `http://192.168...`
will not trigger a location prompt. Use HTTPS with a certificate trusted by the
phone, and configure the API URL and CORS allowlist for the phone-accessible
origins. For a local Android test, create a development certificate for the
computer's LAN IP with `.\scripts\create-mobile-dev-cert.ps1 -LanIp <LAN-IP>`.
Install the downloaded `http://<LAN-IP>:3002/dev-ca.cer` certificate on the
phone as a CA certificate, then open `https://<LAN-IP>:3443`. The development
proxy forwards the app and API to the local HTTP services; do not use this
development certificate or proxy in production.
The user app also has a separate suspicious-activity report form. It requires
its own consent and current location; matching security agencies see reports in
the dashboard's review queue, without an SOS alarm or dispatch workflow.
The dashboard also shows the device-reported GPS accuracy estimate when
available; it is an estimate, not a guarantee of exact location. Reports are
automatically removed after seven days.

## Live camera and microphone (LiveKit Cloud)

Live media remains unavailable until a LiveKit Cloud project is configured.
For the in-memory local workflow, set `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and
`LIVEKIT_API_SECRET` in the project-root `.env`; the development commands load
that file, while already-exported environment values take precedence. The URL
must use `wss://`. For the Neon-backed workflow, set these values in
`.env.local` for the documented API command, and also provide `LIVEKIT_URL` to
the dashboard and user-web processes so their content-security policies allow
the selected endpoint. The API key and secret are used only by alert-api.
Never expose the API secret in browser config or paste it into chat. While
credentials are missing, media requests return an explicit configuration
error.

After configuration, a dispatcher can request camera/microphone access only
for an accepted alert. The phone shows an Allow/Decline prompt and Android
requests OS camera/microphone permissions only after Allow is tapped. The
device publishes only after that consent; dispatchers receive subscribe-only
tokens and must connect from the dashboard. The person on the phone or the
dispatcher can stop the session, and closing/cancelling the alert ends access.
Check the LiveKit Cloud plan and usage before enabling this in production.

The dashboard accounts use the username for their agency ID, the configured
demo password, and a time-based authenticator code. Generate a current code in
the project root:

```powershell
node --input-type=module -e "import {generateTotp} from './services/alert-api/src/agency-auth.js'; console.log(generateTotp(process.env.DEMO_TOTP_SECRET || 'JBSWY3DPEHPK3PXP'))"
```

The defaults are public demonstration credentials only; never use them outside
the local demo. The password and MFA secret may be overridden in Terminal 1.

The dashboard loads Google Maps after an authenticated configuration request.
The key is read from the dashboard server's `GOOGLE_MAPS_API_KEY` environment
variable, and the content security policy allows the required Google Maps
sources. Live alert events use the local alert-api event stream.

This mode uses an in-process pub/sub and an in-memory repository. It is
**verified in memory only**. See [`DB-DEBT.md`](./DB-DEBT.md) for all behavior
that still needs a PostgreSQL implementation and real-database verification.
