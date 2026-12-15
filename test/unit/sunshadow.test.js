// The sun's cascaded shadows (src/nodes/sunshadow.js): each slice's sphere holds every corner of its slice and is the
// smallest that does, the same however the camera turns; each map's hand-over lies inside the next map's sphere; the boxes
// sit on their texel grids across the light (whole texels as the camera moves, never along the light); the light's frame
// is its shadow camera's own; the biases scale with the texel; and the node places its maps for a camera.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import { tangents, sliceSphere, cascadeLayout, lightFrame, snapToTexels, cascadeBias, sunShadows, SunShadowNode } from '../../src/nodes/sunshadow.js';

const camera = (fov = 50, aspect = 16 / 9, near = 0.04) => { const c = new THREE.PerspectiveCamera(fov, aspect, near, 1000); c.updateMatrixWorld(); return c; };
// the eight corners of a slice of a symmetric frustum (view space: -z ahead)
const corners = (near, far, tanX, tanY) => [near, far].flatMap(z => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => new THREE.Vector3(sx * z * tanX, sy * z * tanY, -z)));
// the light's frame coordinates of a world point (its x and y run across the light, z along it)
const inLight = (p, frame) => { const e = frame.elements; return [p.x * e[0] + p.y * e[1] + p.z * e[2], p.x * e[4] + p.y * e[5] + p.z * e[6], p.x * e[8] + p.y * e[9] + p.z * e[10]]; };

test('a known slice: 90 degrees square, from the eye to 1 m, has the far plane\'s middle as centre and its corner as radius', () => {
  const s = sliceSphere(0, 1, 1, 1);
  assert.equal(s.z, 1);
  assert.ok(Math.abs(s.radius - Math.SQRT2) < 1e-12);
  // a thin slice: the sphere is the far plane's circumscribed circle
  const t = sliceSphere(9.999, 10, 0.5, 0.25);
  assert.ok(Math.abs(t.radius - 10 * Math.hypot(0.5, 0.25)) < 1e-3);
});

test('each slice\'s sphere holds all eight corners and is the smallest that does', () => {
  for (const [tanX, tanY] of [[0.83, 0.47], [0.2, 0.2], [1.5, 0.8], [0.05, 0.03]]) {
    for (const [near, far] of [[0.04, 1.5], [1.3, 4.5], [3.8, 12], [10, 11], [0.5, 200]]) {
      const { z, radius } = sliceSphere(near, far, tanX, tanY), c = new THREE.Vector3(0, 0, -z);
      const far2 = Math.max(...corners(near, far, tanX, tanY).map(p => p.distanceTo(c)));
      assert.ok(far2 <= radius + 1e-9, `a corner lies outside: ${far2} > ${radius}`);
      // (by symmetry the smallest sphere's centre is on the axis: no centre along it does better)
      let best = Infinity;
      for (let k = 0; k <= 4000; k++) { const zz = near + ((far - near) * 1.5 * k) / 4000; const cc = new THREE.Vector3(0, 0, -zz); best = Math.min(best, Math.max(...corners(near, far, tanX, tanY).map(p => p.distanceTo(cc)))); }
      assert.ok(radius <= best + 1e-6, `${radius} is larger than the best found, ${best}`);
    }
  }
});

test('the slices hand over inside the next sphere, and each map is finer than the next', () => {
  const { tanX, tanY } = tangents(camera());
  const L = cascadeLayout({ near: 0.04, splits: [1.5, 4.5, 12, 40], blend: 0.15, tanX, tanY });
  assert.equal(L.length, 4);
  for (let i = 0; i < L.length; i++) {
    const s = L[i];
    assert.ok(Math.abs(s.handover - s.far * 0.85) < 1e-12);
    if (i > 0) assert.ok(Math.abs(s.near - L[i - 1].handover) < 1e-12, 'a slice starts at the last one\'s hand-over');
    if (i > 0) assert.ok(s.radius > L[i - 1].radius);
    if (i === L.length - 1) continue;
    // every point of the hand-over (its cross-sections from the hand-over to the far end, corners and edges) is in the next sphere
    const n = L[i + 1], c = new THREE.Vector3(0, 0, -n.z);
    for (let k = 0; k <= 10; k++) {
      const z = s.handover + ((s.far - s.handover) * k) / 10;
      for (let u = -1; u <= 1; u += 0.25) for (const v of [-1, 1]) {
        for (const p of [new THREE.Vector3(u * z * tanX, v * z * tanY, -z), new THREE.Vector3(v * z * tanX, u * z * tanY, -z)]) assert.ok(p.distanceTo(c) <= n.radius + 1e-9);
      }
    }
  }
  assert.throws(() => cascadeLayout({ near: 0.04, splits: [2, 1], tanX, tanY }), /must lie beyond/);
  assert.throws(() => cascadeLayout({ near: 0.04, splits: [], tanX, tanY }), /list of depths/);
});

test('the light\'s frame is its shadow camera\'s own orientation', () => {
  for (const sun of [[-280, 120, 7], [-300, 10.9, -61.5], [40, 300, 20], [0.5, 400, 0.2]]) {
    const pos = new THREE.Vector3(...sun), target = new THREE.Vector3(-6, -0.1, -5);
    const cam = new THREE.OrthographicCamera(); cam.position.copy(pos); cam.lookAt(target); cam.updateMatrixWorld();
    const F = lightFrame(pos, target), R = new THREE.Matrix4().extractRotation(cam.matrixWorld);
    for (let k = 0; k < 16; k++) assert.ok(Math.abs(F.elements[k] - R.elements[k]) < 1e-9, `element ${k}`);
  }
});

test('a box snaps onto its texel grid across the light, in whole texels as it moves, never along the light', () => {
  const frame = lightFrame(new THREE.Vector3(-280, 40, 30), new THREE.Vector3(0, 0, 0)), texel = 0.0014;
  let last = null;
  for (let k = 0; k < 200; k++) {
    const c = new THREE.Vector3(1.3 + k * 0.00037, 0.9 + k * 0.00011, -0.2 + k * 0.00053);
    const s = snapToTexels(c, frame, texel), a = inLight(c, frame), b = inLight(s, frame);
    // across: on the grid, within half a texel of where it was; along the light: unchanged
    for (const j of [0, 1]) { assert.ok(Math.abs(b[j] / texel - Math.round(b[j] / texel)) < 1e-6); assert.ok(Math.abs(b[j] - a[j]) <= texel / 2 + 1e-12); }
    assert.ok(Math.abs(b[2] - a[2]) < 1e-9);
    if (last) for (const j of [0, 1]) { const steps = (b[j] - last[j]) / texel; assert.ok(Math.abs(steps - Math.round(steps)) < 1e-6, `moved ${steps} texels`); }
    last = b;
  }
});

test('the biases scale with the texel: depth as a share of the range toward the light, the normal offset in metres', () => {
  const a = cascadeBias({ texel: 0.001, range: 200, bias: 1, normalBias: 1.5 }), b = cascadeBias({ texel: 0.004, range: 200, bias: 1, normalBias: 1.5 });
  assert.ok(a.bias < 0 && Math.abs(a.bias * 200 + 0.001) < 1e-15);
  assert.ok(Math.abs(b.bias / a.bias - 4) < 1e-9 && Math.abs(b.normalBias / a.normalBias - 4) < 1e-9);
  assert.ok(Math.abs(a.normalBias - 0.0015) < 1e-15);
});

// a node placed for a camera, as it is before each render (its _init takes what it needs from the builder: the camera)
const placed = (cam, opts = {}) => {
  const sun = new THREE.DirectionalLight(0xffffff, 1); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -17.3, right: 17.3, top: 17.3, bottom: -17.3, near: 10, far: 700 }); sun.shadow.camera.updateProjectionMatrix();
  sun.target.position.set(-5.3, 0, -4.1); sun.position.set(-280, 122, 7); sun.updateMatrixWorld(); sun.target.updateMatrixWorld();
  const node = sunShadows(sun, { camera: cam, ...opts });
  node._init({ camera: cam });
  return { sun, node };
};

test('the node places a map per slice: on its grid, the light beyond it by the margin, its bias for its texel', () => {
  const cam = camera(); cam.position.set(1.3, 0.9, 1.3); cam.lookAt(0, 0.1, 0); cam.updateMatrixWorld();
  const { sun, node } = placed(cam, { splits: [1.5, 4.5, 12], margin: 200, bias: 0.5, normalBias: 1.25 });
  assert.ok(node instanceof SunShadowNode);
  assert.equal(node.cascades.length, 3);
  const dir = new THREE.Vector3().subVectors(sun.position, sun.target.position).normalize();
  const frame = lightFrame(sun.position, sun.target.position);
  // (the light's own box on its grid)
  const tb = (sun.shadow.camera.right - sun.shadow.camera.left) / 2048, t = inLight(sun.target.position, frame);
  for (const j of [0, 1]) assert.ok(Math.abs(t[j] / tb - Math.round(t[j] / tb)) < 1e-6);
  const fwd = cam.getWorldDirection(new THREE.Vector3());
  for (const c of node.cascades) {
    assert.ok(Math.abs(c.texel - (2 * c.radius) / 2048) < 1e-12);
    const want = cam.position.clone().addScaledVector(fwd, c.z);
    assert.ok(c.center.distanceTo(want) < c.texel, 'the box is on the view axis, within a texel');
    const lp = c.light.position.clone().sub(c.center);
    assert.ok(Math.abs(lp.length() - (c.radius + 200)) < 1e-9 && lp.normalize().dot(dir) > 1 - 1e-12);
    const sc = c.shadow.camera;
    assert.equal(sc.right, c.radius); assert.equal(sc.left, -c.radius); assert.equal(sc.far, 2 * c.radius + 200);
    assert.ok(Math.abs(c.shadow.normalBias - 1.25 * c.texel) < 1e-15);
    assert.ok(c.shadow.biasNode, 'a slope-scaled depth bias');
  }
  assert.throws(() => sunShadows(new THREE.PointLight()), /DirectionalLight/);
});

test('turning the camera keeps every map\'s size; moving it moves the maps by whole texels across the light', () => {
  const cam = camera(); cam.position.set(2, 1.5, 2); cam.lookAt(0, 0.5, 0); cam.updateMatrixWorld();
  const { sun, node } = placed(cam);
  const radii = node.cascades.map(c => c.radius), frame = lightFrame(sun.position, sun.target.position);
  for (let k = 0; k < 24; k++) {
    cam.rotation.y += 0.27; cam.rotation.x = 0.4 * Math.sin(k); cam.updateMatrixWorld(); node.update(cam);
    node.cascades.forEach((c, i) => assert.equal(c.radius, radii[i]));
  }
  let last = node.cascades.map(c => inLight(c.center, frame));
  for (let k = 0; k < 40; k++) {
    cam.position.x += 0.0123; cam.position.z -= 0.0071; cam.updateMatrixWorld(); node.update(cam);
    const now = node.cascades.map(c => inLight(c.center, frame));
    node.cascades.forEach((c, i) => { for (const j of [0, 1]) { const steps = (now[i][j] - last[i][j]) / c.texel; assert.ok(Math.abs(steps - Math.round(steps)) < 1e-5, `map ${i} moved ${steps} texels`); } });
    last = now;
  }
});

test('a map the caller\'s test rules out is neither drawn nor used; base gives the light\'s own map biases in its texels', () => {
  const cam = camera(); cam.position.set(0, 60, 0); cam.lookAt(10, 55, 10); cam.updateMatrixWorld();
  const { sun, node } = placed(cam, { splits: [1.5, 5], active: c => c.center.y - c.radius < 14, base: { bias: 0.5, slopeBias: 1, normalBias: 1 } });
  // (a camera 60 m up: nothing within 14 m of the ground is near either map)
  for (const [i, c] of node.cascades.entries()) { assert.equal(c.active, false); assert.equal(c.shadow.autoUpdate, false); assert.equal(node._U[i].on.value, 0); }
  cam.position.set(1, 1.6, 1); cam.lookAt(0, 0.5, 0); cam.updateMatrixWorld(); node.update(cam);
  for (const [i, c] of node.cascades.entries()) { assert.equal(c.active, true); assert.equal(c.shadow.autoUpdate, true); assert.equal(node._U[i].on.value, 1); }
  const sc = sun.shadow.camera, texel = (sc.right - sc.left) / 2048;
  assert.ok(sun.shadow.biasNode, 'the light\'s own map takes the slope-scaled bias');
  assert.ok(Math.abs(sun.shadow.normalBias - texel) < 1e-12);
  assert.ok(Math.abs(node._baseU.texelDepth.value - texel / (sc.far - sc.near)) < 1e-15);
  // (without base, the light's own biases are the page's)
  const { sun: sun2 } = placed(cam);
  assert.equal(sun2.shadow.biasNode, null); assert.equal(sun2.shadow.normalBias, 0);
});

// blend 0 (the documented lower end) put the hand-over at the slice's end: smoothstep(far, far, depth) in the shader, which
// WGSL leaves undefined (its edges must not meet). The shader's hand-over now starts a float32 step short of the end; any
// blend whose hand-over is short of the end in float32 is as before.
test('blend 0 hands over hard, never with smoothstep\'s edges meeting; other blends as they were', async () => {
  const { handoverStart } = await import('../../src/nodes/sunshadow.js');
  const cam = camera(); cam.position.set(1.3, 0.9, 1.3); cam.lookAt(0, 0.1, 0); cam.updateMatrixWorld();
  for (const blend of [0, 1e-12, -0.2]) {
    const { node } = placed(cam, { splits: [1.5, 4.5, 12], blend });
    node.cascades.forEach((c, i) => {
      const from = Math.fround(node._U[i].from.value), to = Math.fround(node._U[i].to.value);
      assert.ok(from < to, `map ${i}: from ${from} below to ${to} (blend ${blend})`);
      assert.ok(to - from <= to * 2 ** -23, 'a hard hand-over: one float32 step');
    });
  }
  const { node } = placed(cam, { splits: [1.5, 4.5, 12], blend: 0.15 });
  node.cascades.forEach((c, i) => { assert.equal(node._U[i].from.value, c.handover); assert.equal(node._U[i].to.value, c.far); });
  assert.equal(handoverStart(3.2, 4), 3.2); assert.equal(handoverStart(4, 4), 4 - 2 ** -22);   // (float32s under 4 are 2^-22 apart)
});
