package com.aiocalender;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.UserManager;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

public class AIOAlarmStorage {
    private static final String PREF_NAME = "aio_alarm_storage";
    private static final String KEY_ALARMS = "stored_alarms";
    private static final String KEY_LAST_BOOT_RESCHEDULE_ELAPSED_MS = "last_boot_reschedule_elapsed_ms";
    private static final String KEY_LAST_BOOT_RESCHEDULE_COUNT = "last_boot_reschedule_count";
    private static final Object LOCK = new Object();
    private final SharedPreferences prefs;

    public static class AlarmEntry {
        public int id;
        public String title;
        public String body;
        public long triggerTimeMs;
        public boolean vibrate;
        public String category;

        public JSONObject toJson() {
            try {
                JSONObject obj = new JSONObject();
                obj.put("id", id);
                obj.put("title", title);
                obj.put("body", body);
                obj.put("triggerTimeMs", triggerTimeMs);
                obj.put("vibrate", vibrate);
                obj.put("category", category != null ? category : "Alert");
                return obj;
            } catch (Exception e) {
                return null;
            }
        }

        public static AlarmEntry fromJson(JSONObject obj) {
            if (obj == null) return null;
            AlarmEntry entry = new AlarmEntry();
            entry.id = obj.optInt("id", 0);
            entry.title = obj.optString("title", "AIO Calender Reminder");
            entry.body = obj.optString("body", "");
            entry.triggerTimeMs = obj.optLong("triggerTimeMs", 0);
            entry.vibrate = obj.optBoolean("vibrate", true);
            entry.category = obj.optString("category", "Alert");
            return entry;
        }
    }

    public AIOAlarmStorage(Context context) {
        this(context, Build.VERSION.SDK_INT, null);
    }

    AIOAlarmStorage(Context context, int sdkInt, Boolean userUnlockedOverride) {
        if (context == null) {
            this.prefs = null;
            return;
        }
        SharedPreferences resolvedPrefs = null;
        if (sdkInt >= Build.VERSION_CODES.N) {
            Context deContext = null;
            try {
                deContext = context.createDeviceProtectedStorageContext();
            } catch (Throwable ignored) {
            }

            synchronized (LOCK) {
                if (deContext != null) {
                    try {
                        SharedPreferences dePrefs = deContext.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE);
                        if (!context.isDeviceProtectedStorage()) {
                            boolean unlocked = isUserUnlocked(context, sdkInt, userUnlockedOverride);
                            if (unlocked && (dePrefs == null || !dePrefs.contains(KEY_ALARMS))) {
                                try {
                                    deContext.moveSharedPreferencesFrom(context, PREF_NAME);
                                    dePrefs = deContext.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE);
                                } catch (Throwable ignored) {
                                }
                            }
                        }
                        resolvedPrefs = dePrefs;
                    } catch (Throwable ignored) {
                    }
                } else if (context.isDeviceProtectedStorage()) {
                    try {
                        resolvedPrefs = context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE);
                    } catch (Throwable ignored) {
                    }
                }
                // Never fall back to CE context.getSharedPreferences() when deContext == null on API 24+
            }
        } else {
            synchronized (LOCK) {
                try {
                    resolvedPrefs = context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE);
                } catch (Throwable ignored) {
                }
            }
        }
        this.prefs = resolvedPrefs;
    }

    private static boolean isUserUnlocked(Context context, int sdkInt, Boolean userUnlockedOverride) {
        if (userUnlockedOverride != null) {
            return userUnlockedOverride;
        }
        if (sdkInt >= Build.VERSION_CODES.N) {
            try {
                UserManager um = context.getSystemService(UserManager.class);
                return um != null && um.isUserUnlocked();
            } catch (Throwable ignored) {
                return false;
            }
        }
        return true;
    }

    // Synchronous commit is required on Device Encrypted storage for durability across boot/process exit.
    @SuppressLint("ApplySharedPref")
    public boolean saveAlarms(List<AlarmEntry> list) {
        synchronized (LOCK) {
            if (prefs == null) return false;
            List<AlarmEntry> deduped = new ArrayList<>();
            Set<Integer> seenIds = new HashSet<>();
            if (list != null) {
                for (AlarmEntry item : list) {
                    if (item == null || item.id == AIOAlarmScheduler.TEST_ALARM_ID) {
                        continue;
                    }
                    if (seenIds.add(item.id)) {
                        deduped.add(item);
                    }
                }
            }
            return prefs.edit().putString(KEY_ALARMS, serializeEntries(deduped)).commit();
        }
    }

    public List<AlarmEntry> getAlarms() {
        synchronized (LOCK) {
            List<AlarmEntry> list = new ArrayList<>();
            if (prefs == null) return list;
            String raw = prefs.getString(KEY_ALARMS, null);
            if (raw == null || raw.trim().isEmpty()) {
                return list;
            }
            try {
                List<AlarmEntry> parsed = parseEntries(raw);
                Set<Integer> seenIds = new HashSet<>();
                for (AlarmEntry entry : parsed) {
                    if (entry != null && entry.id != AIOAlarmScheduler.TEST_ALARM_ID && seenIds.add(entry.id)) {
                        list.add(entry);
                    }
                }
            } catch (Exception ignored) {
            }
            return list;
        }
    }

    public boolean removeAlarm(int id) {
        synchronized (LOCK) {
            if (prefs == null) return false;
            List<AlarmEntry> current = getAlarms();
            List<AlarmEntry> filtered = new ArrayList<>(current.size());
            boolean removed = false;
            for (AlarmEntry e : current) {
                if (e == null) continue;
                if (e.id == id) {
                    removed = true;
                } else {
                    filtered.add(e);
                }
            }
            if (!removed) {
                return true;
            }
            return saveAlarms(filtered);
        }
    }

    // Synchronous commit is required on Device Encrypted storage for durability across boot/process exit.
    @SuppressLint("ApplySharedPref")
    public boolean clearAlarms() {
        synchronized (LOCK) {
            if (prefs == null) return false;
            return prefs.edit().remove(KEY_ALARMS).commit();
        }
    }

    private static String serializeEntries(List<AlarmEntry> entries) {
        StringBuilder sb = new StringBuilder();
        sb.append('[');
        for (int i = 0; i < entries.size(); i++) {
            if (i > 0) sb.append(',');
            AlarmEntry item = entries.get(i);
            sb.append("{\"id\":").append(item.id);
            if (item.title != null) {
                sb.append(",\"title\":");
                appendJsonString(sb, item.title);
            }
            if (item.body != null) {
                sb.append(",\"body\":");
                appendJsonString(sb, item.body);
            }
            sb.append(",\"triggerTimeMs\":").append(item.triggerTimeMs);
            sb.append(",\"vibrate\":").append(item.vibrate);
            sb.append(",\"category\":");
            appendJsonString(sb, item.category != null ? item.category : "Alert");
            sb.append('}');
        }
        sb.append(']');
        return sb.toString();
    }

    private static void appendJsonString(StringBuilder sb, String value) {
        sb.append('"');
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '"':
                    sb.append("\\\"");
                    break;
                case '\\':
                    sb.append("\\\\");
                    break;
                case '\b':
                    sb.append("\\b");
                    break;
                case '\f':
                    sb.append("\\f");
                    break;
                case '\n':
                    sb.append("\\n");
                    break;
                case '\r':
                    sb.append("\\r");
                    break;
                case '\t':
                    sb.append("\\t");
                    break;
                default:
                    if (c < 0x20) {
                        sb.append(String.format(Locale.ROOT, "\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
                    break;
            }
        }
        sb.append('"');
    }

    private static List<AlarmEntry> parseEntries(String raw) {
        return new JsonArrayReader(raw).readEntries();
    }

    private static final class JsonArrayReader {
        private final String s;
        private final int len;
        private int pos;

        JsonArrayReader(String s) {
            this.s = s;
            this.len = s.length();
        }

        List<AlarmEntry> readEntries() {
            List<AlarmEntry> out = new ArrayList<>();
            skipWhitespace();
            if (pos >= len || s.charAt(pos) != '[') {
                throw new IllegalArgumentException("Expected JSON array");
            }
            pos++;
            skipWhitespace();
            if (pos < len && s.charAt(pos) == ']') {
                pos++;
                return out;
            }
            while (pos < len) {
                skipWhitespace();
                if (pos < len && s.charAt(pos) == '{') {
                    out.add(readObject());
                } else {
                    skipValue();
                }
                skipWhitespace();
                if (pos < len && s.charAt(pos) == ',') {
                    pos++;
                } else if (pos < len && s.charAt(pos) == ']') {
                    pos++;
                    return out;
                } else {
                    throw new IllegalArgumentException("Malformed JSON array at " + pos);
                }
            }
            throw new IllegalArgumentException("Unterminated JSON array");
        }

        private AlarmEntry readObject() {
            AlarmEntry entry = new AlarmEntry();
            entry.id = 0;
            entry.title = "AIO Calender Reminder";
            entry.body = "";
            entry.triggerTimeMs = 0L;
            entry.vibrate = true;
            entry.category = "Alert";

            pos++; // '{'
            skipWhitespace();
            if (pos < len && s.charAt(pos) == '}') {
                pos++;
                return entry;
            }
            while (pos < len) {
                skipWhitespace();
                String key = readString();
                skipWhitespace();
                if (pos >= len || s.charAt(pos) != ':') {
                    throw new IllegalArgumentException("Expected ':' at " + pos);
                }
                pos++;
                skipWhitespace();
                Object val = readValue();
                if ("id".equals(key)) {
                    if (val instanceof Number) {
                        entry.id = ((Number) val).intValue();
                    } else if (val instanceof String) {
                        try {
                            entry.id = Integer.parseInt((String) val);
                        } catch (NumberFormatException ignored) {
                        }
                    }
                } else if ("title".equals(key)) {
                    if (val != null) {
                        entry.title = String.valueOf(val);
                    }
                } else if ("body".equals(key)) {
                    if (val != null) {
                        entry.body = String.valueOf(val);
                    }
                } else if ("triggerTimeMs".equals(key)) {
                    if (val instanceof Number) {
                        entry.triggerTimeMs = ((Number) val).longValue();
                    } else if (val instanceof String) {
                        try {
                            entry.triggerTimeMs = Long.parseLong((String) val);
                        } catch (NumberFormatException ignored) {
                        }
                    }
                } else if ("vibrate".equals(key)) {
                    if (val instanceof Boolean) {
                        entry.vibrate = (Boolean) val;
                    } else if (val instanceof String) {
                        entry.vibrate = Boolean.parseBoolean((String) val);
                    }
                } else if ("category".equals(key)) {
                    if (val != null) {
                        entry.category = String.valueOf(val);
                    }
                }
                skipWhitespace();
                if (pos < len && s.charAt(pos) == ',') {
                    pos++;
                } else if (pos < len && s.charAt(pos) == '}') {
                    pos++;
                    return entry;
                } else {
                    throw new IllegalArgumentException("Malformed JSON object at " + pos);
                }
            }
            throw new IllegalArgumentException("Unterminated JSON object");
        }

        private Object readValue() {
            skipWhitespace();
            if (pos >= len) {
                throw new IllegalArgumentException("Unexpected end of JSON");
            }
            char c = s.charAt(pos);
            if (c == '"') {
                return readString();
            }
            if (c == 't' && s.startsWith("true", pos)) {
                pos += 4;
                return Boolean.TRUE;
            }
            if (c == 'f' && s.startsWith("false", pos)) {
                pos += 5;
                return Boolean.FALSE;
            }
            if (c == 'n' && s.startsWith("null", pos)) {
                pos += 4;
                return null;
            }
            if (c == '{' || c == '[') {
                skipValue();
                return null;
            }
            return readNumber();
        }

        private void skipValue() {
            skipWhitespace();
            if (pos >= len) {
                throw new IllegalArgumentException("Unexpected end of JSON");
            }
            char c = s.charAt(pos);
            if (c == '"') {
                readString();
            } else if (c == '{') {
                pos++;
                skipWhitespace();
                if (pos < len && s.charAt(pos) == '}') {
                    pos++;
                    return;
                }
                while (pos < len) {
                    skipWhitespace();
                    readString();
                    skipWhitespace();
                    if (pos >= len || s.charAt(pos) != ':') throw new IllegalArgumentException("Expected ':'");
                    pos++;
                    skipValue();
                    skipWhitespace();
                    if (pos < len && s.charAt(pos) == ',') {
                        pos++;
                    } else if (pos < len && s.charAt(pos) == '}') {
                        pos++;
                        return;
                    } else {
                        throw new IllegalArgumentException("Malformed nested object");
                    }
                }
                throw new IllegalArgumentException("Unterminated nested object");
            } else if (c == '[') {
                pos++;
                skipWhitespace();
                if (pos < len && s.charAt(pos) == ']') {
                    pos++;
                    return;
                }
                while (pos < len) {
                    skipValue();
                    skipWhitespace();
                    if (pos < len && s.charAt(pos) == ',') {
                        pos++;
                    } else if (pos < len && s.charAt(pos) == ']') {
                        pos++;
                        return;
                    } else {
                        throw new IllegalArgumentException("Malformed nested array");
                    }
                }
                throw new IllegalArgumentException("Unterminated nested array");
            } else if (c == 't' && s.startsWith("true", pos)) {
                pos += 4;
            } else if (c == 'f' && s.startsWith("false", pos)) {
                pos += 5;
            } else if (c == 'n' && s.startsWith("null", pos)) {
                pos += 4;
            } else {
                readNumber();
            }
        }

        private String readString() {
            if (pos >= len || s.charAt(pos) != '"') {
                throw new IllegalArgumentException("Expected '\"' at " + pos);
            }
            pos++;
            StringBuilder sb = new StringBuilder();
            while (pos < len) {
                char c = s.charAt(pos++);
                if (c == '"') {
                    return sb.toString();
                }
                if (c == '\\') {
                    if (pos >= len) {
                        throw new IllegalArgumentException("Unterminated escape");
                    }
                    char esc = s.charAt(pos++);
                    switch (esc) {
                        case '"': sb.append('"'); break;
                        case '\\': sb.append('\\'); break;
                        case '/': sb.append('/'); break;
                        case 'b': sb.append('\b'); break;
                        case 'f': sb.append('\f'); break;
                        case 'n': sb.append('\n'); break;
                        case 'r': sb.append('\r'); break;
                        case 't': sb.append('\t'); break;
                        case 'u':
                            if (pos + 4 > len) {
                                throw new IllegalArgumentException("Invalid unicode escape");
                            }
                            sb.append((char) Integer.parseInt(s.substring(pos, pos + 4), 16));
                            pos += 4;
                            break;
                        default:
                            throw new IllegalArgumentException("Invalid escape: \\" + esc);
                    }
                } else {
                    sb.append(c);
                }
            }
            throw new IllegalArgumentException("Unterminated JSON string");
        }

        private Number readNumber() {
            int start = pos;
            while (pos < len) {
                char c = s.charAt(pos);
                if ((c >= '0' && c <= '9') || c == '-' || c == '+' || c == '.' || c == 'e' || c == 'E') {
                    pos++;
                } else {
                    break;
                }
            }
            if (pos == start) {
                throw new IllegalArgumentException("Expected number at " + pos);
            }
            String token = s.substring(start, pos);
            if (token.indexOf('.') >= 0 || token.indexOf('e') >= 0 || token.indexOf('E') >= 0) {
                return Double.valueOf(token);
            }
            return Long.valueOf(token);
        }

        private void skipWhitespace() {
            while (pos < len) {
                char c = s.charAt(pos);
                if (c == ' ' || c == '\t' || c == '\n' || c == '\r') {
                    pos++;
                } else {
                    break;
                }
            }
        }
    }

    public boolean shouldThrottleBootReschedule(long nowElapsedMs, int currentBootCount, long cooldownMs) {
        synchronized (LOCK) {
            if (prefs == null || cooldownMs <= 0L) {
                return false;
            }
            long lastElapsed = prefs.getLong(KEY_LAST_BOOT_RESCHEDULE_ELAPSED_MS, -1L);
            if (lastElapsed < 0L) {
                return false;
            }
            int lastBootCount = prefs.getInt(KEY_LAST_BOOT_RESCHEDULE_COUNT, -1);
            if (currentBootCount >= 0 && lastBootCount >= 0 && currentBootCount != lastBootCount) {
                return false;
            }
            if (nowElapsedMs < lastElapsed) {
                return false;
            }
            return (nowElapsedMs - lastElapsed) < cooldownMs;
        }
    }

    // Synchronous commit is required on background worker before BroadcastReceiver PendingResult.finish().
    @SuppressLint("ApplySharedPref")
    public void recordBootReschedule(long elapsedMs, int bootCount) {
        synchronized (LOCK) {
            if (prefs == null) return;
            prefs.edit()
                .putLong(KEY_LAST_BOOT_RESCHEDULE_ELAPSED_MS, elapsedMs)
                .putInt(KEY_LAST_BOOT_RESCHEDULE_COUNT, bootCount)
                .commit();
        }
    }

    @SuppressLint("ApplySharedPref")
    void clearBootRescheduleState() {
        synchronized (LOCK) {
            if (prefs == null) return;
            prefs.edit()
                .remove(KEY_LAST_BOOT_RESCHEDULE_ELAPSED_MS)
                .remove(KEY_LAST_BOOT_RESCHEDULE_COUNT)
                .commit();
        }
    }
}
