// uplift: a tectonic uplift field over a height field (src/solvers/tectonics.js): plates, mountain belts where they converge,
// rifts where they part, ridges you draw.
import { pickField } from './fields.js';
import { fail } from '../errors.js';
import { tectonics } from '../solvers/tectonics.js';
import { plannedFits, plannedWork } from '../geo/limits.js';

const uplift = {
  name: 'uplift', version: 1, category: 'fields',
  summary: "Tectonic uplift over a height field: Voronoi plates each with its own velocity; mountain belts rise where plates converge (fastest head-on), rifts sink where they part, plus ridges you draw as polylines. Writes the layers uplift (m/yr), plate, convergence and boundary.",
  inputs: { min: 1, max: 1, doc: 'Geometry with a height field (only its grid is used).' },
  settings: {
    field: { type: 'string', default: '', doc: 'Which field (default: the only one).' },
    seed: { type: 'int', default: 1, doc: 'Places the plates and their velocities.' },
    plates: { type: 'int', default: 8, min: 2, max: 64, doc: 'How many plates (scattered over 1.6 times the field, so their boundaries cross it).' },
    rate: { type: 'number', default: 1e-3, min: 0, doc: 'Uplift at the crest of a head-on collision at full speed, m/yr (1 mm/yr is an active range).' },
    width: { type: 'number', default: 3000, min: 0, doc: 'Half-width of a mountain belt, m (Gaussian; varies along the belt by half of this).' },
    warp: { type: 'number', default: 2500, min: 0, doc: 'How far boundaries wander from straight Voronoi edges, m.' },
    rift: { type: 'number', default: 0.3, min: 0, doc: 'Subsidence where plates part, as a share of rate.' },
    background: { type: 'number', default: 0.05, doc: 'Uplift everywhere, as a share of rate.' },
    edge: { type: 'number', default: 0, min: 0, doc: 'Metres over which uplift fades to zero at the field edges (for solvers that hold the edges).' },
    spines: {
      type: 'array', default: [], doc: "Drawn ridges: [{ points: [[x, z], ...], height: 1 (share of rate), width: m }].",
      check: (v, key, op, node) => v.map(s => {
        if (!s || !Array.isArray(s.points) || !s.points.length || !s.points.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))) fail('setting_type', `each spine needs points: [[x, z], ...], got ${JSON.stringify(s)?.slice(0, 80)}.`, { node, op: op.name });
        return { points: s.points.map(p => p.slice()), height: s.height ?? 1, width: s.width ?? 2000 };
      }),
    },
  },
  reads: ['field: (grid only)'], writes: ['field: uplift (m/yr), plate, convergence (-1..1), boundary (m)', 'detail.uplift'],
  example: "g.uplift('rise', ground, { seed: 4, plates: 7, rate: 1e-3, width: 3500 })",
  pitfalls: ['Uplift is a rate: run it through streampower (or multiply by years yourself) to raise ground.', 'Plate seeds are random over 1.6 times the field: with few plates, a small field may lie inside one plate and get no belt; try another seed or more plates.'],
  cook(ctx, [src], s) {
    const g = src.clone();
    const [, f] = pickField(ctx, g, s.field);
    const [nx, nz] = f.dims, N = nx * nz;
    // what the field comes out with (the layers it has and the four uplift adds) and what the cook holds while it works
    // (src/solvers/tectonics.js: the uplift, convergence and boundary layers, the plates (bytes) and the warp on a lattice of
    // about 250 m, two values a node; the plate layer here), before any is made
    const adds = ['uplift', 'plate', 'convergence', 'boundary'].filter(k => !f.layers.has(k)).length;
    plannedFits(ctx.limits, { values: (f.layers.size + adds) * N }, `uplift (${f.layers.size + adds} layers of ${nx} x ${nz} cells)`);
    // (every cell tests every plate and every segment of every spine, with its belt's noise as some sixteen more: WORK_LIMITS.uplift)
    let segments = 0; for (const sp of s.spines) segments += Math.max(1, sp.points.length - 1);
    plannedWork(ctx.limits, 'uplift', N * (16 + s.plates + segments), { where: 'uplift', product: `cell tests (${N} cells x (16 + ${s.plates} plates + ${segments} spine segments))`, ask: 'Fewer spine points or plates, or a coarser field' });
    const step = Math.max(1, Math.round(250 / f.dx)), lattice = (Math.ceil(nx / step) + 2) * (Math.ceil(nz / step) + 2);
    for (const [v, what] of [[N, 'uplift'], [N, 'convergence'], [N, 'boundary'], [N / 4, 'plates'], [lattice, "warp's x"], [lattice, "warp's z"]]) ctx.reserve(v, `the uplift model's ${what} (${nx} x ${nz} cells)`);
    const r = tectonics({ nx, nz, dx: f.dx, origin: [f.origin[0], f.origin[2]], seed: s.seed, plates: s.plates, rate: s.rate, width: s.width, warp: s.warp, rift: s.rift, background: s.background, edge: s.edge, spines: s.spines });
    const plate = ctx.alloc(Float32Array, N, "uplift's plate layer"); plate.set(r.plate);
    f.setLayer('uplift', r.uplift); f.setLayer('plate', plate); f.setLayer('convergence', r.convergence); f.setLayer('boundary', r.boundary);
    let mx = -Infinity, mn = Infinity, sum = 0; for (const v of r.uplift) { mx = Math.max(mx, v); mn = Math.min(mn, v); sum += v; }
    g.detail.uplift = { max: mx, min: mn, mean: sum / r.uplift.length, plates: r.plates.length };
    return g;
  },
};

export default [uplift];
