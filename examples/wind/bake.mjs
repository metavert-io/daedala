// Bake the wind tunnel for the page: cook the scenes/ graphs with Daedala and write web/public/data/ in the formats the page
// reads. Every byte comes from a Daedala graph.
//
//   node bake.mjs            (or `daedala bake` in this folder; the console runs it on first view)
//   node bake.mjs model      only the sculpture's files (quick, while shaping it; the tunnel's slices go stale)
//
// Writes:
//   sculpture.glb   the sculpture and plinth (export op): POSITION, NORMAL, _AO (sky seen, 0..1), _STONE (1 on the plinth)
//   sdf.bin         their signed distance, r8: d / range * 0.5 + 0.5, x fastest (the page keeps its smoke out with it)
//   velocity.bin    the loop: slices of the air's velocity, rgba8 per cell, x fastest, slices stacked along z:
//                   rgb = signed square root of (v - (U, 0, 0)) / velRange, a = square root of |curl| / vortRange
//   meta.json       grids, ranges, the loop's timing, byte count
import { mkdirSync, writeFileSync, statSync } from 'node:fs';
import { graph, cook, closeGpu, recordOutput, usePlugins } from 'daedala';

const HERE = new URL('.', import.meta.url).pathname;
const OUT = `${HERE}web/public/data/`;
const CACHE = `${HERE}.daedala/cache/`;
const SCENE = `${HERE}scenes/bake.ts`;      // the bake's graphs as if they were one scene file: the cache and paths are the project's
const log = (...a) => console.log(...a);
await usePlugins(HERE);                       // this project's plugins/ (the windslices op), wherever the bake is started from
const { buildModel, buildSdf, SDF_BOX } = await import('./scenes/sculpture.ts');
const { buildTunnel, LOOP } = await import('./scenes/tunnel.ts');

async function cooked(name, build) {
  const outs = [];
  const G = graph(name, g => { const r = build(g); for (const n of Object.values(r)) if (n) outs.push(n); g.output(...outs); });
  G.file = SCENE;
  const t0 = performance.now();
  const { values } = await cook(G, { cacheDir: CACHE, log: m => process.env.VERBOSE && console.log(m) });
  log(`  cooked ${name} in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  return { G, values };
}
const write = (file, data, G, nodes) => {
  writeFileSync(OUT + file, data);
  recordOutput(OUT + file, { graph: G, nodes });
  log(`  wrote ${file}: ${(statSync(OUT + file).size / 1e6).toFixed(2)} MB`);
};
const T0 = performance.now();
mkdirSync(OUT, { recursive: true });
let sdfMeta, loopCheck;

// ---------------------------------------------------------------- the model: glb with sky visibility, and its distance field
const model = await cooked('bake-model', g => {
  const m = buildModel(g);
  const tag = (name, src, v) => g.wrangle(name, src, { writes: { stone: 'f32' }, params: { v }, code: ({ n, stone, params }) => { for (let i = 0; i < n; i++) stone[i] = params.v; } });
  const both = g.normal('model_normals', g.merge('model_parts', [tag('sculpture_tagged', m.sculpture, 0), tag('plinth_tagged', m.plinth, 1)]));
  const glb = g.export('model_glb', both, { file: '../web/public/data/sculpture.glb', attributes: ['ao', 'stone'] });
  return { glb, sdf: buildSdf(g) };
});
{
  const f = model.values.get('model_sdf').fields.get('sdf'), d = f.layer('sdf'), RANGE = 0.25;
  const b = Uint8Array.from(d, v => Math.max(0, Math.min(255, Math.round((v / RANGE) * 127.5 + 127.5))));
  write('sdf.bin', b, model.G, ['model_sdf']);
  sdfMeta = { res: f.dims, bmin: f.origin, bmax: f.origin.map((o, c) => o + f.dims[c] * f.dx), range: RANGE, encoding: 'r8: d / range * 0.5 + 0.5' };
  if (sdfMeta.bmin.some((v, c) => Math.abs(v - SDF_BOX[0][c]) > 1e-6)) throw new Error(`the sdf starts at ${sdfMeta.bmin}, not ${SDF_BOX[0]}`);
}
log(`  wrote sculpture.glb: ${(statSync(OUT + 'sculpture.glb').size / 1e6).toFixed(2)} MB`);

if (process.argv[2] === 'model') { log('model only (the tunnel left as it was)'); await closeGpu(); process.exit(0); }

// ---------------------------------------------------------------- the tunnel: time slices, cross-faded into a loop
const tunnel = await cooked('bake-tunnel', g => ({ tunnel: buildTunnel(g) }));
const t = tunnel.values.get('tunnel'), w = t.fields.get('wind'), D = t.detail.windslices, U = D.inflow;
const [RX, RY, RZ] = w.dims, NC = RX * RY * RZ, N = LOOP.slices, FADE = LOOP.fade;
if (D.slices !== N + FADE) throw new Error(`the tunnel recorded ${D.slices} slices, the loop wants ${N + FADE}`);
const solid = w.layer('solid'), slice = k => { const s = String(k).padStart(2, '0'); return ['vx', 'vy', 'vz', 'curl'].map(n => w.layer(`${n}_${s}`)); };
// ranges: the largest deviation from the free stream, and a high percentile of the vorticity (rarer peaks clip)
let dmax = 0; const curls = [];
for (let k = 0; k < D.slices; k++) {
  const [vx, vy, vz, c] = slice(k);
  for (let i = 0; i < NC; i += 1) { if (solid[i]) continue; dmax = Math.max(dmax, Math.abs(vx[i] - U), Math.abs(vy[i]), Math.abs(vz[i])); if (i % 7 === 0) curls.push(c[i]); }
}
curls.sort((a, b) => a - b);
const velRange = Math.ceil(dmax / U * 4) / 4 * U, vortRange = Math.ceil(curls[Math.floor(curls.length * 0.9995)] * 1.2);
const enc = x => Math.max(0, Math.min(255, Math.round(x * 127.5 + 127.5)));
const ssqrt = v => Math.sign(v) * Math.sqrt(Math.min(1, Math.abs(v)));
const vel = new Uint8Array(NC * 4 * N);
for (let s = 0; s < N; s++) {
  // the loop is the slices after the first FADE; its last FADE slices turn into the ones recorded just before it starts
  const a = slice(FADE + s), j = s - (N - FADE), wgt = j >= 0 ? (j + 1) / (FADE + 1) : 0, b = j >= 0 ? slice(j) : null;
  const base = s * NC * 4;
  for (let i = 0; i < NC; i++) {
    const mix = q => (b ? a[q][i] * (1 - wgt) + b[q][i] * wgt : a[q][i]);
    vel[base + i * 4] = enc(ssqrt((mix(0) - U) / velRange)); vel[base + i * 4 + 1] = enc(ssqrt(mix(1) / velRange)); vel[base + i * 4 + 2] = enc(ssqrt(mix(2) / velRange));
    vel[base + i * 4 + 3] = enc(Math.sqrt(Math.min(1, mix(3) / vortRange)) * 2 - 1);
  }
}
// the loop's seam: the change from its last slice to its first should be like the change between any two neighbours
{
  const rms = (a, b) => { let s = 0, n = 0; for (let i = 0; i < NC * 4; i += 4 * 3) { const d = vel[a + i] - vel[b + i], e = vel[a + i + 2] - vel[b + i + 2]; s += d * d + e * e; n += 2; } return Math.sqrt(s / n); };
  let step = 0; for (let k = 0; k + 1 < N; k++) step += rms(k * NC * 4, (k + 1) * NC * 4) / (N - 1);
  const seam = rms((N - 1) * NC * 4, 0);
  log(`  loop: neighbouring slices differ by ${step.toFixed(2)} (rms, in steps of the encoding), the seam by ${seam.toFixed(2)}`);
  if (seam > 1.6 * step) throw new Error(`the loop's seam (${seam.toFixed(2)}) differs much more than neighbouring slices (${step.toFixed(2)})`);
  loopCheck = { step: +step.toFixed(3), seam: +seam.toFixed(3) };
}
write('velocity.bin', vel, tunnel.G, ['tunnel']);

const files = ['velocity.bin', 'sdf.bin', 'sculpture.glb'];
const meta = {
  U, slices: N, sliceDt: D.every, res: w.dims, bmin: w.origin, bmax: w.origin.map((o, c) => o + w.dims[c] * w.dx), velRange, vortRange,
  encoding: 'rgba8: sign * sqrt(|(v - U) / velRange|), a = sqrt(|curl| / vortRange); x fastest, slices stacked in z',
  sdf: sdfMeta, model: { file: 'sculpture.glb', attributes: { _AO: 'sky seen (0..1)', _STONE: '1 on the plinth, 0 on the sculpture' } },
  sim: { dx: D.dx, cells: D.cells, dims: D.dims, seconds: D.seconds, spinup: LOOP.spinup / U, fade: FADE, wake: D.wake, flux: D.flux, sheds: D.probes[0]?.frequency ?? null, loop: loopCheck },
  files, bytes: files.reduce((a, f) => a + statSync(OUT + f).size, 0), made: 'Daedala: scenes/sculpture.ts, scenes/tunnel.ts (bake.mjs)',
};
writeFileSync(OUT + 'meta.json', JSON.stringify(meta, null, 1));
recordOutput(OUT + 'meta.json', [{ graph: model.G, nodes: ['model_glb', 'model_sdf'] }, { graph: tunnel.G, nodes: ['tunnel'] }]);
log(`  velocity ${RX}x${RY}x${RZ} x ${N} slices every ${D.every.toFixed(3)} s; velRange ${velRange} m/s, vortRange ${vortRange} 1/s; wake deficit ${D.wake.deficit}, sheds at ${meta.sim.sheds} Hz`);
log(`bake done in ${((performance.now() - T0) / 1000).toFixed(1)} s: ${(meta.bytes / 1e6).toFixed(1)} MB of data`);
await closeGpu();
