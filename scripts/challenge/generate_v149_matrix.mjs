#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const asset = name => JSON.parse(fs.readFileSync(path.join(root, 'docs/assets', name), 'utf8'));
const outJson = path.join(root, 'docs/assets/challenge-v1.4.9-matrix.json');
const outMd = path.join(root, 'docs/assets/challenge-v1.4.9-matrix.md');

function sumLevels(receipt, tokenKey = 'median_total_tokens') {
  return receipt.levels.reduce((sum, level) => ({
    wall_ms: sum.wall_ms + (level.median_wall_ms || 0),
    calls: sum.calls + (level.median_calls || 0),
    turns: sum.turns + (level.median_llm_turns || 0),
    tokens: sum.tokens + (level[tokenKey] || 0),
    bytes: sum.bytes + (level.median_bytes || level.median_tool_bytes || 0),
  }), { wall_ms: 0, calls: 0, turns: 0, tokens: 0, bytes: 0 });
}

function rssSummary(receipt) {
  const rounds = receipt.round_metrics || [];
  const samples = rounds.flatMap(round => round.rss ? [round.rss.before, ...round.rss.during, round.rss.after] : []);
  const after = rounds.map(round => round.rss?.after).filter(Boolean);
  const max = key => samples.length ? Math.max(...samples.map(sample => sample[key])) : null;
  const mean = key => samples.length ? Math.round(samples.reduce((total, sample) => total + sample[key], 0) / samples.length) : null;
  const last = key => after.length ? after[after.length - 1][key] : null;
  const baseline = samples[0] || null;
  return {
    sampled: samples.length > 0,
    daemon_rss_kib_peak: max('daemon_kib'),
    daemon_rss_kib_mean: mean('daemon_kib'),
    daemon_rss_kib_after: last('daemon_kib'),
    daemon_rss_kib_peak_delta: baseline ? max('daemon_kib') - baseline.daemon_kib : null,
    daemon_rss_kib_after_delta: baseline && last('daemon_kib') !== null ? last('daemon_kib') - baseline.daemon_kib : null,
    renderer_rss_kib_peak: max('renderer_kib'),
    renderer_rss_kib_mean: mean('renderer_kib'),
    renderer_rss_kib_after: last('renderer_kib'),
    renderer_rss_kib_peak_delta: baseline ? max('renderer_kib') - baseline.renderer_kib : null,
    renderer_rss_kib_after_delta: baseline && last('renderer_kib') !== null ? last('renderer_kib') - baseline.renderer_kib : null,
    renderer_count_peak: samples.length ? Math.max(...samples.map(sample => sample.renderers)) : null,
  };
}

function current(name, receipt, kind, cursor) {
  const totals = sumLevels(receipt);
  return {
    version: '1.4.9', kind, cursor,
    pass: `${receipt.totals.levels_passed_all_rounds}/${receipt.totals.levels_tested}`,
    pass_rate: receipt.totals.levels_passed_all_rounds / receipt.totals.levels_tested,
    total_wall_ms: +totals.wall_ms.toFixed(1),
    total_calls: +totals.calls.toFixed(1),
    ai_turns: kind === 'ai' ? +totals.turns.toFixed(1) : null,
    ai_tokens: kind === 'ai' ? receipt.totals.sum_total_tokens_r1 : 0,
    tool_bytes: totals.bytes,
    rss: rssSummary(receipt),
    leaks: receipt.cleanup_check,
    receipt: name,
  };
}

function historical(version, kind, filename) {
  const receipt = asset(filename);
  const totals = sumLevels(receipt);
  return {
    version, kind, cursor: kind === 'ai' ? 'on(default)' : null,
    pass: `${receipt.totals.levels_passed_all_rounds}/${receipt.totals.levels_tested}`,
    pass_rate: receipt.totals.levels_passed_all_rounds / receipt.totals.levels_tested,
    total_wall_ms: +totals.wall_ms.toFixed(1), total_calls: +totals.calls.toFixed(1),
    ai_turns: kind === 'ai' ? +totals.turns.toFixed(1) : null,
    ai_tokens: kind === 'ai' ? receipt.totals.sum_total_tokens_r1 : 0,
    tool_bytes: totals.bytes, rss: { sampled: false }, leaks: receipt.cleanup_check, receipt: filename,
  };
}

const rows = [
  historical('1.4.6', 'scripted', 'challenge-scripted-tabbeam-v1.4.6.json'),
  historical('1.4.7', 'scripted', 'challenge-scripted-tabbeam-v1.4.7.json'),
  current('challenge-scripted-tabbeam-v1.4.9.json', asset('challenge-scripted-tabbeam-v1.4.9.json'), 'scripted', null),
  historical('1.4.6', 'ai', 'challenge-ai-tabbeam-deepseek-v1.4.6.json'),
  historical('1.4.7', 'ai', 'challenge-ai-tabbeam-deepseek-v1.4.7.json'),
  current('challenge-ai-tabbeam-deepseek-v1.4.9.json', asset('challenge-ai-tabbeam-deepseek-v1.4.9.json'), 'ai', 'on'),
  current('challenge-ai-tabbeam-deepseek-v1.4.9-nocursor.json', asset('challenge-ai-tabbeam-deepseek-v1.4.9-nocursor.json'), 'ai', 'off'),
];
const generated = new Date().toISOString();
const matrix = { generated_at: generated, daemon: { url: 'http://127.0.0.1:10088', extension_version: '1.4.9', rss_unit: 'KiB', renderer_scope: 'all Google Chrome Renderer processes' }, principles: ['same-page actions via fill_form/batch + include_snapshot', 'snapshot for ordinary DOM instead of screenshots', 'wait_for conditions instead of fixed sleeps'], rows };
fs.writeFileSync(outJson, JSON.stringify(matrix, null, 2) + '\n');

const row = (r) => `| ${r.version} | ${r.kind}${r.cursor ? ` (${r.cursor})` : ''} | ${r.pass} | ${r.total_wall_ms.toLocaleString()} | ${r.total_calls} | ${r.ai_turns ?? '—'} | ${r.ai_tokens ? r.ai_tokens.toLocaleString() : '—'} | ${r.rss.sampled ? `${r.rss.daemon_rss_kib_after}/${r.rss.daemon_rss_kib_peak} KiB (Δ${r.rss.daemon_rss_kib_after_delta}/${r.rss.daemon_rss_kib_peak_delta}); ${r.rss.renderer_rss_kib_after}/${r.rss.renderer_rss_kib_peak} KiB (Δ${r.rss.renderer_rss_kib_after_delta}/${r.rss.renderer_rss_kib_peak_delta})` : '未采样'} | ${r.leaks.leaked_before_sweep}/${r.leaks.remaining_after_sweep} |`;
const currentRows = rows.filter(r => r.version === '1.4.9');
const md = `# Tabbeam v1.4.9 四维 challenge 压测矩阵\n\n生成时间 ${generated}。现役 daemon 为 127.0.0.1:10088，extension_version=${matrix.daemon.extension_version}。历史 v1.4.6 和 v1.4.7 收据保持原样，历史 RSS 未采样。\n\n## 汇总\n\n| 版本 | 模式 | 通过 | 总耗时 ms | 工具调用 | AI 轮数 | AI Tokens | daemon/Chrome Renderer RSS（结束/峰值 KiB） | 泄漏（前/后） |\n|---|---|---:|---:|---:|---:|---:|---|---|\n${rows.map(row).join('\n')}\n\n## v1.4.9 结论\n\n- 速度：Scripted 17/17 × 3 总耗时 ${currentRows.find(r => r.kind === 'scripted').total_wall_ms.toLocaleString()} ms，DeepSeek ON 为 ${currentRows.find(r => r.cursor === 'on').total_wall_ms.toLocaleString()} ms，OFF 为 ${currentRows.find(r => r.cursor === 'off').total_wall_ms.toLocaleString()} ms。\n- 顺畅度：三套实测均 17/17 通过，三套都在每轮收尾后 0/0 泄漏。\n- Token 效率：DeepSeek ON ${currentRows.find(r => r.cursor === 'on').ai_tokens.toLocaleString()} tokens，OFF ${currentRows.find(r => r.cursor === 'off').ai_tokens.toLocaleString()} tokens。OFF 本轮比 ON 多 ${((currentRows.find(r => r.cursor === 'off').ai_tokens / currentRows.find(r => r.cursor === 'on').ai_tokens - 1) * 100).toFixed(1)}%，模型行为层面的光标开关收益需结合任务难度解释。\n- 内存：RSS 采样按 10088 的 daemon Node 进程和全部 Chrome Renderer 汇总记录，分别见独立 JSON 的 round_metrics。表中写出每套最后采样与峰值 KiB。\n\n## Tink 三条规则落点\n\n1. 同页连续动作通过 fill_form/batch 合并，batch 支持 include_snapshot。\n2. 普通 DOM 观察优先 snapshot，减少截图。\n3. navigate 支持 wait_until/wait_for，挑战提示要求条件等待替代固定 sleep。\n\n独立收据 ${rows.filter(r => r.version === '1.4.9').map(r => `\`${r.receipt}\``).join('、')}。\n`;
fs.writeFileSync(outMd, md);
console.log(`Saved ${outJson}\nSaved ${outMd}`);
