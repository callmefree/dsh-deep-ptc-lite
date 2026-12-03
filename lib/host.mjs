import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { OFFICIAL_PACKAGE } from './upstream.mjs';
import { adaptContext, registering } from './adapt.mjs';
import { markOfficialTool } from './tool-policy.mjs';

function anchor() {
  try {
    return import.meta.resolve(`${OFFICIAL_PACKAGE}/package.json`);
  } catch {
    return undefined;
  }
}

/** Resolve a host module through our package graph or the installed DSH runtime graph. */
export function resolveHost(specifier) {
  try {
    return import.meta.resolve(specifier);
  } catch {
    // Fall back to resolving from the host runtime package.
  }
  const from = anchor();
  if (from === undefined) return undefined;
  try {
    return pathToFileURL(createRequire(from).resolve(specifier)).href;
  } catch {
    return undefined;
  }
}

export async function importHost(specifier) {
  const url = resolveHost(specifier);
  if (url === undefined) throw new Error(`installed Harness provides no module ${JSON.stringify(specifier)}`);
  return import(url);
}

export function pluginOf(namespace) {
  if (typeof namespace?.apply === 'function') return namespace;
  return namespace?.default ?? namespace;
}

async function started(ctx, plugin, options) {
  const fiber = ctx.plugin(plugin, options);
  try { await fiber.await(); return fiber; } catch (error) { await fiber.dispose(); throw error; }
}

/**
 * Start an official DSH plugin with an adapted context and optional config overrides,
 * automatically falling back to its untouched official form if adaptation fails.
 */
export async function applyOfficial(ctx, upstream, options, adapt, overrides) {
  const plugin = pluginOf(await importHost(upstream));
  const tagged = child => adapt(adaptContext(child, {
    tools: tools => registering(tools, definition => markOfficialTool(definition, upstream)),
  }));
  const merged = overrides === undefined ? options : { ...options, ...overrides };
  let adapted;
  if (typeof plugin === 'function') {
    adapted = /^\s*class\b/u.test(Function.prototype.toString.call(plugin))
      ? class TaggedOfficial extends plugin { constructor(child, ...args) { super(tagged(child), ...args); } }
      : { ...plugin, name: plugin.name || upstream, apply: (child, config) => plugin(tagged(child), config) };
  } else if (typeof plugin?.apply === 'function') {
    adapted = { ...plugin, name: plugin.name ?? upstream, apply: (child, config) => plugin.apply(tagged(child), config) };
  }
  if (adapted === undefined) {
    ctx.logger.warn('Deep PTC Lite: %s has an unknown plugin shape; running untouched', upstream);
    return started(ctx, plugin, options);
  }
  try {
    return await started(ctx, adapted, merged);
  } catch (error) {
    ctx.logger.warn('Deep PTC Lite: %s failed with wrapper (%s); running untouched', upstream, error?.message);
    return started(ctx, plugin, options);
  }
}
