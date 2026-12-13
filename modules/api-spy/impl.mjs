function installObserver() {
  const key = Symbol.for('tabbeam.api-spy.v1');
  if (window[key]) return { installed: true, alreadyInstalled: true };
  const entries = [];
  const limit = 1000000;
  let lastId = 0;

  function cleanUrl(rawUrl) {
    const url = new URL(rawUrl, window.location.href);
    return url.origin === window.location.origin ? url.origin + url.pathname : null;
  }

  function metadata(method, rawUrl, status, header) {
    const contentType = (header || '').split(';')[0].trim().toLowerCase();
    if (!/^(?:application\/(?:[\w.-]+\+)?json|text\/(?!event-stream)[\w.-]+)$/.test(contentType)) return null;
    const url = rawUrl && cleanUrl(rawUrl);
    if (!url) return null;
    return { method: String(method || 'GET').toUpperCase(), url, path: new URL(url).pathname, status, contentType };
  }

  function record(info, text) {
    if (typeof text !== 'string') return;
    const truncated = text.length > limit;
    const bodyText = text.slice(0, limit);
    let parsed;
    if (!truncated) {
      try { parsed = JSON.parse(bodyText); } catch {}
    }
    const array = Array.isArray(parsed);
    const shape = array ? parsed[0] : parsed;
    const topKeys = shape && typeof shape === 'object' ? Object.keys(shape).slice(0, 12) : [];
    const samples = array ? parsed : topKeys.map((name) => shape[name]).find(Array.isArray);
    const sampleCount = samples?.length ?? (parsed == null ? 0 : 1);
    entries.push({ ...info, id: ++lastId, topKeys, sampleCount, bodyText, truncated, ts: Date.now() });
    if (entries.length > 30) entries.shift();
  }

  async function observeFetch(response, input, init) {
    const info = metadata(init?.method || input?.method, response.url || input?.url || input, response.status, response.headers.get('content-type'));
    if (!info) return;
    const copy = response.clone();
    if (!copy.body?.getReader) return record(info, await copy.text());
    const reader = copy.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (text.length <= limit) {
      const chunk = await reader.read();
      if (chunk.done) return record(info, text + decoder.decode());
      text += decoder.decode(chunk.value, { stream: true });
    }
    reader.cancel().catch(() => {});
    record(info, text);
  }

  const originalFetch = window.fetch;
  if (typeof originalFetch === 'function') {
    window.fetch = function (...args) {
      const pending = originalFetch.apply(this, args);
      pending.then((response) => observeFetch(response, args[0], args[1])).catch(() => {});
      return pending;
    };
  }

  const prototype = window.XMLHttpRequest?.prototype;
  if (prototype) {
    const requests = new WeakMap();
    const open = prototype.open;
    prototype.open = function (method, url, ...rest) {
      const result = open.call(this, method, url, ...rest);
      if (!requests.has(this)) {
        this.addEventListener('load', () => {
          try {
            const request = requests.get(this);
            const info = metadata(request.method, this.responseURL || request.url, this.status, this.getResponseHeader('Content-Type'));
            if (!info) return;
            if (this.responseType === 'json') record(info, JSON.stringify(this.response));
            else if (!this.responseType || this.responseType === 'text') record(info, this.responseText);
          } catch {}
        });
      }
      let path = null;
      try { path = cleanUrl(url); } catch {}
      requests.set(this, { method, url: path });
      return result;
    };
  }

  window[key] = (operation, options) => {
    if (operation === 'list') {
      return entries.filter((entry) => entry.path.includes(options.path_contains || ''))
        .map(({ id, method, path, status, topKeys, sampleCount }) => ({ id, method, path, status, topKeys, sampleCount }));
    }
    const entry = entries.find((item) => item.id === options.id);
    if (!entry) return { error: 'api_not_found' };
    const { bodyText, ...info } = entry;
    const maxChars = Math.min(limit, Math.max(1, Math.floor(Number(options.max_chars) || 8000)));
    if (entry.truncated || bodyText.length > maxChars) return { ...info, truncated: true, bodyText: bodyText.slice(0, maxChars) };
    try { return { ...info, json: JSON.parse(bodyText) }; } catch { return { ...info, bodyText }; }
  };
  return { installed: true, alreadyInstalled: false };
}

async function evaluate(context, tabId, code) {
  const reply = await context.command('evaluate', { tabId, code }, { capability: 'dom' });
  if (reply?.ok === false) throw new Error('api-spy page evaluation failed');
  return reply?.data?.value ?? reply?.value ?? reply?.data ?? reply;
}

export async function install_hook({ tabId }, context) {
  return evaluate(context, tabId, `(${installObserver.toString()})()`);
}

function query(context, tabId, operation, options) {
  const code = `window[Symbol.for('tabbeam.api-spy.v1')]?.('${operation}', ${JSON.stringify(options)}) ?? {error:'hook_not_installed'}`;
  return evaluate(context, tabId, code);
}

export async function list_apis({ tabId, path_contains }, context) {
  return query(context, tabId, 'list', { path_contains });
}

export async function read_api({ tabId, id, max_chars }, context) {
  return query(context, tabId, 'read', { id, max_chars });
}
