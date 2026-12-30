// Sea foam for a page (three.js TSL; browser-safe: import from 'daedala/nodes/foam'): the lace a breaking wave leaves on the
// water, carried and drawn out by the flow, tearing open as it thins; and how foam is lit.
//
// What foam looks like, and why. Foam left by a breaker is a raft of bubbles that drains and pops: thick and solid where
// it was just made, and as it thins the bubble walls between cells of open water break first, so it opens into a lace of
// filaments round dark holes, then islands, then streaks, then nothing (Monahan's stage A to B whitecaps; the lace of
// any surf photograph). The flow carries it and draws it out: filaments stretch along the current, holes elongate.
// Here the lace is the network of a Worley (cellular) noise's cell borders (F2 - F1: the distance to the nearest border,
// small along the borders): a filament wherever that distance is under a width that grows with the foam's amount, so a
// little foam is thin threads round wide holes and a lot fills the cells solid; two sizes of cells (about 0.35 m and a
// quarter of it, chosen after surf photographs), the coordinates warped by noise so no cell is regular. The pattern rides
// on the flow (two copies of it carried along the velocity, each restarting every few seconds, cross-faded half a cycle
// apart, their distance fields blended and renormalised so the lace keeps its contrast through the cycle) and is laid in
// a frame turned to the flow, its features drawn out along the current by `stretch`. Seen from far off a pixel covers
// many cells: the lace hands over to its own mean cover there, so it never shimmers.
//
// How foam is lit. Foam is a slab of bubbles in water: it scatters light many times and absorbs very little, so thick foam
// is white and opaque (its reflectance R_inf about 0.85 when fresh: chosen within the 0.4 to 0.9 reported for fresh
// whitecaps, Whitlock et al. 1982, Frouin et al. 1996), thin foam lets the water show through, and lit from behind it
// glows (forward scattering through a thin layer). foamLight gives its radiance from the sky's light and the sun's.
//
// laceFoam({ p (world xz, vec2, m), flow (vec2 m/s, or null: still), time (s), amount (0..2: the solvers' foam; 1 solid),
//   scale (m, the larger cells' size, 0.35), cycle (s: how long each copy is carried before it restarts, 5),
//   footprint (m per pixel, for the hand-over to the mean), seed, holes: { sizes (m), exponent, film, halo, strain (1/s) }
//   (a raft with holes of many sizes, soft film rims and thin film about them in place of the net of one size; opt-in;
//   holes.share: 0..1, the share of the open water this one opens, when several laid from different sides are multiplied;
//   holes.warp: (xz) -> vec2 m, the holes' warp from the caller, e.g. laceWarp baked; holes.trace: the holes read only
//   where the mean cover lies between it and 1 - it, the mean elsewhere; holes.bend: how much of the warp is laid on, 1;
//   holes.places: [vec2, vec2], where the two copies (laceCopies) of this water were laid, from the caller, e.g. by carriedBack along
//   the water's own way, in place of the straight way back along flow; a copy then goes to its mean only where its holes, drawn out,
//   pass under a pixel; holes.rim: a rim at most this many pixels to either side of its hole's edge) })
//   -> { cover (0..1), edge (0..1: the filaments' cores, or the rims'), height (m: the foam's own relief, a few cm), raft
//   (0..1: how far inside the raft, 1 without holes) }
// laceCoverJS(amount) -> the mean cover the lace gives for an amount (plain JS, the same law); laceCover(amount) -> the same in TSL, for a pattern of
//   the caller's own at the lace's cover
// laceCopies(time, cycle) -> [{ age (s), w (its weight), shift (vec2, m: its own part of the pattern) }]: the two copies the flow carries
// carriedBack({ p (vec3), flow: (vec3) -> vec3 m/s, age (s), steps (3) }) -> vec3: where the water at p was, age s ago, by steps of the midpoint
// FRESH_HOLES: { sizes (m), exponent, bend, rim } for the foam a breaker has just laid (measured; see there)
// laceWarp({ scale, seed }) -> (xz) -> TSL vec2: the holes' warp (m), a function of the point alone, for baking
// foamLight({ normal, sunDir, sunColor, ambient (vec3, a level facet's light from a sky of even radiance; or (n) -> vec3, the light on a facet facing n from the sky and all else but the sun), view, thickness (m of foam, or a
// 0..1 cover), albedo }) -> vec3
// foamSheet({ p, share, flow, time, cycle, strain, footprint, sizes, variance }) -> { thickness, slope }: how air of a known amount lies
// below its solver's cells; foamVariance(sizes, whole, at) -> the variance for each size (see below)
import { Fn, If, float, vec2, vec3, max, min, abs, sqrt, exp, log, mix, dot, normalize, clamp, smoothstep, length, select, pow, fract, floor, mx_cell_noise_float, mx_worley_noise_vec2, mx_noise_float } from 'three/tsl';
import { hgPhase } from './sea.js';

const node = v => (typeof v === 'number' ? float(v) : v);
// the filaments' half-width (in units of a cell) for an amount: threads at a little foam, the cells filled at 1.2 and more
// the far cover's law: 1 - exp(-k1 w (1 + k2 w)) of the filaments' width w (in cells), fitted to the near lace's own mean
// cover (measured 2026-12-20 over a 40 m square at amounts 0.05 to 1.5: rms difference 0.015; the hand-over is checked in test/unit/foam.test.js)
export const MEAN_FIT = [1.9, 3.0];
// the holes' law: one octave of holes of radius r (in cells) about the cellular noise's points, with the default film rim,
// leaves a mean cover t where pi r^2 = y / (1 + b sqrt(y) + c y), y = -ln t ([b, c] here; the points are spread more evenly
// than at random, so their holes overlap less than Poisson's pi r^2 = y would have them). Measured 2026-12-22 over 34,000
// cells at t from 0.3 to 0.995 (rms error in r^2 under 1%; with no film the fit is [0.08, 0.215]); the hand-over with
// holes is checked in test/unit/foam.test.js.
export const HOLE_FIT = [0.2, 0.07];
// a layer's mean raft (its thickness hint, with the default film and a halo of 1.2 radii): exp(-y (a + b u + c u^2)), u =
// min(y, 1.25), measured over the same cells (rms error 0.002 at t from 0.3 to 0.999)
export const RAFT_FIT = [2.72, 0.36, -0.52];
const widthOf = a => pow(smoothstep(0.0, 1.3, a), 0.7).mul(0.62).add(smoothstep(0.0, 0.08, a).mul(0.025));
const meanOf = (w, fit) => float(1).sub(exp(w.mul(node(fit[0]).negate()).mul(w.mul(node(fit[1])).add(1))));
export const laceCover = (amount, fit = MEAN_FIT) => meanOf(widthOf(node(amount)), fit);
/** The lace's mean cover for an amount of foam (the share of the cells' area within the width of a border), from the
 *  near lace's own measured mean (MEAN_FIT). Plain JS, for checks. */
export function laceCoverJS(amount) {
  const a = Math.max(0, amount), ss = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
  const w = Math.pow(ss(0, 1.3, a), 0.7) * 0.62 + ss(0, 0.08, a) * 0.025;
  return Math.min(1, 1 - Math.exp(-MEAN_FIT[0] * w * (1 + MEAN_FIT[1] * w)));
}

// the lace's warps (m): the cells' (half a cell, then a finer bend; at the larger cells' size) and the holes' broad one
// (1.5 m: chosen), each a function of the point alone
const warpOffOf = (scale, seed) => q => { const u = q.div(scale), w1 = u.add(vec2(mx_noise_float(u.mul(0.35).add(seed)), mx_noise_float(u.mul(0.35).add(seed + 41.9))).mul(0.55)); return w1.add(vec2(mx_noise_float(w1.mul(0.9).add(seed)), mx_noise_float(w1.mul(0.9).add(seed + 17.3))).mul(0.3)).sub(u).mul(scale); };
const warpBigOf = seed => q => { const u = q.div(1.5); return vec2(mx_noise_float(u.add(seed + 7.3)), mx_noise_float(u.add(seed + 29.1))).mul(0.5); };
/** The holes' warp (TSL, (xz m) -> vec2 m): the offset laceFoam's holes add to a point before their cells are read, a
 *  function of the point alone (no time, no flow), for a caller to bake once over a window and hand back as holes.warp. */
export const laceWarp = ({ scale = 0.35, seed = 0 } = {}) => { const a = warpOffOf(scale, seed), b = warpBigOf(seed); return q => a(q).add(b(q)); };

/** The holes of foam a breaker has just laid (holes: { ...FRESH_HOLES }). The sizes are measured: the open water by the width of the hole
 *  it lies in, in the foam map of Benbow 2015 ("A temporal and spatial analysis of wave-generated foam patterns in the surf zone",
 *  Naval Postgraduate School; with MacMahan and Thornton, J. Coastal Research 33(6), 2017), figure 8b: open surf seen from above, 13 s
 *  after breaking, nothing under about 0.2 m told apart. Cells of 1.0 and 2.2 m in equal shares fit it best. Chosen: 0.75 of those for
 *  fresh foam (the root of the mean holes' areas there, 0.75 m2 early on to 1.34 m2 in that map); the rim, at most 2.8 pixels from open
 *  to closed. bend: at 1 the warp nearly folds in places and draws a hole out into a ruled line (one place in 20 over 10 to 1); at 0.6
 *  fewer than one in 1,000 are. */
export const FRESH_HOLES = { sizes: [0.75, 1.65], exponent: 2, bend: 0.6, rim: 1.4 };
/** Foam where the water has only just broken or is torn about (holes: { ...TORN_HOLES }): a soft film with a fine grain and no outline. The sizes are
 *  chosen, not measured: 0.4 of FRESH_HOLES', no finer than about four times what a pattern slips in one picture where a wave throws its water about
 *  (5 to 8 cm). Its mean cover is the amount itself.
 *  film 0.8: a hole thins out over most of its width; law: measured for such rims over 34,000 cells (radius within 4 %, down to a cover of 0.009). */
export const TORN_HOLES = { sizes: [0.3, 0.66], exponent: 2, bend: 0.6, film: 0.8, law: [0.954, -1.028, 0.214], even: true, cover: a => clamp(a, 0.001, 0.97) };
export function laceCopies(time, cycle) {
  const T = node(time).div(cycle), f0 = fract(T), f1 = fract(T.add(0.5)), w0 = float(1).sub(abs(f0.mul(2).sub(1)));
  return [{ age: f0.mul(cycle), w: w0, shift: vec2(0, 0) }, { age: f1.mul(cycle), w: float(1).sub(w0), shift: vec2(13.7, 5.3) }];
}
export function carriedBack({ p, flow, age, steps = 3 }) {
  const c = vec3(p).toVar(), h = node(age).div(steps).toVar();
  for (let k = 0; k < steps; k++) { const m = c.sub(flow(c).mul(h).mul(0.5)).toVar(); c.assign(c.sub(flow(m).mul(h))); }
  return c;
}

export function laceFoam({ p, flow = null, time, amount, scale = 0.35, cycle = 5, footprint = float(0.01), seed = 0, meanFit = MEAN_FIT, holes = null }) {
  const a = max(node(amount), 0), fp = node(footprint);
  // (the cells' coordinates, warped by noise; the flow draws them out itself: each copy is carried along the velocity at
  // each point, so where the flow speeds up along its way the copy is stretched, where it shears it is sheared (Neyret 2003,
  // "Advected textures"); turning the cells to each point's flow instead would shear them wherever the flow turns)
  const frame = q => q;
  // (two warps: a broad one, half a cell, that makes neighbouring cells of different sizes and shapes, and a finer one that
  // bends their borders: so the lace never reads as a regular honeycomb)
  // (the warp's offset, in metres, taken once at the larger cells' size and laid on both sizes: the finer lace bends with the
  // larger, and the noise is read four times a copy, not eight)
  const warpOff = warpOffOf(scale, seed);
  const border = (q, s) => { const f = mx_worley_noise_vec2(q.div(s)), d = sqrt(max(f.y, 0)).sub(sqrt(max(f.x, 0))); return d; };   // (F2 - F1, in cells)
  const one = q => {
    const c = frame(q), cw = c.add(warpOff(c));
    // the two sizes: the larger cells' borders, and the finer lace inside the holes as the foam thickens
    return { big: border(cw, scale), fine: border(cw.add(vec2(7.7, 3.1)), scale * 0.27) };
  };
  // patchiness: the amount varies over metres, so the lace has thick rafts and bare streaks within one patch of foam
  const patch = mx_noise_float(vec3(frame(p).mul(0.45), node(time).mul(0.05).add(seed))).mul(0.35).add(1);
  const ap = a.mul(patch), w = widthOf(ap), wf = widthOf(ap.sub(0.35).max(0)).mul(0.9);
  // far: the mean cover (the cells finer than about three pixels); the cells themselves only where a pixel can show them
  // (read only there: the cellular noise is most of the lace's cost, and most of a frame's foam is far)
  const keep = smoothstep(scale * 0.5, scale * 0.12, fp);
  // (holes.cover, (amount node) -> its mean cover: a law of the caller's own in place of the lace's)
  const mean = holes?.cover ? node(holes.cover(ap)) : meanOf(w, meanFit);
  // o.holes: the foam as a raft with holes of many sizes rather than a net of one size of cell. Each of a few octaves of
  // sizes (holes.sizes, m) opens round holes about a cellular noise's points (in coordinates warped at 0.35 m and 1.5 m, so
  // the holes' rims are ragged at both); their shares of the open water follow a power law in size (the number of holes
  // wider than r going as r^-exponent: 2 by default, chosen, so each octave holds an equal share of the open area; no
  // measured spectrum of a decaying raft's holes was found to set it), each octave's open share set so the octaves together
  // leave the lace's own mean cover (the far law above). Each octave hands over to its own mean where a pixel can no longer
  // show its cells, so big holes stay drawn far off while small ones have gone to their mean, and the mean is the same at
  // every distance. A hole's rim thins over `film` of its radius into translucent film; `raft` (0..1) says how far a point
  // lies inside the foam from the nearest rim (1: thick raft; toward 0: thin film within `halo` hole radii of a rim), for the
  // caller's foam thickness, its far value the measured mean (RAFT_FIT). With a flow, each of the two carried copies holds
  // holes opened by its weight: as a copy ages its holes close and the new copy's open, so the holes open and close instead
  // of ghosting, and the mean stays put through the cycle.
  // (holes.strain, with a flow: the flow's velocity gradient |grad u| (1/s, a node, or null). A carried copy of age t is
  // drawn out about 1 + |grad u| t times (to first order), and its footprint grows by as much; once |grad u| t passes
  // about 1 the copy folds over itself (the carry maps two places to one) and draws hairlines and creases, so a copy is
  // handed to its mean from |grad u| t = 0.75 to 1.5 (chosen; Neyret 2003 regenerates an advected texture on its
  // accumulated deformation for the same reason). Where the flow tears the foam hardest its holes are then its mean.)
  const hz = holes ? { sizes: holes.sizes ?? [0.15, 0.4, 1.0, 2.5], exponent: holes.exponent ?? 2, film: holes.film ?? 0.35, halo: holes.halo ?? 1.2, strain: holes.strain ?? null, warp: holes.warp ?? null, trace: holes.trace ?? 0, gates: holes.gates ?? true, share: holes.share ?? null, bend: holes.bend ?? 1, places: holes.places ?? null, rim: holes.rim ?? null, even: holes.even ?? false, law: holes.law ?? HOLE_FIT } : null;
  let holeOut = null;
  if (hz) {
    const shares = (() => { const v = hz.sizes.map(r => Math.pow(r, 2 - hz.exponent)), t = v.reduce((x, y) => x + y, 0); return v.map(x => x / t); })();
    // (one layer of holes: their radius r in cells for an open measure y = -ln t (HOLE_FIT), and the layer's mean raft (RAFT_FIT))
    // (holes.law: the same law for a rim of another breadth, [b, c] or [b, c, d]: + d y^1.5)
    const [lb, lc, ld] = hz.law, under = y => { const v = sqrt(y).mul(lb).add(y.mul(lc)); return (ld ? v.add(y.mul(sqrt(y)).mul(ld)) : v).add(1); };
    const radiusOf = y => max(sqrt(y.div(under(y)).div(Math.PI)), 1e-4);
    const raftMeanOf = y => { const u = min(y, 1.25); return exp(y.negate().mul(u.mul(u).mul(RAFT_FIT[2]).add(u.mul(RAFT_FIT[1])).add(RAFT_FIT[0]))); };
    const warpBig = warpBigOf(seed);
    // (holes.warp: the same warp from the caller, e.g. baked once over a window by laceWarp, in place of its noise)
    const at = q => { const c = frame(q); if (hz.bend !== 1) return c.add((hz.warp ? hz.warp(c) : warpOff(c).add(warpBig(c))).mul(hz.bend)); return hz.warp ? c.add(hz.warp(c)) : c.add(warpOff(c)).add(warpBig(c)); };
    let copies;
    if (hz.places) copies = laceCopies(time, cycle).map((c, j) => ({ p: node(hz.places[j]).add(c.shift), w: c.w, age: c.age }));
    else if (flow) {
      const T = node(time).div(cycle), f0 = fract(T), f1 = fract(T.add(0.5)), w0 = float(1).sub(abs(f0.mul(2).sub(1))), w1 = float(1).sub(w0);
      copies = [{ p: p.sub(flow.mul(f0.mul(cycle))), w: w0, age: f0.mul(cycle) }, { p: p.sub(flow.mul(f1.mul(cycle))).add(vec2(13.7, 5.3)), w: w1, age: f1.mul(cycle) }];
    } else copies = [{ p, w: float(1), age: float(0) }];
    const st = copies.map(cp => (hz.strain && (flow || hz.places) ? node(hz.strain).mul(cp.age) : null));
    const yAll = log(max(mean, 1e-4)).negate();
    // (holes.share (0..1, a node): only that share of the open water opened here: a surface laid from several sides at once gives each its share by how it
    // faces, their covers and rafts multiplied: the mean cover is the whole's, with no edge where one side takes over from another)
    const yOf = hz.share === null ? yAll : yAll.mul(node(hz.share)), ys = shares.map(s => yOf.mul(s)), keeps = hz.sizes.map(sz => smoothstep(sz * 0.5, sz * 0.12, fp));
    const nearC = hz.sizes.map(() => float(1).toVar()), nearR = hz.sizes.map(() => float(1).toVar());
    const kBig = keeps[hz.sizes.indexOf(Math.max(...hz.sizes))];
    // (holes.trace (opt-in): the holes (their warp and their cells, most of the lace's cost) read only where the lace's mean
    // cover lies between trace and 1 - trace: under it the foam is a trace of a few bubbles, over it a raft with few holes;
    // either way drawn as its mean there)
    const inTrace = hz.trace > 0 ? mean.greaterThan(hz.trace).and(mean.lessThan(1 - hz.trace)) : null;
    If(inTrace ? kBig.greaterThan(0.001).and(inTrace) : kBig.greaterThan(0.001), () => {
      const qs = copies.map(c => at(c.p));
      hz.sizes.forEach((sz, k) => {
        If(keeps[k].greaterThan(0.001), () => {
          let c = float(1), r = float(1);
          copies.forEach((cp, j) => {
            const kj = st[j] ? smoothstep(sz * 0.5, sz * 0.12, fp.mul(st[j].add(1))).mul(hz.places ? 1 : smoothstep(1.5, 0.75, st[j])) : float(1);
            // (holes.gates (default): a copy's cells read only where its weight in the mix is above nothing: the same picture)
            const cell = () => sqrt(max(mx_worley_noise_vec2(qs[j].div(sz).add(vec2(3.1 * k + 5.3 * j + seed, 1.7 * k + 2.9 * j))).x, 0));
            let f1;
            if (hz.gates && st[j]) { f1 = float(1e3).toVar(); If(kj.greaterThan(0), () => { f1.assign(cell()); }); } else f1 = cell();
            const yj = ys[k].mul(cp.w), rad = radiusOf(yj);
            // (a rim with no breadth is a step: smoothstep between two equal edges is no number)
            const half = hz.rim === null ? rad.mul(hz.film) : min(rad.mul(hz.film), fp.mul(hz.rim / sz));
            c = c.mul(mix(exp(yj.negate()), hz.rim === null && hz.film > 0 ? smoothstep(rad.mul(1 - hz.film), rad.mul(1 + hz.film), f1) : smoothstep(rad.sub(max(half, 1e-6)), rad.add(max(half, 1e-6)), f1), kj));
            // (holes.even: no thinning about the rims, so no outline: the raft's thickness at its mean)
            if (!hz.even) r = r.mul(mix(raftMeanOf(yj), f1.sub(rad).div(rad.mul(hz.halo)).clamp(0, 1), kj));
          });
          nearC[k].assign(c); nearR[k].assign(r);
        });
      });
    });
    let cov = float(1), raft = float(1);
    hz.sizes.forEach((sz, k) => {
      const farR = copies.reduce((m, cp) => m.mul(raftMeanOf(ys[k].mul(cp.w))), float(1));
      cov = cov.mul(mix(exp(ys[k].negate()), nearC[k], keeps[k]));
      raft = raft.mul(hz.even ? farR : mix(farR, nearR[k], keeps[k]));
    });
    holeOut = { cover: cov, raft, edge: float(1).sub(raft).mul(cov) };
  }
  const nearV = float(0).toVar(), edgeV = float(0).toVar();
  if (!hz) If(keep.greaterThan(0.001), () => {
    let big, fine;
    if (flow) {
      const T = node(time).div(cycle), f0 = fract(T), f1 = fract(T.add(0.5)), w0 = float(1).sub(abs(f0.mul(2).sub(1))), w1 = float(1).sub(w0);
      const A = one(p.sub(flow.mul(f0.mul(cycle)))), B = one(p.sub(flow.mul(f1.mul(cycle))).add(vec2(13.7, 5.3)));
      // (blended and renormalised about the field's mean, so the lace keeps its contrast while the copies cross: chosen mean 0.3)
      const k = float(1).div(sqrt(w0.mul(w0).add(w1.mul(w1))));
      big = A.big.mul(w0).add(B.big.mul(w1)).sub(0.3).mul(k).add(0.3);
      fine = A.fine.mul(w0).add(B.fine.mul(w1)).sub(0.3).mul(k).add(0.3);
    } else { const A = one(p); big = A.big; fine = A.fine; }
    // (each filament's width varies along it, over about a cell: some borders thicken into clumps, some thin out and break,
    // so the lace tears into strands instead of a regular net: a factor 0.25 to 1.75, chosen after surf photographs)
    const wv = mx_noise_float(vec3(frame(p).mul(1 / (scale * 1.3)), seed + 3.7)).mul(0.75).add(1).max(0.25);
    // (the edge of each filament a crisp step a few millimetres wide, as a pixel allows)
    const soft = fp.div(scale).mul(1.5).max(0.012), softF = fp.div(scale * 0.27).mul(1.5).max(0.012);
    nearV.assign(smoothstep(w.mul(wv).add(soft), w.mul(wv).sub(soft), big).max(smoothstep(wf.mul(wv).add(softF), wf.mul(wv).sub(softF), fine).mul(smoothstep(0.3, 0.7, ap))));
    edgeV.assign(smoothstep(w.mul(0.6), 0, big).mul(keep));
  });
  // (a side with no share leaves the others' covers as they are, on water without foam too, where 0^0 is no number)
  const some = smoothstep(0.0, 0.03, a), cover = (hz ? holeOut.cover : mix(mean, nearV, keep)).mul(hz && hz.share !== null ? pow(max(some, 1e-6), node(hz.share)) : some);
  const edge = hz ? holeOut.edge : edgeV;
  const height = cover.mul(0.02).add(a.mul(0.01)).add(mx_noise_float(vec3(p.mul(4.3), node(time).mul(0.3))).mul(0.006).mul(cover));
  // the bubbles themselves: a few millimetres to a centimetre, darker between them (for the foam's shading, near only)
  // (read only where they show: their weight above nothing (with holes.gates, the default; the same picture))
  const bubW = smoothstep(0.012, 0.004, fp), bubC = () => sqrt(max(mx_worley_noise_vec2(p.mul(1 / 0.012)).x, 0)).mul(1.4).min(1);
  let bub;
  if (hz?.gates ?? false) { bub = float(0.75).toVar(); If(bubW.greaterThan(0), () => { bub.assign(mix(float(0.75), bubC(), bubW)); }); }
  else bub = mix(float(0.75), bubC(), bubW);
  return { cover: clamp(cover, 0, 1), edge, height, bubbles: bub, raft: hz ? holeOut.raft : float(1) };
}

// a sheet of foam whose thickness is known: how a solver's own air (metres of air under a square metre, near the surface) is spread
// about below the solver's cells. One number, the thickness, then says all three: how much of the water shows through, how bright
// it is, and its relief.
// foamSheet({ p (world, vec3 m), share (vec3, summing to 1: how much the pattern laid across x, y and z counts, by how the surface
//   faces), flow (vec3 m/s, or null), time, cycle (s), strain (1/s, or null), footprint (m a pixel), sizes (m), variance (of the
//   logarithm of the thickness, a size), seed })
//   -> { thickness (its factor, 1 on average), slope (vec3, 1/m: the gradient of the factor's logarithm) }
// The pattern: thin at the middles of cells of each size and thick along their borders, so that thin foam opens into a net and thick
// foam stays closed; the factor exp(g - var / 2), g the sizes' sum (a product of many small stretchings and gatherings makes a
// log-normal). FOAM_VARIANCE: a carried substance's variance between two points grows as their distance to the 2/3 (Obukhov, Corrsin),
// so each halving of the size holds 0.63 of the variance of the one before; the largest from the caller's own run at its cells' size.
// Two copies carried with the flow, each at nought when it starts again, their sum's variance held; a size, and a copy torn too far by
// the strain (as laceFoam's), hands over to its mean, 1.
const SOFT = { k: 8, mean: 0.2643, sd: 0.2249, skew: 1.055 };   // (the soft cell field's sharpness, and its mean, spread and skewness over 800,000 places)
/** The variance of ln(thickness) for each size, from the variance `whole` between places `at` m apart (plain JS). */
export const foamVariance = (sizes, whole, at) => sizes.map(s => { const D = r => whole * Math.pow(Math.min(r / at, 1), 2 / 3); return D(2 * s) - D(s); });
export function foamSheet({ p, share, flow = null, time, cycle = 0.45, strain = null, footprint = float(0.01), sizes = [0.6, 0.3, 0.15, 0.075], variance, seed = 0 }) {
  const fp = node(footprint), T = node(time).div(cycle), f0 = fract(T), f1 = fract(T.add(0.5)), w0 = flow ? float(1).sub(abs(f0.mul(2).sub(1))) : float(1), w1 = float(1).sub(w0);
  const sh = share.toVar(), nS = sqrt(max(dot(sh, sh), 1e-6)), nW = sqrt(w0.mul(w0).add(w1.mul(w1)));
  const g = float(0).toVar(), dg = vec3(0).toVar(), held = float(0).toVar(), lean = float(0).toVar(), n3 = dot(sh.mul(sh), sh).div(nS.mul(nS).mul(nS));
  // (one size of the pattern in a plane: (its value, its gradient in the plane), both by the spread: -ln(sum exp(-k d^2)) / k over the
  // nine jittered points about, each point's pull faded to nothing, value and slope, at one cell's distance: past the nine a point is
  // left out, and unfaded it left a hard edge where no other point is near)
  const cells = q => {
    const c = floor(q).toVar(), f = q.sub(c).toVar(), S = float(Math.exp(-SOFT.k)).toVar(), G = vec2(0).toVar();
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const o = vec2(i, j), h = c.add(o), d = f.sub(o).sub(vec2(mx_cell_noise_float(h), mx_cell_noise_float(h.add(vec2(37, 17))))), dd = dot(d, d), w = exp(dd.mul(-SOFT.k)), r = max(float(1).sub(dd), 0); S.addAssign(w.mul(r).mul(r)); G.addAssign(d.mul(w.mul(r).mul(r.mul(2).add(4 / SOFT.k)))); }
    return vec3(log(S).div(-SOFT.k).sub(SOFT.mean), G.div(S)).div(SOFT.sd);
  };
  const copies = flow ? [[w0, f0.mul(cycle), 0], [w1, f1.mul(cycle), 19.3]] : [[float(1), float(0), 0]];
  copies.forEach(([w, age, off]) => {
    const q3 = flow ? p.sub(flow.mul(age)).toVar() : p, st = strain ? node(strain).mul(age) : float(0), whole = smoothstep(1.5, 0.75, st);
    If(w.mul(whole).greaterThan(0.001), () => {
      sizes.forEach((sz, k) => {
        const kp = smoothstep(sz * 0.5, sz * 0.12, fp.mul(st.add(1))).mul(whole).toVar(), a = Math.sqrt(variance[k]);
        If(kp.greaterThan(0.001), () => {
          const at = (q, o) => cells(q.div(sz).add(vec2(o + off + 3.1 * k + seed, 1.7 * k + 2.9 * off)));
          const put = (weight, v, axes) => { const m = kp.mul(w).mul(weight).mul(a).div(nS.mul(nW)); g.addAssign(v.x.mul(m)); dg.addAssign(axes(v.y, v.z).mul(m.div(sz))); };
          If(sh.x.greaterThan(0), () => { put(sh.x, at(q3.zy, 0).toVar(), (u, v) => vec3(0, v, u)); });
          If(sh.y.greaterThan(0), () => { put(sh.y, at(q3.xz, 71.7).toVar(), (u, v) => vec3(u, 0, v)); });
          If(sh.z.greaterThan(0), () => { put(sh.z, at(q3.xy, 143.1).toVar(), (u, v) => vec3(u, v, 0)); });
          const own = kp.mul(w).mul(a).div(nW).toVar(); held.addAssign(own.mul(own).mul(0.5)); lean.addAssign(own.mul(own).mul(own).mul(SOFT.skew / 6));
        });
      });
    });
  });
  return { thickness: exp(g.sub(held).sub(lean.mul(n3))), slope: dg };
}

// foam's radiance: a scattering slab (reflectance R = R_inf (1 - e^(-k t)): thick foam white, thin foam letting the water
// through), lit by the sky and the sun on its facets, plus the sun's light through thin foam toward the eye when lit from
// behind (forward-peaked, g 0.6, chosen)
export function foamLight({ normal, sunDir, sunColor, ambient, view, thickness = float(1), albedo = 0.85 }) {
  const n = normalize(normal), l = normalize(sunDir), t = node(thickness);
  const R = float(albedo).mul(float(1).sub(exp(t.mul(-3))));
  // (the sky's light on a facet tilted from level: a sky of even radiance gives it (1 + n_y) / 2 of a level facet's (its view
  // factor), so the lumps of a raft of foam shade under an overcast or a low sun's sky, not only where the sun strikes)
  // (ambient a function: a sky brighter on one side, or light from things about it, by the way the facet faces)
  const diffuse = (typeof ambient === 'function' ? ambient(n).mul(1 / Math.PI) : ambient.mul(n.y.mul(0.5).add(0.5).mul(1 / Math.PI))).add(sunColor.mul(max(dot(n, l), 0).mul(1 / Math.PI)));
  const T = exp(t.mul(-2.2)).mul(float(1).sub(exp(t.mul(-6))));   // (thin foam: most light through, peaking at a few mm)
  const glow = view ? sunColor.mul(hgPhase(dot(view.negate(), l), 0.6)).mul(T).mul(0.6) : vec3(0);
  return diffuse.mul(R).add(glow);
}
