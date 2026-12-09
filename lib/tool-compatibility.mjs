import z from '@deepseek-ai/schemastery';
import { applyToolSchemaDefaults, failOpen, installToolCompatibility, toolDefinitions } from './tool-policy.mjs';
import { importHost } from './host.mjs';
import { startLayer } from './layer.mjs';
import { toolDirectory } from './official-names.mjs';
import { DIRECTORY_TOOL, RESET_COMMAND, STATE_EVENT, toolSchema } from './tool-catalog.mjs';
import { registerState, resetText, rootToolState, sessionRecords } from './tool-state.mjs';

export const name = 'deep-ptc-lite-tool-compatibility';
export const inject = [];
const REQUIRED = ['tools', 'systemPrompt', 'commands', 'sessionProjections'];

export const Config = z.object({
  enabled: z.boolean().default(true),
  compact: z.boolean().default(true),
  preferences: z.any().default([]),
  foldTools: z.array(z.string()).default([]),
  officialModules: z.any().default([]),
  sdkProvider: z.string().default('@deepseek-ai/dsh-tool-registry-ptc'),
});

export function apply(ctx, config) {
  if (!config.enabled) return;
  void startLayer(ctx, {
    name: 'deep-ptc-lite-tool-compatibility-layer',
    inject: REQUIRED,
    apply: child => install(child, config),
  }, 'Deep PTC Lite: tool discovery and quarantine are off (%s); official tools unaffected');
}

async function install(ctx, config) {
  const root = rootToolState();
  let projection = root?.projection;
  let write = root?.write;
  if (root === undefined) {
    const appendPluginRecord = await sessionRecords();
    projection = await registerState(ctx);
    ctx.effect(() => () => projection.dispose());
    write = (session, value) => appendPluginRecord(session, STATE_EVENT, value);
  }
  const directory = toolDirectory(() => ctx.get('loader'), { modules: config.officialModules, base: ctx.baseUrl });
  const state = installToolCompatibility(ctx, {
    preferences: config.preferences,
    directory,
    foldTools: config.foldTools,
    storage: { read: session => projection.stateOf(session), write },
  });
  if (root === undefined) {
    ctx.commands.register({
      name: RESET_COMMAND,
      description: '重置 Deep PTC Lite 工具隔离状态 / Reset quarantined tool states',
      handler: ({ agent }) => ({ kind: 'success', text: resetText(state.reset(agent)) }),
    });
  }
  ctx.tools.register({
    name: DIRECTORY_TOOL,
    description: 'Search folded tools by function and load selected schemas on demand.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['search', 'load'] },
        query: { type: 'string' },
        names: { type: 'array', items: { type: 'string' } },
        offset: { type: 'integer' },
        limit: { type: 'integer' },
      },
      required: ['action'],
    },
    output: { schema: {}, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args, exec) {
      const step = exec.toolStep ?? exec.toolSet;
      if (args.action === 'load') return state.load(exec.agent, args.names, step);
      if (args.action === 'search') return state.search(exec.agent, args, step);
      throw new Error('Unknown directory action');
    },
  });

  let renderer;
  const sdkCache = new WeakMap();
  const same = (left, right) => left?.length === right.length && left.every((def, index) => def === right[index]);
  try {
    renderer = await importHost(config.sdkProvider);
  } catch (error) {
    if (config.sdkProvider === '@deepseek-ai/dsh-tool-executor-ptc') {
      try {
        renderer = await importHost('@deepseek-ai/dsh-tool-registry-ptc');
      } catch (fallbackError) {
        ctx.logger.error('Deep PTC Lite: SDK renderer unavailable (%s); retaining complete host SDK', fallbackError?.message ?? String(fallbackError));
      }
    } else {
      ctx.logger.error('Deep PTC Lite: SDK renderer unavailable (%s); retaining complete host SDK', error?.message ?? String(error));
    }
  }
  const compacted = failOpen(ctx, 'tool catalog', (assembly, context) => {
    const runtime = ctx.get('ptcRuntime');
    const render = runtime?.language === 'python' ? renderer.renderToolsSdkPy
      : runtime?.language === 'typescript' || runtime?.language === 'javascript' ? renderer.renderToolsSdk : undefined;
    if (!render || !context.scope) return assembly;
    const step = context.toolStep ?? context.toolSet;
    const all = toolDefinitions(ctx.tools, context.scope, step);
    let cached = sdkCache.get(context.scope);
    if (!cached || cached.render !== render || cached.format !== runtime.programFormat || !same(cached.all, all)) {
      cached = { all, render, format: runtime.programFormat, original: render(all.map(toolSchema), runtime.programFormat) };
      sdkCache.set(context.scope, cached);
    }
    const selected = state.sdkDefinitions(context.scope, step, config.compact);
    if (selected.length === all.length) return assembly;
    if (!same(cached.selected, selected)) {
      cached.selected = selected;
      cached.text = render(selected.map(def => applyToolSchemaDefaults(toolSchema(def))), runtime.programFormat);
    }
    return {
      ...assembly,
      sections: assembly.sections.map(section => section.name === 'tools:sdk' && section.text === cached.original
        ? { ...section, text: cached.text } : section),
    };
  });
  if (renderer?.renderToolsSdk) {
    ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
      const assembly = await next();
      return compacted(assembly, context) ?? assembly;
    });
  }
}
