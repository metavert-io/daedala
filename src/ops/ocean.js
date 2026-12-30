// ocean: the sea's surface at a moment (src/solvers/ocean.js): wind waves from a JONSWAP spectrum for the wind and fetch, plus
// swell, as Gerstner waves on a periodic tile. A grid displaced to the surface, with its normals, the water's velocity there,
// and where the crests fold (whitecaps).
import { Geometry } from '../geo/geometry.js';
import { fail } from '../errors.js';
import { plannedFits, plannedWork } from '../geo/limits.js';
import { settle, trapGpuErrors } from '../host/gpu.js';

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
    cutoff: { type: 'number', default: 0, min: 0, doc: "Metres: the wind sea's Gerstner waves only longer than this, carrying JONSWAP's share of the energy below its frequency (detail.ocean.share); the shorter ones are windwaves' FFT cascades (its long: true does both); the tile grows to 16 cutoffs if it is smaller (chosen: room for the waves under the cutoff; detail.ocean.tile). 0: every wave." },
  },
  reads: [], writes: ['points: P, N, v, fold, foam', 'detail.ocean (Hs, Tp, lambda, waves)'],
  example: "g.ocean('sea', { size: [80, 80], wind: 12, fetch: 30000, swell: [0.8, 11, 200], time: 3 })",
  pitfalls: ['Hs follows JONSWAP growth: a short fetch keeps a strong wind\'s sea small.', 'Pages use daedala/solvers/ocean directly (CPU sampler, TSL nodes, baked textures).'],
  cook: async (ctx, _, s) => {
    const { createOcean } = await import('../solvers/ocean.js');   // three.js only when the op runs
    const deg = Math.PI / 180;
    const sea = createOcean({ wind: s.wind, heading: s.heading * deg, fetch: s.fetch, depth: s.depth > 0 ? s.depth : Infinity, swell: { height: s.swell[0], period: s.swell[1], heading: s.swell[2] * deg }, choppiness: s.choppiness, components: s.components, tile: s.tile, seed: s.seed, ...(s.cutoff > 0 ? { cutoff: s.cutoff } : {}) });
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
    g.detail.ocean = { ...sea.stats, waves: sea.waves.length, tile: sea.tile, time: s.time };
    return g;
  },
};

// windwaves: the wind sea shorter than a cutoff as an inverse FFT over periodic cascades (src/solvers/windwaves.js, ported
// from Swash), from the same JONSWAP spectrum as ocean's Gerstner waves; with long, the Gerstner waves longer than the cutoff
// (and the swell) as well, so the grid is the whole sea.
const FOAM_WARMUP = 12, WARMUP_FPS = 30;   // (chosen: about three foam lives, 3.85 s each, so whitecaps have their history)
const windwaves = {
  name: 'windwaves', version: 1, category: 'simulate',
  summary: "The wind sea shorter than a cutoff (8 m) as FFT cascades on the GPU (ported from Swash), drawn from ocean's JONSWAP spectrum, and with long the Gerstner waves above the cutoff and the swell: one sea. A grid displaced to the surface with normals N, fold and foam (whitecaps, Monahan's cover); detail.windwaves has the heights each part carries, measured on the GPU's fields against the spectrum and JONSWAP's growth law.",
  inputs: { min: 0, max: 0 },
  settings: {
    size: { type: 'vec2', default: [64, 64], min: 0.1, doc: 'The patch (m) in x and z, centred on center.' },
    center: { type: 'vec2', default: [0, 0] },
    dx: { type: 'number', default: 0.25, min: 0.01, doc: 'Grid spacing (m). The cascades hold waves down to 2 cm; the grid samples them at its spacing.' },
    time: { type: 'number', default: 0, min: 0, max: 1e7, doc: 'Seconds. The sea repeats every 1,024 s (the op runs it from 12 s before, whatever the time).' },
    wind: { type: 'number', default: 8, min: 0, doc: 'Wind speed 10 m up (m/s): 3 a breeze, 10 fresh, 17 a gale.' },
    heading: { type: 'number', default: 0, doc: 'Where the wind blows toward, degrees from +x toward +z.' },
    fetch: { type: 'number', default: 20000, min: 100, doc: 'Open water upwind (m).' },
    depth: { type: 'number', default: 0, min: 0, doc: 'Water depth for the dispersion (m); 0: deep.' },
    cutoff: { type: 'number', default: 8, min: 0.5, max: 60, doc: 'Metres: the cascades carry the waves shorter than this; longer ones are Gerstner waves (long).' },
    long: { type: 'bool', default: true, doc: "Add the Gerstner waves longer than the cutoff and the swell (ocean's, with its cutoff): the whole sea. false: the cascades only." },
    swell: { type: 'vec3', default: [0, 10, 0], doc: 'Swell from far away, with long: [significant height (m), period (s), heading (degrees)].' },
    choppiness: { type: 'number', default: 1, min: 0, max: 2, doc: "The cascades' horizontal displacement: 1 as linear theory has it, 0 none." },
    resolution: { type: 'enum', values: [128, 256, 512], default: 256, doc: 'Texels along each tile.' },
    cascades: { type: 'enum', values: [3, 4], default: 3, doc: 'Tiles (61.7, 10.13 and 1.637 m; with 4, 61.7, 17.93, 5.231, 1.517 m).' },
    whitecaps: { type: 'number', default: 1, min: 0, max: 4, doc: "A multiple of the whitecap cover for the wind (Monahan and O'Muircheartaigh 1980); none under 5 m/s." },
    seed: { type: 'number', default: 1 },
  },
  reads: [], writes: ['points: P, N, fold, foam', 'detail.windwaves (Hs of each part, measured and expected, per band, whitecaps)'],
  example: "g.windwaves('sea', { size: [60, 60], wind: 9, fetch: 20000, time: 30 })",
  pitfalls: [
    "Hs follows JONSWAP's growth law for the wind and fetch: the cascades carry only the share above the cutoff's frequency (detail.windwaves.share), most of a long fetch's sea is longer.",
    'The grid samples the cascades at its spacing: waves shorter than 2 dx alias; pages read the textures (daedala/solvers/windwaves) instead.',
    `Whitecaps need a history: the op runs the sea from time - ${FOAM_WARMUP} s at ${WARMUP_FPS} frames a second.`,
  ],
  cook: async (ctx, _, s) => {
    const deg = Math.PI / 180, nx = Math.max(1, Math.round(s.size[0] / s.dx)), nz = Math.max(1, Math.round(s.size[1] / s.dx)), n = (nx + 1) * (nz + 1), nq = nx * nz;
    if (n > 4e6) fail('setting_range', `The grid would have ${n} points; use a coarser dx or a smaller size.`);
    const N = s.resolution, C = s.cascades, steps = Math.round(FOAM_WARMUP * WARMUP_FPS) + 1;   // (the whole warmup whatever the time: the sea is periodic, so it runs from before 0 too)
    const { createOcean } = await import('../solvers/ocean.js');
    const long = s.long ? createOcean({ wind: s.wind, heading: s.heading * deg, fetch: s.fetch, depth: s.depth > 0 ? s.depth : Infinity, swell: { height: s.swell[0], period: s.swell[1], heading: s.swell[2] * deg }, choppiness: 0.8, seed: s.seed, cutoff: s.cutoff }) : null;
    plannedWork(ctx.limits, 'windwaves', steps * N * N * C * (2 * Math.log2(N) + 2) + n * (C + (long ? long.waves.length : 0)), { where: 'windwaves', product: `texel passes and point samples (${steps} steps x ${N * N * C} texels; ${n} points)`, ask: 'A lower resolution, fewer cascades, a coarser dx or a smaller size' });
    plannedFits(ctx.limits, { points: n, prims: nq, vertices: 4 * nq, values: 8 * n }, `windwaves (a grid of ${nx + 1} x ${nz + 1} points)`);
    // the solver's buffers (kx, kz, w, stretch; h0; two pairs of four complex numbers; foam) and what is read back
    for (const [v, what] of [[4 * N * N * C, 'modes'], [4 * N * N * C, 'initial amplitudes'], [16 * N * N * C, 'transforms'], [N * N * C, 'foam'], [9 * N * N * C, 'fields read back']]) ctx.reserve(2 * v, `the wind waves' ${what} (${C} tiles of ${N} x ${N})`);
    const gpu = await ctx.gpu();
    const { createWindWaves } = await import('../solvers/windwaves.js');
    const ww = createWindWaves(gpu.renderer, { wind: s.wind, heading: s.heading * deg, fetch: s.fetch, depth: s.depth > 0 ? s.depth : Infinity, cutoff: s.cutoff, size: N, cascades: C, choppiness: s.choppiness, whitecaps: s.whitecaps, seed: s.seed });
    let r;
    await trapGpuErrors(gpu, 'the wind waves', async () => {
      for (let k = steps - 1; k >= 0; k--) { ww.step(s.time - k / WARMUP_FPS); if (k % 60 === 0) await settle(gpu); }
      r = await ww.readback();
    });
    // the cascades' fields at a world point: bilinear in each tile (its texels are where the transform is exact)
    const sample = (x, z) => {
      const out = [0, 0, 0, 0, 0];   // dx, dy, dz, fold - 1, foam
      ww.bands.forEach((b, c) => {
        const cr = Math.cos(b.turn), sr = Math.sin(b.turn), u = (x * cr + z * sr) / b.patch * N, v = (z * cr - x * sr) / b.patch * N;
        const i0 = Math.floor(u), j0 = Math.floor(v), fu = u - i0, fv = v - j0, F = r.fields[c];
        const at = (i, j) => (((j % N) + N) % N) * N + (((i % N) + N) % N);
        const w = [[at(i0, j0), (1 - fu) * (1 - fv)], [at(i0 + 1, j0), fu * (1 - fv)], [at(i0, j0 + 1), (1 - fu) * fv], [at(i0 + 1, j0 + 1), fu * fv]];
        for (const [t, k] of w) { out[0] += k * F.dx[t]; out[1] += k * F.dy[t]; out[2] += k * F.dz[t]; out[3] += k * (F.fold[t] - 1); if (c === ww.foamBand) out[4] += k * F.foam[t]; }
      });
      return out;
    };
    const x0 = s.center[0] - s.size[0] / 2, z0 = s.center[1] - s.size[1] / 2;
    const A = (Type, k, what) => ctx.alloc(Type, k, `the sea's ${what}`);
    const P = A(Float32Array, n * 3, 'positions'), Nn = A(Float32Array, n * 3, 'normals'), fold = A(Float32Array, n, 'fold'), foam = A(Float32Array, n, 'foam');
    for (let k = 0; k <= nz; k++) for (let i = 0; i <= nx; i++) {
      const q = k * (nx + 1) + i, x = x0 + i * s.dx, z = z0 + k * s.dx, f = sample(x, z);
      const L = long ? long.displacement(x, z, s.time) : [0, 0, 0];
      P.set([x + f[0] + L[0], f[1] + L[1], z + f[2] + L[2]], q * 3);
      // (the two Jacobians to first order: 1 + the divergence of each displacement)
      const JL = long ? long.jacobian(x, z, s.time) : 1; fold[q] = JL + f[3];
      foam[q] = Math.min(1, Math.max(f[4], long ? Math.max(0, (0.6 - JL) / 0.4) : 0));
    }
    const at = (i, k) => { i = Math.min(nx, Math.max(0, i)); k = Math.min(nz, Math.max(0, k)); return (k * (nx + 1) + i) * 3; };
    for (let k = 0; k <= nz; k++) for (let i = 0; i <= nx; i++) {
      const a = at(i + 1, k), b = at(i - 1, k), c = at(i, k + 1), e = at(i, k - 1);
      const tx = [P[a] - P[b], P[a + 1] - P[b + 1], P[a + 2] - P[b + 2]], tz = [P[c] - P[e], P[c + 1] - P[e + 1], P[c + 2] - P[e + 2]];
      const nrm = [tz[1] * tx[2] - tz[2] * tx[1], tz[2] * tx[0] - tz[0] * tx[2], tz[0] * tx[1] - tz[1] * tx[0]], l = Math.hypot(...nrm) || 1;
      Nn.set(nrm.map(v => v / l), at(i, k));
    }
    const start = A(Uint32Array, nq + 1, "quads' starts"), corner = A(Uint32Array, 4 * nq, "quads' corners"), closed = A(Uint8Array, nq, "quads' closed flags").fill(1);
    for (let k = 0, q = 0; k < nz; k++) for (let i = 0; i < nx; i++, q++) { const a = k * (nx + 1) + i; start[q] = 4 * q; corner.set([a, a + nx + 1, a + nx + 2, a + 1], 4 * q); }
    start[nq] = 4 * nq;
    const g = Geometry.fromPositions(P);
    g.setTopology(start, corner, closed);
    g.points.set('N', 'f32', 3, Nn); g.points.set('fold', 'f32', 1, fold); g.points.set('foam', 'f32', 1, foam);
    // measured on the GPU's fields: each tile's height variance, and the whitecap cover (the largest tile's mean foam)
    const measured = r.fields.map(F => { let a = 0, b = 0; for (const h of F.dy) { a += h; b += h * h; } return b / F.dy.length - (a / F.dy.length) ** 2; });
    const FF = r.fields[ww.foamBand].foam;   // (the cascade that makes the whitecaps)
    let cover = 0; for (const v of FF) cover += Math.min(v, 1); cover /= FF.length;
    const HsWind = 4 * Math.sqrt(measured.reduce((t, v) => t + v, 0)), HsLong = long ? long.stats.Hs : 0, swellVar = long ? (s.swell[0] / 4) ** 2 : 0;
    g.detail.windwaves = {
      time: s.time, wind: s.wind, fetch: s.fetch, cutoff: s.cutoff, Tp: ww.stats.Tp,
      HsLaw: ww.stats.HsSea, share: ww.stats.share, Hs: HsWind, HsExpected: ww.stats.Hs,
      HsLong: long ? 4 * Math.sqrt(Math.max(0, (HsLong / 4) ** 2 - swellVar)) : 0, longShare: long ? long.stats.share : 0,
      // the wind sea: the Gerstner waves above the cutoff and the cascades below it (the swell left out)
      HsSea: long ? 4 * Math.sqrt(Math.max(0, (HsLong / 4) ** 2 - swellVar) + (HsWind / 4) ** 2) : HsWind,
      bands: ww.stats.bands.map((b, i) => ({ ...b, measured: measured[i], ratio: b.expected > 0 ? measured[i] / b.expected : 0 })),
      whitecaps: { measured: cover, expected: ww.stats.whitecaps },
      resolution: N, cascades: C,
    };
    return g;
  },
};

export default [ocean, windwaves];
