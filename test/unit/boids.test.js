// boids: the solver's neighbour search and live controls, and the op's checks.
// - The hash sorted every step finds exactly the neighbours a brute-force search finds, however crowded.
// - A species' goal changed while it runs takes it there; a predator set in a slot moves it away.
// - The op refuses unknown species settings, impossible speeds and species that do not exist.
// - A loose column lets a share of its agents off the mill at any moment, about the share asked for.
// - Near lists (levels of detail): each range lists exactly its agents within the radius of the point, up to its max, and flags
//   them; the rest of its slots hold none.
// Each GPU test skips itself when the machine has no WebGPU adapter.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook, getGpu, closeGpu } from '../../src/index.js';
import { createBoids, SPECIES } from '../../src/solvers/boids.js';
import { rejectsWith, tempDir } from './helpers.js';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);
const rnd = i => { const v = Math.sin(i * 12.9898) * 43758.5453; return v - Math.floor(v); };

gpuTest('every neighbour is found, however crowded (the hash is sorted, not sampled)', async () => {
  // 3000 agents, a dense knot of 1000 in a metre and the rest spread over 20 m
  const N = 3000, P = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) { const r = i < 1000 ? 0.5 : 10; for (let c = 0; c < 3; c++) P[i * 3 + c] = (rnd(i * 3 + c) * 2 - 1) * r; }
  const b = createBoids(gpu.renderer, { count: N, species: [{ radius: 1.5, separation: 0, fov: 360 }], positions: P });
  b.step(1e-6);
  const r = await b.readback();
  for (const i of [0, 17, 500, 999, 1000, 2222, 2999]) {
    let n = 0; for (let j = 0; j < N; j++) if (j !== i && Math.hypot(P[i * 3] - P[j * 3], P[i * 3 + 1] - P[j * 3 + 1], P[i * 3 + 2] - P[j * 3 + 2]) < 1.5) n++;
    assert.equal(r.aux[i * 4 + 3], n, `agent ${i}: ${r.aux[i * 4 + 3]} seen, ${n} there`);
  }
});

gpuTest('live controls: a new goal takes the school there; a predator slot moves it off', async () => {
  const N = 200, P = new Float32Array(N * 3); for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) P[i * 3 + c] = (rnd(i * 3 + c) * 2 - 1) * 2;
  const b = createBoids(gpu.renderer, { count: N, species: [{ goal: [0, 0, 0], goalWeight: 1, maxSpeed: 2, cruise: 1.5 }], positions: P });
  const centre = async () => { const r = await b.readback(); const c = [0, 0, 0]; for (let i = 0; i < N; i++) for (let q = 0; q < 3; q++) c[q] += r.pos[i * 4 + q] / N; return c; };
  b.setSpecies(0, { goal: [20, 0, 0] });
  for (let k = 0; k < 600; k++) b.step(1 / 60);
  const c = await centre();
  assert.ok(c[0] > 12, `centre at ${c}`);
  b.setPredator(0, c, 8);
  for (let k = 0; k < 120; k++) b.step(1 / 60);
  const r = await b.readback(); let near = Infinity; for (let i = 0; i < N; i++) near = Math.min(near, Math.hypot(r.pos[i * 4] - c[0], r.pos[i * 4 + 1] - c[1], r.pos[i * 4 + 2] - c[2]));
  assert.ok(near > 2, `nearest to the predator ${near}`);
  assert.throws(() => b.setPredator(9, [0, 0, 0]));
});

test('the op refuses unknown settings, impossible speeds, species that do not exist', async () => {
  const run = build => cook(graph('t', build), { cacheDir: tempDir() });
  const pts = g => g.points('p', { positions: [[0, 0, 0], [1, 0, 0]] });
  await rejectsWith('setting_type', () => run(g => g.boids('b', pts(g), { species: [{ speed: 2 }] })));
  await rejectsWith('setting_type', () => run(g => g.boids('b', pts(g), { species: [{ minSpeed: 3, maxSpeed: 1 }] })));
  await rejectsWith('setting_type', () => run(g => g.boids('b', pts(g), { species: [{ goal: [1, 2] }] })));
  await rejectsWith('setting_range', () => run(g => g.boids('b', g.wrangle('w', pts(g), { writes: { species: 'i32' }, code: ({ n, species }) => { for (let i = 0; i < n; i++) species[i] = 2; } }), {})));
  await rejectsWith('missing_layer', () => run(g => g.boids('b', [pts(g), g.heightfield('h', { size: [2, 2], dx: 1 })], {})));
  assert.ok('vortexWeight' in SPECIES && 'fov' in SPECIES && 'vortexLean' in SPECIES);
  await rejectsWith('setting_type', () => run(g => g.boids('b', pts(g), { species: [{ vortexLean: [1, 2] }] })));
});

gpuTest('a loose column: about the share asked for is off the mill at any moment, and the rest mill', async () => {
  // 400 agents milling round a vertical axis 3 m out; a quarter of them loose. Counted as off: further than 2 m from the ring.
  const N = 400, P = new Float32Array(N * 3); for (let i = 0; i < N; i++) { const a = i * 2.399963, y = (rnd(i) * 2 - 1) * 4; P[i * 3] = Math.cos(a) * 3; P[i * 3 + 1] = y; P[i * 3 + 2] = Math.sin(a) * 3; }
  const sp = { radius: 1.2, separation: 0.4, cohere: 0.1, align: 0.6, cruise: 1, maxSpeed: 1.6, vortex: [0, 0, 0], vortexRadius: 3, vortexSpeed: 1.2, vortexHeight: 4, vortexWeight: 2, vortexSpread: 0.3, wander: 2 };
  const off = async loose => {
    const b = createBoids(gpu.renderer, { count: N, species: [{ ...sp, vortexLoose: loose }], positions: P, seed: 1 });
    let n = 0; for (let k = 0; k < 1800; k++) b.step(1 / 60);
    const r = await b.readback(); for (let i = 0; i < N; i++) if (Math.abs(Math.hypot(r.pos[i * 4], r.pos[i * 4 + 2]) - 3) > 2 || Math.abs(r.pos[i * 4 + 1]) > 6) n++;
    return n / N;
  };
  const tight = await off(0), loose = await off(0.25);
  assert.ok(tight < 0.05, `off the mill with none loose: ${tight}`);
  assert.ok(loose > 0.08 && loose < 0.4, `off the mill with a quarter loose: ${loose}`);
});

gpuTest('near lists: the agents of each range within the radius, up to its max, flagged; nothing else', async () => {
  // 2000 agents on a line from x = 0 to 100 (one every 5 cm); two ranges, the first half and the second
  const N = 2000, P = new Float32Array(N * 3); for (let i = 0; i < N; i++) P[i * 3] = i * 0.05;
  const b = createBoids(gpu.renderer, { count: N, species: [{}], positions: P });
  const nl = b.near([{ start: 0, end: 1000, max: 64, radius: 1.0 }, { start: 1000, end: 2000, max: 16, radius: 2.0 }]);
  for (const [x, want0, want1] of [[25, 39, 0], [50, 19, 16], [80, 0, 16], [200, 0, 0]]) {
    nl.update([x, 0, 0]);
    const { ids, flags } = await nl.readback();
    const l0 = Array.from(ids.slice(0, 64)).filter(i => i >= 0), l1 = Array.from(ids.slice(64, 80)).filter(i => i >= 0);
    // (the first range: every agent within a metre of x, there being fewer than its max; the second: its max of those within 2 m)
    assert.equal(l0.length, want0, `at ${x}: first range ${l0.length}`);
    assert.equal(l1.length, want1, `at ${x}: second range ${l1.length}`);
    for (const i of l0) assert.ok(i < 1000 && Math.abs(P[i * 3] - x) < 1.0);
    for (const i of l1) assert.ok(i >= 1000 && Math.abs(P[i * 3] - x) < 2.0);
    assert.equal(new Set(l0).size, l0.length);
    const flagged = Array.from(flags).map((f, i) => (f ? i : -1)).filter(i => i >= 0).sort((a, b) => a - b);
    assert.deepEqual(flagged, [...l0, ...l1].sort((a, b) => a - b));
  }
});

gpuTest('view lists: each range lists exactly its agents inside the camera\'s view and nearer than its far, less the skipped; the indirect counts agree', async () => {
  const THREE = await import('three/webgpu');
  // 3000 agents scattered in a 60 m cube round the origin; three ranges
  const N = 3000, P = new Float32Array(N * 3); for (let i = 0; i < N * 3; i++) P[i] = (rnd(i + 7) - 0.5) * 60;
  const b = createBoids(gpu.renderer, { count: N, species: [{}], positions: P });
  const groups = [{ start: 0, end: 1000, far: 1e9, margin: 0, indexCount: 36 }, { start: 1000, end: 2000, far: 18, margin: 0.5, indexCount: 72 }, { start: 2000, end: 3000, far: 25, margin: 0, indexCount: 12 }];
  const nl = b.near([{ start: 2000, end: 3000, max: 40, radius: 12 }]);
  // (the last range's settings given afterwards, as a page does once it has made the body it draws)
  const vl = b.view(groups.map((g, k) => (k === 2 ? { start: g.start, end: g.end } : g)), { skip: nl.flags });
  vl.lists[2].set({ far: 25, margin: 0, indexCount: 12 });
  for (const [eye, look] of [[[0, 0, 0], [10, 2, 3]], [[-25, 5, 10], [0, 0, 0]], [[0, 40, 0], [0, 0, 0.01]]]) {
    const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 500); cam.position.set(...eye); cam.lookAt(...look); cam.updateMatrixWorld();
    nl.update(eye); vl.update(cam);
    const ids = await vl.readback(), counts = await vl.counts(), { flags } = await nl.readback();
    const F = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    let off = 0;
    groups.forEach((g, k) => {
      const want = [];
      for (let i = g.start; i < g.end; i++) {
        const p = new THREE.Vector3(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
        if (F.planes.every(pl => pl.distanceToPoint(p) > -g.margin) && p.distanceTo(cam.position) < g.far && !flags[i]) want.push(i);
      }
      const got = Array.from(ids.slice(off, off + counts[k])).sort((a, c) => a - c);
      assert.deepEqual(got, want, `view from ${eye}: range ${k} lists ${got.length}, wanted ${want.length}`);
      off += g.end - g.start;
    });
    const raw = new Uint32Array(await gpu.renderer.getArrayBufferAsync(vl.args));
    groups.forEach((g, k) => { assert.equal(raw[k * 5], g.indexCount, 'index count kept'); assert.equal(raw[k * 5 + 1], counts[k]); });
  }
});

gpuTest('goalRamp: a fish holding a spot a few tens of centimetres off keeps to it; with the default ramp it drifts about', async () => {
  const N = 2, P = new Float32Array([0, 0, 0, 0.05, 0, 0]);
  const run = async ramp => {
    const b = createBoids(gpu.renderer, { count: N, species: [{ goal: [0.3, 0.1, 0], goalWeight: 1.6, goalRadius: 0.03, maxSpeed: 0.45, minSpeed: 0.02, cruise: 0.1, wander: 0.2, separation: 0.05, radius: 0.5, ...(ramp ? { goalRamp: ramp } : {}) }], positions: P, seed: 4 });
    let worst = 0;
    for (let k = 0; k < 600; k++) { b.step(1 / 60); if (k > 240 && k % 30 === 0) { const r = await b.readback(); for (let i = 0; i < N; i++) worst = Math.max(worst, Math.hypot(r.pos[i * 4] - 0.3, r.pos[i * 4 + 1] - 0.1, r.pos[i * 4 + 2])); } }
    return worst;
  };
  const held = await run(0.1), loose = await run(0);
  assert.ok(held < 0.12 && loose > 1.5 * held, `held within ${held}, default ramp ${loose}`);
});
