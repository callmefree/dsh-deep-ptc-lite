export const PRESET_ID = 'deep-ptc-lite';

/** Whether a session belongs to a delegated subagent rather than the root conversation. */
export function isSubagentSession(session) {
  return typeof session?.header?.parentSession === 'string'
    && session.header.parentSession.trim() !== '';
}

/** Whether a session currently resolves to the `deep-ptc-lite` preset. */
export function isDeepPtcLiteSession(ctx, session) {
  if (!session) return false;
  const registry = typeof ctx?.get === 'function' ? ctx.get('agentPresets') : ctx?.agentPresets;
  const preset = typeof registry?.presetForSession === 'function'
    ? registry.presetForSession(session)
    : session.header?.agentPreset;
  return preset === PRESET_ID;
}
