import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ROLLBACK_ERROR_CODES,
  STORAGE_KEYS,
  createOptimisticSyncManager,
} from '../src/utils/optimisticSync.js';

function createHarness(initialState = {}) {
  const store = new Map();
  const state = {
    allSchedules: initialState.schedules ?? { 'Monsoon 2026': [] },
    tasks: initialState.tasks ?? [],
    notifSettings: initialState.notifSettings ?? {
      classNotifs: true,
      classLeadTime: '10',
      taskNotifs: true,
      taskLeadTime: '60',
      taskRepeatFrequency: 'daily',
      vibrateEnabled: true,
    },
    activeSemester: initialState.activeSemester ?? 'Monsoon 2026',
    syncError: null,
  };

  if (initialState.seedStorage) {
    store.set(STORAGE_KEYS.schedules, JSON.stringify(state.allSchedules));
    store.set(STORAGE_KEYS.tasks, JSON.stringify(state.tasks));
    store.set(STORAGE_KEYS.notifSettings, JSON.stringify(state.notifSettings));
    store.set(STORAGE_KEYS.activeSemester, state.activeSemester);
  }

  const storageSet = (key, value) => {
    store.set(key, String(value));
    return true;
  };

  const manager = createOptimisticSyncManager(
    {
      schedules: state.allSchedules,
      tasks: state.tasks,
      notifSettings: state.notifSettings,
    },
    { storageSet }
  );

  const callbacks = {
    setAllSchedules: (v) => {
      state.allSchedules = v;
    },
    setTasks: (v) => {
      state.tasks = v;
    },
    setNotifSettings: (v) => {
      state.notifSettings = v;
    },
    setActiveSemester: (v) => {
      state.activeSemester = v;
    },
    setSyncError: (v) => {
      state.syncError = v;
    },
    getActiveSemester: () => state.activeSemester,
    storageSet,
  };

  return { manager, state, store, callbacks };
}

test('P14: offline unsettled write updates state, localStorage, activeSemester, and allows immediate form reset', () => {
  const { manager, state, store, callbacks } = createHarness({ seedStorage: true });

  // Simulate unsettled offline Firestore promise (never resolves)
  let settled = false;
  const neverSettlingWrite = () =>
    new Promise(() => {
      // intentionally unsettled
    }).then(() => {
      settled = true;
    });

  const events = [];
  const ctx = manager.applyOptimisticUpdate(
    {
      schedules: {
        ...state.allSchedules,
        'Winter 2027': [],
      },
      tasks: [
        {
          id: 't-offline',
          title: 'Offline Task',
          due: '2026-12-10',
          time: '14:00',
          location: 'Lab',
          type: 'Assignment',
          completed: false,
        },
      ],
    },
    {
      prevActiveSemester: state.activeSemester,
      nextActiveSemester: 'Winter 2027',
    },
    callbacks
  );

  void neverSettlingWrite(ctx);
  events.push('form-reset');

  assert.equal(settled, false);
  assert.deepEqual(events, ['form-reset']);
  assert.equal(state.activeSemester, 'Winter 2027');
  assert.equal(store.get(STORAGE_KEYS.activeSemester), 'Winter 2027');
  assert.ok(Object.hasOwn(state.allSchedules, 'Winter 2027'));
  assert.equal(state.tasks.length, 1);
  assert.equal(state.tasks[0].title, 'Offline Task');
  assert.equal(JSON.parse(store.get(STORAGE_KEYS.tasks))[0].id, 't-offline');
  assert.ok(Object.hasOwn(JSON.parse(store.get(STORAGE_KEYS.schedules)), 'Winter 2027'));
  assert.equal(state.syncError, null);
});

for (const code of ['permission-denied', 'invalid-argument', 'failed-precondition', 'unauthenticated']) {
  test(`P14: rollback reverts React state, localStorage, activeSemester, and sets syncError on ${code}`, () => {
    assert.ok(ROLLBACK_ERROR_CODES.has(code));

    const { manager, state, store, callbacks } = createHarness({
      schedules: { 'Monsoon 2026': [{ id: 'c1', day: 'Monday', courseName: 'Math', startTime: '09:00', endTime: '10:00' }] },
      tasks: [{ id: 't0', title: 'Initial Task', due: '2026-12-08', time: '09:00', type: 'Quiz', completed: false }],
      activeSemester: 'Monsoon 2026',
      seedStorage: true,
    });

    const ctx = manager.applyOptimisticUpdate(
      {
        schedules: {
          ...state.allSchedules,
          'Rejected Sem': [],
        },
        tasks: [
          ...state.tasks,
          { id: 't-rejected', title: 'Rejected Task', due: '2026-12-09', time: '10:00', type: 'Exam', completed: false },
        ],
        notifSettings: {
          ...state.notifSettings,
          classLeadTime: '30',
        },
      },
      {
        prevActiveSemester: 'Monsoon 2026',
        nextActiveSemester: 'Rejected Sem',
      },
      callbacks
    );

    assert.equal(state.activeSemester, 'Rejected Sem');
    assert.equal(state.tasks.length, 2);
    assert.equal(state.notifSettings.classLeadTime, '30');

    const result = manager.handleWriteFailure(ctx, { code, message: `Error ${code}` }, callbacks);

    assert.equal(result.rolledBack, true);
    assert.equal(result.stale, false);
    assert.equal(state.activeSemester, 'Monsoon 2026');
    assert.equal(store.get(STORAGE_KEYS.activeSemester), 'Monsoon 2026');
    assert.equal(Object.hasOwn(state.allSchedules, 'Rejected Sem'), false);
    assert.equal(Object.hasOwn(JSON.parse(store.get(STORAGE_KEYS.schedules)), 'Rejected Sem'), false);
    assert.deepEqual(state.tasks.map((t) => t.id), ['t0']);
    assert.deepEqual(JSON.parse(store.get(STORAGE_KEYS.tasks)).map((t) => t.id), ['t0']);
    assert.equal(state.notifSettings.classLeadTime, '10');
    assert.equal(JSON.parse(store.get(STORAGE_KEYS.notifSettings)).classLeadTime, '10');
    assert.equal(state.syncError, `Sync rejected (${code}): changes were reverted.`);
  });
}

test('P14: double-failure race (Mutation A rejects, then Mutation B rejects) never leaks Mutation A item', () => {
  const { manager, state, store, callbacks } = createHarness({
    tasks: [{ id: 't0', title: 'Confirmed Task', due: '2026-12-05', time: '08:00', type: 'Assignment', completed: false }],
    seedStorage: true,
  });

  // Mutation A adds T1
  const ctxA = manager.applyOptimisticUpdate(
    {
      tasks: [
        ...state.tasks,
        { id: 't1', title: 'Task A', due: '2026-12-06', time: '09:00', type: 'Assignment', completed: false },
      ],
    },
    {},
    callbacks
  );

  // Mutation B immediately adds T2 on top of optimistic [T0, T1]
  const ctxB = manager.applyOptimisticUpdate(
    {
      tasks: [
        ...state.tasks,
        { id: 't2', title: 'Task B', due: '2026-12-07', time: '10:00', type: 'Assignment', completed: false },
      ],
    },
    {},
    callbacks
  );

  assert.deepEqual(state.tasks.map((t) => t.id), ['t0', 't1', 't2']);

  // Mutation A rejects first
  manager.handleWriteFailure(ctxA, { code: 'permission-denied' }, callbacks);
  assert.deepEqual(state.tasks.map((t) => t.id), ['t0']);
  assert.deepEqual(JSON.parse(store.get(STORAGE_KEYS.tasks)).map((t) => t.id), ['t0']);

  // Mutation B rejects second: must NOT restore stale [T0, T1]
  manager.handleWriteFailure(ctxB, { code: 'permission-denied' }, callbacks);
  assert.deepEqual(state.tasks.map((t) => t.id), ['t0']);
  assert.deepEqual(JSON.parse(store.get(STORAGE_KEYS.tasks)).map((t) => t.id), ['t0']);
});

test('P14: out-of-order stale rejection after newer confirmed write or onSnapshot does not overwrite confirmed state', () => {
  const { manager, state, store, callbacks } = createHarness({
    tasks: [{ id: 't0', title: 'Base', due: '2026-12-05', time: '08:00', type: 'Assignment', completed: false }],
    seedStorage: true,
  });

  // Sub-case 1: Mutation A starts, Mutation B starts and succeeds first, then stale A rejects
  const ctxA = manager.applyOptimisticUpdate(
    {
      tasks: [
        ...state.tasks,
        { id: 't1', title: 'A', due: '2026-12-06', time: '09:00', type: 'Assignment', completed: false },
      ],
    },
    {},
    callbacks
  );

  const ctxB = manager.applyOptimisticUpdate(
    {
      tasks: [
        ...state.tasks,
        { id: 't2', title: 'B', due: '2026-12-07', time: '10:00', type: 'Assignment', completed: false },
      ],
    },
    {},
    callbacks
  );

  manager.handleWriteSuccess(ctxB);
  const resA = manager.handleWriteFailure(ctxA, { code: 'permission-denied' }, callbacks);

  assert.equal(resA.rolledBack, false);
  assert.equal(resA.stale, true);
  assert.deepEqual(state.tasks.map((t) => t.id), ['t0', 't1', 't2']);
  assert.deepEqual(JSON.parse(store.get(STORAGE_KEYS.tasks)).map((t) => t.id), ['t0', 't1', 't2']);

  // Sub-case 2: Mutation C starts, server onSnapshot delivers [t-remote], then C rejects
  const ctxC = manager.applyOptimisticUpdate(
    {
      tasks: [
        ...state.tasks,
        { id: 't3', title: 'C', due: '2026-12-08', time: '11:00', type: 'Assignment', completed: false },
      ],
    },
    {},
    callbacks
  );

  const remoteTasks = [
    { id: 't-remote', title: 'Remote Confirmed', due: '2026-12-12', time: '15:00', location: '', type: 'Exam', completed: false },
  ];
  manager.recordConfirmedSnapshot({ tasks: remoteTasks });
  callbacks.setTasks(remoteTasks);
  callbacks.storageSet(STORAGE_KEYS.tasks, JSON.stringify(remoteTasks));

  manager.handleWriteFailure(ctxC, { code: 'permission-denied' }, callbacks);
  assert.deepEqual(state.tasks.map((t) => t.id), ['t-remote']);
  assert.deepEqual(JSON.parse(store.get(STORAGE_KEYS.tasks)).map((t) => t.id), ['t-remote']);
});

test('P14: semester-switch rollback guard reverts only if still on rejected semester or missing from reverted schedules', () => {
  // Case 1: User stays on rejected semester -> reverts activeSemester and aio-active-sem
  const h1 = createHarness({
    schedules: { 'Monsoon 2026': [], 'Fall 2026': [] },
    activeSemester: 'Monsoon 2026',
    seedStorage: true,
  });

  const ctx1 = h1.manager.applyOptimisticUpdate(
    { schedules: { ...h1.state.allSchedules, 'Winter 2027': [] } },
    { prevActiveSemester: 'Monsoon 2026', nextActiveSemester: 'Winter 2027' },
    h1.callbacks
  );
  assert.equal(h1.state.activeSemester, 'Winter 2027');

  h1.manager.handleWriteFailure(ctx1, { code: 'permission-denied' }, h1.callbacks);
  assert.equal(h1.state.activeSemester, 'Monsoon 2026');
  assert.equal(h1.store.get(STORAGE_KEYS.activeSemester), 'Monsoon 2026');

  // Case 2: User switches to another existing semester ('Fall 2026') before rejection arrives -> must NOT yank user
  const h2 = createHarness({
    schedules: { 'Monsoon 2026': [], 'Fall 2026': [] },
    activeSemester: 'Monsoon 2026',
    seedStorage: true,
  });

  const ctx2 = h2.manager.applyOptimisticUpdate(
    { schedules: { ...h2.state.allSchedules, 'Winter 2027': [] } },
    { prevActiveSemester: 'Monsoon 2026', nextActiveSemester: 'Winter 2027' },
    h2.callbacks
  );
  // User manually switches to 'Fall 2026'
  h2.state.activeSemester = 'Fall 2026';
  h2.store.set(STORAGE_KEYS.activeSemester, 'Fall 2026');

  h2.manager.handleWriteFailure(ctx2, { code: 'permission-denied' }, h2.callbacks);
  assert.equal(h2.state.activeSemester, 'Fall 2026');
  assert.equal(h2.store.get(STORAGE_KEYS.activeSemester), 'Fall 2026');
  assert.equal(Object.hasOwn(h2.state.allSchedules, 'Winter 2027'), false);
});

test('P14: transient error (unavailable) preserves optimistic state and localStorage while setting syncError', () => {
  const { manager, state, store, callbacks } = createHarness({
    tasks: [{ id: 't0', title: 'Initial', due: '2026-12-05', time: '08:00', type: 'Assignment', completed: false }],
    activeSemester: 'Monsoon 2026',
    seedStorage: true,
  });

  const ctx = manager.applyOptimisticUpdate(
    {
      schedules: { ...state.allSchedules, 'Summer 2027': [] },
      tasks: [
        ...state.tasks,
        { id: 't1', title: 'Queued Offline Task', due: '2026-12-09', time: '12:00', type: 'Project', completed: false },
      ],
    },
    { prevActiveSemester: 'Monsoon 2026', nextActiveSemester: 'Summer 2027' },
    callbacks
  );

  const res = manager.handleWriteFailure(
    ctx,
    { code: 'unavailable', message: 'Network unavailable.' },
    callbacks
  );

  assert.equal(res.rolledBack, false);
  assert.equal(state.activeSemester, 'Summer 2027');
  assert.equal(store.get(STORAGE_KEYS.activeSemester), 'Summer 2027');
  assert.ok(Object.hasOwn(state.allSchedules, 'Summer 2027'));
  assert.deepEqual(state.tasks.map((t) => t.id), ['t0', 't1']);
  assert.deepEqual(JSON.parse(store.get(STORAGE_KEYS.tasks)).map((t) => t.id), ['t0', 't1']);
  assert.equal(state.syncError, 'Network unavailable.');
});

test('P14 Case 4b: late handleWriteSuccess(mutA) after newer recordConfirmedSnapshot preserves remote baseline', () => {
  const { manager, state, store, callbacks } = createHarness({
    tasks: [{ id: 't0', title: 'Base', due: '2026-12-05', time: '08:00', type: 'Assignment', completed: false }],
    seedStorage: true,
  });

  const mutA = manager.applyOptimisticUpdate(
    {
      tasks: [
        ...state.tasks,
        { id: 'tA', title: 'Local A', due: '2026-12-06', time: '09:00', type: 'Assignment', completed: false },
      ],
    },
    {},
    callbacks
  );

  // Newer server-confirmed onSnapshot arrives before mutA write acknowledgement
  const remoteTasks = [
    { id: 't0', title: 'Base', due: '2026-12-05', time: '08:00', type: 'Assignment', completed: false },
    { id: 'tA', title: 'Local A', due: '2026-12-06', time: '09:00', type: 'Assignment', completed: false },
    { id: 'tRemote', title: 'Remote Task', due: '2026-12-10', time: '14:00', type: 'Exam', completed: false },
  ];
  manager.recordConfirmedSnapshot({ tasks: remoteTasks });
  callbacks.setTasks(remoteTasks);
  callbacks.storageSet(STORAGE_KEYS.tasks, JSON.stringify(remoteTasks));

  // Late write success for mutA must NOT regress lastConfirmed backwards to [t0, tA]
  manager.handleWriteSuccess(mutA, callbacks);
  assert.deepEqual(
    manager.getSnapshot().lastConfirmed.tasks.map((t) => t.id),
    ['t0', 'tA', 'tRemote']
  );
  assert.deepEqual(state.tasks.map((t) => t.id), ['t0', 'tA', 'tRemote']);
  assert.deepEqual(JSON.parse(store.get(STORAGE_KEYS.tasks)).map((t) => t.id), ['t0', 'tA', 'tRemote']);

  // Subsequent failed mutation mutB must roll back to remoteTasks, not mutA
  const mutB = manager.applyOptimisticUpdate(
    {
      tasks: [
        ...state.tasks,
        { id: 'tB', title: 'Rejected B', due: '2026-12-11', time: '16:00', type: 'Quiz', completed: false },
      ],
    },
    {},
    callbacks
  );
  manager.handleWriteFailure(mutB, { code: 'permission-denied' }, callbacks);
  assert.deepEqual(state.tasks.map((t) => t.id), ['t0', 'tA', 'tRemote']);
  assert.deepEqual(JSON.parse(store.get(STORAGE_KEYS.tasks)).map((t) => t.id), ['t0', 'tA', 'tRemote']);
});

test('P14 Case 4b edge: stale mutA rejection after recordConfirmedSnapshot does not clobber newer-epoch mutC', () => {
  const { manager, state, store, callbacks } = createHarness({
    tasks: [{ id: 't0', title: 'Base', due: '2026-12-05', time: '08:00', type: 'Assignment', completed: false }],
    seedStorage: true,
  });

  const mutA = manager.applyOptimisticUpdate(
    {
      tasks: [
        ...state.tasks,
        { id: 'tA', title: 'Stale A', due: '2026-12-06', time: '09:00', type: 'Assignment', completed: false },
      ],
    },
    {},
    callbacks
  );

  const remoteTasks = [
    { id: 't0', title: 'Base', due: '2026-12-05', time: '08:00', type: 'Assignment', completed: false },
    { id: 'tRemote', title: 'Remote', due: '2026-12-09', time: '11:00', type: 'Exam', completed: false },
  ];
  manager.recordConfirmedSnapshot({ tasks: remoteTasks });
  callbacks.setTasks(remoteTasks);
  callbacks.storageSet(STORAGE_KEYS.tasks, JSON.stringify(remoteTasks));

  // New mutation mutC starts in the new snapshot epoch
  const mutC = manager.applyOptimisticUpdate(
    {
      tasks: [
        ...state.tasks,
        { id: 'tC', title: 'Fresh C', due: '2026-12-12', time: '15:00', type: 'Project', completed: false },
      ],
    },
    {},
    callbacks
  );

  const resA = manager.handleWriteFailure(mutA, { code: 'permission-denied' }, callbacks);
  assert.equal(resA.rolledBack, false);
  assert.equal(resA.stale, true);
  assert.deepEqual(state.tasks.map((t) => t.id), ['t0', 'tRemote', 'tC']);
  assert.deepEqual(JSON.parse(store.get(STORAGE_KEYS.tasks)).map((t) => t.id), ['t0', 'tRemote', 'tC']);

  // If mutC fails, it rolls back cleanly to remoteTasks
  const resC = manager.handleWriteFailure(mutC, { code: 'permission-denied' }, callbacks);
  assert.equal(resC.rolledBack, true);
  assert.deepEqual(state.tasks.map((t) => t.id), ['t0', 'tRemote']);
});

test('P14 Case 3: out-of-order mutB failure before mutA success reconciles UI, localStorage, and lastConfirmed', () => {
  const { manager, state, store, callbacks } = createHarness({
    tasks: [{ id: 't0', title: 'Base', due: '2026-12-05', time: '08:00', type: 'Assignment', completed: false }],
    seedStorage: true,
  });

  const mutA = manager.applyOptimisticUpdate(
    {
      tasks: [
        ...state.tasks,
        { id: 'tA', title: 'Task A', due: '2026-12-06', time: '09:00', type: 'Assignment', completed: false },
      ],
    },
    {},
    callbacks
  );

  const mutB = manager.applyOptimisticUpdate(
    {
      tasks: [
        ...state.tasks,
        { id: 'tB', title: 'Task B', due: '2026-12-07', time: '10:00', type: 'Assignment', completed: false },
      ],
    },
    {},
    callbacks
  );

  // mutB rejects first -> rolls back UI & localStorage to [t0]
  const resB = manager.handleWriteFailure(mutB, { code: 'permission-denied' }, callbacks);
  assert.equal(resB.rolledBack, true);
  assert.deepEqual(state.tasks.map((t) => t.id), ['t0']);
  assert.deepEqual(JSON.parse(store.get(STORAGE_KEYS.tasks)).map((t) => t.id), ['t0']);

  // mutA succeeds second -> must reconcile UI & localStorage to [t0, tA] matching lastConfirmed
  manager.handleWriteSuccess(mutA, callbacks);
  assert.deepEqual(
    manager.getSnapshot().lastConfirmed.tasks.map((t) => t.id),
    ['t0', 'tA']
  );
  assert.deepEqual(state.tasks.map((t) => t.id), ['t0', 'tA']);
  assert.deepEqual(JSON.parse(store.get(STORAGE_KEYS.tasks)).map((t) => t.id), ['t0', 'tA']);
});

test('P14 Case 3 edge: mutC started after mutB rollback is not clobbered when mutA succeeds', () => {
  const { manager, state, store, callbacks } = createHarness({
    tasks: [{ id: 't0', title: 'Base', due: '2026-12-05', time: '08:00', type: 'Assignment', completed: false }],
    seedStorage: true,
  });

  const mutA = manager.applyOptimisticUpdate(
    {
      tasks: [
        ...state.tasks,
        { id: 'tA', title: 'Task A', due: '2026-12-06', time: '09:00', type: 'Assignment', completed: false },
      ],
    },
    {},
    callbacks
  );

  const mutB = manager.applyOptimisticUpdate(
    {
      tasks: [
        ...state.tasks,
        { id: 'tB', title: 'Task B', due: '2026-12-07', time: '10:00', type: 'Assignment', completed: false },
      ],
    },
    {},
    callbacks
  );

  manager.handleWriteFailure(mutB, { code: 'permission-denied' }, callbacks);
  assert.deepEqual(state.tasks.map((t) => t.id), ['t0']);

  // User starts mutC after mutB rolled back
  const mutC = manager.applyOptimisticUpdate(
    {
      tasks: [
        ...state.tasks,
        { id: 'tC', title: 'Task C', due: '2026-12-08', time: '11:00', type: 'Quiz', completed: false },
      ],
    },
    {},
    callbacks
  );
  assert.deepEqual(state.tasks.map((t) => t.id), ['t0', 'tC']);

  // mutA succeeds -> updates lastConfirmed to [t0, tA] WITHOUT clobbering mutC's live optimistic UI [t0, tC]
  manager.handleWriteSuccess(mutA, callbacks);
  assert.deepEqual(
    manager.getSnapshot().lastConfirmed.tasks.map((t) => t.id),
    ['t0', 'tA']
  );
  assert.deepEqual(state.tasks.map((t) => t.id), ['t0', 'tC']);
  assert.deepEqual(JSON.parse(store.get(STORAGE_KEYS.tasks)).map((t) => t.id), ['t0', 'tC']);

  // If mutC subsequently fails, rollback restores confirmed [t0, tA]
  manager.handleWriteFailure(mutC, { code: 'permission-denied' }, callbacks);
  assert.deepEqual(state.tasks.map((t) => t.id), ['t0', 'tA']);
  assert.deepEqual(JSON.parse(store.get(STORAGE_KEYS.tasks)).map((t) => t.id), ['t0', 'tA']);
});

test('P14 Case 3 edge: mutA fails before mutB succeeds reconciles UI and localStorage to mutB', () => {
  const { manager, state, store, callbacks } = createHarness({
    tasks: [{ id: 't0', title: 'Base', due: '2026-12-05', time: '08:00', type: 'Assignment', completed: false }],
    seedStorage: true,
  });

  const mutA = manager.applyOptimisticUpdate(
    {
      tasks: [
        ...state.tasks,
        { id: 'tA', title: 'Task A', due: '2026-12-06', time: '09:00', type: 'Assignment', completed: false },
      ],
    },
    {},
    callbacks
  );

  const mutB = manager.applyOptimisticUpdate(
    {
      tasks: [
        ...state.tasks,
        { id: 'tB', title: 'Task B', due: '2026-12-07', time: '10:00', type: 'Assignment', completed: false },
      ],
    },
    {},
    callbacks
  );

  manager.handleWriteFailure(mutA, { code: 'permission-denied' }, callbacks);
  assert.deepEqual(state.tasks.map((t) => t.id), ['t0']);

  manager.handleWriteSuccess(mutB, callbacks);
  assert.deepEqual(
    manager.getSnapshot().lastConfirmed.tasks.map((t) => t.id),
    ['t0', 'tA', 'tB']
  );
  assert.deepEqual(state.tasks.map((t) => t.id), ['t0', 'tA', 'tB']);
  assert.deepEqual(JSON.parse(store.get(STORAGE_KEYS.tasks)).map((t) => t.id), ['t0', 'tA', 'tB']);
});

test('P14 Case 3 semester reconciliation restores mutA nextActiveSemester unless user explicitly switched', () => {
  // Subcase A: user stayed on reverted fallback -> mutA success restores 'Spring 2027'
  const h1 = createHarness({
    schedules: { 'Monsoon 2026': [], 'Fall 2026': [] },
    activeSemester: 'Monsoon 2026',
    seedStorage: true,
  });

  const mutA1 = h1.manager.applyOptimisticUpdate(
    { schedules: { ...h1.state.allSchedules, 'Spring 2027': [] } },
    { prevActiveSemester: 'Monsoon 2026', nextActiveSemester: 'Spring 2027' },
    h1.callbacks
  );
  const mutB1 = h1.manager.applyOptimisticUpdate(
    { schedules: { ...h1.state.allSchedules, 'Denied Sem': [] } },
    { prevActiveSemester: 'Spring 2027', nextActiveSemester: 'Denied Sem' },
    h1.callbacks
  );

  h1.manager.handleWriteFailure(mutB1, { code: 'permission-denied' }, h1.callbacks);
  assert.equal(h1.state.activeSemester, 'Monsoon 2026');
  assert.equal(h1.store.get(STORAGE_KEYS.activeSemester), 'Monsoon 2026');

  h1.manager.handleWriteSuccess(mutA1, h1.callbacks);
  assert.equal(Object.hasOwn(h1.state.allSchedules, 'Spring 2027'), true);
  assert.equal(Object.hasOwn(JSON.parse(h1.store.get(STORAGE_KEYS.schedules)), 'Spring 2027'), true);
  assert.equal(h1.state.activeSemester, 'Spring 2027');
  assert.equal(h1.store.get(STORAGE_KEYS.activeSemester), 'Spring 2027');

  // Subcase B: user explicitly switched to existing 'Fall 2026' after mutB failed -> must NOT yank user
  const h2 = createHarness({
    schedules: { 'Monsoon 2026': [], 'Fall 2026': [] },
    activeSemester: 'Monsoon 2026',
    seedStorage: true,
  });

  const mutA2 = h2.manager.applyOptimisticUpdate(
    { schedules: { ...h2.state.allSchedules, 'Spring 2027': [] } },
    { prevActiveSemester: 'Monsoon 2026', nextActiveSemester: 'Spring 2027' },
    h2.callbacks
  );
  const mutB2 = h2.manager.applyOptimisticUpdate(
    { schedules: { ...h2.state.allSchedules, 'Denied Sem': [] } },
    { prevActiveSemester: 'Spring 2027', nextActiveSemester: 'Denied Sem' },
    h2.callbacks
  );

  h2.manager.handleWriteFailure(mutB2, { code: 'permission-denied' }, h2.callbacks);
  assert.equal(h2.state.activeSemester, 'Monsoon 2026');

  // User explicitly selects 'Fall 2026'
  h2.state.activeSemester = 'Fall 2026';
  h2.store.set(STORAGE_KEYS.activeSemester, 'Fall 2026');

  h2.manager.handleWriteSuccess(mutA2, h2.callbacks);
  assert.equal(Object.hasOwn(h2.state.allSchedules, 'Spring 2027'), true);
  assert.equal(h2.state.activeSemester, 'Fall 2026');
  assert.equal(h2.store.get(STORAGE_KEYS.activeSemester), 'Fall 2026');
});

test('P14 Case 3 interleaved reconciliation (seed 10993 / S5D) falls back activeSemester and aio-active-sem when reconciled schedules omit active semester', () => {
  // Subcase A: mutA creates GhostSem 2027, mutB fails, mutC (without GhostSem 2027, nextActiveSemester: null) + mutD fail,
  // then mutA succeeds (restoring GhostSem 2027) followed by mutC succeeding (removing GhostSem 2027).
  const h1 = createHarness({
    schedules: { 'Monsoon 2026': [] },
    activeSemester: 'Monsoon 2026',
    seedStorage: true,
  });

  const mutA = h1.manager.applyOptimisticUpdate(
    { schedules: { ...h1.state.allSchedules, 'GhostSem 2027': [] } },
    { prevActiveSemester: 'Monsoon 2026', nextActiveSemester: 'GhostSem 2027' },
    h1.callbacks
  );
  assert.equal(h1.state.activeSemester, 'GhostSem 2027');

  const mutB = h1.manager.applyOptimisticUpdate(
    { schedules: { ...h1.state.allSchedules, 'DeniedSem 2027': [] } },
    { prevActiveSemester: 'GhostSem 2027', nextActiveSemester: 'DeniedSem 2027' },
    h1.callbacks
  );

  // mutB fails -> rolls back GhostSem 2027 & DeniedSem 2027, reverts activeSemester to Monsoon 2026
  h1.manager.handleWriteFailure(mutB, { code: 'permission-denied' }, h1.callbacks);
  assert.equal(h1.state.activeSemester, 'Monsoon 2026');
  assert.equal(h1.store.get(STORAGE_KEYS.activeSemester), 'Monsoon 2026');

  // mutC modifies schedules without GhostSem 2027 and with nextActiveSemester: null
  const mutC = h1.manager.applyOptimisticUpdate(
    {
      schedules: {
        'Monsoon 2026': [{ id: 'c-1', day: 'Monday', courseName: 'CS101', startTime: '09:00', endTime: '10:00' }],
      },
    },
    { prevActiveSemester: 'Monsoon 2026', nextActiveSemester: null },
    h1.callbacks
  );

  // mutD fails -> advances rollbackEpoch and latestRollbackMutationId past mutC
  const mutD = h1.manager.applyOptimisticUpdate(
    {
      schedules: {
        ...h1.state.allSchedules,
        'TempSem 2027': [],
      },
    },
    { prevActiveSemester: 'Monsoon 2026', nextActiveSemester: 'TempSem 2027' },
    h1.callbacks
  );
  h1.manager.handleWriteFailure(mutD, { code: 'permission-denied' }, h1.callbacks);

  // mutA settles -> reconciles GhostSem 2027 into schedules and restores activeSemester to GhostSem 2027
  h1.manager.handleWriteSuccess(mutA, h1.callbacks);
  assert.equal(Object.hasOwn(h1.state.allSchedules, 'GhostSem 2027'), true);
  assert.equal(h1.state.activeSemester, 'GhostSem 2027');
  assert.equal(h1.store.get(STORAGE_KEYS.activeSemester), 'GhostSem 2027');

  // mutC settles -> reconciles schedules without GhostSem 2027; activeSemester & storage MUST NOT dangle on GhostSem 2027
  h1.manager.handleWriteSuccess(mutC, h1.callbacks);
  assert.equal(Object.hasOwn(h1.state.allSchedules, 'GhostSem 2027'), false);
  assert.equal(h1.state.activeSemester, 'Monsoon 2026');
  assert.equal(h1.store.get(STORAGE_KEYS.activeSemester), 'Monsoon 2026');
  assert.equal(Object.hasOwn(h1.state.allSchedules, h1.state.activeSemester), true);
  assert.equal(
    Object.hasOwn(
      JSON.parse(h1.store.get(STORAGE_KEYS.schedules)),
      h1.store.get(STORAGE_KEYS.activeSemester)
    ),
    true
  );

  // Subcase B: when prevActiveSemester is also absent from reconciledSchedules, falls back to first own key
  const h2 = createHarness({
    schedules: { 'Fall 2026': [] },
    activeSemester: 'Fall 2026',
    seedStorage: true,
  });

  const mutA2 = h2.manager.applyOptimisticUpdate(
    { schedules: { ...h2.state.allSchedules, 'GhostSem 2027': [] } },
    { prevActiveSemester: 'Fall 2026', nextActiveSemester: 'GhostSem 2027' },
    h2.callbacks
  );
  const mutB2 = h2.manager.applyOptimisticUpdate(
    { schedules: { ...h2.state.allSchedules, 'DeniedSem 2027': [] } },
    { prevActiveSemester: 'GhostSem 2027', nextActiveSemester: 'DeniedSem 2027' },
    h2.callbacks
  );
  h2.manager.handleWriteFailure(mutB2, { code: 'permission-denied' }, h2.callbacks);

  const mutC2 = h2.manager.applyOptimisticUpdate(
    { schedules: { 'Winter 2027': [] } },
    { prevActiveSemester: 'DeletedPrevSem 2026', nextActiveSemester: null },
    h2.callbacks
  );
  const mutD2 = h2.manager.applyOptimisticUpdate(
    { schedules: { ...h2.state.allSchedules, 'TempSem 2027': [] } },
    { prevActiveSemester: 'Fall 2026', nextActiveSemester: 'TempSem 2027' },
    h2.callbacks
  );
  h2.manager.handleWriteFailure(mutD2, { code: 'permission-denied' }, h2.callbacks);

  h2.manager.handleWriteSuccess(mutA2, h2.callbacks);
  assert.equal(h2.state.activeSemester, 'GhostSem 2027');

  h2.manager.handleWriteSuccess(mutC2, h2.callbacks);
  assert.equal(h2.state.activeSemester, 'Winter 2027');
  assert.equal(h2.store.get(STORAGE_KEYS.activeSemester), 'Winter 2027');
  assert.equal(Object.hasOwn(h2.state.allSchedules, h2.state.activeSemester), true);
});
