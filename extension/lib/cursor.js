export function pageRenderAiCursor(opts) {
  if (typeof document === 'undefined' || document.hidden) return { skipped: 'hidden' };
  const key = String(opts?.id || 'default');
  const palette = ['#1d4ed8', '#0f766e', '#0e7490', '#be185d', '#6d28d9', '#b45309', '#047857', '#3730a3'];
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
    svg.setAttribute('width', '20');
    svg.setAttribute('height', '20');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.style.display = 'block';
    svg.style.filter = 'drop-shadow(0 1.5px 3px rgba(0,0,0,0.28))';
    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', 'M4.6 3.9 C4.2 3.1 4.9 2.4 5.7 2.8 L20.6 9.4 C21.5 9.8 21.4 11.1 20.4 11.3 L13.9 12.9 C13.4 13 13 13.4 12.9 13.9 L11.3 20.4 C11.1 21.4 9.8 21.5 9.4 20.6 Z');
    path.setAttribute('fill', color);
    path.setAttribute('stroke', '#ffffff');
    path.setAttribute('stroke-width', '1.25');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);

    const pill = document.createElement('span');
    pill.style.marginTop = '10px';
    pill.style.opacity = '0';
    pill.style.transition = 'opacity 120ms ease-out';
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
    entry = { root, pill, lastX: tx, lastY: ty, vx: 0, vy: 0, timer: null, fadeAnim: null, color, raf: 0, labelTimer: null, targetBox: null, selection: null };
    window.__tabbeamCursors.set(key, entry);
  }

  const roleLabel = String(opts?.label || key).split(' · ')[0].trim().slice(0, 14);
  entry.pill.textContent = roleLabel || key;
  entry.pill.style.opacity = '0';
  if (entry.labelTimer) clearTimeout(entry.labelTimer);
  entry.labelTimer = setTimeout(() => { entry.pill.style.opacity = '1'; }, 80);
  const prevX = entry.lastX;
  const prevY = entry.lastY;
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  entry.goalX = tx; entry.goalY = ty;
  const raf = window.requestAnimationFrame || ((fn) => setTimeout(fn, 16));
  const cancelRaf = window.cancelAnimationFrame || clearTimeout;
  if (entry.raf) cancelRaf(entry.raf);
  const animate = () => {
    const dx = entry.goalX - entry.lastX; const dy = entry.goalY - entry.lastY;
    if (reduced) { entry.lastX = entry.goalX; entry.lastY = entry.goalY; entry.vx = 0; entry.vy = 0; }
    else { entry.vx += dx * 0.22; entry.vy += dy * 0.22; entry.vx *= 0.68; entry.vy *= 0.68; entry.lastX += entry.vx; entry.lastY += entry.vy; }
    entry.root.style.transform = `translate3d(${entry.lastX}px, ${entry.lastY}px, 0)`;
    if (Math.abs(entry.goalX-entry.lastX)+Math.abs(entry.goalY-entry.lastY) > .5 || Math.abs(entry.vx)+Math.abs(entry.vy) > .5) entry.raf=raf(animate); else entry.raf=0;
  };
  entry.raf=raf(animate);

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
    box.style.pointerEvents = 'none';
    box.style.userSelect = 'none';
    box.style.zIndex = '2147483645';
    mount.appendChild(box);
    if (typeof box.animate === 'function') {
      const bAnim = box.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out', fill: 'forwards' });
      const cleanup = () => box.remove();
      bAnim.oncancel = cleanup;
      setTimeout(() => { const out = box.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, fill: 'forwards' }); out.onfinish = cleanup; out.oncancel = cleanup; }, 900);
    } else {
      setTimeout(() => box.remove(), 420);
    }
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
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(520, now);
          osc.frequency.exponentialRampToValueAtTime(340, now + 0.03);
          gain.gain.setValueAtTime(0.012, now);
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
export const CURSOR_MODULE_VERSION = 2;
export const CURSOR_ATTR = 'data-tabbeam-ui';
