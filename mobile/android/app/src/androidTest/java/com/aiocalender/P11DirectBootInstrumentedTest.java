package com.aiocalender;

import android.app.NotificationManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.Test;
import org.junit.runner.RunWith;
import java.util.Collections;
import java.util.List;

import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class P11DirectBootInstrumentedTest {

    @Test
    public void manifestComponents_haveExpectedDirectBootAndLockscreenFlags() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        PackageManager pm = context.getPackageManager();
        int matchFlags = PackageManager.MATCH_DISABLED_COMPONENTS
            | PackageManager.MATCH_DIRECT_BOOT_AWARE
            | PackageManager.MATCH_DIRECT_BOOT_UNAWARE;

        ActivityInfo alarmReceiverInfo = pm.getReceiverInfo(
            new ComponentName(context, AIOAlarmReceiver.class),
            matchFlags
        );
        assertTrue(
            "AIOAlarmReceiver must have directBootAware=true",
            alarmReceiverInfo.directBootAware
        );
        assertFalse("AIOAlarmReceiver must remain exported=false", alarmReceiverInfo.exported);

        ActivityInfo bootReceiverInfo = pm.getReceiverInfo(
            new ComponentName(context, AIOBootReceiver.class),
            matchFlags
        );
        assertTrue(
            "AIOBootReceiver must have directBootAware=true",
            bootReceiverInfo.directBootAware
        );

        ActivityInfo mainActivityInfo = pm.getActivityInfo(
            new ComponentName(context, MainActivity.class),
            matchFlags
        );
        assertFalse(
            "MainActivity must remain non-directBootAware (WebView/Firebase require CE storage)",
            mainActivityInfo.directBootAware
        );
    }

    @Test
    public void alarmStorage_usesDeviceProtectedStorageContextOnApi24Plus() {
        Context appContext = InstrumentationRegistry.getInstrumentation().getTargetContext();
        assertTrue("minSdkVersion >= 24 expected", Build.VERSION.SDK_INT >= Build.VERSION_CODES.N);

        Context deContext = appContext.createDeviceProtectedStorageContext();
        assertNotNull(deContext);
        assertTrue(deContext.isDeviceProtectedStorage());

        AIOAlarmStorage storage = new AIOAlarmStorage(appContext);
        List<AIOAlarmStorage.AlarmEntry> backup = storage.getAlarms();
        try {
            AIOAlarmStorage.AlarmEntry entry = new AIOAlarmStorage.AlarmEntry();
            entry.id = 88011;
            entry.title = "P11 Direct Boot Test";
            entry.body = "DE storage verification";
            entry.triggerTimeMs = System.currentTimeMillis() + 600_000L;
            entry.vibrate = true;
            entry.category = "Test";

            storage.saveAlarms(Collections.singletonList(entry));

            AIOAlarmStorage deOnlyReader = new AIOAlarmStorage(deContext);
            List<AIOAlarmStorage.AlarmEntry> readFromDe = deOnlyReader.getAlarms();
            assertEquals(1, readFromDe.size());
            assertEquals(88011, readFromDe.get(0).id);

            deOnlyReader.removeAlarm(88011);
            assertTrue(new AIOAlarmStorage(deContext).getAlarms().isEmpty());
        } finally {
            storage.saveAlarms(backup);
        }
    }

    @Test
    public void alarmReceiver_handlesNullAndDeviceProtectedContextBroadcast() {
        Context appContext = InstrumentationRegistry.getInstrumentation().getTargetContext();
        Context deContext = appContext.createDeviceProtectedStorageContext();

        AIOAlarmReceiver receiver = new AIOAlarmReceiver();
        receiver.onReceive(null, null);
        receiver.onReceive(deContext, null);

        Intent intent = new Intent(deContext, AIOAlarmReceiver.class);
        intent.setAction(AIOAlarmReceiver.ACTION_EXACT_ALARM);
        intent.putExtra("id", 88012);
        intent.putExtra("title", "P11 Direct Boot Alarm");
        intent.putExtra("body", "Delivered using DE context");
        intent.putExtra("vibrate", false);

        receiver.onReceive(deContext, intent);

        NotificationManager nm = (NotificationManager) deContext.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.cancel(88012);
        }
    }
}
