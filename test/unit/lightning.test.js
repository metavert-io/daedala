// lightning: the stepped leader by the dielectric breakdown model, strikes by the electrogeometric model, the lightning op.
// Measured when written (M-series Mac under load, Node 22):
// - A 45 m snag under the middle of the cloud (cloud base 400 m, leaders setting out within 30 m of the middle, 30 kA) takes
//   29 of 40 strikes (72%); with no snag, 3 of 40 land within 20 m of that spot and the strikes spread 73 m (rms) across the
//   ground. Snags of 30 and 50 m, 80 m apart: 9 and 24 of 40 (the ground 7). Over open ground a leader lands about a sixth of
//   the cloud height from where it set out; an object takes the strikes whose leaders come within its striking distance
//   (10 I^0.65 = 91 m) before the ground's (0.9 of it), so the share is set by the striking distance more than by the field
//   round the object, which at 4 m cells reaches only tens of metres.
// - The main channel in segments of 2.4 m on average turns by 15.6 degrees seen from the side (21 degrees in space), 12.5
//   degrees between 5 m segments and 17 between 10 m ones (Hill 1968: about 16).
// - A bolt in a 400 m x 400 m x 1 km box at 4 m cells (2.6 million sites): 44 to 68 ms, mean 57.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { createLightning, strikeDistance, thunderDelay } from '../../src/solvers/lightning.js';
import { rejectsWith, tempDir } from './helpers.js';

const run = build => cook(graph('t', build), { cacheDir: tempDir() });
const bolt = (opts = {}) => createLightning({ cloud: { y: 400, center: [0, 0], radius: 30 }, groundAt: () => 0, bounds: { min: [-160, 0, -160], max: [160, 400, 160] }, ...opts });
const seg = (b, q, p) => Math.hypot(b.points[q * 3] - b.points[p * 3], b.points[q * 3 + 1] - b.points[p * 3 + 1], b.points[q * 3 + 2] - b.points[p * 3 + 2]);
// the main channel from the strike point up to the cloud, as point indices
const mainPath = b => {
  const n = b.parent.length, hasMainChild = new Uint8Array(n);
  for (let q = 0; q < n; q++) if (b.main[q] && b.parent[q] >= 0) hasMainChild[b.parent[q]] = 1;
  const leaves = []; for (let q = 0; q < n; q++) if (b.main[q] && !hasMainChild[q]) leaves.push(q);
  assert.equal(leaves.length, 1, 'the main channel has one end');
  const path = []; for (let q = leaves[0]; q >= 0; q = b.parent[q]) path.push(q);
  return path;
};

test('the main channel joins the cloud to the ground (or the struck object) with no gaps', () => {
  const ridge = (x, z) => 25 * Math.exp(-(x * x) / 3000) + 0.02 * z;
  for (const [k, opts] of [{}, { conductors: [{ x: 10, z: -5, top: 40 }] }, { groundAt: ridge }, { groundAt: ridge, conductors: [{ x: 0, z: 0, top: ridge(0, 0) + 30 }], current: 60 }].entries()) {
    for (const seed of [1, 2, 3]) {
      const b = bolt({ ...opts, seed }), n = b.parent.length, path = mainPath(b), ground = opts.groundAt ?? (() => 0);
      const roots = [...b.parent].filter(p => p === -1).length;
      assert.equal(roots, 1, 'one start');
      const top = path[path.length - 1];
      assert.equal(b.parent[top], -1); assert.ok(Math.abs(b.points[top * 3 + 1] - 400) < 1e-3, 'the main channel starts at the cloud base');
      const end = path[0], ey = b.points[end * 3 + 1];
      assert.ok(Math.abs(b.points[end * 3] - b.strike.x) < 1e-3 && Math.abs(ey - b.strike.y) < 1e-3, 'it ends at the strike point');
      if (b.strike.conductor >= 0) assert.ok(Math.abs(ey - opts.conductors[b.strike.conductor].top) < 1e-3, 'on the top of the struck object');
      else assert.ok(Math.abs(ey - ground(b.strike.x, b.strike.z)) < 1e-3, `case ${k} seed ${seed}: on the ground (${ey} vs ${ground(b.strike.x, b.strike.z)})`);
      let longest = 0; for (let q = 0; q < n; q++) if (b.parent[q] >= 0) { assert.ok(b.parent[q] < q, 'parents come first'); longest = Math.max(longest, seg(b, q, b.parent[q])); }
      assert.ok(longest < 2 * 3, `no gaps: the longest segment is ${longest.toFixed(2)} m`);
      let len = 0; for (let k2 = 0; k2 + 1 < path.length; k2++) len += seg(b, path[k2], path[k2 + 1]);
      assert.ok(Math.abs(len - b.length) < 1e-3 * len, 'length is the main channel\'s');
      assert.ok(b.length > 400 * 0.95, 'at least as long as the drop');
      for (let q = 0; q < n; q++) assert.equal(b.width[q] === 1, b.main[q] === 1, 'width 1 exactly on the main channel');
      for (let q = 0; q < n; q++) if (!b.main[q]) assert.ok(b.width[q] > 0 && b.width[q] <= 0.6 && b.order[q] >= 1, 'branches are dimmer and of a higher order');
      for (let q = 0; q < n; q++) assert.ok(b.time[q] >= 0 && b.time[q] <= b.timing.leaderMs + 1e-6, 'times within the leader\'s');
      assert.ok(b.steps > 400 / (4 * Math.sqrt(3)), 'at least a diagonal step a cell of the drop');
    }
  }
});

test('a tall conductor takes most of the strikes near it; open ground under the same cloud spreads them out', () => {
  const N = 40;
  let snag = 0, near = 0; const open = [];
  for (let seed = 1; seed <= N; seed++) {
    if (bolt({ seed, conductors: [{ x: 0, z: 0, top: 45 }] }).strike.conductor === 0) snag++;
    const b = bolt({ seed }); open.push([b.strike.x, b.strike.z]); if (Math.hypot(b.strike.x, b.strike.z) < 20) near++;
  }
  const mx = open.reduce((t, p) => t + p[0], 0) / N, mz = open.reduce((t, p) => t + p[1], 0) / N;
  const spread = Math.sqrt(open.reduce((t, p) => t + (p[0] - mx) ** 2 + (p[1] - mz) ** 2, 0) / N);
  assert.ok(snag / N >= 0.6, `the snag took ${snag} of ${N}`);
  assert.ok(near / N <= 0.2, `${near} of ${N} open-ground strikes within 20 m of the snag's spot`);
  assert.ok(spread > 40, `open-ground strikes spread ${spread.toFixed(1)} m`);
});

test('the taller of two conductors is struck more often', () => {
  const hits = [0, 0, 0];
  for (let seed = 1; seed <= 40; seed++) hits[bolt({ seed, conductors: [{ x: -40, z: 0, top: 30 }, { x: 40, z: 0, top: 50 }] }).strike.conductor + 1]++;
  assert.ok(hits[2] > 1.5 * hits[1], `50 m: ${hits[2]}, 30 m: ${hits[1]}, ground: ${hits[0]}`);
});

test('a pull keeps the leader under the cloud: on rising ground it strikes under the centre, not up the slope', () => {
  // ground rising 0.4 m per m to the north (-z), a 40 m conductor under the cloud's centre: without a pull the leader often
  // wanders up the slope to the higher ground; with one it stays nearer the axis
  const slope = (x, z) => Math.max(0, -z * 0.4);
  const run = pull => { let d = 0, on = 0; for (let seed = 1; seed <= 24; seed++) { const b = createLightning({ cloud: { y: 400, center: [0, 0], radius: 20, pull }, groundAt: slope, conductors: [{ x: 0, z: 0, top: 40 }], bounds: { min: [-160, 0, -160], max: [160, 400, 160] }, seed }); d += Math.hypot(b.strike.x, b.strike.z); if (b.strike.conductor === 0) on++; } return { d: d / 24, on }; };
  const free = run(0), pulled = run(0.8);
  assert.ok(pulled.d < free.d * 0.8, `mean distance from the axis ${pulled.d.toFixed(1)} m pulled, ${free.d.toFixed(1)} m free`);
  assert.ok(pulled.on >= free.on, `the conductor struck ${pulled.on} pulled, ${free.on} free`);
});

test('the channel turns about as much as real ones: segments of a few metres, about 16 degrees seen from the side', () => {
  const side = [], space = [], five = [], lengths = [];
  const turn = (a, b) => { const la = Math.hypot(...a), lb = Math.hypot(...b); return Math.acos(Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (la * lb)))) * 180 / Math.PI; };
  for (let seed = 1; seed <= 8; seed++) {
    const b = createLightning({ cloud: { y: 600, center: [0, 0], radius: 40 }, groundAt: () => 0, bounds: { min: [-200, 0, -200], max: [200, 600, 200] }, seed });
    const P = mainPath(b).map(q => [b.points[q * 3], b.points[q * 3 + 1], b.points[q * 3 + 2]]);
    const d = (a, c, keep) => [0, 1, 2].map(i => (keep[i] ? c[i] - a[i] : 0));
    for (let k = 1; k + 1 < P.length; k++) {
      lengths.push(Math.hypot(...d(P[k - 1], P[k], [1, 1, 1])));
      space.push(turn(d(P[k - 1], P[k], [1, 1, 1]), d(P[k], P[k + 1], [1, 1, 1])));
      side.push(turn(d(P[k - 1], P[k], [1, 1, 0]), d(P[k], P[k + 1], [1, 1, 0])), turn(d(P[k - 1], P[k], [0, 1, 1]), d(P[k], P[k + 1], [0, 1, 1])));
    }
    // every 5 m along the channel
    const R = [P[0]]; let acc = 0;
    for (let k = 1; k < P.length; k++) { acc += Math.hypot(...d(P[k - 1], P[k], [1, 1, 1])); if (acc >= 5) { R.push(P[k]); acc = 0; } }
    for (let k = 1; k + 1 < R.length; k++) five.push(turn(d(R[k - 1], R[k], [1, 1, 0]), d(R[k], R[k + 1], [1, 1, 0])), turn(d(R[k - 1], R[k], [0, 1, 1]), d(R[k], R[k + 1], [0, 1, 1])));
  }
  const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
  assert.ok(mean(lengths) > 1.5 && mean(lengths) < 4, `segments ${mean(lengths).toFixed(2)} m`);
  assert.ok(mean(side) > 12 && mean(side) < 20, `seen from the side ${mean(side).toFixed(1)} degrees`);
  assert.ok(mean(five) > 10 && mean(five) < 20, `between 5 m segments ${mean(five).toFixed(1)} degrees`);
  assert.ok(mean(space) > mean(side), `in space ${mean(space).toFixed(1)} degrees`);
});

test('the same seed gives the same bolt; another seed another', () => {
  const a = bolt({ seed: 7 }), b = bolt({ seed: 7 }), c = bolt({ seed: 8 });
  assert.deepEqual(a.points, b.points); assert.deepEqual(a.parent, b.parent); assert.deepEqual(a.width, b.width);
  assert.deepEqual(a.strike, b.strike); assert.deepEqual(a.timing, b.timing);
  assert.notDeepEqual(a.points, c.points);
});

test('thunder, the striking distance and the flash timing', () => {
  assert.ok(Math.abs(thunderDelay(1000) - 1000 / 340.3) < 1e-3 * (1000 / 340.3), `${thunderDelay(1000)} s`);
  assert.ok(Math.abs(thunderDelay(1000, 0) - 1000 / 331.3) < 1e-9);
  assert.ok(Math.abs(strikeDistance(30) - 10 * 30 ** 0.65) < 1e-9 && Math.abs(strikeDistance(30) - 91.2) < 0.1);
  const b = bolt({ seed: 3 });
  assert.ok(Math.abs(b.timing.leaderMs - b.length / 2e5 * 1000) < 1e-9, 'the leader at 2e5 m/s');
  assert.ok(Math.abs(b.timing.returnStrokeUs - b.length / 1e8 * 1e6) < 1e-9, 'the return stroke at 1e8 m/s');
  let strokes = 0, single = 0;
  for (let seed = 1; seed <= 60; seed++) { const r = bolt({ seed }).timing.restrikes; strokes += 1 + r.length; if (!r.length) single++; for (let k = 1; k < r.length; k++) assert.ok(r[k] > r[k - 1]); }
  assert.ok(strokes / 60 > 2.5 && strokes / 60 < 6, `${(strokes / 60).toFixed(2)} strokes a flash`);
  assert.ok(single > 3 && single < 30, `${single} of 60 flashes single-stroke`);
});

test('a bolt in a 400 m x 400 m x 1 km box at 4 m cells relaxes a window round each step, not the whole lattice', () => {
  // What keeps a bolt here to tens of milliseconds, counted rather than timed so it holds on any machine (a shared CI
  // runner once took 2 s for a bolt that takes 50 ms on a desktop): the sites the solver visits (`work`: the lattice set
  // up, each relaxation's sites, the candidates each step looks at) are a few passes over the lattice, and a step's share
  // is about its window's (13^3 sites, 4 sweeps). Measured: 3.3 to 5.1 passes in all, and past two passes 6 to 8 thousand
  // sites a step. Relaxing the whole lattice at every step is some 600 passes (4 s a bolt); candidate lists never pruned
  // grow with the steps, to 30 to 50 thousand sites a step.
  const base = { cloud: { y: 1000, center: [0, 0], radius: 100 }, groundAt: () => 0, bounds: { min: [-200, 0, -200], max: [200, 1000, 200] } };
  const sites = (400 / 4 + 1) * (1000 / 4 + 1) * (400 / 4 + 1), win = 13 ** 3 * 4;
  for (let seed = 1; seed <= 5; seed++) {
    let work = 0;
    const { steps } = createLightning({ ...base, seed, work: { add(n) { work += n; } } });
    assert.ok(steps > 300, `seed ${seed}: ${steps} steps for a bolt of 1 km at 4 m`);
    assert.ok(work > sites + steps * 13 ** 3, `seed ${seed}: ${work} sites counted (the lattice and every step's window are)`);
    assert.ok(work < 8 * sites, `seed ${seed}: ${(work / sites).toFixed(1)} passes over the lattice`);
    assert.ok((work - 2 * sites) / steps < 2 * win, `seed ${seed}: ${((work - 2 * sites) / steps).toFixed(0)} sites a step, against ${win} in a step's window`);
  }
});

test('createLightning refuses what it cannot do', () => {
  assert.throws(() => bolt({ cloud: { y: 1000, center: [0, 0], radius: 10 } }), /cloud base/);
  assert.throws(() => bolt({ groundAt: () => 399 }), /not below the cloud base/);
  assert.throws(() => bolt({ conductors: [{ x: 0, z: 0, top: 399 }] }), /within 2 cells/);
  assert.throws(() => bolt({ threshold: 1 }), /threshold/);
});

test('the lightning op: branches as polylines with width, main, order and time; strikes counted', async () => {
  const { values } = await run(g => {
    const ground = g.heightfield('ground', { size: [320, 320], dx: 4, layers: { height: '15 * exp(-(x * x) / 4000)' } });
    const snags = g.generate('snags', { code: () => ({ P: [0, 15, 0, 100, 1, 100], attribs: { height: [40, 10] } }) });
    g.lightning('one', [ground, snags], { cloudHeight: 400, radius: 30, seed: 2 });
    g.lightning('many', [ground, snags], { cloudHeight: 400, radius: 30, seed: 1, count: 12 });
    g.lightning('bare', ground, { cloudHeight: 400, radius: 30, seed: 2 });
  });
  const one = values.get('one'), parent = one.points.data('parent'), main = one.points.data('main'), width = one.points.data('width');
  assert.ok(one.primCount > 3 && one.pointCount > 200);
  for (let p = 0; p < one.primCount; p++) { const v = Array.from(one.vertPoint.subarray(one.primStart[p], one.primStart[p + 1])); for (let k = 1; k < v.length; k++) assert.equal(parent[v[k]], v[k - 1], 'each curve follows parent links'); }
  const pm = one.prims.data('main'); assert.equal([...pm].filter(v => v === 1).length, 1, 'one main curve');
  for (let i = 0; i < one.pointCount; i++) assert.equal(width[i] === 1, main[i] === 1);
  const d = one.detail.lightning;
  assert.ok(Array.isArray(d.strike) && d.strike.length === 3 && d.length > 380 && d.steps > 100 && d.timing.leaderMs > 0);
  assert.ok(Math.abs(d.strikeDistance - strikeDistance(30)) < 1e-9);
  const many = values.get('many'), m = many.detail.lightning;
  assert.equal(m.bolts, 12); assert.equal(m.struck.length, 2); assert.equal(m.struck[0] + m.struck[1] + m.ground, 12); assert.equal(m.strikes.length, 12);
  assert.ok(m.struck[0] > m.struck[1], `the 40 m snag ${m.struck[0]}, the 10 m one ${m.struck[1]}`);
  assert.equal(Math.max(...many.points.data('bolt')), 11);
  assert.equal(values.get('bare').detail.lightning.conductor, -1);
  await rejectsWith('missing_attribute', () => run(g => g.lightning('x', [g.heightfield('h', { size: [200, 200], dx: 4 }), g.generate('p', { code: () => ({ P: [0, 0, 0] }) })], { cloudHeight: 300 })));
  await rejectsWith('setting_range', () => run(g => g.lightning('x', g.heightfield('h', { size: [200, 200], dx: 4, layers: { height: '290' } }), { cloudHeight: 300 })));
  await rejectsWith('missing_layer', () => run(g => g.lightning('x', g.heightfield('h', { size: [200, 200], dx: 4, layers: { depth: '1' } }), { cloudHeight: 300 })));
});
