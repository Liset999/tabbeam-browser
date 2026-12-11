import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWsUrl, resolveConfig, validatePort } from '../daemon/config.mjs';

test('configuration prefers TABBEAM names and keeps LANBO names compatible', () => {
  assert.deepEqual(resolveConfig({
    TABBEAM_BROWSER_HOST: '127.0.0.2',
    TABBEAM_BROWSER_PORT: '10123',
    LANBO_BRIDGE_HOST: '127.0.0.3',
    LANBO_BRIDGE_PORT: '10124',
  }), {
    host: '127.0.0.2',
    port: 10123,
    wsUrl: 'ws://127.0.0.2:10123/ws',
    apiToken: '',
  });
  assert.equal(resolveConfig({ LANBO_BRIDGE_HOST: 'localhost', LANBO_BRIDGE_PORT: '10124' }).wsUrl, 'ws://localhost:10124/ws');
});

test('configuration rejects malformed ports with a human-readable message', () => {
  assert.throws(() => validatePort('10088x'), /Invalid port '10088x'.*1 to 65535/);
  assert.throws(() => validatePort('0'), /Invalid port '0'.*1 to 65535/);
  assert.equal(makeWsUrl('::1', 10088), 'ws://[::1]:10088/ws');
});
