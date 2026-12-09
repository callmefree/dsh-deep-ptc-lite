import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_FOLD_TOOLS, deriveDeepPtcLite, PRESET_META } from '../lib/model.mjs';
import { loadOfficialPreset, parseOfficialExecutors } from '../lib/upstream.mjs';
import { LEAN_PERSONA } from '../lib/persona.mjs';
import { reachabilityText } from '../lib/rules.mjs';
import { compatibilityPolicy } from '../lib/tool-policy.mjs';
import snapshot from '../lib/preset.json' with { type: 'json' };

const OFFICIAL_PTC = '/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-web-app/presets/ptc.patch.yml';
const OFFICIAL_BASE = '/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-base/cordis.patch.yml';

function flattenRows(rows, out = []) {
  for (const row of rows) {
    out.push(row);
    if (row.group === true && Array.isArray(row.config)) flattenRows(row.config, out);
  }
  return out;
}

test('derives deep-ptc-lite from live official ptc with ptc-lite trimming', () => {
  const { preset: upstream } = loadOfficialPreset({ presetPath: OFFICIAL_PTC });
  const executors = parseOfficialExecutors(readFileSync(OFFICIAL_BASE, 'utf8'));
  const { preset, report } = deriveDeepPtcLite(upstream, {
    foregroundSeconds: 30,
    questionSeconds: 150,
    executors,
  }, 'linux');

  assert.equal(preset.id, PRESET_META.id);
  assert.equal(preset.name, 'Deep PTC Lite');
  assert.equal(preset.order, 22);

  const flat = flattenRows(preset.plugins);
  const ids = new Set(flat.map(r => r.id));

  for (const dropped of ['tool-schedule', 'workflow-ptc', 'tool-workflow', 'tool-plugin-manager', 'tool-plugin-market']) {
    assert.equal(ids.has(dropped), false, `${dropped} should be trimmed in lite mode`);
  }
  assert.ok(report.trimmedRows.length >= 5);

  const subagent = flat.find(r => r.id === 'tool-subagent');
  assert.equal(subagent.config.modelDiscovery, false);
  assert.equal(subagent.config.modelSelection, true);

  const terminal = flat.find(r => r.name === 'dsh-deep-ptc-lite/terminal');
  assert.ok(terminal, 'terminal wrapper present');
  const jobs = flat.find(r => r.name === 'dsh-deep-ptc-lite/jobs-tool');
  assert.equal(jobs.config.overrides.waitTimeoutMs, 30000);
  const question = flat.find(r => r.name === 'dsh-deep-ptc-lite/question-tool');
  assert.equal(question.config.overrides.timeout, 150);
  assert.ok(flat.some(r => r.name === 'dsh-deep-ptc-lite/guard'));
  const compat = flat.find(r => r.name === 'dsh-deep-ptc-lite/tool-compatibility');
  assert.ok(compat);
  assert.deepEqual(compat.config.foldTools, DEFAULT_FOLD_TOOLS);
});

test('compatibility policy names the folded built-ins and keeps them discoverable', () => {
  const listed = compatibilityPolicy.match(/currently: ([^)]+)\)/u)?.[1].split(',').map(name => name.trim());
  assert.deepEqual(listed, DEFAULT_FOLD_TOOLS);
  assert.match(compatibilityPolicy, /## Folded built-in & external tool discovery/u);
  assert.match(compatibilityPolicy, /external plugin\/MCP tools/u);
  assert.match(compatibilityPolicy, /deep_ptc_tools/u);
  for (const resident of ['subagent', 'list_agents', 'send_message', 'job_list', 'job_output', 'job_kill', 'todo_write']) {
    assert.equal(DEFAULT_FOLD_TOOLS.includes(resident), false, `${resident} stays resident`);
  }
  for (const folded of ['subagent_fork', 'apply_patch']) {
    assert.equal(DEFAULT_FOLD_TOOLS.includes(folded), true, `${folded} is folded by default`);
  }
});

test('keeps lite persona and prompt sections compact', () => {
  const totalChars = LEAN_PERSONA.prefix.length
    + LEAN_PERSONA.suffix.length
    + reachabilityText({ foregroundSeconds: 30, maxPollsPerProgram: 3, maxQuestionSeconds: 300 }).length
    + compatibilityPolicy.length;
  assert.ok(totalChars < 3000, `expected < 3000 chars total prompt overhead, got ${totalChars}`);
  assert.doesNotMatch(LEAN_PERSONA.suffix, /## Batch independent work/u);
  assert.match(LEAN_PERSONA.suffix, /await import\('node:/u);
});

test('safe mode falls back to trimmed official preset with lean persona', () => {
  const { preset } = deriveDeepPtcLite(snapshot, { safeMode: true, safeModeReason: 'test failure' }, 'linux');
  const flat = flattenRows(preset.plugins);
  assert.equal(flat.some(r => r.name.startsWith('dsh-deep-ptc-lite/')), false);
  assert.equal(flat.some(r => r.id === 'tool-schedule'), false);
  assert.match(preset.description, /Safe mode: test failure/);
});

test('plugin entry exports valid Config schema and publishes deep-ptc-lite preset', async () => {
  const mod = await import('../lib/index.mjs');
  assert.equal(mod.name, 'deep-ptc-lite-settings');
  assert.deepEqual(mod.inject, ['agentPresets']);
  const parsed = mod.Config({});
  assert.equal(parsed.foregroundSeconds.get(), 30);
  assert.equal(parsed.liteTrimming.get(), true);
  assert.equal(parsed.compactToolCatalog.get(), true);
  assert.deepEqual(parsed.foldTools.get(), DEFAULT_FOLD_TOOLS);
});

