import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_NATIVE_ALARMS,
  TEST_ALARM_ID,
  toSafe32BitId,
  buildAlarmPlan,
  capNativeAlarms,
  getUpcomingLectureTriggers,
} from '../src/notifications.js';

test('P04: MAX_NATIVE_ALARMS is 400 and capNativeAlarms returns earliest 400 future alarms', () => {
  assert.equal(MAX_NATIVE_ALARMS, 400);

  const now = new Date('2026-11-26T08:00:00');
  const classes = Array.from({ length: 120 }, (_, idx) => ({
    id: `cls-${idx}`,
    day: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][idx % 6],
    courseCode: `CS${100 + idx}`,
    courseName: `Course ${idx}`,
    startTime: `${String(9 + (idx % 9)).padStart(2, '0')}:00`,
    endTime: `${String(10 + (idx % 9)).padStart(2, '0')}:00`,
    building: 'Main',
    room: `${100 + idx}`,
  }));

  const tasks = Array.from({ length: 60 }, (_, idx) => ({
    id: `tsk-${idx}`,
    title: `Task ${idx}`,
    due: `2026-12-${String((idx % 20) + 1).padStart(2, '0')}`,
    time: '18:00',
    location: 'Online',
    type: 'Assignment',
    completed: false,
  }));

  const settings = {
    classNotifs: true,
    classLeadTime: '10',
    taskNotifs: true,
    taskLeadTime: '1440',
    taskRepeatFrequency: 'hourly',
    vibrateEnabled: true,
  };

  const fullPlan = buildAlarmPlan(classes, tasks, settings, now);
  assert.ok(fullPlan.length > 400, `Expected >400 planned alarms, got ${fullPlan.length}`);

  const capped = capNativeAlarms(fullPlan, true, MAX_NATIVE_ALARMS, now.getTime());
  assert.equal(capped.length, 400);

  for (let i = 0; i < capped.length; i++) {
    const item = capped[i];
    assert.equal(typeof item.id, 'number');
    assert.equal(typeof item.title, 'string');
    assert.equal(typeof item.body, 'string');
    assert.equal(typeof item.triggerTimeMs, 'number');
    assert.ok(item.triggerTimeMs > now.getTime());
    assert.equal(item.vibrate, true);
    assert.ok(item.category === 'Lecture' || item.category === 'Task');
    if (i > 0) {
      assert.ok(capped[i - 1].triggerTimeMs <= item.triggerTimeMs, 'Alarms must be chronologically ordered');
    }
  }

  // Ensure capped alarms match the earliest 400 from the sorted fullPlan
  assert.equal(capped[0].triggerTimeMs, fullPlan[0].schedule.at.getTime());
  assert.equal(capped[399].triggerTimeMs, fullPlan[399].schedule.at.getTime());
});

test('P04: capNativeAlarms filters out past alarms', () => {
  const nowMs = Date.UTC(2026, 10, 26, 12, 0, 0);
  const alarms = [
    { id: 1, title: 'Past', body: 'Past', schedule: { at: new Date(nowMs - 5000) }, extra: { category: 'Lecture' } },
    { id: 2, title: 'Exact', body: 'Exact', schedule: { at: new Date(nowMs) }, extra: { category: 'Lecture' } },
    { id: 3, title: 'Future', body: 'Future', schedule: { at: new Date(nowMs + 60000) }, extra: { category: 'Task' } },
  ];
  const capped = capNativeAlarms(alarms, false, MAX_NATIVE_ALARMS, nowMs);
  assert.equal(capped.length, 1);
  assert.equal(capped[0].id, 3);
  assert.equal(capped[0].vibrate, false);
  assert.equal(capped[0].category, 'Task');
});

test('P04: buildAlarmPlan & getUpcomingLectureTriggers handle malformed entries and NaN leadTime', () => {
  const now = new Date('2026-11-26T08:00:00');
  assert.deepEqual(getUpcomingLectureTriggers(null, NaN, 4, now), []);
  assert.deepEqual(getUpcomingLectureTriggers({ day: 'Monday', startTime: 123 }, 10, 4, now), []);
  assert.deepEqual(getUpcomingLectureTriggers({ day: 'NotADay', startTime: '09:00' }, 10, 4, now), []);

  const plan = buildAlarmPlan(
    [null, { id: 'bad', day: 'Monday', startTime: 999 }, { id: 'ok', day: 'Friday', startTime: '10:00', courseName: 'Math' }],
    [null, { id: 'bad-t', due: 123, time: '12:00' }, { id: 'ok-t', title: 'HW', due: '2026-12-01', time: '14:00', completed: false }],
    { classNotifs: true, classLeadTime: 'not-a-number', taskNotifs: true, taskLeadTime: 'bad', taskRepeatFrequency: 'once' },
    now
  );
  assert.ok(plan.length > 0);
  for (const a of plan) {
    assert.ok(!Number.isNaN(a.schedule.at.getTime()));
  }
});

test('P13: notifications functions handle null/primitive inputs, Symbol/Object.create(null) fields, and invalid schedule.at without throwing', () => {
  const now = new Date('2026-11-26T08:00:00');
  const nullProto = Object.create(null);
  const sym = Symbol('bad');

  assert.deepEqual(buildAlarmPlan(null, null, null, now), []);
  assert.deepEqual(buildAlarmPlan([], [], [], now), []);
  assert.deepEqual(buildAlarmPlan('bad', 123, 'bad', now), []);

  assert.equal(typeof toSafe32BitId(nullProto), 'number');
  assert.equal(typeof toSafe32BitId(sym), 'number');
  assert.equal(typeof toSafe32BitId(Number.NaN), 'number');
  assert.equal(typeof toSafe32BitId(Number.POSITIVE_INFINITY), 'number');

  for (const badDay of [null, 123, ['Monday'], '__proto__', 'constructor', nullProto, sym]) {
    assert.deepEqual(getUpcomingLectureTriggers({ day: badDay, startTime: '09:00' }, 10, 4, now), []);
  }

  const malformedPlan = buildAlarmPlan(
    [
      {
        id: nullProto,
        day: 'Friday',
        startTime: '10:00',
        courseName: { bad: true },
        courseCode: 404,
        building: ['Main'],
        room: nullProto,
      },
      {
        id: sym,
        day: 'Saturday',
        startTime: '11:00',
        courseName: nullProto,
        courseCode: sym,
        building: nullProto,
        room: sym,
      },
    ],
    [
      {
        id: nullProto,
        title: { bad: 1 },
        type: 99,
        location: ['Hall'],
        due: '2026-12-01',
        time: 123,
        completed: false,
      },
      {
        id: sym,
        title: sym,
        type: nullProto,
        location: nullProto,
        due: '2026-12-02',
        time: '15:00',
        completed: false,
      },
    ],
    {
      classNotifs: true,
      classLeadTime: nullProto,
      taskNotifs: true,
      taskLeadTime: sym,
      taskRepeatFrequency: nullProto,
      vibrateEnabled: true,
    },
    now
  );
  assert.ok(malformedPlan.length > 0);
  for (const alarm of malformedPlan) {
    assert.equal(typeof alarm.id, 'number');
    assert.equal(typeof alarm.title, 'string');
    assert.equal(typeof alarm.body, 'string');
    assert.ok(alarm.schedule.at instanceof Date && !Number.isNaN(alarm.schedule.at.getTime()));
  }

  assert.deepEqual(capNativeAlarms(null), []);
  assert.deepEqual(
    capNativeAlarms([
      null,
      {},
      { schedule: { at: 'bad' } },
      { schedule: { at: new Date('invalid') } },
    ]),
    []
  );
});

test('P13: capNativeAlarms safely handles Object.create(null), Symbol(), primitive schedule/extra, and invalid maxCount', () => {
  const nullProto = Object.create(null);
  const sym = Symbol('exotic');
  const nowMs = Date.UTC(2026, 10, 26, 12, 0, 0);
  const futureDate1 = new Date(nowMs + 60000);
  const futureDate2 = new Date(nowMs + 120000);
  const futureDate3 = new Date(nowMs + 180000);

  for (const badMax of [sym, nullProto, Number.NaN, -1, 0, Number.POSITIVE_INFINITY, '10']) {
    assert.deepEqual(
      capNativeAlarms([{ id: 1, title: 'Ok', body: 'Ok', schedule: { at: futureDate1 } }], true, badMax, nowMs),
      []
    );
  }

  const alarms = [
    123,
    'primitive',
    { id: 10, schedule: 'primitive-schedule', extra: 'primitive-extra' },
    { id: 11, schedule: sym, extra: sym },
    {
      id: 1,
      title: nullProto,
      body: nullProto,
      schedule: { at: futureDate2 },
      extra: { category: nullProto },
    },
    {
      id: 2,
      title: sym,
      body: sym,
      schedule: { at: futureDate1 },
      extra: { category: sym },
    },
    {
      id: 3,
      title: 42,
      body: false,
      schedule: { at: futureDate3 },
      extra: { category: '' },
    },
    {
      id: 4,
      title: 'Valid',
      body: 'Body',
      schedule: { at: new Date(nowMs + 240000) },
      extra: 'primitive-extra',
    },
  ];

  const capped = capNativeAlarms(alarms, true, MAX_NATIVE_ALARMS, nowMs);
  assert.equal(capped.length, 4);

  assert.deepEqual(capped[0], {
    id: 2,
    title: '',
    body: '',
    triggerTimeMs: futureDate1.getTime(),
    vibrate: true,
    category: 'Lecture',
  });
  assert.deepEqual(capped[1], {
    id: 1,
    title: '',
    body: '',
    triggerTimeMs: futureDate2.getTime(),
    vibrate: true,
    category: 'Lecture',
  });
  assert.deepEqual(capped[2], {
    id: 3,
    title: '42',
    body: 'false',
    triggerTimeMs: futureDate3.getTime(),
    vibrate: true,
    category: 'Lecture',
  });
  assert.deepEqual(capped[3], {
    id: 4,
    title: 'Valid',
    body: 'Body',
    triggerTimeMs: nowMs + 240000,
    vibrate: true,
    category: 'Lecture',
  });

  // Also ensure exotic nowMs does not throw
  const exoticNowRes = capNativeAlarms(
    [{ id: 5, title: 'Future', body: 'Soon', schedule: { at: new Date(Date.now() + 60000) }, extra: { category: 'Task' } }],
    false,
    5,
    sym
  );
  assert.equal(exoticNowRes.length, 1);
  assert.equal(exoticNowRes[0].category, 'Task');
});

test('P19: TEST_ALARM_ID is -99999 and disjoint from toSafe32BitId and buildAlarmPlan regular IDs', () => {
  assert.equal(TEST_ALARM_ID, -99999);
  assert.ok(TEST_ALARM_ID < 0);

  const sampleSeeds = ['', '99999', '-99999', 'test', 'class-0', 'task-0', 0, -99999, true, false];
  for (let i = 0; i < 1000; i++) {
    sampleSeeds.push(`alarm-seed-${i}`);
  }

  for (const seed of sampleSeeds) {
    const id = toSafe32BitId(seed);
    assert.ok(Number.isInteger(id));
    assert.ok(id >= 1000 && id <= 1999990999, `Expected id in [1000, 1999990999], got ${id}`);
    assert.notEqual(id, TEST_ALARM_ID);
  }

  const now = new Date('2026-11-26T08:00:00');
  const classes = Array.from({ length: 30 }, (_, idx) => ({
    id: `cls-${idx}`,
    day: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][idx % 6],
    courseCode: `CS${100 + idx}`,
    courseName: `Course ${idx}`,
    startTime: '10:00',
    endTime: '11:00',
    building: 'Main',
    room: `${idx}`,
  }));
  const tasks = Array.from({ length: 30 }, (_, idx) => ({
    id: `tsk-${idx}`,
    title: `Task ${idx}`,
    due: '2026-12-15',
    time: '18:00',
    location: 'Online',
    type: 'Assignment',
    completed: false,
  }));

  const plan = buildAlarmPlan(
    classes,
    tasks,
    {
      classNotifs: true,
      classLeadTime: '10',
      taskNotifs: true,
      taskLeadTime: '60',
      taskRepeatFrequency: 'hourly',
      vibrateEnabled: true,
    },
    now
  );
  assert.ok(plan.length > 0);
  const seen = new Set();
  for (const alarm of plan) {
    assert.ok(alarm.id >= 1000 && alarm.id <= 1999990999);
    assert.notEqual(alarm.id, TEST_ALARM_ID);
    assert.equal(seen.has(alarm.id), false, `Duplicate ID in plan: ${alarm.id}`);
    seen.add(alarm.id);
  }
});
