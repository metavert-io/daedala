// The machine's bounds: what its shapes, draw pieces, ropes, regions, contacts and audit may ask for, each counted before it
// is made or as it is done (solvers/machine-limits.js), so no setting or input makes a cook allocate without end or run for
// hours. Where the work was already bounded for real scenes, the results are what they were: a shape's surface points and a
// hull's planes are the same ones, only made without the unbounded part.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { graph, cook, DaedalaError } from '../../src/index.js';
import { surfacePoints, shapeSdf } from '../../src/solvers/shape-sdf.js';
import { convexHullFaces, hullPlanes, HULL_LIMITS } from '../../src/solvers/hull.js';
import { drawnColliders } from '../../src/solvers/machine-drawn.js';
import { auditRun } from '../../src/solvers/machine-audit.js';
import { MACHINE_LIMITS, checkPiece } from '../../src/solvers/machine-limits.js';
import { getRapier } from '../../src/host/physics.js';
import { tempDir, rejectsWith } from './helpers.js';

const R = await getRapier();

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
// a snippet run in a child of its own, with a small heap and a time limit: what used to run out of memory or for minutes
const child = (code, { heap = 256, timeout = 30000 } = {}) => spawnSync(process.execPath, [`--max-old-space-size=${heap}`, '--input-type=module', '-e', code], { cwd: ROOT, encoding: 'utf8', timeout, env: { ...process.env, DAEDALA_NO_GPU: '1' } });
const run = async (settings, opts = {}) => (await cook(graph('t', g => g.machine('run', [], settings)), { cacheDir: tempDir(), keepGoing: true, ...opts })).values.get('run').detail.machine;
const bench = { name: 'bench', kind: 'fixed', at: [0, -0.05, 0], shapes: [{ box: [0.5, 0.05, 0.3] }] };

// ---------------------------------------------------------------- surface points (finding: unbounded arrays before thinning)
// The spread as it was before it was bounded: every point made, then every (count / cap)th kept.
function asItWas(s, spacing = 0.002, cap = 600) {
  const out = [];
  const n = (len, min = 2) => Math.max(min, Math.ceil(len / spacing) + 1);
  const box = (h, rr = 0) => {
    const H = h.map(v => v + rr);
    for (let a = 0; a < 3; a++) {
      const b = (a + 1) % 3, c = (a + 2) % 3, nb = n(2 * H[b]), nc = n(2 * H[c]);
      for (const sgn of [-1, 1]) for (let i = 0; i < nb; i++) for (let j = 0; j < nc; j++) { const p = [0, 0, 0]; p[a] = sgn * H[a]; p[b] = -H[b] + 2 * H[b] * i / (nb - 1); p[c] = -H[c] + 2 * H[c] * j / (nc - 1); out.push(p); }
    }
  };
  const ring = (rad, y, k = n(2 * Math.PI * rad, 6)) => { for (let i = 0; i < k; i++) { const a = i / k * Math.PI * 2; out.push([rad * Math.cos(a), y, rad * Math.sin(a)]); } };
  const disc = (rad, y) => { out.push([0, y, 0]); for (let k = 1, m = n(rad, 2); k < m; k++) ring(rad * k / (m - 1), y); };
  if (s.box) box(s.box);
  else if (s.roundBox) box(s.roundBox.slice(0, 3), s.roundBox[3]);
  else if (s.sphere !== undefined) { const R = s.sphere, k = Math.max(12, Math.ceil(4 * Math.PI * R * R / (spacing * spacing))); for (let i = 0; i < k; i++) { const y = 1 - 2 * (i + 0.5) / k, rr = Math.sqrt(1 - y * y), a = i * Math.PI * (3 - Math.sqrt(5)); out.push([R * rr * Math.cos(a), R * y, R * rr * Math.sin(a)]); } }
  else if (s.capsule) { const [hh, rad] = s.capsule; for (let i = 0, m = n(2 * hh); i < m; i++) ring(rad, -hh + 2 * hh * i / (m - 1)); for (const sg of [-1, 1]) for (let i = 1, m = n(rad * Math.PI / 2, 2); i <= m; i++) { const a = i / m * Math.PI / 2; ring(rad * Math.cos(a), sg * (hh + rad * Math.sin(a))); } }
  else if (s.cylinder) { const [hh, rad] = s.cylinder; for (let i = 0, m = n(2 * hh); i < m; i++) ring(rad, -hh + 2 * hh * i / (m - 1)); disc(rad, -hh); disc(rad, hh); }
  else if (s.cone) { const [h, rad] = s.cone; disc(rad, -h); for (let i = 0, m = n(Math.hypot(2 * h, rad)); i < m - 1; i++) { const u = i / (m - 1); ring(rad * (1 - u), -h + 2 * h * u); } out.push([0, h, 0]); }
  else if (s.hull) { const pts = []; for (let i = 0; i < s.hull.length; i += 3) pts.push([s.hull[i], s.hull[i + 1], s.hull[i + 2]]); out.push(...pts); }
  if (out.length <= cap) return out;
  const step = out.length / cap, thin = []; for (let i = 0; i < cap; i++) thin.push(out[Math.floor(i * step)]);
  return thin;
}

test('surface points are the ones they always were, for every shape a machine has', () => {
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  const hull = n => Array.from({ length: n * 3 }, () => rnd() * 0.05 - 0.025);
  const shapes = [
    { box: [0.004, 0.002, 0.01] }, { box: [0.3, 0.01, 0.2] }, { box: [0.5, 0.05, 0.3] }, { roundBox: [0.02, 0.01, 0.03, 0.002] },
    { sphere: 0.003 }, { sphere: 0.04 }, { capsule: [0.01, 0.002] }, { capsule: [0.2, 0.03] }, { cylinder: [0.005, 0.02] },
    { cylinder: [0.3, 0.1] }, { cone: [0.02, 0.01] }, { cone: [0.3, 0.2] }, { hull: hull(60) }, { hull: hull(5000) },
    { box: [NaN, 0.1, 0.1] }, { cylinder: [0.01, NaN] }, { mesh: { vertices: [0, 0, 0], indices: [] } },
  ];
  for (const s of shapes) for (const [sp, cap] of [[0.002, 400], [0.002, 600], [0.01, 400], [0.0005, 250]]) {
    assert.deepEqual(surfacePoints(s, sp, cap), asItWas(s, sp, cap), `${JSON.stringify(s).slice(0, 60)} at ${sp}, ${cap}`);
  }
});

test('a large shape\'s surface points are made without making all of them (a 100 m floor, a 50 m ball, a hull of 300,000 points)', () => {
  const r = child(`
    const { surfacePoints } = await import('./src/solvers/shape-sdf.js');
    const big = Array.from({ length: 900000 }, (_, i) => Math.sin(i));
    const t0 = Date.now(), n = [{ box: [50, 0.1, 50] }, { sphere: 50 }, { cylinder: [40, 30] }, { hull: big }].map(s => surfacePoints(s, 0.002, 400).length);
    console.log(JSON.stringify({ n, ms: Date.now() - t0 }));`, { heap: 192, timeout: 60000 });
  assert.equal(r.status, 0, `exit ${r.status} ${r.signal ?? ''}: ${r.stderr.slice(-400)}`);
  const out = JSON.parse(r.stdout.trim().split('\n').at(-1));
  assert.deepEqual(out.n, [400, 400, 400, 400]);
});

// ---------------------------------------------------------------- hulls (finding: O(F^2) plane merging, unbounded input)
// the planes merged as they were: each face's plane against every plane kept
function planesAsTheyWere(points) {
  const faces = convexHullFaces(points); if (!faces) return null;
  const out = [];
  for (const [a, b, c] of faces) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n);
    if (l < 1e-14) continue;
    const nn = n.map(x => x / l), d = nn[0] * a[0] + nn[1] * a[1] + nn[2] * a[2];
    if (!out.some(q => q.n[0] * nn[0] + q.n[1] * nn[1] + q.n[2] * nn[2] > 1 - 1e-9 && Math.abs(q.d - d) < 1e-9)) out.push({ n: nn, d });
  }
  return out;
}

test('a hull\'s planes are the ones they were; a hull of too many points is refused; a hull of no planes has no distance function', () => {
  let seed = 3; const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const cube = []; for (let i = 0; i <= 6; i++) for (let j = 0; j <= 6; j++) for (let k = 0; k <= 6; k++) cube.push([i / 6, j / 6, k / 6]);
  const sets = [cube, Array.from({ length: 300 }, () => [rnd(), rnd(), rnd()]), Array.from({ length: 2000 }, (_, i) => { const y = 1 - 2 * (i + 0.5) / 2000, r = Math.sqrt(1 - y * y), a = i * 2.39996; return [r * Math.cos(a), y, r * Math.sin(a)]; })];
  for (const pts of sets) assert.deepEqual(hullPlanes(pts), planesAsTheyWere(pts));
  assert.equal(hullPlanes(cube).length, 6, 'a cube grid is six planes');
  const many = Array.from({ length: HULL_LIMITS.points + 10 }, () => [rnd(), rnd(), rnd()]);
  assert.throws(() => convexHullFaces(many), e => e instanceof DaedalaError && e.code === 'over_limit');
  // (a hull with no planes at all, three points or a line of them: no distance function; with none of its planes it read
  // every point, however far, as infinitely deep in it)
  assert.equal(shapeSdf({ hull: [0, 0, 0, 1, 0, 0, 0, 1, 0] }), null);
  assert.equal(shapeSdf({ hull: [0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0] }), null);
});

test('the planes of a hull of 65,000 points come in a second or two, not minutes', () => {
  const r = child(`
    const { hullPlanes } = await import('./src/solvers/hull.js');
    const N = 65000, pts = []; for (let i = 0; i < N; i++) { const y = 1 - 2 * (i + 0.5) / N, r = Math.sqrt(1 - y * y), a = i * Math.PI * (3 - Math.sqrt(5)); pts.push([r * Math.cos(a), y, r * Math.sin(a)]); }
    console.log(hullPlanes(pts).length);`, { heap: 1024, timeout: 20000 });
  assert.equal(r.status, 0, `exit ${r.status} ${r.signal ?? ''} (timed out: the planes merged pairwise)`);
  assert.ok(+r.stdout.trim() > 120000, r.stdout);
});

// ---------------------------------------------------------------- draw pieces and colliders (finding: unbounded generation)
test('a draw piece that asks for colliders or geometry without end is refused when the graph is built', () => {
  const body = draw => ({ name: 'b', kind: 'dynamic', draw: [draw] });
  const zigzag = Array.from({ length: 5000 }, (_, i) => [0.01 + (i % 2) * 0.005, i * 0.001]);
  for (const piece of [
    { torus: [0.05, 0.005], colliderSegments: 1e9 },
    { torus: [0.05, 0.005, 1e9] },
    { tube: { points: [[0, 0, 0], [1, 0, 0]], radius: 0.01 }, segments: 1e9 },
    { cylinder: [0.1, 0.1], open: true, colliderSegments: 1e9 },
    { sphere: 0.1, collide: 'hull', segments: 1e5, rings: 1e5 },
    { lathe: { profile: zigzag } },
    { lathe: { profile: [[0, 0], [0.1, 0], [0.1, 0.1], [0, 0.1]] }, colliderSegments: 1e9 },
    { mesh: { vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], indices: [0, 1, 2, 0, 2, 3] }, collide: 'decompose', decompose: { maxHulls: 1e7, tolerance: 0 } },
    { extrude: { outline: [[0, 0], [1, 0], [1, 1]], depth: 0.1, curveSegments: 1e9 } },
  ]) {
    assert.ok(checkPiece(piece), `checkPiece passes ${JSON.stringify(piece).slice(0, 80)}`);
    assert.throws(() => graph('t', g => g.machine('run', [], { collideAsDrawn: true, seconds: 0.1, bodies: [bench, body(piece)] })), e => e instanceof DaedalaError && e.code === 'setting_range', JSON.stringify(piece).slice(0, 80));
  }
  // (a mesh's points are a hull's only when it collides: drawn only, it may be finer)
  const fine = { mesh: { vertices: Array.from({ length: (MACHINE_LIMITS.hullPoints + 1) * 3 }, (_, i) => Math.sin(i)), indices: [0, 1, 2] } };
  assert.ok(checkPiece(fine)); assert.equal(checkPiece(fine, { collides: false }), null);
  assert.doesNotThrow(() => checkPiece({ extrude: { outline: [[0, 0], [1, 0], [1, 1]], holes: 3, depth: 1 } }), 'holes that are not a list are three.js\'s to refuse');
  // a hull shape of too many points, and too many shapes in all
  const big = Array.from({ length: (MACHINE_LIMITS.hullPoints + 1) * 3 }, (_, i) => Math.sin(i));
  assert.throws(() => graph('t', g => g.machine('run', [], { seconds: 0.1, bodies: [{ name: 'h', shapes: [{ hull: big }] }] })), e => e.code === 'setting_range');
  const lots = Array.from({ length: MACHINE_LIMITS.colliders + 1 }, (_, i) => ({ box: [0.001, 0.001, 0.001], at: [i * 0.003, 0, 0] }));
  assert.throws(() => graph('t', g => g.machine('run', [], { seconds: 0.1, bodies: [{ name: 'many', kind: 'fixed', shapes: lots }] })), e => e.code === 'setting_range');
});

test('the colliders a piece makes stop at the room the machine has; the machine\'s colliders in all at MACHINE_LIMITS.colliders', async () => {
  const cup = { lathe: { profile: [[0, 0], [0.03, 0], [0.04, 0.06], [0.036, 0.06], [0.026, 0.006], [0, 0.006]] }, segments: 32 };
  assert.ok(drawnColliders(cup).length > 10);
  assert.throws(() => drawnColliders(cup, 'fixed', { most: 10 }), e => e.code === 'over_limit');
  // 260 rings of 256 capsules each: 66,560 colliders, past the 65,536 a machine may have
  const rings = Array.from({ length: 260 }, (_, i) => ({ torus: [0.05, 0.003], colliderSegments: 256, at: [0, i * 0.01, 0] }));
  await rejectsWith('over_limit', () => run({ collideAsDrawn: true, seconds: 0.05, bodies: [bench, { name: 'coil', kind: 'fixed', draw: rings }] }));
});

// ---------------------------------------------------------------- ropes (finding: plannedFits counted 2 points a rope)
test('a rope\'s recorded beads are counted before they are made (ropeContacts: up to 400 a rope, not its two ends)', async () => {
  const rope = { seconds: 10, rate: 600, fps: 100, ropeContacts: true, bodies: [bench, { name: 'w', at: [0, 1, 0], shapes: [{ sphere: 0.02 }] }],
    ropes: [{ name: 'r', ends: [{ body: 'w' }, { world: [0, 3.5, 0] }] }] };
  // 1,001 frames of a 2.5 m rope's 400 beads are 1.2 million values: over a node's limit of one million, refused before
  // anything is allocated (before, it was counted as two points a frame, 6,000 values)
  const e = await rejectsWith('over_limit', () => run(rope, { limits: { values: 1e6 } }));
  assert.match(e.message, /rope points/);
  const fine = await run({ ...rope, seconds: 0.2 }, { limits: { values: 1e6 } });
  assert.ok(fine.seconds > 0);
  // (and the chains' own work, bead passes over the run, against WORK_LIMITS.machineRopes: a cook's work multiplier lowers it)
  await rejectsWith('over_limit', () => run({ ...rope, seconds: 0.2 }, { limits: { work: 1e-6 }, force: true }));
  assert.throws(() => graph('t', g => g.machine('run', [], { seconds: 0.1, bodies: [bench], ropes: Array.from({ length: MACHINE_LIMITS.ropes + 1 }, (_, i) => ({ name: `r${i}`, ends: [{ world: [0, 1, 0] }, { world: [0, 2, 0] }] })) })), e2 => e2.code === 'setting_range');
});

// ---------------------------------------------------------------- the audit (finding: O(poses x parts^2), key collisions)
const still = (x, n = 3) => { const d = new Float32Array(n * 7); for (let f = 0; f < n; f++) d.set([...x, 0, 0, 0, 1], f * 7); return d; };

test('the audit keeps every pair of parts apart past 4,096 parts: a deep overlap is found, never another pair\'s result', () => {
  // parts 1 and 2 overlap by 10 mm; parts 0 and 4098 are near (their boxes overlap) but apart. Their keys were the same
  // (1 x 4096 + 2 = 0 x 4096 + 4098), and the overlap was read from the other pair's result: nothing found
  const N = 4099, parts = [];
  const wedge = [0.005, 0.025, -0.005, 0.025, 0.005, -0.005, 0.005, 0.025, 0.005, 0.025, 0.005, 0.005, 0.03, 0.03, 0];
  for (let k = 0; k < N; k++) {
    if (k === 0) parts.push({ name: 'p0', body: 'p0', shapes: [{ box: [0.01, 0.01, 0.01] }], data: still([0, 0, 0]) });
    else if (k === N - 1) parts.push({ name: `p${k}`, body: `p${k}`, shapes: [{ hull: wedge }], data: still([0, 0, 0]) });
    else if (k === 1 || k === 2) parts.push({ name: `p${k}`, body: `p${k}`, shapes: [{ box: [0.01, 0.01, 0.01] }], data: still([10 + (k - 1) * 0.01, 0, 0]) });
    else parts.push({ name: `p${k}`, body: `p${k}`, shapes: [{ sphere: 0.01 }], data: still([20 + k, 0, 0]) });
  }
  const A = auditRun(R, { parts, frames: 3, fps: 60, limit: 0.003 });
  const row = A.parts.find(r => r.pair === 'p1 / p2');
  assert.ok(row && Math.abs(row.depth - 0.01) < 1e-4 && row.fails, JSON.stringify(A.parts.slice(0, 3)));
  assert.ok(!A.parts.some(r => r.pair === 'p0 / p4098'), 'the near pair is apart');
  assert.equal(A.ok, 0);
});

test('the audit of thousands of moving parts tries only the pairs side by side (a sweep), in seconds', () => {
  const r = child(`
    const { auditRun } = await import('./src/solvers/machine-audit.js'), R = await (await import('./src/host/physics.js')).getRapier();
    const N = 5000, frames = 60, parts = [];
    for (let k = 0; k < N; k++) { const d = new Float32Array(frames * 7); for (let f = 0; f < frames; f++) d.set([k * 0.05, f * 0.001, 0, 0, 0, 0, 1], f * 7); parts.push({ name: 'p' + k, body: 'p' + k, shapes: [{ sphere: 0.01 }], data: d }); }
    const A = auditRun(R, { parts, frames, fps: 60 });
    console.log(JSON.stringify({ ok: A.ok, poses: A.poses, work: A.work }));`, { heap: 1024, timeout: 20000 });
  assert.equal(r.status, 0, `exit ${r.status} ${r.signal ?? ''} (timed out: every pair tried at every pose): ${r.stderr.slice(-300)}`);
  const out = JSON.parse(r.stdout.trim().split('\n').at(-1));
  assert.equal(out.ok, 1); assert.equal(out.poses, 119);
  assert.ok(out.work < 5e6, `work ${out.work}`);
});

test('the audit stops at its budget: not ok, saying so, with what it had found', () => {
  const parts = [{ name: 'a', body: 'a', shapes: [{ box: [0.01, 0.01, 0.01] }], data: still([0, 0, 0], 20) }, { name: 'b', body: 'b', shapes: [{ box: [0.01, 0.01, 0.01] }], data: (() => { const d = new Float32Array(140); for (let f = 0; f < 20; f++) d.set([0.0195 - f * 0.0001, 0, 0, 0, 0, 0, 1], f * 7); return d; })() }];
  const full = auditRun(R, { parts, frames: 20, fps: 60 });
  assert.equal(full.ok, 1); assert.equal(full.stopped, undefined);
  let total = 0; const work = { add(n) { total += n; if (total > 2000) { const e = new DaedalaError('over_limit', 'the audit has taken more than 2000 units'); throw e; } }, get total() { return total; } };
  const cut = auditRun(R, { parts, frames: 20, fps: 60, work });
  assert.equal(cut.ok, 0); assert.match(cut.stopped, /2000 units/);
  // (and through the op: a cook whose work multiplier is tiny stops the audit, which fails its check; the run is kept)
});

test('through the machine op, the audit, the contacts and the pieces are held to their budgets (a cook\'s work multiplier)', async () => {
  // (a multiplier that leaves the run's steps room but not the audit's: a ball of a hull, its 1,000 planes measured at every
  // point of a block beside it. A multiplier so small that the run itself is refused (its steps) shows nothing of the audit)
  const ball = []; for (let i = 0; i < 2000; i++) { const y = 1 - 2 * (i + 0.5) / 2000, q = Math.sqrt(1 - y * y), a = i * 2.39996; ball.push(0.03 * q * Math.cos(a), 0.03 * y, 0.03 * q * Math.sin(a)); }
  const two = { audit: { limit: 0.003 }, seconds: 0.2, bodies: [bench, { name: 'a', kind: 'fixed', at: [0, 0.05, 0], shapes: [{ hull: ball }] }, { name: 'b', kind: 'fixed', at: [0.035, 0.05, 0], shapes: [{ box: [0.02, 0.02, 0.02] }] }] };
  const g = graph('t', gg => gg.machine('run', [], two));
  const r = await cook(g, { cacheDir: tempDir(), keepGoing: true, limits: { work: 1e-5 }, force: true });
  const P = r.values.get('run').detail.machine.penetration;
  assert.equal(P.ok, 0); assert.match(P.stopped, /WORK_LIMITS\.machineAudit/);
  assert.ok(r.asserts.some(a => a.node === 'run' && a.ok === false), 'the stopped audit fails the scene\'s check');
  // cloth contacts: a sheet over a block, its colliders tried point by point
  const sheet = { clothContacts: true, seconds: 0.1, bodies: [bench, { name: 'post', kind: 'fixed', at: [0, 0.1, 0], shapes: [{ box: [0.01, 0.1, 0.01] }] }, { name: 'rail', kind: 'fixed', at: [0, 0.3, 0], shapes: [{ box: [0.2, 0.005, 0.005] }] }],
    cloths: [{ name: 'c', size: [0.2, 0.2], cells: [8, 8], at: [-0.1, 0.3, 0.02], pins: [{ edge: 'top', body: 'rail' }], settle: 0.1 }] };
  await rejectsWith('over_limit', () => run(sheet, { limits: { work: 1e-9 }, force: true }));
  assert.ok((await run(sheet)).cloths.c.points === 81);
});

// ---------------------------------------------------------------- regions (finding: unbounded maxBodies, substeps)
test('a liquid or sand region given too many boxes, or too many substeps a frame, is refused before a GPU is asked for', async () => {
  const many = Array.from({ length: MACHINE_LIMITS.regionBodies + 1 }, (_, i) => ({ box: [0.001, 0.001, 0.001], at: [(i % 30) * 0.003 - 0.045, 0.01, Math.floor(i / 30) * 0.003 - 0.05] }));
  const sand = (extra = {}) => ({ seconds: 0.05, bodies: [bench, { name: 'grid', kind: 'fixed', shapes: many }], rules: [{ name: 'go', when: { at: 0 }, do: [{ start: 'sand' }], once: true }],
    sands: [{ name: 'sand', min: [-0.06, 0, -0.06], max: [0.06, 0.1, 0.06], dx: 0.006, floor: 0, fill: [{ body: 'bench', box: [[-0.02, 0.08, -0.02], [0.02, 0.1, 0.02]] }], walls: ['grid'], ...extra }] });
  const e = await rejectsWith('over_limit', () => run(sand()));
  assert.match(e.message, /regionBodies/);
  const fine = { seconds: 2, fps: 1, rate: 60, bodies: [bench], rules: [{ name: 'go', when: { at: 0 }, do: [{ start: 'sand' }], once: true }],
    sands: [{ name: 'sand', min: [-0.005, 0, -0.005], max: [0.005, 0.01, 0.005], dx: 1e-4, floor: 0, fill: [{ body: 'bench', box: [[-0.001, 0.052, -0.001], [0.001, 0.054, 0.001]] }] }] };
  const e2 = await rejectsWith('over_limit', () => run(fine));
  assert.match(e2.message, /substeps a frame/);
});
