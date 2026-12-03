import z from '@deepseek-ai/schemastery';
import { adaptContext, registering } from './adapt.mjs';
import { applyOfficial } from './host.mjs';
import { finishPromoted, steerableJobs, steerableTool, steeringWatch } from './reachable.mjs';

export const name = 'deep-ptc-lite-terminal';
export const inject = [];
export const Config = z.object({
  upstream: z.string().required(),
  options: z.any(),
});

export async function apply(ctx, config) {
  const watch = steeringWatch(ctx);
  await applyOfficial(ctx, config.upstream, config.options, child => adaptContext(child, {
    tools: tools => registering(tools, definition => steerableTool(definition, finishPromoted)),
    jobs: jobs => steerableJobs(jobs, watch),
  }));
}
