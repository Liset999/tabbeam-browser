import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { alignMcpConfig, inspectMcpConfig } from '../daemon/mcp-config.mjs';

test('MCP inspection detects legacy port only in tabbeam-browser entry', () => {
  const file = path.join(os.tmpdir(), `tabbeam-mcp-${process.pid}.json`);
  const original = {
    mcpServers: {
      'tabbeam-browser': { command: 'node', env: { TABBEAM_BROWSER_PORT: '18765' } },
      unrelated: { url: 'http://127.0.0.1:18765' },
    },
  };
  fs.writeFileSync(file, `${JSON.stringify(original)}\n`);
  const result = inspectMcpConfig(file, { port: 10088 });
  assert.equal(result.drift, true);
  assert.deepEqual(result.legacyPorts, [18765]);
  fs.rmSync(file, { force: true });
});

test('MCP alignment updates only tabbeam-browser env fields', () => {
  const file = path.join(os.tmpdir(), `tabbeam-mcp-align-${process.pid}.json`);
  const original = {
    mcpServers: {
      'tabbeam-browser': { command: 'node', env: { TABBEAM_BROWSER_PORT: '18765', KEEP: 'yes' } },
      unrelated: { command: 'other', args: ['unchanged'] },
    },
  };
  fs.writeFileSync(file, `${JSON.stringify(original)}\n`);
  const result = alignMcpConfig(file, { host: '127.0.0.1', port: 10088 });
  assert.equal(result.changed, true);
  const updated = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(updated.mcpServers['tabbeam-browser'].env.TABBEAM_BROWSER_PORT, '10088');
  assert.equal(updated.mcpServers['tabbeam-browser'].env.KEEP, 'yes');
  assert.deepEqual(updated.mcpServers.unrelated, original.mcpServers.unrelated);
  fs.rmSync(file, { force: true });
});
