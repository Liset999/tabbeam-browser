import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyPostActionDiffDefault,
  applySnapshotDeltaDefault,
  classifyFirstObservationPattern,
  buildDiagnosticTurn,
  computeWaitClientTimeoutMs,
  levelPrompt,
  pruneStaleObservations,
  summarizeToolArgs,
  summarizeToolResult,
  summarizeObservationRuns,
} from '../scripts/challenge/run_ai.mjs';

const tabs = new Map();
let scriptOverride;
let snapshotPhase = 0;
let scrollY = 0;
let dialogOpen = false;
let refExists = true;
let postActionPhase = 0;
let failPostActionSnapshot = false;
const debuggerEvents = [];
const chromeMock = {
  runtime: { getManifest: () => ({ version: 'test' }), onMessage: { addListener() {} } },
  storage: { session: { get: async () => ({}), set: async () => {} }, local: { get: async () => ({}) } },
  tabs: {
    onRemoved: { addListener() {}, removeListener() {} },
    onUpdated: { addListener() {}, removeListener() {} },
    onCreated: { addListener() {}, removeListener() {} },
    query: async () => Array.from(tabs.values()),
    get: async (id) => { if (!tabs.has(id)) throw new Error(`No tab with id: ${id}`); return tabs.get(id); },
    update: async (id, props) => ({ ...tabs.get(id), ...props }),
  },
  debugger: {
    onDetach: { addListener() {} }, onEvent: { addListener(fn) { debuggerEvents.push(fn); } },
    attach: async () => {}, detach: async () => {}, sendCommand: async () => ({}),
  },
  scripting: {
    executeScript: async (options) => scriptOverride(options),
  },
  downloads: { onCreated: { addListener() {} }, onChanged: { addListener() {} }, search: async () => [] },
  alarms: { create() {}, onAlarm: { addListener() {} } },
};
class MockWebSocket { static OPEN = 1; static CONNECTING = 0; constructor() { this.readyState = 0; } addEventListener() {} send() {} close() {} }
globalThis.chrome = chromeMock;
globalThis.WebSocket = MockWebSocket;
globalThis.document = { documentElement: {}, body: {}, querySelector: () => null, querySelectorAll: () => [] };
globalThis.window = { __tabbeamRefs: new Map() };

const { __test } = await import('../extension/background.js');

test('fuse-first-observation prompt guidance is opt-in and conditional', async () => {
  const disabled = levelPrompt('L1_long_form', 1);
  assert.doesNotMatch(disabled, /one batch with snapshot and read_page/);
  const previousLength = process.argv.length;
  process.argv.push('--fuse-first-observation');
  try {
    const runner = await import('../scripts/challenge/run_ai.mjs?fuse');
    const enabled = runner.levelPrompt('L1_long_form', 1);
    assert.match(enabled, /Only if .*both actionable @e refs and full page text/);
    assert.match(enabled, /one batch with snapshot and read_page \(capture: true on both steps\)/);
    assert.match(enabled, /only one, call that tool alone/);
    process.argv.push('--no-batch');
    const noBatch = await import('../scripts/challenge/run_ai.mjs?noBatch');
    assert.doesNotMatch(noBatch.levelPrompt('L1_long_form', 1), /one batch with snapshot and read_page/);
  } finally {
    process.argv.length = previousLength;
  }
});

test('action-aware wait timeout is opt-in and preserves non-wait and dialog budgets', async () => {
  assert.equal(computeWaitClientTimeoutMs('wait'), 12000);
  assert.equal(computeWaitClientTimeoutMs('wait', { timeout_ms: 60000 }), 12000);
  assert.equal(computeWaitClientTimeoutMs('wait', {}, 4500), 4500);
  const previousLength = process.argv.length;
  process.argv.push('--action-aware-wait-timeout');
  try {
    const runner = await import('../scripts/challenge/run_ai.mjs?actionAwareWait');
    const budget = runner.computeWaitClientTimeoutMs;
    assert.equal(budget('wait'), 25000);
    for (const [timeout, expected] of [
      [10000, 25000], [12000, 27000], [60000, 75000], [90000, 75000], [50, 15200],
      [0, 25000], [null, 25000], ['invalid', 25000], [Infinity, 25000],
    ]) {
      assert.equal(budget('wait', { timeout_ms: timeout }), expected, String(timeout));
    }
    assert.equal(budget('wait', { timeout_ms: 60000 }, 4500), 4500);
    assert.equal(budget('click', {}, 4500), 4500);
    for (const action of ['scroll', 'wait_for_download', 'batch', 'evaluate']) {
      assert.equal(budget(action, { timeout_ms: 60000 }), 12000);
    }
  } finally {
    process.argv.length = previousLength;
  }
});

test('wait and scroll traces retain only safe result fields and the actual wait deadline', () => {
  const sensitive = {
    selector: '#SENTINEL_SELECTOR', text: 'SENTINEL_TEXT', url: 'https://SENTINEL_URL.invalid',
    tabId: 'SENTINEL_TAB', code: 'SENTINEL_CODE', observation: { body: 'SENTINEL_BODY' },
  };
  const wait = { timedOut: false, matched: 'selector', waited_ms: 123 };
  const scroll = { success: true, matched: false, stalled: true, scrolls: 4 };
  const trace = buildDiagnosticTurn(1, {}, [
    { call_index: 0, action: 'wait', ok: true, result: { ...sensitive, ...wait }, client_timeout_ms: 27000 },
    { call_index: 1, action: 'scroll', ok: true, result: { ...sensitive, ...scroll }, client_timeout_ms: 12000 },
    { call_index: 2, action: 'wait', ok: false, result: { timedOut: true, matched: sensitive.selector, waited_ms: sensitive.text }, client_timeout_ms: 12000 },
    { call_index: 3, action: 'evaluate', ok: true, result: sensitive },
  ]);
  const calls = trace.tool_calls;
  assert.deepEqual(calls[0].result_summary, wait);
  assert.equal(calls[0].client_timeout_ms, 27000);
  assert.deepEqual(calls[1].result_summary, scroll);
  assert.equal(calls[1].client_timeout_ms, undefined);
  assert.deepEqual(calls[2].result_summary, { timedOut: true, matched: 'none' });
  assert.equal(calls[2].client_timeout_ms, 12000);
  assert.equal(calls[3].result_summary, undefined);
  assert.doesNotMatch(JSON.stringify(trace), /SENTINEL/);
  for (const matched of ['text', 'text_gone']) {
    assert.equal(summarizeToolResult('wait', { matched }).matched, matched);
  }
  assert.deepEqual(summarizeToolResult('wait', { settled: true, waited_ms: 0 }), { timedOut: false, matched: 'settle', waited_ms: 0 });
  assert.deepEqual(summarizeToolResult('scroll', { success: true, matched: true, stalled: false, scrolls: 0 }),
    { success: true, matched: true, stalled: false, scrolls: 0 });
});

test('first observation pattern classifier separates fused, split, and single observations', () => {
  const snapshot = { action: 'snapshot' };
  const read = { action: 'read_page' };
  const click = { action: 'click' };
  const batch = (...steps) => ({ action: 'batch', steps });
  const fused = batch('snapshot', 'read_page');
  assert.equal(classifyFirstObservationPattern([[fused]]), 'fused_batch');
  assert.equal(classifyFirstObservationPattern([[snapshot], [read]]), 'separate_turns');
  assert.equal(classifyFirstObservationPattern([[read], [snapshot]]), 'separate_turns');
  assert.equal(classifyFirstObservationPattern([[snapshot], [batch('click')], [read]]), 'snapshot_only');
  assert.equal(classifyFirstObservationPattern([[read], [click]]), 'read_page_only');
  assert.equal(classifyFirstObservationPattern([[snapshot, read]]), 'other');
  assert.equal(classifyFirstObservationPattern([[batch('read_page'), batch('snapshot')]]), 'other');
  assert.equal(classifyFirstObservationPattern([[click], [fused]]), 'other');
  assert.equal(classifyFirstObservationPattern([[click]]), 'none');
  assert.equal(classifyFirstObservationPattern([]), 'none');
});

test('observation totals count every level run and use nearest-rank wall time p95', () => {
  const runs = Array.from({ length: 20 }, (_, index) => ({
    first_observation_pattern: index % 2 ? 'separate_turns' : 'fused_batch',
    prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, llm_turns: 3, wall_ms: 20 - index,
  }));
  assert.deepEqual(summarizeObservationRuns(runs), {
    first_observation_pattern_counts: {
      fused_batch: 10, separate_turns: 10, snapshot_only: 0, read_page_only: 0, none: 0, other: 0,
    },
    sum_prompt_tokens: 200, sum_completion_tokens: 40, sum_total_tokens: 240,
    sum_turns: 60, sum_wall_ms: 210, p95_wall_ms: 19,
  });
  assert.equal(summarizeObservationRuns([]).p95_wall_ms, null);
});

test('diagnostic turns preserve turn and tool ordering for first-observation classification', () => {
  const first = buildDiagnosticTurn(1, {
    llm_ms: 31, prompt_tokens: 100, completion_tokens: 20, total_tokens: 120,
  }, [
    { call_index: 0, action: 'snapshot', ok: true, ms: 12, bytes: 345, args: { interactive: true } },
    { call_index: 1, action: 'read_page', ok: true, ms: 14, bytes: 678, args: { mode: 'text' } },
  ]);
  const second = buildDiagnosticTurn(2, {
    llm_ms: 45, prompt_tokens: 200, completion_tokens: 30, total_tokens: 230,
  }, [
    { call_index: 2, action: 'click', ok: true, ms: 16, bytes: 78, args: { selector: '#go' } },
  ]);
  const trace = [first, second];
  assert.deepEqual(trace.map((turn) => turn.turn), [1, 2]);
  assert.deepEqual(Object.keys(first), ['turn', 'llm_ms', 'prompt_tokens', 'completion_tokens', 'total_tokens', 'tool_calls']);
  assert.deepEqual(Object.keys(first.tool_calls[0]), ['call_index', 'action', 'ok', 'ms', 'bytes', 'args_summary']);
  assert.deepEqual(first.tool_calls.map(({ call_index, action }) => [call_index, action]), [[0, 'snapshot'], [1, 'read_page']]);
  assert.equal(classifyFirstObservationPattern(trace), 'other');
  assert.equal(classifyFirstObservationPattern([buildDiagnosticTurn(1, {}, [{
    call_index: 0, action: 'batch', ok: true, ms: 20, bytes: 100,
    args: { steps: [
      { action: 'snapshot', capture: true, args: { interactive: true } },
      { action: 'read_page', capture: true, args: { mode: 'text' } },
    ] },
  }])]), 'fused_batch');
  assert.equal(classifyFirstObservationPattern([
    buildDiagnosticTurn(1, {}, [{ call_index: 0, action: 'snapshot', ok: true, args: {} }]),
    buildDiagnosticTurn(2, {}, [{ call_index: 1, action: 'read_page', ok: true, args: {} }]),
  ]), 'separate_turns');
  assert.equal(classifyFirstObservationPattern([buildDiagnosticTurn(1, {}, [{ call_index: 0, action: 'click', ok: true, args: {} }])]), 'none');
});

test('tool argument summaries recursively whitelist batch options and redact sensitive sentinels', () => {
  const sentinels = [
    'SENSITIVE_SELECTOR_19', 'SENSITIVE_TEXT_23', 'SENSITIVE_VALUE_29',
    'https://private.invalid/secret?token=URL_SENTINEL_31', 'TAB_ID_SENTINEL_37',
    'SOURCE_SENTINEL_41', 'RETURN_SENTINEL_43', 'RAW_SELECTOR_SENTINEL_47',
  ];
  const source = 'const result = await fetch("SOURCE_SENTINEL_41");\nrequestAnimationFrame(() => document.querySelector("#x").scrollIntoView());\nnew MutationObserver(() => {}).observe(node, {});\nsetTimeout(() => {}, 1);\nfor (let i = 0; i < 1; i++) {}';
  const args = {
    selector: sentinels[0], text: sentinels[1], value: sentinels[2], url: sentinels[3], tabId: sentinels[4],
    steps: [
      { action: 'snapshot', capture: true, args: { interactive: true, viewport_only: false, max_nodes: 180, selector: sentinels[0] } },
      { action: 'read_page', capture: true, args: { mode: 'text', text: sentinels[1] } },
      { action: 'fill', capture: false, args: { selector: sentinels[0], value: sentinels[2] } },
    ],
    include_snapshot: true,
  };
  const summary = summarizeToolArgs('batch', args);
  assert.deepEqual(summary.steps.map(({ action, capture }) => [action, capture]), [
    ['snapshot', true], ['read_page', true], ['fill', false],
  ]);
  assert.equal(summary.steps[0].args_summary.interactive, true);
  assert.equal(summary.steps[0].args_summary.max_nodes, 180);
  assert.equal(summary.steps[2].args_summary.value_char_count, sentinels[2].length);

  const trace = [buildDiagnosticTurn(1, {
    llm_ms: 22, prompt_tokens: 10, completion_tokens: 5, total_tokens: 15,
  }, [
    { call_index: 0, action: 'batch', ok: true, ms: 30, bytes: 90, args },
    { call_index: 1, action: 'evaluate', ok: false, ms: 8, bytes: 50, args: { code: source, selector: sentinels[0], tabId: sentinels[4] } },
    { call_index: 2, action: 'run_script', ok: true, ms: 12, bytes: 70, args: { code: `${source}\nreturn "RETURN_SENTINEL_43"`, value: sentinels[2] } },
    { call_index: 3, action: 'other', ok: false, ms: 1, bytes: 20, args: { text: 'RAW_SELECTOR_SENTINEL_47', url: sentinels[3] } },
  ])];
  const serialized = JSON.stringify(trace);
  for (const sentinel of sentinels) assert.equal(serialized.includes(sentinel), false, sentinel);
  assert.equal(serialized.includes(source), false);
  assert.equal(serialized.includes('RETURN_SENTINEL_43'), false);
  const evaluate = trace[0].tool_calls[1].args_summary;
  assert.equal(evaluate.char_count, source.length);
  assert.equal(evaluate.line_count, 5);
  assert.equal(evaluate.has_await, true);
  assert.equal(evaluate.has_timer, true);
  assert.equal(evaluate.has_raf, true);
  assert.equal(evaluate.has_mutation_observer, true);
  assert.equal(evaluate.has_dom_query, true);
  assert.equal(evaluate.has_scroll, true);
  assert.equal(evaluate.has_loop, true);
});

function lines(phase) {
  if (phase === 3) return Array.from({ length: 10 }, (_, index) => `@e${index + 1} [button] Replaced ${index + 1}`).join('\n');
  const base = Array.from({ length: 10 }, (_, index) => `@e${index + 1} [button] Item ${index + 1}`);
  if (phase >= 1) {
    base[0] = '@e1 [button] Item 1 updated';
    base.splice(9, 1);
    base.push('@e11 [button] New small item');
  }
  if (dialogOpen) base.push('@e20 [dialog] Confirm action');
  return base.join('\n');
}

test('snapshot delta has generations and explicit initial, URL, and scroll invalidation', async () => {
  const tab = { id: 31, url: 'https://delta.test/first', title: 'Delta', active: true, windowId: 1 };
  tabs.set(tab.id, tab);
  __test.snapshotStates.delete(tab.id);
  __test.sessions.set('delta-test', { currentTabId: tab.id, groupId: null, workId: 'delta', tabs: new Map([[tab.id, { borrowed: false }]]) });
  scriptOverride = async ({ func }) => {
    if (func.name === 'pageScrollMetrics') return [{ frameId: 0, result: { scrollY, maxScrollY: 1000 } }];
    if (func.name === 'pageSnapshot') return [{ frameId: 0, result: { url: tab.url, title: tab.title, tree_text: lines(snapshotPhase), frames: [] } }];
    return [{ frameId: 0, result: { success: true, found: true } }];
  };
  try {
    const first = await __test.executeCommand('snapshot', { tabId: tab.id, delta: 'auto' }, 'delta-test');
    assert.equal(first.snapshot_mode, 'full');
    assert.equal(first.invalidate_reason, 'initial');
    assert.equal(first.snapshot_gen, 1);
    assert.match(first.tree_text, /Item 10/);

    snapshotPhase = 1;
    const second = await __test.executeCommand('snapshot', { tabId: tab.id, delta: 'auto' }, 'delta-test');
    assert.equal(second.snapshot_mode, 'delta');
    assert.equal(second.invalidate_reason, null);
    assert.equal(second.snapshot_gen, 2);
    assert.deepEqual(second.state_card, { url: tab.url, title: tab.title, snapshot_gen: 2 });
    assert.match(second.tree_text, /\+ @e11/);
    assert.match(second.tree_text, /~ @e1/);
    assert.match(second.tree_text, /- @e10/);
    assert.ok(JSON.stringify(second).length < JSON.stringify(first).length * 0.7, `${JSON.stringify(first).length} -> ${JSON.stringify(second).length}`);

    tab.url = 'https://delta.test/changed';
    const urlChanged = await __test.executeCommand('snapshot', { tabId: tab.id, delta: 'auto' }, 'delta-test');
    assert.equal(urlChanged.snapshot_mode, 'full');
    assert.equal(urlChanged.invalidate_reason, 'url_changed');
    assert.equal(urlChanged.snapshot_gen, 3);

    scrollY = 120;
    const scrolled = await __test.executeCommand('snapshot', { tabId: tab.id, delta: 'auto' }, 'delta-test');
    assert.equal(scrolled.snapshot_mode, 'full');
    assert.equal(scrolled.invalidate_reason, 'scroll_changed');
    assert.equal(scrolled.snapshot_gen, 4);

    for (const listener of debuggerEvents) listener({ tabId: tab.id }, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Continue?' });
    const dialog = await __test.executeCommand('snapshot', { tabId: tab.id, delta: 'auto' }, 'delta-test');
    assert.equal(dialog.snapshot_mode, 'full');
    assert.equal(dialog.invalidate_reason, 'dialog_opened');
    assert.equal(dialog.snapshot_gen, 5);

    const forced = await __test.executeCommand('snapshot', { tabId: tab.id, delta: false }, 'delta-test');
    assert.equal(forced.snapshot_mode, 'full');
    assert.equal(forced.invalidate_reason, 'forced_full');
    assert.equal(forced.snapshot_gen, 6);

    for (const listener of debuggerEvents) listener({ tabId: tab.id }, 'Page.javascriptDialogClosed', {});
    snapshotPhase = 3;
    const tooLarge = await __test.executeCommand('snapshot', { tabId: tab.id, delta: 'auto' }, 'delta-test');
    assert.equal(tooLarge.snapshot_mode, 'full');
    assert.equal(tooLarge.invalidate_reason, 'diff_too_large');
    assert.equal(tooLarge.snapshot_gen, 7);
  } finally {
    scriptOverride = null;
    __test.snapshotStates.delete(tab.id);
    __test.sessions.delete('delta-test');
    tabs.clear();
    snapshotPhase = 0;
    scrollY = 0;
    dialogOpen = false;
  }
});

test('stale snapshot refs return ref_stale and challenge --delta defaults to auto', async () => {
  const tab = { id: 32, url: 'https://delta.test/ref', title: 'Refs', active: true, windowId: 1 };
  tabs.set(tab.id, tab);
  __test.snapshotStates.set(tab.id, {
    snapshot_gen: 2, lastUrl: tab.url, lastLines: [], lastScrollY: 0, lastDialogOpen: false, optionsKey: 'true:false:false::400::',
  });
  __test.sessions.set('stale-ref-test', { currentTabId: tab.id, groupId: null, workId: 'stale', tabs: new Map([[tab.id, { borrowed: false }]]) });
  scriptOverride = async ({ func }) => {
    if (func.name === 'pageHasElement') return [{ frameId: 0, result: refExists }];
    return [{ frameId: 0, result: { success: true, found: true, tag: 'button' } }];
  };
  try {
    refExists = false;
    await assert.rejects(
      __test.executeCommand('click', { tabId: tab.id, selector: '@e99' }, 'stale-ref-test'),
      /ref_stale/,
    );
    await assert.rejects(
      __test.executeCommand('fill', { tabId: tab.id, selector: '@e99', value: 'x' }, 'stale-ref-test'),
      /ref_stale/,
    );
    await assert.rejects(
      __test.executeCommand('hover', { tabId: tab.id, selector: '@e99' }, 'stale-ref-test'),
      /ref_stale/,
    );
    assert.deepEqual(applySnapshotDeltaDefault('snapshot', { tabId: 32 }, true), { tabId: 32, delta: 'auto' });
    assert.deepEqual(applySnapshotDeltaDefault('click', {}, true), {});
    refExists = true;
  } finally {
    scriptOverride = null;
    __test.snapshotStates.delete(tab.id);
    __test.sessions.delete('stale-ref-test');
    tabs.clear();
  }
});

test('post-action evidence refreshes refs and reports compact changes', async () => {
  const tab = { id: 33, url: 'https://delta.test/post-action', title: 'Post action', active: true, windowId: 1 };
  tabs.set(tab.id, tab);
  __test.snapshotStates.delete(tab.id);
  __test.sessions.set('post-action-test', { currentTabId: tab.id, groupId: null, workId: 'post-action', tabs: new Map([[tab.id, { borrowed: false }]]) });
  postActionPhase = 0;
  scrollY = 0;
  scriptOverride = async ({ func }) => {
    if (func.name === 'pageScrollMetrics') return [{ frameId: 0, result: { scrollY, maxScrollY: 1000 } }];
    if (func.name === 'pageSnapshot') {
      if (failPostActionSnapshot) throw new Error('snapshot transport failed');
      const rows = ['@e1 [button] Add fields'];
      if (postActionPhase) rows.push('@e2 [textbox] First name', '@e3 [textbox] Last name');
      if (postActionPhase >= 2) rows.push('@ef4-1 [textbox] Iframe field');
      return [{ frameId: 0, result: { url: tab.url, title: tab.title, tree_text: rows.join('\n'), frames: [] } }];
    }
    if (func.name === 'pageResolveClick') {
      if (postActionPhase < 2) postActionPhase = 1;
      return [{ frameId: 0, result: { success: true, clicked: true } }];
    }
    if (func.name === 'pageHasElement') return [{ frameId: 0, result: true }];
    if (func.name === 'pageResolveFill') return [{ frameId: 0, result: { success: true, tag: 'input', valueLength: 3 } }];
    return [{ frameId: 0, result: { success: true } }];
  };
  try {
    const first = await __test.executeCommand('snapshot', { tabId: tab.id }, 'post-action-test');
    assert.equal(first.snapshot_mode, 'full');
    const clicked = await __test.executeCommand('click', { tabId: tab.id, selector: '@e1', observe_changes: true }, 'post-action-test');
    assert.deepEqual(clicked.state_changes.added, ['@e2 [textbox] First name', '@e3 [textbox] Last name']);
    assert.equal(__test.snapshotStates.get(tab.id).snapshot_gen, 2);
    const filled = await __test.executeCommand('fill', { tabId: tab.id, selector: '@e2', value: 'Ada' }, 'post-action-test');
    assert.equal(filled.success, true);
    const unchanged = await __test.executeCommand('click', { tabId: tab.id, selector: '@e1', observe_changes: true }, 'post-action-test');
    assert.deepEqual(unchanged.state_changes, { unchanged: true });
    postActionPhase = 2;
    const iframeAdded = await __test.executeCommand('click', { tabId: tab.id, selector: '@e1', observe_changes: true }, 'post-action-test');
    assert.deepEqual(iframeAdded.state_changes.added, ['@ef4-1 [textbox] Iframe field']);
    scrollY = 100;
    const scrolled = await __test.executeCommand('click', { tabId: tab.id, selector: '@e1', observe_changes: true }, 'post-action-test');
    assert.deepEqual(scrolled.state_changes, { scroll_changed: true });
    failPostActionSnapshot = true;
    const unavailable = await __test.executeCommand('click', { tabId: tab.id, selector: '@e1', observe_changes: true }, 'post-action-test');
    assert.deepEqual(unavailable.state_changes, { observation_unavailable: true, error_code: 'state_observation_failed' });
    failPostActionSnapshot = false;
    assert.equal(applyPostActionDiffDefault('click', { selector: '@e1' }, true).observe_changes, true);
    assert.deepEqual(applyPostActionDiffDefault('snapshot', { tabId: tab.id }, true), { tabId: tab.id });
    assert.deepEqual(applyPostActionDiffDefault('batch', { steps: [{ action: 'fill', args: { selector: '@e2', value: 'Ada' } }] }, true).steps[0].args, {
      selector: '@e2', value: 'Ada', observe_changes: true,
    });
    assert.equal(applyPostActionDiffDefault('fill', { selector: '@e2' }, false).observe_changes, undefined);
  } finally {
    scriptOverride = null;
    __test.snapshotStates.delete(tab.id);
    __test.sessions.delete('post-action-test');
    tabs.clear();
    postActionPhase = 0;
    scrollY = 0;
    failPostActionSnapshot = false;
  }
});

test('pruneStaleObservations retains latest full pages and preserves errors and write receipts', () => {
  const calls = [
    ['s1', 'snapshot'], ['r1', 'read_page'], ['s2', 'snapshot'], ['r2', 'read_page'],
    ['s3', 'snapshot'], ['error', 'snapshot'], ['write', 'click'],
  ];
  const messages = [];
  for (const [id, name] of calls) {
    messages.push({ role: 'assistant', tool_calls: [{ id, function: { name, arguments: '{}' } }] });
    const payload = name === 'snapshot' && id === 'error'
      ? { ok: false, error: { message: 'x'.repeat(500) } }
      : (name === 'click'
        ? { ok: true, data: { success: true, state_changes: { added: ['@e1 '.padEnd(500, 'x')] } } }
        : { ok: true, data: { tree_text: `${name}-${id} `.padEnd(1300, 'x') } });
    messages.push({ role: 'tool', tool_call_id: id, content: JSON.stringify(payload) });
  }
  const originalSize = JSON.stringify(messages).length;
  const pruned = pruneStaleObservations(messages);
  const byId = new Map(pruned.filter((message) => message.role === 'tool').map((message) => [message.tool_call_id, message]));
  for (const id of ['s1', 's2', 'r1']) assert.match(byId.get(id).content, /^\[pruned older /);
  for (const id of ['s3', 'r2', 'error', 'write']) assert.equal(byId.get(id).content, messages.find((message) => message.tool_call_id === id).content);
  assert.match(byId.get('error').content, /"ok":false/);
  assert.match(byId.get('write').content, /state_changes/);
  assert.ok(JSON.stringify(pruned).length < originalSize * 0.7, `${originalSize} -> ${JSON.stringify(pruned).length}`);
  assert.doesNotMatch(messages.find((message) => message.tool_call_id === 's1').content, /^\[pruned older /);
});
