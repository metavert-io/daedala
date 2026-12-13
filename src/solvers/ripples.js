// Ripples on water, on the GPU: a damped wave equation over a grid of cells (heights and vertical velocities), for a pond,
// a pool under a waterfall, a basin. Things touch it in three ways: pokes from the page (a hand, a fish, a leaf landing:
// a point, a radius, an amount), hits counted from any compute pass (drops landing, counted with atomics into the cells and
// turned into dents each step), and rain (drops at random, at a rate per square metre). The water's volume is kept exactly:
// every poke, hit and raindrop pushes water aside (what goes down in the middle comes up round it), and the walls (cells
// that are not water) reflect the waves. Foam, optionally, is made where things land, carried by a flow (a TSL function or a
// velocity per cell) and fades; bubbles driven under the surface spread and fade more slowly. Lookups for a water material:
// heightAt, slopeAt, normalAt, foamAt, bubblesAt, insideAt (all TSL of a world point).
//
// createRipples(renderer, {
//   nx, nz, dx (m), origin: [x, z] (the grid's corner in the world), axes: [[ax, az], [bx, bz]] (the grid's directions in the
//   ground plane, default x and z; a pool in a waterfall's own frame: [[dx, dz], [-dz, dx]]),
//   mask: one value per cell, 1 water, 0 not (a wall the waves reflect from); default all water,
//   level: the water's rest height (world y, for positions only; default 0),
//   speed: 0.5 (m/s: how fast the rings spread; short waves on a grid run a little slower, see pitfalls),
//   life: 4 (s: the waves' height falls by e every life seconds),
//   dent: 0.0004 (m: how far one unit of hit pushes the water down), jitter: 0.6 (0..1: how much each hit's dent varies),
//   foam: { life: 1 (s), make: 0.014 (per unit of hit: foam += hits * make * (1 - foam)), flow: (p) => TSL vec2 (m/s, world
//          x and z at world point p) or velocity: Float32Array (2 per cell, world x and z, m/s),
//          bubbles: { make: 0.0035, life: 1.3, spread: 0.2 (share mixed with the neighbours each step) } }
// })
// -> { poke(x, z, amount, radius), hit(p, amount), step(dt), heightAt(p), slopeAt(p), normalAt(p), foamAt(p), bubblesAt(p),
//      insideAt(p), U: { rain (drops per m^2 per s), rainDent (m), dent, jitter, speed, life }, buffers: { h, v, foam },
//      readback(), inWater(x, z), cellOf(x, z) }
// Cell (i, j) is index j * nx + i and its centre is origin + axes[0] * (i + 0.5) dx + axes[1] * (j + 0.5) dx.
// Pitfalls: rings from pokes narrower than about four cells run slower than `speed` (the grid's dispersion: 8 % slower at
// three cells across, 1 % at six); step() takes substeps so that a wave crosses at most half a cell each (any dt is stable);
// the height is relative to the rest level (draw at level + heightAt(p)); hits and rain are taken up once a step.
import * as THREE from 'three/webgpu';
import {
  Fn, If, Loop, float, int, uint, vec2, vec3, vec4, instancedArray, instanceIndex, uniform, uniformArray, clamp, floor, max, min, exp,
  dot, mix, hash, smoothstep, normalize, atomicAdd, atomicLoad, atomicStore, select,
} from 'three/tsl';

const FIX = 256, NP = 8;   // hits in fixed point; pokes taken per step

export function createRipples(renderer, o) {
  const NX = o.nx, NZ = o.nz, N = NX * NZ, dx = o.dx;
  if (!(NX > 1 && NZ > 1 && dx > 0)) throw new Error('createRipples: needs nx, nz > 1 and dx > 0');
  const norm = v => { const l = Math.hypot(...v) || 1; return v.map(q => q / l); };
  const ax = (o.axes ?? [[1, 0], [0, 1]]).map(norm), org = o.origin ?? [0, 0], LEVEL = o.level ?? 0;
  // the water cells, and how many water neighbours each has (pushed-aside water is shared among them)
  const wet = new Uint8Array(N);
  for (let i = 0; i < N; i++) wet[i] = o.mask ? (o.mask[i] > 0.5 ? 1 : 0) : 1;
  const degData = new Float32Array(N);
  for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
    const c = j * NX + i; if (!wet[c]) continue;
    degData[c] = (i > 0 && wet[c - 1]) + (i < NX - 1 && wet[c + 1]) + (j > 0 && wet[c - NX]) + (j < NZ - 1 && wet[c + NX]);
  }
  const deg = instancedArray(degData, 'float').toReadOnly();      // 0: not water (or water with no water round it)
  const isWet = instancedArray(Float32Array.from(wet), 'float').toReadOnly();
  const H = instancedArray(new Float32Array(N), 'float'), V = instancedArray(new Float32Array(N), 'float');
  const HIT = instancedArray(new Uint32Array(N), 'uint').toAtomic(), IMP = instancedArray(new Float32Array(N), 'float');
  const U = {
    dt: uniform(1 / 60), sub: uniform(1 / 240), speed: uniform(o.speed ?? 0.5), damp: uniform(1), life: o.life ?? 4,
    dent: uniform(o.dent ?? 0.0004), jitter: uniform(o.jitter ?? 0.6), rain: uniform(0), rainDent: uniform(0.004), frame: uniform(0, 'uint'),
    foamLife: uniform(o.foam?.life ?? 1), foamMake: uniform(o.foam?.make ?? 0.014),
    bubMake: uniform(o.foam?.bubbles?.make ?? 0.0035), bubLife: uniform(o.foam?.bubbles?.life ?? 1.3), bubSpread: uniform(o.foam?.bubbles?.spread ?? 0.2),
  };
  const pokes = uniformArray(Array.from({ length: NP }, () => new THREE.Vector4(0, 0, 0, 1)));      // x, z, amount, radius
  const pokeRing = uniformArray(new Array(NP).fill(0), 'float');                                      // the share of the ring that keeps the volume
  const ix = i => i.mod(NX), iz = i => i.div(NX);
  const at = (x, z) => clamp(z, 0, NZ - 1).mul(NX).add(clamp(x, 0, NX - 1));
  const centre = (x, z) => vec2(org[0], org[1]).add(vec2(...ax[0]).mul(float(x).add(0.5).mul(dx))).add(vec2(...ax[1]).mul(float(z).add(0.5).mul(dx)));
  const rnd = (c, k) => hash(uint(c).add(U.frame.mul(uint(65537))).add(uint(k * 7919 + 13)));

  // 1. take the hits up (fixed point -> metres of dent) and clear them
  const take = Fn(() => {
    const i = int(instanceIndex), n = float(atomicLoad(HIT.element(i))).div(FIX);
    atomicStore(HIT.element(i), uint(0));
    IMP.element(i).assign(n);
  })().compute(N);
  // 2. dents (hits and rain) and pokes, each keeping the volume: a cell pushed down by s shares s among its water neighbours
  const struck = c => select(rnd(c, 3).lessThan(U.rain.mul(dx * dx).mul(U.dt)), float(1), float(0));
  const sOf = c => IMP.element(c).mul(U.dent).mul(float(1).sub(U.jitter.mul(rnd(c, 1)).mul(2))).add(struck(c).mul(U.rainDent));
  const dents = Fn(() => {
    const i = int(instanceIndex), x = ix(i), z = iz(i);
    If(deg.element(i).greaterThan(0.5), () => {
      const d = sOf(i).negate().toVar();
      const nb = (X, Z, ok) => { If(ok, () => { const j = at(X, Z), dj = deg.element(j); If(dj.greaterThan(0.5), () => { d.addAssign(sOf(j).div(dj)); }); }); };
      nb(x.sub(1), z, x.greaterThan(0)); nb(x.add(1), z, x.lessThan(NX - 1)); nb(x, z.sub(1), z.greaterThan(0)); nb(x, z.add(1), z.lessThan(NZ - 1));
      // pokes: a bump in the middle and the ring it is taken from (cut where the ring has faded, as the volume was counted)
      const p = centre(x, z);
      Loop(NP, ({ i: k }) => {
        const pk = pokes.element(k), r = max(pk.w, 1e-4), q = p.sub(pk.xy), d2 = dot(q, q).div(r.mul(r));
        If(pk.z.notEqual(0.0).and(d2.lessThan(36.0)), () => { d.addAssign(pk.z.mul(exp(d2.negate()).sub(pokeRing.element(k).mul(exp(d2.mul(-0.25)))))); });
      });
      H.element(i).addAssign(d);
    });
  })().compute(N);
  // 3. the wave equation, symplectic Euler: velocities from the heights (walls reflect), then heights from the velocities
  const accel = Fn(() => {
    const i = int(instanceIndex), x = ix(i), z = iz(i), h = H.element(i);
    If(deg.element(i).greaterThan(0.5), () => {
      const lap = float(0).toVar();
      const nb = (X, Z, ok) => { If(ok, () => { const j = at(X, Z); lap.addAssign(H.element(j).sub(h).mul(isWet.element(j))); }); };
      nb(x.sub(1), z, x.greaterThan(0)); nb(x.add(1), z, x.lessThan(NX - 1)); nb(x, z.sub(1), z.greaterThan(0)); nb(x, z.add(1), z.lessThan(NZ - 1));
      V.element(i).assign(V.element(i).add(lap.mul(U.speed.mul(U.speed).div(dx * dx)).mul(U.sub)).mul(U.damp));
    });
  })().compute(N);
  const move = Fn(() => { const i = int(instanceIndex); H.element(i).addAssign(V.element(i).mul(U.sub).mul(isWet.element(i))); })().compute(N);

  // 4. foam: carried by the flow (looked up where it came from), made by hits, fading; bubbles spread and fade more slowly
  const FOAM = !!o.foam, F = FOAM ? [instancedArray(new Float32Array(N * 2), 'vec2'), instancedArray(new Float32Array(N * 2), 'vec2')] : null;
  const velBuf = FOAM && o.foam.velocity ? instancedArray(Float32Array.from(o.foam.velocity), 'vec2').toReadOnly() : null;
  const bil2 = (buf, g) => { const fx = floor(g.x), fz = floor(g.y), tx = g.x.sub(fx), tz = g.y.sub(fz), X = int(fx), Z = int(fz);
    return mix(mix(buf.element(at(X, Z)), buf.element(at(X.add(1), Z)), tx), mix(buf.element(at(X, Z.add(1))), buf.element(at(X.add(1), Z.add(1))), tx), tz); };
  const toGridV = v => vec2(dot(v, vec2(...ax[0])), dot(v, vec2(...ax[1])));
  const foamPass = FOAM ? Fn(() => {
    const src = F[0], dst = F[1], i = int(instanceIndex), x = ix(i), z = iz(i);
    const vw = velBuf ? velBuf.element(i) : o.foam.flow ? o.foam.flow(vec3(centre(x, z).x, LEVEL, centre(x, z).y)) : vec2(0);
    const back = vec2(float(x), float(z)).sub(toGridV(vw).mul(U.dt.div(dx)));
    const fb = bil2(src, back), imp = IMP.element(i);
    const foam = clamp(fb.x.add(imp.mul(U.foamMake).mul(float(1).sub(fb.x))), 0.0, 1.0).mul(exp(U.dt.div(U.foamLife).negate()));
    const round = src.element(at(x.sub(1), z)).y.add(src.element(at(x.add(1), z)).y).add(src.element(at(x, z.sub(1))).y).add(src.element(at(x, z.add(1))).y).mul(0.25);
    const bub = clamp(mix(fb.y, round, U.bubSpread).add(imp.mul(U.bubMake).mul(float(1).sub(fb.y))), 0.0, 1.0).mul(exp(U.dt.div(U.bubLife).negate()));
    dst.element(i).assign(vec2(foam, bub).mul(isWet.element(i)));
  })().compute(N) : null;
  const foamCopy = FOAM ? Fn(() => { F[0].element(instanceIndex).assign(F[1].element(instanceIndex)); })().compute(N) : null;

  // ---- lookups (TSL, world points)
  const gridOf = p => { const q = p.xz.sub(vec2(...org)); return vec2(dot(q, vec2(...ax[0])), dot(q, vec2(...ax[1]))).div(dx).sub(0.5); };   // in cells, centres on integers
  const bil1 = (buf, g) => { const fx = floor(g.x), fz = floor(g.y), tx = g.x.sub(fx), tz = g.y.sub(fz), X = int(fx), Z = int(fz);
    return mix(mix(buf.element(at(X, Z)), buf.element(at(X.add(1), Z)), tx), mix(buf.element(at(X, Z.add(1))), buf.element(at(X.add(1), Z.add(1))), tx), tz); };
  /** 0..1: how far inside the grid (fading over its outer three cells), for blending the ripples into other water. */
  const insideAt = p => { const g = gridOf(p); return smoothstep(0.0, 3.0, g.x).mul(smoothstep(NX - 1, NX - 4, g.x)).mul(smoothstep(0.0, 3.0, g.y)).mul(smoothstep(NZ - 1, NZ - 4, g.y)); };
  const heightAt = p => bil1(H, gridOf(p));
  /** The surface's slope at p, world (dh/dx, dh/dz). */
  const slopeAt = p => {
    const g = gridOf(p), X = int(floor(g.x.add(0.5))), Z = int(floor(g.y.add(0.5)));
    const sa = H.element(at(X.add(1), Z)).sub(H.element(at(X.sub(1), Z))).div(2 * dx), sb = H.element(at(X, Z.add(1))).sub(H.element(at(X, Z.sub(1)))).div(2 * dx);
    return vec2(...ax[0]).mul(sa).add(vec2(...ax[1]).mul(sb));
  };
  const normalAt = p => { const s = slopeAt(p); return normalize(vec3(s.x.negate(), 1, s.y.negate())); };
  const foamAt = p => FOAM ? bil2(F[0], gridOf(p)).x : float(0);
  const bubblesAt = p => FOAM ? bil2(F[0], gridOf(p)).y : float(0);

  /** In a compute pass: something landed in the water at world point p (amount: 1 a unit of hit; dents and foam scale by it). */
  function hit(p, amount = 1) {
    const q = p.xz.sub(vec2(...org)), g = floor(vec2(dot(q, vec2(...ax[0])), dot(q, vec2(...ax[1]))).div(dx));
    If(g.x.greaterThanEqual(0).and(g.x.lessThan(NX)).and(g.y.greaterThanEqual(0)).and(g.y.lessThan(NZ)), () => {
      atomicAdd(HIT.element(int(g.y).mul(NX).add(int(g.x))), uint(float(amount).mul(FIX).add(0.5)));
    });
  }

  // ---- the CPU side: pokes (with the ring that keeps the volume, summed over the same water cells the GPU will touch)
  const toGrid = (x, z) => { const q = [x - org[0], z - org[1]]; return [(q[0] * ax[0][0] + q[1] * ax[0][1]) / dx - 0.5, (q[0] * ax[1][0] + q[1] * ax[1][1]) / dx - 0.5]; };
  const cellOf = (x, z) => { const [gx, gz] = toGrid(x, z), i = Math.round(gx), j = Math.round(gz); return i < 0 || j < 0 || i >= NX || j >= NZ ? -1 : j * NX + i; };
  const queue = [];
  /** A ripple at (x, z): amount (m, the bump's height; negative a dent), radius (m). Volume kept. Up to eight a step; more wait. */
  function poke(x, z, amount = 0.006, radius = 0.09) { if (queue.length < 64 && amount !== 0) queue.push([x, z, amount, Math.max(radius, dx * 0.5)]); }
  function ringOf(x, z, r) {
    const [gx, gz] = toGrid(x, z), w = Math.ceil(6 * r / dx) + 1; let s1 = 0, s2 = 0;
    for (let j = Math.max(0, Math.floor(gz) - w); j <= Math.min(NZ - 1, Math.ceil(gz) + w); j++) for (let i = Math.max(0, Math.floor(gx) - w); i <= Math.min(NX - 1, Math.ceil(gx) + w); i++) {
      const c = j * NX + i; if (!degData[c]) continue;
      const d2 = (((i - gx) * dx) ** 2 + ((j - gz) * dx) ** 2) / (r * r); if (d2 >= 36) continue;
      s1 += Math.fround(Math.exp(-d2)); s2 += Math.fround(Math.exp(-0.25 * d2));
    }
    return s2 > 0 ? s1 / s2 : 0;
  }
  let frame = 0;
  function step(dt) {
    if (!(dt > 0)) return;
    U.dt.value = dt; U.frame.value = frame = (frame + 1) % 65536;
    for (let k = 0; k < NP; k++) {
      const q = queue.shift();
      if (q) { pokes.array[k].set(q[0], q[1], q[2], q[3]); pokeRing.array[k] = ringOf(q[0], q[1], q[3]); }
      else { pokes.array[k].set(0, 0, 0, 1); pokeRing.array[k] = 0; }
    }
    // substeps for stability: c dt / dx at most 0.5 (the scheme's limit is 1 / sqrt 2)
    const n = Math.max(1, Math.ceil(U.speed.value * dt / (0.5 * dx)));
    U.sub.value = dt / n; U.damp.value = Math.exp(-2 * dt / n / U.life);      // velocities lose 2/life a second: heights fall by e every life
    const list = [take, dents];
    for (let s = 0; s < n; s++) list.push(accel, move);
    if (FOAM) list.push(foamPass, foamCopy);      // (copied back, so the lookups always read F[0])
    renderer.compute(list);
  }
  async function readback() {
    const get = async b => { try { return new Float32Array(await renderer.getArrayBufferAsync(b.value)); } catch { return null; } };
    const h = (await get(H)) ?? new Float32Array(N), v = (await get(V)) ?? new Float32Array(N), f = FOAM ? (await get(F[0])) ?? new Float32Array(N * 2) : null;
    const foam = f ? Float32Array.from({ length: N }, (_, i) => f[i * 2]) : null, bubbles = f ? Float32Array.from({ length: N }, (_, i) => f[i * 2 + 1]) : null;
    return { h, v, foam, bubbles };
  }
  return {
    poke, hit, step, heightAt, slopeAt, normalAt, foamAt, bubblesAt, insideAt, U, readback, cellOf,
    inWater: (x, z) => { const c = cellOf(x, z); return c >= 0 && wet[c] === 1; },
    buffers: { h: H, v: V, get foam() { return F?.[0] ?? null; }, impacts: HIT, wet: isWet }, nx: NX, nz: NZ, dx, origin: org, axes: ax, level: LEVEL,
  };
}
