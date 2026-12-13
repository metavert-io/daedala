// moss.
// - A hair-cap clump: the shoots asked for (and two thirds as many short ones filling in), thirty leaves each, as tall as a
//   hair-cap is; spore capsules only on the shoots that carry them.
// - Drying folds the leaves up against the stem (a shoot seen from above is far narrower) and turns them to straw.
// - A cushion clump is as high as its dome; feather moss lies low; every point has a colour and a shade in range.
// - A patch covers its tile (shoots near an edge reach a little past it, to be wrapped), with the density asked for, and
//   is the same every run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { tempDir } from './helpers.js';

const run = async build => (await cook(graph('t', build), { cacheDir: tempDir() })).values;
const parts = g => { const p = g.points.data('part'), c = [0, 0, 0, 0, 0]; for (const v of p) c[v]++; return c; };

test('a hair-cap clump: its shoots, its leaves, its capsules', async () => {
  const v = await run(g => { g.moss('plain', { kind: 'haircap', shoots: 30, seed: 1 }); g.moss('spores', { kind: 'haircap', shoots: 30, capsules: 4, seed: 1 }); });
  const a = v.get('plain'), b = v.get('spores');
  assert.equal(a.detail.moss.shoots, 30 + 20, 'thirty shoots and twenty short ones between');
  assert.equal(a.primCount, 50 * (30 * 3 + 2 * 3 * 2), 'thirty leaves of three triangles and a crossed stem of six, per shoot');
  assert.ok(a.detail.moss.top > 0.015 && a.detail.moss.top < 0.04, `as tall as hair-cap: ${a.detail.moss.top} m`);
  assert.equal(parts(a)[3], 0, 'no capsules unless asked');
  assert.equal(parts(b)[3], 4 * 7 * 6, 'four capsules: seven rings of six points each');
  assert.ok(b.detail.moss.top > a.detail.moss.top + 0.01, 'the capsules stand on stalks above the shoots');
  const shade = a.points.data('shade'), Cd = a.points.data('Cd');
  for (let i = 0; i < a.pointCount; i++) { assert.ok(shade[i] > 0 && shade[i] <= 1); for (let c = 0; c < 3; c++) assert.ok(Cd[i * 3 + c] >= 0 && Cd[i * 3 + c] < 1); }
});

test('drying folds the leaves up and turns them to straw', async () => {
  const v = await run(g => { g.moss('fresh', { kind: 'haircap', shoots: 1, seed: 3 }); g.moss('dried', { kind: 'haircap', shoots: 1, dry: [1, 1], seed: 3 }); });
  // how far the leaves reach from the stem's own line (from its foot to its top)
  const spread = geo => {
    const P = geo.P, part = geo.points.data('part'); let lo = null, hi = null;
    for (let i = 0; i < geo.pointCount; i++) if (part[i] === 1) { if (!lo || P[i * 3 + 1] < lo[1]) lo = [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]; if (!hi || P[i * 3 + 1] > hi[1]) hi = [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]; }
    const a = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]], l = Math.hypot(...a), u = a.map(x => x / l); let m = 0;
    for (let i = 0; i < geo.pointCount; i++) if (part[i] === 0) { const d = [P[i * 3] - lo[0], P[i * 3 + 1] - lo[1], P[i * 3 + 2] - lo[2]], t = d[0] * u[0] + d[1] * u[1] + d[2] * u[2]; m = Math.max(m, Math.hypot(d[0] - u[0] * t, d[1] - u[1] * t, d[2] - u[2] * t)); }
    return m;
  };
  const straw = geo => { const C = geo.points.data('Cd'), part = geo.points.data('part'); let r = 0, gg = 0; for (let i = 0; i < geo.pointCount; i++) if (part[i] === 0) { r += C[i * 3]; gg += C[i * 3 + 1]; } return r / gg; };
  const f = v.get('fresh'), d = v.get('dried');
  assert.ok(spread(f) > 1.6 * spread(d), `seen from above: ${spread(f).toFixed(4)} m fresh, ${spread(d).toFixed(4)} m dry`);
  assert.ok(straw(d) > 1.6 * straw(f), `red over green: ${straw(f).toFixed(2)} fresh, ${straw(d).toFixed(2)} dry`);
});

test('a cushion is as high as its dome; feather moss lies low', async () => {
  const v = await run(g => { g.moss('c', { kind: 'cushion', domes: [[0, 0.02, 0.015]], seed: 4 }); g.moss('f', { kind: 'feather', rise: [0.05, 0.2], seed: 5 }); });
  const c = v.get('c').detail.moss, f = v.get('f').detail.moss;
  assert.ok(c.top > 0.015 && c.top < 0.02, `the dome 1.5 cm high and its velvet: ${c.top}`);
  assert.ok(c.bounds[1][0] < 0.0235 && c.bounds[0][0] > -0.0235, 'and 2 cm in radius (and its velvet)');
  assert.ok(parts(v.get('c'))[4] > 0, 'a body under the velvet');
  assert.ok(f.top < 0.018, `low fronds stay low: ${f.top}`);
});

test('a patch covers its tile, at its density, the same every run', async () => {
  const build = g => g.moss('p', { kind: 'feather', form: 'patch', width: 0.12, seed: 6 });
  const a = (await run(build)).get('p'), b = (await run(build)).get('p'), m = a.detail.moss;
  assert.deepEqual(Array.from(a.P), Array.from(b.P));
  assert.equal(m.shoots, Math.round(12 * 12 * 1.45), 'fronds by area');
  assert.ok(m.bounds[0][0] < 0.005 && m.bounds[1][0] > 0.115 && m.bounds[0][2] < 0.005 && m.bounds[1][2] > 0.115, 'over the whole tile');
  assert.ok(m.bounds[0][0] > -0.1 && m.bounds[1][0] < 0.22, 'reaching past its edges by less than two fronds');
  // shoots cover the tile evenly: points of leaves in each quarter
  const P = a.P, part = a.points.data('part'), q = [0, 0, 0, 0];
  for (let i = 0; i < a.pointCount; i++) if (part[i] === 0 && P[i * 3] >= 0 && P[i * 3] < 0.12 && P[i * 3 + 2] >= 0 && P[i * 3 + 2] < 0.12) q[(P[i * 3] < 0.06 ? 0 : 1) + (P[i * 3 + 2] < 0.06 ? 0 : 2)]++;
  const mean = q.reduce((s, x) => s + x, 0) / 4; for (const x of q) assert.ok(Math.abs(x / mean - 1) < 0.3, `quarters ${q.join(', ')}`);
});
