#!/usr/bin/env node
// Measure snapshot scaling (10..3000 cards) across Tabbeam 1.4.7, Playwright,
// Chrome DevTools MCP, and ego-browser, plus multi-step batch scaling (1..12 steps).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { StdioMcpClient } from './challenge/mcp_client.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const OUT = path.join(ROOT, 'docs', 'assets', 'scaling-v1.4.7-compare.json');
const PLAYWRIGHT_EXECUTABLE = '/Users/a1/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell';
const PLAYWRIGHT_PATH = '/Users/a1/.npm/_npx/519d1f2b0323372e/node_modules/playwright/index.mjs';
const CDP_MCP_BIN = '/Users/a1/.npm/_npx/15c61037b1978c83/node_modules/chrome-devtools-mcp/out/Default/gen/src/bin/chrome-devtools-mcp.js';
const SIZES = [10, 30, 100, 300, 1000, 3000];
const ROUNDS = 5;

function fixture(cards) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Scaling Fixture ${cards}</title></head><body>
<header><h1>Browser Scaling Benchmark ${cards}</h1><nav aria-label="Main"><a href="#a">Overview</a><a href="#b">Docs</a><a href="#c">Pricing</a></nav></header>
<main><section id="controls">
<label for="q">Query</label><input id="q" type="text" placeholder="Search..."/>
<select id="cat"><option value="all">All</option><option value="mcp">MCP</option></select>
<button id="go" type="button">Apply</button><div id="out" role="status">Idle</div>
</section><section id="cards"></section></main>
<script>const c=document.getElementById('cards');for(let i=1;i<=${cards};i++){const d=document.createElement('article');d.innerHTML='<h3>Item #'+i+'</h3><p>Card payload sample '+(i*13)+'ms active</p><button data-i="'+i+'">Inspect #'+i+'</button>';c.appendChild(d);}
document.getElementById('go').addEventListener('click',()=>{document.getElementById('out').textContent='DONE:'+document.getElementById('q').value;});</script></body></html>`;
}

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const m = /\/cards\/(\d+)/.exec(req.url || '');
      const n = m ? Number(m[1]) : 30;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(fixture(n));
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}

function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? +s[m].toFixed(2) : +((s[m - 1] + s[m]) / 2).toFixed(2);
}

async function tbCall(action, args, session) {
  const t0 = performance.now();
  const resp = await fetch('http://127.0.0.1:10088/command', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, args, session }),
  });
  const text = await resp.text();
  return { ms: performance.now() - t0, bytes: Buffer.byteLength(text, 'utf8'), json: JSON.parse(text) };
}

async function measureTabbeam(base) {
  const session = `scale-tb-${Date.now()}`;
  const out = [];
  try {
    for (const cards of SIZES) {
      const nav = await tbCall('navigate', { url: `${base}/cards/${cards}`, newTab: true, background: true }, session);
      const tabId = nav.json.data.tabId;
      const dom = await tbCall('evaluate', { tabId, code: 'document.documentElement.outerHTML.length' }, session);
      await tbCall('snapshot', { tabId }, session); // warm-up
      const times = [];
      let bytes = 0;
      for (let r = 0; r < ROUNDS; r++) {
        const res = await tbCall('snapshot', { tabId }, session);
        times.push(res.ms);
        bytes = res.bytes;
      }
      out.push({ cards, dom_chars: dom.json.data.result, ms: median(times), bytes });
      await tbCall('close_tab', { tabId }, session);
    }
  } finally {
    await tbCall('finish_browser_work', {}, session).catch(() => {});
  }
  return out;
}

async function measurePlaywright(base) {
  const { chromium } = await import(PLAYWRIGHT_PATH);
  const browser = await chromium.launch({
    headless: true,
    executablePath: fs.existsSync(PLAYWRIGHT_EXECUTABLE) ? PLAYWRIGHT_EXECUTABLE : undefined,
  });
  const out = [];
  try {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    for (const cards of SIZES) {
      await page.goto(`${base}/cards/${cards}`, { waitUntil: 'domcontentloaded' });
      await page.locator('body').ariaSnapshot(); // warm-up
      const times = [];
      let bytes = 0;
      for (let r = 0; r < ROUNDS; r++) {
        const t0 = performance.now();
        const snap = await page.locator('body').ariaSnapshot();
        times.push(performance.now() - t0);
        bytes = Buffer.byteLength(JSON.stringify(snap), 'utf8');
      }
      out.push({ cards, ms: median(times), bytes });
    }
    await ctx.close();
  } finally {
    await browser.close();
  }
  return out;
}

async function measureCdpMcp(base) {
  const mcp = new StdioMcpClient('node', [CDP_MCP_BIN, '--headless', '--isolated', '--allowUnrestrictedPaths'], { timeoutMs: 25000 });
  await mcp.start();
  const out = [];
  try {
    const np = await mcp.callTool('new_page', { url: `${base}/cards/10`, background: true });
    const m = /(\d+):/.exec(np.text || '');
    const pageId = m ? Number(m[1]) : 1;
    for (const cards of SIZES) {
      await mcp.callTool('navigate_page', { type: 'url', url: `${base}/cards/${cards}`, pageId });
      await mcp.callTool('take_snapshot', { pageId }); // warm-up
      const times = [];
      let bytes = 0;
      for (let r = 0; r < ROUNDS; r++) {
        const res = await mcp.callTool('take_snapshot', { pageId });
        times.push(res.ms);
        bytes = res.bytes;
      }
      out.push({ cards, ms: median(times), bytes });
    }
  } finally {
    await mcp.close();
  }
  return out;
}

async function measureEgo(base) {
  const script = `
const { performance } = await import('node:perf_hooks');
const SIZES = ${JSON.stringify(SIZES)};
const ROUNDS = ${ROUNDS};
const base = ${JSON.stringify(base)};
function median(arr){const s=[...arr].sort((a,b)=>a-b);const m=Math.floor(s.length/2);return s.length%2?+s[m].toFixed(2):+((s[m-1]+s[m])/2).toFixed(2);}
const task = await createTaskSpace('scale-ego-' + Date.now());
const page = task.page('p1');
const out = [];
try {
  for (const cards of SIZES) {
    await page.goto(base + '/cards/' + cards);
    await page.snapshot({ scope: 'full_page' });
    const times = [];
    let bytes = 0;
    for (let r = 0; r < ROUNDS; r++) {
      const t0 = performance.now();
      const s = await page.snapshot({ scope: 'full_page' });
      times.push(performance.now() - t0);
      bytes = Buffer.byteLength(typeof s === 'string' ? s : JSON.stringify(s), 'utf8');
    }
    out.push({ cards, ms: median(times), bytes });
  }
} finally {
  await task.finish({ keep: [] }).catch(() => {});
}
console.log('EGO_JSON:' + JSON.stringify(out));
`;
  return new Promise((resolve, reject) => {
    const child = spawn('ego-browser', ['nodejs'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.stdin.end(script);
    child.on('exit', (code) => {
      const m = (stdout + '\n' + stderr).match(/EGO_JSON:(\[[^\n\r]+\])/);
      if (code === 0 && m) resolve(JSON.parse(m[1]));
      else reject(new Error(`ego failed (${code}): ${stderr || stdout}`));
    });
  });
}

async function measureBatchSteps(base) {
  const counts = [1, 2, 4, 8, 12];
  const session = `scale-batch-${Date.now()}`;
  const out = [];
  try {
    const nav = await tbCall('navigate', { url: `${base}/cards/30`, newTab: true, background: true }, session);
    const tabId = nav.json.data.tabId;
    for (const n of counts) {
      const stepActions = [];
      for (let i = 0; i < n; i++) {
        stepActions.push(i % 2 === 0
          ? { action: 'fill', args: { selector: '#q', value: `step-${i}` } }
          : { action: 'click', args: { selector: '#go' } });
      }
      // sequential
      const seqTimes = [];
      let seqBytes = 0;
      for (let r = 0; r < 3; r++) {
        let b = 0;
        const t0 = performance.now();
        for (const st of stepActions) {
          const res = await tbCall(st.action, { tabId, ...st.args }, session);
          b += res.bytes;
        }
        seqTimes.push(performance.now() - t0);
        seqBytes = b;
      }
      // batch
      const batchTimes = [];
      let batchBytes = 0;
      const bSteps = stepActions.map((s) => ({ action: s.action, args: { tabId, ...s.args } }));
      for (let r = 0; r < 3; r++) {
        const res = await tbCall('batch', { tabId, steps: bSteps, compact: true }, session);
        batchTimes.push(res.ms);
        batchBytes = res.bytes;
      }
      out.push({ steps: n, seq_ms: median(seqTimes), seq_bytes: seqBytes, batch_ms: median(batchTimes), batch_bytes: batchBytes });
    }
  } finally {
    await tbCall('finish_browser_work', {}, session).catch(() => {});
  }
  return out;
}

async function main() {
  const srv = await startServer();
  try {
    console.log('Measuring Tabbeam 1.4.7...');
    const tabbeam = await measureTabbeam(srv.base);
    console.log('Measuring Playwright...');
    const playwright = await measurePlaywright(srv.base);
    console.log('Measuring Chrome DevTools MCP...');
    const cdp_mcp = await measureCdpMcp(srv.base);
    console.log('Measuring ego-browser...');
    let ego = null;
    try { ego = await measureEgo(srv.base); } catch (e) { console.warn('ego skipped:', e.message); }
    console.log('Measuring batch vs seq step curves...');
    const batch_scaling = await measureBatchSteps(srv.base);

    const payload = {
      generated_at: new Date().toISOString(),
      sizes: SIZES,
      rounds: ROUNDS,
      snapshot_scaling: { tabbeam, playwright, cdp_mcp, ...(ego ? { ego } : {}) },
      batch_scaling,
    };
    fs.writeFileSync(OUT, JSON.stringify(payload, null, 2) + '\n');
    console.log('Saved:', OUT);
  } finally {
    srv.server.close();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
