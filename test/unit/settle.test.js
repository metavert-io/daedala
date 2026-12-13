// settle: things set on a substrate without passing through each other.
// - A template's spheres hold all its points, and its foot is its lowest points.
// - Two big things asked for the same spot: the second is made smaller or moved, never left overlapping; things too
//   crowded to fit are left out, and the check finds no overlap afterwards.
// - A thing on a slope is tilted toward it (within the limit) so its foot neither floats nor is buried.
// - Fixed things never move nor shrink, and everything else keeps clear of them; fixed things overlapping each other are not
//   counted as overlaps (their author placed them so).
// - The op does all of that on points and templates, and reports it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { fitShape, settle, measure, rotate } from '../../src/solvers/settle.js';
import { tempDir } from './helpers.js';

// a dome 1 m across and 0.5 m high (points over its surface), standing on its origin
const dome = () => { const P = []; for (let i = 0; i <= 12; i++) for (let k = 0; k < 24; k++) { const t = i / 12 * Math.PI / 2, a = k / 24 * 2 * Math.PI; P.push(0.5 * Math.cos(t) * Math.cos(a), 0.5 * Math.sin(t), 0.5 * Math.cos(t) * Math.sin(a)); } for (let k = 0; k < 24; k++) { const a = k / 24 * 2 * Math.PI; P.push(0.25 * Math.cos(a), 0, 0.25 * Math.sin(a)); } return Float32Array.from(P); };

test('a template\'s spheres hold all its points; its foot is its lowest points', () => {
  const P = dome(), sh = fitShape(P, { cells: 4 });
  for (let i = 0; i < P.length / 3; i++) assert.ok(sh.spheres.some(([x, y, z, r]) => Math.hypot(P[i * 3] - x, P[i * 3 + 1] - y, P[i * 3 + 2] - z) <= r + 1e-6), `point ${i} outside every sphere`);
  assert.ok(sh.foot.every(f => f[1] < 0.06), JSON.stringify(sh.foot));
  assert.ok(Math.abs(sh.height - 0.5) < 1e-3 && Math.abs(sh.radius - 0.5) < 1e-3);
});

test('crowded things: made smaller, moved or left out, and none overlap afterwards', () => {
  const sh = [fitShape(dome())], flat = () => 0, things = [];
  // twenty domes asked for within a metre of each other on flat ground
  for (let i = 0; i < 20; i++) things.push({ p: [Math.cos(i) * 0.4, 0, Math.sin(i * 1.3) * 0.4], q: [0, 0, 0, 1], s: 1, shape: 0, minScale: 0.5 });
  const before = measure(things, sh, { ground: flat });
  assert.ok(before.overlaps > 50, `overlaps before: ${before.overlaps}`);
  const { report } = settle(things, sh, { ground: flat, tol: 0.005, seed: 3 });
  assert.equal(report.overlaps, 0, JSON.stringify(report));
  assert.ok(report.kept >= 2 && report.rejected > 0 && report.kept + report.rejected === 20, JSON.stringify(report));
  assert.ok(report.shrunk + report.moved > 0, JSON.stringify(report));
  assert.equal(report.floating, 0); assert.equal(report.buried, 0);
});

test('on a slope a thing is tilted toward it, and its foot neither floats nor is buried', () => {
  const sh = [fitShape(dome())], slope = (x, z) => 0.45 * x;   // about 24 degrees
  const things = [{ p: [0, 0, 0], q: [0, 0, 0, 1], s: 1, shape: 0 }];
  const { report } = settle(things, sh, { ground: slope, maxTilt: 0.6, bury: 0.1, float: 0.02 });
  assert.equal(report.kept, 1); assert.equal(report.floating, 0); assert.equal(report.buried, 0);
  const up = rotate(things[0].q, [0, 1, 0]);
  assert.ok(things[0].tilted && up[0] < -0.2, `up ${up}`);
  // and on a cliff past the limit, it is left out
  const cliff = settle([{ p: [0, 0, 0], q: [0, 0, 0, 1], s: 1, shape: 0, minScale: 1 }], sh, { ground: (x, z) => 5 * x, maxTilt: 0.3, jitter: 0 });
  assert.equal(cliff.report.kept, 0);
});

test('fixed things never move nor shrink; the others keep clear of them', () => {
  const sh = [fitShape(dome())], flat = () => 0;
  const things = [{ p: [0, 0, 0], q: [0, 0, 0, 1], s: 1.5, shape: 0, fixed: 1 }, { p: [0.2, 0, 0], q: [0, 0, 0, 1], s: 1, shape: 0, priority: 5 }];
  const { report } = settle(things, sh, { ground: flat, seed: 1 });
  assert.deepEqual(things[0].p, [0, 0, 0]); assert.equal(things[0].s, 1.5);
  assert.equal(report.overlaps, 0, JSON.stringify(report));
  // two fixed things overlapping are the author's doing: not counted
  assert.equal(measure([{ p: [0, 0, 0], q: [0, 0, 0, 1], s: 1, shape: 0, fixed: true }, { p: [0.3, 0, 0], q: [0, 0, 0, 1], s: 1, shape: 0, fixed: true }], sh).overlaps, 0);
});

test('the op: points and templates in, settled points out, with its report', async () => {
  const pts = Array.from({ length: 30 }, (_, i) => [(i % 6) * 0.35, 0, Math.floor(i / 6) * 0.35]);
  const { values } = await cook(graph('t', g => {
    const ground = g.heightfield('ground', { size: [6, 6], dx: 0.1, layers: { height: 0 } });
    const tpl = g.sphere('ball', { radius: 0.3, center: [0, 0.3, 0], rows: 8, cols: 12 });
    const c = g.wrangle('cands', g.points('p', { positions: pts }), { writes: { scale: 'f32' }, code: ({ n, scale }) => { for (let i = 0; i < n; i++) scale[i] = 1; } });
    g.settle('settled', [c, ground, tpl], { tol: 0.005 });
  }), { cacheDir: tempDir() });
  const out = values.get('settled'), d = out.detail.settle;
  assert.equal(d.candidates, 30); assert.equal(d.overlaps, 0); assert.ok(d.kept < 30 && d.kept >= 6, JSON.stringify(d));
  assert.equal(out.points.data('orient').length, out.pointCount * 4);
  assert.equal(d.floating, 0); assert.equal(d.buried, 0);
});
