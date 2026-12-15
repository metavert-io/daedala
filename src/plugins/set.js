// A plugin set: everything one project can use, from the core and its plugins, by name. Ops, page modules (solvers, nodes),
// commands and presets; where each came from; and what is in the way (plugins found but not trusted, changed, missing).
//
// Names: a plugin's op 'terrace' is 'terrace' and also 'contours:terrace'. An op declared as 'contours:terrace' is only that
// (it stays in the plugin's namespace and can never collide). A bare name that is already taken is an error: core names
// win, and two plugins cannot both have one. A project that cannot change a plugin marks it namespaced (daedala.json or
// daedala.plugins.json), and then every op of it is only '<plugin>:<op>'.
import { DaedalaError } from '../errors.js';
import { loadingNow } from '../project/loading.js';

const sources = new WeakMap();   // op -> { plugin, version, kind, qualified, codeHash, root }

// Where an op comes from: { plugin, version, kind, qualified, codeHash?, root? }. Core ops say plugin 'core'.
export function opSource(op) { return sources.get(op) ?? null; }

// What a node's cache key must say about where its op came from: nothing for the core (its code is in the engine hash
// every key already holds), '<plugin>@<version>#<codeHash>' for a plugin, so an update re-cooks its nodes and nothing else.
export function opIdentity(op) {
  const s = sources.get(op);
  return s && s.kind !== 'core' ? { qualified: s.qualified, tag: `plugin:${s.plugin}@${s.version}#${s.codeHash}` } : null;
}

const coreCommandNames = new Set();
// The command line registers its own command names, which plugin commands may not take.
export function reserveCommands(names) { for (const n of names) coreCommandNames.add(n); }

export class PluginSet {
  constructor(root = null) {
    this.root = root;
    this.plugins = [];            // [{ plugin, info }]: info { kind, root, entry, codeHash, integrity, source, namespaced }
    this.ops = new Map();         // name (bare or qualified) -> op
    this.modules = new Map();     // '<plugin>/<solvers|nodes>/<name>' -> { plugin, kind, name, file }
    this.commands = new Map();    // name (bare or qualified) -> { plugin, name, qualified, summary, usage, run }
    this.presets = new Map();     // name (bare or qualified) -> { plugin, name, op, settings, summary }
    this.problems = [];           // [{ plugin, code, message, hint }]: lock entries that could not load (lenient sets only)
    this.pending = [];            // [{ name, package, dir, reason }]: plugins found (npm) but not added
  }

  // A copy that more plugins can be added to (the core set is shared by every project).
  extend(root) {
    const s = new PluginSet(root);
    s.plugins = [...this.plugins];
    for (const k of ['ops', 'modules', 'commands', 'presets']) s[k] = new Map(this[k]);
    return s;
  }

  get(name) { return this.ops.get(name); }
  plugin(name) { return this.plugins.find(p => p.plugin.name === name) ?? null; }

  // Add a defined plugin. info: { kind: core|self|project|git|npm|path, root, entry, codeHash, integrity, source, namespaced }
  add(plugin, info) {
    const name = plugin.name;
    if (this.plugin(name)) {
      const other = this.plugin(name).info;
      throw new DaedalaError('plugin_collision', `Two plugins are named '${name}': ${where(other)} and ${where(info)}.`, { hint: 'Plugin names are their namespaces, so they must differ. Remove one (`daedala plugin remove`), or rename your own.', details: { plugin: name } });
    }
    const resolveModule = info.resolve ?? (p => p);
    // check every name first, so a plugin either comes in whole or not at all
    const ops = [], commands = [], presets = [];
    for (const op of plugin.ops) {
      const declared = op.name, namespaced = declared.includes(':') || !!info.namespaced;
      const bare = declared.includes(':') ? declared.split(':')[1] : declared;
      const qualified = info.kind === 'core' ? declared : `${name}:${bare}`;
      const names = info.kind === 'core' ? [declared] : namespaced ? [qualified] : [bare, qualified];
      for (const n of names) {
        const taken = this.ops.get(n) ?? ops.find(o => o.names.includes(n))?.op;
        if (taken) throw collision('op', n, name, sources.get(taken)?.plugin ?? 'core', qualified);
      }
      ops.push({ op, names, qualified, bare });
    }
    for (const [cmd, c] of Object.entries(plugin.commands)) {
      const qualified = `${name}:${cmd}`, names = info.namespaced ? [qualified] : [cmd, qualified];
      for (const n of names) {
        if (coreCommandNames.has(n)) throw collision('command', n, name, 'core', qualified);
        const taken = this.commands.get(n);
        if (taken) throw collision('command', n, name, taken.plugin, qualified);
      }
      commands.push({ names, entry: { plugin: name, name: cmd, qualified, summary: c.summary, usage: c.usage, run: c.run } });
    }
    for (const [pre, p] of Object.entries(plugin.presets)) {
      const bare = pre.includes(':') ? pre.split(':')[1] : pre, qualified = `${name}:${bare}`;
      const names = pre.includes(':') || info.namespaced ? [qualified] : [bare, qualified];
      for (const n of names) { const taken = this.presets.get(n); if (taken) throw collision('preset', n, name, taken.plugin, qualified); }
      presets.push({ names, entry: { plugin: name, name: bare, qualified, op: p.op, settings: p.settings, summary: p.summary } });
    }
    for (const { op, names, qualified } of ops) {
      if (!sources.has(op)) sources.set(op, { plugin: name, version: plugin.version, kind: info.kind, qualified, codeHash: info.codeHash ?? null, root: info.root ?? null });
      for (const n of names) this.ops.set(n, op);
    }
    for (const { names, entry } of commands) for (const n of names) this.commands.set(n, entry);
    for (const { names, entry } of presets) for (const n of names) this.presets.set(n, entry);
    for (const kind of ['solvers', 'nodes']) for (const [m, p] of Object.entries(plugin[kind])) {
      this.modules.set(`${name}/${kind}/${m}`, { plugin: name, kind, name: m, file: resolveModule(p) });
    }
    this.plugins.push({ plugin, info });
    return this;
  }

  // Each op once, with the name to call it by (bare when it has one) and where it comes from.
  listOps() {
    const seen = new Map();
    for (const [n, op] of this.ops) {
      const prev = seen.get(op);
      if (!prev || (prev.includes(':') && !n.includes(':'))) seen.set(op, n);
    }
    return [...seen].map(([op, callAs]) => ({ op, callAs, source: sources.get(op) }));
  }

  // A preset's op, after its own name.
  preset(name) { return this.presets.get(name) ?? null; }

  // A page module: 'contours/solvers/flow' (or 'core/solvers/swe') -> its file.
  module(spec) { return this.modules.get(spec) ?? null; }
}

function where(info) {
  if (!info) return 'another plugin';
  if (info.kind === 'core') return "Daedala's core";
  return `${info.kind === 'project' ? 'the project folder' : info.kind} ${info.source?.label ?? info.root ?? ''}`.trim();
}

function collision(what, n, plugin, other, qualified) {
  const core = other === 'core';
  return new DaedalaError(`${what}_collision`, `Plugin '${plugin}' has a${what === 'op' ? 'n' : ''} ${what} named '${n}', but ${core ? "Daedala's core" : `plugin '${other}'`} already has one${core ? ' (core names win)' : ''}.`, {
    hint: `Rename it, or declare it as '${qualified}' so it stays in the plugin's namespace (used as ${what === 'op' ? `g.op('${qualified}', ...)` : what === 'command' ? `daedala ${qualified}` : `g.preset(node, '${qualified}')`}). For a plugin you cannot change, mark it namespaced: "namespaced": true on its entry in daedala.plugins.json (or \`daedala plugin add <source> --namespaced\`), and every op of it is then '${plugin}:<op>'.`,
    details: { plugin, [what]: n, other },
  });
}

// ------------------------------------------------------------------ the active set
// The set graphs are built against. Inside a load, its scene's project's: loadGraph holds it with the rest of that load
// (project/loading.js), for that load's scene, the modules it imports and the daedala:<plugin>/... modules they name, and
// never makes it the process's; while a graph cooks, that graph's own (graph/cook.js). Outside every load, the set a
// script chose with usePlugins() (the process's); until then the core alone.
let coreSet = null, active = null;
export function setCoreSet(s) { coreSet = s; return s; }
export const getCoreSet = () => coreSet;
export const activeSet = () => loadingNow()?.plugins ?? active ?? coreSet;
export function setActiveSet(s) { const prev = active; active = s; return prev; }
export const isDefaultActive = () => active === null;
