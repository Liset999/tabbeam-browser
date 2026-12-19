import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LEGACY_PORTS } from './config.mjs';

const ENTRY_NAME = 'tabbeam-browser';

export function mcpConfigCandidates(env = process.env) {
  const explicit = String(env.TABBEAM_BROWSER_MCP_CONFIG || '').trim();
  const home = os.homedir();
  const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const candidates = explicit ? [explicit] : [
    path.join(home, '.cursor', 'mcp.json'),
    path.join(home, '.config', 'claude', 'claude_desktop_config.json'),
    path.join(appData, 'Claude', 'claude_desktop_config.json'),
  ];
  return [...new Set(candidates.map((value) => path.resolve(value)))];
}

function entryContainsPort(entry, port) {
  if (!entry || typeof entry !== 'object') return false;
  return JSON.stringify(entry).includes(String(port));
}

function explicitPorts(entry) {
  const text = JSON.stringify(entry);
  const ports = new Set();
  for (const match of text.matchAll(/(?:TABBEAM_BROWSER_PORT|LANBO_BRIDGE_PORT|TABBEAM_BROWSER_URL|--port|127\.0\.0\.1|localhost|127\.0\.0\.1:|localhost:)[^0-9]{0,12}(\d{2,5})/g)) {
    const port = Number(match[1]);
    if (port >= 1 && port <= 65535) ports.add(port);
  }
  return [...ports];
}

export function inspectMcpConfig(file, currentConfig) {
  let value;
  try { value = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { return { file, exists: fs.existsSync(file), parseError: error.message, drift: false }; }
  const entry = value?.mcpServers?.[ENTRY_NAME];
  if (!entry) return { file, exists: true, configured: false, drift: false };
  const legacyPorts = LEGACY_PORTS.filter((port) => entryContainsPort(entry, port));
  const currentPort = Number(currentConfig?.port);
  const configuredPorts = explicitPorts(entry);
  const currentDrift = currentPort && configuredPorts.length > 0 && !configuredPorts.includes(currentPort);
  return { file, exists: true, configured: true, drift: Boolean(legacyPorts.length || currentDrift), legacyPorts, configuredPorts, currentPort, entry };
}

export function inspectMcpConfigs({ env = process.env, config = null } = {}) {
  return mcpConfigCandidates(env).filter((file) => fs.existsSync(file)).map((file) => inspectMcpConfig(file, config));
}

export function alignMcpConfig(file, currentConfig) {
  const value = JSON.parse(fs.readFileSync(file, 'utf8'));
  const entry = value?.mcpServers?.[ENTRY_NAME];
  if (!entry || typeof entry !== 'object') return { changed: false, file, reason: 'tabbeam-browser entry not found' };
  entry.env = { ...(entry.env && typeof entry.env === 'object' ? entry.env : {}) };
  entry.env.TABBEAM_BROWSER_HOST = currentConfig.host;
  entry.env.TABBEAM_BROWSER_PORT = String(currentConfig.port);
  const serialized = `${JSON.stringify(value, null, 2)}\n`;
  fs.writeFileSync(file, serialized, { mode: 0o600 });
  return { changed: true, file, port: currentConfig.port };
}

export function alignMcpConfigs({ env = process.env, config }) {
  return inspectMcpConfigs({ env, config }).filter((item) => item.configured && item.drift).map((item) => alignMcpConfig(item.file, config));
}

