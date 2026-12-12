#!/usr/bin/env node
// OpenCLI (@jackwener/opencli) challenge runner: Scheme A (scripted) and Scheme B (AI-driven via DeepSeek).
// Uses /tmp/bench-tools/node_modules/@jackwener/opencli BrowserBridge API.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { createRequire } from 'node:module';
import { startChallengeServer, LEVELS } from './server.mjs';

const OPENCLI_ROOT = '/tmp/bench-tools/node_modules/@jackwener/opencli';
const { BrowserBridge } = await import(`${OPENCLI_ROOT}/dist/src/browser/bridge.js`);
const { resolveTargetJs, selectResolvedJs } = await import(`${OPENCLI_ROOT}/dist/src/browser/target-resolver.js`);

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
const SCRIPTED_OUT = opt('--scripted-out', path.resolve('docs/assets/challenge-scripted-opencli-v1.4.4.json'));
const AI_OUT = opt('--ai-out', path.resolve('docs/assets/challenge-ai-opencli-deepseek-v1.4.4.json'));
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
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? +s[mid].toFixed(1) : +((s[mid - 1] + s[mid]) / 2).toFixed(1);
}

class OcMetrics {
  constructor() {
    this.calls = [];
    this.totalBytes = 0;
    this.totalCallMs = 0;
  }
  async track(action, fn, timeoutMs = 12000) {
    const t0 = performance.now();
    try {
      const val = await Promise.race([
        fn(),
        new Promise((_, rej) => setTimeout(() => rej(new Error(`OpenCLI call timeout after ${timeoutMs}ms (${action})`)), timeoutMs)),
      ]);
      const ms = performance.now() - t0;
      const bytes = Buffer.byteLength(val === undefined ? '{}' : JSON.stringify(val), 'utf8');
      this.calls.push({ action, ok: true, ms: +ms.toFixed(1), bytes, error: null });
      this.totalBytes += bytes;
      this.totalCallMs += ms;
      return val;
    } catch (err) {
      const ms = performance.now() - t0;
      const msg = String(err?.message || err).slice(0, 240);
      const bytes = Buffer.byteLength(JSON.stringify({ error: msg }), 'utf8');
      this.calls.push({ action, ok: false, ms: +ms.toFixed(1), bytes, error: msg });
      this.totalBytes += bytes;
      this.totalCallMs += ms;
      throw err;
    }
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

async function selectOption(page, selector, val) {
  const res = await page.evaluate(resolveTargetJs(selector));
  if (!res?.ok && !res?.resolved) {
    // resolveTargetJs sets window.__resolved and returns summary object
  }
  const selRes = await page.evaluate(selectResolvedJs(val));
  if (selRes?.error) throw new Error(selRes.error);
  return selRes;
}

async function runScriptedLevel(levelId, srv, run, sessionId) {
  const bridge = new BrowserBridge();
  const m = new OcMetrics();
  const url = srv.levelUrl(levelId, run.runId);
  const exp = run.expected[levelId];
  const notes = [];
  let tmpUploadFile = null;
  let tmpDownloadFile = null;
  let page = null;
  const t0 = performance.now();

  try {
    page = await bridge.connect({ session: sessionId, windowMode: 'background' });
    await m.track('goto', () => page.goto(url));

    switch (levelId) {
      case 'L1_long_form': {
        await m.track('snapshot', () => page.snapshot({ interactive: true }));
        for (const [sel, val] of [
          ['#full_name', exp.full_name],
          ['#email', exp.email],
          ['#phone', exp.phone],
          ['#birth_date', exp.birth_date],
          ['#city', exp.city],
          ['#postal_code', exp.postal_code],
        ]) {
          await m.track('fillText', () => page.fillText(sel, val));
        }
        for (const [sel, val] of [
          ['#country', exp.country],
          ['#department', exp.department],
          ['#experience', exp.experience],
          ['#account_type', exp.account_type],
        ]) {
          await m.track('select', () => selectOption(page, sel, val));
        }
        await m.track('wait', () => page.wait({ selector: '#company_name', timeout: 4000 }));
        await m.track('fillText', () => page.fillText('#company_name', exp.company_name));
        await m.track('fillText', () => page.fillText('#team_size', exp.team_size));
        for (const sel of ['#contact_email', '#tier_pro', '#agree_terms', '#subscribe_updates', '#need_invoice']) {
          await m.track('click', () => page.click(sel));
        }
        await m.track('wait', () => page.wait({ selector: '#tax_id', timeout: 4000 }));
        await m.track('fillText', () => page.fillText('#tax_id', exp.tax_id));
        await m.track('fillText', () => page.fillText('#website', exp.website));
        await m.track('fillText', () => page.fillText('#github_handle', exp.github_handle));
        await m.track('fillText', () => page.fillText('#coupon_code', exp.initial_coupon));
        await m.track('fillText', () => page.fillText('#bio', exp.bio));

        await m.track('click', () => page.click('#l1-submit'));
        await m.track('wait', () => page.wait({ selector: '#form-error', timeout: 4000 }));
        const errTxt = await m.track('evaluate', () => page.evaluate("document.getElementById('form-error')?.textContent || ''"));
        const match = /replace with ([A-Z0-9-]+)/.exec(String(errTxt || ''));
        await m.track('fillText', () => page.fillText('#coupon_code', match ? match[1] : exp.coupon_code));
        await m.track('click', () => page.click('#l1-submit'));
        await m.track('wait', () => page.wait({ text: 'PASS:', timeout: 4000 }));
        break;
      }

      case 'L2_controlled_input': {
        await m.track('snapshot', () => page.snapshot({ interactive: true }));
        await m.track('fillText', () => page.fillText('#ctrl-title', exp.title));
        await m.track('fillText', () => page.fillText('#ctrl-code', exp.code));
        await m.track('select', () => selectOption(page, '#ctrl-priority', exp.priority));
        await m.track('fillText', () => page.fillText('#ctrl-notes', exp.notes));
        await m.track('click', () => page.click('#l2-submit'));
        await m.track('wait', () => page.wait({ text: 'PASS:', timeout: 4000 }));
        break;
      }

      case 'L3a_shadow_dom': {
        await m.track('snapshot', () => page.snapshot({ interactive: true }));
        await m.track('fillText', () => page.fillText('#shadow-secret', exp.secret));
        await m.track('click', () => page.click('#shadow-submit'));
        await m.track('wait', () => page.wait({ text: 'PASS:', timeout: 3000 }));
        break;
      }

      case 'L3b_iframe_same_origin': {
        const frames = await m.track('frames', () => page.frames());
        const f = frames.find((fr) => String(fr.url || '').includes('/frame/l3b'));
        if (!f) { notes.push('same-origin frame not found'); break; }
        await m.track('evaluateInFrame', () => page.evaluateInFrame(
          `(() => { const inp = document.getElementById('frame-code'); inp.value = ${JSON.stringify(exp.code)}; document.getElementById('frame-submit').click(); })()`,
          f.index
        ));
        await m.track('wait', () => page.wait({ timeout: 500 }));
        break;
      }

      case 'L3c_iframe_cross_origin': {
        const frames = await m.track('frames', () => page.frames());
        const f = frames.find((fr) => String(fr.url || '').includes('/frame/l3c'));
        if (!f) { notes.push('cross-origin frame not found'); break; }
        await m.track('evaluateInFrame', () => page.evaluateInFrame(
          `(() => { const inp = document.getElementById('cross-code'); inp.value = ${JSON.stringify(exp.code)}; document.getElementById('cross-submit').click(); })()`,
          f.index
        ));
        await m.track('wait', () => page.wait({ timeout: 500 }));
        break;
      }

      case 'L4_async_lazy': {
        await m.track('wait', () => page.wait({ selector: '#async-action:not([disabled])', timeout: 5000 }));
        await m.track('click', () => page.click('#async-action'));
        await m.track('wait', () => page.wait({ text: 'CLAIM-', timeout: 3000 }));
        const toast = await m.track('evaluate', () => page.evaluate("document.getElementById('toast')?.textContent || ''"));
        const claimMatch = /CLAIM-[A-Z0-9]+/.exec(String(toast || ''));
        for (let i = 0; i < 6; i++) {
          await m.track('scroll', () => page.scroll('down', 1200));
          const txt = await m.track('evaluate', () => page.evaluate("document.getElementById('lazy-item-42')?.textContent || null"));
          if (txt) break;
        }
        const lazyTxt = await m.track('evaluate', () => page.evaluate("document.getElementById('lazy-item-42')?.textContent || ''"));
        const lazyMatch = /LAZY42-[A-Z0-9]+/.exec(String(lazyTxt || ''));
        await m.track('fillText', () => page.fillText('#claim-input', claimMatch ? claimMatch[0] : ''));
        await m.track('fillText', () => page.fillText('#lazy-key-input', lazyMatch ? lazyMatch[0] : ''));
        await m.track('click', () => page.click('#l4-submit'));
        await m.track('wait', () => page.wait({ text: 'PASS:', timeout: 3000 }));
        break;
      }

      case 'L5_strict_csp': {
        await m.track('wait', () => page.wait({ text: 'READY', timeout: 4000 }));
        const tok = await m.track('evaluate', () => page.evaluate('window.__CSP_RUNTIME__?.token'));
        await m.track('fillText', () => page.fillText('#csp-token', String(tok || '')));
        await m.track('click', () => page.click('#csp-submit'));
        await m.track('wait', () => page.wait({ text: 'PASS:', timeout: 3000 }));
        break;
      }

      case 'L6_large_list': {
        await m.track('click', () => page.click('#select-2417'));
        await m.track('wait', () => page.wait({ text: 'PASS:', timeout: 4000 }));
        break;
      }

      case 'L7_new_tab': {
        await m.track('click', () => page.click('#open-detail'));
        await page.sleep(0.4);
        const tabs = await m.track('tabs', () => page.tabs());
        const detail = (tabs || []).find((t) => String(t.url || '').includes('L7_new_tab_detail'));
        if (!detail) { notes.push('detail tab not found'); break; }
        await m.track('selectTab', () => page.selectTab(detail.targetId || detail.id));
        await m.track('wait', () => page.wait({ selector: '#verify-code', timeout: 4000 }));
        await m.track('fillText', () => page.fillText('#verify-code', exp.code));
        await m.track('click', () => page.click('#verify-submit'));
        await m.track('wait', () => page.wait({ text: 'PASS:', timeout: 4000 }));
        await m.track('closeTab', () => page.closeTab(detail.targetId || detail.id)).catch(() => {});
        break;
      }

      case 'L8a_file_upload': {
        tmpUploadFile = path.join(os.tmpdir(), `opencli-upload-${run.runId}.txt`);
        fs.writeFileSync(tmpUploadFile, `OpenCLI challenge\nTOKEN=${exp.token}\n`, 'utf8');
        await m.track('uploadFiles', () => page.uploadFiles('#doc-upload', [tmpUploadFile]));
        await m.track('click', () => page.click('#upload-submit'));
        await m.track('wait', () => page.wait({ text: 'PASS:', timeout: 4000 }));
        break;
      }

      case 'L8b_js_dialog': {
        // Trigger confirm asynchronously without awaiting if it blocks Page.evaluate
        const clickPromise = m.track('click', () => page.click('#trigger-confirm')).catch((e) => {
          notes.push(`click confirm note: ${e.message}`);
        });
        await page.sleep(0.35);
        await m.track('dialog', () => page.handleJavaScriptDialog(true));
        await clickPromise;
        await m.track('wait', () => page.wait({ text: 'PASS:', timeout: 3000 }));
        break;
      }

      case 'L8c_contenteditable': {
        await m.track('fillText', () => page.fillText('#rich-editor', exp.text));
        await m.track('click', () => page.click('#rich-submit'));
        await m.track('wait', () => page.wait({ text: 'PASS:', timeout: 4000 }));
        break;
      }

      case 'L9_occluded_click': {
        let occludedRejected = false;
        let res = null;
        try {
          res = await m.track('click', () => page.click('#submit-action'));
          // OpenCLI falls back to el.click() on hit==='other' without throwing!
          if (res?.hit !== 'other') {
            notes.push(`occluded click succeeded without detecting hit=other (result=${JSON.stringify(res)})`);
          }
        } catch {
          occludedRejected = true;
        }
        // Check fairness: if tool claimed success without rejecting/blocking occlusion via JS fallback
        if (!occludedRejected && res?.click_method === 'js') {
          notes.push(`OpenCLI bypassed occlusion via JS el.click() (hit=${res.hit}) instead of blocking occluded click`);
          break;
        }
        await m.track('click', () => page.click('#dismiss-overlay'));
        await m.track('click', () => page.click('#submit-action'));
        await m.track('wait', () => page.wait({ text: 'PASS:', timeout: 4000 }));
        break;
      }

      case 'L10_combobox_drag': {
        await m.track('typeText', () => page.typeText('#city-combo', exp.comboQuery));
        await m.track('wait', () => page.wait({ selector: '.combo-opt', timeout: 4000 }));
        await m.track('click', () => page.click('.combo-opt'));
        // OpenCLI drag only supports element->element drag (no pixel delta_x); try dragging handle onto #l10-submit or track
        await m.track('drag', () => page.drag('#drag-handle', '#drag-track'));
        await m.track('click', () => page.click('#l10-submit'));
        await m.track('wait', () => page.wait({ text: 'PASS:', timeout: 3000 }));
        break;
      }

      case 'L11_download_flow': {
        await m.track('click', () => page.click('#export-btn'));
        const dl = await m.track('waitForDownload', () => page.waitForDownload('tabbeam-l11', 8000));
        if (!dl?.downloaded || !dl?.filename) {
          notes.push(`waitForDownload failed: ${JSON.stringify(dl)}`);
          break;
        }
        tmpDownloadFile = dl.filename;
        const parsed = JSON.parse(fs.readFileSync(dl.filename, 'utf8'));
        await m.track('fillText', () => page.fillText('#dl-token', parsed.token || ''));
        await m.track('click', () => page.click('#dl-submit'));
        await m.track('wait', () => page.wait({ text: 'PASS:', timeout: 4000 }));
        break;
      }

      case 'L12_closed_shadow_nested_iframe': {
        await m.track('click', () => page.click('#spa-nav-workspace'));
        await page.sleep(0.35);
        const snap = await m.track('snapshot', () => page.snapshot({ interactive: false }));
        const mTok = /CLZ-[A-Za-z0-9]+/.exec(JSON.stringify(snap));
        if (!mTok) {
          notes.push('closed Shadow DOM inside nested cross-origin iframe unreachable in OpenCLI snapshot/DOM');
          break;
        }
        await m.track('fillText', () => page.fillText('#l12-code', mTok[0]));
        await m.track('click', () => page.click('#l12-seal'));
        await m.track('wait', () => page.wait({ text: 'PASS:', timeout: 4000 }));
        break;
      }

      case 'L13_frontend_replicate': {
        if (typeof page.hover === 'function') {
          await m.track('hover', () => page.hover('#replicate-card'));
        } else {
          notes.push('hover unsupported in OpenCLI BrowserBridge');
        }
        await m.track('click', () => page.click('#l13-expand'));
        const d = await m.track('evaluate', () => page.evaluate(`(() => {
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
        })()`));
        const drawerAnim = (d?.anims || []).find((a) => String(a.id).includes('l13-drawer')) || (d?.anims || [])[0] || {};
        const staggerAnims = (d?.anims || []).filter((a) => String(a.id).includes('l13-stagger-item')).map((a) => Number(a.delay || 0)).sort((a, b) => a - b);
        const staggerStep = staggerAnims.length >= 2 ? (staggerAnims[1] - staggerAnims[0]) : 0;
        const hasOvershoot = /cubic-bezier\(\s*0\.34,\s*1\.56/i.test(String(drawerAnim.easing || ''));
        await m.track('fillText', () => page.fillText('#l13-font-family', String(d?.fontFamily || '')));
        await m.track('fillText', () => page.fillText('#l13-font-size', String(d?.fontSize || '')));
        await m.track('fillText', () => page.fillText('#l13-font-weight', String(d?.fontWeight || '')));
        await m.track('fillText', () => page.fillText('#l13-border-radius', String(d?.borderRadius || '')));
        await m.track('fillText', () => page.fillText('#l13-bg-rgb', String(d?.bgRgb || '')));
        await m.track('fillText', () => page.fillText('#l13-padding', String(d?.padding || '')));
        await m.track('fillText', () => page.fillText('#l13-gap', String(d?.gap || '')));
        await m.track('fillText', () => page.fillText('#l13-hover-duration', String(d?.hoverDuration || '').split(',')[0].trim()));
        await m.track('fillText', () => page.fillText('#l13-hover-easing', String(d?.hoverEasing || '').split('),')[0].trim() + (String(d?.hoverEasing || '').includes('),') ? ')' : '')));
        await m.track('fillText', () => page.fillText('#l13-expand-duration', String(drawerAnim.duration || '')));
        await m.track('fillText', () => page.fillText('#l13-expand-easing', String(drawerAnim.easing || '')));
        await m.track('fillText', () => page.fillText('#l13-stagger-delay', String(staggerStep)));
        await m.track('select', () => selectOption(page, '#l13-overshoot', hasOvershoot ? 'true' : 'false'));
        await m.track('click', () => page.click('#l13-submit'));
        await m.track('wait', () => page.wait({ text: 'PASS:', timeout: 4000 }));
        break;
      }
    }
  } catch (err) {
    notes.push(String(err?.message || err).slice(0, 240));
  } finally {
    if (tmpUploadFile) { try { fs.unlinkSync(tmpUploadFile); } catch {} }
    if (tmpDownloadFile) { try { fs.unlinkSync(tmpDownloadFile); } catch {} }
    if (page?.closeTab) {
      await Promise.race([page.closeTab().catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
    }
    await Promise.race([bridge.close().catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
  }

  const wallMs = +(performance.now() - t0).toFixed(1);
  const grade = run.grades[levelId];
  return {
    levelId,
    passed: Boolean(grade?.passed),
    wall_ms: wallMs,
    ...m.summary(),
    server_attempts: grade?.attempts ?? 0,
    server_rejected: grade?.rejectedAttempts ?? 0,
    server_error: grade?.lastError ?? null,
    notes,
  };
}

const OC_AI_TOOLS = [
  { type: 'function', function: { name: 'snapshot', description: 'Capture page snapshot (accessibility/DOM).', parameters: { type: 'object', properties: { interactive: { type: 'boolean' } } } } },
  { type: 'function', function: { name: 'fill', description: 'Fill text input/textarea/contenteditable by CSS selector or ref.', parameters: { type: 'object', properties: { target: { type: 'string' }, value: { type: 'string' } }, required: ['target', 'value'] } } },
  { type: 'function', function: { name: 'select_option', description: 'Select option value/label on <select> element.', parameters: { type: 'object', properties: { target: { type: 'string' }, value: { type: 'string' } }, required: ['target', 'value'] } } },
  { type: 'function', function: { name: 'type_text', description: 'Click target and type real keyboard characters.', parameters: { type: 'object', properties: { target: { type: 'string' }, text: { type: 'string' } }, required: ['target', 'text'] } } },
  { type: 'function', function: { name: 'click', description: 'Click element by CSS selector or ref.', parameters: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'] } } },
  { type: 'function', function: { name: 'drag', description: 'Drag source element onto target element.', parameters: { type: 'object', properties: { source: { type: 'string' }, target: { type: 'string' } }, required: ['source', 'target'] } } },
  { type: 'function', function: { name: 'wait_for', description: 'Wait for selector, text, or timeout_ms.', parameters: { type: 'object', properties: { selector: { type: 'string' }, text: { type: 'string' }, timeout_ms: { type: 'number' } } } } },
  { type: 'function', function: { name: 'scroll', description: 'Scroll down or up by amount pixels.', parameters: { type: 'object', properties: { direction: { type: 'string' }, amount: { type: 'number' } } } } },
  { type: 'function', function: { name: 'evaluate', description: 'Evaluate JavaScript in page (optional frameIndex).', parameters: { type: 'object', properties: { code: { type: 'string' }, frameIndex: { type: 'number' } }, required: ['code'] } } },
  { type: 'function', function: { name: 'frames', description: 'List frame indices and URLs.', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'upload_files', description: 'Upload file paths to <input type="file">.', parameters: { type: 'object', properties: { target: { type: 'string' }, files: { type: 'array', items: { type: 'string' } } }, required: ['target', 'files'] } } },
  { type: 'function', function: { name: 'handle_dialog', description: 'Accept or dismiss active JS dialog.', parameters: { type: 'object', properties: { accept: { type: 'boolean' } }, required: ['accept'] } } },
  { type: 'function', function: { name: 'tabs', description: 'List open tabs.', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'select_tab', description: 'Switch to tab targetId.', parameters: { type: 'object', properties: { targetId: { type: 'string' } }, required: ['targetId'] } } },
  { type: 'function', function: { name: 'wait_download', description: 'Wait for browser download and read file text.', parameters: { type: 'object', properties: { pattern: { type: 'string' }, timeout_ms: { type: 'number' } } } } },
];

async function callDeepSeek(messages) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  const t0 = performance.now();
  try {
    const resp = await fetch(`${LLM_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${LLM_API_KEY}` },
      body: JSON.stringify({ model: LLM_MODEL, messages, tools: OC_AI_TOOLS, tool_choice: 'auto', temperature: 0 }),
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

function trimJson(v, maxChars = 6500) {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length <= maxChars ? s : s.slice(0, maxChars) + `... [truncated ${s.length - maxChars} chars]`;
}

async function runAiLevel(levelId, srv, run, sessionId) {
  const bridge = new BrowserBridge();
  const m = new OcMetrics();
  const url = srv.levelUrl(levelId, run.runId);
  const exp = run.expected[levelId];
  const maxTurns = levelId === 'L1_long_form' ? 28 : 16;
  const t0 = performance.now();

  let tmpUploadFile = null;
  const tmpDownloaded = [];
  let llmTurns = 0;
  let llmMs = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let stopReason = 'unknown';
  let finalText = '';
  let llmError = null;

  try {
    if (levelId === 'L8a_file_upload') {
      tmpUploadFile = path.join(os.tmpdir(), `opencli-ai-upload-${run.runId}.txt`);
      fs.writeFileSync(tmpUploadFile, `OpenCLI AI challenge\nTOKEN=${exp.token}\n`, 'utf8');
    }
    var page = await Promise.race([
      bridge.connect({ session: sessionId, windowMode: 'background' }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('OpenCLI connect timeout')), 12000)),
    ]);
    await Promise.race([
      page.goto(url),
      new Promise((_, rej) => setTimeout(() => rej(new Error('OpenCLI goto timeout')), 12000)),
    ]);

    const hints = {
      L1_long_form: 'Use snapshot, fill/select_option all fields, submit once with DRAFT-ERR first, read validation error, update coupon_code, and resubmit.',
      L8a_file_upload: `Upload "${tmpUploadFile}" to #doc-upload via upload_files and click #upload-submit.`,
    };
    const messages = [
      { role: 'system', content: 'You are operating OpenCLI browser tools. Interact with page UI until PASS appears. Do not bypass forms with fetch().' },
      { role: 'user', content: `Task (${levelId}): ${hints[levelId] || 'Inspect page and complete the challenge until PASS.'}` },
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
        let payload;
        try {
          if (name === 'snapshot') {
            const snap = await m.track('snapshot', () => page.snapshot({ interactive: Boolean(args.interactive) }));
            payload = { ok: true, snapshot: trimJson(snap, 6500) };
          } else if (name === 'fill') {
            await m.track('fill', () => page.fillText(args.target, String(args.value)));
            payload = { ok: true };
          } else if (name === 'select_option') {
            await m.track('select_option', () => selectOption(page, args.target, String(args.value)));
            payload = { ok: true };
          } else if (name === 'type_text') {
            await m.track('type_text', () => page.typeText(args.target, String(args.text)));
            payload = { ok: true };
          } else if (name === 'click') {
            const r = await m.track('click', () => page.click(args.target));
            payload = { ok: true, result: r };
          } else if (name === 'drag') {
            const r = await m.track('drag', () => page.drag(args.source, args.target));
            payload = { ok: true, result: r };
          } else if (name === 'wait_for') {
            await m.track('wait_for', () => page.wait({
              ...(args.selector ? { selector: args.selector } : {}),
              ...(args.text ? { text: args.text } : {}),
              timeout: Math.min(8000, Number(args.timeout_ms) || 4000),
            }));
            payload = { ok: true };
          } else if (name === 'scroll') {
            await m.track('scroll', () => page.scroll(args.direction || 'down', Number(args.amount || 1000)));
            payload = { ok: true };
          } else if (name === 'frames') {
            const fr = await m.track('frames', () => page.frames());
            payload = { ok: true, frames: fr };
          } else if (name === 'evaluate') {
            if ((levelId.startsWith('L3') || levelId === 'L8b_js_dialog' || /^L(9|10|11|12|13)_/.test(levelId)) && /\/api\/submit\/|\/api\/l11\/download|attachShadow/.test(String(args.code || ''))) {
              payload = { ok: false, error: 'Policy block: direct fetch()/shadow bypass forbidden.' };
            } else if (args.frameIndex != null) {
              const v = await m.track('evaluateInFrame', () => page.evaluateInFrame(String(args.code), Number(args.frameIndex)));
              payload = { ok: true, value: v };
            } else {
              const v = await m.track('evaluate', () => page.evaluate(String(args.code)));
              payload = { ok: true, value: v };
            }
          } else if (name === 'upload_files') {
            await m.track('upload_files', () => page.uploadFiles(args.target, args.files));
            payload = { ok: true };
          } else if (name === 'handle_dialog') {
            await m.track('handle_dialog', () => page.handleJavaScriptDialog(Boolean(args.accept)));
            payload = { ok: true };
          } else if (name === 'tabs') {
            const t = await m.track('tabs', () => page.tabs());
            payload = { ok: true, tabs: t };
          } else if (name === 'select_tab') {
            await m.track('select_tab', () => page.selectTab(args.targetId));
            payload = { ok: true };
          } else if (name === 'wait_download') {
            const dl = await m.track('wait_download', () => page.waitForDownload(args.pattern || '', Math.min(8000, Number(args.timeout_ms) || 6000)));
            if (dl?.filename && fs.existsSync(dl.filename)) {
              tmpDownloaded.push(dl.filename);
              dl.text = fs.readFileSync(dl.filename, 'utf8').slice(0, 4096);
            }
            payload = { ok: Boolean(dl?.downloaded), download: dl };
          } else {
            payload = { ok: false, error: `Unknown tool ${name}` };
          }
        } catch (err) {
          payload = { ok: false, error: String(err?.message || err).slice(0, 240) };
        }
        messages.push({ role: 'tool', tool_call_id: tc.id, content: trimJson(payload, 6500) });
      }
      if (run.grades[levelId]?.passed) { stopReason = 'server_passed'; break; }
      if (turn === maxTurns) stopReason = 'max_turns';
    }
  } catch (err) {
    llmError = String(err?.message || err).slice(0, 240);
    stopReason = 'runner_error';
  } finally {
    if (tmpUploadFile) { try { fs.unlinkSync(tmpUploadFile); } catch {} }
    for (const f of tmpDownloaded) { try { fs.unlinkSync(f); } catch {} }
    if (typeof page !== 'undefined' && page?.closeTab) {
      await Promise.race([page.closeTab().catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
    }
    await Promise.race([bridge.close().catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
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
    ...m.summary(),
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
  if (CHECK_ONLY) {
    const bridge = new BrowserBridge();
    const page = await bridge.connect({ session: 'opencli-probe', windowMode: 'background' });
    const tabs = await page.tabs();
    await bridge.close();
    console.log(JSON.stringify({ ok: true, tabs: tabs?.length ?? 0 }, null, 2));
    return;
  }

  const srv = await startChallengeServer();
  const targetLevels = LEVELS.filter((l) => !FILTER || FILTER.has(l.id));
  const pkg = JSON.parse(fs.readFileSync(`${OPENCLI_ROOT}/package.json`, 'utf8'));
  const envBase = {
    date: new Date().toISOString(),
    tool: 'opencli',
    opencli_version: pkg.version,
    chrome: chromeVersion(),
    node: process.version,
    os: `${os.type()} ${os.release()} ${os.arch()}`,
  };

  try {
    if (MODE === 'scripted' || MODE === 'both') {
      const perLevel = Object.fromEntries(targetLevels.map((l) => [l.id, []]));
      console.log(`Running OpenCLI scripted (${targetLevels.length} levels x ${ROUNDS} rounds)`);
      for (let r = 1; r <= ROUNDS; r++) {
        const run = srv.createRun(`oc_sc_r${r}`);
        console.log(`\n--- OpenCLI Scripted Round ${r}/${ROUNDS} ---`);
        for (const lvl of targetLevels) {
          const res = await runScriptedLevel(lvl.id, srv, run, `oc-sc-r${r}-${lvl.id}`);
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
      console.log(`\nRunning OpenCLI AI (${LLM_MODEL}, ${targetLevels.length} levels x ${AI_ROUNDS} rounds)`);
      for (let r = 1; r <= AI_ROUNDS; r++) {
        const run = srv.createRun(`oc_ai_r${r}`);
        for (const lvl of targetLevels) {
          const res = await runAiLevel(lvl.id, srv, run, `oc-ai-r${r}-${lvl.id}`);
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
