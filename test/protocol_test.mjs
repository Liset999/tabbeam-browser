import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';
import { createBridgeServer } from '../daemon/server.mjs';

const MCP_MODULE = fileURLToPath(new URL('../daemon/mcp.mjs', import.meta.url));

function httpRequest(port, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: data
          ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }
          : {},
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
        });
      },
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

test('daemon /status, /command, screenshot file write, and MCP stdio bridge work end-to-end', async () => {
  const server = createBridgeServer({ pairingToken: 'fixture-only' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  const mockWs = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await new Promise((resolve) => mockWs.once('open', resolve));
  mockWs.send(JSON.stringify({ type: 'hello', token: 'fixture-only', version: '1.0.0', profileHint: 'test-profile' }));

  mockWs.on('message', (raw) => {
    const msg = JSON.parse(raw.toString('utf8'));
    if (msg.type === 'ping') {
      mockWs.send(JSON.stringify({ type: 'pong' }));
      return;
    }
    if (msg.type === 'command') {
      if (msg.action === 'evaluate') {
        mockWs.send(
          JSON.stringify({
            type: 'response',
            requestId: msg.requestId,
            reply: { ok: true, data: { type: 'number', value: 42 } },
          }),
        );
      } else if (msg.action === 'screenshot') {
        mockWs.send(
          JSON.stringify({
            type: 'response',
            requestId: msg.requestId,
            reply: {
              ok: true,
              data: {
                base64: Buffer.from('fake-png-bytes').toString('base64'),
                format: 'png',
                pageTitle: 'Test Page',
              },
            },
          }),
        );
      }
    }
  });

  try {
    await new Promise((r) => setTimeout(r, 50));
    const st = await httpRequest(port, 'GET', '/status');
    assert.equal(st.status, 200);
    assert.equal(st.json.extension_connected, true);
    assert.equal(st.json.capabilities.tab_lifecycle, 1);

    const ev = await httpRequest(port, 'POST', '/command', {
      action: 'evaluate',
      args: { code: '21 * 2' },
      session: 't1',
    });
    assert.equal(ev.json.ok, true);
    assert.equal(ev.json.data.value, 42);

    const shotOut = path.join(os.tmpdir(), `tabbeam-browser-test-${Date.now()}.png`);
    const sc = await httpRequest(port, 'POST', '/command', {
      action: 'screenshot',
      args: { path: shotOut },
      session: 't1',
    });
    assert.equal(sc.json.ok, true);
    assert.equal(sc.json.data.path, shotOut);
    assert.equal(fs.readFileSync(shotOut, 'utf8'), 'fake-png-bytes');
    fs.unlinkSync(shotOut);

    // Test MCP stdio bridge against this live test daemon
    const mcpProc = spawn(process.execPath, [MCP_MODULE], {
      env: { ...process.env, TABBEAM_BROWSER_PORT: String(port), TABBEAM_BROWSER_API_TOKEN: '' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const replies = [];
    mcpProc.stdout.setEncoding('utf8');
    mcpProc.stdout.on('data', (chunk) => {
      for (const line of chunk.split('\n')) {
        if (line.trim()) replies.push(JSON.parse(line));
      }
    });

    mcpProc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n');
    mcpProc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
    mcpProc.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'evaluate', arguments: { code: '21 * 2' } },
      }) + '\n',
    );

    const deadline = Date.now() + 5000;
    while (replies.length < 3 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    mcpProc.kill();

    assert.equal(replies.length, 3);
    assert.equal(replies[0].result.serverInfo.name, 'tabbeam-browser');
    assert.ok(replies[1].result.tools.length >= 24);
    const callPayload = JSON.parse(replies[2].result.content[0].text);
    assert.equal(callPayload.data.value, 42);
  } finally {
    mockWs.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('unpaired sockets cannot replace the active profile and late close only fails its own requests', async () => {
  const server = createBridgeServer({ pairingToken: 'fixture-only' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const clients = [];
  async function open(token) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    clients.push(ws);
    await new Promise(resolve => ws.once('open', resolve));
    const result = new Promise(resolve => {
      ws.once('message', data => resolve(JSON.parse(data).type));
      ws.once('close', code => resolve(code));
    });
    ws.send(JSON.stringify({ type: 'hello', token }));
    return { ws, result: await result };
  }
  const call = () => httpRequest(port, 'POST', '/command', { action: 'snapshot' });
  const nextCommand = ws => new Promise(resolve => ws.once('message', raw => resolve(JSON.parse(raw))));
  try {
    const old = await open('fixture-only');
    assert.equal(old.result, 'paired');
    const rejected = await open('incorrect');
    assert.equal(rejected.result, 1008);
    const oldCommand = nextCommand(old.ws);
    const oldCall = call();
    await oldCommand;
    old.ws.pause();
    const current = await open('fixture-only');
    assert.equal(current.result, 'paired');
    const newCommand = nextCommand(current.ws);
    const newCall = call();
    const command = await newCommand;
    old.ws.resume();
    assert.equal((await oldCall).json.error.code, 'extension_disconnected');
    current.ws.send(JSON.stringify({ type: 'response', requestId: command.requestId, reply: { ok: true } }));
    assert.equal((await newCall).json.ok, true);
  } finally {
    clients.forEach(ws => ws.terminate());
    await new Promise(resolve => server.close(resolve));
  }
});

test('optional API token protects status and command routes', async () => {
  const server = createBridgeServer({ pairingToken: 'fixture-only', apiToken: 'api-fixture' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const unauthorized = await httpRequest(port, 'GET', '/status');
    assert.equal(unauthorized.status, 401);
    const unauthorizedCommand = await httpRequest(port, 'POST', '/command', { action: 'evaluate' });
    assert.equal(unauthorizedCommand.status, 401);

    const authorized = await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port,
        path: '/status',
        method: 'GET',
        headers: { Authorization: 'Bearer api-fixture' },
      }, (res) => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(authorized.status, 200);
    assert.equal(authorized.json.port, port);

    const authorizedCommand = await new Promise((resolve, reject) => {
      const payload = JSON.stringify({ action: 'evaluate' });
      const req = http.request({
        host: '127.0.0.1',
        port,
        path: '/command',
        method: 'POST',
        headers: {
          Authorization: 'Bearer api-fixture',
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
      }, (res) => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
      });
      req.on('error', reject);
      req.end(payload);
    });
    assert.equal(authorizedCommand.status, 200);
    assert.equal(authorizedCommand.json.error.code, 'extension_not_connected');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('batch executes multi-step flows, propagates tabId, supports capture, and stops on error', async () => {
  const server = createBridgeServer({ pairingToken: 'fixture-only' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  const mockWs = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await new Promise((resolve) => mockWs.once('open', resolve));
  mockWs.send(JSON.stringify({ type: 'hello', token: 'fixture-only', version: '1.4.0', profileHint: 'test-profile' }));

  const received = [];
  mockWs.on('message', (raw) => {
    const msg = JSON.parse(raw.toString('utf8'));
    if (msg.type !== 'command') return;
    received.push({ action: msg.action, args: msg.args });
    if (msg.action === 'navigate') {
      mockWs.send(JSON.stringify({ type: 'response', requestId: msg.requestId, reply: { ok: true, data: { tabId: 777, url: msg.args.url } } }));
    } else if (msg.action === 'evaluate') {
      mockWs.send(JSON.stringify({ type: 'response', requestId: msg.requestId, reply: { ok: true, data: { value: 'DONE' } } }));
    } else if (msg.action === 'fail_step') {
      mockWs.send(JSON.stringify({ type: 'response', requestId: msg.requestId, reply: { ok: false, error: { code: 'command_error', message: 'boom' } } }));
    } else {
      mockWs.send(JSON.stringify({ type: 'response', requestId: msg.requestId, reply: { ok: true, data: { ok: true } } }));
    }
  });

  try {
    await new Promise((r) => setTimeout(r, 50));
    const res = await httpRequest(port, 'POST', '/command', {
      action: 'batch',
      session: 'batch-s1',
      args: {
        steps: [
          { action: 'navigate', args: { url: 'http://127.0.0.1/test', newTab: true, background: true } },
          { action: 'fill', args: { selector: '#q', value: 'hi' } },
          { action: 'evaluate', args: { code: '1+1' }, capture: true },
          { action: 'finish_browser_work' },
        ],
      },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.data.completed, 4);
    assert.equal(res.json.data.tabId, 777);
    assert.equal(received[1].args.tabId, 777);
    assert.equal(received[2].args.tabId, 777);
    assert.equal(res.json.data.captured.length, 1);
    assert.equal(res.json.data.captured[0].data.value, 'DONE');

    const nested = await httpRequest(port, 'POST', '/command', {
      action: 'batch',
      args: { steps: [{ action: 'batch', args: { steps: [] } }] },
    });
    assert.equal(nested.json.ok, false);
    assert.equal(nested.json.error.code, 'bad_request');

    const failed = await httpRequest(port, 'POST', '/command', {
      action: 'batch',
      args: {
        steps: [
          { action: 'fill', args: { selector: '#q', value: 'a' } },
          { action: 'fail_step' },
          { action: 'click', args: { selector: '#b' } },
        ],
      },
    });
    assert.equal(failed.json.ok, false);
    assert.equal(failed.json.data.completed, 1);
    assert.equal(failed.json.data.steps.length, 2);
  } finally {
    mockWs.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
