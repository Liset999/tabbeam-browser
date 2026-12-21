import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { ModuleManager } from '../daemon/modules.mjs';
import { FRAME_INSPECTOR } from '../modules/easyeda/impl.mjs';

const moduleDir = path.resolve('modules');
const lceda = 'https://lceda.cn';

function frame({ visible = true, parts = 3, wires = 4, footprints = 0, tracks = 0, svg_visible = true, svg_children = 8, empty_frame_cache = false, frameId = 'frame_sheet_demo' } = {}) {
  return {
    frameId,
    domId: frameId,
    document_uuid: frameId.replace(/^frame_/, ''),
    docType: '1',
    src: 'https://lceda.cn/editor/6.5.61/htm_cn/editorpage1.html',
    frame_title: 'Sheet_1',
    tab_title: '嘉立创EDA',
    tab_active: true,
    visible,
    cache_available: !empty_frame_cache,
    cache_error: null,
    counts: { parts, wires, netlabels: 2, footprints, tracks, vias: 1 },
    body_text_length: empty_frame_cache ? 120 : 0,
    svg_visible,
    svg_children,
    empty_frame_cache,
  };
}

function setup() {
  const manager = new ModuleManager({ dir: moduleDir, globalTimeoutMs: 5000 });
  return manager.activate('easyeda').then(() => manager);
}

function value(reply) {
  return reply?.data?.value;
}

function objectWithCount(count, prefix = 'gge') {
  return Object.fromEntries(Array.from({ length: count }, (_, index) => [`${prefix}${index}`, {}]));
}

function executeFrameInspector(cache, { bodyText = '', svgChildren = 0, frameId = 'frame_fixture' } = {}) {
  const svg = svgChildren ? {
    children: { length: svgChildren },
    getBoundingClientRect: () => ({ width: 800, height: 600 }),
  } : null;
  const contentDocument = {
    title: 'Fixture frame',
    body: { innerText: bodyText },
    documentElement: { getAttribute: () => null },
    querySelector: () => svg,
  };
  const frame = {
    id: frameId,
    src: 'https://lceda.cn/editor/fixture',
    contentDocument,
    contentWindow: {
      location: { href: 'https://lceda.cn/editor/fixture' },
      callCommand: { hooks: { gJsonCache: () => cache } },
    },
    getAttribute: () => null,
    getBoundingClientRect: () => ({ width: 1000, height: 700 }),
  };
  const document = { title: '嘉立创EDA fixture', visibilityState: 'visible', querySelectorAll: () => [frame] };
  return runInNewContext(FRAME_INSPECTOR, { document, getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) });
}

test('easyeda module matches approved lceda.cn and easyeda.com origins', async () => {
  const manager = await setup();
  const lcedaMatch = manager.matchOrigin('https://lceda.cn').find(item => item.name === 'easyeda');
  assert.deepEqual(lcedaMatch.tools, ['list_frames', 'wait_ready', 'classify_error']);
  assert.equal(lcedaMatch.active, true);
  assert.ok(manager.matchOrigin('https://easyeda.com').some(item => item.name === 'easyeda'));
  assert.ok(manager.matchOrigin('https://www.easyeda.com').some(item => item.name === 'easyeda'));
  assert.equal(manager.matchOrigin('https://lceda.cn.evil.example').some(item => item.name === 'easyeda'), false);
  const denied = await manager.call('easyeda__list_frames', {}, { origin: 'https://lceda.cn.evil.example', command: async () => ({}) });
  assert.equal(denied.ok, false);
  assert.equal(denied.error.code, 'origin_denied');
});

test('FRAME_INSPECTOR counts real EasyEDA schematic lowercase dictionaries', () => {
  const [result] = executeFrameInspector({
    head: { docType: '1' },
    schlib: { frame_lib_1: {}, gge1: {}, gge2: {} },
    wire: objectWithCount(86),
    netlabel: objectWithCount(30),
    netflag: objectWithCount(27),
  }, { bodyText: '' });
  assert.equal(result.docType, '1');
  assert.deepEqual(JSON.parse(JSON.stringify(result.counts)), { parts: 2, wires: 86, netlabels: 30, footprints: 0, tracks: 0, vias: 0 });
  assert.equal(result.empty_frame_cache, false);
});

test('FRAME_INSPECTOR counts real EasyEDA PCB uppercase dictionaries', () => {
  const [result] = executeFrameInspector({
    head: { docType: '3' },
    FOOTPRINT: objectWithCount(30),
    TRACK: objectWithCount(177),
    VIA: objectWithCount(39),
  }, { bodyText: '' });
  assert.equal(result.docType, '3');
  assert.deepEqual(JSON.parse(JSON.stringify(result.counts)), { parts: 0, wires: 0, netlabels: 0, footprints: 30, tracks: 177, vias: 39 });
  assert.equal(result.empty_frame_cache, false);
});

test('FRAME_INSPECTOR marks empty cache when the canvas has DOM or SVG content', () => {
  const [result] = executeFrameInspector({}, { bodyText: 'Loading EasyEDA editor', svgChildren: 2 });
  assert.equal(result.empty_frame_cache, true);
});

const realSchPath = '/Users/a1/Documents/电装实习/我的交付/esp8266_sch.json';
const realPcbPath = '/Users/a1/Documents/电装实习/我的交付/esp8266_pcb_routed.json';
test('FRAME_INSPECTOR agrees with the real ESP8266 schematic and PCB JSON', { skip: !(fs.existsSync(realSchPath) && fs.existsSync(realPcbPath)) }, () => {
  const sch = JSON.parse(fs.readFileSync(realSchPath, 'utf8'));
  const pcb = JSON.parse(fs.readFileSync(realPcbPath, 'utf8'));
  const [schResult] = executeFrameInspector(sch, { frameId: 'frame_real_schematic' });
  const [pcbResult] = executeFrameInspector(pcb, { frameId: 'frame_real_pcb' });
  assert.equal(schResult.docType, '1');
  assert.equal(schResult.counts.parts, 30);
  assert.equal(schResult.counts.wires, 86);
  assert.equal(schResult.counts.netlabels, 30);
  assert.equal(schResult.empty_frame_cache, false);
  assert.equal(pcbResult.docType, '3');
  assert.equal(pcbResult.counts.footprints, 30);
  assert.equal(pcbResult.counts.tracks, 177);
  assert.equal(pcbResult.counts.vias, 39);
  assert.equal(pcbResult.empty_frame_cache, false);
});

test('list_frames preserves hidden frames and marks empty cache diagnostics', async () => {
  const manager = await setup();
  const frames = [frame(), frame({ frameId: 'frame_hidden', visible: false, parts: 0, wires: 0, svg_children: 2, empty_frame_cache: true })];
  const reply = await manager.call('easyeda__list_frames', { tabId: 9 }, {
    origin: lceda,
    command: async (action, args, options) => {
      assert.equal(action, 'evaluate');
      assert.equal(args.tabId, 9);
      assert.equal(options.capability, 'dom');
      return { ok: true, data: { value: frames } };
    },
  });
  assert.equal(reply.ok, true);
  const listed = value(reply);
  assert.equal(listed.all_frames, 2);
  assert.equal(listed.returned_frames, 2);
  assert.equal(listed.frames[1].visible, false);
  assert.equal(listed.frames[1].empty_frame_cache, true);
});

test('wait_ready polls to success and returns a final frame summary', async () => {
  const manager = await setup();
  let probes = 0;
  const reply = await manager.call('easyeda__wait_ready', {
    tabId: 9, frameId: 'frame_sheet_demo', min_parts: 3, min_wires: 4, require_svg: true, min_svg_children: 8, timeout_ms: 1000, poll_ms: 50,
  }, {
    origin: lceda,
    command: async (action) => {
      if (action === 'evaluate') {
        probes += 1;
        return { ok: true, data: { value: probes === 1 ? [frame({ parts: 0, wires: 0, empty_frame_cache: true })] : [frame()] } };
      }
      assert.equal(action, 'wait');
      return { ok: true, data: { waited: true } };
    },
  });
  assert.equal(reply.ok, true);
  const result = value(reply);
  assert.equal(result.ready, true);
  assert.ok(result.elapsed_ms >= 0);
  assert.equal(result.frame.frameId, 'frame_sheet_demo');
  assert.ok(probes >= 2);
});

test('wait_ready times out with frame_not_ready diagnostics instead of pseudo-success', async () => {
  const manager = await setup();
  const reply = await manager.call('easyeda__wait_ready', { tabId: 9, frameId: 'frame_sheet_demo', min_parts: 3, timeout_ms: 100, poll_ms: 50 }, {
    origin: lceda,
    command: async (action) => action === 'evaluate'
      ? { ok: true, data: { value: [frame({ parts: 0, wires: 0, empty_frame_cache: true })] } }
      : { ok: true, data: { waited: true } },
  });
  assert.equal(reply.ok, true);
  const result = value(reply);
  assert.equal(result.ready, false);
  assert.equal(result.diagnostics.category, 'frame_not_ready');
  assert.equal(result.diagnostics.underlying_category, 'empty_frame_cache');
  assert.equal(result.frame.empty_frame_cache, true);
});

test('wait_ready throttles locally when command wait fails', async () => {
  const manager = await setup();
  let waits = 0;
  const started = Date.now();
  const reply = await manager.call('easyeda__wait_ready', { tabId: 9, frameId: 'frame_sheet_demo', min_parts: 3, timeout_ms: 220, poll_ms: 60 }, {
    origin: lceda,
    command: async (action) => {
      if (action === 'evaluate') return { ok: true, data: { value: [frame({ parts: 0, wires: 0, empty_frame_cache: true })] } };
      waits += 1;
      throw new Error('wait unavailable');
    },
  });
  const result = value(reply);
  assert.equal(result.ready, false);
  assert.ok(result.elapsed_ms >= 200, `elapsed=${result.elapsed_ms}`);
  assert.ok(waits >= 3);
  assert.ok(Date.now() - started >= 200);
});

test('classify_error covers EasyEDA runtime, cache, API shape, and readiness branches', async () => {
  const manager = await setup();
  const call = async (args) => value(await manager.call('easyeda__classify_error', args, { origin: lceda, command: async () => ({}) }));
  assert.equal((await call({ message: 'ratLineMgr is not defined' })).category, 'site_runtime_error');
  assert.equal((await call({ cloud_comps: 30, parts: 0 })).category, 'empty_frame_cache');
  assert.equal((await call({ message: '(projects.result || []).find is not a function' })).category, 'api_shape_mismatch');
  assert.equal((await call({ timed_out: true })).category, 'frame_not_ready');
});
