package com.aiocalender;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class AIOAlarmScheduler {

    public static final int TEST_ALARM_ID = -99999;
    static final int LEGACY_TEST_ALARM_ID = 99999;
    static final int FALLBACK_ID_MIN = 100_000;
    static final int FALLBACK_ID_MAX = 1_999_990_999;

    static final ExecutorService ALARM_EXECUTOR = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "AIOAlarmWorker");
        t.setDaemon(true);
        return t;
    });

    public static int toSafePositiveId(String seed) {
        String s = seed != null ? seed : "";
        int hash = 0x811c9dc5;
        for (int i = 0; i < s.length(); i++) {
            hash ^= s.charAt(i);
            hash *= 16777619;
        }
        long span = (long) FALLBACK_ID_MAX - (long) FALLBACK_ID_MIN + 1L;
        long absHash = Math.abs((long) hash);
        return (int) (FALLBACK_ID_MIN + (absHash % span));
    }

    public enum ScheduleStatus {
        ARMED,
        SKIPPED_INVALID,
        CAP_REACHED,
        FAILED
    }

    public static boolean canScheduleExactAlarms(Context context) {
        if (context == null) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
                return am != null && am.canScheduleExactAlarms();
            } catch (Throwable t) {
                return true;
            }
        }
        return true;
    }

    public static boolean scheduleAlarm(Context context, AIOAlarmStorage.AlarmEntry entry) {
        return scheduleAlarmWithStatus(context, entry) == ScheduleStatus.ARMED;
    }

    public static ScheduleStatus scheduleAlarmWithStatus(Context context, AIOAlarmStorage.AlarmEntry entry) {
        if (context == null || entry == null || entry.triggerTimeMs <= System.currentTimeMillis()) {
            return ScheduleStatus.SKIPPED_INVALID;
        }

        AlarmManager alarmManager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (alarmManager == null) {
            return ScheduleStatus.FAILED;
        }

        PendingIntent pendingIntent;
        PendingIntent showIntent;
        try {
            Intent broadcastIntent = new Intent(context, AIOAlarmReceiver.class);
            broadcastIntent.setAction(AIOAlarmReceiver.ACTION_EXACT_ALARM);
            broadcastIntent.putExtra("id", entry.id);
            broadcastIntent.putExtra("title", entry.title);
            broadcastIntent.putExtra("body", entry.body);
            broadcastIntent.putExtra("vibrate", entry.vibrate);
            broadcastIntent.putExtra("category", entry.category);

            int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;

            pendingIntent = PendingIntent.getBroadcast(
                context,
                entry.id,
                broadcastIntent,
                flags
            );

            Intent openAppIntent = new Intent(context, MainActivity.class);
            openAppIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            showIntent = PendingIntent.getActivity(
                context,
                entry.id,
                openAppIntent,
                flags
            );
        } catch (Throwable t) {
            return ScheduleStatus.FAILED;
        }

        if (pendingIntent == null || showIntent == null) {
            return ScheduleStatus.FAILED;
        }

        try {
            // AlarmClockInfo guarantees waking up from Doze mode, bypasses OEM throttling,
            // and provides real-time accuracy for lecture / task reminders.
            AlarmManager.AlarmClockInfo clockInfo = new AlarmManager.AlarmClockInfo(entry.triggerTimeMs, showIntent);
            alarmManager.setAlarmClock(clockInfo, pendingIntent);
            return ScheduleStatus.ARMED;
        } catch (IllegalStateException ise) {
            return ScheduleStatus.CAP_REACHED;
        } catch (SecurityException se) {
            // Fallback for devices restricting setAlarmClock
            try {
                if (canScheduleExactAlarms(context)) {
                    alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, entry.triggerTimeMs, pendingIntent);
                } else {
                    alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, entry.triggerTimeMs, pendingIntent);
                }
                return ScheduleStatus.ARMED;
            } catch (IllegalStateException ise) {
                return ScheduleStatus.CAP_REACHED;
            } catch (SecurityException se2) {
                return ScheduleStatus.FAILED;
            } catch (Throwable ignored) {
                return ScheduleStatus.FAILED;
            }
        } catch (Throwable e) {
            return ScheduleStatus.FAILED;
        }
    }

    public static void cancelAlarm(Context context, int id) {
        if (context == null) return;
        AlarmManager alarmManager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (alarmManager == null) return;

        Intent broadcastIntent = new Intent(context, AIOAlarmReceiver.class);
        broadcastIntent.setAction(AIOAlarmReceiver.ACTION_EXACT_ALARM);

        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;

        PendingIntent pendingIntent = PendingIntent.getBroadcast(
            context,
            id,
            broadcastIntent,
            flags
        );

        if (pendingIntent != null) {
            alarmManager.cancel(pendingIntent);
            pendingIntent.cancel();
        }

        new AIOAlarmStorage(context).removeAlarm(id);
    }

    public static void cancelAll(Context context) {
        if (context == null) return;
        AIOAlarmStorage storage = new AIOAlarmStorage(context);
        List<AIOAlarmStorage.AlarmEntry> existing = storage.getAlarms();
        AlarmManager alarmManager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);

        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;

        for (AIOAlarmStorage.AlarmEntry e : existing) {
            if (e == null) continue;
            if (alarmManager != null) {
                Intent broadcastIntent = new Intent(context, AIOAlarmReceiver.class);
                broadcastIntent.setAction(AIOAlarmReceiver.ACTION_EXACT_ALARM);
                PendingIntent pendingIntent = PendingIntent.getBroadcast(
                    context,
                    e.id,
                    broadcastIntent,
                    flags
                );
                if (pendingIntent != null) {
                    alarmManager.cancel(pendingIntent);
                    pendingIntent.cancel();
                }
            }
        }

        storage.clearAlarms();
    }

    public static void rescheduleAll(Context context) {
        if (context == null) return;
        AIOAlarmStorage storage = new AIOAlarmStorage(context);
        List<AIOAlarmStorage.AlarmEntry> stored = storage.getAlarms();
        long now = System.currentTimeMillis();
        List<AIOAlarmStorage.AlarmEntry> valid = new ArrayList<>();

        for (AIOAlarmStorage.AlarmEntry entry : stored) {
            if (entry != null && entry.triggerTimeMs > now) {
                ScheduleStatus status = scheduleAlarmWithStatus(context, entry);
                if (status == ScheduleStatus.ARMED) {
                    valid.add(entry);
                } else if (status == ScheduleStatus.CAP_REACHED) {
                    break;
                }
            }
        }
        storage.saveAlarms(valid);
    }
}
