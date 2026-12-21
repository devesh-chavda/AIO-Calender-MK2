import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  initializeFirestore,
  getFirestore,
  persistentLocalCache,
  persistentMultipleTabManager
} from 'firebase/firestore';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import { firebaseConfig, FALLBACK_CONFIG } from './firebaseConfig.js';

export { firebaseConfig };

// Safely initialize or reuse Firebase App
function initFirebaseApp() {
  try {
    if (getApps().length > 0) {
      return getApp();
    }
    return initializeApp(firebaseConfig);
  } catch (err) {
    console.error("Firebase App initialization notice:", err);
    try {
      return initializeApp(FALLBACK_CONFIG);
    } catch (fallbackErr) {
      console.error("Firebase App fallback initialization failed:", fallbackErr);
      return null;
    }
  }
}

const app = initFirebaseApp();

// Initialize Firestore safely with fallback
function initFirestoreInstance() {
  if (!app) return null;
  const dbArgs = firebaseConfig.firestoreDatabaseId ? [firebaseConfig.firestoreDatabaseId] : [];
  try {
    return initializeFirestore(
      app,
      {
        localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
      },
      ...dbArgs
    );
  } catch (err) {
    console.warn("Falling back to standard Firestore initialization:", err);
    try {
      return initializeFirestore(
        app,
        {},
        ...dbArgs
      );
    } catch {
      try {
        return getFirestore(app, ...dbArgs);
      } catch (e) {
        console.error("Firestore initialization failed:", e);
        return null;
      }
    }
  }
}

export const db = initFirestoreInstance();

// Initialize Auth safely
function initAuthInstance() {
  if (!app) return null;
  try {
    return getAuth(app);
  } catch (err) {
    console.error("Firebase Auth initialization failed:", err);
    return null;
  }
}

export const auth = initAuthInstance();
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({
  prompt: 'select_account'
});

export const OperationType = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
};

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

function safeReadErrorMessage(error) {
  if (error == null) return '';
  if (typeof error === 'string') return error;
  try {
    if (typeof error.message === 'string') {
      return error.message;
    }
  } catch {
    return '[Unprintable error]';
  }
  return safeToString(error);
}

const REDACTED_MARKER_SPLIT_RE = /(\[REDACTED(?:_EMAIL|_TOKEN)?\])/g;

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function replaceOutsideRedactedMarkers(text, needle, replacement) {
  if (!needle) return text;
  const parts = text.split(REDACTED_MARKER_SPLIT_RE);
  for (let i = 0; i < parts.length; i += 2) {
    if (parts[i]) {
      parts[i] = parts[i].split(needle).join(replacement);
    }
  }
  return parts.join('');
}

export function redactSensitiveText(text, currentUser = auth?.currentUser) {
  let out = safeToString(text);
  const uid = typeof currentUser?.uid === 'string' ? currentUser.uid : '';
  if (uid) {
    const uidPathRe = new RegExp(
      `(^|[^A-Za-z0-9_])users/${escapeRegExp(uid)}(?=$|[/\\s"'\`)=:,;&?}\\]#])`,
      'g'
    );
    out = out.replace(uidPathRe, '$1users/[REDACTED]');
  }
  out = out.replace(
    /(^|[^A-Za-z0-9_])users\/(?!\[REDACTED\](?:$|[/\s"'`)=:,;&?}\]#]))[^/\s"'`)=:,;&?}\]#]+/g,
    '$1users/[REDACTED]'
  );
  out = out.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[REDACTED_EMAIL]');
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED_TOKEN]');
  out = out.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[REDACTED_TOKEN]');
  if (uid) {
    out = replaceOutsideRedactedMarkers(out, uid, '[REDACTED]');
  }
  if (typeof currentUser?.email === 'string' && currentUser.email.length > 0) {
    out = replaceOutsideRedactedMarkers(out, currentUser.email, '[REDACTED_EMAIL]');
  }
  const trimmedDisplayName =
    typeof currentUser?.displayName === 'string' ? currentUser.displayName.trim() : '';
  if (trimmedDisplayName.length >= 3) {
    out = replaceOutsideRedactedMarkers(out, trimmedDisplayName, '[REDACTED]');
  }
  return out;
}

export function buildRedactedFirestoreErrorInfo(error, operationType, path, currentUser = auth?.currentUser) {
  const rawMessage = safeReadErrorMessage(error);
  const sanitizedPath = typeof path === 'string'
    ? redactSensitiveText(path, currentUser)
    : path;

  return {
    error: redactSensitiveText(rawMessage, currentUser),
    authInfo: {
      userId: currentUser?.uid ? '[REDACTED]' : null,
      hasEmail: Boolean(currentUser?.email),
      emailVerified: Boolean(currentUser?.emailVerified),
      isAnonymous: Boolean(currentUser?.isAnonymous),
      tenantId: currentUser?.tenantId ?? null,
      providerInfo: Array.isArray(currentUser?.providerData)
        ? currentUser.providerData.map((provider) => ({
            providerId: provider?.providerId || 'unknown',
          }))
        : [],
    },
    operationType,
    path: sanitizedPath,
  };
}

export function handleFirestoreError(error, operationType, path) {
  const errInfo = buildRedactedFirestoreErrorInfo(error, operationType, path, auth?.currentUser);
  console.error('Firestore Error: ', errInfo);
  return errInfo;
}
