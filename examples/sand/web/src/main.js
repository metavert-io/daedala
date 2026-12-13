// Sand figure: a seated figure made of sand, collapsed by Daedala's MPM solver, replayed as about a million grains on WebGPU.
//
// Data (web/public/data, written by bake.mjs): positions.bin = each simulated grain's position per baked frame, packed in
// a uint32 (x 11 bits, y 10, z 11 over meta.boxMin..boxMax; frame 0 is the rest pose); normal.bin = the figure's surface
// normal over each grain and its depth; release.bin = when each grain let go.
// Every frame one compute pass places each drawn grain: it reads its parent grain's baked track (Catmull-Rom between baked
// frames) and adds a jitter of its own, or, while the figure re-forms, flies it home along a swirling path; grains the
// pointer touches run a small live simulation instead and ease back to the track afterwards.
import * as THREE from 'three/webgpu';
import {
  Fn, If, Discard, uniform, storage, instancedArray, instanceIndex, hash, uint, float, vec2, vec3, vec4,
  uv, texture, varying, screenUV, cameraPosition, cameraWorldMatrix, cameraProjectionMatrixInverse, positionWorld, transformDirection,
  mix, clamp, saturate, smoothstep, floor, max, min, dot, length, normalize, exp, pow, sin, cos, sqrt, abs, fract,
  mx_noise_vec3, mx_noise_float, interleavedGradientNoise, screenCoordinate, select,
} from 'three/tsl';
import { createApp, slider, buttons, loadBin, loadJSON, params } from './shell.js';

const app = await createApp({
  title: 'Sand figure',
  kicker: 'Daedala example · MPM sand',
  subtitle: 'A seated figure of sand lets go grain by grain, a gust carries it downwind, and it builds itself again. Drag through it.',
  about: {
    what: 'A person sitting on the sand, made of simulated sand grains drawn as about a million. A front lets the grains go, a gust carries them downwind into a pile, and then they fly home and the figure builds itself again.',
    model: 'Round cones and ellipsoids on a skeleton (<code>generate</code>), joined by two voxel remeshes, grown then shrunk for fillets (<code>remesh</code>). Its <code>sdf</code> is the inside test for a lattice of grains and gives each its depth and normal; a noisy front ranks them into release times (<code>wrangle</code>).',
    simulation: '<code>mpm</code> dry sand with a release time and a drag per grain, a turbulent gust that spares the ground, Coulomb floor friction 1. Recorded at 12 frames a second.',
    page: 'A compute pass places every drawn grain from its parent\'s track or flies it home; brushed grains run a small live simulation. Self-shadowed grains, lit dust and a rippled floor in TSL.',
    tryit: 'Drag through the figure or the pile. Scrub the time, turn the sun, slow it down; tour circles the camera.',
  },
  background: 0x030303,
  bloom: { strength: 0.42, radius: 0.55, threshold: 0.92 },
  camera: { fov: 30, pos: [1.2, 0.5, 2.9], target: [0.4, 0.4, 0] },
});
const { renderer, scene, camera, controls, clock, state } = app;
controls.maxPolarAngle = Math.PI * 0.497; controls.minDistance = 0.9; controls.maxDistance = 12;

const DATA = './data/';
const meta = await loadJSON(DATA + 'meta.json');
app.expect(meta.bytes);
const [packedTrack, nrmI8, relU8] = await Promise.all([
  loadBin(DATA + 'positions.bin', Uint32Array), loadBin(DATA + 'normal.bin', Int8Array), loadBin(DATA + 'release.bin', Uint8Array)]);

const N = meta.count, F = meta.frames, SEP = meta.particleSep, TOP = meta.figureTop;
const K = Math.max(1, Math.round((+params.get('grains') || 1.0e6) / N));   // drawn grains per simulated grain
const GRAINS = N * K;
const STEPS = meta.bits.map(b => (1 << b) - 1);
const boxMin = new THREE.Vector3(...meta.boxMin), boxSize = new THREE.Vector3(...meta.boxMax).sub(boxMin);
const AXIS = new THREE.Vector2(-0.24, 0);   // the figure's own vertical axis (x, z): the re-forming swirl turns round it

// ---------------------------------------------------------------- timeline (seconds on clock.t, looping)
const SIM_SECONDS = (F - 1) / meta.fps;
const T = { stand: 1.6, collapse: SIM_SECONDS / 0.8, rest: 1.4, reform: 6.6, hold: 1.4 };
const T1 = T.stand, T2 = T1 + T.collapse, T3 = T2 + T.rest, T4 = T3 + T.reform, LOOP = T4 + T.hold;
const REFORM_SPAN = 4.3, REFORM_DUR = 1.8;       // start times are spread over SPAN; each grain takes ~DUR to fly home

// ---------------------------------------------------------------- GPU buffers
const track = storage(new THREE.StorageBufferAttribute(packedTrack, 1), 'uint', N * F).toReadOnly();
const pAttr = new Float32Array(N * 4), pRel = new Float32Array(N * 4);
const depthU8 = new Uint8Array(nrmI8.buffer);
for (let i = 0; i < N; i++) {
  pAttr[4 * i] = nrmI8[4 * i] / 127; pAttr[4 * i + 1] = nrmI8[4 * i + 1] / 127; pAttr[4 * i + 2] = nrmI8[4 * i + 2] / 127;
  pAttr[4 * i + 3] = depthU8[4 * i + 3] / 255 * meta.depthScale;      // metres below the surface
  pRel[4 * i] = relU8[i] / 255;
}
// how lonely is each grain in the final pile? (lone grains scatter their drawn grains wider, so they don't read as clumps)
{
  const cell = 0.025, last = (F - 1) * N, counts = new Map(), keys = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    const e = packedTrack[last + i];
    const x = (e & 0x7FF) / STEPS[0] * boxSize.x, y = ((e >>> 11) & 0x3FF) / STEPS[1] * boxSize.y, z = (e >>> 21) / STEPS[2] * boxSize.z;
    const k = keys[i] = (Math.floor(x / cell) * 73856093) ^ (Math.floor(y / cell) * 19349663) ^ (Math.floor(z / cell) * 83492791);
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  for (let i = 0; i < N; i++) pRel[4 * i + 1] = 1 - Math.min(1, (counts.get(keys[i]) - 1) / 5);
}
// the final pile's surface normal under each grain (from a smoothed height map of the last frame), so grains that have
// landed are shaded as one mound in the raking light rather than as loose beads
const pPileN = new Float32Array(N * 4);
{
  const cell = 0.02, nx = Math.ceil(boxSize.x / cell) + 1, nz = Math.ceil(boxSize.z / cell) + 1, last = (F - 1) * N;
  let h = new Float32Array(nx * nz), tmp = new Float32Array(nx * nz);
  const cx = new Int32Array(N), cz = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    const e = packedTrack[last + i];
    const x = (e & 0x7FF) / STEPS[0] * boxSize.x, y = ((e >>> 11) & 0x3FF) / STEPS[1] * boxSize.y, z = (e >>> 21) / STEPS[2] * boxSize.z;
    const a = cx[i] = Math.min(nx - 1, Math.floor(x / cell)), b = cz[i] = Math.min(nz - 1, Math.floor(z / cell));
    h[b * nx + a] = Math.max(h[b * nx + a], y);
  }
  for (let pass = 0; pass < 3; pass++) {      // a few box blurs: the mound, not the grains
    for (let b = 0; b < nz; b++) for (let a = 0; a < nx; a++) {
      let s = 0, c = 0;
      for (let db = -1; db <= 1; db++) for (let da = -1; da <= 1; da++) { const A = a + da, B = b + db; if (A >= 0 && B >= 0 && A < nx && B < nz) { s += h[B * nx + A]; c++; } }
      tmp[b * nx + a] = s / c;
    }
    [h, tmp] = [tmp, h];
  }
  const H = (a, b) => h[Math.min(nz - 1, Math.max(0, b)) * nx + Math.min(nx - 1, Math.max(0, a))];
  for (let i = 0; i < N; i++) {
    const a = cx[i], b = cz[i], gx = (H(a + 1, b) - H(a - 1, b)) / (2 * cell), gz = (H(a, b + 1) - H(a, b - 1)) / (2 * cell), l = Math.hypot(gx, 1, gz);
    pPileN[4 * i] = -gx / l; pPileN[4 * i + 1] = 1 / l; pPileN[4 * i + 2] = -gz / l;
  }
}
const pNormal = storage(new THREE.StorageBufferAttribute(pAttr, 4), 'vec4', N).toReadOnly();
const pRelease = storage(new THREE.StorageBufferAttribute(pRel, 4), 'vec4', N).toReadOnly();
const pPile = storage(new THREE.StorageBufferAttribute(pPileN, 4), 'vec4', N).toReadOnly();
const outPos = instancedArray(GRAINS, 'vec4');   // xyz world, w = "moved" (0 at rest in the figure)
const outAux = instancedArray(GRAINS, 'vec4');   // xyz macro normal, w = airborne
const liveP = instancedArray(GRAINS, 'vec4');    // xyz live position, w = live weight
const liveV = instancedArray(GRAINS, 'vec4');    // xyz live velocity, w = seconds since touched

// ---------------------------------------------------------------- uniforms
const U = {
  frame: uniform(0), reT: uniform(-1), grainR: uniform(+params.get('grain') || 0.0026), dt: uniform(0),
  rayO: uniform(new THREE.Vector3()), rayD: uniform(new THREE.Vector3(0, 0, -1)), brush: uniform(0), brushVel: uniform(new THREE.Vector3()),
  brushR: uniform(0.14), dust: uniform(params.get('dust') !== null ? +params.get('dust') : 0.007),
  L: uniform(new THREE.Vector3()),               // direction towards the key light
  lO: uniform(new THREE.Vector3()), lR: uniform(new THREE.Vector3()), lU: uniform(new THREE.Vector3()), lF: uniform(new THREE.Vector3()),
  lHalf: uniform(new THREE.Vector2(2.4, 1.7)), lRange: uniform(12),
  keyCol: uniform(new THREE.Color(1.0, 0.62, 0.30)), keyI: uniform(+params.get('key') || 2.4),
  fillCol: uniform(new THREE.Color(0.42, 0.44, 0.52)), fillI: uniform(0.10),
};
const uBoxMin = uniform(boxMin), uBoxScale = uniform(new THREE.Vector3(boxSize.x / STEPS[0], boxSize.y / STEPS[1], boxSize.z / STEPS[2]));
const uAxis = uniform(AXIS);

// ---------------------------------------------------------------- compute: place every grain
const fetchTrack = (frameU, parent) => {
  const e = track.element(frameU.mul(uint(N)).add(parent));
  const x = e.bitAnd(uint(0x7FF)), y = e.shiftRight(uint(11)).bitAnd(uint(0x3FF)), z = e.shiftRight(uint(21));
  return vec3(x.toFloat(), y.toFloat(), z.toFloat()).mul(uBoxScale).add(uBoxMin);
};

const placeGrains = Fn(() => {
  const id = uint(instanceIndex);
  const parent = id.mod(uint(N));
  const r1 = hash(id.mul(3).add(11)), r2 = hash(id.mul(5).add(23)), r3 = hash(id.mul(7).add(37));
  const r4 = hash(id.mul(13).add(51)), r5 = hash(id.mul(17).add(5));
  const jit = vec3(r1, r2, r3).sub(0.5).mul(2.0);
  const nd = pNormal.element(parent);
  const nrm = nd.xyz, depth = nd.w;
  const release = pRelease.element(parent).x, lonely = pRelease.element(parent).y, pileN = pPile.element(parent).xyz;

  // baked track, Catmull-Rom between baked frames; each drawn grain lags its parent by a fraction of a frame so that
  // falling clumps smear into streaks
  const f = clamp(U.frame.sub(r4.mul(0.9)), 0.0, F - 1).toVar();
  const f1 = floor(f), tt = f.sub(f1);
  const p0 = fetchTrack(uint(max(f1.sub(1), 0)), parent), p1 = fetchTrack(uint(f1), parent);
  const p2 = fetchTrack(uint(min(f1.add(1), F - 1)), parent), p3 = fetchTrack(uint(min(f1.add(2), F - 1)), parent);
  const t2 = tt.mul(tt), t3 = t2.mul(tt);
  const pb = p1.mul(2).add(p2.sub(p0).mul(tt))
    .add(p0.mul(2).sub(p1.mul(5)).add(p2.mul(4)).sub(p3).mul(t2))
    .add(p1.mul(3).sub(p0).sub(p2.mul(3)).add(p3).mul(t3)).mul(0.5).toVar();
  const rest = fetchTrack(uint(0), parent);

  const moved = smoothstep(0.004, 0.05, length(pb.sub(rest))).toVar();
  const speed = length(p2.sub(p1)).mul(meta.fps);
  const air = moved.mul(smoothstep(0.25, 1.6, speed)).toVar();

  // jitter: inside the figure, surface grains are kept from poking out through the skin
  const surf = smoothstep(0.0, SEP * 1.2, depth).oneMinus();
  const restJit = jit.sub(nrm.mul(max(dot(jit, nrm), 0).mul(surf))).mul(SEP * 0.56);
  // loose and landed: wider than at rest, so the landed clusters overlap into an even surface (flatter in y), wider still in
  // the air (a streak), and lone grains in the pile scattered wide so they don't read as clumps
  const spread = mix(vec3(0.9, 0.55, 0.9), vec3(0.56), air).mul(SEP);
  const freeJit = jit.mul(spread).mul(air.mul(3.5).add(1.0)).mul(vec3(1, 0.3, 1).mul(lonely.mul(air.oneMinus()).mul(9.0)).add(1.0));
  const restPos = rest.add(restJit);
  const p = pb.add(mix(restJit, freeJit, moved)).toVar();
  p.y.assign(max(p.y, U.grainR.mul(r2.mul(1.4).add(0.5))));
  const macroN = mix(nrm, pileN, moved).toVar();

  // re-form: fly home along a swirl round the figure's axis
  If(U.reT.greaterThan(0), () => {
    // built from the seat up: each grain runs in along the ground, then climbs the figure in a tightening spiral
    const hgt = rest.y.div(TOP);
    const order = hgt.mul(0.78).add(release.mul(0.22));
    const start = order.mul(REFORM_SPAN).add(r5.mul(0.45));
    const dur = r4.mul(0.5).add(REFORM_DUR - 0.5);
    const s = saturate(U.reT.sub(start).div(dur));
    const ease = x => x.mul(x).mul(x.mul(-2).add(3));
    const eXZ = ease(saturate(s.mul(1.45)));
    const sy = saturate(s.sub(0.22).div(0.78));
    const eY = ease(ease(sy));
    const climb = sin(sy.mul(Math.PI));
    const ang = smoothstep(0.0, 0.3, s).mul(eY.oneMinus()).mul(hgt.mul(2.4).add(0.9)).mul(r1.mul(0.4).add(0.8));
    const home = restPos.xz.sub(uAxis);
    const flat = mix(p.xz.sub(uAxis), home.mul(climb.mul(0.22).mul(r2.mul(0.8).add(0.4)).add(1.0)), eXZ);
    // sand from far out runs straight in along the ground and only starts to circle within a metre of the figure
    const turn = ang.mul(smoothstep(1.1, 0.45, length(flat)));
    const ca = cos(turn), sa = sin(turn);
    const wob = mx_noise_vec3(vec3(flat.x, U.reT.mul(0.5), flat.y).mul(2.1).add(vec3(0, r5.mul(4), 0))).mul(sin(s.mul(Math.PI))).mul(0.05);
    const q = vec3(flat.x.mul(ca).sub(flat.y.mul(sa)).add(uAxis.x), mix(p.y, restPos.y, eY).add(sin(s.mul(Math.PI)).mul(r2.mul(0.05).add(0.015))), flat.x.mul(sa).add(flat.y.mul(ca)).add(uAxis.y)).add(wob);
    p.assign(q);
    moved.assign(moved.mul(smoothstep(0.0, 0.04, s.oneMinus())));
    air.assign(sin(s.mul(Math.PI)).mul(moved));
    macroN.assign(mix(nrm, pileN, moved));
  });

  // live hand-off: grains near the pointer ray leave the track and are simulated here
  const lp = liveP.element(instanceIndex), lv = liveV.element(instanceIndex);
  const w = lp.w.toVar(), pl = lp.xyz.toVar(), vl = lv.xyz.toVar(), age = lv.w.toVar();
  const wS = w.mul(w).mul(w.mul(-2).add(3));
  const cur = mix(p, pl, wS).toVar();
  const rel = cur.sub(U.rayO);
  const along = max(dot(rel, U.rayD), 0);
  const off = rel.sub(U.rayD.mul(along));
  const d = length(off);
  const reach = U.brushR.mul(r3.mul(0.5).add(0.75));
  If(U.brush.greaterThan(0.5).and(d.lessThan(reach)), () => {
    const fall = d.div(reach).oneMinus();
    If(w.lessThan(0.02), () => { vl.assign(vec3(0)); });
    pl.assign(cur);
    const away = off.div(max(d, 1e-4));
    vl.addAssign(U.brushVel.mul(r1.mul(0.40).add(0.10)).add(away.mul(r2.mul(0.5))).add(vec3(0, r4.mul(0.7).add(0.1), 0))
      .add(jit.mul(0.25)).mul(fall.mul(0.9).add(0.2)).mul(U.dt.mul(30.0)));
    w.assign(1.0); age.assign(0.0);
  });
  If(w.greaterThan(0.0), () => {
    const dt = U.dt;
    vl.y.subAssign(dt.mul(9.81));
    const gust = mx_noise_vec3(pl.mul(2.3).add(vec3(age, 0, age.mul(0.5)))).mul(1.4);
    vl.addAssign(gust.sub(vl).mul(dt.mul(0.9)).mul(smoothstep(0.02, 0.2, pl.y)));
    pl.addAssign(vl.mul(dt));
    const floorY = U.grainR.mul(r2.mul(1.4).add(0.5));
    If(pl.y.lessThan(floorY), () => {
      pl.y.assign(floorY);
      vl.assign(vec3(vl.x.mul(0.55), abs(vl.y).mul(0.18), vl.z.mul(0.55)));
      If(length(vl).lessThan(0.25), () => { vl.assign(vec3(0)); });
    });
    age.addAssign(dt);
    If(age.greaterThan(r5.mul(1.6).add(2.2)), () => { w.assign(max(w.sub(dt.div(r4.mul(0.8).add(1.1))), 0.0)); });
    const w2 = w.mul(w).mul(w.mul(-2).add(3));
    const back = mix(p, pl, w2).toVar();
    back.y.addAssign(sin(w2.mul(Math.PI)).mul(w2.oneMinus()).mul(0.25));
    p.assign(back);
    moved.assign(max(moved, w2));
    air.assign(max(air, w2.mul(smoothstep(0.2, 1.5, length(vl)))));
    macroN.assign(mix(macroN, vec3(0, 1, 0), w2));
  });
  liveP.element(instanceIndex).assign(vec4(pl, w));
  liveV.element(instanceIndex).assign(vec4(vl, age));
  outPos.element(instanceIndex).assign(vec4(p, moved));
  outAux.element(instanceIndex).assign(vec4(macroN, air));
})().compute(GRAINS);

// ---------------------------------------------------------------- key light + hand-rolled shadow map
const SM = 2048;
const shadowRT = new THREE.RenderTarget(SM, SM, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: true,
  magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter, generateMipmaps: false });
const lightCam = new THREE.OrthographicCamera(-U.lHalf.value.x, U.lHalf.value.x, U.lHalf.value.y, -U.lHalf.value.y, 0.1, U.lRange.value);
const LIGHT_CENTRE = new THREE.Vector3(0.45, 0.4, 0);
const sun = { az: params.get('az') !== null ? +params.get('az') : -105, el: params.get('el') !== null ? +params.get('el') : 19 };
function setLight(azimuthDeg, elevationDeg) {
  const a = azimuthDeg * Math.PI / 180, e = elevationDeg * Math.PI / 180;
  const L = new THREE.Vector3(Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a));   // azimuth 0 = from the camera side (+Z)
  lightCam.position.copy(LIGHT_CENTRE).addScaledVector(L, 6); lightCam.lookAt(LIGHT_CENTRE); lightCam.updateMatrixWorld();
  const m = lightCam.matrixWorld.elements;
  U.L.value.copy(L); U.lO.value.copy(lightCam.position);
  U.lR.value.set(m[0], m[1], m[2]); U.lU.value.set(m[4], m[5], m[6]); U.lF.value.set(-m[8], -m[9], -m[10]);
}
setLight(sun.az, sun.el);

const lightDepth = X => dot(X.sub(U.lO), U.lF).div(U.lRange);
// soft transmission through the first couple of centimetres of sand instead of a hard edge
const shadowAt = (X, taps, radius, phi, soft, bias) => {
  const rel = X.sub(U.lO);
  const st = vec2(dot(rel, U.lR), dot(rel, U.lU)).div(U.lHalf).mul(0.5).add(0.5);
  const suv = vec2(st.x, st.y.oneMinus());
  const dz = dot(rel, U.lF).div(U.lRange);
  let acc = float(0);
  for (let i = 0; i < taps; i++) {
    const r = Math.sqrt((i + 0.5) / taps) * radius / SM, th = i * 2.399963;
    const o = taps === 1 ? vec2(0) : vec2(cos(phi.add(th)), sin(phi.add(th))).mul(r);
    const dm = texture(shadowRT.texture, suv.add(o)).level(0).x;
    acc = acc.add(exp(max(dz.sub(dm).sub(bias / U.lRange.value), 0).mul(float(-U.lRange.value).div(soft))));
  }
  const inside = st.x.greaterThan(0.002).and(st.x.lessThan(0.998)).and(st.y.greaterThan(0.002)).and(st.y.lessThan(0.998));
  return select(inside, acc.div(taps), 1.0);
};

const gPos = outPos.toAttribute(), gAux = outAux.toAttribute();
const gid = uint(instanceIndex);
const gRand = varying(vec4(hash(gid.mul(31).add(7)), hash(gid.mul(37).add(3)), hash(gid.mul(41).add(9)), hash(gid.mul(43).add(1))));
const gSize = U.grainR.mul(2).mul(hash(gid.mul(29).add(17)).mul(0.9).add(0.6));
const disc = uv().sub(0.5).mul(2);

const shadowMat = new THREE.SpriteNodeMaterial();
shadowMat.transparent = false; shadowMat.depthWrite = true;
shadowMat.positionNode = gPos.xyz; shadowMat.scaleNode = gSize.mul(mix(float(1.5), 0.7, gAux.w));
shadowMat.colorNode = Fn(() => {
  Discard(dot(disc, disc).greaterThan(1));
  return vec4(varying(lightDepth(gPos.xyz)), 0, 0, 1);
})();
const shadowGrains = new THREE.Sprite(shadowMat); shadowGrains.count = GRAINS; shadowGrains.frustumCulled = false;
const shadowScene = new THREE.Scene(); shadowScene.background = new THREE.Color(1, 1, 1); shadowScene.add(shadowGrains);

// ---------------------------------------------------------------- grains
const grainMat = new THREE.SpriteNodeMaterial();
grainMat.transparent = false; grainMat.depthWrite = true; grainMat.depthTest = true;
grainMat.positionNode = gPos.xyz; grainMat.scaleNode = gSize.mul(gAux.w.mul(-0.25).add(1.0)).mul(gPos.w.mul(gAux.w.oneMinus()).mul(-0.12).add(1.0));
const gShadow = varying(shadowAt(gPos.xyz, 4, 2.2, hash(gid).mul(6.283), mix(float(0.030), 0.55, gAux.w), 0.012));
const gMoved = varying(gPos.w), gAir = varying(gAux.w), gMacro = varying(gAux.xyz), gWorld = varying(gPos.xyz);
// per-grain mineral colour: mostly warm quartz, some pale, a few dark
const gAlbedo = varying(Fn(() => {
  const h = hash(gid.mul(53).add(29)), h2 = hash(gid.mul(59).add(31));
  const base = mix(vec3(0.50, 0.27, 0.125), vec3(0.72, 0.46, 0.25), h);
  const pale = mix(base, vec3(0.90, 0.76, 0.58), smoothstep(0.88, 0.98, h2));
  return mix(pale, vec3(0.26, 0.15, 0.085), smoothstep(0.0, 0.06, h2).oneMinus().mul(0.8));
})());
grainMat.colorNode = Fn(() => {
  const r2 = dot(disc, disc);
  Discard(r2.greaterThan(1));
  const nS = transformDirection(vec3(disc.x, disc.y, sqrt(r2.oneMinus())), cameraWorldMatrix);
  const V = normalize(cameraPosition.sub(gWorld));
  const macro = normalize(gMacro.add(vec3(1e-4)));
  // at rest in the figure the sculpted surface dominates; loose grains are lit as tiny spheres
  const kMacro = mix(0.80, 0.74, gMoved).sub(gAir.mul(0.42));
  const Nl = normalize(macro.mul(kMacro).add(nS.mul(kMacro.oneMinus())));
  const wrap = 0.10;
  const diff = saturate(dot(Nl, U.L).add(wrap).div(1 + wrap));
  const key = U.keyCol.mul(U.keyI).mul(diff).mul(gShadow);
  // light scattering forward through airborne grains (they glow when back-lit)
  const fwd = pow(saturate(dot(V, U.L.negate())), 3.0).mul(gAir).mul(gShadow).mul(2.2);
  const fillL = normalize(vec3(0.55, 0.35, 0.75));
  const fill = U.fillCol.mul(U.fillI).mul(saturate(dot(Nl, fillL).mul(0.6).add(0.4)));
  const sky = vec3(0.10, 0.10, 0.12).mul(Nl.y.mul(0.5).add(0.5)).mul(0.22);
  const rimL = normalize(vec3(0.62, 0.22, -0.75));
  const rim = vec3(0.30, 0.40, 0.62).mul(saturate(dot(Nl, rimL))).mul(pow(saturate(dot(Nl, V)).oneMinus(), 1.5)).mul(1.5);
  const bounce = U.keyCol.mul(0.20).mul(saturate(Nl.y.negate().mul(0.5).add(0.5))).mul(gShadow.mul(0.6).add(0.4));
  // sparkle: a few grains have a facet that catches the key light
  const facet = normalize(gRand.xyz.sub(0.5).add(nS.mul(0.35)));
  const H = normalize(U.L.add(V));
  const glint = pow(saturate(dot(facet, H)), 90.0).mul(smoothstep(0.62, 0.97, gRand.w)).mul(gShadow).mul(26.0);
  const col = gAlbedo.mul(key.add(fill).add(sky).add(bounce).add(rim)).add(U.keyCol.mul(gAlbedo).mul(fwd)).add(U.keyCol.mul(glint));
  return vec4(col, 1);
})();
const grains = new THREE.Sprite(grainMat); grains.count = GRAINS; grains.frustumCulled = false;
scene.add(grains);

// ---------------------------------------------------------------- dust: a faint lit haze carried by airborne grains
// (the first N drawn grains, one per simulated grain, are drawn a second time as large, soft, additive puffs)
const dustMat = new THREE.SpriteNodeMaterial();
dustMat.transparent = true; dustMat.depthWrite = false; dustMat.blending = THREE.AdditiveBlending;
dustMat.positionNode = gPos.xyz.add(vec3(hash(gid.mul(61).add(3)), hash(gid.mul(67).add(5)), hash(gid.mul(71).add(7))).sub(0.5).mul(0.05));
dustMat.scaleNode = hash(gid.mul(73).add(11)).mul(0.07).add(0.05);
const dShadow = varying(shadowAt(gPos.xyz, 4, 5.0, hash(gid).mul(6.283), float(0.7), 0.02));
dustMat.colorNode = Fn(() => {
  const r2 = dot(disc, disc);
  const soft = saturate(r2.oneMinus());
  const V = normalize(cameraPosition.sub(gWorld));
  const phase = pow(saturate(dot(V, U.L.negate())), 4.0).mul(1.6).add(0.45);
  const a = soft.mul(soft).mul(gAir).mul(U.dust);
  return vec4(U.keyCol.mul(vec3(1.0, 0.80, 0.58)).mul(U.keyI).mul(phase).mul(dShadow.mul(0.92).add(0.08)), a);
})();
const dust = new THREE.Sprite(dustMat); dust.count = N; dust.frustumCulled = false; dust.renderOrder = 2;
scene.add(dust);

const HAZE = vec3(0.0105, 0.0085, 0.0075);
// ---------------------------------------------------------------- ground: dark packed sand, a pool of light, soft shadows
const groundMat = new THREE.MeshBasicNodeMaterial();
groundMat.colorNode = Fn(() => {
  const X = positionWorld;
  const phi = interleavedGradientNoise(screenCoordinate.xy).mul(6.283);
  const sh = shadowAt(vec3(X.x, 0.004, X.z), 12, 5.0, phi, 0.05, 0.010);
  // wind ripples running across the gust direction (+X), broken up by two scales of noise
  const warp = mx_noise_float(vec3(X.x.mul(0.9), X.z.mul(0.55), 1.0)).mul(5.5).add(mx_noise_float(vec3(X.x.mul(3.3), X.z.mul(2.1), 7.0)).mul(1.3));
  const phase = X.x.mul(46.0).add(X.z.mul(6.0)).add(warp);
  const amp = mx_noise_float(vec3(X.x.mul(0.6), X.z.mul(0.6), 4.0)).mul(0.5).add(0.55);
  const slope = cos(phase).mul(0.30).mul(amp).add(sin(phase.mul(2.0).add(1.0)).mul(0.07));
  const fine = mx_noise_vec3(vec3(X.x.mul(260.0), X.z.mul(260.0), 2.0)).mul(0.22);
  const Ng = normalize(vec3(slope.negate().add(fine.x), 1.0, slope.mul(-0.13).add(fine.z)));
  const n1 = mx_noise_float(vec3(X.x.mul(2.1), X.z.mul(2.1), 0.0)).mul(0.5).add(0.5);
  const speck = hash(uint(floor(X.x.mul(700).add(40000)).mul(7919).add(floor(X.z.mul(700).add(40000)))));
  const albedo = mix(vec3(0.20, 0.135, 0.085), vec3(0.34, 0.24, 0.155), n1.mul(0.5).add(speck.mul(0.5)));
  // pool of raking light around the figure, falling to black
  const c = vec2(X.x.sub(0.45).mul(0.72), X.z.sub(0.05));
  const pool = exp(dot(c, c).div(-5.0));
  const poolWide = exp(dot(c, c).div(-50.0));
  const ndl = saturate(dot(Ng, U.L));
  const key = U.keyCol.mul(U.keyI).mul(ndl).mul(sh).mul(pool);
  const amb = vec3(0.020, 0.022, 0.030).mul(poolWide).mul(Ng.y);
  const V = normalize(cameraPosition.sub(X));
  const glint = pow(saturate(dot(normalize(Ng.add(vec3(speck.sub(0.5), 0.0, fract(speck.mul(17.0)).sub(0.5)).mul(0.5))), normalize(U.L.add(V)))), 70.0)
    .mul(smoothstep(0.86, 1.0, speck)).mul(sh).mul(pool).mul(5.0);
  const lit = albedo.mul(key.add(amb)).add(U.keyCol.mul(glint));
  // melt into the backdrop with distance so there is no horizon line
  const dist = length(X.sub(cameraPosition));
  return vec4(mix(HAZE, lit, exp(dist.mul(dist).div(-190.0))), 1);
})();
const ground = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), groundMat);
ground.rotation.x = -Math.PI / 2; scene.add(ground);

// backdrop: near-black, with a faint warm haze low behind the figure
scene.backgroundNode = Fn(() => {
  // view ray elevation: the haze colour sits on the horizon (where the ground fades to it) and falls to black above
  const ndc = vec4(screenUV.x.mul(2).sub(1), screenUV.y.oneMinus().mul(2).sub(1), 1, 1);
  const vdir = normalize(transformDirection(cameraProjectionMatrixInverse.mul(ndc).xyz, cameraWorldMatrix));
  const up = saturate(vdir.y);
  return mix(HAZE, vec3(0.0022, 0.0022, 0.003), smoothstep(0.0, 0.42, up));
})();

// ---------------------------------------------------------------- pointer: brush grains off the track
// boxes round the figure and round the pile: a drag that starts in one brushes grains instead of turning the camera
const ndc = new THREE.Vector2(), ray = new THREE.Raycaster();
const proxies = [new THREE.Box3(new THREE.Vector3(-0.85, 0, -0.36), new THREE.Vector3(0.22, 1.08, 0.36)),
                 new THREE.Box3(new THREE.Vector3(-0.95, 0, -0.95), new THREE.Vector3(2.4, 0.35, 0.95))];
const hit = new THREE.Vector3(), lastHit = new THREE.Vector3(); let hasLast = false, brushFrames = 0, lastMove = 0;
const brushVel = new THREE.Vector3();
function pointerRay(ev) {
  ndc.set(ev.clientX / innerWidth * 2 - 1, -(ev.clientY / innerHeight) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  let best = null;
  for (const b of proxies) { const h = ray.ray.intersectBox(b, hit); if (h && (!best || h.distanceTo(ray.ray.origin) < best.distanceTo(ray.ray.origin))) best = h.clone(); }
  return best;
}
renderer.domElement.addEventListener('pointerdown', ev => { if (pointerRay(ev)) controls.enabled = false; }, true);
addEventListener('pointerup', () => { controls.enabled = true; });
renderer.domElement.addEventListener('pointermove', ev => {
  const h = pointerRay(ev), now = performance.now();
  if (!h) { hasLast = false; return; }
  if (hasLast) {
    const dtm = Math.max((now - lastMove) / 1000, 1 / 240);
    brushVel.copy(h).sub(lastHit).divideScalar(dtm).clampLength(0, 3);
    if (brushVel.length() > 0.15) { U.rayO.value.copy(ray.ray.origin); U.rayD.value.copy(ray.ray.direction); U.brushVel.value.copy(brushVel); brushFrames = 2; }
  }
  lastHit.copy(h); hasLast = true; lastMove = now;
});
// scripted brush for automated checks and captures: __demo.brush(x0, y0, x1, y1) in pixels
state.brush = (x0, y0, x1, y1, steps = 14) => { let i = 0; const go = () => {
  const k = i / steps, ev = { clientX: x0 + (x1 - x0) * k, clientY: y0 + (y1 - y0) * k };
  renderer.domElement.dispatchEvent(new PointerEvent('pointermove', ev)); if (i++ < steps) setTimeout(go, 16); }; go(); };

// ---------------------------------------------------------------- controls + loop
const fmt = v => `${v.toFixed(1)} s`;
const scrub = slider(app.panel, 'time', 0, LOOP, ((clock.t % LOOP) + LOOP) % LOOP, v => state.seek(v), { step: 0.01, format: fmt });
slider(app.panel, 'speed', 0.1, 2, 1, v => { clock.speed = v; }, { step: 0.05, format: v => `${v.toFixed(2)}x` });
slider(app.panel, 'sun', -180, 180, sun.az, v => { sun.az = v; setLight(sun.az, sun.el); }, { step: 1, format: v => `${Math.round(v)}°` });
slider(app.panel, 'dust', 0, 0.03, U.dust.value, v => { U.dust.value = v; }, { step: 0.0005, format: v => (v * 1000).toFixed(1) });
const tour = app.orbit({ speed: 0.045, bob: 0.05, button: false });
const [playBtn, , tourBtn] = buttons(app.panel, [
  ['pause', () => { if (clock.playing) clock.playing = false; else state.play(); }],
  ['again', () => { clock.t = 0; state.play(); }],
  ['tour', () => (tour.on ? tour.stop() : tour.resume())],
]);
Object.assign(state, { grains: GRAINS, particles: N, bakedFrames: F, loop: LOOP, phases: { stand: [0, T1], collapse: [T1, T2], pile: [T2, T3], reform: [T3, T4] } });

// on a short window the open about card would cover the controls: fold it (once, as it appears; the viewer can open it)
const card = document.getElementById('dx-card');
let cardChecks = 240;
function fitCard() {
  if (!card || card.style.display === 'none' || !card.open || params.shot) return false;
  const a = card.getBoundingClientRect(), b = app.panel.getBoundingClientRect();
  if (a.bottom > b.top - 8 && a.left < b.right && a.right > b.left) card.open = false;
  return true;
}
addEventListener('resize', () => { cardChecks = 0; fitCard(); });

let lastReal = performance.now();
app.start(c => {
  const t = ((c.t % LOOP) + LOOP) % LOOP;
  U.frame.value = t < T1 ? 0 : t < T2 ? (t - T1) / T.collapse * (F - 1) + 0.9 * Math.min(1, (t - T1) / 0.4) : F - 1 + 0.9;
  if (t >= T4) U.frame.value = 0;
  U.reT.value = t >= T3 && t < T4 ? t - T3 + 1e-3 : -1;
  state.phase = t < T1 ? 'stand' : t < T2 ? 'collapse' : t < T3 ? 'pile' : t < T4 ? 'reform' : 'stand';
  const now = performance.now(); U.dt.value = Math.min((now - lastReal) / 1000, 1 / 30); lastReal = now;
  U.brush.value = brushFrames > 0 ? 1 : 0; brushFrames--;
  renderer.compute(placeGrains);
  renderer.setRenderTarget(shadowRT); renderer.render(shadowScene, lightCam); renderer.setRenderTarget(null);
  if (c.playing && !params.shot) scrub.set(t);
  if (cardChecks > 0) { if (fitCard()) cardChecks = 0; else cardChecks--; }   // once, when the card shows
  playBtn.textContent = c.playing ? 'pause' : 'play';
  tourBtn.classList.toggle('on', tour.on);
});
