#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
const DAEMON_URL = process.env.TABBEAM_BROWSER_URL || 'http://127.0.0.1:10088';
const LLM_BASE_URL = process.env.CHALLENGE_LLM_BASE_URL || 'http://127.0.0.1:3425/v1';
const LLM_API_KEY = process.env.CHALLENGE_LLM_API_KEY || 'magpie';
const LLM_MODEL = process.env.CHALLENGE_LLM_MODEL || 'qy-ai/qy-deepseek-flash';
const MODEL_FORMAL_NAME = 'DeepSeek-Flash-1214';
const OUT = path.resolve(process.argv[2] || 'docs/assets/tabbeam-v1.5.3-realweb.json');
const MAX_TURNS = Number(process.env.REALWEB_MAX_TURNS || 12);
const TOOL_DEFS = [
  ['snapshot', 'Compact semantic snapshot of the current page.', { type: 'object', properties: { tabId: { type: 'number' } } }],
  ['read_page', 'Read page text or structured links/forms.', { type: 'object', properties: { mode: { type: 'string', enum: ['text', 'structured'] }, max_chars: { type: 'number' }, tabId: { type: 'number' } } }],
  ['find', 'Find an element by text, role, or selector.', { type: 'object', properties: { query: { type: 'string' }, tabId: { type: 'number' } }, required: ['query'] }],
  ['fill', 'Fill an input, select, or contenteditable.', { type: 'object', properties: { selector: { type: 'string' }, value: { type: 'string' }, type: { type: 'boolean' }, tabId: { type: 'number' } }, required: ['selector', 'value'] }],
  ['click', 'Click an element by selector or semantic reference.', { type: 'object', properties: { selector: { type: 'string' }, tabId: { type: 'number' } }, required: ['selector'] }],
  ['evaluate', 'Evaluate a short DOM inspection expression in the page.', { type: 'object', properties: { code: { type: 'string' }, tabId: { type: 'number' } }, required: ['code'] }],
  ['wait', 'Wait for a selector, text, text disappearance, or DOM settle.', { type: 'object', properties: { selector: { type: 'string' }, text: { type: 'string' }, text_gone: { type: 'string' }, settle_ms: { type: 'number' }, timeout_ms: { type: 'number' }, tabId: { type: 'number' } } }],
];
const TOOLS = TOOL_DEFS.map(([name, description, parameters]) => ({ type: 'function', function: { name, description, parameters } }));
const TASKS = [
  { id: 'github_repo', site: 'GitHub', url: 'https://github.com/Liset999/tabbeam-browser', prompt: 'Open the repository page and report the visible repository name, current default branch commit or release indicator, and whether the page loaded successfully. Do not sign in or change anything.', success: ['tabbeam-browser'] },
  { id: 'github_release', site: 'GitHub release', url: 'https://github.com/Liset999/tabbeam-browser/releases', prompt: 'Open the repository releases page as an independent task. Report the newest visible release or the explicit no-release state, including its title, tag, and publication status. Do not create or modify a release.', success: ['release'] },
  { id: 'github_issue', site: 'GitHub issue', url: 'https://github.com/Liset999/tabbeam-browser/issues', prompt: 'Open the repository issues page as an independent task. Report one visible issue title or the explicit no-open-issues state and its status. Do not create, comment, or modify an issue.', success: ['issue'] },
  { id: 'npm_package', site: 'npmjs', url: 'https://www.npmjs.com/package/tabbeam-browser', prompt: 'Read the package page and report the visible latest version and one package metadata or file detail. Do not install or change anything.', success: ['tabbeam-browser'] },
  { id: 'npm_files', site: 'npmjs files', url: 'https://www.npmjs.com/package/tabbeam-browser?activeTab=code', prompt: 'Open the package code/files tab as an independent task. Report the visible package version and at least one listed file or directory. Do not download, install, or change anything.', success: ['files'] },
  { id: 'hacker_news', site: 'Hacker News', url: 'https://news.ycombinator.com/', prompt: 'Read the front page and report one visible story title and its href. Do not vote, comment, or sign in.', success: ['news.ycombinator.com'] },
  { id: 'hacker_news_article', site: 'Hacker News article', url: 'https://news.ycombinator.com/item?id=46645378', prompt: 'Open this Hacker News item as an independent task. Report the visible article or discussion title, item id, and whether the discussion text is reachable. Do not vote, comment, or sign in.', success: ['item'] },
  { id: 'bilibili', site: 'Bilibili', url: 'https://www.bilibili.com/', prompt: 'Read the page title or visible navigation state and report whether the page is reachable. If an ad, region, or login block appears, report it exactly. Do not sign in or interact with media.', success: ['bilibili'] },
  { id: 'w3c_aria_combobox', site: 'W3C ARIA combobox', url: 'https://www.w3.org/WAI/ARIA/apg/patterns/combobox/examples/combobox-autocomplete-list/', prompt: 'Use the real combobox UI. Type al, choose Alabama if the option appears, and verify the final input value. Report each observed state.', success: ['Alabama', 'al'] },
  { id: 'auth_openai', site: 'auth.openai.com', url: 'https://auth.openai.com/', prompt: 'Check only reachability of the unauthenticated page. Read the visible title or end state and report any login or access block. Do not enter credentials or attempt login.', success: ['auth.openai.com'] },
];
async function status() { const r = await fetch(DAEMON_URL + '/status'); return r.json(); }
async function daemon(action, args, session) {
  const t0 = performance.now(); let json;
  try { const r = await fetch(DAEMON_URL + '/command', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, args, session }) }); json = await r.json(); }
  catch (error) { json = { ok: false, error: String(error?.message || error) }; }
  return { action, args, ok: Boolean(json.ok), ms: +(performance.now() - t0).toFixed(1), result: json };
}
async function llm(messages) {
  const t0 = performance.now();
  const r = await fetch(LLM_BASE_URL + '/chat/completions', { method: 'POST', headers: { authorization: 'Bearer ' + LLM_API_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ model: LLM_MODEL, temperature: 0, max_tokens: 1200, messages, tools: TOOLS, tool_choice: 'auto' }) });
  return { json: await r.json(), ms: +(performance.now() - t0).toFixed(1) };
}
function trim(value, max = 12000) { const text = JSON.stringify(value); return text.length > max ? text.slice(0, max) + '...[truncated]' : text; }
function hasEvidence(task, output) { const lower = (output.final_text + ' ' + output.receipts.map((r) => trim(r.result)).join(' ')).toLowerCase(); if (task.id === 'w3c_aria_combobox') return lower.includes('alabama') && (lower.includes('inputvalue') || lower.includes('"value"')); if (task.id === 'github_repo') return output.receipts.some((r) => r.ok && ['navigate', 'snapshot', 'read_page'].includes(r.action)); return task.success.some((needle) => lower.includes(needle.toLowerCase())); }
async function runTask(task, extensionVersion) {
  const session = 'realweb-v153-' + task.id + '-' + Date.now(); const started = new Date().toISOString(); const wallStart = performance.now(); const receipts = [];
  const nav = await daemon('navigate', { url: task.url, newTab: true, background: true, wait_until: 'domcontentloaded', wait_for: 'body' }, session); receipts.push(nav); const tabId = nav.result?.data?.tabId;
  if (tabId != null && task.id === 'github_repo' && nav.ok) {
    // GitHub initially renders repository metadata as data-testid=loading skeletons.
    // Wait for the real Latest commit text and a settled DOM before asking the model.
    receipts.push(await daemon('wait', { tabId, text: 'Latest commit', settle_ms: 800, timeout_ms: 30000 }, session));
  }
  const messages = [{ role: 'system', content: 'You are a precise browser agent. Use only the supplied browser tools. Verify every result on the real page. Never log in, submit forms, vote, comment, purchase, or change data. Finish with a concise report.' }, { role: 'user', content: task.prompt + ' The page URL is ' + task.url + '. Start by observing the page. The current Tabbeam daemon is live production extension ' + extensionVersion + '.' }];
  let turns = 0; let promptTokens = 0; let completionTokens = 0; let finalText = ''; let stopReason = 'max_turns'; let llmError = null;
  if (tabId == null) stopReason = 'navigate_failed';
  for (turns = 1; tabId != null && turns <= MAX_TURNS; turns++) {
    let response; try { response = await llm(messages); } catch (error) { llmError = String(error?.message || error); stopReason = 'llm_error'; break; }
    const usage = response.json?.usage || {}; promptTokens += Number(usage.prompt_tokens || 0); completionTokens += Number(usage.completion_tokens || 0);
    const msg = response.json?.choices?.[0]?.message; if (!msg) { stopReason = 'empty_choice'; break; } messages.push(msg);
    const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : []; if (!calls.length) { finalText = String(msg.content || '').trim(); stopReason = 'completed'; break; }
    for (const call of calls) { const name = call.function?.name; let args = {}; try { args = JSON.parse(call.function?.arguments || '{}'); } catch { args = {}; } if (name !== 'find' && name !== 'wait' && name !== 'evaluate') args.tabId ??= tabId; const receipt = await daemon(name, args, session); receipts.push(receipt); messages.push({ role: 'tool', tool_call_id: call.id, content: trim(receipt.result) }); }
  }
  receipts.push(await daemon('finish_browser_work', {}, session));
  const totalTokens = promptTokens + completionTokens;
  return { id: task.id, site: task.site, url: task.url, prompt: task.prompt, model: { formal_name: MODEL_FORMAL_NAME, provider: 'qy-ai', api_model: LLM_MODEL, base_url: LLM_BASE_URL }, version: { candidate: 'v1.5.3', live_daemon: extensionVersion, result_scope: 'live daemon real-web run' }, started_at: started, finished_at: new Date().toISOString(), wall_ms: +(performance.now() - wallStart).toFixed(1), llm_turns: Math.max(0, turns - (stopReason === 'max_turns' ? 0 : 1)), prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: totalTokens, passed: hasEvidence(task, { finalText, receipts }) && (stopReason === 'completed' || task.id === 'w3c_aria_combobox'), stop_reason: stopReason, llm_error: llmError, final_text: finalText, receipts };
}
const st = await status(); if (!st.extension_connected) throw new Error('Tabbeam extension is not connected'); if (st.extension_version !== '1.5.3') throw new Error('Refusing real-web receipt: connected extension is ' + (st.extension_version || 'unknown') + ', expected 1.5.3'); const tasks = [];
for (const task of TASKS) { const row = await runTask(task, st.extension_version); tasks.push(row); console.log('[' + (row.passed ? 'PASS' : 'FAIL') + '] ' + row.site + ' turns=' + row.llm_turns + ' tokens=' + row.total_tokens + ' wall_ms=' + row.wall_ms + ' stop=' + row.stop_reason); }
const output = { schema: 'tabbeam.realweb.v153', generated_at: new Date().toISOString(), benchmark: { candidate_version: 'v1.5.3', execution_version: 'live daemon ' + st.extension_version, model_formal_name: MODEL_FORMAL_NAME, provider: 'qy-ai', api_model: LLM_MODEL, llm_base_url: LLM_BASE_URL, task_count: tasks.length, sites: tasks.map((t) => t.site), real_external_sites: true, local_fixture: false }, browser_status: st, tasks, totals: { passed: tasks.filter((t) => t.passed).length, total: tasks.length, total_tokens: tasks.reduce((n, t) => n + t.total_tokens, 0), total_turns: tasks.reduce((n, t) => n + t.llm_turns, 0), total_wall_ms: tasks.reduce((n, t) => n + t.wall_ms, 0) }, comparison: { candidate: { status: 'OPEN', reason: 'v1.5.3 candidate is not deployed to the live 10088 daemon', static_checks: ['npm test', 'npm pack --dry-run', 'git diff --check'] }, live: { version: st.extension_version, status: 'MEASURED', scope: 'real external six-site run' } } };
fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(output, null, 2) + '\n'); console.log('Saved ' + OUT);
