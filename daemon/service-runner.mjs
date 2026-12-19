#!/usr/bin/env node
import fs from 'node:fs';
import { spawn } from 'node:child_process';

const target = process.argv[2];
if (!target) process.exit(64);
const log = (stream, chunk) => {
  try { stream.write(chunk); } catch {}
};
let stopping = false;
const stop = () => { stopping = true; child?.kill(); };
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
let child;
while (!stopping) {
  child = spawn(process.execPath, [target], {
    cwd: process.cwd(),
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', (chunk) => log(process.stdout, chunk));
  child.stderr.on('data', (chunk) => log(process.stderr, chunk));
  const code = await new Promise((resolve) => child.once('exit', (value, signal) => resolve(value ?? (signal ? 1 : 0))));
  child = null;
  if (stopping) break;
  try { fs.appendFileSync(process.stderr.fd, `[tabbeam-browser] daemon exited (${code}); restarting in 5s\n`); } catch {}
  await new Promise((resolve) => setTimeout(resolve, 5000));
}
