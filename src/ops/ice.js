// icicles: icicles grown from drip points as closed meshes. Water dripping slowly from an edge in the cold freezes as it runs
// down, so an icicle grows where the drip is slow and steady: none where nothing drips, longest at a modest drip, shorter where
// the water comes so fast it runs off before it can freeze. Each is a tapered spike with the ripples real icicles have (a
// centimetre apart, from the film of water freezing in rings), a flat top where it meets the edge, and a point.
import { Geometry } from '../geo/geometry.js';
import { fail } from '../errors.js';
import { GEO_LIMITS, overLimit, plannedFits } from '../geo/limits.js';

/** The length an icicle reaches for a drip rate (the shape of the rule, for pages and tests): longest (`length` m) at the
 *  `peak` rate, none without water, shorter where the water runs too fast to freeze: L = length * cold * x e^(1 - x), x = rate / peak. */
export function icicleLength(rate, { length = 0.25, peak = 1, cold = 1 } = {}) {
  if (!(rate > 0) || !(cold > 0)) return 0;
  const x = rate / peak;
  return length * Math.min(1, cold) * x * Math.exp(1 - x);
}

// a small seeded generator (each icicle's own, from its seed and index)
function rng(seed) { let s = (seed >>> 0) || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }

const icicles = {
  name: 'icicles', version: 1, category: 'make',
  summary: 'Icicles grown from drip points (an edge water drips from in the cold): tapered, rippled spikes as closed meshes, longest where the drip is modest, none where nothing drips, shorter where the water runs too fast to freeze. Points carry N, along (0 at the top, 1 at the tip), icicle (which one), root (where it hangs from) and rate.',
  inputs: { min: 1, max: 1, doc: "Drip points: P (where an icicle hangs from), and optionally a rate attribute (drip rate, any unit: see peak) and cold (0..1, per point)." },
  settings: {
    rate: { type: 'string', default: 'rate', doc: 'The point attribute giving the drip rate (missing: every point drips at peak).' },
    peak: { type: 'number', default: 1, min: 1e-12, doc: 'The drip rate at which icicles grow longest (in the rate attribute\'s unit).' },
    length: { type: 'number', default: 0.25, min: 0, doc: 'The longest icicle, at the peak rate in full cold (m). L = length * cold * x e^(1 - x), x = rate / peak.' },
    cold: { type: 'number', default: 1, min: 0, max: 1, doc: 'How far into the cold (0 none, 1 full winter): scales every length; times a cold point attribute if there is one.' },
    minLength: { type: 'number', default: 0.01, min: 0, doc: 'Shorter ones are left out (m).' },
    jitter: { type: 'number', default: 0.25, min: 0, max: 0.9, doc: 'Random spread of each length (a share of it).' },
    radius: { type: 'number', default: 0.006, min: 0, doc: 'Radius at the top of the shortest icicle (m); longer ones are thicker: radius + thick * length.' },
    thick: { type: 'number', default: 0.05, min: 0, doc: 'Extra radius at the top per metre of length.' },
    taper: { type: 'number', default: 0.85, min: 0.2, max: 3, doc: 'How the radius falls toward the tip: r = r0 (1 - s)^taper (s 0 at the top, 1 at the tip).' },
    ripple: { type: 'number', default: 0.01, min: 0, doc: 'Spacing of the ripples along it (m); 0 for none.' },
    rippleDepth: { type: 'number', default: 0.12, min: 0, max: 0.5, doc: 'How deep the ripples are (a share of the radius).' },
    lean: { type: 'number', default: 0.04, min: 0, max: 0.5, doc: 'Random lean off the plumb (a share of the length, at the tip).' },
    sides: { type: 'int', default: 8, min: 3, max: 64 },
    step: { type: 'number', default: 0.004, min: 0.0005, doc: 'Rings along each icicle every step metres (at least 6, at most 200 rings).' },
    seed: { type: 'int', default: 1 },
  },
  reads: ['P', 'rate?', 'cold?'], writes: ['P', 'N', 'along', 'icicle', 'root', 'rate', 'detail.icicles'],
  example: "g.icicles('ice', drips, { peak: 0.004, length: 0.3, cold: 1 })",
  pitfalls: [
    'Lengths follow the rate: a point that does not drip (rate 0) grows none, and so does one whose water runs fast (rate several times peak): set peak to the drip you expect along the edge.',
    'Icicles hang straight down from their points: put the points on the underside of the edge (where the water leaves it), not on top.',
    'Every icicle is a closed mesh (a flat top, a point): fine for refraction and shadows; join them to the edge by overlapping it a little.',
  ],
  cook: async (ctx, [src], s) => {
    const n = src.pointCount, P = src.P;
    if (!n) return new Geometry();
    const rate = src.points.has(s.rate) ? src.points.data(s.rate) : null, cold = src.points.has('cold') ? src.points.data('cold') : null;
    if (rate && src.points.get(s.rate).size !== 1) fail('setting_type', `the rate attribute '${s.rate}' must have one value per point.`, { op: 'icicles' });
    const pos = [], nrm = [], along = [], which = [], root = [], rr = [], tris = [];
    let count = 0, longest = 0, total = 0;
    // (every icicle held to the node's limits with those before it, before it is made: 2 + rings x sides points, twelve
    // numbers each, and 2 x sides x rings triangles; the points to GEO_LIMITS.builder too, since they grow in plain arrays)
    let np = 0, nt = 0;
    for (let k = 0; k < n; k++) {
      const r = rate ? rate[k] : s.peak, c = s.cold * (cold ? Math.max(0, Math.min(1, cold[k])) : 1), rand = rng(s.seed * 7919 + k * 104729 + 17);
      let L = icicleLength(r, { length: s.length, peak: s.peak, cold: c });
      L *= 1 + s.jitter * (2 * rand() - 1);
      if (!(L >= s.minLength) || !(L > 0)) continue;
      const x0 = P[k * 3], y0 = P[k * 3 + 1], z0 = P[k * 3 + 2], r0 = s.radius + s.thick * L;
      const la = rand() * 2 * Math.PI, lm = s.lean * L * rand(), lx = Math.cos(la) * lm, lz = Math.sin(la) * lm, phase = rand();
      const rings = Math.max(6, Math.min(200, Math.ceil(L / s.step))), S = s.sides, base = pos.length / 3;
      np += 2 + rings * S; nt += 2 * S * rings;
      plannedFits(ctx.limits, { points: np, prims: nt, vertices: 3 * nt, values: 12 * np }, `icicles (icicles 0 to ${count}: ${np} points, ${nt} triangles)`);
      if (np > GEO_LIMITS.builder) overLimit(`icicles would make ${np} points (icicles 0 to ${count}), more than the ${GEO_LIMITS.builder} it may hold in plain arrays (GEO_LIMITS.builder)`, 'Fewer drip points, a larger step, or fewer sides.');
      // the top's middle (a flat cap), the rings, the tip
      pos.push(x0, y0, z0); nrm.push(0, 1, 0); along.push(0);
      const radiusAt = t => { const ripple = s.ripple > 0 ? 1 + s.rippleDepth * (Math.sin(Math.PI * (t * L / s.ripple + phase)) ** 2 - 0.5) : 1; return r0 * Math.pow(1 - t, s.taper) * ripple; };
      for (let j = 0; j < rings; j++) {
        const t = j / rings, cx = x0 + lx * t * t, cy = y0 - L * t, cz = z0 + lz * t * t, rad = radiusAt(t);
        // the normal leans up by how fast the radius shrinks (the slope of the side)
        const dr = (radiusAt(Math.min(t + 0.5 / rings, 1)) - radiusAt(Math.max(t - 0.5 / rings, 0))) / (L / rings), ny = -dr, nl = Math.hypot(1, ny);
        for (let a = 0; a < S; a++) {
          const ang = 2 * Math.PI * a / S, ca = Math.cos(ang), sa = Math.sin(ang);
          pos.push(cx + ca * rad, cy, cz + sa * rad); nrm.push(ca / nl, ny / nl, sa / nl); along.push(t);
        }
      }
      const tip = pos.length / 3; pos.push(x0 + lx, y0 - L, z0 + lz); nrm.push(0, -1, 0); along.push(1);
      for (let q = base; q <= tip; q++) { which.push(count); root.push(x0, y0, z0); rr.push(r); }
      // faces, wound outward: the cap (seen from above), the sides, the point
      const ring = (j, a) => base + 1 + j * S + ((a % S) + S) % S;
      for (let a = 0; a < S; a++) tris.push([base, ring(0, a + 1), ring(0, a)]);
      for (let j = 0; j + 1 < rings; j++) for (let a = 0; a < S; a++) { tris.push([ring(j, a), ring(j, a + 1), ring(j + 1, a + 1)]); tris.push([ring(j, a), ring(j + 1, a + 1), ring(j + 1, a)]); }
      for (let a = 0; a < S; a++) tris.push([ring(rings - 1, a), ring(rings - 1, a + 1), tip]);
      count++; longest = Math.max(longest, L); total += L;
    }
    const g = Geometry.fromPositions(Float32Array.from(pos));
    g.points.set('N', 'f32', 3, Float32Array.from(nrm)); g.points.set('along', 'f32', 1, Float32Array.from(along));
    g.points.set('icicle', 'f32', 1, Float32Array.from(which)); g.points.set('root', 'f32', 3, Float32Array.from(root)); g.points.set('rate', 'f32', 1, Float32Array.from(rr));
    g.setPolys(tris, true);
    g.detail.icicles = { count, longest, totalLength: total, drips: n };
    return g;
  },
};

export default [icicles];
