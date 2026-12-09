import baseSnapshot from './base-snapshot.json' with { type: 'json' };
import { LEAN_PERSONA } from './persona.mjs';
import { PRESET_ID } from './session-kind.mjs';
import { normalizePreferences } from './tool-policy.mjs';
import { normalizeToolOverrides } from './tool-overrides.mjs';

export const DEFAULT_FOREGROUND_SECONDS = 30;
export const QUESTION_SECONDS = 120;
export const BASE_SNAPSHOT = baseSnapshot;

export const PRESET_META = {
  id: PRESET_ID,
  name: 'Deep PTC Lite',
  order: 22,
};

/**
 * Low-frequency official built-in tools folded into `deep_ptc_tools` by default.
 * Delegation (subagent/list_agents/send_message), background jobs
 * (job_list/job_output/job_kill) and todo_write stay resident: agents must reach them
 * without a search+load round trip. Folding never removes a tool.
 */
export const DEFAULT_FOLD_TOOLS = [
  // Long-horizon goals, tasks & deliverables, and low-frequency variants
  'create_goal',
  'get_goal',
  'update_goal',
  'present',
  'subagent_fork',
  'apply_patch',
  // MCP resources
  'list_mcp_resources',
  'list_mcp_resource_templates',
  'read_mcp_resource',
  // Web
  'web_search',
  'web_fetch',
  // Office documents (activate the office skill, then load on demand)
  'office_convert',
  'office_recalculate',
  'office_render',
];

const LITE_TRIM_IDS = new Set([
  'tool-schedule',
  'workflow-ptc',
  'tool-workflow',
  'tool-cordis',
  'tool-plugin-manager',
  'tool-plugin-market',
]);

const LITE_TRIM_NAMES = new Set([
  '@deepseek-ai/dsh-tool-schedule',
  '@deepseek-ai/dsh-workflow-ptc',
  '@deepseek-ai/dsh-tool-workflow',
  '@deepseek-ai/dsh-tool-cordis',
  '@deepseek-ai/dsh-plugin-manager/tools',
  '@deepseek-ai/dsh-plugin-market/tools',
]);

const SHELL_TOOLS = {
  bash: { ids: ['tool-bash'], names: ['@deepseek-ai/dsh-tool-bash'] },
  pwsh: { ids: ['tool-pwsh'], names: ['@deepseek-ai/dsh-tool-pwsh'] },
};

const SHELL_EXECUTOR_NAMES = [
  '@deepseek-ai/dsh-bash-local',
  '@deepseek-ai/dsh-bash-sandbox',
  '@deepseek-ai/dsh-pwsh-local',
  '@deepseek-ai/dsh-pwsh-sandbox',
];

const SHELL_ROWS = {
  ids: [...SHELL_TOOLS.bash.ids, ...SHELL_TOOLS.pwsh.ids],
  names: [...SHELL_TOOLS.bash.names, ...SHELL_TOOLS.pwsh.names, ...SHELL_EXECUTOR_NAMES],
};

const PERSONA_ROW = { ids: ['persona'], names: ['@deepseek-ai/dsh-persona'] };
const SUBAGENT_ROW = { ids: ['tool-subagent'], names: ['@deepseek-ai/dsh-tool-subagent'] };

const WRAP_TARGETS = [
  {
    key: 'tool-jobs',
    upstreamName: '@deepseek-ai/dsh-tool-jobs',
    replacement: 'dsh-deep-ptc-lite/jobs-tool',
    options: milliseconds => ({ waitTimeoutMs: milliseconds, maxWaitTimeoutMs: milliseconds }),
  },
  {
    key: 'tool-ask-user',
    upstreamName: '@deepseek-ai/dsh-tool-ask-user',
    replacement: 'dsh-deep-ptc-lite/question-tool',
    options: (_ms, opts) => ({ mode: 'timed', timeout: Number.isInteger(opts?.questionSeconds) ? opts.questionSeconds : QUESTION_SECONDS }),
  },
];

export function normalizeForegroundSeconds(value = DEFAULT_FOREGROUND_SECONDS) {
  if (!Number.isInteger(value) || value < 5 || value > 600) {
    throw new Error('Foreground wait must be a whole number of seconds from 5 to 600');
  }
  return value;
}

export function presetDescription(status) {
  if (status?.kind === 'safe') {
    const reason = typeof status.reason === 'string' ? status.reason.replace(/\s+/gu, ' ').trim() : '';
    return reason ? `Deep PTC Lite · Safe mode: ${reason.slice(0, 240)}` : 'Deep PTC Lite · Safe mode';
  }
  return status?.kind === 'official'
    ? 'Deep PTC Lite · Official shell'
    : 'Deep PTC Lite · Lite PTC with steerable waits & reachability guard';
}

export function walkRows(rows, visit) {
  if (!Array.isArray(rows)) return;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (!row || typeof row !== 'object') continue;
    visit(row, rows, index);
    if (row.group === true && Array.isArray(row.config)) walkRows(row.config, visit);
  }
}

function findRow(rows, { ids = [], names = [] }) {
  let found;
  walkRows(rows, row => {
    if (found !== undefined) return;
    if (names.includes(row.name) || ids.includes(row.id)) found = row;
  });
  return found;
}

function rowIds(plugins, into = new Set()) {
  walkRows(plugins, row => {
    if (typeof row.id === 'string') into.add(row.id);
  });
  return into;
}

function uniqueRowId(plugins, preferred) {
  const taken = rowIds(plugins);
  if (!taken.has(preferred)) return preferred;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${preferred}-${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function removeRows(rows, predicate) {
  if (!Array.isArray(rows)) return [];
  const removed = [];
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (!row || typeof row !== 'object') continue;
    if (row.group === true && Array.isArray(row.config)) {
      removed.push(...removeRows(row.config, predicate));
    }
    if (predicate(row)) {
      removed.push(row.id ?? row.name);
      rows.splice(index, 1);
    }
  }
  return removed;
}

function applyLiteTrimming(plugins) {
  const removed = removeRows(plugins, row =>
    row.group !== true && (LITE_TRIM_IDS.has(row.id) || LITE_TRIM_NAMES.has(row.name)));
  walkRows(plugins, row => {
    if (row.group !== true && (SUBAGENT_ROW.ids.includes(row.id) || SUBAGENT_ROW.names.includes(row.name))) {
      row.config = { ...(row.config ?? {}), modelDiscovery: false };
    }
  });
  return removed;
}

function applyToolOverrides(plugins, overrides) {
  if (overrides.length === 0) return;
  const disabledIds = new Set(overrides.map(entry => entry.row).filter(Boolean));
  walkRows(plugins, row => {
    if (row.group !== true && disabledIds.has(row.id)) row.disabled = true;
  });
  plugins.push({
    id: uniqueRowId(plugins, 'tool-overrides'),
    name: 'dsh-deep-ptc-lite/tool-overrides',
    config: { overrides },
  });
}

function isShellRow(row) {
  return row.group !== true && (SHELL_ROWS.names.includes(row.name) || SHELL_ROWS.ids.includes(row.id));
}

/**
 * Derive the `deep-ptc-lite` preset from the installed official `ptc` composition.
 */
export function deriveDeepPtcLite(upstream, options = {}, platform = process.platform) {
  if (!upstream || !Array.isArray(upstream.plugins) || upstream.plugins.length === 0) {
    throw new Error('official PTC preset carries no plugin rows');
  }
  for (const row of upstream.plugins) {
    if (!row || typeof row !== 'object' || typeof row.name !== 'string') {
      throw new Error('official PTC preset has a malformed plugin row');
    }
  }

  const foregroundSeconds = normalizeForegroundSeconds(options.foregroundSeconds);
  const foregroundMs = foregroundSeconds * 1000;
  const maxPollsPerProgram = Number.isInteger(options.maxPollsPerProgram) ? options.maxPollsPerProgram : 3;
  const maxQuestionSeconds = Number.isInteger(options.maxQuestionSeconds) ? options.maxQuestionSeconds : 300;
  const liteTrimming = options.liteTrimming !== false;
  const toolPreferences = normalizePreferences(options.toolPreferences);
  const overrides = normalizeToolOverrides(options.toolOverrides);
  const rawFoldTools = options.foldTools === undefined ? DEFAULT_FOLD_TOOLS : options.foldTools;
  const foldTools = Array.isArray(rawFoldTools)
    ? rawFoldTools.filter(item => typeof item === 'string' && item.trim() !== '').map(item => item.trim())
    : [...DEFAULT_FOLD_TOOLS];

  const plugins = structuredClone(upstream.plugins);
  const report = {
    upstreamId: typeof upstream.id === 'string' ? upstream.id : null,
    upstreamRows: plugins.length,
    trimmedRows: liteTrimming ? applyLiteTrimming(plugins) : [],
    persona: 'missing',
    replacedShellRows: [],
    wrapped: [],
    skipped: [],
  };

  // Persona: concise prefix + lean suffix.
  const persona = findRow(plugins, PERSONA_ROW);
  if (persona === undefined) {
    plugins.unshift({ id: uniqueRowId(plugins, 'persona'), name: '@deepseek-ai/dsh-persona', config: { ...LEAN_PERSONA } });
    report.persona = 'inserted';
  } else {
    persona.config = { ...(persona.config ?? {}), ...LEAN_PERSONA };
    report.persona = 'replaced';
  }

  if (options.safeMode === true) {
    applyToolOverrides(plugins, overrides);
    report.skipped.push('safe mode: official composition with lite trimming and lean persona');
    return {
      preset: {
        ...upstream,
        id: PRESET_META.id,
        name: PRESET_META.name,
        order: PRESET_META.order,
        description: presetDescription({ kind: 'safe', reason: options.safeModeReason }),
        plugins,
      },
      report,
    };
  }

  // Execution group: wrap the native shell tool & executor for steerable waits.
  const kind = platform === 'win32' ? 'pwsh' : 'bash';
  const executors = { ...BASE_SNAPSHOT, ...(options.executors ?? {}) };
  const tool = findRow(plugins, SHELL_TOOLS[kind]);
  const official = executors[kind];
  const unusable = tool === undefined
    ? `official PTC preset has no ${kind} tool row`
    : typeof official?.name !== 'string'
    ? `installed Harness declares no ${kind} executor`
    : undefined;

  if (unusable !== undefined) {
    report.skipped.push(`execution environment (${unusable}; official shell rows kept)`);
    const topLevelPersona = plugins.findIndex(row => row && row.group !== true
      && (PERSONA_ROW.names.includes(row.name) || PERSONA_ROW.ids.includes(row.id)));
    plugins.splice(topLevelPersona + 1, 0, {
      id: uniqueRowId(plugins, 'reachability'),
      name: 'dsh-deep-ptc-lite/guard',
      config: { foregroundSeconds, maxPollsPerProgram, maxQuestionSeconds },
    });
  } else {
    const removed = [];
    walkRows(plugins, (row, siblings, index) => {
      if (isShellRow(row)) removed.push({ row, siblings, index });
    });
    report.replacedShellRows = removed.map(({ row }) => `${row.id ?? '?'} (${row.name})`);
    const anchorSiblings = removed[0].siblings;
    const bySiblings = new Map();
    for (const { siblings, index } of removed) {
      if (!bySiblings.has(siblings)) bySiblings.set(siblings, []);
      bySiblings.get(siblings).push(index);
    }
    const anchorIndex = Math.min(...bySiblings.get(anchorSiblings));
    for (const [siblings, indexes] of bySiblings) {
      for (const index of [...indexes].sort((left, right) => right - left)) siblings.splice(index, 1);
    }

    const executorOptions = { ...(official.config ?? {}), timeoutMs: foregroundMs, maxTimeoutMs: foregroundMs };
    const terminalId = tool.id ?? `tool-${kind}`;
    const hidden = tool.disabled === true || overrides.some(entry => entry.row === terminalId);
    const executionGroup = {
      id: uniqueRowId(plugins, 'execution'),
      name: 'cordis:group',
      group: true,
      isolate: { shell: true },
      config: [
        { id: 'executor', name: official.name, config: executorOptions },
        {
          id: terminalId,
          name: 'dsh-deep-ptc-lite/terminal',
          ...hidden ? { disabled: true } : {},
          config: { upstream: tool.name, ...tool.config === undefined ? {} : { options: tool.config } },
        },
      ],
    };
    const guardRow = {
      id: uniqueRowId([...plugins, executionGroup], 'reachability'),
      name: 'dsh-deep-ptc-lite/guard',
      config: { foregroundSeconds, maxPollsPerProgram, maxQuestionSeconds },
    };
    anchorSiblings.splice(anchorIndex, 0, executionGroup, guardRow);
  }

  for (const target of WRAP_TARGETS) {
    const row = findRow(plugins, { ids: [target.key], names: [target.upstreamName] });
    if (row === undefined) {
      report.skipped.push(`${target.key} (no official row)`);
      continue;
    }
    const upstreamName = row.name;
    row.name = target.replacement;
    row.config = {
      upstream: upstreamName,
      ...row.config === undefined ? {} : { options: row.config },
      overrides: target.options(foregroundMs, options),
    };
    report.wrapped.push(`${target.key} (${upstreamName})`);
  }

  const officialModules = [];
  walkRows(upstream.plugins, row => {
    if (row.group === true || typeof row.name !== 'string' || row.disabled === true) return;
    officialModules.push({ name: row.name, ...typeof row.config?.toolName === 'string' ? { toolName: row.config.toolName } : {} });
  });

  plugins.push({
    id: uniqueRowId(plugins, 'tool-compatibility'),
    name: 'dsh-deep-ptc-lite/tool-compatibility',
    config: {
      enabled: options.toolCompatibility !== false,
      compact: options.compactToolCatalog !== false,
      preferences: toolPreferences,
      foldTools,
      officialModules,
      sdkProvider: findRow(upstream.plugins, { ids: ['tool-registry-ptc', 'tool-executor-ptc'], names: ['@deepseek-ai/dsh-tool-registry-ptc', '@deepseek-ai/dsh-tool-executor-ptc'] })?.name ?? '@deepseek-ai/dsh-tool-registry-ptc',
    },
  });

  applyToolOverrides(plugins, overrides);

  return {
    preset: {
      ...upstream,
      id: PRESET_META.id,
      name: PRESET_META.name,
      order: PRESET_META.order,
      description: presetDescription({ kind: unusable ? 'official' : 'lite' }),
      plugins,
    },
    report,
  };
}
