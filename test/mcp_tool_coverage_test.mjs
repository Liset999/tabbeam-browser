import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const DEFAULT_TOOLS = [
  'browser_status', 'sleep', 'navigate', 'list_browser_tabs', 'attach_tab', 'close_tab', 'close_session', 'finish_browser_work',
  'snapshot', 'find', 'read_page', 'wait', 'click', 'fill', 'fill_form', 'drag',
  'scroll', 'evaluate', 'fetch_with_cookies', 'upload', 'handle_dialog', 'wait_for_download',
  'batch', 'hover', 'send_keys', 'modules_list', 'modules_search', 'modules_activate', 'modules_deactivate',
];

const FULL_TOOL_ARGS = {
  browser_status: {},
  sleep: { ms: 100 },
  navigate: { url: 'https://example.test/start', newTab: true },
  wake_tab: { tabId: 7, keep_awake: true },
  find_tab: { url: 'https://example.test' },
  list_tabs: {},
  list_browser_tabs: { query: 'example' },
  attach_tab: { tabId: 7 },
  close_tab: { tabId: 7 },
  close_session: { mode: 'temporary' },
  mark_tab: { keep: 'deliverable', tabId: 7 },
  finish_browser_work: { workId: 'work-1' },
  snapshot: { tabId: 7, format: 'aria' },
  find: { query: 'button', max_results: 3 },
  read_page: { tabId: 7, mode: 'structured' },
  wait: { selector: '#ready', timeout_ms: 500 },
  click: { selector: '#save', observe_changes: true },
  handle_dialog: { action: 'dismiss' },
  hover: { selector: '#menu' },
  drag: { source: '#from', target: '#to' },
  wait_for_download: { filename_includes: 'report', read_text: true },
  scroll: { delta_y: 100 },
  motion_observe: { cmd: 'start', target: '#app' },
  motion_test: { target: '#app', trigger: '#open', action: 'click', screenshots: false },
  mouse_click: { selector: '#save' },
  fill: { selector: '#name', value: 'Lanbo' },
  fill_form: { fields: [{ selector: '#name', value: 'Lanbo' }] },
  send_keys: { text: 'hello', selector: '#name' },
  evaluate: { code: '1 + 1' },
  fetch_with_cookies: { url: '/api/status' },
  screenshot: { format: 'png' },
  save_as_pdf: { paper_format: 'a4' },
  network: { cmd: 'list' },
  upload: { selector: 'input[type=file]', files: ['/tmp/fixture.txt'] },
  cdp: { method: 'Runtime.enable' },
  detach_debugger: { tabId: 7 },
  batch: { steps: [{ action: 'snapshot', args: { tabId: 7 } }] },
  run_script: { code: 'return await page.readPage();' },
};

function startFakeDaemon({ delayByAction = {} } = {}) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    if (req.method === 'GET' && req.url === '/status') {
      const reply = { ok: true, running: true, extension_connected: true, marker: 'status-read' };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply));
      return;
    }
    const parsed = body ? JSON.parse(body) : {};
    requests.push(parsed);
    if (delayByAction[parsed.action]) await new Promise((resolve) => setTimeout(resolve, delayByAction[parsed.action]));
    const reply = {
      ok: true,
      action: parsed.action,
      args: parsed.args,
      session: parsed.session,
      result: { marker: `executed:${parsed.action}`, observed: true },
    };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(reply));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    server,
    requests,
    port: server.address().port,
  })));
}

async function mcpExchange({ port, env = {}, requests }) {
  const child = spawn(process.execPath, [path.resolve('daemon/mcp.mjs')], {
    env: {
      ...process.env,
      TABBEAM_BROWSER_HOST: '127.0.0.1',
      TABBEAM_BROWSER_PORT: String(port),
      TABBEAM_BROWSER_API_TOKEN: '',
      ...env,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const replies = [];
  let parseError = null;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    for (const line of chunk.split('\n')) {
      if (!line.trim()) continue;
      try { replies.push(JSON.parse(line)); } catch (error) { parseError = error; }
    }
  });
  for (const request of requests) child.stdin.write(`${JSON.stringify(request)}\n`);
  const expected = requests.filter((request) => request.id !== undefined).length;
  const deadline = Date.now() + 5000;
  while (replies.filter((reply) => reply.id !== undefined).length < expected && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  child.kill('SIGTERM');
  await new Promise((resolve) => child.once('exit', resolve));
  assert.equal(parseError, null);
  assert.equal(replies.filter((reply) => reply.id !== undefined).length, expected, `MCP replies timed out: ${JSON.stringify(replies)}`);
  return replies;
}

function resultPayload(reply) {
  assert.equal(reply.result.isError, false);
  assert.equal(reply.result.content.length, 1);
  return JSON.parse(reply.result.content[0].text);
}

test('default MCP exposure is 29 named tools and includes lifecycle cleanup capabilities', async () => {
  const fake = await startFakeDaemon();
  const moduleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tabbeam-mcp-tools-'));
  try {
    const lines = await mcpExchange({
      port: fake.port,
      env: { TABBEAM_MCP_TOOLSET: 'slim', TABBEAM_MODULES_DIR: moduleDir },
      requests: [
        { jsonrpc: '2.0', id: 1, method: 'tools/list' },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'modules_list', arguments: {} } },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'modules_search', arguments: { query: 'unused' } } },
        { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'close_tab', arguments: { tabId: 7, session: 'cleanup-session' } } },
        { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'close_session', arguments: { mode: 'temporary', session: 'cleanup-session' } } },
      ],
    });
    const listed = lines.find((line) => line.id === 1);
    const names = listed.result.tools.map((tool) => tool.name);
    assert.equal(names.length, 29);
    assert.deepEqual([...names].sort(), [...DEFAULT_TOOLS].sort());
    assert.equal(new Set(names).size, names.length);
    const evaluateSchema = listed.result.tools.find((tool) => tool.name === 'evaluate').inputSchema;
    assert.equal(evaluateSchema.properties.max_chars.maximum, 60000);
    assert.equal(evaluateSchema.properties.auto_attach.type, 'boolean');
    const batchSchema = listed.result.tools.find((tool) => tool.name === 'batch').inputSchema;
    assert.equal(batchSchema.properties.auto_attach.type, 'boolean');
    assert.deepEqual(resultPayload(lines.find((line) => line.id === 2)), { ok: true, modules: [] });
    assert.deepEqual(resultPayload(lines.find((line) => line.id === 3)), { ok: true, modules: [] });
    assert.equal(resultPayload(lines.find((line) => line.id === 4)).action, 'close_tab');
    assert.equal(resultPayload(lines.find((line) => line.id === 5)).action, 'close_session');
    const cleanupRequests = fake.requests.filter((request) => request.session === 'cleanup-session');
    assert.deepEqual(cleanupRequests.map((request) => request.action), ['close_tab', 'close_session']);
  } finally {
    fake.server.close();
    fs.rmSync(moduleDir, { recursive: true, force: true });
  }
});

test('full MCP tool calls return daemon payloads and preserve side-effect arguments by risk group', async () => {
  const fake = await startFakeDaemon();
  try {
    const names = Object.keys(FULL_TOOL_ARGS);
    assert.equal(names.length, 38);
    const lines = await mcpExchange({
      port: fake.port,
      env: { TABBEAM_MCP_TOOLSET: 'full' },
      requests: names.map((name, index) => ({
        jsonrpc: '2.0',
        id: index + 1,
        method: 'tools/call',
        params: { name, arguments: { ...FULL_TOOL_ARGS[name], session: 'coverage-session' } },
      })),
    });
    const payloads = new Map(lines.map((line) => [line.id, resultPayload(line)]));
    assert.equal(payloads.size, names.length);
    const commandRequests = new Map(fake.requests.map((request) => [request.action, request]));
    for (const [index, name] of names.entries()) {
      const payload = payloads.get(index + 1);
      if (name === 'browser_status') {
        assert.deepEqual(payload, { ok: true, running: true, extension_connected: true, marker: 'status-read' });
        continue;
      }
      if (name === 'sleep') {
        assert.deepEqual(payload, { ok: true, slept_ms: 100 });
        continue;
      }
      assert.equal(payload.ok, true);
      assert.equal(payload.action, name === 'modules_list' ? '__modules_list__' : name);
      assert.equal(payload.result.marker, `executed:${name}`);
      const request = commandRequests.get(name);
      assert.ok(request, `daemon did not receive ${name}`);
      assert.equal(request.session, 'coverage-session');
      assert.equal(request.args.session, undefined);
      assert.deepEqual(request.args, FULL_TOOL_ARGS[name]);
    }

    // Read-only, write, destructive, external, file, and debugger groups each have a
    // returned marker and a recorded command, so none of these checks are truthy-only.
    assert.equal(commandRequests.get('snapshot').args.tabId, 7);
    assert.equal(commandRequests.get('read_page').args.tabId, 7);
    assert.equal(commandRequests.get('find').args.query, 'button');
    assert.deepEqual(commandRequests.get('list_tabs').args, {});
    assert.equal(commandRequests.get('click').args.selector, '#save');
    assert.equal(commandRequests.get('fill').args.value, 'Lanbo');
    assert.equal(commandRequests.get('close_tab').args.tabId, 7);
    assert.equal(commandRequests.get('close_session').args.mode, 'temporary');
    assert.equal(commandRequests.get('fetch_with_cookies').args.url, '/api/status');
    assert.equal(commandRequests.get('network').args.cmd, 'list');
    assert.deepEqual(commandRequests.get('upload').args.files, ['/tmp/fixture.txt']);
    assert.equal(commandRequests.get('wait_for_download').args.read_text, true);
    assert.equal(commandRequests.get('screenshot').args.format, 'png');
    assert.equal(commandRequests.get('cdp').args.method, 'Runtime.enable');
    assert.equal(commandRequests.get('detach_debugger').args.tabId, 7);
  } finally {
    fake.server.close();
  }
});

test('serializes same-session MCP tool calls so cleanup cannot race inventory reads', async () => {
  const fake = await startFakeDaemon({ delayByAction: { close_tab: 40 } });
  try {
    const lines = await mcpExchange({
      port: fake.port,
      env: { TABBEAM_MCP_TOOLSET: 'slim' },
      requests: [
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'close_tab', arguments: { tabId: 7, session: 'ordered-session' } } },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_browser_tabs', arguments: { session: 'ordered-session' } } },
      ],
    });
    assert.deepEqual(lines.map((line) => line.id), [1, 2]);
    assert.deepEqual(fake.requests.map((request) => request.action), ['close_tab', 'list_browser_tabs']);
  } finally {
    fake.server.close();
  }
});

test('non-session sleep does not block concurrent browser_status', async () => {
  const fake = await startFakeDaemon();
  const child = spawn(process.execPath, [path.resolve('daemon/mcp.mjs')], {
    env: {
      ...process.env,
      TABBEAM_BROWSER_HOST: '127.0.0.1',
      TABBEAM_BROWSER_PORT: String(fake.port),
      TABBEAM_BROWSER_API_TOKEN: '',
      TABBEAM_MCP_TOOLSET: 'slim',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const replies = new Map();
  const replyTimes = new Map();
  let parseError = null;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    for (const line of chunk.split('\n')) {
      if (!line.trim()) continue;
      try {
        const reply = JSON.parse(line);
        if (reply.id !== undefined) {
          replies.set(reply.id, reply);
          replyTimes.set(reply.id, Date.now());
        }
      } catch (error) {
        parseError = error;
      }
    }
  });
  const waitForReply = async (id) => {
    const deadline = Date.now() + 2000;
    while (!replies.has(id) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(replies.has(id), `MCP reply ${id} timed out`);
    return replies.get(id);
  };
  try {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'sleep', arguments: { ms: 400 } } })}\n`);
    await new Promise((resolve) => setTimeout(resolve, 25));
    const statusSentAt = Date.now();
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'browser_status', arguments: {} } })}\n`);
    const statusReply = await waitForReply(2);
    assert.equal(statusReply.result.isError, false);
    assert.ok(replyTimes.get(2) - statusSentAt < 350, `browser_status waited ${replyTimes.get(2) - statusSentAt}ms behind sleep`);
    const sleepReply = await waitForReply(1);
    assert.deepEqual(resultPayload(sleepReply), { ok: true, slept_ms: 400 });
    assert.equal(parseError, null);
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
    fake.server.close();
  }
});
