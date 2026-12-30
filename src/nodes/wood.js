// Wood grain for a page's material (three.js TSL), board by board, so that no two boards (or two lengths of one) repeat.
//
// Each board is sawn from a log of its own: the growth rings are circles round a pith that runs roughly along the board,
// below its face for a flat-sawn board (the rings meet the face in arches, the "cathedral" figure) or level with it for a
// quarter-sawn one (fine straight lines). The pith's place, depth and slight runout along the board, the ring spacing and its
// irregularity, the board's colour and an occasional knot all come from the board's seed. Latewood (the dark, denser part
// of each ring) is darker, smoother to the touch and stands a little proud once the wood has weathered; fine pores and
// streaks run along the grain.
//
// woodGrain({ along, across, depth, seed, ring = 0.004, light, dark, knots = 0.5, runout = 0.015, quarter = 0.25 })
//   along   metres along the grain (TSL float)        across  metres across the board's face from its middle
//   depth   metres below the board's face (0 on the face; the edges and ends go down)
//   seed    0..1, one number per board (TSL float)    ring    mean ring spacing (m)
//   light, dark  earlywood and latewood colours (vec3 or [r, g, b], linear); knots: share of boards with a knot in a metre
//   runout: how far the pith wanders across a metre of board (m); quarter: share of boards quarter-sawn
//   aa: true in a fragment shader (not in compute): rings and fibres finer than a pixel fade to their average, no moire
//   fibre: how strongly the fibres and pores show along the grain (0..1, 0.5)
// -> { color: vec3, latewood: float 0..1, rough: float, bump: float (m), knot: float 0..1, phase: float 0..1 (how far
//    through its year's ring a point lies: 0 where the year's earlywood starts), rx, ry: float (m, its place round the
//    pith, across the board and down from its face: the rings are circles in them, the rays run out along them) } (TSL nodes)
import { Fn, float, vec2, vec3, mx_noise_float, fract, smoothstep, mix, length, floor, hash, max, min, abs, select, fwidth } from 'three/tsl';

const v3 = c => (Array.isArray(c) ? vec3(...c) : c);

export function woodGrain(o) {
  const along = float(o.along), across = float(o.across), depth = float(o.depth ?? 0), seed = float(o.seed);
  const ring = float(o.ring ?? 0.004), light = v3(o.light ?? [0.42, 0.30, 0.19]), dark = v3(o.dark ?? [0.22, 0.14, 0.08]);
  const h = k => hash(seed.mul(9173.31).add(k));                          // (the board's own numbers)
  // the log: where its pith runs, relative to this board (quarter-sawn boards have it level with the face, far to one side)
  const quarter = h(1).lessThan(o.quarter ?? 0.25);
  const pithAcross = select(quarter, h(2).sub(0.5).mul(0.08).add(select(h(3).lessThan(0.5), float(0.22), float(-0.22))), h(2).sub(0.5).mul(0.16));
  const pithDepth = select(quarter, h(4).mul(0.02), h(4).mul(0.22).add(0.05));
  const run = float(o.runout ?? 0.015), wander = along.mul(h(5).sub(0.5).mul(2).mul(run)).add(mx_noise_float(vec3(along.mul(0.35), seed.mul(41.0), 2.0)).mul(run));
  // (a board is never sawn quite parallel to the pith: the face dips through the rings along its length, so the rings it cuts
  // open into arches and close again, the cathedral figure of flat-sawn wood)
  const dip = along.mul(h(10).sub(0.5).mul(0.07)).add(mx_noise_float(vec3(along.mul(0.45), seed.mul(23.0), 8.0)).mul(0.012));
  const dA = across.sub(pithAcross).sub(wander), dD = depth.add(pithDepth).add(dip);
  let r = length(vec2(dA, dD));
  // growth is uneven: rings wander a little, wider some years than others
  const wob = mx_noise_float(vec3(along.mul(0.9).add(seed.mul(57.0)), dA.mul(9.0), dD.mul(9.0))).mul(0.0035)
    .add(mx_noise_float(vec3(along.mul(4.0), dA.mul(60.0), dD.mul(60.0).add(seed.mul(13.0)))).mul(0.0006));
  r = r.add(wob);
  const spacing = ring.mul(mix(0.7, 1.4, h(6))), years = r.div(spacing);
  const yearWidth = mx_noise_float(vec3(floor(years).mul(0.37), seed.mul(19.0), 5.0)).mul(0.25);          // (a wide year here and there)
  const f = fract(years.add(yearWidth));
  // (where a ring is finer than a pixel its contrast fades to the average, so far boards do not shimmer in moire)
  const fade = o.aa ? float(1).sub(smoothstep(0.35, 0.9, fwidth(years))) : float(1);
  const late = smoothstep(0.46, 0.76, f).mul(float(1).sub(smoothstep(0.9, 1.0, f))).sub(0.27).mul(fade).add(0.27);
  // fibres and pores along the grain: long dark lines that come and go, finer streaks between
  const fib = float(o.fibre ?? 0.5), fwA = o.aa ? float(1).sub(smoothstep(0.006, 0.02, fwidth(across))) : float(1);
  const line = smoothstep(0.62, 0.8, mx_noise_float(vec3(along.mul(0.7), across.mul(55.0), depth.mul(55.0).add(seed.mul(7.0))))).mul(mx_noise_float(vec3(along.mul(2.3), across.mul(9.0), seed.mul(5.0))).mul(0.5).add(0.5));
  const streak = float(1).sub(line.mul(fib).mul(fwA)).mul(mx_noise_float(vec3(along.mul(1.2), across.mul(140.0), depth.mul(140.0).add(seed.mul(7.0)))).mul(0.12).mul(fwA).add(1));
  const pores = mx_noise_float(vec3(along.mul(18.0), across.mul(420.0), seed.mul(3.0))).mul(0.5).add(0.5).mul(fwA).add(float(1).sub(fwA).mul(0.5));
  // a knot now and then: a dark eye with the rings swept round it
  const seg = floor(along.div(1.1).add(h(7).mul(3.0))), kh = hash(seg.add(seed.mul(331.0)));
  const kAlong = seg.add(0.25).add(kh.mul(0.5)).sub(h(7).mul(3.0)).mul(1.1), kAcross = hash(seg.add(seed.mul(77.0))).sub(0.5).mul(0.1);
  const kd = length(vec2(along.sub(kAlong).mul(0.55), across.sub(kAcross))), hasKnot = kh.lessThan(float(o.knots ?? 0.5).mul(0.6));
  const knot = select(hasKnot, float(1).sub(smoothstep(0.006, 0.014, kd)), float(0)), halo = select(hasKnot, float(1).sub(smoothstep(0.014, 0.05, kd)), float(0));
  // the board's own colour: some lighter, some redder, some greyer
  const tone = mix(0.82, 1.12, h(8)), warm = h(9).sub(0.5).mul(0.12);
  const base = mix(light, dark, late.mul(0.7).add(halo.mul(0.25))).mul(tone).mul(vec3(float(1).add(warm), 1.0, float(1).sub(warm)));
  const color = mix(base.mul(streak).mul(pores.mul(0.1).add(0.95)), dark.mul(0.55), knot);
  return { color, latewood: late, knot, rough: mix(0.78, 0.66, late), bump: late.mul(0.00035).sub(knot.mul(0.0006)), phase: f, rx: dA, ry: dD };
}
