// ocean: the sea's surface at a moment (src/solvers/ocean.js): wind waves from a JONSWAP spectrum for the wind and fetch, plus
// swell, as Gerstner waves on a periodic tile. A grid displaced to the surface, with its normals, the water's velocity there,
// and where the crests fold (whitecaps).
import { Geometry } from '../geo/geometry.js';
import { fail } from '../errors.js';
import { plannedFits, plannedWork } from '../geo/limits.js';

const ocean = {
  name: 'ocean', version: 1, category: 'simulate',
  summary: 'The sea at a moment: wind waves (JONSWAP spectrum for the wind speed and fetch) and swell as Gerstner waves that repeat over a tile. A grid displaced to the surface, with normals N, velocity v (orbital), fold (below 1 where crests crowd; whitecaps under about 0.5) and foam; detail.ocean has Hs, Tp and the waves.',
  inputs: { min: 0, max: 0 },
  settings: {
    size: { type: 'vec2', default: [64, 64], min: 0.1, doc: 'The patch (m) in x and z, centred on center.' },
    center: { type: 'vec2', default: [0, 0] },
    dx: { type: 'number', default: 0.5, min: 0.01, doc: 'Grid spacing (m).' },
    time: { type: 'number', default: 0 },
    wind: { type: 'number', default: 8, min: 0, doc: 'Wind speed 10 m up (m/s): 3 a breeze, 10 fresh, 17 a gale, 25 a storm.' },
    heading: { type: 'number', default: 0, doc: 'Where the wind blows toward, degrees from +x toward +z.' },
    fetch: { type: 'number', default: 20000, min: 100, doc: 'Open water upwind (m): a bay a few km, a coast tens of km.' },
    depth: { type: 'number', default: 0, min: 0, doc: 'Water depth for the dispersion (m); 0: deep.' },
    swell: { type: 'vec3', default: [0, 10, 0], doc: 'Swell from far away: [significant height (m), period (s), heading (degrees)].' },
    choppiness: { type: 'number', default: 0.8, min: 0, max: 0.95, doc: 'How far the crests lean, as a share of what folds them over.' },
    components: { type: 'int', default: 48, min: 4, max: 512 },
    tile: { type: 'number', default: 256, min: 8, doc: 'The sea repeats every tile metres.' },
    seed: { type: 'number', default: 1 },
  },
  reads: [], writes: ['points: P, N, v, fold, foam', 'detail.ocean (Hs, Tp, lambda, waves)'],
  example: "g.ocean('sea', { size: [80, 80], wind: 12, fetch: 30000, swell: [0.8, 11, 200], time: 3 })",
  pitfalls: ['Hs follows JONSWAP growth: a short fetch keeps a strong wind\'s sea small.', 'Pages use daedala/solvers/ocean directly (CPU sampler, TSL nodes, baked textures).'],
  cook: async (ctx, _, s) => {
    const { createOcean } = await import('../solvers/ocean.js');   // three.js only when the op runs
    const deg = Math.PI / 180;
    const sea = createOcean({ wind: s.wind, heading: s.heading * deg, fetch: s.fetch, depth: s.depth > 0 ? s.depth : Infinity, swell: { height: s.swell[0], period: s.swell[1], heading: s.swell[2] * deg }, choppiness: s.choppiness, components: s.components, tile: s.tile, seed: s.seed });
    const nx = Math.max(1, Math.round(s.size[0] / s.dx)), nz = Math.max(1, Math.round(s.size[1] / s.dx));
    if ((nx + 1) * (nz + 1) > 4e6) fail('setting_range', `The grid would have ${(nx + 1) * (nz + 1)} points; use a coarser dx or a smaller size.`);
    // (every point sums every wave, a few times over: WORK_LIMITS.ocean, before any point is made)
    plannedWork(ctx.limits, 'ocean', (nx + 1) * (nz + 1) * sea.waves.length, { where: 'ocean', product: `wave terms (${(nx + 1) * (nz + 1)} points x ${sea.waves.length} waves)`, ask: 'Fewer components, or a coarser dx or a smaller size' });
    const x0 = s.center[0] - s.size[0] / 2, z0 = s.center[1] - s.size[1] / 2, n = (nx + 1) * (nz + 1), nq = nx * nz;
    // (the grid's points with their eleven numbers and its quads, held to the node's limits before any is made)
    plannedFits(ctx.limits, { points: n, prims: nq, vertices: 4 * nq, values: 11 * n }, `ocean (a grid of ${nx + 1} x ${nz + 1} points)`);
    const A = (Type, k, what) => ctx.alloc(Type, k, `the sea's ${what}`);
    const P = A(Float32Array, n * 3, 'positions'), N = A(Float32Array, n * 3, 'normals'), V = A(Float32Array, n * 3, 'velocities'), fold = A(Float32Array, n, 'fold'), foam = A(Float32Array, n, 'foam');
    for (let k = 0; k <= nz; k++) for (let i = 0; i <= nx; i++) {
      const q = k * (nx + 1) + i, x = x0 + i * s.dx, z = z0 + k * s.dx, [dx, dy, dz] = sea.displacement(x, z, s.time);
      P.set([x + dx, dy, z + dz], q * 3);
      V.set(sea.velocityAt(x + dx, dy, z + dz, s.time), q * 3);
      const J = sea.jacobian(x, z, s.time); fold[q] = J; foam[q] = Math.min(1, Math.max(0, (0.6 - J) / 0.4));
    }
    // normals from the displaced grid (central differences)
    const at = (i, k) => { i = Math.min(nx, Math.max(0, i)); k = Math.min(nz, Math.max(0, k)); return (k * (nx + 1) + i) * 3; };
    for (let k = 0; k <= nz; k++) for (let i = 0; i <= nx; i++) {
      const a = at(i + 1, k), b = at(i - 1, k), c = at(i, k + 1), e = at(i, k - 1);
      const tx = [P[a] - P[b], P[a + 1] - P[b + 1], P[a + 2] - P[b + 2]], tz = [P[c] - P[e], P[c + 1] - P[e + 1], P[c + 2] - P[e + 2]];
      const nrm = [tz[1] * tx[2] - tz[2] * tx[1], tz[2] * tx[0] - tz[0] * tx[2], tz[0] * tx[1] - tz[1] * tx[0]], l = Math.hypot(...nrm) || 1;
      N.set(nrm.map(v => v / l), at(i, k));
    }
    // the quads, closed, straight into the topology's arrays (as setPolys would lay them out)
    const start = A(Uint32Array, nq + 1, "quads' starts"), corner = A(Uint32Array, 4 * nq, "quads' corners"), closed = A(Uint8Array, nq, "quads' closed flags").fill(1);
    for (let k = 0, q = 0; k < nz; k++) for (let i = 0; i < nx; i++, q++) { const a = k * (nx + 1) + i; start[q] = 4 * q; corner.set([a, a + nx + 1, a + nx + 2, a + 1], 4 * q); }
    start[nq] = 4 * nq;
    const g = Geometry.fromPositions(P);
    g.setTopology(start, corner, closed);
    g.points.set('N', 'f32', 3, N); g.points.set('v', 'f32', 3, V); g.points.set('fold', 'f32', 1, fold); g.points.set('foam', 'f32', 1, foam);
    g.detail.ocean = { ...sea.stats, waves: sea.waves.length, tile: s.tile, time: s.time };
    return g;
  },
};

export default [ocean];
