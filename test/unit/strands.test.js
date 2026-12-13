// strands, live: a current that varies over space bends the strands where it runs; ribbons to draw thousands of them, tubes to
// draw them close; a pusher moving through parts them and they spring back.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu, closeGpu } from '../../src/host/gpu.js';
import { createStrands, strandRibbons, strandTubes, strandTubePoint } from '../../src/solvers/strands.js';
import { float, vec3, select } from 'three/tsl';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

gpuTest('a current that runs only east of x = 0 bends only the strands there; ribbons have a node pair per node', async () => {
  const n = 40, roots = new Float32Array(n * 3), dirs = new Float32Array(n * 3), lengths = new Float32Array(n).fill(0.4);
  for (let i = 0; i < n; i++) { roots[i * 3] = (i % 8) - 3.5; roots[i * 3 + 2] = Math.floor(i / 8); dirs[i * 3 + 1] = 1; }
  const s = createStrands(gpu.renderer, { roots, dirs, lengths, nodes: 5, buoyancy: 1, drag: 6, restore: 1, level: () => float(5), flow: p => select(p.x.greaterThan(0), vec3(0.5, 0, 0), vec3(0)) });
  for (let k = 0; k < 240; k++) s.step(1 / 60);
  const r = await s.readback();
  let east = 0, west = 0;
  for (let i = 0; i < n; i++) { const tip = (i * 5 + 4) * 4, lean = r[tip] - roots[i * 3]; if (roots[i * 3] > 0) east += lean / (n / 2); else west += lean / (n / 2); }
  assert.ok(east > 0.08 && Math.abs(west) < 0.02, `east ${east}, west ${west}`);
  const rb = strandRibbons(s, { ribbons: 2, width: t => float(0.01).mul(float(1).sub(t)) });
  assert.equal(rb.geometry.attributes.position.count, 5 * 2 * 2);
  assert.equal(rb.geometry.index.count, 2 * 4 * 6);
  assert.ok(rb.positionNode && rb.normalNode);
});

gpuTest('a pusher moving through parts the strands round it, and they spring back once it has gone', async () => {
  // a 6 x 6 patch of upright strands 0.3 m tall, 5 cm apart; a ball 4 cm across in among them, then gone
  const n = 36, roots = new Float32Array(n * 3), dirs = new Float32Array(n * 3), lengths = new Float32Array(n).fill(0.3);
  for (let i = 0; i < n; i++) { roots[i * 3] = ((i % 6) - 2.5) * 0.05; roots[i * 3 + 2] = (Math.floor(i / 6) - 2.5) * 0.05; dirs[i * 3 + 1] = 1; }
  const ball = { v: new (await import('three/webgpu')).Vector4(0, 0.18, 0, 0.06) }, { uniform } = await import('three/tsl'), u = uniform(ball.v);
  const s = createStrands(gpu.renderer, { roots, dirs, lengths, nodes: 6, buoyancy: 1, drag: 4, restore: 2, stiffness: 0.4, level: () => float(5), pushers: { count: 1, at: () => u } });
  for (let k = 0; k < 120; k++) s.step(1 / 60);
  const near = r => { let m = Infinity; for (let i = 0; i < n * 6; i++) m = Math.min(m, Math.hypot(r[i * 4] - 0, r[i * 4 + 1] - 0.18, r[i * 4 + 2] - 0)); return m; };
  const r1 = await s.readback();
  assert.ok(near(r1) >= 0.06 - 1e-3, `a node inside the ball: ${near(r1)}`);
  // gone: back upright (every tip within 2 cm of straight over its root)
  u.value.set(0, -10, 0, 0.06); for (let k = 0; k < 300; k++) s.step(1 / 60);
  const r2 = await s.readback(); let worst = 0;
  for (let i = 0; i < n; i++) { const t = (i * 6 + 5) * 4; worst = Math.max(worst, Math.hypot(r2[t] - roots[i * 3], r2[t + 2] - roots[i * 3 + 2])); }
  assert.ok(worst < 0.02, `tips off upright: ${worst}`);
});

gpuTest('tubes: round at every ring (each node the centre of its ring, at the radius asked), closed in a half-sphere tip', async () => {
  // three strands bent by a current, so the tube follows a curve
  const { instancedArray, instanceIndex, Fn, int, vec4 } = await import('three/tsl');
  const n = 3, M = 5, roots = new Float32Array(n * 3), dirs = new Float32Array(n * 3), lengths = new Float32Array(n).fill(0.12);
  for (let i = 0; i < n; i++) { roots[i * 3] = i * 0.1; dirs[i * 3 + 1] = 1; dirs[i * 3] = 0.3 * (i - 1); }
  const s = createStrands(gpu.renderer, { roots, dirs, lengths, nodes: M, buoyancy: 1, drag: 5, restore: 1, stiffness: 0.4, level: () => float(5), flow: () => vec3(0.2, 0, 0.1) });
  for (let k = 0; k < 120; k++) s.step(1 / 60);
  const r = await s.readback();
  const radius = t => float(0.008).sub(t.mul(0.003));
  // samples: every node's ring at 7 angles, and the tip's end (u 2) — strand, u, around
  const S = []; for (let i = 0; i < n; i++) { for (let k = 0; k < M; k++) for (let a = 0; a < 7; a++) S.push(i, k / (M - 1), a / 7, 0); for (let a = 0; a < 3; a++) S.push(i, 2, a / 3, 0); }
  const N = S.length / 4, inp = instancedArray(Float32Array.from(S), 'vec4').toReadOnly(), out = instancedArray(N, 'vec4');
  gpu.renderer.compute(Fn(() => { const q = inp.element(instanceIndex), p = strandTubePoint(s, int(q.x), q.y, q.z, radius); out.element(instanceIndex).assign(vec4(p.position, p.normal.length())); })().compute(N));
  const o = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value)).slice(0, N * 4);
  const node = (i, k) => [r[(i * M + k) * 4], r[(i * M + k) * 4 + 1], r[(i * M + k) * 4 + 2]];
  let j = 0, worst = 0;
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < M; k++) for (let a = 0; a < 7; a++, j++) { const c = node(i, k), d = Math.hypot(o[j * 4] - c[0], o[j * 4 + 1] - c[1], o[j * 4 + 2] - c[2]); worst = Math.max(worst, Math.abs(d - (0.008 - 0.003 * k / (M - 1)))); assert.ok(Math.abs(o[j * 4 + 3] - 1) < 1e-3); }
    // the end of the tip: the tip's radius beyond the last node, straight on along the last segment
    const L = node(i, M - 1), P = node(i, M - 2), seg = Math.hypot(L[0] - P[0], L[1] - P[1], L[2] - P[2]);
    for (let a = 0; a < 3; a++, j++) { const e = [o[j * 4] - L[0], o[j * 4 + 1] - L[1], o[j * 4 + 2] - L[2]], d = Math.hypot(...e), along = (e[0] * (L[0] - P[0]) + e[1] * (L[1] - P[1]) + e[2] * (L[2] - P[2])) / seg; assert.ok(Math.abs(d - 0.005) < 2e-4 && along > 0.0045, `tip ${d} ${along}`); }
  }
  assert.ok(worst < 2e-4, `a ring off its radius by ${worst}`);
  const tb = strandTubes(s, { sides: 6, rings: 8, cap: 2, width: radius });
  assert.equal(tb.geometry.attributes.position.count, 11 * 6);
  assert.equal(tb.geometry.index.count, 10 * 6 * 6);
  assert.ok(Math.max(...tb.geometry.index.array) < 66);
});
