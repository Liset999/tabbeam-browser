#!/usr/bin/env node
// Multi-session concurrent AI Cursor demo: 4 independent sessions attach to the same tabId
// and operate 4 quadrants concurrently with Figma-style cursors.
import http from 'node:http';
import { TabbeamSession } from './challenge/tabbeam_client.mjs';

function startDemoServer() {
  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Tabbeam Multi-Cursor Collaboration Demo</title>
  <style>
    body { font-family: -apple-system, sans-serif; margin: 24px; background: #f8fafc; color: #0f172a; }
    .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; max-width: 900px; }
    .card { background: #fff; border: 1px solid #cbd5e1; border-radius: 12px; padding: 16px; }
    .card h3 { margin: 0 0 10px; font-size: 15px; }
    label { display: block; font-size: 12px; color: #475569; margin: 8px 0 4px; }
    input, select { width: 100%; box-sizing: border-box; padding: 7px 9px; border: 1px solid #cbd5e1; border-radius: 6px; }
    button { margin-top: 10px; padding: 8px 14px; border: none; border-radius: 8px; background: #0d99ff; color: #fff; font-weight: 600; cursor: pointer; }
    #demo-status { margin-top: 16px; font-weight: 600; }
  </style>
</head>
<body>
  <h1>Tabbeam 4-Agent Concurrent Cursor Demo</h1>
  <div class="grid">
    <div class="card" id="q1">
      <h3>Agent Ada: Identity</h3>
      <label>Full Name</label><input id="q1-name" type="text" />
      <label>Email</label><input id="q1-email" type="email" />
      <button id="q1-btn" type="button" onclick="this.dataset.done='1'">Lock Identity</button>
    </div>
    <div class="card" id="q2">
      <h3>Agent Linus: Config</h3>
      <label>Region</label>
      <select id="q2-region"><option value="">--</option><option value="nanjing">Nanjing</option><option value="tokyo">Tokyo</option></select>
      <label>Role</label><input id="q2-role" type="text" />
      <button id="q2-btn" type="button" onclick="this.dataset.done='1'">Lock Config</button>
    </div>
    <div class="card" id="q3">
      <h3>Agent Grace: Slider & Toggle</h3>
      <label>Agree Policy</label><input id="q3-agree" type="checkbox" style="width:auto;" />
      <label>Note</label><input id="q3-note" type="text" />
      <button id="q3-btn" type="button" onclick="this.dataset.done='1'">Lock Policy</button>
    </div>
    <div class="card" id="q4">
      <h3>Agent Alan: Verify</h3>
      <label>Tag</label><input id="q4-tag" type="text" />
      <button id="q4-submit" type="button" onclick="window.__verifyDemo()">Finalize All</button>
    </div>
  </div>
  <div id="demo-status">Waiting for 4 agents...</div>
  <script>
    window.__verifyDemo = () => {
      const ok =
        document.getElementById('q1-name').value === 'Ada Lovelace' &&
        document.getElementById('q2-region').value === 'nanjing' &&
        document.getElementById('q3-agree').checked &&
        document.getElementById('q4-tag').value === 'v1.4.6';
      document.getElementById('demo-status').textContent = ok ? 'PASS: 4-session concurrent edit verified' : 'FAIL';
    };
  </script>
</body>
</html>`;
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  return new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      resolve({ url: `http://127.0.0.1:${port}/`, close: () => new Promise((r) => srv.close(r)) });
    });
  });
}

async function main() {
  const withSound = process.argv.includes('--sound');
  const keepOpen = process.argv.includes('--keep-open');
  const srv = await startDemoServer();
  const ada = new TabbeamSession('Ada');
  const linus = new TabbeamSession('Linus');
  const grace = new TabbeamSession('Grace');
  const alan = new TabbeamSession('Alan');

  let tabId = null;
  try {
    const nav = await ada.call('navigate', { url: srv.url, newTab: true, background: false });
    tabId = nav.data?.tabId;
    await Promise.all([
      linus.call('attach_tab', { tabId }),
      grace.call('attach_tab', { tabId }),
      alan.call('attach_tab', { tabId }),
    ]);

    const cur = (label, color) => ({ label, color, sound: withSound });

    await Promise.all([
      (async () => {
        await ada.call('fill', { tabId, selector: '#q1-name', value: 'Ada Lovelace', cursor: cur('Ada', '#0D99FF') });
        await ada.call('fill', { tabId, selector: '#q1-email', value: 'ada@tabbeam.dev', cursor: cur('Ada', '#0D99FF') });
        await ada.call('click', { tabId, selector: '#q1-btn', cursor: cur('Ada', '#0D99FF') });
      })(),
      (async () => {
        await linus.call('fill', { tabId, selector: '#q2-region', value: 'nanjing', cursor: cur('Linus', '#F24E1E') });
        await linus.call('fill', { tabId, selector: '#q2-role', value: 'Maintainer', cursor: cur('Linus', '#F24E1E') });
        await linus.call('click', { tabId, selector: '#q2-btn', cursor: cur('Linus', '#F24E1E') });
      })(),
      (async () => {
        await grace.call('click', { tabId, selector: '#q3-agree', cursor: cur('Grace', '#0ACF83') });
        await grace.call('fill', { tabId, selector: '#q3-note', value: 'Concurrent OK', cursor: cur('Grace', '#0ACF83') });
        await grace.call('click', { tabId, selector: '#q3-btn', cursor: cur('Grace', '#0ACF83') });
      })(),
      (async () => {
        await alan.call('fill', { tabId, selector: '#q4-tag', value: 'v1.4.6', cursor: cur('Alan', '#A259FF') });
        await alan.call('hover', { tabId, selector: '#q4-submit', cursor: cur('Alan', '#A259FF') });
      })(),
    ]);

    await alan.call('click', { tabId, selector: '#q4-submit', cursor: cur('Alan', '#A259FF') });
    const check = await ada.call('evaluate', {
      tabId,
      code: `({ status: document.getElementById('demo-status').textContent, cursors: Array.from(document.querySelectorAll('[data-tabbeam-cursor-id]')).map(e => e.getAttribute('data-tabbeam-cursor-id')) })`,
    });
    console.log('Multi-cursor demo result:', JSON.stringify(check.data?.value));
  } finally {
    await Promise.all([
      linus.call('close_session', {}).catch(() => {}),
      grace.call('close_session', {}).catch(() => {}),
      alan.call('close_session', {}).catch(() => {}),
    ]);
    if (tabId != null && !keepOpen) {
      await ada.call('close_tab', { tabId }).catch(() => {});
    }
    await ada.call('close_session', {}).catch(() => {});
    await srv.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
