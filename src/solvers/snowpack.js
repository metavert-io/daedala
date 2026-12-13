// Snow on the ground, on the GPU: snowfall building up where the flakes can reach, shedding off slopes steeper than the
// snow's angle of repose, settling and densifying with time and weight, and moved by the wind (drift): lifted where the
// wind near the ground passes a threshold that rises as the snow ages and bonds, scoured from windward slopes and crests
// down to wind crust and then to the bed (rock, glacier ice), and laid down where the wind slackens, in the lee of crests
// and in hollows, as drifts and wind slabs. The same code runs headless in Daedala's snowcover and drift ops and live in a
// page (the weather's sliders and its time-lapse).
//
// The model, per cell of a height field (SWE in metres of water; density in kg/m^3):
// - Snowfall: the rate times the cell's exposure: the share of flake paths, traced back from the surface through the wind
//   (falling at `fallSpeed` m/s, jittered by turbulence), that reach the open sky (Fearing 2000, "Computer modelling of
//   fallen snow", run on a height field), times the flux the surface's tilt meets (a windward face meets more flakes per
//   square metre of map than level ground, a lee face fewer). New snow's density from the temperature (Hedstrom and Pomeroy
//   1998) and the wind (packed more in a gale).
// - Shedding: where the snow's surface is steeper toward a neighbour than the angle of repose (40 deg wet, 50 cold and dry,
//   55 wind-packed), the excess slides to the lower neighbours (eight of them, mass exact); a thin plaster stays on steep
//   rock. Faces steeper than repose stay nearly bare; cones collect at their feet.
// - Settling: density rises under the snow's own weight (Anderson 1976, as in SnowModel: d rho / dt = A1 SWE rho
//   exp(-B (Tf - T)) exp(-A2 rho)) and by the destructive metamorphism of new snow; depth = SWE rho_w / rho.
// - Drift: the wind at 10 m over the cell (the wind solver's, sampled at the surface, times the terrain's small-scale shape)
//   gives u* by the log law. Transport starts above the threshold U10t (Li and Pomeroy 1997: 9.43 + 0.18 T + 0.0033 T^2
//   m/s for bonded dry snow; about 4.5 m/s for new snow, rising with age at a rate set by the temperature; more on crust).
//   The flux at equilibrium is saltation (Pomeroy and Gray 1990: 0.68 rho_a u*t (u*^2 - u*t^2) / (u* g)) plus suspension
//   (growing as the cube of the excess wind). Snow in transport is a layer of its own that moves downwind at the particles'
//   speed (at most a cell a step, so a time-lapse's long steps stay stable: the layer then carries the flux of a whole step)
//   and trades with the bed, relaxing toward the equilibrium load over `fetch` metres when it picks up and over `settle`
//   metres when it lays down; what it picks up is limited by the snow there is. Bed plus moving snow is conserved exactly
//   (to the edges: periodic edges keep everything; open edges let it in and out, counted).
// - Wind crust grows where the wind works the surface above its threshold; fresh snow buries it. Wind slab marks snow the
//   wind laid down (dense, smooth), buried by fresh snow in turn.
//
// createSnowpack(renderer, {
//   nx, nz, dx, origin: [x, z] (corner of the grid), ground: Float32Array(nx * nz) (the bed's world height per cell),
//   wind: a createWind() result (its 3D field), or windVector: [x, y, z] (m/s, uniform) when there is none,
//   swe: optional Float32Array (initial SWE, m), density: 250, age: 30 days (s), crust: 0 (each a number or one per cell),
//   crustTime: 12 h (s), ddf: 5 mm a degree-day (as m/C/s), sunMelt: 4 mm a day on a slope square to `sun` (as m/s), snowT: 1 C
//   (snow falls as rain above it), edges: 'open' | 'periodic',
//   refY: altitude of U.temperature (m), lapse: 6.5 (C/km), fallSpeed: 1 (m/s), rays: 8, traceSteps: 48, probe: 10 (m),
//   fetch: 40 (m), settle: 12 (m), plaster: 0.03 (m of snow left on steep rock), slideRate: 0.5 (share of the excess over
//   repose that slides a step), subgrid: 0.5, subgridScale: (wind dx)
// })
// -> { step(dt), prepare() (exposure and surface wind: after the wind or its speed changes), U: { snowfall (m w.e./s),
//      temperature (C at refY), windSpeed (m/s, the free wind: scales the wind solver's unit field), drift (0/1), ... },
//      depthAt(xz), surfaceAt(xz) (vec4: depth m, crust, slab, moving snow kg/m^2), exposureAt(xz), texture,
//      readback() -> { swe, density, age, crust, slab, mobile, depth, exposure, wind: [sx, sz], scour, deposit },
//      totals() (async: { bed, mobile } kg/m^2 summed), dims, dx, origin }
import * as THREE from 'three/webgpu';
import {
  Fn, If, Loop, float, int, vec2, vec3, vec4, ivec2, instancedArray, instanceIndex, uniform, clamp, max, min, abs, select, mix, exp,
  log, pow, sqrt, smoothstep, hash, normalize, texture, textureStore, floor, dot, cos, sin, floatBitsToUint,
} from 'three/tsl';

const KAPPA = 0.4, G = 9.81, RHO_W = 1000;

/** New snow's density, kg/m^3, from the air temperature (C) and the wind at 10 m (m/s): Hedstrom and Pomeroy for calm air,
 *  more as the wind packs it (Liston et al. 2007's form). CPU twin of the GPU's. */
export function newSnowDensity(T, U10 = 0) {
  const base = T > 0 ? 150 : 67.92 + 51.25 * Math.exp(T / 2.59);
  return Math.min(300, base + (U10 > 4 ? 22 * Math.pow(U10 - 4, 0.8) : 0));
}
/** The 10 m wind at which snow starts to move, m/s: new snow about 4.5, bonding toward Li and Pomeroy's dry-snow threshold
 *  with age (faster when warm), more with wind crust. */
export function driftThreshold(T, ageSeconds, crust = 0) {
  const t = Math.min(T, 0), old = 9.43 + 0.18 * t + 0.0033 * t * t, tau = 3 * 3600 * Math.exp(-(t + 10) / 12);
  return 4.5 + (old - 4.5) * (1 - Math.exp(-ageSeconds / tau)) + 6 * crust;
}
/** Snow transport at equilibrium, kg/m/s, for a 10 m wind U10 over snow with threshold U10t (z0 m roughness, air density). */
export function driftFlux(U10, U10t, { z0 = 1e-3, rhoAir = 0.9, probe = 10 } = {}) {
  if (U10 <= U10t) return 0;
  const ln = Math.log(probe / z0), us = KAPPA * U10 / ln, ust = KAPPA * U10t / ln;
  return 0.68 * rhoAir * ust * (us * us - ust * ust) / (us * G) + 2e-4 * Math.pow(U10 - U10t, 3);
}
/** The angle of repose of snow, deg: 40 wet (at 0 C), 50 cold and dry (-10 C and colder), 55 wind-packed. */
export function reposeAngle(T, packed = 0) {
  const dry = 40 + 10 * Math.min(1, Math.max(0, (-T - 0.5) / 9.5));
  return dry + (55 - dry) * Math.min(1, Math.max(0, packed));
}

export function createSnowpack(renderer, o) {
  const NX = o.nx, NZ = o.nz, N = NX * NZ, dx = o.dx, org = o.origin ?? [0, 0];
  if (!o.ground || o.ground.length !== N) throw new Error(`createSnowpack: ground needs ${N} heights`);
  const periodic = o.edges === 'periodic';
  const W = o.wind ?? null;
  const U = {
    dt: uniform(1 / 60), snowfall: uniform(0), temperature: uniform(o.temperature ?? -8), refY: uniform(o.refY ?? 0), lapse: uniform((o.lapse ?? 6.5) / 1000),
    windSpeed: uniform(W ? W.U.speed.value : 0), windVec: uniform(new THREE.Vector3(...(o.windVector ?? [0, 0, 0]))), drift: uniform(1), fall: uniform(1),
    fallSpeed: uniform(o.fallSpeed ?? 1), turbulence: uniform(o.turbulence ?? 0.25), z0: uniform(o.z0 ?? 1e-3), rhoAir: uniform(o.rhoAir ?? 0.9),
    fetch: uniform(o.fetch ?? 40), settleLen: uniform(o.settle ?? 12), plaster: uniform(o.plaster ?? 0.03), slideRate: uniform(o.slideRate ?? 0.5),
    // melt: a degree-day factor (m of water a degree C a second) and sunshine on the slopes that face it (m a second at
    // full face; U.sun the sun's mean direction), above freezing only; snow falls as rain where the air is warmer than snowT
    ddf: uniform(o.ddf ?? 5e-3 / 86400), sunMelt: uniform(o.sunMelt ?? 4e-3 / 86400), sun: uniform(new THREE.Vector3(...(o.sun ?? [0, 0.8, 0.6]))), snowT: uniform(o.snowT ?? 1), melted: uniform(0),
    densify: uniform(1), crustTime: uniform(o.crustTime ?? 12 * 3600), repose: uniform(o.repose ?? 0), time: uniform(0), gustOn: uniform(1),
  };
  const PROBE = o.probe ?? 10, RAYS = o.rays ?? 8, STEPS = o.traceSteps ?? 48;
  // flake paths traced back above the highest ground (and a margin) have reached the open sky
  let gMax = -Infinity; for (const v of o.ground) if (v > gMax) gMax = v;
  const traceTop = o.traceTop ?? gMax + 60;
  const subgrid = o.subgrid ?? 0.5, sgScale = o.subgridScale ?? (W ? W.dx : 4 * dx);

  // ---- state
  const ground = instancedArray(Float32Array.from(o.ground), 'float').toReadOnly();
  const init = new Float32Array(N * 4), rho0 = o.density ?? 250;
  const age0 = o.age ?? 30 * 86400;
  const at0 = (v, i) => (v && v.length ? v[i] : v);
  for (let i = 0; i < N; i++) { init[i * 4] = o.swe ? o.swe[i] : 0; init[i * 4 + 1] = at0(rho0, i); init[i * 4 + 2] = at0(age0, i); init[i * 4 + 3] = at0(o.crust ?? 0, i); }
  const S = instancedArray(init, 'vec4'), Sn = instancedArray(N, 'vec4');          // swe, density, age, crust
  const X = instancedArray(N, 'vec4'), Xn = instancedArray(N, 'vec4');               // slab, scour, deposit, -
  const M = instancedArray(N, 'float'), Mn = instancedArray(N, 'float');             // snow in transport, m w.e.
  // (S and M are pairs that swap each step: a step reads one of each and writes the other)
  let cur = 0; const curS = () => (cur ? Sn : S), curM = () => (cur ? Mn : M);
  const prep = instancedArray(N, 'vec4');                                           // surface wind (unit speed) x, z; sep; exposure
  const depthBuf = instancedArray(N, 'float');                                      // depth (m), for cheap CPU readbacks
  const sendA = instancedArray(N, 'vec4'), sendB = instancedArray(N, 'vec4');        // shedding to +x, -x, +z, -z; ++, -+, +-, --
  const tex = new THREE.StorageTexture(NX, NZ);
  tex.type = THREE.HalfFloatType; tex.format = THREE.RGBAFormat; tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;

  const ij = () => { const id = int(instanceIndex); return [id.mod(NX), id.div(NX)]; };
  const wrap = (i, n) => (periodic ? i.add(n).mod(n) : clamp(i, 0, n - 1));
  const cell = (i, k) => wrap(k, NZ).mul(NX).add(wrap(i, NX));
  const inside = (i, k) => i.greaterThanEqual(0).and(i.lessThan(NX)).and(k.greaterThanEqual(0)).and(k.lessThan(NZ));
  const centre = (i, k) => vec2(float(org[0]).add(float(i).add(0.5).mul(dx)), float(org[1]).add(float(k).add(0.5).mul(dx)));
  const groundAt = xz => {
    const gx = clamp(xz.x.sub(org[0]).div(dx).sub(0.5), 0, NX - 1), gz = clamp(xz.y.sub(org[1]).div(dx).sub(0.5), 0, NZ - 1);
    const i0 = min(int(floor(gx)), Math.max(0, NX - 2)), k0 = min(int(floor(gz)), Math.max(0, NZ - 2));
    const tx = clamp(gx.sub(float(i0)), 0, 1), tz = clamp(gz.sub(float(k0)), 0, 1), i1 = min(i0.add(1), NX - 1), k1 = min(k0.add(1), NZ - 1);
    const g = (i, k) => ground.element(k.mul(NX).add(i));
    return mix(mix(g(i0, k0), g(i1, k0), tx), mix(g(i0, k1), g(i1, k1), tx), tz);
  };
  const tempAt = y => min(U.temperature.sub(y.sub(U.refY).mul(U.lapse)), 5);
  // the wind at a point (m/s, no gusts) and its gust factor
  const meanWind = p => (W ? W.meanNode(p).mul(U.windSpeed.div(max(W.U.speed, 1e-4))) : U.windVec);
  const gustAt = p => (W && W.gustNode ? mix(float(1), W.gustNode(p), U.gustOn) : float(1));
  const depthOf = s => s.x.mul(RHO_W).div(max(s.y, 50));

  // ---- prepare: exposure to the falling snow, and the surface wind (unit speed) with the terrain's small-scale shape
  const prepareFor = S => Fn(() => {
    const [i, k] = ij(), xz = centre(i, k), c = int(instanceIndex), g0 = ground.element(c);
    const s = S.element(c), y0 = g0.add(depthOf(s)).add(0.5);
    // the ground's normal
    const hx = ground.element(cell(i.add(1), k)).sub(ground.element(cell(i.sub(1), k))).div(2 * dx);
    const hz = ground.element(cell(i, k.add(1))).sub(ground.element(cell(i, k.sub(1)))).div(2 * dx);
    const n = normalize(vec3(hx.negate(), 1, hz.negate()));
    const top = float(traceTop);
    const exposure = float(0).toVar();
    for (let r = 0; r < RAYS; r++) {
      const seed = float(c).mul(1.618).add(r * 7.31);
      const hf = x => hash(floatBitsToUint(x));   // (by the float's bits: hash() alone truncates to an integer)
      const jit = vec3(hf(seed).sub(0.5), hf(seed.add(3.1)).sub(0.5), hf(seed.add(5.7)).sub(0.5)).mul(U.turbulence.mul(2));
      const p = vec3(xz.x, y0, xz.y).toVar(), open = float(1).toVar(), stepLen = float(Math.max(dx, 2)).toVar();
      // (the wobble never turns a flake upward: traced back, every path rises)
      const fallDir = v => { const q = normalize(normalize(v).add(jit)); return normalize(vec3(q.x, min(q.y, -0.08), q.z)); };
      const v0 = meanWind(p).add(vec3(0, U.fallSpeed.negate(), 0)), d0 = fallDir(v0);
      // the flux through the tilted surface, per unit of map: (-d . n) / ((-d_y) n_y)
      const geo = clamp(dot(d0, n).negate().div(max(d0.y.negate(), 0.05).mul(n.y)), 0, 3);
      Loop({ start: int(0), end: int(STEPS), type: 'int', condition: '<', name: `t${r}` }, () => {
        If(open.greaterThan(0.5).and(p.y.lessThan(top)), () => {
          const v = meanWind(p).add(vec3(0, U.fallSpeed.negate(), 0)), d = fallDir(v);
          p.subAssign(d.mul(stepLen));
          If(p.y.lessThan(groundAt(p.xz).sub(0.25)), () => { open.assign(0); });
          stepLen.mulAssign(1.12);
        });
      });
      exposure.addAssign(open.mul(geo));
    }
    // the surface wind at the probe height, unit speed, with the small-scale shape of the ground (MicroMet's curvature)
    const w = W ? W.meanNode(vec3(xz.x, g0.add(PROBE), xz.y)).div(max(W.U.speed, 1e-4)) : normalize(U.windVec.add(vec3(1e-6, 0, 0)));
    const r = float(Math.max(sgScale, dx)), d2 = r.mul(Math.SQRT1_2);
    const ring = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([a, b]) => groundAt(xz.add(vec2(a, b).mul(r))))
      .concat([[1, 1], [-1, 1], [1, -1], [-1, -1]].map(([a, b]) => groundAt(xz.add(vec2(a, b).mul(d2)))));
    const mean = ring.reduce((a, b) => a.add(b)).div(8), curv = g0.sub(mean).div(r);
    const fac = subgrid > 0 ? clamp(float(1).add(clamp(curv.mul(2), -0.5, 0.5).mul(subgrid)), 0.3, 1.8) : float(1);
    const flag = W ? W.flagNode(vec3(xz.x, g0.add(PROBE), xz.y)) : float(0);
    prep.element(c).assign(vec4(w.x.mul(fac), w.z.mul(fac), flag, exposure.div(RAYS)));
  })().compute(N);
  const prepares = [prepareFor(S), prepareFor(Sn)];

  // ---- 1. snowfall (one pass with the drift's exchange: both touch only the cell itself)
  const fallBody = S => {
    const c = int(instanceIndex), s = S.element(c), x = X.element(c), pr = prep.element(c), g0 = ground.element(c);
    const T = tempAt(g0), U10 = vec2(pr.x, pr.y).length().mul(U.windSpeed);
    const add = U.snowfall.mul(U.dt).mul(pr.w).mul(U.fall).mul(smoothstep(U.snowT.add(1), U.snowT.sub(1), T));
    If(add.greaterThan(0), () => {
      const rhoNew = min(select(T.greaterThan(0), float(150), float(67.92).add(exp(T.div(2.59)).mul(51.25))).add(select(U10.greaterThan(4), pow(max(U10.sub(4), 0), 0.8).mul(22), float(0))), 300);
      const dOld = depthOf(s), dNew = add.mul(RHO_W).div(rhoNew), swe = s.x.add(add);
      const rho = swe.mul(RHO_W).div(max(dOld.add(dNew), 1e-9));
      s.assign(vec4(swe, select(s.x.greaterThan(1e-7), rho, rhoNew), s.z.mul(s.x.div(max(swe, 1e-12))), s.w.mul(exp(dNew.div(-0.02)))));
      x.x.mulAssign(exp(dNew.div(-0.1)));
    });
    // melt above freezing: degree-days, more on slopes facing the sun, less in the shade; the water runs off (not kept)
    const [i2, k2] = ij();
    const gx = ground.element(cell(i2.add(1), k2)).sub(ground.element(cell(i2.sub(1), k2))).div(2 * dx);
    const gz = ground.element(cell(i2, k2.add(1))).sub(ground.element(cell(i2, k2.sub(1)))).div(2 * dx);
    const nrm = normalize(vec3(gx.negate(), 1, gz.negate())), facing = clamp(dot(nrm, normalize(U.sun)), 0, 1);
    const warm = max(T, 0), melt = min(s.x, U.dt.mul(U.ddf.mul(warm).add(U.sunMelt.mul(facing).mul(smoothstep(-2, 1, T)))));
    s.x.subAssign(melt);
  };

  // ---- 2. drift: the moving layer trades with the bed toward its equilibrium load
  const lnz = log(float(PROBE).div(U.z0));
  const exchangeBody = (S, M) => {
    const [i, k] = ij(), c = int(instanceIndex), s = S.element(c), x = X.element(c), pr = prep.element(c), g0 = ground.element(c), m = M.element(c);
    const T = tempAt(g0), xz = centre(i, k);
    const U10 = vec2(pr.x, pr.y).length().mul(U.windSpeed).mul(gustAt(vec3(xz.x, g0.add(PROBE), xz.y))).mul(U.drift);
    const t = min(T, 0), old = float(9.43).add(t.mul(0.18)).add(t.mul(t).mul(0.0033)), tau = exp(t.add(10).div(-12)).mul(3 * 3600);
    const U10t = float(4.5).add(old.sub(4.5).mul(float(1).sub(exp(s.z.div(tau).negate())))).add(s.w.mul(6)).add(select(T.greaterThan(-0.5), float(3), float(0)));
    const us = U10.mul(KAPPA).div(lnz), ust = U10t.mul(KAPPA).div(lnz);
    const Q = select(U10.greaterThan(U10t), U.rhoAir.mul(0.68).mul(ust).mul(us.mul(us).sub(ust.mul(ust))).div(max(us, 1e-3).mul(G)).add(pow(max(U10.sub(U10t), 0), 3).mul(2e-4)), float(0));
    const up = max(U10.mul(0.5), 0.5), phi = min(float(1), up.mul(U.dt).div(dx)), ueff = max(phi.mul(dx).div(U.dt), 1e-6);
    const Meq = Q.div(ueff).div(RHO_W);
    const dist = phi.mul(dx);
    const dM = Meq.sub(m).toVar();
    If(dM.greaterThan(0), () => { dM.assign(min(dM.mul(float(1).sub(exp(dist.div(U.fetch).negate()))), s.x)); })
      .Else(() => { dM.assign(dM.mul(float(1).sub(exp(dist.div(U.settleLen).negate())))); });
    // the bed: less what is picked up, more what is laid down (wind-packed: dense, a slab)
    const rhoWind = clamp(float(330).add(U10.sub(8).mul(8)), 280, 450);
    If(dM.lessThan(0), () => {
      const add = dM.negate(), dOld = depthOf(s), dNew = add.mul(RHO_W).div(rhoWind), swe = s.x.add(add);
      s.y.assign(swe.mul(RHO_W).div(max(dOld.add(dNew), 1e-9)));
      s.z.assign(s.z.mul(s.x.div(max(swe, 1e-12))).add(add.div(max(swe, 1e-12)).mul(1800)));
      s.x.assign(swe);
      x.x.assign(min(x.x.add(dNew.mul(4)), 1));
      x.z.addAssign(add);
    }).Else(() => { s.x.subAssign(dM); x.y.addAssign(dM); });
    // wind crust where the wind works the surface above its threshold
    s.w.assign(min(s.w.add(U.dt.div(U.crustTime).mul(smoothstep(U10t, U10t.mul(1.4), U10))), 1));
    M.element(c).assign(m.add(dM));
    // (how far the moving snow goes this step: phi, kept with the cell for the move)
    Xn.element(c).assign(vec4(phi, pr.x, pr.y, 0));
  };
  const fallExchange = (S, M) => Fn(() => { fallBody(S); exchangeBody(S, M); })().compute(N);

  // ---- 3. the moving layer goes downwind: phi of it to the neighbours the wind points at (split by its components)
  const movePass = (M, Mn) => Fn(() => {
    const [i, k] = ij(), c = int(instanceIndex);
    const me = Xn.element(c), keep = M.element(c).mul(float(1).sub(me.x));
    const got = keep.toVar();
    const from = (di, dk, comp, sign) => {
      const ni = i.add(di), nk = k.add(dk), nc = cell(ni, nk), nb = Xn.element(nc), sx = nb.y, sz = nb.z;
      const tot = max(abs(sx).add(abs(sz)), 1e-9), f = (comp === 'x' ? abs(sx) : abs(sz)).div(tot);
      const towardMe = sign > 0 ? (comp === 'x' ? sx : sz).greaterThan(0) : (comp === 'x' ? sx : sz).lessThan(0);
      // (open edges: beyond the edge stands a copy of the edge cell, so the snow coming in is what the edge sends on)
      If(towardMe, () => { got.addAssign(M.element(nc).mul(nb.x).mul(f)); });
    };
    from(-1, 0, 'x', 1); from(1, 0, 'x', -1); from(0, -1, 'z', 1); from(0, 1, 'z', -1);
    Mn.element(c).assign(got);
  })().compute(N);

  // ---- 4. shedding: what stands steeper than repose slides to the lower neighbours
  const NB = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];
  const reposeTan = (T, packed) => {
    const dry = float(40).add(clamp(T.negate().sub(0.5).div(9.5), 0, 1).mul(10));
    const deg = select(U.repose.greaterThan(0), U.repose, dry.add(float(55).sub(dry).mul(clamp(packed, 0, 1))));
    return sin(deg.mul(Math.PI / 180)).div(cos(deg.mul(Math.PI / 180)));
  };
  const surf = (S, c) => ground.element(c).add(depthOf(S.element(c)));
  const slideSend = S => Fn(() => {
    const [i, k] = ij(), c = int(instanceIndex), s = S.element(c), x = X.element(c), g0 = ground.element(c);
    const d0 = depthOf(s), s0 = g0.add(d0), T = tempAt(g0);
    const tanR = reposeTan(T, max(x.x, smoothstep(300, 420, s.y)));
    const ex = NB.map(([a, b]) => {
      const ni = i.add(a), nk = k.add(b), dist = a && b ? dx * Math.SQRT2 : dx;
      const e = max(s0.sub(surf(S, cell(ni, nk))).sub(tanR.mul(dist)), 0);
      return periodic ? e : select(inside(ni, nk), e, float(0));
    });
    const tot = ex.reduce((p, q) => p.add(q)), most = ex.reduce((p, q) => max(p, q));
    // where the bed itself is steeper than repose nothing holds: what lies there sluffs off (and what comes from above runs
    // through); on gentler beds only the excess over repose slides
    const bed = NB.map(([a, b]) => ground.element(cell(i.add(a), k.add(b))).sub(g0).negate().div(a && b ? dx * Math.SQRT2 : dx)).reduce((p, q) => max(p, q));
    const unstable = smoothstep(tanR, tanR.mul(1.08), bed);
    const movable = max(d0.sub(U.plaster), 0), D = min(movable, max(most.mul(0.5).mul(U.slideRate), movable.mul(unstable).mul(0.9)));
    const sw = D.mul(s.y).div(RHO_W).div(max(tot, 1e-9));
    sendA.element(c).assign(vec4(ex[0], ex[1], ex[2], ex[3]).mul(sw));
    sendB.element(c).assign(vec4(ex[4], ex[5], ex[6], ex[7]).mul(sw));
  })().compute(N);
  // ---- 5. (in the same pass) settling, ageing, the records' decay, and the texture for materials
  const gatherSettle = (S, Sn, Mn) => Fn(() => {
    const [i, k] = ij(), c = int(instanceIndex), s = S.element(c), a = sendA.element(c), b = sendB.element(c);
    const x = X.element(c), g0 = ground.element(c);
    const out = a.x.add(a.y).add(a.z).add(a.w).add(b.x).add(b.y).add(b.z).add(b.w);
    // from each neighbour, what it sent this way (its slot for the opposite direction), and at its density
    const inSwe = float(0).toVar(), inDepth = float(0).toVar(), inAge = float(0).toVar();
    NB.forEach(([da, db], q) => {
      const ni = i.sub(da), nk = k.sub(db), nc = cell(ni, nk);
      const sent = (q < 4 ? sendA : sendB).element(nc)[['x', 'y', 'z', 'w'][q % 4]];
      const amt = periodic ? sent : select(inside(ni, nk), sent, float(0));
      const ns = S.element(nc);
      inSwe.addAssign(amt); inDepth.addAssign(amt.mul(RHO_W).div(max(ns.y, 50))); inAge.addAssign(amt.mul(ns.z));
    });
    const keep = max(s.x.sub(out), 0), dKeep = keep.mul(RHO_W).div(max(s.y, 50)), swe = keep.add(inSwe);
    const rho = select(swe.greaterThan(1e-9), swe.mul(RHO_W).div(max(dKeep.add(inDepth), 1e-9)), s.y);
    const age = keep.mul(s.z).add(inAge).div(max(swe, 1e-12));
    const T = min(tempAt(g0), 0);
    // compaction under the snow's own weight (SWE as the overburden at mid-depth: half of it) and new snow's metamorphism
    const comp = swe.mul(0.5).mul(0.0013).mul(rho).mul(exp(T.mul(0.08))).mul(exp(rho.mul(-0.021)));
    const meta = rho.mul(2.8e-6).mul(exp(T.mul(0.04))).mul(select(rho.lessThan(150), float(1), exp(rho.sub(150).mul(-0.046))));
    const rho2 = min(rho.add(U.dt.mul(comp.add(meta)).mul(U.densify)), 550);
    const v = vec4(swe, rho2, age.add(U.dt), s.w);
    Sn.element(c).assign(v);
    const fade = exp(U.dt.div(-2 * 3600));
    x.assign(vec4(x.x.mul(exp(U.dt.div(-30 * 86400))), x.y.mul(fade), x.z.mul(fade), 0));
    const d = swe.mul(RHO_W).div(max(rho2, 50));
    depthBuf.element(c).assign(d);
    textureStore(tex, ivec2(i, k), vec4(d, s.w, x.x, Mn.element(c).mul(RHO_W))).toWriteOnly();
  })().compute(N);

  // a step: S, M -> Sn, Mn (fall and exchange in place on S and M, the move into Mn, shedding and settling into Sn), then
  // the other way round
  const build = (S, Sn, M, Mn) => [fallExchange(S, M), movePass(M, Mn), slideSend(S), gatherSettle(S, Sn, Mn)];
  const passes = [build(S, Sn, M, Mn), build(Sn, S, Mn, M)];
  let prepared = false;
  let started = false;
  // the step's compute nodes (for a page to dispatch with its others in one renderer.compute call)
  function nodes(dt) {
    const out = [];
    if (!prepared) { out.push(prepares[cur]); prepared = true; }
    U.dt.value = Math.max(dt, 1e-6); U.time.value += dt; started = true;
    const p = passes[cur]; cur = 1 - cur;
    return out.concat(p);
  }
  function step(dt) { renderer.compute(nodes(dt)); }
  // (the GPU's buffers exist once the passes have run: a step of nothing before a first readback)
  const ensure = () => { if (!started) step(0); };

  // TSL lookups for materials (bilinear, by world x and z)
  const uvOf = xz => xz.sub(vec2(org[0], org[1])).div(vec2(NX * dx, NZ * dx));
  const surfaceAt = xz => texture(tex, uvOf(xz)).level(0);
  const depthAt = xz => surfaceAt(xz).x;

  async function readback() {
    ensure();
    const r = b => renderer.getArrayBufferAsync(b.value).then(a => new Float32Array(a));
    const [s, x, m, p] = await Promise.all([r(curS()), r(X), r(curM()), r(prep)]);
    const out = { swe: new Float32Array(N), density: new Float32Array(N), age: new Float32Array(N), crust: new Float32Array(N), slab: new Float32Array(N), scour: new Float32Array(N), deposit: new Float32Array(N), mobile: m.slice(0, N), depth: new Float32Array(N), exposure: new Float32Array(N), windX: new Float32Array(N), windZ: new Float32Array(N), sep: new Float32Array(N) };
    for (let c = 0; c < N; c++) {
      out.swe[c] = s[c * 4]; out.density[c] = s[c * 4 + 1]; out.age[c] = s[c * 4 + 2]; out.crust[c] = s[c * 4 + 3];
      out.slab[c] = x[c * 4]; out.scour[c] = x[c * 4 + 1]; out.deposit[c] = x[c * 4 + 2];
      out.depth[c] = out.swe[c] * RHO_W / Math.max(out.density[c], 50);
      out.windX[c] = p[c * 4]; out.windZ[c] = p[c * 4 + 1]; out.sep[c] = p[c * 4 + 2]; out.exposure[c] = p[c * 4 + 3];
    }
    return out;
  }
  /** Snow depth per cell (m), read back: 4 bytes a cell (for the CPU's queries; a page does it every second or so). */
  async function readDepth() { ensure(); return new Float32Array(await renderer.getArrayBufferAsync(depthBuf.value)).slice(0, N); }
  async function totals() {
    const r = await readback();
    let bed = 0, mobile = 0; for (let c = 0; c < N; c++) { bed += r.swe[c]; mobile += r.mobile[c]; }
    return { bed: bed * RHO_W * dx * dx, mobile: mobile * RHO_W * dx * dx, cells: N };
  }
  return {
    step, nodes, U, texture: tex, surfaceAt, depthAt, groundAt, surfaceHeightAt: xz => groundAt(xz).add(depthAt(xz)), readback, readDepth, totals, dims: [NX, NZ], dx, origin: org,
    prepare() { renderer.compute(prepares[cur]); prepared = true; },
    /** Lay new snow over the grid: swe per cell (m of water), and density, age (s), crust as numbers or per cell. */
    setSnow(swe, density = 250, age = 30 * 86400, crust = 0) {
      const B = curS(), a = B.value.array; for (let c = 0; c < N; c++) { a[c * 4] = swe[c]; a[c * 4 + 1] = at0(density, c); a[c * 4 + 2] = at0(age, c); a[c * 4 + 3] = at0(crust, c); }
      B.value.needsUpdate = true;
    },
    get buffers() { return { S: curS(), X, M: curM(), prep, ground }; },
  };
}
