#!/usr/bin/env node
// Aggregates scripted (Scheme A) + AI-driven (Scheme B) challenge JSON results across all 4 browser tools
// into docs/assets/challenge-matrix.json and docs/assets/challenge-matrix.md.
import fs from 'node:fs';
import path from 'node:path';
import { LEVELS } from './server.mjs';

const ASSETS_DIR = path.resolve('docs/assets');

const SCRIPTED_FILES = [
  { tool: 'tabbeam-browser', label: 'Tabbeam Browser', file: 'challenge-scripted-tabbeam.json' },
  { tool: 'chrome-devtools-mcp', label: 'Chrome DevTools MCP', file: 'challenge-scripted-cdp-mcp.json' },
  { tool: 'ego-browser', label: 'ego-browser', file: 'challenge-scripted-ego.json' },
  { tool: 'playwright', label: 'Playwright', file: 'challenge-scripted-playwright.json' },
];

const AI_FILES = [
  { tool: 'tabbeam-browser', label: 'Tabbeam Browser', file: 'challenge-ai-tabbeam-deepseek.json' },
  { tool: 'chrome-devtools-mcp', label: 'Chrome DevTools MCP', file: 'challenge-ai-cdp-mcp-deepseek.json' },
  { tool: 'ego-browser', label: 'ego-browser', file: 'challenge-ai-ego-deepseek.json' },
  { tool: 'playwright', label: 'Playwright', file: 'challenge-ai-playwright-deepseek.json' },
];

function loadJson(file) {
  const p = path.join(ASSETS_DIR, file);
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function sumField(levels, field, fallbackField = null) {
  return levels.reduce((acc, l) => acc + (Number(l[field] ?? (fallbackField ? l[fallbackField] : 0)) || 0), 0);
}

function summarizeRun(meta, data, isAi) {
  if (!data) return null;
  const levels = data.levels || [];
  const passAll = data.totals?.levels_passed_all_rounds ?? levels.filter((l) => l.pass_count === l.rounds).length;
  const passAny = data.totals?.levels_any_pass ?? levels.filter((l) => l.pass_count > 0).length;
  const totalWallMs = +sumField(levels, 'median_wall_ms').toFixed(1);
  const totalCalls = Math.round(sumField(levels, 'median_calls'));
  const totalBytes = Math.round(sumField(levels, isAi ? 'median_tool_bytes' : 'median_bytes', 'median_bytes'));
  const totalEstTokens = Math.round(totalBytes / 4);
  const totalLlmTokens = isAi ? Math.round(sumField(levels, 'median_total_tokens')) : null;
  const totalLlmTurns = isAi ? Math.round(sumField(levels, 'median_llm_turns')) : null;

  return {
    tool: meta.tool,
    label: meta.label,
    env: data.env,
    passed_levels: passAll,
    any_pass_levels: passAny,
    total_levels: levels.length,
    pass_rate: +(passAll / Math.max(1, levels.length)).toFixed(3),
    sum_median_wall_ms: totalWallMs,
    sum_median_calls: totalCalls,
    sum_median_bytes: totalBytes,
    sum_est_tool_tokens: totalEstTokens,
    ...(isAi ? { sum_llm_turns: totalLlmTurns, sum_llm_total_tokens: totalLlmTokens } : {}),
    cleanup_check: data.cleanup_check || {},
    levels: Object.fromEntries(levels.map((l) => [l.id, l])),
  };
}

function fmtNum(v) {
  return v == null ? '—' : Number(v).toLocaleString('en-US');
}

function buildMarkdown(matrix) {
  const lines = [];
  lines.push('# Browser Capability Challenge Matrix (L1–L8, 12 Sub-Levels)');
  lines.push('');
  lines.push(`Generated: ${matrix.generated_at}`);
  lines.push('');
  lines.push('All 4 tools ran against the identical local HTTP challenge server and server-side grader (`scripts/challenge/server.mjs`, 12 sub-levels across L1–L8).');
  lines.push('');

  lines.push('## 1. Scheme A — Scripted Mode Summary (3 Rounds, Median per Level)');
  lines.push('');
  lines.push('| Tool | Passed | Pass Rate | Sum Wall Time (ms) | Total Tool Calls | Tool Payload (Bytes) | Est. Payload Tokens | Cleanup Status |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
  for (const r of matrix.scripted.tools) {
    if (!r) continue;
    lines.push(`| ${r.label} | ${r.passed_levels}/${r.total_levels} | ${(r.pass_rate * 100).toFixed(1)}% | ${fmtNum(r.sum_median_wall_ms)} | ${fmtNum(r.sum_median_calls)} | ${fmtNum(r.sum_median_bytes)} | ${fmtNum(r.sum_est_tool_tokens)} | \`${JSON.stringify(r.cleanup_check)}\` |`);
  }
  lines.push('');

  lines.push('### Scheme A — Per-Level Breakdown (Pass / Median Wall ms / Payload Bytes)');
  lines.push('');
  lines.push('| Level | Title | Tabbeam Browser | Chrome DevTools MCP | ego-browser | Playwright |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const lvl of LEVELS) {
    const cells = matrix.scripted.tools.map((t) => {
      const l = t?.levels?.[lvl.id];
      if (!l) return 'N/A';
      const mark = l.pass_count === l.rounds ? 'PASS' : `FAIL(${l.pass_count}/${l.rounds})`;
      return `${mark} (${l.median_wall_ms}ms, ${fmtNum(l.median_bytes)}B)`;
    });
    lines.push(`| \`${lvl.id}\` | ${lvl.title} | ${cells.join(' | ')} |`);
  }
  lines.push('');

  lines.push('## 2. Scheme B — AI-Driven Mode Summary (`qy-ai/qy-deepseek-flash`, 1 Round)');
  lines.push('');
  lines.push('| Tool | Passed | Pass Rate | Sum Wall Time (ms) | LLM Turns | Tool Calls | Tool Payload (Bytes) | LLM Total Tokens | Cleanup Status |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
  for (const r of matrix.ai_driven.tools) {
    if (!r) continue;
    lines.push(`| ${r.label} | ${r.passed_levels}/${r.total_levels} | ${(r.pass_rate * 100).toFixed(1)}% | ${fmtNum(r.sum_median_wall_ms)} | ${fmtNum(r.sum_llm_turns)} | ${fmtNum(r.sum_median_calls)} | ${fmtNum(r.sum_median_bytes)} | ${fmtNum(r.sum_llm_total_tokens)} | \`${JSON.stringify(r.cleanup_check)}\` |`);
  }
  lines.push('');

  lines.push('### Scheme B — Per-Level Breakdown (Pass / Wall ms / Turns / LLM Tokens)');
  lines.push('');
  lines.push('| Level | Title | Tabbeam Browser | Chrome DevTools MCP | ego-browser | Playwright |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const lvl of LEVELS) {
    const cells = matrix.ai_driven.tools.map((t) => {
      const l = t?.levels?.[lvl.id];
      if (!l) return 'N/A';
      const mark = l.pass_count === l.rounds ? 'PASS' : 'FAIL';
      return `${mark} (${l.median_wall_ms}ms, ${l.median_llm_turns}t, ${fmtNum(l.median_total_tokens)} tok)`;
    });
    lines.push(`| \`${lvl.id}\` | ${lvl.title} | ${cells.join(' | ')} |`);
  }
  lines.push('');

  return lines.join('\n') + '\n';
}

function main() {
  const scriptedTools = SCRIPTED_FILES.map((m) => summarizeRun(m, loadJson(m.file), false)).filter(Boolean);
  const aiTools = AI_FILES.map((m) => summarizeRun(m, loadJson(m.file), true)).filter(Boolean);

  const matrix = {
    generated_at: new Date().toISOString(),
    levels: LEVELS,
    scripted: { tools: scriptedTools },
    ai_driven: { tools: aiTools },
  };

  const jsonOut = path.join(ASSETS_DIR, 'challenge-matrix.json');
  const mdOut = path.join(ASSETS_DIR, 'challenge-matrix.md');
  fs.writeFileSync(jsonOut, JSON.stringify(matrix, null, 2) + '\n');
  fs.writeFileSync(mdOut, buildMarkdown(matrix));

  console.log(`Saved ${jsonOut} and ${mdOut}`);
  console.log('\nScripted summary:');
  for (const t of scriptedTools) {
    console.log(`  ${t.label.padEnd(22)} ${t.passed_levels}/${t.total_levels} | wall=${t.sum_median_wall_ms}ms | calls=${t.sum_median_calls} | bytes=${t.sum_median_bytes}`);
  }
  console.log('\nAI-driven summary:');
  for (const t of aiTools) {
    console.log(`  ${t.label.padEnd(22)} ${t.passed_levels}/${t.total_levels} | wall=${t.sum_median_wall_ms}ms | turns=${t.sum_llm_turns} | calls=${t.sum_median_calls} | llm_tok=${t.sum_llm_total_tokens}`);
  }
}

main();
