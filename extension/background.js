import { redactBody, redactHeaders, redactUrl } from './redaction.js';

let wsUrl = '';
const EXT_VERSION = chrome.runtime.getManifest().version;
let paired = false;
let pairingRequired = false;
let refreshLocalToken = false;

let ws = null;
let reconnectTimer = null;
let heartbeatTimer = null;
let reconnectDelayMs = 1000;
let connecting = false;
let daemonReachable = null; // null = not probed yet, false = daemon not listening
let aiCursorEnabled = true;
let aiCursorSoundEnabled = false;
try {
  chrome.storage?.local?.get?.(['aiCursorEnabled', 'aiCursorSoundEnabled']).then?.((res) => {
    aiCursorEnabled = res?.aiCursorEnabled !== false;
    aiCursorSoundEnabled = Boolean(res?.aiCursorSoundEnabled);
  }).catch(() => {});
  chrome.storage?.onChanged?.addListener?.((changes, area) => {
    if (area === 'local' && Object.prototype.hasOwnProperty.call(changes, 'aiCursorEnabled')) {
      aiCursorEnabled = changes.aiCursorEnabled?.newValue !== false;
    }
    if (area === 'local' && Object.prototype.hasOwnProperty.call(changes, 'aiCursorSoundEnabled')) {
      aiCursorSoundEnabled = Boolean(changes.aiCursorSoundEnabled?.newValue);
    }
  });
} catch {}

// Session state: sessionName -> { currentTabId, tabs: Map<tabId, { borrowed, groupId, mark, workId }>, groupId, workId }
const sessions = new Map();
const attachedDebuggers = new Set();
const networkCaptures = new Map(); // tabId -> { active, requests: Map<reqId, obj>, order: [] }
const snapshotCursors = new Map(); // cursorId -> { url, title, text, createdAt }
const snapshotBaselines = new Map(); // `${sessionName}:${tabId}:${key}` -> { url, lines, tree }
const snapshotCache = new Map(); // short-lived identical reads avoid duplicate DOM/frame work
const recentDownloads = new Map(); // downloadId -> download metadata
const busyTabs = new Map(); // tabId -> { depth, timer, shown }
const tabQueues = new Map(); // tabId -> promise chain for commands targeting that tab
const armedDialogHandlers = new Map(); // tabId -> { accept, promptText, handled: [] }
const debuggerAttachInFlight = new Map();
const debuggerDetachInFlight = new Map();

const BUSY_FAVICON = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#2563eb"/><path d="M8 5l4 19 5-6 6 7 3-3-6-7 8-1L8 5z" fill="white" stroke="white" stroke-linejoin="round"/></svg>',
);

const sessionActions = new Set(['navigate', 'attach_tab', 'find_tab', 'mark_tab',
  'close_tab', 'close_session', 'finish_browser_work', 'list_tabs']);
const queueBypassActions = new Set([
  'close_tab', 'close_session', 'finish_browser_work', 'handle_dialog', 'detach_debugger',
  'wait_for_download', 'list_downloads',
]);
const tabQueuedActions = new Set([
  'navigate', 'mark_tab', 'snapshot', 'find', 'read_page', 'wait',
  'click', 'fill', 'fill_form', 'drag', 'evaluate', 'hover', 'scroll', 'motion_observe', 'motion_test',
  'mouse_click', 'send_keys', 'screenshot', 'save_as_pdf', 'network', 'upload', 'cdp',
]);
const tabWriteActions = new Set([
  'navigate', 'mark_tab', 'close_tab', 'click', 'fill', 'fill_form', 'drag', 'evaluate', 'hover', 'scroll',
  'motion_observe', 'motion_test', 'mouse_click', 'send_keys', 'network', 'upload', 'cdp',
  'handle_dialog', 'detach_debugger',
]);
const sessionsReady = restoreSessions();
let lastWrite = Promise.resolve();

async function restoreSessions() {
  const { managedSessions = [] } = await chrome.storage.session.get('managedSessions');
  if (!managedSessions.length) return;
  const liveTabs = new Set((await chrome.tabs.query({})).map(tab => tab.id));
  for (const [name, saved] of managedSessions) {
    const tabs = new Map(saved.tabs.filter(([id]) => liveTabs.has(id)));
    const currentTabId = liveTabs.has(saved.currentTabId) ? saved.currentTabId : null;
    if (tabs.size || currentTabId !== null) {
      if (currentTabId !== null && !tabs.has(currentTabId)) {
        tabs.set(currentTabId, { borrowed: true, mark: null, workId: saved.workId });
      }
      sessions.set(name, { ...saved, currentTabId, tabs });
    }
  }
}

function saveSessions() {
  const write = () => {
    const managedSessions = [];
    for (const [name, state] of sessions) {
      if (state.tabs.size || state.currentTabId !== null) {
        managedSessions.push([name, { ...state, tabs: Array.from(state.tabs) }]);
      }
    }
    return chrome.storage.session.set({ managedSessions });
  };
  lastWrite = lastWrite.then(write, write);
  return lastWrite;
}

function makeWorkId() {
  return crypto.randomUUID();
}

function getSessionState(sessionName) {
  let state = sessions.get(sessionName);
  if (!state) {
    state = {
      currentTabId: null,
      tabs: new Map(),
      groupId: null,
      workId: makeWorkId(),
    };
    sessions.set(sessionName, state);
  }
  return state;
}

function getTargetTabId(sessionName, args) {
  if (args && Number.isInteger(args.tabId)) return args.tabId;
  const st = getSessionState(sessionName);
  if (Number.isInteger(st.currentTabId)) return st.currentTabId;
  throw new Error('No active tab in this session. Call navigate, find_tab, or attach_tab first.');
}

function sessionOwnsTab(sessionName, tabId) {
  return Boolean(sessions.get(sessionName)?.tabs.has(tabId));
}

async function ensureSessionTab(sessionName, tabId) {
  if (!sessionOwnsTab(sessionName, tabId)) {
    throw new Error(`Tab ${tabId} is not part of session '${sessionName}'. Call attach_tab or find_tab first.`);
  }
  return await ensureTabExists(tabId);
}

function withTimeout(promise, ms, message) {
  if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve(promise);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message || `Operation timed out after ${ms}ms`)), ms);
    if (typeof timer?.unref === 'function') timer.unref();
    Promise.resolve(promise).then(
      (val) => { clearTimeout(timer); resolve(val); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

function clearTabRuntimeState(tabId) {
  tabQueues.delete(tabId);
  armedDialogHandlers.delete(tabId);
  attachedDebuggers.delete(tabId);
  networkCaptures.delete(tabId);
  for (const [k, v] of snapshotBaselines) {
    if (v.tabId === tabId) snapshotBaselines.delete(k);
  }
  for (const [k, v] of snapshotCache) {
    if (v.tabId === tabId) snapshotCache.delete(k);
  }
  const busy = busyTabs.get(tabId);
  if (busy?.timer) clearTimeout(busy.timer);
  busyTabs.delete(tabId);
}

if (typeof chrome !== 'undefined' && chrome.downloads) {
  const trackDownloadItem = (item) => {
    if (!item || item.id == null) return;
    const prev = recentDownloads.get(item.id) || {};
    recentDownloads.set(item.id, {
      id: item.id,
      url: item.url || prev.url || '',
      finalUrl: item.finalUrl || prev.finalUrl || '',
      filename: item.filename || prev.filename || '',
      mime: item.mime || prev.mime || '',
      state: item.state || prev.state || 'in_progress',
      bytesReceived: item.bytesReceived ?? prev.bytesReceived ?? 0,
      totalBytes: item.totalBytes ?? prev.totalBytes ?? -1,
      error: item.error || prev.error || null,
      startTime: item.startTime || prev.startTime || new Date().toISOString(),
      endTime: item.endTime || prev.endTime || null,
      createdAtMs: prev.createdAtMs || Date.now(),
    });
    if (recentDownloads.size > 50) {
      const oldest = recentDownloads.keys().next().value;
      recentDownloads.delete(oldest);
    }
  };
  chrome.downloads.onCreated?.addListener((item) => trackDownloadItem(item));
  chrome.downloads.onChanged?.addListener((delta) => {
    if (!delta || delta.id == null) return;
    const prev = recentDownloads.get(delta.id) || { id: delta.id, createdAtMs: Date.now() };
    const next = { ...prev };
    if (delta.filename?.current !== undefined) next.filename = delta.filename.current;
    if (delta.state?.current !== undefined) next.state = delta.state.current;
    if (delta.error?.current !== undefined) next.error = delta.error.current;
    if (delta.mime?.current !== undefined) next.mime = delta.mime.current;
    if (delta.url?.current !== undefined) next.url = delta.url.current;
    if (delta.finalUrl?.current !== undefined) next.finalUrl = delta.finalUrl.current;
    if (delta.endTime?.current !== undefined) next.endTime = delta.endTime.current;
    if (delta.totalBytes?.current !== undefined) next.totalBytes = delta.totalBytes.current;
    recentDownloads.set(delta.id, next);
  });
}

function withTabQueue(tabId, operation, queueTimeoutMs = 30000) {
  if (!Number.isInteger(tabId)) return operation();
  const previous = tabQueues.get(tabId) || Promise.resolve();
  const waitPrevious = previous.catch(() => {});
  // Keep the queue entry alive until the operation really settles. A caller may
  // stop waiting on its timeout, but that must never let a later command enter
  // the same tab concurrently.
  const run = waitPrevious.then(operation);
  tabQueues.set(tabId, run);
  run.finally(() => {
    if (tabQueues.get(tabId) === run) tabQueues.delete(tabId);
  }).catch(() => {});
  return queueTimeoutMs > 0
    ? withTimeout(run, queueTimeoutMs, `Tab ${tabId} queue busy timeout after ${queueTimeoutMs}ms`)
    : run;
}

function withTabQueues(tabIds, operation) {
  const ids = [...new Set(tabIds.filter((id) => Number.isInteger(id)))].sort((a, b) => a - b);
  const run = (index) => index >= ids.length
    ? operation()
    : withTabQueue(ids[index], () => run(index + 1));
  return run(0);
}

function cleanupEmptySession(sessionName, state) {
  if (state.tabs.size === 0 && state.currentTabId === null) sessions.delete(sessionName);
}

async function ensureTabExists(tabId) {
  try {
    return await chrome.tabs.get(tabId);
  } catch {
    throw new Error(`Tab ${tabId} no longer exists.`);
  }
}

function waitForTabComplete(tabId, timeoutMs = 15000, opts = {}) {
  const { expectNavigation = false, prevUrl = '', targetUrl = '', waitUntil = 'complete' } = opts;
  const readyState = waitUntil === 'domcontentloaded' ? 'domcontentloaded' : 'complete';
  const stripHash = (u) => String(u || '').split('#')[0];
  const isBlank = (u) => !u || u === 'about:blank';
  return new Promise((resolve, reject) => {
    let sawLoading = !expectNavigation;
    const cleanup = () => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(updated);
      chrome.tabs.onRemoved.removeListener(removed);
    };
    const isHashOnly = (url) => Boolean(prevUrl && url && url !== prevUrl && stripHash(url) === stripHash(prevUrl));
    const settle = async (tab) => {
      if (!tab || tab.pendingUrl || (readyState === 'complete' && tab.status !== 'complete')) return false;
      if (targetUrl && !isBlank(targetUrl) && isBlank(tab.url)) return false;
      if (!sawLoading && !isHashOnly(tab.url)) return false;
      if (readyState === 'domcontentloaded') {
        const probe = await runInPage(tabId, () => document.readyState, [], 'ISOLATED', { timeoutMs: 1200, frameId: 0 }).catch(() => null);
        const state = probe?.result ?? probe;
        if (state === 'loading' || !state) return false;
      }
      cleanup();
      resolve(tab);
      return true;
    };
    const updated = (id, change, tab) => {
      if (id !== tabId) return;
      if (change.status === 'loading' || (change.url && change.url !== prevUrl)) sawLoading = true;
      if (change.status === 'complete' || isHashOnly(change.url)) settle(tab);
    };
    const removed = (id) => {
      if (id === tabId) {
        cleanup();
        reject(new Error('Tab closed during navigation.'));
      }
    };
    const timer = setTimeout(() => {
      cleanup();
      chrome.tabs.get(tabId).then(resolve, reject);
    }, timeoutMs);
    chrome.tabs.onUpdated.addListener(updated);
    chrome.tabs.onRemoved.addListener(removed);
    chrome.tabs.get(tabId).then((tab) => {
      if (tab.status === 'loading' || tab.pendingUrl || (expectNavigation && tab.url && tab.url !== prevUrl)) sawLoading = true;
      settle(tab);
    }, (error) => {
      cleanup();
      reject(error);
    });
  });
}

async function ensureDebugger(tabId, timeoutMs = 10000) {
  if (attachedDebuggers.has(tabId)) return;
  const pendingDetach = debuggerDetachInFlight.get(tabId);
  if (pendingDetach) await pendingDetach.catch(() => {});
  if (attachedDebuggers.has(tabId)) return;
  let pending = debuggerAttachInFlight.get(tabId);
  if (!pending) {
    pending = withTimeout(
      chrome.debugger.attach({ tabId }, '1.3'),
      timeoutMs,
      `Debugger attach timed out on tab ${tabId}`,
    ).then(() => {
      attachedDebuggers.add(tabId);
    }).finally(() => {
      if (debuggerAttachInFlight.get(tabId) === pending) debuggerAttachInFlight.delete(tabId);
    });
    debuggerAttachInFlight.set(tabId, pending);
  }
  return pending;
}

async function detachDebugger(tabId) {
  armedDialogHandlers.delete(tabId);
  const pendingAttach = debuggerAttachInFlight.get(tabId);
  if (pendingAttach) await pendingAttach.catch(() => {});
  if (!attachedDebuggers.has(tabId) && !debuggerDetachInFlight.has(tabId)) return false;
  let pending = debuggerDetachInFlight.get(tabId);
  if (!pending) {
    pending = withTimeout(chrome.debugger.detach({ tabId }), 3000, 'Debugger detach timed out')
      .catch(() => {})
      .finally(() => {
        if (debuggerDetachInFlight.get(tabId) === pending) debuggerDetachInFlight.delete(tabId);
        attachedDebuggers.delete(tabId);
      });
    debuggerDetachInFlight.set(tabId, pending);
  }
  await pending;
  return true;
}

async function cdpSend(tabId, method, params = {}, timeoutMs = 15000) {
  await ensureDebugger(tabId, Math.min(timeoutMs, 10000));
  return await withTimeout(
    chrome.debugger.sendCommand({ tabId }, method, params),
    timeoutMs,
    `CDP ${method} timed out after ${timeoutMs}ms`,
  );
}

chrome.debugger.onDetach.addListener((source) => {
  if (source?.tabId != null) {
    attachedDebuggers.delete(source.tabId);
    armedDialogHandlers.delete(source.tabId);
    const cap = networkCaptures.get(source.tabId);
    if (cap) cap.active = false;
  }
});

chrome.debugger.onEvent.addListener((source, method, params) => {
  const tabId = source?.tabId;
  if (tabId == null) return;
  if (method === 'Page.javascriptDialogOpening') {
    const handler = armedDialogHandlers.get(tabId);
    if (handler) {
      const accept = handler.accept !== false;
      const dialogParams = { accept };
      if (handler.promptText !== undefined && handler.promptText !== null) {
        dialogParams.promptText = String(handler.promptText);
      }
      handler.handled.push({
        type: params?.type || 'unknown',
        message: params?.message || '',
        defaultPrompt: params?.defaultPrompt || '',
        action: accept ? 'accept' : 'dismiss',
      });
      chrome.debugger.sendCommand({ tabId }, 'Page.handleJavaScriptDialog', dialogParams).catch(() => {});
    }
    return;
  }
  const cap = networkCaptures.get(tabId);
  if (!cap || !cap.active) return;

  if (method === 'Network.requestWillBeSent') {
    const reqId = params.requestId;
    if (!cap.requests.has(reqId)) {
      cap.order.push(reqId);
      if (cap.order.length > 500) {
        const oldest = cap.order.shift();
        cap.requests.delete(oldest);
      }
    }
    cap.requests.set(reqId, {
      requestId: reqId,
      url: redactUrl(params.request?.url || ''),
      method: params.request?.method || 'GET',
      requestHeaders: redactHeaders(params.request?.headers || {}),
      requestBody: redactBody(params.request?.postData || null),
      status: null,
      mimeType: '',
      completed: false,
    });
  } else if (method === 'Network.responseReceived') {
    const rec = cap.requests.get(params.requestId);
    if (rec) {
      rec.status = params.response?.status ?? null;
      rec.mimeType = params.response?.mimeType || '';
      rec.responseHeaders = redactHeaders(params.response?.headers || {});
    }
  } else if (method === 'Network.loadingFinished') {
    const rec = cap.requests.get(params.requestId);
    if (rec) rec.completed = true;
  } else if (method === 'Network.loadingFailed') {
    const rec = cap.requests.get(params.requestId);
    if (rec) {
      rec.completed = true;
      rec.errorText = params.errorText || 'failed';
    }
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  await sessionsReady;
  let changed = false;
  for (const [id, cached] of snapshotCursors) {
    if (cached.tabId === tabId) snapshotCursors.delete(id);
  }
  clearTabRuntimeState(tabId);
  for (const [name, st] of sessions) {
    let touched = st.tabs.delete(tabId);
    if (st.currentTabId === tabId) {
      touched = true;
      st.currentTabId = null;
    }
    // Only drop a session that this removal emptied. A session that is empty because
    // its navigate is still awaiting chrome.tabs.create must survive another
    // session's tab closing, or its new tab is registered on an orphaned state.
    if (touched) {
      changed = true;
      if (st.tabs.size === 0 && st.currentTabId === null) sessions.delete(name);
    }
  }
  if (changed) await saveSessions();
});

function parseRefSelector(selector) {
  if (typeof selector !== 'string') return { isRef: false, frameId: null, localSelector: selector };
  const frameMatch = /^@ef(-?\d+)-(\d+)$/.exec(selector);
  if (frameMatch) {
    return { isRef: true, frameId: Number(frameMatch[1]), localSelector: `@e${frameMatch[2]}` };
  }
  if (selector.startsWith('@e')) {
    return { isRef: true, frameId: 0, localSelector: selector };
  }
  return { isRef: false, frameId: null, localSelector: selector };
}

function rewriteRef(ref, frameId) {
  if (!frameId || typeof ref !== 'string' || !ref.startsWith('@e')) return ref;
  return `@ef${frameId}-${ref.slice(2)}`;
}

const TRANSIENT_EXEC_ERR_RE = /Execution context was destroyed|Cannot find context|frame was removed|Frame with ID .* was removed|No frame with id|Back-forward cache/i;

async function runInPage(tabId, func, args = [], world = 'MAIN', { timeoutMs = 15000, frameId = 0 } = {}) {
  const target = Number.isInteger(frameId) && frameId !== 0 ? { tabId, frameIds: [frameId] } : { tabId };
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const results = await withTimeout(
        chrome.scripting.executeScript({
          target,
          world,
          func,
          args,
        }),
        timeoutMs,
        `Script execution timed out after ${timeoutMs}ms`,
      );
      if (!results || !results.length) return null;
      const res = results[0];
      if (res.error) throw new Error(res.error.message || String(res.error));
      return res.result;
    } catch (err) {
      const msg = err?.message || String(err);
      if (attempt < maxAttempts && TRANSIENT_EXEC_ERR_RE.test(msg)) {
        await ensureTabExists(tabId);
        await new Promise((r) => setTimeout(r, 120));
        continue;
      }
      if (Number.isInteger(frameId) && frameId !== 0 && /No frame with id|frame was removed/i.test(msg)) {
        throw new Error(`Stale frame ref (frame ${frameId} navigated or closed); re-run snapshot`);
      }
      throw err;
    }
  }
}

async function runInFrames(tabId, func, args = [], world = 'ISOLATED', { timeoutMs = 15000, frameIds = null } = {}) {
  const target = frameIds ? { tabId, frameIds } : { tabId, allFrames: true };
  const maxAttempts = 3;
  let results;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      results = await withTimeout(
        chrome.scripting.executeScript({
          target,
          world,
          func,
          args,
        }),
        timeoutMs,
        `Frame script execution timed out after ${timeoutMs}ms`,
      );
      break;
    } catch (err) {
      const msg = err?.message || String(err);
      if (attempt < maxAttempts && TRANSIENT_EXEC_ERR_RE.test(msg)) {
        await ensureTabExists(tabId);
        await new Promise((r) => setTimeout(r, 120));
        continue;
      }
      throw err;
    }
  }
  if (!Array.isArray(results) || !results.length) return [];
  const ok = [];
  let firstError = null;
  for (const item of results) {
    if (item?.error) {
      if (!firstError) firstError = item.error.message || String(item.error);
    } else {
      ok.push({
        frameId: Number.isInteger(item?.frameId) ? item.frameId : 0,
        result: item?.result,
      });
    }
  }
  if (!ok.length && firstError) throw new Error(firstError);
  return ok;
}

function setBusyFavicon(favicon) {
  const head = document.head || document.documentElement;
  if (!head) return false;
  if (!window.__tabbeamFaviconState) {
    const existing = document.querySelector('link[rel~="icon"]');
    window.__tabbeamFaviconState = { existing, href: existing?.getAttribute('href') || null };
  }
  let icon = document.querySelector('link[data-tabbeam-busy-favicon]');
  if (!icon) {
    icon = document.createElement('link');
    icon.rel = 'icon';
    icon.dataset.tabbeamBusyFavicon = '1';
    head.appendChild(icon);
  }
  icon.href = favicon;
  return true;
}

function clearBusyFavicon() {
  const state = window.__tabbeamFaviconState;
  const icon = document.querySelector('link[data-tabbeam-busy-favicon]');
  if (icon) icon.remove();
  if (state?.existing?.isConnected) {
    if (state.href === null) state.existing.removeAttribute('href');
    else state.existing.setAttribute('href', state.href);
  }
  delete window.__tabbeamFaviconState;
  return true;
}

async function beginBusyTab(tabId) {
  if (!Number.isInteger(tabId)) return;
  let state = busyTabs.get(tabId);
  if (!state) {
    state = { depth: 0, timer: null, shown: false };
    busyTabs.set(tabId, state);
  }
  state.depth += 1;
  if (state.depth === 1 && !state.timer && !state.shown) {
    state.timer = setTimeout(() => {
      state.timer = null;
      if (state.depth > 0) {
        state.shown = true;
        runInPage(tabId, setBusyFavicon, [BUSY_FAVICON], 'MAIN').catch(() => {});
      }
    }, 150);
  }
}

async function endBusyTab(tabId) {
  if (!Number.isInteger(tabId)) return;
  const state = busyTabs.get(tabId);
  if (!state) return;
  state.depth -= 1;
  if (state.depth <= 0) {
    if (state.timer) clearTimeout(state.timer);
    const wasShown = state.shown;
    busyTabs.delete(tabId);
    if (wasShown) {
      try { await runInPage(tabId, clearBusyFavicon, [], 'MAIN'); } catch {}
    }
  }
}

function operationTabId(sessionName, args) {
  if (args && Number.isInteger(args.tabId)) return args.tabId;
  const state = sessions.get(sessionName);
  return Number.isInteger(state?.currentTabId) ? state.currentTabId : null;
}

// --- Page-side helpers executed inside target tab ---

function pageSnapshot(targetRef, ariaMode, scopeSelector, options = {}) {
  if (!window.__tabbeamRefs) window.__tabbeamRefs = new Map();
  for (const [id, el] of window.__tabbeamRefs) {
    if (!el?.isConnected) window.__tabbeamRefs.delete(id);
  }
  if (!window.__tabbeamRefIds) {
    window.__tabbeamRefIds = new WeakMap();
    for (const [id, el] of window.__tabbeamRefs) window.__tabbeamRefIds.set(el, id);
  }
  if (!window.__tabbeamRefSeq) window.__tabbeamRefSeq = 1;

  const interactiveOnly = Boolean(options?.interactive);
  const viewportOnly = Boolean(options?.viewportOnly);
  const collapseRepeats = Boolean(options?.collapseRepeats);
  const maxDepth = Number.isInteger(options?.depth) && options.depth >= 0 ? options.depth : null;

  const getShadowRoot = (el) => {
    if (!el || el.nodeType !== 1) return null;
    if (el.shadowRoot) return el.shadowRoot;
    try {
      if (typeof chrome !== 'undefined' && chrome.dom && typeof chrome.dom.openOrClosedShadowRoot === 'function') {
        return chrome.dom.openOrClosedShadowRoot(el) || null;
      }
    } catch {}
    return null;
  };

  const findInShadow = (rootNode, sel) => {
    if (!rootNode || !sel) return null;
    if (sel.includes('>>>')) {
      const parts = sel.split('>>>').map((s) => s.trim()).filter(Boolean);
      let cur = rootNode;
      for (const part of parts) {
        cur = findInShadow(getShadowRoot(cur) || cur, part);
        if (!cur) return null;
      }
      return cur;
    }
    if (typeof rootNode.querySelector === 'function') {
      try {
        const direct = rootNode.querySelector(sel);
        if (direct) return direct;
      } catch {}
    }
    const queue = [];
    const rootSr = getShadowRoot(rootNode);
    if (rootSr) queue.push(rootSr);
    if (typeof rootNode.querySelectorAll === 'function') {
      const all = rootNode.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) {
        const sr = getShadowRoot(all[i]);
        if (sr) queue.push(sr);
      }
    }
    for (let i = 0; i < queue.length; i++) {
      const sr = queue[i];
      try {
        const hit = sr.querySelector(sel);
        if (hit) return hit;
      } catch {}
      const nested = sr.querySelectorAll('*');
      for (let j = 0; j < nested.length; j++) {
        const sr2 = getShadowRoot(nested[j]);
        if (sr2) queue.push(sr2);
      }
    }
    return null;
  };

  const collectMatching = (startRoot, sel) => {
    const hostHasShadow = Boolean(getShadowRoot(startRoot));
    const allEls = typeof startRoot.querySelectorAll === 'function' ? startRoot.querySelectorAll('*') : [];
    let hasShadow = hostHasShadow;
    if (!hasShadow) {
      for (let i = 0; i < allEls.length; i++) {
        if (getShadowRoot(allEls[i])) { hasShadow = true; break; }
      }
    }
    if (!hasShadow && maxDepth === null) {
      const children = startRoot.querySelectorAll(sel);
      return scopeSelector && startRoot.matches?.(sel) ? [startRoot, ...children] : children;
    }
    const out = [];
    const walk = (node, depth) => {
      if (!node) return;
      if (maxDepth !== null && depth > maxDepth) return;
      if (node.nodeType === 1) {
        if (node.matches?.(sel)) out.push(node);
        const sr = getShadowRoot(node);
        if (sr) walk(sr, depth + 1);
      }
      const kids = node.children;
      if (kids) {
        for (let i = 0; i < kids.length; i++) walk(kids[i], depth + 1);
      }
    };
    walk(startRoot, 0);
    return out;
  };

  const isVisible = (el) => {
    if (!el || el.nodeType !== 1) return false;
    if (el.tagName !== 'BODY' && el.getClientRects().length === 0) return false;
    if (el.closest?.('[data-tabbeam-ui]')) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    return true;
  };

  const getRef = (el) => {
    const existing = window.__tabbeamRefIds.get(el);
    if (existing) return existing;
    const id = `@e${window.__tabbeamRefSeq++}`;
    window.__tabbeamRefIds.set(el, id);
    window.__tabbeamRefs.set(id, el);
    return id;
  };

  const getRole = (el) => {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a' && el.hasAttribute('href')) return 'link';
    if (tag === 'button') return 'button';
    if (tag === 'input') return `input:${el.type || 'text'}`;
    if (tag === 'textarea') return 'textbox';
    if (tag === 'select') return 'combobox';
    if (/^h[1-6]$/.test(tag)) return `heading:${tag}`;
    if (el.isContentEditable) return 'textbox';
    return tag;
  };

  const getLabel = (el) => {
    const aria = el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('placeholder');
    if (aria) {
      const base = aria.trim().slice(0, 100);
      return el.id && (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA')
        ? `${base} (#${el.id})`.slice(0, 120)
        : base;
    }
    if (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA') {
      const lbl = el.labels?.[0]?.textContent?.replace(/\s+/g, ' ').trim();
      const ident = el.id ? `#${el.id}` : (el.name ? `[name=${el.name}]` : '');
      if (lbl && ident) return `${lbl} (${ident})`.slice(0, 120);
      if (lbl) return lbl.slice(0, 120);
      if (ident) return ident.slice(0, 120);
    }
    const raw = (el.textContent || (el.type === 'password' ? '' : el.value) || '').replace(/\s+/g, ' ').trim();
    return raw.slice(0, 120);
  };

  const root = scopeSelector ? findInShadow(document, scopeSelector) : targetRef && window.__tabbeamRefs.get(targetRef) ? window.__tabbeamRefs.get(targetRef) : document.body;
  if (!root) return { url: location.href, title: document.title, tree: [], frames: [] };

  const interactiveSelector = interactiveOnly
    ? 'a[href],button,input,textarea,select,[role="button"],[role="link"],[role="textbox"],[role="menuitem"],[role="option"],[role="tab"],[role="checkbox"],[role="radio"],[role="switch"],[role="combobox"],[role="listbox"],[contenteditable="true"]'
    : 'a[href],button,input,textarea,select,summary,[role="button"],[role="link"],[role="textbox"],[role="menuitem"],[role="option"],[role="tab"],[role="checkbox"],[role="radio"],[role="switch"],[role="combobox"],[role="listbox"],[contenteditable="true"],h1,h2,h3';

  const NODE_LIMIT = 400;
  let nodesTruncated = false;
  const nodes = [];
  const seen = new Set();
  const candidates = collectMatching(root, interactiveSelector);
  for (const el of candidates) {
    if (seen.has(el) || !isVisible(el)) continue;
    if (viewportOnly && typeof el.getBoundingClientRect === 'function') {
      const r = el.getBoundingClientRect();
      const vw = window.innerWidth || document.documentElement?.clientWidth || 1280;
      const vh = window.innerHeight || document.documentElement?.clientHeight || 800;
      if (r.bottom < 0 || r.right < 0 || r.top > vh || r.left > vw) continue;
    }
    seen.add(el);
    const label = getLabel(el);
    if (interactiveOnly && !label && el.tagName !== 'INPUT' && el.tagName !== 'SELECT' && el.tagName !== 'TEXTAREA' && !el.isContentEditable) {
      continue;
    }
    const ref = getRef(el);
    const role = getRole(el);
    const item = { ref, role, label };
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') {
      if (el.type !== 'password') item.value = String(el.value || '').slice(0, 80);
    }
    if (el.tagName === 'SELECT' && el.options?.length) {
      const opts = Array.from(el.options).slice(0, 12).map((o) => ({
        value: String(o.value ?? ''),
        label: String(o.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40),
      }));
      item.options = opts;
      if (el.options.length > 12) item.optionsTruncated = true;
    }
    if (el.tagName === 'A' && el.getAttribute('href')) {
      item.href = el.getAttribute('href').slice(0, 160);
    }
    nodes.push(item);
    if (nodes.length >= NODE_LIMIT) { nodesTruncated = true; break; }
  }
  // candidates_total counts matching elements before the visibility filter, so it is an upper bound.
  const truncInfo = nodesTruncated
    ? { nodes_truncated: true, node_limit: NODE_LIMIT, candidates_total: candidates.length }
    : {};

  const frames = Array.from(document.querySelectorAll('iframe')).map((fr, idx) => ({
    frame: `#f${idx + 1}`,
    src: fr.getAttribute('src') || '',
    title: fr.getAttribute('title') || '',
  }));

  if (ariaMode) {
    let lines = nodes.map((n) => {
      const val = n.value !== undefined && n.value !== '' ? ` value=${JSON.stringify(n.value)}` : '';
      const opts = Array.isArray(n.options) && n.options.length
        ? ` options=[${n.options.map((o) => (o.value === o.label || !o.label ? JSON.stringify(o.value) : `${JSON.stringify(o.value)}:${JSON.stringify(o.label)}`)).join(',')}${n.optionsTruncated ? ',...' : ''}]`
        : '';
      return `${n.ref} [${n.role}] ${n.label}${val}${opts}`.trim();
    });
    if (collapseRepeats && lines.length > 16) {
      const patternOf = (line) => line.replace(/^@e\S+\s+/, '').replace(/\d+/g, '#');
      const collapsed = [];
      let i = 0;
      while (i < lines.length) {
        const pat = patternOf(lines[i]);
        let j = i + 1;
        while (j < lines.length && patternOf(lines[j]) === pat) j++;
        const runLen = j - i;
        if (runLen > 10) {
          collapsed.push(lines[i], lines[i + 1], lines[i + 2]);
          collapsed.push(`... (+${runLen - 5} similar items; use find or selector)`);
          collapsed.push(lines[j - 2], lines[j - 1]);
        } else {
          for (let k = i; k < j; k++) collapsed.push(lines[k]);
        }
        i = j;
      }
      lines = collapsed;
    }
    if (nodesTruncated) {
      lines.push(`[truncated] showing first ${NODE_LIMIT} visible nodes of up to ${candidates.length} candidates; narrow with ref or find`);
    }
    return {
      url: location.href,
      title: document.title,
      tree_text: lines.join('\n'),
      frames,
      candidates_total: candidates.length,
      ...truncInfo,
    };
  }

  return {
    url: location.href,
    title: document.title,
    tree: nodes,
    frames,
    candidates_total: candidates.length,
    ...truncInfo,
  };
}

function pageFind(query, maxResults = 40) {
  if (!window.__tabbeamRefs) window.__tabbeamRefs = new Map();
  if (!window.__tabbeamRefIds) {
    window.__tabbeamRefIds = new WeakMap();
    for (const [id, el] of window.__tabbeamRefs) window.__tabbeamRefIds.set(el, id);
  }
  if (!window.__tabbeamRefSeq) window.__tabbeamRefSeq = 1;

  const getShadowRoot = (el) => {
    if (!el || el.nodeType !== 1) return null;
    if (el.shadowRoot) return el.shadowRoot;
    try {
      if (typeof chrome !== 'undefined' && chrome.dom && typeof chrome.dom.openOrClosedShadowRoot === 'function') {
        return chrome.dom.openOrClosedShadowRoot(el) || null;
      }
    } catch {}
    return null;
  };

  const sel = 'a,button,input,textarea,select,[role],[contenteditable="true"],h1,h2,h3,p,span,div';
  const allEls = document.querySelectorAll('*');
  let hasShadow = false;
  for (let i = 0; i < allEls.length; i++) {
    if (getShadowRoot(allEls[i])) { hasShadow = true; break; }
  }
  let els;
  if (!hasShadow) {
    els = document.querySelectorAll(sel);
  } else {
    els = [];
    const walk = (node) => {
      if (!node) return;
      if (node.nodeType === 1) {
        if (node.matches?.(sel)) els.push(node);
        const sr = getShadowRoot(node);
        if (sr) walk(sr);
      }
      const kids = node.children;
      if (kids) {
        for (let i = 0; i < kids.length; i++) walk(kids[i]);
      }
    };
    walk(document.body || document.documentElement);
  }

  const q = String(query || '').toLowerCase().trim();
  if (!q) return { matches: [], totalMatches: 0, truncated: false };
  const limit = Math.min(100, Math.max(1, Number(maxResults) || 40));
  const matches = [];
  let truncated = false;
  for (const el of els) {
    if (el.closest?.('[data-tabbeam-ui]')) continue;
    const txt = (
      el.innerText ||
      el.textContent ||
      el.getAttribute('aria-label') ||
      el.getAttribute('placeholder') ||
      (el.type === 'password' ? '' : el.value) ||
      ''
    )
      .replace(/\s+/g, ' ')
      .trim();
    if (!txt || !txt.toLowerCase().includes(q)) continue;
    if (el.children.length > 4 && el.tagName === 'DIV') continue;
    if (matches.length >= limit) {
      truncated = true;
      break;
    }
    let ref = window.__tabbeamRefIds.get(el);
    if (!ref) {
      ref = `@e${window.__tabbeamRefSeq++}`;
      window.__tabbeamRefIds.set(el, ref);
      window.__tabbeamRefs.set(ref, el);
    }
    matches.push({ ref, tag: el.tagName.toLowerCase(), text: txt.slice(0, 120) });
  }
  return { matches, totalMatches: matches.length, truncated, ...(truncated ? { result_limit: limit } : {}) };
}

function pageRead(maxChars, start, frameSelector, mode = 'text') {
  let doc = document;
  let echoedFrame = null;
  if (frameSelector) {
    const frames = Array.from(document.querySelectorAll('iframe'));
    let frEl = null;
    if (/^#f\d+$/.test(frameSelector)) {
      const idx = Number(frameSelector.slice(2)) - 1;
      frEl = frames[idx] || null;
    } else {
      frEl = document.querySelector(frameSelector);
    }
    if (frEl && frEl.contentDocument) {
      doc = frEl.contentDocument;
      echoedFrame = frameSelector;
    }
  }
  const getShadowRoot = (el) => {
    if (!el || el.nodeType !== 1) return null;
    if (el.shadowRoot) return el.shadowRoot;
    try {
      if (typeof chrome !== 'undefined' && chrome.dom && typeof chrome.dom.openOrClosedShadowRoot === 'function') {
        return chrome.dom.openOrClosedShadowRoot(el) || null;
      }
    } catch {}
    return null;
  };
  const collectShadowText = (rootNode) => {
    if (!rootNode) return '';
    const chunks = [];
    const queue = [];
    const rootSr = getShadowRoot(rootNode);
    if (rootSr) queue.push(rootSr);
    if (typeof rootNode.querySelectorAll === 'function') {
      const all = rootNode.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) {
        const sr = getShadowRoot(all[i]);
        if (sr) queue.push(sr);
      }
    }
    for (let i = 0; i < queue.length; i++) {
      const sr = queue[i];
      for (const ch of sr.children || []) {
        if (ch.tagName === 'STYLE' || ch.tagName === 'SCRIPT') continue;
        const t = (ch.innerText ?? ch.textContent ?? '').trim();
        if (t) chunks.push(t);
      }
      const nested = sr.querySelectorAll('*');
      for (let j = 0; j < nested.length; j++) {
        const sr2 = getShadowRoot(nested[j]);
        if (sr2) queue.push(sr2);
      }
    }
    return chunks.join('\n');
  };
  if (mode === 'structured') {
    const clean = (s, n = 120) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
    const notUi = (el) => !el?.closest?.('[data-tabbeam-ui]');
    const headings = Array.from(doc.querySelectorAll('h1,h2,h3')).filter(notUi).slice(0, 15).map((h) => ({
      tag: h.tagName.toLowerCase(),
      text: clean(h.innerText || h.textContent, 120),
    })).filter((h) => h.text);
    const forms = Array.from(doc.querySelectorAll('form')).filter(notUi).slice(0, 8).map((f) => ({
      id: f.id || null,
      action: f.getAttribute('action') || null,
      fields: Array.from(f.querySelectorAll('input,select,textarea,button')).filter(notUi).slice(0, 30).map((el) => ({
        tag: el.tagName.toLowerCase(),
        type: el.type || null,
        id: el.id || null,
        name: el.name || null,
        label: clean(el.labels?.[0]?.textContent || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.textContent, 60),
      })),
    }));
    const tables = Array.from(doc.querySelectorAll('table')).filter(notUi).slice(0, 5).map((t) => {
      const rows = Array.from(t.querySelectorAll('tr')).slice(0, 8).map((tr) =>
        Array.from(tr.querySelectorAll('th,td')).map((c) => clean(c.innerText || c.textContent, 60)),
      );
      return { rows, totalRows: t.querySelectorAll('tr').length };
    });
    const lists = Array.from(doc.querySelectorAll('ul,ol')).filter(notUi).slice(0, 5).map((l) => {
      const items = Array.from(l.children).filter((c) => c.tagName === 'LI');
      return {
        tag: l.tagName.toLowerCase(),
        totalItems: items.length,
        samples: items.slice(0, 5).map((li) => clean(li.innerText || li.textContent, 80)),
      };
    });
    const links = Array.from(doc.querySelectorAll('a[href]')).filter(notUi).slice(0, 20).map((a) => ({
      text: clean(a.innerText || a.textContent, 60),
      href: (a.getAttribute('href') || '').slice(0, 160),
    }));
    return {
      url: location.href,
      title: document.title,
      mode: 'structured',
      headings,
      forms,
      tables,
      lists,
      links,
      ...(echoedFrame ? { frame: echoedFrame } : {}),
    };
  }
  const lightText = (doc.body?.innerText || '').trim();
  const shadowText = collectShadowText(doc.body);
  const combined = shadowText ? (lightText ? `${lightText}\n${shadowText}` : shadowText) : lightText;
  const fullText = combined.replace(/\n{3,}/g, '\n\n').trim();
  const offset = Math.max(0, Number(start) || 0);
  const limit = Math.min(60000, Math.max(200, Number(maxChars) || 20000));
  const slice = fullText.slice(offset, offset + limit);
  const complete = offset + slice.length >= fullText.length;
  const out = {
    url: location.href,
    title: document.title,
    text: slice,
    complete,
    totalLength: fullText.length,
  };
  if (!complete) out.nextStart = offset + slice.length;
  if (echoedFrame) out.frame = echoedFrame;
  return out;
}

function pageHasElement(selector) {
  if (!selector) return false;
  if (selector.startsWith('@e')) return Boolean(window.__tabbeamRefs?.get(selector)?.isConnected);
  const getShadowRoot = (el) => {
    if (!el || el.nodeType !== 1) return null;
    if (el.shadowRoot) return el.shadowRoot;
    try {
      if (typeof chrome !== 'undefined' && chrome.dom && typeof chrome.dom.openOrClosedShadowRoot === 'function') {
        return chrome.dom.openOrClosedShadowRoot(el) || null;
      }
    } catch {}
    return null;
  };
  const findDeep = (rootNode, sel) => {
    if (!rootNode || !sel) return null;
    if (sel.includes('>>>')) {
      const parts = sel.split('>>>').map((s) => s.trim()).filter(Boolean);
      let cur = rootNode;
      for (const part of parts) {
        cur = findDeep(getShadowRoot(cur) || cur, part);
        if (!cur) return null;
      }
      return cur;
    }
    if (typeof rootNode.querySelector === 'function') {
      try {
        const direct = rootNode.querySelector(sel);
        if (direct) return direct;
      } catch {}
    }
    const queue = [];
    const rootSr = getShadowRoot(rootNode);
    if (rootSr) queue.push(rootSr);
    if (typeof rootNode.querySelectorAll === 'function') {
      const all = rootNode.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) {
        const sr = getShadowRoot(all[i]);
        if (sr) queue.push(sr);
      }
    }
    for (let i = 0; i < queue.length; i++) {
      const sr = queue[i];
      try {
        const hit = sr.querySelector(sel);
        if (hit) return hit;
      } catch {}
      const nested = sr.querySelectorAll('*');
      for (let j = 0; j < nested.length; j++) {
        const sr2 = getShadowRoot(nested[j]);
        if (sr2) queue.push(sr2);
      }
    }
    return null;
  };
  return Boolean(findDeep(document, selector));
}

function pageResolveIframeHint(selector) {
  const str = String(selector || '').trim();
  if (str.includes('>>>')) {
    const parts = str.split('>>>').map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) {
      return { src: '', resolvedSrc: '', innerSelector: parts[parts.length - 1] };
    }
  }
  const m = /^(\S+)\s+(.+)$/.exec(str);
  if (!m) return null;
  const fr = document.querySelector(m[1]);
  if (!fr || fr.tagName !== 'IFRAME') return null;
  const rest = m[2].trim();
  const tokens = rest.split(/\s+/);
  return {
    src: fr.getAttribute('src') || '',
    resolvedSrc: fr.src || '',
    innerSelector: rest,
    leafSelector: tokens.length > 1 ? tokens[tokens.length - 1] : null,
  };
}

function pageResolveClick(selector, options = {}) {
  const getShadowRoot = (el) => {
    if (!el || el.nodeType !== 1) return null;
    if (el.shadowRoot) return el.shadowRoot;
    try {
      if (typeof chrome !== 'undefined' && chrome.dom && typeof chrome.dom.openOrClosedShadowRoot === 'function') {
        return chrome.dom.openOrClosedShadowRoot(el) || null;
      }
    } catch {}
    return null;
  };
  const findDeep = (rootNode, sel) => {
    if (!rootNode || !sel) return null;
    if (sel.includes('>>>')) {
      const parts = sel.split('>>>').map((s) => s.trim()).filter(Boolean);
      let cur = rootNode;
      for (const part of parts) {
        cur = findDeep(getShadowRoot(cur) || cur, part);
        if (!cur) return null;
      }
      return cur;
    }
    if (typeof rootNode.querySelector === 'function') {
      try {
        const direct = rootNode.querySelector(sel);
        if (direct) return direct;
      } catch {}
    }
    const queue = [];
    const rootSr = getShadowRoot(rootNode);
    if (rootSr) queue.push(rootSr);
    if (typeof rootNode.querySelectorAll === 'function') {
      const all = rootNode.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) {
        const sr = getShadowRoot(all[i]);
        if (sr) queue.push(sr);
      }
    }
    for (let i = 0; i < queue.length; i++) {
      const sr = queue[i];
      try {
        const hit = sr.querySelector(sel);
        if (hit) return hit;
      } catch {}
      const nested = sr.querySelectorAll('*');
      for (let j = 0; j < nested.length; j++) {
        const sr2 = getShadowRoot(nested[j]);
        if (sr2) queue.push(sr2);
      }
    }
    return null;
  };
  const describeEl = (node) => {
    if (!node || node.nodeType !== 1) return 'overlay';
    const tag = node.tagName.toLowerCase();
    const id = node.id ? `#${node.id}` : '';
    const cls = typeof node.className === 'string'
      ? node.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).map((c) => `.${c}`).join('')
      : '';
    return `${tag}${id}${cls}`;
  };

  const el = selector.startsWith('@e')
    ? window.__tabbeamRefs?.get(selector)
    : findDeep(document, selector);
  if (!el) return { success: false, notFound: true, error: `Element not found: ${selector}` };
  if (!el.isConnected) return { success: false, error: `Stale ref (element detached from DOM): ${selector}; re-run snapshot` };

  const force = Boolean(options?.force);
  const win = el.ownerDocument?.defaultView || window;
  if (!force) {
    if (el.disabled === true || el.getAttribute?.('aria-disabled') === 'true') {
      return { success: false, blocked: 'disabled', error: `Element is disabled: ${selector}` };
    }
    if (typeof win.getComputedStyle === 'function') {
      const cs = win.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) {
        return { success: false, blocked: 'hidden', error: `Element is not visible: ${selector}` };
      }
    }
    if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) {
      return { success: false, blocked: 'hidden', error: `Element is not visible: ${selector}` };
    }
  }

  const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
  if (!rect || rect.top < 0 || rect.bottom > (win.innerHeight || 0) || rect.left < 0 || rect.right > (win.innerWidth || 0)) {
    el.scrollIntoView?.({ block: 'center', inline: 'center' });
  }

  if (!force && typeof el.getBoundingClientRect === 'function') {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) {
      return { success: false, blocked: 'hidden', error: `Element has zero size: ${selector}` };
    }
    const doc = el.ownerDocument || document;
    if (typeof doc.elementFromPoint === 'function') {
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      let hit = doc.elementFromPoint(cx, cy);
      let guard = 0;
      while (hit && guard++ < 12) {
        if (hit.closest?.('[data-tabbeam-ui]')) {
          hit = null;
          break;
        }
        if (hit === el || el.contains?.(hit) || (hit.tagName === 'LABEL' && hit.control === el)) {
          hit = null;
          break;
        }
        const sr = getShadowRoot(hit);
        if (sr && typeof sr.elementFromPoint === 'function') {
          const inner = sr.elementFromPoint(cx, cy);
          if (inner && inner !== hit) {
            hit = inner;
            continue;
          }
        }
        break;
      }
      if (hit) {
        const coveredBy = describeEl(hit);
        return {
          success: false,
          blocked: 'occluded',
          coveredBy,
          error: `Element ${selector} is covered by ${coveredBy}; dismiss the overlay or pass force: true`,
        };
      }
    }
  }

  el.click();
  return {
    success: true,
    tag: el.tagName.toLowerCase(),
    text: (el.textContent || (el.type === 'password' ? '' : el.value) || '').replace(/\s+/g, ' ').trim().slice(0, 100),
  };
}

function pageResolveFill(selector, value) {
  const getShadowRoot = (el) => {
    if (!el || el.nodeType !== 1) return null;
    if (el.shadowRoot) return el.shadowRoot;
    try {
      if (typeof chrome !== 'undefined' && chrome.dom && typeof chrome.dom.openOrClosedShadowRoot === 'function') {
        return chrome.dom.openOrClosedShadowRoot(el) || null;
      }
    } catch {}
    return null;
  };
  const findDeep = (rootNode, sel) => {
    if (!rootNode || !sel) return null;
    if (sel.includes('>>>')) {
      const parts = sel.split('>>>').map((s) => s.trim()).filter(Boolean);
      let cur = rootNode;
      for (const part of parts) {
        cur = findDeep(getShadowRoot(cur) || cur, part);
        if (!cur) return null;
      }
      return cur;
    }
    if (typeof rootNode.querySelector === 'function') {
      try {
        const direct = rootNode.querySelector(sel);
        if (direct) return direct;
      } catch {}
    }
    const queue = [];
    const rootSr = getShadowRoot(rootNode);
    if (rootSr) queue.push(rootSr);
    if (typeof rootNode.querySelectorAll === 'function') {
      const all = rootNode.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) {
        const sr = getShadowRoot(all[i]);
        if (sr) queue.push(sr);
      }
    }
    for (let i = 0; i < queue.length; i++) {
      const sr = queue[i];
      try {
        const hit = sr.querySelector(sel);
        if (hit) return hit;
      } catch {}
      const nested = sr.querySelectorAll('*');
      for (let j = 0; j < nested.length; j++) {
        const sr2 = getShadowRoot(nested[j]);
        if (sr2) queue.push(sr2);
      }
    }
    return null;
  };

  const el = selector.startsWith('@e')
    ? window.__tabbeamRefs?.get(selector)
    : findDeep(document, selector);
  if (!el) return { success: false, notFound: true, error: `Element not found: ${selector}` };
  if (!el.isConnected) return { success: false, error: `Stale ref (element detached from DOM): ${selector}; re-run snapshot` };
  el.focus();
  const win = el.ownerDocument?.defaultView || window;
  if (el.isContentEditable) {
    el.innerText = value;
    el.dispatchEvent(new win.InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }));
    el.dispatchEvent(new win.Event('change', { bubbles: true }));
    return { success: true, tag: el.tagName.toLowerCase(), mode: 'contenteditable' };
  }
  if (el.tagName === 'SELECT') {
    const options = Array.from(el.options || []);
    const lower = value.toLowerCase();
    const matched =
      options.find((opt) => opt.value === value) ||
      options.find((opt) => (opt.textContent || '').trim() === value || opt.label === value) ||
      options.find((opt) => opt.value.toLowerCase() === lower || (opt.textContent || '').trim().toLowerCase() === lower);
    if (!matched) {
      return { success: false, error: `No matching option "${value}" for select ${selector}` };
    }
    const setter = Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype, 'value')?.set;
    if (setter) setter.call(el, matched.value);
    else el.value = matched.value;
    matched.selected = true;
    el.dispatchEvent(new win.Event('input', { bubbles: true }));
    el.dispatchEvent(new win.Event('change', { bubbles: true }));
    return { success: true, tag: 'select', mode: 'select', value: matched.value };
  }
  const proto = el.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new win.Event('input', { bubbles: true }));
  el.dispatchEvent(new win.Event('change', { bubbles: true }));
  return { success: true, tag: el.tagName.toLowerCase(), mode: 'value' };
}

function pagePrepareTypeFocus(selector, clearFirst = true) {
  const getShadowRoot = (el) => {
    if (!el || el.nodeType !== 1) return null;
    if (el.shadowRoot) return el.shadowRoot;
    try {
      if (typeof chrome !== 'undefined' && chrome.dom && typeof chrome.dom.openOrClosedShadowRoot === 'function') {
        return chrome.dom.openOrClosedShadowRoot(el) || null;
      }
    } catch {}
    return null;
  };
  const findDeep = (rootNode, sel) => {
    if (!rootNode || !sel) return null;
    if (typeof rootNode.querySelector === 'function') {
      try {
        const direct = rootNode.querySelector(sel);
        if (direct) return direct;
      } catch {}
    }
    const queue = [];
    const rootSr = getShadowRoot(rootNode);
    if (rootSr) queue.push(rootSr);
    if (typeof rootNode.querySelectorAll === 'function') {
      const all = rootNode.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) {
        const sr = getShadowRoot(all[i]);
        if (sr) queue.push(sr);
      }
    }
    for (let i = 0; i < queue.length; i++) {
      const sr = queue[i];
      try {
        const hit = sr.querySelector(sel);
        if (hit) return hit;
      } catch {}
      const nested = sr.querySelectorAll('*');
      for (let j = 0; j < nested.length; j++) {
        const sr2 = getShadowRoot(nested[j]);
        if (sr2) queue.push(sr2);
      }
    }
    return null;
  };
  const el = selector.startsWith('@e')
    ? window.__tabbeamRefs?.get(selector)
    : findDeep(document, selector);
  if (!el) return { success: false, notFound: true, error: `Element not found: ${selector}` };
  if (!el.isConnected) return { success: false, error: `Stale ref (element detached from DOM): ${selector}; re-run snapshot` };
  const win = el.ownerDocument?.defaultView || window;
  const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
  if (!rect || rect.top < 0 || rect.bottom > (win.innerHeight || 0) || rect.left < 0 || rect.right > (win.innerWidth || 0)) {
    el.scrollIntoView?.({ block: 'center', inline: 'center' });
  }
  el.focus();
  if (clearFirst) {
    if (el.isContentEditable) {
      el.innerText = '';
      el.dispatchEvent(new win.Event('input', { bubbles: true }));
    } else if (el.tagName === 'SELECT') {
      // Selects are value controls. They cannot receive text input events, and
      // invoking the HTMLInputElement setter on one throws an illegal receiver.
      return { success: true, tag: 'select', mode: 'select' };
    } else if ('value' in el) {
      const proto = el.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, '');
      else el.value = '';
      el.dispatchEvent(new win.Event('input', { bubbles: true }));
    }
  }
  const supported = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable;
  if (!supported) return { success: false, error: `Unsupported fill target <${String(el.tagName || 'unknown').toLowerCase()}>` };
  return { success: true, tag: el.tagName.toLowerCase(), mode: el.tagName === 'SELECT' ? 'select' : undefined };
}

function pageFillFormLocal(fields, stopOnError = true) {
  const getShadowRoot = (el) => {
    if (!el || el.nodeType !== 1) return null;
    if (el.shadowRoot) return el.shadowRoot;
    try {
      if (typeof chrome !== 'undefined' && chrome.dom && typeof chrome.dom.openOrClosedShadowRoot === 'function') {
        return chrome.dom.openOrClosedShadowRoot(el) || null;
      }
    } catch {}
    return null;
  };
  const findDeep = (rootNode, sel) => {
    if (!rootNode || !sel) return null;
    if (sel.includes('>>>')) {
      const parts = sel.split('>>>').map((s) => s.trim()).filter(Boolean);
      let cur = rootNode;
      for (const part of parts) {
        cur = findDeep(getShadowRoot(cur) || cur, part);
        if (!cur) return null;
      }
      return cur;
    }
    if (typeof rootNode.querySelector === 'function') {
      try {
        const direct = rootNode.querySelector(sel);
        if (direct) return direct;
      } catch {}
    }
    const queue = [];
    const rootSr = getShadowRoot(rootNode);
    if (rootSr) queue.push(rootSr);
    if (typeof rootNode.querySelectorAll === 'function') {
      const all = rootNode.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) {
        const sr = getShadowRoot(all[i]);
        if (sr) queue.push(sr);
      }
    }
    for (let i = 0; i < queue.length; i++) {
      const sr = queue[i];
      try {
        const hit = sr.querySelector(sel);
        if (hit) return hit;
      } catch {}
      const nested = sr.querySelectorAll('*');
      for (let j = 0; j < nested.length; j++) {
        const sr2 = getShadowRoot(nested[j]);
        if (sr2) queue.push(sr2);
      }
    }
    return null;
  };

  const results = [];
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    const sel = String(f.selector || '');
    const val = String(f.value ?? '');
    const el = sel.startsWith('@e') ? window.__tabbeamRefs?.get(sel) : findDeep(document, sel);
    if (!el) {
      const err = { index: i, selector: sel, ok: false, notFound: true, error: `Element not found: ${sel}` };
      results.push(err);
      if (stopOnError) return { ok: false, results, failed: err };
      continue;
    }
    if (!el.isConnected) {
      const err = { index: i, selector: sel, ok: false, error: `Stale ref (element detached from DOM): ${sel}` };
      results.push(err);
      if (stopOnError) return { ok: false, results, failed: err };
      continue;
    }
    const win = el.ownerDocument?.defaultView || window;
    el.focus();
    if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
      const wantChecked = val === 'true' || val === '1' || val === 'on' || val === el.value;
      if (el.type === 'radio' || el.checked !== wantChecked) el.click();
      results.push({ index: i, selector: sel, ok: true, tag: 'input', mode: el.type });
      continue;
    }
    if (el.isContentEditable) {
      el.innerText = val;
      el.dispatchEvent(new win.InputEvent('input', { bubbles: true, data: val, inputType: 'insertText' }));
      el.dispatchEvent(new win.Event('change', { bubbles: true }));
      results.push({ index: i, selector: sel, ok: true, tag: el.tagName.toLowerCase(), mode: 'contenteditable' });
      continue;
    }
    if (el.tagName === 'SELECT') {
      const options = Array.from(el.options || []);
      const lower = val.toLowerCase();
      const matched =
        options.find((opt) => opt.value === val) ||
        options.find((opt) => (opt.textContent || '').trim() === val || opt.label === val) ||
        options.find((opt) => opt.value.toLowerCase() === lower || (opt.textContent || '').trim().toLowerCase() === lower);
      if (!matched) {
        const err = { index: i, selector: sel, ok: false, error: `No matching option "${val}" for select ${sel}` };
        results.push(err);
        if (stopOnError) return { ok: false, results, failed: err };
        continue;
      }
      const setter = Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype, 'value')?.set;
      if (setter) setter.call(el, matched.value);
      else el.value = matched.value;
      matched.selected = true;
      el.dispatchEvent(new win.Event('input', { bubbles: true }));
      el.dispatchEvent(new win.Event('change', { bubbles: true }));
      results.push({ index: i, selector: sel, ok: true, tag: 'select', mode: 'select', value: matched.value });
      continue;
    }
    if (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA') {
      const err = { index: i, selector: sel, ok: false, error: `Unsupported fill target <${String(el.tagName || 'unknown').toLowerCase()}>` };
      results.push(err);
      if (stopOnError) return { ok: false, results, failed: err };
      continue;
    }
    const proto = el.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, val);
    else el.value = val;
    el.dispatchEvent(new win.Event('input', { bubbles: true }));
    el.dispatchEvent(new win.Event('change', { bubbles: true }));
    results.push({ index: i, selector: sel, ok: true, tag: el.tagName.toLowerCase(), mode: 'value' });
  }
  const failed = results.find((r) => !r.ok) || null;
  return { ok: !failed, results, ...(failed ? { failed } : {}) };
}

function pageLocateRect(selector) {
  const getShadowRoot = (el) => {
    if (!el || el.nodeType !== 1) return null;
    if (el.shadowRoot) return el.shadowRoot;
    try {
      if (typeof chrome !== 'undefined' && chrome.dom && typeof chrome.dom.openOrClosedShadowRoot === 'function') {
        return chrome.dom.openOrClosedShadowRoot(el) || null;
      }
    } catch {}
    return null;
  };
  const findDeep = (rootNode, sel) => {
    if (!rootNode || !sel) return null;
    if (sel.includes('>>>')) {
      const parts = sel.split('>>>').map((s) => s.trim()).filter(Boolean);
      let cur = rootNode;
      for (const part of parts) {
        cur = findDeep(getShadowRoot(cur) || cur, part);
        if (!cur) return null;
      }
      return cur;
    }
    if (typeof rootNode.querySelector === 'function') {
      try {
        const direct = rootNode.querySelector(sel);
        if (direct) return direct;
      } catch {}
    }
    const queue = [];
    const rootSr = getShadowRoot(rootNode);
    if (rootSr) queue.push(rootSr);
    if (typeof rootNode.querySelectorAll === 'function') {
      const all = rootNode.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) {
        const sr = getShadowRoot(all[i]);
        if (sr) queue.push(sr);
      }
    }
    for (let i = 0; i < queue.length; i++) {
      const sr = queue[i];
      try {
        const hit = sr.querySelector(sel);
        if (hit) return hit;
      } catch {}
      const nested = sr.querySelectorAll('*');
      for (let j = 0; j < nested.length; j++) {
        const sr2 = getShadowRoot(nested[j]);
        if (sr2) queue.push(sr2);
      }
    }
    return null;
  };
  const el = selector.startsWith('@e')
    ? window.__tabbeamRefs?.get(selector)
    : findDeep(document, selector);
  if (!el || !el.isConnected) return { found: false };
  const preRect = el.getBoundingClientRect();
  const viewportH = window.innerHeight || 0;
  const viewportW = window.innerWidth || 0;
  // Keep nearby content and page headers stable. `nearest` only nudges the
  // smallest scroll container when a target is genuinely outside the view.
  const margin = 28;
  if (preRect.top < -margin || preRect.bottom > viewportH + margin || preRect.left < -margin || preRect.right > viewportW + margin) {
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  const r = el.getBoundingClientRect();
  let offsetX = 0;
  let offsetY = 0;
  try {
    let win = el.ownerDocument?.defaultView || window;
    while (win && win !== window.top && win.frameElement) {
      const fr = win.frameElement.getBoundingClientRect();
      offsetX += fr.left;
      offsetY += fr.top;
      win = win.parent;
    }
  } catch {}
  return {
    found: true,
    x: offsetX + r.left + r.width / 2,
    y: offsetY + r.top + r.height / 2,
    width: r.width,
    height: r.height,
    tag: el.tagName.toLowerCase(),
    text: (el.innerText || (el.type === 'password' ? '' : el.value) || '').trim().slice(0, 80),
  };
}

function resolveCursorConfig(args, sessionName) {
  const c = args?.cursor;
  if (c === false) return null;
  if (c === true || (c && typeof c === 'object')) {
    const id = String((typeof c === 'object' && c.id) || sessionName || 'default');
    const label = (typeof c === 'object' && c.label !== undefined) ? String(c.label) : id;
    const color = (typeof c === 'object' && c.color) ? String(c.color) : null;
    const sound = (typeof c === 'object' && c.sound !== undefined) ? Boolean(c.sound) : aiCursorSoundEnabled;
    return { id, label, color, sound };
  }
  if (!aiCursorEnabled) return null;
  const id = String(sessionName || 'default');
  return { id, label: id, color: null, sound: aiCursorSoundEnabled };
}

function pageRenderAiCursor(opts) {
  if (typeof document === 'undefined' || document.hidden) return { skipped: 'hidden' };
  const key = String(opts?.id || 'default');
  const palette = ['#0D99FF', '#F24E1E', '#A259FF', '#0ACF83', '#E8467C', '#FF8A00', '#00B5CE', '#14AE5C'];
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0;
  const color = opts?.color || palette[(hash >>> 0) % palette.length];

  let tx = Number(opts?.x);
  let ty = Number(opts?.y);
  let targetBox = null;
  if ((!Number.isFinite(tx) || !Number.isFinite(ty)) && opts?.selector) {
    const sel = String(opts.selector);
    const getShadowRoot = (el) => {
      if (!el || el.nodeType !== 1) return null;
      if (el.shadowRoot) return el.shadowRoot;
      try {
        if (typeof chrome !== 'undefined' && chrome.dom && typeof chrome.dom.openOrClosedShadowRoot === 'function') {
          return chrome.dom.openOrClosedShadowRoot(el) || null;
        }
      } catch {}
      return null;
    };
    const findDeep = (rootNode, s) => {
      if (!rootNode || !s) return null;
      if (typeof rootNode.querySelector === 'function') {
        try {
          const direct = rootNode.querySelector(s);
          if (direct) return direct;
        } catch {}
      }
      const queue = [];
      const all = typeof rootNode.querySelectorAll === 'function' ? rootNode.querySelectorAll('*') : [];
      for (let i = 0; i < all.length; i++) {
        const sr = getShadowRoot(all[i]);
        if (sr) queue.push(sr);
      }
      for (let i = 0; i < queue.length; i++) {
        const sr = queue[i];
        try {
          const hit = sr.querySelector(s);
          if (hit) return hit;
        } catch {}
        const nested = sr.querySelectorAll('*');
        for (let j = 0; j < nested.length; j++) {
          const sr2 = getShadowRoot(nested[j]);
          if (sr2) queue.push(sr2);
        }
      }
      return null;
    };
    const targetEl = sel.startsWith('@e') ? window.__tabbeamRefs?.get(sel) : findDeep(document, sel);
    if (targetEl && typeof targetEl.getBoundingClientRect === 'function') {
      const r = targetEl.getBoundingClientRect();
      if (r.width > 0 || r.height > 0) {
        tx = r.left + r.width / 2;
        ty = r.top + r.height / 2;
        targetBox = { left: r.left, top: r.top, width: r.width, height: r.height };
      }
    }
  }
  if (!Number.isFinite(tx) || !Number.isFinite(ty)) return { skipped: 'no_coords' };
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;
  const targetX = Math.round(tx);
  const targetY = Math.round(ty);

  if (!window.__tabbeamCursors) window.__tabbeamCursors = new Map();
  // Keep labels readable when several sessions converge on one control. The
  // offsets are deliberately small so the pointer still clearly belongs to
  // its highlighted target and never leaves the viewport.
  const offsets = [[0, 0], [0, -26], [0, 26], [-34, 0], [34, 0], [-26, -22], [26, -22], [-26, 22], [26, 22]];
  const occupied = [...window.__tabbeamCursors.values()]
    .filter((cursor) => cursor?.root?.isConnected)
    .map((cursor) => [cursor.lastX, cursor.lastY]);
  const placed = offsets.find(([ox, oy]) => {
    const x = Math.max(12, Math.min(vw - 12, targetX + ox));
    const y = Math.max(12, Math.min(vh - 12, targetY + oy));
    return occupied.every(([px, py]) => Math.hypot(x - px, y - py) > 28);
  }) || [0, 0];
  tx = Math.max(12, Math.min(vw - 12, targetX + placed[0]));
  ty = Math.max(12, Math.min(vh - 12, targetY + placed[1]));
  const mount = document.documentElement || document.body;
  if (!mount) return { skipped: 'no_mount' };

  let entry = window.__tabbeamCursors.get(key);
  if (!entry || !entry.root?.isConnected) {
    const root = document.createElement('div');
    root.setAttribute('data-tabbeam-ui', '1');
    root.setAttribute('data-tabbeam-cursor-id', key);
    root.style.position = 'fixed';
    root.style.left = '-5px';
    root.style.top = '-4px';
    root.style.zIndex = '2147483647';
    root.style.pointerEvents = 'none';
    root.style.userSelect = 'none';
    root.style.willChange = 'transform, opacity';
    root.style.display = 'flex';
    root.style.alignItems = 'flex-start';
    root.style.gap = '2px';

    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('width', '22');
    svg.setAttribute('height', '22');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.style.display = 'block';
    svg.style.filter = 'drop-shadow(0 1.5px 3px rgba(0,0,0,0.28))';
    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', 'M4.6 3.9 C4.2 3.1 4.9 2.4 5.7 2.8 L20.6 9.4 C21.5 9.8 21.4 11.1 20.4 11.3 L13.9 12.9 C13.4 13 13 13.4 12.9 13.9 L11.3 20.4 C11.1 21.4 9.8 21.5 9.4 20.6 Z');
    path.setAttribute('fill', color);
    path.setAttribute('stroke', '#ffffff');
    path.setAttribute('stroke-width', '1.6');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);

    const pill = document.createElement('span');
    pill.style.marginTop = '14px';
    pill.style.padding = '2px 8px';
    pill.style.borderRadius = '999px';
    pill.style.background = color;
    pill.style.color = '#ffffff';
    pill.style.fontFamily = '-apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif';
    pill.style.fontSize = '11px';
    pill.style.fontWeight = '600';
    pill.style.lineHeight = '1.25';
    pill.style.letterSpacing = '0.01em';
    pill.style.whiteSpace = 'nowrap';
    pill.style.boxShadow = '0 2px 8px rgba(0,0,0,0.22)';

    root.appendChild(svg);
    root.appendChild(pill);
    mount.appendChild(root);
    entry = { root, pill, lastX: tx, lastY: ty, timer: null, fadeAnim: null, color };
    window.__tabbeamCursors.set(key, entry);
    root.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
  }

  const roleLabel = String(opts?.label || key).split(' · ')[0].trim().slice(0, 14);
  const actionLabel = opts?.actionLabel ? String(opts.actionLabel).replace(/\.\.\.$/, '').slice(0, 12) : '';
  const labelText = [roleLabel, actionLabel].filter(Boolean).join(' · ').slice(0, 27);
  entry.pill.textContent = labelText || key;
  entry.root.style.opacity = '1';
  if (entry.fadeAnim) {
    try { entry.fadeAnim.cancel(); } catch {}
    entry.fadeAnim = null;
  }

  const prevX = entry.lastX;
  const prevY = entry.lastY;
  entry.lastX = tx;
  entry.lastY = ty;
  if (typeof entry.root.animate === 'function' && (prevX !== tx || prevY !== ty)) {
    const midX = Math.round((prevX + tx) / 2 + (ty - prevY) * 0.06);
    const midY = Math.round((prevY + ty) / 2 - (tx - prevX) * 0.04);
    entry.root.animate(
      [
        { transform: `translate3d(${prevX}px, ${prevY}px, 0)` },
        { transform: `translate3d(${midX}px, ${midY}px, 0)`, offset: 0.55 },
        { transform: `translate3d(${tx}px, ${ty}px, 0)` },
      ],
      { duration: 210, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' },
    );
  }
  entry.root.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;

  // A tiny fading trail communicates motion without leaving page content or
  // competing with another session's pointer.
  if (prevX !== tx || prevY !== ty) {
    const trail = document.createElement('span');
    trail.setAttribute('data-tabbeam-ui', '1');
    trail.style.position = 'fixed';
    trail.style.left = `${tx - 3}px`;
    trail.style.top = `${ty - 3}px`;
    trail.style.width = '6px';
    trail.style.height = '6px';
    trail.style.borderRadius = '50%';
    trail.style.background = entry.color;
    trail.style.opacity = '0.42';
    trail.style.pointerEvents = 'none';
    trail.style.zIndex = '2147483644';
    mount.appendChild(trail);
    const trailAnim = typeof trail.animate === 'function'
      ? trail.animate([{ transform: 'scale(1)', opacity: 0.42 }, { transform: 'scale(0.2)', opacity: 0 }], { duration: 360, easing: 'ease-out', fill: 'forwards' })
      : null;
    const removeTrail = () => trail.remove();
    if (trailAnim) { trailAnim.onfinish = removeTrail; trailAnim.oncancel = removeTrail; }
    else setTimeout(removeTrail, 380);
  }

  if (targetBox && targetBox.width > 0 && targetBox.height > 0) {
    const box = document.createElement('div');
    box.setAttribute('data-tabbeam-ui', '1');
    box.style.position = 'fixed';
    box.style.left = `${Math.max(0, Math.round(targetBox.left) - 2)}px`;
    box.style.top = `${Math.max(0, Math.round(targetBox.top) - 2)}px`;
    box.style.width = `${Math.round(targetBox.width) + 4}px`;
    box.style.height = `${Math.round(targetBox.height) + 4}px`;
    box.style.borderRadius = '5px';
    box.style.border = `1.5px solid ${entry.color}`;
    box.style.background = `${entry.color}14`;
    box.style.pointerEvents = 'none';
    box.style.userSelect = 'none';
    box.style.zIndex = '2147483645';
    mount.appendChild(box);
    if (typeof box.animate === 'function') {
      const bAnim = box.animate([{ opacity: 0.9 }, { opacity: 0 }], { duration: 420, easing: 'ease-out', fill: 'forwards' });
      const cleanup = () => box.remove();
      bAnim.onfinish = cleanup;
      bAnim.oncancel = cleanup;
      setTimeout(cleanup, 600);
    } else {
      setTimeout(() => box.remove(), 420);
    }
  }

  if (opts?.ripple) {
    const ripple = document.createElement('div');
    ripple.setAttribute('data-tabbeam-ui', '1');
    ripple.style.position = 'fixed';
    ripple.style.left = `${tx - 12}px`;
    ripple.style.top = `${ty - 12}px`;
    ripple.style.width = '24px';
    ripple.style.height = '24px';
    ripple.style.borderRadius = '999px';
    ripple.style.border = `2px solid ${entry.color}`;
    ripple.style.pointerEvents = 'none';
    ripple.style.userSelect = 'none';
    ripple.style.zIndex = '2147483646';
    mount.appendChild(ripple);
    if (typeof ripple.animate === 'function') {
      const anim = ripple.animate(
        [
          { transform: 'scale(0.3)', opacity: 0.85 },
          { transform: 'scale(1.8)', opacity: 0 },
        ],
        { duration: 360, easing: 'ease-out', fill: 'forwards' },
      );
      const cleanup = () => ripple.remove();
      anim.onfinish = cleanup;
      anim.oncancel = cleanup;
      setTimeout(cleanup, 520);
    } else {
      setTimeout(() => ripple.remove(), 360);
    }
  }

  if (opts?.actionLabel && !opts.ripple && typeof entry.root.animate === 'function') {
    entry.root.animate(
      [{ transform: `translate3d(${tx}px, ${ty}px, 0) scale(1)` }, { transform: `translate3d(${tx}px, ${ty}px, 0) scale(1.08)` }, { transform: `translate3d(${tx}px, ${ty}px, 0) scale(1)` }],
      { duration: 260, easing: 'ease-out' },
    );
  }

  if (opts?.sound) {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        if (!window.__tabbeamAudioCtx) window.__tabbeamAudioCtx = new AC();
        const ctx = window.__tabbeamAudioCtx;
        if (ctx.state === 'suspended') ctx.resume().catch(() => {});
        if (ctx.state === 'running') {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          const now = ctx.currentTime;
          const isClick = Boolean(opts?.ripple);
          osc.type = isClick ? 'triangle' : 'sine';
          osc.frequency.setValueAtTime(isClick ? 720 : 940, now);
          osc.frequency.exponentialRampToValueAtTime(isClick ? 420 : 680, now + 0.038);
          gain.gain.setValueAtTime(0.032, now);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.04);
          if (typeof ctx.createStereoPanner === 'function') {
            const pan = ctx.createStereoPanner();
            pan.pan.value = Math.max(-0.85, Math.min(0.85, (tx / Math.max(1, vw)) * 2 - 1));
            osc.connect(gain);
            gain.connect(pan);
            pan.connect(ctx.destination);
          } else {
            osc.connect(gain);
            gain.connect(ctx.destination);
          }
          osc.start(now);
          osc.stop(now + 0.045);
        }
      }
    } catch {}
  }

  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    const removeSelf = () => {
      entry.root.remove();
      if (window.__tabbeamCursors?.get(key) === entry) {
        window.__tabbeamCursors.delete(key);
      }
    };
    if (typeof entry.root.animate === 'function') {
      const fade = entry.root.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, fill: 'forwards' });
      entry.fadeAnim = fade;
      fade.onfinish = () => {
        if (entry.fadeAnim === fade) {
          entry.fadeAnim = null;
          removeSelf();
        }
      };
      fade.oncancel = () => {
        if (entry.fadeAnim === fade) entry.fadeAnim = null;
      };
    } else {
      removeSelf();
    }
  }, 1800);

  return { rendered: true, id: key, color: entry.color, x: tx, y: ty, count: window.__tabbeamCursors.size };
}

function pageCheckWaitOnce(args) {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const getShadowRoot = (el) => {
    if (!el || el.nodeType !== 1) return null;
    if (el.shadowRoot) return el.shadowRoot;
    try {
      if (typeof chrome !== 'undefined' && chrome.dom && typeof chrome.dom.openOrClosedShadowRoot === 'function') {
        return chrome.dom.openOrClosedShadowRoot(el) || null;
      }
    } catch {}
    return null;
  };
  const findDeep = (rootNode, sel) => {
    if (!rootNode || !sel) return null;
    if (sel.includes('>>>')) {
      const parts = sel.split('>>>').map((s) => s.trim()).filter(Boolean);
      let cur = rootNode;
      for (const part of parts) {
        cur = findDeep(getShadowRoot(cur) || cur, part);
        if (!cur) return null;
      }
      return cur;
    }
    if (typeof rootNode.querySelector === 'function') {
      try {
        const direct = rootNode.querySelector(sel);
        if (direct) return direct;
      } catch {}
    }
    const queue = [];
    const rootSr = getShadowRoot(rootNode);
    if (rootSr) queue.push(rootSr);
    if (typeof rootNode.querySelectorAll === 'function') {
      const all = rootNode.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) {
        const sr = getShadowRoot(all[i]);
        if (sr) queue.push(sr);
      }
    }
    for (let i = 0; i < queue.length; i++) {
      const sr = queue[i];
      try {
        const hit = sr.querySelector(sel);
        if (hit) return hit;
      } catch {}
      const nested = sr.querySelectorAll('*');
      for (let j = 0; j < nested.length; j++) {
        const sr2 = getShadowRoot(nested[j]);
        if (sr2) queue.push(sr2);
      }
    }
    return null;
  };
  const collectShadowText = (rootNode) => {
    if (!rootNode) return '';
    const chunks = [];
    const queue = [];
    const rootSr = getShadowRoot(rootNode);
    if (rootSr) queue.push(rootSr);
    if (typeof rootNode.querySelectorAll === 'function') {
      const all = rootNode.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) {
        const sr = getShadowRoot(all[i]);
        if (sr) queue.push(sr);
      }
    }
    for (let i = 0; i < queue.length; i++) {
      const sr = queue[i];
      for (const ch of sr.children || []) {
        if (ch.tagName === 'STYLE' || ch.tagName === 'SCRIPT') continue;
        const t = (ch.innerText ?? ch.textContent ?? '').trim();
        if (t) chunks.push(t);
      }
      const nested = sr.querySelectorAll('*');
      for (let j = 0; j < nested.length; j++) {
        const sr2 = getShadowRoot(nested[j]);
        if (sr2) queue.push(sr2);
      }
    }
    return chunks.join('\n');
  };

  const element = args.selector
    ? (args.selector.startsWith('@e') ? window.__tabbeamRefs?.get(args.selector) : findDeep(document, args.selector))
    : null;
  if (element && (!args.visible || (element.getClientRects().length && getComputedStyle(element).visibility === 'visible'))) {
    return { matched: 'selector' };
  }
  const needText = Boolean(args.text || args.text_gone);
  const bodyText = needText ? norm(`${document.body?.innerText || ''}\n${collectShadowText(document.body)}`) : '';
  if (args.text && bodyText.includes(norm(args.text))) return { matched: 'text' };
  if (args.text_gone && !bodyText.includes(norm(args.text_gone))) return { matched: 'text_gone' };
  if (args.frame === 'any') {
    if (window !== window.top && (document.body?.innerText || '').trim()) return { matched: 'frame' };
    const ifr = Array.from(document.querySelectorAll('iframe')).find((f) => f.contentDocument?.body?.innerText?.trim());
    if (ifr) return { matched: 'frame' };
  }
  return null;
}

async function pageWaitCondition(args) {
  const timeout = Math.min(60000, Math.max(200, Number(args.timeout_ms) || 10000));
  const deadline = Date.now() + timeout;
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const getShadowRoot = (el) => {
    if (!el || el.nodeType !== 1) return null;
    if (el.shadowRoot) return el.shadowRoot;
    try {
      if (typeof chrome !== 'undefined' && chrome.dom && typeof chrome.dom.openOrClosedShadowRoot === 'function') {
        return chrome.dom.openOrClosedShadowRoot(el) || null;
      }
    } catch {}
    return null;
  };
  const findDeep = (rootNode, sel) => {
    if (!rootNode || !sel) return null;
    if (sel.includes('>>>')) {
      const parts = sel.split('>>>').map((s) => s.trim()).filter(Boolean);
      let cur = rootNode;
      for (const part of parts) {
        cur = findDeep(getShadowRoot(cur) || cur, part);
        if (!cur) return null;
      }
      return cur;
    }
    if (typeof rootNode.querySelector === 'function') {
      try {
        const direct = rootNode.querySelector(sel);
        if (direct) return direct;
      } catch {}
    }
    const queue = [];
    const rootSr = getShadowRoot(rootNode);
    if (rootSr) queue.push(rootSr);
    if (typeof rootNode.querySelectorAll === 'function') {
      const all = rootNode.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) {
        const sr = getShadowRoot(all[i]);
        if (sr) queue.push(sr);
      }
    }
    for (let i = 0; i < queue.length; i++) {
      const sr = queue[i];
      try {
        const hit = sr.querySelector(sel);
        if (hit) return hit;
      } catch {}
      const nested = sr.querySelectorAll('*');
      for (let j = 0; j < nested.length; j++) {
        const sr2 = getShadowRoot(nested[j]);
        if (sr2) queue.push(sr2);
      }
    }
    return null;
  };
  const collectShadowText = (rootNode) => {
    if (!rootNode) return '';
    const chunks = [];
    const queue = [];
    const rootSr = getShadowRoot(rootNode);
    if (rootSr) queue.push(rootSr);
    if (typeof rootNode.querySelectorAll === 'function') {
      const all = rootNode.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) {
        const sr = getShadowRoot(all[i]);
        if (sr) queue.push(sr);
      }
    }
    for (let i = 0; i < queue.length; i++) {
      const sr = queue[i];
      for (const ch of sr.children || []) {
        if (ch.tagName === 'STYLE' || ch.tagName === 'SCRIPT') continue;
        const t = (ch.innerText ?? ch.textContent ?? '').trim();
        if (t) chunks.push(t);
      }
      const nested = sr.querySelectorAll('*');
      for (let j = 0; j < nested.length; j++) {
        const sr2 = getShadowRoot(nested[j]);
        if (sr2) queue.push(sr2);
      }
    }
    return chunks.join('\n');
  };

  const check = () => {
    const element = args.selector
      ? (args.selector.startsWith('@e') ? window.__tabbeamRefs?.get(args.selector) : findDeep(document, args.selector))
      : null;
    if (element && (!args.visible || (element.getClientRects().length && getComputedStyle(element).visibility === 'visible'))) {
      return { matched: 'selector' };
    }
    const bodyText = args.text || args.text_gone ? norm(`${document.body?.innerText || ''}\n${collectShadowText(document.body)}`) : '';
    if (args.text && bodyText.includes(norm(args.text))) return { matched: 'text' };
    if (args.text_gone && !bodyText.includes(norm(args.text_gone))) return { matched: 'text_gone' };
    if (args.frame === 'any') {
      const ifr = Array.from(document.querySelectorAll('iframe')).find((f) => f.contentDocument?.body?.innerText?.trim());
      if (ifr) return { matched: 'frame' };
    }
    return null;
  };

  // Observe selector changes immediately. Poll as well for CSS state changes
  // (e.g. :focus) or shadow-root mutations that do not bubble to document.
  if (args.selector && !args.text && !args.text_gone && args.frame !== 'any') {
    const initial = check();
    if (initial) return { timedOut: false, ...initial };
    return new Promise((resolve) => {
      const finish = (result) => {
        observer.disconnect();
        clearInterval(poll);
        clearTimeout(timer);
        resolve(result);
      };
      const inspect = () => {
        const hit = check();
        if (hit) finish({ timedOut: false, ...hit });
      };
      const observer = new MutationObserver(inspect);
      observer.observe(document, { subtree: true, childList: true, attributes: true });
      const all = document.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) {
        const sr = getShadowRoot(all[i]);
        if (sr) {
          observer.observe(sr, { subtree: true, childList: true, attributes: true });
        }
      }
      const poll = setInterval(inspect, 60);
      const timer = setTimeout(() => finish({ timedOut: true }), timeout);
    });
  }
  while (Date.now() < deadline) {
    const hit = check();
    if (hit) return { timedOut: false, ...hit };
    await new Promise((r) => setTimeout(r, 75));
  }
  return { timedOut: true };
}

function pageScrollMetrics() {
  const findScrollable = () => {
    const docEl = document.scrollingElement || document.documentElement;
    if (docEl && docEl.scrollHeight > window.innerHeight + 1) return null;
    let best = null;
    let bestSpan = 0;
    for (const el of document.querySelectorAll('*')) {
      if (el.scrollHeight <= el.clientHeight + 1 || el.clientHeight < 60) continue;
      const st = getComputedStyle(el);
      if (!/(auto|scroll|overlay)/.test(st.overflowY)) continue;
      const span = el.scrollHeight - el.clientHeight;
      if (span > bestSpan) {
        bestSpan = span;
        best = el;
      }
    }
    return best;
  };
  return new Promise((resolve) => {
    const read = () => {
      const container = findScrollable();
      const scrollY = container
        ? Math.round(container.scrollTop)
        : Math.round(window.scrollY || document.documentElement.scrollTop || 0);
      const maxScrollY = container
        ? Math.max(0, Math.round(container.scrollHeight - container.clientHeight))
        : Math.max(0, Math.round((document.documentElement.scrollHeight || 0) - window.innerHeight));
      const scrollPercent = maxScrollY > 0 ? Number(((scrollY / maxScrollY) * 100).toFixed(2)) : 0;
      resolve({ scrollY, maxScrollY, scrollPercent });
    };
    if (document.hidden) setTimeout(read, 16);
    else requestAnimationFrame(read);
  });
}

function pageScrollByDelta(deltaY, steps = 1, intervalMs = 35) {
  const docEl = document.scrollingElement || document.documentElement;
  let container = null;
  if (!docEl || docEl.scrollHeight <= window.innerHeight + 1) {
    let bestSpan = 0;
    for (const el of document.querySelectorAll('*')) {
      if (el.scrollHeight <= el.clientHeight + 1 || el.clientHeight < 60) continue;
      const st = getComputedStyle(el);
      if (!/(auto|scroll|overlay)/.test(st.overflowY)) continue;
      const span = el.scrollHeight - el.clientHeight;
      if (span > bestSpan) {
        bestSpan = span;
        container = el;
      }
    }
  }
  const applyStep = (stepDelta) => {
    if (container) {
      container.scrollTop += stepDelta;
      container.dispatchEvent(new Event('scroll'));
    } else {
      window.scrollBy({ top: stepDelta, behavior: 'instant' });
      window.dispatchEvent(new Event('scroll'));
    }
  };
  return (async () => {
    let dispatched = 0;
    for (let i = 0; i < steps; i += 1) {
      const stepDelta = i === steps - 1 ? deltaY - dispatched : deltaY / steps;
      dispatched += stepDelta;
      applyStep(stepDelta);
      if (i < steps - 1 && intervalMs > 0) {
        await new Promise((r) => setTimeout(r, intervalMs));
      }
    }
    await new Promise((r) => setTimeout(r, 60));
    const scrollY = container
      ? Math.round(container.scrollTop)
      : Math.round(window.scrollY || document.documentElement.scrollTop || 0);
    const maxScrollY = container
      ? Math.max(0, Math.round(container.scrollHeight - container.clientHeight))
      : Math.max(0, Math.round((document.documentElement.scrollHeight || 0) - window.innerHeight));
    const scrollPercent = maxScrollY > 0 ? Number(((scrollY / maxScrollY) * 100).toFixed(2)) : 0;
    return { scrollY, maxScrollY, scrollPercent };
  })();
}

function pageScrollToTarget(to) {
  const getShadowRoot = (el) => {
    if (!el || el.nodeType !== 1) return null;
    if (el.shadowRoot) return el.shadowRoot;
    try {
      if (typeof chrome !== 'undefined' && chrome.dom && typeof chrome.dom.openOrClosedShadowRoot === 'function') {
        return chrome.dom.openOrClosedShadowRoot(el) || null;
      }
    } catch {}
    return null;
  };
  const findDeep = (rootNode, sel) => {
    if (!rootNode || !sel) return null;
    if (typeof rootNode.querySelector === 'function') {
      try {
        const direct = rootNode.querySelector(sel);
        if (direct) return direct;
      } catch {}
    }
    const queue = [];
    const rootSr = getShadowRoot(rootNode);
    if (rootSr) queue.push(rootSr);
    if (typeof rootNode.querySelectorAll === 'function') {
      const all = rootNode.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) {
        const sr = getShadowRoot(all[i]);
        if (sr) queue.push(sr);
      }
    }
    for (let i = 0; i < queue.length; i++) {
      const sr = queue[i];
      try {
        const hit = sr.querySelector(sel);
        if (hit) return hit;
      } catch {}
      const nested = sr.querySelectorAll('*');
      for (let j = 0; j < nested.length; j++) {
        const sr2 = getShadowRoot(nested[j]);
        if (sr2) queue.push(sr2);
      }
    }
    return null;
  };
  const findScrollableContainer = (el) => {
    let cur = el?.parentElement;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (cur.scrollHeight > cur.clientHeight + 1 && /(auto|scroll|overlay)/.test(getComputedStyle(cur).overflowY)) {
        return cur;
      }
      cur = cur.parentElement;
    }
    const docEl = document.scrollingElement || document.documentElement;
    if (docEl && docEl.scrollHeight > window.innerHeight + 1) return null;
    let best = null;
    let bestSpan = 0;
    for (const node of document.querySelectorAll('*')) {
      if (node.scrollHeight <= node.clientHeight + 1 || node.clientHeight < 60) continue;
      if (!/(auto|scroll|overlay)/.test(getComputedStyle(node).overflowY)) continue;
      const span = node.scrollHeight - node.clientHeight;
      if (span > bestSpan) {
        bestSpan = span;
        best = node;
      }
    }
    return best;
  };

  let targetEl = null;
  if (to !== 'top' && to !== 'bottom') {
    targetEl = to.startsWith('@e') ? window.__tabbeamRefs?.get(to) : findDeep(document, to);
    if (!targetEl) return { found: false };
    if (!targetEl.isConnected) return { found: false, stale: true, error: `Stale ref (element detached from DOM): ${to}` };
  }

  const container = findScrollableContainer(targetEl);
  const docEl = document.scrollingElement || document.documentElement;
  const initialScrollY = Math.round(container ? container.scrollTop : (window.scrollY || docEl.scrollTop || 0));
  const initialContentHeight = Math.round(container ? container.scrollHeight : (docEl.scrollHeight || 0));
  const maxScrollY = container
    ? Math.max(0, Math.round(container.scrollHeight - container.clientHeight))
    : Math.max(0, Math.round((docEl.scrollHeight || 0) - window.innerHeight));

  let targetY;
  if (to === 'top') {
    targetY = 0;
  } else if (to === 'bottom') {
    targetY = maxScrollY;
  } else if (container) {
    const cr = container.getBoundingClientRect();
    const er = targetEl.getBoundingClientRect();
    targetY = Math.max(0, Math.min(maxScrollY, Math.round(container.scrollTop + (er.top - cr.top) - Math.max(0, (container.clientHeight - er.height) / 2))));
  } else {
    const r = targetEl.getBoundingClientRect();
    targetY = Math.max(0, Math.min(maxScrollY, Math.round(r.top + (window.scrollY || 0) - Math.max(0, (window.innerHeight - r.height) / 2))));
  }

  const readY = () => (container ? container.scrollTop : (window.scrollY || docEl.scrollTop || 0));
  const jumpInstant = () => {
    if (container) {
      container.scrollTo({ top: targetY, behavior: 'instant' });
      if (Math.abs(container.scrollTop - targetY) > 2) container.scrollTop = targetY;
      void container.offsetHeight;
      container.dispatchEvent(new Event('scroll'));
    } else {
      window.scrollTo({ top: targetY, behavior: 'instant' });
      if (Math.abs(readY() - targetY) > 2) docEl.scrollTop = targetY;
      void docEl.offsetHeight;
      window.dispatchEvent(new Event('scroll'));
    }
  };
  const readResult = () => {
    const scrollY = Math.round(readY());
    const maxY = container
      ? Math.max(0, Math.round(container.scrollHeight - container.clientHeight))
      : Math.max(0, Math.round((docEl.scrollHeight || 0) - window.innerHeight));
    const scrollPercent = maxY > 0 ? Number(((scrollY / maxY) * 100).toFixed(2)) : 0;
    const contentHeight = Math.round(container ? container.scrollHeight : (docEl.scrollHeight || 0));
    return {
      found: true,
      scrollY,
      maxScrollY: maxY,
      scrollPercent,
      scrollDelta: scrollY - initialScrollY,
      contentHeight,
      contentHeightDelta: contentHeight - initialContentHeight,
    };
  };

  if (document.hidden) {
    // Background tabs throttle requestAnimationFrame/smooth-scroll animations; jump immediately
    // and dispatch scroll so lazy-load listeners run even while hidden.
    jumpInstant();
    return new Promise((resolve) => {
      setTimeout(() => resolve(readResult()), 40);
    });
  }

  if (container) container.scrollTo({ top: targetY, behavior: 'smooth' });
  else window.scrollTo({ top: targetY, behavior: 'smooth' });

  return new Promise((resolve) => {
    let lastY = readY();
    let stableFrames = 0;
    const deadline = performance.now() + 1200;
    const finish = () => {
      if (Math.abs(readY() - targetY) > 2) jumpInstant();
      resolve(readResult());
    };
    const tick = () => {
      const y = readY();
      if (Math.abs(y - targetY) <= 1) {
        finish();
        return;
      }
      if (Math.abs(y - lastY) < 0.5) stableFrames += 1;
      else stableFrames = 0;
      lastY = y;
      if (stableFrames >= 4 || performance.now() >= deadline) {
        finish();
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

// Runs in the isolated world. Supports both decoupled `observe` mode (motion_observe)
// and trigger-coupled `test` mode (motion_test).
function armMotionProbe(opts) {
  const {
    id,
    mode = 'test',
    triggerSelector = '',
    targetSelector = 'body',
    duration = 1800,
    settle = 200,
    actionType = 'click',
    includeSubtree = true,
    maxFrames = 600,
  } = opts || {};
  const isObserve = mode === 'observe';

  const resolve = selector => {
    if (!selector) return null;
    return selector.startsWith('@e')
      ? window.__tabbeamRefs?.get(selector) : document.querySelector(selector);
  };
  const trigger = !isObserve && triggerSelector ? resolve(triggerSelector) : null;
  if (!isObserve && actionType !== 'scroll' && !trigger) throw new Error('Trigger not found');
  resolve(targetSelector); // Check selector syntax before acting.
  if (window.__tabbeamMotion) {
    if (isObserve && window.__tabbeamMotion.mode === 'observe') {
      window.__tabbeamMotion.cancel();
    } else {
      throw new Error('Another motion test is running on this page');
    }
  }
  if (document.hidden) throw new Error('Motion observation needs a visible tab for animation frames');
  if (trigger) trigger.scrollIntoView({ block: 'center', inline: 'center' });

  function describeEl(el) {
    if (!el || el.nodeType !== 1) return '';
    const tag = el.tagName.toLowerCase();
    const idPart = el.id ? `#${el.id}` : '';
    const cls = typeof el.className === 'string'
      ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).map(c => `.${c}`).join('')
      : '';
    return `${tag}${idPart}${cls}`;
  }

  function getScrollInfo() {
    const scrollY = Math.round(window.scrollY || document.documentElement.scrollTop || 0);
    const maxScrollY = Math.max(0, Math.round((document.documentElement.scrollHeight || 0) - window.innerHeight));
    const scrollPercent = maxScrollY > 0 ? Number(((scrollY / maxScrollY) * 100).toFixed(2)) : 0;
    return { scrollY, maxScrollY, scrollPercent };
  }

  function measure() {
    const el = resolve(targetSelector);
    if (!el?.isConnected) return null;
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return [
      Number(rect.x.toFixed(2)),
      Number(rect.y.toFixed(2)),
      Number(rect.width.toFixed(2)),
      Number(rect.height.toFixed(2)),
      Number(Number(style.opacity).toFixed(4)),
      style.transform,
      style.visibility,
      style.display,
    ];
  }

  const seenAnimations = new Map();
  function captureAnimations(t = 0) {
    const root = resolve(targetSelector);
    if (!root?.isConnected) return;
    let list = [];
    try {
      list = typeof root.getAnimations === 'function'
        ? root.getAnimations({ subtree: Boolean(includeSubtree) })
        : [];
    } catch {}
    const { scrollY, scrollPercent } = getScrollInfo();
    for (const anim of list) {
      const eff = anim.effect;
      const targetEl = eff?.target;
      if (targetEl?.closest?.('[data-tabbeam-ui]')) continue;
      const timing = eff && typeof eff.getTiming === 'function' ? eff.getTiming() : {};
      const kind = anim.animationName ? 'css-animation' : (anim.transitionProperty ? 'css-transition' : 'waapi');
      const name = anim.animationName || anim.transitionProperty || anim.id || 'anonymous';
      const key = `${kind}:${name}:${describeEl(targetEl)}:${timing.duration}:${timing.easing}`;
      if (seenAnimations.has(key) || seenAnimations.size >= 24) continue;
      let keyframes = [];
      try {
        if (eff && typeof eff.getKeyframes === 'function') {
          keyframes = eff.getKeyframes().slice(0, 6).map(kf => {
            const clean = {};
            for (const [k, v] of Object.entries(kf)) {
              if (k === 'composite' || k === 'computedOffset' || v === undefined || v === null) continue;
              clean[k] = v;
            }
            return clean;
          });
        }
      } catch {}
      seenAnimations.set(key, {
        kind,
        name,
        target: describeEl(targetEl),
        duration_ms: typeof timing.duration === 'number' ? timing.duration : String(timing.duration ?? ''),
        delay_ms: Number(timing.delay || 0),
        easing: timing.easing || 'linear',
        iterations: timing.iterations === Infinity ? 'infinite' : (timing.iterations ?? 1),
        fill: timing.fill || 'none',
        trigger_ms: t,
        scroll_y: scrollY,
        scroll_percent: scrollPercent,
        keyframes,
      });
    }
  }

  function summarizeCurve(rows, withScrollY) {
    const off = withScrollY ? 2 : 1;
    const valid = rows.filter(r => r[off] !== null);
    if (valid.length < 2) return null;
    const first = valid[0];
    const last = valid[valid.length - 1];
    const dx = Number((last[off] - first[off]).toFixed(2));
    const dy = Number((last[off + 1] - first[off + 1]).toFixed(2));
    const dw = Number((last[off + 2] - first[off + 2]).toFixed(2));
    const dh = Number((last[off + 3] - first[off + 3]).toFixed(2));
    const dOpacity = Number((last[off + 4] - first[off + 4]).toFixed(4));
    const xs = valid.map(r => r[off]);
    const ys = valid.map(r => r[off + 1]);
    const xOvershoot = Math.max(...xs) > Math.max(first[off], last[off]) + 0.5 || Math.min(...xs) < Math.min(first[off], last[off]) - 0.5;
    const yOvershoot = Math.max(...ys) > Math.max(first[off + 1], last[off + 1]) + 0.5 || Math.min(...ys) < Math.min(first[off + 1], last[off + 1]) - 0.5;
    const out = { dx, dy, dw, dh, dOpacity, overshoot: xOvershoot || yOvershoot };
    if (withScrollY) out.dScrollY = Number((last[1] - first[1]).toFixed(2));
    return out;
  }

  let notifyStart, notifyDone, timer, frame, startedAt, previous, lastFrame, finalResult;
  let seenTarget = false;
  let started = false, lastChange = null, longest = 0, hidden = false, finished = false, totalFrames = 0;
  const curve = [];
  const probe = {
    id,
    mode,
    startNow() {
      if (startedAt === undefined) beginSampling();
    },
    dispatched() {
      if (startedAt === undefined) {
        if (actionType === 'click') finish();
        else beginSampling();
      }
    },
    stop() {
      const res = finish();
      cleanup();
      return res;
    },
    changed: new Promise(resolve => { notifyStart = resolve; }),
    done: new Promise(resolve => { notifyDone = resolve; }),
    cancel: cleanup,
  };
  window.__tabbeamMotion = probe;

  function cleanup() {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('pointermove', onHover, true);
    window.removeEventListener('scroll', onScroll, true);
    document.removeEventListener('visibilitychange', visibility);
    if (window.__tabbeamMotion === probe) delete window.__tabbeamMotion;
  }
  function visibility() { if (document.hidden) hidden = true; }
  function finish() {
    if (finished) return finalResult;
    finished = true;
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('pointermove', onHover, true);
    window.removeEventListener('scroll', onScroll, true);
    clearTimeout(timer);
    timer = setTimeout(cleanup, 60000);
    cancelAnimationFrame(frame);
    captureAnimations(lastFrame ?? 0);
    const el = resolve(targetSelector);
    const active = el?.getAnimations?.({ subtree: Boolean(includeSubtree) }).some(a => a.playState === 'running' || a.pending);
    let cssTransition = null;
    if (el?.isConnected) {
      const cs = getComputedStyle(el);
      cssTransition = {
        property: cs.transitionProperty,
        duration: cs.transitionDuration,
        timingFunction: cs.transitionTimingFunction,
        delay: cs.transitionDelay,
      };
    }
    if (isObserve) {
      const sampled = totalFrames >= 2;
      const status = hidden || !sampled ? 'insufficient_frames' :
        !seenTarget ? 'target_not_observed' :
        !started ? 'no_change' :
        active ? 'still_changing_or_unsettled' : 'settled';
      finalResult = {
        status,
        frame_count: Math.max(0, totalFrames - 1),
        active_duration_ms: lastChange !== null ? Number(lastChange.toFixed(1)) : 0,
        longest_frame_gap_ms: totalFrames > 2 ? Number(longest.toFixed(2)) : null,
        summary: summarizeCurve(curve, true),
        css_transition: cssTransition,
        animations: Array.from(seenAnimations.values()),
        columns: ['ms', 'scrollY', 'x', 'y', 'width', 'height', 'opacity', 'transform', 'visibility', 'display'],
        curve,
      };
    } else {
      const sampled = totalFrames >= 3;
      const settled = started && lastFrame - lastChange >= settle && !active;
      const status = startedAt === undefined ? 'trigger_not_observed' :
        hidden || !sampled ? 'insufficient_frames' : !seenTarget ? 'target_not_observed' :
        !started ? 'no_change' :
        settled ? 'settled' : 'still_changing_or_unsettled';
      finalResult = {
        status,
        action: actionType,
        trigger_observed: startedAt !== undefined,
        started,
        settled: status === 'settled',
        frame_count: Math.max(0, totalFrames - 1),
        active_duration_ms: lastChange !== null ? Number(lastChange.toFixed(1)) : 0,
        longest_frame_gap_ms: totalFrames > 2 ? Number(longest.toFixed(2)) : null,
        summary: summarizeCurve(curve, false),
        css_transition: cssTransition,
        animations: Array.from(seenAnimations.values()),
        columns: ['ms', 'x', 'y', 'width', 'height', 'opacity', 'transform', 'visibility', 'display'],
        curve,
      };
    }
    notifyStart(false);
    notifyDone(finalResult);
    return finalResult;
  }
  function sample() {
    const t = Number((performance.now() - startedAt).toFixed(2));
    const values = measure();
    const { scrollY } = getScrollInfo();
    const prevAnimCount = seenAnimations.size;
    captureAnimations(t);
    if (values) seenTarget = true;
    if (lastFrame !== undefined) longest = Math.max(longest, t - lastFrame);
    const serialized = JSON.stringify(isObserve ? [scrollY, values] : values);
    if (serialized !== previous || (isObserve && seenAnimations.size > prevAnimCount)) {
      previous = serialized;
      lastChange = t;
      started = true;
      notifyStart(true);
    }
    totalFrames += 1;
    if (!maxFrames || curve.length < maxFrames) {
      curve.push(isObserve
        ? [t, scrollY, ...(values || Array(8).fill(null))]
        : [t, ...(values || Array(8).fill(null))]);
    }
    lastFrame = t;
    frame = requestAnimationFrame(sample);
  }
  function beginSampling() {
    startedAt = performance.now();
    const baseline = measure();
    const { scrollY } = getScrollInfo();
    seenTarget = Boolean(baseline);
    previous = JSON.stringify(isObserve ? [scrollY, baseline] : baseline);
    totalFrames = 1;
    curve.push(isObserve
      ? [0, scrollY, ...(baseline || Array(8).fill(null))]
      : [0, ...(baseline || Array(8).fill(null))]);
    captureAnimations(0);
    frame = requestAnimationFrame(sample);
    clearTimeout(timer);
    timer = setTimeout(finish, duration);
  }
  function onClick(event) {
    if (!event.isTrusted || !trigger || !event.composedPath().includes(trigger) || startedAt !== undefined) return;
    beginSampling();
  }
  function onHover(event) {
    if (!event.isTrusted || !trigger || !event.composedPath().includes(trigger) || startedAt !== undefined) return;
    beginSampling();
  }
  function onScroll() {
    if (startedAt !== undefined) return;
    beginSampling();
  }
  document.addEventListener('visibilitychange', visibility);
  if (isObserve) {
    beginSampling();
  } else {
    if (actionType === 'click') window.addEventListener('click', onClick, true);
    else if (actionType === 'hover') window.addEventListener('pointermove', onHover, true);
    else if (actionType === 'scroll') window.addEventListener('scroll', onScroll, true);
    timer = setTimeout(cleanup, 60000);
  }
}

function motionProbeResult(id, field) {
  if (field === 'stop_observe') {
    if (window.__tabbeamMotion?.mode !== 'observe') throw new Error('No active motion observer on this page');
    return window.__tabbeamMotion.stop();
  }
  if (window.__tabbeamMotion?.id !== id) throw new Error('Motion probe lost its document');
  if (field === 'dispatch_complete') return window.__tabbeamMotion.dispatched();
  if (field === 'start_now') return window.__tabbeamMotion.startNow();
  if (field === 'cancel') return window.__tabbeamMotion.cancel();
  return window.__tabbeamMotion[field];
}

function pageEval(codeStr) {
  const isCsp = (e) => e instanceof EvalError || /unsafe-eval|Content Security Policy|TrustedScript|Trusted Type/i.test(e?.message || '');
  const fail = (e) => ({ ok: false, error: e?.message || String(e) });
  // Compile first, execute exactly once: a runtime error must never trigger a second run.
  let fn;
  try {
    fn = new Function(`return (${codeStr})`);
  } catch (e1) {
    if (isCsp(e1)) return { ok: false, cspBlocked: true, error: e1.message };
    try {
      fn = new Function(codeStr);
    } catch (e2) {
      return isCsp(e2) ? { ok: false, cspBlocked: true, error: e2.message } : fail(e2);
    }
  }
  try {
    const val = fn();
    if (val && typeof val.then === 'function') {
      return val.then((resolved) => ({ ok: true, value: resolved }), fail);
    }
    return { ok: true, value: val };
  } catch (err) {
    return fail(err);
  }
}

const NAMED_KEY_SPECS = (() => {
  const specs = {
    enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
    return: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
    escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
    esc: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
    tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
    backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
    delete: { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 },
    del: { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 },
    insert: { key: 'Insert', code: 'Insert', windowsVirtualKeyCode: 45 },
    home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
    end: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 },
    pageup: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
    pagedown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
    arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
    arrowup: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
    arrowright: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
    arrowdown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
    space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
    spacebar: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  };
  for (let i = 1; i <= 12; i += 1) {
    specs[`f${i}`] = { key: `F${i}`, code: `F${i}`, windowsVirtualKeyCode: 111 + i };
  }
  return specs;
})();

const PUNCTUATION_KEY_SPECS = {
  '-': { code: 'Minus', windowsVirtualKeyCode: 189, base: '-' },
  _: { code: 'Minus', windowsVirtualKeyCode: 189, base: '-', shift: true },
  '=': { code: 'Equal', windowsVirtualKeyCode: 187, base: '=' },
  '+': { code: 'Equal', windowsVirtualKeyCode: 187, base: '=', shift: true },
  '[': { code: 'BracketLeft', windowsVirtualKeyCode: 219, base: '[' },
  '{': { code: 'BracketLeft', windowsVirtualKeyCode: 219, base: '[', shift: true },
  ']': { code: 'BracketRight', windowsVirtualKeyCode: 221, base: ']' },
  '}': { code: 'BracketRight', windowsVirtualKeyCode: 221, base: ']', shift: true },
  '\\': { code: 'Backslash', windowsVirtualKeyCode: 220, base: '\\' },
  '|': { code: 'Backslash', windowsVirtualKeyCode: 220, base: '\\', shift: true },
  ';': { code: 'Semicolon', windowsVirtualKeyCode: 186, base: ';' },
  ':': { code: 'Semicolon', windowsVirtualKeyCode: 186, base: ';', shift: true },
  "'": { code: 'Quote', windowsVirtualKeyCode: 222, base: "'" },
  '"': { code: 'Quote', windowsVirtualKeyCode: 222, base: "'", shift: true },
  ',': { code: 'Comma', windowsVirtualKeyCode: 188, base: ',' },
  '<': { code: 'Comma', windowsVirtualKeyCode: 188, base: ',', shift: true },
  '.': { code: 'Period', windowsVirtualKeyCode: 190, base: '.' },
  '>': { code: 'Period', windowsVirtualKeyCode: 190, base: '.', shift: true },
  '/': { code: 'Slash', windowsVirtualKeyCode: 191, base: '/' },
  '?': { code: 'Slash', windowsVirtualKeyCode: 191, base: '/', shift: true },
  '`': { code: 'Backquote', windowsVirtualKeyCode: 192, base: '`' },
  '~': { code: 'Backquote', windowsVirtualKeyCode: 192, base: '`', shift: true },
  '!': { code: 'Digit1', windowsVirtualKeyCode: 49, base: '1', shift: true },
  '@': { code: 'Digit2', windowsVirtualKeyCode: 50, base: '2', shift: true },
  '#': { code: 'Digit3', windowsVirtualKeyCode: 51, base: '3', shift: true },
  $: { code: 'Digit4', windowsVirtualKeyCode: 52, base: '4', shift: true },
  '%': { code: 'Digit5', windowsVirtualKeyCode: 53, base: '5', shift: true },
  '^': { code: 'Digit6', windowsVirtualKeyCode: 54, base: '6', shift: true },
  '&': { code: 'Digit7', windowsVirtualKeyCode: 55, base: '7', shift: true },
  '*': { code: 'Digit8', windowsVirtualKeyCode: 56, base: '8', shift: true },
  '(': { code: 'Digit9', windowsVirtualKeyCode: 57, base: '9', shift: true },
  ')': { code: 'Digit0', windowsVirtualKeyCode: 48, base: '0', shift: true },
};

function resolveKeySpec(rawKeys, userAgent = '') {
  const raw = String(rawKeys ?? '');
  const isMac = /mac/i.test(userAgent);
  const os = isMac ? 'mac' : (/win/i.test(userAgent) ? 'win' : 'linux');

  let modifierTokens = [];
  let mainKey = raw;
  if (raw === ' ' || raw === '+') {
    mainKey = raw;
  } else if (raw.endsWith('++')) {
    modifierTokens = raw.slice(0, -2).split('+').map((s) => s.trim()).filter(Boolean);
    mainKey = '+';
  } else {
    const parts = raw.split('+').map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0) {
      modifierTokens = parts.slice(0, -1);
      mainKey = parts[parts.length - 1];
    }
  }

  let modifiers = 0;
  for (const token of modifierTokens) {
    const lower = token.toLowerCase();
    if (lower === 'alt' || lower === 'option') modifiers |= 1;
    else if (lower === 'ctrl' || lower === 'control') modifiers |= 2;
    else if (lower === 'meta' || lower === 'cmd' || lower === 'command') modifiers |= 4;
    else if (lower === 'mod') modifiers |= isMac ? 4 : 2;
    else if (lower === 'shift') modifiers |= 8;
  }

  const hasNonShiftModifier = (modifiers & (1 | 2 | 4)) !== 0;
  const named = mainKey === ' ' ? NAMED_KEY_SPECS.space : NAMED_KEY_SPECS[mainKey.toLowerCase()];
  if (named) {
    const base = { key: named.key, code: named.code, windowsVirtualKeyCode: named.windowsVirtualKeyCode };
    const keyDown = !hasNonShiftModifier && named.text
      ? { ...base, text: named.text, unmodifiedText: named.text }
      : base;
    return { modifiers, keyDown, keyUp: base, os };
  }

  if (mainKey.length === 1) {
    if (/^[a-zA-Z]$/.test(mainKey)) {
      const upper = mainKey.toUpperCase();
      const lower = mainKey.toLowerCase();
      const effectiveKey = hasNonShiftModifier
        ? ((modifiers & 8) ? upper : lower)
        : ((modifiers & 8) || mainKey === upper ? upper : lower);
      if (!hasNonShiftModifier && mainKey === upper && mainKey !== lower) modifiers |= 8;
      const base = { key: effectiveKey, code: `Key${upper}`, windowsVirtualKeyCode: upper.charCodeAt(0) };
      const keyDown = !hasNonShiftModifier
        ? { ...base, text: effectiveKey, unmodifiedText: lower }
        : base;
      return { modifiers, keyDown, keyUp: base, os };
    }
    if (/^[0-9]$/.test(mainKey)) {
      const base = { key: mainKey, code: `Digit${mainKey}`, windowsVirtualKeyCode: mainKey.charCodeAt(0) };
      const keyDown = !hasNonShiftModifier
        ? { ...base, text: mainKey, unmodifiedText: mainKey }
        : base;
      return { modifiers, keyDown, keyUp: base, os };
    }
    const punct = PUNCTUATION_KEY_SPECS[mainKey];
    if (punct) {
      if (punct.shift) modifiers |= 8;
      const base = { key: mainKey, code: punct.code, windowsVirtualKeyCode: punct.windowsVirtualKeyCode };
      const keyDown = !hasNonShiftModifier
        ? { ...base, text: mainKey, unmodifiedText: punct.base }
        : base;
      return { modifiers, keyDown, keyUp: base, os };
    }
    const base = { key: mainKey, code: '', windowsVirtualKeyCode: 0 };
    const keyDown = !hasNonShiftModifier
      ? { ...base, text: mainKey, unmodifiedText: mainKey }
      : base;
    return { modifiers, keyDown, keyUp: base, os };
  }

  const base = { key: mainKey, code: mainKey, windowsVirtualKeyCode: 0 };
  return { modifiers, keyDown: base, keyUp: base, os };
}

function normalizeDialogOption(args) {
  if (!args || typeof args !== 'object') return null;
  if (args.dialog !== undefined && args.dialog !== null) {
    if (typeof args.dialog === 'string') {
      const act = args.dialog.trim().toLowerCase();
      if (act === 'accept' || act === 'ok' || act === 'true') {
        return { accept: true, promptText: args.promptText ?? args.prompt_text ?? args.text };
      }
      if (act === 'dismiss' || act === 'cancel' || act === 'false') {
        return { accept: false };
      }
    } else if (typeof args.dialog === 'object') {
      const act = String(args.dialog.action || (args.dialog.accept === false ? 'dismiss' : 'accept')).toLowerCase();
      return {
        accept: act !== 'dismiss' && act !== 'cancel' && args.dialog.accept !== false,
        promptText: args.dialog.promptText ?? args.dialog.prompt_text ?? args.dialog.text ?? args.promptText ?? args.prompt_text,
      };
    } else if (typeof args.dialog === 'boolean') {
      return { accept: args.dialog, promptText: args.promptText ?? args.prompt_text };
    }
  }
  if (typeof args.accept_dialog === 'boolean') {
    return { accept: args.accept_dialog, promptText: args.promptText ?? args.prompt_text };
  }
  if (typeof args.acceptDialog === 'boolean') {
    return { accept: args.acceptDialog, promptText: args.promptText ?? args.prompt_text };
  }
  if (typeof args.dialog_action === 'string') {
    const act = args.dialog_action.trim().toLowerCase();
    return { accept: act !== 'dismiss' && act !== 'cancel', promptText: args.promptText ?? args.prompt_text };
  }
  return null;
}

async function withOptionalDialogHandler(tabId, dialogSpec, fn) {
  if (!dialogSpec) return await fn();
  const wasAttached = attachedDebuggers.has(tabId);
  const entry = {
    accept: dialogSpec.accept,
    promptText: dialogSpec.promptText,
    handled: [],
  };
  armedDialogHandlers.set(tabId, entry);
  try {
    await cdpSend(tabId, 'Page.enable', {}, 5000);
    const result = await fn();
    if (!entry.handled.length) {
      await new Promise((r) => setTimeout(r, 30));
    }
    if (result && typeof result === 'object') {
      return {
        ...result,
        dialog_handled: entry.handled.length > 0,
        ...(entry.handled.length ? { dialog: entry.handled[0], dialogs: entry.handled } : {}),
      };
    }
    return result;
  } finally {
    armedDialogHandlers.delete(tabId);
    if (!wasAttached && !networkCaptures.get(tabId)?.active) {
      await detachDebugger(tabId);
    }
  }
}

function parseFrameArg(frameArg) {
  if (Number.isInteger(frameArg)) return frameArg;
  if (typeof frameArg === 'string') {
    const m = /^frameId:(-?\d+)$/i.exec(frameArg.trim());
    if (m) return Number(m[1]);
    if (/^-?\d+$/.test(frameArg.trim())) return Number(frameArg.trim());
  }
  return null;
}

async function runOnTargetElement(tabId, selector, func, extraArgs = [], { frame = null, timeoutMs = 15000 } = {}) {
  const parsed = parseRefSelector(selector);
  if (parsed.isRef) {
    const res = await runInPage(tabId, func, [parsed.localSelector, ...extraArgs], 'ISOLATED', {
      timeoutMs,
      frameId: parsed.frameId,
    });
    return { frameId: parsed.frameId, selector: parsed.localSelector, res };
  }
  const explicitFrameId = parseFrameArg(frame);
  if (explicitFrameId !== null) {
    const res = await runInPage(tabId, func, [selector, ...extraArgs], 'ISOLATED', {
      timeoutMs,
      frameId: explicitFrameId,
    });
    return { frameId: explicitFrameId, selector, res };
  }
  const mainRes = await runInPage(tabId, func, [selector, ...extraArgs], 'ISOLATED', {
    timeoutMs,
    frameId: 0,
  });
  if (!mainRes?.notFound && mainRes?.found !== false) {
    return { frameId: 0, selector, res: mainRes };
  }
  const probes = await runInFrames(tabId, pageHasElement, [selector], 'ISOLATED', {
    timeoutMs: Math.min(timeoutMs, 8000),
  }).catch(() => []);
  const hit = probes.find((p) => p.frameId !== 0 && p.result === true);
  if (hit) {
    const subRes = await runInPage(tabId, func, [selector, ...extraArgs], 'ISOLATED', {
      timeoutMs,
      frameId: hit.frameId,
    });
    return { frameId: hit.frameId, selector, res: subRes };
  }
  const hint = await runInPage(tabId, pageResolveIframeHint, [selector], 'ISOLATED', {
    timeoutMs: 4000,
    frameId: 0,
  }).catch(() => null);
  for (const candidateSel of [hint?.innerSelector, hint?.leafSelector].filter(Boolean)) {
    const innerProbes = await runInFrames(tabId, pageHasElement, [candidateSel], 'ISOLATED', {
      timeoutMs: Math.min(timeoutMs, 8000),
    }).catch(() => []);
    const innerHit = innerProbes.find((p) => p.frameId !== 0 && p.result === true);
    if (innerHit) {
      const subRes = await runInPage(tabId, func, [candidateSel, ...extraArgs], 'ISOLATED', {
        timeoutMs,
        frameId: innerHit.frameId,
      });
      return { frameId: innerHit.frameId, selector: candidateSel, res: subRes };
    }
  }
  return { frameId: 0, selector, res: mainRes };
}

async function withForegroundForInput(tabId, fn) {
  const tab = await ensureTabExists(tabId);
  let prevTabId = null;
  if (!tab.active) {
    try {
      const [prev] = await chrome.tabs.query({ windowId: tab.windowId, active: true });
      if (prev && prev.id !== tabId) prevTabId = prev.id;
      await chrome.tabs.update(tabId, { active: true });
      await new Promise((r) => setTimeout(r, 85));
    } catch {}
  }
  try {
    return await fn();
  } finally {
    if (prevTabId != null) {
      await chrome.tabs.update(prevTabId, { active: true }).catch(() => {});
    }
  }
}

async function waitAcrossFrames(tabId, args) {
  const timeout = Math.min(60000, Math.max(200, Number(args.timeout_ms) || 10000));
  const waitBudgetMs = Math.min(70000, timeout + 5000);
  if (args.selector) {
    const parsed = parseRefSelector(args.selector);
    if (parsed.isRef) {
      const localArgs = { ...args, selector: parsed.localSelector };
      const res = await runInPage(tabId, pageWaitCondition, [localArgs], 'ISOLATED', {
        timeoutMs: waitBudgetMs,
        frameId: parsed.frameId,
      });
      return { ...res, frameId: parsed.frameId };
    }
  }
  if (args.frame === 0 || args.frame === '0') {
    return await runInPage(tabId, pageWaitCondition, [args], 'ISOLATED', {
      timeoutMs: waitBudgetMs,
      frameId: 0,
    });
  }
  const initialFrames = await runInFrames(tabId, pageCheckWaitOnce, [args], 'ISOLATED', {
    timeoutMs: 8000,
  });
  if (args.text_gone && !args.selector && !args.text) {
    if (initialFrames.length > 0 && initialFrames.every((f) => f.result?.matched === 'text_gone')) {
      return { timedOut: false, matched: 'text_gone' };
    }
  } else {
    const firstHit = initialFrames.find((f) => f.result?.matched);
    if (firstHit) {
      return { timedOut: false, ...firstHit.result, ...(firstHit.frameId ? { frameId: firstHit.frameId } : {}) };
    }
  }
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 75));
    const frameChecks = await runInFrames(tabId, pageCheckWaitOnce, [args], 'ISOLATED', {
      timeoutMs: 5000,
    });
    if (args.text_gone && !args.selector && !args.text) {
      if (frameChecks.length > 0 && frameChecks.every((f) => f.result?.matched === 'text_gone')) {
        return { timedOut: false, matched: 'text_gone' };
      }
    } else {
      const hit = frameChecks.find((f) => f.result?.matched);
      if (hit) {
        return { timedOut: false, ...hit.result, ...(hit.frameId ? { frameId: hit.frameId } : {}) };
      }
    }
  }
  return { timedOut: true };
}

async function typeTextViaCdp(tabId, text, delayMs = 0, pressEnter = false) {
  const str = String(text ?? '');
  for (const ch of str) {
    if (ch === '\n' || ch === '\r') {
      await cdpSend(tabId, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await cdpSend(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    } else if (/^[\x20-\x7e]$/.test(ch)) {
      const vk = ch.toUpperCase().charCodeAt(0);
      await cdpSend(tabId, 'Input.dispatchKeyEvent', {
        type: 'keyDown',
        text: ch,
        unmodifiedText: ch,
        key: ch,
        windowsVirtualKeyCode: vk,
      });
      await cdpSend(tabId, 'Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: ch,
        windowsVirtualKeyCode: vk,
      });
    } else {
      await cdpSend(tabId, 'Input.insertText', { text: ch });
    }
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
  }
  if (pressEnter) {
    await cdpSend(tabId, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await cdpSend(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  }
}

function computeSnapshotDelta(sessionName, tabId, optKey, snap, ariaMode) {
  const cacheKey = `${sessionName}:${tabId}:${optKey}`;
  const prev = snapshotBaselines.get(cacheKey);
  const currLines = ariaMode
    ? String(snap.tree_text || '').split('\n').filter(Boolean)
    : (Array.isArray(snap.tree) ? snap.tree.map((n) => JSON.stringify(n)) : []);
  snapshotBaselines.set(cacheKey, { tabId, url: snap.url, lines: currLines, tree: snap.tree || null });
  if (snapshotBaselines.size > 64) {
    snapshotBaselines.delete(snapshotBaselines.keys().next().value);
  }
  if (!prev || prev.url !== snap.url) {
    return { ...snap, delta: false };
  }
  const prevSet = new Set(prev.lines);
  const currSet = new Set(currLines);
  const addedOrChanged = currLines.filter((l) => !prevSet.has(l));
  const removedCount = prev.lines.filter((l) => !currSet.has(l)).length;
  if (addedOrChanged.length === 0 && removedCount === 0) {
    return { url: snap.url, title: snap.title, delta: true, unchanged: true };
  }
  if (addedOrChanged.length > currLines.length * 0.7) {
    return { ...snap, delta: false };
  }
  return ariaMode
    ? {
        url: snap.url,
        title: snap.title,
        delta: true,
        unchanged: false,
        changed_text: addedOrChanged.join('\n'),
        removed_count: removedCount,
      }
    : {
        url: snap.url,
        title: snap.title,
        delta: true,
        unchanged: false,
        changed_nodes: addedOrChanged.map((s) => JSON.parse(s)),
        removed_count: removedCount,
      };
}

function snapshotCacheKey(sessionName, tabId, targetUrl, args = {}) {
  if (args.cursor || args.delta || args.ref) return null;
  return `${sessionName}:${tabId}:${targetUrl || ''}:${JSON.stringify({
    interactive: Boolean(args.interactive),
    viewport_only: Boolean(args.viewport_only),
    collapse_repeats: Boolean(args.collapse_repeats),
    depth: args.depth ?? null,
    selector: args.selector || null,
    format: args.format || 'compact',
    aria: Boolean(args.aria),
    max_chars: args.max_chars || null,
  })}`;
}

function commandTimeoutMs(action, args) {
  const req = Number(args?.timeout_ms);
  if (action === 'wait' || action === 'wait_for_download') return Math.min(70000, Math.max(5000, (req > 0 ? req : 15000) + 5000));
  if (action === 'click' && args?.wait_for) return Math.min(70000, Math.max(15000, (req > 0 ? req : 10000) + 8000));
  if (action === 'motion_observe' || action === 'motion_test') return 40000;
  if (action === 'evaluate') return req > 0 ? Math.min(60000, req + 2000) : 10000;
  if (action === 'fill_form') return 35000;
  return req > 0 ? Math.min(70000, req + 5000) : 20000;
}

// --- Command Handlers ---

async function maybeRenderAiCursor(tabId, args, sessionName, actionLabel, extra = {}) {
  const cfg = resolveCursorConfig(args, sessionName);
  if (!cfg) return null;
  try {
    return await runInPage(tabId, pageRenderAiCursor, [{
      id: cfg.id,
      label: cfg.label,
      color: cfg.color,
      sound: Boolean(cfg.sound),
      actionLabel,
      selector: extra.selector ?? args?.selector ?? null,
      x: extra.x,
      y: extra.y,
      ripple: Boolean(extra.ripple),
    }], 'ISOLATED', {
      frameId: Number.isInteger(extra.frameId) ? extra.frameId : 0,
      timeoutMs: 2500,
    });
  } catch {
    return null;
  }
}

async function addWriteSummary(tabId, outcome, selector = null) {
  if (!outcome || typeof outcome !== 'object') return outcome;
  try {
    const tab = await chrome.tabs.get(tabId);
    return {
      ...outcome,
      status: {
        url: tab.url || '',
        title: tab.title || '',
        ...(selector ? { affected: String(selector).slice(0, 100) } : {}),
      },
    };
  } catch {
    return outcome;
  }
}

async function handleCommand(action, args, sessionName) {
  await sessionsReady;
  const tabId = operationTabId(sessionName, args);
  const run = async () => {
    if (action === 'navigate' && Number.isInteger(args?.tabId)) {
      const state = getSessionState(sessionName);
      await ensureTabExists(args.tabId);
      if (!state.tabs.has(args.tabId)) {
        state.tabs.set(args.tabId, { borrowed: true, mark: null, workId: state.workId });
      }
    } else if (tabWriteActions.has(action) && Number.isInteger(tabId)) {
      await ensureSessionTab(sessionName, tabId);
    }

    await beginBusyTab(tabId);
    try {
      if (tabWriteActions.has(action) && Number.isInteger(tabId)) {
        for (const [key, cached] of snapshotCache) {
          if (cached.tabId === tabId) snapshotCache.delete(key);
        }
      }
      return await executeCommand(action, args, sessionName);
    } finally {
      await endBusyTab(tabId);
      if (sessionActions.has(action)) await saveSessions();
    }
  };
  if (queueBypassActions.has(action)) {
    return await withTimeout(run(), 15000, `Command '${action}' timed out`);
  }
  const cmdTimeout = commandTimeoutMs(action, args);
  if (tabId !== null && tabQueuedActions.has(action)) {
    return withTabQueue(
      tabId,
      () => withTimeout(run(), cmdTimeout, `Command '${action}' timed out after ${cmdTimeout}ms`),
      Math.max(30000, cmdTimeout),
    );
  }
  return await withTimeout(run(), cmdTimeout, `Command '${action}' timed out after ${cmdTimeout}ms`);
}

async function executeCommand(action, args, sessionName) {
  const st = getSessionState(sessionName);

  switch (action) {
    case 'navigate': {
      const url = args.url;
      if (!url) throw new Error('Missing url');
      const openNew = args.newTab !== false && (args.newTab === true || (!Number.isInteger(args.tabId) && st.currentTabId == null));
      let tab;
      if (Number.isInteger(args.tabId)) {
        const existing = await ensureTabExists(args.tabId);
        const waiter = waitForTabComplete(args.tabId, 15000, { expectNavigation: true, prevUrl: existing.url || '', targetUrl: url, waitUntil: args.wait_until });
        waiter.catch(() => {});
        const update = { url };
        if (args.background === false) update.active = true;
        tab = await chrome.tabs.update(args.tabId, update);
        tab = await waiter;
      } else if (!openNew && Number.isInteger(st.currentTabId)) {
        const existing = await ensureTabExists(st.currentTabId);
        const waiter = waitForTabComplete(st.currentTabId, 15000, { expectNavigation: true, prevUrl: existing.url || '', targetUrl: url, waitUntil: args.wait_until });
        waiter.catch(() => {});
        const update = { url };
        if (args.background === false) update.active = true;
        tab = await chrome.tabs.update(st.currentTabId, update);
        tab = await waiter;
      } else {
        const active = args.background === false;
        tab = await chrome.tabs.create({ url, active });
        st.tabs.set(tab.id, { borrowed: false, mark: null, workId: st.workId });
        // The state may have been dropped from the map while tabs.create was pending;
        // re-attach it so the tab we just opened is owned (and later cleaned up) by this session.
        if (sessions.get(sessionName) !== st) sessions.set(sessionName, st);
        await saveSessions();
        tab = await waitForTabComplete(tab.id, 15000, { targetUrl: url, waitUntil: args.wait_until });
        // Only create Chrome tab group if explicitly requested
        if (args.group_title) {
          try {
            const opts = st.groupId ? { groupId: st.groupId, tabIds: [tab.id] } : { tabIds: [tab.id] };
            const gid = await chrome.tabs.group(opts);
            st.groupId = gid;
            await chrome.tabGroups.update(gid, { title: String(args.group_title) });
          } catch {
            // The remembered group may have been closed by the user; forget it so
            // the next attempt starts from a fresh group instead of failing again.
            st.groupId = null;
          }
        }
      }
      st.currentTabId = tab.id;
      const result = { success: true, url: tab.url || url, title: tab.title || '', tabId: tab.id, workId: st.workId, wait_until: args.wait_until === 'domcontentloaded' ? 'domcontentloaded' : 'complete' };
      if (args.wait_for) {
        const wait = await waitAcrossFrames(tab.id, { selector: args.wait_for, text: args.wait_for_text, timeout_ms: args.timeout_ms, visible: true });
        result.wait_for = wait;
        result.ready = !wait.timedOut;
      }
      return result;
    }

    case 'list_tabs': {
      const tabs = [];
      for (const [tid, meta] of st.tabs.entries()) {
        try {
          const t = await chrome.tabs.get(tid);
          tabs.push({
            tabId: tid,
            url: t.url || '',
            title: t.title || '',
            active: tid === st.currentTabId,
            borrowed: Boolean(meta.borrowed),
            mark: meta.mark || null,
          });
        } catch {
          st.tabs.delete(tid);
        }
      }
      return { success: true, workId: st.workId, tabs };
    }

    case 'list_browser_tabs': {
      const queryOpts = args?.current_window_only ? { lastFocusedWindow: true } : {};
      let all = await chrome.tabs.query(queryOpts);
      const q = String(args?.query || '').trim().toLowerCase();
      const urlSub = String(args?.url_contains || '').trim().toLowerCase();
      const titleSub = String(args?.title_contains || '').trim().toLowerCase();
      if (q || urlSub || titleSub) {
        all = all.filter((t) => {
          const u = String(t.url || '').toLowerCase();
          const ttl = String(t.title || '').toLowerCase();
          if (q && !u.includes(q) && !ttl.includes(q)) return false;
          if (urlSub && !u.includes(urlSub)) return false;
          if (titleSub && !ttl.includes(titleSub)) return false;
          return true;
        });
      }
      // Put active tab first, then newest tabId first so newly opened tabs always appear in default limit.
      all.sort((a, b) => (Number(Boolean(b.active)) - Number(Boolean(a.active))) || ((b.id || 0) - (a.id || 0)));
      const totalCount = all.length;
      const offset = Math.max(0, Number(args?.offset) || 0);
      const limit = args?.limit != null
        ? Math.min(100, Math.max(1, Number(args.limit) || 20))
        : 20;
      const sliced = all.slice(offset, offset + limit);
      return {
        success: true,
        totalCount,
        returnedCount: sliced.length,
        truncated: offset + sliced.length < totalCount,
        tabs: sliced.map((t) => ({
          tabId: t.id,
          windowId: t.windowId,
          url: t.url || '',
          title: t.title || '',
          active: Boolean(t.active),
        })),
      };
    }

    case 'attach_tab': {
      const tab = await ensureTabExists(args.tabId);
      if (!st.tabs.has(tab.id)) {
        st.tabs.set(tab.id, { borrowed: true, mark: null, workId: st.workId });
      }
      st.currentTabId = tab.id;
      return {
        success: true,
        tabId: tab.id,
        url: tab.url || '',
        title: tab.title || '',
        borrowed: Boolean(st.tabs.get(tab.id)?.borrowed),
      };
    }

    case 'find_tab': {
      if (args.active === true) {
        const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        if (!activeTab) throw new Error('No active foreground tab found');
        if (!st.tabs.has(activeTab.id)) {
          st.tabs.set(activeTab.id, { borrowed: true, mark: null, workId: st.workId });
        }
        st.currentTabId = activeTab.id;
        return {
          success: true,
          url: activeTab.url || '',
          tabId: activeTab.id,
          borrowed: Boolean(st.tabs.get(activeTab.id)?.borrowed),
        };
      }
      const query = String(args.url || '').toLowerCase();
      for (const [tid, meta] of st.tabs.entries()) {
        try {
          const t = await chrome.tabs.get(tid);
          const u = (t.url || '').toLowerCase();
          if (u.includes(query)) {
            st.currentTabId = tid;
            return { success: true, url: t.url || '', tabId: tid, borrowed: Boolean(meta.borrowed) };
          }
        } catch {
          st.tabs.delete(tid);
        }
      }
      throw new Error(`No tab matching '${args.url}' in this session.`);
    }

    case 'mark_tab': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      const entry = st.tabs.get(tabId) || { borrowed: true, mark: null, workId: st.workId };
      entry.mark = args.keep;
      st.tabs.set(tabId, entry);
      return { success: true, managed: true, keep: args.keep, workId: st.workId };
    }

    case 'close_tab': {
      const tabId = getTargetTabId(sessionName, args);
      await detachDebugger(tabId);
      await withTimeout(chrome.tabs.remove(tabId), 4000, `Closing tab ${tabId} timed out`);
      clearTabRuntimeState(tabId);
      st.tabs.delete(tabId);
      if (st.currentTabId === tabId) st.currentTabId = null;
      cleanupEmptySession(sessionName, st);
      return { success: true, closed: true };
    }

    case 'close_session':
    case 'finish_browser_work': {
      const closedTabIds = [];
      const releasedTabIds = [];
      const handoffTabIds = [];
      const failedTabs = [];
      for (const [tid, meta] of Array.from(st.tabs.entries())) {
        if (meta.borrowed || meta.mark === 'deliverable') {
          releasedTabIds.push(tid);
          continue;
        }
        if (meta.mark === 'handoff') {
          handoffTabIds.push(tid);
          continue;
        }
        try {
          await detachDebugger(tid);
          await withTimeout(chrome.tabs.remove(tid), 4000, `Closing tab ${tid} timed out`);
          clearTabRuntimeState(tid);
          st.tabs.delete(tid);
          closedTabIds.push(tid);
        } catch (err) {
          failedTabs.push({ tabId: tid, error: err?.message || String(err) });
        }
      }
      // Session-scoped observation state must not outlive the work.
      for (const [cursorId, cached] of snapshotCursors) {
        if (cached.session === sessionName) snapshotCursors.delete(cursorId);
      }
      for (const baseKey of Array.from(snapshotBaselines.keys())) {
        if (baseKey.startsWith(`${sessionName}:`)) snapshotBaselines.delete(baseKey);
      }
      const groupIdBefore = st.groupId;
      const keepGroup = args.keep_group === true && groupIdBefore != null;
      st.currentTabId = null;
      // Release the (possibly now empty) Chrome group so a later navigate with
      // group_title creates a fresh group instead of reusing a stale groupId.
      st.groupId = keepGroup ? groupIdBefore : null;
      st.workId = makeWorkId();
      const reply = {
        success: true,
        closed: closedTabIds.length,
        closedTabIds,
        releasedTabIds,
        handoffTabIds,
        failedTabs,
        remainingTabIds: Array.from(st.tabs.keys()),
        ...(keepGroup ? { keptGroupId: groupIdBefore } : {}),
      };
      if (!keepGroup) cleanupEmptySession(sessionName, st);
      // Drop empty session state so nothing stale is restored after a restart.
      // When keep_group was requested the group reference stays reachable in memory.
      if (!st.tabs.size && st.currentTabId === null && !keepGroup) sessions.delete(sessionName);
      return reply;
    }

    case 'snapshot': {
      const tabId = getTargetTabId(sessionName, args);
      const targetTab = await ensureTabExists(tabId);
      const cacheKey = snapshotCacheKey(sessionName, tabId, targetTab.url, args);
      const cachedSnapshot = cacheKey ? snapshotCache.get(cacheKey) : null;
      if (cachedSnapshot && cachedSnapshot.expires > Date.now()) return cachedSnapshot.value;
      if (cacheKey) snapshotCache.delete(cacheKey);
      const now = Date.now();
      for (const [id, cached] of snapshotCursors) {
        if (cached.expires <= now) snapshotCursors.delete(id);
      }
      if (args.cursor) {
        const cached = snapshotCursors.get(args.cursor);
        const maxChars = Math.min(60000, Math.max(500, Number(args.max_chars) || 30000));
        if (!cached || cached.tabId !== tabId || cached.session !== sessionName) {
          throw new Error('Snapshot cursor unavailable. Request a fresh snapshot.');
        }
        const chunk = cached.text.slice(cached.offset, cached.offset + maxChars);
        cached.offset += chunk.length;
        const truncated = cached.offset < cached.text.length;
        if (!truncated) snapshotCursors.delete(args.cursor);
        return {
          url: cached.url,
          title: cached.title,
          tree_text: chunk,
          truncated,
          ...(truncated ? { next_cursor: args.cursor } : {}),
        };
      }
      const ariaMode = args.format !== 'tree';
      const snapOpts = {
        interactive: Boolean(args.interactive),
        viewportOnly: Boolean(args.viewport_only),
        collapseRepeats: Boolean(args.collapse_repeats),
        ...(Number.isInteger(args.depth) && args.depth >= 0 ? { depth: args.depth } : {}),
      };
      const scopeSelector = args.selector ? String(args.selector) : null;
      let snap;
      if (args.ref) {
        const parsed = parseRefSelector(args.ref);
        const single = await runInPage(tabId, pageSnapshot, [parsed.localSelector, ariaMode, scopeSelector, snapOpts], 'ISOLATED', {
          frameId: parsed.frameId ?? 0,
        });
        if (parsed.frameId && single) {
          if (Array.isArray(single.tree)) {
            single.tree = single.tree.map((n) => ({ ...n, ref: rewriteRef(n.ref, parsed.frameId), frameId: parsed.frameId }));
          }
          if (typeof single.tree_text === 'string') {
            single.tree_text = single.tree_text.replace(/(^|\n)@e(\d+)(?= )/g, `$1@ef${parsed.frameId}-$2`);
          }
        }
        snap = single;
      } else {
        const frameResults = await runInFrames(tabId, pageSnapshot, [null, ariaMode, scopeSelector, snapOpts], 'ISOLATED', { timeoutMs: 15000 });
        frameResults.sort((a, b) => a.frameId - b.frameId);
        const main = frameResults.find((f) => f.frameId === 0)?.result || frameResults[0]?.result || { url: '', title: '', tree: [], frames: [] };
        const subFrames = frameResults.filter((f) => f.frameId !== 0 && f.result);
        const NODE_LIMIT = 400;
        if (!subFrames.length) {
          snap = main;
        } else if (ariaMode) {
          const textParts = main.tree_text ? [main.tree_text] : [];
          let totalNodes = main.tree_text ? main.tree_text.split('\n').filter(Boolean).length : 0;
          let totalCandidates = Number(main.candidates_total || totalNodes);
          let truncatedNodes = Boolean(main.nodes_truncated);
          for (const sub of subFrames) {
            const rawText = String(sub.result.tree_text || '').trim();
            if (!rawText) continue;
            const rewritten = rawText.replace(/(^|\n)@e(\d+)(?= )/g, `$1@ef${sub.frameId}-$2`);
            const lines = rewritten.split('\n');
            totalCandidates += Number(sub.result.candidates_total || lines.length);
            const remaining = Math.max(0, NODE_LIMIT - totalNodes);
            if (remaining <= 0) {
              truncatedNodes = true;
              continue;
            }
            const kept = lines.slice(0, remaining);
            if (lines.length > remaining || sub.result.nodes_truncated) truncatedNodes = true;
            totalNodes += kept.length;
            textParts.push(`--- iframe frameId=${sub.frameId} (${sub.result.url || ''}) ---\n${kept.join('\n')}`);
          }
          snap = {
            url: main.url,
            title: main.title,
            tree_text: textParts.join('\n'),
            frames: [
              ...(Array.isArray(main.frames) ? main.frames : []),
              ...subFrames.map((s) => ({ frameId: s.frameId, url: s.result.url || '', title: s.result.title || '' })),
            ],
            ...(truncatedNodes ? { nodes_truncated: true, node_limit: NODE_LIMIT, candidates_total: totalCandidates } : {}),
          };
        } else {
          const mergedTree = Array.isArray(main.tree) ? [...main.tree] : [];
          let totalCandidates = Number(main.candidates_total || mergedTree.length);
          let truncatedNodes = Boolean(main.nodes_truncated);
          for (const sub of subFrames) {
            const subNodes = Array.isArray(sub.result.tree) ? sub.result.tree : [];
            totalCandidates += Number(sub.result.candidates_total || subNodes.length);
            if (!subNodes.length) continue;
            for (const n of subNodes) {
              if (mergedTree.length >= NODE_LIMIT) {
                truncatedNodes = true;
                break;
              }
              mergedTree.push({ ...n, ref: rewriteRef(n.ref, sub.frameId), frameId: sub.frameId });
            }
            if (sub.result.nodes_truncated) truncatedNodes = true;
          }
          snap = {
            url: main.url,
            title: main.title,
            tree: mergedTree,
            frames: [
              ...(Array.isArray(main.frames) ? main.frames : []),
              ...subFrames.map((s) => ({ frameId: s.frameId, url: s.result.url || '', title: s.result.title || '' })),
            ],
            ...(truncatedNodes ? { nodes_truncated: true, node_limit: NODE_LIMIT, candidates_total: totalCandidates } : {}),
          };
        }
      }
      if (args.delta && snap) {
        const optKey = `${ariaMode ? 'compact' : 'tree'}:${Boolean(snapOpts.interactive)}:${Boolean(snapOpts.viewportOnly)}:${snapOpts.depth ?? ''}:${scopeSelector || ''}:${args.ref || ''}`;
        const deltaResult = computeSnapshotDelta(sessionName, tabId, optKey, snap, ariaMode);
        if (deltaResult.delta) return deltaResult;
        snap = deltaResult;
      }
      if (ariaMode && snap?.tree_text) {
        const maxChars = Math.min(60000, Math.max(500, Number(args.max_chars) || 60000));
        if (snap.tree_text.length > maxChars) {
          const cursorId = crypto.randomUUID();
          if (snapshotCursors.size >= 16) snapshotCursors.delete(snapshotCursors.keys().next().value);
          snapshotCursors.set(cursorId, {
            tabId, session: sessionName, expires: now + 300000,
            url: snap.url,
            title: snap.title,
            text: snap.tree_text,
            offset: maxChars,
          });
          return {
            url: snap.url,
            title: snap.title,
            tree_text: snap.tree_text.slice(0, maxChars),
            truncated: true,
            next_cursor: cursorId,
            frames: snap.frames,
            ...(snap.nodes_truncated
              ? { nodes_truncated: true, node_limit: snap.node_limit, candidates_total: snap.candidates_total }
              : {}),
          };
        }
      }
      if (cacheKey && snap) {
        snapshotCache.set(cacheKey, { tabId, expires: Date.now() + 250, value: snap });
        if (snapshotCache.size > 32) snapshotCache.delete(snapshotCache.keys().next().value);
      }
      return snap;
    }

    case 'find': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      const maxResults = Math.min(100, Math.max(1, Number(args.max_results) || 40));
      const frameResults = await runInFrames(tabId, pageFind, [args.query || '', maxResults], 'ISOLATED', { timeoutMs: 12000 });
      frameResults.sort((a, b) => a.frameId - b.frameId);
      const matches = [];
      let truncated = frameResults.some((fr) => Boolean(fr.result?.truncated));
      for (const fr of frameResults) {
        const frameMatches = fr.result?.matches || [];
        for (const item of frameMatches) {
          if (matches.length >= maxResults) {
            truncated = true;
            break;
          }
          matches.push(fr.frameId ? { ...item, ref: rewriteRef(item.ref, fr.frameId), frameId: fr.frameId } : item);
        }
        if (matches.length >= maxResults && (fr.result?.truncated || frameMatches.length > maxResults)) truncated = true;
        if (matches.length >= maxResults && truncated) break;
      }
      return { matches, totalMatches: matches.length, ...(truncated ? { truncated: true, result_limit: maxResults } : { truncated: false }) };
    }

    case 'read_page': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      const maxChars = Number(args.max_chars) || 20000;
      const start = Number(args.start) || 0;
      const readMode = args.mode === 'structured' ? 'structured' : 'text';
      if (readMode === 'structured') {
        const explicitFid = args.frame ? parseFrameArg(args.frame) : 0;
        const fid = explicitFid !== null ? explicitFid : 0;
        return await runInPage(tabId, pageRead, [maxChars, start, args.frame || null, 'structured'], 'ISOLATED', { frameId: fid });
      }
      if (args.frame) {
        const explicitFid = parseFrameArg(args.frame);
        if (explicitFid !== null) {
          const res = await runInPage(tabId, pageRead, [maxChars, start, null], 'ISOLATED', { frameId: explicitFid });
          return { ...res, frame: args.frame };
        }
        const mainTry = await runInPage(tabId, pageRead, [maxChars, start, args.frame], 'ISOLATED', { frameId: 0 });
        if (mainTry?.frame) return mainTry;
        const frameResults = await runInFrames(tabId, pageRead, [60000, 0, null], 'ISOLATED', { timeoutMs: 12000 });
        frameResults.sort((a, b) => a.frameId - b.frameId);
        const subFrames = frameResults.filter((f) => f.frameId !== 0 && f.result);
        let picked = null;
        if (/^#f\d+$/.test(args.frame)) {
          const idx = Number(args.frame.slice(2)) - 1;
          picked = subFrames[idx] || null;
        } else {
          const q = String(args.frame).toLowerCase();
          picked = subFrames.find((f) => String(f.result.url || '').toLowerCase().includes(q));
        }
        if (picked) {
          const fullText = String(picked.result.text || '');
          const offset = Math.max(0, start);
          const limit = Math.min(60000, Math.max(200, maxChars));
          const slice = fullText.slice(offset, offset + limit);
          const complete = offset + slice.length >= fullText.length;
          return {
            url: picked.result.url,
            title: picked.result.title,
            text: slice,
            complete,
            totalLength: fullText.length,
            ...(complete ? {} : { nextStart: offset + slice.length }),
            frame: args.frame,
            frameId: picked.frameId,
          };
        }
        return mainTry;
      }

      const frameResults = await runInFrames(tabId, pageRead, [60000, 0, null], 'ISOLATED', { timeoutMs: 12000 });
      frameResults.sort((a, b) => a.frameId - b.frameId);
      const main = frameResults.find((f) => f.frameId === 0)?.result || frameResults[0]?.result;
      if (!main) return { url: '', title: '', text: '', complete: true, totalLength: 0 };
      const subChunks = [];
      for (const fr of frameResults) {
        if (fr.frameId === 0) continue;
        const subText = String(fr.result?.text || '').trim();
        if (subText) subChunks.push(`[iframe frameId=${fr.frameId} ${fr.result?.url || ''}]\n${subText}`);
      }
      if (!subChunks.length && start === 0 && main.totalLength <= maxChars) {
        return main;
      }
      const combined = subChunks.length ? [main.text, ...subChunks].filter(Boolean).join('\n\n') : main.text;
      const offset = Math.max(0, start);
      const limit = Math.min(60000, Math.max(200, maxChars));
      const slice = combined.slice(offset, offset + limit);
      const complete = offset + slice.length >= combined.length;
      return {
        url: main.url,
        title: main.title,
        text: slice,
        complete,
        totalLength: combined.length,
        ...(complete ? {} : { nextStart: offset + slice.length }),
      };
    }

    case 'wait': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      const waitRes = await waitAcrossFrames(tabId, args);
      if (args.snapshot) {
        try {
          waitRes.observation = await executeCommand('snapshot', { tabId }, sessionName);
        } catch (err) {
          waitRes.page_snapshot_error = err?.message || String(err);
        }
      }
      return waitRes;
    }

    case 'click': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      const dialogSpec = normalizeDialogOption(args);
      const clickOpts = { force: Boolean(args.force) };
      const clickOutcome = await withOptionalDialogHandler(tabId, dialogSpec, async () => {
        await maybeRenderAiCursor(tabId, args, sessionName, 'Clicking...', { ripple: true });
        const target = await runOnTargetElement(tabId, args.selector, pageResolveClick, [clickOpts], {
          frame: args.frame,
          timeoutMs: 12000,
        });
        if (!target.res?.success) throw new Error(target.res?.error || 'Click failed');
        return {
          ...target.res,
          ...(target.frameId ? { frameId: target.frameId } : {}),
        };
      });
      if (!args.wait_for) {
        if (args.snapshot) {
          try {
            clickOutcome.observation = await executeCommand('snapshot', { tabId, interactive: true }, sessionName);
          } catch {}
        }
        return await addWriteSummary(tabId, clickOutcome, args.selector);
      }
      // The click has happened. Observation errors must not invite a second click.
      try {
        const wait = await waitAcrossFrames(tabId, {
          selector: args.wait_for,
          timeout_ms: args.timeout_ms,
          visible: true,
        });
        if (wait.timedOut) return await addWriteSummary(tabId, { ...clickOutcome, wait }, args.selector);
        const obsFrameId = Number.isInteger(wait.frameId) ? wait.frameId : 0;
        const observation = await runInPage(tabId, pageSnapshot, [null, false, args.wait_for], 'ISOLATED', {
          frameId: obsFrameId,
        });
        return await addWriteSummary(tabId, { ...clickOutcome, wait, observation }, args.selector);
      } catch (error) {
        return await addWriteSummary(tabId, { ...clickOutcome, observation_error: error.message }, args.selector);
      }
    }

    case 'fill': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      await maybeRenderAiCursor(tabId, args, sessionName, 'Filling...');
      const valStr = String(args.value ?? '');
      let fillOutcome;
      if (args.type === true || args.mode === 'type') {
        const clearFirst = args.clear !== false;
        let prep = null;
        await withForegroundForInput(tabId, async () => {
          const wasAttached = attachedDebuggers.has(tabId);
          try {
            await ensureDebugger(tabId, 5000);
            await cdpSend(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
            await new Promise((r) => setTimeout(r, 20));
            prep = await runOnTargetElement(tabId, args.selector, pagePrepareTypeFocus, [clearFirst], {
              frame: args.frame,
              timeoutMs: 12000,
            });
            if (!prep.res?.success) throw new Error(prep.res?.error || 'Fill target not found');
            if (prep.res.tag === 'select') {
              const selected = await runOnTargetElement(tabId, args.selector, pageResolveFill, [valStr], {
                frame: args.frame,
                timeoutMs: 12000,
              });
              if (!selected.res?.success) throw new Error(selected.res?.error || 'Select fill failed');
              prep.res = { ...prep.res, ...selected.res };
              return;
            }
            const delayMs = args.delay_ms != null
              ? Math.min(100, Math.max(0, Number(args.delay_ms) || 0))
              : 8;
            await typeTextViaCdp(tabId, valStr, delayMs, Boolean(args.press_enter));
          } finally {
            if (!wasAttached && !networkCaptures.get(tabId)?.active) await detachDebugger(tabId);
          }
        });
        fillOutcome = {
          success: true,
          tag: prep.res.tag,
          mode: prep.res.tag === 'select' ? 'select' : 'type',
          typedLength: valStr.length,
          ...(prep.frameId ? { frameId: prep.frameId } : {}),
        };
      } else {
        const target = await runOnTargetElement(tabId, args.selector, pageResolveFill, [valStr], {
          frame: args.frame,
          timeoutMs: 12000,
        });
        if (!target.res?.success) throw new Error(target.res?.error || 'Fill failed');
        if (args.press_enter) {
          await withForegroundForInput(tabId, async () => {
            const wasAttached = attachedDebuggers.has(tabId);
            try {
              await cdpSend(tabId, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
              await cdpSend(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
            } finally {
              if (!wasAttached && !networkCaptures.get(tabId)?.active) await detachDebugger(tabId);
            }
          });
        }
        fillOutcome = {
          ...target.res,
          ...(target.frameId ? { frameId: target.frameId } : {}),
        };
      }
      if (args.snapshot) {
        try {
          fillOutcome.observation = await executeCommand('snapshot', { tabId, interactive: true }, sessionName);
        } catch {}
      }
      return await addWriteSummary(tabId, fillOutcome, args.selector);
    }

    case 'fill_form': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      const rawFields = Array.isArray(args.fields) ? args.fields : (Array.isArray(args.elements) ? args.elements : []);
      if (!rawFields.length) throw new Error('fill_form requires a non-empty fields array');
      await maybeRenderAiCursor(tabId, args, sessionName, 'Filling...', { selector: rawFields[0]?.selector });
      const stopOnError = args.stop_on_error !== false;
      const canFastSingleCall = rawFields.every((f) => {
        if (!f || f.type === true || f.frame != null) return false;
        const parsed = parseRefSelector(String(f.selector || ''));
        return !parsed.isRef || parsed.frameId === 0;
      });

      let results = [];
      let failed = null;
      if (canFastSingleCall) {
        const localRes = await runInPage(tabId, pageFillFormLocal, [rawFields, stopOnError], 'ISOLATED', {
          timeoutMs: 15000,
          frameId: 0,
        });
        if (localRes?.ok) {
          results = localRes.results || [];
        } else if (localRes?.failed?.notFound) {
          // Some selector wasn't in frame 0 (e.g. iframe); fall back to multi-frame resolution
          // for remaining fields starting at the failed index.
          results = (localRes.results || []).filter((r) => r.ok);
          for (let i = results.length; i < rawFields.length; i++) {
            const f = rawFields[i];
            try {
              const r = await executeCommand('fill', {
                tabId,
                selector: f.selector,
                value: String(f.value ?? ''),
                type: Boolean(f.type),
                frame: f.frame,
              }, sessionName);
              results.push({ index: i, selector: f.selector, ok: true, mode: r.mode });
            } catch (err) {
              failed = { index: i, selector: f.selector, ok: false, error: err?.message || String(err) };
              results.push(failed);
              if (stopOnError) break;
            }
          }
        } else {
          results = localRes?.results || [];
          failed = localRes?.failed || { error: 'fill_form failed' };
        }
      } else {
        for (let i = 0; i < rawFields.length; i++) {
          const f = rawFields[i];
          try {
            const r = await executeCommand('fill', {
              tabId,
              selector: f.selector,
              value: String(f.value ?? ''),
              type: Boolean(f.type),
              frame: f.frame,
            }, sessionName);
            results.push({ index: i, selector: f.selector, ok: true, mode: r.mode });
          } catch (err) {
            failed = { index: i, selector: f.selector, ok: false, error: err?.message || String(err) };
            results.push(failed);
            if (stopOnError) break;
          }
        }
      }

      if (failed && stopOnError) {
        throw new Error(`fill_form failed at [${failed.index}] ${failed.selector}: ${failed.error}`);
      }

      let submitResult = null;
      if (args.submit) {
        submitResult = await executeCommand('click', {
          tabId,
          selector: args.submit,
          dialog: args.dialog,
        }, sessionName);
      }
      const out = {
        success: !failed,
        completed: results.filter((r) => r.ok).length,
        total: rawFields.length,
        ...(failed ? { failed } : {}),
        ...(submitResult ? { submit: submitResult } : {}),
      };
      if (args.snapshot) {
        try {
          out.observation = await executeCommand('snapshot', { tabId, interactive: true }, sessionName);
        } catch {}
      }
      return await addWriteSummary(tabId, out, rawFields[0]?.selector || args.submit);
    }

    case 'drag': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      const sourceSel = args.source || args.from || args.selector;
      if (!sourceSel) throw new Error('Specify source selector for drag');
      const srcTarget = await runOnTargetElement(tabId, sourceSel, pageLocateRect, [], {
        frame: args.frame,
        timeoutMs: 10000,
      });
      const srcRect = srcTarget.res;
      if (!srcRect?.found) throw new Error(`Source element not found: ${sourceSel}`);

      let endX;
      let endY;
      const targetSel = args.target || args.to || args.target_selector;
      if (targetSel) {
        const dstTarget = await runOnTargetElement(tabId, targetSel, pageLocateRect, [], {
          frame: args.frame,
          timeoutMs: 10000,
        });
        const dstRect = dstTarget.res;
        if (!dstRect?.found) throw new Error(`Target element not found: ${targetSel}`);
        endX = dstRect.x;
        endY = dstRect.y;
      } else if (args.delta_x != null || args.delta_y != null) {
        endX = srcRect.x + (Number(args.delta_x) || 0);
        endY = srcRect.y + (Number(args.delta_y) || 0);
      } else if (Number.isFinite(Number(args.target_x)) && Number.isFinite(Number(args.target_y))) {
        endX = Number(args.target_x);
        endY = Number(args.target_y);
      } else {
        throw new Error('Specify target selector, delta_x/delta_y, or target_x/target_y for drag');
      }

      const steps = Math.min(40, Math.max(2, Math.round(Number(args.steps) || 12)));
      await maybeRenderAiCursor(tabId, args, sessionName, 'Dragging...', { x: endX, y: endY });
      await withForegroundForInput(tabId, async () => {
        const wasAttached = attachedDebuggers.has(tabId);
        try {
          await ensureDebugger(tabId, 5000);
          await cdpSend(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
          await cdpSend(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: srcRect.x, y: srcRect.y });
          await cdpSend(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: srcRect.x, y: srcRect.y, button: 'left', clickCount: 1 });
          for (let i = 1; i <= steps; i++) {
            const t = i / steps;
            const curX = srcRect.x + (endX - srcRect.x) * t;
            const curY = srcRect.y + (endY - srcRect.y) * t;
            await cdpSend(tabId, 'Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: curX,
              y: curY,
              button: 'left',
              buttons: 1,
            });
            await new Promise((r) => setTimeout(r, 12));
          }
          await cdpSend(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: endX, y: endY, button: 'left', clickCount: 1 });
        } finally {
          if (!wasAttached && !networkCaptures.get(tabId)?.active) await detachDebugger(tabId);
        }
      });
      const dragOut = {
        success: true,
        from: { x: srcRect.x, y: srcRect.y },
        to: { x: endX, y: endY },
        steps,
      };
      if (args.snapshot) {
        try {
          dragOut.observation = await executeCommand('snapshot', { tabId, interactive: true }, sessionName);
        } catch {}
      }
      return dragOut;
    }

    case 'list_downloads': {
      if (!chrome.downloads?.search) throw new Error('chrome.downloads permission is unavailable');
      const items = await chrome.downloads.search({ orderBy: ['-startTime'], limit: Math.min(50, Math.max(1, Number(args.limit) || 10)) });
      return {
        success: true,
        downloads: items.map((d) => ({
          id: d.id,
          filename: d.filename || '',
          url: d.url || '',
          finalUrl: d.finalUrl || d.url || '',
          mime: d.mime || '',
          state: d.state || 'in_progress',
          bytesReceived: d.bytesReceived ?? 0,
          totalBytes: d.totalBytes ?? -1,
          startTime: d.startTime || '',
        })),
      };
    }

    case 'wait_for_download': {
      if (!chrome.downloads?.search) throw new Error('chrome.downloads permission is unavailable');
      const timeoutMs = Math.min(60000, Math.max(500, Number(args.timeout_ms) || 15000));
      const deadline = Date.now() + timeoutMs;
      const sinceMs = args.include_existing === true
        ? 0
        : (Number.isFinite(Number(args.since_ms)) ? Number(args.since_ms) : Date.now() - 15000);
      const nameFilter = String(args.filename_includes || args.filename || '').toLowerCase();
      const urlFilter = String(args.url_includes || '').toLowerCase();

      const matchItem = (d) => {
        if (!d) return false;
        const startMs = d.startTime ? Date.parse(d.startTime) : (d.createdAtMs || 0);
        if (sinceMs > 0 && Number.isFinite(startMs) && startMs < sinceMs) return false;
        if (nameFilter && !String(d.filename || '').toLowerCase().includes(nameFilter)) return false;
        if (urlFilter && !String(d.url || d.finalUrl || '').toLowerCase().includes(urlFilter)) return false;
        return true;
      };

      while (Date.now() < deadline) {
        const searched = await chrome.downloads.search({ orderBy: ['-startTime'], limit: 20 });
        const merged = [...searched];
        for (const tracked of recentDownloads.values()) {
          if (!merged.some((m) => m.id === tracked.id)) merged.push(tracked);
        }
        const hit = merged.find(matchItem);
        if (hit) {
          if (hit.state === 'interrupted') {
            throw new Error(`Download interrupted: ${hit.error || 'unknown'}`);
          }
          if (hit.state === 'complete' && hit.filename) {
            return {
              success: true,
              id: hit.id,
              filename: hit.filename,
              url: hit.url || '',
              finalUrl: hit.finalUrl || hit.url || '',
              mime: hit.mime || '',
              bytesReceived: hit.bytesReceived ?? 0,
              totalBytes: hit.totalBytes ?? -1,
              state: 'complete',
            };
          }
        }
        await new Promise((r) => setTimeout(r, 80));
      }
      throw new Error(`Timed out waiting for download after ${timeoutMs}ms`);
    }

    case 'handle_dialog': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      const actionStr = String(args.action || (args.accept === false ? 'dismiss' : 'accept')).toLowerCase();
      const accept = actionStr !== 'dismiss' && actionStr !== 'cancel' && args.accept !== false;
      const promptText = args.promptText ?? args.prompt_text ?? args.text;
      const params = { accept };
      if (promptText !== undefined && promptText !== null) params.promptText = String(promptText);
      const wasAttached = attachedDebuggers.has(tabId);
      try {
        await cdpSend(tabId, 'Page.enable', {}, 5000);
        await cdpSend(tabId, 'Page.handleJavaScriptDialog', params, 5000);
        return {
          success: true,
          action: accept ? 'accept' : 'dismiss',
          detached: !wasAttached && !networkCaptures.get(tabId)?.active,
        };
      } finally {
        if (!wasAttached && !networkCaptures.get(tabId)?.active) {
          await detachDebugger(tabId);
        }
      }
    }

    case 'evaluate': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      const evalTimeout = Number(args.timeout_ms) > 0 ? Math.min(60000, Number(args.timeout_ms)) : 10000;
      const frameId = parseFrameArg(args.frame) ?? 0;
      const dialogSpec = normalizeDialogOption(args);
      return await withOptionalDialogHandler(tabId, dialogSpec, async () => {
        const res = await runInPage(tabId, pageEval, [args.code], 'MAIN', { timeoutMs: evalTimeout, frameId });
        if (res?.cspBlocked) {
          // Strict page CSP / Trusted Types forbids string eval. Fall back to the debugger
          // (V8 inspector is not subject to page CSP) and detach right away if we attached it.
          const wasAttached = attachedDebuggers.has(tabId);
          try {
            const code = String(args.code);
            let out = await cdpSend(tabId, 'Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true, userGesture: true }, evalTimeout);
            if (out?.exceptionDetails?.exception?.className === 'SyntaxError') {
              out = await cdpSend(tabId, 'Runtime.evaluate', { expression: `(function(){ ${code}\n})()`, awaitPromise: true, returnByValue: true, userGesture: true }, evalTimeout);
            }
            if (out?.exceptionDetails) {
              throw new Error(out.exceptionDetails.exception?.description || out.exceptionDetails.text || 'Evaluate failed');
            }
            const value = out?.result?.value;
            return { type: typeof value, value, via: 'cdp' };
          } finally {
            if (!wasAttached && !networkCaptures.get(tabId)?.active && !dialogSpec) await detachDebugger(tabId);
          }
        }
        if (!res?.ok) throw new Error(res?.error || 'Evaluate failed');
        return { type: typeof res.value, value: res.value };
      });
    }

    case 'hover': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      if (!args.selector) throw new Error('Specify selector for hover');
      const target = await runOnTargetElement(tabId, args.selector, pageLocateRect, [], {
        frame: args.frame,
        timeoutMs: 10000,
      });
      const rect = target.res;
      if (!rect?.found) throw new Error(`Element not found: ${args.selector}`);
      await maybeRenderAiCursor(tabId, args, sessionName, 'Hovering...', { x: rect.x, y: rect.y });
      await withForegroundForInput(tabId, async () => {
        await cdpSend(tabId, 'Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: rect.x,
          y: rect.y,
        });
      });
      return { success: true, selector: args.selector, x: rect.x, y: rect.y };
    }

    case 'scroll': {
      const tabId = getTargetTabId(sessionName, args);
      const tab = await ensureTabExists(tabId);
      if (args.to !== undefined && args.to !== null && String(args.to).trim() !== '') {
        const to = String(args.to).trim();
        if (to === 'top' || to === 'bottom') {
          const frameId = parseFrameArg(args.frame) ?? 0;
          const res = await runInPage(tabId, pageScrollToTarget, [to], 'ISOLATED', { timeoutMs: 10000, frameId });
          if (!res?.found) throw new Error(`Element not found: ${to}`);
          return {
            success: true,
            scrollY: res.scrollY,
            maxScrollY: res.maxScrollY,
            scrollPercent: res.scrollPercent,
          };
        }
        const target = await runOnTargetElement(tabId, to, pageScrollToTarget, [], {
          frame: args.frame,
          timeoutMs: 10000,
        });
        if (!target.res?.found) throw new Error(`Element not found: ${to}`);
        return {
          success: true,
          scrollY: target.res.scrollY,
          maxScrollY: target.res.maxScrollY,
          scrollPercent: target.res.scrollPercent,
        };
      }
      const rawDelta = args.delta_y !== undefined && args.delta_y !== null ? Number(args.delta_y) : 400;
      const deltaY = Number.isFinite(rawDelta) ? rawDelta : 400;
      const steps = Math.min(100, Math.max(1, Math.round(Number(args.steps) || 1)));
      const rawInterval = args.interval_ms !== undefined && args.interval_ms !== null ? Number(args.interval_ms) : 35;
      const intervalMs = Math.min(200, Math.max(0, Number.isFinite(rawInterval) ? rawInterval : 35));
      if (!tab.active && !attachedDebuggers.has(tabId)) {
        const frameId = parseFrameArg(args.frame) ?? 0;
        const metrics = await runInPage(tabId, pageScrollByDelta, [deltaY, steps, intervalMs], 'ISOLATED', {
          timeoutMs: Math.max(10000, steps * intervalMs + 5000),
          frameId,
        });
        return {
          success: true,
          scrollY: metrics.scrollY,
          maxScrollY: metrics.maxScrollY,
          scrollPercent: metrics.scrollPercent,
        };
      }
      let dispatched = 0;
      for (let i = 0; i < steps; i += 1) {
        const stepDelta = i === steps - 1 ? deltaY - dispatched : deltaY / steps;
        dispatched += stepDelta;
        await cdpSend(tabId, 'Input.dispatchMouseEvent', {
          type: 'mouseWheel',
          x: 200,
          y: 200,
          deltaX: 0,
          deltaY: stepDelta,
        });
        if (i < steps - 1 && intervalMs > 0) {
          await new Promise((r) => setTimeout(r, intervalMs));
        }
      }
      const metrics = await runInPage(tabId, pageScrollMetrics, [], 'ISOLATED', { timeoutMs: 8000 });
      return {
        success: true,
        scrollY: metrics.scrollY,
        maxScrollY: metrics.maxScrollY,
        scrollPercent: metrics.scrollPercent,
      };
    }

    case 'motion_observe': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      const cmd = args.cmd;
      if (cmd === 'start') {
        const target = args.target && String(args.target).trim() ? String(args.target).trim() : 'body';
        const includeSubtree = args.include_subtree !== false;
        const maxDuration = Math.min(30000, Math.max(300, Number(args.max_duration_ms) || 15000));
        const id = crypto.randomUUID();
        await runInPage(
          tabId,
          armMotionProbe,
          [{
            id,
            mode: 'observe',
            targetSelector: target,
            duration: maxDuration,
            includeSubtree,
            maxFrames: 600,
          }],
          'ISOLATED',
        );
        return {
          success: true,
          cmd: 'start',
          target,
          include_subtree: includeSubtree,
          max_duration_ms: maxDuration,
          tabId,
        };
      }
      if (cmd === 'stop') {
        return await runInPage(tabId, motionProbeResult, [null, 'stop_observe'], 'ISOLATED');
      }
      throw new Error(`Unknown motion_observe cmd: ${cmd}`);
    }

    case 'motion_test': {
      const tabId = getTargetTabId(sessionName, args);
      const actionType = ['click', 'hover', 'scroll'].includes(args.action) ? args.action : 'click';
      if (!args.target) throw new Error('Specify target selector');
      if (actionType !== 'scroll' && !args.trigger) throw new Error('Specify trigger selector for click/hover motion_test');
      const duration = Math.min(5000, Math.max(300, Number(args.duration_ms) || 1800));
      const settle = Math.min(duration, Math.max(50, Number(args.settle_ms) || 200));
      const capture = args.screenshots !== false;
      const includeSubtree = args.include_subtree !== false;
      const screenshots = [];
      const errors = [];
      async function capturePhase(phase) {
        if (!capture) return;
        try {
          const image = await cdpSend(tabId, 'Page.captureScreenshot', { format: 'png' });
          screenshots.push({ phase, base64: image.data });
        } catch (error) { errors.push({ phase, message: error.message }); }
      }
      const id = crypto.randomUUID();
      await runInPage(
        tabId,
        armMotionProbe,
        [{
          id,
          mode: 'test',
          triggerSelector: args.trigger || '',
          targetSelector: args.target,
          duration,
          settle,
          actionType,
          includeSubtree,
          maxFrames: 0,
        }],
        'ISOLATED',
      );
      let acted = false;
      try {
        await capturePhase('before_action');
        if (actionType === 'click') {
          await executeCommand('mouse_click', { tabId, selector: args.trigger }, sessionName);
        } else if (actionType === 'hover') {
          await executeCommand('hover', { tabId, selector: args.trigger }, sessionName);
        } else if (actionType === 'scroll') {
          const deltaY = Number(args.scroll_y) || 400;
          await runInPage(tabId, motionProbeResult, [id, 'start_now'], 'ISOLATED');
          await executeCommand('scroll', { tabId, delta_y: deltaY }, sessionName);
        }
        acted = true;
        await runInPage(tabId, motionProbeResult, [id, 'dispatch_complete'], 'ISOLATED');
        if (capture && await runInPage(tabId, motionProbeResult, [id, 'changed'], 'ISOLATED')) {
          await capturePhase('after_first_change');
        }
        const result = await runInPage(tabId, motionProbeResult, [id, 'done'], 'ISOLATED', { timeoutMs: duration + 5000 });
        await capturePhase('after_observation');
        return { ...result, duration_ms: duration, settle_ms: settle, screenshots, capture_errors: errors };
      } catch (error) {
        if (!acted) throw error;
        return { status: 'observation_lost', action_dispatched: true, error: error.message, screenshots, capture_errors: errors };
      } finally {
        await runInPage(tabId, motionProbeResult, [id, 'cancel'], 'ISOLATED').catch(() => {});
      }
    }

    case 'mouse_click': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      const target = await runOnTargetElement(tabId, args.selector, pageLocateRect, [], {
        frame: args.frame,
        timeoutMs: 10000,
      });
      const rect = target.res;
      if (!rect?.found) throw new Error(`Element not found: ${args.selector}`);
      const dialogSpec = normalizeDialogOption(args);
      return await withForegroundForInput(tabId, async () => {
        return await withOptionalDialogHandler(tabId, dialogSpec, async () => {
          if (args.focus_emulation) {
            await cdpSend(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true });
          }
          await cdpSend(tabId, 'Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: rect.x,
            y: rect.y,
          });
          await cdpSend(tabId, 'Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: rect.x,
            y: rect.y,
            button: 'left',
            clickCount: 1,
          });
          await cdpSend(tabId, 'Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: rect.x,
            y: rect.y,
            button: 'left',
            clickCount: 1,
          });
          return { success: true, tag: rect.tag, text: rect.text, x: rect.x, y: rect.y };
        });
      });
    }

    case 'send_keys': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      const dialogSpec = normalizeDialogOption(args);
      const wasAttached = attachedDebuggers.has(tabId);
      return await withForegroundForInput(tabId, async () => {
        try {
          return await withOptionalDialogHandler(tabId, dialogSpec, async () => {
            if (args.focus_emulation || typeof args.text === 'string') {
              await ensureDebugger(tabId, 5000);
              await cdpSend(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
            }
            if (args.selector) {
              const focused = await runOnTargetElement(tabId, args.selector, pagePrepareTypeFocus, [false], {
                frame: args.frame,
                timeoutMs: 8000,
              });
              if (!focused.res?.success) throw new Error(focused.res?.error || `Element not found: ${args.selector}`);
            }
            const repeat = Math.min(20, Math.max(1, Number(args.repeat) || 1));
            const ua = typeof navigator !== 'undefined' ? (navigator.userAgent || '') : '';
            const os = /mac/i.test(ua) ? 'mac' : (/win/i.test(ua) ? 'win' : 'linux');
            if (typeof args.text === 'string' && args.text.length > 0 && !args.keys) {
              for (let i = 0; i < repeat; i += 1) {
                await cdpSend(tabId, 'Input.insertText', { text: args.text });
              }
              return { success: true, dispatched: args.text, mode: 'insertText', repeat, os };
            }
            const raw = String(args.keys ?? '');
            if (!raw) throw new Error('Specify keys or text for send_keys');
            const resolved = resolveKeySpec(raw, ua);
            for (let i = 0; i < repeat; i += 1) {
              await cdpSend(tabId, 'Input.dispatchKeyEvent', {
                type: 'keyDown',
                modifiers: resolved.modifiers,
                ...resolved.keyDown,
              });
              await cdpSend(tabId, 'Input.dispatchKeyEvent', {
                type: 'keyUp',
                modifiers: resolved.modifiers,
                ...resolved.keyUp,
              });
            }
            return { success: true, dispatched: raw, repeat, os: resolved.os };
          });
        } finally {
          if (!wasAttached && !networkCaptures.get(tabId)?.active && !dialogSpec) {
            await detachDebugger(tabId);
          }
        }
      });
    }

    case 'screenshot': {
      const tabId = getTargetTabId(sessionName, args);
      const tab = await ensureTabExists(tabId);
      const format = args.format === 'jpeg' ? 'jpeg' : 'png';
      const quality = format === 'jpeg' ? Math.min(100, Math.max(1, Number(args.quality) || 80)) : undefined;
      const fullPage = args.full_page === true;
      const hideUiForShot = args.include_cursor !== true;
      let uiHiddenCount = 0;

      if (hideUiForShot) {
        try {
          uiHiddenCount = await runInPage(tabId, () => {
            const els = document.querySelectorAll('[data-tabbeam-ui]');
            if (!els.length) return 0;
            for (const el of els) {
              el.dataset.tabbeamPrevVis = el.style.visibility || '';
              el.style.visibility = 'hidden';
            }
            return els.length;
          }, [], 'ISOLATED', { frameId: 0, timeoutMs: 2000 }) || 0;
        } catch {}
      }

      try {
        if (args.selector) {
          const target = await runOnTargetElement(tabId, args.selector, pageLocateRect, [], {
            frame: args.frame,
            timeoutMs: 10000,
          });
          const rect = target.res;
          if (!rect?.found) throw new Error(`Element not found: ${args.selector}`);
          const wasAttached = attachedDebuggers.has(tabId);
          try {
            const res = await cdpSend(tabId, 'Page.captureScreenshot', {
              format,
              ...(quality ? { quality } : {}),
              clip: {
                x: Math.max(0, rect.x - rect.width / 2),
                y: Math.max(0, rect.y - rect.height / 2),
                width: Math.max(1, rect.width),
                height: Math.max(1, rect.height),
                scale: 1,
              },
            });
            return { base64: res.data, format, pageTitle: tab.title || 'element' };
          } finally {
            if (!wasAttached && !networkCaptures.get(tabId)?.active) await detachDebugger(tabId);
          }
        }

        if (!fullPage && tab.active && !attachedDebuggers.has(tabId)) {
          try {
            const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
              format,
              ...(quality ? { quality } : {}),
            });
            const base64 = dataUrl.split(',')[1] || '';
            if (base64) return { base64, format, pageTitle: tab.title || 'screenshot' };
          } catch {
            // Fall back to CDP when the window is minimized, occluded, or captureVisibleTab fails.
          }
        }

        const wasAttached = attachedDebuggers.has(tabId);
        try {
          const res = await cdpSend(tabId, 'Page.captureScreenshot', {
            format,
            ...(quality ? { quality } : {}),
            ...(fullPage ? { captureBeyondViewport: true } : {}),
          });
          return {
            base64: res.data,
            format,
            pageTitle: tab.title || 'screenshot',
            ...(fullPage ? { full_page: true } : {}),
          };
        } finally {
          if (!wasAttached && !networkCaptures.get(tabId)?.active) await detachDebugger(tabId);
        }
      } finally {
        if (uiHiddenCount > 0) {
          try {
            await runInPage(tabId, () => {
              for (const el of document.querySelectorAll('[data-tabbeam-ui]')) {
                el.style.visibility = el.dataset.tabbeamPrevVis || '';
                delete el.dataset.tabbeamPrevVis;
              }
            }, [], 'ISOLATED', { frameId: 0, timeoutMs: 2000 });
          } catch {}
        }
      }
    }

    case 'save_as_pdf': {
      const tabId = getTargetTabId(sessionName, args);
      const tab = await ensureTabExists(tabId);
      const paperDims = {
        letter: [8.5, 11],
        a4: [8.27, 11.69],
        legal: [8.5, 14],
        a3: [11.69, 16.54],
        tabloid: [11, 17],
      };
      const [paperWidth, paperHeight] = paperDims[String(args.paper_format || 'letter').toLowerCase()] || paperDims.letter;
      const res = await cdpSend(tabId, 'Page.printToPDF', {
        landscape: Boolean(args.landscape),
        scale: Math.min(2, Math.max(0.1, Number(args.scale) || 1)),
        printBackground: args.print_background !== false,
        paperWidth,
        paperHeight,
      });
      return { base64: res.data, pageTitle: tab.title || 'page' };
    }

    case 'network': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      const cmd = args.cmd;
      if (cmd === 'start') {
        await cdpSend(tabId, 'Network.enable', {});
        networkCaptures.set(tabId, { active: true, requests: new Map(), order: [] });
        return { success: true, cmd: 'start', tabId };
      }
      if (cmd === 'stop') {
        const cap = networkCaptures.get(tabId);
        if (cap) cap.active = false;
        try { await cdpSend(tabId, 'Network.disable', {}); } catch {}
        return { success: true, cmd: 'stop', tabId };
      }
      if (cmd === 'list') {
        const cap = networkCaptures.get(tabId);
        const filter = String(args.filter || '').toLowerCase();
        const items = cap
          ? cap.order
              .map((id) => cap.requests.get(id))
              .filter((r) => r && (!filter || r.url.toLowerCase().includes(filter)))
              .map(({ requestId, url, method, status, mimeType, completed }) => ({
                requestId,
                url,
                method,
                status,
                mimeType,
                completed,
              }))
          : [];
        return { count: items.length, requests: items };
      }
      if (cmd === 'detail') {
        const cap = networkCaptures.get(tabId);
        const rec = cap?.requests.get(args.requestId);
        if (!rec) throw new Error(`Request not found: ${args.requestId}`);
        let body = null;
        let bodyError = null;
        if (cap.active) {
          try {
            const resp = await cdpSend(tabId, 'Network.getResponseBody', { requestId: args.requestId });
            body = resp.base64Encoded ? `[base64 len=${resp.body?.length || 0}]` : redactBody(resp.body);
          } catch (err) {
            bodyError = err?.message || String(err);
          }
        } else {
          bodyError = 'Network capture already stopped';
        }
        return { ...rec, body, ...(bodyError ? { bodyError } : {}) };
      }
      throw new Error(`Unknown network cmd: ${cmd}`);
    }

    case 'upload': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      const files = Array.isArray(args.files) ? args.files : [];
      if (!files.length) throw new Error('Missing files array');
      // Per-call marker so concurrent uploads on the same page cannot locate each
      // other's element, and cleanup always runs even when a CDP step throws.
      const marker = crypto.randomUUID();
      const markerSelector = `[data-tabbeam-upload-target="${marker}"]`;
      let targetFrameId = 0;
      let node;
      try {
        const taggedRes = await runOnTargetElement(
          tabId,
          args.selector,
          (sel, token) => {
            const getShadowRoot = (el) => {
              if (!el || el.nodeType !== 1) return null;
              if (el.shadowRoot) return el.shadowRoot;
              try {
                if (typeof chrome !== 'undefined' && chrome.dom && typeof chrome.dom.openOrClosedShadowRoot === 'function') {
                  return chrome.dom.openOrClosedShadowRoot(el) || null;
                }
              } catch {}
              return null;
            };
            const findDeep = (rootNode, s) => {
              if (!rootNode || !s) return null;
              if (typeof rootNode.querySelector === 'function') {
                try {
                  const direct = rootNode.querySelector(s);
                  if (direct) return direct;
                } catch {}
              }
              const queue = [];
              const rootSr = getShadowRoot(rootNode);
              if (rootSr) queue.push(rootSr);
              if (typeof rootNode.querySelectorAll === 'function') {
                const all = rootNode.querySelectorAll('*');
                for (let i = 0; i < all.length; i++) {
                  const sr = getShadowRoot(all[i]);
                  if (sr) queue.push(sr);
                }
              }
              for (let i = 0; i < queue.length; i++) {
                const sr = queue[i];
                try {
                  const hit = sr.querySelector(s);
                  if (hit) return hit;
                } catch {}
                const nested = sr.querySelectorAll('*');
                for (let j = 0; j < nested.length; j++) {
                  const sr2 = getShadowRoot(nested[j]);
                  if (sr2) queue.push(sr2);
                }
              }
              return null;
            };
            const el = sel.startsWith('@e') ? window.__tabbeamRefs?.get(sel) : findDeep(document, sel);
            if (!el) return { notFound: true };
            el.setAttribute('data-tabbeam-upload-target', token);
            return { tagged: true };
          },
          [marker],
          { frame: args.frame, timeoutMs: 10000 },
        );
        targetFrameId = taggedRes.frameId;
        if (!taggedRes.res?.tagged) throw new Error(`Upload input not found: ${args.selector}`);
        const doc = await cdpSend(tabId, 'DOM.getDocument', { depth: -1, pierce: true });
        node = await cdpSend(tabId, 'DOM.querySelector', {
          nodeId: doc.root.nodeId,
          selector: markerSelector,
        });
        if (!node?.nodeId) {
          const flat = await cdpSend(tabId, 'DOM.getFlattenedDocument', { depth: -1, pierce: true }).catch(() => null);
          const found = (flat?.nodes || []).find((n) => {
            const attrs = n.attributes || [];
            for (let i = 0; i < attrs.length; i += 2) {
              if (attrs[i] === 'data-tabbeam-upload-target' && attrs[i + 1] === marker) return true;
            }
            return false;
          });
          if (found?.nodeId) node = { nodeId: found.nodeId };
        }
        if (!node?.nodeId) throw new Error('Could not resolve upload input nodeId');
        await cdpSend(tabId, 'DOM.setFileInputFiles', { nodeId: node.nodeId, files });
      } finally {
        await runInPage(
          tabId,
          (token) => {
            const getShadowRoot = (el) => {
              if (!el || el.nodeType !== 1) return null;
              if (el.shadowRoot) return el.shadowRoot;
              try {
                if (typeof chrome !== 'undefined' && chrome.dom && typeof chrome.dom.openOrClosedShadowRoot === 'function') {
                  return chrome.dom.openOrClosedShadowRoot(el) || null;
                }
              } catch {}
              return null;
            };
            const sel = `[data-tabbeam-upload-target="${token}"]`;
            const direct = document.querySelector(sel);
            if (direct) { direct.removeAttribute('data-tabbeam-upload-target'); return; }
            const queue = [];
            if (typeof document.querySelectorAll === 'function') {
              for (const el of document.querySelectorAll('*')) {
                const sr = getShadowRoot(el);
                if (sr) queue.push(sr);
              }
            }
            for (let i = 0; i < queue.length; i++) {
              const sr = queue[i];
              const hit = sr.querySelector(sel);
              if (hit) { hit.removeAttribute('data-tabbeam-upload-target'); return; }
              for (const el of sr.querySelectorAll('*')) {
                const sr2 = getShadowRoot(el);
                if (sr2) queue.push(sr2);
              }
            }
          },
          [marker],
          'ISOLATED',
          { frameId: targetFrameId, timeoutMs: 5000 },
        ).catch(() => {});
      }
      return { success: true, fileCount: files.length };
    }

    case 'cdp': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      return await cdpSend(tabId, args.method, args.params || {});
    }

    case 'detach_debugger': {
      if (Number.isInteger(args.tabId)) {
        const detached = await detachDebugger(args.tabId);
        return { success: true, detached: detached ? [args.tabId] : [] };
      }
      const list = Array.from(attachedDebuggers);
      for (const tid of list) await detachDebugger(tid);
      return { success: true, detached: list };
    }

    case 'reload_extension': {
      setTimeout(() => {
        try { chrome.runtime.reload(); } catch {}
      }, 50);
      return { reloading: true };
    }

    default:
      throw new Error(`Unsupported action: ${action}`);
  }
}

// --- WebSocket Connection & Keepalive ---

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, reconnectDelayMs);
  reconnectTimer.unref?.();
  reconnectDelayMs = Math.min(10000, Math.floor(reconnectDelayMs * 1.5));
}

function startHeartbeat() {
  stopHeartbeat();
  heartbeatTimer = setInterval(() => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
      } catch {}
    }
  }, 20000);
}

function stopHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

async function fetchTokenFromLocalFile() {
  try {
    const resp = await fetch(chrome.runtime.getURL('pairing.local.json'), { cache: 'no-store' });
    if (!resp.ok) return null;
    const data = await resp.json();
    if (typeof data?.wsUrl === 'string' && /^wss?:\/\/[^\s/]+(?::\d+)?\/ws$/.test(data.wsUrl)) {
      wsUrl = data.wsUrl;
    }
    if (typeof data?.token === 'string' && /^[a-f0-9]{64}$/.test(data.token)) {
      await chrome.storage.local.set({ pairingToken: data.token, ...(wsUrl ? { wsUrl } : {}) });
      return data.token;
    }
  } catch {
    // No local pairing file bundled; fall back to stored/manual pairing.
  }
  return null;
}

async function resolvePairingToken({ forceReload = false } = {}) {
  const localToken = await fetchTokenFromLocalFile();
  if (localToken) return localToken;
  const stored = await chrome.storage.local.get(['pairingToken', 'wsUrl']);
  if (typeof stored.wsUrl === 'string' && stored.wsUrl) wsUrl = stored.wsUrl;
  const { pairingToken } = stored;
  return typeof pairingToken === 'string' ? pairingToken : '';
}

function statusUrlFor(url) {
  const m = /^ws(s?):\/\/([^\s/]+)\/ws$/.exec(String(url || ''));
  return m ? `http${m[1]}://${m[2]}/status` : null;
}

// Probe the daemon over plain HTTP before opening the WebSocket, so a stopped
// daemon shows up as a clear popup state instead of repeated
// "WebSocket connection failed" entries on chrome://extensions.
async function probeDaemon(url) {
  const statusUrl = statusUrlFor(url);
  if (!statusUrl) return false;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 2000);
  try {
    await fetch(statusUrl, { cache: 'no-store', signal: ctrl.signal });
    return true; // any HTTP reply (even 401) means the daemon is listening
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function connect() {
  if (connecting || (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING))) return;
  connecting = true;
  const shouldReload = refreshLocalToken;
  refreshLocalToken = false;
  try {
    const pairingToken = await resolvePairingToken({ forceReload: shouldReload });
    if (!wsUrl) {
      pairingRequired = true;
      scheduleReconnect();
      return;
    }
    if (ws) return;
    daemonReachable = await probeDaemon(wsUrl);
    if (!daemonReachable) {
      scheduleReconnect();
      return;
    }
    if (ws) return;
    ws = new WebSocket(wsUrl);
    const socket = ws;
    socket.addEventListener('open', () => {
      if (ws !== socket || socket.readyState !== WebSocket.OPEN) return;
      paired = false;
      socket.send(
        JSON.stringify({
          type: 'hello', token: pairingToken,
          version: EXT_VERSION,
          profileHint: 'designated-profile',
        }),
      );
    });

    socket.addEventListener('message', async (event) => {
      if (ws !== socket) return;
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.type === 'paired') {
        paired = true;
        pairingRequired = false;
        reconnectDelayMs = 1000;
        startHeartbeat();
        return;
      }
      if (!paired || msg.type === 'pong') return;
      if (msg.type !== 'command' || !msg.requestId) return;

      let reply;
      try {
        const data = await handleCommand(msg.action, msg.args || {}, msg.session || 'default');
        reply = { ok: true, data };
      } catch (err) {
        reply = {
          ok: false,
          error: {
            code: 'command_error',
            message: err?.message || String(err),
          },
        };
      }

      if (ws === socket && socket.readyState === WebSocket.OPEN) {
        socket.send(
          JSON.stringify({
            type: 'response',
            requestId: msg.requestId,
            reply,
          }),
        );
      }
    });

    socket.addEventListener('close', (event) => {
      if (ws !== socket) return;
      paired = false;
      if (event.code === 1008) {
        pairingRequired = true;
        refreshLocalToken = true;
      }
      stopHeartbeat();
      ws = null;
      scheduleReconnect();
    });

    socket.addEventListener('error', () => {
      try { socket.close(); } catch {}
    });
  } catch {
    scheduleReconnect();
  } finally {
    connecting = false;
  }
}

chrome.alarms.create('tabbeam-browser-keepalive', { periodInMinutes: 0.4 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'tabbeam-browser-keepalive') connect();
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'get_status') {
    sendResponse({
      connected: Boolean(paired && ws && ws.readyState === WebSocket.OPEN),
      pairingRequired,
      daemonReachable,
      wsUrl,
    });
    return true;
  }
  if (msg?.type === 'set_ai_cursor') {
    if (msg.enabled !== undefined) aiCursorEnabled = Boolean(msg.enabled);
    if (msg.soundEnabled !== undefined) aiCursorSoundEnabled = Boolean(msg.soundEnabled);
    sendResponse({ ok: true, aiCursorEnabled, aiCursorSoundEnabled });
    return true;
  }
  if (msg?.type === 'reconnect') {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    stopHeartbeat();
    paired = false;
    try { ws?.close(); } catch {}
    ws = null;
    connect();
    sendResponse({ ok: true });
    return true;
  }
});

connect();

// Exposed for Node-based unit tests; importing this module in Chrome is unaffected.
export const __test = {
  handleCommand,
  executeCommand,
  sessions,
  tabQueues,
  snapshotCursors,
  snapshotBaselines,
  snapshotCache,
  snapshotCacheKey,
  recentDownloads,
  networkCaptures,
  attachedDebuggers,
  debuggerAttachInFlight,
  debuggerDetachInFlight,
  armedDialogHandlers,
  statusUrlFor,
  probeDaemon,
  pageSnapshot,
  pageFind,
  pageRead,
  pageResolveClick,
  pageResolveFill,
  pageFillFormLocal,
  pagePrepareTypeFocus,
  pageScrollToTarget,
  parseRefSelector,
  rewriteRef,
  normalizeDialogOption,
  resolveKeySpec,
  resolveCursorConfig,
  pageRenderAiCursor,
};
