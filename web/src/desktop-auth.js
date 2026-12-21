import './desktop-auth.css';
import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, signInWithPopup, GoogleAuthProvider } from 'firebase/auth';
import { firebaseConfig } from './firebaseConfig.js';
import { validateLoopbackParams, buildSafeLoopbackCallbackUrl } from './utils/authRelay.js';

const statusBox = document.getElementById('status-box');
const signinBtn = document.getElementById('signin-btn');
const btnText = document.getElementById('btn-text');
const fallbackContainer = document.getElementById('fallback-container');
const subtitleText = document.getElementById('subtitle-text');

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

function redactAuthText(text) {
  return safeToString(text)
    .replace(
      /(^|[^A-Za-z0-9_])users\/(?!\[REDACTED\](?:$|[/\s"'`)=:,;&?}\]#]))[^/\s"'`)=:,;&?}\]#]+/g,
      '$1users/[REDACTED]'
    )
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[REDACTED_EMAIL]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED_TOKEN]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[REDACTED_TOKEN]');
}

function setStatus(message, type) {
  statusBox.className = 'status-box status-' + type;
  statusBox.textContent = message;
}

const validation = validateLoopbackParams(window.location.search);

if (!validation.valid) {
  subtitleText.textContent = 'This page authorizes the AIO Calender MK2 desktop app.';
  signinBtn.style.display = 'none';
  signinBtn.disabled = true;
  setStatus(
    'Invalid authorization request. Please initiate sign-in from the AIO Calender MK2 desktop application.',
    'warning'
  );
  const webLink = document.createElement('a');
  webLink.href = '/';
  webLink.className = 'fallback-link';
  webLink.textContent = 'Open AIO Calender MK2 Web';
  fallbackContainer.replaceChildren(webLink);
} else {
  let auth = null;
  let provider = null;

  try {
    const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
    auth = getAuth(app);
    provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    provider.addScope('openid');
    provider.addScope('profile');
    provider.addScope('email');
  } catch (err) {
    const safeInitMsg = redactAuthText(typeof err?.message === 'string' ? err.message : '');
    setStatus('Failed to initialize Firebase Auth: ' + (safeInitMsg || err?.code || 'Initialization error'), 'error');
  }

  async function handleSignIn() {
    if (!auth || !provider) return;
    signinBtn.disabled = true;
    btnText.textContent = 'Connecting to Google...';
    setStatus('Please select your Google account in the popup window...', 'info');

    try {
      const result = await signInWithPopup(auth, provider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      const idToken = credential?.idToken || result?._tokenResponse?.oauthIdToken || '';
      const accessToken = credential?.accessToken || result?._tokenResponse?.oauthAccessToken || '';

      if (!idToken && !accessToken) {
        throw new Error('Google sign-in succeeded, but no authorization tokens were returned.');
      }

      btnText.textContent = 'Sign-in Verified!';
      setStatus('Authentication successful! Transferring tokens to desktop application...', 'success');

      const callbackUrl = buildSafeLoopbackCallbackUrl({
        port: validation.port,
        state: validation.state,
        idToken,
        accessToken,
      });

      const manualLink = document.createElement('a');
      manualLink.href = callbackUrl;
      manualLink.className = 'fallback-link';
      manualLink.textContent = 'Click here if you are not automatically redirected';
      fallbackContainer.replaceChildren(manualLink);

      // Redirect to verified desktop loopback server
      window.location.href = callbackUrl;
    } catch (error) {
      const safeCode = typeof error?.code === 'string' ? error.code : '';
      const safeMsg = redactAuthText(typeof error?.message === 'string' ? error.message : '');
      console.error('Sign-in error:', safeCode || safeMsg || 'Sign-in failed');
      signinBtn.disabled = false;
      btnText.textContent = 'Continue with Google';
      if (error?.code === 'auth/popup-closed-by-user') {
        setStatus('Sign-in window closed. Click "Continue with Google" to try again.', 'warning');
      } else if (error?.code === 'auth/popup-blocked') {
        setStatus('Popup was blocked by your browser. Please click "Continue with Google" above.', 'warning');
      } else {
        setStatus('Sign-in error: ' + (safeMsg || safeCode || 'Unknown error'), 'error');
      }
    }
  }

  signinBtn.addEventListener('click', handleSignIn);
  signinBtn.focus();
}
