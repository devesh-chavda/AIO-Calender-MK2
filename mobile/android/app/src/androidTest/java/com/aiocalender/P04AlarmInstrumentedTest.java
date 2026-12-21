package com.aiocalender;

import android.app.AlarmManager;
import android.content.Context;
import android.os.Build;
import android.os.Looper;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;

import org.json.JSONException;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

@RunWith(AndroidJUnit4.class)
public class P04AlarmInstrumentedTest {

    private Context appContext;
    private AIOAlarmPlugin plugin;

    private static class CapturingPluginCall extends PluginCall {
        final CountDownLatch latch = new CountDownLatch(1);
        final AtomicReference<JSObject> resolvedData = new AtomicReference<>();
        final AtomicReference<String> rejectedMessage = new AtomicReference<>();
        final AtomicReference<Thread> callbackThread = new AtomicReference<>();

        CapturingPluginCall(String methodName, JSObject data) {
            super(null, "AIOAlarm", "test-cb", methodName, data);
        }

        @Override
        public void resolve(JSObject data) {
            callbackThread.set(Thread.currentThread());
            resolvedData.set(data);
            latch.countDown();
        }

        @Override
        public void resolve() {
            callbackThread.set(Thread.currentThread());
            resolvedData.set(new JSObject());
            latch.countDown();
        }

        @Override
        public void reject(String msg, String code, Exception ex, JSObject data) {
            callbackThread.set(Thread.currentThread());
            rejectedMessage.set(msg);
            latch.countDown();
        }
    }

    private static void awaitAlarmWorkerBarrier() {
        CountDownLatch latch = new CountDownLatch(1);
        AIOAlarmScheduler.ALARM_EXECUTOR.execute(latch::countDown);
        try {
            assertTrue("Timed out waiting for AIOAlarmWorker", latch.await(60, TimeUnit.SECONDS));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new RuntimeException(e);
        }
    }

    @Before
    public void setUp() {
        appContext = InstrumentationRegistry.getInstrumentation().getTargetContext().getApplicationContext();
        plugin = new AIOAlarmPlugin() {
            @Override
            public Context getContext() {
                return appContext;
            }
        };
        awaitAlarmWorkerBarrier();
        AIOAlarmScheduler.cancelAlarm(appContext, 1002);
        AIOAlarmScheduler.cancelAlarm(appContext, AIOAlarmScheduler.TEST_ALARM_ID);
        AIOAlarmScheduler.cancelAlarm(appContext, 99999);
        AIOAlarmScheduler.cancelAll(appContext);
    }

    @After
    public void tearDown() {
        awaitAlarmWorkerBarrier();
        AIOAlarmScheduler.cancelAlarm(appContext, 1002);
        AIOAlarmScheduler.cancelAlarm(appContext, AIOAlarmScheduler.TEST_ALARM_ID);
        AIOAlarmScheduler.cancelAlarm(appContext, 99999);
        AIOAlarmScheduler.cancelAll(appContext);
    }

    @Test
    public void scheduleAlarm_returnsBooleanAndUsesAlarmClock() {
        long now = System.currentTimeMillis();

        AIOAlarmStorage.AlarmEntry past = new AIOAlarmStorage.AlarmEntry();
        past.id = 1001;
        past.title = "Past";
        past.triggerTimeMs = now - 5000L;
        assertFalse(AIOAlarmScheduler.scheduleAlarm(appContext, past));

        AIOAlarmStorage.AlarmEntry future = new AIOAlarmStorage.AlarmEntry();
        future.id = 1002;
        future.title = "Future Lecture";
        future.body = "Room 101";
        future.triggerTimeMs = now + 3_600_000L;
        future.vibrate = true;
        future.category = "Lecture";

        try {
            assertTrue(AIOAlarmScheduler.scheduleAlarm(appContext, future));

            AlarmManager am = (AlarmManager) appContext.getSystemService(Context.ALARM_SERVICE);
            assertNotNull(am);
            AlarmManager.AlarmClockInfo nextClock = am.getNextAlarmClock();
            assertNotNull("Expected AlarmManager.setAlarmClock entry", nextClock);
            assertEquals(future.triggerTimeMs, nextClock.getTriggerTime());
        } finally {
            AIOAlarmScheduler.cancelAlarm(appContext, future.id);
        }
    }

    @Test
    public void scheduleAlarms_above500Cap_haltsCleanlyOffMainThreadAndSyncsStorage() throws Exception {
        long baseTime = System.currentTimeMillis() + 7_200_000L;
        JSArray alarms = new JSArray();
        for (int i = 0; i < 550; i++) {
            JSObject item = new JSObject();
            item.put("id", 20000 + i);
            item.put("title", "Stress Alarm " + i);
            item.put("body", "Payload " + i);
            item.put("triggerTimeMs", baseTime + (i * 1000L));
            item.put("vibrate", i % 2 == 0);
            item.put("category", "Test");
            alarms.put(item);
        }

        JSObject payload = new JSObject();
        payload.put("alarms", alarms);
        CapturingPluginCall call = new CapturingPluginCall("scheduleAlarms", payload);

        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> plugin.scheduleAlarms(call));

        assertTrue("scheduleAlarms did not complete in time", call.latch.await(90, TimeUnit.SECONDS));
        assertNull("Unexpected rejection: " + call.rejectedMessage.get(), call.rejectedMessage.get());
        assertNotNull(call.resolvedData.get());
        assertNotEquals(Looper.getMainLooper().getThread(), call.callbackThread.get());
        assertEquals("AIOAlarmWorker", call.callbackThread.get().getName());

        int scheduledCount = call.resolvedData.get().getInt("scheduledCount");
        boolean capReached = call.resolvedData.get().getBoolean("capReached");
        assertEquals(500, scheduledCount);
        assertTrue(capReached);

        List<AIOAlarmStorage.AlarmEntry> stored = new AIOAlarmStorage(appContext).getAlarms();
        assertEquals(500, stored.size());

        // Alarm #501 must fail cleanly with CAP_REACHED / false without swallowing into set()
        AIOAlarmStorage.AlarmEntry extra = new AIOAlarmStorage.AlarmEntry();
        extra.id = 29999;
        extra.title = "Extra";
        extra.triggerTimeMs = baseTime + 900_000L;
        assertEquals(
            AIOAlarmScheduler.ScheduleStatus.CAP_REACHED,
            AIOAlarmScheduler.scheduleAlarmWithStatus(appContext, extra)
        );
        assertFalse(AIOAlarmScheduler.scheduleAlarm(appContext, extra));

        // scheduleTestAlarm must also reject cleanly when OS cap is full
        JSObject testPayload = new JSObject();
        testPayload.put("vibrate", true);
        CapturingPluginCall testCall = new CapturingPluginCall("scheduleTestAlarm", testPayload);
        plugin.scheduleTestAlarm(testCall);
        assertTrue(testCall.latch.await(10, TimeUnit.SECONDS));
        assertNotNull("Expected scheduleTestAlarm rejection at 500 cap", testCall.rejectedMessage.get());
    }

    @Test
    public void cancelAll_runsOffMainThreadAndClearsAlarms() throws Exception {
        long baseTime = System.currentTimeMillis() + 3_600_000L;
        JSArray alarms = new JSArray();
        for (int i = 0; i < 10; i++) {
            JSObject item = new JSObject();
            item.put("id", 30000 + i);
            item.put("title", "Cancelable " + i);
            item.put("triggerTimeMs", baseTime + (i * 1000L));
            alarms.put(item);
        }
        JSObject schedulePayload = new JSObject();
        schedulePayload.put("alarms", alarms);
        CapturingPluginCall scheduleCall = new CapturingPluginCall("scheduleAlarms", schedulePayload);
        plugin.scheduleAlarms(scheduleCall);
        assertTrue(scheduleCall.latch.await(15, TimeUnit.SECONDS));
        assertEquals(10, new AIOAlarmStorage(appContext).getAlarms().size());

        CapturingPluginCall cancelCall = new CapturingPluginCall("cancelAll", new JSObject());
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> plugin.cancelAll(cancelCall));

        assertTrue("cancelAll did not complete in time", cancelCall.latch.await(15, TimeUnit.SECONDS));
        assertNull(cancelCall.rejectedMessage.get());
        assertTrue(cancelCall.resolvedData.get().getBoolean("ok"));
        assertNotEquals(Looper.getMainLooper().getThread(), cancelCall.callbackThread.get());
        assertEquals("AIOAlarmWorker", cancelCall.callbackThread.get().getName());
        assertTrue(new AIOAlarmStorage(appContext).getAlarms().isEmpty());
    }

    @Test
    public void scheduleAlarms_deduplicatesAndPreservesPreviousOnMalformedInput() throws Exception {
        long baseTime = System.currentTimeMillis() + 3_600_000L;
        JSArray validAlarms = new JSArray();
        JSObject dup1 = new JSObject();
        dup1.put("id", 42);
        dup1.put("title", "First 42");
        dup1.put("triggerTimeMs", baseTime);
        validAlarms.put(dup1);

        JSObject dup2 = new JSObject();
        dup2.put("id", 42);
        dup2.put("title", "Duplicate 42");
        dup2.put("triggerTimeMs", baseTime + 5000L);
        validAlarms.put(dup2);

        JSObject noId = new JSObject();
        noId.put("title", "No ID");
        noId.put("triggerTimeMs", baseTime + 10_000L);
        validAlarms.put(noId);

        JSObject payload = new JSObject();
        payload.put("alarms", validAlarms);
        CapturingPluginCall call = new CapturingPluginCall("scheduleAlarms", payload);
        plugin.scheduleAlarms(call);
        assertTrue(call.latch.await(15, TimeUnit.SECONDS));
        assertNull(call.rejectedMessage.get());
        assertEquals(2, call.resolvedData.get().getInt("scheduledCount"));

        List<AIOAlarmStorage.AlarmEntry> stored = new AIOAlarmStorage(appContext).getAlarms();
        assertEquals(2, stored.size());
        for (AIOAlarmStorage.AlarmEntry e : stored) {
            assertNotEquals(AIOAlarmScheduler.TEST_ALARM_ID, e.id);
            assertNotEquals(99999, e.id);
            assertTrue("Regular alarm ID must remain positive", e.id > 0);
        }

        // Malformed payload must reject BEFORE cancelAll wipes existing stored alarms
        JSArray badArray = new JSArray();
        badArray.put("invalid-entry");
        JSObject badPayload = new JSObject();
        badPayload.put("alarms", badArray);
        CapturingPluginCall badCall = new CapturingPluginCall("scheduleAlarms", badPayload);
        plugin.scheduleAlarms(badCall);
        assertTrue(badCall.latch.await(10, TimeUnit.SECONDS));
        assertNotNull(badCall.rejectedMessage.get());
        assertEquals(2, new AIOAlarmStorage(appContext).getAlarms().size());
    }

    @Test
    public void rescheduleAll_haltsAt500CapAndSyncsStorage() {
        long now = System.currentTimeMillis();
        List<AIOAlarmStorage.AlarmEntry> entries = new ArrayList<>();
        for (int i = 0; i < 3; i++) {
            AIOAlarmStorage.AlarmEntry past = new AIOAlarmStorage.AlarmEntry();
            past.id = 40000 + i;
            past.title = "Past " + i;
            past.triggerTimeMs = now - 5000L - i;
            entries.add(past);
        }
        for (int i = 0; i < 520; i++) {
            AIOAlarmStorage.AlarmEntry future = new AIOAlarmStorage.AlarmEntry();
            future.id = 41000 + i;
            future.title = "Boot " + i;
            future.triggerTimeMs = now + 7_200_000L + (i * 1000L);
            entries.add(future);
        }

        new AIOAlarmStorage(appContext).saveAlarms(entries);
        AIOAlarmScheduler.rescheduleAll(appContext);

        List<AIOAlarmStorage.AlarmEntry> synced = new AIOAlarmStorage(appContext).getAlarms();
        assertEquals(500, synced.size());
    }

    @Test
    public void storage_directBootAndConcurrentSynchronization() throws Exception {
        long futureTime = System.currentTimeMillis() + 600_000L;
        List<AIOAlarmStorage.AlarmEntry> seed = new ArrayList<>();
        for (int i = 0; i < 20; i++) {
            AIOAlarmStorage.AlarmEntry e = new AIOAlarmStorage.AlarmEntry();
            e.id = 50000 + i;
            e.title = "Concurrent " + i;
            e.triggerTimeMs = futureTime + (i * 1000L);
            seed.add(e);
        }
        new AIOAlarmStorage(appContext).saveAlarms(seed);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            Context deContext = appContext.createDeviceProtectedStorageContext();
            assertNotNull(deContext);
            assertEquals(20, new AIOAlarmStorage(deContext).getAlarms().size());
        }

        CountDownLatch workersDone = new CountDownLatch(20);
        for (int i = 0; i < 20; i++) {
            final int idToRemove = 50000 + i;
            new Thread(() -> {
                try {
                    new AIOAlarmStorage(appContext).removeAlarm(idToRemove);
                } finally {
                    workersDone.countDown();
                }
            }).start();
        }
        assertTrue(workersDone.await(15, TimeUnit.SECONDS));
        assertEquals(0, new AIOAlarmStorage(appContext).getAlarms().size());
    }
}
