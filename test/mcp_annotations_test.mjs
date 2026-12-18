import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';

const MCP_MODULE = path.resolve('daemon/mcp.mjs');

function listTools(env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MCP_MODULE], {
      env: {
        ...process.env,
        TABBEAM_BROWSER_PORT: '19999',
        TABBEAM_BROWSER_API_TOKEN: '',
        TABBEAM_MODULES_DIR: '/tmp/tabbeam-quality-annotations-no-modules',
        ...env,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let buffer = '';
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error('MCP tools/list timed out'));
    }, 5000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        let message;
        try { message = JSON.parse(line); } catch (error) { clearTimeout(timer); child.kill('SIGTERM'); reject(error); return; }
        if (message.id !== 1) continue;
        clearTimeout(timer);
        child.stdin.end();
        child.once('exit', () => resolve(message.result.tools));
        return;
      }
    });
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n');
  });
}

const annotationKeys = ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'];

test('default MCP tools expose four boolean annotations with reviewed semantics', async () => {
  const tools = await listTools({ TABBEAM_MCP_TOOLSET: 'slim' });
  assert.equal(tools.length, 29);
  for (const tool of tools) {
    assert.ok(tool.annotations, `${tool.name} is missing MCP annotations`);
    for (const key of annotationKeys) assert.equal(typeof tool.annotations[key], 'boolean', `${tool.name}.${key}`);
  }

  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  assert.deepEqual(byName.get('read_page').annotations, {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  });
  assert.deepEqual(byName.get('fill_form').annotations, {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  });
  assert.deepEqual(byName.get('finish_browser_work').annotations, {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  });
  assert.deepEqual(byName.get('fetch_with_cookies').annotations, {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  });
});

test('full and opt-in MCP tool lists preserve annotations for every bundled tool', async () => {
  const [full, scripted] = await Promise.all([
    listTools({ TABBEAM_MCP_TOOLSET: 'full' }),
    listTools({ TABBEAM_MCP_TOOLSET: 'slim', TABBEAM_MCP_CAPS: 'script' }),
  ]);
  assert.equal(full.length, 38);
  assert.ok(scripted.some((tool) => tool.name === 'run_script'));
  for (const tool of [...full, ...scripted]) {
    assert.deepEqual(Object.keys(tool.annotations).sort(), annotationKeys.sort(), `${tool.name} annotation keys`);
    for (const key of annotationKeys) assert.equal(typeof tool.annotations[key], 'boolean', `${tool.name}.${key}`);
  }
});
