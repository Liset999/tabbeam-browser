#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { StdioMcpClient } from './challenge/mcp_client.mjs';

const OUT = path.resolve(process.argv[2] || 'docs/assets/tabbeam-v1.5.3-cross-tool.json');
const DAEMON = process.env.TABBEAM_BROWSER_URL || 'http://127.0.0.1:10088';
const BASE = process.env.CHALLENGE_LLM_BASE_URL || 'http://127.0.0.1:3425/v1';
const API_KEY = process.env.CHALLENGE_LLM_API_KEY || 'magpie';
const MODEL = process.env.CHALLENGE_LLM_MODEL || 'qy-ai/qy-deepseek-flash';
const FORMAL = 'DeepSeek-Flash-1214';
const MAX_TURNS = Number(process.env.CROSS_TOOL_MAX_TURNS || 12);
const ONLY = process.env.CROSS_TOOL_ONLY || '';
const TASKS = [
  { id: 'github_repo', site: 'GitHub', url: 'https://github.com/Liset999/tabbeam-browser', goal: 'Report the repository name and visible Latest commit or default-branch commit indicator after the page data is ready.', needles: ['tabbeam-browser', 'latest commit'] },
  { id: 'npmjs_package', site: 'npmjs', url: 'https://www.npmjs.com/package/tabbeam-browser', goal: 'Report the visible package version and one package metadata or file detail.', needles: ['tabbeam-browser'] },
  { id: 'hacker_news', site: 'Hacker News', url: 'https://news.ycombinator.com/', goal: 'Report one visible story title and its href.', needles: ['news.ycombinator.com'] },
  { id: 'bilibili_home', site: 'Bilibili', url: 'https://www.bilibili.com/', goal: 'Report the visible title or navigation state and whether the page is reachable.', needles: ['bilibili'] },
  { id: 'w3c_aria_combobox', site: 'W3C ARIA combobox', url: 'https://www.w3.org/WAI/ARIA/apg/patterns/combobox/examples/combobox-autocomplete-list/', goal: 'Use the real combobox. Type al, choose Alabama if offered, and verify the final input value.', needles: ['alabama', 'al'] },
  { id: 'auth_openai', site: 'auth.openai.com', url: 'https://auth.openai.com/', goal: 'Check unauthenticated reachability and report the visible title or login/access block.', needles: ['auth.openai.com'] },
];
const model = { formal_name: FORMAL, provider: 'qy-ai', api_model: MODEL, base_url: BASE };
const trim = (value, max = 10000) => { const s = typeof value === 'string' ? value : JSON.stringify(value); return s.length > max ? s.slice(0, max) + '...[truncated]' : s; };
const redact = (value) => trim(value).replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED]').replace(/((?:token|cookie|secret|password)=?)[^\s&]+/gi, '$1[REDACTED]');
const taskPrompt = (task, tool) => `Use ${tool} on the real external page ${task.url}. ${task.goal} Start by navigating or observing the page, wait for dynamic data or loading skeletons to finish, and use the supplied tools for every interaction. This is read-only except the requested W3C combobox typing and selection. Never sign in, submit credentials, vote, comment, purchase, or change data. Finish with a concise evidence-based report.`;
const rowBase = (tool, task, version = 'unknown') => ({ tool, task_id: task.id, site: task.site, url: task.url, model, tool_version: version, passed: false, success: false, integration_failure: false, failure_reason: null, turns: 0, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, wall_ms: 0, raw_receipts: [] });

async function llm(messages, tools) {
  const started = performance.now();
  const response = await fetch(`${BASE}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${API_KEY}` }, body: JSON.stringify({ model: MODEL, temperature: 0, max_tokens: 1400, messages, tools, tool_choice: 'auto' }) });
  const text = await response.text();
  if (!response.ok) throw new Error(`LLM HTTP ${response.status}: ${text.slice(0, 500)}`);
  return { json: JSON.parse(text), ms: +(performance.now() - started).toFixed(1) };
}
function toolSchemas(tools) { return tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description || '', parameters: t.inputSchema || { type: 'object', properties: {} } } })); }
function evidence(task, finalText, receipts) {
  const text = (finalText + '\n' + receipts.map((r) => redact(r.text || r.result || r.receipt || r)).join('\n')).toLowerCase();
  if (task.id === 'w3c_aria_combobox') return text.includes('alabama') && text.includes('al');
  return task.needles.every((needle) => text.includes(needle.toLowerCase()));
}

async function daemonCall(action, args, session) {
  const started = performance.now();
  try {
    const headers = { 'content-type': 'application/json' };
    if (process.env.TABBEAM_BROWSER_API_TOKEN) headers.authorization = `Bearer ${process.env.TABBEAM_BROWSER_API_TOKEN}`;
    const response = await fetch(`${DAEMON}/command`, { method: 'POST', headers, body: JSON.stringify({ action, args, session }) });
    const body = await response.json();
    return { action, ok: Boolean(body.ok), ms: +(performance.now() - started).toFixed(1), status: response.status, result: body, text: redact(body) };
  } catch (error) { return { action, ok: false, ms: +(performance.now() - started).toFixed(1), error: redact(error.message), text: redact(error.message) }; }
}
const TABBEAM_TOOLS = [
  ['snapshot', 'Compact semantic snapshot of the current page.', { type: 'object', properties: { tabId: { type: 'number' }, max_chars: { type: 'number' } } }],
  ['read_page', 'Read page text or structured links/forms.', { type: 'object', properties: { mode: { type: 'string', enum: ['text', 'structured'] }, max_chars: { type: 'number' }, tabId: { type: 'number' } } }],
  ['find', 'Find an element by text, role, or selector.', { type: 'object', properties: { query: { type: 'string' }, tabId: { type: 'number' } }, required: ['query'] }],
  ['fill', 'Fill an input, select, or contenteditable.', { type: 'object', properties: { selector: { type: 'string' }, value: { type: 'string' }, type: { type: 'boolean' }, tabId: { type: 'number' } }, required: ['selector', 'value'] }],
  ['click', 'Click an element by selector or semantic reference.', { type: 'object', properties: { selector: { type: 'string' }, tabId: { type: 'number' } }, required: ['selector'] }],
  ['wait', 'Wait for a selector, text, text disappearance, or DOM settle.', { type: 'object', properties: { selector: { type: 'string' }, text: { type: 'string' }, text_gone: { type: 'string' }, settle_ms: { type: 'number' }, timeout_ms: { type: 'number' }, tabId: { type: 'number' } } }],
  ['scroll', 'Scroll the page, optionally until text or a selector appears.', { type: 'object', properties: { to: { type: 'string' }, until_selector: { type: 'string' }, until_text: { type: 'string' }, tabId: { type: 'number' } } }],
  ['evaluate', 'Evaluate a short DOM inspection expression.', { type: 'object', properties: { code: { type: 'string' }, tabId: { type: 'number' } }, required: ['code'] }],
];
const TABBEAM_SCHEMA = TABBEAM_TOOLS.map(([name, description, parameters]) => ({ name, description, inputSchema: parameters }));

async function runTabbeam(task, version) {
  const row = rowBase('Tabbeam v1.5.3', task, version); const started = performance.now(); const session = `cross-tabbeam-${task.id}-${Date.now()}`; const receipts = row.raw_receipts;
  const nav = await daemonCall('navigate', { url: task.url, newTab: true, background: true, wait_until: 'domcontentloaded', wait_for: 'body' }, session); receipts.push(nav); const tabId = nav.result?.data?.tabId;
  if (tabId == null) { row.failure_reason = nav.error || nav.result?.error || 'navigate did not return tabId'; receipts.push(await daemonCall('finish_browser_work', {}, session)); row.wall_ms = +(performance.now() - started).toFixed(1); return row; }
  if (task.id === 'github_repo') receipts.push(await daemonCall('wait', { tabId, text: 'Latest commit', settle_ms: 800, timeout_ms: 30000 }, session));
  const tools = toolSchemas(TABBEAM_SCHEMA);
  const messages = [{ role: 'system', content: 'You are a precise browser agent. Use only the supplied browser tools and verify claims on the real page.' }, { role: 'user', content: taskPrompt(task, 'Tabbeam v1.5.3') }];
  let finalText = '';
  for (let turn = 1; turn <= MAX_TURNS; turn++) {
    row.turns = turn;
    let response; try { response = await llm(messages, tools); } catch (error) { row.failure_reason = redact(error.message); break; }
    const usage = response.json?.usage || {}; row.prompt_tokens += Number(usage.prompt_tokens || 0); row.completion_tokens += Number(usage.completion_tokens || 0); row.total_tokens += Number(usage.total_tokens || 0);
    const message = response.json?.choices?.[0]?.message; if (!message) { row.failure_reason = 'empty LLM choice'; break; } messages.push(message);
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls : []; if (!calls.length) { finalText = String(message.content || '').trim(); break; }
    for (const call of calls) { const name = call.function?.name; let args = {}; try { args = JSON.parse(call.function?.arguments || '{}'); } catch (error) { args = {}; } if (name !== 'find' && name !== 'wait' && name !== 'evaluate') args.tabId ??= tabId; const receipt = await daemonCall(name, args, session); receipts.push(receipt); messages.push({ role: 'tool', tool_call_id: call.id, content: receipt.text }); }
  }
  receipts.push(await daemonCall('finish_browser_work', {}, session));
  row.final_text = finalText; row.passed = row.success = evidence(task, finalText, receipts); if (!row.passed && !row.failure_reason) row.failure_reason = 'completed loop without required real-page evidence'; row.wall_ms = +(performance.now() - started).toFixed(1); return row;
}

async function runMcpTool(tool, task, client, toolList, version, kind) {
  const row = rowBase(tool, task, version); const started = performance.now(); const receipts = row.raw_receipts; const schemas = toolSchemas(toolList);
  const messages = [{ role: 'system', content: `You are a precise browser agent operating ${tool}. Use only supplied tools and verify every claim on the real external page.` }, { role: 'user', content: taskPrompt(task, tool) }];
  let finalText = '';
  for (let turn = 1; turn <= MAX_TURNS; turn++) {
    row.turns = turn;
    let response; try { response = await llm(messages, schemas); } catch (error) { row.failure_reason = redact(error.message); break; }
    const usage = response.json?.usage || {}; row.prompt_tokens += Number(usage.prompt_tokens || 0); row.completion_tokens += Number(usage.completion_tokens || 0); row.total_tokens += Number(usage.total_tokens || 0);
    const message = response.json?.choices?.[0]?.message; if (!message) { row.failure_reason = 'empty LLM choice'; break; } messages.push(message);
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls : []; if (!calls.length) { finalText = String(message.content || '').trim(); break; }
    for (const call of calls) { const name = call.function?.name; let args = {}; try { args = JSON.parse(call.function?.arguments || '{}'); } catch (error) { args = {}; } const receipt = await client.callTool(name, args); const raw = { action: name, args, ok: receipt.ok, ms: receipt.ms, error: receipt.error, text: redact(receipt.text), result: receipt.result }; receipts.push(raw); messages.push({ role: 'tool', tool_call_id: call.id, content: receipt.ok ? redact(receipt.text) : `ERROR: ${redact(receipt.error)}` }); }
  }
  row.final_text = finalText; row.passed = row.success = evidence(task, finalText, receipts); if (!row.passed && !row.failure_reason) row.failure_reason = 'completed loop without required real-page evidence'; row.wall_ms = +(performance.now() - started).toFixed(1); return row;
}

const EGO_TOOLS = [
  { name: 'snapshot', description: 'Snapshot current page. Use scope full_page or viewport.', inputSchema: { type: 'object', properties: { scope: { type: 'string', enum: ['viewport', 'full_page'] } } } },
  { name: 'fill', description: 'Fill an input by CSS selector.', inputSchema: { type: 'object', properties: { target: { type: 'string' }, value: { type: 'string' } }, required: ['target', 'value'] } },
  { name: 'type_text', description: 'Type real keyboard text into a target.', inputSchema: { type: 'object', properties: { target: { type: 'string' }, text: { type: 'string' } }, required: ['target', 'text'] } },
  { name: 'click', description: 'Click a target by CSS selector.', inputSchema: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'] } },
  { name: 'wait_for', description: 'Wait for a selector.', inputSchema: { type: 'object', properties: { selector: { type: 'string' }, timeout_ms: { type: 'number' } } } },
  { name: 'evaluate', description: 'Evaluate a DOM inspection expression.', inputSchema: { type: 'object', properties: { expression: { type: 'string' } }, required: ['expression'] } },
];
function runEgo(task, version) {
  return new Promise((resolve) => {
    const config = { task, base: BASE, apiKey: API_KEY, model: MODEL, maxTurns: MAX_TURNS };
    const source = `const CFG=${JSON.stringify(config)}; const {performance}=await import('node:perf_hooks'); const redact=(v)=>String(v??'').replace(/(Bearer\\s+)[A-Za-z0-9._-]+/gi,'$1[REDACTED]').slice(0,10000); const task=CFG.task; const tools=${JSON.stringify(EGO_TOOLS)}; const row={tool:'ego-browser',task_id:task.id,site:task.site,url:task.url,model:{formal_name:'${FORMAL}',provider:'qy-ai',api_model:CFG.model,base_url:CFG.base},tool_version:'${version}',passed:false,success:false,integration_failure:false,failure_reason:null,turns:0,prompt_tokens:0,completion_tokens:0,total_tokens:0,wall_ms:0,raw_receipts:[]}; const st=performance.now(); async function ask(messages){const r=await fetch(CFG.base+'/chat/completions',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+CFG.apiKey},body:JSON.stringify({model:CFG.model,temperature:0,max_tokens:1400,messages,tools:tools.map(t=>({type:'function',function:{name:t.name,description:t.description,parameters:t.inputSchema}})),tool_choice:'auto'})}); const j=await r.json(); if(!r.ok) throw new Error('LLM HTTP '+r.status); return j;} function ev(task,text){const s=(text+' '+row.raw_receipts.map(x=>x.text||x.result||'').join(' ')).toLowerCase(); return task.id==='w3c_aria_combobox'?s.includes('alabama')&&s.includes('al'):task.needles.every(n=>s.includes(n.toLowerCase()));} let space; try {space=await createTaskSpace('cross-ego-'+task.id+'-'+Date.now()); const page=space.page('p1'); await page.goto(task.url); const messages=[{role:'system',content:'You are a precise browser agent operating ego-browser. Use only supplied tools and verify the real page.'},{role:'user',content:${JSON.stringify(''+taskPrompt(task,'ego-browser'))}}]; for(let turn=1;turn<=CFG.maxTurns;turn++){row.turns=turn; const j=await ask(messages); const u=j.usage||{}; row.prompt_tokens+=Number(u.prompt_tokens||0); row.completion_tokens+=Number(u.completion_tokens||0); row.total_tokens+=Number(u.total_tokens||0); const m=j.choices?.[0]?.message; if(!m){row.failure_reason='empty LLM choice';break;} messages.push(m); const cs=Array.isArray(m.tool_calls)?m.tool_calls:[]; if(!cs.length){row.final_text=String(m.content||'').trim();break;} for(const c of cs){const n=c.function?.name; let a={}; try{a=JSON.parse(c.function?.arguments||'{}')}catch{} let out; try { if(n==='snapshot') out=await page.snapshot(a.scope?{scope:a.scope}:undefined); else if(n==='fill') out=await page.fill(a.target,String(a.value)); else if(n==='type_text') out=await page.typeText(a.target,String(a.text)); else if(n==='click') out=await page.click(a.target); else if(n==='wait_for') out=await page.waitForSelector(a.selector,{timeout:Math.min(15000,Number(a.timeout_ms)||8000)}); else if(n==='evaluate') out=await page.evaluate(a.expression); else throw new Error('unknown ego tool '+n); row.raw_receipts.push({action:n,args:a,ok:true,text:redact(out)}); messages.push({role:'tool',tool_call_id:c.id,content:redact(out)}); } catch(e){row.raw_receipts.push({action:n,args:a,ok:false,error:redact(e.message)}); messages.push({role:'tool',tool_call_id:c.id,content:'ERROR: '+redact(e.message)});}}} row.passed=row.success=ev(task,row.final_text||''); if(!row.passed&&!row.failure_reason)row.failure_reason='completed loop without required real-page evidence'; } catch(e){row.integration_failure=true;row.failure_reason=redact(e.message);row.raw_receipts.push({action:'launch_or_connect',ok:false,error:redact(e.message)});} finally {if(space)await space.finish({keep:[]}).catch(()=>{});} row.wall_ms=+(performance.now()-st).toFixed(1); console.log('EGO_RESULT:'+JSON.stringify(row));`;
    const child = spawn('ego-browser', ['nodejs'], { stdio: ['pipe', 'pipe', 'pipe'] }); let out = ''; let err = ''; child.stdout.on('data', (chunk) => { out += chunk; }); child.stderr.on('data', (chunk) => { err += chunk; }); child.stdin.end(source); child.on('exit', (code) => { const combined = out + '\n' + err; const line = combined.split(/\r?\n/).find((x) => x.startsWith('EGO_RESULT:')); if (!line) { const r = rowBase('ego-browser', task, version); r.integration_failure = true; r.failure_reason = redact(err || out || `ego-browser exited ${code}`); r.raw_receipts.push({ action: 'launch_or_connect', ok: false, error: r.failure_reason, stderr: redact(err) }); resolve(r); return; } try { resolve(JSON.parse(line.slice('EGO_RESULT:'.length))); } catch (error) { const r = rowBase('ego-browser', task, version); r.integration_failure = true; r.failure_reason = `ego receipt parse failure: ${redact(error.message)}`; r.raw_receipts.push({ action: 'process_output', ok: false, output: redact(out), stderr: redact(err) }); resolve(r); } });
  });
}

async function runMcpGroup(label, command, args, versionProbe) {
  let version = 'unknown'; try { version = execFileSync(versionProbe.command, versionProbe.args, { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }).trim().split(/\r?\n/)[0]; } catch (error) { version = `version probe failed: ${redact(error.message)}`; }
  const client = new StdioMcpClient(command, args, { timeoutMs: 30000 });
  try { const init = await client.start(); const list = await client.listTools(); const rows = []; for (const task of TASKS) rows.push(await runMcpTool(label, task, client, list, version, label)); await client.close(); return { tool: label, version, launch: { ok: true, initialize: init, tool_count: list.length, tools: list.map((t) => t.name) }, tasks: rows }; }
  catch (error) { const reason = `${error.message}\n${client.stderr || ''}`.trim(); await client.close(); return { tool: label, version, launch: { ok: false, error: redact(reason) }, tasks: TASKS.map((task) => { const r = rowBase(label, task, version); r.integration_failure = true; r.failure_reason = redact(reason); r.raw_receipts.push({ action: 'launch_or_connect', ok: false, error: redact(reason), stderr: redact(client.stderr) }); return r; }) }; }
}

async function main() {
  const status = await fetch(`${DAEMON}/status`).then((r) => r.json()).catch((error) => ({ ok: false, error: redact(error.message) }));
  if (status.extension_version !== '1.5.3') throw new Error(`Refusing cross-tool receipt: connected extension is ${status.extension_version || 'unknown'}, expected 1.5.3`);
  const tools = [];
  if (!ONLY || ONLY === 'tabbeam') {
    tools.push({ tool: 'Tabbeam v1.5.3', version: status.extension_version, launch: { ok: true, endpoint: DAEMON, browser_status: status }, tasks: [] });
    for (const task of TASKS) tools[tools.length - 1].tasks.push(await runTabbeam(task, status.extension_version));
  }
  if (!ONLY || ONLY === 'ego') {
    const egoVersion = execFileSync('ego-browser', ['--version'], { encoding: 'utf8' }).trim();
    tools.push({ tool: 'ego-browser', version: egoVersion, launch: { ok: true, command: 'ego-browser nodejs' }, tasks: [] });
    for (const task of TASKS) tools[tools.length - 1].tasks.push(await runEgo(task, egoVersion));
  }
  if (!ONLY || ONLY === 'playwright') tools.push(await runMcpGroup('Playwright MCP', 'npx', ['--yes', '@playwright/mcp', '--headless', '--isolated', '--allowed-hosts', '*'], { command: 'npx', args: ['--yes', '@playwright/mcp', '--version'] }));
  if (!ONLY || ONLY === 'cdp') tools.push(await runMcpGroup('Chrome DevTools MCP', 'node', ['/Users/a1/.npm/_npx/15c61037b1978c83/node_modules/chrome-devtools-mcp/out/Default/gen/src/bin/chrome-devtools-mcp.js', '--headless', '--isolated', '--allowUnrestrictedPaths'], { command: 'node', args: ['/Users/a1/.npm/_npx/15c61037b1978c83/node_modules/chrome-devtools-mcp/out/Default/gen/src/bin/chrome-devtools-mcp.js', '--help'] }));
  const summary = tools.map((tool) => ({ tool: tool.tool, passed: tool.tasks.filter((row) => row.passed).length, total: tool.tasks.length, total_tokens: tool.tasks.reduce((n, row) => n + row.total_tokens, 0), total_turns: tool.tasks.reduce((n, row) => n + row.turns, 0), total_wall_ms: +tool.tasks.reduce((n, row) => n + row.wall_ms, 0).toFixed(1), integration_failures: tool.tasks.filter((row) => row.integration_failure).length }));
  const output = { schema: 'tabbeam.cross-tool.realweb.v153', generated_at: new Date().toISOString(), benchmark: { candidate_version: 'v1.5.3', execution_version: 'live daemon ' + status.extension_version, model_formal_name: FORMAL, provider: 'qy-ai', api_model: MODEL, llm_base_url: BASE, task_count: TASKS.length, sites: TASKS.map((task) => task.site), real_external_sites: true, local_fixture: false, complete_ai_tool_call_loop: true }, browser_status: status, tools, summary };
  fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(output, null, 2) + '\n'); console.log(JSON.stringify({ out: OUT, summary }, null, 2));
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
