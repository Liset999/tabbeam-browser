import { redactBody, redactHeaders, redactUrl } from './redaction.js';

const DEFAULT_WS_URL = 'ws://127.0.0.1:10088/ws';
const EXT_VERSION = chrome.runtime.getManifest().version;
let paired = false;
let pairingRequired = false;
let refreshLocalToken = false;

let ws = null;
let reconnectTimer = null;
let heartbeatTimer = null;
let reconnectDelayMs = 1000;

// Session state: sessionName -> { currentTabId, tabs: Map<tabId, { borrowed, groupId, mark, workId }>, groupId, workId }
const sessions = new Map();
const attachedDebuggers = new Set();
const networkCaptures = new Map(); // tabId -> { active, requests: Map<reqId, obj>, order: [] }
const snapshotCursors = new Map(); // cursorId -> { url, title, text, createdAt }
const busyTabs = new Map(); // tabId -> nested operation depth

const BUSY_FAVICON = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#2563eb"/><path d="M8 5l4 19 5-6 6 7 3-3-6-7 8-1L8 5z" fill="white" stroke="white" stroke-linejoin="round"/></svg>',
);

const sessionActions = new Set(['navigate', 'attach_tab', 'find_tab', 'mark_tab',
  'close_tab', 'close_session', 'finish_browser_work', 'list_tabs']);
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

async function ensureTabExists(tabId) {
  try {
    return await chrome.tabs.get(tabId);
  } catch {
    throw new Error(`Tab ${tabId} no longer exists.`);
  }
}

function waitForTabComplete(tabId, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(updated);
      chrome.tabs.onRemoved.removeListener(removed);
    };
    const updated = (id, change, tab) => {
      if (id === tabId && change.status === 'complete') {
        cleanup();
        resolve(tab);
      }
    };
    const removed = (id) => {
      if (id === tabId) {
        cleanup();
        reject(new Error('Tab closed during navigation.'));
      }
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve(chrome.tabs.get(tabId));
    }, timeoutMs);
    chrome.tabs.onUpdated.addListener(updated);
    chrome.tabs.onRemoved.addListener(removed);
    chrome.tabs.get(tabId).then(tab => updated(tab.id, tab, tab), error => {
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
    if (String(err?.message || '').includes('Another debugger is already attached')) {
      attachedDebuggers.add(tabId);
      return;
    }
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
  for (const st of sessions.values()) {
    if (st.tabs.delete(tabId)) changed = true;
    if (st.currentTabId === tabId) {
      changed = true;
      st.currentTabId = null;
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
  const depth = busyTabs.get(tabId) || 0;
  busyTabs.set(tabId, depth + 1);
  if (depth === 0) {
    try { await runInPage(tabId, setBusyFavicon, [BUSY_FAVICON], 'MAIN'); } catch {}
  }
}

async function endBusyTab(tabId) {
  if (!Number.isInteger(tabId)) return;
  const depth = busyTabs.get(tabId) || 0;
  if (depth <= 1) {
    busyTabs.delete(tabId);
    try { await runInPage(tabId, clearBusyFavicon, [], 'MAIN'); } catch {}
  } else {
    busyTabs.set(tabId, depth - 1);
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
  if (!window.__tabbeamRefIds) {
    window.__tabbeamRefIds = new WeakMap();
    for (const [id, el] of window.__tabbeamRefs) window.__tabbeamRefIds.set(el, id);
  }
  if (!window.__tabbeamRefSeq) window.__tabbeamRefSeq = 1;

  const isVisible = (el) => {
    if (!el || el.nodeType !== 1) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0 || el.tagName === 'BODY';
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
    const txt = (el.innerText || (el.type === 'password' ? '' : el.value) || '').replace(/\s+/g, ' ').trim();
    return txt.slice(0, 120);
  };

  const root = scopeSelector ? document.querySelector(scopeSelector) : targetRef && window.__tabbeamRefs.get(targetRef) ? window.__tabbeamRefs.get(targetRef) : document.body;
  if (!root) return { url: location.href, title: document.title, tree: [], frames: [] };

  const interactiveSelector =
    'a[href],button,input,textarea,select,[role="button"],[role="link"],[role="textbox"],[role="menuitem"],[role="option"],[role="tab"],[contenteditable="true"],h1,h2,h3';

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
    if (nodes.length >= 400) break;
  }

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
    return {
      url: location.href,
      title: document.title,
      tree_text: lines.join('\n'),
      frames,
    };
  }

  return {
    url: location.href,
    title: document.title,
    tree: nodes,
    frames,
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
  el.scrollIntoView({ block: 'center', inline: 'center' });
  el.click();
  return {
    success: true,
    tag: el.tagName.toLowerCase(),
    text: (el.innerText || (el.type === 'password' ? '' : el.value) || '').trim().slice(0, 100),
  };
}

function pageResolveFill(selector, value) {
  const el = selector.startsWith('@e')
    ? window.__tabbeamRefs?.get(selector)
    : document.querySelector(selector);
  if (!el) return { success: false, error: `Element not found: ${selector}` };
  el.focus();
  if (el.isContentEditable) {
    el.innerText = value;
    el.dispatchEvent(new InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { success: true, tag: el.tagName.toLowerCase(), mode: 'contenteditable' };
  }
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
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
  if (!el) return { found: false };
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

// Runs in the isolated world. Start the clock on the actual trusted click,
// so preparing the debugger and capturing the baseline do not skew the curve.
function armMotionProbe(id, triggerSelector, targetSelector, duration, settle, actionType = 'click', includeSubtree = true) {
  const resolve = selector => {
    if (!selector) return null;
    return selector.startsWith('@e')
      ? window.__tabbeamRefs?.get(selector) : document.querySelector(selector);
  };
  const trigger = triggerSelector ? resolve(triggerSelector) : null;
  if (actionType !== 'scroll' && !trigger) throw new Error('Trigger not found');
  resolve(targetSelector); // Check selector syntax before acting.
  if (window.__tabbeamMotion) throw new Error('Another motion test is running on this page');
  if (document.hidden) throw new Error('Motion test needs a visible tab for animation frames');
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
  function captureAnimations() {
    const root = resolve(targetSelector);
    if (!root?.isConnected) return;
    let list = [];
    try {
      list = typeof root.getAnimations === 'function'
        ? root.getAnimations({ subtree: Boolean(includeSubtree) })
        : [];
    } catch {}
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
        keyframes,
      });
    }
  }

  function summarizeCurve(rows) {
    const valid = rows.filter(r => r[1] !== null);
    if (valid.length < 2) return null;
    const first = valid[0];
    const last = valid[valid.length - 1];
    const dx = Number((last[1] - first[1]).toFixed(2));
    const dy = Number((last[2] - first[2]).toFixed(2));
    const dw = Number((last[3] - first[3]).toFixed(2));
    const dh = Number((last[4] - first[4]).toFixed(2));
    const dOpacity = Number((last[5] - first[5]).toFixed(4));
    const xs = valid.map(r => r[1]);
    const ys = valid.map(r => r[2]);
    const xOvershoot = Math.max(...xs) > Math.max(first[1], last[1]) + 0.5 || Math.min(...xs) < Math.min(first[1], last[1]) - 0.5;
    const yOvershoot = Math.max(...ys) > Math.max(first[2], last[2]) + 0.5 || Math.min(...ys) < Math.min(first[2], last[2]) - 0.5;
    return { dx, dy, dw, dh, dOpacity, overshoot: xOvershoot || yOvershoot };
  }

  let notifyStart, notifyDone, timer, frame, startedAt, previous, lastFrame;
  let seenTarget = false;
  let started = false, lastChange = null, longest = 0, hidden = false;
  const curve = [];
  const probe = {
    id,
    startNow() {
      if (startedAt === undefined) beginSampling();
    },
    dispatched() {
      if (startedAt === undefined) {
        if (actionType === 'click') finish();
        else beginSampling();
      }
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
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('pointermove', onHover, true);
    window.removeEventListener('scroll', onScroll, true);
    clearTimeout(timer);
    timer = setTimeout(cleanup, 60000);
    cancelAnimationFrame(frame);
    captureAnimations();
    const sampled = curve.length >= 3;
    const el = resolve(targetSelector);
    const active = el?.getAnimations?.({ subtree: Boolean(includeSubtree) }).some(a => a.playState === 'running' || a.pending);
    const settled = started && lastFrame - lastChange >= settle && !active;
    const status = startedAt === undefined ? 'trigger_not_observed' :
      hidden || !sampled ? 'insufficient_frames' : !seenTarget ? 'target_not_observed' :
      !started ? 'no_change' :
      settled ? 'settled' : 'still_changing_or_unsettled';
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
    notifyStart(false);
    notifyDone({
      status,
      action: actionType,
      trigger_observed: startedAt !== undefined,
      started,
      settled: status === 'settled',
      frame_count: Math.max(0, curve.length - 1),
      active_duration_ms: lastChange !== null ? Number(lastChange.toFixed(1)) : 0,
      longest_frame_gap_ms: curve.length > 2 ? Number(longest.toFixed(2)) : null,
      summary: summarizeCurve(curve),
      css_transition: cssTransition,
      animations: Array.from(seenAnimations.values()),
      columns: ['ms', 'x', 'y', 'width', 'height', 'opacity', 'transform', 'visibility', 'display'],
      curve,
    });
  }
  function sample() {
    const t = Number((performance.now() - startedAt).toFixed(2));
    const values = measure();
    captureAnimations();
    if (values) seenTarget = true;
    if (lastFrame !== undefined) longest = Math.max(longest, t - lastFrame);
    const serialized = JSON.stringify(values);
    if (serialized !== previous) {
      previous = serialized;
      lastChange = t;
      started = true;
      notifyStart(true);
    }
    curve.push([t, ...(values || Array(8).fill(null))]);
    lastFrame = t;
    frame = requestAnimationFrame(sample);
  }
  function beginSampling() {
    startedAt = performance.now();
    const baseline = measure();
    seenTarget = Boolean(baseline);
    previous = JSON.stringify(baseline);
    curve.push([0, ...(baseline || Array(8).fill(null))]);
    captureAnimations();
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
  if (actionType === 'click') window.addEventListener('click', onClick, true);
  else if (actionType === 'hover') window.addEventListener('pointermove', onHover, true);
  else if (actionType === 'scroll') window.addEventListener('scroll', onScroll, true);
  document.addEventListener('visibilitychange', visibility);
  timer = setTimeout(cleanup, 60000);
}

function motionProbeResult(id, field) {
  if (window.__tabbeamMotion?.id !== id) throw new Error('Motion probe lost its document');
  if (field === 'dispatch_complete') return window.__tabbeamMotion.dispatched();
  if (field === 'start_now') return window.__tabbeamMotion.startNow();
  if (field === 'cancel') return window.__tabbeamMotion.cancel();
  return window.__tabbeamMotion[field];
}

function pageEval(codeStr) {
  try {
    const fn = new Function(`return (${codeStr})`);
    const val = fn();
    if (val && typeof val.then === 'function') {
      return val.then(
        (resolved) => ({ ok: true, value: resolved }),
        (err) => ({ ok: false, error: err?.message || String(err) }),
      );
    }
    return { ok: true, value: val };
  } catch (err) {
    // Fallback for multi-statement scripts without expression wrapper
    try {
      const fn2 = new Function(codeStr);
      const val2 = fn2();
      if (val2 && typeof val2.then === 'function') {
        return val2.then(
          (resolved) => ({ ok: true, value: resolved }),
          (err2) => ({ ok: false, error: err2?.message || String(err2) }),
        );
      }
      return { ok: true, value: val2 };
    } catch (err2) {
      return { ok: false, error: err2?.message || String(err2) };
    }
  }
}

// --- Command Handlers ---

async function handleCommand(action, args, sessionName) {
  await sessionsReady;
  const tabId = operationTabId(sessionName, args);
  await beginBusyTab(tabId);
  try {
    return await executeCommand(action, args, sessionName);
  } finally {
    await endBusyTab(tabId);
    if (sessionActions.has(action)) await saveSessions();
  }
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
        await ensureTabExists(args.tabId);
        tab = await chrome.tabs.update(args.tabId, { url });
        tab = await waitForTabComplete(tab.id);
      } else if (!openNew && Number.isInteger(st.currentTabId)) {
        await ensureTabExists(st.currentTabId);
        tab = await chrome.tabs.update(st.currentTabId, { url });
        tab = await waitForTabComplete(tab.id);
      } else {
        const active = args.background === false;
        tab = await chrome.tabs.create({ url, active });
        st.tabs.set(tab.id, { borrowed: false, mark: null, workId: st.workId });
        await saveSessions();
        tab = await waitForTabComplete(tab.id);
        // Only create Chrome tab group if explicitly requested
        if (args.group_title) {
          try {
            const opts = st.groupId ? { groupId: st.groupId, tabIds: [tab.id] } : { tabIds: [tab.id] };
            const gid = await chrome.tabs.group(opts);
            st.groupId = gid;
            await chrome.tabGroups.update(gid, { title: String(args.group_title) });
          } catch {}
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
      st.currentTabId = null;
      st.workId = makeWorkId();
      return {
        success: true,
        closed: closedTabIds.length,
        closedTabIds,
        releasedTabIds,
        handoffTabIds,
        failedTabs,
        remainingTabIds: Array.from(st.tabs.keys()),
      };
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
      if (!res?.ok) throw new Error(res?.error || 'Evaluate failed');
      return { type: typeof res.value, value: res.value };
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
      await runInPage(tabId, armMotionProbe, [id, args.trigger || '', args.target, duration, settle, actionType, includeSubtree], 'ISOLATED');
      let acted = false;
      try {
        await capturePhase('before_action');
        if (actionType === 'click') {
          await executeCommand('mouse_click', { tabId, selector: args.trigger }, sessionName);
        } else if (actionType === 'hover') {
          const rect = await runInPage(tabId, pageLocateRect, [args.trigger], 'ISOLATED');
          if (!rect?.found) throw new Error(`Element not found: ${args.trigger}`);
          await cdpSend(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y });
        } else if (actionType === 'scroll') {
          const deltaY = Number(args.scroll_y) || 400;
          await runInPage(tabId, motionProbeResult, [id, 'start_now'], 'ISOLATED');
          await cdpSend(tabId, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x: 200, y: 200, deltaX: 0, deltaY });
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
      const raw = String(args.keys || '');
      const parts = raw.split('+').map((s) => s.trim()).filter(Boolean);
      const mainKey = parts[parts.length - 1] || raw;
      let modifiers = 0;
      for (const p of parts.slice(0, -1)) {
        const lower = p.toLowerCase();
        if (lower === 'alt' || lower === 'option') modifiers |= 1;
        else if (lower === 'ctrl' || lower === 'control') modifiers |= 2;
        else if (lower === 'meta' || lower === 'cmd' || lower === 'command' || lower === 'mod') modifiers |= 4;
        else if (lower === 'shift') modifiers |= 8;
      }
      const keyMap = {
        Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 },
        Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
        Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
        Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
        ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
        ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
        Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32 },
      };
      const spec = keyMap[mainKey] || {
        key: mainKey,
        code: mainKey.length === 1 ? `Key${mainKey.toUpperCase()}` : mainKey,
        windowsVirtualKeyCode: mainKey.length === 1 ? mainKey.toUpperCase().charCodeAt(0) : 0,
      };
      const repeat = Math.min(20, Math.max(1, Number(args.repeat) || 1));
      for (let i = 0; i < repeat; i++) {
        await cdpSend(tabId, 'Input.dispatchKeyEvent', {
          type: 'keyDown',
          modifiers,
          ...spec,
        });
        await cdpSend(tabId, 'Input.dispatchKeyEvent', {
          type: 'keyUp',
          modifiers,
          ...spec,
        });
      }
      return { success: true, dispatched: raw, repeat, os: 'mac' };
    }

    case 'screenshot': {
      const tabId = getTargetTabId(sessionName, args);
      const tab = await ensureTabExists(tabId);
      const format = args.format === 'jpeg' ? 'jpeg' : 'png';
      const quality = format === 'jpeg' ? Math.min(100, Math.max(1, Number(args.quality) || 80)) : undefined;

      // Use debugger for element-scoped or background capture; fast captureVisibleTab if active & full viewport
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

      if (tab.active && !attachedDebuggers.has(tabId)) {
        const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
          format,
          ...(quality ? { quality } : {}),
        });
        const base64 = dataUrl.split(',')[1] || '';
        return { base64, format, pageTitle: tab.title || 'screenshot' };
      }

      const res = await cdpSend(tabId, 'Page.captureScreenshot', {
        format,
        ...(quality ? { quality } : {}),
      });
      return { base64: res.data, format, pageTitle: tab.title || 'screenshot' };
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
      // Tag element via temporary data attribute so DOM.querySelector locates it reliably even for @e refs
      const tagged = await runInPage(
        tabId,
        (sel) => {
          const el = sel.startsWith('@e') ? window.__tabbeamRefs?.get(sel) : document.querySelector(sel);
          if (!el) return false;
          el.setAttribute('data-tabbeam-upload-target', '1');
          return true;
        },
        [args.selector],
        'ISOLATED',
      );
      if (!tagged) throw new Error(`Upload input not found: ${args.selector}`);
      const doc = await cdpSend(tabId, 'DOM.getDocument', { depth: 1 });
      const node = await cdpSend(tabId, 'DOM.querySelector', {
        nodeId: doc.root.nodeId,
        selector: '[data-tabbeam-upload-target="1"]',
      });
      await runInPage(
        tabId,
        () => document.querySelector('[data-tabbeam-upload-target="1"]')?.removeAttribute('data-tabbeam-upload-target'),
        [],
        'ISOLATED',
      );
      if (!node?.nodeId) throw new Error('Could not resolve upload input nodeId');
      await cdpSend(tabId, 'DOM.setFileInputFiles', { nodeId: node.nodeId, files });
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
    if (typeof data?.token === 'string' && /^[a-f0-9]{64}$/.test(data.token)) {
      await chrome.storage.local.set({ pairingToken: data.token });
      return data.token;
    }
  } catch {
    // No local pairing file bundled; fall back to stored/manual pairing.
  }
  return null;
}

async function resolvePairingToken({ forceReload = false } = {}) {
  if (!forceReload) {
    const { pairingToken } = await chrome.storage.local.get('pairingToken');
    if (typeof pairingToken === 'string' && /^[a-f0-9]{64}$/.test(pairingToken)) {
      return pairingToken;
    }
  }
  const localToken = await fetchTokenFromLocalFile();
  if (localToken) return localToken;
  const { pairingToken } = await chrome.storage.local.get('pairingToken');
  return typeof pairingToken === 'string' ? pairingToken : '';
}

function connect() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  try {
    ws = new WebSocket(DEFAULT_WS_URL);
  } catch {
    scheduleReconnect();
    return;
  }

  const socket = ws;
  socket.addEventListener('open', async () => {
    if (ws !== socket) return;
    paired = false;
    try {
      const shouldReload = refreshLocalToken;
      refreshLocalToken = false;
      const pairingToken = await resolvePairingToken({ forceReload: shouldReload });
      if (ws !== socket || socket.readyState !== WebSocket.OPEN) return;
      socket.send(
        JSON.stringify({
          type: 'hello', token: pairingToken,
          version: EXT_VERSION,
          profileHint: 'designated-profile',
        }),
      );
    } catch {}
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
      wsUrl: DEFAULT_WS_URL,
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
