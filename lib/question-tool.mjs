import z from '@deepseek-ai/schemastery';
import { adaptContext } from './adapt.mjs';
import { applyOfficial } from './host.mjs';
import { steerableQuestions, steeringWatch } from './reachable.mjs';

export const name = 'deep-ptc-lite-question-tool';
export const inject = [];
export const Config = z.object({
  upstream: z.string().required(),
  options: z.any(),
  overrides: z.any(),
});

export async function apply(ctx, config) {
  const watch = steeringWatch(ctx);
  let warned = false;
  const reshaped = () => {
    if (!warned) ctx.logger.warn('Deep PTC Lite: question service changed shape; timed questions fall back to official timeout');
    warned = true;
  };
  await applyOfficial(ctx, config.upstream, config.options, child => adaptContext(child, {
    userQuestions: questions => steerableQuestions(questions, watch, reshaped),
  }), config.overrides);
}
