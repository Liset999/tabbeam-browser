#!/usr/bin/env node
import http from 'node:http';
import readline from 'node:readline';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { resolveConfig, resolveTimeouts } from './config.mjs';
import { ModuleManager } from './modules.mjs';

const PKG_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  } catch {
    return '0.0.0';
  }
})();

let daemonConfig;
try {
  daemonConfig = resolveConfig();
} catch (error) {
  console.error(`[tabbeam-browser] ${error.message}`);
  process.exit(1);
}
const DAEMON_HOST = daemonConfig.host;
const DAEMON_PORT = daemonConfig.port;
// Each MCP stdio process gets its own session by default so concurrent agents never share tab state.
const DEFAULT_SESSION = process.env.TABBEAM_BROWSER_SESSION || process.env.LANBO_BRIDGE_SESSION || `mcp-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
const API_TOKEN = daemonConfig.apiToken;

// The MCP client may close the stdio pipe at any time; EPIPE is expected then and
// must not crash a bridge that is still shutting down.
function installStdioGuards() {
  const swallow = () => {};
  process.stdout.on('error', swallow);
  process.stderr.on('error', swallow);
  process.stdin.on('error', swallow);
}
installStdioGuards();

function httpJson(method, urlPath, body = null, timeoutMs = 50000) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        host: DAEMON_HOST,
        port: DAEMON_PORT,
        path: urlPath,
        method,
        timeout: timeoutMs,
        headers: payload
          ? {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload),
              ...(API_TOKEN ? { Authorization: `Bearer ${API_TOKEN}` } : {}),
            }
          : (API_TOKEN ? { Authorization: `Bearer ${API_TOKEN}` } : {}),
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try {
            const text = Buffer.concat(chunks).toString('utf8');
            resolve(JSON.parse(text));
          } catch (err) {
            reject(new Error(`Invalid daemon JSON: ${err.message}`));
          }
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error(`Daemon HTTP timeout after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function errorMessage(value, fallback = 'Browser command failed') {
  if (value instanceof Error && value.message) return value.message;
  if (typeof value === 'string' && value.trim()) return value;
  if (value && typeof value === 'object') {
    if (typeof value.message === 'string' && value.message.trim()) return value.message;
    if (typeof value.error === 'string' && value.error.trim()) return value.error;
    if (value.error && typeof value.error.message === 'string' && value.error.message.trim()) return value.error.message;
    try { return JSON.stringify(value); } catch {}
  }
  return fallback;
}

const TOOLSET = String(process.env.TABBEAM_MCP_TOOLSET || 'slim').toLowerCase();
const MCP_CAPS = new Set(String(process.env.TABBEAM_MCP_CAPS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean));
const moduleManager = new ModuleManager({ globalTimeoutMs: resolveTimeouts().moduleMs, failureThreshold: resolveTimeouts().moduleFailureThreshold });
const toolCallQueues = new Map();
const SLIM_TOOL_NAMES = new Set([
  'browser_status', 'sleep', 'navigate', 'list_browser_tabs', 'attach_tab', 'close_tab', 'close_session', 'finish_browser_work',
  'snapshot', 'find', 'read_page', 'wait', 'click', 'fill', 'fill_form', 'drag',
  'scroll', 'evaluate', 'fetch_with_cookies', 'upload', 'handle_dialog', 'wait_for_download', 'batch', 'hover', 'send_keys',
]);
const DIALOG_SCHEMA = {
  oneOf: [
    { type: 'string', enum: ['accept', 'dismiss'] },
    {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['accept', 'dismiss'] },
        promptText: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  ],
};

// MCP ToolAnnotations are hints about the effects of a tool. Keep this map
// explicit so every bundled tool has a reviewed value for every hint instead
// of relying on SDK or client defaults. The values describe the action
// handler, including the broad side effects of tools that accept arbitrary
// browser/CDP/JavaScript commands.
const TOOL_ANNOTATIONS = Object.freeze({
  browser_status: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  sleep: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  navigate: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  wake_tab: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  find_tab: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  list_tabs: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  list_browser_tabs: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  attach_tab: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  close_tab: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  close_session: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  mark_tab: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  finish_browser_work: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  snapshot: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  find: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  read_page: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  wait: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  click: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  handle_dialog: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  hover: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  drag: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  wait_for_download: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  scroll: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  motion_observe: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  motion_test: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  mouse_click: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  fill: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  fill_form: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  send_keys: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  evaluate: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  fetch_with_cookies: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  screenshot: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  save_as_pdf: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  network: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  upload: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  cdp: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  detach_debugger: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  batch: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  run_script: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  modules_list: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  modules_search: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  modules_activate: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  modules_deactivate: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
});

const WAKE_OPTIONS = {
  keep_awake: { type: 'boolean', description: 'Keep focus emulation attached until detach_debugger or finish_browser_work. Chrome may still throttle background tabs.' },
  auto_detach: { type: 'boolean', description: 'Override keep_awake and release this wake after settling. Check after_detach_visibilityState.' },
};
const WAKE_SETTLE_MS = { type: 'integer', minimum: 0, maximum: 5000, default: 400 };
const TOOLS = [
  {
    name: 'browser_status',
    description: 'Check daemon and Chrome extension status.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    action: '__status__',
  },
  {
    name: 'sleep',
    description: 'Wait without touching Chrome or a browser session. Use for long-running external agent or page tasks.',
    inputSchema: {
      type: 'object',
      properties: { ms: { type: 'integer', minimum: 100, maximum: 300000, description: 'Milliseconds to wait' } },
      required: ['ms'],
      additionalProperties: false,
    },
    action: '__sleep__',
  },
  {
    name: 'navigate',
    description: 'Open or navigate a Chrome tab. Use wait_until=domcontentloaded for fast readiness or wait_for for a selector/text condition.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string' },
        newTab: { type: 'boolean' },
        background: { type: 'boolean' },
        incognito: { type: 'boolean', description: 'Open or reuse a tab in an incognito window. Requires Allow in Incognito for Tabbeam Browser.' },
        tabId: { type: 'number' },
        group_title: { type: 'string' },
        wait_until: { type: 'string', enum: ['domcontentloaded', 'complete'] },
        wait_for: { type: 'string', description: 'Selector that must be ready before returning' },
        wait_for_text: { type: 'string', description: 'Text condition used with wait_for' },
        timeout_ms: { type: 'number' },
        wake_background: { type: 'boolean', description: 'Briefly wake after navigation. Visibility may revert to hidden on detach. See wake_result.' },
        wake_settle_ms: WAKE_SETTLE_MS,
        ...WAKE_OPTIONS,
        session: { type: 'string' },
      },
      required: ['url'],
    },
    action: 'navigate',
  },
  {
    name: 'wake_tab',
    description: 'Attempt to wake a background tab without selecting it. Visibility can revert to hidden after debugger detach.',
    inputSchema: {
      type: 'object',
      properties: { tabId: { type: 'integer' }, session: { type: 'string' }, settle_ms: WAKE_SETTLE_MS, ...WAKE_OPTIONS },
    },
    action: 'wake_tab',
  },
  {
    name: 'find_tab',
    description: 'Find a session tab by URL or active foreground tab.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string' },
        active: { type: 'boolean' },
        session: { type: 'string' },
      },
    },
    action: 'find_tab',
  },
  {
    name: 'list_tabs',
    description: 'List tabs tracked in this session.',
    inputSchema: {
      type: 'object',
      properties: { session: { type: 'string' } },
    },
    action: 'list_tabs',
  },
  {
    name: 'list_browser_tabs',
    description: 'List open Chrome tabs (supports query/url/title filter and limit; defaults to 20 newest).',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Case-insensitive substring match against URL or title' },
        url_contains: { type: 'string' },
        title_contains: { type: 'string' },
        current_window_only: { type: 'boolean' },
        include_visibility: { type: 'boolean', description: 'Probe document visibility for session tabs. Active indicates tab selection only.' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
        offset: { type: 'integer', minimum: 0 },
      },
    },
    action: 'list_browser_tabs',
  },
  {
    name: 'attach_tab',
    description: 'Attach an existing tabId to this session without stealing focus.',
    inputSchema: {
      type: 'object',
      properties: { tabId: { type: 'number' }, session: { type: 'string' } },
      required: ['tabId'],
    },
    action: 'attach_tab',
  },
  {
    name: 'close_tab',
    description: 'Close a tab by tabId (or current session tab).',
    inputSchema: {
      type: 'object',
      properties: { tabId: { type: 'number' }, session: { type: 'string' } },
    },
    action: 'close_tab',
  },
  {
    name: 'close_session',
    description: 'Close temporary session tabs (keeps borrowed tabs).',
    inputSchema: {
      type: 'object',
      properties: { mode: { type: 'string' }, session: { type: 'string' } },
    },
    action: 'close_session',
  },
  {
    name: 'mark_tab',
    description: 'Mark tab deliverable or handoff so finish_browser_work keeps it.',
    inputSchema: {
      type: 'object',
      properties: {
        keep: { type: 'string', enum: ['deliverable', 'handoff'] },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
      required: ['keep'],
    },
    action: 'mark_tab',
  },
  {
    name: 'finish_browser_work',
    description: 'Close temporary session tabs; keep borrowed, deliverable, and handoff tabs.',
    inputSchema: {
      type: 'object',
      properties: {
        workId: { type: 'string' },
        keep_group: { type: 'boolean' },
        session: { type: 'string' },
      },
    },
    action: 'finish_browser_work',
  },
  {
    name: 'snapshot',
    description: 'Semantic snapshot with @e refs across page, open/closed Shadow DOM, and iframes (compact text by default; includes <select> options).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        ref: { type: 'string' },
        selector: { type: 'string', description: 'Scope snapshot to a CSS selector' },
        interactive: { type: 'boolean', description: 'Only interactive controls' },
        viewport_only: { type: 'boolean', description: 'Only elements intersecting current viewport' },
        collapse_repeats: { type: 'boolean', description: 'Collapse long runs of repetitive sibling elements' },
        depth: { type: 'integer', minimum: 0 },
        delta: { oneOf: [{ type: 'boolean' }, { type: 'string', enum: ['auto'] }], description: 'Return line changes since the prior snapshot' },
        full: { type: 'boolean', description: 'Force a full snapshot' },
        format: { type: 'string', enum: ['compact', 'aria', 'tree'] },
        max_chars: { type: 'number' },
        cursor: { type: 'string' },
        session: { type: 'string' },
      },
    },
    action: 'snapshot',
  },
  {
    name: 'find',
    description: 'Search elements across light DOM, Shadow DOM, and iframes and return @e refs.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        max_results: { type: 'number', minimum: 1, maximum: 100, description: 'Maximum matches to return, defaults to 40' },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
      required: ['query'],
    },
    action: 'find',
  },
  {
    name: 'read_page',
    description: 'Read document text or structured JSON summary (tables/lists/forms/links; includes Shadow DOM and iframes). Structured mode also reports up to five video/audio readiness states.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        mode: { type: 'string', enum: ['text', 'structured'], default: 'text' },
        max_chars: { type: 'number' },
        start: { type: 'number' },
        frame: { type: 'string' },
        session: { type: 'string' },
      },
    },
    action: 'read_page',
  },
  {
    name: 'wait',
    description: 'Wait for selector, text, or text_gone across page, Shadow DOM, and iframes.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        selector: { type: 'string' },
        text: { type: 'string' },
        text_gone: { type: 'string' },
        frame: { type: 'string' },
        timeout_ms: { type: 'number' },
        settle_ms: { type: 'integer', minimum: 1, description: 'Return after DOM is mutation-free' },
        ms: { type: 'integer', minimum: 1, maximum: 30000, description: 'Explicit short delay' },
        delay_ms: { type: 'integer', minimum: 1, maximum: 30000, description: 'Alias for ms' },
        snapshot: { type: 'boolean' },
        all_frames: { type: 'boolean' },
        session: { type: 'string' },
      },
    },
    action: 'wait',
  },
  {
    name: 'click',
    description: 'Click element (checks disabled/hidden/overlay occlusion unless force=true). Pass dialog="accept"|"dismiss" for alert/confirm/prompt. Includes opened_tabs when new tabs open.',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string' },
        force: { type: 'boolean' },
        wait_for: { type: 'string' },
        timeout_ms: { type: 'integer', minimum: 500, maximum: 60000 },
        dialog: DIALOG_SCHEMA,
        prompt_text: { type: 'string' },
        snapshot: { type: 'boolean' },
        observe_changes: { type: 'boolean', description: 'Return compact post-action changes' },
        settle_ms: { type: 'integer', minimum: 1, maximum: 1500 },
        confirm_destructive: { type: 'boolean', description: 'Confirm a potentially destructive action for the verified target origin' },
        frame: { type: ['number', 'string'] },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
      required: ['selector'],
    },
    action: 'click',
  },
  {
    name: 'handle_dialog',
    description: 'Accept or dismiss an active native JS dialog via CDP, then detach immediately.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['accept', 'dismiss'], default: 'accept' },
        accept: { type: 'boolean', description: 'Legacy alias for action. false dismisses the dialog.' },
        promptText: { type: 'string' },
        prompt_text: { type: 'string' },
        text: { type: 'string', description: 'Legacy alias for prompt_text.' },
        tabId: { type: 'integer' },
        tab_id: { type: 'integer', description: 'Legacy alias for tabId.' },
        session: { type: 'string' },
      },
      anyOf: [{ required: ['action'] }, { required: ['accept'] }],
      additionalProperties: false,
    },
    action: 'handle_dialog',
  },
  {
    name: 'hover',
    description: 'Hover pointer over selector via CDP, then detach immediately.',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string' },
        frame: { type: ['number', 'string'] },
        wait_for_selector: { type: 'string', description: 'Wait for a hover submenu' },
        include_snapshot: { type: 'boolean' },
        observe_changes: { type: 'boolean', description: 'Return newly mounted interactive elements and refs' },
        settle_ms: { type: 'integer', minimum: 1, maximum: 1500 },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
      required: ['selector'],
    },
    action: 'hover',
  },
  {
    name: 'drag',
    description: 'Drag from source element to target element or delta_x/delta_y offset via CDP, then detach immediately.',
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string' },
        target: { type: 'string' },
        delta_x: { type: 'number' },
        delta_y: { type: 'number' },
        steps: { type: 'integer', minimum: 2, maximum: 40 },
        snapshot: { type: 'boolean' },
        frame: { type: ['number', 'string'] },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
      required: ['source'],
    },
    action: 'drag',
  },
  {
    name: 'wait_for_download',
    description: 'Wait for a Chrome download to complete via chrome.downloads (no debugger bar). Pass read_text=true to include a small UTF-8 preview.',
    inputSchema: {
      type: 'object',
      properties: {
        filename_includes: { type: 'string' },
        filename: { type: 'string', description: 'Legacy alias for filename_includes.' },
        url_includes: { type: 'string' },
        since_ms: { type: 'number' },
        include_existing: { type: 'boolean' },
        include_seen: { type: 'boolean' },
        read_text: { type: 'boolean' },
        timeout_ms: { type: 'number', minimum: 500, maximum: 60000 },
        timeoutMs: { type: 'number', minimum: 500, maximum: 60000, description: 'Legacy alias for timeout_ms.' },
        session: { type: 'string' },
      },
      additionalProperties: false,
    },
    action: 'wait_for_download',
  },
  {
    name: 'scroll',
    description: 'Scroll to "top", "bottom", selector, or delta_y (instant in background tabs). Pass until_selector or until_text to scroll until matched.',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string' },
        delta_y: { type: 'number', default: 400 },
        steps: { type: 'integer', minimum: 1, maximum: 100, default: 1 },
        interval_ms: { type: 'integer', minimum: 50, maximum: 1000, default: 150 },
        until_selector: { type: 'string' },
        until_text: { type: 'string' },
        max_scrolls: { type: 'integer', minimum: 1, maximum: 30, default: 10 },
        frame: { type: ['number', 'string'] },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
    },
    action: 'scroll',
  },
  {
    name: 'motion_observe',
    description: 'Decoupled rAF/CSS/WAAPI animation observer (cmd: start|stop) on a foreground tab.',
    inputSchema: {
      type: 'object',
      properties: {
        cmd: { type: 'string', enum: ['start', 'stop'] },
        target: { type: 'string', default: 'body' },
        include_subtree: { type: 'boolean', default: true },
        max_duration_ms: { type: 'integer', minimum: 300, maximum: 30000, default: 15000 },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
      required: ['cmd'],
    },
    action: 'motion_observe',
  },
  {
    name: 'motion_test',
    description: 'Trigger click/hover/scroll and capture animation curves, WAAPI/CSS recipes, and screenshots.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['click', 'hover', 'scroll'], default: 'click' },
        trigger: { type: 'string' },
        target: { type: 'string' },
        scroll_y: { type: 'number', default: 400 },
        include_subtree: { type: 'boolean', default: true },
        duration_ms: { type: 'integer', minimum: 300, maximum: 5000, default: 1800 },
        settle_ms: { type: 'integer', minimum: 50, default: 200 },
        screenshots: { type: 'boolean', default: true },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
      required: ['target'],
    },
    action: 'motion_test',
  },
  {
    name: 'mouse_click',
    description: 'Dispatch real trusted pointer events via CDP.',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string' },
        dialog: DIALOG_SCHEMA,
        prompt_text: { type: 'string' },
        frame: { type: ['number', 'string'] },
        tabId: { type: 'number' },
        focus_emulation: { type: 'boolean' },
        session: { type: 'string' },
      },
      required: ['selector'],
    },
    action: 'mouse_click',
  },
  {
    name: 'fill',
    description: 'Fill <input>, <textarea>, <select>, or [contenteditable]. Set type=true for real keyboard keydown/input events (detaches debugger immediately).',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string' },
        value: { type: 'string' },
        type: { type: 'boolean', description: 'Send real keyboard events via CDP' },
        clear: { type: 'boolean', default: true },
        press_enter: { type: 'boolean' },
        delay_ms: { type: 'number' },
        snapshot: { type: 'boolean' },
        observe_changes: { type: 'boolean', description: 'Return compact post-action changes' },
        frame: { type: ['number', 'string'] },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
      required: ['selector', 'value'],
    },
    action: 'fill',
  },
  {
    name: 'fill_form',
    description: 'Fill multiple form fields [{selector, value, type?}] in one call, optionally clicking submit and returning a snapshot.',
    inputSchema: {
      type: 'object',
      properties: {
        fields: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              selector: { type: 'string' },
              value: { type: 'string' },
              type: { type: 'boolean' },
              frame: { type: ['number', 'string'] },
            },
            required: ['selector', 'value'],
          },
        },
        submit: { type: 'string', description: 'Optional submit button selector to click after filling' },
        stop_on_error: { type: 'boolean', default: true },
        snapshot: { type: 'boolean' },
        observe_changes: { type: 'boolean', description: 'Return compact post-action changes' },
        confirm_destructive: { type: 'boolean', description: 'Confirm a potentially destructive form submission' },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
      required: ['fields'],
    },
    action: 'fill_form',
  },
  {
    name: 'send_keys',
    description: 'Send keyboard keys or text via CDP.',
    inputSchema: {
      type: 'object',
      properties: {
        keys: { type: 'string' },
        text: { type: 'string' },
        selector: { type: 'string' },
        repeat: { type: 'number' },
        focus_emulation: { type: 'boolean' },
        dialog: DIALOG_SCHEMA,
        prompt_text: { type: 'string' },
        frame: { type: ['number', 'string'] },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
      anyOf: [{ required: ['keys'] }, { required: ['text'] }],
    },
    action: 'send_keys',
  },
  {
    name: 'evaluate',
    description: 'Evaluate JS in page MAIN world (CSP fallback via CDP).',
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string' },
        max_chars: { type: 'integer', minimum: 100, maximum: 60000, description: 'Cap the returned evaluate value and mark it truncated when exceeded.' },
        auto_attach: { type: 'boolean', description: 'Explicitly attach tabId to this session before a write when a prior MCP session has drifted.' },
        confirm_destructive: { type: 'boolean', description: 'Confirm a potentially destructive script' },
        timeout_ms: { type: 'number' },
        dialog: DIALOG_SCHEMA,
        prompt_text: { type: 'string' },
        frame: { type: ['number', 'string'] },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
      required: ['code'],
    },
    action: 'evaluate',
  },
  {
    name: 'fetch_with_cookies',
    description: 'Fetch URL in current page MAIN world with its cookies and session (supports relative URLs).',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string' },
        method: { type: 'string', default: 'GET' },
        headers: { type: 'object' },
        body: { type: ['string', 'object'] },
        timeout_ms: { type: 'integer', minimum: 200, maximum: 60000, default: 15000 },
        max_chars: { type: 'integer', minimum: 100, maximum: 60000, default: 20000 },
        frame: { type: ['number', 'string'] },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
      required: ['url'],
    },
    action: 'fetch_with_cookies',
  },
  {
    name: 'screenshot',
    description: 'Capture viewport, full scrollable page, or element screenshot to local file.',
    inputSchema: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['png', 'jpeg'] },
        quality: { type: 'number' },
        selector: { type: 'string' },
        full_page: { type: 'boolean', description: 'Capture full scrollable page via CDP' },
        path: { type: 'string' },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
    },
    action: 'screenshot',
  },
  {
    name: 'save_as_pdf',
    description: 'Print page to PDF via CDP and save locally.',
    inputSchema: {
      type: 'object',
      properties: {
        paper_format: { type: 'string', enum: ['letter', 'a4', 'legal', 'a3', 'tabloid'] },
        landscape: { type: 'boolean' },
        scale: { type: 'number' },
        print_background: { type: 'boolean' },
        path: { type: 'string' },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
    },
    action: 'save_as_pdf',
  },
  {
    name: 'network',
    description: 'Capture/inspect network requests (cmd: start|stop|list|detail).',
    inputSchema: {
      type: 'object',
      properties: {
        cmd: { type: 'string', enum: ['start', 'stop', 'list', 'detail'] },
        filter: { type: 'string' },
        requestId: { type: 'string' },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
      required: ['cmd'],
    },
    action: 'network',
  },
  {
    name: 'upload',
    description: 'Set local file paths on a file input via CDP.',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string' },
        files: { type: 'array', items: { type: 'string' } },
        frame: { type: ['number', 'string'] },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
      required: ['selector', 'files'],
    },
    action: 'upload',
  },
  {
    name: 'cdp',
    description: 'Send a raw CDP command via chrome.debugger.',
    inputSchema: {
      type: 'object',
      properties: {
        method: { type: 'string' },
        params: { type: 'object' },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
      required: ['method'],
    },
    action: 'cdp',
  },
  {
    name: 'detach_debugger',
    description: 'Detach chrome.debugger from a tab (or all tabs).',
    inputSchema: {
      type: 'object',
      properties: { tabId: { type: 'number' }, session: { type: 'string' } },
    },
    action: 'detach_debugger',
  },
  {
    name: 'batch',
    description: 'Run up to 30 actions in one round-trip. Prefer batch with fill_form, then include_snapshot or snapshot(delta=true) and navigate(wait_for) to avoid extra round-trips.',
    inputSchema: {
      type: 'object',
      properties: {
        steps: {
          type: 'array',
          minItems: 1,
          maxItems: 30,
          items: {
            type: 'object',
            properties: {
              action: { type: 'string' },
              args: { type: 'object' },
              capture: { type: 'boolean' },
            },
            required: ['action'],
          },
        },
        tabId: { type: 'number' },
        stop_on_error: { type: 'boolean' },
        return_mode: { type: 'string', enum: ['last', 'all'] },
        return_all: { type: 'boolean', description: 'Preserve every completed step output' },
        max_total_ms: { type: 'integer', minimum: 1000, maximum: 120000, default: 42000 },
        compact: { type: 'boolean' },
        include_snapshot: { oneOf: [{ type: 'boolean' }, { type: 'object' }], description: 'Append a compact delta snapshot after the final action' },
        timeout_ms: { type: 'number' },
        auto_attach: { type: 'boolean', description: 'Explicitly attach tabId to this session before batch writes when a prior MCP session has drifted.' },
        session: { type: 'string' },
      },
      required: ['steps'],
    },
    action: 'batch',
  },
  {
    name: 'run_script',
    description: 'Run a short async JS workflow using page.* (snapshot, readPage, find, click, fill, fillForm, hover, drag, scroll, wait, evaluate, upload, handleDialog, waitForDownload, sendKeys, fetchWithCookies, navigate, tabId, setTab) and browser.* (listTabs, tabs, open, close, batch, attachTab, navigate, sleep). NOT Playwright — do NOT call page.frames(), page.locator(), page.goto(). Return only the final concise JSON.',
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string' },
        tabId: { type: 'number' },
        timeout_ms: { type: 'integer', minimum: 500, maximum: 60000, default: 25000 },
        max_chars: { type: 'integer', minimum: 500, maximum: 60000, default: 12000 },
        auto_attach: { type: 'boolean', description: 'Explicitly attach tabId to this session before script writes when a prior MCP session has drifted.' },
        confirm_destructive: { type: 'boolean', description: 'Confirm potentially destructive actions in this script' },
        session: { type: 'string' },
      },
      required: ['code'],
    },
    action: 'run_script',
  },
  {
    name: 'modules_list', description: 'List installed scenario modules.', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, additionalProperties: false }, action: '__modules_list__',
  },
  {
    name: 'modules_search', description: 'Search installed scenario modules.', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, additionalProperties: false }, action: '__modules_search__',
  },
  {
    name: 'modules_activate', description: 'Activate a scenario module and expose its tools.', inputSchema: { type: 'object', properties: { name: { type: 'string' }, approve_cdp: { type: 'boolean' } }, required: ['name'], additionalProperties: false }, action: '__modules_activate__',
  },
  {
    name: 'modules_deactivate', description: 'Deactivate a scenario module.', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false }, action: '__modules_deactivate__',
  },
];

const MODULE_META = new Set(['modules_list', 'modules_search', 'modules_activate', 'modules_deactivate']);
const CAP_TOOL_NAMES = { motion: new Set(['motion_observe', 'motion_test']), capture: new Set(['screenshot', 'save_as_pdf', 'upload', 'wait_for_download']), network: new Set(['network']), cdp: new Set(['cdp', 'detach_debugger', 'wake_tab']), tabs: new Set(['wake_tab', 'find_tab', 'list_tabs', 'close_tab', 'close_session', 'mark_tab']), script: new Set(['run_script']) };
function initialTools() {
  let names = TOOLSET === 'core' ? new Set(['browser_status', 'navigate', 'list_browser_tabs', 'attach_tab', 'finish_browser_work', 'snapshot', 'find', 'read_page', 'wait', 'click', 'fill', 'fill_form', 'scroll', 'evaluate', 'batch']) : TOOLSET === 'full' ? new Set(TOOLS.map(t => t.name)) : new Set(SLIM_TOOL_NAMES);
  for (const [cap, set] of Object.entries(CAP_TOOL_NAMES)) if (MCP_CAPS.has(cap)) for (const n of set) names.add(n);
  if (TOOLSET !== 'full') for (const n of MODULE_META) names.add(n); else for (const n of MODULE_META) names.delete(n);
  return names;
}
let runScriptIllegalApiStreak = 0;
let runScriptCircuitOpen = false;
let ACTIVE_TOOLS = TOOLS.filter(t => initialTools().has(t.name));
const TOOL_BY_NAME = new Map();
function refreshTools() {
  ACTIVE_TOOLS = TOOLS
    .filter((t) => initialTools().has(t.name) && !(runScriptCircuitOpen && t.name === 'run_script'))
    .concat(moduleManager.toolDefinitions());
  TOOL_BY_NAME.clear();
  for (const t of ACTIVE_TOOLS) TOOL_BY_NAME.set(t.name, t);
}
refreshTools();

// Keep the HTTP socket open longer than the daemon's own budget, so the daemon can always
// answer with structured timeout/partial-batch JSON before this adapter gives up.
function commandSocketTimeoutMs(action, args) {
  const requested = Number(args?.timeout_ms ?? args?.timeoutMs) > 0 ? Number(args.timeout_ms ?? args.timeoutMs) : 0;
  if (action === 'batch') return Math.min(requested || 90000, 120000) + 10000;
  return (requested ? Math.min(requested + 10000, 90000) : 45000) + 10000;
}
function normalizeCommandArgs(args) {
  const out = { ...(args || {}) };
  const aliases = { timeoutMs: 'timeout_ms', maxChars: 'max_chars', observeChanges: 'observe_changes', settleMs: 'settle_ms', waitUntil: 'wait_until', wakeBackground: 'wake_background', new_tab: 'newTab', tab_id: 'tabId' };
  for (const [alias, key] of Object.entries(aliases)) {
    if (Object.hasOwn(out, alias) && !Object.hasOwn(out, key)) out[key] = out[alias];
    if (alias !== key) delete out[alias];
  }
  return out;
}

function writeRpc(obj) {
  if (process.stdout.destroyed || process.stdout.writableEnded) return;
  try {
    process.stdout.write(JSON.stringify(obj) + '\n');
  } catch {
    // A broken stdout means the client has gone away; stop writing silently.
  }
}

function contextOrigin(args) { return typeof args?.origin === 'string' ? args.origin : ''; }

function addAvailableModules(reply) {
  if (!reply?.ok) return reply;
  const url = reply.data?.url || reply.url;
  if (!url) return reply;
  const available = moduleManager.matchOrigin(url).filter(module => !module.active);
  if (!available.length) return reply;
  if (reply.data && typeof reply.data === 'object') { reply.data.available_modules = available; reply.data.module_hint = 'Call modules_activate(name) to load matching scenario module tools on demand.'; }
  else { reply.available_modules = available; reply.module_hint = 'Call modules_activate(name) to load matching scenario module tools on demand.'; }
  return reply;
}

async function verifiedModuleOrigin(moduleName, args, session) {
  const rec = moduleManager.get(moduleName);
  if (rec?.manifest?.allowedOrigins?.includes('*')) return null;
  try {
    const listed = await httpJson('POST', '/command', { action: 'list_tabs', args: {}, session }, 8000);
    const tabs = listed?.data?.tabs || listed?.tabs || [];
    const target = args?.tabId != null ? tabs.find(tab => Number(tab.tabId) === Number(args.tabId)) : tabs.find(tab => tab.active) || tabs[0];
    if (!target?.url) return null;
    return new URL(target.url).origin;
  } catch { return null; }
}

async function handleRequest(msg) {
  const { id, method, params } = msg;

  if (method === 'initialize') {
    return writeRpc({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'tabbeam-browser', version: PKG_VERSION },
      },
    });
  }

  if (method === 'notifications/initialized') {
    return;
  }

  if (method === 'ping') {
    return writeRpc({ jsonrpc: '2.0', id, result: {} });
  }

  if (method === 'tools/list') {
    return writeRpc({
      jsonrpc: '2.0',
      id,
      result: {
        tools: ACTIVE_TOOLS.map(({ name, description, inputSchema, annotations }) => ({
          name,
          description,
          inputSchema,
          annotations: annotations || TOOL_ANNOTATIONS[name],
        })),
      },
    });
  }

  if (method === 'tools/call') {
    const toolName = params?.name;
    if (toolName === 'run_script' && runScriptCircuitOpen) {
      const payload = {
        ok: false,
        circuit_broken: true,
        error: {
          code: 'script_circuit_open',
          message: 'run_script is disabled for this session after consecutive script_illegal_api errors; use atomic tools (snapshot, click, fill, batch) instead.',
        },
      };
      return writeRpc({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: JSON.stringify(payload) }] } });
    }
    refreshTools();
    const tool = TOOL_BY_NAME.get(toolName);
    if (!tool) {
      const rawToolName = String(toolName || ''); const separator = rawToolName.indexOf('__'); const moduleName = separator >= 0 ? rawToolName.slice(0, separator) : rawToolName.split('.')[0];
      const knownModule = moduleManager.get(moduleName);
      const payload = knownModule ? { ok: false, error: { code: 'module_not_active', message: `Module '${moduleName}' is not active`, module: moduleName, version: knownModule.manifest?.version || null, recoverable: true, traceId: crypto.randomUUID() } } : { ok: false, error: { code: 'unknown_tool', message: `Unknown tool: ${toolName}` } };
      return writeRpc({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: JSON.stringify(payload) }] } });
    }

    const args = normalizeCommandArgs(params?.arguments || {});
    const session = typeof args.session === 'string' && args.session.trim() ? args.session.trim() : DEFAULT_SESSION;
    delete args.session;

    try {
      let reply;
      if (tool.action === '__sleep__') {
        const ms = Number(args.ms);
        if (!Number.isInteger(ms) || ms < 100 || ms > 300000) throw new Error('sleep ms must be an integer between 100 and 300000');
        await new Promise((resolve) => setTimeout(resolve, ms));
        reply = { ok: true, slept_ms: ms };
      }
      else if (tool.action === '__modules_list__' || tool.action === '__modules_search__') reply = { ok: true, modules: moduleManager.list(args.query || '') };
      else if (tool.action === '__modules_activate__') { reply = await moduleManager.activate(args.name, { approveCdp: args.approve_cdp === true }); refreshTools(); process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' }) + '\n'); }
      else if (tool.action === '__modules_deactivate__') { reply = moduleManager.deactivate(args.name); refreshTools(); process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' }) + '\n'); }
      else if (tool.module) { const moduleName = tool.module; const verifiedOrigin = await verifiedModuleOrigin(moduleName, args, session); reply = await moduleManager.call(toolName, args, { origin: verifiedOrigin, capability: args.capability, command: async (action, commandArgs, commandContext = {}) => httpJson('POST', '/command', { action, args: commandArgs, session, origin: commandContext.origin, capability: commandContext.capability }, commandSocketTimeoutMs(action, commandArgs)) }); }
      else reply = tool.action === '__status__' ? await httpJson('GET', '/status', null, 8000) : await httpJson('POST', '/command', { action: tool.action, args, session }, commandSocketTimeoutMs(tool.action, args));
      if (tool.action === 'navigate' || tool.action === 'attach_tab') reply = addAvailableModules(reply);

      if (tool.action === 'run_script') {
        if (reply?.ok) {
          runScriptIllegalApiStreak = 0;
        } else if (reply?.error?.code === 'script_illegal_api') {
          runScriptIllegalApiStreak += 1;
          if (runScriptIllegalApiStreak >= 2) {
            runScriptCircuitOpen = true;
            refreshTools();
            writeRpc({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
            reply = {
              ...reply,
              circuit_broken: true,
              degrade_hint: 'run_script disabled for this session after 2 consecutive script_illegal_api errors. Switch to atomic tools: snapshot, click, fill, batch.',
              error: {
                ...reply.error,
                circuit_broken: true,
              },
            };
          }
        }
      }

      const isError = reply?.ok === false;
      return writeRpc({
        jsonrpc: '2.0',
        id,
        result: {
          isError,
          content: [{ type: 'text', text: JSON.stringify(reply) }],
        },
      });
    } catch (err) {
      const message = errorMessage(err);
      const isTimeout = message.toLowerCase().includes('timeout');
      return writeRpc({
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ok: false,
                error: {
                  code: isTimeout ? 'timeout' : 'daemon_unreachable',
                  message: isTimeout
                    ? `Tabbeam Browser command timed out waiting for http://${DAEMON_HOST}:${DAEMON_PORT}: ${message}`
                    : `Tabbeam Browser daemon is not running or unreachable at http://${DAEMON_HOST}:${DAEMON_PORT} (${err?.code || message}). Start it in a terminal with "npx -y tabbeam-browser" (or "npm start" in a clone), or verify TABBEAM_BROWSER_HOST / TABBEAM_BROWSER_PORT.`,
                },
              }),
            },
          ],
        },
      });
    }
  }

  if (id !== undefined && id !== null) {
    writeRpc({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

function enqueueToolCall(msg) {
  const targetTool = TOOL_BY_NAME.get(msg?.params?.name);
  if (targetTool?.action === '__sleep__' || targetTool?.action === '__status__') return handleRequest(msg);
  const rawSession = msg?.params?.arguments?.session;
  const session = typeof rawSession === 'string' && rawSession.trim() ? rawSession.trim() : DEFAULT_SESSION;
  const previous = toolCallQueues.get(session) || Promise.resolve();
  const current = previous.catch(() => {}).then(() => handleRequest(msg));
  toolCallQueues.set(session, current);
  current.finally(() => {
    if (toolCallQueues.get(session) === current) toolCallQueues.delete(session);
  }).catch(() => {});
  return current;
}

let shuttingDown = false;
const shutdown = () => {
  if (shuttingDown) return;
  shuttingDown = true;
  try { rl.close(); } catch {}
  process.exit(0);
};
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
// The client closing stdin is the normal MCP shutdown signal.
rl.on('close', shutdown);

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }
  const request = msg.method === 'tools/call' ? enqueueToolCall(msg) : handleRequest(msg);
  request.catch((err) => {
    if (msg?.id !== undefined) {
      writeRpc({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32603, message: err.message },
      });
    }
  });
});
