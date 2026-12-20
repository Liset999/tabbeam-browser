#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { hostForUrl, resolveConfig, resolveDataDir } from '../daemon/config.mjs';
import { alignMcpConfigs, inspectMcpConfigs } from '../daemon/mcp-config.mjs';
import { installService, serviceAction } from '../daemon/service.mjs';
import { ModuleManager, installModule, removeModule } from '../daemon/modules.mjs';
import { distillTrajectory, writeDistilledModule } from '../daemon/trajectory.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PKG_ROOT = path.resolve(__dirname, '..');
const PKG_JSON = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8'));
const STABLE_EXT_DIR = path.join(resolveDataDir(), 'extension');
const BUNDLED_EXT_DIR = path.join(PKG_ROOT, 'extension');

function syncStableExtension() {
  if (!fs.existsSync(BUNDLED_EXT_DIR)) return BUNDLED_EXT_DIR;
  fs.mkdirSync(STABLE_EXT_DIR, { recursive: true, mode: 0o700 });
  fs.chmodSync(STABLE_EXT_DIR, 0o700);

  // These files belong to the local machine and must never be copied from a
  // package checkout into the stable extension directory.
  const isLocalSecret = (name) => name === 'pairing.local.json'
    || name === 'pairing-token'
    || name === '.DS_Store'
    || /(?:^|[._-])(?:local|tmp|temp|secret|token|private|key)[._-].*/i.test(name)
    || /\.(?:key|pem|p12|pfx)$/i.test(name);
  const bundledFiles = new Set();
  const collectFiles = (dir, relative = '') => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (isLocalSecret(entry.name)) continue;
      const childRelative = path.join(relative, entry.name);
      const source = path.join(dir, entry.name);
      if (entry.isDirectory()) collectFiles(source, childRelative);
      else if (entry.isFile()) bundledFiles.add(childRelative);
    }
  };
  collectFiles(BUNDLED_EXT_DIR);

  // Remove stale packaged files while preserving local pairing and key files.
  const pruneStale = (dir, relative = '') => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (isLocalSecret(entry.name)) continue;
      const childRelative = path.join(relative, entry.name);
      const target = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        pruneStale(target, childRelative);
        if (!fs.readdirSync(target).length) fs.rmSync(target, { recursive: true, force: true });
      } else if (!bundledFiles.has(childRelative)) {
        fs.rmSync(target, { force: true });
      }
    }
  };
  pruneStale(STABLE_EXT_DIR);

  const copyFiles = (dir, relative = '') => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (isLocalSecret(entry.name)) continue;
      const childRelative = path.join(relative, entry.name);
      const source = path.join(dir, entry.name);
      const target = path.join(STABLE_EXT_DIR, childRelative);
      if (entry.isDirectory()) {
        if (fs.existsSync(target) && !fs.statSync(target).isDirectory()) fs.rmSync(target, { force: true });
        fs.mkdirSync(target, { recursive: true, mode: 0o700 });
        fs.chmodSync(target, 0o700);
        copyFiles(source, childRelative);
      } else if (entry.isFile()) {
        fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
        if (fs.existsSync(target) && !fs.statSync(target).isFile()) fs.rmSync(target, { force: true });
        fs.copyFileSync(source, target);
        fs.chmodSync(target, 0o644);
      }
    }
  };
  copyFiles(BUNDLED_EXT_DIR);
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

async function fetchDaemonStatus(cfg) {
  const baseUrl = `http://${hostForUrl(cfg.host)}:${cfg.port}`;
  const headers = cfg.apiToken ? { Authorization: `Bearer ${cfg.apiToken}` } : {};
  const response = await fetch(`${baseUrl}/status`, { headers, signal: AbortSignal.timeout(5000) });
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { ok: false, raw: text }; }
  if (!response.ok) throw new Error(body?.error?.message || `HTTP ${response.status}`);
  return body;
}

async function printDoctor({ fix = false } = {}) {
  const cfg = resolveConfig();
  const extDir = syncStableExtension();
  console.log(`Tabbeam Browser doctor v${PKG_JSON.version}`);
  console.log(`  config     http://${hostForUrl(cfg.host)}:${cfg.port}`);
  console.log(`  extension  ${extDir}`);
  const mcpConfigs = inspectMcpConfigs({ config: cfg });
  for (const item of mcpConfigs) {
    if (item.drift) {
      const old = item.legacyPorts?.length ? ` legacy port ${item.legacyPorts.join(', ')}` : '';
      console.error(`  mcp       ${item.file} points to a different daemon port${old}`);
      if (fix) {
        try {
          alignMcpConfigs({ config: cfg, env: process.env });
          console.log(`  mcp       aligned only the tabbeam-browser entry in ${item.file}`);
        } catch (error) {
          console.error(`  mcp       alignment failed (${error.message})`);
        }
      } else {
        console.error('  next       run "tabbeam-browser doctor --fix" to align that entry without changing other MCP servers');
      }
    }
  }
  try {
    const status = await fetchDaemonStatus(cfg);
    console.log(`  daemon     reachable (extension_connected=${Boolean(status.extension_connected)})`);
    if (!status.extension_connected) console.log('  next       load the unpacked extension from the path above in chrome://extensions');
    process.exitCode = status.extension_connected ? 0 : 1;
  } catch (error) {
    console.error(`  daemon     unreachable (${error.message})`);
    console.error(`  next       run "tabbeam-browser start" or set TABBEAM_BROWSER_PORT to a permitted free port`);
    process.exitCode = 1;
  }
}

const distillUsage = 'tabbeam-browser module distill <trace.json> --name <name> --origin <origin> [--out <dir>] [--install]';

function distillCommand(args, manager) {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: { name: { type: 'string' }, origin: { type: 'string' }, out: { type: 'string', default: '.' }, install: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) {
    console.log(`Usage: ${distillUsage}\nCompile a successful trajectory into a scenario module.`);
    process.exit(0);
  }
  if (positionals.length !== 1 || !values.name || !values.origin) throw new Error(`Usage: ${distillUsage}`);
  const input = fs.readFileSync(positionals[0], 'utf8');
  let trace;
  try { trace = JSON.parse(input); } catch { throw new Error('Invalid trajectory JSON'); }
  if (trace?.ok === false || trace?.success === false) throw new Error('Expected a successful trajectory');
  const distilled = distillTrajectory({
    name: values.name, origin: values.origin, description: trace?.description, toolName: trace?.toolName,
    steps: Array.isArray(trace) ? trace : trace?.steps,
  });
  const root = writeDistilledModule(distilled, values.out);
  if (values.install && root !== path.join(manager.dir, values.name)) installModule(root, manager.dir);
  return { ok: true, module: values.name, path: root, installed: Boolean(values.install) };
}

const [cmd = 'start', ...rest] = process.argv.slice(2);

if (cmd === '-h' || cmd === '--help' || cmd === 'help') {
  console.log(`tabbeam-browser v${PKG_JSON.version}

Usage:
  tabbeam-browser [start] [--watch-ext]  Start the local daemon (optional auto-reload on extension edits)
  tabbeam-browser reload                 Trigger hot-reload of the connected Chrome extension
  tabbeam-browser status                 Check daemon and extension connection status
  tabbeam-browser doctor                 Diagnose config, extension path, and daemon reachability
  tabbeam-browser doctor --fix            Align tabbeam-browser MCP entries to the resolved host and port
  tabbeam-browser service <install|uninstall|status|start|stop> Manage a user-level background daemon
  tabbeam-browser mcp                    Start the MCP stdio server
  tabbeam-browser extension-path         Sync extension to a stable path and print it
  tabbeam-browser bench                  Run the local latency & payload benchmark
  tabbeam-browser module <list|install|enable|disable|remove> ... Manage scenario modules
  ${distillUsage}
    Compile an array or {steps:[{action,args}]} into <dir>/<name> (default .). Supply fill values at runtime.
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
} else if (cmd === 'module') {
  const manager = new ModuleManager();
  const action = rest[0];
  try {
    if (action === 'list' || action === 'search') console.log(JSON.stringify(manager.list(rest[1] || ''), null, 2));
    else if (action === 'distill') console.log(JSON.stringify(distillCommand(rest.slice(1), manager), null, 2));
    else if (action === 'install') console.log(JSON.stringify({ ok: true, module: installModule(rest[1]) }, null, 2));
    else if (action === 'enable') console.log(JSON.stringify(await manager.activate(rest[1]), null, 2));
    else if (action === 'disable') console.log(JSON.stringify(manager.deactivate(rest[1]), null, 2));
    else if (action === 'remove') { removeModule(rest[1]); console.log(JSON.stringify({ ok: true, removed: rest[1] })); }
    else throw new Error('Usage: tabbeam-browser module <list|distill|install <local-path>|enable <name>|disable <name>|remove <name>>');
  } catch (error) { console.error(JSON.stringify({ ok: false, error: error.message })); process.exitCode = 1; }
} else if (cmd === 'status') {
  fetchDaemonStatus(resolveConfig())
    .then((status) => console.log(JSON.stringify(status, null, 2)))
    .catch((error) => { console.error(`[tabbeam-browser] daemon status failed: ${error.message}`); process.exitCode = 1; });
} else if (cmd === 'doctor') {
  printDoctor({ fix: rest.includes('--fix') }).catch((error) => { console.error(`[tabbeam-browser] doctor failed: ${error.message}`); process.exitCode = 1; });
} else if (cmd === 'service') {
  const action = rest[0] || 'status';
  try {
    if (action === 'install') {
      const result = installService();
      console.log(JSON.stringify(result, null, 2));
    } else if (['status', 'start', 'stop'].includes(action)) {
      const result = serviceAction(action);
      if (result.stdout) process.stdout.write(result.stdout);
      if (result.stderr) process.stderr.write(result.stderr);
      if (result.status !== 0) process.exitCode = result.status ?? 1;
    } else if (action === 'uninstall') {
      const { servicePaths } = await import('../daemon/service.mjs');
      const paths = servicePaths();
      let fallbackRemoved = false;
      if (process.platform === 'win32') serviceAction('stop');
      if (process.platform === 'win32') {
        const { spawnSync: run } = await import('node:child_process');
        const hasFallback = fs.existsSync(paths.startupScript) && !fs.existsSync(paths.script);
        fallbackRemoved = hasFallback;
        const result = hasFallback ? { status: 0, stdout: '', stderr: '' } : run('schtasks.exe', ['/Delete', '/TN', paths.taskName, '/F'], { encoding: 'utf8', windowsHide: true });
        if (result.status !== 0 && !/does not exist|cannot find/i.test(result.stderr || '')) throw new Error(result.stderr?.trim() || 'schtasks could not remove the user task');
        fs.rmSync(paths.script, { force: true });
        fs.rmSync(paths.startupScript, { force: true });
      } else if (process.platform === 'darwin') {
        serviceAction('stop');
        fs.rmSync(paths.unit, { force: true });
      } else {
        serviceAction('stop');
        fs.rmSync(paths.unit, { force: true });
        const { spawnSync: run } = await import('node:child_process');
        run('systemctl', ['--user', 'daemon-reload'], { encoding: 'utf8' });
      }
      console.log(JSON.stringify({ ok: true, removed: process.platform === 'win32' ? paths.taskName : paths.unit, fallbackRemoved }, null, 2));
    } else throw new Error('Usage: tabbeam-browser service <install|uninstall|status|start|stop>');
  } catch (error) {
    console.error(`[tabbeam-browser] service ${action} failed: ${error.message}`);
    process.exitCode = 1;
  }
} else if (cmd === 'reload') {
  async function runReload() {
    const cfg = resolveConfig();
    const baseUrl = `http://${hostForUrl(cfg.host)}:${cfg.port}`;
    const headers = { 'Content-Type': 'application/json' };
    if (cfg.apiToken) headers.Authorization = `Bearer ${cfg.apiToken}`;
    const resp = await fetch(`${baseUrl}/reload`, {
      method: 'POST', headers, body: '{}', signal: AbortSignal.timeout(15000),
    });
    const text = await resp.text();
    // Wait for stdout's write callback before allowing the process to finish.
    await new Promise((resolve, reject) => {
      process.stdout.write(text.endsWith('\n') ? text : `${text}\n`, (error) => error ? reject(error) : resolve());
    });
    return resp.ok ? 0 : 1;
  }
  runReload()
    .then((code) => { process.exitCode = code; })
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
