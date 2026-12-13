// icicles: lengths follow the drip rate (none without water, longest at the peak, shorter where it runs fast), every icicle a
// closed mesh wound outward, one per dripping point, scaled by the cold.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { icicleLength } from '../../src/ops/ice.js';
import { tempDir } from './helpers.js';

const RATES = [0, 0.25, 0.5, 1, 2, 4, 12];
const drips = (g, cold = null) => g.generate('drips', { params: { rates: RATES, cold }, code: ({ params }) => ({
  P: params.rates.flatMap((_, k) => [k * 0.2, 1, 0]),
  attribs: { rate: { type: 'f32', data: params.rates }, ...(params.cold ? { cold: { type: 'f32', data: params.cold } } : {}) },
}) });
const run = async (settings, cold = null) => (await cook(graph('ice', g => { g.output(g.icicles('ice', drips(g, cold), settings)); }), { cacheDir: tempDir() })).values.get('ice');

test('lengths follow the drip rate: none dry, longest at the peak, shorter where the water runs fast; one icicle per drip that grows one', async () => {
  const s = { peak: 1, length: 0.3, jitter: 0, lean: 0, minLength: 0.01 }, out = await run(s);
  const P = out.P, which = out.points.data('icicle'), along = out.points.data('along'), rate = out.points.data('rate');
  const want = RATES.map(r => icicleLength(r, { length: 0.3, peak: 1 })).filter(L => L >= 0.01);
  assert.equal(out.detail.icicles.count, want.length);
  assert.deepEqual(want.map(L => +L.toFixed(4)), [0.1588, 0.2473, 0.3, 0.2207, 0.0597].map(v => +v.toFixed(4)), 'the rule: L = length x e^(1 - x)');
  for (let k = 0; k < want.length; k++) {
    let top = -Infinity, bottom = Infinity;
    for (let i = 0; i < out.pointCount; i++) if (which[i] === k) { top = Math.max(top, P[i * 3 + 1]); bottom = Math.min(bottom, P[i * 3 + 1]); if (along[i] === 1) assert.ok(rate[i] > 0); }
    assert.ok(Math.abs(top - 1) < 1e-6 && Math.abs((top - bottom) - want[k]) < 1e-5, `icicle ${k}: from ${top} down ${(top - bottom).toFixed(4)} m, want ${want[k].toFixed(4)}`);
  }
  assert.ok(Math.abs(out.detail.icicles.longest - 0.3) < 1e-9);
});

test('every icicle is a closed mesh wound outward (each edge in two triangles, opposite ways; positive volume)', async () => {
  const out = await run({ peak: 1, length: 0.25, jitter: 0.3, lean: 0.1, seed: 4 }), P = out.P, vp = out.vertPoint, st = out.primStart, which = out.points.data('icicle');
  const edges = new Map(); const vol = new Float64Array(out.detail.icicles.count);
  for (let f = 0; f < out.primCount; f++) {
    const a = vp[st[f]], b = vp[st[f] + 1], c = vp[st[f] + 2]; assert.equal(st[f + 1] - st[f], 3);
    for (const [u, v] of [[a, b], [b, c], [c, a]]) { const k = u + ',' + v; assert.ok(!edges.has(k), `edge ${k} twice the same way`); edges.set(k, 1); }
    const A = [P[a * 3], P[a * 3 + 1], P[a * 3 + 2]], B = [P[b * 3], P[b * 3 + 1], P[b * 3 + 2]], C = [P[c * 3], P[c * 3 + 1], P[c * 3 + 2]];
    vol[which[a]] += (A[0] * (B[1] * C[2] - B[2] * C[1]) - A[1] * (B[0] * C[2] - B[2] * C[0]) + A[2] * (B[0] * C[1] - B[1] * C[0])) / 6;
  }
  for (const k of edges.keys()) { const [u, v] = k.split(','); assert.ok(edges.has(v + ',' + u), `edge ${k} has no twin`); }
  for (const v of vol) assert.ok(v > 0, `an icicle's volume ${v}`);
});

test('the cold scales them: none above freezing, half as long at half the cold (and per point)', async () => {
  const s = { peak: 1, length: 0.3, jitter: 0, lean: 0, minLength: 0 };
  assert.equal((await run({ ...s, cold: 0 })).detail.icicles.count, 0);
  const half = await run({ ...s, cold: 0.5 }), full = await run(s);
  assert.ok(Math.abs(half.detail.icicles.totalLength * 2 - full.detail.icicles.totalLength) < 1e-9);
  const some = await run(s, RATES.map((_, k) => (k % 2 ? 1 : 0)));
  assert.equal(some.detail.icicles.count, 3, 'only the points with cold 1 that drip (rates 0.25, 1, 4)');
});
