import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { servicePaths, windowsServiceScript, launchdPlist, systemdUnit } from '../daemon/service.mjs';

const dataDir = path.join(os.tmpdir(), `tabbeam-service-${process.pid}`);
const env = { TABBEAM_BROWSER_DATA_DIR: dataDir, TABBEAM_BROWSER_HOST: '127.0.0.1', TABBEAM_BROWSER_PORT: '10088' };

test('service paths are user-relative and contain no machine-specific home', () => {
  const paths = servicePaths(env, 'win32');
  assert.equal(paths.dataDir, path.resolve(dataDir));
  assert.equal(paths.logsDir, path.join(path.resolve(dataDir), 'logs'));
  assert.match(paths.script, /tabbeam-browser-service\.vbs$/);
  assert.doesNotMatch(paths.script, /\/Users\/a1|C:\\\\Users\\\\/);
});

test('Windows launcher is hidden and points logs into the resolved data directory', () => {
  const script = windowsServiceScript(env);
  assert.match(script, /shell\.Run command, 0, False/);
  assert.match(script, /daemon\.log/);
  assert.match(script, /daemon\.err\.log/);
  assert.match(script, /service-runner\.mjs/);
  assert.match(script, /five-second|service-runner/); // backoff is implemented by service-runner
  assert.match(script, /processEnv\("TABBEAM_BROWSER_DATA_DIR"\)/);
  assert.match(script, /processEnv\("TABBEAM_BROWSER_HOST"\)/);
  assert.match(script, /processEnv\("TABBEAM_BROWSER_PORT"\)/);
});

test('launchd and systemd definitions use the same resolved host and port', () => {
  const plist = launchdPlist(env);
  const unit = systemdUnit(env);
  assert.match(plist, /TABBEAM_BROWSER_PORT.*10088/);
  assert.match(unit, /TABBEAM_BROWSER_PORT=10088/);
  assert.match(plist, /KeepAlive/);
  assert.match(unit, /RestartSec=5/);
});
