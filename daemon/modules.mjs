import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import vm from 'node:vm';

export const MODULES_DIR = process.env.TABBEAM_MODULES_DIR ? path.resolve(process.env.TABBEAM_MODULES_DIR) : path.join(os.homedir(), '.tabbeam', 'modules');
export const MODULE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const MODULE_ERROR_CODES = Object.freeze({ MODULE_NOT_FOUND: 'module_not_found', MODULE_NOT_ACTIVE: 'module_not_active', MODULE_INVALID: 'module_invalid', MODULE_SANDBOX_VIOLATION: 'module_sandbox_violation', ORIGIN_POLICY_REJECTED: 'origin_policy_rejected', CAPABILITY_DENIED: 'capability_denied', ORIGIN_DENIED: 'origin_denied', CDP_NOT_APPROVED: 'cdp_not_approved', TOOL_NOT_FOUND: 'module_tool_not_found', MODULE_TIMEOUT: 'module_timeout', MODULE_DEGRADED: 'module_degraded' });

const SANDBOX_SYNC_TIMEOUT_MS = 1000;
const SAFE_GLOBALS = ['AbortController', 'Array', 'Boolean', 'Date', 'Error', 'JSON', 'Map', 'Math', 'Number', 'Object', 'Promise', 'RegExp', 'Set', 'String', 'Symbol', 'TypeError', 'WeakMap', 'WeakSet', 'globalThis', 'isFinite', 'isNaN', 'parseFloat', 'parseInt'];
const LOOPBACK_DYNAMIC_ORIGIN_RE = /^https?:\/\/(?:localhost|127\.0\.0\.1):\*$/;
const ACTION_CAPABILITY_ALLOWLIST = Object.freeze({
  evaluate: ['dom', 'evaluate'],
  click: ['dom', 'click'],
  fill: ['dom', 'fill'],
  fill_form: ['dom', 'fill_form', 'forms'],
  hover: ['dom', 'hover'],
  scroll: ['dom', 'scroll'],
  drag: ['dom', 'drag'],
  wait: ['dom', 'wait'],
  find: ['dom', 'find'],
  read_page: ['dom', 'read_page'],
  navigate: ['dom', 'navigate'],
  snapshot: ['snapshot', 'dom'],
  motion_observe: ['motion', 'motion_observe'],
  motion_test: ['motion', 'motion_test'],
  cdp: ['cdp'],
  network: ['network'],
  screenshot: ['screenshot'],
  cookies: ['cookies'],
});

function error(code, message, module = null, version = null, recoverable = false, details = undefined) {
  return { code, message, module, version, recoverable, traceId: crypto.randomUUID(), ...(details ? { details } : {}) };
}
function resultError(err) { return { ok: false, error: err }; }
function validName(name) { return typeof name === 'string' && MODULE_NAME_RE.test(name); }
function validOrigin(origin) {
  try { const u = new URL(origin); return ['http:', 'https:'].includes(u.protocol) && u.origin === origin; } catch { return false; }
}
const HTTPS_PAGES = 'https://*/*';
const bundledApiSpy = new URL('../modules/api-spy/', import.meta.url);
// Installed copies must match both bundled files. A name alone grants no extra access.
function isBundledApiSpy(root, manifest) {
  if (manifest.name !== 'api-spy') return false;
  try {
    const official = JSON.parse(fs.readFileSync(new URL('manifest.json', bundledApiSpy), 'utf8'));
    return JSON.stringify(manifest) === JSON.stringify(official)
      && fs.readFileSync(path.join(root, 'impl.mjs')).equals(fs.readFileSync(new URL('impl.mjs', bundledApiSpy)));
  } catch { return false; }
}
function originAllowed(origin, allowed) {
  if (!origin) return false;
  let actual;
  try { actual = new URL(origin); } catch { return false; }
  if (!['http:', 'https:'].includes(actual.protocol) || !actual.hostname) return false;
  return allowed.some((candidate) => {
    if (candidate === HTTPS_PAGES) return actual.protocol === 'https:';
    const dynamic = LOOPBACK_DYNAMIC_ORIGIN_RE.test(candidate);
    try {
      const expected = new URL(dynamic ? candidate.replace(':*', '') : candidate);
      if (actual.protocol !== expected.protocol || actual.hostname !== expected.hostname) return false;
      if (dynamic) return true;
      return actual.port === expected.port;
    } catch { return false; }
  });
}
function validManifest(m, root) {
  if (!m || typeof m !== 'object' || !validName(m.name)) throw new Error('manifest.name must match /^[a-z0-9][a-z0-9-]{0,63}$/');
  if (!m.version) throw new Error('manifest.version is required');
  if (!Array.isArray(m.allowedOrigins) || !Array.isArray(m.capabilities) || !Array.isArray(m.tools)) throw new Error('manifest.allowedOrigins, capabilities and tools must be arrays');
  const bundled = m.allowedOrigins.includes(HTTPS_PAGES) && isBundledApiSpy(root, m);
  const allowedOrigins = m.allowedOrigins.map(String).map(origin =>
    bundled && (origin === 'http://127.0.0.1/*' || origin === 'http://localhost/*')
      ? origin.replace('/*', ':*') : origin);
  const exactOrigins = bundled ? allowedOrigins.filter(origin => origin !== HTTPS_PAGES) : allowedOrigins;
  if (exactOrigins.some((origin) => origin.includes('*') && !LOOPBACK_DYNAMIC_ORIGIN_RE.test(origin))) {
    throw Object.assign(new Error('Wildcard host origins are not allowed'), { code: MODULE_ERROR_CODES.ORIGIN_POLICY_REJECTED });
  }
  if (exactOrigins.some((origin) => !LOOPBACK_DYNAMIC_ORIGIN_RE.test(origin) && !validOrigin(origin))) throw new Error('manifest.allowedOrigins entries must be exact HTTP or HTTPS origins or approved loopback dynamic ports');
  return { ...m, name: m.name, capabilities: m.capabilities.map(String), allowedOrigins, tools: m.tools.map(t => typeof t === 'string' ? { name: t } : t), timeoutMs: Number(m.timeoutMs) || 30000 };
}

function compileModule(source, name) {
  if (/\bimport\s*\(/.test(source) || /\bimport\b\s*(?!\()/.test(source) || /\brequire\s*\(/.test(source)) {
    throw Object.assign(new Error(`Module '${name}' uses a forbidden import or require form`), { code: MODULE_ERROR_CODES.MODULE_SANDBOX_VIOLATION });
  }
  const exports = [];
  let body = source.replace(/\bexport\s+(async\s+function|function)\s+([A-Za-z_$][\w$]*)/g, (_match, declaration, exportName) => {
    exports.push(`${JSON.stringify(exportName)}: ${exportName}`);
    return `${declaration} ${exportName}`;
  });
  body = body.replace(/\bexport\s+const\s+([A-Za-z_$][\w$]*)\s*=/g, (_match, exportName) => {
    exports.push(`${JSON.stringify(exportName)}: ${exportName}`);
    return `const ${exportName} =`;
  });
  body = body.replace(/\bexport\s+default\s+/g, () => {
    exports.push('"default": __tabbeamDefaultExport');
    return 'const __tabbeamDefaultExport = ';
  });
  const context = vm.createContext({}, { codeGeneration: { strings: false, wasm: false } });
  const bootstrap = new vm.Script(`for (const key of Object.getOwnPropertyNames(globalThis)) if (!${JSON.stringify(SAFE_GLOBALS)}.includes(key)) { try { delete globalThis[key]; } catch {} }`);
  bootstrap.runInContext(context, { timeout: SANDBOX_SYNC_TIMEOUT_MS });
  const script = new vm.Script(`(() => { "use strict"; ${body}\n; return { ${exports.join(', ')} }; })()`, { filename: `${name}/impl.mjs` });
  const impl = script.runInContext(context, { timeout: SANDBOX_SYNC_TIMEOUT_MS });
  const invocation = new vm.Script(`(fn, argsJson, manifestJson, moduleName, commandBridge, logBridge, sleepBridge) => { const unwrap = (json) => { const value = JSON.parse(json); if (value && value.__tabbeamBridgeError) throw Object.assign(new Error(value.__tabbeamBridgeError.message), { code: value.__tabbeamBridgeError.code }); return value; }; const command = (...args) => Promise.resolve(commandBridge(JSON.stringify(args))).then(unwrap); const log = (...args) => Promise.resolve(logBridge(JSON.stringify(args))).then(unwrap); const sleep = (ms) => Promise.resolve(sleepBridge(Number(ms) || 0)); return fn(JSON.parse(argsJson), { module: moduleName, manifest: JSON.parse(manifestJson), command, log, sleep }); }`).runInContext(context, { timeout: SANDBOX_SYNC_TIMEOUT_MS });
  const runner = new vm.Script('__tabbeamInvocation(__tabbeamFn, __tabbeamArgsJson, __tabbeamManifestJson, __tabbeamModuleName, __tabbeamCommandBridge, __tabbeamLogBridge, __tabbeamSleepBridge)');
  return { impl, invocation, runner, context };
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
        const manifest = validManifest(JSON.parse(fs.readFileSync(file, 'utf8')), root);
        const prior = this.records.get(manifest.name);
        // Never reuse a previously compiled sandbox across an origin policy change.
        const old = prior?.root === root && prior.manifest?.allowedOrigins.includes(HTTPS_PAGES) === manifest.allowedOrigins.includes(HTTPS_PAGES) ? prior : null;
        found.set(manifest.name, { root, manifest, active: Boolean(old?.active), impl: old?.impl || null, sandbox: old?.sandbox || null, failures: old?.failures || 0, degraded: Boolean(old?.degraded), reason: old?.reason || null, cdpApproved: Boolean(old?.cdpApproved) });
      } catch (e) { found.set(entry.name, { root, manifest: null, active: false, error: e.message, errorCode: e.code || MODULE_ERROR_CODES.MODULE_INVALID, failures: 0, degraded: false, cdpApproved: false }); }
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
    const rec = this.get(name); if (!rec?.manifest) return resultError(error(rec?.errorCode || MODULE_ERROR_CODES.MODULE_NOT_FOUND, rec?.error || `Module '${name}' was not found`, name));
    if (rec.manifest.capabilities.includes('cdp') && !approveCdp) return resultError(error(MODULE_ERROR_CODES.CDP_NOT_APPROVED, `Module '${name}' requests chrome.debugger approval`, name, rec.manifest.version, true));
    if (rec.manifest.capabilities.includes('cdp')) rec.cdpApproved = true;
    if (!rec.impl) { try { const source = fs.readFileSync(rec.manifest.allowedOrigins.includes(HTTPS_PAGES) ? new URL('impl.mjs', bundledApiSpy) : path.join(rec.root, 'impl.mjs'), 'utf8'); rec.sandbox = compileModule(source, name); rec.impl = rec.sandbox.impl; } catch (e) { return resultError(error(e.code || MODULE_ERROR_CODES.MODULE_INVALID, `Cannot load module '${name}': ${e.message}`, name, rec.manifest.version)); } }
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
    const fn = rec.impl?.[toolName] || rec.impl?.tools?.[toolName] || rec.impl?.default; if (typeof fn !== 'function') return resultError(error(MODULE_ERROR_CODES.MODULE_INVALID, `Tool '${toolName}' has no implementation`, name, rec.manifest.version));
    const command = async (action, commandArgs = {}, options = {}) => {
      const allowedCapabilities = Object.hasOwn(ACTION_CAPABILITY_ALLOWLIST, action)
        ? ACTION_CAPABILITY_ALLOWLIST[action]
        : [action];
      const capability = options.capability || allowedCapabilities.find((candidate) => rec.manifest.capabilities.includes(candidate));
      const denied = this.authorize(name, options.origin || context.origin);
      if (denied) throw Object.assign(new Error(denied.message), denied);
      if (!allowedCapabilities.includes(capability) || !rec.manifest.capabilities.includes(capability)) {
        throw Object.assign(new Error(`Action '${action}' is not authorized by a declared capability`), {
          code: MODULE_ERROR_CODES.CAPABILITY_DENIED,
          module: name,
          version: rec.manifest.version,
          recoverable: true,
        });
      }
      if (action === 'cdp' && !rec.cdpApproved) {
        throw Object.assign(new Error('chrome.debugger approval is required for this module'), {
          code: MODULE_ERROR_CODES.CDP_NOT_APPROVED,
          module: name,
          version: rec.manifest.version,
          recoverable: true,
        });
      }
      if (typeof context.command !== 'function') throw Object.assign(new Error('context.command is unavailable'), { code: 'command_unavailable' });
      return context.command(action, commandArgs, { ...options, origin: options.origin || context.origin, capability });
    };
    const timeout = Math.min(Number(spec.timeoutMs) || rec.manifest.timeoutMs || this.globalTimeoutMs, rec.manifest.timeoutMs, this.globalTimeoutMs);
    let invocationActive = true;
    const commandBridge = async (serialized) => {
      try {
        if (!invocationActive) throw Object.assign(new Error('module invocation timed out or completed'), { code: MODULE_ERROR_CODES.MODULE_TIMEOUT });
        const [action, commandArgs = {}, options = {}] = JSON.parse(serialized);
        return JSON.stringify(await command(action, commandArgs, options));
      } catch (e) {
        return JSON.stringify({ __tabbeamBridgeError: { message: e.message || String(e), code: e.code || 'command_error' } });
      }
    };
    const logBridge = async (serialized) => {
      try {
        if (!invocationActive) throw Object.assign(new Error('module invocation timed out or completed'), { code: MODULE_ERROR_CODES.MODULE_TIMEOUT });
        return typeof context.log === 'function' ? JSON.stringify(await context.log(...JSON.parse(serialized))) : 'null';
      }
      catch (e) { return JSON.stringify({ __tabbeamBridgeError: { message: e.message || String(e), code: e.code || 'log_error' } }); }
    };
    const sleepBridge = async (ms) => {
      if (!invocationActive) throw Object.assign(new Error('module invocation timed out or completed'), { code: MODULE_ERROR_CODES.MODULE_TIMEOUT });
      const delay = Math.min(120000, Math.max(0, Number(ms) || 0));
      await new Promise(resolve => setTimeout(resolve, delay));
      return null;
    };
    Object.setPrototypeOf(commandBridge, null);
    Object.setPrototypeOf(logBridge, null);
    Object.setPrototypeOf(sleepBridge, null);
    try {
      Object.assign(rec.sandbox.context, { __tabbeamInvocation: rec.sandbox.invocation, __tabbeamFn: fn, __tabbeamArgsJson: JSON.stringify(args), __tabbeamManifestJson: JSON.stringify(rec.manifest), __tabbeamModuleName: name, __tabbeamCommandBridge: commandBridge, __tabbeamLogBridge: logBridge, __tabbeamSleepBridge: sleepBridge });
      let timer;
      try {
        const pending = rec.sandbox.runner.runInContext(rec.sandbox.context, { timeout: SANDBOX_SYNC_TIMEOUT_MS });
        const value = await Promise.race([Promise.resolve(pending), new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('module timeout'), { code: MODULE_ERROR_CODES.MODULE_TIMEOUT })), timeout); })]);
        const current = this.records.get(name) || rec; current.failures = 0;
        return { ok: true, data: { untrustedData: true, module: { name, version: rec.manifest.version }, value: JSON.parse(JSON.stringify(value)) } };
      } finally {
        invocationActive = false;
        if (timer) clearTimeout(timer);
        for (const key of ['__tabbeamInvocation', '__tabbeamFn', '__tabbeamArgsJson', '__tabbeamManifestJson', '__tabbeamModuleName', '__tabbeamCommandBridge', '__tabbeamLogBridge', '__tabbeamSleepBridge']) delete rec.sandbox.context[key];
      }
    }
    catch (e) { const current = this.records.get(name) || rec; current.failures++; if (current.failures >= this.failureThreshold) { current.degraded = true; current.reason = e.message; } return resultError(error(e.code || MODULE_ERROR_CODES.MODULE_INVALID, e.message, name, rec.manifest.version, current.failures < this.failureThreshold, current.degraded ? { reason: current.reason, fallback: 'core' } : undefined)); }
  }
}

export function installModule(source, dir = MODULES_DIR) { const src = path.resolve(source); const manifest = validManifest(JSON.parse(fs.readFileSync(path.join(src, 'manifest.json'), 'utf8')), src); if (!validName(manifest.name)) throw new Error(`Invalid module name '${manifest.name}'`); const root = path.resolve(dir); const dst = path.join(root, manifest.name); if (!dst.startsWith(`${root}${path.sep}`)) throw new Error('Invalid module destination'); fs.mkdirSync(root, { recursive: true }); fs.cpSync(src, dst, { recursive: true }); return manifest; }
export function removeModule(name, dir = MODULES_DIR) { if (!validName(name)) throw new Error('Invalid module name'); const root = path.resolve(dir); const dst = path.join(root, name); if (!dst.startsWith(`${root}${path.sep}`)) throw new Error('Invalid module destination'); fs.rmSync(dst, { recursive: true, force: true }); }
