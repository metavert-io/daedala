// The contours plugin: what it adds to Daedala. Its default export is the plugin; Daedala finds it in a project's plugins/
// folder, as an npm dependency, or from a GitHub repository added with `daedala plugin add`.
import { definePlugin } from 'daedala';
import terrace from './ops/terrace.js';

export default definePlugin({
  name: 'contours',
  version: '0.1.0',                       // bump it when an op's output changes: it is in the cache key of every node it cooks
  description: 'Terraces for height fields and points, and contour lines for pages',
  requires: { daedala: '>=0.1.0-0' },
  ops: [terrace],
  nodes: { contour: './nodes/contour.js' },   // pages import it as 'daedala:contours/nodes/contour'
  presets: { paddies: { op: 'terrace', settings: { step: 0.25, sharpness: 0.08 }, summary: 'Rice paddies: low, flat steps with steep edges' } },
  checks: ['./checks'],                   // `daedala plugin test contours` runs the asserts in these scenes
});
