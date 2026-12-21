package com.aiocalender;

import android.annotation.SuppressLint;
import android.app.AlarmManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;

@CapacitorPlugin(name = "AIOAlarm")
public class AIOAlarmPlugin extends Plugin {

    private static final ExecutorService ALARM_EXECUTOR = AIOAlarmScheduler.ALARM_EXECUTOR;

    static Integer tryParseValidRegularId(Object rawId) {
        if (rawId == null || rawId instanceof Boolean) {
            return null;
        }
        if (rawId instanceof Integer || rawId instanceof Long || rawId instanceof Short || rawId instanceof Byte) {
            long val = ((Number) rawId).longValue();
            if (val >= 1L && val <= Integer.MAX_VALUE && val != AIOAlarmScheduler.TEST_ALARM_ID) {
                return (int) val;
            }
            return null;
        }
        if (rawId instanceof Number) {
            double d = ((Number) rawId).doubleValue();
            if (Double.isFinite(d) && d == Math.rint(d) && d >= 1.0 && d <= (double) Integer.MAX_VALUE) {
                long val = (long) d;
                if (val >= 1L && val <= Integer.MAX_VALUE && val != AIOAlarmScheduler.TEST_ALARM_ID) {
                    return (int) val;
                }
            }
            return null;
        }
        if (rawId instanceof String) {
            String trimmed = ((String) rawId).trim();
            if (trimmed.isEmpty()) {
                return null;
            }
            for (int i = 0; i < trimmed.length(); i++) {
                char c = trimmed.charAt(i);
                if (i == 0 && c == '+' && trimmed.length() > 1) {
                    continue;
                }
                if (c < '0' || c > '9') {
                    return null;
                }
            }
            try {
                long parsed = Long.parseLong(trimmed);
                if (parsed >= 1L && parsed <= Integer.MAX_VALUE && parsed != AIOAlarmScheduler.TEST_ALARM_ID) {
                    return (int) parsed;
                }
            } catch (NumberFormatException ignored) {
            }
            return null;
        }
        return null;
    }

    static String buildFallbackIdSeed(
        Object rawId,
        String category,
        String title,
        String body,
        long triggerTimeMs
    ) {
        String rawPart = rawId != null ? String.valueOf(rawId) : "";
        String safeCategory = category != null ? category : "Alert";
        String safeTitle = title != null ? title : "";
        String safeBody = body != null ? body : "";
        return rawPart + "|" + safeCategory + "|" + safeTitle + "|" + safeBody + "|" + triggerTimeMs;
    }

    static int allocateFallbackId(String seed, Set<Integer> explicitIds, Set<Integer> seenIds) {
        int candidate = AIOAlarmScheduler.toSafePositiveId(seed);
        return allocateFallbackIdFromCandidate(candidate, explicitIds, seenIds);
    }

    static int allocateFallbackIdFromCandidate(
        int initialCandidate,
        Set<Integer> explicitIds,
        Set<Integer> seenIds
    ) {
        int candidate = initialCandidate;
        if (candidate < AIOAlarmScheduler.FALLBACK_ID_MIN || candidate > AIOAlarmScheduler.FALLBACK_ID_MAX) {
            candidate = AIOAlarmScheduler.FALLBACK_ID_MIN;
        }
        long maxAttempts = (long) AIOAlarmScheduler.FALLBACK_ID_MAX - (long) AIOAlarmScheduler.FALLBACK_ID_MIN + 1L;
        for (long attempt = 0; attempt < maxAttempts; attempt++) {
            if (candidate != AIOAlarmScheduler.TEST_ALARM_ID
                && candidate != AIOAlarmScheduler.LEGACY_TEST_ALARM_ID
                && (explicitIds == null || !explicitIds.contains(candidate))
                && (seenIds == null || !seenIds.contains(candidate))) {
                return candidate;
            }
            candidate = (candidate >= AIOAlarmScheduler.FALLBACK_ID_MAX)
                ? AIOAlarmScheduler.FALLBACK_ID_MIN
                : candidate + 1;
        }
        throw new IllegalStateException("Exhausted fallback alarm ID namespace");
    }

    private Context resolveAppContext() {
        Context context = getContext();
        if (context == null) {
            return null;
        }
        Context appContext = context.getApplicationContext();
        return appContext != null ? appContext : context;
    }

    @PluginMethod
    public void scheduleAlarms(PluginCall call) {
        if (call == null) {
            return;
        }
        JSArray alarmsArray = call.getArray("alarms");
        if (alarmsArray == null) {
            call.reject("Missing 'alarms' array");
            return;
        }

        Context context = resolveAppContext();
        if (context == null) {
            call.reject("Android context unavailable");
            return;
        }

        ALARM_EXECUTOR.execute(() -> {
            try {
                JSONArray jsonArr = alarmsArray;
                long parseNow = System.currentTimeMillis();

                Set<Integer> explicitIds = new HashSet<>();
                for (int i = 0; i < jsonArr.length(); i++) {
                    JSONObject obj = jsonArr.getJSONObject(i);
                    Object rawId = (obj.has("id") && !obj.isNull("id")) ? obj.opt("id") : null;
                    Integer validId = tryParseValidRegularId(rawId);
                    if (validId != null) {
                        explicitIds.add(validId);
                    }
                }

                List<AIOAlarmStorage.AlarmEntry> parsedEntries = new ArrayList<>();
                Set<Integer> seenIds = new HashSet<>();

                for (int i = 0; i < jsonArr.length(); i++) {
                    JSONObject obj = jsonArr.getJSONObject(i);
                    AIOAlarmStorage.AlarmEntry entry = new AIOAlarmStorage.AlarmEntry();
                    entry.title = obj.optString("title", "Lecture Reminder");
                    entry.body = obj.optString("body", "");
                    entry.triggerTimeMs = obj.optLong("triggerTimeMs", 0);
                    entry.vibrate = obj.optBoolean("vibrate", true);
                    entry.category = obj.optString("category", "Alert");

                    Object rawId = (obj.has("id") && !obj.isNull("id")) ? obj.opt("id") : null;
                    Integer validId = tryParseValidRegularId(rawId);
                    if (validId != null) {
                        entry.id = validId;
                    } else {
                        String seed = buildFallbackIdSeed(
                            rawId,
                            entry.category,
                            entry.title,
                            entry.body,
                            entry.triggerTimeMs
                        );
                        entry.id = allocateFallbackId(seed, explicitIds, seenIds);
                    }

                    if (entry.triggerTimeMs > parseNow && seenIds.add(entry.id)) {
                        parsedEntries.add(entry);
                    }
                }

                AIOAlarmScheduler.cancelAll(context);

                List<AIOAlarmStorage.AlarmEntry> armedEntries = new ArrayList<>();
                boolean capReached = false;
                try {
                    for (AIOAlarmStorage.AlarmEntry entry : parsedEntries) {
                        AIOAlarmScheduler.ScheduleStatus status = AIOAlarmScheduler.scheduleAlarmWithStatus(context, entry);
                        if (status == AIOAlarmScheduler.ScheduleStatus.ARMED) {
                            armedEntries.add(entry);
                        } else if (status == AIOAlarmScheduler.ScheduleStatus.CAP_REACHED) {
                            capReached = true;
                            break;
                        }
                    }
                } finally {
                    new AIOAlarmStorage(context).saveAlarms(armedEntries);
                }

                JSObject ret = new JSObject();
                ret.put("scheduledCount", armedEntries.size());
                ret.put("capReached", capReached);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Failed to schedule alarms: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void cancelAll(PluginCall call) {
        if (call == null) {
            return;
        }
        Context context = resolveAppContext();
        if (context == null) {
            call.reject("Android context unavailable");
            return;
        }

        ALARM_EXECUTOR.execute(() -> {
            try {
                AIOAlarmScheduler.cancelAll(context);
                JSObject ret = new JSObject();
                ret.put("ok", true);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Failed to cancel alarms: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void scheduleTestAlarm(PluginCall call) {
        if (call == null) {
            return;
        }
        Context context = resolveAppContext();
        if (context == null) {
            call.reject("Android context unavailable");
            return;
        }
        boolean vibrate = call.getBoolean("vibrate", true);

        ALARM_EXECUTOR.execute(() -> {
            try {
                AIOAlarmReceiver.ensureChannels(context);

                AIOAlarmStorage.AlarmEntry entry = new AIOAlarmStorage.AlarmEntry();
                entry.id = AIOAlarmScheduler.TEST_ALARM_ID;
                entry.title = vibrate ? "🔔 Lecture Alert (Vibrate ON)" : "🤫 Lecture Alert (Silent Mode)";
                entry.body = "AIO Calender MK2 alarm clock triggered successfully! This bypasses Doze & power-saving modes.";
                entry.triggerTimeMs = System.currentTimeMillis() + 5000;
                entry.vibrate = vibrate;
                entry.category = "Test";

                boolean armed = AIOAlarmScheduler.scheduleAlarm(context, entry);
                if (!armed) {
                    call.reject("Could not schedule test alarm (exact alarm permission or OS alarm limit reached)");
                    return;
                }

                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("message", "Test alarm scheduled for 5 seconds from now. Lock your screen to see it wake up!");
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Failed to schedule test alarm: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void checkDiagnostics(PluginCall call) {
        Context context = getContext();
        String packageName = context.getPackageName();

        boolean isBatteryIgnored = true;
        PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        if (pm != null) {
            isBatteryIgnored = pm.isIgnoringBatteryOptimizations(packageName);
        }

        boolean canScheduleExact = AIOAlarmScheduler.canScheduleExactAlarms(context);
        boolean areNotificationsEnabled = NotificationManagerCompat.from(context).areNotificationsEnabled();

        JSObject ret = new JSObject();
        ret.put("isBatteryOptimizationIgnored", isBatteryIgnored);
        ret.put("canScheduleExactAlarms", canScheduleExact);
        ret.put("areNotificationsEnabled", areNotificationsEnabled);
        ret.put("manufacturer", Build.MANUFACTURER != null ? Build.MANUFACTURER.toLowerCase(Locale.ROOT) : "");
        ret.put("model", Build.MODEL != null ? Build.MODEL : "");
        ret.put("sdkVersion", Build.VERSION.SDK_INT);
        call.resolve(ret);
    }

    // Alarm clock reminders require Doze/battery-optimization exemption across OEMs (Rule 5 & P18 contract).
    @SuppressLint("BatteryLife")
    @PluginMethod
    public void requestIgnoreBatteryOptimization(PluginCall call) {
        Context context = getContext();
        String packageName = context.getPackageName();
        try {
            Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            intent.setData(Uri.parse("package:" + packageName));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Exception e) {
            openBatterySettings(call);
        }
    }

    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        Context context = getContext();
        String packageName = context.getPackageName();
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.parse("package:" + packageName));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Could not open battery settings: " + e.getMessage());
        }
    }

    @PluginMethod
    public void openExactAlarmSettings(PluginCall call) {
        Context context = getContext();
        String packageName = context.getPackageName();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                Intent intent = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM);
                intent.setData(Uri.parse("package:" + packageName));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(intent);
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Exception e) {
            openBatterySettings(call);
        }
    }

    @PluginMethod
    public void openAutostartSettings(PluginCall call) {
        Context context = getContext();
        String manufacturer = Build.MANUFACTURER != null ? Build.MANUFACTURER.toLowerCase(Locale.ROOT) : "";
        boolean launched = false;

        try {
            Intent intent = new Intent();
            if (manufacturer.contains("xiaomi") || manufacturer.contains("redmi") || manufacturer.contains("poco")) {
                intent.setComponent(new ComponentName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"));
            } else if (manufacturer.contains("samsung")) {
                // Galaxy S-series (including S24, S25, S26 Ultra) and One UI 5 / 6 / 7 / 8
                String[][] samsungTargets = {
                    {"com.samsung.android.sm", "com.samsung.android.sm.battery.ui.UsageLimitsActivity"},
                    {"com.samsung.android.lool", "com.samsung.android.sm.battery.ui.UsageLimitsActivity"},
                    {"com.samsung.android.lool", "com.samsung.android.sm.ui.battery.BatteryActivity"},
                    {"com.samsung.android.sm", "com.samsung.android.sm.ui.battery.BatteryActivity"},
                    {"com.samsung.android.sm", "com.samsung.android.sm.battery.ui.BatteryActivity"},
                    {"com.samsung.android.lool", "com.samsung.android.sm.battery.ui.BatteryActivity"}
                };
                for (String[] target : samsungTargets) {
                    try {
                        Intent samsungIntent = new Intent();
                        samsungIntent.setComponent(new ComponentName(target[0], target[1]));
                        samsungIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        context.startActivity(samsungIntent);
                        launched = true;
                        break;
                    } catch (Exception ignored) {
                    }
                }
            } else if (manufacturer.contains("oneplus") || manufacturer.contains("oppo") || manufacturer.contains("realme")) {
                intent.setComponent(new ComponentName("com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity"));
            } else if (manufacturer.contains("vivo") || manufacturer.contains("iqoo")) {
                intent.setComponent(new ComponentName("com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity"));
            } else if (manufacturer.contains("huawei") || manufacturer.contains("honor")) {
                intent.setComponent(new ComponentName("com.huawei.systemmanager", "com.huawei.systemmanager.optimize.process.ProtectActivity"));
            }

            if (intent.getComponent() != null) {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(intent);
                launched = true;
            }
        } catch (Exception ignored) {
        }

        if (!launched) {
            openBatterySettings(call);
        } else {
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        }
    }
}
