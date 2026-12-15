// Shading helpers for any surface (daedala/nodes/surface): relief from a height by its surface gradient, and triplanar
// texture reads.
// - Without a GPU: every helper builds its nodes, and options it cannot use are refused.
// - In compute, from given derivatives: the gradient lies along the surface and changes the height as the steps do, the
//   same whatever the steps' order or sign (a mirror, a rolled camera); degenerate steps give the normal back, never a NaN;
//   perturbNormal tilts by a gradient, and takes a 3-D one's part along the surface.
// - Drawn: a flat height leaves the normal exactly as it was (on a plane and a sphere); a ramp of known slope tilts the
//   normal by its angle from any camera (near, far, rolled) on any plane, in view and world space; a mirrored mesh and a
//   back face (faces 'front' and 'both'); gradients add; as a lit material's normalNode the light falls as on the tilted
//   normal.
// - Triplanar: the weights sum to one (never a NaN, a third each for a zero normal) in compute and over a drawn sphere;
//   every face of a cube reads the right way round (none mirrored, the sides upright); a uniform texture reads uniform on
//   a sphere and a box; grad reads as the hardware's own mip selection; 'object' space moves with the mesh; the
//   triplanar gradient is the blend of the planes' own gradients (exact on a tilted box) and beats bumping the blended
//   height where the weights change.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import { Fn, instancedArray, instanceIndex, vec3, vec4, float, texture, positionWorld, positionLocal, normalWorld, normalView,
  normalWorldGeometry, dFdx, dFdy } from 'three/tsl';
import { getGpu, closeGpu } from '../../src/host/gpu.js';
import { surfaceGradient, surfaceBump, perturbNormal, triplanarWeights, triplanarSample, triplanarGradient } from '../../src/nodes/surface.js';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

// ---- plain-JS vectors
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]);
const unit = a => mul(a, 1 / len(a));
const angle = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(unit(a), unit(b)))));
let seed = 11; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const rndUnit = () => { for (;;) { const v = [rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1], l = len(v); if (l > 0.2 && l < 1) return mul(v, 1 / l); } };

// ---- compute: rows of vec4 inputs -> one vec4 out per row
async function run(rows, body) {
  const n = rows.length, k = rows[0].length;
  const ins = Array.from({ length: k }, (_, j) => instancedArray(Float32Array.from(rows.flatMap(r => r[j])), 'vec4'));
  const out = instancedArray(n, 'vec4');
  gpu.renderer.compute(Fn(() => { out.element(instanceIndex).assign(body(ins.map(a => a.element(instanceIndex)))); })().compute(n));
  const r = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
  return Array.from({ length: n }, (_, i) => Array.from(r.slice(i * 4, i * 4 + 4)));
}

// ---- drawing: a vec3 node written into a float target (as v x s + 0.5: the output keeps 0..1), read back per pixel
const W = 40;
async function draw(objects, cam, colour, { s = 0.5, side = THREE.FrontSide, lights = [], material = null } = {}) {
  const scene = new THREE.Scene();
  const mat = material ?? new THREE.MeshBasicNodeMaterial({ side });
  if (!material) mat.colorNode = vec4(colour.mul(s).add(0.5), 1);
  for (const o of objects) { o.material = mat; scene.add(o); }
  for (const l of lights) scene.add(l);
  const rt = new THREE.RenderTarget(W, W, { type: THREE.FloatType, depthBuffer: true });
  gpu.renderer.setRenderTarget(rt); gpu.renderer.setClearColor(0x000000, 0); gpu.renderer.clear(); gpu.renderer.render(scene, cam); gpu.renderer.setRenderTarget(null);
  const px = await gpu.renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, W);
  rt.dispose(); mat.dispose();
  const out = [];
  for (let i = 0; i < W * W; i++) if (px[i * 4 + 3] > 0.5) out.push({ i, v: material ? [px[i * 4], px[i * 4 + 1], px[i * 4 + 2]] : [0, 1, 2].map(c => (px[i * 4 + c] - 0.5) / s) });
  return out;
}
const camera = (eye, look = [0, 0, 0], up = [0, 1, 0], fov = 40) => {
  const c = new THREE.PerspectiveCamera(fov, 1, 0.05, 500); c.position.set(...eye); c.up.set(...up); c.lookAt(...look); c.updateMatrixWorld(); return c;
};
const plane = (size = 4) => { const g = new THREE.PlaneGeometry(size, size, 2, 2); g.rotateX(-Math.PI / 2); return new THREE.Mesh(g); };
const sphere = (r = 1, at = [0, 0, 0]) => { const m = new THREE.Mesh(new THREE.SphereGeometry(r, 64, 32)); m.position.set(...at); m.updateMatrixWorld(); return m; };
// a view-space vector to world space (the camera's rotation)
const toWorld = (cam, v) => { const e = cam.matrixWorld.elements; return [e[0] * v[0] + e[4] * v[1] + e[8] * v[2], e[1] * v[0] + e[5] * v[1] + e[9] * v[2], e[2] * v[0] + e[6] * v[1] + e[10] * v[2]]; };
const worst = (px, want) => px.reduce((m, p) => Math.max(m, angle(p.v, typeof want === 'function' ? want(p) : want)), 0) * 180 / Math.PI;

test('the helpers build their nodes without a GPU; options they cannot use are refused', () => {
  const tex = new THREE.Texture(), h = positionWorld.x.mul(0.1);
  for (const n of [surfaceGradient(h), surfaceGradient(h, { space: 'world', normal: normalWorld }), surfaceGradient(null, { dh: [float(0), 0], dp: [vec3(1, 0, 0), vec3(0, 1, 0)] }),
    surfaceBump(h), surfaceBump(h, { scale: 0.5, faces: 'both', normal: surfaceBump(h) }), perturbNormal(vec3(0.1, 0, 0), { space: 'world' }),
    triplanarWeights(normalWorld), triplanarWeights(normalWorld, float(8)), triplanarSample(tex), triplanarSample(tex, { space: 'object', scale: 2, sharpness: 8 }),
    triplanarSample(tex, { level: 0 }), triplanarSample(texture(tex)), triplanarSample(tex, { grad: [dFdx(positionWorld), dFdy(positionWorld)] }), triplanarGradient(tex), triplanarGradient(tex, { height: t => t.g.mul(0.01), result: 'world' })]) assert.ok(n?.isNode);
  const m = new THREE.MeshStandardNodeMaterial(); m.normalNode = surfaceBump(h); m.colorNode = triplanarSample(tex).rgb; assert.ok(m.normalNode.isNode);
  assert.throws(() => surfaceBump(h, { space: 'object' }), /surfaceBump: space must be 'view' or 'world'/);
  assert.throws(() => surfaceBump(h, { faces: 'back' }), /faces must be 'front' or 'both'/);
  assert.throws(() => surfaceGradient(null), /height is required/);
  assert.throws(() => surfaceGradient(h, { dh: [float(0)] }), /dh must be a pair/);
  assert.throws(() => surfaceGradient(h, { dp: [0, 1] }), /dp must be a pair \[d\/dx, d\/dy\] of vec3 nodes/);
  assert.throws(() => surfaceBump('x'), /surfaceBump: height must be a node/);
  assert.throws(() => surfaceBump(h, { normal: [0, 1, 0] }), /normal must be a node/);
  assert.throws(() => perturbNormal([0, 1, 0]), /gradient must be a node/);
  assert.throws(() => triplanarWeights(normalWorld, 0), /sharpness/);
  assert.throws(() => triplanarSample({}), /tex must be a THREE.Texture/);
  assert.throws(() => triplanarSample(tex, { space: 'view' }), /space must be 'world' or 'object'/);
  assert.throws(() => triplanarSample(tex, { level: 0, grad: [positionWorld, positionWorld] }), /level or grad, not both/);
  assert.throws(() => triplanarGradient(tex, { height: 0.01 }), /height must be a function/);
  assert.throws(() => triplanarGradient(tex, { result: 'object' }), /result must be 'view' or 'world'/);
});

gpuTest('from given derivatives: the gradient lies along the surface and changes the height as the steps do, whatever their order or sign', async () => {
  const rows = [], want = [];
  for (let k = 0; k < 400; k++) {
    const N = rndUnit(), T1 = unit(cross(N, Math.abs(N[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])), T2 = cross(N, T1);
    // two steps across the surface, from a hundredth of a micron to a hundred metres, at least 3 degrees apart
    const a = rnd() * 2 * Math.PI, b = a + (rnd() < 0.5 ? 1 : -1) * (0.06 + rnd() * (Math.PI - 0.12));
    const L1 = 10 ** (rnd() * 10 - 8), L2 = L1 * 10 ** (rnd() * 2 - 1);
    const dPx = mul(add(mul(T1, Math.cos(a)), mul(T2, Math.sin(a))), L1), dPy = mul(add(mul(T1, Math.cos(b)), mul(T2, Math.sin(b))), L2);
    const G = add(mul(T1, rnd() * 4 - 2), mul(T2, rnd() * 4 - 2)), hx = dot(G, dPx), hy = dot(G, dPy);
    // as given; the steps swapped; one step reversed (each flips the denominator's sign)
    for (const [px, py, gx, gy] of [[dPx, dPy, hx, hy], [dPy, dPx, hy, hx], [dPx, mul(dPy, -1), hx, -hy]]) { rows.push([[...N, gx], [...px, gy], [...py, 0]]); want.push(G); }
  }
  const got = await run(rows, ([A, B, C]) => vec4(surfaceGradient(null, { normal: A.xyz, dh: [A.w, B.w], dp: [B.xyz, C.xyz] }), 0));
  let worstRel = 0;
  got.forEach((g, i) => {
    const N = rows[i][0].slice(0, 3), G = want[i];
    assert.ok(Math.abs(dot(g, N)) < 1e-5 * (1 + len(G)), `row ${i}: the gradient lies along the surface`);
    worstRel = Math.max(worstRel, len(sub(g, G)) / (len(G) + 1e-3));
  });
  assert.ok(worstRel < 2e-3, `the gradient is off by ${worstRel.toExponential(2)} of its length at worst`);
  // (and the bump it makes, from the same derivatives, is normalize(N - g))
  const bumped = await run(rows.slice(0, 60), ([A, B, C]) => vec4(surfaceBump(null, { normal: A.xyz, dh: [A.w, B.w], dp: [B.xyz, C.xyz] }), 0));
  bumped.forEach((n, i) => assert.ok(angle(n, sub(rows[i][0].slice(0, 3), want[i])) < 2e-3, `row ${i}: normalize(N - g)`));
});

gpuTest('degenerate derivatives give the normal back, never a NaN; perturbNormal takes a 3-D gradient\'s part along the surface', async () => {
  const N = unit([0.3, 0.9, -0.2]), T1 = unit(cross(N, [1, 0, 0])), T2 = cross(N, T1), z = [0, 0, 0];
  const cases = [
    ['no steps, no change', z, z, 0, 0, true],
    ['no steps, a change', z, z, 1e-3, -2e-3, true],
    ['parallel steps', mul(T1, 1e-3), mul(T1, 2e-3), 1e-3, 5e-4, true],
    ['steps across the normal', mul(N, 1e-3), mul(T1, 1e-3), 2e-4, 1e-4, true],
    ['steps too small to square', mul(T1, 1e-25), mul(T2, 1e-25), 1e-25, 0, true],
    ['a cliff (slope 10^6)', mul(T1, 1e-6), mul(T2, 1e-6), 1, 0, false],
    ['tiny steps', mul(T1, 1e-12), mul(T2, 1e-12), 1e-12, 0, false],
    ['a wall of a pixel', mul(T1, 1e-3), mul(T2, 1e-3), 3e38, 0, false],
  ];
  const got = await run(cases.map(([, px, py, hx, hy]) => [[...N, hx], [...px, hy], [...py, 0]]),
    ([A, B, C]) => vec4(surfaceBump(null, { normal: A.xyz, dh: [A.w, B.w], dp: [B.xyz, C.xyz] }), 0));
  got.forEach((n, i) => {
    const [name, , , , , flat] = cases[i];
    assert.ok(n.slice(0, 3).every(Number.isFinite), `${name}: finite (${n})`);
    assert.ok(Math.abs(len(n) - 1) < 1e-5, `${name}: unit`);
    if (flat) assert.ok(angle(n, N) < 1e-4, `${name}: the normal as it was (${n})`);
  });
  // a cliff stands the normal over, toward the downhill side
  assert.ok(dot(got[5], T1) < -0.99, 'a cliff tilts the normal over');
  // perturbNormal: normalize(N - g); a 3-D gradient's part along the normal makes no difference; a scale scales it
  const G = add(mul(T1, 0.4), mul(T2, -0.25));
  const [p, q] = await run([[[...N, 0], [...G, 0]], [[...N, 0], [...add(G, mul(N, 0.7)), 0]]], ([A, B]) => vec4(perturbNormal(B.xyz, { normal: A.xyz }), 0));
  assert.ok(angle(p, sub(N, G)) < 1e-5 && angle(q, sub(N, G)) < 1e-5, 'normalize(N - g), whatever the gradient\'s part along N');
  const [h] = await run([[[...N, 0], [...G, 0]]], ([A, B]) => vec4(perturbNormal(B.xyz, { normal: A.xyz, scale: 0.5 }), 0));
  assert.ok(angle(h, sub(N, mul(G, 0.5))) < 1e-5, 'a scale of a half tilts by half the gradient');
});

gpuTest('a flat height leaves the normal exactly as it was, on a plane and on a sphere', async () => {
  const cam = camera([0.7, 2.2, 2.6], [0, 0.3, 0]);
  for (const [name, objects, heights] of [
    ['plane', () => [plane()], [float(0.37), positionWorld.y.mul(3)]],
    ['sphere', () => [sphere(0.8, [0, 0.4, 0])], [float(-0.2)]],
  ]) {
    const plain = await draw(objects(), cam, normalView);
    for (const h of heights) {
      const bumped = await draw(objects(), cam, surfaceBump(h));
      assert.equal(bumped.length, plain.length);
      const d = bumped.reduce((m, p, k) => Math.max(m, len(sub(p.v, plain[k].v))), 0);
      assert.ok(d < 1e-5, `${name}: a flat height moves the normal by ${d.toExponential(2)}`);
    }
  }
});

gpuTest('a ramp of known slope tilts the normal by its angle from any camera and on any plane, in view and world space', async () => {
  // a ramp rising k a metre along world x on level ground: the normal is normalize(-k, 1, 0), atan(k) off vertical
  const cams = [camera([0.4, 1.5, 1.8]), camera([-30, 18, -12], [0, 0, 0], [0, 1, 0], 4), camera([1.2, 1.1, -1.6], [0, 0, 0.3], [0.6, 0.8, 0])];
  for (const k of [0.05, 0.5]) {
    const want = unit([-k, 1, 0]);
    for (const cam of cams) {
      const w = await draw([plane()], cam, surfaceBump(positionWorld.x.mul(k), { space: 'world' }));
      assert.ok(w.length > 300, 'the ground is in view');
      assert.ok(worst(w, want) < 0.02, `k ${k}: world space off by ${worst(w, want).toFixed(4)} degrees at worst`);
      const v = (await draw([plane()], cam, surfaceBump(positionWorld.x.mul(k)))).map(p => ({ ...p, v: toWorld(cam, p.v) }));
      assert.ok(worst(v, want) < 0.02, `k ${k}: view space off by ${worst(v, want).toFixed(4)} degrees at worst`);
    }
    // the tilt is the slope's angle (and the bump at 0.05 is a tenth of the one at 0.5, metric, not per pixel)
    assert.ok(Math.abs(angle(want, [0, 1, 0]) - Math.atan(k)) < 1e-9);
  }
  // any plane, any direction of climb: N - k (d - (d.N) N)
  const m = plane(3); m.rotation.set(0.7, -0.4, 0.3); m.updateMatrixWorld();
  const N = unit([0, 1, 0].map((_, c) => new THREE.Vector3(0, 1, 0).applyQuaternion(m.quaternion).getComponent(c)));
  const d = unit([0.3, -0.5, 0.8]), k = 0.3, want = unit(sub(N, mul(sub(d, mul(N, dot(d, N))), k)));
  for (const cam of [camera(add(mul(N, 2.6), [0.3, 0, 0.2])), camera(add(mul(N, 1.8), mul(unit(cross(N, [0, 0, 1])), 1.6)), [0, 0, 0], [0.3, 1, 0.2])]) {
    const w = await draw([m], cam, surfaceBump(positionWorld.dot(vec3(...d)).mul(k), { space: 'world' }));
    assert.ok(w.length > 200 && worst(w, want) < 0.02, `a tilted plane off by ${worst(w, want).toFixed(4)} degrees`);
  }
});

gpuTest('a mirrored mesh tilts the same way; a back face shows the front\'s relief (faces: front) or its own (faces: both)', async () => {
  const k = 0.4, cam = camera([0.4, 1.6, 1.7]);
  const mirrored = () => { const m = plane(); m.scale.set(-1, 1, 1); m.updateMatrixWorld(); return m; };
  // a height in the world: the same normal, mirrored or not; one in the mesh's own coordinates is mirrored with it
  const w = await draw([mirrored()], cam, surfaceBump(positionWorld.x.mul(k), { space: 'world' }));
  assert.ok(w.length > 300 && worst(w, unit([-k, 1, 0])) < 0.02, `mirrored, a world height: off by ${worst(w, unit([-k, 1, 0])).toFixed(4)} degrees`);
  const l = await draw([mirrored()], cam, surfaceBump(positionLocal.x.mul(k), { space: 'world' }));
  assert.ok(worst(l, unit([k, 1, 0])) < 0.02, `mirrored, a local height: off by ${worst(l, unit([k, 1, 0])).toFixed(4)} degrees`);
  // the ground seen from below (double-sided): normalView faces the eye, (0, -1, 0)
  const below = camera([0.3, -1.6, 1.5]);
  const front = await draw([plane()], below, surfaceBump(positionWorld.x.mul(k), { space: 'world' }), { side: THREE.DoubleSide });
  assert.ok(front.length > 300 && worst(front, unit([k, -1, 0])) < 0.02, `back face, faces front: off by ${worst(front, unit([k, -1, 0])).toFixed(4)} degrees`);
  const both = await draw([plane()], below, surfaceBump(positionWorld.x.mul(k), { space: 'world', faces: 'both' }), { side: THREE.DoubleSide });
  assert.ok(worst(both, unit([-k, -1, 0])) < 0.02, `back face, faces both: off by ${worst(both, unit([-k, -1, 0])).toFixed(4)} degrees`);
  // seen from above, the two agree
  const a = await draw([plane()], cam, surfaceBump(positionWorld.x.mul(k), { faces: 'both' }), { side: THREE.DoubleSide }), b = await draw([plane()], cam, surfaceBump(positionWorld.x.mul(k)), { side: THREE.DoubleSide });
  assert.ok(a.every((p, i) => len(sub(p.v, b[i].v)) < 1e-6));
});

gpuTest('gradients add; as a lit material\'s normalNode the light falls as on the tilted normal', async () => {
  const cam = camera([0.4, 1.5, 1.8]), k1 = 0.3, k2 = -0.2;
  const sum = await draw([plane()], cam, perturbNormal(surfaceGradient(positionWorld.x.mul(k1), { space: 'world' }).add(surfaceGradient(positionWorld.z.mul(k2), { space: 'world' })), { space: 'world' }));
  assert.ok(worst(sum, unit([-k1, 1, -k2])) < 0.02, `two ramps' gradients summed: off by ${worst(sum, unit([-k1, 1, -k2])).toFixed(4)} degrees`);
  // stacked through the normal: close to the sum (exact only to first order)
  const stacked = await draw([plane()], cam, surfaceBump(positionWorld.z.mul(k2), { space: 'world', normal: surfaceBump(positionWorld.x.mul(k1), { space: 'world' }) }));
  assert.ok(worst(stacked, unit([-k1, 1, -k2])) < 2, 'stacked bumps tilt both ways');
  // lit: white Lambert under a light of intensity pi shows max(n . l, 0)
  const L = unit([0.8, 1, 0.35]), lit = async normalNode => {
    const m = new THREE.MeshLambertNodeMaterial({ color: 0xffffff }); if (normalNode) m.normalNode = normalNode;
    const sun = new THREE.DirectionalLight(0xffffff, Math.PI); sun.position.set(...L);
    return draw([plane()], cam, null, { material: m, lights: [sun] });
  };
  const k = 0.5, n = unit([-k, 1, 0]);
  const flat = await lit(null), bumped = await lit(surfaceBump(positionWorld.x.mul(k)));
  const err = (px, want) => px.reduce((m, p) => Math.max(m, Math.abs(p.v[0] - want)), 0);
  assert.ok(err(flat, dot([0, 1, 0], L)) < 2e-3, `unbumped: ${flat[0].v[0]} vs ${dot([0, 1, 0], L)}`);
  assert.ok(err(bumped, dot(n, L)) < 2e-3, `bumped: ${bumped[0].v[0]} vs ${dot(n, L)}`);
});

// ---- triplanar
const dataTexture = (w, h, texel, { mip = false, half = false } = {}) => {
  const d = half ? new Uint16Array(w * h * 4) : new Uint8Array(w * h * 4);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) { const t = texel(i, j); for (let c = 0; c < 4; c++) d[(j * w + i) * 4 + c] = half ? THREE.DataUtils.toHalfFloat(t[c]) : Math.round(t[c] * 255); }
  const tex = new THREE.DataTexture(d, w, h, THREE.RGBAFormat, half ? THREE.HalfFloatType : THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.magFilter = THREE.LinearFilter;
  tex.minFilter = mip ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter; tex.generateMipmaps = mip; tex.needsUpdate = true;
  return tex;
};

gpuTest('triplanar weights sum to one, never a NaN, in compute and over a drawn sphere', async () => {
  const rows = [[0, 0, 0], [1, 0, 0], [0, -1, 0], [0, 0, 1], unit([1, 1, 1]), unit([1, -1, 0]), [1e-30, 0, 0], ...Array.from({ length: 200 }, rndUnit)];
  for (const sharp of [1, 4, 16, 64]) {
    const got = await run(rows.map(n => [[...n, 0]]), ([A]) => vec4(triplanarWeights(A.xyz, sharp), 0));
    got.forEach((w, i) => {
      assert.ok(w.slice(0, 3).every(x => Number.isFinite(x) && x >= 0 && x <= 1), `sharpness ${sharp}, normal ${rows[i]}: ${w}`);
      assert.ok(Math.abs(w[0] + w[1] + w[2] - 1) < 1e-5, `sharpness ${sharp}: the weights sum to ${w[0] + w[1] + w[2]}`);
    });
    assert.ok(got[0].slice(0, 3).every(x => Math.abs(x - 1 / 3) < 1e-5), 'a third each for a zero normal');
    assert.ok(got[1][0] > 0.999 && got[2][1] > 0.999 && got[3][2] > 0.999, 'an axis\'s own plane alone');
    assert.ok(got[4].slice(0, 3).every(x => Math.abs(x - 1 / 3) < 1e-5), 'a third each on the diagonal');
  }
  const ws = triplanarWeights(normalWorldGeometry, 6), sum = await draw([sphere(0.9)], camera([0.6, 1.2, 2.4]), vec3(ws.x.add(ws.y).add(ws.z)), { s: 0.25 });
  assert.ok(sum.length > 400 && sum.every(p => Math.abs(p.v[0] - 1) < 1e-5), 'a drawn sphere\'s weights sum to one');
});

gpuTest('every face of a cube reads the right way round: none mirrored, the sides upright', async () => {
  // r: u, g: v (a 64 x 64 ramp); each face's u and v directions measured by small steps across it
  const tex = dataTexture(64, 64, (i, j) => [(i + 0.5) / 64, (j + 0.5) / 64, 0, 1], { half: true });
  const faces = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]], e = 0.04, P0 = [0.27, 0.23, 0.29];
  const rows = [];
  for (const n of faces) {
    const t1 = unit(cross(n, Math.abs(n[1]) > 0.5 ? [1, 0, 0] : [0, 1, 0])), t2 = cross(n, t1);
    for (const p of [P0, add(P0, mul(t1, e)), add(P0, mul(t2, e))]) rows.push([[...p, 0], [...n, 0]]);
  }
  const got = await run(rows, ([A, B]) => triplanarSample(tex, { position: A.xyz, normal: B.xyz, level: 0 }));
  faces.forEach((n, f) => {
    const t1 = unit(cross(n, Math.abs(n[1]) > 0.5 ? [1, 0, 0] : [0, 1, 0])), t2 = cross(n, t1), [a, b, c] = got.slice(f * 3, f * 3 + 3);
    // u's and v's directions on the face (world), from the two steps
    const du = add(mul(t1, b[0] - a[0]), mul(t2, c[0] - a[0])), dv = add(mul(t1, b[1] - a[1]), mul(t2, c[1] - a[1]));
    assert.ok(len(du) > e * 0.8 && len(dv) > e * 0.8, `face ${n}: the texture changes across it`);
    // seen from outside, u to the right and v up: u x v points out of the face
    assert.ok(dot(unit(cross(du, dv)), n) > 0.99, `face ${n}: mirrored (u x v . n = ${dot(unit(cross(du, dv)), n).toFixed(3)})`);
    if (n[1] === 0) assert.ok(dv[1] > e * 0.8, `face ${n}: v runs up the side`);
  });
});

gpuTest('a uniform texture reads uniform on a sphere and a box; grad reads as the hardware\'s own mip selection', async () => {
  const c = [0.6, 0.3, 0.8], tex = dataTexture(32, 32, () => [...c, 1], { mip: true }), cam = camera([0.9, 1.4, 2.3]);
  const box = () => { const m = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1, 0.9)); m.rotation.set(0.4, 0.7, 0.1); m.updateMatrixWorld(); return m; };
  for (const obj of [() => sphere(0.9), box]) {
    for (const o of [{}, { space: 'object', scale: 3.7, sharpness: 1 }, { level: 2 }, { node: true }]) {
      const px = await draw([obj()], cam, (o.node ? triplanarSample(texture(tex)) : triplanarSample(tex, o)).rgb);
      const off = px.reduce((m, p) => Math.max(m, ...p.v.map((x, k) => Math.abs(x - Math.round(c[k] * 255) / 255))), 0);
      assert.ok(px.length > 300 && off < 1e-4, `${JSON.stringify(o)}: off the texel by ${off.toExponential(2)}`);
    }
  }
  // a checker with mip levels: the same derivatives, given, read as the hardware's own (a wrong plane mapping would blur)
  const chk = dataTexture(64, 64, (i, j) => { const v = ((i >> 2) + (j >> 2)) & 1; return [v, 1 - v, v * 0.5, 1]; }, { mip: true });
  const s = sphere(0.9), far = camera([4, 5, 9], [0, 0, 0], [0, 1, 0], 14);
  const own = await draw([s], far, triplanarSample(chk, { scale: 4 }).rgb);
  const given = await draw([sphere(0.9)], far, triplanarSample(chk, { scale: 4, grad: [dFdx(positionWorld), dFdy(positionWorld)] }).rgb);
  const top = await draw([sphere(0.9)], far, triplanarSample(chk, { scale: 4, level: 0 }).rgb);
  const diff = (a, b) => a.reduce((m, p, i) => m + Math.abs(p.v[0] - b[i].v[0]), 0) / a.length;
  assert.ok(diff(own, given) < 0.01, `grad vs the hardware's own: ${diff(own, given).toFixed(4)} on average`);
  assert.ok(diff(own, top) > 5 * diff(own, given), `(the top level alone differs by ${diff(own, top).toFixed(4)})`);
});

gpuTest("'object' space moves with the mesh, 'world' space stays put", async () => {
  const chk = dataTexture(64, 64, (i, j) => { const v = ((i >> 3) + (j >> 3)) & 1; return [v, 0.5, 1 - v, 1]; });
  const at = (dx, space) => { const m = sphere(0.8, [dx, 0, 0]); return draw([m], camera([dx + 0.5, 1.1, 2.2], [dx, 0, 0]), triplanarSample(chk, { space, scale: 2 }).rgb); };
  // (over the pixels both cover: moved, the silhouette may round a pixel differently)
  const diff = (a, b) => { const B = new Map(b.map(p => [p.i, p.v])), both = a.filter(p => B.has(p.i)); return both.reduce((m, p) => m + len(sub(p.v, B.get(p.i))), 0) / both.length; };
  // (moved by 0.33 m: five and a quarter of the checker's squares)
  const o0 = await at(0, 'object'), o1 = await at(0.33, 'object'), w0 = await at(0, 'world'), w1 = await at(0.33, 'world');
  assert.ok(o0.length > 400 && Math.abs(o0.length - o1.length) < 8 && diff(o0, o1) < 2e-3, `object space, moved: ${diff(o0, o1).toFixed(4)}`);
  assert.ok(diff(w0, w1) > 0.1, `world space, moved: ${diff(w0, w1).toFixed(4)}`);
});

gpuTest('the triplanar gradient blends the planes\' own gradients: exact on a tilted box, truer than bumping the blended height', async () => {
  // r = (u + v) / 2, linear across the texture's inside: each plane's height is linear in the position, with the gradient
  // G of that plane's projection (scale 1); the surface gradient is the weights' blend of each G along the surface
  const tex = dataTexture(16, 16, (i, j) => [((i + 0.5) / 16 + (j + 0.5) / 16) / 2, 0, 0, 1], { half: true });
  const sgn = x => (x < 0 ? -1 : 1), sharp = 4;
  const expected = N => {
    const a = N.map(x => Math.abs(x) + 1e-6), m = Math.max(...a), w0 = a.map(x => (x / m) ** sharp), s = w0[0] + w0[1] + w0[2], w = w0.map(x => x / s);
    const G = [[0, 0.5, -0.5 * sgn(N[0])], [0.5, 0, -0.5 * sgn(N[1])], [0.5 * sgn(N[2]), 0.5, 0]];
    return G.reduce((acc, g, i) => add(acc, mul(sub(g, mul(N, dot(g, N))), w[i])), [0, 0, 0]);
  };
  const cam = camera(add([0.5, 0.5, 0.5], unit([1.1, 1, 1.4])), [0.5, 0.5, 0.5]);
  const box = () => { const m = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4)); m.position.set(0.5, 0.5, 0.5); m.rotation.set(0.5, 0.6, 0.2); m.updateMatrixWorld(); return m; };
  // (the hardware filters a texture with weights of a few bits, so a derivative of a read is a little noisy: on the box the
  // gradient is checked on average and at worst, and against bumping the blended height, the same on flat faces)
  const nb = await draw([box()], cam, normalWorldGeometry), gb = await draw([box()], cam, triplanarGradient(tex, { result: 'world', sharpness: sharp }), { s: 0.25 });
  const nvb = await draw([box()], cam, surfaceGradient(triplanarSample(tex, { sharpness: sharp }).r, { space: 'world' }), { s: 0.25 });
  assert.ok(gb.length > 300);
  const errs = gb.map((p, i) => len(sub(p.v, expected(nb[i].v)))), meanBox = errs.reduce((a, b) => a + b, 0) / errs.length, maxBox = Math.max(...errs);
  assert.ok(meanBox < 0.015 && maxBox < 0.08, `on the box the gradient is off by ${meanBox.toFixed(4)} on average, ${maxBox.toFixed(4)} at worst (slopes about 0.45)`);
  const same = gb.reduce((m, p, i) => m + len(sub(p.v, nvb[i].v)), 0) / gb.length;
  assert.ok(same < 1e-3, `on flat faces it is the blended height's gradient (${same.toExponential(2)} apart on average)`);
  // on a sphere the weights change across the surface: bumping the blended height adds their change times the planes'
  // differences in height; the planes' own gradients do not
  const ball = () => sphere(0.3, [0.5, 0.5, 0.5]);
  const ns = await draw([ball()], cam, normalWorldGeometry), gs = await draw([ball()], cam, triplanarGradient(tex, { result: 'world', sharpness: sharp }), { s: 0.25 });
  const naive = await draw([ball()], cam, surfaceGradient(triplanarSample(tex, { sharpness: sharp }).r, { space: 'world' }), { s: 0.25 });
  const mean = px => px.reduce((m, p, i) => m + len(sub(p.v, expected(ns[i].v))), 0) / px.length;
  assert.ok(mean(gs) < 0.5 * mean(naive), `the planes' own gradients: ${mean(gs).toFixed(4)} off on average; the blended height's: ${mean(naive).toFixed(4)}`);
});
