import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateLoopbackParams,
  buildSafeLoopbackCallbackUrl,
} from '../src/utils/authRelay.js';

const VALID_STATE = '0123456789abcdef0123456789abcdef';

test('P01: rejects open-redirect @ authority injection in port query param', () => {
  const res = validateLoopbackParams(`?port=80@attacker.example&state=${VALID_STATE}`);
  assert.equal(res.valid, false);
  assert.equal(res.reason, 'invalid_port');
});

test('P01: rejects non-numeric, privileged (<1024), zero, and >65535 ports', () => {
  for (const badPort of ['', '0', '80', '443', '1023', '65536', '99999', '1234abc', '-1']) {
    const res = validateLoopbackParams(`?port=${encodeURIComponent(badPort)}&state=${VALID_STATE}`);
    assert.equal(res.valid, false, `Expected port "${badPort}" to be rejected`);
  }
});

test('P01: rejects missing, short, oversized, or invalid-character CSRF state', () => {
  for (const badState of ['', 'short', 'a'.repeat(15), 'a'.repeat(129), 'bad$state!0123456789']) {
    const res = validateLoopbackParams(`?port=54321&state=${encodeURIComponent(badState)}`);
    assert.equal(res.valid, false, `Expected state "${badState}" to be rejected`);
  }
});

test('P01: accepts valid ephemeral ports (1024..65535) and valid state', () => {
  const minPort = validateLoopbackParams(`?port=1024&state=${VALID_STATE}`);
  assert.deepEqual(minPort, { valid: true, port: 1024, state: VALID_STATE });

  const maxPort = validateLoopbackParams(`?port=65535&state=valid_State-1234567890`);
  assert.deepEqual(maxPort, { valid: true, port: 65535, state: 'valid_State-1234567890' });
});

test('P01: buildSafeLoopbackCallbackUrl enforces 127.0.0.1:<port>/callback origin', () => {
  const urlStr = buildSafeLoopbackCallbackUrl({
    port: 49152,
    state: VALID_STATE,
    idToken: 'id+tok/123=',
    accessToken: 'acc&tok=456',
  });
  const parsed = new URL(urlStr);
  assert.equal(parsed.origin, 'http://127.0.0.1:49152');
  assert.equal(parsed.pathname, '/callback');
  assert.equal(parsed.searchParams.get('idToken'), 'id+tok/123=');
  assert.equal(parsed.searchParams.get('accessToken'), 'acc&tok=456');
  assert.equal(parsed.searchParams.get('state'), VALID_STATE);

  assert.throws(() => buildSafeLoopbackCallbackUrl({ port: 80, state: VALID_STATE }));
  assert.throws(() => buildSafeLoopbackCallbackUrl({ port: 50000, state: 'bad' }));
});
