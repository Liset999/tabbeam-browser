function commandRequired(context) {
  if (typeof context?.command !== 'function') throw new Error('easyeda requires a controlled command context');
  return context.command;
}

function commandValue(reply) {
  return reply?.data?.value ?? reply?.value ?? reply?.data ?? reply;
}

function withTabId(args, tabId) {
  return tabId == null ? args : { ...args, tabId };
}

export const FRAME_INSPECTOR = `(() => {
  const countSection = (cache, names) => {
    for (const name of names) {
      const value = cache && (cache[name] ?? cache[name.toLowerCase()] ?? cache[name.toUpperCase()]);
      if (Array.isArray(value)) return value.length;
      if (value && typeof value === 'object') return Object.keys(value).length;
    }
    return 0;
  };
  const countParts = (cache) => {
    const direct = countSection(cache, ['PART', 'PARTS', 'COMPONENT', 'COMPONENTS', 'part', 'parts', 'component', 'components']);
    if (direct > 0) return direct;
    const schlib = cache && (cache.schlib || cache.SCHLIB);
    if (!schlib || typeof schlib !== 'object') return 0;
    return Object.keys(schlib).filter(key => !/^frame_lib_/i.test(key)).length;
  };
  const visible = (element) => {
    try {
      const rect = element.getBoundingClientRect?.();
      const style = getComputedStyle(element);
      return Boolean(rect && rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden');
    } catch { return false; }
  };
  const inspect = (frame) => {
    let sameOrigin = true;
    let contentDocument = null;
    let contentWindow = null;
    try {
      contentDocument = frame.contentDocument;
      contentWindow = frame.contentWindow;
      void contentWindow?.location?.href;
    } catch { sameOrigin = false; }
    if (!sameOrigin || !contentDocument || !contentWindow) return null;
    let cache = null;
    let cacheError = null;
    try {
      const getter = contentWindow.callCommand?.hooks?.gJsonCache;
      if (typeof getter === 'function') cache = getter();
    } catch (error) { cacheError = error?.message || String(error); }
    const summary = {
      parts: countParts(cache),
      wires: countSection(cache, ['WIRE', 'WIRES', 'wire', 'wires']),
      netlabels: countSection(cache, ['NETLABEL', 'NETLABELS', 'NET_LABEL', 'netlabel', 'netlabels', 'net_label']),
      footprints: countSection(cache, ['FOOTPRINT', 'FOOTPRINTS', 'footprint', 'footprints']),
      tracks: countSection(cache, ['TRACK', 'TRACKS', 'track', 'tracks']),
      vias: countSection(cache, ['VIA', 'VIAS', 'via', 'vias']),
    };
    const svg = contentDocument.querySelector?.('svg');
    const svgChildren = svg?.children?.length || 0;
    const bodyTextLength = (contentDocument.body?.innerText || '').trim().length;
    const cacheKeys = cache && typeof cache === 'object' ? Object.keys(cache) : [];
    const emptyFrameCache = !cache || cacheKeys.length === 0 || (
      summary.parts === 0 && summary.footprints === 0 &&
      (bodyTextLength > 0 || svgChildren > 0)
    );
    const domId = frame.id || '';
    return {
      frameId: domId,
      domId,
      document_uuid: domId.startsWith('frame_') ? domId.slice(6) : domId,
      docType: cache?.head?.docType || cache?.HEAD?.docType || frame.getAttribute('c_doctype') || contentDocument.documentElement?.getAttribute?.('c_doctype') || null,
      src: frame.src || '',
      frame_title: contentDocument.title || frame.getAttribute('title') || '',
      tab_title: document.title || '',
      tab_active: document.visibilityState === 'visible',
      visible: visible(frame),
      cache_available: Boolean(cache),
      cache_error: cacheError,
      cache_keys: cacheKeys.slice(0, 40),
      counts: summary,
      body_text_length: bodyTextLength,
      svg_visible: Boolean(svg && visible(svg)),
      svg_children: svgChildren,
      empty_frame_cache: emptyFrameCache,
    };
  };
  return Array.from(document.querySelectorAll('iframe[id^="frame_"]')).map(inspect).filter(Boolean);
})()`;

async function evaluateFrames(args, context) {
  const command = commandRequired(context);
  const reply = await command('evaluate', withTabId({ code: FRAME_INSPECTOR, max_chars: 60000 }, args?.tabId), { capability: 'dom' });
  if (reply?.ok === false) throw new Error(reply?.error?.message || String(reply.error || 'EasyEDA frame inspection failed'));
  const value = commandValue(reply);
  return Array.isArray(value) ? value : [];
}

function classifyValue({ message = '', diagnostics = {}, cloud_comps, parts, footprints, timed_out } = {}) {
  const text = String(message || '');
  const cloud = Number(cloud_comps ?? diagnostics.cloud_comps ?? diagnostics.cloudComps);
  const partCount = Number(parts ?? diagnostics.parts);
  const footprintCount = Number(footprints ?? diagnostics.footprints);
  if (/ratLineMgr\s+is\s+not\s+defined/i.test(text)) {
    return { category: 'site_runtime_error', severity: 'error', recoverable: false, message: text, hint: 'Treat this as an EasyEDA page runtime failure and preserve the page evidence' };
  }
  if (Number.isFinite(cloud) && cloud > 0 && Number.isFinite(partCount) && partCount === 0) {
    return { category: 'empty_frame_cache', severity: 'warning', recoverable: true, message: 'Cloud component data exists while the selected frame cache has zero parts', hint: 'Select the matching document frame and wait for its cache to hydrate' };
  }
  if (/\.find\s+is\s+not\s+a\s+function|shape\s+mismatch|result\s+shape/i.test(text)) {
    return { category: 'api_shape_mismatch', severity: 'warning', recoverable: true, message: text, hint: 'Inspect the returned object shape before calling array methods' };
  }
  if (Number.isFinite(footprintCount) && footprintCount === 0 && Number.isFinite(partCount) && partCount === 0) {
    return { category: 'empty_frame_cache', severity: 'warning', recoverable: true, message: 'The selected frame has no parts or footprints', hint: 'Check for a hidden or stale EasyEDA document frame' };
  }
  if (timed_out === true || /timed out|timeout|not ready/i.test(text)) {
    return { category: 'frame_not_ready', severity: 'warning', recoverable: true, message: text || 'EasyEDA frame did not become ready before the deadline', hint: 'Retry wait_ready with an explicit frame and postcondition' };
  }
  return { category: 'unknown', severity: 'info', recoverable: false, message: text || 'No known EasyEDA failure pattern matched', hint: 'Inspect the returned frame diagnostics' };
}

function matchingFrame(frames, args = {}) {
  const frameId = args.frameId == null ? null : String(args.frameId);
  const uuid = args.document_uuid == null ? null : String(args.document_uuid);
  const title = args.title == null ? null : String(args.title);
  return frames.find((frame) => (
    (!frameId || frame.frameId === frameId) &&
    (!uuid || frame.document_uuid === uuid || frame.frameId.endsWith(uuid)) &&
    (!title || frame.frame_title === title || frame.tab_title === title)
  )) || null;
}

function readyCheck(frame, args = {}) {
  if (!frame) return { ready: false, reasons: ['frame_not_found'] };
  const reasons = [];
  const counts = frame.counts || {};
  for (const key of ['parts', 'wires', 'netlabels', 'footprints', 'tracks', 'vias']) {
    const wanted = Number(args[`min_${key}`]);
    if (Number.isFinite(wanted) && Number(counts[key] || 0) < wanted) reasons.push(`min_${key}`);
  }
  if (args.require_svg === true && !frame.svg_visible) reasons.push('require_svg');
  if (Number.isFinite(Number(args.min_svg_children)) && Number(frame.svg_children || 0) < Number(args.min_svg_children)) reasons.push('min_svg_children');
  if (args.expect_title && frame.frame_title !== String(args.expect_title) && frame.tab_title !== String(args.expect_title)) reasons.push('expect_title');
  const hasThreshold = ['parts', 'wires', 'netlabels', 'footprints', 'tracks', 'vias'].some(key => Number.isFinite(Number(args[`min_${key}`]))) || args.require_svg === true || Number.isFinite(Number(args.min_svg_children)) || Boolean(args.expect_title);
  if (!hasThreshold && frame.empty_frame_cache) reasons.push('empty_frame_cache');
  if (frame.empty_frame_cache && hasThreshold && reasons.length === 0) reasons.push('empty_frame_cache');
  return { ready: reasons.length === 0, reasons };
}

export async function list_frames(args = {}, context = {}) {
  const frames = await evaluateFrames(args, context);
  return { frames, all_frames: frames.length, returned_frames: frames.length };
}

export async function wait_ready(args = {}, context = {}) {
  const command = commandRequired(context);
  const started = Date.now();
  const timeout = Math.min(60000, Math.max(100, Number(args.timeout_ms) || 15000));
  const poll = Math.min(5000, Math.max(50, Number(args.poll_ms) || 300));
  let last = null;
  while (Date.now() - started <= timeout) {
    const frames = await evaluateFrames(args, context);
    last = matchingFrame(frames, args);
    const check = readyCheck(last, args);
    if (check.ready) return { ready: true, elapsed_ms: Date.now() - started, frame: last, diagnostics: { category: 'ready', reasons: [] } };
    if (Date.now() - started >= timeout) break;
    const waitStarted = Date.now();
    try { await command('wait', withTabId({ ms: poll }, args.tabId), { capability: 'dom' }); } catch {}
    const remainingWait = Math.min(poll, timeout - (Date.now() - started));
    const localDelay = Math.max(0, remainingWait - (Date.now() - waitStarted));
    if (localDelay > 0 && typeof context.sleep === 'function') await context.sleep(localDelay);
  }
  const diagnostics = classifyValue({ timed_out: true, diagnostics: last?.counts || {}, parts: last?.counts?.parts, footprints: last?.counts?.footprints });
  return { ready: false, elapsed_ms: Date.now() - started, frame: last, diagnostics: { ...diagnostics, category: 'frame_not_ready', underlying_category: diagnostics.category } };
}

export function classify_error(args = {}) {
  return classifyValue(args);
}
