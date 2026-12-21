package com.aiocalender;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import java.util.concurrent.Executor;

public class AIOAlarmReceiver extends BroadcastReceiver {
    public static final String ACTION_EXACT_ALARM = "com.aiocalender.AIO_EXACT_ALARM";
    public static final String CHANNEL_VIBRATE = "aio-alarm-clock-vibrate";
    public static final String CHANNEL_SILENT = "aio-alarm-clock-silent";

    interface AsyncCompletion {
        void finish();
    }

    AsyncCompletion beginAsync() {
        final PendingResult pendingResult = goAsync();
        return pendingResult != null ? pendingResult::finish : null;
    }

    Executor resolveExecutor() {
        return AIOAlarmScheduler.ALARM_EXECUTOR;
    }

    static boolean shouldRemoveStoredAlarm(boolean hasExplicitId, int id) {
        return hasExplicitId && id != AIOAlarmScheduler.TEST_ALARM_ID;
    }

    static void dispatchStorageRemoval(
        final Context targetContext,
        final int id,
        final AsyncCompletion asyncCompletion,
        final Executor executor
    ) {
        if (targetContext == null || executor == null) {
            finishQuietly(asyncCompletion);
            return;
        }
        try {
            executor.execute(() -> {
                try {
                    new AIOAlarmStorage(targetContext).removeAlarm(id);
                } catch (Throwable t) {
                    t.printStackTrace();
                } finally {
                    finishQuietly(asyncCompletion);
                }
            });
        } catch (Throwable t) {
            finishQuietly(asyncCompletion);
        }
    }

    private static void finishQuietly(AsyncCompletion asyncCompletion) {
        if (asyncCompletion != null) {
            try {
                asyncCompletion.finish();
            } catch (Throwable ignored) {
            }
        }
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) {
            return;
        }
        PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        PowerManager.WakeLock wakeLock = null;
        if (pm != null) {
            try {
                wakeLock = pm.newWakeLock(
                    PowerManager.SCREEN_BRIGHT_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP | PowerManager.ON_AFTER_RELEASE,
                    "aiocalender:exact_alarm_wake"
                );
                wakeLock.acquire(6000); // Light up screen for 6 seconds
            } catch (Exception e1) {
                try {
                    wakeLock = pm.newWakeLock(
                        PowerManager.PARTIAL_WAKE_LOCK,
                        "aiocalender:exact_alarm_wake"
                    );
                    wakeLock.acquire(10000);
                } catch (Exception ignored) {
                }
            }
        }

        final boolean hasExplicitId = intent.hasExtra("id");
        final int id = hasExplicitId
            ? intent.getIntExtra("id", AIOAlarmScheduler.TEST_ALARM_ID)
            : AIOAlarmScheduler.TEST_ALARM_ID;

        try {
            String title = intent.getStringExtra("title");
            if (title == null || title.isEmpty()) {
                title = "📚 Lecture Reminder";
            }
            String body = intent.getStringExtra("body");
            if (body == null || body.isEmpty()) {
                body = "Your scheduled class is starting soon!";
            }
            boolean vibrate = intent.getBooleanExtra("vibrate", true);

            ensureChannels(context);

            String channelId = vibrate ? CHANNEL_VIBRATE : CHANNEL_SILENT;

            Intent openAppIntent = new Intent(context, MainActivity.class);
            openAppIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
            PendingIntent contentPendingIntent = PendingIntent.getActivity(context, id, openAppIntent, pendingFlags);

            int smallIconResId = R.drawable.ic_stat_icon_config_sample;

            Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            if (soundUri == null) {
                soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
            }

            NotificationCompat.Builder builder = new NotificationCompat.Builder(context, channelId)
                .setSmallIcon(smallIconResId)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setAutoCancel(true)
                .setContentIntent(contentPendingIntent);

            if (Build.VERSION.SDK_INT >= 34) {
                try {
                    NotificationManager checkNm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
                    if (checkNm == null || checkNm.canUseFullScreenIntent()) {
                        builder.setFullScreenIntent(contentPendingIntent, true);
                    }
                } catch (Throwable ignored) {
                    builder.setFullScreenIntent(contentPendingIntent, true);
                }
            } else {
                builder.setFullScreenIntent(contentPendingIntent, true);
            }

            if (vibrate) {
                builder.setVibrate(new long[]{0, 500, 250, 500, 250, 500});
                builder.setSound(soundUri);
            } else {
                builder.setVibrate(new long[]{0});
                builder.setSound(null);
            }

            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.notify(id, builder.build());
            }
        } catch (Exception e) {
            e.printStackTrace();
        } finally {
            if (wakeLock != null && wakeLock.isHeld()) {
                try {
                    wakeLock.release();
                } catch (Exception ignored) {
                }
            }
        }

        // Remove only regular stored alarms once delivered, off the main/broadcast thread
        if (shouldRemoveStoredAlarm(hasExplicitId, id)) {
            final Context resolvedAppContext = context.getApplicationContext();
            final Context targetContext = resolvedAppContext != null ? resolvedAppContext : context;
            final AsyncCompletion asyncCompletion = beginAsync();
            dispatchStorageRemoval(targetContext, id, asyncCompletion, resolveExecutor());
        }
    }

    public static void ensureChannels(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm == null) return;

                Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
                if (soundUri == null) {
                    soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
                }
                AudioAttributes audioAttr = new AudioAttributes.Builder()
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .build();

                // Channel 1: Vibrate + Sound
                NotificationChannel vibrateChannel = new NotificationChannel(
                    CHANNEL_VIBRATE,
                    "AIO Lecture Reminders (Alert)",
                    NotificationManager.IMPORTANCE_HIGH
                );
                vibrateChannel.setDescription("High priority exact alarm reminders for lectures and tasks with sound and vibration");
                vibrateChannel.enableVibration(true);
                vibrateChannel.setVibrationPattern(new long[]{0, 500, 250, 500, 250, 500});
                vibrateChannel.enableLights(true);
                vibrateChannel.setLightColor(Color.RED);
                vibrateChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                try {
                    vibrateChannel.setBypassDnd(true);
                } catch (Throwable ignored) {
                }
                if (soundUri != null) {
                    vibrateChannel.setSound(soundUri, audioAttr);
                }
                nm.createNotificationChannel(vibrateChannel);

                // Channel 2: Silent
                NotificationChannel silentChannel = new NotificationChannel(
                    CHANNEL_SILENT,
                    "AIO Lecture Reminders (Silent)",
                    NotificationManager.IMPORTANCE_HIGH
                );
                silentChannel.setDescription("High priority exact alarm reminders without sound or vibration");
                silentChannel.enableVibration(false);
                silentChannel.enableLights(true);
                silentChannel.setSound(null, null);
                silentChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                nm.createNotificationChannel(silentChannel);
            } catch (Throwable t) {
                t.printStackTrace();
            }
        }
    }
}
