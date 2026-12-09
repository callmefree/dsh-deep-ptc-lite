import test from 'node:test';
import assert from 'node:assert/strict';
import { createCompatibilityState, markOfficialTool } from '../lib/tool-policy.mjs';
import { blankState, foldToolState, searchCatalog, STATE_EVENT, toolSchema } from '../lib/tool-catalog.mjs';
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

const HOST_TOOLS_SDK = '/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-tool-registry-ptc/lib/index.js';

/** Resolve the installed `tools:sdk` renderer, or undefined outside a DSH host. */
async function importToolsSdk() {
  try {
    const { resolveHost } = await import('../lib/host.mjs');
    const url = resolveHost('@deepseek-ai/dsh-tool-registry-ptc');
    if (url !== undefined) return await import(url);
  } catch { /* fall through to the installed Harness path */ }
  try {
    return await import(HOST_TOOLS_SDK);
  } catch {
    return undefined;
  }
}

const CORE_RESIDENT = ['run_code', 'deep_ptc_tools', 'bash', 'read', 'edit', 'write', 'glob', 'grep', 'ask_user_question', 'skill'];
const RESTORED_RESIDENT = ['subagent', 'list_agents', 'send_message', 'job_list', 'job_output', 'job_kill', 'todo_write'];

function officialToolset(names) {
  const parameters = { type: 'object', properties: { target: { type: 'string', description: 'target' } } };
  const live = new Map(names.map(name => [name, markOfficialTool(def(name, `tool ${name}`, { parameters }), 'official')]));
  const tools = {
    get: (name, _a, admitted) => !admitted || admitted.has(name) ? live.get(name) : undefined,
    definitions: (_a, admitted) => [...live.values()].filter(d => !admitted || admitted.has(d.name)),
  };
  const session = {};
  const agent = { session };
  let durable = blankState();
  const storage = { read: s => s === session ? durable : blankState(), write: (_s, next) => { durable = next; } };
  return { agent, live, state: createCompatibilityState(tools, [], storage, {}, DEFAULT_FOLD_TOOLS) };
}

test('DEFAULT_FOLD_TOOLS folds low-frequency official tools while keeping delegation, jobs and todo resident', () => {
  const { agent, state } = officialToolset([...CORE_RESIDENT, ...RESTORED_RESIDENT, ...DEFAULT_FOLD_TOOLS]);

  // Restored built-ins are resident: no search+load round trip, same as wait_agent.
  assert.deepEqual(state.sdkDefinitions(agent).map(d => d.name), [...CORE_RESIDENT, ...RESTORED_RESIDENT]);

  const found = state.search(agent, { query: 'office' });
  assert.equal(found.layer, 'folded');
  assert.deepEqual(found.results.map(r => r.name).sort(), ['office_convert', 'office_recalculate', 'office_render']);

  const loaded = state.load(agent, ['office_render', 'web_search']);
  assert.deepEqual(loaded.loaded.map(d => d.name), ['office_render', 'web_search']);
  assert.deepEqual(state.sdkDefinitions(agent).map(d => d.name), [...CORE_RESIDENT, ...RESTORED_RESIDENT, 'web_search', 'office_render']);

  // Official folded tools remain protected from quarantine.
  const exec = { name: 'office_render', agent };
  state.dispatched(exec);
  state.observe(exec, { isError: true, error: { code: 'WORKER_UNAVAILABLE' } });
  assert.equal(state.guard({ name: 'office_render', agent }), undefined);
});

test('tools:sdk declares the restored built-ins complete alongside wait_agent and interrupt_agent', async t => {
  const renderer = await importToolsSdk();
  if (renderer === undefined) return t.skip('installed Harness provides no tools:sdk renderer');
  const companions = ['wait_agent', 'interrupt_agent'];
  const { agent, live, state } = officialToolset([...CORE_RESIDENT, ...RESTORED_RESIDENT, ...DEFAULT_FOLD_TOOLS, ...companions]);
  const selected = state.sdkDefinitions(agent).map(def => toolSchema(def));
  const text = renderer.renderToolsSdk(selected, 'function-body');
  for (const name of [...RESTORED_RESIDENT, ...companions]) {
    assert.ok(live.has(name));
    assert.match(text, new RegExp(`^  ${name}: \\{`, 'mu'), `${name} declared in ToolArgsMap`);
    assert.match(text, new RegExp(`^  ${name}: `, 'mu'), `${name} declared in ToolOutputMap`);
  }
  for (const name of DEFAULT_FOLD_TOOLS) {
    assert.doesNotMatch(text, new RegExp(`^  ${name}: `, 'mu'), `${name} stays folded`);
  }
});

test('toolDefinitions and findToolDefinition resolve bindings via selectBaseRoot when tools.definitions is absent', async () => {
  const { toolDefinitions, findToolDefinition } = await import('../lib/tool-policy.mjs');
  const readDef = def('read', 'read file');
  const mcpDef = def('mcp__openviking__find', 'find memory', { deepPtc: { provider: 'mcp:openviking' } });
  const runCodeDef = def('run_code', 'run code');
  const root = {
    bindings: () => [readDef, mcpDef],
    binding: name => (name === 'read' ? readDef : name === 'mcp__openviking__find' ? mcpDef : undefined),
  };
  const tools = {
    get: name => (name === 'run_code' ? runCodeDef : undefined),
    getAll: () => [runCodeDef],
    selectBaseRoot: () => root,
  };
  assert.deepEqual(toolDefinitions(tools, {}), [readDef, mcpDef]);
  assert.equal(findToolDefinition(tools, 'run_code', {}), runCodeDef);
  assert.equal(findToolDefinition(tools, 'mcp__openviking__find', {}), mcpDef);
  assert.equal(findToolDefinition(tools, 'missing', {}), undefined);
});

test('folds dsh-mcp-client mcp__* definitions that carry no deepPtc or static directory attribution', () => {
  const mcpFind = {
    name: 'mcp__openviking__find',
    description: 'Fast semantic retrieval',
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    output: {
      schema: {
        type: 'object',
        properties: { content: { type: 'array', items: {} }, structuredContent: {} },
        required: ['content'],
        additionalProperties: false,
      },
      render: () => [{ type: 'text', text: '' }],
    },
    execute: async () => ({ content: [], structuredContent: {} }),
    projectContent: () => undefined,
  };
  const readDef = markOfficialTool(def('read', 'read file'), 'official');
  const live = new Map([['read', readDef], ['mcp__openviking__find', mcpFind]]);
  const root = {
    bindings: () => [...live.values()],
    binding: name => live.get(name),
  };
  const tools = {
    get: () => undefined,
    selectBaseRoot: () => root,
  };
  const session = {};
  const agent = { session };
  let durable = blankState();
  const storage = { read: s => (s === session ? durable : blankState()), write: (_s, next) => { durable = next; } };
  const emptyDirectory = { isOfficial: () => false, isExternal: () => false, providerOf: () => undefined };
  const state = createCompatibilityState(tools, [], storage, emptyDirectory, DEFAULT_FOLD_TOOLS);

  assert.deepEqual(state.sdkDefinitions(agent).map(d => d.name), ['read']);
  const found = state.search(agent, { query: 'openviking' });
  assert.deepEqual(found.results.map(r => r.name), ['mcp__openviking__find']);
  const loaded = state.load(agent, ['mcp__openviking__find']);
  assert.deepEqual(loaded.loaded.map(d => d.name), ['mcp__openviking__find']);
  assert.deepEqual(state.sdkDefinitions(agent).map(d => d.name), ['read', 'mcp__openviking__find']);
  assert.equal(loaded.loaded[0].parameters.properties.limit, undefined);
});

test('installToolCompatibility defaults limit=3 on mcp__openviking__find/search without overriding explicit limit and annotates schema', async () => {
  const { installToolCompatibility, applyToolSchemaDefaults } = await import('../lib/tool-policy.mjs');
  const findParams = {
    type: 'object',
    properties: {
      query: { type: 'string' },
      limit: { type: 'integer', description: 'Max results' },
    },
    required: ['query'],
  };
  const mcpFind = def('mcp__openviking__find', 'find', { parameters: findParams });
  const mcpSearch = def('mcp__openviking__search', 'search', { parameters: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer' } } } });
  const live = new Map([['mcp__openviking__find', mcpFind], ['mcp__openviking__search', mcpSearch]]);
  const listeners = new Map();
  const ctx = {
    tools: {
      get: name => live.get(name),
      definitions: () => [...live.values()],
      guard: () => () => {},
    },
    systemPrompt: { section: () => () => {}, context: () => () => {} },
    on: (ev, fn) => { (listeners.get(ev) ?? listeners.set(ev, []).get(ev)).push(fn); },
    effect: () => () => {},
    logger: { warn: () => {} },
  };
  const state = installToolCompatibility(ctx, { enabled: true, foldTools: DEFAULT_FOLD_TOOLS });
  const loaded = state.load({ session: {} }, ['mcp__openviking__find', 'mcp__openviking__search']);
  assert.equal(loaded.loaded[0].parameters.properties.limit.default, 3);
  assert.match(loaded.loaded[0].parameters.properties.limit.description, /默认 3/u);
  assert.equal(loaded.loaded[1].parameters.properties.limit.default, 3);
  assert.equal(loaded.loaded[1].parameters.properties.limit.description, '默认 3');
  assert.equal(findParams.properties.limit.default, undefined, 'source schema must not be mutated');
  assert.equal(applyToolSchemaDefaults({ name: 'other', parameters: findParams }).parameters, findParams);

  const [execHook] = listeners.get('tools/execute');
  const runDispatch = async (name, rawArgs) => {
    const frozen = Object.freeze({ ...rawArgs });
    const exec = { name, agent: { session: {} }, arguments: frozen };
    let seen;
    await execHook(exec, async () => {
      seen = exec.arguments;
      return { isError: false, content: [] };
    });
    assert.equal(exec.arguments, frozen, 'exec.arguments restored after dispatch');
    return seen;
  };
  assert.deepEqual(await runDispatch('mcp__openviking__find', { query: 'abc' }), { query: 'abc', limit: 3 });
  assert.deepEqual(await runDispatch('mcp__openviking__search', { query: 'abc', limit: null }), { query: 'abc', limit: 3 });
  assert.deepEqual(await runDispatch('mcp__openviking__find', { query: 'abc', limit: 10 }), { query: 'abc', limit: 10 });
  assert.deepEqual(await runDispatch('mcp__openviking__search', { query: 'abc', limit: 1 }), { query: 'abc', limit: 1 });
});
