import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveConfig, resolveDataDir } from './config.mjs';

export const SERVICE_NAME = 'Tabbeam Browser';
export const SERVICE_ID = 'com.tabbeam.browser';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER = path.join(ROOT, 'daemon', 'server.mjs');

export function servicePaths(env = process.env, platform = process.platform) {
  const dataDir = resolveDataDir(env);
  const logsDir = path.join(dataDir, 'logs');
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return {
      dataDir, logsDir,
      script: path.join(dataDir, 'tabbeam-browser-service.vbs'),
      startupScript: path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'tabbeam-browser.vbs'),
      taskName: SERVICE_NAME,
    };
  }
  if (platform === 'darwin') {
    return { dataDir, logsDir, unit: path.join(os.homedir(), 'Library', 'LaunchAgents', `${SERVICE_ID}.plist`) };
  }
  return { dataDir, logsDir, unit: path.join(os.homedir(), '.config', 'systemd', 'user', 'tabbeam-browser.service') };
}

function quoteVbs(value) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

export function windowsServiceScript(env = process.env) {
  const paths = servicePaths(env, 'win32');
  const cfg = resolveConfig(env);
  const node = process.execPath;
  const runner = path.join(ROOT, 'daemon', 'service-runner.mjs');
  const log = path.join(paths.logsDir, 'daemon.log');
  const err = path.join(paths.logsDir, 'daemon.err.log');
  const command = `cmd.exe /d /c ${quoteVbs(`${quoteVbs(node)} ${quoteVbs(runner)} ${quoteVbs(SERVER)} >> ${quoteVbs(log)} 2>> ${quoteVbs(err)}`)}`;
  return [
    'Option Explicit',
    'Dim shell, processEnv, command',
    'Set shell = CreateObject("WScript.Shell")',
    'Set processEnv = shell.Environment("Process")',
    `processEnv("TABBEAM_BROWSER_DATA_DIR") = ${quoteVbs(paths.dataDir)}`,
    `processEnv("TABBEAM_BROWSER_HOST") = ${quoteVbs(cfg.host)}`,
    `processEnv("TABBEAM_BROWSER_PORT") = ${quoteVbs(cfg.port)}`,
    `command = ${quoteVbs(command)}`,
    // The VBS host and its child are hidden. The runner applies a five-second
    // backoff between crashes, so an unhealthy daemon cannot spin on login.
    'shell.Run command, 0, False',
  ].join('\r\n') + '\r\n';
}

export function launchdPlist(env = process.env) {
  const paths = servicePaths(env, 'darwin');
  const cfg = resolveConfig(env);
  const runner = path.join(ROOT, 'daemon', 'service-runner.mjs');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${SERVICE_ID}</string>
<key>ProgramArguments</key><array><string>${process.execPath}</string><string>${runner}</string><string>${SERVER}</string></array>
<key>WorkingDirectory</key><string>${ROOT}</string>
<key>EnvironmentVariables</key><dict><key>TABBEAM_BROWSER_HOST</key><string>${cfg.host}</string><key>TABBEAM_BROWSER_PORT</key><string>${cfg.port}</string><key>TABBEAM_BROWSER_DATA_DIR</key><string>${paths.dataDir}</string></dict>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
<key>StandardOutPath</key><string>${path.join(paths.logsDir, 'daemon.log')}</string>
<key>StandardErrorPath</key><string>${path.join(paths.logsDir, 'daemon.err.log')}</string>
</dict></plist>\n`;
}

export function systemdUnit(env = process.env) {
  const paths = servicePaths(env, 'linux');
  const cfg = resolveConfig(env);
  const runner = path.join(ROOT, 'daemon', 'service-runner.mjs');
  return `[Unit]\nDescription=Tabbeam Browser local Chrome bridge\nAfter=default.target\n\n[Service]\nType=simple\nWorkingDirectory=${ROOT}\nExecStart=${process.execPath} ${runner} ${SERVER}\nRestart=on-failure\nRestartSec=5\nEnvironment=TABBEAM_BROWSER_HOST=${cfg.host}\nEnvironment=TABBEAM_BROWSER_PORT=${cfg.port}\nEnvironment=TABBEAM_BROWSER_DATA_DIR=${paths.dataDir}\n\n[Install]\nWantedBy=default.target\n`;
}

function writePrivate(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, contents, { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch {}
}

function command(program, args, options = {}) {
  return spawnSync(program, args, { encoding: 'utf8', stdio: 'pipe', windowsHide: true, ...options });
}

export function installService({ env = process.env, platform = process.platform } = {}) {
  const paths = servicePaths(env, platform);
  fs.mkdirSync(paths.logsDir, { recursive: true, mode: 0o700 });
  if (platform === 'win32') {
    writePrivate(paths.script, windowsServiceScript(env));
    // No /RU SYSTEM or /RL HIGHEST is used. schtasks therefore creates a
    // per-user logon task and never invokes UAC elevation.
    const result = command('schtasks.exe', ['/Create', '/TN', paths.taskName, '/TR', `wscript.exe //B //NoLogo "${paths.script}"`, '/SC', 'ONLOGON', '/F']);
    if (result.status !== 0) {
      // Some managed Windows profiles disable schtasks. Startup is still a
      // per-user, non-elevated fallback and uses the same hidden launcher.
      fs.rmSync(paths.script, { force: true });
      writePrivate(paths.startupScript, windowsServiceScript(env));
      return {
        ok: true, platform, path: paths.startupScript, fallback: 'startup',
        fallbackReason: 'schtasks failed',
        schtasks: { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' },
        logsDir: paths.logsDir,
      };
    }
    return { ok: true, platform, path: paths.script, taskName: paths.taskName, logsDir: paths.logsDir };
  }
  if (platform === 'darwin') {
    writePrivate(paths.unit, launchdPlist(env));
    const uid = String(process.getuid?.() ?? '');
    if (uid) command('launchctl', ['bootstrap', `gui/${uid}`, paths.unit]);
    return { ok: true, platform, path: paths.unit, logsDir: paths.logsDir };
  }
  writePrivate(paths.unit, systemdUnit(env));
  command('systemctl', ['--user', 'daemon-reload']);
  command('systemctl', ['--user', 'enable', '--now', 'tabbeam-browser.service']);
  return { ok: true, platform, path: paths.unit, logsDir: paths.logsDir };
}

export function serviceAction(action, { env = process.env, platform = process.platform } = {}) {
  const paths = servicePaths(env, platform);
  if (action === 'status') {
    if (platform === 'win32') {
      if (fs.existsSync(paths.startupScript) && !fs.existsSync(paths.script)) return { status: 0, stdout: 'Startup fallback: installed (schtasks unavailable)\n', stderr: '' };
      return command('schtasks.exe', ['/Query', '/TN', paths.taskName, '/FO', 'LIST']);
    }
    if (platform === 'darwin') return command('launchctl', ['print', `${`gui/${process.getuid?.() ?? ''}`}/${SERVICE_ID}`]);
    return command('systemctl', ['--user', 'status', 'tabbeam-browser.service', '--no-pager']);
  }
  if (platform === 'win32') {
    if (fs.existsSync(paths.startupScript) && !fs.existsSync(paths.script)) {
      if (action === 'start') return command('wscript.exe', ['//B', '//NoLogo', paths.startupScript]);
      if (action === 'stop') return { status: 0, stdout: 'Startup fallback cannot stop the current process; it is disabled for the next logon\n', stderr: '' };
    }
    const verb = action === 'start' ? '/Run' : '/End';
    return command('schtasks.exe', [verb, '/TN', paths.taskName]);
  }
  if (platform === 'darwin') return command('launchctl', [action === 'start' ? 'kickstart' : 'kill', action === 'start' ? `gui/${process.getuid?.() ?? ''}/${SERVICE_ID}` : `SIGTERM`, `${action === 'start' ? '' : `gui/${process.getuid?.() ?? ''}/${SERVICE_ID}`}`].filter(Boolean));
  return command('systemctl', ['--user', action, 'tabbeam-browser.service']);
}

