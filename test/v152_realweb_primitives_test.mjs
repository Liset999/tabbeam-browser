import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pageResolveClick, pageResolveFill, pageLocateRect, pageScrollByDelta } from '../extension/lib/page-helpers.js';
import { normalizeCommandReply } from '../daemon/server.mjs';

test('Item 71 page helpers contain the native pointer and mouse click chain', () => {
  const source = Function.prototype.toString.call(pageResolveClick);
  assert.match(source, /pointer' \+ phase/);
  assert.match(source, /mouse' \+ phase/);
  assert.match(source, /preventScroll/);
  assert.match(source, /isConnected/);
});

test('click helper dispatches pointer and mouse phases before click', () => {
  const saved = { document: globalThis.document, window: globalThis.window };
  class EventMock { constructor(type) { this.type = type; } }
  const events = [];
  const win = { PointerEvent: EventMock, MouseEvent: EventMock };
  const element = {
    tagName: 'BUTTON', isConnected: true, ownerDocument: { defaultView: win },
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 30, height: 10 }),
    dispatchEvent(event) { events.push(event.type); }, click() { events.push('click'); },
    getAttribute: () => null, hasAttribute: () => false, focus() {},
    closest: () => null, textContent: 'Menu',
  };
  globalThis.window = win;
  globalThis.document = { querySelector: () => element };
  try {
    assert.equal(pageResolveClick('#menu', { force: true }).success, true);
    assert.deepEqual(events, ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']);
  } finally { Object.assign(globalThis, saved); }
});

test('readonly date input click keeps the focus contract', () => {
  const saved = { document: globalThis.document, window: globalThis.window };
  class EventMock { constructor(type) { this.type = type; } }
  const events = [];
  const win = { PointerEvent: EventMock, MouseEvent: EventMock };
  const element = {
    tagName: 'INPUT', type: 'date', readOnly: true, isConnected: true,
    ownerDocument: { defaultView: win },
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 120, height: 30 }),
    dispatchEvent(event) { events.push(event.type); },
    focus() { events.push('focus'); },
    click() { events.push('click'); },
    getAttribute: (name) => name === 'readonly' ? '' : null,
    hasAttribute: (name) => name === 'readonly',
    closest: () => null,
    textContent: '',
    value: '2026-12-15',
  };
  globalThis.window = win;
  globalThis.document = { querySelector: () => element };
  try {
    const result = pageResolveClick('input[type=date][readonly]', { force: true });
    assert.equal(result.success, true);
    assert.ok(events.indexOf('focus') >= 0);
    assert.equal(events.at(-1), 'click');
  } finally { Object.assign(globalThis, saved); }
});

test('CSS resolution skips a hidden first match and clicks the visible match', () => {
  const saved = { document: globalThis.document, window: globalThis.window };
  const win = { PointerEvent: class { constructor(type) { this.type = type; } }, MouseEvent: class { constructor(type) { this.type = type; } }, getComputedStyle: (el) => el.style };
  const clicked = [];
  const make = (width, height, name) => ({
    tagName: 'BUTTON', isConnected: true, ownerDocument: { defaultView: win }, style: { display: 'block', visibility: 'visible' },
    getBoundingClientRect: () => ({ left: 0, top: 0, width, height }), dispatchEvent() {}, click: () => clicked.push(name),
    getAttribute: () => null, hasAttribute: () => false, closest: () => null, focus() {}, textContent: name,
  });
  const hidden = make(0, 0, 'hidden');
  const visible = make(26, 26, 'visible');
  globalThis.window = win;
  globalThis.document = { querySelectorAll: () => [hidden, visible], querySelector: () => hidden };
  try {
    assert.equal(pageResolveClick('button.more-btn', { force: true }).success, true);
    assert.deepEqual(clicked, ['visible']);
  } finally { Object.assign(globalThis, saved); }
});

test('hover helper emits external relatedTarget events on the submenu container', () => {
  const saved = { document: globalThis.document, window: globalThis.window };
  const events = [];
  class EventMock { constructor(type, init) { this.type = type; Object.assign(this, init); } }
  const win = { PointerEvent: EventMock, MouseEvent: EventMock, innerWidth: 800, innerHeight: 600, getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) };
  const body = {};
  const parent = { isConnected: true, dispatchEvent: (e) => events.push(['parent', e.type, e.relatedTarget]) };
  const target = {
    tagName: 'DIV', isConnected: true, parentElement: parent, ownerDocument: { defaultView: win },
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 30, height: 10 }),
    scrollIntoView() {}, closest: () => parent, dispatchEvent: (e) => events.push(['target', e.type, e.relatedTarget]),
    getAttribute: () => null, innerText: 'Download',
  };
  globalThis.window = win;
  globalThis.document = { body, querySelectorAll: () => [target], querySelector: () => target };
  try {
    const result = pageLocateRect('.download', { emit: true });
    assert.equal(result.found, true);
    assert.ok(events.some(([, type, related]) => type === 'pointerover' && related === body));
    assert.ok(events.some(([who, type]) => who === 'parent' && type === 'mouseenter'));
  } finally { Object.assign(globalThis, saved); }
});

test('background keeps hover activation through observation and exposes coordinate click changes', () => {
  const source = fs.readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8');
  const hover = source.slice(source.indexOf("case 'hover':"), source.indexOf("case 'scroll':", source.indexOf("case 'hover':")));
  const click = source.slice(source.indexOf("case 'click':"), source.indexOf("case 'fill':", source.indexOf("case 'click':")));
  assert.match(hover, /Page\.setWebLifecycleState/);
  assert.ok(hover.indexOf('finishPageChangeObservation') < hover.indexOf('detachDebugger'));
  assert.match(hover, /Emulation\.setFocusEmulationEnabled/);
  assert.match(click, /changeToken/);
  assert.match(click, /state_changes/);
});

test('Item 71 helper source includes independent mutation observation and stable ref allocation', () => {
  const source = fs.readFileSync(new URL('../extension/lib/page-helpers.js', import.meta.url), 'utf8');
  assert.match(source, /export function pageObserveChanges/);
  assert.match(source, /MutationObserver/);
  assert.match(source, /attributeFilter/);
  assert.match(source, /window\.tabbeamRefSeq|window\.__tabbeamRefSeq/);
});

test('contenteditable helper reports a no-effect write instead of success', () => {
  const saved = { document: globalThis.document, window: globalThis.window };
  class EventMock { constructor(type) { this.type = type; } }
  const win = { Event: EventMock, InputEvent: EventMock, MouseEvent: EventMock, getSelection: () => ({ removeAllRanges() {}, addRange() {} }) };
  const editor = { tagName: 'DIV', isConnected: true, isContentEditable: true, innerText: 'old', ownerDocument: { defaultView: win, createRange: () => ({ selectNodeContents() {} }) }, focus() {}, dispatchEvent() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 10, height: 10 }), getAttribute: () => null, hasAttribute: () => false };
  globalThis.window = win;
  globalThis.document = { querySelector: () => editor };
  try {
    const result = pageResolveFill('#editor', 'new value', { preferCdp: true });
    assert.equal(result.success, false);
    assert.equal(result.no_effect, true);
    assert.equal(result.verified, false);
    assert.equal(result.warning, 'contenteditable value did not change after fill');
  } finally { Object.assign(globalThis, saved); }
});

test('Item 71 schemas expose short waits, mutation observation, and bounded batch budgets', () => {
  const mcp = fs.readFileSync(new URL('../daemon/mcp.mjs', import.meta.url), 'utf8');
  assert.match(mcp, /ms: \{ type: 'integer', minimum: 1, maximum: 30000/);
  assert.match(mcp, /observe_changes/);
  assert.match(mcp, /return_all/);
  assert.match(mcp, /max_total_ms/);
});

test('batch uses return_all and an independent max_total_ms budget', () => {
  const source = fs.readFileSync(new URL('../daemon/server.mjs', import.meta.url), 'utf8');
  assert.match(source, /args\.return_all === true/);
  assert.match(source, /requestedBudget/);
  assert.match(source, /timed_out_budget/);
});

test('observe_changes watches visibility attributes and newly visible interactive descendants', () => {
  const source = fs.readFileSync(new URL('../extension/lib/page-helpers.js', import.meta.url), 'utf8');
  const observer = source.slice(source.indexOf('export function pageObserveChanges'), source.indexOf('export function pageResolveClick'));
  for (const attr of ['open', 'aria-selected', 'data-open', 'popover']) assert.match(observer, new RegExp(`['"]${attr}['"]`));
  assert.match(observer, /root\.querySelectorAll\(selector\)/);
  assert.match(observer, /existing\.has\(el\)/);
  assert.match(observer, /count >= 40/);
  assert.match(observer, /window\.__tabbeamRefSeq/);
});

test('hidden-page segmented scroll yields without throttled timers', async () => {
  const saved = { document: globalThis.document, window: globalThis.window };
  let scrollY = 0;
  globalThis.window = {
    innerHeight: 800,
    get scrollY() { return scrollY; },
    getComputedStyle: () => ({ overflowY: 'visible' }),
    scrollBy: ({ top }) => { scrollY += top; },
    dispatchEvent() {},
  };
  globalThis.document = {
    hidden: true,
    scrollingElement: { scrollHeight: 3000 },
    documentElement: { scrollHeight: 3000, scrollTop: 0 },
    querySelectorAll: () => [],
  };
  try {
    const started = Date.now();
    const result = await pageScrollByDelta(1200, 3, 35);
    assert.ok(Date.now() - started < 500);
    assert.equal(Math.round(scrollY), 1200);
    assert.equal(result.scrollY, 1200);
  } finally { Object.assign(globalThis, saved); }
});

test('domcontentloaded navigation probes readyState and handles download-closed tabs', () => {
  const source = fs.readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8');
  const waiter = source.slice(source.indexOf('function waitForTabComplete'), source.indexOf('async function startNavigationDialogProbe'));
  assert.match(waiter, /document\.readyState/);
  assert.match(waiter, /setInterval\(async/);
  assert.match(waiter, /downloadTriggered: true/);
  assert.match(waiter, /tabClosedForDownload: true/);
  const navigate = source.slice(source.indexOf("case 'navigate':"), source.indexOf("case 'wake_tab':"));
  assert.match(navigate, /download_triggered/);
});

test('wait_for_download consumes returned ids and supports explicit include_seen', () => {
  const source = fs.readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8');
  const wait = source.slice(source.indexOf("case 'wait_for_download':"), source.indexOf("case 'handle_dialog':"));
  assert.match(source, /const consumedDownloadIds = new Set\(\)/);
  assert.match(wait, /args\.include_seen === true/);
  assert.match(wait, /consumedDownloadIds\.has\(d\.id\)/);
  assert.match(wait, /consumedDownloadIds\.add\(hit\.id\)/);
  assert.match(wait, /consumedDownloadIds\.size > 200/);
  assert.match(wait, /Date\.now\(\) - 5000/);
});

test('structured click failures keep a readable message and recovery fields', () => {
  const reply = normalizeCommandReply({ ok: false, error: { code: 'command_error', blocked: 'occluded', coveredBy: 'div#modal', error: { message: 'Element is covered' } } });
  assert.equal(reply.error.message, 'Element is covered');
  assert.equal(reply.error.blocked, 'occluded');
  assert.equal(reply.error.coveredBy, 'div#modal');
  assert.notEqual(reply.error.message, '[object Object]');
});

test('real ARIA option selector resolves and clicks after combobox filtering', () => {
  let clicked = 0;
  const option = {
    nodeType: 1, tagName: 'LI', isConnected: true, disabled: false,
    getAttribute(name) { return name === 'role' ? 'option' : null; },
    hasAttribute() { return false; },
    getClientRects() { return [{ left: 10, top: 10, width: 120, height: 30 }]; },
    getBoundingClientRect() { return { left: 10, top: 10, right: 130, bottom: 40, width: 120, height: 30 }; },
    ownerDocument: null, textContent: 'Alabama', innerText: 'Alabama',
    closest() { return null; }, contains() { return false; }, scrollIntoView() {}, click() { clicked += 1; },
  };
  const document = {
    querySelector(selector) { return selector === '[role="option"]' ? option : null; },
    querySelectorAll(selector) { return selector === '*' ? [option] : []; },
    elementFromPoint() { return option; },
  };
  option.ownerDocument = document;
  const old = { document: globalThis.document, window: globalThis.window, getComputedStyle: globalThis.getComputedStyle };
  globalThis.document = document;
  globalThis.window = { innerHeight: 800, innerWidth: 1200, getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }), __tabbeamRefs: new Map() };
  globalThis.getComputedStyle = globalThis.window.getComputedStyle;
  try {
    const result = pageResolveClick('[role="option"]');
    assert.equal(result.success, true);
    assert.equal(result.tag, 'li');
    assert.equal(result.text, 'Alabama');
    assert.equal(clicked, 1);
  } finally {
    globalThis.document = old.document;
    globalThis.window = old.window;
    globalThis.getComputedStyle = old.getComputedStyle;
  }
});
