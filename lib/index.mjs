import z from '@deepseek-ai/schemastery';
import { DEFAULT_FOLD_TOOLS, DEFAULT_FOREGROUND_SECONDS } from './model.mjs';
import { applyRoot as applyToolStateRoot } from './tool-state.mjs';
import { overrideRows } from './tool-overrides.mjs';
import { publishPreset } from './preset-watch.mjs';

export const name = 'deep-ptc-lite-settings';
export const inject = ['agentPresets'];

export const Config = z.object({
  foregroundSeconds: z.number().step(1).min(5).max(600).default(DEFAULT_FOREGROUND_SECONDS).volatile(),
  questionSeconds: z.number().step(1).min(10).max(600).default(120).volatile(),
  maxPollsPerProgram: z.number().step(1).min(1).max(100).default(3).volatile(),
  liteTrimming: z.boolean().default(true).volatile(),
  toolCompatibility: z.boolean().default(true).volatile(),
  compactToolCatalog: z.boolean().default(true).volatile(),
  foldTools: z.array(z.string()).default([...DEFAULT_FOLD_TOOLS]).volatile(),
  toolPreferences: z.any().default([]).volatile(),
  toolOverrides: overrideRows.volatile(),
});

export function apply(ctx, config) {
  const health = { safeMode: false, reason: '' };
  void applyToolStateRoot(ctx);
  publishPreset(ctx, config, health);
  ctx.inject(['settings'], child => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber));
  });
}
