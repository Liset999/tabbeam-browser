export function armMotionProbe(opts) {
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

export function motionProbeResult(id, field) {
  if (field === 'stop_observe') { if (window.__tabbeamMotion?.mode !== 'observe') throw new Error('No active motion observer on this page'); return window.__tabbeamMotion.stop(); }
  if (window.__tabbeamMotion?.id !== id) throw new Error('Motion probe lost its document');
  if (field === 'dispatch_complete') return window.__tabbeamMotion.dispatched();
  if (field === 'start_now') return window.__tabbeamMotion.startNow();
  if (field === 'cancel') return window.__tabbeamMotion.cancel();
  return window.__tabbeamMotion[field];
}
export const MOTION_MODULE_VERSION = 2;
export function clampMotionDuration(value, max = 120000) { return Math.max(0, Math.min(Number(value) || 0, max)); }
