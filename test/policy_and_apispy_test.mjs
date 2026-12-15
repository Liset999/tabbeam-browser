import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { fileURLToPath } from 'node:url';
import { createBridgeServer } from '../daemon/server.mjs';
import { ModuleManager, installModule } from '../daemon/modules.mjs';
import { resolveActionPolicy } from '../daemon/config.mjs';
import { evaluateActionPolicy, parsePolicyConfig } from '../daemon/policy.mjs';

const origin = 'http://localhost:3951';
const dir = fileURLToPath(new URL('../modules/', import.meta.url));

test('official api-spy supports icourse163 HTTPS and loopback only, including installed copies', async t => {
  const installed = fs.mkdtempSync(path.join(os.tmpdir(), 'tabbeam-api-spy-'));
  t.after(() => fs.rmSync(installed, { recursive: true, force: true }));
  installModule(path.join(dir, 'api-spy'), installed);
  const manager = new ModuleManager({ dir: installed });
  assert.equal((await manager.activate('api-spy')).ok, true);
  for (const site of ['https://www.icourse163.org', 'https://github.com', 'http://localhost:8080', 'http://127.0.0.1']) {
    assert.equal(manager.authorize('api-spy', site, 'dom'), null);
    assert.ok(manager.matchOrigin(site).some(m => m.name === 'api-spy'));
  }
  assert.equal(manager.authorize('api-spy', 'http://www.icourse163.org').code, 'origin_denied');
  assert.equal(manager.authorize('api-spy', 'https://www.icourse163.org', 'cdp').code, 'capability_denied');
  const copy = path.join(installed, 'api-spy');
  fs.appendFileSync(path.join(copy, 'impl.mjs'), '\n// changed');
  assert.equal((await manager.activate('api-spy')).error.code, 'origin_policy_rejected');
  const manifest = JSON.parse(fs.readFileSync(path.join(copy, 'manifest.json'), 'utf8'));
  fs.writeFileSync(path.join(copy, 'manifest.json'), JSON.stringify({ ...manifest, name: 'third-party' }));
  assert.throws(() => installModule(copy, installed), { code: 'origin_policy_rejected' });
});

async function localPage() {
  class FakeXHR extends EventTarget {
    open(method, url, async) { this.originalArgs = [method, url, async]; }
    getResponseHeader(name) { return name.toLowerCase() === 'content-type' ? this.mime : null; }
    complete(mime, body, type = 'text') {
      this.mime = mime;
      this.responseType = type;
      this.status = 200;
      if (type === 'json') this.response = body;
      else this.responseText = body;
      this.dispatchEvent(new Event('load'));
    }
  }
  const window = { location: new URL(origin + '/app'), XMLHttpRequest: FakeXHR };
  const page = vm.createContext({ window, URL, TextDecoder });
  const manager = new ModuleManager({ dir });
  const active = await manager.activate('api-spy');
  assert.equal(active.ok, true, active.error?.message);
  assert.deepEqual(active.tools, ['api-spy__install_hook', 'api-spy__list_apis', 'api-spy__read_api']);
  const command = async (action, args, options) => {
    assert.equal(action, 'evaluate');
    assert.equal(args.tabId, 7);
    assert.equal(options.capability, 'dom');
    const value = vm.runInContext(args.code, page, { timeout: 1000 });
    return { ok: true, data: { value } };
  };
  const call = async (tool, args = {}) => {
    const result = await manager.call(`api-spy__${tool}`, { tabId: 7, ...args }, { origin, command });
    assert.equal(result.ok, true, result.error?.message);
    assert.equal(result.data.untrustedData, true);
    return result.data.value;
  };
  return { window, call, manager };
}

test('api-spy VM observes fetch without consuming it and exposes a query-free compact directory', async () => {
  const { window, call, manager } = await localPage();
  assert.equal(manager.authorize('api-spy', 'http://example.test', 'dom').code, 'origin_denied');
  assert.deepEqual(manager.get('api-spy').manifest.capabilities, ['dom']);
  assert.deepEqual(await call('list_apis'), { error: 'hook_not_installed' });
  const body = { items: [{ id: 1, title: 'laptop' }, { id: 2, title: 'book' }], total: 2 };
  const url = '/api/items?token=private1&KEY=private2&password=private3#private4';
  const init = { method: 'POST', body: 'test' };
  const response = new Response(JSON.stringify(body), { status: 201, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
  const pending = Promise.resolve(response);
  window.fetch = function (...args) {
    assert.equal(this, window);
    assert.equal(args[0], url);
    assert.equal(args[1], init);
    return pending;
  };
  assert.equal((await call('install_hook')).alreadyInstalled, false);
  const hook = window.fetch;
  assert.equal((await call('install_hook')).alreadyInstalled, true);
  assert.equal(window.fetch, hook);
  const request = window.fetch(url, init);
  assert.equal(request, pending);
  assert.deepEqual(await (await request).json(), body);
  let list;
  for (let attempt = 0; attempt < 20; attempt++) {
    list = await call('list_apis', { path_contains: '/items' });
    if (list.length) break;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(list, [{ id: 1, method: 'POST', path: '/api/items', status: 201, topKeys: ['items', 'total'], sampleCount: 2 }]);
  assert.deepEqual(await call('list_apis', { path_contains: 'other' }), []);
  const result = await call('read_api', { id: list[0].id });
  assert.equal(result.url, origin + '/api/items');
  assert.doesNotMatch(JSON.stringify(result), /private[1-4]/);
  assert.equal(result.truncated, false);
  assert.deepEqual(result.json, body);
  const preview = await call('read_api', { id: 1, max_chars: 9 });
  assert.equal(preview.bodyText, JSON.stringify(body).slice(0, 9));
  assert.equal(preview.truncated, true);
  assert.equal(preview.json, undefined);
});

test('api-spy tracks reused XHR instances once, evicts older responses and bounds text reads', async () => {
  const { window, call } = await localPage();
  await call('install_hook');
  const xhr = new window.XMLHttpRequest();
  let loads = 0;
  xhr.addEventListener('load', () => loads++);
  for (let index = 1; index <= 31; index++) {
    xhr.open('GET', `/items/${index}?token=test`, true);
    xhr.complete('application/problem+json', [{ index }], 'json');
  }
  assert.deepEqual(xhr.originalArgs, ['GET', '/items/31?token=test', true]);
  assert.equal(loads, 31);
  const records = await call('list_apis');
  assert.equal(records.length, 30);
  assert.equal(records[0].id, 2);
  assert.equal(records.at(-1).id, 31);
  assert.deepEqual((await call('read_api', { id: 31 })).json, [{ index: 31 }]);
  assert.deepEqual(await call('read_api', { id: 1 }), { error: 'api_not_found' });
  xhr.open('GET', '/log');
  xhr.complete('text/plain', 'a'.repeat(8020));
  const text = await call('read_api', { id: 32 });
  assert.equal(text.bodyText.length, 8000);
  assert.equal(text.truncated, true);
  xhr.open('GET', '/image');
  xhr.complete('image/png', 'skip');
  xhr.open('GET', 'https://example.test/items');
  xhr.complete('text/plain', 'skip');
  assert.equal((await call('list_apis')).at(-1).id, 32);
});

test('api-spy preserves failed fetch promises and ignores unreadable response copies', async () => {
  const { window, call } = await localPage();
  const failure = new Error('offline');
  window.fetch = (url) => url === '/failed' ? Promise.reject(failure) : Promise.resolve({
    headers: new Headers({ 'Content-Type': 'text/plain' }), clone() { throw new Error('unavailable'); },
  });
  await call('install_hook');
  await assert.rejects(window.fetch('/failed'), failure);
  assert.ok(await window.fetch('/uncopyable'));
  assert.deepEqual(await call('list_apis'), []);
});

test('read-only policy permits explicit observations and rejects writes and unknown actions', () => {
  const policy = parsePolicyConfig('read-only');
  for (const action of ['snapshot', 'read_page', 'find', 'list_browser_tabs', 'wait', 'screenshot', 'browser_status', 'modules_list', 'modules_search']) {
    assert.equal(evaluateActionPolicy({ policy, origin, action }).allowed, true, action);
  }
  for (const action of ['click', 'fill', 'fill_form', 'evaluate', 'run_script', 'navigate', 'unknown']) {
    const result = evaluateActionPolicy({ policy, origin, action, args: { confirm_destructive: true } });
    assert.equal(result.allowed, false, action);
    assert.equal(result.code, 'policy_read_only_blocked');
  }
});

test('confirmation policy checks destructive targets and requires an explicit boolean approval', () => {
  const policy = parsePolicyConfig('confirm-destructive');
  for (const [action, args] of [
    ['click', { text: 'Delete Account' }], ['click', { selector: 'role=button[name="Pay Now"]' }],
    ['fill_form', { submit: '#submit_order' }], ['fill_form', { fields: [{ selector: '#transfer' }] }],
    ['evaluate', { code: 'publish()' }], ['run_script', { code: 'page.click("#close-account")' }],
    ['click', { url: '/Checkout' }], ['click', { text: 'Remove' }], ['click', { text: 'Destroy' }],
    ['click', { text: 'Purchase' }], ['click', { text: 'Send Payment' }],
  ]) {
    const decide = (confirmation) => evaluateActionPolicy({ policy, origin, action, args: { ...args, confirm_destructive: confirmation } });
    const denied = decide();
    assert.equal(denied.allowed, false);
    assert.equal(denied.code, 'policy_confirmation_required');
    assert.equal(denied.recoverable, true);
    assert.ok(denied.reason);
    assert.equal(decide('true').allowed, false);
    assert.equal(decide(true).allowed, true);
  }
  for (const [action, args] of [['click', { text: 'Next' }], ['fill_form', { fields: [{ selector: '#draft', value: 'send' }] }], ['navigate', { url: '/checkout' }]]) {
    assert.equal(evaluateActionPolicy({ policy, origin, action, args }).allowed, true);
  }
  for (const text of ['Submit', 'Send feedback']) {
    const result = evaluateActionPolicy({ policy, origin, action: 'click', args: { text } });
    assert.equal(result.allowed, true, text);
  }
  for (const text of ['Submit Order', 'Delete Account', 'Pay Now']) {
    const result = evaluateActionPolicy({ policy, origin, action: 'click', args: { text } });
    assert.equal(result.code, 'policy_confirmation_required', text);
  }
});

test('exact origins override loopback port patterns and defaults, with malformed policies rejected', () => {
  const policy = parsePolicyConfig(JSON.stringify({
    default: 'read-only', origins: { 'http://localhost:*': 'confirm-destructive', [origin]: 'allow', 'https://example.test': 'allow' },
  }));
  const decide = (url) => evaluateActionPolicy({ policy, origin: url, action: 'click', args: { text: 'Delete' } });
  assert.equal(decide(origin).allowed, true);
  assert.equal(decide('https://example.test/app').allowed, true);
  assert.equal(decide('http://localhost:3981').code, 'policy_confirmation_required');
  assert.equal(decide('http://localhost.example.test:3981').code, 'policy_read_only_blocked');
  assert.equal(decide('https://localhost:3981').code, 'policy_read_only_blocked');
  assert.equal(evaluateActionPolicy({ action: 'click', origin }).allowed, true);
  for (const invalid of ['invalid', { default: 'invalid' }, { origins: { 'https://*': 'allow' } }, { origins: { 'https://example.test:*': 'allow' } }]) {
    assert.throws(() => parsePolicyConfig(invalid), { code: 'invalid_policy_config' });
  }
});

test('action policy config reads JSON or a file and defaults to allow', (context) => {
  assert.deepEqual(resolveActionPolicy({}), { default: 'allow', origins: {} });
  assert.deepEqual(resolveActionPolicy({ TABBEAM_ACTION_POLICY: JSON.stringify({ default: 'read-only' }) }), { default: 'read-only', origins: {} });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tabbeam-policy-'));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'policy.json');
  fs.writeFileSync(file, JSON.stringify({ default: 'allow', origins: { 'http://localhost:*': 'read-only' } }));
  assert.deepEqual(resolveActionPolicy({ TABBEAM_ACTION_POLICY: file }), { default: 'allow', origins: { 'http://localhost:*': 'read-only' } });
  assert.throws(() => resolveActionPolicy({ TABBEAM_ACTION_POLICY: '{invalid' }));
});

test('HTTP, batch and module command bridges enforce policy from extension-verified tab origins', async (context) => {
  const extensionOrigin = 'http://localhost:43721';
  const calls = [];
  const moduleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tabbeam-policy-modules-'));
  context.after(() => fs.rmSync(moduleDir, { recursive: true, force: true }));
  const moduleRoot = path.join(moduleDir, 'policy-mod');
  fs.mkdirSync(moduleRoot);
  fs.writeFileSync(path.join(moduleRoot, 'manifest.json'), JSON.stringify({
    name: 'policy-mod', version: '1.0.0', allowedOrigins: ['http://localhost:*'], capabilities: ['dom'],
    tools: [{ name: 'danger', inputSchema: { type: 'object' } }],
  }));
  fs.writeFileSync(path.join(moduleRoot, 'impl.mjs'), `export async function danger(args, context) { return context.command('click', { tabId: args.tabId, selector: '#delete-account', confirm_destructive: true }, { capability: 'dom' }); }`);
  const manager = new ModuleManager({ dir: moduleDir });
  await manager.activate('policy-mod');

  const server = createBridgeServer({ pairingToken: 'b'.repeat(64), apiToken: '', actionPolicy: { default: 'allow', origins: { 'http://localhost:*': 'read-only' } }, moduleManager: manager });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();
  const post = (action, args = {}) => new Promise((resolve, reject) => {
    const payload = JSON.stringify({ action, args, session: 'action-policy-integration' });
    const request = http.request({ host: '127.0.0.1', port, path: '/command', method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) }));
    });
    request.once('error', reject);
    request.end(payload);
  });
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  socket.on('message', (raw) => {
    const message = JSON.parse(raw.toString());
    if (message.type === 'paired') return;
    if (message.type !== 'command') return;
    calls.push({ action: message.action, args: message.args });
    const data = message.action === 'list_tabs'
      ? { tabs: [{ tabId: 17, url: `${extensionOrigin}/profile`, active: true }] }
      : message.action === 'snapshot'
        ? { url: `${extensionOrigin}/profile`, tree: [] }
        : { success: true };
    socket.send(JSON.stringify({ type: 'response', requestId: message.requestId, reply: { ok: true, data } }));
  });
  await new Promise((resolve, reject) => {
    socket.once('open', () => socket.send(JSON.stringify({ type: 'hello', token: 'b'.repeat(64), version: 'policy-test' })));
    socket.once('error', reject);
    const paired = (raw) => {
      if (JSON.parse(raw.toString()).type === 'paired') { socket.off('message', paired); resolve(); }
    };
    socket.on('message', paired);
  });
  context.after(() => socket.close());
  try {
    const snapshot = await post('snapshot', { tabId: 17, origin: 'https://evil.test' });
    assert.equal(snapshot.status, 200);
    assert.equal(snapshot.body.ok, true);
    assert.equal(snapshot.body.data.url, `${extensionOrigin}/profile`);
    const click = await post('click', { tabId: 17, selector: '#next' });
    assert.equal(click.status, 403);
    assert.equal(click.body.error.code, 'policy_read_only_blocked');
    assert.equal(click.body.error.recoverable, true);
    assert.equal(calls.some((entry) => entry.action === 'click'), false);
    const batch = await post('batch', { tabId: 17, steps: [{ action: 'snapshot' }, { action: 'click', args: { selector: '#next' } }] });
    assert.equal(batch.status, 403);
    assert.equal(batch.body.error.code, 'policy_read_only_blocked');
    assert.equal(batch.body.data.completed, 1);
  } finally {
    socket.close();
    server.closeAllConnections?.();
  }

  const confirmedServer = createBridgeServer({ pairingToken: 'c'.repeat(64), apiToken: '', actionPolicy: { default: 'allow', origins: { 'http://localhost:*': 'confirm-destructive' } }, moduleManager: manager });
  await new Promise((resolve) => confirmedServer.listen(0, '127.0.0.1', resolve));
  context.after(() => new Promise((resolve) => confirmedServer.close(resolve)));
  const confirmedPort = confirmedServer.address().port;
  const confirmedSocket = new WebSocket(`ws://127.0.0.1:${confirmedPort}/ws`);
  const confirmedCalls = [];
  confirmedSocket.on('message', (raw) => {
    const message = JSON.parse(raw.toString());
    if (message.type !== 'command') return;
    confirmedCalls.push({ action: message.action, args: message.args });
    const data = message.action === 'list_tabs' ? { tabs: [{ tabId: 17, url: `${extensionOrigin}/profile`, active: true }] } : { success: true };
    confirmedSocket.send(JSON.stringify({ type: 'response', requestId: message.requestId, reply: { ok: true, data } }));
  });
  await new Promise((resolve, reject) => {
    confirmedSocket.once('open', () => confirmedSocket.send(JSON.stringify({ type: 'hello', token: 'c'.repeat(64), version: 'policy-test' })));
    confirmedSocket.once('error', reject);
    confirmedSocket.on('message', function paired(raw) { if (JSON.parse(raw.toString()).type === 'paired') { confirmedSocket.off('message', paired); resolve(); } });
  });
  context.after(() => confirmedSocket.close());
  const confirmedPost = (action, args) => new Promise((resolve, reject) => {
    const payload = JSON.stringify({ action, args, session: 'confirmation-policy' });
    const request = http.request({ host: '127.0.0.1', port: confirmedPort, path: '/command', method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) }));
    });
    request.once('error', reject);
    request.end(payload);
  });
  try {
    const rejected = await confirmedPost('click', { tabId: 17, selector: '#delete-account', origin: 'https://evil.test' });
    assert.equal(rejected.status, 403);
    assert.equal(rejected.body.error.code, 'policy_confirmation_required');
    assert.equal(confirmedCalls.some((entry) => entry.action === 'click'), false);
    const allowed = await confirmedPost('click', { tabId: 17, selector: '#delete-account', confirm_destructive: true });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.body.ok, true);
    assert.equal(confirmedCalls.some((entry) => entry.action === 'click'), true);
    const clicksBeforeModule = confirmedCalls.filter((entry) => entry.action === 'click').length;
    const moduleResult = await confirmedPost('module:policy-mod__danger', { tabId: 17, origin: 'https://evil.test' });
    assert.equal(moduleResult.status, 403);
    assert.equal(moduleResult.body.error.code, 'policy_confirmation_required');
    assert.equal(moduleResult.body.error.recoverable, true);
    assert.equal(confirmedCalls.filter((entry) => entry.action === 'click').length, clicksBeforeModule);
  } finally {
    confirmedSocket.close();
    confirmedServer.closeAllConnections?.();
  }
});
