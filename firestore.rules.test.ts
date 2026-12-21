import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import firebase from 'firebase/compat/app';
import 'firebase/compat/firestore';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const deleteField = () => firebase.firestore.FieldValue.delete();

export async function runRulesTests(testEnv: any) {
  const unauthedDb = testEnv.unauthenticatedContext().firestore();
  const aliceDb = testEnv.authenticatedContext('user_1').firestore();
  const bobDb = testEnv.authenticatedContext('user_2').firestore();

  const validPayload = {
    schedules: { 'Monsoon 2026': [] },
    tasks: [],
    notifSettings: {
      classNotifs: true,
      classLeadTime: '10',
      taskNotifs: true,
      taskLeadTime: '60',
      taskRepeatFrequency: 'daily',
      vibrateEnabled: true
    }
  };

  // 1. Unauthenticated write denied
  await assertFails(unauthedDb.collection('users').doc('user_1').set(validPayload));

  // 2. Unauthenticated read denied
  await assertFails(unauthedDb.collection('users').doc('user_1').get());

  // 3. Cross-user write denied
  await assertFails(bobDb.collection('users').doc('user_1').set(validPayload));

  // 4. Shadow field on create denied
  await assertFails(aliceDb.collection('users').doc('user_1').set({ ...validPayload, isAdmin: true }));

  // 5. Valid create succeeds
  await assertSucceeds(aliceDb.collection('users').doc('user_1').set(validPayload));

  // 6. Shadow field on update denied
  await assertFails(aliceDb.collection('users').doc('user_1').update({ role: 'admin' }));

  // 7. Type poisoning on schedules denied
  await assertFails(aliceDb.collection('users').doc('user_1').update({ schedules: 'bad' }));

  // 8. Type poisoning on tasks denied
  await assertFails(aliceDb.collection('users').doc('user_1').update({ tasks: 'bad' }));

  // 9. Type poisoning on notifSettings denied
  await assertFails(aliceDb.collection('users').doc('user_1').update({ notifSettings: 'bad' }));

  // 10. Cross-user read denied
  await assertFails(bobDb.collection('users').doc('user_1').get());
}

const PROJECT_ID = 'aio-calender-mk2';
const NAMED_DB_ID = 'ai-studio-aiocalender-62e59b5f-324d-498b-8697-7b3619f93095';

const BASE_NOTIF_SETTINGS = {
  classNotifs: true,
  classLeadTime: '10',
  taskNotifs: true,
  taskLeadTime: '60',
  taskRepeatFrequency: 'daily',
  vibrateEnabled: true
};

function buildRealisticWorkspace(semesterCount: number, classesPerSem: number, taskCount: number) {
  const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const schedules: Record<string, any[]> = {};
  for (let s = 0; s < semesterCount; s++) {
    const semKey = `Sem_${String(s + 1).padStart(2, '0')}_2026`;
    const list: any[] = [];
    for (let c = 0; c < classesPerSem; c++) {
      list.push({
        id: s * 100 + c + 1,
        day: days[c % days.length],
        courseCode: `CS${100 + c}`,
        courseName: `Course ${c + 1} Semester ${s + 1}`,
        section: 'A',
        startTime: `${String(8 + (c % 8)).padStart(2, '0')}:00`,
        endTime: `${String(9 + (c % 8)).padStart(2, '0')}:00`,
        building: 'Block-A',
        room: `10${c % 10}`
      });
    }
    schedules[semKey] = list;
  }

  const tasks: any[] = [];
  for (let t = 0; t < taskCount; t++) {
    tasks.push({
      id: t + 1,
      title: `Stress Task #${t + 1}`,
      due: '2026-12-15',
      time: '23:59',
      location: 'LMS Portal',
      type: t % 2 === 0 ? 'Assignment' : 'Quiz',
      completed: t % 5 === 0
    });
  }

  return {
    schedules,
    tasks,
    notifSettings: { ...BASE_NOTIF_SETTINGS }
  };
}

function buildAppInitialPayload(uid: string, email: string, photoURL: string, displayName = 'Devesh Chavda') {
  return {
    email,
    displayName,
    photoURL,
    uid,
    schedules: { 'Monsoon 2026': [] },
    tasks: [],
    notifSettings: { ...BASE_NOTIF_SETTINGS },
    updatedAt: '2026-11-26T14:00:00.000Z'
  };
}

function buildNestedObject(depth: number): Record<string, any> {
  let curr: Record<string, any> = { leaf: 'bloat' };
  for (let i = 1; i < depth; i++) {
    curr = { nested: curr };
  }
  return curr;
}

function buildE06MetadataPayload(): Record<string, string> {
  const chunk = 'b'.repeat(98_000);
  const metadata: Record<string, string> = {};
  for (let i = 0; i < 9; i++) {
    metadata[`blob_${i}`] = chunk;
  }
  return metadata;
}

export async function runExtendedRulesTests(testEnv: any) {
  let passed = 0;
  const pass = () => {
    passed += 1;
  };

  await testEnv.clearFirestore();

  const unauthedDb = testEnv.unauthenticatedContext().firestore();
  const aliceDb = testEnv.authenticatedContext('alice_uid-1', { email: 'Deveshchavda207@gmail.com' }).firestore();
  const bobDb = testEnv.authenticatedContext('bob_uid-2', { email: 'bob@example.com' }).firestore();

  // 1. App.jsx exact initial create + saveUserFields merge update allowed
  const aliceInit = buildAppInitialPayload('alice_uid-1', 'Deveshchavda207@gmail.com', 'https://lh3.googleusercontent.com/a/avatar');
  await assertSucceeds(aliceDb.collection('users').doc('alice_uid-1').set(aliceInit, { merge: true }));
  pass();

  await assertSucceeds(
    aliceDb.collection('users').doc('alice_uid-1').set(
      {
        schedules: { 'Monsoon 2026': [{ id: 1, day: 'Monday', courseCode: 'CS101', startTime: '09:00', endTime: '10:00' }] },
        updatedAt: '2026-11-26T14:05:00.000Z'
      },
      { merge: true }
    )
  );
  pass();

  // 2. Owner read allowed; collection list denied (auth & unauth)
  await assertSucceeds(aliceDb.collection('users').doc('alice_uid-1').get());
  pass();
  await assertFails(aliceDb.collection('users').get());
  pass();
  await assertFails(unauthedDb.collection('users').get());
  pass();

  // 3. Delete isolation: unauth & cross-user denied, owner allowed
  await assertFails(unauthedDb.collection('users').doc('alice_uid-1').delete());
  pass();
  await assertFails(bobDb.collection('users').doc('alice_uid-1').delete());
  pass();
  await assertSucceeds(aliceDb.collection('users').doc('alice_uid-1').delete());
  pass();

  // 4. P20 userId validation: exact 128-char [a-zA-Z0-9_-] accepted (create/read/merge-update), >128 chars denied & regex invalid chars denied
  const uid128 = `Max_Uid-09${'u'.repeat(118)}`;
  assert.equal(uid128.length, 128);
  const uid128Db = testEnv.authenticatedContext(uid128, { email: 'Deveshchavda207@gmail.com' }).firestore();
  await assertSucceeds(
    uid128Db.collection('users').doc(uid128).set(
      buildAppInitialPayload(uid128, 'Deveshchavda207@gmail.com', 'https://lh3.googleusercontent.com/a/uid128')
    )
  );
  pass();
  const uid128Snap = await assertSucceeds(uid128Db.collection('users').doc(uid128).get());
  assert.equal(uid128Snap.exists, true);
  pass();
  await assertSucceeds(
    uid128Db.collection('users').doc(uid128).set(
      { tasks: [{ id: 1, title: 'Max UID task' }], updatedAt: '2026-11-26T14:20:00.000Z' },
      { merge: true }
    )
  );
  pass();

  const longUid = 'u'.repeat(129);
  const longUidDb = testEnv.authenticatedContext(longUid).firestore();
  await assertFails(longUidDb.collection('users').doc(longUid).set({ schedules: {} }));
  pass();

  const badCharUid = 'invalid$id!with@spaces';
  const badCharDb = testEnv.authenticatedContext(badCharUid).firestore();
  await assertFails(badCharDb.collection('users').doc(badCharUid).set({ schedules: {} }));
  pass();

  // 5. P12 uid spoofing, non-string uid, uid mutation, deleteField/null, C03 legacy backfill, and C05 full-overwrite uid-stripping
  await assertFails(
    aliceDb.collection('users').doc('alice_uid-1').set({ ...aliceInit, uid: 'bob_uid-2' })
  );
  pass();
  await assertFails(
    aliceDb.collection('users').doc('alice_uid-1').set({ ...aliceInit, uid: 12345 })
  );
  pass();
  await assertSucceeds(aliceDb.collection('users').doc('alice_uid-1').set(aliceInit));
  pass();
  await assertFails(aliceDb.collection('users').doc('alice_uid-1').update({ uid: 'bob_uid-2' }));
  pass();
  await assertFails(aliceDb.collection('users').doc('alice_uid-1').update({ uid: deleteField() }));
  pass();
  await assertFails(
    aliceDb.collection('users').doc('alice_uid-1').set({ uid: deleteField() }, { merge: true })
  );
  pass();
  await assertFails(aliceDb.collection('users').doc('alice_uid-1').update({ uid: null }));
  pass();
  // Full overwrite omitting uid must fail when doc already has uid (C05 / P12)
  await assertFails(
    aliceDb.collection('users').doc('alice_uid-1').set({
      schedules: { 'Monsoon 2026': [] },
      tasks: [],
      notifSettings: { ...BASE_NOTIF_SETTINGS },
      updatedAt: '2026-11-26T14:10:00.000Z'
    })
  );
  pass();

  // C03: Legacy / cold-start doc created without uid (saveUserFields merge update -> safe owner backfill -> subsequent strip denied)
  const legacyDb = testEnv.authenticatedContext('legacy_uid-1', { email: 'Deveshchavda207@gmail.com' }).firestore();
  await assertSucceeds(
    legacyDb.collection('users').doc('legacy_uid-1').set({
      schedules: { 'Monsoon 2026': [] },
      tasks: [],
      updatedAt: '2026-11-26T08:00:00.000Z'
    })
  );
  pass();
  await assertSucceeds(
    legacyDb.collection('users').doc('legacy_uid-1').set(
      { tasks: [{ id: 1, title: 'Offline first task' }], updatedAt: '2026-11-26T08:05:00.000Z' },
      { merge: true }
    )
  );
  pass();
  await assertFails(
    legacyDb.collection('users').doc('legacy_uid-1').set({ uid: 'bob_uid-2' }, { merge: true })
  );
  pass();
  await assertFails(
    legacyDb.collection('users').doc('legacy_uid-1').update({ uid: 12345 })
  );
  pass();
  await assertFails(
    legacyDb.collection('users').doc('legacy_uid-1').update({ uid: null })
  );
  pass();
  await assertSucceeds(
    legacyDb.collection('users').doc('legacy_uid-1').set({ uid: 'legacy_uid-1' }, { merge: true })
  );
  pass();
  await assertFails(
    legacyDb.collection('users').doc('legacy_uid-1').set({
      schedules: { 'Monsoon 2026': [] },
      tasks: [],
      updatedAt: '2026-11-26T08:10:00.000Z'
    })
  );
  pass();

  // 6. P12 createdAt immutability (ISO string + Timestamp/Date), positive full-overwrite control, deleteField, type-swap, retroactive injection
  const createdDocDb = testEnv.authenticatedContext('created_uid-1', { email: 'Deveshchavda207@gmail.com' }).firestore();
  await assertSucceeds(
    createdDocDb.collection('users').doc('created_uid-1').set({
      uid: 'created_uid-1',
      schedules: {},
      createdAt: '2026-11-26T10:00:00.000Z'
    })
  );
  pass();
  await assertSucceeds(
    createdDocDb.collection('users').doc('created_uid-1').set(
      { tasks: [], updatedAt: '2026-11-26T10:05:00.000Z' },
      { merge: true }
    )
  );
  pass();
  // Positive control: full-overwrite set (without merge) preserving exact uid + ISO createdAt succeeds
  await assertSucceeds(
    createdDocDb.collection('users').doc('created_uid-1').set({
      uid: 'created_uid-1',
      createdAt: '2026-11-26T10:00:00.000Z',
      schedules: { 'Winter 2027': [] },
      tasks: [],
      updatedAt: '2026-11-26T10:10:00.000Z'
    })
  );
  pass();
  await assertFails(
    createdDocDb.collection('users').doc('created_uid-1').update({ createdAt: '2027-01-01T00:00:00.000Z' })
  );
  pass();
  await assertFails(
    createdDocDb.collection('users').doc('created_uid-1').set(
      { createdAt: '2027-01-01T00:00:00.000Z' },
      { merge: true }
    )
  );
  pass();
  await assertFails(
    createdDocDb.collection('users').doc('created_uid-1').update({ createdAt: deleteField() })
  );
  pass();
  await assertFails(
    createdDocDb.collection('users').doc('created_uid-1').update({ createdAt: null })
  );
  pass();
  // Type-swap ISO string -> Timestamp/Date for the same instant must fail
  await assertFails(
    createdDocDb.collection('users').doc('created_uid-1').update({
      createdAt: new Date('2026-11-26T10:00:00.000Z')
    })
  );
  pass();
  await assertFails(
    createdDocDb.collection('users').doc('created_uid-1').set({
      uid: 'created_uid-1',
      schedules: {},
      tasks: []
    })
  );
  pass();
  // Cannot retroactively inject createdAt on update (via update or merge set) when absent on create
  await assertFails(
    aliceDb.collection('users').doc('alice_uid-1').update({ createdAt: '2026-11-26T10:00:00.000Z' })
  );
  pass();
  await assertFails(
    aliceDb.collection('users').doc('alice_uid-1').set(
      { createdAt: '2026-11-26T10:00:00.000Z' },
      { merge: true }
    )
  );
  pass();
  await assertFails(
    aliceDb.collection('users').doc('alice_uid-1').update({ createdAt: new Date('2026-11-26T10:00:00.000Z') })
  );
  pass();
  // Timestamp/Date createdAt allowed on create, preserved on merge/full overwrite, and immutable against mutation/strip/deleteField/type-swap
  const tsDb = testEnv.authenticatedContext('ts_uid-1').firestore();
  const tsCreatedDate = new Date('2026-11-26T12:00:00.000Z');
  await assertSucceeds(
    tsDb.collection('users').doc('ts_uid-1').set({
      uid: 'ts_uid-1',
      createdAt: tsCreatedDate,
      schedules: {}
    })
  );
  pass();
  await assertSucceeds(
    tsDb.collection('users').doc('ts_uid-1').set({ tasks: [] }, { merge: true })
  );
  pass();
  // Positive control: full-overwrite set (without merge) preserving exact uid + Date/Timestamp createdAt succeeds
  await assertSucceeds(
    tsDb.collection('users').doc('ts_uid-1').set({
      uid: 'ts_uid-1',
      createdAt: tsCreatedDate,
      schedules: { 'Monsoon 2026': [] },
      tasks: []
    })
  );
  pass();
  await assertFails(
    tsDb.collection('users').doc('ts_uid-1').update({ createdAt: new Date('2027-01-01T00:00:00.000Z') })
  );
  pass();
  await assertFails(
    tsDb.collection('users').doc('ts_uid-1').set(
      { createdAt: new Date('2027-01-01T00:00:00.000Z') },
      { merge: true }
    )
  );
  pass();
  await assertFails(
    tsDb.collection('users').doc('ts_uid-1').set({
      uid: 'ts_uid-1',
      schedules: {}
    })
  );
  pass();
  await assertFails(
    tsDb.collection('users').doc('ts_uid-1').update({ createdAt: deleteField() })
  );
  pass();
  await assertFails(
    tsDb.collection('users').doc('ts_uid-1').update({ createdAt: null })
  );
  pass();
  // Type-swap Timestamp/Date -> ISO string for the same instant must fail
  await assertFails(
    tsDb.collection('users').doc('ts_uid-1').update({ createdAt: '2026-11-26T12:00:00.000Z' })
  );
  pass();

  // 7. P09 notifSettings strict 6-key schema, types, enums, {}, legacy missing vibrateEnabled
  await assertSucceeds(aliceDb.collection('users').doc('alice_uid-1').update({ notifSettings: {} }));
  pass();
  await assertSucceeds(
    aliceDb.collection('users').doc('alice_uid-1').update({
      notifSettings: {
        classNotifs: false,
        classLeadTime: '45',
        taskNotifs: true,
        taskLeadTime: '10080',
        taskRepeatFrequency: 'hourly'
      }
    })
  );
  pass();
  await assertFails(
    aliceDb.collection('users').doc('alice_uid-1').update({
      notifSettings: { ...BASE_NOTIF_SETTINGS, extraKey: true }
    })
  );
  pass();
  await assertFails(
    aliceDb.collection('users').doc('alice_uid-1').update({
      notifSettings: { ...BASE_NOTIF_SETTINGS, classNotifs: 'true' }
    })
  );
  pass();
  await assertFails(
    aliceDb.collection('users').doc('alice_uid-1').update({
      notifSettings: { ...BASE_NOTIF_SETTINGS, vibrateEnabled: 1 }
    })
  );
  pass();
  await assertFails(
    aliceDb.collection('users').doc('alice_uid-1').update({
      notifSettings: { ...BASE_NOTIF_SETTINGS, classLeadTime: '999' }
    })
  );
  pass();
  await assertFails(
    aliceDb.collection('users').doc('alice_uid-1').update({
      notifSettings: { ...BASE_NOTIF_SETTINGS, taskLeadTime: '999' }
    })
  );
  pass();
  await assertFails(
    aliceDb.collection('users').doc('alice_uid-1').update({
      notifSettings: { ...BASE_NOTIF_SETTINGS, taskRepeatFrequency: 'yearly' }
    })
  );
  pass();

  // 8. P09 unused maps and fields rejected
  const unusedFields: Record<string, any> = {
    metadata: { bloat: 'x' },
    settings: { a: 1 },
    preferences: { b: 2 },
    activeSemester: 'Monsoon 2026',
    theme: 'dark',
    status: 'active',
    lastLogin: '2026-11-26T00:00:00Z',
    name: 'Alice',
    id: 'alice_uid-1'
  };
  for (const [k, v] of Object.entries(unusedFields)) {
    await assertFails(aliceDb.collection('users').doc('alice_uid-1').update({ [k]: v }));
    pass();
  }

  // 9. P22 email claim & photoURL scheme validation
  await assertFails(
    aliceDb.collection('users').doc('alice_uid-1').update({ email: 'spoofed-admin@google.com' })
  );
  pass();
  await assertSucceeds(
    aliceDb.collection('users').doc('alice_uid-1').update({ email: '' })
  );
  pass();
  await assertSucceeds(
    aliceDb.collection('users').doc('alice_uid-1').update({ email: 'Deveshchavda207@gmail.com' })
  );
  pass();
  await assertFails(
    aliceDb.collection('users').doc('alice_uid-1').update({ photoURL: 'javascript:alert(1)' })
  );
  pass();
  await assertFails(
    aliceDb.collection('users').doc('alice_uid-1').update({ photoURL: 'http://insecure.example/a.png' })
  );
  pass();
  await assertSucceeds(
    aliceDb.collection('users').doc('alice_uid-1').update({ photoURL: '' })
  );
  pass();
  await assertSucceeds(
    aliceDb.collection('users').doc('alice_uid-1').update({ photoURL: 'https://lh3.googleusercontent.com/a/valid' })
  );
  pass();

  // P22 create-path spoofed email (with claim present) & omitted email claim parity (create + update)
  const spoofCreateDb = testEnv.authenticatedContext('p22_spoof_create-1', { email: 'Deveshchavda207@gmail.com' }).firestore();
  await assertFails(
    spoofCreateDb.collection('users').doc('p22_spoof_create-1').set({
      schedules: {},
      email: 'spoofed-admin@google.com'
    })
  );
  pass();

  const noEmailDb = testEnv.authenticatedContext('no_email_uid-1').firestore();
  await assertFails(
    noEmailDb.collection('users').doc('no_email_uid-1').set({
      schedules: {},
      email: 'spoofed-no-claim@google.com'
    })
  );
  pass();
  await assertFails(
    noEmailDb.collection('users').doc('no_email_uid-1').set({
      schedules: {},
      photoURL: 'http://insecure.example/a.png'
    })
  );
  pass();
  await assertFails(
    noEmailDb.collection('users').doc('no_email_uid-1').set({
      schedules: {},
      photoURL: 'javascript:alert(1)'
    })
  );
  pass();
  await assertSucceeds(
    noEmailDb.collection('users').doc('no_email_uid-1').set({
      schedules: {},
      email: '',
      photoURL: ''
    })
  );
  pass();
  await assertFails(
    noEmailDb.collection('users').doc('no_email_uid-1').update({ email: 'spoofed-no-claim@google.com' })
  );
  pass();
  await assertSucceeds(
    noEmailDb.collection('users').doc('no_email_uid-1').update({ email: '' })
  );
  pass();

  // 10. Top-level bounds: schedules (30/31), tasks (500/501), email (254/255), displayName (100/101), photoURL (2048/2049)
  const sched30: Record<string, any[]> = {};
  for (let i = 0; i < 30; i++) sched30[`Sem_${i}`] = [];
  await assertSucceeds(aliceDb.collection('users').doc('alice_uid-1').update({ schedules: sched30 }));
  pass();
  const sched31 = { ...sched30, Sem_30: [] };
  await assertFails(aliceDb.collection('users').doc('alice_uid-1').update({ schedules: sched31 }));
  pass();

  const tasks500 = Array.from({ length: 500 }, (_, i) => ({ id: i, title: `T${i}` }));
  await assertSucceeds(aliceDb.collection('users').doc('alice_uid-1').update({ tasks: tasks500 }));
  pass();
  const tasks501 = [...tasks500, { id: 500, title: 'T500' }];
  await assertFails(aliceDb.collection('users').doc('alice_uid-1').update({ tasks: tasks501 }));
  pass();

  const email254 = `${'a'.repeat(242)}@example.com`;
  assert.equal(email254.length, 254);
  const email254Db = testEnv.authenticatedContext('email254_uid', { email: email254 }).firestore();
  await assertSucceeds(email254Db.collection('users').doc('email254_uid').set({ email: email254 }));
  pass();
  const email255 = `${'a'.repeat(243)}@example.com`;
  assert.equal(email255.length, 255);
  const email255Db = testEnv.authenticatedContext('email255_uid', { email: email255 }).firestore();
  await assertFails(email255Db.collection('users').doc('email255_uid').set({ email: email255 }));
  pass();

  await assertSucceeds(aliceDb.collection('users').doc('alice_uid-1').update({ displayName: 'x'.repeat(100) }));
  pass();
  await assertFails(aliceDb.collection('users').doc('alice_uid-1').update({ displayName: 'x'.repeat(101) }));
  pass();

  const photo2048 = 'https://example.com/' + 'p'.repeat(2048 - 'https://example.com/'.length);
  assert.equal(photo2048.length, 2048);
  await assertSucceeds(aliceDb.collection('users').doc('alice_uid-1').update({ photoURL: photo2048 }));
  pass();
  await assertFails(aliceDb.collection('users').doc('alice_uid-1').update({ photoURL: photo2048 + 'p' }));
  pass();

  // 11. Realistic max-size stress write + read: 30 semesters x 12 classes (360 classes) + 500 tasks
  const stressPayload = {
    ...buildAppInitialPayload('stress_uid-1', 'Deveshchavda207@gmail.com', 'https://lh3.googleusercontent.com/a/stress'),
    ...buildRealisticWorkspace(30, 12, 500)
  };
  const stressDb = testEnv.authenticatedContext('stress_uid-1', { email: 'Deveshchavda207@gmail.com' }).firestore();
  await assertSucceeds(stressDb.collection('users').doc('stress_uid-1').set(stressPayload));
  const stressSnap = await assertSucceeds(stressDb.collection('users').doc('stress_uid-1').get());
  assert.equal(stressSnap.exists, true);
  assert.equal(Object.keys(stressSnap.data().schedules).length, 30);
  assert.equal(stressSnap.data().tasks.length, 500);
  pass();

  // 12. P09 additional boundaries & type-juggling checks (updatedAt, createdAt on create, notifSettings, profile fields, E06 ~882 KiB)
  // 12a. updatedAt: 50-char allowed, 51-char denied, non-string 123 denied
  await assertSucceeds(aliceDb.collection('users').doc('alice_uid-1').update({ updatedAt: 'u'.repeat(50) }));
  pass();
  await assertFails(aliceDb.collection('users').doc('alice_uid-1').update({ updatedAt: 'u'.repeat(51) }));
  pass();
  await assertFails(aliceDb.collection('users').doc('alice_uid-1').update({ updatedAt: 123 }));
  pass();

  // 12b. createdAt on create: invalid string, non-string 123, >50-char ISO string denied
  const badCreatedDb = testEnv.authenticatedContext('bad_created-1').firestore();
  await assertFails(badCreatedDb.collection('users').doc('bad_created-1').set({ schedules: {}, createdAt: 'not-a-date' }));
  pass();
  await assertFails(badCreatedDb.collection('users').doc('bad_created-1').set({ schedules: {}, createdAt: 123 }));
  pass();
  const longIsoCreatedAt = `2026-11-26T10:00:00.${'0'.repeat(30)}Z`;
  assert.equal(longIsoCreatedAt.length, 51);
  await assertFails(badCreatedDb.collection('users').doc('bad_created-1').set({ schedules: {}, createdAt: longIsoCreatedAt }));
  pass();

  // 12c. notifSettings: [] & null on create, numeric type juggling, and depth-18 nested object denied
  const badNotifCreateDb = testEnv.authenticatedContext('bad_notif_create-1').firestore();
  await assertFails(badNotifCreateDb.collection('users').doc('bad_notif_create-1').set({ schedules: {}, tasks: [], notifSettings: [] }));
  pass();
  await assertFails(badNotifCreateDb.collection('users').doc('bad_notif_create-1').set({ schedules: {}, tasks: [], notifSettings: null }));
  pass();
  const numericJugglingPayloads = [
    { ...BASE_NOTIF_SETTINGS, classLeadTime: 10 },
    { ...BASE_NOTIF_SETTINGS, taskLeadTime: 60 },
    { ...BASE_NOTIF_SETTINGS, taskRepeatFrequency: 123 },
    { ...BASE_NOTIF_SETTINGS, taskNotifs: 1 },
    { ...BASE_NOTIF_SETTINGS, classNotifs: 0 }
  ];
  for (const ns of numericJugglingPayloads) {
    await assertFails(aliceDb.collection('users').doc('alice_uid-1').update({ notifSettings: ns }));
    pass();
  }
  await assertFails(
    aliceDb.collection('users').doc('alice_uid-1').update({
      notifSettings: { ...BASE_NOTIF_SETTINGS, bloat: buildNestedObject(18) }
    })
  );
  pass();
  await assertFails(
    badNotifCreateDb.collection('users').doc('bad_notif_create-1').set({
      schedules: {},
      notifSettings: { bloat: buildNestedObject(18) }
    })
  );
  pass();

  // 12d. Non-string profile fields denied
  await assertFails(aliceDb.collection('users').doc('alice_uid-1').update({ displayName: 123 }));
  pass();
  await assertFails(aliceDb.collection('users').doc('alice_uid-1').update({ email: 123 }));
  pass();
  await assertFails(aliceDb.collection('users').doc('alice_uid-1').update({ photoURL: 123 }));
  pass();

  // 12e. E06 ~882 KiB payload in metadata + unused maps on create denied
  const e06Db = testEnv.authenticatedContext('e06_bloat-1').firestore();
  await assertFails(
    e06Db.collection('users').doc('e06_bloat-1').set({
      schedules: {},
      tasks: [],
      metadata: buildE06MetadataPayload()
    })
  );
  pass();
  for (const unusedMap of ['metadata', 'settings', 'preferences']) {
    await assertFails(
      e06Db.collection('users').doc('e06_bloat-1').set({
        schedules: {},
        [unusedMap]: { bloat: 'create-denied' }
      })
    );
    pass();
  }

  return passed;
}

function base64Url(input: unknown) {
  const str = typeof input === 'string' ? input : JSON.stringify(input);
  return Buffer.from(str, 'utf8').toString('base64url');
}

function makeEmulatorJwt(uid: string, email?: string) {
  const now = Math.floor(Date.now() / 1000);
  const payload: Record<string, unknown> = {
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    auth_time: now,
    user_id: uid,
    sub: uid,
    iat: now,
    exp: now + 3600,
    firebase: {
      identities: {},
      sign_in_provider: 'google.com'
    }
  };
  if (email !== undefined) {
    payload.email = email;
    payload.email_verified = true;
  }
  return `${base64Url({ alg: 'none', typ: 'JWT' })}.${base64Url(payload)}.`;
}

function toFirestoreValue(val: unknown): any {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (val instanceof Date) return { timestampValue: val.toISOString() };
  if (Array.isArray(val)) return { arrayValue: { values: val.map(toFirestoreValue) } };
  if (typeof val === 'object') return { mapValue: { fields: toFirestoreFields(val as Record<string, unknown>) } };
  throw new Error(`Unsupported value type: ${typeof val}`);
}

function toFirestoreFields(obj: Record<string, unknown>) {
  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    fields[k] = toFirestoreValue(v);
  }
  return fields;
}

async function restRequest(
  baseUrl: string,
  method: string,
  relPath: string,
  token: string | null,
  body?: unknown
) {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${relPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, ok: res.ok, json };
}

function assertAllowed(res: { status: number; json: any }, label: string) {
  assert.equal(res.status, 200, `${label}: expected HTTP 200, got ${res.status} (${JSON.stringify(res.json)})`);
}

function assertDenied(res: { status: number; json: any }, label: string) {
  assert.equal(res.status, 403, `${label}: expected HTTP 403 PERMISSION_DENIED, got ${res.status} (${JSON.stringify(res.json)})`);
}

export async function runNamedDbRulesTests({ host, port }: { host: string; port: number }) {
  let passed = 0;
  const pass = () => {
    passed += 1;
  };

  const baseUrl = `http://${host}:${port}/v1/projects/${PROJECT_ID}/databases/${NAMED_DB_ID}/documents`;
  const aliceUid = 'alice_named-1';
  const bobUid = 'bob_named-2';
  const aliceJwt = makeEmulatorJwt(aliceUid, 'Deveshchavda207@gmail.com');
  const bobJwt = makeEmulatorJwt(bobUid, 'bob@example.com');

  const aliceInit = buildAppInitialPayload(aliceUid, 'Deveshchavda207@gmail.com', 'https://lh3.googleusercontent.com/a/named');

  // 1. Unauth & cross-user create/read/update/delete + collection list denied
  assertDenied(
    await restRequest(baseUrl, 'POST', `/users?documentId=${aliceUid}`, null, { fields: toFirestoreFields(aliceInit) }),
    'namedDB unauth create'
  );
  pass();
  assertDenied(await restRequest(baseUrl, 'GET', `/users/${aliceUid}`, null), 'namedDB unauth read');
  pass();
  assertDenied(await restRequest(baseUrl, 'GET', '/users', null), 'namedDB unauth list');
  pass();
  assertDenied(await restRequest(baseUrl, 'GET', '/users', aliceJwt), 'namedDB auth list');
  pass();
  assertDenied(
    await restRequest(baseUrl, 'POST', `/users?documentId=${aliceUid}`, bobJwt, { fields: toFirestoreFields(aliceInit) }),
    'namedDB cross-user create'
  );
  pass();

  // 2. Owner create + merge update + owner read
  assertAllowed(
    await restRequest(baseUrl, 'POST', `/users?documentId=${aliceUid}`, aliceJwt, { fields: toFirestoreFields(aliceInit) }),
    'namedDB owner create'
  );
  pass();
  assertAllowed(await restRequest(baseUrl, 'GET', `/users/${aliceUid}`, aliceJwt), 'namedDB owner read');
  pass();
  assertDenied(await restRequest(baseUrl, 'GET', `/users/${aliceUid}`, bobJwt), 'namedDB cross-user read');
  pass();
  assertAllowed(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${aliceUid}?currentDocument.exists=true&updateMask.fieldPaths=tasks&updateMask.fieldPaths=updatedAt`,
      aliceJwt,
      { fields: toFirestoreFields({ tasks: [{ id: 1, title: 'NamedDB task' }], updatedAt: '2026-11-26T14:15:00.000Z' }) }
    ),
    'namedDB merge update'
  );
  pass();

  // 3. P20 userId exact 128-char [a-zA-Z0-9_-] acceptance (create/read/merge-update), > 128 chars and regex rejection
  const uid128Named = `Named_Max-09${'n'.repeat(116)}`;
  assert.equal(uid128Named.length, 128);
  const uid128NamedJwt = makeEmulatorJwt(uid128Named, 'Deveshchavda207@gmail.com');
  const uid128Init = buildAppInitialPayload(uid128Named, 'Deveshchavda207@gmail.com', 'https://lh3.googleusercontent.com/a/named128');
  assertAllowed(
    await restRequest(baseUrl, 'POST', `/users?documentId=${uid128Named}`, uid128NamedJwt, { fields: toFirestoreFields(uid128Init) }),
    'namedDB userId exact 128 create'
  );
  pass();
  assertAllowed(
    await restRequest(baseUrl, 'GET', `/users/${uid128Named}`, uid128NamedJwt),
    'namedDB userId exact 128 read'
  );
  pass();
  assertAllowed(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${uid128Named}?currentDocument.exists=true&updateMask.fieldPaths=tasks&updateMask.fieldPaths=updatedAt`,
      uid128NamedJwt,
      { fields: toFirestoreFields({ tasks: [{ id: 1, title: 'Named max UID task' }], updatedAt: '2026-11-26T14:25:00.000Z' }) }
    ),
    'namedDB userId exact 128 merge update'
  );
  pass();

  const longUid = 'n'.repeat(129);
  assertDenied(
    await restRequest(baseUrl, 'POST', `/users?documentId=${longUid}`, makeEmulatorJwt(longUid), { fields: toFirestoreFields({ schedules: {} }) }),
    'namedDB userId > 128'
  );
  pass();
  const badUid = 'invalid$id!with@spaces';
  assertDenied(
    await restRequest(
      baseUrl,
      'POST',
      `/users?documentId=${encodeURIComponent(badUid)}`,
      makeEmulatorJwt(badUid),
      { fields: toFirestoreFields({ schedules: {} }) }
    ),
    'namedDB userId regex'
  );
  pass();

  // 4. P12 uid spoofing on create, uid mutation, REST delete/null, C03 legacy backfill, C05 full-overwrite uid stripping, and createdAt immutability (ISO + Timestamp)
  const spoofUid = 'named_spoof-1';
  const spoofJwt = makeEmulatorJwt(spoofUid, 'Deveshchavda207@gmail.com');
  assertDenied(
    await restRequest(baseUrl, 'POST', `/users?documentId=${spoofUid}`, spoofJwt, {
      fields: toFirestoreFields({ ...buildAppInitialPayload(bobUid, 'Deveshchavda207@gmail.com', ''), uid: bobUid })
    }),
    'namedDB create with spoofed uid'
  );
  pass();
  assertDenied(
    await restRequest(baseUrl, 'POST', `/users?documentId=${spoofUid}`, spoofJwt, {
      fields: toFirestoreFields({ schedules: {}, uid: 12345 })
    }),
    'namedDB create with non-string uid'
  );
  pass();

  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${aliceUid}?currentDocument.exists=true`,
      aliceJwt,
      { fields: toFirestoreFields({ schedules: {}, tasks: [], notifSettings: { ...BASE_NOTIF_SETTINGS } }) }
    ),
    'namedDB uid stripping overwrite'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${aliceUid}?currentDocument.exists=true&updateMask.fieldPaths=uid`,
      aliceJwt,
      { fields: toFirestoreFields({ uid: bobUid }) }
    ),
    'namedDB uid mutation'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${aliceUid}?currentDocument.exists=true&updateMask.fieldPaths=uid`,
      aliceJwt,
      { fields: {} }
    ),
    'namedDB uid REST field deletion'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${aliceUid}?currentDocument.exists=true&updateMask.fieldPaths=uid`,
      aliceJwt,
      { fields: toFirestoreFields({ uid: null }) }
    ),
    'namedDB uid nullification'
  );
  pass();

  // C03: Legacy / cold-start doc created without uid on Named DB
  const legacyNamedUid = 'named_legacy-1';
  const legacyNamedJwt = makeEmulatorJwt(legacyNamedUid, 'Deveshchavda207@gmail.com');
  assertAllowed(
    await restRequest(baseUrl, 'POST', `/users?documentId=${legacyNamedUid}`, legacyNamedJwt, {
      fields: toFirestoreFields({ schedules: { 'Monsoon 2026': [] }, tasks: [], updatedAt: '2026-11-26T08:00:00.000Z' })
    }),
    'namedDB C03 legacy create without uid'
  );
  pass();
  assertAllowed(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${legacyNamedUid}?currentDocument.exists=true&updateMask.fieldPaths=tasks&updateMask.fieldPaths=updatedAt`,
      legacyNamedJwt,
      { fields: toFirestoreFields({ tasks: [{ id: 1, title: 'Legacy task' }], updatedAt: '2026-11-26T08:05:00.000Z' }) }
    ),
    'namedDB C03 merge update without uid'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${legacyNamedUid}?currentDocument.exists=true&updateMask.fieldPaths=uid`,
      legacyNamedJwt,
      { fields: toFirestoreFields({ uid: bobUid }) }
    ),
    'namedDB C03 non-owner uid backfill denied'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${legacyNamedUid}?currentDocument.exists=true&updateMask.fieldPaths=uid`,
      legacyNamedJwt,
      { fields: toFirestoreFields({ uid: 12345 }) }
    ),
    'namedDB C03 non-string uid backfill denied'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${legacyNamedUid}?currentDocument.exists=true&updateMask.fieldPaths=uid`,
      legacyNamedJwt,
      { fields: toFirestoreFields({ uid: null }) }
    ),
    'namedDB C03 null uid backfill denied'
  );
  pass();
  assertAllowed(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${legacyNamedUid}?currentDocument.exists=true&updateMask.fieldPaths=uid`,
      legacyNamedJwt,
      { fields: toFirestoreFields({ uid: legacyNamedUid }) }
    ),
    'namedDB C03 owner uid backfill allowed'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${legacyNamedUid}?currentDocument.exists=true`,
      legacyNamedJwt,
      { fields: toFirestoreFields({ schedules: { 'Monsoon 2026': [] }, tasks: [] }) }
    ),
    'namedDB C03 post-backfill uid strip denied'
  );
  pass();

  // Retroactive createdAt injection on update when absent on create (aliceUid has no createdAt)
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${aliceUid}?currentDocument.exists=true&updateMask.fieldPaths=createdAt`,
      aliceJwt,
      { fields: toFirestoreFields({ createdAt: '2026-11-26T10:00:00.000Z' }) }
    ),
    'namedDB retroactive createdAt ISO injection'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${aliceUid}?currentDocument.exists=true&updateMask.fieldPaths=createdAt`,
      aliceJwt,
      { fields: toFirestoreFields({ createdAt: new Date('2026-11-26T10:00:00.000Z') }) }
    ),
    'namedDB retroactive createdAt Timestamp injection'
  );
  pass();

  // Timestamp/Date createdAt immutability + positive full-overwrite control
  const cUid = 'named_created-1';
  const cJwt = makeEmulatorJwt(cUid, 'Deveshchavda207@gmail.com');
  const cCreatedDate = new Date('2026-11-26T09:00:00.000Z');
  assertAllowed(
    await restRequest(baseUrl, 'POST', `/users?documentId=${cUid}`, cJwt, {
      fields: toFirestoreFields({ uid: cUid, schedules: {}, createdAt: cCreatedDate })
    }),
    'namedDB create with Date createdAt'
  );
  pass();
  assertAllowed(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${cUid}?currentDocument.exists=true`,
      cJwt,
      { fields: toFirestoreFields({ uid: cUid, createdAt: cCreatedDate, schedules: { 'Winter 2027': [] }, tasks: [] }) }
    ),
    'namedDB positive full-overwrite preserving uid + Date createdAt'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${cUid}?currentDocument.exists=true&updateMask.fieldPaths=createdAt`,
      cJwt,
      { fields: toFirestoreFields({ createdAt: new Date('2027-01-01T00:00:00.000Z') }) }
    ),
    'namedDB createdAt mutation'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${cUid}?currentDocument.exists=true`,
      cJwt,
      { fields: toFirestoreFields({ uid: cUid, schedules: {} }) }
    ),
    'namedDB createdAt strip'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${cUid}?currentDocument.exists=true&updateMask.fieldPaths=createdAt`,
      cJwt,
      { fields: {} }
    ),
    'namedDB Date createdAt REST field deletion'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${cUid}?currentDocument.exists=true&updateMask.fieldPaths=createdAt`,
      cJwt,
      { fields: toFirestoreFields({ createdAt: null }) }
    ),
    'namedDB Date createdAt nullification'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${cUid}?currentDocument.exists=true&updateMask.fieldPaths=createdAt`,
      cJwt,
      { fields: toFirestoreFields({ createdAt: '2026-11-26T09:00:00.000Z' }) }
    ),
    'namedDB Date createdAt type-swap to ISO string'
  );
  pass();

  // ISO string createdAt immutability + positive full-overwrite control on Named DB
  const isoCreatedUid = 'named_iso_created-1';
  const isoCreatedJwt = makeEmulatorJwt(isoCreatedUid, 'Deveshchavda207@gmail.com');
  const isoCreatedVal = '2026-11-26T10:00:00.000Z';
  assertAllowed(
    await restRequest(baseUrl, 'POST', `/users?documentId=${isoCreatedUid}`, isoCreatedJwt, {
      fields: toFirestoreFields({ uid: isoCreatedUid, schedules: {}, createdAt: isoCreatedVal })
    }),
    'namedDB create with ISO createdAt'
  );
  pass();
  assertAllowed(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${isoCreatedUid}?currentDocument.exists=true&updateMask.fieldPaths=tasks`,
      isoCreatedJwt,
      { fields: toFirestoreFields({ tasks: [] }) }
    ),
    'namedDB merge update preserving ISO createdAt'
  );
  pass();
  assertAllowed(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${isoCreatedUid}?currentDocument.exists=true`,
      isoCreatedJwt,
      { fields: toFirestoreFields({ uid: isoCreatedUid, createdAt: isoCreatedVal, schedules: { 'Monsoon 2026': [] }, tasks: [] }) }
    ),
    'namedDB positive full-overwrite preserving uid + ISO createdAt'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${isoCreatedUid}?currentDocument.exists=true&updateMask.fieldPaths=createdAt`,
      isoCreatedJwt,
      { fields: toFirestoreFields({ createdAt: '2027-01-01T00:00:00.000Z' }) }
    ),
    'namedDB ISO createdAt mutation'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${isoCreatedUid}?currentDocument.exists=true`,
      isoCreatedJwt,
      { fields: toFirestoreFields({ uid: isoCreatedUid, schedules: {} }) }
    ),
    'namedDB ISO createdAt strip'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${isoCreatedUid}?currentDocument.exists=true&updateMask.fieldPaths=createdAt`,
      isoCreatedJwt,
      { fields: {} }
    ),
    'namedDB ISO createdAt REST field deletion'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${isoCreatedUid}?currentDocument.exists=true&updateMask.fieldPaths=createdAt`,
      isoCreatedJwt,
      { fields: toFirestoreFields({ createdAt: null }) }
    ),
    'namedDB ISO createdAt nullification'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${isoCreatedUid}?currentDocument.exists=true&updateMask.fieldPaths=createdAt`,
      isoCreatedJwt,
      { fields: toFirestoreFields({ createdAt: new Date(isoCreatedVal) }) }
    ),
    'namedDB ISO createdAt type-swap to Timestamp'
  );
  pass();

  // 5. P09 notifSettings strict schema & unused map rejection
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${aliceUid}?currentDocument.exists=true&updateMask.fieldPaths=notifSettings`,
      aliceJwt,
      { fields: toFirestoreFields({ notifSettings: { ...BASE_NOTIF_SETTINGS, extra: 1 } }) }
    ),
    'namedDB notifSettings extra key'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${aliceUid}?currentDocument.exists=true&updateMask.fieldPaths=notifSettings`,
      aliceJwt,
      { fields: toFirestoreFields({ notifSettings: { ...BASE_NOTIF_SETTINGS, taskRepeatFrequency: 'yearly' } }) }
    ),
    'namedDB notifSettings invalid enum'
  );
  pass();
  for (const unusedKey of ['metadata', 'settings', 'preferences']) {
    assertDenied(
      await restRequest(
        baseUrl,
        'PATCH',
        `/users/${aliceUid}?currentDocument.exists=true&updateMask.fieldPaths=${unusedKey}`,
        aliceJwt,
        { fields: toFirestoreFields({ [unusedKey]: { k: 'v' } }) }
      ),
      `namedDB unused map ${unusedKey}`
    );
    pass();
  }

  // 6. P22 email claim & photoURL validation
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${aliceUid}?currentDocument.exists=true&updateMask.fieldPaths=email`,
      aliceJwt,
      { fields: toFirestoreFields({ email: 'spoofed@google.com' }) }
    ),
    'namedDB spoofed email'
  );
  pass();
  assertAllowed(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${aliceUid}?currentDocument.exists=true&updateMask.fieldPaths=email`,
      aliceJwt,
      { fields: toFirestoreFields({ email: '' }) }
    ),
    'namedDB empty email update'
  );
  pass();
  assertAllowed(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${aliceUid}?currentDocument.exists=true&updateMask.fieldPaths=email`,
      aliceJwt,
      { fields: toFirestoreFields({ email: 'Deveshchavda207@gmail.com' }) }
    ),
    'namedDB matching email update'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${aliceUid}?currentDocument.exists=true&updateMask.fieldPaths=photoURL`,
      aliceJwt,
      { fields: toFirestoreFields({ photoURL: 'javascript:alert(1)' }) }
    ),
    'namedDB javascript photoURL'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${aliceUid}?currentDocument.exists=true&updateMask.fieldPaths=photoURL`,
      aliceJwt,
      { fields: toFirestoreFields({ photoURL: 'http://insecure.example/a.png' }) }
    ),
    'namedDB http photoURL'
  );
  pass();
  assertAllowed(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${aliceUid}?currentDocument.exists=true&updateMask.fieldPaths=photoURL`,
      aliceJwt,
      { fields: toFirestoreFields({ photoURL: '' }) }
    ),
    'namedDB empty photoURL update'
  );
  pass();
  assertAllowed(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${aliceUid}?currentDocument.exists=true&updateMask.fieldPaths=photoURL`,
      aliceJwt,
      { fields: toFirestoreFields({ photoURL: 'https://lh3.googleusercontent.com/a/valid' }) }
    ),
    'namedDB valid https photoURL update'
  );
  pass();

  const noEmailUid = 'named_no_email-1';
  const noEmailJwt = makeEmulatorJwt(noEmailUid);
  assertDenied(
    await restRequest(baseUrl, 'POST', `/users?documentId=${noEmailUid}`, noEmailJwt, {
      fields: toFirestoreFields({ schedules: {}, email: 'spoofed@example.com' })
    }),
    'namedDB omitted email claim rejects non-empty email create'
  );
  pass();
  assertAllowed(
    await restRequest(baseUrl, 'POST', `/users?documentId=${noEmailUid}`, noEmailJwt, {
      fields: toFirestoreFields({ schedules: {}, email: '', photoURL: '' })
    }),
    'namedDB omitted email claim accepts empty email and photoURL create'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${noEmailUid}?currentDocument.exists=true&updateMask.fieldPaths=email`,
      noEmailJwt,
      { fields: toFirestoreFields({ email: 'spoofed@example.com' }) }
    ),
    'namedDB omitted email claim rejects non-empty email update'
  );
  pass();

  // 7. Bounds + delete isolation
  assertDenied(await restRequest(baseUrl, 'DELETE', `/users/${aliceUid}`, bobJwt), 'namedDB cross-user delete');
  pass();
  assertAllowed(await restRequest(baseUrl, 'DELETE', `/users/${aliceUid}`, aliceJwt), 'namedDB owner delete');
  pass();

  // 8. Realistic max-size stress write/read: 30 semesters x 12 classes + 500 tasks
  const stressUid = 'named_stress-1';
  const stressJwt = makeEmulatorJwt(stressUid, 'Deveshchavda207@gmail.com');
  const stressDoc = {
    ...buildAppInitialPayload(stressUid, 'Deveshchavda207@gmail.com', 'https://lh3.googleusercontent.com/a/stress'),
    ...buildRealisticWorkspace(30, 12, 500)
  };
  assertAllowed(
    await restRequest(baseUrl, 'POST', `/users?documentId=${stressUid}`, stressJwt, { fields: toFirestoreFields(stressDoc) }),
    'namedDB realistic stress create'
  );
  const stressGet = await restRequest(baseUrl, 'GET', `/users/${stressUid}`, stressJwt);
  assertAllowed(stressGet, 'namedDB realistic stress read');
  assert.equal(Object.keys(stressGet.json.fields.schedules.mapValue.fields).length, 30);
  assert.equal(stressGet.json.fields.tasks.arrayValue.values.length, 500);
  pass();

  // 9. P09 Named DB parity: updatedAt, createdAt on create, notifSettings type-juggling/depth-18, profile non-strings/bounds, E06 ~882 KiB, 30/31 & 500/501, 6 removed scalars
  const parityUid = 'named_parity-1';
  const parityJwt = makeEmulatorJwt(parityUid, 'Deveshchavda207@gmail.com');
  assertAllowed(
    await restRequest(baseUrl, 'POST', `/users?documentId=${parityUid}`, parityJwt, {
      fields: toFirestoreFields(buildAppInitialPayload(parityUid, 'Deveshchavda207@gmail.com', 'https://lh3.googleusercontent.com/a/parity'))
    }),
    'namedDB parity create'
  );
  pass();

  // 9a. updatedAt bounds & type
  assertAllowed(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${parityUid}?currentDocument.exists=true&updateMask.fieldPaths=updatedAt`,
      parityJwt,
      { fields: toFirestoreFields({ updatedAt: 'u'.repeat(50) }) }
    ),
    'namedDB updatedAt 50-char'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${parityUid}?currentDocument.exists=true&updateMask.fieldPaths=updatedAt`,
      parityJwt,
      { fields: toFirestoreFields({ updatedAt: 'u'.repeat(51) }) }
    ),
    'namedDB updatedAt 51-char'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${parityUid}?currentDocument.exists=true&updateMask.fieldPaths=updatedAt`,
      parityJwt,
      { fields: toFirestoreFields({ updatedAt: 123 }) }
    ),
    'namedDB updatedAt non-string'
  );
  pass();

  // 9b. createdAt invalid formats on create
  const badCreatedNamedUid = 'named_bad_created-1';
  const badCreatedNamedJwt = makeEmulatorJwt(badCreatedNamedUid);
  assertDenied(
    await restRequest(baseUrl, 'POST', `/users?documentId=${badCreatedNamedUid}`, badCreatedNamedJwt, {
      fields: toFirestoreFields({ schedules: {}, createdAt: 'not-a-date' })
    }),
    'namedDB createdAt invalid string'
  );
  pass();
  assertDenied(
    await restRequest(baseUrl, 'POST', `/users?documentId=${badCreatedNamedUid}`, badCreatedNamedJwt, {
      fields: toFirestoreFields({ schedules: {}, createdAt: 123 })
    }),
    'namedDB createdAt non-string'
  );
  pass();
  assertDenied(
    await restRequest(baseUrl, 'POST', `/users?documentId=${badCreatedNamedUid}`, badCreatedNamedJwt, {
      fields: toFirestoreFields({ schedules: {}, createdAt: `2026-11-26T10:00:00.${'0'.repeat(30)}Z` })
    }),
    'namedDB createdAt >50 chars'
  );
  pass();

  // 9c. notifSettings [] & null on create, numeric type juggling, and depth-18 nested object
  const badNotifNamedUid = 'named_bad_notif-1';
  const badNotifNamedJwt = makeEmulatorJwt(badNotifNamedUid);
  assertDenied(
    await restRequest(baseUrl, 'POST', `/users?documentId=${badNotifNamedUid}`, badNotifNamedJwt, {
      fields: toFirestoreFields({ schedules: {}, tasks: [], notifSettings: [] })
    }),
    'namedDB notifSettings array on create'
  );
  pass();
  assertDenied(
    await restRequest(baseUrl, 'POST', `/users?documentId=${badNotifNamedUid}`, badNotifNamedJwt, {
      fields: toFirestoreFields({ schedules: {}, tasks: [], notifSettings: null })
    }),
    'namedDB notifSettings null on create'
  );
  pass();
  for (const [idx, ns] of [
    { ...BASE_NOTIF_SETTINGS, classLeadTime: 10 },
    { ...BASE_NOTIF_SETTINGS, taskLeadTime: 60 },
    { ...BASE_NOTIF_SETTINGS, taskRepeatFrequency: 123 },
    { ...BASE_NOTIF_SETTINGS, taskNotifs: 1 },
    { ...BASE_NOTIF_SETTINGS, classNotifs: 0 },
    { ...BASE_NOTIF_SETTINGS, bloat: buildNestedObject(18) }
  ].entries()) {
    assertDenied(
      await restRequest(
        baseUrl,
        'PATCH',
        `/users/${parityUid}?currentDocument.exists=true&updateMask.fieldPaths=notifSettings`,
        parityJwt,
        { fields: toFirestoreFields({ notifSettings: ns }) }
      ),
      `namedDB notifSettings invalid variant #${idx + 1}`
    );
    pass();
  }

  // 9d. Non-string profile fields & profile bounds (displayName 100/101, photoURL 2048/2049, email 254/255)
  for (const [k, v] of [['displayName', 123], ['email', 123], ['photoURL', 123]] as const) {
    assertDenied(
      await restRequest(
        baseUrl,
        'PATCH',
        `/users/${parityUid}?currentDocument.exists=true&updateMask.fieldPaths=${k}`,
        parityJwt,
        { fields: toFirestoreFields({ [k]: v }) }
      ),
      `namedDB non-string ${k}`
    );
    pass();
  }
  assertAllowed(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${parityUid}?currentDocument.exists=true&updateMask.fieldPaths=displayName`,
      parityJwt,
      { fields: toFirestoreFields({ displayName: 'd'.repeat(100) }) }
    ),
    'namedDB displayName 100-char'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${parityUid}?currentDocument.exists=true&updateMask.fieldPaths=displayName`,
      parityJwt,
      { fields: toFirestoreFields({ displayName: 'd'.repeat(101) }) }
    ),
    'namedDB displayName 101-char'
  );
  pass();
  const namedPhoto2048 = 'https://example.com/' + 'p'.repeat(2048 - 'https://example.com/'.length);
  assertAllowed(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${parityUid}?currentDocument.exists=true&updateMask.fieldPaths=photoURL`,
      parityJwt,
      { fields: toFirestoreFields({ photoURL: namedPhoto2048 }) }
    ),
    'namedDB photoURL 2048-char'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${parityUid}?currentDocument.exists=true&updateMask.fieldPaths=photoURL`,
      parityJwt,
      { fields: toFirestoreFields({ photoURL: namedPhoto2048 + 'p' }) }
    ),
    'namedDB photoURL 2049-char'
  );
  pass();
  const namedEmail254 = `${'e'.repeat(242)}@example.com`;
  assertAllowed(
    await restRequest(
      baseUrl,
      'POST',
      `/users?documentId=named_email254`,
      makeEmulatorJwt('named_email254', namedEmail254),
      { fields: toFirestoreFields({ email: namedEmail254 }) }
    ),
    'namedDB email 254-char'
  );
  pass();
  const namedEmail255 = `${'e'.repeat(243)}@example.com`;
  assertDenied(
    await restRequest(
      baseUrl,
      'POST',
      `/users?documentId=named_email255`,
      makeEmulatorJwt('named_email255', namedEmail255),
      { fields: toFirestoreFields({ email: namedEmail255 }) }
    ),
    'namedDB email 255-char'
  );
  pass();

  // 9e. Named DB schedules (30/31) and tasks (500/501) bounds
  const namedSched30: Record<string, any[]> = {};
  for (let i = 0; i < 30; i++) namedSched30[`Sem_${i}`] = [];
  assertAllowed(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${parityUid}?currentDocument.exists=true&updateMask.fieldPaths=schedules`,
      parityJwt,
      { fields: toFirestoreFields({ schedules: namedSched30 }) }
    ),
    'namedDB schedules 30-key'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${parityUid}?currentDocument.exists=true&updateMask.fieldPaths=schedules`,
      parityJwt,
      { fields: toFirestoreFields({ schedules: { ...namedSched30, Sem_30: [] } }) }
    ),
    'namedDB schedules 31-key'
  );
  pass();
  const namedTasks500 = Array.from({ length: 500 }, (_, i) => ({ id: i, title: `NT${i}` }));
  assertAllowed(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${parityUid}?currentDocument.exists=true&updateMask.fieldPaths=tasks`,
      parityJwt,
      { fields: toFirestoreFields({ tasks: namedTasks500 }) }
    ),
    'namedDB tasks 500-item'
  );
  pass();
  assertDenied(
    await restRequest(
      baseUrl,
      'PATCH',
      `/users/${parityUid}?currentDocument.exists=true&updateMask.fieldPaths=tasks`,
      parityJwt,
      { fields: toFirestoreFields({ tasks: [...namedTasks500, { id: 500, title: 'NT500' }] }) }
    ),
    'namedDB tasks 501-item'
  );
  pass();

  // 9f. 6 removed scalar fields denied on Named DB
  const removedScalars: Record<string, any> = {
    activeSemester: 'Monsoon 2026',
    theme: 'dark',
    status: 'active',
    lastLogin: '2026-11-26T00:00:00Z',
    name: 'Alice',
    id: parityUid
  };
  for (const [k, v] of Object.entries(removedScalars)) {
    assertDenied(
      await restRequest(
        baseUrl,
        'PATCH',
        `/users/${parityUid}?currentDocument.exists=true&updateMask.fieldPaths=${k}`,
        parityJwt,
        { fields: toFirestoreFields({ [k]: v }) }
      ),
      `namedDB removed scalar ${k}`
    );
    pass();
  }

  // 9g. E06 ~882 KiB payload in metadata + unused maps on create denied on Named DB
  const namedE06Uid = 'named_e06-1';
  const namedE06Jwt = makeEmulatorJwt(namedE06Uid);
  assertDenied(
    await restRequest(baseUrl, 'POST', `/users?documentId=${namedE06Uid}`, namedE06Jwt, {
      fields: toFirestoreFields({
        schedules: {},
        tasks: [],
        metadata: buildE06MetadataPayload()
      })
    }),
    'namedDB E06 ~882 KiB metadata bloat on create'
  );
  pass();
  for (const unusedMap of ['metadata', 'settings', 'preferences']) {
    assertDenied(
      await restRequest(baseUrl, 'POST', `/users?documentId=${namedE06Uid}`, namedE06Jwt, {
        fields: toFirestoreFields({
          schedules: {},
          [unusedMap]: { bloat: 'create-denied' }
        })
      }),
      `namedDB unused map ${unusedMap} on create`
    );
    pass();
  }

  return passed;
}

async function pushRulesToDatabase(host: string, port: number, databaseId: string, content: string) {
  const url = `http://${host}:${port}/emulator/v1/projects/${PROJECT_ID}/databases/${databaseId}:securityRules`;
  const res = await fetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ignore_errors: false,
      rules: {
        files: [{ name: 'firestore.rules', content }]
      }
    })
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Failed to push firestore.rules to ${databaseId}: HTTP ${res.status} ${text}`);
  }
  const parsed = text ? JSON.parse(text) : {};
  if (Array.isArray(parsed.issues) && parsed.issues.length > 0) {
    throw new Error(`Security rules issues for ${databaseId}: ${JSON.stringify(parsed.issues)}`);
  }
}

function getJavaMajorVersion(javaBin = 'java'): number | null {
  try {
    const out = execFileSync(javaBin, ['-version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const match = out.match(/version\s+"(\d+)(?:\.(\d+))?/);
    if (!match) return null;
    const major = Number(match[1]);
    return major === 1 && match[2] ? Number(match[2]) : major;
  } catch (err: any) {
    const stderr = typeof err?.stderr === 'string' ? err.stderr : '';
    const match = stderr.match(/version\s+"(\d+)(?:\.(\d+))?/);
    if (!match) return null;
    const major = Number(match[1]);
    return major === 1 && match[2] ? Number(match[2]) : major;
  }
}

function resolveJavaEnv(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...baseEnv };
  const currentMajor = getJavaMajorVersion('java');
  if (currentMajor !== null && currentMajor >= 17) {
    return env;
  }
  const fallbackJbr = 'C:\\Program Files\\Android\\Android Studio\\jbr';
  const fallbackJava = path.join(fallbackJbr, 'bin', 'java.exe');
  if (fs.existsSync(fallbackJava)) {
    env.JAVA_HOME = fallbackJbr;
    env.PATH = `${path.join(fallbackJbr, 'bin')}${path.delimiter}${env.PATH || ''}`;
    return env;
  }
  throw new Error('Java >= 17 is required for Firebase Firestore Emulator, and fallback JBR was not found.');
}

async function main() {
  const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
  if (!emulatorHost) {
    const env = resolveJavaEnv(process.env);
    const localFirebase = path.resolve(
      process.cwd(),
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'firebase.cmd' : 'firebase'
    );
    const firebaseBin = fs.existsSync(localFirebase) ? localFirebase : 'firebase';
    const testCmd =
      process.platform === 'win32'
        ? '"node firestore.rules.test.ts"'
        : 'node firestore.rules.test.ts';
    const child = spawnSync(
      firebaseBin,
      ['emulators:exec', '--only', 'firestore', '--project', PROJECT_ID, testCmd],
      {
        stdio: 'inherit',
        env,
        shell: process.platform === 'win32'
      }
    );
    if (child.error) {
      console.error(child.error);
      process.exit(1);
    }
    process.exit(child.status ?? 1);
  }

  const [hostPart, portPart] = emulatorHost.split(':');
  const host = hostPart || '127.0.0.1';
  const port = Number(portPart || '8080');
  const rulesContent = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');

  const testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: rulesContent,
      host,
      port
    }
  });

  try {
    await pushRulesToDatabase(host, port, '(default)', rulesContent);
    await pushRulesToDatabase(host, port, NAMED_DB_ID, rulesContent);

    await runRulesTests(testEnv);
    console.log('[PASS] runRulesTests (default): 10/10 original assertions passed.');

    const extendedCount = await runExtendedRulesTests(testEnv);
    console.log(`[PASS] runExtendedRulesTests (default): ${extendedCount}/${extendedCount} assertions passed.`);

    const namedDbCount = await runNamedDbRulesTests({ host, port });
    console.log(`[PASS] runNamedDbRulesTests (${NAMED_DB_ID}): ${namedDbCount}/${namedDbCount} assertions passed.`);
  } finally {
    await testEnv.cleanup();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error('[FAIL] Firestore rules test suite failed:', err);
    process.exit(1);
  });
}
