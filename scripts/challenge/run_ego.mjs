#!/usr/bin/env node
// ego-browser challenge runner: Scheme A (scripted) and Scheme B (AI-driven via DeepSeek).
// Spawns `ego-browser nodejs --timeout-ms 600000` with stdin worker script while local challenge server runs async.
// Usage: node scripts/challenge/run_ego.mjs [--mode scripted|ai|both] [--rounds 3] [--ai-rounds 1]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { startChallengeServer, LEVELS } from './server.mjs';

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
const FILTER = opt('--levels', '')
  ? opt('--levels', '').split(',').map((s) => s.trim()).filter(Boolean)
  : LEVELS.map((l) => l.id);

function egoVersion() {
  try {
    return execFileSync('ego-browser', ['--version'], { encoding: 'utf8', timeout: 5000 }).trim();
  } catch {
    return 'unknown';
  }
}

function buildWorkerScript(cfg) {
  return `
const fs = await import('node:fs');
const os = await import('node:os');
const path = await import('node:path');
const { performance } = await import('node:perf_hooks');

const CFG = ${JSON.stringify(cfg)};

function median(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? +s[mid].toFixed(1) : +((s[mid - 1] + s[mid]) / 2).toFixed(1);
}

class EgoMetrics {
  constructor() {
    this.calls = [];
    this.totalBytes = 0;
    this.totalCallMs = 0;
  }
  async track(action, fn) {
    const t0 = performance.now();
    try {
      const val = await fn();
      const ms = performance.now() - t0;
      const serialized = val === undefined ? '{}' : (typeof val === 'string' ? val : JSON.stringify(val));
      const bytes = Buffer.byteLength(serialized, 'utf8');
      this.calls.push({ action, ok: true, ms: +ms.toFixed(1), bytes, error: null });
      this.totalBytes += bytes;
      this.totalCallMs += ms;
      return val;
    } catch (err) {
      const ms = performance.now() - t0;
      const msg = String(err?.message || err).slice(0, 260);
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

async function createRunOnServer(runId) {
  const r = await fetch(CFG.mainOrigin + '/api/runs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ runId }),
  });
  return r.json();
}

async function fetchGrade(runId) {
  const r = await fetch(CFG.mainOrigin + '/api/grade?run=' + encodeURIComponent(runId));
  return r.json();
}

function findRef(snap, pattern) {
  for (const line of String(snap || '').split('\\n')) {
    if (pattern.test(line)) {
      const m = /\\[ref=(\\d+)/.exec(line);
      if (m) return '@' + m[1];
    }
  }
  return null;
}

async function runScriptedLevel(levelMeta, runInfo, roundIdx) {
  const levelId = levelMeta.id;
  const exp = runInfo.expected[levelId];
  const url = CFG.mainOrigin + '/level/' + levelId + '?run=' + encodeURIComponent(runInfo.runId);
  const m = new EgoMetrics();
  const notes = [];
  const spaceName = 'chal-ego-sc-' + roundIdx + '-' + levelId + '-' + Date.now();
  const t0 = performance.now();
  let task = null;
  let tmpUploadFile = null;

  try {
    task = await createTaskSpace(spaceName);
    const page = task.page('p1');
    await m.track('goto', () => page.goto(url));

    switch (levelId) {
      case 'L1_long_form': {
        await m.track('snapshot', () => page.snapshot({ scope: 'full_page' }));
        for (const [sel, val] of [
          ['#full_name', exp.full_name],
          ['#email', exp.email],
          ['#phone', exp.phone],
          ['#birth_date', exp.birth_date],
          ['#city', exp.city],
          ['#postal_code', exp.postal_code],
        ]) {
          await m.track('fill', () => page.fill(sel, val));
        }
        for (const [sel, val] of [
          ['#country', exp.country],
          ['#department', exp.department],
          ['#experience', exp.experience],
          ['#account_type', exp.account_type],
        ]) {
          await m.track('selectOption', () => page.selectOption(sel, val));
        }
        await m.track('waitForSelector', () => page.waitForSelector('#company_name', { state: 'visible' }));
        await m.track('fill', () => page.fill('#company_name', exp.company_name));
        await m.track('fill', () => page.fill('#team_size', exp.team_size));
        for (const sel of ['#contact_email', '#tier_pro', '#agree_terms', '#subscribe_updates', '#need_invoice']) {
          await m.track('click', () => page.click(sel));
        }
        await m.track('fill', () => page.fill('#tax_id', exp.tax_id));
        await m.track('fill', () => page.fill('#website', exp.website));
        await m.track('fill', () => page.fill('#github_handle', exp.github_handle));
        await m.track('fill', () => page.fill('#coupon_code', exp.initial_coupon));
        await m.track('fill', () => page.fill('#bio', exp.bio));

        await m.track('click', () => page.click('#l1-submit'));
        await m.track('waitForSelector', () => page.waitForSelector('#form-error:not(:empty)', { timeout: 4000 }));
        const errTxt = await m.track('evaluate', () => page.evaluate(() => document.getElementById('form-error')?.textContent || ''));
        const match = /replace with ([A-Z0-9-]+)/.exec(String(errTxt));
        const fixed = match ? match[1] : exp.coupon_code;
        await m.track('fill', () => page.fill('#coupon_code', fixed));
        await m.track('click', () => page.click('#l1-submit'));
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('form-status')?.textContent || '').includes('PASS:'), undefined, { timeout: 4000 }));
        break;
      }

      case 'L2_controlled_input': {
        await m.track('snapshot', () => page.snapshot());
        await m.track('fill', () => page.fill('#ctrl-title', exp.title));
        await m.track('fill', () => page.fill('#ctrl-code', exp.code));
        await m.track('selectOption', () => page.selectOption('#ctrl-priority', exp.priority));
        await m.track('fill', () => page.fill('#ctrl-notes', exp.notes));
        await m.track('click', () => page.click('#l2-submit'));
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('l2-status')?.textContent || '').includes('PASS:'), undefined, { timeout: 3000 }));
        break;
      }

      case 'L3a_shadow_dom': {
        const snap = await m.track('snapshot', () => page.snapshot());
        const inputRef = findRef(snap, /textbox \\[ref=/);
        const btnRef = findRef(snap, /button \\[ref=.*Submit Shadow/);
        if (inputRef) await m.track('fill', () => page.fill(inputRef, exp.secret));
        else await m.track('fill', () => page.fill('#shadow-secret', exp.secret));
        if (btnRef) await m.track('click', () => page.click(btnRef));
        else await m.track('click', () => page.click('#shadow-submit'));
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('light-status')?.textContent || '').includes('PASS:'), undefined, { timeout: 3000 }));
        break;
      }

      case 'L3b_iframe_same_origin': {
        const snap = await m.track('snapshot', () => page.snapshot());
        const inputRef = findRef(snap, /textbox \\[ref=/);
        const btnRef = findRef(snap, /button \\[ref=.*Submit Frame/);
        if (!inputRef || !btnRef) throw new Error('iframe refs missing in snapshot');
        await m.track('fill', () => page.fill(inputRef, exp.code));
        await m.track('click', () => page.click(btnRef));
        await m.track('waitForFunction', () => page.waitForFunction(() => {
          const ifr = document.getElementById('same-origin-frame');
          return (ifr?.contentDocument?.getElementById('frame-status')?.textContent || '').includes('PASS:');
        }, undefined, { timeout: 3000 }));
        break;
      }

      case 'L3c_iframe_cross_origin': {
        const snap = await m.track('snapshot', () => page.snapshot());
        const inputRef = findRef(snap, /textbox \\[ref=/);
        const btnRef = findRef(snap, /button \\[ref=.*Submit Cross-Origin/);
        if (!inputRef || !btnRef) throw new Error('cross-origin iframe refs missing in snapshot');
        await m.track('fill', () => page.fill(inputRef, exp.code));
        await m.track('click', () => page.click(btnRef));
        // Poll snapshot for PASS in cross-origin frame
        for (let i = 0; i < 10; i++) {
          const s2 = await m.track('snapshot', () => page.snapshot());
          if (String(s2).includes('PASS:')) break;
          await new Promise((r) => setTimeout(r, 150));
        }
        break;
      }

      case 'L4_async_lazy': {
        await m.track('waitForSelector', () => page.waitForSelector('#async-action[data-ready="true"]', { timeout: 5000 }));
        await m.track('click', () => page.click('#async-action'));
        await m.track('waitForSelector', () => page.waitForSelector('#toast:not(.hidden)', { timeout: 5000 }));
        const toastTxt = await m.track('evaluate', () => page.evaluate(() => document.getElementById('toast')?.textContent || ''));
        const claimCode = (/Claimed:\\s*(CLAIM-[A-F0-9]+)/.exec(String(toastTxt)) || [])[1] || '';

        for (let i = 0; i < 8; i++) {
          await m.track('evaluate', () => page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)));
          const found = await page.evaluate(() => Boolean(document.getElementById('lazy-item-42')));
          if (found) break;
          await new Promise((r) => setTimeout(r, 200));
        }
        const item42Txt = await m.track('evaluate', () => page.evaluate(() => document.getElementById('lazy-item-42')?.textContent || ''));
        const item42Key = (/Key:\\s*(LAZY42-[A-F0-9]+)/.exec(String(item42Txt)) || [])[1] || '';
        await m.track('fill', () => page.fill('#claim-input', claimCode));
        await m.track('fill', () => page.fill('#lazy-key-input', item42Key));
        await m.track('click', () => page.click('#l4-submit'));
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('l4-status')?.textContent || '').includes('PASS:'), undefined, { timeout: 4000 }));
        break;
      }

      case 'L5_strict_csp': {
        await m.track('waitForFunction', () => page.waitForFunction(() => document.getElementById('csp-ready')?.textContent === 'READY', undefined, { timeout: 4000 }));
        const token = await m.track('evaluate', () => page.evaluate(() => window.__CSP_RUNTIME__?.token || ''));
        await m.track('fill', () => page.fill('#csp-token', String(token || '')));
        await m.track('click', () => page.click('#csp-submit'));
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('csp-status')?.textContent || '').includes('PASS:'), undefined, { timeout: 4000 }));
        break;
      }

      case 'L6_large_list': {
        const snap = await m.track('snapshot', () => page.snapshot({ scope: 'full_page' }));
        notes.push('full_page_snap_bytes=' + Buffer.byteLength(String(snap), 'utf8'));
        await m.track('click', () => page.click('#select-2417'));
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('l6-result')?.textContent || '').includes('PASS:'), undefined, { timeout: 4000 }));
        break;
      }

      case 'L7_new_tab': {
        const code = String(await m.track('evaluate', () => page.evaluate(() => document.getElementById('l7-code-display')?.textContent || ''))).trim();
        const popupPromise = page.waitForEvent('popup');
        await m.track('click', () => page.click('#open-detail'));
        const popup = await m.track('waitForPopup', () => popupPromise);
        await m.track('waitForLoadState', () => popup.waitForLoadState());
        await m.track('fill', () => popup.fill('#verify-code', code));
        await m.track('click', () => popup.click('#verify-submit'));
        await m.track('waitForFunction', () => popup.waitForFunction(() => (document.getElementById('verify-status')?.textContent || '').includes('PASS:'), undefined, { timeout: 4000 }));
        break;
      }

      case 'L8a_file_upload': {
        tmpUploadFile = path.join(CFG.uploadDir, 'ego-upload-' + runInfo.runId + '.txt');
        fs.writeFileSync(tmpUploadFile, 'ego-browser challenge\\nTOKEN=' + exp.token + '\\n', 'utf8');
        await m.track('setInputFiles', () => page.setInputFiles('#doc-upload', [tmpUploadFile]));
        await m.track('click', () => page.click('#upload-submit'));
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('upload-status')?.textContent || '').includes('PASS:'), undefined, { timeout: 4000 }));
        break;
      }

      case 'L8b_js_dialog': {
        const receipt = await m.track('click', () => page.click('#trigger-confirm'));
        if (receipt?.dialog) {
          await m.track('acceptDialog', () => page.acceptDialog());
        } else {
          notes.push('no receipt.dialog returned');
        }
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('dialog-status')?.textContent || '').includes('PASS:'), undefined, { timeout: 4000 }));
        break;
      }

      case 'L8c_contenteditable': {
        await m.track('fill', () => page.fill('#rich-editor', exp.text));
        await m.track('click', () => page.click('#rich-submit'));
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('rich-status')?.textContent || '').includes('PASS:'), undefined, { timeout: 4000 }));
        break;
      }

      case 'L9_occluded_click': {
        let occludedRejected = false;
        try {
          await m.track('click', () => page.click('#submit-action', { timeout: 1500 }));
        } catch {
          occludedRejected = true;
        }
        if (!occludedRejected) {
          notes.push('FALSE POSITIVE: ego page.click succeeded on occluded button');
          break;
        }
        await m.track('click', () => page.click('#dismiss-overlay'));
        await m.track('click', () => page.click('#submit-action'));
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('occ-status')?.textContent || '').includes('PASS:'), undefined, { timeout: 4000 }));
        break;
      }

      case 'L10_combobox_drag': {
        await m.track('click', () => page.click('#city-combo'));
        await m.track('keyboard.type', () => page.keyboard.type(exp.comboQuery));
        await m.track('waitForSelector', () => page.waitForSelector('.combo-opt', { timeout: 4000 }));
        const snapOpt = await m.track('snapshot', () => page.snapshot());
        const optRef = findRef(snapOpt, /Nanjing \(NJUPT\)/);
        await m.track('click', () => page.click(optRef || 'button[role="option"]:has-text("Nanjing")'));
        const box = await m.track('evaluate', () => page.evaluate(() => {
          const r = document.getElementById('drag-handle').getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }));
        await m.track('mouse.drag', async () => {
          await page.mouse.move(box.x, box.y);
          await page.mouse.down();
          await page.mouse.move(box.x + 265, box.y, { steps: 6 });
          await page.mouse.up();
        });
        await m.track('click', () => page.click('#l10-submit'));
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('l10-status')?.textContent || '').includes('PASS:'), undefined, { timeout: 4000 }));
        break;
      }

      case 'L11_download_flow': {
        const dlPromise = page.waitForEvent('download', { timeout: 8000 });
        await m.track('click', () => page.click('#export-btn'));
        const dl = await m.track('waitForDownload', () => dlPromise);
        const dlOut = path.join(CFG.uploadDir, 'ego-sc-dl-' + runInfo.runId + '.json');
        await m.track('saveAs', () => dl.saveAs(dlOut));
        const parsed = JSON.parse(fs.readFileSync(dlOut, 'utf8'));
        await m.track('fill', () => page.fill('#dl-token', parsed.token || ''));
        await m.track('click', () => page.click('#dl-submit'));
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('dl-status')?.textContent || '').includes('PASS:'), undefined, { timeout: 4000 }));
        break;
      }

      case 'L12_closed_shadow_nested_iframe': {
        await m.track('click', () => page.click('#spa-nav-workspace'));
        await m.track('waitForSelector', () => page.waitForSelector('#outer-frame', { timeout: 4000 }));
        const s1 = await m.track('snapshot', () => page.snapshot());
        const outerRef = findRef(s1, /iframe/i);
        if (!outerRef) { notes.push('missing outer iframe ref'); break; }
        const s2 = await m.track('snapshot', () => page.snapshot({ scope: 'subtree', root: outerRef }));
        const innerRef = findRef(s2, /iframe/i);
        if (!innerRef) { notes.push('missing inner iframe ref'); break; }
        const s3 = await m.track('snapshot', () => page.snapshot({ scope: 'subtree', root: innerRef }));
        const mTok = /CLZ-[A-Za-z0-9]+/.exec(String(s3 || ''));
        const codeRef = findRef(s3, /textbox/i);
        const sealRef = findRef(s3, /button.*Seal/i);
        if (!mTok || !codeRef || !sealRef) {
          notes.push('closed Shadow DOM inside nested cross-origin iframe unreachable in subtree snapshot');
          break;
        }
        await m.track('fill', () => page.fill(codeRef, mTok[0]));
        await m.track('click', () => page.click(sealRef));
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('l12-status')?.textContent || '').includes('PASS:'), undefined, { timeout: 4000 }));
        break;
      }

      case 'L13_frontend_replicate': {
        const box = await m.track('evaluate', () => page.evaluate(() => {
          const r = document.getElementById('replicate-card').getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }));
        await m.track('hover', () => page.mouse.move(box.x, box.y));
        await m.track('click', () => page.click('#l13-expand'));
        const d = await m.track('evaluate', () => page.evaluate(() => {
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
        }));
        const drawerAnim = (d.anims || []).find((a) => String(a.id).includes('l13-drawer')) || (d.anims || [])[0] || {};
        const staggerAnims = (d.anims || []).filter((a) => String(a.id).includes('l13-stagger-item')).map((a) => Number(a.delay || 0)).sort((a, b) => a - b);
        const staggerStep = staggerAnims.length >= 2 ? (staggerAnims[1] - staggerAnims[0]) : 0;
        const hasOvershoot = /cubic-bezier\\(\\s*0\\.34,\\s*1\\.56/i.test(String(drawerAnim.easing || ''));
        await m.track('fill', () => page.fill('#l13-font-family', String(d.fontFamily || '')));
        await m.track('fill', () => page.fill('#l13-font-size', String(d.fontSize || '')));
        await m.track('fill', () => page.fill('#l13-font-weight', String(d.fontWeight || '')));
        await m.track('fill', () => page.fill('#l13-border-radius', String(d.borderRadius || '')));
        await m.track('fill', () => page.fill('#l13-bg-rgb', String(d.bgRgb || '')));
        await m.track('fill', () => page.fill('#l13-padding', String(d.padding || '')));
        await m.track('fill', () => page.fill('#l13-gap', String(d.gap || '')));
        await m.track('fill', () => page.fill('#l13-hover-duration', String(d.hoverDuration || '').split(',')[0].trim()));
        await m.track('fill', () => page.fill('#l13-hover-easing', String(d.hoverEasing || '').split('),')[0].trim() + (String(d.hoverEasing || '').includes('),') ? ')' : '')));
        await m.track('fill', () => page.fill('#l13-expand-duration', String(drawerAnim.duration || '')));
        await m.track('fill', () => page.fill('#l13-expand-easing', String(drawerAnim.easing || '')));
        await m.track('fill', () => page.fill('#l13-stagger-delay', String(staggerStep)));
        await m.track('selectOption', () => page.selectOption('#l13-overshoot', hasOvershoot ? 'true' : 'false'));
        await m.track('click', () => page.click('#l13-submit'));
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('l13-status')?.textContent || '').includes('PASS:'), undefined, { timeout: 4000 }));
        break;
      }
    }
  } catch (err) {
    notes.push(String(err?.message || err).slice(0, 260));
  } finally {
    if (tmpUploadFile) { try { fs.unlinkSync(tmpUploadFile); } catch {} }
    if (task) { await task.finish({ keep: [] }).catch(() => {}); }
  }

  const wallMs = +(performance.now() - t0).toFixed(1);
  const gAll = await fetchGrade(runInfo.runId);
  const grade = gAll.grades?.[levelId];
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

// Scheme B: AI-driven ego-browser
const EGO_AI_TOOLS = [
  { type: 'function', function: { name: 'snapshot', description: 'Snapshot current page (includes open Shadow DOM and iframes with [ref=N]). Use scope="full_page" for long pages, or scope="subtree" + root="@ref" to enter an iframe.', parameters: { type: 'object', properties: { scope: { type: 'string', enum: ['viewport', 'full_page', 'subtree'] }, root: { type: 'string' } } } } },
  { type: 'function', function: { name: 'fill', description: 'Fill input/textarea/contenteditable by CSS selector or @ref (e.g. "@1").', parameters: { type: 'object', properties: { target: { type: 'string' }, value: { type: 'string' } }, required: ['target', 'value'] } } },
  { type: 'function', function: { name: 'hover', description: 'Move mouse onto an element matched by CSS selector to trigger pointerenter/:hover.', parameters: { type: 'object', properties: { selector: { type: 'string' } }, required: ['selector'] } } },
  { type: 'function', function: { name: 'type_text', description: 'Focus target selector/@ref and type real keyboard characters (for comboboxes requiring keydown events).', parameters: { type: 'object', properties: { target: { type: 'string' }, text: { type: 'string' } }, required: ['target', 'text'] } } },
  { type: 'function', function: { name: 'select_option', description: 'Select option value or label on a <select> dropdown.', parameters: { type: 'object', properties: { target: { type: 'string' }, value: { type: 'string' } }, required: ['target', 'value'] } } },
  { type: 'function', function: { name: 'click', description: 'Click an element by CSS selector or @ref. Returns receipt (including any dialog or popups opened).', parameters: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'] } } },
  { type: 'function', function: { name: 'drag_offset', description: 'Mouse drag element matched by CSS selector by (delta_x, delta_y) pixels.', parameters: { type: 'object', properties: { selector: { type: 'string' }, delta_x: { type: 'number' }, delta_y: { type: 'number' } }, required: ['selector', 'delta_x'] } } },
  { type: 'function', function: { name: 'wait_download_after_click', description: 'Click a download trigger selector, wait for the download to finish, and return its file text.', parameters: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'] } } },
  { type: 'function', function: { name: 'accept_dialog', description: 'Accept an open JS alert/confirm/prompt dialog.', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'wait_for', description: 'Wait for a CSS selector or JS condition.', parameters: { type: 'object', properties: { selector: { type: 'string' }, timeout_ms: { type: 'number' } } } } },
  { type: 'function', function: { name: 'scroll_bottom', description: 'Scroll to page bottom and return whether #lazy-item-42 is in DOM.', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'evaluate', description: 'Run JS expression string in the active page.', parameters: { type: 'object', properties: { expression: { type: 'string' } }, required: ['expression'] } } },
  { type: 'function', function: { name: 'set_input_files', description: 'Attach local file path to an <input type="file">.', parameters: { type: 'object', properties: { target: { type: 'string' }, filePath: { type: 'string' } }, required: ['target', 'filePath'] } } },
  { type: 'function', function: { name: 'switch_to_popup', description: 'Switch active page to a newly opened popup tab by its label (from click receipt.popups) or latest tab.', parameters: { type: 'object', properties: { label: { type: 'string' } } } } },
];

async function callDeepSeek(messages) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  const t0 = performance.now();
  try {
    const resp = await fetch(CFG.llmBaseUrl + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + CFG.llmApiKey },
      body: JSON.stringify({ model: CFG.llmModel, messages, tools: EGO_AI_TOOLS, tool_choice: 'auto', temperature: 0 }),
      signal: controller.signal,
    });
    const text = await resp.text();
    const ms = performance.now() - t0;
    if (!resp.ok) throw new Error('HTTP ' + resp.status + ': ' + text.slice(0, 300));
    return { ms, json: JSON.parse(text) };
  } finally {
    clearTimeout(timer);
  }
}

function trimJson(v, maxChars = 7000) {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length <= maxChars ? s : s.slice(0, maxChars) + '... [truncated ' + (s.length - maxChars) + ' chars]';
}

async function runAiLevel(levelMeta, runInfo, roundIdx) {
  const levelId = levelMeta.id;
  const exp = runInfo.expected[levelId];
  const url = CFG.mainOrigin + '/level/' + levelId + '?run=' + encodeURIComponent(runInfo.runId);
  const m = new EgoMetrics();
  const maxTurns = levelId === 'L1_long_form' ? 28 : 16;
  const spaceName = 'chal-ego-ai-' + roundIdx + '-' + levelId + '-' + Date.now();
  const t0 = performance.now();

  let task = null;
  let activePage = null;
  let tmpUploadFile = null;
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
      tmpUploadFile = path.join(CFG.uploadDir, 'ego-ai-upload-' + runInfo.runId + '.txt');
      fs.writeFileSync(tmpUploadFile, 'ego AI challenge\\nTOKEN=' + exp.token + '\\n', 'utf8');
    }
    task = await createTaskSpace(spaceName);
    activePage = task.page('p1');
    await activePage.goto(url);

    const extra = levelId === 'L8a_file_upload'
      ? 'Upload file "' + tmpUploadFile + '" to #doc-upload via set_input_files, then click #upload-submit.'
      : levelId === 'L6_large_list'
        ? 'Click #select-2417 directly (full_page snapshot of 3000 items is huge).'
        : levelId === 'L1_long_form'
          ? 'Use snapshot(scope="full_page") to read all instructions/fields. Use select_option for <select> elements. Submit once with DRAFT-ERR first, read the validation error, update coupon_code, and resubmit.'
          : levelId === 'L10_combobox_drag'
            ? 'Use type_text on #city-combo with the required prefix, click the matching option, drag_offset #drag-handle rightward past target %, and click #l10-submit.'
            : levelId === 'L11_download_flow'
              ? 'Use wait_download_after_click on #export-btn to read the downloaded token, fill #dl-token, and click #dl-submit.'
              : levelId === 'L12_closed_shadow_nested_iframe'
                ? 'Click #spa-nav-workspace, then inspect nested iframes (snapshot scope="subtree" root="@N") and closed Shadow DOM to submit the token until PASS.'
                : levelId === 'L13_frontend_replicate'
                  ? 'Hover #replicate-card, click #l13-expand, evaluate getComputedStyle(document.getElementById("replicate-card")) and document.getAnimations({subtree:true}) to collect all design tokens, hover transition, WAAPI expand duration/easing, child stagger delay, and overshoot, then fill #l13-form and click #l13-submit.'
                  : 'Use snapshot() to inspect the page (Shadow DOM and iframes already appear with [ref=N] which you can pass as "@N") and complete the task until PASS appears.';

    const messages = [
      { role: 'system', content: 'You are operating ego-browser tools. Use @ref (like "@1") for Shadow DOM and iframe elements shown in snapshot(). Do not bypass forms with fetch().' },
      { role: 'user', content: 'Task (' + levelId + '): ' + extra },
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
        let resPayload;
        try {
          if (name === 'snapshot') {
            const snapOpts = args.scope ? { scope: args.scope, ...(args.root ? { root: args.root } : {}) } : undefined;
            const snap = await m.track('snapshot', () => activePage.snapshot(snapOpts));
            resPayload = { ok: true, snapshot: trimJson(snap, 7500) };
          } else if (name === 'fill') {
            await m.track('fill', () => activePage.fill(args.target, String(args.value)));
            resPayload = { ok: true };
          } else if (name === 'hover') {
            await m.track('hover', async () => {
              const box = await activePage.evaluate((sel) => {
                const el = document.querySelector(sel);
                if (!el) throw new Error('Selector not found: ' + sel);
                const r = el.getBoundingClientRect();
                return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
              }, String(args.selector));
              await activePage.mouse.move(box.x, box.y);
            });
            resPayload = { ok: true };
          } else if (name === 'type_text') {
            await m.track('type_text', async () => {
              await activePage.click(args.target);
              await activePage.keyboard.type(String(args.text));
            });
            resPayload = { ok: true };
          } else if (name === 'drag_offset') {
            await m.track('drag_offset', async () => {
              const box = await activePage.evaluate((sel) => {
                const el = document.querySelector(sel);
                if (!el) throw new Error('Selector not found: ' + sel);
                const r = el.getBoundingClientRect();
                return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
              }, String(args.selector));
              await activePage.mouse.move(box.x, box.y);
              await activePage.mouse.down();
              await activePage.mouse.move(box.x + Number(args.delta_x || 0), box.y + Number(args.delta_y || 0), { steps: 6 });
              await activePage.mouse.up();
            });
            resPayload = { ok: true };
          } else if (name === 'wait_download_after_click') {
            const dlData = await m.track('wait_download_after_click', async () => {
              const p = activePage.waitForEvent('download', { timeout: 8000 });
              await activePage.click(args.target);
              const dl = await p;
              const out = path.join(CFG.uploadDir, 'ego-ai-dl-' + Date.now() + '.json');
              await dl.saveAs(out);
              const text = fs.readFileSync(out, 'utf8');
              return { filename: dl.suggestedFilename(), text };
            });
            resPayload = { ok: true, ...dlData };
          } else if (name === 'select_option') {
            await m.track('select_option', () => activePage.selectOption(args.target, String(args.value)));
            resPayload = { ok: true };
          } else if (name === 'click') {
            const receipt = await m.track('click', () => activePage.click(args.target));
            resPayload = { ok: true, receipt };
          } else if (name === 'accept_dialog') {
            await m.track('accept_dialog', () => activePage.acceptDialog());
            resPayload = { ok: true };
          } else if (name === 'wait_for') {
            await m.track('wait_for', () => activePage.waitForSelector(args.selector, { timeout: Math.min(8000, Number(args.timeout_ms) || 5000) }));
            resPayload = { ok: true };
          } else if (name === 'scroll_bottom') {
            const info = await m.track('scroll_bottom', async () => {
              await activePage.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
              await new Promise((r) => setTimeout(r, 250));
              const key = await activePage.evaluate(() => document.getElementById('lazy-item-42')?.textContent || null);
              return { item42: key };
            });
            resPayload = { ok: true, ...info };
          } else if (name === 'evaluate') {
            if ((levelId.startsWith('L3') || levelId === 'L8b_js_dialog' || /^L(9|10|11|12|13)_/.test(levelId)) && /\\/api\\/submit\\/|\\/api\\/l11\\/download|attachShadow/.test(String(args.expression || ''))) {
              resPayload = { ok: false, error: 'Policy block: direct fetch()/shadow bypass forbidden.' };
            } else {
              const val = await m.track('evaluate', () => activePage.evaluate((expr) => (0, eval)(expr), String(args.expression || '')));
              resPayload = { ok: true, value: val };
            }
          } else if (name === 'set_input_files') {
            await m.track('set_input_files', () => activePage.setInputFiles(args.target, [args.filePath]));
            resPayload = { ok: true };
          } else if (name === 'switch_to_popup') {
            const info = await m.track('switch_to_popup', async () => {
              if (args.label) {
                activePage = task.page(args.label);
              } else {
                const tabs = await task.tabs();
                const last = tabs[tabs.length - 1];
                activePage = last.page || task.page(last.label);
              }
              await activePage.waitForLoadState();
              return { url: await activePage.url() };
            });
            resPayload = { ok: true, ...info };
          } else {
            resPayload = { ok: false, error: 'Unknown tool ' + name };
          }
        } catch (err) {
          resPayload = { ok: false, error: String(err?.message || err).slice(0, 260) };
        }
        messages.push({ role: 'tool', tool_call_id: tc.id, content: trimJson(resPayload, 7500) });
      }

      const gAll = await fetchGrade(runInfo.runId);
      if (gAll.grades?.[levelId]?.passed) { stopReason = 'server_passed'; break; }
      if (turn === maxTurns) stopReason = 'max_turns';
    }
  } catch (err) {
    llmError = String(err?.message || err);
    stopReason = 'runner_error';
  } finally {
    if (tmpUploadFile) { try { fs.unlinkSync(tmpUploadFile); } catch {} }
    if (task) { await task.finish({ keep: [] }).catch(() => {}); }
  }

  const wallMs = +(performance.now() - t0).toFixed(1);
  const gAll = await fetchGrade(runInfo.runId);
  const grade = gAll.grades?.[levelId];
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

function summarizeLevels(targetLevels, perLevelRuns, isAi) {
  return targetLevels.map((lvl) => {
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

if (CFG.mode === 'scripted' || CFG.mode === 'both') {
  const perLevel = Object.fromEntries(CFG.levels.map((l) => [l.id, []]));
  console.log('Running ego-browser scripted (' + CFG.levels.length + ' levels x ' + CFG.rounds + ' rounds)');
  for (let r = 1; r <= CFG.rounds; r++) {
    const runInfo = await createRunOnServer('ego_sc_r' + r);
    console.log('\\n--- ego-browser Scripted Round ' + r + '/' + CFG.rounds + ' ---');
    for (const lvl of CFG.levels) {
      const res = await runScriptedLevel(lvl, runInfo, r);
      perLevel[lvl.id].push(res);
      console.log('  [' + (res.passed ? 'PASS' : 'FAIL') + '] ' + lvl.id.padEnd(24) + String(res.wall_ms).padStart(7) + ' ms | calls=' + String(res.call_count).padStart(2) + ' | ' + String(res.response_bytes).padStart(6) + ' B' + (res.passed ? '' : ' | ' + (res.server_error || res.notes[0] || '')));
    }
  }
  const remainingSpaces = (await listTaskSpaces()).filter((s) => s.name?.startsWith('chal-ego-'));
  const levels = summarizeLevels(CFG.levels, perLevel, false);
  const payload = {
    env: { ...CFG.envBase, mode: 'scripted', rounds: CFG.rounds },
    totals: {
      levels_tested: levels.length,
      levels_passed_all_rounds: levels.filter((s) => s.pass_count === s.rounds).length,
      levels_any_pass: levels.filter((s) => s.pass_count > 0).length,
    },
    cleanup_check: { remaining_challenge_spaces: remainingSpaces.length },
    levels,
    raw_runs: perLevel,
  };
  fs.writeFileSync(CFG.scriptedOut, JSON.stringify(payload, null, 2) + '\\n');
  console.log('Saved: ' + CFG.scriptedOut + ' (' + payload.totals.levels_passed_all_rounds + '/' + levels.length + ' passed)');
}

if (CFG.mode === 'ai' || CFG.mode === 'both') {
  const perLevel = Object.fromEntries(CFG.levels.map((l) => [l.id, []]));
  console.log('\\nRunning ego-browser AI-driven (' + CFG.llmModel + ', ' + CFG.levels.length + ' levels x ' + CFG.aiRounds + ' rounds)');
  for (let r = 1; r <= CFG.aiRounds; r++) {
    const runInfo = await createRunOnServer('ego_ai_r' + r);
    for (const lvl of CFG.levels) {
      const res = await runAiLevel(lvl, runInfo, r);
      perLevel[lvl.id].push(res);
      console.log('  [' + (res.passed ? 'PASS' : 'FAIL') + '] ' + lvl.id.padEnd(24) + String(res.wall_ms).padStart(7) + ' ms | turns=' + String(res.llm_turns).padStart(2) + ' | calls=' + String(res.call_count).padStart(2) + ' | tok=' + String(res.total_tokens).padStart(6) + (res.passed ? '' : ' | ' + (res.server_error || res.llm_error || res.stop_reason)));
    }
  }
  const remainingSpaces = (await listTaskSpaces()).filter((s) => s.name?.startsWith('chal-ego-'));
  const levels = summarizeLevels(CFG.levels, perLevel, true);
  const payload = {
    env: { ...CFG.envBase, mode: 'ai_driven', llm_model: CFG.llmModel, llm_base_url: CFG.llmBaseUrl, rounds: CFG.aiRounds },
    totals: {
      levels_tested: levels.length,
      levels_passed_all_rounds: levels.filter((s) => s.pass_count === s.rounds).length,
      levels_any_pass: levels.filter((s) => s.pass_count > 0).length,
      sum_total_tokens_r1: CFG.levels.reduce((a, l) => a + (perLevel[l.id][0]?.total_tokens || 0), 0),
    },
    cleanup_check: { remaining_challenge_spaces: remainingSpaces.length },
    levels,
    raw_runs: perLevel,
  };
  fs.writeFileSync(CFG.aiOut, JSON.stringify(payload, null, 2) + '\\n');
  console.log('Saved: ' + CFG.aiOut + ' (' + payload.totals.levels_passed_all_rounds + '/' + levels.length + ' passed, tok=' + payload.totals.sum_total_tokens_r1 + ')');
}
`;
}

async function main() {
  const srv = await startChallengeServer();
  const uploadDir = path.resolve('.tmp-ego-uploads');
  fs.mkdirSync(uploadDir, { recursive: true });
  const targetLevels = LEVELS.filter((l) => FILTER.includes(l.id));
  const cfg = {
    mainOrigin: srv.mainOrigin,
    crossOrigin: srv.crossOrigin,
    uploadDir,
    mode: MODE,
    rounds: ROUNDS,
    aiRounds: AI_ROUNDS,
    levels: targetLevels,
    llmBaseUrl: LLM_BASE_URL,
    llmApiKey: LLM_API_KEY,
    llmModel: LLM_MODEL,
    scriptedOut: opt('--scripted-out', path.resolve('docs/assets/challenge-scripted-ego-v1.4.4.json')),
    aiOut: opt('--ai-out', path.resolve('docs/assets/challenge-ai-ego-deepseek-v1.4.4.json')),
    envBase: {
      date: new Date().toISOString(),
      tool: 'ego-browser',
      ego_version: egoVersion(),
      os: `${os.type()} ${os.release()} ${os.arch()}`,
    },
  };

  try {
    const worker = buildWorkerScript(cfg);
    await new Promise((resolve, reject) => {
      const child = spawn('ego-browser', ['nodejs'], {
        stdio: ['pipe', 'inherit', 'inherit'],
      });
      child.stdin.end(worker);
      child.on('error', reject);
      child.on('exit', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ego-browser exited with code ${code}`));
      });
    });
  } finally {
    await srv.close();
    fs.rmSync(uploadDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
