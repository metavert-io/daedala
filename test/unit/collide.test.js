// Collision against real triangles (daedala/collide): rays through the tree give exactly what testing every triangle gives;
// down finds what you would stand on; an upright capsule is pushed out of walls but not out of a step; a ball out of what it
// sinks into; the tree is built inline, or by the worker's protocol; a million triangles build in reasonable time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCollider, SOLID, STEP, RAY, ALL } from '../../src/collide/index.js';
import { buildBVH, rayBVH, closestOnTri } from '../../src/geo/bvh.js';

const rng = seed => { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; };

// Möller–Trumbore against every triangle: the answer the tree must give
function brute(T, flags, mask, ox, oy, oz, dx, dy, dz, tMin, tMax) {
  let best = tMax, bk = -1;
  for (let k = 0; k < T.length / 9; k++) {
    if (flags && (flags[k] & mask) === 0) continue;
    const o = 9 * k, ax = T[o], ay = T[o + 1], az = T[o + 2];
    const e1x = T[o + 3] - ax, e1y = T[o + 4] - ay, e1z = T[o + 5] - az, e2x = T[o + 6] - ax, e2y = T[o + 7] - ay, e2z = T[o + 8] - az;
    const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x, det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-14) continue;
    const inv = 1 / det, tx = ox - ax, ty = oy - ay, tz = oz - az, u = (tx * px + ty * py + tz * pz) * inv; if (u < 0 || u > 1) continue;
    const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x, v = (dx * qx + dy * qy + dz * qz) * inv; if (v < 0 || u + v > 1) continue;
    const t = (e2x * qx + e2y * qy + e2z * qz) * inv; if (t >= tMin && t <= best) { best = t; bk = k; }
  }
  return bk < 0 ? null : { t: best, k: bk };
}

// a random soup: clumps of small triangles (stones, twigs) and some long thin ones (branches) over a 10 m square
function soup(n, seed) {
  const r = rng(seed), T = new Float32Array(n * 9);
  for (let i = 0; i < n; i++) {
    const cx = (r() - 0.5) * 10, cy = r() * 3, cz = (r() - 0.5) * 10, s = i % 17 === 0 ? 1.5 : 0.05 + r() * 0.3;
    for (let v = 0; v < 3; v++) { T[9 * i + 3 * v] = cx + (r() - 0.5) * s; T[9 * i + 3 * v + 1] = cy + (r() - 0.5) * s * 0.6; T[9 * i + 3 * v + 2] = cz + (r() - 0.5) * s; }
  }
  return T;
}

test('rays through the tree hit exactly what testing every triangle hits, with masks', () => {
  const r = rng(11), T = soup(6000, 3);
  const c = createCollider(), names = ['stone', 'twig', 'proxy'], fl = [SOLID | STEP | RAY, RAY, SOLID];
  // three sets: thirds of the soup
  const cut = [0, 2000, 4000, 6000];
  for (let s = 0; s < 3; s++) c.add(names[s], T.subarray(cut[s] * 9, cut[s + 1] * 9), null, { flags: fl[s] });
  const st = c.buildNow();
  assert.equal(st.triangles, 6000); assert.ok(st.depth < 40, `depth ${st.depth}`);
  const flagsOrig = new Uint8Array(6000); for (let s = 0; s < 3; s++) flagsOrig.fill(fl[s], cut[s], cut[s + 1]);
  const nameOrig = k => names[k < 2000 ? 0 : k < 4000 ? 1 : 2];
  let hits = 0, checked = 0;
  const h = {};
  for (let i = 0; i < 3000; i++) {
    const ox = (r() - 0.5) * 12, oy = r() * 4 - 0.5, oz = (r() - 0.5) * 12;
    let dx = r() - 0.5, dy = r() - 0.5, dz = r() - 0.5; const l = Math.hypot(dx, dy, dz); dx /= l; dy /= l; dz /= l;
    if (i % 50 === 0) { dx = 0; dy = -1; dz = 0; }                     // straight down, as `down` asks: a zero in the direction
    const maxT = i % 3 ? 20 : 2 + r() * 3;
    for (const mask of [RAY, SOLID, STEP, ALL]) {
      const want = brute(T, flagsOrig, mask, ox, oy, oz, dx, dy, dz, 1e-5, maxT), got = c.ray(ox, oy, oz, dx, dy, dz, maxT, mask, h);
      checked++;
      assert.equal(got, !!want, `ray ${i} mask ${mask}: tree ${got}, every triangle ${!!want}`);
      if (!want) continue;
      hits++;
      assert.ok(Math.abs(h.t - want.t) < 1e-6, `ray ${i}: t ${h.t} vs ${want.t}`);
      assert.equal(h.name, nameOrig(want.k));
      assert.ok(Math.abs(Math.hypot(h.nx, h.ny, h.nz) - 1) < 1e-6 && h.nx * dx + h.ny * dy + h.nz * dz <= 1e-9, 'unit normal facing the ray');
    }
  }
  assert.ok(hits > checked * 0.1, `${hits} of ${checked} rays hit something`);
  // the quicker middle split gives the same answers
  const m = createCollider({ split: 'middle' }); for (let s = 0; s < 3; s++) m.add(names[s], T.subarray(cut[s] * 9, cut[s + 1] * 9), null, { flags: fl[s] }); m.buildNow();
  const hm = {};
  for (let i = 0; i < 1000; i++) {
    const ox = (r() - 0.5) * 12, oy = r() * 4 - 0.5, oz = (r() - 0.5) * 12; let dx = r() - 0.5, dy = r() - 0.5, dz = r() - 0.5; const l = Math.hypot(dx, dy, dz); dx /= l; dy /= l; dz /= l;
    const a1 = c.ray(ox, oy, oz, dx, dy, dz, 20, ALL, h), a2 = m.ray(ox, oy, oz, dx, dy, dz, 20, ALL, hm);
    assert.equal(a1, a2); if (a1) assert.equal(h.t, hm.t);
  }
  // the convenience form normalises the direction and answers with arrays
  const a = c.raycast([0, 10, 0], [0, -5, 0], 30, ALL), b = c.raycast({ x: 0, y: 10, z: 0 }, { x: 0, y: -1, z: 0 }, 30, ALL);
  assert.deepEqual(a, b);
});

test('the tree on its own: empty, one triangle, coincident triangles (no endless splitting), rays along an axis', () => {
  assert.equal(buildBVH(new Float32Array(0)).nodes, 0);
  assert.equal(rayBVH(buildBVH(new Float32Array(0)), 0, 0, 0, 0, -1, 0, 0, 10, null, 0, {}), -1);
  const one = buildBVH(Float32Array.from([0, 0, 0, 1, 0, 0, 0, 0, 1])), h = {};
  assert.equal(rayBVH(one, 0.2, 1, 0.2, 0, -1, 0, 0, 10, null, 0, h), 0); assert.ok(Math.abs(h.t - 1) < 1e-12);
  // a thousand copies of one triangle: the run is halved, the depth stays small
  const same = new Float32Array(9000); for (let i = 0; i < 1000; i++) same.set([0, 0, 0, 1, 0, 0, 0, 0, 1], 9 * i);
  const t = buildBVH(same); assert.ok(t.depth <= 12, `depth ${t.depth}`);
  assert.ok(rayBVH(t, 0.2, 1, 0.2, 0, -1, 0, 0, 10, null, 0, h) >= 0);
  // a ray lying in a box's face plane (0 * Infinity in the slab test) still finds the triangle beyond
  const wall = buildBVH(Float32Array.from([2, 0, -1, 2, 2, -1, 2, 0, 1]));
  assert.equal(rayBVH(wall, 0, 0, 0, 1, 0, 0, 0, 10, null, 0, h), 0, 'along the floor of the box'); assert.ok(Math.abs(h.t - 2) < 1e-12);
});

// a little scene: a floor is the page's business (a height field); here are three stairs (20 cm each), a wall, a ledge 50 cm
// high (steppable, but higher than a step), and a post
const quad = (a, b, c, d) => [...a, ...b, ...c, ...a, ...c, ...d];
function boxTris(x0, y0, z0, x1, y1, z1) {
  const p = (x, y, z) => [x ? x1 : x0, y ? y1 : y0, z ? z1 : z0];
  return [...quad(p(0, 0, 0), p(1, 0, 0), p(1, 1, 0), p(0, 1, 0)), ...quad(p(0, 0, 1), p(0, 1, 1), p(1, 1, 1), p(1, 0, 1)), ...quad(p(0, 0, 0), p(0, 1, 0), p(0, 1, 1), p(0, 0, 1)),
    ...quad(p(1, 0, 0), p(1, 0, 1), p(1, 1, 1), p(1, 1, 0)), ...quad(p(0, 1, 0), p(1, 1, 0), p(1, 1, 1), p(0, 1, 1)), ...quad(p(0, 0, 0), p(0, 0, 1), p(1, 0, 1), p(1, 0, 0))];
}
export function testScene() {
  const c = createCollider();
  for (let s = 0; s < 3; s++) c.add('stair', boxTris(2 + 0.4 * s, -0.1, -1, 4, 0.2 * (s + 1), 1), null, { flags: SOLID | STEP | RAY });
  c.add('wall', boxTris(-3, -0.1, -4, 3, 2.5, -3.8), null, { flags: SOLID | RAY });
  c.add('ledge', boxTris(-4, -0.1, -1, -2.5, 0.5, 1), null, { flags: SOLID | STEP | RAY });
  c.add('post', boxTris(-0.1, -0.1, 2.9, 0.1, 1.5, 3.1), null, { flags: SOLID | RAY });
  c.add('twig', boxTris(-1, 1.0, 1.0, 1, 1.02, 1.02), null, { flags: RAY });
  c.buildNow();
  return c;
}

test('down finds the top of a stair and passes through what cannot be stood on; capsule pushes out of walls only', () => {
  const c = testScene();
  const d = c.down(2.1, 0.34, 0, 0.39);
  assert.ok(d && Math.abs(d.y - 0.2) < 1e-6 && d.name === 'stair' && d.normal[1] > 0.99, `first stair top ${d?.y}`);
  const d2 = c.down(2.5, 0.2 + 0.34, 0, 0.39);
  assert.ok(d2 && Math.abs(d2.y - 0.4) < 1e-6, `from the first stair, the second: ${d2?.y}`);
  assert.ok(Math.abs(c.down(2.9, 0.34, 0, 0.39).y - 0.2) < 1e-6, 'from inside a stair taller than a step, a ray finds only what is below it');
    assert.ok(Math.abs(c.down(0, 3, -3.9, 2, { mask: ALL }).y - 2.5) < 1e-6, 'with every set: the top of the wall');
  assert.equal(c.down(0, 3, -3.9, 2), null, 'but a wall is not to be stood on');
  assert.equal(c.down(-3, 0.34, 0, 0.39), null, 'from knee height inside the ledge, nothing below to stand on');
  // the wall at z -3.8 .. -4: a body standing 0.1 m from its face is pushed 0.1 m back out, along +z
  const o = c.capsule([0, 0.12, -3.7], 0.2, 1.5, { stepBelow: 0.34, ignoreBelow: 0.06 });
  assert.ok(Math.abs(o.z - 0.1) < 1e-6 && Math.abs(o.x) < 1e-6 && o.name === 'wall' && o.depth > 0.099, JSON.stringify(o));
  // a body at the foot of the first stair (20 cm) is not pushed: the stair is a step
  const s = c.capsule([1.9, 0.12, 0], 0.2, 1.5, { stepBelow: 0.34, ignoreBelow: 0.06 });
  assert.equal(s.depth, 0, `a step is not a wall (${JSON.stringify(s)})`);
  // the ledge is steppable but 50 cm high: above the step limit, so it pushes like a wall
  const l = c.capsule([-2.4, 0.12, 0], 0.2, 1.5, { stepBelow: 0.34, ignoreBelow: 0.06 });
  assert.ok(Math.abs(l.x - 0.1) < 1e-6 && l.name === 'ledge', JSON.stringify(l));
  // the twig is rays-only: no push from it even with the body right through it
  assert.equal(c.capsule([0, 0.12, 1.01], 0.2, 1.5).depth, 0);
  assert.ok(c.raycast([0, 1.01, 3], [0, 0, -1], 5, RAY).name === 'post', 'a ray along the twig hits the post first');
  assert.equal(c.raycast([0, 1.01, 0.5], [0, 0, 1], 5, RAY).name, 'twig');
  assert.equal(c.raycast([0, 1.01, 0.5], [0, 0, 1], 5, SOLID).name, 'post', 'solid-only rays pass the twig');
});

test('a ball is pushed out along the line to the closest point; nearest agrees with every triangle', () => {
  const c = testScene();
  const o = c.sphere([0, 2.55, -3.9], 0.1);                            // its bottom 5 cm into the top of the wall
  assert.ok(Math.abs(o.y - 0.05) < 1e-6 && Math.abs(o.ny - 1) < 1e-9 && o.name === 'wall', JSON.stringify(o));
  const through = c.sphere([0, 2.45, -3.9], 0.1, { from: [0, 2.7, -3.9] });     // the centre came down through the top: back up
  assert.ok(Math.abs(through.y - 0.15) < 1e-6 && through.ny > 0.999, JSON.stringify(through));
  const beside = c.sphere([0.5, 2.45, -3.72], 0.1, { from: [0.5, 2.7, -3.72] }); // down past the top's plane, but beside the wall: pushed sideways
  assert.ok(Math.abs(beside.z - 0.02) < 1e-6 && Math.abs(beside.y) < 1e-6, JSON.stringify(beside));
  const e = c.sphere([3.05, 0.5, 0], 0.1);                             // beside the top stair's edge, overlapping its corner region
  assert.ok(e.depth > 0 && e.count > 0, JSON.stringify(e));
  assert.equal(c.sphere([0, 5, 0], 0.3).count, 0);
  // nearest against every triangle of the scene
  const all = c.triangles(), r = rng(5), q = new Float64Array(3);
  for (let i = 0; i < 300; i++) {
    const p = [(r() - 0.5) * 10, r() * 3, (r() - 0.5) * 10];
    let best = Infinity; for (let k = 0; k < all.count; k++) { closestOnTri(all.positions, k, p[0], p[1], p[2], q); best = Math.min(best, Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])); }
    const n = c.nearest(p);
    assert.ok(Math.abs(n.distance - best) < 1e-6, `point ${i}: ${n.distance} vs ${best}`);
  }
  assert.equal(c.nearest([0, 50, 0], 1), null, 'nothing within a metre up in the sky');
  const box = c.triangles({ mask: STEP, box: [[1.9, 0, -0.5], [2.5, 1, 0.5]] });
  assert.ok(box.count > 0 && box.count < all.count && box.indices.length === box.count * 3);
});

test('built by the worker protocol (a stand-in Worker running the worker module), the same answers as inline', async () => {
  const T = soup(3000, 9);
  // a fake module worker: the worker file sets self.onmessage; messages go both ways in a later tick, like a real one
  const scope = globalThis.self = { postMessage: null };
  await import('../../src/collide/worker.js');
  class FakeWorker {
    constructor() { scope.postMessage = data => setTimeout(() => this.onmessage?.({ data })); this.terminated = false; }
    postMessage(data) { setTimeout(() => scope.onmessage({ data })); }
    terminate() { this.terminated = true; }
  }
  const viaWorker = createCollider(), inline = createCollider();
  viaWorker.add('soup', T); inline.add('soup', T);
  let made = null;
  const st = await viaWorker.build({ worker: () => (made = new FakeWorker()) });
  inline.buildNow();
  assert.ok(st.worker && made.terminated && viaWorker.ready, 'built by the worker');
  const r = rng(4), a = {}, b = {};
  for (let i = 0; i < 500; i++) {
    const o = [(r() - 0.5) * 12, r() * 3, (r() - 0.5) * 12], d = [r() - 0.5, r() - 0.5, r() - 0.5], l = Math.hypot(...d);
    const ha = viaWorker.ray(...o, d[0] / l, d[1] / l, d[2] / l, 20, ALL, a), hb = inline.ray(...o, d[0] / l, d[1] / l, d[2] / l, 20, ALL, b);
    assert.equal(ha, hb); if (ha) assert.equal(a.t, b.t);
  }
  // a worker that fails falls back to sorting here
  const bad = createCollider(); bad.add('soup', T);
  const s2 = await bad.build({ worker: () => { const w = new FakeWorker(); w.postMessage = () => setTimeout(() => w.onerror({ message: 'no' })); return w; } });
  assert.ok(!s2.worker && s2.workerError && bad.ready);
  delete globalThis.self;
});

test('a million triangles build in reasonable time (the machine is shared: a generous bound)', () => {
  // a garden-like soup: small triangles in clumps (stones, trunks), no big ones
  const n = 1_000_000, r0 = rng(21), T = new Float32Array(n * 9);
  for (let i = 0; i < n;) {
    const cx = (r0() - 0.5) * 30, cz = (r0() - 0.5) * 30, R = 0.1 + r0() * 0.9, m = Math.min(n - i, 500 + (r0() * 20000 | 0));
    for (let k = 0; k < m; k++, i++) { const a = r0() * 6.283, b = Math.acos(2 * r0() - 1), x = cx + R * Math.sin(b) * Math.cos(a), y = R * Math.cos(b) + R, z = cz + R * Math.sin(b) * Math.sin(a), e = 2.5 * R / Math.sqrt(m);
      T.set([x, y, z, x + e, y, z, x, y + e, z + e * 0.3], 9 * i); }
  }
  const c = createCollider(); c.add('soup', T);
  const st = c.buildNow();
  const r = rng(8), h = {}; let rays = 0; const t0 = performance.now();
  for (let i = 0; i < 20000; i++) { const o = [(r() - 0.5) * 30, 1.6, (r() - 0.5) * 30], d = [r() - 0.5, r() - 0.7, r() - 0.5], l = Math.hypot(...d); c.ray(...o, d[0] / l, d[1] / l, d[2] / l, 15, ALL, h); rays++; }
  const us = (performance.now() - t0) / rays * 1000;
  console.log(`    1M triangles: built in ${st.buildMs.toFixed(0)} ms (${st.nodes} nodes, depth ${st.depth}); a ray up to 15 m ${us.toFixed(2)} µs`);
  assert.ok(st.buildMs < 8000, `built in ${st.buildMs} ms`);
});

test('addObject: an instanced mesh counts every instance where its matrix puts it', async () => {
  const THREE = await import('three');
  const box = new THREE.BoxGeometry(1, 1, 1), mesh = new THREE.InstancedMesh(box, new THREE.MeshBasicMaterial(), 2);
  mesh.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 0, 0)); mesh.setMatrixAt(1, new THREE.Matrix4().makeTranslation(5, 0, 0));
  const c = createCollider(); const n = c.addObject(mesh, 'boxes'); c.build();
  assert.equal(n, 24, 'two boxes of twelve triangles');
  const hit = c.raycast([5, 5, 0], [0, -1, 0], 100);
  assert.ok(hit && Math.abs(hit.t - 4.5) < 1e-5 && hit.name === 'boxes', `the second box's top at y 0.5: ${JSON.stringify(hit)}`);
});
