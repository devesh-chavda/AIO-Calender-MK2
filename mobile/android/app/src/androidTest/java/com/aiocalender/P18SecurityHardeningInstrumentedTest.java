package com.aiocalender;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.graphics.drawable.Drawable;

import androidx.activity.result.ActivityResult;
import androidx.appcompat.content.res.AppCompatResources;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import com.capacitorjs.plugins.localnotifications.LocalNotificationsPlugin;
import com.codetrixstudio.capacitor.GoogleAuth.GoogleAuth;
import com.getcapacitor.MessageHandler;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.junit.Test;
import org.junit.runner.RunWith;

import java.lang.reflect.Constructor;
import java.lang.reflect.Method;

import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class P18SecurityHardeningInstrumentedTest {

    @Test
    public void applicationInfo_disablesAllowBackupFlag() {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        ApplicationInfo appInfo = context.getApplicationInfo();
        assertNotNull(appInfo);
        assertEquals(
            "ApplicationInfo.FLAG_ALLOW_BACKUP must be cleared",
            0,
            appInfo.flags & ApplicationInfo.FLAG_ALLOW_BACKUP
        );
    }

    @Test
    public void notificationSmallIcon_resolvesViaGetIdentifierAndLoadsDrawable() {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        int resId = context.getResources().getIdentifier(
            "ic_stat_icon_config_sample",
            "drawable",
            context.getPackageName()
        );
        assertNotEquals("ic_stat_icon_config_sample drawable must not be stripped", 0, resId);

        Drawable drawable = AppCompatResources.getDrawable(context, resId);
        assertNotNull("ic_stat_icon_config_sample must load as a valid Drawable", drawable);
    }

    @Test
    public void capacitorPluginsAndBridge_retainRuntimeAnnotationsAndConstructors() throws Exception {
        // 1. AIOAlarmPlugin
        CapacitorPlugin alarmAnnotation = AIOAlarmPlugin.class.getAnnotation(CapacitorPlugin.class);
        assertNotNull("AIOAlarmPlugin must retain @CapacitorPlugin", alarmAnnotation);
        assertEquals("AIOAlarm", alarmAnnotation.name());

        Constructor<AIOAlarmPlugin> alarmCtor = AIOAlarmPlugin.class.getDeclaredConstructor();
        assertNotNull(alarmCtor.newInstance());

        String[] alarmMethods = {
            "scheduleAlarms",
            "cancelAll",
            "scheduleTestAlarm",
            "checkDiagnostics",
            "requestIgnoreBatteryOptimization",
            "openBatterySettings",
            "openExactAlarmSettings",
            "openAutostartSettings"
        };
        for (String name : alarmMethods) {
            Method m = AIOAlarmPlugin.class.getMethod(name, PluginCall.class);
            assertNotNull("AIOAlarmPlugin." + name + " must retain @PluginMethod", m.getAnnotation(PluginMethod.class));
        }

        // 2. GoogleAuth
        CapacitorPlugin googleAnnotation = GoogleAuth.class.getAnnotation(CapacitorPlugin.class);
        assertNotNull("GoogleAuth must retain @CapacitorPlugin", googleAnnotation);
        assertEquals("GoogleAuth", GoogleAuth.class.getSimpleName());

        Constructor<GoogleAuth> googleCtor = GoogleAuth.class.getDeclaredConstructor();
        assertNotNull(googleCtor.newInstance());

        for (String name : new String[]{"signIn", "refresh", "signOut", "initialize"}) {
            Method m = GoogleAuth.class.getMethod(name, PluginCall.class);
            assertNotNull("GoogleAuth." + name + " must retain @PluginMethod", m.getAnnotation(PluginMethod.class));
        }
        Method signInResult = GoogleAuth.class.getDeclaredMethod("signInResult", PluginCall.class, ActivityResult.class);
        assertNotNull("GoogleAuth.signInResult must retain @ActivityCallback", signInResult.getAnnotation(ActivityCallback.class));

        // 3. LocalNotificationsPlugin
        CapacitorPlugin localNotifAnnotation = LocalNotificationsPlugin.class.getAnnotation(CapacitorPlugin.class);
        assertNotNull("LocalNotificationsPlugin must retain @CapacitorPlugin", localNotifAnnotation);
        assertEquals("LocalNotifications", localNotifAnnotation.name());
        Constructor<LocalNotificationsPlugin> localNotifCtor = LocalNotificationsPlugin.class.getDeclaredConstructor();
        assertNotNull(localNotifCtor.newInstance());
        Method scheduleMethod = LocalNotificationsPlugin.class.getMethod("schedule", PluginCall.class);
        assertNotNull("LocalNotificationsPlugin.schedule must retain @PluginMethod", scheduleMethod.getAnnotation(PluginMethod.class));

        // 4. WebView MessageHandler JavascriptInterface
        Method postMessage = MessageHandler.class.getMethod("postMessage", String.class);
        assertNotNull(
            "MessageHandler.postMessage must retain @JavascriptInterface",
            postMessage.getAnnotation(android.webkit.JavascriptInterface.class)
        );
    }
}
