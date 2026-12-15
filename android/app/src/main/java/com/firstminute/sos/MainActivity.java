package com.firstminute.sos;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.app.KeyguardManager;
import android.os.Bundle;
import android.os.Build;
import android.webkit.GeolocationPermissions;
import android.webkit.WebChromeClient;
import android.webkit.PermissionRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;

import android.app.Activity;
import android.app.AlertDialog;
import android.net.Uri;
import android.util.Log;
import android.widget.Toast;
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends Activity {
    private static final String TAG = "FirstMinuteMain";
    private static final int WEB_MEDIA_PERMISSION_REQUEST_CODE = 102;
    private WebView webView;
    private boolean pageReady;
    private boolean triggerPending;
    private volatile boolean activityVisible;
    private volatile boolean mediaPermissionGrantAvailable;
    private boolean pendingMediaPermissionIncludesCameraAndMicrophone;
    private String pendingMediaAlertId;
    private String pendingMediaRequestId;
    private String pendingMediaDecision;
    private PermissionRequest pendingWebMediaRequest;
    private PermissionRequest mediaPermissionRequestForService;
    private boolean pendingMediaCaptureStop;
    private final class FirstMinuteSmsBridge {
        @android.webkit.JavascriptInterface
        public void sendEmergencySms(String payloadJson) {
            runOnUiThread(() -> {
                try {
                    JSONObject payload = new JSONObject(payloadJson);
                    String alertId = payload.optString("alertId");
                    String lat = payload.optString("lat");
                    String lng = payload.optString("lng");
                    JSONArray contacts = payload.optJSONArray("contacts");
                    if (contacts == null) return;
                    java.util.ArrayList<String> recipients = new java.util.ArrayList<>();
                    for (int i = 0; i < contacts.length(); i++) {
                        JSONObject contact = contacts.getJSONObject(i);
                        String phone = contact.optString("phone").trim();
                        if (phone.isEmpty()) continue;
                        recipients.add(phone);
                    }
                    if (recipients.isEmpty()) return;
                    String recipientList = String.join(";", recipients);
                    String message = "FIRSTMINUTE DISTRESS ALERT "
                        + alertId + " Location: " + lat + "," + lng;
                    Intent smsIntent = new Intent(Intent.ACTION_SENDTO);
                    smsIntent.setData(Uri.parse("smsto:" + recipientList));
                    smsIntent.putExtra("sms_body", message);
                    smsIntent.putExtra(Intent.EXTRA_TEXT, message);
                    if (smsIntent.resolveActivity(getPackageManager()) != null) {
                        smsIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(smsIntent);
                    } else {
                        Toast.makeText(MainActivity.this,
                            "No SMS app is available", Toast.LENGTH_LONG).show();
                    }
                } catch (Exception error) {
                    Toast.makeText(MainActivity.this,
                        "Emergency SMS could not be sent", Toast.LENGTH_LONG).show();
                }
            });
        }

        @android.webkit.JavascriptInterface
        public void showMediaRequestAccess(String alertId, String requestId) {
            runOnUiThread(() -> MediaRequestNotification.show(
                MainActivity.this, alertId, requestId, activityVisible
            ));
        }

        @android.webkit.JavascriptInterface
        public void clearMediaRequestAccess() {
            runOnUiThread(() -> MediaRequestNotification.clear(MainActivity.this));
        }

        @android.webkit.JavascriptInterface
        public boolean startLiveMediaCapture() {
            if (!activityVisible || !mediaPermissionGrantAvailable
                || checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED
                || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                    && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                        != PackageManager.PERMISSION_GRANTED)
                || !LiveMediaForegroundService.notificationsEnabled(MainActivity.this)) {
                mediaPermissionGrantAvailable = false;
                return false;
            }
            KeyguardManager keyguardManager = getSystemService(KeyguardManager.class);
            if (keyguardManager != null && keyguardManager.isKeyguardLocked()) {
                mediaPermissionGrantAvailable = false;
                return false;
            }
            mediaPermissionGrantAvailable = false;
            mediaPermissionRequestForService = null;
            try {
                LiveMediaForegroundService.start(MainActivity.this);
                return true;
            } catch (RuntimeException error) {
                Log.e(TAG, "Could not start the live-media foreground service", error);
                return false;
            }
        }

        @android.webkit.JavascriptInterface
        public void stopLiveMediaCapture() {
            LiveMediaForegroundService.stop(MainActivity.this);
        }

        @android.webkit.JavascriptInterface
        public void openBackgroundSettings() {
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                    && checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
                        != PackageManager.PERMISSION_GRANTED) {
                    new AlertDialog.Builder(MainActivity.this)
                        .setTitle("Allow background location")
                        .setMessage(
                            "For SOS location updates while FirstMinute is in the background, "
                                + "set Location to “Allow all the time” in the next screen."
                        )
                        .setNegativeButton("Not now", null)
                        .setPositiveButton("Open settings", (dialog, which) -> {
                            Intent settings = new Intent(
                                android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                Uri.fromParts("package", getPackageName(), null)
                            );
                            startActivity(settings);
                        })
                        .show();
                    return;
                }

                android.os.PowerManager powerManager =
                    getSystemService(android.os.PowerManager.class);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                    && powerManager != null
                    && !powerManager.isIgnoringBatteryOptimizations(getPackageName())) {
                    new AlertDialog.Builder(MainActivity.this)
                        .setTitle("Allow background activity")
                        .setMessage(
                            "Battery restrictions can stop SOS monitoring and live updates. "
                                + "Allow FirstMinute to run without battery optimization?"
                        )
                        .setNegativeButton("Not now", null)
                        .setPositiveButton("Allow", (dialog, which) -> {
                            Intent request = new Intent(
                                android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                                Uri.parse("package:" + getPackageName())
                            );
                            startActivity(request);
                        })
                        .show();
                    return;
                }

                Toast.makeText(
                    MainActivity.this,
                    "Background location and battery settings are enabled.",
                    Toast.LENGTH_LONG
                ).show();
            });
        }
    }

    private void triggerSecuritySos() {
        Log.i(TAG, "Processing hardware SOS; pageReady=" + pageReady);
        if (!pageReady) {
            triggerPending = true;
            return;
        }
        webView.evaluateJavascript(
            "window.FirstMinuteHardware ? window.FirstMinuteHardware.triggerSecurityAlert() : false",
            result -> {
                Log.i(TAG, "Hardware SOS bridge result: " + result);
                if ("false".equals(result) || "null".equals(result)) {
                    Toast.makeText(this, "SOS trigger reached the app, but setup is not ready.",
                        Toast.LENGTH_LONG).show();
                }
            }
        );
    }

    private final BroadcastReceiver triggerReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (!PowerTriggerService.ACTION_TRIPLE_POWER.equals(intent.getAction())) return;
            Log.i(TAG, "Received triple-power SOS broadcast");
            triggerSecuritySos();
        }
    };

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);
        webView = findViewById(R.id.webview);
        pendingMediaAlertId = MediaRequestNotification.getPendingAlertId(this);
        pendingMediaRequestId = MediaRequestNotification.getPendingRequestId(this);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setGeolocationEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        webView.addJavascriptInterface(new FirstMinuteSmsBridge(), "AndroidFirstMinute");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onReceivedError(
                WebView view,
                WebResourceRequest request,
                WebResourceError error
            ) {
                if (!request.isForMainFrame()) return;
                pageReady = true;
                Log.e(TAG, "Main page load failed: " + request.getUrl() + " ("
                    + error.getErrorCode() + ": " + error.getDescription() + ")");
                view.loadData(
                    "<h2>FirstMinute could not load</h2>"
                        + "<p>Check that the computer and phone share the Wi-Fi network.</p>"
                        + "<p>Reconnect and reopen the app. If you need immediate help, call 112.</p>",
                    "text/html",
                    "utf-8"
                );
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageReady = true;
                dispatchPendingMediaCaptureStop();
                dispatchPendingMediaRequest();
                if (triggerPending) {
                    triggerPending = false;
                    triggerSecuritySos();
                }
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(() -> handleWebMediaPermissionRequest(request));
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pendingWebMediaRequest == request) {
                    pendingWebMediaRequest = null;
                    pendingMediaPermissionIncludesCameraAndMicrophone = false;
                }
                if (mediaPermissionRequestForService == request) {
                    mediaPermissionRequestForService = null;
                    mediaPermissionGrantAvailable = false;
                }
            }

            @Override
            public void onGeolocationPermissionsShowPrompt(
                String origin,
                GeolocationPermissions.Callback callback
            ) {
                callback.invoke(origin, true, false);
            }
        });

        webView.loadUrl(getString(R.string.firstminute_url));
        requestRequiredPermissions();
        PowerTriggerService.start(this);
        handleTriggerIntent(getIntent());
        handleMediaRequestIntent(getIntent());
        handleMediaCaptureStopIntent(getIntent());

        IntentFilter filter = new IntentFilter(PowerTriggerService.ACTION_TRIPLE_POWER);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(triggerReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            registerReceiver(triggerReceiver, filter);
        }
    }

    private void handleWebMediaPermissionRequest(PermissionRequest request) {
        Uri actualOrigin = request.getOrigin();
        Uri expectedOrigin = Uri.parse(getString(R.string.firstminute_url));
        if (!isTrustedOrigin(actualOrigin, expectedOrigin)) {
            Log.w(TAG, "Blocked WebView media permission request from an unexpected origin");
            request.deny();
            return;
        }

        Log.i(TAG, "WebView media permission requested: "
            + java.util.Arrays.toString(request.getResources()));
        java.util.ArrayList<String> permissions = new java.util.ArrayList<>();
        boolean requestsCamera = false;
        boolean requestsMicrophone = false;
        for (String resource : request.getResources()) {
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) {
                permissions.add(Manifest.permission.CAMERA);
                requestsCamera = true;
            } else if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) {
                permissions.add(Manifest.permission.RECORD_AUDIO);
                requestsMicrophone = true;
            } else {
                request.deny();
                return;
            }
        }
        if (permissions.isEmpty()) {
            request.deny();
            return;
        }
        boolean alreadyGranted = true;
        for (String permission : permissions) {
            alreadyGranted &= checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
        }
        boolean completeMediaRequest = requestsCamera && requestsMicrophone;
        mediaPermissionGrantAvailable = false;
        if (alreadyGranted) {
            Log.i(TAG, "Android camera and microphone permissions are already granted");
            mediaPermissionRequestForService = request;
            mediaPermissionGrantAvailable = completeMediaRequest;
            request.grant(request.getResources());
            return;
        }
        if (pendingWebMediaRequest != null) {
            pendingWebMediaRequest.deny();
            pendingMediaPermissionIncludesCameraAndMicrophone = false;
        }
        pendingWebMediaRequest = request;
        pendingMediaPermissionIncludesCameraAndMicrophone = completeMediaRequest;
        requestPermissions(permissions.toArray(new String[0]), WEB_MEDIA_PERMISSION_REQUEST_CODE);
    }

    private boolean isTrustedOrigin(Uri actualOrigin, Uri expectedOrigin) {
        return actualOrigin != null && actualOrigin.getScheme() != null
            && expectedOrigin.getScheme() != null && actualOrigin.getHost() != null
            && expectedOrigin.getHost() != null
            && actualOrigin.getScheme().equals(expectedOrigin.getScheme())
            && actualOrigin.getHost().equalsIgnoreCase(expectedOrigin.getHost())
            && actualOrigin.getPort() == expectedOrigin.getPort();
    }

    @Override
    public void onRequestPermissionsResult(
        int requestCode, String[] permissions, int[] grantResults
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != WEB_MEDIA_PERMISSION_REQUEST_CODE) return;
        PermissionRequest request = pendingWebMediaRequest;
        pendingWebMediaRequest = null;
        if (request == null) return;
        boolean includesCameraAndMicrophone = pendingMediaPermissionIncludesCameraAndMicrophone;
        pendingMediaPermissionIncludesCameraAndMicrophone = false;
        boolean granted = grantResults.length > 0;
        for (int result : grantResults) granted &= result == PackageManager.PERMISSION_GRANTED;
        if (granted) {
            Log.i(TAG, "Android granted WebView camera and microphone permissions");
            mediaPermissionRequestForService = request;
            mediaPermissionGrantAvailable = includesCameraAndMicrophone;
            request.grant(request.getResources());
        } else {
            Log.w(TAG, "Android denied one or more WebView media permissions");
            mediaPermissionGrantAvailable = false;
            request.deny();
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleTriggerIntent(intent);
        handleMediaRequestIntent(intent);
        handleMediaCaptureStopIntent(intent);
    }

    @Override
    protected void onResume() {
        super.onResume();
        activityVisible = true;
        MediaRequestNotification.dismissVisible(this);
        dispatchPendingMediaCaptureStop();
        dispatchPendingMediaRequest();
    }

    @Override
    protected void onPause() {
        activityVisible = false;
        super.onPause();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            dispatchPendingMediaCaptureStop();
            dispatchPendingMediaRequest();
        }
    }

    private void handleTriggerIntent(Intent intent) {
        if (intent != null && intent.getBooleanExtra("triple_power_trigger", false)) {
            triggerSecuritySos();
        }
    }

    private void handleMediaRequestIntent(Intent intent) {
        if (intent == null) return;
        String alertId = intent.getStringExtra(MediaRequestNotification.EXTRA_ALERT_ID);
        if (alertId == null || alertId.trim().isEmpty()) return;
        pendingMediaAlertId = alertId;
        pendingMediaRequestId = intent.getStringExtra(MediaRequestNotification.EXTRA_REQUEST_ID);
        String decision = intent.getStringExtra(MediaRequestNotification.EXTRA_DECISION);
        pendingMediaDecision = "accepted".equals(decision) || "declined".equals(decision)
            ? decision : null;
        dispatchPendingMediaRequest();
    }

    private void handleMediaCaptureStopIntent(Intent intent) {
        if (intent == null || !LiveMediaForegroundService.ACTION_STOP.equals(intent.getAction())) return;
        pendingMediaCaptureStop = true;
        LiveMediaForegroundService.stop(this);
        dispatchPendingMediaCaptureStop();
    }

    private void dispatchPendingMediaCaptureStop() {
        if (!pendingMediaCaptureStop || !activityVisible || !pageReady || webView == null) return;
        KeyguardManager keyguardManager = getSystemService(KeyguardManager.class);
        if (keyguardManager != null && keyguardManager.isKeyguardLocked()) return;
        pendingMediaCaptureStop = false;
        webView.evaluateJavascript(
            "window.FirstMinuteHardware && window.FirstMinuteHardware.stopLiveMediaFromAndroid()",
            result -> {
                if ("false".equals(result) || "null".equals(result)) {
                    Log.w(TAG, "Could not deliver the live-media stop action to the app page");
                }
            }
        );
    }

    private void dispatchPendingMediaRequest() {
        if (!activityVisible || !pageReady || webView == null || pendingMediaAlertId == null) return;
        KeyguardManager keyguardManager = getSystemService(KeyguardManager.class);
        if (keyguardManager != null && keyguardManager.isKeyguardLocked()) return;
        String alertId = pendingMediaAlertId;
        String requestId = pendingMediaRequestId;
        String decision = pendingMediaDecision;
        pendingMediaAlertId = null;
        pendingMediaRequestId = null;
        pendingMediaDecision = null;
        webView.evaluateJavascript(
            "window.FirstMinuteHardware && window.FirstMinuteHardware.openMediaRequest("
                + JSONObject.quote(alertId) + ","
                + (requestId == null ? "null" : JSONObject.quote(requestId)) + ","
                + (decision == null ? "null" : JSONObject.quote(decision)) + ")",
            result -> {
                if ("false".equals(result) || "null".equals(result)) {
                    Log.w(TAG, "Could not deliver the lock-screen media choice to the app page");
                }
            }
        );
    }

    private void requestRequiredPermissions() {
        String[] permissions = new String[] {
            Manifest.permission.ACCESS_FINE_LOCATION,
            Manifest.permission.ACCESS_COARSE_LOCATION,
        };
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            String[] withNotification = new String[] {
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION,
                Manifest.permission.POST_NOTIFICATIONS,
            };
            permissions = withNotification;
        }
        requestPermissions(permissions, 101);
    }

    @Override
    protected void onDestroy() {
        unregisterReceiver(triggerReceiver);
        super.onDestroy();
    }
}
