#!/usr/bin/env node
// Kimi WebBridge challenge runner: Scheme A (scripted) and Scheme B (AI-driven via DeepSeek).
// Usage: node scripts/challenge/run_kimi.mjs [--mode scripted|ai|both] [--rounds 3] [--ai-rounds 1] [--check-only]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { startChallengeServer, LEVELS } from './server.mjs';

const KIMI_BASE = process.env.KIMI_WEBBRIDGE_URL || 'http://127.0.0.1:10086';
const LLM_BASE_URL = process.env.CHALLENGE_LLM_BASE_URL || 'http://127.0.0.1:3425/v1';
const LLM_API_KEY = process.env.CHALLENGE_LLM_API_KEY || 'magpie';
const LLM_MODEL = process.env.CHALLENGE_LLM_MODEL || 'qy-ai/qy-deepseek-flash';

const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};
const MODE = opt('--mode', 'both');
const ROUNDS = Math.max(1, Number(opt('--rounds', 3)));
const AI_ROUNDS = Math.max(1, Number(opt('--ai-rounds', 1)));
const CHECK_ONLY = argv.includes('--check-only');
const SCRIPTED_OUT = opt('--scripted-out', path.resolve('docs/assets/challenge-scripted-kimi-v1.4.4.json'));
const AI_OUT = opt('--ai-out', path.resolve('docs/assets/challenge-ai-kimi-deepseek-v1.4.4.json'));
const FILTER = opt('--levels', '')
  ? new Set(opt('--levels', '').split(',').map((s) => s.trim()).filter(Boolean))
  : null;

function chromeVersion() {
  try {
    return execFileSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--version'], { encoding: 'utf8', timeout: 5000 }).trim();
  } catch {
    return 'unknown';
  }
}

function median(arr) {
  const nums = arr.filter((x) => typeof x === 'number' && Number.isFinite(x));
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? +s[mid].toFixed(1) : +((s[mid - 1] + s[mid]) / 2).toFixed(1);
}

async function checkKimiStatus() {
  const res = await fetch(`${KIMI_BASE}/status`, { signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`Kimi /status HTTP ${res.status}`);
  const st = await res.json();
  if (!st.extension_connected) {
    throw new Error(`Kimi WebBridge extension_connected=false (status=${JSON.stringify(st)})`);
  }
  let tools = [];
  try {
    const tr = await fetch(`${KIMI_BASE}/tools`, { signal: AbortSignal.timeout(3000) });
    if (tr.ok) {
      const tj = await tr.json();
      tools = Array.isArray(tj) ? tj : (Array.isArray(tj.tools) ? tj.tools : []);
    }
  } catch {}
  return { status: st, tools };
}

class KimiSession {
  constructor(session, defaultTimeoutMs = 12000) {
    this.session = session;
    this.defaultTimeoutMs = defaultTimeoutMs;
    this.calls = [];
    this.totalBytes = 0;
    this.totalCallMs = 0;
  }

  async call(action, args = {}, { timeoutMs = this.defaultTimeoutMs, record = true } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const t0 = performance.now();
    let ok = false;
    let data = null;
    let error = null;
    let respBytes = 0;
    try {
      const resp = await fetch(`${KIMI_BASE}/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, args, session: this.session }),
        signal: controller.signal,
      });
      const text = await resp.text();
      respBytes = Buffer.byteLength(text, 'utf8');
      const parsed = JSON.parse(text);
      ok = Boolean(parsed?.ok);
      data = parsed?.data ?? null;
      const rawErr = parsed?.error;
      error = ok ? null : (typeof rawErr === 'string' ? rawErr : (rawErr?.message || (rawErr ? JSON.stringify(rawErr) : `HTTP ${resp.status}`)));
    } catch (err) {
      error = err?.name === 'AbortError' ? `timeout after ${timeoutMs}ms` : String(err?.message || err);
    } finally {
      clearTimeout(timer);
    }
    const ms = performance.now() - t0;
    if (record) {
      this.calls.push({ action, ok, ms: +ms.toFixed(1), bytes: respBytes, error });
      this.totalBytes += respBytes;
      this.totalCallMs += ms;
    }
    return { ok, data, error, ms, bytes: respBytes };
  }

  async cleanup({ dismissDialogTabId = null } = {}) {
    if (dismissDialogTabId != null) {
      await this.call('handle_dialog', { tabId: dismissDialogTabId, action: 'dismiss' }, { timeoutMs: 2500, record: false }).catch(() => {});
    }
    await this.call('close_session', {}, { timeoutMs: 4000, record: false }).catch(() => {});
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

async function runScriptedLevel(levelId, srv, run, sessionId) {
  const km = new KimiSession(sessionId, levelId === 'L8b_js_dialog' ? 4000 : 12000);
  const url = srv.levelUrl(levelId, run.runId);
  const exp = run.expected[levelId];
  const notes = [];
  const t0 = performance.now();
  let tabId = null;
  let extraTabIds = [];
  let dismissDialogTabId = null;
  let tmpUploadFile = null;

  try {
    const nav = await km.call('navigate', { url, newTab: true, background: true });
    tabId = nav.data?.tabId ?? null;
    if (!nav.ok || tabId == null) {
      notes.push(`navigate failed: ${nav.error}`);
    } else {
      switch (levelId) {
      case 'L1_long_form': {
        await km.call('snapshot', { tabId });
        const fills = [
          ['#full_name', exp.full_name],
          ['#email', exp.email],
          ['#phone', exp.phone],
          ['#birth_date', exp.birth_date],
          ['#city', exp.city],
          ['#postal_code', exp.postal_code],
          ['#country', exp.country],
          ['#department', exp.department],
          ['#experience', exp.experience],
          ['#account_type', exp.account_type],
        ];
        for (const [selector, value] of fills) {
          const r = await km.call('fill', { tabId, selector, value });
          if (!r.ok) notes.push(`fill ${selector} failed: ${r.error}`);
        }
        await km.call('wait', { tabId, selector: '#company_name', timeout_ms: 4000 });
        for (const [selector, value] of [['#company_name', exp.company_name], ['#team_size', exp.team_size]]) {
          await km.call('fill', { tabId, selector, value });
        }
        for (const selector of ['#contact_email', '#tier_pro', '#agree_terms', '#subscribe_updates', '#need_invoice']) {
          await km.call('click', { tabId, selector });
        }
        await km.call('wait', { tabId, selector: '#tax_id', timeout_ms: 4000 });
        for (const [selector, value] of [
          ['#tax_id', exp.tax_id],
          ['#website', exp.website],
          ['#github_handle', exp.github_handle],
          ['#coupon_code', exp.initial_coupon],
          ['#bio', exp.bio],
        ]) {
          await km.call('fill', { tabId, selector, value });
        }
        await km.call('click', { tabId, selector: '#l1-submit' });
        await km.call('wait', { tabId, selector: '#form-error', timeout_ms: 4000 });
        const errRead = await km.call('evaluate', { tabId, code: "document.getElementById('form-error')?.textContent || ''" });
        const m = /replace with ([A-Z0-9-]+)/.exec(String(errRead.data?.value || ''));
        await km.call('fill', { tabId, selector: '#coupon_code', value: m ? m[1] : exp.coupon_code });
        await km.call('click', { tabId, selector: '#l1-submit' });
        await km.call('wait', { tabId, text: 'PASS:', timeout_ms: 4000 });
        break;
      }

      case 'L2_controlled_input': {
        await km.call('snapshot', { tabId });
        for (const [selector, value] of [
          ['#ctrl-title', exp.title],
          ['#ctrl-code', exp.code],
          ['#ctrl-priority', exp.priority],
          ['#ctrl-notes', exp.notes],
        ]) {
          const r = await km.call('fill', { tabId, selector, value });
          if (!r.ok) notes.push(`fill ${selector} failed: ${r.error}`);
        }
        await km.call('click', { tabId, selector: '#l2-submit' });
        await km.call('wait', { tabId, text: 'PASS:', timeout_ms: 4000 });
        break;
      }

      case 'L3a_shadow_dom': {
        await km.call('snapshot', { tabId });
        const f1 = await km.call('find', { tabId, query: 'Shadow Secret' });
        if (!f1.ok || !(f1.data?.matches?.length)) notes.push(`shadow find missed: ${f1.error || '0 matches'}`);
        const f = await km.call('fill', { tabId, selector: '#shadow-secret', value: exp.secret });
        if (!f.ok) notes.push(`fill #shadow-secret failed: ${f.error}`);
        await km.call('click', { tabId, selector: '#shadow-submit' });
        await km.call('wait', { tabId, text: 'PASS:', timeout_ms: 3000 });
        break;
      }

      case 'L3b_iframe_same_origin': {
        await km.call('snapshot', { tabId });
        const rp = await km.call('read_page', { tabId });
        if (!String(rp.data?.text || '').includes('Same-Origin')) notes.push('read_page missed same-origin iframe');
        const f = await km.call('fill', { tabId, selector: '#frame-code', value: exp.code });
        if (!f.ok) notes.push(`fill #frame-code failed: ${f.error}`);
        await km.call('click', { tabId, selector: '#frame-submit' });
        await km.call('wait', { tabId, text: 'PASS:', timeout_ms: 3000 });
        break;
      }

      case 'L3c_iframe_cross_origin': {
        await km.call('snapshot', { tabId });
        const f = await km.call('fill', { tabId, selector: '#cross-code', value: exp.code });
        if (!f.ok) notes.push(`fill #cross-code failed: ${f.error}`);
        await km.call('click', { tabId, selector: '#cross-submit' });
        await km.call('wait', { tabId, text: 'PASS:', timeout_ms: 3000 });
        break;
      }

      case 'L4_async_lazy': {
        await km.call('wait', { tabId, selector: '#async-action:not([disabled])', timeout_ms: 5000 });
        await km.call('click', { tabId, selector: '#async-action' });
        await km.call('wait', { tabId, text: 'CLAIM-', timeout_ms: 3000 });
        const toast = await km.call('evaluate', { tabId, code: "document.getElementById('toast')?.textContent || ''" });
        const claimMatch = /CLAIM-[A-Z0-9]+/.exec(String(toast.data?.value || ''));
        for (let i = 0; i < 6; i++) {
          await km.call('scroll', { tabId, to: 'bottom' });
          const check = await km.call('evaluate', { tabId, code: "document.getElementById('lazy-item-42')?.textContent || null" });
          if (check.data?.value) break;
        }
        const lazyTxt = await km.call('evaluate', { tabId, code: "document.getElementById('lazy-item-42')?.textContent || ''" });
        const lazyMatch = /LAZY42-[A-Z0-9]+/.exec(String(lazyTxt.data?.value || ''));
        await km.call('fill', { tabId, selector: '#claim-input', value: claimMatch ? claimMatch[0] : '' });
        await km.call('fill', { tabId, selector: '#lazy-key-input', value: lazyMatch ? lazyMatch[0] : '' });
        await km.call('click', { tabId, selector: '#l4-submit' });
        await km.call('wait', { tabId, text: 'PASS:', timeout_ms: 3000 });
        break;
      }

      case 'L5_strict_csp': {
        await km.call('wait', { tabId, text: 'READY', timeout_ms: 4000 });
        const ev = await km.call('evaluate', { tabId, code: 'window.__CSP_RUNTIME__?.token' });
        if (!ev.ok) notes.push(`evaluate blocked under CSP: ${ev.error}`);
        await km.call('fill', { tabId, selector: '#csp-token', value: String(ev.data?.value || '') });
        await km.call('click', { tabId, selector: '#csp-submit' });
        await km.call('wait', { tabId, text: 'PASS:', timeout_ms: 3000 });
        break;
      }

      case 'L6_large_list': {
        await km.call('snapshot', { tabId });
        await km.call('find', { tabId, query: '#2417' });
        await km.call('click', { tabId, selector: '#select-2417' });
        await km.call('wait', { tabId, text: 'PASS:', timeout_ms: 4000 });
        break;
      }

      case 'L7_new_tab': {
        await km.call('click', { tabId, selector: '#open-detail' });
        await new Promise((r) => setTimeout(r, 350));
        const tabsRes = await km.call('list_browser_tabs', {});
        const tabs = tabsRes.data?.tabs || [];
        const detail = tabs.find((t) => String(t.url || '').includes('L7_new_tab_detail'));
        if (!detail) {
          notes.push('detail tab not found');
          break;
        }
        extraTabIds.push(detail.tabId ?? detail.id);
        const targetTid = detail.tabId ?? detail.id;
        await km.call('attach_tab', { tabId: targetTid });
        await km.call('wait', { tabId: targetTid, selector: '#verify-code', timeout_ms: 4000 });
        await km.call('fill', { tabId: targetTid, selector: '#verify-code', value: exp.code });
        await km.call('click', { tabId: targetTid, selector: '#verify-submit' });
        await km.call('wait', { tabId: targetTid, text: 'PASS:', timeout_ms: 4000 });
        break;
      }

      case 'L8a_file_upload': {
        tmpUploadFile = path.join(os.tmpdir(), `kimi-upload-${run.runId}.txt`);
        fs.writeFileSync(tmpUploadFile, `Kimi challenge payload\nTOKEN=${exp.token}\n`, 'utf8');
        const up = await km.call('upload', { tabId, selector: '#doc-upload', files: [tmpUploadFile] });
        if (!up.ok) notes.push(`upload failed: ${up.error}`);
        await km.call('click', { tabId, selector: '#upload-submit' });
        await km.call('wait', { tabId, text: 'PASS:', timeout_ms: 4000 });
        break;
      }

      case 'L8b_js_dialog': {
        dismissDialogTabId = tabId;
        const cl = await km.call('click', { tabId, selector: '#trigger-confirm' }, { timeoutMs: 2500 });
        if (!cl.ok) notes.push(`click timed out/failed on confirm: ${cl.error}`);
        const dlg = await km.call('handle_dialog', { tabId, action: 'accept' }, { timeoutMs: 2500 });
        if (!dlg.ok) notes.push(`handle_dialog unsupported/failed: ${dlg.error}`);
        await km.call('wait', { tabId, text: 'PASS:', timeout_ms: 3000 });
        break;
      }

      case 'L8c_contenteditable': {
        const f = await km.call('fill', { tabId, selector: '#rich-editor', value: exp.text });
        if (!f.ok) notes.push(`fill #rich-editor failed: ${f.error}`);
        await km.call('click', { tabId, selector: '#rich-submit' });
        await km.call('wait', { tabId, text: 'PASS:', timeout_ms: 4000 });
        break;
      }

      case 'L9_occluded_click': {
        const coveredTry = await km.call('click', { tabId, selector: '#submit-action' });
        if (coveredTry.ok) {
          notes.push('FALSE POSITIVE: occluded click returned ok=true');
          break;
        }
        await km.call('click', { tabId, selector: '#dismiss-overlay' });
        await km.call('click', { tabId, selector: '#submit-action' });
        await km.call('wait', { tabId, text: 'PASS:', timeout_ms: 4000 });
        break;
      }

      case 'L10_combobox_drag': {
        await km.call('click', { tabId, selector: '#city-combo' });
        const sk = await km.call('send_keys', { tabId, keys: exp.comboQuery });
        if (!sk.ok) notes.push(`send_keys failed: ${sk.error}`);
        const dr = await km.call('drag', { tabId, source: '#drag-handle', delta_x: 265, delta_y: 0 });
        if (!dr.ok) notes.push(`drag unsupported/failed: ${dr.error}`);
        await km.call('click', { tabId, selector: '#l10-submit' });
        await km.call('wait', { tabId, text: 'PASS:', timeout_ms: 3000 });
        break;
      }

      case 'L11_download_flow': {
        await km.call('click', { tabId, selector: '#export-btn' });
        const dl = await km.call('wait_for_download', { since_ms: Date.now() - 1000, read_text: true, timeout_ms: 5000 });
        if (!dl.ok) notes.push(`wait_for_download unsupported/failed: ${dl.error}`);
        break;
      }

      case 'L12_closed_shadow_nested_iframe': {
        await km.call('click', { tabId, selector: '#spa-nav-workspace' });
        await km.call('wait', { tabId, text: 'Closed Shadow Vault Token:', timeout_ms: 4000 });
        const rp = await km.call('read_page', { tabId });
        const m = String(rp.data?.text || '').match(/CLZ-[A-Za-z0-9]+/);
        if (!m) {
          notes.push('closed shadow DOM inside nested cross-origin iframe not reachable');
          break;
        }
        await km.call('fill', { tabId, selector: '#l12-code', value: m[0] });
        await km.call('click', { tabId, selector: '#l12-seal' });
        await km.call('wait', { tabId, text: 'PASS:', timeout_ms: 4000 });
        break;
      }

      case 'L13_frontend_replicate': {
        const hv = await km.call('hover', { tabId, selector: '#replicate-card' });
        if (!hv.ok) notes.push(`hover unsupported/failed: ${hv.error}`);
        await km.call('click', { tabId, selector: '#l13-expand' });
        const ev = await km.call('evaluate', {
          tabId,
          code: `(() => {
            const c = document.getElementById('replicate-card');
            const cs = getComputedStyle(c);
            const anims = document.getAnimations({ subtree: true }).map((a) => {
              const t = a.effect?.getTiming ? a.effect.getTiming() : {};
              return { id: a.effect?.target?.id || a.effect?.target?.className || '', duration: t.duration, delay: t.delay || 0, easing: t.easing || '' };
            });
            return {
              fontFamily: cs.fontFamily, fontSize: cs.fontSize, fontWeight: cs.fontWeight,
              borderRadius: cs.borderRadius, bgRgb: cs.backgroundColor, padding: cs.padding, gap: cs.gap,
              hoverDuration: cs.transitionDuration, hoverEasing: cs.transitionTimingFunction, anims,
            };
          })()`,
        });
        const d = ev.data?.result ?? ev.data?.value ?? {};
        const drawerAnim = (d.anims || []).find((a) => String(a.id).includes('l13-drawer')) || (d.anims || [])[0] || {};
        const staggerAnims = (d.anims || []).filter((a) => String(a.id).includes('l13-stagger-item')).map((a) => Number(a.delay || 0)).sort((a, b) => a - b);
        const staggerStep = staggerAnims.length >= 2 ? (staggerAnims[1] - staggerAnims[0]) : 0;
        const hasOvershoot = /cubic-bezier\(\s*0\.34,\s*1\.56/i.test(String(drawerAnim.easing || ''));
        await km.call('fill', { tabId, selector: '#l13-font-family', value: String(d.fontFamily || '') });
        await km.call('fill', { tabId, selector: '#l13-font-size', value: String(d.fontSize || '') });
        await km.call('fill', { tabId, selector: '#l13-font-weight', value: String(d.fontWeight || '') });
        await km.call('fill', { tabId, selector: '#l13-border-radius', value: String(d.borderRadius || '') });
        await km.call('fill', { tabId, selector: '#l13-bg-rgb', value: String(d.bgRgb || '') });
        await km.call('fill', { tabId, selector: '#l13-padding', value: String(d.padding || '') });
        await km.call('fill', { tabId, selector: '#l13-gap', value: String(d.gap || '') });
        await km.call('fill', { tabId, selector: '#l13-hover-duration', value: String(d.hoverDuration || '').split(',')[0].trim() });
        await km.call('fill', { tabId, selector: '#l13-hover-easing', value: String(d.hoverEasing || '').split('),')[0].trim() + (String(d.hoverEasing || '').includes('),') ? ')' : '') });
        await km.call('fill', { tabId, selector: '#l13-expand-duration', value: String(drawerAnim.duration || '') });
        await km.call('fill', { tabId, selector: '#l13-expand-easing', value: String(drawerAnim.easing || '') });
        await km.call('fill', { tabId, selector: '#l13-stagger-delay', value: String(staggerStep) });
        await km.call('fill', { tabId, selector: '#l13-overshoot', value: hasOvershoot ? 'true' : 'false' });
        await km.call('click', { tabId, selector: '#l13-submit' });
        await km.call('wait', { tabId, text: 'PASS:', timeout_ms: 3000 });
        break;
      }
      }
    }
  } finally {
    if (tmpUploadFile) { try { fs.unlinkSync(tmpUploadFile); } catch {} }
    for (const eid of extraTabIds) {
      await km.call('close_tab', { tabId: eid }, { timeoutMs: 3000, record: false }).catch(() => {});
    }
    await km.cleanup({ dismissDialogTabId });
  }

  const wallMs = +(performance.now() - t0).toFixed(1);
  const grade = run.grades[levelId];
  return {
    levelId,
    passed: Boolean(grade?.passed),
    wall_ms: wallMs,
    ...km.summary(),
    server_attempts: grade?.attempts ?? 0,
    server_rejected: grade?.rejectedAttempts ?? 0,
    server_error: grade?.lastError ?? null,
    notes,
  };
}

const KIMI_AI_TOOLS = [
  { type: 'function', function: { name: 'snapshot', description: 'Semantic snapshot of current tab.', parameters: { type: 'object', properties: { tabId: { type: 'number' }, max_chars: { type: 'number' } } } } },
  { type: 'function', function: { name: 'read_page', description: 'Read text content of current tab.', parameters: { type: 'object', properties: { tabId: { type: 'number' }, max_chars: { type: 'number' } } } } },
  { type: 'function', function: { name: 'find', description: 'Find elements by text/role/placeholder.', parameters: { type: 'object', properties: { query: { type: 'string' }, tabId: { type: 'number' } }, required: ['query'] } } },
  { type: 'function', function: { name: 'fill', description: 'Fill input/textarea/select/contenteditable by selector or @e ref.', parameters: { type: 'object', properties: { selector: { type: 'string' }, value: { type: 'string' }, tabId: { type: 'number' } }, required: ['selector', 'value'] } } },
  { type: 'function', function: { name: 'click', description: 'Click element by selector or @e ref.', parameters: { type: 'object', properties: { selector: { type: 'string' }, tabId: { type: 'number' } }, required: ['selector'] } } },
  { type: 'function', function: { name: 'wait', description: 'Wait for CSS selector or text.', parameters: { type: 'object', properties: { selector: { type: 'string' }, text: { type: 'string' }, timeout_ms: { type: 'number' }, tabId: { type: 'number' } } } } },
  { type: 'function', function: { name: 'scroll', description: 'Scroll to "top", "bottom", selector, or delta_y.', parameters: { type: 'object', properties: { to: { type: 'string' }, delta_y: { type: 'number' }, tabId: { type: 'number' } } } } },
  { type: 'function', function: { name: 'evaluate', description: 'Evaluate JavaScript in active tab.', parameters: { type: 'object', properties: { code: { type: 'string' }, tabId: { type: 'number' } }, required: ['code'] } } },
  { type: 'function', function: { name: 'upload', description: 'Upload local file paths to file input.', parameters: { type: 'object', properties: { selector: { type: 'string' }, files: { type: 'array', items: { type: 'string' } }, tabId: { type: 'number' } }, required: ['selector', 'files'] } } },
  { type: 'function', function: { name: 'list_browser_tabs', description: 'List open browser tabs.', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'attach_tab', description: 'Attach existing tabId to session.', parameters: { type: 'object', properties: { tabId: { type: 'number' } }, required: ['tabId'] } } },
  { type: 'function', function: { name: 'send_keys', description: 'Send keyboard keys.', parameters: { type: 'object', properties: { keys: { type: 'string' }, tabId: { type: 'number' } }, required: ['keys'] } } },
];

async function callDeepSeek(messages) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  const t0 = performance.now();
  try {
    const resp = await fetch(`${LLM_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${LLM_API_KEY}` },
      body: JSON.stringify({ model: LLM_MODEL, messages, tools: KIMI_AI_TOOLS, tool_choice: 'auto', temperature: 0 }),
      signal: controller.signal,
    });
    const text = await resp.text();
    const ms = performance.now() - t0;
    if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${text.slice(0, 300)}`);
    return { ms, json: JSON.parse(text) };
  } finally {
    clearTimeout(timer);
  }
}

function trimToolResult(obj, maxChars = 6000) {
  const s = JSON.stringify(obj);
  return s.length <= maxChars ? s : s.slice(0, maxChars) + `... [truncated ${s.length - maxChars} chars]`;
}

async function runAiLevel(levelId, srv, run, sessionId) {
  const km = new KimiSession(sessionId, levelId === 'L8b_js_dialog' ? 4000 : 12000);
  const url = srv.levelUrl(levelId, run.runId);
  const exp = run.expected[levelId];
  const maxTurns = levelId === 'L1_long_form' ? 28 : 16;
  const t0 = performance.now();

  let tabId = null;
  let tmpUploadFile = null;
  let dismissDialogTabId = null;
  let llmTurns = 0;
  let llmMs = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let stopReason = 'unknown';
  let finalText = '';
  let llmError = null;
  const extraTabs = new Set();

  try {
    if (levelId === 'L8a_file_upload') {
      tmpUploadFile = path.join(os.tmpdir(), `kimi-ai-upload-${run.runId}.txt`);
      fs.writeFileSync(tmpUploadFile, `Kimi AI challenge\nTOKEN=${exp.token}\n`, 'utf8');
    }
    const nav = await km.call('navigate', { url, newTab: true, background: true }, { record: false });
    tabId = nav.data?.tabId ?? null;
    if (!nav.ok || tabId == null) {
      return { levelId, passed: false, stop_reason: 'navigate_failed' };
    }
    if (levelId === 'L8b_js_dialog') dismissDialogTabId = tabId;

    const hints = {
      L1_long_form: 'Read brief, fill all fields, submit once with DRAFT-ERR first, read validation error, update coupon_code, and resubmit.',
      L8a_file_upload: `Upload "${tmpUploadFile}" to #doc-upload and click #upload-submit.`,
    };
    const messages = [
      { role: 'system', content: `You are operating tabId=${tabId} via Kimi WebBridge tools. Interact with the page UI until PASS appears. Do not bypass forms with fetch().` },
      { role: 'user', content: `Task (${levelId}): ${hints[levelId] || 'Follow instructions on the page and submit until PASS.'}` },
    ];

    for (let turn = 1; turn <= maxTurns; turn++) {
      llmTurns = turn;
      let resp;
      try { resp = await callDeepSeek(messages); } catch (err) { llmError = String(err?.message || err); stopReason = 'llm_error'; break; }
      llmMs += resp.ms;
      const usage = resp.json?.usage || {};
      promptTokens += Number(usage.prompt_tokens || 0);
      completionTokens += Number(usage.completion_tokens || 0);
      totalTokens += Number(usage.total_tokens || 0);

      const msg = resp.json?.choices?.[0]?.message;
      if (!msg) { stopReason = 'empty_choice'; break; }
      messages.push(msg);
      const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
      if (!toolCalls.length) { finalText = String(msg.content || '').trim().slice(0, 350); stopReason = 'completed'; break; }

      for (const tc of toolCalls) {
        const name = tc.function?.name;
        let args = {};
        try { args = JSON.parse(tc.function?.arguments || '{}'); } catch {}
        if (name !== 'list_browser_tabs' && name !== 'attach_tab' && args.tabId == null) args.tabId = tabId;
        if (name === 'attach_tab' && args.tabId != null && args.tabId !== tabId) extraTabs.add(args.tabId);

        let payload;
        if (
          name === 'evaluate' &&
          (levelId.startsWith('L3') || levelId === 'L8b_js_dialog' || /^L(9|10|11|12|13)_/.test(levelId)) &&
          /\/api\/submit\/|\/api\/l11\/download|attachShadow/.test(String(args.code || ''))
        ) {
          payload = { ok: false, error: 'Policy block: direct fetch()/shadow bypass forbidden.' };
        } else {
          const r = await km.call(name, args);
          payload = r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error };
          if (name === 'attach_tab' && r.ok && args.tabId != null) tabId = args.tabId;
        }
        messages.push({ role: 'tool', tool_call_id: tc.id, content: trimToolResult(payload) });
      }
      if (run.grades[levelId]?.passed) { stopReason = 'server_passed'; break; }
      if (turn === maxTurns) stopReason = 'max_turns';
    }
  } finally {
    if (tmpUploadFile) { try { fs.unlinkSync(tmpUploadFile); } catch {} }
    for (const eid of extraTabs) {
      await km.call('close_tab', { tabId: eid }, { timeoutMs: 3000, record: false }).catch(() => {});
    }
    await km.cleanup({ dismissDialogTabId });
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
    ...km.summary(),
    server_attempts: grade?.attempts ?? 0,
    server_rejected: grade?.rejectedAttempts ?? 0,
    server_error: grade?.lastError ?? null,
    llm_error: llmError,
    final_text: finalText,
  };
}

function summarize(targetLevels, perLevel, isAi) {
  return targetLevels.map((lvl) => {
    const arr = perLevel[lvl.id];
    const passCount = arr.filter((x) => x.passed).length;
    return {
      id: lvl.id,
      group: lvl.group,
      title: lvl.title,
      pass_count: passCount,
      rounds: arr.length,
      pass_rate: +(passCount / arr.length).toFixed(3),
      median_wall_ms: median(arr.map((x) => x.wall_ms)),
      ...(isAi ? {
        median_llm_turns: median(arr.map((x) => x.llm_turns)),
        median_total_tokens: median(arr.map((x) => x.total_tokens)),
        sample_stop_reason: arr[0]?.stop_reason || null,
      } : {}),
      median_calls: median(arr.map((x) => x.call_count)),
      median_bytes: median(arr.map((x) => x.response_bytes)),
      median_est_tokens: median(arr.map((x) => x.est_tokens)),
      sample_notes: arr[0]?.notes || [],
      sample_server_error: arr.find((x) => !x.passed)?.server_error || null,
      sample_failed_calls: arr.find((x) => x.failed_calls?.length)?.failed_calls?.slice(0, 5) || [],
    };
  });
}

async function main() {
  const { status: st, tools } = await checkKimiStatus();
  if (CHECK_ONLY) {
    console.log(JSON.stringify({ ok: true, status: st, tools }, null, 2));
    return;
  }
  const srv = await startChallengeServer();
  const targetLevels = LEVELS.filter((l) => !FILTER || FILTER.has(l.id));
  const envBase = {
    date: new Date().toISOString(),
    tool: 'kimi-webbridge',
    extension_version: st.extension_version || st.version || '2.0.41',
    chrome: chromeVersion(),
    node: process.version,
    os: `${os.type()} ${os.release()} ${os.arch()}`,
  };

  try {
    if (MODE === 'scripted' || MODE === 'both') {
      const perLevel = Object.fromEntries(targetLevels.map((l) => [l.id, []]));
      console.log(`Running Kimi WebBridge scripted (${targetLevels.length} levels x ${ROUNDS} rounds)`);
      for (let r = 1; r <= ROUNDS; r++) {
        const run = srv.createRun(`kimi_sc_r${r}`);
        console.log(`\n--- Kimi Scripted Round ${r}/${ROUNDS} ---`);
        for (const lvl of targetLevels) {
          const res = await runScriptedLevel(lvl.id, srv, run, `kimi-sc-r${r}-${lvl.id}`);
          perLevel[lvl.id].push(res);
          console.log(`  [${res.passed ? 'PASS' : 'FAIL'}] ${lvl.id.padEnd(32)} ${String(res.wall_ms).padStart(7)} ms | calls=${String(res.call_count).padStart(2)}${res.passed ? '' : ' | ' + (res.server_error || res.notes?.[0] || '')}`);
        }
      }
      const levels = summarize(targetLevels, perLevel, false);
      const payload = {
        env: { ...envBase, mode: 'scripted', rounds: ROUNDS },
        totals: {
          levels_tested: levels.length,
          levels_passed_all_rounds: levels.filter((s) => s.pass_count === s.rounds).length,
          levels_any_pass: levels.filter((s) => s.pass_count > 0).length,
        },
        levels,
        raw_runs: perLevel,
      };
      fs.writeFileSync(SCRIPTED_OUT, JSON.stringify(payload, null, 2) + '\n');
      console.log(`Saved: ${SCRIPTED_OUT} (${payload.totals.levels_passed_all_rounds}/${levels.length} passed)`);
    }

    if (MODE === 'ai' || MODE === 'both') {
      const perLevel = Object.fromEntries(targetLevels.map((l) => [l.id, []]));
      console.log(`\nRunning Kimi WebBridge AI (${LLM_MODEL}, ${targetLevels.length} levels x ${AI_ROUNDS} rounds)`);
      for (let r = 1; r <= AI_ROUNDS; r++) {
        const run = srv.createRun(`kimi_ai_r${r}`);
        for (const lvl of targetLevels) {
          const res = await runAiLevel(lvl.id, srv, run, `kimi-ai-r${r}-${lvl.id}`);
          perLevel[lvl.id].push(res);
          console.log(`  [${res.passed ? 'PASS' : 'FAIL'}] ${lvl.id.padEnd(32)} ${String(res.wall_ms).padStart(7)} ms | turns=${String(res.llm_turns).padStart(2)} | tok=${String(res.total_tokens).padStart(6)}${res.passed ? '' : ' | ' + (res.server_error || res.llm_error || res.stop_reason)}`);
        }
      }
      const levels = summarize(targetLevels, perLevel, true);
      const payload = {
        env: { ...envBase, mode: 'ai_driven', llm_model: LLM_MODEL, llm_base_url: LLM_BASE_URL, rounds: AI_ROUNDS },
        totals: {
          levels_tested: levels.length,
          levels_passed_all_rounds: levels.filter((s) => s.pass_count === s.rounds).length,
          levels_any_pass: levels.filter((s) => s.pass_count > 0).length,
          sum_total_tokens_r1: targetLevels.reduce((a, l) => a + (perLevel[l.id][0]?.total_tokens || 0), 0),
        },
        levels,
        raw_runs: perLevel,
      };
      fs.writeFileSync(AI_OUT, JSON.stringify(payload, null, 2) + '\n');
      console.log(`Saved: ${AI_OUT} (${payload.totals.levels_passed_all_rounds}/${levels.length} passed)`);
    }
  } finally {
    await srv.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
