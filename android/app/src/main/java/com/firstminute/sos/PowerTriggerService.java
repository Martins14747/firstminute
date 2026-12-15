package com.firstminute.sos;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.IBinder;
import android.os.SystemClock;
import android.util.Log;

public class PowerTriggerService extends Service {
    public static final String ACTION_TRIPLE_POWER = "com.firstminute.sos.TRIPLE_POWER";
    private static final String TAG = "PowerTriggerService";
    private static final String CHANNEL_ID = "firstminute_sos_monitor";
    private static final int SOS_PENDING_INTENT_ID = 102;
    private static final long TRANSITION_WINDOW_MS = 6_000L;
    private int transitions;
    private long firstTransitionAt;
    private NotificationManager notificationManager;

    private Notification buildNotification(String status) {
        Intent openIntent = new Intent(this, MainActivity.class);
        PendingIntent openPending = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
        Intent sosIntent = new Intent(this, MainActivity.class)
            .setAction(getPackageName() + ".SEND_SOS")
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra("triple_power_trigger", true);
        PendingIntent sosPending = PendingIntent.getActivity(
            this,
            SOS_PENDING_INTENT_ID,
            sosIntent,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
        return new Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setContentTitle("FirstMinute SOS monitor")
            .setContentText(status)
            .setContentIntent(openPending)
            .setOngoing(true)
            .addAction(android.R.drawable.ic_menu_send, "Send SOS", sosPending)
            .build();
    }

    private final BroadcastReceiver screenReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            long now = SystemClock.elapsedRealtime();
            if (firstTransitionAt == 0 || now - firstTransitionAt > TRANSITION_WINDOW_MS) {
                transitions = 1;
                firstTransitionAt = now;
            } else {
                transitions++;
            }
            Log.i(TAG, "Power transition " + transitions + "/3 within trigger window");
            if (transitions < 3) {
                notificationManager.notify(101,
                    buildNotification("Power transitions detected: " + transitions + "/3"));
            }
            if (transitions >= 3) {
                transitions = 0;
                firstTransitionAt = 0;
                notificationManager.notify(101, buildNotification("Trigger detected; sending SOS"));
                Log.i(TAG, "Triple-power SOS trigger dispatched");
                sendBroadcast(new Intent(ACTION_TRIPLE_POWER).setPackage(getPackageName()));
                Intent openApp = new Intent(context, MainActivity.class);
                openApp.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                openApp.putExtra("triple_power_trigger", true);
                context.startActivity(openApp);
            }
        }
    };

    public static void start(Context context) {
        Intent intent = new Intent(context, PowerTriggerService.class);
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
            context.startForegroundService(intent);
        } else {
            context.startService(intent);
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        notificationManager = getSystemService(NotificationManager.class);
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "FirstMinute emergency monitor",
                NotificationManager.IMPORTANCE_LOW
            );
            notificationManager.createNotificationChannel(channel);
        }

        startForeground(101, buildNotification("Ready; press power three times within 6 seconds"));

        IntentFilter filter = new IntentFilter();
        filter.addAction(Intent.ACTION_SCREEN_ON);
        filter.addAction(Intent.ACTION_SCREEN_OFF);
        registerReceiver(screenReceiver, filter);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        unregisterReceiver(screenReceiver);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
