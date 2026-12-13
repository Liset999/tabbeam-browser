const modes = new Set(['allow', 'read-only', 'confirm-destructive']);
const readActions = new Set([
  'snapshot', 'read_page', 'find', 'list_browser_tabs', 'list_tabs', 'wait', 'screenshot',
  'browser_status', '__status__', 'modules_list', 'modules_search', 'module_list', 'module_search',
  '__modules_list__', '__modules_search__',
]);
const guardedActions = new Set(['click', 'mouse_click', 'fill_form', 'evaluate', 'run_script']);
const destructive = /(?:^|[^a-z])(?:delete|remove|destroy|pay|checkout|transfer|purchase|publish|submit[\s_-]?order|place[\s_-]?order|send[\s_-]?money|send[\s_-]?payment|close[\s_-]?account|revoke)(?:$|[^a-z])/i;
const dynamicLoopback = /^https?:\/\/(?:localhost|127\.0\.0\.1):\*$/;

function invalidConfig() {
  throw Object.assign(new Error('Invalid action policy mode or origin'), { code: 'invalid_policy_config' });
}

function httpUrl(value) {
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && !url.hostname.includes('*')) return url;
  } catch {}
  return null;
}

export function parsePolicyConfig(raw) {
  if (raw == null || raw === '') raw = 'allow';
  if (typeof raw === 'string' && !modes.has(raw)) {
    try { raw = JSON.parse(raw); } catch { invalidConfig(); }
  }
  if (modes.has(raw)) raw = { default: raw };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some((key) => !['default', 'origins'].includes(key))) invalidConfig();
  const { default: defaultMode = 'allow', origins = {} } = raw;
  if (!modes.has(defaultMode) || !origins || typeof origins !== 'object' || Array.isArray(origins)) invalidConfig();
  for (const [origin, mode] of Object.entries(origins)) {
    if (!modes.has(mode) || (!dynamicLoopback.test(origin) && httpUrl(origin)?.origin !== origin)) invalidConfig();
  }
  return { default: defaultMode, origins: { ...origins } };
}

function destructiveTarget(args) {
  const targets = [args.selector, args.text, args.url, args.code, args.script, args.submit];
  if (Array.isArray(args.fields)) {
    for (const field of args.fields) targets.push(field?.selector, field?.text, field?.url, field?.code);
  }
  return targets.some((value) => typeof value === 'string' && destructive.test(value));
}

export function evaluateActionPolicy({ policy, origin, action, args = {} }) {
  const config = parsePolicyConfig(policy);
  const url = httpUrl(origin);
  const mode = url ? config.origins[url.origin] ?? config.origins[`${url.protocol}//${url.hostname}:*`] ?? config.default : config.default;
  if (mode === 'read-only' && !readActions.has(action)) {
    return { allowed: false, mode, code: 'policy_read_only_blocked', recoverable: false, reason: 'This origin permits read-only actions.' };
  }
  if (mode === 'confirm-destructive' && guardedActions.has(action) && args.confirm_destructive !== true && destructiveTarget(args)) {
    return {
      allowed: false, mode, code: 'policy_confirmation_required', recoverable: true,
      reason: 'Potentially destructive action. Confirm the target before retrying with confirm_destructive: true.',
    };
  }
  return { allowed: true, mode };
}
