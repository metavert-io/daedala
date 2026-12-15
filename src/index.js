// Daedala: procedural 3D and physics simulation built for agents to drive.
// (loadGraph is in project/load-graph.js: the engine's code hash skips src/project, so an edit to how scenes are loaded
// never changes a cache key)
export { loadGraph } from './project/load-graph.js';
export { graph, Graph, ENGINE_VERSION } from './graph/graph.js';
export { cook, clearMemo, cacheDirFor } from './graph/cook.js';
export { Geometry, Field, AttribTable, encode, decode, triangulate } from './geo/geometry.js';
export { stats } from './geo/stats.js';
export { geoToDrawPieces, emptiesOf } from './geo/pieces.js';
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
