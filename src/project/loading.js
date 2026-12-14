// What one load is loading, for that load's own work only: the scene file, the edition its graph is built at, its
// project's plugin set and the --set values its stamp was made with. Held in an async-local store, never in a variable of
// a module. load-graph.js runs a scene's import in it: the scene's module, the modules it imports, the loader's hooks
// resolving those imports (plugins/load.js) and whatever they start (timers, promises) see their own load and no other.
// graph/cook.js runs a cook in its graph's (the file, edition, plugins and --set values the graph was built with): an op
// that imports a daedala:<plugin>/... module, resolves one or builds a graph while it cooks gets its graph's, whoever
// cooks it and whenever (and its keys are made in it too). Two loads at once (the console, the MCP server, Promise.all),
// or a load never awaited or never finished, never see each other's; a graph built in code, outside every load, sees
// none; and a project's plugins load in a sealed load of the core alone (inSealedLoad), so neither the load that asked
// for them nor the process lends them anything.
//
//   file       the scene file (params.js: the params file is its project's)
//   edition    the edition its graph is built at (edition.js)
//   plugins    its project's plugin set (plugins/set.js activeSet: its ops, and the daedala:<plugin>/... modules it imports)
//   overrides  the --set values (params.js), as they were when the load started
//   isolated   the plugins' sealed load: no params file but one asked for by its folder (params.js)
import { AsyncLocalStorage } from 'node:async_hooks';

const store = new AsyncLocalStorage();
// Run fn inside a load: what it gives, over what an enclosing load holds. A load is never isolated: one started inside
// the plugins' sealed load (a plugin's entry module that loads a scene) is a load of its own.
export function withLoading(load, fn) { return store.run(Object.freeze({ ...store.getStore(), ...load, isolated: false }), fn); }
// The load this code runs in, or null outside every load.
export const loadingNow = () => store.getStore() ?? null;

// The load a graph was built in, kept on it (graph/graph.js) out of sight of the scene: its file (the scene's, though the
// graph's own g.file is set only once loadGraph has it, and only on the graph the scene exports) and whether it was the
// plugins' sealed load.
export const BUILT_IN = Symbol('daedala.builtIn');
// Run fn in a graph's own load (graph/cook.js cook, Graph.keys): its file (else the file of the load it was built in),
// edition, plugins and --set values, and its load's isolation, in place of the load fn is called from. A graph cooks,
// and its keys are made (an op's keyExtra included), in the same load wherever and whenever that happens.
export function inGraphLoad(g, fn) {
  const built = g?.[BUILT_IN];
  return store.run(Object.freeze({ file: g?.file ?? built?.file ?? null, edition: g?.edition, plugins: g?.plugins, overrides: g?.overrides ?? null, isolated: !!built?.isolated }), fn);
}

// Run fn in a sealed load (plugins/load.js: a project's plugins load in it): these plugins (the core's), this edition, no
// file, no --set values, and isolated, so no params file either (params.js paramsFileFor). What a plugin's entry module
// reads or builds as it loads is the same whichever project's set it loads for, whatever plugins the process chose, in
// whatever folder, inside whatever load: never another project's plugins, page modules, params or --set values.
export function inSealedLoad({ plugins, edition }, fn) {
  return store.run(Object.freeze({ file: null, edition, plugins, overrides: Object.freeze({}), isolated: true }), fn);
}
