// sdf: signed-distance volumes and daedala/solvers/sdf.
// - A sphere's volume holds |p| - r everywhere (inside too), its inside measures 4/3 pi r^3; a box's holds the box formula.
// - A height field: distance to a sloping ground, negative below it; a vertical cliff measured across, not down.
// - Several inputs give their union; an open mesh takes its side from its winding.
// - The page's sampler interpolates between cells, reads far outside the box as far away, and its normals point out; its
//   TSL lookups give the CPU's numbers on the GPU.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook, getGpu, closeGpu } from '../../src/index.js';
import { createSdf, fromField } from '../../src/solvers/sdf.js';
import { rejectsWith, tempDir } from './helpers.js';
import { Fn, instancedArray, instanceIndex, vec4 } from 'three/tsl';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

const run = async build => (await cook(graph('t', build), { cacheDir: tempDir() })).values;
const cells = (f, fn) => { const [nx, ny, nz] = f.dims, d = f.layer('sdf'); for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) fn(f.origin[0] + (i + 0.5) * f.dx, f.origin[1] + (j + 0.5) * f.dx, f.origin[2] + (k + 0.5) * f.dx, d[i + nx * (j + ny * k)]); };

test('a sphere: |p| - r in every cell, negative inside, its inside the sphere\'s volume', async () => {
  const v = await run(g => g.sdf('d', g.sphere('ball', { radius: 1, rows: 64, cols: 128 }), { dx: 0.1, box: [[-1.6, -1.6, -1.6], [1.6, 1.6, 1.6]] }));
  const f = v.get('d').fields.get('sdf');
  assert.deepEqual(f.dims, [32, 32, 32]);
  let worst = 0; cells(f, (x, y, z, d) => { worst = Math.max(worst, Math.abs(d - (Math.hypot(x, y, z) - 1))); });
  // (the mesh is a polygon, up to r (1 - cos(pi / 64)) = 0.0012 off the sphere; deep inside, near its centre where every
  // direction is about as near, the nearest triangle carried in by the sweeps can be a neighbour of the true one: a tenth of a cell)
  assert.ok(worst < 0.01, `worst error ${worst} m`);
  const det = v.get('d').detail.sdf;
  assert.ok(Math.abs(det.insideVolume / (4 / 3 * Math.PI) - 1) < 0.03, `inside volume ${det.insideVolume}`);
  assert.ok(det.nearest < -0.9 && det.farthest > 1.6, `${det.nearest} .. ${det.farthest}`);
});

test('a box: the box formula, inside and out; no sweeps still measures every cell', async () => {
  for (const sweeps of [1, 0]) {
    const v = await run(g => g.sdf('d', g.box('b', { size: [2, 1, 3] }), { dx: 0.125, padding: 1, sweeps }));
    const f = v.get('d').fields.get('sdf');
    const exact = (x, y, z) => { const q = [Math.abs(x) - 1, Math.abs(y) - 0.5, Math.abs(z) - 1.5]; return Math.hypot(...q.map(a => Math.max(a, 0))) + Math.min(Math.max(...q), 0); };
    let worst = 0; cells(f, (x, y, z, d) => { worst = Math.max(worst, Math.abs(d - exact(x, y, z))); });
    assert.ok(worst < 1e-5, `sweeps ${sweeps}: worst error ${worst}`);
  }
});

test('a height field: distance to a sloping ground, negative below; a cliff measured across', async () => {
  const v = await run(g => {
    const slope = g.heightfield('slope', { size: [8, 8], dx: 0.1, layers: { height: '0.5 * x' } });
    // (the box keeps to where the nearest ground lies within it or a band round it: the sweeps only carry triangles cells reached)
    g.sdf('d', slope, { dx: 0.25, box: [[-2, -1.5, -2], [2, 1.5, 2]] });
    // a step 4 m high at x = 0 (a wall over a tenth of a metre)
    const cliff = g.heightfield('cliff', { size: [8, 8], dx: 0.1, layers: { height: '4 * clamp((x + 0.05) / 0.1, 0, 1) - 2' } });
    g.sdf('w', cliff, { dx: 0.1, box: [[-2, -3, -2], [2, 3, 2]] });
  });
  const f = v.get('d').fields.get('sdf');
  let worst = 0; cells(f, (x, y, z, d) => { worst = Math.max(worst, Math.abs(d - (y - 0.5 * x) / Math.hypot(1, 0.5))); });
  assert.ok(worst < 0.01, `slope: worst error ${worst}`);
  const w = createSdf({ ...v.get('w').fields.get('sdf'), data: v.get('w').fields.get('sdf').layer('sdf') });
  // beside the wall's foot, a metre out from its face and a metre up: about a metre from the face, not 1 m above the floor
  assert.ok(Math.abs(w.distanceAt(-1.05, -1, 0) - 1) < 0.08, `off the face ${w.distanceAt(-1.05, -1, 0)}`);
  assert.ok(w.distanceAt(1, 0, 0) < -0.9, 'inside the step');
});

test('several inputs make their union; an open mesh takes its side from its winding', async () => {
  const v = await run(g => {
    const a = g.sphere('a', { radius: 0.5, center: [-0.6, 0, 0], rows: 32, cols: 64 }), b = g.sphere('b', { radius: 0.5, center: [0.6, 0, 0], rows: 32, cols: 64 });
    g.sdf('u', [a, b], { dx: 0.05, box: [[-1.4, -0.8, -0.8], [1.4, 0.8, 0.8]] });
    const sheet = g.grid('sheet', { size: [2, 2], rows: 4, cols: 4 });
    g.sdf('open', sheet, { dx: 0.1, box: [[-0.8, -0.5, -0.8], [0.8, 0.5, 0.8]], sign: 'normals' });
  });
  const u = fromField(v.get('u').fields.get('sdf'));
  // (away from the spheres' centres and the plane between them, where the distance has a crease trilinear rounds off)
  for (const [x, y, z] of [[-0.6, 0.3, 0], [0.6, 0.1, 0.32], [-0.2, 0.55, 0.1], [0.25, 0.6, 0.3], [1.2, 0, 0.3]]) {
    const exact = Math.min(Math.hypot(x + 0.6, y, z), Math.hypot(x - 0.6, y, z)) - 0.5;
    assert.ok(Math.abs(u.distanceAt(x, y, z) - exact) < 0.01, `(${x}, ${y}, ${z}): ${u.distanceAt(x, y, z)} vs ${exact}`);
  }
  const o = fromField(v.get('open').fields.get('sdf'));
  assert.ok(Math.abs(o.distanceAt(0.1, 0.3, 0.1) - 0.3) < 0.01 && Math.abs(o.distanceAt(0.1, -0.25, -0.2) + 0.25) < 0.01, `${o.distanceAt(0.1, 0.3, 0.1)}, ${o.distanceAt(0.1, -0.25, -0.2)}`);
});

test('the sampler: interpolates, reads far outside as far away, normals point out of the solid', () => {
  // a field holding exactly x + 2y - z: trilinear reproduces it inside the box
  const dims = [6, 5, 4], origin = [-1, 0, 2], dx = 0.5, data = new Float32Array(6 * 5 * 4);
  for (let k = 0; k < 4; k++) for (let j = 0; j < 5; j++) for (let i = 0; i < 6; i++) data[i + 6 * (j + 5 * k)] = (origin[0] + (i + 0.5) * dx) + 2 * (origin[1] + (j + 0.5) * dx) - (origin[2] + (k + 0.5) * dx);
  const s = createSdf({ data, dims, origin, dx });
  for (const [x, y, z] of [[0.1, 1.3, 2.9], [1.6, 2.2, 3.6], [-0.7, 0.3, 2.3]]) assert.ok(Math.abs(s.distanceAt(x, y, z) - (x + 2 * y - z)) < 1e-5, `${x}, ${y}, ${z}`);
  // outside: the clamped value plus the distance out
  const edge = s.distanceAt(2, 1, 3), far = s.distanceAt(12, 1, 3);
  assert.ok(Math.abs(far - edge - 10) < 1e-5);
  const n = s.normalAt(0.5, 1, 3), L = Math.hypot(1, 2, 1);
  for (const [c, e] of [[0, 1 / L], [1, 2 / L], [2, -1 / L]]) assert.ok(Math.abs(n[c] - e) < 1e-4, `normal ${n}`);
  assert.throws(() => createSdf({ data: new Float32Array(3), dims, origin, dx }));
});

test('mistakes: an input with nothing to measure, a box too big', async () => {
  await rejectsWith('bad_input', () => run(g => g.sdf('d', g.points('p', { positions: [[0, 0, 0]] }), {})));
  await rejectsWith('too_big', () => run(g => g.sdf('d', g.box('b', {}), { dx: 0.001 })));
  await rejectsWith('setting_type', () => run(g => g.sdf('d', g.box('b', {}), { box: [[1, 1, 1], [0, 2, 2]] })));
});

gpuTest('the TSL lookups give the CPU\'s distances and normals on the GPU', async () => {
  const v = await run(g => g.sdf('d', g.sphere('ball', { radius: 0.8, rows: 24, cols: 48 }), { dx: 0.1, padding: 0.4 }));
  const s = fromField(v.get('d').fields.get('sdf'));
  const pts = Array.from({ length: 256 }, (_, i) => [Math.sin(i * 1.7) * 1.6, Math.cos(i * 0.9) * 1.6, Math.sin(i * 0.37 + 1) * 1.6]);
  const at = instancedArray(Float32Array.from(pts.flatMap(p => [...p, 0])), 'vec4'), out = instancedArray(256, 'vec4');
  const pass = Fn(() => { const p = at.element(instanceIndex).xyz; out.element(instanceIndex).assign(vec4(s.tsl.normal(p), s.tsl.distance(p))); })().compute(256);
  gpu.renderer.compute(pass);
  const r = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
  pts.forEach((p, i) => {
    assert.ok(Math.abs(r[i * 4 + 3] - s.distanceAt(...p)) < 1e-4, `distance at ${p}: ${r[i * 4 + 3]} vs ${s.distanceAt(...p)}`);
    const n = s.normalAt(...p); for (let c = 0; c < 3; c++) assert.ok(Math.abs(r[i * 4 + c] - n[c]) < 2e-3, `normal at ${p}`);
  });
});

test('a solid standing on another stays solid inside, however near the other\'s surface (the union by least distance)', async () => {
  const v = await run(g => {
    const ground = g.heightfield('ground', { size: [6, 6], dx: 0.1, layers: { height: 0 } });
    const rock = g.sphere('rock', { radius: 1.5, center: [0, 0.3, 0], rows: 32, cols: 64 });
    g.sdf('d', [ground, rock], { dx: 0.1, box: [[-2.5, -1, -2.5], [2.5, 2.5, 2.5]], sign: ['height', 'parity'] });
  });
  const s = fromField(v.get('d').fields.get('sdf'));
  // just above the ground inside the rock: the ground is 0.2 m below, but the point is 1.4 m inside the rock
  assert.ok(s.distanceAt(0.05, 0.25, 0.05) < -1.2, `inside the rock: ${s.distanceAt(0.05, 0.25, 0.05)}`);
  assert.ok(Math.abs(s.distanceAt(2, 1, 2) - Math.min(1, Math.hypot(2, 0.7, 2) - 1.5)) < 0.02, `outside both: ${s.distanceAt(2, 1, 2)}`);
});

test("sign 'normals': past an open mesh's border is outside, not behind it (above a cliff face's top edge is water)", async () => {
  // a sheet facing up (y), 2 m square: under it is inside; under the plane but beyond its edge is not
  const v = await run(g => g.sdf('d', g.grid('sheet', { size: [2, 2], rows: 4, cols: 4 }), { dx: 0.1, box: [[-1.8, -1, -1.8], [1.8, 0.5, 1.8]], sign: 'normals', normalsBand: 0.8 }));
  const o = fromField(v.get('d').fields.get('sdf'));
  assert.ok(o.distanceAt(0.2, -0.3, 0.1) < -0.25, `under the sheet: ${o.distanceAt(0.2, -0.3, 0.1)}`);
  for (const [x, y, z] of [[1.35, -0.2, 0.1], [-1.4, -0.3, -0.2], [0.3, -0.25, 1.45], [1.35, -0.25, 1.35]]) {
    const d = o.distanceAt(x, y, z), exact = Math.hypot(Math.max(0, Math.abs(x) - 1), y, Math.max(0, Math.abs(z) - 1));
    assert.ok(d > 0 && Math.abs(d - exact) < 0.03, `beyond the edge at (${x}, ${y}, ${z}): ${d.toFixed(3)} (${exact.toFixed(3)} away, outside)`);
  }
});

test("sign 'normals' trusts an open mesh only near it: far behind it is outside", async () => {
  const v = await run(g => g.sdf('d', g.grid('sheet', { size: [2, 2], rows: 4, cols: 4 }), { dx: 0.1, box: [[-0.8, -2, -0.8], [0.8, 0.5, 0.8]], sign: 'normals', normalsBand: 0.5 }));
  const o = fromField(v.get('d').fields.get('sdf'));
  assert.ok(o.distanceAt(0, -0.3, 0) < 0 && o.distanceAt(0, -1.5, 0) > 0, `${o.distanceAt(0, -0.3, 0)}, ${o.distanceAt(0, -1.5, 0)}`);
});
