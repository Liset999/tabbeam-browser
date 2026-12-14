import test from 'node:test';
import assert from 'node:assert/strict';
import { LEVELS } from '../scripts/challenge/server.mjs';
import {
  applyPostActionDiffDefault,
  applyScrollProgressGrace,
  applySnapshotDeltaDefault,
  SCROLL_PROGRESS_GRACE_MODE,
  classifyFirstObservationPattern,
  buildDiagnosticTurn,
  levelPrompt,
  pruneStaleObservations,
  summarizeToolArgs,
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

test('only L12 directs the agent to use same-tab snapshot frame refs instead of tab tools', () => {
  const level = 'L12_closed_shadow_nested_iframe';
  const prompt = levelPrompt(level, 1);
  assert.match(prompt, /#spa-nav-workspace.*same-tab SPA/);
  assert.match(prompt, /nested iframes.*current tab/);
  assert.match(prompt, /snapshot.*@ef<frameId>-<ref>.*directly in that frame.*#l12-code.*#l12-seal/);
  assert.match(prompt, /Do not call list_browser_tabs or attach_tab/);
  for (const { id } of LEVELS) {
    if (id !== level) assert.doesNotMatch(levelPrompt(id, 1), /same-tab SPA|@ef<frameId>-<ref>|Do not call list_browser_tabs/, id);
  }
  assert.match(levelPrompt('L1_long_form', 1), /Read the full profile brief.*DRAFT-ERR.*submit again\.$/);
  assert.match(levelPrompt('L7_new_tab', 1), /#open-detail \(opens a new tab; click returns opened_tabs.*attach_tab\(tabId\) first.*#verify-submit\.$/);
});

test('first-observation v2 is enabled by default and preserves the L12 frame instructions', async () => {
  const enabled = levelPrompt('L1_long_form', 1);
  const fusion = /one batch on the first turn with snapshot and read_page \(capture: true on both steps\)/;
  assert.match(enabled, fusion);
  assert.match(enabled, /page may contain both task constraints in text and actionable controls/);
  const previousLength = process.argv.length;
  try {
    process.argv.push('--fuse-first-observation');
    const positive = await import('../scripts/challenge/run_ai.mjs?fuse-positive');
    assert.match(positive.levelPrompt('L1_long_form', 1), fusion);
    process.argv.length = previousLength;
    process.argv.push('--no-fuse-first-observation');
    const negative = await import('../scripts/challenge/run_ai.mjs?fuse-negative');
    assert.doesNotMatch(negative.levelPrompt('L1_long_form', 1), fusion);

    const level = 'L12_closed_shadow_nested_iframe';
    assert.match(enabled, /Avoid calling snapshot and then read_page on separate turns/);
    assert.match(enabled, /requirements and target are already clear from context.*only one kind of information, call that tool alone/);
    const levelBaseline = levelPrompt(level, 1);
    assert.match(levelBaseline, /same-tab SPA.*@ef<frameId>-<ref>/);
    assert.equal(positive.levelPrompt(level, 1).split('\n\nTask ')[1], levelBaseline.split('\n\nTask ')[1]);

    process.argv.length = previousLength;
    process.argv.push('--no-batch');
    const noBatch = await import('../scripts/challenge/run_ai.mjs?noBatch');
    assert.doesNotMatch(noBatch.levelPrompt('L1_long_form', 1), fusion);
    assert.doesNotMatch(noBatch.levelPrompt('L1_long_form', 1), /Work in stages|6 steps per batch/);
  } finally {
    process.argv.length = previousLength;
  }
});

test('bounded batches are enabled by default and change only the L1 form task, not global guidance', async () => {
  const level = 'L1_long_form';
  const baseline = levelPrompt(level, 1);
  assert.match(baseline, /Work in stages|6 steps per batch/);
  const previousLength = process.argv.length;
  try {
    process.argv.push('--l1-bounded-batch');
    const positive = await import('../scripts/challenge/run_ai.mjs?l1-positive');
    const prompt = positive.levelPrompt(level, 1);
    assert.equal(prompt.split('\n\nTask ')[0], baseline.split('\n\nTask ')[0]);
    assert.match(prompt, /maximum of 6 steps per batch/);
    assert.match(prompt, /Do not put the entire form and multiple clicks in one batch/);
    assert.match(prompt, /1\) Fill the visible fields.*2\) Select enterprise.*check need_invoice.*3\) Read the newly visible fields, then fill them/);
    assert.match(prompt, /4\) Submit first.*DRAFT-ERR.*read the validation error.*5\) Correct coupon_code.*submit again/);
    for (const { id } of LEVELS) {
      if (id !== level) assert.equal(positive.levelPrompt(id, 1), levelPrompt(id, 1), id);
    }
    process.argv.length = previousLength;
    process.argv.push('--no-l1-bounded-batch');
    const negative = await import('../scripts/challenge/run_ai.mjs?l1-negative');
    assert.doesNotMatch(negative.levelPrompt(level, 1), /Work in stages|6 steps per batch/);
  } finally {
    process.argv.length = previousLength;
  }
});

test('feature switches reject positive and negative conflicts', async () => {
  const previousLength = process.argv.length;
  try {
    process.argv.push('--fuse-first-observation', '--no-fuse-first-observation');
    await assert.rejects(
      import('../scripts/challenge/run_ai.mjs?fuse-conflict'),
      /Cannot combine --fuse-first-observation and --no-fuse-first-observation/,
    );
    process.argv.length = previousLength;
    process.argv.push('--l1-bounded-batch', '--no-l1-bounded-batch');
    await assert.rejects(
      import('../scripts/challenge/run_ai.mjs?l1-conflict'),
      /Cannot combine --l1-bounded-batch and --no-l1-bounded-batch/,
    );
  } finally {
    process.argv.length = previousLength;
  }
});

test('scroll progress grace distinguishes native defaults, disabled on all levels and forced on L4', async () => {
  const level = 'L4_async_lazy';
  const direct = { until_selector: '#target', max_scrolls: 12 };
  const batch = { steps: [
    { action: 'scroll', args: direct, capture: true },
    { action: 'scroll', args: { to: 'bottom' } },
    { action: 'wait', args: { text: 'ready' } },
    { action: 'scroll', args: { until_text: 'loaded' } },
  ] };
  assert.equal(applyScrollProgressGrace(level, 'scroll', direct), direct);
  assert.equal(applyScrollProgressGrace(level, 'batch', batch), batch);
  assert.equal(SCROLL_PROGRESS_GRACE_MODE, 'default');
  assert.deepEqual(applyScrollProgressGrace(level, 'scroll', { ...direct, stall_grace_ms: 0 }), direct);
  const checkTrace = (apply, levelId, expected) => {
    const single = apply(levelId, 'scroll', direct);
    const multi = apply(levelId, 'batch', batch);
    assert.deepEqual(multi.steps.slice(1, 3), batch.steps.slice(1, 3));
    for (const args of [single, multi.steps[0].args, multi.steps[3].args]) {
      assert.equal(Object.hasOwn(args, 'stall_grace_ms'), expected !== null);
      assert.equal(args.stall_grace_ms ?? null, expected);
    }
    const trace = buildDiagnosticTurn(1, {}, [
      { action: 'scroll', args: single }, { action: 'batch', args: multi },
    ]);
    const [singleCall, batchCall] = trace.tool_calls;
    assert.equal(singleCall.args_summary.stall_grace_ms, expected);
    assert.equal(singleCall.result_summary.stall_grace_ms, expected);
    assert.equal(batchCall.args_summary.steps[3].args_summary.stall_grace_ms, expected);
    assert.deepEqual(batchCall.result_summary.steps.map((step) => step.stall_grace_ms), [expected, null, expected]);
    assert.doesNotMatch(JSON.stringify(trace), /#target|loaded/);
  };
  checkTrace(applyScrollProgressGrace, level, null);
  const previousLength = process.argv.length;
  process.argv.push('--scroll-progress-grace');
  try {
    const runner = await import('../scripts/challenge/run_ai.mjs?scrollProgressGrace');
    const apply = runner.applyScrollProgressGrace;
    assert.equal(runner.SCROLL_PROGRESS_GRACE_MODE, 'forced');
    checkTrace(apply, level, 1000);
    assert.equal(runner.levelPrompt(level, 1), levelPrompt(level, 1));
    assert.deepEqual(apply(level, 'scroll', direct), { ...direct, stall_grace_ms: 1000 });
    assert.equal(apply(level, 'scroll', batch.steps[1].args), batch.steps[1].args);
    assert.equal(apply('L1_long_form', 'batch', batch), batch);
    assert.equal(apply('L1_long_form', 'scroll', direct), direct);
    const updated = apply(level, 'batch', batch);
    assert.deepEqual(updated.steps[0], { action: 'scroll', capture: true, args: { ...direct, stall_grace_ms: 1000 } });
    assert.deepEqual(updated.steps.slice(1, 3), batch.steps.slice(1, 3));
    assert.deepEqual(updated.steps[3].args, { until_text: 'loaded', stall_grace_ms: 1000 });
    assert.equal(direct.stall_grace_ms, undefined);
    assert.equal(batch.steps[3].args.stall_grace_ms, undefined);
    process.argv[previousLength] = '--no-scroll-progress-grace';
    const disabled = await import('../scripts/challenge/run_ai.mjs?noScrollProgressGrace');
    assert.equal(disabled.SCROLL_PROGRESS_GRACE_MODE, 'disabled');
    assert.equal(disabled.levelPrompt(level, 1), levelPrompt(level, 1));
    checkTrace(disabled.applyScrollProgressGrace, level, 0);
    checkTrace(disabled.applyScrollProgressGrace, 'L1_long_form', 0);
  } finally {
    process.argv.length = previousLength;
  }
});

test('scroll diagnostics whitelist direct, captured, last and return_mode=all results by step index', () => {
  const sensitive = {
    selector: '#SENTINEL_SELECTOR', url: 'https://SENTINEL_URL.invalid', tabId: 'SENTINEL_TAB',
    code: 'SENTINEL_CODE', text: 'SENTINEL_TEXT', observation: { body: 'SENTINEL_BODY' },
  };
  const args = { until_selector: sensitive.selector, stall_grace_ms: 1000 };
  const matched = { success: true, matched: true, stalled: false, scrolls: 5 };
  const stalled = { success: false, matched: false, stalled: true, scrolls: 3 };
  const steps = [
    { action: 'scroll', args, capture: true },
    { action: 'evaluate', args: { code: sensitive.code }, capture: true },
    { action: 'scroll', args: { until_text: sensitive.text } },
  ];
  const captured = [
    { index: 1, action: 'evaluate', data: sensitive },
    { index: 0, action: 'scroll', data: { ...sensitive, ...matched } },
  ];
  const trace = buildDiagnosticTurn(1, {}, [
    { action: 'scroll', args, result: { ...sensitive, ...matched } },
    { action: 'batch', args: { steps }, result: { captured, last: { ...sensitive, ...stalled } } },
    { action: 'batch', args: { steps, return_mode: 'all' }, result: { steps: [
      ...captured, { index: 2, action: 'scroll', data: { ...sensitive, ...stalled } },
    ] } },
    { action: 'scroll', args: {}, result: { success: sensitive.text, matched: sensitive.url, scrolls: sensitive.tabId } },
  ]);
  const [direct, batch, all, malformed] = trace.tool_calls;
  assert.deepEqual(direct.result_summary, { ...matched, stall_grace_ms: 1000 });
  assert.equal(batch.args_summary.steps[0].args_summary.stall_grace_ms, 1000);
  assert.deepEqual(batch.result_summary.steps, [
    { index: 0, action: 'scroll', ...matched, stall_grace_ms: 1000 },
    { index: 2, action: 'scroll', ...stalled, stall_grace_ms: null },
  ]);
  assert.deepEqual(all.result_summary, batch.result_summary);
  assert.equal(malformed.result_summary.scrolls, null);
  assert.doesNotMatch(JSON.stringify(trace), /SENTINEL/);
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
