import {
  DEFAULT_NOTIF_SETTINGS,
  isForbiddenKey,
  safeLocalStorageSet,
  sanitizeNotifSettings,
  sanitizeSchedules,
  sanitizeTasks,
} from '../sanitize.js';

export const ROLLBACK_ERROR_CODES = new Set([
  'permission-denied',
  'invalid-argument',
  'failed-precondition',
  'unauthenticated',
]);

export const STORAGE_KEYS = {
  schedules: 'aio-cached-schedules',
  tasks: 'aio-cached-tasks',
  notifSettings: 'aio-cached-notif-settings',
  activeSemester: 'aio-active-sem',
};

const FIELD_SANITIZERS = {
  schedules: sanitizeSchedules,
  tasks: sanitizeTasks,
  notifSettings: sanitizeNotifSettings,
};

const FIELD_STORAGE_KEYS = {
  schedules: STORAGE_KEYS.schedules,
  tasks: STORAGE_KEYS.tasks,
  notifSettings: STORAGE_KEYS.notifSettings,
};

const MANAGED_FIELDS = ['schedules', 'tasks', 'notifSettings'];

function safeToString(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  try {
    return String(value);
  } catch {
    try {
      return Object.prototype.toString.call(value);
    } catch {
      return '[Unprintable value]';
    }
  }
}

export function defaultRedactSyncMessage(text) {
  return safeToString(text)
    .replace(
      /(^|[^A-Za-z0-9_])users\/(?!\[REDACTED\](?:$|[/\s"'`)=:,;&?}\]#]))[^/\s"'`)=:,;&?}\]#]+/g,
      '$1users/[REDACTED]'
    )
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[REDACTED_EMAIL]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED_TOKEN]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[REDACTED_TOKEN]');
}

export function createOptimisticSyncManager(initialBaselines = {}, managerOptions = {}) {
  const defaultStorageSet =
    typeof managerOptions.storageSet === 'function' ? managerOptions.storageSet : safeLocalStorageSet;
  const redactMessage =
    typeof managerOptions.redactMessage === 'function'
      ? managerOptions.redactMessage
      : defaultRedactSyncMessage;

  const lastConfirmed = {
    schedules: sanitizeSchedules(initialBaselines.schedules),
    tasks: sanitizeTasks(initialBaselines.tasks),
    notifSettings: sanitizeNotifSettings(
      initialBaselines.notifSettings ?? { ...DEFAULT_NOTIF_SETTINGS }
    ),
  };

  const latestMutationId = {
    schedules: 0,
    tasks: 0,
    notifSettings: 0,
  };

  const latestConfirmedId = {
    schedules: 0,
    tasks: 0,
    notifSettings: 0,
  };

  const latestRolledBackId = {
    schedules: 0,
    tasks: 0,
    notifSettings: 0,
  };

  const latestRollbackMutationId = {
    schedules: 0,
    tasks: 0,
    notifSettings: 0,
  };

  const snapshotEpoch = {
    schedules: 0,
    tasks: 0,
    notifSettings: 0,
  };

  const rollbackEpoch = {
    schedules: 0,
    tasks: 0,
    notifSettings: 0,
  };

  let lastRevertedFallbackSemester = null;

  function getSnapshot() {
    return {
      lastConfirmed: {
        schedules: sanitizeSchedules(lastConfirmed.schedules),
        tasks: sanitizeTasks(lastConfirmed.tasks),
        notifSettings: sanitizeNotifSettings(lastConfirmed.notifSettings),
      },
      latestMutationId: { ...latestMutationId },
      latestConfirmedId: { ...latestConfirmedId },
      latestRolledBackId: { ...latestRolledBackId },
      snapshotEpoch: { ...snapshotEpoch },
      rollbackEpoch: { ...rollbackEpoch },
    };
  }

  function recordConfirmedSnapshot(snapshotFields = {}) {
    if (!snapshotFields || typeof snapshotFields !== 'object') return;
    let updatedSchedules = false;
    for (const field of MANAGED_FIELDS) {
      if (snapshotFields[field] !== undefined) {
        snapshotEpoch[field] += 1;
        lastConfirmed[field] = FIELD_SANITIZERS[field](snapshotFields[field]);
        if (latestMutationId[field] > latestConfirmedId[field]) {
          latestConfirmedId[field] = latestMutationId[field];
        }
        if (field === 'schedules') {
          updatedSchedules = true;
        }
      }
    }
    if (updatedSchedules) {
      lastRevertedFallbackSemester = null;
    }
  }

  function applyOptimisticUpdate(fields = {}, options = {}, callbacks = {}) {
    const storageSet = typeof callbacks.storageSet === 'function' ? callbacks.storageSet : defaultStorageSet;
    const sanitizedFields = {};
    const mutationIds = {};
    const snapshotEpochs = {};
    const rollbackEpochs = {};

    if (fields && typeof fields === 'object') {
      if (fields.schedules !== undefined) {
        const cleanSchedules = sanitizeSchedules(fields.schedules);
        sanitizedFields.schedules = cleanSchedules;
        latestMutationId.schedules += 1;
        mutationIds.schedules = latestMutationId.schedules;
        snapshotEpochs.schedules = snapshotEpoch.schedules;
        rollbackEpochs.schedules = rollbackEpoch.schedules;
        callbacks.setAllSchedules?.(cleanSchedules);
        storageSet(FIELD_STORAGE_KEYS.schedules, JSON.stringify(cleanSchedules));
      }

      if (fields.tasks !== undefined) {
        const cleanTasks = sanitizeTasks(fields.tasks);
        sanitizedFields.tasks = cleanTasks;
        latestMutationId.tasks += 1;
        mutationIds.tasks = latestMutationId.tasks;
        snapshotEpochs.tasks = snapshotEpoch.tasks;
        rollbackEpochs.tasks = rollbackEpoch.tasks;
        callbacks.setTasks?.(cleanTasks);
        storageSet(FIELD_STORAGE_KEYS.tasks, JSON.stringify(cleanTasks));
      }

      if (fields.notifSettings !== undefined) {
        const cleanSettings = sanitizeNotifSettings(fields.notifSettings);
        sanitizedFields.notifSettings = cleanSettings;
        latestMutationId.notifSettings += 1;
        mutationIds.notifSettings = latestMutationId.notifSettings;
        snapshotEpochs.notifSettings = snapshotEpoch.notifSettings;
        rollbackEpochs.notifSettings = rollbackEpoch.notifSettings;
        callbacks.setNotifSettings?.(cleanSettings);
        storageSet(FIELD_STORAGE_KEYS.notifSettings, JSON.stringify(cleanSettings));
      }
    }

    const nextActiveSemester =
      typeof options.nextActiveSemester === 'string' &&
      options.nextActiveSemester.trim() &&
      !isForbiddenKey(options.nextActiveSemester)
        ? options.nextActiveSemester.trim().slice(0, 100)
        : null;

    if (nextActiveSemester) {
      lastRevertedFallbackSemester = null;
      callbacks.setActiveSemester?.(nextActiveSemester);
      storageSet(STORAGE_KEYS.activeSemester, nextActiveSemester);
    }

    callbacks.setSyncError?.(null);

    return {
      sanitizedFields,
      mutationIds,
      snapshotEpochs,
      rollbackEpochs,
      nextActiveSemester,
      prevActiveSemester: typeof options.prevActiveSemester === 'string' ? options.prevActiveSemester : null,
    };
  }

  function handleWriteSuccess(mutationContext, callbacks = {}) {
    if (!mutationContext || !mutationContext.sanitizedFields || !mutationContext.mutationIds) return;
    const storageSet = typeof callbacks.storageSet === 'function' ? callbacks.storageSet : defaultStorageSet;
    let reconciledSchedules = null;

    for (const field of MANAGED_FIELDS) {
      if (mutationContext.sanitizedFields[field] === undefined) continue;

      const mutId = mutationContext.mutationIds[field];
      if (typeof mutId !== 'number') continue;

      const mutSnapshotEpoch = mutationContext.snapshotEpochs?.[field];
      if (mutSnapshotEpoch !== undefined && mutSnapshotEpoch !== snapshotEpoch[field]) {
        // A newer server-confirmed snapshot arrived after this mutation started; never regress lastConfirmed.
        continue;
      }

      if (mutId > latestConfirmedId[field]) {
        latestConfirmedId[field] = mutId;
        lastConfirmed[field] = FIELD_SANITIZERS[field](mutationContext.sanitizedFields[field]);

        const mutRollbackEpoch = mutationContext.rollbackEpochs?.[field];
        const hadInterveningRollback =
          (mutRollbackEpoch !== undefined && mutRollbackEpoch !== rollbackEpoch[field]) ||
          latestRolledBackId[field] > mutId;
        const noNewerMutationSinceRollback =
          latestMutationId[field] <= latestRollbackMutationId[field];

        if (hadInterveningRollback && noNewerMutationSinceRollback) {
          const reconciledValue = FIELD_SANITIZERS[field](lastConfirmed[field]);
          if (field === 'schedules') {
            reconciledSchedules = reconciledValue;
            callbacks.setAllSchedules?.(reconciledValue);
          } else if (field === 'tasks') {
            callbacks.setTasks?.(reconciledValue);
          } else if (field === 'notifSettings') {
            callbacks.setNotifSettings?.(reconciledValue);
          }
          storageSet(FIELD_STORAGE_KEYS[field], JSON.stringify(reconciledValue));
        }
      }
    }

    if (reconciledSchedules) {
      const nextSem = mutationContext.nextActiveSemester || null;
      const liveActiveSemester =
        typeof callbacks.getActiveSemester === 'function'
          ? callbacks.getActiveSemester()
          : lastRevertedFallbackSemester;
      const isStillOnRevertedFallback =
        lastRevertedFallbackSemester !== null && liveActiveSemester === lastRevertedFallbackSemester;
      const isMissingFromReconciled =
        !liveActiveSemester || !Object.hasOwn(reconciledSchedules, liveActiveSemester);

      if (
        nextSem &&
        Object.hasOwn(reconciledSchedules, nextSem) &&
        (isStillOnRevertedFallback || isMissingFromReconciled)
      ) {
        callbacks.setActiveSemester?.(nextSem);
        storageSet(STORAGE_KEYS.activeSemester, nextSem);
      } else if (isMissingFromReconciled) {
        const prevSem = mutationContext.prevActiveSemester;
        const fallbackSem =
          prevSem && Object.hasOwn(reconciledSchedules, prevSem)
            ? prevSem
            : Object.keys(reconciledSchedules)[0] || 'Monsoon 2026';
        callbacks.setActiveSemester?.(fallbackSem);
        storageSet(STORAGE_KEYS.activeSemester, fallbackSem);
      }
      lastRevertedFallbackSemester = null;
    }
  }

  function handleWriteFailure(mutationContext, error, callbacks = {}) {
    const storageSet = typeof callbacks.storageSet === 'function' ? callbacks.storageSet : defaultStorageSet;
    const code = typeof error?.code === 'string' ? error.code : '';

    if (!ROLLBACK_ERROR_CODES.has(code)) {
      const rawMsg =
        typeof error?.message === 'string' && error.message
          ? error.message
          : 'Cloud sync failed. Changes saved locally.';
      callbacks.setSyncError?.(redactMessage(rawMsg));
      return { rolledBack: false, stale: false, code };
    }

    const sanitizedFields = mutationContext?.sanitizedFields || {};
    const mutationIds = mutationContext?.mutationIds || {};
    const snapshotEpochs = mutationContext?.snapshotEpochs || {};
    let revertedAny = false;
    let revertedSchedules = null;

    const shouldRollbackField = (field) => {
      if (sanitizedFields[field] === undefined) return false;
      const mutId = mutationIds[field] ?? 0;
      if (mutId < latestConfirmedId[field]) return false;
      const mutEpoch = snapshotEpochs[field];
      if (
        mutEpoch !== undefined &&
        mutEpoch !== snapshotEpoch[field] &&
        latestMutationId[field] > mutId
      ) {
        return false;
      }
      return true;
    };

    if (shouldRollbackField('schedules')) {
      const mutId = mutationIds.schedules ?? 0;
      const baselineSchedules = sanitizeSchedules(lastConfirmed.schedules);
      revertedSchedules = baselineSchedules;
      if (mutId > latestRolledBackId.schedules) {
        latestRolledBackId.schedules = mutId;
      }
      latestRollbackMutationId.schedules = latestMutationId.schedules;
      rollbackEpoch.schedules += 1;
      callbacks.setAllSchedules?.(baselineSchedules);
      storageSet(FIELD_STORAGE_KEYS.schedules, JSON.stringify(baselineSchedules));
      revertedAny = true;
    }

    if (shouldRollbackField('tasks')) {
      const mutId = mutationIds.tasks ?? 0;
      const baselineTasks = sanitizeTasks(lastConfirmed.tasks);
      if (mutId > latestRolledBackId.tasks) {
        latestRolledBackId.tasks = mutId;
      }
      latestRollbackMutationId.tasks = latestMutationId.tasks;
      rollbackEpoch.tasks += 1;
      callbacks.setTasks?.(baselineTasks);
      storageSet(FIELD_STORAGE_KEYS.tasks, JSON.stringify(baselineTasks));
      revertedAny = true;
    }

    if (shouldRollbackField('notifSettings')) {
      const mutId = mutationIds.notifSettings ?? 0;
      const baselineSettings = sanitizeNotifSettings(lastConfirmed.notifSettings);
      if (mutId > latestRolledBackId.notifSettings) {
        latestRolledBackId.notifSettings = mutId;
      }
      latestRollbackMutationId.notifSettings = latestMutationId.notifSettings;
      rollbackEpoch.notifSettings += 1;
      callbacks.setNotifSettings?.(baselineSettings);
      storageSet(FIELD_STORAGE_KEYS.notifSettings, JSON.stringify(baselineSettings));
      revertedAny = true;
    }

    if (revertedSchedules) {
      const liveActiveSemester =
        typeof callbacks.getActiveSemester === 'function'
          ? callbacks.getActiveSemester()
          : mutationContext?.nextActiveSemester;
      const nextActiveSemester = mutationContext?.nextActiveSemester || null;
      const isOnRejectedSem = Boolean(nextActiveSemester && liveActiveSemester === nextActiveSemester);
      const isMissingFromReverted =
        !liveActiveSemester || !Object.hasOwn(revertedSchedules, liveActiveSemester);

      if (isOnRejectedSem || isMissingFromReverted) {
        const prevSem = mutationContext?.prevActiveSemester;
        const targetSem =
          prevSem && Object.hasOwn(revertedSchedules, prevSem)
            ? prevSem
            : Object.keys(revertedSchedules)[0] || 'Monsoon 2026';
        lastRevertedFallbackSemester = targetSem;
        callbacks.setActiveSemester?.(targetSem);
        storageSet(STORAGE_KEYS.activeSemester, targetSem);
      }
    }

    if (revertedAny) {
      callbacks.setSyncError?.(`Sync rejected (${code}): changes were reverted.`);
    }

    return { rolledBack: revertedAny, stale: !revertedAny, code };
  }

  return {
    getSnapshot,
    recordConfirmedSnapshot,
    applyOptimisticUpdate,
    handleWriteSuccess,
    handleWriteFailure,
  };
}
