package com.aiocalender;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.util.Arrays;
import java.util.List;

import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class P24AppAndAlarmInstrumentedTest {

    private static final int ALARM_ID_1 = 88241;
    private static final int ALARM_ID_2 = 88242;

    private Context appContext;
    private List<AIOAlarmStorage.AlarmEntry> backupAlarms;

    @Before
    public void setUp() {
        appContext = InstrumentationRegistry.getInstrumentation().getTargetContext().getApplicationContext();
        backupAlarms = new AIOAlarmStorage(appContext).getAlarms();
        AIOAlarmScheduler.cancelAlarm(appContext, ALARM_ID_1);
        AIOAlarmScheduler.cancelAlarm(appContext, ALARM_ID_2);
    }

    @After
    public void tearDown() {
        AIOAlarmScheduler.cancelAlarm(appContext, ALARM_ID_1);
        AIOAlarmScheduler.cancelAlarm(appContext, ALARM_ID_2);
        if (backupAlarms != null) {
            new AIOAlarmStorage(appContext).saveAlarms(backupAlarms);
        }
    }

    @Test
    public void useAppContext_verifiesPackageNameAndBranding() {
        assertEquals("com.aiocalendermk2", appContext.getPackageName());
        assertEquals("AIO Calender MK2", appContext.getString(R.string.app_name));
        assertTrue(appContext.getApplicationInfo().minSdkVersion >= Build.VERSION_CODES.N);
    }

    @Test
    public void alarmStorageAndScheduler_armAndCancelSingleAlarmRoundTrip() {
        long future = System.currentTimeMillis() + 3_600_000L;

        AIOAlarmStorage.AlarmEntry e1 = new AIOAlarmStorage.AlarmEntry();
        e1.id = ALARM_ID_1;
        e1.title = "P24 Alarm 1";
        e1.body = "Body 1";
        e1.triggerTimeMs = future;
        e1.vibrate = true;
        e1.category = "Lecture";

        AIOAlarmStorage.AlarmEntry e2 = new AIOAlarmStorage.AlarmEntry();
        e2.id = ALARM_ID_2;
        e2.title = "P24 Alarm 2";
        e2.body = "Body 2";
        e2.triggerTimeMs = future + 60_000L;
        e2.vibrate = false;
        e2.category = "Task";

        assertEquals(
            AIOAlarmScheduler.ScheduleStatus.ARMED,
            AIOAlarmScheduler.scheduleAlarmWithStatus(appContext, e1)
        );
        assertEquals(
            AIOAlarmScheduler.ScheduleStatus.ARMED,
            AIOAlarmScheduler.scheduleAlarmWithStatus(appContext, e2)
        );
        assertTrue(new AIOAlarmStorage(appContext).saveAlarms(Arrays.asList(e1, e2)));

        int noCreateFlags = PendingIntent.FLAG_NO_CREATE | PendingIntent.FLAG_IMMUTABLE;
        Intent checkIntent = new Intent(appContext, AIOAlarmReceiver.class)
            .setAction(AIOAlarmReceiver.ACTION_EXACT_ALARM);

        assertNotNull(PendingIntent.getBroadcast(appContext, ALARM_ID_1, checkIntent, noCreateFlags));
        assertNotNull(PendingIntent.getBroadcast(appContext, ALARM_ID_2, checkIntent, noCreateFlags));

        AIOAlarmScheduler.cancelAlarm(appContext, ALARM_ID_1);

        assertNull(
            "Cancelled alarm PendingIntent must be null",
            PendingIntent.getBroadcast(appContext, ALARM_ID_1, checkIntent, noCreateFlags)
        );
        assertNotNull(
            "Remaining alarm PendingIntent must stay armed",
            PendingIntent.getBroadcast(appContext, ALARM_ID_2, checkIntent, noCreateFlags)
        );

        List<AIOAlarmStorage.AlarmEntry> stored = new AIOAlarmStorage(appContext).getAlarms();
        assertEquals(1, stored.size());
        assertEquals(ALARM_ID_2, stored.get(0).id);
    }

    @Test
    public void alarmEntry_toJsonAndFromJsonRoundTrip_preservesControlCharsAndDefaults() {
        assertNull(AIOAlarmStorage.AlarmEntry.fromJson(null));

        AIOAlarmStorage.AlarmEntry defaults = AIOAlarmStorage.AlarmEntry.fromJson(new JSONObject());
        assertNotNull(defaults);
        assertEquals(0, defaults.id);
        assertEquals("AIO Calender Reminder", defaults.title);
        assertEquals("", defaults.body);
        assertEquals(0L, defaults.triggerTimeMs);
        assertTrue(defaults.vibrate);
        assertEquals("Alert", defaults.category);

        AIOAlarmStorage.AlarmEntry rich = new AIOAlarmStorage.AlarmEntry();
        rich.id = 88240;
        rich.title = "Quote \"Test\" \\ Slash\nNewline\tTab";
        rich.body = "Bell\u0007\b\f\rEmoji 🔔";
        rich.triggerTimeMs = 1_950_000_000_000L;
        rich.vibrate = false;
        rich.category = "Lecture";

        JSONObject json = rich.toJson();
        assertNotNull(json);
        AIOAlarmStorage.AlarmEntry parsed = AIOAlarmStorage.AlarmEntry.fromJson(json);
        assertNotNull(parsed);
        assertEquals(rich.id, parsed.id);
        assertEquals(rich.title, parsed.title);
        assertEquals(rich.body, parsed.body);
        assertEquals(rich.triggerTimeMs, parsed.triggerTimeMs);
        assertEquals(rich.vibrate, parsed.vibrate);
        assertEquals(rich.category, parsed.category);
    }

    @Test
    public void alarmReceiver_createsNotificationChannelsOnApi26Plus() {
        AIOAlarmReceiver.ensureChannels(appContext);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) appContext.getSystemService(Context.NOTIFICATION_SERVICE);
            assertNotNull(nm);

            NotificationChannel vibrate = nm.getNotificationChannel(AIOAlarmReceiver.CHANNEL_VIBRATE);
            assertNotNull("Vibrate channel must exist", vibrate);
            assertEquals(NotificationManager.IMPORTANCE_HIGH, vibrate.getImportance());
            assertTrue(vibrate.shouldVibrate());
            assertTrue(
                "Lockscreen visibility must be PUBLIC or OS default VISIBILITY_NO_OVERRIDE (-1000)",
                vibrate.getLockscreenVisibility() == Notification.VISIBILITY_PUBLIC
                    || vibrate.getLockscreenVisibility() == -1000
            );

            NotificationChannel silent = nm.getNotificationChannel(AIOAlarmReceiver.CHANNEL_SILENT);
            assertNotNull("Silent channel must exist", silent);
            assertEquals(NotificationManager.IMPORTANCE_HIGH, silent.getImportance());
            assertFalse(silent.shouldVibrate());
            assertNull(silent.getSound());
            assertTrue(
                "Lockscreen visibility must be PUBLIC or OS default VISIBILITY_NO_OVERRIDE (-1000)",
                silent.getLockscreenVisibility() == Notification.VISIBILITY_PUBLIC
                    || silent.getLockscreenVisibility() == -1000
            );
        }
    }
}
