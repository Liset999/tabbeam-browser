// Shared Tabbeam HTTP daemon client + metrics tracker + leak-free cleanup helpers.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { performance } from 'node:perf_hooks';

export const DAEMON_HOST = process.env.TABBEAM_BROWSER_HOST || process.env.LANBO_BRIDGE_HOST || '127.0.0.1';
export const DAEMON_PORT = process.env.TABBEAM_BROWSER_PORT || process.env.LANBO_BRIDGE_PORT || 10088;
export const DAEMON_URL = process.env.TABBEAM_BROWSER_URL || `http://${DAEMON_HOST}:${DAEMON_PORT}`;
export const API_TOKEN = process.env.TABBEAM_BROWSER_API_TOKEN || process.env.LANBO_BRIDGE_API_TOKEN || '';

export async function checkTabbeamStatus() {
  const headers = API_TOKEN ? { Authorization: `Bearer ${API_TOKEN}` } : undefined;
  const resp = await fetch(`${DAEMON_URL}/status`, { headers });
  const json = await resp.json();
  if (!json.extension_connected) {
    throw new Error(`Tabbeam extension not connected at ${DAEMON_URL}`);
  }
  return json;
}

const exec = promisify(execFile);

// Opt in with --rss on the Mac hosting the daemon. Keep command lines out of receipts.
async function sampleRss(pid) {
  const { stdout } = await exec('ps', ['-axww', '-o', 'pid=,rss=,comm=']);
  let daemon = 0;
  let renderers = 0;
  let count = 0;
  for (const line of stdout.split('\n')) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/);
    if (!match) continue;
    const [, processId, rss, executable] = match;
    if (processId === pid && executable.endsWith('/node')) daemon = Number(rss);
    if (executable.startsWith('/Applications/Google Chrome.app/') && executable.endsWith('Renderer)')) {
      renderers += Number(rss);
      count++;
    }
  }
  if (!daemon || !count) throw new Error('Missing daemon or Google Chrome renderer RSS');
  return { at: new Date().toISOString(), daemon_kib: daemon, renderer_kib: renderers, renderers: count };
}

export async function startRssSampling() {
  const port = new URL(DAEMON_URL).port;
  const { stdout } = await exec('lsof', ['-nP', '-t', '-iTCP:' + port, '-sTCP:LISTEN']);
  const pid = stdout.trim();
  if (!/^\d+$/.test(pid)) throw new Error('Expected one listening daemon');
  const before = await sampleRss(pid);
  const during = [];
  let pending;
  let error;
  const interval = setInterval(() => {
    if (pending || error) return;
    pending = sampleRss(pid).then(sample => during.push(sample))
      .catch(err => { error = err; })
      .finally(() => { pending = null; });
  }, 1000);
  interval.unref();
  return async () => {
    clearInterval(interval);
    await pending;
    if (error) throw error;
    if (!during.length) during.push(await sampleRss(pid));
    return { port: Number(port), pid: Number(pid), before, during, after: await sampleRss(pid) };
  };
}

function withCursor(action, args, mode) {
  const result = { ...args };
  if (mode === 'auto') {
    if (process.env.TABBEAM_CHALLENGE_CURSOR && result.cursor === undefined) {
      result.cursor = process.env.TABBEAM_CHALLENGE_CURSOR === 'sound' ? { sound: true } : true;
    }
    return result;
  }
  // Snapshot's cursor is a pagination token. Batch dispatch reads step.args directly.
  if (action !== 'snapshot') result.cursor = mode === 'on';
  if (action === 'batch' && Array.isArray(args.steps)) {
    result.steps = args.steps.map(step => ({
      ...step, args: withCursor(step.action, step.args || {}, mode),
    }));
  }
  return result;
}

export class TabbeamSession {
  constructor(sessionName, { defaultTimeoutMs = 15000, cursor = 'auto' } = {}) {
    this.cursor = cursor;
    this.session = sessionName;
    this.defaultTimeoutMs = defaultTimeoutMs;
    this.calls = [];
    this.totalBytes = 0;
    this.totalCallMs = 0;
  }

  async call(action, args = {}, { timeoutMs = this.defaultTimeoutMs, record = true } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (API_TOKEN) headers.Authorization = `Bearer ${API_TOKEN}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const t0 = performance.now();
    let rawText = '';
    let json = null;
    try {
      const finalArgs = withCursor(action, args, this.cursor);
      if (process.env.TABBEAM_CHALLENGE_FOREGROUND === '1' && action === 'navigate' && finalArgs.background === true) {
        finalArgs.background = false;
      }
      const resp = await fetch(`${DAEMON_URL}/command`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action, args: finalArgs, session: this.session }),
        signal: controller.signal,
      });
      rawText = await resp.text();
      json = JSON.parse(rawText);
    } catch (err) {
      const isAbort = err?.name === 'AbortError';
      json = {
        ok: false,
        error: isAbort ? `Client timeout after ${timeoutMs}ms (${action})` : String(err?.message || err),
        timedOut: isAbort,
      };
      rawText = JSON.stringify(json);
    } finally {
      clearTimeout(timer);
    }
    const ms = performance.now() - t0;
    const bytes = Buffer.byteLength(rawText, 'utf8');
    const entry = {
      action,
      ...(action === 'batch' ? {
        steps: args.steps.map(step => step.action),
        include_snapshot: Boolean(args.include_snapshot),
        snapshot_returned: Boolean(json?.data?.snapshot),
        completed: json?.data?.completed ?? 0,
      } : {}),
      ok: Boolean(json?.ok),
      ms: +ms.toFixed(1),
      bytes,
      error: json?.ok ? null : (typeof json?.error === 'object' ? JSON.stringify(json.error) : String(json?.error || 'unknown error')),
    };
    if (record) {
      this.calls.push(entry);
      this.totalBytes += bytes;
      this.totalCallMs += ms;
    }
    return { ...entry, json, data: json?.data };
  }

  async cleanup({ dismissDialogTabId = null } = {}) {
    if (dismissDialogTabId != null) {
      await this.call('cdp', {
        tabId: dismissDialogTabId,
        method: 'Page.handleJavaScriptDialog',
        params: { accept: false },
      }, { timeoutMs: 2500, record: false }).catch(() => {});
      await this.call('detach_debugger', { tabId: dismissDialogTabId }, { timeoutMs: 2500, record: false }).catch(() => {});
    }
    return this.call('finish_browser_work', {}, { timeoutMs: 8000, record: false });
  }

  summary() {
    return {
      call_count: this.calls.length,
      calls: this.calls.map(({ error, ...call }) => call),
      tool_ms: +this.totalCallMs.toFixed(1),
      response_bytes: this.totalBytes,
      est_tokens: Math.round(this.totalBytes / 4),
      failed_calls: this.calls.filter((c) => !c.ok).map((c) => ({ action: c.action, error: c.error })),
    };
  }
}

export async function sweepFixtureTabs(srv, runId) {
  const client = new TabbeamSession('challenge-sweep-' + runId, { defaultTimeoutMs: 5000 });
  async function listFixtures() {
    const result = await client.call('list_browser_tabs', { url_contains: 'run=' + runId, limit: 100 });
    if (!result.ok || !Array.isArray(result.data?.tabs) || result.data.truncated) {
      throw new Error('Could not verify challenge tab inventory');
    }
    return result.data.tabs.filter(tab => {
      const url = new URL(tab.url);
      return [srv.mainOrigin, srv.crossOrigin].includes(url.origin)
        && url.searchParams.get('run') === runId
        && /^\/(level|frame)\//.test(url.pathname);
    });
  }

  const leaked = await listFixtures();
  for (const tab of leaked) {
    const tabId = tab.tabId;
    await client.call('attach_tab', { tabId });
    await client.call('cdp', {
      tabId, method: 'Page.handleJavaScriptDialog', params: { accept: false },
    }, { timeoutMs: 2000 });
    await client.call('detach_debugger', { tabId });
    await client.call('close_tab', { tabId });
  }
  return { leaked_before_sweep: leaked.length, remaining_after_sweep: (await listFixtures()).length };
}

export async function measureRound(srv, rounds, runLevels) {
  const run = srv.createRun();
  const stop = process.argv.includes('--rss') ? await startRssSampling() : null;
  try {
    await runLevels(run);
  } finally {
    const cleanup = await sweepFixtureTabs(srv, run.runId);
    rounds.push({ run_id: run.runId, cleanup, rss: stop ? await stop() : null });
  }
}

export function totalLeaks(rounds) {
  return {
    leaked_before_sweep: rounds.reduce((n, r) => n + r.cleanup.leaked_before_sweep, 0),
    remaining_after_sweep: rounds.reduce((n, r) => n + r.cleanup.remaining_after_sweep, 0),
  };
}
