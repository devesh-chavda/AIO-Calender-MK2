package com.aiocalender;

import android.app.AlarmManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.os.SystemClock;
import android.provider.Settings;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class P17BootReceiverInstrumentedTest {

    private Context appContext;
    private Context deContext;
    private List<AIOAlarmStorage.AlarmEntry> backupAlarms;

    @Before
    public void setUp() {
        appContext = InstrumentationRegistry.getInstrumentation().getTargetContext().getApplicationContext();
        deContext = appContext.createDeviceProtectedStorageContext();
        AIOAlarmStorage storage = new AIOAlarmStorage(deContext);
        backupAlarms = storage.getAlarms();
        AIOAlarmScheduler.cancelAll(appContext);
        storage.clearBootRescheduleState();
    }

    @After
    public void tearDown() {
        AIOAlarmScheduler.cancelAll(appContext);
        AIOAlarmStorage storage = new AIOAlarmStorage(deContext);
        storage.clearBootRescheduleState();
        if (backupAlarms != null) {
            storage.saveAlarms(backupAlarms);
        }
    }

    private boolean resolvesBootReceiverForAction(String action) {
        PackageManager pm = appContext.getPackageManager();
        Intent query = new Intent(action).setPackage(appContext.getPackageName());
        List<ResolveInfo> resolved = pm.queryBroadcastReceivers(
            query,
            PackageManager.MATCH_DISABLED_COMPONENTS
                | PackageManager.MATCH_DIRECT_BOOT_AWARE
                | PackageManager.MATCH_DIRECT_BOOT_UNAWARE
        );
        String targetClass = AIOBootReceiver.class.getName();
        for (ResolveInfo info : resolved) {
            if (info.activityInfo != null && targetClass.equals(info.activityInfo.name)) {
                return true;
            }
        }
        return false;
    }

    @Test
    public void packageManager_doesNotMatchQuickboot_andMatchesSystemBootActions() throws Exception {
        PackageManager pm = appContext.getPackageManager();
        ActivityInfo info = pm.getReceiverInfo(
            new ComponentName(appContext, AIOBootReceiver.class),
            PackageManager.MATCH_DISABLED_COMPONENTS
                | PackageManager.MATCH_DIRECT_BOOT_AWARE
                | PackageManager.MATCH_DIRECT_BOOT_UNAWARE
        );
        assertTrue(info.enabled);
        assertTrue(info.exported);
        assertTrue(info.directBootAware);

        assertFalse(
            "AIOBootReceiver must not resolve android.intent.action.QUICKBOOT_POWERON",
            resolvesBootReceiverForAction("android.intent.action.QUICKBOOT_POWERON")
        );
        assertFalse(
            "AIOBootReceiver must not resolve com.htc.intent.action.QUICKBOOT_POWERON",
            resolvesBootReceiverForAction("com.htc.intent.action.QUICKBOOT_POWERON")
        );
        assertTrue(
            "AIOBootReceiver must resolve ACTION_BOOT_COMPLETED",
            resolvesBootReceiverForAction(Intent.ACTION_BOOT_COMPLETED)
        );
        assertTrue(
            "AIOBootReceiver must resolve ACTION_LOCKED_BOOT_COMPLETED",
            resolvesBootReceiverForAction(Intent.ACTION_LOCKED_BOOT_COMPLETED)
        );
    }

    @Test
    public void bootReceiver_ignoresExplicitQuickboot_executesOnWorkerOnce_andDebouncesRepeat() throws Exception {
        AIOAlarmStorage storage = new AIOAlarmStorage(deContext);
        AIOAlarmStorage.AlarmEntry future = new AIOAlarmStorage.AlarmEntry();
        future.id = 88017;
        future.title = "P17 Boot Test Alarm";
        future.body = "Direct Boot Worker Verification";
        future.triggerTimeMs = System.currentTimeMillis() + 3_600_000L;
        future.vibrate = true;
        future.category = "Test";
        storage.saveAlarms(Collections.singletonList(future));

        AIOBootReceiver receiver = new AIOBootReceiver();

        // 1. Explicit QUICKBOOT_POWERON intents must be ignored immediately
        Intent explicitAndroidQuickboot = new Intent(deContext, AIOBootReceiver.class)
            .setAction("android.intent.action.QUICKBOOT_POWERON");
        Intent explicitHtcQuickboot = new Intent(deContext, AIOBootReceiver.class)
            .setAction("com.htc.intent.action.QUICKBOOT_POWERON");
        receiver.onReceive(deContext, explicitAndroidQuickboot);
        receiver.onReceive(deContext, explicitHtcQuickboot);

        // Drain single-thread worker to ensure nothing was queued or executed
        awaitAlarmWorkerBarrier();
        int currentBootCount = Settings.Global.getInt(deContext.getContentResolver(), Settings.Global.BOOT_COUNT, -1);
        assertFalse(
            "QUICKBOOT_POWERON must not record boot reschedule state",
            storage.shouldThrottleBootReschedule(SystemClock.elapsedRealtime(), currentBootCount, AIOBootReceiver.RESCHEDULE_COOLDOWN_MS)
        );
        AlarmManager am = (AlarmManager) deContext.getSystemService(Context.ALARM_SERVICE);
        assertNotNull(am);
        AlarmManager.AlarmClockInfo beforeBootClock = am.getNextAlarmClock();
        if (beforeBootClock != null) {
            assertNotEquals(future.triggerTimeMs, beforeBootClock.getTriggerTime());
        }

        // 2. First LOCKED_BOOT_COMPLETED runs off main thread on AIOAlarmWorker, arms alarm, records cooldown
        Intent lockedBoot = new Intent(deContext, AIOBootReceiver.class)
            .setAction(Intent.ACTION_LOCKED_BOOT_COMPLETED);
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> receiver.onReceive(deContext, lockedBoot));

        String workerName = awaitAlarmWorkerBarrier();
        assertEquals("AIOAlarmWorker", workerName);

        AlarmManager.AlarmClockInfo armedClock = am.getNextAlarmClock();
        assertNotNull("Expected AlarmClockInfo after LOCKED_BOOT_COMPLETED", armedClock);
        assertEquals(future.triggerTimeMs, armedClock.getTriggerTime());
        assertTrue(
            "Cooldown must be active immediately after boot reschedule",
            storage.shouldThrottleBootReschedule(SystemClock.elapsedRealtime(), currentBootCount, AIOBootReceiver.RESCHEDULE_COOLDOWN_MS)
        );

        // 3. Rapid repeat BOOT_COMPLETED within cooldown is debounced (does not re-arm even if cancelled externally)
        AIOAlarmScheduler.cancelAlarm(appContext, future.id);
        storage.saveAlarms(Collections.singletonList(future));
        Intent bootCompleted = new Intent(deContext, AIOBootReceiver.class)
            .setAction(Intent.ACTION_BOOT_COMPLETED);
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> receiver.onReceive(deContext, bootCompleted));
        awaitAlarmWorkerBarrier();

        AlarmManager.AlarmClockInfo afterDebouncedClock = am.getNextAlarmClock();
        if (afterDebouncedClock != null) {
            assertNotEquals(
                "Rapid repeat BOOT_COMPLETED within cooldown must be debounced",
                future.triggerTimeMs,
                afterDebouncedClock.getTriggerTime()
            );
        }
    }

    private static String awaitAlarmWorkerBarrier() throws InterruptedException {
        CountDownLatch latch = new CountDownLatch(1);
        AtomicReference<String> threadName = new AtomicReference<>();
        AIOAlarmScheduler.ALARM_EXECUTOR.execute(() -> {
            threadName.set(Thread.currentThread().getName());
            latch.countDown();
        });
        assertTrue("Timed out waiting for AIOAlarmWorker", latch.await(15, TimeUnit.SECONDS));
        return threadName.get();
    }
}
