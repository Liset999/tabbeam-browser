#!/usr/bin/env node
import http from 'node:http';
import readline from 'node:readline';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { resolveConfig } from './config.mjs';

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

const TOOLS = [
  {
    name: 'browser_status',
    description: 'Check Tabbeam Browser daemon and Chrome extension connection status.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    action: '__status__',
  },
  {
    name: 'navigate',
    description: 'Open or navigate a Chrome tab in the designated profile. Does NOT create tab groups unless group_title is explicitly given. Defaults to background=true for newTab so user focus is not stolen.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string' },
        newTab: { type: 'boolean', description: 'Open a new tab instead of navigating current tab' },
        background: { type: 'boolean', description: 'Open new tab in background (default true)' },
        tabId: { type: 'number', description: 'Target existing tabId' },
        group_title: { type: 'string', description: 'Optional tab group title (omit to avoid tab group clutter)' },
        session: { type: 'string' },
      },
      required: ['url'],
    },
    action: 'navigate',
  },
  {
    name: 'find_tab',
    description: 'Find and select a tab by URL host/prefix in this session, or active:true for the current foreground tab.',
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
    description: 'List tabs tracked in the current session.',
    inputSchema: {
      type: 'object',
      properties: { session: { type: 'string' } },
    },
    action: 'list_tabs',
  },
  {
    name: 'list_browser_tabs',
    description: 'List all tabs across all windows in this designated Chrome profile.',
    inputSchema: { type: 'object', properties: {} },
    action: 'list_browser_tabs',
  },
  {
    name: 'attach_tab',
    description: 'Attach an existing browser tabId to this session without changing foreground focus.',
    inputSchema: {
      type: 'object',
      properties: { tabId: { type: 'number' }, session: { type: 'string' } },
      required: ['tabId'],
    },
    action: 'attach_tab',
  },
  {
    name: 'close_tab',
    description: 'Close a tab by tabId (or the current session tab).',
    inputSchema: {
      type: 'object',
      properties: { tabId: { type: 'number' }, session: { type: 'string' } },
    },
    action: 'close_tab',
  },
  {
    name: 'close_session',
    description: 'Close temporary tabs opened by this session (preserves borrowed tabs).',
    inputSchema: {
      type: 'object',
      properties: { mode: { type: 'string' }, session: { type: 'string' } },
    },
    action: 'close_session',
  },
  {
    name: 'mark_tab',
    description: 'Mark current/specified tab as deliverable or handoff so finish_browser_work retains it.',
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
    description: 'Close the temporary tabs opened in this session, while keeping borrowed tabs and tabs marked deliverable/handoff. Note: the session defaults to one per MCP process, so parallel agents do not close each other\'s tabs.',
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
    description: 'Take a lightweight semantic/ARIA snapshot with @e refs of the current or specified tab (no debugger banner needed).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        ref: { type: 'string' },
        format: { type: 'string', enum: ['tree', 'aria'] },
        max_chars: { type: 'number' },
        cursor: { type: 'string' },
        session: { type: 'string' },
      },
    },
    action: 'snapshot',
  },
  {
    name: 'find',
    description: 'Search interactive elements on the page by text/role/placeholder and return matching @e refs.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
      required: ['query'],
    },
    action: 'find',
  },
  {
    name: 'read_page',
    description: 'Read clean document text from the current or specified tab (or embedded frame).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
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
    description: 'Wait until selector, text, or text_gone condition is satisfied (with optional snapshot).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        selector: { type: 'string' },
        text: { type: 'string' },
        text_gone: { type: 'string' },
        frame: { type: 'string' },
        timeout_ms: { type: 'number' },
        snapshot: { type: 'boolean' },
        session: { type: 'string' },
      },
    },
    action: 'wait',
  },
  {
    name: 'click',
    description: 'Click once. Optionally wait for a visible CSS target and return its scoped snapshot with reusable refs.',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string' },
        wait_for: { type: 'string', description: 'CSS selector for the menu, panel, or option revealed by the click' },
        timeout_ms: { type: 'integer', minimum: 500, maximum: 60000 },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
      required: ['selector'],
    },
    action: 'click',
  },
  {
    name: 'hover',
    description: 'Move the real trusted pointer over an element (@e ref or CSS selector) via chrome.debugger to trigger hover states, menus, and CSS transitions.',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'CSS selector or @e ref to hover' },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
      required: ['selector'],
    },
    action: 'hover',
  },
  {
    name: 'scroll',
    description: 'Scroll smoothly to a target ("top", "bottom", or CSS/@e selector) or by delta_y pixels using stepped mouseWheel events. Returns { scrollY, maxScrollY, scrollPercent }.',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Optional scroll target: "top", "bottom", or CSS/@e selector (scrolls smoothly into view)' },
        delta_y: { type: 'number', default: 400, description: 'Scroll delta in px when "to" is omitted (negative scrolls up)' },
        steps: { type: 'integer', minimum: 1, maximum: 100, default: 1, description: 'Split delta_y into N smooth mouseWheel increments' },
        interval_ms: { type: 'integer', minimum: 0, maximum: 200, default: 35, description: 'Delay in ms between mouseWheel steps' },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
    },
    action: 'scroll',
  },
  {
    name: 'motion_observe',
    description: 'Decoupled animation observer (cmd: start | stop) that records requestAnimationFrame curves (with scrollY), CSS transitions, and Web Animations API recipes (with trigger_ms, scroll_y, scroll_percent) while you compose any interaction sequence (hover, scroll, click, fill, send_keys, batch). Requires a visible foreground tab (open it with navigate background:false), because Chrome pauses requestAnimationFrame in hidden tabs.',
    inputSchema: {
      type: 'object',
      properties: {
        cmd: { type: 'string', enum: ['start', 'stop'], description: 'Start or stop the motion observer' },
        target: { type: 'string', default: 'body', description: 'Observed element or container CSS selector / @e ref (default "body")' },
        include_subtree: { type: 'boolean', default: true, description: 'Capture animations on descendant elements (stagger/choreography)' },
        max_duration_ms: { type: 'integer', minimum: 300, maximum: 30000, default: 15000, description: 'Safety auto-stop timeout in ms (default 15000, max 30000)' },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
      required: ['cmd'],
    },
    action: 'motion_observe',
  },
  {
    name: 'motion_test',
    description: 'Inspect continuous frontend animations at native requestAnimationFrame rate (60/120fps) via click, hover, or scroll. Returns frame-by-frame motion curves, overshoot summary, CSS transition rules, and Web Animations API recipes (duration, delay, easing, keyframes) across the target subtree.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['click', 'hover', 'scroll'], default: 'click', description: 'Trigger interaction type' },
        trigger: { type: 'string', description: 'CSS selector or @e ref to click/hover (optional for scroll)' },
        target: { type: 'string', description: 'Observed element or container CSS selector / @e ref' },
        scroll_y: { type: 'number', default: 400, description: 'Scroll deltaY in px when action="scroll"' },
        include_subtree: { type: 'boolean', default: true, description: 'Capture animations on descendant elements (stagger/choreography)' },
        duration_ms: { type: 'integer', minimum: 300, maximum: 5000, default: 1800 },
        settle_ms: { type: 'integer', minimum: 50, default: 200 },
        screenshots: { type: 'boolean', default: true },
        tabId: { type: 'number' }, session: { type: 'string' },
      },
      required: ['target'],
    },
    action: 'motion_test',
  },
  {
    name: 'mouse_click',
    description: 'Dispatch real trusted pointer events via chrome.debugger on an @e ref or CSS selector.',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string' },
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
    description: 'Clear and fill <input>, <textarea>, <select> (by option value or visible text), or [contenteditable] rich editors by @e ref or CSS selector.',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string' },
        value: { type: 'string' },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
      required: ['selector', 'value'],
    },
    action: 'fill',
  },
  {
    name: 'send_keys',
    description: 'Send keyboard keys (Enter, Escape, Tab, ArrowLeft, Delete, Home, End, PageUp/Down, F1-F12, Mod+A, punctuation, etc.) or insert literal text via chrome.debugger.',
    inputSchema: {
      type: 'object',
      properties: {
        keys: { type: 'string', description: 'Key or shortcut chord such as "Enter", "ArrowLeft", "Mod+A", "Shift+Tab"' },
        text: { type: 'string', description: 'Optional literal text to insert via Input.insertText (supports Unicode / multi-character typing)' },
        repeat: { type: 'number' },
        focus_emulation: { type: 'boolean' },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
    },
    action: 'send_keys',
  },
  {
    name: 'evaluate',
    description: 'Execute JavaScript in the target page MAIN world (supports async/await IIFEs, no debugger banner).',
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string' },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
      required: ['code'],
    },
    action: 'evaluate',
  },
  {
    name: 'screenshot',
    description: 'Capture viewport, full scrollable page, or element screenshot and save to a local file path.',
    inputSchema: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['png', 'jpeg'] },
        quality: { type: 'number' },
        selector: { type: 'string' },
        full_page: { type: 'boolean', description: 'Capture the full scrollable page beyond the viewport via CDP' },
        path: { type: 'string' },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
    },
    action: 'screenshot',
  },
  {
    name: 'save_as_pdf',
    description: 'Print current page to PDF via chrome.debugger and save to a local file path.',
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
    description: 'Capture/inspect network requests on a tab (cmd: start | stop | list | detail).',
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
    description: 'Set local file paths on a file input element via chrome.debugger.',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string' },
        files: { type: 'array', items: { type: 'string' } },
        tabId: { type: 'number' },
        session: { type: 'string' },
      },
      required: ['selector', 'files'],
    },
    action: 'upload',
  },
  {
    name: 'cdp',
    description: 'Send a raw Chrome DevTools Protocol command via chrome.debugger.',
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
    description: 'Detach chrome.debugger from a tab (or all attached tabs) to remove the Chrome debugging banner.',
    inputSchema: {
      type: 'object',
      properties: { tabId: { type: 'number' }, session: { type: 'string' } },
    },
    action: 'detach_debugger',
  },
  {
    name: 'batch',
    description: 'Run multiple browser actions sequentially in a single round-trip to cut latency and LLM token cost. Automatically propagates tabId from navigate/find_tab/attach_tab to later steps. Defaults to return_mode="last" (compact); set capture:true on any intermediate step to keep its output.',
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
              action: { type: 'string', description: 'Action name (e.g. navigate, fill, click, wait, snapshot, evaluate, finish_browser_work)' },
              args: { type: 'object', description: 'Arguments for this action' },
              capture: { type: 'boolean', description: 'Include this step data in captured[] when return_mode is "last"' },
            },
            required: ['action'],
          },
        },
        tabId: { type: 'number' },
        stop_on_error: { type: 'boolean', description: 'Stop on first failed step (default true)' },
        return_mode: { type: 'string', enum: ['last', 'all'], description: 'Default "last" for minimal token payload' },
        timeout_ms: { type: 'number' },
        session: { type: 'string' },
      },
      required: ['steps'],
    },
    action: 'batch',
  },
];

const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

// Keep the HTTP socket open longer than the daemon's own budget, so the daemon can always
// answer with structured timeout/partial-batch JSON before this adapter gives up.
function commandSocketTimeoutMs(action, args) {
  const requested = Number(args?.timeout_ms) > 0 ? Number(args.timeout_ms) : 0;
  if (action === 'batch') return Math.min(requested || 90000, 120000) + 10000;
  return (requested ? Math.min(requested + 10000, 90000) : 45000) + 10000;
}

function writeRpc(obj) {
  if (process.stdout.destroyed || process.stdout.writableEnded) return;
  try {
    process.stdout.write(JSON.stringify(obj) + '\n');
  } catch {
    // A broken stdout means the client has gone away; stop writing silently.
  }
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
        tools: TOOLS.map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema,
        })),
      },
    });
  }

  if (method === 'tools/call') {
    const toolName = params?.name;
    const tool = TOOL_BY_NAME.get(toolName);
    if (!tool) {
      return writeRpc({
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: `Unknown tool: ${toolName}` }],
        },
      });
    }

    const args = { ...(params?.arguments || {}) };
    const session = typeof args.session === 'string' && args.session.trim() ? args.session.trim() : DEFAULT_SESSION;
    delete args.session;

    try {
      const reply =
        tool.action === '__status__'
          ? await httpJson('GET', '/status', null, 8000)
          : await httpJson('POST', '/command', { action: tool.action, args, session }, commandSocketTimeoutMs(tool.action, args));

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
      const isTimeout = String(err?.message || '').toLowerCase().includes('timeout');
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
                    ? `Tabbeam Browser command timed out waiting for http://${DAEMON_HOST}:${DAEMON_PORT}: ${err.message}`
                    : `Tabbeam Browser daemon is not running or unreachable at http://${DAEMON_HOST}:${DAEMON_PORT} (${err.code || err.message}). Start it in a terminal with "npx -y tabbeam-browser" (or "npm start" in a clone), or verify TABBEAM_BROWSER_HOST / TABBEAM_BROWSER_PORT.`,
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
  handleRequest(msg).catch((err) => {
    if (msg?.id !== undefined) {
      writeRpc({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32603, message: err.message },
      });
    }
  });
});
