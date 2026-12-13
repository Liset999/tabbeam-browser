import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';

const tabs = new Map();
let scriptOverride;
let searches = [];
const calls = [];
let windowState = 'normal';
let captureVisibleCalls = 0;
let detachCalls = 0;
const tabUpdatedListeners = [];
const listeners = { downloadCreated: [], downloadChanged: [], debugEvents: [] };
const chromeMock = {
  runtime: { getManifest: () => ({ version: 'test' }), onMessage: { addListener() {} } },
  storage: { session: { get: async () => ({}), set: async () => {} }, local: { get: async () => ({}) } },
  tabs: {
    onRemoved: { addListener() {}, removeListener() {} },
    onUpdated: { addListener(fn) { tabUpdatedListeners.push(fn); }, removeListener(fn) { const index = tabUpdatedListeners.indexOf(fn); if (index >= 0) tabUpdatedListeners.splice(index, 1); } },
    query: async () => [],
    get: async (id) => { if (!tabs.has(id)) throw new Error(`No tab with id: ${id}`); return tabs.get(id); },
    create: async ({ url, active = true }) => { const tab = { id: 1, url, title: 'Test', active, status: 'complete', windowId: 1 }; tabs.set(tab.id, tab); return tab; },
    update: async (id, props) => { const tab = { ...tabs.get(id), ...props, status: 'complete' }; tabs.set(id, tab); for (const listener of tabUpdatedListeners) listener(id, { ...props, status: 'complete' }, tab); return tab; },
    captureVisibleTab: async () => { captureVisibleCalls += 1; return 'data:image/png;base64,shot'; },
  },
  windows: { get: async () => ({ state: windowState }) },
  debugger: {
    onDetach: { addListener() {} },
    onEvent: { addListener(fn) { listeners.debugEvents.push(fn); } },
    attach: async () => {}, detach: async () => { detachCalls += 1; },
    sendCommand: async (_target, method, params) => { calls.push({ method, params }); return {}; },
  },
  scripting: {
    executeScript: async (opts) => {
      if (scriptOverride) return scriptOverride(opts);
      return [{ frameId: 0, result: await opts.func(...(opts.args || [])) }];
    },
  },
  downloads: {
    onCreated: { addListener(fn) { listeners.downloadCreated.push(fn); } },
    onChanged: { addListener(fn) { listeners.downloadChanged.push(fn); } },
    search: async () => searches,
  },
  alarms: { create() {}, onAlarm: { addListener() {} } },
};
class MockWebSocket { static OPEN = 1; static CONNECTING = 0; constructor() { this.readyState = 0; } addEventListener() {} send() {} close() {} }
globalThis.chrome = chromeMock;
globalThis.WebSocket = MockWebSocket;
globalThis.document = { documentElement: {}, body: {}, querySelector: () => null, querySelectorAll: () => [] };
globalThis.window = { __tabbeamRefs: new Map() };
globalThis.MutationObserver = class { constructor(callback) { this.callback = callback; } observe() {} disconnect() {} };

const { __test } = await import('../extension/background.js');

test('hover waits for submenu then returns compact snapshot', async () => {
  tabs.set(1, { id: 1, url: 'https://example.test/', title: 'Test', active: true, windowId: 1 });
  __test.sessions.set('hover-test', { currentTabId: 1, groupId: null, workId: 'hover', tabs: new Map([[1, { borrowed: false }]]) });
  scriptOverride = async ({ func }) => {
    if (func.name === 'pageLocateRect') return [{ frameId: 0, result: { found: true, x: 10, y: 20 } }];
    if (func.name === 'pageSnapshot') return [{ frameId: 0, result: { tree_text: '@e1 button "Menu"\n@e2 link "Submenu"' } }];
    return [{ frameId: 0, result: { matched: 'selector' } }];
  };
  try {
    const result = await __test.executeCommand('hover', { tabId: 1, selector: '#menu', wait_for_selector: '#submenu', include_snapshot: true }, 'hover-test');
    assert.equal(result.success, true);
    assert.equal(result.wait_for_selector.matched, 'selector');
    assert.match(result.snapshot.tree_text, /Submenu/);
    assert.ok(calls.some((call) => call.method === 'Input.dispatchMouseEvent' && call.params.type === 'mouseMoved'));
  } finally {
    scriptOverride = null;
    __test.sessions.delete('hover-test');
    tabs.clear();
  }
});

test('click automatically binds opened tabs to its session for direct follow-up actions', async () => {
  tabs.set(10, { id: 10, url: 'https://example.test/start', title: 'Start', active: true, windowId: 1 });
  const sessionTabs = new Map([[10, { borrowed: false, mark: null, workId: 'click-tabs' }]]);
  __test.sessions.set('click-tabs-test', { currentTabId: 10, groupId: null, workId: 'click-tabs', tabs: sessionTabs });
  chromeMock.tabs.query = async () => Array.from(tabs.values());
  scriptOverride = async ({ func, args }) => {
    if (func.name === 'pageResolveClick') {
      tabs.set(11, { id: 11, url: 'https://example.test/detail', title: 'Detail', active: false, windowId: 1 });
      return [{ frameId: 0, result: { success: true, tag: 'a', text: 'Open detail', maybeOpensTab: true } }];
    }
    return [{ frameId: 0, result: { tree_text: '@e1 heading "Detail"', args } }];
  };
  try {
    const clicked = await __test.handleCommand('click', { tabId: 10, selector: '#open-detail' }, 'click-tabs-test');
    assert.equal(clicked.opened_tabs[0].tabId, 11);
    assert.equal(sessionTabs.has(11), true);
    assert.equal(sessionTabs.get(11).workId, 'click-tabs');

    const snapshot = await __test.handleCommand('snapshot', { tabId: 11 }, 'click-tabs-test');
    assert.match(snapshot.tree_text, /Detail/);
  } finally {
    scriptOverride = null;
    __test.sessions.delete('click-tabs-test');
    tabs.clear();
  }
});

test('wait resolves DOM settle with elapsed time and safely reports timeout', async () => {
  const settled = await __test.pageWaitForDomSettle({ settleMs: 15, timeoutMs: 100 });
  assert.equal(settled.ok, true);
  assert.equal(settled.settled, true);
  assert.ok(settled.waited_ms >= 10);

  const originalObserver = globalThis.MutationObserver;
  globalThis.MutationObserver = class { constructor() {} observe() {} disconnect() {} };
  try {
    const timedOut = await __test.pageWaitForDomSettle({ settleMs: 300, timeoutMs: 200 });
    assert.equal(timedOut.ok, true);
    assert.equal(timedOut.settled, false);
    assert.ok(timedOut.waited_ms >= 180);
  } finally {
    globalThis.MutationObserver = originalObserver;
  }

  tabs.set(2, { id: 2, url: 'https://example.test/', title: 'Test', active: true, windowId: 1 });
  scriptOverride = async ({ func, args }) => [{ frameId: 0, result: await func(...args) }];
  try {
    const result = await __test.executeCommand('wait', { tabId: 2, settle_ms: 10, timeout_ms: 200 }, 'wait-test');
    assert.equal(result.settled, true);
    assert.ok(result.waited_ms >= 5);
  } finally {
    scriptOverride = null;
    tabs.clear();
  }
});

test('wait_for_download ignores temporary paths until complete final filename', async () => {
  tabs.set(1, { id: 1, url: 'https://example.test/', title: 'Test', active: true, windowId: 1 });
  __test.recentDownloads.clear();
  searches = [{ id: 7, filename: '/tmp/report.crdownload', url: 'https://example.test/report', state: 'complete', startTime: new Date().toISOString() }];
  const guidTimer = setTimeout(() => { searches = [{ id: 7, filename: '/tmp/0123456789abcdef0123456789abcdef', url: 'https://example.test/report', state: 'complete', startTime: new Date().toISOString() }]; }, 70);
  const timer = setTimeout(() => { searches = [{ id: 7, filename: '/tmp/report.pdf', url: 'https://example.test/report', state: 'complete', startTime: new Date().toISOString() }]; }, 140);
  try {
    const result = await __test.executeCommand('wait_for_download', { timeout_ms: 1200, since_ms: 0 }, 'download-test');
    assert.equal(result.state, 'complete');
    assert.equal(result.filename, '/tmp/report.pdf');
  } finally {
    clearTimeout(timer);
    clearTimeout(guidTimer);
    searches = [];
    tabs.clear();
  }
});

test('navigate returns promptly with details when a JavaScript dialog blocks loading', async () => {
  tabs.set(3, { id: 3, url: 'https://example.test/old', title: 'Test', status: 'complete', active: true, windowId: 1 });
  const originalUpdate = chromeMock.tabs.update;
  chromeMock.tabs.update = async (id, props) => {
    const current = { ...tabs.get(id), ...props };
    tabs.set(id, current);
    for (const listener of listeners.debugEvents) listener({ tabId: id }, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Continue?' });
    return current;
  };
  __test.sessions.set('navigate-test', { currentTabId: 3, groupId: null, workId: 'nav', tabs: new Map([[3, { borrowed: true }]]) });
  try {
    const result = await __test.executeCommand('navigate', { tabId: 3, url: 'https://example.test/next' }, 'navigate-test');
    assert.equal(result.createdNewTab, false);
    assert.deepEqual(result.dialog_blocked, { type: 'confirm', message: 'Continue?', defaultPrompt: '' });
    assert.match(result.navigation_warning, /handle_dialog/);
  } finally {
    chromeMock.tabs.update = originalUpdate;
    __test.sessions.delete('navigate-test');
    tabs.clear();
  }
});

test('screenshot rejects minimized windows before invoking capture APIs', async () => {
  tabs.set(20, { id: 20, url: 'https://example.test/', title: 'Hidden', active: true, windowId: 9 });
  __test.sessions.set('minimized-shot-test', { currentTabId: 20, groupId: null, workId: 'shot', tabs: new Map([[20, { borrowed: true }]]) });
  const beforeCaptureCalls = captureVisibleCalls;
  const beforeCdpCalls = calls.filter((call) => call.method === 'Page.captureScreenshot').length;
  windowState = 'minimized';
  try {
    await assert.rejects(
      __test.executeCommand('screenshot', { tabId: 20 }, 'minimized-shot-test'),
      (error) => error.code === 'screenshot_window_minimized' && /snapshot\/read_page/.test(error.message),
    );
    assert.equal(captureVisibleCalls, beforeCaptureCalls);
    assert.equal(calls.filter((call) => call.method === 'Page.captureScreenshot').length, beforeCdpCalls);
  } finally {
    windowState = 'normal';
    __test.sessions.delete('minimized-shot-test');
    tabs.clear();
  }
});

test('screenshot CDP timeout reports non-capturable tab and detaches debugger', async () => {
  tabs.set(21, { id: 21, url: 'https://example.test/', title: 'Background', active: false, windowId: 9 });
  __test.sessions.set('timeout-shot-test', { currentTabId: 21, groupId: null, workId: 'shot', tabs: new Map([[21, { borrowed: true }]]) });
  const originalSendCommand = chromeMock.debugger.sendCommand;
  const beforeDetachCalls = detachCalls;
  chromeMock.debugger.sendCommand = async (_target, method) => {
    if (method === 'Page.captureScreenshot') return new Promise(() => {});
    return {};
  };
  try {
    await assert.rejects(
      __test.executeCommand('screenshot', { tabId: 21, full_page: true, timeout_ms: 100 }, 'timeout-shot-test'),
      (error) => error.code === 'screenshot_tab_not_capturable' && /inactive\/backgrounded/.test(error.message),
    );
    assert.equal(detachCalls, beforeDetachCalls + 1);
  } finally {
    chromeMock.debugger.sendCommand = originalSendCommand;
    __test.sessions.delete('timeout-shot-test');
    tabs.clear();
  }
});

test('navigate reports whether it created or reused a tab', async () => {
  tabs.clear();
  const createdSession = { currentTabId: null, groupId: null, workId: 'new-nav', tabs: new Map() };
  __test.sessions.set('new-navigate-test', createdSession);
  try {
    const created = await __test.executeCommand('navigate', { url: 'https://example.test/new', newTab: true }, 'new-navigate-test');
    assert.equal(created.createdNewTab, true);
    assert.equal(created.tabId, 1);
  } finally {
    __test.sessions.delete('new-navigate-test');
    tabs.clear();
  }

  tabs.set(22, { id: 22, url: 'https://example.test/old', title: 'Existing', status: 'complete', active: true, windowId: 1 });
  const reusedSession = { currentTabId: 22, groupId: null, workId: 'reuse-nav', tabs: new Map([[22, { borrowed: true }]]) };
  __test.sessions.set('reuse-navigate-test', reusedSession);
  const originalUpdate = chromeMock.tabs.update;
  chromeMock.tabs.update = async (id, props) => {
    const tab = { ...tabs.get(id), ...props, status: 'complete' };
    tabs.set(id, tab);
    for (const listener of tabUpdatedListeners) listener(id, { ...props, status: 'complete' }, tab);
    return tab;
  };
  try {
    const reused = await __test.executeCommand('navigate', { url: 'https://example.test/reused', newTab: false }, 'reuse-navigate-test');
    assert.equal(reused.createdNewTab, false);
    assert.equal(reused.tabId, 22);
  } finally {
    chromeMock.tabs.update = originalUpdate;
    __test.sessions.delete('reuse-navigate-test');
    tabs.clear();
  }
});

test('MCP hover and wait schemas expose concise hardening options', async () => {
  const proc = spawn(process.execPath, [path.resolve('daemon/mcp.mjs')], {
    env: { ...process.env, TABBEAM_BROWSER_PORT: '9', TABBEAM_BROWSER_API_TOKEN: '' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const output = new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error('MCP tools/list timed out')), 5000);
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      buffer += chunk;
      const line = buffer.split('\n').find((candidate) => candidate.trim());
      if (!line) return;
      clearTimeout(timer);
      resolve(JSON.parse(line));
    });
    proc.once('error', (error) => { clearTimeout(timer); reject(error); });
  });
  proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n`);
  const response = await output;
  proc.stdin.end();
  await new Promise((resolve) => proc.once('exit', resolve));
  const tools = new Map(response.result.tools.map((tool) => [tool.name, tool.inputSchema.properties]));
  assert.ok(tools.get('hover').wait_for_selector);
  assert.ok(tools.get('hover').include_snapshot);
  assert.ok(tools.get('wait').settle_ms);
});
