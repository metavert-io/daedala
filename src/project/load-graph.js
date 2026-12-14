// loadGraph: the graph a scene file builds, built in a load of its own (loading.js). Here rather than in src/index.js
// (which re-exports it) because the engine's code hash skips src/project (graph/graph.js engineOf): how a scene is found,
// trusted and imported never changes what a node cooks to, so an edit to the loader never changes a cache key.
import { resolve, dirname } from 'node:path';
import { existsSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { assertRunnable } from './trust.js';
import { realPath } from './confine.js';
import { paramOverrides, paramsStamp } from './params.js';
import { editionAt, isEdition, LATEST_EDITION } from './edition.js';
import { withLoading } from './loading.js';
import { registerLoader } from '../host/register-loader.js';
import { Graph } from '../graph/graph.js';
import { DaedalaError } from '../errors.js';
import { canonicalJSON } from '../hash.js';
import { loadPluginSet } from '../plugins/load.js';

// Load a scene file (.ts, .js or .mjs) whose default export is a graph.
// The file is taken at its real path (links followed, named as the file system names it): the project it is trusted in is
// the one whose plugins, edition and params it is built with, and g.file names it, however the path to it was spelled.
// Each load builds its scene with its own file, edition, project's plugins and params (its project's params file, and the
// --set values as they are when loadGraph is called), held for that load only (loading.js), never the process's: loads at
// once (Promise.all, a load never awaited) cannot lend one scene another's, nor a graph built in code theirs. The graph
// keeps them, and cooks in them (graph/cook.js).
// A load started inside another load or a cook (a scene that loads another scene, an op that loads one as it cooks)
// belongs to the same run: it takes that load's --set values (those its graph was loaded with), not the process's as
// they are by then, though its file, edition, plugins and params file are its own scene's. One started as a project's
// plugins load (their sealed load, loading.js) takes none.
// The scene is imported under a URL of its own, stamped with its file's time, its params, its edition and its project's
// plugins: never the module another scene imported (and built in that load) as one of its own modules. In a long-lived
// process (the MCP server, the console) a later load of a file that has changed since, or whose params, edition or
// plugins have (its project's params file, --set, daedala.json, a plugin added, removed or namespaced, a plugin's code
// hash or integrity), imports
// it again under a new URL, so the graph is built again; modules the scene imports are not reloaded. A load asked for
// another edition (loadGraph(file, { edition })) builds the graph at that edition of Daedala's defaults, for that load
// only (edition.js).
// A scene whose import failed (Node keeps a module that threw, such as one that needed a file not there yet) is imported
// afresh the next time it is loaded at the same stamp, under a URL counting the failures at that stamp, whatever was
// loaded in between.
const failures = new Map();   // real path + '\0' + stamp -> how many loads at that stamp failed
export async function loadGraph(file, { edition } = {}) {
  // (the --set values as they are when it is called, before anything is awaited: the enclosing load's, else the process's)
  const overrides = paramOverrides();
  // the loader's hooks (host/loader-hooks.js): 'daedala' resolves to this copy when nothing else provides it, and
  // TypeScript under node_modules (Daedala's own scenes once it is installed, an npm plugin's) loads with its types stripped
  registerLoader();
  if (!existsSync(resolve(file))) throw new DaedalaError('graph_not_found', `No such file: ${file}`);
  let abs;
  try { abs = realPath(resolve(file)); } catch { throw new DaedalaError('graph_not_found', `No such file: ${file}`); }
  if (edition !== undefined && !isEdition(edition)) throw new DaedalaError('bad_edition', `loadGraph: edition ${JSON.stringify(edition)} is not an edition this Daedala knows (1 to ${LATEST_EDITION}).`);
  // importing a scene runs it: only a trusted project's (the command line, MCP and the console; trust.js)
  assertRunnable(abs, { what: 'its scenes' });
  const plugins = await loadPluginSet(dirname(abs));   // the scene's project's plugins, before the scene builds its graph
  const ed = edition ?? editionAt(abs).edition;
  const stamp = `${statSync(abs).mtimeMs}-${paramsStamp(abs, overrides)}-e${ed}-p${pluginsStamp(plugins)}`;
  const at = `${abs}\0${stamp}`, tries = failures.get(at) ?? 0;
  const url = `${pathToFileURL(abs).href}?daedala=${encodeURIComponent(stamp)}${tries ? `-r${tries}` : ''}`;
  let mod;
  try { mod = await withLoading({ file: abs, edition: ed, plugins, overrides }, () => import(url)); } catch (e) {
    // counted by the load that tried this URL only while no other has counted it (two at once that fail count once)
    if ((failures.get(at) ?? 0) === tries) failures.set(at, tries + 1);
    if (e instanceof DaedalaError) { e.details = { ...(e.details ?? {}), file }; throw e; }
    throw new DaedalaError('graph_load_failed', `Could not load ${file}: ${e.message}`, { hint: 'Scene files are ES modules (.ts, .js or .mjs) whose default export is graph(...). TypeScript must use erasable syntax only (no enums or namespaces).', details: { file, stack: String(e.stack ?? '').split('\n').slice(0, 5).join('\n') } });
  }
  const g = mod.default;
  if (!(g instanceof Graph)) throw new DaedalaError('bad_graph_file', `${file} does not export a graph as its default export.`, { hint: "End the file with: export default graph('name', g => { ... });" });
  g.file = abs;
  return g;
}

// What a load's stamp holds of its project's plugins: each one's name, version, code hash, integrity and whether it is
// namespaced (the core's included), so a plugin added, removed, updated or namespaced builds the scene again.
const pluginsStamp = set => createHash('sha256').update(canonicalJSON(set.plugins.map(({ plugin, info }) => [plugin.name, plugin.version, info?.codeHash ?? null, info?.integrity ?? null, !!info?.namespaced]))).digest('hex').slice(0, 12);
