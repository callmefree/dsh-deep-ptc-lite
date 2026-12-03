import snapshot from './preset.json' with { type: 'json' };
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BASE_SNAPSHOT, DEFAULT_FOLD_TOOLS, DEFAULT_FOREGROUND_SECONDS, deriveDeepPtcLite } from './model.mjs';
import { BASE_DECLARATION_SPECIFIER, loadCurrentPreset, parseOfficialExecutors } from './upstream.mjs';
import { resolveHost } from './host.mjs';

export function settingsOf(ctx, config) {
  const read = (key, fallback) => {
    try { return config[key]?.get?.() ?? fallback; } catch { return fallback; }
  };
  return {
    foregroundSeconds: read('foregroundSeconds', DEFAULT_FOREGROUND_SECONDS),
    questionSeconds: read('questionSeconds', 120),
    maxPollsPerProgram: read('maxPollsPerProgram', 3),
    compactToolCatalog: read('compactToolCatalog', true),
    toolCompatibility: read('toolCompatibility', true),
    liteTrimming: read('liteTrimming', true),
    toolPreferences: read('toolPreferences', []),
    toolOverrides: read('toolOverrides', []),
    foldTools: read('foldTools', DEFAULT_FOLD_TOOLS),
  };
}

function officialExecutors(ctx) {
  try {
    const url = resolveHost(BASE_DECLARATION_SPECIFIER);
    if (url === undefined) throw new Error(`cannot resolve ${BASE_DECLARATION_SPECIFIER}`);
    const executors = parseOfficialExecutors(readFileSync(fileURLToPath(url), 'utf8'));
    return { ...BASE_SNAPSHOT, ...executors };
  } catch (error) {
    ctx.logger?.warn?.('Deep PTC Lite: official executors unavailable (%s); using fallback snapshot', error.message);
    return BASE_SNAPSHOT;
  }
}

export async function buildPreset(ctx, config, health) {
  const settings = {
    ...settingsOf(ctx, config),
    safeMode: health.safeMode,
    safeModeReason: health.reason,
    executors: officialExecutors(ctx),
    maxQuestionSeconds: 300,
  };
  let upstream = snapshot;
  let source = 'bundled fallback snapshot';
  try {
    const official = await loadCurrentPreset(ctx.agentPresets);
    upstream = official.preset;
    source = official.source;
  } catch (error) {
    ctx.logger?.warn?.('Deep PTC Lite: using fallback ptc snapshot (%s)', error.message);
  }
  const { preset, report } = deriveDeepPtcLite(upstream, settings);
  ctx.logger?.info?.(
    'Deep PTC Lite: composed from %s (trimmed=%d, wrapped=%d)',
    source, report.trimmedRows.length, report.wrapped.length,
  );
  return preset;
}
