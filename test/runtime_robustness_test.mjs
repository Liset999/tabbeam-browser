import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

import {
  readJsonBody,
  postProcessResult,
  writeBinaryArtifact,
} from '../daemon/server.mjs';

const MCP_MODULE = fileURLToPath(new URL('../daemon/mcp.mjs', import.meta.url));
const SERVER_MODULE = fileURLToPath(new URL('../daemon/server.mjs', import.meta.url));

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

async function cdpHandler(target, method, params) {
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
  return {};
}

const chromeMock = {
  runtime: { getManifest: () => ({ version: 'test' }), onMessage: { addListener() {} } },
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
  },
  tabGroups: { update: async () => ({}) },
  debugger: {
    onDetach: { addListener() {} },
    onEvent: { addListener() {} },
    attach: async () => {},
    detach: async () => {},
    sendCommand: async (target, method, params) => cdpHandler(target, method, params),
  },
  scripting: {
    executeScript: async ({ func, args }) => {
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

test('MCP stdio bridge survives a broken stdout and exits cleanly on SIGTERM', async () => {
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
  proc.kill('SIGTERM');
  const { code } = await exited;
  assert.equal(code, 0);
});

test('daemon exits cleanly on SIGTERM', async () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'tabbeam-home-'));
  const port = await reservePort();
  const proc = spawn(process.execPath, [SERVER_MODULE], {
    env: {
      ...process.env,
      HOME: fakeHome,
      TABBEAM_BROWSER_HOST: '127.0.0.1',
      TABBEAM_BROWSER_PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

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
  const exited = new Promise((resolve) => proc.once('exit', (code, signal) => resolve({ code, signal })));
  proc.kill('SIGTERM');
  const { code } = await exited;
  assert.equal(code, 0);
  fs.rmSync(fakeHome, { recursive: true, force: true });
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
