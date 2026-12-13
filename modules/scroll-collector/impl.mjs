function commandRequired(context) {
  if (typeof context?.command !== 'function') {
    throw new Error('scroll-collector requires a controlled command context');
  }
  return context.command;
}

function withTabId(args, tabId) {
  return tabId == null ? args : { ...args, tabId };
}

function commandValue(reply) {
  if (reply?.ok === false) {
    const msg = reply?.error?.message || reply?.error || 'scroll-collector evaluate failed';
    const err = new Error(typeof msg === 'string' ? msg : JSON.stringify(msg));
    if (reply?.error?.code) err.code = reply.error.code;
    throw err;
  }
  return reply?.data?.value ?? reply?.value ?? reply?.data ?? reply;
}

function buildCollectCode({
  selector,
  itemSelector,
  keyAttr,
  includeAttrs,
  maxItems,
  maxScrolls,
  intervalMs,
  deltaY,
}) {
  return `(async () => {
    const containerSel = ${JSON.stringify(selector)};
    const itemSel = ${JSON.stringify(itemSelector)};
    const keyAttr = ${JSON.stringify(keyAttr)};
    const extraAttrs = ${JSON.stringify(includeAttrs)};
    const maxItems = ${JSON.stringify(maxItems)};
    const maxScrolls = ${JSON.stringify(maxScrolls)};
    const waitMs = ${JSON.stringify(intervalMs)};
    const explicitDelta = ${JSON.stringify(deltaY)};

    const getShadow = (el) => {
      if (!el || el.nodeType !== 1) return null;
      if (el.shadowRoot) return el.shadowRoot;
      try {
        if (typeof chrome !== 'undefined' && chrome.dom && typeof chrome.dom.openOrClosedShadowRoot === 'function') {
          return chrome.dom.openOrClosedShadowRoot(el) || null;
        }
      } catch {}
      return null;
    };

    const findContainer = (root, sel) => {
      if (!root || !sel) return null;
      if (typeof root.querySelector === 'function') {
        try {
          const direct = root.querySelector(sel);
          if (direct) return direct;
        } catch {}
      }
      if (typeof root.querySelectorAll !== 'function') return null;
      const queue = [];
      for (const n of root.querySelectorAll('*')) {
        const sr = getShadow(n);
        if (sr) queue.push(sr);
      }
      for (let i = 0; i < queue.length; i += 1) {
        const sr = queue[i];
        try {
          const hit = sr.querySelector(sel);
          if (hit) return hit;
        } catch {}
        for (const n of sr.querySelectorAll('*')) {
          const nested = getShadow(n);
          if (nested) queue.push(nested);
        }
      }
      return null;
    };

    const queryItems = (root, sel) => {
      const results = [];
      const seenEls = new Set();
      const collectFrom = (scope) => {
        if (!scope || typeof scope.querySelectorAll !== 'function') return;
        try {
          for (const el of scope.querySelectorAll(sel)) {
            if (!seenEls.has(el)) {
              seenEls.add(el);
              results.push(el);
            }
          }
        } catch {}
        try {
          for (const node of scope.querySelectorAll('*')) {
            const sr = getShadow(node);
            if (sr) collectFrom(sr);
          }
        } catch {}
      };
      collectFrom(root);
      return results;
    };

    const container = containerSel ? findContainer(document, containerSel) : null;
    if (containerSel && !container) {
      return { items: [], count: 0, scrolls: 0, stalled: true, truncated: false, error: 'container_not_found' };
    }

    const docEl = document.scrollingElement || document.documentElement || document.body || {};
    const seen = new Map();
    let hitMaxItems = false;

    const extractVisible = () => {
      const nodes = queryItems(container || document, itemSel);
      for (const el of nodes) {
        if (!el || el.closest?.('[data-tabbeam-ui]')) continue;
        const rawText = el.innerText ?? el.textContent ?? '';
        const text = String(rawText).replace(/\\s+/g, ' ').trim();
        const directHref = el.getAttribute?.('href');
        const linkHref = directHref || el.querySelector?.('a[href]')?.getAttribute?.('href') || null;
        const keyVal = keyAttr ? el.getAttribute?.(keyAttr) : null;
        const trimmedKeyAttr = keyVal != null ? String(keyVal).trim() : '';
        const key = trimmedKeyAttr || text.toLowerCase() || (linkHref ? String(linkHref) : '');
        if (!key || seen.has(key)) continue;

        if (seen.size >= maxItems) {
          hitMaxItems = true;
          return;
        }

        const attrs = {};
        if (trimmedKeyAttr) attrs[keyAttr] = trimmedKeyAttr;
        for (const attrName of extraAttrs) {
          const v = el.getAttribute?.(attrName);
          if (v != null && v !== '') attrs[attrName] = String(v);
        }

        const record = { key, text };
        if (linkHref) record.href = String(linkHref);
        if (Object.keys(attrs).length > 0) record.attrs = attrs;
        seen.set(key, record);
        if (seen.size >= maxItems) {
          hitMaxItems = true;
        }
      }
    };

    const readMetrics = () => ({
      scrollTop: Math.round(
        container
          ? Number(container.scrollTop || 0)
          : Number((typeof window !== 'undefined' ? window.scrollY : undefined) ?? docEl.scrollTop ?? 0),
      ),
      scrollHeight: Math.round(
        container
          ? Number(container.scrollHeight || 0)
          : Number(docEl.scrollHeight ?? document.body?.scrollHeight ?? 0),
      ),
    });

    const scrollOnce = () => {
      const fallbackView = (container ? container.clientHeight : (typeof window !== 'undefined' ? window.innerHeight : 0)) || docEl.clientHeight || 600;
      const step = explicitDelta !== null ? explicitDelta : Math.max(120, Math.round(fallbackView * 0.85));
      if (container) {
        const desc = Object.getOwnPropertyDescriptor(container, 'scrollTop');
        const canAssignScrollTop = !desc || Boolean(desc.set) || Boolean(desc.writable);
        if (canAssignScrollTop) {
          container.scrollTop = Number(container.scrollTop || 0) + step;
        } else if (typeof container.scrollBy === 'function') {
          container.scrollBy(0, step);
        } else if (typeof container.scrollTo === 'function') {
          container.scrollTo({ top: Number(container.scrollTop || 0) + step, behavior: 'instant' });
        }
        if (typeof container.dispatchEvent === 'function') {
          container.dispatchEvent(typeof Event === 'function' ? new Event('scroll') : { type: 'scroll' });
        }
      } else {
        const curTop = Number((typeof window !== 'undefined' ? window.scrollY : undefined) ?? docEl.scrollTop ?? 0);
        if (typeof window !== 'undefined' && typeof window.scrollBy === 'function') {
          window.scrollBy(0, step);
        } else if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
          window.scrollTo(0, curTop + step);
        } else {
          docEl.scrollTop = curTop + step;
        }
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
          window.dispatchEvent(typeof Event === 'function' ? new Event('scroll') : { type: 'scroll' });
        }
      }
    };

    const flushMacrotask = () => new Promise((resolve) => {
      if (typeof MessageChannel === 'function') {
        try {
          const mc = new MessageChannel();
          mc.port1.onmessage = () => {
            mc.port1.onmessage = null;
            mc.port1.close?.();
            mc.port2.close?.();
            resolve();
          };
          mc.port2.postMessage(null);
          return;
        } catch {}
      }
      Promise.resolve().then(resolve);
    });

    const waitAfterScroll = async () => {
      if (waitMs <= 0) {
        await flushMacrotask();
        return;
      }
      if (typeof document !== 'undefined' && document.hidden === true) {
        await flushMacrotask();
        await flushMacrotask();
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    };

    extractVisible();
    let { scrollTop: prevTop, scrollHeight: prevHeight } = readMetrics();
    let scrolls = 0;
    let stalled = false;
    let unchangedCount = 0;

    for (let i = 0; i < maxScrolls && !hitMaxItems; i += 1) {
      scrollOnce();
      scrolls += 1;
      await waitAfterScroll();
      extractVisible();
      if (hitMaxItems) break;

      const { scrollTop: curTop, scrollHeight: curHeight } = readMetrics();
      if (curTop === prevTop && curHeight === prevHeight) {
        unchangedCount += 1;
        if (unchangedCount >= 2) {
          stalled = true;
          break;
        }
      } else {
        unchangedCount = 0;
      }
      prevTop = curTop;
      prevHeight = curHeight;
    }

    const items = Array.from(seen.values());
    const truncated = Boolean(hitMaxItems || (!stalled && maxScrolls > 0 && scrolls >= maxScrolls));
    return {
      items,
      count: items.length,
      scrolls,
      stalled,
      truncated,
    };
  })()`;
}

/**
 * Scroll a container or document across virtualized renders in a single in-page evaluate loop
 * and return deduplicated list items.
 */
export async function collect_list(args = {}, context = {}) {
  const command = commandRequired(context);
  const selector = typeof args.selector === 'string' && args.selector.trim() ? args.selector.trim() : '';
  const itemSelector = typeof args.item_selector === 'string' && args.item_selector.trim()
    ? args.item_selector.trim()
    : '[role=listitem], li, article, tr';
  const keyAttr = typeof args.key_attr === 'string' && args.key_attr.trim() ? args.key_attr.trim() : '';
  const includeAttrs = Array.isArray(args.include_attrs)
    ? args.include_attrs.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 12)
    : [];
  const rawMaxItems = Number(args.max_items);
  const maxItems = Math.min(1000, Math.max(1, Number.isFinite(rawMaxItems) ? Math.round(rawMaxItems) : 200));
  const rawMaxScrolls = Number(args.max_scrolls);
  const maxScrolls = Math.min(100, Math.max(0, Number.isFinite(rawMaxScrolls) ? Math.round(rawMaxScrolls) : 20));
  const rawInterval = Number(args.interval_ms);
  const intervalMs = Math.min(1500, Math.max(0, Number.isFinite(rawInterval) ? Math.round(rawInterval) : 30));
  const deltaY = Number.isFinite(Number(args.delta_y)) && Number(args.delta_y) !== 0
    ? Math.round(Number(args.delta_y))
    : null;
  const evalTimeoutMs = Math.min(28000, Math.max(15000, maxScrolls * (intervalMs + 50) + 5000));

  const reply = await command(
    'evaluate',
    withTabId({
      timeout_ms: evalTimeoutMs,
      code: buildCollectCode({
        selector,
        itemSelector,
        keyAttr,
        includeAttrs,
        maxItems,
        maxScrolls,
        intervalMs,
        deltaY,
      }),
    }, args.tabId),
    { capability: 'dom' },
  );

  return commandValue(reply) || {
    items: [],
    count: 0,
    scrolls: 0,
    stalled: true,
    truncated: false,
  };
}
