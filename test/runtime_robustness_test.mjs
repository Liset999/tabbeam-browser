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
let cdpCalls = [];
let captureVisibleTabImpl = async () => 'data:image/png;base64,' + Buffer.from('visible-tab-png').toString('base64');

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
  cdpCalls.push({ target, method, params });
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
    captureVisibleTab: async (windowId, opts) => captureVisibleTabImpl(windowId, opts),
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
  // Closing stdin is the cross-platform MCP shutdown signal; also verify SIGTERM on POSIX.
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
    assert.ok(fs.existsSync(path.join(fakeData, 'pairing-token')), 'daemon must isolate pairing token inside TABBEAM_BROWSER_DATA_DIR');
    const exited = new Promise((resolve) => proc.once('exit', (code, signal) => resolve({ code, signal })));
    proc.kill('SIGTERM');
    const { code, signal } = await exited;
    if (process.platform === 'win32') {
      assert.ok(code === 0 || signal === 'SIGTERM', `unexpected Windows exit: code=${code}, signal=${signal}`);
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

test('pageResolveFill selects <select> options by value or visible label and rejects unknown options', () => {
  const saved = { document: globalThis.document, window: globalThis.window };
  const events = [];
  const options = [
    { value: 'cn', textContent: 'China', selected: false },
    { value: 'jp', textContent: 'Japan', selected: false },
  ];
  const selectEl = {
    tagName: 'SELECT',
    isConnected: true,
    isContentEditable: false,
    value: 'cn',
    options,
    focused: false,
    focus() { this.focused = true; },
    dispatchEvent(ev) { events.push(ev.type); },
  };
  globalThis.window = { __tabbeamRefs: new Map([['@e1', selectEl]]) };
  globalThis.document = { querySelector: (sel) => (sel === '#country' ? selectEl : null) };
  try {
    const byValue = __test.pageResolveFill('#country', 'jp');
    assert.equal(byValue.success, true);
    assert.equal(byValue.mode, 'select');
    assert.equal(selectEl.value, 'jp');
    assert.equal(options[1].selected, true);
    assert.deepEqual(events, ['input', 'change']);

    events.length = 0;
    const byLabel = __test.pageResolveFill('@e1', '  china ');
    assert.equal(byLabel.success, true);
    assert.equal(selectEl.value, 'cn');
    assert.equal(options[0].selected, true);
    assert.deepEqual(events, ['input', 'change']);

    const missing = __test.pageResolveFill('#country', 'Mars');
    assert.equal(missing.success, false);
    assert.match(missing.error, /Option not found/);
  } finally {
    Object.assign(globalThis, saved);
  }
});

test('resolveKeySpec maps named keys, digits, punctuation, Mod across OSes, and literal plus chords', () => {
  const macModA = __test.resolveKeySpec('Mod+A', 'Mozilla/5.0 (Macintosh; Intel Mac OS X)');
  assert.equal(macModA.os, 'mac');
  assert.equal(macModA.modifiers, 4);
  assert.equal(macModA.keyDown.code, 'KeyA');
  assert.equal(macModA.keyDown.text, undefined);

  const winModA = __test.resolveKeySpec('Mod+A', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
  assert.equal(winModA.os, 'win');
  assert.equal(winModA.modifiers, 2);
  assert.equal(winModA.keyDown.code, 'KeyA');

  const left = __test.resolveKeySpec('ArrowLeft', 'Linux');
  assert.equal(left.os, 'linux');
  assert.equal(left.keyDown.code, 'ArrowLeft');
  assert.equal(left.keyDown.windowsVirtualKeyCode, 37);

  const del = __test.resolveKeySpec('del', 'Windows');
  assert.equal(del.keyDown.key, 'Delete');
  assert.equal(del.keyDown.windowsVirtualKeyCode, 46);

  const f5 = __test.resolveKeySpec('F5', 'Windows');
  assert.equal(f5.keyDown.code, 'F5');
  assert.equal(f5.keyDown.windowsVirtualKeyCode, 116);

  const digit = __test.resolveKeySpec('5', 'Windows');
  assert.equal(digit.keyDown.code, 'Digit5');
  assert.equal(digit.keyDown.windowsVirtualKeyCode, 53);
  assert.equal(digit.keyDown.text, '5');
  assert.equal(digit.keyUp.text, undefined);

  const question = __test.resolveKeySpec('?', 'Windows');
  assert.equal(question.modifiers, 8);
  assert.equal(question.keyDown.code, 'Slash');
  assert.equal(question.keyDown.windowsVirtualKeyCode, 191);
  assert.equal(question.keyDown.text, '?');
  assert.equal(question.keyDown.unmodifiedText, '/');

  const ctrlPlus = __test.resolveKeySpec('Ctrl++', 'Windows');
  assert.equal(ctrlPlus.modifiers, 2 | 8);
  assert.equal(ctrlPlus.keyDown.key, '+');
  assert.equal(ctrlPlus.keyDown.code, 'Equal');
  assert.equal(ctrlPlus.keyDown.text, undefined);

  const enter = __test.resolveKeySpec('Enter', 'Windows');
  assert.equal(enter.keyDown.text, '\r');
  assert.equal(__test.resolveKeySpec('Ctrl+Enter', 'Windows').keyDown.text, undefined);
});

test('send_keys dispatches CDP key events with text and supports insertText mode', async () => {
  registerTab(930);
  cdpCalls = [];
  await __test.executeCommand('send_keys', { keys: 'Enter', tabId: 930 }, 'keys-s');
  assert.equal(cdpCalls.length, 2);
  assert.equal(cdpCalls[0].method, 'Input.dispatchKeyEvent');
  assert.equal(cdpCalls[0].params.type, 'keyDown');
  assert.equal(cdpCalls[0].params.text, '\r');
  assert.equal(cdpCalls[1].params.type, 'keyUp');
  assert.equal(cdpCalls[1].params.text, undefined);

  cdpCalls = [];
  const res = await __test.executeCommand('send_keys', { text: '你好 Tabbeam', tabId: 930 }, 'keys-s');
  assert.equal(res.mode, 'insertText');
  assert.equal(cdpCalls.length, 1);
  assert.equal(cdpCalls[0].method, 'Input.insertText');
  assert.equal(cdpCalls[0].params.text, '你好 Tabbeam');

  await assert.rejects(
    __test.executeCommand('send_keys', { tabId: 930 }, 'keys-s'),
    /Specify keys or text/,
  );
  liveTabs.delete(930);
});

test('screenshot falls back to CDP when captureVisibleTab fails and supports full_page', async () => {
  const tab = registerTab(931);
  tab.active = true;
  __test.attachedDebuggers.delete(931);
  const prevCapture = captureVisibleTabImpl;
  try {
    cdpCalls = [];
    captureVisibleTabImpl = async () => { throw new Error('Window is minimized'); };
    const fallback = await __test.executeCommand('screenshot', { tabId: 931 }, 'shot-s');
    assert.equal(Buffer.from(fallback.base64, 'base64').toString('utf8'), 'cdp-fallback-png');
    assert.equal(cdpCalls.at(-1).method, 'Page.captureScreenshot');
    assert.equal(cdpCalls.at(-1).params.captureBeyondViewport, undefined);

    cdpCalls = [];
    __test.attachedDebuggers.delete(931);
    captureVisibleTabImpl = async () => { throw new Error('must not be called for full_page'); };
    const full = await __test.executeCommand('screenshot', { tabId: 931, full_page: true }, 'shot-s');
    assert.equal(full.full_page, true);
    assert.equal(Buffer.from(full.base64, 'base64').toString('utf8'), 'cdp-fullpage-png');
    assert.equal(cdpCalls.at(-1).params.captureBeyondViewport, true);
  } finally {
    captureVisibleTabImpl = prevCapture;
    __test.attachedDebuggers.delete(931);
    liveTabs.delete(931);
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
