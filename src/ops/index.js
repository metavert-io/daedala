// The op registry. Every op is a plain object: name, version, category, summary, inputs, settings (schema), cook().
// Bump an op's version whenever its output for the same settings changes: that invalidates its cache entries.
// A new op: its module below, imported and spread into the list. The core is itself a plugin (corePlugin, after the list),
// so every op is checked on load and listed with its source; projects add plugins of their own on top (src/plugins).
import { LATEST_EDITION, editionDefault } from '../project/edition.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { definePlugin } from '../plugins/define.js';
import { PluginSet, setCoreSet, opSource } from '../plugins/set.js';
import sources from './sources.js';
import modify from './modify.js';
import instance from './instance.js';
import check from './check.js';
import sim from './sim.js';
import gpu from './gpu.js';
import fields from './fields.js';
import water from './water.js';
import curves from './curves.js';
import rigid from './rigid.js';
import generate from './generate.js';
import trees from './trees.js';
import cables from './cables.js';
import rope from './rope.js';
import smoke from './smoke.js';
import build from './build.js';
import load from './load.js';
import paths from './paths.js';
import routeOps from './route.js';
import erode from './erode.js';
import exportOps from './export.js';
import fracture from './fracture.js';
import facade from './facade.js';
import weather from './weather.js';
import particles from './particles.js';
import cloth from './cloth.js';
import ocean from './ocean.js';
import strands from './strands.js';
import sdf from './sdf.js';
import boids from './boids.js';
import caustics from './caustics.js';
import medium from './medium.js';
import coral from './coral.js';
import pattern from './pattern.js';
import creature from './creature.js';
import conifer from './conifer.js';
import combustion from './combustion.js';
import firespread from './firespread.js';
import lightning from './lightning.js';
import campfire from './campfire.js';
import succession from './succession.js';
import liquid from './liquid.js';
import cacheOps from './cache.js';
import machineOps from './machine.js';
import bake from './bake.js';
import leaf from './leaf.js';
import blades from './blades.js';
import stone from './stone.js';
import streambed from './streambed.js';
import moss from './moss.js';
import settle from './settle.js';
import tectonicsOps from './tectonics.js';
import streampowerOps from './streampower.js';
import climateOps from './climate.js';
import hydrologyOps from './hydrology.js';
import ecoscatterOps from './ecoscatter.js';
import city from './city.js';
import occlusion from './occlusion.js';
import ice from './ice.js';
import impostor from './impostor.js';
import vat from './vat.js';
import uvOps from './uv.js';
import booleanOps from './boolean.js';
import bevelOps from './bevel.js';
import remeshOps from './remesh.js';
import glacierOps from './glacier.js';
import rockfaceOps from './rockface.js';
import cragOps from './crag.js';
import windOps from './wind.js';
import snowOps from './snow.js';
import corniceOps from './cornice.js';
import snowbridgeOps from './snowbridge.js';
import rimeOps from './rime.js';
import desertOps from './desert.js';
import microreliefOps from './microrelief.js';

export const registry = new Map();
for (const op of [...sources, ...modify, ...instance, ...check, ...sim, ...gpu, ...fields, ...water, ...curves, ...rigid, ...generate, ...trees, ...cables, ...rope, ...smoke, ...build, ...load, ...paths, ...routeOps, ...erode, ...exportOps, ...fracture, ...facade, ...weather, ...particles, ...cloth, ...ocean, ...strands, ...sdf, ...boids, ...caustics, ...medium, ...coral, ...pattern, ...creature, ...conifer, ...combustion, ...firespread, ...lightning, ...campfire, ...succession, ...liquid, ...cacheOps, ...machineOps, ...settle, ...tectonicsOps, ...streampowerOps, ...climateOps, ...hydrologyOps, ...ecoscatterOps, ...city, ...bake, ...leaf, ...blades, ...stone, ...streambed, ...moss, ...occlusion, ...ice, ...impostor, ...vat, ...uvOps, ...booleanOps, ...bevelOps, ...remeshOps, ...glacierOps, ...rockfaceOps, ...cragOps, ...windOps, ...snowOps, ...corniceOps, ...snowbridgeOps, ...rimeOps, ...desertOps, ...microreliefOps]) {
  if (registry.has(op.name)) throw new Error(`duplicate op ${op.name}`);
  registry.set(op.name, op);
}

// The core plugin: the ops above, and the page modules package.json exports (./solvers/<name>, ./nodes/<name>), so a new
// solver or node needs only its export line. `registry` stays the core's own ops; a project's set adds its plugins' ops.
const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
// (an export is its file, or { types, default }: its file is the default)
const pageModules = kind => Object.fromEntries(Object.entries(pkg.exports ?? {}).filter(([k]) => k.startsWith(`./${kind}/`)).map(([k, v]) => [k.slice(kind.length + 3), typeof v === 'string' ? v : v.default]));
export const corePlugin = definePlugin({ name: 'core', version: pkg.version, description: "Daedala's own ops and page modules", ops: [...registry.values()], solvers: pageModules('solvers'), nodes: pageModules('nodes') }, { core: true });
export const coreSet = setCoreSet(new PluginSet().add(corePlugin, { kind: 'core', root: fileURLToPath(new URL('../..', import.meta.url)), source: { type: 'core', label: 'core' }, resolve: p => fileURLToPath(new URL(`../../${p}`, import.meta.url)) }));

// The public description of an op, for `daedala describe` and the MCP server.
export function describeOp(op) {
  const settings = {};
  for (const [k, v] of Object.entries(op.settings ?? {})) {
    // (editions: the default at each edition of Daedala's defaults, for a setting whose default changed with one: { '1': ..., '2': ... };
    // a value of null there means the setting is left out at that edition, as it was before)
    const eds = v.editions ? Object.fromEntries(Array.from({ length: LATEST_EDITION }, (_, i) => i + 1).map(e => [String(e), editionDefault(v, e) ?? null])) : null;
    settings[k] = { type: v.type, ...(v.values ? { values: v.values } : {}), ...(v.default !== undefined && typeof v.default !== 'function' ? { default: v.default } : {}), ...(eds ? { editions: eds } : {}), ...(v.required ? { required: true } : {}), ...(v.min !== undefined ? { min: v.min } : {}), ...(v.max !== undefined ? { max: v.max } : {}), ...(v.doc ? { doc: v.doc } : {}) };
  }
  const inputs = op.inputs ?? { min: 0, max: 0 };
  return {
    name: op.name, version: op.version, category: op.category, summary: op.summary,
    inputs: { min: inputs.min, max: inputs.max === Infinity ? 'any' : inputs.max, ...(inputs.doc ? { doc: inputs.doc } : {}) },
    settings, reads: op.reads ?? [], writes: op.writes ?? [], example: op.example, pitfalls: op.pitfalls ?? [],
    ...(op.sideEffect ? { alwaysRuns: true } : {}),
    source: sourceOf(op),
  };
}

// Where an op comes from, for find, describe and the console: { plugin: 'core', version } or { plugin, version, kind, name }
// (kind: project, self, git, npm, path; name: the op's namespaced name, which always works).
export function sourceOf(op) {
  const s = opSource(op);
  if (!s || s.kind === 'core') return { plugin: 'core', version: pkg.version };
  return { plugin: s.plugin, version: s.version, kind: s.kind, name: s.qualified };
}
