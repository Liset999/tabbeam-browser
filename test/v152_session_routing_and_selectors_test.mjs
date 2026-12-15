import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { runInNewContext } from 'node:vm';
import { WebSocket } from 'ws';
import { createBridgeServer } from '../daemon/server.mjs';
import {
  findDeep, pageResolveClick, pageLocateRect, pageResolveFill, pagePrepareTypeFocus,
  pageHasElement, pageWaitCondition, pageCheckWaitOnce, pageVerifyContentEditable,
} from '../extension/lib/page-helpers.js';

test('/command resolves one session before dispatching atomic, batch and script commands', async t => {
  const pairingToken = 'routing-test';
  const server = createBridgeServer({ pairingToken, apiToken: '' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = '127.0.0.1:' + server.address().port;
  const socket = new WebSocket('ws://' + host + '/ws');
  t.after(() => {
    socket.terminate();
    server.close();
    server.closeIdleConnections?.();
  });
  await once(socket, 'open');
  socket.send(JSON.stringify({ type: 'hello', token: pairingToken }));
  assert.equal(JSON.parse((await once(socket, 'message'))[0]).type, 'paired');
  const received = [];
  socket.on('message', raw => {
    const msg = JSON.parse(raw);
    if (msg.type !== 'command') return;
    received.push(msg);
    socket.send(JSON.stringify({
      type: 'response', requestId: msg.requestId, reply: { ok: true, data: { tabs: [] } },
    }));
  });
  const post = async body => {
    const response = await fetch('http://' + host + '/command', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: response.status, reply: await response.json() };
  };
  for (const [action, args, count] of [
    ['list_tabs', {}, 1],
    ['batch', { steps: [{ action: 'list_tabs' }, { action: 'list_tabs' }] }, 2],
    ['run_script', { code: 'return await browser.listTabs()' }, 1],
  ]) {
    const conflict = await post({ action, session: 'outer', args: { ...args, session: 'inner' } });
    assert.equal(conflict.status, 400);
    assert.equal(conflict.reply.error.code, 'session_conflict');
    assert.match(conflict.reply.error.message, /outer.*args\.session.*inner/);
    assert.equal(received.length, 0);
    const session = action + '-owner';
    const { status, reply } = await post({ action, args: { ...args, session } });
    assert.equal(status, 200);
    assert.equal(reply.ok, true, JSON.stringify(reply.error));
    assert.equal(reply.session, session);
    assert.deepEqual(received.splice(0).map(msg => msg.session), Array(count).fill(session));
  }
  for (const [body, expected] of [
    [{}, 'default'], [{ session: 'outer' }, 'outer'],
    [{ session: ' same ', args: { session: 'same' } }, 'same'],
  ]) {
    const { reply } = await post({ action: 'list_tabs', ...body });
    assert.equal(reply.session, expected);
    assert.deepEqual(reply.data, { tabs: [] });
    assert.equal(received.shift().session, expected);
  }
});

// Unit-test the serialized functions with only the DOM methods they consume.
function element(tagName, textContent, visible = true) {
  return {
    nodeType: 1, tagName, textContent, isConnected: true,
    style: { visibility: visible ? 'visible' : 'hidden' },
    getClientRects: () => visible ? [{}] : [],
    getBoundingClientRect: () => ({ left: 0, top: 0, width: visible ? 30 : 0, height: 10 }),
    matches: css => css.split(',').includes(tagName.toLowerCase()),
    focus() { this.focused = true; }, click() { this.clicked = true; }, dispatchEvent() {},
  };
}

function inject(nodes) {
  const document = { querySelectorAll: css => nodes.filter(el => css === '*' || el.matches(css)) };
  const getComputedStyle = el => el.style;
  const window = { getComputedStyle, HTMLTextAreaElement: class {}, Event: class {} };
  const load = fn => runInNewContext('(' + fn + ')', { document, window, getComputedStyle });
  return { load, document };
}

for (const selector of ['button:has-text("Continue")', "button:has-text('conTInue')", 'text=Continue']) {
  test('serialized click, hover and both wait paths prefer the visible match for ' + selector, async () => {
    const hidden = element('BUTTON', 'Continue', false);
    const visible = element('BUTTON', 'Continue now');
    const nodes = [hidden, element('BUTTON', 'Cancel'), visible];
    const { load, document } = inject(nodes);
    assert.equal(load(findDeep)(document, selector), visible);
    assert.equal(load(pageResolveClick)(selector).success, true);
    assert.equal(visible.clicked, true);
    assert.equal(hidden.clicked, undefined);
    assert.equal(load(pageLocateRect)(selector).width, 30);
    assert.equal(load(pageHasElement)(selector), true);
    const args = { selector, visible: true };
    assert.equal(load(pageCheckWaitOnce)(args).matched, 'selector');
    assert.equal((await load(pageWaitCondition)(args)).matched, 'selector');
    nodes.pop();
    assert.equal(load(findDeep)(document, selector), hidden);
    assert.equal(load(pageCheckWaitOnce)(args), null);
  });
}

test('text= ranks shortest inner matches and exact controls, including shadow roots', () => {
  const outer = element('DIV', 'Continue');
  const inner = element('SPAN', 'Continue');
  outer.contains = el => el === inner;
  const nodes = [element('P', 'Continue reading'), outer, inner];
  const { load, document } = inject(nodes);
  const find = load(findDeep);
  assert.equal(find(document, 'text=Continue'), inner);
  const button = element('BUTTON', '');
  button.innerText = '  CONTINUE  ';
  outer.shadowRoot = inject([button]).document;
  assert.equal(find(document, 'text=continue'), button);
  assert.equal(find(document, 'button:has-text("Continue")'), button);
  assert.equal(find(document, 'button:has-text("missing")'), null);
});

test('serialized fill and focus resolve the same visible text target', () => {
  const hidden = element('TEXTAREA', 'Draft', false);
  const visible = element('TEXTAREA', 'Draft');
  const { load } = inject([hidden, visible]);
  assert.equal(load(pagePrepareTypeFocus)('text=Draft', false).success, true);
  assert.equal(visible.focused, true);
  assert.equal(load(pageResolveFill)('textarea:has-text("draft")', 'new').success, true);
  assert.equal(visible.value, 'new');
  assert.equal(hidden.value, undefined);
  assert.equal(load(pageVerifyContentEditable)('text=Draft', 'Draft', 'before').verified, true);
});

test('Chrome error pages return actionable diagnostics for evaluate and click', async t => {
  const listener = { addListener() {}, removeListener() {} };
  const original = globalThis.chrome;
  t.after(() => { globalThis.chrome = original; });
  let failure;
  let current;
  globalThis.chrome = {
    runtime: { getManifest: () => ({ version: 'test' }), onMessage: listener },
    alarms: { create() {}, onAlarm: listener },
    storage: { session: { get: async () => ({}), set: async () => {} }, local: { get: async () => ({}) } },
    debugger: { onEvent: listener, onDetach: listener },
    tabs: {
      onRemoved: listener, onUpdated: listener, query: async () => [],
      get: async id => ({ id, ...current }),
    },
    scripting: { executeScript: async () => {
      current = { url: 'https://auth.openai.com/log-in?code=private#fragment', title: 'Navigation failed' };
      if (failure) throw new Error(failure);
      return [{ result: { ok: false, error: 'ERR_APPLICATION' } }];
    } },
  };
  const { __test } = await import('../extension/background.js');
  const run = action => __test.executeCommand(action, { tabId: 7, code: '1', selector: 'button', cursor: false }, 'owner');
  for (const action of ['evaluate', 'click']) {
    current = { url: 'about:blank', title: 'Before' };
    failure = action === 'evaluate' ? 'Frame with ID 0 is showing error page' : 'net::ERR_CONNECTION_RESET';
    await assert.rejects(run(action), error => {
      assert.equal(error.code, 'page_error_state');
      assert.match(error.message, /page_error_state: .*url=https:\/\/auth\.openai\.com\/log-in, title=Navigation failed.*retry/);
      assert.doesNotMatch(error.message, /private|fragment/);
      if (action === 'click') assert.match(error.message, /ERR_CONNECTION_RESET/);
      return true;
    });
  }
  failure = 'Cannot access contents of the page';
  await assert.rejects(run('evaluate'), { message: failure });
  failure = null;
  await assert.rejects(run('evaluate'), { message: 'ERR_APPLICATION' });
});
