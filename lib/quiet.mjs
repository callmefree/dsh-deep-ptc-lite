function report(onError, error) {
  try { onError?.(error); } catch { /* logging must not throw */ }
}

/** Run `fn` asynchronously, routing both sync throws and rejections to `onError`. */
export function quietly(run, onError) {
  try {
    return Promise.resolve(run()).catch(error => { report(onError, error); return undefined; });
  } catch (error) {
    report(onError, error);
    return Promise.resolve(undefined);
  }
}

/** Logger callback helper for `quietly`. */
export const warnWith = (logger, what) => error => logger?.warn?.('Deep PTC Lite: %s (%s)', what, error?.message ?? String(error));
