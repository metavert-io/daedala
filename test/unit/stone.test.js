// stone and reduce.
// - Every stone is one closed surface (no open or shared edges), its volume and extents follow its size and squash (a stone
//   twice the size has eight times the volume), and it is the same every run.
// - The later breaks make sharp edges: a natural stone with them has far more than without; a water-worn pebble has hardly any.
// - Straight sides below the middle: in every direction the outline where the stone is set into the ground is (nearly) not
//   inside the outline just below its middle (the "no overhanging rim" rule); without the rule it is, well inside.
// - The attributes a page needs: edge spans creases to sharp edges, layer is a unit vector the same over a stone, rockh -1..1,
//   kinds by number or name, every input attribute carried; a bad kind is refused.
// - reduce keeps a sphere's volume and the corners of a box, and stops at its target.
// - A dressed stone (a waterfall's water-falling stone): nothing stands out past its split face, which leans back as asked and
//   is rough (not a plane); its top is level outside the channels; each channel is cut to its depth at the lip; it stays one
//   closed surface; turned stones are dressed in the world's frame (the face looks the way asked whatever the stone's yaw).
// - head 0: a tall stone keeps its head (no slanted break), so its top stands higher than with the break.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook, stats } from '../../src/index.js';
import { makeStone } from '../../src/ops/stone.js';
import * as M from '../../src/geo/trimesh.js';
import { rejectsWith, tempDir } from './helpers.js';

const run = async build => (await cook(graph('t', build), { cacheDir: tempDir() })).values;
const DEFAULTS = { edge: 0, density: 1500, weather: 0.85, cut: [0.42, 0.8], lump: 0.4, strata: 0.035, strataFreq: 14, splits: 6, chips: 22, split: [0.08, 0.2], chip: [0.015, 0.05], bed: [0.006, 0.034], riser: 0.006, open: 0.4, straight: true, lean: 9, cusp: 36, split_points: true };
const stoneOf = (kind, size, squash, seed, more = {}) => makeStone({ kind, size, squash, seed, thin: 1, fine: 0, breaks: true, ...more }, { ...DEFAULTS, ...(more.settings ?? {}) });
const extent = P => { const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < P.length; i += 3) for (let c = 0; c < 3; c++) { mn[c] = Math.min(mn[c], P[i + c]); mx[c] = Math.max(mx[c], P[i + c]); } return mx.map((v, c) => v - mn[c]); };

test('stones are closed, sized by size and squash, and the same every run', async () => {
  const plan = { kind: [0, 1, 2, 3, 4, 5], size: [0.9, 1.1, 0.8, 0.55, 0.3, 1.2], squash: [0.8, 1.15, 0.45, 0.42, 1, 1.2], seed: [3, 4, 5, 6, 7, 8], yaw: [0, 30, 60, 90, 120, 150] };
  const build = g => g.stone('s', g.points('p', { positions: plan.kind.map((_, i) => [i * 2, 0, 0]), attribs: plan }), { split_points: false });
  const a = (await run(build)).get('s'), b = (await run(build)).get('s');
  const st = stats(a);
  assert.equal(st.mesh.openEdges, 0, 'every stone is closed'); assert.equal(st.mesh.nonManifoldEdges, 0); assert.equal(st.mesh.degenerate, 0);
  assert.deepEqual(Array.from(a.P), Array.from(b.P), 'the same stones every run');
  assert.deepEqual(Array.from(a.points.data('edge')), Array.from(b.points.data('edge')));
  assert.equal(a.detail.stone.stones, 6);
  for (const p of a.detail.stone.perStone) assert.ok(p.volume > 0, `${p.kind}: outward-facing (volume ${p.volume})`);
  assert.equal(a.verts.data('N').length, a.vertCount * 3, 'corner normals as a vertex attribute when the points are not split');
  // a stone is about its size: chipped, so smaller in most directions, never larger
  for (const [k, size, squash] of [[0, 1, 0.8], [1, 1.2, 1.1], [2, 0.9, 0.5]]) for (const sd of [1, 2, 3]) {
    const s = stoneOf(k, size, squash, sd), e = extent(s.P), want = s.S.map(v => 2 * v);
    for (let c = 0; c < 3; c++) assert.ok(e[c] > 0.45 * want[c] && e[c] < 1.12 * want[c], `kind ${k} seed ${sd}: extent ${c} ${e[c].toFixed(3)} for ${want[c].toFixed(3)}`);
    const v = M.meshVolume(s.P, s.T), ell = 4 / 3 * Math.PI * s.S[0] * s.S[1] * s.S[2];
    assert.ok(v > 0.12 * ell && v < 0.75 * ell, `kind ${k} seed ${sd}: volume ${v.toFixed(4)} of an ellipsoid's ${ell.toFixed(4)}`);
  }
  // twice the size, eight times the volume (without the breaks, whose depths are in metres)
  for (const k of [0, 1, 2]) {
    const v1 = M.meshVolume(...Object.values((({ P, T }) => ({ P, T }))(stoneOf(k, 0.6, 0.8, 9, { breaks: false })))), v2 = M.meshVolume(...Object.values((({ P, T }) => ({ P, T }))(stoneOf(k, 1.2, 0.8, 9, { breaks: false }))));
    assert.ok(Math.abs(v2 / v1 / 8 - 1) < 0.06, `kind ${k}: volume ratio ${(v2 / v1).toFixed(3)} for twice the size`);
  }
  // squash scales the height
  const lo = extent(stoneOf(0, 1, 0.5, 4, { breaks: false }).P)[1], hi = extent(stoneOf(0, 1, 1.0, 4, { breaks: false }).P)[1];
  assert.ok(Math.abs(hi / lo - 2) < 0.15, `squash 1 against 0.5: height ratio ${(hi / lo).toFixed(3)}`);
});

test('the later breaks make sharp edges; pebbles have hardly any', () => {
  let withB = 0, without = 0;
  for (const sd of [1, 2, 3, 4]) for (const k of [0, 1]) {
    const a = stoneOf(k, 1, 0.9, sd), b = stoneOf(k, 1, 0.9, sd, { breaks: false });
    const ra = M.reduceMesh(a.P, a.T, { target: 3000 }), rb = M.reduceMesh(b.P, b.T, { target: 3000 });
    withB += M.sharpEdges(ra.P, ra.T, 36); without += M.sharpEdges(rb.P, rb.T, 36);
  }
  assert.ok(withB > 1.25 * without && withB > 8 * 250, `sharp edges (of 4500 after thinning to 3000 triangles) with the breaks ${withB}, without ${without}`);
  const p = stoneOf(4, 1, 1, 5), edges = p.T.length / 2;
  assert.ok(M.sharpEdges(p.P, p.T, 36) < 0.03 * edges, `a pebble: ${M.sharpEdges(p.P, p.T, 36)} sharp of ${edges} edges`);
});

// The outline in 16 directions just below the middle, and where the stone is set into the ground (by kind: a tall stone half
// its half-height down, a boulder 0.3, a slab 0.18): the worst ratio of the second to the first
function narrowing(P, S, kind) {
  const g = (kind === 1 ? 0.5 : kind === 2 ? 0.18 : 0.3) * S[1], A = new Array(16).fill(0), B = new Array(16).fill(0);
  for (let i = 0; i < P.length; i += 3) {
    const y = P[i + 1], s = Math.floor(((Math.atan2(P[i + 2], P[i]) / (2 * Math.PI) + 1) % 1) * 16), r = Math.hypot(P[i], P[i + 2]);
    if (y <= 0 && y > -0.08 * S[1]) A[s] = Math.max(A[s], r); else if (y <= -g + 0.04 * S[1] && y > -g - 0.04 * S[1]) B[s] = Math.max(B[s], r);
  }
  let worst = 1; for (let s = 0; s < 16; s++) if (A[s] > 0 && B[s] > 0) worst = Math.min(worst, B[s] / A[s]);
  return worst;
}

test('straight sides below the middle: no rim overhangs where the stone is set', () => {
  const on = [], off = [];
  for (const k of [0, 1, 2]) for (let sd = 1; sd <= 8; sd++) {
    const a = stoneOf(k, 0.9, k === 2 ? 0.5 : 0.9, sd), b = stoneOf(k, 0.9, k === 2 ? 0.5 : 0.9, sd, { settings: { straight: false } });
    on.push(narrowing(a.P, a.S, k)); off.push(narrowing(b.P, b.S, k));
  }
  on.sort((a, b) => a - b); off.sort((a, b) => a - b);
  // (the worst with the rule is a tall stone whose chipped foot ends just below the ground line: widening is held back deep
  // in the ground, so a narrow foot is not blown out into a flange)
  assert.ok(on[12] > 0.9 && on[0] > 0.55, `with the rule, the outline at the ground keeps the middle's: median ${on[12].toFixed(3)}, worst ${on[0].toFixed(3)}`);
  assert.ok(off[12] < 0.85 && off[0] < 0.5 && on[12] - off[12] > 0.08, `(without it the rims overhang: median ${off[12].toFixed(3)}, worst ${off[0].toFixed(3)})`);
});

test('what a page needs: edge, layer, rockh, kinds by name, carried attributes', async () => {
  const v = await run(g => g.stone('s', g.points('p', { positions: [[0, 0, 0], [3, 0, 0], [6, 1, 0]], attribs: { kind: [0, 1, 2], size: [1, 1.2, 0.8], squash: [0.8, 1.1, 0.5], seed: [3, 4, 5], want_top: [-1000, 2.5, -1000] } }), {}));
  const s = v.get('s'), n = s.pointCount, edge = s.points.data('edge'), layer = s.points.data('layer'), id = s.points.data('stone'), rockh = s.points.data('rockh'), top = s.points.data('want_top');
  let lo = 0, hi = 0, mean = 0;
  for (let i = 0; i < n; i++) { if (edge[i] < 0.3) lo++; if (edge[i] > 0.75) hi++; mean += edge[i] / n; }
  assert.ok(lo > 0.005 * n && hi > 0.01 * n && Math.abs(mean - 0.52) < 0.08, `edge: ${lo} creases, ${hi} sharp edges of ${n} points, mean ${mean.toFixed(3)}`);
  const first = new Map();
  for (let i = 0; i < n; i++) {
    const L = [layer[i * 3], layer[i * 3 + 1], layer[i * 3 + 2]];
    assert.ok(Math.abs(Math.hypot(...L) - 1) < 1e-5);
    if (!first.has(id[i])) first.set(id[i], L); else assert.deepEqual(L, first.get(id[i]), 'one facing per stone');
    assert.ok(rockh[i] > -1.4 && rockh[i] < 1.4);
    assert.equal(top[i], [-1000, 2.5, -1000][id[i]], 'input attributes carried onto the stone');
  }
  assert.equal(first.size, 3);
  // split points: every corner's normal is its own, so across a sharp edge they differ
  const N = s.points.data('N'); let unit = 0; for (let i = 0; i < n; i++) if (Math.abs(Math.hypot(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]) - 1) < 1e-3) unit++;
  assert.equal(unit, n);
  await rejectsWith('setting_range', () => run(g => g.stone('s', g.points('p', { positions: [[0, 0, 0]], attribs: { kind: [9] } }), {})));
  // the middle is the point: a stone stands about it (yaw and lean turn it there)
  const c = await run(g => g.stone('s', g.points('p', { positions: [[5, 2, -3]], attribs: { kind: [0], size: [1], seed: [2], yaw: [45] } }), {}));
  const P = c.get('s').P; let mx = 0, mz = 0; for (let i = 0; i < P.length; i += 3) { mx += P[i] / (P.length / 3); mz += P[i + 2] / (P.length / 3); }
  assert.ok(Math.hypot(mx - 5, mz + 3) < 0.15, `about its point: ${mx.toFixed(3)}, ${mz.toFixed(3)}`);
});

test('reduce: same shape, fewer triangles; corners kept', async () => {
  const v = await run(g => {
    g.reduce('ball', g.sphere('s', { radius: 1, rows: 64, cols: 128 }), { keep: 0.1 });
    g.reduce('cube', g.subdivide('b', g.box('bx', { size: [1, 1, 1], divisions: 4 }), { levels: 1 }), { triangles: 12 });
  });
  const ball = v.get('ball'), bs = stats(ball);
  assert.ok(ball.detail.reduce.after <= Math.round(ball.detail.reduce.before * 0.1));
  const { tri } = (await import('../../src/geo/geometry.js')).triangulate(ball), T = Array.from(tri, q => ball.vertPoint[q]);
  assert.ok(Math.abs(M.meshVolume(Array.from(ball.P), T) / (4 / 3 * Math.PI) - 1) < 0.03, 'the volume of the ball kept within 3 %');
  assert.equal(bs.mesh.openEdges, 0);
  const cube = v.get('cube'), cs = stats(cube);
  assert.equal(cube.primCount, 12, 'a subdivided box comes back to its twelve triangles');
  for (const c of [0, 1, 2]) { assert.ok(Math.abs(cs.bbox.size[c] - 1) < 1e-4, 'its corners stay where they were'); }
});

test('dress: a split face leaning back, a level top, channels cut to their depth, chipped edges; in the world frame', async () => {
  const face = 0.12, lean = 0.10, ch = [[0.05, 0.16, 0.10], [-0.3, 0.05, 0.12]];
  let levelled = 0;      // (turned some ways the channels' dishes span the whole top: no level part to measure there)
  for (const yaw of [0, 36, 200]) {
    const dir = [-0.591, 0.806], spec = { seed: 7, dir, origin: [0, 0], face, lean, channels: ch };
    const v = await run(g => g.stone('s', g.points('p', { positions: [[0, 0, 0]], attribs: { kind: [5], size: [1.6], squash: [1.2], thin: [0.75], yaw: [yaw], seed: [7] } }), { dress: [spec], split_points: false }));
    const geo = v.get('s'), P = geo.P, n = geo.pointCount, dl = Math.hypot(...dir), D = [dir[0] / dl, dir[1] / dl], S2 = [-D[1], D[0]];
    let top = -Infinity; for (let i = 1; i < P.length; i += 3) top = Math.max(top, P[i]);
    let past = 0, onFace = [], level = [], chFloor = ch.map(() => Infinity);
    for (let i = 0; i < n; i++) {
      const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2], s = x * D[0] + z * D[1], t = x * S2[0] + z * S2[1], down = top - y;
      const plane = face - lean * down;
      if (s > plane + 0.025) past++;                                                        // (rough and ledged, but never proud of the split)
      if (s > plane - 0.03 && down > 0.12 && down < 0.5) onFace.push(plane - s);
      const inCh = ch.findIndex(([tc, hw]) => Math.abs(t - tc) < hw);
      if (inCh >= 0 && s > face - 0.16 && s < face - 0.04 && down < 0.25) chFloor[inCh] = Math.min(chFloor[inCh], y);   // (the floor just behind the worn lip)
      if (inCh < 0 && ch.every(([tc, hw]) => Math.abs(t - tc) > hw * 2.1 + 0.08) && down < 0.05 && s < face - 0.12 && s > face - 0.5) level.push(y);
    }
    assert.equal(past, 0, `yaw ${yaw}: ${past} points stand out past the split face`);
    assert.ok(onFace.length > 50, `yaw ${yaw}: the face has points (${onFace.length})`);
    const mean = onFace.reduce((a, b) => a + b, 0) / onFace.length, sd = Math.sqrt(onFace.reduce((a, b) => a + (b - mean) ** 2, 0) / onFace.length);
    assert.ok(sd > 0.003 && sd < 0.03, `yaw ${yaw}: the face is rough, not a plane: spread ${sd.toFixed(4)} m`);
    if (level.length > 20) { const lo = Math.min(...level), hi = Math.max(...level); levelled++; assert.ok(hi - lo < 0.02, `yaw ${yaw}: the top is level outside the channels (${level.length} points, ${(hi - lo).toFixed(4)} m)`); }
    ch.forEach(([, , depth], k) => assert.ok(Math.abs(top - chFloor[k] - depth) < 0.035, `yaw ${yaw}: channel ${k} is ${(top - chFloor[k]).toFixed(3)} deep at the lip, want ${depth}`));
    const d = geo.detail.stone.perStone[0].dressed;
    assert.ok(d && d.chips > 0 && d.cut > 100, 'the dressing is reported');
  }
  assert.ok(levelled >= 1, `a level top was measured on ${levelled} of 3 turns`);
  // still one closed surface
  const st = stoneOf(5, 1.6, 1.2, 7, { thin: 0.75 });
  const dressedSt = makeStone({ kind: 5, size: 1.6, squash: 1.2, seed: 7, thin: 0.75, fine: 0, breaks: true }, DEFAULTS, { o: [0, 0, 0], dir: [-0.591, 0, 0.806].map(v => v / Math.hypot(0.591, 0.806)), side: [-0.806, 0, -0.591].map(v => v / Math.hypot(0.591, 0.806)), up: [0, 1, 0], face, lean, channels: ch });
  assert.ok(M.meshVolume(dressedSt.P, dressedSt.T) > 0.2 * M.meshVolume(st.P, st.T) && M.meshVolume(dressedSt.P, dressedSt.T) < M.meshVolume(st.P, st.T), 'dressing takes stone away, never adds');
});

test('head 0: a tall stone keeps its head', () => {
  let higher = 0;
  for (const seed of [11, 12, 13, 14, 15, 16]) {
    const a = stoneOf(1, 1.6, 1.1, seed), b = stoneOf(1, 1.6, 1.1, seed, { head: false });
    let ta = -Infinity, tb = -Infinity; for (let i = 1; i < a.P.length; i += 3) ta = Math.max(ta, a.P[i]); for (let i = 1; i < b.P.length; i += 3) tb = Math.max(tb, b.P[i]);
    if (tb > ta + 0.005) higher++;
  }
  assert.ok(higher >= 4, `the head stands higher without its slanted break on ${higher} of 6 stones`);
});
