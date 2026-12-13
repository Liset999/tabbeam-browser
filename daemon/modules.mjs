import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import crypto from 'node:crypto';

export const MODULES_DIR = process.env.TABBEAM_MODULES_DIR ? path.resolve(process.env.TABBEAM_MODULES_DIR) : path.join(os.homedir(), '.tabbeam', 'modules');
export const MODULE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const MODULE_ERROR_CODES = Object.freeze({ MODULE_NOT_FOUND: 'module_not_found', MODULE_NOT_ACTIVE: 'module_not_active', MODULE_INVALID: 'module_invalid', CAPABILITY_DENIED: 'capability_denied', ORIGIN_DENIED: 'origin_denied', CDP_NOT_APPROVED: 'cdp_not_approved', TOOL_NOT_FOUND: 'module_tool_not_found', MODULE_TIMEOUT: 'module_timeout', MODULE_DEGRADED: 'module_degraded' });

function error(code, message, module = null, version = null, recoverable = false, details = undefined) {
  return { code, message, module, version, recoverable, traceId: crypto.randomUUID(), ...(details ? { details } : {}) };
}
function resultError(err) { return { ok: false, error: err }; }
function validName(name) { return typeof name === 'string' && MODULE_NAME_RE.test(name); }
function validOrigin(origin) {
  try { const u = new URL(origin); return ['http:', 'https:'].includes(u.protocol) && u.origin === origin; } catch { return false; }
}
function originAllowed(origin, allowed) {
  const hasWildcard = allowed.includes('*');
  if (!origin) return hasWildcard;
  let actual;
  try { actual = new URL(origin); } catch { return false; }
  if (!['http:', 'https:'].includes(actual.protocol) || !actual.hostname) return false;
  return allowed.some((candidate) => {
    if (candidate === '*') return true;
    const dynamic = /^https?:\/\/(localhost|127\.0\.0\.1):\*$/.exec(candidate);
    try {
      const expected = new URL(dynamic ? candidate.replace(':*', '') : candidate);
      if (actual.protocol !== expected.protocol || actual.hostname !== expected.hostname) return false;
      if (dynamic) return true;
      return actual.port === expected.port;
    } catch { return false; }
  });
}
function validManifest(m) {
  if (!m || typeof m !== 'object' || !validName(m.name)) throw new Error('manifest.name must match /^[a-z0-9][a-z0-9-]{0,63}$/');
  if (!m.version) throw new Error('manifest.version is required');
  if (!Array.isArray(m.allowedOrigins) || !Array.isArray(m.capabilities) || !Array.isArray(m.tools)) throw new Error('manifest.allowedOrigins, capabilities and tools must be arrays');
  return { ...m, name: m.name, capabilities: m.capabilities.map(String), allowedOrigins: m.allowedOrigins.map(String), tools: m.tools.map(t => typeof t === 'string' ? { name: t } : t), timeoutMs: Number(m.timeoutMs) || 30000 };
}

export class ModuleManager {
  constructor({ dir = MODULES_DIR, globalTimeoutMs = 120000, failureThreshold = 3, approveCdp = false } = {}) {
    this.dir = path.resolve(dir); this.globalTimeoutMs = globalTimeoutMs; this.failureThreshold = failureThreshold; this.approveCdp = Boolean(approveCdp); this.records = new Map();
  }
  scan() {
    const found = new Map();
    if (!fs.existsSync(this.dir)) { this.records = found; return found; }
    for (const entry of fs.readdirSync(this.dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const root = path.join(this.dir, entry.name), file = path.join(root, 'manifest.json');
      try {
        const manifest = validManifest(JSON.parse(fs.readFileSync(file, 'utf8')));
        const old = this.records.get(manifest.name);
        found.set(manifest.name, { root, manifest, active: Boolean(old?.active), impl: old?.impl || null, failures: old?.failures || 0, degraded: Boolean(old?.degraded), reason: old?.reason || null, cdpApproved: Boolean(old?.cdpApproved) });
      } catch (e) { found.set(entry.name, { root, manifest: null, active: false, error: e.message, failures: 0, degraded: false, cdpApproved: false }); }
    }
    this.records = found; return found;
  }
  list(query = '') { this.scan(); const q = String(query).toLowerCase(); return [...this.records.values()].filter(r => !q || r.manifest?.name.toLowerCase().includes(q) || r.manifest?.description?.toLowerCase().includes(q)).map(r => ({ name: r.manifest?.name || path.basename(r.root), version: r.manifest?.version || null, description: r.manifest?.description || '', active: r.active, degraded: r.degraded, error: r.error || null })); }
  matchOrigin(urlOrOrigin) {
    this.scan();
    let origin;
    try { const parsed = new URL(String(urlOrOrigin)); if (!['http:', 'https:'].includes(parsed.protocol)) return []; origin = parsed.origin; } catch { return []; }
    return [...this.records.values()]
      .filter(rec => rec.manifest && !rec.degraded && originAllowed(origin, rec.manifest.allowedOrigins))
      .map(rec => ({ name: rec.manifest.name, description: rec.manifest.description || '', active: Boolean(rec.active), tools: rec.manifest.tools.map(tool => tool.name) }));
  }
  get(name) { this.scan(); return this.records.get(name); }
  async activate(name, { approveCdp = this.approveCdp } = {}) {
    const rec = this.get(name); if (!rec?.manifest) return resultError(error(MODULE_ERROR_CODES.MODULE_NOT_FOUND, `Module '${name}' was not found`, name));
    if (rec.manifest.capabilities.includes('cdp') && !approveCdp) return resultError(error(MODULE_ERROR_CODES.CDP_NOT_APPROVED, `Module '${name}' requests chrome.debugger approval`, name, rec.manifest.version, true));
    if (rec.manifest.capabilities.includes('cdp')) rec.cdpApproved = true;
    if (!rec.impl) { try { rec.impl = await import(`${pathToFileURL(path.join(rec.root, 'impl.mjs')).href}?v=${Date.now()}`); } catch (e) { return resultError(error(MODULE_ERROR_CODES.MODULE_INVALID, `Cannot load module '${name}': ${e.message}`, name, rec.manifest.version)); } }
    rec.active = true; rec.degraded = false; rec.reason = null; rec.failures = 0; return { ok: true, module: { name, version: rec.manifest.version }, tools: rec.manifest.tools.map(t => `${name}__${t.name}`) };
  }
  deactivate(name) { const rec = this.get(name); if (!rec) return resultError(error(MODULE_ERROR_CODES.MODULE_NOT_FOUND, `Module '${name}' was not found`, name)); rec.active = false; return { ok: true, module: name }; }
  toolDefinitions() { this.scan(); const out = []; for (const rec of this.records.values()) if (rec.active && rec.manifest && !rec.degraded) for (const t of rec.manifest.tools) out.push({ name: `${rec.manifest.name}__${t.name}`, description: t.description || `Scenario module tool ${t.name}`, inputSchema: t.inputSchema || { type: 'object', properties: {}, additionalProperties: true }, module: rec.manifest.name, version: rec.manifest.version, tool: t.name }); return out; }
  authorize(name, origin, capability) {
    const rec = this.get(name); if (!rec?.manifest) return error(MODULE_ERROR_CODES.MODULE_NOT_FOUND, `Module '${name}' was not found`, name);
    if (!rec.active) return error(MODULE_ERROR_CODES.MODULE_NOT_ACTIVE, `Module '${name}' is not active`, name, rec.manifest.version, true);
    if (rec.degraded) return error(MODULE_ERROR_CODES.MODULE_DEGRADED, `Module '${name}' is degraded${rec.reason ? `: ${rec.reason}` : ''}; recoverable after reset`, name, rec.manifest.version, true, { reason: rec.reason || 'failure threshold reached', fallback: 'core' });
    if (!originAllowed(origin, rec.manifest.allowedOrigins)) return error(MODULE_ERROR_CODES.ORIGIN_DENIED, `Origin '${origin}' is not allowed by module`, name, rec.manifest.version, true);
    if (capability && !rec.manifest.capabilities.includes(capability)) return error(MODULE_ERROR_CODES.CAPABILITY_DENIED, `Capability '${capability}' is not declared by module`, name, rec.manifest.version, true);
    if (capability === 'cdp' && !rec.cdpApproved) return error(MODULE_ERROR_CODES.CDP_NOT_APPROVED, 'chrome.debugger approval is required for this module', name, rec.manifest.version, true);
    return null;
  }
  async call(qualified, args = {}, context = {}) {
    const rawQualified = String(qualified); const separator = rawQualified.indexOf('__'); const dot = rawQualified.indexOf('.'); const splitAt = separator >= 0 ? separator : dot; const name = splitAt >= 0 ? rawQualified.slice(0, splitAt) : rawQualified; const toolName = splitAt >= 0 ? rawQualified.slice(splitAt + (separator >= 0 ? 2 : 1)) : ''; const rec = this.get(name);
    const auth = this.authorize(name, context.origin, context.capability); if (auth) return resultError(auth);
    const spec = rec?.manifest?.tools.find(t => t.name === toolName); if (!spec) return resultError(error(MODULE_ERROR_CODES.TOOL_NOT_FOUND, `Tool '${qualified}' was not found`, name, rec?.manifest?.version));
    const fn = rec.impl?.[toolName] || rec.impl?.tools?.[toolName]; if (typeof fn !== 'function') return resultError(error(MODULE_ERROR_CODES.MODULE_INVALID, `Tool '${toolName}' has no implementation`, name, rec.manifest.version));
    const command = async (action, commandArgs = {}, options = {}) => {
      const capability = options.capability || action;
      const denied = this.authorize(name, options.origin || context.origin, capability);
      if (denied) throw Object.assign(new Error(denied.message), denied);
      if (typeof context.command !== 'function') throw Object.assign(new Error('context.command is unavailable'), { code: 'command_unavailable' });
      return context.command(action, commandArgs, { ...options, origin: options.origin || context.origin, capability });
    };
    const fnContext = { ...context, module: name, manifest: rec.manifest, command };
    const timeout = Math.min(Number(spec.timeoutMs) || rec.manifest.timeoutMs || this.globalTimeoutMs, this.globalTimeoutMs);
    try { const value = await Promise.race([Promise.resolve(fn(args, fnContext)), new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('module timeout'), { code: MODULE_ERROR_CODES.MODULE_TIMEOUT })), timeout))]); const current = this.records.get(name) || rec; current.failures = 0; return { ok: true, data: { untrustedData: true, module: { name, version: rec.manifest.version }, value } }; }
    catch (e) { const current = this.records.get(name) || rec; current.failures++; if (current.failures >= this.failureThreshold) { current.degraded = true; current.reason = e.message; } return resultError(error(e.code || MODULE_ERROR_CODES.MODULE_INVALID, e.message, name, rec.manifest.version, current.failures < this.failureThreshold, current.degraded ? { reason: current.reason, fallback: 'core' } : undefined)); }
  }
}

export function installModule(source, dir = MODULES_DIR) { const src = path.resolve(source); const manifest = validManifest(JSON.parse(fs.readFileSync(path.join(src, 'manifest.json'), 'utf8'))); if (!validName(manifest.name)) throw new Error(`Invalid module name '${manifest.name}'`); const root = path.resolve(dir); const dst = path.join(root, manifest.name); if (!dst.startsWith(`${root}${path.sep}`)) throw new Error('Invalid module destination'); fs.mkdirSync(root, { recursive: true }); fs.cpSync(src, dst, { recursive: true }); return manifest; }
export function removeModule(name, dir = MODULES_DIR) { if (!validName(name)) throw new Error('Invalid module name'); const root = path.resolve(dir); const dst = path.join(root, name); if (!dst.startsWith(`${root}${path.sep}`)) throw new Error('Invalid module destination'); fs.rmSync(dst, { recursive: true, force: true }); }
