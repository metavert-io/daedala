// The liquid op and solver: settings, obstacles, fills, the free list, the pressure solve, sampling, and the push of still
// water on held bodies (Archimedes).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook, getGpu } from '../../src/index.js';
import { rejectsWith, tempDir } from './helpers.js';

let gpuReason = null;
try { await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const run = (build, targets) => cook(graph('t', build), { cacheDir: tempDir(), ...(targets ? { targets } : {}) });
const box = { min: [0, 0, 0], max: [0.6, 0.6, 0.4], dx: 0.05 };

test('liquid checks its settings', { skip: gpuReason ?? false }, async () => {
  await rejectsWith('missing_setting', () => graph('t', g => g.liquid('l', [], { min: [0, 0, 0] })));
  await rejectsWith('setting_type', () => graph('t', g => g.liquid('l', [], { ...box, fills: [{ min: [0, 0, 0] }] })));
  await rejectsWith('setting_type', () => graph('t', g => g.liquid('l', [], { ...box, fills: [{ min: [0, 0, 0], max: [1, 1, 1], centre: [0, 0, 0] }] })));
  await rejectsWith('setting_type', () => graph('t', g => g.liquid('l', [], { ...box, jets: [{ at: [0, 0, 0], velocity: [0, 0, 0], radius: 0.1 }] })));
  await rejectsWith('setting_type', () => graph('t', g => g.liquid('l', [], { ...box, sides: { top: 'open' } })));
  await rejectsWith('setting_range', () => run(g => g.liquid('l', [], { min: [0, 0, 0], max: [0.05, 1, 1], dx: 0.05, seconds: 0 })));
  await rejectsWith('setting_range', () => run(g => g.liquid('l', [], { ...box, seconds: 0, particles: 100, fills: [{ min: [0, 0, 0], max: [0.6, 0.3, 0.4] }] })));
});

test('a fill makes eight particles per cell, and the output carries them, the field and the detail', { skip: gpuReason ?? false }, async () => {
  const { values } = await run(g => g.liquid('l', [], { ...box, seconds: 0.2, fills: [{ min: [0, 0, 0], max: [0.6, 0.2, 0.4] }] }));
  const out = values.get('l'), d = out.detail.liquid;
  assert.equal(d.particles, 12 * 4 * 8 * 8, 'a 12 x 4 x 8 cell block, 8 particles each');
  assert.equal(out.pointCount, d.particles);
  assert.ok(Math.abs(d.volume - 0.6 * 0.2 * 0.4) < 1e-9);
  const f = out.fields.get('liquid');
  for (const layer of ['density', 'pressure', 'vx', 'vy', 'vz', 'type']) assert.ok(f.layers.has(layer), layer);
  assert.ok(f.layer('pressure').some(p => p > 500), 'pressure at the bottom of 20 cm of water is about 1.7 kPa');
  assert.ok(d.pressure.iterations >= 1 && d.pressure.reduction < 1e-3, `the solve converged: ${JSON.stringify(d.pressure)}`);
});

test('obstacles: water fills round a solid block from a closed mesh and never enters it', { skip: gpuReason ?? false }, async () => {
  const { values } = await run(g => g.liquid('l', [g.box('fill', { size: [0.6, 0.3, 0.4], center: [0.3, 0.15, 0.2] }), g.box('rock', { size: [0.2, 0.6, 0.2], center: [0.3, 0.3, 0.2] })], { ...box, seconds: 0.3 }));
  const out = values.get('l'), P = out.P;
  let inside = 0;
  for (let i = 0; i < out.pointCount; i++) if (Math.abs(P[i * 3] - 0.3) < 0.09 && Math.abs(P[i * 3 + 2] - 0.2) < 0.09 && P[i * 3 + 1] < 0.55) inside++;
  assert.equal(inside, 0, 'no particle inside the block');
  assert.ok(out.pointCount > 0.8 * (0.6 * 0.3 * 0.4 - 0.2 * 0.3 * 0.2) / (0.05 ** 3 / 8), `the rest is filled: ${out.pointCount}`);
});

test('multigrid alone also keeps still water still; open sides let water go and the free list takes its slots back', { skip: gpuReason ?? false }, async () => {
  const { values } = await run(g => {
    g.liquid('mg', [], { ...box, seconds: 0.5, pressure: 'multigrid', cycles: 3, fills: [{ min: [0, 0, 0], max: [0.6, 0.3, 0.4] }], track: true });
    g.liquid('spill', [], { ...box, seconds: 0.8, sides: { x1: 'open' }, fills: [{ min: [0, 0, 0], max: [0.6, 0.3, 0.4] }] });
  }, ['mg', 'spill']);
  const mg = values.get('mg').detail.liquid;
  assert.ok(mg.series[mg.series.length - 1].fastest < 0.05, `still: ${mg.series[mg.series.length - 1].fastest}`);
  const sp = values.get('spill').detail.liquid;
  assert.ok(sp.left > 100, `water left through the open side: ${sp.left}`);
  assert.equal(sp.particles + sp.left, 12 * 6 * 8 * 8, 'every particle is either still in the box or counted as gone');
});

test('the velocity and density nodes agree with the grid read back', { skip: gpuReason ?? false }, async () => {
  const { createLiquid } = await import('../../src/solvers/liquid.js');
  const { Fn, instancedArray, instanceIndex, vec4 } = await import('three/tsl');
  const gpu = await getGpu(), dx = 0.05, origin = [-1, 0.5, 2];
  const sim = createLiquid(gpu.renderer, { nx: 16, ny: 12, nz: 10, dx, origin, particles: 40000 });
  sim.fill({ min: [-1, 0.5, 2], max: [-0.5, 0.9, 2.5], velocity: [1, 0, 0.5] });
  for (let k = 0; k < 6; k++) sim.step(1 / 60, 2);
  const pts = [[-0.8, 0.6, 2.1], [-0.6, 0.7, 2.3], [-0.4, 0.55, 2.4]];
  const at = instancedArray(Float32Array.from(pts.flatMap(p => [...p, 0])), 'vec4').toReadOnly(), out = instancedArray(pts.length, 'vec4');
  gpu.renderer.compute(Fn(() => { const p = at.element(instanceIndex).xyz; out.element(instanceIndex).assign(vec4(sim.velocityNode(p), sim.densityNode(p))); })().compute(pts.length));
  const got = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value)), g = await sim.readGrid();
  const { FD, FO } = sim.faceLayout;
  const tri = (get, A, B, C, x, y, z) => { const cl = (q, n) => Math.min(Math.max(q, 0), n - 1.000001), X = cl(x, A), Y = cl(y, B), Z = cl(z, C), i = Math.floor(X), j = Math.floor(Y), k = Math.floor(Z), fx = X - i, fy = Y - j, fz = Z - k; const v = (a, b, c) => get(Math.min(i + a, A - 1), Math.min(j + b, B - 1), Math.min(k + c, C - 1)); const l = (b, c) => v(0, b, c) * (1 - fx) + v(1, b, c) * fx; return (l(0, 0) * (1 - fy) + l(1, 0) * fy) * (1 - fz) + (l(0, 1) * (1 - fy) + l(1, 1) * fy) * fz; };
  pts.forEach((p, q) => {
    const c = p.map((v, a) => (v - origin[a]) / dx);
    const off = [[0, 0.5, 0.5], [0.5, 0, 0.5], [0.5, 0.5, 0]];
    for (let a = 0; a < 3; a++) {
      const v = tri((i, j, k) => g.faces[(FO[a] + i + FD[a][0] * (j + FD[a][1] * k)) * 4], ...FD[a], c[0] - off[a][0], c[1] - off[a][1], c[2] - off[a][2]);
      assert.ok(Math.abs(v - got[q * 4 + a]) < 1e-4, `point ${q} component ${a}: CPU ${v} GPU ${got[q * 4 + a]}`);
    }
    const d = tri((i, j, k) => g.info[(i + 16 * (j + 12 * k)) * 4], 16, 12, 10, c[0] - 0.5, c[1] - 0.5, c[2] - 0.5);
    assert.ok(Math.abs(d - got[q * 4 + 3]) < 1e-4, `density at point ${q}: CPU ${d} GPU ${got[q * 4 + 3]}`);
  });
});

test('still water pushes up on a held body with the weight of the water it displaces (Archimedes)', { skip: gpuReason ?? false }, async () => {
  const { createLiquid } = await import('../../src/solvers/liquid.js');
  const gpu = await getGpu(), dx = 0.04;
  const sim = createLiquid(gpu.renderer, { nx: 30, ny: 20, nz: 30, dx, particles: 300000, maxBodies: 2 });
  // a box 0.32 x 0.2 x 0.32 with its bottom 0.1 under the surface (0.5), and a sphere of radius 0.1 wholly under
  const bodies = [{ position: [0.4, 0.5, 0.6], halfExtents: [0.16, 0.1, 0.16] }, { position: [0.85, 0.25, 0.6], radius: 0.1 }];
  sim.setBodies(bodies);
  sim.fill({ min: [0, 0, 0], max: [1.2, 0.5, 1.2] });
  for (let k = 0; k < 40; k++) sim.step(1 / 60, 2);
  const f = await sim.readBodyForces();
  const boxV = 0.32 * 0.1 * 0.32, ballV = (4 / 3) * Math.PI * 0.1 ** 3;
  // (the fill leaves out what the bodies occupy, so the surface stays at 0.5)
  const expBox = 1000 * 9.81 * 0.32 * 0.32 * 0.1, expBall = 1000 * 9.81 * ballV;
  assert.ok(Math.abs(f[0].force[1] - expBox) / expBox < 0.05, `box: ${f[0].force[1].toFixed(1)} N, Archimedes ${expBox.toFixed(1)} N`);
  assert.ok(Math.abs(f[1].force[1] - expBall) / expBall < 0.06, `sphere: ${f[1].force[1].toFixed(1)} N, Archimedes ${expBall.toFixed(1)} N`);
  for (const b of f) { assert.ok(Math.abs(b.force[0]) < 0.05 * Math.abs(b.force[1]) && Math.abs(b.force[2]) < 0.05 * Math.abs(b.force[1]), `sideways ${b.force}`); }
});

test('whitewater: a dam break makes spray above the water, foam on it and bubbles in it; bubbles rise at their terminal speed', { skip: gpuReason ?? false }, async () => {
  const { values } = await run(g => g.liquid('l', [], { min: [0, 0, 0], max: [1.6, 1.2, 0.4], dx: 0.025, seconds: 1.2, fps: 30, fills: [{ min: [0, 0, 0], max: [0.4, 0.6, 0.4] }], whitewater: true }));
  const out = values.get('l'), d = out.detail.liquid, f = out.fields.get('liquid'), tag = out.points.data('whitewater'), P = out.P;
  assert.ok(d.whitewater.spray > 100 && d.whitewater.foam > 20 && d.whitewater.bubbles > 100, JSON.stringify(d.whitewater));
  // where each kind is: the liquid's density round it (trilinear between cell centres)
  const [NX, NY, NZ] = f.dims, den = f.layer('density');
  const at = (x, y, z) => { const q = [x, y, z].map((v, c) => Math.min(Math.max(v / 0.025 - 0.5, 0), [NX, NY, NZ][c] - 1.001)), b = q.map(Math.floor), t = q.map((v, c) => v - b[c]); let s = 0; for (const a of [0, 1]) for (const bb of [0, 1]) for (const c of [0, 1]) s += den[b[0] + a + NX * (b[1] + bb + NY * (b[2] + c))] * (a ? t[0] : 1 - t[0]) * (bb ? t[1] : 1 - t[1]) * (c ? t[2] : 1 - t[2]); return s; };
  // (each was sorted by the water where it was at the start of its last step, so judge by majority)
  const inAir = [0, 0, 0, 0], n = [0, 0, 0, 0];
  for (let i = 0; i < out.pointCount; i++) { const k = tag[i]; if (!k) continue; inAir[k] += at(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]) < 0.5 ? 1 : 0; n[k]++; }
  assert.ok(inAir[1] / n[1] > 0.7, `spray in the air: ${inAir[1]} of ${n[1]}`);
  assert.ok(inAir[3] / n[3] < 0.3, `bubbles in the water: ${n[3] - inAir[3]} of ${n[3]}`);
  // bubbles let go in still water rise at buoyancy / drag (3 / 10 = 0.3 m/s)
  const { createLiquid } = await import('../../src/solvers/liquid.js');
  const { createWhitewater } = await import('../../src/solvers/liquid-whitewater.js');
  const gpu = await getGpu(), sim = createLiquid(gpu.renderer, { nx: 16, ny: 24, nz: 16, dx: 0.05, particles: 60000 });
  sim.fill({ min: [0, 0, 0], max: [0.8, 1.0, 0.8] });
  const ww = createWhitewater(gpu.renderer, sim, { count: 4096, trappedAir: 0, crest: 0 });
  ww.pool.emit({ at: [0.4, 0.2, 0.4], spread: [0.2, 0.05, 0.2], life: [5, 5], kind: 2, n: 500 });
  for (let k = 0; k < 30; k++) { sim.step(1 / 60, 1); ww.step(1 / 60); }
  const r = await ww.pool.readback(); let vy = 0, m = 0;
  for (let i = 0; i < 4096; i++) if (r.vel[i * 4 + 3] > 0 && Math.round(r.kind[i]) === 2) { vy += r.vel[i * 4 + 1]; m++; }
  assert.ok(m > 400 && Math.abs(vy / m - 0.3) < 0.03, `${m} bubbles rising at ${vy / m} m/s`);
});

test('the surface mesh (marching tetrahedra) of still water is flat at its level, normals up', { skip: gpuReason ?? false }, async () => {
  const { createLiquid } = await import('../../src/solvers/liquid.js');
  const { createLiquidMesh } = await import('../../src/solvers/liquid-mesh.js');
  const gpu = await getGpu(), sim = createLiquid(gpu.renderer, { nx: 24, ny: 20, nz: 12, dx: 0.05, particles: 120000 });
  sim.fill({ min: [0, 0, 0], max: [1.2, 0.5, 0.6] });
  for (let f = 0; f < 20; f++) sim.step(1 / 60, 2);
  const m = createLiquidMesh(gpu.renderer, sim, { maxTriangles: 50000 });
  m.update();
  const n = await m.readCount(), P = new Float32Array(await gpu.renderer.getArrayBufferAsync(m.buffers.positions.value)), N = new Float32Array(await gpu.renderer.getArrayBufferAsync(m.buffers.normals.value));
  assert.ok(n > 1000 && n % 3 === 0, `${n} vertices`);
  let k = 0;
  for (let v = 0; v < n; v++) {
    const x = P[v * 4], y = P[v * 4 + 1], z = P[v * 4 + 2];
    if (x < 0.15 || x > 1.05 || z < 0.15 || z > 0.45) continue;   // (away from the walls)
    assert.ok(Math.abs(y - 0.5) < 0.005, `vertex at ${y}`); assert.ok(N[v * 4 + 1] > 0.99, `normal ${N[v * 4 + 1]}`); k++;
  }
  assert.ok(k > 500);
});

test('caches: a liquid run written by the op plays back (positions within the quantization, sub-frame by velocity); rigid frames and volumes through the cache op', { skip: gpuReason ?? false }, async () => {
  const { createCachePlayer } = await import('../../src/cache/player.js');
  const { readFileSync, existsSync } = await import('node:fs');
  const { join } = await import('node:path');
  const dir = tempDir(), cdir = join(dir, 'dam'), rdir = join(dir, 'rocks'), vdir = join(dir, 'vol');
  // (a graph with no scene file writes inside the working folder: the test runs in its own)
  const prev = process.cwd(); process.chdir(dir);
  const { values } = await run(g => {
    g.liquid('l', [], { min: [0, 0, 0], max: [0.8, 0.6, 0.4], dx: 0.04, seconds: 0.6, fps: 30, fills: [{ min: [0, 0, 0], max: [0.3, 0.4, 0.4] }], whitewater: true, cache: { dir: cdir, fps: 15, whitewater: true } });
    const rocks = g.rigid('rocks', g.box('b', { size: [0.2, 0.2, 0.2], center: [0, 1, 0] }), { seconds: 0.5, fps: 60, bakeFps: 30 });
    g.cache('rocks_cache', rocks, { dir: rdir });
    g.cache('vol_cache', g.liquid('l2', [], { min: [0, 0, 0], max: [0.4, 0.4, 0.4], dx: 0.05, seconds: 0.1, fills: [{ min: [0, 0, 0], max: [0.4, 0.2, 0.4] }] }), { dir: vdir, field: 'liquid', layer: 'density' });
  }, ['l', 'rocks_cache', 'vol_cache']).finally(() => process.chdir(prev));
  const d = values.get('l').detail.liquid;
  assert.equal(d.cache.frames, 10, 'frame 0 and 9 more at 15 fps over 0.6 s');
  assert.ok(existsSync(join(cdir, 'cache.json')) && existsSync(join(cdir, 'whitewater', 'cache.json')));
  const gpu = await getGpu(), player = createCachePlayer(gpu.renderer, { load: async f => readFileSync(join(cdir, f)), loop: false });
  await player.ready;
  assert.equal(player.manifest.frames, 10);
  // the last frame against the op's own output (the same particles, in another order): compare their sorted heights
  await player.settle(9 / 15);
  const pos = new Float32Array(await gpu.renderer.getArrayBufferAsync(player.buffers.base.value));
  const ys = [], out = values.get('l'), want = [];
  for (let i = 0; i < player.NP; i++) if (pos[i * 4 + 3] > 0.5) ys.push(pos[i * 4 + 1]);
  for (let i = 0; i < out.pointCount; i++) if (!out.points.data('whitewater')[i]) want.push(out.P[i * 3 + 1]);
  assert.equal(ys.length, want.length);
  ys.sort((a, b) => a - b); want.sort((a, b) => a - b);
  let worst = 0; for (let i = 0; i < ys.length; i++) worst = Math.max(worst, Math.abs(ys[i] - want[i]));
  assert.ok(worst < 0.6 / 65535 * 1.01, `heights to the quantization: ${worst}`);
  // sub-frame: half a frame on, each point has moved by half a frame of its velocity
  player.update(8.5 / 15); await gpu.device.queue.onSubmittedWorkDone();
  const p1 = new Float32Array(await gpu.renderer.getArrayBufferAsync(player.buffers.pos.value)), b1 = new Float32Array(await gpu.renderer.getArrayBufferAsync(player.buffers.base.value)), v1 = new Float32Array(await gpu.renderer.getArrayBufferAsync(player.buffers.vel.value));
  for (let i = 0; i < 50; i++) if (b1[i * 4 + 3] > 0.5) for (let c = 0; c < 3; c++) assert.ok(Math.abs(p1[i * 4 + c] - (b1[i * 4 + c] + v1[i * 4 + c] * 0.5 / 15)) < 1e-4);
  // served unpacked (a server sending the .gz chunks with Content-Encoding: gzip): the same frame
  const { gunzipSync } = await import('node:zlib');
  const plain = createCachePlayer(gpu.renderer, { load: async f => (f.endsWith('.gz') ? gunzipSync(readFileSync(join(cdir, f))) : readFileSync(join(cdir, f))), loop: false });
  await plain.ready; await plain.settle(9 / 15);
  const pp = new Float32Array(await gpu.renderer.getArrayBufferAsync(plain.buffers.base.value)), ys2 = [];
  for (let i = 0; i < plain.NP; i++) if (pp[i * 4 + 3] > 0.5) ys2.push(pp[i * 4 + 1]);
  assert.deepEqual(ys2.sort((a, b) => a - b), ys);
  // its whitewater plays as a whitewater pool: kinds 0 to 2, alive by its life, aged
  const wp = createCachePlayer(gpu.renderer, { load: async f => readFileSync(join(cdir, 'whitewater', f)), loop: false });
  await wp.ready; await wp.settle(9 / 15);
  assert.ok(wp.buffers.kind && wp.count === wp.NP, 'a pool: kind and count');
  const wk = wp.buffers.kind.value.array, wv = wp.buffers.vel.value.array, wb = wp.buffers.base.value.array, wn = wp.manifest.frameIndex[9].count;
  for (let i = 0; i < wp.NP; i++) { assert.equal(wv[i * 4 + 3] > 0, i < wn); if (i < wn) { assert.ok([0, 1, 2].includes(wk[i])); assert.ok(wb[i * 4 + 3] >= 0 && wb[i * 4 + 3] <= 10); } }
  // the cache op: rigid frames (16 of them), and a volume
  const rm = JSON.parse(readFileSync(join(rdir, 'cache.json'), 'utf8')), vm = JSON.parse(readFileSync(join(vdir, 'cache.json'), 'utf8'));
  assert.equal(rm.frames, 16); assert.equal(rm.maxCount, values.get('rocks_cache').pointCount);
  assert.equal(vm.kind, 'volume'); assert.deepEqual(vm.dims, [8, 8, 8]);
  const vp = createCachePlayer(gpu.renderer, { load: async f => readFileSync(join(vdir, f)) }); await vp.ready; await vp.settle(0);
  assert.ok(vp.frameData.some(x => x > 0.9) && vp.frameData.some(x => x < 0.05), 'the volume has water and air');
});

test('a ground height field: cells under it are solid and water runs down it, never into it', { skip: gpuReason ?? false }, async () => {
  const { createLiquid } = await import('../../src/solvers/liquid.js');
  const gpu = await getGpu(), nx = 20, nz = 10, height = new Float32Array(nx * nz);
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) height[k * nx + i] = 0.4 - 0.3 * (i + 0.5) / nx;   // a slope falling along x
  const sim = createLiquid(gpu.renderer, { nx: 20, ny: 16, nz: 10, dx: 0.05, particles: 40000, ground: { height, nx, nz, dx: 0.05, origin: [0, 0, 0] } });
  sim.fill({ min: [0, 0.4, 0], max: [0.2, 0.6, 0.5] });
  for (let f = 0; f < 40; f++) sim.step(1 / 60, 'auto');
  const { pos } = await sim.readback(); let below = 0, n = 0, mx = 0;
  for (let i = 0; i < sim.NP; i++) if (pos[i * 4 + 3] > 0.5) { n++; mx = Math.max(mx, pos[i * 4]); if (pos[i * 4 + 1] < sim.groundAt(pos[i * 4], pos[i * 4 + 2]) - 1e-4) below++; }
  assert.ok(n > 1000 && below === 0, `${below} of ${n} under the ground`);
  assert.ok(mx > 0.6, `ran down the slope to x ${mx}`);
});

test('relocate moves a region (its obstacles found again there) and clears it', { skip: gpuReason ?? false }, async () => {
  const { createLiquid } = await import('../../src/solvers/liquid.js');
  const gpu = await getGpu(), height = new Float32Array(40 * 40).fill(0.3);
  const sim = createLiquid(gpu.renderer, { nx: 20, ny: 20, nz: 16, dx: 0.04, particles: 30000, ground: { height, nx: 40, nz: 40, dx: 0.1, origin: [0, 0, 0] }, sides: { x0: 'open', x1: 'open', z0: 'open', z1: 'open' } });
  const j = sim.addJet({ centre: [0.1, 0.6, 0.3], velocity: [1.4, -0.3, 0], radius: 0.05 });
  for (let f = 0; f < 20; f++) sim.step(1 / 60, 'auto');
  sim.relocate([1.5, 0, 1.0]); j.centre = [1.6, 0.6, 1.3];   // (the clearing reaches the GPU with the next step)
  for (let f = 0; f < 20; f++) sim.step(1 / 60, 'auto');
  const { pos } = await sim.readback(); let n = 0, out = 0;
  for (let i = 0; i < sim.NP; i++) if (pos[i * 4 + 3] > 0.5) { n++; if (pos[i * 4] < 1.5 || pos[i * 4 + 1] < 0.3) out++; }
  assert.ok(n > 100 && out === 0, `${n} particles in the moved region, ${out} outside it or under the ground`);
});

test('a capacity past what the GPU holds is refused before it is allocated, not after (16 M particles took 2.7 GB, 100 M crashed)', { skip: gpuReason ?? false }, async () => {
  const gpu = await getGpu();
  const { liquidCapacity, createLiquid } = await import('../../src/solvers/liquid.js');
  const cap = liquidCapacity(gpu.device);
  assert.ok(cap.particles >= 2796202, `${cap.particles}: at least what 128 MiB holds`);
  const rss0 = process.memoryUsage().rss;
  // (up to 16 M particles, as many as the capacity setting is meant to ask for)
  const err = await rejectsWith('too_big', () => run(g => g.liquid('l', [], { ...box, seconds: 0.05, particles: cap.particles + 1, fills: [{ min: [0, 0, 0], max: [0.3, 0.2, 0.4] }] })));
  assert.match(err.message, /more than this GPU holds/);
  // (16 M: more than the node's values too, refused for that first)
  await rejectsWith('over_limit', () => run(g => g.liquid('l', [], { ...box, seconds: 0.05, particles: 16e6, fills: [{ min: [0, 0, 0], max: [0.3, 0.2, 0.4] }] })));
  assert.ok(process.memoryUsage().rss - rss0 < 500e6, 'nothing large was allocated');
  // the solver itself, called directly, refuses as well; and a grid of more faces than one buffer holds
  assert.throws(() => createLiquid(gpu.renderer, { nx: 8, ny: 8, nz: 8, dx: 0.1, particles: cap.particles + 1 }), /this device holds at most/);
  assert.throws(() => createLiquid(gpu.renderer, { nx: 200, ny: 200, nz: 200, dx: 0.1, particles: 1000 }), /faces; this device holds at most/);
  // (through the op, that grid is past the node's values as well, which are checked first, before anything is made:
  // either refusal comes before a byte is allocated)
  let gridErr = null;
  try { await run(g => g.liquid('l', [], { min: [0, 0, 0], max: [10, 10, 10], dx: 0.05, seconds: 0, particles: 1000 })); } catch (e) { gridErr = e; }
  assert.ok(['too_big', 'over_limit'].includes(gridErr?.code), String(gridErr?.message));
  // within it, a capacity given works as before
  const { values } = await run(g => g.liquid('l', [], { ...box, seconds: 0.05, particles: 200000, fills: [{ min: [0, 0, 0], max: [0.3, 0.2, 0.4] }] }));
  assert.ok(values.get('l').pointCount > 1000);
});

// ---------------------------------------------------------------- round two
test('a mesh to fill far larger than the box tests only the lattice inside the box, and holds its points compactly', { skip: gpuReason ?? false, timeout: 180000 }, async () => {
  const { spawnSync } = await import('node:child_process');
  const INDEX = new URL('../../src/index.js', import.meta.url).pathname;
  // (before: a 10 m box of water for a 0.6 m box at 4 cm cells ray-tested 125 M sites and pushed 375 M numbers into a list)
  const r = spawnSync(process.execPath, ['--max-old-space-size=2048', '--input-type=module', '-e', `import { graph, cook, closeGpu } from ${JSON.stringify(INDEX)};
let code = 'cooked', n = 0;
try { const r = await cook(graph('l', g => g.liquid('l', g.box('big', { size: [10, 10, 10], center: [5, 5, 5] }), { min: [0, 0, 0], max: [0.6, 0.6, 0.4], dx: 0.04, seconds: 0 })), { cacheDir: process.argv[1] }); n = r.values.get('l').pointCount; } catch (e) { code = e.code ?? String(e); }
console.log(JSON.stringify({ code, n })); await closeGpu();`, tempDir()], { encoding: 'utf8', timeout: 120000 });
  assert.equal(r.status, 0, `stopped (${r.signal ?? r.status}) ${r.stderr.slice(-300)}`);
  const out = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.equal(out.code, 'cooked');
  assert.ok(out.n > 15000 && out.n < 20000, `${out.n} particles: the box's lattice`);
});

test('the automatic capacity at sea is what the sea fills the box with and room to spare, held to the GPU, not a fixed 2.7 M', { skip: gpuReason ?? false, timeout: 300000 }, async () => {
  // (before: the room to spare alone, 1.3 times the open cells, was checked against 2.7 M and a box the sea fills with 1.8 M
  // particles was refused, with the hint to give 0 for automatic, which it was)
  const { values } = await run(g => g.liquid('sea', [], { min: [0, -2, 0], max: [11, 2, 10], dx: 0.1, seconds: 0.05, pressure: 'multigrid', cycles: 2, sea: { waves: { height: 0.5, period: 4 }, level: 0 } }));
  const d = values.get('sea').detail.liquid;
  assert.ok(values.get('sea').pointCount > 1.5e6, `${values.get('sea').pointCount} particles`);
  assert.ok(d.capacity === undefined || d.capacity >= values.get('sea').pointCount);
});

test('what the particles and the grid hold together is held to the node\'s limits before anything is allocated', { skip: gpuReason ?? false }, async () => {
  const gpu = await getGpu();
  const { createLiquid, liquidValues } = await import('../../src/solvers/liquid.js');
  // (one buffer within the device's limit is not enough on a device that allows large buffers: 16 M particles and a 250^3
  // grid are some 9 GB in all)
  assert.ok(liquidValues({ particles: 16e6, nx: 250, ny: 250, nz: 250 }) > 2 ** 28);
  assert.throws(() => createLiquid(gpu.renderer, { nx: 40, ny: 40, nz: 40, dx: 0.05, particles: 200000, maxValues: 1e6 }), /values/);
  const err = await rejectsWith('over_limit', () => cook(graph('t', g => g.liquid('l', [], { ...box, seconds: 0.05, fills: [{ min: [0, 0, 0], max: [0.3, 0.2, 0.4] }] })), { cacheDir: tempDir(), limits: { values: 100000 } }));
  assert.match(err.message, /liquid's particles and grid/);
});

test('a region at sea that ends before it settles reports its flux from its start: every particle accounted for', { skip: gpuReason ?? false, timeout: 120000 }, async () => {
  // (the default two seconds are shorter than two periods of a 4 s wave: no flux was read when measuring began, and the start
  // was taken as no particles at all, an imbalance of every particle the sea filled the box with)
  const { values } = await run(g => g.liquid('sea', [], { min: [0, -1, 0], max: [2, 1, 2], dx: 0.1, sea: { waves: { height: 0.3, period: 4 }, level: 0 } }));
  const f = values.get('sea').detail.liquid.sea.flux;
  assert.equal(f.imbalance, 0, JSON.stringify(f));
});

test("floating bodies the collider builder refuses float as Rapier's hull of them, listed; a flat one fails as bad geometry", { skip: gpuReason ?? false }, async () => {
  // (a thin piece, 16 points of a plate 40 mm square and 0.42 mm thick turned at random, whose hull Rapier makes a quarter off;
  // the builder refuses it, and at every edition the liquid's bodies take Rapier's own hull instead, as before the builder)
  const P = [-0.0046353, 0.016561, 0.00877679, 0.0150681, 0.000389803, 0.0174536, 0.00922706, -0.00697345, 0.00421429, -0.00151459, 0.00812207, 0.00493776, -0.00831788, 0.0100108, -0.000476712, 0.00943212, -0.0127083, -0.000603271, 0.00200095, -0.0125362, -0.00826995, 0.00433506, 0.0106664, 0.0147605, 0.00673634, -0.00692983, 0.00204932, -0.0107865, 0.0026111, -0.00981714, 0.0140428, 0.0039777, 0.0194164, 0.0130397, -0.00895599, 0.00691177, 0.00386413, -0.00884221, -0.00289559, -0.00946846, 0.00587422, -0.00542315, -0.00775507, -0.00966784, -0.0178656, -0.0101117, 0.013145, -0.000608585];
  // (the points joined in a fan of triangles, one connected part (no uvs, which would split the points): one body, at the box's
  // middle)
  const body = (pts, name) => g => g.generate(name, { params: { pts }, code: ({ kit, params }) => { const p = params.pts, m = kit.mesh(), n = p.length / 3; for (let i = 0; i < n; i++) m.vert([p[i * 3] + 0.3, p[i * 3 + 1] + 0.4, p[i * 3 + 2] + 0.2]); for (let i = 1; i + 1 < n; i++) m.face([0, i, i + 1]); return m.build({ uvs: false }); } });
  const { values } = await run(g => { const none = g.points('none', { positions: [] }); g.liquid('l', [none, none, body(P, 'thin')(g)], { ...box, seconds: 0.1, fps: 30, fills: [{ min: [0, 0, 0], max: [0.6, 0.2, 0.4] }] }); });
  const cf = values.get('l').detail.liquid.colliderFallback;
  assert.ok(cf && cf.count === 1 && cf.bodies[0] === 0 && /volume off/.test(cf.why), JSON.stringify(cf));
  // (a flat body, its points in one plane: no hull, a bad_geometry error naming it)
  const flat = []; for (const [x, z] of [[-0.02, -0.02], [0.02, -0.02], [0.02, 0.02], [-0.02, 0.02]]) flat.push(x, 0, z);
  const err = await rejectsWith('bad_geometry', () => run(g => { const none = g.points('none', { positions: [] }); g.liquid('l', [none, none, body(flat, 'flat')(g)], { ...box, seconds: 0.1, fps: 30 }); }));
  assert.match(err.message, /Body 0 of the third input, 4 points, has no convex hull/);
});

test("a frame's substeps taken one call at a time (step's more) push the bodies as one call's do, and are counted so", { skip: gpuReason ?? false }, async () => {
  const { createLiquid } = await import('../../src/solvers/liquid.js');
  const gpu = await getGpu();
  // water falling onto a ball: the push differs from substep to substep
  const make = () => { const sim = createLiquid(gpu.renderer, { nx: 20, ny: 24, nz: 20, dx: 0.05, particles: 100000, maxBodies: 1 }); sim.setBodies([{ position: [0.5, 0.35, 0.5], radius: 0.15 }]); sim.fill({ min: [0.2, 0.55, 0.2], max: [0.8, 1, 0.8], velocity: [0, -2, 0] }); return sim; };
  const whole = make(), parts = make(), last = make();
  for (let k = 0; k < 4; k++) { whole.step(1 / 60, 8); for (let j = 0; j < 8; j++) { parts.step(1 / 480, 1, { more: j > 0 }); last.step(1 / 480, 1); } }
  const [a, b, c] = [await whole.readBodyForces(), await parts.readBodyForces(), await last.readBodyForces()], up = f => Math.hypot(...f[0].force);
  assert.ok(up(a) > 1, `the water has reached the ball: ${up(a)} N`);
  assert.deepEqual(b, a);
  assert.ok(Math.abs(up(c) / up(a) - 1) > 0.01, `the last substep's push alone is another: ${up(c)} N of ${up(a)}`);
  const [sa, sb] = [await whole.stats(), await parts.stats()]; assert.equal(sb.substeps, 8); assert.equal(sb.maxSpeed, sa.maxSpeed);
});

test("the liquid op's air measured and not applied changes nothing of how a body floats", { skip: gpuReason ?? false }, async () => {
  const op = { min: [0, 0, 0], max: [0.8, 1, 0.8], dx: 0.05, seconds: 0.4, fps: 30, substeps: 6, fills: [{ min: [0, 0, 0], max: [0.8, 0.4, 0.8] }, { min: [0.2, 0.7, 0.2], max: [0.6, 0.95, 0.6] }], bodyDensity: 400 };
  const at = async more => { const g = graph('t', g => g.liquid('l', [g.points('none', { positions: [] }), g.points('no', { positions: [] }), g.box('b', { size: [0.2, 0.2, 0.2], center: [0.4, 0.5, 0.4] })], { ...op, ...more })), { values } = await cook(g, { cacheDir: tempDir() }); return values.get('l').detail.liquid.body0; };
  const b = await at({}); assert.ok(Number.isFinite(b.meanY), 'it floats'); assert.deepEqual(await at({ air: { apply: false } }), b);
});
