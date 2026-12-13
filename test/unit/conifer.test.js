// conifer, needles, fuel; sweep's sides by thickness; treeskeleton carrying attributes; the tree wind node.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook, getGpu, closeGpu } from '../../src/index.js';
import { CONIFERS } from '../../src/ops/conifer.js';
import { rejectsWith, tempDir } from './helpers.js';

const run = build => cook(graph('t', build), { cacheDir: tempDir() });

test('conifer: a leader that dominates, whorls of limbs, a crown by species', async () => {
  const { values } = await run(g => {
    for (const sp of ['douglas', 'ponderosa', 'subalpine', 'snag']) g.conifer(sp, [], { species: sp, height: 24, seed: 5 });
  });
  for (const sp of ['douglas', 'ponderosa', 'subalpine']) {
    const t = values.get(sp), P = t.P, order = t.points.data('order'), par = t.points.data('parent'), whorl = t.points.data('whorl');
    let top = 0; for (let i = 0; i < t.pointCount; i++) if (P[i * 3 + 1] > P[top * 3 + 1]) top = i;
    assert.equal(order[top], 0, `${sp}: the highest point is on the leader`);
    for (let i = 0; i < t.pointCount; i++) assert.ok(par[i] < i, 'parents come first');
    // limbs leave the trunk in whorls: several limbs per whorl, each whorl a little below the one above
    const perWhorl = new Map(); for (let i = 0; i < t.pointCount; i++) if (order[i] === 1 && order[par[i]] === 0) perWhorl.set(whorl[i], (perWhorl.get(whorl[i]) ?? 0) + 1);
    const counts = [...perWhorl.values()], mean = counts.reduce((a, b) => a + b, 0) / counts.length;
    assert.ok(counts.length > 12, `${sp}: ${counts.length} whorls`);
    assert.ok(mean >= CONIFERS[sp].perWhorl[0] * 0.6 && mean <= CONIFERS[sp].perWhorl[1] + CONIFERS[sp].between + 0.5, `${sp}: ${mean.toFixed(2)} limbs per whorl`);
    assert.ok(t.detail.conifer.sideShoots > 50, `${sp}: side shoots grew`);
  }
  // the crown's widest part: a fir's low down (a cone), an old pine's in its upper half (a dome on a clear bole)
  const widest = t => { const P = t.P, o = t.points.data('order'); let best = 0, y = 0; for (let i = 0; i < t.pointCount; i++) if (o[i] >= 1) { const r = Math.hypot(P[i * 3], P[i * 3 + 2]); if (r > best) { best = r; y = P[i * 3 + 1]; } } return y / 24; };
  assert.ok(widest(values.get('subalpine')) < 0.35, `subalpine widest at ${widest(values.get('subalpine')).toFixed(2)} of its height`);
  assert.ok(widest(values.get('ponderosa')) > 0.45, `ponderosa widest at ${widest(values.get('ponderosa')).toFixed(2)}`);
  const lowest = t => { const P = t.P, o = t.points.data('order'), d = t.points.data('dead'); let y = Infinity; for (let i = 0; i < t.pointCount; i++) if (o[i] >= 1 && !d[i]) y = Math.min(y, P[i * 3 + 1]); return y / 24; };
  assert.ok(lowest(values.get('ponderosa')) > 0.4, 'the pine\'s live crown starts high');
  assert.ok(lowest(values.get('subalpine')) < 0.1, 'the subalpine fir keeps live limbs to the ground');
  // the snag: broken off, every limb dead
  const snag = values.get('snag'), sd = snag.points.data('dead');
  let sy = 0; for (let i = 0; i < snag.pointCount; i++) sy = Math.max(sy, snag.P[i * 3 + 1]);
  assert.ok(sy < 24 * 0.85, `the snag is broken off at ${sy.toFixed(1)} m`);
  assert.ok(sd.every(v => v === 1), 'a snag is all dead wood');
  await rejectsWith('setting_value', () => run(g => g.conifer('x', [], { species: 'oak' })));
});

test('conifer grows one tree per input point, with their own heights', async () => {
  const { values } = await run(g => {
    const at = g.generate('at', { code: () => ({ P: [0, 0, 0, 10, 2, 0], attribs: { height: [10, 16] } }) });
    g.conifer('two', [at], { species: 'douglas' });
  });
  const t = values.get('two'), tree = t.points.data('tree'), P = t.P;
  const top = [0, 0]; for (let i = 0; i < t.pointCount; i++) top[tree[i]] = Math.max(top[tree[i]], P[i * 3 + 1]);
  assert.ok(Math.abs(top[0] - 10) < 0.6 && Math.abs(top[1] - 18) < 0.6, `tops at ${top.map(v => v.toFixed(2))}`);
});

test('needles: layered sprays and starred tufts; depth and the crown normal shade the crown as a mass', async () => {
  const { values } = await run(g => {
    const c = g.conifer('fir', [], { species: 'douglas', height: 18, seed: 4 });
    const nodes = g.treeskeleton('nodes', c, { output: 'graph', baseRadius: 0.22, tipRadius: 0.003, minBranchRadius: 0.0045 });
    g.needles('one', nodes, { style: 'spray', shoot: 0.012 });
    g.needles('three', nodes, { style: 'spray', shoot: 0.012, layers: 3 });
    g.needles('cross', nodes, { style: 'tuft', shoot: 0.012 });
    g.needles('star', nodes, { style: 'tuft', shoot: 0.012, tuftCards: 4 });
  });
  const one = values.get('one'), three = values.get('three');
  assert.equal(three.pointCount, one.pointCount * 3, 'three cards at each place');
  assert.equal(values.get('star').pointCount * 2, values.get('cross').pointCount * 4, 'four cards a tuft for two');
  // depth: in [0, 1]; the cards furthest out at a height are near 0, those by the trunk near 1; Nc points out and is unit
  const d = three.points.data('depth'), Nc = three.points.data('Nc'), P = three.P, ax = three.points.data('axis'), sz = three.points.data('size');
  let lo = 0, hi = 0, outward = 0;
  for (let k = 0; k < three.pointCount; k++) {
    assert.ok(d[k] >= 0 && d[k] <= 1);
    if (d[k] < 0.15) lo++; if (d[k] > 0.6) hi++;
    const n = [Nc[k * 3], Nc[k * 3 + 1], Nc[k * 3 + 2]]; assert.ok(Math.abs(Math.hypot(...n) - 1) < 1e-4);
    const cx = P[k * 3] + ax[k * 3] * sz[k] * 0.5, cz = P[k * 3 + 2] + ax[k * 3 + 2] * sz[k] * 0.5;
    if (cx * n[0] + cz * n[2] >= -1e-6) outward++;
  }
  assert.ok(lo > three.pointCount * 0.05 && hi > three.pointCount * 0.02, `outer ${lo}, inner ${hi} of ${three.pointCount}`);
  assert.ok(outward > three.pointCount * 0.99, 'the crown normal points away from the trunk');
});

test('treeskeleton carries the grown graph\'s attributes; needles skip dead limbs; fuel classes by diameter', async () => {
  const { values } = await run(g => {
    const c = g.conifer('fir', [], { species: 'douglas', height: 18, seed: 2 });
    const nodes = g.treeskeleton('nodes', c, { output: 'graph', baseRadius: 0.22, tipRadius: 0.003, minBranchRadius: 0.0045 });
    const curves = g.treeskeleton('curves', c, { output: 'curves', baseRadius: 0.22, tipRadius: 0.003, minBranchRadius: 0.0045 });
    const cards = g.needles('cards', nodes, { style: 'spray', shoot: 0.012 });
    g.needles('tufts', nodes, { style: 'tuft', shoot: 0.012 });
    g.fuel('wood', g.sweep('tubes', curves, { divisions: 3, sides: [0.01, 5, 0.05, 12], caps: false }), { kind: 'wood' });
    g.fuel('foliage', cards, { kind: 'foliage' });
  });
  const nodes = values.get('nodes');
  for (const a of ['dead', 'branch', 'whorl']) assert.ok(nodes.points.has(a), `graph keeps ${a}`);
  assert.ok(values.get('curves').points.has('dead'), 'curves keep dead per point');
  // no card on a dead limb: every card sits near live wood
  const dead = nodes.points.data('dead'), Pn = nodes.P, cards = values.get('cards');
  let onDead = 0;
  for (let k = 0; k < cards.pointCount; k += 7) {
    let best = Infinity, bi = 0;
    for (let i = 0; i < nodes.pointCount; i++) { const d = (Pn[i * 3] - cards.P[k * 3]) ** 2 + (Pn[i * 3 + 1] - cards.P[k * 3 + 1]) ** 2 + (Pn[i * 3 + 2] - cards.P[k * 3 + 2]) ** 2; if (d < best) { best = d; bi = i; } }
    if (dead[bi]) onDead++;
  }
  assert.ok(onDead / Math.ceil(cards.pointCount / 7) < 0.05, `${onDead} cards nearest dead wood`);
  // tufts: two crossed cards at every live tip, and some further back
  const nch = nodes.points.data('nchild'), ps = nodes.points.data('pscale');
  let tips = 0; for (let i = 1; i < nodes.pointCount; i++) if (nch[i] === 0 && !dead[i] && ps[i] <= 0.012) tips++;
  const nt = values.get('tufts').pointCount;
  assert.ok(nt >= 2 * tips && nt < 2 * tips * 1.8, `${nt} tuft cards for ${tips} tips`);
  // wood: thick wood is 1000-hour fuel, the trunk holds most of the mass; sav = 2 / r
  const wood = values.get('wood'), cls = wood.points.data('fuelclass'), sav = wood.points.data('sav'), r = wood.points.data('pscale');
  for (let i = 0; i < wood.pointCount; i += 97) {
    assert.ok(Math.abs(sav[i] - 2 / r[i]) < 1e-3 * sav[i], 'sav = 2 / r');
    const d = 2 * r[i]; assert.equal(cls[i], d <= 0.0064 ? 0 : d <= 0.0254 ? 1 : d <= 0.0762 ? 2 : 3);
  }
  const by = wood.detail.fuel.byClass; assert.ok(by[3] > by[1] + by[2], `trunk mass ${by}`);
  const fol = values.get('foliage'); assert.ok(fol.points.data('fuelclass').every(v => v === 0) && fol.points.data('moisture')[0] === 1, 'needles are live 1-hour fuel');
  // sweep: thick curves got more sides (the trunk 12, thin limbs 3)
  const tubes = wood, perCurve = new Map(), cur = tubes.prims.data('curve');
  for (let p = 0; p < tubes.primCount; p++) perCurve.set(cur[p], (perCurve.get(cur[p]) ?? 0) + 1);
  const counts = [...perCurve.values()];
  assert.ok(counts.some(c => c % 12 === 0) && counts.some(c => c % 3 === 0), 'sides by thickness');
});

let gpuReason = null;
try { await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
after(closeGpu);
test('treeWind: the foot stays put, the top moves most, downwind', { skip: gpuReason ?? false }, async () => {
  const { treeWind } = await import('../../src/nodes/trees.js');
  const { values } = await run(g => {
    const pts = g.generate('pts', { code: () => { const P = []; for (let k = 0; k <= 10; k++) P.push(0.3, k * 2.4, 0); return { P }; } });
    g.kernel('moved', pts, { reads: ['P'], writes: { d: 'f32x3' }, code: (T, a) => {
      const off = treeWind({ position: a.P, height: a.P.y, H: T.float(24), reach: T.float(0.3), seed: T.float(0.4), branch: T.float(1), wind: T.vec3(6, 0, 0), gust: T.float(0.3), time: T.float(3.7) });
      a.d.assign(off);
    } });
  });
  const d = values.get('moved').points.data('d');
  assert.ok(Math.hypot(d[0], d[1], d[2]) < 0.01, `foot moves ${d[0]}`);
  const top = Math.hypot(d[30], d[31], d[32]), mid = Math.hypot(d[15], d[16], d[17]);
  assert.ok(top > mid && top > 0.05, `top ${top.toFixed(3)} m, middle ${mid.toFixed(3)} m`);
  assert.ok(d[30] > 0, 'leans downwind');
});
