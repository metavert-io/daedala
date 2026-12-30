// Tearing cloth (src/solvers/cloth.js, o.tear), against measurements:
// - strain at break: a dog-bone test piece of copy paper breaks at about the strain at break measured for bond paper (1.8 %
//   along the machine direction; Paper on Web, "Properties of paper", paperonweb.com/paperpro.htm), a woven cotton at
//   about its own (22 % along the warp: Afroz and Islam 2021, Heliyon 7 e08243), some ten times as far: the ratio within a
//   third of the measured one;
// - tear force: a trouser test (ISO 13937-2's shape, the legs pulled apart at 180 degrees) of the cotton tears at about its
//   measured tear force (Elmendorf, ASTM D1424: 11.3 N; Lakshmaiya et al. 2024, Eng. Proc. 61(1) 15), within a factor of
//   two, with nothing fitted: a tip tears when the pull on it reaches the tear energy, 2 F for legs 180 degrees apart (it
//   gives 7.4 N on this 4 mm mesh and 11.4 N on a 3 mm one). Paper and board tear at a third and a fifth of theirs in
//   this test: not checked here (see the solver's notes);
// - direction: paper pulled tears across the pull, whatever way its starter cut points (a cut 30 degrees off turns square
//   to the pull, as a crack turns to open against the greatest stress), and a woven fabric cut on the bias tears along a
//   thread instead (the weave: the threads across the line break one by one);
// - the sheet really parts (two pieces after it breaks; its copies are where their points were), the energy never grows
//   when it tears, and with no pins or ground its momentum stays what it was;
// - two resolutions: a steel ball through a framed paper panel tears about as long a tear on the page's coarse mesh as in
//   the fine bake (within a factor of two; 0.79 measured).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { createCloth, tearSheet, tearMaterial, edgesAlong, tornFrames, TEAR_MATERIALS } from '../../src/solvers/cloth.js';
import { Geometry } from '../../src/geo/geometry.js';
import cloth from '../../src/ops/cloth.js';
import { tempDir, rejectsWith } from './helpers.js';

// pieces of a mesh: triangles joined by shared points
const pieces = c => {
  const up = Int32Array.from({ length: c.n }, (_, i) => i), find = i => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
  for (let t = 0; t < c.tris.length; t += 3) for (let k = 1; k < 3; k++) { const a = find(c.tris[t]), b = find(c.tris[t + k]); if (a !== b) up[a] = b; }
  const roots = new Set(); for (let t = 0; t < c.tris.length; t += 3) roots.add(find(c.tris[t]));
  return roots.size;
};

// a dog-bone test piece (tabs 40 mm wide, a gauge 20 mm wide and 60 mm long, cosine shoulders), clamped by its tabs (the
// grain along its length) and pulled; the strain at the first break read over 40 mm of the gauge (an extensometer)
function dogBone(material, { spacing = 0.003, speed = 0.3, substeps = 50 } = {}) {
  const W = 0.04, L = 0.16, g = 0.02, gl = 0.06, clampL = 0.02;
  const half = y => { const d = Math.abs(y - L / 2); return d < gl / 2 ? g / 2 : d < gl / 2 + 0.02 ? g / 2 + (W - g) / 2 * (1 - Math.cos(Math.PI * (d - gl / 2) / 0.02)) / 2 : W / 2; };
  const M = tearMaterial({ material, grain: [0, 1, 0] });
  const sheet = tearSheet({ w: W, h: L, spacing, jitter: M.weave ? 0 : 0.3, plane: 'xy', seed: 3, outline: (x, y) => Math.abs(x - W / 2) <= half(y) + 1e-9 });
  const n = sheet.P.length / 3, pinned = new Uint8Array(n), top = [], mA = [], mB = [];
  for (let i = 0; i < n; i++) { const y = sheet.P[i * 3 + 1]; if (y < clampL) pinned[i] = 1; else if (y > L - clampL) { pinned[i] = 1; top.push(i); } if (Math.abs(y - (L / 2 - 0.02)) < spacing / 2) mA.push(i); if (Math.abs(y - (L / 2 + 0.02)) < spacing / 2) mB.push(i); }
  const c = createCloth({ P: sheet.P, tris: sheet.tris, pinned, gravity: 0, damping: 2, drag: 0, bend: M.bend, tear: M, reactions: true });
  const meanY = ids => ids.reduce((s, i) => s + c.P[i * 3 + 1], 0) / ids.length, gauge0 = meanY(mB) - meanY(mA), top0 = top.map(i => c.P[i * 3 + 1]);
  const fps = 20000; let eps = 0, broke = null, fmax = 0, parted = false;
  for (let f = 1; f < fps && !parted; f++) {
    top.forEach((i, k) => c.setPin(i, [c.P[i * 3], top0[k] + speed * f / fps, c.P[i * 3 + 2]]));
    c.step(1 / fps, substeps, null, f / fps);
    let F = 0; for (const i of top) F -= c.reactions[i * 3 + 1];
    fmax = Math.max(fmax, F);
    if (!c.cuts) eps = (meanY(mB) - meanY(mA)) / gauge0 - 1; else if (!broke) broke = { strain: eps, force: F };
    parted = !!broke && F < fmax * 0.05;
  }
  return { c, M, broke, parted, fmax, n0: n };
}

test('a dog-bone of paper breaks at about paper\'s strain at break, one of cotton at about cotton\'s, ten times as far', () => {
  const paper = dogBone('paper'), cotton = dogBone('fabric', { speed: 1, substeps: 20 });
  for (const [name, r] of [['paper', paper], ['cotton', cotton]]) {
    assert.ok(r.broke, `${name} broke`);
    // (it breaks first at the shoulder, where the strain gathers: a little short of the gauge's own strain at break)
    const share = r.broke.strain / r.M.strain[0];
    assert.ok(share > 0.55 && share < 1.05, `${name}: broke at ${(r.broke.strain * 100).toFixed(2)} %, measured ${(r.M.strain[0] * 100).toFixed(1)} % (${share.toFixed(2)})`);
    assert.ok(r.parted, `${name} came apart`);
    assert.equal(pieces(r.c), 2, `${name} is in two pieces`);
    assert.ok(r.c.n > r.n0 && r.c.version > 0, `${name}: points copied where it parted (${r.n0} -> ${r.c.n})`);
  }
  const ratio = cotton.broke.strain / paper.broke.strain, want = TEAR_MATERIALS.fabric.strain[0] / TEAR_MATERIALS.paper.strain[0];
  assert.ok(Math.abs(ratio / want - 1) < 0.35, `cotton stretches ${ratio.toFixed(1)} times as far as paper before breaking, measured ${want.toFixed(1)}`);
});

// a trouser test: a strip 120 x 50 mm slit 40 mm along its middle, each leg turned 90 degrees at the slit's end (round a
// radius r), one up and one down, so they start 180 degrees apart; the legs' ends clamped and pulled apart. The mean pull
// while the tear runs from 10 mm past the slit to 20 mm from the end.
function trouser(material, { spacing = 0.004, speed = 0.2, r = 0.008 } = {}) {
  const len = 0.12, w = 0.05, slit = 0.04, clampL = 0.01;
  const M0 = TEAR_MATERIALS[material];
  const sheet = tearSheet({ w: len, h: w, spacing, jitter: M0.weave ? 0 : 0.3, plane: 'xy', seed: 5, keepRow: w / 2 });
  const n0 = sheet.P.length / 3, rest = sheet.P;
  const row = []; for (let i = 0; i < n0; i++) if (Math.abs(rest[i * 3 + 1] - w / 2) < 1e-7 && rest[i * 3] <= slit + 1e-7) row.push(i);
  row.sort((a, b) => rest[a * 3] - rest[b * 3]);
  const cut = []; for (let k = 0; k + 1 < row.length; k++) cut.push([row[k], row[k + 1]]);
  const pinned = new Uint8Array(n0); for (let i = 0; i < n0; i++) if (rest[i * 3] < clampL + 1e-9) pinned[i] = 1;
  const M = tearMaterial({ material, grain: [1, 0, 0], cut, rest, every: 5 });
  const c = createCloth({ P: rest, tris: sheet.tris, pinned, gravity: 0, damping: 5, drag: 0, bend: M.bend, tear: M, reactions: true });
  // the legs turned: each point (the slit's copies too) by the side of its triangles
  const side = new Int8Array(c.n);
  for (let t = 0; t < c.tris.length; t += 3) { let yc = 0; for (let k = 0; k < 3; k++) yc += rest[c.root[c.tris[t + k]] * 3 + 1] / 3; for (let k = 0; k < 3; k++) side[c.tris[t + k]] = yc < w / 2 ? -1 : 1; }
  for (let i = 0; i < c.n; i++) {
    const s = slit - rest[c.root[i] * 3]; if (s <= 0) continue;
    const q = Math.PI * r / 2;
    if (s < q) { c.P[i * 3] = slit - r * Math.sin(s / r); c.P[i * 3 + 2] = side[i] * (r - r * Math.cos(s / r)); } else { c.P[i * 3] = slit - r; c.P[i * 3 + 2] = side[i] * (r + s - q); }
  }
  const legs = []; for (let i = 0; i < c.n; i++) if (c.pinned[i]) legs.push([i, side[i], c.P[i * 3], c.P[i * 3 + 1], c.P[i * 3 + 2]]);
  const fps = 20000, F = [];
  for (let f = 1; f <= fps * 0.3; f++) {
    for (const [i, sg, x, y, z] of legs) c.setPin(i, [x, y, z + sg * speed * f / fps]);
    c.step(1 / fps, 10, null, f / fps);
    let Fz = 0; for (const [i, sg] of legs) if (sg > 0) Fz -= c.reactions[i * 3 + 2];
    let far = 0; for (const e of c.cutEdges()) far = Math.max(far, e.mid[0]);
    if (f % 50 === 0) F.push([Fz, far]);
    if (far > len - 0.015) break;
  }
  const run = F.filter(([, far]) => far > slit + 0.01 && far < len - 0.02);
  return { c, M, mean: run.reduce((s, x) => s + x[0], 0) / Math.max(1, run.length), samples: run.length };
}

test('a trouser test of woven cotton tears at about its measured tear force', () => {
  const r = trouser('fabric'), want = TEAR_MATERIALS.fabric.energy / 2;
  assert.ok(r.samples > 20, `the tear ran (${r.samples} samples)`);
  assert.ok(r.mean > want * 0.5 && r.mean < want * 2, `mean tearing force ${r.mean.toFixed(2)} N, measured ${want.toFixed(1)} N`);
});

// a sheet 80 x 120 mm clamped along its short ends and pulled along its length (y), with a starter cut 12 mm long at the
// middle of one long side; the tear's direction from the opened edges' rest midpoints past the cut (their principal axis)
function direction(material, { nick = 0, bias = 0, spacing = 0.003 } = {}) {
  const W = 0.08, H = 0.12, clampL = 0.01, weave = !!TEAR_MATERIALS[material].weave;
  const sheet = tearSheet({ w: W, h: H, spacing, jitter: weave ? 0 : 0.3, angle: bias, plane: 'xy', seed: 7 });
  const P = sheet.P, n = P.length / 3;
  const to = [Math.cos(nick) * 0.012, H / 2 + Math.sin(nick) * 0.012, 0], cut = edgesAlong(P, sheet.tris, [0, H / 2, 0], to);
  const pinned = new Uint8Array(n), top = [];
  for (let i = 0; i < n; i++) { const y = P[i * 3 + 1]; if (y < clampL) pinned[i] = 1; else if (y > H - clampL) { pinned[i] = 1; top.push(i); } }
  const M = tearMaterial({ material, grain: weave ? [Math.cos(bias), Math.sin(bias), 0] : [0, 1, 0], cut });
  const c = createCloth({ P, tris: sheet.tris, pinned, gravity: 0, damping: 2, drag: 0, bend: M.bend, tear: M });
  const fps = 20000, top0 = top.map(i => c.P[i * 3 + 1]), started = c.cuts;
  for (let f = 1; f < fps; f++) {
    top.forEach((i, k) => c.setPin(i, [c.P[i * 3], top0[k] + 0.5 * f / fps, c.P[i * 3 + 2]]));
    c.step(1 / fps, 20, null, f / fps);
    let far = 0; for (const e of c.cutEdges()) far = Math.max(far, e.mid[0]);
    if (far > W - 0.01 || c.cuts > started + 200) break;
  }
  const ce = c.cutEdges().filter(e => e.time > 0 && e.mid[0] > 0.015 && e.mid[0] < W - 0.005);
  const m = [0, 1].map(q => ce.reduce((s, e) => s + e.mid[q], 0) / ce.length);
  let sxx = 0, sxy = 0, syy = 0; for (const e of ce) { const dx = e.mid[0] - m[0], dy = e.mid[1] - m[1]; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
  return { angle: 0.5 * Math.atan2(2 * sxy, sxx - syy) * 180 / Math.PI, count: ce.length, pieces: pieces(c) };
}

test('paper tears square to the pull even from a slanting cut; a fabric cut on the bias tears along its thread', () => {
  const p = direction('paper', { nick: 30 * Math.PI / 180 }), f = direction('fabric', { bias: 20 * Math.PI / 180, nick: 20 * Math.PI / 180 });
  assert.ok(p.count > 10 && f.count > 10, `the tears ran (${p.count}, ${f.count} edges)`);
  assert.ok(Math.abs(p.angle) < 15, `paper's tear runs at ${p.angle.toFixed(1)} degrees to the square of the pull`);
  assert.ok(Math.abs(f.angle - 20) < 5, `the fabric's tear runs at ${f.angle.toFixed(1)} degrees, its threads at 20`);
});

test('tearing makes no energy, and with nothing holding the sheet its momentum stays what it was', () => {
  // a free sheet of paper, its two halves flung apart; no gravity, damping or air
  const sheet = tearSheet({ w: 0.1, h: 0.1, spacing: 0.005, jitter: 0.3, plane: 'xy', seed: 9 });
  const n = sheet.P.length / 3, c = createCloth({ P: sheet.P, tris: sheet.tris, gravity: 0, damping: 0, drag: 0, bend: 0.02, tear: 'paper' });
  // (+-50 m/s at its edges: paper stores ~32 J/m^2 at its strain at break, so slower halves would only stretch it)
  for (let i = 0; i < n; i++) { c.V[i * 3 + 1] = (sheet.P[i * 3 + 1] - 0.05) * 1000; c.V[i * 3 + 2] = 3; }
  const p0 = c.momentum(), E0 = c.kinetic() + c.elastic();
  let most = E0;
  for (let f = 0; f < 40; f++) { c.step(1 / 20000, 20); most = Math.max(most, c.kinetic() + c.elastic()); }
  assert.ok(c.cuts > 5 && c.n > n, `it tore (${c.cuts} edges, ${c.n - n} copies)`);
  const p1 = c.momentum(), scale = Math.hypot(...p0) + 1e-6;
  for (let q = 0; q < 3; q++) assert.ok(Math.abs(p1[q] - p0[q]) < 1e-6 * scale + 1e-9, `momentum ${q}: ${p0[q]} -> ${p1[q]}`);
  assert.ok(most <= E0 * 1.001, `energy ${E0} -> at most ${most}`);
  // every copy sits where a point of the input could reach: its root is an input point
  for (let i = n; i < c.n; i++) assert.ok(c.root[i] < n && c.parent[i] < i, `copy ${i}: root ${c.root[i]}, parent ${c.parent[i]}`);
});

test('without tear nothing changes: no room for copies, no events', () => {
  const sheet = tearSheet({ w: 0.2, h: 0.2, spacing: 0.04, jitter: 0, plane: 'xy' });
  const c = createCloth({ P: sheet.P, tris: sheet.tris });
  assert.equal(c.capacity, c.n); assert.equal(c.P.length, c.n * 3); assert.equal(c.version, 0); assert.deepEqual(c.torn, []);
});

const run = build => cook(graph('t', build), { cacheDir: tempDir() });
test('the cloth op tears: a nicked sheet hanging by its top tears under its weight with a weak tear, and keeps its frames', async () => {
  // a 0.3 x 0.3 m sheet hanging from its top row, nicked 5 cm down from the middle of the top; with a strain at break of
  // 0.002 % (its weight strains it about 0.003 % at the top) it tears from the nick under its own weight
  const sheet = g => g.generate('sheet', { code: () => {
    const N = 13, P = [], pin = [], polys = [];
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { P.push(i / (N - 1) * 0.3 - 0.15, 2 - j / (N - 1) * 0.3, 0); pin.push(j === 0 ? 1 : 0); }
    for (let j = 0; j + 1 < N; j++) for (let i = 0; i + 1 < N; i++) { const a = j * N + i; polys.push([a, a + 1, a + N + 1, a + N]); }
    return { P, polys, attribs: { pin } };
  } });
  const tear = { material: 'paper', strain: 2e-5, cut: [[[0, 2, 0], [0, 1.95, 0]]] };
  const out = (await run(g => g.cloth('torn', sheet(g), { seconds: 1, fps: 200, substeps: 20, density: 0.5, bakeFps: 50, tear }))).values.get('torn');
  assert.ok(out.detail.cloth.torn > 4, `copies made: ${out.detail.cloth.torn}`);
  assert.equal(out.pointCount, out.detail.cloth.points);
  assert.ok(out.points.has('pin') && out.points.has('v'), 'attributes carried to the copies');
  assert.equal(out.frames.attribs.get('P').data.length, out.frames.times.length * out.pointCount * 3);
  await rejectsWith('setting_type', () => run(g => g.cloth('bad', sheet(g), { seconds: 0.1, tear: { material: 'tissue' } })));
  await rejectsWith('setting_type', () => run(g => g.cloth('bad2', sheet(g), { seconds: 0.1, tear: { strength: -1, strain: 0.01 } })));
});

test('tornFrames: each copy plays where its point was until it parted', () => {
  // three points; point 3 copied from 1 after the first frame, point 4 from 3 after the second
  const frames = [Float32Array.of(0, 0, 0, 1, 0, 0, 2, 0, 0), Float32Array.of(0, 0, 0, 1, 1, 0, 2, 0, 0, 1, -1, 0), Float32Array.of(0, 0, 0, 1, 2, 0, 2, 0, 0, 1, -2, 0, 1, -3, 0)];
  const parent = Int32Array.of(0, 1, 2, 1, 3), out = tornFrames(frames, parent, 5);
  assert.deepEqual([...out.subarray(9, 15)], [1, 0, 0, 1, 0, 0]);
  assert.deepEqual([...out.subarray(15 + 9, 15 + 15)], [1, -1, 0, 1, -1, 0]);
  assert.deepEqual([...out.subarray(30 + 9, 30 + 15)], [1, -2, 0, 1, -3, 0]);
});

// a paper panel 160 x 160 mm held in a frame, a 50 mm steel ball through its middle at 20 m/s (pushing the sheet out of
// itself, never slowed): the length of tear at the page's resolution (12 mm, 60 fps, 20 substeps) against the bake's (4 mm,
// 1,000 fps, 4 us substeps), 50 ms each
function strike({ spacing, fps, substeps, every, perCheck }) {
  const w = 0.16, M = tearMaterial({ material: 'paper', every, perCheck });
  const sheet = tearSheet({ w, h: w, spacing, jitter: 0.3, plane: 'xy', origin: [-w / 2, 1, 0], seed: 2 });
  const n = sheet.P.length / 3, pinned = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const x = sheet.P[i * 3], y = sheet.P[i * 3 + 1] - 1; if (y > w - 1e-6 || y < 1e-6 || x < -w / 2 + 1e-6 || x > w / 2 - 1e-6) pinned[i] = 1; }
  const R = 0.025, c0 = [0, 1 + w / 2, -0.03]; let tb = 0;
  const contact = P => { const z = c0[2] + 20 * tb; for (let i = 0; i < P.length / 3; i++) { const dx = P[i * 3] - c0[0], dy = P[i * 3 + 1] - c0[1], dz = P[i * 3 + 2] - z; if (Math.abs(dz) > R) continue; const d = Math.hypot(dx, dy, dz); if (d < R && d > 1e-9) { const k = R / d; P[i * 3] = c0[0] + dx * k; P[i * 3 + 1] = c0[1] + dy * k; P[i * 3 + 2] = z + dz * k; } } };
  const c = createCloth({ P: sheet.P, tris: sheet.tris, pinned, damping: 1, bend: M.bend, contact: (P, prev, hh) => { tb += hh; contact(P); }, tear: M });
  for (let f = 0; f < Math.round(0.05 * fps); f++) c.step(1 / fps, substeps);
  let len = 0; for (const e of c.cutEdges()) { const [a, b] = e.points; len += Math.hypot(sheet.P[a * 3] - sheet.P[b * 3], sheet.P[a * 3 + 1] - sheet.P[b * 3 + 1]); }
  return { len, holes: pieces(c) };
}

test('a ball through a framed paper panel tears about as much at the page\'s resolution as in the bake', () => {
  const live = strike({ spacing: 0.012, fps: 60, substeps: 20, every: 2, perCheck: 2 }), bake = strike({ spacing: 0.004, fps: 1000, substeps: 250, every: 10, perCheck: 1 });
  assert.ok(bake.len > 0.1, `the bake tore ${(bake.len * 1000).toFixed(0)} mm`);
  const ratio = live.len / bake.len;
  assert.ok(ratio > 0.5 && ratio < 2, `live tore ${(live.len * 1000).toFixed(0)} mm, the bake ${(bake.len * 1000).toFixed(0)} mm (${ratio.toFixed(2)})`);
});

// (a sheet with room for copies and none made, and one that tears: what was laid on its points, corners and polygons stays)
const patch = (N, size) => {
  const P = new Float32Array(N * N * 3), polys = [];
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) P.set([i / (N - 1) * size - size / 2, 2 - j / (N - 1) * size, 0], (j * N + i) * 3);
  for (let j = 0; j + 1 < N; j++) for (let i = 0; i + 1 < N; i++) { const a = j * N + i; polys.push([a, a + 1, a + N + 1, a + N]); }
  const src = Geometry.fromPositions(P).setPolys(polys);
  src.points.set('pin', 'f32', 1, Float32Array.from({ length: N * N }, (_, i) => (i < N ? 1 : 0)));
  return { src, P, polys, n: N * N };
};
const cookCloth = (src, settings) => {
  const ctx = { limits: undefined, reserve() {}, alloc: (T, n) => new T(n), fail: (code, m) => { throw new Error(`${code}: ${m}`); } };
  const op = cloth.find(o => o.name === 'cloth'), s = Object.fromEntries(Object.entries(op.settings).map(([k, v]) => [k, structuredClone(v.default)]));
  return op.cook(ctx, [src], Object.assign(s, settings));
};
test('a sheet that may tear and does not comes out with the points it had', () => {
  const out = cookCloth(patch(2, 0.3).src, { seconds: 0.1, fps: 60, bakeFps: 60, tear: { material: 'paper' } });
  assert.equal(out.pointCount, 4); assert.equal(out.P.length, 12); assert.equal(out.detail.cloth.torn, 0);
  assert.ok([...out.P, ...out.points.data('v'), ...out.points.data('water')].every(Number.isFinite));
});

test('a torn sheet keeps its names, corners and polygons: strings, vertex and primitive attributes', () => {
  // (a string on each point, a uv on each corner and a material on each polygon)
  const { src, P, polys, n } = patch(13, 0.3);
  src.points.set('name', 'str', 1, Array.from({ length: n }, (_, i) => `p${i}`));
  src.verts.set('uv', 'f32', 2, Float32Array.from({ length: src.vertCount * 2 }, (_, k) => P[src.vertPoint[k >> 1] * 3 + (k & 1)]));
  src.prims.set('material', 'str', 1, polys.map((_, p) => `m${p}`));
  const out = cookCloth(src, { seconds: 1, fps: 200, substeps: 20, density: 0.5, tear: { material: 'paper', strain: 2e-5, cut: [[[0, 2, 0], [0, 1.95, 0]]] } });
  const uv = out.verts.data('uv'), name = out.points.data('name'), mat = out.prims.data('material');
  assert.ok(out.detail.cloth.torn > 4, `copies made: ${out.detail.cloth.torn}`);
  assert.equal(name.length, out.pointCount); assert.equal(mat.length, out.primCount); assert.equal(uv.length, out.vertCount * 2);
  for (let v = 0; v < out.vertCount; v++) {
    const i = Number(name[out.vertPoint[v]].slice(1));   // the input point this corner's point is, or was copied from
    assert.ok(uv[v * 2] === P[i * 3] && uv[v * 2 + 1] === P[i * 3 + 1], `corner ${v}: its uv is its own point's`);
  }
  for (let t = 0; t < out.primCount; t++) {
    const poly = polys[Number(mat[t].slice(1))];
    for (let k = 0; k < 3; k++) assert.ok(poly.includes(Number(name[out.vertPoint[t * 3 + k]].slice(1))), `triangle ${t} lies in the polygon its material names`);
  }
});

test('a sheet of a material that tears has its weight and its bending, unless the node or the setting gives others', () => {
  const blown = (tear, more = {}) => Array.from(cookCloth(patch(5, 0.3).src, { seconds: 0.2, fps: 60, wind: [0, 0, 2], tear, ...more }).P);
  const M = TEAR_MATERIALS.cardboard, same = (a, b) => a.every((x, i) => x === b[i]);
  const own = blown({ material: 'cardboard' });
  assert.ok(same(own, blown({ material: 'cardboard', density: M.density, bend: M.bend })), 'the material\'s own');
  assert.ok(!same(own, blown({ material: 'cardboard', density: 0.25, bend: 0.01 })), 'not the defaults of a sheet that does not tear');
  assert.ok(same(blown({ material: 'cardboard', density: 0.5, bend: 0.02 }), blown({ material: 'cardboard' }, { density: 0.5, bend: 0.02 })), 'the node\'s, set to others');
  assert.throws(() => cloth.find(o => o.name === 'cloth').settings.tear.check({ material: 'paper', density: -1 }, 'tear', { name: 'cloth' }, 'n'), /density/);
});

test('a pinned point that a tear has split is moved with its copies', () => {
  // (a curtain pinned along its top, cut down from the pin in the middle: that pin's two halves stay on their ring)
  const N = 9, w = 0.2, P = new Float32Array(N * N * 3), tris = [], id = (i, j) => i + N * j, pinned = new Uint8Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { P.set([i * w / (N - 1), 1 - j * w / (N - 1), 0], id(i, j) * 3); if (j === 0) pinned[id(i, j)] = 1; }
  for (let j = 0; j + 1 < N; j++) for (let i = 0; i + 1 < N; i++) tris.push(id(i, j), id(i, j + 1), id(i + 1, j + 1), id(i, j), id(i + 1, j + 1), id(i + 1, j));
  const c = createCloth({ P, tris: Int32Array.from(tris), pinned, tear: { material: 'fabric', cut: [0, 1, 2].map(j => [id(4, j), id(4, j + 1)]) } });
  c.step(1 / 60, 4);
  const copies = []; for (let i = N * N; i < c.n; i++) if (c.root[i] === 4) copies.push(i);
  assert.ok(copies.length >= 1, `the pin was split: ${c.n - N * N} copies`);
  c.setPin(4, [0.1, 1, 0.05]); c.step(1 / 60, 4);
  for (const i of [4, ...copies]) assert.ok(Math.abs(c.P[i * 3 + 2] - 0.05) < 1e-6, `point ${i} at z ${c.P[i * 3 + 2]}`);
  assert.ok(Math.abs(c.P[3 * 3 + 2]) < 1e-6, 'its neighbour on the rail stays');
});
