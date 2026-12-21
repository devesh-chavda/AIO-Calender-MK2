import { LocalNotifications } from '@capacitor/local-notifications';
import { Capacitor, registerPlugin } from '@capacitor/core';

// Native AIOAlarm Plugin (powered by Android AlarmManager.setAlarmClock)
const AIOAlarm = registerPlugin('AIOAlarm');

// Safety headroom below Android's per-UID 500-alarm limit
export const MAX_NATIVE_ALARMS = 400;

// Dedicated negative test alarm namespace disjoint from regular positive alarm IDs [1000, 1999990999]
export const TEST_ALARM_ID = -99999;

// Web fallback timer IDs when running in browser
let webTimers = [];

/**
 * Converts any string or timestamp ID into a safe positive 32-bit integer (1,000 .. 2,000,000,000).
 */
export function toSafe32BitId(seedString) {
  let hash = 2166136261;
  const str = typeof seedString === 'string'
    ? seedString
    : (typeof seedString === 'number' && Number.isFinite(seedString)) || typeof seedString === 'boolean'
      ? String(seedString)
      : '';
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const positive = Math.abs(hash) % 1999990000;
  return positive + 1000;
}

export function formatLeadLabel(minutes) {
  if (!Number.isFinite(minutes) || minutes < 0) return '10 mins';
  if (minutes >= 10080) return '1 week';
  if (minutes >= 1440) return `${Math.round(minutes / 1440)} day${minutes >= 2880 ? 's' : ''}`;
  if (minutes >= 60) return `${Math.round(minutes / 60)} hour${minutes >= 120 ? 's' : ''}`;
  return `${minutes} mins`;
}

// 1. Setup Notification Channels & Permissions
export async function setupNotifications() {
  if (!Capacitor.isNativePlatform()) {
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'default') {
      try {
        await Notification.requestPermission();
      } catch {
        // Ignore browser permission errors
      }
    }
    return typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted';
  }

  try {
    let perm = await LocalNotifications.checkPermissions();
    if (perm.display !== 'granted') {
      perm = await LocalNotifications.requestPermissions();
    }

    // Channel 1: High Importance + Vibration
    await LocalNotifications.createChannel({
      id: 'aio-vibrate-v2',
      name: 'AIO Alerts (Vibrate)',
      description: 'Exact lecture and deadline reminders with vibration',
      importance: 5,
      visibility: 1,
      vibration: true,
      lights: true,
    });

    // Channel 2: High Importance, Silent
    await LocalNotifications.createChannel({
      id: 'aio-silent-v2',
      name: 'AIO Alerts (Silent)',
      description: 'Exact lecture and deadline reminders without vibration',
      importance: 5,
      visibility: 1,
      vibration: false,
      lights: true,
    });

    return perm.display === 'granted';
  } catch (error) {
    console.warn("Could not register Capacitor channels, falling back to native channel manager:", error);
    return true;
  }
}

// 2. Comprehensive Diagnostics (Battery Optimization, Exact Alarms, Permissions, OEM)
export async function getNotificationStatus() {
  if (!Capacitor.isNativePlatform()) {
    const webPerm = typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported';
    return {
      isNative: false,
      displayPermission: webPerm,
      exactAlarmStatus: 'web-timer',
      isBatteryIgnored: true,
      manufacturer: 'browser',
      model: typeof navigator !== 'undefined' ? navigator.userAgent : '',
    };
  }

  try {
    let nativeDiag = {
      isBatteryOptimizationIgnored: true,
      canScheduleExactAlarms: true,
      areNotificationsEnabled: true,
      manufacturer: '',
      model: '',
    };

    if (AIOAlarm && typeof AIOAlarm.checkDiagnostics === 'function') {
      try {
        nativeDiag = await AIOAlarm.checkDiagnostics();
      } catch (err) {
        console.warn("AIOAlarm.checkDiagnostics error:", err);
      }
    }

    const perm = await LocalNotifications.checkPermissions();

    return {
      isNative: true,
      displayPermission: perm.display || (nativeDiag.areNotificationsEnabled ? 'granted' : 'denied'),
      exactAlarmStatus: nativeDiag.canScheduleExactAlarms ? 'granted' : 'denied',
      isBatteryIgnored: nativeDiag.isBatteryOptimizationIgnored,
      manufacturer: nativeDiag.manufacturer || '',
      model: nativeDiag.model || '',
    };
  } catch {
    return {
      isNative: true,
      displayPermission: 'granted',
      exactAlarmStatus: 'granted',
      isBatteryIgnored: true,
      manufacturer: '',
      model: '',
    };
  }
}

// Request Battery Optimization Exemption ("Stop optimizing battery usage?")
export async function requestIgnoreBatteryOptimization() {
  if (!Capacitor.isNativePlatform()) return;
  try {
    if (AIOAlarm && typeof AIOAlarm.requestIgnoreBatteryOptimization === 'function') {
      await AIOAlarm.requestIgnoreBatteryOptimization();
    }
  } catch (e) {
    console.error("Could not request battery optimization exemption:", e);
  }
}

// Open App Battery Settings (to choose "Unrestricted")
export async function openBatterySettings() {
  if (!Capacitor.isNativePlatform()) return;
  try {
    if (AIOAlarm && typeof AIOAlarm.openBatterySettings === 'function') {
      await AIOAlarm.openBatterySettings();
    }
  } catch (e) {
    console.error("Could not open battery settings:", e);
  }
}

// Open Android system "Alarms & reminders" settings screen
export async function openExactAlarmSettings() {
  if (!Capacitor.isNativePlatform()) return;
  try {
    if (AIOAlarm && typeof AIOAlarm.openExactAlarmSettings === 'function') {
      await AIOAlarm.openExactAlarmSettings();
    } else if (typeof LocalNotifications.changeExactNotificationSetting === 'function') {
      await LocalNotifications.changeExactNotificationSetting();
    } else {
      await LocalNotifications.requestPermissions();
    }
  } catch (error) {
    console.error("Could not open exact alarm settings:", error);
  }
}

// Open OEM Autostart / Background Manager (Xiaomi, Samsung, OnePlus, Oppo, Vivo)
export async function openAutostartSettings() {
  if (!Capacitor.isNativePlatform()) return;
  try {
    if (AIOAlarm && typeof AIOAlarm.openAutostartSettings === 'function') {
      await AIOAlarm.openAutostartSettings();
    }
  } catch (e) {
    console.error("Could not open OEM autostart settings:", e);
  }
}

/**
 * Computes the next 4 weekly occurrences of a class lecture reminder
 * using local timezone and exact lead-time calculation.
 */
export function getUpcomingLectureTriggers(lecture, leadMinutes, weeksToSchedule = 4, now = new Date()) {
  if (!lecture || typeof lecture !== 'object' || Array.isArray(lecture)) return [];
  if (typeof lecture.startTime !== 'string') return [];

  const dayMap = {
    sunday: 0,
    sun: 0,
    monday: 1,
    mon: 1,
    tuesday: 2,
    tue: 2,
    wednesday: 3,
    wed: 3,
    thursday: 4,
    thu: 4,
    friday: 5,
    fri: 5,
    saturday: 6,
    sat: 6,
  };

  const rawDay = typeof lecture.day === 'string' ? lecture.day.trim().toLowerCase() : '';
  const targetDayIndex = Object.hasOwn(dayMap, rawDay) ? dayMap[rawDay] : undefined;
  if (targetDayIndex === undefined) return [];

  const timeMatch = /^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(lecture.startTime.trim());
  if (!timeMatch) return [];

  const startHour = Number(timeMatch[1]);
  const startMinute = Number(timeMatch[2]);
  const safeLead = Number.isFinite(leadMinutes) && leadMinutes >= 0 ? leadMinutes : 10;

  const refNow = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const results = [];

  for (let weekOffset = 0; weekOffset < weeksToSchedule; weekOffset++) {
    const classDate = new Date(refNow);
    const currentDayIndex = refNow.getDay();
    let daysUntil = (targetDayIndex - currentDayIndex + 7) % 7;
    daysUntil += weekOffset * 7;

    classDate.setDate(refNow.getDate() + daysUntil);
    classDate.setHours(startHour, startMinute, 0, 0);

    const triggerDate = new Date(classDate.getTime() - safeLead * 60 * 1000);

    if (triggerDate > refNow) {
      results.push({ triggerDate, classDate, isImmediateCatchup: false });
    } else if (weekOffset === 0 && classDate > refNow) {
      // Class starts later today, inside the lead window.
      // Schedule an immediate heads-up in 10 seconds.
      const catchupDate = new Date(refNow.getTime() + 10 * 1000);
      if (catchupDate < classDate) {
        const minsLeft = Math.max(1, Math.round((classDate.getTime() - refNow.getTime()) / 60000));
        results.push({ triggerDate: catchupDate, classDate, isImmediateCatchup: true, minsLeft });
      }
    }
  }

  return results;
}

/**
 * Pure alarm plan builder for classes and tasks, sorted chronologically ascending.
 */
export function buildAlarmPlan(classes, tasks, settings, now = new Date()) {
  if (!settings || typeof settings !== 'object') return [];

  const refNow = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const newAlarms = [];
  const usedIds = new Set();

  const allocateId = (key) => {
    let id = toSafe32BitId(key);
    while (usedIds.has(id) || id === TEST_ALARM_ID || id <= 0) {
      id = ((id + 1) % 1999990000) + 1000;
    }
    usedIds.add(id);
    return id;
  };

  const wantsVibration = settings.vibrateEnabled !== false;
  const activeChannel = wantsVibration ? 'aio-vibrate-v2' : 'aio-silent-v2';

  // A. Process Classes when "Lecture Alerts" checkbox is checked
  if (settings.classNotifs && Array.isArray(classes) && classes.length > 0) {
    const rawClassLead = typeof settings.classLeadTime === 'string' || (typeof settings.classLeadTime === 'number' && Number.isFinite(settings.classLeadTime))
      ? settings.classLeadTime
      : '10';
    const parsedLead = Number.parseInt(rawClassLead, 10);
    const leadTime = Number.isFinite(parsedLead) && parsedLead >= 0 ? parsedLead : 10;

    classes.forEach((lecture) => {
      if (!lecture || typeof lecture !== 'object') return;
      const triggers = getUpcomingLectureTriggers(lecture, leadTime, 4, refNow);
      if (triggers.length === 0) return;

      const buildingStr = typeof lecture.building === 'string' ? lecture.building : '';
      const roomStr = typeof lecture.room === 'string' || typeof lecture.room === 'number' ? String(lecture.room) : '';
      const locationStr = [
        buildingStr,
        roomStr ? `Room ${roomStr}` : '',
      ]
        .filter(Boolean)
        .join(' • ') || 'TBA';

      const courseCode = typeof lecture.courseCode === 'string' ? lecture.courseCode : '';
      const courseName = typeof lecture.courseName === 'string' && lecture.courseName ? lecture.courseName : 'Class';
      const safeLectureId = typeof lecture.id === 'string' || (typeof lecture.id === 'number' && Number.isFinite(lecture.id))
        ? lecture.id
        : courseName;

      triggers.forEach((item, idx) => {
        const id = allocateId(`class-${safeLectureId}-${idx}-${item.triggerDate.getTime()}`);
        const minsText = item.isImmediateCatchup ? `${item.minsLeft} mins` : `${leadTime} mins`;

        newAlarms.push({
          id,
          title: `📚 Class: ${courseCode ? `${courseCode} - ` : ''}${courseName}`,
          body: `Starts in ${minsText} (${lecture.startTime}) at ${locationStr}`,
          channelId: activeChannel,
          schedule: {
            at: item.triggerDate,
            allowWhileIdle: true,
          },
          smallIcon: 'ic_stat_icon_config_sample',
          extra: {
            category: 'Lecture',
            triggerIso: item.triggerDate.toISOString(),
          },
        });
      });
    });
  }

  // B. Process Tasks when "Task & Assignment Alerts" checkbox is checked
  if (settings.taskNotifs && Array.isArray(tasks) && tasks.length > 0) {
    const rawTaskLead = typeof settings.taskLeadTime === 'string' || (typeof settings.taskLeadTime === 'number' && Number.isFinite(settings.taskLeadTime))
      ? settings.taskLeadTime
      : '60';
    const parsedTaskLead = Number.parseInt(rawTaskLead, 10);
    const taskLead = Number.isFinite(parsedTaskLead) && parsedTaskLead >= 0 ? parsedTaskLead : 60;
    const repeatFreq = typeof settings.taskRepeatFrequency === 'string' ? settings.taskRepeatFrequency : 'once';

    tasks.forEach((task) => {
      if (!task || typeof task !== 'object') return;
      if (task.completed || typeof task.due !== 'string' || typeof task.time !== 'string') return;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(task.due.trim())) return;
      if (!/^([01]?\d|2[0-3]):([0-5]\d)$/.test(task.time.trim())) return;

      const normalizedTime = task.time.trim().padStart(5, '0');
      const dueDate = new Date(`${task.due.trim()}T${normalizedTime}:00`);
      if (Number.isNaN(dueDate.getTime()) || dueDate <= refNow) return;

      const triggerTimestamps = new Map();

      // 1. Primary lead-time alert
      const primaryTrigger = new Date(dueDate.getTime() - taskLead * 60 * 1000);
      if (primaryTrigger > refNow) {
        triggerTimestamps.set(primaryTrigger.getTime(), formatLeadLabel(taskLead));
      } else {
        const fifteenMinBefore = new Date(dueDate.getTime() - 15 * 60 * 1000);
        if (fifteenMinBefore > refNow) {
          triggerTimestamps.set(fifteenMinBefore.getTime(), '15 mins');
        } else {
          const catchup = new Date(refNow.getTime() + 15 * 1000);
          if (catchup < dueDate) {
            const minsRemaining = Math.max(1, Math.round((dueDate.getTime() - refNow.getTime()) / 60000));
            triggerTimestamps.set(catchup.getTime(), `${minsRemaining} mins`);
          }
        }
      }

      // 2. Repetition rules
      if (repeatFreq === 'hourly') {
        for (let h = 1; h <= 6; h++) {
          const hourlyTime = new Date(dueDate.getTime() - h * 60 * 60 * 1000);
          if (hourlyTime > refNow && hourlyTime >= primaryTrigger) {
            triggerTimestamps.set(hourlyTime.getTime(), `${h} hour${h > 1 ? 's' : ''}`);
          }
        }
      } else if (repeatFreq === 'daily') {
        for (let d = 0; d <= 7; d++) {
          const dayBase = new Date(dueDate);
          dayBase.setDate(dueDate.getDate() - d);

          [9, 20].forEach((digestHour) => {
            const digestDate = new Date(dayBase);
            digestDate.setHours(digestHour, 0, 0, 0);
            if (digestDate > refNow && digestDate < dueDate && digestDate >= primaryTrigger) {
              const hoursLeft = Math.max(1, Math.round((dueDate.getTime() - digestDate.getTime()) / 3600000));
              const label = hoursLeft >= 24 ? `${Math.round(hoursLeft / 24)}d` : `${hoursLeft}h`;
              if (!triggerTimestamps.has(digestDate.getTime())) {
                triggerTimestamps.set(digestDate.getTime(), label);
              }
            }
          });
        }
      }

      const taskType = typeof task.type === 'string' && task.type ? task.type : 'Task';
      const taskTitle = typeof task.title === 'string' && task.title ? task.title : 'Untitled Task';
      const taskLocation = typeof task.location === 'string' ? task.location : '';
      const safeTaskId = typeof task.id === 'string' || (typeof task.id === 'number' && Number.isFinite(task.id))
        ? task.id
        : taskTitle;

      triggerTimestamps.forEach((timeLabel, ts) => {
        const triggerDate = new Date(ts);
        const id = allocateId(`task-${safeTaskId}-${ts}`);
        newAlarms.push({
          id,
          title: `🎯 ${taskType}: ${taskTitle}`,
          body: `Due in ${timeLabel} (${task.due} at ${task.time})${taskLocation ? ` • ${taskLocation}` : ''}`,
          channelId: activeChannel,
          schedule: {
            at: triggerDate,
            allowWhileIdle: true,
          },
          smallIcon: 'ic_stat_icon_config_sample',
          extra: {
            category: 'Task',
            triggerIso: triggerDate.toISOString(),
          },
        });
      });
    });
  }

  // Sort chronologically
  newAlarms.sort((a, b) => a.schedule.at.getTime() - b.schedule.at.getTime());
  return newAlarms;
}

/**
 * Caps native Android alarm payloads to the chronologically earliest future alarms (<= MAX_NATIVE_ALARMS).
 */
export function capNativeAlarms(alarms, wantsVibration = true, maxCount = MAX_NATIVE_ALARMS, nowMs = Date.now()) {
  if (!Array.isArray(alarms) || typeof maxCount !== 'number' || !Number.isFinite(maxCount) || maxCount <= 0) return [];

  const safeNowMs = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
  const toSafeString = (val, fallback = '') => {
    if (typeof val === 'string') return val;
    if ((typeof val === 'number' && Number.isFinite(val)) || typeof val === 'boolean') {
      return String(val);
    }
    return fallback;
  };

  return alarms
    .filter((a) => (
      a &&
      typeof a === 'object' &&
      a.schedule &&
      typeof a.schedule === 'object' &&
      a.schedule.at instanceof Date &&
      Number.isFinite(a.schedule.at.getTime()) &&
      a.schedule.at.getTime() > safeNowMs
    ))
    .sort((a, b) => a.schedule.at.getTime() - b.schedule.at.getTime())
    .slice(0, maxCount)
    .map((a) => {
      const rawCategory = a.extra && typeof a.extra === 'object' ? a.extra.category : undefined;
      const safeCategory = toSafeString(rawCategory, '') || 'Lecture';
      return {
        id: a.id,
        title: toSafeString(a.title, ''),
        body: toSafeString(a.body, ''),
        triggerTimeMs: a.schedule.at.getTime(),
        vibrate: Boolean(wantsVibration),
        category: safeCategory,
      };
    });
}

// 3. The Master Sync Engine (Bypasses Android Doze & Aggressive Power-Saving)
export async function syncAllAlarms(classes, tasks, settings) {
  if (!settings) return [];

  // Clear any existing web fallback timers
  webTimers.forEach((t) => clearTimeout(t));
  webTimers = [];

  const now = new Date();
  const newAlarms = buildAlarmPlan(classes, tasks, settings, now);
  const wantsVibration = settings.vibrateEnabled !== false;

  // C. Schedule through Native Alarm Clock (Bypasses Android Doze and OEM Throttling)
  if (Capacitor.isNativePlatform()) {
    try {
      await setupNotifications();

      // 1. Arm using native AlarmManager.setAlarmClock() (capped to MAX_NATIVE_ALARMS = 400)
      if (AIOAlarm && typeof AIOAlarm.scheduleAlarms === 'function') {
        const nativeAlarmsPayload = capNativeAlarms(newAlarms, wantsVibration, MAX_NATIVE_ALARMS, now.getTime());

        if (nativeAlarmsPayload.length > 0) {
          await AIOAlarm.scheduleAlarms({ alarms: nativeAlarmsPayload });
        } else {
          await AIOAlarm.cancelAll();
        }
      }

      // 2. Also keep Capacitor LocalNotifications cleanly in sync as secondary
      const pending = await LocalNotifications.getPending();
      if (pending.notifications && pending.notifications.length > 0) {
        await LocalNotifications.cancel({ notifications: pending.notifications });
      }
    } catch (error) {
      console.error("Failed to sync alarms via native engine:", error);
    }
  } else if (typeof window !== 'undefined' && 'Notification' in window) {
    // Web browser fallback
    const nowMs = Date.now();
    newAlarms.forEach((alarm) => {
      const delayMs = alarm.schedule.at.getTime() - nowMs;
      if (delayMs > 0 && delayMs <= 24 * 60 * 60 * 1000) {
        const timerId = setTimeout(() => {
          if (Notification.permission === 'granted') {
            try {
              new Notification(alarm.title, { body: alarm.body });
            } catch {
              // Ignore environments where Notification constructor throws (e.g., mobile Chrome)
            }
          }
        }, delayMs);
        webTimers.push(timerId);
      }
    });
  }

  return newAlarms.map((a) => ({
    id: a.id,
    title: a.title,
    body: a.body,
    triggerAt: a.schedule.at,
    category: a.extra?.category || 'Alert',
  }));
}

// 4. Test Notification (Uses Native Alarm Clock to wake device even if locked)
export async function scheduleTestNotification(vibrateEnabled) {
  const wantsVibration = vibrateEnabled !== false;

  if (!Capacitor.isNativePlatform()) {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      const perm = await Notification.requestPermission();
      if (perm === 'granted') {
        setTimeout(() => {
          try {
            new Notification(
              wantsVibration ? 'AIO Calender MK2: Vibration ON 📳' : 'AIO Calender MK2: Silent Mode 🤫',
              { body: 'Test notification delivered successfully!' }
            );
          } catch {
            // Ignore environments where Notification constructor throws (e.g., mobile Chrome)
          }
        }, 5000);
        return { ok: true, message: 'Test scheduled! Notification will appear in 5 seconds.' };
      }
    }
    return { ok: false, message: 'Please allow browser notifications or test on your Android device.' };
  }

  try {
    await setupNotifications();

    if (AIOAlarm && typeof AIOAlarm.scheduleTestAlarm === 'function') {
      const res = await AIOAlarm.scheduleTestAlarm({ vibrate: wantsVibration });
      return { ok: true, message: res?.message || 'Test alarm scheduled! Lock your phone and wait 5 seconds.' };
    }

    const activeChannel = wantsVibration ? 'aio-vibrate-v2' : 'aio-silent-v2';
    await LocalNotifications.schedule({
      notifications: [
        {
          id: TEST_ALARM_ID,
          title: wantsVibration ? 'Vibration ON! 📳' : 'Silent Mode ON! 🤫',
          body: 'AIO Calender MK2 alarm is working properly.',
          channelId: activeChannel,
          schedule: {
            at: new Date(Date.now() + 5000),
            allowWhileIdle: true,
          },
          smallIcon: 'ic_stat_icon_config_sample',
        },
      ],
    });

    return { ok: true, message: 'Test alarm scheduled! Lock your phone and wait 5 seconds.' };
  } catch (error) {
    return { ok: false, message: `Test failed: ${error.message || String(error)}` };
  }
}
