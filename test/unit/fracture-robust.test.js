// fracture on hard inputs: every piece closed, the volumes adding up, and no input that runs without end.
//
//   - property tests over many meshes: thin slabs, boxes far from the origin (1e5 to 1e7 m), lumpy non-convex balls (poles
//     where many triangles meet), L-shaped prisms, two boxes meeting at one point, seeds on one plane;
//   - panes a few float32 steps thick far from the origin, and plates a fraction of a micrometre thick: the tolerance was
//     four float32 steps at the distance from the origin, more than such a part's thickness, and the part was welded flat
//     (a 2 mm pane at 10 km lost two thirds of its volume) or kept whole on both sides of a plane;
//   - a NaN or an infinity in the points or the seeds is refused (it dropped every triangle near it without a word);
//   - the cap's loops that touch at a point are all capped (when the turn rule failed, a loop starting at the point's
//     second segment once dropped every cap of that plane: open pieces);
//   - inputs made to be slow end: the mending's splits, a polygon that fans from no start, a cap of very many points, a
//     point where thousands of the cut's segments meet, too many seed points.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { graph, cook, stats, registry, Geometry, DaedalaError } from '../../src/index.js';
import { GEO_LIMITS } from '../../src/geo/limits.js';
import { capLoops } from '../../src/ops/fracture.js';
import { rejectsWith, tempDir } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));

// ---------------------------------------------------------------- meshes (closed, built in float64; the op reads float32)
const rng = seed => { let s = seed >>> 0 || 1; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); };
const rotate = (p, [a, b, c]) => {   // degrees about x, then y, then z
  let [x, y, z] = p; const r = Math.PI / 180;
  [y, z] = [y * Math.cos(a * r) - z * Math.sin(a * r), y * Math.sin(a * r) + z * Math.cos(a * r)];
  [x, z] = [x * Math.cos(b * r) + z * Math.sin(b * r), -x * Math.sin(b * r) + z * Math.cos(b * r)];
  [x, y] = [x * Math.cos(c * r) - y * Math.sin(c * r), x * Math.sin(c * r) + y * Math.cos(c * r)];
  return [x, y, z];
};
const place = (pts, centre, rot) => pts.flatMap(p => rotate(p, rot).map((v, k) => v + centre[k]));
function box(size, centre = [0, 0, 0], rot = [0, 0, 0]) {
  const h = size.map(v => v / 2), pts = [];
  for (let k = 0; k < 8; k++) pts.push([k & 1 ? h[0] : -h[0], k & 2 ? h[1] : -h[1], k & 4 ? h[2] : -h[2]]);
  return { P: place(pts, centre, rot), polys: [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]] };
}
// a lumpy ball: a UV sphere (its poles fanned: points where many triangles meet) with radial noise (0.4: deep dents)
function lumpy(r, rot, noise, rand, nu = 24, nv = 14) {
  const pts = [], polys = [], w = Array.from({ length: 6 }, () => [rand() * 6, rand() * 6, rand() * 6, rand() * 3 + 1]);
  const rad = (x, y, z) => r * (1 + noise * w.reduce((s, [a, b, c, f]) => s + Math.sin(f * x + a) * Math.sin(f * y + b) * Math.sin(f * z + c), 0) / 3);
  pts.push([0, rad(0, 1, 0), 0]);
  for (let j = 1; j < nv; j++) for (let i = 0; i < nu; i++) { const th = Math.PI * j / nv, ph = 2 * Math.PI * i / nu, d = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)], q = rad(...d); pts.push(d.map(v => v * q)); }
  pts.push([0, -rad(0, -1, 0), 0]);
  const id = (j, i) => 1 + (j - 1) * nu + ((i + nu) % nu), S = pts.length - 1;
  for (let i = 0; i < nu; i++) polys.push([0, id(1, i + 1), id(1, i)]);
  for (let j = 1; j < nv - 1; j++) for (let i = 0; i < nu; i++) polys.push([id(j, i), id(j, i + 1), id(j + 1, i + 1), id(j + 1, i)]);
  for (let i = 0; i < nu; i++) polys.push([S, id(nv - 1, i), id(nv - 1, i + 1)]);
  return { P: place(pts, [0, 0, 0], rot), polys };
}
// an L-shaped prism (non-convex caps)
function ell(s, t, depth, rot) {
  const o = [[0, 0], [s, 0], [s, t], [t, t], [t, s], [0, s]], n = o.length, pts = [...o.map(([x, y]) => [x - s / 2, y - s / 2, -depth / 2]), ...o.map(([x, y]) => [x - s / 2, y - s / 2, depth / 2])];
  const polys = [[...Array(n).keys()].reverse(), [...Array(n).keys()].map(i => i + n)];
  for (let i = 0; i < n; i++) polys.push([i, (i + 1) % n, (i + 1) % n + n, i + n]);
  return { P: place(pts, [0, 0, 0], rot), polys };
}
// two unit boxes sharing one corner, the origin (one part; a cut through that point touches itself there)
function pinched() {
  const A = box([1, 1, 1], [0.5, 0.5, 0.5]), B = box([1, 1, 1], [-0.5, -0.5, -0.5]), P = A.P.slice();
  for (let k = 0; k < 7; k++) P.push(...B.P.slice(k * 3, k * 3 + 3));
  return { P, polys: [...A.polys, ...B.polys.map(p => p.map(k => (k === 7 ? 0 : 8 + k)))] };
}

// ---------------------------------------------------------------- checks
// the signed volume of polygons (fans) over points P (as written: float32), about a point o near them
function volumeOf(P, polys, o) {
  let v = 0;
  for (const poly of polys) {
    const at = i => [P[i * 3] - o[0], P[i * 3 + 1] - o[1], P[i * 3 + 2] - o[2]], a = at(poly[0]);
    for (let k = 1; k + 1 < poly.length; k++) { const b = at(poly[k]), c = at(poly[k + 1]); v += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6; }
  }
  return v;
}
// per piece: its volume, and its edges that are not used once each way by its own triangles (0 for a closed, manifold piece)
function pieces(g, o) {
  const piece = g.prims.data('piece'), out = new Map();
  for (let p = 0; p < g.primCount; p++) {
    const vs = Array.from(g.vertPoint.subarray(g.primStart[p], g.primStart[p + 1])), k = piece[p];
    if (!out.has(k)) out.set(k, { volume: 0, edges: new Map() });
    const e = out.get(k); e.volume += volumeOf(g.P, [vs], o);
    for (let i = 0; i < vs.length; i++) { const key = `${vs[i]},${vs[(i + 1) % vs.length]}`; e.edges.set(key, (e.edges.get(key) ?? 0) + 1); }
  }
  for (const e of out.values()) { let bad = 0; for (const [key, n] of e.edges) { const [a, b] = key.split(','); if (n !== 1 || e.edges.get(`${b},${a}`) !== 1) bad++; } e.badEdges = bad; delete e.edges; }
  return out;
}
// fracture a mesh; every piece closed and manifold and of positive volume, and their volumes the input's within `tol`
async function cut(mesh, { centre = [0, 0, 0], seeds = null, count = 8, seed = 0, tol }, what) {
  const { P, polys } = mesh;
  const r = await cook(graph('t', g => { const m = g.generate('m', { params: { P, polys }, code: ({ params }) => params }); g.fracture('f', seeds ? [m, g.points('s', { positions: seeds })] : [m], { count, seed }); }), { cacheDir: tempDir(), targets: ['f', 'm'] });
  const f = r.values.get('f'), m = r.values.get('m'), vin = volumeOf(m.P, polys, centre), ps = pieces(f, centre);
  let vout = 0;
  assert.ok(ps.size >= 1, `${what}: pieces`);
  for (const [k, e] of ps) { assert.equal(e.badEdges, 0, `${what}: piece ${k} is closed and manifold`); assert.ok(e.volume > 0, `${what}: piece ${k} has volume (${e.volume})`); vout += e.volume; }
  assert.ok(Math.abs(vout - vin) <= tol * Math.abs(vin), `${what}: the pieces' volume ${vout} is the mesh's ${vin} within ${tol} (${((vout - vin) / vin).toExponential(2)})`);
  const st = stats(f).mesh; assert.equal(st.openEdges, 0, what); assert.equal(st.nonManifoldEdges, 0, what);
  return { f, pieces: ps.size };
}

test('property: thin slabs, boxes far from the origin, lumpy balls, L prisms, pinched boxes, seeds on a plane: closed pieces whose volumes add up', { timeout: 600000 }, async () => {
  const N = 25;
  for (let t = 0; t < N; t++) {
    const rand = rng(t + 11), rot = () => [rand() * 360, rand() * 360, rand() * 360], count = 2 + Math.floor(rand() * 14);
    // a slab 1 m by 0.7 m, from a tenth to a hundred-thousandth of a metre thick, turned any way
    await cut(box([1, 10 ** (-1 - rand() * 4), 0.7], [0, 0, 0], rot()), { count, seed: t, tol: 1e-5 }, `slab ${t}`);
    // a box 1e5 to 1e7 m from the origin, a few thousand float32 steps across (the float32 output's rounding bounds the sum)
    const at = 10 ** (5 + rand() * 2), size = at * 2 ** -12 * (1 + rand() * 4), centre = [at * (rand() - 0.5), at, at * (rand() - 0.5)];
    await cut(box([size, size * (0.05 + rand()), size * 0.7], centre, rot()), { centre, count, seed: t, tol: 5e-4 }, `far ${t}`);
    await cut(lumpy(1, rot(), 0.1 + rand() * 0.4, rand), { count, seed: t, tol: 1e-6 }, `lumpy ${t}`);
    await cut(ell(1, 0.2 + rand() * 0.5, 0.3 + rand(), rot()), { count, seed: t, tol: 1e-6 }, `ell ${t}`);
    const pinchSeeds = t % 2 ? [[0.3, 0.3, 0.3], [-0.3, -0.3, -0.3]] : [[0.5, 0.5, 0.5], [-0.5, -0.5, -0.5], [0.5 + rand() * 0.2, 0.3, 0.4], [-0.4, -0.45, -0.5 + rand() * 0.1]];
    await cut(pinched(), { seeds: pinchSeeds, tol: 1e-6 }, `pinched ${t}`);
    // seeds all within a nanometre of one plane: planes between them nearly parallel to each other
    const flatSeeds = Array.from({ length: count }, () => [rand() - 0.5, (rand() - 0.5) * 1e-9, rand() - 0.5]);
    await cut(box([1, 1, 1]), { seeds: flatSeeds, tol: 1e-6 }, `seeds on a plane ${t}`);
  }
});

test('panes a few float32 steps thick far from the origin, and plates a fifth of a micrometre thick, are cut whole: none welded flat or kept by both sides', { timeout: 300000 }, async () => {
  // (a 2 mm pane at 10 km, two float32 steps thick there, lost two thirds of its volume; a cube of 4 mm, four steps a side,
  // gained a third)
  for (const [at, th] of [[1e4, 0.002], [1e4, 0.005], [3e5, 0.06], [1e6, 0.15], [1e7, 2]]) {
    const centre = [at, 0, 0];
    await cut(box([at * 1e-4, th, at * 1e-4], centre), { centre, count: 6, seed: 1, tol: 1e-3 }, `a ${th} m pane at ${at} m`);
  }
  for (const th of [1e-7, 2e-7]) await cut(box([1, th, 1]), { count: 4, seed: 1, tol: 1e-3 }, `a ${th} m plate`);
  // four float32 steps a side: its points as written are the steps themselves, so only about its volume
  const { pieces: n } = await cut(box([0.004, 0.004, 0.004], [1e4, 0, 0]), { centre: [1e4, 0, 0], count: 4, seed: 1, tol: 0.1 }, 'a 4 mm cube at 10 km');
  assert.equal(n, 4);
});

// the op's own cook, with a context as cook() gives it (inputs as they would come from a loaded file: load does not refuse a NaN)
const fracture = registry.get('fracture');
const ctxOf = (limits = undefined) => ({ node: 'f', op: 'fracture', limits, fail: (code, message, extra) => { throw new DaedalaError(code, message, extra); }, log() {} });
const settings = extra => ({ count: 3, seed: 0, by: '', neighbours: 24, ...extra });
const tetra = v => Geometry.fromPositions(Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, v])).setPolys([[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]]);

test('a point or a seed with a NaN or an infinity is refused, not dropped without a word', async () => {
  // (before: the tolerance became NaN, every point was on neither side of every plane, and the mesh was dropped)
  for (const v of [NaN, Infinity, -Infinity]) await rejectsWith('bad_input', () => fracture.cook(ctxOf(), [tetra(v)], settings()));
  const seeds = Geometry.fromPositions(Float32Array.from([0.1, 0.1, 0.1, NaN, 0, 0]));
  await rejectsWith('bad_input', () => fracture.cook(ctxOf(), [tetra(1), seeds], settings()));
  assert.ok(fracture.cook(ctxOf(), [tetra(1)], settings()).primCount > 0, 'a finite one is cut');
});

test('the cap\'s loops that touch at a point are all capped: a loop is never dropped for meeting another there', () => {
  // two loops through e (point 0): e a b and e c d, whose segments leaving e lie along one line (so the turn rule picks the
  // same one for both, and gives way to taking any unused segment). In this order the second loop starts at e's second
  // segment; once round, the old way took e's first segment again, found the loop not closed, and capped nothing.
  const P = [[0, 0, 0], [1, 0, 0], [0.5, 1, 0], [2, 0, 0], [1.5, 0.5, 0]], U = [1, 0, 0], V = [0, 1, 0];
  const segs = [[1, 2], [2, 0], [0, 1], [0, 3], [3, 4], [4, 0]];
  const loops = capLoops(segs, P, U, V);
  assert.equal(loops.reduce((n, l) => n + l.length, 0), segs.length, `every segment in a closed loop: ${JSON.stringify(loops)}`);
  // a path that does not close (the mesh was not closed) is left out; the loop that closes is kept
  const open = capLoops([[1, 2], [2, 0], [0, 1], [0, 3], [3, 4]], P, U, V);
  assert.deepEqual(open.map(l => l.length), [3]);
});

test('a point that thousands of the cut\'s segments leave is chained in a sort, not a look at each one each time; each wedge its own loop', () => {
  // k wedges round e (point 0), each e -> a_i -> b_i -> e, a_i and b_i a little apart at the same distance
  const k = 30000, P = [[0, 0, 0]], segs = [];
  for (let i = 0; i < k; i++) {
    const t = 2 * Math.PI * i / k, d = Math.PI / k;
    P.push([Math.cos(t), Math.sin(t), 0], [Math.cos(t + d), Math.sin(t + d), 0]);
    segs.push([0, 1 + 2 * i], [1 + 2 * i, 2 + 2 * i], [2 + 2 * i, 0]);
  }
  const t0 = performance.now(), loops = capLoops(segs, P, [1, 0, 0], [0, 1, 0]);
  assert.ok(performance.now() - t0 < 10000, `${(performance.now() - t0).toFixed(0)} ms`);
  assert.equal(loops.length, k);
  for (const l of loops) { assert.equal(l.length, 3); const w = l.filter(x => x).sort((a, b) => a - b); assert.equal(w[1], w[0] + 1, `a wedge's own points: ${l}`); }
});

// ---------------------------------------------------------------- inputs made to be slow (in a child with a time limit)
// the code of the cook's result ('cooked' when it cooked), or 'stopped' when the child ran out of time or memory
const cookChild = (build, timeout) => {
  const r = spawnSync(process.execPath, ['--max-old-space-size=3072', '--input-type=module', '-e', `import { graph, cook } from ${JSON.stringify(INDEX)};
let code = 'cooked', detail = null;
try { const r = await cook(graph('slow', ${build}), { cacheDir: process.argv[1], targets: ['f'] }); detail = r.values.get('f').detail.fracture; } catch (e) { code = e.code ?? String(e); }
console.log(JSON.stringify({ code, detail }));`, tempDir()], { encoding: 'utf8', timeout });
  if (r.status !== 0) return { code: `stopped (${r.signal ?? r.status})` };
  return JSON.parse(r.stdout.trim().split('\n').pop());
};

test('the mending\'s splits are bounded: points on one line, each split making more triangles of no area, end at once', { timeout: 120000 }, () => {
  // (before: 200 and 200 such triangles took 6 s and 600 MB; 1000 and 1000 ran for more than a minute)
  const r = cookChild(`g => {
    const M = 3000, P = [0, 0, 0], polys = [];
    for (let i = 0; i < M; i++) P.push((i + 1) / (M + 1), 0, 0);
    for (let j = 0; j <= M + 1; j++) P.push(1 + j, 0, 0);
    for (let i = 1; i < M; i++) polys.push([0, 1 + i, i]);
    for (let j = 1; j <= M; j++) polys.push([1 + M + j, 0, 2 + M + j]);
    g.fracture('f', g.generate('m', { params: { P, polys }, code: ({ params }) => params }), { count: 2 });
  }`, 30000);
  assert.equal(r.code, 'cooked');
});

test('a polygon that fans from no start (each of its points twice) is fanned from its first, after a bounded look', { timeout: 120000 }, () => {
  // (before: every start was tried to its last triangle, n^2 / 2 of them: 20 000 points took 47 s)
  const r = cookChild(`g => {
    const n = 20000, P = [];
    for (let i = 0; i < n; i++) { const r = i % 2 ? 0.8 : 1; P.push(r * Math.cos(2 * Math.PI * i / n), r * Math.sin(2 * Math.PI * i / n), 0); }
    g.fracture('f', g.generate('m', { params: { P, polys: [[...Array(n).keys(), ...Array(n).keys()]] }, code: ({ params }) => params }), { count: 2 });
  }`, 20000);
  assert.equal(r.code, 'cooked');
});

test('a cap of very many points is clipped within a bound, the rest fanned: the pieces closed, their volumes the mesh\'s', { timeout: 120000 }, () => {
  // a prism round a 20 000-gon, cut across: each cap has 20 000 points (before: 42 s)
  const r = cookChild(`g => {
    const n = 20000, P = [];
    for (const z of [-1, 1]) for (let i = 0; i < n; i++) P.push(Math.cos(2 * Math.PI * i / n), Math.sin(2 * Math.PI * i / n), z);
    const polys = [[...Array(n).keys()].reverse(), [...Array(n).keys()].map(i => i + n)];
    for (let i = 0; i < n; i++) polys.push([i, (i + 1) % n, (i + 1) % n + n, i + n]);
    g.fracture('f', [g.generate('m', { params: { P, polys }, code: ({ params }) => params }), g.points('s', { positions: [[0.01, 0.02, -0.5], [0.01, 0.02, 0.5]] })], {});
  }`, 30000);
  assert.equal(r.code, 'cooked');
  assert.equal(r.detail.pieces, 2);
  assert.ok(Math.abs(r.detail.piecesVolume - r.detail.volume) < 1e-6 * r.detail.volume, JSON.stringify(r.detail));
});

test('more seed points inside a part than count allows are refused at once', { timeout: 120000 }, () => {
  // (before: 6000 seeds, each piece clipped by its 500 nearest, ran past a minute)
  const r = cookChild(`g => {
    const pos = []; let s = 1; const r = () => ((s = (s * 16807) % 2147483647) / 2147483647 - 0.5) * 0.9;
    for (let i = 0; i < 6000; i++) pos.push([r(), r(), r()]);
    g.fracture('f', [g.box('b', { size: [1, 1, 1] }), g.points('s', { positions: pos })], { neighbours: 500 });
  }`, 20000);
  assert.equal(r.code, 'too_big');
});

test('what the pieces may hold (the node\'s limits) is checked as each piece is added, before the cut goes on', async () => {
  const { values } = await cook(graph('t', g => g.sphere('s', { radius: 1 })), { cacheDir: tempDir() });
  const ball = values.get('s');
  for (const limits of [{ ...GEO_LIMITS, points: 2000 }, { ...GEO_LIMITS, prims: 3000 }]) {
    const err = await rejectsWith('over_limit', () => fracture.cook(ctxOf(limits), [ball], settings({ count: 200, seed: 1 })));
    assert.match(err.message, /fracture's pieces have \d+ (points|triangles)/);
  }
});

// ---------------------------------------------------------------- round two
test('many small parts are found in one pass over the polygons, not one pass a part (each part was a look at every polygon)', { timeout: 120000 }, () => {
  // 200 000 open two-point lines: as many parts as polygons; before, 4e10 looks, none of them counted as work
  const r = cookChild(`g => {
    const n = 200000, P = new Float32Array(n * 6), polys = [];
    for (let i = 0; i < n; i++) { P.set([i * 3, 0, 0, i * 3 + 1, 0, 0], i * 6); polys.push([2 * i, 2 * i + 1]); }
    g.fracture('f', g.generate('m', { params: { P: Array.from(P), polys, closed: false }, code: ({ params }) => params }), { count: 2 });
  }`, 30000);
  assert.ok(['cooked', 'no_polygons'].includes(r.code), r.code);
});

test('seeds in one place are one seed: the cell is cut once, not lost (a plane between them had no direction)', async () => {
  const cube = g => g.box('cube', { size: [2, 2, 2] });
  for (const [positions, pieces] of [[[[0, 0, 0], [0, 0, 0]], 1], [[[-0.5, 0, 0], [0.5, 0, 0], [0.5, 0, 0]], 2], [[[-0.5, 0.1, 0], [0.5, 0, 0], [0.5, 0, 0], [-0.5, 0.1, 0]], 2]]) {
    const { values } = await cook(graph('t', g => g.fracture('f', [cube(g), g.points('s', { positions })], {})), { cacheDir: tempDir() });
    const f = values.get('f').detail.fracture;
    assert.equal(f.pieces, pieces, JSON.stringify(positions));
    assert.equal(f.emptyCells, 0);
    assert.ok(Math.abs(f.piecesVolume - 8) < 1e-9, `${f.piecesVolume}`);
  }
});

test('more seed points than a part may have stop the search at the first one past the limit; points outside its bounds are not ray-tested', { timeout: 120000 }, () => {
  const r = cookChild(`g => {
    const pos = []; let s = 1; const r = () => ((s = (s * 16807) % 2147483647) / 2147483647 - 0.5) * 1.9;
    for (let i = 0; i < 1000000; i++) pos.push(i % 2 ? [r(), r(), r()] : [r() + 50, r(), r()]);
    g.fracture('f', [g.box('b', { size: [2, 2, 2] }), g.points('s', { positions: pos })], {});
  }`, 30000);
  assert.equal(r.code, 'too_big');
});

test('a mesh far from the origin is mended as near it: its volume worked out about its own first point, not the origin', async () => {
  // the 2 m cube with a point in the middle of an edge (as a bevel leaves it), 2^23 m from the origin: about the origin each
  // triangle's term was some 4e14 m^3, rounding to about 0.06 each, and the mend's volume check refused it
  const o = 2 ** 23, P = [-1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1, 0, 1, 1].map(v => v + o);
  const polys = [[0, 4, 7, 3], [1, 2, 6, 5], [0, 1, 5, 4], [3, 7, 6, 2], [0, 3, 2, 1], [6, 8, 7, 4, 5], [8, 6, 7]];
  const { values } = await cook(graph('t', g => g.fracture('f', [g.generate('m', { params: { P, polys }, code: ({ params }) => params }), g.points('s', { positions: [[o - 0.5, o, o], [o + 0.5, o, o]] })], {})), { cacheDir: tempDir() });
  const f = values.get('f');
  assert.equal(f.detail.fracture.mended, 1);
  assert.equal(stats(f).mesh.openEdges, 0);
});

test('an open mesh is cut as it came: its winding is not turned by a volume it does not have', async () => {
  // a box 10 km from the origin without its far (+x) face, wound outward: about the origin its "volume" is the cone to the
  // missing face, negative, and every triangle was turned inward
  const o = 1e4, b = box([1, 1, 1], [o, 0, 0]);
  const polys = b.polys.filter(p => !(p.every(i => b.P[i * 3] > o)));
  const { values } = await cook(graph('t', g => g.fracture('f', [g.generate('m', { params: { P: b.P, polys }, code: ({ params }) => params }), g.points('s', { positions: [[o, -0.2, 0], [o, 0.2, 0]] })], {})), { cacheDir: tempDir() });
  const f = values.get('f'), P = f.P, ins = f.prims.data('inside');
  let top = 0;
  for (let p = 0; p < f.primCount; p++) {
    if (ins[p]) continue;
    const [a, c, d] = Array.from(f.vertPoint.subarray(f.primStart[p], f.primStart[p] + 3)).map(i => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]);
    if (![a, c, d].every(v => Math.abs(v[1] - 0.5) < 1e-6)) continue;
    const ny = (c[2] - a[2]) * (d[0] - a[0]) - (c[0] - a[0]) * (d[2] - a[2]);
    assert.ok(ny > 0, 'the top face still faces up'); top++;
  }
  assert.ok(top > 0);
});
