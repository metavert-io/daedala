// weather: streaks hang under the sills' ends, not on the bare piers between windows; nothing lands in the window openings;
// a longer reach carries the dirt further down; every wall point addresses the atlas, roofs do not; bad input is named.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { MAT } from '../../src/ops/facade.js';
import { tempDir } from './helpers.js';

const run = build => cook(graph('t', build), { cacheDir: tempDir() });
// a 12 x 9 m block, 22 m tall, no shopfronts (every storey has windows), no ledges or units: only the sills drip
const building = (g, weather = {}) => {
  const fp = g.generate('fp', { code: () => ({ P: [0, 0, 0, 12, 0, 0, 12, 0, 9, 0, 0, 9], polys: [[0, 1, 2, 3]] }) });
  const t = g.wrangle('tag', fp, { over: 'prim', writes: { height: 'f32' }, code: ({ n, height }) => { for (let i = 0; i < n; i++) height[i] = 22; } });
  return g.weather('w', g.facade('b', t, { seed: 4, shopfronts: 'none', ledge: { every: 0 }, units: 0, parapet: [0, 0.2] }), { seed: 1, ...weather });
};
// the atlas value of a layer at (u, v) metres on wall id
const at = (w, layer, id, u, v) => {
  const f = w.fields.get('weather'), fr = w.detail.facade.frames[id], [AW, AH] = f.dims, P = w.P, wall = w.points.data('wall'), wuv2 = w.points.data('wuv2');
  // the wall's origin in the atlas, from any of its points: wuv2 * dims - (u, v) / res
  let i = 0; while (wall[i] !== id) i++;
  const x = P[i * 3] - fr.o[0], z = P[i * 3 + 2] - fr.o[2], pu = x * fr.T[0] + z * fr.T[2], pv = P[i * 3 + 1] - fr.o[1], res = 0.08;
  const ax = wuv2[i * 2] * AW - pu / res, ay = wuv2[i * 2 + 1] * AH - pv / res;
  return f.layer(layer)[Math.floor(ay + v / res) * AW + Math.floor(ax + u / res)];
};
// the windows of one wall: [u0, u1, v0] in metres
const windows = (w, id) => {
  const fr = w.detail.facade.frames[id], P = w.P, mat = w.points.data('mat'), wall = w.points.data('wall'), out = new Map();
  for (let p = 0; p < w.primCount; p++) {
    const i = w.vertPoint[w.primStart[p]]; if (mat[i] !== MAT.glass || wall[i] !== id) continue;
    const us = [], vs = []; for (let k = w.primStart[p]; k < w.primStart[p + 1]; k++) { const q = w.vertPoint[k], x = P[q * 3] - fr.o[0], z = P[q * 3 + 2] - fr.o[2]; us.push(x * fr.T[0] + z * fr.T[2]); vs.push(P[q * 3 + 1] - fr.o[1]); }
    out.set(p, [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)]);
  }
  return [...out.values()];
};

test('dirt hangs under the ends of the sills, not on the piers between the windows; none in the openings', async () => {
  const w = (await run(g => building(g))).values.get('w'), win = windows(w, 2);
  assert.ok(win.length >= 10, `windows ${win.length}`);
  let under = 0, pier = 0, inside = 0, n = 0;
  for (const [u0, u1, v0, v1] of win) {
    if (v0 < 1.5) continue;
    under += (at(w, 'dirt', 2, u0 - 0.03, v0 - 0.45) + at(w, 'dirt', 2, u1 + 0.03, v0 - 0.45)) / 2;
    pier += at(w, 'dirt', 2, u0 - 0.6, v0 - 0.45);
    inside += at(w, 'dirt', 2, (u0 + u1) / 2, (v0 + v1) / 2) + at(w, 'wet', 2, (u0 + u1) / 2, (v0 + v1) / 2);
    n++;
  }
  assert.ok(under / n > 0.2 && under > pier * 3, `under the sill ends ${(under / n).toFixed(3)}, on the piers ${(pier / n).toFixed(3)}`);
  assert.ok(inside / n < 0.02, `in the openings ${inside / n}`);
});

test('a longer reach carries the dirt further down the wall', async () => {
  const short = (await run(g => building(g, { reach: 0.6 }))).values.get('w'), long = (await run(g => building(g, { reach: 4 }))).values.get('w');
  const ratio = w => { let near = 0, far = 0; for (const [u0, , v0] of windows(w, 2)) { if (v0 < 4) continue; near += at(w, 'dirt', 2, u0 - 0.03, v0 - 0.2); far += at(w, 'dirt', 2, u0 - 0.03, v0 - 1.0); /* above the head of the window below */ } return far / near; };
  assert.ok(ratio(long) > ratio(short) * 1.5, `far/near: long ${ratio(long).toFixed(3)}, short ${ratio(short).toFixed(3)}`);
});

test('wall points address the atlas; roof points do not', async () => {
  const w = (await run(g => building(g))).values.get('w'), wuv2 = w.points.data('wuv2'), wall = w.points.data('wall'), mat = w.points.data('mat');
  for (let i = 0; i < w.pointCount; i++) {
    if (wall[i] < 0) { assert.equal(wuv2[i * 2], -1); assert.equal(mat[i] === MAT.roof || mat[i] === MAT.roofStuff || mat[i] === MAT.unit || mat[i] === MAT.beacon, true); continue; }
    assert.ok(wuv2[i * 2] >= 0 && wuv2[i * 2] <= 1 && wuv2[i * 2 + 1] >= 0 && wuv2[i * 2 + 1] <= 1);
  }
  assert.equal(w.fields.get('weather').kind, 'atlas');
  assert.equal(w.detail.weather.walls, 4);
});

test('weather wants a facade mesh, and a smoke result with a deposit layer', async () => {
  await assert.rejects(async () => run(g => g.weather('w', g.box('b', {}), {})), e => e.code === 'missing_detail');
  await assert.rejects(async () => run(g => building(g).constructor && g.weather('w2', [g.facade('b2', g.generate('fp2', { code: () => ({ P: [0, 0, 0, 5, 0, 0, 5, 0, 5, 0, 0, 5], polys: [[0, 1, 2, 3]] }) }), {}), g.box('nosmoke', {})], {})), e => e.code === 'missing_layer');
});

test('walls come out the same whichever threads run them (a random stream per wall)', async () => {
  const { createHash } = await import('node:crypto');
  const { encode } = await import('../../src/index.js');
  const once = async threads => {
    process.env.DAEDALA_THREADS = String(threads); process.env.DAEDALA_THREADS_MIN = '0';
    try { return createHash('sha256').update(encode((await run(g => building(g, { drops: 10 }))).values.get('w'))).digest('hex'); }
    finally { delete process.env.DAEDALA_THREADS; delete process.env.DAEDALA_THREADS_MIN; }
  };
  assert.equal(await once(3), await once(1));
});
