import fs from 'node:fs';
import path from 'node:path';
import { MODULE_NAME_RE } from './modules.mjs';

const sensitive = /(?:^|_)(?:password|passwd|pwd|otp|pin|ssn|seed_phrase|mnemonic|private_key|passphrase|bearer|jwt|verification_code|auth_code|security_code|token|secret|cookie|cvv|card|auth|api_key)(?:_|$)/i;
const positional = /:(?:nth-(?:last-)?(?:child|of-type)|(?:first|last|only)-(?:child|of-type))\b/i;

function normalizeSensitiveText(value) {
  return String(value).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/[^a-z0-9]+/g, '_');
}

function reject(code, message) {
  throw Object.assign(new Error(`${code}: ${message}`), { code });
}

function checkName(name) {
  if (typeof name !== 'string' || !MODULE_NAME_RE.test(name)) reject('module_invalid', 'Invalid module name');
}

function checkOrigin(origin) {
  let parsed;
  try { parsed = new URL(origin); } catch {}
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin || origin.includes('*')) {
    reject('origin_policy_rejected', 'Expected one exact HTTP(S) origin without wildcards');
  }
}

function locator(field) {
  const raw = field.selector || '';
  const aria = field.ariaLabel || field.aria_label || field['aria-label'] || field.aria;
  const label = field.accessibleName || aria || field.label;
  if ([raw, label, field.id, field.role, field.name].some((value) => value != null && typeof value !== 'string')) {
    reject('invalid_trajectory', 'Expected textual locator metadata');
  }
  if (/^(role=|loc=role:)/i.test(raw)) return raw;
  if (field.role && /^[a-z][\w-]*$/i.test(field.role) && (label || field.name)) {
    return `role=${field.role}[name=${JSON.stringify(label || field.name)}]`;
  }
  if (aria) return `[aria-label=${JSON.stringify(aria)}]`;
  if (field.label) {
    const role = field.action === 'click' ? 'button' : 'textbox';
    return `role=${role}[name=${JSON.stringify(field.label)}]`;
  }
  if (field.id) return /^[a-z_][\w-]*$/i.test(field.id) ? `#${field.id}` : `[id=${JSON.stringify(field.id)}]`;
  if (field.name && (!raw || positional.test(raw))) return `[name=${JSON.stringify(field.name)}]`;
  if (!raw.trim() || raw.startsWith('@')) reject('invalid_trajectory', 'A reusable selector is required');
  return raw;
}

async function runGrounded(args, { command, manifest }) {
  const origin = manifest.allowedOrigins[0];
  const onSite = (url) => typeof url === 'string' && (url === origin || url.startsWith(origin + '/'));
  let step = 0;
  function stop(code) {
    throw Object.assign(new Error(`Step ${step} failed (${code}). Check the page and resume with SKILL.md.`), { code });
  }
  for (const key of manifest.tools[0].inputSchema.required) {
    if (typeof args[key] !== 'string') stop('missing_runtime_input');
  }
  if (args.tabId != null && !Number.isInteger(args.tabId)) stop('invalid_tab');
  const tab = args.tabId == null ? {} : { tabId: args.tabId };
  async function send(action, params) {
    let reply;
    try { reply = await command(action, { ...tab, ...params }); }
    catch { stop('trajectory_command_failed'); }
    const data = reply?.data ?? reply;
    if (!data || reply.ok === false || data.ok === false || data.success === false || data.error || data.timedOut || data.failed || data.dialog_blocked) {
      stop('trajectory_command_failed');
    }
    return data;
  }
  async function check(selector) {
    const page = await send('snapshot', { format: 'tree', ...(selector ? { selector } : {}) });
    if (!onSite(page.url)) stop('origin_mismatch');
    if (selector && (!Array.isArray(page.tree) || !page.tree.some((node) => !node.frameId && /^@e\d+$/.test(node.ref)))) {
      stop('anchor_missing');
    }
  }
  for (const item of manifest['x-trajectory']) {
    step++;
    if (item.action === 'navigate') {
      await check();
      if (!onSite(item.url)) stop('origin_mismatch');
      const page = await send('navigate', { url: item.url, newTab: false });
      if (!onSite(page.url)) stop('origin_mismatch');
    } else if (item.action === 'fill_form') {
      for (const field of item.fields) await check(field.selector);
      const fields = item.fields.map(({ selector, slot }) => ({ selector, value: args[slot], frame: 0 }));
      const result = await send('fill_form', { fields, stop_on_error: true });
      if (result.completed != null && result.completed !== fields.length) stop('trajectory_command_failed');
    } else if (item.action === 'wait') {
      await check();
      await send('wait', { selector: item.selector, frame: 0 });
    } else {
      await check(item.selector);
      if (item.action === 'snapshot') continue;
      const params = { selector: item.selector, frame: 0 };
      if (item.action === 'fill') {
        params.value = args[item.slot];
        if (item.press_enter) params.press_enter = true;
      }
      await send(item.action, params);
    }
  }
  return { completed: step };
}

function guide(manifest) {
  const tool = manifest.tools[0];
  const lines = [
    `# ${manifest.name} — Guided recovery`, '', manifest.description, '',
    `Run \`${manifest.name}__${tool.name}\` only on \`${manifest.allowedOrigins[0]}\`.`,
    'If Grounded execution stops or the module is degraded, inspect the current tab and confirm its origin.',
    'Check which steps already succeeded. Resume at the first incomplete step without repeating submissions.',
    'If the layout changed, match the visible label and role. Ask for any missing choice before continuing.',
    '', '## Parameters', '',
  ];
  for (const [key, spec] of Object.entries(tool.inputSchema.properties)) lines.push(`- \`${key}\` — ${spec.description}`);
  lines.push('', '## Steps', '');
  const target = (selector) => `\`${selector}\`${positional.test(selector) ? ' (fragile_selector — verify the visible control first)' : ''}`;
  for (const [index, item] of manifest['x-trajectory'].entries()) {
    let text;
    if (item.action === 'navigate') text = `Open ${target(item.url)} in the same tab`;
    else if (item.action === 'click') text = `Click ${target(item.selector)}`;
    else if (item.action === 'wait') text = `Wait for ${target(item.selector)}`;
    else if (item.action === 'snapshot') text = item.selector ? `Inspect ${target(item.selector)}` : 'Inspect the current page';
    else text = (item.fields || [item]).map((field) => `Enter \`${field.slot}\` in ${target(field.selector)}`).join(', then ');
    lines.push(`${index + 1}. ${text}${item.press_enter ? ' and press Enter' : ''}.`);
  }
  return lines.join('\n') + '\n';
}

export function distillTrajectory({ name, origin, description, steps, toolName = 'run' }) {
  checkName(name);
  checkOrigin(origin);
  if (typeof toolName !== 'string' || !/^[a-zA-Z][\w-]{0,63}$/.test(toolName) || toolName in Object.prototype) {
    reject('module_invalid', 'Invalid tool name');
  }
  if (!Array.isArray(steps) || !steps.length) reject('invalid_trajectory', 'Expected a non-empty steps array');
  const plan = [];
  const properties = { tabId: { type: 'integer', description: 'Optional target tab ID on the allowed origin' } };
  const required = [];
  const secrets = new Set();
  function parameter(field) {
    if (!field || typeof field !== 'object' || (field.frame != null && field.frame !== 0)) {
      reject('invalid_trajectory', 'Expected a main-frame form field');
    }
    const selector = locator(field);
    const param = field.param || field.parameter || field.paramName || field.parameterName || field.fieldName || field.name;
    const hint = param || field.id || selector.match(/^#([\w-]+)$/)?.[1] || selector.match(/\[name=["']?([\w-]+)/)?.[1];
    const base = typeof hint === 'string' && /^[a-zA-Z][\w-]*$/.test(hint) ? hint : `field_${required.length + 1}`;
    let slot = base;
    for (let index = 2; slot in properties; index++) slot = `${base}_${index}`;
    const secret = Object.entries(field).some(([key, value]) => sensitive.test(normalizeSensitiveText(key)) ||
      (key !== 'value' && typeof value === 'string' && sensitive.test(normalizeSensitiveText(value))));
    if (secret) {
      for (const [key, value] of Object.entries(field)) {
        if ((key === 'value' || sensitive.test(normalizeSensitiveText(key))) && value != null && String(value)) secrets.add(String(value));
      }
    }
    properties[slot] = secret
      ? { type: 'string', 'x-secret': true, description: 'Required secret runtime input. Never record or echo this value.' }
      : { type: 'string', description: 'Required runtime input' };
    required.push(slot);
    return { selector, slot };
  }
  for (const step of steps) {
    if (!step || step.ok === false || step.success === false || step.result?.ok === false || step.result?.success === false) {
      reject('invalid_trajectory', 'Expected successful steps only');
    }
    const action = step.action || step.tool;
    const data = { ...step, ...step.args, action };
    if (data.frame != null && data.frame !== 0) reject('invalid_trajectory', 'Only main-frame steps can be replayed');
    if (action === 'fill') {
      plan.push({ action, ...parameter(data), ...(data.press_enter === true ? { press_enter: true } : {}) });
    } else if (action === 'fill_form') {
      const fields = Array.isArray(data.fields) ? data.fields : Object.entries(data.fields || {}).map(([key, value]) =>
        value && typeof value === 'object' ? { name: key, ...value } : { name: key, value });
      if (!fields.length) reject('invalid_trajectory', 'Expected form fields');
      plan.push({ action, fields: fields.map(parameter) });
      if (data.submit) plan.push({ action: 'click', selector: locator({ selector: data.submit }) });
    } else if (action === 'click' || action === 'wait' || action === 'snapshot') {
      if (action === 'snapshot' && !data.selector) plan.push({ action });
      else plan.push({ action, selector: locator(data) });
    } else if (action === 'navigate') {
      let url;
      try { url = new URL(data.url); } catch {}
      if (!url || !url.href.startsWith(origin + '/') || url.username || url.password || url.search || url.hash) {
        reject('origin_policy_rejected', 'Navigation requires a same-origin URL without credentials, query or fragment');
      }
      plan.push({ action, url: url.href });
    } else reject('invalid_trajectory', 'Unsupported action');
  }
  let summary = typeof description === 'string' && description.trim() ? description : `Replay ${name} on ${origin}`;
  for (const secret of secrets) summary = summary.replaceAll(secret, '[redacted]');
  const inputSchema = { type: 'object', properties, required, additionalProperties: false };
  const manifest = {
    name, version: '1.0.0', description: summary, allowedOrigins: [origin],
    capabilities: [...new Set(['snapshot', ...plan.map((step) => step.action)])],
    tools: [{ name: toolName, description: summary, inputSchema }], 'x-trajectory': plan,
  };
  const distilled = { manifest, impl: `export default ${runGrounded.toString()}\n`, skill: guide(manifest) };
  const files = [JSON.stringify(manifest, null, 2), distilled.impl, distilled.skill];
  for (const secret of secrets) {
    if (files.some((text) => text.includes(secret))) reject('sensitive_metadata', 'Remove sensitive values from selectors or metadata');
  }
  return distilled;
}

export function writeDistilledModule({ manifest, impl, skill }, outDir) {
  checkName(manifest.name);
  if (manifest.allowedOrigins?.length !== 1) reject('origin_policy_rejected', 'Expected one origin');
  checkOrigin(manifest.allowedOrigins[0]);
  const root = path.resolve(outDir, manifest.name);
  fs.mkdirSync(path.dirname(root), { recursive: true });
  fs.mkdirSync(root, { mode: 0o700 });
  const options = { flag: 'wx', mode: 0o600 };
  fs.writeFileSync(path.join(root, 'impl.mjs'), impl, options);
  fs.writeFileSync(path.join(root, 'SKILL.md'), skill, options);
  fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', options);
  return root;
}
