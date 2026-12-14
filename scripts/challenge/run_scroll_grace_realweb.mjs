#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { checkTabbeamStatus, TabbeamSession } from './tabbeam_client.mjs';

function options() {
  const { values } = parseArgs({ options: {
    runs: { type: 'string', default: '3' },
    url: { type: 'string', default: 'https://www.bilibili.com/' },
    'max-scrolls': { type: 'string', default: '12' },
    'timeout-ms': { type: 'string', default: '10000' },
    out: { type: 'string', default: path.join(os.tmpdir(), `scroll-grace-${Date.now()}.json`) },
  } });
  const positiveInt = (name, max = Number.MAX_SAFE_INTEGER) => {
    const value = Number(values[name]);
    if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new Error(`Invalid --${name}`);
    return value;
  };
  const url = new URL(values.url);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Expected an HTTP(S) --url');
  if (process.env.TABBEAM_CHALLENGE_FOREGROUND === '1') throw new Error('Unset TABBEAM_CHALLENGE_FOREGROUND for this background test');
  return {
    url: url.href, runs: positiveInt('runs'), maxScrolls: positiveInt('max-scrolls', 30),
    timeoutMs: positiveInt('timeout-ms', 2147483647), out: path.resolve(values.out),
  };
}

async function closeAndVerify(session, tabId) {
  if (tabId != null) await session.call('close_tab', { tabId }, { timeoutMs: 6000 }).catch(() => {});
  const cleanup = await session.cleanup();
  if (!cleanup.ok || cleanup.data?.remainingTabIds?.length !== 0) return false;
  const owned = new Set(cleanup.data.closedTabIds);
  if (tabId != null) owned.add(tabId);
  if (!owned.size) return true;
  let offset = 0;
  do {
    const inventory = await session.call('list_browser_tabs', { offset, limit: 100 });
    const tabs = inventory.data?.tabs;
    if (!inventory.ok || !Array.isArray(tabs) || tabs.some((tab) => owned.has(tab.tabId))) return false;
    if (!inventory.data.truncated) return true;
    if (!tabs.length || !Number.isInteger(inventory.data.totalCount) || offset + tabs.length >= inventory.data.totalCount) return false;
    offset += tabs.length;
  } while (true);
}

export async function runScrollGraceRound(session, { url, maxScrolls, timeoutMs }) {
  const selector = `#tabbeam-nonexistent-${randomUUID()}`;
  const result = {
    visibilityState: null, readyState: null, ms: null, success: null, matched: null,
    stalled: null, scrolls: null, error: null, client_timeout: false, cleanup_verified: false,
  };
  let tabId;
  try {
    const nav = await session.call('navigate', { url, newTab: true, background: true }, { timeoutMs: 25000 });
    result.client_timeout = nav.json?.timedOut === true;
    if (!nav.ok || !nav.data?.createdNewTab || !Number.isInteger(nav.data.tabId)) throw new Error('navigation_failed');
    tabId = nav.data.tabId;
    const probe = await session.call('evaluate', {
      tabId,
      code: `({ readyState: document.readyState, visibilityState: document.visibilityState, absent: !document.querySelector(${JSON.stringify(selector)}) })`,
    });
    const state = probe.data?.value;
    result.client_timeout = probe.json?.timedOut === true;
    if (!probe.ok || !state) throw new Error('probe_failed');
    result.visibilityState = state.visibilityState;
    result.readyState = state.readyState;
    if (state.readyState !== 'complete') throw new Error('page_not_loaded');
    if (state.visibilityState !== 'hidden') throw new Error('page_not_hidden');
    if (state.absent !== true) throw new Error('selector_already_present');
    const scroll = await session.call('scroll', {
      tabId, until_selector: selector, max_scrolls: maxScrolls, timeout_ms: timeoutMs,
    }, { timeoutMs });
    result.ms = scroll.ms;
    result.client_timeout = scroll.json?.timedOut === true;
    if (!scroll.ok) throw new Error(result.client_timeout ? 'client_timeout' : scroll.json?.error?.code || 'scroll_failed');
    const { success, matched, stalled, scrolls, error } = scroll.data;
    Object.assign(result, { success, matched, stalled, scrolls, error: error ?? null });
  } catch (error) {
    result.error = error.message;
  } finally {
    result.cleanup_verified = await closeAndVerify(session, tabId).catch(() => false);
  }
  return result;
}

async function main() {
  const config = options();
  await checkTabbeamStatus();
  const runs = [];
  for (let round = 1; round <= config.runs; round++) {
    const session = new TabbeamSession(`scroll-grace-${randomUUID()}`);
    const result = await runScrollGraceRound(session, config);
    runs.push({ round, ...result });
    if (!result.cleanup_verified) break;
  }
  const durations = runs.map((run) => run.ms).filter(Number.isFinite);
  const summary = {
    requested: config.runs, completed: runs.length,
    expected_misses: runs.filter((run) => run.matched === false && run.error === 'scroll_until_not_found').length,
    stalled: runs.filter((run) => run.stalled).length,
    client_timeouts: runs.filter((run) => run.client_timeout).length,
    cleanup_verified: runs.every((run) => run.cleanup_verified),
    max_ms: durations.length ? Math.max(...durations) : null,
  };
  const output = {
    origin: new URL(config.url).origin, max_scrolls: config.maxScrolls, timeout_ms: config.timeoutMs,
    scroll_progress_grace_mode: 'default', summary, runs,
  };
  await mkdir(path.dirname(config.out), { recursive: true });
  await writeFile(config.out, JSON.stringify(output, null, 2) + '\n');
  console.log(JSON.stringify(summary), `Saved: ${config.out}`);
  if (!summary.cleanup_verified || summary.expected_misses !== config.runs) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
