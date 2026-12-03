import { importHost } from './host.mjs';

/** Start an optional plugin layer without ever failing the parent preset or Host boot. */
export function startLayer(ctx, plugin, failure) {
  return ctx.plugin(plugin).await().catch(error => ctx.logger.warn(failure, error.message));
}

/** Resolve the Host's durable plugin-record writer from `@deepseek-ai/dsh-session`. */
export async function sessionRecords() {
  const { appendPluginRecord } = await importHost('@deepseek-ai/dsh-session');
  if (typeof appendPluginRecord !== 'function') throw new Error('installed session module has no appendPluginRecord');
  return appendPluginRecord;
}
