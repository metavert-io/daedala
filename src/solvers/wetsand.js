// Origin: Swash (https://github.com/Zicore/swash, MIT, Copyright (c) 2026 Zicore; see THIRD_PARTY_NOTICES.md), version of
// 2026-12-20 (commit 339d120): src/sim/sand/common.wgsl, ground.wgsl and grid.wgsl (the sand's moisture and film, the ground
// water and its exchange with the water above, bed load under running water) and law.ts. Taken from it: the retention curve
// of beach sand and the damp band capillary rise holds at the surface (Hallin et al. 2023; Schmutz and Namikas 2018), how
// moisture and the glassy film follow the water over and after a swash, the resting water table the waves pump up behind
// the shore, the seepage out of the face where the table stands above the sand, bed load by Meyer-Peter and Mueller with
// Manning's friction and the cap on what a thin sheet carries, how running water wipes fine marks, the angles sand stands
// at (34 degrees, half that where ground water seeps out of a face).
// Changes from the original:
//   2026-12-20  three.js TSL instead of WGSL, on the shallow-water grid of swe.js (one cell size; Swash keeps the ground
//               water on a coarser grid); no tools, packing, prints, ripples or solids; the ground water is a Boussinesq
//               aquifer (Nielsen 1990) whose exchange with the water above is conservative (what soaks in raises the table
//               by it over the drainable porosity, what seeps out lowers it), not Swash's relaxations; Shields' threshold
//               from the grain size (Soulsby and Whitehouse 1997) instead of Swash's fixed 0.06; the bed moves by the Exner
//               equation with a donor-cell flux limited by the sand a cell has above a hard floor, and slopes past the angle
//               of repose slump within the same flux (Swash: a separate slide); swash marks (lines laid where the up-rush
//               stops, from the foam it carries) are Daedala's own.
//   2026-12-20  (review) slumping by face: at each face the slope's whole magnitude (the face's own and, along it, its two
//               cells' from their sand neighbours), not a cell's central difference, so a wall or rock (which gives no sand)
//               is never part of a sand cell's slope and digs no trench beside it, whichever way the grid lies; the
//               faces' fluxes kept in their own buffer before the bed changes; the ground water read from a snapshot and
//               the water's new depths committed in a pass of their own (no cell reads a neighbour another is writing);
//               the ground water in substeps short enough for its explicit diffusion; the passes looped, not listed.
//
// Wet sand under the swash, on the GPU, coupled to a shallow-water solver (createSWE): each step it reads the water's depth
// and flow, moves the sand they carry (and the bed the water sees with it), exchanges water between the surface and the
// ground water, and keeps per cell the sand's surface moisture, its film of water, the swash marks and how long ago water
// covered it.
//
// createWetSand(renderer, {
//   sim: a createSWE solver (its state, bed, dry depth and Manning's n are read; its bed and depth are changed),
//   origin: [x, z] of the grid's corner (m),
//   table: the ground water's level at the start, m (a number, or one per cell; Swash's resting table: restingTable()),
//   floor: one height per cell the bed may not be cut below (rock, a sea wall; default: none),
//   grain: 3e-4 (m, the median grain), density: 2.65 (the grain's over water's), porosity: 0.4 (of the packed bed, for the
//   Exner equation), roughness: Manning's n of the grains alone (default Strickler's d^(1/6) / 21.1: 0.012 for 0.3 mm; the
//   water's own n, with its ripples and bars, drives the flow, not the grains), drainable: 0.3 (the share of the sand's volume the ground water fills and leaves as it rises and falls),
//   conductivity: 5e-4 (m/s, K), aquifer: 3 (m, the saturated thickness the ground water flows through), seepage: 0.02 (m,
//   the length over which water leaves a seepage face), transport: 1 (a multiple of the bed load), repose: 0.675 (tan of the
//   angle of repose), slump: 0.05 (m^2/s, how fast a slope past it slumps), dry: 3600 (s, the surface's moisture falls by e in
//   this time by evaporation where nothing holds it up), film: 6 (s, the glassy film's life), foam: (i) => TSL float (the
//   share of a cell's surface white with foam, 0..1, for the swash marks; e.g. the shallow solver's foam), marks: { life:
//   Infinity (s), make: 1 (per second at the up-rush's end) }, viscosity: 1.0e-6 (m^2/s, water's kinematic viscosity) })
// -> { step(dt), texture (rgba16f: moisture, film, marks, depth of the table below the sand (m)), buffers { surface (vec4:
//      moisture, film, marks, seconds since water covered it), table }, readback(), totals(), U, shields }
import * as THREE from 'three/webgpu';
import { Fn, If, float, int, vec2, vec4, ivec2, instancedArray, instanceIndex, uniform, storage, max, min, clamp, select, sqrt, pow, exp, abs, smoothstep, mix, length, textureStore } from 'three/tsl';

const G = 9.81;

/** The share of the pores filled with water at a height `above` the ground water, m (Hallin et al. 2023, the drying branch of a
 *  North Sea beach's retention curve: van Genuchten with alpha 0.035/cm, n 4.5, m 0.42). Swash's sandsim_retained. */
export const retained = above => 0.0286 + 0.9714 * (1 + (3.5 * Math.max(above, 0)) ** 4.5) ** -0.42;
const smooth = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
/** The moisture capillary rise holds at the surface `above` metres over the ground water, out of the waves' reach: up to about
 *  half a metre, gone at 0.9 m where the surface dries (Schmutz and Namikas 2018). Swash's sandsim_band. */
export const band = above => Math.min(retained(above), 0.9 + (0.7 - 0.9) * smooth(0.015, 0.1, above)) * (1 - smooth(0.45, 0.9, above));
/** The resting ground water a distance `inland` (m) behind the still waterline: the waves pump it 0.15 m above the sea within
 *  a few metres (Swash's sandsim_restingTable). */
export const restingTable = (sea, inland) => sea + 0.15 * (1 - Math.exp(-Math.max(inland, 0) / 5));
/** Shields' critical stress for a grain (Soulsby and Whitehouse 1997): d (m), s (grain over water density), nu (m^2/s). */
export function criticalShields(d, s = 2.65, nu = 1.0e-6) { const D = d * Math.cbrt(G * (s - 1) / (nu * nu)); return 0.30 / (1 + 1.2 * D) + 0.055 * (1 - Math.exp(-0.020 * D)); }
/** Manning's n of a bed of grains d (m) alone (Strickler 1923: d^(1/6) / 21.1): the skin friction that moves them, without the
 *  drag of ripples and bars. */
export const strickler = d => d ** (1 / 6) / 21.1;
/** Bed load, m^2/s of grains (solid volume a metre of width a second), for a depth-averaged speed u (m/s) in water h deep
 *  (m) over grains d: Meyer-Peter and Mueller (1948), q = 8 (theta - theta_c)^1.5 sqrt((s - 1) g d^3), the grains' share of
 *  the bed's stress from Manning's friction with the grains' own roughness, tau / rho = g n^2 u^2 / h^(1/3) (n: strickler(d)); at most a tenth of the sheet's own flow over its
 *  first 12 cm (Swash's cap: what a thin sheet can carry). The solver's own, for checks. */
export function bedLoad(u, h, { d = 3e-4, s = 2.65, n = strickler(d), thetaC = criticalShields(d, s), cap = true } = {}) {
  if (!(h > 0) || !(u > 0)) return 0;
  const theta = n * n * u * u / (Math.cbrt(Math.max(h, 0.003)) * (s - 1) * d), ex = Math.max(theta - thetaC, 0), rate = 8 * ex ** 1.5 * Math.sqrt((s - 1) * G * d ** 3);
  if (!cap) return rate;
  const limit = 0.1 * Math.min(h, 0.12) * u;
  return rate * limit / (rate + limit + 1e-12);
}

/** The substeps a step of dt seconds takes on cells dx wide: { bed: slumping's explicit diffusion of the bed, slump dt / ((1 -
 *  porosity) dx^2) <= 0.2; ground: the ground water's, K D dt / (S_y dx^2) <= 0.2 (chosen: 80 % of the 2-D explicit limit,
 *  0.25) }. */
export function sandSubsteps({ dt, dx, slump = 0.05, porosity = 0.4, conductivity = 5e-4, aquifer = 3, drainable = 0.3 }) {
  const bed = slump > 0 ? Math.max(1, Math.ceil(dt * slump / (0.2 * (1 - porosity) * dx * dx))) : 1;
  const ground = Math.max(1, Math.ceil(conductivity * aquifer * dt / (drainable * dx * dx) / 0.2));
  return { bed, ground };
}

export function createWetSand(renderer, o) {
  const sim = o.sim, NX = sim.NX, NZ = sim.NZ, NN = NX * NZ, dx = sim.cell;
  const W = sim.watA, BED = storage(sim.bed.value, 'float', NN);   // (the solver's own bed buffer, written here: it reads it read-only)
  const d = o.grain ?? 3e-4, s = o.density ?? 2.65, nu = o.viscosity ?? 1.0e-6;
  const thetaC = criticalShields(d, s, nu), nGrain = o.roughness ?? strickler(d);
  const U = {
    dt: uniform(1 / 60), dtBed: uniform(1 / 60), dtGround: uniform(1 / 60), time: uniform(0), transport: uniform(o.transport ?? 1), porosity: uniform(o.porosity ?? 0.4), drainable: uniform(o.drainable ?? 0.3),
    K: uniform(o.conductivity ?? 5e-4), aquifer: uniform(o.aquifer ?? 3), seepage: uniform(o.seepage ?? 0.02), repose: uniform(o.repose ?? 0.675), slump: uniform(o.slump ?? 0.05),
    dryRate: uniform(1 / (o.dry ?? 3600)), filmLife: uniform(o.film ?? 6), markLife: uniform(Number.isFinite(o.marks?.life) ? 1 / o.marks.life : 0), markMake: uniform(o.marks?.make ?? 1),
    thetaC: uniform(thetaC),
  };
  // per cell: the surface (moisture, film, marks, seconds since covered), the ground water (two: it spreads), the bed load and the
  // share of it a cell can give, the hard floor
  const S = instancedArray(Float32Array.from({ length: NN * 4 }, (_, k) => (k % 4 === 3 ? 1e4 : 0)), 'vec4');
  const t0 = typeof o.table === 'number' || o.table === undefined ? null : Float32Array.from(o.table);
  const bed0 = sim.bed.value.array;
  const T = [instancedArray(Float32Array.from({ length: NN }, (_, i) => t0 ? t0[i] : Math.min(o.table ?? 0, bed0[i])), 'float'), instancedArray(NN, 'float')];
  const Q = instancedArray(NN, 'vec2'), R = instancedArray(NN, 'float');
  const FLOOR = instancedArray(Float32Array.from({ length: NN }, (_, i) => o.floor ? o.floor[i] : -1e9), 'float').toReadOnly();
  const tex = new THREE.StorageTexture(NX, NZ);
  Object.assign(tex, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping });
  const ix = () => int(instanceIndex).mod(NX), iz = () => int(instanceIndex).div(NX);
  const at = (x, z) => clamp(z, 0, NZ - 1).mul(NX).add(clamp(x, 0, NX - 1));
  const inGrid = (x, z) => x.greaterThanEqual(0).and(x.lessThan(NX)).and(z.greaterThanEqual(0)).and(z.lessThan(NZ));
  const dry = sim.U.dry, manning = uniform(nGrain);
  const foamAt = o.foam ?? null;

  // ---- 1. the bed load (Meyer-Peter and Mueller) along the flow, and slumping down slopes past the angle of repose
  const flux = Fn(() => {
    const x = ix(), z = iz(), w = W.element(instanceIndex), h = w.x, zb = BED.element(instanceIndex);
    const q = vec2(0).toVar();
    If(h.greaterThan(dry), () => {
      const u = w.yz.div(max(h, 1e-6)), sp = length(u);
      const theta = manning.mul(manning).mul(sp).mul(sp).div(pow(max(h, 0.003), 1 / 3).mul((s - 1) * d));
      const ex = max(theta.sub(U.thetaC), 0), rate = ex.mul(sqrt(ex)).mul(8 * Math.sqrt((s - 1) * G * d ** 3));
      const limit = min(h, 0.12).mul(sp).mul(0.1);
      // (a film under 0.6 mm moves nothing; Swash moves sand only in the swash and the inner surf, fading from 0.55 to 1.15 m deep)
      const qs = rate.mul(limit).div(rate.add(limit).add(1e-12)).mul(smoothstep(0.0006, 0.004, h)).mul(smoothstep(1.15, 0.55, h)).mul(U.transport);
      q.assign(u.div(max(sp, 1e-6)).mul(qs));
    });
    Q.element(instanceIndex).assign(q);
  })().compute(NN);

  // ---- 1b. each cell's faces toward +x and +z (zero through the grid's edges): the mean of the two cells' loads, and slumping
  // where the sand's slope at the face is steeper than the sand stands (half as steep where ground water seeps out of either
  // cell): the slope's whole magnitude, the face's own across it and the mean of its two cells' along it (each from its sand
  // neighbours only), moving sand down the face's share of it. By face, so a wall or a rock (no sand above its floor) is
  // never part of a sand cell's slope and gives no sand, and slopes past repose slump whichever way the grid lies. Kept in F
  // before the bed changes.
  const F = instancedArray(NN, 'vec2');
  const reposeOf = j => U.repose.mul(select(T[0].element(j).sub(BED.element(j)).greaterThan(-0.005).and(W.element(j).x.lessThan(0.01)), float(0.46), float(1)));
  const sandAt = (x, z) => inGrid(x, z).and(BED.element(at(x, z)).greaterThan(FLOOR.element(at(x, z)).add(1e-6)));
  // a cell's slope along an axis from its sand neighbours (central where both are sand, one-sided where one is, 0 where none)
  const along = (x, z, ax, az) => {
    const pX = x.add(ax), pZ = z.add(az), mX = x.sub(ax), mZ = z.sub(az), hp = sandAt(pX, pZ), hm = sandAt(mX, mZ), c = BED.element(at(x, z));
    const bp = BED.element(at(pX, pZ)), bm = BED.element(at(mX, mZ));
    return select(hp.and(hm), bp.sub(bm).div(2 * dx), select(hp, bp.sub(c).div(dx), select(hm, c.sub(bm).div(dx), float(0))));
  };
  const slumpFace = (xa, za, xb, zb, ax, az) => {
    const a = at(xa, za), b = at(xb, zb), gn = BED.element(b).sub(BED.element(a)).div(dx), sa = sandAt(xa, za), sb = sandAt(xb, zb);
    // across the face: the two cells' slopes along it, a sand cell's alone where the other is not sand
    const ta = along(xa, za, az, ax), tb = along(xb, zb, az, ax);
    const gt = select(sa.and(sb), ta.add(tb).mul(0.5), select(sa, ta, select(sb, tb, float(0))));
    const gl = length(vec2(gn, gt)), crit = min(reposeOf(a), reposeOf(b));
    return gn.div(max(gl, 1e-9)).negate().mul(max(gl.sub(crit), 0)).mul(U.slump);
  };
  const facesPass = Fn(() => {
    const x = ix(), z = iz(), me = Q.element(instanceIndex), e = at(x.add(1), z), so = at(x, z.add(1));
    const fx = select(x.lessThan(NX - 1), me.x.add(Q.element(e).x).mul(0.5).add(slumpFace(x, z, x.add(1), z, 1, 0)), float(0));
    const fz = select(z.lessThan(NZ - 1), me.y.add(Q.element(so).y).mul(0.5).add(slumpFace(x, z, x, z.add(1), 0, 1)), float(0));
    F.element(instanceIndex).assign(vec2(fx, fz));
  })().compute(NN);
  const faceX = (x, z) => F.element(at(x, z)).x, faceZ = (x, z) => F.element(at(x, z)).y;
  // ---- 2. what a cell can give: its outflow scaled so it never cuts the bed below the floor
  const limitPass = Fn(() => {
    const x = ix(), z = iz();
    const e = select(x.lessThan(NX - 1), faceX(x, z), float(0)), wv = select(x.greaterThan(0), faceX(x.sub(1), z), float(0));
    const so = select(z.lessThan(NZ - 1), faceZ(x, z), float(0)), no = select(z.greaterThan(0), faceZ(x, z.sub(1)), float(0));
    const out = max(e, 0).add(max(wv.negate(), 0)).add(max(so, 0)).add(max(no.negate(), 0)).mul(U.dtBed).div(dx);   // m of grains a step
    const avail = max(BED.element(instanceIndex).sub(FLOOR.element(instanceIndex)), 0).mul(float(1).sub(U.porosity));
    R.element(instanceIndex).assign(select(out.greaterThan(avail), avail.div(max(out, 1e-12)), float(1)));
  })().compute(NN);
  // ---- 3. Exner: the bed changes by what its faces carry, over the packing
  const exner = Fn(() => {
    const x = ix(), z = iz(), me = R.element(instanceIndex);
    const fE = faceX(x, z), fW = faceX(x.sub(1), z), fS = faceZ(x, z), fN = faceZ(x, z.sub(1));
    const rE = R.element(at(x.add(1), z)), rW = R.element(at(x.sub(1), z)), rS = R.element(at(x, z.add(1))), rN = R.element(at(x, z.sub(1)));
    // each face's flux, from its donor's share; zero through the grid's edges
    const FE = select(x.lessThan(NX - 1), select(fE.greaterThan(0), fE.mul(me), fE.mul(rE)), float(0));
    const FW = select(x.greaterThan(0), select(fW.greaterThan(0), fW.mul(rW), fW.mul(me)), float(0));
    const FS = select(z.lessThan(NZ - 1), select(fS.greaterThan(0), fS.mul(me), fS.mul(rS)), float(0));
    const FN = select(z.greaterThan(0), select(fN.greaterThan(0), fN.mul(rN), fN.mul(me)), float(0));
    const dz = FE.sub(FW).add(FS).sub(FN).mul(U.dtBed).div(float(dx).mul(float(1).sub(U.porosity))).negate();
    BED.element(instanceIndex).addAssign(dz);
  })().compute(NN);

  // ---- 4. the ground water: a Boussinesq aquifer, S_y d(eta)/dt = K D lap(head) (linearised, Nielsen 1990), fed by what soaks
  // in and drained by what seeps out, each taken from (or given to) the water above, so water is conserved. Where water stands
  // on sand saturated to its surface, the head is the water's surface and what flows in or out through the ground is added to
  // or taken from that water (its storage, the water itself).
  // (this pass only reads the water; the new depths go to WN and are committed by commitWater, so no cell reads a depth
  // another is writing)
  const WN = instancedArray(NN, 'float');
  const saturated = j => W.element(j).x.greaterThan(dry).and(T[0].element(j).greaterThanEqual(BED.element(j).sub(1e-4)));
  const headOf = j => select(saturated(j), BED.element(j).add(W.element(j).x), T[0].element(j));
  const groundPass = Fn(() => {
    const x = ix(), z = iz(), w = W.element(instanceIndex), h = w.x, zb = BED.element(instanceIndex), eta = T[0].element(instanceIndex), H = headOf(instanceIndex);
    const nb = (dx_, dz_) => { const X = x.add(dx_), Z = z.add(dz_); return select(inGrid(X, Z), headOf(at(X, Z)), H); };
    // what the ground carries in a step, m of water over the cell (zero through the grid's edges)
    const inflow = nb(1, 0).add(nb(-1, 0)).add(nb(0, 1)).add(nb(0, -1)).sub(H.mul(4)).mul(U.K.mul(U.aquifer).mul(U.dtGround).div(dx * dx));
    const next = eta.toVar(), water = h.toVar(), sat = saturated(instanceIndex).toVar();
    If(sat, () => {
      // under standing water: the table at the sand's surface; what was above it and what flows in join the water
      water.addAssign(eta.sub(zb).mul(U.drainable).add(inflow)); next.assign(zb);
      If(water.lessThan(0), () => { next.addAssign(water.div(U.drainable)); water.assign(0); });
    });
    // (two Ifs, not If/Else: an Else after a nested If attaches to the inner one)
    If(sat.not(), () => {
      next.addAssign(inflow.div(U.drainable));
      // soaking in: water on sand above the table goes down Darcy's gradient, (h + the unsaturated depth) over that depth,
      // filling the pores below until the table reaches the surface; all the water there at most
      If(h.greaterThan(dry).and(next.lessThan(zb)), () => {
        const unsat = max(zb.sub(next), 0.02);
        const f = min(min(U.K.mul(float(1).add(h.div(unsat))).mul(U.dtGround), h), zb.sub(next).mul(U.drainable));
        water.subAssign(f); next.addAssign(f.div(U.drainable));
      });
      // seepage: ground water above the sand leaves it at K times its head over the seepage length, at most 12 mm/s (Swash)
      If(next.greaterThan(zb), () => {
        const out = min(min(U.K.mul(next.sub(zb)).div(U.seepage), 0.012).mul(U.dtGround), next.sub(zb).mul(U.drainable));
        water.addAssign(out); next.subAssign(out.div(U.drainable));
      });
    });
    T[1].element(instanceIndex).assign(next);
    WN.element(instanceIndex).assign(water);
  })().compute(NN);
  // the water's new depth, its momentum and foam kept in proportion (its speed unchanged)
  const commitWater = Fn(() => {
    const w = W.element(instanceIndex), h = w.x, water = WN.element(instanceIndex);
    If(water.notEqual(h), () => {
      const k = select(h.greaterThan(1e-9), water.div(max(h, 1e-9)), float(0));
      W.element(instanceIndex).assign(vec4(water, w.y.mul(k), w.z.mul(k), w.w.mul(k)));
    });
  })().compute(NN);
  const copyTable = Fn(() => { T[0].element(instanceIndex).assign(T[1].element(instanceIndex)); })().compute(NN);

  // ---- 5. the surface: moisture, film, swash marks, how long since water covered it
  const surface = Fn(() => {
    const x = ix(), z = iz(), w = W.element(instanceIndex), h = w.x, zb = BED.element(instanceIndex), eta = T[0].element(instanceIndex);
    const st = S.element(instanceIndex), m = st.x.toVar(), film = st.y.toVar(), marks = st.z.toVar(), since = st.w.toVar();
    const wet = smoothstep(0.0003, 0.0015, h), dt = U.dt;
    // under water: soaked and filmed at once (Swash: e every 1/9 s and 1/14 s)
    m.assign(mix(m, 1, wet.mul(float(1).sub(exp(dt.mul(-9))))));
    film.assign(mix(film, 1, wet.mul(float(1).sub(exp(dt.mul(-14))))));
    since.assign(select(h.greaterThan(0.0003), float(0), min(since.add(dt), 1e4)));   // (covered: as soon as it starts to wet the sand)
    // out of the water: the damp band capillary rise holds over the table; free water drains from the pores over about 3 s
    // (Swash), the rest evaporates by e every `dry` seconds where nothing holds it; the film lasts about `film` seconds, longer
    // where ground water wells out
    const above = zb.sub(eta), quiet = float(1).sub(wet);
    const retainedAt = a => float(0.0286).add(float(0.9714).mul(pow(float(1).add(pow(max(a.mul(3.5), 1e-6), 4.5)), -0.42)));
    const rest = min(retainedAt(above), mix(0.9, 0.7, smoothstep(0.015, 0.1, above))).mul(float(1).sub(smoothstep(0.45, 0.9, above)));
    const drains = select(m.greaterThan(0.74), m.sub(0.7).div(3).mul(smoothstep(-0.02, 0.08, above)), float(0));
    const above0 = m.greaterThan(rest).toVar();
    If(above0, () => { m.assign(max(m.sub(drains.add(m.mul(U.dryRate)).mul(dt).mul(quiet)), rest)); });
    If(above0.not(), () => { m.addAssign(rest.sub(m).mul(float(1).sub(exp(dt.mul(-1.4)))).mul(quiet)); });
    const seeps = smoothstep(0.035, 0, above), life = mix(mix(1.8, 2.6, smoothstep(0.035, 0.2, above)), 0.1, seeps);
    film.assign(max(film.sub(dt.div(U.filmLife).mul(life).mul(quiet)), 0));
    // swash marks: where the up-rush stops (a thin wet cell whose up-slope neighbour is dry and whose water no longer runs up),
    // the foam and fines it carries are left in a line; water running over them fast wipes them (Swash's rate for fine marks)
    const up = vec2(BED.element(at(x.add(1), z)).sub(BED.element(at(x.sub(1), z))), BED.element(at(x, z.add(1))).sub(BED.element(at(x, z.sub(1)))));
    const ux = select(up.x.greaterThan(0), int(1), int(-1)), uz = select(up.y.greaterThan(0), int(1), int(-1));
    const steeperX = abs(up.x).greaterThanEqual(abs(up.y)), nX = select(steeperX, x.add(ux), x), nZ = select(steeperX, z, z.add(uz));
    const ahead = W.element(at(nX, nZ)).x, uh = w.yz.div(max(h, 1e-6));
    const runningUp = uh.dot(up).div(max(length(up), 1e-6));
    const tip = h.greaterThan(dry).and(h.lessThan(0.02)).and(ahead.lessThanEqual(dry)).and(runningUp.lessThan(0.05)).and(inGrid(nX, nZ));
    const foam = foamAt ? clamp(foamAt(instanceIndex), 0, 1) : float(0);
    If(tip, () => { marks.assign(min(marks.add(foam.mul(0.7).add(0.3).mul(U.markMake).mul(dt)), 1)); });
    const sp = length(uh);
    marks.mulAssign(exp(dt.mul(0.42).mul(smoothstep(0.1, 0.85, sp)).mul(smoothstep(0.0008, 0.01, h)).negate()));
    marks.mulAssign(exp(dt.mul(U.markLife).negate()));
    S.element(instanceIndex).assign(vec4(m, film, marks, since));
    textureStore(tex, ivec2(x, z), vec4(m, film, marks, clamp(above, -1, 4)));
  })().compute(NN);

  const bedPasses = [flux, facesPass, limitPass, exner], groundPasses = [groundPass, commitWater, copyTable];
  // a buffer read back (before the first step, the values it was made with)
  const read = async buf => { try { return new Float32Array(await renderer.getArrayBufferAsync(buf.value)); } catch { return Float32Array.from(buf.value.array); } };
  return {
    U, texture: tex, shields: { critical: thetaC }, NX, NZ, dx,
    buffers: { surface: S, table: T[0], load: Q, bed: BED },
    /** The substeps a step of dt seconds takes: { bed, ground } (sandSubsteps). */
    plan(dt) { return sandSubsteps({ dt, dx, slump: U.slump.value, porosity: U.porosity.value, conductivity: U.K.value, aquifer: U.aquifer.value, drainable: U.drainable.value }); },
    /** One step of dt seconds (after the water's own step): bed load and the bed, the ground water, the surface, each in its
     *  own substeps (plan(dt)). Returns the passes' substeps, { bed, ground }. */
    step(dt) {
      U.dt.value = dt; U.time.value += dt;
      const p = this.plan(dt);
      U.dtBed.value = dt / p.bed; U.dtGround.value = dt / p.ground;
      for (let k = 0; k < p.bed; k++) renderer.compute(bedPasses);
      for (let k = 0; k < p.ground; k++) renderer.compute(groundPasses);
      renderer.compute(surface);
      return p;
    },
    /** Water in the sand and on it, m^3: { surface (the depth's sum), ground (the drainable porosity times the table's height
     *  above `base`), total }. Conserved by the exchange (the shallow solver's sources, sea and edges aside). */
    async totals(base = 0) {
      const [w, t] = await Promise.all([W, T[0]].map(read));
      let a = 0, b = 0; for (let i = 0; i < NN; i++) { a += w[i * 4]; b += t[i] - base; }
      const surface = a * dx * dx, ground = b * dx * dx * U.drainable.value;
      return { surface, ground, total: surface + ground };
    },
    /** Read back: per cell (index z * NX + x) moisture, film, marks, since (s since water covered it), table, bed, load (|q|). */
    async readback() {
      const [a, t, b, q] = await Promise.all([S, T[0], BED, Q].map(read));
      const moisture = new Float32Array(NN), film = new Float32Array(NN), marks = new Float32Array(NN), since = new Float32Array(NN), load = new Float32Array(NN);
      for (let i = 0; i < NN; i++) { moisture[i] = a[i * 4]; film[i] = a[i * 4 + 1]; marks[i] = a[i * 4 + 2]; since[i] = a[i * 4 + 3]; load[i] = Math.hypot(q[i * 2], q[i * 2 + 1]); }
      return { moisture, film, marks, since, table: t, bed: b, load };
    },
  };
}
