const SENSITIVE_NAME = /(authorization|proxy[-_]?authorization|cookie|set[-_]?cookie|token|secret|password|passwd|api[-_]?key|access[-_]?key|session[-_]?id|client[-_]?secret)/i;

function redactValue(value, key = '') {
  if (SENSITIVE_NAME.test(String(key))) return '[REDACTED]';
  if (Array.isArray(value)) return value.map((item) => redactValue(item));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, redactValue(item, name)]));
  }
  return value;
}

export function redactHeaders(headers = {}) {
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [
    name,
    SENSITIVE_NAME.test(name) ? '[REDACTED]' : value,
  ]));
}

export function redactUrl(rawUrl) {
  try {
    const url = new URL(String(rawUrl));
    if (url.username || url.password) {
      url.username = '[REDACTED]';
      url.password = '[REDACTED]';
    }
    for (const key of Array.from(url.searchParams.keys())) {
      if (SENSITIVE_NAME.test(key)) url.searchParams.set(key, '[REDACTED]');
    }
    return url.toString();
  } catch {
    return String(rawUrl || '').replace(/([?&](?:token|secret|password|key|auth)[^=]*=)[^&]*/gi, '$1[REDACTED]');
  }
}

export function redactBody(body) {
  if (body == null) return body;
  const text = String(body);
  try {
    return JSON.stringify(redactValue(JSON.parse(text)));
  } catch {}
  return text.replace(/([?&\s]?(?:authorization|token|secret|password|passwd|api[-_]?key|access[-_]?key|session[-_]?id)\s*[=:]\s*)[^&\s,;]*/gi, '$1[REDACTED]');
}
