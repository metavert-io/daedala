// ecoscatter (src/solvers/ecoscatter.js and the op): density, spacing, species shares, tiles that agree.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scatterArea, pickSpecies, SPECIES, ECOSYSTEMS } from '../../src/solvers/ecoscatter.js';
import { graph, cook } from '../../src/index.js';
import { tempDir } from './helpers.js';

test('the density asked for is the density placed (to 2%), none where it is zero', () => {
  const r = scatterArea({ x0: 0, z0: 0, x1: 2000, z1: 2000, spacing: 4, seed: 3, density: x => (x < 1000 ? 0.03 : 0) });
  const want = 0.03 * 1000 * 2000;
  assert.ok(Math.abs(r.count - want) / want < 0.02, `${r.count} vs ${want}`);
  for (let i = 0; i < r.count; i++) assert.ok(r.x[i] < 1000 + 4, 'nothing where the density is zero');
});

test('no two plants closer than spacing x (1 - jitter)', () => {
  const s = 5, jit = 0.6, r = scatterArea({ x0: 0, z0: 0, x1: 300, z1: 300, spacing: s, jitter: jit, seed: 9, density: () => 1 });
  const grid = new Map(); for (let i = 0; i < r.count; i++) { const k = `${Math.floor(r.x[i] / s)},${Math.floor(r.z[i] / s)}`; grid.set(k, i); }
  let worst = Infinity;
  for (let i = 0; i < r.count; i++) for (let j = i + 1; j < Math.min(r.count, i + 200); j++) worst = Math.min(worst, Math.hypot(r.x[i] - r.x[j], r.z[i] - r.z[j]));
  assert.ok(worst >= s * (1 - jit) - 1e-9, `closest ${worst}`);
});

test('tiles agree: two halves are the whole', () => {
  const o = { spacing: 3, seed: 5, density: (x, z) => 0.05 * (0.5 + 0.5 * Math.sin(x / 50) * Math.cos(z / 70)) };
  const whole = scatterArea({ ...o, x0: -100, z0: -100, x1: 100, z1: 100 });
  const a = scatterArea({ ...o, x0: -100, z0: -100, x1: 13.7, z1: 100 }), b = scatterArea({ ...o, x0: 13.7, z0: -100, x1: 100, z1: 100 });
  assert.equal(a.count + b.count, whole.count);
  const key = (r, i) => `${r.x[i].toFixed(4)},${r.z[i].toFixed(4)},${r.species[i]}`;
  const set = new Set(Array.from({ length: whole.count }, (_, i) => key(whole, i)));
  for (const r of [a, b]) for (let i = 0; i < r.count; i++) assert.ok(set.has(key(r, i)));
});

test('species follow the biome shares', () => {
  const counts = new Array(SPECIES.length).fill(0), n = 20000;
  for (let i = 0; i < n; i++) counts[pickSpecies(6, (i + 0.5) / n)]++;
  for (const [name, share] of ECOSYSTEMS[6]) assert.ok(Math.abs(counts[SPECIES.indexOf(name)] / n - share) < 0.001, name);
  assert.equal(pickSpecies(0, 0.5), -1);
});

test('ecoscatter op: plants on the ground, by biome', async () => {
  const G = graph('eco', g => {
    const f = g.heightfield('f', { size: [400, 400], dx: 4, layers: { height: '0.05 * x', vegetation: 'x > 0', biome: '4 + 2 * (z > 0)' } });
    g.ecoscatter('trees', f, { maxDensity: 0.04, spacing: 4 });
  });
  const t = (await cook(G, { cacheDir: tempDir(), force: true })).values.get('trees');
  const P = t.P, sp = t.points.data('species');
  assert.ok(t.detail.ecoscatter.count > 0.9 * 0.04 * 200 * 400 && t.detail.ecoscatter.count < 1.1 * 0.04 * 200 * 400);
  for (let i = 0; i < t.pointCount; i++) { assert.ok(P[i * 3] > -4); assert.ok(Math.abs(P[i * 3 + 1] - 0.05 * P[i * 3]) < 0.21); const name = SPECIES[sp[i]]; if (P[i * 3 + 2] > 2) assert.ok(['spruce', 'fir', 'pine', 'birch'].includes(name), name); }
});
