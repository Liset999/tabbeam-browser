import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { parsePolicyConfig } from './policy.mjs';

export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 10088;
// Kept in one place so diagnostics can identify installations created by the
// pre-10088 bridge without allowing that endpoint to become the default again.
export const LEGACY_PORTS = Object.freeze([18765]);

function readEnv(env, primaryName, legacyName, fallback) {
  const primary = env[primaryName];
  if (primary !== undefined && String(primary).trim() !== '') return String(primary).trim();
  const legacy = env[legacyName];
  if (legacy !== undefined && String(legacy).trim() !== '') return String(legacy).trim();
  return fallback;
}

export function readApiToken(env = process.env) {
  return readEnv(env, 'TABBEAM_BROWSER_API_TOKEN', 'LANBO_BRIDGE_API_TOKEN', '');
}

export function resolveActionPolicy(env = process.env) {
  const configured = readEnv(env, 'TABBEAM_ACTION_POLICY', 'TABBEAM_ACTION_POLICY', '');
  if (!configured) return parsePolicyConfig({ default: 'allow', origins: {} });
  const raw = configured.trim();
  let value;
  if (raw.startsWith('{') || raw.startsWith('[')) value = raw;
  else value = fs.readFileSync(path.resolve(raw), 'utf8');
  return parsePolicyConfig(value);
}

export function resolveDataDir(env = process.env) {
  const configured = readEnv(env, 'TABBEAM_BROWSER_DATA_DIR', 'LANBO_BRIDGE_DATA_DIR', '');
  if (configured) return path.resolve(configured);
  return path.join(os.homedir(), '.config', 'tabbeam-browser');
}

export function resolveOutputDir(env = process.env) {
  const configured = readEnv(env, 'TABBEAM_BROWSER_OUTPUT_DIR', 'LANBO_BRIDGE_OUTPUT_DIR', '');
  if (configured) return path.resolve(configured);
  return path.join(os.tmpdir(), 'tabbeam-browser');
}

export function validateHost(value) {
  const host = String(value ?? '').trim();
  if (!host || /[\u0000-\u0020/\\]/.test(host)) {
    throw new Error(`Invalid host '${value}'. Use a hostname or IP address without spaces.`);
  }
  return host;
}

export function validatePort(value) {
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) {
    throw new Error(`Invalid port '${value}'. Use an integer from 1 to 65535.`);
  }
  const port = Number(text);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port '${value}'. Use an integer from 1 to 65535.`);
  }
  return port;
}

export function hostForUrl(host) {
  if (host === '0.0.0.0') return '127.0.0.1';
  if (host === '::' || host === '[::]') return '::1';
  return host;
}

export function makeWsUrl(host, port) {
  const urlHost = hostForUrl(host);
  const formattedHost = net.isIP(urlHost) === 6 ? `[${urlHost.replace(/^\[|\]$/g, '')}]` : urlHost;
  return `ws://${formattedHost}:${port}/ws`;
}

export function resolveConfig(env = process.env) {
  const stored = readStoredConfig(env);
  const pairing = readPairingEndpoint(env);
  const hostValue = readEnv(env, 'TABBEAM_BROWSER_HOST', 'LANBO_BRIDGE_HOST', stored.host || pairing.host || DEFAULT_HOST);
  const portValue = readEnv(env, 'TABBEAM_BROWSER_PORT', 'LANBO_BRIDGE_PORT', String(stored.port || pairing.port || DEFAULT_PORT));
  const host = validateHost(hostValue);
  const port = validatePort(portValue);
  return { host, port, wsUrl: makeWsUrl(host, port), apiToken: readApiToken(env) };
}

function readStoredConfig(env) {
  const file = path.join(resolveDataDir(env), 'config.json');
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    const port = value?.port === undefined ? '' : String(value.port).trim();
    return {
      host: typeof value?.host === 'string' ? value.host.trim() : '',
      port: LEGACY_PORTS.includes(Number(port)) ? '' : port,
    };
  } catch {
    return { host: '', port: '' };
  }
}

function readPairingEndpoint(env) {
  const file = path.join(resolveDataDir(env), 'extension', 'pairing.local.json');
  try {
    const wsUrl = new URL(JSON.parse(fs.readFileSync(file, 'utf8'))?.wsUrl);
    const port = wsUrl.port;
    if (!port || LEGACY_PORTS.includes(Number(port))) return { host: '', port: '' };
    return { host: wsUrl.hostname.replace(/^\[|\]$/g, ''), port };
  } catch {
    return { host: '', port: '' };
  }
}

export const DEFAULT_TIMEOUTS = Object.freeze({ mcpMs: 50000, daemonMs: 45000, extensionMs: 30000, moduleMs: 120000, moduleFailureThreshold: 3 });
export function resolveTimeouts(env = process.env) {
  const read = (name, fallback) => {
    const value = Number(env[name]);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  return { mcpMs: read('TABBEAM_MCP_TIMEOUT_MS', DEFAULT_TIMEOUTS.mcpMs), daemonMs: read('TABBEAM_DAEMON_TIMEOUT_MS', DEFAULT_TIMEOUTS.daemonMs), extensionMs: read('TABBEAM_EXTENSION_TIMEOUT_MS', DEFAULT_TIMEOUTS.extensionMs), moduleMs: read('TABBEAM_MODULE_TIMEOUT_MS', DEFAULT_TIMEOUTS.moduleMs), moduleFailureThreshold: read('TABBEAM_MODULE_FAILURE_THRESHOLD', DEFAULT_TIMEOUTS.moduleFailureThreshold) };
}
