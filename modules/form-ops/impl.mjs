function commandRequired(context) { if (typeof context?.command !== 'function') throw new Error('form-ops requires a controlled command context'); return context.command; }
export async function operate_form(args = {}, context = {}) {
  const command = commandRequired(context);
  const selector = String(args.selector || 'form');
  const tabId = args.tabId;
  const withTabId = (value) => tabId == null ? value : { ...value, tabId };
  const discovered = await command('evaluate', withTabId({ code: `(() => { const root=document.querySelector(${JSON.stringify(selector)}) || document; return [...root.querySelectorAll('input,textarea,select,button')].map((el,i)=>({index:i,tag:el.tagName.toLowerCase(),type:el.type||null,name:el.name||'',id:el.id||'',required:Boolean(el.required),value:el.type==='password'?'':String(el.value||''),disabled:Boolean(el.disabled)})); })()` }), { capability: 'dom' });
  let filled = null;
  if (args.fill === true && args.fields && typeof args.fields === 'object') {
    const fields = Object.entries(args.fields).map(([name, value]) => ({ selector: `[name=${JSON.stringify(name)}]`, value: String(value ?? '') }));
    filled = await command('fill_form', withTabId({ fields, stopOnError: true }), { capability: 'forms' });
  }
  const validation = await command('evaluate', withTabId({ code: `(() => { const root=document.querySelector(${JSON.stringify(selector)}) || document; return {valid:root.checkValidity?root.checkValidity():true,missing:[...root.querySelectorAll(':invalid')].map(el=>el.name||el.id||el.tagName.toLowerCase())}; })()` }), { capability: 'dom' });
  return { selector, discovered, filled, validation };
}
export const verify_form = operate_form;
