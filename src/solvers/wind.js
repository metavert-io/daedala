// Wind over terrain on the GPU: a steady 3D wind field over a height field (and solid cells from meshes), cheap enough to
// solve again in a page when the wind turns, and the same solver headless in Daedala's wind op.
//
// The model is mass-consistent (the diagnostic models of Sherman 1978 and WindNinja, Forthofer et al. 2014): start from
// the free wind with a boundary-layer profile over the ground, then find the nearest field with no divergence that does not
// pass through the ground, the closeness weighted so that vertical changes cost (stability)^2 times horizontal ones. That
// is a Poisson equation for a multiplier, solved by multigrid (red-black Gauss-Seidel V-cycles, semi-coarsened where the
// grid is anisotropic) on a staggered grid. With stability 1 it is potential flow: speed-up over crests (about H / a at a
// low hill's top, Jackson and Hunt), slowing at the foot; stable air (stability > 1) goes round rather than over: it is
// channelled along valleys and squeezed through cols.
//
// Potential flow never separates, so the lee is modelled: a crest whose lee falls away more steeply than `separate`
// degrees sheds a dividing streamline that descends at `descent` degrees until it meets the ground again (reattachment
// about 1 / tan(descent) crest heights downwind). The air under it is a separation bubble: the outer flow is solved round
// it (the bubble as a displacement body, as in viscous-inviscid interaction), and inside it the air turns over, back
// toward the crest near the ground at up to `reverse` times the speed above the bubble, climbing the lee slope.
//
// createWind(renderer, {
//   nx, ny, nz, dx, dy (default dx), origin: [x, y, z] (world corner of the box),
//   ground: Float32Array(nx * nz) world heights at the column centres (index k * nx + i),
//   solid: optional Float32Array(nx * ny * nz), 1 for cells inside meshes (rock faces, seracs, buildings),
//   stability: 1, profile: { z0: 0.003 (m, roughness), depth: 200 (m: the free wind above this height over the ground) }
//     (depth 0: uniform),
//   separate: 22 (deg), descent: 10 (deg), reverse: 0.3, reach: 1200 (m, the longest bubble looked for), sides: 'open' |
//   'closed-z' (z faces closed: an infinite ridge along z, for tests), cycles: 12,
//   gust: { intensity: 0.2, scale: 120 (m) },
// })
// -> { solve({ toward }) (dispatches; a page sees the new field from the next frame), U: { speed, ... }, windNode(p) (TSL vec3,
//      m/s with gusts), meanNode(p) (no gusts), texture (3D: unit-speed u, v, w and a flag: 1 bubble, 0 air, -1 solid),
//      setTime(t), readback() -> snapshot, windAt(x, y, z, t, out?) (CPU, needs a snapshot), sampleMean(snapshot, x, y, z),
//      residual() (max |div| over the air cells, per unit speed, 1/s, after a readback), dims, dx, dy, origin }
import * as THREE from 'three/webgpu';
import {
  Fn, If, Loop, float, int, vec2, vec3, vec4, uvec3, instancedArray, instanceIndex, uniform, storageBarrier, clamp, max, min, abs,
  select, mix, sin, log, texture3D, textureStore, smoothstep, pow, floor,
} from 'three/tsl';

const AIR = 0, SOLID = 1, BUBBLE = 2;

// Gusts: frozen turbulence carried with the mean wind (Taylor), three waves across and along it. The phases are kept on the
// CPU in double precision (wrapped) and passed to the GPU, so the CPU twin and the GPU agree at any time.
const GUST_WAVES = [
  { len: 1.0, ang: 0.0, amp: 0.55, cross: 0.0, up: 0.0 },
  { len: 0.61, ang: 1.1, amp: 0.3, cross: 0.35, up: 0.0 },
  { len: 1.7, ang: -0.6, amp: 0.25, cross: 0.0, up: 0.15 },
];
export function gustPhases(toward, speed, scale, t) {
  const a = toward * Math.PI / 180, out = [];
  for (const w of GUST_WAVES) {
    const L = w.len * scale, b = a + w.ang, kx = Math.cos(b) * 2 * Math.PI / L, kz = Math.sin(b) * 2 * Math.PI / L;
    // the pattern moves downwind at 0.8 of the wind's speed: phase = k . (p - c t)
    const shift = (kx * Math.cos(a) + kz * Math.sin(a)) * 0.8 * speed * t;
    out.push(kx, kz, ((shift % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI));
  }
  return out;
}

export function createWind(renderer, o) {
  const NX = o.nx, NY = o.ny, NZ = o.nz, NC = NX * NY * NZ, NCOL = NX * NZ, dx = o.dx, dy = o.dy ?? o.dx;
  const org = o.origin ?? [0, 0, 0];
  if (!(NX >= 2 && NY >= 2 && NZ >= 1 && dx > 0 && dy > 0)) throw new Error('createWind: needs nx, ny >= 2, nz >= 1 and dx, dy > 0');
  if (!o.ground || o.ground.length !== NCOL) throw new Error(`createWind: ground needs ${NCOL} heights (one per column, k * nx + i)`);
  const S = o.stability ?? 1, Tv = 1 / (S * S);
  const prof = o.profile ?? {};
  const closedZ = o.sides === 'closed-z';
  const gust = { intensity: o.gust?.intensity ?? 0.2, scale: o.gust?.scale ?? 120 };
  const U = {
    speed: uniform(o.speed ?? 10), dir: uniform(new THREE.Vector2(1, 0)), time: uniform(0), gust: uniform(gust.intensity),
    tanSep: uniform(Math.tan((o.separate ?? 22) * Math.PI / 180)), tanDesc: uniform(Math.tan((o.descent ?? 10) * Math.PI / 180)),
    reverse: uniform(o.reverse ?? 0.3), z0: uniform(prof.z0 ?? 0.003), depth: uniform(prof.depth ?? 200),
    gk: uniform(new THREE.Matrix3()),   // per wave: kx, kz, phase
  };
  const reach = o.reach ?? 1200, scanStep = dx * 0.5, NS = Math.max(4, Math.ceil(reach / scanStep)), leeProbe = Math.max(2 * dx, 10);

  // ---- buffers
  const ground = instancedArray(Float32Array.from(o.ground), 'float').toReadOnly();
  const extra = instancedArray(o.solid ? Float32Array.from(o.solid) : new Float32Array(1), 'float').toReadOnly();
  const hasExtra = !!o.solid;
  const ctype = instancedArray(NC, 'float');
  const colInfo = instancedArray(NCOL, 'vec4');   // bubble top, distance from its crest, crest height, -
  const colEdge = instancedArray(NCOL, 'vec4');   // the velocity just above the bubble (unit speed), and that height
  const FD = [[NX + 1, NY, NZ], [NX, NY + 1, NZ], [NX, NY, NZ + 1]], FN = FD.map(d => d[0] * d[1] * d[2]), FO = [0, FN[0], FN[0] + FN[1]];
  const NF = FN[0] + FN[1] + FN[2];
  const F0 = instancedArray(NF, 'float'), F = instancedArray(NF, 'float');
  const vel = instancedArray(NC, 'vec4');
  const tex = new THREE.Storage3DTexture(NX, NY, NZ);
  tex.type = THREE.HalfFloatType; tex.format = THREE.RGBAFormat; tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.ClampToEdgeWrapping;

  const coordsOf = (A, B) => { const id = int(instanceIndex), k = id.div(A * B), r = id.sub(k.mul(A * B)); return [r.mod(A), r.div(A), k]; };
  const cid = (i, j, k) => i.add(j.mul(NX)).add(k.mul(NX * NY));
  const inGrid = (i, j, k) => i.greaterThanEqual(0).and(i.lessThan(NX)).and(j.greaterThanEqual(0)).and(j.lessThan(NY)).and(k.greaterThanEqual(0)).and(k.lessThan(NZ));
  const fid = (a, i, j, k) => int(FO[a]).add(i).add(j.mul(FD[a][0])).add(k.mul(FD[a][0] * FD[a][1]));
  // the ground between column centres, bilinear (clamped at the edges), at world x, z
  const groundAt = (x, z) => {
    const gx = clamp(x.sub(org[0]).div(dx).sub(0.5), 0, NX - 1), gz = clamp(z.sub(org[2]).div(dx).sub(0.5), 0, NZ - 1);
    const i0 = min(int(floor(gx)), NX - 2 >= 0 ? Math.max(0, NX - 2) : 0), k0 = min(int(floor(gz)), Math.max(0, NZ - 2));
    const tx = clamp(gx.sub(float(i0)), 0, 1), tz = clamp(gz.sub(float(k0)), 0, 1);
    const i1 = min(i0.add(1), NX - 1), k1 = min(k0.add(1), NZ - 1);
    const g = (i, k) => ground.element(i.add(k.mul(NX)));
    return mix(mix(g(i0, k0), g(i1, k0), tx), mix(g(i0, k1), g(i1, k1), tx), tz);
  };
  // boundary-layer profile: 1 above depth, a log law below it
  const profile = zagl => {
    const z = max(zagl, 0);
    return select(U.depth.greaterThan(0), min(float(1), log(z.div(U.z0).add(1)).div(log(U.depth.div(U.z0).add(1)))), float(1));
  };

  // ---- 1. the lee: per column, the highest dividing streamline from a separating crest upwind
  const shelterPass = Fn(() => {
    const col = int(instanceIndex), i = col.mod(NX), k = col.div(NX);
    const x = float(org[0]).add(float(i).add(0.5).mul(dx)), z = float(org[2]).add(float(k).add(0.5).mul(dx));
    const hs = float(-1e9).toVar(), dB = float(0).toVar(), hC = float(0).toVar();
    Loop({ start: int(1), end: int(NS + 1), type: 'int', condition: '<', name: 's' }, ({ s }) => {
      const d = float(s).mul(scanStep), px = x.sub(U.dir.x.mul(d)), pz = z.sub(U.dir.y.mul(d));
      const hP = groundAt(px, pz), hL = groundAt(px.add(U.dir.x.mul(leeProbe)), pz.add(U.dir.y.mul(leeProbe)));
      If(hP.sub(hL).div(leeProbe).greaterThan(U.tanSep), () => {
        const c = hP.sub(d.mul(U.tanDesc));
        If(c.greaterThan(hs), () => { hs.assign(c); dB.assign(d); hC.assign(hP); });
      });
    });
    colInfo.element(col).assign(vec4(hs, dB, hC, 0));
  })().compute(NCOL);

  // ---- 2. cells: ground, meshes, bubble, air
  const classify = Fn(() => {
    const [i, j, k] = coordsOf(NX, NY), col = i.add(k.mul(NX));
    const y = float(org[1]).add(float(j).add(0.5).mul(dy));
    const t = float(AIR).toVar();
    If(y.lessThan(ground.element(col)), () => { t.assign(SOLID); });
    if (hasExtra) If(extra.element(instanceIndex).greaterThan(0.5), () => { t.assign(SOLID); });
    If(t.equal(AIR).and(y.lessThan(colInfo.element(col).x)), () => { t.assign(BUBBLE); });
    ctype.element(instanceIndex).assign(t);
  })().compute(NC);
  // a cell's type; outside the grid: air (open) except below the floor (solid) and beyond closed z sides
  const typeAt = (i, j, k) => {
    let out = select(j.lessThan(0), float(SOLID), float(AIR));
    if (closedZ) out = select(k.lessThan(0).or(k.greaterThanEqual(NZ)), float(SOLID), out);
    return select(inGrid(i, j, k), ctype.element(cid(clamp(i, 0, NX - 1), clamp(j, 0, NY - 1), clamp(k, 0, NZ - 1))), out);
  };

  // ---- 3. the first guess on the faces: the free wind with its profile over the ground, nothing through solids
  const initFaces = a => Fn(() => {
    const [i, j, k] = coordsOf(FD[a][0], FD[a][1]), ijk = [i, j, k];
    const lo = ijk.map((v, c) => (c === a ? v.sub(1) : v));
    const tA = typeAt(...lo), tB = typeAt(i, j, k);
    const val = float(0).toVar();
    if (a !== 1) {
      // horizontal faces: the profile at the face's height over the mean of the two columns' ground
      const ia = clamp(lo[0], 0, NX - 1), ka = clamp(lo[2], 0, NZ - 1), ib = clamp(i, 0, NX - 1), kb = clamp(k, 0, NZ - 1);
      const g = ground.element(ia.add(ka.mul(NX))).add(ground.element(ib.add(kb.mul(NX)))).mul(0.5);
      const y = float(org[1]).add(float(j).add(0.5).mul(dy));
      If(tA.equal(AIR).and(tB.equal(AIR)), () => { val.assign(profile(y.sub(g)).mul(a === 0 ? U.dir.x : U.dir.y)); });
    }
    F0.element(fid(a, i, j, k)).assign(val);
  })().compute(FN[a]);

  // ---- 4. the multiplier's equation: coef . (2 l - l+ - l-) = div0 dx^2 on air cells. Coefs: x and z 1, y Tv (dx / dy)^2.
  const coef0 = [1, Tv * (dx / dy) ** 2, 1];
  const L = [{ dims: [NX, NY, NZ], coarse: [false, false, false], coef: coef0, buf: instancedArray(NC, 'vec4') }];
  while (true) {
    const d = L[L.length - 1].dims, c = L[L.length - 1].coef;
    // (an axis halves only while it is even, so every level's box is the same box and its open faces stay where they are)
    const can = d.map(v => v >= 4 && v % 2 === 0), maxC = Math.max(...c.filter((_, a) => can[a]), 0);
    const cz = can.map((ok, a) => ok && c[a] >= maxC / 2.5);
    if (!cz.some(Boolean) || d[0] * d[1] * d[2] <= 96 || L.length >= (o.maxLevels ?? 12)) break;
    const nd = d.map((v, a) => (cz[a] ? Math.ceil(v / 2) : v)), coef = c.map((v, a) => (cz[a] ? v / 4 : v));
    L.push({ dims: nd, coarse: cz, coef, buf: instancedArray(nd[0] * nd[1] * nd[2], 'vec4') });
  }
  const lid = (l, i, j, k) => i.add(j.mul(L[l].dims[0])).add(k.mul(L[l].dims[0] * L[l].dims[1]));
  const lin = (l, i, j, k) => { const [A, B, C] = L[l].dims; return i.greaterThanEqual(0).and(i.lessThan(A)).and(j.greaterThanEqual(0)).and(j.lessThan(B)).and(k.greaterThanEqual(0)).and(k.lessThan(C)); };
  const lcl = (l, i, j, k) => { const [A, B, C] = L[l].dims; return lid(l, clamp(i, 0, A - 1), clamp(j, 0, B - 1), clamp(k, 0, C - 1)); };
  const lcount = l => L[l].dims[0] * L[l].dims[1] * L[l].dims[2];
  const add3 = (ijk, a, d) => ijk.map((v, c) => (c === a ? v.add(d) : v));
  // beyond the grid: open (Dirichlet, counts in the diagonal) except the floor and closed z sides
  const outsideOpen = (a, s) => !(a === 1 && s < 0) && !(closedZ && a === 2);
  const level0 = Fn(() => {
    const [i, j, k] = coordsOf(NX, NY), ijk = [i, j, k], me = L[0].buf.element(instanceIndex);
    const t = ctype.element(instanceIndex), diag = float(0).toVar(), div = float(0).toVar();
    If(t.equal(AIR), () => {
      for (let a = 0; a < 3; a++) for (const s of [-1, 1]) {
        const n = add3(ijk, a, s), out = s > 0 ? n[a].greaterThanEqual(L[0].dims[a]) : n[a].lessThan(0);
        // (an open side: the multiplier is 0 on the box's face, half a cell out: a ghost of minus this cell's, twice the coef)
        const ok = select(out, float(outsideOpen(a, s) ? 2 : 0), select(typeAt(...n).equal(AIR), float(1), float(0)));
        diag.addAssign(ok.mul(coef0[a]));
      }
      const h = [dx, dy, dx];
      for (let a = 0; a < 3; a++) {
        const hi = add3(ijk, a, 1);
        div.addAssign(F0.element(fid(a, ...hi)).sub(F0.element(fid(a, i, j, k))).div(h[a]));
      }
    });
    me.assign(vec4(0, div.mul(dx * dx), 0, select(t.equal(AIR).and(diag.greaterThan(0)), diag, float(-1))));
  })().compute(NC);
  const kids = l => L[l].coarse.map(c => (c ? [0, 1] : [0]));
  const coarseAir = (l, i, j, k) => {
    const air = int(0).toVar(), cz = L[l].coarse, [KA, KB, KC] = kids(l);
    for (const a of KA) for (const b of KB) for (const c of KC) {
      const ci = cz[0] ? i.mul(2).add(a) : i, cj = cz[1] ? j.mul(2).add(b) : j, ck = cz[2] ? k.mul(2).add(c) : k;
      If(lin(l - 1, ci, cj, ck), () => { If(L[l - 1].buf.element(lid(l - 1, ci, cj, ck)).w.greaterThan(0), () => { air.addAssign(1); }); });
    }
    return air.greaterThan(0);
  };
  const buildLevel = l => Fn(() => {
    const [i, j, k] = coordsOf(L[l].dims[0], L[l].dims[1]), ijk = [i, j, k];
    const isAir = coarseAir(l, i, j, k).toVar(), diag = float(0).toVar();
    If(isAir, () => {
      for (let a = 0; a < 3; a++) for (const s of [-1, 1]) {
        const n = add3(ijk, a, s), out = s > 0 ? n[a].greaterThanEqual(L[l].dims[a]) : n[a].lessThan(0);
        const ok = select(out, float(outsideOpen(a, s) ? 2 : 0), select(coarseAir(l, ...n), float(1), float(0)));
        diag.addAssign(ok.mul(L[l].coef[a]));
      }
    });
    L[l].buf.element(instanceIndex).assign(vec4(0, 0, 0, select(isAir.and(diag.greaterThan(0)), diag, float(-1))));
  })().compute(lcount(l));
  const nbSum = (l, ijk) => {
    const s = float(0).toVar();
    for (let a = 0; a < 3; a++) for (const d of [-1, 1]) {
      const n = add3(ijk, a, d), id = lcl(l, ...n), cf = L[l].coef[a];
      If(lin(l, ...n), () => { const nb = L[l].buf.element(id); If(nb.w.greaterThan(0), () => { s.addAssign(nb.x.mul(cf)); }); });
    }
    return s;
  };
  const smooth = (l, colour) => Fn(() => {
    const [i, j, k] = coordsOf(L[l].dims[0], L[l].dims[1]), me = L[l].buf.element(instanceIndex);
    If(me.w.greaterThan(0).and(i.add(j).add(k).mod(2).equal(colour)), () => { me.x.assign(me.y.add(nbSum(l, [i, j, k])).div(me.w)); });
  })().compute(lcount(l));
  const residual = l => Fn(() => {
    const [i, j, k] = coordsOf(L[l].dims[0], L[l].dims[1]), me = L[l].buf.element(instanceIndex);
    me.z.assign(select(me.w.greaterThan(0), me.y.sub(me.w.mul(me.x)).add(nbSum(l, [i, j, k])), float(0)));
  })().compute(lcount(l));
  const restrict = l => Fn(() => {
    const [i, j, k] = coordsOf(L[l].dims[0], L[l].dims[1]), cz = L[l].coarse, me = L[l].buf.element(instanceIndex), s = float(0).toVar();
    const span = a => (cz[a] ? [[-1, 0.25], [0, 0.75], [1, 0.75], [2, 0.25]] : [[0, 1]]);
    If(me.w.greaterThan(0), () => {
      for (const [oa, wa] of span(0)) for (const [ob, wb] of span(1)) for (const [oc, wc] of span(2)) {
        const fi = cz[0] ? i.mul(2).add(oa) : i, fj = cz[1] ? j.mul(2).add(ob) : j, fk = cz[2] ? k.mul(2).add(oc) : k;
        If(lin(l - 1, fi, fj, fk), () => { s.addAssign(L[l - 1].buf.element(lid(l - 1, fi, fj, fk)).z.mul(wa * wb * wc)); });
      }
    });
    me.assign(vec4(0, s.mul(1 / 2 ** cz.filter(Boolean).length), 0, me.w));
  })().compute(lcount(l));
  const prolong = l => Fn(() => {
    const [i, j, k] = coordsOf(L[l].dims[0], L[l].dims[1]), cz = L[l + 1].coarse, me = L[l].buf.element(instanceIndex);
    If(me.w.greaterThan(0), () => {
      const ax = [i, j, k].map((v, a) => (cz[a] ? { p: v.div(2), s: v.mod(2).mul(2).sub(1), w: [[0, 0.75], [1, 0.25]] } : { p: v, s: null, w: [[0, 1]] }));
      const s = float(0).toVar();
      for (const [a, wa] of ax[0].w) for (const [b, wb] of ax[1].w) for (const [c, wc] of ax[2].w) {
        const ci = a ? ax[0].p.add(ax[0].s) : ax[0].p, cj = b ? ax[1].p.add(ax[1].s) : ax[1].p, ck = c ? ax[2].p.add(ax[2].s) : ax[2].p;
        If(lin(l + 1, ci, cj, ck), () => { const nb = L[l + 1].buf.element(lid(l + 1, ci, cj, ck)); If(nb.w.greaterThan(0), () => { s.addAssign(nb.x.mul(wa * wb * wc)); }); });
      }
      me.x.addAssign(s);
    });
  })().compute(lcount(l));
  const CWG = 256, SWEEPS = o.coarseSweeps ?? 40;
  const coarsest = l => Fn(() => {
    const [A, B] = L[l].dims, N = lcount(l);
    const sweep = colour => {
      Loop({ start: int(instanceIndex), end: int(N), type: 'int', condition: '<', update: CWG, name: 'ci' }, ({ ci }) => {
        const k = ci.div(A * B), r = ci.sub(k.mul(A * B)), j = r.div(A), i = r.mod(A), me = L[l].buf.element(ci);
        If(me.w.greaterThan(0).and(i.add(j).add(k).mod(2).equal(colour)), () => { me.x.assign(me.y.add(nbSum(l, [i, j, k])).div(me.w)); });
      });
      storageBarrier();
    };
    Loop({ start: int(0), end: int(SWEEPS), type: 'int', condition: '<', name: 'cs' }, () => { sweep(0); sweep(1); });
  })().compute(CWG, [CWG]);
  const LAST = L.length - 1;
  const P = L.map((_, l) => ({ red: smooth(l, 0), black: smooth(l, 1), residual: residual(l), restrict: l > 0 ? restrict(l) : null, prolong: l < LAST ? prolong(l) : null, build: l > 0 ? buildLevel(l) : null, coarsest: l === LAST ? coarsest(l) : null }));
  const vcycle = [];
  (function down(l) {
    if (l === LAST) { vcycle.push(P[l].coarsest); return; }
    vcycle.push(P[l].red, P[l].black, P[l].red, P[l].black, P[l].residual, P[l + 1].restrict);
    down(l + 1);
    vcycle.push(P[l].prolong, P[l].black, P[l].red, P[l].black, P[l].red);
  })(0);

  // ---- 5. the corrected faces: u = u0 + T grad(multiplier) between air cells (0 beyond the open sides)
  // the multiplier at a cell; beyond an open side the ghost's, minus the cell inside's (0 on the face)
  const lam = (i, j, k) => {
    const id = cid(clamp(i, 0, NX - 1), clamp(j, 0, NY - 1), clamp(k, 0, NZ - 1)), me = L[0].buf.element(id);
    const x = select(me.w.greaterThan(0), me.x, float(0));
    return select(inGrid(i, j, k), x, x.negate());
  };
  const applyFaces = a => Fn(() => {
    const [i, j, k] = coordsOf(FD[a][0], FD[a][1]), ijk = [i, j, k], lo = ijk.map((v, c) => (c === a ? v.sub(1) : v));
    const tA = typeAt(...lo), tB = typeAt(i, j, k), f = fid(a, i, j, k);
    const T = a === 1 ? Tv : 1, h = a === 1 ? dy : dx;
    F.element(f).assign(select(tA.equal(AIR).and(tB.equal(AIR)), F0.element(f).add(lam(i, j, k).sub(lam(...lo)).mul(T / h)), float(0)));
  })().compute(FN[a]);

  // ---- 6. the bubbles' edges: per column, the velocity in the first air cell above the bubble
  const centreOf = (i, j, k) => vec3(
    F.element(fid(0, i, j, k)).add(F.element(fid(0, i.add(1), j, k))).mul(0.5),
    F.element(fid(1, i, j, k)).add(F.element(fid(1, i, j.add(1), k))).mul(0.5),
    F.element(fid(2, i, j, k)).add(F.element(fid(2, i, j, k.add(1)))).mul(0.5));
  const edgePass = Fn(() => {
    const col = int(instanceIndex), i = col.mod(NX), k = col.div(NX);
    const e = vec4(U.dir.x, 0, U.dir.y, 0).toVar(), seen = int(0).toVar(), found = int(0).toVar();
    Loop({ start: int(0), end: int(NY), type: 'int', condition: '<', name: 'j' }, ({ j }) => {
      const t = ctype.element(cid(i, j, k));
      If(t.equal(BUBBLE), () => { seen.assign(1); });
      If(seen.equal(1).and(found.equal(0)).and(t.equal(AIR)), () => { found.assign(1); e.assign(vec4(centreOf(i, j, k), float(org[1]).add(float(j).add(0.5).mul(dy)))); });
    });
    colEdge.element(col).assign(e);
  })().compute(NCOL);

  // ---- 7. velocities at the cell centres (unit speed): averaged faces in the air, the overturning roll in bubbles, and in
  // solid cells under the air the velocity of the air just above (so samples near the ground read the surface wind)
  const centrePass = Fn(() => {
    const [i, j, k] = coordsOf(NX, NY), col = i.add(k.mul(NX)), t = ctype.element(instanceIndex);
    const v = vec4(0, 0, 0, -1).toVar();
    If(t.equal(AIR), () => { v.assign(vec4(centreOf(i, j, k), 0)); });
    If(t.equal(BUBBLE), () => {
      const info = colInfo.element(col), E = colEdge.element(col), g = ground.element(col);
      const y = float(org[1]).add(float(j).add(0.5).mul(dy));
      const H = max(info.x.sub(g), 1e-3), eta = clamp(y.sub(g).div(H), 0, 1);
      const rest = H.div(U.tanDesc), s = info.y.div(info.y.add(rest)), along = pow(max(sin(s.mul(Math.PI)), 0), 0.6);
      const eh = vec2(E.x, E.z), sp = max(eh.length(), 1e-4), dir = eh.div(sp);
      const eta0 = 0.55;
      const back = U.reverse.negate().mul(along).mul(float(1).sub(eta.div(eta0))).mul(min(float(1), eta.div(0.12).add(0.35)));
      const fwd = pow(clamp(eta.sub(eta0).div(1 - eta0), 0, 1), 2);
      const ua = select(eta.lessThan(eta0), back, fwd).mul(sp);
      // the ground's slope along the wind: the reverse flow climbs the lee
      const iA = clamp(i.add(1), 0, NX - 1), iB = clamp(i.sub(1), 0, NX - 1), kA = clamp(k.add(1), 0, NZ - 1), kB = clamp(k.sub(1), 0, NZ - 1);
      const gx = ground.element(iA.add(k.mul(NX))).sub(ground.element(iB.add(k.mul(NX)))).div(max(float(iA.sub(iB)), 1).mul(dx));
      const gz = ground.element(i.add(kA.mul(NX))).sub(ground.element(i.add(kB.mul(NX)))).div(max(float(kA.sub(kB)), 1).mul(dx));
      const slope = gx.mul(dir.x).add(gz.mul(dir.y));
      const vy = mix(ua.mul(slope), ua.mul(U.tanDesc.negate()), smoothstep(0.0, 1.0, eta));
      v.assign(vec4(dir.x.mul(ua), vy, dir.y.mul(ua), 1));
    });
    vel.element(instanceIndex).assign(v);
  })().compute(NC);
  const fillPass = Fn(() => {
    // solid cells: the nearest air or bubble cell above them in the column
    const [i, j, k] = coordsOf(NX, NY), me = vel.element(instanceIndex);
    If(me.w.lessThan(-0.5), () => {
      const got = int(0).toVar();
      Loop({ start: j.add(1), end: int(NY), type: 'int', condition: '<', name: 'jj' }, ({ jj }) => {
        const nb = vel.element(cid(i, jj, k));
        If(got.equal(0).and(nb.w.greaterThan(-0.5)), () => { got.assign(1); me.assign(vec4(nb.xyz, -1)); });
      });
    });
    textureStore(tex, uvec3(i, j, k), me).toWriteOnly();
  })().compute(NC);

  const buildPasses = P.slice(1).map(p => p.build);
  const cycles = o.cycles ?? 16;
  let solved = false, lastToward = null;

  /** Solve for a wind blowing toward `toward` degrees (0 = +x, 90 = +z); a page sees it from its next frame. */
  function solve({ toward = 0 } = {}) {
    const a = toward * Math.PI / 180;
    U.dir.value.set(Math.cos(a), Math.sin(a));
    lastToward = toward;
    const passes = [shelterPass, classify, initFaces(0), initFaces(1), initFaces(2), level0, ...buildPasses];
    for (let c = 0; c < cycles; c++) passes.push(...vcycle);
    passes.push(applyFaces(0), applyFaces(1), applyFaces(2), edgePass, centrePass, fillPass);
    renderer.compute(passes);
    solved = true;
    setTime(U.time.value);
  }
  function setTime(t) {
    U.time.value = t;
    const ph = gustPhases(lastToward ?? 0, U.speed.value, gust.scale, t);
    U.gk.value.fromArray(ph);
  }

  // gusts in TSL: a speed factor and a crosswind and vertical part (unit speed)
  const gustTerms = p => {
    let m = float(1), cr = float(0), up = float(0);
    GUST_WAVES.forEach((w, q) => {
      const e = U.gk.element(q), ph = p.x.mul(e.x).add(p.z.mul(e.y)).sub(e.z), sn = sin(ph);
      m = m.add(sn.mul(U.gust.mul(w.amp)));
      if (w.cross) cr = cr.add(sin(ph.add(1.3)).mul(U.gust.mul(w.cross)));
      if (w.up) up = up.add(sin(ph.add(0.7)).mul(U.gust.mul(w.up)));
    });
    return { m: max(m, 0), cr, up };
  };
  const gridUVW = p => p.sub(vec3(...org)).div(vec3(dx * NX, dy * NY, dx * NZ));
  /** TSL: the mean wind at world point p (m/s, no gusts). */
  const meanNode = p => texture3D(tex, gridUVW(p), float(0)).xyz.mul(U.speed);
  /** TSL: the wind at world point p, m/s, gusts included. */
  const windNode = p => {
    const mean = meanNode(p), g = gustTerms(p), sp = mean.length();
    const cross = vec3(U.dir.y.negate(), 0, U.dir.x);
    return mean.mul(g.m).add(cross.mul(g.cr.mul(sp))).add(vec3(0, 1, 0).mul(g.up.mul(sp)));
  };
  /** TSL: the gusts' speed factor at p (about 1 +- the intensity). */
  const gustNode = p => gustTerms(p).m;
  /** TSL: the flag at p: 1 in a lee bubble, 0 in the open, -1 under the ground. */
  const flagNode = p => texture3D(tex, gridUVW(p), float(0)).w;

  // ---- CPU twin
  async function readback() {
    const raw = new Float32Array(await renderer.getArrayBufferAsync(vel.value));
    return { vel: raw.slice(0, NC * 4), toward: lastToward, dims: [NX, NY, NZ], dx, dy, origin: org.slice() };
  }
  /** The mean wind at unit speed from a snapshot, trilinear between cell centres (clamped at the box's sides). */
  function sampleMean(snap, x, y, z, out = [0, 0, 0, 0]) {
    const gx = Math.min(NX - 1, Math.max(0, (x - org[0]) / dx - 0.5)), gy = Math.min(NY - 1, Math.max(0, (y - org[1]) / dy - 0.5)), gz = Math.min(NZ - 1, Math.max(0, (z - org[2]) / dx - 0.5));
    const i0 = Math.min(Math.floor(gx), Math.max(0, NX - 2)), j0 = Math.min(Math.floor(gy), Math.max(0, NY - 2)), k0 = Math.min(Math.floor(gz), Math.max(0, NZ - 2));
    const tx = Math.min(1, gx - i0), ty = Math.min(1, gy - j0), tz = Math.min(1, gz - k0);
    out[0] = out[1] = out[2] = out[3] = 0;
    for (let c = 0; c < 8; c++) {
      const a = c & 1, b = (c >> 1) & 1, e = (c >> 2) & 1;
      const ii = Math.min(i0 + a, NX - 1), jj = Math.min(j0 + b, NY - 1), kk = Math.min(k0 + e, NZ - 1);
      const w = (a ? tx : 1 - tx) * (b ? ty : 1 - ty) * (e ? tz : 1 - tz), q = (ii + NX * (jj + NY * kk)) * 4;
      out[0] += w * snap.vel[q]; out[1] += w * snap.vel[q + 1]; out[2] += w * snap.vel[q + 2]; out[3] += w * snap.vel[q + 3];
    }
    return out;
  }
  let snapshot = null;
  const tmp = [0, 0, 0, 0];
  /** The wind at (x, y, z) at time t, m/s, gusts included (needs a readback: setSnapshot or await readback first). */
  function windAt(x, y, z, t, out = [0, 0, 0]) {
    if (!snapshot) { out[0] = out[1] = out[2] = 0; return out; }
    const m = sampleMean(snapshot, x, y, z, tmp), sp = U.speed.value;
    const ph = gustPhases(snapshot.toward ?? 0, sp, gust.scale, t), I = U.gust.value;
    let f = 1, cr = 0, up = 0;
    GUST_WAVES.forEach((w, q) => {
      const p = x * ph[q * 3] + z * ph[q * 3 + 1] - ph[q * 3 + 2], s = Math.sin(p);
      f += s * I * w.amp; if (w.cross) cr += Math.sin(p + 1.3) * I * w.cross; if (w.up) up += Math.sin(p + 0.7) * I * w.up;
    });
    f = Math.max(f, 0);
    const a = (snapshot.toward ?? 0) * Math.PI / 180, mx = m[0] * sp, my = m[1] * sp, mz = m[2] * sp, mag = Math.hypot(mx, my, mz);
    out[0] = mx * f - Math.sin(a) * cr * mag; out[1] = my * f + up * mag; out[2] = mz * f + Math.cos(a) * cr * mag;
    return out;
  }
  /** The largest |div u| over air cells (unit speed, 1/s) and the mean |u0 div| scale, read back (for tests). */
  async function residualCheck() {
    const f = new Float32Array(await renderer.getArrayBufferAsync(F.value)), t = new Float32Array(await renderer.getArrayBufferAsync(ctype.value));
    const fu = (i, j, k) => f[FO[0] + i + (NX + 1) * (j + NY * k)], fv = (i, j, k) => f[FO[1] + i + NX * (j + (NY + 1) * k)], fw = (i, j, k) => f[FO[2] + i + NX * (j + NY * k)];
    let worst = 0, air = 0;
    for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
      if (t[i + NX * (j + NY * k)] !== AIR) continue; air++;
      const d = (fu(i + 1, j, k) - fu(i, j, k)) / dx + (fv(i, j + 1, k) - fv(i, j, k)) / dy + (fw(i, j, k + 1) - fw(i, j, k)) / dx;
      worst = Math.max(worst, Math.abs(d));
    }
    return { maxDiv: worst, air, levels: L.map(l => ({ dims: l.dims, coef: l.coef })) };
  }

  return {
    solve, setTime, U, windNode, meanNode, flagNode, gustNode, texture: tex, readback, sampleMean, windAt, residualCheck,
    setSnapshot(s) { snapshot = s; }, get snapshot() { return snapshot; }, get solved() { return solved; },
    dims: [NX, NY, NZ], dx, dy, origin: org.slice(), buffers: { vel, ctype, colInfo, faces: F },
  };
}

// ---- CPU helpers over a height field (row-major k * nx + i, cell centres at origin + (i + 0.5) dx), for the ops and checks

/** A bilinear sampler between cell centres, clamped at the edges: (x, z) -> height. */
export function heightSampler(h, nx, nz, dx, ox, oz) {
  return (x, z) => {
    const fx = Math.min(Math.max((x - ox) / dx - 0.5, 0), nx - 1), fz = Math.min(Math.max((z - oz) / dx - 0.5, 0), nz - 1);
    const i0 = Math.min(Math.floor(fx), Math.max(nx - 2, 0)), k0 = Math.min(Math.floor(fz), Math.max(nz - 2, 0));
    const i1 = Math.min(i0 + 1, nx - 1), k1 = Math.min(k0 + 1, nz - 1), tx = fx - i0, tz = fz - k0;
    return (h[k0 * nx + i0] * (1 - tx) + h[k0 * nx + i1] * tx) * (1 - tz) + (h[k1 * nx + i0] * (1 - tx) + h[k1 * nx + i1] * tx) * tz;
  };
}

/** Winstral's Sx (2002): per cell, the steepest angle up to the terrain upwind within `reach` m (deg; > 0 sheltered). */
export function shelterSx(h, nx, nz, dx, ox, oz, toward, reach = 100) {
  const at = heightSampler(h, nx, nz, dx, ox, oz), a = toward * Math.PI / 180, ux = Math.cos(a), uz = Math.sin(a);
  const out = new Float32Array(nx * nz), n = Math.max(1, Math.ceil(reach / dx));
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
    const x = ox + (i + 0.5) * dx, z = oz + (k + 0.5) * dx, h0 = h[k * nx + i];
    let best = -Infinity;
    for (let s = 1; s <= n; s++) { const d = s * dx, t = (at(x - ux * d, z - uz * d) - h0) / d; if (t > best) best = t; }
    out[k * nx + i] = Math.atan(best) * 180 / Math.PI;
  }
  return out;
}

/** The terrain's own small-scale shape against its mean over `scale` m: relative height c (dimensionless, + on crests)
 *  and the slope along the wind of that small-scale part, per cell (MicroMet's curvature and slope terms, Liston and
 *  Elder 2006). The surface wind there is the resolved wind times 1 + gainSlope * slope + gainCurv * c (clamped). */
export function subgridShape(h, nx, nz, dx, ox, oz, toward, scale) {
  const at = heightSampler(h, nx, nz, dx, ox, oz), a = toward * Math.PI / 180, ux = Math.cos(a), uz = Math.sin(a);
  const c = new Float32Array(nx * nz), sl = new Float32Array(nx * nz), r = Math.max(scale, dx), d2 = r / Math.SQRT2;
  const ring = [[r, 0], [-r, 0], [0, r], [0, -r], [d2, d2], [-d2, d2], [d2, -d2], [-d2, -d2]];
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
    const x = ox + (i + 0.5) * dx, z = oz + (k + 0.5) * dx, h0 = h[k * nx + i];
    let m = 0; for (const [px, pz] of ring) m += at(x + px, z + pz); m /= ring.length;
    c[k * nx + i] = (h0 - m) / r;
    const e = Math.max(dx, r * 0.25), up = at(x - ux * e, z - uz * e), dn = at(x + ux * e, z + uz * e);
    sl[k * nx + i] = (dn - up) / (2 * e);
  }
  return { curvature: c, slope: sl };
}
