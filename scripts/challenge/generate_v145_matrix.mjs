#!/usr/bin/env node
// Aggregates v1.4.2 -> v1.4.3 -> v1.4.4 -> v1.4.5 Tabbeam evolution and 7-tool L1-L13 (17-level)
// scoreboard (merging other 6 tools' v1.4.4 L1-L12 with v1.4.5 L13 runs) into:
// docs/assets/challenge-v1.4.5-matrix.json and docs/assets/challenge-v1.4.5-matrix.md.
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

  const L1_L8 = (tb142Sc?.levels || []).map((l) => l.id);
  const L1_L12 = (tb144Sc?.levels || []).map((l) => l.id);
  const L1_L13 = (tb145Sc?.levels || []).map((l) => l.id);

  const tools = [
    { key: 'tabbeam', label: 'Tabbeam v1.4.5', sc: tb145Sc, ai: tb145Ai },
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

  const evolution12 = {
    v142: { scripted: summarizeSet(tb142Sc, L1_L8), ai: summarizeSet(tb142Ai, L1_L8), leaked_tabs_ai: tb142Ai?.cleanup_check?.leaked_tabs ?? null },
    v143: { scripted: summarizeSet(tb143Sc, L1_L8), ai: summarizeSet(tb143Ai, L1_L8), leaked_tabs_ai: tb143Ai?.cleanup_check?.leaked_tabs ?? null },
    v144: { scripted: summarizeSet(tb144Sc, L1_L8), ai: summarizeSet(tb144Ai, L1_L8), leaked_tabs_ai: tb144Ai?.cleanup_check?.leaked_tabs ?? null },
    v145: { scripted: summarizeSet(tb145Sc, L1_L8), ai: summarizeSet(tb145Ai, L1_L8), leaked_tabs_ai: tb145Ai?.cleanup_check?.leaked_tabs ?? null },
  };

  const evolution16 = {
    v144: { scripted: summarizeSet(tb144Sc, L1_L12), ai: summarizeSet(tb144Ai, L1_L12) },
    v145: { scripted: summarizeSet(tb145Sc, L1_L12), ai: summarizeSet(tb145Ai, L1_L12) },
  };

  const scoreboard17 = tools.map((t) => ({
    key: t.key,
    label: t.label,
    scripted_17: summarizeSet(t.sc, L1_L13),
    ai_17: summarizeSet(t.ai, L1_L13),
    l13_sc: (t.sc?.levels || []).find((l) => l.id === 'L13_frontend_replicate') || null,
    l13_ai: (t.ai?.levels || []).find((l) => l.id === 'L13_frontend_replicate') || null,
  }));

  const perLevel17 = L1_L13.map((id) => {
    const row = { id };
    for (const t of tools) {
      const scLvl = (t.sc?.levels || []).find((l) => l.id === id);
      const aiLvl = (t.ai?.levels || []).find((l) => l.id === id);
      row[t.key] = {
        sc_pass: scLvl ? `${scLvl.pass_count}/${scLvl.rounds}` : 'n/a',
        sc_ms: scLvl?.median_wall_ms ?? null,
        sc_err: scLvl?.sample_server_error || scLvl?.sample_notes?.[0] || null,
        ai_pass: aiLvl ? (aiLvl.pass_count > 0 ? 'PASS' : 'FAIL') : 'n/a',
        ai_tok: aiLvl?.median_total_tokens ?? null,
        ai_turns: aiLvl?.median_llm_turns ?? null,
        ai_ms: aiLvl?.median_wall_ms ?? null,
        ai_stop: aiLvl?.sample_stop_reason || null,
        ai_err: aiLvl?.sample_server_error || aiLvl?.sample_notes?.[0] || null,
      };
    }
    return row;
  });

  const outJson = {
    generated_at: new Date().toISOString(),
    tabbeam_evolution_L1_L8: evolution12,
    tabbeam_evolution_L1_L12: evolution16,
    scoreboard_17: scoreboard17,
    per_level_17: perLevel17,
  };
  fs.writeFileSync(path.join(ASSETS, 'challenge-v1.4.5-matrix.json'), JSON.stringify(outJson, null, 2) + '\n');

  const lines = [];
  lines.push('# Tabbeam v1.4.5 演进对比 & 7 工具 L1–L13 (17 关) 横向成绩单');
  lines.push('');
  lines.push(`- 生成时间：${outJson.generated_at}`);
  lines.push('- AI 模型：`qy-ai/qy-deepseek-flash`（`http://127.0.0.1:3425/v1`）');
  lines.push('- 基线保护：`challenge-matrix.*` (v1.4.2)、`challenge-before-after.md` (v1.4.3)、`challenge-v1.4.4-matrix.*` (v1.4.4) 均保持原样未改动。');
  lines.push('');
  lines.push('## 1. Tabbeam 纵向演进（L1–L8 原 12 关 & L1–L12 16 关）');
  lines.push('');
  lines.push('| 版本 / 范围 | 脚本通过 | 脚本耗时(ms) | AI 通过 | AI 总 Tokens | 较 v1.4.4 变化 | AI 总轮数 | AI 耗时(ms) | 泄漏 Tab |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|');
  const v144Tok12 = evolution12.v144.ai?.sum_tokens;
  for (const [name, e] of [
    ['v1.4.2 (L1-L8)', evolution12.v142],
    ['v1.4.3 (L1-L8)', evolution12.v143],
    ['v1.4.4 (L1-L8)', evolution12.v144],
    ['v1.4.5 (L1-L8)', evolution12.v145],
  ]) {
    if (!e.scripted || !e.ai) continue;
    lines.push(`| ${name} | ${e.scripted.passed_all_rounds}/12 | ${e.scripted.sum_wall_ms} | ${e.ai.any_pass}/12 | ${e.ai.sum_tokens} | ${pctDelta(v144Tok12, e.ai.sum_tokens)} | ${e.ai.sum_turns} | ${e.ai.sum_wall_ms} | ${e.leaked_tabs_ai ?? 'n/a'} |`);
  }
  const v144Tok16 = evolution16.v144.ai?.sum_tokens;
  for (const [name, e] of [
    ['v1.4.4 (L1-L12)', evolution16.v144],
    ['v1.4.5 (L1-L12)', evolution16.v145],
  ]) {
    if (!e.scripted || !e.ai) continue;
    lines.push(`| ${name} | ${e.scripted.passed_all_rounds}/16 | ${e.scripted.sum_wall_ms} | ${e.ai.any_pass}/16 | ${e.ai.sum_tokens} | ${pctDelta(v144Tok16, e.ai.sum_tokens)} | ${e.ai.sum_turns} | ${e.ai.sum_wall_ms} | 0 |`);
  }

  lines.push('');
  lines.push('## 2. L1–L13（17 关）7 工具横向总榜（其余 6 工具 L1–L12 沿用 v1.4.4，L13 为本次实测）');
  lines.push('');
  lines.push('| 工具 | 脚本通过(全3轮) | 脚本总耗时(ms) | AI 通过 | AI 总 Tokens | AI 总轮数 | AI 总耗时(ms) | L13 脚本 | L13 AI |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|:---:|:---:|');
  for (const s of scoreboard17) {
    const sc = s.scripted_17 || {};
    const ai = s.ai_17 || {};
    const l13s = s.l13_sc ? `${s.l13_sc.pass_count}/${s.l13_sc.rounds}` : 'n/a';
    const l13a = s.l13_ai ? (s.l13_ai.pass_count > 0 ? `PASS (${s.l13_ai.median_total_tokens} tok)` : `FAIL (${s.l13_ai.sample_stop_reason})`) : 'n/a';
    lines.push(`| ${s.label} | ${sc.passed_all_rounds ?? 0}/${sc.tested ?? 17} | ${sc.sum_wall_ms ?? 'n/a'} | ${ai.any_pass ?? 0}/${ai.tested ?? 17} | ${ai.sum_tokens ?? 'n/a'} | ${ai.sum_turns ?? 'n/a'} | ${ai.sum_wall_ms ?? 'n/a'} | ${l13s} | ${l13a} |`);
  }

  lines.push('');
  lines.push('## 3. L13_frontend_replicate 7 工具明细');
  lines.push('');
  lines.push('| 工具 | 脚本 | 脚本耗时(ms) | AI | AI Tokens | AI 轮数 | 失败/备注 |');
  lines.push('|---|:---:|---:|:---:|---:|---:|---|');
  for (const s of scoreboard17) {
    const sc = s.l13_sc;
    const ai = s.l13_ai;
    const err = sc?.sample_server_error || sc?.sample_notes?.[0] || ai?.sample_server_error || ai?.sample_notes?.[0] || '-';
    lines.push(`| ${s.label} | ${sc ? `${sc.pass_count}/${sc.rounds}` : 'n/a'} | ${sc?.median_wall_ms ?? 'n/a'} | ${ai ? (ai.pass_count > 0 ? 'PASS' : 'FAIL') : 'n/a'} | ${ai?.median_total_tokens ?? 'n/a'} | ${ai?.median_llm_turns ?? 'n/a'} | ${String(err).slice(0, 120)} |`);
  }

  fs.writeFileSync(path.join(ASSETS, 'challenge-v1.4.5-matrix.md'), lines.join('\n') + '\n');
  console.log(`Generated ${path.join(ASSETS, 'challenge-v1.4.5-matrix.md')} and .json`);
}

main();
