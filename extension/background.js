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

// Session state: sessionName -> { currentTabId, tabs: Map<tabId, { borrowed, groupId, mark, workId }>, groupId, workId }
const sessions = new Map();
const attachedDebuggers = new Set();
const networkCaptures = new Map(); // tabId -> { active, requests: Map<reqId, obj>, order: [] }
const snapshotCursors = new Map(); // cursorId -> { url, title, text, createdAt }
const busyTabs = new Map(); // tabId -> { depth, timer, shown }
const tabQueues = new Map(); // tabId -> promise chain for commands targeting that tab

const BUSY_FAVICON = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#2563eb"/><path d="M8 5l4 19 5-6 6 7 3-3-6-7 8-1L8 5z" fill="white" stroke="white" stroke-linejoin="round"/></svg>',
);

const sessionActions = new Set(['navigate', 'attach_tab', 'find_tab', 'mark_tab',
  'close_tab', 'close_session', 'finish_browser_work', 'list_tabs']);
const tabQueuedActions = new Set([
  'navigate', 'mark_tab', 'close_tab', 'snapshot', 'find', 'read_page', 'wait',
  'click', 'fill', 'evaluate', 'hover', 'scroll', 'motion_observe', 'motion_test',
  'mouse_click', 'send_keys', 'screenshot', 'save_as_pdf', 'network', 'upload', 'cdp',
  'detach_debugger',
]);
const tabWriteActions = new Set([
  'navigate', 'mark_tab', 'close_tab', 'click', 'fill', 'evaluate', 'hover', 'scroll',
  'motion_observe', 'motion_test', 'mouse_click', 'send_keys', 'network', 'upload', 'cdp',
  'detach_debugger',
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

function withTabQueue(tabId, operation) {
  if (!Number.isInteger(tabId)) return operation();
  const previous = tabQueues.get(tabId) || Promise.resolve();
  const current = previous.catch(() => {}).then(operation);
  tabQueues.set(tabId, current);
  current.finally(() => {
    if (tabQueues.get(tabId) === current) tabQueues.delete(tabId);
  }).catch(() => {});
  return current;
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
  const { expectNavigation = false, prevUrl = '', targetUrl = '' } = opts;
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
    const settle = (tab) => {
      if (!tab || tab.status !== 'complete' || tab.pendingUrl) return false;
      if (targetUrl && !isBlank(targetUrl) && isBlank(tab.url)) return false;
      if (!sawLoading && !isHashOnly(tab.url)) return false;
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

async function ensureDebugger(tabId) {
  if (attachedDebuggers.has(tabId)) return;
  try {
    await chrome.debugger.attach({ tabId }, '1.3');
    attachedDebuggers.add(tabId);
  } catch (err) {
    throw err;
  }
}

async function detachDebugger(tabId) {
  if (!attachedDebuggers.has(tabId)) return false;
  attachedDebuggers.delete(tabId);
  try {
    await chrome.debugger.detach({ tabId });
  } catch {}
  return true;
}

async function cdpSend(tabId, method, params = {}) {
  await ensureDebugger(tabId);
  return await chrome.debugger.sendCommand({ tabId }, method, params);
}

chrome.debugger.onDetach.addListener((source) => {
  if (source?.tabId != null) {
    attachedDebuggers.delete(source.tabId);
    const cap = networkCaptures.get(source.tabId);
    if (cap) cap.active = false;
  }
});

chrome.debugger.onEvent.addListener((source, method, params) => {
  const tabId = source?.tabId;
  if (tabId == null) return;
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
  attachedDebuggers.delete(tabId);
  networkCaptures.delete(tabId);
  const busy = busyTabs.get(tabId);
  if (busy?.timer) clearTimeout(busy.timer);
  busyTabs.delete(tabId);
  for (const [name, st] of sessions) {
    if (st.tabs.delete(tabId)) changed = true;
    if (st.currentTabId === tabId) {
      changed = true;
      st.currentTabId = null;
    }
    if (st.tabs.size === 0 && st.currentTabId === null) {
      sessions.delete(name);
      changed = true;
    }
  }
  if (changed) await saveSessions();
});

async function runInPage(tabId, func, args = [], world = 'MAIN') {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    world,
    func,
    args,
  });
  if (!results || !results.length) return null;
  const res = results[0];
  if (res.error) throw new Error(res.error.message || String(res.error));
  return res.result;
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

function pageSnapshot(targetRef, ariaMode, scopeSelector) {
  if (!window.__tabbeamRefs) window.__tabbeamRefs = new Map();
  for (const [id, el] of window.__tabbeamRefs) {
    if (!el?.isConnected) window.__tabbeamRefs.delete(id);
  }
  if (!window.__tabbeamRefIds) {
    window.__tabbeamRefIds = new WeakMap();
    for (const [id, el] of window.__tabbeamRefs) window.__tabbeamRefIds.set(el, id);
  }
  if (!window.__tabbeamRefSeq) window.__tabbeamRefSeq = 1;

  const isVisible = (el) => {
    if (!el || el.nodeType !== 1) return false;
    if (el.tagName !== 'BODY' && el.getClientRects().length === 0) return false;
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
    if (aria) return aria.trim().slice(0, 100);
    const raw = (el.textContent || (el.type === 'password' ? '' : el.value) || '').replace(/\s+/g, ' ').trim();
    return raw.slice(0, 120);
  };

  const root = scopeSelector ? document.querySelector(scopeSelector) : targetRef && window.__tabbeamRefs.get(targetRef) ? window.__tabbeamRefs.get(targetRef) : document.body;
  if (!root) return { url: location.href, title: document.title, tree: [], frames: [] };

  const interactiveSelector =
    'a[href],button,input,textarea,select,summary,[role="button"],[role="link"],[role="textbox"],[role="menuitem"],[role="option"],[role="tab"],[role="checkbox"],[role="radio"],[role="switch"],[role="combobox"],[role="listbox"],[contenteditable="true"],h1,h2,h3';

  const NODE_LIMIT = 400;
  let nodesTruncated = false;
  const nodes = [];
  const seen = new Set();
  const children = root.querySelectorAll(interactiveSelector);
  const candidates = scopeSelector && root.matches(interactiveSelector) ? [root, ...children] : children;
  for (const el of candidates) {
    if (seen.has(el) || !isVisible(el)) continue;
    seen.add(el);
    const ref = getRef(el);
    const role = getRole(el);
    const label = getLabel(el);
    const item = { ref, role, label };
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') {
      if (el.type !== 'password') item.value = String(el.value || '').slice(0, 80);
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
    const lines = nodes.map((n) => {
      const val = n.value ? ` value=${JSON.stringify(n.value)}` : '';
      return `${n.ref} [${n.role}] ${n.label}${val}`.trim();
    });
    if (nodesTruncated) {
      lines.push(`[truncated] showing first ${NODE_LIMIT} visible nodes of up to ${candidates.length} candidates; narrow with ref or find`);
    }
    return {
      url: location.href,
      title: document.title,
      tree_text: lines.join('\n'),
      frames,
      ...truncInfo,
    };
  }

  return {
    url: location.href,
    title: document.title,
    tree: nodes,
    frames,
    ...truncInfo,
  };
}

function pageFind(query) {
  if (!window.__tabbeamRefs) window.__tabbeamRefs = new Map();
  if (!window.__tabbeamRefIds) {
    window.__tabbeamRefIds = new WeakMap();
    for (const [id, el] of window.__tabbeamRefs) window.__tabbeamRefIds.set(el, id);
  }
  if (!window.__tabbeamRefSeq) window.__tabbeamRefSeq = 1;
  const q = String(query || '').toLowerCase().trim();
  const matches = [];
  const els = document.querySelectorAll('a,button,input,textarea,select,[role],[contenteditable="true"],h1,h2,h3,p,span,div');
  for (const el of els) {
    const txt = (
      el.innerText ||
      el.getAttribute('aria-label') ||
      el.getAttribute('placeholder') ||
      (el.type === 'password' ? '' : el.value) ||
      ''
    )
      .replace(/\s+/g, ' ')
      .trim();
    if (!txt || !txt.toLowerCase().includes(q)) continue;
    if (el.children.length > 4 && el.tagName === 'DIV') continue;
    let ref = window.__tabbeamRefIds.get(el);
    if (!ref) {
      ref = `@e${window.__tabbeamRefSeq++}`;
      window.__tabbeamRefIds.set(el, ref);
      window.__tabbeamRefs.set(ref, el);
    }
    matches.push({ ref, tag: el.tagName.toLowerCase(), text: txt.slice(0, 120) });
    if (matches.length >= 40) break;
  }
  return { matches, totalMatches: matches.length };
}

function pageRead(maxChars, start, frameSelector) {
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
  const fullText = (doc.body?.innerText || '').replace(/\n{3,}/g, '\n\n').trim();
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

function pageResolveClick(selector) {
  const el = selector.startsWith('@e')
    ? window.__tabbeamRefs?.get(selector)
    : document.querySelector(selector);
  if (!el) return { success: false, error: `Element not found: ${selector}` };
  if (!el.isConnected) return { success: false, error: `Stale ref (element detached from DOM): ${selector}; re-run snapshot` };
  el.scrollIntoView({ block: 'center', inline: 'center' });
  el.click();
  return {
    success: true,
    tag: el.tagName.toLowerCase(),
    text: (el.textContent || (el.type === 'password' ? '' : el.value) || '').replace(/\s+/g, ' ').trim().slice(0, 100),
  };
}

function pageResolveFill(selector, value) {
  const el = selector.startsWith('@e')
    ? window.__tabbeamRefs?.get(selector)
    : document.querySelector(selector);
  if (!el) return { success: false, error: `Element not found: ${selector}` };
  if (!el.isConnected) return { success: false, error: `Stale ref (element detached from DOM): ${selector}; re-run snapshot` };
  el.focus();
  if (el.isContentEditable) {
    el.innerText = value;
    el.dispatchEvent(new InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { success: true, tag: el.tagName.toLowerCase(), mode: 'contenteditable' };
  }
  if (el.tagName === 'SELECT') {
    const options = Array.from(el.options || []);
    const target = String(value);
    let matched = options.find((opt) => opt.value === target);
    if (!matched) {
      const normalized = target.trim().toLowerCase();
      matched = options.find((opt) => String(opt.textContent || opt.label || '').trim().toLowerCase() === normalized);
    }
    if (options.length && !matched) {
      return { success: false, error: `Option not found in <select>: ${target}` };
    }
    const nextValue = matched ? matched.value : target;
    const selectCtor = typeof HTMLSelectElement !== 'undefined' ? HTMLSelectElement : null;
    const selectSetter = selectCtor && el instanceof selectCtor
      ? Object.getOwnPropertyDescriptor(selectCtor.prototype, 'value')?.set
      : null;
    if (selectSetter) selectSetter.call(el, nextValue);
    else el.value = nextValue;
    if (matched) matched.selected = true;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { success: true, tag: 'select', mode: 'select', value: el.value };
  }
  const ctor = el.tagName === 'TEXTAREA'
    ? (typeof HTMLTextAreaElement !== 'undefined' ? HTMLTextAreaElement : null)
    : (typeof HTMLInputElement !== 'undefined' ? HTMLInputElement : null);
  const setter = ctor && el instanceof ctor
    ? Object.getOwnPropertyDescriptor(ctor.prototype, 'value')?.set
    : null;
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return { success: true, tag: el.tagName.toLowerCase(), mode: 'value' };
}

function pageLocateRect(selector) {
  const el = selector.startsWith('@e')
    ? window.__tabbeamRefs?.get(selector)
    : document.querySelector(selector);
  if (!el || !el.isConnected) return { found: false };
  el.scrollIntoView({ block: 'center', inline: 'center' });
  const r = el.getBoundingClientRect();
  return {
    found: true,
    x: r.left + r.width / 2,
    y: r.top + r.height / 2,
    width: r.width,
    height: r.height,
    tag: el.tagName.toLowerCase(),
    text: (el.innerText || (el.type === 'password' ? '' : el.value) || '').trim().slice(0, 80),
  };
}

async function pageWaitCondition(args) {
  const timeout = Math.min(60000, Math.max(500, Number(args.timeout_ms) || 10000));
  const deadline = Date.now() + timeout;
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();

  const check = () => {
    const element = args.selector && document.querySelector(args.selector);
    if (element && (!args.visible || (element.getClientRects().length && getComputedStyle(element).visibility === 'visible'))) {
      return { matched: 'selector' };
    }
    const bodyText = args.text || args.text_gone ? norm(document.body?.innerText || '') : '';
    if (args.text && bodyText.includes(norm(args.text))) return { matched: 'text' };
    if (args.text_gone && !bodyText.includes(norm(args.text_gone))) return { matched: 'text_gone' };
    if (args.frame === 'any') {
      const ifr = Array.from(document.querySelectorAll('iframe')).find((f) => f.contentDocument?.body?.innerText?.trim());
      if (ifr) return { matched: 'frame' };
    }
    return null;
  };

  // Observe selector changes immediately. Poll as well for CSS state changes
  // (e.g. :focus) that do not produce DOM mutations.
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
      const poll = setInterval(inspect, 200);
      const timer = setTimeout(() => finish({ timedOut: true }), timeout);
    });
  }
  while (Date.now() < deadline) {
    const hit = check();
    if (hit) return { timedOut: false, ...hit };
    await new Promise((r) => setTimeout(r, 200));
  }
  return { timedOut: true };
}

function pageScrollMetrics() {
  return new Promise((resolve) => {
    const read = () => {
      const scrollY = Math.round(window.scrollY || document.documentElement.scrollTop || 0);
      const maxScrollY = Math.max(0, Math.round((document.documentElement.scrollHeight || 0) - window.innerHeight));
      const scrollPercent = maxScrollY > 0 ? Number(((scrollY / maxScrollY) * 100).toFixed(2)) : 0;
      resolve({ scrollY, maxScrollY, scrollPercent });
    };
    if (document.hidden) setTimeout(read, 16);
    else requestAnimationFrame(read);
  });
}

function pageScrollToTarget(to) {
  const maxScrollY = Math.max(0, Math.round((document.documentElement.scrollHeight || 0) - window.innerHeight));
  let targetY;
  if (to === 'top') {
    targetY = 0;
  } else if (to === 'bottom') {
    targetY = maxScrollY;
  } else {
    const el = to.startsWith('@e') ? window.__tabbeamRefs?.get(to) : document.querySelector(to);
    if (!el) return { found: false };
    const r = el.getBoundingClientRect();
    targetY = Math.max(0, Math.min(maxScrollY, Math.round(r.top + (window.scrollY || 0) - Math.max(0, (window.innerHeight - r.height) / 2))));
  }
  window.scrollTo({ top: targetY, behavior: 'smooth' });
  return new Promise((resolve) => {
    let lastY = window.scrollY;
    let stableFrames = 0;
    const deadline = performance.now() + 1200;
    const finish = () => {
      const scrollY = Math.round(window.scrollY || document.documentElement.scrollTop || 0);
      const maxY = Math.max(0, Math.round((document.documentElement.scrollHeight || 0) - window.innerHeight));
      const scrollPercent = maxY > 0 ? Number(((scrollY / maxY) * 100).toFixed(2)) : 0;
      resolve({ found: true, scrollY, maxScrollY: maxY, scrollPercent });
    };
    if (document.hidden) {
      setTimeout(finish, 150);
      return;
    }
    const tick = () => {
      const y = window.scrollY;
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
      const timing = eff && typeof eff.getTiming === 'function' ? eff.getTiming() : {};
      const targetEl = eff?.target;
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

// --- Command Handlers ---

async function handleCommand(action, args, sessionName) {
  await sessionsReady;
  const tabId = operationTabId(sessionName, args);
  const sessionTabIds = (action === 'close_session' || action === 'finish_browser_work')
    ? Array.from(sessions.get(sessionName)?.tabs.keys() || [])
    : [];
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
      return await executeCommand(action, args, sessionName);
    } finally {
      await endBusyTab(tabId);
      if (sessionActions.has(action)) await saveSessions();
    }
  };
  if (sessionTabIds.length) return withTabQueues(sessionTabIds, run);
  return tabId !== null && tabQueuedActions.has(action) ? withTabQueue(tabId, run) : run();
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
        const waiter = waitForTabComplete(args.tabId, 15000, { expectNavigation: true, prevUrl: existing.url || '', targetUrl: url });
        waiter.catch(() => {});
        const update = { url };
        if (args.background === false) update.active = true;
        tab = await chrome.tabs.update(args.tabId, update);
        tab = await waiter;
      } else if (!openNew && Number.isInteger(st.currentTabId)) {
        const existing = await ensureTabExists(st.currentTabId);
        const waiter = waitForTabComplete(st.currentTabId, 15000, { expectNavigation: true, prevUrl: existing.url || '', targetUrl: url });
        waiter.catch(() => {});
        const update = { url };
        if (args.background === false) update.active = true;
        tab = await chrome.tabs.update(st.currentTabId, update);
        tab = await waiter;
      } else {
        const active = args.background === false;
        tab = await chrome.tabs.create({ url, active });
        st.tabs.set(tab.id, { borrowed: false, mark: null, workId: st.workId });
        await saveSessions();
        tab = await waitForTabComplete(tab.id, 15000, { targetUrl: url });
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
      return { success: true, url: tab.url || url, tabId: tab.id, workId: st.workId };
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
      const all = await chrome.tabs.query({});
      return {
        success: true,
        tabs: all.map((t) => ({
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
      await chrome.tabs.remove(tabId);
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
          await chrome.tabs.remove(tid);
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
      await ensureTabExists(tabId);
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
      const ariaMode = args.format === 'aria';
      const snap = await runInPage(tabId, pageSnapshot, [args.ref || null, ariaMode], 'ISOLATED');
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
      return snap;
    }

    case 'find': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      return await runInPage(tabId, pageFind, [args.query || ''], 'ISOLATED');
    }

    case 'read_page': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      return await runInPage(tabId, pageRead, [args.max_chars || 20000, args.start || 0, args.frame || null], 'ISOLATED');
    }

    case 'wait': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      const waitRes = await runInPage(tabId, pageWaitCondition, [args], 'ISOLATED');
      if (args.snapshot) {
        try {
          waitRes.observation = await runInPage(tabId, pageSnapshot, [null, false], 'ISOLATED');
        } catch (err) {
          waitRes.page_snapshot_error = err?.message || String(err);
        }
      }
      return waitRes;
    }

    case 'click': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      const res = await runInPage(tabId, pageResolveClick, [args.selector], 'ISOLATED');
      if (!res?.success) throw new Error(res?.error || 'Click failed');
      if (!args.wait_for) return res;
      // The click has happened. Observation errors must not invite a second click.
      try {
        const wait = await runInPage(tabId, pageWaitCondition, [{
          selector: args.wait_for, timeout_ms: args.timeout_ms, visible: true,
        }], 'ISOLATED');
        if (wait.timedOut) return { ...res, wait };
        const observation = await runInPage(tabId, pageSnapshot, [null, false, args.wait_for], 'ISOLATED');
        return { ...res, wait, observation };
      } catch (error) {
        return { ...res, observation_error: error.message };
      }
    }

    case 'fill': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      const res = await runInPage(tabId, pageResolveFill, [args.selector, String(args.value ?? '')], 'ISOLATED');
      if (!res?.success) throw new Error(res?.error || 'Fill failed');
      return res;
    }

    case 'evaluate': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      const res = await runInPage(tabId, pageEval, [args.code], 'MAIN');
      if (res?.cspBlocked) {
        // Strict page CSP / Trusted Types forbids string eval. Fall back to the debugger
        // (V8 inspector is not subject to page CSP) and detach right away if we attached it.
        const wasAttached = attachedDebuggers.has(tabId);
        try {
          const code = String(args.code);
          let out = await cdpSend(tabId, 'Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true, userGesture: true });
          if (out?.exceptionDetails?.exception?.className === 'SyntaxError') {
            out = await cdpSend(tabId, 'Runtime.evaluate', { expression: `(function(){ ${code}\n})()`, awaitPromise: true, returnByValue: true, userGesture: true });
          }
          if (out?.exceptionDetails) {
            throw new Error(out.exceptionDetails.exception?.description || out.exceptionDetails.text || 'Evaluate failed');
          }
          const value = out?.result?.value;
          return { type: typeof value, value, via: 'cdp' };
        } finally {
          if (!wasAttached && !networkCaptures.get(tabId)?.active) await detachDebugger(tabId);
        }
      }
      if (!res?.ok) throw new Error(res?.error || 'Evaluate failed');
      return { type: typeof res.value, value: res.value };
    }

    case 'hover': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      if (!args.selector) throw new Error('Specify selector for hover');
      const rect = await runInPage(tabId, pageLocateRect, [args.selector], 'ISOLATED');
      if (!rect?.found) throw new Error(`Element not found: ${args.selector}`);
      await cdpSend(tabId, 'Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: rect.x,
        y: rect.y,
      });
      return { success: true, selector: args.selector, x: rect.x, y: rect.y };
    }

    case 'scroll': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      if (args.to !== undefined && args.to !== null && String(args.to).trim() !== '') {
        const to = String(args.to).trim();
        const res = await runInPage(tabId, pageScrollToTarget, [to], 'ISOLATED');
        if (!res?.found) throw new Error(`Element not found: ${to}`);
        return {
          success: true,
          scrollY: res.scrollY,
          maxScrollY: res.maxScrollY,
          scrollPercent: res.scrollPercent,
        };
      }
      const rawDelta = args.delta_y !== undefined && args.delta_y !== null ? Number(args.delta_y) : 400;
      const deltaY = Number.isFinite(rawDelta) ? rawDelta : 400;
      const steps = Math.min(100, Math.max(1, Math.round(Number(args.steps) || 1)));
      const rawInterval = args.interval_ms !== undefined && args.interval_ms !== null ? Number(args.interval_ms) : 35;
      const intervalMs = Math.min(200, Math.max(0, Number.isFinite(rawInterval) ? rawInterval : 35));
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
      const metrics = await runInPage(tabId, pageScrollMetrics, [], 'ISOLATED');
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
        const result = await runInPage(tabId, motionProbeResult, [id, 'done'], 'ISOLATED');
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
      const rect = await runInPage(tabId, pageLocateRect, [args.selector], 'ISOLATED');
      if (!rect?.found) throw new Error(`Element not found: ${args.selector}`);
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
    }

    case 'send_keys': {
      const tabId = getTargetTabId(sessionName, args);
      await ensureTabExists(tabId);
      if (args.focus_emulation) {
        await cdpSend(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true });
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
    }

    case 'screenshot': {
      const tabId = getTargetTabId(sessionName, args);
      const tab = await ensureTabExists(tabId);
      const format = args.format === 'jpeg' ? 'jpeg' : 'png';
      const quality = format === 'jpeg' ? Math.min(100, Math.max(1, Number(args.quality) || 80)) : undefined;
      const fullPage = args.full_page === true;

      // Use debugger for element-scoped, full-page, or background capture; fast captureVisibleTab if active & viewport
      if (args.selector) {
        const rect = await runInPage(tabId, pageLocateRect, [args.selector], 'ISOLATED');
        if (!rect?.found) throw new Error(`Element not found: ${args.selector}`);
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
      let node;
      try {
        const tagged = await runInPage(
          tabId,
          (sel, token) => {
            const el = sel.startsWith('@e') ? window.__tabbeamRefs?.get(sel) : document.querySelector(sel);
            if (!el) return false;
            el.setAttribute('data-tabbeam-upload-target', token);
            return true;
          },
          [args.selector, marker],
          'ISOLATED',
        );
        if (!tagged) throw new Error(`Upload input not found: ${args.selector}`);
        const doc = await cdpSend(tabId, 'DOM.getDocument', { depth: 1 });
        node = await cdpSend(tabId, 'DOM.querySelector', {
          nodeId: doc.root.nodeId,
          selector: markerSelector,
        });
        if (!node?.nodeId) throw new Error('Could not resolve upload input nodeId');
        await cdpSend(tabId, 'DOM.setFileInputFiles', { nodeId: node.nodeId, files });
      } finally {
        await runInPage(
          tabId,
          (token) => document.querySelector(`[data-tabbeam-upload-target="${token}"]`)?.removeAttribute('data-tabbeam-upload-target'),
          [marker],
          'ISOLATED',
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
  executeCommand,
  sessions,
  snapshotCursors,
  networkCaptures,
  attachedDebuggers,
  statusUrlFor,
  probeDaemon,
  pageSnapshot,
  pageResolveFill,
  resolveKeySpec,
};
