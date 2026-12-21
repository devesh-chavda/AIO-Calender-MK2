export const PORT_REGEX = /^\d{1,5}$/;
export const STATE_REGEX = /^[a-zA-Z0-9_-]{16,128}$/;

export function validateLoopbackParams(search) {
  const params = new URLSearchParams(search || '');
  const rawPort = params.get('port');
  const rawState = params.get('state');

  if (!rawPort || !PORT_REGEX.test(rawPort)) {
    return { valid: false, reason: 'invalid_port' };
  }

  const portNum = Number(rawPort);
  if (!Number.isInteger(portNum) || portNum < 1024 || portNum > 65535) {
    return { valid: false, reason: 'port_out_of_range' };
  }

  if (!rawState || !STATE_REGEX.test(rawState)) {
    return { valid: false, reason: 'invalid_state' };
  }

  return { valid: true, port: portNum, state: rawState };
}

export function buildSafeLoopbackCallbackUrl({
  port,
  state,
  idToken = '',
  accessToken = '',
  error = '',
}) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('Invalid loopback port.');
  }
  if (typeof state !== 'string' || !STATE_REGEX.test(state)) {
    throw new Error('Invalid authorization state.');
  }

  const expectedOrigin = `http://127.0.0.1:${port}`;
  const url = new URL('/callback', expectedOrigin);

  if (error) {
    url.search = `error=${encodeURIComponent(error)}&state=${encodeURIComponent(state)}`;
  } else {
    url.search = `idToken=${encodeURIComponent(idToken)}&accessToken=${encodeURIComponent(accessToken)}&state=${encodeURIComponent(state)}`;
  }

  if (url.origin !== expectedOrigin || url.pathname !== '/callback') {
    throw new Error('Callback origin verification failed.');
  }

  return url.toString();
}
