// Wind tunnel: the air round a sculpture, solved by Daedala's smoke solver and baked to a loop of velocity slices (a 3D
// texture), and about a million and a half smoke particles carried through it live in a WebGPU compute pass, kept out of the
// sculpture by its distance field. A polished floor mirrors it all; bloom on the smoke.
// The data is the bake's (bake.mjs).
import { createApp, slider, toggle, buttons, loadBin, loadJSON, params } from './shell.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { makePath, playPath } from 'daedala/solvers/path';
import {
  Fn, If, float, uint, vec2, vec3, vec4, uniform, instancedArray, instanceIndex, texture3DLevel, hash, mix, max, min,
  smoothstep, clamp, floor, fract, abs, dot, normalize, length, exp, positionGeometry, positionWorld, cameraProjectionMatrix,
  cameraViewMatrix, screenSize, varying, uv, attribute,
} from 'three/tsl';

const app = await createApp({
  title: 'Wind tunnel',
  subtitle: 'Air round a twisted sculpture, solved by Daedala and baked to a loop; a WebGPU compute pass carries the smoke through it.',
  background: 0x020305, bloom: { strength: 0.38, radius: 0.5, threshold: 0.2 },
  camera: { fov: 30, pos: [-2.2, 1.45, 7.0], target: [1.15, 1.35, 0], near: 0.1, far: 200 },
  about: {
    what: 'A wind tunnel round a sculpture. Daedala solved the air once and stored it as a loop of 3D velocity slices; 1.5 million smoke particles are carried through it on the GPU every frame, so the sliders act at once.',
    model: 'A band drawn along a figure of eight (<code>generate</code>), joined and filleted by voxel <code>remesh</code>, evened by <code>remesh</code>; a lathed plinth; sky visibility by <code>occlusion</code>; <code>export</code>. Its <code>sdf</code> makes the tunnel\'s solid cells and keeps the smoke out.',
    simulation: 'Daedala\'s <code>smoke</code> solver as a wind tunnel.',
    page: 'A compute pass moves each particle through two blended slices, slides it along the sculpture and recycles it upstream; drawn as streaks, cool in the free stream, warm where the air turns.',
    tryit: 'Drag to look round (the tour stops; double-click resumes it). Slow the wind, spread the smoke into sheets and shift them across the wake, or show the baked field.',
    collapsed: innerHeight < 860,   // (open, it would cover the controls on a short screen)
  },
});
const { THREE, renderer, scene, camera, controls, clock, state, post, scenePass } = app;
const meta = await loadJSON('./data/meta.json');
app.expect(meta.bytes);
{ // the simulation's numbers, from the bake
  const dd = [...document.querySelectorAll('#dx-card dt')].find(e => e.textContent === 'Simulation')?.nextElementSibling;
  if (dd) dd.innerHTML = `Daedala's <code>smoke</code> solver as a wind tunnel: ${(meta.sim.cells / 1e6).toFixed(1)} million cells of ${(meta.sim.dx * 100).toFixed(0)} cm, air in at ${meta.U} m/s. Once the wake has formed, ${meta.slices} slices ${meta.sliceDt.toFixed(2)} s apart (this example's <code>windslices</code> op), the end cross-faded into the start.`;
}
const [velData, sdfData, gltf] = await Promise.all([
  loadBin('./data/velocity.bin', Uint8Array), loadBin('./data/sdf.bin', Uint8Array),
  loadBin('./data/sculpture.glb', Uint8Array).then(b => new GLTFLoader().parseAsync(b.buffer, './data/')),
]);

// ---------------------------------------------------------------- baked textures
function tex3d(data, w, h, d, format) {
  const t = new THREE.Data3DTexture(data, w, h, d);
  t.format = format; t.type = THREE.UnsignedByteType; t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping; t.colorSpace = THREE.NoColorSpace; t.unpackAlignment = 1; t.needsUpdate = true;
  return t;
}
const [RX, RY, RZ] = meta.res, NS = meta.slices, U = meta.U;
const velTex = tex3d(velData, RX, RY, RZ * NS, THREE.RGBAFormat);
const [SX, SY, SZ] = meta.sdf.res;
const sdfTex = tex3d(sdfData, SX, SY, SZ, THREE.RedFormat);
const bmin = vec3(...meta.bmin), bsize = vec3(...meta.bmax.map((v, i) => v - meta.bmin[i]));
const smin = vec3(...meta.sdf.bmin), ssize = vec3(...meta.sdf.bmax.map((v, i) => v - meta.sdf.bmin[i]));
// the smoke's own box: released just inside x0, gone past x1
const X0 = -3, X1 = meta.bmax[0] - 0.05, YTOP = 3.62, ZSIDE = 2.0;

// ---------------------------------------------------------------- uniforms
const N = Math.round(parseFloat(params.get('n') ?? 1.5) * 1e6);
const NY = +(params.get('ny') ?? 56), NZ = +(params.get('nz') ?? 5), NF = NY * NZ;   // smoke-wire lattice: NZ sheets, NY threads in each
const uDt = uniform(0), uPhase = uniform(0), uWind = uniform(1), uSpread = uniform(0), uOffset = uniform(0), uSeed = uniform(0),
  uInit = uniform(1), uGain = uniform(1), uSlices = uniform(0), uQuality = uniform(1);

// field sample: two neighbouring time slices, each shifted along the stream by how far the wake drifts in between
const fieldAt = Fn(([p]) => {
  const s0 = floor(uPhase), f = fract(uPhase), s1 = s0.add(1).mod(NS);
  const conv = smoothstep(0.3, 1.4, p.x).mul(0.72 * U * meta.sliceDt);
  const lo = vec3(0.5 / RX, 0.5 / RY, 0.5 / RZ), hi = vec3(1).sub(lo);
  const tap = (slice, dx) => {
    const u = clamp(p.sub(vec3(dx, 0, 0)).sub(bmin).div(bsize), lo, hi);
    const c = texture3DLevel(velTex, vec3(u.xy, u.z.add(slice).div(NS)), 0);
    const e = c.xyz.mul(2).sub(1);
    return vec4(e.mul(abs(e)).mul(meta.velRange), c.w.mul(c.w).mul(meta.vortRange));
  };
  const a = tap(s0, conv.mul(f)), b = tap(s1, conv.mul(f.sub(1)));
  const r = mix(a, b, f);
  return vec4(r.xyz.add(vec3(U, 0, 0)), r.w);
});
// the sculpture's signed distance (m) at a point inside its box (u: the box's 0..1 coordinates)
const sdfAt = u => texture3DLevel(sdfTex, u, 0).r.mul(2).sub(1).mul(meta.sdf.range);

// ---------------------------------------------------------------- particles
const P = instancedArray(N, 'vec4');   // xyz, age
const V = instancedArray(N, 'vec4');   // velocity, heat (how much turning air the particle has been through)
const S = instancedArray(N, 'float');  // which smoke thread the particle belongs to

// A particle picks a new thread every time it is released, so threads that run through the wake are fed as evenly as the others.
const seedOf = Fn(([i, salt, fil]) => {
  const iy = fil.mod(uint(NY)), iz = fil.div(uint(NY));
  const r1 = hash(i.add(salt)), r2 = hash(i.add(salt).add(uint(7919))), r3 = hash(i.add(salt).add(uint(104729)));
  const stagger = float(iz).div(NZ).mul(smoothstep(0.0, 0.05, uSpread));   // spread sheets interleave their threads
  const y = float(iy).add(stagger).add(0.5).div(NY).mul(3.45).add(0.1);
  const z = float(iz).sub((NZ - 1) / 2).mul(uSpread).add(uOffset);
  const ang = r1.mul(6.2832), rad = r2.mul(r2).mul(0.007);          // each thread has a little body
  return vec4(0, y.add(ang.sin().mul(rad)), z.add(ang.cos().mul(rad)), r3);
});

const SKIN = 0.012, texel = vec3(1 / SX, 1 / SY, 1 / SZ);
const step = Fn(() => {
  const i = instanceIndex, p = P.element(i), v = V.element(i);
  const pos = p.xyz.toVar(), age = p.w.toVar(), heat = v.w.toVar();
  const salt = uint(uSeed);
  const pick = uint(hash(i.add(salt).add(uint(15485863))).mul(NF)).min(uint(NF - 1));
  If(uInit.greaterThan(0.5), () => {
    const s = seedOf(i, salt, pick); S.element(i).assign(float(pick));
    pos.assign(vec3(s.w.mul(X1 - X0).add(X0), s.y, s.z)); age.assign(s.w.mul(4)); heat.assign(0);
  });
  const fld = fieldAt(pos), vel = fld.xyz.toVar();
  // keep out of the sculpture: a particle within the skin is put back on it and slides along it
  const su = pos.sub(smin).div(ssize);
  If(su.x.greaterThan(0).and(su.x.lessThan(1)).and(su.y.greaterThan(0)).and(su.y.lessThan(1)).and(su.z.greaterThan(0)).and(su.z.lessThan(1)), () => {
    const d = sdfAt(su);
    If(d.lessThan(SKIN), () => {
      const n = normalize(vec3(
        sdfAt(su.add(vec3(texel.x, 0, 0))).sub(sdfAt(su.sub(vec3(texel.x, 0, 0)))),
        sdfAt(su.add(vec3(0, texel.y, 0))).sub(sdfAt(su.sub(vec3(0, texel.y, 0)))),
        sdfAt(su.add(vec3(0, 0, texel.z))).sub(sdfAt(su.sub(vec3(0, 0, texel.z))))).add(vec3(0, 1e-6, 0)));
      pos.addAssign(n.mul(float(SKIN).sub(d)));
      vel.subAssign(n.mul(min(dot(vel, n), 0)));
    });
  });
  const dt = uDt.mul(uWind);
  pos.addAssign(vel.mul(dt)); age.addAssign(dt);
  heat.assign(mix(heat, clamp(fld.w.div(4.5 * U), 0, 1), clamp(dt.mul(5), 0, 1)));
  const out = pos.x.greaterThan(X1).or(pos.y.greaterThan(YTOP + 0.3)).or(abs(pos.z).greaterThan(ZSIDE)).or(pos.y.lessThan(0.004)).or(age.greaterThan(14));
  If(out.and(uInit.lessThan(0.5)), () => {
    const s = seedOf(i, salt, pick); S.element(i).assign(float(pick));
    pos.assign(vec3(float(X0 + 0.03).add(s.w.mul(U).mul(dt)), s.y, s.z)); age.assign(0); heat.assign(0);
    vel.assign(vec3(U, 0, 0));
  });
  p.assign(vec4(pos, age)); v.assign(vec4(vel, heat));
})().compute(N);

// streak quads, expanded in clip space
const quad = new THREE.BufferGeometry();
quad.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0]), 3));
quad.setIndex([0, 1, 2, 0, 2, 3]);
const uStreak = uniform(0.03), uWidth = uniform(+(params.get('w') ?? 1.3) * renderer.getPixelRatio());
const GAIN = +(params.get('gain') ?? 0.0055), MIRROR_STEP = 4;
function smokeMaterial(mirror) {
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
  const p = P.toAttribute(), v = V.toAttribute();
  const flip = vec3(1, mirror ? -1 : 1, 1);
  const vp = cameraProjectionMatrix.mul(cameraViewMatrix);
  const ca = vp.mul(vec4(p.xyz.mul(flip), 1)), cb = vp.mul(vec4(p.xyz.sub(v.xyz.mul(uStreak.mul(uWind))).mul(flip), 1));
  const end = positionGeometry.x, side = positionGeometry.y;
  const na = ca.xy.div(ca.w), nb = cb.xy.div(cb.w);
  const d = nb.sub(na).mul(screenSize).mul(0.5), len = max(length(d), 1e-4), dir = d.div(len), perp = vec2(dir.y.negate(), dir.x);
  const c = mix(ca, cb, end);
  const off = perp.mul(side).add(dir.mul(end.mul(2).sub(1))).mul(uWidth).mul(mirror ? 2.4 : 1).div(screenSize).mul(2);
  m.vertexNode = vec4(c.xy.add(off.mul(c.w)), c.z, c.w);

  const speed = length(v.xyz).div(U), heat = v.w;
  const fid = uint(S.toAttribute()), r = hash(fid.add(uint(31)));
  const fade = smoothstep(0.03, 0.3, speed).mul(smoothstep(0, 0.1, p.w)).mul(smoothstep(X0, X0 + 1.5, p.x)).mul(smoothstep(X1 - 0.1, X1 - 1.7, p.x)).mul(smoothstep(14, 10, p.w));
  const cool = vec3(0.40, 0.66, 1.25), pale = vec3(1.0, 1.08, 1.2), warm = vec3(1.0, 0.50, 0.17), gold = vec3(1.0, 0.80, 0.52);
  const hot = mix(warm, gold, smoothstep(0.55, 1.0, heat));
  const col = mix(mix(cool, pale, smoothstep(0.8, 1.35, speed)), hot, smoothstep(0.10, 0.6, heat));
  const plane = abs(float(fid.div(uint(NY))).sub((NZ - 1) / 2)).div(Math.max(1, (NZ - 1) / 2));
  const bright = mix(0.5, 1.0, r).mul(mix(1.0, 0.3, plane.mul(smoothstep(0.0, 0.05, uSpread)))).mul(mix(1.0, 1.7, smoothstep(0.1, 0.8, heat)));
  // a streak that is foreshortened covers fewer pixels: keep its energy roughly constant
  const energy = clamp(float(9).div(len.add(3)), 0.4, 2.0);
  const ground = mirror ? exp(p.y.mul(-1.1)).mul(0.9) : float(1);
  const vCol = varying(vec4(col.mul(bright).mul(fade).mul(energy).mul(ground), 1));
  const vSide = varying(vec2(end, side));
  const s2 = float(1).sub(vSide.y.mul(vSide.y));
  m.colorNode = vCol.xyz.mul(s2.mul(s2)).mul(mix(1.0, 0.3, vSide.x)).mul(uGain).mul(uQuality.reciprocal()).mul(GAIN * 1.5e6 / N * (mirror ? MIRROR_STEP / 2.4 : 1));
  return m;
}
const streaks = new THREE.Mesh(quad, smokeMaterial(false)); streaks.count = N; streaks.frustumCulled = false; streaks.renderOrder = 3;
const mirrored = new THREE.Mesh(quad, smokeMaterial(true)); mirrored.count = Math.floor(N / MIRROR_STEP); mirrored.frustumCulled = false; mirrored.renderOrder = 1;
if (!params.has('nodraw')) scene.add(streaks); if (!params.has('nomirror')) scene.add(mirrored);

// ---------------------------------------------------------------- the baked field (toggle): vorticity on the sheets' plane and a level plane
const sliceMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
{
  const f = fieldAt(positionWorld), w = clamp(f.w.div(12 * U), 0, 1), sp = length(f.xyz).div(U);
  const edge = smoothstep(0.0, 0.06, min(uv().x, min(uv().y, min(float(1).sub(uv().x), float(1).sub(uv().y)))));
  const base = vec3(0.004, 0.008, 0.020).mul(smoothstep(0.0, 1.3, sp).add(0.25));
  const ink = mix(vec3(0.10, 0.32, 1.0), vec3(1.0, 0.56, 0.20), smoothstep(0.25, 0.8, w)).mul(w.pow(1.6)).mul(0.6);
  sliceMat.colorNode = base.add(ink).mul(edge).mul(uSlices);
}
const span = [meta.bmax[0] - meta.bmin[0] - 0.1, meta.bmax[1] - meta.bmin[1] - 0.05], mid = (meta.bmax[0] + meta.bmin[0]) / 2;
const sliceV = new THREE.Mesh(new THREE.PlaneGeometry(span[0], span[1]), sliceMat); sliceV.position.set(mid, span[1] / 2 + 0.02, 0);
const sliceH = new THREE.Mesh(new THREE.PlaneGeometry(span[0], meta.bmax[2] - meta.bmin[2] - 0.1), sliceMat); sliceH.rotation.x = -Math.PI / 2; sliceH.position.set(mid, 1.55, 0);
const slices = new THREE.Group(); slices.add(sliceV, sliceH); slices.visible = false; slices.traverse(o => { o.renderOrder = 2.5; }); scene.add(slices);

// ---------------------------------------------------------------- sculpture, plinth, floor, light
const envScene = new THREE.Scene();
const panel = (w, h, pos, color, k) => {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(k), side: THREE.DoubleSide }));
  m.position.set(...pos); m.lookAt(0, 1.2, 0); envScene.add(m);
};
envScene.background = new THREE.Color(0x000000);
panel(9, 1.2, [3, 9, 1], 0xcfe0ff, 5);          // long overhead strip
panel(2.5, 7, [8, 2.5, -5], 0xffb070, 9);       // warm rim from behind, downstream
panel(2, 7, [-8, 3, -4], 0x7fa8ff, 7);          // cool rim from behind, upstream
panel(6, 4, [-3, 2, 9], 0x8ea0c0, 2);         // soft front fill (a sheen on the lacquer)
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(envScene, 0.02).texture;

// one mesh: the lacquered sculpture and the stone plinth told apart by _STONE; _AO is the sky each point sees (Daedala's occlusion)
const ao = attribute('_ao', 'float'), stoneW = attribute('_stone', 'float');
const finish = new THREE.MeshPhysicalNodeMaterial({ metalness: 0, clearcoatRoughness: 0.06 });
finish.colorNode = mix(vec3(0.0015, 0.0018, 0.0025), vec3(0.0006, 0.0006, 0.0008), stoneW);
finish.roughnessNode = mix(float(0.2), float(0.72), stoneW);
finish.clearcoatNode = mix(float(1), float(0), stoneW);
finish.specularIntensityNode = mix(float(1), float(0.6), stoneW);
finish.aoNode = mix(ao.mul(ao), ao, stoneW);
gltf.scene.traverse(o => { if (o.isMesh) o.material = finish; });
scene.add(gltf.scene);
// polished floor: a mirrored copy of the model and the smoke under a mostly opaque dark sheet
const reflection = gltf.scene.clone(); reflection.scale.y = -1; scene.add(reflection);
const floorMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
{
  const r = length(positionWorld.xz.sub(vec2(0.8, 0)));
  floorMat.colorNode = mix(vec3(0.0012, 0.0016, 0.0024), vec3(0.008, 0.011, 0.017), smoothstep(8, 0, r));
  floorMat.opacityNode = mix(0.99, 0.86, smoothstep(9, 1, r));
}
const ground = new THREE.Mesh(new THREE.CircleGeometry(40, 96), floorMat); ground.rotation.x = -Math.PI / 2; ground.renderOrder = 2; scene.add(ground);
const key = new THREE.DirectionalLight(0xbfd4ff, 1.6); key.position.set(-3, 6, -6); scene.add(key);
const rim = new THREE.DirectionalLight(0xffa25e, 2.2); rim.position.set(6, 2.5, -5); scene.add(rim);

// ---------------------------------------------------------------- post: bloom on the smoke (the shell's)
if (params.get('msaa')) scenePass.options.samples = +params.get('msaa');

// ---------------------------------------------------------------- the tour: a camera path round the tunnel, looping
// (keys [time, eye, look]; the first key held at both ends so the loop joins at rest)
const KEYS = [
  [0, [-2.2, 1.45, 7.0], [1.15, 1.35, 0]],
  [4, [-2.2, 1.45, 7.0], [1.15, 1.35, 0]],
  [16, [-0.6, 0.6, 4.4], [0.3, 1.7, 0]],        // low and near: up through the big loop
  [28, [4.6, 1.7, 5.2], [1.0, 1.4, 0]],         // beside the wake
  [40, [8.5, 3.2, 3.0], [1.2, 1.2, 0]],         // downstream, back up the wake
  [52, [4.0, 2.2, -6.0], [1.0, 1.3, 0]],        // the far side
  [64, [-3.5, 2.0, -6.5], [0.8, 1.4, 0]],
  [76, [-6.5, 4.6, 2.0], [1.2, 1.2, 0]],        // high upstream, over the smoke threads
  [88, [-2.2, 1.45, 7.0], [1.15, 1.35, 0]],
  [91, [-2.2, 1.45, 7.0], [1.15, 1.35, 0]],
];
const path = makePath({ keys: KEYS, spacing: 0.5, gaze: 1.6 }), play = playPath(path);
const tour = { on: !params.get('cam') && !params.has('notour'), t: +(params.get('tour') ?? 0), blend: 1, from: null };   // ?tour=<s>: start there
function stopTour() { tour.on = false; tourBtn.classList.remove('on'); }
function startTour() {   // from wherever the camera is: ease into the path over a few seconds
  tour.from = { eye: camera.position.toArray(), look: controls.target.toArray() }; tour.blend = 0; tour.on = true; tourBtn.classList.add('on');
}
renderer.domElement.addEventListener('pointerdown', stopTour);
renderer.domElement.addEventListener('wheel', stopTour, { passive: true });
renderer.domElement.addEventListener('dblclick', startTour);
function tourCamera(dt) {
  tour.t = (tour.t + dt) % path.end;
  const k = play(tour.t);
  let eye = k.eye, look = k.look;
  if (tour.blend < 1) {
    tour.blend = Math.min(1, tour.blend + dt / 3); const s = tour.blend * tour.blend * (3 - 2 * tour.blend);
    eye = eye.map((v, c) => tour.from.eye[c] + (v - tour.from.eye[c]) * s); look = look.map((v, c) => tour.from.look[c] + (v - tour.from.look[c]) * s);
  }
  camera.position.set(...eye); controls.target.set(...look);
}

// ---------------------------------------------------------------- controls
for (const [k, u] of [['wind', uWind], ['spread', uSpread], ['shift', uOffset]]) if (params.get(k)) u.value = parseFloat(params.get(k));
slider(app.panel, 'wind speed', 0.25 * U, 2 * U, uWind.value * U, v => setWind(v / U), { format: v => `${v.toFixed(1)} m/s` });
slider(app.panel, 'smoke sheets · spacing', 0.0, 0.3, uSpread.value, v => { uSpread.value = v; }, { format: v => `${(v * 100).toFixed(0)} cm` });
slider(app.panel, 'smoke sheets · shift', -1.2, 1.2, uOffset.value, v => { uOffset.value = v; sliceV.position.z = v; }, { format: v => `${v.toFixed(2)} m` });
slider(app.panel, 'streak length', 0.01, 0.08, uStreak.value, v => { uStreak.value = v; }, { format: v => `${(v * 1000).toFixed(0)} ms` });
sliceV.position.z = uOffset.value;
const setSlices = on => { slices.visible = on; uSlices.value = on ? 1 : 0; uGain.value = on ? 0.3 : 1; fieldBox.checked = on; };
const fieldBox = toggle(app.panel, 'show the baked field', false, setSlices);
if (params.get('slices')) setSlices(true);
let paused = false;
const [tourBtn, pauseBtn] = buttons(app.panel, [['tour', () => (tour.on ? stopTour() : startTour())], ['pause the smoke', () => setPaused(!paused)]]);
function setPaused(on) { paused = on; pauseBtn.classList.toggle('on', on); }
if (tour.on) tourBtn.classList.add('on');

// ---------------------------------------------------------------- run
// field time = clock.t * wind + offset, so seek(t) lands on the same field; the offset absorbs wind-slider changes so it never jumps
let fieldOff = 0, fieldT = clock.t * uWind.value, frozen = 0;
const setWind = v => { fieldOff += (clock.t - frozen) * (uWind.value - v); uWind.value = v; };
const advance = (dt, t) => { fieldT = t; uPhase.value = ((fieldT / meta.sliceDt) % NS + NS) % NS; uDt.value = dt; uSeed.value = (uSeed.value + 1) % 65536; renderer.compute(step); };
// pre-roll so the first frame already has a developed wake
uInit.value = 1; uDt.value = 0; renderer.compute(step); uInit.value = 0;
const PRE = 540;
for (let k = 0; k < PRE; k++) advance(1 / 60, fieldT - (PRE - 1 - k) / 60 * uWind.value);

// If the machine cannot hold 60 fps, draw a smaller (still unbiased) share of the particles, brighter. Never while capturing.
const adaptive = !params.shot && params.t === null && !params.get('n');
let slowFor = 0, fastFor = 0;
function setQuality(q) {
  uQuality.value = q; streaks.count = Math.floor(N * q); mirrored.count = Math.floor(N * q / MIRROR_STEP); state.quality = q;
}
let lastT = clock.t;
const tune = { uWind, uSpread, uOffset, uGain, uStreak, uWidth };
Object.assign(state, { particles: N, slices: NS, quality: 1, setSlices, setQuality, tour, set(k, v) { if (k === 'uWind') setWind(v); else tune[k].value = v; } });
app.start(c => {
  let dt = c.t - lastT; lastT = c.t;
  if (dt < 0 || dt > 0.1) dt = 1 / 60;       // a seek: take one ordinary step
  if (paused) { frozen += dt; dt = 0; }
  if (dt > 0) {                              // keep each step under about a third of a voxel
    const n = Math.min(4, Math.max(1, Math.ceil(dt * uWind.value * U / 2 / 0.012))), t1 = (c.t - frozen) * uWind.value + fieldOff;
    for (let k = 1; k <= n; k++) advance(dt / n, t1 - dt * uWind.value * (1 - k / n));
  }
  if (adaptive && c.playing && state.fps > 0) {
    slowFor = state.fps < 52 ? slowFor + 1 : 0; fastFor = state.fps > 58 ? fastFor + 1 : 0;
    if (slowFor > 120 && uQuality.value > 0.35) { setQuality(Math.max(0.35, uQuality.value * 0.8)); slowFor = 0; }
    if (fastFor > 1200 && uQuality.value < 1) { setQuality(Math.min(1, uQuality.value * 1.1)); fastFor = 0; }
  }
  if (tour.on) tourCamera(c.playing ? Math.min(c.dt, 0.1) : 0);
});
