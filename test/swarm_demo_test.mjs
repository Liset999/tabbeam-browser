import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('../demo/swarm-ops/server.mjs', import.meta.url), 'utf8');
const readme = fs.readFileSync(new URL('../demo/swarm-ops/README.md', import.meta.url), 'utf8');

test('swarm demo follows the daemon port and forwards an API token', () => {
  assert.match(source, /TABBEAM_BROWSER_PORT \|\| 10088/);
  assert.match(source, /TABBEAM_BROWSER_API_TOKEN/);
  assert.match(source, /headers\.authorization=`Bearer \$\{tabbeamToken\}`/);
  assert.doesNotMatch(source, /18765/);
  assert.doesNotMatch(readme, /18765/);
});

test('swarm demo publishes live state and reuses its work tab', () => {
  assert.match(source, /function broadcastState\(\)/);
  assert.match(source, /broadcastState\(\); return JSON\.parse\(text\)/);
  assert.match(source, /Number\.isInteger\(demoTabId\)\?\{tabId:demoTabId\}/);
  assert.match(source, /if \(!nav\?\.ok && Number\.isInteger\(demoTabId\)\)/);
});
