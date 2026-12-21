package com.aiocalender;

import android.content.BroadcastReceiver;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.os.SystemClock;
import android.provider.Settings;
import java.util.concurrent.Executor;

public class AIOBootReceiver extends BroadcastReceiver {
    static final long RESCHEDULE_COOLDOWN_MS = 60_000L;

    interface BootEnvironment {
        long elapsedRealtimeMs();
        int bootCount(Context context);
        AIOAlarmStorage openStorage(Context context);
        void rescheduleAll(Context context);
    }

    interface AsyncCompletion {
        void finish();
    }

    private static final BootEnvironment DEFAULT_ENV = new BootEnvironment() {
        @Override
        public long elapsedRealtimeMs() {
            return SystemClock.elapsedRealtime();
        }

        @Override
        public int bootCount(Context context) {
            if (context == null) {
                return -1;
            }
            try {
                ContentResolver resolver = context.getContentResolver();
                if (resolver == null) {
                    return -1;
                }
                return Settings.Global.getInt(
                    resolver,
                    Settings.Global.BOOT_COUNT,
                    -1
                );
            } catch (Throwable ignored) {
                return -1;
            }
        }

        @Override
        public AIOAlarmStorage openStorage(Context context) {
            return new AIOAlarmStorage(context);
        }

        @Override
        public void rescheduleAll(Context context) {
            AIOAlarmScheduler.rescheduleAll(context);
        }
    };

    static boolean isSupportedBootAction(String action) {
        return Intent.ACTION_BOOT_COMPLETED.equals(action)
            || Intent.ACTION_LOCKED_BOOT_COMPLETED.equals(action);
    }

    AsyncCompletion beginAsync() {
        final PendingResult pendingResult = goAsync();
        return pendingResult != null ? pendingResult::finish : null;
    }

    Executor resolveExecutor() {
        return AIOAlarmScheduler.ALARM_EXECUTOR;
    }

    BootEnvironment resolveEnvironment() {
        return DEFAULT_ENV;
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null || !isSupportedBootAction(intent.getAction())) {
            return;
        }
        final Context appContext = context.getApplicationContext();
        final Context targetContext = appContext != null ? appContext : context;
        final AsyncCompletion asyncCompletion = beginAsync();
        dispatchBootReschedule(targetContext, asyncCompletion, resolveExecutor(), resolveEnvironment());
    }

    static void dispatchBootReschedule(
        final Context targetContext,
        final AsyncCompletion asyncCompletion,
        Executor executor,
        final BootEnvironment env
    ) {
        if (targetContext == null || executor == null || env == null) {
            finishQuietly(asyncCompletion);
            return;
        }
        try {
            executor.execute(() -> {
                try {
                    AIOAlarmStorage storage = env.openStorage(targetContext);
                    long nowElapsed = env.elapsedRealtimeMs();
                    int bootCount = env.bootCount(targetContext);
                    if (!storage.shouldThrottleBootReschedule(nowElapsed, bootCount, RESCHEDULE_COOLDOWN_MS)) {
                        env.rescheduleAll(targetContext);
                        storage.recordBootReschedule(nowElapsed, bootCount);
                    }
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
}
