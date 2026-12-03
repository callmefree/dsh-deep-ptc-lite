import { PRESET_ID } from './session-kind.mjs';

const FRESH_MARK = Symbol.for('dsh-deep-ptc-lite.freshness');
export const CHECK_TIMEOUT_MS = 5000;

/** Run `check` once before resolving `deep-ptc-lite` instead of polling on a timer. */
export function checkBeforeResolve(registry, check, { ids = [PRESET_ID], timeoutMs = CHECK_TIMEOUT_MS } = {}) {
  const original = registry?.resolve;
  if (typeof original !== 'function' || original[FRESH_MARK] === true) return () => {};
  const hadOwn = Object.hasOwn(registry, 'resolve');
  const patched = async function resolve(id, ...rest) {
    if (ids.includes(id ?? registry.defaultId)) {
      let timer;
      const timeout = new Promise(done => { timer = setTimeout(done, timeoutMs); timer.unref?.(); });
      try { await Promise.race([Promise.resolve().then(check).catch(() => {}), timeout]); } finally { clearTimeout(timer); }
    }
    return original.call(registry, id, ...rest);
  };
  Object.defineProperty(patched, FRESH_MARK, { value: true });
  Object.defineProperty(registry, 'resolve', { value: patched, configurable: true, writable: true });
  return () => {
    if (registry.resolve !== patched) return;
    if (hadOwn) Object.defineProperty(registry, 'resolve', { value: original, configurable: true, writable: true });
    else delete registry.resolve;
  };
}
