import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeAbReceipts } from '../scripts/challenge/summarize_ab.mjs';

function fixtures() {
  return ['A1', 'B1', 'A2', 'B2', 'A3', 'B3'].map((label) => {
    const isA = label.startsWith('A');
    const levels = Array.from({ length: 8 }, (_, index) => ({ id: `L${index + 1}_demo` }));
    const raw_runs = Object.fromEntries(levels.map(({ id }, index) => {
      const number = (Number(label[1]) - 1) * 8 + index + 1;
      const passed = isA ? number !== 1 && number !== 24 : number !== 10;
      return [id, [{
        levelId: id, passed, stop_reason: passed ? 'server_passed' : 'max_turns',
        total_tokens: isA ? number : number * 2 + 5,
        llm_turns: isA ? 2 : 3, wall_ms: isA ? number + 0.123 : number * 2 + 0.567,
        calls: [], failed_calls: [],
      }]];
    }));
    return { label, receipt: {
      env: { rounds: 1, llm_model: 'model', chrome: 'Chrome 158', extension_version: '1.5.0', os: 'Darwin' },
      levels: isA ? levels : levels.reverse(), raw_runs,
      cleanup_check: { leaked_before_sweep: 0, remaining_after_sweep: 0 },
    } };
  });
}

test('accepts exactly A1/B1 through A3/B3, one round per receipt', () => {
  const entries = fixtures();
  assert.throws(() => summarizeAbReceipts(entries.slice(1)), /Missing run A1/);
  assert.throws(() => summarizeAbReceipts([...entries, entries[1]]), /Duplicate run B1/);
  assert.throws(() => summarizeAbReceipts([{ label: 'B4' }, ...entries]), /Invalid run label/);
  entries[2].receipt.env.rounds = 2;
  assert.throws(() => summarizeAbReceipts(entries), /A2.*one round/);
});

test('rejects missing or inconsistent metadata, levels, raw samples and invalid measurements', () => {
  for (const field of ['llm_model', 'chrome', 'extension_version', 'os']) {
    const entries = fixtures();
    entries[3].receipt.env[field] = 'different';
    assert.throws(() => summarizeAbReceipts(entries), new RegExp(`B2.*${field}`));
    delete entries[0].receipt.env[field];
    assert.throws(() => summarizeAbReceipts(entries), new RegExp(`A1.*${field}`));
  }
  for (const [mutate, expected] of [
    [(receipt) => receipt.levels.pop(), /levels differ/],
    [(receipt) => { receipt.levels[0].id = receipt.levels[1].id; }, /duplicate level/],
    [(receipt) => { delete receipt.raw_runs.L1_demo; }, /raw_runs/],
    [(receipt) => receipt.raw_runs.L1_demo.pop(), /L1_demo.*raw_runs/],
    [(receipt) => { receipt.raw_runs.L1_demo[0].levelId = 'L2_demo'; }, /L1_demo.*raw_runs/],
    [(receipt) => { receipt.raw_runs.L1_demo[0].wall_ms = null; }, /L1_demo.*metrics/],
    [(receipt) => { receipt.raw_runs.L1_demo[0].total_tokens = '100'; }, /L1_demo.*metrics/],
    [(receipt) => { delete receipt.cleanup_check; }, /cleanup_check/],
  ]) {
    const entries = fixtures();
    mutate(entries[4].receipt);
    assert.throws(() => summarizeAbReceipts(entries), expected);
  }
});

test('pairs by label and level rather than input order, retaining exact nearest-rank p95 and ratios', () => {
  const entries = fixtures();
  const summary = summarizeAbReceipts(entries.reverse());
  assert.equal(summary.groups.A.pass, 22);
  assert.equal(summary.groups.B.pass, 23);
  assert.equal(summary.groups.B.total, 24);
  const all = summary.all_samples;
  assert.equal(all.pairs, 24);
  assert.deepEqual(all.A, { tokens: 300, turns: 48, p95_wall_ms: 23.123 });
  assert.deepEqual(all.B, { tokens: 720, turns: 72, p95_wall_ms: 46.567 });
  assert.deepEqual(all.b_over_a, { tokens: 2.4, turns: 1.5, p95_wall_ms: 46.567 / 23.123 });
  const paired = summary.paired_both_pass;
  assert.equal(paired.pairs, 21);
  assert.deepEqual(paired.A, { tokens: 265, turns: 42, p95_wall_ms: 22.123 });
  assert.deepEqual(paired.B, { tokens: 635, turns: 63, p95_wall_ms: 44.567 });
  assert.equal(paired.b_over_a.tokens, 635 / 265);
  assert.equal(paired.tokens_b_over_a_pct, 239.62);
  assert.equal(paired.b_over_a.p95_wall_ms, 44.567 / 22.123);
});

test('reports named failures, nested scroll use and timeout counts without copying private fields', () => {
  const entries = fixtures();
  const first = entries[0].receipt;
  first.cleanup_check = { leaked_before_sweep: 3, remaining_after_sweep: 1 };
  const failure = first.raw_runs.L1_demo[0];
  failure.final_text = 'SENTINEL_FINAL';
  failure.calls = [{ action: 'evaluate', args: { tabId: 'SENTINEL_TAB', code: 'SENTINEL_CODE' }, data: 'SENTINEL_PAGE' }];
  failure.turns = [{ tool_calls: [{ result: 'SENTINEL_RETURN' }] }];
  failure.failed_calls = [{ action: 'evaluate', error: JSON.stringify({ message: 'Failed to fetch https://SENTINEL.invalid/' }) }];
  first.raw_runs.L2_demo[0].failed_calls = [
    { action: 'evaluate', error: 'Client timeout after 12000ms (evaluate)' },
    { action: 'click', error: 'timed out' },
  ];
  const last = entries[4].receipt.raw_runs.L8_demo[0];
  last.calls = [{ action: 'batch', steps: ['wait', 'scroll'] }];
  last.failed_calls = [{ action: 'evaluate', error: 'Command timed out: SENTINEL' }, { action: 'SENTINEL_TOOL', error: 'SENTINEL' }];
  entries[3].receipt.raw_runs.L2_demo[0].calls = [{ action: 'scroll' }];
  const summary = summarizeAbReceipts(entries);
  const { A, B } = summary.groups;
  assert.equal(A.leaks, 1);
  assert.equal(A.leaked_before_sweep, 3);
  assert.equal(A.max_turns, 2);
  assert.equal(A.eval_timeouts, 2);
  assert.deepEqual(A.failures[0], {
    run: 'A1', level: 'L1_demo', stop_reason: 'max_turns', used_scroll: false, used_batch: false,
    failed_tools: [{ action: 'evaluate', category: 'network' }],
  });
  assert.equal(A.failures[1].used_scroll, true);
  assert.equal(A.failures[1].used_batch, true);
  assert.equal(A.failures[1].failed_tools[0].category, 'timeout');
  assert.equal(B.failures[0].used_scroll, true);
  assert.equal(B.failures[0].used_batch, false);
  assert.doesNotMatch(JSON.stringify(summary), /SENTINEL|unknown|final_text|tabId|https?:\/\//);
});

test('no passing pairs produces null p95 and ratios, not invented measurements', () => {
  const entries = fixtures();
  for (const { receipt } of entries) {
    for (const [sample] of Object.values(receipt.raw_runs)) sample.passed = false;
  }
  const paired = summarizeAbReceipts(entries).paired_both_pass;
  assert.equal(paired.pairs, 0);
  assert.equal(paired.A.p95_wall_ms, null);
  assert.equal(paired.b_over_a.tokens, null);
  assert.equal(paired.tokens_b_over_a_pct, null);
});
