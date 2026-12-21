export const DEFAULT_NOTIF_SETTINGS = {
  classNotifs: true,
  classLeadTime: '10',
  taskNotifs: true,
  taskLeadTime: '60',
  taskRepeatFrequency: 'daily',
  vibrateEnabled: true,
};

export const DEFAULT_DESKTOP_SETTINGS = {
  minimizeToTray: true,
};

export const ALL_DAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];

export const LECTURE_DAYS = ALL_DAYS.slice(0, 6);

export const VALID_TASK_TYPES = [
  'Assignment',
  'Quiz',
  'Exam',
  'Project',
  'Event',
  'Workshop',
  'Other',
];

export const LIMITS = {
  MAX_SEMESTERS: 30,
  MAX_CLASSES_PER_SEMESTER: 250,
  MAX_TASKS: 500,
};

const VALID_CLASS_LEAD_TIMES = new Set(['5', '10', '15', '20', '30', '45', '60']);
const VALID_TASK_LEAD_TIMES = new Set(['15', '60', '1440', '10080']);
const VALID_REPEAT_FREQS = new Set(['once', 'daily', 'hourly']);
const DAY_LOOKUP = new Map(ALL_DAYS.map((d) => [d.toLowerCase(), d]));
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isForbiddenKey(key) {
  return typeof key === 'string' && FORBIDDEN_KEYS.has(key.trim());
}

let fallbackIdCounter = 0;

export function generateId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  fallbackIdCounter = (fallbackIdCounter + 1) >>> 0;
  return `${Date.now().toString(36)}-${fallbackIdCounter.toString(36)}-${Math.random().toString(36).slice(2, 11)}`;
}

export function safeLocalStorageGet(key, fallback = null) {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const val = localStorage.getItem(key);
    return val === null ? fallback : val;
  } catch {
    return fallback;
  }
}

export function safeLocalStorageSet(key, value) {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function safeSessionStorageGet(key, fallback = null) {
  try {
    if (typeof sessionStorage === 'undefined') return fallback;
    const val = sessionStorage.getItem(key);
    return val === null ? fallback : val;
  } catch {
    return fallback;
  }
}

export function safeSessionStorageSet(key, value) {
  try {
    if (typeof sessionStorage === 'undefined') return false;
    sessionStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function safeSessionStorageRemove(key) {
  try {
    if (typeof sessionStorage === 'undefined') return false;
    sessionStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function safeString(val, fallback = '', maxLen = 200) {
  if (typeof val === 'string') return val.slice(0, maxLen);
  if (typeof val === 'number' && Number.isFinite(val)) return String(val).slice(0, maxLen);
  if (typeof val === 'boolean') return String(val).slice(0, maxLen);
  return fallback;
}

export function sanitizeTime(val, fallback = '') {
  const str = safeString(val, '', 16).trim();
  const match = /^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(str);
  if (!match) return fallback;
  return `${match[1].padStart(2, '0')}:${match[2]}`;
}

export function sanitizeDate(val, fallback = '') {
  const str = safeString(val, '', 20).trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
  if (!match) return fallback;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const d = new Date(year, month - 1, day, 12, 0, 0, 0);
  if (
    Number.isNaN(d.getTime()) ||
    d.getFullYear() !== year ||
    d.getMonth() + 1 !== month ||
    d.getDate() !== day
  ) {
    return fallback;
  }
  return str;
}

export function sanitizeId(val) {
  if (typeof val === 'string' && val.trim().length > 0) return val.trim().slice(0, 128);
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  return generateId();
}

export function sanitizeClassEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const rawDay = safeString(entry.day, 'Monday', 20).trim().toLowerCase();
  const day = DAY_LOOKUP.get(rawDay) || 'Monday';
  return {
    id: sanitizeId(entry.id),
    day,
    courseCode: safeString(entry.courseCode, '', 50),
    courseName: safeString(entry.courseName, '', 120),
    section: safeString(entry.section, '', 50),
    startTime: sanitizeTime(entry.startTime, ''),
    endTime: sanitizeTime(entry.endTime, ''),
    building: safeString(entry.building, '', 100),
    room: safeString(entry.room, '', 50),
  };
}

export function sanitizeSchedules(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { 'Monsoon 2026': [] };
  }
  const result = {};
  let semCount = 0;
  for (const [rawKey, rawList] of Object.entries(raw)) {
    if (semCount >= LIMITS.MAX_SEMESTERS) break;
    const key = safeString(rawKey, '', 100).trim();
    if (!key || FORBIDDEN_KEYS.has(key) || Object.hasOwn(result, key)) continue;
    const list = Array.isArray(rawList)
      ? rawList.slice(0, LIMITS.MAX_CLASSES_PER_SEMESTER).map(sanitizeClassEntry).filter(Boolean)
      : [];
    result[key] = list;
    semCount += 1;
  }
  return semCount > 0 ? result : { 'Monsoon 2026': [] };
}

export function sanitizeTaskEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const rawTitle = safeString(entry.title, '', 200);
  const rawType = safeString(entry.type, 'Assignment', 30);
  return {
    id: sanitizeId(entry.id),
    title: rawTitle || 'Untitled Task',
    due: sanitizeDate(entry.due, ''),
    time: sanitizeTime(entry.time, ''),
    location: safeString(entry.location, '', 120),
    type: VALID_TASK_TYPES.includes(rawType) ? rawType : 'Assignment',
    completed: Boolean(entry.completed),
  };
}

export function sanitizeTasks(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, LIMITS.MAX_TASKS).map(sanitizeTaskEntry).filter(Boolean);
}

export function sanitizeNotifSettings(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_NOTIF_SETTINGS };
  }
  const classLead = safeString(raw.classLeadTime, DEFAULT_NOTIF_SETTINGS.classLeadTime, 10).trim();
  const taskLead = safeString(raw.taskLeadTime, DEFAULT_NOTIF_SETTINGS.taskLeadTime, 10).trim();
  const repeatFreq = safeString(raw.taskRepeatFrequency, DEFAULT_NOTIF_SETTINGS.taskRepeatFrequency, 20).trim();
  return {
    classNotifs: typeof raw.classNotifs === 'boolean' ? raw.classNotifs : DEFAULT_NOTIF_SETTINGS.classNotifs,
    classLeadTime: VALID_CLASS_LEAD_TIMES.has(classLead) ? classLead : DEFAULT_NOTIF_SETTINGS.classLeadTime,
    taskNotifs: typeof raw.taskNotifs === 'boolean' ? raw.taskNotifs : DEFAULT_NOTIF_SETTINGS.taskNotifs,
    taskLeadTime: VALID_TASK_LEAD_TIMES.has(taskLead) ? taskLead : DEFAULT_NOTIF_SETTINGS.taskLeadTime,
    taskRepeatFrequency: VALID_REPEAT_FREQS.has(repeatFreq) ? repeatFreq : DEFAULT_NOTIF_SETTINGS.taskRepeatFrequency,
    vibrateEnabled: typeof raw.vibrateEnabled === 'boolean' ? raw.vibrateEnabled : DEFAULT_NOTIF_SETTINGS.vibrateEnabled,
  };
}

export function sanitizeDesktopSettings(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_DESKTOP_SETTINGS };
  }
  return {
    minimizeToTray: typeof raw.minimizeToTray === 'boolean' ? raw.minimizeToTray : true,
  };
}

export function parseStoredJson(key, sanitizer, fallback) {
  const raw = safeLocalStorageGet(key, null);
  if (!raw) return typeof fallback === 'function' ? fallback() : fallback;
  try {
    return sanitizer(JSON.parse(raw));
  } catch {
    return typeof fallback === 'function' ? fallback() : fallback;
  }
}

export function clampGridDay(day, gridContentType = 'Lectures') {
  const allowed = gridContentType === 'Lectures' ? LECTURE_DAYS : ALL_DAYS;
  if (typeof day === 'string' && allowed.includes(day)) return day;
  return 'Monday';
}
