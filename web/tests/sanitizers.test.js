import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_NOTIF_SETTINGS,
  LIMITS,
  generateId,
  safeLocalStorageGet,
  safeLocalStorageSet,
  safeSessionStorageGet,
  safeSessionStorageSet,
  safeSessionStorageRemove,
  sanitizeDate,
  sanitizeTime,
  sanitizeClassEntry,
  sanitizeSchedules,
  sanitizeTasks,
  sanitizeNotifSettings,
  sanitizeDesktopSettings,
  parseStoredJson,
  clampGridDay,
  isForbiddenKey,
} from '../src/sanitize.js';
import {
  buildRedactedFirestoreErrorInfo,
  handleFirestoreError,
  redactSensitiveText,
  OperationType,
} from '../src/firebase.js';
import { createOptimisticSyncManager, defaultRedactSyncMessage } from '../src/utils/optimisticSync.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '..');

test('P13: handles all 6 malformed payloads from M1 without crashing or leaking wrong types', () => {
  const malformedSchedules = sanitizeSchedules({
    'Fall 2026': [
      { id: 1, day: 'Monday', startTime: 123, endTime: undefined, courseCode: 101, courseName: { nested: true } },
      null,
      'not-an-object',
    ],
  });
  assert.equal(malformedSchedules['Fall 2026'].length, 1);
  const cls = malformedSchedules['Fall 2026'][0];
  assert.equal(cls.startTime, '');
  assert.equal(cls.endTime, '');
  assert.equal(cls.courseCode, '101');
  assert.equal(cls.courseName, '');

  assert.deepEqual(sanitizeSchedules(null), { 'Monsoon 2026': [] });
  assert.deepEqual(sanitizeSchedules([]), { 'Monsoon 2026': [] });

  assert.deepEqual(sanitizeTasks({}), []);
  assert.deepEqual(sanitizeTasks(null), []);

  const malformedTasks = sanitizeTasks([
    { id: 2, title: { bad: 1 }, due: '2026-02-31', time: 123, type: 'InvalidType', completed: 'yes' },
    null,
  ]);
  assert.equal(malformedTasks.length, 1);
  assert.equal(malformedTasks[0].title, 'Untitled Task');
  assert.equal(malformedTasks[0].due, '');
  assert.equal(malformedTasks[0].time, '');
  assert.equal(malformedTasks[0].type, 'Assignment');
  assert.equal(malformedTasks[0].completed, true);
});

test('P13: enforces Firestore caps (30 semesters, 250 classes/sem, 500 tasks) and strips prototype keys', () => {
  const rawScheds = {};
  Object.defineProperty(rawScheds, '__proto__', { value: [], enumerable: true });
  rawScheds.constructor = [];
  rawScheds.prototype = [];
  for (let i = 0; i < 40; i++) {
    rawScheds[`Sem ${i}`] = Array.from({ length: 260 }, (_, j) => ({
      id: `c-${i}-${j}`,
      day: 'Monday',
      courseName: 'Course',
      startTime: '09:00',
      endTime: '10:00',
    }));
  }
  const cleanScheds = sanitizeSchedules(rawScheds);
  const keys = Object.keys(cleanScheds);
  assert.equal(keys.length, LIMITS.MAX_SEMESTERS);
  assert.ok(!keys.includes('__proto__'));
  assert.ok(!keys.includes('constructor'));
  assert.ok(!keys.includes('prototype'));
  assert.equal(cleanScheds['Sem 0'].length, LIMITS.MAX_CLASSES_PER_SEMESTER);

  const rawTasks = Array.from({ length: 550 }, (_, i) => ({ id: i, title: `T${i}` }));
  const cleanTasks = sanitizeTasks(rawTasks);
  assert.equal(cleanTasks.length, LIMITS.MAX_TASKS);
});

test('P13: sanitizeNotifSettings, sanitizeDesktopSettings, sanitizeDate, sanitizeTime', () => {
  assert.deepEqual(sanitizeNotifSettings(null), DEFAULT_NOTIF_SETTINGS);
  assert.deepEqual(
    sanitizeNotifSettings({
      classNotifs: 'nope',
      classLeadTime: '999',
      taskNotifs: false,
      taskLeadTime: '1440',
      taskRepeatFrequency: 'yearly',
      vibrateEnabled: 1,
      extraInjectedKey: 'evil',
    }),
    {
      classNotifs: true,
      classLeadTime: '10',
      taskNotifs: false,
      taskLeadTime: '1440',
      taskRepeatFrequency: 'daily',
      vibrateEnabled: true,
    }
  );

  assert.deepEqual(sanitizeDesktopSettings(null), { minimizeToTray: true });
  assert.deepEqual(sanitizeDesktopSettings({ minimizeToTray: false }), { minimizeToTray: false });

  assert.equal(sanitizeDate('2026-11-26'), '2026-11-26');
  assert.equal(sanitizeDate('2026-02-30'), '');
  assert.equal(sanitizeTime('9:05'), '09:05');
  assert.equal(sanitizeTime('25:00'), '');
});

test('P21: clampGridDay clamps Sunday to Monday in Lectures mode and keeps Sunday in Tasks mode', () => {
  assert.equal(clampGridDay('Sunday', 'Lectures'), 'Monday');
  assert.equal(clampGridDay('Wednesday', 'Lectures'), 'Wednesday');
  assert.equal(clampGridDay('InvalidDay', 'Lectures'), 'Monday');
  assert.equal(clampGridDay('Sunday', 'Tasks'), 'Sunday');
});

test('P25: generateId produces unique UUIDs and safe storage wrappers never throw', () => {
  const ids = new Set(Array.from({ length: 200 }, () => generateId()));
  assert.equal(ids.size, 200);
  for (const id of ids) {
    assert.equal(typeof id, 'string');
    assert.ok(id.length >= 16);
  }

  assert.equal(safeLocalStorageGet('missing', 'fallback'), 'fallback');
  assert.equal(safeLocalStorageSet('k', 'v'), false);
  assert.equal(safeSessionStorageGet('missing', 'fallback'), 'fallback');
  assert.equal(safeSessionStorageSet('k', 'v'), false);
  assert.equal(safeSessionStorageRemove('k'), false);
});

test('P25: buildRedactedFirestoreErrorInfo strips uid, email, provider email, and user path', () => {
  const fakeUser = {
    uid: 'secret-uid-987654',
    email: 'Deveshchavda207@gmail.com',
    emailVerified: true,
    isAnonymous: false,
    tenantId: null,
    providerData: [{ providerId: 'google.com', email: 'Deveshchavda207@gmail.com' }],
  };
  const err = new Error('Permission denied on users/secret-uid-987654 for Deveshchavda207@gmail.com');
  const info = buildRedactedFirestoreErrorInfo(err, OperationType.WRITE, 'users/secret-uid-987654', fakeUser);
  const serialized = JSON.stringify(info);

  assert.ok(!serialized.includes('secret-uid-987654'), 'UID must not appear in redacted error info');
  assert.ok(!serialized.includes('Deveshchavda207@gmail.com'), 'Email must not appear in redacted error info');
  assert.equal(info.authInfo.userId, '[REDACTED]');
  assert.equal(info.authInfo.hasEmail, true);
  assert.equal('email' in info.authInfo, false);
  assert.deepEqual(info.authInfo.providerInfo, [{ providerId: 'google.com' }]);
  assert.equal(info.path, 'users/[REDACTED]');
});

test('P09: neutralizes E01/E03/E05 payloads, numeric notifSettings coercion, forbidden keys, and parseStoredJson invalid JSON', () => {
  // E03: corrupt non-array semester schedule value
  assert.deepEqual(sanitizeSchedules({ 'Monsoon 2026': 'corrupt' }), { 'Monsoon 2026': [] });

  // E05: 1,000-slot semester truncated to 250
  const thousandSlots = Array.from({ length: 1000 }, (_, i) => ({
    id: `slot-${i}`,
    day: 'Monday',
    courseCode: `CS${i}`,
    startTime: '09:00',
    endTime: '10:00',
  }));
  const truncated = sanitizeSchedules({ 'Monsoon 2026': thousandSlots });
  assert.equal(truncated['Monsoon 2026'].length, LIMITS.MAX_CLASSES_PER_SEMESTER);

  // E01: poisoned day, startTime, courseCode
  const cleanClass = sanitizeClassEntry({ day: 999, startTime: 123, courseCode: {} });
  assert.equal(cleanClass.day, 'Monday');
  assert.equal(cleanClass.startTime, '');
  assert.equal(cleanClass.courseCode, '');

  // notifSettings numeric coercion (in-enum numbers coerce to strings; invalid numbers fall back to default)
  const coercedNotif = sanitizeNotifSettings({
    classLeadTime: 10,
    taskLeadTime: 60,
    taskRepeatFrequency: 123,
  });
  assert.equal(coercedNotif.classLeadTime, '10');
  assert.equal(coercedNotif.taskLeadTime, '60');
  assert.equal(coercedNotif.taskRepeatFrequency, DEFAULT_NOTIF_SETTINGS.taskRepeatFrequency);

  // sanitizeSchedules with only __proto__/constructor/prototype keys falls back to default semester
  const onlyForbidden = {};
  Object.defineProperty(onlyForbidden, '__proto__', { value: [{ day: 'Monday' }], enumerable: true });
  onlyForbidden.constructor = [{ day: 'Tuesday' }];
  onlyForbidden.prototype = [{ day: 'Wednesday' }];
  assert.deepEqual(sanitizeSchedules(onlyForbidden), { 'Monsoon 2026': [] });

  // isForbiddenKey checks
  assert.equal(isForbiddenKey('__proto__'), true);
  assert.equal(isForbiddenKey('constructor'), true);
  assert.equal(isForbiddenKey('prototype'), true);
  assert.equal(isForbiddenKey(' __proto__ '), true);
  assert.equal(isForbiddenKey('Monsoon 2026'), false);
  assert.equal(isForbiddenKey(null), false);

  // parseStoredJson invalid JSON fallback
  const hadLocalStorage = Object.prototype.hasOwnProperty.call(globalThis, 'localStorage');
  const prevLocalStorage = globalThis.localStorage;
  try {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: {
        getItem: (key) => (key === 'corrupt-json' ? '{not valid json' : null),
      },
    });
    const parsed = parseStoredJson('corrupt-json', sanitizeSchedules, () => ({ 'Monsoon 2026': [] }));
    assert.deepEqual(parsed, { 'Monsoon 2026': [] });
  } finally {
    if (hadLocalStorage) {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        writable: true,
        value: prevLocalStorage,
      });
    } else {
      delete globalThis.localStorage;
    }
  }
});

test('P13: parseStoredJson wrong-type valid JSON, throwing localStorage, primitives, Symbol/null-proto fields, and whitespace-padded __proto__', () => {
  const hadLocalStorage = Object.prototype.hasOwnProperty.call(globalThis, 'localStorage');
  const prevLocalStorage = globalThis.localStorage;
  try {
    const store = {
      nullJson: 'null',
      numJson: '123',
      objForTasks: '{}',
      arrForSchedules: '[]',
      strJson: '"string"',
    };
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: {
        getItem: (key) => {
          if (key === 'throws') throw new Error('SecurityError');
          return Object.hasOwn(store, key) ? store[key] : null;
        },
      },
    });

    assert.deepEqual(parseStoredJson('nullJson', sanitizeSchedules, () => ({ 'Monsoon 2026': [] })), { 'Monsoon 2026': [] });
    assert.deepEqual(parseStoredJson('numJson', sanitizeNotifSettings, () => ({ ...DEFAULT_NOTIF_SETTINGS })), DEFAULT_NOTIF_SETTINGS);
    assert.deepEqual(parseStoredJson('objForTasks', sanitizeTasks, () => []), []);
    assert.deepEqual(parseStoredJson('arrForSchedules', sanitizeSchedules, () => ({ 'Monsoon 2026': [] })), { 'Monsoon 2026': [] });
    assert.deepEqual(parseStoredJson('strJson', sanitizeTasks, () => []), []);
    assert.deepEqual(parseStoredJson('throws', sanitizeSchedules, () => ({ 'Monsoon 2026': [] })), { 'Monsoon 2026': [] });
  } finally {
    if (hadLocalStorage) {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        writable: true,
        value: prevLocalStorage,
      });
    } else {
      delete globalThis.localStorage;
    }
  }

  for (const prim of [123, 'str', true, undefined, Symbol('s')]) {
    assert.deepEqual(sanitizeSchedules(prim), { 'Monsoon 2026': [] });
    assert.deepEqual(sanitizeTasks(prim), []);
    assert.deepEqual(sanitizeNotifSettings(prim), DEFAULT_NOTIF_SETTINGS);
  }

  const nullProto = Object.create(null);
  const sym = Symbol('evil');
  const clsFromNullProto = sanitizeClassEntry({
    id: nullProto,
    day: ['Monday'],
    courseCode: sym,
    courseName: nullProto,
    section: [],
    startTime: nullProto,
    endTime: '25:00',
    building: 999,
    room: { x: 1 },
  });
  assert.ok(clsFromNullProto);
  assert.equal(typeof clsFromNullProto.id, 'string');
  assert.equal(clsFromNullProto.day, 'Monday');
  assert.equal(clsFromNullProto.courseCode, '');
  assert.equal(clsFromNullProto.courseName, '');
  assert.equal(clsFromNullProto.section, '');
  assert.equal(clsFromNullProto.startTime, '');
  assert.equal(clsFromNullProto.endTime, '');
  assert.equal(clsFromNullProto.building, '999');
  assert.equal(clsFromNullProto.room, '');

  assert.equal(sanitizeClassEntry({ day: '__proto__' }).day, 'Monday');

  const tasksWithExotics = sanitizeTasks([
    { id: sym, title: nullProto, due: sym, time: nullProto, location: sym, type: nullProto, completed: true },
  ]);
  assert.equal(tasksWithExotics.length, 1);
  assert.equal(typeof tasksWithExotics[0].id, 'string');
  assert.equal(tasksWithExotics[0].title, 'Untitled Task');
  assert.equal(tasksWithExotics[0].due, '');
  assert.equal(tasksWithExotics[0].time, '');
  assert.equal(tasksWithExotics[0].location, '');
  assert.equal(tasksWithExotics[0].type, 'Assignment');

  const paddedForbidden = sanitizeSchedules({
    ' __proto__ ': [{ id: 'x', day: 'Monday', courseName: 'Hidden' }],
    'Fall 2026': [{ id: 'y', day: 'Tuesday', courseName: 'Valid' }],
  });
  assert.deepEqual(Object.keys(paddedForbidden), ['Fall 2026']);
});

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

test('P25: generateId supports crypto.randomUUID, getRandomValues fallback, and collision-free non-crypto same-ms fallback', () => {
  const nativeId = generateId();
  assert.match(nativeId, UUID_V4_RE);

  const origCryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const origCrypto = globalThis.crypto;
  const origRandom = Math.random;
  const origDateNow = Date.now;
  try {
    // 1. Force crypto.getRandomValues fallback (without randomUUID)
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      writable: true,
      value: {
        getRandomValues: (arr) => origCrypto.getRandomValues(arr),
      },
    });
    const fallbackUuid = generateId();
    assert.match(fallbackUuid, UUID_V4_RE);

    // 2. Force non-crypto fallback in the exact same millisecond with deterministic Math.random
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      writable: true,
      value: undefined,
    });
    Date.now = () => 1760000000000;
    Math.random = () => 0.123456789;
    const idA = generateId();
    const idB = generateId();
    assert.notEqual(idA, idB, 'Non-crypto fallback must stay unique within the same millisecond');
  } finally {
    Date.now = origDateNow;
    Math.random = origRandom;
    if (origCryptoDesc) {
      Object.defineProperty(globalThis, 'crypto', origCryptoDesc);
    }
  }
});

test('P25: safeLocalStorage and safeSessionStorage catch QuotaExceededError / SecurityError throws', () => {
  const origLocalDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const origSessionDesc = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  try {
    const makeThrowingStorage = (errName) => ({
      getItem: () => {
        const err = new Error('Storage denied');
        err.name = errName;
        throw err;
      },
      setItem: () => {
        const err = new Error('Storage quota exceeded');
        err.name = errName;
        throw err;
      },
      removeItem: () => {
        const err = new Error('Storage remove denied');
        err.name = errName;
        throw err;
      },
    });

    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: makeThrowingStorage('QuotaExceededError'),
    });
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      writable: true,
      value: makeThrowingStorage('SecurityError'),
    });

    assert.equal(safeLocalStorageSet('aio-test', '1'), false);
    assert.equal(safeLocalStorageGet('aio-test', 'fallback-local'), 'fallback-local');
    assert.equal(safeSessionStorageSet('aio-test', '1'), false);
    assert.equal(safeSessionStorageGet('aio-test', 'fallback-session'), 'fallback-session');
    assert.equal(safeSessionStorageRemove('aio-test'), false);
  } finally {
    if (origLocalDesc) {
      Object.defineProperty(globalThis, 'localStorage', origLocalDesc);
    } else {
      delete globalThis.localStorage;
    }
    if (origSessionDesc) {
      Object.defineProperty(globalThis, 'sessionStorage', origSessionDesc);
    } else {
      delete globalThis.sessionStorage;
    }
  }
});

test('P25: redactSensitiveText, buildRedactedFirestoreErrorInfo, handleFirestoreError, and optimisticSync redact PII & tokens', () => {
  const fakeUser = {
    uid: 'uid-secret-42',
    email: 'Deveshchavda207@gmail.com',
    displayName: 'Devesh Chavda',
    emailVerified: true,
    isAnonymous: false,
    tenantId: null,
    providerData: [{ providerId: 'google.com', email: 'Deveshchavda207@gmail.com' }],
  };

  const sample = [
    'Failed on "users/uid-other-1", \'users/uid-other-2\', and (users/uid-other-3)',
    'for Devesh Chavda (DEVESHCHAVDA207@GMAIL.COM)',
    'with Bearer ya29.a0AfB_secret-token~99 and eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1aWQifQ.sig_abc123',
  ].join(' ');

  const redacted = redactSensitiveText(sample, fakeUser);
  assert.ok(!redacted.includes('uid-other-1'));
  assert.ok(!redacted.includes('uid-other-2'));
  assert.ok(!redacted.includes('uid-other-3'));
  assert.ok(!redacted.includes('Devesh Chavda'));
  assert.ok(!/deveshchavda207@gmail\.com/i.test(redacted));
  assert.ok(!redacted.includes('ya29.a0AfB_secret-token~99'));
  assert.ok(!redacted.includes('eyJhbGciOiJIUzI1NiJ9'));
  assert.ok(redacted.includes('"users/[REDACTED]"'));
  assert.ok(redacted.includes("'users/[REDACTED]'"));
  assert.ok(redacted.includes('(users/[REDACTED])'));
  assert.ok(redacted.includes('Bearer [REDACTED_TOKEN]'));
  assert.ok(redacted.includes('[REDACTED_TOKEN]'));

  // Short (<3 chars) displayName should not be stripped aggressively
  const shortUser = { uid: 'u1', displayName: 'Al' };
  assert.equal(redactSensitiveText('Always online', shortUser), 'Always online');

  // Plain-object error with .message must not stringify to "[object Object]"
  const plainErr = {
    code: 'permission-denied',
    message: 'Rejected write at "users/uid-secret-42" for DEVESHCHAVDA207@GMAIL.COM',
  };
  const info = buildRedactedFirestoreErrorInfo(plainErr, OperationType.WRITE, '"users/uid-secret-42"', fakeUser);
  assert.notEqual(info.error, '[object Object]');
  assert.ok(!info.error.includes('uid-secret-42'));
  assert.ok(!/deveshchavda207@gmail\.com/i.test(info.error));
  assert.equal(info.path, '"users/[REDACTED]"');

  // handleFirestoreError returns errInfo
  const origConsoleError = console.error;
  console.error = () => {};
  try {
    const returned = handleFirestoreError(plainErr, OperationType.GET, 'users/uid-secret-42');
    assert.equal(returned.operationType, OperationType.GET);
    assert.equal(returned.path, 'users/[REDACTED]');
  } finally {
    console.error = origConsoleError;
  }

  // optimisticSync non-rollback error redacts path, email, and tokens
  let recordedSyncError = null;
  const syncMgr = createOptimisticSyncManager({}, { storageSet: () => true });
  syncMgr.handleWriteFailure(
    {},
    {
      code: 'unavailable',
      message: 'Failed on users/uid999 for Deveshchavda207@gmail.com Bearer tok_123',
    },
    { setSyncError: (msg) => { recordedSyncError = msg; } }
  );
  assert.ok(recordedSyncError);
  assert.ok(!recordedSyncError.includes('uid999'));
  assert.ok(!/deveshchavda207@gmail\.com/i.test(recordedSyncError));
  assert.ok(!recordedSyncError.includes('tok_123'));

  // P25 Iter 2 regressions: displayName/uid keyword collisions, query/JSON delimiters, null-proto & throwing toString
  const collideUsers = { uid: 'realUid12345', email: 'me@test.com', displayName: 'users' };
  const collideOut1 = redactSensitiveText('Denied at projects/p/documents/users/otherSecretUid999', collideUsers);
  assert.equal(collideOut1.includes('otherSecretUid999'), false);

  const collideBearer = { uid: 'realUid12345', email: 'me@test.com', displayName: 'Bearer' };
  const collideOut2 = redactSensitiveText('Header: Bearer super_secret_oauth_token_xyz', collideBearer);
  assert.equal(collideOut2.includes('super_secret_oauth_token_xyz'), false);

  const metacharUser = {
    uid: 'uid.foo+bar(baz)[1]*?',
    email: 'me@test.com',
    displayName: 'Dr. Foo+Bar (CS*101)?',
  };
  const metacharOut = redactSensitiveText(
    'User uid.foo+bar(baz)[1]*? (Dr. Foo+Bar (CS*101)?) email me@test.com failed at users/uid.foo+bar(baz)[1]*?/tasks',
    metacharUser
  );
  assert.equal(
    metacharOut,
    'User [REDACTED] ([REDACTED]) email [REDACTED_EMAIL] failed at users/[REDACTED]/tasks'
  );

  assert.equal(redactSensitiveText('doc=users/secretUid444&retry=1', null), 'doc=users/[REDACTED]&retry=1');
  assert.equal(redactSensitiveText('users/[REDACTED]', null), 'users/[REDACTED]');
  assert.equal(redactSensitiveText('"users/[REDACTED]"', null), '"users/[REDACTED]"');
  assert.equal(redactSensitiveText('{"path":"users/secretUid333"}', null), '{"path":"users/[REDACTED]"}');
  assert.equal(
    redactSensitiveText('path:users/u1,users/u2;users/u3', null),
    'path:users/[REDACTED],users/[REDACTED];users/[REDACTED]'
  );
  assert.equal(redactSensitiveText('myusers/notASecret', null), 'myusers/notASecret');
  assert.equal(defaultRedactSyncMessage('doc=users/secretUid444&retry=1'), 'doc=users/[REDACTED]&retry=1');
  assert.equal(defaultRedactSyncMessage('users/[REDACTED]'), 'users/[REDACTED]');

  let querySyncError = null;
  syncMgr.handleWriteFailure(
    {},
    { code: 'unavailable', message: 'doc=users/secretUid444&retry=1' },
    { setSyncError: (msg) => { querySyncError = msg; } }
  );
  assert.equal(querySyncError, 'doc=users/[REDACTED]&retry=1');

  const nullProtoErr = Object.create(null);
  const throwingToStringObj = {
    toString() {
      throw new Error('toString boom');
    },
  };
  const throwingMessageErr = {
    get message() {
      throw new Error('message getter boom');
    },
    toString() {
      throw new Error('toString boom');
    },
  };
  assert.equal(redactSensitiveText(nullProtoErr, null), '[object Object]');
  assert.equal(redactSensitiveText(throwingToStringObj, null), '[object Object]');
  assert.equal(defaultRedactSyncMessage(nullProtoErr), '[object Object]');
  assert.equal(defaultRedactSyncMessage(throwingToStringObj), '[object Object]');
  assert.equal(redactSensitiveText(Symbol('sym_secret'), null), 'Symbol(sym_secret)');

  const nullProtoInfo = buildRedactedFirestoreErrorInfo(nullProtoErr, OperationType.GET, 'users/u1', null);
  assert.equal(nullProtoInfo.error, '[object Object]');
  assert.equal(nullProtoInfo.path, 'users/[REDACTED]');
  const throwingToStringInfo = buildRedactedFirestoreErrorInfo(throwingToStringObj, OperationType.GET, 'users/u1', null);
  assert.equal(throwingToStringInfo.error, '[object Object]');
  const throwingMsgInfo = buildRedactedFirestoreErrorInfo(throwingMessageErr, OperationType.GET, 'users/u1', null);
  assert.equal(throwingMsgInfo.error, '[Unprintable error]');

  // P25 Iter 3 regressions: UID prefix-collision suffix leak & displayName idempotency with REDACTED/REDACT
  assert.equal(
    redactSensitiveText('users/u123456 and users/u1_extra', {
      uid: 'u1',
      email: 'a@b.com',
      displayName: 'Alice',
    }),
    'users/[REDACTED] and users/[REDACTED]'
  );
  assert.equal(
    redactSensitiveText('myusers/u1', { uid: 'u1', email: 'a@b.com', displayName: 'Alice' }),
    'myusers/[REDACTED]'
  );

  for (const markerCollisionName of ['REDACTED', 'REDACT']) {
    const markerUser = {
      uid: 'myUid987',
      email: 'me@example.com',
      displayName: markerCollisionName,
    };
    const rawMsg = `Denied at projects/p/databases/(default)/documents/users/otherUid/tasks/t1 for ${markerCollisionName} (me@example.com) Bearer tok_secret_99`;
    const r1 = redactSensitiveText(rawMsg, markerUser);
    const r2 = redactSensitiveText(r1, markerUser);
    const r3 = redactSensitiveText(r2, markerUser);
    assert.equal(r1, 'Denied at projects/p/databases/(default)/documents/users/[REDACTED]/tasks/t1 for [REDACTED] ([REDACTED_EMAIL]) Bearer [REDACTED_TOKEN]');
    assert.equal(r1, r2);
    assert.equal(r2, r3);
    assert.equal(r1.includes('[[REDACTED]]'), false);
  }
});

test('P25: static source guards prevent Date.now() IDs, unguarded storage calls, and raw error PII logs', () => {
  const srcDir = path.join(WEB_DIR, 'src');
  const walk = (dir) => {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.(js|jsx)$/i.test(entry.name)) out.push(full);
    }
    return out;
  };

  for (const filePath of walk(srcDir)) {
    const rel = path.relative(WEB_DIR, filePath).split(path.sep).join('/');
    const content = fs.readFileSync(filePath, 'utf8');
    assert.equal(/id\s*:\s*Date\.now\s*\(/.test(content), false, `${rel} must not use id: Date.now()`);
    if (rel !== 'src/sanitize.js') {
      assert.equal(/\blocalStorage\./.test(content), false, `${rel} must use safeLocalStorage* wrappers`);
      assert.equal(/\bsessionStorage\./.test(content), false, `${rel} must use safeSessionStorage* wrappers`);
    }
  }

  const appInit = fs.readFileSync(path.join(WEB_DIR, 'public', 'app-init.js'), 'utf8');
  assert.match(appInit, /try\s*\{[\s\S]*localStorage\.getItem\(['"]aio-theme['"]\)[\s\S]*\}\s*catch/);

  const appJsx = fs.readFileSync(path.join(srcDir, 'App.jsx'), 'utf8');
  assert.equal(appJsx.includes('console.warn("Firestore snapshot notice:", error)'), false);
  assert.equal(appJsx.includes('console.error("Firestore save notice:", error)'), false);
  assert.equal(appJsx.includes('console.error("Redirect sign-in error:", error)'), false);
  assert.equal(appJsx.includes('console.error("Login Error:", error)'), false);

  const desktopAuthJs = fs.readFileSync(path.join(srcDir, 'desktop-auth.js'), 'utf8');
  assert.equal(desktopAuthJs.includes("console.error('Sign-in error:', error)"), false);
  assert.equal(desktopAuthJs.includes('function safeToString('), true);
  assert.equal(desktopAuthJs.includes('return safeToString(text)'), true);
  assert.equal(desktopAuthJs.includes('(^|[^A-Za-z0-9_])users\\/'), true);
});
