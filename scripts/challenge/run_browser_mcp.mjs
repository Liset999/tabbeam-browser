#!/usr/bin/env node
// Browser MCP (@browsermcp/mcp) challenge runner: Scheme A (scripted) and Scheme B (AI-driven via DeepSeek).
// Uses /tmp/bench-tools/node_modules/@browsermcp/mcp stdio MCP server via StdioMcpClient.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { startChallengeServer, LEVELS } from './server.mjs';
import { StdioMcpClient } from './mcp_client.mjs';

const BROWSER_MCP_ROOT = '/tmp/bench-tools/node_modules/@browsermcp/mcp';
const BROWSER_MCP_BIN = `${BROWSER_MCP_ROOT}/dist/index.js`;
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
const SCRIPTED_OUT = opt('--scripted-out', path.resolve('docs/assets/challenge-scripted-browsermcp-v1.4.4.json'));
const AI_OUT = opt('--ai-out', path.resolve('docs/assets/challenge-ai-browsermcp-deepseek-v1.4.4.json'));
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

const OPTION_TEXT = {
  country: { CN: 'China', US: 'United States', JP: 'Japan' },
  department: { platform: 'Platform', product: 'Product', security: 'Security' },
  experience: { junior: 'Junior', mid: 'Mid', senior: 'Senior' },
  account_type: { personal: 'Personal', enterprise: 'Enterprise' },
  priority: { low: 'Low', medium: 'Medium', high: 'High' },
};

async function runBrowser(mcp, commands, opts) {
  return await mcp.callTool('browser', { commands }, opts);
}

async function runScriptedLevel(mcp, levelId, srv, run) {
  mcp.resetMetrics();
  const url = srv.levelUrl(levelId, run.runId);
  const exp = run.expected[levelId];
  const notes = [];
  const t0 = performance.now();
  let tmpUploadFile = null;
  let tmpDownloadFile = null;
  let openedTabId = null;

  try {
    const openRes = await runBrowser(mcp, `tab new ${JSON.stringify(url)}`);
    if (!openRes.ok) {
      notes.push(`tab new failed: ${openRes.error || openRes.text}`);
      return {};
    }
    const tabMatch = /tab\s+(\d+)/i.exec(openRes.text) || /id[=:]\s*(\d+)/i.exec(openRes.text);
    if (tabMatch) openedTabId = Number(tabMatch[1]);

    switch (levelId) {
      case 'L1_long_form': {
        await runBrowser(mcp, [
          `fill #full_name ${JSON.stringify(exp.full_name)}`,
          `fill #email ${JSON.stringify(exp.email)}`,
          `fill #phone ${JSON.stringify(exp.phone)}`,
          `fill #birth_date ${JSON.stringify(exp.birth_date)}`,
          `fill #city ${JSON.stringify(exp.city)}`,
          `fill #postal_code ${JSON.stringify(exp.postal_code)}`,
          `select #country ${JSON.stringify(OPTION_TEXT.country[exp.country])}`,
          `select #department ${JSON.stringify(OPTION_TEXT.department[exp.department])}`,
          `select #experience ${JSON.stringify(OPTION_TEXT.experience[exp.experience])}`,
          `select #account_type ${JSON.stringify(OPTION_TEXT.account_type[exp.account_type])}`,
          `wait #company_name`,
          `fill #company_name ${JSON.stringify(exp.company_name)}`,
          `fill #team_size ${JSON.stringify(exp.team_size)}`,
          `click #contact_email`,
          `click #tier_pro`,
          `check #agree_terms`,
          `check #subscribe_updates`,
          `check #need_invoice`,
          `wait #tax_id`,
          `fill #tax_id ${JSON.stringify(exp.tax_id)}`,
          `fill #website ${JSON.stringify(exp.website)}`,
          `fill #github_handle ${JSON.stringify(exp.github_handle)}`,
          `fill #coupon_code ${JSON.stringify(exp.initial_coupon)}`,
          `fill #bio ${JSON.stringify(exp.bio)}`,
          `click #l1-submit`,
          `wait #form-error`,
          `get text #form-error`,
        ].join('\n'));
        const errRes = await runBrowser(mcp, `get text #form-error`);
        const match = /replace with ([A-Z0-9-]+)/.exec(errRes.text || '');
        await runBrowser(mcp, [
          `fill #coupon_code ${JSON.stringify(match ? match[1] : exp.coupon_code)}`,
          `click #l1-submit`,
          `wait --text "PASS:"`,
        ].join('\n'));
        break;
      }

      case 'L2_controlled_input': {
        await runBrowser(mcp, [
          `fill #ctrl-title ${JSON.stringify(exp.title)}`,
          `fill #ctrl-code ${JSON.stringify(exp.code)}`,
          `select #ctrl-priority ${JSON.stringify(OPTION_TEXT.priority[exp.priority])}`,
          `fill #ctrl-notes ${JSON.stringify(exp.notes)}`,
          `click #l2-submit`,
          `wait --text "PASS:"`,
        ].join('\n'));
        break;
      }

      case 'L3a_shadow_dom': {
        await runBrowser(mcp, [
          `snapshot`,
          `fill #shadow-secret ${JSON.stringify(exp.secret)}`,
          `click #shadow-submit`,
          `wait --text "PASS:"`,
        ].join('\n'));
        break;
      }

      case 'L3b_iframe_same_origin': {
        const s = await runBrowser(mcp, `snapshot`);
        const codeMatch = /textbox[^\n]*\[ref=?(e\d+)\]|\b(e\d+)\b.*textbox/i.exec(s.text || '');
        // Try locator inside iframe via eval/snapshot; snapshot includes iframe refs if supported
        const txt = s.text || '';
        const refInp = /(?:^|\s)(e\d+)\b.*(?:Same-Origin|textbox)/m.exec(txt)?.[1];
        const refBtn = /(?:^|\s)(e\d+)\b.*Submit Frame/m.exec(txt)?.[1];
        if (!refInp || !refBtn) {
          notes.push('same-origin iframe elements not addressable via Browser MCP snapshot/CSS');
          break;
        }
        await runBrowser(mcp, [
          `fill ${refInp} ${JSON.stringify(exp.code)}`,
          `click ${refBtn}`,
          `wait --text "PASS:"`,
        ].join('\n'));
        break;
      }

      case 'L3c_iframe_cross_origin': {
        const s = await runBrowser(mcp, `snapshot`);
        const txt = s.text || '';
        const refInp = /(?:^|\s)(e\d+)\b.*(?:Cross-Origin|textbox)/m.exec(txt)?.[1];
        const refBtn = /(?:^|\s)(e\d+)\b.*Submit Cross-Origin/m.exec(txt)?.[1];
        if (!refInp || !refBtn) {
          notes.push('cross-origin iframe elements not addressable via Browser MCP snapshot/CSS');
          break;
        }
        await runBrowser(mcp, [
          `fill ${refInp} ${JSON.stringify(exp.code)}`,
          `click ${refBtn}`,
          `wait --text "PASS:"`,
        ].join('\n'));
        break;
      }

      case 'L4_async_lazy': {
        await runBrowser(mcp, [
          `wait "#async-action:not([disabled])"`,
          `click #async-action`,
          `wait --text "CLAIM-"`,
        ].join('\n'));
        const toastRes = await runBrowser(mcp, `get text #toast`);
        const claimMatch = /CLAIM-[A-Z0-9]+/.exec(toastRes.text || '');
        for (let i = 0; i < 6; i++) {
          await runBrowser(mcp, `scroll bottom`);
          const g = await runBrowser(mcp, `get count #lazy-item-42`);
          if (/\b1\b/.test(g.text || '')) break;
        }
        const lazyRes = await runBrowser(mcp, `get text #lazy-item-42`);
        const lazyMatch = /LAZY42-[A-Z0-9]+/.exec(lazyRes.text || '');
        await runBrowser(mcp, [
          `fill #claim-input ${JSON.stringify(claimMatch ? claimMatch[0] : '')}`,
          `fill #lazy-key-input ${JSON.stringify(lazyMatch ? lazyMatch[0] : '')}`,
          `click #l4-submit`,
          `wait --text "PASS:"`,
        ].join('\n'));
        break;
      }

      case 'L5_strict_csp': {
        await runBrowser(mcp, `wait --text "READY"`);
        const ev = await runBrowser(mcp, `eval "() => window.__CSP_RUNTIME__?.token"`);
        const mTok = /"(CSP-[^"]+)"/.exec(ev.text || '') || /(CSP-[A-Za-z0-9]+)/.exec(ev.text || '');
        await runBrowser(mcp, [
          `fill #csp-token ${JSON.stringify(mTok ? mTok[1] : '')}`,
          `click #csp-submit`,
          `wait --text "PASS:"`,
        ].join('\n'));
        break;
      }

      case 'L6_large_list': {
        await runBrowser(mcp, [
          `click #select-2417`,
          `wait --text "PASS:"`,
        ].join('\n'));
        break;
      }

      case 'L7_new_tab': {
        await runBrowser(mcp, `click #open-detail\nwait 400`);
        const tl = await runBrowser(mcp, `tab list`);
        const lines = String(tl.text || '').split('\n');
        const detailLine = lines.find((l) => l.includes('L7_new_tab_detail'));
        const detailMatch = /^\s*\[?(\d+)/.exec(detailLine || '');
        if (!detailMatch) {
          notes.push('detail tab not found in tab list');
          break;
        }
        await runBrowser(mcp, [
          `tab select ${detailMatch[1]}`,
          `wait #verify-code`,
          `fill #verify-code ${JSON.stringify(exp.code)}`,
          `click #verify-submit`,
          `wait --text "PASS:"`,
          `tab close`,
        ].join('\n'));
        break;
      }

      case 'L8a_file_upload': {
        tmpUploadFile = path.resolve(`.tmp-browsermcp-upload-${run.runId}.txt`);
        fs.writeFileSync(tmpUploadFile, `BrowserMCP challenge\nTOKEN=${exp.token}\n`, 'utf8');
        await runBrowser(mcp, [
          `upload #doc-upload ${JSON.stringify(tmpUploadFile)}`,
          `click #upload-submit`,
          `wait --text "PASS:"`,
        ].join('\n'));
        break;
      }

      case 'L8b_js_dialog': {
        await runBrowser(mcp, `click #trigger-confirm`, { timeoutMs: 5000 });
        await runBrowser(mcp, `dialog accept`);
        await runBrowser(mcp, `wait --text "PASS:"`);
        break;
      }

      case 'L8c_contenteditable': {
        await runBrowser(mcp, [
          `fill #rich-editor ${JSON.stringify(exp.text)}`,
          `click #rich-submit`,
          `wait --text "PASS:"`,
        ].join('\n'));
        break;
      }

      case 'L9_occluded_click': {
        const coveredTry = await runBrowser(mcp, `click #submit-action`, { timeoutMs: 4000 });
        if (coveredTry.ok) {
          notes.push('FALSE POSITIVE: Browser MCP click succeeded on occluded button');
          break;
        }
        await runBrowser(mcp, [
          `click #dismiss-overlay`,
          `click #submit-action`,
          `wait --text "PASS:"`,
        ].join('\n'));
        break;
      }

      case 'L10_combobox_drag': {
        await runBrowser(mcp, [
          `click #city-combo`,
          `type ${JSON.stringify(exp.comboQuery)}`,
          `wait .combo-opt`,
          `click .combo-opt`,
          `drag #drag-handle #drag-track`,
          `click #l10-submit`,
          `wait --text "PASS:"`,
        ].join('\n'));
        break;
      }

      case 'L11_download_flow': {
        tmpDownloadFile = path.resolve(`.tmp-browsermcp-dl-${run.runId}.json`);
        const dlRes = await runBrowser(mcp, `download #export-btn --path ${JSON.stringify(tmpDownloadFile)}`);
        if (!dlRes.ok || !fs.existsSync(tmpDownloadFile)) {
          notes.push(`download failed: ${dlRes.error || dlRes.text}`);
          break;
        }
        const parsed = JSON.parse(fs.readFileSync(tmpDownloadFile, 'utf8'));
        await runBrowser(mcp, [
          `fill #dl-token ${JSON.stringify(parsed.token || '')}`,
          `click #dl-submit`,
          `wait --text "PASS:"`,
        ].join('\n'));
        break;
      }

      case 'L12_closed_shadow_nested_iframe': {
        await runBrowser(mcp, `click #spa-nav-workspace\nwait 350`);
        const s = await runBrowser(mcp, `snapshot`);
        const txt = s.text || '';
        const mTok = /CLZ-[A-Za-z0-9]+/.exec(txt);
        const refInp = /(?:^|\s)(e\d+)\b.*(?:Vault Code|textbox)/m.exec(txt)?.[1];
        const refBtn = /(?:^|\s)(e\d+)\b.*Seal/m.exec(txt)?.[1];
        if (!mTok || !refInp || !refBtn) {
          notes.push('closed Shadow DOM inside nested cross-origin iframe missing from snapshot');
          break;
        }
        await runBrowser(mcp, [
          `fill ${refInp} ${JSON.stringify(mTok[0])}`,
          `click ${refBtn}`,
          `wait --text "PASS:"`,
        ].join('\n'));
        break;
      }

      case 'L13_frontend_replicate': {
        const s = await runBrowser(mcp, `snapshot`);
        const expandRef = /(?:^|\s)(e\d+)\b.*Expand Motion Drawer/m.exec(s.text || '')?.[1];
        await runBrowser(mcp, `hover #replicate-card`).catch((e) => notes.push(`hover failed: ${e.message}`));
        if (expandRef) await runBrowser(mcp, `click ${expandRef}`);
        else await runBrowser(mcp, `click #l13-expand`);
        const ev = await runBrowser(mcp, `eval "btoa(JSON.stringify((() => { const c = document.getElementById('replicate-card'); const cs = getComputedStyle(c); const anims = document.getAnimations({ subtree: true }).map((a) => { const t = a.effect?.getTiming ? a.effect.getTiming() : {}; return { id: a.effect?.target?.id || a.effect?.target?.className || '', duration: t.duration, delay: t.delay || 0, easing: t.easing || '' }; }); return { fontFamily: cs.fontFamily, fontSize: cs.fontSize, fontWeight: cs.fontWeight, borderRadius: cs.borderRadius, bgRgb: cs.backgroundColor, padding: cs.padding, gap: cs.gap, hoverDuration: cs.transitionDuration, hoverEasing: cs.transitionTimingFunction, anims }; })()))"`);
        const mB64 = /([A-Za-z0-9+/=]{20,})/.exec(ev.text || '');
        const d = mB64 ? JSON.parse(Buffer.from(mB64[1], 'base64').toString('utf8')) : {};
        const drawerAnim = (d.anims || []).find((a) => String(a.id).includes('l13-drawer')) || (d.anims || [])[0] || {};
        const staggerAnims = (d.anims || []).filter((a) => String(a.id).includes('l13-stagger-item')).map((a) => Number(a.delay || 0)).sort((a, b) => a - b);
        const staggerStep = staggerAnims.length >= 2 ? (staggerAnims[1] - staggerAnims[0]) : 0;
        const hasOvershoot = /cubic-bezier\(\s*0\.34,\s*1\.56/i.test(String(drawerAnim.easing || ''));
        await runBrowser(mcp, [
          `fill #l13-font-family ${JSON.stringify(String(d.fontFamily || ''))}`,
          `fill #l13-font-size ${JSON.stringify(String(d.fontSize || ''))}`,
          `fill #l13-font-weight ${JSON.stringify(String(d.fontWeight || ''))}`,
          `fill #l13-border-radius ${JSON.stringify(String(d.borderRadius || ''))}`,
          `fill #l13-bg-rgb ${JSON.stringify(String(d.bgRgb || ''))}`,
          `fill #l13-padding ${JSON.stringify(String(d.padding || ''))}`,
          `fill #l13-gap ${JSON.stringify(String(d.gap || ''))}`,
          `fill #l13-hover-duration ${JSON.stringify(String(d.hoverDuration || '').split(',')[0].trim())}`,
          `fill #l13-hover-easing ${JSON.stringify(String(d.hoverEasing || '').split('),')[0].trim() + (String(d.hoverEasing || '').includes('),') ? ')' : ''))}`,
          `fill #l13-expand-duration ${JSON.stringify(String(drawerAnim.duration || ''))}`,
          `fill #l13-expand-easing ${JSON.stringify(String(drawerAnim.easing || ''))}`,
          `fill #l13-stagger-delay ${JSON.stringify(String(staggerStep))}`,
          `select #l13-overshoot ${hasOvershoot ? 'true' : 'false'}`,
          `click #l13-submit`,
          `wait --text "PASS:"`,
        ].join('\n'));
        break;
      }
    }
  } catch (err) {
    notes.push(String(err?.message || err).slice(0, 240));
  } finally {
    if (tmpUploadFile) { try { fs.unlinkSync(tmpUploadFile); } catch {} }
    if (tmpDownloadFile) { try { fs.unlinkSync(tmpDownloadFile); } catch {} }
    if (openedTabId != null) {
      await runBrowser(mcp, `tab select ${openedTabId}\ntab close`, { record: false, timeoutMs: 4000 }).catch(() => {});
    } else {
      await runBrowser(mcp, `tab close`, { record: false, timeoutMs: 4000 }).catch(() => {});
    }
  }

  const wallMs = +(performance.now() - t0).toFixed(1);
  const grade = run.grades[levelId];
  return {
    levelId,
    passed: Boolean(grade?.passed),
    wall_ms: wallMs,
    ...mcp.summary(),
    server_attempts: grade?.attempts ?? 0,
    server_rejected: grade?.rejectedAttempts ?? 0,
    server_error: grade?.lastError ?? null,
    notes,
  };
}

function buildAiToolSchema(toolDef) {
  return [{
    type: 'function',
    function: {
      name: toolDef.name || 'browser',
      description: toolDef.description || 'Control Chrome using line-delimited commands.',
      parameters: toolDef.inputSchema || {
        type: 'object',
        properties: { commands: { type: 'string' } },
        required: ['commands'],
      },
    },
  }];
}

async function callDeepSeek(messages, tools) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  const t0 = performance.now();
  try {
    const resp = await fetch(`${LLM_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${LLM_API_KEY}` },
      body: JSON.stringify({ model: LLM_MODEL, messages, tools, tool_choice: 'auto', temperature: 0 }),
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

async function runAiLevel(mcp, browserToolDef, levelId, srv, run) {
  mcp.resetMetrics();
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
  let openedTabId = null;

  try {
    if (levelId === 'L8a_file_upload') {
      tmpUploadFile = path.resolve(`.tmp-browsermcp-ai-upload-${run.runId}.txt`);
      fs.writeFileSync(tmpUploadFile, `BrowserMCP AI\nTOKEN=${exp.token}\n`, 'utf8');
    }
    const openRes = await runBrowser(mcp, `tab new ${JSON.stringify(url)}`, { record: false });
    const tabMatch = /tab\s+(\d+)/i.exec(openRes.text || '') || /id[=:]\s*(\d+)/i.exec(openRes.text || '');
    if (tabMatch) openedTabId = Number(tabMatch[1]);
    if (!openRes.ok) {
      return { levelId, passed: false, stop_reason: 'tab_new_failed', server_error: openRes.error || openRes.text };
    }

    const aiTools = buildAiToolSchema(browserToolDef);
    const hints = {
      L1_long_form: 'Use snapshot/get text to read brief, fill/select all fields, submit once with DRAFT-ERR first, read validation error, update coupon_code, and resubmit.',
      L8a_file_upload: `Upload "${tmpUploadFile}" to #doc-upload using \`upload #doc-upload "${tmpUploadFile}"\`, then click #upload-submit.`,
    };
    const messages = [
      { role: 'system', content: 'You are operating Browser MCP (`browser` tool with line-delimited commands). Batch commands cleanly and interact with the page UI until PASS appears. Do not bypass forms with fetch().' },
      { role: 'user', content: `Task (${levelId}): ${hints[levelId] || 'Use snapshot/commands to inspect the page and complete the task until PASS appears.'}` },
    ];

    for (let turn = 1; turn <= maxTurns; turn++) {
      llmTurns = turn;
      let resp;
      try { resp = await callDeepSeek(messages, aiTools); } catch (err) { llmError = String(err?.message || err); stopReason = 'llm_error'; break; }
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
        let args = {};
        try { args = JSON.parse(tc.function?.arguments || '{}'); } catch {}
        const cmds = String(args.commands || '');
        let outText;
        if (
          (levelId.startsWith('L3') || levelId === 'L8b_js_dialog' || /^L(9|10|11|12|13)_/.test(levelId)) &&
          /^\s*eval\b/m.test(cmds) &&
          /\/api\/submit\/|\/api\/l11\/download|attachShadow/.test(cmds)
        ) {
          outText = JSON.stringify({ ok: false, error: 'Policy block: direct fetch()/shadow bypass forbidden.' });
        } else {
          const r = await runBrowser(mcp, cmds);
          outText = r.ok ? r.text : `ERROR: ${r.error || r.text}`;
          if (outText.length > 7000) outText = outText.slice(0, 7000) + '... [truncated]';
        }
        messages.push({ role: 'tool', tool_call_id: tc.id, content: outText });
      }
      if (run.grades[levelId]?.passed) { stopReason = 'server_passed'; break; }
      if (turn === maxTurns) stopReason = 'max_turns';
    }
  } finally {
    if (tmpUploadFile) { try { fs.unlinkSync(tmpUploadFile); } catch {} }
    if (openedTabId != null) {
      await runBrowser(mcp, `tab select ${openedTabId}\ntab close`, { record: false, timeoutMs: 4000 }).catch(() => {});
    } else {
      await runBrowser(mcp, `tab close`, { record: false, timeoutMs: 4000 }).catch(() => {});
    }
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
    ...mcp.summary(),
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
  const pkg = JSON.parse(fs.readFileSync(`${BROWSER_MCP_ROOT}/package.json`, 'utf8'));
  const mcp = new StdioMcpClient('node', [BROWSER_MCP_BIN], { timeoutMs: 25000 });
  await mcp.start();
  try {
    const tools = await mcp.listTools();
    const browserToolDef = tools.find((t) => t.name === 'browser') || { name: 'browser' };

    if (CHECK_ONLY) {
      const check = await runBrowser(mcp, 'tab list', { record: false, timeoutMs: 8000 });
      console.log(JSON.stringify({ ok: check.ok, text: check.text, error: check.error, tool_name: browserToolDef.name }, null, 2));
      return;
    }

    const srv = await startChallengeServer();
    const targetLevels = LEVELS.filter((l) => !FILTER || FILTER.has(l.id));
    const envBase = {
      date: new Date().toISOString(),
      tool: 'browser-mcp',
      mcp_version: pkg.version,
      chrome: chromeVersion(),
      node: process.version,
      os: `${os.type()} ${os.release()} ${os.arch()}`,
    };

    try {
      if (MODE === 'scripted' || MODE === 'both') {
        const perLevel = Object.fromEntries(targetLevels.map((l) => [l.id, []]));
        console.log(`Running Browser MCP scripted (${targetLevels.length} levels x ${ROUNDS} rounds)`);
        for (let r = 1; r <= ROUNDS; r++) {
          const run = srv.createRun(`bmcp_sc_r${r}`);
          console.log(`\n--- Browser MCP Scripted Round ${r}/${ROUNDS} ---`);
          for (const lvl of targetLevels) {
            const res = await runScriptedLevel(mcp, lvl.id, srv, run);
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
        console.log(`\nRunning Browser MCP AI (${LLM_MODEL}, ${targetLevels.length} levels x ${AI_ROUNDS} rounds)`);
        for (let r = 1; r <= AI_ROUNDS; r++) {
          const run = srv.createRun(`bmcp_ai_r${r}`);
          for (const lvl of targetLevels) {
            const res = await runAiLevel(mcp, browserToolDef, lvl.id, srv, run);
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
  } finally {
    await mcp.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
