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
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import javax.xml.parsers.DocumentBuilderFactory;

import static org.junit.Assert.*;

public class P11DirectBootUnitTest {

    private static final String ANDROID_NS = "http://schemas.android.com/apk/res/android";

    private File locateManifestFile() {
        String[] candidates = {
            "src/main/AndroidManifest.xml",
            "app/src/main/AndroidManifest.xml",
            "mobile/android/app/src/main/AndroidManifest.xml"
        };
        for (String candidate : candidates) {
            File f = new File(candidate);
            if (f.exists()) {
                return f;
            }
        }
        fail("Could not locate AndroidManifest.xml from working directory: " + new File(".").getAbsolutePath());
        return null;
    }

    private Element findComponentByName(Document doc, String tagName, String componentName) {
        NodeList nodes = doc.getElementsByTagName(tagName);
        for (int i = 0; i < nodes.getLength(); i++) {
            Element el = (Element) nodes.item(i);
            String name = el.getAttributeNS(ANDROID_NS, "name");
            if (componentName.equals(name)) {
                return el;
            }
        }
        return null;
    }

    @Test
    public void manifest_marksAlarmReceiverAndBootReceiverDirectBootAware_whilePreservingMainActivity() throws Exception {
        File manifestFile = locateManifestFile();
        DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
        factory.setNamespaceAware(true);
        Document doc = factory.newDocumentBuilder().parse(manifestFile);

        Element alarmReceiver = findComponentByName(doc, "receiver", ".AIOAlarmReceiver");
        assertNotNull("AIOAlarmReceiver must be declared in AndroidManifest.xml", alarmReceiver);
        assertEquals("true", alarmReceiver.getAttributeNS(ANDROID_NS, "directBootAware"));
        assertEquals("false", alarmReceiver.getAttributeNS(ANDROID_NS, "exported"));

        Element bootReceiver = findComponentByName(doc, "receiver", ".AIOBootReceiver");
        assertNotNull("AIOBootReceiver must be declared in AndroidManifest.xml", bootReceiver);
        assertEquals("true", bootReceiver.getAttributeNS(ANDROID_NS, "directBootAware"));

        Element mainActivity = findComponentByName(doc, "activity", ".MainActivity");
        assertNotNull("MainActivity must be declared in AndroidManifest.xml", mainActivity);
        assertFalse(
            "MainActivity must NOT be marked directBootAware because WebView/Firebase require CE storage",
            "true".equals(mainActivity.getAttributeNS(ANDROID_NS, "directBootAware"))
        );
        assertEquals("true", mainActivity.getAttributeNS(ANDROID_NS, "showWhenLocked"));
        assertEquals("true", mainActivity.getAttributeNS(ANDROID_NS, "turnScreenOn"));

        Element fullScreenPerm = findComponentByName(doc, "uses-permission", "android.permission.USE_FULL_SCREEN_INTENT");
        assertNotNull("USE_FULL_SCREEN_INTENT permission must remain declared", fullScreenPerm);

        Element bootPerm = findComponentByName(doc, "uses-permission", "android.permission.RECEIVE_BOOT_COMPLETED");
        assertNotNull("RECEIVE_BOOT_COMPLETED permission must remain declared", bootPerm);
    }

    @Test
    public void alarmReceiver_onReceive_isNullSafe() {
        AIOAlarmReceiver receiver = new AIOAlarmReceiver();
        receiver.onReceive(null, null);

        InMemorySharedPreferences dePrefs = new InMemorySharedPreferences();
        FakeStorageContext deContext = new FakeStorageContext(true, null, dePrefs);
        receiver.onReceive(deContext, null);
    }

    @Test
    public void alarmStorage_handlesNullContextGracefully() {
        AIOAlarmStorage storage = new AIOAlarmStorage(null);
        List<AIOAlarmStorage.AlarmEntry> alarms = storage.getAlarms();
        assertNotNull(alarms);
        assertTrue(alarms.isEmpty());
        storage.saveAlarms(Collections.emptyList());
        storage.removeAlarm(101);
        storage.clearAlarms();
    }

    @Test
    public void alarmStorage_lockedUser_neverCallsMoveSharedPreferencesOrCePrefs() {
        InMemorySharedPreferences cePrefs = new InMemorySharedPreferences();
        cePrefs.edit().putString("stored_alarms", "[]").commit();

        InMemorySharedPreferences dePrefs = new InMemorySharedPreferences();
        FakeStorageContext deContext = new FakeStorageContext(true, null, dePrefs);
        FakeStorageContext ceContext = new FakeStorageContext(false, deContext, cePrefs);

        AIOAlarmStorage storage = new AIOAlarmStorage(ceContext, Build.VERSION_CODES.N, Boolean.FALSE);

        assertEquals("moveSharedPreferencesFrom must not run while locked", 0, deContext.moveCalls);
        assertEquals("CE getSharedPreferences must not be accessed while locked", 0, ceContext.getPrefsCalls);
        assertTrue("DE getSharedPreferences must be accessed", deContext.getPrefsCalls > 0);
        assertNotNull(storage.getAlarms());
    }

    @Test
    public void alarmStorage_lockedUserWithNullDeContext_neverFallsBackToCeStorage() {
        InMemorySharedPreferences cePrefs = new InMemorySharedPreferences();
        FakeStorageContext ceContext = new FakeStorageContext(false, null, cePrefs) {
            @Override
            public SharedPreferences getSharedPreferences(String name, int mode) {
                throw new IllegalStateException("CE storage is locked");
            }
        };

        AIOAlarmStorage storage = new AIOAlarmStorage(ceContext, Build.VERSION_CODES.N, Boolean.FALSE);
        assertTrue(storage.getAlarms().isEmpty());
        storage.saveAlarms(Collections.emptyList());
        storage.removeAlarm(1);
        storage.clearAlarms();
    }

    @Test
    public void alarmStorage_unlockedUser_migratesOnlyWhenDeHasNoAlarms() {
        InMemorySharedPreferences cePrefs = new InMemorySharedPreferences();
        cePrefs.edit().putString("stored_alarms", "[]").commit();

        InMemorySharedPreferences emptyDePrefs = new InMemorySharedPreferences();
        FakeStorageContext deContext1 = new FakeStorageContext(true, null, emptyDePrefs);
        FakeStorageContext ceContext1 = new FakeStorageContext(false, deContext1, cePrefs);

        new AIOAlarmStorage(ceContext1, Build.VERSION_CODES.N, Boolean.TRUE);
        assertEquals("moveSharedPreferencesFrom should run once when unlocked and DE lacks stored_alarms", 1, deContext1.moveCalls);

        InMemorySharedPreferences populatedDePrefs = new InMemorySharedPreferences();
        populatedDePrefs.edit().putString("stored_alarms", "[{\"id\":7}]").commit();
        FakeStorageContext deContext2 = new FakeStorageContext(true, null, populatedDePrefs);
        FakeStorageContext ceContext2 = new FakeStorageContext(false, deContext2, cePrefs);

        new AIOAlarmStorage(ceContext2, Build.VERSION_CODES.N, Boolean.TRUE);
        assertEquals("moveSharedPreferencesFrom must NOT overwrite existing DE stored_alarms", 0, deContext2.moveCalls);
    }

    @Test
    public void alarmStorage_alreadyDeContext_skipsMigration() {
        InMemorySharedPreferences dePrefs = new InMemorySharedPreferences();
        FakeStorageContext deContext = new FakeStorageContext(true, null, dePrefs);
        FakeStorageContext callerDeContext = new FakeStorageContext(true, deContext, dePrefs);

        new AIOAlarmStorage(callerDeContext, Build.VERSION_CODES.N, Boolean.TRUE);
        assertEquals(0, deContext.moveCalls);
    }

    @Test
    public void alarmStorage_nullUserManager_treatedAsLocked_skipsMigration() {
        InMemorySharedPreferences cePrefs = new InMemorySharedPreferences();
        cePrefs.edit().putString("stored_alarms", "[]").commit();
        InMemorySharedPreferences dePrefs = new InMemorySharedPreferences();
        FakeStorageContext deContext = new FakeStorageContext(true, null, dePrefs);
        FakeStorageContext ceContext = new FakeStorageContext(false, deContext, cePrefs);

        new AIOAlarmStorage(ceContext, Build.VERSION_CODES.N, null);
        assertEquals("Missing UserManager must be treated as locked (no migration)", 0, deContext.moveCalls);
        assertEquals("CE getSharedPreferences must not be called when UserManager is null", 0, ceContext.getPrefsCalls);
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
        int getPrefsCalls = 0;
        int moveCalls = 0;

        FakeStorageContext(boolean deviceProtected, Context deContext, SharedPreferences prefs) {
            this.deviceProtected = deviceProtected;
            this.deContext = deContext;
            this.prefs = prefs;
        }

        @Override public boolean isDeviceProtectedStorage() { return deviceProtected; }
        @Override public Context createDeviceProtectedStorageContext() { return deContext; }

        @Override
        public SharedPreferences getSharedPreferences(String name, int mode) {
            getPrefsCalls++;
            return prefs;
        }

        @Override
        public boolean moveSharedPreferencesFrom(Context sourceContext, String name) {
            moveCalls++;
            if (sourceContext instanceof FakeStorageContext) {
                FakeStorageContext src = (FakeStorageContext) sourceContext;
                if (src.prefs != null && prefs != null) {
                    String val = src.prefs.getString("stored_alarms", null);
                    if (val != null) {
                        prefs.edit().putString("stored_alarms", val).commit();
                    }
                }
            }
            return true;
        }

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
