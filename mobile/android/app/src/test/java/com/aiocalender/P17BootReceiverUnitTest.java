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
import java.lang.reflect.Field;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import javax.xml.parsers.DocumentBuilderFactory;

import static org.junit.Assert.*;

public class P17BootReceiverUnitTest {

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
        fail("Could not locate AndroidManifest.xml from: " + new File(".").getAbsolutePath());
        return null;
    }

    private Element findReceiverByName(Document doc, String componentName) {
        NodeList nodes = doc.getElementsByTagName("receiver");
        for (int i = 0; i < nodes.getLength(); i++) {
            Element el = (Element) nodes.item(i);
            if (componentName.equals(el.getAttributeNS(ANDROID_NS, "name"))) {
                return el;
            }
        }
        return null;
    }

    private static Intent fakeIntent(final String action) {
        return new Intent() {
            @Override
            public String getAction() {
                return action;
            }
        };
    }

    @Test
    public void manifest_bootReceiverRemovesQuickbootActions_andPreservesDirectBootConfig() throws Exception {
        File manifestFile = locateManifestFile();
        DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
        factory.setNamespaceAware(true);
        Document doc = factory.newDocumentBuilder().parse(manifestFile);

        Element bootReceiver = findReceiverByName(doc, ".AIOBootReceiver");
        assertNotNull("AIOBootReceiver must be declared in AndroidManifest.xml", bootReceiver);
        assertEquals("true", bootReceiver.getAttributeNS(ANDROID_NS, "enabled"));
        assertEquals("true", bootReceiver.getAttributeNS(ANDROID_NS, "directBootAware"));
        assertEquals("true", bootReceiver.getAttributeNS(ANDROID_NS, "exported"));

        NodeList actions = bootReceiver.getElementsByTagName("action");
        List<String> declaredActions = new ArrayList<>();
        for (int i = 0; i < actions.getLength(); i++) {
            Element actionEl = (Element) actions.item(i);
            declaredActions.add(actionEl.getAttributeNS(ANDROID_NS, "name"));
        }

        assertEquals(2, declaredActions.size());
        assertTrue(declaredActions.contains("android.intent.action.BOOT_COMPLETED"));
        assertTrue(declaredActions.contains("android.intent.action.LOCKED_BOOT_COMPLETED"));
        assertFalse(declaredActions.contains("android.intent.action.QUICKBOOT_POWERON"));
        assertFalse(declaredActions.contains("com.htc.intent.action.QUICKBOOT_POWERON"));
    }

    @Test
    public void schedulerAndPlugin_shareSingleThreadAlarmExecutor() throws Exception {
        Field pluginField = AIOAlarmPlugin.class.getDeclaredField("ALARM_EXECUTOR");
        pluginField.setAccessible(true);
        ExecutorService pluginExecutor = (ExecutorService) pluginField.get(null);
        assertNotNull(pluginExecutor);
        assertSame(
            "AIOAlarmPlugin and AIOAlarmScheduler must share the single-thread ALARM_EXECUTOR",
            AIOAlarmScheduler.ALARM_EXECUTOR,
            pluginExecutor
        );
    }

    @Test
    public void bootReceiver_rejectsNullAndSpoofedQuickbootActions_withoutTouchingAsyncOrExecutor() {
        assertTrue(AIOBootReceiver.isSupportedBootAction(Intent.ACTION_BOOT_COMPLETED));
        assertTrue(AIOBootReceiver.isSupportedBootAction(Intent.ACTION_LOCKED_BOOT_COMPLETED));
        assertFalse(AIOBootReceiver.isSupportedBootAction(null));
        assertFalse(AIOBootReceiver.isSupportedBootAction(""));
        assertFalse(AIOBootReceiver.isSupportedBootAction("android.intent.action.QUICKBOOT_POWERON"));
        assertFalse(AIOBootReceiver.isSupportedBootAction("com.htc.intent.action.QUICKBOOT_POWERON"));
        assertFalse(AIOBootReceiver.isSupportedBootAction("com.aiocalender.SPOOFED_BOOT"));

        AtomicInteger asyncBeginCalls = new AtomicInteger(0);
        AtomicInteger executorCalls = new AtomicInteger(0);
        AtomicInteger rescheduleCalls = new AtomicInteger(0);

        AIOBootReceiver receiver = new AIOBootReceiver() {
            @Override
            AsyncCompletion beginAsync() {
                asyncBeginCalls.incrementAndGet();
                return null;
            }

            @Override
            Executor resolveExecutor() {
                return command -> {
                    executorCalls.incrementAndGet();
                    command.run();
                };
            }

            @Override
            BootEnvironment resolveEnvironment() {
                return new BootEnvironment() {
                    @Override public long elapsedRealtimeMs() { return 1_000L; }
                    @Override public int bootCount(Context context) { return 1; }
                    @Override public AIOAlarmStorage openStorage(Context context) { return new AIOAlarmStorage(context); }
                    @Override public void rescheduleAll(Context context) { rescheduleCalls.incrementAndGet(); }
                };
            }
        };

        InMemorySharedPreferences dePrefs = new InMemorySharedPreferences();
        FakeStorageContext deContext = new FakeStorageContext(true, null, dePrefs);

        receiver.onReceive(null, null);
        receiver.onReceive(null, fakeIntent(Intent.ACTION_BOOT_COMPLETED));
        receiver.onReceive(deContext, null);
        receiver.onReceive(deContext, fakeIntent(null));
        receiver.onReceive(deContext, fakeIntent("android.intent.action.QUICKBOOT_POWERON"));
        receiver.onReceive(deContext, fakeIntent("com.htc.intent.action.QUICKBOOT_POWERON"));
        receiver.onReceive(deContext, fakeIntent("android.intent.action.USER_PRESENT"));

        assertEquals(0, asyncBeginCalls.get());
        assertEquals(0, executorCalls.get());
        assertEquals(0, rescheduleCalls.get());
    }

    @Test
    public void bootReceiver_executesOffCallerThread_andFinishesAsyncCompletionInFinally() throws Exception {
        InMemorySharedPreferences dePrefs = new InMemorySharedPreferences();
        FakeStorageContext deContext = new FakeStorageContext(true, null, dePrefs);

        ExecutorService worker = Executors.newSingleThreadExecutor(r -> new Thread(r, "TestBootWorker"));
        try {
            CountDownLatch finishLatch = new CountDownLatch(1);
            AtomicInteger finishCalls = new AtomicInteger(0);
            AtomicInteger rescheduleCalls = new AtomicInteger(0);
            AtomicReference<Thread> workerThread = new AtomicReference<>();
            AtomicBoolean finishedAfterReschedule = new AtomicBoolean(false);

            AIOBootReceiver receiver = new AIOBootReceiver() {
                @Override
                AsyncCompletion beginAsync() {
                    return () -> {
                        finishedAfterReschedule.set(rescheduleCalls.get() == 1);
                        finishCalls.incrementAndGet();
                        finishLatch.countDown();
                    };
                }

                @Override
                Executor resolveExecutor() {
                    return worker;
                }

                @Override
                BootEnvironment resolveEnvironment() {
                    return new BootEnvironment() {
                        @Override public long elapsedRealtimeMs() { return 10_000L; }
                        @Override public int bootCount(Context context) { return 3; }
                        @Override public AIOAlarmStorage openStorage(Context context) { return new AIOAlarmStorage(context); }
                        @Override public void rescheduleAll(Context context) {
                            workerThread.set(Thread.currentThread());
                            rescheduleCalls.incrementAndGet();
                        }
                    };
                }
            };

            Thread callerThread = Thread.currentThread();
            receiver.onReceive(deContext, fakeIntent(Intent.ACTION_BOOT_COMPLETED));

            assertTrue("Worker did not finish within timeout", finishLatch.await(5, TimeUnit.SECONDS));
            assertEquals(1, rescheduleCalls.get());
            assertEquals(1, finishCalls.get());
            assertTrue(finishedAfterReschedule.get());
            assertNotNull(workerThread.get());
            assertNotSame(callerThread, workerThread.get());
        } finally {
            worker.shutdownNow();
        }
    }

    @Test
    public void bootReceiver_finishesAsyncCompletionOnRescheduleException_andDoesNotRecordCooldown() {
        InMemorySharedPreferences dePrefs = new InMemorySharedPreferences();
        FakeStorageContext deContext = new FakeStorageContext(true, null, dePrefs);

        AtomicInteger finishCalls = new AtomicInteger(0);
        AtomicInteger rescheduleCalls = new AtomicInteger(0);
        AtomicBoolean shouldThrow = new AtomicBoolean(true);

        AIOBootReceiver receiver = new AIOBootReceiver() {
            @Override
            AsyncCompletion beginAsync() {
                return finishCalls::incrementAndGet;
            }

            @Override
            Executor resolveExecutor() {
                return Runnable::run;
            }

            @Override
            BootEnvironment resolveEnvironment() {
                return new BootEnvironment() {
                    @Override public long elapsedRealtimeMs() { return 15_000L; }
                    @Override public int bootCount(Context context) { return 4; }
                    @Override public AIOAlarmStorage openStorage(Context context) { return new AIOAlarmStorage(context); }
                    @Override public void rescheduleAll(Context context) {
                        rescheduleCalls.incrementAndGet();
                        if (shouldThrow.get()) {
                            throw new IllegalStateException("Simulated scheduler failure");
                        }
                    }
                };
            }
        };

        receiver.onReceive(deContext, fakeIntent(Intent.ACTION_LOCKED_BOOT_COMPLETED));
        assertEquals(1, rescheduleCalls.get());
        assertEquals("finish() must run in finally even when rescheduleAll throws", 1, finishCalls.get());

        // Because rescheduleAll threw, cooldown must NOT have been recorded, so retry succeeds
        shouldThrow.set(false);
        receiver.onReceive(deContext, fakeIntent(Intent.ACTION_BOOT_COMPLETED));
        assertEquals(2, rescheduleCalls.get());
        assertEquals(2, finishCalls.get());
    }

    @Test
    public void bootReceiver_finishesAsyncCompletionWhenExecutorRejectsTask_andHandlesNullCompletion() {
        InMemorySharedPreferences dePrefs = new InMemorySharedPreferences();
        FakeStorageContext deContext = new FakeStorageContext(true, null, dePrefs);
        AtomicInteger finishCalls = new AtomicInteger(0);

        Executor rejectingExecutor = command -> {
            throw new RejectedExecutionException("Executor saturated");
        };

        AIOBootReceiver.dispatchBootReschedule(
            deContext,
            finishCalls::incrementAndGet,
            rejectingExecutor,
            new AIOBootReceiver.BootEnvironment() {
                @Override public long elapsedRealtimeMs() { return 1_000L; }
                @Override public int bootCount(Context context) { return 1; }
                @Override public AIOAlarmStorage openStorage(Context context) { return new AIOAlarmStorage(context); }
                @Override public void rescheduleAll(Context context) { fail("Must not run"); }
            }
        );
        assertEquals("finish() must run if executor.execute throws", 1, finishCalls.get());

        // Null completion (e.g. goAsync() returning null) must not throw
        AIOBootReceiver.dispatchBootReschedule(
            deContext,
            null,
            Runnable::run,
            new AIOBootReceiver.BootEnvironment() {
                @Override public long elapsedRealtimeMs() { return 1_000L; }
                @Override public int bootCount(Context context) { return 1; }
                @Override public AIOAlarmStorage openStorage(Context context) { return new AIOAlarmStorage(context); }
                @Override public void rescheduleAll(Context context) {}
            }
        );
    }

    @Test
    public void bootReceiver_handlesNullApplicationContextDuringDirectBoot() {
        InMemorySharedPreferences dePrefs = new InMemorySharedPreferences();
        FakeStorageContext deContext = new FakeStorageContext(true, null, dePrefs) {
            @Override
            public Context getApplicationContext() {
                return null;
            }
        };

        AtomicInteger rescheduleCalls = new AtomicInteger(0);
        AIOBootReceiver receiver = new AIOBootReceiver() {
            @Override AsyncCompletion beginAsync() { return null; }
            @Override Executor resolveExecutor() { return Runnable::run; }
            @Override BootEnvironment resolveEnvironment() {
                return new BootEnvironment() {
                    @Override public long elapsedRealtimeMs() { return 5_000L; }
                    @Override public int bootCount(Context context) { return 1; }
                    @Override public AIOAlarmStorage openStorage(Context context) { return new AIOAlarmStorage(context); }
                    @Override public void rescheduleAll(Context context) {
                        assertSame(deContext, context);
                        rescheduleCalls.incrementAndGet();
                    }
                };
            }
        };

        receiver.onReceive(deContext, fakeIntent(Intent.ACTION_LOCKED_BOOT_COMPLETED));
        assertEquals(1, rescheduleCalls.get());
    }

    @Test
    public void bootReceiver_throttlesSameBootCooldown_andDetectsRebootsAcrossDirectBoot() {
        InMemorySharedPreferences cePrefs = new InMemorySharedPreferences();
        cePrefs.edit().putString("stored_alarms", "[]").commit();

        InMemorySharedPreferences dePrefs = new InMemorySharedPreferences();
        FakeStorageContext deContext = new FakeStorageContext(true, null, dePrefs);
        FakeStorageContext lockedCeContext = new FakeStorageContext(false, deContext, cePrefs);

        AtomicLong fakeElapsedMs = new AtomicLong(10_000L);
        AtomicInteger fakeBootCount = new AtomicInteger(7);
        AtomicInteger rescheduleCalls = new AtomicInteger(0);

        AIOBootReceiver.BootEnvironment env = new AIOBootReceiver.BootEnvironment() {
            @Override public long elapsedRealtimeMs() { return fakeElapsedMs.get(); }
            @Override public int bootCount(Context context) { return fakeBootCount.get(); }
            @Override public AIOAlarmStorage openStorage(Context context) {
                return new AIOAlarmStorage(context, Build.VERSION_CODES.N, Boolean.FALSE);
            }
            @Override public void rescheduleAll(Context context) { rescheduleCalls.incrementAndGet(); }
        };

        // 1. First LOCKED_BOOT_COMPLETED while locked uses DE storage only and runs rescheduleAll
        AIOBootReceiver.dispatchBootReschedule(lockedCeContext, null, Runnable::run, env);
        assertEquals(1, rescheduleCalls.get());
        assertEquals("Locked boot must not read CE storage", 0, lockedCeContext.getPrefsCalls);
        assertEquals("Locked boot must not migrate from CE", 0, deContext.moveCalls);

        // 2. Subsequent BOOT_COMPLETED within < 60_000ms in same bootCount is throttled
        fakeElapsedMs.set(10_000L + AIOBootReceiver.RESCHEDULE_COOLDOWN_MS - 1L);
        AIOBootReceiver.dispatchBootReschedule(deContext, null, Runnable::run, env);
        assertEquals("Broadcast within cooldown in same boot must be throttled", 1, rescheduleCalls.get());

        // 3. Clearing alarms must NOT wipe boot cooldown state
        new AIOAlarmStorage(deContext).clearAlarms();
        assertTrue(
            new AIOAlarmStorage(deContext).shouldThrottleBootReschedule(
                fakeElapsedMs.get(),
                fakeBootCount.get(),
                AIOBootReceiver.RESCHEDULE_COOLDOWN_MS
            )
        );

        // 4. Broadcast at >= 60_000ms in same bootCount is allowed again
        fakeElapsedMs.set(10_000L + AIOBootReceiver.RESCHEDULE_COOLDOWN_MS);
        AIOBootReceiver.dispatchBootReschedule(deContext, null, Runnable::run, env);
        assertEquals("Broadcast after cooldown elapses must execute", 2, rescheduleCalls.get());

        // 5. Real reboot detected via BOOT_COUNT increment (even if elapsedRealtime happens to be close)
        fakeBootCount.set(8);
        fakeElapsedMs.set(10_000L + AIOBootReceiver.RESCHEDULE_COOLDOWN_MS + 2_000L);
        AIOBootReceiver.dispatchBootReschedule(deContext, null, Runnable::run, env);
        assertEquals("Incremented BOOT_COUNT indicates real reboot and must not be throttled", 3, rescheduleCalls.get());

        // 6. Real reboot fallback when BOOT_COUNT is unavailable (-1) and elapsedRealtime resets (< lastElapsed)
        fakeBootCount.set(-1);
        fakeElapsedMs.set(500_000L);
        AIOBootReceiver.dispatchBootReschedule(deContext, null, Runnable::run, env);
        assertEquals(4, rescheduleCalls.get());

        // Rapid duplicate in same boot with bootCount == -1 is still throttled
        fakeElapsedMs.set(510_000L);
        AIOBootReceiver.dispatchBootReschedule(deContext, null, Runnable::run, env);
        assertEquals(4, rescheduleCalls.get());

        // Elapsed realtime reset below last recorded value (510_000 -> 2_000) means device rebooted
        fakeElapsedMs.set(2_000L);
        AIOBootReceiver.dispatchBootReschedule(deContext, null, Runnable::run, env);
        assertEquals("Monotonic elapsedRealtime reset must be treated as real reboot", 5, rescheduleCalls.get());
    }

    private static class InMemorySharedPreferences implements SharedPreferences {
        private final Map<String, Object> map = new HashMap<>();

        @Override public Map<String, ?> getAll() { return new HashMap<>(map); }
        @Override public String getString(String key, String defValue) {
            Object v = map.get(key);
            return v instanceof String ? (String) v : defValue;
        }
        @Override public Set<String> getStringSet(String key, Set<String> defValues) { return defValues; }
        @Override public int getInt(String key, int defValue) {
            Object v = map.get(key);
            return v instanceof Integer ? (Integer) v : defValue;
        }
        @Override public long getLong(String key, long defValue) {
            Object v = map.get(key);
            return v instanceof Long ? (Long) v : defValue;
        }
        @Override public float getFloat(String key, float defValue) {
            Object v = map.get(key);
            return v instanceof Float ? (Float) v : defValue;
        }
        @Override public boolean getBoolean(String key, boolean defValue) {
            Object v = map.get(key);
            return v instanceof Boolean ? (Boolean) v : defValue;
        }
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
        @Override public Context createDeviceProtectedStorageContext() { return deContext != null ? deContext : (deviceProtected ? this : null); }

        @Override
        public SharedPreferences getSharedPreferences(String name, int mode) {
            getPrefsCalls++;
            return prefs;
        }

        @Override
        public boolean moveSharedPreferencesFrom(Context sourceContext, String name) {
            moveCalls++;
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
