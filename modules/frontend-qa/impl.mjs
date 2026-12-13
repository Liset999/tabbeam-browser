function commandRequired(context) { if (typeof context?.command !== 'function') throw new Error('frontend-qa requires a controlled command context'); return context.command; }
function withTabId(args, tabId) { return tabId == null ? args : { ...args, tabId }; }
function commandValue(reply) { return reply?.data?.value ?? reply?.value ?? reply?.data ?? reply; }
function compactStyle(reply) {
  const value = commandValue(reply);
  if (!value || typeof value !== 'object') return { found: false };
  const out = { found: Boolean(value.found) };
  for (const key of ['display', 'visibility', 'opacity', 'transition', 'animation', 'transform', 'rect']) if (value[key] !== undefined) out[key] = value[key];
  return out;
}
function compactMotion(reply, screenshotsRequested, fallbackDuration) {
  const value = commandValue(reply);
  const out = { ok: reply?.ok !== false && value?.ok !== false };
  const duration = value?.duration_ms ?? value?.active_duration_ms ?? fallbackDuration;
  if (duration !== undefined) out.duration_ms = duration;
  const animations = Array.isArray(value?.animations) ? value.animations.slice(0, 12).map(animation => ({ kind: animation.kind, name: animation.name, target: animation.target, duration_ms: animation.duration_ms })) : null;
  if (animations?.length) out.animations = animations;
  if (value?.changes !== undefined) out.changes = value.changes;
  else if (value?.summary !== undefined) out.changes = value.summary;
  if (value?.status) out.status = value.status;
  const error = reply?.error?.message || value?.error;
  if (error) out.error = typeof error === 'string' ? error : error.message || String(error);
  if (screenshotsRequested && Array.isArray(value?.screenshots)) out.screenshots = value.screenshots.map(shot => shot?.path || shot).filter(Boolean);
  return out;
}
function compactSnapshot(reply) {
  const value = commandValue(reply);
  const text = typeof value === 'string' ? value : value?.tree_text || value?.text || '';
  return String(text).slice(0, 1200);
}
export async function audit_frontend(args = {}, context = {}) {
  const command = commandRequired(context);
  const selector = String(args.selector || 'body');
  const tabId = args.tabId;
  const screenshots = Boolean(args.screenshots);
  const snapshotReply = await command('snapshot', withTabId({ selector, format: 'aria' }, tabId), { capability: 'snapshot' });
  const evaluateReply = await command('evaluate', withTabId({ code: `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return {found:false}; const s=getComputedStyle(el), r=el.getBoundingClientRect(); return {found:true,display:s.display,visibility:s.visibility,opacity:s.opacity,transform:s.transform,transition:s.transition,animation:s.animation,rect:{x:r.x,y:r.y,width:r.width,height:r.height}}; })()` }, tabId), { capability: 'dom' });
  const duration = Number(args.duration_ms || args.duration || 1200);
  const motionReply = await command('motion_test', withTabId({ trigger: String(args.motion_selector || selector), target: selector, action: String(args.action || 'click'), duration_ms: duration, screenshots }, tabId), { capability: 'motion' });
  let webmcp = { available: false, documentModelContext: false, navigatorModelContext: false, count: 0, tools: [], hasWaitForToolsUntil: false };
  if (args.probe_webmcp !== false) {
    const probeReply = await command('evaluate', withTabId({
      code: `(async () => {
        const docCtx = typeof document !== 'undefined' ? document.modelContext : null;
        const navCtx = typeof navigator !== 'undefined' ? navigator.modelContext : null;
        const ctx = docCtx || navCtx || null;
        const available = Boolean(ctx);
        let rawTools = [];
        if (ctx && typeof ctx.getTools === 'function') {
          try {
            const list = await ctx.getTools();
            if (Array.isArray(list)) rawTools = list;
            else if (list && typeof list[Symbol.iterator] === 'function') rawTools = Array.from(list);
          } catch {}
        }
        const tools = rawTools.slice(0, 50).map((tool) => ({
          name: tool?.name ?? null,
          description: tool?.description ?? '',
          inputSchema: tool?.inputSchema ?? null,
          source: tool?.source ?? tool?.window ?? null,
        }));
        const hasWaitForToolsUntil = Boolean(
          (docCtx && typeof docCtx.waitForToolsUntil === 'function') ||
          (navCtx && typeof navCtx.waitForToolsUntil === 'function')
        );
        return {
          available,
          documentModelContext: Boolean(docCtx),
          navigatorModelContext: Boolean(navCtx),
          count: rawTools.length,
          tools,
          hasWaitForToolsUntil,
        };
      })()`,
    }, tabId), { capability: 'dom' });
    webmcp = commandValue(probeReply) || webmcp;
  }
  return { selector, snapshot: compactSnapshot(snapshotReply), style: compactStyle(evaluateReply), motion: compactMotion(motionReply, screenshots, duration), probe_webmcp: webmcp };
}
export const audit_motion = audit_frontend;
