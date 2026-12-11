import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { pairingTargets } from '../daemon/server.mjs';

const LOCAL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'extension', 'pairing.local.json');

test('pairingTargets includes the repo-local file for a normal daemon', () => {
  assert.ok(pairingTargets({}).includes(LOCAL));
});

test('pairingTargets skips the repo-local file when TABBEAM_BROWSER_SKIP_LOCAL_PAIRING=1', () => {
  const targets = pairingTargets({ TABBEAM_BROWSER_SKIP_LOCAL_PAIRING: '1' });
  assert.ok(!targets.includes(LOCAL));
  assert.equal(targets.length, 1);
});

test('pairingTargets skips the repo-local file when HOME is substituted (tests, sandboxes)', () => {
  const fakeHome = path.join(os.tmpdir(), 'tabbeam-fake-home-check');
  const script = `import('${path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'daemon', 'server.mjs')}').then((m) => console.log(JSON.stringify(m.pairingTargets())))`;
  const out = spawnSync(process.execPath, ['-e', script], { env: { ...process.env, HOME: fakeHome }, encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  const targets = JSON.parse(out.stdout.trim().split('\n').pop());
  assert.ok(!targets.includes(LOCAL), 'a fake-HOME daemon must not rewrite the developer extension pairing file');
  assert.ok(targets[0].startsWith(fakeHome));
});
