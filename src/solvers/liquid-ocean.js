// A liquid region at sea: the sea's waves as the boundary of a 3D liquid box (createLiquid) standing in it, so the sea comes
// in at its open sides and goes out again, and inside it the liquid answers to whatever stands there: a cliff's notch, a
// piling, a stack, a hull.
//
// The sides that face the sea (and the floor, when the box stands in deep water rather than on the bed) are 'flow' sides of
// the liquid: walls to the pressure whose faces move as the sea's water does. Along them a relaxation zone (a wave tank's;
// Jacobsen, Fuhrman and Fredsøe 2012) `band` metres wide draws the region toward the sea each substep, hardest at the side:
// - velocity: the faces below the sea's surface toward the waves' orbital velocity there (linear theory, finite depth,
//   stretched to the surface), the side's own faces set to it outright (that is the boundary);
// - level: the water itself, both ways. Each cell is drawn toward the density the sea's surface gives it (the particles'
//   own trilinear density for a column filled to that height: 1 well below the surface, falling to 0 a cell above it):
//   cells short of it get particles at the sea's velocity, cells over it lose particles. Adding and taking away alike is what
//   keeps the region's mean level the sea's (adding only, the particles' noise reads as a shortage half the time, and the
//   region slowly overfilled into a raised slab that piled water up at its sides).
// - the sea coming in: through each face of a sea side below the sea's surface where its water moves into the box, the
//   volume that crossed it (u dt dx^2) as particles just inside it, at the sea's velocity; going out, particles leave
//   through the side. So what comes in is the sea's own flux, and the zone's level pull only corrects (a tenth or so of the
//   water through the sides, measured).
// - above the sea's surface: a sea side lets the region's water out at its own speed (water standing higher than the sea
//   there, run up a rock or thrown up, leaves as it would into the sea; as a wall the side held it and it heaped up along it).
// Inside the band the region's own motion fades out, so what it sends back toward the sides (a reflection off the cliff) is
// absorbed instead of coming back in. With the floor at sea too, a box standing in deep water moves with the sea's whole
// column (as a wall, the floor held the slab's water from rising and falling with the waves, and the slab's level ran up to
// 0.7 of the waves' height off the sea's; with it at sea, 0.07, measured).
//
// coupleOcean(renderer, liquid, sea, { level (the sea's mean level, world m), band (m), rate (1/s at the side), sides (those
//   at sea: any of 'x0', 'x1', 'z0', 'z1', 'y0'; default the four walls), time (s, the sea's clock at the liquid's time 0),
//   tolerance (density share left alone either side of the target, 0.06), shape (opt-in: the band's weight exponent; left
//   out 3.5, Jacobsen's; 2 spreads the pull through the band) })
//   sea: anything with tsl.height(xz, t) (over its mean level) and tsl.velocity(p, t) (p.y from its mean level): an ocean
//   (createOcean), openSea(ocean, ...) below, regularWaves(...) below, or a page's own water.
// -> { fillToSea(), U, band, sides, flux() (async: m^3 added and taken away by the band, and gone through the open sides,
//      since the start), heightAt(x, z, t)? (when the sea has one: the sea's world height, for checks) }
//
// And wave sources for it:
// - openSea(ocean, { depth (m, the water's depth where the region is), anchor: [x, z], breaking (largest Hs / depth, 0.6) }):
//   the open sea's own waves brought to a region in water of that depth (a sheltered cove's pier end, a reef's edge): each
//   wave keeps its frequency and direction, takes the wavelength of that depth (w^2 = g k tanh k d) and the height linear
//   shoaling gives it (energy flux kept: H / H0 = sqrt(cg0 / cg)), with the sea's phase at the anchor; the whole set no
//   higher than depth-limited breaking allows. The cove's own shallow water can carry the sets in at a quarter of their
//   height; a region fed this way gets them as they come off the open sea.
// - regularWaves({ height, period, depth, heading, phase }): one wave, linear theory (for tests and wave tanks).
// Both are linear (Airy) waves, evaluated on the CPU (heightAt, velocityAt) and in TSL.
import * as THREE from 'three/webgpu';
import { Fn, If, Loop, float, int, vec2, vec3, uniform, uniformArray, instancedArray, instanceIndex, clamp, min, max, select, hash, floor, exp, sin, cos, atomicAdd, atomicLoad } from 'three/tsl';
import { wavenumber } from './ocean.js';

const G = 9.81;

// ---- wave sources
// a sum of linear waves: components [{ kx, kz, w, phase, a }] (phase at the anchor), in water `depth` deep (Infinity: deep)
function airy(components, { depth = Infinity, anchor = [0, 0] } = {}) {
  const N = Math.max(1, components.length), d = depth, deep = !Number.isFinite(d);
  const A = uniformArray(Array.from({ length: N }, () => new THREE.Vector4()), 'vec4'), B = uniformArray(Array.from({ length: N }, () => new THREE.Vector4()), 'vec4');
  const anchorU = uniform(new THREE.Vector2(...anchor)), scaleU = uniform(1);
  const write = () => components.forEach((c, i) => { const k = Math.hypot(c.kx, c.kz) || 1e-6; A.array[i].set(c.kx, c.kz, c.w, c.phase); B.array[i].set(c.a, c.kx / k, c.kz / k, k); });
  write();
  // depth profiles, written so they never overflow: cosh k (z + d) / sinh k d = e^{kz} (1 + e^{-2k(z+d)}) / (1 - e^{-2kd})
  const prof = (k, z) => {
    if (deep) { const e = Math.exp(k * z); return [e, e]; }
    const e = Math.exp(k * z), b = Math.exp(-2 * k * (z + d)), q = 1 - Math.exp(-2 * k * d);
    return [e * (1 + b) / q, e * (1 - b) / q];
  };
  const theta = (c, x, z, t) => c.kx * (x - anchor[0]) + c.kz * (z - anchor[1]) - c.w * t + c.phase;
  const heightAt = (x, z, t) => { let h = 0; for (const c of components) h += c.a * Math.cos(theta(c, x, z, t)); return h * scaleU.value; };
  const velocityAt = (x, y, z, t) => {
    const eta = heightAt(x, z, t), zz = Math.max(Math.min(0, y - eta), deep ? -1e9 : -d);
    let u = 0, v = 0, w = 0;
    for (const c of components) {
      const k = Math.hypot(c.kx, c.kz), th = theta(c, x, z, t), [fh, fv] = prof(k, zz), amp = c.a * c.w * scaleU.value;
      u += fh * amp * (c.kx / k) * Math.cos(th); w += fh * amp * (c.kz / k) * Math.cos(th); v += fv * amp * Math.sin(th);
    }
    return [u, v, w];
  };
  const th = (a4, xz, t) => a4.x.mul(xz.x.sub(anchorU.x)).add(a4.y.mul(xz.y.sub(anchorU.y))).sub(a4.z.mul(t)).add(a4.w);
  const height = Fn(([xz, t]) => {
    const h = float(0).toVar();
    Loop(N, ({ i }) => { const a4 = A.element(i), b4 = B.element(i); h.addAssign(b4.x.mul(cos(th(a4, xz, t)))); });
    return h.mul(scaleU);
  });
  const velocity = Fn(([p, t]) => {
    const xz = vec2(p.x, p.z), eta = height(xz, t), zz = min(p.y.sub(eta), 0).max(deep ? -1e4 : -d).toVar();
    const v = vec3(0).toVar();
    Loop(N, ({ i }) => {
      const a4 = A.element(i), b4 = B.element(i), k = b4.w, ph = th(a4, xz, t), amp = a4.z.mul(b4.x).mul(scaleU), e = exp(k.mul(zz));
      if (deep) v.addAssign(vec3(e.mul(b4.y).mul(cos(ph)), e.mul(sin(ph)), e.mul(b4.z).mul(cos(ph))).mul(amp));
      else {
        const b = exp(k.mul(zz.add(d)).mul(-2)), q = float(1).sub(exp(k.mul(-2 * d))), fh = e.mul(b.add(1)).div(q), fv = e.mul(float(1).sub(b)).div(q);
        v.addAssign(vec3(fh.mul(b4.y).mul(cos(ph)), fv.mul(sin(ph)), fh.mul(b4.z).mul(cos(ph))).mul(amp));
      }
    });
    return v;
  });
  const Hs = () => 4 * Math.sqrt(components.reduce((s, c) => s + c.a * c.a / 2, 0)) * scaleU.value;
  return { components, depth: d, anchor, heightAt, velocityAt, get Hs() { return Hs(); }, tsl: { height, velocity, uniforms: { A, B, anchor: anchorU, scale: scaleU } }, update: write };
}

// group velocity at depth d (Infinity: deep)
const groupVelocity = (w, k, d) => (!Number.isFinite(d) || k * d > 20 ? w / k / 2 : (w / k) * 0.5 * (1 + 2 * k * d / Math.sinh(2 * k * d)));

export function regularWaves({ height, period, depth = Infinity, heading = 0, phase = 0, gravity = G }) {
  const w = 2 * Math.PI / period, k = wavenumber(w, depth, gravity);
  const src = airy([{ kx: k * Math.cos(heading), kz: k * Math.sin(heading), w, phase, a: height / 2 }], { depth });
  return Object.assign(src, { k, w, wavelength: 2 * Math.PI / k, height, period });
}

export function openSea(ocean, { depth, anchor = [0, 0], breaking = 0.6, gravity = G } = {}) {
  if (!(depth > 0)) throw new Error('openSea: give the depth (m) of the water where the region is');
  const d0 = ocean.depth ?? Infinity;
  const comps = ocean.waves.map(v => {
    const k = wavenumber(v.w, depth, gravity), ks = Math.sqrt(groupVelocity(v.w, v.k, d0) / groupVelocity(v.w, k, depth));
    // (the sea's phase at the anchor, so the region's sets arrive when the open sea's do there)
    return { kx: k * v.dir[0], kz: k * v.dir[1], w: v.w, phase: v.kx * anchor[0] + v.kz * anchor[1] + v.phase, a: v.a * ks, ks };
  });
  const src = airy(comps, { depth, anchor });
  // depth-limited: no higher than `breaking` times the depth (Hs; a saturated surf zone's ratio is 0.4 to 0.6)
  const limit = () => { const hs = src.Hs / src.tsl.uniforms.scale.value; src.tsl.uniforms.scale.value = hs > breaking * depth ? breaking * depth / hs : 1; };
  limit();
  return Object.assign(src, {
    // the open sea's amplitudes changed (setWind, setSwell, setScale): bring them over again
    refresh() { comps.forEach((c, i) => { c.a = ocean.waves[i].a * c.ks; }); src.update(); src.tsl.uniforms.scale.value = 1; limit(); },
    shoaling: comps.map(c => c.ks),
  });
}

// ---- the coupling
const SIDES = ['x0', 'x1', 'z0', 'z1', 'y0'];

export function coupleOcean(renderer, liquid, sea, o = {}) {
  const { NX, NY, NZ, dx } = liquid, FD = liquid.faceLayout.FD, FO = liquid.faceLayout.FO;
  const sides = o.sides ?? ['x0', 'x1', 'z0', 'z1'];
  for (const s of sides) {
    if (!SIDES.includes(s)) throw new Error(`coupleOcean: '${s}' is not a side (${SIDES.join(', ')})`);
    if (liquid.sides && liquid.sides[s] !== 'flow') throw new Error(`coupleOcean: side ${s} is at sea, so the liquid needs sides.${s} = 'flow' (it is '${liquid.sides[s]}')`);
  }
  const band = o.band ?? Math.max(4 * dx, 0.2 * Math.min(NX, NZ) * dx), floorBand = Math.min(o.floorBand ?? band, 0.35 * NY * dx);
  const U = { level: uniform(o.level ?? 0), rate: uniform(o.rate ?? 8), t0: uniform(o.time ?? 0), seed: uniform(0), tol: uniform(o.tolerance ?? 0.06) };
  // (the box from the liquid's origin uniform: a region at sea can be moved with relocate)
  const org = liquid.U.origin, boxTop = org.add(vec3(NX * dx, NY * dx, NZ * dx));
  const T = liquid.tsl, gF = liquid.buffers.faces, cells = liquid.buffers.cells, pPos = liquid.buffers.pos, PPC = liquid.perCell;
  const t = () => liquid.U.time.add(U.t0);
  const acc = instancedArray(new Int32Array(4), 'int').toAtomic();   // particles added, taken away by the band
  // the zone's weight at a world point: 1 at a sea side, easing to 0 `band` metres in (Jacobsen's exponential shape: most of
  // the pull near the side, the inner zone gentle so it absorbs rather than reflects). o.shape (opt-in; left out: 3.5, as
  // before): its exponent; lower spreads the pull through the band (2: a sixth of it at mid-band where 3.5 gives a twentieth),
  // so a steep wave is handed over across the band rather than at the side, where its faces take the sea's velocity
  const shapeExp = o.shape ?? 3.5;
  if (!(shapeExp > 0)) throw new Error(`coupleOcean: shape must be a positive exponent (it is ${o.shape})`);
  const shape = s => exp(s.pow(shapeExp)).sub(1).div(Math.E - 1);
  const weight = p => {
    let w = float(0);
    const d = { x0: p.x.sub(org.x), x1: boxTop.x.sub(p.x), z0: p.z.sub(org.z), z1: boxTop.z.sub(p.z), y0: p.y.sub(org.y) };
    for (const s of sides) w = max(w, shape(clamp(float(1).sub(d[s].div(s === 'y0' ? floorBand : band)), 0, 1)));
    return w;
  };
  const seaAt = p => U.level.add(sea.tsl.height(p.xz, t()));
  const seaVel = p => sea.tsl.velocity(vec3(p.x, p.y.sub(U.level), p.z), t());
  // the density the particles read in a cell whose water stands s cells above its centre (s = (eta - y) / dx): their
  // trilinear weight summed over a column filled to that height, 1 deep down, 0.875 in the top full cell, 0.5 where the
  // surface crosses its centre, 0.125 a half-cell above
  const target = s => select(s.lessThanEqual(-1), float(0), select(s.lessThanEqual(0), s.add(1).pow(2).mul(0.5), select(s.lessThan(1), float(1).sub(float(1).sub(s).pow(2).mul(0.5)), float(1))));

  // faces in the zone: toward the sea's velocity (below its surface); a sea side's own faces take it outright. Above the sea's
  // surface a sea side's own faces let the region's water out at its own speed (the face takes the outward part of the next
  // face in): water standing higher than the sea there (a run-up, a splash, water running off a rock the side cuts through, a
  // crest the region's own reflection has raised) leaves as it would into the sea, where as a wall the side held it, and it
  // heaped up along the side as a ridge. Faces against a solid (rock inside the zone) are left as the solid sets them: drawn
  // toward the sea's velocity, the rock pumped water in and out of itself.
  const OFF = [[0, 0.5, 0.5], [0.5, 0, 0.5], [0.5, 0.5, 0]];
  const relax = (c, edgesAbove) => Fn(() => {
    const id = int(instanceIndex), A = FD[c][0], B = FD[c][1], k = id.div(A * B), r = id.sub(k.mul(A * B)), j = r.div(A), i = r.mod(A);
    const p = vec3(float(i).add(OFF[c][0]), float(j).add(OFF[c][1]), float(k).add(OFF[c][2])).mul(dx).add(org).toVar();
    const w = weight(p).toVar();
    const ijk = [i, j, k], ax = 'xyz'[c], below = ijk.map((q, a) => (a === c ? q.sub(1) : q));
    const solidBy = cells.element(T.cl(...below)).y.equal(2).or(cells.element(T.cl(...ijk)).y.equal(2));
    let edge0 = null, edge1 = null;
    if (sides.includes(`${ax}0`)) edge0 = ijk[c].equal(0);
    if (sides.includes(`${ax}1`)) edge1 = ijk[c].equal(FD[c][c] - 1);
    const edge = edge0 && edge1 ? edge0.or(edge1) : edge0 ?? edge1;
    If(w.greaterThan(0).and(solidBy.not()), () => {
      const e = gF.element(id.add(FO[c])), eta = seaAt(p);
      if (!edgesAbove) {
        If(p.y.lessThan(eta), () => {
          const v = seaVel(p), tv = c === 0 ? v.x : c === 1 ? v.y : v.z;
          const kk = clamp(w.mul(U.rate).mul(liquid.U.dt), 0, 1);
          e.x.assign(e.x.add(tv.sub(e.x).mul(edge ? select(edge, float(1), kk) : kk)));
        });
      } else if (edge) {
        If(p.y.greaterThanEqual(eta), () => {
          const stride = c === 0 ? 1 : c === 1 ? A : A * B;
          if (edge0) If(edge0, () => { e.x.assign(min(gF.element(id.add(FO[c] + stride)).x, 0)); });
          if (edge1) If(edge1, () => { e.x.assign(max(gF.element(id.add(FO[c] - stride)).x, 0)); });
        });
      }
    });
  })().compute(FD[c][0] * FD[c][1] * FD[c][2]);
  // (the side faces above the sea read the face next to them: in a pass of their own, after that face is drawn, or which
  // value they read would depend on the order the GPU ran the faces in, and the run would differ from one time to the next)
  const relaxPasses = () => [...[0, 1, 2].map(c => relax(c, false)), ...[0, 1, 2].map(c => relax(c, true))];
  // (how hard the level is drawn per substep: the zone's weight times the rate, a little faster than the velocity)
  const pull = w => clamp(w.mul(U.rate).mul(liquid.U.dt).mul(2), 0, 1);
  // particles in a cell over its target go, each with the chance that brings the cell to it (drawn by the particle's id, not
  // its slot: the slots come off the free list in whatever order the GPU ran the passes that freed and took them)
  const trim = Fn(() => {
    const P = pPos.element(instanceIndex);
    If(P.w.greaterThan(0.5), () => {
      const p = P.xyz.toVar(), w = weight(p).toVar();
      If(w.greaterThan(0), () => {
        const c = T.cl(int(floor(p.x.sub(org.x).div(dx))), int(floor(p.y.sub(org.y).div(dx))), int(floor(p.z.sub(org.z).div(dx)))).toVar();
        const yc = org.y.add(float(c.div(NX).mod(NY)).add(0.5).mul(dx)), den = cells.element(c).x, want = target(seaAt(p).sub(yc).div(dx));
        If(den.greaterThan(want.add(U.tol)), () => {
          If(hash(T.particleId(instanceIndex).mul(0.61).add(U.seed)).lessThan(den.sub(want).div(max(den, 0.05)).mul(pull(w))), () => { T.kill(int(instanceIndex)); atomicAdd(acc.element(1), int(1)); });
        });
      });
    });
  })().compute(liquid.NP);
  // cells under their target get particles at the sea's velocity (below the sea's surface)
  const top = Fn(() => {
    const id = int(instanceIndex), k = id.div(NX * NY), r = id.sub(k.mul(NX * NY)), j = r.div(NX), i = r.mod(NX);
    const p = T.cellCentre(i, j, k).toVar(), w = weight(p).toVar(), info = cells.element(id);
    If(w.greaterThan(0).and(info.y.notEqual(2)), () => {
      const eta = seaAt(p).toVar(), want = target(eta.sub(p.y).div(dx)), short = want.sub(info.x);
      If(short.greaterThan(U.tol), () => {
        const n = int(floor(short.mul(PPC).mul(pull(w)).add(hash(float(id).mul(0.37).add(U.seed))))).toVar();
        const v = seaVel(p).toVar(), lo = p.y.sub(dx * 0.5), hi = min(p.y.add(dx * 0.5), eta).max(lo);
        for (let q = 0; q < PPC; q++) {
          If(int(q).lessThan(n), () => {
            const rx = hash(float(id).mul(1.3).add(q * 3.1).add(U.seed)), ry = hash(float(id).mul(2.1).add(q * 5.7).add(U.seed)), rz = hash(float(id).mul(0.7).add(q * 1.9).add(U.seed));
            const s = T.takeSlot();
            If(s.ok, () => { T.write(s.slot, vec3(p.x.add(rx.sub(0.5).mul(dx)), lo.add(ry.mul(hi.sub(lo))), p.z.add(rz.sub(0.5).mul(dx))), v); atomicAdd(acc.element(0), int(1)); });
          });
        }
      });
    });
  })().compute(NX * NY * NZ);
  // the sea coming in: through each face of a sea side, below the sea's surface, where the sea's water moves into the box,
  // the volume that crossed it this substep (u dt dx^2, the face's wet share of it), paid in particles in the strip just
  // inside it, at the sea's velocity; the fraction of a particle carried to the next substep. (Going out, the particles
  // simply leave through the side.) So the water brought in is the sea's own flux, not a correction after the fact.
  const inflow = sides.map(sd => {
    const a = 'xyz'.indexOf(sd[0]), hi = sd[1] === '1', [b, c] = [0, 1, 2].filter(q => q !== a), NB = [NX, NY, NZ][b], NCc = [NX, NY, NZ][c], n = NB * NCc;
    const carry = instancedArray(n, 'float');
    const pass = Fn(() => {
      const id = int(instanceIndex), ib = id.mod(NB), ic = id.div(NB);
      const ijk = [null, null, null]; ijk[a] = int(hi ? [NX, NY, NZ][a] - 1 : 0); ijk[b] = ib; ijk[c] = ic;
      const cc = T.cellCentre(ijk[0], ijk[1], ijk[2]).toVar(), off = vec3(a === 0 ? 1 : 0, a === 1 ? 1 : 0, a === 2 ? 1 : 0).mul(hi ? dx * 0.5 : -dx * 0.5);
      const f = cc.add(off).toVar(), eta = seaAt(f).toVar();
      const wet = a === 1 ? float(1) : clamp(eta.sub(f.y.sub(dx * 0.5)).div(dx), 0, 1);
      If(wet.greaterThan(0).and(cells.element(T.cid(ijk[0], ijk[1], ijk[2])).y.notEqual(2)), () => {
        const v = seaVel(f).toVar(), un = (a === 0 ? v.x : a === 1 ? v.y : v.z), into = hi ? un.negate() : un;
        If(into.greaterThan(0), () => {
          const q = carry.element(id), add = into.mul(liquid.U.dt).mul(dx * dx).mul(wet).div(liquid.Vp).add(q).toVar(), m = int(floor(add)).toVar();
          q.assign(add.sub(float(m)));
          const depthIn = min(into.mul(liquid.U.dt), dx);
          Loop(min(m, 16), ({ i: qq }) => {
            const r1 = hash(float(id).mul(1.7).add(float(qq).mul(3.3)).add(U.seed)), r2 = hash(float(id).mul(2.9).add(float(qq).mul(1.1)).add(U.seed.mul(1.3))), r3 = hash(float(id).mul(0.3).add(float(qq).mul(7.7)).add(U.seed.mul(0.7)));
            const pp = [null, null, null], fv = [f.x, f.y, f.z];
            pp[a] = hi ? fv[a].sub(r1.mul(depthIn)) : fv[a].add(r1.mul(depthIn));
            pp[b] = fv[b].add(r2.sub(0.5).mul(dx));
            pp[c] = fv[c].add(r3.sub(0.5).mul(dx));
            // (on the vertical sides, only below the sea's surface)
            const P3 = vec3(pp[0], pp[1], pp[2]).toVar();
            if (a !== 1) P3.y.assign(min(P3.y, eta.sub(0.02 * dx)));
            const sl = T.takeSlot();
            If(sl.ok, () => { T.write(sl.slot, P3, v); atomicAdd(acc.element(2), int(1)); });
          });
        });
      });
    })().compute(n);
    return pass;
  });
  // before the projection (so the pressure feels the sea at the sides) and after it (so the zone holds the sea's motion, as a
  // wave tank's relaxation zone does)
  liquid.hooks.afterForces.push(...relaxPasses());
  liquid.hooks.afterProject.push(...relaxPasses());
  // (the free list's top back to 0 after the inflow and again after top: a pass that takes slots runs it below 0 when the list
  // runs out, and a particle trim removed while it was below 0 would be written outside the list, its slot lost for good)
  liquid.hooks.afterMove.push(...inflow, liquid.passes.fixTop, trim, top, liquid.passes.fixTop);
  let seed = 0;
  liquid.hooks.substep.push(() => { U.seed.value = (seed = (seed + 1) % 10007) * 0.137; });
  const read = async b => { try { return new Int32Array(await renderer.getArrayBufferAsync(b.value)); } catch { return Int32Array.from(b.value.array); } };
  return {
    U, band, sides,
    runState: { get: () => ({ seed }), set(v) { seed = v.seed; } },   // (for daedala/solvers/run-state)
    // fill the box with water up to the sea's mean level (the zone brings it to the waves within a period or so)
    // (in slabs along z, each within what one fill may place: a big box at sea is more than a million points)
    fillToSea() {
      const o3 = liquid.origin, top = Math.min(o3[1] + NY * dx, U.level.value), sp = liquid.spacing ?? dx / 2;
      const per = Math.round((NX * dx) / sp) * Math.max(1, Math.round((top - o3[1]) / sp)), rows = Math.max(1, Math.floor((1 << 20) / Math.max(per, 1)));
      const nz = Math.round((NZ * dx) / sp);
      for (let k = 0; k < nz; k += rows) liquid.fill({ min: [o3[0], o3[1], o3[2] + k * sp], max: [o3[0] + NX * dx, top, o3[2] + Math.min(nz, k + rows) * sp] });
    },
    // volumes (m^3) since the start: brought in by the zone, taken away by it, and gone through the open sides; and the
    // particles they are (counts) and the particles alive, read at the same moment (for fluxBetween)
    async flux() {
      const [a, st] = await Promise.all([read(acc), liquid.stats()]);
      return { inflow: a[2] * liquid.Vp, added: a[0] * liquid.Vp, removed: a[1] * liquid.Vp, left: st.left * liquid.Vp, counts: { inflow: a[2], added: a[0], removed: a[1], left: st.left }, alive: st.alive };
    },
    ...(sea.heightAt ? { heightAt: (x, z, tt) => U.level.value + sea.heightAt(x, z, tt + U.t0.value) } : {}),
    zone: { weight, target },
  };
}

// The volumes between two of a region's flux() readings, f0 then f1 (m^3, each particle Vp): brought in, added and taken away
// by the zone, gone through the open sides; net (in less out) and gained (what the region holds more). Each is a whole number
// of particles times Vp, worked out from the counts, so a region that lost or made no particle but through these has net and
// gained the very same number, and imbalance (net less gained, in particles) 0. (Summed as differences of volumes, two
// equal counts could differ in the last bits, and a check that rounds them, to four places, could tell them apart: 80
// particles of 0.15 m cells are 0.03375 m^3, on the rounding's edge, and came out 0.0338 against 0.0337.)
export function fluxBetween(f0, f1, Vp) {
  const d = k => f1.counts[k] - f0.counts[k], netN = d('inflow') + d('added') - d('removed') - d('left'), gainedN = f1.alive - f0.alive;
  return { inflow: d('inflow') * Vp, added: d('added') * Vp, removed: d('removed') * Vp, left: d('left') * Vp, net: netN * Vp, gained: gainedN * Vp, imbalance: netN - gainedN };
}

// the start of the stretch of sea, `window` seconds long, that runs highest at (x, z) within the first `span` seconds of a
// wave source's clock (the mean square of its height over the stretch): where to start a run, or a recording for a tour, so
// that it has the big sets in it. (At most BIGGEST_SAMPLES samples of the sea's height, refused before any is allocated: a day
// and an hour of the sea's clock at the quarter second is 360 000.)
export const BIGGEST_SAMPLES = 1 << 22;
export function biggestSets(sea, x, z, { span = 600, window = 20, step = 0.25 } = {}) {
  const n = Math.ceil((span + window) / step);
  if (!(span >= 0 && window >= 0 && step > 0 && n <= BIGGEST_SAMPLES)) throw new Error(`biggestSets: span ${span} s and window ${window} s at a step of ${step} s are ${n} samples; at most ${BIGGEST_SAMPLES}, span and window from 0 s, the step above 0`);
  if (n < 1) return 0;
  const h2 = new Float64Array(n);
  for (let i = 0; i < n; i++) h2[i] = sea.heightAt(x, z, i * step) ** 2;
  const w = Math.max(1, Math.round(window / step));
  let run = 0; for (let i = 0; i < w; i++) run += h2[i];
  let best = run, at = 0;
  for (let i = w; i < n; i++) { run += h2[i] - h2[i - w]; if (run > best) { best = run; at = i - w + 1; } }
  return at * step;
}
