import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, isAbsolute, join, resolve } from 'node:path';

export const OFFICIAL_PACKAGE = '@deepseek-ai/dsh-web-app';
const PRESET_PATH = 'presets/ptc.patch.yml';
export const OFFICIAL_PRESET_ID = 'ptc';
export const OFFICIAL_PRESET_SPECIFIER = `${OFFICIAL_PACKAGE}/${PRESET_PATH}`;
export const BASE_DECLARATION_SPECIFIER = '@deepseek-ai/dsh-base/cordis.patch.yml';
export const PRESET_PATH_ENV = 'DSH_DEEP_PTC_LITE_PRESET';

let yamlModule;
function loadYaml() {
  if (yamlModule !== undefined) return yamlModule;
  try {
    yamlModule = createRequire(import.meta.url)('js-yaml');
    return yamlModule;
  } catch { /* try host tree */ }
  const packageFile = fileURLToPath(import.meta.resolve(`${OFFICIAL_PACKAGE}/package.json`));
  let directory = dirname(packageFile);
  while (true) {
    const candidate = join(directory, 'node_modules', 'js-yaml', 'package.json');
    if (existsSync(candidate)) {
      yamlModule = createRequire(candidate)('js-yaml');
      return yamlModule;
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  throw new Error('cannot resolve js-yaml');
}

export function presetSchema() {
  const yaml = loadYaml();
  const JsExpr = new yaml.Type('tag:yaml.org,2002:js', {
    kind: 'scalar',
    resolve: data => typeof data === 'string',
    construct: data => ({ __jsExpr: data }),
  });
  return yaml.JSON_SCHEMA.extend(JsExpr);
}

/** Parse the official `ptc` agent preset out of a YAML patch document. */
export function parseOfficialPreset(text) {
  const document = loadYaml().load(text, { schema: presetSchema() });
  const layers = Array.isArray(document) ? document : [];
  const inserted = [];
  const collect = rows => {
    if (!Array.isArray(rows)) return;
    for (const row of rows) if (row && typeof row === 'object') inserted.push(row);
  };
  collect(layers);
  for (const layer of layers) if (layer && typeof layer === 'object') collect(layer.insert);
  const preset = inserted.map(row => row.config).find(cfg => cfg && Array.isArray(cfg.plugins) && cfg.id === OFFICIAL_PRESET_ID);
  if (!preset) throw new Error(`${OFFICIAL_PRESET_SPECIFIER} declares no "${OFFICIAL_PRESET_ID}" preset`);
  return preset;
}

/** Read official `bash-sandbox` and `pwsh-sandbox` rows from `@deepseek-ai/dsh-base/cordis.patch.yml`. */
export function parseOfficialExecutors(text) {
  const document = loadYaml().load(text, { schema: presetSchema() });
  const found = {};
  const EXECUTOR_ROW_IDS = { bash: 'bash-sandbox', pwsh: 'pwsh-sandbox' };
  const visit = rows => {
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      for (const [kind, id] of Object.entries(EXECUTOR_ROW_IDS)) {
        if (row.id !== id || typeof row.name !== 'string' || found[kind] !== undefined) continue;
        const config = row.config && typeof row.config === 'object' && !Array.isArray(row.config) ? row.config : undefined;
        found[kind] = { name: row.name, ...config === undefined ? {} : { config } };
      }
      visit(row.insert);
      if (Array.isArray(row.config)) visit(row.config);
    }
  };
  visit(Array.isArray(document) ? document : []);
  return found;
}

function tryResolve(specifier) {
  try { return import.meta.resolve(specifier); } catch { return undefined; }
}

export function officialPresetUrl() {
  const override = process.env[PRESET_PATH_ENV]?.trim();
  if (override) {
    if (override.startsWith('file:')) return override;
    return pathToFileURL(isAbsolute(override) ? override : resolve(override)).href;
  }
  const direct = tryResolve(OFFICIAL_PRESET_SPECIFIER);
  if (direct !== undefined) return direct;
  const pkg = tryResolve(`${OFFICIAL_PACKAGE}/package.json`);
  return pkg ? pathToFileURL(join(dirname(fileURLToPath(pkg)), PRESET_PATH)).href : undefined;
}

export function loadOfficialPreset({ presetPath } = {}) {
  const url = presetPath === undefined
    ? officialPresetUrl()
    : presetPath instanceof URL ? presetPath.href
    : pathToFileURL(isAbsolute(presetPath) ? presetPath : resolve(presetPath)).href;
  if (url === undefined) throw new Error(`cannot resolve ${OFFICIAL_PRESET_SPECIFIER}`);
  return { preset: parseOfficialPreset(readFileSync(fileURLToPath(url), 'utf8')), source: url };
}

/** Prefer the running registry's live `ptc` composition, falling back to disk declaration. */
export async function loadCurrentPreset(registry) {
  if (!process.env[PRESET_PATH_ENV]?.trim() && typeof registry?.readDocument === 'function') {
    try {
      const document = await registry.readDocument(OFFICIAL_PRESET_ID);
      const plugins = loadYaml().load(document.content, { schema: presetSchema() });
      if (!Array.isArray(plugins) || plugins.length === 0) throw new Error('empty official composition');
      return {
        preset: { id: OFFICIAL_PRESET_ID, name: document.name, description: document.description, plugins },
        source: 'agentPresets.readDocument(ptc)',
      };
    } catch {
      // Fall back to installed file declaration.
    }
  }
  return loadOfficialPreset();
}
