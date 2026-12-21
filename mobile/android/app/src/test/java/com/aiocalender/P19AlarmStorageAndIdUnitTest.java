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

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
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
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNotSame;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

public class P19AlarmStorageAndIdUnitTest {

    private static AIOAlarmStorage.AlarmEntry makeEntry(int id, String title, long triggerTimeMs) {
        AIOAlarmStorage.AlarmEntry entry = new AIOAlarmStorage.AlarmEntry();
        entry.id = id;
        entry.title = title;
        entry.body = "Body for " + id;
        entry.triggerTimeMs = triggerTimeMs;
        entry.vibrate = (id % 2 == 0);
        entry.category = "Lecture";
        return entry;
    }

    @Test
    public void storage_usesCommitNotApply_andPropagatesBooleanResults() {
        InMemorySharedPreferences prefs = new InMemorySharedPreferences();
        FakeStorageContext deContext = new FakeStorageContext(true, null, prefs);
        AIOAlarmStorage storage = new AIOAlarmStorage(deContext, Build.VERSION_CODES.N, Boolean.TRUE);

        long future = 1_900_000_000_000L;
        assertTrue(storage.saveAlarms(Arrays.asList(
            makeEntry(101, "Class \"A\"\nLine2\\Tab\tEmoji🔔", future),
            makeEntry(102, "Class B", future + 1000L)
        )));
        assertEquals(1, prefs.commitCalls.get());
        assertEquals(0, prefs.applyCalls.get());

        List<AIOAlarmStorage.AlarmEntry> loaded = storage.getAlarms();
        assertEquals(2, loaded.size());
        assertEquals(101, loaded.get(0).id);
        assertEquals("Class \"A\"\nLine2\\Tab\tEmoji🔔", loaded.get(0).title);
        assertEquals(102, loaded.get(1).id);

        assertTrue(storage.removeAlarm(101));
        assertEquals(2, prefs.commitCalls.get());
        assertEquals(0, prefs.applyCalls.get());
        assertEquals(1, storage.getAlarms().size());
        assertEquals(102, storage.getAlarms().get(0).id);

        assertTrue(storage.clearAlarms());
        assertEquals(3, prefs.commitCalls.get());
        assertEquals(0, prefs.applyCalls.get());
        assertTrue(storage.getAlarms().isEmpty());

        // Simulated commit() failure must propagate false
        prefs.commitReturnValue.set(false);
        assertFalse(storage.saveAlarms(Collections.singletonList(makeEntry(201, "FailSave", future))));
        assertFalse(storage.clearAlarms());

        // Add item with commit succeeding, then fail commit on removeAlarm
        prefs.commitReturnValue.set(true);
        assertTrue(storage.saveAlarms(Collections.singletonList(makeEntry(202, "FailRemove", future))));
        prefs.commitReturnValue.set(false);
        assertFalse(storage.removeAlarm(202));

        // Null context must return false for mutating methods
        AIOAlarmStorage nullStorage = new AIOAlarmStorage(null);
        assertFalse(nullStorage.saveAlarms(Collections.emptyList()));
        assertFalse(nullStorage.removeAlarm(202));
        assertFalse(nullStorage.clearAlarms());
    }

    @Test
    public void storage_removeAlarmSkipsCommitWhenIdAbsent() {
        InMemorySharedPreferences prefs = new InMemorySharedPreferences();
        FakeStorageContext deContext = new FakeStorageContext(true, null, prefs);
        AIOAlarmStorage storage = new AIOAlarmStorage(deContext, Build.VERSION_CODES.N, Boolean.TRUE);

        assertTrue(storage.saveAlarms(Collections.singletonList(makeEntry(5001, "Existing", 1_900_000_000_000L))));
        int commitsBefore = prefs.commitCalls.get();
        int editsBefore = prefs.editCalls.get();

        // Removing an absent ID or TEST_ALARM_ID must return true without calling edit()/commit()
        assertTrue(storage.removeAlarm(999999));
        assertTrue(storage.removeAlarm(AIOAlarmScheduler.TEST_ALARM_ID));
        assertEquals(commitsBefore, prefs.commitCalls.get());
        assertEquals(editsBefore, prefs.editCalls.get());
        assertEquals(1, storage.getAlarms().size());
    }

    @Test
    public void storage_deduplicatesByIdAndFiltersTestAlarmId() {
        InMemorySharedPreferences prefs = new InMemorySharedPreferences();
        FakeStorageContext deContext = new FakeStorageContext(true, null, prefs);
        AIOAlarmStorage storage = new AIOAlarmStorage(deContext, Build.VERSION_CODES.N, Boolean.TRUE);

        long future = 1_900_000_000_000L;
        assertTrue(storage.saveAlarms(Arrays.asList(
            null,
            makeEntry(AIOAlarmScheduler.TEST_ALARM_ID, "Test Alarm", future),
            makeEntry(77, "First 77", future + 1000L),
            makeEntry(77, "Duplicate 77", future + 2000L),
            makeEntry(88, "Entry 88", future + 3000L)
        )));

        List<AIOAlarmStorage.AlarmEntry> loaded = storage.getAlarms();
        assertEquals(2, loaded.size());
        assertEquals(77, loaded.get(0).id);
        assertEquals("First 77", loaded.get(0).title);
        assertEquals(88, loaded.get(1).id);

        // Even if legacy/external prefs JSON contains TEST_ALARM_ID or duplicate IDs, getAlarms() filters & dedups
        prefs.edit().putString(
            "stored_alarms",
            "[{\"id\":-99999,\"title\":\"Test\",\"triggerTimeMs\":1900000000000},"
                + "{\"id\":12,\"title\":\"First 12\",\"triggerTimeMs\":1900000001000},"
                + "{\"id\":12,\"title\":\"Second 12\",\"triggerTimeMs\":1900000002000}]"
        ).commit();
        List<AIOAlarmStorage.AlarmEntry> sanitized = storage.getAlarms();
        assertEquals(1, sanitized.size());
        assertEquals(12, sanitized.get(0).id);
        assertEquals("First 12", sanitized.get(0).title);
    }

    @Test
    public void storage_concurrentMultiInstanceMigrationAndMutationsDoNotRace() throws Exception {
        InMemorySharedPreferences cePrefs = new InMemorySharedPreferences();
        cePrefs.edit().putString(
            "stored_alarms",
            "[{\"id\":1,\"title\":\"CE Migrated\",\"body\":\"Legacy\",\"triggerTimeMs\":1900000000000,\"vibrate\":true,\"category\":\"Lecture\"}]"
        ).commit();

        InMemorySharedPreferences dePrefs = new InMemorySharedPreferences();
        FakeStorageContext deContext = new FakeStorageContext(true, null, dePrefs);
        FakeStorageContext ceContext = new FakeStorageContext(false, deContext, cePrefs);

        int threads = 16;
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        CountDownLatch startGate = new CountDownLatch(1);
        CountDownLatch doneLatch = new CountDownLatch(threads);
        List<Throwable> errors = Collections.synchronizedList(new ArrayList<>());

        try {
            // Half the threads repeatedly construct new AIOAlarmStorage(ceContext) (migration path),
            // while the other half construct new AIOAlarmStorage(deContext) and mutate/read concurrently.
            for (int t = 0; t < threads; t++) {
                final int threadIdx = t;
                pool.execute(() -> {
                    try {
                        startGate.await(5, TimeUnit.SECONDS);
                        for (int iter = 0; iter < 40; iter++) {
                            if (threadIdx % 2 == 0) {
                                AIOAlarmStorage ceOpened = new AIOAlarmStorage(ceContext, Build.VERSION_CODES.N, Boolean.TRUE);
                                List<AIOAlarmStorage.AlarmEntry> items = ceOpened.getAlarms();
                                assertNotNull(items);
                            } else {
                                AIOAlarmStorage deOpened = new AIOAlarmStorage(deContext, Build.VERSION_CODES.N, Boolean.TRUE);
                                int id = 1000 + (threadIdx * 100) + iter;
                                deOpened.saveAlarms(Arrays.asList(
                                    makeEntry(1, "Keep 1", 1_900_000_000_000L),
                                    makeEntry(id, "Worker " + id, 1_900_000_010_000L)
                                ));
                                deOpened.removeAlarm(id);
                            }
                        }
                    } catch (Throwable err) {
                        errors.add(err);
                    } finally {
                        doneLatch.countDown();
                    }
                });
            }

            startGate.countDown();
            assertTrue("Concurrent stress test timed out", doneLatch.await(15, TimeUnit.SECONDS));
            assertTrue("Unexpected concurrency errors: " + errors, errors.isEmpty());
            assertTrue(
                "Unlocked migration should run at most once because LOCK guards check-and-move",
                deContext.moveCalls.get() <= 1
            );

            List<AIOAlarmStorage.AlarmEntry> finalEntries = new AIOAlarmStorage(deContext, Build.VERSION_CODES.N, Boolean.TRUE).getAlarms();
            assertFalse("Entry 1 must remain intact after concurrent migration & writes", finalEntries.isEmpty());
            assertEquals(1, finalEntries.get(0).id);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    public void scheduler_toSafePositiveId_isDeterministicAndSafeForAllHashes() {
        assertEquals(-99999, AIOAlarmScheduler.TEST_ALARM_ID);
        assertEquals(99999, AIOAlarmScheduler.LEGACY_TEST_ALARM_ID);

        int id1 = AIOAlarmScheduler.toSafePositiveId("Lecture|CS101|1900000000000");
        int id2 = AIOAlarmScheduler.toSafePositiveId("Lecture|CS101|1900000000000");
        assertEquals(id1, id2);

        List<String> seeds = new ArrayList<>();
        seeds.add(null);
        seeds.add("");
        seeds.add("99999");
        seeds.add("-99999");
        seeds.add("test");
        for (int i = 0; i < 1000; i++) {
            seeds.add("seed-" + i + "-🔔");
        }
        // Seed whose 32-bit FNV-1a hash could hit negative values including extreme ranges
        for (String seed : seeds) {
            int val = AIOAlarmScheduler.toSafePositiveId(seed);
            assertTrue("Out of range: " + val, val >= AIOAlarmScheduler.FALLBACK_ID_MIN && val <= AIOAlarmScheduler.FALLBACK_ID_MAX);
            assertNotEquals(AIOAlarmScheduler.TEST_ALARM_ID, val);
            assertNotEquals(AIOAlarmScheduler.LEGACY_TEST_ALARM_ID, val);
        }
    }

    @Test
    public void plugin_tryParseValidRegularId_andDeterministicFallbackProbing() {
        assertEquals(Integer.valueOf(1), AIOAlarmPlugin.tryParseValidRegularId(1));
        assertEquals(Integer.valueOf(42), AIOAlarmPlugin.tryParseValidRegularId(42));
        assertEquals(Integer.valueOf(42), AIOAlarmPlugin.tryParseValidRegularId(42L));
        assertEquals(Integer.valueOf(42), AIOAlarmPlugin.tryParseValidRegularId(42.0d));
        assertEquals(Integer.valueOf(42), AIOAlarmPlugin.tryParseValidRegularId("42"));
        assertEquals(Integer.valueOf(42), AIOAlarmPlugin.tryParseValidRegularId(" 42 "));
        assertEquals(Integer.valueOf(Integer.MAX_VALUE), AIOAlarmPlugin.tryParseValidRegularId(Integer.MAX_VALUE));
        assertEquals(Integer.valueOf(99999), AIOAlarmPlugin.tryParseValidRegularId(99999));

        assertNull(AIOAlarmPlugin.tryParseValidRegularId(null));
        assertNull(AIOAlarmPlugin.tryParseValidRegularId(Boolean.TRUE));
        assertNull(AIOAlarmPlugin.tryParseValidRegularId(Boolean.FALSE));
        assertNull(AIOAlarmPlugin.tryParseValidRegularId(0));
        assertNull(AIOAlarmPlugin.tryParseValidRegularId(-1));
        assertNull(AIOAlarmPlugin.tryParseValidRegularId(AIOAlarmScheduler.TEST_ALARM_ID));
        assertNull(AIOAlarmPlugin.tryParseValidRegularId(Integer.MIN_VALUE));
        assertNull(AIOAlarmPlugin.tryParseValidRegularId((long) Integer.MAX_VALUE + 1L));
        assertNull(AIOAlarmPlugin.tryParseValidRegularId(42.5d));
        assertNull(AIOAlarmPlugin.tryParseValidRegularId(Double.NaN));
        assertNull(AIOAlarmPlugin.tryParseValidRegularId(Double.POSITIVE_INFINITY));
        assertNull(AIOAlarmPlugin.tryParseValidRegularId(""));
        assertNull(AIOAlarmPlugin.tryParseValidRegularId("   "));
        assertNull(AIOAlarmPlugin.tryParseValidRegularId("0"));
        assertNull(AIOAlarmPlugin.tryParseValidRegularId("-99999"));
        assertNull(AIOAlarmPlugin.tryParseValidRegularId("cls-1"));
        assertNull(AIOAlarmPlugin.tryParseValidRegularId("cls-2"));
        assertNull(AIOAlarmPlugin.tryParseValidRegularId("2147483648"));
        assertNull(AIOAlarmPlugin.tryParseValidRegularId("99999999999999999999999"));

        // Non-numeric IDs with identical fields produce distinct deterministic fallback IDs
        String seedCls1 = AIOAlarmPlugin.buildFallbackIdSeed("cls-1", "Lecture", "Math", "Room 1", 1_900_000_000_000L);
        String seedCls2 = AIOAlarmPlugin.buildFallbackIdSeed("cls-2", "Lecture", "Math", "Room 1", 1_900_000_000_000L);
        assertNotEquals(seedCls1, seedCls2);

        int idCls1 = AIOAlarmPlugin.allocateFallbackId(seedCls1, Collections.emptySet(), Collections.emptySet());
        int idCls2 = AIOAlarmPlugin.allocateFallbackId(seedCls2, Collections.emptySet(), Collections.emptySet());
        assertNotEquals(idCls1, idCls2);
        assertEquals(idCls1, AIOAlarmPlugin.allocateFallbackId(seedCls1, Collections.emptySet(), Collections.emptySet()));

        // Probing skips explicitIds, seenIds, LEGACY_TEST_ALARM_ID, and wraps safely at FALLBACK_ID_MAX
        Set<Integer> explicit = new HashSet<>(Arrays.asList(
            AIOAlarmScheduler.FALLBACK_ID_MAX,
            AIOAlarmScheduler.FALLBACK_ID_MIN
        ));
        Set<Integer> seen = new HashSet<>(Collections.singletonList(AIOAlarmScheduler.FALLBACK_ID_MIN + 1));

        int wrapped = AIOAlarmPlugin.allocateFallbackIdFromCandidate(
            AIOAlarmScheduler.FALLBACK_ID_MAX,
            explicit,
            seen
        );
        assertEquals(AIOAlarmScheduler.FALLBACK_ID_MIN + 2, wrapped);

        // Passing a candidate out of range (or at LEGACY_TEST_ALARM_ID) safely resolves to valid fallback range
        int sanitized = AIOAlarmPlugin.allocateFallbackIdFromCandidate(
            AIOAlarmScheduler.LEGACY_TEST_ALARM_ID,
            Collections.emptySet(),
            Collections.emptySet()
        );
        assertTrue(sanitized >= AIOAlarmScheduler.FALLBACK_ID_MIN && sanitized <= AIOAlarmScheduler.FALLBACK_ID_MAX);
        assertNotEquals(AIOAlarmScheduler.LEGACY_TEST_ALARM_ID, sanitized);
        assertNotEquals(AIOAlarmScheduler.TEST_ALARM_ID, sanitized);
    }

    @Test
    public void receiver_neverDeletesRegularOr1000AlarmOnMissingOrTestId_andOffloadsValidRemoval() throws Exception {
        assertFalse(AIOAlarmReceiver.shouldRemoveStoredAlarm(false, 1000));
        assertFalse(AIOAlarmReceiver.shouldRemoveStoredAlarm(false, AIOAlarmScheduler.TEST_ALARM_ID));
        assertFalse(AIOAlarmReceiver.shouldRemoveStoredAlarm(true, AIOAlarmScheduler.TEST_ALARM_ID));
        assertTrue(AIOAlarmReceiver.shouldRemoveStoredAlarm(true, 1000));
        assertTrue(AIOAlarmReceiver.shouldRemoveStoredAlarm(true, 42));

        InMemorySharedPreferences dePrefs = new InMemorySharedPreferences();
        FakeStorageContext deContext = new FakeStorageContext(true, null, dePrefs);
        AIOAlarmStorage storage = new AIOAlarmStorage(deContext, Build.VERSION_CODES.N, Boolean.TRUE);
        storage.saveAlarms(Arrays.asList(
            makeEntry(1000, "Regular 1000", 1_900_000_000_000L),
            makeEntry(42, "Regular 42", 1_900_000_005_000L)
        ));

        ExecutorService worker = Executors.newSingleThreadExecutor(r -> new Thread(r, "TestReceiverWorker"));
        try {
            AtomicInteger finishCalls = new AtomicInteger(0);
            AtomicInteger executorCalls = new AtomicInteger(0);
            AtomicReference<Thread> workerThread = new AtomicReference<>();

            AIOAlarmReceiver receiver = new AIOAlarmReceiver() {
                @Override
                AsyncCompletion beginAsync() {
                    return finishCalls::incrementAndGet;
                }

                @Override
                Executor resolveExecutor() {
                    return command -> {
                        executorCalls.incrementAndGet();
                        worker.execute(() -> {
                            workerThread.set(Thread.currentThread());
                            command.run();
                        });
                    };
                }
            };

            // 1. Missing "id" extra must NOT touch alarm 1000 or 42
            Intent missingIdIntent = fakeAlarmIntent(false, -1);
            receiver.onReceive(deContext, missingIdIntent);
            assertEquals(0, executorCalls.get());
            assertEquals(0, finishCalls.get());
            assertEquals(2, storage.getAlarms().size());

            // 2. Explicit TEST_ALARM_ID (-99999) must NOT touch alarm 1000 or 42
            Intent testIdIntent = fakeAlarmIntent(true, AIOAlarmScheduler.TEST_ALARM_ID);
            receiver.onReceive(deContext, testIdIntent);
            assertEquals(0, executorCalls.get());
            assertEquals(0, finishCalls.get());
            assertEquals(2, storage.getAlarms().size());

            // 3. Explicit regular ID (42) MUST offload removeAlarm(42) to worker & invoke finish()
            CountDownLatch done = new CountDownLatch(1);
            AIOAlarmReceiver asyncReceiver = new AIOAlarmReceiver() {
                @Override
                AsyncCompletion beginAsync() {
                    return () -> {
                        finishCalls.incrementAndGet();
                        done.countDown();
                    };
                }

                @Override
                Executor resolveExecutor() {
                    return command -> {
                        executorCalls.incrementAndGet();
                        worker.execute(() -> {
                            workerThread.set(Thread.currentThread());
                            command.run();
                        });
                    };
                }
            };

            Intent regularIntent = fakeAlarmIntent(true, 42);
            asyncReceiver.onReceive(deContext, regularIntent);
            assertTrue("Async removal did not complete", done.await(5, TimeUnit.SECONDS));
            assertEquals(1, executorCalls.get());
            assertEquals(1, finishCalls.get());
            assertNotNull(workerThread.get());
            assertNotSame(Thread.currentThread(), workerThread.get());

            List<AIOAlarmStorage.AlarmEntry> remaining = storage.getAlarms();
            assertEquals(1, remaining.size());
            assertEquals(1000, remaining.get(0).id);

            // 4. Executor rejection must still finish AsyncCompletion cleanly
            AtomicInteger rejectedFinish = new AtomicInteger(0);
            Executor rejectingExecutor = cmd -> {
                throw new RejectedExecutionException("saturated");
            };
            AIOAlarmReceiver.dispatchStorageRemoval(deContext, 1000, rejectedFinish::incrementAndGet, rejectingExecutor);
            assertEquals(1, rejectedFinish.get());
            assertEquals(1, storage.getAlarms().size());
        } finally {
            worker.shutdownNow();
        }
    }

    private static Intent fakeAlarmIntent(final boolean hasId, final int idValue) {
        return new Intent() {
            @Override
            public boolean hasExtra(String name) {
                return "id".equals(name) && hasId;
            }

            @Override
            public int getIntExtra(String name, int defaultValue) {
                if ("id".equals(name) && hasId) {
                    return idValue;
                }
                return defaultValue;
            }

            @Override
            public String getStringExtra(String name) {
                return "Test Title";
            }

            @Override
            public boolean getBooleanExtra(String name, boolean defaultValue) {
                return defaultValue;
            }
        };
    }

    private static class InMemorySharedPreferences implements SharedPreferences {
        private final Map<String, Object> map = new HashMap<>();
        final AtomicInteger editCalls = new AtomicInteger(0);
        final AtomicInteger commitCalls = new AtomicInteger(0);
        final AtomicInteger applyCalls = new AtomicInteger(0);
        final AtomicBoolean commitReturnValue = new AtomicBoolean(true);

        @Override
        public synchronized Map<String, ?> getAll() {
            return new HashMap<>(map);
        }

        @Override
        public synchronized String getString(String key, String defValue) {
            Object v = map.get(key);
            return v instanceof String ? (String) v : defValue;
        }

        @Override
        public Set<String> getStringSet(String key, Set<String> defValues) {
            return defValues;
        }

        @Override
        public synchronized int getInt(String key, int defValue) {
            Object v = map.get(key);
            return v instanceof Integer ? (Integer) v : defValue;
        }

        @Override
        public synchronized long getLong(String key, long defValue) {
            Object v = map.get(key);
            return v instanceof Long ? (Long) v : defValue;
        }

        @Override
        public synchronized float getFloat(String key, float defValue) {
            Object v = map.get(key);
            return v instanceof Float ? (Float) v : defValue;
        }

        @Override
        public synchronized boolean getBoolean(String key, boolean defValue) {
            Object v = map.get(key);
            return v instanceof Boolean ? (Boolean) v : defValue;
        }

        @Override
        public synchronized boolean contains(String key) {
            return map.containsKey(key);
        }

        @Override
        public void registerOnSharedPreferenceChangeListener(OnSharedPreferenceChangeListener listener) {}

        @Override
        public void unregisterOnSharedPreferenceChangeListener(OnSharedPreferenceChangeListener listener) {}

        @Override
        public Editor edit() {
            editCalls.incrementAndGet();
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
                    commitCalls.incrementAndGet();
                    if (!commitReturnValue.get()) {
                        return false;
                    }
                    synchronized (InMemorySharedPreferences.this) {
                        if (clearAll) map.clear();
                        for (String k : removals) map.remove(k);
                        map.putAll(pending);
                    }
                    return true;
                }

                @Override
                public void apply() {
                    applyCalls.incrementAndGet();
                    commit();
                }
            };
        }
    }

    private static class FakeStorageContext extends Context {
        private final boolean deviceProtected;
        private final Context deContext;
        private final SharedPreferences prefs;
        final AtomicInteger getPrefsCalls = new AtomicInteger(0);
        final AtomicInteger moveCalls = new AtomicInteger(0);

        FakeStorageContext(boolean deviceProtected, Context deContext, SharedPreferences prefs) {
            this.deviceProtected = deviceProtected;
            this.deContext = deContext;
            this.prefs = prefs;
        }

        @Override public boolean isDeviceProtectedStorage() { return deviceProtected; }
        @Override public Context createDeviceProtectedStorageContext() { return deContext != null ? deContext : (deviceProtected ? this : null); }

        @Override
        public SharedPreferences getSharedPreferences(String name, int mode) {
            getPrefsCalls.incrementAndGet();
            return prefs;
        }

        @Override
        public boolean moveSharedPreferencesFrom(Context sourceContext, String name) {
            moveCalls.incrementAndGet();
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
