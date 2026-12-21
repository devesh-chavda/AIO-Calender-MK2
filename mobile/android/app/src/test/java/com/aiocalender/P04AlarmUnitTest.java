package com.aiocalender;

import org.junit.Test;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.util.Collections;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

public class P04AlarmUnitTest {

    @Test
    public void scheduleAlarm_returnsBooleanAndHandlesNullInputsSafely() {
        assertFalse(AIOAlarmScheduler.scheduleAlarm(null, null));
        assertEquals(
            AIOAlarmScheduler.ScheduleStatus.SKIPPED_INVALID,
            AIOAlarmScheduler.scheduleAlarmWithStatus(null, null)
        );

        AIOAlarmStorage.AlarmEntry futureEntry = new AIOAlarmStorage.AlarmEntry();
        futureEntry.id = 101;
        futureEntry.title = "Test";
        futureEntry.triggerTimeMs = System.currentTimeMillis() + 60_000L;

        assertFalse(AIOAlarmScheduler.scheduleAlarm(null, futureEntry));
        assertEquals(
            AIOAlarmScheduler.ScheduleStatus.SKIPPED_INVALID,
            AIOAlarmScheduler.scheduleAlarmWithStatus(null, futureEntry)
        );
    }

    @Test
    public void scheduleAlarm_rejectsPastAndCurrentTimestamps() {
        AIOAlarmStorage.AlarmEntry pastEntry = new AIOAlarmStorage.AlarmEntry();
        pastEntry.id = 102;
        pastEntry.triggerTimeMs = System.currentTimeMillis() - 1000L;

        assertFalse(AIOAlarmScheduler.scheduleAlarm(null, pastEntry));
        assertEquals(
            AIOAlarmScheduler.ScheduleStatus.SKIPPED_INVALID,
            AIOAlarmScheduler.scheduleAlarmWithStatus(null, pastEntry)
        );
    }

    @Test
    public void scheduler_nullContextGuardsDoNotThrow() {
        assertFalse(AIOAlarmScheduler.canScheduleExactAlarms(null));
        AIOAlarmScheduler.cancelAlarm(null, 1);
        AIOAlarmScheduler.cancelAll(null);
        AIOAlarmScheduler.rescheduleAll(null);
    }

    @Test
    public void storage_nullContextGuardsDoNotThrow() {
        AIOAlarmStorage storage = new AIOAlarmStorage(null);
        storage.saveAlarms(Collections.singletonList(new AIOAlarmStorage.AlarmEntry()));
        assertTrue(storage.getAlarms().isEmpty());
        storage.removeAlarm(1);
        storage.clearAlarms();
    }

    @Test
    public void p04Contracts_signaturesAndStaticLockPresent() throws Exception {
        Method scheduleMethod = AIOAlarmScheduler.class.getMethod(
            "scheduleAlarm",
            android.content.Context.class,
            AIOAlarmStorage.AlarmEntry.class
        );
        assertEquals(boolean.class, scheduleMethod.getReturnType());

        Field lockField = AIOAlarmStorage.class.getDeclaredField("LOCK");
        assertTrue(Modifier.isStatic(lockField.getModifiers()));
        assertTrue(Modifier.isPrivate(lockField.getModifiers()));
        assertTrue(Modifier.isFinal(lockField.getModifiers()));

        Field executorField = AIOAlarmPlugin.class.getDeclaredField("ALARM_EXECUTOR");
        assertTrue(Modifier.isStatic(executorField.getModifiers()));
        assertTrue(Modifier.isFinal(executorField.getModifiers()));
        executorField.setAccessible(true);
        assertNotNull(executorField.get(null));
    }
}
