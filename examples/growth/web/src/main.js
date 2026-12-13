// Growth: gold veins grown over a dark ceramic figure by shortest paths (baked by Daedala: scenes/growth.ts), then beads
// and blossoms. Everything on screen is a function of the clock (growth, bloom, the turn of the figure), so ?t= and
// seek(t) are repeatable.
//   ?t=<s> the clock frozen there   ?view=wide|mid|close the tour's framing   ?cam=x,y,z,tx,ty,tz a fixed camera
//   ?blossoms=0..1  ?bloom=<strength>  ?dof=0  ?bokeh=<scale>  ?rtip=<m> a hair-thin tip's radius  ?shot no UI
import { createApp, loadBin, loadJSON, params, slider, toggle, buttons } from './shell.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import {
  uniform, attribute, float, vec2, vec3, vec4, color, mix, smoothstep, clamp, exp, pow, sin, max, min, length, dot,
  Fn, cross, positionGeometry, positionLocal, normalLocal, normalView, positionView, screenUV, mx_noise_float, mx_fractal_noise_float,
} from 'three/tsl';

const D = './data/';
const Q = k => (params.get(k) !== null && params.get(k) !== '' ? parseFloat(params.get(k)) : null);

const app = await createApp({
  title: 'Growth',
  subtitle: 'Gold veins find their way over a pierced figure: thousands of tips routed by shortest paths to three roots, merging like rivers. Drag time.',
  about: {
    what: 'A vein network spreads over a dark ceramic figure from three roots at its foot; the glaze follows it, beads gather along the veins and blossoms open at their ends. It loops.',
    model: 'Signed-distance ellipsoids and round cones run together by a smooth minimum (<code>generate</code>), made one closed surface by <code>remesh</code> voxel, evened to 1 cm edges by <code>remesh</code> isotropic. Plinth: a <code>generate</code> lathe. Blossom: <code>leaf</code>.',
    simulation: '<code>scatter</code> drops 3,200 tips; <code>shortestpath</code> routes arteries to the roots, makes their ground cheap, then routes every tip, so the paths merge like rivers. <code>smooth</code> relaxes them; flow<sup>0.4</sup> is the width, the length from the root the birth. <code>occlusion</code> shades the surface.',
    page: 'Tubes revealed by birth with a hot front and pulses; glaze, beads and blossoms follow the arrival field. Depth of field, bloom. three.js WebGPU.',
    tryit: 'Drag time or pause; change the blossoms, glow and speed; orbit (double-click resumes the tour).',
    collapsed: innerHeight < 900,
  },
  bloom: false,
  background: 0x050506,
  camera: { fov: 26, pos: [0.4, 1.35, 5.4], target: [0, 1.0, 0], near: 0.1, far: 60 },
});
const { THREE, renderer, scene, camera, controls, post, scenePass, clock, panel, state } = app;

// ------------------------------------------------------------------------------------------------ data
const meta = await loadJSON(D + 'meta.json');
app.expect(meta.bytes);
const TYPES = { float32: Float32Array, int16: Int16Array, uint16: Uint16Array, uint32: Uint32Array, uint8: Uint8Array };
const bin = name => loadBin(D + name, TYPES[meta.files[name]?.dtype] ?? Float32Array);
const NAMES = ['host_pos', 'host_nrm', 'host_idx', 'host_arrival', 'host_veindist', 'host_ao', 'vein_pos', 'vein_nrm', 'vein_birth', 'vein_width',
  'vein_curve_idx', 'vein_curve_count', 'vein_curve_depth', 'blossom_pos', 'blossom_nrm', 'blossom_birth', 'blossom_rand', 'blossom_size',
  'spore_pos', 'spore_nrm', 'spore_birth', 'spore_rand', 'spore_size', 'plinth_pos', 'plinth_nrm', 'plinth_idx',
  'flower_pos', 'flower_nrm', 'flower_part', 'flower_shade', 'flower_idx'];
const A = Object.fromEntries(await Promise.all(NAMES.map(async n => [n, await bin(n + '.bin')])));
const S = meta.scale;
const f32 = (a, k) => { const o = new Float32Array(a.length); for (let i = 0; i < a.length; i++) o[i] = a[i] * k; return o; };
const G_MAX = S.arrivalMax * 1.03;          // growth is measured in metres of path length from the roots

// ------------------------------------------------------------------------------------------------ uniforms
const G = uniform(0);                        // growth distance reached
const uTime = uniform(0);
const AMBER = color(1.0, 0.44, 0.10);
const HOT = color(1.0, 0.78, 0.42);

// ------------------------------------------------------------------------------------------------ stage
const turntable = new THREE.Group();
scene.add(turntable);

scene.backgroundNode = (() => {
  const p = screenUV.sub(vec2(0.5, 0.47));
  const r = length(p.mul(vec2(1.15, 1.0)));
  return mix(color(0.070, 0.062, 0.058), color(0.004, 0.004, 0.006), smoothstep(0.0, 0.62, r));
})();

// studio environment: a few soft boxes, prefiltered
{
  const env = new THREE.Scene();
  env.background = new THREE.Color(0x020203);
  const box = (w, h, col, i, pos) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(col).multiplyScalar(i), side: THREE.DoubleSide }));
    m.position.set(...pos); m.lookAt(0, 1, 0); env.add(m);
  };
  box(7, 5, 0xfff1e0, 7, [-6, 7, 5]);          // big warm key, high left
  box(2.2, 9, 0xcfe0ff, 10, [8, 3, -5]);       // cool rim strip, back right
  box(1.6, 8, 0xffe2c4, 5, [-8, 2.5, -4]);     // warm rim strip, back left
  box(12, 3, 0x9aa6c0, 0.6, [0, -3, 7]);       // faint low fill
  box(5, 5, 0xffffff, 2.0, [0, 11, 0]);        // top
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(env, 0.02).texture;
  scene.environmentIntensity = 0.9;
}
const key = new THREE.DirectionalLight(0xfff0e0, 1.5);
key.position.set(-3.2, 5.5, 3.6); key.target.position.set(0, 0.9, 0);
key.castShadow = true; key.shadow.mapSize.set(2048, 2048);
Object.assign(key.shadow.camera, { left: -2, right: 2, top: 2.4, bottom: -1.6, near: 1, far: 14 });
key.shadow.bias = -0.0004; key.shadow.normalBias = 0.012; key.shadow.radius = 5;
const rim = new THREE.DirectionalLight(0xbcd0ff, 1.1); rim.position.set(4.5, 2.5, -4.5);
scene.add(key, key.target, rim);

// ------------------------------------------------------------------------------------------------ host: the glazed figure
{
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(A.host_pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(f32(A.host_nrm, 1 / 32767), 3));
  g.setAttribute('arrival', new THREE.BufferAttribute(f32(A.host_arrival, S.arrivalMax / 65535), 1));
  g.setAttribute('veindist', new THREE.BufferAttribute(f32(A.host_veindist, S.veinDistMax / 65535), 1));
  g.setAttribute('occ', new THREE.BufferAttribute(f32(A.host_ao, 1 / 255), 1));
  g.setIndex(new THREE.BufferAttribute(A.host_idx, 1));
  const arr = attribute('arrival', 'float'), vd = attribute('veindist', 'float'), occ = attribute('occ', 'float');
  const age = G.sub(arr);
  const grain = mx_fractal_noise_float(positionLocal.mul(46.0), 3, 2.0, 0.5).mul(0.5).add(0.5);
  const cloud = mx_noise_float(positionLocal.mul(3.2)).mul(0.5).add(0.5);
  const wash = smoothstep(0.0, 0.09, age.add(grain.sub(0.5).mul(0.07)));     // glaze creeping out from the veins, ragged edge
  const m = new THREE.MeshPhysicalNodeMaterial();
  const raw = mix(color(0.030, 0.030, 0.032), color(0.050, 0.048, 0.047), grain.mul(cloud));     // dry, unglazed
  const glazed = mix(color(0.012, 0.013, 0.016), color(0.030, 0.022, 0.016), cloud);              // wet black glaze
  const contact = mix(float(1), smoothstep(0.0, 0.022, vd).mul(0.65).add(0.35), smoothstep(-0.01, 0.05, age));
  m.colorNode = mix(raw, glazed, wash).mul(contact).mul(occ.mul(0.6).add(0.4));
  m.roughnessNode = mix(float(0.82).sub(grain.mul(0.12)), float(0.30).add(grain.mul(0.10)), wash);
  m.clearcoatNode = wash.mul(0.5);
  m.clearcoatRoughnessNode = float(0.22);
  m.aoNode = occ;
  // light spilled on the surface by the growth front
  const veinAge = age.add(vd.mul(meta.spread));                              // age of the nearest vein point
  const front = exp(max(veinAge, 0).negate().div(0.06)).mul(exp(min(veinAge, 0).div(0.03)));   // falls off behind and ahead of the tip
  const spill = exp(vd.negate().div(0.016)).mul(front);
  const facing = clamp(dot(normalView, positionView.normalize().negate()), 0, 1);   // no hot rim where the glow is seen edge-on
  m.emissiveNode = color(1.0, 0.40, 0.08).mul(spill.mul(1.3)).mul(facing.mul(facing));
  const mesh = new THREE.Mesh(g, m);
  mesh.castShadow = mesh.receiveShadow = true;
  turntable.add(mesh);
}

// ------------------------------------------------------------------------------------------------ veins: real tubes
const vBirthF = f32(A.vein_birth, S.birthMax / 65535), vWidthF = f32(A.vein_width, S.widthMax / 65535);
const R_TIP = Q('rtip') ?? 0.00115;          // radius of a hair-thin tip; trunks are widthMax times this
let veinTris = 0;
{
  const vPos = A.vein_pos, vNrm = A.vein_nrm, cIdx = A.vein_curve_idx, cCount = A.vein_curve_count, cDepth = A.vein_curve_depth;
  const SIDES = 7, nC = cCount.length;
  let nV = 0, nI = 0;
  for (let c = 0; c < nC; c++) { nV += cCount[c] * SIDES + 1; nI += (cCount[c] - 1) * SIDES * 6 + SIDES * 3; }
  const pos = new Float32Array(nV * 3), dir = new Float32Array(nV * 3), rad = new Float32Array(nV), birth = new Float32Array(nV);
  const idx = new Uint32Array(nI);
  const P = i => new THREE.Vector3(vPos[i * 3], vPos[i * 3 + 1], vPos[i * 3 + 2]);
  const t = new THREE.Vector3(), n = new THREE.Vector3(), b = new THREE.Vector3(), d = new THREE.Vector3();
  let v = 0, ii = 0, o = 0;
  for (let c = 0; c < nC; c++) {
    const cnt = cCount[c], base = v;
    for (let k = 0; k < cnt; k++) {
      const i = cIdx[o + k], ia = cIdx[o + Math.max(k - 1, 0)], ib = cIdx[o + Math.min(k + 1, cnt - 1)];
      const p = P(i);
      t.copy(P(ib)).sub(P(ia)).normalize();
      n.set(vNrm[i * 3], vNrm[i * 3 + 1], vNrm[i * 3 + 2]).normalize();
      b.crossVectors(t, n).normalize(); n.crossVectors(b, t).normalize();
      // a side branch starts inside its parent: begin at its own width, not the trunk's
      let w = vWidthF[i];
      if (k === 0 && cDepth[c] > 0) w = vWidthF[cIdx[o + 1]];
      const r = R_TIP * w * (k === cnt - 1 ? 0.45 : 1);
      p.addScaledVector(n, r * 0.55);                                // sit on the surface, slightly embedded
      for (let s = 0; s < SIDES; s++) {
        const a = (s / SIDES) * Math.PI * 2;
        d.copy(n).multiplyScalar(Math.cos(a)).addScaledVector(b, Math.sin(a));
        pos.set([p.x, p.y, p.z], v * 3); dir.set([d.x, d.y, d.z], v * 3);
        rad[v] = r; birth[v] = vBirthF[i]; v++;
      }
      if (k < cnt - 1) for (let s = 0; s < SIDES; s++) {
        const a0 = base + k * SIDES + s, a1 = base + k * SIDES + (s + 1) % SIDES, b0 = a0 + SIDES, b1 = a1 + SIDES;
        idx.set([a0, a1, b0, a1, b1, b0], ii); ii += 6;
      }
    }
    // end cap
    const iL = cIdx[o + cnt - 1], pL = P(iL), iP = cIdx[o + cnt - 2];
    t.copy(pL).sub(P(iP)).normalize();
    pos.set([pL.x, pL.y, pL.z], v * 3); dir.set([t.x, t.y, t.z], v * 3); rad[v] = R_TIP * vWidthF[iL] * 0.5; birth[v] = vBirthF[iL];
    for (let s = 0; s < SIDES; s++) { idx.set([base + (cnt - 1) * SIDES + s, base + (cnt - 1) * SIDES + (s + 1) % SIDES, v], ii); ii += 3; }
    v++; o += cnt;
  }
  veinTris = nI / 3;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(dir, 3));
  g.setAttribute('radius', new THREE.BufferAttribute(rad, 1));
  g.setAttribute('birth', new THREE.BufferAttribute(birth, 1));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1, 0), 2);
  const age = G.sub(attribute('birth', 'float')), rad0 = attribute('radius', 'float');
  // the front tapers to a point, then the vessel keeps thickening for a while behind it
  const grow = smoothstep(0.0, 0.07, age).mul(mix(float(0.62), float(1.0), smoothstep(0.0, 0.9, age)));
  const m = new THREE.MeshStandardNodeMaterial({ metalness: 1.0 });
  m.positionNode = positionLocal.add(normalLocal.mul(rad0.mul(grow)));
  m.colorNode = mix(color(1.0, 0.70, 0.30), color(0.92, 0.56, 0.22), smoothstep(0.001, 0.006, rad0));
  m.roughnessNode = float(0.26);
  const frontGlow = exp(max(age, 0).negate().div(0.05));
  const ember = exp(max(age, 0).negate().div(0.45)).mul(0.06);
  // once grown, slow pulses of light travel from the roots out to the tips
  const birthA = attribute('birth', 'float');
  const pulse = pow(sin(birthA.mul(7.0).sub(uTime.mul(1.15))).mul(0.5).add(0.5), 24.0).mul(smoothstep(0.25, 0.8, age)).mul(0.9);
  m.emissiveNode = mix(AMBER, HOT, frontGlow.mul(frontGlow)).mul(frontGlow.mul(6.5).add(ember).add(pulse));
  const mesh = new THREE.Mesh(g, m);
  mesh.castShadow = false; mesh.receiveShadow = true; mesh.frustumCulled = false;
  turntable.add(mesh);
}

// ------------------------------------------------------------------------------------------------ instancing helper
// Instance transforms are applied in the material (position + quaternion + scale attributes) so each instance can be
// deformed in its own local space before it is placed (InstancedMesh applies its matrix before positionNode).
const up = new THREE.Vector3(0, 1, 0);
const qrot = (v, q) => v.add(cross(q.xyz, cross(q.xyz, v).add(v.mul(q.w))).mul(2.0));
function instanced(baseGeo, material, posA, nrmA, ids, scaleOf, lift, extra) {
  const N = ids.length, iPos = new Float32Array(N * 3), iQuat = new Float32Array(N * 4), iScale = new Float32Array(N);
  const q = new THREE.Quaternion(), q2 = new THREE.Quaternion(), nn = new THREE.Vector3();
  ids.forEach((i, k) => {
    nn.set(nrmA[i * 3], nrmA[i * 3 + 1], nrmA[i * 3 + 2]).normalize();
    q.setFromUnitVectors(up, nn); q2.setFromAxisAngle(up, (i * 2.399963) % (Math.PI * 2)); q.multiply(q2);
    const sc = scaleOf(i);
    iPos.set([posA[i * 3] + nn.x * lift * sc, posA[i * 3 + 1] + nn.y * lift * sc, posA[i * 3 + 2] + nn.z * lift * sc], k * 3);
    iQuat.set([q.x, q.y, q.z, q.w], k * 4); iScale[k] = sc;
  });
  const g = new THREE.InstancedBufferGeometry();
  g.index = baseGeo.index; for (const k of Object.keys(baseGeo.attributes)) g.setAttribute(k, baseGeo.attributes[k]);
  g.instanceCount = N;
  g.setAttribute('iPos', new THREE.InstancedBufferAttribute(iPos, 3));
  g.setAttribute('iQuat', new THREE.InstancedBufferAttribute(iQuat, 4));
  g.setAttribute('iScale', new THREE.InstancedBufferAttribute(iScale, 1));
  // the extras as one vector attribute (a mesh may have only eight vertex buffers): iData.x, .y, ...
  const fns = Object.values(extra), w = fns.length, a = new Float32Array(N * w);
  ids.forEach((i, k) => fns.forEach((fn, c) => { a[k * w + c] = fn(i); }));
  g.setAttribute('iData', new THREE.InstancedBufferAttribute(a, w));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1, 0), 2.5);
  const mesh = new THREE.Mesh(g, material); mesh.frustumCulled = false; mesh.count = N;
  return mesh;
}
// place(localPosition) -> positionNode; also rotates the normal
const place = local => Fn(() => {
  const q = attribute('iQuat', 'vec4');
  normalLocal.assign(qrot(normalLocal, q));
  return qrot(local.mul(attribute('iScale', 'float')), q).add(attribute('iPos', 'vec3'));
})();
const meshGeometry = (pos, nrm, idx, extra = {}) => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(f32(nrm, 1 / 32767), 3));
  for (const [k, [a, size]] of Object.entries(extra)) g.setAttribute(k, new THREE.BufferAttribute(a, size));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
};

// ------------------------------------------------------------------------------------------------ blossoms (the leaf op's blossom)
// Every vein end has a blossom; they are sorted by their random number, so "how many open" is just the instance count.
const uDens = uniform(Q('blossoms') ?? 0.2);
let blossomMesh = null;
{
  const ps = new Float32Array(A.flower_part.length * 2); for (let i = 0; i < A.flower_part.length; i++) { ps[i * 2] = A.flower_part[i]; ps[i * 2 + 1] = A.flower_shade[i] / 255; }
  const base = meshGeometry(A.flower_pos, A.flower_nrm, A.flower_idx, { partShade: [ps, 2] });
  const n = A.blossom_rand.length, ids = [...Array(n).keys()].sort((a, b) => A.blossom_rand[a] - A.blossom_rand[b]);
  const SIZE = Q('bsize') ?? 0.027;
  const m = new THREE.MeshPhysicalNodeMaterial({ side: THREE.DoubleSide });
  const mesh = instanced(base, m, A.blossom_pos, A.blossom_nrm, ids, i => SIZE * (0.3 + 0.7 * (A.blossom_size[i] / 65535 - 0.45) / 0.55), 0.06, {
    iBirth: i => A.blossom_birth[i] * S.arrivalMax / 65535, iRnd: i => A.blossom_rand[i] / 65535 });
  const iBirth = attribute('iData', 'vec2').x, iRnd = attribute('iData', 'vec2').y.div(max(uDens, 0.001)), part = attribute('partShade', 'vec2').x, shade = attribute('partShade', 'vec2').y;
  const x = clamp(G.sub(iBirth).div(0.42), 0, 1);
  const c1 = 1.70158, c3 = c1 + 1;
  const xm = x.sub(1);
  const pop = float(1).add(xm.mul(xm).mul(xm).mul(c3)).add(xm.mul(xm).mul(c1));          // easeOutBack
  const open = smoothstep(0.15, 1.0, x).mul(mix(float(0.78), float(1.0), clamp(iRnd, 0, 1)));   // some stay a little closed
  const p = positionGeometry;
  const closed = vec3(p.x.mul(0.30), p.y.mul(1.9).add(length(p.xz).mul(0.9)), p.z.mul(0.30));
  m.positionNode = place(mix(closed, p, mix(open, float(1), part)).mul(pop));
  const rr = length(positionGeometry.xz);
  const petal = mix(color(0.72, 0.36, 0.20), color(0.66, 0.60, 0.54), smoothstep(0.05, 0.8, rr)).mul(shade.mul(0.5).add(0.6));
  m.colorNode = mix(petal, color(1.0, 0.62, 0.16), part);
  m.roughnessNode = mix(float(0.48), float(0.35), part);
  m.sheen = 0.6; m.sheenRoughness = 0.5; m.sheenColor = new THREE.Color(1.0, 0.85, 0.7);
  const flash = exp(G.sub(iBirth).max(0).negate().div(0.30));
  m.emissiveNode = mix(color(0.95, 0.50, 0.22).mul(smoothstep(0.7, 0.0, rr).mul(0.30)), AMBER.mul(2.2), part).add(HOT.mul(flash.mul(0.8)));
  mesh.castShadow = true; mesh.receiveShadow = true;
  turntable.add(mesh);
  const sorted = ids.map(i => A.blossom_rand[i] / 65535);
  blossomMesh = { mesh, setDensity(dn) { uDens.value = dn; let k = 0; while (k < sorted.length && sorted[k] < dn) k++; mesh.count = mesh.geometry.instanceCount = k; } };
  blossomMesh.setDensity(uDens.value);
}

// ------------------------------------------------------------------------------------------------ spores: tiny beads along the veins
{
  const SP = Q('spore') ?? 0.0036;
  const m = new THREE.MeshStandardNodeMaterial({ metalness: 1.0 });
  const ids = [...Array(A.spore_rand.length).keys()];
  const mesh = instanced(new THREE.IcosahedronGeometry(1, 1), m, A.spore_pos, A.spore_nrm, ids, i => SP * (0.18 + 0.82 * A.spore_size[i] / 65535), 0.5, {
    iBirth: i => A.spore_birth[i] * S.arrivalMax / 65535, iRnd: i => A.spore_rand[i] / 65535 });
  const iBirth = attribute('iData', 'vec2').x, iRnd = attribute('iData', 'vec2').y;
  const age = G.sub(iBirth);
  m.positionNode = place(positionGeometry.mul(smoothstep(0.0, 0.16, age)));
  m.colorNode = mix(color(1.0, 0.72, 0.34), color(0.95, 0.86, 0.72), iRnd);
  m.roughnessNode = float(0.3);
  const twinkle = pow(sin(uTime.mul(mix(float(0.7), float(1.9), iRnd)).add(iRnd.mul(40.0))).mul(0.5).add(0.5), 6.0);
  m.emissiveNode = AMBER.mul(exp(max(age, 0).negate().div(0.25)).mul(3.0).add(twinkle.mul(0.35)).add(0.03));
  mesh.receiveShadow = true;
  turntable.add(mesh);
}

// ------------------------------------------------------------------------------------------------ plinth + floor
{
  const g = meshGeometry(A.plinth_pos, A.plinth_nrm, A.plinth_idx);
  const m = new THREE.MeshPhysicalNodeMaterial();
  const n = mx_fractal_noise_float(positionLocal.mul(vec3(30, 90, 30)), 3, 2.0, 0.5).mul(0.5).add(0.5);
  // where the figure stands on it: the middle of its foot, and a soft contact shade round it
  let fx = 0, fz = 0, fn = 0;
  for (let i = 0; i < A.host_pos.length; i += 3) if (A.host_pos[i + 1] < 0.03) { fx += A.host_pos[i]; fz += A.host_pos[i + 2]; fn++; }
  const contactAO = smoothstep(0.04, 0.65, length(positionLocal.xz.sub(vec2(fx / fn, fz / fn)).mul(vec2(0.8, 1.3)))).mul(0.85).add(0.15);
  m.colorNode = mix(color(0.030, 0.029, 0.029), color(0.048, 0.046, 0.044), n).mul(mix(float(1), contactAO, smoothstep(meta.plinth.top - 0.02, meta.plinth.top, positionLocal.y)));
  m.roughnessNode = float(0.42).add(n.mul(0.12));
  const mesh = new THREE.Mesh(g, m);
  mesh.receiveShadow = true; mesh.castShadow = true;
  turntable.add(mesh);
  const fm = new THREE.MeshStandardNodeMaterial({ color: 0x040404, roughness: 0.5, transparent: true });
  fm.opacityNode = smoothstep(5.5, 1.5, length(positionLocal.xy));
  const floor = new THREE.Mesh(new THREE.CircleGeometry(6, 96), fm);
  let bottom = Infinity; for (let i = 1; i < A.plinth_pos.length; i += 3) bottom = Math.min(bottom, A.plinth_pos[i]);
  floor.rotation.x = -Math.PI / 2; floor.position.y = bottom; floor.receiveShadow = true;
  scene.add(floor);
}

// ------------------------------------------------------------------------------------------------ post: depth of field -> bloom -> grade
const uFocus = uniform(5.0), uRange = uniform(2.0), uDof = uniform(params.get('dof') === '0' ? 0 : 1);
let glow;
{
  const col = scenePass.getTextureNode('output');
  const viewZ = scenePass.getViewZNode();
  const sharp = dof(col, viewZ, uFocus, uRange, uDof.mul(Q('bokeh') ?? 2.0).max(0.0001));
  glow = bloom(sharp, Q('bloom') ?? 0.45, 0.5, 0.95);
  const uv = screenUV.sub(0.5);
  const vig = smoothstep(0.95, 0.25, length(uv.mul(vec2(1.0, 0.85))));
  post.outputNode = vec4(sharp.add(glow).rgb.mul(mix(float(0.55), float(1.0), vig)), 1);
}

// ------------------------------------------------------------------------------------------------ time
const GROW = 17, HOLD = 5, FADE = 3, PERIOD = GROW + HOLD + FADE;
const ease = x => x * x * (3 - 2 * x);
function growthAt(t) {
  const u = ((t % PERIOD) + PERIOD) % PERIOD;
  if (u < GROW) { const x = u / GROW; return G_MAX * (0.86 * x + 0.14 * ease(x)); }       // near-constant creep
  if (u < GROW + HOLD) return G_MAX;
  return G_MAX * (1 - ease((u - GROW - HOLD) / FADE));                                     // draws back to the roots
}
const wrap = document.createElement('div');
wrap.style.cssText = 'display:flex;gap:12px;align-items:center';
wrap.innerHTML = `<button style="all:unset;cursor:pointer;width:30px;height:30px;border:1px solid #e9ecf166;border-radius:50%;text-align:center;line-height:30px;font-size:11px">❚❚</button>
  <span style="letter-spacing:.08em;text-transform:uppercase;font-size:10px;opacity:.85">time</span>
  <input type="range" min="0" max="${PERIOD}" step="0.01" value="0" style="width:300px;accent-color:#ffb066">`;
panel.appendChild(wrap);
const btn = wrap.querySelector('button'), range = wrap.querySelector('input');
let dragging = false, wasPlaying = true;
range.addEventListener('pointerdown', () => { dragging = true; wasPlaying = clock.playing; });
range.addEventListener('input', () => { state.seek(Math.floor(clock.t / PERIOD) * PERIOD + parseFloat(range.value)); });
addEventListener('pointerup', () => { if (dragging && wasPlaying) clock.playing = true; dragging = false; });
btn.addEventListener('click', () => { clock.playing = !clock.playing; });

// ------------------------------------------------------------------------------------------------ controls
slider(panel, 'blossoms', 0, 1, uDens.value, v => blossomMesh.setDensity(v), { step: 0.01, format: v => `${Math.round(v * 100)}%` });
slider(panel, 'glow', 0, 1.5, glow.strength.value, v => { glow.strength.value = v; }, { step: 0.01 });
slider(panel, 'speed', 0.25, 2, 1, v => { clock.speed = v; }, { step: 0.05, format: v => `${(+v).toFixed(2)}x` });
toggle(panel, 'depth of field', uDof.value > 0, on => { uDof.value = on ? 1 : 0; });

// ------------------------------------------------------------------------------------------------ the tour: the figure turns, the camera pushes in while it grows
// and eases back out as it withdraws. Dragging takes the camera (the turn stops too); double-click or the button resumes.
const CAMS = {   // [distance, height, target height, target x] at the start and at full growth
  wide: [[6.9, 1.45, 0.92, 0], [5.8, 1.28, 0.98, 0]],
  mid: [[3.1, 1.3, 1.1, 0], [3.1, 1.3, 1.1, 0]],
  close: [[1.8, 1.45, 1.38, 0.05], [1.8, 1.45, 1.38, 0.05]],
};
let view = CAMS[params.get('view')] ? params.get('view') : 'wide';
const ROT0 = Q('rot') ?? -1.25, ROTV = Q('rotv') ?? 0.085;
let tourOn = !params.get('cam') && !params.has('notour'), turn = ROT0, turnT = 0;   // turn = ROT0 + (t - turnT) * ROTV while touring
const tourBtns = buttons(panel, [['wide', () => setView('wide')], ['mid', () => setView('mid')], ['close', () => setView('close')], ['tour', () => setTour(!tourOn)]]);
const tourBtn = tourBtns[3];
function setView(v) { view = v; tourBtns.slice(0, 3).forEach((b, k) => b.classList.toggle('on', ['wide', 'mid', 'close'][k] === v)); setTour(true); }
function setTour(on) {
  if (on && !tourOn) turnT = clock.t - (turn - ROT0) / ROTV;       // carry on from where the figure was left
  tourOn = on; tourBtn.classList.toggle('on', on);
}
{ const start = tourOn; setView(view); setTour(start); }
renderer.domElement.addEventListener('pointerdown', () => setTour(false));
renderer.domElement.addEventListener('wheel', () => setTour(false), { passive: true });
renderer.domElement.addEventListener('dblclick', () => setTour(true));
function autoCamera(t) {
  const u = ((t % PERIOD) + PERIOD) % PERIOD;
  const k = u < GROW + HOLD ? ease(Math.min(u / (GROW + HOLD * 0.6), 1)) : 1 - ease((u - GROW - HOLD) / FADE);
  const [a, b] = CAMS[view], L = i => a[i] + (b[i] - a[i]) * k;
  const az = Q('az') ?? 0.10;
  controls.target.set(L(3), L(2), 0);
  camera.position.set(L(3) + Math.sin(az) * L(0), L(1), Math.cos(az) * L(0));
  camera.lookAt(controls.target);
}

controls.minDistance = 1.0; controls.maxDistance = 12; controls.maxPolarAngle = Math.PI * 0.56;
window.__growth = { turntable, scene, camera, controls, setView, setTour, blossoms: blossomMesh };
Object.assign(state, { period: PERIOD, growthMax: G_MAX, counts: { ...meta.counts, veinTris }, growthAt });
const tmp = new THREE.Vector3();
app.start(c => {
  G.value = growthAt(c.t);
  uTime.value = c.t;
  if (tourOn) { turn = ROT0 + (c.t - turnT) * ROTV; autoCamera(c.t); }
  turntable.rotation.y = turn;
  const camDist = tmp.copy(camera.position).sub(controls.target).length();
  uFocus.value = Math.max(0.4, camDist - (Q('focusoff') ?? 0.36));
  uRange.value = camDist * (Q('dofrange') ?? 0.6);
  state.growth = G.value / G_MAX;
  if (!dragging) range.value = (((c.t % PERIOD) + PERIOD) % PERIOD).toFixed(2);
  btn.textContent = c.playing ? '❚❚' : '▶';
});
