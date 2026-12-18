import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const tabs = new Map();
const windows = new Map();
const tabUpdatedListeners = [];
const tabRemovedListeners = [];
let nextTabId = 10;
let nextWindowId = 2;
let incognitoAllowed = false;
let createTabCalls = 0;
let createWindowCalls = 0;
let removeTabCalls = 0;
let scriptOverride = null;

function emitUpdated(id, change, tab) {
  for (const listener of [...tabUpdatedListeners]) listener(id, change, tab);
}
function addTab(tab) {
  tabs.set(tab.id, tab);
  const window = windows.get(tab.windowId);
  if (window) window.tabs = [...(window.tabs || []).filter((candidate) => candidate.id !== tab.id), tab];
}
function removeTab(id) {
  const tab = tabs.get(id);
  tabs.delete(id);
  if (tab) {
    const window = windows.get(tab.windowId);
    if (window) window.tabs = (window.tabs || []).filter((candidate) => candidate.id !== id);
  }
  for (const listener of [...tabRemovedListeners]) listener(id, { windowId: tab?.windowId });
}

windows.set(1, { id: 1, incognito: false, state: 'normal', tabs: [] });
const chromeMock = {
  runtime: { getManifest: () => ({ version: 'test' }), onMessage: { addListener() {} } },
  extension: { isAllowedIncognitoAccess: async () => incognitoAllowed },
  storage: { session: { get: async () => ({}), set: async () => {} }, local: { get: async () => ({}) } },
  tabs: {
    onRemoved: { addListener(fn) { tabRemovedListeners.push(fn); }, removeListener(fn) { const i = tabRemovedListeners.indexOf(fn); if (i >= 0) tabRemovedListeners.splice(i, 1); } },
    onUpdated: { addListener(fn) { tabUpdatedListeners.push(fn); }, removeListener(fn) { const i = tabUpdatedListeners.indexOf(fn); if (i >= 0) tabUpdatedListeners.splice(i, 1); } },
    query: async (query = {}) => Array.from(tabs.values()).filter((tab) => query.lastFocusedWindow ? tab.windowId === 1 : true),
    get: async (id) => { if (!tabs.has(id)) throw new Error(`No tab ${id}`); return tabs.get(id); },
    create: async ({ url, active = true, windowId = 1 }) => {
      createTabCalls += 1;
      const window = windows.get(windowId) || { id: windowId, incognito: false, state: 'normal', tabs: [] };
      windows.set(windowId, window);
      const tab = { id: nextTabId++, url, title: 'Created', active, status: 'complete', windowId, incognito: Boolean(window.incognito) };
      addTab(tab);
      return tab;
    },
    update: async (id, props) => {
      const tab = { ...tabs.get(id), ...props, status: 'complete' };
      addTab(tab);
      emitUpdated(id, { ...props, status: 'complete' }, tab);
      return tab;
    },
    remove: async (id) => { removeTabCalls += 1; removeTab(id); },
  },
  windows: {
    get: async (id) => { if (!windows.has(id)) throw new Error(`No window ${id}`); return windows.get(id); },
    getAll: async () => Array.from(windows.values()),
    create: async ({ url, incognito, focused }) => {
      createWindowCalls += 1;
      const id = nextWindowId++;
      const window = { id, incognito: Boolean(incognito), state: focused ? 'normal' : 'normal', tabs: [] };
      windows.set(id, window);
      const tab = { id: nextTabId++, url, title: 'Incognito', active: Boolean(focused), status: 'complete', windowId: id, incognito: Boolean(incognito) };
      addTab(tab);
      return window;
    },
  },
  debugger: { onDetach: { addListener() {} }, onEvent: { addListener() {} }, attach: async () => {}, detach: async () => {}, sendCommand: async () => ({}) },
  scripting: {
    executeScript: async (opts) => {
      if (scriptOverride) return scriptOverride(opts);
      return [{ frameId: 0, result: await opts.func(...(opts.args || [])) }];
    },
  },
  downloads: { onCreated: { addListener() {} }, onChanged: { addListener() {} }, search: async () => [] },
  alarms: { create() {}, onAlarm: { addListener() {} } },
};

globalThis.chrome = chromeMock;
globalThis.WebSocket = class { static OPEN = 1; static CONNECTING = 0; constructor() { this.readyState = 0; } addEventListener() {} send() {} close() {} };
globalThis.document = { documentElement: {}, body: {}, querySelector: () => null, querySelectorAll: () => [] };
globalThis.window = { __tabbeamRefs: new Map() };
globalThis.MutationObserver = class { observe() {} disconnect() {} };

const { __test } = await import('../extension/background.js');

function reset() {
  tabs.clear();
  for (const [id, window] of windows) {
    if (id !== 1) windows.delete(id);
    else window.tabs = [];
  }
  __test.sessions.clear();
  __test.tabQueues.clear();
  incognitoAllowed = false;
  createTabCalls = 0;
  createWindowCalls = 0;
  removeTabCalls = 0;
  scriptOverride = null;
}

test('incognito permission denial fails before creating or touching a normal tab', async () => {
  reset();
  addTab({ id: 1, url: 'https://主号.example/', title: 'Main', active: true, status: 'complete', windowId: 1, incognito: false });
  __test.sessions.set('deny-incognito', { currentTabId: 1, groupId: null, workId: 'deny', tabs: new Map([[1, { borrowed: true }]]) });
  await assert.rejects(
    __test.executeCommand('navigate', { url: 'https://private.example/', incognito: true }, 'deny-incognito'),
    (error) => error.message.startsWith('incognito_not_allowed:') && /Allow in Incognito/.test(error.message),
  );
  assert.equal(createTabCalls, 0);
  assert.equal(createWindowCalls, 0);
  assert.equal(tabs.get(1).url, 'https://主号.example/');
});

test('allowed incognito navigation creates a private window and finish_browser_work closes its temporary tab', async () => {
  reset();
  incognitoAllowed = true;
  const state = { currentTabId: null, groupId: null, workId: 'incognito', tabs: new Map() };
  __test.sessions.set('incognito-session', state);
  const result = await __test.executeCommand('navigate', { url: 'https://private.example/', incognito: true, background: false }, 'incognito-session');
  assert.equal(result.incognito, true);
  assert.equal(result.createdNewTab, true);
  assert.equal(createWindowCalls, 1);
  assert.equal(tabs.get(result.tabId).incognito, true);
  assert.equal(tabs.get(result.tabId).windowId, state.incognitoWindowId);
  const finished = await __test.executeCommand('finish_browser_work', {}, 'incognito-session');
  assert.deepEqual(finished.closedTabIds, [result.tabId]);
  assert.equal(removeTabCalls, 1);
  assert.equal(tabs.has(result.tabId), false);
});

test('list_browser_tabs reports incognito and windowState diagnostics', async () => {
  reset();
  windows.set(7, { id: 7, incognito: true, state: 'minimized', tabs: [] });
  addTab({ id: 7, url: 'https://private.example/', title: 'Private', active: true, status: 'complete', windowId: 7, incognito: true });
  const result = await __test.executeCommand('list_browser_tabs', {}, 'diagnostics');
  assert.deepEqual(result.windows, [{
    id: 1,
    state: 'normal',
    focused: false,
    incognito: false,
    type: null,
  }, {
    id: 7,
    state: 'minimized',
    focused: false,
    incognito: true,
    type: null,
  }]);
  assert.deepEqual(result.tabs.find((tab) => tab.tabId === 7), {
    tabId: 7,
    windowId: 7,
    url: 'https://private.example/',
    title: 'Private',
    active: true,
    incognito: true,
    windowState: 'minimized',
  });
});

test('evaluate timeout explains background or minimized tabs', async () => {
  reset();
  windows.set(8, { id: 8, incognito: false, state: 'minimized', tabs: [] });
  addTab({ id: 8, url: 'https://hidden.example/', title: 'Hidden', active: true, status: 'complete', windowId: 8, incognito: false });
  __test.sessions.set('evaluate-hidden', { currentTabId: 8, groupId: null, workId: 'eval', tabs: new Map([[8, { borrowed: true }]]) });
  scriptOverride = async () => new Promise((_, reject) => setTimeout(() => reject(new Error('late script failure')), 100));
  await assert.rejects(
    __test.executeCommand('evaluate', { tabId: 8, code: 'await new Promise(() => {})', timeout_ms: 20 }, 'evaluate-hidden'),
    (error) => /Script execution timed out after 20ms/.test(error.message) && /tab is in background\/hidden/.test(error.message) && /wake_tab/.test(error.message),
  );
});

test('manifest and navigate schema expose spanning incognito support', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../extension/manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.incognito, 'spanning');
  const mcp = fs.readFileSync(new URL('../daemon/mcp.mjs', import.meta.url), 'utf8');
  assert.match(mcp, /incognito:\s*\{\s*type:\s*'boolean'/);
});
