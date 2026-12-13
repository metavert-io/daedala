// Surf: the shallow-water solver's foam, its impact measure (water running into rock) and the particles' GPU-decided emitter.
// - A still lake makes no foam; a dam break makes it where the water runs fast and steep, never upstream of the wave that
//   leaves the dam, never more than the whole surface; the water itself is the same with foam on or off.
// - Foam rides the flow (downstream behind a bore) and fades by e every `life` seconds once nothing makes more.
// - Water running at a wall hits it (impact > 0 next to the wall); still water hits nothing.
// - An emitter's tries that come up take the next slots of the pool, one each, and wrap round a full pool.
// Each test skips itself when the machine has no WebGPU adapter.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu, closeGpu, settle } from '../../src/host/gpu.js';
import { createSWE } from '../../src/solvers/swe.js';
import { createParticles } from '../../src/solvers/particles.js';
import { Fn, instancedArray, instanceIndex, float, select, vec3 } from 'three/tsl';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

// a channel 20 m long and 0.8 m wide (dx 0.1): 1 m of water behind a dam at x = 10, 0.1 m in front of it
const NX = 200, NZ = 8, DX = 0.1, N = NX * NZ;
const damBreak = foam => createSWE(gpu.renderer, { nx: NX, nz: NZ, dx: DX, order: 2, manning: 0.01, bed: new Float32Array(N), water: Float32Array.from({ length: N }, (_, i) => ((i % NX) + 0.5) * DX < 10 ? 1 : 0.1), foam });
const run = (sim, seconds) => { for (let k = 0; k < Math.round(seconds * 60); k++) sim.step(1 / 60, 4); };
const along = (a, f) => { let m = 0, s = 0; for (let i = 0; i < N; i++) { const x = ((i % NX) + 0.5) * DX; m += a[i] * f(x); s += a[i]; } return m / Math.max(s, 1e-12); };

gpuTest('foam: none on still water; a dam break makes it where it runs, at most the whole surface; the water is unchanged', async () => {
  const still = createSWE(gpu.renderer, { nx: NX, nz: NZ, dx: DX, order: 2, bed: new Float32Array(N), water: new Float32Array(N).fill(0.5), foam: {} });
  run(still, 1);
  const s = await still.readback();
  assert.equal(Math.max(...s.foam), 0);

  const on = damBreak({}), off = damBreak(null);
  run(on, 1); run(off, 1);
  const a = await on.readback(), b = await off.readback();
  const top = Math.max(...a.foam);
  assert.ok(top > 0.3 && top <= 1, `foam peaks at ${top}`);
  // the wave leaving the dam has gone sqrt(g h) t = 3.1 m upstream: beyond it the lake has not moved and has no foam
  let upstream = 0; for (let i = 0; i < N; i++) if (((i % NX) + 0.5) * DX < 6.5) upstream = Math.max(upstream, a.foam[i]);
  assert.equal(upstream, 0);
  assert.deepEqual(a.h, b.h, 'the depth is the same with foam carried or not');
  assert.equal(b.foam, undefined);
});

gpuTest('foam rides the flow downstream and fades by e every life once nothing makes more', async () => {
  const sim = damBreak({ life: 0.5 });
  run(sim, 1);
  const a = await sim.readback();
  sim.U.foamMake.value = 0;
  run(sim, 0.5);
  const b = await sim.readback();
  const x0 = along(a.foam.map((f, i) => f * a.h[i]), x => x), x1 = along(b.foam.map((f, i) => f * b.h[i]), x => x);
  assert.ok(x1 > x0 + 0.3, `foam's centre moved from ${x0.toFixed(2)} to ${x1.toFixed(2)} m`);
  run(sim, 1.5);
  const c = await sim.readback(), left = Math.max(...c.foam), was = Math.max(...a.foam);
  assert.ok(left < was * Math.exp(-4) * 1.05, `foam ${left} left of ${was} after 2 s (life 0.5 s)`);
});

gpuTest('impact: water running at a wall hits it; still water hits nothing', async () => {
  // a basin 1 m deep against a wall at x = 3 m standing 1 m out of the water, the water running at it at 1.5 m/s
  const nx = 60, nz = 6, n = nx * nz, bed = Float32Array.from({ length: n }, (_, i) => ((i % nx) + 0.5) * DX < 3 ? -1 : 1);
  const water = Float32Array.from(bed, b => (b < 0 ? 1 : 0));
  const measure = async moving => {
    const sim = createSWE(gpu.renderer, { nx, nz, dx: DX, order: 2, bed, water, hu: moving ? water.map(h => h * 1.5) : null });
    sim.step(1 / 60, 2);
    const out = instancedArray(n, 'float');
    gpu.renderer.compute(Fn(() => { out.element(instanceIndex).assign(sim.impact(instanceIndex).x); })().compute(n));
    await settle(gpu);
    return new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
  };
  const hit = await measure(true), calm = await measure(false);
  let atWall = 0, away = 0;
  for (let i = 0; i < n; i++) { const x = ((i % nx) + 0.5) * DX; if (x > 2.75 && x < 3) atWall = Math.max(atWall, hit[i]); else if (x < 2.5) away = Math.max(away, hit[i]); }
  assert.ok(atWall > 1, `impact at the wall ${atWall} m/s`);
  assert.equal(away, 0);
  assert.equal(Math.max(...calm), 0);
});

gpuTest("an emitter's tries that come up take the next slots, one each, and wrap round a full pool", async () => {
  const P = createParticles(gpu.renderer, { count: 150 });
  const spray = P.emitter((k, rand) => ({ chance: select(k.lessThan(100), float(1), float(0)), at: vec3(float(k), 10, rand(2)), velocity: vec3(0) }), { tries: 1000, life: [5, 5] });
  spray();
  let r = await P.readback(), alive = [];
  for (let i = 0; i < 150; i++) if (r.vel[i * 4 + 3] > 0) alive.push(r.pos[i * 4]);
  assert.equal(alive.length, 100);
  assert.deepEqual([...new Set(alive)].sort((p, q) => p - q), Array.from({ length: 100 }, (_, k) => k));
  spray();
  r = await P.readback();
  let n = 0; for (let i = 0; i < 150; i++) if (r.vel[i * 4 + 3] > 0) n++;
  assert.equal(n, 150);
});
