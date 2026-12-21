import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { ModuleManager } from '../daemon/modules.mjs';
import { pageObserveChanges } from '../extension/lib/page-helpers.js';
import { capEvaluateReply } from '../extension/lib/evaluate-response.js';

const site = 'https://www.icourse163.org';
const listener = { addListener() {}, removeListener() {} };
let generation = 0;

function harness() {
  const tabs = new Map([[7, { id: 7, active: true, url: site, windowId: 1, status: 'complete' }]]);
  const targets = new Map([[7, 'page-7']]);
  const focused = new Set();
  function area() {
    const data = {};
    return {
      data, get: async () => structuredClone(data),
      set: async value => Object.assign(data, structuredClone(value)),
      remove: async key => { delete data[key]; },
    };
  }
  const storage = { session: area(), local: area() };
  const chrome = {
    runtime: { getManifest: () => ({ version: 'test' }), onMessage: listener, reload() {} },
    alarms: { create() {}, onAlarm: listener }, storage,
    tabs: {
      onRemoved: listener, onUpdated: listener,
      query: async query => [...tabs.values()].filter(tab => !query.active || tab.active),
      get: async id => tabs.get(id),
      create: async ({ url, active }) => {
        const id = tabs.size + 10;
        const tab = { id, active, url, windowId: 1, status: 'complete' };
        tabs.set(id, tab);
        targets.set(id, 'page-' + id);
        return tab;
      },
      remove: async id => { tabs.delete(id); },
    },
    debugger: {
      onEvent: listener, onDetach: listener,
      getTargets: async () => [...targets].map(([tabId, id]) => ({ type: 'page', tabId, id })),
      attach: async () => {},
      detach: async ({ tabId }) => { focused.delete(tabId); },
      sendCommand: async ({ tabId }, method, params) => {
        if (method === 'Emulation.setFocusEmulationEnabled') {
          if (params.enabled) focused.add(tabId);
          else focused.delete(tabId);
        }
      },
    },
    scripting: {
      executeScript: async ({ target, func, args = [] }) => {
        const document = { visibilityState: focused.has(target.tabId) ? 'visible' : 'hidden', readyState: 'complete' };
        const result = await runInNewContext('(' + func + ')(...injectedArgs)', { document, injectedArgs: args });
        return [{ frameId: 0, result }];
      },
    },
  };
  async function worker() {
    globalThis.chrome = chrome;
    const { __test } = await import('../extension/background.js?worker=' + ++generation);
    return __test.handleCommand;
  }
  return { worker, tabs, storage, targets, focused, chrome };
}

test('fresh worker restores owned and borrowed tabs, current selection and marks only for the original session', async () => {
  const { worker, storage } = harness();
  let command = await worker();
  const created = await command('navigate', { url: site }, 'owner');
  await command('mark_tab', { keep: 'handoff' }, 'owner');
  await command('find_tab', { active: true }, 'owner');
  const saved = storage.session.data.managedSessions[0][1];
  assert.deepEqual(saved.tabIds, [created.tabId, 7]);
  assert.deepEqual(saved.borrowedTabIds, [7]);
  assert.equal(saved.currentTabId, 7);
  command = await worker();
  await assert.rejects(command('close_tab', { tabId: 7 }, 'other'), /not part of session/);
  const listed = await command('list_tabs', {}, 'owner');
  assert.equal(listed.workId, created.workId);
  assert.equal(listed.tabs.find(t => t.active).tabId, 7);
  assert.equal(listed.tabs.find(t => t.tabId === created.tabId).mark, 'handoff');
  await command('close_tab', { tabId: created.tabId }, 'owner');
  await command('finish_browser_work', {}, 'owner');
  assert.deepEqual(storage.session.data.managedSessions[0][1].tabIds, [7]);
  assert.equal(storage.session.data.managedSessions[0][1].currentTabId, null);
  command = await worker();
  await assert.rejects(command('mark_tab', { tabId: created.tabId, keep: 'handoff' }, 'owner'), /not part of session/);
  await command('close_tab', { tabId: 7 }, 'owner');
  assert.deepEqual(storage.session.data.managedSessions, []);
});

test('legacy records cannot turn a currentTabId outside the saved membership into a grant', async () => {
  const { worker, storage, tabs } = harness();
  tabs.set(8, { id: 8, incognito: true, windowId: 2, url: site });
  storage.session.data.managedSessions = [['legacy', {
    currentTabId: 7, workId: 'before', incognitoWindowId: 2,
    tabs: [[8, { borrowed: true, mark: 'deliverable' }], [9, { borrowed: false }]],
  }]];
  const command = await worker();
  await assert.rejects(command('close_tab', { tabId: 7 }, 'legacy'), /not part of session/);
  const result = await command('list_tabs', {}, 'legacy');
  assert.equal(result.workId, 'before');
  assert.deepEqual(result.tabs.map(t => [t.tabId, t.borrowed, t.mark, t.active]), [[8, true, 'deliverable', false]]);
  assert.equal(storage.session.data.managedSessions[0][1].incognitoWindowId, 2);
});

test('explicit extension reload consumes the handoff once and rejects recycled tab IDs', async () => {
  const { worker, storage, targets } = harness();
  let command = await worker();
  await command('attach_tab', { tabId: 7 }, 'owner');
  const created = await command('navigate', { newTab: true, url: site }, 'owner');
  await command('reload_extension', {}, 'daemon');
  delete storage.session.data.managedSessions;
  targets.set(7, 'different-target');
  command = await worker();
  const listed = await command('list_tabs', {}, 'owner');
  assert.deepEqual(listed.tabs.map(t => t.tabId), [created.tabId]);
  assert.equal(storage.local.data.sessionHandoff, undefined);
  await assert.rejects(command('close_tab', { tabId: 7 }, 'owner'), /not part of session/);
  await assert.rejects(command('close_tab', { tabId: created.tabId }, 'other'), /not part of session/);
});

test('missing or failed session storage leaves in-memory ownership checks functional', async () => {
  for (const session of [undefined, { get: async () => { throw Error('offline'); }, set: async () => { throw Error('offline'); } }]) {
    const { worker, storage } = harness();
    storage.session = session;
    const command = await worker();
    await command('attach_tab', { tabId: 7 }, 'owner');
    await assert.rejects(command('close_tab', { tabId: 7 }, 'other'), /not part of session/);
    assert.equal((await command('close_tab', { tabId: 7 }, 'owner')).closed, true);
  }
});

test('explicit auto_attach repairs a known tab after MCP session drift', async () => {
  const { worker, storage } = harness();
  const command = await worker();
  await assert.rejects(command('mark_tab', { tabId: 7, keep: 'handoff' }, 'drifted'), /not part of session/);
  const marked = await command('mark_tab', { tabId: 7, keep: 'handoff', auto_attach: true }, 'drifted');
  assert.equal(marked.keep, 'handoff');
  const saved = storage.session.data.managedSessions.find(([name]) => name === 'drifted');
  assert.deepEqual(saved[1].tabIds, [7]);
  assert.deepEqual(saved[1].borrowedTabIds, [7]);
});

test('close_tab never auto-attaches or closes a tab from another session', async () => {
  const { worker, storage, tabs } = harness();
  const command = await worker();
  await assert.rejects(command('close_tab', { tabId: 7, auto_attach: true }, 'close-drifted'), /not part of session/);
  assert.equal(tabs.has(7), true);
  assert.equal(storage.session.data.managedSessions, undefined);
});

test('evaluate response cap keeps large SPA probes bounded and labeled', () => {
  const unchanged = { type: 'object', value: { ok: true } };
  assert.deepEqual(capEvaluateReply(unchanged, 100), unchanged);
  const capped = capEvaluateReply({ type: 'object', value: { source: 'x'.repeat(5000) } }, 120);
  assert.equal(capped.truncated, true);
  assert.equal(capped.original_type, 'object');
  assert.ok(capped.original_chars > 120);
  assert.equal(capped.value.length, 120);
  assert.equal(typeof capped.value, 'string');
  const escaped = 'line\n"quoted"'.repeat(8);
  assert.ok(escaped.length <= 120);
  assert.deepEqual(capEvaluateReply({ type: 'string', value: escaped }, 120), { type: 'string', value: escaped });
});

test('handleCommand evaluate honors max_chars and maxChars after explicit auto_attach', async () => {
  const { worker } = harness();
  const command = await worker();
  const capped = await command('evaluate', { tabId: 7, code: '"x".repeat(5000)', max_chars: 120, auto_attach: true }, 'evaluate-drift');
  assert.equal(capped.truncated, true);
  assert.equal(capped.value.length, 120);
  const aliased = await command('evaluate', { tabId: 7, code: '"y".repeat(5000)', maxChars: 100, auto_attach: true }, 'evaluate-drift');
  assert.equal(aliased.truncated, true);
  assert.equal(aliased.value.length, 100);
});

test('wake reports visibility after detach, supports explicit retention and releases borrowed tabs on finish', async () => {
  const { worker, focused, chrome } = harness();
  const command = await worker();
  const nav = await command('navigate', { url: site, wake_background: true, wake_settle_ms: 0 }, 'owner');
  assert.equal(nav.wake_result.focusEmulated, true);
  assert.equal(nav.wake_result.during_wake_visibilityState, 'visible');
  assert.equal(nav.wake_result.visibilityState, 'hidden');
  assert.equal(nav.wake_result.after_detach_visibilityState, 'hidden');
  const opts = { keep_awake: true, settle_ms: 0 };
  const retained = await command('navigate', { url: site, newTab: true, wake_background: true, wake_settle_ms: 0, keep_awake: true }, 'owner');
  assert.equal(retained.wake_result.kept_awake, true);
  assert.equal(retained.wake_result.after_detach_visibilityState, null);
  assert.equal(retained.wake_result.visibilityState, 'visible');
  const listed = await command('list_browser_tabs', { include_visibility: true }, 'owner');
  assert.equal(listed.tabs.find(t => t.tabId === retained.tabId).visibilityState, 'visible');
  assert.equal(listed.tabs.find(t => t.tabId === nav.tabId).visibilityState, 'hidden');
  assert.equal(listed.tabs.find(t => t.tabId === 7).visibilityState, undefined);
  await command('detach_debugger', { tabId: retained.tabId }, 'owner');
  assert.equal(focused.size, 0);
  await command('attach_tab', { tabId: 7 }, 'owner');
  await command('wake_tab', opts, 'owner');
  const released = await command('wake_tab', { ...opts, auto_detach: true }, 'owner');
  assert.equal(released.after_detach_visibilityState, 'hidden');
  await command('wake_tab', opts, 'owner');
  assert.equal(focused.has(7), true);
  await command('finish_browser_work', {}, 'owner');
  assert.equal(focused.size, 0);
  chrome.scripting.executeScript = async () => { throw Error('no probe'); };
  const unknown = await command('wake_tab', { tabId: 7, settle_ms: 0 }, 'owner');
  assert.equal(unknown.after_detach_visibilityState, null);
  assert.equal(unknown.visibilityState, null);
});

test('temporary wake and finish both preserve an already attached debugger', async () => {
  const { worker, focused } = harness();
  const command = await worker();
  await command('attach_tab', { tabId: 7 }, 'owner');
  await command('cdp', { tabId: 7, method: 'Page.enable' }, 'owner');
  const wake = await command('wake_tab', { tabId: 7, settle_ms: 0 }, 'owner');
  assert.equal(wake.after_detach_visibilityState, null);
  assert.equal(wake.visibilityState, 'hidden');
  await command('wake_tab', { tabId: 7, keep_awake: true, settle_ms: 0 }, 'owner');
  await command('finish_browser_work', {}, 'owner');
  assert.equal(focused.size, 0);
  assert.deepEqual((await command('detach_debugger', { tabId: 7 }, 'owner')).detached, [7]);
});

test('api-spy__list_apis reaches the DOM command on icourse163 HTTPS', async () => {
  const manager = new ModuleManager({ dir: fileURLToPath(new URL('../modules/', import.meta.url)) });
  assert.equal((await manager.activate('api-spy')).ok, true);
  let called = false;
  const reply = await manager.call('api-spy__list_apis', { tabId: 7 }, {
    origin: site,
    command: async (action, args, options) => {
      called = true;
      assert.equal(action, 'evaluate');
      assert.equal(options.origin, site);
      assert.equal(options.capability, 'dom');
      assert.equal(args.tabId, 7);
      return { ok: true, data: { value: [] } };
    },
  });
  assert.equal(reply.ok, true, reply.error?.message);
  assert.equal(called, true);
});

test('capture-phase toggle alone collects newly visible :popover-open descendants and cleans up', () => {
  let toggle, open = false;
  const link = {
    tagName: 'A', innerText: 'Download ZIP', isConnected: true, closest: () => null,
    getClientRects: () => open ? [{}] : [], checkVisibility: () => open, getAttribute: () => null,
  };
  const root = { nodeType: 1, isConnected: true, matches: () => false, querySelectorAll: () => [link] };
  const document = {
    querySelectorAll: () => [link],
    addEventListener(type, fn, options) {
      assert.equal(type, 'toggle');
      assert.equal(options.capture, true);
      toggle = fn;
    },
    removeEventListener(type, fn, options) {
      assert.equal(type, 'toggle');
      assert.equal(options.capture, true);
      assert.equal(fn, toggle);
      toggle = null;
    },
  };
  const window = { __tabbeamRefs: new Map([['@e40', {}]]) };
  const observe = runInNewContext('(' + pageObserveChanges + ')', {
    window, document, setTimeout, clearTimeout, MutationObserver: class { observe() {} disconnect() {} },
  });
  observe('probe', 'start');
  toggle({ target: root, newState: 'closed' });
  assert.equal(observe('probe', 'poll').mutated, false);
  open = true;
  toggle({ target: root, newState: 'open' });
  assert.equal(observe('probe', 'poll').mutated, true);
  const result = observe('probe', 'finish');
  assert.equal(result.added_count, 1);
  assert.equal(result.added_elements[0].ref, '@e41');
  assert.equal(window.__tabbeamRefs.get('@e41'), link);
  assert.equal(toggle, null);
  observe('cancelled', 'start');
  observe('cancelled', 'cancel');
  assert.equal(toggle, null);
});
