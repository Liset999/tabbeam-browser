#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  makeWsUrl,
  readApiToken,
  resolveConfig,
  resolveActionPolicy,
  resolveDataDir,
  resolveOutputDir,
} from './config.mjs';
import { ModuleManager } from './modules.mjs';
import { evaluateActionPolicy, parsePolicyConfig } from './policy.mjs';
import { runScript } from './script-runner.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const LOCAL_PAIRING_FILE = path.resolve(__dirname, '..', 'extension', 'pairing.local.json');

const STARTED_AT = Date.now();
const BODY_TIMEOUT_MS = 30000;

// A closed stdout/stderr pipe (parent terminal or supervisor went away) must not
// crash the daemon; EPIPE is expected during shutdown and harmless.
function installStdioGuards() {
  const swallow = () => {};
  process.stdout.on('error', swallow);
  process.stderr.on('error', swallow);
}
installStdioGuards();

function sanitizeFilename(name, fallback = 'capture') {
  const cleaned = String(name || fallback)
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return cleaned || fallback;
}

export function writeBinaryArtifact(base64Data, defaultExt, explicitPath, suggestedTitle, env = process.env) {
  const buf = Buffer.from(base64Data, 'base64');
  let targetPath = explicitPath ? path.resolve(String(explicitPath)) : '';
  if (!targetPath) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeTitle = sanitizeFilename(suggestedTitle, 'page');
    // Random suffix keeps concurrent captures with the same title/timestamp from
    // overwriting each other when several commands finish within the same ms.
    const unique = crypto.randomBytes(4).toString('hex');
    targetPath = path.join(resolveOutputDir(env), `${safeTitle}-${stamp}-${unique}.${defaultExt}`);
  }
  fs.mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(targetPath, buf, { mode: 0o600 });
  return { path: targetPath, sizeBytes: buf.length };
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function hasApiAccess(req, apiToken) {
  if (!apiToken) return true;
  const header = req.headers.authorization || req.headers['x-tabbeam-browser-token'] || req.headers['x-lanbo-bridge-token'] || '';
  const presented = String(header).startsWith('Bearer ')
    ? String(header).slice('Bearer '.length).trim()
    : String(header).trim();
  const a = Buffer.from(presented, 'utf8');
  const b = Buffer.from(apiToken, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function isCrossOriginBrowserRequest(req) {
  const origin = req.headers.origin;
  if (!origin) return false;
  return !String(origin).startsWith('chrome-extension://');
}

function sendUnauthorized(res) {
  return sendJson(res, 401, {
    ok: false,
    error: { code: 'unauthorized', message: 'Missing or invalid TABBEAM_BROWSER_API_TOKEN' },
  });
}

export function readJsonBody(req, maxBytes = 16 * 1024 * 1024, timeoutMs = BODY_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    let timer = null;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('aborted', onAborted);
      req.removeListener('close', onClose);
      // Keep onError attached: a late socket error after settling would otherwise
      // be emitted with no listener and crash the process.
    };

    const fail = (error, destroySocket = false) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (destroySocket) {
        try { req.destroy(); } catch {}
      }
      reject(error);
    };

    const succeed = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    function onData(chunk) {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        const error = new Error(`Request body exceeds ${maxBytes} bytes`);
        error.code = 'body_too_large';
        fail(error, true);
        return;
      }
      chunks.push(chunk);
    }

    function onEnd() {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        succeed(text ? JSON.parse(text) : {});
      } catch (err) {
        // Keep the socket alive so the route can still send a 400 response.
        fail(new Error(`Invalid JSON: ${err.message}`));
      }
    }

    function onError(err) {
      fail(err instanceof Error ? err : new Error(String(err)));
    }

    function onAborted() {
      const error = new Error('Request aborted before body was fully received');
      error.code = 'request_aborted';
      fail(error);
    }

    function onClose() {
      if (settled || req.complete) return;
      const error = new Error('Connection closed before request body was fully received');
      error.code = 'request_closed';
      fail(error);
    }

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        const error = new Error(`Request body timed out after ${timeoutMs}ms`);
        error.code = 'body_timeout';
        fail(error, true);
      }, timeoutMs);
    }

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
    req.on('close', onClose);
  });
}

function dispatchToExtension(activeExtensionWs, pendingRequests, action, args, session, timeoutMs = 45000) {
  if (!activeExtensionWs || activeExtensionWs.readyState !== 1) {
    return Promise.resolve({
      ok: false,
      error: {
        code: 'extension_not_connected',
        message: 'Tabbeam Browser Chrome extension is not connected. Open the target Chrome profile and ensure the extension is enabled.',
      },
    });
  }

  const requestId = crypto.randomUUID();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingRequests.delete(requestId);
      resolve({
        ok: false,
        error: {
          code: 'timeout',
          message: `Extension command '${action}' timed out after ${timeoutMs}ms`,
        },
      });
    }, timeoutMs);

    pendingRequests.set(requestId, { socket: activeExtensionWs, resolve, timer, action, args });
    try {
      activeExtensionWs.send(
        JSON.stringify({
          type: 'command',
          requestId,
          action,
          args: args || {},
          session: session || 'default',
        }),
      );
    } catch (err) {
      clearTimeout(timer);
      pendingRequests.delete(requestId);
      resolve({
        ok: false,
        error: {
          code: 'ws_send_failed',
          message: err.message,
        },
      });
    }
  });
}

// Extension/page helpers intentionally return structured failures. Normalize
// the human-readable part at the daemon boundary so clients never receive
// the unhelpful JavaScript coercion "[object Object]", while retaining the
// machine-readable blocked/coveredBy/notFound fields.
export function normalizeCommandReply(reply) {
  if (!reply || reply.ok !== false || !reply.error || typeof reply.error !== 'object') return reply;
  const error = reply.error;
  const message = typeof error.message === 'string' && error.message.trim()
    ? error.message
    : (typeof error.error === 'string' && error.error.trim()
      ? error.error
      : (error.error && typeof error.error.message === 'string' ? error.error.message : JSON.stringify(error)));
  return { ...reply, error: { ...error, message: message || 'Browser command failed' } };
}

export function postProcessResult(action, args, reply) {
  if (!reply || !reply.ok || !reply.data) return reply;
  const data = reply.data;

  if (action === 'motion_test' && Array.isArray(data.screenshots)) {
    const images = [];
    // Older extension builds (or partial replies) may omit capture_errors; never
    // let a failed screenshot write turn into a TypeError and lose the result.
    const captureErrors = Array.isArray(data.capture_errors) ? data.capture_errors : [];
    for (const shot of data.screenshots) {
      const phase = typeof shot?.phase === 'string' ? shot.phase : `frame_${images.length}`;
      try {
        if (typeof shot?.base64 !== 'string' || !shot.base64) {
          throw new Error('Screenshot frame is missing base64 data');
        }
        images.push({ phase, ...writeBinaryArtifact(shot.base64, 'png', null, 'motion-' + phase + '-' + crypto.randomUUID()) });
      } catch (error) {
        captureErrors.push({ phase, message: error?.message || String(error) });
      }
    }
    return { ...reply, data: { ...data, screenshots: images, capture_errors: captureErrors } };
  }

  if (action === 'screenshot' && data.base64) {
    const format = data.format === 'jpeg' ? 'jpeg' : 'png';
    const ext = format === 'jpeg' ? 'jpg' : 'png';
    const { path: savedPath, sizeBytes } = writeBinaryArtifact(
      data.base64,
      ext,
      args?.path,
      data.pageTitle || 'screenshot',
    );
    return {
      ok: true,
      data: {
        format,
        path: savedPath,
        sizeBytes,
        mimeType: `image/${format}`,
        ...(data.full_page ? { full_page: true } : {}),
      },
    };
  }

  if (action === 'save_as_pdf' && data.base64) {
    const { path: savedPath, sizeBytes } = writeBinaryArtifact(
      data.base64,
      'pdf',
      args?.path,
      data.pageTitle || 'page',
    );
    return {
      ok: true,
      data: {
        path: savedPath,
        sizeBytes,
        mimeType: 'application/pdf',
        pageTitle: data.pageTitle || '',
      },
    };
  }

  if (action === 'wait_for_download' && args?.read_text && data.state === 'complete' && data.filename) {
    try {
      const stat = fs.statSync(data.filename);
      if (stat.isFile() && stat.size <= 256 * 1024) {
        const raw = fs.readFileSync(data.filename, 'utf8');
        const maxChars = Math.min(8192, Math.max(200, Number(args.max_chars) || 4096));
        return {
          ...reply,
          data: {
            ...data,
            text: raw.slice(0, maxChars),
            truncated: raw.length > maxChars,
          },
        };
      }
    } catch (err) {
      return { ...reply, data: { ...data, read_error: err?.message || String(err) } };
    }
  }

  return reply;
}

// The repo-local pairing file is what an unpacked dev extension reads. A daemon started
// with a substitute HOME (tests, sandboxes) or with TABBEAM_BROWSER_SKIP_LOCAL_PAIRING=1
// must not overwrite it, or the developer's live extension gets a wrong port/token.
export function pairingTargets(env = process.env) {
  const stablePairingFile = path.join(resolveDataDir(env), 'extension', 'pairing.local.json');
  const targets = [stablePairingFile];
  let realHome = null;
  try { realHome = os.userInfo().homedir; } catch { /* no passwd entry */ }
  const homeOverridden = realHome && path.resolve(os.homedir()) !== path.resolve(realHome);
  if (
    env.TABBEAM_BROWSER_SKIP_LOCAL_PAIRING !== '1' &&
    !homeOverridden &&
    path.resolve(stablePairingFile) !== path.resolve(LOCAL_PAIRING_FILE)
  ) {
    targets.unshift(LOCAL_PAIRING_FILE);
  }
  return targets;
}

export function loadPairingTokens({ wsUrl = makeWsUrl(DEFAULT_HOST, DEFAULT_PORT), env = process.env } = {}) {
  const dataDir = resolveDataDir(env);
  const customDataDir = Boolean(
    (env.TABBEAM_BROWSER_DATA_DIR && String(env.TABBEAM_BROWSER_DATA_DIR).trim()) ||
    (env.LANBO_BRIDGE_DATA_DIR && String(env.LANBO_BRIDGE_DATA_DIR).trim()),
  );
  const files = [path.join(dataDir, 'pairing-token')];
  if (!customDataDir) {
    files.push(path.join(os.homedir(), '.config', 'lanbo-browser-bridge', 'pairing-token'));
  }
  const [primaryFile] = files;
  fs.mkdirSync(path.dirname(primaryFile), { recursive: true, mode: 0o700 });
  if (!files.some((file) => fs.existsSync(file))) {
    const tmp = path.join(path.dirname(primaryFile), crypto.randomUUID());
    fs.writeFileSync(tmp, crypto.randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
    try { fs.linkSync(tmp, primaryFile); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    finally { fs.unlinkSync(tmp); }
  }
  const tokens = files.filter((file) => fs.existsSync(file)).map((file) => fs.readFileSync(file, 'utf8').trim());
  if (!tokens.length || tokens.some((token) => !/^[a-f0-9]{64}$/.test(token))) throw new Error('Invalid pairing file');
  for (const targetFile of pairingTargets(env)) {
    try {
      fs.mkdirSync(path.dirname(targetFile), { recursive: true, mode: 0o700 });
      fs.writeFileSync(targetFile, JSON.stringify({ token: tokens[0], wsUrl }) + '\n', { mode: 0o600 });
    } catch {
      // Ignore when extension directory is read-only or unavailable
    }
  }
  return tokens;
}

async function executeBatch(dispatch, pendingRequests, args, session, defaultTimeoutMs, isAborted = () => false, authorizeStep = async () => null) {
  const steps = args?.steps;
  if (!Array.isArray(steps) || steps.length === 0) {
    return { ok: false, error: { code: 'bad_request', message: 'batch requires a non-empty steps array' } };
  }
  if (steps.length > 30) {
    return { ok: false, error: { code: 'bad_request', message: 'batch supports at most 30 steps' } };
  }

  const stopOnError = args.stop_on_error !== false;
  const returnMode = args.return_all === true || args.return_mode === 'all' ? 'all' : 'last';
  let currentTabId = Number.isInteger(args.tabId) ? args.tabId : null;
  const stepSummaries = [];
  const failedSteps = [];
  const captured = [];
  let lastData = null;
  let lastError = null;
  const batchStart = Date.now();
  const requestedBudget = Number(args.max_total_ms);
  const totalBudgetMs = Number.isFinite(requestedBudget) ? Math.min(120000, Math.max(1000, requestedBudget)) : 42000;
  const batchDeadline = batchStart + totalBudgetMs;

  const recordFailure = (index, action, error, ms = 0) => {
    const entry = { index, action, ok: false, ms, error };
    stepSummaries.push(entry);
    const failure = { index, action, error };
    failedSteps.push(failure);
    lastError = failure;
  };

  for (let i = 0; i < steps.length; i += 1) {
    if (isAborted()) {
      recordFailure(i, steps[i]?.action || 'unknown', { code: 'client_aborted', message: 'Caller disconnected mid-batch' });
      break;
    }
    const remainingMs = batchDeadline - Date.now();
    if (remainingMs <= 0) break;
    const step = steps[i];
    const stepAction = step?.action;
    if (!stepAction || typeof stepAction !== 'string' || stepAction === 'batch') {
      recordFailure(i, stepAction || 'unknown', { code: 'bad_request', message: `Invalid step[${i}].action: ${String(stepAction)}` });
      if (stopOnError) break;
      continue;
    }
    const stepArgs = step.args && typeof step.args === 'object' ? { ...step.args } : {};
    if (args.auto_attach === true && stepArgs.auto_attach === undefined) stepArgs.auto_attach = true;
    if (currentTabId !== null && stepArgs.tabId === undefined && stepAction !== 'navigate' && stepAction !== 'list_browser_tabs') {
      stepArgs.tabId = currentTabId;
    }

    const denied = await authorizeStep(stepAction, stepArgs);
    if (denied) {
      recordFailure(i, stepAction, denied.error);
      return { ok: false, status: 403, error: denied.error, data: { completed: stepSummaries.filter((item) => item.ok).length, total: steps.length, tabId: currentTabId, failedStep: stepSummaries.at(-1) } };
    }

    const wantedTimeout = Number(stepArgs.timeout_ms) > 0
      ? Math.min(Number(stepArgs.timeout_ms) + 10000, 90000)
      : defaultTimeoutMs;
    const stepTimeout = Math.max(1000, Math.min(wantedTimeout, remainingMs));
    const t0 = Date.now();
    const rawReply = await dispatch(stepAction, stepArgs, session, stepTimeout);
    const finalReply = postProcessResult(stepAction, stepArgs, rawReply);
    const ms = Date.now() - t0;

    if (finalReply.ok && Number.isInteger(finalReply.data?.tabId)) {
      currentTabId = finalReply.data.tabId;
    }

    const entry = { index: i, action: stepAction, ok: Boolean(finalReply.ok), ms };
    if (returnMode === 'all') {
      if (finalReply.ok) entry.data = finalReply.data;
      else entry.error = finalReply.error;
    } else if (finalReply.ok && step.capture) {
      captured.push({ index: i, action: stepAction, data: finalReply.data });
    }
    stepSummaries.push(entry);

    if (finalReply.ok) {
      lastData = finalReply.data;
    } else {
      const failure = { index: i, action: stepAction, error: finalReply.error };
      lastError = failure;
      failedSteps.push(failure);
      if (stopOnError) break;
    }
  }

  const compact = args.compact === true;
  const completed = stepSummaries.filter((s) => s.ok).length;
  const budgetTimedOut = Date.now() - batchStart >= totalBudgetMs && completed < steps.length;
  const data = {
    completed,
    total: steps.length,
    ...(budgetTimedOut ? { partial: true, timed_out_budget: true } : {}),
    total_ms: Date.now() - batchStart,
    tabId: currentTabId,
    ...(compact ? {} : { steps: stepSummaries }),
  };
  if (failedSteps.length) data.failedSteps = failedSteps;
  if (returnMode === 'last' || budgetTimedOut) {
    data.last = lastData;
    if (captured.length) data.captured = captured;
  }
  if (budgetTimedOut && !data.captured && captured.length) data.captured = captured;
  if (args.include_snapshot && currentTabId !== null && !lastError) {
    const snapshotArgs = typeof args.include_snapshot === 'object'
      ? { ...args.include_snapshot, tabId: currentTabId }
      : { tabId: currentTabId, delta: true, format: 'compact' };
    const snapshotReply = await dispatch('snapshot', snapshotArgs, session, Math.max(1000, Math.min(30000, batchDeadline - Date.now())));
    if (snapshotReply?.ok) data.snapshot = snapshotReply.data;
    else data.snapshot_error = snapshotReply?.error || { code: 'snapshot_failed', message: 'Batch snapshot failed' };
  }
  if (lastError) {
    return { ok: false, error: lastError.error, data: { ...data, failedStep: lastError } };
  }
  return { ok: true, data };
}

export function createBridgeServer(options = {}) {
  const {
    pairingToken,
    pairingTokens: configuredPairingTokens,
    apiToken = readApiToken(),
    port = DEFAULT_PORT,
    wsUrl = makeWsUrl(DEFAULT_HOST, port),
    actionPolicy: configuredActionPolicy,
    reloadGraceMs: configuredReloadGraceMs = 3000,
  } = options;
  const reloadGraceMs = Number.isFinite(Number(configuredReloadGraceMs))
    ? Math.max(0, Number(configuredReloadGraceMs))
    : 3000;
  const actionPolicy = parsePolicyConfig(configuredActionPolicy ?? resolveActionPolicy());
  const actionPolicyEnabled = actionPolicy.default !== 'allow' || Object.values(actionPolicy.origins).some((mode) => mode !== 'allow');
  const pairingTokens = configuredPairingTokens || (pairingToken ? [pairingToken] : loadPairingTokens({ wsUrl }));
  const moduleManager = options.moduleManager || new ModuleManager();
  /** @type {import('ws').WebSocket | null} */
  let activeExtensionWs = null;
  let extensionMeta = { version: null, profileHint: null, connectedAt: null };
  const pendingRequests = new Map();
  const helloListeners = new Set();
  const reconnectWaiters = new Set();
  let reloadInFlight = null;
  let reloadGraceUntil = 0;

  function wakeReconnectWaiters() {
    if (!activeExtensionWs || activeExtensionWs.readyState !== 1) return;
    for (const waiter of reconnectWaiters) {
      clearTimeout(waiter.timer);
      reconnectWaiters.delete(waiter);
      waiter.resolve(activeExtensionWs);
    }
  }

  function awaitReloadReconnect() {
    if (activeExtensionWs && activeExtensionWs.readyState === 1) return Promise.resolve(activeExtensionWs);
    const now = Date.now();
    if (!reloadInFlight && now >= reloadGraceUntil) return Promise.resolve(null);
    const deadline = reloadGraceUntil || now + reloadGraceMs;
    const remainingMs = deadline - now;
    if (remainingMs <= 0) return Promise.resolve(null);
    return new Promise((resolve) => {
      const waiter = {
        resolve,
        timer: setTimeout(() => {
          reconnectWaiters.delete(waiter);
          resolve(activeExtensionWs && activeExtensionWs.readyState === 1 ? activeExtensionWs : null);
        }, remainingMs),
      };
      reconnectWaiters.add(waiter);
    });
  }

  async function dispatchWithReloadReconnect(action, args, session, timeoutMs = 45000) {
    const ws = activeExtensionWs && activeExtensionWs.readyState === 1
      ? activeExtensionWs
      : await awaitReloadReconnect();
    return dispatchToExtension(ws, pendingRequests, action, args, session, timeoutMs);
  }

  async function resolveVerifiedModuleOrigin(moduleName, args, session) {
    const rec = moduleManager.get(moduleName);
    if (rec?.manifest?.allowedOrigins?.includes('*')) return null;
    try {
      const listed = await dispatchWithReloadReconnect('list_tabs', {}, session, 8000);
      if (!listed?.ok) return null;
      const tabs = listed?.data?.tabs || listed?.tabs || [];
      const target = args?.tabId != null
        ? tabs.find((tab) => Number(tab.tabId) === Number(args.tabId))
        : (tabs.find((tab) => tab.active) || tabs[0]);
      if (!target?.url) return null;
      const parsed = new URL(target.url);
      return ['http:', 'https:'].includes(parsed.protocol) ? parsed.origin : null;
    } catch {
      return null;
    }
  }

  async function authorizeAction(action, args, session, { needsVerifiedOrigin = true } = {}) {
    if (!actionPolicyEnabled) return null;
    let origin = '';
    if (needsVerifiedOrigin && !['module_list', 'module_search', '__modules_list__', '__modules_search__'].includes(action)) {
      if (action === 'navigate' && args?.url) {
        try {
          const target = new URL(args.url);
          if (['http:', 'https:'].includes(target.protocol)) origin = target.origin;
        } catch {}
      }
      if (!origin) {
        const listed = await dispatchWithReloadReconnect('list_tabs', {}, session, 8000);
        const tabs = listed?.data?.tabs || listed?.tabs || [];
        const tab = args?.tabId != null
          ? tabs.find((item) => Number(item.tabId) === Number(args.tabId))
          : tabs.find((item) => item.active) || tabs[0];
        try {
          const url = new URL(tab?.url || '');
          if (['http:', 'https:'].includes(url.protocol)) origin = url.origin;
        } catch {}
      }
      if (!origin) {
        return { status: 403, error: { code: 'policy_origin_unverified', message: 'Cannot verify the target tab origin through the Chrome extension.', recoverable: true } };
      }
    }
    const decision = evaluateActionPolicy({ policy: actionPolicy, origin, action, args });
    if (decision.allowed) return null;
    return {
      status: 403,
      error: { code: decision.code, message: decision.reason, recoverable: true, reason: decision.reason },
    };
  }

  async function doReloadExtension(timeoutMs = 10000) {
    const prevWs = activeExtensionWs;
    if (!prevWs || prevWs.readyState !== 1) {
      return {
        status: 503,
        body: { ok: false, error: { code: 'extension_disconnected', message: 'Extension is not connected' } },
      };
    }
    const previousVersion = extensionMeta.version;
    const t0 = Date.now();
    reloadGraceUntil = Date.now() + reloadGraceMs;
    let resolveHello;
    let oldClosed = prevWs.readyState !== 1;
    const onOldClose = () => { oldClosed = true; };
    prevWs.once?.('close', onOldClose);
    const reconnected = new Promise((resolve) => { resolveHello = resolve; });
    const listener = (wsNew, meta) => {
      // A hello from a second extension instance must not satisfy this reload
      // until the socket that received the reload command has actually closed.
      if (oldClosed && wsNew !== prevWs) {
        helloListeners.delete(listener);
        resolveHello({ ok: true, meta });
      }
    };
    helloListeners.add(listener);
    const timer = setTimeout(() => {
      helloListeners.delete(listener);
      prevWs.removeListener?.('close', onOldClose);
      resolveHello({ ok: false });
    }, timeoutMs);
    timer.unref?.();

    const ack = await dispatchToExtension(prevWs, pendingRequests, 'reload_extension', {}, 'daemon', 4000);
    if (!ack?.ok) {
      reloadGraceUntil = 0;
      clearTimeout(timer);
      helloListeners.delete(listener);
      prevWs.removeListener?.('close', onOldClose);
      return { status: 502, body: ack };
    }
    const waitRes = await reconnected;
    clearTimeout(timer);
    prevWs.removeListener?.('close', onOldClose);
    if (!waitRes.ok) {
      return {
        status: 504,
        body: {
          ok: false,
          error: { code: 'reload_timeout', message: `Extension acknowledged reload but did not reconnect within ${timeoutMs}ms` },
        },
      };
    }
    return {
      status: 200,
      body: {
        ok: true,
        reloaded: true,
        previous_version: previousVersion,
        extension_version: waitRes.meta?.version || extensionMeta.version,
        reconnected_in_ms: Date.now() - t0,
      },
    };
  }
  function reloadExtension(timeoutMs = 10000) {
    if (reloadInFlight) return reloadInFlight;
    reloadInFlight = doReloadExtension(timeoutMs).finally(() => {
      reloadInFlight = null;
    });
    return reloadInFlight;
  }
  const server = http.createServer(async (req, res) => {
    try {
      const urlPath = (req.url || '/').split('?')[0];
      if (isCrossOriginBrowserRequest(req)) {
        return sendJson(res, 403, { ok: false, error: { code: 'forbidden_origin', message: 'Cross-origin browser requests are not allowed' } });
      }

      if (req.method === 'GET' && urlPath === '/status') {
        if (!hasApiAccess(req, apiToken)) return sendUnauthorized(res);
        return sendJson(res, 200, {
          ok: true,
          running: true,
          port: server.address()?.port || port,
          uptime_seconds: Math.floor((Date.now() - STARTED_AT) / 1000),
          extension_connected: Boolean(activeExtensionWs && activeExtensionWs.readyState === 1),
          extension_version: extensionMeta.version,
          profile_hint: extensionMeta.profileHint,
          capabilities: { tab_lifecycle: 1 },
          tab_id_arg: true,
        });
      }

      if (req.method === 'POST' && urlPath === '/reload') {
        if (!hasApiAccess(req, apiToken)) return sendUnauthorized(res);
        const result = await reloadExtension(10000);
        if (res.destroyed || res.writableEnded) return;
        return sendJson(res, result.status, result.body);
      }

      if (req.method === 'POST' && urlPath === '/command') {
        if (!hasApiAccess(req, apiToken)) return sendUnauthorized(res);
        const contentType = String(req.headers['content-type'] || '').toLowerCase();
        if (!contentType.includes('application/json')) {
          return sendJson(res, 415, {
            ok: false,
            error: { code: 'unsupported_media_type', message: 'POST /command requires Content-Type: application/json' },
          });
        }
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          if (res.destroyed || res.writableEnded) return;
          return sendJson(res, err?.code === 'body_timeout' ? 408 : 400, {
            ok: false,
            error: { code: err?.code || 'bad_request', message: err.message },
          });
        }

        const action = body?.action;
        if (!action || typeof action !== 'string') {
          return sendJson(res, 400, {
            ok: false,
            error: { code: 'bad_request', message: 'Missing required string field: action' },
          });
        }

        const args = body.args && typeof body.args === 'object' ? body.args : {};
        const top = typeof body.session === 'string' ? body.session.trim() : body.session;
        const nested = typeof args.session === 'string' ? args.session.trim() : args.session;
        if (top !== undefined && nested !== undefined && top !== nested) {
          return sendJson(res, 400, {
            ok: false,
            error: {
              code: 'session_conflict',
              message: `Top-level session ${JSON.stringify(top)} conflicts with args.session ${JSON.stringify(nested)}`,
            },
          });
        }
        const requested = top ?? nested;
        const session = typeof requested === 'string' && requested ? requested : 'default';
        // Keep routing metadata out of action payloads, as in the MCP transport.
        delete args.session;
        const sendReply = (reply, status = 200) =>
          sendJson(res, status, reply?.ok ? { ...reply, session } : reply);
        const timeoutMs = Number(args.timeout_ms) > 0 ? Math.min(Number(args.timeout_ms) + 10000, 90000) : 45000;

        if (action === 'module_list' || action === 'module_search' || action === 'module_activate' || action === 'module_deactivate') {
          const policyAction = action === 'module_list' ? '__modules_list__' : action === 'module_search' ? '__modules_search__' : action;
          const denied = await authorizeAction(policyAction, args, session);
          if (denied) return sendJson(res, denied.status, { ok: false, error: denied.error });
          if (action === 'module_list' || action === 'module_search') return sendReply({ ok: true, modules: moduleManager.list(args.query || '') });
          if (action === 'module_activate') return sendReply(await moduleManager.activate(args.name, { approveCdp: args.approve_cdp === true }));
          return sendReply(moduleManager.deactivate(args.name));
        }
        if (action.startsWith('module:')) {
          const qualified = action.slice('module:'.length);
          const sep = qualified.indexOf('__');
          const dot = qualified.indexOf('.');
          const splitAt = sep >= 0 ? sep : dot;
          const moduleName = splitAt >= 0 ? qualified.slice(0, splitAt) : qualified;
          const { origin: _ignoredCallerOrigin, ...safeArgs } = args;
          const verifiedOrigin = await resolveVerifiedModuleOrigin(moduleName, safeArgs, session);
          const modReply = await moduleManager.call(qualified, safeArgs, {
            origin: verifiedOrigin,
            capability: safeArgs.capability,
            command: async (cmdAction, cmdArgs = {}) => {
              const controlledArgs = { ...cmdArgs, confirm_destructive: safeArgs.confirm_destructive === true };
              const denied = await authorizeAction(cmdAction, controlledArgs, session);
              if (denied) throw Object.assign(new Error(denied.error.message), denied.error);
              const rawReply = await dispatchWithReloadReconnect(cmdAction, controlledArgs, session, timeoutMs);
              return postProcessResult(cmdAction, controlledArgs, rawReply);
            },
          });
          if (['policy_read_only_blocked', 'policy_confirmation_required', 'policy_origin_unverified'].includes(modReply?.error?.code)) {
            return sendJson(res, 403, modReply);
          }
          return sendReply(modReply);
        }

        if (action === 'batch') {
          let aborted = false;
          res.on('close', () => { if (!res.writableEnded) aborted = true; });
          const batchReply = await executeBatch(dispatchWithReloadReconnect, pendingRequests, args, session, timeoutMs, () => aborted,
            (stepAction, stepArgs) => authorizeAction(stepAction, stepArgs, session));
          if (!res.writableEnded) return sendReply(batchReply, batchReply.status || 200);
          return;
        }

        if (action === 'run_script') {
          let aborted = false;
          res.on('close', () => { if (!res.writableEnded) aborted = true; });
          const scriptReply = await runScript({
            code: args.code,
            tabId: Number.isInteger(args.tabId) ? args.tabId : null,
            session,
            timeoutMs: args.timeout_ms,
            maxChars: args.max_chars,
            dispatch: async (stepAction, stepArgs, stepTimeout) => {
              const controlledArgs = {
                ...stepArgs,
                confirm_destructive: args.confirm_destructive === true,
              };
              if (args.auto_attach === true && controlledArgs.auto_attach === undefined) controlledArgs.auto_attach = true;
              const denied = await authorizeAction(stepAction, controlledArgs, session);
              if (denied) return { ok: false, error: denied.error, status: 403 };
              const rawReply = await dispatchWithReloadReconnect(stepAction, controlledArgs, session, stepTimeout);
              return postProcessResult(stepAction, controlledArgs, rawReply);
            },
            isAborted: () => aborted,
          });
          const policyDenied = ['policy_read_only_blocked', 'policy_confirmation_required', 'policy_origin_unverified'].includes(scriptReply?.error?.code);
          if (!res.writableEnded) return sendReply(scriptReply, policyDenied ? 403 : 200);
          return;
        }

        const denied = await authorizeAction(action, args, session);
        if (denied) return sendJson(res, 403, { ok: false, error: denied.error });
        const rawReply = await dispatchWithReloadReconnect(action, args, session, timeoutMs);
        const finalReply = postProcessResult(action, args, rawReply);
        return sendReply(finalReply);
      }

      sendJson(res, 404, {
        ok: false,
        error: { code: 'not_found', message: `Unknown route: ${req.method} ${urlPath}` },
      });
    } catch (err) {
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: { code: 'internal_error', message: err?.message || String(err) } });
      }
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 * 1024 });

  // Minimal, explicit teardown for signal handling and for callers that want to
  // stop the daemon without leaving websocket clients keeping the loop alive.
  server.closeBridge = () => {
    try { server.close(); } catch {}
    for (const client of wss.clients) {
      try { client.terminate(); } catch {}
    }
    try { wss.close(); } catch {}
  };

  server.on('upgrade', (request, socket, head) => {
    const urlPath = (request.url || '/').split('?')[0];
    if (urlPath !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  wss.on('connection', (ws) => {
    ws.on('error', () => ws.terminate());
    const deadline = setTimeout(() => ws.terminate(), 5000);
    const activate = (msg) => {
      clearTimeout(deadline);
      if (activeExtensionWs && activeExtensionWs !== ws && activeExtensionWs.readyState === 1) {
        try {
          activeExtensionWs.close(4000, 'Replaced by newer extension connection');
        } catch {}
      }
      activeExtensionWs = ws;
      extensionMeta = { version: msg.version, profileHint: msg.profileHint, connectedAt: new Date().toISOString() };
      ws.send(JSON.stringify({ type: 'paired' }));
      wakeReconnectWaiters();
      for (const listener of Array.from(helloListeners)) {
        try { listener(ws, extensionMeta); } catch {}
      }
    };
    let authenticated = false;

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        return;
      }

      if (!authenticated) {
        const validToken = typeof msg?.token === 'string' && pairingTokens.some((expected) =>
          Buffer.byteLength(msg.token) === Buffer.byteLength(expected) &&
          crypto.timingSafeEqual(Buffer.from(msg.token), Buffer.from(expected)));
        if (msg?.type !== 'hello' || !validToken) {
          ws.close(1008, 'Pairing required');
          return;
        }
        if (ws.readyState !== 1) return;
        authenticated = true;
        activate(msg);
        return;
      }
      if (ws !== activeExtensionWs || !msg) return;

      if (msg.type === 'ping') {
        try {
          ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
        } catch {}
        return;
      }

      if (msg.type === 'response' && msg.requestId) {
        const pending = pendingRequests.get(msg.requestId);
        if (!pending || pending.socket !== ws) return;
        clearTimeout(pending.timer);
        pendingRequests.delete(msg.requestId);
        pending.resolve(normalizeCommandReply(msg.reply || { ok: false, error: { code: 'empty_reply', message: 'Empty reply from extension' } }));
      }
    });

    ws.on('close', () => {
      clearTimeout(deadline);
      if (activeExtensionWs === ws) {
        activeExtensionWs = null;
      }
      for (const [reqId, pending] of pendingRequests.entries()) {
        if (pending.socket !== ws) continue;
        clearTimeout(pending.timer);
        pendingRequests.delete(reqId);
        pending.resolve({
          ok: false,
          error: { code: 'extension_disconnected', message: 'Extension disconnected while command was in flight' },
        });
      }
    });
  });

  server.reloadExtension = reloadExtension;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let config;
  let server = null;
  let extWatcher = null;
  try {
    config = resolveConfig();
  } catch (error) {
    console.error(`[tabbeam-browser] ${error.message}`);
    process.exitCode = 1;
  }

  if (config) {
    server = createBridgeServer({ port: config.port, wsUrl: config.wsUrl, apiToken: config.apiToken });
    server.once('error', (error) => {
      if (error.code === 'EADDRINUSE') {
        console.error(`[tabbeam-browser] Cannot start on ${config.host}:${config.port}: the port is already in use. Set TABBEAM_BROWSER_PORT to another port, then run tabbeam-browser doctor.`);
      } else if (error.code === 'EACCES') {
        console.error(`[tabbeam-browser] Cannot listen on ${config.host}:${config.port}: permission was denied. Choose a permitted port with TABBEAM_BROWSER_PORT, then run tabbeam-browser doctor.`);
      } else {
        console.error(`[tabbeam-browser] Cannot start on ${config.host}:${config.port}: ${error.message}`);
      }
      process.exitCode = 1;
    });
    server.listen(config.port, config.host, () => {
      const actualPort = server.address()?.port || config.port;
      const actualWsUrl = makeWsUrl(config.host, actualPort);
      try {
        loadPairingTokens({ wsUrl: actualWsUrl });
      } catch (error) {
        console.error(`[tabbeam-browser] Pairing setup failed: ${error.message}`);
        server.close();
        process.exitCode = 1;
        return;
      }
      console.log(`[tabbeam-browser] listening on http://${config.host}:${actualPort} (${actualWsUrl})`);
      if (process.argv.includes('--watch-ext')) {
        const extDir = path.resolve(__dirname, '..', 'extension');
        let debounce = null;
        const watchers = new Set();
        const triggerReload = (filename) => {
          clearTimeout(debounce);
          debounce = setTimeout(() => {
            server?.reloadExtension(8000).then((r) => {
              if (r?.body?.ok) {
                console.log(`[tabbeam-browser] hot-reloaded extension (${r.body.previous_version} -> ${r.body.extension_version}) on ${filename}`);
              }
            }).catch(() => {});
          }, 350);
          debounce.unref?.();
        };
        const addWatcher = (dir) => {
          try {
            const watcher = fs.watch(dir, (_evt, filename) => {
              if (!filename || filename === 'pairing.local.json' || filename === '.DS_Store') return;
              triggerReload(path.relative(extDir, path.join(dir, filename)));
            });
            watchers.add(watcher);
          } catch {}
        };
        try {
          const dirs = [extDir];
          const walk = (dir) => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
              if (!entry.isDirectory() || entry.name === 'node_modules') continue;
              const child = path.join(dir, entry.name);
              dirs.push(child);
              walk(child);
            }
          };
          walk(extDir);
          for (const dir of dirs) addWatcher(dir);
          extWatcher = { close: () => { for (const watcher of watchers) watcher.close(); watchers.clear(); } };
        } catch {}
      }
    });
  }

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    try { extWatcher?.close(); } catch {}
    try { server?.closeBridge(); } catch {}
    process.exit(0);
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}
