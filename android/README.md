# FirstMinute Android triple-power SOS

This native Android wrapper listens for screen transitions and triggers the
security SOS flow after three power-button transitions within six seconds.

The wrapper requires Android 8.0 or newer and a running foreground notification.
For local development, build with the phone-accessible HTTPS origin:

```powershell
cd android
gradlew.bat assembleDebug `
  -PFIRSTMINUTE_URL=https://10.214.222.164:3443/ `
  -PDEV_CA_CERT_FILE="$env:LOCALAPPDATA\FirstMinute\mobile-dev\firstminute-mobile-dev.cer"
```

Install `app/build/outputs/apk/debug/app-debug.apk` on the Android phone.
The development CA is bundled into debug builds only; it is not installed into
the phone's global trust store.
Grant location, notification, and foreground-service permissions. Camera and
microphone permissions are requested by Android only after the user explicitly
allows a live-media request in an active alert. Start the app once and keep it
installed for boot-start behavior.

When an agency requests live media, the high-priority notification and
lock-screen screen offer **Allow** and **Decline**. Allow opens FirstMinute and
waits until it is unlocked and in the foreground before verifying the request
and starting media; Android may still show its camera/microphone permission
prompt. Nothing streams from the lock screen before explicit consent. After
consent, a camera/microphone foreground service and persistent notification
keep the live feed active with the screen off. Android's camera/microphone
privacy indicators remain visible, and the notification provides a Stop
sharing action. Starting while the app is open and unlocked is required by
Android. A partial wake lock keeps the live session responsive and uses
additional battery. Notifications must be enabled for screen-off sharing to
start. Android may show a heads-up
notification instead of opening the lock-screen screen if full-screen
notifications are disabled by system settings. On Android 14+, check
FirstMinute's app notification settings for the full-screen notifications
option if only a banner appears.
The app must be running to poll for requests; force-stopping it prevents local
notifications until it is opened again.

The SOS monitor notification includes a **Send SOS** action that opens the
consented alert flow from the background. For reliable location updates while
using other apps, use **Enable background reliability** in the app and allow
Location **all the time** and unrestricted battery use in Android settings.
Some manufacturers also require enabling FirstMinute under their own
Auto-start/background-app settings. Android force-stop always disables app
services and boot receivers until the user opens the app again; this cannot be
overridden by FirstMinute.

For local development, `FIRSTMINUTE_URL` can target the phone-accessible
development HTTPS proxy. Debug builds alone allow cleartext traffic. When
`DEV_CA_CERT_FILE` is supplied, the CA is bundled and trusted by that build;
otherwise debug trusts system and user-installed certificates. Release builds
disable cleartext traffic and trust only system CAs.

For an internal-test release, create and store an upload keystore outside the
repository. Set these environment variables in the build environment:
`RELEASE_STORE_FILE`, `RELEASE_STORE_PASSWORD`, `RELEASE_KEY_ALIAS`, and
`RELEASE_KEY_PASSWORD`. Then build the signed Android App Bundle:

```powershell
$env:FIRSTMINUTE_URL = 'https://firstminute-web.onrender.com/'
.\gradlew.bat bundleRelease
```

The bundle is written to
`app/build/outputs/bundle/release/app-release.aab`. Release builds fail unless
`FIRSTMINUTE_URL` is a public HTTPS URL and all signing values point to an
existing keystore. Keep the keystore and passwords in a secure backup; never
commit them. The Render hostname in this example must be replaced if Render
assigns a different hostname. In a production build, `BuildConfig.DEBUG` must
remain false and the HTTPS certificate must be publicly trusted.
