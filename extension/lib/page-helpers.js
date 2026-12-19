// Normalize before the MCP transport sets its deadline and before tab routing.
// Only command keys are aliases. Page payloads and CDP params stay untouched.
const commandAliases = Object.entries({
  timeoutMs: 'timeout_ms', maxChars: 'max_chars', observeChanges: 'observe_changes',
  settleMs: 'settle_ms', waitUntil: 'wait_until', wakeBackground: 'wake_background',
  new_tab: 'newTab', tab_id: 'tabId',
});
export function normalizeCommandArgs(args = {}) {
  let normalized = args;
  for (const [alias, key] of commandAliases) {
    if (!Object.hasOwn(args, alias)) continue;
    if (normalized === args) normalized = { ...args };
    if (!Object.hasOwn(args, key)) normalized[key] = args[alias];
    delete normalized[alias];
  }
  return normalized;
}

// executeScript serializes each function without its module scope. Keep the
// text locator blocks identical across the independently injected helpers.
export function findDeep(rootNode, sel) {
  const shadowHostTags = new Set([
    'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'BODY', 'DIV', 'FOOTER', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
    'HEADER', 'MAIN', 'NAV', 'P', 'SECTION', 'SPAN',
  ]);
  const getShadowRoot = (el) => {
    if (!el || el.nodeType !== 1) return null;
    const openRoot = el.shadowRoot;
    if (openRoot) return openRoot;
    if (el.namespaceURI === 'http://www.w3.org/2000/svg') return null;
    const tag = el.tagName || '';
    if (!tag.includes('-') && !shadowHostTags.has(tag)) return null;
    try {
      if (typeof chrome !== 'undefined' && chrome.dom && typeof chrome.dom.openOrClosedShadowRoot === 'function') {
        return chrome.dom.openOrClosedShadowRoot(el) || null;
      }
    } catch {}
    return null;
  };
  const findInner = (node, query) => {
    if (!node || !query) return null;
    const refMatch = /^#e(\d+)$/.exec(String(query).trim());
    if (refMatch) {
      const id = `e${refMatch[1]}`;
      const byId = node.getElementById?.(id) || node.querySelector?.(`#${id}`);
      if (byId) return byId;
      const ref = window.__tabbeamRefs?.get(`@${id}`);
      if (ref) return ref;
    }
    if (query.includes('>>>')) {
      const parts = query.split('>>>').map((s) => s.trim()).filter(Boolean);
      let cur = node;
      for (const part of parts) {
        cur = findInner(getShadowRoot(cur) || cur, part);
        if (!cur) return null;
      }
      return cur;
    }
    const trimmed = String(query).trim();
    const hasText = /^(.+?):has-text\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')\s*\)$/i.exec(trimmed);
    if (hasText || trimmed.startsWith('text=')) {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const base = hasText ? hasText[1].trim() : '*';
      const needle = norm(hasText ? (hasText[2] ?? hasText[3]).replace(/\\(["'\\])/g, '$1')
        : trimmed.slice(5).trim().replace(/^(["'])(.*)\1$/, '$2'));
      if (!needle) return null;
      let first = null, best = null, bestLength = Infinity;
      const scopes = [node];
      const rootShadow = getShadowRoot(node);
      if (rootShadow) scopes.push(rootShadow);
      for (const scope of scopes) {
        let candidates;
        try { candidates = scope.querySelectorAll(base); } catch { return null; }
        for (const el of candidates) {
          if (/^(SCRIPT|STYLE|NOSCRIPT|HEAD|HTML|BODY)$/.test(el.tagName) || el.closest?.('[data-tabbeam-ui]')) continue;
          const text = norm(el.innerText || el.textContent);
          if (!text.includes(needle)) continue;
          first ||= el;
          const rect = el.getBoundingClientRect?.();
          const style = (el.ownerDocument?.defaultView || window).getComputedStyle?.(el);
          if (!rect?.width || !rect.height || style?.display === 'none' || style?.visibility === 'hidden' || Number(style?.opacity) === 0) continue;
          if (hasText) return el;
          if (text === needle && el.matches?.('button,a[href],label,summary,textarea,select,[role="button"],[role="link"],[contenteditable]')) return el;
          if (text.length < bestLength || (text.length === bestLength && best?.contains?.(el))) {
            best = el;
            bestLength = text.length;
          }
        }
        for (const el of base === '*' ? candidates : scope.querySelectorAll('*')) {
          const shadow = getShadowRoot(el);
          if (shadow) scopes.push(shadow);
        }
      }
      return best || first;
    }
    const roleMatch = /^(?:role=|loc=role:)([a-z0-9_-]+)(?:\[\s*name\s*(\*?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]]*))\s*\])?$/i.exec(trimmed);
    if (roleMatch) {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const targetRole = roleMatch[1].toLowerCase();
      const nameOp = roleMatch[2] || null;
      const rawName = roleMatch[3] ?? roleMatch[4] ?? roleMatch[5];
      const targetName = rawName !== undefined ? norm(rawName) : null;
      const matchRole = (el) => {
        if (!el || el.nodeType !== 1 || el.closest?.('[data-tabbeam-ui]')) return false;
        const exp = String(el.getAttribute?.('role') || '').trim().toLowerCase().split(/\s+/)[0];
        if (exp) return exp === targetRole;
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
        const size = Number(el.size) > 1;
        const roles = {
          button: tag === 'button' || (tag === 'input' && ['button', 'submit', 'reset', 'image'].includes(type)) || tag === 'summary',
          link: ['a', 'area'].includes(tag) && (el.hasAttribute?.('href') || el.href !== undefined),
          textbox: (tag === 'input' && ['', 'text', 'email', 'search', 'url', 'tel', 'password'].includes(type)) || tag === 'textarea' || el.isContentEditable === true || ['', 'true'].includes(el.getAttribute?.('contenteditable')),
          searchbox: tag === 'input' && type === 'search', combobox: tag === 'select' && !el.multiple && !size,
          listbox: tag === 'select' && (Boolean(el.multiple) || size), checkbox: tag === 'input' && type === 'checkbox',
          radio: tag === 'input' && type === 'radio', option: tag === 'option', heading: /^h[1-6]$/.test(tag),
          spinbutton: tag === 'input' && type === 'number', slider: tag === 'input' && type === 'range', img: tag === 'img',
          listitem: tag === 'li', list: ['ul', 'ol'].includes(tag), table: tag === 'table', row: tag === 'tr',
          cell: tag === 'td', columnheader: tag === 'th', dialog: tag === 'dialog', navigation: tag === 'nav',
          main: tag === 'main', banner: tag === 'header', contentinfo: tag === 'footer',
        };
        return Boolean(roles[targetRole]);
      };
      const accName = (el, scope) => {
        const aria = el.getAttribute?.('aria-label');
        if (aria && norm(aria)) return norm(aria);
        const lby = el.getAttribute?.('aria-labelledby');
        if (lby) {
          const s = (typeof el.getRootNode === 'function' ? el.getRootNode() : null) || scope || document;
          const txt = norm(String(lby).trim().split(/\s+/).map((id) => {
            const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : String(id).replace(/["\\]/g, '\\$&');
            const n = s?.getElementById?.(id) || s?.querySelector?.(`#${esc}`) || document.getElementById?.(id);
            return n ? (n.innerText ?? n.textContent ?? '') : '';
          }).filter(Boolean).join(' '));
          if (txt) return txt;
        }
        if (el.labels?.length) {
          const lbl = norm(Array.from(el.labels).map((l) => l.innerText ?? l.textContent ?? '').join(' '));
          if (lbl) return lbl;
        }
        const wrapLbl = typeof el.closest === 'function' ? el.closest('label') : null;
        if (wrapLbl) {
          const lbl = norm(wrapLbl.innerText ?? wrapLbl.textContent ?? '');
          if (lbl) return lbl;
        }
        if (el.id) {
          const s = (typeof el.getRootNode === 'function' ? el.getRootNode() : null) || scope || document;
          const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(el.id) : String(el.id).replace(/["\\]/g, '\\$&');
          let lblEl = null;
          try { lblEl = s?.querySelector?.(`label[for="${esc}"]`) || document.querySelector?.(`label[for="${esc}"]`); } catch {}
          if (lblEl) {
            const lbl = norm(lblEl.innerText ?? lblEl.textContent ?? '');
            if (lbl) return lbl;
          }
        }
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
        if (tag === 'input' && (type === 'button' || type === 'submit' || type === 'reset')) {
          const v = norm(el.value ?? el.getAttribute?.('value'));
          if (v) return v;
        }
        if ((tag === 'img' || (tag === 'input' && type === 'image')) && el.getAttribute?.('alt')) return norm(el.getAttribute('alt'));
        if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
          const txt = norm(el.innerText ?? el.textContent);
          if (txt) return txt;
        }
        const ph = el.getAttribute?.('placeholder') ?? el.placeholder;
        if (ph && norm(ph)) return norm(ph);
        const title = el.getAttribute?.('title') ?? el.title;
        if (title && norm(title)) return norm(title);
        if (tag === 'input' || tag === 'textarea') {
          const v = norm(el.value ?? el.getAttribute?.('value'));
          if (v) return v;
        }
        return '';
      };
      const matchEl = (el, scope) => {
        if (!matchRole(el)) return false;
        if (targetName === null) return true;
        const n = accName(el, scope);
        return nameOp === '*=' ? n.includes(targetName) : n === targetName;
      };
      const scanScope = (scope, q) => {
        if (scope?.nodeType === 1 && matchEl(scope, scope)) return scope;
        const els = typeof scope?.querySelectorAll === 'function' ? scope.querySelectorAll('*') : [];
        for (let i = 0; i < els.length; i++) {
          if (matchEl(els[i], scope)) return els[i];
          const sr = getShadowRoot(els[i]);
          if (sr) q.push(sr);
        }
        return null;
      };
      const queue = [];
      const rootSr = getShadowRoot(node);
      if (rootSr) queue.push(rootSr);
      const directHit = scanScope(node, queue);
      if (directHit) return directHit;
      for (let i = 0; i < queue.length; i++) {
        const hit = scanScope(queue[i], queue);
        if (hit) return hit;
      }
      return null;
    }
    if (typeof node.querySelector === 'function') {
      try {
        const direct = node.querySelector(query);
        if (direct) return direct;
      } catch {}
    }
    const queue = [];
    const rootSr = getShadowRoot(node);
    if (rootSr) queue.push(rootSr);
    if (typeof node.querySelectorAll === 'function') {
      const all = node.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) {
        const sr = getShadowRoot(all[i]);
        if (sr) queue.push(sr);
      }
    }
    for (let i = 0; i < queue.length; i++) {
      const sr = queue[i];
      try {
        const hit = sr.querySelector(query);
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
  return findInner(rootNode, sel);
}

export const PAGE_HELPERS_VERSION = 2;
export function pageSnapshot(targetRef, ariaMode, scopeSelector, options = {}) {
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

  const shadowHostTags = new Set([
    'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'BODY', 'DIV', 'FOOTER', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
    'HEADER', 'MAIN', 'NAV', 'P', 'SECTION', 'SPAN',
  ]);
  const getShadowRoot = (el) => {
    if (!el || el.nodeType !== 1) return null;
    const openRoot = el.shadowRoot;
    if (openRoot) return openRoot;
    if (el.namespaceURI === 'http://www.w3.org/2000/svg') return null;
    const tag = el.tagName || '';
    if (!tag.includes('-') && !shadowHostTags.has(tag)) return null;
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
    const trimmed = String(sel).trim();
    const roleMatch = /^(?:role=|loc=role:)([a-z0-9_-]+)(?:\[\s*name\s*(\*?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]]*))\s*\])?$/i.exec(trimmed);
    if (roleMatch) {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const targetRole = roleMatch[1].toLowerCase();
      const nameOp = roleMatch[2] || null;
      const rawName = roleMatch[3] ?? roleMatch[4] ?? roleMatch[5];
      const targetName = rawName !== undefined ? norm(rawName) : null;
      const matchRole = (el) => {
        if (!el || el.nodeType !== 1 || el.closest?.('[data-tabbeam-ui]')) return false;
        const exp = String(el.getAttribute?.('role') || '').trim().toLowerCase().split(/\s+/)[0];
        if (exp) return exp === targetRole;
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
        const size = Number(el.size) > 1;
        const roles = {
          button: tag === 'button' || (tag === 'input' && ['button', 'submit', 'reset', 'image'].includes(type)) || tag === 'summary',
          link: ['a', 'area'].includes(tag) && (el.hasAttribute?.('href') || el.href !== undefined),
          textbox: (tag === 'input' && ['', 'text', 'email', 'search', 'url', 'tel', 'password'].includes(type)) || tag === 'textarea' || el.isContentEditable === true || ['', 'true'].includes(el.getAttribute?.('contenteditable')),
          searchbox: tag === 'input' && type === 'search', combobox: tag === 'select' && !el.multiple && !size,
          listbox: tag === 'select' && (Boolean(el.multiple) || size), checkbox: tag === 'input' && type === 'checkbox',
          radio: tag === 'input' && type === 'radio', option: tag === 'option', heading: /^h[1-6]$/.test(tag),
          spinbutton: tag === 'input' && type === 'number', slider: tag === 'input' && type === 'range', img: tag === 'img',
          listitem: tag === 'li', list: ['ul', 'ol'].includes(tag), table: tag === 'table', row: tag === 'tr',
          cell: tag === 'td', columnheader: tag === 'th', dialog: tag === 'dialog', navigation: tag === 'nav',
          main: tag === 'main', banner: tag === 'header', contentinfo: tag === 'footer',
        };
        return Boolean(roles[targetRole]);
      };
      const accName = (el, scope) => {
        const aria = el.getAttribute?.('aria-label');
        if (aria && norm(aria)) return norm(aria);
        const lby = el.getAttribute?.('aria-labelledby');
        if (lby) {
          const s = (typeof el.getRootNode === 'function' ? el.getRootNode() : null) || scope || document;
          const txt = norm(String(lby).trim().split(/\s+/).map((id) => {
            const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : String(id).replace(/["\\]/g, '\\$&');
            const n = s?.getElementById?.(id) || s?.querySelector?.(`#${esc}`) || document.getElementById?.(id);
            return n ? (n.innerText ?? n.textContent ?? '') : '';
          }).filter(Boolean).join(' '));
          if (txt) return txt;
        }
        if (el.labels?.length) {
          const lbl = norm(Array.from(el.labels).map((l) => l.innerText ?? l.textContent ?? '').join(' '));
          if (lbl) return lbl;
        }
        const wrapLbl = typeof el.closest === 'function' ? el.closest('label') : null;
        if (wrapLbl) {
          const lbl = norm(wrapLbl.innerText ?? wrapLbl.textContent ?? '');
          if (lbl) return lbl;
        }
        if (el.id) {
          const s = (typeof el.getRootNode === 'function' ? el.getRootNode() : null) || scope || document;
          const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(el.id) : String(el.id).replace(/["\\]/g, '\\$&');
          let lblEl = null;
          try { lblEl = s?.querySelector?.(`label[for="${esc}"]`) || document.querySelector?.(`label[for="${esc}"]`); } catch {}
          if (lblEl) {
            const lbl = norm(lblEl.innerText ?? lblEl.textContent ?? '');
            if (lbl) return lbl;
          }
        }
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
        if (tag === 'input' && (type === 'button' || type === 'submit' || type === 'reset')) {
          const v = norm(el.value ?? el.getAttribute?.('value'));
          if (v) return v;
        }
        if ((tag === 'img' || (tag === 'input' && type === 'image')) && el.getAttribute?.('alt')) return norm(el.getAttribute('alt'));
        if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
          const txt = norm(el.innerText ?? el.textContent);
          if (txt) return txt;
        }
        const ph = el.getAttribute?.('placeholder') ?? el.placeholder;
        if (ph && norm(ph)) return norm(ph);
        const title = el.getAttribute?.('title') ?? el.title;
        if (title && norm(title)) return norm(title);
        if (tag === 'input' || tag === 'textarea') {
          const v = norm(el.value ?? el.getAttribute?.('value'));
          if (v) return v;
        }
        return '';
      };
      const matchEl = (el, scope) => {
        if (!matchRole(el)) return false;
        if (targetName === null) return true;
        const n = accName(el, scope);
        return nameOp === '*=' ? n.includes(targetName) : n === targetName;
      };
      const scanScope = (scope, q) => {
        if (scope?.nodeType === 1 && matchEl(scope, scope)) return scope;
        const els = typeof scope?.querySelectorAll === 'function' ? scope.querySelectorAll('*') : [];
        for (let i = 0; i < els.length; i++) {
          if (matchEl(els[i], scope)) return els[i];
          const sr = getShadowRoot(els[i]);
          if (sr) q.push(sr);
        }
        return null;
      };
      const queue = [];
      const rootSr = getShadowRoot(rootNode);
      if (rootSr) queue.push(rootSr);
      const directHit = scanScope(rootNode, queue);
      if (directHit) return directHit;
      for (let i = 0; i < queue.length; i++) {
        const hit = scanScope(queue[i], queue);
        if (hit) return hit;
      }
      return null;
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
    const rootsScanned = new Set();
    let hasOverlayRoot = false;
    const scanRoot = (scanRootNode) => {
      if (!scanRootNode || rootsScanned.has(scanRootNode)) return;
      rootsScanned.add(scanRootNode);
      try {
        if (scanRootNode.nodeType === 1 && (scanRootNode.matches?.(overlaySelector) || scanRootNode.closest?.(overlaySelector))) hasOverlayRoot = true;
        if (scanRootNode.host?.closest?.(overlaySelector)) hasOverlayRoot = true;
        if (scanRootNode.querySelector?.(overlaySelector)) hasOverlayRoot = true;
      } catch {}
    };
    if (maxDepth === null && typeof Element !== 'undefined' && startRoot instanceof Element) {
      const roots = [startRoot];
      const visitedRoots = new Set();
      const rootCandidates = new Map();
      for (let rootIndex = 0; rootIndex < roots.length; rootIndex++) {
        const scanRootNode = roots[rootIndex];
        if (!scanRootNode || visitedRoots.has(scanRootNode)) continue;
        visitedRoots.add(scanRootNode);
        scanRoot(scanRootNode);
        const candidates = new Set();
        if (scopeSelector && scanRootNode === startRoot && scanRootNode.nodeType === 1 && scanRootNode.matches?.(sel)) candidates.add(scanRootNode);
        if (typeof scanRootNode.querySelectorAll !== 'function') {
          rootCandidates.set(scanRootNode, candidates);
          continue;
        }
        for (const element of scanRootNode.querySelectorAll(sel)) candidates.add(element);
        rootCandidates.set(scanRootNode, candidates);
        const descendants = scanRootNode.querySelectorAll('*');
        for (let i = 0; i < descendants.length; i++) {
          const shadowRoot = getShadowRoot(descendants[i]);
          if (shadowRoot) roots.push(shadowRoot);
        }
      }
      const out = [];
      const walkNative = (node, candidates) => {
        if (!node) return;
        if (node.nodeType === 1) {
          if (candidates?.has(node)) out.push(node);
          const shadowRoot = getShadowRoot(node);
          if (shadowRoot) walkNative(shadowRoot, rootCandidates.get(shadowRoot));
        }
        const children = node.children;
        if (children) for (let i = 0; i < children.length; i++) walkNative(children[i], candidates);
      };
      walkNative(startRoot, rootCandidates.get(startRoot));
      out.hasOverlayRoot = hasOverlayRoot;
      return out;
    }
    if (maxDepth === null) {
      let hasShadow = Boolean(getShadowRoot(startRoot));
      const descendants = typeof startRoot?.querySelectorAll === 'function' ? startRoot.querySelectorAll('*') : [];
      for (let i = 0; !hasShadow && i < descendants.length; i++) hasShadow = Boolean(getShadowRoot(descendants[i]));
      if (!hasShadow && typeof startRoot?.querySelectorAll === 'function') {
        scanRoot(startRoot);
        const direct = startRoot.querySelectorAll(sel);
        const out = scopeSelector && startRoot.matches?.(sel) ? [startRoot, ...direct] : direct;
        out.hasOverlayRoot = hasOverlayRoot;
        return out;
      }
    }
    scanRoot(startRoot);
    const out = [];
    const walk = (node, depth) => {
      if (!node) return;
      if (maxDepth !== null && depth > maxDepth) return;
      if (node.nodeType === 1) {
        if (node.matches?.(sel)) out.push(node);
        const sr = getShadowRoot(node);
        if (sr) { scanRoot(sr); walk(sr, depth + 1); }
      }
      const kids = node.children;
      if (kids) {
        for (let i = 0; i < kids.length; i++) walk(kids[i], depth + 1);
      }
    };
    walk(startRoot, 0);
    out.hasOverlayRoot = hasOverlayRoot;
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

  const requestedNodeLimit = Number(options?.max_nodes ?? options?.maxNodes);
  const NODE_LIMIT = Number.isInteger(requestedNodeLimit) && requestedNodeLimit > 0
    ? Math.min(requestedNodeLimit, 400)
    : 400;
  let nodesTruncated = false;
  const nodes = [];
  const seen = new Set();
  const overlaySelector = 'dialog[open],[role="dialog"],[aria-modal="true"],[role="alertdialog"],[role="listbox"],[role="menu"]';
  const overlayVisibility = new Map();
  const inOverlay = (el) => {
    for (let node = el; node; node = node.getRootNode?.().host) {
      const overlay = node.closest?.(overlaySelector);
      if (!overlay) continue;
      if (!overlayVisibility.has(overlay)) {
        overlayVisibility.set(overlay, !overlay.closest('[hidden],[aria-hidden="true"]') && isVisible(overlay));
      }
      return overlayVisibility.get(overlay);
    }
    return false;
  };
  const inView = (el) => {
    if (!isVisible(el)) return false;
    if (viewportOnly && typeof el.getBoundingClientRect === 'function') {
      const r = el.getBoundingClientRect();
      const vw = window.innerWidth || document.documentElement?.clientWidth || 1280;
      const vh = window.innerHeight || document.documentElement?.clientHeight || 800;
      if (r.bottom < 0 || r.right < 0 || r.top > vh || r.left > vw) return false;
    }
    return true;
  };
  const priority = [];
  const background = [];
  const canvases = [];
  const matches = collectMatching(root, `${interactiveSelector},canvas`);
  for (const el of matches) {
    if (el.tagName === 'CANVAS') {
      canvases.push(el);
      if (!el.matches?.(interactiveSelector)) continue;
    }
    if (matches.hasOverlayRoot && inOverlay(el) && !el.matches?.('h1,h2,h3,[role="listbox"]')) priority.push(el);
    else background.push(el);
  }
  const candidates = priority.concat(background);
  let interactiveCount = 0;
  for (const el of candidates) {
    if (seen.has(el) || !inView(el)) continue;
    seen.add(el);
    const label = getLabel(el);
    if (interactiveOnly && !label && el.tagName !== 'INPUT' && el.tagName !== 'SELECT' && el.tagName !== 'TEXTAREA' && !el.isContentEditable) {
      continue;
    }
    if (nodes.length >= NODE_LIMIT) { nodesTruncated = true; break; }
    const ref = getRef(el);
    const role = getRole(el);
    if (!role.startsWith('heading:')) interactiveCount++;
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
  }
  // candidates_total counts matching elements before the visibility filter, so it is an upper bound.
  const truncInfo = nodesTruncated
    ? { nodes_truncated: true, node_limit: NODE_LIMIT, candidates_total: candidates.length }
    : {};
  const hiddenRoot = [document.documentElement, document.body].some((el) =>
    Boolean(el?.hidden || el?.getAttribute?.('aria-hidden') === 'true'));
  const candidatesTotal = candidates.length || (hiddenRoot ? 1 : 0);
  const hiddenTabEmpty = document.visibilityState === 'hidden' && nodes.length === 0 && candidatesTotal > 0;
  const hiddenTabInfo = hiddenTabEmpty ? { visibility_state: 'hidden', hidden_tab_empty: true } : {};

  let largest = null;
  let count = 0;
  if (interactiveCount <= 2) {
    for (const canvas of canvases) {
      if (!inView(canvas)) continue;
      const { width, height } = canvas.getBoundingClientRect?.() ?? canvas;
      if (!(width >= 100 && height >= 100)) continue;
      count++;
      if (!largest || width * height > largest.width * largest.height) largest = { width, height };
    }
  }
  const canvasInfo = largest ? { canvas_detected: { count, largest } } : {};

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
    if (largest) lines.push(`[canvas_detected: ${largest.width}x${largest.height} — use screenshot or coordinate click]`);
    if (hiddenTabEmpty) {
      lines.push(`[hidden_tab_empty: document.visibilityState=hidden; candidates_total=${candidatesTotal} are not rendered while backgrounded — activate/focus tab to trigger render]`);
    }
    return {
      url: location.href,
      title: document.title,
      tree_text: lines.join('\n'),
      frames,
      candidates_total: candidatesTotal,
      ...truncInfo,
      ...canvasInfo,
      ...hiddenTabInfo,
    };
  }

  return {
    url: location.href,
    title: document.title,
    tree: nodes,
    frames,
    candidates_total: candidatesTotal,
    ...truncInfo,
    ...canvasInfo,
    ...hiddenTabInfo,
  };
}

export function pageFind(query, maxResults = 40) {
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


export function pageRead(maxChars, start, frameSelector, mode = 'text') {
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
    const media = [];
    for (const el of doc.querySelectorAll('video,audio')) {
      if (!notUi(el)) continue;
      media.push({
        tag: el.tagName.toLowerCase(), readyState: el.readyState, paused: el.paused,
        currentTime: el.currentTime, duration: Number.isFinite(el.duration) ? el.duration : null,
      });
      if (media.length === 5) break;
    }
    return {
      url: location.href,
      title: document.title,
      mode: 'structured',
      headings,
      forms,
      tables,
      lists,
      links,
      ...(media.length ? { media } : {}),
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


// The service worker owns the settle timer: background page timers can be throttled.
export function pageObserveChanges(id, phase) {
  const active = window.__tabbeamObservers ??= new Map();
  if (phase !== 'start') return active.get(id)?.(phase) ?? null;
  if (typeof MutationObserver !== 'function') return null;
  const selector = [
    '[role="menu"]', '[role="menuitemcheckbox"]', '[role="menuitemradio"]',
    '[role="dialog"]', '[role="listbox"]', '[role="option"]', '[role="button"]', '[role="textbox"]',
    '[role="menuitem"]', '[role="tab"]', '[role="checkbox"]', '[role="radio"]', '[role="switch"]',
    'button', 'summary', 'a[href]', 'input', 'select', 'textarea', '[tabindex]', '[contenteditable="true"]',
  ].join(',');
  const visible = (el) => {
    if (!el.isConnected || !el.getClientRects().length ||
        el.closest('[hidden],[aria-hidden="true"],[data-tabbeam-ui]')) return false;
    if (el.checkVisibility) return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    for (let node = el; node; node = node.parentElement) {
      const style = window.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    }
    return true;
  };
  const existing = new WeakSet();
  for (const el of document.querySelectorAll(selector)) {
    if (visible(el)) existing.add(el);
  }
  const roots = new Set();
  let lastMutation = 0;
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes') roots.add(record.target);
      else for (const node of record.addedNodes) if (node.nodeType === 1) roots.add(node);
    }
    lastMutation = Date.now();
  });
  observer.observe(document, {
    childList: true, subtree: true, attributes: true,
    attributeFilter: ['style', 'class', 'hidden', 'aria-expanded', 'aria-hidden', 'data-state', 'open', 'aria-selected', 'data-open', 'popover'],
  });
  // Native :popover-open can reveal a subtree without any DOM mutation.
  const onToggle = (event) => {
    if (event.newState !== 'open' || event.target?.nodeType !== 1) return;
    roots.add(event.target);
    lastMutation = Date.now();
  };
  document.addEventListener?.('toggle', onToggle, { capture: true });
  // Reclaim abandoned probes if the worker goes away before cleanup.
  const expiry = setTimeout(() => active.get(id)?.('cancel'), 15000);
  active.set(id, (action) => {
    if (action === 'poll') return { mutated: roots.size > 0, quiet_ms: Date.now() - lastMutation };
    clearTimeout(expiry);
    active.delete(id);
    observer.disconnect();
    document.removeEventListener?.('toggle', onToggle, { capture: true });
    if (action !== 'finish') return null;
    const refs = window.__tabbeamRefs ??= new Map();
    if (!window.__tabbeamRefIds) {
      window.__tabbeamRefIds = new WeakMap();
      for (const [ref, el] of refs) window.__tabbeamRefIds.set(el, ref);
    }
    if (!window.__tabbeamRefSeq) {
      window.__tabbeamRefSeq = 1;
      for (const ref of refs.keys()) {
        const n = Number(/^@e(\d+)$/.exec(ref)?.[1]);
        if (n >= window.__tabbeamRefSeq) window.__tabbeamRefSeq = n + 1;
      }
    }
    const added = [];
    let count = 0;
    const collect = (el) => {
      if (existing.has(el) || !visible(el)) return;
      existing.add(el);
      if (count >= 40) return;
      count++;
      let ref = window.__tabbeamRefIds.get(el);
      if (!ref || (refs.has(ref) && refs.get(ref) !== el)) {
        do { ref = '@e' + window.__tabbeamRefSeq++; } while (refs.has(ref));
        window.__tabbeamRefIds.set(el, ref);
      }
      refs.set(ref, el);
      const tag = el.tagName.toLowerCase();
      const role = el.getAttribute('role') || ({ a: 'link', input: 'textbox', textarea: 'textbox', select: 'combobox' })[tag] || tag;
      const text = (el.getAttribute('aria-label') || el.innerText || el.textContent || el.getAttribute('placeholder') || '')
        .replace(/\s+/g, ' ').trim().slice(0, 120);
      added.push({ ref, role, tag, text, selector: el.id && window.CSS?.escape ? '#' + window.CSS.escape(el.id) : ref });
    };
    for (const root of roots) {
      if (!root.isConnected) continue;
      if (root.matches(selector)) collect(root);
      for (const el of root.querySelectorAll(selector)) collect(el);
    }
    return { unchanged: !count, added_count: count, added_elements: added };
  });
  return { observing: true };
}

export function pageResolveClick(selector, options = {}) {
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
  const pickVisibleCss = (rootNode, sel) => {
    let matches = [];
    try { matches = Array.from(rootNode?.querySelectorAll?.(sel) || []); } catch {}
    if (!matches.length) return null;
    const visible = (el) => {
      const rect = el.getBoundingClientRect?.();
      const style = (el.ownerDocument?.defaultView || window).getComputedStyle?.(el);
      return Boolean(rect && rect.width > 0 && rect.height > 0 && style?.display !== 'none' && style?.visibility !== 'hidden');
    };
    return matches.find(visible) || matches[0];
  };
  const findDeep = (rootNode, sel) => {
    if (!rootNode || !sel) return null;
    const refMatch = /^#e(\d+)$/.exec(String(sel).trim());
    if (refMatch) {
      const id = `e${refMatch[1]}`;
      const byId = rootNode.getElementById?.(id) || rootNode.querySelector?.(`#${id}`);
      if (byId) return byId;
      const ref = window.__tabbeamRefs?.get(`@${id}`);
      if (ref) return ref;
    }
    if (sel.includes('>>>')) {
      const parts = sel.split('>>>').map((s) => s.trim()).filter(Boolean);
      let cur = rootNode;
      for (const part of parts) {
        cur = findDeep(getShadowRoot(cur) || cur, part);
        if (!cur) return null;
      }
      return cur;
    }
    const trimmed = String(sel).trim();
    const hasText = /^(.+?):has-text\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')\s*\)$/i.exec(trimmed);
    if (hasText || trimmed.startsWith('text=')) {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const base = hasText ? hasText[1].trim() : '*';
      const needle = norm(hasText ? (hasText[2] ?? hasText[3]).replace(/\\(["'\\])/g, '$1')
        : trimmed.slice(5).trim().replace(/^(["'])(.*)\1$/, '$2'));
      if (!needle) return null;
      let first = null, best = null, bestLength = Infinity;
      const scopes = [rootNode];
      const rootShadow = getShadowRoot(rootNode);
      if (rootShadow) scopes.push(rootShadow);
      for (const scope of scopes) {
        let candidates;
        try { candidates = scope.querySelectorAll(base); } catch { return null; }
        for (const el of candidates) {
          if (/^(SCRIPT|STYLE|NOSCRIPT|HEAD|HTML|BODY)$/.test(el.tagName) || el.closest?.('[data-tabbeam-ui]')) continue;
          const text = norm(el.innerText || el.textContent);
          if (!text.includes(needle)) continue;
          first ||= el;
          const rect = el.getBoundingClientRect?.();
          const style = (el.ownerDocument?.defaultView || window).getComputedStyle?.(el);
          if (!rect?.width || !rect.height || style?.display === 'none' || style?.visibility === 'hidden' || Number(style?.opacity) === 0) continue;
          if (hasText) return el;
          if (text === needle && el.matches?.('button,a[href],label,summary,textarea,select,[role="button"],[role="link"],[contenteditable]')) return el;
          if (text.length < bestLength || (text.length === bestLength && best?.contains?.(el))) {
            best = el;
            bestLength = text.length;
          }
        }
        for (const el of base === '*' ? candidates : scope.querySelectorAll('*')) {
          const shadow = getShadowRoot(el);
          if (shadow) scopes.push(shadow);
        }
      }
      return best || first;
    }
    const roleMatch = /^(?:role=|loc=role:)([a-z0-9_-]+)(?:\[\s*name\s*(\*?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]]*))\s*\])?$/i.exec(trimmed);
    if (roleMatch) {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const targetRole = roleMatch[1].toLowerCase();
      const nameOp = roleMatch[2] || null;
      const rawName = roleMatch[3] ?? roleMatch[4] ?? roleMatch[5];
      const targetName = rawName !== undefined ? norm(rawName) : null;
      const matchRole = (el) => {
        if (!el || el.nodeType !== 1 || el.closest?.('[data-tabbeam-ui]')) return false;
        const exp = String(el.getAttribute?.('role') || '').trim().toLowerCase().split(/\s+/)[0];
        if (exp) return exp === targetRole;
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
        const size = Number(el.size) > 1;
        const roles = {
          button: tag === 'button' || (tag === 'input' && ['button', 'submit', 'reset', 'image'].includes(type)) || tag === 'summary',
          link: ['a', 'area'].includes(tag) && (el.hasAttribute?.('href') || el.href !== undefined),
          textbox: (tag === 'input' && ['', 'text', 'email', 'search', 'url', 'tel', 'password'].includes(type)) || tag === 'textarea' || el.isContentEditable === true || ['', 'true'].includes(el.getAttribute?.('contenteditable')),
          searchbox: tag === 'input' && type === 'search', combobox: tag === 'select' && !el.multiple && !size,
          listbox: tag === 'select' && (Boolean(el.multiple) || size), checkbox: tag === 'input' && type === 'checkbox',
          radio: tag === 'input' && type === 'radio', option: tag === 'option', heading: /^h[1-6]$/.test(tag),
          spinbutton: tag === 'input' && type === 'number', slider: tag === 'input' && type === 'range', img: tag === 'img',
          listitem: tag === 'li', list: ['ul', 'ol'].includes(tag), table: tag === 'table', row: tag === 'tr',
          cell: tag === 'td', columnheader: tag === 'th', dialog: tag === 'dialog', navigation: tag === 'nav',
          main: tag === 'main', banner: tag === 'header', contentinfo: tag === 'footer',
        };
        return Boolean(roles[targetRole]);
      };
      const accName = (el, scope) => {
        const aria = el.getAttribute?.('aria-label');
        if (aria && norm(aria)) return norm(aria);
        const lby = el.getAttribute?.('aria-labelledby');
        if (lby) {
          const s = (typeof el.getRootNode === 'function' ? el.getRootNode() : null) || scope || document;
          const txt = norm(String(lby).trim().split(/\s+/).map((id) => {
            const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : String(id).replace(/["\\]/g, '\\$&');
            const n = s?.getElementById?.(id) || s?.querySelector?.(`#${esc}`) || document.getElementById?.(id);
            return n ? (n.innerText ?? n.textContent ?? '') : '';
          }).filter(Boolean).join(' '));
          if (txt) return txt;
        }
        if (el.labels?.length) {
          const lbl = norm(Array.from(el.labels).map((l) => l.innerText ?? l.textContent ?? '').join(' '));
          if (lbl) return lbl;
        }
        const wrapLbl = typeof el.closest === 'function' ? el.closest('label') : null;
        if (wrapLbl) {
          const lbl = norm(wrapLbl.innerText ?? wrapLbl.textContent ?? '');
          if (lbl) return lbl;
        }
        if (el.id) {
          const s = (typeof el.getRootNode === 'function' ? el.getRootNode() : null) || scope || document;
          const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(el.id) : String(el.id).replace(/["\\]/g, '\\$&');
          let lblEl = null;
          try { lblEl = s?.querySelector?.(`label[for="${esc}"]`) || document.querySelector?.(`label[for="${esc}"]`); } catch {}
          if (lblEl) {
            const lbl = norm(lblEl.innerText ?? lblEl.textContent ?? '');
            if (lbl) return lbl;
          }
        }
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
        if (tag === 'input' && (type === 'button' || type === 'submit' || type === 'reset')) {
          const v = norm(el.value ?? el.getAttribute?.('value'));
          if (v) return v;
        }
        if ((tag === 'img' || (tag === 'input' && type === 'image')) && el.getAttribute?.('alt')) return norm(el.getAttribute('alt'));
        if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
          const txt = norm(el.innerText ?? el.textContent);
          if (txt) return txt;
        }
        const ph = el.getAttribute?.('placeholder') ?? el.placeholder;
        if (ph && norm(ph)) return norm(ph);
        const title = el.getAttribute?.('title') ?? el.title;
        if (title && norm(title)) return norm(title);
        if (tag === 'input' || tag === 'textarea') {
          const v = norm(el.value ?? el.getAttribute?.('value'));
          if (v) return v;
        }
        return '';
      };
      const matchEl = (el, scope) => {
        if (!matchRole(el)) return false;
        if (targetName === null) return true;
        const n = accName(el, scope);
        return nameOp === '*=' ? n.includes(targetName) : n === targetName;
      };
      const scanScope = (scope, q) => {
        if (scope?.nodeType === 1 && matchEl(scope, scope)) return scope;
        const els = typeof scope?.querySelectorAll === 'function' ? scope.querySelectorAll('*') : [];
        for (let i = 0; i < els.length; i++) {
          if (matchEl(els[i], scope)) return els[i];
          const sr = getShadowRoot(els[i]);
          if (sr) q.push(sr);
        }
        return null;
      };
      const queue = [];
      const rootSr = getShadowRoot(rootNode);
      if (rootSr) queue.push(rootSr);
      const directHit = scanScope(rootNode, queue);
      if (directHit) return directHit;
      for (let i = 0; i < queue.length; i++) {
        const hit = scanScope(queue[i], queue);
        if (hit) return hit;
      }
      return null;
    }
    if (typeof rootNode.querySelector === 'function') {
      try {
        const direct = pickVisibleCss(rootNode, sel) || rootNode.querySelector(sel);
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
        const hit = pickVisibleCss(sr, sel) || sr.querySelector(sel);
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

  const target = selector.startsWith('@e')
    ? window.__tabbeamRefs?.get(selector)
    : findDeep(document, selector);
  if (!target) return { success: false, notFound: true, error: `Element not found: ${selector}` };
  if (!target.isConnected) return { success: false, error: `Stale ref (element detached from DOM): ${selector}; re-run snapshot` };
  const force = Boolean(options?.force);
  const win = target.ownerDocument?.defaultView || window;
  const hidden = (style) => style?.display === 'none' || style?.visibility === 'hidden';
  const visible = (node, style = win.getComputedStyle?.(node)) =>
    node.getClientRects?.().length !== 0 && !hidden(style) && Number(style?.opacity) !== 0;
  const targetStyle = win.getComputedStyle?.(target);
  const targetRect = target.getBoundingClientRect?.();
  const tiny = targetRect && (targetRect.width < 2 || targetRect.height < 2);
  let fallback;
  if (!hidden(targetStyle) && (tiny || Number(targetStyle?.opacity) === 0)) {
    for (let parent = target.parentElement; parent; parent = parent.parentElement) {
      const preferred = parent.matches('[role="combobox"],label,button') || /-control(?:\s|$)/.test(parent.className);
      if (!preferred && !(tiny && parent.matches('a[href],summary,[role="button"],[onclick]'))) continue;
      const box = parent.getBoundingClientRect();
      if (box.width < 4 || box.height < 4 || !visible(parent)) continue;
      if (preferred || !fallback) fallback = parent;
      if (preferred) break;
    }
  }
  const el = fallback || target;
  if (!force) {
    if ([target, el].some((node) => node.disabled === true || node.getAttribute?.('aria-disabled') === 'true')) {
      return { success: false, blocked: 'disabled', error: `Element is disabled: ${selector}` };
    }
    if (!fallback && !visible(target, targetStyle)) {
      return { success: false, blocked: 'hidden', error: `Element is not visible: ${selector}` };
    }
  }

  const rect = fallback ? el.getBoundingClientRect() : targetRect;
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
        const overlay = hit.closest?.('dialog,[role="dialog"],[role="alertdialog"],[aria-modal="true"],.modal,.ux-modal') || hit;
        const close = overlay.querySelector?.('[aria-label="Close" i],[aria-label="关闭"],[title="关闭"],[title="Close" i],[data-dismiss="modal"],[data-bs-dismiss="modal"],.close,.modal-close,.ux-modal-close');
        let dismissSelector = null;
        if (close && win.CSS?.escape) {
          const candidates = [];
          if (close.id) candidates.push('#' + win.CSS.escape(close.id));
          for (const cls of close.classList || []) candidates.push('.' + win.CSS.escape(cls));
          const label = close.getAttribute('aria-label');
          if (label) candidates.push('[aria-label="' + win.CSS.escape(label) + '"]');
          // Only suggest a selector which resolves uniquely to this close control.
          dismissSelector = candidates.find((sel) => {
            const matches = doc.querySelectorAll(sel);
            return matches.length === 1 && matches[0] === close;
          }) || null;
        }
        return {
          success: false,
          blocked: 'occluded',
          coveredBy,
          coveredByDetails: {
            tag: overlay.tagName.toLowerCase(), id: overlay.id || null,
            class: String(overlay.getAttribute?.('class') || overlay.className || '').slice(0, 160),
            role: overlay.getAttribute?.('role') || null,
            text: String(overlay.textContent || '').slice(0, 400).replace(/\s+/g, ' ').trim().slice(0, 120),
            dismissSelector,
          },
          error: `Element ${selector} is covered by ${coveredBy}; dismiss the overlay or pass force: true`,
        };
      }
    }
  }

  const openerEl = typeof el.closest === 'function' ? el.closest('a[target], area[target], form[target]') : null;
  const rawTarget = String(
    openerEl?.getAttribute?.('target') || el.getAttribute?.('target') || el.target || '',
  ).trim().toLowerCase();
  const maybeOpensTab = Boolean(rawTarget && rawTarget !== '_self' && rawTarget !== '_parent' && rawTarget !== '_top');

  const box = el.getBoundingClientRect?.();
  const mouse = {
    bubbles: true, cancelable: true, composed: true, view: win, button: 0,
    clientX: box ? box.left + box.width / 2 : 0,
    clientY: box ? box.top + box.height / 2 : 0,
  };
  const dispatch = (phase, buttons) => {
    if (typeof win.PointerEvent === 'function') {
      el.dispatchEvent(new win.PointerEvent('pointer' + phase, {
        ...mouse, buttons, pointerId: 1, pointerType: 'mouse', isPrimary: true,
      }));
    }
    if (typeof win.MouseEvent === 'function') {
      el.dispatchEvent(new win.MouseEvent('mouse' + phase, { ...mouse, buttons }));
    }
  };
  dispatch('down', 1);
  if (el.isConnected) {
    try { el.focus?.({ preventScroll: true }); } catch {}
  }
  dispatch('up', 0);
  if (el.isConnected) el.click();
  return {
    success: true,
    tag: el.tagName.toLowerCase(),
    text: (el.textContent || (el.type === 'password' ? '' : el.value) || '').replace(/\s+/g, ' ').trim().slice(0, 100),
    ...(fallback ? { fallback_from_degenerate: true } : {}),
    ...(maybeOpensTab ? { maybeOpensTab: true } : {}),
  };
}


export function pageResolveFill(selector, value, options = {}) {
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
  const pickVisibleCss = (rootNode, sel) => {
    let matches = [];
    try { matches = Array.from(rootNode?.querySelectorAll?.(sel) || []); } catch {}
    if (!matches.length) return null;
    const visible = (el) => {
      const rect = el.getBoundingClientRect?.();
      const style = (el.ownerDocument?.defaultView || window).getComputedStyle?.(el);
      return Boolean(rect && rect.width > 0 && rect.height > 0 && style?.display !== 'none' && style?.visibility !== 'hidden');
    };
    return matches.find(visible) || matches[0];
  };
  const findDeep = (rootNode, sel) => {
    if (!rootNode || !sel) return null;
    const refMatch = /^#e(\d+)$/.exec(String(sel).trim());
    if (refMatch) {
      const id = `e${refMatch[1]}`;
      const byId = rootNode.getElementById?.(id) || rootNode.querySelector?.(`#${id}`);
      if (byId) return byId;
      const ref = window.__tabbeamRefs?.get(`@${id}`);
      if (ref) return ref;
    }
    if (sel.includes('>>>')) {
      const parts = sel.split('>>>').map((s) => s.trim()).filter(Boolean);
      let cur = rootNode;
      for (const part of parts) {
        cur = findDeep(getShadowRoot(cur) || cur, part);
        if (!cur) return null;
      }
      return cur;
    }
    const trimmed = String(sel).trim();
    const hasText = /^(.+?):has-text\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')\s*\)$/i.exec(trimmed);
    if (hasText || trimmed.startsWith('text=')) {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const base = hasText ? hasText[1].trim() : '*';
      const needle = norm(hasText ? (hasText[2] ?? hasText[3]).replace(/\\(["'\\])/g, '$1')
        : trimmed.slice(5).trim().replace(/^(["'])(.*)\1$/, '$2'));
      if (!needle) return null;
      let first = null, best = null, bestLength = Infinity;
      const scopes = [rootNode];
      const rootShadow = getShadowRoot(rootNode);
      if (rootShadow) scopes.push(rootShadow);
      for (const scope of scopes) {
        let candidates;
        try { candidates = scope.querySelectorAll(base); } catch { return null; }
        for (const el of candidates) {
          if (/^(SCRIPT|STYLE|NOSCRIPT|HEAD|HTML|BODY)$/.test(el.tagName) || el.closest?.('[data-tabbeam-ui]')) continue;
          const text = norm(el.innerText || el.textContent);
          if (!text.includes(needle)) continue;
          first ||= el;
          const rect = el.getBoundingClientRect?.();
          const style = (el.ownerDocument?.defaultView || window).getComputedStyle?.(el);
          if (!rect?.width || !rect.height || style?.display === 'none' || style?.visibility === 'hidden' || Number(style?.opacity) === 0) continue;
          if (hasText) return el;
          if (text === needle && el.matches?.('button,a[href],label,summary,textarea,select,[role="button"],[role="link"],[contenteditable]')) return el;
          if (text.length < bestLength || (text.length === bestLength && best?.contains?.(el))) {
            best = el;
            bestLength = text.length;
          }
        }
        for (const el of base === '*' ? candidates : scope.querySelectorAll('*')) {
          const shadow = getShadowRoot(el);
          if (shadow) scopes.push(shadow);
        }
      }
      return best || first;
    }
    const roleMatch = /^(?:role=|loc=role:)([a-z0-9_-]+)(?:\[\s*name\s*(\*?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]]*))\s*\])?$/i.exec(trimmed);
    if (roleMatch) {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const targetRole = roleMatch[1].toLowerCase();
      const nameOp = roleMatch[2] || null;
      const rawName = roleMatch[3] ?? roleMatch[4] ?? roleMatch[5];
      const targetName = rawName !== undefined ? norm(rawName) : null;
      const matchRole = (el) => {
        if (!el || el.nodeType !== 1 || el.closest?.('[data-tabbeam-ui]')) return false;
        const exp = String(el.getAttribute?.('role') || '').trim().toLowerCase().split(/\s+/)[0];
        if (exp) return exp === targetRole;
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
        const size = Number(el.size) > 1;
        const roles = {
          button: tag === 'button' || (tag === 'input' && ['button', 'submit', 'reset', 'image'].includes(type)) || tag === 'summary',
          link: ['a', 'area'].includes(tag) && (el.hasAttribute?.('href') || el.href !== undefined),
          textbox: (tag === 'input' && ['', 'text', 'email', 'search', 'url', 'tel', 'password'].includes(type)) || tag === 'textarea' || el.isContentEditable === true || ['', 'true'].includes(el.getAttribute?.('contenteditable')),
          searchbox: tag === 'input' && type === 'search', combobox: tag === 'select' && !el.multiple && !size,
          listbox: tag === 'select' && (Boolean(el.multiple) || size), checkbox: tag === 'input' && type === 'checkbox',
          radio: tag === 'input' && type === 'radio', option: tag === 'option', heading: /^h[1-6]$/.test(tag),
          spinbutton: tag === 'input' && type === 'number', slider: tag === 'input' && type === 'range', img: tag === 'img',
          listitem: tag === 'li', list: ['ul', 'ol'].includes(tag), table: tag === 'table', row: tag === 'tr',
          cell: tag === 'td', columnheader: tag === 'th', dialog: tag === 'dialog', navigation: tag === 'nav',
          main: tag === 'main', banner: tag === 'header', contentinfo: tag === 'footer',
        };
        return Boolean(roles[targetRole]);
      };
      const accName = (el, scope) => {
        const aria = el.getAttribute?.('aria-label');
        if (aria && norm(aria)) return norm(aria);
        const lby = el.getAttribute?.('aria-labelledby');
        if (lby) {
          const s = (typeof el.getRootNode === 'function' ? el.getRootNode() : null) || scope || document;
          const txt = norm(String(lby).trim().split(/\s+/).map((id) => {
            const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : String(id).replace(/["\\]/g, '\\$&');
            const n = s?.getElementById?.(id) || s?.querySelector?.(`#${esc}`) || document.getElementById?.(id);
            return n ? (n.innerText ?? n.textContent ?? '') : '';
          }).filter(Boolean).join(' '));
          if (txt) return txt;
        }
        if (el.labels?.length) {
          const lbl = norm(Array.from(el.labels).map((l) => l.innerText ?? l.textContent ?? '').join(' '));
          if (lbl) return lbl;
        }
        const wrapLbl = typeof el.closest === 'function' ? el.closest('label') : null;
        if (wrapLbl) {
          const lbl = norm(wrapLbl.innerText ?? wrapLbl.textContent ?? '');
          if (lbl) return lbl;
        }
        if (el.id) {
          const s = (typeof el.getRootNode === 'function' ? el.getRootNode() : null) || scope || document;
          const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(el.id) : String(el.id).replace(/["\\]/g, '\\$&');
          let lblEl = null;
          try { lblEl = s?.querySelector?.(`label[for="${esc}"]`) || document.querySelector?.(`label[for="${esc}"]`); } catch {}
          if (lblEl) {
            const lbl = norm(lblEl.innerText ?? lblEl.textContent ?? '');
            if (lbl) return lbl;
          }
        }
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
        if (tag === 'input' && (type === 'button' || type === 'submit' || type === 'reset')) {
          const v = norm(el.value ?? el.getAttribute?.('value'));
          if (v) return v;
        }
        if ((tag === 'img' || (tag === 'input' && type === 'image')) && el.getAttribute?.('alt')) return norm(el.getAttribute('alt'));
        if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
          const txt = norm(el.innerText ?? el.textContent);
          if (txt) return txt;
        }
        const ph = el.getAttribute?.('placeholder') ?? el.placeholder;
        if (ph && norm(ph)) return norm(ph);
        const title = el.getAttribute?.('title') ?? el.title;
        if (title && norm(title)) return norm(title);
        if (tag === 'input' || tag === 'textarea') {
          const v = norm(el.value ?? el.getAttribute?.('value'));
          if (v) return v;
        }
        return '';
      };
      const matchEl = (el, scope) => {
        if (!matchRole(el)) return false;
        if (targetName === null) return true;
        const n = accName(el, scope);
        return nameOp === '*=' ? n.includes(targetName) : n === targetName;
      };
      const scanScope = (scope, q) => {
        if (scope?.nodeType === 1 && matchEl(scope, scope)) return scope;
        const els = typeof scope?.querySelectorAll === 'function' ? scope.querySelectorAll('*') : [];
        for (let i = 0; i < els.length; i++) {
          if (matchEl(els[i], scope)) return els[i];
          const sr = getShadowRoot(els[i]);
          if (sr) q.push(sr);
        }
        return null;
      };
      const queue = [];
      const rootSr = getShadowRoot(rootNode);
      if (rootSr) queue.push(rootSr);
      const directHit = scanScope(rootNode, queue);
      if (directHit) return directHit;
      for (let i = 0; i < queue.length; i++) {
        const hit = scanScope(queue[i], queue);
        if (hit) return hit;
      }
      return null;
    }
    if (typeof rootNode.querySelector === 'function') {
      try {
        const direct = pickVisibleCss(rootNode, sel) || rootNode.querySelector(sel);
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
        const hit = pickVisibleCss(sr, sel) || sr.querySelector(sel);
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
  if (el.disabled === true || el.getAttribute?.('aria-disabled') === 'true') {
    return { success: false, blocked: 'disabled', error: `Element is disabled: ${selector}` };
  }
  if (el.readOnly === true || el.hasAttribute?.('readonly') || el.getAttribute?.('aria-readonly') === 'true') {
    return { success: false, blocked: 'readonly', error: `Element is readOnly: ${selector}` };
  }
  const win = el.ownerDocument?.defaultView || window;
  const normFill = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
  const writeValue = (input, text) => {
    const proto = input.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(input, text);
    else input.value = text;
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
    input.dispatchEvent(new win.Event('change', { bubbles: true }));
  };
  const requestedValue = String(value ?? '');
  if (el.tagName === 'INPUT' && el.maxLength === 1 && requestedValue.length > 1) {
    const form = el.form || el.closest?.('form') || null;
    const controls = Array.from(form?.elements || (form || el.parentElement)?.querySelectorAll?.('input,select,textarea,button') || []);
    const isCell = (input) => {
      if (input?.tagName !== 'INPUT' || input.maxLength !== 1 || !['text', 'tel', 'number'].includes(input.type || 'text')) return false;
      if (input.form !== el.form || input.isConnected === false || input.getClientRects?.().length === 0) return false;
      if (input.disabled || input.readOnly || input.matches?.(':disabled,[aria-disabled="true"],[aria-readonly="true"]')) return false;
      const style = win.getComputedStyle?.(input);
      return !style || (style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) !== 0);
    };
    let start = controls.indexOf(el);
    if (start >= 0 && isCell(el)) {
      while (start > 0 && isCell(controls[start - 1])) start--;
      const digits = [];
      while (isCell(controls[start + digits.length])) digits.push(controls[start + digits.length]);
      if (digits.length > 1) {
        const failure = { success: false, ok: false, error: 'fill_verify_failed' };
        if (digits.length !== requestedValue.length) return failure;
        for (const [index, digit] of digits.entries()) {
          if (!isCell(digit)) return failure;
          digit.focus();
          writeValue(digit, requestedValue[index]);
        }
        if (digits.some((digit) => !digit.isConnected) || digits.map((digit) => digit.value).join('') !== requestedValue) return failure;
        return { success: true, tag: 'input', mode: 'otp', otp_digits: digits.length, verified: true, verification: 'dom' };
      }
    }
  }
  if (el.isContentEditable) {
    const doc = el.ownerDocument || document;
    const before = normFill(el.innerText ?? el.textContent);
    const box = el.getBoundingClientRect?.();
    if (typeof win.MouseEvent === 'function') {
      el.dispatchEvent(new win.MouseEvent('mousedown', {
        bubbles: true, cancelable: true, composed: true, view: win, button: 0, buttons: 1,
        clientX: box ? box.left + box.width / 2 : 0, clientY: box ? box.top + box.height / 2 : 0,
      }));
    }
    el.focus();
    let selected = false;
    try {
      const sel = win.getSelection();
      const range = doc.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
      selected = true;
    } catch {}
    const event = { bubbles: true, composed: true, data: requestedValue, inputType: 'insertText' };
    const allowed = el.dispatchEvent(new win.InputEvent('beforeinput', { ...event, cancelable: true }));
    if (allowed !== false && el.isConnected) {
      let inserted = false;
      if (selected && typeof doc.execCommand === 'function') {
        try { inserted = doc.execCommand('insertText', false, requestedValue); } catch {}
      }
      if (!inserted && !options?.preferCdp) {
        el.innerText = requestedValue;
        el.dispatchEvent(new win.InputEvent('input', event));
      }
      el.dispatchEvent(new win.Event('change', { bubbles: true }));
    }
    const actual = normFill(el.innerText ?? el.textContent);
    const expected = normFill(requestedValue);
    const base = { tag: el.tagName.toLowerCase(), mode: 'contenteditable' };
    if (!el.isConnected || (expected ? !actual.includes(expected) || actual === before : actual !== '')) {
      return {
        ...base, success: false, ok: false, error: 'fill_verify_failed', verified: false, no_effect: true,
        warning: 'contenteditable value did not change after fill', actual_preview: actual.slice(0, 160),
        ...(options?.preferCdp ? { needsCdpInsert: true, before } : {}),
      };
    }
    return { ...base, success: true, verified: true };
  }
  el.focus();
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
    const actualValue = typeof el.value === 'string' ? el.value : (el.options?.find((option) => option.selected)?.value ?? null);
    if (actualValue !== null && String(actualValue) !== String(matched.value)) {
      return { success: false, ok: false, error: 'fill_verify_failed', verified: false, no_effect: true, actual_preview: String(actualValue).slice(0, 160), tag: 'select', mode: 'select' };
    }
    return { success: true, tag: 'select', mode: 'select', ...(actualValue !== null ? { value: actualValue, verified: true, verification: 'dom' } : {}) };
  }
  writeValue(el, value);
  const actual = typeof el.value === 'string' ? el.value : null;
  const isPassword = el.tagName === 'INPUT' && String(el.type || '').toLowerCase() === 'password';
  if (actual !== null && actual !== requestedValue) {
    return { success: false, ok: false, error: 'fill_verify_failed', verified: false, no_effect: true, ...(isPassword ? {} : { actual_preview: actual.slice(0, 160) }), tag: el.tagName.toLowerCase(), mode: 'value' };
  }
  return { success: true, tag: el.tagName.toLowerCase(), mode: 'value', ...(actual !== null ? { ...(isPassword ? {} : { value: actual }), verified: true, verification: 'dom' } : {}) };
}


export function pageFillFormLocal(fields, stopOnError = true) {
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
    const refMatch = /^#e(\d+)$/.exec(String(sel).trim());
    if (refMatch) {
      const id = `e${refMatch[1]}`;
      const byId = rootNode.getElementById?.(id) || rootNode.querySelector?.(`#${id}`);
      if (byId) return byId;
      const ref = window.__tabbeamRefs?.get(`@${id}`);
      if (ref) return ref;
    }
    if (sel.includes('>>>')) {
      const parts = sel.split('>>>').map((s) => s.trim()).filter(Boolean);
      let cur = rootNode;
      for (const part of parts) {
        cur = findDeep(getShadowRoot(cur) || cur, part);
        if (!cur) return null;
      }
      return cur;
    }
    const trimmed = String(sel).trim();
    const roleMatch = /^(?:role=|loc=role:)([a-z0-9_-]+)(?:\[\s*name\s*(\*?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]]*))\s*\])?$/i.exec(trimmed);
    if (roleMatch) {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const targetRole = roleMatch[1].toLowerCase();
      const nameOp = roleMatch[2] || null;
      const rawName = roleMatch[3] ?? roleMatch[4] ?? roleMatch[5];
      const targetName = rawName !== undefined ? norm(rawName) : null;
      const matchRole = (el) => {
        if (!el || el.nodeType !== 1 || el.closest?.('[data-tabbeam-ui]')) return false;
        const exp = String(el.getAttribute?.('role') || '').trim().toLowerCase().split(/\s+/)[0];
        if (exp) return exp === targetRole;
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
        const size = Number(el.size) > 1;
        const roles = {
          button: tag === 'button' || (tag === 'input' && ['button', 'submit', 'reset', 'image'].includes(type)) || tag === 'summary',
          link: ['a', 'area'].includes(tag) && (el.hasAttribute?.('href') || el.href !== undefined),
          textbox: (tag === 'input' && ['', 'text', 'email', 'search', 'url', 'tel', 'password'].includes(type)) || tag === 'textarea' || el.isContentEditable === true || ['', 'true'].includes(el.getAttribute?.('contenteditable')),
          searchbox: tag === 'input' && type === 'search', combobox: tag === 'select' && !el.multiple && !size,
          listbox: tag === 'select' && (Boolean(el.multiple) || size), checkbox: tag === 'input' && type === 'checkbox',
          radio: tag === 'input' && type === 'radio', option: tag === 'option', heading: /^h[1-6]$/.test(tag),
          spinbutton: tag === 'input' && type === 'number', slider: tag === 'input' && type === 'range', img: tag === 'img',
          listitem: tag === 'li', list: ['ul', 'ol'].includes(tag), table: tag === 'table', row: tag === 'tr',
          cell: tag === 'td', columnheader: tag === 'th', dialog: tag === 'dialog', navigation: tag === 'nav',
          main: tag === 'main', banner: tag === 'header', contentinfo: tag === 'footer',
        };
        return Object.hasOwn(roles, targetRole) && Boolean(roles[targetRole]);
      };
      const accName = (el, scope) => {
        const aria = el.getAttribute?.('aria-label');
        if (aria && norm(aria)) return norm(aria);
        const lby = el.getAttribute?.('aria-labelledby');
        if (lby) {
          const s = (typeof el.getRootNode === 'function' ? el.getRootNode() : null) || scope || document;
          const txt = norm(String(lby).trim().split(/\s+/).map((id) => {
            const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : String(id).replace(/["\\]/g, '\\$&');
            const n = s?.getElementById?.(id) || s?.querySelector?.(`#${esc}`) || document.getElementById?.(id);
            return n ? (n.innerText ?? n.textContent ?? '') : '';
          }).filter(Boolean).join(' '));
          if (txt) return txt;
        }
        if (el.labels?.length) {
          const lbl = norm(Array.from(el.labels).map((l) => l.innerText ?? l.textContent ?? '').join(' '));
          if (lbl) return lbl;
        }
        const wrapLbl = typeof el.closest === 'function' ? el.closest('label') : null;
        if (wrapLbl) {
          const lbl = norm(wrapLbl.innerText ?? wrapLbl.textContent ?? '');
          if (lbl) return lbl;
        }
        if (el.id) {
          const s = (typeof el.getRootNode === 'function' ? el.getRootNode() : null) || scope || document;
          const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(el.id) : String(el.id).replace(/["\\]/g, '\\$&');
          let lblEl = null;
          try { lblEl = s?.querySelector?.(`label[for="${esc}"]`) || document.querySelector?.(`label[for="${esc}"]`); } catch {}
          if (lblEl) {
            const lbl = norm(lblEl.innerText ?? lblEl.textContent ?? '');
            if (lbl) return lbl;
          }
        }
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
        if (tag === 'input' && (type === 'button' || type === 'submit' || type === 'reset')) {
          const v = norm(el.value ?? el.getAttribute?.('value'));
          if (v) return v;
        }
        if ((tag === 'img' || (tag === 'input' && type === 'image')) && el.getAttribute?.('alt')) return norm(el.getAttribute('alt'));
        if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
          const txt = norm(el.innerText ?? el.textContent);
          if (txt) return txt;
        }
        const ph = el.getAttribute?.('placeholder') ?? el.placeholder;
        if (ph && norm(ph)) return norm(ph);
        const title = el.getAttribute?.('title') ?? el.title;
        if (title && norm(title)) return norm(title);
        if (tag === 'input' || tag === 'textarea') {
          const v = norm(el.value ?? el.getAttribute?.('value'));
          if (v) return v;
        }
        return '';
      };
      const matchEl = (el, scope) => {
        if (!matchRole(el)) return false;
        if (targetName === null) return true;
        const n = accName(el, scope);
        return nameOp === '*=' ? n.includes(targetName) : n === targetName;
      };
      const scanScope = (scope, q) => {
        if (scope?.nodeType === 1 && matchEl(scope, scope)) return scope;
        const els = typeof scope?.querySelectorAll === 'function' ? scope.querySelectorAll('*') : [];
        for (let i = 0; i < els.length; i++) {
          if (matchEl(els[i], scope)) return els[i];
          const sr = getShadowRoot(els[i]);
          if (sr) q.push(sr);
        }
        return null;
      };
      const queue = [];
      const rootSr = getShadowRoot(rootNode);
      if (rootSr) queue.push(rootSr);
      const directHit = scanScope(rootNode, queue);
      if (directHit) return directHit;
      for (let i = 0; i < queue.length; i++) {
        const hit = scanScope(queue[i], queue);
        if (hit) return hit;
      }
      return null;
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
    if (el.disabled === true || el.getAttribute?.('aria-disabled') === 'true') {
      const err = { index: i, selector: sel, ok: false, blocked: 'disabled', error: `Element is disabled: ${sel}` };
      results.push(err);
      if (stopOnError) return { ok: false, results, failed: err };
      continue;
    }
    if (el.readOnly === true || el.hasAttribute?.('readonly') || el.getAttribute?.('aria-readonly') === 'true') {
      const err = { index: i, selector: sel, ok: false, blocked: 'readonly', error: `Element is readOnly: ${sel}` };
      results.push(err);
      if (stopOnError) return { ok: false, results, failed: err };
      continue;
    }
    const win = el.ownerDocument?.defaultView || window;
    el.focus();
    if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
      const normalized = val.trim().toLowerCase();
      const wantChecked = ['true', 'checked', '1', 'on'].includes(normalized) || val === el.value;
      if (el.type === 'checkbox' && el.checked !== wantChecked) el.click();
      if (el.type === 'radio' && wantChecked && !el.checked) el.click();
      if (Boolean(el.checked) !== wantChecked) {
        const err = { index: i, selector: sel, ok: false, error: 'fill_verify_failed', verified: false, no_effect: true };
        results.push(err);
        if (stopOnError) return { ok: false, results, failed: err };
        continue;
      }
      results.push({ index: i, selector: sel, ok: true, tag: 'input', mode: el.type, verified: true, verification: 'dom' });
      continue;
    }
    if (el.isContentEditable) {
      el.innerText = val;
      el.dispatchEvent(new win.InputEvent('input', { bubbles: true, data: val, inputType: 'insertText' }));
      el.dispatchEvent(new win.Event('change', { bubbles: true }));
      const normFill = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
      const expected = normFill(val);
      const actual = normFill(el.innerText ?? el.textContent ?? '');
      if (actual !== expected) {
        const err = { index: i, selector: sel, ok: false, error: 'fill_verify_failed', verified: false, no_effect: true, actual_preview: actual.slice(0, 160) };
        results.push(err);
        if (stopOnError) return { ok: false, results, failed: err };
        continue;
      }
      results.push({ index: i, selector: sel, ok: true, tag: el.tagName.toLowerCase(), mode: 'contenteditable', verified: true, verification: 'dom' });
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
      const actualValue = typeof el.value === 'string' ? el.value : (el.options?.find((option) => option.selected)?.value ?? null);
      if (actualValue !== null && String(actualValue) !== String(matched.value)) {
        const err = { index: i, selector: sel, ok: false, error: 'fill_verify_failed', verified: false, no_effect: true, actual_preview: String(actualValue).slice(0, 160) };
        results.push(err);
        if (stopOnError) return { ok: false, results, failed: err };
        continue;
      }
      results.push({ index: i, selector: sel, ok: true, tag: 'select', mode: 'select', verified: true, verification: 'dom' });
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
    const isPassword = el.tagName === 'INPUT' && String(el.type || '').toLowerCase() === 'password';
    if (String(el.value ?? '') !== val) {
      const err = { index: i, selector: sel, ok: false, error: 'fill_verify_failed', verified: false, no_effect: true, ...(isPassword ? {} : { actual_preview: String(el.value ?? '').slice(0, 160) }) };
      results.push(err);
      if (stopOnError) return { ok: false, results, failed: err };
      continue;
    }
    results.push({ index: i, selector: sel, ok: true, tag: el.tagName.toLowerCase(), mode: 'value', verified: true, verification: 'dom' });
  }
  const failed = results.find((r) => !r.ok) || null;
  return { ok: !failed, results, ...(failed ? { failed } : {}) };
}


export function pageLocateRect(selector, hover = null) {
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
  const pickVisibleCss = (rootNode, sel) => {
    let matches = [];
    try { matches = Array.from(rootNode?.querySelectorAll?.(sel) || []); } catch {}
    if (!matches.length) return null;
    const visible = (el) => {
      const rect = el.getBoundingClientRect?.();
      const style = (el.ownerDocument?.defaultView || window).getComputedStyle?.(el);
      return Boolean(rect && rect.width > 0 && rect.height > 0 && style?.display !== 'none' && style?.visibility !== 'hidden');
    };
    return matches.find(visible) || matches[0];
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
    const trimmed = String(sel).trim();
    const hasText = /^(.+?):has-text\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')\s*\)$/i.exec(trimmed);
    if (hasText || trimmed.startsWith('text=')) {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const base = hasText ? hasText[1].trim() : '*';
      const needle = norm(hasText ? (hasText[2] ?? hasText[3]).replace(/\\(["'\\])/g, '$1')
        : trimmed.slice(5).trim().replace(/^(["'])(.*)\1$/, '$2'));
      if (!needle) return null;
      let first = null, best = null, bestLength = Infinity;
      const scopes = [rootNode];
      const rootShadow = getShadowRoot(rootNode);
      if (rootShadow) scopes.push(rootShadow);
      for (const scope of scopes) {
        let candidates;
        try { candidates = scope.querySelectorAll(base); } catch { return null; }
        for (const el of candidates) {
          if (/^(SCRIPT|STYLE|NOSCRIPT|HEAD|HTML|BODY)$/.test(el.tagName) || el.closest?.('[data-tabbeam-ui]')) continue;
          const text = norm(el.innerText || el.textContent);
          if (!text.includes(needle)) continue;
          first ||= el;
          const rect = el.getBoundingClientRect?.();
          const style = (el.ownerDocument?.defaultView || window).getComputedStyle?.(el);
          if (!rect?.width || !rect.height || style?.display === 'none' || style?.visibility === 'hidden' || Number(style?.opacity) === 0) continue;
          if (hasText) return el;
          if (text === needle && el.matches?.('button,a[href],label,summary,textarea,select,[role="button"],[role="link"],[contenteditable]')) return el;
          if (text.length < bestLength || (text.length === bestLength && best?.contains?.(el))) {
            best = el;
            bestLength = text.length;
          }
        }
        for (const el of base === '*' ? candidates : scope.querySelectorAll('*')) {
          const shadow = getShadowRoot(el);
          if (shadow) scopes.push(shadow);
        }
      }
      return best || first;
    }
    const roleMatch = /^(?:role=|loc=role:)([a-z0-9_-]+)(?:\[\s*name\s*(\*?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]]*))\s*\])?$/i.exec(trimmed);
    if (roleMatch) {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const targetRole = roleMatch[1].toLowerCase();
      const nameOp = roleMatch[2] || null;
      const rawName = roleMatch[3] ?? roleMatch[4] ?? roleMatch[5];
      const targetName = rawName !== undefined ? norm(rawName) : null;
      const matchRole = (el) => {
        if (!el || el.nodeType !== 1 || el.closest?.('[data-tabbeam-ui]')) return false;
        const exp = String(el.getAttribute?.('role') || '').trim().toLowerCase().split(/\s+/)[0];
        if (exp) return exp === targetRole;
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
        const size = Number(el.size) > 1;
        const roles = {
          button: tag === 'button' || (tag === 'input' && ['button', 'submit', 'reset', 'image'].includes(type)) || tag === 'summary',
          link: ['a', 'area'].includes(tag) && (el.hasAttribute?.('href') || el.href !== undefined),
          textbox: (tag === 'input' && ['', 'text', 'email', 'search', 'url', 'tel', 'password'].includes(type)) || tag === 'textarea' || el.isContentEditable === true || ['', 'true'].includes(el.getAttribute?.('contenteditable')),
          searchbox: tag === 'input' && type === 'search', combobox: tag === 'select' && !el.multiple && !size,
          listbox: tag === 'select' && (Boolean(el.multiple) || size), checkbox: tag === 'input' && type === 'checkbox',
          radio: tag === 'input' && type === 'radio', option: tag === 'option', heading: /^h[1-6]$/.test(tag),
          spinbutton: tag === 'input' && type === 'number', slider: tag === 'input' && type === 'range', img: tag === 'img',
          listitem: tag === 'li', list: ['ul', 'ol'].includes(tag), table: tag === 'table', row: tag === 'tr',
          cell: tag === 'td', columnheader: tag === 'th', dialog: tag === 'dialog', navigation: tag === 'nav',
          main: tag === 'main', banner: tag === 'header', contentinfo: tag === 'footer',
        };
        return Object.hasOwn(roles, targetRole) && Boolean(roles[targetRole]);
      };
      const accName = (el, scope) => {
        const aria = el.getAttribute?.('aria-label');
        if (aria && norm(aria)) return norm(aria);
        const lby = el.getAttribute?.('aria-labelledby');
        if (lby) {
          const s = (typeof el.getRootNode === 'function' ? el.getRootNode() : null) || scope || document;
          const txt = norm(String(lby).trim().split(/\s+/).map((id) => {
            const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : String(id).replace(/["\\]/g, '\\$&');
            const n = s?.getElementById?.(id) || s?.querySelector?.(`#${esc}`) || document.getElementById?.(id);
            return n ? (n.innerText ?? n.textContent ?? '') : '';
          }).filter(Boolean).join(' '));
          if (txt) return txt;
        }
        if (el.labels?.length) {
          const lbl = norm(Array.from(el.labels).map((l) => l.innerText ?? l.textContent ?? '').join(' '));
          if (lbl) return lbl;
        }
        const wrapLbl = typeof el.closest === 'function' ? el.closest('label') : null;
        if (wrapLbl) {
          const lbl = norm(wrapLbl.innerText ?? wrapLbl.textContent ?? '');
          if (lbl) return lbl;
        }
        if (el.id) {
          const s = (typeof el.getRootNode === 'function' ? el.getRootNode() : null) || scope || document;
          const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(el.id) : String(el.id).replace(/["\\]/g, '\\$&');
          let lblEl = null;
          try { lblEl = s?.querySelector?.(`label[for="${esc}"]`) || document.querySelector?.(`label[for="${esc}"]`); } catch {}
          if (lblEl) {
            const lbl = norm(lblEl.innerText ?? lblEl.textContent ?? '');
            if (lbl) return lbl;
          }
        }
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
        if (tag === 'input' && (type === 'button' || type === 'submit' || type === 'reset')) {
          const v = norm(el.value ?? el.getAttribute?.('value'));
          if (v) return v;
        }
        if ((tag === 'img' || (tag === 'input' && type === 'image')) && el.getAttribute?.('alt')) return norm(el.getAttribute('alt'));
        if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
          const txt = norm(el.innerText ?? el.textContent);
          if (txt) return txt;
        }
        const ph = el.getAttribute?.('placeholder') ?? el.placeholder;
        if (ph && norm(ph)) return norm(ph);
        const title = el.getAttribute?.('title') ?? el.title;
        if (title && norm(title)) return norm(title);
        if (tag === 'input' || tag === 'textarea') {
          const v = norm(el.value ?? el.getAttribute?.('value'));
          if (v) return v;
        }
        return '';
      };
      const matchEl = (el, scope) => {
        if (!matchRole(el)) return false;
        if (targetName === null) return true;
        const n = accName(el, scope);
        return nameOp === '*=' ? n.includes(targetName) : n === targetName;
      };
      const scanScope = (scope, q) => {
        if (scope?.nodeType === 1 && matchEl(scope, scope)) return scope;
        const els = typeof scope?.querySelectorAll === 'function' ? scope.querySelectorAll('*') : [];
        for (let i = 0; i < els.length; i++) {
          if (matchEl(els[i], scope)) return els[i];
          const sr = getShadowRoot(els[i]);
          if (sr) q.push(sr);
        }
        return null;
      };
      const queue = [];
      const rootSr = getShadowRoot(rootNode);
      if (rootSr) queue.push(rootSr);
      const directHit = scanScope(rootNode, queue);
      if (directHit) return directHit;
      for (let i = 0; i < queue.length; i++) {
        const hit = scanScope(queue[i], queue);
        if (hit) return hit;
      }
      return null;
    }
    if (typeof rootNode.querySelector === 'function') {
      try {
        const direct = pickVisibleCss(rootNode, sel) || rootNode.querySelector(sel);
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
        const hit = pickVisibleCss(sr, sel) || sr.querySelector(sel);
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
  const el = hover?.coordinate ? document.elementFromPoint(hover.x, hover.y)
    : selector.startsWith('@e') ? window.__tabbeamRefs?.get(selector) : findDeep(document, selector);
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
  if (hover) {
    const win = el.ownerDocument?.defaultView || window;
    const init = {
      view: win, clientX: hover.coordinate ? hover.x : r.left + r.width / 2,
      clientY: hover.coordinate ? hover.y : r.top + r.height / 2, buttons: 0,
      relatedTarget: el.ownerDocument?.body || document.body || null,
    };
    const eventTargets = [el, el.closest?.('li, [role="menuitem"], [data-menu-id]')].filter((node, index, all) => node?.isConnected && all.indexOf(node) === index);
    const enter = (EventType, prefix, attrs) => {
      if (typeof EventType !== 'function') return;
      for (const node of eventTargets) {
        node.dispatchEvent(new EventType(prefix + 'over', {
          ...init, ...attrs, bubbles: true, composed: true, cancelable: true,
        }));
        node.dispatchEvent(new EventType(prefix + 'enter', { ...init, ...attrs, bubbles: false }));
      }
    };
    enter(win.PointerEvent, 'pointer', { pointerId: 1, pointerType: 'mouse', isPrimary: true });
    enter(win.MouseEvent, 'mouse', {});
  }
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



export function pageHasElement(selector) {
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
    const trimmed = String(sel).trim();
    const hasText = /^(.+?):has-text\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')\s*\)$/i.exec(trimmed);
    if (hasText || trimmed.startsWith('text=')) {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const base = hasText ? hasText[1].trim() : '*';
      const needle = norm(hasText ? (hasText[2] ?? hasText[3]).replace(/\\(["'\\])/g, '$1')
        : trimmed.slice(5).trim().replace(/^(["'])(.*)\1$/, '$2'));
      if (!needle) return null;
      let first = null, best = null, bestLength = Infinity;
      const scopes = [rootNode];
      const rootShadow = getShadowRoot(rootNode);
      if (rootShadow) scopes.push(rootShadow);
      for (const scope of scopes) {
        let candidates;
        try { candidates = scope.querySelectorAll(base); } catch { return null; }
        for (const el of candidates) {
          if (/^(SCRIPT|STYLE|NOSCRIPT|HEAD|HTML|BODY)$/.test(el.tagName) || el.closest?.('[data-tabbeam-ui]')) continue;
          const text = norm(el.innerText || el.textContent);
          if (!text.includes(needle)) continue;
          first ||= el;
          const rect = el.getBoundingClientRect?.();
          const style = (el.ownerDocument?.defaultView || window).getComputedStyle?.(el);
          if (!rect?.width || !rect.height || style?.display === 'none' || style?.visibility === 'hidden' || Number(style?.opacity) === 0) continue;
          if (hasText) return el;
          if (text === needle && el.matches?.('button,a[href],label,summary,textarea,select,[role="button"],[role="link"],[contenteditable]')) return el;
          if (text.length < bestLength || (text.length === bestLength && best?.contains?.(el))) {
            best = el;
            bestLength = text.length;
          }
        }
        for (const el of base === '*' ? candidates : scope.querySelectorAll('*')) {
          const shadow = getShadowRoot(el);
          if (shadow) scopes.push(shadow);
        }
      }
      return best || first;
    }
    const roleMatch = /^(?:role=|loc=role:)([a-z0-9_-]+)(?:\[\s*name\s*(\*?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]]*))\s*\])?$/i.exec(trimmed);
    if (roleMatch) {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const targetRole = roleMatch[1].toLowerCase();
      const nameOp = roleMatch[2] || null;
      const rawName = roleMatch[3] ?? roleMatch[4] ?? roleMatch[5];
      const targetName = rawName !== undefined ? norm(rawName) : null;
      const matchRole = (el) => {
        if (!el || el.nodeType !== 1 || el.closest?.('[data-tabbeam-ui]')) return false;
        const exp = String(el.getAttribute?.('role') || '').trim().toLowerCase().split(/\s+/)[0];
        if (exp) return exp === targetRole;
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
        const size = Number(el.size) > 1;
        const roles = {
          button: tag === 'button' || (tag === 'input' && ['button', 'submit', 'reset', 'image'].includes(type)) || tag === 'summary',
          link: ['a', 'area'].includes(tag) && (el.hasAttribute?.('href') || el.href !== undefined),
          textbox: (tag === 'input' && ['', 'text', 'email', 'search', 'url', 'tel', 'password'].includes(type)) || tag === 'textarea' || el.isContentEditable === true || ['', 'true'].includes(el.getAttribute?.('contenteditable')),
          searchbox: tag === 'input' && type === 'search', combobox: tag === 'select' && !el.multiple && !size,
          listbox: tag === 'select' && (Boolean(el.multiple) || size), checkbox: tag === 'input' && type === 'checkbox',
          radio: tag === 'input' && type === 'radio', option: tag === 'option', heading: /^h[1-6]$/.test(tag),
          spinbutton: tag === 'input' && type === 'number', slider: tag === 'input' && type === 'range', img: tag === 'img',
          listitem: tag === 'li', list: ['ul', 'ol'].includes(tag), table: tag === 'table', row: tag === 'tr',
          cell: tag === 'td', columnheader: tag === 'th', dialog: tag === 'dialog', navigation: tag === 'nav',
          main: tag === 'main', banner: tag === 'header', contentinfo: tag === 'footer',
        };
        return Object.hasOwn(roles, targetRole) && Boolean(roles[targetRole]);
      };
      const accName = (el, scope) => {
        const aria = el.getAttribute?.('aria-label');
        if (aria && norm(aria)) return norm(aria);
        const lby = el.getAttribute?.('aria-labelledby');
        if (lby) {
          const s = (typeof el.getRootNode === 'function' ? el.getRootNode() : null) || scope || document;
          const txt = norm(String(lby).trim().split(/\s+/).map((id) => {
            const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : String(id).replace(/["\\]/g, '\\$&');
            const n = s?.getElementById?.(id) || s?.querySelector?.(`#${esc}`) || document.getElementById?.(id);
            return n ? (n.innerText ?? n.textContent ?? '') : '';
          }).filter(Boolean).join(' '));
          if (txt) return txt;
        }
        if (el.labels?.length) {
          const lbl = norm(Array.from(el.labels).map((l) => l.innerText ?? l.textContent ?? '').join(' '));
          if (lbl) return lbl;
        }
        const wrapLbl = typeof el.closest === 'function' ? el.closest('label') : null;
        if (wrapLbl) {
          const lbl = norm(wrapLbl.innerText ?? wrapLbl.textContent ?? '');
          if (lbl) return lbl;
        }
        if (el.id) {
          const s = (typeof el.getRootNode === 'function' ? el.getRootNode() : null) || scope || document;
          const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(el.id) : String(el.id).replace(/["\\]/g, '\\$&');
          let lblEl = null;
          try { lblEl = s?.querySelector?.(`label[for="${esc}"]`) || document.querySelector?.(`label[for="${esc}"]`); } catch {}
          if (lblEl) {
            const lbl = norm(lblEl.innerText ?? lblEl.textContent ?? '');
            if (lbl) return lbl;
          }
        }
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
        if (tag === 'input' && (type === 'button' || type === 'submit' || type === 'reset')) {
          const v = norm(el.value ?? el.getAttribute?.('value'));
          if (v) return v;
        }
        if ((tag === 'img' || (tag === 'input' && type === 'image')) && el.getAttribute?.('alt')) return norm(el.getAttribute('alt'));
        if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
          const txt = norm(el.innerText ?? el.textContent);
          if (txt) return txt;
        }
        const ph = el.getAttribute?.('placeholder') ?? el.placeholder;
        if (ph && norm(ph)) return norm(ph);
        const title = el.getAttribute?.('title') ?? el.title;
        if (title && norm(title)) return norm(title);
        if (tag === 'input' || tag === 'textarea') {
          const v = norm(el.value ?? el.getAttribute?.('value'));
          if (v) return v;
        }
        return '';
      };
      const matchEl = (el, scope) => {
        if (!matchRole(el)) return false;
        if (targetName === null) return true;
        const n = accName(el, scope);
        return nameOp === '*=' ? n.includes(targetName) : n === targetName;
      };
      const scanScope = (scope, q) => {
        if (scope?.nodeType === 1 && matchEl(scope, scope)) return scope;
        const els = typeof scope?.querySelectorAll === 'function' ? scope.querySelectorAll('*') : [];
        for (let i = 0; i < els.length; i++) {
          if (matchEl(els[i], scope)) return els[i];
          const sr = getShadowRoot(els[i]);
          if (sr) q.push(sr);
        }
        return null;
      };
      const queue = [];
      const rootSr = getShadowRoot(rootNode);
      if (rootSr) queue.push(rootSr);
      const directHit = scanScope(rootNode, queue);
      if (directHit) return directHit;
      for (let i = 0; i < queue.length; i++) {
        const hit = scanScope(queue[i], queue);
        if (hit) return hit;
      }
      return null;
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

export function pageResolveIframeHint(selector) {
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

export function pagePrepareTypeFocus(selector, clearFirst = true) {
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
    const trimmed = String(sel).trim();
    const hasText = /^(.+?):has-text\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')\s*\)$/i.exec(trimmed);
    if (hasText || trimmed.startsWith('text=')) {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const base = hasText ? hasText[1].trim() : '*';
      const needle = norm(hasText ? (hasText[2] ?? hasText[3]).replace(/\\(["'\\])/g, '$1')
        : trimmed.slice(5).trim().replace(/^(["'])(.*)\1$/, '$2'));
      if (!needle) return null;
      let first = null, best = null, bestLength = Infinity;
      const scopes = [rootNode];
      const rootShadow = getShadowRoot(rootNode);
      if (rootShadow) scopes.push(rootShadow);
      for (const scope of scopes) {
        let candidates;
        try { candidates = scope.querySelectorAll(base); } catch { return null; }
        for (const el of candidates) {
          if (/^(SCRIPT|STYLE|NOSCRIPT|HEAD|HTML|BODY)$/.test(el.tagName) || el.closest?.('[data-tabbeam-ui]')) continue;
          const text = norm(el.innerText || el.textContent);
          if (!text.includes(needle)) continue;
          first ||= el;
          const rect = el.getBoundingClientRect?.();
          const style = (el.ownerDocument?.defaultView || window).getComputedStyle?.(el);
          if (!rect?.width || !rect.height || style?.display === 'none' || style?.visibility === 'hidden' || Number(style?.opacity) === 0) continue;
          if (hasText) return el;
          if (text === needle && el.matches?.('button,a[href],label,summary,textarea,select,[role="button"],[role="link"],[contenteditable]')) return el;
          if (text.length < bestLength || (text.length === bestLength && best?.contains?.(el))) {
            best = el;
            bestLength = text.length;
          }
        }
        for (const el of base === '*' ? candidates : scope.querySelectorAll('*')) {
          const shadow = getShadowRoot(el);
          if (shadow) scopes.push(shadow);
        }
      }
      return best || first;
    }
    const roleMatch = /^(?:role=|loc=role:)([a-z0-9_-]+)(?:\[\s*name\s*(\*?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]]*))\s*\])?$/i.exec(trimmed);
    if (roleMatch) {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const targetRole = roleMatch[1].toLowerCase();
      const nameOp = roleMatch[2] || null;
      const rawName = roleMatch[3] ?? roleMatch[4] ?? roleMatch[5];
      const targetName = rawName !== undefined ? norm(rawName) : null;
      const matchRole = (el) => {
        if (!el || el.nodeType !== 1 || el.closest?.('[data-tabbeam-ui]')) return false;
        const exp = String(el.getAttribute?.('role') || '').trim().toLowerCase().split(/\s+/)[0];
        if (exp) return exp === targetRole;
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
        const size = Number(el.size) > 1;
        const roles = {
          button: tag === 'button' || (tag === 'input' && ['button', 'submit', 'reset', 'image'].includes(type)) || tag === 'summary',
          link: ['a', 'area'].includes(tag) && (el.hasAttribute?.('href') || el.href !== undefined),
          textbox: (tag === 'input' && ['', 'text', 'email', 'search', 'url', 'tel', 'password'].includes(type)) || tag === 'textarea' || el.isContentEditable === true || ['', 'true'].includes(el.getAttribute?.('contenteditable')),
          searchbox: tag === 'input' && type === 'search', combobox: tag === 'select' && !el.multiple && !size,
          listbox: tag === 'select' && (Boolean(el.multiple) || size), checkbox: tag === 'input' && type === 'checkbox',
          radio: tag === 'input' && type === 'radio', option: tag === 'option', heading: /^h[1-6]$/.test(tag),
          spinbutton: tag === 'input' && type === 'number', slider: tag === 'input' && type === 'range', img: tag === 'img',
          listitem: tag === 'li', list: ['ul', 'ol'].includes(tag), table: tag === 'table', row: tag === 'tr',
          cell: tag === 'td', columnheader: tag === 'th', dialog: tag === 'dialog', navigation: tag === 'nav',
          main: tag === 'main', banner: tag === 'header', contentinfo: tag === 'footer',
        };
        return Object.hasOwn(roles, targetRole) && Boolean(roles[targetRole]);
      };
      const accName = (el, scope) => {
        const aria = el.getAttribute?.('aria-label');
        if (aria && norm(aria)) return norm(aria);
        const lby = el.getAttribute?.('aria-labelledby');
        if (lby) {
          const s = (typeof el.getRootNode === 'function' ? el.getRootNode() : null) || scope || document;
          const txt = norm(String(lby).trim().split(/\s+/).map((id) => {
            const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : String(id).replace(/["\\]/g, '\\$&');
            const n = s?.getElementById?.(id) || s?.querySelector?.(`#${esc}`) || document.getElementById?.(id);
            return n ? (n.innerText ?? n.textContent ?? '') : '';
          }).filter(Boolean).join(' '));
          if (txt) return txt;
        }
        if (el.labels?.length) {
          const lbl = norm(Array.from(el.labels).map((l) => l.innerText ?? l.textContent ?? '').join(' '));
          if (lbl) return lbl;
        }
        const wrapLbl = typeof el.closest === 'function' ? el.closest('label') : null;
        if (wrapLbl) {
          const lbl = norm(wrapLbl.innerText ?? wrapLbl.textContent ?? '');
          if (lbl) return lbl;
        }
        if (el.id) {
          const s = (typeof el.getRootNode === 'function' ? el.getRootNode() : null) || scope || document;
          const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(el.id) : String(el.id).replace(/["\\]/g, '\\$&');
          let lblEl = null;
          try { lblEl = s?.querySelector?.(`label[for="${esc}"]`) || document.querySelector?.(`label[for="${esc}"]`); } catch {}
          if (lblEl) {
            const lbl = norm(lblEl.innerText ?? lblEl.textContent ?? '');
            if (lbl) return lbl;
          }
        }
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
        if (tag === 'input' && (type === 'button' || type === 'submit' || type === 'reset')) {
          const v = norm(el.value ?? el.getAttribute?.('value'));
          if (v) return v;
        }
        if ((tag === 'img' || (tag === 'input' && type === 'image')) && el.getAttribute?.('alt')) return norm(el.getAttribute('alt'));
        if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
          const txt = norm(el.innerText ?? el.textContent);
          if (txt) return txt;
        }
        const ph = el.getAttribute?.('placeholder') ?? el.placeholder;
        if (ph && norm(ph)) return norm(ph);
        const title = el.getAttribute?.('title') ?? el.title;
        if (title && norm(title)) return norm(title);
        if (tag === 'input' || tag === 'textarea') {
          const v = norm(el.value ?? el.getAttribute?.('value'));
          if (v) return v;
        }
        return '';
      };
      const matchEl = (el, scope) => {
        if (!matchRole(el)) return false;
        if (targetName === null) return true;
        const n = accName(el, scope);
        return nameOp === '*=' ? n.includes(targetName) : n === targetName;
      };
      const scanScope = (scope, q) => {
        if (scope?.nodeType === 1 && matchEl(scope, scope)) return scope;
        const els = typeof scope?.querySelectorAll === 'function' ? scope.querySelectorAll('*') : [];
        for (let i = 0; i < els.length; i++) {
          if (matchEl(els[i], scope)) return els[i];
          const sr = getShadowRoot(els[i]);
          if (sr) q.push(sr);
        }
        return null;
      };
      const queue = [];
      const rootSr = getShadowRoot(rootNode);
      if (rootSr) queue.push(rootSr);
      const directHit = scanScope(rootNode, queue);
      if (directHit) return directHit;
      for (let i = 0; i < queue.length; i++) {
        const hit = scanScope(queue[i], queue);
        if (hit) return hit;
      }
      return null;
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
  if (el.disabled === true || el.getAttribute?.('aria-disabled') === 'true') {
    return { success: false, blocked: 'disabled', error: `Element is disabled: ${selector}` };
  }
  if (el.readOnly === true || el.hasAttribute?.('readonly') || el.getAttribute?.('aria-readonly') === 'true') {
    return { success: false, blocked: 'readonly', error: `Element is readOnly: ${selector}` };
  }
  const win = el.ownerDocument?.defaultView || window;
  const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
  if (!rect || rect.top < 0 || rect.bottom > (win.innerHeight || 0) || rect.left < 0 || rect.right > (win.innerWidth || 0)) {
    el.scrollIntoView?.({ block: 'center', inline: 'center' });
  }
  el.focus();
  if (clearFirst) {
    if (el.isContentEditable) {
      try {
        const doc = el.ownerDocument || document;
        const sel = win.getSelection?.();
        if (sel && typeof doc.createRange === 'function') {
          const range = doc.createRange();
          range.selectNodeContents(el);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      } catch {}
      el.innerText = '';
      try {
        const doc = el.ownerDocument || document;
        const sel = win.getSelection?.();
        if (sel && typeof doc.createRange === 'function') {
          const range = doc.createRange();
          range.selectNodeContents(el);
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      } catch {}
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


export async function pageWaitCondition(args) {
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
    const trimmed = String(sel).trim();
    const hasText = /^(.+?):has-text\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')\s*\)$/i.exec(trimmed);
    if (hasText || trimmed.startsWith('text=')) {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const base = hasText ? hasText[1].trim() : '*';
      const needle = norm(hasText ? (hasText[2] ?? hasText[3]).replace(/\\(["'\\])/g, '$1')
        : trimmed.slice(5).trim().replace(/^(["'])(.*)\1$/, '$2'));
      if (!needle) return null;
      let first = null, best = null, bestLength = Infinity;
      const scopes = [rootNode];
      const rootShadow = getShadowRoot(rootNode);
      if (rootShadow) scopes.push(rootShadow);
      for (const scope of scopes) {
        let candidates;
        try { candidates = scope.querySelectorAll(base); } catch { return null; }
        for (const el of candidates) {
          if (/^(SCRIPT|STYLE|NOSCRIPT|HEAD|HTML|BODY)$/.test(el.tagName) || el.closest?.('[data-tabbeam-ui]')) continue;
          const text = norm(el.innerText || el.textContent);
          if (!text.includes(needle)) continue;
          first ||= el;
          const rect = el.getBoundingClientRect?.();
          const style = (el.ownerDocument?.defaultView || window).getComputedStyle?.(el);
          if (!rect?.width || !rect.height || style?.display === 'none' || style?.visibility === 'hidden' || Number(style?.opacity) === 0) continue;
          if (hasText) return el;
          if (text === needle && el.matches?.('button,a[href],label,summary,textarea,select,[role="button"],[role="link"],[contenteditable]')) return el;
          if (text.length < bestLength || (text.length === bestLength && best?.contains?.(el))) {
            best = el;
            bestLength = text.length;
          }
        }
        for (const el of base === '*' ? candidates : scope.querySelectorAll('*')) {
          const shadow = getShadowRoot(el);
          if (shadow) scopes.push(shadow);
        }
      }
      return best || first;
    }
    const roleMatch = /^(?:role=|loc=role:)([a-z0-9_-]+)(?:\[\s*name\s*(\*?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]]*))\s*\])?$/i.exec(trimmed);
    if (roleMatch) {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const targetRole = roleMatch[1].toLowerCase();
      const nameOp = roleMatch[2] || null;
      const rawName = roleMatch[3] ?? roleMatch[4] ?? roleMatch[5];
      const targetName = rawName !== undefined ? norm(rawName) : null;
      const matchRole = (el) => {
        if (!el || el.nodeType !== 1 || el.closest?.('[data-tabbeam-ui]')) return false;
        const exp = String(el.getAttribute?.('role') || '').trim().toLowerCase().split(/\s+/)[0];
        if (exp) return exp === targetRole;
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
        const size = Number(el.size) > 1;
        const roles = {
          button: tag === 'button' || (tag === 'input' && ['button', 'submit', 'reset', 'image'].includes(type)) || tag === 'summary',
          link: ['a', 'area'].includes(tag) && (el.hasAttribute?.('href') || el.href !== undefined),
          textbox: (tag === 'input' && ['', 'text', 'email', 'search', 'url', 'tel', 'password'].includes(type)) || tag === 'textarea' || el.isContentEditable === true || ['', 'true'].includes(el.getAttribute?.('contenteditable')),
          searchbox: tag === 'input' && type === 'search', combobox: tag === 'select' && !el.multiple && !size,
          listbox: tag === 'select' && (Boolean(el.multiple) || size), checkbox: tag === 'input' && type === 'checkbox',
          radio: tag === 'input' && type === 'radio', option: tag === 'option', heading: /^h[1-6]$/.test(tag),
          spinbutton: tag === 'input' && type === 'number', slider: tag === 'input' && type === 'range', img: tag === 'img',
          listitem: tag === 'li', list: ['ul', 'ol'].includes(tag), table: tag === 'table', row: tag === 'tr',
          cell: tag === 'td', columnheader: tag === 'th', dialog: tag === 'dialog', navigation: tag === 'nav',
          main: tag === 'main', banner: tag === 'header', contentinfo: tag === 'footer',
        };
        return Object.hasOwn(roles, targetRole) && Boolean(roles[targetRole]);
      };
      const accName = (el, scope) => {
        const aria = el.getAttribute?.('aria-label');
        if (aria && norm(aria)) return norm(aria);
        const lby = el.getAttribute?.('aria-labelledby');
        if (lby) {
          const s = (typeof el.getRootNode === 'function' ? el.getRootNode() : null) || scope || document;
          const txt = norm(String(lby).trim().split(/\s+/).map((id) => {
            const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : String(id).replace(/["\\]/g, '\\$&');
            const n = s?.getElementById?.(id) || s?.querySelector?.(`#${esc}`) || document.getElementById?.(id);
            return n ? (n.innerText ?? n.textContent ?? '') : '';
          }).filter(Boolean).join(' '));
          if (txt) return txt;
        }
        if (el.labels?.length) {
          const lbl = norm(Array.from(el.labels).map((l) => l.innerText ?? l.textContent ?? '').join(' '));
          if (lbl) return lbl;
        }
        const wrapLbl = typeof el.closest === 'function' ? el.closest('label') : null;
        if (wrapLbl) {
          const lbl = norm(wrapLbl.innerText ?? wrapLbl.textContent ?? '');
          if (lbl) return lbl;
        }
        if (el.id) {
          const s = (typeof el.getRootNode === 'function' ? el.getRootNode() : null) || scope || document;
          const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(el.id) : String(el.id).replace(/["\\]/g, '\\$&');
          let lblEl = null;
          try { lblEl = s?.querySelector?.(`label[for="${esc}"]`) || document.querySelector?.(`label[for="${esc}"]`); } catch {}
          if (lblEl) {
            const lbl = norm(lblEl.innerText ?? lblEl.textContent ?? '');
            if (lbl) return lbl;
          }
        }
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
        if (tag === 'input' && (type === 'button' || type === 'submit' || type === 'reset')) {
          const v = norm(el.value ?? el.getAttribute?.('value'));
          if (v) return v;
        }
        if ((tag === 'img' || (tag === 'input' && type === 'image')) && el.getAttribute?.('alt')) return norm(el.getAttribute('alt'));
        if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
          const txt = norm(el.innerText ?? el.textContent);
          if (txt) return txt;
        }
        const ph = el.getAttribute?.('placeholder') ?? el.placeholder;
        if (ph && norm(ph)) return norm(ph);
        const title = el.getAttribute?.('title') ?? el.title;
        if (title && norm(title)) return norm(title);
        if (tag === 'input' || tag === 'textarea') {
          const v = norm(el.value ?? el.getAttribute?.('value'));
          if (v) return v;
        }
        return '';
      };
      const matchEl = (el, scope) => {
        if (!matchRole(el)) return false;
        if (targetName === null) return true;
        const n = accName(el, scope);
        return nameOp === '*=' ? n.includes(targetName) : n === targetName;
      };
      const scanScope = (scope, q) => {
        if (scope?.nodeType === 1 && matchEl(scope, scope)) return scope;
        const els = typeof scope?.querySelectorAll === 'function' ? scope.querySelectorAll('*') : [];
        for (let i = 0; i < els.length; i++) {
          if (matchEl(els[i], scope)) return els[i];
          const sr = getShadowRoot(els[i]);
          if (sr) q.push(sr);
        }
        return null;
      };
      const queue = [];
      const rootSr = getShadowRoot(rootNode);
      if (rootSr) queue.push(rootSr);
      const directHit = scanScope(rootNode, queue);
      if (directHit) return directHit;
      for (let i = 0; i < queue.length; i++) {
        const hit = scanScope(queue[i], queue);
        if (hit) return hit;
      }
      return null;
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
    if (args.url_includes && location.href.includes(args.url_includes)) return { matched: 'url_includes' };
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


export function pageScrollMetrics() {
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

export function pageScrollByDelta(deltaY, steps = 1, intervalMs = 35) {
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
  const yieldFrame = () => new Promise((resolve) => {
    if (typeof MessageChannel === 'function') {
      try {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => {
          channel.port1.close();
          channel.port2.close();
          resolve();
        };
        channel.port2.postMessage(0);
        return;
      } catch {}
    }
    Promise.resolve().then(resolve);
  });
  return (async () => {
    let dispatched = 0;
    const backgroundFastYield = document.hidden === true && intervalMs < 500;
    for (let i = 0; i < steps; i += 1) {
      const stepDelta = i === steps - 1 ? deltaY - dispatched : deltaY / steps;
      dispatched += stepDelta;
      applyStep(stepDelta);
      if (i < steps - 1) {
        if (backgroundFastYield) await yieldFrame();
        else if (intervalMs > 0) await new Promise((r) => setTimeout(r, intervalMs));
      }
    }
    if (backgroundFastYield) await yieldFrame();
    else await new Promise((r) => setTimeout(r, 60));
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

export function pageVerifyContentEditable(selector, expectedValue, before) {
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
  const findDeepLocal = (rootNode, sel) => {
    if (!rootNode || !sel) return null;
    if (sel.includes('>>>')) {
      const parts = sel.split('>>>').map((s) => s.trim()).filter(Boolean);
      let cur = rootNode;
      for (const part of parts) {
        cur = findDeepLocal(getShadowRoot(cur) || cur, part);
        if (!cur) return null;
      }
      return cur;
    }
    const trimmed = String(sel).trim();
    const hasText = /^(.+?):has-text\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')\s*\)$/i.exec(trimmed);
    if (hasText || trimmed.startsWith('text=')) {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const base = hasText ? hasText[1].trim() : '*';
      const needle = norm(hasText ? (hasText[2] ?? hasText[3]).replace(/\\(["'\\])/g, '$1')
        : trimmed.slice(5).trim().replace(/^(["'])(.*)\1$/, '$2'));
      if (!needle) return null;
      let first = null, best = null, bestLength = Infinity;
      const scopes = [rootNode];
      const rootShadow = getShadowRoot(rootNode);
      if (rootShadow) scopes.push(rootShadow);
      for (const scope of scopes) {
        let candidates;
        try { candidates = scope.querySelectorAll(base); } catch { return null; }
        for (const el of candidates) {
          if (/^(SCRIPT|STYLE|NOSCRIPT|HEAD|HTML|BODY)$/.test(el.tagName) || el.closest?.('[data-tabbeam-ui]')) continue;
          const text = norm(el.innerText || el.textContent);
          if (!text.includes(needle)) continue;
          first ||= el;
          const rect = el.getBoundingClientRect?.();
          const style = (el.ownerDocument?.defaultView || window).getComputedStyle?.(el);
          if (!rect?.width || !rect.height || style?.display === 'none' || style?.visibility === 'hidden' || Number(style?.opacity) === 0) continue;
          if (hasText) return el;
          if (text === needle && el.matches?.('button,a[href],label,summary,textarea,select,[role="button"],[role="link"],[contenteditable]')) return el;
          if (text.length < bestLength || (text.length === bestLength && best?.contains?.(el))) {
            best = el;
            bestLength = text.length;
          }
        }
        for (const el of base === '*' ? candidates : scope.querySelectorAll('*')) {
          const shadow = getShadowRoot(el);
          if (shadow) scopes.push(shadow);
        }
      }
      return best || first;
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
    : (typeof findDeep === 'function' ? findDeep(document, selector) : findDeepLocal(document, selector));
  if (!el || !el.isConnected) return { ok: false, success: false, error: `Element detached after fill: ${selector}` };
  const normFill = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
  const expected = normFill(expectedValue);
  const actual = normFill(el.innerText ?? el.textContent ?? '');
  if (expected ? !actual.includes(expected) || actual === before : actual !== '') {
    return { ok: false, success: false, error: 'fill_verify_failed', actual_preview: actual.slice(0, 160) };
  }
  return { ok: true, success: true, tag: el.tagName.toLowerCase(), mode: 'contenteditable', verified: true };
}

export function pageScrollUntil(opts = {}) {
  const untilSelector = typeof opts?.until_selector === 'string' ? opts.until_selector.trim() : '';
  const untilText = typeof opts?.until_text === 'string' ? opts.until_text : '';
  const containerSelector = typeof opts?.selector === 'string' ? opts.selector.trim() : '';
  const rawMax = Number(opts?.max_scrolls);
  const maxScrolls = Math.min(30, Math.max(1, Number.isFinite(rawMax) ? Math.round(rawMax) : 10));
  const rawInterval = Number(opts?.interval_ms);
  const intervalMs = Math.min(1000, Math.max(0, Number.isFinite(rawInterval) ? Math.round(rawInterval) : 150));
  const stallGraceMs = Math.min(1500, Math.max(0, Number(opts?.stall_grace_ms ?? 1000) || 0));
  const to = typeof opts?.to === 'string' ? opts.to.trim() : '';
  const rawDelta = opts?.delta_y !== undefined && opts?.delta_y !== null ? Number(opts.delta_y) : null;
  const deltaY = Number.isFinite(rawDelta) ? rawDelta : 600;
  const yieldMacrotask = () => new Promise((resolve) => {
    if (typeof MessageChannel === 'function') {
      try {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => {
          channel.port1.close();
          channel.port2.close();
          resolve();
        };
        channel.port2.postMessage(0);
        return;
      } catch {}
    }
    Promise.resolve().then(resolve);
  });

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
    const trimmed = String(sel).trim();
    const roleMatch = /^(?:role=|loc=role:)([a-z0-9_-]+)(?:\[\s*name\s*(\*?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]]*))\s*\])?$/i.exec(trimmed);
    if (roleMatch) {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const targetRole = roleMatch[1].toLowerCase();
      const nameOp = roleMatch[2] || null;
      const rawName = roleMatch[3] ?? roleMatch[4] ?? roleMatch[5];
      const targetName = rawName !== undefined ? norm(rawName) : null;
      const matchRole = (el) => {
        if (!el || el.nodeType !== 1 || el.closest?.('[data-tabbeam-ui]')) return false;
        const exp = String(el.getAttribute?.('role') || '').trim().toLowerCase().split(/\s+/)[0];
        if (exp) return exp === targetRole;
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
        const size = Number(el.size) > 1;
        const roles = {
          button: tag === 'button' || (tag === 'input' && ['button', 'submit', 'reset', 'image'].includes(type)) || tag === 'summary',
          link: ['a', 'area'].includes(tag) && (el.hasAttribute?.('href') || el.href !== undefined),
          textbox: (tag === 'input' && ['', 'text', 'email', 'search', 'url', 'tel', 'password'].includes(type)) || tag === 'textarea' || el.isContentEditable === true || ['', 'true'].includes(el.getAttribute?.('contenteditable')),
          searchbox: tag === 'input' && type === 'search', combobox: tag === 'select' && !el.multiple && !size,
          listbox: tag === 'select' && (Boolean(el.multiple) || size), checkbox: tag === 'input' && type === 'checkbox',
          radio: tag === 'input' && type === 'radio', option: tag === 'option', heading: /^h[1-6]$/.test(tag),
          spinbutton: tag === 'input' && type === 'number', slider: tag === 'input' && type === 'range', img: tag === 'img',
          listitem: tag === 'li', list: ['ul', 'ol'].includes(tag), table: tag === 'table', row: tag === 'tr',
          cell: tag === 'td', columnheader: tag === 'th', dialog: tag === 'dialog', navigation: tag === 'nav',
          main: tag === 'main', banner: tag === 'header', contentinfo: tag === 'footer',
        };
        return Object.hasOwn(roles, targetRole) && Boolean(roles[targetRole]);
      };
      const accName = (el, scope) => {
        const aria = el.getAttribute?.('aria-label');
        if (aria && norm(aria)) return norm(aria);
        const lby = el.getAttribute?.('aria-labelledby');
        if (lby) {
          const s = (typeof el.getRootNode === 'function' ? el.getRootNode() : null) || scope || document;
          const txt = norm(String(lby).trim().split(/\s+/).map((id) => {
            const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : String(id).replace(/["\\]/g, '\\$&');
            const n = s?.getElementById?.(id) || s?.querySelector?.(`#${esc}`) || document.getElementById?.(id);
            return n ? (n.innerText ?? n.textContent ?? '') : '';
          }).filter(Boolean).join(' '));
          if (txt) return txt;
        }
        if (el.labels?.length) {
          const lbl = norm(Array.from(el.labels).map((l) => l.innerText ?? l.textContent ?? '').join(' '));
          if (lbl) return lbl;
        }
        const wrapLbl = typeof el.closest === 'function' ? el.closest('label') : null;
        if (wrapLbl) {
          const lbl = norm(wrapLbl.innerText ?? wrapLbl.textContent ?? '');
          if (lbl) return lbl;
        }
        if (el.id) {
          const s = (typeof el.getRootNode === 'function' ? el.getRootNode() : null) || scope || document;
          const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(el.id) : String(el.id).replace(/["\\]/g, '\\$&');
          let lblEl = null;
          try { lblEl = s?.querySelector?.(`label[for="${esc}"]`) || document.querySelector?.(`label[for="${esc}"]`); } catch {}
          if (lblEl) {
            const lbl = norm(lblEl.innerText ?? lblEl.textContent ?? '');
            if (lbl) return lbl;
          }
        }
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
        if (tag === 'input' && (type === 'button' || type === 'submit' || type === 'reset')) {
          const v = norm(el.value ?? el.getAttribute?.('value'));
          if (v) return v;
        }
        if ((tag === 'img' || (tag === 'input' && type === 'image')) && el.getAttribute?.('alt')) return norm(el.getAttribute('alt'));
        if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
          const txt = norm(el.innerText ?? el.textContent);
          if (txt) return txt;
        }
        const ph = el.getAttribute?.('placeholder') ?? el.placeholder;
        if (ph && norm(ph)) return norm(ph);
        const title = el.getAttribute?.('title') ?? el.title;
        if (title && norm(title)) return norm(title);
        if (tag === 'input' || tag === 'textarea') {
          const v = norm(el.value ?? el.getAttribute?.('value'));
          if (v) return v;
        }
        return '';
      };
      const matchEl = (el, scope) => {
        if (!matchRole(el)) return false;
        if (targetName === null) return true;
        const n = accName(el, scope);
        return nameOp === '*=' ? n.includes(targetName) : n === targetName;
      };
      const scanScope = (scope, q) => {
        if (scope?.nodeType === 1 && matchEl(scope, scope)) return scope;
        const els = typeof scope?.querySelectorAll === 'function' ? scope.querySelectorAll('*') : [];
        for (let i = 0; i < els.length; i++) {
          if (matchEl(els[i], scope)) return els[i];
          const sr = getShadowRoot(els[i]);
          if (sr) q.push(sr);
        }
        return null;
      };
      const queue = [];
      const rootSr = getShadowRoot(rootNode);
      if (rootSr) queue.push(rootSr);
      const directHit = scanScope(rootNode, queue);
      if (directHit) return directHit;
      for (let i = 0; i < queue.length; i++) {
        const hit = scanScope(queue[i], queue);
        if (hit) return hit;
      }
      return null;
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
  const explicitContainer = containerSelector
    ? (containerSelector.startsWith('@e') ? window.__tabbeamRefs?.get(containerSelector) : findDeep(document, containerSelector))
    : null;
  const findScrollable = () => {
    if (explicitContainer) return explicitContainer;
    const docEl = document.scrollingElement || document.documentElement;
    if (docEl && docEl.scrollHeight > (window.innerHeight || 0) + 1) return null;
    let best = null;
    let bestSpan = 0;
    const nodes = typeof document.querySelectorAll === 'function' ? document.querySelectorAll('*') : [];
    for (const el of nodes) {
      if (el.scrollHeight <= el.clientHeight + 1 || el.clientHeight < 60) continue;
      const st = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(el) : null;
      if (!st || !/(auto|scroll|overlay)/.test(st.overflowY)) continue;
      const span = el.scrollHeight - el.clientHeight;
      if (span > bestSpan) {
        bestSpan = span;
        best = el;
      }
    }
    return best;
  };
  const matches = () => {
    if (untilSelector) {
      const el = untilSelector.startsWith('@e') ? window.__tabbeamRefs?.get(untilSelector) : findDeep(document, untilSelector);
      if (!el || el.isConnected === false) return false;
    }
    if (untilText) {
      const bodyText = String(document.body?.innerText ?? document.body?.textContent ?? '');
      if (!bodyText.includes(untilText)) return false;
    }
    return Boolean(untilSelector || untilText);
  };
  const readPosAndHeight = () => {
    const container = findScrollable();
    const docEl = document.scrollingElement || document.documentElement || {};
    const top = container ? Number(container.scrollTop || 0) : Number(window.scrollY || docEl.scrollTop || 0);
    const height = container ? Number(container.scrollHeight || 0) : Number(docEl.scrollHeight || 0);
    return { top, height };
  };
  const readMetrics = () => {
    const container = findScrollable();
    const docEl = document.scrollingElement || document.documentElement || {};
    const scrollY = Math.round(container ? container.scrollTop : (window.scrollY || docEl.scrollTop || 0));
    const maxScrollY = container
      ? Math.max(0, Math.round(container.scrollHeight - container.clientHeight))
      : Math.max(0, Math.round((docEl.scrollHeight || 0) - (window.innerHeight || 0)));
    const scrollPercent = maxScrollY > 0 ? Number(((scrollY / maxScrollY) * 100).toFixed(2)) : 0;
    const contentHeight = Math.round(container ? container.scrollHeight : (docEl.scrollHeight || 0));
    return { scrollY, maxScrollY, scrollPercent, contentHeight };
  };
  const waitForProgress = (before) => {
    const container = findScrollable();
    const viewport = container ? container.clientHeight : window.innerHeight;
    const towardTop = to === 'top' || (to !== 'bottom' && deltaY < 0);
    const atEdge = towardTop ? before.top <= 1 : before.top + viewport >= before.height - 1;
    if (!atEdge) return 'stalled';
    const root = container || document.body || document.documentElement;
    if (!root || typeof MutationObserver !== 'function') return 'stalled';
    let observer;
    let timer;
    return new Promise((resolve, reject) => {
      const check = (expired) => {
        try {
          if (matches()) return resolve('matched');
          const current = readPosAndHeight();
          if (current.height !== before.height || current.top !== before.top) return resolve('progress');
          if (expired) resolve('stalled');
        } catch (error) {
          reject(error);
        }
      };
      observer = new MutationObserver(() => check(false));
      observer.observe(root, { childList: true, subtree: true, attributes: true, characterData: true });
      timer = setTimeout(() => check(true), stallGraceMs);
    }).finally(() => {
      clearTimeout(timer);
      observer?.disconnect();
    });
  };
  const stepScroll = () => {
    const container = findScrollable();
    const docEl = document.scrollingElement || document.documentElement || {};
    const curY = container ? container.scrollTop : (window.scrollY || docEl.scrollTop || 0);
    const maxY = container
      ? Math.max(0, Math.round(container.scrollHeight - container.clientHeight))
      : Math.max(0, Math.round((docEl.scrollHeight || 0) - (window.innerHeight || 0)));
    let targetY;
    if (to === 'top') targetY = 0;
    else if (to === 'bottom' || rawDelta === null) targetY = maxY;
    else targetY = Math.max(0, Math.min(maxY, curY + deltaY));
    const scrollEvt = typeof Event === 'function' ? new Event('scroll') : { type: 'scroll' };
    if (container) {
      if (typeof container.scrollTo === 'function') container.scrollTo({ top: targetY, behavior: 'instant' });
      if (Math.abs((container.scrollTop || 0) - targetY) > 2) container.scrollTop = targetY;
      void container.offsetHeight;
      container.dispatchEvent?.(scrollEvt);
    } else {
      if (typeof window.scrollTo === 'function') window.scrollTo({ top: targetY, behavior: 'instant' });
      if (Math.abs((window.scrollY || docEl.scrollTop || 0) - targetY) > 2) docEl.scrollTop = targetY;
      void docEl.offsetHeight;
      window.dispatchEvent?.(scrollEvt);
    }
  };

  return (async () => {
    if (!untilSelector && !untilText) {
      return { ok: false, success: false, matched: false, stalled: false, scrolls: 0, error: 'Specify until_selector or until_text' };
    }
    if (containerSelector && (!explicitContainer || explicitContainer.isConnected === false)) {
      return { ok: false, success: false, matched: false, stalled: false, scrolls: 0, error: `Scroll container not found: ${containerSelector}` };
    }
    if (matches()) {
      return { ok: true, success: true, matched: true, stalled: false, scrolls: 0, ...readMetrics() };
    }
    let unchangedStreak = 0;
    for (let i = 1; i <= maxScrolls; i++) {
      const before = readPosAndHeight();
      stepScroll();
      if (matches()) {
        return { ok: true, success: true, matched: true, stalled: false, scrolls: i, ...readMetrics() };
      }
      if (document.hidden || intervalMs <= 0) {
        await yieldMacrotask();
        if (matches()) {
          return { ok: true, success: true, matched: true, stalled: false, scrolls: i, ...readMetrics() };
        }
      } else {
        const deadline = Date.now() + intervalMs;
        while (Date.now() < deadline) {
          const waitMs = Math.min(40, Math.max(1, deadline - Date.now()));
          await new Promise((r) => setTimeout(r, waitMs));
          if (matches()) {
            return { ok: true, success: true, matched: true, stalled: false, scrolls: i, ...readMetrics() };
          }
        }
      }
      const after = readPosAndHeight();
      if (Math.abs(after.top - before.top) < 1 && Math.abs(after.height - before.height) < 1) {
        unchangedStreak += 1;
      } else {
        unchangedStreak = 0;
      }
      if (unchangedStreak >= 2) {
        if (stallGraceMs > 0 && document.hidden === true) {
          const outcome = await waitForProgress(after);
          if (outcome === 'matched') {
            return { ok: true, success: true, matched: true, stalled: false, scrolls: i, ...readMetrics() };
          }
          if (outcome === 'progress') {
            unchangedStreak = 0;
            continue;
          }
        }
        return {
          ok: false,
          success: false,
          matched: false,
          stalled: true,
          scrolls: i,
          error: 'scroll_until_not_found',
          ...readMetrics(),
        };
      }
    }
    return {
      ok: false,
      success: false,
      matched: false,
      stalled: false,
      scrolls: maxScrolls,
      error: 'scroll_until_not_found',
      ...readMetrics(),
    };
  })();
}

export function pageScrollToTarget(to) {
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
    const trimmed = String(sel).trim();
    const roleMatch = /^(?:role=|loc=role:)([a-z0-9_-]+)(?:\[\s*name\s*(\*?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]]*))\s*\])?$/i.exec(trimmed);
    if (roleMatch) {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const targetRole = roleMatch[1].toLowerCase();
      const nameOp = roleMatch[2] || null;
      const rawName = roleMatch[3] ?? roleMatch[4] ?? roleMatch[5];
      const targetName = rawName !== undefined ? norm(rawName) : null;
      const matchRole = (el) => {
        if (!el || el.nodeType !== 1 || el.closest?.('[data-tabbeam-ui]')) return false;
        const exp = String(el.getAttribute?.('role') || '').trim().toLowerCase().split(/\s+/)[0];
        if (exp) return exp === targetRole;
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
        if (targetRole === 'button') return tag === 'button' || (tag === 'input' && (type === 'button' || type === 'submit' || type === 'reset' || type === 'image')) || tag === 'summary';
        if (targetRole === 'link') return (tag === 'a' || tag === 'area') && (el.hasAttribute?.('href') || el.href !== undefined);
        if (targetRole === 'textbox') return (tag === 'input' && (!type || type === 'text' || type === 'email' || type === 'search' || type === 'url' || type === 'tel' || type === 'password')) || tag === 'textarea' || el.isContentEditable === true || el.getAttribute?.('contenteditable') === '' || el.getAttribute?.('contenteditable') === 'true';
        if (targetRole === 'searchbox') return tag === 'input' && type === 'search';
        if (targetRole === 'combobox') return tag === 'select' && !el.multiple && !(Number(el.size) > 1);
        if (targetRole === 'listbox') return tag === 'select' && (Boolean(el.multiple) || Number(el.size) > 1);
        if (targetRole === 'checkbox') return tag === 'input' && type === 'checkbox';
        if (targetRole === 'radio') return tag === 'input' && type === 'radio';
        if (targetRole === 'option') return tag === 'option';
        if (targetRole === 'heading') return /^h[1-6]$/.test(tag);
        if (targetRole === 'spinbutton') return tag === 'input' && type === 'number';
        if (targetRole === 'slider') return tag === 'input' && type === 'range';
        if (targetRole === 'img') return tag === 'img';
        if (targetRole === 'listitem') return tag === 'li';
        if (targetRole === 'list') return tag === 'ul' || tag === 'ol';
        if (targetRole === 'table') return tag === 'table';
        if (targetRole === 'row') return tag === 'tr';
        if (targetRole === 'cell') return tag === 'td';
        if (targetRole === 'columnheader') return tag === 'th';
        if (targetRole === 'dialog') return tag === 'dialog';
        if (targetRole === 'navigation') return tag === 'nav';
        if (targetRole === 'main') return tag === 'main';
        if (targetRole === 'banner') return tag === 'header';
        if (targetRole === 'contentinfo') return tag === 'footer';
        return false;
      };
      const accName = (el, scope) => {
        const aria = el.getAttribute?.('aria-label');
        if (aria && norm(aria)) return norm(aria);
        const lby = el.getAttribute?.('aria-labelledby');
        if (lby) {
          const s = (typeof el.getRootNode === 'function' ? el.getRootNode() : null) || scope || document;
          const txt = norm(String(lby).trim().split(/\s+/).map((id) => {
            const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : String(id).replace(/["\\]/g, '\\$&');
            const n = s?.getElementById?.(id) || s?.querySelector?.(`#${esc}`) || document.getElementById?.(id);
            return n ? (n.innerText ?? n.textContent ?? '') : '';
          }).filter(Boolean).join(' '));
          if (txt) return txt;
        }
        if (el.labels?.length) {
          const lbl = norm(Array.from(el.labels).map((l) => l.innerText ?? l.textContent ?? '').join(' '));
          if (lbl) return lbl;
        }
        const wrapLbl = typeof el.closest === 'function' ? el.closest('label') : null;
        if (wrapLbl) {
          const lbl = norm(wrapLbl.innerText ?? wrapLbl.textContent ?? '');
          if (lbl) return lbl;
        }
        if (el.id) {
          const s = (typeof el.getRootNode === 'function' ? el.getRootNode() : null) || scope || document;
          const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(el.id) : String(el.id).replace(/["\\]/g, '\\$&');
          let lblEl = null;
          try { lblEl = s?.querySelector?.(`label[for="${esc}"]`) || document.querySelector?.(`label[for="${esc}"]`); } catch {}
          if (lblEl) {
            const lbl = norm(lblEl.innerText ?? lblEl.textContent ?? '');
            if (lbl) return lbl;
          }
        }
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
        if (tag === 'input' && (type === 'button' || type === 'submit' || type === 'reset')) {
          const v = norm(el.value ?? el.getAttribute?.('value'));
          if (v) return v;
        }
        if ((tag === 'img' || (tag === 'input' && type === 'image')) && el.getAttribute?.('alt')) return norm(el.getAttribute('alt'));
        if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
          const txt = norm(el.innerText ?? el.textContent);
          if (txt) return txt;
        }
        const ph = el.getAttribute?.('placeholder') ?? el.placeholder;
        if (ph && norm(ph)) return norm(ph);
        const title = el.getAttribute?.('title') ?? el.title;
        if (title && norm(title)) return norm(title);
        if (tag === 'input' || tag === 'textarea') {
          const v = norm(el.value ?? el.getAttribute?.('value'));
          if (v) return v;
        }
        return '';
      };
      const matchEl = (el, scope) => {
        if (!matchRole(el)) return false;
        if (targetName === null) return true;
        const n = accName(el, scope);
        return nameOp === '*=' ? n.includes(targetName) : n === targetName;
      };
      const scanScope = (scope, q) => {
        if (scope?.nodeType === 1 && matchEl(scope, scope)) return scope;
        const els = typeof scope?.querySelectorAll === 'function' ? scope.querySelectorAll('*') : [];
        for (let i = 0; i < els.length; i++) {
          if (matchEl(els[i], scope)) return els[i];
          const sr = getShadowRoot(els[i]);
          if (sr) q.push(sr);
        }
        return null;
      };
      const queue = [];
      const rootSr = getShadowRoot(rootNode);
      if (rootSr) queue.push(rootSr);
      const directHit = scanScope(rootNode, queue);
      if (directHit) return directHit;
      for (let i = 0; i < queue.length; i++) {
        const hit = scanScope(queue[i], queue);
        if (hit) return hit;
      }
      return null;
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
  const yieldMacrotask = () => new Promise((resolve) => {
    if (typeof MessageChannel === 'function') {
      try {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => {
          channel.port1.close();
          channel.port2.close();
          resolve();
        };
        channel.port2.postMessage(0);
        return;
      } catch {}
    }
    Promise.resolve().then(resolve);
  });

  if (document.hidden) {
    // Background tabs throttle requestAnimationFrame/smooth-scroll animations; jump immediately
    // and dispatch scroll so lazy-load listeners run even while hidden.
    jumpInstant();
    return yieldMacrotask().then(readResult);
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



export function pageCheckWaitOnce(args) {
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
    const trimmed = String(sel).trim();
    const hasText = /^(.+?):has-text\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')\s*\)$/i.exec(trimmed);
    if (hasText || trimmed.startsWith('text=')) {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const base = hasText ? hasText[1].trim() : '*';
      const needle = norm(hasText ? (hasText[2] ?? hasText[3]).replace(/\\(["'\\])/g, '$1')
        : trimmed.slice(5).trim().replace(/^(["'])(.*)\1$/, '$2'));
      if (!needle) return null;
      let first = null, best = null, bestLength = Infinity;
      const scopes = [rootNode];
      const rootShadow = getShadowRoot(rootNode);
      if (rootShadow) scopes.push(rootShadow);
      for (const scope of scopes) {
        let candidates;
        try { candidates = scope.querySelectorAll(base); } catch { return null; }
        for (const el of candidates) {
          if (/^(SCRIPT|STYLE|NOSCRIPT|HEAD|HTML|BODY)$/.test(el.tagName) || el.closest?.('[data-tabbeam-ui]')) continue;
          const text = norm(el.innerText || el.textContent);
          if (!text.includes(needle)) continue;
          first ||= el;
          const rect = el.getBoundingClientRect?.();
          const style = (el.ownerDocument?.defaultView || window).getComputedStyle?.(el);
          if (!rect?.width || !rect.height || style?.display === 'none' || style?.visibility === 'hidden' || Number(style?.opacity) === 0) continue;
          if (hasText) return el;
          if (text === needle && el.matches?.('button,a[href],label,summary,textarea,select,[role="button"],[role="link"],[contenteditable]')) return el;
          if (text.length < bestLength || (text.length === bestLength && best?.contains?.(el))) {
            best = el;
            bestLength = text.length;
          }
        }
        for (const el of base === '*' ? candidates : scope.querySelectorAll('*')) {
          const shadow = getShadowRoot(el);
          if (shadow) scopes.push(shadow);
        }
      }
      return best || first;
    }
    const roleMatch = /^(?:role=|loc=role:)([a-z0-9_-]+)(?:\[\s*name\s*(\*?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]]*))\s*\])?$/i.exec(trimmed);
    if (roleMatch) {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const targetRole = roleMatch[1].toLowerCase();
      const nameOp = roleMatch[2] || null;
      const rawName = roleMatch[3] ?? roleMatch[4] ?? roleMatch[5];
      const targetName = rawName !== undefined ? norm(rawName) : null;
      const matchRole = (el) => {
        if (!el || el.nodeType !== 1 || el.closest?.('[data-tabbeam-ui]')) return false;
        const exp = String(el.getAttribute?.('role') || '').trim().toLowerCase().split(/\s+/)[0];
        if (exp) return exp === targetRole;
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
        if (targetRole === 'button') return tag === 'button' || (tag === 'input' && (type === 'button' || type === 'submit' || type === 'reset' || type === 'image')) || tag === 'summary';
        if (targetRole === 'link') return (tag === 'a' || tag === 'area') && (el.hasAttribute?.('href') || el.href !== undefined);
        if (targetRole === 'textbox') return (tag === 'input' && (!type || type === 'text' || type === 'email' || type === 'search' || type === 'url' || type === 'tel' || type === 'password')) || tag === 'textarea' || el.isContentEditable === true || el.getAttribute?.('contenteditable') === '' || el.getAttribute?.('contenteditable') === 'true';
        if (targetRole === 'searchbox') return tag === 'input' && type === 'search';
        if (targetRole === 'combobox') return tag === 'select' && !el.multiple && !(Number(el.size) > 1);
        if (targetRole === 'listbox') return tag === 'select' && (Boolean(el.multiple) || Number(el.size) > 1);
        if (targetRole === 'checkbox') return tag === 'input' && type === 'checkbox';
        if (targetRole === 'radio') return tag === 'input' && type === 'radio';
        if (targetRole === 'option') return tag === 'option';
        if (targetRole === 'heading') return /^h[1-6]$/.test(tag);
        if (targetRole === 'spinbutton') return tag === 'input' && type === 'number';
        if (targetRole === 'slider') return tag === 'input' && type === 'range';
        if (targetRole === 'img') return tag === 'img';
        if (targetRole === 'listitem') return tag === 'li';
        if (targetRole === 'list') return tag === 'ul' || tag === 'ol';
        if (targetRole === 'table') return tag === 'table';
        if (targetRole === 'row') return tag === 'tr';
        if (targetRole === 'cell') return tag === 'td';
        if (targetRole === 'columnheader') return tag === 'th';
        if (targetRole === 'dialog') return tag === 'dialog';
        if (targetRole === 'navigation') return tag === 'nav';
        if (targetRole === 'main') return tag === 'main';
        if (targetRole === 'banner') return tag === 'header';
        if (targetRole === 'contentinfo') return tag === 'footer';
        return false;
      };
      const accName = (el, scope) => {
        const aria = el.getAttribute?.('aria-label');
        if (aria && norm(aria)) return norm(aria);
        const lby = el.getAttribute?.('aria-labelledby');
        if (lby) {
          const s = (typeof el.getRootNode === 'function' ? el.getRootNode() : null) || scope || document;
          const txt = norm(String(lby).trim().split(/\s+/).map((id) => {
            const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : String(id).replace(/["\\]/g, '\\$&');
            const n = s?.getElementById?.(id) || s?.querySelector?.(`#${esc}`) || document.getElementById?.(id);
            return n ? (n.innerText ?? n.textContent ?? '') : '';
          }).filter(Boolean).join(' '));
          if (txt) return txt;
        }
        if (el.labels?.length) {
          const lbl = norm(Array.from(el.labels).map((l) => l.innerText ?? l.textContent ?? '').join(' '));
          if (lbl) return lbl;
        }
        const wrapLbl = typeof el.closest === 'function' ? el.closest('label') : null;
        if (wrapLbl) {
          const lbl = norm(wrapLbl.innerText ?? wrapLbl.textContent ?? '');
          if (lbl) return lbl;
        }
        if (el.id) {
          const s = (typeof el.getRootNode === 'function' ? el.getRootNode() : null) || scope || document;
          const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(el.id) : String(el.id).replace(/["\\]/g, '\\$&');
          let lblEl = null;
          try { lblEl = s?.querySelector?.(`label[for="${esc}"]`) || document.querySelector?.(`label[for="${esc}"]`); } catch {}
          if (lblEl) {
            const lbl = norm(lblEl.innerText ?? lblEl.textContent ?? '');
            if (lbl) return lbl;
          }
        }
        const tag = String(el.tagName || '').toLowerCase();
        const type = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
        if (tag === 'input' && (type === 'button' || type === 'submit' || type === 'reset')) {
          const v = norm(el.value ?? el.getAttribute?.('value'));
          if (v) return v;
        }
        if ((tag === 'img' || (tag === 'input' && type === 'image')) && el.getAttribute?.('alt')) return norm(el.getAttribute('alt'));
        if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
          const txt = norm(el.innerText ?? el.textContent);
          if (txt) return txt;
        }
        const ph = el.getAttribute?.('placeholder') ?? el.placeholder;
        if (ph && norm(ph)) return norm(ph);
        const title = el.getAttribute?.('title') ?? el.title;
        if (title && norm(title)) return norm(title);
        if (tag === 'input' || tag === 'textarea') {
          const v = norm(el.value ?? el.getAttribute?.('value'));
          if (v) return v;
        }
        return '';
      };
      const matchEl = (el, scope) => {
        if (!matchRole(el)) return false;
        if (targetName === null) return true;
        const n = accName(el, scope);
        return nameOp === '*=' ? n.includes(targetName) : n === targetName;
      };
      const scanScope = (scope, q) => {
        if (scope?.nodeType === 1 && matchEl(scope, scope)) return scope;
        const els = typeof scope?.querySelectorAll === 'function' ? scope.querySelectorAll('*') : [];
        for (let i = 0; i < els.length; i++) {
          if (matchEl(els[i], scope)) return els[i];
          const sr = getShadowRoot(els[i]);
          if (sr) q.push(sr);
        }
        return null;
      };
      const queue = [];
      const rootSr = getShadowRoot(rootNode);
      if (rootSr) queue.push(rootSr);
      const directHit = scanScope(rootNode, queue);
      if (directHit) return directHit;
      for (let i = 0; i < queue.length; i++) {
        const hit = scanScope(queue[i], queue);
        if (hit) return hit;
      }
      return null;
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

  if (args.url_includes && location.href.includes(args.url_includes)) return { matched: 'url_includes' };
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


export function pageEval(codeStr) {
  if (typeof codeStr !== 'string' || !codeStr.trim()) {
    return { ok: false, error: 'evaluate code must be a non-empty string' };
  }
  const isCsp = (e) => e instanceof EvalError || /unsafe-eval|Content Security Policy|TrustedScript|Trusted Type/i.test(e?.message || '');
  const fail = (e) => ({ ok: false, error: e?.message || String(e) });
  // This is the page-facing evaluate capability. The daemon checks the paired
  // session, verified tab origin, action policy, and capability before dispatch.
  // Compile first, execute exactly once: a runtime error must never trigger a second run.
  // Keep both forms because evaluate supports expression results and statements.
  const Constructor = /\bawait\b/.test(codeStr) ? (async () => {}).constructor : Function;
  const expression = `return (${codeStr.replace(/;\s*$/, '')}\n)`;
  let fn;
  try {
    fn = new Constructor(expression);
  } catch (error) {
    if (isCsp(error)) return { ok: false, cspBlocked: true, error: error.message };
    if (!(error instanceof SyntaxError)) return fail(error);
    try {
      fn = new Constructor(codeStr);
    } catch (bodyError) {
      return isCsp(bodyError) ? { ok: false, cspBlocked: true, error: bodyError.message } : fail(bodyError);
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

export async function pageFetchWithCookies(opts = {}) {
  const url = String(opts.url || '');
  const method = String(opts.method || 'GET').toUpperCase();
  const headers = opts.headers && typeof opts.headers === 'object' ? opts.headers : {};
  const timeoutMs = Math.min(60000, Math.max(200, Number(opts.timeoutMs) || 15000));
  const maxChars = Math.min(60000, Math.max(100, Number(opts.maxChars) || 20000));
  const fetchFn = (typeof window !== 'undefined' && typeof window.fetch === 'function')
    ? window.fetch.bind(window)
    : globalThis.fetch;
  if (typeof fetchFn !== 'function') throw new Error('window.fetch unavailable');

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer = null;
  let timedOut = false;
  const init = {
    method,
    headers,
    credentials: opts.credentials || 'same-origin',
  };
  if (opts.body !== undefined && opts.body !== null && method !== 'GET' && method !== 'HEAD') {
    init.body = opts.body;
  }
  if (controller) init.signal = controller.signal;

  const raceTimeout = (promise) => {
    if (!controller) return promise;
    return Promise.race([
      promise,
      new Promise((_, reject) => {
        if (!timer) {
          timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
            reject(new Error(`fetch_with_cookies timed out after ${timeoutMs}ms`));
          }, timeoutMs);
        }
      }),
    ]);
  };

  try {
    const resp = await raceTimeout(fetchFn(url, init));
    const contentType = resp.headers?.get?.('content-type') || '';
    const rawText = await raceTimeout(resp.text());
    const base = {
      ok: Boolean(resp.ok),
      status: resp.status,
      statusText: resp.statusText || '',
      url: resp.url || url,
      contentType,
    };
    const trimmed = rawText.trim();
    if (trimmed.length > 0 && (/json/i.test(contentType) || /^[\[{]/.test(trimmed))) {
      try {
        const parsedJson = JSON.parse(rawText);
        const jsonStr = JSON.stringify(parsedJson);
        if (jsonStr.length <= maxChars) {
          return { ...base, json: parsedJson, truncated: false };
        }
        return { ...base, text: rawText.slice(0, maxChars), truncated: true };
      } catch {}
    }
    const truncated = rawText.length > maxChars;
    return {
      ...base,
      text: truncated ? rawText.slice(0, maxChars) : rawText,
      truncated,
    };
  } catch (err) {
    if (timedOut || err?.name === 'AbortError') {
      throw new Error(`fetch_with_cookies timed out after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
