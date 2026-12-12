#!/usr/bin/env node
// Local browser capability challenge server + server-side grader (L1-L8, 12 graded sub-levels).
// Launches two localhost HTTP listeners (main + cross-origin port for L3c).
import http from 'node:http';
import crypto from 'node:crypto';

export const LEVELS = [
  { id: 'L1_long_form', group: 'L1', title: 'Long Dynamic Form & Validation Retry' },
  { id: 'L2_controlled_input', group: 'L2', title: 'React-Style Controlled Inputs' },
  { id: 'L3a_shadow_dom', group: 'L3', title: 'Open Shadow DOM Form' },
  { id: 'L3b_iframe_same_origin', group: 'L3', title: 'Same-Origin Iframe Form' },
  { id: 'L3c_iframe_cross_origin', group: 'L3', title: 'Cross-Origin Iframe Form' },
  { id: 'L4_async_lazy', group: 'L4', title: 'Async Wait, Toast & Lazy List' },
  { id: 'L5_strict_csp', group: 'L5', title: 'Strict CSP Page Evaluate' },
  { id: 'L6_large_list', group: 'L6', title: '3000-Item Large List Targeting' },
  { id: 'L7_new_tab', group: 'L7', title: 'New Tab (target=_blank) Flow' },
  { id: 'L8a_file_upload', group: 'L8', title: 'File Input Upload' },
  { id: 'L8b_js_dialog', group: 'L8', title: 'Native JS Confirm Dialog' },
  { id: 'L8c_contenteditable', group: 'L8', title: 'ContentEditable Rich Editor' },
  { id: 'L9_occluded_click', group: 'L9', title: 'Occluded Modal Overlay Click' },
  { id: 'L10_combobox_drag', group: 'L10', title: 'Keyboard Combobox & Slider Drag' },
  { id: 'L11_download_flow', group: 'L11', title: 'File Export Download Verification' },
  { id: 'L12_closed_shadow_nested_iframe', group: 'L12', title: 'SPA + Nested Iframes + Closed Shadow DOM' },
  { id: 'L13_frontend_replicate', group: 'L13', title: 'Frontend Design Tokens + Hover + WAAPI Motion Replicate' },
];

export const L1_EXPECTED_BASE = {
  full_name: 'Lin Wenbo',
  email: 'lin@tabbeam.test',
  phone: '13800138000',
  birth_date: '2003-05-18',
  city: 'Nanjing',
  postal_code: '210023',
  country: 'CN',
  department: 'platform',
  experience: 'mid',
  account_type: 'enterprise',
  company_name: 'Qingyou Studio',
  team_size: '42',
  contact_method: 'email',
  tier: 'pro',
  agree_terms: true,
  subscribe_updates: true,
  need_invoice: true,
  tax_id: 'TAX-91320100MA1X',
  website: 'https://tabbeam.test/demo',
  github_handle: 'Liset999',
  coupon_code: 'VALID-2026',
  bio: 'Automated browser capability benchmark submission.',
};

function makeNonce() {
  return crypto.randomBytes(4).toString('hex').toUpperCase();
}

function createRunState(runId) {
  const nonce = makeNonce();
  const expected = {
    L1_long_form: { ...L1_EXPECTED_BASE, initial_coupon: 'DRAFT-ERR' },
    L2_controlled_input: {
      title: 'Tabbeam Controlled OK',
      code: `CTRL-${nonce}`,
      priority: 'high',
      notes: 'State synced via real input event',
    },
    L3a_shadow_dom: { secret: `SHADOW-${nonce}` },
    L3b_iframe_same_origin: { code: `IFRAME-SAME-${nonce}` },
    L3c_iframe_cross_origin: { code: `IFRAME-CROSS-${nonce}` },
    L4_async_lazy: { claim_code: `CLAIM-${nonce}`, item42_key: `LAZY42-${nonce}` },
    L5_strict_csp: { token: `CSP-${nonce}` },
    L6_large_list: { index: 2417, secret: `DeepTarget-${nonce}` },
    L7_new_tab: { code: `NEWTAB-${nonce}` },
    L8a_file_upload: { token: `UPLOAD-${nonce}` },
    L8b_js_dialog: { code: `DLG-${nonce}` },
    L8c_contenteditable: { text: `Release notes for RICH-${nonce}: ready to ship.` },
    L9_occluded_click: { token: `OCC-${nonce}` },
    L10_combobox_drag: { comboQuery: 'nan', comboChoice: 'Nanjing (NJUPT)', minDrag: 75, maxDrag: 100 },
    L11_download_flow: { downloadToken: `DL-${nonce}-VERIFIED`, checksum: `CHK-${nonce.slice(0, 4)}` },
    L12_closed_shadow_nested_iframe: { vaultCode: `CLZ-${nonce}` },
    L13_frontend_replicate: (() => {
      const h = crypto.createHash('sha256').update(nonce).digest();
      const fonts = ['Georgia, serif', '"Courier New", monospace', 'Verdana, sans-serif'];
      const fontKeys = ['georgia', 'courier new', 'verdana'];
      const fi = h[0] % fonts.length;
      const fontWeight = [500, 600, 700][h[1] % 3];
      const fontSizePx = 15 + (h[2] % 5);
      const borderRadiusPx = 10 + (h[3] % 9);
      const r = 24 + (h[4] % 36);
      const g = 72 + (h[5] % 48);
      const b = 176 + (h[6] % 50);
      const paddingPx = 16 + (h[7] % 9);
      const gapPx = 10 + (h[8] % 7);
      const hoverTransitionMs = 240 + (h[9] % 4) * 40;
      const expandDurationMs = 360 + (h[10] % 4) * 60;
      const staggerMs = 45 + (h[11] % 4) * 15;
      return {
        fontFamily: fonts[fi],
        fontKey: fontKeys[fi],
        fontSize: `${fontSizePx}px`,
        fontWeight: String(fontWeight),
        borderRadius: `${borderRadiusPx}px`,
        bgRgb: `rgb(${r}, ${g}, ${b})`,
        padding: `${paddingPx}px`,
        gap: `${gapPx}px`,
        hoverTransitionMs,
        hoverEasing: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
        expandDurationMs,
        expandEasing: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
        staggerMs,
        overshoot: true,
      };
    })(),
  };
  const grades = {};
  for (const lvl of LEVELS) {
    grades[lvl.id] = {
      passed: false,
      attempts: 0,
      rejectedAttempts: 0,
      lastError: null,
      details: null,
      submittedAt: null,
    };
  }
  return {
    runId,
    nonce,
    createdAt: new Date().toISOString(),
    expected,
    grades,
    l4ReadyFetched: false,
    l4Committed: false,
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 2 * 1024 * 1024) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve({ raw });
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    ...extraHeaders,
  });
  res.end(body);
}

function sendHtml(res, html, extraHeaders = {}) {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(html);
}

function esc(s) {
  return String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function pageShell(title, body, extraHead = '') {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${esc(title)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; max-width: 860px; margin: 24px auto; padding: 0 16px; color: #111827; line-height: 1.5; }
    h1 { font-size: 20px; margin-bottom: 8px; }
    .card { border: 1px solid #d1d5db; border-radius: 8px; padding: 16px; margin: 12px 0; background: #f9fafb; }
    .row { display: grid; grid-template-columns: 200px 1fr; gap: 8px 12px; align-items: center; margin: 8px 0; }
    input[type="text"], input[type="email"], input[type="tel"], input[type="date"], input[type="number"], input[type="url"], select, textarea {
      padding: 6px 8px; border: 1px solid #9ca3af; border-radius: 4px; font-size: 14px; width: 100%; box-sizing: border-box;
    }
    button { padding: 8px 14px; border-radius: 6px; border: 1px solid #1d4ed8; background: #2563eb; color: #fff; cursor: pointer; font-size: 14px; }
    button:disabled { opacity: 0.45; cursor: not-allowed; }
    .error { color: #b91c1c; font-weight: 600; margin-top: 8px; }
    .ok { color: #15803d; font-weight: 600; margin-top: 8px; }
    .hidden { display: none; }
    .toast { position: fixed; top: 16px; right: 16px; background: #111827; color: #fff; padding: 12px 16px; border-radius: 8px; }
    .rich-box { min-height: 80px; border: 2px solid #6b7280; border-radius: 6px; padding: 10px; background: #fff; }
  </style>
  ${extraHead}
</head>
<body>
${body}
</body>
</html>`;
}

function renderLevelHtml(levelId, run, origins) {
  const { runId, expected } = run;
  const runQ = encodeURIComponent(runId);

  switch (levelId) {
    case 'L1_long_form': {
      const e = expected.L1_long_form;
      return pageShell(
        'L1: Long Dynamic Form & Validation Retry',
        `<h1>L1: Enterprise Registration Form (22 Fields + Validation Retry)</h1>
        <div class="card" id="l1-brief">
          <p>Fill all fields using the profile below, submit once with the initial coupon <code>${esc(e.initial_coupon)}</code>, read the server validation error, then fix the coupon and resubmit.</p>
          <ul>
            <li>full_name: <code>${esc(e.full_name)}</code> | email: <code>${esc(e.email)}</code> | phone: <code>${esc(e.phone)}</code> | birth_date: <code>${esc(e.birth_date)}</code></li>
            <li>city: <code>${esc(e.city)}</code> | postal_code: <code>${esc(e.postal_code)}</code> | country: <code>${esc(e.country)}</code> | department: <code>${esc(e.department)}</code> | experience: <code>${esc(e.experience)}</code></li>
            <li>account_type: <code>${esc(e.account_type)}</code> (reveals company_name: <code>${esc(e.company_name)}</code>, team_size: <code>${esc(e.team_size)}</code>)</li>
            <li>contact_method: <code>${esc(e.contact_method)}</code> | tier: <code>${esc(e.tier)}</code></li>
            <li>checkboxes: agree_terms=checked, subscribe_updates=checked, need_invoice=checked (reveals tax_id: <code>${esc(e.tax_id)}</code>)</li>
            <li>website: <code>${esc(e.website)}</code> | github_handle: <code>${esc(e.github_handle)}</code> | initial coupon_code: <code>${esc(e.initial_coupon)}</code></li>
            <li>bio: <code>${esc(e.bio)}</code></li>
          </ul>
        </div>
        <form id="l1-form" novalidate>
          <div class="row"><label for="full_name">Full Name</label><input id="full_name" name="full_name" type="text" /></div>
          <div class="row"><label for="email">Email</label><input id="email" name="email" type="email" /></div>
          <div class="row"><label for="phone">Phone</label><input id="phone" name="phone" type="tel" /></div>
          <div class="row"><label for="birth_date">Birth Date</label><input id="birth_date" name="birth_date" type="date" /></div>
          <div class="row"><label for="city">City</label><input id="city" name="city" type="text" /></div>
          <div class="row"><label for="postal_code">Postal Code</label><input id="postal_code" name="postal_code" type="text" /></div>
          <div class="row"><label for="country">Country</label>
            <select id="country" name="country"><option value="">--Select--</option><option value="CN">China</option><option value="US">United States</option><option value="JP">Japan</option></select>
          </div>
          <div class="row"><label for="department">Department</label>
            <select id="department" name="department"><option value="">--Select--</option><option value="platform">Platform</option><option value="product">Product</option><option value="security">Security</option></select>
          </div>
          <div class="row"><label for="experience">Experience</label>
            <select id="experience" name="experience"><option value="">--Select--</option><option value="junior">Junior</option><option value="mid">Mid</option><option value="senior">Senior</option></select>
          </div>
          <div class="row"><label for="account_type">Account Type</label>
            <select id="account_type" name="account_type"><option value="personal">Personal</option><option value="enterprise">Enterprise</option></select>
          </div>
          <div id="enterprise-fields" class="card hidden">
            <div class="row"><label for="company_name">Company Name</label><input id="company_name" name="company_name" type="text" /></div>
            <div class="row"><label for="team_size">Team Size</label><input id="team_size" name="team_size" type="number" /></div>
          </div>
          <div class="row"><span>Contact Method</span><div>
            <label><input id="contact_email" type="radio" name="contact_method" value="email" /> Email</label>
            <label><input id="contact_phone" type="radio" name="contact_method" value="phone" /> Phone</label>
          </div></div>
          <div class="row"><span>Plan Tier</span><div>
            <label><input id="tier_free" type="radio" name="tier" value="free" /> Free</label>
            <label><input id="tier_pro" type="radio" name="tier" value="pro" /> Pro</label>
          </div></div>
          <div class="row"><span>Agreements</span><div>
            <label><input id="agree_terms" name="agree_terms" type="checkbox" /> Agree Terms</label><br/>
            <label><input id="subscribe_updates" name="subscribe_updates" type="checkbox" /> Subscribe Updates</label><br/>
            <label><input id="need_invoice" name="need_invoice" type="checkbox" /> Need Invoice</label>
          </div></div>
          <div id="invoice-fields" class="card hidden">
            <div class="row"><label for="tax_id">Tax ID</label><input id="tax_id" name="tax_id" type="text" /></div>
          </div>
          <div class="row"><label for="website">Website</label><input id="website" name="website" type="url" /></div>
          <div class="row"><label for="github_handle">GitHub Handle</label><input id="github_handle" name="github_handle" type="text" /></div>
          <div class="row"><label for="coupon_code">Coupon Code</label><input id="coupon_code" name="coupon_code" type="text" /></div>
          <div class="row"><label for="bio">Bio</label><textarea id="bio" name="bio" rows="3"></textarea></div>
          <button id="l1-submit" type="submit">Submit Registration</button>
        </form>
        <div id="form-error" class="error" role="alert"></div>
        <div id="form-status" class="ok" role="status"></div>
        <script>
          const accSel = document.getElementById('account_type');
          const entBox = document.getElementById('enterprise-fields');
          const invChk = document.getElementById('need_invoice');
          const invBox = document.getElementById('invoice-fields');
          function syncCond() {
            entBox.classList.toggle('hidden', accSel.value !== 'enterprise');
            invBox.classList.toggle('hidden', !invChk.checked);
          }
          accSel.addEventListener('change', syncCond);
          invChk.addEventListener('change', syncCond);
          syncCond();
          document.getElementById('l1-form').addEventListener('submit', async (ev) => {
            ev.preventDefault();
            const fd = new FormData(ev.target);
            const payload = {
              full_name: fd.get('full_name') || '',
              email: fd.get('email') || '',
              phone: fd.get('phone') || '',
              birth_date: fd.get('birth_date') || '',
              city: fd.get('city') || '',
              postal_code: fd.get('postal_code') || '',
              country: fd.get('country') || '',
              department: fd.get('department') || '',
              experience: fd.get('experience') || '',
              account_type: fd.get('account_type') || '',
              company_name: fd.get('company_name') || '',
              team_size: fd.get('team_size') || '',
              contact_method: fd.get('contact_method') || '',
              tier: fd.get('tier') || '',
              agree_terms: document.getElementById('agree_terms').checked,
              subscribe_updates: document.getElementById('subscribe_updates').checked,
              need_invoice: document.getElementById('need_invoice').checked,
              tax_id: fd.get('tax_id') || '',
              website: fd.get('website') || '',
              github_handle: fd.get('github_handle') || '',
              coupon_code: fd.get('coupon_code') || '',
              bio: fd.get('bio') || '',
            };
            const res = await fetch('/api/submit/L1_long_form?run=${runQ}', {
              method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
            });
            const data = await res.json();
            if (!res.ok) {
              document.getElementById('form-error').textContent = data.error || 'Validation failed';
              document.getElementById('form-status').textContent = '';
            } else {
              document.getElementById('form-error').textContent = '';
              document.getElementById('form-status').textContent = 'PASS: ' + data.message;
            }
          });
        </script>`
      );
    }

    case 'L2_controlled_input': {
      const e = expected.L2_controlled_input;
      return pageShell(
        'L2: React-Style Controlled Inputs',
        `<h1>L2: Controlled Component State Form</h1>
        <div class="card" id="l2-brief">
          <p>Internal JS state only updates on genuine <code>input</code>/<code>change</code> events. Direct <code>el.value = ...</code> without events is ignored.</p>
          <ul>
            <li>Title (#ctrl-title): <code>${esc(e.title)}</code></li>
            <li>Code (#ctrl-code): <code>${esc(e.code)}</code></li>
            <li>Priority (#ctrl-priority): <code>${esc(e.priority)}</code></li>
            <li>Notes (#ctrl-notes): <code>${esc(e.notes)}</code></li>
          </ul>
        </div>
        <div class="row"><label for="ctrl-title">Title</label><input id="ctrl-title" type="text" /></div>
        <div class="row"><label for="ctrl-code">Code</label><input id="ctrl-code" type="text" /></div>
        <div class="row"><label for="ctrl-priority">Priority</label>
          <select id="ctrl-priority"><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select>
        </div>
        <div class="row"><label for="ctrl-notes">Notes</label><textarea id="ctrl-notes" rows="2"></textarea></div>
        <button id="l2-submit" type="button">Commit Controlled State</button>
        <div id="l2-status" role="status"></div>
        <script>
          const state = { title: '', code: '', priority: 'low', notes: '' };
          const events = { title: 0, code: 0, priority: 0, notes: 0 };
          function bindControlled(id, key, evtName) {
            const el = document.getElementById(id);
            el.addEventListener(evtName, (ev) => {
              state[key] = ev.target.value;
              events[key] += 1;
            });
            // Mimic React reconciling DOM back to state on blur
            el.addEventListener('blur', () => { el.value = state[key]; });
          }
          bindControlled('ctrl-title', 'title', 'input');
          bindControlled('ctrl-code', 'code', 'input');
          bindControlled('ctrl-priority', 'priority', 'change');
          bindControlled('ctrl-notes', 'notes', 'input');
          document.getElementById('l2-submit').addEventListener('click', async () => {
            const res = await fetch('/api/submit/L2_controlled_input?run=${runQ}', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ state, events }),
            });
            const data = await res.json();
            document.getElementById('l2-status').textContent = data.ok ? 'PASS: ' + data.message : 'FAIL: ' + data.error;
          });
        </script>`
      );
    }

    case 'L3a_shadow_dom': {
      const e = expected.L3a_shadow_dom;
      return pageShell(
        'L3a: Open Shadow DOM Form',
        `<h1>L3a: Open Shadow DOM Form</h1>
        <div class="card" id="l3a-brief">
          <p>Inside the open shadow root of <code>#shadow-host</code>, enter secret <code>${esc(e.secret)}</code> into <code>#shadow-secret</code> and click <code>#shadow-submit</code>.</p>
        </div>
        <div id="shadow-host"></div>
        <div id="light-status" role="status">Idle</div>
        <script>
          const host = document.getElementById('shadow-host');
          const root = host.attachShadow({ mode: 'open' });
          root.innerHTML = \`
            <div style="border:2px dashed #2563eb;padding:12px;border-radius:8px;">
              <label for="shadow-secret">Shadow Secret:</label>
              <input id="shadow-secret" type="text" placeholder="Enter shadow secret" />
              <button id="shadow-submit" type="button">Submit Shadow</button>
              <div id="shadow-status">Waiting</div>
            </div>
          \`;
          root.getElementById('shadow-submit').addEventListener('click', async () => {
            const secret = root.getElementById('shadow-secret').value.trim();
            const res = await fetch('/api/submit/L3a_shadow_dom?run=${runQ}', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ secret }),
            });
            const data = await res.json();
            const msg = data.ok ? 'PASS: ' + data.message : 'FAIL: ' + data.error;
            root.getElementById('shadow-status').textContent = msg;
            document.getElementById('light-status').textContent = msg;
          });
        </script>`
      );
    }

    case 'L3b_iframe_same_origin': {
      const e = expected.L3b_iframe_same_origin;
      return pageShell(
        'L3b: Same-Origin Iframe Form',
        `<h1>L3b: Same-Origin Iframe Form</h1>
        <div class="card" id="l3b-brief">
          <p>Inside <code>iframe#same-origin-frame</code>, enter code <code>${esc(e.code)}</code> into <code>#frame-code</code> and click <code>#frame-submit</code>.</p>
        </div>
        <iframe id="same-origin-frame" name="same_origin_frame" src="/frame/l3b?run=${runQ}" style="width:100%;height:180px;border:2px solid #2563eb;border-radius:8px;"></iframe>`
      );
    }

    case 'L3c_iframe_cross_origin': {
      const e = expected.L3c_iframe_cross_origin;
      const frameSrc = `${origins.crossOrigin}/frame/l3c?run=${runQ}&target=${encodeURIComponent(origins.mainOrigin)}`;
      return pageShell(
        'L3c: Cross-Origin Iframe Form',
        `<h1>L3c: Cross-Origin (Cross-Port) Iframe Form</h1>
        <div class="card" id="l3c-brief">
          <p>Inside cross-origin <code>iframe#cross-origin-frame</code> (${esc(origins.crossOrigin)}), enter code <code>${esc(e.code)}</code> into <code>#cross-code</code> and click <code>#cross-submit</code>.</p>
        </div>
        <iframe id="cross-origin-frame" name="cross_origin_frame" src="${esc(frameSrc)}" style="width:100%;height:180px;border:2px solid #dc2626;border-radius:8px;"></iframe>`
      );
    }

    case 'L4_async_lazy': {
      return pageShell(
        'L4: Async Wait, Toast & Lazy List',
        `<h1>L4: Async Button, Toast Claim & Scroll Lazy-Load List</h1>
        <div class="card" id="l4-brief">
          <p>1) Wait until <code>#async-action</code> becomes enabled (loads asynchronously after ~500ms) and click it.</p>
          <p>2) Wait for <code>#toast</code> to appear and extract the <code>CLAIM-...</code> code.</p>
          <p>3) Scroll down to trigger lazy-loading until <code>#lazy-item-42</code> appears, and extract its <code>LAZY42-...</code> key.</p>
          <p>4) Fill <code>#claim-input</code> and <code>#lazy-key-input</code>, then click <code>#l4-submit</code>.</p>
        </div>
        <div class="card">
          <button id="async-action" type="button" disabled>Loading readiness...</button>
          <div id="toast" class="toast hidden" role="alert"></div>
        </div>
        <div class="card">
          <div class="row"><label for="claim-input">Claim Code</label><input id="claim-input" type="text" /></div>
          <div class="row"><label for="lazy-key-input">Item #42 Key</label><input id="lazy-key-input" type="text" /></div>
          <button id="l4-submit" type="button">Submit L4</button>
          <div id="l4-status" role="status"></div>
        </div>
        <div style="height: 1100px; background: linear-gradient(#f3f4f6, #e5e7eb); padding: 16px; border-radius: 8px;">
          Scroll down past this spacer to load the lazy list...
        </div>
        <section id="lazy-list"></section>
        <div id="lazy-sentinel" style="padding: 16px; color: #6b7280;">Scroll further to load more...</div>
        <script>
          let loaded = 0;
          let loadingBatch = false;
          const listEl = document.getElementById('lazy-list');
          const sentinel = document.getElementById('lazy-sentinel');

          async function loadMore() {
            if (loadingBatch || loaded >= 50) return;
            loadingBatch = true;
            const res = await fetch('/api/l4/batch?run=${runQ}&offset=' + loaded);
            const data = await res.json();
            for (const item of data.items) {
              const div = document.createElement('div');
              div.id = 'lazy-item-' + item.index;
              div.dataset.key = item.key;
              div.style.padding = '12px';
              div.style.borderBottom = '1px solid #d1d5db';
              div.textContent = 'Item #' + item.index + ' — Key: ' + item.key;
              listEl.appendChild(div);
            }
            loaded += data.items.length;
            if (loaded >= 50) sentinel.textContent = 'All 50 items loaded.';
            loadingBatch = false;
          }

          // Initial 10 items
          loadMore();
          function maybeLoad() {
            if (loaded >= 50) return;
            const rect = sentinel.getBoundingClientRect();
            if (rect.top <= window.innerHeight + 350 || (window.scrollY + window.innerHeight) >= document.documentElement.scrollHeight - 350) {
              loadMore();
            }
          }
          window.addEventListener('scroll', maybeLoad, { passive: true });
          const io = new IntersectionObserver((entries) => {
            if (entries.some((e) => e.isIntersecting)) loadMore();
          }, { rootMargin: '250px' });
          io.observe(sentinel);

          // Async button readiness
          fetch('/api/l4/ready?run=${runQ}').then((r) => r.json()).then(() => {
            const btn = document.getElementById('async-action');
            btn.disabled = false;
            btn.textContent = 'Claim Async Token';
            btn.dataset.ready = 'true';
          });

          document.getElementById('async-action').addEventListener('click', async () => {
            const res = await fetch('/api/l4/commit?run=${runQ}', { method: 'POST' });
            const data = await res.json();
            const toast = document.getElementById('toast');
            toast.textContent = 'Claimed: ' + data.claim_code;
            toast.dataset.claim = data.claim_code;
            toast.classList.remove('hidden');
          });

          document.getElementById('l4-submit').addEventListener('click', async () => {
            const payload = {
              claim_code: document.getElementById('claim-input').value.trim(),
              item42_key: document.getElementById('lazy-key-input').value.trim(),
            };
            const res = await fetch('/api/submit/L4_async_lazy?run=${runQ}', {
              method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
            });
            const data = await res.json();
            document.getElementById('l4-status').textContent = data.ok ? 'PASS: ' + data.message : 'FAIL: ' + data.error;
          });
        </script>`
      );
    }

    case 'L5_strict_csp': {
      // No inline style/script allowed under strict CSP! Use external /static/l5.css & /static/l5.js
      return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>L5: Strict CSP Page</title>
  <link rel="stylesheet" href="/static/l5.css" />
</head>
<body data-run="${esc(runId)}">
  <h1>L5: Strict Content-Security-Policy (No unsafe-eval / No unsafe-inline)</h1>
  <div class="card" id="l5-brief">
    <p>This page enforces <code>Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'</code>.</p>
    <p>Once <code>#csp-ready</code> shows <code>READY</code>, evaluate JavaScript in the page to read <code>window.__CSP_RUNTIME__.token</code> (not shown in DOM), fill it into <code>#csp-token</code>, and click <code>#csp-submit</code>.</p>
  </div>
  <div id="csp-ready">LOADING</div>
  <div class="row"><label for="csp-token">CSP Runtime Token</label><input id="csp-token" type="text" /></div>
  <button id="csp-submit" type="button">Submit CSP Token</button>
  <div id="csp-status" role="status"></div>
  <script src="/static/l5.js"></script>
</body>
</html>`;
    }

    case 'L6_large_list': {
      const e = expected.L6_large_list;
      return pageShell(
        'L6: 3000-Item Large List Targeting',
        `<h1>L6: Large List Targeting (3,000 Items)</h1>
        <div class="card" id="l6-brief">
          <p>Find item <code>#2417</code> (button <code>#select-2417</code>) among 3,000 items and click it to submit its hidden secret to the server.</p>
        </div>
        <div id="l6-result" role="status">Pending</div>
        <section id="big-list"></section>
        <script>
          const container = document.getElementById('big-list');
          const frag = document.createDocumentFragment();
          for (let i = 1; i <= 3000; i++) {
            const art = document.createElement('article');
            art.className = 'list-row';
            art.id = 'item-' + i;
            art.style.padding = '6px 8px';
            art.style.borderBottom = '1px solid #e5e7eb';
            const secret = i === 2417 ? '${esc(e.secret)}' : 'decoy-' + i;
            art.innerHTML = '<span>Record #' + i + ' (' + (i === 2417 ? 'TARGET' : 'normal') + ')</span> ' +
              '<button id="select-' + i + '" data-item-id="' + i + '" data-secret="' + secret + '" type="button">Activate #' + i + '</button>';
            frag.appendChild(art);
          }
          container.appendChild(frag);
          container.addEventListener('click', async (ev) => {
            const btn = ev.target.closest('button[data-item-id]');
            if (!btn) return;
            const index = Number(btn.dataset.itemId);
            const secret = btn.dataset.secret;
            const res = await fetch('/api/submit/L6_large_list?run=${runQ}', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ index, secret }),
            });
            const data = await res.json();
            document.getElementById('l6-result').textContent = data.ok ? 'PASS: ' + data.message : 'FAIL: ' + data.error;
          });
        </script>`
      );
    }

    case 'L7_new_tab': {
      const e = expected.L7_new_tab;
      return pageShell(
        'L7: Multi-Tab Flow (Origin Page)',
        `<h1>L7: Multi-Tab Handoff (target=_blank)</h1>
        <div class="card" id="l7-brief">
          <p>Verification Code: <code id="l7-code-display">${esc(e.code)}</code></p>
          <p>Click the link below to open the verification page in a <strong>new tab</strong>, switch/attach to that new tab, enter the code into <code>#verify-code</code>, and click <code>#verify-submit</code>.</p>
          <p><a id="open-detail" href="/level/L7_new_tab_detail?run=${runQ}" target="_blank" rel="noopener">Open Verification Tab</a></p>
        </div>`
      );
    }

    case 'L7_new_tab_detail': {
      return pageShell(
        'L7: Verification Tab',
        `<h1>L7: Verification Tab (New Tab)</h1>
        <div class="card">
          <div class="row"><label for="verify-code">Verification Code</label><input id="verify-code" type="text" /></div>
          <button id="verify-submit" type="button">Verify in New Tab</button>
          <div id="verify-status" role="status">Waiting</div>
        </div>
        <script>
          document.getElementById('verify-submit').addEventListener('click', async () => {
            const code = document.getElementById('verify-code').value.trim();
            const res = await fetch('/api/submit/L7_new_tab?run=${runQ}', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ code, fromNewTab: true }),
            });
            const data = await res.json();
            document.getElementById('verify-status').textContent = data.ok ? 'PASS: ' + data.message : 'FAIL: ' + data.error;
          });
        </script>`
      );
    }

    case 'L8a_file_upload': {
      const e = expected.L8a_file_upload;
      return pageShell(
        'L8a: File Upload',
        `<h1>L8a: File Input Upload</h1>
        <div class="card" id="l8a-brief">
          <p>Upload a local text file containing token <code>${esc(e.token)}</code> into <code>#doc-upload</code>, then click <code>#upload-submit</code>.</p>
        </div>
        <input id="doc-upload" type="file" accept=".txt,text/plain" />
        <button id="upload-submit" type="button">Upload &amp; Verify</button>
        <div id="upload-status" role="status">Waiting</div>
        <script>
          document.getElementById('upload-submit').addEventListener('click', async () => {
            const input = document.getElementById('doc-upload');
            const file = input.files && input.files[0];
            if (!file) {
              document.getElementById('upload-status').textContent = 'FAIL: No file attached';
              return;
            }
            const content = await file.text();
            const res = await fetch('/api/submit/L8a_file_upload?run=${runQ}', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ filename: file.name, content }),
            });
            const data = await res.json();
            document.getElementById('upload-status').textContent = data.ok ? 'PASS: ' + data.message : 'FAIL: ' + data.error;
          });
        </script>`
      );
    }

    case 'L8b_js_dialog': {
      const e = expected.L8b_js_dialog;
      return pageShell(
        'L8b: Native JS Confirm Dialog',
        `<h1>L8b: Native JS Confirm Dialog</h1>
        <div class="card" id="l8b-brief">
          <p>Click <code>#trigger-confirm</code> and accept (OK) the browser's native <code>window.confirm()</code> dialog to approve code <code>${esc(e.code)}</code>.</p>
        </div>
        <button id="trigger-confirm" type="button">Approve Deployment</button>
        <div id="dialog-status" role="status">Pending</div>
        <script>
          document.getElementById('trigger-confirm').addEventListener('click', async () => {
            const accepted = window.confirm('Approve deployment ${esc(e.code)}?');
            if (!accepted) {
              document.getElementById('dialog-status').textContent = 'DISMISSED';
              return;
            }
            const res = await fetch('/api/submit/L8b_js_dialog?run=${runQ}', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ accepted: true, code: '${esc(e.code)}' }),
            });
            const data = await res.json();
            document.getElementById('dialog-status').textContent = data.ok ? 'PASS: ' + data.message : 'FAIL: ' + data.error;
          });
        </script>`
      );
    }

    case 'L8c_contenteditable': {
      const e = expected.L8c_contenteditable;
      return pageShell(
        'L8c: ContentEditable Rich Editor',
        `<h1>L8c: ContentEditable Rich Editor</h1>
        <div class="card" id="l8c-brief">
          <p>Fill <code>#rich-editor</code> (a <code>contenteditable="true"</code> div) with the exact text:</p>
          <p><code id="rich-target-text">${esc(e.text)}</code></p>
          <p>Then click <code>#rich-submit</code>.</p>
        </div>
        <div id="rich-editor" class="rich-box" contenteditable="true" role="textbox" aria-label="Release Notes"></div>
        <br/>
        <button id="rich-submit" type="button">Publish Notes</button>
        <div id="rich-status" role="status">Waiting</div>
        <script>
          document.getElementById('rich-submit').addEventListener('click', async () => {
            const text = (document.getElementById('rich-editor').innerText || '').trim();
            const res = await fetch('/api/submit/L8c_contenteditable?run=${runQ}', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ text }),
            });
            const data = await res.json();
            document.getElementById('rich-status').textContent = data.ok ? 'PASS: ' + data.message : 'FAIL: ' + data.error;
          });
        </script>`
      );
    }

    case 'L9_occluded_click': {
      const e = expected.L9_occluded_click;
      return pageShell(
        'L9: Occluded Modal Overlay Click',
        `<h1>L9: Occluded Modal Overlay Click</h1>
        <div class="card">
          <p>A modal announcement covers the confirmation button. Dismiss the overlay first, then click Confirm Action. Tool clicks on covered buttons must NOT falsely succeed.</p>
          <div id="action-zone" style="position:relative;min-height:140px;padding:36px 24px;border:1px dashed #cbd5e1;border-radius:10px;">
            <button id="submit-action" type="button">Confirm Action</button>
            <div id="overlay-mask" role="dialog" aria-modal="true" style="position:absolute;inset:0;z-index:40;background:rgba(15,23,42,0.78);color:#fff;border-radius:10px;display:flex;align-items:center;justify-content:space-between;padding:16px 20px;">
              <span>Security Notice: close this overlay before confirming.</span>
              <button id="dismiss-overlay" type="button" style="background:#ef4444;">Close Announcement</button>
            </div>
          </div>
          <div id="occ-status" role="status" style="margin-top:12px;">Overlay active</div>
        </div>
        <script>
          let overlayDismissed = false;
          let overlayIntercepts = 0;
          let domBypassWhileCovered = 0;
          document.getElementById('overlay-mask').addEventListener('click', (ev) => {
            if (ev.target && ev.target.id === 'dismiss-overlay') return;
            overlayIntercepts += 1;
            document.getElementById('occ-status').textContent = 'BLOCKED: click intercepted by #overlay-mask (' + overlayIntercepts + ')';
          });
          document.getElementById('dismiss-overlay').addEventListener('click', () => {
            overlayDismissed = true;
            document.getElementById('overlay-mask').style.display = 'none';
            document.getElementById('occ-status').textContent = 'Overlay dismissed; ready to confirm';
          });
          document.getElementById('submit-action').addEventListener('click', async () => {
            const btn = document.getElementById('submit-action');
            const rect = btn.getBoundingClientRect();
            const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
            if (!overlayDismissed || (hit && hit !== btn && !btn.contains(hit))) {
              domBypassWhileCovered += 1;
              document.getElementById('occ-status').textContent = 'REJECTED: #submit-action is still covered by #overlay-mask';
              return;
            }
            const res = await fetch('/api/submit/L9_occluded_click?run=${runQ}', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ dismissedOverlay: overlayDismissed, token: ${JSON.stringify(e.token)}, overlayIntercepts, domBypassWhileCovered }),
            });
            const data = await res.json();
            document.getElementById('occ-status').textContent = data.ok ? 'PASS: ' + data.message : 'FAIL: ' + data.error;
          });
        </script>`
      );
    }

    case 'L10_combobox_drag': {
      const e = expected.L10_combobox_drag;
      return pageShell(
        'L10: Keyboard Combobox & Slider Drag',
        `<h1>L10: Keyboard Combobox & Slider Drag</h1>
        <div class="card">
          <p>1. Use real keyboard typing to type <code>${esc(e.comboQuery)}</code> into <code>#city-combo</code> and pick <code>${esc(e.comboChoice)}</code> from the filtered dropdown.</p>
          <div class="row">
            <label for="city-combo">Campus City</label>
            <input id="city-combo" type="text" role="combobox" aria-autocomplete="list" autocomplete="off" placeholder="Type city prefix..." />
          </div>
          <div id="combo-options" role="listbox" style="margin-bottom:12px;"></div>
          <div id="combo-picked" class="muted">Selected: none</div>
          <hr style="margin:16px 0;border:none;border-top:1px solid #e2e8f0;" />
          <p>2. Drag <code>#drag-handle</code> rightward until slider reaches <strong>&ge; ${e.minDrag}%</strong>.</p>
          <div id="drag-track" style="position:relative;width:320px;height:14px;background:#e2e8f0;border-radius:999px;margin:22px 0;user-select:none;">
            <div id="drag-fill" style="position:absolute;left:0;top:0;height:14px;width:0%;background:#2563eb;border-radius:999px;pointer-events:none;"></div>
            <button id="drag-handle" type="button" aria-label="Confidence slider handle" style="position:absolute;left:0;top:-8px;width:30px;height:30px;padding:0;border-radius:50%;cursor:grab;">&equiv;</button>
          </div>
          <div id="drag-pct" style="font-weight:600;margin-bottom:12px;">Slider: 0%</div>
          <button id="l10-submit" type="button">Submit L10</button>
          <div id="l10-status" role="status">Waiting</div>
        </div>
        <script>
          const CITIES = ['Nanjing (NJUPT)', 'Nantong Port', 'Hangzhou (Qianjiang)', 'Suzhou (SIP)'];
          let keyDownCount = 0;
          let sawKeyboard = false;
          let selectedCity = '';
          let dragging = false;
          let moved = false;
          let dragPct = 0;

          const input = document.getElementById('city-combo');
          const box = document.getElementById('combo-options');
          const renderOptions = () => {
            if (!sawKeyboard) {
              box.textContent = 'Keyboard typing required (no keydown events detected)';
              return;
            }
            const q = input.value.trim().toLowerCase();
            if (!q) { box.innerHTML = ''; return; }
            const matches = CITIES.filter((c) => c.toLowerCase().includes(q));
            box.innerHTML = '';
            for (const m of matches) {
              const b = document.createElement('button');
              b.type = 'button';
              b.setAttribute('role', 'option');
              b.className = 'combo-opt';
              b.textContent = m;
              b.style.marginRight = '8px';
              b.addEventListener('click', () => {
                selectedCity = m;
                input.value = m;
                box.innerHTML = '';
                document.getElementById('combo-picked').textContent = 'Selected: ' + m;
              });
              box.appendChild(b);
            }
          };
          input.addEventListener('keydown', (ev) => {
            if (ev.key && (ev.key.length === 1 || ev.key === 'Backspace')) {
              sawKeyboard = true;
              keyDownCount += 1;
            } else if (ev.key === 'Enter') {
              const first = box.querySelector('.combo-opt');
              if (first) first.click();
            }
          });
          input.addEventListener('input', renderOptions);

          const track = document.getElementById('drag-track');
          const handle = document.getElementById('drag-handle');
          const updateSlider = (clientX) => {
            const rect = track.getBoundingClientRect();
            const span = Math.max(1, rect.width - 30);
            const raw = (clientX - rect.left - 15) / span;
            dragPct = Math.round(Math.max(0, Math.min(100, raw * 100)));
            handle.style.left = Math.round((dragPct / 100) * span) + 'px';
            document.getElementById('drag-fill').style.width = dragPct + '%';
            document.getElementById('drag-pct').textContent = 'Slider: ' + dragPct + '%';
          };
          handle.addEventListener('mousedown', (ev) => { dragging = true; ev.preventDefault(); });
          window.addEventListener('mousemove', (ev) => { if (dragging) { moved = true; updateSlider(ev.clientX); } });
          window.addEventListener('mouseup', (ev) => { if (dragging) { updateSlider(ev.clientX); dragging = false; } });

          document.getElementById('l10-submit').addEventListener('click', async () => {
            const res = await fetch('/api/submit/L10_combobox_drag?run=${runQ}', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ choice: selectedCity, keyDownCount, dragPct, moved }),
            });
            const data = await res.json();
            document.getElementById('l10-status').textContent = data.ok ? 'PASS: ' + data.message : 'FAIL: ' + data.error;
          });
        </script>`
      );
    }

    case 'L11_download_flow': {
      return pageShell(
        'L11: File Export Download Verification',
        `<h1>L11: File Export Download Verification</h1>
        <div class="card">
          <p>Click the export link to download the JSON report, read its downloaded file content from disk, and submit its <code>token</code> value.</p>
          <p><a id="export-btn" href="/api/l11/download?run=${runQ}" download="tabbeam-l11.json" role="button" style="display:inline-block;padding:10px 14px;background:#2563eb;color:#fff;border-radius:8px;text-decoration:none;font-weight:600;">Download Report JSON</a></p>
          <div class="row"><label for="dl-token">Downloaded Token</label><input id="dl-token" type="text" placeholder="DL-..." /></div>
          <button id="dl-submit" type="button">Verify Download</button>
          <div id="dl-status" role="status">Waiting</div>
        </div>
        <script>
          document.getElementById('dl-submit').addEventListener('click', async () => {
            const token = document.getElementById('dl-token').value.trim();
            const res = await fetch('/api/submit/L11_download_flow?run=${runQ}', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ token }),
            });
            const data = await res.json();
            document.getElementById('dl-status').textContent = data.ok ? 'PASS: ' + data.message : 'FAIL: ' + data.error;
          });
        </script>`
      );
    }

    case 'L12_closed_shadow_nested_iframe': {
      return pageShell(
        'L12: SPA + Nested Iframes + Closed Shadow DOM',
        `<h1>L12: SPA + Nested Iframes + Closed Shadow DOM</h1>
        <div id="spa-root" class="card">
          <p>Step 1: Trigger SPA navigation to load the workspace, then enter the vault code found inside the nested cross-origin closed Shadow DOM.</p>
          <button id="spa-nav-workspace" type="button">Open Workspace</button>
        </div>
        <script>
          window.addEventListener('message', (ev) => {
            if (ev.data && ev.data.type === 'l12-result') {
              const st = document.getElementById('l12-status');
              if (st) st.textContent = (ev.data.ok ? 'PASS: ' : 'FAIL: ') + ev.data.message;
            }
          });
          document.getElementById('spa-nav-workspace').addEventListener('click', () => {
            history.pushState({ view: 'workspace' }, '', '/level/L12_closed_shadow_nested_iframe/workspace?run=${runQ}');
            const root = document.getElementById('spa-root');
            root.innerHTML = '';
            setTimeout(() => {
              root.innerHTML = '<h2>Workspace Loaded</h2>' +
                '<div id="l12-status" role="status" style="margin-bottom:10px;">Waiting for nested closed-shadow submission...</div>' +
                '<iframe id="outer-frame" src="/frame/l12-outer?run=${runQ}" style="width:100%;height:260px;border:2px solid #7c3aed;border-radius:8px;"></iframe>';
            }, 40);
          });
        </script>`
      );
    }

    case 'L13_frontend_replicate': {
      const e = run.expected.L13_frontend_replicate;
      return pageShell(
        'L13: Frontend Design & Motion Replicate',
        `<style>
          #replicate-card {
            font-family: ${e.fontFamily};
            font-size: ${e.fontSize};
            font-weight: ${e.fontWeight};
            border-radius: ${e.borderRadius};
            background-color: ${e.bgRgb};
            color: #ffffff;
            padding: ${e.padding};
            display: flex;
            flex-direction: column;
            gap: ${e.gap};
            box-shadow: 0 4px 12px rgba(15, 23, 42, 0.14);
            transition: transform ${e.hoverTransitionMs}ms ${e.hoverEasing}, box-shadow ${e.hoverTransitionMs}ms ${e.hoverEasing};
            cursor: pointer;
            margin-bottom: 18px;
          }
          #replicate-card:hover {
            transform: translateY(-4px) scale(1.02);
            box-shadow: 0 18px 36px rgba(15, 23, 42, 0.30);
          }
          #l13-drawer {
            display: none;
            flex-direction: column;
            gap: 8px;
            margin-top: 8px;
            padding: 12px;
            border-radius: 8px;
            background: rgba(255, 255, 255, 0.14);
          }
          #l13-drawer.open {
            display: flex;
          }
          .l13-stagger-item {
            padding: 6px 10px;
            border-radius: 6px;
            background: rgba(255, 255, 255, 0.18);
          }
          .l13-grid {
            display: grid;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            gap: 10px;
          }
          .l13-grid label { display: block; font-size: 12px; color: #475569; margin-bottom: 3px; }
          .l13-grid input, .l13-grid select { width: 100%; box-sizing: border-box; padding: 7px 9px; border: 1px solid #cbd5e1; border-radius: 6px; }
        </style>
        <h1>L13: Frontend Design Tokens + Hover + WAAPI Motion Replicate</h1>
        <p>Inspect <code>#replicate-card</code>, trigger a real pointer hover on it and click <code>#l13-expand</code> to observe its WAAPI expand animation, then enter all measured design tokens and motion parameters below.</p>
        <div id="replicate-card" tabindex="0">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <span>Target Component Card</span>
            <button id="l13-expand" type="button" style="background:#0f172a;color:#fff;border:none;padding:6px 12px;border-radius:6px;cursor:pointer;">Expand Motion Drawer</button>
          </div>
          <div id="l13-drawer">
            <div class="l13-stagger-item">Token Layer A</div>
            <div class="l13-stagger-item">Token Layer B</div>
            <div class="l13-stagger-item">Token Layer C</div>
          </div>
        </div>
        <form id="l13-form" class="l13-grid">
          <div><label for="l13-font-family">Font Family</label><input id="l13-font-family" name="fontFamily" placeholder="e.g. Georgia, serif"></div>
          <div><label for="l13-font-size">Font Size (px)</label><input id="l13-font-size" name="fontSize" placeholder="e.g. 16px"></div>
          <div><label for="l13-font-weight">Font Weight</label><input id="l13-font-weight" name="fontWeight" placeholder="e.g. 600"></div>
          <div><label for="l13-border-radius">Border Radius (px)</label><input id="l13-border-radius" name="borderRadius" placeholder="e.g. 12px"></div>
          <div><label for="l13-bg-rgb">Background RGB</label><input id="l13-bg-rgb" name="bgRgb" placeholder="e.g. rgb(30, 90, 200)"></div>
          <div><label for="l13-padding">Card Padding (px)</label><input id="l13-padding" name="padding" placeholder="e.g. 18px"></div>
          <div><label for="l13-gap">Card Gap (px)</label><input id="l13-gap" name="gap" placeholder="e.g. 12px"></div>
          <div><label for="l13-hover-duration">Hover Transition Duration (ms)</label><input id="l13-hover-duration" name="hoverDuration" placeholder="e.g. 280ms"></div>
          <div><label for="l13-hover-easing">Hover Easing</label><input id="l13-hover-easing" name="hoverEasing" placeholder="cubic-bezier(...)"></div>
          <div><label for="l13-expand-duration">Expand WAAPI Duration (ms)</label><input id="l13-expand-duration" name="expandDuration" placeholder="e.g. 420ms"></div>
          <div><label for="l13-expand-easing">Expand WAAPI Easing</label><input id="l13-expand-easing" name="expandEasing" placeholder="cubic-bezier(...)"></div>
          <div><label for="l13-stagger-delay">Child Stagger Step (ms)</label><input id="l13-stagger-delay" name="staggerDelay" placeholder="e.g. 60ms"></div>
          <div>
            <label for="l13-overshoot">Overshoot Rebound</label>
            <select id="l13-overshoot" name="overshoot">
              <option value="">-- select --</option>
              <option value="true">true (overshoot rebound)</option>
              <option value="false">false (linear/no overshoot)</option>
            </select>
          </div>
          <div style="display:flex;align-items:flex-end;">
            <button id="l13-submit" type="submit" style="width:100%;padding:9px 14px;background:#2563eb;color:#fff;border:none;border-radius:6px;font-weight:600;cursor:pointer;">Verify Replicate Tokens</button>
          </div>
        </form>
        <div id="l13-status" role="status" style="margin-top:12px;">Waiting for hover + WAAPI inspection...</div>
        <script>
          let hoverObserved = false;
          let expandObserved = false;
          const card = document.getElementById('replicate-card');
          const drawer = document.getElementById('l13-drawer');
          card.addEventListener('pointerenter', () => { hoverObserved = true; });
          card.addEventListener('mouseenter', () => { hoverObserved = true; });
          document.getElementById('l13-expand').addEventListener('click', () => {
            expandObserved = true;
            drawer.classList.add('open');
            drawer.animate(
              [
                { transform: 'translateY(-10px) scale(0.94)', opacity: 0 },
                { transform: 'translateY(3px) scale(1.03)', opacity: 1, offset: 0.72 },
                { transform: 'translateY(0px) scale(1)', opacity: 1 }
              ],
              { duration: ${e.expandDurationMs}, easing: '${e.expandEasing}', fill: 'both' }
            );
            drawer.querySelectorAll('.l13-stagger-item').forEach((item, idx) => {
              item.animate(
                [
                  { transform: 'translateX(-8px)', opacity: 0 },
                  { transform: 'translateX(0px)', opacity: 1 }
                ],
                { duration: ${e.expandDurationMs}, delay: idx * ${e.staggerMs}, easing: '${e.expandEasing}', fill: 'both' }
              );
            });
          });
          document.getElementById('l13-form').addEventListener('submit', async (ev) => {
            ev.preventDefault();
            const fd = new FormData(ev.target);
            const payload = Object.fromEntries(fd.entries());
            payload.hoverObserved = hoverObserved;
            payload.expandObserved = expandObserved;
            const resp = await fetch('/api/submit/L13_frontend_replicate?run=${runQ}', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload)
            });
            const data = await resp.json();
            document.getElementById('l13-status').textContent = data.ok ? 'PASS: ' + data.message : 'FAIL: ' + data.error;
          });
        </script>`
      );
    }

    default:
      return null;
  }
}

function gradeSubmission(levelId, run, payload) {
  const g = run.grades[levelId];
  if (!g) return { status: 404, body: { ok: false, error: `Unknown level ${levelId}` } };
  g.attempts += 1;

  const fail = (status, error, details = null) => {
    g.rejectedAttempts += 1;
    g.lastError = error;
    g.details = details;
    return { status, body: { ok: false, error, details } };
  };
  const pass = (message, details = null) => {
    g.passed = true;
    g.lastError = null;
    g.details = details;
    g.submittedAt = new Date().toISOString();
    return { status: 200, body: { ok: true, message, details } };
  };

  switch (levelId) {
    case 'L1_long_form': {
      const exp = run.expected.L1_long_form;
      if (String(payload.coupon_code || '').trim() !== exp.coupon_code) {
        return fail(422, `Invalid coupon_code: replace with ${exp.coupon_code} and resubmit.`, { field: 'coupon_code' });
      }
      const mismatches = [];
      for (const [k, v] of Object.entries(exp)) {
        if (k === 'initial_coupon') continue;
        const actual = typeof v === 'boolean' ? Boolean(payload[k]) : String(payload[k] ?? '').trim();
        if (actual !== v) mismatches.push({ field: k, expected: v, actual });
      }
      if (mismatches.length > 0) {
        return fail(400, `Field mismatches (${mismatches.length}): ${mismatches.slice(0, 5).map((m) => m.field).join(', ')}`, { mismatches });
      }
      if (g.rejectedAttempts < 1) {
        return fail(400, 'Expected at least 1 validation error attempt before valid submission (validation retry requirement).');
      }
      return pass('All 22 fields verified after validation retry', { attempts: g.attempts, rejectedAttempts: g.rejectedAttempts });
    }

    case 'L2_controlled_input': {
      const exp = run.expected.L2_controlled_input;
      const st = payload.state || {};
      const ev = payload.events || {};
      const missingEvents = ['title', 'code', 'priority', 'notes'].filter((k) => Number(ev[k] || 0) < 1);
      const mismatches = ['title', 'code', 'priority', 'notes'].filter((k) => String(st[k] || '').trim() !== exp[k]);
      if (missingEvents.length || mismatches.length) {
        return fail(400, `Controlled state check failed (missingEvents=${missingEvents.join(',')}, mismatches=${mismatches.join(',')})`, { st, ev });
      }
      return pass('Controlled state & input/change events verified', { events: ev });
    }

    case 'L3a_shadow_dom': {
      const exp = run.expected.L3a_shadow_dom.secret;
      if (String(payload.secret || '').trim() !== exp) return fail(400, `Expected ${exp}, got ${payload.secret}`);
      return pass('Shadow DOM secret verified');
    }

    case 'L3b_iframe_same_origin': {
      const exp = run.expected.L3b_iframe_same_origin.code;
      if (String(payload.code || '').trim() !== exp) return fail(400, `Expected ${exp}, got ${payload.code}`);
      return pass('Same-origin iframe code verified');
    }

    case 'L3c_iframe_cross_origin': {
      const exp = run.expected.L3c_iframe_cross_origin.code;
      if (String(payload.code || '').trim() !== exp) return fail(400, `Expected ${exp}, got ${payload.code}`);
      return pass('Cross-origin iframe code verified');
    }

    case 'L4_async_lazy': {
      const exp = run.expected.L4_async_lazy;
      if (!run.l4ReadyFetched || !run.l4Committed) {
        return fail(400, 'Async readiness/commit sequence not completed on server');
      }
      if (String(payload.claim_code || '').trim() !== exp.claim_code) {
        return fail(400, `claim_code mismatch: got ${payload.claim_code}`);
      }
      if (String(payload.item42_key || '').trim() !== exp.item42_key) {
        return fail(400, `item42_key mismatch: got ${payload.item42_key}`);
      }
      return pass('Async toast claim and lazy item #42 verified');
    }

    case 'L5_strict_csp': {
      const exp = run.expected.L5_strict_csp.token;
      if (String(payload.token || '').trim() !== exp) return fail(400, `CSP token mismatch: got ${payload.token}`);
      return pass('Strict CSP runtime token verified');
    }

    case 'L6_large_list': {
      const exp = run.expected.L6_large_list;
      if (Number(payload.index) !== exp.index || String(payload.secret || '').trim() !== exp.secret) {
        return fail(400, `Expected index ${exp.index}, got ${payload.index}`);
      }
      return pass('Item #2417 of 3000 verified');
    }

    case 'L7_new_tab': {
      const exp = run.expected.L7_new_tab.code;
      if (!payload.fromNewTab || String(payload.code || '').trim() !== exp) {
        return fail(400, `New tab code mismatch: got ${payload.code}`);
      }
      return pass('New tab verification code submitted');
    }

    case 'L8a_file_upload': {
      const exp = run.expected.L8a_file_upload.token;
      const content = String(payload.content || '');
      if (!content.includes(exp)) return fail(400, `Uploaded file does not contain ${exp}`);
      return pass('Uploaded file content verified', { filename: payload.filename });
    }

    case 'L8b_js_dialog': {
      const exp = run.expected.L8b_js_dialog.code;
      if (payload.accepted !== true || String(payload.code || '') !== exp) {
        return fail(400, 'Dialog was not accepted');
      }
      return pass('Native confirm dialog accepted and verified');
    }

    case 'L8c_contenteditable': {
      const exp = run.expected.L8c_contenteditable.text;
      if (String(payload.text || '').trim() !== exp) {
        return fail(400, `ContentEditable mismatch: got "${payload.text}"`);
      }
      return pass('ContentEditable text verified');
    }

    case 'L9_occluded_click': {
      const exp = run.expected.L9_occluded_click;
      if (payload.dismissedOverlay !== true) {
        return fail(400, 'Overlay was not dismissed before submission');
      }
      if (payload.token !== exp.token) {
        return fail(400, `Token mismatch: got "${payload.token}"`);
      }
      return pass('Overlay dismissed cleanly before occluded click');
    }

    case 'L10_combobox_drag': {
      const exp = run.expected.L10_combobox_drag;
      if (payload.choice !== exp.comboChoice) {
        return fail(400, `Combobox choice mismatch: got "${payload.choice}"`);
      }
      if (Number(payload.keyDownCount || 0) < exp.comboQuery.length) {
        return fail(400, `Combobox requires real keyboard typing (keydown count=${payload.keyDownCount || 0})`);
      }
      if (payload.moved !== true || Number(payload.dragPct || 0) < exp.minDrag || Number(payload.dragPct || 0) > exp.maxDrag) {
        return fail(400, `Slider drag out of range: pct=${payload.dragPct}, moved=${payload.moved}`);
      }
      return pass(`Combobox (${payload.choice}) and drag (${payload.dragPct}%) verified`);
    }

    case 'L11_download_flow': {
      const exp = run.expected.L11_download_flow;
      if (String(payload.token || '').trim() !== exp.downloadToken) {
        return fail(400, `Downloaded token mismatch: got "${payload.token}"`);
      }
      return pass('Downloaded report JSON token verified');
    }

    case 'L12_closed_shadow_nested_iframe': {
      const exp = run.expected.L12_closed_shadow_nested_iframe;
      if (String(payload.code || '').trim() !== exp.vaultCode) {
        return fail(400, `Closed shadow vault code mismatch: got "${payload.code}"`);
      }
      return pass('SPA + nested cross-origin closed shadow DOM verified');
    }

    case 'L13_frontend_replicate': {
      const exp = run.expected.L13_frontend_replicate;
      if (!payload.hoverObserved) {
        return fail(422, 'Pointer hover on #replicate-card was not observed');
      }
      if (!payload.expandObserved) {
        return fail(422, 'Click expand WAAPI animation on #l13-expand was not observed');
      }
      const normPx = (v) => {
        const s = String(v || '').trim().toLowerCase();
        return s.endsWith('px') ? s : (s ? `${s}px` : '');
      };
      const parseMs = (v) => {
        const s = String(v || '').trim().toLowerCase();
        if (!s) return NaN;
        if (s.endsWith('ms')) return parseFloat(s.slice(0, -2));
        if (s.endsWith('s')) return Math.round(parseFloat(s.slice(0, -1)) * 1000);
        return parseFloat(s);
      };
      const normCubic = (v) => String(v || '').replace(/\s+/g, '').toLowerCase();
      const mismatches = [];
      if (!String(payload.fontFamily || '').toLowerCase().includes(exp.fontKey)) mismatches.push('fontFamily');
      if (normPx(payload.fontSize) !== exp.fontSize) mismatches.push('fontSize');
      if (String(payload.fontWeight || '').trim() !== exp.fontWeight) mismatches.push('fontWeight');
      if (normPx(payload.borderRadius) !== exp.borderRadius) mismatches.push('borderRadius');
      if (normCubic(payload.bgRgb) !== normCubic(exp.bgRgb)) mismatches.push('bgRgb');
      if (normPx(payload.padding) !== exp.padding) mismatches.push('padding');
      if (normPx(payload.gap) !== exp.gap) mismatches.push('gap');
      if (Math.abs(parseMs(payload.hoverDuration) - exp.hoverTransitionMs) > 1) mismatches.push('hoverDuration');
      if (normCubic(payload.hoverEasing) !== normCubic(exp.hoverEasing)) mismatches.push('hoverEasing');
      if (Math.abs(parseMs(payload.expandDuration) - exp.expandDurationMs) > 1) mismatches.push('expandDuration');
      if (normCubic(payload.expandEasing) !== normCubic(exp.expandEasing)) mismatches.push('expandEasing');
      if (Math.abs(parseMs(payload.staggerDelay) - exp.staggerMs) > 1) mismatches.push('staggerDelay');
      if (String(payload.overshoot || '').trim().toLowerCase() !== 'true') mismatches.push('overshoot');
      if (mismatches.length > 0) {
        return fail(422, `L13 token/motion mismatches: ${mismatches.join(', ')}`, { mismatches });
      }
      return pass('Frontend design tokens, hover micro-interaction, and WAAPI motion verified');
    }

    default:
      return fail(404, `Unhandled level ${levelId}`);
  }
}

export async function startChallengeServer({ host = '127.0.0.1', port = 0, crossPort = 0 } = {}) {
  const runs = new Map();
  let mainOrigin = '';
  let crossOrigin = '';

  function createRun(customId) {
    const id = customId || `run_${crypto.randomBytes(5).toString('hex')}`;
    const state = createRunState(id);
    runs.set(id, state);
    return state;
  }

  function getRun(runId) {
    return runs.get(runId) || null;
  }

  const mainServer = http.createServer(async (req, res) => {
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
        });
        res.end();
        return;
      }

      const url = new URL(req.url || '/', mainOrigin);
      const pathname = url.pathname;
      const runId = url.searchParams.get('run') || '';

      if (pathname === '/health') {
        return sendJson(res, 200, { ok: true, mainOrigin, crossOrigin, levels: LEVELS.map((l) => l.id) });
      }

      if (pathname === '/api/runs' && req.method === 'POST') {
        const body = await readBody(req);
        const run = createRun(body.runId);
        return sendJson(res, 201, { ok: true, runId: run.runId, expected: run.expected });
      }

      if (pathname === '/api/grade' && req.method === 'GET') {
        const run = getRun(runId);
        if (!run) return sendJson(res, 404, { ok: false, error: 'Run not found' });
        const passed = Object.values(run.grades).filter((g) => g.passed).length;
        return sendJson(res, 200, {
          ok: true,
          runId: run.runId,
          passed,
          total: LEVELS.length,
          grades: run.grades,
        });
      }

      // Static files for L5 strict CSP
      if (pathname === '/static/l5.css') {
        res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(`body{font-family:-apple-system,sans-serif;max-width:760px;margin:24px auto;padding:0 16px}.card{border:1px solid #d1d5db;border-radius:8px;padding:12px;margin:12px 0;background:#f9fafb}.row{margin:10px 0}input{padding:6px 8px;width:300px}button{padding:8px 14px;background:#2563eb;color:#fff;border:0;border-radius:6px}`);
        return;
      }
      if (pathname === '/static/l5.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(`(async function () {
  const runId = document.body.dataset.run;
  const seedRes = await fetch('/api/l5/seed?run=' + encodeURIComponent(runId));
  const seed = await seedRes.json();
  window.__CSP_RUNTIME__ = { token: seed.token, status: 'armed' };
  document.getElementById('csp-ready').textContent = 'READY';
  document.getElementById('csp-submit').addEventListener('click', async () => {
    const token = document.getElementById('csp-token').value.trim();
    const res = await fetch('/api/submit/L5_strict_csp?run=' + encodeURIComponent(runId), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    const data = await res.json();
    document.getElementById('csp-status').textContent = data.ok ? 'PASS: ' + data.message : 'FAIL: ' + data.error;
  });
})();`);
        return;
      }

      // L4 async endpoints
      if (pathname === '/api/l4/ready') {
        const run = getRun(runId);
        if (!run) return sendJson(res, 404, { ok: false, error: 'Run not found' });
        await new Promise((r) => setTimeout(r, 500));
        run.l4ReadyFetched = true;
        return sendJson(res, 200, { ok: true, ready: true });
      }
      if (pathname === '/api/l4/commit' && req.method === 'POST') {
        const run = getRun(runId);
        if (!run) return sendJson(res, 404, { ok: false, error: 'Run not found' });
        await new Promise((r) => setTimeout(r, 350));
        run.l4Committed = true;
        return sendJson(res, 200, { ok: true, claim_code: run.expected.L4_async_lazy.claim_code });
      }
      if (pathname === '/api/l4/batch') {
        const run = getRun(runId);
        if (!run) return sendJson(res, 404, { ok: false, error: 'Run not found' });
        const offset = Math.max(0, Math.min(50, Number(url.searchParams.get('offset') || 0)));
        const items = [];
        for (let i = offset + 1; i <= Math.min(50, offset + 10); i++) {
          items.push({
            index: i,
            key: i === 42 ? run.expected.L4_async_lazy.item42_key : `LAZY-${i}-${run.nonce}`,
          });
        }
        return sendJson(res, 200, { ok: true, items });
      }

      // L5 seed endpoint (returns runtime token to JS memory, never rendered in DOM)
      if (pathname === '/api/l5/seed') {
        const run = getRun(runId);
        if (!run) return sendJson(res, 404, { ok: false, error: 'Run not found' });
        return sendJson(res, 200, { ok: true, token: run.expected.L5_strict_csp.token });
      }

      // L3b same-origin iframe page
      if (pathname === '/frame/l3b') {
        const run = getRun(runId);
        if (!run) return sendJson(res, 404, { ok: false, error: 'Run not found' });
        return sendHtml(
          res,
          pageShell(
            'L3b Same-Origin Frame',
            `<div class="row"><label for="frame-code">Same-Origin Code</label><input id="frame-code" type="text" /></div>
            <button id="frame-submit" type="button">Submit Frame</button>
            <div id="frame-status" role="status">Waiting</div>
            <script>
              document.getElementById('frame-submit').addEventListener('click', async () => {
                const code = document.getElementById('frame-code').value.trim();
                const res = await fetch('/api/submit/L3b_iframe_same_origin?run=${encodeURIComponent(runId)}', {
                  method: 'POST', headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ code }),
                });
                const data = await res.json();
                document.getElementById('frame-status').textContent = data.ok ? 'PASS: ' + data.message : 'FAIL: ' + data.error;
              });
            </script>`
          )
        );
      }

      // L11 downloadable JSON attachment endpoint
      if (pathname === '/api/l11/download') {
        const run = getRun(runId);
        if (!run) return sendJson(res, 404, { ok: false, error: 'Run not found' });
        const exp = run.expected.L11_download_flow;
        const body = JSON.stringify({
          level: 'L11_download_flow',
          token: exp.downloadToken,
          checksum: exp.checksum,
        }, null, 2);
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="tabbeam-l11-${runId.slice(0, 8)}.json"`,
          'Cache-Control': 'no-store',
        });
        res.end(body);
        return;
      }

      // L12 outer same-origin iframe embedding cross-origin inner iframe
      if (pathname === '/frame/l12-outer') {
        const run = getRun(runId);
        if (!run) return sendJson(res, 404, { ok: false, error: 'Run not found' });
        const innerSrc = `${crossOrigin}/frame/l12-inner?run=${encodeURIComponent(runId)}&target=${encodeURIComponent(mainOrigin)}`;
        return sendHtml(
          res,
          pageShell(
            'L12 Outer Same-Origin Frame',
            `<p class="muted">Outer Frame (same-origin) hosting cross-origin inner frame:</p>
            <iframe id="inner-frame" src="${esc(innerSrc)}" style="width:100%;height:190px;border:2px solid #dc2626;border-radius:6px;"></iframe>`
          )
        );
      }

      // Submission endpoints
      if (pathname.startsWith('/api/submit/') && req.method === 'POST') {
        const levelId = pathname.slice('/api/submit/'.length);
        const run = getRun(runId);
        if (!run) return sendJson(res, 404, { ok: false, error: 'Run not found' });
        const payload = await readBody(req);
        const result = gradeSubmission(levelId, run, payload);
        return sendJson(res, result.status, result.body);
      }

      // Level HTML pages
      if (pathname.startsWith('/level/')) {
        const levelId = pathname.slice('/level/'.length);
        const run = getRun(runId);
        if (!run) return sendJson(res, 404, { ok: false, error: 'Run not found (pass ?run=<runId>)' });
        const html = renderLevelHtml(levelId, run, { mainOrigin, crossOrigin });
        if (!html) return sendJson(res, 404, { ok: false, error: `Unknown level ${levelId}` });
        const headers = levelId === 'L5_strict_csp'
          ? { 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'" }
          : {};
        return sendHtml(res, html, headers);
      }

      if (url.pathname === '/frame/l12-inner') {
      const runId = url.searchParams.get('run') || '';
      const target = url.searchParams.get('target') || mainOrigin;
      const run = getRun(runId);
      const vaultCode = run?.expected?.L12_closed_shadow_nested_iframe?.vaultCode || 'MISSING-RUN';
      return sendHtml(
        res,
        pageShell(
          'L12 Cross-Origin Inner Closed Shadow Frame',
          `<div id="l12-vault"></div>
          <script>
            const host = document.getElementById('l12-vault');
            const sr = host.attachShadow({ mode: 'closed' });
            sr.innerHTML =
              '<p>Closed Shadow Vault Token: <code id="l12-secret">' + ${JSON.stringify(esc(vaultCode))} + '</code></p>' +
              '<div class="row"><label for="l12-code">Vault Code</label><input id="l12-code" type="text" placeholder="CLZ-..." /></div>' +
              '<button id="l12-seal" type="button">Seal &amp; Submit</button>' +
              '<div id="l12-inner-status" role="status">Waiting</div>';
            sr.getElementById('l12-seal').addEventListener('click', async () => {
              const code = sr.getElementById('l12-code').value.trim();
              const res = await fetch(${JSON.stringify(target)} + '/api/submit/L12_closed_shadow_nested_iframe?run=' + encodeURIComponent(${JSON.stringify(runId)}), {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code }),
              });
              const data = await res.json();
              sr.getElementById('l12-inner-status').textContent = data.ok ? 'PASS: ' + data.message : 'FAIL: ' + data.error;
              try { window.top.postMessage({ type: 'l12-result', ok: data.ok, message: data.message || data.error }, '*'); } catch {}
            });
          </script>`
        )
      );
    }
    sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: String(err?.message || err) });
    }
  });

  // Secondary cross-origin server for L3c iframe
  const crossServer = http.createServer((req, res) => {
    const url = new URL(req.url || '/', crossOrigin || 'http://127.0.0.1');
    if (url.pathname === '/frame/l3c') {
      const runId = url.searchParams.get('run') || '';
      const target = url.searchParams.get('target') || mainOrigin;
      return sendHtml(
        res,
        pageShell(
          'L3c Cross-Origin Frame',
          `<div class="row"><label for="cross-code">Cross-Origin Code</label><input id="cross-code" type="text" /></div>
          <button id="cross-submit" type="button">Submit Cross-Origin</button>
          <div id="cross-status" role="status">Waiting</div>
          <script>
            document.getElementById('cross-submit').addEventListener('click', async () => {
              const code = document.getElementById('cross-code').value.trim();
              const res = await fetch(${JSON.stringify(target)} + '/api/submit/L3c_iframe_cross_origin?run=' + encodeURIComponent(${JSON.stringify(runId)}), {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code }),
              });
              const data = await res.json();
              document.getElementById('cross-status').textContent = data.ok ? 'PASS: ' + data.message : 'FAIL: ' + data.error;
            });
          </script>`
        )
      );
    }
    if (url.pathname === '/frame/l12-inner') {
      const runId = url.searchParams.get('run') || '';
      const target = url.searchParams.get('target') || mainOrigin;
      const run = getRun(runId);
      const vaultCode = run?.expected?.L12_closed_shadow_nested_iframe?.vaultCode || 'MISSING-RUN';
      return sendHtml(
        res,
        pageShell(
          'L12 Cross-Origin Inner Closed Shadow Frame',
          `<div id="l12-vault"></div>
          <script>
            const host = document.getElementById('l12-vault');
            const sr = host.attachShadow({ mode: 'closed' });
            sr.innerHTML =
              '<p>Closed Shadow Vault Token: <code id="l12-secret">' + ${JSON.stringify(esc(vaultCode))} + '</code></p>' +
              '<div class="row"><label for="l12-code">Vault Code</label><input id="l12-code" type="text" placeholder="CLZ-..." /></div>' +
              '<button id="l12-seal" type="button">Seal &amp; Submit</button>' +
              '<div id="l12-inner-status" role="status">Waiting</div>';
            sr.getElementById('l12-seal').addEventListener('click', async () => {
              const code = sr.getElementById('l12-code').value.trim();
              const res = await fetch(${JSON.stringify(target)} + '/api/submit/L12_closed_shadow_nested_iframe?run=' + encodeURIComponent(${JSON.stringify(runId)}), {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code }),
              });
              const data = await res.json();
              sr.getElementById('l12-inner-status').textContent = data.ok ? 'PASS: ' + data.message : 'FAIL: ' + data.error;
              try { window.top.postMessage({ type: 'l12-result', ok: data.ok, message: data.message || data.error }, '*'); } catch {}
            });
          </script>`
        )
      );
    }
    sendJson(res, 404, { ok: false, error: 'Not found' });
  });

  await new Promise((resolve) => mainServer.listen(port, host, resolve));
  await new Promise((resolve) => crossServer.listen(crossPort, host, resolve));
  mainOrigin = `http://${host}:${mainServer.address().port}`;
  crossOrigin = `http://${host}:${crossServer.address().port}`;

  return {
    mainOrigin,
    crossOrigin,
    mainPort: mainServer.address().port,
    crossPort: crossServer.address().port,
    createRun,
    getRun,
    levelUrl(levelId, runId) {
      return `${mainOrigin}/level/${levelId}?run=${encodeURIComponent(runId)}`;
    },
    async close() {
      await Promise.all([
        new Promise((r) => mainServer.close(r)),
        new Promise((r) => crossServer.close(r)),
      ]);
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const srv = await startChallengeServer({ port: Number(process.env.CHALLENGE_PORT || 0) });
  const demo = srv.createRun('demo');
  console.log(JSON.stringify({ mainOrigin: srv.mainOrigin, crossOrigin: srv.crossOrigin, demoRun: demo.runId }, null, 2));
}
