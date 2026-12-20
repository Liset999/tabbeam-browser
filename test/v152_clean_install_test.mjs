import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const node = process.execPath;

function tempDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function cleanEnv(home, dataDir, port) {
  const env = { ...process.env, HOME: home, TABBEAM_BROWSER_DATA_DIR: dataDir, TABBEAM_BROWSER_PORT: String(port), TABBEAM_BROWSER_HOST: '127.0.0.1' };
  for (const key of Object.keys(env)) if (key.startsWith('TABBEAM_') || key.startsWith('LANBO_BRIDGE_')) delete env[key];
  Object.assign(env, { HOME: home, TABBEAM_BROWSER_DATA_DIR: dataDir, TABBEAM_BROWSER_PORT: String(port), TABBEAM_BROWSER_HOST: '127.0.0.1' });
  return env;
}

function referencedManifestFiles(manifest) {
  const refs = new Set();
  const visit = (value) => {
    if (typeof value === 'string' && /\.(?:js|html|png|json)$/i.test(value) && !value.includes('://')) refs.add(value);
    else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') Object.values(value).forEach(visit);
  };
  visit(manifest);
  return refs;
}

function allFiles(dir, relative = '') {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const child = path.join(relative, entry.name);
    if (entry.isDirectory()) files.push(...allFiles(path.join(dir, entry.name), child));
    else if (entry.isFile()) files.push(child);
  }
  return files;
}

function readMcpTools(cliRoot, env) {
  const input = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
  ].map((message) => JSON.stringify(message)).join('\n') + '\n';
  const out = spawnSync(node, [path.join(cliRoot, 'bin/cli.mjs'), 'mcp'], { cwd: cliRoot, env, input, timeout: 5000, encoding: 'utf8' });
  assert.ok(!out.error || out.error.code === 'ETIMEDOUT', out.error?.message);
  assert.ok(out.stdout, out.stderr);
  const reply = out.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line)).find((message) => message.id === 2);
  return reply?.result?.tools || [];
}

test('fresh npm-pack install synchronizes the complete extension and starts cleanly', async () => {
  const work = tempDir('tabbeam-v152-pack-');
  const packDir = path.join(work, 'pack');
  const unpackDir = path.join(work, 'unpack');
  const home = path.join(work, 'home');
  const dataDir = path.join(home, '.config', 'tabbeam-browser');
  fs.mkdirSync(packDir, { recursive: true });
  fs.mkdirSync(unpackDir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });

  const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const packed = spawnSync(npmCommand, ['pack', '--silent', '--pack-destination', packDir], { cwd: root, encoding: 'utf8', shell: process.platform === 'win32' });
  assert.equal(packed.status, 0, packed.stderr);
  const tarballs = fs.readdirSync(packDir).filter((name) => name.endsWith('.tgz'));
  assert.equal(tarballs.length, 1);
  execFileSync('tar', ['-xzf', path.join(packDir, tarballs[0]), '-C', unpackDir]);
  const cliRoot = path.join(unpackDir, 'package');
  // npm would install dependencies beside the unpacked package. Reuse this
  // checkout's already-installed dependency tree to keep the test offline.
  const installedModules = path.join(cliRoot, 'node_modules');
  try {
    fs.symlinkSync(path.join(root, 'node_modules'), installedModules, 'dir');
  } catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    fs.cpSync(path.join(root, 'node_modules'), installedModules, { recursive: true });
  }

  const port = await freePort();
  const env = cleanEnv(home, dataDir, port);
  const extensionPath = spawnSync(node, [path.join(cliRoot, 'bin/cli.mjs'), 'extension-path'], { cwd: cliRoot, env, encoding: 'utf8' });
  assert.equal(extensionPath.status, 0, extensionPath.stderr);
  const stable = extensionPath.stdout.trim();
  assert.equal(stable, path.join(dataDir, 'extension'));
  assert.ok(fs.existsSync(path.join(stable, 'icons', 'icon-16.png')));
  assert.ok(fs.existsSync(path.join(stable, 'lib', 'page-helpers.js')));

  const manifest = JSON.parse(fs.readFileSync(path.join(stable, 'manifest.json'), 'utf8'));
  for (const relative of referencedManifestFiles(manifest)) assert.ok(fs.existsSync(path.join(stable, relative)), relative);
  const bundledFiles = allFiles(path.join(cliRoot, 'extension')).filter((relative) => relative !== 'pairing.local.json' && relative !== '.DS_Store');
  assert.deepEqual(allFiles(stable).sort(), bundledFiles.sort());

  const start = spawn(node, [path.join(cliRoot, 'bin/cli.mjs'), 'start'], { cwd: cliRoot, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let startOutput = '';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`daemon start timeout: ${startOutput}`)), 5000);
    const onData = (chunk) => {
      startOutput += chunk;
      if (startOutput.includes('listening on')) { clearTimeout(timer); resolve(); }
    };
    start.stdout.on('data', onData);
    start.stderr.on('data', (chunk) => { startOutput += chunk; });
    start.once('error', reject);
  });
  assert.ok(fs.existsSync(path.join(dataDir, 'extension', 'pairing.local.json')));
  const pairing = JSON.parse(fs.readFileSync(path.join(dataDir, 'extension', 'pairing.local.json'), 'utf8'));
  assert.match(pairing.wsUrl, new RegExp(`:${port}/ws$`));

  const doctor = spawnSync(node, [path.join(cliRoot, 'bin/cli.mjs'), 'doctor'], { cwd: cliRoot, env, encoding: 'utf8' });
  assert.ok([0, 1].includes(doctor.status), `${doctor.stdout}\n${doctor.stderr}`);
  assert.match(doctor.stdout, /daemon\s+reachable/);
  const tools = readMcpTools(cliRoot, env);
  assert.equal(tools.length, 29);
  try { process.kill(-start.pid, 'SIGTERM'); } catch { start.kill('SIGTERM'); }
  await new Promise((resolve) => start.once('close', resolve));
});
