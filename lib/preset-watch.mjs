import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BASE_DECLARATION_SPECIFIER, officialPresetUrl } from './upstream.mjs';
import { resolveHost } from './host.mjs';
import { presetLifecycle } from './lifecycle.mjs';
import { checkBeforeResolve } from './freshness.mjs';
import { classifyDiagnosis } from './preset-health.mjs';
import { buildPreset, settingsOf } from './preset-build.mjs';
import { PRESET_ID } from './session-kind.mjs';

export function publishPreset(ctx, config, health) {
  const lifecycle = presetLifecycle(
    definition => ctx.agentPresets.register(definition),
    () => buildPreset(ctx, config, health),
    error => ctx.logger.error('Deep PTC Lite preset update failed: %s', error.message),
  );
  ctx.effect(() => () => lifecycle.dispose());

  const verify = async () => {
    const row = (await ctx.agentPresets.compositionInventory?.())?.find(candidate => candidate.id === PRESET_ID);
    const { failed, pending } = classifyDiagnosis(row?.broken);
    if (pending.length > 0) ctx.logger.info('Deep PTC Lite: waiting for services: %s', pending.join('; '));
    if (health.safeMode || failed.length === 0) return;
    const reason = failed.join('; ');
    ctx.logger.warn('Deep PTC Lite: mount failed (%s); falling back to safe mode', reason);
    health.safeMode = true;
    health.reason = reason;
    await lifecycle.refresh();
  };

  const refreshed = () => lifecycle.refresh().then(() => { void verify().catch(() => {}); });

  const signature = async () => {
    const read = url => {
      try { return readFileSync(fileURLToPath(url), 'utf8'); } catch { return ''; }
    };
    const doc = async () => {
      try { return JSON.stringify(await ctx.agentPresets.readDocument?.('ptc')); } catch { return ''; }
    };
    return [
      JSON.stringify(settingsOf(ctx, config)),
      await doc(),
      read(officialPresetUrl()),
      read(resolveHost(BASE_DECLARATION_SPECIFIER)),
    ].join('\0');
  };

  let previous;
  const published = (async () => {
    try { previous = await signature(); } catch { /* handled on build */ }
    await refreshed().catch(() => {});
  })();

  let detecting;
  let active = true;
  const detect = () => detecting ??= (async () => {
    try {
      await published;
      const current = await signature();
      if (!active || current === previous) return;
      previous = current;
      health.safeMode = false;
      health.reason = '';
      await refreshed().catch(() => {});
    } catch (error) {
      ctx.logger.warn('Deep PTC Lite: upstream check failed (%s); keeping active preset', error.message);
    } finally {
      detecting = undefined;
    }
  })();

  ctx.on('loader/volatile-update', () => { void detect(); });
  const restoreResolve = checkBeforeResolve(ctx.agentPresets, detect);
  ctx.effect(() => () => { active = false; restoreResolve(); });
}
