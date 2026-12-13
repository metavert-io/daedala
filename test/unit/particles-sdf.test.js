// particles against solid shapes (a signed-distance field) and into water: never inside past the skin, running off a ball,
// clinging to a wall and running down it, bursting into spray, landing (counted) and splashing, kept in a box.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu, closeGpu } from '../../src/host/gpu.js';
import { createParticles } from '../../src/solvers/particles.js';
import { createSdf } from '../../src/solvers/sdf.js';
import { Fn, float, uint, vec4, instancedArray, atomicAdd } from 'three/tsl';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

// a distance volume sampled from a function at cell centres
function sampled(f, dims, origin, dx) {
  const [nx, ny, nz] = dims, data = new Float32Array(nx * ny * nz);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) data[i + nx * (j + ny * k)] = f(origin[0] + (i + 0.5) * dx, origin[1] + (j + 0.5) * dx, origin[2] + (k + 0.5) * dx);
  return createSdf({ data, dims, origin, dx });
}
const alive = r => { const out = []; for (let i = 0; i < r.vel.length / 4; i++) if (r.vel[i * 4 + 3] > 0) out.push(i); return out; };

gpuTest('drops falling on a ball never go inside it past the skin and run off its sides', async () => {
  const C = [1, 1, 1], R = 0.5, ball = sampled((x, y, z) => Math.hypot(x - C[0], y - C[1], z - C[2]) - R, [40, 40, 40], [0, 0, 0], 0.05), skin = 0.008;
  const sim = createParticles(gpu.renderer, { count: 2000, sdf: ball.tsl, skin, cling: { speed: 0.4, kind: 2, adhesion: 0 } });
  sim.emit({ at: [1.12, 1.8, 1], spread: [0.07, 0.05, 0.15], velocity: [0, -1, 0], life: [9, 9], n: 2000 });      // (off the very top, where a drop would balance)
  let worst = Infinity;
  for (let k = 0; k < 200; k++) {
    sim.step(1 / 120);
    if (k % 10 === 9) { const r = await sim.readback(); for (const i of alive(r)) worst = Math.min(worst, Math.hypot(r.pos[i * 4] - C[0], r.pos[i * 4 + 1] - C[1], r.pos[i * 4 + 2] - C[2]) - R); }
  }
  assert.ok(worst > -0.002, `deepest inside the ball: ${(worst * 1000).toFixed(1)} mm (skin ${skin * 1000} mm)`);
  const r = await sim.readback(); let onTop = 0, below = 0, out = 0;
  for (const i of alive(r)) { const x = r.pos[i * 4] - C[0], y = r.pos[i * 4 + 1] - C[1], z = r.pos[i * 4 + 2] - C[2]; if (y > 0) onTop++; else { below++; if (Math.hypot(x, z) > R * 0.95) out++; } }
  assert.equal(onTop, 0, `${onTop} drops still on top of the ball after 1.7 s`);
  assert.ok(out > 0.95 * below, `${out} of ${below} below the middle are off its sides`);
  const st = await sim.readStats(); assert.equal(st.emitted, 2000); assert.ok(st.struck > 1900, `struck ${st.struck}`);
});

gpuTest('a jet against a wall clings to it and runs down it; a fast one bursts into spray that leaves the wall', async () => {
  const wall = sampled((x) => 1 - x, [24, 40, 16], [0, 0, -0.4], 0.05), skin = 0.008;      // solid beyond x = 1, facing -x
  const run = async (burst, speed) => {
    const sim = createParticles(gpu.renderer, { count: 600, sdf: wall.tsl, skin, cling: { speed: 0.4, kind: 2, adhesion: 3, drag: 0.5 }, burst });
    sim.emit({ at: [0.4, 1.5, 0], spread: [0.01, 0.01, 0.01], velocity: [speed, 0, 0], velocitySpread: [0.05, 0.05, 0.05], life: [5, 5], n: 600 });
    for (let k = 0; k < 72; k++) sim.step(1 / 120);
    return [await sim.readback(), await sim.readStats()];
  };
  const [r, st] = await run(null, 3);
  let n = 0, onWall = 0, down = 0;
  for (const i of alive(r)) { if (r.kind[i] !== 2) continue; n++; if (Math.abs(r.pos[i * 4] - (1 - skin)) < 0.012) onWall++; if (r.vel[i * 4 + 1] < -0.5 && r.pos[i * 4 + 1] < 1.5) down++; }
  assert.ok(n > 590, `${n} of 600 clung (kind 2)`); assert.ok(onWall === n && down === n, `${onWall} within the skin of the wall, ${down} running down it, of ${n}`);
  assert.equal(st.burst, 0);
  const [r2, st2] = await run({ speed: 2, chance: 1, kind: 1, keep: 0.5, throw: [0.3, 0.3], scatter: 0 }, 4);
  let spray = 0, away = 0;
  for (const i of alive(r2)) if (r2.kind[i] === 1) { spray++; if (r2.vel[i * 4] < -0.5 && r2.pos[i * 4] < 0.95) away++; }
  assert.equal(st2.burst, 600); assert.ok(spray === 600 && away === 600, `${spray} burst into spray, ${away} thrown back off the wall`);
  assert.ok(r2.struck.every((v, i) => r2.vel[i * 4 + 3] <= 0 || Math.abs(v - 4) < 0.2), 'struck holds the strike\'s speed');
});

gpuTest('drops reaching the water are counted where they land, splash back up as spray at the set chance, and die; a box keeps them', async () => {
  const hits = instancedArray(new Uint32Array(1), 'uint').toAtomic();
  const make = splash => createParticles(gpu.renderer, { count: 1000, landing: { level: () => float(0), onLand: () => { atomicAdd(hits.element(0), uint(1)); }, splash },
    keep: p => p.x.abs().lessThan(2) });
  const sim = make(null);
  sim.emit({ at: [0, 1, 0], spread: [0.5, 0.1, 0.5], life: [5, 5], n: 1000 });
  for (let k = 0; k < 90; k++) sim.step(1 / 60);
  let st = await sim.readStats(), counted = new Uint32Array(await gpu.renderer.getArrayBufferAsync(hits.value))[0];
  assert.equal(st.landed, 1000); assert.equal(counted, 1000);
  const sim2 = make({ chance: 10, max: 1, up: [1, 1], out: 0, kind: 1 });      // every drop splashes once (spray does not splash again)
  sim2.emit({ at: [0, 1, 0], velocity: [0, -2, 0], life: [5, 5], n: 500 });
  sim2.emit({ at: [0, 1, 0], velocity: [6, 0, 0], life: [5, 5], n: 500 });   // these leave the box first
  for (let k = 0; k < 150; k++) sim2.step(1 / 60);
  st = await sim2.readStats(); counted = new Uint32Array(await gpu.renderer.getArrayBufferAsync(hits.value))[0];
  assert.equal(st.splashed, 500); assert.equal(st.landed, 500); assert.equal(st.left, 500); assert.equal(counted, 1000 + 1000);
});

gpuTest('emitters on the GPU set each particle\'s own data (extra) and kind; forceNode sees them', async () => {
  const sim = createParticles(gpu.renderer, { count: 256, extra: true, stats: true, gravity: 0, forceNode: (p, v, kind, age, ex) => vec4(ex.x, 0, 0, 0) });
  const run = sim.emitter((k, rand) => ({ chance: float(1), at: vec4(0, 0, 0, 0).xyz, velocity: vec4(0).xyz, kind: float(3), extra: vec4(float(k).mul(0.01), 7, 8, 9) }), { tries: 100, life: [5, 5] });
  run(); for (let k = 0; k < 60; k++) sim.step(1 / 60);
  const r = await sim.readback(), st = await sim.readStats();
  assert.equal(st.emitted, 100);
  const live = alive(r); assert.equal(live.length, 100);
  for (const i of live) { assert.equal(r.kind[i], 3); assert.equal(r.extra[i * 4 + 1], 7); const ax = r.extra[i * 4]; assert.ok(Math.abs(r.pos[i * 4] - 0.5 * ax) < 2e-3 * Math.max(1, ax * 100), `x ${r.pos[i * 4]} for an acceleration ${ax}`); }
});

gpuTest('the particles op: an sdf volume input (the sdf op) is solid: drops on a ball stay out of it and are counted striking it', async () => {
  const { graph, cook } = await import('../../src/index.js'), { tempDir } = await import('./helpers.js');
  const { values } = await cook(graph('drops-on-a-ball', g => {
    const ball = g.sphere('ball', { radius: 0.4, center: [0, 0.5, 0], rows: 24, cols: 48 });
    const solid = g.sdf('ball_sdf', ball, { dx: 0.04, box: [[-0.8, -0.2, -0.8], [0.8, 1.2, 0.8]], band: 3 });
    g.output(g.particles('drops', solid, { count: 4000, seconds: 0.8, fps: 60, substeps: 2, cling: { speed: 0.4, kind: 2 },
      emitters: [{ at: [0.1, 1.1, 0], spread: [0.05, 0.02, 0.2], velocity: [0, -1, 0], life: [3, 3], burst: 3000 }] }));
  }), { cacheDir: tempDir() });
  const out = values.get('drops'), P = out.points.data('P'), struck = out.points.data('struck');
  let worst = Infinity; for (let i = 0; i < out.pointCount; i++) worst = Math.min(worst, Math.hypot(P[i * 3], P[i * 3 + 1] - 0.5, P[i * 3 + 2]) - 0.4);
  assert.ok(worst > -0.006, `deepest ${(worst * 1000).toFixed(1)} mm inside the ball (a faceted sphere: its flats sit up to ${(0.4 * (1 - Math.cos(Math.PI / 48)) * 1000).toFixed(1)} mm inside)`);
  assert.ok(out.detail.particles.struck > 2900, `struck ${out.detail.particles.struck}`); assert.ok(struck.some(v => v > 1));
});

gpuTest('an emitter\'s draws differ from try to try (no two tries of a run share a number)', async () => {
  const sim = createParticles(gpu.renderer, { count: 4096, gravity: 0 });
  const run = sim.emitter((k, rand) => ({ chance: float(1), at: vec4(rand(1), rand(2), rand(3), 0).xyz, velocity: vec4(0).xyz }), { tries: 4096, life: [5, 5] });
  run();
  const r = await sim.readback(), xs = new Set();
  for (let i = 0; i < 4096; i++) xs.add(r.pos[i * 4]);
  assert.ok(xs.size > 4090, `${xs.size} distinct draws of 4096`);
});
