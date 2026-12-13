// Benchmarks for the hard-surface ops (uv, boolean, bevel, remesh) on meshes of about 10 thousand, 100 thousand and a
// million triangles, each against a time budget (milliseconds on an Apple M-series Mac mini, with headroom). Not part of
// `npm test`: run it by hand or from a profiling job.
//
//   node test/bench/heavy/hardsurface.bench.js                    every op, every size
//   node test/bench/heavy/hardsurface.bench.js --only uv --sizes 10k,100k
//   node test/bench/heavy/hardsurface.bench.js --json             one JSON object (results, and which ran over budget)
//
// Exits 1 when any case runs over its budget.
import { runOp, box, mesh } from '../../unit/shapes.js';

// a field of separate cubes, each of 24 quads (48 triangles), every edge sharp
function cubes(n) {
  const one = box(0.5, 0.5, 0.5, 2), count = Math.max(1, Math.round(n / 48)), side = Math.ceil(Math.sqrt(count)), P = [], polys = [];
  for (let c = 0; c < count; c++) {
    const o = P.length / 3, x = (c % side) * 0.8, z = Math.floor(c / side) * 0.8;
    for (let i = 0; i < one.pointCount; i++) P.push(one.P[i * 3] + x, one.P[i * 3 + 1], one.P[i * 3 + 2] + z);
    for (let p = 0; p < one.primCount; p++) polys.push(Array.from(one.vertPoint.subarray(one.primStart[p], one.primStart[p + 1]), v => v + o));
  }
  return mesh(P, polys);
}

const SIZES = { '10k': 1e4, '100k': 1e5, '1m': 1e6 };

// Each case: make(n) builds its input(s) of about n triangles; run(inputs) times the op; budget by size.
const CASES = [
  {
    op: 'uv', what: 'a UV sphere (curved everywhere: eight charts, the largest linear solves)',
    make: n => { const rows = Math.round(Math.sqrt(n / 4)); return runOp('sphere', [], { rows, cols: rows * 2 }).then(g => [g]); },
    run: inputs => runOp('uv', inputs),
    budget: { '10k': 1000, '100k': 4000, '1m': 40000 },
  },
  {
    op: 'uv', what: 'a box of quads (flat charts, packing)',
    make: n => Promise.resolve([box(1, 0.6, 1.4, Math.max(1, Math.round(Math.sqrt(n / 12))))]),
    run: inputs => runOp('uv', inputs),
    budget: { '10k': 400, '100k': 1500, '1m': 8000 },
  },
  {
    op: 'uv', what: 'a field of rounded cubes (hard surface: flat faces taken out whole, strips and corners charted round them)',
    make: n => runOp('bevel', [cubes(n / 3.5)], { width: 0.04, segments: 3 }).then(g => [g]),
    run: inputs => runOp('uv', inputs),
    budget: { '10k': 2500, '100k': 8000, '1m': 90000 },
  },
  {
    op: 'boolean', what: 'a sphere minus another overlapping it (half the triangles each)',
    make: async n => { const rows = Math.round(Math.sqrt(n / 8)); return [await runOp('sphere', [], { rows, cols: rows * 2 }), await runOp('sphere', [], { rows, cols: rows * 2, radius: 0.8, center: [0.9, 0.2, 0.1] })]; },
    run: inputs => runOp('boolean', inputs, { operation: 'difference' }),
    budget: { '10k': 300, '100k': 1200, '1m': 8000 },
  },
  {
    op: 'bevel', what: 'a field of cubes, every edge bevelled (12 edges and 8 corners a cube), 3 segments',
    make: n => Promise.resolve([cubes(n)]),
    run: inputs => runOp('bevel', inputs, { width: 0.04, segments: 3 }),
    budget: { '10k': 300, '100k': 2000, '1m': 25000 },
  },
  {
    op: 'remesh', what: 'isotropic: a UV sphere to even triangles at its own mean edge length (5 passes, distance measured)',
    make: n => { const rows = Math.round(Math.sqrt(n / 4)); return runOp('sphere', [], { rows, cols: rows * 2 }).then(g => [g]); },
    run: inputs => runOp('remesh', inputs),
    budget: { '10k': 800, '100k': 5000, '1m': 50000 },
  },
  {
    op: 'remesh', what: 'voxel: a UV sphere of n triangles through a 128-cell volume (about 100k triangles out, 2 passes)',
    make: n => { const rows = Math.round(Math.sqrt(n / 4)); return runOp('sphere', [], { rows, cols: rows * 2 }).then(g => [g]); },
    run: inputs => runOp('remesh', inputs, { mode: 'voxel', voxel: 2 / 128, iterations: 2 }),
    budget: { '10k': 12000, '100k': 15000, '1m': 25000 },
  },
];

const args = process.argv.slice(2), opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const only = opt('--only')?.split(','), sizes = (opt('--sizes') ?? '10k,100k,1m').toLowerCase().split(','), json = args.includes('--json');
const results = [];
for (const c of CASES) {
  if (only && !only.includes(c.op)) continue;
  for (const size of sizes) {
    const n = SIZES[size]; if (!n) throw new Error(`unknown size ${size} (10k, 100k, 1m)`);
    const inputs = await c.make(n);
    const tris = inputs.reduce((s, g) => { let t = 0; for (let p = 0; p < g.primCount; p++) t += Math.max(0, g.primStart[p + 1] - g.primStart[p] - 2); return s + t; }, 0);
    const t0 = performance.now(), out = await c.run(inputs), ms = performance.now() - t0;
    const r = { op: c.op, what: c.what, size, triangles: tris, ms: Math.round(ms), budget: c.budget[size], over: ms > c.budget[size], outPrims: out.primCount };
    results.push(r);
    if (!json) console.log(`${r.over ? 'OVER' : 'ok  '} ${c.op.padEnd(8)} ${size.padEnd(5)} ${String(tris).padStart(8)} tris ${String(r.ms).padStart(7)} ms (budget ${r.budget})  ${c.what}`);
  }
}
const over = results.filter(r => r.over);
if (json) console.log(JSON.stringify({ ok: !over.length, results, over: over.map(r => `${r.op} ${r.size}`) }));
process.exitCode = over.length ? 1 : 0;
