import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { ModuleManager } from '../daemon/modules.mjs';
import { evaluateActionPolicy, parsePolicyConfig } from '../daemon/policy.mjs';

const origin = 'http://localhost:3951';
const dir = fileURLToPath(new URL('../modules/', import.meta.url));

async function localPage() {
  class FakeXHR extends EventTarget {
    open(method, url, async) { this.originalArgs = [method, url, async]; }
    getResponseHeader(name) { return name.toLowerCase() === 'content-type' ? this.mime : null; }
    complete(mime, body, type = 'text') {
      this.mime = mime;
      this.responseType = type;
      this.status = 200;
      if (type === 'json') this.response = body;
      else this.responseText = body;
      this.dispatchEvent(new Event('load'));
    }
  }
  const window = { location: new URL(origin + '/app'), XMLHttpRequest: FakeXHR };
  const page = vm.createContext({ window, URL, TextDecoder });
  const manager = new ModuleManager({ dir });
  const active = await manager.activate('api-spy');
  assert.equal(active.ok, true, active.error?.message);
  assert.deepEqual(active.tools, ['api-spy__install_hook', 'api-spy__list_apis', 'api-spy__read_api']);
  const command = async (action, args, options) => {
    assert.equal(action, 'evaluate');
    assert.equal(args.tabId, 7);
    assert.equal(options.capability, 'dom');
    const value = vm.runInContext(args.code, page, { timeout: 1000 });
    return { ok: true, data: { value } };
  };
  const call = async (tool, args = {}) => {
    const result = await manager.call(`api-spy__${tool}`, { tabId: 7, ...args }, { origin, command });
    assert.equal(result.ok, true, result.error?.message);
    assert.equal(result.data.untrustedData, true);
    return result.data.value;
  };
  return { window, call, manager };
}

test('api-spy VM observes fetch without consuming it and exposes a query-free compact directory', async () => {
  const { window, call, manager } = await localPage();
  assert.equal(manager.authorize('api-spy', 'https://example.test', 'dom').code, 'origin_denied');
  assert.deepEqual(manager.get('api-spy').manifest.capabilities, ['dom']);
  assert.deepEqual(await call('list_apis'), { error: 'hook_not_installed' });
  const body = { items: [{ id: 1, title: 'laptop' }, { id: 2, title: 'book' }], total: 2 };
  const url = '/api/items?token=private1&KEY=private2&password=private3#private4';
  const init = { method: 'POST', body: 'test' };
  const response = new Response(JSON.stringify(body), { status: 201, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
  const pending = Promise.resolve(response);
  window.fetch = function (...args) {
    assert.equal(this, window);
    assert.equal(args[0], url);
    assert.equal(args[1], init);
    return pending;
  };
  assert.equal((await call('install_hook')).alreadyInstalled, false);
  const hook = window.fetch;
  assert.equal((await call('install_hook')).alreadyInstalled, true);
  assert.equal(window.fetch, hook);
  const request = window.fetch(url, init);
  assert.equal(request, pending);
  assert.deepEqual(await (await request).json(), body);
  let list;
  for (let attempt = 0; attempt < 20; attempt++) {
    list = await call('list_apis', { path_contains: '/items' });
    if (list.length) break;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(list, [{ id: 1, method: 'POST', path: '/api/items', status: 201, topKeys: ['items', 'total'], sampleCount: 2 }]);
  assert.deepEqual(await call('list_apis', { path_contains: 'other' }), []);
  const result = await call('read_api', { id: list[0].id });
  assert.equal(result.url, origin + '/api/items');
  assert.doesNotMatch(JSON.stringify(result), /private[1-4]/);
  assert.equal(result.truncated, false);
  assert.deepEqual(result.json, body);
  const preview = await call('read_api', { id: 1, max_chars: 9 });
  assert.equal(preview.bodyText, JSON.stringify(body).slice(0, 9));
  assert.equal(preview.truncated, true);
  assert.equal(preview.json, undefined);
});

test('api-spy tracks reused XHR instances once, evicts older responses and bounds text reads', async () => {
  const { window, call } = await localPage();
  await call('install_hook');
  const xhr = new window.XMLHttpRequest();
  let loads = 0;
  xhr.addEventListener('load', () => loads++);
  for (let index = 1; index <= 31; index++) {
    xhr.open('GET', `/items/${index}?token=test`, true);
    xhr.complete('application/problem+json', [{ index }], 'json');
  }
  assert.deepEqual(xhr.originalArgs, ['GET', '/items/31?token=test', true]);
  assert.equal(loads, 31);
  const records = await call('list_apis');
  assert.equal(records.length, 30);
  assert.equal(records[0].id, 2);
  assert.equal(records.at(-1).id, 31);
  assert.deepEqual((await call('read_api', { id: 31 })).json, [{ index: 31 }]);
  assert.deepEqual(await call('read_api', { id: 1 }), { error: 'api_not_found' });
  xhr.open('GET', '/log');
  xhr.complete('text/plain', 'a'.repeat(8020));
  const text = await call('read_api', { id: 32 });
  assert.equal(text.bodyText.length, 8000);
  assert.equal(text.truncated, true);
  xhr.open('GET', '/image');
  xhr.complete('image/png', 'skip');
  xhr.open('GET', 'https://example.test/items');
  xhr.complete('text/plain', 'skip');
  assert.equal((await call('list_apis')).at(-1).id, 32);
});

test('api-spy preserves failed fetch promises and ignores unreadable response copies', async () => {
  const { window, call } = await localPage();
  const failure = new Error('offline');
  window.fetch = (url) => url === '/failed' ? Promise.reject(failure) : Promise.resolve({
    headers: new Headers({ 'Content-Type': 'text/plain' }), clone() { throw new Error('unavailable'); },
  });
  await call('install_hook');
  await assert.rejects(window.fetch('/failed'), failure);
  assert.ok(await window.fetch('/uncopyable'));
  assert.deepEqual(await call('list_apis'), []);
});

test('read-only policy permits explicit observations and rejects writes and unknown actions', () => {
  const policy = parsePolicyConfig('read-only');
  for (const action of ['snapshot', 'read_page', 'find', 'list_browser_tabs', 'wait', 'screenshot', 'browser_status', 'modules_list', 'modules_search']) {
    assert.equal(evaluateActionPolicy({ policy, origin, action }).allowed, true, action);
  }
  for (const action of ['click', 'fill', 'fill_form', 'evaluate', 'run_script', 'navigate', 'unknown']) {
    const result = evaluateActionPolicy({ policy, origin, action, args: { confirm_destructive: true } });
    assert.equal(result.allowed, false, action);
    assert.equal(result.code, 'policy_read_only_blocked');
  }
});

test('confirmation policy checks destructive targets and requires an explicit boolean approval', () => {
  const policy = parsePolicyConfig('confirm-destructive');
  for (const [action, args] of [
    ['click', { text: 'Delete Account' }], ['click', { selector: 'role=button[name="Pay Now"]' }],
    ['fill_form', { submit: '#submit_order' }], ['fill_form', { fields: [{ selector: '#transfer' }] }],
    ['evaluate', { code: 'publish()' }], ['run_script', { code: 'page.click("#close-account")' }],
    ['click', { url: '/Checkout' }], ['click', { text: 'Remove' }], ['click', { text: 'Destroy' }],
    ['click', { text: 'Purchase' }], ['click', { text: 'Send Payment' }],
  ]) {
    const decide = (confirmation) => evaluateActionPolicy({ policy, origin, action, args: { ...args, confirm_destructive: confirmation } });
    const denied = decide();
    assert.equal(denied.allowed, false);
    assert.equal(denied.code, 'policy_confirmation_required');
    assert.equal(denied.recoverable, true);
    assert.ok(denied.reason);
    assert.equal(decide('true').allowed, false);
    assert.equal(decide(true).allowed, true);
  }
  for (const [action, args] of [['click', { text: 'Next' }], ['fill_form', { fields: [{ selector: '#draft', value: 'send' }] }], ['navigate', { url: '/checkout' }]]) {
    assert.equal(evaluateActionPolicy({ policy, origin, action, args }).allowed, true);
  }
  for (const text of ['Submit', 'Send feedback']) {
    const result = evaluateActionPolicy({ policy, origin, action: 'click', args: { text } });
    assert.equal(result.allowed, true, text);
  }
  for (const text of ['Submit Order', 'Delete Account', 'Pay Now']) {
    const result = evaluateActionPolicy({ policy, origin, action: 'click', args: { text } });
    assert.equal(result.code, 'policy_confirmation_required', text);
  }
});

test('exact origins override loopback port patterns and defaults, with malformed policies rejected', () => {
  const policy = parsePolicyConfig(JSON.stringify({
    default: 'read-only', origins: { 'http://localhost:*': 'confirm-destructive', [origin]: 'allow', 'https://example.test': 'allow' },
  }));
  const decide = (url) => evaluateActionPolicy({ policy, origin: url, action: 'click', args: { text: 'Delete' } });
  assert.equal(decide(origin).allowed, true);
  assert.equal(decide('https://example.test/app').allowed, true);
  assert.equal(decide('http://localhost:3981').code, 'policy_confirmation_required');
  assert.equal(decide('http://localhost.example.test:3981').code, 'policy_read_only_blocked');
  assert.equal(decide('https://localhost:3981').code, 'policy_read_only_blocked');
  assert.equal(evaluateActionPolicy({ action: 'click', origin }).allowed, true);
  for (const invalid of ['invalid', { default: 'invalid' }, { origins: { 'https://*': 'allow' } }, { origins: { 'https://example.test:*': 'allow' } }]) {
    assert.throws(() => parsePolicyConfig(invalid), { code: 'invalid_policy_config' });
  }
});
