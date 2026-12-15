import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pageRead, pageResolveClick } from '../extension/lib/page-helpers.js';

const backgroundSource = fs.readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8');
const helperSource = fs.readFileSync(new URL('../extension/lib/page-helpers.js', import.meta.url), 'utf8');
const mcpSource = fs.readFileSync(new URL('../daemon/mcp.mjs', import.meta.url), 'utf8');

test('wait_for_download derives the outer command budget from timeout_ms and aliases timeoutMs', () => {
  assert.match(backgroundSource, /action === 'wait_for_download'[\s\S]{0,260}bypassTimeout/);
  assert.match(backgroundSource, /Number\(args\.timeout_ms\) > 0 \? Number\(args\.timeout_ms\) : 15000/);
  assert.match(helperSource, /timeoutMs: 'timeout_ms'/);
  assert.match(mcpSource, /args\?\.timeout_ms \?\? args\?\.timeoutMs/);
});

test('command aliases preserve explicit snake_case values and cover read, wait, navigation, and tab routing', () => {
  assert.match(backgroundSource, /normalizeCommandArgs\(args \|\| \{\}\)/);
  for (const alias of ['maxChars', 'observeChanges', 'settleMs', 'waitUntil', 'wakeBackground', 'new_tab', 'tab_id']) {
    assert.match(helperSource, new RegExp(alias));
  }
  assert.match(mcpSource, /const aliases = \{ timeoutMs: 'timeout_ms', maxChars: 'max_chars'/);
});

test('click occlusion exposes a structured coveredBy summary and background response fields', () => {
  assert.match(backgroundSource, /blocked: normalized\.blocked === 'occluded' \? true/);
  assert.match(backgroundSource, /coveredBy: normalized\.coveredByDetails \|\| normalized\.coveredBy/);
  assert.match(backgroundSource, /coveredByDetails/);
  assert.match(helperSource, /coveredByDetails/);
  assert.match(helperSource, /dismissSelector/);
});

test('click observation emits state_unchanged when no additions and URL is stable', () => {
  assert.match(backgroundSource, /state_changes\?\.added_count === 0/);
  assert.match(backgroundSource, /clickOutcome\.state_unchanged = true/);
});

test('navigate timeout diagnostics include phase, last URL, and readyState', () => {
  assert.match(backgroundSource, /phase=navigation_wait/);
  assert.match(backgroundSource, /last_url=/);
  assert.match(backgroundSource, /readyState=/);
});

test('structured page reads include bounded video and audio readiness state', () => {
  const media = [
    { tagName: 'VIDEO', readyState: 0, paused: false, currentTime: 0, duration: Number.NaN },
    { tagName: 'AUDIO', readyState: 4, paused: true, currentTime: 3, duration: 12 },
  ];
  const doc = {
    querySelectorAll(selector) {
      if (selector === 'video,audio') return media;
      return [];
    },
    body: { innerText: '' },
  };
  const saved = { document: globalThis.document, location: globalThis.location };
  globalThis.document = doc;
  globalThis.location = { href: 'https://media.example/' };
  try {
    const result = pageRead(20000, 0, null, 'structured');
    assert.deepEqual(result.media, [
      { tag: 'video', readyState: 0, paused: false, currentTime: 0, duration: null },
      { tag: 'audio', readyState: 4, paused: true, currentTime: 3, duration: 12 },
    ]);
  } finally {
    globalThis.document = saved.document;
    globalThis.location = saved.location;
  }
});

test('page helper keeps the existing occluded reason while supplying overlay metadata', () => {
  const target = {
    nodeType: 1, tagName: 'BUTTON', id: 'target', className: '', isConnected: true,
    disabled: false, textContent: 'Submit', innerText: 'Submit',
    getAttribute: () => null, contains: () => false, closest: () => null,
    getClientRects: () => [{ left: 10, top: 10, width: 80, height: 30 }],
    getBoundingClientRect: () => ({ left: 10, top: 10, width: 80, height: 30 }),
    scrollIntoView() {}, focus() {}, click() {}, dispatchEvent() {},
  };
  const close = { nodeType: 1, tagName: 'BUTTON', id: 'dismiss', className: 'close', classList: ['close'], getAttribute: (key) => key === 'aria-label' ? 'Close' : null };
  const overlay = {
    nodeType: 1, tagName: 'DIV', id: 'modal', className: 'ux-modal', textContent: 'Please dismiss',
    getAttribute: (key) => key === 'class' ? 'ux-modal' : key === 'role' ? 'dialog' : null,
    closest: (selector) => selector === '[data-tabbeam-ui]' ? null : overlay, querySelector: () => close,
  };
  const saved = { document: globalThis.document, window: globalThis.window, getComputedStyle: globalThis.getComputedStyle };
  globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible', opacity: '1' });
  globalThis.window = { __tabbeamRefs: new Map([['@e1', target]]), CSS: { escape: (v) => v } };
  globalThis.document = { elementFromPoint: () => overlay, querySelector: (s) => s === '#target' ? target : null, querySelectorAll: (s) => s === '#dismiss' ? [close] : [] };
  try {
    const result = pageResolveClick('@e1', {});
    assert.equal(result.blocked, 'occluded');
    assert.equal(result.coveredBy, 'div#modal.ux-modal');
    assert.equal(result.coveredByDetails.dismissSelector, '#dismiss');
  } finally {
    Object.assign(globalThis, saved);
  }
});
