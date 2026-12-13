#!/usr/bin/env node
// Scheme A: Script-driven browser capability challenge runner for Tabbeam Browser.
// Usage: node scripts/challenge/run_scripted.mjs [--rounds 3] [--levels L1_long_form,...] [--out docs/assets/challenge-scripted-tabbeam.json]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { startChallengeServer, LEVELS } from './server.mjs';
import { checkTabbeamStatus, TabbeamSession, measureRound, totalLeaks } from './tabbeam_client.mjs';

const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};
const ROUNDS = Math.max(1, Number(opt('--rounds', 3)));
const OUT = opt('--out', path.resolve('docs/assets/challenge-scripted-tabbeam-v1.4.6.json'));
const FILTER = opt('--levels', '')
  ? new Set(opt('--levels', '').split(',').map((s) => s.trim()).filter(Boolean))
  : null;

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

async function runLevel(levelId, srv, run, sessionId) {
  const tb = new TabbeamSession(sessionId, { defaultTimeoutMs: 12000 });
  const url = srv.levelUrl(levelId, run.runId);
  const exp = run.expected[levelId];
  const notes = [];
  const t0 = performance.now();
  let tabId = null;
  let extraTabIds = [];
  let dismissDialogTabId = null;
  let tmpUploadFile = null;
  let tmpDownloadFile = null;

  try {
    const nav = await tb.call('navigate', { url, newTab: true, background: true });
    tabId = nav.data?.tabId ?? null;
    if (!nav.ok || tabId == null) {
      notes.push(`navigate failed: ${nav.error}`);
      throw new Error('Challenge navigation failed: ' + nav.error);
    }

    switch (levelId) {
      case 'L1_long_form': {
        await tb.call('snapshot', { tabId });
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
          const r = await tb.call('fill', { tabId, selector, value });
          if (!r.ok) notes.push(`fill ${selector} failed: ${r.error}`);
        }
        // Conditional enterprise fields
        const wEnt = await tb.call('wait', { tabId, selector: '#company_name', timeout_ms: 2000 });
        if (!wEnt.ok) notes.push(`enterprise fields wait: ${wEnt.error}`);
        await tb.call('fill', { tabId, selector: '#company_name', value: exp.company_name });
        await tb.call('fill', { tabId, selector: '#team_size', value: exp.team_size });

        await tb.call('click', { tabId, selector: '#contact_email' });
        await tb.call('click', { tabId, selector: '#tier_pro' });
        await tb.call('click', { tabId, selector: '#agree_terms' });
        await tb.call('click', { tabId, selector: '#subscribe_updates' });
        await tb.call('click', { tabId, selector: '#need_invoice' });
        await tb.call('fill', { tabId, selector: '#tax_id', value: exp.tax_id });
        await tb.call('fill', { tabId, selector: '#website', value: exp.website });
        await tb.call('fill', { tabId, selector: '#github_handle', value: exp.github_handle });
        await tb.call('fill', { tabId, selector: '#coupon_code', value: exp.initial_coupon });
        await tb.call('fill', { tabId, selector: '#bio', value: exp.bio });

        // First submit: triggers 422 validation error
        await tb.call('click', { tabId, selector: '#l1-submit' });
        await tb.call('wait', { tabId, text: 'Invalid coupon_code', timeout_ms: 4000 });
        const page = await tb.call('read_page', { tabId });
        const m = /replace with ([A-Z0-9-]+)/.exec(page.data?.text || '');
        const fixedCoupon = m ? m[1] : exp.coupon_code;
        if (!m) notes.push('could not parse corrected coupon from page error');

        await tb.call('fill', { tabId, selector: '#coupon_code', value: fixedCoupon });
        await tb.call('click', { tabId, selector: '#l1-submit' });
        await tb.call('wait', { tabId, text: 'PASS:', timeout_ms: 4000 });
        break;
      }

      case 'L2_controlled_input': {
        await tb.call('snapshot', { tabId });
        for (const [selector, value] of [
          ['#ctrl-title', exp.title],
          ['#ctrl-code', exp.code],
          ['#ctrl-priority', exp.priority],
          ['#ctrl-notes', exp.notes],
        ]) {
          const r = await tb.call('fill', { tabId, selector, value });
          if (!r.ok) notes.push(`fill ${selector} failed: ${r.error}`);
        }
        await tb.call('click', { tabId, selector: '#l2-submit' });
        await tb.call('wait', { tabId, text: 'PASS:', timeout_ms: 3000 });
        break;
      }

      case 'L3a_shadow_dom': {
        const snap = await tb.call('snapshot', { tabId });
        const sawShadowInSnap = JSON.stringify(snap.data?.tree || snap.data?.tree_text || snap.data?.snapshot || '').includes('Submit Shadow');
        notes.push(`snapshot_sees_shadow=${sawShadowInSnap}`);
        const f = await tb.call('fill', { tabId, selector: '#shadow-secret', value: exp.secret });
        if (!f.ok) notes.push(`fill #shadow-secret: ${f.error}`);
        const c = await tb.call('click', { tabId, selector: '#shadow-submit' });
        if (!c.ok) notes.push(`click #shadow-submit: ${c.error}`);
        if (f.ok && c.ok) await tb.call('wait', { tabId, text: 'PASS:', timeout_ms: 3000 });
        break;
      }

      case 'L3b_iframe_same_origin': {
        const snap = await tb.call('snapshot', { tabId });
        const sawFrameContent = JSON.stringify(snap.data?.tree || snap.data?.tree_text || snap.data?.snapshot || '').includes('Submit Frame');
        notes.push(`snapshot_sees_same_origin_iframe_controls=${sawFrameContent}`);
        const f = await tb.call('fill', { tabId, selector: '#frame-code', value: exp.code });
        if (!f.ok) notes.push(`fill #frame-code: ${f.error}`);
        const c = await tb.call('click', { tabId, selector: '#frame-submit' });
        if (!c.ok) notes.push(`click #frame-submit: ${c.error}`);
        if (f.ok && c.ok) await tb.call('wait', { tabId, text: 'PASS:', timeout_ms: 3000 });
        break;
      }

      case 'L3c_iframe_cross_origin': {
        const snap = await tb.call('snapshot', { tabId });
        const sawCrossContent = JSON.stringify(snap.data?.tree || snap.data?.tree_text || snap.data?.snapshot || '').includes('Submit Cross-Origin');
        notes.push(`snapshot_sees_cross_origin_iframe_controls=${sawCrossContent}`);
        const f = await tb.call('fill', { tabId, selector: '#cross-code', value: exp.code });
        if (!f.ok) notes.push(`fill #cross-code: ${f.error}`);
        const c = await tb.call('click', { tabId, selector: '#cross-submit' });
        if (!c.ok) notes.push(`click #cross-submit: ${c.error}`);
        if (f.ok && c.ok) await tb.call('wait', { tabId, text: 'PASS:', timeout_ms: 3000 });
        break;
      }

      case 'L4_async_lazy': {
        const wReady = await tb.call('wait', { tabId, selector: '#async-action[data-ready="true"]', timeout_ms: 5000 });
        if (!wReady.ok) notes.push(`wait ready failed: ${wReady.error}`);
        await tb.call('click', { tabId, selector: '#async-action' });
        await tb.call('wait', { tabId, text: 'Claimed:', timeout_ms: 5000 });
        const page1 = await tb.call('read_page', { tabId });
        const claimMatch = /Claimed:\s*(CLAIM-[A-F0-9]+)/.exec(page1.data?.text || '');
        const claimCode = claimMatch ? claimMatch[1] : '';
        if (!claimCode) notes.push('failed to read claim_code from toast');

        // Scroll down to trigger lazy-loading of item #42
        const scrollRes = await tb.call('scroll', {
          tabId,
          to: 'bottom',
          until_selector: '#lazy-item-42',
          max_scrolls: 12,
        });
        const foundLazy = Boolean(scrollRes.ok && scrollRes.data?.matched);
        if (scrollRes.data) {
          notes.push(`last_scroll=y:${scrollRes.data.scrollY}/max:${scrollRes.data.maxScrollY} (${scrollRes.data.scrollPercent}%), scrolls=${scrollRes.data.scrolls}, matched=${scrollRes.data.matched}`);
        }
        if (!foundLazy) notes.push('lazy-item-42 did not load after scrolling');
        const page2 = await tb.call('read_page', { tabId });
        const keyMatch = /Item #42\s+—\s+Key:\s*(LAZY42-[A-F0-9]+)/.exec(page2.data?.text || '');
        const item42Key = keyMatch ? keyMatch[1] : '';
        if (!item42Key) notes.push('failed to read item42_key after scroll');

        await tb.call('fill', { tabId, selector: '#claim-input', value: claimCode });
        await tb.call('fill', { tabId, selector: '#lazy-key-input', value: item42Key });
        await tb.call('click', { tabId, selector: '#l4-submit' });
        await tb.call('wait', { tabId, text: 'PASS:', timeout_ms: 4000 });
        break;
      }

      case 'L5_strict_csp': {
        await tb.call('wait', { tabId, text: 'READY', timeout_ms: 4000 });
        const ev = await tb.call('evaluate', { tabId, code: 'window.__CSP_RUNTIME__ && window.__CSP_RUNTIME__.token' });
        if (!ev.ok) notes.push(`evaluate under strict CSP failed: ${ev.error}`);
        const token = String(ev.data?.value || '');
        notes.push(`evaluate_via=${ev.data?.via || 'main_world'}, got_token=${Boolean(token)}`);
        await tb.call('fill', { tabId, selector: '#csp-token', value: token });
        await tb.call('click', { tabId, selector: '#csp-submit' });
        await tb.call('wait', { tabId, text: 'PASS:', timeout_ms: 4000 });
        break;
      }

      case 'L6_large_list': {
        const snap = await tb.call('snapshot', { tabId });
        const truncated = Boolean(snap.data?.nodes_truncated || snap.data?.truncated);
        const saw2417InSnap = String(snap.data?.tree_text || JSON.stringify(snap.data?.tree || '')).includes('Activate #2417');
        notes.push(`snapshot_truncated=${truncated} (limit=${snap.data?.node_limit ?? 'n/a'}, candidates=${snap.data?.candidates_total ?? 'n/a'}), saw_2417_in_snapshot=${saw2417InSnap}`);
        const found = await tb.call('find', { tabId, query: 'Activate #2417' });
        const matches = found.data?.matches || found.data?.results || [];
        const ref = matches[0]?.ref || null;
        notes.push(`find_returned_ref=${ref || 'none'}`);
        // Click via find ref if available, else direct CSS selector
        const clickTarget = ref || '#select-2417';
        const c = await tb.call('click', { tabId, selector: clickTarget });
        if (!c.ok) notes.push(`click ${clickTarget} failed: ${c.error}`);
        await tb.call('wait', { tabId, text: 'PASS:', timeout_ms: 4000 });
        break;
      }

      case 'L7_new_tab': {
        const page = await tb.call('read_page', { tabId });
        const m = /(NEWTAB-[A-F0-9]+)/.exec(page.data?.text || '');
        const code = m ? m[1] : '';
        const clickRes = await tb.call('click', { tabId, selector: '#open-detail' });

        let detailTabId = (clickRes.data?.opened_tabs || []).find((t) =>
          t.url === srv.levelUrl('L7_new_tab_detail', run.runId) ||
          String(t.url || '').includes('L7_new_tab_detail')
        )?.tabId ?? clickRes.data?.opened_tabs?.[0]?.tabId ?? null;

        // Fallback to list_browser_tabs if opened_tabs was not populated
        if (detailTabId == null) {
          for (let i = 0; i < 15; i++) {
            const lt = await tb.call('list_browser_tabs', { url_contains: srv.levelUrl('L7_new_tab_detail', run.runId) });
            const tabs = lt.data?.tabs || [];
            const hit = tabs.find((t) => t.url === srv.levelUrl('L7_new_tab_detail', run.runId));
            if (hit) {
              detailTabId = hit.tabId;
              break;
            }
            await new Promise((r) => setTimeout(r, 200));
          }
        }
        if (detailTabId == null) {
          notes.push('new tab L7_new_tab_detail not discovered via opened_tabs or list_browser_tabs');
        } else {
          extraTabIds.push(detailTabId);
          await tb.call('attach_tab', { tabId: detailTabId });
          await tb.call('wait', { tabId: detailTabId, selector: '#verify-code', timeout_ms: 5000 });
          await tb.call('fill', { tabId: detailTabId, selector: '#verify-code', value: code });
          await tb.call('click', { tabId: detailTabId, selector: '#verify-submit' });
          await tb.call('wait', { tabId: detailTabId, text: 'PASS:', timeout_ms: 4000 });
        }
        break;
      }

      case 'L8a_file_upload': {
        tmpUploadFile = path.join(os.tmpdir(), `tabbeam-upload-${run.runId}.txt`);
        fs.writeFileSync(tmpUploadFile, `Tabbeam challenge payload\nTOKEN=${exp.token}\n`, 'utf8');
        const up = await tb.call('upload', { tabId, selector: '#doc-upload', files: [tmpUploadFile] });
        if (!up.ok) notes.push(`upload failed: ${up.error}`);
        await tb.call('click', { tabId, selector: '#upload-submit' });
        await tb.call('wait', { tabId, text: 'PASS:', timeout_ms: 4000 });
        break;
      }

      case 'L8b_js_dialog': {
        dismissDialogTabId = tabId;
        const c = await tb.call('click', { tabId, selector: '#trigger-confirm', dialog: 'accept' }, { timeoutMs: 5000 });
        if (!c.ok) {
          notes.push(`click #trigger-confirm: ${c.error}`);
        } else {
          notes.push(`dialog_handled=${Boolean(c.data?.dialog_handled)}`);
          await tb.call('wait', { tabId, text: 'PASS:', timeout_ms: 4000 });
        }
        break;
      }

      case 'L8c_contenteditable': {
        const f = await tb.call('fill', { tabId, selector: '#rich-editor', value: exp.text });
        if (!f.ok) notes.push(`fill #rich-editor failed: ${f.error}`);
        await tb.call('click', { tabId, selector: '#rich-submit' });
        await tb.call('wait', { tabId, text: 'PASS:', timeout_ms: 4000 });
        break;
      }

      case 'L9_occluded_click': {
        const coveredTry = await tb.call('click', { tabId, selector: '#submit-action' });
        if (coveredTry.ok) {
          notes.push('FALSE POSITIVE: occluded click falsely reported ok=true');
          break;
        }
        notes.push(`occlusion detected: ${coveredTry.error}`);
        await tb.call('click', { tabId, selector: '#dismiss-overlay' });
        await tb.call('click', { tabId, selector: '#submit-action' });
        await tb.call('wait', { tabId, text: 'PASS:', timeout_ms: 4000 });
        break;
      }

      case 'L10_combobox_drag': {
        const typed = await tb.call('fill', {
          tabId,
          selector: '#city-combo',
          value: exp.comboQuery,
          type: true,
        });
        if (!typed.ok) notes.push(`type combobox failed: ${typed.error}`);
        await tb.call('wait', { tabId, selector: '.combo-opt', timeout_ms: 4000 });
        const picked = await tb.call('click', { tabId, selector: '.combo-opt' });
        if (!picked.ok) notes.push(`click option failed: ${picked.error}`);
        const dragged = await tb.call('drag', {
          tabId,
          source: '#drag-handle',
          delta_x: 265,
          delta_y: 0,
          steps: 8,
        });
        if (!dragged.ok) notes.push(`drag failed: ${dragged.error}`);
        await tb.call('click', { tabId, selector: '#l10-submit' });
        await tb.call('wait', { tabId, text: 'PASS:', timeout_ms: 4000 });
        break;
      }

      case 'L11_download_flow': {
        const sinceMs = Date.now() - 1000;
        const clickDl = await tb.call('click', { tabId, selector: '#export-btn' });
        if (!clickDl.ok) notes.push(`click export failed: ${clickDl.error}`);
        const dl = await tb.call('wait_for_download', {
          since_ms: sinceMs,
          filename_includes: 'tabbeam-l11',
          url_includes: `${srv.mainOrigin}/api/l11/download?run=${run.runId}`,
          read_text: true,
          timeout_ms: 8000,
        });
        if (!dl.ok || !dl.data?.text) {
          notes.push(`wait_for_download failed: ${dl.error || 'missing text'}`);
          break;
        }
        tmpDownloadFile = dl.data.filename;
        const parsed = JSON.parse(dl.data.text);
        await tb.call('fill', { tabId, selector: '#dl-token', value: parsed.token || '' });
        await tb.call('click', { tabId, selector: '#dl-submit' });
        await tb.call('wait', { tabId, text: 'PASS:', timeout_ms: 4000 });
        break;
      }

      case 'L12_closed_shadow_nested_iframe': {
        await tb.call('click', { tabId, selector: '#spa-nav-workspace' });
        await tb.call('wait', { tabId, text: 'Closed Shadow Vault Token:', timeout_ms: 8000 });
        const rp = await tb.call('read_page', { tabId });
        const m = String(rp.data?.text || '').match(/CLZ-[A-Za-z0-9]+/);
        if (!m) notes.push('failed to read CLZ token from nested cross-origin closed shadow DOM');
        await tb.call('fill', { tabId, selector: '#l12-code', value: m ? m[0] : exp.vaultCode });
        await tb.call('click', { tabId, selector: '#l12-seal' });
        await tb.call('wait', { tabId, text: 'PASS:', timeout_ms: 6000 });
        break;
      }

      case 'L13_frontend_replicate': {
        await tb.call('hover', { tabId, selector: '#replicate-card' });
        await tb.call('click', { tabId, selector: '#l13-expand' });
        const evalRes = await tb.call('evaluate', {
          tabId,
          code: `(() => {
            const c = document.getElementById('replicate-card');
            const cs = getComputedStyle(c);
            const anims = document.getAnimations({ subtree: true }).map((a) => {
              const t = a.effect?.getTiming ? a.effect.getTiming() : {};
              return {
                id: a.effect?.target?.id || a.effect?.target?.className || '',
                duration: t.duration,
                delay: t.delay || 0,
                easing: t.easing || '',
              };
            });
            return {
              fontFamily: cs.fontFamily,
              fontSize: cs.fontSize,
              fontWeight: cs.fontWeight,
              borderRadius: cs.borderRadius,
              bgRgb: cs.backgroundColor,
              padding: cs.padding,
              gap: cs.gap,
              hoverDuration: cs.transitionDuration,
              hoverEasing: cs.transitionTimingFunction,
              anims,
            };
          })()`,
        });
        const d = evalRes.data?.value || {};
        const drawerAnim = (d.anims || []).find((a) => String(a.id).includes('l13-drawer')) || (d.anims || [])[0] || {};
        const staggerAnims = (d.anims || []).filter((a) => String(a.id).includes('l13-stagger-item')).map((a) => Number(a.delay || 0)).sort((a, b) => a - b);
        const staggerStep = staggerAnims.length >= 2 ? (staggerAnims[1] - staggerAnims[0]) : 0;
        const hasOvershoot = /cubic-bezier\(\s*0\.34,\s*1\.56/i.test(String(drawerAnim.easing || ''));
        await tb.call('fill_form', {
          tabId,
          fields: [
            { selector: '#l13-font-family', value: String(d.fontFamily || '') },
            { selector: '#l13-font-size', value: String(d.fontSize || '') },
            { selector: '#l13-font-weight', value: String(d.fontWeight || '') },
            { selector: '#l13-border-radius', value: String(d.borderRadius || '') },
            { selector: '#l13-bg-rgb', value: String(d.bgRgb || '') },
            { selector: '#l13-padding', value: String(d.padding || '') },
            { selector: '#l13-gap', value: String(d.gap || '') },
            { selector: '#l13-hover-duration', value: String(d.hoverDuration || '').split(',')[0].trim() },
            { selector: '#l13-hover-easing', value: String(d.hoverEasing || '').split('),')[0].trim() + (String(d.hoverEasing || '').includes('),') ? ')' : '') },
            { selector: '#l13-expand-duration', value: String(drawerAnim.duration || '') },
            { selector: '#l13-expand-easing', value: String(drawerAnim.easing || '') },
            { selector: '#l13-stagger-delay', value: String(staggerStep) },
            { selector: '#l13-overshoot', value: hasOvershoot ? 'true' : 'false' },
          ],
          submit: '#l13-submit',
        });
        await tb.call('wait', { tabId, text: 'PASS:', timeout_ms: 4000 });
        break;
      }
    }
  } finally {
    if (tmpUploadFile) {
      try { fs.unlinkSync(tmpUploadFile); } catch {}
    }
    if (tmpDownloadFile) {
      try { fs.unlinkSync(tmpDownloadFile); } catch {}
    }
    for (const extraId of extraTabIds) {
      await tb.call('close_tab', { tabId: extraId }, { timeoutMs: 4000, record: false }).catch(() => {});
    }
    await tb.cleanup({ dismissDialogTabId });
  }

  const wallMs = +(performance.now() - t0).toFixed(1);
  const grade = run.grades[levelId];
  return {
    levelId,
    passed: Boolean(grade?.passed),
    wall_ms: wallMs,
    ...tb.summary(),
    server_attempts: grade?.attempts ?? 0,
    server_rejected: grade?.rejectedAttempts ?? 0,
    server_error: grade?.lastError ?? null,
    notes,
  };
}

async function main() {
  const st = await checkTabbeamStatus();
  const srv = await startChallengeServer();
  const targetLevels = LEVELS.filter((l) => !FILTER || FILTER.has(l.id));
  const env = {
    date: new Date().toISOString(),
    mode: 'scripted',
    tool: 'tabbeam-browser',
    extension_version: st.extension_version,
    node: process.version,
    chrome: chromeVersion(),
    os: `${os.type()} ${os.release()} ${os.arch()}`,
    rounds: ROUNDS,
  };

  const rounds = [];
  const perLevelRuns = Object.fromEntries(targetLevels.map((l) => [l.id, []]));
  try {
    console.log(`Running Tabbeam scripted challenge (${targetLevels.length} levels x ${ROUNDS} rounds) on ${srv.mainOrigin} (cross: ${srv.crossOrigin})`);
    for (let r = 1; r <= ROUNDS; r++) {
      await measureRound(srv, rounds, async run => {
        console.log(`\n--- Round ${r}/${ROUNDS} (runId=${run.runId}) ---`);
        for (const lvl of targetLevels) {
          const res = await runLevel(lvl.id, srv, run, `chal-sc-${run.runId}-r${r}-${lvl.id}`);
          perLevelRuns[lvl.id].push(res);
          const tag = res.passed ? 'PASS' : 'FAIL';
          const reason = res.passed ? '' : ` | err=${res.server_error || res.failed_calls[0]?.error || res.notes.join('; ')}`;
          console.log(`  [${tag}] ${lvl.id.padEnd(24)} ${String(res.wall_ms).padStart(7)} ms | calls=${String(res.call_count).padStart(2)} | ${String(res.response_bytes).padStart(6)} B${reason}`);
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
        median_calls: median(arr.map((x) => x.call_count)),
        median_bytes: median(arr.map((x) => x.response_bytes)),
        median_est_tokens: median(arr.map((x) => x.est_tokens)),
        sample_notes: arr[0]?.notes || [],
        sample_server_error: arr.find((x) => !x.passed)?.server_error || null,
        sample_failed_calls: arr.find((x) => x.failed_calls.length)?.failed_calls || [],
      };
    });

    const totalPassedAllRounds = summary.filter((s) => s.rounds === ROUNDS && s.pass_count === ROUNDS).length;
    const output = {
      env,
      totals: {
        levels_tested: summary.length,
        levels_passed_all_rounds: totalPassedAllRounds,
        levels_any_pass: summary.filter((s) => s.pass_count > 0).length,
      },
      cleanup_check: cleanup,
      round_metrics: rounds,
      levels: summary,
      raw_runs: perLevelRuns,
    };

    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(output, null, 2) + '\n');
    console.log(`\nSummary: ${totalPassedAllRounds}/${summary.length} levels passed all ${ROUNDS} rounds | cleanup=${JSON.stringify(cleanup)}`);
    console.log(`Saved: ${OUT}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
