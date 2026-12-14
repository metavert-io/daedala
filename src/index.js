// Daedala: procedural 3D and physics simulation built for agents to drive.
import { assertRunnable } from './project/trust.js';
import { resolve, dirname } from 'node:path';
import { existsSync, statSync } from 'node:fs';
import { paramOverrides, paramsStamp } from './project/params.js';
import { editionAt, isEdition, LATEST_EDITION } from './project/edition.js';
import { withLoading } from './project/loading.js';
import { pathToFileURL } from 'node:url';
import { registerLoader } from './host/register-loader.js';
import { Graph } from './graph/graph.js';
import { DaedalaError } from './errors.js';
import { loadPluginSet } from './plugins/load.js';

export { graph, Graph, ENGINE_VERSION } from './graph/graph.js';
export { cook, clearMemo, cacheDirFor } from './graph/cook.js';
export { Geometry, Field, AttribTable, encode, decode, triangulate } from './geo/geometry.js';
export { stats } from './geo/stats.js';
export { render } from './render/render.js';
export { registry, describeOp } from './ops/index.js';
export { DaedalaError } from './errors.js';
export { getGpu, closeGpu } from './host/gpu.js';
export { writeImage } from './host/image.js';
export { encodePNG, decodePng, resizeImage } from './host/png.js';
export { writeImpostor } from './host/impostor.js';
export { writeVat } from './host/vat.js';
export { parse as parseExpression, evaluate as evaluateExpression } from './expr.js';
export { findProjectRoot, readManifest, validateManifest, MANIFEST } from './project/manifest.js';
export { addProject, removeProject, listProjects, discoverProjects } from './project/registry.js';
export { showProject } from './project/show.js';
export { recordOutput } from './project/outputs.js';
export { setParamOverrides } from './project/params.js';
export { editionAt, editionDefault, LATEST_EDITION, EDITIONS } from './project/edition.js';
// plugins: definePlugin for plugin authors; the rest for scripts, pages' tooling and the console (src/plugins)
export { definePlugin } from './plugins/define.js';
export { usePlugins, loadPluginSet, resolvePluginModule, findRoot as findPluginRoot } from './plugins/load.js';
export { activeSet, opSource } from './plugins/set.js';
export { listPlugins, showPlugin } from './plugins/report.js';

// The loader's hooks (src/host/loader-hooks.js): 'daedala' resolves to this copy when nothing else provides it, and
// TypeScript under node_modules (Daedala's own scenes once it is installed, an npm plugin's) loads with its types stripped.
const hookSelfImport = () => registerLoader();

// Load a scene file (.ts, .js or .mjs) whose default export is a graph.
// Each load builds its scene with its own file, edition, project's plugins and params (its project's params file, and the
// --set values as they are when loadGraph is called), held for that load only (project/loading.js), never the process's:
// loads at once (Promise.all, a load never awaited) cannot lend one scene another's, nor a graph built in code theirs.
// The scene is imported under a URL of its own, stamped with its file's time, its params and its edition: never the
// module another scene imported (and built in that load) as one of its own modules. In a long-lived process (the MCP
// server, the console) a later load of a file that has changed since, or whose params have (its project's params file,
// --set), imports it again under a new URL, so the graph is built again; modules the scene imports are not reloaded.
// A scene whose import failed (Node keeps a module that threw, such as an op from a plugin not yet added) is imported
// afresh next time too. So is one whose edition is not the one it was built at: its project's daedala.json moved to another
// (`daedala project edition --set N`), or a load asks for another (loadGraph(file, { edition }): the graph is built at that
// edition of Daedala's defaults, for this load only; project/edition.js).
const loads = new Map();   // file -> { stamp, url, failed }
export async function loadGraph(file, { edition } = {}) {
  const overrides = paramOverrides();   // (the --set values as they are when it is called, before anything is awaited)
  hookSelfImport();
  const abs = resolve(file);
  if (!existsSync(abs)) throw new DaedalaError('graph_not_found', `No such file: ${file}`);
  if (edition !== undefined && !isEdition(edition)) throw new DaedalaError('bad_edition', `loadGraph: edition ${JSON.stringify(edition)} is not an edition this Daedala knows (1 to ${LATEST_EDITION}).`);
  // importing a scene runs it: only a trusted project's (the command line, MCP and the console; project/trust.js)
  assertRunnable(abs, { what: 'its scenes' });
  const plugins = await loadPluginSet(dirname(abs));   // the scene's project's plugins, before the scene builds its graph
  const ed = edition ?? editionAt(abs).edition;
  const stamp = `${statSync(abs).mtimeMs}-${paramsStamp(abs, overrides)}-e${ed}`, seen = loads.get(abs);
  const url = seen && seen.stamp === stamp && !seen.failed ? seen.url : `${pathToFileURL(abs).href}?daedala=${encodeURIComponent(stamp)}${seen?.failed ? `-r${seen.failed}` : ''}`;
  loads.set(abs, { stamp, url });
  let mod;
  try { mod = await withLoading({ file: abs, edition: ed, plugins, overrides }, () => import(url)); } catch (e) {
    loads.set(abs, { stamp, url, failed: (seen?.failed ?? 0) + 1 });
    if (e instanceof DaedalaError) { e.details = { ...(e.details ?? {}), file }; throw e; }
    throw new DaedalaError('graph_load_failed', `Could not load ${file}: ${e.message}`, { hint: 'Scene files are ES modules (.ts, .js or .mjs) whose default export is graph(...). TypeScript must use erasable syntax only (no enums or namespaces).', details: { file, stack: String(e.stack ?? '').split('\n').slice(0, 5).join('\n') } });
  }
  const g = mod.default;
  if (!(g instanceof Graph)) throw new DaedalaError('bad_graph_file', `${file} does not export a graph as its default export.`, { hint: "End the file with: export default graph('name', g => { ... });" });
  g.file = abs;
  return g;
}
