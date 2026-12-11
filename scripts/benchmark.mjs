#!/usr/bin/env node
import http from 'node:http';
import { performance } from 'node:perf_hooks';

const DAEMON_HOST = process.env.TABBEAM_BROWSER_HOST || process.env.LANBO_BRIDGE_HOST || '127.0.0.1';
const DAEMON_PORT = process.env.TABBEAM_BROWSER_PORT || process.env.LANBO_BRIDGE_PORT || 10088;
const DAEMON_URL = process.env.TABBEAM_BROWSER_URL || `http://${DAEMON_HOST}:${DAEMON_PORT}`;
const API_TOKEN = process.env.TABBEAM_BROWSER_API_TOKEN || process.env.LANBO_BRIDGE_API_TOKEN || '';

const FIXTURE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Tabbeam Benchmark Fixture</title>
</head>
<body>
  <header>
    <h1>Browser Automation Benchmark Fixture</h1>
    <nav aria-label="Main navigation">
      <a href="#overview">Overview</a>
      <a href="#pricing">Pricing</a>
      <a href="#docs">Docs</a>
      <a href="#faq">FAQ</a>
      <a href="#status">Status</a>
    </nav>
  </header>
  <main>
    <section id="search-box">
      <label for="query">Search package</label>
      <input id="query" name="query" type="text" placeholder="Type package name..." />
      <select id="category" aria-label="Category">
        <option value="all">All</option>
        <option value="mcp">MCP</option>
        <option value="cli">CLI</option>
      </select>
      <button id="run-search" type="button">Run Search</button>
      <div id="result" role="status" aria-live="polite">Idle</div>
    </section>
    <section id="cards"></section>
  </main>
  <script>
    const cards = document.getElementById('cards');
    for (let i = 1; i <= 30; i++) {
      const div = document.createElement('article');
      div.innerHTML = '<h3>Item #' + i + '</h3><p>Benchmark card payload with metadata, latency sample ' + (i * 13) + 'ms and status active.</p><button data-item="' + i + '">Inspect #' + i + '</button>';
      cards.appendChild(div);
    }
    document.getElementById('run-search').addEventListener('click', () => {
      const q = document.getElementById('query').value.trim();
      const cat = document.getElementById('category').value;
      document.getElementById('result').textContent = 'DONE: query=' + q + ' category=' + cat + ' matches=3';
    });
  </script>
</body>
</html>`;

async function callDaemon(action, args = {}, session = 'tabbeam-bench') {
  const headers = { 'Content-Type': 'application/json' };
  if (API_TOKEN) headers.Authorization = `Bearer ${API_TOKEN}`;
  const t0 = performance.now();
  const resp = await fetch(`${DAEMON_URL}/command`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ action, args, session }),
  });
  const text = await resp.text();
  const ms = performance.now() - t0;
  return { ms, bytes: Buffer.byteLength(text, 'utf8'), json: JSON.parse(text) };
}

function startFixtureServer() {
  return new Promise((resolve) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(FIXTURE_HTML);
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}/bench_page.html` });
    });
  });
}

function printTable(title, rows) {
  console.log(`\n=== ${title} ===`);
  let totalMs = 0;
  let totalBytes = 0;
  for (const r of rows) {
    totalMs += r.ms;
    totalBytes += r.bytes;
    console.log(`  ${r.name.padEnd(16)} ${r.ms.toFixed(1).padStart(7)} ms | ${String(r.bytes).padStart(7)} B | ok=${r.ok} | ${r.note || ''}`);
  }
  console.log(`  ${'TOTAL'.padEnd(16)} ${totalMs.toFixed(1).padStart(7)} ms | ${String(totalBytes).padStart(7)} B (~${Math.floor(totalBytes / 4)} tok est)`);
}

async function main() {
  const args = process.argv.slice(2);
  const urlIdx = args.indexOf('--url');
  const remoteUrl = urlIdx >= 0 && args[urlIdx + 1] ? args[urlIdx + 1] : 'https://github.com/Liset999/tabbeam-browser';
  const skipRemote = args.includes('--local-only');

  const statusResp = await fetch(`${DAEMON_URL}/status`, API_TOKEN ? { headers: { Authorization: `Bearer ${API_TOKEN}` } } : undefined);
  const status = await statusResp.json();
  if (!status.extension_connected) {
    console.error('Tabbeam extension is not connected. Load extension/ in Chrome and retry.');
    process.exit(1);
  }
  console.log(`Connected to Tabbeam extension v${status.extension_version} on ${DAEMON_URL}`);

  const { server, url } = await startFixtureServer();
  try {
    const s1 = [];
    const nav = await callDaemon('navigate', { url, newTab: true, background: true }, 'bench-local');
    const tabId = nav.json?.data?.tabId;
    s1.push({ name: 'navigate(bg)', ms: nav.ms, bytes: nav.bytes, ok: nav.json.ok, note: `tabId=${tabId}` });

    const snap = await callDaemon('snapshot', { tabId }, 'bench-local');
    s1.push({ name: 'snapshot', ms: snap.ms, bytes: snap.bytes, ok: snap.json.ok });

    const fill = await callDaemon('fill', { tabId, selector: '#query', value: 'tabbeam' }, 'bench-local');
    s1.push({ name: 'fill', ms: fill.ms, bytes: fill.bytes, ok: fill.json.ok });

    const click = await callDaemon('click', { tabId, selector: '#run-search' }, 'bench-local');
    s1.push({ name: 'click', ms: click.ms, bytes: click.bytes, ok: click.json.ok });

    const evalRes = await callDaemon('evaluate', { tabId, code: "document.getElementById('result').textContent" }, 'bench-local');
    s1.push({ name: 'evaluate', ms: evalRes.ms, bytes: evalRes.bytes, ok: evalRes.json.ok, note: String(evalRes.json?.data?.value || '') });

    const clean = await callDaemon('finish_browser_work', {}, 'bench-local');
    s1.push({ name: 'cleanup', ms: clean.ms, bytes: clean.bytes, ok: clean.json.ok });

    printTable('Scenario 1a: Local Fixture (6 Sequential Tool Calls)', s1);

    const batchRes = await callDaemon('batch', {
      steps: [
        { action: 'navigate', args: { url, newTab: true, background: true } },
        { action: 'fill', args: { selector: '#query', value: 'tabbeam' } },
        { action: 'click', args: { selector: '#run-search' } },
        { action: 'evaluate', args: { code: "document.getElementById('result').textContent" }, capture: true },
        { action: 'finish_browser_work' },
      ],
    }, 'bench-local-batch');
    const capturedVal = batchRes.json?.data?.captured?.[0]?.data?.value || '';
    printTable('Scenario 1b: Local Fixture (1 Single-Round Batch Call)', [
      { name: 'batch(5 steps)', ms: batchRes.ms, bytes: batchRes.bytes, ok: batchRes.json.ok, note: String(capturedVal) },
    ]);

    if (!skipRemote) {
      const s2 = [];
      const rNav = await callDaemon('navigate', { url: remoteUrl, newTab: true, background: true }, 'bench-remote');
      const rTab = rNav.json?.data?.tabId;
      s2.push({ name: 'navigate(bg)', ms: rNav.ms, bytes: rNav.bytes, ok: rNav.json.ok, note: `tabId=${rTab}` });

      const rSnap = await callDaemon('snapshot', { tabId: rTab }, 'bench-remote');
      s2.push({ name: 'snapshot', ms: rSnap.ms, bytes: rSnap.bytes, ok: rSnap.json.ok });

      const rClean = await callDaemon('finish_browser_work', {}, 'bench-remote');
      s2.push({ name: 'cleanup', ms: rClean.ms, bytes: rClean.bytes, ok: rClean.json.ok });

      printTable(`Scenario 2: Remote Page (${remoteUrl})`, s2);
    }
  } finally {
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
