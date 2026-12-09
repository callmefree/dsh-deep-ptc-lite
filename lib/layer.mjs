import { importHost } from './host.mjs';

/** Start an optional plugin layer without ever failing the parent preset or Host boot. */
export function startLayer(ctx, plugin, failure) {
  return ctx.plugin(plugin).await().catch(error => {
    const detail = error?.message ?? String(error);
    if (typeof ctx.logger?.error === 'function') ctx.logger.error(failure, detail);
    else if (typeof ctx.logger?.warn === 'function') ctx.logger.warn(failure, detail);
    else console.warn(failure.replace('%s', detail));
  });
}

/** Resolve the Host's durable plugin-record writer from `@deepseek-ai/dsh-session-store` (or legacy `@deepseek-ai/dsh-session`). */
export async function sessionRecords() {
  for (const specifier of ['@deepseek-ai/dsh-session-store', '@deepseek-ai/dsh-session']) {
    try {
      const mod = await importHost(specifier);
      if (typeof mod?.appendPluginRecord === 'function') return mod.appendPluginRecord;
    } catch {
      // Try next host module candidate.
    }
  }
  throw new Error('installed session module has no appendPluginRecord');
}
