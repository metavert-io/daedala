// A liquid region set into the surf zone: a 3D liquid box (createLiquid) standing where the waves of a shallow-water run
// (createSWE, with its surf zone) plunge, seeded from that run's water and driven at its sides by it, as liquid-ocean.js
// sets a region into the open sea. The shallow run carries the swell in over the reef (shoaling, refraction, the bores and
// the run-up); it is hydrostatic, so a wave there steepens into a bore but never overturns. The region solves the same water
// in 3D where it matters: the face goes vertical, the lip throws, the tube closes, the lip lands and the spit comes out.
//
// shallowSea(swe, { level, frame }): the shallow run's live water as a wave source for coupleOcean (liquid-ocean.js): the
// height of its surface over `level` and its velocity at any point of the region's frame, read from the run's own state on
// the GPU (bilinear between its cells' centres) whenever a pass asks, so the region follows the run as it steps. The run's
// velocity is the depth mean; under it the region gets the shallow-water column's own structure: the same horizontal
// velocity at every height, and the vertical velocity continuity gives it, w(y) = u . grad(bed) - (y - bed) div(u), from
// the flow along the bed to the surface's rise, -div(h u), at the top (div(u) taken over one and two cells either side,
// and w held to sqrt(g h): a bore's front, a jump within a cell in the run, would otherwise lift its column at tens of
// metres a second). A dry cell of the run (land, or the reef bared
// between waves) reads as a surface a metre under its ground: no water there.
//
// The frame: the region's box is axis-aligned in its own coordinates, which are the world's turned about the vertical by
// `yaw` (radians) about `pivot` ([x, z]): world = pivot + R(yaw) (local - pivot). A box laid along a reef's ledge whatever
// way the ledge runs. Gravity is vertical in both, so the liquid solves in its own frame as it is; only what is read from
// the run (positions turned out, velocities turned in) and what is written out (toWorld) are turned.
//
// coupleSurf(renderer, liquid, swe, { level (the sea's mean level, 0), frame: { yaw, pivot }, sides (at the run: of x0, x1,
//   z0, z1, y0; default the four walls and the floor), band (m), rate (1/s), tolerance, shape (coupleOcean's, opt-in) })
//   -> { seed(), sea, ocean (the
//   coupleOcean handle: flux(), U, band), toWorld(x, z) -> [x, z], toLocal(x, z), vecToWorld(vx, vz) }
//   seed(): fills the region with the run's water as it stands now (every cell under the run's surface to the density that
//   surface gives it, the particles jittered within it, at the run's velocity there), in place of fillToSea's flat slab.
import * as THREE from 'three/webgpu';
import { Fn, If, float, int, vec2, vec3, vec4, ivec2, uniform, uniformArray, clamp, min, max, select, hash, floor, mix, smoothstep, instanceIndex, instancedArray, textureStore, textureLoad } from 'three/tsl';
import { coupleOcean } from './liquid-ocean.js';

const NO_WATER = 1;   // m: a dry cell of the run reads as a surface this far under its ground

export function shallowSea(swe, { level = 0, frame = {}, footprint = null } = {}) {
  const { NX, NZ, cell: dx, watA, bed } = swe, [ox, oz] = swe.origin, dry = swe.U.dry;
  const yaw = frame.yaw ?? 0, pivot = frame.pivot ?? [0, 0];
  const U = { level: uniform(level), cos: uniform(Math.cos(yaw)), sin: uniform(Math.sin(yaw)), pivot: uniform(new THREE.Vector2(pivot[0], pivot[1])) };
  // the run's cells this source reads (footprint: [[x0, z0], [x1, z1]] world, the region's footprint; default the whole run)
  // with three cells about it, copied each step into two textures (a pass that reads the source binds no more storage
  // buffers: liquid-ocean's inflow pass already binds eight, the most a device has by default)
  let i0 = 0, k0 = 0, i1 = NX - 1, k1 = NZ - 1;
  if (footprint) {
    i0 = Math.max(0, Math.floor((footprint[0][0] - ox) / dx) - 3); k0 = Math.max(0, Math.floor((footprint[0][1] - oz) / dx) - 3);
    i1 = Math.min(NX - 1, Math.ceil((footprint[1][0] - ox) / dx) + 3); k1 = Math.min(NZ - 1, Math.ceil((footprint[1][1] - oz) / dx) + 3);
  }
  const FW = i1 - i0 + 1, FD = k1 - k0 + 1;
  const tex = () => { const t = new THREE.StorageTexture(FW, FD); t.type = THREE.FloatType; t.format = THREE.RGBAFormat; t.magFilter = t.minFilter = THREE.NearestFilter; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; return t; };
  const texA = tex(), texB = tex();   // A: (surface or ground less a metre, depth, discharge x, z); B: (bed, its slope x, z, div u)
  const at = (x, z) => clamp(z, 0, NZ - 1).mul(NX).add(clamp(x, 0, NX - 1));
  const cellOf = j => {
    const w = watA.element(j), h = w.x, b = bed.element(j), wet = h.greaterThan(dry);
    return { eta: select(wet, h.add(b), b.sub(NO_WATER)), h: select(wet, h, float(0)), q: select(wet, w.yz, vec2(0)), u: select(wet, w.yz.div(max(h, 1e-6)), vec2(0)), b };
  };
  const snapshot = Fn(() => {
    const id = int(instanceIndex), li = id.mod(FW), lk = id.div(FW), x = li.add(i0), z = lk.add(k0), C = cellOf(at(x, z));
    const E = cellOf(at(x.add(1), z)), W = cellOf(at(x.sub(1), z)), S = cellOf(at(x, z.add(1))), N = cellOf(at(x, z.sub(1)));
    // (the velocity's divergence over two cells either side: at a bore's front the run's velocity jumps within a cell, and
    // one cell's difference would make the column's rise there tens of metres a second)
    const E2 = cellOf(at(x.add(2), z)), W2 = cellOf(at(x.sub(2), z)), S2 = cellOf(at(x, z.add(2))), N2 = cellOf(at(x, z.sub(2)));
    const gradB = vec2(E.b.sub(W.b), S.b.sub(N.b)).div(2 * dx);
    const divU = E.u.x.sub(W.u.x).add(S.u.y).sub(N.u.y).div(2 * dx).add(E2.u.x.sub(W2.u.x).add(S2.u.y).sub(N2.u.y).div(4 * dx)).mul(0.5);
    textureStore(texA, ivec2(li, lk), vec4(C.eta, C.h, C.q)).toWriteOnly();
    textureStore(texB, ivec2(li, lk), vec4(C.b, gradB, divU)).toWriteOnly();
  })().compute(FW * FD);
  // local (region) xz to world xz, and a world vector back to local
  const toWorld = xz => { const d = xz.sub(U.pivot); return vec2(d.x.mul(U.cos).sub(d.y.mul(U.sin)), d.x.mul(U.sin).add(d.y.mul(U.cos))).add(U.pivot); };
  const vecToLocal = v => vec2(v.x.mul(U.cos).add(v.y.mul(U.sin)), v.y.mul(U.cos).sub(v.x.mul(U.sin)));
  // bilinear between the cells' centres at a world xz, from a texture
  const bilinear = (t, xz) => {
    const fx = xz.x.sub(ox).div(dx).sub(0.5 + i0), fz = xz.y.sub(oz).div(dx).sub(0.5 + k0);
    const x0 = int(floor(fx)), z0 = int(floor(fz)), tx = clamp(fx.sub(floor(fx)), 0, 1), tz = clamp(fz.sub(floor(fz)), 0, 1);
    const c = (x, z) => textureLoad(t, ivec2(clamp(x, 0, FW - 1), clamp(z, 0, FD - 1)));
    return mix(mix(c(x0, z0), c(x0.add(1), z0), tx), mix(c(x0, z0.add(1)), c(x0.add(1), z0.add(1)), tx), tz);
  };
  const height = Fn(([xz]) => bilinear(texA, toWorld(xz)).x.sub(U.level));
  // the velocity at p (p.y from the mean level), in the region's frame
  const velocity = Fn(([p]) => {
    const xzW = toWorld(vec2(p.x, p.z)), A = bilinear(texA, xzW).toVar(), B = bilinear(texB, xzW).toVar();
    // the depth-mean velocity from the discharge (so a cell near dry weighs as little as the water it holds)
    const h = A.y, b = B.x, u = select(h.greaterThan(dry), A.zw.div(max(h, 0.05)), vec2(0)).toVar();
    const y = clamp(p.y.add(U.level), b, b.add(h));
    // (the vertical velocity held to the shallow-water wave speed there, sqrt(g h): chosen, what a surface can rise at)
    const cw = h.max(0).mul(9.81).sqrt();
    const w = clamp(u.dot(B.yz).sub(y.sub(b).mul(B.w)), cw.negate(), cw);
    const ul = vecToLocal(u);
    return vec3(ul.x, w, ul.y);
  });
  return {
    U, frame: { yaw, pivot }, footprint: { i0, k0, FW, FD }, textures: { A: texA, B: texB }, snapshot,
    tsl: { height: (xz, t) => height(xz, t ?? float(0)), velocity: (p, t) => velocity(p, t ?? float(0)), uniforms: U, toWorld },
  };
}

export function coupleSurf(renderer, liquid, swe, o = {}) {
  const level = o.level ?? 0, frame = o.frame ?? {}, yaw = frame.yaw ?? 0, pivot = frame.pivot ?? [0, 0];
  // (the region's footprint in the world, its box turned by the frame)
  const c = Math.cos(yaw), s = Math.sin(yaw), lo = liquid.origin, ext = [liquid.NX * liquid.dx, liquid.NZ * liquid.dx];
  const toWorld = (x, z) => [pivot[0] + (x - pivot[0]) * c - (z - pivot[1]) * s, pivot[1] + (x - pivot[0]) * s + (z - pivot[1]) * c];
  const cornersW = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([a, b]) => toWorld(lo[0] + a * ext[0], lo[2] + b * ext[1]));
  const footprint = [[Math.min(...cornersW.map(q => q[0])), Math.min(...cornersW.map(q => q[1]))], [Math.max(...cornersW.map(q => q[0])), Math.max(...cornersW.map(q => q[1]))]];
  const sea = shallowSea(swe, { level, frame, footprint });
  // (the run's water copied for the region once a step, before its substeps)
  liquid.hooks.perStep.push(() => renderer.compute(sea.snapshot));
  renderer.compute(sea.snapshot);
  const sides = o.sides ?? ['x0', 'x1', 'z0', 'z1', 'y0'];
  const ocean = coupleOcean(renderer, liquid, sea, { level, sides, band: o.band, rate: o.rate, tolerance: o.tolerance, ...(o.shape !== undefined ? { shape: o.shape } : {}) });
  const { NX, NY, NZ, dx } = liquid, PPC = liquid.perCell, T = liquid.tsl, cells = liquid.buffers.cells, solid = liquid.buffers.solid;
  const seedU = { seed: uniform(0) };
  // seed: each cell under the run's surface gets the particles the density there asks for (the target liquid-ocean's zone
  // uses: a column filled to that height), jittered in the part of the cell under the surface, at the run's velocity
  const target = ocean.zone.target;
  const seedPass = Fn(() => {
    const id = int(instanceIndex), k = id.div(NX * NY), r = id.sub(k.mul(NX * NY)), j = r.div(NX), i = r.mod(NX);
    const p = T.cellCentre(i, j, k).toVar();
    If(solid.element(id).lessThan(0.5), () => {
      const eta = sea.tsl.height(vec2(p.x, p.z)).add(level).toVar(), want = target(eta.sub(p.y).div(dx));
      const n = int(floor(want.mul(PPC).add(hash(float(id).mul(0.37).add(seedU.seed))))).toVar();
      const v = sea.tsl.velocity(vec3(p.x, p.y.sub(level), p.z)).toVar(), lo = p.y.sub(dx * 0.5), hi = min(p.y.add(dx * 0.5), eta).max(lo);
      for (let q = 0; q < PPC; q++) {
        If(int(q).lessThan(n), () => {
          const rx = hash(float(id).mul(1.3).add(q * 3.1).add(seedU.seed)), ry = hash(float(id).mul(2.1).add(q * 5.7).add(seedU.seed)), rz = hash(float(id).mul(0.7).add(q * 1.9).add(seedU.seed));
          const s = T.takeSlot();
          If(s.ok, () => { T.write(s.slot, vec3(p.x.add(rx.sub(0.5).mul(dx)), lo.add(ry.mul(hi.sub(lo))), p.z.add(rz.sub(0.5).mul(dx))), v); });
        });
      }
    });
  })().compute(NX * NY * NZ);
  void cells;
  return {
    sea, ocean, frame: { yaw, pivot },
    seed() { seedU.seed.value = 0.123; renderer.compute([seedPass, liquid.passes.fixTop]); },
    toWorld,
    toLocal: (x, z) => [pivot[0] + (x - pivot[0]) * c + (z - pivot[1]) * s, pivot[1] - (x - pivot[0]) * s + (z - pivot[1]) * c],
    vecToWorld: (vx, vz) => [vx * c - vz * s, vx * s + vz * c],
  };
}

// The air pocket under an overturning lip in a liquid's cells (readGrid's info: type 1 liquid, 2 solid, else air), plane
// by plane: the planes that hold the vertical and the axis the waves travel along (axis 'x': the planes of constant z; 'z':
// of constant x). In a plane: the water joined (4-neighbours) to a solid or the grid's floor is the body (spray apart from
// it covers nothing); covered air has the body above it in its column and the body or a solid below it; the plane's pocket
// is its largest connected piece of covered air. pocketsByPlane -> per plane { area (m^2), height (its tallest column, m),
// width (along the axis, m), closed (no path from it to the open air in its plane), at: [a, y] (its centroid: m along the
// axis from the grid's corner, m up from it) } or null. overturnInPlanes -> the largest of them, with its plane, or null. A
// plunging breaker's lip encloses one as tall as a good part of the wave; a spilling one leaves none taller than a cell or two.
export function pocketsByPlane(info, [NX, NY, NZ], dx, axis = 'x') {
  const NA = axis === 'x' ? NX : NZ, NP = axis === 'x' ? NZ : NX;
  const type = (p, a, j) => { const i = axis === 'x' ? a : p, k = axis === 'x' ? p : a; const v = info[(i + NX * (j + NY * k)) * 4 + 1]; return v === 1 ? 1 : v === 2 ? 2 : 0; };
  const out = [];
  const g = new Uint8Array(NA * NY), body = new Uint8Array(NA * NY), cov = new Uint8Array(NA * NY), seen = new Uint8Array(NA * NY);
  for (let p = 0; p < NP; p++) {
    for (let a = 0; a < NA; a++) for (let j = 0; j < NY; j++) g[a * NY + j] = type(p, a, j);
    body.fill(0); cov.fill(0); seen.fill(0);
    const st = [];
    for (let a = 0; a < NA; a++) for (let j = 0; j < NY; j++) { const c = a * NY + j; if (g[c] === 1 && (j === 0 || g[c - 1] === 2)) { body[c] = 1; st.push(c); } }
    while (st.length) {
      const c = st.pop(), a = Math.floor(c / NY), j = c % NY;
      for (const [da, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const aa = a + da, jj = j + dj; if (aa < 0 || aa >= NA || jj < 0 || jj >= NY) continue; const q = aa * NY + jj; if (g[q] === 1 && !body[q]) { body[q] = 1; st.push(q); } }
    }
    for (let a = 0; a < NA; a++) {
      let below = false, w = false; const above = new Uint8Array(NY);
      for (let j = NY - 1; j >= 0; j--) { if (body[a * NY + j]) w = true; above[j] = w ? 1 : 0; }
      for (let j = 0; j < NY; j++) { const c = a * NY + j; if (body[c] || g[c] === 2) below = true; else if (below && above[j]) cov[c] = 1; }
    }
    let best = null;
    for (let s0 = 0; s0 < NA * NY; s0++) {
      if (!cov[s0] || seen[s0]) continue;
      const stack = [s0], cells = []; seen[s0] = 1; let open = false;
      while (stack.length) {
        const c = stack.pop(); cells.push(c);
        const a = Math.floor(c / NY), j = c % NY;
        for (const [da, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const aa = a + da, jj = j + dj; if (aa < 0 || aa >= NA || jj < 0 || jj >= NY) { open = true; continue; }
          const q = aa * NY + jj;
          if (!body[q] && g[q] !== 2 && !cov[q]) open = true;
          if (cov[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
        }
      }
      if (best && cells.length <= best.n) continue;
      const cols = new Map(); let amin = Infinity, amax = -Infinity, as = 0, ys = 0;
      for (const c of cells) { const a = Math.floor(c / NY), j = c % NY; cols.set(a, (cols.get(a) ?? 0) + 1); amin = Math.min(amin, a); amax = Math.max(amax, a); as += a; ys += j; }
      best = { n: cells.length, area: cells.length * dx * dx, height: Math.max(...cols.values()) * dx, width: (amax - amin + 1) * dx, closed: !open, at: [(as / cells.length + 0.5) * dx, (ys / cells.length + 0.5) * dx] };
    }
    if (best) { const { n, ...rest } = best; void n; out.push(rest); } else out.push(null);
  }
  return out;
}
export function overturnInPlanes(info, dims, dx, axis = 'x') {
  let best = null;
  pocketsByPlane(info, dims, dx, axis).forEach((o, plane) => { if (o && (!best || o.area > best.area)) best = { ...o, plane }; });
  return best;
}

// The spit (chosen model): as the lip lands and the tube behind it collapses, the air it held is driven along the tube
// and out of its mouth, and carries the spray in it. Each update (from the region's cells, as readGrid gives them) the
// pocket of each section across the region (planes of constant x: the region's x runs along the ledge, the peel going +x)
// is measured; the air a closed section (the lip landed: nowhere else for it to go) loses as its pocket shrinks flows on
// toward the mouth, so the flow through a section is the shrinking of the closed ones behind it (upcoast) since the last
// update, Q(x) = sum of -dA/dt dx over them, leaving at the first open section past them (the mouth), and the air's
// speed there Q / A, held to `cap` m/s (40, chosen) and only where a pocket stands (A at least `least` m^2, 0.5); where none
// stands the tube is open to the air there, and what came along it escapes (Q starts again from 0). Pockets are looked for
// only where z is under `zMax` (the region's frame; default the whole box: a reef's tube stands seaward of its ledge's
// top, and further onto the reef the pockets are the bores' of earlier waves). wind(p, t)
// is the air's velocity in the region's frame for whitewater's spray: along the tube inside a pocket (air with the body above
// it within `reach` m, 6), else `outside(p, t)` (the wind over the sea; none if not given).
// tubeAir(liquid, { cap, least, reach, zMax, outside }) -> { update(info, dt), wind(p, t) (TSL), sections (the last: per x index
//   { area, speed }), U }
export function tubeAir(liquid, o = {}) {
  const { NX, NY, NZ, dx } = liquid, cap = o.cap ?? 40, least = o.least ?? 0.5, reach = o.reach ?? 6;
  const zCells = o.zMax === undefined ? NZ : Math.max(1, Math.min(NZ, Math.floor((o.zMax - liquid.origin[2]) / dx)));
  const speeds = uniformArray(new Array(NX).fill(0), 'float');
  let lastArea = null;
  const sections = Array.from({ length: NX }, () => ({ area: 0, speed: 0 }));
  function update(info, dt) {
    // (the planes of constant x, cut to the first zCells cells across: the cells' info sliced so)
    const src = zCells === NZ ? info : (() => { const out = new Float32Array(NX * NY * zCells * 4); for (let k = 0; k < zCells; k++) out.set(info.subarray(k * NX * NY * 4, (k + 1) * NX * NY * 4), k * NX * NY * 4); return out; })();
    const P = pocketsByPlane(src, [NX, NY, zCells], dx, 'z'), area = P.map(q => (q ? q.area : 0));
    // (each closed section's area smoothed over `smooth` s, 0.15, chosen: a pocket's measure flickers by a cell or two from
    // frame to frame, and differentiated raw that flicker read as a gale)
    const keep = Math.exp(-dt / (o.smooth ?? 0.15)), sm = area.map((a, i) => (lastArea && P[i]?.closed && lastArea[i] > 0 ? keep * lastArea[i] + (1 - keep) * a : a));
    let Q = 0;
    for (let i = 0; i < NX; i++) {
      const a = sm[i], sec = sections[i];
      if (area[i] < least) { Q = 0; sec.area = area[i]; sec.speed = 0; speeds.array[i] = 0; continue; }
      if (P[i].closed) {
        // a closed section: its shrinking drives air on along the tube
        Q += (lastArea ? Math.max(0, lastArea[i] - a) / dt : 0) * dx;
        sec.speed = Math.min(cap, Q / a);
      } else {
        // the first open section past them: the air leaves there (the mouth), and nothing goes on past it
        sec.speed = Math.min(cap, Q / a); Q = 0;
      }
      sec.area = a; speeds.array[i] = sec.speed;
    }
    lastArea = sm;
  }
  const outside = o.outside ?? (() => vec3(0));
  const org = liquid.U.origin;
  const wind = (p, t) => {
    const i = int(floor(p.x.sub(org.x).div(dx))).clamp(0, NX - 1), sp = speeds.element(i);
    // covered: the liquid's density above p (in steps of a cell, up to reach) at least a half somewhere
    const covered = float(0).toVar();
    for (let k = 1; k <= Math.ceil(reach / dx); k += 2) covered.assign(max(covered, liquid.densityNode(p.add(vec3(0, k * dx, 0)))));
    return select(covered.greaterThan(0.5).and(sp.greaterThan(0)), vec3(sp, 0, 0), outside(p, t));
  };
  return { update, wind, sections, U: { speeds } };
}

// Air carried with the water (chosen model, for drawing whitewater inside the liquid): each particle holds the share of
// entrained air a in [0, 1] it carries. It takes air in where the flow at it turns over, at `rate` per second (4) times
// smoothstep(from, to, |curl v|) (2 and 8 per second): a wave's face and a lip in flight are irrotational and stay clear,
// the plunging jet's impact, the roller and the soup behind are not; and it loses it with an e-folding time `tau` (2.5 s:
// a breaker's bubble plume clears over a few seconds as the bubbles rise and dissolve). The vorticity is read from the
// velocity gradient each particle carries under APIC (the liquid's transfer: 'apic'), once a frame. A particle made anew
// (its slot given another id) starts clear. update(dt) after each liquid step; read() -> Float32Array (a per slot).
// Known: the curl is also high in the sheared layer over the bed, so water there is marked as aerated though no air is near it
// (in one breaker's run over half the marked air was in that layer); a picture that shows it needs that air left out.
// entrainedAir(renderer, liquid, { tau, rate, from, to }) -> { buffer (vec2 a slot: a, the id it belongs to), U, update, read }
export function entrainedAir(renderer, liquid, o = {}) {
  const NP = liquid.NP, pos = liquid.buffers.pos, C = liquid.buffers.C;
  const U = { dt: uniform(1 / 60), tau: uniform(o.tau ?? 2.5), rate: uniform(o.rate ?? 4), from: uniform(o.from ?? 2), to: uniform(o.to ?? 8) };
  const air = instancedArray(NP, 'vec2');
  const pass = Fn(() => {
    const i = int(instanceIndex), P = pos.element(i);
    If(P.w.greaterThan(0.5), () => {
      const cu = C.element(i.mul(3)), cv = C.element(i.mul(3).add(1)), cw = C.element(i.mul(3).add(2)), id = cu.w;
      const om = vec3(cw.y.sub(cv.z), cu.z.sub(cw.x), cv.x.sub(cu.y)).length();
      const a = air.element(i), cur = select(a.y.equal(id), a.x, float(0));
      const gain = min(U.rate.mul(smoothstep(U.from, U.to, om)).mul(U.dt), 1);
      air.element(i).assign(vec2(cur.mul(U.dt.div(U.tau).negate().exp()).add(float(1).sub(cur).mul(gain)), id));
    });
  })().compute(NP);
  return {
    buffer: air, U,
    update(dt) { U.dt.value = dt; renderer.compute(pass); },
    async read() { const b = new Float32Array(await renderer.getArrayBufferAsync(air.value)), a = new Float32Array(NP); for (let i = 0; i < NP; i++) a[i] = b[i * 2]; return a; },
  };
}

// Trapped air (chosen model, for a liquid made with airPressure): air the liquid closes over keeps a pressure of its own and
// pushes back on the water, where tubeAir only measures what a sealed, incompressible pocket would blow out (and needs its
// cap where that has no bound). Each update, from the liquid's cells as readGrid gives them and the time since the last:
// - covered air: an air cell with liquid or a solid above it in its column (or a closed top: a 'wall' y1); the rest of the
//   air is the ambient's, at 0. Covered air is cut plane by plane (planes across `axis`, 'x': planes of constant x, the
//   region's x running along the wave) into pieces 4-connected in their plane: the nodes. A node's volume is its cells' air,
//   the sum of (1 - density) dx^3 (the density as a share of the rest value, held to [0, 1]).
// - edges: the faces two nodes of neighbouring planes share (an orifice of that area between them); openings: a node's
//   faces to the ambient's air or to an open or flow side of the grid (an orifice to the ambient). Faces to liquid or
//   solid are closed. The network's connected pieces are the connected 3D air regions; one under `minVolume` (m^3, 2,
//   chosen: a cell or two of air inside the water is the solver's sampling more than a bubble, and the smallest pockets ring
//   fastest) stays at 0.
// - each node holds its air's mass, kept as that air's volume at the ambient pressure (m^3), carried on from the last
//   update cell by cell at its node's density: a cell still covered passes its share to the node it is now in; one now the
//   ambient's lets it go (escaped); one the water took gives it to covered air one or two cells from it (the water pushed
//   it there), else to the ambient's there, else to the node's successors (squeezed on along the node); a node with none
//   gives its air along its old edges to its neighbours' (the air driven along the tube), and failing that it is lost
//   (entrained). Air the cover closes over joins at the ambient pressure; air in cells the water left joins its region at
//   the region's density (the region's air spread into them).
// - pressure: adiabatic, p = p0 (M / V)^gamma (gamma 1.4: a pocket is squeezed far too fast to give its heat to the water),
//   and through each orifice the flow q = Cd A sqrt(2 |dp| / rho_up) (Cd 0.6, chosen: a sharp-edged orifice's 0.61; |dp| is
//   eased by `eps` Pa, 1, near 0, where the square root's slope has no bound). One implicit step for all the nodes together:
//   Newton on the pressures (from the last update's), its linear systems (symmetric, positive definite, banded: the
//   nodes numbered plane by plane) solved exactly region by region. The volume used is the
//   one expected half an update on (V + dV/dt dt / 2): the liquid feels each pressure for a whole update, and held from the
//   update's start it would lag the volume and feed a pocket's ringing (the update should be short against that ringing:
//   a 2 m^3 pocket rings at about 26 rad/s; 1/120 s updates).
// - the liquid gets each node's pressure above the ambient in its cells (setAirPressure).
// - wind(p, t) (TSL, for whitewater's spray): along the axis at the air's speed through the plane p is in (that plane's
//   largest node: its flow along the axis over its area; only nodes nearer than `zMax` across, the region's frame, if
//   given), where p is covered (liquid above it within `reach` m, 6); else outside(p, t). The spit is that flow where the
//   tube's collapse drives it; the jets through the openings leave at sqrt(2 dp / rho).
// trappedAir(liquid, { axis, gamma, p0, rhoAir, cd, minVolume, eps, reach, zMax, outside, apply (true; false: measured only) })
//   -> { update(info, dt) -> stats,
//   pressure (Float32Array per cell, Pa), sections (per plane: { area, speed }), stats, wind(p, t) (TSL), U }
//   stats: { nodes, regions (at pressure), trapped (m^3, theirs), maxDp, minDp (Pa, theirs), maxJet, maxSpeed (m/s), mass (m^3
//   at p0: all the covered air's), escaped, lost, born (m^3 at p0, so far: let go to the ambient, squeezed out of the air with
//   nowhere to go, and new air with none carried to it), newton (iterations), list (each region at pressure: volume, mass,
//   dpMin, dpMax, open (m^2), nodes) }
const BAND_MAX = 1 << 22, CG_STEPS = 2000;
export function trappedAir(liquid, o = {}) {
  const { NX, NY, NZ, dx } = liquid, N = NX * NY * NZ, axis = o.axis ?? 'x';
  const bandMax = o.bandMax ?? BAND_MAX;
  const gamma = o.gamma ?? 1.4, p0 = o.p0 ?? 101325, rho0 = o.rhoAir ?? 1.2, cd = o.cd ?? 0.6, vMin = o.minVolume ?? 2, eps = o.eps ?? 1, reach = o.reach ?? 6;
  const sides = liquid.sides ?? {}, opens = s => (sides[s] ?? (s === 'y1' ? 'open' : 'wall')) !== 'wall';
  const cellV = dx ** 3, faceA = dx * dx;
  const NPL = axis === 'x' ? NX : NZ, NA = axis === 'x' ? NZ : NX;
  const at = axis === 'x' ? (pl, a, j) => pl + NX * (j + NY * a) : (pl, a, j) => a + NX * (j + NY * pl);
  const sideA = axis === 'x' ? ['z0', 'z1'] : ['x0', 'x1'], sideP = axis === 'x' ? ['x0', 'x1'] : ['z0', 'z1'];
  const zCut = o.zMax === undefined ? Infinity : (o.zMax - liquid.origin[2]) / dx;
  // per cell: -1 liquid or solid, -2 the ambient's air, -3 covered (not yet in a node), >= 0 its node
  let lab = new Int32Array(N), prevLab = new Int32Array(N).fill(-1);
  const pressure = new Float32Array(N);
  let prev = null;                           // the last update's nodes: { n, M, V, cells, start, count, air, ea, eb, eArea, active }
  let escaped = 0, lost = 0, born = 0;
  const speeds = uniformArray(new Array(NPL).fill(0), 'float');
  const sections = Array.from({ length: NPL }, () => ({ area: 0, speed: 0 }));
  const stats = { nodes: 0, regions: 0, trapped: 0, maxDp: 0, minDp: 0, maxJet: 0, maxSpeed: 0, mass: 0, escaped: 0, lost: 0, born: 0, newton: 0, list: [] };
  const rhoOf = p => rho0 * Math.pow(Math.max(p, 1) / p0, 1 / gamma);
  const ease = d => d / Math.sqrt(Math.abs(d) + eps), easeD = d => (Math.abs(d) / 2 + eps) / Math.pow(Math.abs(d) + eps, 1.5);

  function update(info, dt) {
    // covered air
    for (let c = 0; c < N; c++) { const t = info[c * 4 + 1]; lab[c] = t === 1 || t === 2 ? -1 : -2; }
    const closedTop = !opens('y1');
    for (let k = 0; k < NZ; k++) for (let i = 0; i < NX; i++) {
      let above = closedTop;
      for (let j = NY - 1; j >= 0; j--) { const c = i + NX * (j + NY * k); if (lab[c] === -1) above = true; else if (above) lab[c] = -3; }
    }
    // nodes: pieces of covered air in each plane, 4-connected
    let nn = 0, nCells = 0;
    const cells = new Int32Array(N > 0 ? countCovered() : 0), start = [], count = [], plane = [], V = [], acoord = [];
    const air = new Float32Array(cells.length);
    const stack = [];
    for (let pl = 0; pl < NPL; pl++) for (let a0 = 0; a0 < NA; a0++) for (let j0 = 0; j0 < NY; j0++) {
      const c0 = at(pl, a0, j0); if (lab[c0] !== -3) continue;
      const id = nn++, s = nCells; let v = 0, as = 0;
      lab[c0] = id; stack.push(a0, j0);
      while (stack.length) {
        const j = stack.pop(), a = stack.pop(), c = at(pl, a, j), w = 1 - Math.min(1, Math.max(0, info[c * 4]));
        cells[nCells] = c; air[nCells] = w; nCells++; v += w; as += a;
        if (a > 0) { const q = at(pl, a - 1, j); if (lab[q] === -3) { lab[q] = id; stack.push(a - 1, j); } }
        if (a < NA - 1) { const q = at(pl, a + 1, j); if (lab[q] === -3) { lab[q] = id; stack.push(a + 1, j); } }
        if (j > 0) { const q = at(pl, a, j - 1); if (lab[q] === -3) { lab[q] = id; stack.push(a, j - 1); } }
        if (j < NY - 1) { const q = at(pl, a, j + 1); if (lab[q] === -3) { lab[q] = id; stack.push(a, j + 1); } }
      }
      start.push(s); count.push(nCells - s); plane.push(pl); V.push(v * cellV); acoord.push(as / (nCells - s));
    }
    function countCovered() { let n = 0; for (let c = 0; c < N; c++) if (lab[c] === -3) n++; return n; }
    // openings and edges (an edge counted from the lower plane's side)
    const open = new Float64Array(nn), eMap = new Map();
    const P = axis === 'x' ? [1, 0, 0] : [0, 0, 1];
    for (let n = 0; n < nn; n++) {
      const pl = plane[n];
      for (let q = start[n]; q < start[n] + count[n]; q++) {
        const c = cells[q], i = c % NX, j = Math.floor(c / NX) % NY, k = Math.floor(c / (NX * NY)), a = axis === 'x' ? k : i;
        let f = 0;
        // in the plane
        for (const [da, dj] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
          const aa = a + da, jj = j + dj;
          if (jj < 0) { if (opens('y0')) f++; continue; }
          if (jj >= NY) { if (opens('y1')) f++; continue; }
          if (aa < 0 || aa >= NA) { if (opens(sideA[aa < 0 ? 0 : 1])) f++; continue; }
          if (lab[at(pl, aa, jj)] === -2) f++;
        }
        // across the planes
        for (const d of [-1, 1]) {
          const pp = pl + d;
          if (pp < 0 || pp >= NPL) { if (opens(sideP[pp < 0 ? 0 : 1])) f++; continue; }
          const m = lab[c + d * (P[0] ? 1 : NX * NY)];
          if (m === -2) f++;
          else if (m >= 0 && d > 0) eMap.set(n * nn + m, (eMap.get(n * nn + m) ?? 0) + 1);
        }
        open[n] += f * faceA;
      }
    }
    const ne = eMap.size, ea = new Int32Array(ne), eb = new Int32Array(ne), eArea = new Float64Array(ne);
    { let e = 0; for (const [key, cnt] of eMap) { ea[e] = Math.floor(key / nn); eb[e] = key - ea[e] * nn; eArea[e] = cnt * faceA; e++; } }
    // regions: the network's connected pieces; those under minVolume stay at the ambient
    const root = Int32Array.from({ length: nn }, (_, n) => n);
    const find = n => { while (root[n] !== n) { root[n] = root[root[n]]; n = root[n]; } return n; };
    for (let e = 0; e < ne; e++) { const x = find(ea[e]), y = find(eb[e]); if (x !== y) root[x] = y; }
    const rV = new Float64Array(nn);
    for (let n = 0; n < nn; n++) rV[find(n)] += V[n];
    const active = new Uint8Array(nn);
    let regions = 0;
    for (let n = 0; n < nn; n++) { active[n] = rV[find(n)] >= vMin ? 1 : 0; if (active[n] && find(n) === n) regions++; }

    // the air's mass carried on from the last update (as m^3 at p0), and the volume it filled then (for dV/dt)
    const M = new Float64Array(nn), Vthen = new Float64Array(nn), pFrom = new Float64Array(nn), mFrom = new Float64Array(nn), prevP = !!prev;
    for (let n = 0; n < nn; n++) for (let q = start[n]; q < start[n] + count[n]; q++) {
      // air the cover closed over: at the ambient pressure, and as if it had been there (no change of volume)
      if (prevLab[cells[q]] === -2) { const w = air[q] * cellV; M[n] += w; Vthen[n] += w; }
    }
    if (prev) {
      const ov = new Map(), kept = new Float64Array(prev.n), atm = new Float64Array(prev.n);
      const near = [1, -1, NX, -NX, NX * NY, -NX * NY];
      const keep = (o2, n, m, w) => { const key = o2 * nn + n, r = ov.get(key); if (r) { r[0] += m; r[1] += w; } else ov.set(key, [m, w]); };
      for (let o2 = 0; o2 < prev.n; o2++) {
        const rho = prev.V[o2] > 0 ? prev.M[o2] / prev.V[o2] : 1;
        for (let q = prev.start[o2]; q < prev.start[o2] + prev.count[o2]; q++) {
          const c = prev.cells[q], w = prev.air[q] * cellV, now = lab[c];
          if (now >= 0) { kept[o2] += rho * w; keep(o2, now, rho * w, w); continue; }
          if (now === -2) { atm[o2] += rho * w; continue; }
          // a cell the water took: its air went next door, to covered air one or two cells away if any (that node), else to
          // the ambient's if it is there; failing both it is the node's to pass on (below)
          const ci = c % NX, cj = Math.floor(c / NX) % NY, ck = Math.floor(c / (NX * NY)), pos = [ci, cj, ck], dims = [NX, NY, NZ];
          let to = -1, amb = false;
          for (const r of [1, 2]) {
            for (let d = 0; d < 6 && to < 0; d++) {
              const ax2 = d >> 1, sg = d & 1 ? -1 : 1, v = pos[ax2] + sg * r;
              if (v < 0 || v >= dims[ax2]) continue;
              const m = lab[c + near[d] * r];
              if (m >= 0) to = m; else if (m === -2) amb = true;
            }
            if (to >= 0 || amb) break;
          }
          if (to >= 0) { kept[o2] += rho * w; keep(o2, to, rho * w, w); }
          else if (amb) atm[o2] += rho * w;
        }
      }
      // each old node: what stays in a node goes there, what the ambient took escaped, the rest (the water took its cells)
      // goes to its successors in proportion; a node with none passes it on along its old edges
      const rest = new Float64Array(prev.n);
      for (let o2 = 0; o2 < prev.n; o2++) { escaped += atm[o2]; rest[o2] = Math.max(0, prev.M[o2] - kept[o2] - atm[o2]); }
      const succ = new Map();
      for (const [key, [m, w]] of ov) {
        const o2 = Math.floor(key / nn), n = key - o2 * nn;
        M[n] += m; Vthen[n] += prev.V[o2] * (prev.M[o2] > 0 ? m / prev.M[o2] : 0);
        if (m > 0) { pFrom[n] += m * prev.P[o2]; mFrom[n] += m; }
        if (!succ.has(o2)) succ.set(o2, []);
        succ.get(o2).push([n, m]);
      }
      const give = (o2, m) => {
        const s = succ.get(o2), tot = s.reduce((t, x) => t + x[1], 0);
        for (const [n, w] of s) { const share = tot > 0 ? m * w / tot : m / s.length; M[n] += share; Vthen[n] += prev.V[o2] * (prev.M[o2] > 0 ? share / prev.M[o2] : 0); }
      };
      let orphans = [];
      for (let o2 = 0; o2 < prev.n; o2++) if (rest[o2] > 0) { if (succ.has(o2)) give(o2, rest[o2]); else orphans.push([o2, rest[o2]]); }
      if (orphans.length) {
        const adj = new Map();
        for (let e = 0; e < prev.ea.length; e++) for (const [x, y] of [[prev.ea[e], prev.eb[e]], [prev.eb[e], prev.ea[e]]]) { if (!adj.has(x)) adj.set(x, []); adj.get(x).push([y, prev.eArea[e]]); }
        for (let hop = 0; hop < 8 && orphans.length; hop++) {
          const next = new Map();
          for (const [o2, m] of orphans) {
            const nb = adj.get(o2) ?? [], tot = nb.reduce((t, x) => t + x[1], 0);
            if (!tot) { lost += m; continue; }
            for (const [y, A] of nb) { const share = m * A / tot; if (succ.has(y)) give(y, share); else next.set(y, (next.get(y) ?? 0) + share); }
          }
          orphans = [...next];
        }
        for (const [, m] of orphans) lost += m;
      }
    }
    // a node the last update did not know (no air carried to it: cells the water left) is air its region spread into: it takes
    // its share of the region's air at the region's density (the rest of the region keeping the rest), so the region's
    // pressure falls as it should as it grows; a region all new starts at the ambient pressure
    {
      const rM = new Float64Array(nn), rVk = new Float64Array(nn), rVn = new Float64Array(nn);
      for (let n = 0; n < nn; n++) { const r = find(n); if (M[n] > 0) { rM[r] += M[n]; rVk[r] += V[n]; } else rVn[r] += V[n]; }
      for (let n = 0; n < nn; n++) {
        const r = find(n);
        if (rVn[r] === 0) continue;
        if (rM[r] <= 0) { M[n] = V[n]; Vthen[n] = V[n]; born += V[n]; continue; }
        const rho = rM[r] / (rVk[r] + rVn[r]);
        if (M[n] > 0) { const f = rho * V[n] / M[n]; M[n] *= f; Vthen[n] *= f; } else { M[n] = rho * V[n]; Vthen[n] = rho * V[n] * (rVk[r] > 0 ? rVk[r] / rM[r] : 1); }
      }
    }

    // pressures: one implicit step, Newton on every node's pressure (a region under minVolume too: its air is carried and
    // flows like any other, only the liquid is not given its pressure)
    const act = [], slot = new Int32Array(nn).fill(-1);
    for (let n = 0; n < nn; n++) { slot[n] = act.length; act.push(n); }
    const na = act.length, p = new Float64Array(na), Vs = new Float64Array(na), Ms = new Float64Array(na), Ao = new Float64Array(na);
    for (let s = 0; s < na; s++) {
      const n = act[s], rate = dt > 0 ? (V[n] - Vthen[n]) / dt : 0;
      Vs[s] = Math.max(0.5 * V[n], V[n] + 0.5 * rate * dt); Ms[s] = M[n]; Ao[s] = open[n];
      p[s] = Math.min(10 * p0, Math.max(0.1 * p0, p0 * Math.pow(Ms[s] / Vs[s], gamma)));
    }
    const ae = [], be = [], Ae = [];
    for (let e = 0; e < ne; e++) { ae.push(slot[ea[e]]); be.push(slot[eb[e]]); Ae.push(eArea[e]); }
    // each region's nodes in order, their places, its band and its edges (as places), for the linear solves
    const regOf = new Map(), place = new Int32Array(na);
    for (let s2 = 0; s2 < na; s2++) { const r = find(act[s2]); if (!regOf.has(r)) regOf.set(r, { nodes: [], edges: [], band: 0 }); const R = regOf.get(r); place[s2] = R.nodes.length; R.nodes.push(s2); }
    for (let e = 0; e < ae.length; e++) { const R = regOf.get(find(act[ae[e]])), i = Math.max(place[ae[e]], place[be[e]]), k = Math.min(place[ae[e]], place[be[e]]); R.edges.push([e, i, k]); R.band = Math.max(R.band, i - k); }
    const regs = [...regOf.values()];
    // (a region whose band would hold more than BAND_MAX values, a froth of many pieces a plane, is solved by conjugate
    // gradients instead, to a bounded number of steps)
    for (const R of regs) { R.direct = R.nodes.length * (R.band + 1) <= bandMax; R.A = R.direct ? new Float64Array(R.nodes.length * (R.band + 1)) : null; R.y = new Float64Array(R.nodes.length); }
    // (from the pressures the air had: each node's, its predecessors' by the air they gave it, where it had any)
    if (prevP) for (let s2 = 0; s2 < na; s2++) { const n = act[s2]; if (pFrom[n] > 0) p[s2] = Math.min(10 * p0, Math.max(0.1 * p0, pFrom[n] / mFrom[n])); }
    const flow = (A, pa, pb) => { const d = pa - pb; return cd * A * Math.sqrt(2 * rhoOf(Math.max(pa, pb))) / rho0 * ease(d); };
    const cond = (A, pa, pb) => cd * A * Math.sqrt(2 * rhoOf(Math.max(pa, pb))) / rho0 * easeD(pa - pb);
    const F = new Float64Array(na);
    const resid = () => {
      for (let s = 0; s < na; s++) F[s] = Vs[s] * Math.pow(p[s] / p0, 1 / gamma) - Ms[s] + (dt > 0 ? dt * flow(Ao[s], p[s], p0) : 0);
      if (dt > 0) for (let e = 0; e < ae.length; e++) { const q = dt * flow(Ae[e], p[ae[e]], p[be[e]]); F[ae[e]] += q; F[be[e]] -= q; }
      // (the merit: the 2-norm of each node's residual over its mass)
      let r = 0; for (let s = 0; s < na; s++) r += (F[s] / Math.max(Ms[s], 1e-9)) ** 2; return Math.sqrt(r);
    };
    let r = resid(), it = 0;
    const D = new Float64Array(na), x = new Float64Array(na), g = new Float64Array(ae.length), pOld = new Float64Array(na);
    // (conjugate gradients on one region, the diagonal as preconditioner, at most CG_STEPS steps)
    const cgRegion = R => {
      const n = R.nodes.length, nd = R.nodes, rr = new Float64Array(n), z = new Float64Array(n), d = new Float64Array(n), Ad = new Float64Array(n), xx = R.y;
      xx.fill(0);
      for (let i = 0; i < n; i++) { rr[i] = -F[nd[i]]; z[i] = rr[i] / D[nd[i]]; d[i] = z[i]; }
      let rz = 0; for (let i = 0; i < n; i++) rz += rr[i] * z[i];
      const rz0 = rz;
      for (let k = 0; k < CG_STEPS && rz > 1e-24 * rz0 && rz > 0; k++) {
        for (let i = 0; i < n; i++) Ad[i] = D[nd[i]] * d[i];
        for (const [e, i, j] of R.edges) { Ad[i] -= g[e] * d[j]; Ad[j] -= g[e] * d[i]; }
        let dAd = 0; for (let i = 0; i < n; i++) dAd += d[i] * Ad[i];
        const al = rz / dAd; for (let i = 0; i < n; i++) { xx[i] += al * d[i]; rr[i] -= al * Ad[i]; z[i] = rr[i] / D[nd[i]]; }
        let rz2 = 0; for (let i = 0; i < n; i++) rz2 += rr[i] * z[i];
        const bt = rz2 / rz; rz = rz2; for (let i = 0; i < n; i++) d[i] = z[i] + bt * d[i];
      }
      for (let i = 0; i < n; i++) x[nd[i]] = xx[i];
    };
    for (; it < 30 && r > 1e-9; it++) {
      for (let s = 0; s < na; s++) D[s] = Vs[s] * Math.pow(p[s] / p0, 1 / gamma) / (gamma * p[s]) + (dt > 0 ? dt * cond(Ao[s], p[s], p0) : 0);
      for (let e = 0; e < ae.length; e++) { g[e] = dt > 0 ? dt * cond(Ae[e], p[ae[e]], p[be[e]]) : 0; D[ae[e]] += g[e]; D[be[e]] += g[e]; }
      // J x = -F, region by region: a region's nodes in their order (plane by plane) make J banded, its band the furthest
      // apart two joined nodes are; LDL^T within the band (exact however stiff: wide-open passages tie pressures together)
      for (const R of regs) {
        if (!R.direct) { cgRegion(R); continue; }
        const n = R.nodes.length, b = R.band, w = b + 1, A = R.A;
        A.fill(0);
        for (let i = 0; i < n; i++) A[i * w] = D[R.nodes[i]];
        for (const [e, i, k] of R.edges) A[i * w + (i - k)] -= g[e];
        // (Cholesky within the band: A[i * w + d] holds row i, column i - d)
        for (let i = 0; i < n; i++) for (let d0 = Math.min(b, i); d0 >= 0; d0--) {
          const k = i - d0; let sum = A[i * w + d0];
          for (let m = Math.max(0, i - b, k - b); m < k; m++) sum -= A[i * w + (i - m)] * A[k * w + (k - m)];
          A[i * w + d0] = d0 === 0 ? Math.sqrt(Math.max(sum, 1e-300)) : sum / A[k * w];
        }
        const y = R.y;
        for (let i = 0; i < n; i++) { let sum = -F[R.nodes[i]]; for (let m = Math.max(0, i - b); m < i; m++) sum -= A[i * w + (i - m)] * y[m]; y[i] = sum / A[i * w]; }
        for (let i = n - 1; i >= 0; i--) { let sum = y[i]; for (let m = i + 1; m <= Math.min(n - 1, i + b); m++) sum -= A[m * w + (m - i)] * y[m]; y[i] = sum / A[i * w]; x[R.nodes[i]] = y[i]; }
      }
      // a step that lowers the residual (halved until it does), pressures kept positive
      pOld.set(p);
      let lam = 1, r2 = r;
      for (let h = 0; h < 12; h++) {
        for (let s = 0; s < na; s++) p[s] = Math.max(0.05 * p0, pOld[s] + lam * x[s]);
        r2 = resid(); if (r2 < r) break; lam *= 0.5;
      }
      if (!(r2 < r)) { p.set(pOld); resid(); break; }
      r = r2;
    }

    // what the liquid gets, and what the air does
    pressure.fill(0);
    let maxDp = 0, minDp = 0, maxJet = 0, mass = 0, trapped = 0;
    const Mend = new Float64Array(nn);
    for (let s = 0; s < na; s++) {
      const n = act[s], dp = p[s] - p0;
      Mend[n] = Vs[s] * Math.pow(p[s] / p0, 1 / gamma); mass += Mend[n];
      if (!active[n]) continue;
      for (let q = start[n]; q < start[n] + count[n]; q++) pressure[cells[q]] = dp;
      maxDp = Math.max(maxDp, dp); minDp = Math.min(minDp, dp); trapped += V[n];
      if (Ao[s] > 0 && dp > 0) maxJet = Math.max(maxJet, Math.sqrt(2 * dp / rhoOf(p[s])));
    }
    // the flow along the axis through each active node (its volume flow over its area), and each plane's largest node
    const ax = new Float64Array(nn);
    for (let e = 0; e < ae.length; e++) { const q = flow(Ae[e], p[ae[e]], p[be[e]]); ax[act[ae[e]]] += q / 2; ax[act[be[e]]] += q / 2; }
    for (const sct of sections) { sct.area = 0; sct.speed = 0; }
    let maxSpeed = 0;
    for (let s = 0; s < na; s++) {
      const n = act[s], area = V[n] / dx;
      if (!active[n] || (acoord[n] > zCut && axis === 'x')) continue;
      const sp = area > 0 ? ax[n] * rho0 / rhoOf(p[s]) / area : 0, sct = sections[plane[n]];
      if (area > sct.area) { sct.area = area; sct.speed = sp; }
    }
    for (let pl = 0; pl < NPL; pl++) { speeds.array[pl] = sections[pl].speed; maxSpeed = Math.max(maxSpeed, Math.abs(sections[pl].speed)); }
    // (apply: false, or a liquid made without airPressure: measured only)
    if (o.apply !== false && liquid.setAirPressure && liquid.buffers?.airPressure !== null) liquid.setAirPressure(pressure);

    // for the next update
    const Pend = new Float64Array(nn); for (let s2 = 0; s2 < na; s2++) Pend[act[s2]] = p[s2];
    prev = { n: nn, M: Mend, V: Float64Array.from(V), P: Pend, cells, start, count, air, ea, eb, eArea };
    const t = prevLab; prevLab = lab; lab = t;
    // each region at pressure: its air (m^3), its mass (m^3 at p0), its pressure's range (Pa), its openings (m^2)
    const reg = new Map();
    for (let s2 = 0; s2 < na; s2++) {
      const n = act[s2], r = find(n), dp = p[s2] - p0;
      if (!active[n]) continue;
      if (!reg.has(r)) reg.set(r, { volume: 0, mass: 0, dpMax: -Infinity, dpMin: Infinity, open: 0, nodes: 0 });
      const g2 = reg.get(r); g2.volume += V[n]; g2.mass += Mend[n]; g2.dpMax = Math.max(g2.dpMax, dp); g2.dpMin = Math.min(g2.dpMin, dp); g2.open += Ao[s2]; g2.nodes++;
    }
    Object.assign(stats, { nodes: nn, regions, trapped, maxDp, minDp, maxJet, maxSpeed, mass, escaped, lost, born, newton: it, list: [...reg.values()].sort((a, b) => b.volume - a.volume) });
    return stats;
  }
  const outside = o.outside ?? (() => vec3(0));
  const org = liquid.U.origin;
  const wind = (pt, tt) => {
    const u = axis === 'x' ? pt.x.sub(org.x) : pt.z.sub(org.z);
    const i = int(floor(u.div(dx))).clamp(0, NPL - 1), sp = speeds.element(i);
    const covered = float(0).toVar();
    for (let k = 1; k <= Math.ceil(reach / dx); k += 2) covered.assign(max(covered, liquid.densityNode(pt.add(vec3(0, k * dx, 0)))));
    return select(covered.greaterThan(0.5).and(sp.notEqual(0)), axis === 'x' ? vec3(sp, 0, 0) : vec3(0, 0, sp), outside(pt, tt));
  };
  // what the air keeps from update to update, for daedala/solvers/run-state (the pressure is given to the liquid again: it
  // goes to the GPU at the liquid's next pass, as it would have)
  const runState = {
    // (copies both ways: the arrays here are written again at the next update)
    get: () => structuredClone({ prev, prevLab, escaped, lost, born, pressure, speeds: Array.from(speeds.array) }),
    set(v) {
      if (v.pressure.length !== N) throw new Error(`runState: the state has ${v.pressure.length} cells, this region ${N}`);
      ({ prev, prevLab } = structuredClone({ prev: v.prev, prevLab: v.prevLab })); lab = new Int32Array(N); ({ escaped, lost, born } = v); pressure.set(v.pressure);
      v.speeds.forEach((s, i) => { speeds.array[i] = s; });
      if (o.apply !== false && liquid.setAirPressure && liquid.buffers?.airPressure !== null) liquid.setAirPressure(pressure);
    },
  };
  return { update, pressure, sections, stats, wind, U: { speeds }, runState };
}
