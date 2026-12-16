package com.firstminute.sos;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.util.Log;

public final class MediaRequestNotification {
    public static final String EXTRA_ALERT_ID = "media_request_alert_id";
    public static final String EXTRA_REQUEST_ID = "media_request_id";
    public static final String EXTRA_DECISION = "media_request_decision";
    private static final String TAG = "MediaRequestNotify";
    private static final String CHANNEL_ID = "firstminute_media_access";
    private static final String PREFERENCES = "firstminute_media_request";
    private static final String KEY_ALERT_ID = "alert_id";
    private static final String KEY_REQUEST_ID = "request_id";
    private static final int NOTIFICATION_ID = 202;
    private static final int PENDING_INTENT_ID = 202;

    private MediaRequestNotification() {}

    public static void show(
        Context context,
        String alertId,
        String requestId,
        boolean appVisible
    ) {
        if (isEmpty(alertId) || isEmpty(requestId)) return;

        Context appContext = context.getApplicationContext();
        SharedPreferences preferences = preferences(appContext);
        preferences.edit()
            .putString(KEY_ALERT_ID, alertId)
            .putString(KEY_REQUEST_ID, requestId)
            .apply();

        NotificationManager manager = appContext.getSystemService(NotificationManager.class);
        if (manager == null) return;
        if (appVisible) {
            manager.cancel(NOTIFICATION_ID);
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            && appContext.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            Log.w(TAG, "Notification permission is not granted; media request remains in the app.");
            return;
        }

        createChannel(manager);
        Intent openIntent = new Intent(appContext, MediaRequestActivity.class)
            .putExtra(EXTRA_ALERT_ID, alertId)
            .putExtra(EXTRA_REQUEST_ID, requestId);
        PendingIntent openPendingIntent = PendingIntent.getActivity(
            appContext,
            PENDING_INTENT_ID,
            openIntent,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
        PendingIntent allowPendingIntent = decisionPendingIntent(
            appContext, alertId, requestId, "accepted", 203
        );
        PendingIntent declinePendingIntent = decisionPendingIntent(
            appContext, alertId, requestId, "declined", 204
        );
        Notification notification = new Notification.Builder(appContext, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("FirstMinute access request")
            .setContentText("Review an agency request for camera and microphone access.")
            .setStyle(new Notification.BigTextStyle().bigText(
                "Your assigned agency requested live camera and microphone access. "
                    + "Use Allow or Decline. Allow opens FirstMinute and does not share "
                    + "anything until Android permits the app to continue."
            ))
            .setCategory(Notification.CATEGORY_CALL)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setContentIntent(openPendingIntent)
            .setFullScreenIntent(openPendingIntent, true)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .addAction(android.R.drawable.ic_menu_camera, "Allow", allowPendingIntent)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel,
                "Decline", declinePendingIntent)
            .build();
        manager.notify(NOTIFICATION_ID, notification);
    }

    public static void clear(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager != null) manager.cancel(NOTIFICATION_ID);
        preferences(context).edit().clear().apply();
    }

    public static void dismissVisible(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager != null) manager.cancel(NOTIFICATION_ID);
    }

    public static String getPendingAlertId(Context context) {
        return preferences(context).getString(KEY_ALERT_ID, null);
    }

    public static String getPendingRequestId(Context context) {
        return preferences(context).getString(KEY_REQUEST_ID, null);
    }

    private static PendingIntent decisionPendingIntent(
        Context context,
        String alertId,
        String requestId,
        String decision,
        int requestCode
    ) {
        Intent intent = new Intent(context, MainActivity.class)
            .setAction(context.getPackageName() + ".MEDIA_REQUEST_" + decision)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(EXTRA_ALERT_ID, alertId)
            .putExtra(EXTRA_REQUEST_ID, requestId)
            .putExtra(EXTRA_DECISION, decision);
        return PendingIntent.getActivity(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
    }

    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE);
    }

    private static void createChannel(NotificationManager manager) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            "Agency media access requests",
            NotificationManager.IMPORTANCE_HIGH
        );
        channel.setDescription("Urgent requests to review camera and microphone access.");
        channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        channel.enableVibration(true);
        manager.createNotificationChannel(channel);
    }

    private static boolean isEmpty(String value) {
        return value == null || value.trim().isEmpty();
    }
}
