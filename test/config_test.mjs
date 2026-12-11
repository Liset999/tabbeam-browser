import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { makeWsUrl, resolveConfig, resolveDataDir, resolveOutputDir, validatePort } from '../daemon/config.mjs';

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

test('data and output directories support overrides and keep defaults backward-compatible', () => {
  assert.equal(resolveDataDir({}), path.join(os.homedir(), '.config', 'tabbeam-browser'));
  assert.equal(resolveOutputDir({}), path.join(os.tmpdir(), 'tabbeam-browser'));

  const customData = path.join(os.tmpdir(), 'tabbeam-custom-data');
  const legacyData = path.join(os.tmpdir(), 'tabbeam-legacy-data');
  assert.equal(
    resolveDataDir({ TABBEAM_BROWSER_DATA_DIR: customData, LANBO_BRIDGE_DATA_DIR: legacyData }),
    path.resolve(customData),
  );
  assert.equal(resolveDataDir({ LANBO_BRIDGE_DATA_DIR: legacyData }), path.resolve(legacyData));

  const customOut = path.join(os.tmpdir(), 'tabbeam-custom-out');
  const legacyOut = path.join(os.tmpdir(), 'tabbeam-legacy-out');
  assert.equal(
    resolveOutputDir({ TABBEAM_BROWSER_OUTPUT_DIR: customOut, LANBO_BRIDGE_OUTPUT_DIR: legacyOut }),
    path.resolve(customOut),
  );
  assert.equal(resolveOutputDir({ LANBO_BRIDGE_OUTPUT_DIR: legacyOut }), path.resolve(legacyOut));
});
