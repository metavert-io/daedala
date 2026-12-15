// definePlugin: what a plugin is. Everything Daedala can do comes in through one: the core (src/ops/index.js) is a plugin
// too, and so is a folder in a project's plugins/, an npm package or a GitHub repository.
//
//   import { definePlugin } from 'daedala';
//   export default definePlugin({
//     name: 'contours', version: '0.1.0', description: 'Terraces and contour lines',
//     requires: { daedala: '>=0.1.0' },
//     ops: [terrace],                                  // op objects, exactly like src/ops/*.js
//     solvers: { flow: './solvers/flow.js' },          // page-side modules, by path from this file
//     nodes: { contour: './nodes/contour.js' },        // TSL node modules for pages
//     commands: { stats: { summary: '...', run: async (args, ctx) => ({ ... }) } },
//     presets: { 'rice-paddies': { op: 'terrace', settings: { step: 0.4 } } },
//     checks: ['./checks'],                            // scenes whose asserts check the plugin
//   });
//
// A plain object with the same fields works as well (a plugin need not import Daedala at all). Everything is checked when it
// is defined: names, versions, every op's schema. A mistake is a DaedalaError 'bad_plugin' listing every problem.
import { DaedalaError, suggest } from '../errors.js';
import { parseRange } from '../project/semver.js';
import { LATEST_EDITION, isEdition } from '../project/edition.js';

export const PLUGIN = Symbol.for('daedala.plugin');

// The setting types graph.js's checkValue knows. A new type goes in both places.
export const SETTING_TYPES = ['number', 'int', 'bool', 'string', 'enum', 'vec2', 'vec3', 'vec4', 'scale', 'numbers', 'strings', 'function', 'expr', 'exprs', 'object', 'array', 'any'];
// (editions: { 2: value }: a setting's default from that edition of Daedala's defaults on, project/edition.js)
const SETTING_KEYS = ['type', 'values', 'default', 'editions', 'doc', 'min', 'max', 'required', 'check'];
// (reports(value, settings): checks the op's result carries, given for every result, cooked or cached: graph/cook.js)
const OP_KEYS = ['name', 'version', 'category', 'summary', 'inputs', 'settings', 'cook', 'reads', 'writes', 'example', 'pitfalls', 'sideEffect', 'noDiskCache', 'keyExtra', 'check', 'limits', 'reports'];
const PLUGIN_KEYS = ['name', 'version', 'description', 'requires', 'ops', 'solvers', 'nodes', 'commands', 'presets', 'checks', 'homepage', 'license', 'author'];

export const PLUGIN_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const OP_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MODULE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*(\/[A-Za-z0-9][A-Za-z0-9_.-]*)*$/;
const COMMAND_NAME = /^[a-z][a-z0-9-]*$/;
const PRESET_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
export const EXACT_VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isPath = v => typeof v === 'string' || v instanceof URL;

// Problems with one op: [{ path, message }] (errors) and warnings (unknown fields, which may be newer than this check).
export function checkOp(op, where = 'op', { plugin } = {}) {
  const problems = [], warnings = [], bad = (p, m) => problems.push({ path: `${where}${p ? `.${p}` : ''}`, message: m });
  if (!isObj(op)) { bad('', 'an op must be an object { name, version, category, summary, settings, cook }'); return { problems, warnings }; }
  const name = op.name;
  if (typeof name !== 'string') bad('name', 'name is required');
  else {
    const [ns, bare] = name.includes(':') ? name.split(/:(.*)/s) : [null, name];
    if (!OP_NAME.test(bare ?? '')) bad('name', `'${name}' is not a usable op name: letters, digits and _, not starting with a digit${plugin ? ` (or '${plugin}:<name>' to keep it in the plugin's namespace)` : ''}`);
    if (ns !== null && (!plugin || ns !== plugin)) bad('name', `'${name}' is namespaced as '${ns}', but ${plugin ? `this plugin is '${plugin}'` : 'only a plugin may namespace its ops'}`);
  }
  if (!Number.isInteger(op.version) || op.version < 1) bad('version', `version must be a whole number from 1 (got ${JSON.stringify(op.version)}); bump it whenever the op's output for the same settings changes`);
  if (typeof op.category !== 'string' || !op.category) bad('category', 'category is required (make, change, place, grow, simulate, fields, export, ...)');
  if (typeof op.summary !== 'string' || !op.summary) bad('summary', 'summary is required: one or two sentences for `daedala find`');
  if (typeof op.cook !== 'function') bad('cook', 'cook(ctx, inputs, settings) is required and must return a Geometry');
  if (op.inputs !== undefined) {
    if (!isObj(op.inputs)) bad('inputs', 'inputs must be { min, max, doc? }');
    else {
      const { min = 0, max = 0 } = op.inputs;
      if (!Number.isInteger(min) || min < 0) bad('inputs.min', 'inputs.min must be a whole number from 0');
      if (!(max === Infinity || (Number.isInteger(max) && max >= min))) bad('inputs.max', 'inputs.max must be a whole number at least min, or Infinity');
      if (op.inputs.doc !== undefined && typeof op.inputs.doc !== 'string') bad('inputs.doc', 'inputs.doc must be a string');
    }
  }
  if (op.settings !== undefined) {
    if (!isObj(op.settings)) bad('settings', 'settings must be an object of { key: { type, default?, doc?, ... } }');
    else for (const [k, s] of Object.entries(op.settings)) checkSetting(s, `settings.${k}`, bad, warnings, where);
  }
  for (const k of ['reads', 'writes', 'pitfalls']) if (op[k] !== undefined && !(Array.isArray(op[k]) && op[k].every(x => typeof x === 'string'))) bad(k, `${k} must be a list of strings`);
  if (op.example !== undefined && typeof op.example !== 'string') bad('example', 'example must be a string: one call, as a scene would write it');
  for (const k of ['sideEffect', 'noDiskCache']) if (op[k] !== undefined && typeof op[k] !== 'boolean') bad(k, `${k} must be true or false`);
  if (op.limits !== undefined && typeof op.limits !== 'function') bad('limits', 'limits must be a function of the settings: (settings) => { points, prims, vertices, values } (src/geo/limits.js)');
  for (const k of ['keyExtra', 'check', 'reports']) if (op[k] !== undefined && typeof op[k] !== 'function') bad(k, `${k} must be a function`);
  for (const k of Object.keys(op)) if (!OP_KEYS.includes(k)) {
    const s = suggest(k, OP_KEYS);
    warnings.push({ path: `${where}.${k}`, message: `unknown op field '${k}'${s.length ? ` (did you mean ${s.join(' or ')}?)` : ''}` });
  }
  return { problems, warnings };
}

function checkSetting(s, path, bad, warnings, where) {
  if (!isObj(s)) return bad(path, 'a setting must be an object { type, default?, doc? }');
  if (!SETTING_TYPES.includes(s.type)) {
    const close = suggest(String(s.type), SETTING_TYPES);
    return bad(`${path}.type`, `unknown setting type ${JSON.stringify(s.type)}${close.length ? ` (did you mean ${close.join(' or ')}?)` : ''}; types: ${SETTING_TYPES.join(', ')}`);
  }
  if (s.type === 'enum' && !(Array.isArray(s.values) && s.values.length)) bad(`${path}.values`, 'an enum needs values: a non-empty list');
  for (const k of ['min', 'max']) if (s[k] !== undefined && !(typeof s[k] === 'number' && !Number.isNaN(s[k]))) bad(`${path}.${k}`, `${k} must be a number`);
  if (typeof s.min === 'number' && typeof s.max === 'number' && s.min > s.max) bad(path, `min (${s.min}) is above max (${s.max})`);
  if (s.doc !== undefined && typeof s.doc !== 'string') bad(`${path}.doc`, 'doc must be a string');
  if (s.required !== undefined && typeof s.required !== 'boolean') bad(`${path}.required`, 'required must be true or false');
  if (s.check !== undefined && typeof s.check !== 'function') bad(`${path}.check`, 'check must be a function');
  if (s.editions !== undefined) {
    if (!isObj(s.editions) || !Object.keys(s.editions).length) bad(`${path}.editions`, 'editions must be an object of { edition: default }, such as { 2: true }');
    else for (const [e, v] of Object.entries(s.editions)) {
      if (!/^[1-9][0-9]*$/.test(e) || !isEdition(Number(e))) bad(`${path}.editions`, `'${e}' is not an edition this Daedala knows (1 to ${LATEST_EDITION})`);
      else if (typeof v !== 'function' && !defaultFits({ ...s, default: v })) bad(`${path}.editions.${e}`, `the default ${JSON.stringify(v)?.slice(0, 60)} is not a valid ${s.type}`);
    }
  }
  if (s.default !== undefined && typeof s.default !== 'function' && !defaultFits(s)) bad(`${path}.default`, `the default ${JSON.stringify(s.default)?.slice(0, 60)} is not a valid ${s.type}${s.type === 'enum' ? ` (one of ${s.values?.map(v => JSON.stringify(v)).join(', ')})` : ''}`);
  for (const k of Object.keys(s)) if (!SETTING_KEYS.includes(k)) warnings.push({ path: `${where}.${path}.${k}`, message: `unknown setting field '${k}'` });
}

const num = v => typeof v === 'number' && Number.isFinite(v);
const vec = (v, n) => Array.isArray(v) && v.length === n && v.every(num);
function defaultFits(s) {
  const v = s.default;
  switch (s.type) {
    case 'number': return num(v);
    case 'int': return Number.isInteger(v);
    case 'bool': return typeof v === 'boolean';
    case 'string': case 'expr': return typeof v === 'string';
    case 'enum': return Array.isArray(s.values) && s.values.includes(v);
    case 'vec2': case 'vec3': case 'vec4': return vec(v, +s.type[3]);
    case 'scale': return num(v) || vec(v, 3);
    case 'numbers': return Array.isArray(v) && v.every(num);
    case 'strings': return Array.isArray(v) && v.every(x => typeof x === 'string');
    case 'exprs': return typeof v === 'string' || (Array.isArray(v) && v.every(x => typeof x === 'string'));
    case 'object': return isObj(v);
    case 'array': return Array.isArray(v);
    case 'function': return typeof v === 'function';
    default: return true;
  }
}

// Check a plugin's fields and return it normalised and frozen: { name, version, description, requires, ops: [...],
// solvers: { name: path }, nodes: { name: path }, commands: { name: { summary, usage, run } }, presets: { name: { op,
// settings, summary } }, checks: [paths], warnings }. Paths stay as given; the loader resolves them from the plugin's entry.
export function definePlugin(spec, { core = false } = {}) {
  if (spec?.[PLUGIN]) return spec;
  const problems = [], warnings = [], bad = (path, message) => problems.push({ path, message });
  if (!isObj(spec)) throw new DaedalaError('bad_plugin', 'A plugin must be an object: definePlugin({ name, version, ops, ... }).', { hint: 'See "Writing a plugin" in docs/reference.md, or `daedala plugin new <name>`.' });
  for (const k of Object.keys(spec)) if (!PLUGIN_KEYS.includes(k)) {
    const s = suggest(k, PLUGIN_KEYS);
    bad(k, `unknown field '${k}'${s.length ? `; did you mean ${s.join(' or ')}?` : ''} (fields: ${PLUGIN_KEYS.join(', ')})`);
  }
  const name = spec.name;
  if (typeof name !== 'string' || (!core && name === 'core') || (!PLUGIN_NAME.test(name) && !core)) bad('name', `name ${JSON.stringify(name)} must be lowercase letters, digits and -, up to 64${name === 'core' ? " ('core' is Daedala's own)" : ''}`);
  if (typeof spec.version !== 'string' || !EXACT_VERSION.test(spec.version)) bad('version', `version must be an exact version such as '1.2.0' (got ${JSON.stringify(spec.version)}); it is part of the cache key of everything its ops cook`);
  for (const k of ['description', 'homepage', 'license', 'author']) if (spec[k] !== undefined && typeof spec[k] !== 'string') bad(k, `${k} must be a string`);
  const requires = spec.requires ?? {};
  if (!isObj(requires)) bad('requires', "requires must be { daedala: '>=0.1.0' }");
  else {
    for (const k of Object.keys(requires)) if (k !== 'daedala') bad(`requires.${k}`, `requires only knows 'daedala' (npm dependencies go in the plugin's package.json)`);
    if (requires.daedala !== undefined && (typeof requires.daedala !== 'string' || !parseRange(requires.daedala))) bad('requires.daedala', `requires.daedala must be a semver range such as '>=0.1.0' or '^0.2' (got ${JSON.stringify(requires.daedala)})`);
  }

  const ops = spec.ops ?? [];
  if (!Array.isArray(ops)) bad('ops', 'ops must be a list of op objects');
  const seen = new Set();
  (Array.isArray(ops) ? ops : []).forEach((op, i) => {
    const where = `ops[${i}]${typeof op?.name === 'string' ? ` (${op.name})` : ''}`;
    const r = checkOp(op, where, { plugin: core ? null : name });
    problems.push(...r.problems); warnings.push(...r.warnings);
    if (typeof op?.name === 'string') { if (seen.has(op.name)) bad(where, `two ops are named '${op.name}'`); seen.add(op.name); }
  });

  const modules = kind => {
    const m = spec[kind] ?? {};
    if (!isObj(m)) { bad(kind, `${kind} must be { name: './path/to/module.js' }`); return {}; }
    for (const [k, p] of Object.entries(m)) {
      if (!MODULE_NAME.test(k)) bad(`${kind}.${k}`, `'${k}' is not a usable ${kind.slice(0, -1)} name: letters, digits, _, . and -, parts separated by /`);
      if (!isPath(p)) bad(`${kind}.${k}`, `${kind}.${k} must be a path (from the plugin's entry file) or a URL`);
    }
    return { ...m };
  };
  const solvers = modules('solvers'), nodes = modules('nodes');

  const commands = {};
  if (spec.commands !== undefined && !isObj(spec.commands)) bad('commands', 'commands must be { name: { summary, usage?, run(args, ctx) } }');
  else for (const [k, c] of Object.entries(spec.commands ?? {})) {
    const cmd = typeof c === 'function' ? { summary: '', run: c } : c;
    if (!COMMAND_NAME.test(k)) bad(`commands.${k}`, `'${k}' is not a usable command name: lowercase letters, digits and -`);
    if (!isObj(cmd) || typeof cmd.run !== 'function') { bad(`commands.${k}`, 'a command needs run(args, ctx)'); continue; }
    if (cmd.summary !== undefined && typeof cmd.summary !== 'string') bad(`commands.${k}.summary`, 'summary must be a string');
    if (cmd.usage !== undefined && typeof cmd.usage !== 'string') bad(`commands.${k}.usage`, 'usage must be a string');
    commands[k] = Object.freeze({ summary: cmd.summary ?? '', usage: cmd.usage ?? '', run: cmd.run });
  }

  const presets = {};
  if (spec.presets !== undefined && !isObj(spec.presets)) bad('presets', "presets must be { name: { op, settings, summary? } }");
  else for (const [k, p] of Object.entries(spec.presets ?? {})) {
    const [ns, bare] = k.includes(':') ? k.split(/:(.*)/s) : [null, k];
    if (!PRESET_NAME.test(bare ?? '') || (ns !== null && ns !== name)) bad(`presets.${k}`, `'${k}' is not a usable preset name: letters, digits, _, . and -${ns !== null ? ` (a namespaced preset must use this plugin's name, '${name}')` : ''}`);
    if (!isObj(p) || typeof p.op !== 'string' || !isObj(p.settings ?? {})) { bad(`presets.${k}`, "a preset is { op: 'opname', settings: { ... }, summary? }"); continue; }
    if (p.summary !== undefined && typeof p.summary !== 'string') bad(`presets.${k}.summary`, 'summary must be a string');
    presets[k] = Object.freeze({ op: p.op, settings: structuredClone(p.settings ?? {}), summary: p.summary ?? '' });
  }

  const checks = spec.checks ?? [];
  if (!Array.isArray(checks) || !checks.every(isPath)) bad('checks', "checks must be a list of paths (scene files or folders), e.g. ['./checks']");

  if (problems.length) {
    const label = typeof name === 'string' ? `Plugin '${name}'` : 'The plugin';
    throw new DaedalaError('bad_plugin', `${label} has ${problems.length} problem${problems.length > 1 ? 's' : ''}: ${problems.slice(0, 3).map(p => `${p.path}: ${p.message}`).join('; ')}${problems.length > 3 ? '; ...' : ''}`, { hint: 'Fix them in the plugin; `daedala plugin show <name>` lists them all.', details: { plugin: name, problems } });
  }
  return Object.freeze({
    [PLUGIN]: true, name, version: spec.version, description: spec.description ?? '', homepage: spec.homepage, license: spec.license, author: spec.author,
    requires: Object.freeze({ ...requires }), ops: Object.freeze([...ops]), solvers: Object.freeze(solvers), nodes: Object.freeze(nodes),
    commands: Object.freeze(commands), presets: Object.freeze(presets), checks: Object.freeze([...checks]), warnings: Object.freeze(warnings),
  });
}

// A plugin as JSON: what `plugin add` and `plugin show` print, and what the console lists. base: the folder its paths are
// from (its entry's); root: shown relative to this.
export function describePlugin(plugin, { base = null, root = null, core = false } = {}) {
  const path = p => {
    const s = p instanceof URL ? p.pathname : String(p);
    if (!base || !root) return s;
    const abs = s.startsWith('file:') ? new URL(s).pathname : s.startsWith('/') ? s : `${base}/${s}`.replace(/\/\.\//g, '/');
    return abs.startsWith(`${root}/`) ? abs.slice(root.length + 1) : abs;
  };
  const mod = kind => Object.entries(plugin[kind]).map(([n, p]) => ({ name: n, import: core ? `daedala/${kind}/${n}` : `daedala:${plugin.name}/${kind}/${n}`, file: path(p) }));
  return {
    name: plugin.name, version: plugin.version, description: plugin.description,
    ...(plugin.requires.daedala ? { requires: { daedala: plugin.requires.daedala } } : {}),
    ...(plugin.homepage ? { homepage: plugin.homepage } : {}), ...(plugin.license ? { license: plugin.license } : {}),
    ops: plugin.ops.map(op => ({ name: op.name, version: op.version, category: op.category, summary: op.summary, settings: Object.keys(op.settings ?? {}) })),
    solvers: mod('solvers'), nodes: mod('nodes'),
    commands: Object.entries(plugin.commands).map(([n, c]) => ({ name: n, summary: c.summary, ...(c.usage ? { usage: c.usage } : {}) })),
    presets: Object.entries(plugin.presets).map(([n, p]) => ({ name: n, op: p.op, ...(p.summary ? { summary: p.summary } : {}) })),
    checks: plugin.checks.map(path),
    ...(plugin.warnings.length ? { warnings: plugin.warnings } : {}),
  };
}
