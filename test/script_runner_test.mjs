import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { WebSocket } from 'ws';
import { runScript } from '../daemon/script-runner.mjs';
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
