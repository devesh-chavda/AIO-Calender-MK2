package com.aiocalender;

import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.IntentSender;
import android.content.ServiceConnection;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.res.AssetManager;
import android.content.res.Configuration;
import android.content.res.Resources;
import android.database.DatabaseErrorHandler;
import android.database.sqlite.SQLiteDatabase;
import android.graphics.Bitmap;
import android.graphics.drawable.Drawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.UserHandle;
import android.view.Display;

import org.junit.Test;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.xml.parsers.DocumentBuilderFactory;

import static org.junit.Assert.*;

public class P24SigningAndAppUnitTest {

    private File locateAppFile(String relativeToApp) {
        String[] prefixes = {
            "",
            "app/",
            "mobile/android/app/"
        };
        for (String prefix : prefixes) {
            File candidate = new File(prefix + relativeToApp);
            if (candidate.exists()) {
                return candidate;
            }
        }
        fail("Could not locate " + relativeToApp + " from working directory: " + new File(".").getAbsolutePath());
        return null;
    }

    private String readText(File file) throws Exception {
        return new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8);
    }

    private static String extractBraceBlock(String source, String headerRegex) {
        Matcher matcher = Pattern.compile(headerRegex).matcher(source);
        assertTrue("Expected block matching: " + headerRegex, matcher.find());
        int openBraceIndex = source.indexOf('{', matcher.start());
        assertTrue("Expected '{' after block header", openBraceIndex >= 0);

        int depth = 0;
        for (int i = openBraceIndex; i < source.length(); i++) {
            char c = source.charAt(i);
            if (c == '{') {
                depth++;
            } else if (c == '}') {
                depth--;
                if (depth == 0) {
                    return source.substring(openBraceIndex + 1, i);
                }
            }
        }
        fail("Unclosed brace block for: " + headerRegex);
        return "";
    }

    @Test
    public void buildGradle_hasNoHardcodedSigningFallbacks_andFailsClosed() throws Exception {
        String gradle = readText(locateAppFile("build.gradle"));
        String signingConfigsBlock = extractBraceBlock(gradle, "\\bsigningConfigs\\s*\\{");
        String releaseSigningBlock = extractBraceBlock(signingConfigsBlock, "\\brelease\\s*\\{");

        assertFalse(
            "signingConfigs must not contain hardcoded 'aiocalendermk2' credentials",
            signingConfigsBlock.contains("'aiocalendermk2'") || signingConfigsBlock.contains("\"aiocalendermk2\"")
        );

        String withoutAppId = gradle.replace("applicationId \"com.aiocalendermk2\"", "");
        assertFalse(
            "build.gradle must not contain hardcoded 'aiocalendermk2' signing fallback",
            withoutAppId.contains("'aiocalendermk2'") || withoutAppId.contains("\"aiocalendermk2\"")
        );

        assertTrue("release signing must check hasReleaseSigning", releaseSigningBlock.contains("hasReleaseSigning"));
        assertTrue(gradle.contains("keystore.properties"));
        assertTrue(gradle.contains("withInputStream"));
        assertTrue(gradle.contains("MK2_KEYSTORE_PASSWORD"));
        assertTrue(gradle.contains("MK2_KEY_ALIAS"));
        assertTrue(gradle.contains("MK2_KEY_PASSWORD"));
        assertTrue(gradle.contains("gradle.taskGraph.whenReady"));
        assertTrue(gradle.contains("GradleException"));
        assertFalse("Signing credentials must not be stored in project.ext", gradle.contains("project.ext."));
    }

    @Test
    public void stringsXml_andBuildGradle_preserveCalenderBrandingAndPackageId() throws Exception {
        String gradle = readText(locateAppFile("build.gradle"));
        assertTrue(
            "applicationId must be com.aiocalendermk2",
            gradle.contains("applicationId \"com.aiocalendermk2\"")
        );

        DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
        factory.setNamespaceAware(true);
        Document doc = factory.newDocumentBuilder().parse(locateAppFile("src/main/res/values/strings.xml"));
        NodeList stringNodes = doc.getElementsByTagName("string");
        Map<String, String> values = new HashMap<>();
        for (int i = 0; i < stringNodes.getLength(); i++) {
            Element el = (Element) stringNodes.item(i);
            values.put(el.getAttribute("name"), el.getTextContent());
        }

        assertEquals("AIO Calender MK2", values.get("app_name"));
        assertEquals("AIO Calender MK2", values.get("title_activity_main"));
        String serverClientId = values.get("server_client_id");
        assertNotNull(serverClientId);
        assertTrue(serverClientId.endsWith(".apps.googleusercontent.com"));
    }

    @Test
    public void alarmStorage_jsonRoundTripAndControlCharsAndDefaults_preserved() {
        assertNull(AIOAlarmStorage.AlarmEntry.fromJson(null));

        AIOAlarmStorage.AlarmEntry rich = new AIOAlarmStorage.AlarmEntry();
        rich.id = 88240;
        rich.title = "Quote \"Test\" \\ Slash\nNewline\tTab";
        rich.body = "Bell\u0007\b\f\rEmoji 🔔";
        rich.triggerTimeMs = 1_950_000_000_000L;
        rich.vibrate = false;
        rich.category = "Lecture";

        InMemorySharedPreferences prefs = new InMemorySharedPreferences();
        FakeStorageContext deContext = new FakeStorageContext(true, null, prefs);
        AIOAlarmStorage storage = new AIOAlarmStorage(deContext, Build.VERSION_CODES.N, Boolean.TRUE);
        assertTrue(storage.saveAlarms(Collections.singletonList(rich)));

        List<AIOAlarmStorage.AlarmEntry> loaded = storage.getAlarms();
        assertEquals(1, loaded.size());
        assertEquals(rich.id, loaded.get(0).id);
        assertEquals(rich.title, loaded.get(0).title);
        assertEquals(rich.body, loaded.get(0).body);
        assertEquals(rich.triggerTimeMs, loaded.get(0).triggerTimeMs);
        assertEquals(rich.vibrate, loaded.get(0).vibrate);
        assertEquals(rich.category, loaded.get(0).category);

        // Verify defaults when optional fields are omitted in stored JSON
        prefs.edit().putString("stored_alarms", "[{\"id\":88245}]").commit();
        List<AIOAlarmStorage.AlarmEntry> defaults = storage.getAlarms();
        assertEquals(1, defaults.size());
        assertEquals(88245, defaults.get(0).id);
        assertEquals("AIO Calender Reminder", defaults.get(0).title);
        assertEquals("", defaults.get(0).body);
        assertEquals(0L, defaults.get(0).triggerTimeMs);
        assertTrue(defaults.get(0).vibrate);
        assertEquals("Alert", defaults.get(0).category);
    }

    @Test
    public void scheduler_scheduleAlarmWithStatus_rejectsNullAndNonFutureTimestamps() {
        InMemorySharedPreferences prefs = new InMemorySharedPreferences();
        FakeStorageContext fakeContext = new FakeStorageContext(true, null, prefs);

        assertEquals(
            AIOAlarmScheduler.ScheduleStatus.SKIPPED_INVALID,
            AIOAlarmScheduler.scheduleAlarmWithStatus(fakeContext, null)
        );
        assertFalse(AIOAlarmScheduler.scheduleAlarm(fakeContext, null));

        long[] invalidTimestamps = {
            0L,
            -1L,
            System.currentTimeMillis() - 1000L
        };
        for (long ts : invalidTimestamps) {
            AIOAlarmStorage.AlarmEntry entry = new AIOAlarmStorage.AlarmEntry();
            entry.id = 88249;
            entry.title = "Invalid";
            entry.triggerTimeMs = ts;
            assertEquals(
                AIOAlarmScheduler.ScheduleStatus.SKIPPED_INVALID,
                AIOAlarmScheduler.scheduleAlarmWithStatus(fakeContext, entry)
            );
            assertFalse(AIOAlarmScheduler.scheduleAlarm(fakeContext, entry));
        }
    }

    private static class InMemorySharedPreferences implements SharedPreferences {
        private final Map<String, Object> map = new HashMap<>();

        @Override public Map<String, ?> getAll() { return new HashMap<>(map); }
        @Override public String getString(String key, String defValue) {
            Object v = map.get(key);
            return v instanceof String ? (String) v : defValue;
        }
        @Override public Set<String> getStringSet(String key, Set<String> defValues) { return defValues; }
        @Override public int getInt(String key, int defValue) { return defValue; }
        @Override public long getLong(String key, long defValue) { return defValue; }
        @Override public float getFloat(String key, float defValue) { return defValue; }
        @Override public boolean getBoolean(String key, boolean defValue) { return defValue; }
        @Override public boolean contains(String key) { return map.containsKey(key); }
        @Override public void registerOnSharedPreferenceChangeListener(OnSharedPreferenceChangeListener listener) {}
        @Override public void unregisterOnSharedPreferenceChangeListener(OnSharedPreferenceChangeListener listener) {}

        @Override
        public Editor edit() {
            return new Editor() {
                private final Map<String, Object> pending = new HashMap<>();
                private final Set<String> removals = new HashSet<>();
                private boolean clearAll = false;

                @Override public Editor putString(String key, String value) { pending.put(key, value); return this; }
                @Override public Editor putStringSet(String key, Set<String> values) { pending.put(key, values); return this; }
                @Override public Editor putInt(String key, int value) { pending.put(key, value); return this; }
                @Override public Editor putLong(String key, long value) { pending.put(key, value); return this; }
                @Override public Editor putFloat(String key, float value) { pending.put(key, value); return this; }
                @Override public Editor putBoolean(String key, boolean value) { pending.put(key, value); return this; }
                @Override public Editor remove(String key) { removals.add(key); return this; }
                @Override public Editor clear() { clearAll = true; return this; }

                @Override
                public boolean commit() {
                    if (clearAll) map.clear();
                    for (String k : removals) map.remove(k);
                    map.putAll(pending);
                    return true;
                }

                @Override
                public void apply() {
                    commit();
                }
            };
        }
    }

    private static class FakeStorageContext extends Context {
        private final boolean deviceProtected;
        private final Context deContext;
        private final SharedPreferences prefs;

        FakeStorageContext(boolean deviceProtected, Context deContext, SharedPreferences prefs) {
            this.deviceProtected = deviceProtected;
            this.deContext = deContext;
            this.prefs = prefs;
        }

        @Override public boolean isDeviceProtectedStorage() { return deviceProtected; }
        @Override public Context createDeviceProtectedStorageContext() { return deContext != null ? deContext : (deviceProtected ? this : null); }
        @Override public SharedPreferences getSharedPreferences(String name, int mode) { return prefs; }
        @Override public boolean moveSharedPreferencesFrom(Context sourceContext, String name) { return true; }
        @Override public AssetManager getAssets() { return null; }
        @Override public Resources getResources() { return null; }
        @Override public PackageManager getPackageManager() { return null; }
        @Override public ContentResolver getContentResolver() { return null; }
        @Override public Looper getMainLooper() { return null; }
        @Override public Context getApplicationContext() { return this; }
        @Override public void setTheme(int resid) {}
        @Override public Resources.Theme getTheme() { return null; }
        @Override public ClassLoader getClassLoader() { return getClass().getClassLoader(); }
        @Override public String getPackageName() { return "com.aiocalendermk2"; }
        @Override public ApplicationInfo getApplicationInfo() { return null; }
        @Override public String getPackageResourcePath() { return null; }
        @Override public String getPackageCodePath() { return null; }
        @Override public boolean deleteSharedPreferences(String name) { return false; }
        @Override public FileInputStream openFileInput(String name) { return null; }
        @Override public FileOutputStream openFileOutput(String name, int mode) { return null; }
        @Override public boolean deleteFile(String name) { return false; }
        @Override public File getFileStreamPath(String name) { return null; }
        @Override public File getDataDir() { return null; }
        @Override public File getFilesDir() { return null; }
        @Override public File getNoBackupFilesDir() { return null; }
        @Override public File getExternalFilesDir(String type) { return null; }
        @Override public File[] getExternalFilesDirs(String type) { return new File[0]; }
        @Override public File getObbDir() { return null; }
        @Override public File[] getObbDirs() { return new File[0]; }
        @Override public File getCacheDir() { return null; }
        @Override public File getCodeCacheDir() { return null; }
        @Override public File getExternalCacheDir() { return null; }
        @Override public File[] getExternalCacheDirs() { return new File[0]; }
        @Override public File[] getExternalMediaDirs() { return new File[0]; }
        @Override public String[] fileList() { return new String[0]; }
        @Override public File getDir(String name, int mode) { return null; }
        @Override public SQLiteDatabase openOrCreateDatabase(String name, int mode, SQLiteDatabase.CursorFactory factory) { return null; }
        @Override public SQLiteDatabase openOrCreateDatabase(String name, int mode, SQLiteDatabase.CursorFactory factory, DatabaseErrorHandler errorHandler) { return null; }
        @Override public boolean moveDatabaseFrom(Context sourceContext, String name) { return false; }
        @Override public boolean deleteDatabase(String name) { return false; }
        @Override public File getDatabasePath(String name) { return null; }
        @Override public String[] databaseList() { return new String[0]; }
        @Override public Drawable getWallpaper() { return null; }
        @Override public Drawable peekWallpaper() { return null; }
        @Override public int getWallpaperDesiredMinimumWidth() { return 0; }
        @Override public int getWallpaperDesiredMinimumHeight() { return 0; }
        @Override public void setWallpaper(Bitmap bitmap) {}
        @Override public void setWallpaper(InputStream data) {}
        @Override public void clearWallpaper() {}
        @Override public void startActivity(Intent intent) {}
        @Override public void startActivity(Intent intent, Bundle options) {}
        @Override public void startActivities(Intent[] intents) {}
        @Override public void startActivities(Intent[] intents, Bundle options) {}
        @Override public void startIntentSender(IntentSender intent, Intent fillInIntent, int flagsMask, int flagsValues, int extraFlags) {}
        @Override public void startIntentSender(IntentSender intent, Intent fillInIntent, int flagsMask, int flagsValues, int extraFlags, Bundle options) {}
        @Override public void sendBroadcast(Intent intent) {}
        @Override public void sendBroadcast(Intent intent, String receiverPermission) {}
        @Override public void sendOrderedBroadcast(Intent intent, String receiverPermission) {}
        @Override public void sendOrderedBroadcast(Intent intent, String receiverPermission, BroadcastReceiver resultReceiver, Handler scheduler, int initialCode, String initialData, Bundle initialExtras) {}
        @Override public void sendBroadcastAsUser(Intent intent, UserHandle user) {}
        @Override public void sendBroadcastAsUser(Intent intent, UserHandle user, String receiverPermission) {}
        @Override public void sendOrderedBroadcastAsUser(Intent intent, UserHandle user, String receiverPermission, BroadcastReceiver resultReceiver, Handler scheduler, int initialCode, String initialData, Bundle initialExtras) {}
        @Override public void sendStickyBroadcast(Intent intent) {}
        @Override public void sendStickyOrderedBroadcast(Intent intent, BroadcastReceiver resultReceiver, Handler scheduler, int initialCode, String initialData, Bundle initialExtras) {}
        @Override public void removeStickyBroadcast(Intent intent) {}
        @Override public void sendStickyBroadcastAsUser(Intent intent, UserHandle user) {}
        @Override public void sendStickyOrderedBroadcastAsUser(Intent intent, UserHandle user, BroadcastReceiver resultReceiver, Handler scheduler, int initialCode, String initialData, Bundle initialExtras) {}
        @Override public void removeStickyBroadcastAsUser(Intent intent, UserHandle user) {}
        @Override public Intent registerReceiver(BroadcastReceiver receiver, IntentFilter filter) { return null; }
        @Override public Intent registerReceiver(BroadcastReceiver receiver, IntentFilter filter, int flags) { return null; }
        @Override public Intent registerReceiver(BroadcastReceiver receiver, IntentFilter filter, String broadcastPermission, Handler scheduler) { return null; }
        @Override public Intent registerReceiver(BroadcastReceiver receiver, IntentFilter filter, String broadcastPermission, Handler scheduler, int flags) { return null; }
        @Override public void unregisterReceiver(BroadcastReceiver receiver) {}
        @Override public ComponentName startService(Intent service) { return null; }
        @Override public ComponentName startForegroundService(Intent service) { return null; }
        @Override public boolean stopService(Intent service) { return false; }
        @Override public boolean bindService(Intent service, ServiceConnection conn, int flags) { return false; }
        @Override public void unbindService(ServiceConnection conn) {}
        @Override public boolean startInstrumentation(ComponentName className, String profileFile, Bundle arguments) { return false; }
        @Override public Object getSystemService(String name) { return null; }
        @Override public String getSystemServiceName(Class<?> serviceClass) { return null; }
        @Override public int checkPermission(String permission, int pid, int uid) { return 0; }
        @Override public int checkCallingPermission(String permission) { return 0; }
        @Override public int checkCallingOrSelfPermission(String permission) { return 0; }
        @Override public int checkSelfPermission(String permission) { return 0; }
        @Override public void enforcePermission(String permission, int pid, int uid, String message) {}
        @Override public void enforceCallingPermission(String permission, String message) {}
        @Override public void enforceCallingOrSelfPermission(String permission, String message) {}
        @Override public void grantUriPermission(String toPackage, Uri uri, int modeFlags) {}
        @Override public void revokeUriPermission(Uri uri, int modeFlags) {}
        @Override public void revokeUriPermission(String toPackage, Uri uri, int modeFlags) {}
        @Override public int checkUriPermission(Uri uri, int pid, int uid, int modeFlags) { return 0; }
        @Override public int checkCallingUriPermission(Uri uri, int modeFlags) { return 0; }
        @Override public int checkCallingOrSelfUriPermission(Uri uri, int modeFlags) { return 0; }
        @Override public int checkUriPermission(Uri uri, String readPermission, String writePermission, int pid, int uid, int modeFlags) { return 0; }
        @Override public void enforceUriPermission(Uri uri, int pid, int uid, int modeFlags, String message) {}
        @Override public void enforceCallingUriPermission(Uri uri, int modeFlags, String message) {}
        @Override public void enforceCallingOrSelfUriPermission(Uri uri, int modeFlags, String message) {}
        @Override public void enforceUriPermission(Uri uri, String readPermission, String writePermission, int pid, int uid, int modeFlags, String message) {}
        @Override public Context createPackageContext(String packageName, int flags) { return null; }
        @Override public Context createContextForSplit(String splitName) { return null; }
        @Override public Context createConfigurationContext(Configuration overrideConfiguration) { return null; }
        @Override public Context createDisplayContext(Display display) { return null; }
        @Override public boolean isRestricted() { return false; }
    }
}
