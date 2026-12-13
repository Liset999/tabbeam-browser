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
  let readback = null;
  let failed_fields = [];
  if (args.fill === true && args.fields && typeof args.fields === 'object') {
    const targets = Object.entries(args.fields).map(([name, value]) => ({
      selector: `[name=${JSON.stringify(name)}]`,
      value: String(value ?? ''),
    }));
    readback = await command('evaluate', withTabId({ code: `(() => {
      const targets = ${JSON.stringify(targets)};
      return targets.map(({ selector, value }) => {
        const el = document.querySelector(selector);
        if (!el) return { selector, expected: value, actual: null, ok: false };
        const actual = el.isContentEditable ? String(el.innerText ?? el.textContent ?? '')
          : el.type === 'checkbox' || el.type === 'radio' ? Boolean(el.checked)
            : String(el.value ?? '');
        const expected = el.type === 'checkbox' || el.type === 'radio'
          ? /^(true|1|on|yes)$/i.test(value) : value;
        return { selector, expected, actual, ok: actual === expected };
      });
    })()` }), { capability: 'dom' });
    failed_fields = (Array.isArray(readback) ? readback : []).filter((field) => field.ok !== true);
    if (!Array.isArray(readback)) {
      failed_fields = targets.map(({ selector, value }) => ({ selector, expected: value, actual: null, ok: false }));
    }
  }
  const validation = await command('evaluate', withTabId({ code: `(() => { const root=document.querySelector(${JSON.stringify(selector)}) || document; return {valid:root.checkValidity?root.checkValidity():true,missing:[...root.querySelectorAll(':invalid')].map(el=>el.name||el.id||el.tagName.toLowerCase())}; })()` }), { capability: 'dom' });
  return { selector, discovered, filled, readback, failed_fields, ok: failed_fields.length === 0, validation };
}
export const verify_form = operate_form;
