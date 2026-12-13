// Bake the sand figure for the page: cook the scenes (the figure, its grains and release times, the MPM collapse) with
// Daedala and write web/public/data/ in the formats the page reads.
//
//   node bake.mjs            (or `daedala bake` from this folder)
//
// Files (all little-endian):
//   positions.bin  uint32 [frames][count]: each grain's position packed as x (11 bits) | y (10 bits) << 11 | z (11 bits) << 21,
//                  steps over meta.boxMin..boxMax; frame 0 is the rest pose, then one frame every 1 / meta.fps seconds
//   normal.bin     int8 [count][4]: the figure's surface normal over the grain (x, y, z * 127) and its depth below the
//                  surface (uint8, 255 = meta.depthScale metres)
//   release.bin    uint8 [count]: when the grain lets go, 0..255 over meta.release (seconds)
//   meta.json      counts, timing, the boxes, the run's settings, and the total byte count for the loading bar
import { mkdirSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { graph, cook, closeGpu, recordOutput } from 'daedala';
import { buildCollapse } from './scenes/collapse.ts';
import { BAKE_FPS, RELEASE_START, FIGURE_SCALE } from './scenes/lib.ts';

const HERE = new URL('.', import.meta.url).pathname;
const CACHE = join(HERE, '.daedala', 'cache');
const SCENE = join(HERE, 'scenes', 'collapse.ts');     // the graph's file: its project's cache and params
const DATA = join(HERE, 'web', 'public', 'data');
const DEPTH_SCALE = 0.12;
const t00 = performance.now();

async function cooked(name, build) {
  let out = null;
  const G = graph(name, g => { out = build(g); g.output(...out.nodes); });
  G.file = SCENE;
  const t0 = performance.now();
  const { values } = await cook(G, { cacheDir: CACHE, log: m => process.env.VERBOSE && console.log(m) });
  console.log(`  cooked ${name} in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  return { G, values, ...out };
}

const { G, values, info } = await cooked('bake-sand', g => {
  const c = buildCollapse(g);
  return { nodes: [c.timed, c.collapse, c.pile], info: { gust: c.gust, sweep: c.sweep, seconds: c.seconds, substeps: c.substeps, dx: c.dx } };
});
const grains = values.get('timed'), sim = values.get('collapse');
const n = grains.pointCount, fr = sim.frames, F = fr.times.length, A = fr.attribs.get('P').data;
const rest = grains.P, restN = grains.points.data('restN'), depth = grains.points.data('depth'), release = grains.points.data('release');

// the quantisation box: every grain in every frame, with a few millimetres to spare
const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
for (let i = 0; i < A.length; i += 3) for (let c = 0; c < 3; c++) { const v = A[i + c]; if (v < lo[c]) lo[c] = v; if (v > hi[c]) hi[c] = v; }
for (let c = 0; c < 3; c++) { lo[c] = Math.floor((lo[c] - 0.005) * 100) / 100; hi[c] = Math.ceil((hi[c] + 0.005) * 100) / 100; }
const BITS = [11, 10, 11], STEPS = BITS.map(b => (1 << b) - 1);
const q = (v, c) => Math.max(0, Math.min(STEPS[c], Math.round((v - lo[c]) / (hi[c] - lo[c]) * STEPS[c])));

// A grain that has landed and is then flung upward faster than any gust could lift it is a solver artefact (a lone
// particle squeezed out of the pile); it is held where it was from then on. Counted and reported.
const strayLimit = 3.0 / BAKE_FPS;   // 3 m/s upward over one frame
let strays = 0;
const P = Float32Array.from(A);
for (let i = 0; i < n; i++) {
  for (let f = 1; f < F; f++) {
    const o = (f * n + i) * 3, p = ((f - 1) * n + i) * 3;
    if (P[o + 1] - P[p + 1] > strayLimit && P[p + 1] < 0.08) {
      for (let g = f; g < F; g++) { const k = (g * n + i) * 3; P[k] = P[p]; P[k + 1] = P[p + 1]; P[k + 2] = P[p + 2]; }
      strays++; break;
    }
  }
}

mkdirSync(DATA, { recursive: true });
const write = (file, bytes, nodes) => { const f = join(DATA, file); writeFileSync(f, bytes); recordOutput(f, { graph: G, nodes }); return bytes.byteLength; };
const packed = new Uint32Array(F * n);
let err = 0;
for (let k = 0; k < F * n; k++) {
  const x = q(P[k * 3], 0), y = q(P[k * 3 + 1], 1), z = q(P[k * 3 + 2], 2);
  packed[k] = (x | (y << 11) | (z << 21)) >>> 0;
  err = Math.max(err, Math.abs(lo[0] + x / STEPS[0] * (hi[0] - lo[0]) - P[k * 3]), Math.abs(lo[1] + y / STEPS[1] * (hi[1] - lo[1]) - P[k * 3 + 1]), Math.abs(lo[2] + z / STEPS[2] * (hi[2] - lo[2]) - P[k * 3 + 2]));
}
let bytes = write('positions.bin', new Uint8Array(packed.buffer), ['collapse']);
const nrm = new Int8Array(n * 4), du8 = new Uint8Array(nrm.buffer);
for (let i = 0; i < n; i++) {
  for (let c = 0; c < 3; c++) nrm[i * 4 + c] = Math.max(-127, Math.min(127, Math.round(restN[i * 3 + c] * 127)));
  du8[i * 4 + 3] = Math.round(Math.min(1, depth[i] / DEPTH_SCALE) * 255);
}
bytes += write('normal.bin', du8, ['grains']);
let r0 = Infinity, r1 = -Infinity; for (const r of release) { r0 = Math.min(r0, r); r1 = Math.max(r1, r); }
bytes += write('release.bin', Uint8Array.from(release, r => Math.round((r - r0) / (r1 - r0) * 255)), ['timed']);

let figTop = 0; for (let i = 0; i < n; i++) figTop = Math.max(figTop, rest[i * 3 + 1]);
const meta = {
  count: n, frames: F, fps: BAKE_FPS, seconds: fr.times[F - 1], boxMin: lo, boxMax: hi, bits: BITS, depthScale: DEPTH_SCALE,
  release: [r0, r1], releaseStart: RELEASE_START, particleSep: info.dx / 2, figureTop: figTop, figureScale: FIGURE_SCALE,
  sim: { solver: 'Daedala mpm (sand)', dx: info.dx, substeps: info.substeps, gust: info.gust, sweep: info.sweep, strays },
  files: {
    positions: 'positions.bin uint32 [frames][count]: x | y << 11 | z << 21 (11, 10, 11 bits over boxMin..boxMax)',
    normal: 'normal.bin int8 [count][nx, ny, nz] * 127 + uint8 depth (255 = depthScale m)',
    release: 'release.bin uint8 [count] over release (s)',
  },
};
const metaText = () => JSON.stringify(meta, null, 1);
meta.bytes = bytes + Buffer.byteLength(metaText()) + 16;
writeFileSync(join(DATA, 'meta.json'), metaText());
recordOutput(join(DATA, 'meta.json'), { graph: G, nodes: ['timed', 'collapse'] });
const total = ['positions.bin', 'normal.bin', 'release.bin', 'meta.json'].reduce((s, f) => s + statSync(join(DATA, f)).size, 0);
console.log(`  ${n} grains x ${F} frames (${fr.times[F - 1].toFixed(2)} s at ${BAKE_FPS} fps), box ${lo.map(v => v.toFixed(2))} .. ${hi.map(v => v.toFixed(2))}, packing error <= ${(err * 1000).toFixed(2)} mm, ${strays} strays held`);
console.log(`  wrote ${DATA}: ${(total / 1e6).toFixed(1)} MB in ${((performance.now() - t00) / 1000).toFixed(1)} s`);
closeGpu();
