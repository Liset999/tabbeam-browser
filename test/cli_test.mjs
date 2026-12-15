import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'bin', 'cli.mjs');

test('CLI documents status, doctor, and extension path diagnostics', () => {
  const out = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /tabbeam-browser status/);
  assert.match(out.stdout, /tabbeam-browser doctor/);
  assert.match(out.stdout, /tabbeam-browser extension-path/);
});

test('CLI status reports a concise unreachable-daemon error', () => {
  const out = spawnSync(process.execPath, [cli, 'status'], {
    encoding: 'utf8',
    env: { ...process.env, TABBEAM_BROWSER_PORT: '1' },
  });
  assert.equal(out.status, 1);
  assert.match(out.stderr, /daemon status failed/);
  assert.doesNotMatch(out.stderr, /Error:\s+Error/);
});

function runCli(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (status, signal) => resolve({ status, signal, stdout, stderr }));
  });
}

test('CLI reload waits for complete response output on HTTP success and failure', async (t) => {
  let status = 200;
  let responseBody = JSON.stringify({ ok: true, reloaded: true, message: 'reload-complete', padding: 'x'.repeat(64 * 1024) });
  const server = http.createServer((req, res) => {
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/reload');
    req.resume();
    req.once('end', () => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(responseBody);
    });
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const env = { TABBEAM_BROWSER_HOST: '127.0.0.1', TABBEAM_BROWSER_PORT: String(port) };

  const success = await runCli(['reload'], env);
  assert.equal(success.status, 0);
  assert.equal(success.stdout, `${responseBody}\n`);
  assert.equal(success.stderr, '');

  status = 503;
  responseBody = JSON.stringify({ ok: false, error: { code: 'reload_timeout' } });
  const failure = await runCli(['reload'], env);
  assert.equal(failure.status, 1);
  assert.equal(failure.stdout, `${responseBody}\n`);
  assert.equal(failure.stderr, '');
});
