// The GPU forest (src/nodes/forest.js) and impostors (src/nodes/impostor.js): the GPU's hash is rand.js's hash01 bit for
// bit, so its lattice sites are ecoscatter's (the same trees kept, in the same places, with the same species hash, size and
// turn); the hemi-octahedral mapping goes there and back and puts every frame on the upper hemisphere.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook, getGpu, closeGpu } from '../../src/index.js';
import { hash01 } from '../../src/rand.js';
import { scatterArea } from '../../src/solvers/ecoscatter.js';
import { octEncode, octDecode, frameDir } from '../../src/nodes/impostor.js';
import { tempDir } from './helpers.js';

let reason = null;
try { await getGpu(); } catch (e) { reason = `no WebGPU here: ${e.message}`; }
after(closeGpu);

test('hemi-octahedral views: there and back, frames on the upper hemisphere, neighbours close', () => {
  for (const d of [[0, 1, 0], [1, 0, 0], [0.3, 0.8, -0.5], [-0.7, 0.1, 0.7], [0.01, 0.02, -1]]) {
    const l = Math.hypot(...d), u = d.map(v => v / l), back = octDecode(...octEncode(u));
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(back[c] - u[c]) < 1e-9, `${u} -> ${back}`);
  }
  const N = 8;
  for (let b = 0; b < N; b++) for (let a = 0; a < N; a++) {
    const d = frameDir(a, b, N); assert.ok(d[1] >= 0 && Math.abs(Math.hypot(...d) - 1) < 1e-9);
    if (a + 1 < N) { const e = frameDir(a + 1, b, N), ang = Math.acos(Math.min(1, d[0] * e[0] + d[1] * e[1] + d[2] * e[2])); assert.ok(ang < 0.5, `frames ${a},${b} and ${a + 1},${b} ${ang.toFixed(2)} rad apart`); }
  }
});

test('the GPU forest has ecoscatter\'s trees', { skip: reason ?? false }, async () => {
  const { hash01Node, siteNode } = await import('../../src/nodes/forest.js');
  const seed = 78, spacing = 3.6, jitter = 0.85, clump = { size: 30, amount: 0.5 }, dens = 0.07;
  const cells = []; for (let k = -12; k < 30; k++) for (let i = -20; i < 25; i++) cells.push(i, k, 0);
  const { values } = await cook(graph('t', g => {
    const pts = g.generate('cells', { params: { cells }, code: ({ params }) => ({ P: params.cells }) });
    g.kernel('sites', pts, { reads: ['P'], writes: { h: 'f32x4', s: 'f32x4', t: 'f32x2' }, code: (T, a) => {
      const i = T.int(T.round(a.P.x)), k = T.int(T.round(a.P.y));
      a.h.assign(T.vec4(hash01Node(seed, i, k, 1), hash01Node(seed, i, k, 3), hash01Node(seed, i, k, 6), hash01Node(seed, i.negate(), k.mul(7), 9)));
      const s = siteNode({ i, k, spacing, jitter, seed, density: () => T.float(dens), clump });
      a.s.assign(T.vec4(s.xz.x, s.xz.y, T.select(s.keep, T.float(1), T.float(0)), s.u));
      a.t.assign(T.vec2(s.scale, s.turn));
    } });
  }), { cacheDir: tempDir() });
  const H = values.get('sites').points.data('h'), S = values.get('sites').points.data('s'), Tt = values.get('sites').points.data('t');
  // the hash, bit for bit (to float32's rounding of the quotient)
  for (let q = 0; q < cells.length / 3; q++) {
    const i = cells[q * 3], k = cells[q * 3 + 1];
    const want = [hash01(seed, i, k, 1), hash01(seed, i, k, 3), hash01(seed, i, k, 6), hash01(seed, -i, k * 7, 9)];
    for (let c = 0; c < 4; c++) assert.ok(Math.abs(H[q * 4 + c] - want[c]) < 1e-6, `hash ${i},${k}[${c}]: gpu ${H[q * 4 + c]} vs js ${want[c]}`);
  }
  // the sites: those the GPU keeps are exactly those ecoscatter places, at the same points, with the same species hash
  const r = scatterArea({ x0: -20 * spacing, z0: -12 * spacing, x1: 25 * spacing, z1: 30 * spacing, spacing, jitter, seed, clump, density: () => dens, pick: (x, z, u) => Math.min(9, Math.floor(u * 10)) });
  const cpu = new Map(); for (let j = 0; j < r.count; j++) cpu.set(`${Math.floor(r.x[j] / spacing)},${Math.floor(r.z[j] / spacing)}`, j);
  let kept = 0;
  for (let q = 0; q < cells.length / 3; q++) {
    const key = `${cells[q * 3]},${cells[q * 3 + 1]}`, j = cpu.get(key);
    if (S[q * 4 + 2] > 0.5) {
      kept++; assert.ok(j !== undefined, `the GPU keeps ${key}, ecoscatter does not`);
      assert.ok(Math.abs(S[q * 4] - r.x[j]) < 1e-3 && Math.abs(S[q * 4 + 1] - r.z[j]) < 1e-3, `${key} at the same place`);
      assert.equal(Math.min(9, Math.floor(S[q * 4 + 3] * 10)), r.species[j], `${key}: the same species`);
      assert.ok(Math.abs(Tt[q * 2] - r.scale[j]) < 1e-5 && Math.abs(Tt[q * 2 + 1] - r.turn[j]) < 1e-4, `${key}: the same size and turn`);
    } else assert.ok(j === undefined, `ecoscatter keeps ${key}, the GPU does not`);
  }
  assert.equal(kept, r.count); assert.ok(kept > 200, `a forest (${kept} trees)`);
});
