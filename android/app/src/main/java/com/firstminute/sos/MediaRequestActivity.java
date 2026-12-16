package com.firstminute.sos;

import android.app.Activity;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;
import android.widget.Button;

public class MediaRequestActivity extends Activity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            getWindow().addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                    | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
            );
        }
        setContentView(R.layout.activity_media_request);

        String alertId = getIntent().getStringExtra(MediaRequestNotification.EXTRA_ALERT_ID);
        String requestId = getIntent().getStringExtra(MediaRequestNotification.EXTRA_REQUEST_ID);
        Button allowButton = findViewById(R.id.allow_media_request);
        Button declineButton = findViewById(R.id.decline_media_request);
        allowButton.setOnClickListener(view -> openMainActivity(alertId, requestId, "accepted"));
        declineButton.setOnClickListener(view -> openMainActivity(alertId, requestId, "declined"));
    }

    private void openMainActivity(String alertId, String requestId, String decision) {
        Intent intent = new Intent(this, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (alertId != null && !alertId.trim().isEmpty()) {
            intent.putExtra(MediaRequestNotification.EXTRA_ALERT_ID, alertId);
        }
        if (requestId != null && !requestId.trim().isEmpty()) {
            intent.putExtra(MediaRequestNotification.EXTRA_REQUEST_ID, requestId);
        }
        intent.putExtra(MediaRequestNotification.EXTRA_DECISION, decision);
        startActivity(intent);
        finish();
    }
}
