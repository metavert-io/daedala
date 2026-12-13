// The collider's tree, sorted off the main thread: a module Web Worker. createCollider().build() starts it by itself; a page
// that would rather own the worker file writes one line, `import 'daedala/collide/worker';`, and passes
// `worker: () => new Worker(new URL('./that.worker.js', import.meta.url), { type: 'module' })` to build().
//   in:  { tris: Float32Array (9 numbers a triangle), leaf, bins, split }
//   out: the tree (buildBVH's result), its arrays transferred back
import { buildBVH, bvhBuffers } from '../geo/bvh.js';

self.onmessage = e => {
  const { tris, leaf, bins, split } = e.data, t = buildBVH(tris, { leaf, bins, split });
  self.postMessage(t, bvhBuffers(t));
};
