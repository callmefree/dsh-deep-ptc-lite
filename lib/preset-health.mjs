const WAITING = /^.+ \(.+\): waiting for .+$/u;
const EXECUTION_ROW = /^(?:execution(?:-\d+)?|executor|tool-(?:bash|pwsh))\b|\((?:dsh-deep-ptc-lite\/terminal|cordis:group)\)/u;

/** Split `compositionInventory()` diagnosis lines into permanent failures vs pending service waits. */
export function classifyDiagnosis(broken) {
  const failed = [];
  const pending = [];
  if (typeof broken !== 'string') return { failed, pending };
  for (const line of broken.split(/\r?\n/u).map(text => text.trim()).filter(Boolean)) {
    (WAITING.test(line) ? pending : failed).push(line);
  }
  return { failed, pending };
}

export function touchesExecution(line) {
  return EXECUTION_ROW.test(String(line ?? ''));
}
