// Impostors (src/nodes/impostor.js, src/ops/impostor.js): the octahedral mapping and the drawing's frame math (pure JS),
// the atlas layout (each frame shows the object from its own direction, depth toward its viewer), and on the GPU: an
// impostor's silhouette and lighting against the mesh's at the hand-off distance, from the page's bake and the op's,
// many instances in one draw, and the dithered hand-off drawing every pixel exactly once.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook, getGpu, closeGpu } from '../../src/index.js';
import { octEncode, octDecode, sphereEncode, sphereDecode, frameDir, frameBasis, frameBlend, frameUV, handoff } from '../../src/nodes/impostor.js';
import { tempDir } from './helpers.js';

let reason = null;
try { await getGpu(); } catch (e) { reason = `no WebGPU here: ${e.message}`; }
after(closeGpu);

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = v => { const l = Math.hypot(...v); return v.map(x => x / l); };
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

test('the whole-sphere octahedral mapping goes there and back; frames cover both halves', () => {
  for (let k = 0; k < 200; k++) {
    const d = unit([rnd() - 0.5, rnd() - 0.5, rnd() - 0.5]), back = sphereDecode(...sphereEncode(d));
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(back[c] - d[c]) < 1e-9, `${d} -> ${back}`);
  }
  let below = 0, above = 0; for (let b = 0; b < 8; b++) for (let a = 0; a < 8; a++) { const y = frameDir(a, b, 8, false)[1]; if (y < -1e-9) below++; else if (y > 1e-9) above++; }
  assert.ok(below > 16 && below === above, `as many frames look from below (${below}) as from above (${above})`);
});

test('frame basis: right is level, the three axes are orthonormal and right-handed (as the bake camera)', () => {
  for (let k = 0; k < 50; k++) {
    const d = frameDir(Math.floor(rnd() * 12), Math.floor(rnd() * 12), 12), { right, up } = frameBasis(d);
    assert.ok(Math.abs(right[1]) < 1e-12, 'right is level');
    for (const [a, b] of [[right, up], [right, d], [up, d]]) assert.ok(Math.abs(dot(a, b)) < 1e-9);
    for (const v of [right, up]) assert.ok(Math.abs(Math.hypot(...v) - 1) < 1e-9);
    // right x up = d (a camera looking along -d)
    const cx = right[1] * up[2] - right[2] * up[1], cy = right[2] * up[0] - right[0] * up[2], cz = right[0] * up[1] - right[1] * up[0];
    assert.ok(Math.abs(cx - d[0]) + Math.abs(cy - d[1]) + Math.abs(cz - d[2]) < 1e-9);
  }
});

test('frame selection: weights sum to one, a frame\'s own direction picks it alone, nearby directions its neighbours', () => {
  const N = 12;
  for (let k = 0; k < 300; k++) {
    const d = unit([rnd() - 0.5, rnd(), rnd() - 0.5]), w = frameBlend(d, N);
    assert.ok(Math.abs(w.reduce((s, f) => s + f[2], 0) - 1) < 1e-9);
    // the heaviest frame is among the directions closest to d
    const best = w.reduce((a, b) => (b[2] > a[2] ? b : a)), angBest = Math.acos(Math.min(1, dot(frameDir(best[0], best[1], N), d)));
    assert.ok(angBest < 0.3, `the chosen frame is ${angBest.toFixed(2)} rad from the view`);
  }
  for (const [a, b] of [[0, 0], [5, 7], [11, 3], [6, 6]]) {
    const w = frameBlend(frameDir(a, b, N), N), top = w.filter(f => f[2] > 1e-9);
    assert.ok(top.every(f => f[0] === a && f[1] === b), `frame ${a},${b}'s own direction picks it alone: ${JSON.stringify(top)}`);
  }
});

test('the drawing finds a surface point by its depth: every frame then reads where it shows that point', () => {
  for (let k = 0; k < 100; k++) {
    // a point on the object, an eye 12 radii off, and a quad point on the line of sight between them
    const Q = [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5], eye = unit([rnd() - 0.5, rnd() * 0.8 + 0.1, rnd() - 0.5]).map(v => v * 12);
    const rd = unit(Q.map((q, c) => q - eye[c])), p = eye.map((e, c) => e + rd[c] * (Math.hypot(...eye) - 1));
    const d = frameDir(Math.floor(rnd() * 12), Math.floor(rnd() * 12), 12);
    if (-dot(rd, d) < 0.2) continue;   // (frames seen edge-on are never the near ones)
    const { right, up } = frameBasis(d), want = [dot(Q, right) * 0.5 + 0.5, dot(Q, up) * 0.5 + 0.5];
    // the frame's depth there is the point's height toward its viewer
    const { uv, hit } = frameUV(d, p, rd, () => dot(Q, d), 1);
    assert.ok(Math.hypot(uv[0] - want[0], uv[1] - want[1]) < 1e-9, `uv ${uv} vs ${want}`);
    assert.ok(Math.hypot(hit[0] - Q[0], hit[1] - Q[1], hit[2] - Q[2]) < 1e-9);
    // without depth, the frame's plane: off by the point's height times the slant
    const flat = frameUV(d, p, rd).uv; assert.ok(Math.abs(dot(Q, d)) < 0.05 || Math.hypot(flat[0] - want[0], flat[1] - want[1]) > 1e-6);
  }
});

test('hand-off: the fade runs from mesh to impostor across the band', () => {
  assert.equal(handoff(10, { at: 50, band: 10 }), 0); assert.equal(handoff(90, { at: 50, band: 10 }), 1);
  assert.equal(handoff(50, { at: 50, band: 10 }), 0.5); assert.equal(handoff(49, { at: 50 }), 0); assert.equal(handoff(50, { at: 50 }), 1);
});

// ---------------------------------------------------------------------------- on the GPU
// the test object: a pole with a box on it, a ball off to +x and a cone toward -z, each its own colour (not symmetric)
async function testObject(THREE) {
  const g = new THREE.Group();
  const mk = (geo, color, x, y, z) => { const m = new THREE.Mesh(geo, new THREE.MeshStandardNodeMaterial({ color, roughness: 0.7, metalness: 0 })); m.position.set(x, y, z); g.add(m); return m; };
  mk(new THREE.CylinderGeometry(0.15, 0.2, 4, 12), 0x8a6a4a, 0, 2, 0);
  mk(new THREE.BoxGeometry(1.6, 1.2, 0.8), 0xc03020, 0, 4.2, 0);
  mk(new THREE.SphereGeometry(0.9, 24, 16), 0x30a040, 1.6, 2.6, 0.3);
  const c = mk(new THREE.ConeGeometry(0.7, 1.8, 16), 0x3050d0, -0.4, 1.4, -1.4); c.rotation.x = -0.9;
  return { object: g, center: [0.2, 2.6, -0.3], radius: 3.1 };
}
// render scenes from the same camera; masks and colours compared over the pixels both cover
async function compare(THREE, renderer, meshScene, impScene, cams, W = 384) {
  const rt = new THREE.RenderTarget(W, W, { depthBuffer: true }); rt.texture.colorSpace = THREE.SRGBColorSpace;
  const shot = async (scene, cam) => { renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null); return renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, W); };
  const out = [];
  for (const cam of cams) {
    const A = await shot(meshScene, cam), B = await shot(impScene, cam);
    let inter = 0, uni = 0, diff = 0, la = 0, lb = 0;
    for (let i = 0; i < W * W; i++) {
      const a = A[i * 4 + 3] > 127, b = B[i * 4 + 3] > 127;
      if (a || b) uni++;
      if (a && b) { inter++; for (let c = 0; c < 3; c++) diff += Math.abs(A[i * 4 + c] - B[i * 4 + c]) / 255; la += A[i * 4] + A[i * 4 + 1] + A[i * 4 + 2]; lb += B[i * 4] + B[i * 4 + 1] + B[i * 4 + 2]; }
    }
    out.push({ iou: inter / uni, diff: diff / (3 * inter), lum: lb / la });
  }
  rt.dispose();
  return out;
}
function cameras(THREE, center, dist) {
  const cams = [];
  for (const [az, el] of [[0, 5], [70, 12], [140, 25], [215, 8], [300, 35]]) {
    const cam = new THREE.PerspectiveCamera(30, 1, 0.5, 2000), a = az * Math.PI / 180, e = el * Math.PI / 180;
    cam.position.set(center[0] + Math.cos(a) * Math.cos(e) * dist, center[1] + Math.sin(e) * dist, center[2] + Math.sin(a) * Math.cos(e) * dist);
    cam.lookAt(...center); cam.updateMatrixWorld(); cams.push(cam);
  }
  return cams;
}
const lights = THREE => { const sun = new THREE.DirectionalLight(0xffffff, 2.5); sun.position.set(-3, 6, 4); return [sun, new THREE.HemisphereLight(0xbcd0ff, 0x403020, 0.8)]; };

test('an impostor\'s silhouette and lighting match the mesh\'s at the hand-off distance (the page\'s bake)', { skip: reason ?? false }, async () => {
  const { THREE, renderer } = await getGpu();
  const imp = await import('../../src/nodes/impostor.js');
  const T = await testObject(THREE);
  const atlas = imp.bakeImpostors(renderer, [T], { frames: 12, size: 128 });
  const meshScene = new THREE.Scene(), impScene = new THREE.Scene();
  meshScene.add(...lights(THREE), T.object); impScene.add(...lights(THREE));
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), imp.impostorMaterial({ atlas, center: new THREE.Vector3(...T.center), radius: T.radius }));
  quad.frustumCulled = false; impScene.add(quad);
  // the hand-off at ten radii: the object about a sixth of the view
  const r = await compare(THREE, renderer, meshScene, impScene, cameras(THREE, T.center, T.radius * 10));
  for (const v of r) {
    assert.ok(v.iou > 0.85, `silhouettes overlap ${v.iou.toFixed(3)} (intersection over union)`);
    assert.ok(v.diff < 0.03, `lit colours differ by ${v.diff.toFixed(3)} on average`);
    assert.ok(Math.abs(v.lum - 1) < 0.06, `brightness ${v.lum.toFixed(3)} of the mesh's`);
  }
  // the march is what holds the silhouette: the flat quad (no depth) overlaps less
  const flat = new THREE.Scene(); flat.add(...lights(THREE));
  const q2 = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), imp.impostorMaterial({ atlas, center: new THREE.Vector3(...T.center), radius: T.radius, parallax: 0 })); q2.frustumCulled = false; flat.add(q2);
  const r0 = await compare(THREE, renderer, meshScene, flat, cameras(THREE, T.center, T.radius * 10));
  const mean = a => a.reduce((s, v) => s + v.iou, 0) / a.length;
  assert.ok(mean(r) > mean(r0), `marched ${mean(r).toFixed(3)} vs flat ${mean(r0).toFixed(3)}`);
  atlas.targets[0].dispose();
});

test('the impostor op bakes the atlas headless: frames in place, depth toward the viewer, and it draws like the mesh', { skip: reason ?? false }, async () => {
  const { THREE, renderer } = await getGpu();
  const imp = await import('../../src/nodes/impostor.js');
  // a ball off the centre: in every frame it must sit where that frame's direction projects it
  const ball = [1.2, 0.4, -0.7], { values } = await cook(graph('t', g => {
    const s = g.sphere('ball', { radius: 0.5, center: ball, rows: 12, cols: 24 });
    const b = g.box('block', { size: [0.6, 1.6, 0.6], center: [-0.6, -0.2, 0.5] });
    const m = g.merge('m', [s, b]);
    // (the ball green, the block red)
    const c = g.wrangle('c', m, { reads: ['P'], writes: { Cd: 'f32x3' }, params: { ball }, code: ({ n, P, Cd, params }) => { for (let i = 0; i < n; i++) { const q = Math.hypot(P[i * 3] - params.ball[0], P[i * 3 + 1] - params.ball[1], P[i * 3 + 2] - params.ball[2]) < 0.6; Cd.set(q ? [0.1, 0.6, 0.1] : [0.6, 0.1, 0.1], i * 3); } } });
    g.impostor('imp', c, { frames: 8, size: 64, center: [0, 0, 0], radius: 2.2 });
  }), { cacheDir: tempDir() });
  const r = values.get('imp'), det = r.detail.impostor, f = r.fields.get('impostor'), N = 8, F = 64, R = 2.2;
  assert.deepEqual([det.W, det.H, det.frames, det.size], [512, 512, 8, 64]);
  const A = f.layers.get('alpha'), G = f.layers.get('Cd_g'), D = f.layers.get('depth');
  for (let b = 0; b < N; b++) for (let a = 0; a < N; a++) {
    const d = frameDir(a, b, N), { right, up } = frameBasis(d);
    // the ball's texels in this frame (the field's rows run up: frame row b from the top)
    let sx = 0, sy = 0, n = 0, sd = 0;
    for (let y = 0; y < F; y++) for (let x = 0; x < F; x++) {
      const i = (det.H - 1 - (b * F + y)) * det.W + a * F + x;
      if (A[i] > 0.5 && G[i] > 0.3) { sx += (x + 0.5) / F; sy += 1 - (y + 0.5) / F; sd += D[i]; n++; }
    }
    if (n < 20) continue;   // (hidden behind the block from here)
    const want = [dot(ball, right) / R * 0.5 + 0.5, dot(ball, up) / R * 0.5 + 0.5];
    const got = [sx / n, sy / n];
    // (partly hidden by the block, the visible part's middle moves a little)
    assert.ok(Math.hypot(got[0] - want[0], got[1] - want[1]) < 0.06, `frame ${a},${b}: the ball at ${got.map(v => v.toFixed(3))}, expected ${want.map(v => v.toFixed(3))}`);
    // its depth: the ball's centre toward the viewer plus its near half (a sphere's mean visible height is 2/3 r)
    const wantD = (dot(ball, d) + 0.5 * 2 / 3) / R;
    assert.ok(Math.abs(sd / n - wantD) < 0.06, `frame ${a},${b}: depth ${(sd / n).toFixed(3)} vs ${wantD.toFixed(3)}`);
  }
  // drawn from the op's atlas, it matches the same object drawn as a mesh
  const T = await testObject(THREE);
  const meshGeo = [], meshCol = [];
  T.object.updateMatrixWorld(true);
  T.object.traverse(m => { if (!m.isMesh) return; const gg = m.geometry.toNonIndexed().applyMatrix4(m.matrixWorld); meshGeo.push(gg); meshCol.push(m.material.color); });
  const pts = [], cols = [];
  meshGeo.forEach((gg, k) => { const p = gg.getAttribute('position').array; for (let i = 0; i < p.length; i++) pts.push(p[i]); const c = meshCol[k]; for (let i = 0; i < p.length / 3; i++) cols.push(c.r, c.g, c.b); });
  const { values: v2 } = await cook(graph('t2', g => {
    const m = g.generate('obj', { params: { pts, cols }, code: ({ params }) => { const n = params.pts.length / 9, polys = []; for (let t = 0; t < n; t++) polys.push([t * 3, t * 3 + 1, t * 3 + 2]); return { P: params.pts, polys, closed: true, attribs: { Cd: { type: 'f32x3', data: params.cols } } }; } });
    g.impostor('imp', m, { frames: 12, size: 128, center: T.center, radius: T.radius, roughness: 0.7 });
  }), { cacheDir: tempDir() });
  const atlas = imp.atlasFromBake(v2.get('imp'));
  const meshScene = new THREE.Scene(), impScene = new THREE.Scene();
  meshScene.add(...lights(THREE), T.object); impScene.add(...lights(THREE));
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), imp.impostorMaterial({ atlas, center: new THREE.Vector3(...T.center), radius: T.radius }));
  quad.frustumCulled = false; impScene.add(quad);
  const res = await compare(THREE, renderer, meshScene, impScene, cameras(THREE, T.center, T.radius * 10));
  for (const v of res) {
    assert.ok(v.iou > 0.85, `silhouettes overlap ${v.iou.toFixed(3)}`);
    // (flat-shaded triangles in the op's input against the smooth mesh: a little more difference)
    assert.ok(v.diff < 0.05, `lit colours differ by ${v.diff.toFixed(3)}`);
  }
});

test('tall frames (narrow across) hold a tall thing as well as square ones, at a third of the texels for the same sharpness', { skip: reason ?? false }, async () => {
  const { THREE, renderer } = await getGpu();
  const imp = await import('../../src/nodes/impostor.js');
  // a fir-like stack of cones on a trunk, 12 m tall and 4 m across
  const g = new THREE.Group(), bark = new THREE.MeshStandardNodeMaterial({ color: 0x5a4030, roughness: 0.9 }), green = new THREE.MeshStandardNodeMaterial({ color: 0x2c5a2a, roughness: 0.85 });
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.25, 12, 10), bark); trunk.position.y = 6; g.add(trunk);
  for (let k = 0; k < 5; k++) { const c = new THREE.Mesh(new THREE.ConeGeometry(2 - k * 0.32, 3, 14), green); c.position.set(0.15 * Math.sin(k * 2), 3.6 + k * 1.9, 0.15 * Math.cos(k * 2.3)); g.add(c); }
  const center = [0, 6.5, 0], R = 6.9, reach = 2.2;
  const square = imp.bakeImpostors(renderer, [{ object: g, center, radius: R }], { frames: 12, size: 128 });
  const tall = imp.bakeImpostors(renderer, [{ object: g, center, radius: R, extent: [reach, R] }], { frames: 12, size: 64, height: 192 });
  // (64 x 192 frames: as sharp up the tree as square frames of 192, which would take three times the texels)
  assert.equal(tall.W * tall.H * 3, 192 * 192 * 144, 'a third of the texels of square frames as sharp');
  const meshScene = new THREE.Scene(); meshScene.add(...lights(THREE), g);
  const res = {};
  for (const [name, atlas, extent] of [['square', square, null], ['tall', tall, [reach, R]]]) {
    const sc = new THREE.Scene(); sc.add(...lights(THREE));
    const q = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), imp.impostorMaterial({ atlas, center: new THREE.Vector3(...center), radius: R, extent })); q.frustumCulled = false; sc.add(q);
    res[name] = await compare(THREE, renderer, meshScene, sc, cameras(THREE, center, R * 10));
  }
  for (let k = 0; k < res.tall.length; k++) {
    assert.ok(res.tall[k].iou > 0.85, `tall frames overlap the mesh ${res.tall[k].iou.toFixed(3)}`);
    assert.ok(res.tall[k].iou > res.square[k].iou - 0.03, `tall ${res.tall[k].iou.toFixed(3)} vs square ${res.square[k].iou.toFixed(3)}`);
    assert.ok(res.tall[k].diff < 0.03, `colours ${res.tall[k].diff.toFixed(3)}`);
  }
  // the op makes tall frames by itself
  const { values } = await cook(graph('t', gg => {
    const t2 = gg.box('t2', { size: [1, 10, 1], center: [0, 5, 0] });
    gg.impostor('imp', t2, { frames: 8, size: 32, across: 'tall' });
  }), { cacheDir: tempDir() });
  const d = values.get('imp').detail.impostor;
  assert.ok(d.height > 3 * d.size && d.extent[0] < d.radius / 3, `a 10 m post: frames ${d.size} x ${d.height}, half ${d.extent[0].toFixed(2)} m across`);
  for (const a of [square, tall]) a.targets[0].dispose();
});

test('many impostors in one draw, each turned and scaled as its mesh would be', { skip: reason ?? false }, async () => {
  const { THREE, renderer } = await getGpu();
  const imp = await import('../../src/nodes/impostor.js');
  const T = await testObject(THREE);
  // slots are placed by the object's origin: the bake's centre is relative to it
  const atlas = imp.bakeImpostors(renderer, [T], { frames: 12, size: 128 });
  const many = imp.createImpostors(atlas, { capacity: 64 });
  const place = [[0, 0, 0, 1, 0], [9, 0, 0, 1.3, Math.PI / 2], [-8, 0, 3, 0.8, 2.4]];
  place.forEach(([x, y, z, s, t], k) => many.set(k, x, y, z, s, t, 0, 1));
  many.count = place.length; many.commit();
  const meshScene = new THREE.Scene(), impScene = new THREE.Scene();
  meshScene.add(...lights(THREE)); impScene.add(...lights(THREE), many.mesh);
  for (const [x, y, z, s, t] of place) { const o = T.object.clone(); o.position.set(x, y, z); o.scale.setScalar(s); o.rotation.y = t; meshScene.add(o); }
  const cam = new THREE.PerspectiveCamera(30, 1, 0.5, 2000); cam.position.set(4, 14, 52); cam.lookAt(0, 2.5, 0); cam.updateMatrixWorld();
  renderer.info.reset?.(); renderer.info.autoReset = false;
  const [v] = await compare(THREE, renderer, meshScene, impScene, [cam], 512);
  renderer.info.autoReset = true;
  assert.ok(v.iou > 0.82, `three turned, scaled impostors overlap their meshes ${v.iou.toFixed(3)}`);
  assert.ok(v.diff < 0.04, `colours ${v.diff.toFixed(3)}`);
  // one draw for all of them
  const sc = new THREE.Scene(); sc.add(many.mesh); const rt = new THREE.RenderTarget(64, 64);
  renderer.setRenderTarget(rt); renderer.info.reset(); renderer.render(sc, cam); const calls = renderer.info.render.drawCalls; renderer.setRenderTarget(null); rt.dispose();
  assert.equal(calls, 1, 'one draw call');
});

test('quaternion rotation (JS twin): turns as three does, and back by the conjugate', () => {
  const imp = { quatApply: null };
  return import('../../src/nodes/impostor.js').then(async m => {
    imp.quatApply = m.quatApply;
    const THREE = await import('three');
    for (let k = 0; k < 40; k++) {
      const q = new THREE.Quaternion(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize(), v = [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5];
      const a = imp.quatApply([q.x, q.y, q.z, q.w], v), b = new THREE.Vector3(...v).applyQuaternion(q);
      assert.ok(Math.hypot(a[0] - b.x, a[1] - b.y, a[2] - b.z) < 1e-9, 'as three turns it');
      const back = imp.quatApply([-q.x, -q.y, -q.z, q.w], a);
      assert.ok(Math.hypot(back[0] - v[0], back[1] - v[1], back[2] - v[2]) < 1e-9, 'and back');
    }
  });
});

test('impostors at any rotation (a quaternion each, whole-sphere bake) match their tilted meshes, from above and below', { skip: reason ?? false }, async () => {
  const { THREE, renderer } = await getGpu();
  const imp = await import('../../src/nodes/impostor.js');
  const T = await testObject(THREE);
  const atlas = imp.bakeImpostors(renderer, [T], { frames: 12, size: 128, hemi: false });
  const many = imp.createImpostors(atlas, { capacity: 16, rotate: true });
  // lying on its side, upside down, and leaning two ways at once (as corals settle on a slope or a wall)
  const place = [[0, 0, 0, 1, new THREE.Euler(0, 0, Math.PI / 2)], [10, 2, -3, 0.9, new THREE.Euler(Math.PI, 0.4, 0)], [-9, -1, 2, 1.2, new THREE.Euler(0.7, 1.1, -0.5)]];
  const meshScene = new THREE.Scene(), impScene = new THREE.Scene();
  meshScene.add(...lights(THREE)); impScene.add(...lights(THREE), many.mesh);
  place.forEach(([x, y, z, s, e], k) => {
    const q = new THREE.Quaternion().setFromEuler(e);
    many.set(k, x, y, z, s, 0, 0, 1); many.rotate(k, [q.x, q.y, q.z, q.w]);
    const o = T.object.clone(); o.position.set(x, y, z); o.scale.setScalar(s); o.quaternion.copy(q); meshScene.add(o);
  });
  many.count = place.length; many.commit();
  for (const [eye, label] of [[[5, 22, 55], 'above'], [[-6, -24, 50], 'below']]) {
    const cam = new THREE.PerspectiveCamera(30, 1, 0.5, 2000); cam.position.set(...eye); cam.lookAt(0, 0.5, 0); cam.updateMatrixWorld();
    const [v] = await compare(THREE, renderer, meshScene, impScene, [cam], 512);
    assert.ok(v.iou > 0.8, `${label}: three tilted impostors overlap their meshes ${v.iou.toFixed(3)}`);
    assert.ok(v.diff < 0.05, `${label}: colours ${v.diff.toFixed(3)}`);
  }
  // the same placements drawn as if only turned about y would not match: the rotation is what does it
  const flat = imp.createImpostors(atlas, { capacity: 16 }); place.forEach(([x, y, z, s], k) => flat.set(k, x, y, z, s, 0, 0, 1)); flat.count = place.length; flat.commit();
  const fs = new THREE.Scene(); fs.add(...lights(THREE), flat.mesh);
  const cam = new THREE.PerspectiveCamera(30, 1, 0.5, 2000); cam.position.set(5, 22, 55); cam.lookAt(0, 0.5, 0); cam.updateMatrixWorld();
  const [u] = await compare(THREE, renderer, meshScene, fs, [cam], 512);
  assert.ok(u.iou < 0.7, `unrotated impostors overlap the tilted meshes only ${u.iou.toFixed(3)}`);
  atlas.targets[0].dispose();
});

test('the dithered hand-off draws every pixel exactly once, by the mesh or the impostor', { skip: reason ?? false }, async () => {
  const { THREE, renderer } = await getGpu();
  const { ditherKeep } = await import('../../src/nodes/impostor.js');
  const { vec4, uniform } = await import('three/tsl');
  const fade = uniform(0.37), W = 128;
  const mk = (color, invert) => { const m = new THREE.MeshBasicNodeMaterial({ blending: THREE.AdditiveBlending, depthTest: false, transparent: true }); m.colorNode = vec4(...color, 1); m.maskNode = ditherKeep(fade, invert); return new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m); };
  const sc = new THREE.Scene(); sc.add(mk([1, 0, 0], false), mk([0, 1, 0], true));
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1), rt = new THREE.RenderTarget(W, W);
  for (const f of [0, 0.37, 0.5, 0.81, 1]) {
    fade.value = f;
    renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(sc, cam); renderer.setRenderTarget(null);
    const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, W);
    let mesh = 0, imp = 0, both = 0, none = 0;
    for (let i = 0; i < W * W; i++) { const r = px[i * 4] > 127, g = px[i * 4 + 1] > 127; if (r && g) both++; else if (r) mesh++; else if (g) imp++; else none++; }
    assert.equal(both + none, 0, `fade ${f}: ${both} pixels drawn twice, ${none} not at all`);
    assert.ok(Math.abs(imp / (W * W) - f) < 0.03, `fade ${f}: the impostor draws ${(imp / (W * W)).toFixed(3)} of the pixels`);
  }
  rt.dispose();
});
