import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';
import { runScript, ALLOWED_PAGE_METHODS } from '../daemon/script-runner.mjs';
import { createBridgeServer } from '../daemon/server.mjs';

function httpPostCommand(port, body) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/command',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
      },
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

test('run_script executes multi-step readPage -> regex -> fill -> click -> wait via daemon /command', async () => {
  const server = createBridgeServer({ pairingToken: 'script-test-token' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  const received = [];
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await new Promise((resolve, reject) => {
    ws.once('open', () => ws.send(JSON.stringify({ type: 'hello', token: 'script-test-token', version: 'test' })));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === 'paired') resolve();
      if (msg.type === 'command') {
        received.push({ action: msg.action, args: msg.args });
        let data = { ok: true };
        if (msg.action === 'read_page') data = { text: 'Token: CODE-9142\nPlease submit.' };
        else if (msg.action === 'fill') data = { success: true, mode: 'value' };
        else if (msg.action === 'click') data = { success: true, tag: 'button' };
        else if (msg.action === 'wait') data = { timedOut: false, matched: 'text' };
        ws.send(JSON.stringify({ type: 'response', requestId: msg.requestId, reply: { ok: true, data } }));
      }
    });
    ws.once('error', reject);
  });

  try {
    const res = await httpPostCommand(port, {
      action: 'run_script',
      session: 'script-s1',
      args: {
        tabId: 101,
        code: `
          const doc = await page.readPage();
          const m = /CODE-\\d+/.exec(doc.text || '');
          if (!m) throw new Error('code missing');
          await page.fill('#code-input', m[0]);
          await page.click('#submit-btn');
          const done = await page.wait({ text: 'PASS:', timeout_ms: 2000 });
          console.log('submitted', m[0]);
          return { code: m[0], matched: done.matched };
        `,
      },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.deepEqual(res.json.data.value, { code: 'CODE-9142', matched: 'text' });
    assert.deepEqual(res.json.data.logs, ['submitted CODE-9142']);
    assert.equal(res.json.data.steps, 4);
    assert.equal(res.json.data.tabId, 101);
    assert.deepEqual(received.map((r) => r.action), ['read_page', 'fill', 'click', 'wait']);
    assert.ok(received.every((r) => r.args.tabId === 101));
    assert.equal(received[1].args.selector, '#code-input');
    assert.equal(received[1].args.value, 'CODE-9142');
  } finally {
    ws.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('run_script isolates node:vm sandbox from process, require, fs, and dynamic codegen', async () => {
  const probe = await runScript({
    code: `
      const hasProcess = typeof process !== 'undefined';
      const hasRequire = typeof require !== 'undefined';
      const hasGlobalProcess = typeof globalThis.process !== 'undefined';
      let evalBlocked = false;
      try {
        (0, eval)('1 + 1');
      } catch (e) {
        evalBlocked = true;
      }
      let fnBlocked = false;
      try {
        const F = Object.constructor;
        F('return 1')();
      } catch (e) {
        fnBlocked = true;
      }
      const u = new URL('https://example.test/a?b=1');
      return {
        hasProcess,
        hasRequire,
        hasGlobalProcess,
        evalBlocked,
        fnBlocked,
        host: u.hostname,
      };
    `,
    dispatch: async () => ({ ok: true, data: {} }),
  });
  assert.equal(probe.ok, true);
  assert.deepEqual(probe.data.value, {
    hasProcess: false,
    hasRequire: false,
    hasGlobalProcess: false,
    evalBlocked: true,
    fnBlocked: true,
    host: 'example.test',
  });

  const directProcessErr = await runScript({
    code: 'return process.env;',
    dispatch: async () => ({ ok: true, data: {} }),
  });
  assert.equal(directProcessErr.ok, false);
  assert.match(directProcessErr.error.message, /process is not defined/i);

  const directRequireErr = await runScript({
    code: 'return require("node:fs");',
    dispatch: async () => ({ ok: true, data: {} }),
  });
  assert.equal(directRequireErr.ok, false);
  assert.match(directRequireErr.error.message, /require is not defined/i);
});

test('run_script enforces step limit, timeout protection, and max_chars truncation', async () => {
  const stepLimitRes = await runScript({
    code: `
      for (let i = 0; i < 50; i++) {
        await page.readPage();
      }
      return 'never';
    `,
    dispatch: async () => ({ ok: true, data: { text: 'ok' } }),
  });
  assert.equal(stepLimitRes.ok, false);
  assert.equal(stepLimitRes.error.code, 'script_step_limit');

  const asyncTimeoutRes = await runScript({
    timeoutMs: 250,
    code: `
      await browser.sleep(1500);
      return 'late';
    `,
    dispatch: async () => ({ ok: true, data: {} }),
  });
  assert.equal(asyncTimeoutRes.ok, false);
  assert.equal(asyncTimeoutRes.error.code, 'script_timeout');

  const syncTimeoutRes = await runScript({
    timeoutMs: 200,
    code: `
      while (true) {}
    `,
    dispatch: async () => ({ ok: true, data: {} }),
  });
  assert.equal(syncTimeoutRes.ok, false);
  assert.equal(syncTimeoutRes.error.code, 'script_timeout');

  const truncRes = await runScript({
    maxChars: 120,
    code: `
      return { payload: 'x'.repeat(500) };
    `,
    dispatch: async () => ({ ok: true, data: {} }),
  });
  assert.equal(truncRes.ok, true);
  assert.equal(truncRes.data.truncated, true);
  assert.equal(truncRes.data.value.length, 120);
});

test('package.json files whitelist includes daemon/script-runner.mjs', () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
  assert.ok(Array.isArray(pkg.files));
  assert.ok(pkg.files.includes('daemon/script-runner.mjs'));
});

test('run_script returns script_illegal_api with allowed_methods and hint on Playwright or TypeError calls', async () => {
  const framesErr = await runScript({
    code: 'return page.frames();',
    dispatch: async () => ({ ok: true, data: {} }),
  });
  assert.equal(framesErr.ok, false);
  assert.equal(framesErr.error.code, 'script_illegal_api');
  assert.deepEqual(framesErr.error.allowed_methods, [...ALLOWED_PAGE_METHODS]);
  assert.ok(framesErr.error.allowed_methods.includes('snapshot'));
  assert.ok(framesErr.error.allowed_methods.includes('click'));
  assert.match(framesErr.error.hint, /snapshot/i);

  const locatorErr = await runScript({
    code: 'return page.locator("#btn").click();',
    dispatch: async () => ({ ok: true, data: {} }),
  });
  assert.equal(locatorErr.ok, false);
  assert.equal(locatorErr.error.code, 'script_illegal_api');

  const typeErr = await runScript({
    code: 'const x = null; return x.click();',
    dispatch: async () => ({ ok: true, data: {} }),
  });
  assert.equal(typeErr.ok, false);
  assert.equal(typeErr.error.code, 'script_illegal_api');
});

test('MCP run_script circuit breaker resets on success, trips after 2 consecutive script_illegal_api errors, and returns script_circuit_open', async () => {
  const server = createBridgeServer({ pairingToken: 'cb-token' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  const mcpProc = spawn(process.execPath, [path.resolve('daemon/mcp.mjs')], {
    env: {
      ...process.env,
      TABBEAM_BROWSER_PORT: String(port),
      TABBEAM_BROWSER_API_TOKEN: '',
      TABBEAM_MCP_TOOLSET: 'slim',
      TABBEAM_MCP_CAPS: 'script',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const messages = [];
  mcpProc.stdout.setEncoding('utf8');
  mcpProc.stdout.on('data', (chunk) => {
    for (const line of chunk.split('\n')) {
      if (line.trim()) messages.push(JSON.parse(line));
    }
  });

  const sendReq = async (id, method, params = {}) => {
    mcpProc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    const deadline = Date.now() + 5000;
    while (!messages.some((m) => m.id === id) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    const found = messages.find((m) => m.id === id);
    assert.ok(found, `timed out waiting for MCP reply id=${id}`);
    return found;
  };

  try {
    await sendReq(1, 'initialize', { protocolVersion: '2024-11-05' });

    // 1st illegal API call -> streak = 1, not circuit broken
    const call1 = await sendReq(2, 'tools/call', { name: 'run_script', arguments: { code: 'return page.frames();' } });
    const pay1 = JSON.parse(call1.result.content[0].text);
    assert.equal(pay1.ok, false);
    assert.equal(pay1.error.code, 'script_illegal_api');
    assert.notEqual(pay1.circuit_broken, true);

    // Valid call resets streak back to 0
    const callOk = await sendReq(3, 'tools/call', { name: 'run_script', arguments: { code: 'return 1 + 1;' } });
    const payOk = JSON.parse(callOk.result.content[0].text);
    assert.equal(payOk.ok, true);
    assert.equal(payOk.data.value, 2);

    // Next illegal API call is streak = 1 again (no trip yet)
    const call2 = await sendReq(4, 'tools/call', { name: 'run_script', arguments: { code: 'return page.frames();' } });
    const pay2 = JSON.parse(call2.result.content[0].text);
    assert.equal(pay2.ok, false);
    assert.equal(pay2.error.code, 'script_illegal_api');
    assert.notEqual(pay2.circuit_broken, true);
    assert.equal(messages.some((m) => m.method === 'notifications/tools/list_changed'), false);

    // 2nd consecutive illegal API call trips circuit breaker
    const call3 = await sendReq(5, 'tools/call', { name: 'run_script', arguments: { code: 'return page.locator("#x");' } });
    const pay3 = JSON.parse(call3.result.content[0].text);
    assert.equal(pay3.ok, false);
    assert.equal(pay3.error.code, 'script_illegal_api');
    assert.equal(pay3.circuit_broken, true);
    assert.ok(messages.some((m) => m.method === 'notifications/tools/list_changed'));

    // tools/list must no longer expose run_script
    const listAfter = await sendReq(6, 'tools/list');
    assert.equal(listAfter.result.tools.some((t) => t.name === 'run_script'), false);

    // Subsequent call to run_script returns script_circuit_open
    const call4 = await sendReq(7, 'tools/call', { name: 'run_script', arguments: { code: 'return 42;' } });
    const pay4 = JSON.parse(call4.result.content[0].text);
    assert.equal(pay4.ok, false);
    assert.equal(pay4.error.code, 'script_circuit_open');
  } finally {
    mcpProc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 50));
    await new Promise((resolve) => server.close(resolve));
  }
});

test('run_script supports browser.open -> page.readPage -> browser.close, browser.tabs, browser.batch, and rejects browser.foo()', async () => {
  const calls = [];
  const multiTabRes = await runScript({
    tabId: 100,
    code: `
      const listed = await browser.tabs();
      const opened = await browser.open('https://example.test/detail');
      const doc = await page.readPage();
      const batched = await browser.batch([{ action: 'click', args: { selector: '#next' } }]);
      await browser.close(opened.tabId);
      const afterCloseTabId = page.tabId;
      return { listed, opened, doc, batched, afterCloseTabId };
    `,
    dispatch: async (action, args) => {
      calls.push({ action, args });
      if (action === 'list_browser_tabs') return { ok: true, data: { tabs: [{ tabId: 100 }] } };
      if (action === 'navigate') return { ok: true, data: { tabId: 202, url: args.url } };
      if (action === 'read_page') return { ok: true, data: { text: 'Detail Body', tabId: args.tabId } };
      if (action === 'batch') return { ok: true, data: { ok: true, steps: 1 } };
      if (action === 'close_tab') return { ok: true, data: { success: true, closed: true } };
      return { ok: true, data: {} };
    },
  });

  assert.equal(multiTabRes.ok, true);
  assert.deepEqual(
    calls.map((c) => c.action),
    ['list_browser_tabs', 'navigate', 'read_page', 'batch', 'close_tab'],
  );
  assert.equal(calls[1].args.url, 'https://example.test/detail');
  assert.equal(calls[1].args.new_tab, true);
  assert.equal(calls[1].args.newTab, true);
  assert.equal(calls[1].args.tabId, undefined);
  assert.equal(calls[2].args.tabId, 202);
  assert.equal(calls[3].args.tabId, 202);
  assert.equal(calls[4].args.tabId, 202);
  assert.equal(multiTabRes.data.value.doc.text, 'Detail Body');
  assert.equal(multiTabRes.data.value.afterCloseTabId, 100);
  assert.equal(multiTabRes.data.steps, 5);

  const illegalBrowser = await runScript({
    code: 'return browser.foo();',
    dispatch: async () => ({ ok: true, data: {} }),
  });
  assert.equal(illegalBrowser.ok, false);
  assert.equal(illegalBrowser.error.code, 'script_illegal_api');
  assert.ok(illegalBrowser.error.allowed_browser_methods.includes('open'));
  assert.ok(illegalBrowser.error.allowed_browser_methods.includes('close'));
  assert.ok(illegalBrowser.error.allowed_browser_methods.includes('tabs'));
  assert.ok(illegalBrowser.error.allowed_browser_methods.includes('batch'));
});
