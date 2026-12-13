// A worker thread for the occlusion op: the same seen() over the share of the queries it takes, chunk by chunk, from a
// counter all the workers share. Trees, queries and results are shared memory; nothing is copied back.
import { parentPort, workerData } from 'node:worker_threads';
import { seenBy, seenRange } from './occlude.js';

const { occluders, dirs, o, queries, results, next, chunk, total } = workerData;
const counter = { rays: 0 };
const seen = seenBy(occluders.map(q => ({ opacity: q.opacity, bvh: { nodes: q.nodes, tris: new Float32Array(q.tris), bounds: new Float32Array(q.bounds), links: new Int32Array(q.links) } })), new Float64Array(dirs), o, counter);
const Q = new Float64Array(queries), out = new Float64Array(results), at = new Int32Array(next);
for (;;) {
  const from = Atomics.add(at, 0, chunk);
  if (from >= total) break;
  seenRange(seen, Q, out, from, Math.min(total, from + chunk));
}
parentPort.postMessage({ rays: counter.rays });
