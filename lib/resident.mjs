const SCREEN_NAMES = new Set(['intent', 'collect', 'tap_xy']);
const PROVIDER_MARK = /dsh-go|screen-control|computer-use|phone-control/iu;

function presentationOf(definition) {
  const presentation = definition.presentationMeta ?? definition.presentation;
  return presentation && typeof presentation === 'object' ? presentation : undefined;
}

/** Whether a tool stays in the initial PTC SDK and is never quarantined. */
export function staysResident(definition, provider = '') {
  if (!definition || typeof definition !== 'object') return false;
  if (definition.resident === true || definition.deepPtc?.resident === true) return true;
  const presentation = presentationOf(definition);
  if (presentation && Object.prototype.hasOwnProperty.call(presentation, 'dsh-go/view')) return true;
  const name = typeof definition.name === 'string' ? definition.name : '';
  if (SCREEN_NAMES.has(name) || name.startsWith('screen_')) return true;
  const owner = `${provider}\n${typeof definition.deepPtc?.provider === 'string' ? definition.deepPtc.provider : ''}`;
  return PROVIDER_MARK.test(owner);
}
