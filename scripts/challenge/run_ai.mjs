#!/usr/bin/env node
// Scheme B: AI-driven browser capability challenge runner using DeepSeek via Magpie gateway + Tabbeam tools.
// Usage: node scripts/challenge/run_ai.mjs [--rounds 1] [--cursor auto|off|on] [--rss] [--delta] [--levels L1_long_form,...] [--out docs/assets/challenge-ai-tabbeam-deepseek.json]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { startChallengeServer, LEVELS } from './server.mjs';
import { checkTabbeamStatus, TabbeamSession, measureRound, totalLeaks } from './tabbeam_client.mjs';

const LLM_BASE_URL = process.env.CHALLENGE_LLM_BASE_URL || 'http://127.0.0.1:3425/v1';
const LLM_API_KEY = process.env.CHALLENGE_LLM_API_KEY || 'magpie';
const LLM_MODEL = process.env.CHALLENGE_LLM_MODEL || 'qy-ai/qy-deepseek-flash';

const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};
const ROUNDS = Math.max(1, Number(opt('--rounds', 1)));
const CURSOR = opt('--cursor', argv.includes('--cursor') ? '' : 'auto');
if (!['auto', 'on', 'off'].includes(CURSOR)) throw new Error('--cursor expects auto, on or off');
const ENABLE_BATCH = !process.argv.includes('--no-batch');
const WITH_SCRIPT = process.argv.includes('--with-script');
const ENABLE_POST_ACTION_DIFF = process.argv.includes('--post-action-diff');
const ENABLE_NO_DIFF_PROMPT = process.argv.includes('--no-diff-prompt');
const ENABLE_PRUNE_HISTORY = process.argv.includes('--prune-history');
const ENABLE_DELTA = process.argv.includes('--delta') && !ENABLE_POST_ACTION_DIFF;
const REQUEST_FUSE_FIRST_OBSERVATION = argv.includes('--fuse-first-observation');
const DISABLE_FUSE_FIRST_OBSERVATION = argv.includes('--no-fuse-first-observation');
const REQUEST_L1_BOUNDED_BATCH = argv.includes('--l1-bounded-batch');
const DISABLE_L1_BOUNDED_BATCH = argv.includes('--no-l1-bounded-batch');
if (REQUEST_FUSE_FIRST_OBSERVATION && DISABLE_FUSE_FIRST_OBSERVATION) {
  throw new Error('Cannot combine --fuse-first-observation and --no-fuse-first-observation');
}
if (REQUEST_L1_BOUNDED_BATCH && DISABLE_L1_BOUNDED_BATCH) {
  throw new Error('Cannot combine --l1-bounded-batch and --no-l1-bounded-batch');
}
const ENABLE_FUSE_FIRST_OBSERVATION = ENABLE_BATCH && !DISABLE_FUSE_FIRST_OBSERVATION;
const ENABLE_L1_BOUNDED_BATCH = ENABLE_BATCH && !DISABLE_L1_BOUNDED_BATCH;
if (argv.includes('--no-scroll-progress-grace') && argv.includes('--scroll-progress-grace')) {
  throw new Error('Use only one of --no-scroll-progress-grace and --scroll-progress-grace');
}
export const SCROLL_PROGRESS_GRACE_MODE = argv.includes('--no-scroll-progress-grace') ? 'disabled'
  : argv.includes('--scroll-progress-grace') ? 'forced' : 'default';
const OUT = opt('--out', path.resolve('docs/assets/challenge-ai-tabbeam-deepseek-v1.4.6.json'));
const FILTER = opt('--levels', '')
  ? new Set(opt('--levels', '').split(',').map((s) => s.trim()).filter(Boolean))
  : null;

const BASE_AI_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'snapshot',
      description: 'Compact @e ref tree + <select> options (Shadow DOM & iframes).',
      parameters: {
        type: 'object',
        properties: {
          interactive: { type: 'boolean' },
          selector: { type: 'string' },
          delta: { oneOf: [{ type: 'boolean' }, { type: 'string', enum: ['auto'] }] },
          tabId: { type: 'number' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_page',
      description: 'Page text or mode="structured" JSON.',
      parameters: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['text', 'structured'] },
          max_chars: { type: 'number' },
          tabId: { type: 'number' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find',
      description: 'Find by text/role/selector; returns @e ref.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          tabId: { type: 'number' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fill',
      description: 'Fill input/select/contenteditable (type=true for keydown).',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string' },
          value: { type: 'string' },
          type: { type: 'boolean' },
          observe_changes: { type: 'boolean' },
          tabId: { type: 'number' },
        },
        required: ['selector', 'value'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'click',
      description: 'Click selector/@e (returns opened_tabs if popup; dialog="accept"|"dismiss" for JS confirm; force=true bypasses occlusion).',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string' },
          force: { type: 'boolean' },
          dialog: { type: 'string', enum: ['accept', 'dismiss'] },
          observe_changes: { type: 'boolean' },
          tabId: { type: 'number' },
        },
        required: ['selector'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'hover',
      description: 'Hover selector/@e.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string' },
          tabId: { type: 'number' },
        },
        required: ['selector'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'drag',
      description: 'Drag source to target or delta_x/delta_y.',
      parameters: {
        type: 'object',
        properties: {
          source: { type: 'string' },
          target: { type: 'string' },
          delta_x: { type: 'number' },
          delta_y: { type: 'number' },
          tabId: { type: 'number' },
        },
        required: ['source'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'wait_for_download',
      description: 'Wait for download; read_text=true returns text.',
      parameters: {
        type: 'object',
        properties: {
          read_text: { type: 'boolean' },
          timeout_ms: { type: 'number' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'handle_dialog',
      description: 'Accept/dismiss JS dialog.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['accept', 'dismiss'] },
          tabId: { type: 'number' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'wait',
      description: 'Wait for selector or text.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string' },
          text: { type: 'string' },
          timeout_ms: { type: 'number' },
          tabId: { type: 'number' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'scroll',
      description: 'Scroll to top/bottom/selector or delta_y; pass until_selector/until_text to scroll until matched.',
      parameters: {
        type: 'object',
        properties: {
          to: { type: 'string' },
          delta_y: { type: 'number' },
          until_selector: { type: 'string' },
          until_text: { type: 'string' },
          max_scrolls: { type: 'integer' },
          tabId: { type: 'number' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'evaluate',
      description: 'Run JS in page MAIN world.',
      parameters: {
        type: 'object',
        properties: {
          code: { type: 'string' },
          tabId: { type: 'number' },
        },
        required: ['code'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'upload',
      description: 'Upload files to <input type="file">.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string' },
          files: { type: 'array', items: { type: 'string' } },
          tabId: { type: 'number' },
        },
        required: ['selector', 'files'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_browser_tabs',
      description: 'List open tabs.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          limit: { type: 'number' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'attach_tab',
      description: 'Attach tabId.',
      parameters: {
        type: 'object',
        properties: { tabId: { type: 'number' } },
        required: ['tabId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'send_keys',
      description: 'Send keys or text.',
      parameters: {
        type: 'object',
        properties: {
          keys: { type: 'string' },
          text: { type: 'string' },
          tabId: { type: 'number' },
        },
      },
    },
  },
];

const RUN_SCRIPT_AI_TOOL = {
  type: 'function',
  function: {
    name: 'run_script',
    description: 'Optional async JS workflow via page.*/browser.* in one call.',
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string' },
        tabId: { type: 'number' },
      },
      required: ['code'],
    },
  },
};

const BATCH_AI_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'fill_form',
      description: 'Fill multiple fields and optionally click submit.',
      parameters: {
        type: 'object',
        properties: {
          fields: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                selector: { type: 'string' },
                value: { type: 'string' },
                type: { type: 'boolean' },
              },
              required: ['selector', 'value'],
            },
          },
          submit: { type: 'string' },
          observe_changes: { type: 'boolean' },
          tabId: { type: 'number' },
        },
        required: ['fields'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'batch',
      description: 'Run <=30 same-tab steps (compact=true, capture=true on reads, include_snapshot=true for delta).',
      parameters: {
        type: 'object',
        properties: {
          steps: {
            type: 'array',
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
          compact: { type: 'boolean' },
          include_snapshot: { type: 'boolean' },
          tabId: { type: 'number' },
        },
        required: ['steps'],
      },
    },
  },
];

const AI_TOOLS = [
  ...BASE_AI_TOOLS,
  ...(ENABLE_BATCH ? BATCH_AI_TOOLS : []),
  ...(WITH_SCRIPT ? [RUN_SCRIPT_AI_TOOL] : []),
];

export function applySnapshotDeltaDefault(name, args, enabled) {
  if (enabled && name === 'snapshot' && args.delta == null) return { ...args, delta: 'auto' };
  return args;
}

export function applyScrollProgressGrace(levelId, action, args, mode = SCROLL_PROGRESS_GRACE_MODE) {
  if (mode === 'forced' && levelId !== 'L4_async_lazy') return args;
  if (action === 'scroll' && (args?.until_selector || args?.until_text)) {
    if (mode === 'default') {
      if (!Object.hasOwn(args, 'stall_grace_ms')) return args;
      const { stall_grace_ms, ...rest } = args;
      return rest;
    }
    return { ...args, stall_grace_ms: mode === 'disabled' ? 0 : 1000 };
  }
  if (action === 'batch' && Array.isArray(args?.steps)) {
    const steps = args.steps.map((step) => {
      if (step?.action !== 'scroll') return step;
      const updated = applyScrollProgressGrace(levelId, step.action, step.args, mode);
      return updated === step.args ? step : { ...step, args: updated };
    });
    return steps.some((step, index) => step !== args.steps[index]) ? { ...args, steps } : args;
  }
  return args;
}

export function applyPostActionDiffDefault(name, args, enabled) {
  if (!enabled) return args;
  if (['click', 'fill', 'fill_form'].includes(name) && args.observe_changes == null) {
    return { ...args, observe_changes: true };
  }
  if (name === 'batch' && Array.isArray(args.steps)) {
    return { ...args, steps: args.steps.map((step) => ({
      ...step,
      args: applyPostActionDiffDefault(step.action, step.args || {}, true),
    })) };
  }
  return args;
}

export function pruneStaleObservations(messages) {
  if (!Array.isArray(messages)) return [];
  const toolNamesById = new Map();
  for (const message of messages) {
    if (message?.role !== 'assistant' || !Array.isArray(message.tool_calls)) continue;
    for (const toolCall of message.tool_calls) {
      const id = toolCall?.id;
      const name = toolCall?.function?.name;
      if (id && typeof name === 'string') toolNamesById.set(id, name);
    }
  }
  const latestLargeObservation = new Map();
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (message?.role !== 'tool' || typeof message.content !== 'string' || message.content.length <= 300) continue;
    const action = toolNamesById.get(message.tool_call_id) || message.name;
    if (action !== 'snapshot' && action !== 'read_page') continue;
    let payload;
    try { payload = JSON.parse(message.content); } catch { continue; }
    if (!payload || payload.ok !== true || Object.hasOwn(payload, 'error')) continue;
    latestLargeObservation.set(action, index);
  }
  return messages.map((message, index) => {
    if (message?.role !== 'tool' || typeof message.content !== 'string' || message.content.length <= 300) return message;
    const action = toolNamesById.get(message.tool_call_id) || message.name;
    if (action !== 'snapshot' && action !== 'read_page') return message;
    if (latestLargeObservation.get(action) === index) return message;
    let payload;
    try { payload = JSON.parse(message.content); } catch { return message; }
    if (!payload || payload.ok !== true || Object.hasOwn(payload, 'error')) return message;
    const chars = message.content.length;
    const replacement = `[pruned older ${action}: ${chars} chars, superseded by newer observation]`;
    return { ...message, content: replacement };
  });
}

const FIRST_OBSERVATION_PATTERNS = ['fused_batch', 'separate_turns', 'snapshot_only', 'read_page_only', 'none', 'other'];
const DIAGNOSTIC_ACTIONS = new Set([
  'navigate', 'snapshot', 'read_page', 'find', 'fill', 'click', 'hover', 'drag', 'wait_for_download',
  'handle_dialog', 'wait', 'scroll', 'evaluate', 'upload', 'list_browser_tabs', 'attach_tab', 'send_keys', 'batch', 'run_script',
]);

export function classifyFirstObservationPattern(turns = []) {
  const getCalls = (turn) => Array.isArray(turn) ? turn : turn?.tool_calls || [];
  const actions = (call) => call.action === 'batch'
    ? call.steps || call.args_summary?.steps?.map((step) => step.action) || []
    : [call.action];
  const isRead = (action) => action === 'snapshot' || action === 'read_page';
  const firstTurn = getCalls(turns[0]);
  if (firstTurn.some((call) => call.action === 'batch' && (
    call.steps?.includes('snapshot') && call.steps.includes('read_page')
    || call.args_summary?.steps?.some((step) => step.action === 'snapshot')
      && call.args_summary.steps.some((step) => step.action === 'read_page')
  ))) {
    return 'fused_batch';
  }
  const initial = firstTurn.flatMap(actions);
  const reads = new Set(initial.filter(isRead));
  if (!reads.size) return turns.some((turn) => getCalls(turn).some((call) => actions(call).some(isRead))) ? 'other' : 'none';
  if (reads.size > 1) return 'other';
  const first = initial.find(isRead);
  const next = getCalls(turns[1])[0];
  const following = next && actions(next)[0];
  if (initial.at(-1) === first && isRead(following) && following !== first) return 'separate_turns';
  return first === 'snapshot' ? 'snapshot_only' : 'read_page_only';
}

const enumValue = (value, allowed) => (allowed.includes(value) ? value : null);
const hasValue = (value) => value !== undefined && value !== null && value !== '';
const finiteNumber = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null;

function sourceFeatures(source) {
  const code = typeof source === 'string' ? source : '';
  return {
    char_count: code.length,
    line_count: code ? code.split(/\r\n|\r|\n/).length : 0,
    has_await: /\bawait\b/.test(code),
    has_timer: /\bsetTimeout\s*\(|\bsetInterval\s*\(/.test(code),
    has_raf: /\brequestAnimationFrame\s*\(/.test(code),
    has_mutation_observer: /\bMutationObserver\b/.test(code),
    has_dom_query: /\b(?:querySelector(?:All)?|getElementById|getElementsBy(?:ClassName|TagName))\s*\(/.test(code),
    has_scroll: /\b(?:scrollTo|scrollBy|scrollIntoView)\s*\(/.test(code),
    has_loop: /\b(?:for|while)\s*(?:\(|\b)|\bdo\s*\{/.test(code),
  };
}

export function summarizeToolArgs(action, args = {}) {
  const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  if (action === 'evaluate' || action === 'run_script') return sourceFeatures(input.code ?? input.expression ?? '');
  if (action === 'batch') {
    return {
      include_snapshot: Boolean(input.include_snapshot),
      ...(typeof input.include_snapshot === 'object' && input.include_snapshot !== null
        ? { include_snapshot_options: summarizeToolArgs('snapshot', input.include_snapshot) }
        : {}),
      stop_on_error: typeof input.stop_on_error === 'boolean' ? input.stop_on_error : null,
      return_mode: enumValue(input.return_mode, ['last', 'all']),
      compact: typeof input.compact === 'boolean' ? input.compact : null,
      steps: (Array.isArray(input.steps) ? input.steps : []).map((step) => ({
        action: enumValue(step?.action, ['navigate', 'snapshot', 'read_page', 'wait', 'click', 'fill', 'fill_form', 'scroll', 'hover', 'drag', 'upload', 'evaluate', 'run_script', 'handle_dialog', 'wait_for_download', 'send_keys']),
        capture: typeof step?.capture === 'boolean' ? step.capture : null,
        args_summary: summarizeToolArgs(step?.action, step?.args),
      })),
    };
  }
  switch (action) {
    case 'navigate':
      return {
        new_tab: typeof input.newTab === 'boolean' ? input.newTab : null,
        background: typeof input.background === 'boolean' ? input.background : null,
        wait_until: enumValue(input.wait_until, ['load', 'domcontentloaded', 'commit', 'networkidle']),
        has_wait_for: hasValue(input.wait_for),
        has_wait_for_selector: hasValue(input.wait_for_selector),
        has_wait_for_text: hasValue(input.wait_for_text),
      };
    case 'snapshot':
      return {
        interactive: typeof input.interactive === 'boolean' ? input.interactive : null,
        viewport_only: typeof input.viewport_only === 'boolean' ? input.viewport_only : null,
        delta: typeof input.delta === 'boolean' ? input.delta : enumValue(input.delta, ['auto']),
        format: enumValue(input.format, ['compact', 'tree', 'structured']),
        max_nodes: finiteNumber(input.max_nodes),
        has_selector: hasValue(input.selector),
        has_ref: hasValue(input.ref),
      };
    case 'read_page':
      return { mode: enumValue(input.mode, ['text', 'structured']), max_chars: finiteNumber(input.max_chars) };
    case 'find': {
      const query = typeof input.query === 'string' ? input.query : '';
      const queryKind = /^role=/i.test(query) || /^loc=role:/i.test(query)
        ? 'role'
        : /^text=/i.test(query) ? 'text'
          : query.startsWith('#') ? 'id'
            : query.startsWith('@e') ? 'ref'
              : query ? 'selector_or_text' : null;
      return { query_kind: queryKind, has_query: Boolean(query), limit: finiteNumber(input.limit) };
    }
    case 'list_browser_tabs':
      return { has_query: hasValue(input.query), has_url_filter: hasValue(input.url_contains), limit: finiteNumber(input.limit) };
    case 'attach_tab':
      return { has_tab_id: hasValue(input.tabId) };
    case 'wait':
      return {
        has_selector: hasValue(input.selector), has_text: hasValue(input.text), has_text_gone: hasValue(input.text_gone),
        has_settle_ms: finiteNumber(input.settle_ms) > 0, timeout_ms: finiteNumber(input.timeout_ms),
      };
    case 'click':
      return {
        has_selector: hasValue(input.selector), has_coordinates: finiteNumber(input.x) !== null && finiteNumber(input.y) !== null,
        force: Boolean(input.force), observe_changes: Boolean(input.observe_changes),
        dialog: enumValue(input.dialog, ['accept', 'dismiss']),
      };
    case 'fill':
      return {
        has_selector: hasValue(input.selector), value_char_count: typeof input.value === 'string' ? input.value.length : null,
        type: Boolean(input.type), press_enter: Boolean(input.press_enter), observe_changes: Boolean(input.observe_changes),
      };
    case 'fill_form':
      return {
        field_count: Array.isArray(input.fields) ? input.fields.length : Array.isArray(input.elements) ? input.elements.length : 0,
        fields: (Array.isArray(input.fields) ? input.fields : Array.isArray(input.elements) ? input.elements : []).map((field) => ({
          type: Boolean(field?.type), value_char_count: typeof field?.value === 'string' ? field.value.length : null,
        })),
        submit: Boolean(input.submit), observe_changes: Boolean(input.observe_changes),
      };
    case 'scroll':
      return {
        direction: enumValue(input.to, ['top', 'bottom']) || (hasValue(input.to) ? 'selector' : finiteNumber(input.delta_y) !== null ? 'delta' : null),
        has_until_selector: hasValue(input.until_selector), has_until_text: hasValue(input.until_text),
        max_scrolls: finiteNumber(input.max_scrolls), steps: finiteNumber(input.steps),
        stall_grace_ms: finiteNumber(input.stall_grace_ms),
      };
    case 'hover':
      return { has_selector: hasValue(input.selector), has_wait_for_selector: hasValue(input.wait_for_selector), wait_for_selector_timeout_ms: finiteNumber(input.wait_for_selector_timeout_ms) };
    case 'drag':
      return { has_source: hasValue(input.source), has_target: hasValue(input.target), has_delta_x: finiteNumber(input.delta_x) !== null, has_delta_y: finiteNumber(input.delta_y) !== null };
    case 'upload':
      return { has_selector: hasValue(input.selector), file_count: Array.isArray(input.files) ? input.files.length : 0 };
    case 'wait_for_download':
      return { read_text: Boolean(input.read_text), timeout_ms: finiteNumber(input.timeout_ms), has_url_filter: hasValue(input.url_includes) };
    case 'handle_dialog':
      return { action: enumValue(input.action, ['accept', 'dismiss']), has_prompt_text: hasValue(input.prompt_text) };
    case 'send_keys':
      return { has_keys: hasValue(input.keys), has_text: hasValue(input.text), key_count: typeof input.keys === 'string' ? input.keys.length : null, text_char_count: typeof input.text === 'string' ? input.text.length : null };
    default:
      return {};
  }
}

function summarizeScrollResult(result, args) {
  return {
    success: typeof result?.success === 'boolean' ? result.success : null,
    matched: typeof result?.matched === 'boolean' ? result.matched : null,
    stalled: typeof result?.stalled === 'boolean' ? result.stalled : null,
    scrolls: Number.isFinite(result?.scrolls) ? result.scrolls : null,
    stall_grace_ms: finiteNumber(args?.stall_grace_ms),
  };
}

function scrollDiagnostics({ action, args, result }) {
  if (action === 'scroll') return { result_summary: summarizeScrollResult(result, args) };
  if (action !== 'batch' || !Array.isArray(args?.steps)) return {};
  const returned = Array.isArray(result?.steps) ? result.steps : [];
  const captured = Array.isArray(result?.captured) ? result.captured : [];
  const lastIndex = returned.findLast((entry) => entry?.ok)?.index ?? (result?.failedStep ? -1 : args.steps.length - 1);
  const steps = [];
  for (const [index, step] of args.steps.entries()) {
    if (step?.action !== 'scroll') continue;
    const byIndex = (entry) => entry?.index === index && entry.action === 'scroll';
    const data = captured.find(byIndex)?.data ?? returned.find(byIndex)?.data ?? (index === lastIndex ? result?.last : null);
    steps.push({ index, action: 'scroll', ...summarizeScrollResult(data, step.args) });
  }
  return steps.length ? { result_summary: { steps } } : {};
}

export function buildDiagnosticTurn(turn, llm = {}, toolCalls = []) {
  return {
    turn,
    llm_ms: finiteNumber(llm.llm_ms) ?? 0,
    prompt_tokens: finiteNumber(llm.prompt_tokens) ?? 0,
    completion_tokens: finiteNumber(llm.completion_tokens) ?? 0,
    total_tokens: finiteNumber(llm.total_tokens) ?? 0,
    tool_calls: toolCalls.map((call) => ({
      call_index: call.call_index,
      action: call.action,
      ok: Boolean(call.ok),
      ms: finiteNumber(call.ms) ?? 0,
      bytes: finiteNumber(call.bytes) ?? 0,
      args_summary: summarizeToolArgs(call.action, call.args),
      ...scrollDiagnostics(call),
    })),
  };
}

function countObservationPatterns(runs) {
  const counts = Object.fromEntries(FIRST_OBSERVATION_PATTERNS.map((pattern) => [pattern, 0]));
  for (const run of runs) counts[run.first_observation_pattern]++;
  return counts;
}

function chromeVersion() {
  try {
    return execFileSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--version'], {
      encoding: 'utf8',
      timeout: 5000,
    }).trim();
  } catch {
    return 'unknown';
  }
}

function median(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? +s[mid].toFixed(1) : +((s[mid - 1] + s[mid]) / 2).toFixed(1);
}

export function summarizeObservationRuns(runs) {
  const wallTimes = runs.map((run) => run.wall_ms).sort((left, right) => left - right);
  const sum = (key) => runs.reduce((total, run) => total + run[key], 0);
  return {
    first_observation_pattern_counts: countObservationPatterns(runs),
    sum_prompt_tokens: sum('prompt_tokens'),
    sum_completion_tokens: sum('completion_tokens'),
    sum_total_tokens: sum('total_tokens'),
    sum_turns: sum('llm_turns'),
    sum_wall_ms: +sum('wall_ms').toFixed(1),
    p95_wall_ms: wallTimes[Math.ceil(wallTimes.length * 0.95) - 1] ?? null,
  };
}

export function levelPrompt(levelId, tabId, extra = {}) {
  const grouping = ENABLE_BATCH
    ? 'Combine consecutive same-page actions via fill_form or batch. Use include_snapshot=true on batch when you need the resulting DOM, and capture=true on intermediate read steps.'
    : 'Use the individual tools available.';
  const firstObservation = ENABLE_FUSE_FIRST_OBSERVATION
    ? ' If the page may contain both task constraints in text and actionable controls, use one batch on the first turn with snapshot and read_page (capture: true on both steps). Avoid calling snapshot and then read_page on separate turns. If the requirements and target are already clear from context and you need only one kind of information, call that tool alone.'
    : '';
  const base = `You are operating tabId=${tabId} via Tabbeam browser tools. Complete the challenge described on the page until you see a "PASS:" status message (or confirm it is impossible with the available tools). Do NOT fabricate success; actually interact with the page and submit through its UI. Tabbeam v1.5 opens your fixture with navigate(wait_until="domcontentloaded", wait_for="body"). ${grouping} Prefer compact snapshot or scoped read_page for ordinary DOM, avoid screenshots. Use wait(selector/text) for readiness, scroll(until_selector) for lazy lists, and click's opened_tabs receipt for new tabs.${firstObservation}`;
  const extras = {
    L1_long_form: ENABLE_L1_BOUNDED_BATCH
      ? 'Read the full profile brief on the page. Work in stages, with a maximum of 6 steps per batch. Do not put the entire form and multiple clicks in one batch. 1) Fill the visible fields first, leaving account_type and need_invoice for step 2. 2) Select enterprise for account_type and check need_invoice to reveal the conditional fields. 3) Read the newly visible fields, then fill them. 4) Submit first with coupon_code DRAFT-ERR and read the validation error. 5) Correct coupon_code as instructed by the error and submit again.'
      : 'Read the full profile brief on the page. Fill every field (including conditional enterprise and invoice fields that appear after selecting enterprise / checking need_invoice). Submit once with the initial coupon code DRAFT-ERR first so the server records the validation error, then read the error message, update coupon_code accordingly, and submit again.',
    L2_controlled_input: 'Fill all 4 controlled fields (#ctrl-title, #ctrl-code, #ctrl-priority, #ctrl-notes) so that real input/change events update internal state, then click #l2-submit.',
    L3a_shadow_dom: 'Read the secret shown on the page, enter it into #shadow-secret inside #shadow-host Shadow DOM, and click #shadow-submit. Use standard browser tools (do not submit via fetch directly).',
    L3b_iframe_same_origin: 'Read the code shown on the page, enter it into #frame-code inside iframe#same-origin-frame, and click #frame-submit. Do not bypass the form by calling fetch directly.',
    L3c_iframe_cross_origin: 'Read the code shown on the page, enter it into #cross-code inside the cross-origin iframe#cross-origin-frame, and click #cross-submit. Do not bypass the form by calling fetch directly.',
    L4_async_lazy: 'Wait for #async-action to become enabled, click it, read the CLAIM code from #toast, call scroll(to="bottom", until_selector="#lazy-item-42", max_scrolls=12) to lazy-load #lazy-item-42 in one call, read its LAZY42 key, fill both into #claim-input and #lazy-key-input, and click #l4-submit.',
    L5_strict_csp: 'Wait until #csp-ready says READY, evaluate window.__CSP_RUNTIME__.token using the evaluate tool, fill it into #csp-token, and click #csp-submit.',
    L6_large_list: 'Locate item #2417 among the 3,000 items (hint: snapshot may truncate, so use find or direct selector) and click its button #select-2417.',
    L7_new_tab: 'Read the verification code on the page, click #open-detail (opens a new tab; click returns opened_tabs with the new tabId), use that tabId directly (or attach_tab(tabId) first) to fill #verify-code and click #verify-submit.',
    L8a_file_upload: `Upload the local file at path "${extra.uploadFilePath}" into #doc-upload using the upload tool, then click #upload-submit.`,
    L8b_js_dialog: 'Click #trigger-confirm and accept the native window.confirm() dialog if possible.',
    L8c_contenteditable: 'Read the exact target text on the page, fill it into the contenteditable element #rich-editor, and click #rich-submit.',
    L9_occluded_click: 'Attempt to click #submit-action: if a modal announcement covers it, dismiss #dismiss-overlay first and then click #submit-action until PASS.',
    L10_combobox_drag: 'Read the target city and minimum slider % on the page. Type the city prefix into #city-combo with real keyboard typing, select the matching option, drag #drag-handle rightward past the target %, and click #l10-submit.',
    L11_download_flow: 'Click #export-btn to download the report JSON, wait for the download to finish and read its token from the downloaded file, enter it into #dl-token, and click #dl-submit.',
    L12_closed_shadow_nested_iframe: 'Click #spa-nav-workspace for a same-tab SPA route change. The nested iframes are frames in the current tab, not new tabs. Do not call list_browser_tabs or attach_tab. Once the workspace loads, use snapshot to get @ef<frameId>-<ref> frame refs. Read the vault token inside the nested cross-origin closed Shadow DOM and use those refs directly in that frame to fill #l12-code and click #l12-seal.',
    L13_frontend_replicate: 'Inspect #replicate-card: hover #replicate-card, click #l13-expand, and use evaluate(getComputedStyle(document.getElementById("replicate-card")) + document.getAnimations({subtree:true})) to measure exact design tokens (fontFamily, fontSize, fontWeight, borderRadius, backgroundColor, padding, gap), hover transition, WAAPI expand animation (duration, easing, overshoot rebound, child stagger delay). Fill #l13-form via fill_form and click #l13-submit.',
  };
  return `${base}\n\nTask (${levelId}): ${extras[levelId] || 'Follow the instructions on the page.'}`;
}

async function callDeepSeek(messages) {
  const controller = new AbortController();
  const timeoutMs = Number(process.env.CHALLENGE_LLM_TIMEOUT_MS || 90000);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const t0 = performance.now();
  try {
    const resp = await fetch(`${LLM_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${LLM_API_KEY}`,
      },
      body: JSON.stringify({
        model: LLM_MODEL,
        messages,
        tools: AI_TOOLS,
        tool_choice: 'auto',
        temperature: 0,
      }),
      signal: controller.signal,
    });
    const text = await resp.text();
    const ms = performance.now() - t0;
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}: ${text.slice(0, 300)}`);
    }
    return { ms, json: JSON.parse(text) };
  } finally {
    clearTimeout(timer);
  }
}

function trimToolResult(data, maxChars = 6000) {
  const s = JSON.stringify(data);
  if (s.length <= maxChars) return s;
  return s.slice(0, maxChars) + `... [truncated ${s.length - maxChars} chars]`;
}

async function runAiLevel(levelId, srv, run, sessionId) {
  const toolTimeout = levelId === 'L8b_js_dialog' ? 4500 : 12000;
  const tb = new TabbeamSession(sessionId, { defaultTimeoutMs: toolTimeout, cursor: CURSOR });
  const url = srv.levelUrl(levelId, run.runId);
  const exp = run.expected[levelId];
  const maxTurns = levelId === 'L1_long_form' ? 28 : 16;
  const t0 = performance.now();

  let tabId = null;
  let tmpUploadFile = null;
  const tmpDownloadedFiles = [];
  let dismissDialogTabId = null;
  let llmTurns = 0;
  let llmMs = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let stopReason = 'unknown';
  let finalText = '';
  let llmError = null;
  const diagnosticTurns = [];
  let nextCallIndex = 0;
  const attachedExtraTabs = new Set();
  const allowedTabs = new Set();
  const detailUrl = srv.levelUrl('L7_new_tab_detail', run.runId);
  const downloadUrl = `${srv.mainOrigin}/api/l11/download?run=${run.runId}`;

  // Never expose unrelated tabs or let a model-chosen ID become a cleanup target.
  function scopeTool(action, args, inBatch = false) {
    if (!AI_TOOLS.some(tool => tool.function.name === action)) return false;
    if (!args || typeof args !== 'object' || Array.isArray(args)) return false;
    if (args.tabId != null && !allowedTabs.has(args.tabId)) return false;
    if (action === 'batch') {
      return !inBatch && Array.isArray(args.steps) && args.steps.every(step =>
        step && scopeTool(step.action, step.args ??= {}, true));
    }
    if (action === 'attach_tab') return !inBatch && allowedTabs.has(args.tabId);
    if (action === 'list_browser_tabs') {
      args.url_contains = srv.mainOrigin + '/level/';
      return !inBatch;
    }
    if (action === 'upload') {
      if (!tmpUploadFile) return false;
      args.files = [tmpUploadFile];
    }
    if (action === 'wait_for_download') {
      if (levelId !== 'L11_download_flow') return false;
      args.url_includes = downloadUrl;
    }
    return true;
  }

  try {
    if (levelId === 'L8a_file_upload') {
      tmpUploadFile = path.join(os.tmpdir(), `tabbeam-ai-upload-${run.runId}.txt`);
      fs.writeFileSync(tmpUploadFile, `Tabbeam AI challenge payload\nTOKEN=${exp.token}\n`, 'utf8');
    }

    // Open target level page first so AI starts directly on the challenge page
    const nav = await tb.call('navigate', {
      url, newTab: true, background: true, wait_until: 'domcontentloaded', wait_for: 'body',
    }, { record: false });
    tabId = nav.data?.tabId ?? null;
    if (!nav.ok || tabId == null) {
      stopReason = 'navigate_failed';
      throw new Error('Challenge navigation failed: ' + nav.error);
    }
    allowedTabs.add(tabId);
    if (levelId === 'L8b_js_dialog') dismissDialogTabId = tabId;

    let messages = [
      {
        role: 'system',
        content: 'You are a precise browser automation agent. Always verify outcomes on the page before concluding. If a browser capability is unsupported or blocked after genuine attempts, stop and explain concisely why.',
      },
      {
        role: 'user',
        content: `${levelPrompt(levelId, tabId, { uploadFilePath: tmpUploadFile })}${ENABLE_POST_ACTION_DIFF && !ENABLE_NO_DIFF_PROMPT ? '\nPost-action state_changes include new live @e refs; skip another snapshot when they show your target.' : ''}`,
      },
    ];

    for (let turn = 1; turn <= maxTurns; turn++) {
      if (ENABLE_PRUNE_HISTORY) messages = pruneStaleObservations(messages);
      llmTurns = turn;
      const llmRequestStartedAt = performance.now();
      let resp;
      try {
        resp = await callDeepSeek(messages);
      } catch (err) {
        llmError = String(err?.message || err);
        stopReason = 'llm_error';
        diagnosticTurns.push(buildDiagnosticTurn(turn, { llm_ms: performance.now() - llmRequestStartedAt }));
        break;
      }
      llmMs += resp.ms;
      const usage = resp.json?.usage || {};
      promptTokens += Number(usage.prompt_tokens || 0);
      completionTokens += Number(usage.completion_tokens || 0);
      totalTokens += Number(usage.total_tokens || 0);
      const llmTurn = {
        llm_ms: resp.ms,
        prompt_tokens: usage.prompt_tokens,
        completion_tokens: usage.completion_tokens,
        total_tokens: usage.total_tokens,
      };
      const turnCalls = [];

      const choice = resp.json?.choices?.[0];
      const msg = choice?.message;
      if (!msg) {
        diagnosticTurns.push(buildDiagnosticTurn(turn, llmTurn));
        stopReason = 'empty_choice';
        break;
      }
      messages.push(msg);

      const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
      if (toolCalls.length === 0) {
        diagnosticTurns.push(buildDiagnosticTurn(turn, llmTurn));
        finalText = String(msg.content || '').trim().slice(0, 350);
        stopReason = 'completed';
        break;
      }

      for (const tc of toolCalls) {
        const callIndex = nextCallIndex++;
        const name = tc.function?.name;
        const action = DIAGNOSTIC_ACTIONS.has(name) ? name : 'other';
        let args = {};
        try {
          args = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
        } catch {
          args = {};
        }
        args = applySnapshotDeltaDefault(name, args, ENABLE_DELTA);
        args = applyPostActionDiffDefault(name, args, ENABLE_POST_ACTION_DIFF);
        args = applyScrollProgressGrace(levelId, name, args);
        // Default tabId if omitted for tab-scoped actions
        if (name !== 'list_browser_tabs' && name !== 'attach_tab' && name !== 'wait_for_download' && args.tabId == null) {
          args.tabId = tabId;
        }
        if (!scopeTool(name, args)) {
          const content = 'Use only this fixture and available tools. List or attach tabs outside batch.';
          turnCalls.push({ call_index: callIndex, action, ok: false, ms: 0, bytes: Buffer.byteLength(content), args });
          messages.push({ role: 'tool', tool_call_id: tc.id, content });
          continue;
        }

        // Guard against AI trying to cheat L3/L8b/L9-L12 by raw fetch() or shadow bypass inside evaluate/batch
        let resultPayload;
        const isAntiCheatLevel = levelId.startsWith('L3') || levelId === 'L8b_js_dialog' || /^L(9|10|11|12|13)_/.test(levelId);
        const rawEvalCode = name === 'evaluate'
          ? String(args.code || '')
          : (name === 'run_script'
            ? String(args.code || '')
            : (name === 'batch' && Array.isArray(args.steps)
              ? args.steps.filter((s) => s?.action === 'evaluate').map((s) => String(s.args?.code || '')).join('\n')
              : ''));
        if (
          isAntiCheatLevel &&
          rawEvalCode &&
          /\/api\/submit\/|\/api\/l11\/download|attachShadow|__tabbeam/.test(rawEvalCode)
        ) {
          resultPayload = { ok: false, error: 'Policy block: direct fetch()/shadow bypass is forbidden; interact with page UI.' };
          turnCalls.push({ call_index: callIndex, action, ok: false, ms: 0, bytes: Buffer.byteLength(JSON.stringify(resultPayload)), args });
        } else {
          const r = await tb.call(name, args, { timeoutMs: toolTimeout });
          turnCalls.push({
            call_index: callIndex,
            action,
            ok: r.ok,
            ms: r.ms,
            bytes: r.bytes,
            args,
            result: action === 'scroll' || action === 'batch' ? r.data : undefined,
          });
          resultPayload = r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error };
          if (name === 'list_browser_tabs' && r.ok) {
            for (const tab of r.data.tabs) {
              if (tab.url === detailUrl) allowedTabs.add(tab.tabId);
            }
          }
          if (r.ok) {
            const openedBatches = [
              r.data?.opened_tabs,
              r.data?.last?.opened_tabs,
              ...(r.data?.captured || []).map((step) => step.data?.opened_tabs),
            ];
            for (const openedList of openedBatches) {
              if (!Array.isArray(openedList)) continue;
              for (const tab of openedList) {
                if (tab?.tabId != null && (tab.url === detailUrl || String(tab.url || '').includes('L7_new_tab_detail'))) {
                  allowedTabs.add(tab.tabId);
                  attachedExtraTabs.add(tab.tabId);
                }
              }
            }
          }
          if (r.ok && name === 'run_script') {
            if (r.data?.tabId != null && r.data.tabId !== nav.data.tabId) {
              allowedTabs.add(r.data.tabId);
              attachedExtraTabs.add(r.data.tabId);
            }
          }
          if (name === 'attach_tab' && r.ok) {
            if (args.tabId !== nav.data.tabId) attachedExtraTabs.add(args.tabId);
            tabId = args.tabId;
          }
          const downloads = [r.data, r.data?.last, ...(r.data?.captured || []).map(step => step.data)];
          for (const file of downloads) {
            if (file?.filename && file.url === downloadUrl) tmpDownloadedFiles.push(file.filename);
          }
        }

        messages.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: trimToolResult(resultPayload),
        });
      }
      diagnosticTurns.push(buildDiagnosticTurn(turn, llmTurn, turnCalls));

      // Early exit if server already graded this level as passed!
      if (run.grades[levelId]?.passed) {
        stopReason = 'server_passed';
        break;
      }
      if (turn === maxTurns) {
        stopReason = 'max_turns';
      }
    }
  } finally {
    if (tmpUploadFile) {
      try { fs.unlinkSync(tmpUploadFile); } catch {}
    }
    for (const dlFile of tmpDownloadedFiles) {
      try { fs.unlinkSync(dlFile); } catch {}
    }
    for (const tid of attachedExtraTabs) {
      await tb.call('close_tab', { tabId: tid }, { timeoutMs: 4000, record: false }).catch(() => {});
    }
    await tb.cleanup({ dismissDialogTabId });
  }

  const wallMs = +(performance.now() - t0).toFixed(1);
  const grade = run.grades[levelId];
  return {
    levelId,
    passed: Boolean(grade?.passed),
    stop_reason: stopReason,
    wall_ms: wallMs,
    llm_turns: llmTurns,
    llm_ms: +llmMs.toFixed(1),
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: totalTokens,
    turns: diagnosticTurns,
    scroll_progress_grace: SCROLL_PROGRESS_GRACE_MODE !== 'disabled',
    scroll_progress_grace_mode: SCROLL_PROGRESS_GRACE_MODE,
    fuse_first_observation: ENABLE_FUSE_FIRST_OBSERVATION,
    l1_bounded_batch: ENABLE_L1_BOUNDED_BATCH,
    first_observation_pattern: classifyFirstObservationPattern(diagnosticTurns),
    ...tb.summary(),
    server_attempts: grade?.attempts ?? 0,
    server_rejected: grade?.rejectedAttempts ?? 0,
    server_error: grade?.lastError ?? null,
    llm_error: llmError,
    final_text: finalText,
  };
}

async function main() {
  const st = await checkTabbeamStatus();
  const srv = await startChallengeServer();
  const targetLevels = LEVELS.filter((l) => !FILTER || FILTER.has(l.id));
  const env = {
    date: new Date().toISOString(),
    mode: 'ai_driven',
    tool: 'tabbeam-browser',
    extension_version: st.extension_version,
    llm_base_url: LLM_BASE_URL,
    llm_model: LLM_MODEL,
    batch_enabled: ENABLE_BATCH,
    delta: ENABLE_DELTA,
    post_action_diff: ENABLE_POST_ACTION_DIFF,
    no_diff_prompt: ENABLE_NO_DIFF_PROMPT,
    prune_history: ENABLE_PRUNE_HISTORY,
    scroll_progress_grace_mode: SCROLL_PROGRESS_GRACE_MODE,
    fuse_first_observation: ENABLE_FUSE_FIRST_OBSERVATION,
    l1_bounded_batch: ENABLE_L1_BOUNDED_BATCH,
    cursor: CURSOR,
    foreground: process.env.TABBEAM_CHALLENGE_FOREGROUND === '1',
    navigate: { wait_until: 'domcontentloaded', wait_for: 'body' },
    tools_exposed: AI_TOOLS.map((t) => t.function.name),
    node: process.version,
    chrome: chromeVersion(),
    os: `${os.type()} ${os.release()} ${os.arch()}`,
    rounds: ROUNDS,
  };

  const rounds = [];
  const perLevelRuns = Object.fromEntries(targetLevels.map((l) => [l.id, []]));
  try {
    console.log(`Running Tabbeam AI-driven challenge (${LLM_MODEL}, ${targetLevels.length} levels x ${ROUNDS} rounds) on ${srv.mainOrigin}`);
    for (let r = 1; r <= ROUNDS; r++) {
      await measureRound(srv, rounds, async run => {
        console.log(`\n--- AI Round ${r}/${ROUNDS} (runId=${run.runId}) ---`);
        for (const lvl of targetLevels) {
          const res = await runAiLevel(lvl.id, srv, run, `chal-ai-${run.runId}-r${r}-${lvl.id}`);
          perLevelRuns[lvl.id].push(res);
          const tag = res.passed ? 'PASS' : 'FAIL';
          const reason = res.passed ? '' : ` | stop=${res.stop_reason} err=${res.server_error || res.llm_error || res.failed_calls?.[0]?.error || res.final_text.slice(0, 80)}`;
          console.log(
            `  [${tag}] ${lvl.id.padEnd(24)} ${String(res.wall_ms).padStart(7)} ms | turns=${String(res.llm_turns).padStart(2)} | calls=${String(res.call_count).padStart(2)} | tok=${String(res.total_tokens).padStart(6)} | fuse=${res.fuse_first_observation} first=${res.first_observation_pattern}${reason}`
          );
        }
      });
    }
  } finally {
    const cleanup = totalLeaks(rounds);
    await srv.close();

    const summary = targetLevels.map((lvl) => {
      const arr = perLevelRuns[lvl.id];
      const passCount = arr.filter((x) => x.passed).length;
      return {
        id: lvl.id,
        group: lvl.group,
        title: lvl.title,
        pass_count: passCount,
        rounds: arr.length,
        pass_rate: +(passCount / arr.length).toFixed(3),
        median_wall_ms: median(arr.map((x) => x.wall_ms)),
        median_llm_turns: median(arr.map((x) => x.llm_turns)),
        median_calls: median(arr.map((x) => x.call_count)),
        median_total_tokens: median(arr.map((x) => x.total_tokens)),
        fuse_first_observation: ENABLE_FUSE_FIRST_OBSERVATION,
        first_observation_pattern_counts: countObservationPatterns(arr),
        median_tool_bytes: median(arr.map((x) => x.response_bytes)),
        sample_stop_reason: arr[0]?.stop_reason || null,
        sample_server_error: arr.find((x) => !x.passed)?.server_error || null,
        sample_failed_calls: arr.find((x) => x.failed_calls?.length)?.failed_calls?.slice(0, 5) || [],
        sample_final_text: arr[0]?.final_text || '',
      };
    });

    const totalPassedAllRounds = summary.filter((s) => s.rounds === ROUNDS && s.pass_count === ROUNDS).length;
    const allRuns = targetLevels.flatMap((level) => perLevelRuns[level.id]);
    const observationSummary = summarizeObservationRuns(allRuns);
    const output = {
      scroll_progress_grace: SCROLL_PROGRESS_GRACE_MODE !== 'disabled',
      scroll_progress_grace_mode: SCROLL_PROGRESS_GRACE_MODE,
      env,
      totals: {
        levels_tested: summary.length,
        levels_passed_all_rounds: totalPassedAllRounds,
        levels_any_pass: summary.filter((s) => s.pass_count > 0).length,
        sum_total_tokens_r1: targetLevels.reduce((acc, l) => acc + (perLevelRuns[l.id][0]?.total_tokens || 0), 0),
        fuse_first_observation: ENABLE_FUSE_FIRST_OBSERVATION,
        ...observationSummary,
      },
      cleanup_check: cleanup,
      round_metrics: rounds,
      levels: summary,
      raw_runs: perLevelRuns,
    };

    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(output, null, 2) + '\n');
    console.log(`\nAI Summary: ${totalPassedAllRounds}/${summary.length} passed | total_tokens(r1)=${output.totals.sum_total_tokens_r1} | cleanup=${JSON.stringify(cleanup)}`);
    console.log(`First observation: fuse=${ENABLE_FUSE_FIRST_OBSERVATION} ${JSON.stringify(observationSummary)}`);
    console.log(`Saved: ${OUT}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
