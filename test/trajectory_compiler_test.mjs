import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ModuleManager } from '../daemon/modules.mjs';
import { distillTrajectory, writeDistilledModule } from '../daemon/trajectory.mjs';

const origin = 'https://shop.example.test';
const name = 'shop-search';
const recordedPassword = process.env.TABBEAM_TEST_TRACE_PASSWORD || `${randomUUID()}!`;
const forbidden = [recordedPassword, process.env.TABBEAM_TEST_TRACE_FORBIDDEN || recordedPassword, '998877'];
const trace = {
  name, origin, toolName: 'search', description: `Search the catalog. ${recordedPassword}`,
  steps: [
    { action: 'fill', args: { selector: 'input:nth-child(1)', name: 'query', ariaLabel: 'Search', value: 'laptop' } },
    { action: 'fill_form', args: { fields: [
      { id: 'account', name: 'password', inputType: 'password', value: recordedPassword },
      { selector: '#otp', value: '998877' },
    ] } },
    { action: 'click', role: 'button', label: 'Continue', selector: 'div:nth-child(2)' },
    { action: 'click', selector: 'section > button:nth-child(3)' },
  ],
};

function temporaryDir(context) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tabbeam-distill-'));
  context.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  return dir;
}

test('distillation removes recorded values from all three files and prefers semantic targets', (context) => {
  const distilled = distillTrajectory(trace);
  const root = writeDistilledModule(distilled, temporaryDir(context));
  for (const file of ['manifest.json', 'impl.mjs', 'SKILL.md']) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    for (const value of [...forbidden, 'laptop']) assert.equal(source.includes(value), false, `${file} leaked recorded input`);
  }
  const { manifest, impl, skill } = distilled;
  assert.deepEqual(manifest.allowedOrigins, [origin]);
  assert.deepEqual(manifest.capabilities, ['snapshot', 'fill', 'fill_form', 'click']);
  const { properties, required } = manifest.tools[0].inputSchema;
  assert.deepEqual(required, ['query', 'password', 'otp']);
  assert.equal(properties.query['x-secret'], undefined);
  for (const key of ['password', 'otp']) {
    assert.equal(properties[key]['x-secret'], true);
    assert.match(properties[key].description, /secret runtime input/);
  }
  assert.doesNotMatch(impl, /\b(import|require|process|fetch|Buffer|globalThis|setTimeout)\b/);
  assert.match(skill, /role=button\[name="Continue"\]/);
  assert.match(skill, /\[aria-label="Search"\]/);
  assert.doesNotMatch(skill, /nth-child\([12]\)/);
  assert.equal(skill.match(/fragile_selector/g)?.length, 1);
  assert.match(skill, /resume/i);
});

test('runtime slots detect sensitive selectors, input types, field and parameter names', () => {
  const fields = [
    { selector: '#plain', inputType: 'password' }, { selector: '[name=api_key]' },
    { selector: '#plain2', paramName: 'sessionToken' }, { selector: '#plain3', fieldName: 'securityCode' },
    ...['passwd', 'pwd', 'otp', 'secret', 'cookie', 'cvv', 'card', 'auth', 'api-key'].map((key) => ({ name: key })),
  ];
  const { manifest } = distillTrajectory({ name, origin, steps: [{ action: 'fill_form', fields }] });
  const schema = manifest.tools[0].inputSchema;
  assert.equal(schema.required.length, fields.length);
  for (const key of schema.required) assert.equal(schema.properties[key]['x-secret'], true);
});

test('secret slot detection covers high-risk credentials without flagging ordinary code fields', () => {
  const sensitiveNames = ['pin', 'ssn', 'seed_phrase', 'otp', 'verification_code'];
  const ordinaryNames = ['postal_code', 'zip_code', 'country_code', 'area_code', 'promo_code'];
  const fields = [
    ...sensitiveNames.map((name) => ({ name })),
    ...ordinaryNames.map((name) => ({ name })),
  ];
  const { manifest } = distillTrajectory({ name, origin, steps: [{ action: 'fill_form', fields }] });
  const schema = manifest.tools[0].inputSchema;
  for (const name of sensitiveNames) assert.equal(schema.properties[name]['x-secret'], true, name);
  for (const name of ordinaryNames) assert.equal(schema.properties[name]['x-secret'], undefined, name);
});

test('ModuleManager activates the generated VM tool, checks anchors and injects only runtime inputs', async (context) => {
  const dir = temporaryDir(context);
  writeDistilledModule(distillTrajectory(trace), dir);
  const manager = new ModuleManager({ dir });
  assert.deepEqual((await manager.activate(name)).tools, ['shop-search__search']);
  const calls = [];
  const args = { tabId: 8, query: 'monitor', password: randomUUID(), otp: '123456' };
  const result = await manager.call('shop-search__search', args, {
    origin,
    command: async (action, params, options) => {
      calls.push({ action, params, options });
      if (action === 'snapshot') return { ok: true, data: { url: `${origin}/catalog`, tree: [{ ref: '@e1' }] } };
      return { ok: true, data: { success: true, value: args.password } };
    },
  });
  assert.equal(result.ok, true, result.error?.message);
  assert.deepEqual(result.data.value, { completed: 4 });
  assert.equal(result.data.untrustedData, true);
  assert.deepEqual(calls.map((call) => call.action), ['snapshot', 'fill', 'snapshot', 'snapshot', 'fill_form', 'snapshot', 'click', 'snapshot', 'click']);
  assert.ok(calls.every(({ action, params, options }) => params.tabId === 8 && options.origin === origin && options.capability === action));
  assert.equal(calls[1].params.value, args.query);
  assert.deepEqual(calls[4].params.fields.map((field) => field.value), [args.password, args.otp]);
  assert.equal(calls[6].params.selector, 'role=button[name="Continue"]');
});

test('Grounded mode stops before writes on missing input, URL drift or missing form anchors and degrades', async (context) => {
  const dir = temporaryDir(context);
  writeDistilledModule(distillTrajectory(trace), dir);
  const manager = new ModuleManager({ dir, failureThreshold: 3 });
  await manager.activate(name);
  const args = { query: 'books', password: randomUUID(), otp: '123456' };
  const calls = [];
  let url = `${origin}.other.test/`;
  const invoke = (inputs) => manager.call('shop-search__search', inputs, { origin, command: async (action, params) => {
    calls.push(action);
    return { url, tree: params.selector === '#otp' ? [] : [{ ref: '@e1' }] };
  } });
  assert.equal((await invoke({})).error.code, 'missing_runtime_input');
  assert.deepEqual(calls, []);
  assert.equal((await invoke(args)).error.code, 'origin_mismatch');
  assert.deepEqual(calls, ['snapshot']);
  url = origin;
  const failed = await invoke(args);
  assert.equal(failed.error.code, 'anchor_missing');
  assert.match(failed.error.message, /Step 2.*SKILL.md/);
  assert.deepEqual(calls, ['snapshot', 'snapshot', 'fill', 'snapshot', 'snapshot']);
  assert.equal((await invoke(args)).error.code, 'module_degraded');
  assert.deepEqual(manager.toolDefinitions(), []);
});

test('a failed form step hides bridge errors and stops before submission', async (context) => {
  const dir = temporaryDir(context);
  const steps = [
    { action: 'navigate', args: { url: `${origin}/search` } },
    { action: 'wait', selector: '#query' },
    { action: 'fill_form', fields: { query: 'laptop', otp: '998877' }, submit: '#go' },
  ];
  writeDistilledModule(distillTrajectory({ name, origin, steps }), dir);
  const manager = new ModuleManager({ dir });
  await manager.activate(name);
  const calls = [];
  const reply = await manager.call(`${name}__run`, { query: 'book', otp: '123456' }, {
    origin, command: async (action, params) => {
      calls.push(action);
      if (action === 'fill_form') throw new Error(params.fields[1].value);
      return { url: origin, tree: [{ ref: '@e1' }] };
    },
  });
  assert.equal(reply.error.code, 'trajectory_command_failed');
  assert.doesNotMatch(JSON.stringify(reply), /123456/);
  assert.deepEqual(calls, ['snapshot', 'navigate', 'snapshot', 'wait', 'snapshot', 'snapshot', 'fill_form']);
});

test('rejects wildcard origins, traversal, failed or unsupported actions and sensitive metadata', () => {
  for (const candidate of ['*', 'https://*', 'https://*.test', 'http://localhost:*', `${origin}/path`, 'file:///tmp']) {
    assert.throws(() => distillTrajectory({ ...trace, origin: candidate }), { code: 'origin_policy_rejected' });
  }
  for (const candidate of ['../other', '/tmp/mod', '', 'a/b', 'a'.repeat(65)]) {
    assert.throws(() => distillTrajectory({ ...trace, name: candidate }), { code: 'module_invalid' });
  }
  assert.throws(() => distillTrajectory({ ...trace, steps: [{ action: 'navigate', url: 'https://other.test/' }] }), { code: 'origin_policy_rejected' });
  for (const step of [{ action: 'evaluate' }, { action: 'click', selector: '#go', ok: false }, { action: 'fill', selector: '@e1' }]) {
    assert.throws(() => distillTrajectory({ ...trace, steps: [step] }), { code: 'invalid_trajectory' });
  }
  assert.throws(() => distillTrajectory({ ...trace, steps: [...trace.steps, { action: 'click', selector: '#btn-998877' }] }), { code: 'sensitive_metadata' });
});

test('module distill CLI writes, installs and activates a trace in an isolated module directory', async (context) => {
  const dir = temporaryDir(context);
  const modules = path.join(dir, 'installed');
  const cli = fileURLToPath(new URL('../bin/cli.mjs', import.meta.url));
  const input = path.join(dir, 'trace.json');
  fs.writeFileSync(input, JSON.stringify([{ action: 'click', selector: '#go' }]));
  const run = (...args) => spawnSync(process.execPath, [cli, 'module', 'distill', input, '--name', name, ...args], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, TABBEAM_MODULES_DIR: modules },
  });
  const rejected = run('--origin', '*');
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /origin_policy_rejected/);
  const result = run('--origin', origin, '--out', 'out', '--install');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.realpathSync(JSON.parse(result.stdout).path), fs.realpathSync(path.join(dir, 'out', name)));
  const manager = new ModuleManager({ dir: modules });
  assert.deepEqual((await manager.activate(name)).tools, [`${name}__run`]);
  assert.deepEqual(manager.get(name).manifest.capabilities, ['snapshot', 'click']);
});
