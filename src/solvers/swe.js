// Origin: the shallow-water part of the terrain-layer solver of an earlier standalone WebGPU demo (version of
// 2026-12-11): the face flux (face, copied unchanged) and the conservative update (swe). Daedala's shallow op
// (src/ops/water.js) drives it; changes here must be deliberate and covered by test/physics.
// Changes from the original:
//   2026-12-11  a rectangular grid (nx by nz) instead of a square one; the bed is its own buffer; no structures, rain,
//               shaking or sediment (the sediment channel is carried as zero); Manning's n is a uniform; readback added;
//               the dry depth (2 mm in the original, where velocity and momentum are zeroed) is a uniform, and velocity
//               divides by max(h, 1e-6) instead of max(h, 1e-4) so thresholds below 0.1 mm mean what they say.
//   2026-12-11  a second-order scheme beside the original (o.order = 2): reconstruction, HLL flux, centred bed term, Heun steps.
//   2026-12-11  sources (water added per cell, o.source in m/s) and held cells (still water at depth o.hold where it is >= 0).
//   2026-12-11  order 2: Manning friction down to the dry depth (the original's 1 cm floor stays in order 1).
//   2026-12-12  the fourth channel (the original's sediment, carried as zero) carries foam when o.foam is set: depth times
//               the share of the surface it covers, moved upwind with the water's flux like the sediment was.
//   2026-12-20  the surf zone (o.surf: breaking, rollers on bores and their foam, src/solvers/surf.js, ported from Swash);
//               the sea band forced only where the bed lies below the sea's level (o.sea.seaOnly, Swash's rim); gauges.
//   2026-12-20  order 2: the limiter is a choice (o.limiter: 'minmod', as before, or 'mc', the monotonized central one).
//   2026-12-23  resetHistory(): the breaking memory and the surf zone's foam, rollers and fronts cleared on request (a run
//               restarted from a saved state of the water then goes on alike whatever ran before); opt-in. readHistory()
//               and setHistory(): that history saved and restored with the water; opt-in.
//   2026-12-23  checkSWE(o): the options checked by name before createSWE (o); opt-in.
//
// Shallow water on a heightfield, first-order finite volumes on the GPU: Rusanov flux with hydrostatic reconstruction, so a
// lake at rest stays at rest over any bed and fronts run over dry ground without negative depths. State per cell:
// (depth h, discharge hu, discharge hv, foam). The edges of the grid are walls.
//
// Foam (o.foam = { make, life, froude, slope }): where water breaks it turns white, and the foam rides the flow and fades. Each
// second a cell makes up to `make` of its surface into foam, by how far its Froude number is through froude ([from, to],
// default [0.7, 1.4]: fast shallow sheets, swash, hydraulic jumps) and how steep its surface is through slope (default
// [0.25, 0.6]: the front of a bore or a breaking wave); foam decays by e every `life` seconds (default 6). Cells carry it with
// their water (the fourth channel is depth times coverage), so it gathers in lines along currents and eddies.
// readback() then returns foam (0..1) too. impact(i) is a TSL function of a cell index: how hard the water there runs into
// ground rising above its surface ahead of it, for spray (see particles' emitter).
//
// The surf zone (o.surf = { foamGain, foamLife }, src/solvers/surf.js): once per step(), after the substeps, where the water
// breaks, the bores' fronts with rollers carried at their speed by the jump relation, and the foam, bubbles and stirred sand
// they make (sim.surf.buffer, vec4 per cell; sim.surf.roller per block of cells). It reads the water; nothing feeds back.
//
// Spill (2026-12-12, from a garden waterfall's bake): where water leaves over an edge, the brink: a wet cell whose bed falls
// away by more than `drop` metres to the next cell its water flows into, and which is not itself on the face of a drop
// (the cell its water comes from is not higher by more than drop). Each brink cell gives a point: its place (the middle of
// the edge it pours over, on the water's surface), the flow's direction, speed and depth, the flow over the edge per metre
// (q, m^2/s: the discharge through its faces into lower cells; q * dx summed over the brink is the flow over it, m^3/s) and
// how far the bed falls there. spillPoints({ nx, nz, dx, origin, bed, h, u, v, drop, depth }) does it on the CPU (the
// shallow op's spill setting); a live solver's spill({ drop, depth }) does it on the GPU each update(): buffer (vec4 per
// cell: q, direction x, direction z, drop; q = 0 where nothing spills) for emitters, and read() for the points.
// brink: 'solver' (default) gives the speed and depth of the brink cell as solved; 'critical' gives the free overfall's own
// brink from the flow alone (Rouse 1936: the water passes critical depth yc = (q^2/g)^(1/3) just upstream and leaves the
// edge at 0.715 yc, so at q / (0.715 yc)): a shallow solve does not resolve the lip's curvature (its last cells over a worn
// edge accelerate the sheet as if it ran down a ramp), and throws the water too far.
import {
  Fn, If, Loop, float, int, vec2, vec4, instancedArray, instanceIndex, uniform, max, min, clamp, select, sqrt, abs, length, pow, sign, mix, smoothstep, exp,
} from 'three/tsl';

import { createSurf } from './surf.js';
import { known } from './options.js';

const G = 9.81;

/** Where water leaves over an edge (see the header): nx, nz, dx, origin [x, z] (the grid's corner), bed, h, u, v (per cell),
 *  drop (m, default 0.05), depth (m, a cell must be wetter than this, default 1e-3). Returns { points: [{ cell, x, y, z,
 *  dir: [x, z], out: [x, z], speed, depth, q, drop }], flow (m^3/s) }. mem (optional: the node's account, as the shallow op
 *  gives it) is given the points as the list grows, SPILL_WORDS values each (a plain object), in steps of 1,024. */
export const SPILL_WORDS = 40;
/** The free overfall's brink for a flow q per metre (Rouse 1936): { depth: 0.715 yc, speed: q / depth }. */
export function overfallBrink(q) { const yc = Math.cbrt(q * q / G), d = 0.715 * yc; return { depth: d, speed: d > 0 ? q / d : 0, critical: yc }; }

export function spillPoints({ nx, nz, dx, origin = [0, 0], bed, h, u, v, drop = 0.05, depth = 1e-3, brink = 'solver', mem = null }) {
  const points = []; let flow = 0, held = 0;
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
    const c = k * nx + i, hh = h[c]; if (!(hh > depth)) continue;
    const qx = hh * u[c], qz = hh * v[c], qa = Math.hypot(qx, qz); if (qa < 1e-9) continue;
    const zb = bed[c], lower = j => bed[j] < zb - drop, higher = j => bed[j] > zb + drop;
    const oE = qx > 0 && i < nx - 1 && lower(c + 1) ? qx : 0, oW = qx < 0 && i > 0 && lower(c - 1) ? -qx : 0;
    const oS = qz > 0 && k < nz - 1 && lower(c + nx) ? qz : 0, oN = qz < 0 && k > 0 && lower(c - nx) ? -qz : 0;
    const q = oE + oW + oS + oN; if (!(q > 0)) continue;
    // on the face of a drop: the water comes from a cell higher by more than drop (along an axis it really flows along)
    const onFace = (Math.abs(qx) > 0.1 * qa && (qx > 0 ? i > 0 && higher(c - 1) : i < nx - 1 && higher(c + 1))) || (Math.abs(qz) > 0.1 * qa && (qz > 0 ? k > 0 && higher(c - nx) : k < nz - 1 && higher(c + nx)));
    if (onFace) continue;
    let ox = oE - oW, oz = oS - oN; const ol = Math.hypot(ox, oz) || 1; ox /= ol; oz /= ol;
    let fall = 0; if (oE) fall = Math.max(fall, zb - bed[c + 1]); if (oW) fall = Math.max(fall, zb - bed[c - 1]); if (oS) fall = Math.max(fall, zb - bed[c + nx]); if (oN) fall = Math.max(fall, zb - bed[c - nx]);
    const bk = brink === 'critical' ? overfallBrink(q) : { speed: qa / hh, depth: hh };
    if (mem && points.length >= held) { mem.reserve(1024 * SPILL_WORDS, 'the spill points (a list)'); held += 1024; }
    points.push({ cell: c, x: origin[0] + (i + 0.5 + ox * 0.5) * dx, y: zb + hh, z: origin[1] + (k + 0.5 + oz * 0.5) * dx, dir: [qx / qa, qz / qa], out: [ox, oz], speed: bk.speed, depth: bk.depth, q, drop: fall });
    flow += q * dx;
  }
  return { points, flow };
}

/** The level (m) water at rest stands at, from what a run starts with: the mean of its surface over the water, each cell by its depth, so that
 *  thin water on high ground does not count. Water that starts at two levels (a dam) has none of its own: give dispersion.level. */
export function stillLevel(bed, water) {
  let sum = 0, all = 0;
  for (let i = 0; i < bed.length; i++) { const h = water?.[i] ?? 0; if (h > 0) { sum += h * (bed[i] + h); all += h; } }
  if (!(all > 0)) throw new Error('createSWE: dispersion needs the level the still water stands at, and the run starts dry without a sea: give dispersion.level (m)');
  return sum / all;
}

/** createSWE's options checked: an option it does not know, or dispersion asked of a scheme that has none (order 1), throws
 *  rather than running another sea without a word. Returns o: createSWE(renderer, checkSWE({ ... })). */
export function checkSWE(o) {
  known(o, ['nx', 'nz', 'dx', 'bed', 'water', 'hu', 'hv', 'origin', 'order', 'limiter', 'dispersion', 'manning', 'dry', 'source', 'hold', 'foam', 'sea', 'surf', 'gauges', 'gaugeFrames', 'record', 'wetDepth'], 'createSWE');
  if (o.dispersion && o.order !== 2) throw new Error(`createSWE: dispersion needs order 2, got order ${o.order ?? 1}`);
  if (o.dispersion && o.dispersion !== true) known(o.dispersion, ['B', 'onset', 'min', 'crest', 'face', 'smooth', 'steep', 'split', 'level'], 'createSWE dispersion');
  if (o.dispersion?.level != null && o.sea) throw new Error("createSWE dispersion: with a sea the still water stands at the sea's own level (sea.mean): no level beside it");
  if (o.sea) known(o.sea, ['weight', 'mean', 'rate', 'level', 'velocity', 'seaOnly'], 'createSWE sea');
  if (o.surf && o.surf !== true) { known(o.surf, ['scale', 'foamGain', 'foamLife', 'solverBreaking'], 'createSWE surf'); if (o.surf.solverBreaking && !o.dispersion) throw new Error('createSWE surf: solverBreaking needs dispersion (its breaking memory)'); }
  if (o.foam && o.foam !== true) known(o.foam, ['make', 'life', 'froude', 'slope'], 'createSWE foam');
  return o;
}

export function createSWE(renderer, o) {
  const NX = o.nx, NZ = o.nz, NN = NX * NZ, cell = o.dx;
  const init = new Float32Array(NN * 4);
  for (let i = 0; i < NN; i++) { init[i * 4] = o.water[i]; init[i * 4 + 1] = o.hu?.[i] ?? 0; init[i * 4 + 2] = o.hv?.[i] ?? 0; }
  const watA = instancedArray(init, 'vec4'), watB = instancedArray(NN, 'vec4');
  const bed = instancedArray(Float32Array.from(o.bed), 'float').toReadOnly();
  // per cell, in one buffer (a pass may bind only eight): water added (m/s, sources) and the depth a held cell is kept at
  // (negative: not held)
  const cellIn = new Float32Array(NN * 2);
  for (let i = 0; i < NN; i++) { cellIn[i * 2] = o.source?.[i] ?? 0; cellIn[i * 2 + 1] = o.hold?.[i] ?? -1; }
  const cellAt = instancedArray(cellIn, 'vec2').toReadOnly();
  const drained = instancedArray(NN, 'float');   // per held cell: the water it has taken out so far (m^3)
  const U = { dt: uniform(1 / 240), manning: uniform(o.manning ?? 0.03), dry: uniform(o.dry ?? 2e-3) };
  const FOAM = !!o.foam, fo = o.foam ?? {};
  U.foamMake = uniform(fo.make ?? 1); U.foamLife = uniform(fo.life ?? 6);
  const conc = w => FOAM ? select(w.x.greaterThan(U.dry), clamp(w.w.div(max(w.x, 1e-6)), 0, 1), float(0)) : float(0);   // foam coverage
  const ix = () => int(instanceIndex).mod(NX), iz = () => int(instanceIndex).div(NX);
  const at = (x, z) => clamp(z, 0, NZ - 1).mul(NX).add(clamp(x, 0, NX - 1));

  // ---- from the original, unchanged
  const vel = w => { const h = w.x; return select(h.greaterThan(U.dry), clamp(w.yz.div(max(h, 1e-6)), vec2(-22), vec2(22)), vec2(0)); };
  // flux through a face along one axis. L and R are (h, normal velocity, tangential velocity, bed, sediment concentration).
  // Returns (mass, normal momentum incl. the bed term for the asking side, tangential momentum, sediment).
  const face = Fn(([hL, unL, utL, zL, cL, hR, unR, utR, zR, cR, forLeft]) => {
    const zs = max(zL, zR), a = max(hL.add(zL).sub(zs), 0.0), b = max(hR.add(zR).sub(zs), 0.0);
    const s = max(abs(unL).add(sqrt(a.mul(G))), abs(unR).add(sqrt(b.mul(G))));
    const fh = a.mul(unL).add(b.mul(unR)).mul(0.5).sub(s.mul(b.sub(a)).mul(0.5));
    const fn = a.mul(unL).mul(unL).add(a.mul(a).mul(G * 0.5)).add(b.mul(unR).mul(unR)).add(b.mul(b).mul(G * 0.5)).mul(0.5).sub(s.mul(b.mul(unR).sub(a.mul(unL))).mul(0.5));
    const ft = a.mul(unL).mul(utL).add(b.mul(unR).mul(utR)).mul(0.5).sub(s.mul(b.mul(utR).sub(a.mul(utL))).mul(0.5));
    const own = select(forLeft, hL, hR), rec = select(forLeft, a, b);
    return vec4(fh, fn.add(own.mul(own).sub(rec.mul(rec)).mul(G * 0.5)), ft, fh.mul(select(fh.greaterThan(0), cL, cR)));
  });

  // ---- HLL face flux (Daedala, used by the second-order scheme): the same arguments and hydrostatic reconstruction as face, with
  // Toro's wave-speed estimates, including a dry side (front speed u + 2c, where Rusanov's u + c holds dry fronts back); the
  // tangential momentum is carried upwind with the mass. Toro (2001), Shock-Capturing Methods for Free-Surface Shallow Flows, 10.
  const faceHLL = Fn(([hL, unL, utL, zL, cL, hR, unR, utR, zR, cR, forLeft]) => {
    const zs = max(zL, zR), a = max(hL.add(zL).sub(zs), 0.0), b = max(hR.add(zR).sub(zs), 0.0);
    const ca = sqrt(a.mul(G)), cb = sqrt(b.mul(G));
    const us = unL.add(unR).mul(0.5).add(ca).sub(cb), cs = ca.add(cb).mul(0.5).add(unL.sub(unR).mul(0.25));
    const dryL = a.lessThanEqual(U.dry), dryR = b.lessThanEqual(U.dry);
    const SL = select(dryR, unL.sub(ca), select(dryL, unR.sub(cb.mul(2.0)), min(unL.sub(ca), us.sub(cs))));
    const SR = select(dryR, unL.add(ca.mul(2.0)), select(dryL, unR.add(cb), max(unR.add(cb), us.add(cs))));
    const FL = vec2(a.mul(unL), a.mul(unL).mul(unL).add(a.mul(a).mul(G * 0.5))), FR = vec2(b.mul(unR), b.mul(unR).mul(unR).add(b.mul(b).mul(G * 0.5)));
    const UL = vec2(a, a.mul(unL)), UR = vec2(b, b.mul(unR));
    const mid = FL.mul(SR).sub(FR.mul(SL)).add(UR.sub(UL).mul(SL.mul(SR))).div(max(SR.sub(SL), 1e-9));
    const F = select(SL.greaterThanEqual(0.0), FL, select(SR.lessThanEqual(0.0), FR, mid)).toVar();
    If(dryL.and(dryR), () => { F.assign(vec2(0)); });
    const ft = F.x.mul(select(F.x.greaterThan(0), utL, utR));
    const own = select(forLeft, hL, hR), rec = select(forLeft, a, b);
    return vec4(F.x, F.y.add(own.mul(own).sub(rec.mul(rec)).mul(G * 0.5)), ft, F.x.mul(select(F.x.greaterThan(0), cL, cR)));
  });

  // ---- the update, as in the original minus structures, rain, shaking and sediment
  const swe = (src, dst) => Fn(() => {
    const x = ix(), z = iz();
    const W = src.element(instanceIndex);
    const h = W.x, v = vel(W), zb = bed.element(instanceIndex), c = conc(W);
    const nb = (dx, dz) => {
      const inside = x.add(dx).greaterThanEqual(0).and(x.add(dx).lessThan(NX)).and(z.add(dz).greaterThanEqual(0)).and(z.add(dz).lessThan(NZ));
      const j = at(x.add(dx), z.add(dz)), w = src.element(j), vv = vel(w), bj = bed.element(j);
      // outside the grid: a wall (same depth, normal velocity reversed)
      const mirror = vec2(dx === 0 ? 1 : -1, dz === 0 ? 1 : -1);
      return { h: select(inside, w.x, h), v: select(inside, vv, v.mul(mirror)), z: select(inside, bj, zb), c: FOAM ? select(inside, conc(w), c) : c };
    };
    const E = nb(1, 0), Wn = nb(-1, 0), S = nb(0, 1), Nn = nb(0, -1);
    const fE = face(h, v.x, v.y, zb, c, E.h, E.v.x, E.v.y, E.z, E.c, true), fW = face(Wn.h, Wn.v.x, Wn.v.y, Wn.z, Wn.c, h, v.x, v.y, zb, c, false);
    const fS = face(h, v.y, v.x, zb, c, S.h, S.v.y, S.v.x, S.z, S.c, true), fN = face(Nn.h, Nn.v.y, Nn.v.x, Nn.z, Nn.c, h, v.y, v.x, zb, c, false);
    const k = U.dt.div(cell);
    const hn = max(h.sub(k.mul(fE.x.sub(fW.x).add(fS.x).sub(fN.x))).add(cellAt.element(instanceIndex).x.mul(U.dt)), 0.0).toVar();
    const q = vec2(W.y.sub(k.mul(fE.y.sub(fW.y).add(fS.z).sub(fN.z))), W.z.sub(k.mul(fE.z.sub(fW.z).add(fS.y).sub(fN.y)))).toVar();
    // friction (Manning, implicit) and a dry cell holds no momentum
    const sp = length(q).div(max(hn, 1e-3));
    q.divAssign(float(1.0).add(U.dt.mul(U.manning.mul(U.manning).mul(G)).mul(sp).div(pow(max(hn, 0.01), 4.0 / 3.0))));
    const fn1 = FOAM ? max(W.w.sub(k.mul(fE.w.sub(fW.w).add(fS.w).sub(fN.w))), 0.0).toVar() : float(0).toVar();
    If(hn.lessThan(U.dry), () => { q.assign(vec2(0)); fn1.assign(0); });
    const hd = cellAt.element(instanceIndex).y;
    If(hd.greaterThanEqual(0.0), () => { drained.element(instanceIndex).addAssign(hn.sub(hd).mul(cell * cell)); hn.assign(hd); q.assign(vec2(0)); fn1.assign(0); });   // held: still water at that level
    dst.element(instanceIndex).assign(vec4(hn, q, fn1));
  })().compute(NN);
  const sweAB = swe(watA, watB), sweBA = swe(watB, watA);

  // ---- second order (Daedala; o.order = 2): the hydrostatic reconstruction scheme of Audusse, Bouchut, Bristeau, Klein and
  // Perthame (2004), section 4. Depth h, surface eta = h + bed and velocity are reconstructed linearly in each cell with the
  // minmod limiter; the bed at a face is eta - h there. The HLL face flux above then sees face values instead of cell
  // values, and a centred term -g hbar (bed_east - bed_west) adds the bed slope inside the cell, so a lake at rest stays at
  // rest. Next to a dry cell the slopes are zero (first order at the shoreline). Time: two-stage SSP Runge-Kutta (Heun).
  const watC = instancedArray(NN, 'vec4'), slX = instancedArray(NN, 'vec4'), slZ = instancedArray(NN, 'vec4');
  const prim = (w, zb) => { const v = vel(w); return vec4(w.x, w.x.add(zb), v.x, v.y); };   // (h, eta, u, v)
  const minmod = (a, b) => sign(a).add(sign(b)).mul(0.5).mul(min(abs(a), abs(b)));
  // (o.limiter 'mc': the monotonized central limiter, van Leer 1977: the central slope, held to twice either one-sided slope
  // and to nothing at an extremum. It clips a smooth wave's crest and trough far less than minmod does, at every stage of
  // every substep: a long swell run in at 0.5 to 1 m cells keeps its height over hundreds of metres)
  const mc = (a, b) => sign(a).add(sign(b)).mul(0.5).mul(min(min(abs(a), abs(b)).mul(2), abs(a.add(b)).mul(0.5)));
  const limit = o.limiter === 'mc' ? mc : minmod;
  if (o.limiter !== undefined && !['minmod', 'mc'].includes(o.limiter)) throw new Error(`createSWE: limiter is 'minmod' or 'mc', got '${o.limiter}'`);
  const inGrid = (x, z) => x.greaterThanEqual(0).and(x.lessThan(NX)).and(z.greaterThanEqual(0)).and(z.lessThan(NZ));
  const slopes = src => Fn(() => {
    const x = ix(), z = iz();
    const me = prim(src.element(instanceIndex), bed.element(instanceIndex)).toVar();
    const wetMe = me.x.greaterThan(U.dry);
    // a neighbour outside the grid mirrors this cell across the wall (normal velocity reversed)
    const nb = (dx, dz) => {
      const j = at(x.add(dx), z.add(dz)), p = prim(src.element(j), bed.element(j));
      const flip = dx !== 0 ? vec4(1, 1, -1, 1) : vec4(1, 1, 1, -1);
      return select(inGrid(x.add(dx), z.add(dz)), p, me.mul(flip));
    };
    const E = nb(1, 0), W = nb(-1, 0), S = nb(0, 1), N = nb(0, -1);
    const wetX = wetMe.and(E.x.greaterThan(U.dry)).and(W.x.greaterThan(U.dry)), wetZ = wetMe.and(S.x.greaterThan(U.dry)).and(N.x.greaterThan(U.dry));
    slX.element(instanceIndex).assign(select(wetX, limit(E.sub(me), me.sub(W)), vec4(0)));
    slZ.element(instanceIndex).assign(select(wetZ, limit(S.sub(me), me.sub(N)), vec4(0)));
  })().compute(NN);
  // one Euler stage: dst = src + dt L(src); with mix = true, dst = (base + src + dt L(src)) / 2 (the second Heun stage)
  const stage = (src, dst, base) => Fn(() => {
    const x = ix(), z = iz();
    const W0 = src.element(instanceIndex), P = prim(W0, bed.element(instanceIndex)).toVar();
    const sx = slX.element(instanceIndex), sz = slZ.element(instanceIndex);
    // this cell's four face values (h, eta, u, v)
    const fe = P.add(sx.mul(0.5)).toVar(), fw = P.sub(sx.mul(0.5)).toVar(), fs = P.add(sz.mul(0.5)).toVar(), fn = P.sub(sz.mul(0.5)).toVar();
    // a neighbour's face toward this cell; outside the grid, this cell's own face mirrored (a wall)
    const other = (dx, dz, mine) => {
      const j = at(x.add(dx), z.add(dz)), p = prim(src.element(j), bed.element(j));
      const sl = dx !== 0 ? slX.element(j) : slZ.element(j), sgn = dx + dz;   // the neighbour's face toward us is p - sgn * sl / 2
      const flip = dx !== 0 ? vec4(1, 1, -1, 1) : vec4(1, 1, 1, -1);
      return select(inGrid(x.add(dx), z.add(dz)), p.sub(sl.mul(0.5 * sgn)), mine.mul(flip));
    };
    const oe = other(1, 0, fe), ow = other(-1, 0, fw), os = other(0, 1, fs), on = other(0, -1, fn);
    // foam coverage, here and in each neighbour (first order: carried upwind with the mass flux)
    const cM = conc(W0), cOf = (dx, dz) => FOAM ? select(inGrid(x.add(dx), z.add(dz)), conc(src.element(at(x.add(dx), z.add(dz)))), cM) : cM;
    const bedOf = f => f.y.sub(f.x);
    const fE = faceHLL(fe.x, fe.z, fe.w, bedOf(fe), cM, oe.x, oe.z, oe.w, bedOf(oe), cOf(1, 0), true);
    const fW = faceHLL(ow.x, ow.z, ow.w, bedOf(ow), cOf(-1, 0), fw.x, fw.z, fw.w, bedOf(fw), cM, false);
    const fS = faceHLL(fs.x, fs.w, fs.z, bedOf(fs), cM, os.x, os.w, os.z, bedOf(os), cOf(0, 1), true);
    const fN = faceHLL(on.x, on.w, on.z, bedOf(on), cOf(0, -1), fn.x, fn.w, fn.z, bedOf(fn), cM, false);
    // the bed slope inside the cell, between its own faces
    const srcX = fe.x.add(fw.x).mul(-0.5 * G).mul(bedOf(fe).sub(bedOf(fw)));
    const srcZ = fs.x.add(fn.x).mul(-0.5 * G).mul(bedOf(fs).sub(bedOf(fn)));
    const k = U.dt.div(cell);
    const hn = max(W0.x.sub(k.mul(fE.x.sub(fW.x).add(fS.x).sub(fN.x))).add(cellAt.element(instanceIndex).x.mul(U.dt)), 0.0).toVar();
    const q = vec2(W0.y.sub(k.mul(fE.y.sub(fW.y).add(fS.z).sub(fN.z).sub(srcX))), W0.z.sub(k.mul(fE.z.sub(fW.z).add(fS.y).sub(fN.y).sub(srcZ)))).toVar();
    // Manning friction, implicit (stable at any depth), down to the dry depth: thin sheets of rain on a road are 1 to 3 mm
    // (the original floors of 1 cm and 1 mm made their friction 8 times too weak)
    const sp = length(q).div(max(hn, U.dry));
    q.divAssign(float(1.0).add(U.dt.mul(U.manning.mul(U.manning).mul(G)).mul(sp).div(pow(max(hn, U.dry), 4.0 / 3.0))));
    const wn = FOAM ? max(W0.w.sub(k.mul(fE.w.sub(fW.w).add(fS.w).sub(fN.w))), 0.0) : float(0);
    const out = vec4(hn, q, wn).toVar();
    if (base) out.assign(out.add(base.element(instanceIndex)).mul(0.5));
    If(out.x.lessThan(U.dry), () => { out.assign(vec4(out.x, 0, 0, 0)); });
    const hd = cellAt.element(instanceIndex).y;
    If(hd.greaterThanEqual(0.0), () => {
      // Heun averages the two stages, so each stage's removal counts half: stage 1 removes (B - hold) of which the final
      // state keeps half; stage 2's average (A + C) / 2 - hold is already halved
      drained.element(instanceIndex).addAssign(out.x.sub(hd).mul(base ? cell * cell : 0.5 * cell * cell));
      out.assign(vec4(hd, 0, 0, 0));   // held: still water at that level
    });
    dst.element(instanceIndex).assign(out);
  })().compute(NN);
  const order2 = [slopes(watA), stage(watA, watB), slopes(watB), stage(watB, watC, watA), copy(watC, watA)];
  // ---- foam (o.foam): made where the water breaks (fast and shallow, or a steep front), fading with its life
  const etaOf = j => { const w = watA.element(j); return select(w.x.greaterThan(U.dry), w.x.add(bed.element(j)), float(-1e9)); };
  const fr = fo.froude ?? [0.7, 1.4], sl = fo.slope ?? [0.25, 0.6];
  const foamPass = FOAM ? Fn(() => {
    const x = ix(), z = iz(), W = watA.element(instanceIndex), h = W.x;
    If(h.greaterThan(U.dry), () => {
      const eta = h.add(bed.element(instanceIndex));
      // the surface's slope from wet neighbours (a dry one counts as level with this cell: the shoreline is not a front)
      const e = (dx, dz) => { const v = etaOf(at(x.add(dx), z.add(dz))); return select(inGrid(x.add(dx), z.add(dz)).and(v.greaterThan(-1e8)), v, eta); };
      const gx = e(1, 0).sub(e(-1, 0)).div(2 * cell), gz = e(0, 1).sub(e(0, -1)).div(2 * cell);
      const froude = length(vel(W)).div(sqrt(max(h, 1e-4).mul(G)));
      const make = smoothstep(fr[0], fr[1], froude).add(smoothstep(sl[0], sl[1], length(vec2(gx, gz)))).mul(smoothstep(0.0, 0.03, h));
      const f = conc(W), grown = f.add(clamp(make.mul(U.foamMake).mul(U.dt), 0, 1).mul(float(1).sub(f)));
      watA.element(instanceIndex).w.assign(clamp(grown.mul(exp(U.dt.div(U.foamLife).negate())), 0, 1).mul(h));
    });
  })().compute(NN) : null;
  // ---- impact (for spray): how hard the water in cell i runs into ground rising above its surface ahead of it (m/s, 0 when
  // nothing stands in its way), and its direction: vec4(strength, dx, dz, surface level)
  function impact(i) {
    const W = watA.element(i), h = W.x, v = vel(W), sp = length(v), d = v.div(max(sp, 1e-4)), x = int(i).mod(NX), z = int(i).div(NX);
    const ax = x.add(int(d.x.mul(1.5).round())), az = z.add(int(d.y.mul(1.5).round()));
    const rise = bed.element(at(ax, az)).sub(h.add(bed.element(i)));
    return vec4(sp.mul(smoothstep(0.0, 0.25, rise)).mul(smoothstep(0.01, 0.04, h)), d, h.add(bed.element(i)));
  }
  function copy(from, to) { return Fn(() => { to.element(instanceIndex).assign(from.element(instanceIndex)); })().compute(NN); }

  // a record over time (o.record): per cell, how long it has been wet (deeper than o.wetDepth, default 1 mm) and how far water
  // has run over it while wet (the speed times the time): where water stands, where it runs, where it only passes
  const rec = o.record ? instancedArray(NN, 'vec2') : null, wetDepth = uniform(o.wetDepth ?? 1e-3);
  const recPass = rec ? Fn(() => {
    const w = watA.element(instanceIndex), h = w.x, wet = h.greaterThan(wetDepth), sp = select(wet, w.yz.div(max(h, 1e-6)).length(), float(0));
    If(wet, () => { rec.element(instanceIndex).addAssign(vec2(U.dt, sp.mul(U.dt))); });
  })().compute(NN) : null;
  // an open sea (o.sea): in the cells it weights (0..1, a band along the open edges), the water is drawn toward the sea's level
  // (U.seaLevel, the tide, plus o.sea.level(xz, t), any TSL function such as an ocean's waves) and toward its flow
  // (o.sea.velocity(xz, t, depth), optional), at o.sea.rate per second at full weight. Waves made there run in, steepen, break and
  // run up; what comes back is damped in the band. Cell centres in world units need o.origin ([x, z] of the grid's corner).
  U.time = uniform(0); U.seaLevel = uniform(o.sea ? o.sea.mean ?? 0 : o.dispersion && o.order === 2 ? o.dispersion.level ?? stillLevel(o.bed, o.water) : 0); U.seaRate = uniform(o.sea?.rate ?? 2);
  const seaW = o.sea ? instancedArray(Float32Array.from(o.sea.weight), 'float').toReadOnly() : null, org = o.origin ?? [0, 0];
  const seaPass = seaW ? Fn(() => {
    const w = seaW.element(instanceIndex);
    If(w.greaterThan(0), () => {
      const xz = vec2(float(ix()).add(0.5).mul(cell).add(org[0]), float(iz()).add(0.5).mul(cell).add(org[1]));
      const level = U.seaLevel.add(o.sea.level ? o.sea.level(xz, U.time) : float(0)), b = bed.element(instanceIndex), st = watA.element(instanceIndex);
      // (o.sea.seaOnly: only where the bed lies below the sea's level, as Swash's rim: where a beach runs across the band,
      // forcing the sea's level onto the sand would lay a sheet of water along it)
      const hT = max(level.sub(b), 0), k = clamp(w.mul(U.seaRate).mul(U.dt), 0, 1).mul(o.sea.seaOnly ? smoothstep(0.1, 0.6, U.seaLevel.sub(b)) : float(1));
      const vT = o.sea.velocity ? o.sea.velocity(xz, U.time, hT) : vec2(0);
      st.assign(vec4(mix(st.x, hT, k), mix(st.y, hT.mul(vT.x), k), mix(st.z, hT.mul(vT.y), k), mix(st.w, 0, k)));   // (the band's own churn makes no foam)
    });
  })().compute(NN) : null;
  // first order: substeps must be even, each pair goes A -> B -> A, so the state always ends in A. Second order: any number.
  // ---- dispersion (o.dispersion, order 2 only): the weakly dispersive terms of Madsen and Sørensen's Boussinesq equations
  // (1992, Coastal Engineering 18, B = 1/15), so a swell keeps its shape and speed in water a wavelength deep and shoals as a
  // wave rather than steepening at once into a bore: for the discharge P (and Q alike, along z)
  //   [P - (B + 1/3) d^2 P_xx]_t = (the shallow-water equations' own terms) + B g d^3 (eta_xxx + eta_xzz)
  // d the still water's depth (the sea's mean level less the bed; without a sea dispersion.level, m, or the starting water's own,
  // stillLevel). Each substep the shallow-water step is taken as before;
  // its change to P, with dt times the third-derivative term added, is then put through (1 - (B + 1/3) d^2 d_xx), solved
  // along each row (and for Q along each column) by the Thomas algorithm. Left out: the cross terms in the time derivative
  // (Q_xzt; Celeris keeps them explicit) and the slope terms in d's gradient (the equations' mild-slope form).
  // Breaking (Kennedy, Chen, Kirby and Dalrymple 2000): where the surface rises faster than `onset` sqrt(g h) (0.65, theirs)
  // the water is breaking, and the dispersive terms are let go there, so the front runs on as a bore under the shallow-water
  // equations, which dissipate it; a cell stays so for T* = 5 sqrt(h / g) (theirs) after it last rose that fast. Also let go
  // where the still water is shallower than `min` (0.3 m) or a cell about is dry, and where the sea's band forces the water.
  // (split: true: the correction once a step() instead, over its whole dt from the state the step began with; a standing
  // wave's period at kh 0.5, 1 and 2 is the same to 0.01 %, for a quarter of the solves at four substeps)
  // (The correction is taken as differences of what passes each face, let go at a face by whichever side is breaking more, because
  // an operator with another a in each cell across a breaking front is no difference of fluxes and would make or take momentum
  // there, and run a bore at another speed than the jump relation's.
  // Over a level bed the correction makes no momentum. Over a slope it does, for each cell's own d stands
  // before the differences: with d' the slope of d, -2 (B + 1/3) d d' P_xt - 3 B g d^2 d' eta_xx. Of that the equations
  // themselves have -(1/3 + 2 B) d d' P_xt - B g d^2 d' eta_xx, the bed pushing back: 7/12 and a third; the rest stands for the
  // slope terms left out above, d d' (P_xt / 3 + 2 B g d eta_xx). In a swell of 1 to 4.5 m, 14 s, over slopes of 1:50 to 1:5
  // all of it came to 2 to 7 % of the swell's radiation stress and the bed's push to 1.7 to 4.5 % (a copy in one dimension).
  // The other switches (shallow, steep and dry cells, the sea's band) are the cell's own as well, and make some at their edges)
  const DISP = !!o.dispersion && o.order === 2, dsp = o.dispersion === true ? {} : (o.dispersion ?? {});
  const Ud = { B: uniform(dsp.B ?? 1 / 15), onset: uniform(dsp.onset ?? 0.65), dmin: uniform(dsp.min ?? 0.3), crest: uniform(dsp.crest ?? 0.55), face: uniform(dsp.face ?? 0.5) };
  const brokeB = DISP ? instancedArray(NN, 'float') : null;
  // (the depth the dispersive terms see: the bed smoothed over `smooth` m (2, chosen), and the terms let go where that bed is
  // steeper than `steep` (1:4 to 1:3, chosen: the equations' mild-slope form; on a reef's drop-off and banks they are not
  // valid, and their errors there grew into a blow-up over the island's 1:2 ledge face)
  const bedSm = DISP ? (() => {
    const R = Math.max(1, Math.round((dsp.smooth ?? 2) / cell)), src = Float32Array.from(o.bed), tmp = new Float32Array(NN), out = new Float32Array(NN * 2);
    const box = (a, b, along) => { for (let k = 0; k < NZ; k++) for (let i = 0; i < NX; i++) { let sum = 0, n = 0; for (let d = -R; d <= R; d++) { const ii = along ? Math.min(NX - 1, Math.max(0, i + d)) : i, kk = along ? k : Math.min(NZ - 1, Math.max(0, k + d)); sum += a[kk * NX + ii]; n++; } b[k * NX + i] = sum / n; } };
    box(src, tmp, true); box(tmp, src, false); box(src, tmp, true); box(tmp, src, false);
    const [s0, s1] = dsp.steep ?? [0.25, 0.34];
    for (let k = 0; k < NZ; k++) for (let i = 0; i < NX; i++) {
      const c = k * NX + i, gx = (src[k * NX + Math.min(NX - 1, i + 1)] - src[k * NX + Math.max(0, i - 1)]) / (2 * cell), gz = (src[Math.min(NZ - 1, k + 1) * NX + i] - src[Math.max(0, k - 1) * NX + i]) / (2 * cell);
      const g = Math.hypot(gx, gz), t = Math.min(1, Math.max(0, (g - s0) / (s1 - s0)));
      out[c * 2] = src[c]; out[c * 2 + 1] = 1 - t * t * (3 - 2 * t);
    }
    return instancedArray(out, 'vec2').toReadOnly();
  })() : null;
  const tdC = DISP ? instancedArray(NN, 'float') : null, tdD = DISP ? instancedArray(NN, 'float') : null;
  const order2D = DISP ? (() => {
    // breaking, at C (the substep's end): the surface rising faster than onset sqrt(g h) (Kennedy et al. 2000), or (a hybrid
    // model's criteria, Tonelli and Petti 2009, Kazolea et al. 2014) standing more than `crest` (0.55, chosen: a crest that
    // high over the still water is a wave of height about 0.78 of the depth, McCowan's) of the still water's depth over the
    // mean level, or its surface steeper than `face` (0.5, chosen: 27 degrees)
    const breaksAt = (h, rise, c) => {
      const x = int(c).mod(NX), z = int(c).div(NX), eta = h.add(bed.element(c)), d = max(U.seaLevel.sub(bed.element(c)), 0.1);
      const e = (dx2, dz2) => { const q = at(x.add(dx2), z.add(dz2)), w = watC.element(q); return select(w.x.greaterThan(U.dry), w.x.add(bed.element(q)), eta); };
      const slope = length(vec2(e(1, 0).sub(e(-1, 0)), e(0, 1).sub(e(0, -1)))).div(2 * cell);
      return h.greaterThan(U.dry).and(rise.greaterThan(Ud.onset.mul(sqrt(max(h, 1e-4).mul(G)))).or(eta.sub(U.seaLevel).greaterThan(Ud.crest.mul(d))).or(slope.greaterThan(Ud.face)));
    };
    const breakPass = Fn(() => {
      const h = watC.element(instanceIndex).x, rise = h.sub(watA.element(instanceIndex).x).div(U.dt);
      const b = brokeB.element(instanceIndex), keep = exp(U.dt.div(sqrt(max(h, 0.01).div(G)).mul(5)).negate());
      b.assign(select(breaksAt(h, rise, instanceIndex), float(1), b.mul(keep)));
    })().compute(NN);
    const still = c => max(U.seaLevel.sub(bedSm.element(c).x), 0);
    const band = seaW ? (c => float(1).sub(seaW.element(c))) : (() => float(1));
    const keepAt = c => float(1).sub(brokeB.element(c)).mul(select(max(U.seaLevel.sub(bed.element(c)), 0).greaterThan(Ud.dmin), float(1), float(0))).mul(band(c)).mul(bedSm.element(c).y);
    const cell2 = cell * cell, cell3 = cell * cell * cell;
    // a stage's dispersive solve, one line at a time (axis 0: rows along x, for P; 1: columns along z, for Q). Stage 1
    // (base null): dst = src + dt L(src) as solved, and P_dst = P_src + D(P_dst - P_src + dt S(src)); stage 2 (Heun's
    // second, base the substep's start): P_dst = (P_base + P_src) / 2 + D(P_dst - (P_base + P_src) / 2 + dt S(src) / 2),
    // D the inverse of (1 - (B + 1/3) d^2 d_xx) and S = B g d^3 (eta_xxx + eta_xzz) at src
    // the coefficients of a stage at src, cell by cell in parallel: (B + 1/3) d^2 / dx^2 times the share kept, and the
    // third-derivative term S, along x (P) and along z (Q): vec4(a x, S x, a z, S z)
    const coef = instancedArray(NN, 'vec4');
    // (coef holds a toward the west and north faces, coefB a toward the east and south ones)
    const coefB = instancedArray(NN, 'vec2');
    // (the walls mirror what is read past them; a grid one cell wide has only that cell there)
    const mir = (q, n) => (n < 2 ? int(0) : select(q.lessThan(0), q.negate().sub(1), select(q.greaterThanEqual(n), int(2 * n - 1).sub(q), q)));
    const coefPass = src => Fn(() => {
      const x = ix(), z = iz(), c = int(instanceIndex), d = still(c);
      const wetAt = q => src.element(q).x.greaterThan(U.dry), etaC = q => src.element(q).x.add(bed.element(q));
      const idx = (dx2, dz2) => mir(z.add(dz2), NZ).mul(NX).add(mir(x.add(dx2), NX));
      const e = (dx2, dz2) => etaC(idx(dx2, dz2)), w = (dx2, dz2) => wetAt(idx(dx2, dz2));
      const kx = keepAt(c).mul(select(wetAt(c).and(w(-1, 0)).and(w(1, 0)), float(1), float(0)));
      const kz = keepAt(c).mul(select(wetAt(c).and(w(0, -1)).and(w(0, 1)), float(1), float(0)));
      const a0 = Ud.B.add(1 / 3).mul(d).mul(d).div(cell2), bg = Ud.B.mul(G).mul(d).mul(d).mul(d);
      const allWet = w(2, 0).and(w(-2, 0)).and(w(0, 2)).and(w(0, -2)).and(w(1, 1)).and(w(1, -1)).and(w(-1, 1)).and(w(-1, -1));
      const exxx = e(2, 0).sub(e(1, 0).mul(2)).add(e(-1, 0).mul(2)).sub(e(-2, 0)).div(2 * cell3);
      const ezzz = e(0, 2).sub(e(0, 1).mul(2)).add(e(0, -1).mul(2)).sub(e(0, -2)).div(2 * cell3);
      const exzz = e(1, 1).sub(e(1, 0).mul(2)).add(e(1, -1)).sub(e(-1, 1).sub(e(-1, 0).mul(2)).add(e(-1, -1))).div(2 * cell3);
      const ezxx = e(1, 1).sub(e(0, 1).mul(2)).add(e(-1, 1)).sub(e(1, -1).sub(e(0, -1).mul(2)).add(e(-1, -1))).div(2 * cell3);
      const on = select(allWet, float(1), float(0));
      coef.element(instanceIndex).assign(vec4(a0.mul(kx), bg.mul(exxx.add(exzz)).mul(kx).mul(on), a0.mul(kz), bg.mul(ezzz.add(ezxx)).mul(kz).mul(on)));
    })().compute(NN);
    // (what coefPass wrote, done over where this cell or one beside it has broken. A pass of its own, so that where nothing
    // breaks the coefficients are coefPass's to the last bit, whatever the card's compiler makes of a longer shader)
    const facePass = src => Fn(() => {
      const x = ix(), z = iz(), c = int(instanceIndex), d = still(c);
      const idx = (dx2, dz2) => mir(z.add(dz2), NZ).mul(NX).add(mir(x.add(dx2), NX));
      const e = (dx2, dz2) => src.element(idx(dx2, dz2)).x.add(bed.element(idx(dx2, dz2))), w = (dx2, dz2) => src.element(idx(dx2, dz2)).x.greaterThan(U.dry);
      coefB.element(instanceIndex).assign(coef.element(instanceIndex).xz);
      // what breaking leaves of the correction at each face: the lesser of its two sides (1 where neither breaks); the
      // rest of the switches (depth, slope, band, dry cells) stay the cell's own
      const br = (dx2, dz2) => brokeB.element(idx(dx2, dz2)), b0 = brokeB.element(c).toVar();
      const lE = max(b0, br(1, 0)).toVar(), lW = max(b0, br(-1, 0)).toVar(), lS = max(b0, br(0, 1)).toVar(), lN = max(b0, br(0, -1)).toVar();   // (let go at the face)
      If(max(max(lE, lW), max(lS, lN)).greaterThan(0), () => {
        const a0 = Ud.B.add(1 / 3).mul(d).mul(d).div(cell2), bg = Ud.B.mul(G).mul(d).mul(d).mul(d);
        // (all thirteen cells the two terms below read must be wet: a dry one's bed is no surface)
        const all = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2], [1, 1], [1, -1], [-1, 1], [-1, -1]].map(q => w(...q)).reduce((p, q) => p.and(q)), on = select(all, float(1), float(0));
        const own = select(max(U.seaLevel.sub(bed.element(c)), 0).greaterThan(Ud.dmin), float(1), float(0)).mul(band(c)).mul(bedSm.element(c).y);
        const wx = own.mul(select(w(0, 0).and(w(-1, 0)).and(w(1, 0)), float(1), float(0))).toVar(), wz = own.mul(select(w(0, 0).and(w(0, -1)).and(w(0, 1)), float(1), float(0))).toVar();
        // the third-derivative term is the difference of B g d^3 (eta_xx + eta_zz) at the two faces, each let go as its face is
        const xx = (x2, z2) => e(x2 + 1, z2).sub(e(x2, z2).mul(2)).add(e(x2 - 1, z2)), zz = (x2, z2) => e(x2, z2 + 1).sub(e(x2, z2).mul(2)).add(e(x2, z2 - 1));
        const lap0 = xx(0, 0).add(zz(0, 0)).toVar(), f3 = v => v.add(lap0).div(2 * cell3);
        const lE1 = xx(1, 0).add(zz(1, 0)).toVar(), lW1 = xx(-1, 0).add(zz(-1, 0)).toVar(), lS1 = xx(0, 1).add(zz(0, 1)).toVar(), lN1 = xx(0, -1).add(zz(0, -1)).toVar();
        const Sx = f3(lE1).mul(float(1).sub(lE)).sub(f3(lW1).mul(float(1).sub(lW))), Sz = f3(lS1).mul(float(1).sub(lS)).sub(f3(lN1).mul(float(1).sub(lN)));
        const ax = a0.mul(wx).toVar(), az = a0.mul(wz).toVar();
        coef.element(instanceIndex).assign(vec4(ax.mul(float(1).sub(lW)), bg.mul(Sx).mul(wx).mul(on), az.mul(float(1).sub(lN)), bg.mul(Sz).mul(wz).mul(on)));
        coefB.element(instanceIndex).assign(vec2(ax.mul(float(1).sub(lE)), az.mul(float(1).sub(lS))));
      });
    })().compute(NN);
    const sweep = (axis, dst, src, base, dtN = U.dt) => Fn(() => {
      const line = int(instanceIndex), N = axis === 0 ? NX : NZ, comp = axis === 0 ? 'y' : 'z';
      const cellOf = i => (axis === 0 ? line.mul(NX).add(i) : i.mul(NX).add(line)), step = axis === 0 ? 1 : NX;
      const ref = c => (base ? base.element(c)[comp].add(src.element(c)[comp]).mul(0.5) : src.element(c)[comp]);
      const share = base ? 0.5 : 1;
      const cPrev = float(0).toVar(), dPrev = float(0).toVar();
      Loop({ start: 0, end: N, name: 'i' }, ({ i }) => {
        const c = cellOf(i), k4 = coef.element(c), a = axis === 0 ? k4.x : k4.z, S = axis === 0 ? k4.y : k4.w;
        const rhs = dst.element(c)[comp].sub(ref(c)).add(dtN.mul(S).mul(share));
        const aUp = axis === 0 ? coefB.element(c).x : coefB.element(c).y;
        const lower = select(i.greaterThan(0), a.negate(), float(0)), upper = select(i.lessThan(N - 1), aUp.negate(), float(0));
        const m = a.mul(2).add(1).sub(lower.mul(cPrev)).toVar();
        If(aUp.notEqual(a), () => { m.assign(a.add(aUp).add(1).sub(lower.mul(cPrev))); });
        cPrev.assign(upper.div(m)); dPrev.assign(rhs.sub(lower.mul(dPrev)).div(m));
        tdC.element(c).assign(cPrev); tdD.element(c).assign(dPrev);
      });
      const next = float(0).toVar();
      Loop({ start: N - 1, end: 0, condition: '>=', name: 'j' }, ({ j }) => {
        const c = cellOf(j), dlt = tdD.element(c).sub(tdC.element(c).mul(next));
        next.assign(dlt);
        const w = dst.element(c);
        w[comp].assign(select(w.x.greaterThan(U.dry), ref(c).add(dlt), float(0)));
      });
      void step;
    })().compute(axis === 0 ? NZ : NX);
    // (split: o.dispersion.split, the correction once a step() over its whole dt, from the state the step began with: a
    // quarter of the solves at four substeps, for pages; the default solves inside every stage. What breaks is marked every
    // substep in both)
    if (dsp.split) {
      const startS = instancedArray(NN, 'vec4'), dtF = uniform(1 / 60);
      return { split: true, dtF, begin: copy(watA, startS), end: [coefPass(startS), facePass(startS), sweep(0, watA, startS, null, dtF), sweep(1, watA, startS, null, dtF)], passes: [...order2.slice(0, -1), breakPass, copy(watC, watA)] };
    }
    return [slopes(watA), stage(watA, watB), coefPass(watA), facePass(watA), sweep(0, watB, watA, null), sweep(1, watB, watA, null), slopes(watB), stage(watB, watC, watA), coefPass(watB), facePass(watB), sweep(0, watC, watB, watA), sweep(1, watC, watB, watA), breakPass, copy(watC, watA)];
  })() : null;
  function step(dt, substeps = 4) {
    U.dt.value = dt / substeps;
    const extra = [...(seaPass ? [seaPass] : []), ...(foamPass ? [foamPass] : []), ...(rec ? [recPass] : [])];
    if (o.order === 2 && order2D?.split) {
      order2D.dtF.value = dt; renderer.compute(order2D.begin);
      for (let s = 0; s < substeps; s++) { renderer.compute(extra.length ? [...order2D.passes, ...extra] : order2D.passes); U.time.value += dt / substeps; }
      renderer.compute(order2D.end);
    } else if (o.order === 2) { const seq = order2D ?? order2; for (let s = 0; s < substeps; s++) { renderer.compute(extra.length ? [...seq, ...extra] : seq); U.time.value += dt / substeps; } }
    else for (let s = 0; s < substeps; s += 2) { renderer.compute(extra.length ? [sweAB, sweBA, ...extra, ...extra] : [sweAB, sweBA]); U.time.value += 2 * dt / substeps; }
    if (surf) surf.update(dt);
    if (gaugePass && gaugeAt < gaugeFrames) { U.gaugeFrame.value = gaugeAt++; renderer.compute(gaugePass); }
  }
  // gauges (o.gauges: [[x, z], ...] in world units; o.gaugeFrames: the most steps kept): after each step(), the water's
  // surface and depth at each, bilinear between the cells' centres; at the water's edge between those of the four that are
  // wet, or dry, as the cell the gauge stands in: a dry cell has no surface, only its bed. readGauges() -> [{ eta, depth }]
  // Float32Arrays a step each
  const GA = o.gauges ?? [], gaugeFrames = GA.length ? Math.max(1, o.gaugeFrames ?? 0) : 0;
  let gaugeAt = 0;
  U.gaugeFrame = uniform(0, 'int');
  const gaugeBuf = GA.length ? instancedArray(gaugeFrames * GA.length, 'vec2') : null;
  const gaugePos = GA.length ? instancedArray(Float32Array.from(GA.flatMap(([x, z]) => [(x - (o.origin?.[0] ?? 0)) / cell, (z - (o.origin?.[1] ?? 0)) / cell])), 'vec2').toReadOnly() : null;
  const gaugePass = GA.length ? Fn(() => {
    const p = gaugePos.element(instanceIndex), fx = p.x.sub(0.5), fz = p.y.sub(0.5), x0 = int(fx.floor()), z0 = int(fz.floor()), tx = fx.sub(fx.floor()), tz = fz.sub(fz.floor());
    const hb = (x, z) => { const j = at(x, z); return vec2(watA.element(j).x, bed.element(j)); };
    const four = [hb(x0, z0), hb(x0.add(1), z0), hb(x0, z0.add(1)), hb(x0.add(1), z0.add(1))].map(q => q.toVar());
    const v = mix(mix(four[0], four[1], tx), mix(four[2], four[3], tx), tz).toVar();
    const wet = q => select(q.x.greaterThan(U.dry), float(1), float(0)), wets = four.map(wet), count = wets[0].add(wets[1]).add(wets[2]).add(wets[3]);
    If(count.greaterThan(0).and(count.lessThan(4)), () => {
      const own = wet(hb(int(p.x.floor()), int(p.y.floor()))), at4 = [tx.oneMinus().mul(tz.oneMinus()), tx.mul(tz.oneMinus()), tx.oneMinus().mul(tz), tx.mul(tz)];
      const share = at4.map((t, q) => t.mul(abs(wets[q].sub(own)).oneMinus()));
      v.assign(four.map((q, k) => q.mul(share[k])).reduce((a, b) => a.add(b)).div(share.reduce((a, b) => a.add(b))));
    });
    gaugeBuf.element(U.gaugeFrame.mul(GA.length).add(int(instanceIndex))).assign(vec2(v.x.add(v.y), v.x));
  })().compute(GA.length) : null;
  async function readGauges() {
    if (!gaugeBuf) return [];
    const a = new Float32Array(await renderer.getArrayBufferAsync(gaugeBuf.value)), n = gaugeAt;
    return GA.map((_, g) => { const eta = new Float32Array(n), depth = new Float32Array(n); for (let k = 0; k < n; k++) { eta[k] = a[(k * GA.length + g) * 2]; depth[k] = a[(k * GA.length + g) * 2 + 1]; } return { eta, depth }; });
  }
  async function readRecord() {
    if (!rec) return null;
    const a = new Float32Array(await renderer.getArrayBufferAsync(rec.value)), wet = new Float32Array(NN), run = new Float32Array(NN);
    for (let i = 0; i < NN; i++) { wet[i] = a[i * 2]; run[i] = a[i * 2 + 1]; }
    return { wet, run };
  }
  async function readback() {
    const a = new Float32Array(await renderer.getArrayBufferAsync(watA.value));
    const h = new Float32Array(NN), hu = new Float32Array(NN), hv = new Float32Array(NN), foam = FOAM ? new Float32Array(NN) : null;
    for (let i = 0; i < NN; i++) { h[i] = a[i * 4]; hu[i] = a[i * 4 + 1]; hv[i] = a[i * 4 + 2]; if (foam) foam[i] = a[i * 4 + 3] > 0 && a[i * 4] > 1e-6 ? Math.min(1, a[i * 4 + 3] / a[i * 4]) : 0; }
    return FOAM ? { h, hu, hv, foam } : { h, hu, hv };
  }
  async function drainedTotal() {
    const a = new Float32Array(await renderer.getArrayBufferAsync(drained.value));
    let t = 0; for (let i = 0; i < NN; i++) t += a[i];
    return t;
  }
  // where water leaves over an edge (see the header), on the GPU: vec4 per cell (q per metre, direction x, z, drop)
  function spill({ drop = 0.05, depth = 1e-3, brink = 'solver' } = {}) {
    const buf = instancedArray(NN, 'vec4'), D = uniform(drop), H = uniform(depth);
    const pass = Fn(() => {
      const x = ix(), z = iz(), W = watA.element(instanceIndex), h = W.x, zb = bed.element(instanceIndex), out = vec4(0).toVar();
      If(h.greaterThan(H), () => {
        const qx = W.y, qz = W.z, qa = length(W.yz);
        If(qa.greaterThan(1e-9), () => {
          const bAt = (dx, dz) => bed.element(at(x.add(dx), z.add(dz)));
          const inX = (dx) => x.add(dx).greaterThanEqual(0).and(x.add(dx).lessThan(NX)), inZ = (dz) => z.add(dz).greaterThanEqual(0).and(z.add(dz).lessThan(NZ));
          const low = (dx, dz) => (dx ? inX(dx) : inZ(dz)).and(bAt(dx, dz).lessThan(zb.sub(D)));
          const high = (dx, dz) => (dx ? inX(dx) : inZ(dz)).and(bAt(dx, dz).greaterThan(zb.add(D)));
          const oE = select(qx.greaterThan(0).and(low(1, 0)), qx, float(0)), oW = select(qx.lessThan(0).and(low(-1, 0)), qx.negate(), float(0));
          const oS = select(qz.greaterThan(0).and(low(0, 1)), qz, float(0)), oN = select(qz.lessThan(0).and(low(0, -1)), qz.negate(), float(0));
          const q = oE.add(oW).add(oS).add(oN);
          const faceX = abs(qx).greaterThan(qa.mul(0.1)).and(select(qx.greaterThan(0), high(-1, 0), high(1, 0)));
          const faceZ = abs(qz).greaterThan(qa.mul(0.1)).and(select(qz.greaterThan(0), high(0, -1), high(0, 1)));
          If(q.greaterThan(0).and(faceX.or(faceZ).not()), () => {
            const fall = max(max(select(oE.greaterThan(0), zb.sub(bAt(1, 0)), float(0)), select(oW.greaterThan(0), zb.sub(bAt(-1, 0)), float(0))),
              max(select(oS.greaterThan(0), zb.sub(bAt(0, 1)), float(0)), select(oN.greaterThan(0), zb.sub(bAt(0, -1)), float(0))));
            out.assign(vec4(q, qx.div(qa), qz.div(qa), fall));
          });
        });
      });
      buf.element(instanceIndex).assign(out);
    })().compute(NN);
    return {
      buffer: buf, U: { drop: D, depth: H },
      /** TSL: the spill at cell i: vec4(q per metre, direction x, z, drop); q = 0 where nothing spills. */
      at: i => buf.element(i),
      update() { renderer.compute(pass); },
      /** The spill points now (as spillPoints gives them), read back from the GPU. */
      async read() {
        const [a, w] = await Promise.all([renderer.getArrayBufferAsync(buf.value), renderer.getArrayBufferAsync(watA.value)].map(p => p.then(b => new Float32Array(b))));
        const bedArr = bed.value.array, points = []; let flow = 0, org = o.origin ?? [0, 0];
        for (let c = 0; c < NN; c++) {
          const q = a[c * 4]; if (!(q > 0)) continue;
          const i = c % NX, k = Math.floor(c / NX), hh = w[c * 4], qx = w[c * 4 + 1], qz = w[c * 4 + 2];
          const oE = qx > 0 && i < NX - 1 && bedArr[c + 1] < bedArr[c] - drop ? qx : 0, oW = qx < 0 && i > 0 && bedArr[c - 1] < bedArr[c] - drop ? -qx : 0;
          const oS = qz > 0 && k < NZ - 1 && bedArr[c + NX] < bedArr[c] - drop ? qz : 0, oN = qz < 0 && k > 0 && bedArr[c - NX] < bedArr[c] - drop ? -qz : 0;
          let ox = oE - oW, oz = oS - oN; const ol = Math.hypot(ox, oz) || 1; ox /= ol; oz /= ol;
          const bk = brink === 'critical' ? overfallBrink(q) : { speed: Math.hypot(qx, qz) / hh, depth: hh };
          points.push({ cell: c, x: org[0] + (i + 0.5 + ox * 0.5) * cell, y: bedArr[c] + hh, z: org[1] + (k + 0.5 + oz * 0.5) * cell, dir: [a[c * 4 + 1], a[c * 4 + 2]], out: [ox, oz], speed: bk.speed, depth: bk.depth, q, drop: a[c * 4 + 3] });
          flow += q * cell;
        }
        return { points, flow };
      },
    };
  }
  // set the per-cell inputs again (rain, drains, held depth) while running: source in m/s and held depth (< 0: not held)
  function setInputs(source, hold) { const a = cellAt.value.array; for (let i = 0; i < NN; i++) { if (source) a[i * 2] = source[i]; if (hold) a[i * 2 + 1] = hold[i]; } cellAt.value.needsUpdate = true; }
  // resetHistory(): clears what the run carries from step to step besides the water (the dispersive terms' breaking memory,
  // the surf zone's foam, rollers and fronts), as at its start: after a saved state of the water is set (a page's jump in
  // the story), the run then goes on alike whatever ran before (opt-in: nothing calls it but its caller)
  function resetHistory() {
    if (brokeB) { brokeB.value.array.fill(0); brokeB.value.needsUpdate = true; }
    sim.surf?.reset();
  }
  // readHistory() -> { broke (Float32Array a cell, or null without the dispersive terms), surf, roller (the surf zone's, or
  // null) } and setHistory(that): the same history saved with a state of the water and restored with it, so a run set to
  // both goes on as the run it was saved from did (opt-in)
  async function readHistory() {
    const broke = brokeB ? new Float32Array(await renderer.getArrayBufferAsync(brokeB.value)) : null, s = sim.surf ? await sim.surf.state() : null;
    return { broke, surf: s?.surf ?? null, roller: s?.roller ?? null };
  }
  function setHistory({ broke, surf, roller }) {
    if (brokeB && broke) { brokeB.value.array.set(broke); brokeB.value.needsUpdate = true; }
    if (sim.surf && surf && roller) sim.surf.setState({ surf, roller });
  }
  const sim = { NX, NZ, NN, cell, origin: o.origin ?? [0, 0], U, watA, bed, step, readback, drainedTotal, setInputs, readRecord, readGauges, impact, spill, resetHistory, readHistory, setHistory, surf: null };
  // the surf zone (o.surf): breaking, rollers and foam, read from the water once per step (src/solvers/surf.js)
  // (o.surf.solverBreaking (opt-in, with dispersion): the surf zone's white made where this solver says the water breaks (its
  // breaking state, Kennedy et al.'s onset and the hybrid criteria, with its memory), not by its own gentler measure)
  const surf = o.surf ? createSurf(renderer, sim, { ...(o.surf === true ? {} : o.surf), band: seaW, ...(o.surf?.solverBreaking && brokeB ? { breaking: i => brokeB.element(i) } : {}) }) : null;
  sim.surf = surf;
  return sim;
}
