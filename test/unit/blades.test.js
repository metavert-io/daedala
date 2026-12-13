// blades: grass and iris leaves from root points.
// - One blade per root, rows x cols points each, in record order (blade after blade, row by row), quads between.
// - The V: the keel lies fold half-widths behind the line between the edges, at every row.
// - Length is measured along the blade: the midline's length is the length asked for, arching or not.
// - Untwisted, the blade's across direction stays level; a quarter turn of twist turns the tip a quarter turn from the foot.
// - Profiles: a sword is widest at the foot, grass a third of the way up.
// - Dead blades lie on the ground (or float on the floor level), never below it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { rejectsWith, tempDir } from './helpers.js';

const run = async build => (await cook(graph('t', build), { cacheDir: tempDir() })).values;
const roots = (g, name, pts, attribs = {}) => g.generate(name, { params: { pts, attribs }, code: ({ params: p }) => ({ P: p.pts.flat(), attribs: p.attribs }) });
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], len = v => Math.hypot(...v);
const pt = (g, i) => [g.P[i * 3], g.P[i * 3 + 1], g.P[i * 3 + 2]];

test('one blade per root, rows x cols points in record order, quads between', async () => {
  const v = await run(g => {
    const r = roots(g, 'r', [[0, 0, 0], [1, 0, 0], [0, 0, 1], [2, 0.5, 2]]);
    g.blades('b3', r, { rows: 6, cols: 3 }); g.blades('b2', r, { rows: 4, cols: 2 });
  });
  const b3 = v.get('b3'), b2 = v.get('b2');
  assert.equal(b3.pointCount, 4 * 6 * 3); assert.equal(b3.primCount, 4 * 5 * 2); assert.equal(b3.detail.blades.blades, 4);
  assert.equal(b2.pointCount, 4 * 4 * 2); assert.equal(b2.primCount, 4 * 3 * 1);
  const id = b3.points.data('blade'), row = b3.points.data('row'), uv = b3.points.data('uv');
  for (let i = 0; i < b3.pointCount; i++) { assert.equal(id[i], Math.floor(i / 18)); assert.equal(row[i], Math.floor((i % 18) / 3)); assert.equal(uv[i * 2], (i % 3) / 2); }
  // the first row of each blade sits on its root
  const R = [[0, 0, 0], [1, 0, 0], [0, 0, 1], [2, 0.5, 2]];
  for (let b = 0; b < 4; b++) { const mid = pt(b3, b * 18 + 1); assert.ok(len(sub(mid, R[b])) < 0.02, `blade ${b} starts at ${mid}`); }
});

test('the V: the keel lies fold half-widths behind the edges at every row', async () => {
  const v = await run(g => {
    const r = roots(g, 'r', Array.from({ length: 20 }, (_, i) => [i * 0.1, 0, 0]), { fold: Array.from({ length: 20 }, (_, i) => 0.05 + i * 0.03) });
    g.blades('b', r, { rows: 7, profile: 'grass', twist: 2 });
  });
  const b = v.get('b'), fold = b.points.data('fold');
  for (let k = 0; k < 20; k++) for (let r = 0; r < 7; r++) {
    const o = k * 21 + r * 3, L = pt(b, o), K = pt(b, o + 1), Rr = pt(b, o + 2), half = len(sub(Rr, L)) / 2;
    if (half < 1e-4) continue;
    const mid = [(L[0] + Rr[0]) / 2, (L[1] + Rr[1]) / 2, (L[2] + Rr[2]) / 2], depth = len(sub(K, mid)) / half;
    assert.ok(Math.abs(depth - fold[o]) < 1e-3, `blade ${k} row ${r}: depth ${depth} vs fold ${fold[o]}`);
  }
});

test('length is measured along the blade, arching or not', async () => {
  const v = await run(g => {
    const r = roots(g, 'r', [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]], { length: [0.3, 0.3, 0.5, 0.2], arch: [0, 0.6, 1.2, 1.5] });
    g.blades('b', r, { rows: 41, cols: 2 });
  });
  const b = v.get('b');
  [0.3, 0.3, 0.5, 0.2].forEach((L, k) => {
    let s = 0; for (let r = 1; r < 41; r++) { const o = k * 82 + r * 2, q = k * 82 + (r - 1) * 2; const a = pt(b, o).map((x, c) => (x + pt(b, o + 1)[c]) / 2), c0 = pt(b, q).map((x, c) => (x + pt(b, q + 1)[c]) / 2); s += len(sub(a, c0)); }
    assert.ok(Math.abs(s - L) / L < 0.005, `blade ${k}: midline ${s.toFixed(4)} vs ${L}`);
  });
  // a straight one stands its full length; an arching one lower
  const tipY = k => (b.P[(k * 82 + 80) * 3 + 1] + b.P[(k * 82 + 81) * 3 + 1]) / 2;
  assert.ok(Math.abs(tipY(0) - 0.3) < 1e-4 && tipY(1) < 0.3 && tipY(2) < 0.5 * 0.75, `tips at ${[0, 1, 2].map(tipY)}`);
});

test('untwisted blades stay level across; a quarter turn of twist turns the tip a quarter turn', async () => {
  const v = await run(g => {
    const r = roots(g, 'r', [[0, 0, 0], [1, 0, 0]], { twist: [0, Math.PI / 2], twist0: [0, 0], arch: [0, 0], dir: { type: 'f32x3', data: [1, 0, 0, 1, 0, 0] } });
    g.blades('b', r, { rows: 5, cols: 3, profile: 'strap' });
  });
  const b = v.get('b'), across = (k, r) => { const o = k * 15 + r * 3; const d = sub(pt(b, o + 2), pt(b, o)); return d.map(x => x / len(d)); };
  for (let r = 0; r < 4; r++) assert.ok(Math.abs(across(0, r)[1]) < 1e-6, `untwisted row ${r} across ${across(0, r)}`);   // (row 4 is the tip: a point)
  // three quarters of the way up, three quarters of the quarter turn
  const a0 = across(1, 0), a3 = across(1, 3), dotp = a0[0] * a3[0] + a0[1] * a3[1] + a0[2] * a3[2];
  assert.ok(Math.abs(dotp - Math.cos(0.75 * Math.PI / 2)) < 0.01, `foot ${a0}, row 3 ${a3}, cos ${dotp}`);
});

test('profiles: a sword is widest at the foot, grass a third of the way up', async () => {
  const v = await run(g => {
    const r = roots(g, 'r', [[0, 0, 0]], { arch: [0], twist: [0], twist0: [0] });
    g.blades('sword', r, { profile: 'sword', rows: 11, cols: 2 }); g.blades('grass', r, { profile: 'grass', rows: 11, cols: 2 });
  });
  const widths = b => Array.from({ length: 11 }, (_, r) => len(sub(pt(b, r * 2 + 1), pt(b, r * 2))));
  const sw = widths(v.get('sword')), gr = widths(v.get('grass'));
  assert.equal(sw.indexOf(Math.max(...sw)), 0); assert.ok(sw[10] < 1e-6);
  const gi = gr.indexOf(Math.max(...gr)); assert.ok(gi >= 2 && gi <= 4, `grass widest at row ${gi}: ${gr.map(x => x.toFixed(4))}`);
});

test('dead blades lie on the ground or float on the floor, never below', async () => {
  const v = await run(g => {
    const ground = g.heightfield('ground', { size: [4, 4], dx: 0.05, layers: { height: '0.1 * x' } });
    const r = roots(g, 'r', [[-1, -0.1, 0], [0, 0, 0], [1, 0.1, 0], [-1.5, -0.15, 0.5]], { dead: [1, 1, 1, 1], arch: [2.2, 2.4, 2.0, 2.5] });
    g.blades('b', [r, ground], { rows: 9, length: [0.3, 0.4], floor: -0.12 });
  });
  const b = v.get('b');
  for (let i = 0; i < b.pointCount; i++) { const x = b.P[i * 3], y = b.P[i * 3 + 1], under = Math.max(0.1 * x, -0.12) + 0.006; assert.ok(y >= under - 0.004, `point ${i} at y ${y} below ${under}`); }
  await rejectsWith('attribute_size', () => run(g => g.blades('b', roots(g, 'r', [[0, 0, 0]], { dir: { type: 'f32x2', data: [1, 0] } }), {})));
});
