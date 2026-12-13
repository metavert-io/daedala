// The sand: the figure filled with grains, and when each one lets go. A signed-distance volume of the figure gives the inside
// test, each grain's depth below the surface and the surface's normal over it (the page shades the standing figure with
// them); the grains sit on a jittered lattice at the grain spacing, eight to a solver cell. Then a front sweeps through the
// body from the back (downwind) forward and from the seat up: the lower back first, then the shoulders and arms, the knees
// and feet, the face last; ragged in big lobes (whole limbs go at once) and small ones, the far side a little before the
// near one and the skin a little before the core. Each grain's rank along the front becomes its release time.
//
//   daedala test scenes/grains.ts
//   daedala render scenes/grains.ts timed --color release --view persp
import { graph } from 'daedala';
import { buildFigure } from './figure.ts';
import { RELEASE_START } from './lib.ts';

// the grain spacing (resolution) and the sweep's duration: params the console's params view and `daedala params set` change
export const spacingParam = (g: any) => g.param('spacing', { type: 'number', default: 0.0105, min: 0.007, max: 0.02, step: 0.0005, doc: 'Distance between simulated grains (m); the solver cell is twice this. Smaller: more grains, a slower bake and more data.' });
export const sweepParam = (g: any) => g.param('sweep', { type: 'number', default: 3.6, min: 1, max: 8, step: 0.1, doc: 'Seconds the release front takes to cross the figure, from the first grain to the last.' });

export function buildGrains(g: any) {
  return g.once('grains', () => {
    const { figure } = buildFigure(g);
    const spacing = spacingParam(g), sweep = sweepParam(g);
    const field = g.sdf('figure_sdf', figure, { dx: 0.007, padding: 0.03 });
    const grains = g.generate('grains', [field], {
      params: { spacing, jitter: 0.3 }, seed: 17,
      code: ({ input, params: p, rand, detail }: any) => {
        const f = input(1).geo.fields.get('sdf'), phi = f.layer('sdf'), [NX, NY, NZ] = f.dims, h = f.dx, o = f.origin;
        // trilinear between cell centres (origin + (i + 0.5) * dx)
        const at = (x: number, y: number, z: number) => {
          const fx = Math.min(Math.max((x - o[0]) / h - 0.5, 0), NX - 1.001), fy = Math.min(Math.max((y - o[1]) / h - 0.5, 0), NY - 1.001), fz = Math.min(Math.max((z - o[2]) / h - 0.5, 0), NZ - 1.001);
          const i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz), u = fx - i, v = fy - j, w = fz - k;
          const c = (a: number, b: number, d: number) => phi[(i + a) + NX * ((j + b) + NY * (k + d))];
          const x0 = (c(0, 0, 0) * (1 - u) + c(1, 0, 0) * u) * (1 - v) + (c(0, 1, 0) * (1 - u) + c(1, 1, 0) * u) * v;
          const x1 = (c(0, 0, 1) * (1 - u) + c(1, 0, 1) * u) * (1 - v) + (c(0, 1, 1) * (1 - u) + c(1, 1, 1) * u) * v;
          return x0 * (1 - w) + x1 * w;
        };
        const s = p.spacing, lo = o, hi = [o[0] + NX * h, o[1] + NY * h, o[2] + NZ * h];
        const cnt = [0, 1, 2].map(c => Math.floor((hi[c] - lo[c]) / s));
        const P: number[] = [], N: number[] = [], depth: number[] = [];
        let id = 0, insideCells = 0;
        for (let k = 0; k < cnt[2]; k++) for (let j = 0; j < cnt[1]; j++) for (let i = 0; i < cnt[0]; i++, id++) {
          const x = lo[0] + (i + 0.5) * s + (rand(id, 0) - 0.5) * p.jitter * s;
          const y = lo[1] + (j + 0.5) * s + (rand(id, 1) - 0.5) * p.jitter * s;
          const z = lo[2] + (k + 0.5) * s + (rand(id, 2) - 0.5) * p.jitter * s;
          const d = at(x, y, z);
          if (d < 0) insideCells++;
          if (d >= 0 || y < s * 0.5) continue;   // inside the figure, and above the floor
          const e = h * 0.5, gx = at(x + e, y, z) - at(x - e, y, z), gy = at(x, y + e, z) - at(x, y - e, z), gz = at(x, y, z + e) - at(x, y, z - e);
          const l = Math.hypot(gx, gy, gz) || 1;
          P.push(x, y, z); N.push(gx / l, gy / l, gz / l); depth.push(-d);
        }
        const n = P.length / 3;
        // the fill's volume against the figure's: every lattice point inside stands for one spacing^3 of sand
        let deepest = 0; for (const d of depth) deepest = Math.max(deepest, d);
        detail.grains = { count: n, spacing: s, volume: n * s ** 3, solid: insideCells * s ** 3, sdfVolume: input(1).geo.detail.sdf.insideVolume, maxDepth: deepest };
        return { P, attribs: { restN: { type: 'f32x3', data: N }, depth: { type: 'f32', data: depth } } };
      },
    });
    // the release front: a score per grain, ranked, and the rank eased into a time (slow at both ends, fastest midway)
    const timed = g.wrangle('timed', grains, {
      reads: ['P', 'depth'], writes: { release: 'f32', drag: 'f32', material: 'i32' }, seed: 29,
      params: { start: RELEASE_START, sweep, dragBase: 2.6, ease: 0.6 },
      code: ({ n, P, depth, release, drag, material, noise, rand, lerp, clamp, params: p, detail }: any) => {
        const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { mn[c] = Math.min(mn[c], P[i * 3 + c]); mx[c] = Math.max(mx[c], P[i * 3 + c]); }
        const score = new Float64Array(n);
        for (let i = 0; i < n; i++) {
          const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
          const up = (y - mn[1]) / (mx[1] - mn[1]);          // 0 at the seat, 1 at the crown
          const fore = (mx[0] - x) / (mx[0] - mn[0]);        // 0 at the back (downwind), 1 at the toes (upwind)
          const side = (z - mn[2]) / (mx[2] - mn[2]);        // the far (-z) side a little first
          const big = noise(x * 2.1 + 3.7, y * 2.1 + 1.3, z * 2.1 + 8.9) - 0.5;
          const mid = noise(x * 6.5 + 11.2, y * 6.5 + 4.4, z * 6.5 + 2.6) - 0.5;
          const skin = clamp(depth[i] / 0.05, 0, 1);
          score[i] = 0.45 * up + 0.6 * fore + 0.1 * side + 0.5 * big + 0.2 * mid + 0.08 * rand(i, 7) + 0.08 * skin;
        }
        const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => score[a] - score[b]);
        for (let r = 0; r < n; r++) {
          const u = r / Math.max(1, n - 1), e = u + p.ease * Math.sin(2 * Math.PI * u) / (2 * Math.PI);   // e' = 1 + ease cos(2 pi u)
          release[order[r]] = p.start + e * p.sweep;
        }
        for (let i = 0; i < n; i++) {
          const q = rand(i, 11);
          drag[i] = p.dragBase * lerp(0.25, 2.2, q * q);   // fine dust is carried far, coarse grains fall almost straight
          material[i] = 2;                                 // sand
        }
        // how the front runs: mean release time of the top tenth (the head) and the bottom tenth, and of the back and front
        const band = (sel: (i: number) => boolean) => { let s = 0, c = 0; for (let i = 0; i < n; i++) if (sel(i)) { s += release[i]; c++; } return c ? s / c : 0; };
        const H = mx[1] - mn[1];
        detail.front = {
          head: band(i => P[i * 3 + 1] > mn[1] + 0.85 * H), seat: band(i => P[i * 3 + 1] < mn[1] + 0.15 * H),
          first: p.start, last: p.start + p.sweep,
        };
      },
    });
    return { figure, field, grains, timed, spacing, sweep };
  });
}

export default graph('grains', g => {
  const { field, grains, timed, sweep } = buildGrains(g);
  // the volume: the lattice (at the grain spacing) holds as much sand as the sdf op counts inside the figure (at its own cells)
  g.assert('figure_volume', field, { expect: ['detail.sdf.insideVolume > 0.045', 'detail.sdf.insideVolume < 0.085'], values: ['detail.sdf.insideVolume', 'detail.sdf.dims'] });
  g.assert('fill_keeps_volume', grains, {
    expect: ['points > 30000', 'approx(detail.grains.solid, detail.grains.sdfVolume, 0.03)', 'approx(detail.grains.volume, detail.grains.solid, 0.02)', 'point.depth.min >= 0', 'detail.grains.maxDepth < 0.2'],
    values: ['points', 'detail.grains.volume', 'detail.grains.solid', 'detail.grains.sdfVolume', 'detail.grains.maxDepth'],
  });
  // every grain lets go inside the sweep, the seat well before the head
  g.assert('release_in_sweep', timed, {
    expect: [`point.release.min >= ${RELEASE_START - 1e-6}`, `point.release.max <= ${RELEASE_START + sweep + 1e-3}`, 'detail.front.head > detail.front.seat + 1'],
    values: ['point.release.min', 'point.release.max', 'detail.front.head', 'detail.front.seat', 'point.drag.min', 'point.drag.max'],
  });
  g.output(timed);
});
