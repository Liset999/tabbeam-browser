import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'bin', 'cli.mjs');

test('CLI documents status, doctor, and extension path diagnostics', () => {
  const out = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /tabbeam-browser status/);
  assert.match(out.stdout, /tabbeam-browser doctor/);
  assert.match(out.stdout, /tabbeam-browser extension-path/);
});

test('CLI status reports a concise unreachable-daemon error', () => {
  const out = spawnSync(process.execPath, [cli, 'status'], {
    encoding: 'utf8',
    env: { ...process.env, TABBEAM_BROWSER_PORT: '1' },
  });
  assert.equal(out.status, 1);
  assert.match(out.stderr, /daemon status failed/);
  assert.doesNotMatch(out.stderr, /Error:\s+Error/);
});
