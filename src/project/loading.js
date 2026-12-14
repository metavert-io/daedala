// What one load is loading, for that load's own work only: the scene file, the edition its graph is built at, its
// project's plugin set and the --set values its stamp was made with. Held in an async-local store, never in a variable of
// a module. index.js loadGraph runs a scene's import in it: the scene's module, the modules it imports, the loader's hooks
// resolving those imports (plugins/load.js) and whatever they start (timers, promises) see their own load and no other.
// graph/cook.js runs a cook in its graph's (the file, edition, plugins and --set values the graph was built with): an op
// that imports a daedala:<plugin>/... module, resolves one or builds a graph while it cooks gets its graph's, whoever
// cooks it and whenever. Two loads at once (the console, the MCP server, Promise.all), or a load never awaited or never
// finished, never see each other's; a graph built in code, outside every load, sees none; and a project's plugins load
// outside every load (plugins/load.js), so a scene that loads another scene lends its own to neither.
//
//   file       the scene file (params.js: the params file is its project's)
//   edition    the edition its graph is built at (edition.js)
//   plugins    its project's plugin set (plugins/set.js activeSet: its ops, and the daedala:<plugin>/... modules it imports)
//   overrides  the --set values (params.js), as they were when the load started
import { AsyncLocalStorage } from 'node:async_hooks';

const store = new AsyncLocalStorage();
// Run fn inside a load: what it gives, over what an enclosing load holds.
export function withLoading(load, fn) { return store.run(Object.freeze({ ...store.getStore(), ...load }), fn); }
// The load this code runs in, or null outside every load.
export const loadingNow = () => store.getStore() ?? null;
// Run fn outside every load: what it reads is the process's, whatever load it is called from.
export function withoutLoading(fn) { return store.run(undefined, fn); }
