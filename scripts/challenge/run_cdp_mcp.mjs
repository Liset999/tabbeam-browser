#!/usr/bin/env node
// Chrome DevTools MCP challenge runner: Scheme A (scripted) and Scheme B (AI-driven via DeepSeek).
// Usage: node scripts/challenge/run_cdp_mcp.mjs [--mode scripted|ai|both] [--rounds 3] [--ai-rounds 1]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { startChallengeServer, LEVELS } from './server.mjs';
import { StdioMcpClient } from './mcp_client.mjs';

const CDP_MCP_BIN = '/Users/a1/.npm/_npx/15c61037b1978c83/node_modules/chrome-devtools-mcp/out/Default/gen/src/bin/chrome-devtools-mcp.js';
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
const SCRIPTED_OUT = opt('--scripted-out', path.resolve('docs/assets/challenge-scripted-cdp-mcp-v1.4.4.json'));
const AI_OUT = opt('--ai-out', path.resolve('docs/assets/challenge-ai-cdp-mcp-deepseek-v1.4.4.json'));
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

function parseSelectedPageId(text) {
  const m = /(\d+):[^\n]*\[selected\]/.exec(text || '');
  if (m) return Number(m[1]);
  const all = [...String(text || '').matchAll(/^(\d+):/gm)];
  return all.length ? Number(all[all.length - 1][1]) : null;
}

function findUid(snapshotText, pattern) {
  for (const line of String(snapshotText || '').split('\n')) {
    if (pattern.test(line)) {
      const m = /uid=(\S+)/.exec(line);
      if (m) return m[1];
    }
  }
  return null;
}

function parseEvalJson(text) {
  const m = /```json\s*([\s\S]*?)```/.exec(text || '');
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch {
    return null;
  }
}

const OPTION_TEXT = {
  country: { CN: 'China', US: 'United States', JP: 'Japan' },
  department: { platform: 'Platform', product: 'Product', security: 'Security' },
  experience: { junior: 'Junior', mid: 'Mid', senior: 'Senior' },
  account_type: { personal: 'Personal', enterprise: 'Enterprise' },
  priority: { low: 'Low', medium: 'Medium', high: 'High' },
};

async function runScriptedLevel(mcp, levelId, srv, run) {
  mcp.resetMetrics();
  const url = srv.levelUrl(levelId, run.runId);
  const exp = run.expected[levelId];
  const notes = [];
  const t0 = performance.now();
  let pageId = null;
  let extraPageIds = [];
  let tmpUploadFile = null;

  try {
    const np = await mcp.callTool('new_page', { url, background: true });
    pageId = parseSelectedPageId(np.text);
    if (!np.ok || pageId == null) {
      notes.push(`new_page failed: ${np.error || np.text}`);
      return {};
    }

    switch (levelId) {
      case 'L1_long_form': {
        const s1 = await mcp.callTool('take_snapshot', { pageId });
        const fillList = [
          [/textbox "Full Name"/, exp.full_name],
          [/textbox "Email"/, exp.email],
          [/textbox "Phone"/, exp.phone],
          [/Date "Birth Date"/, exp.birth_date],
          [/textbox "City"/, exp.city],
          [/textbox "Postal Code"/, exp.postal_code],
          [/combobox "Country"/, OPTION_TEXT.country[exp.country]],
          [/combobox "Department"/, OPTION_TEXT.department[exp.department]],
          [/combobox "Experience"/, OPTION_TEXT.experience[exp.experience]],
          [/combobox "Account Type"/, OPTION_TEXT.account_type[exp.account_type]],
        ];
        const elements1 = [];
        for (const [pat, value] of fillList) {
          const uid = findUid(s1.text, pat);
          if (uid) elements1.push({ uid, value });
          else notes.push(`missing uid for ${pat}`);
        }
        await mcp.callTool('fill_form', { pageId, elements: elements1, includeSnapshot: true });

        // Re-snapshot to get newly revealed enterprise fields + radios + checkboxes + rest
        const s2 = await mcp.callTool('take_snapshot', { pageId });
        const elements2 = [];
        for (const [pat, value] of [
          [/textbox "Company Name"/, exp.company_name],
          [/spinbutton "Team Size"/, exp.team_size],
          [/textbox "Website"/, exp.website],
          [/textbox "GitHub Handle"/, exp.github_handle],
          [/textbox "Coupon Code"/, exp.initial_coupon],
          [/textbox "Bio"/, exp.bio],
        ]) {
          const uid = findUid(s2.text, pat);
          if (uid) elements2.push({ uid, value });
          else notes.push(`missing uid2 for ${pat}`);
        }
        await mcp.callTool('fill_form', { pageId, elements: elements2 });

        // Radio + checkboxes
        const lines2 = s2.text.split('\n');
        const radioEmail = lines2.find((l) => /radio "Email"/.test(l));
        const radioPro = lines2.find((l) => /radio "Pro"/.test(l));
        const chkTerms = lines2.find((l) => /checkbox "Agree Terms"/.test(l));
        const chkSub = lines2.find((l) => /checkbox "Subscribe Updates"/.test(l));
        const chkInv = lines2.find((l) => /checkbox "Need Invoice"/.test(l));
        for (const line of [radioEmail, radioPro, chkTerms, chkSub, chkInv]) {
          const uid = line && /uid=(\S+)/.exec(line)?.[1];
          if (uid) await mcp.callTool('click', { pageId, uid });
        }

        const s3 = await mcp.callTool('take_snapshot', { pageId });
        const taxUid = findUid(s3.text, /textbox "Tax ID"/);
        if (taxUid) await mcp.callTool('fill', { pageId, uid: taxUid, value: exp.tax_id });
        const submitUid = findUid(s3.text, /button "Submit Registration"/);
        if (submitUid) await mcp.callTool('click', { pageId, uid: submitUid });

        await mcp.callTool('wait_for', { pageId, text: ['Invalid coupon_code'], timeout: 4000 });
        const sErr = await mcp.callTool('take_snapshot', { pageId });
        const m = /replace with ([A-Z0-9-]+)/.exec(sErr.text);
        const fixedCoupon = m ? m[1] : exp.coupon_code;
        const couponUid = findUid(sErr.text, /textbox "Coupon Code"/);
        if (couponUid) await mcp.callTool('fill', { pageId, uid: couponUid, value: fixedCoupon });
        const submitUid2 = findUid(sErr.text, /button "Submit Registration"/);
        if (submitUid2) await mcp.callTool('click', { pageId, uid: submitUid2 });
        await mcp.callTool('wait_for', { pageId, text: ['PASS:'], timeout: 4000 });
        break;
      }

      case 'L2_controlled_input': {
        const s = await mcp.callTool('take_snapshot', { pageId });
        const elements = [
          [/textbox "Title"/, exp.title],
          [/textbox "Code"/, exp.code],
          [/combobox "Priority"/, OPTION_TEXT.priority[exp.priority]],
          [/textbox "Notes"/, exp.notes],
        ].map(([pat, value]) => ({ uid: findUid(s.text, pat), value })).filter((x) => x.uid);
        await mcp.callTool('fill_form', { pageId, elements });
        const submitUid = findUid(s.text, /button "Commit Controlled State"/);
        if (submitUid) await mcp.callTool('click', { pageId, uid: submitUid });
        await mcp.callTool('wait_for', { pageId, text: ['PASS:'], timeout: 3000 });
        break;
      }

      case 'L3a_shadow_dom': {
        const s = await mcp.callTool('take_snapshot', { pageId });
        const inputUid = findUid(s.text, /textbox "Shadow Secret:"/);
        const btnUid = findUid(s.text, /button "Submit Shadow"/);
        if (inputUid) await mcp.callTool('fill', { pageId, uid: inputUid, value: exp.secret });
        if (btnUid) await mcp.callTool('click', { pageId, uid: btnUid });
        await mcp.callTool('wait_for', { pageId, text: ['PASS:'], timeout: 3000 });
        break;
      }

      case 'L3b_iframe_same_origin': {
        const s = await mcp.callTool('take_snapshot', { pageId });
        const inputUid = findUid(s.text, /textbox "Same-Origin Code"/);
        const btnUid = findUid(s.text, /button "Submit Frame"/);
        if (inputUid) await mcp.callTool('fill', { pageId, uid: inputUid, value: exp.code });
        if (btnUid) await mcp.callTool('click', { pageId, uid: btnUid });
        await mcp.callTool('wait_for', { pageId, text: ['PASS:'], timeout: 3000 });
        break;
      }

      case 'L3c_iframe_cross_origin': {
        const s = await mcp.callTool('take_snapshot', { pageId });
        const inputUid = findUid(s.text, /textbox "Cross-Origin Code"/);
        const btnUid = findUid(s.text, /button "Submit Cross-Origin"/);
        if (inputUid) await mcp.callTool('fill', { pageId, uid: inputUid, value: exp.code });
        if (btnUid) await mcp.callTool('click', { pageId, uid: btnUid });
        await mcp.callTool('wait_for', { pageId, text: ['PASS:'], timeout: 3000 });
        break;
      }

      case 'L4_async_lazy': {
        await mcp.callTool('wait_for', { pageId, text: ['Claim Async Token'], timeout: 5000 });
        const s1 = await mcp.callTool('take_snapshot', { pageId });
        const asyncUid = findUid(s1.text, /button "Claim Async Token"/);
        if (asyncUid) await mcp.callTool('click', { pageId, uid: asyncUid });
        await mcp.callTool('wait_for', { pageId, text: ['Claimed:'], timeout: 4000 });

        for (let i = 0; i < 8; i++) {
          await mcp.callTool('evaluate_script', { pageId, function: '() => window.scrollTo(0, document.body.scrollHeight)' });
          const w = await mcp.callTool('wait_for', { pageId, text: ['Item #42 —'], timeout: 700 });
          if (w.ok) break;
        }
        const s2 = await mcp.callTool('take_snapshot', { pageId });
        const claimMatch = /Claimed:\s*(CLAIM-[A-F0-9]+)/.exec(s2.text);
        const keyMatch = /Item #42\s+—\s+Key:\s*(LAZY42-[A-F0-9]+)/.exec(s2.text);
        const claimUid = findUid(s2.text, /textbox "Claim Code"/);
        const lazyUid = findUid(s2.text, /textbox "Item #42 Key"/);
        const subUid = findUid(s2.text, /button "Submit L4"/);
        if (claimUid && claimMatch) await mcp.callTool('fill', { pageId, uid: claimUid, value: claimMatch[1] });
        if (lazyUid && keyMatch) await mcp.callTool('fill', { pageId, uid: lazyUid, value: keyMatch[1] });
        if (subUid) await mcp.callTool('click', { pageId, uid: subUid });
        await mcp.callTool('wait_for', { pageId, text: ['PASS:'], timeout: 4000 });
        break;
      }

      case 'L5_strict_csp': {
        await mcp.callTool('wait_for', { pageId, text: ['READY'], timeout: 4000 });
        const ev = await mcp.callTool('evaluate_script', { pageId, function: '() => window.__CSP_RUNTIME__?.token || ""' });
        const token = String(parseEvalJson(ev.text) || '');
        const s = await mcp.callTool('take_snapshot', { pageId });
        const uid = findUid(s.text, /textbox "CSP Runtime Token"/);
        const subUid = findUid(s.text, /button "Submit CSP Token"/);
        if (uid) await mcp.callTool('fill', { pageId, uid, value: token });
        if (subUid) await mcp.callTool('click', { pageId, uid: subUid });
        await mcp.callTool('wait_for', { pageId, text: ['PASS:'], timeout: 4000 });
        break;
      }

      case 'L6_large_list': {
        const s = await mcp.callTool('take_snapshot', { pageId });
        const btnUid = findUid(s.text, /button "Activate #2417"/);
        if (!btnUid) notes.push(`Activate #2417 not in snapshot (len=${s.text.length})`);
        else await mcp.callTool('click', { pageId, uid: btnUid });
        await mcp.callTool('wait_for', { pageId, text: ['PASS:'], timeout: 4000 });
        break;
      }

      case 'L7_new_tab': {
        const s1 = await mcp.callTool('take_snapshot', { pageId });
        const m = /(NEWTAB-[A-F0-9]+)/.exec(s1.text);
        const code = m ? m[1] : '';
        const linkUid = findUid(s1.text, /link "Open Verification Tab"/);
        if (linkUid) await mcp.callTool('click', { pageId, uid: linkUid });

        let detailPageId = null;
        for (let i = 0; i < 12; i++) {
          const lp = await mcp.callTool('list_pages', {});
          const hit = /^(\d+):[^\n]*L7: Verification Tab/m.exec(lp.text);
          if (hit) {
            detailPageId = Number(hit[1]);
            break;
          }
          await new Promise((r) => setTimeout(r, 200));
        }
        if (detailPageId != null) {
          extraPageIds.push(detailPageId);
          await mcp.callTool('select_page', { pageId: detailPageId });
          await mcp.callTool('wait_for', { pageId: detailPageId, text: ['Verification Code'], timeout: 4000 });
          const s2 = await mcp.callTool('take_snapshot', { pageId: detailPageId });
          const inputUid = findUid(s2.text, /textbox "Verification Code"/);
          const subUid = findUid(s2.text, /button "Verify in New Tab"/);
          if (inputUid) await mcp.callTool('fill', { pageId: detailPageId, uid: inputUid, value: code });
          if (subUid) await mcp.callTool('click', { pageId: detailPageId, uid: subUid });
          await mcp.callTool('wait_for', { pageId: detailPageId, text: ['PASS:'], timeout: 4000 });
        } else {
          notes.push('new tab not found in list_pages');
        }
        break;
      }

      case 'L8a_file_upload': {
        // chrome-devtools-mcp restricts upload_file paths to workspace roots (CWD), rejecting /tmp.
        tmpUploadFile = path.resolve(`.tmp-cdp-upload-${run.runId}.txt`);
        fs.writeFileSync(tmpUploadFile, `CDP MCP challenge\nTOKEN=${exp.token}\n`, 'utf8');
        const s = await mcp.callTool('take_snapshot', { pageId });
        const upUid = findUid(s.text, /button "(Choose File|选择文件)"/);
        if (upUid) await mcp.callTool('upload_file', { pageId, uid: upUid, filePaths: [tmpUploadFile] });
        else notes.push('file input uid not found in snapshot');
        const subUid = findUid(s.text, /button "Upload & Verify"/);
        if (subUid) await mcp.callTool('click', { pageId, uid: subUid });
        await mcp.callTool('wait_for', { pageId, text: ['PASS:'], timeout: 4000 });
        break;
      }

      case 'L8b_js_dialog': {
        const s = await mcp.callTool('take_snapshot', { pageId });
        const btnUid = findUid(s.text, /button "Approve Deployment"/);
        if (btnUid) await mcp.callTool('click', { pageId, uid: btnUid });
        await mcp.callTool('handle_dialog', { pageId, action: 'accept' });
        await mcp.callTool('wait_for', { pageId, text: ['PASS:'], timeout: 4000 });
        break;
      }

      case 'L8c_contenteditable': {
        const s = await mcp.callTool('take_snapshot', { pageId });
        const boxUid = findUid(s.text, /textbox "Release Notes"/);
        const subUid = findUid(s.text, /button "Publish Notes"/);
        if (boxUid) await mcp.callTool('fill', { pageId, uid: boxUid, value: exp.text });
        if (subUid) await mcp.callTool('click', { pageId, uid: subUid });
        await mcp.callTool('wait_for', { pageId, text: ['PASS:'], timeout: 4000 });
        break;
      }

      case 'L9_occluded_click': {
        const s1 = await mcp.callTool('take_snapshot', { pageId });
        const confirmUid = findUid(s1.text, /button "Confirm Action"/);
        if (!confirmUid) { notes.push('missing Confirm Action uid'); break; }
        const blocked = await mcp.callTool('click', { pageId, uid: confirmUid });
        if (blocked.ok) {
          notes.push('FALSE POSITIVE: CDP click returned ok=true on occluded button');
          break;
        }
        const dismissUid = findUid(s1.text, /button "Close Announcement"/);
        if (dismissUid) await mcp.callTool('click', { pageId, uid: dismissUid });
        const s2 = await mcp.callTool('take_snapshot', { pageId });
        const confirm2 = findUid(s2.text, /button "Confirm Action"/);
        if (confirm2) await mcp.callTool('click', { pageId, uid: confirm2 });
        await mcp.callTool('wait_for', { pageId, text: ['PASS:'], timeout: 4000 });
        break;
      }

      case 'L10_combobox_drag': {
        const s1 = await mcp.callTool('take_snapshot', { pageId });
        const comboUid = findUid(s1.text, /combobox|textbox "Campus City"/);
        if (comboUid) {
          await mcp.callTool('click', { pageId, uid: comboUid });
          await mcp.callTool('type_text', { pageId, text: exp.comboQuery });
        }
        const s2 = await mcp.callTool('take_snapshot', { pageId });
        const optUid = findUid(s2.text, /option "Nanjing|button "Nanjing/);
        if (optUid) await mcp.callTool('click', { pageId, uid: optUid });
        const handleUid = findUid(s2.text, /Confidence slider handle|drag-handle/);
        const subUid = findUid(s2.text, /button "Submit L10"/);
        // CDP MCP drag only supports element-to-element drag (no pixel offset); drag handle toward Submit button / track
        if (handleUid && subUid) await mcp.callTool('drag', { pageId, from_uid: handleUid, to_uid: subUid });
        if (subUid) await mcp.callTool('click', { pageId, uid: subUid });
        await mcp.callTool('wait_for', { pageId, text: ['PASS:'], timeout: 4000 });
        break;
      }

      case 'L11_download_flow': {
        const s1 = await mcp.callTool('take_snapshot', { pageId });
        const dlUid = findUid(s1.text, /Download Report JSON/);
        if (dlUid) await mcp.callTool('click', { pageId, uid: dlUid });
        notes.push('unsupported: chrome-devtools-mcp lacks download-wait and downloaded-file-read tools');
        break;
      }

      case 'L12_closed_shadow_nested_iframe': {
        const s1 = await mcp.callTool('take_snapshot', { pageId });
        const openUid = findUid(s1.text, /button "Open Workspace"/);
        if (openUid) await mcp.callTool('click', { pageId, uid: openUid });
        await mcp.callTool('wait_for', { pageId, text: ['Closed Shadow Vault Token:'], timeout: 6000 });
        const s2 = await mcp.callTool('take_snapshot', { pageId });
        const m = /CLZ-[A-Za-z0-9]+/.exec(s2.text || '');
        const codeUid = findUid(s2.text, /textbox "Vault Code"|textbox/);
        const sealUid = findUid(s2.text, /button "Seal & Submit"/);
        if (m && codeUid && sealUid) {
          await mcp.callTool('fill', { pageId, uid: codeUid, value: m[0] });
          await mcp.callTool('click', { pageId, uid: sealUid });
          await mcp.callTool('wait_for', { pageId, text: ['PASS:'], timeout: 4000 });
        } else {
          notes.push('closed Shadow DOM / nested iframe controls missing in snapshot');
        }
        break;
      }

      case 'L13_frontend_replicate': {
        const s1 = await mcp.callTool('take_snapshot', { pageId });
        const cardUid = findUid(s1.text, /Target Component Card|generic.*Target Component Card/);
        const expandUid = findUid(s1.text, /button "Expand Motion Drawer"/);
        if (cardUid) await mcp.callTool('hover', { pageId, uid: cardUid });
        if (expandUid) await mcp.callTool('click', { pageId, uid: expandUid });
        const ev = await mcp.callTool('evaluate_script', {
          pageId,
          function: `() => {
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
          }`,
        });
        const mJson = /\{[\s\S]*\}/.exec(ev.text || '');
        const d = mJson ? JSON.parse(mJson[0]) : {};
        const drawerAnim = (d.anims || []).find((a) => String(a.id).includes('l13-drawer')) || (d.anims || [])[0] || {};
        const staggerAnims = (d.anims || []).filter((a) => String(a.id).includes('l13-stagger-item')).map((a) => Number(a.delay || 0)).sort((a, b) => a - b);
        const staggerStep = staggerAnims.length >= 2 ? (staggerAnims[1] - staggerAnims[0]) : 0;
        const hasOvershoot = /cubic-bezier\(\s*0\.34,\s*1\.56/i.test(String(drawerAnim.easing || ''));
        const s2 = await mcp.callTool('take_snapshot', { pageId });
        const fillField = async (re, val) => {
          const uid = findUid(s2.text, re);
          if (uid) await mcp.callTool('fill', { pageId, uid, value: String(val) });
        };
        await fillField(/textbox "Font Family"/, d.fontFamily || '');
        await fillField(/textbox "Font Size \(px\)"/, d.fontSize || '');
        await fillField(/textbox "Font Weight"/, d.fontWeight || '');
        await fillField(/textbox "Border Radius \(px\)"/, d.borderRadius || '');
        await fillField(/textbox "Background RGB"/, d.bgRgb || '');
        await fillField(/textbox "Card Padding \(px\)"/, d.padding || '');
        await fillField(/textbox "Card Gap \(px\)"/, d.gap || '');
        await fillField(/textbox "Hover Transition Duration \(ms\)"/, String(d.hoverDuration || '').split(',')[0].trim());
        await fillField(/textbox "Hover Easing"/, String(d.hoverEasing || '').split('),')[0].trim() + (String(d.hoverEasing || '').includes('),') ? ')' : ''));
        await fillField(/textbox "Expand WAAPI Duration \(ms\)"/, drawerAnim.duration || '');
        await fillField(/textbox "Expand WAAPI Easing"/, drawerAnim.easing || '');
        await fillField(/textbox "Child Stagger Step \(ms\)"/, staggerStep);
        await fillField(/combobox "Overshoot Rebound"/, hasOvershoot ? 'true (overshoot rebound)' : 'false (linear/no overshoot)');
        const submitUid = findUid(s2.text, /button "Verify Replicate Tokens"/);
        if (submitUid) await mcp.callTool('click', { pageId, uid: submitUid });
        await mcp.callTool('wait_for', { pageId, text: ['PASS:'], timeout: 4000 });
        break;
      }
    }
  } finally {
    if (tmpUploadFile) { try { fs.unlinkSync(tmpUploadFile); } catch {} }
    for (const eid of extraPageIds) {
      await mcp.callTool('close_page', { pageId: eid }, { record: false }).catch(() => {});
    }
    if (pageId != null) {
      await mcp.callTool('close_page', { pageId }, { record: false }).catch(() => {});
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

// Scheme B: AI-driven Chrome DevTools MCP
const CDP_AI_TOOLS = [
  { type: 'function', function: { name: 'take_snapshot', description: 'Take an accessibility tree snapshot with uid=... for interactive elements (includes open shadow DOM and iframes).', parameters: { type: 'object', properties: { pageId: { type: 'number' } }, required: ['pageId'] } } },
  { type: 'function', function: { name: 'fill', description: 'Fill an input, textarea, contenteditable, or select (for <select>, pass visible option text like "China" or "High") by uid.', parameters: { type: 'object', properties: { pageId: { type: 'number' }, uid: { type: 'string' }, value: { type: 'string' } }, required: ['pageId', 'uid', 'value'] } } },
  { type: 'function', function: { name: 'type_text', description: 'Type text using real keyboard events into the currently focused element.', parameters: { type: 'object', properties: { pageId: { type: 'number' }, text: { type: 'string' }, submitKey: { type: 'string' } }, required: ['pageId', 'text'] } } },
  { type: 'function', function: { name: 'press_key', description: 'Press a keyboard key or shortcut (e.g. "Enter", "ArrowDown").', parameters: { type: 'object', properties: { pageId: { type: 'number' }, key: { type: 'string' } }, required: ['pageId', 'key'] } } },
  { type: 'function', function: { name: 'fill_form', description: 'Fill multiple form elements at once using [{uid, value}].', parameters: { type: 'object', properties: { pageId: { type: 'number' }, elements: { type: 'array', items: { type: 'object', properties: { uid: { type: 'string' }, value: { type: 'string' } }, required: ['uid', 'value'] } } }, required: ['pageId', 'elements'] } } },
  { type: 'function', function: { name: 'click', description: 'Click an element by uid.', parameters: { type: 'object', properties: { pageId: { type: 'number' }, uid: { type: 'string' } }, required: ['pageId', 'uid'] } } },
  { type: 'function', function: { name: 'drag', description: 'Drag from_uid onto to_uid.', parameters: { type: 'object', properties: { pageId: { type: 'number' }, from_uid: { type: 'string' }, to_uid: { type: 'string' } }, required: ['pageId', 'from_uid', 'to_uid'] } } },
  { type: 'function', function: { name: 'wait_for', description: 'Wait for one of the given text strings to appear on the page.', parameters: { type: 'object', properties: { pageId: { type: 'number' }, text: { type: 'array', items: { type: 'string' } }, timeout: { type: 'number' } }, required: ['pageId', 'text'] } } },
  { type: 'function', function: { name: 'evaluate_script', description: 'Evaluate JS function string like "() => window.scrollTo(0, document.body.scrollHeight)" or "() => window.__CSP_RUNTIME__?.token".', parameters: { type: 'object', properties: { pageId: { type: 'number' }, function: { type: 'string' } }, required: ['pageId', 'function'] } } },
  { type: 'function', function: { name: 'upload_file', description: 'Upload local filePaths to a file input uid.', parameters: { type: 'object', properties: { pageId: { type: 'number' }, uid: { type: 'string' }, filePaths: { type: 'array', items: { type: 'string' } } }, required: ['pageId', 'uid', 'filePaths'] } } },
  { type: 'function', function: { name: 'handle_dialog', description: 'Accept or dismiss an open alert/confirm/prompt dialog.', parameters: { type: 'object', properties: { pageId: { type: 'number' }, action: { type: 'string', enum: ['accept', 'dismiss'] } }, required: ['pageId', 'action'] } } },
  { type: 'function', function: { name: 'list_pages', description: 'List open pages and their pageId.', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'select_page', description: 'Switch active focus to pageId.', parameters: { type: 'object', properties: { pageId: { type: 'number' } }, required: ['pageId'] } } },
];

async function callDeepSeek(messages) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  const t0 = performance.now();
  try {
    const resp = await fetch(`${LLM_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${LLM_API_KEY}` },
      body: JSON.stringify({ model: LLM_MODEL, messages, tools: CDP_AI_TOOLS, tool_choice: 'auto', temperature: 0 }),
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

function trimText(txt, maxChars = 6000) {
  const s = String(txt || '');
  return s.length <= maxChars ? s : s.slice(0, maxChars) + `... [truncated ${s.length - maxChars} chars]`;
}

async function runAiLevel(mcp, levelId, srv, run) {
  mcp.resetMetrics();
  const url = srv.levelUrl(levelId, run.runId);
  const exp = run.expected[levelId];
  const maxTurns = levelId === 'L1_long_form' ? 28 : 16;
  const t0 = performance.now();

  let pageId = null;
  let tmpUploadFile = null;
  const openedExtraPages = new Set();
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
      tmpUploadFile = path.resolve(`.tmp-cdp-ai-upload-${run.runId}.txt`);
      fs.writeFileSync(tmpUploadFile, `CDP AI challenge\nTOKEN=${exp.token}\n`, 'utf8');
    }
    const np = await mcp.callTool('new_page', { url, background: true }, { record: false });
    pageId = parseSelectedPageId(np.text);
    if (!np.ok || pageId == null) {
      stopReason = 'new_page_failed';
      return { levelId, passed: false, stop_reason: stopReason };
    }

    const extra = levelId === 'L8a_file_upload'
      ? `Upload "${tmpUploadFile}" to the file input uid via upload_file, then click Upload & Verify.`
      : 'Use take_snapshot to inspect pageId=' + pageId + ' and complete the challenge described on the page until PASS appears.';

    const messages = [
      { role: 'system', content: 'You are operating Chrome DevTools MCP tools. Always start with take_snapshot on the given pageId. For <select> comboboxes, pass the visible option text (e.g. "China", "High"). Do not bypass forms with fetch().' },
      { role: 'user', content: `You are on pageId=${pageId} (${levelId}). ${extra}` },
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
        if (name !== 'list_pages' && args.pageId == null) args.pageId = pageId;
        if (name === 'select_page' && args.pageId != null && args.pageId !== pageId) {
          openedExtraPages.add(args.pageId);
          pageId = args.pageId;
        }
        let toolOut;
        if (name === 'evaluate_script' && (levelId.startsWith('L3') || levelId === 'L8b_js_dialog' || /^L(9|10|11|12|13)_/.test(levelId)) && /\/api\/submit\/|\/api\/l11\/download|attachShadow/.test(String(args.function || ''))) {
          toolOut = JSON.stringify({ ok: false, error: 'Policy block: direct fetch()/shadow bypass forbidden.' });
        } else {
          const r = await mcp.callTool(name, args);
          // For L6, don't truncate out the middle where #2417 lives if small, or keep 12k? Wait: 6000 is fair token cap; wait L6 has 3000 items so snapshot is huge!
          toolOut = trimText(r.ok ? r.text : `ERROR: ${r.error}`, 8000);
        }
        messages.push({ role: 'tool', tool_call_id: tc.id, content: toolOut });
      }

      if (run.grades[levelId]?.passed) { stopReason = 'server_passed'; break; }
      if (turn === maxTurns) stopReason = 'max_turns';
    }
  } finally {
    if (tmpUploadFile) { try { fs.unlinkSync(tmpUploadFile); } catch {} }
    for (const eid of openedExtraPages) {
      await mcp.callTool('close_page', { pageId: eid }, { record: false }).catch(() => {});
    }
    if (pageId != null) {
      await mcp.callTool('close_page', { pageId }, { record: false }).catch(() => {});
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

async function main() {
  const mcpPkg = JSON.parse(fs.readFileSync('/Users/a1/.npm/_npx/15c61037b1978c83/node_modules/chrome-devtools-mcp/package.json', 'utf8'));
  const mcp = new StdioMcpClient(
    'node',
    [CDP_MCP_BIN, '--headless', '--isolated', '--allowUnrestrictedPaths'],
    { timeoutMs: 25000 }
  );
  await mcp.start();
  const srv = await startChallengeServer();
  const targetLevels = LEVELS.filter((l) => !FILTER || FILTER.has(l.id));
  const envBase = {
    date: new Date().toISOString(),
    tool: 'chrome-devtools-mcp',
    mcp_version: mcpPkg.version,
    chrome: chromeVersion(),
    node: process.version,
    os: `${os.type()} ${os.release()} ${os.arch()}`,
  };

  try {
    if (MODE === 'scripted' || MODE === 'both') {
      const perLevel = Object.fromEntries(targetLevels.map((l) => [l.id, []]));
      console.log(`Running Chrome DevTools MCP scripted (${targetLevels.length} levels x ${ROUNDS} rounds)`);
      for (let r = 1; r <= ROUNDS; r++) {
        const run = srv.createRun(`cdp_sc_r${r}`);
        console.log(`\n--- CDP MCP Scripted Round ${r}/${ROUNDS} ---`);
        for (const lvl of targetLevels) {
          const res = await runScriptedLevel(mcp, lvl.id, srv, run);
          perLevel[lvl.id].push(res);
          console.log(`  [${res.passed ? 'PASS' : 'FAIL'}] ${lvl.id.padEnd(24)} ${String(res.wall_ms).padStart(7)} ms | calls=${String(res.call_count).padStart(2)} | ${String(res.response_bytes).padStart(7)} B${res.passed ? '' : ' | ' + (res.server_error || res.notes?.[0] || '')}`);
        }
      }
      const lp = await mcp.callTool('list_pages', {}, { record: false });
      const openPages = lp.text.split('\n').filter((l) => /^\d+:/.test(l)).length;
      const levels = summarizeLevels(targetLevels, perLevel, false);
      const outPath = SCRIPTED_OUT;
      const payload = {
        env: { ...envBase, mode: 'scripted', rounds: ROUNDS },
        totals: {
          levels_tested: levels.length,
          levels_passed_all_rounds: levels.filter((s) => s.pass_count === s.rounds).length,
          levels_any_pass: levels.filter((s) => s.pass_count > 0).length,
        },
        cleanup_check: { open_pages_remaining: openPages },
        levels,
        raw_runs: perLevel,
      };
      fs.writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n');
      console.log(`Saved: ${outPath} (${payload.totals.levels_passed_all_rounds}/${levels.length} passed, openPages=${openPages})`);
    }

    if (MODE === 'ai' || MODE === 'both') {
      const perLevel = Object.fromEntries(targetLevels.map((l) => [l.id, []]));
      console.log(`\nRunning Chrome DevTools MCP AI-driven (${LLM_MODEL}, ${targetLevels.length} levels x ${AI_ROUNDS} rounds)`);
      for (let r = 1; r <= AI_ROUNDS; r++) {
        const run = srv.createRun(`cdp_ai_r${r}`);
        for (const lvl of targetLevels) {
          const res = await runAiLevel(mcp, lvl.id, srv, run);
          perLevel[lvl.id].push(res);
          console.log(`  [${res.passed ? 'PASS' : 'FAIL'}] ${lvl.id.padEnd(24)} ${String(res.wall_ms).padStart(7)} ms | turns=${String(res.llm_turns).padStart(2)} | calls=${String(res.call_count).padStart(2)} | tok=${String(res.total_tokens).padStart(6)}${res.passed ? '' : ' | ' + (res.server_error || res.llm_error || res.stop_reason)}`);
        }
      }
      const lp = await mcp.callTool('list_pages', {}, { record: false });
      const openPages = lp.text.split('\n').filter((l) => /^\d+:/.test(l)).length;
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
        cleanup_check: { open_pages_remaining: openPages },
        levels,
        raw_runs: perLevel,
      };
      fs.writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n');
      console.log(`Saved: ${outPath} (${payload.totals.levels_passed_all_rounds}/${levels.length} passed, tok=${payload.totals.sum_total_tokens_r1})`);
    }
  } finally {
    await mcp.close();
    await srv.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
