// A worker thread for the weather op: walls pulled one at a time from a shared counter, their grids sent back.
import { parentPort, workerData } from 'node:worker_threads';
import { wallRivulets } from './weather-walls.js';

const { jobs, order, o, next } = workerData, at = new Int32Array(next), done = [];
for (;;) {
  const k = Atomics.add(at, 0, 1);
  if (k >= order.length) break;
  const i = order[k], r = wallRivulets(jobs[i], o);
  done.push({ i, ...r });
}
parentPort.postMessage(done, done.flatMap(r => [r.wet.buffer, r.dirt.buffer, r.rust.buffer]));
