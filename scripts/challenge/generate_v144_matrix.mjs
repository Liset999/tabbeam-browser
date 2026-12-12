#!/usr/bin/env node
// Aggregates v1.4.2 -> v1.4.3 -> v1.4.4 Tabbeam evolution (L1-L8) and 7-tool L1-L12 scoreboard
// into docs/assets/challenge-v1.4.4-matrix.json and docs/assets/challenge-v1.4.4-matrix.md.
import fs from 'node:fs';
import path from 'node:path';

const ASSETS = path.resolve('docs/assets');

function loadJson(file) {
  const full = path.join(ASSETS, file);
  if (!fs.existsSync(full)) return null;
  return JSON.parse(fs.readFileSync(full, 'utf8'));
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
  const tb144AiNoBatch = loadJson('challenge-ai-tabbeam-nobatch-deepseek-v1.4.4.json');

  const L1_L8 = (tb142Sc?.levels || []).map((l) => l.id);
  const L1_L12 = (tb144Sc?.levels || []).map((l) => l.id);

  const tools = [
    { key: 'tabbeam', label: 'Tabbeam v1.4.4', sc: tb144Sc, ai: tb144Ai },
    { key: 'playwright', label: 'Playwright', sc: loadJson('challenge-scripted-playwright-v1.4.4.json'), ai: loadJson('challenge-ai-playwright-deepseek-v1.4.4.json') },
    { key: 'ego', label: 'ego-browser', sc: loadJson('challenge-scripted-ego-v1.4.4.json'), ai: loadJson('challenge-ai-ego-deepseek-v1.4.4.json') },
    { key: 'cdp_mcp', label: 'Chrome DevTools MCP', sc: loadJson('challenge-scripted-cdp-mcp-v1.4.4.json'), ai: loadJson('challenge-ai-cdp-mcp-deepseek-v1.4.4.json') },
    { key: 'browser_mcp', label: 'Browser MCP', sc: loadJson('challenge-scripted-browsermcp-v1.4.4.json'), ai: loadJson('challenge-ai-browsermcp-deepseek-v1.4.4.json') },
    { key: 'kimi', label: 'Kimi WebBridge', sc: loadJson('challenge-scripted-kimi-v1.4.4.json'), ai: loadJson('challenge-ai-kimi-deepseek-v1.4.4.json') },
    { key: 'opencli', label: 'OpenCLI', sc: loadJson('challenge-scripted-opencli-v1.4.4.json'), ai: loadJson('challenge-ai-opencli-deepseek-v1.4.4.json') },
  ];

  const evolution12 = {
    v142: {
      scripted: summarizeSet(tb142Sc, L1_L8),
      ai: summarizeSet(tb142Ai, L1_L8),
      leaked_tabs_ai: tb142Ai?.cleanup_check?.leaked_tabs ?? null,
    },
    v143: {
      scripted: summarizeSet(tb143Sc, L1_L8),
      ai: summarizeSet(tb143Ai, L1_L8),
      leaked_tabs_ai: tb143Ai?.cleanup_check?.leaked_tabs ?? null,
    },
    v144_nobatch: {
      scripted: summarizeSet(tb144Sc, L1_L8),
      ai: summarizeSet(tb144AiNoBatch, L1_L8),
      leaked_tabs_ai: tb144AiNoBatch?.cleanup_check?.leaked_tabs ?? null,
    },
    v144_batch: {
      scripted: summarizeSet(tb144Sc, L1_L8),
      ai: summarizeSet(tb144Ai, L1_L8),
      leaked_tabs_ai: tb144Ai?.cleanup_check?.leaked_tabs ?? null,
    },
  };

  const scoreboard16 = tools.map((t) => ({
    key: t.key,
    label: t.label,
    scripted_16: summarizeSet(t.sc, L1_L12),
    ai_16: summarizeSet(t.ai, L1_L12),
    cleanup_sc: t.sc?.cleanup_check || null,
    cleanup_ai: t.ai?.cleanup_check || null,
  }));

  const tabbeam16NoBatch = summarizeSet(tb144AiNoBatch, L1_L12);

  const perLevel16 = L1_L12.map((id) => {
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
    tabbeam_16_nobatch_ai: tabbeam16NoBatch,
    scoreboard_16: scoreboard16,
    per_level_16: perLevel16,
  };
  fs.writeFileSync(path.join(ASSETS, 'challenge-v1.4.4-matrix.json'), JSON.stringify(outJson, null, 2) + '\n');

  const lines = [];
  lines.push('# Tabbeam v1.4.4 演进对比 & 7 工具 L1–L12 (16 关) 横向成绩单');
  lines.push('');
  lines.push(`- 生成时间：${outJson.generated_at}`);
  lines.push('- AI 模型：`qy-ai/qy-deepseek-flash`（`http://127.0.0.1:3425/v1`）');
  lines.push('- 基线保护：`challenge-matrix.*` (v1.4.2) 与 `challenge-before-after.md` (v1.4.3) 均保持原样未改动。');
  lines.push('');
  lines.push('## 1. Tabbeam 纵向演进（原 12 关 L1–L8）');
  lines.push('');
  lines.push('| 版本 / 配置 | 脚本通过 | 脚本总耗时(ms) | 脚本总响应字节 | AI 通过 | AI 总 Tokens | 较 v1.4.3 Token 变化 | AI 总轮数 | AI 总耗时(ms) | 泄漏 Tab |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  const v143Tok = evolution12.v143.ai?.sum_tokens;
  for (const [name, e] of [
    ['v1.4.2 基线', evolution12.v142],
    ['v1.4.3 修复后', evolution12.v143],
    ['v1.4.4 (no-batch)', evolution12.v144_nobatch],
    ['v1.4.4 (batch+fill_form)', evolution12.v144_batch],
  ]) {
    if (!e.scripted || !e.ai) continue;
    lines.push(`| ${name} | ${e.scripted.passed_all_rounds}/12 | ${e.scripted.sum_wall_ms} | ${e.scripted.sum_bytes} | ${e.ai.any_pass}/12 | ${e.ai.sum_tokens} | ${pctDelta(v143Tok, e.ai.sum_tokens)} | ${e.ai.sum_turns} | ${e.ai.sum_wall_ms} | ${e.leaked_tabs_ai ?? 'n/a'} |`);
  }

  lines.push('');
  lines.push('## 2. L1–L12（16 关）7 工具横向总榜');
  lines.push('');
  lines.push('| 工具 | 脚本通过(全3轮) | 脚本中位耗时合计(ms) | AI 通过 | AI 总 Tokens | AI 总轮数 | AI 总耗时(ms) |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|');
  for (const s of scoreboard16) {
    const sc = s.scripted_16 || {};
    const ai = s.ai_16 || {};
    lines.push(`| ${s.label} | ${sc.passed_all_rounds ?? 0}/${sc.tested ?? 16} | ${sc.sum_wall_ms ?? 'n/a'} | ${ai.any_pass ?? 0}/${ai.tested ?? 16} | ${ai.sum_tokens ?? 'n/a'} | ${ai.sum_turns ?? 'n/a'} | ${ai.sum_wall_ms ?? 'n/a'} |`);
  }
  if (tabbeam16NoBatch) {
    lines.push(`| *Tabbeam v1.4.4 (no-batch 对照)* | *${scoreboard16[0].scripted_16?.passed_all_rounds}/16* | *${scoreboard16[0].scripted_16?.sum_wall_ms}* | *${tabbeam16NoBatch.any_pass}/${tabbeam16NoBatch.tested}* | *${tabbeam16NoBatch.sum_tokens}* | *${tabbeam16NoBatch.sum_turns}* | *${tabbeam16NoBatch.sum_wall_ms}* |`);
  }

  lines.push('');
  lines.push('## 3. 逐关明细分表（L1–L12，脚本 & AI）');
  lines.push('');
  lines.push('| 关卡 | Tabbeam v1.4.4 | Playwright | ego-browser | Chrome DevTools MCP | Browser MCP | Kimi WebBridge | OpenCLI |');
  lines.push('|---|---|---|---|---|---|---|---|');
  for (const row of perLevel16) {
    const cells = tools.map((t) => {
      const c = row[t.key];
      const tokStr = c.ai_tok != null ? `${c.ai_tok}tok` : '0tok';
      return `SC:${c.sc_pass} / AI:${c.ai_pass}(${tokStr})`;
    });
    lines.push(`| ${row.id} | ${cells.join(' | ')} |`);
  }

  lines.push('');
  lines.push('## 4. 失败原因与能力边界实录');
  lines.push('');
  for (const t of tools) {
    const fails = [];
    for (const row of perLevel16) {
      const c = row[t.key];
      if ((c.sc_pass && !c.sc_pass.startsWith('3/3')) || c.ai_pass === 'FAIL') {
        const msg = c.sc_err || c.ai_err || c.ai_stop || 'failed';
        fails.push(`\`${row.id}\` (SC:${c.sc_pass}, AI:${c.ai_pass}: ${String(msg).slice(0, 110)})`);
      }
    }
    lines.push(`- **${t.label}**: ${fails.length ? fails.join('；') : '全 16 关通过'}`);
  }

  fs.writeFileSync(path.join(ASSETS, 'challenge-v1.4.4-matrix.md'), lines.join('\n') + '\n');
  console.log('Generated docs/assets/challenge-v1.4.4-matrix.json and .md');
}

main();
