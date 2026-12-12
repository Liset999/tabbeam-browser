#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { hostForUrl, resolveConfig, resolveDataDir } from '../daemon/config.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PKG_ROOT = path.resolve(__dirname, '..');
const PKG_JSON = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8'));
const STABLE_EXT_DIR = path.join(resolveDataDir(), 'extension');
const BUNDLED_EXT_DIR = path.join(PKG_ROOT, 'extension');

function syncStableExtension() {
  if (!fs.existsSync(BUNDLED_EXT_DIR)) return BUNDLED_EXT_DIR;
  fs.mkdirSync(STABLE_EXT_DIR, { recursive: true, mode: 0o700 });
  for (const name of fs.readdirSync(BUNDLED_EXT_DIR)) {
    if (name === 'pairing.local.json' || name === '.DS_Store') continue;
    const src = path.join(BUNDLED_EXT_DIR, name);
    const dst = path.join(STABLE_EXT_DIR, name);
    if (fs.statSync(src).isFile()) {
      fs.copyFileSync(src, dst);
    }
  }
  return STABLE_EXT_DIR;
}

function runScript(relPath, extraArgs = []) {
  const child = spawn(process.execPath, [path.join(PKG_ROOT, relPath), ...extraArgs], {
    stdio: 'inherit',
    env: process.env,
  });
  child.on('exit', (code, signal) => {
    if (signal && process.platform !== 'win32') process.kill(process.pid, signal);
    process.exit(code ?? (signal ? 1 : 0));
  });
}

const [cmd = 'start', ...rest] = process.argv.slice(2);

if (cmd === '-h' || cmd === '--help' || cmd === 'help') {
  console.log(`tabbeam-browser v${PKG_JSON.version}

Usage:
  tabbeam-browser [start] [--watch-ext]  Start the local daemon (optional auto-reload on extension edits)
  tabbeam-browser reload                 Trigger hot-reload of the connected Chrome extension
  tabbeam-browser mcp                    Start the MCP stdio server
  tabbeam-browser extension-path         Sync extension to a stable path and print it
  tabbeam-browser bench                  Run the local latency & payload benchmark
  tabbeam-browser --version              Show version
`);
  process.exit(0);
}

if (cmd === '-v' || cmd === '--version' || cmd === 'version') {
  console.log(PKG_JSON.version);
  process.exit(0);
}

if (cmd === 'mcp') {
  runScript('daemon/mcp.mjs', rest);
} else if (cmd === 'extension-path') {
  const extDir = syncStableExtension();
  console.log(extDir);
  process.exit(0);
} else if (cmd === 'bench') {
  runScript('scripts/benchmark.mjs', rest);
} else if (cmd === 'reload') {
  const cfg = resolveConfig();
  const baseUrl = `http://${hostForUrl(cfg.host)}:${cfg.port}`;
  const headers = { 'Content-Type': 'application/json' };
  if (cfg.apiToken) headers.Authorization = `Bearer ${cfg.apiToken}`;
  fetch(`${baseUrl}/reload`, { method: 'POST', headers, body: '{}', signal: AbortSignal.timeout(15000) })
    .then(async (resp) => {
      const text = await resp.text();
      console.log(text);
      process.exitCode = resp.ok ? 0 : 1;
    })
    .catch((err) => {
      console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }));
      process.exitCode = 1;
    });
} else if (cmd === 'start') {
  const extDir = syncStableExtension();
  console.log(`[tabbeam-browser] Chrome unpacked extension path: ${extDir}`);
  runScript('daemon/server.mjs', rest);
} else {
  console.error(`Unknown command: ${cmd}\nRun "tabbeam-browser --help" for usage.`);
  process.exit(1);
}
