import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { runScrollGraceRound } from '../scripts/challenge/run_scroll_grace_realweb.mjs';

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

test('wake_tab and navigate wake background pages then detach temporary debugger sessions', async () => {
  tabs.set(30, { id: 30, url: 'https://example.test/background', title: 'Background', active: false, windowId: 1 });
  tabs.set(31, { id: 31, url: 'https://example.test/before', title: 'Before', status: 'complete', active: false, windowId: 1 });
  __test.sessions.set('wake-test', { currentTabId: 31, groupId: null, workId: 'wake', tabs: new Map([[30, { borrowed: true }], [31, { borrowed: true }]]) });
  scriptOverride = async () => [{ frameId: 0, result: { visibilityState: 'hidden', readyState: 'complete' } }];
  const beforeDetachCalls = detachCalls;
  const beforeCallIndex = calls.length;
  try {
    const wake = await __test.executeCommand('wake_tab', { tabId: 30, settle_ms: 0 }, 'wake-test');
    assert.equal(wake.success, true);
    assert.equal(wake.tabId, 30);
    assert.equal(wake.focusEmulated, true);
    assert.equal(wake.lifecycleActivated, true);
    assert.equal(wake.visibilityState, 'hidden');
    assert.equal(wake.readyState, 'complete');
    const wakeCalls = calls.slice(beforeCallIndex);
    assert.ok(wakeCalls.some((call) => call.method === 'Emulation.setFocusEmulationEnabled' && call.params.enabled === true));
    assert.ok(wakeCalls.some((call) => call.method === 'Page.setWebLifecycleState' && call.params.state === 'active'));
    assert.equal(detachCalls, beforeDetachCalls + 1);

    const nav = await __test.executeCommand('navigate', { tabId: 31, url: 'https://example.test/after', wake_background: true, wake_settle_ms: 0 }, 'wake-test');
    assert.equal(nav.woke_background, true);
    assert.equal(nav.wake_result.lifecycleActivated, true);
    const navWakeCalls = calls.slice(beforeCallIndex + wakeCalls.length);
    assert.ok(navWakeCalls.some((call) => call.method === 'Emulation.setFocusEmulationEnabled' && call.params.enabled === true));
    assert.ok(navWakeCalls.some((call) => call.method === 'Page.setWebLifecycleState' && call.params.state === 'active'));
    assert.equal(detachCalls, beforeDetachCalls + 3);
  } finally {
    scriptOverride = null;
    __test.sessions.delete('wake-test');
    tabs.clear();
  }
});

test('wake_tab safely tolerates unsupported lifecycle activation and detaches debugger', async () => {
  tabs.set(32, { id: 32, url: 'https://example.test/background', title: 'Background', active: false, windowId: 1 });
  __test.sessions.set('wake-fallback-test', { currentTabId: 32, groupId: null, workId: 'wake-fallback', tabs: new Map([[32, { borrowed: true }]]) });
  const originalSendCommand = chromeMock.debugger.sendCommand;
  const beforeDetachCalls = detachCalls;
  chromeMock.debugger.sendCommand = async (_target, method, params) => {
    calls.push({ method, params });
    if (method === 'Page.setWebLifecycleState') throw new Error('Method not supported');
    return {};
  };
  scriptOverride = async () => [{ frameId: 0, result: { visibilityState: 'hidden', readyState: 'interactive' } }];
  try {
    const result = await __test.executeCommand('wake_tab', { tabId: 32, settle_ms: 0 }, 'wake-fallback-test');
    assert.equal(result.focusEmulated, true);
    assert.equal(result.lifecycleActivated, false);
    assert.equal(result.readyState, 'interactive');
    assert.equal(detachCalls, beforeDetachCalls + 1);
  } finally {
    chromeMock.debugger.sendCommand = originalSendCommand;
    scriptOverride = null;
    __test.sessions.delete('wake-fallback-test');
    tabs.clear();
  }
});

test('pageSnapshot uses native selector queries across nested Shadow DOM and skips absent overlay checks', () => {
  const saved = { document: globalThis.document, window: globalThis.window, location: globalThis.location, Element: globalThis.Element };
  let overlayClosestCalls = 0;
  let candidateSelectorMatches = 0;
  let nativeCandidateQueries = 0;
  class FakeElement {}
  globalThis.Element = FakeElement;
  const selectorMatches = (element, selector) => selector.split(',').some((part) => {
    const query = part.trim();
    if (query === '*') return true;
    const tag = /^([a-z][a-z0-9-]*)/i.exec(query)?.[1];
    if (tag && element.tagName !== tag.toUpperCase()) return false;
    const attributes = [...query.matchAll(/\[([\w-]+)(?:=["']([^"']*)["'])?\]/g)];
    if (attributes.some(([, name, value]) => !element.hasAttribute(name) || (value !== undefined && element.getAttribute(name) !== value))) return false;
    return Boolean(tag || attributes.length);
  });
  const makeRoot = (isShadow = false, host = null) => ({
    nodeType: isShadow ? 11 : 9,
    host,
    children: [],
    querySelectorAll(selector) {
      if (selector.startsWith('a[href],button')) nativeCandidateQueries++;
      const found = [];
      const visit = (parent) => {
        for (const child of parent.children || []) {
          if (selectorMatches(child, selector)) found.push(child);
          visit(child);
        }
      };
      visit(this);
      return found;
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
  });
  const makeElement = (tag, attrs = {}, text = '') => {
    const element = Object.assign(new FakeElement(), {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      attributes: { ...attrs },
      children: [],
      parentElement: null,
      shadowRoot: null,
      textContent: text,
      innerText: text,
      isContentEditable: false,
      getAttribute(name) { return this.attributes[name] ?? null; },
      hasAttribute(name) { return Object.hasOwn(this.attributes, name); },
      matches(selector) {
        if (selector.startsWith('a[href],button')) candidateSelectorMatches++;
        return selectorMatches(this, selector);
      },
      querySelectorAll(selector) { return makeRoot(false).querySelectorAll.call(this, selector); },
      querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
      getRootNode() {
        let node = this;
        while (node.parentElement) node = node.parentElement;
        return node.parentNode?.nodeType === 11 ? node.parentNode : node;
      },
      closest(selector) {
        if (selector.includes('[role="dialog"]')) overlayClosestCalls++;
        for (let node = this; node?.nodeType === 1; node = node.parentElement) if (node.matches(selector)) return node;
        return null;
      },
      getClientRects() { return [1]; },
      getBoundingClientRect() { return { left: 0, top: 0, right: 30, bottom: 20, width: 30, height: 20 }; },
    });
    element.append = (child) => { child.parentElement = element; child.parentNode = element; element.children.push(child); return child; };
    return element;
  };
  const body = makeElement('body');
  const mainButton = makeElement('button', {}, 'Main action');
  const outerHost = makeElement('x-outer');
  const outerShadow = makeRoot(true, outerHost);
  outerHost.shadowRoot = outerShadow;
  const outerButton = makeElement('button', {}, 'Outer action');
  const innerHost = makeElement('x-inner');
  const innerShadow = makeRoot(true, innerHost);
  innerHost.shadowRoot = innerShadow;
  const innerButton = makeElement('button', {}, 'Nested action');
  innerShadow.children.push(innerButton);
  innerButton.parentNode = innerShadow;
  outerShadow.children.push(outerButton, innerHost);
  outerButton.parentNode = outerShadow;
  innerHost.parentNode = outerShadow;
  body.append(mainButton).append(outerHost);
  const document = {
    title: 'Nested shadow test',
    visibilityState: 'visible',
    body,
    documentElement: { clientWidth: 1200, clientHeight: 800 },
    querySelectorAll: (selector) => body.querySelectorAll(selector),
    querySelector: (selector) => body.querySelector(selector),
  };
  globalThis.document = document;
  globalThis.window = {
    innerWidth: 1200,
    innerHeight: 800,
    __tabbeamRefs: new Map(),
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
  };
  globalThis.location = { href: 'https://example.test/nested-shadow' };
  try {
    const snapshot = __test.pageSnapshot(null, true, null, { max_nodes: 20 });
    assert.match(snapshot.tree_text, /Main action/);
    assert.match(snapshot.tree_text, /Outer action/);
    assert.match(snapshot.tree_text, /Nested action/);
    assert.equal(candidateSelectorMatches, 0);
    assert.equal(nativeCandidateQueries, 3);
    assert.ok(overlayClosestCalls <= 3, `expected only per-root overlay checks, got ${overlayClosestCalls}`);
  } finally {
    Object.assign(globalThis, saved);
  }
});

test('serialized pageSnapshot and findDeep probe only eligible closed shadow hosts', () => {
  const saved = { document: globalThis.document, window: globalThis.window, location: globalThis.location, Element: globalThis.Element };
  const probes = new Set();
  const closed = new Map();
  class FakeElement {
    constructor(tagName, textContent = '') {
      this.nodeType = 1;
      this.tagName = tagName;
      this.textContent = textContent;
      this.children = [];
    }
    querySelectorAll(selector) {
      if (selector === '*') return this.children;
      return this.children.filter((child) => child.tagName === 'BUTTON' && selector.includes('button'));
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    getAttribute() { return null; }
    getClientRects() { return [1]; }
  }
  const root = (...children) => Object.assign(new FakeElement(), { nodeType: 11, children });
  const body = new FakeElement('BODY');
  const panel = new FakeElement('X-PANEL');
  const div = new FakeElement('DIV');
  const action = new FakeElement('BUTTON', 'Closed action');
  closed.set(div, root(panel));
  closed.set(panel, root(action));
  const open = new FakeElement('X-OPEN');
  open.shadowRoot = root(new FakeElement('BUTTON', 'Open action'));
  body.children = [
    ...['A', 'BUTTON', 'LI', 'TD'].map((tag) => new FakeElement(tag)),
    ...['svg', 'path', 'x-shape'].map((tag) => Object.assign(new FakeElement(tag), { namespaceURI: 'http://www.w3.org/2000/svg' })),
    div, open,
  ];
  const previousDom = chromeMock.dom;
  chromeMock.dom = { openOrClosedShadowRoot(element) { probes.add(element.tagName); return closed.get(element); } };
  globalThis.Element = FakeElement;
  globalThis.document = { body, querySelectorAll: () => [] };
  globalThis.window = { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) };
  globalThis.location = { href: 'https://example.test/shadow' };
  try {
    const snapshot = new Function(`return (${__test.pageSnapshot})`)()(null, true, null);
    assert.match(snapshot.tree_text, /Closed action/);
    assert.match(snapshot.tree_text, /Open action/);
    assert.deepEqual(probes, new Set(['BODY', 'DIV', 'X-PANEL']));
    probes.clear();
    const find = new Function(`return (${__test.findDeep})`)();
    assert.equal(find(body, 'role=button[name="Closed action"]'), action);
    assert.deepEqual(probes, new Set(['BODY', 'DIV', 'X-PANEL']));
  } finally {
    chromeMock.dom = previousDom;
    Object.assign(globalThis, saved);
  }
});

test('multi-frame snapshot always returns aggregated candidates_total', async () => {
  tabs.set(41, { id: 41, url: 'https://example.test/frames', title: 'Frames', active: true, windowId: 1 });
  __test.sessions.set('frame-candidates-test', { currentTabId: 41, groupId: null, workId: 'frames', tabs: new Map([[41, { borrowed: true }]]) });
  scriptOverride = async ({ target, func }) => {
    if (target.allFrames && func.name === 'pageSnapshot') {
      return [
        { frameId: 0, result: { url: 'https://example.test/frames', title: 'Frames', tree_text: '@e1 button "Main"', frames: [], candidates_total: 1200 } },
        { frameId: 4, result: { url: 'https://child.example.test', title: 'Child', tree_text: '@e1 button "Child"', frames: [], candidates_total: 345 } },
      ];
    }
    if (func.name === 'pageScrollMetrics') return [{ frameId: 0, result: { scrollY: 0 } }];
    return [{ frameId: 0, result: null }];
  };
  try {
    const snapshot = await __test.executeCommand('snapshot', { tabId: 41 }, 'frame-candidates-test');
    assert.equal(snapshot.candidates_total, 1545);
  } finally {
    scriptOverride = null;
    __test.sessions.delete('frame-candidates-test');
    tabs.clear();
  }
});

test('hidden scrolling yields without timers and keeps matching and stop conditions', async () => {
  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    MessageChannel: globalThis.MessageChannel,
    setTimeout: globalThis.setTimeout,
  };
  let timeoutCalls = 0;
  const docEl = { scrollHeight: 2400, clientHeight: 800, scrollTop: 0, offsetHeight: 2400 };
  const body = { innerText: 'Feed' };
  globalThis.MessageChannel = undefined;
  globalThis.setTimeout = (...args) => {
    timeoutCalls += 1;
    return saved.setTimeout(...args);
  };
  globalThis.window = {
    innerHeight: 800,
    scrollY: 0,
    scrollTo({ top }) {
      this.scrollY = top;
      docEl.scrollTop = top;
      if (top > 0) body.innerText = 'Feed loaded';
    },
    dispatchEvent() {},
    getComputedStyle: () => ({ overflowY: 'visible' }),
  };
  globalThis.document = {
    hidden: true,
    scrollingElement: docEl,
    documentElement: docEl,
    body,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  try {
    const direct = await __test.pageScrollToTarget('bottom');
    assert.equal(direct.scrollY, 1600);
    assert.equal(timeoutCalls, 0);

    body.innerText = 'Feed';
    docEl.scrollTop = 0;
    globalThis.window.scrollY = 0;
    const matched = await __test.pageScrollUntil({ until_text: 'loaded', max_scrolls: 2, interval_ms: 150 });
    assert.equal(matched.success, true);
    assert.equal(matched.matched, true);
    assert.equal(matched.scrolls, 1);
    assert.equal(timeoutCalls, 0);

    body.innerText = 'Feed';
    docEl.scrollTop = 0;
    globalThis.window.scrollY = 0;
    const stopped = await __test.pageScrollUntil({ until_text: 'never appears', max_scrolls: 2, interval_ms: 0 });
    assert.equal(stopped.ok, false);
    assert.equal(stopped.error, 'scroll_until_not_found');
    assert.equal(stopped.scrolls, 2);
    assert.equal(timeoutCalls, 0);
  } finally {
    Object.assign(globalThis, saved);
  }
});

function hiddenScrollFixture(onObserve, hidden = true) {
  const body = { innerText: 'Feed' };
  const root = { scrollHeight: 1600, clientHeight: 800, scrollTop: 0 };
  const state = { body, root, timers: [], active: new Set(), expired: 0, disconnects: 0, yields: 0 };
  const scroll = runInNewContext(`(${__test.pageScrollUntil.toString()})`, {
    document: {
      hidden, body, scrollingElement: root,
      querySelector: (selector) => selector === '#target' && state.target ? state.target : null,
      querySelectorAll: () => [],
    },
    window: {
      innerHeight: 800,
      scrollTo({ top }) { root.scrollTop = top; },
    },
    MessageChannel: class extends MessageChannel {
      constructor() { super(); state.yields++; }
    },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; }
      observe(target, options) {
        assert.equal(target, body);
        assert.ok(options.childList && options.subtree && options.attributes);
        onObserve?.(state, this.callback);
      }
      disconnect() { state.disconnects++; }
    },
    setTimeout(callback, delay) {
      state.timers.push(delay);
      const timer = setTimeout(() => { state.expired++; callback(); }, delay);
      state.active.add(timer);
      return timer;
    },
    clearTimeout(timer) { state.active.delete(timer); clearTimeout(timer); },
  });
  return { scroll, state };
}

test('scroll-until forwards an explicit grace budget without adding one by default', async () => {
  const tab = { id: 43, active: false, windowId: 1, url: 'https://example.test/feed' };
  tabs.set(tab.id, tab);
  __test.sessions.set('scroll-grace', { currentTabId: tab.id, tabs: new Map([[tab.id, { borrowed: false }]]) });
  scriptOverride = async ({ func, args }) => {
    assert.equal(func.name, 'pageScrollUntil');
    return [{ frameId: 0, result: args[0] }];
  };
  try {
    const args = { tabId: tab.id, until_text: 'loaded' };
    const baseline = await __test.executeCommand('scroll', args, 'scroll-grace');
    assert.equal(Object.hasOwn(baseline, 'stall_grace_ms'), false);
    const guided = await __test.executeCommand('scroll', { ...args, stall_grace_ms: 1000 }, 'scroll-grace');
    assert.deepEqual(guided, { ...baseline, stall_grace_ms: 1000 });
  } finally {
    scriptOverride = null;
    tabs.delete(tab.id);
    __test.sessions.delete('scroll-grace');
  }
});

test('hidden scroll keeps MessageChannel steps timer-free before a boundary stall and with zero grace', async () => {
  const { scroll, state } = hiddenScrollFixture();
  const moving = await scroll({ until_text: 'missing', delta_y: 100, max_scrolls: 3 });
  assert.equal(moving.stalled, false);
  assert.equal(moving.scrollY, 300);
  assert.equal(state.yields, 3);
  const notAtEdge = await scroll({ until_text: 'missing', delta_y: 0, stall_grace_ms: 1000 });
  assert.equal(notAtEdge.stalled, true);
  assert.equal(notAtEdge.scrolls, 2);
  const stopped = await scroll({ until_text: 'missing', stall_grace_ms: 0 });
  assert.equal(stopped.stalled, true);
  assert.equal(stopped.scrolls, 3);
  assert.equal((await scroll({ until_text: 'missing', stall_grace_ms: -1 })).stalled, true);
  assert.equal(state.disconnects, 0);
  assert.deepEqual(state.timers, []);
});

test('visible scroll never adds a grace wait at the boundary', async () => {
  const { scroll, state } = hiddenScrollFixture(null, false);
  const result = await scroll({ until_text: 'missing', interval_ms: 0 });
  assert.equal(result.stalled, true);
  assert.equal(result.scrolls, 3);
  assert.deepEqual(state.timers, []);
  assert.equal(state.disconnects, 0);
});

test('hidden scroll catches a delayed target with the default 1000ms grace and cancels the timer', async () => {
  const { scroll, state } = hiddenScrollFixture((feed, notify) => {
    setTimeout(() => {
      feed.target = { isConnected: true };
      notify();
    }, 180);
  });
  const result = await scroll({ until_selector: '#target' });
  assert.equal(result.matched, true);
  assert.equal(result.stalled, false);
  assert.equal(result.scrolls, 3);
  assert.deepEqual(state.timers, [1000]);
  assert.equal(state.expired, 0);
  assert.equal(state.active.size, 0);
  assert.equal(state.disconnects, 1);
});

test('hidden scroll resumes after height growth and observes a later text match', async () => {
  const { scroll, state } = hiddenScrollFixture((feed, notify) => {
    queueMicrotask(() => {
      if (feed.disconnects === 0) feed.root.scrollHeight += 600;
      else feed.body.innerText += ' loaded';
      notify();
    });
  });
  const result = await scroll({ until_text: 'loaded', stall_grace_ms: null });
  assert.equal(result.matched, true);
  assert.equal(result.scrollY, 1400);
  assert.equal(result.scrolls, 6);
  assert.equal(state.disconnects, 2);
  assert.equal(state.active.size, 0);
  assert.deepEqual(state.timers, [1000, 1000]);
});

test('hidden scroll clamps grace and cleans up when a mutation check throws', async () => {
  const { scroll, state } = hiddenScrollFixture((feed, notify) => {
    Object.defineProperty(feed.body, 'innerText', { get() { throw new Error('detached feed'); } });
    queueMicrotask(notify);
  });
  await assert.rejects(scroll({ until_text: 'missing', stall_grace_ms: 3000 }), /detached feed/);
  assert.deepEqual(state.timers, [1500]);
  assert.equal(state.active.size, 0);
  assert.equal(state.disconnects, 1);
});

test('hidden scroll ignores unrelated mutations and stops at the original grace deadline', async () => {
  const { scroll, state } = hiddenScrollFixture((feed, notify) => queueMicrotask(notify));
  const start = performance.now();
  const result = await scroll({ until_text: 'missing', stall_grace_ms: 50 });
  assert.ok(performance.now() - start < 1000);
  assert.equal(result.matched, false);
  assert.equal(result.stalled, true);
  assert.equal(result.scrolls, 3);
  assert.deepEqual(state.timers, [50]);
  assert.equal(state.expired, 1);
  assert.equal(state.active.size, 0);
  assert.equal(state.disconnects, 1);
});

test('realweb rounds verify hidden state, omit grace and check only their own tab after cleanup', async () => {
  const config = { url: 'https://example.test/', maxScrolls: 12, timeoutMs: 10000 };
  const selectors = new Set();
  for (const scenario of ['miss', 'visible', 'timeout', 'leak']) {
    const actions = [];
    let probe;
    const session = {
      async call(action, args, options) {
        actions.push(action);
        if (action === 'navigate') {
          assert.deepEqual(args, { url: config.url, newTab: true, background: true });
          return { ok: true, data: { createdNewTab: true, tabId: 51 } };
        }
        if (action === 'list_browser_tabs') {
          const inventory = [{ tabId: 77, url: config.url }];
          if (scenario === 'leak') inventory.push({ tabId: 51 });
          return { ok: true, data: { tabs: inventory, truncated: false } };
        }
        assert.equal(args.tabId, 51);
        if (action === 'evaluate') {
          probe = args.code;
          const visibilityState = scenario === 'visible' ? 'visible' : 'hidden';
          return { ok: true, data: { value: { readyState: 'complete', visibilityState, absent: true } } };
        }
        if (action === 'scroll') {
          assert.ok(probe.includes(args.until_selector));
          selectors.add(args.until_selector);
          assert.equal(Object.hasOwn(args, 'stall_grace_ms'), false);
          assert.equal(args.max_scrolls, 12);
          assert.equal(args.timeout_ms, 10000);
          assert.equal(options.timeoutMs, 10000);
          if (scenario === 'timeout') return { ok: false, json: { timedOut: true }, ms: 10000 };
          return { ok: true, ms: 1050, data: { success: false, matched: false, stalled: true, scrolls: 3, error: 'scroll_until_not_found' } };
        }
        return { ok: true };
      },
      async cleanup() {
        actions.push('cleanup');
        return { ok: true, data: { closedTabIds: [], remainingTabIds: [] } };
      },
    };
    const result = await runScrollGraceRound(session, config);
    assert.deepEqual(actions.slice(-3), ['close_tab', 'cleanup', 'list_browser_tabs']);
    assert.equal(actions.includes('scroll'), scenario !== 'visible');
    assert.equal(result.cleanup_verified, scenario !== 'leak');
    assert.equal(result.client_timeout, scenario === 'timeout');
    assert.equal(result.error, scenario === 'visible' ? 'page_not_hidden' : scenario === 'timeout' ? 'client_timeout' : 'scroll_until_not_found');
  }
  assert.equal(selectors.size, 3);
});

test('observe_changes keeps labeled interactive additions and filters icon noise', async () => {
  const tab = { id: 42, url: 'https://github.com/trending', title: 'Trending', active: true, windowId: 1 };
  tabs.set(tab.id, tab);
  __test.snapshotStates.delete(tab.id);
  __test.sessions.set('observe-interactive-test', { currentTabId: tab.id, groupId: null, workId: 'observe-interactive', tabs: new Map([[tab.id, { borrowed: false }]]) });
  let phase = 0;
  scriptOverride = async ({ func, args }) => {
    if (func.name === 'pageScrollMetrics') return [{ frameId: 0, result: { scrollY: 0, maxScrollY: 1000 } }];
    if (func.name === 'pageSnapshot') {
      const options = args?.[3] || {};
      if (phase) assert.equal(options.interactive, true);
      const rows = ['@e1 [button] Open menu'];
      if (phase) rows.push('@e2 [menuitemradio] Main branch', '@e3 [button] Save');
      return [{ frameId: 0, result: { url: tab.url, title: tab.title, tree_text: rows.join('\n'), frames: [] } }];
    }
    if (func.name === 'pageResolveClick') return [{ frameId: 0, result: { success: true, clicked: true } }];
    return [{ frameId: 0, result: { success: true } }];
  };
  try {
    const baseline = await __test.executeCommand('snapshot', { tabId: tab.id }, 'observe-interactive-test');
    assert.equal(baseline.snapshot_mode, 'full');
    phase = 1;
    const clicked = await __test.executeCommand('click', { tabId: tab.id, selector: '@e1', observe_changes: true }, 'observe-interactive-test');
    assert.deepEqual(clicked.state_changes.added, ['@e2 [menuitemradio] Main branch', '@e3 [button] Save']);
    assert.ok(clicked.state_changes.added.every((line) => !/\[(?:button|link)\]\s*$/.test(line)));
  } finally {
    scriptOverride = null;
    __test.snapshotStates.delete(tab.id);
    __test.sessions.delete('observe-interactive-test');
    tabs.delete(tab.id);
  }
});

for (const [action, helper, args] of [
  ['click', 'pageResolveClick', { selector: '#search' }],
  ['fill', 'pageResolveFill', { selector: '#search', value: 'Wiki' }],
  ['fill_form', 'pageFillFormLocal', { fields: [{ selector: '#search', value: 'Wiki' }] }],
]) {
  test(`${action} observes additions on the first write and reuses the baseline thereafter`, async () => {
    const tab = { id: 43, url: 'https://example.test/search', title: 'Search', active: true, windowId: 1 };
    const session = `first-write-${action}`;
    tabs.set(tab.id, tab);
    __test.sessions.set(session, { currentTabId: tab.id, tabs: new Map([[tab.id, { borrowed: true }]]) });
    const events = [];
    const rows = ['@e1 [textbox] Search'];
    scriptOverride = async ({ func, args: injected }) => {
      if (func.name === 'pageSnapshot') {
        events.push(['snapshot', injected[3].interactive, injected[3].max_nodes]);
        return [{ frameId: 0, result: { url: tab.url, title: tab.title, tree_text: rows.join('\n'), frames: [] } }];
      }
      if (func.name === helper) {
        events.push(action);
        if (rows.length === 1) rows.push('@e2 [option] Wikipedia');
        return [{ frameId: 0, result: { success: true, ok: true, results: [{ ok: true }] } }];
      }
      return [{ frameId: 0, result: { scrollY: 0 } }];
    };
    try {
      const write = () => __test.executeCommand(action, { ...args, tabId: tab.id, observe_changes: true, cursor: false }, session);
      const snapshot = ['snapshot', true, 400];
      const first = await write();
      assert.deepEqual(events, [snapshot, action, snapshot]);
      assert.deepEqual(first.state_changes.added, ['@e2 [option] Wikipedia']);
      assert.equal(first.state_changes.baseline_initialized, undefined);
      events.length = 0;
      assert.deepEqual((await write()).state_changes, { unchanged: true });
      assert.deepEqual(events, [action, snapshot]);
    } finally {
      scriptOverride = null;
      __test.snapshotStates.delete(tab.id);
      __test.sessions.delete(session);
      tabs.delete(tab.id);
    }
  });
}

test('fill skips unrequested snapshots and still writes if the initial baseline fails', async () => {
  const tab = { id: 44, url: 'https://example.test/search', title: 'Search', active: true, windowId: 1 };
  const session = 'baseline-failure';
  tabs.set(tab.id, tab);
  __test.sessions.set(session, { currentTabId: tab.id, tabs: new Map([[tab.id, { borrowed: true }]]) });
  let snapshots = 0;
  let writes = 0;
  scriptOverride = async ({ func }) => {
    if (func.name === 'pageSnapshot') {
      if (++snapshots === 1) throw new Error('Baseline unavailable');
      return [{ frameId: 0, result: { url: tab.url, title: tab.title, tree_text: '@e1 [textbox] Search' } }];
    }
    if (func.name === 'pageResolveFill') writes++;
    return [{ frameId: 0, result: { success: true } }];
  };
  try {
    const args = { tabId: tab.id, selector: '#search', value: 'Wiki', cursor: false };
    await __test.executeCommand('fill', args, session);
    assert.equal(snapshots, 0);
    const result = await __test.executeCommand('fill', { ...args, observe_changes: true }, session);
    assert.equal(writes, 2);
    assert.equal(snapshots, 2);
    assert.deepEqual(result.state_changes, { baseline_initialized: true });
  } finally {
    scriptOverride = null;
    __test.snapshotStates.delete(tab.id);
    __test.sessions.delete(session);
    tabs.delete(tab.id);
  }
});

test('module distill help prints usage and exits successfully', () => {
  for (const flag of ['--help', '-h']) {
    const result = spawnSync(process.execPath, [path.resolve('bin/cli.mjs'), 'module', 'distill', flag], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Usage: tabbeam-browser module distill/);
  }
});

test('HTTP commands wait through reload reconnect while ordinary offline commands fail immediately', async () => {
  const { createBridgeServer } = await import('../daemon/server.mjs');
  const { WebSocket } = await import('ws');
  const token = 'e'.repeat(64);
  const server = createBridgeServer({ port: 0, pairingToken: token, apiToken: '', reloadGraceMs: 1200 });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  let ws1;
  let ws2;
  const nextMessage = (ws, predicate, timeoutMs = 3000, label = 'extension message') => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.off('message', onMessage); reject(new Error(`Timed out waiting for ${label}`)); }, timeoutMs);
    const onMessage = (raw) => {
      const message = JSON.parse(raw.toString('utf8'));
      if (!predicate(message)) return;
      clearTimeout(timer);
      ws.off('message', onMessage);
      resolve(message);
    };
    ws.on('message', onMessage);
  });
  try {
    const offlineStartedAt = Date.now();
    const offlineResponse = await fetch(`${baseUrl}/command`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'snapshot', args: {} }),
    });
    const offlineBody = await offlineResponse.json();
    assert.equal(offlineBody.error.code, 'extension_not_connected');
    assert.ok(Date.now() - offlineStartedAt < 500);

    ws1 = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise((resolve) => ws1.once('open', resolve));
    ws1.send(JSON.stringify({ type: 'hello', token, version: 'wake-test-1' }));
    await nextMessage(ws1, (message) => message.type === 'paired', 3000, 'initial paired reply');

    const reloadCommandPromise = nextMessage(ws1, (message) => message.type === 'command' && message.action === 'reload_extension', 3000, 'reload command');
    const reloadResponsePromise = fetch(`${baseUrl}/reload`, { method: 'POST' });
    const reloadCommand = await reloadCommandPromise;
    ws1.send(JSON.stringify({ type: 'response', requestId: reloadCommand.requestId, reply: { ok: true, data: { reloading: true } } }));
    const oldClosed = new Promise((resolve) => ws1.once('close', resolve));
    ws1.close();
    await oldClosed;

    const commandResponsePromise = fetch(`${baseUrl}/command`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'snapshot', args: {} }),
    });
    const premature = await Promise.race([commandResponsePromise.then(() => 'resolved'), new Promise((resolve) => setTimeout(() => resolve('waiting'), 100))]);
    assert.equal(premature, 'waiting');

    ws2 = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise((resolve) => ws2.once('open', resolve));
    const snapshotCommandPromise = nextMessage(ws2, (message) => message.type === 'command' && message.action === 'snapshot', 3000, 'buffered snapshot command');
    ws2.send(JSON.stringify({ type: 'hello', token, version: 'wake-test-2' }));
    await nextMessage(ws2, (message) => message.type === 'paired', 3000, 'reconnected paired reply');
    const snapshotCommand = await snapshotCommandPromise;
    ws2.send(JSON.stringify({ type: 'response', requestId: snapshotCommand.requestId, reply: { ok: true, data: { tree_text: '@e1 button "Ready"' } } }));
    const commandResponse = await commandResponsePromise;
    const commandBody = await commandResponse.json();
    assert.equal(commandBody.ok, true);
    assert.match(commandBody.data.tree_text, /Ready/);

    const reloadResponse = await reloadResponsePromise;
    const reloadBody = await reloadResponse.json();
    assert.equal(reloadResponse.status, 200);
    assert.equal(reloadBody.reloaded, true);
  } finally {
    try { ws1?.close(); } catch {}
    try { ws2?.close(); } catch {}
    server.closeBridge();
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
  assert.ok(tools.get('navigate').wake_background);
});
