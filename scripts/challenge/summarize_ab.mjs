#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const LABELS = ['A1', 'B1', 'A2', 'B2', 'A3', 'B3'];
const ENV_FIELDS = ['llm_model', 'chrome', 'extension_version', 'os'];
const TOOLS = new Set([
  'navigate', 'snapshot', 'read_page', 'find', 'fill', 'fill_form', 'click', 'hover', 'drag',
  'wait_for_download', 'handle_dialog', 'wait', 'scroll', 'evaluate', 'upload', 'list_browser_tabs',
  'attach_tab', 'send_keys', 'batch', 'run_script',
]);
const STOP_REASONS = new Set(['navigate_failed', 'llm_error', 'empty_choice', 'completed', 'server_passed', 'max_turns']);

function indexRuns(entries) {
  const runs = new Map();
  for (const entry of entries) {
    if (!LABELS.includes(entry.label)) throw new Error('Invalid run label: expected A1/B1, A2/B2 or A3/B3');
    if (runs.has(entry.label)) throw new Error(`Duplicate run ${entry.label}`);
    runs.set(entry.label, entry);
  }
  for (const label of LABELS) {
    if (!runs.has(label)) throw new Error(`Missing run ${label}`);
  }
  return runs;
}

function validateReceipt(label, receipt, baseline) {
  for (const field of ENV_FIELDS) {
    const value = receipt?.env?.[field];
    if (typeof value !== 'string' || !value.trim() || value === 'unknown') throw new Error(`${label}: missing env.${field}`);
    if (value !== baseline.env[field]) throw new Error(`${label}: env.${field} differs from A1`);
  }
  if (receipt.env.rounds !== 1) throw new Error(`${label}: expected one round per receipt`);
  const levels = receipt.levels;
  if (!Array.isArray(levels) || !levels.length) throw new Error(`${label}: missing levels`);
  const ids = new Set(levels.map((level) => level?.id));
  if (ids.size !== levels.length || [...ids].some((id) => typeof id !== 'string' || !/^L\d+[a-z]?(?:_[a-zA-Z0-9]+)*$/.test(id))) {
    throw new Error(`${label}: invalid or duplicate level id`);
  }
  if (ids.size !== baseline.levels.length || baseline.levels.some(({ id }) => !ids.has(id))) {
    throw new Error(`${label}: levels differ from A1`);
  }
  if (Object.keys(receipt.raw_runs ?? {}).length !== ids.size) throw new Error(`${label}: raw_runs do not match levels`);
  for (const id of ids) {
    const samples = receipt.raw_runs[id];
    if (!Array.isArray(samples) || samples.length !== 1 || samples[0]?.levelId !== id) {
      throw new Error(`${label}/${id}: expected one matching raw_runs sample`);
    }
    const sample = samples[0];
    if (typeof sample.passed !== 'boolean' || !Array.isArray(sample.calls) || !Array.isArray(sample.failed_calls)
      || !Number.isSafeInteger(sample.total_tokens) || sample.total_tokens < 0
      || !Number.isSafeInteger(sample.llm_turns) || sample.llm_turns < 0
      || !Number.isFinite(sample.wall_ms) || sample.wall_ms < 0) {
      throw new Error(`${label}/${id}: invalid sample metrics or calls`);
    }
  }
  for (const field of ['leaked_before_sweep', 'remaining_after_sweep']) {
    const count = receipt.cleanup_check?.[field];
    if (!Number.isSafeInteger(count) || count < 0) throw new Error(`${label}: invalid cleanup_check.${field}`);
  }
}

function errorCategory(error) {
  const text = typeof error === 'string' ? error : `${error?.code} ${error?.message}`;
  if (/timeout|timed[ _-]?out/i.test(text)) return 'timeout';
  if (/failed to fetch|network error|net::/i.test(text)) return 'network';
  if (/not found|no such element/i.test(text)) return 'not_found';
  if (/covered by|occluded/i.test(text)) return 'occluded';
  if (/policy|forbidden|denied/i.test(text)) return 'denied';
  return 'other';
}

function summarizeGroup(samples, receipts) {
  const failures = [];
  const patterns = { fused_batch: 0, separate_turns: 0, snapshot_only: 0, read_page_only: 0, none: 0, other: 0 };
  let evalTimeouts = 0;
  for (const { label, sample } of samples) {
    const pattern = sample.first_observation_pattern;
    if (typeof pattern === 'string' && Object.hasOwn(patterns, pattern)) patterns[pattern]++;
    else patterns.other++;
    const failedTools = sample.failed_calls.map(({ action, error }) => ({
      action: TOOLS.has(action) ? action : 'other', category: errorCategory(error),
    }));
    evalTimeouts += failedTools.filter((tool) => tool.action === 'evaluate' && tool.category === 'timeout').length;
    if (sample.passed) continue;
    failures.push({
      run: label,
      level: sample.levelId,
      stop_reason: STOP_REASONS.has(sample.stop_reason) ? sample.stop_reason : 'other',
      used_scroll: sample.calls.some((call) => call.action === 'scroll' || (call.action === 'batch' && call.steps?.includes('scroll'))),
      used_batch: sample.calls.some((call) => call.action === 'batch'),
      failed_tools: failedTools,
    });
  }
  return {
    pass: samples.length - failures.length, total: samples.length,
    leaks: receipts.reduce((total, receipt) => total + receipt.cleanup_check.remaining_after_sweep, 0),
    leaked_before_sweep: receipts.reduce((total, receipt) => total + receipt.cleanup_check.leaked_before_sweep, 0),
    eval_timeouts: evalTimeouts,
    max_turns: samples.filter(({ sample }) => sample.stop_reason === 'max_turns').length,
    first_observation_pattern_counts: patterns,
    failures,
  };
}

function efficiency(samples) {
  const times = samples.map(({ sample }) => sample.wall_ms).sort((left, right) => left - right);
  return {
    tokens: samples.reduce((total, { sample }) => total + sample.total_tokens, 0),
    turns: samples.reduce((total, { sample }) => total + sample.llm_turns, 0),
    p95_wall_ms: times[Math.ceil(times.length * 0.95) - 1] ?? null,
  };
}

function compare(pairs) {
  const groupA = efficiency(pairs.map((pair) => pair.A));
  const groupB = efficiency(pairs.map((pair) => pair.B));
  const ratios = Object.fromEntries(Object.keys(groupA).map((metric) => [
    metric, groupA[metric] > 0 ? groupB[metric] / groupA[metric] : null,
  ]));
  return {
    pairs: pairs.length, A: groupA, B: groupB, b_over_a: ratios,
    tokens_b_over_a_pct: ratios.tokens === null ? null : Number((ratios.tokens * 100).toFixed(2)),
  };
}

export function summarizeAbReceipts(entries) {
  const runs = indexRuns(entries);
  const baseline = runs.get('A1').receipt;
  for (const label of LABELS) validateReceipt(label, runs.get(label).receipt, baseline);
  const pairs = [];
  for (const round of [1, 2, 3]) {
    for (const { id } of baseline.levels) {
      const entry = (label) => ({ label, sample: runs.get(label).receipt.raw_runs[id][0] });
      pairs.push({ A: entry(`A${round}`), B: entry(`B${round}`) });
    }
  }
  const group = (side) => summarizeGroup(pairs.map((pair) => pair[side]),
    LABELS.filter((label) => label.startsWith(side)).map((label) => runs.get(label).receipt));
  const groups = { A: group('A'), B: group('B') };
  const separateA = groups.A.first_observation_pattern_counts.separate_turns;
  const separateB = groups.B.first_observation_pattern_counts.separate_turns;
  const maxAllowedB = Math.floor(separateA * 0.20);
  return {
    groups,
    separate_turns: {
      A_separate_turns: separateA, B_separate_turns: separateB,
      max_allowed_b: maxAllowedB, passed: separateB <= maxAllowedB,
    },
    all_samples: compare(pairs),
    paired_both_pass: compare(pairs.filter((pair) => pair.A.sample.passed && pair.B.sample.passed)),
  };
}

async function main() {
  const { values } = parseArgs({ options: { run: { type: 'string', multiple: true }, out: { type: 'string' } } });
  const inputs = (values.run ?? []).map((value) => {
    const separator = value.indexOf('=');
    if (separator < 1 || separator === value.length - 1) throw new Error('Expected --run LABEL=PATH');
    return { label: value.slice(0, separator), path: value.slice(separator + 1) };
  });
  indexRuns(inputs);
  const entries = await Promise.all(inputs.map(async ({ label, path }) => {
    const text = await readFile(path, 'utf8');
    try { return { label, receipt: JSON.parse(text) }; }
    catch { throw new Error(`${label}: invalid JSON receipt`); }
  }));
  const json = JSON.stringify(summarizeAbReceipts(entries), null, 2) + '\n';
  if (values.out) await writeFile(values.out, json);
  process.stdout.write(json);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
