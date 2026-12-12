import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('../demo/swarm-ops/server.mjs', import.meta.url), 'utf8');
const readme = fs.readFileSync(new URL('../demo/swarm-ops/README.md', import.meta.url), 'utf8');
const index = fs.readFileSync(new URL('../demo/swarm-ops/index.html', import.meta.url), 'utf8');
const mcp = fs.readFileSync(new URL('../daemon/mcp.mjs', import.meta.url), 'utf8');
const daemon = fs.readFileSync(new URL('../daemon/server.mjs', import.meta.url), 'utf8');
const background = fs.readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8');

test('swarm demo follows the daemon port and forwards an API token', () => {
  assert.match(source, /TABBEAM_BROWSER_PORT \|\| 10088/);
  assert.match(source, /TABBEAM_BROWSER_API_TOKEN/);
  assert.match(source, /headers\.authorization=`Bearer \$\{tabbeamToken\}`/);
  assert.doesNotMatch(source, /18765/);
  assert.doesNotMatch(readme, /18765/);
});

test('swarm demo publishes live state and reuses its work tab', () => {
  assert.match(source, /function broadcastState\(\)/);
  assert.match(source, /broadcastState\(\)\s*;\s*return JSON\.parse\(text\)/);
  assert.match(source, /Number\.isInteger\(demoTabId\)\?\{tabId:demoTabId\}/);
  assert.match(source, /if\s*\(!nav\?\.ok\s*&&\s*Number\.isInteger\(demoTabId\)\)/);
});

test('swarm demo exposes real phase states, compact comparison, and local audio controls', () => {
  assert.match(index, /id="audio-toggle"/);
  assert.match(index, /id="compact-bar"/);
  assert.match(index, /phaseAgents/);
  assert.match(index, /startAudio/);
  assert.match(source, /sound:true/);
});

test('v1.4.9 exposes fast navigation, batch terminal snapshots, and write receipts', () => {
  assert.match(mcp, /wait_until/);
  assert.match(mcp, /wait_for/);
  assert.match(mcp, /include_snapshot/);
  assert.match(daemon, /args\.include_snapshot/);
  assert.match(background, /waitUntil/);
  assert.match(background, /document\.readyState/);
  assert.doesNotMatch(background, /domcontentloaded.*change\.status === 'loading'.*settle/);
  assert.match(background, /addWriteSummary/);
});
