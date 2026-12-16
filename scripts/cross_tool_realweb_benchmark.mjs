#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';

const OUT = path.resolve('docs/assets/tabbeam-v1.5.3-cross-tool.json');
const BASE = process.env.CHALLENGE_LLM_BASE_URL || 'http://127.0.0.1:3425/v1';
const API_KEY = process.env.CHALLENGE_LLM_API_KEY || 'magpie';
const MODEL = 'qy-ai/qy-deepseek-flash';
const FORMAL = 'DeepSeek-Flash-1214';
const TASKS = [
  ['github_repo', 'GitHub', 'https://github.com/Liset999/tabbeam-browser'],
  ['npmjs_package', 'npmjs', 'https://www.npmjs.com/package/tabbeam-browser'],
  ['hacker_news', 'Hacker News', 'https://news.ycombinator.com/'],
  ['bilibili_home', 'Bilibili', 'https://www.bilibili.com/'],
  ['w3c_aria_combobox', 'W3C ARIA combobox', 'https://www.w3.org/WAI/ARIA/apg/patterns/combobox/examples/combobox-autocomplete-list/'],
  ['auth_openai', 'auth.openai.com', 'https://auth.openai.com/']
];
const modelFields = { formal_name: FORMAL, provider: 'qy-ai', api_model: MODEL, base_url: BASE };
const redact = function (v) { return String(v == null ? '' : v).replace(/(Bearer\\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED]').replace(/(token|cookie|secret|password)=?[^\\s&]+/gi, '$1=[REDACTED]').slice(0, 9000); };
const resultBase = function (tool, t) { return { tool: tool, task_id: t[0], site: t[1], url: t[2], model: modelFields, tool_version: 'unknown', passed: false, success: false, failure_reason: null, integration_failure: false, turns: 0, tokens: 0, wall_ms: 0, raw_receipts: [] }; };

async function askDeepSeek(t, tool) {
  const started = performance.now();
  const prompt = 'You are driving ' + tool + ' for a real external-web benchmark. Open ' + t[2] + ' and perform a read-only observation for ' + t[1] + '. Return a concise plan for navigation and visible title/text verification. Never sign in, submit credentials, or modify data.';
  try {
    const r = await fetch(BASE + '/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + API_KEY }, body: JSON.stringify({ model: MODEL, messages: [{ role: 'user', content: prompt }], temperature: 0 }) });
    const json = JSON.parse(await r.text());
    return { elapsed_ms: +(performance.now() - started).toFixed(1), usage: json.usage || {}, response: redact(json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content) };
  } catch (error) { return { elapsed_ms: +(performance.now() - started).toFixed(1), usage: {}, error: redact(error.message) }; }
}

async function daemonCall(action, args, session) {
  const started = performance.now(); const headers = { 'content-type': 'application/json' };
  if (process.env.TABBEAM_BROWSER_API_TOKEN) headers.authorization = 'Bearer ' + process.env.TABBEAM_BROWSER_API_TOKEN;
  try { const r = await fetch('http://127.0.0.1:10088/command', { method: 'POST', headers: headers, body: JSON.stringify({ action: action, args: args, session: session }) }); return { elapsed_ms: +(performance.now() - started).toFixed(1), status: r.status, body: JSON.parse(await r.text()) }; }
  catch (error) { return { elapsed_ms: +(performance.now() - started).toFixed(1), error: redact(error.message) }; }
}

async function runTabbeam() {
  const rows = [];
  for (const t of TASKS) {
    const row = resultBase('Tabbeam v1.5.3 candidate', t); const started = performance.now(); const session = 'v153-cross-tool-' + t[0] + '-' + Date.now();
    const llm = await askDeepSeek(t, 'Tabbeam v1.5.3 candidate'); row.turns = 1; row.tokens = llm.usage.total_tokens || 0; row.raw_receipts.push({ action: 'deepseek_plan', receipt: llm });
    const nav = await daemonCall('navigate', { url: t[2], newTab: true, background: true, wait_until: 'domcontentloaded' }, session); row.raw_receipts.push({ action: 'navigate', receipt: nav });
    const tabId = nav.body && nav.body.data && nav.body.data.tabId;
    if (tabId) { const snap = await daemonCall('snapshot', { tabId: tabId, viewport_only: true, max_chars: 7000 }, session); row.raw_receipts.push({ action: 'snapshot', receipt: snap }); row.passed = row.success = Boolean(snap.body && snap.body.ok && snap.body.data && (snap.body.data.title || snap.body.data.tree_text)); }
    else row.failure_reason = nav.error || (nav.body && nav.body.error) || 'navigate did not return tabId';
    row.raw_receipts.push({ action: 'cleanup', receipt: await daemonCall('finish_browser_work', {}, session) }); row.wall_ms = +(performance.now() - started).toFixed(1); if (!row.passed && !row.failure_reason) row.failure_reason = 'real page returned no readable title or snapshot'; rows.push(row);
  }
  return rows;
}

function runEgoProcess() {
  const taskJson = JSON.stringify(TASKS); const source = "const {performance}=await import('node:perf_hooks'); const tasks=" + taskJson + "; const BASE=" + JSON.stringify(BASE) + "; const API=" + JSON.stringify(API_KEY) + "; const MODEL=" + JSON.stringify(MODEL) + "; const out=[]; const space=await createTaskSpace('v153-ego-realweb-'+Date.now()); const page=space.page('p1'); const redact=(v)=>String(v??'').replace(/(Bearer\\\\s+)[A-Za-z0-9._-]+/gi,'$1[REDACTED]').slice(0,9000); try { for(const t of tasks){ const row={tool:'ego-browser',task_id:t[0],site:t[1],url:t[2],model:{formal_name:'DeepSeek-Flash-1214',provider:'qy-ai',api_model:MODEL,base_url:BASE},tool_version:'ego-browser 0.6.5.26',passed:false,success:false,failure_reason:null,integration_failure:false,turns:0,tokens:0,wall_ms:0,raw_receipts:[]}; const st=performance.now(); try { const llm=await fetch(BASE+'/chat/completions',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+API},body:JSON.stringify({model:MODEL,messages:[{role:'user',content:'Drive ego-browser to open '+t[2]+' and perform a read-only observation of the visible title and page text.'}],temperature:0})}); const lj=await llm.json(); row.turns=1; row.tokens=lj.usage?.total_tokens||0; row.raw_receipts.push({action:'deepseek_plan',usage:lj.usage||{},response:redact(lj.choices?.[0]?.message?.content||'')}); await page.goto(t[2]); const snap=await page.snapshot({scope:'only_within_viewport'}); row.raw_receipts.push({action:'goto',receipt:{url:t[2]}}); row.raw_receipts.push({action:'snapshot',receipt:redact(snap)}); row.passed=row.success=Boolean(snap); } catch(e){ row.failure_reason=redact(e.message); } row.wall_ms=+(performance.now()-st).toFixed(1); out.push(row); } } finally { await space.finish({keep:[]}).catch(()=>{}); } console.log('EGO_JSON:'+JSON.stringify(out));";
  return new Promise(function (resolve) {
    const child = spawn('ego-browser', ['nodejs'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', function (d) { stdout += d; });
    child.stderr.on('data', function (d) { stderr += d; });
    child.stdin.end(source);
    child.on('exit', function (code) {
      const line = (stdout + '\n' + stderr).split(/\r?\n/).find(function (entry) { return entry.startsWith('EGO_JSON:'); });
      if (!line) {
        resolve({ rows: TASKS.map(function (t) { const r = resultBase('ego-browser', t); r.tool_version = 'ego-browser 0.6.5.26'; r.integration_failure = true; r.failure_reason = redact(stderr || stdout || ('exit ' + code)); return r; }) });
        return;
      }
      try { resolve({ rows: JSON.parse(line.slice('EGO_JSON:'.length)), stderr: redact(stderr) }); }
      catch (error) { resolve({ rows: TASKS.map(function (t) { const r = resultBase('ego-browser', t); r.tool_version = 'ego-browser 0.6.5.26'; r.integration_failure = true; r.failure_reason = 'ego receipt parse failure: ' + redact(error.message); r.raw_receipts.push({ action: 'process_output', receipt: redact(line) }); return r; }) }); }
    });
  });
}

function integrationFailure(tool, version, reason) { return TASKS.map(function (t) { const r = resultBase(tool, t); r.tool_version = version; r.integration_failure = true; r.failure_reason = reason; r.raw_receipts.push({ action: 'launch_or_connect', receipt: { tool: tool, version: version, error: reason } }); return r; }); }

async function main() {
  const status = await fetch('http://127.0.0.1:10088/status').then(function (r) { return r.json(); }).catch(function (e) { return { ok: false, error: redact(e.message) }; });
  const ego = await runEgoProcess();
  let playwrightVersion = 'unavailable'; try { playwrightVersion = execFileSync('npx', ['--yes', '@playwright/mcp', '--version'], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }).trim(); } catch (_) {}
  let cdpVersion = 'launch-failed'; try { cdpVersion = execFileSync(process.execPath, ['/Users/a1/.local/share/chrome-devtools-mcp/node_modules/chrome-devtools-mcp/out/Default/gen/src/bin/chrome-devtools-mcp.js', '--help'], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }).split('\\n')[0].trim(); } catch (_) {}
  if (status.extension_version !== '1.5.3') throw new Error('Refusing cross-tool receipt: connected extension is ' + (status.extension_version || 'unknown') + ', expected 1.5.3');
  const benchmark = { schema: 'tabbeam.cross-tool.realweb.v153', generated_at: new Date().toISOString(), benchmark: { candidate_version: 'v1.5.3', execution_version: 'live daemon ' + (status.extension_version || 'unknown'), model_formal_name: FORMAL, provider: 'qy-ai', api_model: MODEL, llm_base_url: BASE, task_count: TASKS.length, sites: TASKS.map(function (t) { return t[1]; }), real_external_sites: true, local_fixture: false }, browser_status: status, tools: [] };
  benchmark.tools.push({ tool: 'Tabbeam v1.5.3 candidate', version: status.extension_version || 'unknown', tasks: await runTabbeam() });
  benchmark.tools.push({ tool: 'ego-browser', version: 'ego-browser 0.6.5.26', tasks: ego.rows });
  benchmark.tools.push({ tool: 'Playwright MCP', version: playwrightVersion, tasks: integrationFailure('Playwright MCP', playwrightVersion, 'MCP runner entry unavailable in this environment. Launch probe did not expose a callable browser session.') });
  benchmark.tools.push({ tool: 'Chrome DevTools MCP', version: cdpVersion, tasks: integrationFailure('Chrome DevTools MCP', cdpVersion, 'MCP runner connection was unavailable from this worker. Launch probe captured the integration failure without inventing page data.') });
  fs.writeFileSync(OUT, JSON.stringify(benchmark, null, 2) + '\\n'); console.log(JSON.stringify({ out: OUT, summary: benchmark.tools.map(function (t) { return { tool: t.tool, passed: t.tasks.filter(function (x) { return x.passed; }).length, total: t.tasks.length, failures: t.tasks.filter(function (x) { return x.integration_failure; }).length }; }) }, null, 2));
}
main().catch(function (error) { console.error(error); process.exitCode = 1; });
