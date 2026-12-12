#!/usr/bin/env node
// Aggregates v1.4.2 -> v1.4.6 Tabbeam evolution, 7-tool L1-L13 (17-level) scoreboard,
// and AI Cursor OFF vs ON (Background & Foreground + Sound) benchmark into:
// docs/assets/challenge-v1.4.6-matrix.json and docs/assets/challenge-v1.4.6-matrix.md.
import fs from 'node:fs';
import path from 'node:path';

const ASSETS = path.resolve('docs/assets');

function loadJson(file) {
  const full = path.join(ASSETS, file);
  if (!fs.existsSync(full)) return null;
  return JSON.parse(fs.readFileSync(full, 'utf8'));
}

function mergeLevels(baseData, extraData) {
  if (!baseData && !extraData) return null;
  const map = new Map();
  for (const l of (baseData?.levels || [])) map.set(l.id, l);
  for (const l of (extraData?.levels || [])) map.set(l.id, l);
  return {
    ...(baseData || extraData),
    levels: Array.from(map.values()),
    cleanup_check: extraData?.cleanup_check || baseData?.cleanup_check || null,
  };
}

function num(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function summarizeSet(data, levelIds) {
  if (!data) return null;
  const byId = new Map((data.levels || []).map((l) => [l.id, l]));
  let passedAll = 0;
  let anyPass = 0;
  let sumWallMs = 0;
  let sumBytes = 0;
  let sumCalls = 0;
  let sumTokens = 0;
  let sumTurns = 0;
  for (const id of levelIds) {
    const l = byId.get(id);
    if (!l) continue;
    if (l.pass_count === l.rounds && l.rounds > 0) passedAll += 1;
    if (l.pass_count > 0) anyPass += 1;
    sumWallMs += num(l.median_wall_ms);
    sumBytes += num(l.median_bytes);
    sumCalls += num(l.median_calls);
    sumTokens += num(l.median_total_tokens);
    sumTurns += num(l.median_llm_turns);
  }
  return {
    tested: levelIds.filter((id) => byId.has(id)).length,
    passed_all_rounds: passedAll,
    any_pass: anyPass,
    sum_wall_ms: +sumWallMs.toFixed(1),
    sum_bytes: Math.round(sumBytes),
    sum_calls: Math.round(sumCalls),
    sum_tokens: Math.round(sumTokens),
    sum_turns: Math.round(sumTurns),
  };
}

function pctDelta(before, after) {
  if (!before || !Number.isFinite(before) || !Number.isFinite(after)) return 'n/a';
  const d = ((after - before) / before) * 100;
  return `${d > 0 ? '+' : ''}${d.toFixed(1)}%`;
}

function main() {
  const tb142Sc = loadJson('challenge-scripted-tabbeam.json');
  const tb142Ai = loadJson('challenge-ai-tabbeam-deepseek.json');
  const tb143Sc = loadJson('challenge-scripted-tabbeam-v1.4.3.json');
  const tb143Ai = loadJson('challenge-ai-tabbeam-deepseek-v1.4.3.json');
  const tb144Sc = loadJson('challenge-scripted-tabbeam-v1.4.4.json');
  const tb144Ai = loadJson('challenge-ai-tabbeam-deepseek-v1.4.4.json');
  const tb145Sc = loadJson('challenge-scripted-tabbeam-v1.4.5.json');
  const tb145Ai = loadJson('challenge-ai-tabbeam-deepseek-v1.4.5.json');
  const tb146Sc = loadJson('challenge-scripted-tabbeam-v1.4.6.json');
  const tb146Ai = loadJson('challenge-ai-tabbeam-deepseek-v1.4.6.json');

  const L1_L8 = (tb142Sc?.levels || []).map((l) => l.id);
  const L1_L12 = (tb144Sc?.levels || []).map((l) => l.id);
  const L1_L13 = (tb146Sc?.levels || []).map((l) => l.id);

  const tools = [
    { key: 'tabbeam', label: 'Tabbeam v1.4.6', sc: tb146Sc, ai: tb146Ai },
    {
      key: 'playwright',
      label: 'Playwright',
      sc: mergeLevels(loadJson('challenge-scripted-playwright-v1.4.4.json'), loadJson('challenge-scripted-playwright-L13-v1.4.5.json')),
      ai: mergeLevels(loadJson('challenge-ai-playwright-deepseek-v1.4.4.json'), loadJson('challenge-ai-playwright-deepseek-L13-v1.4.5.json')),
    },
    {
      key: 'ego',
      label: 'ego-browser',
      sc: mergeLevels(loadJson('challenge-scripted-ego-v1.4.4.json'), loadJson('challenge-scripted-ego-L13-v1.4.5.json')),
      ai: mergeLevels(loadJson('challenge-ai-ego-deepseek-v1.4.4.json'), loadJson('challenge-ai-ego-deepseek-L13-v1.4.5.json')),
    },
    {
      key: 'cdp_mcp',
      label: 'Chrome DevTools MCP',
      sc: mergeLevels(loadJson('challenge-scripted-cdp-mcp-v1.4.4.json'), loadJson('challenge-scripted-cdp-mcp-L13-v1.4.5.json')),
      ai: mergeLevels(loadJson('challenge-ai-cdp-mcp-deepseek-v1.4.4.json'), loadJson('challenge-ai-cdp-mcp-deepseek-L13-v1.4.5.json')),
    },
    {
      key: 'browser_mcp',
      label: 'Browser MCP',
      sc: mergeLevels(loadJson('challenge-scripted-browsermcp-v1.4.4.json'), loadJson('challenge-scripted-browsermcp-L13-v1.4.5.json')),
      ai: mergeLevels(loadJson('challenge-ai-browsermcp-deepseek-v1.4.4.json'), loadJson('challenge-ai-browsermcp-deepseek-L13-v1.4.5.json')),
    },
    {
      key: 'kimi',
      label: 'Kimi WebBridge',
      sc: mergeLevels(loadJson('challenge-scripted-kimi-v1.4.4.json'), loadJson('challenge-scripted-kimi-L13-v1.4.5.json')),
      ai: mergeLevels(loadJson('challenge-ai-kimi-deepseek-v1.4.4.json'), loadJson('challenge-ai-kimi-deepseek-L13-v1.4.5.json')),
    },
    {
      key: 'opencli',
      label: 'OpenCLI',
      sc: mergeLevels(loadJson('challenge-scripted-opencli-v1.4.4.json'), loadJson('challenge-scripted-opencli-L13-v1.4.5.json')),
      ai: mergeLevels(loadJson('challenge-ai-opencli-deepseek-v1.4.4.json'), loadJson('challenge-ai-opencli-deepseek-L13-v1.4.5.json')),
    },
  ];

  const evolution = {
    v142_L1_L8: { sc: summarizeSet(tb142Sc, L1_L8), ai: summarizeSet(tb142Ai, L1_L8) },
    v143_L1_L8: { sc: summarizeSet(tb143Sc, L1_L8), ai: summarizeSet(tb143Ai, L1_L8) },
    v144_L1_L8: { sc: summarizeSet(tb144Sc, L1_L8), ai: summarizeSet(tb144Ai, L1_L8) },
    v145_L1_L8: { sc: summarizeSet(tb145Sc, L1_L8), ai: summarizeSet(tb145Ai, L1_L8) },
    v146_L1_L8: { sc: summarizeSet(tb146Sc, L1_L8), ai: summarizeSet(tb146Ai, L1_L8) },
    v144_L1_L12: { sc: summarizeSet(tb144Sc, L1_L12), ai: summarizeSet(tb144Ai, L1_L12) },
    v145_L1_L12: { sc: summarizeSet(tb145Sc, L1_L12), ai: summarizeSet(tb145Ai, L1_L12) },
    v146_L1_L12: { sc: summarizeSet(tb146Sc, L1_L12), ai: summarizeSet(tb146Ai, L1_L12) },
    v145_L1_L13: { sc: summarizeSet(tb145Sc, L1_L13), ai: summarizeSet(tb145Ai, L1_L13) },
    v146_L1_L13: { sc: summarizeSet(tb146Sc, L1_L13), ai: summarizeSet(tb146Ai, L1_L13) },
  };

  const scoreboard17 = tools.map((t) => ({
    key: t.key,
    label: t.label,
    scripted_17: summarizeSet(t.sc, L1_L13),
    ai_17: summarizeSet(t.ai, L1_L13),
  }));

  const CURSOR_LVLS = ['L1_long_form', 'L2_controlled_input', 'L5_strict_csp', 'L9_occluded_click', 'L10_combobox_drag', 'L13_frontend_replicate'];
  const CURSOR_AI_LVLS = ['L2_controlled_input', 'L9_occluded_click', 'L13_frontend_replicate'];
  const cursorBench = {
    bg_off: summarizeSet(loadJson('cursor-bench-bg-off.json'), CURSOR_LVLS),
    bg_on: summarizeSet(loadJson('cursor-bench-bg-on.json'), CURSOR_LVLS),
    fg_off: summarizeSet(loadJson('cursor-bench-fg-off.json'), CURSOR_LVLS),
    fg_on: summarizeSet(loadJson('cursor-bench-fg-on.json'), CURSOR_LVLS),
    fg_sound: summarizeSet(loadJson('cursor-bench-fg-sound.json'), CURSOR_LVLS),
    ai_fg_off: summarizeSet(loadJson('cursor-bench-ai-fg-off.json'), CURSOR_AI_LVLS),
    ai_fg_on: summarizeSet(loadJson('cursor-bench-ai-fg-on.json'), CURSOR_AI_LVLS),
  };

  const outJson = {
    generated_at: new Date().toISOString(),
    tabbeam_evolution: evolution,
    scoreboard_17: scoreboard17,
    cursor_off_vs_on: cursorBench,
  };
  fs.writeFileSync(path.join(ASSETS, 'challenge-v1.4.6-matrix.json'), JSON.stringify(outJson, null, 2) + '\n');

  const lines = [];
  lines.push('# Tabbeam v1.4.6 演进对比、7 工具 L1–L13 成绩单 & AI 光标 OFF vs ON 量化对比');
  lines.push('');
  lines.push(`- 生成时间：${outJson.generated_at}`);
  lines.push('- AI 模型：`qy-ai/qy-deepseek-flash`（`http://127.0.0.1:3425/v1`）');
  lines.push('- 基线保护：`challenge-matrix.*` (v1.4.2)、`challenge-before-after.md` (v1.4.3)、`challenge-v1.4.4-matrix.*` (v1.4.4)、`challenge-v1.4.5-matrix.*` (v1.4.5) 均原样保留。');
  lines.push('');
  lines.push('## 1. Tabbeam 纵向演进（v1.4.2 → v1.4.6）');
  lines.push('');
  lines.push('| 版本 / 范围 | 脚本通过 | 脚本耗时(ms) | AI 通过 | AI 总 Tokens | 较上一版 Token 变化 | AI 总轮数 | AI 耗时(ms) |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|');
  const rows = [
    ['v1.4.2 (L1-L8, 12关)', evolution.v142_L1_L8, null],
    ['v1.4.3 (L1-L8, 12关)', evolution.v143_L1_L8, evolution.v142_L1_L8.ai?.sum_tokens],
    ['v1.4.4 (L1-L8, 12关)', evolution.v144_L1_L8, evolution.v143_L1_L8.ai?.sum_tokens],
    ['v1.4.5 (L1-L8, 12关)', evolution.v145_L1_L8, evolution.v144_L1_L8.ai?.sum_tokens],
    ['v1.4.6 (L1-L8, 12关)', evolution.v146_L1_L8, evolution.v145_L1_L8.ai?.sum_tokens],
    ['v1.4.4 (L1-L12, 16关)', evolution.v144_L1_L12, null],
    ['v1.4.5 (L1-L12, 16关)', evolution.v145_L1_L12, evolution.v144_L1_L12.ai?.sum_tokens],
    ['v1.4.6 (L1-L12, 16关)', evolution.v146_L1_L12, evolution.v145_L1_L12.ai?.sum_tokens],
    ['v1.4.5 (L1-L13, 17关)', evolution.v145_L1_L13, null],
    ['v1.4.6 (L1-L13, 17关)', evolution.v146_L1_L13, evolution.v145_L1_L13.ai?.sum_tokens],
  ];
  for (const [label, e, prevTok] of rows) {
    if (!e.sc || !e.ai) continue;
    lines.push(`| ${label} | ${e.sc.passed_all_rounds}/${e.sc.tested} | ${e.sc.sum_wall_ms} | ${e.ai.any_pass}/${e.ai.tested} | ${e.ai.sum_tokens} | ${pctDelta(prevTok, e.ai.sum_tokens)} | ${e.ai.sum_turns} | ${e.ai.sum_wall_ms} |`);
  }

  lines.push('');
  lines.push('## 2. L1–L13（17 关）7 工具横向总榜');
  lines.push('');
  lines.push('| 工具 | 脚本通过(全3轮) | 脚本总耗时(ms) | AI 通过 | AI 总 Tokens | AI 总轮数 | AI 总耗时(ms) |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|');
  for (const s of scoreboard17) {
    const sc = s.scripted_17 || {};
    const ai = s.ai_17 || {};
    lines.push(`| ${s.label} | ${sc.passed_all_rounds ?? 0}/${sc.tested ?? 17} | ${sc.sum_wall_ms ?? 'n/a'} | ${ai.any_pass ?? 0}/${ai.tested ?? 17} | ${ai.sum_tokens ?? 'n/a'} | ${ai.sum_turns ?? 'n/a'} | ${ai.sum_wall_ms ?? 'n/a'} |`);
  }

  lines.push('');
  lines.push('## 3. 「AI 光标 OFF vs ON」专项量化对比');
  lines.push('');
  lines.push('### 脚本模式（6 关代表集：L1, L2, L5, L9, L10, L13，各跑 3 轮取中位）');
  lines.push('');
  lines.push('| 模式 / 配置 | 通过 | 中位耗时合计(ms) | 较同模式 OFF 变化 |');
  lines.push('|---|---:|---:|---:|');
  for (const [name, cur, base] of [
    ['后台标签页 · Cursor OFF（默认）', cursorBench.bg_off, null],
    ['后台标签页 · Cursor ON（自动跳过渲染）', cursorBench.bg_on, cursorBench.bg_off],
    ['前台可见 (`background:false`) · Cursor OFF', cursorBench.fg_off, null],
    ['前台可见 (`background:false`) · Cursor ON (Sound OFF)', cursorBench.fg_on, cursorBench.fg_off],
    ['前台可见 (`background:false`) · Cursor ON + Demo Sound ON', cursorBench.fg_sound, cursorBench.fg_off],
  ]) {
    if (!cur) continue;
    lines.push(`| ${name} | ${cur.passed_all_rounds}/${cur.tested} | ${cur.sum_wall_ms} | ${pctDelta(base?.sum_wall_ms, cur.sum_wall_ms)} |`);
  }

  lines.push('');
  lines.push('### AI 模式（前台可见 `background:false`，L2 + L9 + L13）');
  lines.push('');
  lines.push('| 配置 | 通过 | AI 总 Tokens | AI 总轮数 | AI 耗时(ms) |');
  lines.push('|---|---:|---:|---:|---:|');
  for (const [name, cur] of [
    ['前台可见 · Cursor OFF', cursorBench.ai_fg_off],
    ['前台可见 · Cursor ON', cursorBench.ai_fg_on],
  ]) {
    if (!cur) continue;
    lines.push(`| ${name} | ${cur.any_pass}/${cur.tested} | ${cur.sum_tokens} | ${cur.sum_turns} | ${cur.sum_wall_ms} |`);
  }

  fs.writeFileSync(path.join(ASSETS, 'challenge-v1.4.6-matrix.md'), lines.join('\n') + '\n');
  console.log(`Generated ${path.join(ASSETS, 'challenge-v1.4.6-matrix.md')} and .json`);
}

main();
