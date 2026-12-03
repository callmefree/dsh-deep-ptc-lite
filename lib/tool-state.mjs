import { sessionRecords, startLayer } from './layer.mjs';
import { isDeepPtcLiteSession } from './session-kind.mjs';
import { RESET_COMMAND, STATE_EVENT, STATE_KEY, blankState, parseState, foldToolState } from './tool-catalog.mjs';

const ROOT = Symbol.for('dsh-deep-ptc-lite/tool-state');
export const resetText = count => `已重载本对话工具状态，清除 ${count} 个故障标记。 / Reloaded tool states; cleared ${count} quarantine mark(s).`;

export function registerState(ctx) {
  const schema = { parse: parseState };
  return ctx.sessionProjections.register({
    key: STATE_KEY,
    stateVersion: 1,
    stateSchema: schema,
    init: blankState,
    apply: foldToolState,
    wire: { viewSchema: schema, view: state => state, summary: false },
  });
}

export { sessionRecords };

export function applyRoot(ctx) {
  return startLayer(ctx, {
    name: 'deep-ptc-lite-tool-state',
    inject: ['commands', 'sessionProjections'],
    apply: installRoot,
  }, 'Deep PTC Lite: root tool state is off (%s); preset keeps its own');
}

export async function installRoot(ctx, records = sessionRecords) {
  const appendPluginRecord = await records();
  const projection = await registerState(ctx);
  const handle = {
    projection,
    write: (session, value) => appendPluginRecord(session, STATE_EVENT, value),
  };
  globalThis[ROOT] = handle;
  ctx.effect(() => () => {
    projection.dispose();
    if (globalThis[ROOT] === handle) delete globalThis[ROOT];
  });
  ctx.commands.register({
    name: RESET_COMMAND,
    description: '重置 Deep PTC Lite 工具隔离状态 / Reset quarantined tool states',
    handler: ({ agent }) => {
      const session = agent?.session;
      if (!session) return { kind: 'error', text: 'No active conversation.' };
      if (!isDeepPtcLiteSession(ctx, session)) {
        return { kind: 'error', text: 'This command is available in Deep PTC Lite sessions only.' };
      }
      const current = projection.stateOf(session) ?? blankState();
      handle.write(session, { ...blankState(), epoch: current.epoch + 1 });
      return { kind: 'success', text: resetText(current.blocked.length) };
    },
  });
}

export function rootToolState() {
  return globalThis[ROOT];
}
