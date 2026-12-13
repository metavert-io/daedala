// lsystem, coral, and colonize's growth forms.
// - An L-system rewrites as its rules say and the turtle draws it: F -> F[+F]F twice is nine steps, its main stem four high.
// - Stochastic rules follow the seed (same seed, same plant; another seed, another).
// - colonize held to a plane stays in it; told to flatten, it spreads level above that height; given a surface, it creeps
//   along it at the offset.
// - Coral forms: a fan lies across the current; a table is far wider than tall; staghorn stands about its size; a crust
//   hugs the rock; whips are tall and thin. Encrusting without rock is refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { expand, turtle } from '../../src/ops/coral.js';
import { rejectsWith, tempDir } from './helpers.js';

const run = async build => (await cook(graph('t', build), { cacheDir: tempDir() })).values;
const pts = g => Array.from({ length: g.pointCount }, (_, i) => [g.P[i * 3], g.P[i * 3 + 1], g.P[i * 3 + 2]]);

test('an L-system: rewriting and the turtle', async () => {
  assert.equal(expand('F', { F: 'F[+F]F' }, 2), 'F[+F]F[+F[+F]F]F[+F]F');
  const t = turtle(expand('F', { F: 'F[+F]F' }, 2), { angle: 30, step: 0.5 });
  assert.equal(t.P.length, 10);
  assert.ok(Math.abs(Math.max(...t.P.map(p => p[1])) - 2) < 1e-9, 'the main stem: four steps of half a metre');
  for (let i = 1; i < t.P.length; i++) { const a = t.P[i], b = t.P[t.parent[i]]; assert.ok(Math.abs(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) - 0.5) < 1e-9); }
  const r = { A: [[0.5, 'FA'], [0.5, 'F[+A]A']] };
  assert.equal(expand('A', r, 8, 4), expand('A', r, 8, 4));
  assert.notEqual(expand('A', r, 8, 4), expand('A', r, 8, 5));
  const v = await run(g => g.lsystem('l', { axiom: 'F', rules: { F: 'F[&F]F' }, iterations: 3, step: 0.1 }));
  assert.equal(v.get('l').pointCount, 28); assert.equal(v.get('l').detail.lsystem.nodes, 28);
  await rejectsWith('setting_type', () => run(g => g.lsystem('l', { rules: { FF: 'F' } })));
});

test('colonize: in a plane, level above a height, along a surface', async () => {
  const seed = g => g.generate('s', { code: () => ({ P: [0, 0, 0, 0, 0.05, 0], attribs: { parent: { type: 'i32', data: [-1, 0] } } }) });
  const cloud = g => g.generate('a', { code: ({ randf }) => { const P = []; for (let i = 0; i < 600; i++) P.push((randf(i) - 0.5) * 1.5, randf(i + 0.5) * 1.2, (randf(i + 0.25) - 0.5) * 1.5); return { P }; } });
  const v = await run(g => {
    g.colonize('planar', [seed(g), cloud(g)], { step: 0.03, influence: 0.6, reach: 0.05, iterations: 80, plane: [1, 0, 1] });
    g.colonize('flat', [g.generate('s2', { code: () => ({ P: [0, 0, 0, 0, 0.3, 0], attribs: { parent: { type: 'i32', data: [-1, 0] } } }) }), g.generate('a2', { code: ({ randf }) => { const P = []; for (let i = 0; i < 800; i++) P.push((randf(i) - 0.5) * 2, 0.3 + randf(i + 0.5) * 0.6, (randf(i + 0.25) - 0.5) * 2); return { P }; } })], { step: 0.03, influence: 0.6, reach: 0.05, iterations: 80, flatten: 0.3, flattenStrength: 1 });
    const ball = g.sdf('ball', g.sphere('rock', { radius: 1, rows: 32, cols: 64 }), { dx: 0.05, padding: 0.3 });
    g.colonize('creep', [g.generate('s3', { code: () => ({ P: [0, 1.02, 0, 0.02, 1.02, 0], attribs: { parent: { type: 'i32', data: [-1, 0] } } }) }), g.generate('a3', { code: ({ randf }) => { const P = []; for (let i = 0; i < 500; i++) { const a = randf(i) * 6.28, r = randf(i + 0.5) * 0.9; P.push(Math.cos(a) * r, 1.0, Math.sin(a) * r); } return { P }; } }), ball], { step: 0.03, influence: 0.5, reach: 0.05, iterations: 60, surfaceOffset: 0.02 });
  });
  const pl = pts(v.get('planar')); assert.ok(pl.length > 60);
  for (const [x, , z] of pl) assert.ok(Math.abs(x + z) / Math.SQRT2 < 1e-5, 'in the plane x + z = 0');
  const fl = pts(v.get('flat')); assert.ok(fl.length > 60);
  assert.ok(Math.max(...fl.map(p => p[1])) < 0.36, `level above 0.3: highest ${Math.max(...fl.map(p => p[1]))}`);
  assert.ok(Math.max(...fl.map(p => Math.hypot(p[0], p[2]))) > 0.6, 'and spread wide');
  const cr = pts(v.get('creep')); assert.ok(cr.length > 40);
  for (const p of cr.slice(2)) assert.ok(Math.abs(Math.hypot(...p) - 1.02) < 0.012, `on the rock's surface: ${Math.hypot(...p)}`);
});

test('coral forms: fan across the current, table wide, staghorn its size, crust on the rock, whips thin', async () => {
  const v = await run(g => {
    g.coral('fan', { form: 'fan', size: 1, current: [0, 0, 1], seed: 2 });
    g.coral('table', { form: 'tabular', size: 0.8, seed: 2, output: 'graph' });
    g.coral('stag', { form: 'branching', size: 0.8, seed: 7 });
    g.coral('whip', { form: 'whip', size: 1.2, seed: 2 });
    const rock = g.sdf('rock', g.sphere('r', { radius: 1, rows: 32, cols: 64 }), { dx: 0.05, padding: 0.4 });
    g.coral('crust', [g.points('on', { positions: [[0, 1.02, 0]] }), rock], { form: 'encrusting', size: 0.5, seed: 2, output: 'graph' });
  });
  const fan = pts(v.get('fan'));
  assert.ok(Math.max(...fan.map(p => Math.abs(p[2]))) < 1e-4, 'a fan lies across a current along z');
  assert.ok(v.get('fan').detail.coral.height > 0.8 && v.get('fan').detail.coral.width > 0.8, JSON.stringify(v.get('fan').detail.coral));
  const t = v.get('table').detail.coral; assert.ok(t.width > 3 * t.height, JSON.stringify(t));
  const s = v.get('stag').detail.coral; assert.ok(s.height > 0.5 && s.height < 1.1 && s.branches > 8, JSON.stringify(s));
  const w = v.get('whip').detail.coral; assert.ok(w.height > 1 && w.width < w.height, JSON.stringify(w));
  for (const p of pts(v.get('crust')).slice(2)) assert.ok(Math.abs(Math.hypot(...p) - 1.02) < 0.012);
  await rejectsWith('missing_input', () => run(g => g.coral('c', { form: 'encrusting' })));
});

// - A fan's lattice: bridges fuse neighbouring branches into a net (every bridge short, in the fan's plane, between two
//   branches that do not already meet); patchy growth makes its net denser in some parts than others.
// - Polyps: along the branches at the spacing (their count about the branches' length over it, twice for a fan's two faces),
//   each on the branch's surface, standing out square to the branch; a fan's across its plane; a soft coral's only at its
//   twigs' tips; in a random order.
test('a fan\'s lattice and patchy growth; polyps on fans, whips and soft corals', async () => {
  const v = await run(g => {
    const plain = g.coral('plain', { form: 'fan', size: 1, current: [0, 0, 1], seed: 2 });
    const net = g.coral('net', { form: 'fan', size: 1, current: [0, 0, 1], seed: 2, lattice: 0.8 });
    g.coral('patchy', { form: 'fan', size: 1, current: [0, 0, 1], seed: 2, patchy: 0.9, output: 'graph' });
    g.coral('even', { form: 'fan', size: 1, current: [0, 0, 1], seed: 2, output: 'graph' });
    g.polyps('fp', net, { faces: 'plane', spacing: 0.01 });
    g.polyps('wp', g.coral('whip', { form: 'whip', size: 1.2, seed: 2 }), { spacing: 0.01 });
    g.polyps('sp', g.coral('soft', { form: 'bushy', size: 0.45, seed: 43, density: 0.3 }), { tips: 0.3, spacing: 0.006 });
    g.polyps('ordered', plain, { faces: 'plane', spacing: 0.01, shuffle: false });
  });
  const net = v.get('net'), bridges = net.detail.coral.bridges;
  assert.ok(bridges > 40 && v.get('plain').detail.coral.bridges === 0, `bridges ${bridges}`);
  const br = net.prims.data('bridge');
  for (let p = 0; p < net.primCount; p++) if (br[p] === 1) {
    const ids = Array.from(net.vertPoint.subarray(net.primStart[p], net.primStart[p + 1])), a = ids[0], b = ids[ids.length - 1];
    const d = Math.hypot(net.P[a * 3] - net.P[b * 3], net.P[a * 3 + 1] - net.P[b * 3 + 1], net.P[a * 3 + 2] - net.P[b * 3 + 2]);
    assert.ok(d < 0.046 && Math.abs(net.P[a * 3 + 2]) < 1e-4 && Math.abs(net.P[b * 3 + 2]) < 1e-4, `bridge ${p}: ${d} long`);
  }
  // patchy: the attraction points' density over the fan varies more (the spread of counts in cells across it)
  const spread = g => { const c = new Map(); for (let i = 0; i < g.pointCount; i++) { const k = `${Math.floor(g.P[i * 3] / 0.2)},${Math.floor(g.P[i * 3 + 1] / 0.2)}`; c.set(k, (c.get(k) ?? 0) + 1); } const n = [...c.values()], m = n.reduce((a, b) => a + b, 0) / n.length; return Math.sqrt(n.reduce((a, b) => a + (b - m) ** 2, 0) / n.length) / m; };
  assert.ok(spread(v.get('patchy')) > 1.15 * spread(v.get('even')), `patchy ${spread(v.get('patchy'))}, even ${spread(v.get('even'))}`);
  // polyps: about the length over the spacing (twice, for a fan's two faces), on the surface, square to the branch
  const fp = v.get('fp'), d = fp.detail.polyps;
  assert.ok(Math.abs(d.count - 2 * d.length / 0.01) < 0.12 * d.count, `fan polyps ${d.count} for ${d.length} m`);
  const N = fp.points.data('N');
  let across = 0; for (let i = 0; i < fp.pointCount; i++) across += Math.abs(N[i * 3 + 2]) / fp.pointCount;
  assert.ok(across > 0.75 && Math.abs(Math.abs(d.normal[2]) - 1) < 1e-3, `a fan's polyps face across its plane: mean |Nz| ${across}`);
  const wp = v.get('wp'), wr = wp.points.data('radius'), wn = wp.points.data('N');
  assert.ok(wp.pointCount > 0.9 * wp.detail.polyps.length / 0.01, 'whips polyped all round');
  let upish = 0; for (let i = 0; i < wp.pointCount; i++) upish += Math.abs(wn[i * 3 + 1]) / wp.pointCount;
  assert.ok(upish < 0.45 && wr.every(r => r > 0), `a whip's polyps stand out square to its upright stems: mean |Ny| ${upish}`);
  const sp = v.get('sp'), al = sp.points.data('along');
  assert.ok(sp.pointCount > 100 && al.every(a => a >= 0.7 - 1e-6), 'a soft coral\'s polyps only at its tips');
  const ord = v.get('ordered').points.data('curve'), shuf = v.get('fp').points.data('curve');
  let ascending = 0, jumps = 0; for (let i = 1; i < 500; i++) { if (ord[i] >= ord[i - 1]) ascending++; if (shuf[i] !== shuf[i - 1]) jumps++; }
  assert.ok(ascending === 499 && jumps > 400, `in a random order: ${jumps} changes of branch in 500`);
});
