import { DIRECTORY_TOOL, blankState, toolSchema, searchCatalog } from './tool-catalog.mjs';
import { staysResident } from './resident.mjs';

const officialDefinitions = new WeakMap();
const validName = name => typeof name === 'string' && name.length > 0 && name.length <= 256 && !/[\u0000-\u001f]/u.test(name);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** List all tool definitions (or PTC bindings) visible to `agent`. */
export function toolDefinitions(tools, agent, stepOrSet) {
  if (!tools) return [];
  if (typeof tools.definitions === 'function') return tools.definitions(agent, stepOrSet);
  if (typeof tools.selectBaseRoot === 'function') {
    let root;
    try { root = tools.selectBaseRoot(agent); } catch { return []; }
    if (typeof root?.bindings === 'function') return root.bindings(agent, stepOrSet);
    if (typeof root?.getAll === 'function') return root.getAll(agent);
  }
  if (typeof tools.getAll === 'function') {
    try { return tools.getAll(agent); } catch { return []; }
  }
  return [];
}

/** Resolve a single tool definition (or PTC binding) by name for `agent`. */
export function findToolDefinition(tools, name, agent, stepOrSet) {
  if (!tools) return undefined;
  try {
    const direct = tools.get?.(name, agent, stepOrSet);
    if (direct !== undefined) return direct;
  } catch { /* fall through to root bindings */ }
  if (typeof tools.selectBaseRoot === 'function') {
    let root;
    try { root = tools.selectBaseRoot(agent); } catch { return undefined; }
    if (typeof root?.binding === 'function') return root.binding(name, agent, stepOrSet);
    if (typeof root?.bindings === 'function') return root.bindings(agent, stepOrSet).find(def => def.name === name);
  }
  return undefined;
}

export function markOfficialTool(definition, provider = 'official PTC') {
  officialDefinitions.set(definition, provider);
  return definition;
}
export function isOfficialTool(definition) { return officialDefinitions.has(definition); }
export function officialToolSource(definition) { return officialDefinitions.get(definition); }

export const DEFAULT_TOOL_ARG_DEFAULTS = Object.freeze({
  mcp__openviking__find: Object.freeze({ limit: 3 }),
  mcp__openviking__search: Object.freeze({ limit: 3 }),
});

/** Return an updated frozen args object with missing/null default fields filled, or undefined if unchanged. */
export function applyToolArgDefaults(name, args) {
  const defaults = DEFAULT_TOOL_ARG_DEFAULTS[name];
  if (!defaults || !args || typeof args !== 'object' || Array.isArray(args)) return undefined;
  let next;
  for (const [key, fallback] of Object.entries(defaults)) {
    if (args[key] === undefined || args[key] === null) {
      next ??= { ...args };
      next[key] = fallback;
    }
  }
  return next ? Object.freeze(next) : undefined;
}

/** Annotate a projected tool schema with runtime arg defaults without mutating the source definition. */
export function applyToolSchemaDefaults(schema) {
  const defaults = DEFAULT_TOOL_ARG_DEFAULTS[schema?.name];
  const props = schema?.parameters?.properties;
  if (!defaults || !props || typeof props !== 'object') return schema;
  let nextProps;
  for (const [key, fallback] of Object.entries(defaults)) {
    const prop = props[key];
    if (!prop || typeof prop !== 'object') continue;
    const desc = typeof prop.description === 'string' ? prop.description : '';
    const note = `默认 ${fallback}`;
    const nextDesc = desc.includes(note) ? desc : desc ? `${desc}（${note}）` : note;
    nextProps ??= { ...props };
    nextProps[key] = { ...prop, default: fallback, description: nextDesc };
  }
  if (!nextProps) return schema;
  return { ...schema, parameters: { ...schema.parameters, properties: nextProps } };
}

export const compatibilityPolicy = `## Folded built-in & external tool discovery
- Folded built-in tools (currently: create_goal, get_goal, update_goal, present, subagent_fork, apply_patch, list_mcp_resources, list_mcp_resource_templates, read_mcp_resource, web_search, web_fetch, office_convert, office_recalculate, office_render) and external plugin/MCP tools are never removed: search them with \`deep_ptc_tools\` (\`action: "search"\`), then \`load\` only the tools you need before calling them.
- If an external tool fails repeatedly or is unavailable, it is quarantined for this session: do not retry or diagnose it unless asked; switch to a working equivalent or official tool.
- Check necessary task state before replacing a partial mutation, and briefly note quarantined tools at completion.`;

const httpStatus = codes => String.raw`\b(?:status(?: ?code)?|https?(?:/[\d.]+)?)\W{0,3}(?:${codes})\b`;
const pattern = (...alternatives) => new RegExp(alternatives.join('|'), 'iu');

const MISSING_MODULE_TEXT = /cannot find (?:module|package)|err_module_not_found/iu;
const MISSING_MODULE_CODES = new Set(['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND']);
const DEFECT_TEXT = /is not a (?:function|constructor)|not implemented|cannot read propert(?:y|ies) of (?:undefined|null)/iu;
const DENIED_TEXT = pattern('permission denied|eacces|eperm|forbidden|unauthori[sz]ed', httpStatus('40[13]'));
const MISSING_COMMAND_TEXT = /command not found|not recognized as an internal or external command|is not recognized as the name of a cmdlet/iu;
const INPUT_TEXT = pattern('enoent|no such file|not found|does not exist|invalid|missing required|bad request', httpStatus('40[04]'));
const EDIT_CONFLICT_CODES = new Set(['REVISION_CONFLICT', 'STALE_REVISION', 'ETAG_MISMATCH', 'PRECONDITION_FAILED']);
const EDIT_CONFLICT_TEXT = /\brevision conflict(?=\s*[:：]|$)|\bstale revision\b|\betag mismatch\b|(?:画布|文件|文档)已被其他编辑器修改/iu;
const TEMPORARY_TEXT = pattern(
  'timed? ?out|timeout|etimedout|econnreset|econnrefused|eai_again|enotfound|socket hang up|network|fetch failed',
  'rate.?limit|too many requests|temporar|try again|overloaded',
  httpStatus('429|50[234]'),
);

export const QUARANTINE_STRIKES = 3;
const IMMEDIATE = new Set(['unavailable', 'partial']);

export function classifyToolOutcome(exec, result) {
  if (exec.signal?.aborted) return { kind: 'cancelled', effect: 'unknown' };
  const value = object(result?.value) ? result.value : undefined;
  if (value?.cancelled === true || ['cancelled', 'aborted'].includes(value?.status)) return { kind: 'cancelled', effect: 'unknown' };
  if (value?.sandbox?.denied === true) return { kind: 'denied', effect: 'unknown' };
  const failure = object(value?.failure) ? value.failure : undefined;
  if (!result?.isError && !failure) {
    return value?.kind === 'foreground' && typeof value.exitCode === 'number' && value.exitCode !== 0
      ? { kind: 'command', effect: 'unknown' } : undefined;
  }
  const rawCode = result?.error?.info?.code ?? result?.error?.code ?? failure?.code;
  const code = typeof rawCode === 'string' && /^[A-Z0-9_:-]{1,96}$/u.test(rawCode) ? rawCode : '';
  const effect = ['none', 'unknown', 'partial', 'completed'].includes(failure?.effectState) ? failure.effectState : 'unknown';
  const status = typeof value?.status === 'string' ? value.status.toLowerCase() : '';
  if (/ABORT|CANCEL/u.test(code) || status === 'cancelled') return { kind: 'cancelled', effect };
  if (/DENIED|FORBIDDEN|POLICY|APPROVAL|PERMISSION|EACCES|EPERM|READ_ONLY/u.test(code)) return { kind: 'denied', effect };
  const message = String(result?.error?.message ?? failure?.message ?? '');
  if (MISSING_MODULE_CODES.has(code)) return { kind: 'unavailable', effect };
  if ((code === 'ENOENT' || code === '') && /\bspawn(?:sync)?\b[^\n]*\bENOENT\b/iu.test(message)) return { kind: 'unavailable', effect };
  if (MISSING_COMMAND_TEXT.test(message)) return { kind: 'failure', effect };
  if (/ARGUMENT|INVALID_ARGS|VALIDATION|ENOENT|NOT_FOUND/u.test(code) && code !== 'UNKNOWN_TOOL') return { kind: 'input', effect };
  if (status === 'partial') return { kind: 'partial', effect };
  if (/UNKNOWN_TOOL|UNAVAILABLE|WORKER_MISSING|RUNTIME_MISSING/u.test(code) || status === 'unavailable') return { kind: 'unavailable', effect };
  if (effect !== 'partial' && EDIT_CONFLICT_CODES.has(code)) return { kind: 'input', effect };
  if (code) return { kind: /TIMEOUT|RATE|BUSY|OVERLOAD/u.test(code) ? 'temporary' : 'failure', effect };
  if (MISSING_MODULE_TEXT.test(message)) return { kind: 'unavailable', effect };
  if (DEFECT_TEXT.test(message)) return { kind: 'failure', effect };
  if (DENIED_TEXT.test(message)) return { kind: 'denied', effect };
  if (TEMPORARY_TEXT.test(message)) return { kind: 'temporary', effect };
  if (INPUT_TEXT.test(message) || (effect !== 'partial' && EDIT_CONFLICT_TEXT.test(message))) return { kind: 'input', effect };
  return { kind: 'failure', effect };
}

export function normalizePreferences(preferences = []) {
  if (!Array.isArray(preferences) || preferences.length > 32) {
    throw new Error('toolPreferences must be an array with at most 32 entries');
  }
  const seen = new Set();
  return preferences.map(row => {
    if (!object(row) || !validName(row.preferred) || row.preferred === 'run_code'
      || !Array.isArray(row.fallback) || row.fallback.length === 0 || row.fallback.length > 12
      || row.fallback.some(name => !validName(name) || name === 'run_code' || name === row.preferred)
      || seen.has(row.preferred)) {
      throw new Error('Each tool preference needs a unique preferred tool and 1–12 distinct fallback names');
    }
    if (new Set(row.fallback).size !== row.fallback.length) throw new Error('Duplicate fallback names in toolPreferences');
    seen.add(row.preferred);
    return { preferred: row.preferred, fallback: [...row.fallback] };
  });
}

function makeFoldMatcher(foldTools = []) {
  const exact = new Set();
  const prefixes = [];
  for (const item of foldTools) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed === 'run_code' || trimmed === DIRECTORY_TOOL) continue;
    if (trimmed.endsWith('*')) prefixes.push(trimmed.slice(0, -1));
    else exact.add(trimmed);
  }
  return name => exact.has(name) || prefixes.some(prefix => name.startsWith(prefix));
}

export function createCompatibilityState(tools, preferences = [], storage = {}, directory = {}, foldTools = []) {
  const routes = normalizePreferences(preferences);
  const matchesFold = makeFoldMatcher(foldTools);
  let sessions = new WeakMap();
  let calls = new WeakMap();
  const sessionOf = agent => object(agent?.session) ? agent.session : agent;

  function entry(agent) {
    if (storage.read && !object(agent?.session)) return undefined;
    const session = sessionOf(agent);
    if (!object(session)) return undefined;
    const stored = storage.read?.(session);
    let row = sessions.get(session);
    if (!row) {
      row = { state: stored ?? blankState(), selected: new Set(), strikes: new Map() };
      sessions.set(session, row);
    } else if (stored && stored !== row.state) {
      if (stored.epoch !== row.state.epoch) {
        row.selected.clear();
        row.strikes.clear();
      }
      row.state = stored;
    }
    return row;
  }

  function save(agent, row, state) {
    storage.write?.(sessionOf(agent), state);
    row.state = state;
  }

  const definitions = (agent, toolSet) => toolDefinitions(tools, agent, toolSet).filter(def => validName(def.name));
  const foreign = provider => typeof provider === 'string' && !provider.startsWith('@deepseek-ai/');
  const declaredProvider = def => typeof def?.deepPtc?.provider === 'string' ? def.deepPtc.provider : undefined;
  const official = def => !!def && (isOfficialTool(def)
    || (!foreign(declaredProvider(def)) && directory.isOfficial?.(def.name) === true));
  const isMcpTool = def => typeof def?.name === 'string' && def.name.startsWith('mcp__');
  const external = def => !!def && !official(def) && (declaredProvider(def) !== undefined
    || directory.isExternal?.(def.name) === true
    || foreign(directory.providerOf?.(def.name))
    || isMcpTool(def));
  const resident = def => staysResident(def, directory.providerOf?.(def?.name) ?? '');
  const folded = def => !!def && def.name !== DIRECTORY_TOOL && def.name !== 'run_code'
    && ((external(def) && !resident(def)) || matchesFold(def.name));

  const protectedName = (agent, name) => {
    const def = findToolDefinition(tools, name, agent);
    if (def && resident(def)) return true;
    return def ? !external(def) : directory.isOfficial?.(name) === true;
  };

  const usableState = agent => {
    const state = entry(agent)?.state ?? blankState();
    const usable = rows => rows.filter(row => !protectedName(agent, row.name));
    const blockedRows = usable(state.blocked);
    const reported = state.report ? usable(state.report.tools) : [];
    if (blockedRows.length === state.blocked.length && reported.length === (state.report?.tools.length ?? 0)) return state;
    return { ...state, blocked: blockedRows, report: state.report ? { ...state.report, tools: reported } : null };
  };

  const blocked = (agent, name) => !protectedName(agent, name)
    && entry(agent)?.state.blocked.some(row => row.name === name) === true;

  const providerOf = def => officialDefinitions.get(def)
    ?? declaredProvider(def)?.slice(0, 160)
    ?? directory.providerOf?.(def?.name)
    ?? (isMcpTool(def) ? `mcp:${def.name.slice(5).split('__')[0] || 'server'}` : undefined)
    ?? 'unknown plugin';

  const remember = (row, name) => {
    row.selected.delete(name);
    row.selected.add(name);
    if (row.selected.size > 12) row.selected.delete(row.selected.values().next().value);
  };

  const api = {
    dispatched(exec) {
      const row = entry(exec.agent);
      if (!row || calls.has(exec)) return;
      const cleaned = usableState(exec.agent);
      if (cleaned !== row.state) save(exec.agent, row, cleaned);
      const definition = findToolDefinition(tools, exec.name, exec.agent, exec.toolStep ?? exec.toolSet);
      calls.set(exec, { epoch: row.state.epoch, definition, official: !external(definition), provider: providerOf(definition) });
    },
    guard(exec) {
      return blocked(exec.agent, exec.name)
        ? `Deep PTC Lite: ${JSON.stringify(exec.name)} is quarantined in this session. Use an equivalent or /deep-ptc-lite-reset-tools.`
        : undefined;
    },
    observe(exec, result) {
      const call = calls.get(exec);
      if (!call?.definition || call.official || resident(call.definition) || exec.name === DIRECTORY_TOOL || exec.name === 'run_code') return;
      const row = entry(exec.agent);
      if (!row || call.epoch !== row.state.epoch || blocked(exec.agent, exec.name)) return;
      const outcome = classifyToolOutcome(exec, result);
      if (!outcome) { row.strikes.delete(exec.name); return; }
      if (['denied', 'cancelled', 'command', 'input'].includes(outcome.kind)) return;
      if (!IMMEDIATE.has(outcome.kind)) {
        const strikes = (row.strikes.get(exec.name) ?? 0) + 1;
        row.strikes.set(exec.name, strikes);
        if (strikes < QUARANTINE_STRIKES) return;
      }
      const failure = { name: exec.name, provider: call.provider, kind: outcome.kind };
      save(exec.agent, row, { ...row.state, blocked: [...row.state.blocked, failure] });
      row.strikes.delete(exec.name);
      row.selected.delete(exec.name);
    },
    reset(agent) {
      const row = entry(agent);
      if (!row) throw new Error('No conversation is active');
      const count = row.state.blocked.length;
      save(agent, row, { ...blankState(), epoch: row.state.epoch + 1 });
      row.selected.clear();
      row.strikes.clear();
      return count;
    },
    status(agent) { return usableState(agent); },
    sdkDefinitions(agent, toolSet, compact = true) {
      const row = entry(agent);
      const excluded = new Set(usableState(agent).blocked.map(item => item.name));
      return definitions(agent, toolSet).filter(def => !excluded.has(def.name)
        && (!compact || !folded(def) || row?.selected.has(def.name)));
    },
    search(agent, args, toolSet) {
      const excluded = new Set(usableState(agent).blocked.map(item => item.name));
      const visible = definitions(agent, toolSet).filter(def => def.name !== DIRECTORY_TOOL && !excluded.has(def.name));
      const foldedTools = visible.filter(folded);
      const result = searchCatalog(foldedTools, args.query, args.offset, args.limit);
      if (result.total) return { layer: 'folded', ...result };
      const baseline = searchCatalog(visible.filter(official), args.query, args.offset, args.limit);
      if (baseline.total) return { layer: 'official', ...baseline };
      const other = visible.filter(def => !folded(def) && !official(def));
      return { layer: 'other', ...searchCatalog(other, args.query, args.offset, args.limit) };
    },
    load(agent, names, toolSet) {
      if (!Array.isArray(names) || names.length < 1 || names.length > 6 || names.some(name => !validName(name))) {
        throw new Error('Load 1–6 exact tool names');
      }
      const live = new Map(definitions(agent, toolSet).map(def => [def.name, def]));
      const row = entry(agent);
      if (!row) throw new Error('No conversation is active');
      let budget = 16000;
      const loaded = [], unavailable = [], deferred = [];
      for (const name of new Set(names)) {
        const def = live.get(name);
        if (!def || blocked(agent, name) || name === DIRECTORY_TOOL) { unavailable.push(name); continue; }
        const schema = applyToolSchemaDefaults(toolSchema(def));
        const size = Buffer.byteLength(JSON.stringify(schema), 'utf8');
        remember(row, name);
        if (size > budget) { deferred.push(name); continue; }
        budget -= size;
        loaded.push(schema);
      }
      return {
        loaded, unavailable, deferred, nextStep: true,
        note: 'Deferred names are selected and will appear in full in the next host SDK.',
      };
    },
    text({ scope: agent, toolSet } = {}) {
      if (!object(agent)) return '';
      const row = entry(agent);
      if (!row) return '';
      const state = usableState(agent);
      const lines = [];
      if (state.blocked.length) {
        lines.push('Quarantined tools for this session (do not retry; report briefly at completion):');
        lines.push(JSON.stringify(state.blocked.slice(0, 8).map(({ name, provider }) => ({ name, provider }))));
        if (state.blocked.length > 8) lines.push(`${state.blocked.length} tools total.`);
      }
      const available = routes.length ? new Set(definitions(agent, toolSet).map(def => def.name)) : new Set();
      for (const route of routes) {
        if (available.has(route.preferred) && !blocked(agent, route.preferred)) {
          lines.push(`Prefer ${JSON.stringify(route.preferred)}; fallback: ${JSON.stringify(route.fallback.filter(n => available.has(n) && !blocked(agent, n)))}.`);
        }
      }
      return lines.join('\n');
    },
    dispose() { sessions = new WeakMap(); calls = new WeakMap(); },
  };
  return api;
}

export function failOpen(ctx, label, fn, fallback) {
  let warned = false;
  return (...args) => {
    try {
      return fn(...args);
    } catch (error) {
      if (!warned) {
        warned = true;
        ctx.logger?.warn?.('Deep PTC Lite: %s failed (%s); continuing without it', label, error?.message);
      }
      return fallback;
    }
  };
}

export function installToolCompatibility(ctx, { enabled = true, preferences = [], storage, directory, foldTools = [] } = {}) {
  if (!enabled) return;
  const state = createCompatibilityState(ctx.tools, preferences, storage, directory, foldTools);
  const guard = failOpen(ctx, 'tool quarantine check', exec => state.guard(exec));
  const dispatched = failOpen(ctx, 'tool call tracking', exec => state.dispatched(exec));
  ctx.systemPrompt.section({ name: 'deep-ptc-lite:tool-compatibility', order: 10194, text: compatibilityPolicy });
  ctx.systemPrompt.context({ name: 'deep-ptc-lite:tool-recovery', order: 122, text: failOpen(ctx, 'tool recovery context', context => state.text(context), '') });
  ctx.tools.guard(guard);
  ctx.on('tools/execute', (exec, next) => {
    const reason = guard(exec);
    if (reason) return Promise.resolve({ isError: true, error: { message: reason }, content: [{ type: 'text', text: reason }] });
    dispatched(exec);
    const hasArguments = exec && Object.prototype.hasOwnProperty.call(exec, 'arguments');
    const rawArgs = hasArguments ? exec.arguments : exec?.args;
    const defaulted = applyToolArgDefaults(exec?.name, rawArgs);
    if (defaulted === undefined) return next();
    const field = hasArguments ? 'arguments' : 'args';
    exec[field] = defaulted;
    return Promise.resolve(next()).finally(() => {
      if (exec[field] === defaulted) exec[field] = rawArgs;
    });
  });
  ctx.on('tools/result', failOpen(ctx, 'tool result tracking', (exec, result) => state.observe(exec, result)));
  ctx.effect(() => () => state.dispose());
  return state;
}
