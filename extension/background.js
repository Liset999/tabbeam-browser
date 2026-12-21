import { redactBody, redactHeaders, redactUrl } from './redaction.js';
import { PAGE_HELPERS_VERSION, findDeep, pageSnapshot, pageFind, pageRead, pageResolveClick, pageResolveFill, pageVerifyContentEditable, pageFillFormLocal, pageLocateRect, pageHasElement, pageResolveIframeHint, pagePrepareTypeFocus, pageCheckWaitOnce, pageObserveChanges, pageWaitCondition, pageScrollMetrics, pageScrollByDelta, pageScrollUntil, pageScrollToTarget, pageEval, pageFetchWithCookies, normalizeCommandArgs } from './lib/page-helpers.js';
import { CURSOR_MODULE_VERSION, pageRenderAiCursor } from './lib/cursor.js';
import { MOTION_MODULE_VERSION, armMotionProbe, motionProbeResult } from './lib/motion.js';
import { DEBUGGER_MODULE_VERSION, createDebuggerApi } from './lib/debugger.js';
import { PROTOCOL_MODULE_VERSION, withTimeout } from './lib/protocol.js';
import { capEvaluateReply } from './lib/evaluate-response.js';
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
let daemonReachable = null;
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
const sessions = new Map();
const attachedDebuggers = new Set();
const wakeLeases = new Map(); // tabId -> sessions retaining focus and ownership of the attachment
const networkCaptures = new Map(); // tabId -> { active, requests: Map<reqId, obj>, order: [] }
const snapshotCursors = new Map(); // cursorId -> { url, title, text, createdAt }
const snapshotBaselines = new Map(); // `${sessionName}:${tabId}:${key}` -> { url, lines, tree }
const snapshotStates = new Map(); // tabId -> { snapshot_gen, lastUrl, lastLines, lastScrollY, lastDialogOpen, optionsKey }
const snapshotCache = new Map();
const recentDownloads = new Map();
const consumedDownloadIds = new Set();
const navigationDialogWaiters = new Map();
const dialogOpenTabs = new Set();
const busyTabs = new Map(); // tabId -> { depth, timer, shown }
const tabQueues = new Map();
const armedDialogHandlers = new Map(); // tabId -> { accept, promptText, handled: [] }
const debuggerAttachInFlight = new Map();
const debuggerDetachInFlight = new Map();
const { ensureDebugger, detachDebugger, cdpSend } = createDebuggerApi({ chromeApi: chrome, attachedDebuggers, attachInFlight: debuggerAttachInFlight, detachInFlight: debuggerDetachInFlight, dialogHandlers: armedDialogHandlers });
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
  'navigate', 'wake_tab', 'mark_tab', 'snapshot', 'find', 'read_page', 'wait',
  'click', 'fill', 'fill_form', 'drag', 'evaluate', 'fetch_with_cookies', 'hover', 'scroll', 'motion_observe', 'motion_test',
  'mouse_click', 'send_keys', 'screenshot', 'save_as_pdf', 'network', 'upload', 'cdp',
]);
const tabWriteActions = new Set([
  'navigate', 'wake_tab', 'mark_tab', 'close_tab', 'click', 'fill', 'fill_form', 'drag', 'evaluate', 'hover', 'scroll',
  'motion_observe', 'motion_test', 'mouse_click', 'send_keys', 'network', 'upload', 'cdp',
  'handle_dialog', 'detach_debugger',
]);
let sessionsReady;
let lastWrite = Promise.resolve();
function ensureSessionsLoaded() {
  return sessionsReady ??= restoreSessions().catch(() => {
    // Storage may be unavailable. Never infer ownership from the focused tab.
  });
}
function sessionSnapshot() {
  const managedSessions = [];
  for (const [name, state] of sessions) {
    if (!state.tabs.size) continue;
    const borrowedTabIds = [], marks = [];
    for (const [id, meta] of state.tabs) {
      if (meta.borrowed) borrowedTabIds.push(id);
      if (meta.mark) marks.push([id, meta.mark]);
    }
    managedSessions.push([name, {
      tabIds: [...state.tabs.keys()], borrowedTabIds, currentTabId: state.currentTabId,
      incognitoWindowId: state.incognitoWindowId ?? null, workId: state.workId,
      ...(marks.length ? { marks } : {}), ...(state.groupId != null ? { groupId: state.groupId } : {}),
    }]);
  }
  return managedSessions;
}
function saveSessions() {
  if (!chrome.storage?.session?.set) return Promise.resolve();
  lastWrite = lastWrite.then(() => chrome.storage.session.set({ managedSessions: sessionSnapshot() }))
    .catch(() => {}); // Keep serving in-memory sessions if a storage write fails.
  return lastWrite;
}
// runtime.reload clears storage.session. Hand off once, matching both tab and
// debugger target IDs so a recycled tab number cannot inherit ownership.
async function pageTargets() {
  return new Map((await chrome.debugger.getTargets())
    .filter(t => t.type === 'page' && Number.isInteger(t.tabId) && t.id)
    .map(t => [t.tabId, t.id]));
}
async function prepareSessionReload() {
  if (!chrome.storage?.local?.set || !chrome.storage.local.remove || !chrome.debugger.getTargets) return;
  const managedSessions = sessionSnapshot();
  const ids = new Set(managedSessions.flatMap(([, state]) => state.tabIds));
  if (!ids.size) return;
  const targets = await pageTargets();
  await chrome.storage.local.set({ sessionHandoff: {
    expires: Date.now() + 60000, managedSessions,
    targets: [...targets].filter(([id]) => ids.has(id)),
  } });
}
async function restoreSessions() {
  let managedSessions = (await chrome.storage?.session?.get?.('managedSessions'))?.managedSessions;
  let verified;
  if (!managedSessions && chrome.storage?.local?.remove && chrome.debugger.getTargets) {
    const { sessionHandoff } = await chrome.storage.local.get('sessionHandoff');
    if (!sessionHandoff) return;
    await chrome.storage.local.remove('sessionHandoff');
    if (!(sessionHandoff.expires > Date.now())) return;
    const targets = await pageTargets();
    verified = new Set(sessionHandoff.targets.filter(([id, target]) => target && targets.get(id) === target).map(([id]) => id));
    managedSessions = sessionHandoff.managedSessions;
  }
  if (!Array.isArray(managedSessions) || !managedSessions.length) return;
  const live = new Map((await chrome.tabs.query({})).map(tab => [tab.id, tab]));
  for (const [name, saved] of managedSessions) {
    if (typeof name !== 'string' || !saved) continue;
    // Read the previous [id, metadata] format during upgrades.
    const legacy = new Map(saved.tabs || []);
    const borrowed = new Set(saved.borrowedTabIds || []);
    const marks = new Map(saved.marks || []);
    const tabs = new Map();
    const workId = saved.workId || makeWorkId();
    let incognitoWindowId = null;
    for (const id of saved.tabIds ?? legacy.keys()) {
      if (!Number.isInteger(id) || !live.has(id) || (verified && !verified.has(id))) continue;
      const tab = live.get(id);
      if (tab.incognito && tab.windowId === saved.incognitoWindowId) incognitoWindowId = tab.windowId;
      tabs.set(id, {
        borrowed: borrowed.has(id) || Boolean(legacy.get(id)?.borrowed),
        mark: marks.get(id) ?? legacy.get(id)?.mark ?? null, workId,
      });
    }
    if (tabs.size) sessions.set(name, {
      tabs, workId, incognitoWindowId, groupId: saved.groupId ?? null,
      currentTabId: tabs.has(saved.currentTabId) ? saved.currentTabId : null,
    });
  }
  if (verified) await saveSessions();
}
void ensureSessionsLoaded();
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
function clearTabRuntimeState(tabId) {
  tabQueues.delete(tabId);
  snapshotStates.delete(tabId);
  dialogOpenTabs.delete(tabId);
  armedDialogHandlers.delete(tabId);
  attachedDebuggers.delete(tabId);
  wakeLeases.delete(tabId);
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
async function ensureIncognitoAccess() {
  const checker = chrome.extension?.isAllowedIncognitoAccess;
  const allowed = typeof checker === 'function' ? await checker.call(chrome.extension) : false;
  if (!allowed) {
    throw new Error('incognito_not_allowed: Enable "Allow in Incognito" for Tabbeam Browser in chrome://extensions');
  }
}
async function getIncognitoWindow(windowId) {
  if (!Number.isInteger(windowId) || !chrome.windows?.get) return null;
  try {
    const window = await chrome.windows.get(windowId, { populate: true });
    return window?.incognito ? window : null;
  } catch {
    try {
      const window = await chrome.windows.get(windowId);
      return window?.incognito ? window : null;
    } catch {
      return null;
    }
  }
}
async function findSessionIncognitoTarget(state) {
  if (Number.isInteger(state.incognitoWindowId)) {
    const window = await getIncognitoWindow(state.incognitoWindowId);
    if (window) {
      const tabs = Array.isArray(window.tabs) ? window.tabs : [];
      const tab = tabs.find((candidate) => candidate?.incognito && Number.isInteger(candidate.id));
      if (tab) return { tab, window };
      return { tab: null, window };
    }
    state.incognitoWindowId = null;
  }
  for (const tabId of state.tabs.keys()) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (!tab?.incognito) continue;
      state.incognitoWindowId = tab.windowId;
      const window = await getIncognitoWindow(tab.windowId);
      return { tab, window };
    } catch {}
  }
  return null;
}
function normalizeWindowState(state) {
  return ['normal', 'minimized', 'maximized', 'fullscreen'].includes(state) ? state : 'normal';
}
function waitForTabComplete(tabId, timeoutMs = 15000, opts = {}) {
  const { expectNavigation = false, prevUrl = '', targetUrl = '', waitUntil = 'complete' } = opts;
  const readyState = waitUntil === 'domcontentloaded' ? 'domcontentloaded' : 'complete';
  const stripHash = (u) => String(u || '').split('#')[0];
  const isBlank = (u) => !u || u === 'about:blank';
  const navigationStartedAt = Date.now();
  const downloadsAtStart = new Set(recentDownloads.keys());
  const hasRecentDownload = () => [...recentDownloads.values()].some((item) => {
    const started = item.startTime ? Date.parse(item.startTime) : Number(item.createdAtMs) || 0;
    return !downloadsAtStart.has(item.id) && Number.isFinite(started) && started >= navigationStartedAt - 1000;
  });
  return new Promise((resolve, reject) => {
    let sawLoading = !expectNavigation;
    let probeTimer;
    let probeBusy = false;
    let finished = false;
    const onNavigationDialog = (dialog) => {
      cleanup();
      chrome.tabs.get(tabId).then(
        (tab) => resolve({ ...tab, tabbeamDialogBlocked: { type: dialog?.type || 'unknown', message: dialog?.message || '', defaultPrompt: dialog?.defaultPrompt || '' } }),
        reject,
      );
    };
    navigationDialogWaiters.set(tabId, onNavigationDialog);
    const cleanup = () => {
      finished = true;
      clearTimeout(timer);
      clearInterval(probeTimer);
      chrome.tabs.onUpdated.removeListener(updated);
      chrome.tabs.onRemoved.removeListener(removed);
      if (navigationDialogWaiters.get(tabId) === onNavigationDialog) navigationDialogWaiters.delete(tabId);
    };
    const isHashOnly = (url) => Boolean(prevUrl && url && url !== prevUrl && stripHash(url) === stripHash(prevUrl));
    const settle = async (tab, probedState = null) => {
      if (finished) return false;
      if (!tab || tab.pendingUrl || (readyState === 'complete' && tab.status !== 'complete')) return false;
      if (targetUrl && !isBlank(targetUrl) && isBlank(tab.url)) return false;
      if (!sawLoading && !isHashOnly(tab.url)) return false;
      if (readyState === 'domcontentloaded') {
        const state = probedState || await runInPage(tabId, () => document.readyState, [], 'ISOLATED', { timeoutMs: 1200, frameId: 0 }).catch(() => null);
        if (state === 'loading' || !state) return false;
        if (isBlank(tab.url)) return false;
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
        if (hasRecentDownload()) {
          resolve({ id: tabId, url: targetUrl || prevUrl || '', title: '', tabClosedForDownload: true, downloadTriggered: true });
          return;
        }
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
    if (readyState === 'domcontentloaded' && !finished) {
      probeTimer = setInterval(async () => {
        if (finished) return;
        if (probeBusy) return;
        probeBusy = true;
        try {
          const tab = await chrome.tabs.get(tabId);
          const probe = await runInPage(tabId, () => document.readyState, [], 'ISOLATED', { timeoutMs: 1200, frameId: 0 }).catch(() => null);
          const state = probe?.result ?? probe;
          if (state && state !== 'loading') await settle(tab, state);
        } catch (error) {
          if (hasRecentDownload()) {
            cleanup();
            resolve({ id: tabId, url: targetUrl || prevUrl || '', title: '', tabClosedForDownload: true, downloadTriggered: true });
          }
        } finally {
          probeBusy = false;
        }
      }, 150);
    }
  });
}
async function startNavigationDialogProbe(tabId) {
  const alreadyAttached = attachedDebuggers.has(tabId);
  try {
    await ensureDebugger(tabId, 1500);
    await cdpSend(tabId, 'Page.enable', {}, 1500);
    return async () => {
      if (!alreadyAttached && !networkCaptures.get(tabId)?.active) await detachDebugger(tabId);
    };
  } catch {
    if (!alreadyAttached && attachedDebuggers.has(tabId) && !networkCaptures.get(tabId)?.active) await detachDebugger(tabId);
    return async () => {};
  }
}
chrome.debugger.onDetach.addListener((source) => {
  if (source?.tabId != null) {
    attachedDebuggers.delete(source.tabId);
    wakeLeases.delete(source.tabId);
    armedDialogHandlers.delete(source.tabId);
    const cap = networkCaptures.get(source.tabId);
    if (cap) cap.active = false;
  }
});
chrome.debugger.onEvent.addListener((source, method, params) => {
  const tabId = source?.tabId;
  if (tabId == null) return;
  if (method === 'Page.javascriptDialogOpening') {
    dialogOpenTabs.add(tabId);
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
    } else {
      navigationDialogWaiters.get(tabId)?.(params);
    }
    return;
  }
  if (method === 'Page.javascriptDialogClosed') {
    dialogOpenTabs.delete(tabId);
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
  await ensureSessionsLoaded();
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
function sanitizeExecuteScriptValue(value, seen = new WeakSet()) {
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') return null;
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return null;
  seen.add(value);
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof RegExp) return new RegExp(value.source, value.flags);
  if (Array.isArray(value)) return value.map((item) => sanitizeExecuteScriptValue(item, seen));
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sanitizeExecuteScriptValue(item, seen)]));
}
function sanitizeExecuteScriptArgs(args) {
  return (Array.isArray(args) ? args : []).map((value) => sanitizeExecuteScriptValue(value));
}
function missingParameterError(message) {
  return Object.assign(new Error(message), { code: 'missing_required_parameter' });
}
// Browser-page helpers return structured failure objects so callers can react
// to blocked/occluded targets. Keep those fields while ensuring the wire error
// always has a useful string message. `new Error({ ... })` coerces the object
// to "[object Object]", which leaves an AI caller without a recovery hint.
function commandError(value, fallback = 'Browser command failed') {
  if (value instanceof Error) return value;
  const details = value && typeof value === 'object' ? value : null;
  const message = typeof value === 'string' && value.trim()
    ? value
    : (details?.message || details?.error?.message || (details ? JSON.stringify(details) : fallback));
  return Object.assign(new Error(String(message || fallback)), details || {});
}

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
          args: sanitizeExecuteScriptArgs(args),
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
      // Only classify Chrome injection failures, not exceptions returned by pageEval.
      const netError = msg.match(/\b(?:net::)?ERR_[A-Z0-9_]+\b/)?.[0];
      if (/showing (?:an? )?error page/i.test(msg) || netError) {
        let tab;
        try { tab = await chrome.tabs.get(tabId); } catch {}
        const url = redactUrl((tab?.url || 'unknown').split(/[?#]/, 1)[0]);
        const title = tab?.title || 'unknown';
        throw Object.assign(new Error(
          `page_error_state: Tab is showing a browser error page (url=${url}, title=${title}${netError ? ', ' + netError : ''}). Check navigation or retry.`,
        ), { code: 'page_error_state' });
      }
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
          args: sanitizeExecuteScriptArgs(args),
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
function resolveCursorConfig(args, sessionName) {
 const c=args?.cursor; if(c===false)return null; if(c===true||(c&&typeof c==='object')){const id=String((typeof c==='object'&&c.id)||sessionName||'default'); const label=(typeof c==='object'&&c.label!==undefined)?String(c.label):id; const color=(typeof c==='object'&&c.color)?String(c.color):null; const sound=(typeof c==='object'&&c.sound!==undefined)?Boolean(c.sound):aiCursorSoundEnabled; return {id,label,color,sound};} if(!aiCursorEnabled)return null; const id=String(sessionName||'default'); return {id,label:id,color:null,sound:aiCursorSoundEnabled};
}

function normalizeDialogOption(args) {
 if (!args || typeof args !== 'object') return null;
 if (args.dialog !== undefined && args.dialog !== null) {
  if (typeof args.dialog === 'string') { const act=args.dialog.trim().toLowerCase(); if (['accept','ok','true'].includes(act)) return {accept:true,promptText:args.promptText??args.prompt_text??args.text}; if (['dismiss','cancel','false'].includes(act)) return {accept:false}; }
  else if (typeof args.dialog === 'object') { const act=String(args.dialog.action || (args.dialog.accept===false?'dismiss':'accept')).toLowerCase(); return {accept:act!=='dismiss'&&act!=='cancel'&&args.dialog.accept!==false,promptText:args.dialog.promptText??args.dialog.prompt_text??args.dialog.text??args.promptText??args.prompt_text}; }
  else if (typeof args.dialog === 'boolean') return {accept:args.dialog,promptText:args.promptText??args.prompt_text};
 }
 if (typeof args.accept_dialog === 'boolean') return {accept:args.accept_dialog,promptText:args.promptText??args.prompt_text};
 if (typeof args.acceptDialog === 'boolean') return {accept:args.acceptDialog,promptText:args.promptText??args.prompt_text};
 if (typeof args.dialog_action === 'string') return {accept:!['dismiss','cancel'].includes(args.dialog_action.trim().toLowerCase()),promptText:args.promptText??args.prompt_text};
 return null;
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
    const generation = snapshotStates.get(tabId)?.snapshot_gen || 0;
    if (generation > 1) {
      const refExists = await runInPage(tabId, pageHasElement, [parsed.localSelector], 'ISOLATED', {
        timeoutMs: Math.min(timeoutMs, 5000),
        frameId: parsed.frameId,
      }).catch((error) => {
        if (error?.code === 'page_error_state') throw error;
        return false;
      });
      if (!refExists) {
        return {
          frameId: parsed.frameId,
          selector: parsed.localSelector,
          res: { success: false, notFound: true, ref_stale: true, error: `ref_stale: ${selector} is not in the current snapshot ref table; re-run snapshot` },
        };
      }
    }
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
function pageWaitForDomSettle({ settleMs = 300, timeoutMs = 10000 } = {}) {
  const settleDelay = Math.min(10000, Math.max(1, Number(settleMs) || 300));
  const timeout = Math.min(60000, Math.max(200, Number(timeoutMs) || 10000));
  const started = Date.now();
  return new Promise((resolve) => {
    let settleTimer;
    let timeoutTimer;
    let observer;
    const finish = (settled) => {
      observer?.disconnect();
      clearTimeout(settleTimer);
      clearTimeout(timeoutTimer);
      resolve({ ok: true, settled, waited_ms: Date.now() - started });
    };
    const scheduleSettle = () => {
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => finish(true), settleDelay);
    };
    if (typeof MutationObserver === 'function') {
      observer = new MutationObserver(scheduleSettle);
      observer.observe(document.documentElement || document, { subtree: true, childList: true, attributes: true, characterData: true });
    }
    timeoutTimer = setTimeout(() => finish(false), timeout);
    scheduleSettle();
  });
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
function snapshotLines(snap, ariaMode) {
  return ariaMode
    ? String(snap.tree_text || '').split('\n').filter(Boolean)
    : (Array.isArray(snap.tree) ? snap.tree.map((n) => JSON.stringify(n)) : []);
}
function snapshotHasOpenDialog(snap) {
  if (Array.isArray(snap?.tree) && snap.tree.some((node) => /^(?:dialog|alertdialog)$/i.test(String(node?.role || '')))) return true;
  return /\[(?:dialog|alertdialog)\]/i.test(String(snap?.tree_text || ''));
}
function computeSnapshotDelta(tabId, snap, ariaMode, scrollY, enabled, forcedFull, optionsKey, legacyDelta) {
  const prev = snapshotStates.get(tabId);
  const currLines = snapshotLines(snap, ariaMode);
  const currentDialogOpen = dialogOpenTabs.has(tabId) || snapshotHasOpenDialog(snap);
  const currentUrl = String(snap.url || '');
  const currentScrollY = Number.isFinite(Number(scrollY)) ? Number(scrollY) : 0;
  const snapshotGen = (prev?.snapshot_gen || 0) + 1;
  const refKey = (line) => /^(@e(?:f-?\d+-)?\d+)\b/.exec(line)?.[1] || null;
  let reason = null;
  if (!prev) reason = 'initial';
  else if (!enabled || forcedFull) reason = 'forced_full';
  else if (prev.lastUrl !== currentUrl) reason = 'url_changed';
  else if (!prev.lastDialogOpen && currentDialogOpen) reason = 'dialog_opened';
  else if (Math.abs(currentScrollY - prev.lastScrollY) > 80) reason = 'scroll_changed';
  else if (prev.optionsKey !== optionsKey) reason = 'forced_full';

  const nextState = {
    snapshot_gen: snapshotGen,
    lastUrl: currentUrl,
    lastLines: currLines,
    lastScrollY: currentScrollY,
    lastDialogOpen: currentDialogOpen,
    optionsKey,
  };
  const saveState = () => {
    snapshotStates.set(tabId, nextState);
  };
  if (reason) {
    saveState();
    return { ...snap, snapshot_mode: 'full', snapshot_gen: snapshotGen, invalidate_reason: reason, ...(enabled ? { delta: false } : {}) };
  }

  const prevByRef = new Map(prev.lastLines.map((line) => [refKey(line) || `line:${line}`, line]));
  const currByRef = new Map(currLines.map((line) => [refKey(line) || `line:${line}`, line]));
  const changes = [];
  for (const [key, line] of currByRef) {
    if (!prevByRef.has(key)) changes.push(`+ ${line}`);
    else if (prevByRef.get(key) !== line) changes.push(`~ ${line}`);
  }
  const removedRefs = [];
  for (const key of prevByRef.keys()) {
    if (currByRef.has(key)) continue;
    const ref = key.startsWith('line:') ? null : key;
    if (ref) {
      changes.push(`- ${ref}`);
      removedRefs.push(ref);
    }
  }
  if (changes.length > 0 && changes.length >= currLines.length * 0.7) {
    saveState();
    return { ...snap, snapshot_mode: 'full', snapshot_gen: snapshotGen, invalidate_reason: 'diff_too_large', ...(enabled ? { delta: false } : {}) };
  }
  saveState();
  const diffText = changes.length ? changes.join('\n') : `(no DOM changes since gen ${prev.snapshot_gen})`;
  return {
    snapshot_mode: 'delta',
    snapshot_gen: snapshotGen,
    invalidate_reason: null,
    state_card: { url: snap.url, title: snap.title, snapshot_gen: snapshotGen },
    ...(legacyDelta ? {} : { tree_text: diffText }),
    ...(legacyDelta ? { delta: true, unchanged: changes.length === 0, changed_text: diffText, removed_count: removedRefs.length } : {}),
    ...(snap.canvas_detected ? { canvas_detected: snap.canvas_detected } : {}),
  };
}
function refreshWriteSnapshot(tabId, sessionName) {
  return executeCommand('snapshot', { tabId, delta: false, interactive: true, max_nodes: 400 }, sessionName);
}
async function ensureWriteBaseline(tabId, sessionName) {
  if (!snapshotStates.has(tabId)) await refreshWriteSnapshot(tabId, sessionName).catch(() => null);
}
async function beginPageChangeObservation(tabId, token) {
  return await runInPage(tabId, pageObserveChanges, [token, 'start'], 'ISOLATED', { timeoutMs: 5000 }).catch(() => null);
}
async function finishPageChangeObservation(tabId, token, settleMs = 300, debounceMs = 150) {
  const settle = Math.min(1500, Math.max(0, Number(settleMs) || 300));
  const debounce = Math.min(settle || 1500, Math.max(0, Number(debounceMs) || 150));
  const started = Date.now();
  let lastMutation = 0;
  while (Date.now() - started < settle) {
    const status = await runInPage(tabId, pageObserveChanges, [token, 'poll'], 'ISOLATED', { timeoutMs: 250 }).catch(() => null);
    if (status?.mutated) lastMutation = Date.now();
    const quiet = lastMutation ? Date.now() - lastMutation : Date.now() - started;
    if (quiet >= debounce) break;
    await new Promise((resolve) => setTimeout(resolve, Math.min(25, Math.max(1, debounce - quiet))));
  }
  const changes = await runInPage(tabId, pageObserveChanges, [token, 'finish'], 'ISOLATED', { timeoutMs: 5000 }).catch(() => null);
  return {
    unchanged: changes?.unchanged !== false,
    added_count: Number(changes?.added_count) || 0,
    added_elements: Array.isArray(changes?.added_elements) ? changes.added_elements.slice(0, 40) : [],
    settled_ms: Date.now() - started,
  };
}
async function observeWriteChanges(tabId, sessionName) {
  const previous = snapshotStates.get(tabId);
  try {
    await refreshWriteSnapshot(tabId, sessionName);
    const current = snapshotStates.get(tabId);
    if (!previous) return { baseline_initialized: true };
    if (!current) return { unchanged: true };
    const scrollChanged = Math.abs(Number(current.lastScrollY || 0) - Number(previous.lastScrollY || 0)) > 80;
    const refKey = (line) => /^(@e(?:f-?\d+-)?\d+)\b/.exec(line)?.[1] || null;
    const oldByRef = new Map(previous.lastLines.map((line) => [refKey(line), line]).filter(([ref]) => ref));
    const newByRef = new Map(current.lastLines.map((line) => [refKey(line), line]).filter(([ref]) => ref));
    const addedLines = [];
    const changedLines = [];
    let removedCount = 0;
    for (const [ref, line] of newByRef) {
      if (!oldByRef.has(ref)) addedLines.push(line);
      else if (oldByRef.get(ref) !== line) changedLines.push(line);
    }
    for (const ref of oldByRef.keys()) if (!newByRef.has(ref)) removedCount++;
    if (addedLines.length === 0 && changedLines.length === 0 && removedCount === 0 && previous.lastUrl === current.lastUrl) {
      return scrollChanged ? { scroll_changed: true } : { unchanged: true };
    }
    const charLimit = 2200;
    let chars = 0;
    let totalCharsCapped = false;
    const takeLines = (lines, limit) => {
      const selected = [];
      for (const line of lines) {
        if (selected.length >= limit || chars + line.length > charLimit) {
          totalCharsCapped = true;
          continue;
        }
        selected.push(line);
        chars += line.length;
      }
      if (lines.length > limit) totalCharsCapped = true;
      return selected;
    };
    const changes = {
      ...(previous.lastUrl !== current.lastUrl ? { url_changed: current.lastUrl } : {}),
      ...(scrollChanged ? { scroll_changed: true } : {}),
      added: takeLines(addedLines, 12),
      changed: takeLines(changedLines, 8),
      removed_count: removedCount,
      total_chars_capped: totalCharsCapped,
    };
    return changes;
  } catch {
    return { observation_unavailable: true, error_code: 'state_observation_failed' };
  }
}
function snapshotNodeLimit(value) {
  const limit = Number(value);
  return Number.isInteger(limit) && limit > 0 ? Math.min(limit, 400) : 400;
}
function snapshotCacheKey(sessionName, tabId, targetUrl, args = {}) {
  if (args.cursor || args.delta !== undefined || args.full === true || args.ref) return null;
  return `${sessionName}:${tabId}:${targetUrl || ''}:${JSON.stringify({
    interactive: Boolean(args.interactive),
    viewport_only: Boolean(args.viewport_only),
    collapse_repeats: Boolean(args.collapse_repeats),
    depth: args.depth ?? null,
    selector: args.selector || null,
    format: args.format || 'compact',
    aria: Boolean(args.aria),
    max_nodes: snapshotNodeLimit(args.max_nodes),
    max_chars: args.max_chars || null,
  })}`;
}
function commandTimeoutMs(action, args) {
  const req = Number(args?.timeout_ms);
  if (action === 'wait' || action === 'wait_for_download') return Math.min(70000, Math.max(5000, (req > 0 ? req : 15000) + 5000));
  if (action === 'click' && args?.wait_for) return Math.min(70000, Math.max(15000, (req > 0 ? req : 10000) + 8000));
  if (action === 'motion_observe' || action === 'motion_test') return 40000;
  if (action === 'evaluate') return req > 0 ? Math.min(60000, req + 2000) : 10000;
  if (action === 'fetch_with_cookies') return Math.min(65000, Math.max(5000, (req > 0 ? Math.min(60000, req) : 15000) + 5000));
  if (action === 'scroll' && (args?.until_selector || args?.until_text)) return 35000;
  if (action === 'fill_form') return 35000;
  return req > 0 ? Math.min(70000, req + 5000) : 20000;
}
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
async function probePageState(tabId) {
  return runInPage(tabId, () => ({
    visibilityState: document.visibilityState || null,
    readyState: document.readyState || null,
  }), [], 'ISOLATED', { frameId: 0, timeoutMs: 2000 }).catch(() => null);
}
async function releaseWake(tabId, sessionName) {
  const lease = wakeLeases.get(tabId);
  if (!lease?.sessions.delete(sessionName) || lease.sessions.size) return false;
  wakeLeases.delete(tabId);
  if (lease.attachedByWake && !networkCaptures.get(tabId)?.active) return detachDebugger(tabId);
  if (attachedDebuggers.has(tabId)) {
    await cdpSend(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {});
  }
  return false;
}
async function wakeBackgroundTab(tabId, opts = {}) {
  const wasAttached = attachedDebuggers.has(tabId);
  const requestedSettleMs = Number(opts?.settleMs);
  const settleMs = Number.isFinite(requestedSettleMs)
    ? Math.min(5000, Math.max(0, requestedSettleMs))
    : 400;
  let focusEmulated = false;
  let lifecycleActivated = false;
  let detached = false;
  let duringWake;
  try {
    focusEmulated = await cdpSend(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true }).then(() => true, () => false);
    lifecycleActivated = await cdpSend(tabId, 'Page.setWebLifecycleState', { state: 'active' }).then(() => true, () => false);
    if (settleMs > 0) await new Promise((resolve) => setTimeout(resolve, settleMs));
    duringWake = await probePageState(tabId);
  } finally {
    if (opts.keep_awake === true && opts.auto_detach !== true && focusEmulated && attachedDebuggers.has(tabId)) {
      const lease = wakeLeases.get(tabId) || { sessions: new Set(), attachedByWake: !wasAttached };
      lease.sessions.add(opts.sessionName);
      wakeLeases.set(tabId, lease);
    } else if (!wasAttached && !networkCaptures.get(tabId)?.active) {
      detached = await detachDebugger(tabId);
    } else if (opts.auto_detach === true && wakeLeases.has(tabId)) {
      detached = await releaseWake(tabId, opts.sessionName);
    } else if (focusEmulated && !wakeLeases.has(tabId) && attachedDebuggers.has(tabId)) {
      // A capture or another command owns the debugger. Undo only our focus change.
      await cdpSend(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {});
    }
  }
  // Never fall back to a transient "visible" if the post-detach probe fails.
  const page = wakeLeases.has(tabId) ? duringWake : await probePageState(tabId);
  return {
    focusEmulated, lifecycleActivated, visibilityState: page?.visibilityState ?? null,
    readyState: page?.readyState ?? null, kept_awake: Boolean(wakeLeases.get(tabId)?.sessions.has(opts.sessionName)),
    during_wake_visibilityState: duringWake?.visibilityState ?? null,
    after_detach_visibilityState: detached ? page?.visibilityState ?? null : null,
  };
}
async function handleCommand(action, args, sessionName) {
  args = normalizeCommandArgs(args || {});
  await ensureSessionsLoaded();
  // A long-running SPA workflow can outlive the MCP stdio process that first
  // attached its tab. Reattachment remains opt-in so ordinary session
  // isolation is unchanged, while scripts can recover a known tab in one call.
  if (
    args.auto_attach === true &&
    Number.isInteger(args.tabId) &&
    action !== 'close_tab' &&
    tabWriteActions.has(action) &&
    !sessionOwnsTab(sessionName, args.tabId)
  ) {
    const state = getSessionState(sessionName);
    await ensureTabExists(args.tabId);
    state.tabs.set(args.tabId, { borrowed: true, mark: null, workId: state.workId });
    state.currentTabId = args.tabId;
    await saveSessions();
  }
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
    const bypassTimeout = action === 'wait_for_download'
      ? Math.min(70000, Math.max(5000, (Number(args.timeout_ms) > 0 ? Number(args.timeout_ms) : 15000) + 5000))
      : 15000;
    return await withTimeout(run(), bypassTimeout, 'Command ' + action + ' timed out after ' + bypassTimeout + 'ms');
  }
  const cmdTimeout = commandTimeoutMs(action, args);
  const timedRun = async () => {
    try {
      return await withTimeout(run(), cmdTimeout, 'Command ' + action + ' timed out after ' + cmdTimeout + 'ms');
    } catch (error) {
      if (action === 'navigate' && /timed out/i.test(error?.message || '')) {
        const tab = Number.isInteger(tabId) ? await chrome.tabs.get(tabId).catch(() => null) : null;
        const state = Number.isInteger(tabId) ? await probePageState(tabId) : null;
        error.message += ' (phase=navigation_wait, last_url=' + redactUrl(tab?.url || '') + ', readyState=' + (state?.readyState || 'unknown') + ')';
      }
      throw error;
    }
  };
  if (tabId !== null && tabQueuedActions.has(action)) {
    return withTabQueue(
      tabId,
      timedRun,
      Math.max(30000, cmdTimeout),
    );
  }
  return await timedRun();
}
async function executeCommand(action, args, sessionName) {
  const st = getSessionState(sessionName);
  switch (action) {
    case 'navigate': {
      const url = args.url;
      if (!url) throw new Error('Missing url');
      const incognito = args.incognito === true;
      if (incognito) await ensureIncognitoAccess();
      const openNew = args.newTab !== false && (args.newTab === true || (!Number.isInteger(args.tabId) && st.currentTabId == null));
      let createdNewTab = false;
      let tab;
      if (incognito) {
        let target = null;
        let targetWindow = null;
        if (Number.isInteger(args.tabId)) {
          target = await ensureTabExists(args.tabId);
          if (!target.incognito) {
            throw new Error('incognito_tab_required: tabId must refer to an incognito tab when incognito=true');
          }
          targetWindow = await getIncognitoWindow(target.windowId);
        } else if (!openNew) {
          const found = await findSessionIncognitoTarget(st);
          target = found?.tab || null;
          targetWindow = found?.window || null;
        }
        if (target && (!openNew || Number.isInteger(args.tabId))) {
          const waiter = waitForTabComplete(target.id, 15000, { expectNavigation: true, prevUrl: target.url || '', targetUrl: url, waitUntil: args.wait_until });
          waiter.catch(() => {});
          const stopDialogProbe = await startNavigationDialogProbe(target.id);
          const update = { url };
          if (args.background === false) update.active = true;
          try {
            tab = await Promise.race([chrome.tabs.update(target.id, update), waiter]);
            if (!tab.tabbeamDialogBlocked) tab = await waiter;
          } finally {
            await stopDialogProbe();
          }
          st.incognitoWindowId = target.windowId;
        } else {
          const found = await findSessionIncognitoTarget(st);
          targetWindow = found?.window || null;
          if (targetWindow?.id == null) {
            targetWindow = await chrome.windows.create({ url, incognito: true, focused: args.background === false });
            st.incognitoWindowId = targetWindow.id;
            tab = Array.isArray(targetWindow.tabs) ? (targetWindow.tabs.find((candidate) => candidate?.incognito) || targetWindow.tabs[0]) : null;
          } else {
            tab = await chrome.tabs.create({ windowId: targetWindow.id, url, active: args.background === false });
          }
          if (!tab?.id) throw new Error('incognito_window_create_failed: Chrome did not return an incognito tab');
          createdNewTab = true;
          st.tabs.set(tab.id, { borrowed: false, mark: null, workId: st.workId });
          if (sessions.get(sessionName) !== st) sessions.set(sessionName, st);
          await saveSessions();
          const waiter = waitForTabComplete(tab.id, 15000, { targetUrl: url, waitUntil: args.wait_until });
          waiter.catch(() => {});
          const stopDialogProbe = await startNavigationDialogProbe(tab.id);
          try {
            tab = await waiter;
          } finally {
            await stopDialogProbe();
          }
        }
      } else if (Number.isInteger(args.tabId)) {
        const existing = await ensureTabExists(args.tabId);
        const waiter = waitForTabComplete(args.tabId, 15000, { expectNavigation: true, prevUrl: existing.url || '', targetUrl: url, waitUntil: args.wait_until });
        waiter.catch(() => {});
        const stopDialogProbe = await startNavigationDialogProbe(args.tabId);
        const update = { url };
        if (args.background === false) update.active = true;
        try {
          tab = await Promise.race([chrome.tabs.update(args.tabId, update), waiter]);
          if (!tab.tabbeamDialogBlocked) tab = await waiter;
        } finally {
          await stopDialogProbe();
        }
      } else if (!openNew && Number.isInteger(st.currentTabId)) {
        const existing = await ensureTabExists(st.currentTabId);
        const waiter = waitForTabComplete(st.currentTabId, 15000, { expectNavigation: true, prevUrl: existing.url || '', targetUrl: url, waitUntil: args.wait_until });
        waiter.catch(() => {});
        const stopDialogProbe = await startNavigationDialogProbe(st.currentTabId);
        const update = { url };
        if (args.background === false) update.active = true;
        try {
          tab = await Promise.race([chrome.tabs.update(st.currentTabId, update), waiter]);
          if (!tab.tabbeamDialogBlocked) tab = await waiter;
        } finally {
          await stopDialogProbe();
        }
      } else {
        createdNewTab = true;
        const active = args.background === false;
        tab = await chrome.tabs.create({ url, active });
        st.tabs.set(tab.id, { borrowed: false, mark: null, workId: st.workId });
        if (sessions.get(sessionName) !== st) sessions.set(sessionName, st);
        await saveSessions();
        const waiter = waitForTabComplete(tab.id, 15000, { targetUrl: url, waitUntil: args.wait_until });
        waiter.catch(() => {});
        const stopDialogProbe = await startNavigationDialogProbe(tab.id);
        try {
          tab = await waiter;
        } finally {
          await stopDialogProbe();
        }
        if (args.group_title) {
          try {
            const opts = st.groupId ? { groupId: st.groupId, tabIds: [tab.id] } : { tabIds: [tab.id] };
            const gid = await chrome.tabs.group(opts);
            st.groupId = gid;
            await chrome.tabGroups.update(gid, { title: String(args.group_title) });
          } catch {
            st.groupId = null;
          }
        }
      }
      st.currentTabId = tab.id;
      const result = { success: true, url: tab.url || url, title: tab.title || '', tabId: tab.id, workId: st.workId, createdNewTab, incognito: Boolean(tab.incognito || incognito), wait_until: args.wait_until === 'domcontentloaded' ? 'domcontentloaded' : 'complete' };
      if (tab.downloadTriggered || tab.tabClosedForDownload) {
        result.download_triggered = true;
        result.tabClosedForDownload = true;
      }
      if (tab.tabbeamDialogBlocked) {
        result.dialog_blocked = tab.tabbeamDialogBlocked;
        result.navigation_warning = 'A JavaScript dialog is blocking page navigation; dismiss or accept it with handle_dialog.';
      }
      if (args.wake_background === true) {
        result.woke_background = true;
        result.wake_result = await wakeBackgroundTab(tab.id, { sessionName, settleMs: args.wake_settle_ms, keep_awake: args.keep_awake, auto_detach: args.auto_detach });
      }
      if (args.wait_for) {
        const wait = await waitAcrossFrames(tab.id, { selector: args.wait_for, text: args.wait_for_text, timeout_ms: args.timeout_ms, visible: true });
        result.wait_for = wait;
        result.ready = !wait.timedOut;
      }
      return result;
    }
    case 'wake_tab': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      const wake = await wakeBackgroundTab(tabId, { sessionName, settleMs: args.settle_ms, keep_awake: args.keep_awake, auto_detach: args.auto_detach });
      return { success: true, tabId, ...wake };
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
      const windowById = new Map();
      if (chrome.windows?.getAll) {
        try {
          const windows = await chrome.windows.getAll();
          for (const window of windows || []) {
            if (Number.isInteger(window?.id)) windowById.set(window.id, window);
          }
        } catch {}
      }
      if (chrome.windows?.get) {
        for (const tab of all) {
          if (!Number.isInteger(tab?.windowId) || windowById.has(tab.windowId)) continue;
          try {
            const window = await chrome.windows.get(tab.windowId);
            if (window) windowById.set(tab.windowId, window);
          } catch {}
        }
      }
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
      all.sort((a, b) => (Number(Boolean(b.active)) - Number(Boolean(a.active))) || ((b.id || 0) - (a.id || 0)));
      const totalCount = all.length;
      const offset = Math.max(0, Number(args?.offset) || 0);
      const limit = args?.limit != null
        ? Math.min(100, Math.max(1, Number(args.limit) || 20))
        : 20;
      const sliced = all.slice(offset, offset + limit);
      const visibility = new Map();
      await Promise.all(sliced.filter(t => st.tabs.has(t.id) && (args.include_visibility === true || wakeLeases.has(t.id)))
        .map(async t => visibility.set(t.id, (await probePageState(t.id))?.visibilityState ?? null)));
      const windows = Array.from(windowById.values())
        .filter((window) => Number.isInteger(window?.id))
        .sort((a, b) => a.id - b.id)
        .map((window) => ({
          id: window.id,
          state: normalizeWindowState(window.state),
          focused: Boolean(window.focused),
          incognito: Boolean(window.incognito),
          type: window.type || null,
          ...(Number.isFinite(window.left) ? { left: window.left } : {}),
          ...(Number.isFinite(window.top) ? { top: window.top } : {}),
          ...(Number.isFinite(window.width) ? { width: window.width } : {}),
          ...(Number.isFinite(window.height) ? { height: window.height } : {}),
        }));
      return {
        success: true,
        totalCount,
        returnedCount: sliced.length,
        truncated: offset + sliced.length < totalCount,
        windows,
        tabs: sliced.map((t) => ({
          tabId: t.id,
          windowId: t.windowId,
          url: t.url || '',
          title: t.title || '',
          active: Boolean(t.active),
          ...(visibility.has(t.id) ? { visibilityState: visibility.get(t.id) } : {}),
          incognito: Boolean(t.incognito),
          windowState: normalizeWindowState(windowById.get(t.windowId)?.state),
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
        await releaseWake(tid, sessionName);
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
      for (const [cursorId, cached] of snapshotCursors) {
        if (cached.session === sessionName) snapshotCursors.delete(cursorId);
      }
      for (const baseKey of Array.from(snapshotBaselines.keys())) {
        if (baseKey.startsWith(`${sessionName}:`)) snapshotBaselines.delete(baseKey);
      }
      const groupIdBefore = st.groupId;
      const keepGroup = args.keep_group === true && groupIdBefore != null;
      st.currentTabId = null;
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
      if (!st.tabs.size && st.currentTabId === null && !keepGroup) sessions.delete(sessionName);
      return reply;
    }
    case 'snapshot': {
      const tabId = getTargetTabId(sessionName, args);
      const targetTab = await ensureTabExists(tabId);
      const cacheKey = snapshotCacheKey(sessionName, tabId, targetTab.url, args);
      const cachedSnapshot = cacheKey ? snapshotCache.get(cacheKey) : null;
      const useCachedSnapshot = Boolean(cachedSnapshot && cachedSnapshot.expires > Date.now());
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
          ...(cached.snapshot_meta || {}),
        };
      }
      const ariaMode = args.format !== 'tree';
      const NODE_LIMIT = snapshotNodeLimit(args.max_nodes);
      const snapOpts = {
        max_nodes: NODE_LIMIT,
        interactive: Boolean(args.interactive),
        viewportOnly: Boolean(args.viewport_only),
        collapseRepeats: Boolean(args.collapse_repeats),
        ...(Number.isInteger(args.depth) && args.depth >= 0 ? { depth: args.depth } : {}),
      };
      const scopeSelector = args.selector ? String(args.selector) : null;
      let snap;
      if (useCachedSnapshot) {
        snap = { ...cachedSnapshot.value };
      } else if (args.ref) {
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
        if (!subFrames.length) {
          snap = main;
        } else if (ariaMode) {
          const textParts = main.tree_text ? [main.tree_text] : [];
          let totalNodes = main.tree_text?.match(/^@e\d+ /gm)?.length ?? 0;
          let totalCandidates = Number(main.candidates_total ?? totalNodes);
          let truncatedNodes = Boolean(main.nodes_truncated);
          for (const sub of subFrames) {
            const rawText = String(sub.result.tree_text || '').trim();
            totalCandidates += Number(sub.result.candidates_total ?? rawText.match(/^@e\d+ /gm)?.length ?? 0);
            if (!rawText) continue;
            const rewritten = rawText.replace(/(^|\n)@e(\d+)(?= )/g, `$1@ef${sub.frameId}-$2`);
            const lines = rewritten.split('\n');
            const kept = lines.filter((line) => {
              if (!line.startsWith('@e')) return true;
              if (totalNodes >= NODE_LIMIT) return false;
              totalNodes++;
              return true;
            });
            if (kept.length < lines.length || sub.result.nodes_truncated) truncatedNodes = true;
            if (!kept.length) continue;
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
            candidates_total: totalCandidates,
            ...(truncatedNodes ? { nodes_truncated: true, node_limit: NODE_LIMIT } : {}),
          };
        } else {
          const mergedTree = Array.isArray(main.tree) ? [...main.tree] : [];
          let totalCandidates = Number(main.candidates_total ?? mergedTree.length);
          let truncatedNodes = Boolean(main.nodes_truncated);
          for (const sub of subFrames) {
            const subNodes = Array.isArray(sub.result.tree) ? sub.result.tree : [];
            totalCandidates += Number(sub.result.candidates_total ?? subNodes.length);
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
            candidates_total: totalCandidates,
            ...(truncatedNodes ? { nodes_truncated: true, node_limit: NODE_LIMIT } : {}),
          };
        }
        if (subFrames.length) {
          let count = 0;
          let largest;
          for (const { result } of frameResults) {
            const canvas = result?.canvas_detected;
            if (!canvas) continue;
            count += canvas.count;
            const size = canvas.largest;
            if (!largest || size.width * size.height > largest.width * largest.height) largest = size;
          }
          if (largest) snap.canvas_detected = { count, largest };
        }
      }
      if (!snap) return snap;
      const optionsKey = `${ariaMode}:${Boolean(snapOpts.interactive)}:${Boolean(snapOpts.viewportOnly)}:${snapOpts.depth ?? ''}:${NODE_LIMIT}:${scopeSelector || ''}:${args.ref || ''}`;
      const scrollMetrics = await runInPage(tabId, pageScrollMetrics, [], 'ISOLATED', { timeoutMs: 3000 }).catch(() => null);
      const deltaEnabled = args.delta === true || args.delta === 'auto';
      const forceFull = args.delta === false || args.full === true;
      const rawSnap = { ...snap };
      snap = computeSnapshotDelta(tabId, snap, ariaMode, scrollMetrics?.scrollY, deltaEnabled, forceFull, optionsKey, args.delta === true);
      const snapshotMeta = {
        snapshot_mode: snap.snapshot_mode,
        snapshot_gen: snap.snapshot_gen,
        invalidate_reason: snap.invalidate_reason,
      };
      if (deltaEnabled && snap.snapshot_mode === 'delta') {
        return snap;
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
            snapshot_meta: snapshotMeta,
          });
          return {
            url: snap.url,
            title: snap.title,
            tree_text: snap.tree_text.slice(0, maxChars),
            truncated: true,
            next_cursor: cursorId,
            frames: snap.frames,
            ...snapshotMeta,
            ...(snap.canvas_detected ? { canvas_detected: snap.canvas_detected } : {}),
            ...(snap.nodes_truncated
              ? { nodes_truncated: true, node_limit: snap.node_limit, candidates_total: snap.candidates_total }
              : {}),
          };
        }
      }
      if (cacheKey && snap) {
        snapshotCache.set(cacheKey, { tabId, expires: Date.now() + 250, value: rawSnap });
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
      const knownWaitArgs = new Set(['tabId', 'session', 'selector', 'text', 'text_gone', 'url_includes', 'timeout_ms', 'settle_ms', 'ms', 'delay_ms', 'frame', 'all_frames', 'cursor', 'snapshot', 'visible']);
      const unknownWaitArgs = Object.keys(args || {}).filter((key) => !knownWaitArgs.has(key));
      const delayValue = args?.ms ?? args?.delay_ms;
      if (delayValue !== undefined) {
        if (!Number.isInteger(Number(delayValue)) || Number(delayValue) <= 0 || Number(delayValue) > 30000) {
          throw missingParameterError('wait ms/delay_ms must be a positive integer up to 30000');
        }
        await new Promise((resolve) => setTimeout(resolve, Number(delayValue)));
        return { success: true, waited_ms: Number(delayValue), mode: 'delay' };
      }
      const hasCondition = Boolean(args?.selector || args?.text || args?.text_gone || args?.url_includes || args?.settle_ms);
      if (!hasCondition || unknownWaitArgs.length > 0) {
        if (!hasCondition) throw missingParameterError('wait requires selector, text, text_gone, url_includes, settle_ms, ms, or delay_ms');
        throw missingParameterError('Unknown wait parameter(s): ' + unknownWaitArgs.join(', ') + '. Legal parameters: ' + Array.from(knownWaitArgs).join(', '));
      }
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      const settleMs = Math.min(10000, Math.max(0, Number(args.settle_ms) || 0));
      let waitRes;
      if (settleMs > 0 && !args.selector && !args.text && !args.text_gone) {
        const timeoutMs = Math.min(60000, Math.max(200, Number(args.timeout_ms) || 10000));
        waitRes = await runInPage(tabId, pageWaitForDomSettle, [{ settleMs, timeoutMs }], 'ISOLATED', { timeoutMs: timeoutMs + 1500, frameId: parseFrameArg(args.frame) ?? 0 });
      } else {
        waitRes = await waitAcrossFrames(tabId, args);
        if (settleMs > 0 && !waitRes.timedOut) {
          const timeoutMs = Math.min(60000, Math.max(200, Number(args.timeout_ms) || 10000));
          const frameId = Number.isInteger(waitRes.frameId) ? waitRes.frameId : (parseFrameArg(args.frame) ?? 0);
          const settled = await runInPage(tabId, pageWaitForDomSettle, [{ settleMs, timeoutMs }], 'ISOLATED', { timeoutMs: timeoutMs + 1500, frameId });
          waitRes = { ...waitRes, ...settled };
        } else if (settleMs > 0 && waitRes.timedOut) {
          waitRes = { ...waitRes, ok: true, settled: false, waited_ms: 0 };
        }
      }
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
      const selector = args.selector ?? args.ref;
      const coordinateClick = (selector == null || String(selector).trim() === '') && (args.x !== undefined || args.y !== undefined);
      if (coordinateClick && (!Number.isFinite(Number(args.x)) || !Number.isFinite(Number(args.y)))) {
        throw missingParameterError('Missing required parameter: x and y (number) for coordinate click');
      }
      if (!coordinateClick && (typeof selector !== 'string' || !selector.trim())) {
        throw missingParameterError('Missing required parameter: selector (or ref / x,y) for click');
      }
      const tabId = getTargetTabId(sessionName, args);
      const tab = await ensureTabExists(tabId);
      let changeToken = null;
      let changeObserverStarted = null;
      if (args.observe_changes === true) {
        await ensureWriteBaseline(tabId, sessionName);
        changeToken = 'click-' + Date.now() + '-' + Math.random().toString(36).slice(2);
        changeObserverStarted = await beginPageChangeObservation(tabId, changeToken);
      }
      const beforeTabs = await chrome.tabs.query({}).catch(() => []);
      const beforeTabIds = new Set(beforeTabs.map((t) => t?.id).filter((id) => id != null));
      const createdTabs = new Map();
      const onTabCreated = (newTab) => {
        if (!newTab || newTab.id == null || beforeTabIds.has(newTab.id)) return;
        if (newTab.openerTabId === tabId || newTab.openerTabId == null || newTab.windowId === tab.windowId) {
          createdTabs.set(newTab.id, newTab);
        }
      };
      chrome.tabs.onCreated?.addListener?.(onTabCreated);
      let clickOutcome;
      let openedTabs = [];
      try {
        const dialogSpec = normalizeDialogOption(args);
        const clickOpts = { force: Boolean(args.force) };
        clickOutcome = await withOptionalDialogHandler(tabId, dialogSpec, async () => {
          if (coordinateClick) {
            const x = Number(args.x);
            const y = Number(args.y);
            await maybeRenderAiCursor(tabId, args, sessionName, 'Clicking...', { x, y, ripple: true });
            const wasAttached = attachedDebuggers.has(tabId);
            try {
              await ensureDebugger(tabId, 5000);
              await cdpSend(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
              await cdpSend(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
              await cdpSend(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
            } finally {
              if (!wasAttached && !networkCaptures.get(tabId)?.active) await detachDebugger(tabId);
            }
            return { success: true, x, y, coordinate: true };
          }
          await maybeRenderAiCursor(tabId, args, sessionName, 'Clicking...', { ripple: true });
          const target = await runOnTargetElement(tabId, selector, pageResolveClick, [clickOpts], {
            frame: args.frame,
            timeoutMs: 12000,
          });
          if (!target.res?.success) {
            const err = commandError(target.res, 'Click failed');
            if (!err.code || err.code === 'command_error') err.code = 'click_blocked';
            throw err;
          }
          return { ...target.res, ...(target.frameId ? { frameId: target.frameId } : {}) };
        });
        const maybeOpensTab = Boolean(clickOutcome.maybeOpensTab);
        delete clickOutcome.maybeOpensTab;
        const collectOpenedTabs = async () => {
          const seen = new Map();
          const afterTabs = await chrome.tabs.query({}).catch(() => []);
          for (const t of afterTabs) {
            if (!t || t.id == null || beforeTabIds.has(t.id)) continue;
            if (t.openerTabId === tabId || createdTabs.has(t.id) || t.windowId === tab.windowId) {
              seen.set(t.id, {
                tabId: t.id,
                windowId: t.windowId ?? null,
                url: t.url || t.pendingUrl || '',
                title: t.title || '',
              });
            }
          }
          for (const [cid, ctab] of createdTabs.entries()) {
            if (seen.has(cid)) continue;
            let live = ctab;
            try { live = await chrome.tabs.get(cid); } catch {}
            seen.set(cid, {
              tabId: cid,
              windowId: live?.windowId ?? ctab?.windowId ?? null,
              url: live?.url || live?.pendingUrl || ctab?.url || ctab?.pendingUrl || '',
              title: live?.title || ctab?.title || '',
            });
          }
          return Array.from(seen.values());
        };
        openedTabs = await collectOpenedTabs();
        if (openedTabs.length === 0 && (maybeOpensTab || createdTabs.size > 0)) {
          await new Promise((r) => setTimeout(r, 80));
          openedTabs = await collectOpenedTabs();
        }
      } finally {
        chrome.tabs.onCreated?.removeListener?.(onTabCreated);
      }
      if (openedTabs.length > 0) {
        for (const openedTab of openedTabs) {
          if (!st.tabs.has(openedTab.tabId)) {
            st.tabs.set(openedTab.tabId, { borrowed: false, mark: null, workId: st.workId });
          }
        }
        if (sessions.get(sessionName) === st) await saveSessions();
        clickOutcome.opened_tabs = openedTabs;
      }
      if (args.observe_changes === true && clickOutcome.success !== false) {
        const observed = changeToken ? await finishPageChangeObservation(tabId, changeToken, args.settle_ms, args.debounce_ms) : null;
        clickOutcome.state_changes = changeObserverStarted?.observing
          ? observed
          : await observeWriteChanges(tabId, sessionName);
        if (clickOutcome.state_changes?.added_count === 0 && clickOutcome.state_changes?.unchanged === true) {
          const after = await chrome.tabs.get(tabId).catch(() => null);
          if (after?.url === tab.url) clickOutcome.state_unchanged = true;
        }
      }
      if (!args.wait_for) {
        if (args.snapshot) {
          try {
            clickOutcome.observation = await executeCommand('snapshot', { tabId, interactive: true }, sessionName);
          } catch {}
        }
        return await addWriteSummary(tabId, clickOutcome, selector || null);
      }
      try {
        const wait = await waitAcrossFrames(tabId, {
          selector: args.wait_for,
          timeout_ms: args.timeout_ms,
          visible: true,
        });
        if (wait.timedOut) return await addWriteSummary(tabId, { ...clickOutcome, wait }, selector || null);
        const obsFrameId = Number.isInteger(wait.frameId) ? wait.frameId : 0;
        const observation = await runInPage(tabId, pageSnapshot, [null, false, args.wait_for], 'ISOLATED', {
          frameId: obsFrameId,
        });
        return await addWriteSummary(tabId, { ...clickOutcome, wait, observation }, selector || null);
      } catch (error) {
        return await addWriteSummary(tabId, { ...clickOutcome, observation_error: error.message }, selector || null);
      }
    }
    case 'fill': {
      const selector = args.selector ?? args.ref;
      if (typeof selector !== 'string' || !selector.trim()) {
        throw missingParameterError('Missing required parameter: selector (or ref) for fill');
      }
      if (args.value === undefined) throw missingParameterError('Missing required parameter: value for fill');
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      if (args.observe_changes === true) await ensureWriteBaseline(tabId, sessionName);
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
            prep = await runOnTargetElement(tabId, selector, pagePrepareTypeFocus, [clearFirst], {
              frame: args.frame,
              timeoutMs: 12000,
            });
            if (!prep.res?.success) throw commandError(prep.res, 'Fill target not found');
            if (prep.res.tag === 'select') {
              const selected = await runOnTargetElement(tabId, selector, pageResolveFill, [valStr], {
                frame: args.frame,
                timeoutMs: 12000,
              });
              if (!selected.res?.success) throw commandError(selected.res, 'Select fill failed');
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
        const canCdp = typeof chrome?.debugger?.attach === 'function' && typeof chrome?.debugger?.sendCommand === 'function';
        const target = await runOnTargetElement(tabId, selector, pageResolveFill, [valStr, { preferCdp: canCdp }], {
          frame: args.frame,
          timeoutMs: 12000,
        });
        if (!target.res?.success && !(target.res?.no_effect && target.res?.needsCdpInsert && canCdp)) throw commandError(target.res, 'Fill failed');
        if (target.res.needsCdpInsert && canCdp) {
          const targetFrameId = target.frameId ?? 0;
          const wasAttached = attachedDebuggers.has(tabId);
          try {
            await ensureDebugger(tabId, 5000);
            await cdpSend(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
            const prep = await runInPage(tabId, pagePrepareTypeFocus, [target.selector, true], 'ISOLATED', {
              frameId: targetFrameId,
              timeoutMs: 8000,
            });
            if (!prep?.success) throw new Error(prep?.error || 'Fill target not found');
            if (valStr.length > 0) {
              await cdpSend(tabId, 'Input.insertText', { text: valStr });
            }
            if (args.press_enter) {
              await cdpSend(tabId, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
              await cdpSend(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
            }
          } finally {
            if (!wasAttached && !networkCaptures.get(tabId)?.active) await detachDebugger(tabId);
          }
          const verified = await runInPage(tabId, pageVerifyContentEditable, [target.selector, valStr, target.res.before], 'ISOLATED', {
            frameId: targetFrameId,
            timeoutMs: 8000,
          });
          if (!verified?.ok) {
            fillOutcome = {
              success: false, verified: false, no_effect: true,
              warning: 'contenteditable value did not change after fill',
              actual_preview: verified?.actual_preview || '',
              tag: target.res.tag, mode: 'contenteditable', via: 'cdp',
            };
          } else fillOutcome = {
            success: true,
            tag: target.res.tag,
            mode: 'contenteditable',
            via: 'cdp',
            ...(target.frameId ? { frameId: target.frameId } : {}),
          };
        } else {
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
      }
      if (args.observe_changes === true && fillOutcome.success !== false) {
        fillOutcome.state_changes = await observeWriteChanges(tabId, sessionName);
      }
      if (args.snapshot) {
        try {
          fillOutcome.observation = await executeCommand('snapshot', { tabId, interactive: true }, sessionName);
        } catch {}
      }
      return await addWriteSummary(tabId, fillOutcome, selector);
    }
    case 'fill_form': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      const rawFields = Array.isArray(args.fields) ? args.fields : (Array.isArray(args.elements) ? args.elements : []);
      if (!rawFields.length) throw new Error('fill_form requires a non-empty fields array');
      if (args.observe_changes === true) await ensureWriteBaseline(tabId, sessionName);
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
      if (args.observe_changes === true && out.success) {
        out.state_changes = await observeWriteChanges(tabId, sessionName);
      }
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
        : (Number.isFinite(Number(args.since_ms)) ? Number(args.since_ms) : Date.now() - 5000);
      const includeSeen = args.include_seen === true;
      const nameFilter = String(args.filename_includes || args.filename || '').toLowerCase();
      const urlFilter = String(args.url_includes || '').toLowerCase();
      const isFinalFilename = (filename) => {
        if (typeof filename !== 'string' || filename.trim() === '' || /(?:\.crdownload|\.tmp)$/i.test(filename.trim())) return false;
        const basename = filename.trim().split(/[\\/]/).pop();
        return !/^(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(basename);
      };
      const matchItem = (d) => {
        if (!d) return false;
        if (!includeSeen && consumedDownloadIds.has(d.id)) return false;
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
        const hit = merged.find((item) => matchItem(item)
          && (item.state === 'interrupted' || (item.state === 'complete' && isFinalFilename(item.filename))));
        if (hit) {
          if (hit.state === 'interrupted') {
            throw new Error(`Download interrupted: ${hit.error || 'unknown'}`);
          }
          if (hit.state === 'complete') {
            consumedDownloadIds.add(hit.id);
            while (consumedDownloadIds.size > 200) consumedDownloadIds.delete(consumedDownloadIds.values().next().value);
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
      const code = args.code ?? args.expression ?? args.script;
      if (typeof code !== 'string' || !code.trim()) {
        throw missingParameterError('Missing required parameter: code (string) for evaluate');
      }
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      const evalTimeout = Number(args.timeout_ms) > 0 ? Math.min(60000, Number(args.timeout_ms)) : 10000;
      const frameId = parseFrameArg(args.frame) ?? 0;
      const dialogSpec = normalizeDialogOption(args);
      try {
        return await withOptionalDialogHandler(tabId, dialogSpec, async () => {
          const res = await runInPage(tabId, pageEval, [code], 'MAIN', { timeoutMs: evalTimeout, frameId });
          if (res?.cspBlocked) {
            const wasAttached = attachedDebuggers.has(tabId);
            try {
              const out = await cdpSend(tabId, 'Runtime.evaluate', {
                expression: `(${pageEval})(${JSON.stringify(code)})`,
                awaitPromise: true, returnByValue: true, userGesture: true,
              }, evalTimeout);
              if (out?.exceptionDetails) {
                throw new Error(out.exceptionDetails.exception?.description || out.exceptionDetails.text || 'Evaluate failed');
              }
              const evaluated = out?.result?.value;
              if (!evaluated?.ok) throw new Error(evaluated?.error || 'Evaluate failed');
              const value = evaluated.value;
              return capEvaluateReply({ type: typeof value, value, via: 'cdp' }, args.max_chars);
            } finally {
              if (!wasAttached && !networkCaptures.get(tabId)?.active && !dialogSpec) await detachDebugger(tabId);
            }
          }
          if (!res?.ok) throw new Error(res?.error || 'Evaluate failed');
          return capEvaluateReply({ type: typeof res.value, value: res.value }, args.max_chars);
        });
      } catch (error) {
        const message = error?.message || String(error);
        if (/timed out after \d+ms/i.test(message)) {
          try {
            const targetTab = await chrome.tabs.get(tabId);
            let hidden = targetTab?.active === false;
            if (!hidden && chrome.windows?.get && Number.isInteger(targetTab?.windowId)) {
              const targetWindow = await chrome.windows.get(targetTab.windowId);
              hidden = targetWindow?.state === 'minimized';
            }
            if (hidden && !message.includes('tab is in background/hidden')) {
              throw new Error(`${message} (tab is in background/hidden; Chrome throttles setTimeout/async loops — use batch + native wait/click or wake_tab)`);
            }
          } catch (diagnosticError) {
            if (diagnosticError?.message?.includes('tab is in background/hidden')) throw diagnosticError;
          }
        }
        throw error;
      }
    }
    case 'fetch_with_cookies': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      const rawUrl = typeof args.url === 'string' ? args.url.trim() : '';
      if (!rawUrl) throw new Error('Specify url for fetch_with_cookies');
      const method = String(args.method || 'GET').toUpperCase();
      const headers = args.headers && typeof args.headers === 'object' && !Array.isArray(args.headers)
        ? { ...args.headers }
        : {};
      let body = args.body;
      if (body !== undefined && body !== null && typeof body === 'object') {
        body = JSON.stringify(body);
        if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
          headers['Content-Type'] = 'application/json';
        }
      } else if (body !== undefined && body !== null) {
        body = String(body);
      }
      const timeoutMs = Math.min(60000, Math.max(200, Number(args.timeout_ms) || 15000));
      const maxChars = Math.min(60000, Math.max(100, Number(args.max_chars) || 20000));
      const frameId = parseFrameArg(args.frame) ?? 0;
      return await runInPage(
        tabId,
        pageFetchWithCookies,
        [{ url: rawUrl, method, headers, body, timeoutMs, maxChars }],
        'MAIN',
        { timeoutMs: timeoutMs + 3000, frameId },
      );
    }
    case 'hover': {
      const selector = args.selector ?? args.ref;
      const coordinateHover = (selector == null || String(selector).trim() === '') && (args.x !== undefined || args.y !== undefined);
      if (coordinateHover && (!Number.isFinite(Number(args.x)) || !Number.isFinite(Number(args.y)))) {
        throw missingParameterError('Missing required parameter: x and y (number) for coordinate hover');
      }
      if (!coordinateHover && (typeof selector !== 'string' || !selector.trim())) {
        throw missingParameterError('Missing required parameter: selector (or ref / x,y) for hover');
      }
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      const changeToken = args.observe_changes === true ? 'hover-' + Date.now() + '-' + Math.random().toString(36).slice(2) : null;
      let rect;
      if (coordinateHover) {
        rect = { found: true, x: Number(args.x), y: Number(args.y) };
      } else {
        const target = await runOnTargetElement(tabId, selector, pageLocateRect, [null], {
          frame: args.frame,
          timeoutMs: 10000,
        });
        rect = target.res;
        if (!rect?.found) throw new Error(rect?.error || `Element not found: ${selector}`);
      }
      await maybeRenderAiCursor(tabId, args, sessionName, 'Hovering...', { x: rect.x, y: rect.y });
      const wasAttached = attachedDebuggers.has(tabId);
      let observedChanges = null;
      try {
        await ensureDebugger(tabId, 5000);
        await cdpSend(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
        await cdpSend(tabId, 'Page.setWebLifecycleState', { state: 'active' }).catch(() => {});
        if (changeToken) await beginPageChangeObservation(tabId, changeToken);
        if (!coordinateHover) {
          const emitted = await runOnTargetElement(tabId, selector, pageLocateRect, [{ emit: true }], { frame: args.frame, timeoutMs: 5000 });
          if (emitted?.res?.found) rect = emitted.res;
        }
        await cdpSend(tabId, 'Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: rect.x,
          y: rect.y,
        });
        if (changeToken) observedChanges = await finishPageChangeObservation(tabId, changeToken, args.settle_ms, args.debounce_ms);
        else await new Promise((resolve) => setTimeout(resolve, 120));
      } finally {
        if (!wasAttached && !networkCaptures.get(tabId)?.active) await detachDebugger(tabId);
      }
      const result = { success: true, ...(selector ? { selector } : { coordinate: true }), x: rect.x, y: rect.y };
      if (changeToken) result.state_changes = observedChanges || { unchanged: true, added_count: 0, added_elements: [], settled_ms: 0 };
      if (args.wait_for_selector) {
        result.wait_for_selector = await waitAcrossFrames(tabId, {
          selector: String(args.wait_for_selector),
          timeout_ms: 1500,
          visible: true,
          frame: args.frame,
        });
      }
      if (args.include_snapshot === true) {
        result.snapshot = await executeCommand('snapshot', { tabId }, sessionName);
      }
      return result;
    }
    case 'scroll': {
      const targetSelector = args.selector ?? args.ref;
      const scrollTo = args.to ?? args.ref ?? ((!args.until_selector && !args.until_text) ? args.selector : undefined);
      const tabId = getTargetTabId(sessionName, args);
      const tab = await ensureTabExists(tabId);
      if (args.until_selector || args.until_text) {
        const frameId = parseFrameArg(args.frame) ?? 0;
        return await runInPage(
          tabId,
          pageScrollUntil,
          [{
            until_selector: args.until_selector,
            until_text: args.until_text,
            selector: targetSelector,
            max_scrolls: args.max_scrolls,
            interval_ms: args.interval_ms,
            ...(args.stall_grace_ms !== undefined ? { stall_grace_ms: args.stall_grace_ms } : {}),
            to: scrollTo,
            delta_y: args.delta_y,
          }],
          'ISOLATED',
          { timeoutMs: 35000, frameId },
        );
      }
      if (scrollTo !== undefined && scrollTo !== null && String(scrollTo).trim() !== '') {
        const to = String(scrollTo).trim();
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
      if (chrome.windows?.get && tab.windowId != null) {
        const win = await chrome.windows.get(tab.windowId);
        if (win?.state === 'minimized') {
          throw Object.assign(new Error('The browser window is minimized and cannot capture a screenshot. Restore the window or use snapshot/read_page.'), { code: 'screenshot_window_minimized' });
        }
      }
      const format = args.format === 'jpeg' ? 'jpeg' : 'png';
      const quality = format === 'jpeg' ? Math.min(100, Math.max(1, Number(args.quality) || 80)) : undefined;
      const fullPage = args.full_page === true;
      const requestedTimeout = Number(args.timeout_ms);
      const screenshotTimeoutMs = Number.isFinite(requestedTimeout) && requestedTimeout > 0
        ? Math.min(15000, Math.max(1000, requestedTimeout))
        : 6000;
      const captureScreenshot = async (params) => {
        try {
          return await cdpSend(tabId, 'Page.captureScreenshot', params, screenshotTimeoutMs);
        } catch (error) {
          if (!/timed out/i.test(error?.message || '')) throw error;
          const activity = tab.active ? 'The tab activity state is unknown or it may not be capturable' : 'The tab is inactive/backgrounded';
          throw Object.assign(new Error(`Screenshot capture timed out after ${screenshotTimeoutMs}ms. ${activity}; switch the tab to the foreground or use snapshot/read_page.`), { code: 'screenshot_tab_not_capturable' });
        }
      };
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
            const res = await captureScreenshot({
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
          }
        }
        const wasAttached = attachedDebuggers.has(tabId);
        try {
          const res = await captureScreenshot({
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
        wakeLeases.delete(args.tabId);
        const detached = await detachDebugger(args.tabId);
        return { success: true, detached: detached ? [args.tabId] : [] };
      }
      const list = Array.from(attachedDebuggers);
      for (const tid of list) {
        wakeLeases.delete(tid);
        await detachDebugger(tid);
      }
      return { success: true, detached: list };
    }
    case 'reload_extension': {
      await prepareSessionReload().catch(() => {});
      setTimeout(() => {
        try { chrome.runtime.reload(); } catch {}
      }, 50);
      return { reloading: true };
    }
    default:
      throw new Error(`Unsupported action: ${action}`);
  }
}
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
async function probeDaemon(url) {
  const statusUrl = statusUrlFor(url);
  if (!statusUrl) return false;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 2000);
  try {
    await fetch(statusUrl, { cache: 'no-store', signal: ctrl.signal });
    return true;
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
        const normalized = commandError(err);
        reply = {
          ok: false,
          error: {
            code: typeof normalized.code === 'string' && normalized.code ? normalized.code : 'command_error',
            message: normalized.message,
            ...(normalized.blocked !== undefined ? { blocked: normalized.blocked === 'occluded' ? true : normalized.blocked, ...(normalized.blocked === 'occluded' ? { blocked_reason: 'occluded' } : {}) } : {}),
            ...(normalized.coveredBy !== undefined ? { coveredBy: normalized.coveredByDetails || normalized.coveredBy } : {}),
            ...(normalized.coveredByDetails !== undefined ? { coveredByDetails: normalized.coveredByDetails } : {}),
            ...(normalized.notFound ? { notFound: true } : {}),
            ...(normalized.ref_stale ? { ref_stale: true } : {}),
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
export const __test = {
  handleCommand,
  executeCommand,
  wakeBackgroundTab,
  pageWaitForDomSettle,
  sessions,
  tabQueues,
  snapshotCursors,
  snapshotBaselines,
  snapshotStates,
  snapshotCache,
  snapshotCacheKey,
  recentDownloads,
  consumedDownloadIds,
  networkCaptures,
  attachedDebuggers,
  debuggerAttachInFlight,
  debuggerDetachInFlight,
  armedDialogHandlers,
  statusUrlFor,
  probeDaemon,
  findDeep,
  pageSnapshot,
  pageFind,
  pageRead,
  pageResolveClick,
  pageResolveFill,
  pageVerifyContentEditable,
  pageFillFormLocal,
  pagePrepareTypeFocus,
  pageScrollUntil,
  pageScrollToTarget,
  pageFetchWithCookies,
  parseRefSelector,
  rewriteRef,
  normalizeDialogOption,
  commandError,
  resolveKeySpec,
  resolveCursorConfig,
  capEvaluateReply,
  pageRenderAiCursor,
};
