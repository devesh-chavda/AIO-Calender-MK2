package com.aiocalender;

import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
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
public class P19AlarmStorageAndIdInstrumentedTest {

    private Context appContext;
    private Context deContext;
    private AIOAlarmPlugin plugin;
    private List<AIOAlarmStorage.AlarmEntry> backupAlarms;

    private static class CapturingPluginCall extends PluginCall {
        final CountDownLatch latch = new CountDownLatch(1);
        final AtomicReference<JSObject> resolvedData = new AtomicReference<>();
        final AtomicReference<String> rejectedMessage = new AtomicReference<>();

        CapturingPluginCall(String methodName, JSObject data) {
            super(null, "AIOAlarm", "p19-cb", methodName, data);
        }

        @Override
        public void resolve(JSObject data) {
            resolvedData.set(data);
            latch.countDown();
        }

        @Override
        public void resolve() {
            resolvedData.set(new JSObject());
            latch.countDown();
        }

        @Override
        public void reject(String msg, String code, Exception ex, JSObject data) {
            rejectedMessage.set(msg);
            latch.countDown();
        }
    }

    @Before
    public void setUp() {
        appContext = InstrumentationRegistry.getInstrumentation().getTargetContext().getApplicationContext();
        deContext = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
            ? appContext.createDeviceProtectedStorageContext()
            : appContext;
        plugin = new AIOAlarmPlugin() {
            @Override
            public Context getContext() {
                return appContext;
            }
        };
        backupAlarms = new AIOAlarmStorage(deContext).getAlarms();
        AIOAlarmScheduler.cancelAlarm(appContext, AIOAlarmScheduler.TEST_ALARM_ID);
        AIOAlarmScheduler.cancelAll(appContext);
    }

    @After
    public void tearDown() {
        AIOAlarmScheduler.cancelAlarm(appContext, AIOAlarmScheduler.TEST_ALARM_ID);
        AIOAlarmScheduler.cancelAll(appContext);
        NotificationManager nm = (NotificationManager) appContext.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.cancel(AIOAlarmScheduler.TEST_ALARM_ID);
            nm.cancel(1000);
            nm.cancel(99999);
        }
        if (backupAlarms != null) {
            new AIOAlarmStorage(deContext).saveAlarms(backupAlarms);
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

    private static AIOAlarmStorage.AlarmEntry makeEntry(int id, String title, long triggerTimeMs) {
        AIOAlarmStorage.AlarmEntry e = new AIOAlarmStorage.AlarmEntry();
        e.id = id;
        e.title = title;
        e.body = "Body " + id;
        e.triggerTimeMs = triggerTimeMs;
        e.vibrate = true;
        e.category = "Test";
        return e;
    }

    @Test
    public void storage_concurrentMultiInstanceRealDePrefs_durabilityAndDeduplication() throws Exception {
        long future = System.currentTimeMillis() + 3_600_000L;
        AIOAlarmStorage initialStorage = new AIOAlarmStorage(appContext);
        List<AIOAlarmStorage.AlarmEntry> initial = new ArrayList<>();
        initial.add(makeEntry(AIOAlarmScheduler.TEST_ALARM_ID, "Ignored Test", future));
        initial.add(makeEntry(70001, "Keep 70001", future + 1000L));
        initial.add(makeEntry(70001, "Dup 70001", future + 2000L));
        for (int i = 0; i < 16; i++) {
            initial.add(makeEntry(71000 + i, "Remove " + i, future + 5000L + i * 1000L));
        }

        assertTrue(initialStorage.saveAlarms(initial));
        List<AIOAlarmStorage.AlarmEntry> afterSave = new AIOAlarmStorage(deContext).getAlarms();
        assertEquals(17, afterSave.size());
        for (AIOAlarmStorage.AlarmEntry e : afterSave) {
            assertNotEquals(AIOAlarmScheduler.TEST_ALARM_ID, e.id);
        }

        // Removing an absent ID returns true cleanly without disturbing existing entries
        assertTrue(new AIOAlarmStorage(deContext).removeAlarm(9999999));

        CountDownLatch startGate = new CountDownLatch(1);
        CountDownLatch doneLatch = new CountDownLatch(16);
        List<Throwable> errors = Collections.synchronizedList(new ArrayList<>());

        for (int i = 0; i < 16; i++) {
            final int idToRemove = 71000 + i;
            final Context ctx = (i % 2 == 0) ? appContext : deContext;
            new Thread(() -> {
                try {
                    startGate.await(5, TimeUnit.SECONDS);
                    assertTrue(new AIOAlarmStorage(ctx).removeAlarm(idToRemove));
                    assertNotNull(new AIOAlarmStorage(appContext).getAlarms());
                } catch (Throwable t) {
                    errors.add(t);
                } finally {
                    doneLatch.countDown();
                }
            }).start();
        }
        startGate.countDown();
        assertTrue("Concurrent DE storage workers timed out", doneLatch.await(15, TimeUnit.SECONDS));
        assertTrue("Unexpected worker errors: " + errors, errors.isEmpty());

        List<AIOAlarmStorage.AlarmEntry> remaining = new AIOAlarmStorage(deContext).getAlarms();
        assertEquals(1, remaining.size());
        assertEquals(70001, remaining.get(0).id);
        assertEquals("Keep 70001", remaining.get(0).title);
    }

    @Test
    public void plugin_scheduleAlarms_handlesMissingReorderedNonNumericAndReservedIds() throws Exception {
        long baseTime = System.currentTimeMillis() + 3_600_000L;

        // Batch 1: missing IDs (A, B), non-numeric IDs ("cls-1", "cls-2"), invalid/reserved IDs (-99999, 0), and valid 99999
        JSArray batch1 = new JSArray();
        batch1.put(new JSObject()
            .put("title", "Missing A")
            .put("body", "Alpha")
            .put("triggerTimeMs", baseTime + 10_000L)
            .put("category", "Lecture"));
        batch1.put(new JSObject()
            .put("title", "Missing B")
            .put("body", "Beta")
            .put("triggerTimeMs", baseTime + 20_000L)
            .put("category", "Task"));
        batch1.put(new JSObject()
            .put("id", "cls-1")
            .put("title", "Same Title")
            .put("body", "Same Body")
            .put("triggerTimeMs", baseTime + 30_000L)
            .put("category", "Lecture"));
        batch1.put(new JSObject()
            .put("id", "cls-2")
            .put("title", "Same Title")
            .put("body", "Same Body")
            .put("triggerTimeMs", baseTime + 30_000L)
            .put("category", "Lecture"));
        batch1.put(new JSObject()
            .put("id", AIOAlarmScheduler.TEST_ALARM_ID)
            .put("title", "Spoofed Test ID")
            .put("triggerTimeMs", baseTime + 40_000L)
            .put("category", "Task"));
        batch1.put(new JSObject()
            .put("id", 0)
            .put("title", "Zero ID")
            .put("triggerTimeMs", baseTime + 50_000L)
            .put("category", "Task"));
        batch1.put(new JSObject()
            .put("id", 99999)
            .put("title", "Regular 99999")
            .put("triggerTimeMs", baseTime + 60_000L)
            .put("category", "Lecture"));

        CapturingPluginCall call1 = new CapturingPluginCall("scheduleAlarms", new JSObject().put("alarms", batch1));
        plugin.scheduleAlarms(call1);
        assertTrue(call1.latch.await(15, TimeUnit.SECONDS));
        assertNull("Unexpected rejection: " + call1.rejectedMessage.get(), call1.rejectedMessage.get());
        assertEquals(7, call1.resolvedData.get().getInt("scheduledCount"));

        List<AIOAlarmStorage.AlarmEntry> stored1 = new AIOAlarmStorage(deContext).getAlarms();
        assertEquals(7, stored1.size());

        Map<String, Integer> titleToId1 = new HashMap<>();
        Set<Integer> uniqueIds1 = new HashSet<>();
        int idCls1 = -1;
        int idCls2 = -1;
        for (AIOAlarmStorage.AlarmEntry e : stored1) {
            assertTrue("All regular IDs must be positive: " + e.id, e.id > 0);
            assertNotEquals(AIOAlarmScheduler.TEST_ALARM_ID, e.id);
            assertTrue("Duplicate ID found: " + e.id, uniqueIds1.add(e.id));
            if ("Missing A".equals(e.title) || "Missing B".equals(e.title)) {
                titleToId1.put(e.title, e.id);
            } else if ("Same Title".equals(e.title)) {
                if (idCls1 == -1) idCls1 = e.id;
                else idCls2 = e.id;
            }
        }
        assertNotEquals(-1, idCls1);
        assertNotEquals(-1, idCls2);
        assertNotEquals("cls-1 and cls-2 must not collide", idCls1, idCls2);
        assertTrue(uniqueIds1.contains(99999));

        // Batch 2: Reorder Missing B before Missing A -> deterministic IDs must remain invariant to order
        JSArray batch2 = new JSArray();
        batch2.put(new JSObject()
            .put("title", "Missing B")
            .put("body", "Beta")
            .put("triggerTimeMs", baseTime + 20_000L)
            .put("category", "Task"));
        batch2.put(new JSObject()
            .put("title", "Missing A")
            .put("body", "Alpha")
            .put("triggerTimeMs", baseTime + 10_000L)
            .put("category", "Lecture"));

        CapturingPluginCall call2 = new CapturingPluginCall("scheduleAlarms", new JSObject().put("alarms", batch2));
        plugin.scheduleAlarms(call2);
        assertTrue(call2.latch.await(15, TimeUnit.SECONDS));
        assertNull(call2.rejectedMessage.get());
        assertEquals(2, call2.resolvedData.get().getInt("scheduledCount"));

        List<AIOAlarmStorage.AlarmEntry> stored2 = new AIOAlarmStorage(deContext).getAlarms();
        assertEquals(2, stored2.size());
        for (AIOAlarmStorage.AlarmEntry e : stored2) {
            assertEquals(titleToId1.get(e.title), Integer.valueOf(e.id));
        }
    }

    @Test
    public void testAlarmAndReceiver_disjointFromRegularAlarmsAndNeverDeletesOnMissingOrTestId() throws Exception {
        long future = System.currentTimeMillis() + 3_600_000L;
        AIOAlarmStorage storage = new AIOAlarmStorage(deContext);
        storage.saveAlarms(Arrays.asList(
            makeEntry(1000, "Regular 1000", future),
            makeEntry(99999, "Regular 99999", future + 10_000L)
        ));

        // 1. scheduleTestAlarm arms TEST_ALARM_ID (-99999) without entering AIOAlarmStorage
        CapturingPluginCall testCall = new CapturingPluginCall("scheduleTestAlarm", new JSObject().put("vibrate", true));
        plugin.scheduleTestAlarm(testCall);
        assertTrue(testCall.latch.await(15, TimeUnit.SECONDS));
        assertNull("Unexpected test alarm rejection: " + testCall.rejectedMessage.get(), testCall.rejectedMessage.get());
        assertTrue(testCall.resolvedData.get().getBoolean("ok"));

        int noCreateFlag = PendingIntent.FLAG_NO_CREATE | PendingIntent.FLAG_IMMUTABLE;
        Intent checkIntent = new Intent(appContext, AIOAlarmReceiver.class)
            .setAction(AIOAlarmReceiver.ACTION_EXACT_ALARM);
        PendingIntent testPi = PendingIntent.getBroadcast(
            appContext,
            AIOAlarmScheduler.TEST_ALARM_ID,
            checkIntent,
            noCreateFlag
        );
        assertNotNull("TEST_ALARM_ID PendingIntent must exist", testPi);
        assertEquals(2, storage.getAlarms().size());

        // 2. Firing AIOAlarmReceiver without "id" extra must NOT default to 1000 or delete alarm 1000
        AIOAlarmReceiver receiver = new AIOAlarmReceiver();
        Intent missingIdBroadcast = new Intent(deContext, AIOAlarmReceiver.class)
            .setAction(AIOAlarmReceiver.ACTION_EXACT_ALARM)
            .putExtra("title", "No ID")
            .putExtra("vibrate", false);
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> receiver.onReceive(deContext, missingIdBroadcast));
        awaitAlarmWorkerBarrier();
        assertEquals(2, storage.getAlarms().size());

        // 3. Firing AIOAlarmReceiver with TEST_ALARM_ID must NOT delete stored alarms
        Intent testBroadcast = new Intent(deContext, AIOAlarmReceiver.class)
            .setAction(AIOAlarmReceiver.ACTION_EXACT_ALARM)
            .putExtra("id", AIOAlarmScheduler.TEST_ALARM_ID)
            .putExtra("title", "Test Alarm")
            .putExtra("vibrate", false);
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> receiver.onReceive(deContext, testBroadcast));
        awaitAlarmWorkerBarrier();
        assertEquals(2, storage.getAlarms().size());

        // 4. Firing AIOAlarmReceiver with explicit regular ID 1000 removes 1000 off main thread while keeping 99999
        Intent regularBroadcast = new Intent(deContext, AIOAlarmReceiver.class)
            .setAction(AIOAlarmReceiver.ACTION_EXACT_ALARM)
            .putExtra("id", 1000)
            .putExtra("title", "Regular 1000")
            .putExtra("vibrate", false);
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> receiver.onReceive(deContext, regularBroadcast));
        String workerName = awaitAlarmWorkerBarrier();
        assertEquals("AIOAlarmWorker", workerName);

        List<AIOAlarmStorage.AlarmEntry> remaining = storage.getAlarms();
        assertEquals(1, remaining.size());
        assertEquals(99999, remaining.get(0).id);
    }
}
