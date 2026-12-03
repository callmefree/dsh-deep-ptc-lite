import test from 'node:test';
import assert from 'node:assert/strict';
import { createCompatibilityState, markOfficialTool } from '../lib/tool-policy.mjs';
import { blankState, foldToolState, searchCatalog, STATE_EVENT } from '../lib/tool-catalog.mjs';
import { normalizeToolOverrides } from '../lib/tool-overrides.mjs';
import { DEFAULT_FOLD_TOOLS } from '../lib/model.mjs';

const def = (name, description = name, extra = {}) => ({
  name,
  description,
  parameters: { type: 'object' },
  output: { schema: {} },
  ...extra,
});

function setup(foldTools = []) {
  const official = markOfficialTool(def('read', 'Read file'), 'official');
  const office = markOfficialTool(def('office_render', 'Render office doc'), 'official-office');
  const ext = def('mcp__rea__analyze', 'Analyze binary', { deepPtc: { provider: 'dsh-plugin-rea' } });
  const live = new Map([[official.name, official], [office.name, office], [ext.name, ext]]);
  const tools = {
    get: (name, _a, admitted) => !admitted || admitted.has(name) ? live.get(name) : undefined,
    definitions: (_a, admitted) => [...live.values()].filter(d => !admitted || admitted.has(d.name)),
  };
  const session = {};
  const agent = { session };
  let durable = blankState();
  const storage = {
    read: s => s === session ? durable : blankState(),
    write: (_s, next) => { durable = next; },
  };
  const state = createCompatibilityState(tools, [], storage, {}, foldTools);
  const call = name => { const exec = { name, agent }; state.dispatched(exec); return exec; };
  return { state, agent, session, call };
}

test('folds external tools and optional foldTools patterns on demand', () => {
  const f = setup(['office_*']);
  assert.deepEqual(f.state.sdkDefinitions(f.agent).map(d => d.name), ['read']);

  const search = f.state.search(f.agent, { query: 'office' });
  assert.equal(search.layer, 'folded');
  assert.equal(search.results[0].name, 'office_render');

  const loaded = f.state.load(f.agent, ['mcp__rea__analyze', 'office_render']);
  assert.equal(loaded.loaded.length, 2);
  assert.deepEqual(f.state.sdkDefinitions(f.agent).map(d => d.name), ['read', 'office_render', 'mcp__rea__analyze']);
});

test('quarantines failing external tools per session until reset', () => {
  const f = setup();
  const exec = f.call('mcp__rea__analyze');
  f.state.observe(exec, { isError: true, error: { code: 'WORKER_UNAVAILABLE' } });
  assert.match(f.state.guard(f.call('mcp__rea__analyze')), /quarantined/);
  assert.equal(f.state.guard(f.call('read')), undefined);
  assert.equal(f.state.reset(f.agent), 1);
  assert.equal(f.state.guard(f.call('mcp__rea__analyze')), undefined);
});

test('foldToolState records and clears reports across epochs', () => {
  let state = foldToolState(blankState(), {
    type: STATE_EVENT,
    ignorable: true,
    data: { v: 1, epoch: 0, blocked: [{ name: 'ext', provider: 'p', kind: 'unavailable' }], report: null },
  });
  state = foldToolState(state, { type: 'turn/end', data: { turn: 2 } });
  assert.equal(state.report.tools[0].name, 'ext');
  state = foldToolState(state, { type: STATE_EVENT, ignorable: true, data: { ...blankState(), epoch: 1 } });
  assert.equal(state.report, null);
});

test('searchCatalog and normalizeToolOverrides validate bounds', () => {
  const rows = Array.from({ length: 10 }, (_, i) => def(`t_${i}`, 'tool description'));
  assert.equal(searchCatalog(rows, 'tool', 0, 6).results.length, 6);
  const overrides = normalizeToolOverrides([
    { tool: 'run_code', row: 'x' },
    { tool: 'schedule_create', row: 'tool-schedule', replacement: '' },
  ]);
  assert.deepEqual(overrides, [{ tool: 'schedule_create', row: 'tool-schedule', replacement: '' }]);
});

test('DEFAULT_FOLD_TOOLS folds low-frequency official tools while keeping core tools resident and unquarantinable', () => {
  const coreResident = ['run_code', 'deep_ptc_tools', 'bash', 'read', 'edit', 'write', 'glob', 'grep', 'ask_user_question', 'skill'];
  const allNames = [...coreResident, ...DEFAULT_FOLD_TOOLS];
  const live = new Map(allNames.map(name => [name, markOfficialTool(def(name, `tool ${name}`), 'official')]));
  const tools = {
    get: (name, _a, admitted) => !admitted || admitted.has(name) ? live.get(name) : undefined,
    definitions: (_a, admitted) => [...live.values()].filter(d => !admitted || admitted.has(d.name)),
  };
  const session = {};
  const agent = { session };
  let durable = blankState();
  const storage = { read: s => s === session ? durable : blankState(), write: (_s, next) => { durable = next; } };
  const state = createCompatibilityState(tools, [], storage, {}, DEFAULT_FOLD_TOOLS);

  assert.deepEqual(state.sdkDefinitions(agent).map(d => d.name), coreResident);

  const found = state.search(agent, { query: 'subagent' });
  assert.equal(found.layer, 'folded');
  assert.ok(found.results.some(r => r.name === 'subagent'));

  const loaded = state.load(agent, ['subagent', 'web_search']);
  assert.deepEqual(loaded.loaded.map(d => d.name), ['subagent', 'web_search']);
  assert.deepEqual(state.sdkDefinitions(agent).map(d => d.name), [...coreResident, 'subagent', 'web_search']);

  // Official folded tools remain protected from quarantine.
  const exec = { name: 'subagent', agent };
  state.dispatched(exec);
  state.observe(exec, { isError: true, error: { code: 'WORKER_UNAVAILABLE' } });
  assert.equal(state.guard({ name: 'subagent', agent }), undefined);
});
