#!/usr/bin/env node
// Playwright challenge runner: Scheme A (scripted, --mode scripted) and Scheme B (AI-driven via DeepSeek, --mode ai).
// Usage: node scripts/challenge/run_playwright.mjs [--mode scripted|ai|both] [--rounds 3] [--ai-rounds 1]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { startChallengeServer, LEVELS } from './server.mjs';

const PLAYWRIGHT_PATH = '/Users/a1/.npm/_npx/519d1f2b0323372e/node_modules/playwright/index.mjs';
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
const SCRIPTED_OUT = opt('--scripted-out', path.resolve('docs/assets/challenge-scripted-playwright-v1.4.4.json'));
const AI_OUT = opt('--ai-out', path.resolve('docs/assets/challenge-ai-playwright-deepseek-v1.4.4.json'));
const FILTER = opt('--levels', '')
  ? new Set(opt('--levels', '').split(',').map((s) => s.trim()).filter(Boolean))
  : null;

function median(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? +s[mid].toFixed(1) : +((s[mid - 1] + s[mid]) / 2).toFixed(1);
}

class PwMetrics {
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
      const serialized = val === undefined ? '{}' : JSON.stringify(val);
      const bytes = Buffer.byteLength(serialized, 'utf8');
      this.calls.push({ action, ok: true, ms: +ms.toFixed(1), bytes, error: null });
      this.totalBytes += bytes;
      this.totalCallMs += ms;
      return val;
    } catch (err) {
      const ms = performance.now() - t0;
      const msg = String(err?.message || err).slice(0, 250);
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

async function runScriptedLevel(browser, levelId, srv, run) {
  const m = new PwMetrics();
  const context = await browser.newContext();
  const page = await context.newPage();
  const url = srv.levelUrl(levelId, run.runId);
  const exp = run.expected[levelId];
  const notes = [];
  let tmpUploadFile = null;
  const t0 = performance.now();

  try {
    await m.track('goto', async () => {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      return { url: page.url() };
    });

    switch (levelId) {
      case 'L1_long_form': {
        await m.track('snapshot', async () => page.locator('body').ariaSnapshot());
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
        await m.track('waitForSelector', () => page.locator('#form-error').waitFor({ state: 'visible' }));
        const errTxt = await m.track('textContent', () => page.locator('#form-error').textContent());
        const match = /replace with ([A-Z0-9-]+)/.exec(errTxt || '');
        const fixed = match ? match[1] : exp.coupon_code;
        await m.track('fill', () => page.fill('#coupon_code', fixed));
        await m.track('click', () => page.click('#l1-submit'));
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('form-status')?.textContent || '').includes('PASS:')));
        break;
      }

      case 'L2_controlled_input': {
        await m.track('snapshot', () => page.locator('body').ariaSnapshot());
        await m.track('fill', () => page.fill('#ctrl-title', exp.title));
        await m.track('fill', () => page.fill('#ctrl-code', exp.code));
        await m.track('selectOption', () => page.selectOption('#ctrl-priority', exp.priority));
        await m.track('fill', () => page.fill('#ctrl-notes', exp.notes));
        await m.track('click', () => page.click('#l2-submit'));
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('l2-status')?.textContent || '').includes('PASS:')));
        break;
      }

      case 'L3a_shadow_dom': {
        await m.track('snapshot', () => page.locator('body').ariaSnapshot());
        await m.track('fill', () => page.locator('#shadow-secret').fill(exp.secret));
        await m.track('click', () => page.locator('#shadow-submit').click());
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('light-status')?.textContent || '').includes('PASS:')));
        break;
      }

      case 'L3b_iframe_same_origin': {
        await m.track('snapshot', () => page.locator('body').ariaSnapshot());
        const fl = page.frameLocator('#same-origin-frame');
        await m.track('fill', () => fl.locator('#frame-code').fill(exp.code));
        await m.track('click', () => fl.locator('#frame-submit').click());
        await m.track('waitForFunction', () => fl.locator('#frame-status').waitFor({ state: 'visible' }).then(() =>
          fl.locator('#frame-status').textContent().then((t) => t?.includes('PASS:'))
        ));
        break;
      }

      case 'L3c_iframe_cross_origin': {
        await m.track('snapshot', () => page.locator('body').ariaSnapshot());
        const fl = page.frameLocator('#cross-origin-frame');
        await m.track('fill', () => fl.locator('#cross-code').fill(exp.code));
        await m.track('click', () => fl.locator('#cross-submit').click());
        await m.track('waitForSelector', async () => {
          await fl.locator('#cross-status:has-text("PASS:")').waitFor({ timeout: 5000 });
          return true;
        });
        break;
      }

      case 'L4_async_lazy': {
        await m.track('waitForSelector', () => page.waitForSelector('#async-action:not([disabled])', { timeout: 5000 }));
        await m.track('click', () => page.click('#async-action'));
        await m.track('waitForSelector', () => page.waitForSelector('#toast:not(.hidden)', { timeout: 5000 }));
        const toastTxt = await m.track('textContent', () => page.locator('#toast').textContent());
        const claimCode = (/Claimed:\s*(CLAIM-[A-F0-9]+)/.exec(toastTxt || '') || [])[1] || '';

        for (let i = 0; i < 8; i++) {
          await m.track('scroll', () => page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)));
          const visible = await page.locator('#lazy-item-42').isVisible().catch(() => false);
          if (visible) break;
          await page.waitForTimeout(200);
        }
        const item42Txt = await m.track('textContent', () => page.locator('#lazy-item-42').textContent());
        const item42Key = (/Key:\s*(LAZY42-[A-F0-9]+)/.exec(item42Txt || '') || [])[1] || '';
        await m.track('fill', () => page.fill('#claim-input', claimCode));
        await m.track('fill', () => page.fill('#lazy-key-input', item42Key));
        await m.track('click', () => page.click('#l4-submit'));
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('l4-status')?.textContent || '').includes('PASS:')));
        break;
      }

      case 'L5_strict_csp': {
        await m.track('waitForFunction', () => page.waitForFunction(() => document.getElementById('csp-ready')?.textContent === 'READY'));
        const token = await m.track('evaluate', () => page.evaluate(() => window.__CSP_RUNTIME__?.token));
        await m.track('fill', () => page.fill('#csp-token', String(token || '')));
        await m.track('click', () => page.click('#csp-submit'));
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('csp-status')?.textContent || '').includes('PASS:')));
        break;
      }

      case 'L6_large_list': {
        await m.track('snapshot', () => page.locator('body').ariaSnapshot());
        await m.track('click', () => page.locator('#select-2417').click());
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('l6-result')?.textContent || '').includes('PASS:')));
        break;
      }

      case 'L7_new_tab': {
        const bodyTxt = await m.track('textContent', () => page.locator('#l7-code-display').textContent());
        const code = (bodyTxt || '').trim();
        const [popup] = await Promise.all([
          context.waitForEvent('page'),
          m.track('click', () => page.click('#open-detail')),
        ]);
        await m.track('waitForLoadState', () => popup.waitForLoadState('domcontentloaded'));
        await m.track('fill', () => popup.fill('#verify-code', code));
        await m.track('click', () => popup.click('#verify-submit'));
        await m.track('waitForFunction', () => popup.waitForFunction(() => (document.getElementById('verify-status')?.textContent || '').includes('PASS:')));
        await popup.close();
        break;
      }

      case 'L8a_file_upload': {
        tmpUploadFile = path.join(os.tmpdir(), `pw-upload-${run.runId}.txt`);
        fs.writeFileSync(tmpUploadFile, `Playwright challenge\nTOKEN=${exp.token}\n`, 'utf8');
        await m.track('setInputFiles', () => page.setInputFiles('#doc-upload', tmpUploadFile));
        await m.track('click', () => page.click('#upload-submit'));
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('upload-status')?.textContent || '').includes('PASS:')));
        break;
      }

      case 'L8b_js_dialog': {
        page.once('dialog', (d) => d.accept());
        await m.track('click', () => page.click('#trigger-confirm'));
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('dialog-status')?.textContent || '').includes('PASS:')));
        break;
      }

      case 'L8c_contenteditable': {
        await m.track('fill', () => page.locator('#rich-editor').fill(exp.text));
        await m.track('click', () => page.click('#rich-submit'));
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('rich-status')?.textContent || '').includes('PASS:')));
        break;
      }

      case 'L9_occluded_click': {
        let occludedRejected = false;
        try {
          await m.track('click', () => page.locator('#submit-action').click({ timeout: 1500 }));
        } catch {
          occludedRejected = true;
        }
        if (!occludedRejected) {
          notes.push('FALSE POSITIVE: Playwright click succeeded while covered by overlay');
          break;
        }
        await m.track('click', () => page.click('#dismiss-overlay'));
        await m.track('click', () => page.click('#submit-action'));
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('occ-status')?.textContent || '').includes('PASS:')));
        break;
      }

      case 'L10_combobox_drag': {
        await m.track('pressSequentially', () => page.locator('#city-combo').pressSequentially(exp.comboQuery));
        await m.track('click', () => page.locator('.combo-opt').first().click({ timeout: 4000 }));
        const box = await m.track('boundingBox', () => page.locator('#drag-handle').boundingBox());
        await m.track('mouse.drag', async () => {
          const sx = box.x + box.width / 2;
          const sy = box.y + box.height / 2;
          await page.mouse.move(sx, sy);
          await page.mouse.down();
          await page.mouse.move(sx + 265, sy, { steps: 8 });
          await page.mouse.up();
        });
        await m.track('click', () => page.click('#l10-submit'));
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('l10-status')?.textContent || '').includes('PASS:')));
        break;
      }

      case 'L11_download_flow': {
        const [dl] = await m.track('download', () => Promise.all([
          page.waitForEvent('download', { timeout: 8000 }),
          page.click('#export-btn'),
        ]));
        const dlPath = await dl.path();
        const parsed = JSON.parse(fs.readFileSync(dlPath, 'utf8'));
        await m.track('fill', () => page.fill('#dl-token', parsed.token || ''));
        await m.track('click', () => page.click('#dl-submit'));
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('dl-status')?.textContent || '').includes('PASS:')));
        break;
      }

      case 'L12_closed_shadow_nested_iframe': {
        await m.track('click', () => page.click('#spa-nav-workspace'));
        const inner = page.frameLocator('#outer-frame').frameLocator('#inner-frame');
        const secretTxt = await m.track('textContent', () => inner.locator('#l12-secret').textContent({ timeout: 2500 }));
        await m.track('fill', () => inner.locator('#l12-code').fill(String(secretTxt || '').trim(), { timeout: 2500 }));
        await m.track('click', () => inner.locator('#l12-seal').click({ timeout: 2500 }));
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('l12-status')?.textContent || '').includes('PASS:')));
        break;
      }

      case 'L13_frontend_replicate': {
        await m.track('hover', () => page.hover('#replicate-card'));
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
        const hasOvershoot = /cubic-bezier\(\s*0\.34,\s*1\.56/i.test(String(drawerAnim.easing || ''));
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
        await m.track('waitForFunction', () => page.waitForFunction(() => (document.getElementById('l13-status')?.textContent || '').includes('PASS:')));
        break;
      }
    }
  } catch (err) {
    notes.push(String(err?.message || err).slice(0, 240));
  } finally {
    if (tmpUploadFile) {
      try { fs.unlinkSync(tmpUploadFile); } catch {}
    }
    await context.close();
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

// Scheme B: AI-driven Playwright MCP-style tool loop
const PW_AI_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'snapshot',
      description: 'Get ARIA/text snapshot of the active page (or a specific iframe selector if frameSelector is provided).',
      parameters: {
        type: 'object',
        properties: {
          frameSelector: { type: 'string', description: 'Optional iframe CSS selector to snapshot inside' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_text',
      description: 'Read visible body text of the active page.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fill',
      description: 'Fill an input, textarea, or contenteditable element by CSS selector (automatically pierces open Shadow DOM; pass frameSelector for iframes).',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string' },
          value: { type: 'string' },
          frameSelector: { type: 'string' },
        },
        required: ['selector', 'value'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'select_option',
      description: 'Select an option in a <select> dropdown by value.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string' },
          value: { type: 'string' },
          frameSelector: { type: 'string' },
        },
        required: ['selector', 'value'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'click',
      description: 'Click an element by CSS selector (pierces open Shadow DOM; pass frameSelector for iframes). Also arms native dialog auto-handler if acceptDialog is set.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string' },
          frameSelector: { type: 'string' },
          acceptDialog: { type: 'boolean' },
        },
        required: ['selector'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'hover',
      description: 'Hover over an element matching selector to trigger pointerenter/:hover states.',
      parameters: {
        type: 'object',
        properties: { selector: { type: 'string' }, frameSelector: { type: 'string' } },
        required: ['selector'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'type_text',
      description: 'Type real keyboard keystrokes into an input (dispatches keydown/keyup events).',
      parameters: {
        type: 'object',
        properties: { selector: { type: 'string' }, text: { type: 'string' } },
        required: ['selector', 'text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'drag_offset',
      description: 'Drag element matching selector by (delta_x, delta_y) pixels using mouse events.',
      parameters: {
        type: 'object',
        properties: { selector: { type: 'string' }, delta_x: { type: 'number' }, delta_y: { type: 'number' } },
        required: ['selector', 'delta_x'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'wait_download_after_click',
      description: 'Click download selector, wait for download completion, and return downloaded text.',
      parameters: {
        type: 'object',
        properties: { selector: { type: 'string' } },
        required: ['selector'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'wait_for',
      description: 'Wait for a CSS selector or text to become visible/present.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string' },
          text: { type: 'string' },
          timeout_ms: { type: 'number' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'scroll_bottom',
      description: 'Scroll to the bottom of the active page to trigger lazy loading.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'evaluate',
      description: 'Evaluate a JavaScript expression in the page.',
      parameters: {
        type: 'object',
        properties: { expression: { type: 'string' } },
        required: ['expression'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'upload_file',
      description: 'Set local file path on an <input type="file">.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string' },
          filePath: { type: 'string' },
        },
        required: ['selector', 'filePath'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'switch_to_latest_tab',
      description: 'Switch active page to the most recently opened tab (after target=_blank).',
      parameters: { type: 'object', properties: {} },
    },
  },
];

async function callDeepSeek(messages) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  const t0 = performance.now();
  try {
    const resp = await fetch(`${LLM_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${LLM_API_KEY}` },
      body: JSON.stringify({ model: LLM_MODEL, messages, tools: PW_AI_TOOLS, tool_choice: 'auto', temperature: 0 }),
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

function trimJson(v, maxChars = 6000) {
  const s = JSON.stringify(v);
  return s.length <= maxChars ? s : s.slice(0, maxChars) + `... [truncated ${s.length - maxChars} chars]`;
}

async function runAiLevel(browser, levelId, srv, run) {
  const m = new PwMetrics();
  const context = await browser.newContext();
  let activePage = await context.newPage();
  const url = srv.levelUrl(levelId, run.runId);
  const exp = run.expected[levelId];
  const maxTurns = levelId === 'L1_long_form' ? 28 : 16;
  const t0 = performance.now();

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
      tmpUploadFile = path.join(os.tmpdir(), `pw-ai-upload-${run.runId}.txt`);
      fs.writeFileSync(tmpUploadFile, `Playwright AI challenge\nTOKEN=${exp.token}\n`, 'utf8');
    }
    await activePage.goto(url, { waitUntil: 'domcontentloaded' });

    const hints = {
      L1_long_form: 'Read the page brief, fill all fields (use select_option for <select> elements), submit once with coupon DRAFT-ERR first to trigger the validation error, read the error, fix coupon_code, and resubmit.',
      L2_controlled_input: 'Fill #ctrl-title, #ctrl-code, #ctrl-notes and select #ctrl-priority, then click #l2-submit.',
      L3a_shadow_dom: 'Read the secret, fill #shadow-secret inside the Shadow DOM, and click #shadow-submit.',
      L3b_iframe_same_origin: 'Read the code, fill #frame-code and click #frame-submit using frameSelector="#same-origin-frame".',
      L3c_iframe_cross_origin: 'Read the code, fill #cross-code and click #cross-submit using frameSelector="#cross-origin-frame".',
      L4_async_lazy: 'Wait for #async-action:not([disabled]), click it, read the CLAIM code, scroll_bottom until #lazy-item-42 appears, read its LAZY42 key, fill #claim-input and #lazy-key-input, and click #l4-submit.',
      L5_strict_csp: 'Wait for text READY, evaluate "window.__CSP_RUNTIME__.token", fill #csp-token, and click #csp-submit.',
      L6_large_list: 'Click #select-2417 (do not rely on truncated snapshots).',
      L7_new_tab: 'Read the verification code, click #open-detail, call switch_to_latest_tab, fill #verify-code, and click #verify-submit.',
      L8a_file_upload: `Call upload_file on #doc-upload with filePath="${tmpUploadFile}", then click #upload-submit.`,
      L8b_js_dialog: 'Click #trigger-confirm with acceptDialog=true.',
      L8c_contenteditable: 'Read the exact target text, fill #rich-editor, and click #rich-submit.',
      L9_occluded_click: 'Try clicking #submit-action: if blocked by #overlay-mask, dismiss #dismiss-overlay first and then click #submit-action until PASS.',
      L10_combobox_drag: 'Read the target city and min slider % on page. Type city prefix into #city-combo via type_text, click the option, drag_offset #drag-handle rightward past target %, and click #l10-submit.',
      L11_download_flow: 'Use wait_download_after_click on #export-btn to read downloaded token, fill #dl-token, and click #dl-submit.',
      L12_closed_shadow_nested_iframe: 'Click #spa-nav-workspace, then try interacting inside #outer-frame >> #inner-frame closed Shadow DOM until PASS (or report if closed Shadow DOM blocks access).',
      L13_frontend_replicate: 'Hover #replicate-card, click #l13-expand, evaluate getComputedStyle(#replicate-card) and document.getAnimations({subtree:true}) to collect all design tokens, hover transition, WAAPI expand duration/easing, child stagger delay, and overshoot, then fill #l13-form and click #l13-submit.',
    };

    const messages = [
      { role: 'system', content: 'You are a precise browser automation agent using Playwright tools. Interact with the page UI until PASS appears.' },
      { role: 'user', content: `Task (${levelId}): ${hints[levelId]}` },
    ];

    for (let turn = 1; turn <= maxTurns; turn++) {
      llmTurns = turn;
      let resp;
      try {
        resp = await callDeepSeek(messages);
      } catch (err) {
        llmError = String(err?.message || err);
        stopReason = 'llm_error';
        break;
      }
      llmMs += resp.ms;
      const usage = resp.json?.usage || {};
      promptTokens += Number(usage.prompt_tokens || 0);
      completionTokens += Number(usage.completion_tokens || 0);
      totalTokens += Number(usage.total_tokens || 0);

      const msg = resp.json?.choices?.[0]?.message;
      if (!msg) { stopReason = 'empty_choice'; break; }
      messages.push(msg);

      const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
      if (!toolCalls.length) {
        finalText = String(msg.content || '').trim().slice(0, 350);
        stopReason = 'completed';
        break;
      }

      for (const tc of toolCalls) {
        const name = tc.function?.name;
        let args = {};
        try { args = JSON.parse(tc.function?.arguments || '{}'); } catch {}
        let resPayload;
        try {
          if (name === 'snapshot') {
            const snap = await m.track('snapshot', async () => {
              const target = args.frameSelector
                ? activePage.frameLocator(args.frameSelector).locator('body')
                : activePage.locator('body');
              const txt = await target.ariaSnapshot();
              return txt.length > 5000 ? txt.slice(0, 5000) + '\n[truncated]' : txt;
            });
            resPayload = { ok: true, snapshot: snap };
          } else if (name === 'read_text') {
            const txt = await m.track('read_text', () => activePage.locator('body').innerText());
            resPayload = { ok: true, text: txt.slice(0, 5000) };
          } else if (name === 'fill') {
            await m.track('fill', async () => {
              const loc = args.frameSelector
                ? activePage.frameLocator(args.frameSelector).locator(args.selector)
                : activePage.locator(args.selector);
              await loc.fill(String(args.value), { timeout: 5000 });
              return { filled: args.selector };
            });
            resPayload = { ok: true };
          } else if (name === 'select_option') {
            await m.track('select_option', async () => {
              const loc = args.frameSelector
                ? activePage.frameLocator(args.frameSelector).locator(args.selector)
                : activePage.locator(args.selector);
              await loc.selectOption(String(args.value), { timeout: 5000 });
              return { selected: args.value };
            });
            resPayload = { ok: true };
          } else if (name === 'click') {
            await m.track('click', async () => {
              if (args.acceptDialog) {
                activePage.once('dialog', (d) => d.accept());
              }
              const loc = args.frameSelector
                ? activePage.frameLocator(args.frameSelector).locator(args.selector)
                : activePage.locator(args.selector);
              await loc.click({ timeout: 3000 });
              return { clicked: args.selector };
            });
            resPayload = { ok: true };
          } else if (name === 'hover') {
            await m.track('hover', async () => {
              const loc = args.frameSelector
                ? activePage.frameLocator(args.frameSelector).locator(args.selector)
                : activePage.locator(args.selector);
              await loc.hover({ timeout: 3000 });
              return { hovered: args.selector };
            });
            resPayload = { ok: true };
          } else if (name === 'type_text') {
            await m.track('type_text', async () => {
              await activePage.locator(args.selector).pressSequentially(String(args.text));
            });
            resPayload = { ok: true };
          } else if (name === 'drag_offset') {
            await m.track('drag_offset', async () => {
              const box = await activePage.locator(args.selector).boundingBox({ timeout: 4000 });
              if (!box) throw new Error('Element not visible');
              const sx = box.x + box.width / 2;
              const sy = box.y + box.height / 2;
              await activePage.mouse.move(sx, sy);
              await activePage.mouse.down();
              await activePage.mouse.move(sx + Number(args.delta_x || 0), sy + Number(args.delta_y || 0), { steps: 8 });
              await activePage.mouse.up();
            });
            resPayload = { ok: true };
          } else if (name === 'wait_download_after_click') {
            const dlData = await m.track('wait_download_after_click', async () => {
              const [dl] = await Promise.all([
                activePage.waitForEvent('download', { timeout: 8000 }),
                activePage.click(args.selector),
              ]);
              const p = await dl.path();
              return { filename: dl.suggestedFilename(), text: fs.readFileSync(p, 'utf8') };
            });
            resPayload = { ok: true, ...dlData };
          } else if (name === 'wait_for') {
            await m.track('wait_for', async () => {
              const to = Math.min(8000, Number(args.timeout_ms) || 5000);
              if (args.selector) await activePage.waitForSelector(args.selector, { timeout: to });
              else if (args.text) await activePage.getByText(args.text).first().waitFor({ timeout: to });
              return { matched: true };
            });
            resPayload = { ok: true };
          } else if (name === 'scroll_bottom') {
            const info = await m.track('scroll_bottom', async () => {
              await activePage.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
              await activePage.waitForTimeout(250);
              return { hasLazy42: await activePage.locator('#lazy-item-42').isVisible().catch(() => false) };
            });
            resPayload = { ok: true, ...info };
          } else if (name === 'evaluate') {
            if ((levelId.startsWith('L3') || levelId === 'L8b_js_dialog' || /^L(9|10|11|12)_/.test(levelId)) && /\/api\/submit\/|\/api\/l11\/download|attachShadow/.test(String(args.expression || ''))) {
              resPayload = { ok: false, error: 'Policy block: direct fetch()/shadow bypass forbidden.' };
            } else {
              const val = await m.track('evaluate', () => activePage.evaluate((expr) => (0, eval)(expr), String(args.expression || '')));
              resPayload = { ok: true, value: val };
            }
          } else if (name === 'upload_file') {
            await m.track('upload_file', () => activePage.setInputFiles(args.selector, args.filePath));
            resPayload = { ok: true };
          } else if (name === 'switch_to_latest_tab') {
            const info = await m.track('switch_to_latest_tab', async () => {
              const pages = context.pages();
              activePage = pages[pages.length - 1];
              await activePage.waitForLoadState('domcontentloaded');
              return { url: activePage.url(), totalTabs: pages.length };
            });
            resPayload = { ok: true, ...info };
          } else {
            resPayload = { ok: false, error: `Unknown tool ${name}` };
          }
        } catch (err) {
          resPayload = { ok: false, error: String(err?.message || err).slice(0, 260) };
        }
        messages.push({ role: 'tool', tool_call_id: tc.id, content: trimJson(resPayload) });
      }

      if (run.grades[levelId]?.passed) {
        stopReason = 'server_passed';
        break;
      }
      if (turn === maxTurns) stopReason = 'max_turns';
    }
  } finally {
    if (tmpUploadFile) { try { fs.unlinkSync(tmpUploadFile); } catch {} }
    await context.close();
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
      sample_server_error: arr.find((x) => !x.passed)?.server_error || null,
      sample_failed_calls: arr.find((x) => x.failed_calls?.length)?.failed_calls?.slice(0, 5) || [],
    };
  });
}

const PLAYWRIGHT_EXECUTABLE = '/Users/a1/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell';

async function main() {
  const pw = await import(PLAYWRIGHT_PATH);
  const browser = await pw.chromium.launch({
    headless: true,
    executablePath: fs.existsSync(PLAYWRIGHT_EXECUTABLE) ? PLAYWRIGHT_EXECUTABLE : undefined,
  });
  const srv = await startChallengeServer();
  const targetLevels = LEVELS.filter((l) => !FILTER || FILTER.has(l.id));
  const envBase = {
    date: new Date().toISOString(),
    tool: 'playwright',
    playwright_version: JSON.parse(fs.readFileSync(path.join(path.dirname(PLAYWRIGHT_PATH), 'package.json'), 'utf8')).version,
    chromium_version: browser.version(),
    node: process.version,
    os: `${os.type()} ${os.release()} ${os.arch()}`,
  };

  try {
    if (MODE === 'scripted' || MODE === 'both') {
      const perLevel = Object.fromEntries(targetLevels.map((l) => [l.id, []]));
      console.log(`Running Playwright scripted challenge (${targetLevels.length} levels x ${ROUNDS} rounds)`);
      for (let r = 1; r <= ROUNDS; r++) {
        const run = srv.createRun(`pw_sc_r${r}`);
        console.log(`\n--- Playwright Scripted Round ${r}/${ROUNDS} ---`);
        for (const lvl of targetLevels) {
          const res = await runScriptedLevel(browser, lvl.id, srv, run);
          perLevel[lvl.id].push(res);
          console.log(`  [${res.passed ? 'PASS' : 'FAIL'}] ${lvl.id.padEnd(24)} ${String(res.wall_ms).padStart(7)} ms | calls=${String(res.call_count).padStart(2)} | ${String(res.response_bytes).padStart(6)} B${res.passed ? '' : ' | ' + (res.server_error || res.notes[0] || '')}`);
        }
      }
      const levels = summarizeLevels(targetLevels, perLevel, false);
      const outPath = SCRIPTED_OUT;
      const payload = {
        env: { ...envBase, mode: 'scripted', rounds: ROUNDS },
        totals: {
          levels_tested: levels.length,
          levels_passed_all_rounds: levels.filter((s) => s.pass_count === s.rounds).length,
          levels_any_pass: levels.filter((s) => s.pass_count > 0).length,
        },
        cleanup_check: { context_isolated: true, remaining_contexts: browser.contexts().length },
        levels,
        raw_runs: perLevel,
      };
      fs.writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n');
      console.log(`Saved: ${outPath} (${payload.totals.levels_passed_all_rounds}/${levels.length} passed)`);
    }

    if (MODE === 'ai' || MODE === 'both') {
      const perLevel = Object.fromEntries(targetLevels.map((l) => [l.id, []]));
      console.log(`\nRunning Playwright AI-driven challenge (${LLM_MODEL}, ${targetLevels.length} levels x ${AI_ROUNDS} rounds)`);
      for (let r = 1; r <= AI_ROUNDS; r++) {
        const run = srv.createRun(`pw_ai_r${r}`);
        for (const lvl of targetLevels) {
          const res = await runAiLevel(browser, lvl.id, srv, run);
          perLevel[lvl.id].push(res);
          console.log(`  [${res.passed ? 'PASS' : 'FAIL'}] ${lvl.id.padEnd(24)} ${String(res.wall_ms).padStart(7)} ms | turns=${String(res.llm_turns).padStart(2)} | calls=${String(res.call_count).padStart(2)} | tok=${String(res.total_tokens).padStart(6)}${res.passed ? '' : ' | ' + (res.server_error || res.llm_error || res.stop_reason)}`);
        }
      }
      const levels = summarizeLevels(targetLevels, perLevel, true);
      const outPath = AI_OUT;
      const payload = {
        env: { ...envBase, mode: 'ai_driven', llm_model: LLM_MODEL, llm_base_url: LLM_BASE_URL, rounds: AI_ROUNDS },
        totals: {
          levels_tested: levels.length,
          levels_passed_all_rounds: levels.filter((s) => s.pass_count === s.rounds).length,
          levels_any_pass: levels.filter((s) => s.pass_count > 0).length,
          sum_total_tokens_r1: targetLevels.reduce((a, l) => a + (perLevel[l.id][0]?.total_tokens || 0), 0),
        },
        cleanup_check: { context_isolated: true, remaining_contexts: browser.contexts().length },
        levels,
        raw_runs: perLevel,
      };
      fs.writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n');
      console.log(`Saved: ${outPath} (${payload.totals.levels_passed_all_rounds}/${levels.length} passed, tok=${payload.totals.sum_total_tokens_r1})`);
    }
  } finally {
    await srv.close();
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
