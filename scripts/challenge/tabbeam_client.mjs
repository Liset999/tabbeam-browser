// Shared Tabbeam HTTP daemon client + metrics tracker + leak-free cleanup helpers.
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

export class TabbeamSession {
  constructor(sessionName, { defaultTimeoutMs = 15000 } = {}) {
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
      const finalArgs = { ...args };
      if (process.env.TABBEAM_CHALLENGE_CURSOR && finalArgs.cursor === undefined) {
        finalArgs.cursor = process.env.TABBEAM_CHALLENGE_CURSOR === 'sound' ? { sound: true } : true;
      }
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
      tool_ms: +this.totalCallMs.toFixed(1),
      response_bytes: this.totalBytes,
      est_tokens: Math.round(this.totalBytes / 4),
      failed_calls: this.calls.filter((c) => !c.ok).map((c) => ({ action: c.action, error: c.error })),
    };
  }
}

export async function sweepFixtureTabs(ports, session = 'challenge-sweep') {
  const client = new TabbeamSession(session, { defaultTimeoutMs: 5000 });
  const listRes = await client.call('list_browser_tabs', {}, { record: false });
  const tabs = Array.isArray(listRes.data?.tabs) ? listRes.data.tabs : [];
  const portSet = new Set(ports.map(String));
  const leaked = tabs.filter((t) => {
    try {
      const u = new URL(t.url || '');
      return (u.hostname === '127.0.0.1' || u.hostname === 'localhost') && portSet.has(u.port);
    } catch {
      return false;
    }
  });
  for (const t of leaked) {
    await client.call('attach_tab', { tabId: t.tabId }, { timeoutMs: 3000, record: false });
    // Dismiss any lingering JS modal dialog before closing
    await client.call('cdp', {
      tabId: t.tabId,
      method: 'Page.handleJavaScriptDialog',
      params: { accept: false },
    }, { timeoutMs: 2000, record: false }).catch(() => {});
    await client.call('detach_debugger', { tabId: t.tabId }, { timeoutMs: 2000, record: false }).catch(() => {});
    await client.call('close_tab', { tabId: t.tabId }, { timeoutMs: 4000, record: false });
  }
  const verify = await client.call('list_browser_tabs', {}, { record: false });
  const afterTabs = Array.isArray(verify.data?.tabs) ? verify.data.tabs : [];
  const remaining = afterTabs.filter((t) => {
    try {
      const u = new URL(t.url || '');
      return (u.hostname === '127.0.0.1' || u.hostname === 'localhost') && portSet.has(u.port);
    } catch {
      return false;
    }
  });
  return {
    leaked_before_sweep: leaked.length,
    remaining_after_sweep: remaining.length,
  };
}
