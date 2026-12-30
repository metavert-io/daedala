// Origin: Swash (https://github.com/Zicore/swash, MIT, Copyright (c) 2026 Zicore; see THIRD_PARTY_NOTICES.md), version of
// 2026-12-19: the breaking, the rollers on bores and the foam of src/sim/surf.wgsl (foam(): the breaking criterion, the
// advancing wet edge, water thrown against rising ground, foam filled under the roller, carried with it and shed into the
// current, its decay; compose()'s front_pair: the steep drops per block of cells; spread() and front_motion(): fronts,
// their speed by the shallow-water jump relation and their strength, the roller spread back over the face's width and
// carried with the bore; front_width(); front_roller()) and the defaults of src/sim/Water.ts (foamGain 1, foamLife 5.5 s).
// Changes from the original:
//   2026-12-20  three.js TSL on Daedala's collocated shallow-water state (depth, discharge along x and z: velocities are
//               discharge over depth per cell; Swash's are on a staggered grid), so the rise of the surface is the
//               discharge's divergence by central differences; blocks are a whole number of cells about 0.33 m across (Swash:
//               4 or 8 cells, 28 to 38 cm) and the steep drops are found per block by a loop over its cells (Swash: workgroup
//               atomics); a block with no front within reach clears its roller (Swash: a workgroup with none); the roller is
//               read and foam advected with bilinear samples (Swash: a cubic B-spline and Catmull-Rom); the strength of the
//               roller under a cell stands for the face's intensity, as Daedala draws no faces (Swash's faces, zones,
//               drift phases, raft, damp stones, impulses and drawn surface are rendering and are left out). Nothing here
//               feeds back into the solver, as in Swash.
//   2026-12-20  (review) the roller is carried at its bore's velocity alone (Swash's spread() also scales the step by the
//               front's strength, so a weak front's roller lagged its bore while its foam rode at full speed).
//   2026-12-20  reef scale (o.scale, Froude similarity, default 1: as before): Swash's lengths and depths times scale, its
//               speeds and the roller's and foam's fill times times sqrt(scale) (a 4 m bore over a reef is Swash's 0.4 m one
//               at scale 10); the foam's and bubbles' lives are physical times and are not scaled. The widest face is never
//               narrower than 2.5 cells (cells coarser than 0.44 m made an empty range, and the pass would not compile).
//
// The surf zone over a shallow-water run (createSWE's o.surf; runs once per step()):
// - Breaking: where the surface rises fast for the local wave speed and is steep, smoothstep(0.10, 0.36, rise / c) times
//   smoothstep(0.10, 0.34, slope) on water deeper than a few millimetres (c = sqrt(g h), rise = -div(h u)).
// - Fronts and rollers: per block, the steep drops of water (slope above 0.2, the high side wet); a front's height is the
//   drop across it, its speed the shallow-water jump relation from the water behind it (h, u) and the depth ahead
//   (h0 = h - jump): c = u + sqrt(g h0 (h + h0) / (2 h)), its strength how far its jump (5 to 20 cm), the water feeding it
//   (1 to 7 cm, with a backwash's velocity head), the flow converging into it (0.12 to 0.55 m/s) and its speed (0.15 to
//   0.7 m/s) are through their ranges. The roller is spread back over the face (front_width: 1.5 to 2.7 times the height
//   plus 5 cm, at most 1.1 m) and carried with the bore, building and draining over 0.12 s.
// - None of it is made in the sea's band (createSWE's o.sea), where the water is forced toward the sea's, and what drifts in
//   fades there at the band's rate.
// - Foam (Swash's law): under a roller it fills toward 1.1 times the roller's strength in 50 ms and rides with the roller,
//   so it is shed into the current behind it; where water breaks without a roller it is made at 9/s, at the advancing wet
//   edge at up to 1.6/s, where water is thrown against ground rising above its surface at up to 2.2/s; free foam gathers
//   where the flow converges; thick foam collapses within a second or two (rate (0.11 + 0.45 f) 5.5 / life), lace lasts,
//   foam stranded on sand goes 2.2 times sooner. Bubbles (subsurface white) and stirred sand ride along and fade (1.6 s;
//   1.2 to 5 s).
//
// (o.breaking (opt-in): (cell index) -> TSL 0..1, the flow solver's own breaking state: where given, the foam is made where it
//   says the water breaks (not by this module's own gentler measure of rise and steepness), and a bore's front is as strong
//   as found only as far as the water at its two sides breaks: one definition of the event for the white water and the flow)
// createSurf(renderer, sim, { foamGain = 1, foamLife = 5.5, scale = 1, breaking }) -> { buffer (vec4 per cell: foam 0..2, bubbles 0..1.5, sand
//   0..1, breaking 0..1), roller (vec4 per block: velocity * coverage x and z, strength * coverage, coverage), block (cells a
//   side), BX, BZ, U, update(dt), at(i) (TSL: the cell's vec4), rollerAt(i) (TSL: vec4(velocity x, z, strength, coverage)
//   under cell i), read() -> { foam, bubbles, sand, breaking, roller (strength under each cell), rollerSpeed, fronts } }
import { Fn, If, Loop, float, int, vec2, vec3, vec4, instancedArray, instanceIndex, uniform, max, min, clamp, select, sqrt, abs, length, mix, smoothstep, exp, cos, sin, atan, floor, round } from 'three/tsl';

const G = 9.81;
const DRY = 0.0004;            // Swash's dry depth (m)
const FRONT_WET = 0.004;       // the high side of a front is at least this deep (m)
const FRONT_REACH = 1.1;       // the widest face (m)
const FRONT_SLOPE = 0.2;       // only drops at least this steep count
const BLOCK_SIZE = 0.33;       // m: a block of cells about this wide (Swash: 28 to 38 cm)

export function surfBlock(dx, scale = 1) { return Math.max(1, Math.round(BLOCK_SIZE * scale / dx)); }

export function createSurf(renderer, sim, o = {}) {
  const { NX, NZ, NN, cell: dx, watA, bed } = sim;
  // (the sea's band, where the water is forced toward the sea's: no foam is made there, as its churn is the forcing's)
  const band = o.band ?? null;
  // (o.scale: Froude similarity with Swash's beach; L multiplies its lengths and depths, V = sqrt(L) its speeds and the
  // roller's and the foam's fill times. 1 is Swash's own)
  const L = o.scale ?? 1, V = Math.sqrt(L);
  if (!(L > 0 && Number.isFinite(L))) throw new Error(`createSurf: scale must be a number above 0, got ${o.scale}`);
  const B = surfBlock(dx, L), BX = Math.ceil(NX / B), BZ = Math.ceil(NZ / B), NB = BX * BZ, span = B * dx;
  // (the widest face: never narrower than the 2.5 cells a face is at least, so cells coarser than 0.44 m keep a valid range)
  const reach = Math.max(FRONT_REACH * L, 2.5 * dx);
  const R = Math.min(8, Math.ceil((reach + 1.75 * span) / span));
  const U = { dt: uniform(1 / 60), foamGain: uniform(o.foamGain ?? 1), foamLife: uniform(o.foamLife ?? 5.5) };
  const surfA = instancedArray(NN, 'vec4'), surfB = instancedArray(NN, 'vec4');
  const fronts = instancedArray(NB, 'vec4'), found = instancedArray(NB, 'vec4');
  const rollA = instancedArray(NB, 'vec4'), rollB = instancedArray(NB, 'vec4');
  const at = (x, z) => clamp(z, 0, NZ - 1).mul(NX).add(clamp(x, 0, NX - 1));
  const atB = (x, z) => clamp(z, 0, BZ - 1).mul(BX).add(clamp(x, 0, BX - 1));
  const inB = (x, z) => x.greaterThanEqual(0).and(x.lessThan(BX)).and(z.greaterThanEqual(0)).and(z.lessThan(BZ));
  // a cell's (level, depth): water's surface where wet, the ground where dry
  const surfaceOf = j => { const h = watA.element(j).x; return vec2(select(h.greaterThan(DRY), h, float(0)).add(bed.element(j)), select(h.greaterThan(DRY), h, float(0))); };
  // a cell's (depth, u, v, bed)
  const stateOf = j => { const w = watA.element(j), h = w.x; return vec4(h, select(h.greaterThan(DRY), w.yz.div(max(h, 1e-6)), vec2(0)), bed.element(j)); };
  // bilinear sample of a per-cell or per-block vec4 buffer at (px, pz) in its own units (centres at i + 0.5)
  const bilinear = (read, W, H, px, pz) => {
    const fx = px.sub(0.5), fz = pz.sub(0.5), x0 = int(floor(fx)), z0 = int(floor(fz)), tx = fx.sub(floor(fx)), tz = fz.sub(floor(fz));
    const c = (x, z) => read(clamp(z, 0, H - 1).mul(W).add(clamp(x, 0, W - 1)));
    return mix(mix(c(x0, z0), c(x0.add(1), z0), tx), mix(c(x0, z0.add(1)), c(x0.add(1), z0.add(1)), tx), tz);
  };

  // ---- 1. per block: its steep drops of water (front_pair over each cell and its +x and +z neighbours): (highest level,
  // lowest level, steepest slope, the angle toward the low side); none: (-1e4, 1e4, 0, 0)
  const frontsPass = Fn(() => {
    const bx = int(instanceIndex).mod(BX), bz = int(instanceIndex).div(BX);
    const high = float(-1e4).toVar(), low = float(1e4).toVar(), steep = float(0).toVar(), dir = vec2(0).toVar();
    const pair = (a, b, axis) => {
      const d = b.x.sub(a.x), topDepth = select(d.greaterThan(0), b.y, a.y), topLevel = select(d.greaterThan(0), b.x, a.x);
      If(topDepth.greaterThanEqual(FRONT_WET * L).and(abs(d).greaterThanEqual(FRONT_SLOPE * dx)), () => {
        high.assign(max(high, topLevel)); low.assign(min(low, min(a.x, b.x))); steep.assign(max(steep, abs(d).div(dx))); dir.addAssign(vec2(axis[0], axis[1]).mul(d.mul(abs(d))));
      });
    };
    Loop({ start: 0, end: B, name: 'cz' }, ({ cz }) => {
      Loop({ start: 0, end: B, name: 'cx' }, ({ cx }) => {
        const x = bx.mul(B).add(cx), z = bz.mul(B).add(cz);
        If(x.lessThan(NX).and(z.lessThan(NZ)), () => {
          const c = surfaceOf(z.mul(NX).add(x));
          If(x.lessThan(NX - 1), () => { pair(c, surfaceOf(z.mul(NX).add(x).add(1)), [1, 0]); });
          If(z.lessThan(NZ - 1), () => { pair(c, surfaceOf(z.add(1).mul(NX).add(x)), [0, 1]); });
        });
      });
    });
    fronts.element(instanceIndex).assign(select(steep.greaterThan(0), vec4(high, low, steep, select(dir.dot(dir).greaterThan(0), atan(dir.y.negate(), dir.x.negate()), float(0))), vec4(-1e4, 1e4, 0, 0)));
  })().compute(NB);

  // ---- 2. per block: the front there (height, angle, speed, strength): its height the drop from this block or the one behind
  // to this one or the one ahead; its motion (front_motion) sampled a block either side of the jump
  const foundPass = Fn(() => {
    const bx = int(instanceIndex).mod(BX), bz = int(instanceIndex).div(BX);
    const c = fronts.element(instanceIndex), dir = vec2(cos(c.w), sin(c.w)), tw = vec2(round(dir.x.mul(1.2)), round(dir.y.mul(1.2)));
    const fr = (x, z) => select(inB(x, z), fronts.element(atB(x, z)), vec4(-1e4, 1e4, 0, 0));
    const behind = fr(bx.sub(int(tw.x)), bz.sub(int(tw.y))), ahead = fr(bx.add(int(tw.x)), bz.add(int(tw.y)));
    const height = smoothstep(0.35, 0.9, c.z).mul(max(max(c.x, behind.x).sub(min(c.y, ahead.y)).sub(0.015 * L), 0));
    const out = vec4(height, c.w, 0, 0).toVar();
    If(height.greaterThan(0.05 * L), () => {
      const centre = vec2(float(bx).add(0.5), float(bz).add(0.5)).mul(B), off = dir.mul(B);
      const hi = bilinear(stateOf, NX, NZ, centre.x.sub(off.x), centre.y.sub(off.y)), lo = bilinear(stateOf, NX, NZ, centre.x.add(off.x), centre.y.add(off.y));
      const jump = min(height, max(hi.x.add(hi.w).sub(lo.x).sub(lo.w), 0)), h = max(hi.x, 0.01 * L), aheadDepth = max(h.sub(jump), 0);
      // the jump relation: a bore's speed from the water behind it, relative to that water
      const speed = hi.yz.dot(dir).add(sqrt(aheadDepth.mul(h.add(aheadDepth)).mul(0.5 * G).div(h)));
      // a shallow but fast backwash still feeds the collision: its velocity head, limited by the water left above the bed
      const backwash = max(lo.yz.dot(dir).negate(), 0), feed = lo.x.add(min(lo.x.mul(2), backwash.mul(backwash).div(2 * G)));
      const strength0 = smoothstep(0.05 * L, 0.20 * L, jump).mul(smoothstep(0.01 * L, 0.07 * L, feed)).mul(smoothstep(0.12 * V, 0.55 * V, hi.yz.sub(lo.yz).dot(dir))).mul(smoothstep(0.15 * V, 0.7 * V, speed));
      // (o.breaking: as far as the water at the front's two sides (the cells nearest its high and low samples) breaks)
      const cellAt = (px, pz) => int(clamp(floor(pz), 0, NZ - 1)).mul(NX).add(int(clamp(floor(px), 0, NX - 1)));
      const strength = o.breaking ? strength0.mul(clamp(max(o.breaking(cellAt(centre.x.sub(off.x), centre.y.sub(off.y))), o.breaking(cellAt(centre.x.add(off.x), centre.y.add(off.y)))), 0, 1)) : strength0;
      out.assign(vec4(height, c.w, clamp(speed, 0, 6 * V), strength));
    });
    found.element(instanceIndex).assign(out);
  })().compute(NB);

  // ---- 3. per block: every front within reach carried back over the width of its face and a block forward; the roller
  // (velocity, strength) follows the bore, building and draining over 0.12 s
  const frontWidth = (height, strength) => clamp(mix(1.5, 2.7, strength).mul(height).add(0.05 * L), 2.5 * dx, reach);
  const spreadPass = Fn(() => {
    const bx = int(instanceIndex).mod(BX), bz = int(instanceIndex).div(BX);
    const coverage = float(0).toVar(), sumW = float(0).toVar(), moving = vec3(0).toVar(), seen = float(0).toVar();
    Loop({ start: -R, end: R, condition: '<=', name: 'oz' }, ({ oz }) => {
      Loop({ start: -R, end: R, condition: '<=', name: 'ox' }, ({ ox }) => {
        const x = bx.add(ox), z = bz.add(oz);
        If(inB(x, z), () => {
          const f = found.element(atB(x, z));
          If(f.x.greaterThanEqual(0.004 * L), () => {
            seen.assign(1);
            const r = vec2(float(ox), float(oz)).mul(-span), dir = vec2(cos(f.y), sin(f.y)), width = frontWidth(f.x, f.w);
            const w = float(1).sub(smoothstep(width.add(0.75 * span), width.add(1.75 * span), length(r))).mul(float(1).sub(smoothstep(0.75 * span, 1.75 * span, r.dot(dir))));
            const weight = w.mul(f.x).mul(f.x).div(float(1).add(r.dot(r).div(span * span)));
            coverage.assign(max(coverage, w)); sumW.addAssign(weight); moving.addAssign(vec3(dir.mul(f.z), f.w).mul(weight));
          });
        });
      });
    });
    const next = moving.div(max(sumW, 1e-8));
    // follow the bore, even against the backwash: the roller a step ago, where this block's water was
    // (at the bore's velocity alone, as the foam rides it; Swash's spread() also scales it by the front's strength, which left
    // a weak front's roller behind its bore)
    const prior = bilinear(j => rollA.element(j), BX, BZ, float(bx).add(0.5).sub(next.x.mul(U.dt.div(span))), float(bz).add(0.5).sub(next.y.mul(U.dt.div(span))));
    const charge = float(1).sub(exp(U.dt.div(0.12 * V).negate()));
    rollB.element(instanceIndex).assign(select(seen.greaterThan(0), mix(prior, vec4(next, 1).mul(coverage), charge), vec4(0)));
  })().compute(NB);
  const rollCopy = Fn(() => { rollA.element(instanceIndex).assign(rollB.element(instanceIndex)); })().compute(NB);

  // the roller under cell i: vec4(velocity x, z, strength, coverage)
  const rollerUnder = (read, i) => {
    const x = int(i).mod(NX), z = int(i).div(NX), r = bilinear(read, BX, BZ, float(x).add(0.5).div(B), float(z).add(0.5).div(B));
    return vec4(r.xy.div(max(r.w, 0.01)), r.z, r.w);
  };

  // ---- 4. per cell: breaking, and the foam, bubbles and stirred sand
  const foamPass = Fn(() => {
    const x = int(instanceIndex).mod(NX), z = int(instanceIndex).div(NX), dt = U.dt;
    const C = stateOf(instanceIndex), h = C.x, vel = C.yz, speed = length(vel), zc = h.add(C.w);
    const E = stateOf(at(x.add(1), z)), W = stateOf(at(x.sub(1), z)), S = stateOf(at(x, z.add(1))), N = stateOf(at(x, z.sub(1)));
    const inX = d => x.add(d).greaterThanEqual(0).and(x.add(d).lessThan(NX)), inZ = d => z.add(d).greaterThanEqual(0).and(z.add(d).lessThan(NZ));
    // the rise of the surface (continuity: minus the discharge's divergence), and the velocity's divergence; outside the grid
    // a wall: this cell mirrored, its normal flow reversed (so the flux through the wall's face is nil)
    const qC = vel.mul(h), q = (s, inside, own) => select(inside, s.yz.mul(s.x), own), v = (s, inside, own) => select(inside, s.yz, own);
    const qE = q(E, inX(1), qC.negate()), qW = q(W, inX(-1), qC.negate()), qS = q(S, inZ(1), qC.negate()), qN = q(N, inZ(-1), qC.negate());
    const rise = qE.x.sub(qW.x).add(qS.y).sub(qN.y).div(-2 * dx);
    const div = v(E, inX(1), vel.negate()).x.sub(v(W, inX(-1), vel.negate()).x).add(v(S, inZ(1), vel.negate()).y).sub(v(N, inZ(-1), vel.negate()).y).div(2 * dx);
    const celerity = sqrt(max(h, 0.03 * L).mul(G));
    // the surface's slope between wet cells only, so dry banks do not count as steep water
    const lv = s => select(s.x.greaterThan(DRY), s.x.add(s.w), zc);
    const steep = length(vec2(lv(E).sub(lv(W)), lv(S).sub(lv(N)))).div(2 * dx);
    const breaking = o.breaking ? clamp(o.breaking(instanceIndex), 0, 1) : smoothstep(0.10, 0.36, rise.div(celerity)).mul(smoothstep(0.10, 0.34, steep)).mul(smoothstep(0.004 * L, 0.03 * L, h));
    // water thrown against ground rising above its surface: only the velocity into it counts
    const wall = s => smoothstep(0.02 * L, 0.10 * L, s.w.sub(zc));
    const into = max(vel.x, 0).mul(wall(E)).add(max(vel.x.negate(), 0).mul(wall(W))).add(max(vel.y, 0).mul(wall(S))).add(max(vel.y.negate(), 0).mul(wall(N)));
    const slam = smoothstep(0.45 * V, 1.6 * V, into).mul(smoothstep(0.01 * L, 0.05 * L, h));
    // the advancing wet edge
    const one = (c) => select(c, float(1), float(0)), dryNear = one(E.x.lessThan(DRY)).add(one(W.x.lessThan(DRY))).add(one(S.x.lessThan(DRY))).add(one(N.x.lessThan(DRY)));
    const tip = select(dryNear.greaterThan(0).and(h.greaterThan(DRY)).and(rise.greaterThan(0)), smoothstep(0.25 * V, 0.9 * V, speed), float(0));
    const surface = vel.mul(float(1).add(breaking.mul(0.12)));
    const pos = vec2(float(x).add(0.5), float(z).add(0.5));
    const prev = j => surfA.element(j);
    const back = pos.sub(surface.mul(dt.div(dx)));
    const f = max(bilinear(prev, NX, NZ, back.x, back.y), vec4(0)).toVar();
    const open = band ? float(1).sub(band.element(instanceIndex)) : float(1);
    const direct = breaking.mul(open).toVar(), follow = float(0).toVar();
    const roll = rollerUnder(j => rollA.element(j), instanceIndex);
    If(roll.z.greaterThan(0.005).and(h.greaterThan(DRY)), () => {
      // the top of the roller runs over the returning current: the foam it brings comes from upstream along it
      follow.assign(smoothstep(0, 0.45, roll.z).mul(0.85));
      const origin = pos.sub(roll.xy.mul(dt.div(dx)));
      f.x.assign(mix(f.x, bilinear(prev, NX, NZ, origin.x, origin.y).x, follow));
      direct.mulAssign(float(1).sub(smoothstep(0, 0.65, roll.z).mul(smoothstep(0.005 * L, 0.06 * L, h))));
      // replenished toward the roller's capacity in about 50 ms, whatever the cell size
      const capacity = vec2(U.foamGain.mul(1.1), 0.6).mul(roll.z).mul(open), fill = max(capacity.sub(f.xy), vec2(0)).mul(float(1).sub(exp(dt.div(0.05 * V).negate())));
      f.x.addAssign(fill.x); f.y.addAssign(fill.y);
    });
    // only free-floating foam gathers where the flow converges
    f.x.mulAssign(float(1).sub(float(1).sub(follow).mul(clamp(div.mul(dt), -0.10, 0.10)).mul(smoothstep(0, 0.01 * L, h))));
    f.x.addAssign(direct.mul(U.foamGain).mul(9).add(slam.mul(2.2).add(tip.mul(1.6)).mul(open)).mul(dt));
    f.y.addAssign(direct.mul(5).add(slam.mul(1.5).mul(open)).mul(dt));
    // sand is stirred up where fast water meets a shallow bed
    f.z.addAssign(smoothstep(0.35 * V, 1.5 * V, speed).mul(float(1).sub(smoothstep(0.03 * L, 0.6 * L, h))).mul(smoothstep(DRY, 0.01 * L, h)).mul(1.1).mul(dt));
    // thick foam collapses within a second or two, the lace it leaves lasts for several waves; residue on sand pops sooner
    const pace = float(5.5).div(U.foamLife).mul(mix(2.2, 1.0, smoothstep(0, 0.05 * L, h)));
    const fx = min(f.x, 2);
    const out = vec4(fx.mul(exp(dt.mul(pace).mul(fx.mul(0.45).add(0.11)).negate())).sub(dt.mul(0.012)), min(f.y, 1.5).mul(exp(dt.div(1.6).negate())),
      min(f.z, 1).mul(exp(dt.div(mix(1.2, 5.0, smoothstep(0.02 * L, 0.5 * L, h))).negate())), 0);
    // (in the sea's band what there is fades at the band's rate, as the solver's own foam does there)
    const keep = band ? exp(band.element(instanceIndex).mul(sim.U.seaRate).mul(dt).negate()) : float(1);
    surfB.element(instanceIndex).assign(vec4(max(out.xyz, vec3(0)).mul(keep), max(breaking, slam.mul(0.8)).mul(open)));
  })().compute(NN);
  const surfCopy = Fn(() => { surfA.element(instanceIndex).assign(surfB.element(instanceIndex)); })().compute(NN);
  const passes = [frontsPass, foundPass, spreadPass, rollCopy, foamPass, surfCopy];

  return {
    buffer: surfA, roller: rollA, fronts: found, block: B, BX, BZ, U, scale: L,
    /** TSL: cell i's vec4(foam, bubbles, sand, breaking). */
    at: i => surfA.element(i),
    /** TSL: the roller under cell i: vec4(velocity x, z, strength, coverage). */
    rollerAt: i => rollerUnder(j => rollA.element(j), i),
    update(dt) { U.dt.value = dt; renderer.compute(passes); },
    /** Clears what the surf zone carries from step to step (foam, bubbles, stirred sand, breaking, rollers, fronts), as at
     * its start: for a run restarted from a saved state of the water, which then rebuilds them alike whatever ran before. */
    reset() { for (const b of [surfA, surfB, rollA, rollB, fronts, found]) { b.value.array.fill(0); b.value.needsUpdate = true; } },
    /** What the surf zone carries from step to step, read back: { surf: Float32Array (vec4 a cell: foam, bubbles, sand,
     * breaking), roller: Float32Array (vec4 a block) }; state() and setState(s) to save and restore it (fronts are made
     * afresh from the water each step). */
    async state() { const [s, r] = await Promise.all([surfA, rollA].map(b => renderer.getArrayBufferAsync(b.value).then(a => new Float32Array(a)))); return { surf: s, roller: r }; },
    setState({ surf, roller }) {
      for (const b of [surfA, surfB]) { b.value.array.set(surf); b.value.needsUpdate = true; }
      for (const b of [rollA, rollB]) { b.value.array.set(roller); b.value.needsUpdate = true; }
    },
    async read() {
      const [s, r, fo] = await Promise.all([surfA, rollA, found].map(b => renderer.getArrayBufferAsync(b.value).then(a => new Float32Array(a))));
      const foam = new Float32Array(NN), bubbles = new Float32Array(NN), sand = new Float32Array(NN), breaking = new Float32Array(NN), roller = new Float32Array(NN), rollerSpeed = new Float32Array(NN);
      for (let i = 0; i < NN; i++) {
        foam[i] = s[i * 4]; bubbles[i] = s[i * 4 + 1]; sand[i] = s[i * 4 + 2]; breaking[i] = s[i * 4 + 3];
        const b = Math.floor((i / NX | 0) / B) * BX + Math.floor((i % NX) / B), cov = r[b * 4 + 3];
        roller[i] = r[b * 4 + 2]; rollerSpeed[i] = cov > 1e-3 ? Math.hypot(r[b * 4], r[b * 4 + 1]) / Math.max(cov, 0.01) : 0;
      }
      // the fronts found: per block with a front, its place (cell units), height, direction, speed and strength
      const list = [];
      for (let b = 0; b < BX * BZ; b++) if (fo[b * 4] > 0.05 * L) list.push({ block: b, x: (b % BX + 0.5) * B, z: (Math.floor(b / BX) + 0.5) * B, height: fo[b * 4], angle: fo[b * 4 + 1], speed: fo[b * 4 + 2], strength: fo[b * 4 + 3] });
      return { foam, bubbles, sand, breaking, roller, rollerSpeed, fronts: list };
    },
  };
}
