import vm from 'node:vm';

const DEFAULT_TIMEOUT_MS = 25000;
const MAX_TIMEOUT_MS = 60000;
const DEFAULT_MAX_CHARS = 12000;
const MAX_MAX_CHARS = 60000;
const DEFAULT_MAX_STEPS = 40;
const MAX_CONSOLE_CHARS = 4000;
const MAX_SLEEP_MS = 2000;

export const ALLOWED_PAGE_METHODS = Object.freeze([
  'snapshot', 'readPage', 'find', 'click', 'fill', 'fillForm',
  'hover', 'drag', 'scroll', 'wait', 'evaluate', 'upload',
  'handleDialog', 'waitForDownload', 'sendKeys', 'fetchWithCookies',
  'navigate', 'tabId', 'setTab',
]);

export const ALLOWED_BROWSER_METHODS = Object.freeze([
  'listTabs', 'tabs', 'open', 'close', 'batch', 'attachTab', 'navigate', 'sleep',
]);

const SCRIPT_API_HINT = 'NOT Playwright. Use allowed page.* / browser.* methods or atomic tools (snapshot, click, fill, batch).';

function makeScriptError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function formatLogArg(arg) {
  if (typeof arg === 'string') return arg;
  try {
    return JSON.stringify(arg);
  } catch {
    return String(arg);
  }
}

function serializeResult(value, maxChars) {
  const normalized = value === undefined ? null : value;
  let serialized;
  try {
    serialized = JSON.stringify(normalized);
  } catch {
    serialized = JSON.stringify(String(normalized));
  }
  if (serialized === undefined) {
    return { value: null, truncated: false };
  }
  if (serialized.length <= maxChars) {
    return { value: JSON.parse(serialized), truncated: false };
  }
  return { value: serialized.slice(0, maxChars), truncated: true };
}

/**
 * Execute an async JS workflow in an isolated node:vm context bound to daemon dispatch.
 */
export async function runScript({
  code,
  tabId = null,
  session = 'default',
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxChars = DEFAULT_MAX_CHARS,
  maxSteps = DEFAULT_MAX_STEPS,
  dispatch,
  isAborted = () => false,
} = {}) {
  if (typeof code !== 'string' || !code.trim()) {
    return { ok: false, error: { code: 'bad_request', message: 'run_script requires a non-empty code string' } };
  }
  if (typeof dispatch !== 'function') {
    return { ok: false, error: { code: 'internal_error', message: 'run_script requires a dispatch function' } };
  }

  const budgetMs = Math.min(MAX_TIMEOUT_MS, Math.max(200, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));
  const charBudget = Math.min(MAX_MAX_CHARS, Math.max(100, Number(maxChars) || DEFAULT_MAX_CHARS));
  const stepLimit = Math.max(1, Number(maxSteps) || DEFAULT_MAX_STEPS);
  const deadline = Date.now() + budgetMs;

  let currentTabId = Number.isInteger(tabId) ? tabId : null;
  const tabStack = [];
  let steps = 0;
  let timedOut = false;
  let totalLogChars = 0;
  const logs = [];
  const activeSleepTimers = new Set();

  const pushLog = (level, args) => {
    if (totalLogChars >= MAX_CONSOLE_CHARS) return;
    const line = (level === 'log' ? '' : `[${level}] `) + args.map(formatLogArg).join(' ');
    const remaining = MAX_CONSOLE_CHARS - totalLogChars;
    const clipped = line.length > remaining ? line.slice(0, remaining) : line;
    if (clipped) {
      logs.push(clipped);
      totalLogChars += clipped.length;
    }
  };

  const callStep = async (action, rawArgs = {}, { injectTabId = true } = {}) => {
    if (timedOut || Date.now() >= deadline) {
      timedOut = true;
      throw makeScriptError('script_timeout', `Script timed out after ${budgetMs}ms`);
    }
    if (isAborted()) {
      throw makeScriptError('client_aborted', 'Caller disconnected mid-script');
    }
    steps += 1;
    if (steps > stepLimit) {
      throw makeScriptError('script_step_limit', `Script exceeded maximum ${stepLimit} browser steps`);
    }

    const stepArgs = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? { ...rawArgs } : {};
    if (injectTabId && currentTabId !== null && stepArgs.tabId === undefined) {
      stepArgs.tabId = currentTabId;
    }
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      timedOut = true;
      throw makeScriptError('script_timeout', `Script timed out after ${budgetMs}ms`);
    }
    const wantedTimeout = Number(stepArgs.timeout_ms) > 0
      ? Math.min(Number(stepArgs.timeout_ms) + 2000, MAX_TIMEOUT_MS)
      : 20000;
    const stepTimeout = Math.max(500, Math.min(remainingMs, wantedTimeout));
    const reply = await dispatch(action, stepArgs, stepTimeout, session);
    if (timedOut) {
      throw makeScriptError('script_timeout', `Script timed out after ${budgetMs}ms`);
    }
    if (!reply?.ok) {
      const errMsg = typeof reply?.error === 'object'
        ? (reply.error.message || JSON.stringify(reply.error))
        : String(reply?.error || `Action '${action}' failed`);
      throw makeScriptError(reply?.error?.code || 'step_failed', errMsg);
    }
    if ((action === 'navigate' || action === 'attach_tab') && Number.isInteger(reply.data?.tabId)) {
      if (currentTabId !== null && currentTabId !== reply.data.tabId) {
        tabStack.push(currentTabId);
      }
      currentTabId = reply.data.tabId;
    } else if (action === 'close_tab') {
      const closedTabId = Number.isInteger(stepArgs.tabId) ? stepArgs.tabId : currentTabId;
      if (closedTabId !== null && closedTabId === currentTabId) {
        currentTabId = tabStack.length > 0 ? tabStack.pop() : null;
      }
    }
    return reply.data;
  };

  const wrapApiProxy = (target, namespace) => new Proxy(target, {
    get(obj, prop, receiver) {
      if (typeof prop === 'symbol') return Reflect.get(obj, prop, receiver);
      if (prop === 'then') return undefined;
      if (Object.prototype.hasOwnProperty.call(obj, prop)) {
        return Reflect.get(obj, prop, receiver);
      }
      if (prop === 'toString' || prop === 'valueOf' || prop === 'toJSON') {
        return Reflect.get(obj, prop, receiver);
      }
      throw makeScriptError(
        'script_illegal_api',
        `Illegal ${namespace} API "${namespace}.${prop}". ${SCRIPT_API_HINT}`,
      );
    },
  });

  const page = wrapApiProxy(Object.freeze({
    get tabId() {
      return currentTabId;
    },
    setTab(newTabId) {
      if (!Number.isInteger(newTabId)) {
        throw makeScriptError('bad_request', `Invalid tabId: ${String(newTabId)}`);
      }
      currentTabId = newTabId;
      return currentTabId;
    },
    snapshot: (opts = {}) => callStep('snapshot', opts),
    readPage: (opts = {}) => callStep('read_page', opts),
    find: (query, opts = {}) => callStep('find', { ...(opts && typeof opts === 'object' ? opts : {}), query }),
    click: (selector, opts = {}) => callStep('click', { ...(opts && typeof opts === 'object' ? opts : {}), selector }),
    fill: (selector, value, opts = {}) => callStep('fill', { ...(opts && typeof opts === 'object' ? opts : {}), selector, value }),
    fillForm: (fields, opts = {}) => callStep(
      'fill_form',
      Array.isArray(fields) ? { ...(opts && typeof opts === 'object' ? opts : {}), fields } : fields,
    ),
    hover: (selector, opts = {}) => callStep('hover', { ...(opts && typeof opts === 'object' ? opts : {}), selector }),
    drag: (opts = {}) => callStep('drag', opts),
    scroll: (opts = {}) => callStep('scroll', opts),
    wait: (opts = {}) => callStep('wait', opts),
    evaluate: (evalCode, opts = {}) => callStep('evaluate', { ...(opts && typeof opts === 'object' ? opts : {}), code: evalCode }),
    upload: (selector, files, opts = {}) => callStep('upload', { ...(opts && typeof opts === 'object' ? opts : {}), selector, files }),
    handleDialog: (opts = {}) => callStep('handle_dialog', opts),
    waitForDownload: (opts = {}) => callStep('wait_for_download', opts, { injectTabId: false }),
    sendKeys: (keysOrOpts, opts = {}) => (
      typeof keysOrOpts === 'string'
        ? callStep('send_keys', { ...(opts && typeof opts === 'object' ? opts : {}), keys: keysOrOpts })
        : callStep('send_keys', keysOrOpts)
    ),
    fetchWithCookies: (url, opts = {}) => callStep('fetch_with_cookies', { ...(opts && typeof opts === 'object' ? opts : {}), url }),
    navigate: (urlOrOpts, opts = {}) => {
      const navArgs = typeof urlOrOpts === 'object' && urlOrOpts !== null
        ? urlOrOpts
        : { ...(opts && typeof opts === 'object' ? opts : {}), url: urlOrOpts };
      return callStep('navigate', navArgs, { injectTabId: navArgs.newTab !== true });
    },
  }), 'page');

  const browser = wrapApiProxy(Object.freeze({
    listTabs: (opts = {}) => callStep('list_browser_tabs', opts, { injectTabId: false }),
    tabs: (opts = {}) => callStep('list_browser_tabs', opts, { injectTabId: false }),
    open: (urlOrOpts, opts = {}) => {
      const navArgs = typeof urlOrOpts === 'object' && urlOrOpts !== null
        ? { ...urlOrOpts, newTab: true, new_tab: true }
        : { ...(opts && typeof opts === 'object' ? opts : {}), url: urlOrOpts, newTab: true, new_tab: true };
      return callStep('navigate', navArgs, { injectTabId: false });
    },
    close: (tabIdOrOpts, opts = {}) => {
      const closeArgs = typeof tabIdOrOpts === 'number'
        ? { ...(opts && typeof opts === 'object' ? opts : {}), tabId: tabIdOrOpts }
        : (tabIdOrOpts && typeof tabIdOrOpts === 'object' ? tabIdOrOpts : {});
      return callStep('close_tab', closeArgs, { injectTabId: true });
    },
    batch: (stepsArg, opts = {}) => callStep(
      'batch',
      Array.isArray(stepsArg)
        ? { ...(opts && typeof opts === 'object' ? opts : {}), steps: stepsArg }
        : stepsArg,
    ),
    attachTab: (targetTabId) => callStep('attach_tab', { tabId: targetTabId }, { injectTabId: false }),
    navigate: (urlOrOpts, opts = {}) => {
      const navArgs = typeof urlOrOpts === 'object' && urlOrOpts !== null
        ? urlOrOpts
        : { ...(opts && typeof opts === 'object' ? opts : {}), url: urlOrOpts };
      return callStep('navigate', navArgs, { injectTabId: navArgs.newTab !== true });
    },
    sleep: (ms) => {
      const waitMs = Math.min(MAX_SLEEP_MS, Math.max(0, Number(ms) || 0));
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0 || timedOut) {
        timedOut = true;
        return Promise.reject(makeScriptError('script_timeout', `Script timed out after ${budgetMs}ms`));
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          activeSleepTimers.delete(timer);
          if (timedOut) reject(makeScriptError('script_timeout', `Script timed out after ${budgetMs}ms`));
          else resolve();
        }, waitMs);
        activeSleepTimers.add(timer);
      });
    },
  }), 'browser');

  const sandboxConsole = Object.freeze({
    log: (...args) => pushLog('log', args),
    warn: (...args) => pushLog('warn', args),
    error: (...args) => pushLog('error', args),
  });

  const sandbox = Object.create(null);
  sandbox.page = page;
  sandbox.browser = browser;
  sandbox.console = sandboxConsole;
  sandbox.URL = URL;
  sandbox.URLSearchParams = URLSearchParams;

  const context = vm.createContext(sandbox, {
    codeGeneration: { strings: false, wasm: false },
  });

  let timeoutTimer = null;
  try {
    const wrapped = `(async () => {\n${code}\n})()`;
    const execPromise = Promise.resolve(
      vm.runInContext(wrapped, context, {
        filename: 'tabbeam-run-script.js',
        timeout: Math.min(budgetMs, 10000),
      }),
    );
    const timeoutPromise = new Promise((_, reject) => {
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        for (const t of activeSleepTimers) clearTimeout(t);
        activeSleepTimers.clear();
        reject(makeScriptError('script_timeout', `Script timed out after ${budgetMs}ms`));
      }, budgetMs);
    });
    const rawValue = await Promise.race([execPromise, timeoutPromise]);
    const { value, truncated } = serializeResult(rawValue, charBudget);
    return {
      ok: true,
      data: {
        value,
        logs,
        steps,
        tabId: currentTabId,
        ...(truncated ? { truncated: true } : {}),
      },
    };
  } catch (err) {
    const isSyncVmTimeout = /Script execution timed out/i.test(err?.message || '');
    const isIllegalApi = !timedOut && !isSyncVmTimeout && (
      err?.code === 'script_illegal_api' ||
      err?.name === 'TypeError' ||
      err instanceof TypeError ||
      /\bis not a function\b/i.test(err?.message || '')
    );
    const codeName = (timedOut || isSyncVmTimeout)
      ? 'script_timeout'
      : (isIllegalApi ? 'script_illegal_api' : (err?.code || 'script_error'));
    const message = (timedOut || isSyncVmTimeout)
      ? `Script timed out after ${budgetMs}ms`
      : (err?.message || String(err));
    return {
      ok: false,
      error: {
        code: codeName,
        message,
        ...(isIllegalApi ? {
          allowed_methods: [...ALLOWED_PAGE_METHODS],
          allowed_browser_methods: [...ALLOWED_BROWSER_METHODS],
          hint: SCRIPT_API_HINT,
        } : {}),
      },
    };
  } finally {
    if (timeoutTimer) clearTimeout(timeoutTimer);
    for (const t of activeSleepTimers) clearTimeout(t);
    activeSleepTimers.clear();
  }
}
