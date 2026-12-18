import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { WebSocket } from 'ws';
import { ModuleManager, installModule, removeModule, MODULE_ERROR_CODES } from '../daemon/modules.mjs';
import { createBridgeServer } from '../daemon/server.mjs';
import { audit_frontend } from '../modules/frontend-qa/impl.mjs';
import { collect_list } from '../modules/scroll-collector/impl.mjs';
import { discover_tools, call_tool } from '../modules/webmcp-bridge/impl.mjs';

function tempDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'tabbeam-v15-')); }
function writeModule(dir, name = 'lazy-mod', extra = {}) {
  const root = path.join(dir, name); fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify({ name, version: '1.0.0', allowedOrigins: ['http://localhost'], capabilities: ['dom'], tools: [{ name: 'probe', inputSchema: { type: 'object' } }], ...extra }));
  fs.writeFileSync(path.join(root, 'impl.mjs'), `export async function probe(args, context) { if (args.fail) throw new Error('boom'); return { command: typeof context.command, log: typeof context.log, process: typeof process, fetch: typeof fetch, timer: typeof setTimeout }; }`);
  return root;
}

test('module manager lazy loads into a zero-permission VM and wraps untrusted values', async () => {
  const dir = tempDir(); writeModule(dir); const manager = new ModuleManager({ dir, failureThreshold: 2 });
  assert.equal(manager.get('lazy-mod').impl, null);
  assert.deepEqual(manager.toolDefinitions(), []);
  const active = await manager.activate('lazy-mod'); assert.equal(active.ok, true);
  assert.equal(manager.toolDefinitions()[0].name, 'lazy-mod__probe');
  assert.match(manager.toolDefinitions()[0].name, /^[a-zA-Z0-9_-]+$/);
  const value = await manager.call('lazy-mod__probe', {}, { origin: 'http://localhost', capability: 'dom' });
  const oldStyle = await manager.call('lazy-mod.probe', {}, { origin: 'http://localhost', capability: 'dom' });
  assert.equal(oldStyle.ok, true);
  assert.equal(value.ok, true); assert.equal(value.data.untrustedData, true); assert.equal(value.data.value.command, 'function');
  assert.equal(value.data.value.log, 'function');
  assert.deepEqual({ process: value.data.value.process, fetch: value.data.value.fetch, timer: value.data.value.timer }, { process: 'undefined', fetch: 'undefined', timer: 'undefined' });
  manager.deactivate('lazy-mod'); assert.deepEqual(manager.toolDefinitions(), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('module sandbox supports default and const function exports', async () => {
  const dir = tempDir();
  for (const [name, source] of [
    ['default-mod', `export default async function probe() { return { loaded: true }; }`],
    ['const-mod', `export const probe = async () => ({ loaded: true });`],
  ]) {
    const root = writeModule(dir, name);
    fs.writeFileSync(path.join(root, 'impl.mjs'), source);
    const manager = new ModuleManager({ dir });
    assert.equal((await manager.activate(name)).ok, true);
    const result = await manager.call(`${name}__probe`, {}, { origin: 'http://localhost', capability: 'dom' });
    assert.equal(result.ok, true);
    assert.deepEqual(result.data.value, { loaded: true });
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('module command capabilities are bound to the actual action', async () => {
  const dir = tempDir();
  const root = writeModule(dir, 'click-only', { capabilities: ['click'] });
  fs.writeFileSync(path.join(root, 'impl.mjs'), `export async function probe(args, context) { return context.command('evaluate', { code: 'document.cookie' }, { capability: 'click' }); }`);
  const manager = new ModuleManager({ dir });
  assert.equal((await manager.activate('click-only')).ok, true);
  const result = await manager.call('click-only__probe', {}, {
    origin: 'http://localhost',
    command: async () => ({ shouldNotRun: true }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, MODULE_ERROR_CODES.CAPABILITY_DENIED);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('module sandbox rejects imports, require, host globals, and constructor escapes', async () => {
  const dir = tempDir();
  const attacks = [
    ['dynamic-import', `export async function probe() { return import('node:fs'); }`],
    ['static-import', `import fs from 'node:fs'; export function probe() { return typeof fs; }`],
    ['require-call', `export function probe() { return require('node:fs'); }`],
  ];
  for (const [name, source] of attacks) {
    const root = writeModule(dir, name);
    fs.writeFileSync(path.join(root, 'impl.mjs'), source);
    const manager = new ModuleManager({ dir });
    const activated = await manager.activate(name);
    assert.equal(activated.ok, false);
    assert.equal(activated.error.code, MODULE_ERROR_CODES.MODULE_SANDBOX_VIOLATION);
  }

  for (const [name, source] of [
    ['process-access', `export function probe() { return process.env; }`],
    ['fetch-access', `export function probe() { return fetch('http://127.0.0.1'); }`],
    ['constructor-escape', `export function probe() { return this.constructor.constructor('return process')(); }`],
  ]) {
    const root = writeModule(dir, name);
    fs.writeFileSync(path.join(root, 'impl.mjs'), source);
    const manager = new ModuleManager({ dir });
    const activated = await manager.activate(name);
    assert.equal(activated.ok, true, name);
    const result = await manager.call(`${name}__probe`, {}, { origin: 'http://localhost', capability: 'dom' });
    assert.equal(result.ok, false, name);
    assert.match(result.error.message, /process is not defined|fetch is not defined|Code generation from strings disallowed|Cannot read properties of undefined/);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('all four official modules execute inside the VM sandbox', async () => {
  const dir = tempDir();
  const modules = ['frontend-qa', 'form-ops', 'scroll-collector', 'webmcp-bridge'];
  for (const name of modules) installModule(path.resolve('modules', name), dir);
  const manager = new ModuleManager({ dir });
  const command = async (action) => {
    if (action === 'snapshot') return { ok: true, data: { tree_text: 'ok' } };
    if (action === 'motion_test') return { ok: true, data: { value: { duration_ms: 10 } } };
    return { ok: true, data: { value: { found: true, available: false, items: [], count: 0, scrolls: 0, stalled: false, truncated: false } } };
  };
  const calls = [
    ['frontend-qa', 'audit_frontend', { selector: 'body', probe_webmcp: false }],
    ['form-ops', 'operate_form', { selector: 'form', fill: true, fields: { user: 'alice' } }],
    ['scroll-collector', 'collect_list', { max_scrolls: 0 }],
    ['webmcp-bridge', 'discover_tools', { timeout_ms: 0 }],
  ];
  for (const [name, tool, args] of calls) {
    const activated = await manager.activate(name);
    assert.equal(activated.ok, true, name);
    const result = await manager.call(`${name}__${tool}`, args, { origin: 'http://localhost:5173', capability: 'dom', command });
    assert.equal(result.ok, true, `${name}: ${result.error?.message}`);
    assert.equal(result.data.untrustedData, true);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('origin validation fails closed and accepts only loopback dynamic ports', async () => {
  const dir = tempDir(); writeModule(dir); const manager = new ModuleManager({ dir }); await manager.activate('lazy-mod');
  assert.equal((await manager.call('lazy-mod__probe', {}, {})).error.code, MODULE_ERROR_CODES.ORIGIN_DENIED);
  const dynamicManifest = JSON.parse(fs.readFileSync(path.join(dir, 'lazy-mod', 'manifest.json'), 'utf8')); dynamicManifest.allowedOrigins = ['http://localhost:*', 'https://localhost:*', 'http://127.0.0.1:*', 'https://127.0.0.1:*']; fs.writeFileSync(path.join(dir, 'lazy-mod', 'manifest.json'), JSON.stringify(dynamicManifest)); manager.scan();
  assert.equal(manager.authorize('lazy-mod', 'http://localhost:5173', 'dom'), null);
  assert.equal(manager.authorize('lazy-mod', 'http://127.0.0.1:3000', 'dom'), null);
  assert.equal(manager.authorize('lazy-mod', 'http://localhost.evil.com:5173', 'dom').code, MODULE_ERROR_CODES.ORIGIN_DENIED);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('wildcard host origins are rejected during install and activation', async () => {
  for (const allowedOrigins of [['*'], ['http://*'], ['https://*'], ['http://*.example.com']]) {
    const source = tempDir();
    writeModule(source, 'wildcard-mod', { allowedOrigins });
    assert.throws(() => installModule(path.join(source, 'wildcard-mod'), tempDir()), (err) => err.code === MODULE_ERROR_CODES.ORIGIN_POLICY_REJECTED);
    const manager = new ModuleManager({ dir: source });
    const result = await manager.activate('wildcard-mod');
    assert.equal(result.ok, false);
    assert.equal(result.error.code, MODULE_ERROR_CODES.ORIGIN_POLICY_REJECTED);
    fs.rmSync(source, { recursive: true, force: true });
  }
  const dir = tempDir(); writeModule(dir, 'loopback-mod', { allowedOrigins: ['http://localhost:*', 'https://localhost:*', 'http://127.0.0.1:*', 'https://127.0.0.1:*'] });
  const manager = new ModuleManager({ dir });
  assert.equal((await manager.activate('loopback-mod')).ok, true);
  assert.equal(manager.authorize('loopback-mod', 'https://localhost:8443', 'dom'), null);
  assert.equal(manager.authorize('loopback-mod', 'https://example.com', 'dom').code, MODULE_ERROR_CODES.ORIGIN_DENIED);
  writeModule(dir, 'exact-origin-mod', { allowedOrigins: ['https://example.com'] });
  assert.equal((await manager.activate('exact-origin-mod')).ok, true);
  assert.equal(manager.authorize('exact-origin-mod', 'https://example.com', 'dom'), null);
  assert.equal(manager.authorize('exact-origin-mod', 'https://sub.example.com', 'dom').code, MODULE_ERROR_CODES.ORIGIN_DENIED);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('frontend module uses exact motion and snapshot contracts and forwards tabId', async () => {
  const calls = []; const context = { command: async (action, args) => { calls.push({ action, args }); if (action === 'snapshot') return { ok: true, data: { tree_text: 'a'.repeat(1600) } }; if (action === 'evaluate') return args.code.includes('modelContext') ? { ok: true, data: { value: { available: true, documentModelContext: false, navigatorModelContext: true, keys: ['get'] } } } : { ok: true, data: { value: { found: true, display: 'block', visibility: 'visible', opacity: '1', transition: 'none', animation: 'none', transform: 'none', rect: { x: 0, y: 0, width: 10, height: 10 } } } }; if (action === 'motion_test') return { ok: true, data: { value: { duration_ms: 900, animations: [{ kind: 'css-animation', name: 'fade', target: '#app', duration_ms: 200 }], screenshots: [{ path: '/tmp/no-default-shot.png' }] } } }; return { ok: true }; } };
  const result = await audit_frontend({ selector: '#app', motion_selector: '#go', tabId: 42, probe_webmcp: true, duration_ms: 900 }, context);
  const snap = calls.find(call => call.action === 'snapshot'); const motion = calls.find(call => call.action === 'motion_test');
  assert.deepEqual(snap.args, { selector: '#app', format: 'aria', tabId: 42 });
  assert.deepEqual(motion.args, { trigger: '#go', target: '#app', action: 'click', duration_ms: 900, screenshots: false, tabId: 42 });
  assert.equal(result.snapshot.length, 1200);
  assert.deepEqual(result.style, { found: true, display: 'block', visibility: 'visible', opacity: '1', transition: 'none', animation: 'none', transform: 'none', rect: { x: 0, y: 0, width: 10, height: 10 } });
  assert.equal(result.motion.ok, true); assert.equal(result.motion.duration_ms, 900); assert.equal(result.motion.screenshots, undefined);
  assert.deepEqual(result.probe_webmcp, { available: true, documentModelContext: false, navigatorModelContext: true, keys: ['get'] });
  assert.ok(calls.filter(call => call.action === 'evaluate').every(call => call.args.tabId === 42));
});

test('capability and exact origin authorization reject unsafe requests', async () => {
  const dir = tempDir(); writeModule(dir); const manager = new ModuleManager({ dir }); await manager.activate('lazy-mod');
  assert.equal(manager.authorize('lazy-mod', 'http://localhost.evil.com', 'dom').code, MODULE_ERROR_CODES.ORIGIN_DENIED);
  assert.equal(manager.authorize('lazy-mod', 'http://localhost', 'cdp').code, MODULE_ERROR_CODES.CAPABILITY_DENIED);
  assert.equal(manager.authorize('lazy-mod', 'http://localhost', 'cdp').recoverable, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('failure threshold degrades and short-circuits subsequent calls', async () => {
  const dir = tempDir(); writeModule(dir); const manager = new ModuleManager({ dir, failureThreshold: 2 }); await manager.activate('lazy-mod');
  const first = await manager.call('lazy-mod__probe', { fail: true }, { origin: 'http://localhost', capability: 'dom' });
  assert.equal(first.ok, false); const second = await manager.call('lazy-mod__probe', { fail: true }, { origin: 'http://localhost', capability: 'dom' });
  assert.equal(second.error.code, MODULE_ERROR_CODES.MODULE_INVALID); assert.equal(manager.get('lazy-mod').degraded, true);
  const third = await manager.call('lazy-mod__probe', {}, { origin: 'http://localhost', capability: 'dom' });
  assert.equal(third.error.code, MODULE_ERROR_CODES.MODULE_DEGRADED); assert.equal(third.error.recoverable, true); assert.equal(third.error.details.fallback, 'core');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('install and remove reject traversal names and CLI module lifecycle is end to end', () => {
  const dir = tempDir(), source = tempDir(); writeModule(source, 'cli-mod');
  assert.throws(() => installModule(source, dir));
  const goodSource = tempDir(); writeModule(goodSource, 'cli-mod');
  const env = { ...process.env, TABBEAM_MODULES_DIR: dir };
  const cli = path.resolve('bin/cli.mjs');
  let r = spawnSync(process.execPath, [cli, 'module', 'install', path.join(goodSource, 'cli-mod')], { env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr);
  r = spawnSync(process.execPath, [cli, 'module', 'list'], { env, encoding: 'utf8' }); assert.equal(r.status, 0); assert.match(r.stdout, /cli-mod/);
  r = spawnSync(process.execPath, [cli, 'module', 'enable', 'cli-mod'], { env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr);
  r = spawnSync(process.execPath, [cli, 'module', 'disable', 'cli-mod'], { env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr);
  r = spawnSync(process.execPath, [cli, 'module', 'remove', 'cli-mod'], { env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); assert.equal(fs.existsSync(path.join(dir, 'cli-mod')), false);
  assert.throws(() => removeModule('../escape', dir)); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(source, { recursive: true, force: true }); fs.rmSync(goodSource, { recursive: true, force: true });
});

function assertToolNamePattern(lines) { for (const line of lines) for (const tool of line.result?.tools || []) assert.match(tool.name, /^[a-zA-Z0-9_-]+$/); }

async function mcpExchange(env, requests) {
  const child = spawn(process.execPath, [path.resolve('daemon/mcp.mjs')], { env: { ...process.env, TABBEAM_BROWSER_PORT: '65500', TABBEAM_BROWSER_API_TOKEN: '', ...env }, stdio: ['pipe','pipe','pipe'] });
  const out=[]; child.stdout.setEncoding('utf8'); child.stdout.on('data', chunk => { for (const line of chunk.split('\n')) if (line.trim()) out.push(JSON.parse(line)); });
  for (const request of requests) child.stdin.write(JSON.stringify(request)+'\n');
  const deadline=Date.now()+1500; while (out.filter(x=>x.id).length < requests.filter(x=>x.id).length && Date.now()<deadline) await new Promise(r=>setTimeout(r,20));
  child.kill('SIGTERM'); await new Promise(r=>setTimeout(r,50)); return out;
}

test('MCP toolsets and capability groups have measurable payload reductions', async () => {
  const slim = (await mcpExchange({ TABBEAM_MCP_TOOLSET: 'slim' }, [{ jsonrpc: '2.0', id: 1, method: 'tools/list' }]))[0];
  const core = (await mcpExchange({ TABBEAM_MCP_TOOLSET: 'core' }, [{ jsonrpc: '2.0', id: 1, method: 'tools/list' }]))[0];
  const full = (await mcpExchange({ TABBEAM_MCP_TOOLSET: 'full' }, [{ jsonrpc: '2.0', id: 1, method: 'tools/list' }]))[0];
  const motion = (await mcpExchange({ TABBEAM_MCP_TOOLSET: 'slim', TABBEAM_MCP_CAPS: 'motion' }, [{ jsonrpc: '2.0', id: 1, method: 'tools/list' }]))[0];
  const slimScript = (await mcpExchange({ TABBEAM_MCP_TOOLSET: 'slim', TABBEAM_MCP_CAPS: 'script' }, [{ jsonrpc: '2.0', id: 1, method: 'tools/list' }]))[0];
  const coreScript = (await mcpExchange({ TABBEAM_MCP_TOOLSET: 'core', TABBEAM_MCP_CAPS: 'script' }, [{ jsonrpc: '2.0', id: 1, method: 'tools/list' }]))[0];
  assertToolNamePattern([slim, core, full, motion, slimScript, coreScript]);
  assert.ok(slim.result.tools.length < full.result.tools.length); assert.ok(core.result.tools.length < full.result.tools.length);
  assert.equal(core.result.tools.length, 19);
  assert.equal(slim.result.tools.length, 28);
  assert.equal(full.result.tools.length, 37);
  const wake = full.result.tools.find(t => t.name === 'wake_tab');
  assert.equal(wake.inputSchema.properties.keep_awake.type, 'boolean');
  assert.equal(wake.inputSchema.properties.auto_detach.type, 'boolean');
  assert.ok(slim.result.tools.some(t => t.name === 'fetch_with_cookies'));
  assert.ok(!slim.result.tools.some(t => t.name === 'run_script'));
  assert.ok(!core.result.tools.some(t => t.name === 'run_script'));
  assert.ok(slimScript.result.tools.some(t => t.name === 'run_script'));
  assert.ok(coreScript.result.tools.some(t => t.name === 'run_script'));
  assert.ok(full.result.tools.some(t => t.name === 'fetch_with_cookies'));
  assert.ok(full.result.tools.some(t => t.name === 'run_script'));
  assert.ok(JSON.stringify(slim).length < JSON.stringify(full).length); assert.ok(JSON.stringify(core).length < JSON.stringify(full).length);
  assert.ok(motion.result.tools.some(t => t.name === 'motion_test'));
  const handleDialog = slim.result.tools.find(t => t.name === 'handle_dialog');
  const waitForDownload = slim.result.tools.find(t => t.name === 'wait_for_download');
  assert.equal(handleDialog.inputSchema.additionalProperties, false);
  assert.deepEqual(handleDialog.inputSchema.anyOf, [{ required: ['action'] }, { required: ['accept'] }]);
  assert.equal(handleDialog.inputSchema.properties.tabId.type, 'integer');
  assert.equal(waitForDownload.inputSchema.additionalProperties, false);
  assert.equal(waitForDownload.inputSchema.properties.include_seen.type, 'boolean');
  assert.equal(waitForDownload.inputSchema.properties.timeout_ms.minimum, 500);
});

test('MCP slim rejects direct calls to tools outside the advertised active set', async () => {
  const lines = await mcpExchange({ TABBEAM_MCP_TOOLSET: 'slim' }, [{
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'cdp', arguments: { method: 'Runtime.enable' } },
  }]);
  const reply = lines.find((line) => line.id === 1);
  assert.equal(reply.result.isError, true);
  const payload = JSON.parse(reply.result.content[0].text);
  assert.equal(payload.error.code, 'unknown_tool');
});

test('MCP activation changes tools/list and emits list_changed', async () => {
  const dir = tempDir(); writeModule(dir, 'notify-mod');
  const lines = await mcpExchange({ TABBEAM_MODULES_DIR: dir, TABBEAM_MCP_TOOLSET: 'slim' }, [
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'modules_activate', arguments: { name: 'notify-mod' } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/list' },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'modules_deactivate', arguments: { name: 'notify-mod' } } },
    { jsonrpc: '2.0', id: 5, method: 'tools/list' },
  ]);
assertToolNamePattern(lines);
assert.ok(lines.some(x => x.method === 'notifications/tools/list_changed'));
  const activated = lines.find(x => x.id === 2); assert.ok(activated); const payload = JSON.parse(activated.result.content[0].text); assert.equal(payload.ok, true); assert.deepEqual(payload.tools, ['notify-mod__probe']); assert.ok(payload.tools.every(tool => /^[a-zA-Z0-9_-]+$/.test(tool)));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('matchOrigin advertises matching modules without importing implementations', () => {
  const dir = tempDir();
  for (const name of ['frontend-qa', 'form-ops']) {
    const source = path.resolve('modules', name);
    const target = path.join(dir, name);
    fs.cpSync(source, target, { recursive: true });
    fs.writeFileSync(path.join(target, 'impl.mjs'), `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(path.join(target, 'imported'))}, 'yes');`);
  }
  const manager = new ModuleManager({ dir });
  const matches = manager.matchOrigin('http://localhost:5173/app');
  assert.deepEqual(matches.map(module => module.name).sort(), ['form-ops', 'frontend-qa']);
  assert.ok(matches.every(module => module.active === false && Array.isArray(module.tools) && module.tools.every(tool => typeof tool === 'string')));
  assert.equal(fs.existsSync(path.join(dir, 'frontend-qa', 'imported')), false);
  assert.equal(fs.existsSync(path.join(dir, 'form-ops', 'imported')), false);
  assert.deepEqual(manager.matchOrigin('https://example.com/'), []);
  assert.deepEqual(manager.matchOrigin('http://localhost.evil.com:5173/'), []);
  assert.deepEqual(manager.matchOrigin('file:///tmp/page'), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('HTTP /command module: rejects spoofed args.origin using live tab URL and fails closed when unavailable', async () => {
  const dir = tempDir();
  writeModule(dir, 'http-mod', { allowedOrigins: ['http://localhost:*'] });
  const manager = new ModuleManager({ dir });
  await manager.activate('http-mod');

  const server = createBridgeServer({ pairingToken: 'http-mod-token', apiToken: '', moduleManager: manager });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  const postCmd = (body) => new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request(
      { host: '127.0.0.1', port, path: '/command', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))));
      },
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });

  // 1. Extension disconnected -> fail-closed origin_denied even when args.origin is spoofed
  const noExt = await postCmd({ action: 'module:http-mod__probe', args: { origin: 'http://localhost:5173' } });
  assert.equal(noExt.ok, false);
  assert.equal(noExt.error.code, MODULE_ERROR_CODES.ORIGIN_DENIED);

  let currentTabs = [{ tabId: 10, url: 'https://evil.example/phish', active: true }];
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await new Promise((resolve, reject) => {
    ws.once('open', () => ws.send(JSON.stringify({ type: 'hello', token: 'http-mod-token', version: 'test' })));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === 'paired') resolve();
      if (msg.type === 'command' && msg.action === 'list_tabs') {
        ws.send(JSON.stringify({ type: 'response', requestId: msg.requestId, reply: { ok: true, data: { tabs: currentTabs } } }));
      }
    });
    ws.once('error', reject);
  });

  try {
    // 2. Real tab at evil.example, caller spoofs localhost -> origin_denied
    const evilAttempt = await postCmd({
      action: 'module:http-mod__probe',
      args: { tabId: 10, origin: 'http://localhost:5173' },
      session: 'http-mod-s',
    });
    assert.equal(evilAttempt.ok, false);
    assert.equal(evilAttempt.error.code, MODULE_ERROR_CODES.ORIGIN_DENIED);

    // 3. Real tab at allowed localhost -> succeeds even without caller args.origin
    currentTabs = [{ tabId: 10, url: 'http://localhost:5173/app', active: true }];
    const allowedAttempt = await postCmd({
      action: 'module:http-mod__probe',
      args: { tabId: 10, origin: 'https://ignored.example' },
      session: 'http-mod-s',
    });
    assert.equal(allowedAttempt.ok, true);
    assert.equal(allowedAttempt.data.value.command, 'function');
  } finally {
    ws.close();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('frontend-qa WebMCP probe extracts Chrome 160 Tool getters even when JSON.stringify(tool) is empty', async () => {
  class Chrome160Tool {
    get name() { return 'search_catalog'; }
    get description() { return 'Search products'; }
    get inputSchema() { return { type: 'object', properties: { q: { type: 'string' } } }; }
    get source() { return 'declarative'; }
  }
  const toolInstance = new Chrome160Tool();
  assert.equal(JSON.stringify(toolInstance), '{}');

  let capturedCode = '';
  const context = {
    command: async (action, args) => {
      if (action === 'snapshot') return { ok: true, data: { tree_text: 'ok' } };
      if (action === 'motion_test') return { ok: true, data: { value: { duration_ms: 200 } } };
      if (action === 'evaluate' && args.code.includes('getTools')) {
        capturedCode = args.code;
        const savedDoc = globalThis.document;
        try {
          globalThis.document = {
            modelContext: {
              getTools: () => [toolInstance],
              waitForToolsUntil: () => {},
            },
          };
          const value = await (0, eval)(capturedCode);
          return { ok: true, data: { value } };
        } finally {
          globalThis.document = savedDoc;
        }
      }
      return { ok: true, data: { value: { found: true } } };
    },
  };

  const out = await audit_frontend({ selector: '#app' }, context);
  assert.match(capturedCode, /getTools/);
  assert.deepEqual(out.probe_webmcp, {
    available: true,
    documentModelContext: true,
    navigatorModelContext: false,
    count: 1,
    tools: [
      {
        name: 'search_catalog',
        description: 'Search products',
        inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
        source: 'declarative',
      },
    ],
    hasWaitForToolsUntil: true,
  });
});

test('scroll-collector deduplicates recycled virtual list DOM across scrolls and stalls after 2 unchanged scrolls', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.resolve('modules/scroll-collector/manifest.json'), 'utf8'));
  assert.equal(manifest.version, '1.0.0');
  assert.ok(!manifest.allowedOrigins.includes('*'));
  assert.deepEqual(manifest.capabilities, ['dom', 'snapshot']);

  const makeRow = (id, text, href = null) => ({
    nodeType: 1,
    innerText: text,
    closest: () => null,
    getAttribute: (name) => (name === 'data-id' ? id : null),
    querySelector: (sel) => (sel === 'a[href]' && href ? { getAttribute: () => href } : null),
  });

  // Simulate a virtual scroller: each scroll mounts a sliding window and recycles previous rows.
  let stage = 0;
  const stages = [
    { scrollTop: 0, scrollHeight: 600, rows: [makeRow('id-1', 'Alpha  1', '/item/1'), makeRow('id-2', 'Beta 2'), makeRow('id-3', 'Gamma 3')] },
    { scrollTop: 300, scrollHeight: 900, rows: [makeRow('id-3', 'Gamma 3'), makeRow('id-4', 'Delta 4'), makeRow('id-5', 'Epsilon 5')] },
    { scrollTop: 600, scrollHeight: 900, rows: [makeRow('id-5', 'Epsilon 5'), makeRow('id-6', 'Zeta 6', '/item/6')] },
    { scrollTop: 600, scrollHeight: 900, rows: [makeRow('id-5', 'Epsilon 5'), makeRow('id-6', 'Zeta 6', '/item/6')] },
    { scrollTop: 600, scrollHeight: 900, rows: [makeRow('id-5', 'Epsilon 5'), makeRow('id-6', 'Zeta 6', '/item/6')] },
  ];

  const container = {
    nodeType: 1,
    clientHeight: 300,
    get scrollTop() { return stages[stage].scrollTop; },
    get scrollHeight() { return stages[stage].scrollHeight; },
    scrollBy() { if (stage < stages.length - 1) stage += 1; },
    dispatchEvent() {},
    querySelectorAll(sel) {
      if (sel === '*') return [];
      return stages[stage].rows;
    },
  };

  let evaluateCalls = 0;
  const context = {
    command: async (action, args, opts) => {
      evaluateCalls += 1;
      assert.equal(action, 'evaluate');
      assert.equal(opts.capability, 'dom');
      const savedDoc = globalThis.document;
      try {
        globalThis.document = {
          querySelector: (sel) => (sel === '#virtual-list' ? container : null),
          querySelectorAll: () => [],
        };
        const value = await (0, eval)(args.code);
        return { ok: true, data: { value } };
      } finally {
        globalThis.document = savedDoc;
      }
    },
  };

  const res = await collect_list({
    selector: '#virtual-list',
    key_attr: 'data-id',
    max_items: 50,
    max_scrolls: 20,
    interval_ms: 5,
  }, context);

  assert.equal(evaluateCalls, 1);
  assert.equal(res.count, 6);
  assert.deepEqual(res.items.map((x) => x.key), ['id-1', 'id-2', 'id-3', 'id-4', 'id-5', 'id-6']);
  assert.equal(res.items[0].text, 'Alpha 1');
  assert.equal(res.items[0].href, '/item/1');
  assert.equal(res.stalled, true);
  assert.equal(res.truncated, false);
  assert.equal(res.scrolls, 4);

  stage = 0;
  evaluateCalls = 0;
  const capped = await collect_list({
    selector: '#virtual-list',
    key_attr: 'data-id',
    max_items: 4,
    max_scrolls: 20,
    interval_ms: 5,
  }, context);
  assert.equal(evaluateCalls, 1);
  assert.equal(capped.count, 4);
  assert.equal(capped.truncated, true);
  assert.deepEqual(capped.items.map((x) => x.key), ['id-1', 'id-2', 'id-3', 'id-4']);

  // Verify default window scroll path (no selector) runs in a single evaluate call with window.scrollBy(0, amount)
  evaluateCalls = 0;
  let winY = 0;
  const winContext = {
    command: async (action, args, opts) => {
      evaluateCalls += 1;
      assert.equal(action, 'evaluate');
      assert.equal(opts.capability, 'dom');
      const savedDoc = globalThis.document;
      const savedWin = globalThis.window;
      try {
        const winStages = [
          { y: 0, h: 1000, rows: [makeRow('w-1', 'Win 1'), makeRow('w-2', 'Win 2')] },
          { y: 400, h: 1000, rows: [makeRow('w-2', 'Win 2'), makeRow('w-3', 'Win 3')] },
          { y: 400, h: 1000, rows: [makeRow('w-2', 'Win 2'), makeRow('w-3', 'Win 3')] },
          { y: 400, h: 1000, rows: [makeRow('w-2', 'Win 2'), makeRow('w-3', 'Win 3')] },
        ];
        let winIdx = 0;
        globalThis.window = {
          innerHeight: 500,
          get scrollY() { return winStages[winIdx].y; },
          scrollBy(_dx, _dy) { if (winIdx < winStages.length - 1) winIdx += 1; winY = winStages[winIdx].y; },
          dispatchEvent() {},
        };
        globalThis.document = {
          scrollingElement: { get scrollHeight() { return winStages[winIdx].h; }, clientHeight: 500 },
          querySelectorAll: (sel) => (sel === '*' ? [] : winStages[winIdx].rows),
        };
        const value = await (0, eval)(args.code);
        return { ok: true, data: { value } };
      } finally {
        globalThis.document = savedDoc;
        globalThis.window = savedWin;
      }
    },
  };
  const winRes = await collect_list({ key_attr: 'data-id', max_scrolls: 10 }, winContext);
  assert.equal(evaluateCalls, 1);
  assert.equal(winY, 400);
  assert.equal(winRes.count, 3);
  assert.equal(winRes.stalled, true);
  assert.equal(winRes.scrolls, 3);

  // Verify background tabs (document.hidden === true) yield via MessageChannel without calling throttled setTimeout
  stage = 0;
  let setTimeoutCalls = 0;
  const hiddenContext = {
    command: async (action, args) => {
      assert.equal(action, 'evaluate');
      assert.ok(args.timeout_ms >= 15000);
      const savedDoc = globalThis.document;
      const savedSetTimeout = globalThis.setTimeout;
      try {
        globalThis.setTimeout = () => {
          setTimeoutCalls += 1;
          throw new Error('setTimeout must not be called in background tabs (document.hidden === true)');
        };
        globalThis.document = {
          hidden: true,
          querySelector: (sel) => (sel === '#virtual-list' ? container : null),
          querySelectorAll: () => [],
        };
        const value = await (0, eval)(args.code);
        return { ok: true, data: { value } };
      } finally {
        globalThis.document = savedDoc;
        globalThis.setTimeout = savedSetTimeout;
      }
    },
  };
  const hiddenRes = await collect_list({
    selector: '#virtual-list',
    key_attr: 'data-id',
    max_items: 50,
    max_scrolls: 20,
    interval_ms: 30,
  }, hiddenContext);
  assert.equal(setTimeoutCalls, 0);
  assert.equal(hiddenRes.count, 6);
  assert.deepEqual(hiddenRes.items.map((x) => x.key), ['id-1', 'id-2', 'id-3', 'id-4', 'id-5', 'id-6']);
  assert.equal(hiddenRes.stalled, true);
});

test('webmcp-bridge discovers Chrome 160 getter tools with waitForToolsUntil and handles call_tool execution + errors', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.resolve('modules/webmcp-bridge/manifest.json'), 'utf8'));
  assert.equal(manifest.version, '1.0.0');
  assert.ok(!manifest.allowedOrigins.includes('*'));
  assert.deepEqual(manifest.capabilities, ['dom']);
  assert.deepEqual(manifest.tools.map((t) => t.name), ['discover_tools', 'call_tool']);

  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
  assert.ok(pkg.files.includes('modules/scroll-collector/'));
  assert.ok(pkg.files.includes('modules/webmcp-bridge/'));

  class Chrome160Tool {
    get name() { return 'create_ticket'; }
    get description() { return 'Create issue ticket'; }
    get inputSchema() { return { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] }; }
    get source() { return 'imperative'; }
    async execute(input) {
      return { ticketId: 'T-42', received: input };
    }
  }
  const toolObj = new Chrome160Tool();
  assert.equal(JSON.stringify(toolObj), '{}');

  let registered = [];
  let activeModelContext = {
    getTools: () => registered,
    waitForToolsUntil: async (pred) => {
      registered = [toolObj];
      if (typeof pred === 'function') pred(registered);
    },
  };

  const context = {
    command: async (action, args, opts) => {
      assert.equal(action, 'evaluate');
      assert.equal(opts.capability, 'dom');
      const savedDoc = globalThis.document;
      try {
        globalThis.document = activeModelContext ? { modelContext: activeModelContext } : {};
        const value = await (0, eval)(args.code);
        return { ok: true, data: { value } };
      } finally {
        globalThis.document = savedDoc;
      }
    },
  };

  const disc = await discover_tools({ timeout_ms: 200 }, context);
  assert.deepEqual(disc, {
    available: true,
    documentModelContext: true,
    navigatorModelContext: false,
    count: 1,
    tools: [
      {
        name: 'create_ticket',
        description: 'Create issue ticket',
        inputSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
        source: 'imperative',
      },
    ],
    hasWaitForToolsUntil: true,
  });

  const execOk = await call_tool({ name: 'create_ticket', arguments: { title: 'Bug report' } }, context);
  assert.equal(execOk.ok, true);
  assert.equal(execOk.via, 'tool.execute');
  assert.deepEqual(execOk.result, { ticketId: 'T-42', received: { title: 'Bug report' } });

  const notFound = await call_tool({ name: 'nonexistent_tool' }, context);
  assert.equal(notFound.ok, false);
  assert.equal(notFound.error, 'tool_not_found');

  activeModelContext = null;
  const unavail = await call_tool({ name: 'create_ticket' }, context);
  assert.equal(unavail.ok, false);
  assert.equal(unavail.error, 'webmcp_unavailable');
});
