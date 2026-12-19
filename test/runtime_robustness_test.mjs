import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { createContext, runInContext } from 'node:vm';

import {
  readJsonBody,
  postProcessResult,
  writeBinaryArtifact,
} from '../daemon/server.mjs';
import { pageSnapshot, pageFind, pageResolveClick, pageResolveFill, pageFillFormLocal, pageRead, pageScrollUntil, pageEval } from '../extension/lib/page-helpers.js';
import { operate_form } from '../modules/form-ops/impl.mjs';

const MCP_MODULE = fileURLToPath(new URL('../daemon/mcp.mjs', import.meta.url));
const SERVER_MODULE = fileURLToPath(new URL('../daemon/server.mjs', import.meta.url));
const LOCAL_PAIRING_FILE = fileURLToPath(new URL('../extension/pairing.local.json', import.meta.url));

async function reservePort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const port = probe.address().port;
  await new Promise((resolve, reject) => {
    probe.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
}

function fakeRequest() {
  const req = new EventEmitter();
  req.complete = false;
  req.destroyed = false;
  req.destroy = () => {
    req.destroyed = true;
  };
  return req;
}

test('writeBinaryArtifact gives same-target captures unique paths', () => {
  const paths = [];
  for (let i = 0; i < 25; i += 1) {
    paths.push(writeBinaryArtifact(Buffer.from(`frame-${i}`).toString('base64'), 'png', null, 'same-title').path);
  }
  try {
    assert.equal(new Set(paths).size, paths.length);
    for (const file of paths) assert.ok(fs.existsSync(file));
  } finally {
    for (const file of paths) fs.rmSync(file, { force: true });
  }
});

test('postProcessResult initializes capture_errors and keeps good frames', () => {
  const reply = {
    ok: true,
    data: {
      screenshots: [
        { phase: 'before_action', base64: Buffer.from('img').toString('base64') },
        { phase: 'after_observation' }, // no base64 → must be recorded, not thrown
      ],
      duration_ms: 10,
    },
  };
  const out = postProcessResult('motion_test', {}, reply);
  try {
    assert.ok(Array.isArray(out.data.capture_errors));
    assert.equal(out.data.screenshots.length, 1);
    assert.ok(fs.existsSync(out.data.screenshots[0].path));
    assert.equal(out.data.capture_errors.length, 1);
    assert.equal(out.data.capture_errors[0].phase, 'after_observation');
  } finally {
    for (const shot of out.data.screenshots) fs.rmSync(shot.path, { force: true });
  }
});

test('postProcessResult motion_test with no frames still reports capture_errors', () => {
  const out = postProcessResult('motion_test', {}, { ok: true, data: { screenshots: [] } });
  assert.deepEqual(out.data.capture_errors, []);
  assert.deepEqual(out.data.screenshots, []);
});

test('readJsonBody resolves a complete JSON body', async () => {
  const req = fakeRequest();
  const pending = readJsonBody(req);
  req.emit('data', Buffer.from('{"ok":'));
  req.emit('data', Buffer.from('true}'));
  req.complete = true;
  req.emit('end');
  assert.deepEqual(await pending, { ok: true });
  req.emit('close'); // late close must not double-settle
});

test('readJsonBody rejects when the request aborts mid-body', async () => {
  const req = fakeRequest();
  const pending = readJsonBody(req);
  req.emit('data', Buffer.from('{"a":'));
  req.emit('aborted');
  await assert.rejects(pending, /aborted/i);
});

test('readJsonBody rejects when the connection closes before the body completes', async () => {
  const req = fakeRequest();
  const pending = readJsonBody(req);
  req.emit('data', Buffer.from('{"a":'));
  req.emit('close');
  await assert.rejects(pending, /closed/i);
});

test('readJsonBody times out a slow body and destroys the socket', async () => {
  const req = fakeRequest();
  const pending = readJsonBody(req, 1024, 20);
  req.emit('data', Buffer.from('{"a":'));
  await assert.rejects(pending, /timed out/i);
  assert.equal(req.destroyed, true);
});

test('readJsonBody rejects oversized bodies', async () => {
  const req = fakeRequest();
  const pending = readJsonBody(req, 4, 0);
  req.emit('data', Buffer.from('12345'));
  await assert.rejects(pending, /exceeds/i);
});

// --- Extension behaviour with a mocked chrome API -------------------------

const liveTabs = new Map();
let nodeSeq = 100;
let uploadCalls = [];
let querySelectors = [];
let cdpQueryOverride = null;

function makeElement(selector) {
  return {
    selector,
    nodeId: nodeSeq++,
    attrs: new Map(),
    setAttribute(name, value) { this.attrs.set(name, String(value)); },
    removeAttribute(name) { this.attrs.delete(name); },
    getAttribute(name) { return this.attrs.get(name); },
  };
}

const fakeElements = new Map();
const documentMock = {
  querySelector(selector) {
    const match = /^\[data-tabbeam-upload-target="([^"]+)"\]$/.exec(selector);
    if (match) {
      for (const element of fakeElements.values()) {
        if (element.getAttribute('data-tabbeam-upload-target') === match[1]) return element;
      }
      return null;
    }
    return fakeElements.get(selector) || null;
  },
};

const windowMock = { __tabbeamRefs: new Map() };

let debuggerEventListeners = [];
let debuggerAttachLog = [];
let debuggerDetachLog = [];
let cdpLog = [];
let executeScriptOverride = null;

async function cdpHandler(target, method, params) {
  cdpLog.push({ tabId: target?.tabId, method, params });
  if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
  if (method === 'DOM.querySelector') {
    querySelectors.push(params.selector);
    await new Promise((resolve) => setTimeout(resolve, 15));
    if (cdpQueryOverride) return { nodeId: cdpQueryOverride(params.selector) };
    const match = /^\[data-tabbeam-upload-target="([^"]+)"\]$/.exec(params.selector);
    if (!match) return { nodeId: 0 };
    for (const element of fakeElements.values()) {
      if (element.getAttribute('data-tabbeam-upload-target') === match[1]) return { nodeId: element.nodeId };
    }
    return { nodeId: 0 };
  }
  if (method === 'DOM.setFileInputFiles') {
    uploadCalls.push({ nodeId: params.nodeId, files: params.files });
    return {};
  }
  if (method === 'Page.captureScreenshot') {
    return { data: Buffer.from(params.captureBeyondViewport ? 'cdp-fullpage-png' : 'cdp-fallback-png').toString('base64') };
  }
  return {};
}

let captureVisibleTabImpl = async () => 'data:image/png;base64,' + Buffer.from('visible-tab-png').toString('base64');

let downloadSearchResult = [];
let downloadCreatedListeners = [];
let downloadChangedListeners = [];
const chromeMock = {
  runtime: { getManifest: () => ({ version: 'test' }), onMessage: { addListener() {} } },
  dom: {
    openOrClosedShadowRoot: (el) => el?.__closedShadowRoot || el?.shadowRoot || null,
  },
  downloads: {
    onCreated: { addListener(fn) { downloadCreatedListeners.push(fn); } },
    onChanged: { addListener(fn) { downloadChangedListeners.push(fn); } },
    search: async () => downloadSearchResult,
  },
  storage: {
    session: { get: async () => ({}), set: async () => {} },
    local: { get: async () => ({}) },
  },
  tabs: {
    onRemoved: { addListener() {}, removeListener() {} },
    onUpdated: { addListener() {}, removeListener() {} },
    query: async () => [],
    get: async (id) => {
      const tab = liveTabs.get(id);
      if (!tab) throw new Error(`No tab with id: ${id}.`);
      return tab;
    },
    remove: async (id) => { liveTabs.delete(id); },
    update: async (id, props) => {
      const tab = liveTabs.get(id);
      if (!tab) throw new Error(`No tab with id: ${id}.`);
      return { ...tab, ...props };
    },
    create: async ({ url }) => {
      const tab = { id: ++nodeSeq, url, title: '', active: true, windowId: 1 };
      liveTabs.set(tab.id, tab);
      return tab;
    },
    group: async ({ groupId }) => groupId ?? 1,
    captureVisibleTab: async (windowId, opts) => captureVisibleTabImpl(windowId, opts),
  },
  tabGroups: { update: async () => ({}) },
  debugger: {
    onDetach: { addListener() {} },
    onEvent: { addListener(fn) { debuggerEventListeners.push(fn); } },
    attach: async (target) => { debuggerAttachLog.push(target?.tabId); },
    detach: async (target) => { debuggerDetachLog.push(target?.tabId); },
    sendCommand: async (target, method, params) => cdpHandler(target, method, params),
  },
  scripting: {
    executeScript: async (opts) => {
      if (executeScriptOverride) return await executeScriptOverride(opts);
      const { func, args } = opts;
      try {
        return [{ result: await func(...(args || [])) }];
      } catch (error) {
        return [{ error: { message: error.message } }];
      }
    },
  },
  alarms: { create() {}, onAlarm: { addListener() {} } },
};

class MockWebSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSING = 2;
  static CLOSED = 3;
  constructor() { this.readyState = 0; }
  addEventListener() {}
  send() {}
  close() {}
}

globalThis.chrome = chromeMock;
globalThis.WebSocket = MockWebSocket;
globalThis.document = documentMock;
globalThis.window = windowMock;

const { __test } = await import('../extension/background.js');
await new Promise((resolve) => setTimeout(resolve, 20)); // let restoreSessions settle

test('page helpers remain independently serializable for executeScript', async () => {
  const saved = { location: globalThis.location, document: globalThis.document, window: globalThis.window };
  globalThis.location = { href: 'https://example.test/serialized' };
  globalThis.window = { innerHeight: 800, innerWidth: 1280, getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) };
  globalThis.document = {
    title: 'Serialized', documentElement: { clientHeight: 800, clientWidth: 1280, scrollHeight: 0, scrollWidth: 0 },
    body: { innerText: '', children: [], querySelectorAll: () => [] },
    querySelector: () => null, querySelectorAll: () => [],
  };
  for (const fn of [pageSnapshot, pageFind, pageResolveClick, pageResolveFill, pageFillFormLocal, pageRead, pageScrollUntil]) {
    const serialized = Function(`return (${Function.prototype.toString.call(fn)})`)();
    assert.equal(typeof serialized, 'function', `${fn.name} should deserialize as a function`);
    assert.equal(serialized.name, fn.name);
  }
  const invoke = (fn, ...args) => Function(`return (${Function.prototype.toString.call(fn)})`)()(...args);
  try {
    await invoke(pageSnapshot, null, false);
    await invoke(pageFind, '');
    await invoke(pageResolveClick, '');
    await invoke(pageResolveFill, '');
    await invoke(pageFillFormLocal, []);
    await invoke(pageRead, 200, 0, null);
    await invoke(pageScrollUntil, { max_scrolls: 1, until_text: '__not_present__', interval_ms: 50 });
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  }
});

test('form-ops verifies written values and reports readback mismatches', async () => {
  const invoke = async (actualValue) => {
    const calls = [];
    const command = async (name, args) => {
      calls.push({ name, args });
      if (name === 'evaluate' && args.code.includes('const targets =')) {
        return [{ selector: '[name="email"]', expected: 'a@example.test', actual: actualValue, ok: actualValue === 'a@example.test' }];
      }
      if (name === 'evaluate') return {};
      return { ok: true, results: [{ ok: true, selector: '[name="email"]' }] };
    };
    const result = await operate_form({ fill: true, fields: { email: 'a@example.test' } }, { command });
    assert.equal(calls.filter((call) => call.name === 'evaluate').length, 3);
    return result;
  };

  const passed = await invoke('a@example.test');
  assert.equal(passed.ok, true);
  assert.deepEqual(passed.failed_fields, []);
  assert.equal(passed.readback[0].actual, 'a@example.test');

  const failed = await invoke('stale@example.test');
  assert.equal(failed.ok, false);
  assert.equal(failed.failed_fields.length, 1);
  assert.equal(failed.failed_fields[0].selector, '[name="email"]');
});

function registerTab(id) {
  const tab = { id, url: 'https://example.test/', title: 'Example', active: false, windowId: 1 };
  liveTabs.set(id, tab);
  return tab;
}

test('upload marks each call uniquely, targets the right input, and cleans up', async () => {
  registerTab(910);
  const elA = makeElement('#file-a');
  const elB = makeElement('#file-b');
  fakeElements.set('#file-a', elA);
  fakeElements.set('#file-b', elB);
  uploadCalls = [];
  querySelectors = [];
  cdpQueryOverride = null;

  const [resA, resB] = await Promise.all([
    __test.executeCommand('upload', { selector: '#file-a', files: ['/tmp/a.txt'], tabId: 910 }, 'upload-s'),
    __test.executeCommand('upload', { selector: '#file-b', files: ['/tmp/b.txt'], tabId: 910 }, 'upload-s'),
  ]);

  assert.equal(resA.fileCount, 1);
  assert.equal(resB.fileCount, 1);
  const callA = uploadCalls.find((call) => call.files[0] === '/tmp/a.txt');
  const callB = uploadCalls.find((call) => call.files[0] === '/tmp/b.txt');
  assert.equal(callA.nodeId, elA.nodeId);
  assert.equal(callB.nodeId, elB.nodeId);

  const markers = querySelectors.map((selector) => /="([^"]+)"/.exec(selector)?.[1]);
  assert.equal(new Set(markers).size, 2, 'each upload must use its own marker');
  assert.ok(markers.every((marker) => marker && marker !== '1'));

  assert.equal(elA.getAttribute('data-tabbeam-upload-target'), undefined);
  assert.equal(elB.getAttribute('data-tabbeam-upload-target'), undefined);
});

test('upload removes its marker even when CDP resolution fails', async () => {
  registerTab(911);
  const el = makeElement('#file-error');
  fakeElements.set('#file-error', el);
  uploadCalls = [];
  querySelectors = [];
  cdpQueryOverride = () => 0;

  try {
    await assert.rejects(
      __test.executeCommand('upload', { selector: '#file-error', files: ['/tmp/x.txt'], tabId: 911 }, 'upload-e'),
      /nodeId/i,
    );
    assert.equal(el.getAttribute('data-tabbeam-upload-target'), undefined);
  } finally {
    cdpQueryOverride = null;
  }
});

test('finish_browser_work keeps borrowed/deliverable/handoff tabs and clears group state', async () => {
  const st = {
    currentTabId: 901,
    groupId: 77,
    workId: 'work-before',
    tabs: new Map([
      [901, { borrowed: false, mark: null, workId: 'work-before' }],
      [902, { borrowed: true, mark: null, workId: 'work-before' }],
      [903, { borrowed: false, mark: 'deliverable', workId: 'work-before' }],
      [904, { borrowed: false, mark: 'handoff', workId: 'work-before' }],
    ]),
  };
  for (const id of [901, 902, 903, 904]) registerTab(id);
  __test.sessions.set('finish-s', st);
  __test.snapshotCursors.set('cursor-s', { tabId: 901, session: 'finish-s', text: 'x' });
  __test.snapshotCursors.set('cursor-other', { tabId: 902, session: 'other', text: 'y' });

  const reply = await __test.executeCommand('finish_browser_work', {}, 'finish-s');

  assert.deepEqual(reply.closedTabIds, [901]);
  assert.equal(liveTabs.has(901), false);
  assert.deepEqual(new Set(reply.releasedTabIds), new Set([902, 903]));
  assert.deepEqual(reply.handoffTabIds, [904]);
  assert.deepEqual(new Set(reply.remainingTabIds), new Set([902, 903, 904]));
  assert.equal(st.currentTabId, null);
  assert.equal(st.groupId, null, 'stale group reference must be released');
  assert.notEqual(st.workId, 'work-before');
  assert.equal(reply.keptGroupId, undefined);
  assert.equal(__test.snapshotCursors.has('cursor-s'), false, 'session cursors must be dropped');
  assert.equal(__test.snapshotCursors.has('cursor-other'), true, 'other sessions keep their cursors');
  assert.equal(__test.sessions.get('finish-s'), st, 'session with retained tabs stays');

  __test.sessions.delete('finish-s');
  __test.snapshotCursors.delete('cursor-other');
  for (const id of [902, 903, 904]) liveTabs.delete(id);
});

test('finish_browser_work drops empty session state unless keep_group is requested', async () => {
  registerTab(921);
  const emptyState = {
    currentTabId: 921,
    groupId: 55,
    workId: 'work-empty',
    tabs: new Map([[921, { borrowed: false, mark: null, workId: 'work-empty' }]]),
  };
  __test.sessions.set('empty-s', emptyState);

  const reply = await __test.executeCommand('finish_browser_work', {}, 'empty-s');
  assert.deepEqual(reply.closedTabIds, [921]);
  assert.equal(emptyState.groupId, null);
  assert.equal(__test.sessions.has('empty-s'), false, 'empty session must not be retained');

  registerTab(922);
  const keepState = {
    currentTabId: 922,
    groupId: 66,
    workId: 'work-keep',
    tabs: new Map([[922, { borrowed: false, mark: null, workId: 'work-keep' }]]),
  };
  __test.sessions.set('keep-s', keepState);
  const keepReply = await __test.executeCommand('finish_browser_work', { keep_group: true }, 'keep-s');
  assert.equal(keepState.groupId, 66);
  assert.equal(keepReply.keptGroupId, 66);
  assert.equal(__test.sessions.get('keep-s'), keepState, 'keep_group keeps the session group reference');

  __test.sessions.delete('keep-s');
});

// --- Process-level behaviour ---------------------------------------------

test('MCP stdio bridge survives a broken stdout and exits cleanly on shutdown', async () => {
  const proc = spawn(process.execPath, [MCP_MODULE], {
    env: { ...process.env, TABBEAM_BROWSER_PORT: '9', TABBEAM_BROWSER_API_TOKEN: '' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  proc.stdout.destroy();
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) + '\n');
  await new Promise((resolve) => setTimeout(resolve, 300));

  assert.equal(proc.exitCode, null, 'EPIPE on stdout must not crash the MCP bridge');

  const exited = new Promise((resolve) => proc.once('exit', (code, signal) => resolve({ code, signal })));
  if (process.platform === 'win32') proc.stdin.end();
  else proc.kill('SIGTERM');
  const { code } = await exited;
  assert.equal(code, 0);
});

test('MCP stdio reports an actionable message when the daemon is not running', async () => {
  const port = await reservePort();
  const proc = spawn(process.execPath, [MCP_MODULE], {
    env: { ...process.env, TABBEAM_BROWSER_HOST: '127.0.0.1', TABBEAM_BROWSER_PORT: String(port), TABBEAM_BROWSER_API_TOKEN: '' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const replies = [];
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    for (const line of chunk.split('\n')) {
      if (line.trim()) replies.push(JSON.parse(line));
    }
  });
  proc.stdin.write(JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'browser_status', arguments: {} },
  }) + '\n');

  const deadline = Date.now() + 5000;
  while (replies.length < 1 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 30));
  }
  const exited = new Promise((resolve) => proc.once('exit', (code) => resolve(code)));
  proc.stdin.end();
  assert.equal(await exited, 0);

  assert.equal(replies.length, 1);
  assert.equal(replies[0].result.isError, true);
  const payload = JSON.parse(replies[0].result.content[0].text);
  assert.equal(payload.ok, false);
  assert.equal(payload.error.code, 'daemon_unreachable');
  assert.match(payload.error.message, new RegExp(`http://127\\.0\\.0\\.1:${port}`));
  assert.match(payload.error.message, /npx -y tabbeam-browser/);
});

test('daemon exits cleanly on shutdown without polluting real pairing files', async () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'tabbeam-home-'));
  const fakeData = path.join(fakeHome, 'data');
  const hadLocalPairing = fs.existsSync(LOCAL_PAIRING_FILE);
  const previousLocalPairing = hadLocalPairing ? fs.readFileSync(LOCAL_PAIRING_FILE) : null;
  const port = await reservePort();
  const proc = spawn(process.execPath, [SERVER_MODULE], {
    env: {
      ...process.env,
      HOME: fakeHome,
      USERPROFILE: fakeHome,
      TABBEAM_BROWSER_DATA_DIR: fakeData,
      TABBEAM_BROWSER_HOST: '127.0.0.1',
      TABBEAM_BROWSER_PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const started = new Promise((resolve, reject) => {
      let buffer = '';
      const timer = setTimeout(() => reject(new Error('daemon did not start in time')), 5000);
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk) => {
        buffer += chunk;
        if (buffer.includes('listening')) {
          clearTimeout(timer);
          resolve();
        }
      });
      proc.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`daemon exited before shutdown with code ${code}`));
      });
    });

    await started;
    assert.ok(fs.existsSync(path.join(fakeData, 'pairing-token')));
    const exited = new Promise((resolve) => proc.once('exit', (code, signal) => resolve({ code, signal })));
    proc.kill('SIGTERM');
    const { code, signal } = await exited;
    if (process.platform === 'win32') {
      assert.ok(code === 0 || signal === 'SIGTERM');
    } else {
      assert.equal(code, 0);
    }
  } finally {
    if (hadLocalPairing) fs.writeFileSync(LOCAL_PAIRING_FILE, previousLocalPairing);
    else fs.rmSync(LOCAL_PAIRING_FILE, { force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

test('writeBinaryArtifact respects TABBEAM_BROWSER_OUTPUT_DIR and restricts permissions on POSIX', () => {
  const customOut = fs.mkdtempSync(path.join(os.tmpdir(), 'tabbeam-out-'));
  try {
    const res = writeBinaryArtifact(
      Buffer.from('artifact-bytes').toString('base64'),
      'png',
      null,
      'isolated',
      { TABBEAM_BROWSER_OUTPUT_DIR: customOut },
    );
    assert.equal(path.dirname(res.path), customOut);
    assert.equal(fs.readFileSync(res.path, 'utf8'), 'artifact-bytes');
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(res.path).mode & 0o777, 0o600);
    }
  } finally {
    fs.rmSync(customOut, { recursive: true, force: true });
  }
});

test('statusUrlFor maps the pairing wsUrl to the daemon /status endpoint', () => {
  assert.equal(__test.statusUrlFor('ws://127.0.0.1:10088/ws'), 'http://127.0.0.1:10088/status');
  assert.equal(__test.statusUrlFor('wss://[::1]:9000/ws'), 'https://[::1]:9000/status');
  assert.equal(__test.statusUrlFor(''), null);
  assert.equal(__test.statusUrlFor('ws://127.0.0.1:10088/other'), null);
});

test('probeDaemon reports a stopped daemon without opening a WebSocket', async () => {
  const port = await reservePort();
  assert.equal(await __test.probeDaemon(`ws://127.0.0.1:${port}/ws`), false);

  const http = await import('node:http');
  const server = http.createServer((_req, res) => { res.writeHead(401); res.end(); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    assert.equal(await __test.probeDaemon(`ws://127.0.0.1:${server.address().port}/ws`), true, 'any HTTP reply counts as reachable');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

function withFakeDom(count, fn) {
  const saved = { document: globalThis.document, window: globalThis.window, location: globalThis.location };
  const els = Array.from({ length: count }, (_, i) => ({
    nodeType: 1, tagName: 'BUTTON', isConnected: true, isContentEditable: false,
    textContent: `Inspect #${i + 1}`,
    getClientRects: () => [1], getAttribute: () => null, hasAttribute: () => false,
  }));
  globalThis.window = { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) };
  globalThis.document = { title: 'Fake', body: { querySelectorAll: () => els }, querySelectorAll: () => [] };
  globalThis.location = { href: 'https://example.test/fake' };
  try { return fn(); } finally { Object.assign(globalThis, saved); }
}

function createFakeElement(tagName, attributes = {}, dimensions = { width: 40, height: 20 }) {
  const element = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    attributes: { ...attributes },
    children: [],
    parentElement: null,
    isConnected: true,
    isContentEditable: false,
    textContent: attributes.text || '',
    value: '',
    type: attributes.type || (tagName.toLowerCase() === 'input' ? 'text' : ''),
    maxLength: attributes.maxlength === undefined ? -1 : Number(attributes.maxlength),
    id: attributes.id || '',
    className: attributes.class || '',
    getAttribute(name) { return this.attributes[name] ?? null; },
    hasAttribute(name) { return Object.hasOwn(this.attributes, name); },
    matches(selector) {
      return selector.split(',').some((part) => {
        const query = part.trim();
        const tagMatch = /^([a-z][a-z0-9-]*)/i.exec(query);
        if (tagMatch && this.tagName !== tagMatch[1].toUpperCase()) return false;
        const idMatch = /#([\w-]+)/.exec(query);
        if (idMatch && this.id !== idMatch[1]) return false;
        if (query === ':disabled') return Boolean(this.disabled);
        if (query === '[class$="-control"]') return this.className.endsWith('-control');
        const attr = /\[([\w-]+)(?:="([^"]+)")?\]/.exec(query);
        if (attr) return this.hasAttribute(attr[1]) && (attr[2] === undefined || this.getAttribute(attr[1]) === attr[2]);
        return Boolean(tagMatch || idMatch || query === '*');
      });
    },
    querySelectorAll(selector) {
      const descendants = [];
      const visit = (node) => node.children.forEach((child) => { descendants.push(child); visit(child); });
      visit(this);
      return descendants.filter((child) => child.matches(selector));
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    getClientRects() { return dimensions.width > 0 && dimensions.height > 0 ? [1] : []; },
    getBoundingClientRect() { return { ...dimensions, top: 10, left: 10, right: 10 + dimensions.width, bottom: 10 + dimensions.height }; },
    closest(selector) {
      let node = this;
      while (node) { if (node.matches?.(selector)) return node; node = node.parentElement; }
      return null;
    },
    append(child) { child.parentElement = this; this.children.push(child); return child; },
    focus() {},
    click() { this.clicked = true; },
    dispatchEvent(event) { (this.events ||= []).push(event.type); },
  };
  return element;
}

function withFakeTree(root, fn) {
  const saved = { document: globalThis.document, window: globalThis.window, location: globalThis.location };
  const document = {
    title: 'Fake tree',
    body: root,
    documentElement: { clientWidth: 1280, clientHeight: 800 },
    querySelector: (selector) => selector.startsWith('#') ? root.querySelector(selector) : null,
    querySelectorAll: (selector) => root.querySelectorAll(selector),
  };
  globalThis.window = {
    innerWidth: 1280, innerHeight: 800,
    getComputedStyle: (node) => ({ display: node.display ?? 'block', visibility: node.visibility ?? 'visible', opacity: node.opacity ?? '1' }),
    HTMLInputElement: class { set value(text) { this._value = text; } get value() { return this._value ?? ''; } },
    Event,
  };
  globalThis.document = document;
  globalThis.location = { href: 'https://example.test/fake-tree' };
  for (const element of [root, ...root.querySelectorAll('*')]) {
    element.ownerDocument = document;
    if (element.tagName === 'INPUT') {
      Object.defineProperty(element, 'value', Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value'));
    }
  }
  try { return fn(document); } finally { Object.assign(globalThis, saved); }
}

test('pageSnapshot reserves scarce nodes for a visible dialog before background controls', () => {
  const root = createFakeElement('body');
  for (let index = 0; index < 60; index++) root.append(createFakeElement('button', { text: `Background ${index}` }));
  const dialog = root.append(createFakeElement('section', { role: 'dialog', 'aria-modal': 'true' }));
  dialog.append(createFakeElement('button', { text: 'Confirm dialog' }));
  const snap = withFakeTree(root, () => __test.pageSnapshot(null, false, null, { max_nodes: 3 }));
  assert.deepEqual(snap.tree.map((node) => node.label), ['Confirm dialog', 'Background 0', 'Background 1']);
  assert.equal(snap.candidates_total, 61);
  assert.equal(snap.nodes_truncated, true);
  assert.equal(snap.node_limit, 3);
});

test('pageSnapshot prioritizes visible menu and listbox options once, ahead of their containers', () => {
  for (const attrs of [{ role: 'listbox' }, { role: 'menu' }, { role: 'alertdialog' }, { 'aria-modal': 'true' }]) {
    const root = createFakeElement('body');
    root.append(createFakeElement('button', { text: 'Background' }));
    const overlay = root.append(createFakeElement('div', attrs));
    overlay.append(createFakeElement('div', { role: 'option', text: 'Choice' }));
    const snapshot = () => withFakeTree(root, () => pageSnapshot(null, true, null, { max_nodes: 1 }));
    assert.match(snapshot().tree_text, /^@e1 \[option\] Choice/);
    overlay.opacity = '0';
    assert.match(snapshot().tree_text, /^@e1 \[button\] Background/);
  }
});

test('pageSnapshot reports visible large canvases for sparse snapshots', () => {
  const root = createFakeElement('body');
  const canvas = root.append(createFakeElement('canvas', {}, { width: 600, height: 400 }));
  canvas.width = 600;
  canvas.height = 400;
  const snap = withFakeTree(root, () => __test.pageSnapshot(null, true));
  assert.deepEqual(snap.canvas_detected, { count: 1, largest: { width: 600, height: 400 } });
  assert.match(snap.tree_text, /\[canvas_detected: 600x400 — use screenshot or coordinate click\]$/);
  root.append(createFakeElement('canvas', {}, { width: 800, height: 100 }));
  root.append(createFakeElement('canvas', {}, { width: 99, height: 900 }));
  root.append(createFakeElement('canvas', {}, { width: 900, height: 900 })).opacity = '0';
  const snapshot = () => withFakeTree(root, () => pageSnapshot(null, false));
  for (let index = 0; index < 2; index++) root.append(createFakeElement('button'));
  assert.deepEqual(snapshot().canvas_detected, { count: 2, largest: { width: 600, height: 400 } });
  root.append(createFakeElement('button'));
  assert.equal(snapshot().canvas_detected, undefined);
});

test('pageSnapshot diagnoses hidden background tabs with unrendered candidates', () => {
  const root = createFakeElement('body');
  root.append(createFakeElement('button', { text: 'Suspended action' }, { width: 0, height: 0 }));
  const snap = withFakeTree(root, (document) => {
    document.visibilityState = 'hidden';
    return pageSnapshot(null, true);
  });
  assert.equal(snap.visibility_state, 'hidden');
  assert.equal(snap.hidden_tab_empty, true);
  assert.equal(snap.candidates_total, 1);
  assert.match(snap.tree_text, /hidden_tab_empty: document\.visibilityState=hidden/);
  assert.match(snap.tree_text, /activate\/focus tab to trigger render/);
});

test('pageResolveClick falls back from a degenerate DummyInput to its select control', () => {
  const root = createFakeElement('body');
  const control = root.append(createFakeElement('div', { class: 'select-control' }, { width: 160, height: 36 }));
  const wrapper = control.append(createFakeElement('div'));
  const dummy = wrapper.append(createFakeElement('input', { id: 'dummy' }, { width: 0.01, height: 0.19 }));
  dummy.opacity = '0';
  withFakeTree(root, (document) => {
    dummy.disabled = true;
    assert.equal(pageResolveClick('#dummy').blocked, 'disabled');
    dummy.disabled = false;
    const blocker = root.append(createFakeElement('div'));
    document.elementFromPoint = () => blocker;
    assert.equal(pageResolveClick('#dummy').blocked, 'occluded');
    document.elementFromPoint = () => control;
    const result = __test.pageResolveClick('#dummy');
    assert.equal(result.success, true);
    assert.equal(result.fallback_from_degenerate, true);
    assert.equal(control.clicked, true);
    assert.equal(dummy.clicked, undefined);
  });
});

test('serialized pageResolveClick redirects transparent DummyInputs to a visible rs-control', () => {
  const click = Function(`return (${pageResolveClick.toString()})`)();
  for (const [className, width, height] of [['rs-control', 0.01, 0.19], ['rs-control focused', 0.01, 0.19], ['rs-control', 12, 14]]) {
    const root = createFakeElement('body');
    const control = root.append(createFakeElement('div', { class: className }));
    const dummy = control.append(createFakeElement('input', { id: 'dummy' }, { width, height }));
    dummy.opacity = '0';
    withFakeTree(root, (document) => {
      document.elementFromPoint = () => control;
      const result = click('#dummy');
      assert.equal(result.success, true);
      assert.equal(result.fallback_from_degenerate, true);
      assert.equal(control.clicked, true);
      assert.equal(dummy.clicked, undefined);
    });
  }
});

test('pageResolveClick does not redirect display:none or visibility:hidden targets', () => {
  const root = createFakeElement('body');
  const control = root.append(createFakeElement('div', { class: 'rs-control' }));
  const dummy = control.append(createFakeElement('input', { id: 'dummy' }, { width: 0, height: 0 }));
  dummy.opacity = '0';
  withFakeTree(root, () => {
    dummy.display = 'none';
    assert.equal(pageResolveClick('#dummy').blocked, 'hidden');
    dummy.display = 'block';
    dummy.visibility = 'hidden';
    assert.equal(pageResolveClick('#dummy').blocked, 'hidden');
    assert.equal(control.clicked, undefined);
    assert.equal(dummy.clicked, undefined);
  });
});

test('pageResolveFill distributes a six digit OTP across maxlength-one inputs', () => {
  const parent = createFakeElement('div');
  const inputs = Array.from({ length: 6 }, (_, index) => parent.append(createFakeElement('input', {
    id: `otp-${index + 1}`, maxlength: '1', type: 'text',
  })));
  withFakeTree(parent, () => {
    const result = __test.pageResolveFill('#otp-1', '482910');
    assert.equal(result.success, true);
    assert.equal(result.otp_digits, 6);
    assert.deepEqual(inputs.map((input) => input.value), [...'482910']);
    for (const input of inputs) assert.deepEqual(input.events, ['input', 'change']);
    inputs.at(-1).dispatchEvent = () => { inputs[0].value = ''; };
    const failure = pageResolveFill('#otp-1', '482910');
    assert.equal(failure.success, false);
    assert.equal(failure.error, 'fill_verify_failed');
  });
});

test('pageResolveFill groups wrapped OTP cells in form order without crossing another field', () => {
  const form = createFakeElement('form');
  const cells = Array.from({ length: 4 }, (_, index) => {
    if (index === 3) form.append(createFakeElement('textarea'));
    const wrapper = form.append(createFakeElement('label'));
    const cell = wrapper.append(createFakeElement('input', { id: `cell-${index}`, maxlength: '1', type: 'tel' }));
    cell.form = form;
    return cell;
  });
  form.elements = [cells[0], cells[1], cells[2], form.querySelector('textarea'), cells[3]];
  withFakeTree(form, () => {
    assert.equal(pageResolveFill('#cell-0', '1234').error, 'fill_verify_failed');
    assert.deepEqual(cells.map((input) => input.value), ['', '', '', '']);
    assert.equal(pageResolveFill('#cell-1', '012').otp_digits, 3);
    assert.deepEqual(cells.map((input) => input.value), ['0', '1', '2', '']);
  });
});

test('pageSnapshot flags node-limit truncation instead of silently dropping nodes', () => {
  const snap = withFakeDom(500, () => __test.pageSnapshot(null, false));
  assert.equal(snap.tree.length, 400);
  assert.equal(snap.nodes_truncated, true);
  assert.equal(snap.node_limit, 400);
  assert.equal(snap.candidates_total, 500);

  const aria = withFakeDom(500, () => __test.pageSnapshot(null, true));
  assert.equal(aria.nodes_truncated, true);
  assert.match(aria.tree_text.split('\n').at(-1), /^\[truncated\] showing first 400 visible nodes of up to 500 candidates/);
});

test('pageSnapshot leaves small pages unmarked', () => {
  const snap = withFakeDom(100, () => __test.pageSnapshot(null, false));
  assert.equal(snap.tree.length, 100);
  assert.equal(snap.nodes_truncated, undefined);
});

test('pageResolveFill sets <select> via HTMLSelectElement.prototype and matches value or label', () => {
  const saved = { document: globalThis.document, window: globalThis.window };
  const dispatched = [];
  let protoSetterCalled = false;
  class FakeSelectPrototype {}
  Object.defineProperty(FakeSelectPrototype.prototype, 'value', {
    set(v) { protoSetterCalled = true; this._val = v; },
    get() { return this._val; },
  });
  class FakeEvent {
    constructor(type, init) { this.type = type; this.bubbles = Boolean(init?.bubbles); }
  }
  const selectEl = {
    tagName: 'SELECT',
    isConnected: true,
    isContentEditable: false,
    _val: 'low',
    options: [
      { value: 'low', textContent: 'Low', label: 'Low', selected: true },
      { value: 'high', textContent: 'High Priority', label: 'High Priority', selected: false },
    ],
    focus() {},
    dispatchEvent(ev) { dispatched.push({ type: ev.type, bubbles: ev.bubbles }); },
    ownerDocument: null,
  };
  Object.setPrototypeOf(selectEl, FakeSelectPrototype.prototype);
  const winMock = {
    HTMLSelectElement: FakeSelectPrototype,
    HTMLInputElement: class {},
    HTMLTextAreaElement: class {},
    Event: FakeEvent,
    InputEvent: FakeEvent,
  };
  selectEl.ownerDocument = { defaultView: winMock };
  globalThis.window = winMock;
  globalThis.document = { querySelector: (sel) => (sel === '#prio' ? selectEl : null), querySelectorAll: () => [] };
  try {
    const byVal = __test.pageResolveFill('#prio', 'high');
    assert.equal(byVal.success, true);
    assert.equal(byVal.mode, 'select');
    assert.equal(byVal.value, 'high');
    assert.equal(protoSetterCalled, true);
    assert.equal(selectEl._val, 'high');
    assert.deepEqual(dispatched, [
      { type: 'input', bubbles: true },
      { type: 'change', bubbles: true },
    ]);

    const byLabel = __test.pageResolveFill('#prio', 'Low');
    assert.equal(byLabel.success, true);
    assert.equal(byLabel.value, 'low');

    const missing = __test.pageResolveFill('#prio', 'nonexistent');
    assert.equal(missing.success, false);
    assert.match(missing.error, /No matching option/);
  } finally {
    Object.assign(globalThis, saved);
  }
});

test('pageResolveFill verifies select readback after dispatching events', () => {
  const saved = { document: globalThis.document, window: globalThis.window };
  class FakeSelectPrototype {}
  Object.defineProperty(FakeSelectPrototype.prototype, 'value', {
    set(v) { this._value = String(v); },
    get() { return this._value; },
  });
  class FakeEvent {
    constructor(type) { this.type = type; }
  }
  const selectEl = {
    tagName: 'SELECT',
    isConnected: true,
    isContentEditable: false,
    _value: 'low',
    revertOnChange: true,
    options: [
      { value: 'low', textContent: 'Low', label: 'Low', selected: true },
      { value: 'high', textContent: 'High', label: 'High', selected: false },
    ],
    focus() {},
    dispatchEvent(event) {
      if (event.type === 'change' && this.revertOnChange) this._value = 'low';
    },
    ownerDocument: null,
  };
  Object.setPrototypeOf(selectEl, FakeSelectPrototype.prototype);
  const winMock = {
    HTMLSelectElement: FakeSelectPrototype,
    HTMLInputElement: class {},
    HTMLTextAreaElement: class {},
    Event: FakeEvent,
    InputEvent: FakeEvent,
  };
  selectEl.ownerDocument = { defaultView: winMock };
  globalThis.window = winMock;
  globalThis.document = { querySelector: (sel) => (sel === '#priority' ? selectEl : null), querySelectorAll: () => [] };
  try {
    const reverted = __test.pageResolveFill('#priority', 'high');
    assert.equal(reverted.success, false);
    assert.equal(reverted.error, 'fill_verify_failed');
    assert.equal(reverted.verified, false);
    assert.equal(reverted.no_effect, true);
    assert.equal(reverted.actual_preview, 'low');

    selectEl.revertOnChange = false;
    const matched = __test.pageResolveFill('#priority', 'high');
    assert.equal(matched.success, true);
    assert.equal(matched.verified, true);
    assert.equal(matched.verification, 'dom');
    assert.equal(matched.value, 'high');
  } finally {
    Object.assign(globalThis, saved);
  }
});

test('pageResolveFill prefers real #e23 ids and falls back to snapshot refs', () => {
  const fallback = createFakeElement('input', { id: 'snapshot-target' });
  const realId = createFakeElement('input', { id: 'e23' });
  const root = createFakeElement('div');
  root.append(fallback);
  root.append(realId);
  const refs = new Map([['@e23', fallback]]);
  withFakeTree(root, () => {
    globalThis.window.__tabbeamRefs = refs;
    const idPriority = __test.pageResolveFill('#e23', 'real-id');
    assert.equal(idPriority.success, true);
    assert.equal(realId.value, 'real-id');
    assert.equal(fallback.value, '');

    realId.id = 'other';
    const refFallback = __test.pageResolveFill('#e23', 'snapshot-ref');
    assert.equal(refFallback.success, true);
    assert.equal(fallback.value, 'snapshot-ref');
    assert.equal(__test.findDeep(globalThis.document, '#e23'), fallback);

    const formResult = __test.pageFillFormLocal([{ selector: '#e23', value: 'form-ref' }]);
    assert.equal(formResult.ok, true);
    assert.equal(fallback.value, 'form-ref');
  });
});

test('pageResolveClick resolves #e23 to a snapshot ref when no real id exists', () => {
  const button = createFakeElement('button', { id: 'snapshot-button', text: 'Open' });
  const root = createFakeElement('div');
  root.append(button);
  withFakeTree(root, () => {
    globalThis.window.__tabbeamRefs = new Map([['@e23', button]]);
    const result = __test.pageResolveClick('#e23', { force: true });
    assert.equal(result.success, true);
    assert.equal(button.clicked, true);
  });
});

test('pageFillFormLocal handles checkbox, radio, and select compactly', () => {
  const saved = { document: globalThis.document, window: globalThis.window };
  const checkbox = createFakeElement('input', { id: 'agree', type: 'checkbox' });
  checkbox.checked = false;
  let checkboxClicks = 0;
  checkbox.click = () => { checkbox.checked = !checkbox.checked; checkboxClicks += 1; };
  const radio = createFakeElement('input', { id: 'choice', type: 'radio' });
  radio.checked = false;
  let radioClicks = 0;
  radio.click = () => { radio.checked = true; radioClicks += 1; };
  const select = {
    tagName: 'SELECT', type: '', id: 'priority', isConnected: true, isContentEditable: false,
    options: [{ value: 'p1', textContent: 'Urgent', label: 'Urgent', selected: false }],
    focus() {}, dispatchEvent() {},
  };
  const elements = new Map([['#agree', checkbox], ['#choice', radio], ['#priority', select]]);
  globalThis.document = { querySelector: (selector) => elements.get(selector) || null, querySelectorAll: () => [] };
  globalThis.window = {
    __tabbeamRefs: new Map(),
    HTMLInputElement: class {}, HTMLTextAreaElement: class {}, HTMLSelectElement: class {},
    Event: class { constructor(type) { this.type = type; } }, InputEvent: class { constructor(type) { this.type = type; } },
  };
  try {
    const result = __test.pageFillFormLocal([
      { selector: '#agree', value: 'checked' },
      { selector: '#choice', value: false },
      { selector: '#priority', value: 'Urgent' },
    ]);
    assert.equal(result.ok, true);
    assert.equal(checkbox.checked, true);
    assert.equal(checkboxClicks, 1);
    assert.equal(radio.checked, false);
    assert.equal(radioClicks, 0);
    assert.equal(select.options[0].selected, true);
    assert.equal(result.results.every((entry) => entry.verified === true), true);
    assert.equal(result.results.every((entry) => !Object.hasOwn(entry, 'value')), true);
  } finally {
    Object.assign(globalThis, saved);
  }
});

test('pageFillFormLocal omits value for input, textarea, and select successes', () => {
  const root = createFakeElement('body');
  const input = root.append(createFakeElement('input', { id: 'name', type: 'text' }));
  const textarea = root.append(createFakeElement('textarea', { id: 'notes' }));
  const select = root.append(createFakeElement('select', { id: 'priority' }));
  select.options = [{ value: 'p1', textContent: 'Urgent', label: 'Urgent', selected: false }];
  withFakeTree(root, () => {
    window.HTMLTextAreaElement = class {};
    window.HTMLSelectElement = class {};
    const result = pageFillFormLocal([
      { selector: '#name', value: 'Lanbo' },
      { selector: '#notes', value: 'Remember this' },
      { selector: '#priority', value: 'Urgent' },
    ]);
    assert.equal(result.ok, true);
    assert.equal(input.value, 'Lanbo');
    assert.equal(textarea.value, 'Remember this');
    assert.equal(select.value, 'p1');
    assert.equal(result.results.every((entry) => entry.verified === true), true);
    assert.equal(result.results.every((entry) => !Object.hasOwn(entry, 'value')), true);
  });
});

test('password fills verify readback without exposing values or previews', () => {
  const root = createFakeElement('body');
  const resolveSuccess = root.append(createFakeElement('input', { id: 'resolve-success', type: 'password' }));
  const resolveFailure = root.append(createFakeElement('input', { id: 'resolve-failure', type: 'password' }));
  const formSuccess = root.append(createFakeElement('input', { id: 'form-success', type: 'password' }));
  const formFailure = root.append(createFakeElement('input', { id: 'form-failure', type: 'password' }));
  withFakeTree(root, () => {
    Object.defineProperty(window.HTMLInputElement.prototype, 'value', {
      configurable: true,
      set(value) {
        if (!this.rejectWrite) this._storedValue = String(value);
      },
      get() { return this._storedValue ?? ''; },
    });
    for (const element of [resolveSuccess, resolveFailure, formSuccess, formFailure]) {
      Object.defineProperty(element, 'value', Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value'));
    }
    resolveFailure.rejectWrite = true;
    formFailure.rejectWrite = true;
    resolveFailure._storedValue = 'old-secret';
    formFailure._storedValue = 'old-form-secret';

    const resolved = pageResolveFill('#resolve-success', 'secret-42');
    assert.equal(resolved.success, true);
    assert.equal(resolved.verified, true);
    assert.equal(Object.hasOwn(resolved, 'value'), false);
    assert.equal(resolveSuccess.value, 'secret-42');

    const resolvedFailure = pageResolveFill('#resolve-failure', 'new-secret');
    assert.equal(resolvedFailure.success, false);
    assert.equal(resolvedFailure.error, 'fill_verify_failed');
    assert.equal(resolvedFailure.verified, false);
    assert.equal(Object.hasOwn(resolvedFailure, 'actual_preview'), false);

    const formResult = pageFillFormLocal([
      { selector: '#form-success', value: 'form-secret' },
      { selector: '#form-failure', value: 'new-form-secret' },
    ], false);
    assert.equal(formResult.ok, false);
    const formSuccessResult = formResult.results.find((entry) => entry.selector === '#form-success');
    const formFailureResult = formResult.results.find((entry) => entry.selector === '#form-failure');
    assert.equal(formSuccessResult.verified, true);
    assert.equal(Object.hasOwn(formSuccessResult, 'value'), false);
    assert.equal(formFailureResult.error, 'fill_verify_failed');
    assert.equal(formFailureResult.verified, false);
    assert.equal(Object.hasOwn(formFailureResult, 'actual_preview'), false);
    assert.equal(formSuccess.value, 'form-secret');
  });
});

test('Shadow DOM traversal works in snapshot, find, fill, click, and read_page', () => {
  const saved = { document: globalThis.document, window: globalThis.window, location: globalThis.location };
  let clicked = false;
  const shadowInput = {
    nodeType: 1, tagName: 'INPUT', type: 'text', isConnected: true, isContentEditable: false,
    value: '',
    children: [],
    getClientRects: () => [1],
    getAttribute: (k) => (k === 'placeholder' ? 'Enter secret' : null),
    hasAttribute: () => false,
    matches: (sel) => sel.includes('input'),
    focus() {},
    dispatchEvent() {},
  };
  const shadowBtn = {
    nodeType: 1, tagName: 'BUTTON', isConnected: true, isContentEditable: false,
    textContent: 'Submit Shadow', innerText: 'Submit Shadow', children: [],
    getClientRects: () => [1],
    getAttribute: () => null,
    hasAttribute: () => false,
    matches: (sel) => sel.includes('button'),
    scrollIntoView() {},
    click() { clicked = true; },
  };
  const shadowRoot = {
    children: [shadowInput, shadowBtn],
    querySelector: (sel) => (sel === '#shadow-secret' ? shadowInput : sel === '#shadow-submit' ? shadowBtn : null),
    querySelectorAll: (sel) => (sel === '*' ? [shadowInput, shadowBtn] : []),
  };
  const host = {
    nodeType: 1, tagName: 'DIV', isConnected: true, isContentEditable: false,
    shadowRoot, children: [],
    getClientRects: () => [1],
    getAttribute: () => null,
    hasAttribute: () => false,
    matches: () => false,
  };
  class FakeInputProto {}
  Object.defineProperty(FakeInputProto.prototype, 'value', {
    set(v) {
      this._v = String(v);
      Object.defineProperty(this, 'value', { configurable: true, enumerable: true, writable: true, value: this._v });
    },
    get() { return this._v ?? ''; },
  });
  class FakeEvent { constructor(t) { this.type = t; } }
  const winMock = {
    HTMLInputElement: FakeInputProto,
    HTMLTextAreaElement: class {},
    HTMLSelectElement: class {},
    Event: FakeEvent,
    InputEvent: FakeEvent,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
  };
  shadowInput.ownerDocument = { defaultView: winMock };
  globalThis.window = winMock;
  globalThis.location = { href: 'https://example.test/shadow' };
  globalThis.document = {
    title: 'Shadow',
    body: {
      nodeType: 1, tagName: 'BODY', children: [host], innerText: 'Light',
      querySelector: () => null,
      querySelectorAll: (sel) => (sel === '*' ? [host] : []),
    },
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === '*' ? [host] : []),
  };
  try {
    const snap = __test.pageSnapshot(null, true);
    assert.match(snap.tree_text, /Submit Shadow/);

    const found = __test.pageFind('Submit Shadow');
    assert.equal(found.matches.length, 1);
    const limited = __test.pageFind('Submit Shadow', 1);
    assert.equal(limited.matches.length, 1);
    assert.equal(limited.truncated, false);

    const fillRes = __test.pageResolveFill('#shadow-secret', 'SEC-42');
    assert.equal(fillRes.success, true);
    assert.equal(fillRes.verified, true);
    assert.equal(shadowInput._v, 'SEC-42');

    const clickRes = __test.pageResolveClick('#shadow-submit');
    assert.equal(clickRes.success, true);
    assert.equal(clicked, true);

    const page = __test.pageRead(5000, 0, null);
    assert.match(page.text, /Submit Shadow/);
  } finally {
    Object.assign(globalThis, saved);
  }
});

test('snapshot cache key separates aria variants', () => {
  const key = __test.snapshotCacheKey('s', 7, 'https://example.test', { format: 'compact', aria: false });
  const ariaKey = __test.snapshotCacheKey('s', 7, 'https://example.test', { format: 'compact', aria: true });
  assert.notEqual(key, ariaKey);
});

test('snapshot forwards max_nodes and merges frame canvases without spending nodes on hints', async () => {
  const tabId = 9510;
  registerTab(tabId);
  const session = 'frame-canvas';
  __test.sessions.set(session, { currentTabId: tabId, tabs: new Map([[tabId, { borrowed: false }]]) });
  const calls = [];
  executeScriptOverride = async ({ func, args, target }) => {
    assert.equal(func, pageSnapshot);
    calls.push(args[3].max_nodes);
    const frames = target.allFrames ? [0, 7] : target.frameIds;
    return frames.map((frameId) => {
      const root = createFakeElement('body');
      root.append(createFakeElement('button', { text: `Button ${frameId}` }));
      root.append(createFakeElement('canvas', {}, frameId ? { width: 600, height: 400 } : { width: 800, height: 100 }));
      return { frameId, result: withFakeTree(root, () => func(...args)) };
    });
  };
  const snapshot = (max_nodes, extra) => __test.executeCommand('snapshot', { tabId, max_nodes, ...extra }, session);
  try {
    const canvas = { count: 2, largest: { width: 600, height: 400 } };
    const small = await snapshot(1);
    assert.equal(small.node_limit, 1);
    assert.doesNotMatch(small.tree_text, /Button 7/);
    assert.deepEqual(small.canvas_detected, canvas);
    const larger = await snapshot(2);
    assert.match(larger.tree_text, /@ef7-1 \[button\] Button 7/);
    assert.equal(larger.nodes_truncated, undefined);
    assert.deepEqual(larger.canvas_detected, canvas);
    const tree = await snapshot(1, { format: 'tree' });
    assert.equal(tree.tree.length, 1);
    assert.equal(tree.node_limit, 1);
    assert.deepEqual(tree.canvas_detected, canvas);
    await snapshot(3, { ref: '@ef7-1' });
    assert.deepEqual(calls, [1, 2, 1, 3]);
  } finally {
    executeScriptOverride = null;
    __test.sessions.delete(session);
    liveTabs.delete(tabId);
  }
});

test('pageFind reports exact limits without false truncation and stops before extra refs', () => {
  const saved = { document: globalThis.document, window: globalThis.window };
  const makeMatch = () => ({
    nodeType: 1, tagName: 'BUTTON', children: [], innerText: 'match', textContent: 'match',
    isConnected: true, getAttribute: () => null, closest: () => null,
    matches: () => true,
  });
  const elements = [makeMatch(), makeMatch()];
  const win = { __tabbeamRefs: new Map(), __tabbeamRefSeq: 1 };
  globalThis.window = win;
  globalThis.document = {
    body: { querySelectorAll: () => elements },
    querySelectorAll: () => elements,
  };
  try {
    const exact = __test.pageFind('match', 2);
    assert.equal(exact.matches.length, 2);
    assert.equal(exact.truncated, false);
    assert.equal(win.__tabbeamRefSeq, 3);
    elements.push(makeMatch());
    const over = __test.pageFind('match', 2);
    assert.equal(over.matches.length, 2);
    assert.equal(over.truncated, true);
    assert.equal(over.result_limit, 2);
    assert.equal(win.__tabbeamRefSeq, 3);
  } finally {
    Object.assign(globalThis, saved);
  }
});

test('multi-frame refs and cross-origin iframe targeting route to the matching frameId', async () => {
  registerTab(950);
  const st = { currentTabId: 950, groupId: null, workId: 'w-frame', tabs: new Map([[950, { borrowed: false, mark: null, workId: 'w-frame' }]]) };
  __test.sessions.set('frame-s', st);

  assert.deepEqual(__test.parseRefSelector('@e12'), { isRef: true, frameId: 0, localSelector: '@e12' });
  assert.deepEqual(__test.parseRefSelector('@ef7-3'), { isRef: true, frameId: 7, localSelector: '@e3' });
  assert.equal(__test.rewriteRef('@e3', 7), '@ef7-3');
  assert.equal(__test.rewriteRef('@e3', 0), '@e3');

  const seenCalls = [];
  executeScriptOverride = async ({ target, args }) => {
    seenCalls.push({ target, args });
    if (target.allFrames) {
      return [
        { frameId: 0, result: { url: 'https://main.test', title: 'Main', tree: [{ ref: '@e1', role: 'heading:h1', label: 'Main' }], frames: [{ frame: '#f1', src: 'https://cross.test' }] } },
        { frameId: 7, result: { url: 'https://cross.test', title: 'Cross', tree: [{ ref: '@e1', role: 'button', label: 'Submit Cross-Origin' }], frames: [] } },
      ];
    }
    if (target.frameIds?.[0] === 7) {
      return [{ frameId: 7, result: { success: true, tag: 'button', text: 'Submit Cross-Origin' } }];
    }
    return [{ frameId: 0, result: { success: false, notFound: true } }];
  };
  try {
    const snap = await __test.executeCommand('snapshot', { tabId: 950, format: 'tree' }, 'frame-s');
    const crossNode = snap.tree.find((n) => n.label === 'Submit Cross-Origin');
    assert.equal(crossNode.ref, '@ef7-1');
    assert.equal(crossNode.frameId, 7);

    const clickRes = await __test.executeCommand('click', { tabId: 950, selector: '@ef7-1' }, 'frame-s');
    assert.equal(clickRes.success, true);
    assert.equal(clickRes.frameId, 7);
    const targetedCall = seenCalls.at(-1);
    assert.deepEqual(targetedCall.target.frameIds, [7]);
    assert.equal(targetedCall.args[0], '@e1');
  } finally {
    executeScriptOverride = null;
    __test.sessions.delete('frame-s');
    liveTabs.delete(950);
  }
});

test('pageScrollToTarget uses instant scroll in background tabs', async () => {
  const saved = { document: globalThis.document, window: globalThis.window };
  const scrollCalls = [];
  const docEl = { scrollHeight: 2000, clientHeight: 800, scrollTop: 0, offsetHeight: 2000 };
  globalThis.window = {
    innerHeight: 800,
    scrollY: 0,
    scrollTo(opts) {
      scrollCalls.push(opts);
      this.scrollY = opts.top;
      docEl.scrollTop = opts.top;
    },
    dispatchEvent() {},
    getComputedStyle: () => ({ overflowY: 'visible' }),
  };
  globalThis.document = {
    hidden: true,
    scrollingElement: docEl,
    documentElement: docEl,
    querySelectorAll: () => [],
  };
  try {
    const res = await __test.pageScrollToTarget('bottom');
    assert.equal(res.found, true);
    assert.equal(scrollCalls[0].behavior, 'instant');
    assert.equal(res.scrollY, 1200);
    assert.equal(res.scrollPercent, 100);
  } finally {
    Object.assign(globalThis, saved);
  }
});

test('click with dialog option handles confirm via CDP and immediately detaches debugger', async () => {
  registerTab(960);
  const st = { currentTabId: 960, groupId: null, workId: 'w-dlg', tabs: new Map([[960, { borrowed: false, mark: null, workId: 'w-dlg' }]]) };
  __test.sessions.set('dlg-s', st);
  debuggerAttachLog = [];
  debuggerDetachLog = [];
  cdpLog = [];

  executeScriptOverride = async () => {
    for (const fn of debuggerEventListeners) {
      fn({ tabId: 960 }, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Approve?' });
    }
    return [{ frameId: 0, result: { success: true, tag: 'button', text: 'Approve' } }];
  };
  try {
    const res = await __test.executeCommand('click', { tabId: 960, selector: '#trigger-confirm', dialog: 'accept' }, 'dlg-s');
    assert.equal(res.success, true);
    assert.equal(res.dialog_handled, true);
    assert.equal(res.dialog.action, 'accept');
    assert.equal(res.dialog.type, 'confirm');
    assert.ok(cdpLog.some((c) => c.method === 'Page.enable'));
    assert.ok(cdpLog.some((c) => c.method === 'Page.handleJavaScriptDialog' && c.params.accept === true));
    assert.deepEqual(debuggerAttachLog, [960]);
    assert.deepEqual(debuggerDetachLog, [960], 'debugger must detach right after dialog click');
    assert.equal(__test.attachedDebuggers.has(960), false);
  } finally {
    executeScriptOverride = null;
    __test.sessions.delete('dlg-s');
    liveTabs.delete(960);
  }
});

test('close_tab and finish_browser_work bypass a stuck tabQueue without deadlocking', async () => {
  registerTab(970);
  const st = { currentTabId: 970, groupId: null, workId: 'w-q', tabs: new Map([[970, { borrowed: false, mark: null, workId: 'w-q' }]]) };
  __test.sessions.set('q-s', st);

  executeScriptOverride = async () => new Promise(() => {}); // hangs forever
  const hungEval = __test.handleCommand('evaluate', { tabId: 970, code: '1+1', timeout_ms: 5000 }, 'q-s');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(__test.tabQueues.has(970), true);

  // finish_browser_work must complete immediately without waiting for hungEval!
  const finishRes = await Promise.race([
    __test.handleCommand('finish_browser_work', {}, 'q-s'),
    new Promise((_, rej) => setTimeout(() => rej(new Error('finish_browser_work deadlocked behind tabQueue')), 1000)),
  ]);
  assert.equal(finishRes.success, true);
  assert.deepEqual(finishRes.closedTabIds, [970]);
  assert.equal(liveTabs.has(970), false);
  assert.equal(__test.tabQueues.has(970), false);

  executeScriptOverride = null;
  hungEval.catch(() => {});
});

test('v1.4.4 snapshot default compact text, select options, and delta baseline', async () => {
  registerTab(980);
  const st = { currentTabId: 980, groupId: null, workId: 'w-snap', tabs: new Map([[980, { borrowed: false, mark: null, workId: 'w-snap' }]]) };
  __test.sessions.set('snap-s', st);
  let phase = 1;
  executeScriptOverride = async ({ target }) => {
    if (target.allFrames) {
      const treeText = phase === 1
        ? '@e1 [textbox] Name\n@e2 [combobox] Country value="us" options=["us":"United States","jp":"Japan"]\n@e3 [button] Save\n@e4 [button] Cancel'
        : '@e1 [textbox] Name value="Lanbo"\n@e2 [combobox] Country value="us" options=["us":"United States","jp":"Japan"]\n@e3 [button] Save\n@e4 [button] Cancel';
      return [{
        frameId: 0,
        result: {
          url: 'https://snap.test',
          title: 'Snap',
          tree_text: treeText,
          frames: [],
        },
      }];
    }
    return [{ frameId: 0, result: { success: true } }];
  };
  try {
    const s1 = await __test.executeCommand('snapshot', { tabId: 980, delta: true }, 'snap-s');
    assert.equal(typeof s1.tree_text, 'string');
    assert.equal(s1.tree, undefined);
    assert.match(s1.tree_text, /@e2 \[combobox\] Country value="us" options=\["us":"United States","jp":"Japan"\]/);
    assert.equal(s1.delta, false);

    const s2 = await __test.executeCommand('snapshot', { tabId: 980, delta: true }, 'snap-s');
    assert.equal(s2.unchanged, true);
    assert.equal(s2.delta, true);

    phase = 2;
    const s3 = await __test.executeCommand('snapshot', { tabId: 980, delta: true }, 'snap-s');
    assert.equal(s3.unchanged, false);
    assert.equal(s3.delta, true);
    assert.match(s3.changed_text, /value="Lanbo"/);
    assert.equal(s3.changed_text.includes('@e3 [button] Save'), false);
  } finally {
    executeScriptOverride = null;
    __test.snapshotBaselines.delete('snap-s:980:compact:false::::');
    __test.sessions.delete('snap-s');
    liveTabs.delete(980);
  }
});

test('v1.4.4 click detects overlay occlusion and supports force bypass', () => {
  const saved = { document: globalThis.document, window: globalThis.window, getComputedStyle: globalThis.getComputedStyle };
  const overlayEl = {
    tagName: 'DIV',
    id: 'modal-backdrop',
    className: 'overlay',
    nodeType: 1,
    getAttribute: () => null,
    contains: () => false,
  };
  let clicked = 0;
  const btnEl = {
    tagName: 'BUTTON',
    id: 'target-btn',
    className: '',
    nodeType: 1,
    isConnected: true,
    disabled: false,
    textContent: 'Submit',
    innerText: 'Submit',
    style: { transition: 'existing-transition', transform: 'rotate(1deg)' },
    getAttribute: () => null,
    contains: (other) => other === btnEl,
    closest: () => null,
    scrollIntoView() {},
    focus() {},
    getClientRects: () => [{ left: 100, top: 100, width: 120, height: 40 }],
    getBoundingClientRect: () => ({ left: 100, top: 100, width: 120, height: 40 }),
    dispatchEvent() {},
    click() { clicked += 1; },
    getRootNode: () => globalThis.document,
  };
  globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible', opacity: '1', pointerEvents: 'auto' });
  globalThis.window = {
    __tabbeamRefs: new Map([['@e1', btnEl]]),
    MouseEvent: class MouseEvent { constructor(type) { this.type = type; } },
    PointerEvent: class PointerEvent { constructor(type) { this.type = type; } },
    getComputedStyle: globalThis.getComputedStyle,
  };
  globalThis.document = {
    body: {},
    querySelector: () => null,
    querySelectorAll: () => [],
    elementFromPoint: () => overlayEl,
  };
  try {
    const blocked = __test.pageResolveClick('@e1', {});
    assert.equal(blocked.success, false);
    assert.equal(blocked.blocked, 'occluded');
    assert.equal(blocked.coveredBy, 'div#modal-backdrop.overlay');
    assert.match(blocked.error, /covered by div#modal-backdrop\.overlay/);
    assert.equal(clicked, 0);

    const forced = __test.pageResolveClick('@e1', { force: true });
    assert.equal(forced.success, true);
    assert.equal(clicked, 1);
    assert.equal(btnEl.style.transition, 'existing-transition');
    assert.equal(btnEl.style.transform, 'rotate(1deg)');
  } finally {
    Object.assign(globalThis, saved);
  }
});

test('v1.4.4 fill type mode, drag, and wait_for_download detach debugger / track downloads', async () => {
  registerTab(985);
  const st = { currentTabId: 985, groupId: null, workId: 'w-v4', tabs: new Map([[985, { borrowed: false, mark: null, workId: 'w-v4' }]]) };
  __test.sessions.set('v4-s', st);
  debuggerAttachLog = [];
  debuggerDetachLog = [];
  cdpLog = [];
  executeScriptOverride = async ({ args }) => {
    if (args?.length === 2) {
      return [{ frameId: 0, result: { success: true, tag: 'input', type: 'text', value: '' } }];
    }
    return [{ frameId: 0, result: { found: true, x: 50, y: 60, tag: 'div' } }];
  };
  try {
    const typeRes = await __test.executeCommand('fill', { tabId: 985, selector: '#combo', value: 'ab', type: true, press_enter: true }, 'v4-s');
    assert.equal(typeRes.success, true);
    assert.equal(typeRes.mode, 'type');
    assert.equal(typeRes.typedLength, 2);
    assert.ok(cdpLog.some((c) => c.method === 'Input.dispatchKeyEvent' && c.params.text === 'a'));
    assert.ok(cdpLog.some((c) => c.method === 'Input.dispatchKeyEvent' && c.params.key === 'Enter'));
    assert.deepEqual(debuggerDetachLog, [985]);

    debuggerAttachLog = [];
    debuggerDetachLog = [];
    cdpLog = [];
    const dragRes = await __test.executeCommand('drag', { tabId: 985, source: '#slider', delta_x: 100, delta_y: 0, steps: 3 }, 'v4-s');
    assert.equal(dragRes.success, true);
    assert.equal(dragRes.to.x, 150);
    assert.ok(cdpLog.some((c) => c.method === 'Input.dispatchMouseEvent' && c.params.type === 'mousePressed'));
    assert.ok(cdpLog.some((c) => c.method === 'Input.dispatchMouseEvent' && c.params.type === 'mouseReleased'));
    assert.deepEqual(debuggerDetachLog, [985]);

    const tmpDl = path.join(os.tmpdir(), `tabbeam-dl-test-${Date.now()}.txt`);
    fs.writeFileSync(tmpDl, 'export-ok\nline2', 'utf8');
    try {
      downloadSearchResult = [{ id: 42, filename: tmpDl, url: 'https://dl.test/file.txt', mime: 'text/plain', state: 'complete', totalBytes: 15, bytesReceived: 15, startTime: new Date().toISOString() }];
      const dlRes = await __test.executeCommand('wait_for_download', { timeout_ms: 1000, since_ms: 0 }, 'v4-s');
      assert.equal(dlRes.success, true);
      assert.equal(dlRes.id, 42);
      const processed = postProcessResult('wait_for_download', { read_text: true }, { ok: true, data: dlRes });
      assert.equal(processed.data.text, 'export-ok\nline2');
      assert.equal(processed.data.truncated, false);
    } finally {
      fs.rmSync(tmpDl, { force: true });
      downloadSearchResult = [];
    }
  } finally {
    executeScriptOverride = null;
    __test.sessions.delete('v4-s');
    liveTabs.delete(985);
  }
});

test('v1.4.4 retries transient Execution context destroyed errors and traverses closed Shadow DOM', async () => {
  registerTab(988);
  const st = { currentTabId: 988, groupId: null, workId: 'w-retry', tabs: new Map([[988, { borrowed: false, mark: null, workId: 'w-retry' }]]) };
  __test.sessions.set('retry-s', st);
  let attempts = 0;
  executeScriptOverride = async () => {
    attempts += 1;
    if (attempts === 1) throw new Error('Execution context was destroyed.');
    return [{ frameId: 0, result: { ok: true, value: 'recovered' } }];
  };
  try {
    const res = await __test.executeCommand('evaluate', { tabId: 988, code: '"recovered"' }, 'retry-s');
    assert.equal(res.value, 'recovered');
    assert.equal(attempts, 2);
  } finally {
    executeScriptOverride = null;
    __test.sessions.delete('retry-s');
    liveTabs.delete(988);
  }

  const saved = { document: globalThis.document, window: globalThis.window, getComputedStyle: globalThis.getComputedStyle, location: globalThis.location };
  const secretBtn = {
    tagName: 'BUTTON',
    nodeType: 1,
    isConnected: true,
    children: [],
    disabled: false,
    textContent: 'Inside Closed Shadow',
    innerText: 'Inside Closed Shadow',
    matches: (sel) => sel.includes('button'),
    getAttribute: () => null,
    getClientRects: () => [{ left: 10, top: 10, width: 80, height: 24 }],
    getBoundingClientRect: () => ({ left: 10, top: 10, width: 80, height: 24 }),
    scrollIntoView() {},
    focus() {},
    contains: (x) => x === secretBtn,
    closest: () => null,
    dispatchEvent() {},
    click() {},
  };
  const shadowHost = {
    tagName: 'DIV',
    nodeType: 1,
    children: [],
    shadowRoot: null,
    __closedShadowRoot: { children: [secretBtn], querySelectorAll: () => [secretBtn] },
    matches: () => false,
    getAttribute: () => null,
    getClientRects: () => [{ left: 0, top: 0, width: 200, height: 100 }],
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 100 }),
  };
  globalThis.location = { href: 'https://shadow.test' };
  globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible', opacity: '1', pointerEvents: 'auto' });
  globalThis.window = {
    __tabbeamRefs: new Map(),
    location: globalThis.location,
    getComputedStyle: globalThis.getComputedStyle,
  };
  globalThis.document = {
    title: 'Closed Shadow',
    body: { tagName: 'BODY', nodeType: 1, children: [shadowHost], matches: () => false, getAttribute: () => null, querySelectorAll: () => [shadowHost] },
    querySelectorAll: () => [],
  };
  try {
    const snap = __test.pageSnapshot(null, false, null, {});
    const found = snap.tree.find((n) => n.label === 'Inside Closed Shadow');
    assert.ok(found, 'expected button inside closed Shadow DOM to appear in pageSnapshot');
  } finally {
    Object.assign(globalThis, saved);
  }
});

const evaluationCases = [
  ['6 * 7', 42],
  ['const answer = 42; return answer;', 42],
  ['Promise.resolve(42)', 42],
  ['await Promise.resolve(42)', 42],
  ['await Promise.resolve(42);', 42],
  ['await (Promise.resolve(42))', 42],
  ['const base = await Promise.resolve(40);\nconst extra = await Promise.resolve(2);\nreturn base + extra;', 42],
  ['await Promise.resolve("quoted \\"text\\"")', 'quoted "text"'],
];

const evaluationFailures = [
  ['(++globalThis.counter, Promise.reject(new Error("promise failed")))', 'promise failed'],
  ['(() => { ++globalThis.counter; throw new SyntaxError("runtime syntax"); })()', 'runtime syntax'],
  ['(++globalThis.counter, await Promise.reject(new SyntaxError("async syntax")))', 'async syntax'],
  ['++globalThis.counter;\nawait Promise.resolve();\nthrow new EvalError("unsafe-eval at runtime");', 'unsafe-eval at runtime'],
];

test('serialized pageEval compiles expressions and statements before a single execution', async () => {
  const context = createContext({ counter: 0 });
  const evaluate = runInContext(`(${pageEval})`, context);
  for (const [code, expected] of evaluationCases) {
    const result = await evaluate(code);
    assert.equal(result.ok, true, `${code}: ${result.error}`);
    assert.equal(result.value, expected, code);
  }
  for (const [code, message] of evaluationFailures) {
    context.counter = 0;
    const result = await evaluate(code);
    assert.equal(result.ok, false);
    assert.equal(result.error, message);
    assert.equal(result.cspBlocked, undefined);
    assert.equal(context.counter, 1);
  }
  context.counter = 0;
  const invalid = await evaluate('++globalThis.counter; const value = await ;');
  assert.equal(invalid.ok, false);
  assert.equal(context.counter, 0);
  const blocked = createContext({}, { codeGeneration: { strings: false } });
  assert.equal((await runInContext(`(${pageEval})('await Promise.resolve(42)')`, blocked)).cspBlocked, true);
});

test('pageEval rejects invalid direct inputs before dynamic compilation', async () => {
  const context = createContext();
  const evaluate = runInContext(`(${pageEval})`, context);
  for (const code of [null, '  \n  ']) {
    const result = await evaluate(code);
    assert.equal(result.ok, false);
    assert.equal(result.error, 'evaluate code must be a non-empty string');
  }
});

test('evaluate CSP fallback awaits results and never retries runtime SyntaxError', async () => {
  const tabId = 1090;
  const session = 'eval-csp';
  registerTab(tabId);
  __test.sessions.set(session, { currentTabId: tabId, tabs: new Map([[tabId, { borrowed: true }]]) });
  const context = createContext({ counter: 0 });
  const originalSend = chromeMock.debugger.sendCommand;
  let evaluations = 0;
  executeScriptOverride = async () => [{ result: { ok: false, cspBlocked: true } }];
  chromeMock.debugger.sendCommand = async (target, method, params) => {
    if (method !== 'Runtime.evaluate') return originalSend(target, method, params);
    evaluations++;
    assert.equal(params.awaitPromise, true);
    assert.equal(params.returnByValue, true);
    try {
      return { result: { value: await runInContext(params.expression, context) } };
    } catch (error) {
      return { exceptionDetails: { exception: { className: error.name, description: error.message } } };
    }
  };
  const evaluate = (code) => __test.executeCommand('evaluate', { tabId, code }, session);
  try {
    for (const [code, message] of evaluationFailures) {
      context.counter = 0;
      evaluations = 0;
      await assert.rejects(evaluate(code), { message });
      assert.equal(context.counter, 1);
      assert.equal(evaluations, 1);
    }
    for (const [code, expected] of evaluationCases) {
      evaluations = 0;
      assert.deepEqual(await evaluate(code), { type: typeof expected, value: expected, via: 'cdp' });
      assert.equal(evaluations, 1);
    }
  } finally {
    chromeMock.debugger.sendCommand = originalSend;
    executeScriptOverride = null;
    __test.sessions.delete(session);
    liveTabs.delete(tabId);
  }
});

test('evaluate and click accept aliases and reject missing required parameters before injection', async () => {
  registerTab(989);
  __test.sessions.set('arg-alias-s', { currentTabId: 989, groupId: null, workId: 'w-args', tabs: new Map([[989, { borrowed: false }]]) });
  const calls = [];
  executeScriptOverride = async (options) => {
    calls.push(options);
    if (options.func === pageResolveClick) return [{ frameId: 0, result: { success: true, tag: 'button' } }];
    if (options.func.name === 'pageLocateRect') return [{ frameId: 0, result: { found: true, x: 12, y: 13 } }];
    if (options.func.name === 'pageEval') return [{ frameId: 0, result: { ok: true, value: 'alias-result' } }];
    return [{ frameId: 0, result: { success: true, found: true } }];
  };
  try {
    const evaluated = await __test.executeCommand('evaluate', { tabId: 989, expression: '"alias-result"' }, 'arg-alias-s');
    assert.equal(evaluated.value, 'alias-result');
    assert.equal(calls.at(-1).args[0], '"alias-result"');
    const clicked = await __test.executeCommand('click', { tabId: 989, ref: '#alias-target' }, 'arg-alias-s');
    assert.equal(clicked.success, true);
    assert.equal(calls.at(-1).args[0], '#alias-target');
    const hovered = await __test.executeCommand('hover', { tabId: 989, ref: '#alias-target' }, 'arg-alias-s');
    assert.equal(hovered.success, true);
    assert.equal(hovered.selector, '#alias-target');
    const injectionCount = calls.length;
    await assert.rejects(
      __test.executeCommand('evaluate', { tabId: 989 }, 'arg-alias-s'),
      (error) => error.code === 'missing_required_parameter' && /Missing required parameter: code \(string\) for evaluate/.test(error.message),
    );
    await assert.rejects(
      __test.executeCommand('click', { tabId: 989 }, 'arg-alias-s'),
      (error) => error.code === 'missing_required_parameter' && /selector \(or ref \/ x,y\) for click/.test(error.message),
    );
    await assert.rejects(
      __test.executeCommand('hover', { tabId: 989 }, 'arg-alias-s'),
      (error) => error.code === 'missing_required_parameter' && /selector \(or ref \/ x,y\) for hover/.test(error.message),
    );
    await assert.rejects(
      __test.executeCommand('fill', { tabId: 989, selector: '#alias-target' }, 'arg-alias-s'),
      (error) => error.code === 'missing_required_parameter' && /value for fill/.test(error.message),
    );
    await assert.rejects(
      __test.executeCommand('fill', { tabId: 989, value: 'missing selector' }, 'arg-alias-s'),
      (error) => error.code === 'missing_required_parameter' && /selector \(or ref\) for fill/.test(error.message),
    );
    assert.equal(calls.length, injectionCount, 'missing parameters must be rejected before executeScript');
  } finally {
    executeScriptOverride = null;
    __test.sessions.delete('arg-alias-s');
    liveTabs.delete(989);
  }
});

test('executeScript arguments replace nested undefined optional values with null', async () => {
  registerTab(990);
  __test.sessions.set('sanitize-args-s', { currentTabId: 990, groupId: null, workId: 'w-sanitize', tabs: new Map([[990, { borrowed: false }]]) });
  let receivedArgs;
  executeScriptOverride = async ({ args }) => {
    receivedArgs = args;
    return [{ frameId: 0, result: { success: true } }];
  };
  try {
    await __test.executeCommand('scroll', { tabId: 990, until_selector: '#never', max_scrolls: 1 }, 'sanitize-args-s');
    assert.equal(receivedArgs[0].selector, null);
    assert.equal(receivedArgs[0].interval_ms, null);
    assert.equal(receivedArgs[0].to, null);
    assert.equal(receivedArgs[0].delta_y, null);
  } finally {
    executeScriptOverride = null;
    __test.sessions.delete('sanitize-args-s');
    liveTabs.delete(990);
  }
});

test('v1.4.4 fill_form executes multi-field fast path in one call', async () => {
  registerTab(990);
  const st = { currentTabId: 990, groupId: null, workId: 'w-ff', tabs: new Map([[990, { borrowed: false, mark: null, workId: 'w-ff' }]]) };
  __test.sessions.set('ff-s', st);
  let execCount = 0;
  executeScriptOverride = async ({ args }) => {
    execCount += 1;
    assert.equal(args[0].length, 2);
    return [{
      frameId: 0,
      result: {
        ok: true,
        results: [
          { index: 0, selector: '#name', ok: true },
          { index: 1, selector: '#country', ok: true },
        ],
      },
    }];
  };
  try {
    const res = await __test.executeCommand('fill_form', {
      tabId: 990,
      cursor: false,
      fields: [
        { selector: '#name', value: 'Alice' },
        { selector: '#country', value: 'JP' },
      ],
    }, 'ff-s');
    assert.equal(res.success, true);
    assert.equal(res.completed, 2);
    assert.equal(execCount, 1);
  } finally {
    executeScriptOverride = null;
    __test.sessions.delete('ff-s');
    liveTabs.delete(990);
  }
});

test('v1.4.4 wait polls dynamically mounted iframes and drag activates hidden tabs temporarily', async () => {
  registerTab(991);
  const t992 = registerTab(992);
  t992.active = true;
  const st = { currentTabId: 991, groupId: null, workId: 'w-dyn', tabs: new Map([[991, { borrowed: false, mark: null, workId: 'w-dyn' }]]) };
  __test.sessions.set('dyn-s', st);
  const origQuery = chromeMock.tabs.query;
  const origUpdate = chromeMock.tabs.update;
  const updates = [];
  chromeMock.tabs.query = async (q) => Array.from(liveTabs.values()).filter((t) => (q.windowId == null || t.windowId === q.windowId) && (!q.active || t.active));
  chromeMock.tabs.update = async (id, props) => {
    updates.push({ id, ...props });
    const t = liveTabs.get(id);
    if (props.active) {
      for (const other of liveTabs.values()) if (other.windowId === t.windowId) other.active = other.id === id;
    }
    return t;
  };

  let waitPolls = 0;
  executeScriptOverride = async ({ target, args }) => {
    if (target.allFrames) {
      waitPolls += 1;
      if (waitPolls === 1) return [{ frameId: 0, result: { matched: null } }];
      return [
        { frameId: 0, result: { matched: null } },
        { frameId: 5, result: { matched: 'text' } },
      ];
    }
    return [{ frameId: 0, result: { found: true, x: 20, y: 30, tag: 'div' } }];
  };
  try {
    const wRes = await __test.executeCommand('wait', { tabId: 991, text: 'Vault', timeout_ms: 1500 }, 'dyn-s');
    assert.equal(wRes.timedOut, false);
    assert.equal(wRes.frameId, 5);
    assert.ok(waitPolls >= 2);

    cdpLog = [];
    debuggerAttachLog = [];
    debuggerDetachLog = [];
    const dRes = await __test.executeCommand('drag', { tabId: 991, source: '#slider', delta_x: 50, steps: 2 }, 'dyn-s');
    assert.equal(dRes.success, true);
    assert.deepEqual(updates, [{ id: 991, active: true }, { id: 992, active: true }]);
    assert.deepEqual(debuggerDetachLog, [991]);
  } finally {
    chromeMock.tabs.query = origQuery;
    chromeMock.tabs.update = origUpdate;
    executeScriptOverride = null;
    __test.sessions.delete('dyn-s');
    liveTabs.delete(991);
    liveTabs.delete(992);
  }
});

test('v1.4.5 resolveKeySpec, send_keys insertText, and screenshot CDP fallback + detach', async () => {
  const macModA = __test.resolveKeySpec('Mod+A', 'Mozilla/5.0 (Macintosh; Intel Mac OS X)');
  assert.equal(macModA.os, 'mac');
  assert.equal(macModA.modifiers, 4);
  assert.equal(macModA.keyDown.code, 'KeyA');
  assert.equal(macModA.keyDown.text, undefined);

  const winModA = __test.resolveKeySpec('Mod+A', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
  assert.equal(winModA.os, 'win');
  assert.equal(winModA.modifiers, 2);

  const question = __test.resolveKeySpec('?', 'Windows');
  assert.equal(question.modifiers, 8);
  assert.equal(question.keyDown.text, '?');
  assert.equal(question.keyDown.unmodifiedText, '/');

  const tab = registerTab(930);
  tab.active = true;
  cdpLog = [];
  debuggerDetachLog = [];
  await __test.executeCommand('send_keys', { keys: 'Enter', tabId: 930 }, 'keys-s');
  assert.equal(cdpLog.some((c) => c.method === 'Input.dispatchKeyEvent' && c.params.text === '\r'), true);
  assert.deepEqual(debuggerDetachLog, [930]);

  cdpLog = [];
  debuggerDetachLog = [];
  const insRes = await __test.executeCommand('send_keys', { text: '你好 Tabbeam', tabId: 930 }, 'keys-s');
  assert.equal(insRes.mode, 'insertText');
  assert.equal(cdpLog.some((c) => c.method === 'Input.insertText' && c.params.text === '你好 Tabbeam'), true);
  assert.deepEqual(debuggerDetachLog, [930]);

  const prevCapture = captureVisibleTabImpl;
  try {
    cdpLog = [];
    debuggerDetachLog = [];
    captureVisibleTabImpl = async () => { throw new Error('Window is minimized'); };
    const fallback = await __test.executeCommand('screenshot', { tabId: 930 }, 'shot-s');
    assert.equal(Buffer.from(fallback.base64, 'base64').toString('utf8'), 'cdp-fallback-png');
    assert.deepEqual(debuggerDetachLog, [930], 'screenshot CDP fallback must detach debugger');

    cdpLog = [];
    debuggerDetachLog = [];
    const full = await __test.executeCommand('screenshot', { tabId: 930, full_page: true }, 'shot-s');
    assert.equal(full.full_page, true);
    assert.equal(Buffer.from(full.base64, 'base64').toString('utf8'), 'cdp-fullpage-png');
    assert.deepEqual(debuggerDetachLog, [930], 'full_page screenshot must detach debugger');
  } finally {
    captureVisibleTabImpl = prevCapture;
    __test.sessions.delete('keys-s');
    __test.sessions.delete('shot-s');
    liveTabs.delete(930);
  }
});

test('v1.4.5 viewport_only snapshot filters offscreen elements and POST /reload waits for reconnect', async () => {
  const saved = { document: globalThis.document, window: globalThis.window, location: globalThis.location };
  const inView = {
    nodeType: 1, tagName: 'BUTTON', isConnected: true, isContentEditable: false,
    textContent: 'Visible CTA',
    getClientRects: () => [1],
    getBoundingClientRect: () => ({ left: 10, top: 20, right: 100, bottom: 60 }),
    getAttribute: () => null, hasAttribute: () => false,
  };
  const offScreen = {
    nodeType: 1, tagName: 'BUTTON', isConnected: true, isContentEditable: false,
    textContent: 'Far Below',
    getClientRects: () => [1],
    getBoundingClientRect: () => ({ left: 10, top: 2200, right: 100, bottom: 2240 }),
    getAttribute: () => null, hasAttribute: () => false,
  };
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 800,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
  };
  globalThis.document = { title: 'Viewport', body: { querySelectorAll: () => [inView, offScreen] }, querySelectorAll: () => [] };
  globalThis.location = { href: 'https://viewport.test' };
  try {
    const vp = __test.pageSnapshot(null, false, null, { viewportOnly: true });
    assert.deepEqual(vp.tree.map((n) => n.label), ['Visible CTA']);
  } finally {
    Object.assign(globalThis, saved);
  }

  // Test POST /reload handshake via WebSocket
  const { createBridgeServer } = await import('../daemon/server.mjs');
  const { WebSocket } = await import('ws');
  const port = await reservePort();
  const token = 'a'.repeat(64);
  const server = createBridgeServer({ port, pairingToken: token, apiToken: '' });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  let ws1;
  let ws2;
  try {
    ws1 = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise((r) => ws1.once('open', r));
    ws1.send(JSON.stringify({ type: 'hello', token, version: '1.4.4' }));
    await new Promise((r) => ws1.once('message', r));

    ws1.on('message', (raw) => {
      const m = JSON.parse(raw.toString('utf8'));
      if (m.type === 'command' && m.action === 'reload_extension') {
        ws1.send(JSON.stringify({ type: 'response', requestId: m.requestId || m.id, reply: { ok: true, data: { reloading: true } } }));
        setTimeout(() => {
          ws1.close();
          ws2 = new WebSocket(`ws://127.0.0.1:${port}/ws`);
          ws2.once('open', () => {
            ws2.send(JSON.stringify({ type: 'hello', token, version: '1.4.5' }));
          });
        }, 30);
      }
    });

    const resp = await fetch(`http://127.0.0.1:${port}/reload`, { method: 'POST' });
    const body = await resp.json();
    assert.equal(resp.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.reloaded, true);
    assert.equal(body.previous_version, '1.4.4');
    assert.equal(body.extension_version, '1.4.5');
  } finally {
    try { ws1?.close(); } catch {}
    try { ws2?.close(); } catch {}
    server.closeBridge();
  }
});

test('AI cursor is default-ON (sound default-OFF), respects cursor:false, and isolates multi-session cursors', () => {
  assert.deepEqual(__test.resolveCursorConfig({}, 'agent-a'), { id: 'agent-a', label: 'agent-a', color: null, sound: false });
  assert.equal(__test.resolveCursorConfig({ cursor: false }, 'agent-a'), null);
  const cfgA = __test.resolveCursorConfig({ cursor: true }, 'agent-a');
  const cfgB = __test.resolveCursorConfig({ cursor: { label: 'Reviewer', color: '#059669' } }, 'agent-b');
  assert.deepEqual(cfgA, { id: 'agent-a', label: 'agent-a', color: null, sound: false });
  assert.deepEqual(cfgB, { id: 'agent-b', label: 'Reviewer', color: '#059669', sound: false });

  const saved = { document: globalThis.document, window: globalThis.window };
  const appended = [];
  const makeNode = (tag) => {
    const attrs = new Map();
    const node = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      isConnected: true,
      style: {},
      children: [],
      textContent: '',
      setAttribute(k, v) { attrs.set(String(k), String(v)); },
      getAttribute(k) { return attrs.get(String(k)) ?? null; },
      hasAttribute(k) { return attrs.has(String(k)); },
      closest(sel) {
        if (sel === '[data-tabbeam-ui]' && (attrs.has('data-tabbeam-ui') || node.parentNode?.hasAttribute?.('data-tabbeam-ui'))) {
          return node;
        }
        return null;
      },
      appendChild(ch) { ch.parentNode = node; node.children.push(ch); return ch; },
      remove() {
        node.isConnected = false;
        const idx = appended.indexOf(node);
        if (idx >= 0) appended.splice(idx, 1);
      },
      animate() { return { onfinish: null }; },
    };
    return node;
  };
  const docEl = {
    appendChild(ch) { ch.parentNode = docEl; appended.push(ch); return ch; },
  };
  globalThis.window = { innerWidth: 1280, innerHeight: 800, getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) };
  globalThis.document = {
    hidden: false,
    documentElement: docEl,
    body: { querySelectorAll: () => [] },
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
  };

  try {
    const rA = __test.pageRenderAiCursor({ id: 'agent-a', label: 'agent-a', actionLabel: 'Clicking...', x: 120, y: 200 });
    const rB = __test.pageRenderAiCursor({ id: 'agent-b', label: 'Reviewer', color: '#059669', actionLabel: 'Filling...', x: 540, y: 320 });
    assert.equal(rA.rendered, true);
    assert.equal(rB.rendered, true);
    assert.equal(rB.count, 2);
    assert.equal(appended.length, 2);
    assert.equal(appended.every((n) => n.getAttribute('data-tabbeam-ui') === '1' && n.style.pointerEvents === 'none'), true);
    assert.equal(appended.some((n) => n.tagName === 'STYLE'), false);

    // Hidden tab skips rendering
    globalThis.document.hidden = true;
    assert.deepEqual(__test.pageRenderAiCursor({ id: 'agent-c', x: 10, y: 10 }), { skipped: 'hidden' });
    globalThis.document.hidden = false;

    // Clean up timers so node --test exits immediately
    for (const entry of globalThis.window.__tabbeamCursors.values()) {
      if (entry.timer) clearTimeout(entry.timer);
    }
  } finally {
    Object.assign(globalThis, saved);
  }
});

test('v1.4.6 list_browser_tabs filters/paginates, snapshot collapse_repeats folds runs, and read_page structured extracts DOM', async () => {
  const savedTabs = globalThis.chrome.tabs.query;
  globalThis.chrome.tabs.query = async (opts) => {
    const all = Array.from({ length: 30 }, (_, i) => ({
      id: 100 + i,
      windowId: i % 2 === 0 ? 1 : 2,
      url: i === 28 ? 'https://example.test/level/L7_new_tab_detail?run=1' : `https://example.test/tab-${i}`,
      title: i === 28 ? 'L7: Verification Tab' : `Tab ${i}`,
      active: i === 5,
    }));
    return opts?.lastFocusedWindow ? all.filter((t) => t.windowId === 1) : all;
  };
  try {
    const defRes = await __test.handleCommand('list_browser_tabs', {}, 's1');
    assert.equal(defRes.totalCount, 30);
    assert.equal(defRes.returnedCount, 20);
    assert.equal(defRes.truncated, true);
    assert.equal(defRes.tabs[0].active, true);
    assert.equal(defRes.tabs[1].tabId, 129); // newest first after active

    const qRes = await __test.handleCommand('list_browser_tabs', { query: 'L7_new_tab_detail', limit: 5 }, 's1');
    assert.equal(qRes.totalCount, 1);
    assert.equal(qRes.returnedCount, 1);
    assert.equal(qRes.tabs[0].tabId, 128);
  } finally {
    globalThis.chrome.tabs.query = savedTabs;
  }

  const savedDom = { document: globalThis.document, window: globalThis.window, location: globalThis.location };
  const repeatEls = Array.from({ length: 20 }, (_, i) => ({
    nodeType: 1, tagName: 'BUTTON', isConnected: true, isContentEditable: false,
    textContent: `Item #${i + 1}`,
    getClientRects: () => [1], getAttribute: () => null, hasAttribute: () => false,
  }));
  globalThis.window = { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) };
  globalThis.document = {
    title: 'Structured Test',
    body: { querySelectorAll: () => repeatEls },
    querySelectorAll: (sel) => {
      if (sel === 'h1,h2,h3') return [{ tagName: 'H1', innerText: 'Demo Title', closest: () => null }];
      if (sel === 'form') return [{ id: 'f1', getAttribute: () => '/submit', closest: () => null, querySelectorAll: () => [{ tagName: 'INPUT', type: 'text', id: 'name', name: 'name', getAttribute: () => 'Name', closest: () => null }] }];
      if (sel === 'table' || sel === 'ul,ol') return [];
      if (sel === 'a[href]') return [{ innerText: 'Docs', getAttribute: () => '/docs', closest: () => null }];
      return [];
    },
  };
  globalThis.location = { href: 'https://example.test/structured' };
  try {
    const collapsed = __test.pageSnapshot(null, true, null, { collapseRepeats: true });
    assert.match(collapsed.tree_text, /\(\+15 similar items; use find or selector\)/);
    const structured = __test.pageRead(20000, 0, null, 'structured');
    assert.equal(structured.mode, 'structured');
    assert.equal(structured.headings[0].text, 'Demo Title');
    assert.equal(structured.forms[0].fields[0].id, 'name');
    assert.equal(structured.links[0].href, '/docs');
  } finally {
    Object.assign(globalThis, savedDom);
  }
});

test('screenshot temporarily hides [data-tabbeam-ui] unless include_cursor is true', async () => {
  const saved = {
    get: globalThis.chrome.tabs.get,
    capture: globalThis.chrome.tabs.captureVisibleTab,
    exec: globalThis.chrome.scripting.executeScript,
    doc: globalThis.document,
  };
  const uiEl = { style: { visibility: 'visible' }, dataset: {} };
  const visDuringCapture = [];
  globalThis.document = {
    querySelectorAll: (sel) => (sel === '[data-tabbeam-ui]' ? [uiEl] : []),
  };
  globalThis.chrome.tabs.get = async (id) => ({ id, windowId: 1, active: true, title: 'Shot Test' });
  globalThis.chrome.scripting.executeScript = async ({ func }) => [{ result: func() }];
  globalThis.chrome.tabs.captureVisibleTab = async () => {
    visDuringCapture.push(uiEl.style.visibility);
    return 'data:image/png;base64,iVBORw0KGgo=';
  };
  __test.sessions.set('shot-s', { currentTabId: 77, tabs: new Map([[77, { borrowed: false }]]) });
  try {
    await __test.handleCommand('screenshot', { tabId: 77 }, 'shot-s');
    assert.equal(visDuringCapture[0], 'hidden');
    assert.equal(uiEl.style.visibility, 'visible');

    await __test.handleCommand('screenshot', { tabId: 77, include_cursor: true }, 'shot-s');
    assert.equal(visDuringCapture[1], 'visible');
  } finally {
    __test.sessions.delete('shot-s');
    globalThis.chrome.tabs.get = saved.get;
    globalThis.chrome.tabs.captureVisibleTab = saved.capture;
    globalThis.chrome.scripting.executeScript = saved.exec;
    globalThis.document = saved.doc;
  }
});

test('scroll with until_selector returns early on 2nd scroll with matched: true, scrolls: 2', async () => {
  const saved = { document: globalThis.document, window: globalThis.window };
  let scrollCount = 0;
  let hasLazy42 = false;
  const lazyEl = { id: 'lazy-item-42', isConnected: true };
  const docEl = { scrollHeight: 2400, clientHeight: 800, scrollTop: 0, offsetHeight: 2400 };
  globalThis.window = {
    innerHeight: 800,
    scrollY: 0,
    scrollTo(opts) {
      scrollCount += 1;
      this.scrollY = opts.top;
      docEl.scrollTop = opts.top;
      if (scrollCount === 2) hasLazy42 = true;
    },
    dispatchEvent() {},
    getComputedStyle: () => ({ overflowY: 'visible' }),
  };
  globalThis.document = {
    hidden: true,
    scrollingElement: docEl,
    documentElement: docEl,
    body: { innerText: 'Lazy feed' },
    querySelector: (sel) => (sel === '#lazy-item-42' && hasLazy42 ? lazyEl : null),
    querySelectorAll: () => [],
  };
  try {
    const res = await __test.pageScrollUntil({
      to: 'bottom',
      until_selector: '#lazy-item-42',
      max_scrolls: 12,
      interval_ms: 50,
    });
    assert.equal(res.success, true);
    assert.equal(res.matched, true);
    assert.equal(res.scrolls, 2);
    assert.equal(scrollCount, 2);

    globalThis.window.scrollY = 0;
    docEl.scrollTop = 0;
    const miss = await __test.pageScrollUntil({
      delta_y: 400,
      until_text: 'NEVER_APPEARS',
      max_scrolls: 2,
      interval_ms: 50,
    });
    assert.equal(miss.ok, false);
    assert.equal(miss.matched, false);
    assert.equal(miss.stalled, false);
    assert.equal(miss.scrolls, 2);
    assert.equal(miss.error, 'scroll_until_not_found');
  } finally {
    Object.assign(globalThis, saved);
  }

  registerTab(993);
  const st = { currentTabId: 993, groupId: null, workId: 'w-scroll', tabs: new Map([[993, { borrowed: false, mark: null, workId: 'w-scroll' }]]) };
  __test.sessions.set('scroll-until-s', st);
  executeScriptOverride = async ({ args }) => [{ frameId: 0, result: { success: true, matched: true, scrolls: 2, scrollY: 1600, maxScrollY: 1600, scrollPercent: 100, argsSeen: args[0] } }];
  try {
    const cmdRes = await __test.executeCommand('scroll', { tabId: 993, to: 'bottom', until_selector: '#lazy-item-42', max_scrolls: 12, interval_ms: 100 }, 'scroll-until-s');
    assert.equal(cmdRes.matched, true);
    assert.equal(cmdRes.scrolls, 2);
    assert.equal(cmdRes.argsSeen.until_selector, '#lazy-item-42');
    assert.equal(cmdRes.argsSeen.max_scrolls, 12);
  } finally {
    executeScriptOverride = null;
    __test.sessions.delete('scroll-until-s');
    liveTabs.delete(993);
  }
});

test('click attaches opened_tabs when new tabs open and omits it otherwise', async () => {
  const savedQuery = globalThis.chrome.tabs.query;
  registerTab(994);
  const st = { currentTabId: 994, groupId: null, workId: 'w-click-tabs', tabs: new Map([[994, { borrowed: false, mark: null, workId: 'w-click-tabs' }]]) };
  __test.sessions.set('click-tabs-s', st);

  let popupOpen = false;
  let queryCountAfterClick = 0;
  globalThis.chrome.tabs.query = async () => {
    const tabs = [liveTabs.get(994)].filter(Boolean);
    if (popupOpen) {
      queryCountAfterClick += 1;
      if (queryCountAfterClick >= 2) {
        tabs.push({ id: 995, windowId: 1, url: 'http://127.0.0.1:4000/level/L7_new_tab_detail?run=r1', title: 'L7: Verification Tab' });
      }
    }
    return tabs;
  };
  executeScriptOverride = async () => {
    popupOpen = true;
    return [{ frameId: 0, result: { success: true, tag: 'a', text: 'Open Verification Tab', maybeOpensTab: true } }];
  };
  try {
    const withNewTab = await __test.executeCommand('click', { tabId: 994, selector: '#open-detail' }, 'click-tabs-s');
    assert.equal(withNewTab.success, true);
    assert.deepEqual(withNewTab.opened_tabs, [
      { tabId: 995, windowId: 1, url: 'http://127.0.0.1:4000/level/L7_new_tab_detail?run=r1', title: 'L7: Verification Tab' },
    ]);

    popupOpen = false;
    queryCountAfterClick = 0;
    executeScriptOverride = async () => [{ frameId: 0, result: { success: true, tag: 'button', text: 'Save' } }];
    const withoutNewTab = await __test.executeCommand('click', { tabId: 994, selector: '#save-btn' }, 'click-tabs-s');
    assert.equal(withoutNewTab.success, true);
    assert.equal('opened_tabs' in withoutNewTab, false);
  } finally {
    executeScriptOverride = null;
    globalThis.chrome.tabs.query = savedQuery;
    __test.sessions.delete('click-tabs-s');
    liveTabs.delete(994);
  }
});

test('hover enables focus emulation, dispatches mouseMoved without tab switching, and detaches debugger', async () => {
  const savedUpdate = globalThis.chrome.tabs.update;
  const tab = registerTab(996);
  tab.active = false;
  const st = { currentTabId: 996, groupId: null, workId: 'w-hover', tabs: new Map([[996, { borrowed: false, mark: null, workId: 'w-hover' }]]) };
  __test.sessions.set('hover-s', st);
  const updateCalls = [];
  globalThis.chrome.tabs.update = async (id, props) => {
    updateCalls.push({ id, props });
    return savedUpdate(id, props);
  };
  debuggerAttachLog = [];
  debuggerDetachLog = [];
  cdpLog = [];
  executeScriptOverride = async () => [{ frameId: 0, result: { found: true, x: 120, y: 80, tag: 'div' } }];
  try {
    const res = await __test.executeCommand('hover', { tabId: 996, selector: '#replicate-card' }, 'hover-s');
    assert.equal(res.success, true);
    assert.equal(res.x, 120);
    assert.equal(res.y, 80);
    assert.deepEqual(updateCalls, []);
    const focusIdx = cdpLog.findIndex((c) => c.method === 'Emulation.setFocusEmulationEnabled' && c.params?.enabled === true);
    const moveIdx = cdpLog.findIndex((c) => c.method === 'Input.dispatchMouseEvent' && c.params?.type === 'mouseMoved');
    assert.ok(focusIdx >= 0, 'hover must enable focus emulation before dispatching mouseMoved');
    assert.ok(moveIdx > focusIdx, 'mouseMoved must run after focus emulation');
    assert.deepEqual(debuggerDetachLog, [996]);
    assert.equal(__test.attachedDebuggers.has(996), false);
  } finally {
    executeScriptOverride = null;
    globalThis.chrome.tabs.update = savedUpdate;
    __test.sessions.delete('hover-s');
    liveTabs.delete(996);
  }
});

test('role= and loc=role: locators pierce Shadow DOM in findDeep, pageResolveClick, and pageResolveFill', () => {
  const saved = { document: globalThis.document, window: globalThis.window };
  let saveClicked = 0;
  let cancelClicked = 0;
  const emailLabel = { nodeType: 1, tagName: 'LABEL', innerText: 'Work   Email', textContent: 'Work   Email', getAttribute: () => null, closest: () => null };
  const shadowSaveBtn = {
    nodeType: 1, tagName: 'BUTTON', isConnected: true, isContentEditable: false,
    innerText: '  Save  ', textContent: '  Save  ',
    getClientRects: () => [1],
    getBoundingClientRect: () => ({ left: 10, top: 10, width: 80, height: 30 }),
    getAttribute: () => null,
    hasAttribute: () => false,
    closest: () => null,
    scrollIntoView() {},
    click() { saveClicked += 1; },
  };
  const shadowEmailInput = {
    nodeType: 1, tagName: 'INPUT', type: 'email', id: 'user-email', isConnected: true, isContentEditable: false,
    value: '',
    labels: [emailLabel],
    getClientRects: () => [1],
    getAttribute: (k) => (k === 'type' ? 'email' : null),
    hasAttribute: () => false,
    closest: () => null,
    focus() {},
    dispatchEvent() {},
  };
  const lightCancelBtn = {
    nodeType: 1, tagName: 'INPUT', type: 'button', value: 'Cancel', isConnected: true, isContentEditable: false,
    getClientRects: () => [1],
    getAttribute: (k) => (k === 'type' ? 'button' : k === 'value' ? 'Cancel' : null),
    hasAttribute: () => false,
    closest: () => null,
    scrollIntoView() {},
    click() { cancelClicked += 1; },
  };
  const shadowRoot = {
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === '*' ? [shadowEmailInput, shadowSaveBtn] : []),
  };
  const host = {
    nodeType: 1, tagName: 'DIV', isConnected: true, shadowRoot,
    getAttribute: () => null, hasAttribute: () => false, closest: () => null,
  };
  class FakeInputProto {}
  Object.defineProperty(FakeInputProto.prototype, 'value', {
    set(v) {
      this._v = String(v);
      Object.defineProperty(this, 'value', { configurable: true, enumerable: true, writable: true, value: this._v });
    },
    get() { return this._v ?? ''; },
  });
  class FakeEvent { constructor(t) { this.type = t; } }
  const winMock = {
    HTMLInputElement: FakeInputProto,
    HTMLTextAreaElement: class {},
    HTMLSelectElement: class {},
    Event: FakeEvent,
    InputEvent: FakeEvent,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
  };
  shadowEmailInput.ownerDocument = { defaultView: winMock };
  globalThis.window = winMock;
  globalThis.document = {
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === '*' ? [lightCancelBtn, host] : []),
    elementFromPoint: () => shadowSaveBtn,
  };
  try {
    assert.equal(__test.findDeep(globalThis.document, 'role=button[name="Save"]'), shadowSaveBtn);
    assert.equal(__test.findDeep(globalThis.document, 'loc=role:button[name="save"]'), shadowSaveBtn);
    assert.equal(__test.findDeep(globalThis.document, 'role=textbox[name*="Email"]'), shadowEmailInput);
    assert.equal(__test.findDeep(globalThis.document, 'role=button[name="Cancel"]'), lightCancelBtn);

    const fillRes = __test.pageResolveFill('role=textbox[name*="Email"]', 'ada@example.test');
    assert.equal(fillRes.success, true);
    assert.equal(fillRes.verified, true);
    assert.equal(shadowEmailInput._v, 'ada@example.test');

    const clickRes = __test.pageResolveClick('role=button[name="Save"]');
    assert.equal(clickRes.success, true);
    assert.equal(saveClicked, 1);

    globalThis.document.elementFromPoint = () => lightCancelBtn;
    const cancelRes = __test.pageResolveClick('loc=role:button[name="Cancel"]');
    assert.equal(cancelRes.success, true);
    assert.equal(cancelClicked, 1);
  } finally {
    Object.assign(globalThis, saved);
  }
});

test('fetch_with_cookies forwards args, parses JSON, handles non-2xx, truncates text, and rejects on timeout', async () => {
  const savedWindow = globalThis.window;
  const savedFetch = globalThis.fetch;
  registerTab(997);
  const st = { currentTabId: 997, groupId: null, workId: 'w-fetch', tabs: new Map([[997, { borrowed: false, mark: null, workId: 'w-fetch' }]]) };
  __test.sessions.set('fetch-s', st);
  const calls = [];
  globalThis.window = {
    fetch: async (url, init) => {
      calls.push({ url, init });
      if (url === '/api/items') {
        return {
          ok: true,
          status: 201,
          statusText: 'Created',
          url: 'https://app.test/api/items',
          headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null) },
          text: async () => JSON.stringify({ id: 7, name: 'Widget' }),
        };
      }
      if (url === '/api/missing') {
        return {
          ok: false,
          status: 404,
          statusText: 'Not Found',
          url: 'https://app.test/api/missing',
          headers: { get: () => 'application/json' },
          text: async () => JSON.stringify({ error: 'nope' }),
        };
      }
      if (url === '/api/long-text') {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          url: 'https://app.test/api/long-text',
          headers: { get: () => 'text/plain' },
          text: async () => 'x'.repeat(250),
        };
      }
      return new Promise((_, reject) => {
        init.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    },
  };
  try {
    const postRes = await __test.executeCommand('fetch_with_cookies', {
      tabId: 997,
      url: '/api/items',
      method: 'post',
      headers: { 'X-Trace': 't1' },
      body: { title: 'Widget' },
    }, 'fetch-s');
    assert.equal(postRes.ok, true);
    assert.equal(postRes.status, 201);
    assert.deepEqual(postRes.json, { id: 7, name: 'Widget' });
    assert.equal(postRes.truncated, false);
    assert.equal(calls[0].url, '/api/items');
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.headers['X-Trace'], 't1');
    assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
    assert.equal(calls[0].init.body, '{"title":"Widget"}');

    const errRes = await __test.executeCommand('fetch_with_cookies', { tabId: 997, url: '/api/missing' }, 'fetch-s');
    assert.equal(errRes.ok, false);
    assert.equal(errRes.status, 404);
    assert.deepEqual(errRes.json, { error: 'nope' });

    const txtRes = await __test.executeCommand('fetch_with_cookies', { tabId: 997, url: '/api/long-text', max_chars: 120 }, 'fetch-s');
    assert.equal(txtRes.ok, true);
    assert.equal(txtRes.truncated, true);
    assert.equal(txtRes.text.length, 120);

    await assert.rejects(
      __test.executeCommand('fetch_with_cookies', { tabId: 997, url: '/api/slow', timeout_ms: 200 }, 'fetch-s'),
      /timed out after 200ms/,
    );
  } finally {
    globalThis.window = savedWindow;
    globalThis.fetch = savedFetch;
    __test.sessions.delete('fetch-s');
    liveTabs.delete(997);
  }
});

test('contenteditable fill verifies readback (CDP + DOM), rejects mismatch with fill_verify_failed, and blocks readOnly inputs', async () => {
  const saved = { document: globalThis.document, window: globalThis.window };
  class FakeInputProto {}
  Object.defineProperty(FakeInputProto.prototype, 'value', { set(v) { this._v = v; }, get() { return this._v; } });
  class FakeEvent { constructor(t) { this.type = t; } }
  const winMock = {
    HTMLInputElement: FakeInputProto,
    HTMLTextAreaElement: class {},
    HTMLSelectElement: class {},
    Event: FakeEvent,
    InputEvent: FakeEvent,
    getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
  };

  let focusedReadOnly = false;
  const readOnlyInput = {
    nodeType: 1, tagName: 'INPUT', type: 'text', isConnected: true, readOnly: true, value: 'keep-me',
    getAttribute: () => null, hasAttribute: (k) => k === 'readonly',
    focus() { focusedReadOnly = true; },
    dispatchEvent() {},
  };
  let goodText = '';
  const goodEditor = {
    nodeType: 1, tagName: 'DIV', isConnected: true, isContentEditable: true,
    get innerText() { return goodText; },
    set innerText(v) { goodText = String(v); },
    getAttribute: () => null, hasAttribute: () => false,
    ownerDocument: { defaultView: winMock, createRange: () => ({ selectNodeContents() {}, collapse() {} }) },
    focus() {},
    dispatchEvent() {},
  };
  const rejectingEditor = {
    nodeType: 1, tagName: 'DIV', isConnected: true, isContentEditable: true,
    get innerText() { return 'stale'; },
    set innerText(_v) { /* simulate framework rejecting DOM write */ },
    getAttribute: () => null, hasAttribute: () => false,
    ownerDocument: { defaultView: winMock },
    focus() {},
    dispatchEvent() {},
  };

  globalThis.window = winMock;
  globalThis.document = {
    querySelector: (sel) => (
      sel === '#ro-input' ? readOnlyInput
        : sel === '#good-editor' ? goodEditor
          : sel === '#bad-editor' ? rejectingEditor
            : null
    ),
    querySelectorAll: () => [],
  };
  try {
    const roRes = __test.pageResolveFill('#ro-input', 'overwrite');
    assert.equal(roRes.success, false);
    assert.equal(roRes.blocked, 'readonly');
    assert.equal(readOnlyInput.value, 'keep-me');
    assert.equal(focusedReadOnly, false);

    const okDom = __test.pageResolveFill('#good-editor', '  Hello   World  ');
    assert.equal(okDom.success, true);
    assert.equal(okDom.mode, 'contenteditable');

    const failDom = __test.pageResolveFill('#bad-editor', 'Expected Text');
    assert.equal(failDom.success, false);
    assert.equal(failDom.ok, false);
    assert.equal(failDom.error, 'fill_verify_failed');
  } finally {
    Object.assign(globalThis, saved);
  }

  registerTab(998);
  const st = { currentTabId: 998, groupId: null, workId: 'w-ce', tabs: new Map([[998, { borrowed: false, mark: null, workId: 'w-ce' }]]) };
  __test.sessions.set('ce-s', st);
  debuggerAttachLog = [];
  debuggerDetachLog = [];
  cdpLog = [];
  let editorValue = '';
  executeScriptOverride = async ({ func, args }) => {
    if (func === __test.pageResolveFill) {
      return [{ frameId: 0, result: { success: true, tag: 'div', mode: 'contenteditable', needsCdpInsert: true } }];
    }
    if (func === __test.pagePrepareTypeFocus) {
      editorValue = '';
      return [{ frameId: 0, result: { success: true, tag: 'div' } }];
    }
    if (func === __test.pageVerifyContentEditable) {
      const ok = editorValue === args[1];
      return [{ frameId: 0, result: ok ? { ok: true, success: true, tag: 'div', mode: 'contenteditable' } : { ok: false, success: false, error: 'fill_verify_failed' } }];
    }
    return [{ frameId: 0, result: { success: true } }];
  };
  const prevSend = globalThis.chrome.debugger.sendCommand;
  globalThis.chrome.debugger.sendCommand = async (target, method, params) => {
    if (method === 'Input.insertText') editorValue = params.text;
    return prevSend(target, method, params);
  };
  try {
    const cdpOk = await __test.executeCommand('fill', { tabId: 998, selector: '#rich-editor', value: 'Ship v1.5' }, 'ce-s');
    assert.equal(cdpOk.success, true);
    assert.equal(cdpOk.via, 'cdp');
    assert.ok(cdpLog.some((c) => c.method === 'Input.insertText' && c.params.text === 'Ship v1.5'));
    assert.deepEqual(debuggerDetachLog, [998]);
  } finally {
    globalThis.chrome.debugger.sendCommand = prevSend;
    executeScriptOverride = null;
    __test.sessions.delete('ce-s');
    liveTabs.delete(998);
  }
});

test('plain input fill reports DOM verification and rejects a framework that ignores the write', () => {
  const saved = { window: globalThis.window, document: globalThis.document };
  const makeInput = (accepts) => ({
    nodeType: 1, tagName: 'INPUT', type: 'text', isConnected: true, value: '',
    disabled: false, readOnly: false, ownerDocument: { defaultView: { HTMLInputElement: class {}, Event: class { constructor(type) { this.type = type; } } } },
    focus() {}, dispatchEvent() {}, getAttribute() { return null; }, hasAttribute() { return false; },
    get maxLength() { return -1; },
    setValue(next) { if (accepts) this.value = next; },
  });
  const good = makeInput(true);
  const bad = makeInput(false);
  const setter = Object.getOwnPropertyDescriptor(good.ownerDocument.defaultView.HTMLInputElement.prototype, 'value');
  Object.defineProperty(good.ownerDocument.defaultView.HTMLInputElement.prototype, 'value', { set() { this.setValue?.(arguments[0]); }, configurable: true });
  Object.defineProperty(bad.ownerDocument.defaultView.HTMLInputElement.prototype, 'value', { set() { this.setValue?.(arguments[0]); }, configurable: true });
  globalThis.window = good.ownerDocument.defaultView;
  globalThis.document = { querySelector: (sel) => sel === '#good' ? good : bad, querySelectorAll: () => [] };
  try {
    const ok = __test.pageResolveFill('#good', 'ready');
    assert.equal(ok.success, true);
    assert.equal(ok.verified, true);
    assert.equal(ok.verification, 'dom');
    const fail = __test.pageResolveFill('#bad', 'ready');
    assert.equal(fail.success, false);
    assert.equal(fail.error, 'fill_verify_failed');
    assert.equal(fail.verified, false);
  } finally {
    if (setter) Object.defineProperty(good.ownerDocument.defaultView.HTMLInputElement.prototype, 'value', setter);
    Object.assign(globalThis, saved);
  }
});

test('scroll(until) supports container selector and stops early with stalled: true after 2 unchanged scrolls', async () => {
  const saved = { document: globalThis.document, window: globalThis.window };
  let windowScrollCalls = 0;
  let containerScrollCalls = 0;
  const container = {
    id: 'feed-pane',
    isConnected: true,
    scrollTop: 0,
    scrollHeight: 1500,
    clientHeight: 500,
    offsetHeight: 500,
    scrollTo(opts) {
      containerScrollCalls += 1;
      this.scrollTop = Math.min(this.scrollHeight - this.clientHeight, opts.top);
    },
    dispatchEvent() {},
  };
  const docEl = { scrollHeight: 800, clientHeight: 800, scrollTop: 0, offsetHeight: 800 };
  globalThis.window = {
    innerHeight: 800,
    scrollY: 0,
    scrollTo() { windowScrollCalls += 1; },
    dispatchEvent() {},
    getComputedStyle: () => ({ overflowY: 'auto' }),
  };
  globalThis.document = {
    scrollingElement: docEl,
    documentElement: docEl,
    body: { innerText: 'Empty feed' },
    querySelector: (sel) => (sel === '#feed-pane' ? container : null),
    querySelectorAll: () => [],
  };
  try {
    // Scroll #1 moves 0 -> 1000; #2 stays 1000 (unchanged #1); #3 stays 1000 (unchanged #2 -> stalled early stop!)
    const res = await __test.pageScrollUntil({
      selector: '#feed-pane',
      to: 'bottom',
      until_selector: '#never-loaded',
      max_scrolls: 12,
      interval_ms: 50,
    });
    assert.equal(windowScrollCalls, 0);
    assert.equal(containerScrollCalls, 3);
    assert.equal(res.ok, false);
    assert.equal(res.matched, false);
    assert.equal(res.stalled, true);
    assert.equal(res.scrolls, 3);
    assert.equal(res.error, 'scroll_until_not_found');
  } finally {
    Object.assign(globalThis, saved);
  }
});

test('click captures cross-window openerTabId popup via chrome.tabs.onCreated and cleans up listener', async () => {
  const savedQuery = globalThis.chrome.tabs.query;
  const savedGet = globalThis.chrome.tabs.get;
  const savedOnCreated = globalThis.chrome.tabs.onCreated;
  registerTab(999);
  const st = { currentTabId: 999, groupId: null, workId: 'w-oauth', tabs: new Map([[999, { borrowed: false, mark: null, workId: 'w-oauth' }]]) };
  __test.sessions.set('oauth-s', st);

  const onCreatedListeners = new Set();
  globalThis.chrome.tabs.onCreated = {
    addListener: (fn) => onCreatedListeners.add(fn),
    removeListener: (fn) => onCreatedListeners.delete(fn),
  };
  // tabs.query returns only windowId=1 tabs to prove cross-window (windowId=2) popup is captured via onCreated
  globalThis.chrome.tabs.query = async () => [liveTabs.get(999)].filter(Boolean);
  globalThis.chrome.tabs.get = async (id) => {
    if (id === 1000) return { id: 1000, windowId: 2, openerTabId: 999, url: 'https://accounts.example/oauth', title: 'OAuth Login' };
    return savedGet(id);
  };
  executeScriptOverride = async () => {
    for (const fn of onCreatedListeners) {
      fn({ id: 1000, windowId: 2, openerTabId: 999, pendingUrl: 'https://accounts.example/oauth', title: '' });
    }
    return [{ frameId: 0, result: { success: true, tag: 'button', text: 'Sign in with OAuth' } }];
  };
  try {
    const res = await __test.executeCommand('click', { tabId: 999, selector: '#oauth-btn' }, 'oauth-s');
    assert.equal(res.success, true);
    assert.deepEqual(res.opened_tabs, [
      { tabId: 1000, windowId: 2, url: 'https://accounts.example/oauth', title: 'OAuth Login' },
    ]);
    assert.equal(onCreatedListeners.size, 0, 'temporary onCreated listener must be removed in finally');
  } finally {
    executeScriptOverride = null;
    globalThis.chrome.tabs.query = savedQuery;
    globalThis.chrome.tabs.get = savedGet;
    globalThis.chrome.tabs.onCreated = savedOnCreated;
    __test.sessions.delete('oauth-s');
    liveTabs.delete(999);
  }
});
