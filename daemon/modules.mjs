import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import crypto from 'node:crypto';

export const MODULES_DIR = process.env.TABBEAM_MODULES_DIR ? path.resolve(process.env.TABBEAM_MODULES_DIR) : path.join(os.homedir(), '.tabbeam', 'modules');
export const MODULE_ERROR_CODES = Object.freeze({ MODULE_NOT_FOUND: 'module_not_found', MODULE_NOT_ACTIVE: 'module_not_active', MODULE_INVALID: 'module_invalid', CAPABILITY_DENIED: 'capability_denied', ORIGIN_DENIED: 'origin_denied', CDP_NOT_APPROVED: 'cdp_not_approved', TOOL_NOT_FOUND: 'module_tool_not_found', MODULE_TIMEOUT: 'module_timeout', MODULE_DEGRADED: 'module_degraded' });

function error(code, message, module = null, version = null, recoverable = false) {
  return { code, message, module, version, recoverable, traceId: crypto.randomUUID() };
}
function resultError(err) { return { ok: false, error: err }; }
function validManifest(m) {
  if (!m || typeof m !== 'object' || typeof m.name !== 'string' || !m.name.trim()) throw new Error('manifest.name is required');
  if (!m.version) throw new Error('manifest.version is required');
  if (!Array.isArray(m.allowedOrigins) || !Array.isArray(m.capabilities) || !Array.isArray(m.tools)) throw new Error('manifest.allowedOrigins, capabilities and tools must be arrays');
  return { ...m, name: m.name.trim(), capabilities: m.capabilities.map(String), allowedOrigins: m.allowedOrigins.map(String), tools: m.tools.map(t => typeof t === 'string' ? { name: t } : t), timeoutMs: Number(m.timeoutMs) || 30000 };
}

export class ModuleManager {
  constructor({ dir = MODULES_DIR, globalTimeoutMs = 120000, failureThreshold = 3, approveCdp = false } = {}) {
    this.dir = path.resolve(dir); this.globalTimeoutMs = globalTimeoutMs; this.failureThreshold = failureThreshold; this.approveCdp = approveCdp;
    this.records = new Map();
  }
  scan() {
    const found = new Map();
    if (!fs.existsSync(this.dir)) return this.records = found;
    for (const entry of fs.readdirSync(this.dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const root = path.join(this.dir, entry.name), file = path.join(root, 'manifest.json');
      try {
        const manifest = validManifest(JSON.parse(fs.readFileSync(file, 'utf8')));
        found.set(manifest.name, { root, manifest, active: Boolean(this.records.get(manifest.name)?.active), impl: this.records.get(manifest.name)?.impl || null, failures: this.records.get(manifest.name)?.failures || 0, degraded: Boolean(this.records.get(manifest.name)?.degraded), reason: this.records.get(manifest.name)?.reason || null });
      } catch (e) { found.set(entry.name, { root, manifest: null, active: false, error: e.message }); }
    }
    this.records = found; return found;
  }
  list(query = '') { this.scan(); const q = String(query).toLowerCase(); return [...this.records.values()].filter(r => !q || r.manifest?.name.toLowerCase().includes(q) || r.manifest?.description?.toLowerCase().includes(q)).map(r => ({ name: r.manifest?.name || path.basename(r.root), version: r.manifest?.version || null, description: r.manifest?.description || '', active: r.active, degraded: r.degraded, error: r.error || null })); }
  get(name) { this.scan(); return this.records.get(name); }
  async activate(name, { approveCdp = this.approveCdp } = {}) {
    const rec = this.get(name); if (!rec?.manifest) return resultError(error(MODULE_ERROR_CODES.MODULE_NOT_FOUND, `Module '${name}' was not found`, name));
    if (rec.manifest.capabilities.includes('cdp') && !approveCdp) return resultError(error(MODULE_ERROR_CODES.CDP_NOT_APPROVED, `Module '${name}' requests chrome.debugger approval`, name, rec.manifest.version, true));
    if (!rec.impl) { try { rec.impl = await import(pathToFileURL(path.join(rec.root, 'impl.mjs')).href); } catch (e) { return resultError(error(MODULE_ERROR_CODES.MODULE_INVALID, `Cannot load module '${name}': ${e.message}`, name, rec.manifest.version)); } }
    rec.active = true; rec.degraded = false; rec.failures = 0; return { ok: true, module: { name, version: rec.manifest.version }, tools: rec.manifest.tools.map(t => `${name}.${t.name}`) };
  }
  deactivate(name) { const rec = this.get(name); if (!rec) return resultError(error(MODULE_ERROR_CODES.MODULE_NOT_FOUND, `Module '${name}' was not found`, name)); rec.active = false; return { ok: true, module: name }; }
  toolDefinitions() { this.scan(); const out = []; for (const rec of this.records.values()) if (rec.active && rec.manifest && !rec.degraded) for (const t of rec.manifest.tools) out.push({ name: `${rec.manifest.name}.${t.name}`, description: t.description || `Scenario module tool ${t.name}`, inputSchema: t.inputSchema || { type: 'object', properties: {}, additionalProperties: true }, module: rec.manifest.name, version: rec.manifest.version, tool: t.name }); return out; }
  authorize(name, origin, capability) { const rec = this.get(name); if (!rec?.manifest) return error(MODULE_ERROR_CODES.MODULE_NOT_FOUND, `Module '${name}' was not found`, name); if (!rec.active) return error(MODULE_ERROR_CODES.MODULE_NOT_ACTIVE, `Module '${name}' is not active`, name, rec.manifest.version, true); if (origin && !rec.manifest.allowedOrigins.some(o => o === '*' || origin === o || origin.startsWith(o))) return error(MODULE_ERROR_CODES.ORIGIN_DENIED, `Origin '${origin}' is not allowed by module`, name, rec.manifest.version, true); if (capability && !rec.manifest.capabilities.includes(capability)) return error(MODULE_ERROR_CODES.CAPABILITY_DENIED, `Capability '${capability}' is not declared by module`, name, rec.manifest.version, true); if (capability === 'cdp' && !this.approveCdp) return error(MODULE_ERROR_CODES.CDP_NOT_APPROVED, 'chrome.debugger approval is required', name, rec.manifest.version, true); return null; }
  async call(qualified, args = {}, context = {}) {
    const [name, ...parts] = String(qualified).split('.'), toolName = parts.join('.'), rec = this.get(name); const auth = this.authorize(name, context.origin, context.capability); if (auth) return resultError(auth); const spec = rec?.manifest?.tools.find(t => t.name === toolName); if (!spec) return resultError(error(MODULE_ERROR_CODES.TOOL_NOT_FOUND, `Tool '${qualified}' was not found`, name, rec?.manifest?.version));
    const fn = rec.impl?.[toolName] || rec.impl?.tools?.[toolName]; if (typeof fn !== 'function') return resultError(error(MODULE_ERROR_CODES.MODULE_INVALID, `Tool '${toolName}' has no implementation`, name, rec.manifest.version));
    const timeout = Math.min(Number(spec.timeoutMs) || rec.manifest.timeoutMs || this.globalTimeoutMs, this.globalTimeoutMs);
    try { const value = await Promise.race([Promise.resolve(fn(args, context)), new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('module timeout'), { code: MODULE_ERROR_CODES.MODULE_TIMEOUT })), timeout))]); rec.failures = 0; return { ok: true, data: { module: { name, version: rec.manifest.version }, value } }; }
    catch (e) { rec.failures++; if (rec.failures >= this.failureThreshold) { rec.degraded = true; rec.reason = e.message; } return resultError(error(e.code || MODULE_ERROR_CODES.MODULE_DEGRADED, e.message, name, rec.manifest.version, rec.failures < this.failureThreshold)); }
  }
}

export function installModule(source, dir = MODULES_DIR) { const src = path.resolve(source), manifest = validManifest(JSON.parse(fs.readFileSync(path.join(src, 'manifest.json'), 'utf8'))); const dst = path.join(path.resolve(dir), manifest.name); fs.mkdirSync(path.resolve(dir), { recursive: true }); fs.cpSync(src, dst, { recursive: true }); return manifest; }
export function removeModule(name, dir = MODULES_DIR) { fs.rmSync(path.join(path.resolve(dir), name), { recursive: true, force: true }); }
