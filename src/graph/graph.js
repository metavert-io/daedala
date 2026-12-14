// The graph builder: what a scene file uses.
//
//   import { graph } from 'daedala';
//   export default graph('hello', g => {
//     const ground = g.grid('ground', { size: [20, 20], rows: 80, cols: 80 });
//     const hills = g.noise('hills', ground, { amplitude: 1.2, frequency: 0.12, seed: 3 });
//     g.assert('not too steep', hills, { expect: 'bbox.size.y < 3' });
//     g.output(hills);
//   });
//
// Every call is checked as it is made: the op must exist, the inputs must be nodes of this graph, and every setting must be
// one the op knows, of the right type and within range. A mistake throws a DaedalaError naming the node, before anything cooks.
import { DaedalaError, fail, suggest } from '../errors.js';
import { parse } from '../expr.js';
import { canonical, hashOf } from '../hash.js';
import { registry } from '../ops/index.js';
import { activeSet, opIdentity } from '../plugins/set.js';
import { autoActivate } from '../plugins/load.js';
import { closeSync, readdirSync, readSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join, sep } from 'node:path';
import { paramsFileFor, readParamsFile, paramOverrides, loadingFileNow } from '../project/params.js';
import { editionAt, editionDefault, editionOverride, isEdition, LATEST_EDITION } from '../project/edition.js';
import { openPlainFile, realPath } from '../project/confine.js';
import { BUILT_IN, inGraphLoad, loadingNow } from '../project/loading.js';

export const ENGINE_VERSION = 1;   // bump when cooking semantics change in a way that invalidates every cache entry

// A hash of the engine's own code (everything under src/ except the CLI, the console, the project tracking and the plugin loader, which
// never change what a node cooks to: plugin ops are keyed by their own identity), part of every cache key. Op versions say when an
// op's output changes on purpose; this catches the rest: an edit to an op, a solver or the geometry code while developing
// (or an agent changing an op) never serves a result cooked by the old code. An installed copy never changes, so its cache
// keys stay put.
let engineCode = null;
export function engineCodeHash() {
  return engineCode ??= engineOf(fileURLToPath(new URL('..', import.meta.url))).hash;
}
// The engine of a Daedala's src folder: { hash (what this copy's keys are made with), birth (the newest change to its
// files, ms: a cache entry written before it was made by an older engine) }. Used by cache pruning for any copy, so the
// folder may be a project's: only its real folders and plain .js files are read (a link, a pipe or a device in it is
// passed over, never followed or waited on), each opened as a plain file, within ENGINE_LIMITS (its files, each file's
// size and all of them together, counted before a byte of a file is read).
export const ENGINE_LIMITS = Object.freeze({ files: 20000, file: 16 * 1024 * 1024, bytes: 256 * 1024 * 1024 });
export function engineOf(root) {
  // (the folder where it really is, resolved once: every file listed in it is then a real path, and each is opened as one,
  // so a folder of it swapped for a link while it is read is refused, never read through; a project's copy included)
  root = realPath(root);
  if (!root.endsWith(sep)) root += sep;
  const h = createHash('sha256'), files = [], buf = Buffer.allocUnsafe(1 << 20);
  let birth = 0, bytes = 0;
  const tooBig = why => new DaedalaError('engine_too_large', `${root} ${why}: that is not a Daedala src folder.`, { hint: '--daedala <dir> names the Daedala checkout that cooks in this project.' });
  const walk = dir => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const f = join(dir, e.name);
      if (e.isDirectory()) { if (!['cli', 'console', 'project', 'plugins'].includes(e.name)) walk(f); }
      else if (e.isFile() && e.name.endsWith('.js')) { files.push(f); if (files.length > ENGINE_LIMITS.files) throw tooBig(`holds more than ${ENGINE_LIMITS.files} .js files`); }
    }
  };
  walk(root);
  for (const f of files.sort()) {
    const { fd, size, mtimeMs } = openPlainFile(f, { code: 'bad_engine_file', what: 'A Daedala source file', real: true });
    try {
      if (size > ENGINE_LIMITS.file) throw tooBig(`has a ${size}-byte file (${f.slice(root.length)})`);
      if ((bytes += size) > ENGINE_LIMITS.bytes) throw tooBig(`holds more than ${ENGINE_LIMITS.bytes >> 20} MB of .js files`);
      h.update(f.slice(root.length)).update('\0');
      for (let at = 0, n; at < size && (n = readSync(fd, buf, 0, Math.min(buf.length, size - at), at)) > 0; at += n) h.update(buf.subarray(0, n));
      h.update('\0');
      if (mtimeMs > birth) birth = mtimeMs;
    } finally { closeSync(fd); }
  }
  return { hash: h.digest('hex').slice(0, 16), birth };
}

class NodeRef {
  constructor(graph, name) { this.graph = graph; this.name = name; }
  toString() { return this.name; }
}

export class Graph {
  constructor(name, { edition } = {}) {
    this.name = name;
    this.nodes = new Map();   // name -> { name, op, inputs: [names], settings }
    this.outputs = [];
    this.file = null;
    this.params = new Map();   // name -> { type, default, min, max, step, options, doc, value, from: 'default' | 'file' | 'set' }
    this.plugins = activeSet();   // the ops (core and the project's plugins) this graph is built against
    // the edition of Daedala's defaults its settings resolve through (project/edition.js): the one it was built with, else its
    // project's, as it is built
    this.edition = edition ?? sceneEdition();
    this.ops = this.plugins.ops;
    // the --set values of the load it was built in (project/loading.js), null for a graph built in code outside every load;
    // with its file, edition and plugins, what it cooks and is keyed in (graph/cook.js, keys())
    const load = loadingNow();
    this.overrides = load?.overrides ?? null;
    // (and, out of sight, that load's file and isolation: a graph a scene cooks before it exports it, or an op builds as it
    // cooks, has no g.file of its own, but cooks with its load's params file all the same)
    Object.defineProperty(this, BUILT_IN, { value: Object.freeze({ file: load?.file ?? null, isolated: !!load?.isolated }) });
  }
  node(name) {
    const n = this.nodes.get(name);
    if (!n) {
      const close = suggest(name, [...this.nodes.keys()]);
      fail('unknown_node', `There is no node '${name}' in graph '${this.name}'.`, { hint: close.length ? `Did you mean ${close.join(' or ')}?` : `Nodes: ${[...this.nodes.keys()].join(', ')}.` });
    }
    return n;
  }
  // Leaves: nodes nothing else reads. Used when a graph names no outputs.
  leaves() {
    const used = new Set();
    for (const n of this.nodes.values()) for (const i of n.inputs) used.add(i);
    return [...this.nodes.keys()].filter(k => !used.has(k));
  }
  // Cache keys for every node: op, op version, settings and the inputs' keys; for a plugin's op also the plugin's name,
  // version and code hash (under the op's namespaced name, however the scene spelled it), so updating a plugin re-cooks its
  // nodes and nothing else. A core op's code is in the engine hash.
  // Made in the graph's own load (project/loading.js inGraphLoad), as cook makes them: an op's keyExtra sees the graph's
  // plugins, edition, params and --set values wherever the keys are asked for (daedala graph, the console, recordOutput,
  // another graph's cook), so they are the keys cook uses.
  keys() {
    return inGraphLoad(this, () => {
      const keys = new Map();
      for (const n of this.nodes.values()) {
        const op = this.ops.get(n.op), id = opIdentity(op);
        keys.set(n.name, hashOf(`daedala/${ENGINE_VERSION}/${engineCodeHash()}`, id ? id.qualified : n.op, String(op.version), canonical(n.settings), n.inputs.map(i => keys.get(i)), ...(op.keyExtra ? [op.keyExtra(n.settings, this)] : []), ...(id ? [id.tag] : [])));
      }
      return keys;
    });
  }
  toJSON() {
    const keys = this.keys();
    return {
      graph: this.name,
      nodes: [...this.nodes.values()].map(n => { const op = this.ops.get(n.op), id = opIdentity(op); return { name: n.name, op: n.op, version: op.version, ...(id ? { plugin: id.tag.slice(7, id.tag.indexOf('#')) } : {}), inputs: n.inputs, settings: canonical(n.settings), key: keys.get(n.name).slice(0, 16) }; }),
      outputs: this.outputs.length ? this.outputs : this.leaves(),
      edition: this.edition,
      ...(this.params.size ? { params: paramsJSON(this) } : {}),
    };
  }
}

export const paramsJSON = G => [...G.params.entries()].map(([name, p]) => ({ name, ...p }));

// ------------------------------------------------------------------ params
const PARAM_TYPES = ['number', 'int', 'bool', 'string', 'enum', 'vec2', 'vec3', 'vec4', 'numbers', 'strings'];
const PARAM_KEYS = ['type', 'default', 'min', 'max', 'step', 'options', 'doc'];
function declareParam(G, name, spec) {
  const where = { node: name, op: 'param' };
  if (typeof name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_.\-]*$/.test(name)) fail('bad_param', `Param names are identifiers (letters, digits, _, . and -), got ${JSON.stringify(name)}.`, { ...where, hint: "g.param('wind', { type: 'number', default: 4 })" });
  if (spec === null || typeof spec !== 'object') fail('bad_param', `g.param('${name}', spec) needs a spec object.`, { ...where, hint: "{ type: 'number', default: 4, min: 0, max: 30, doc: '...' }" });
  for (const k of Object.keys(spec)) if (!PARAM_KEYS.includes(k)) fail('bad_param', `Param '${name}' has an unknown field '${k}'.`, { ...where, hint: `Fields: ${PARAM_KEYS.join(', ')}.` });
  const type = spec.type ?? (Array.isArray(spec.options) ? 'enum' : typeof spec.default === 'boolean' ? 'bool' : typeof spec.default === 'string' ? 'string' : 'number');
  if (!PARAM_TYPES.includes(type)) fail('bad_param', `Param '${name}' has type '${type}'.`, { ...where, hint: `Types: ${PARAM_TYPES.join(', ')}.` });
  if (spec.default === undefined) fail('bad_param', `Param '${name}' needs a default.`, where);
  if (type === 'enum' && !(Array.isArray(spec.options) && spec.options.length)) fail('bad_param', `Param '${name}' is an enum: give its options.`, { ...where, hint: "options: ['calm', 'storm']" });
  const op = { name: 'param' }, checked = { ...spec, type, ...(type === 'enum' ? { values: spec.options } : {}) };
  const check = (v, from) => { try { return checkValue(v, checked, name, op, name); } catch (e) { if (e instanceof DaedalaError) { e.code = 'bad_param'; e.message = `Param '${name}' (from ${from}): ${e.message}`; } throw e; } };
  const def = check(spec.default, 'its default');
  const set = paramOverrides(), file = paramsFileFor(), vals = readParamsFile(file);
  let value = def, from = 'default';
  if (Object.hasOwn(set, name)) { value = check(coerce(set[name], type, spec.options), '--set'); from = 'set'; }
  else if (Object.hasOwn(vals, name)) { value = check(coerce(vals[name], type, spec.options), file); from = 'file'; }
  const prev = G.params.get(name);
  if (prev && prev.type !== type) fail('bad_param', `Param '${name}' is declared twice with different types (${prev.type}, ${type}).`, where);
  G.params.set(name, { type, default: def, ...(spec.min !== undefined ? { min: spec.min } : {}), ...(spec.max !== undefined ? { max: spec.max } : {}), ...(spec.step !== undefined ? { step: spec.step } : {}), ...(spec.options ? { options: spec.options } : {}), ...(spec.doc ? { doc: spec.doc } : {}), value, from });
  return Array.isArray(value) ? value.slice() : value;
}
// a value from the command line or the file into the declared type ('8' for a number is 8; 8 for a string is '8')
function coerce(v, type, options = []) {
  if (type === 'string' && typeof v !== 'string') return typeof v === 'object' ? JSON.stringify(v) : String(v);
  if ((type === 'number' || type === 'int') && typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  if (type === 'bool' && (v === 'true' || v === 'false')) return v === 'true';
  if (type === 'enum' && !options.includes(v)) { const m = options.find(o => String(o) === String(v)); if (m !== undefined) return m; }
  return v;
}

// graph(name, build, { edition }): edition, the edition of Daedala's defaults its settings take (project/edition.js); else
// its scene's project's
export function graph(name, build, opts) {
  if (typeof name === 'function') { opts = build; build = name; name = 'graph'; }
  if (typeof name !== 'string' || typeof build !== 'function') fail('bad_graph', 'Use graph(name, g => { ... }).');
  if (opts?.edition !== undefined && !isEdition(opts.edition)) fail('bad_graph', `graph '${name}': edition ${JSON.stringify(opts.edition)} is not an edition this Daedala knows (1 to ${LATEST_EDITION}).`);
  const G = new Graph(name, { edition: opts?.edition });
  const add = (type, nodeName, inputs, settings) => {
    let op = G.ops.get(type);
    // nothing has chosen a project's plugins yet (a script building graphs itself): try the working folder's, once
    if (!op && autoActivate()) { G.plugins = activeSet(); G.ops = G.plugins.ops; op = G.ops.get(type); }
    if (!op) {
      const close = suggest(type, [...G.ops.keys()]);
      fail('unknown_op', `There is no op '${type}'.`, { node: nodeName, hint: (close.length ? `Did you mean ${close.join(' or ')}? Run \`daedala find\` to list ops.` : 'Run `daedala find` to list ops.') + pluginHint(G.plugins, type) });
    }
    if (typeof nodeName !== 'string' || !/^[A-Za-z_][A-Za-z0-9_\-]*$/.test(nodeName)) fail('bad_node_name', `Node names must be identifiers (letters, digits, _ and -), got ${JSON.stringify(nodeName)}.`, { op: type, hint: `Every node needs a name: g.${type}('my_${type}', ...).` });
    if (G.nodes.has(nodeName)) fail('duplicate_node', `There is already a node named '${nodeName}'.`, { node: nodeName, op: type });
    const ins = inputs == null ? [] : Array.isArray(inputs) ? inputs : [inputs];
    const inputNames = ins.map((r, k) => {
      if (r instanceof NodeRef) { if (r.graph !== G) fail('foreign_node', `Input ${k} of '${nodeName}' belongs to another graph.`, { node: nodeName, op: type }); return r.name; }
      if (typeof r === 'string' && G.nodes.has(r)) return r;
      fail('bad_input', `Input ${k} of '${nodeName}' is not a node of this graph (got ${typeof r === 'string' ? `'${r}'` : typeof r}).`, { node: nodeName, op: type, hint: 'Pass the value returned by an earlier g.<op>(...) call.' });
    });
    const [mn, mx] = [op.inputs?.min ?? 0, op.inputs?.max ?? 0];
    if (inputNames.length < mn || inputNames.length > mx) fail('input_count', `${type} takes ${mn === mx ? mn : `${mn} to ${mx === Infinity ? 'any number of' : mx}`} input${mx === 1 ? '' : 's'}; '${nodeName}' was given ${inputNames.length}.`, { node: nodeName, op: type, hint: op.inputs?.doc });
    const s = validateSettings(op, settings ?? {}, nodeName, G.edition);
    G.nodes.set(nodeName, { name: nodeName, op: type, inputs: inputNames, settings: s });
    return new NodeRef(G, nodeName);
  };
  const built = new Map();
  const g = {
    op: (type, nodeName, inputs, settings) => add(type, nodeName, inputs, settings),
    // once(key, build): run a builder only the first time in this graph and return what it returned; later calls get the
    // same nodes (stages that build on each other can each call the stage below without making it twice)
    once: (key, build) => { if (!built.has(key)) built.set(key, build()); return built.get(key); },
    // preset(name, presetName, inputs?, overrides?): a node made from a plugin's named settings for an op, the overrides
    // merged over them (objects key by key); its key is that of the same op with the same settings written out
    preset: (nodeName, presetName, a, b) => {
      const p = G.plugins.presets.get(presetName);
      if (!p) {
        const close = suggest(String(presetName), [...G.plugins.presets.keys()]);
        fail('unknown_preset', `There is no preset '${presetName}'.`, { node: nodeName, hint: close.length ? `Did you mean ${close.join(' or ')}?` : G.plugins.presets.size ? `Presets: ${[...G.plugins.presets.keys()].filter(k => !k.includes(':')).join(', ')}.` : "No plugin here has presets; `daedala plugin list` shows the project's plugins." });
      }
      const isInputs = a instanceof NodeRef || Array.isArray(a) || (typeof a === 'string' && G.nodes.has(a));
      const op = G.ops.get(p.op) ? p.op : `${p.plugin}:${p.op}`;
      return add(op, nodeName, isInputs ? a : null, mergeSettings(p.settings, (isInputs ? b : a) ?? {}));
    },
    output: (...refs) => { for (const r of refs.flat()) { const n = r instanceof NodeRef ? r.name : r; G.node(n); if (!G.outputs.includes(n)) G.outputs.push(n); } },
    get: n => { G.node(n); return new NodeRef(G, n); },
    // param(name, { type, default, min, max, step, options, doc }): a value from --set, the project's params file or the default
    param: (name, spec) => declareParam(G, name, spec),
  };
  // g.<op>(name, settings) for ops without inputs, g.<op>(name, input | [inputs], settings) otherwise.
  const proxy = new Proxy(g, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop !== 'string') return undefined;
      return (nodeName, a, b) => {
        const isInputs = a instanceof NodeRef || Array.isArray(a) || (typeof a === 'string' && G.nodes.has(a));
        return add(prop, nodeName, isInputs ? a : null, isInputs ? b : a);
      };
    },
  });
  build(proxy);
  if (G.nodes.size === 0) fail('empty_graph', `Graph '${name}' has no nodes.`);
  return G;
}

// Why an op might be missing: a namespaced name whose plugin is not here, or plugins installed but not added.
function pluginHint(set, type) {
  let h = '';
  if (type.includes(':')) {
    const p = type.split(':')[0], have = set.plugins.filter(x => x.info.kind !== 'core').map(x => x.plugin.name);
    h += set.plugin(p) ? ` Plugin '${p}' has no op '${type.split(':')[1]}'.` : ` There is no plugin '${p}' in this project${have.length ? ` (it has ${have.join(', ')})` : ''}.`;
  }
  if (set.pending?.length) h += ` Installed but not added (so not loaded): ${set.pending.map(p => p.package).join(', ')}; \`daedala plugin add <name>\` reviews one.`;
  return h;
}

const plainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
function mergeSettings(base, over) {
  if (!plainObject(over)) return over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = plainObject(v) && plainObject(base[k]) ? mergeSettings(base[k], v) : v;
  return out;
}

// ------------------------------------------------------------------ settings
const isVec = (v, n) => Array.isArray(v) && v.length === n && v.every(x => typeof x === 'number' && Number.isFinite(x));

// The edition a graph built now takes: that of the load it is built in (project/loading.js: the one loadGraph was asked
// for, else its scene's project's; while a graph cooks, that graph's); for a graph built in code, the running script's
// project, else the working folder's (as the params file is found); a loose file, the newest.
function sceneEdition() {
  const asked = editionOverride();
  if (asked !== null) return asked;
  const f = loadingFileNow();
  if (f) return editionAt(f).edition;
  const script = process.argv[1] ? editionAt(dirname(process.argv[1])) : null;
  if (script && script.from !== 'loose') return script.edition;
  return editionAt(process.cwd()).edition;
}

// What any setting's value may hold, whatever its type and wherever it came from (the scene's own text, a param from --set
// or the params file, an agent's `set` through MCP), before its op's own checks see it:
//   items:   entries in a list setting (numbers, strings, exprs)
//   string:  characters in a string, an expression, a list's string, or a string anywhere inside an object, array or any
//   depth:   how deeply an object, array or any setting nests (objects and arrays inside each other)
//   entries: values in an object, array or any setting in all (every object, array, string, number..., each number of a
//            typed array and each byte of an ArrayBuffer inside it, each entry of a Map or a Set)
//   chars:   characters in all of a setting's strings (and its objects' keys), however many strings hold them
// An op's `check` then says what its own settings may hold, whatever their type (test/unit/security-settings.test.js
// lists every setting that has neither a bound nor a reason). Past any of these the error is 'setting_range'.
export const SETTING_LIMITS = Object.freeze({ items: 1 << 24, string: 1 << 20, depth: 32, entries: 1 << 24, chars: 1 << 26 });
function boundedData(v, key, op, nodeName, spec) {
  const L = SETTING_LIMITS, over = what => fail('setting_range', `${op.name} setting '${key}' (node '${nodeName}') ${what}.`, { node: nodeName, op: op.name, hint: spec.doc });
  let entries = 0, chars = 0;
  const many = n => { if ((entries += n) > L.entries) over(`holds more than ${L.entries} values (SETTING_LIMITS.entries)`); };
  const text = s => {
    if (s.length > L.string) over(`holds a string of ${s.length} characters, more than ${L.string} (SETTING_LIMITS.string)`);
    if ((chars += s.length) > L.chars) over(`holds more than ${L.chars} characters in all (SETTING_LIMITS.chars)`);
  };
  const walk = (x, depth) => {
    many(1);
    if (typeof x === 'string') return text(x);
    if (x === null || typeof x !== 'object') return;
    if (ArrayBuffer.isView(x)) return many(x.length ?? x.byteLength);
    if (x instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && x instanceof SharedArrayBuffer)) return many(x.byteLength);
    if (depth >= L.depth) over(`nests deeper than ${L.depth} (SETTING_LIMITS.depth)`);
    if (Array.isArray(x)) { for (let i = 0; i < x.length; i++) walk(x[i], depth + 1); return; }
    if (x instanceof Map) { for (const [k, y] of x) { walk(k, depth + 1); walk(y, depth + 1); } return; }
    if (x instanceof Set) { for (const y of x) walk(y, depth + 1); return; }
    const proto = Object.getPrototypeOf(x);
    if (proto !== Object.prototype && proto !== null) return;   // (a value of the scene's own kind: its own to bound)
    for (const k in x) if (Object.hasOwn(x, k)) { if (k.length > L.string) over(`has a key of ${k.length} characters`); text(k); walk(x[k], depth + 1); }
  };
  walk(v, 0);
}
const boundedList = (v, key, op, nodeName, spec) => {
  const over = what => fail('setting_range', `${op.name} setting '${key}' (node '${nodeName}') ${what}.`, { node: nodeName, op: op.name, hint: spec.doc });
  if (v.length > SETTING_LIMITS.items) over(`has ${v.length} entries, more than ${SETTING_LIMITS.items} (SETTING_LIMITS.items)`);
  let chars = 0;
  for (const x of v) {
    if (typeof x !== 'string') continue;
    if (x.length > SETTING_LIMITS.string) over(`holds a string of ${x.length} characters, more than ${SETTING_LIMITS.string} (SETTING_LIMITS.string)`);
    if ((chars += x.length) > SETTING_LIMITS.chars) over(`holds more than ${SETTING_LIMITS.chars} characters in all (SETTING_LIMITS.chars)`);
  }
};

// (edition: a setting the scene leaves out takes its default for that edition, `editions` in its spec; 1 when not given)
export function validateSettings(op, given, nodeName, edition = 1) {
  if (given === null || typeof given !== 'object' || Array.isArray(given)) fail('bad_settings', `Settings for '${nodeName}' must be an object.`, { node: nodeName, op: op.name });
  const schema = op.settings ?? {}, out = {};
  for (const key of Object.keys(given)) {
    if (!(key in schema)) {
      const close = suggest(key, Object.keys(schema));
      fail('unknown_setting', `${op.name} has no setting '${key}' (node '${nodeName}').`, { node: nodeName, op: op.name, hint: `${close.length ? `Did you mean ${close.join(' or ')}? ` : ''}Settings: ${Object.keys(schema).join(', ') || 'none'}. See \`daedala describe ${op.name}\`.` });
    }
  }
  for (const [key, spec] of Object.entries(schema)) {
    let v = given[key];
    if (v === undefined) {
      if (spec.required) fail('missing_setting', `${op.name} needs the setting '${key}' (node '${nodeName}').`, { node: nodeName, op: op.name, hint: spec.doc });
      const d = spec.editions ? editionDefault(spec, edition) : spec.default;
      v = typeof d === 'function' ? undefined : structuredClone(d);
      if (v === undefined) continue;
    }
    out[key] = checkValue(v, spec, key, op, nodeName);
  }
  if (op.check) op.check(out, nodeName);
  return out;
}

// A setting's value checked: its size (SETTING_LIMITS), its type and range, then the op's own check whatever the type (an
// object or array setting's check stands in for the copy it would otherwise get; any other's sees the checked value and
// may return a value of its own to use).
function checkValue(v, spec, key, op, nodeName) {
  const out = checkType(v, spec, key, op, nodeName);
  if (!spec.check || spec.type === 'object' || spec.type === 'array') return out;
  const r = spec.check(out, key, op, nodeName);
  return r === undefined ? out : r;
}
function checkType(v, spec, key, op, nodeName) {
  // (the size of what it holds first, whatever its type: SETTING_LIMITS)
  if (typeof v === 'string' && v.length > SETTING_LIMITS.string) fail('setting_range', `${op.name} setting '${key}' (node '${nodeName}') is a string of ${v.length} characters, more than ${SETTING_LIMITS.string} (SETTING_LIMITS.string).`, { node: nodeName, op: op.name, hint: spec.doc });
  if (Array.isArray(v) && ['numbers', 'strings', 'exprs'].includes(spec.type)) boundedList(v, key, op, nodeName, spec);
  if (['object', 'array', 'any'].includes(spec.type)) boundedData(v, key, op, nodeName, spec);
  const wrong = want => fail('setting_type', `${op.name} setting '${key}' must be ${want} (node '${nodeName}'), got ${JSON.stringify(v)?.slice(0, 80) ?? typeof v}.`, { node: nodeName, op: op.name, hint: spec.doc });
  const range = x => {
    if (spec.min !== undefined && x < spec.min) fail('setting_range', `${op.name} setting '${key}' must be at least ${spec.min} (node '${nodeName}'), got ${x}.`, { node: nodeName, op: op.name, hint: spec.doc });
    if (spec.max !== undefined && x > spec.max) fail('setting_range', `${op.name} setting '${key}' must be at most ${spec.max} (node '${nodeName}'), got ${x}.`, { node: nodeName, op: op.name, hint: spec.doc });
  };
  switch (spec.type) {
    case 'number': if (typeof v !== 'number' || !Number.isFinite(v)) wrong('a finite number'); range(v); return v;
    case 'int': if (!Number.isInteger(v)) wrong('an integer'); range(v); return v;
    case 'bool': if (typeof v !== 'boolean') wrong('true or false'); return v;
    case 'string': if (typeof v !== 'string') wrong('a string'); return v;
    case 'enum': if (!spec.values.includes(v)) wrong(`one of ${spec.values.map(x => JSON.stringify(x)).join(', ')}`); return v;
    case 'vec2': case 'vec3': case 'vec4': { const n = +spec.type[3]; if (!isVec(v, n)) wrong(`an array of ${n} finite numbers`); v.forEach(range); return v.slice(); }
    case 'scale': if (typeof v === 'number' && Number.isFinite(v)) { range(v); return [v, v, v]; } if (!isVec(v, 3)) wrong('a number or an array of 3 numbers'); v.forEach(range); return v.slice();
    case 'numbers': if (!Array.isArray(v) || !v.every(x => typeof x === 'number' && Number.isFinite(x))) wrong('an array of finite numbers'); v.forEach(range); return v.slice();
    case 'strings': if (!Array.isArray(v) || !v.every(x => typeof x === 'string')) wrong('an array of strings'); return v.slice();
    case 'function': if (typeof v !== 'function') wrong('a function'); return v;
    case 'expr': {
      if (typeof v !== 'string') wrong('an expression string');
      try { parse(v); } catch (e) { if (e instanceof DaedalaError) { e.node = nodeName; e.op = op.name; } throw e; }
      return v;
    }
    case 'exprs': {
      const list = typeof v === 'string' ? [v] : v;
      if (!Array.isArray(list) || !list.every(x => typeof x === 'string')) wrong('an expression string or an array of them');
      for (const x of list) try { parse(x); } catch (e) { if (e instanceof DaedalaError) { e.node = nodeName; e.op = op.name; } throw e; }
      return list.slice();
    }
    case 'object': if (v === null || typeof v !== 'object' || Array.isArray(v)) wrong('an object'); return spec.check ? spec.check(v, key, op, nodeName) : structuredClone(v);
    case 'array': if (!Array.isArray(v)) wrong('an array'); return spec.check ? spec.check(v, key, op, nodeName) : structuredClone(v);
    case 'any': return v;
    default: throw new Error(`schema bug: ${op.name}.${key} has unknown type ${spec.type}`);
  }
}
