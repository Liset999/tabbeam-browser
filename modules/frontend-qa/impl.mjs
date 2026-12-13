function commandRequired(context) { if (typeof context?.command !== 'function') throw new Error('frontend-qa requires a controlled command context'); return context.command; }
function withTabId(args, tabId) { return tabId == null ? args : { ...args, tabId }; }
export async function audit_frontend(args = {}, context = {}) {
  const command = commandRequired(context);
  const selector = String(args.selector || 'body');
  const tabId = args.tabId;
  const snapshot = await command('snapshot', withTabId({ selector, format: 'aria' }, tabId), { capability: 'snapshot' });
  const evaluate = await command('evaluate', withTabId({ code: `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return {found:false}; const s=getComputedStyle(el), r=el.getBoundingClientRect(); return {found:true,selector:${JSON.stringify(selector)},display:s.display,visibility:s.visibility,opacity:s.opacity,transform:s.transform,transition:s.transition,animation:s.animation,rect:{x:r.x,y:r.y,width:r.width,height:r.height}}; })()` }, tabId), { capability: 'dom' });
  const motion = await command('motion_test', withTabId({ trigger: String(args.motion_selector || selector), target: selector, action: String(args.action || 'click'), duration_ms: Number(args.duration_ms || args.duration || 1200) }, tabId), { capability: 'motion' });
  let webmcp = { available: false };
  if (args.probe_webmcp !== false) webmcp = await command('evaluate', withTabId({ code: `(() => { const m=document.modelContext; return {available:Boolean(m), keys:m?Object.keys(m).slice(0,30):[]}; })()` }, tabId), { capability: 'dom' });
  return { selector, evidence: { snapshot, computed_style: evaluate, motion }, probe_webmcp: webmcp };
}
export const audit_motion = audit_frontend;
