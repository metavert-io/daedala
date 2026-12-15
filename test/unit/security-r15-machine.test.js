// Security round 15 (the machine): what the machine op and its solvers hold goes on the node's account before it is made
// (the cloths' sheets and solvers, the liquid and sand regions' solvers, boxes, fills, read-backs and caches, the colliders
// and their hulls, the ropes' chains, the audit's points), and the work its run does is held to the one set of budgets
// every op has (WORK_LIMITS' machine keys, raised only by a cook's limits.work): the audit's and the broken pieces' inner
// loops and the planes of the hulls they measure, the shapes' surface points, the ropes' constraints over their pulleys,
// and the regions' own work on the GPU. A region's or a fill box's bounds the wrong way round, a draw piece made into a hull
// of too many points, and hulls of too many points in all are refused. Each test here failed before its fix (but the cases
// that show real settings work as before).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { graph, cook, DaedalaError } from '../../src/index.js';
import * as SDF from '../../src/solvers/shape-sdf.js';
import * as LIMITS from '../../src/geo/limits.js';
import * as ML from '../../src/solvers/machine-limits.js';
import * as SIM from '../../src/ops/sim.js';
import { auditRun } from '../../src/solvers/machine-audit.js';
import { createMachine } from '../../src/solvers/machine.js';
import { getRapier } from '../../src/host/physics.js';
import { rejectsWith, tempDir } from './helpers.js';

const R = await getRapier();
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
// a snippet in a child of its own, with a small heap and a time limit: what used to run for minutes or out of memory
const child = (code, { heap = 512, timeout = 30000 } = {}) => spawnSync(process.execPath, [`--max-old-space-size=${heap}`, '--input-type=module', '-e', code], { cwd: ROOT, encoding: 'utf8', timeout, env: { ...process.env, DAEDALA_NO_GPU: '1' } });
const lastLine = r => JSON.parse(r.stdout.trim().split('\n').at(-1));
const name = () => `t${Math.random().toString(36).slice(2)}`;
const cookIt = (settings, opts = {}) => cook(graph(name(), g => g.machine('run', [], settings)), { cacheDir: tempDir(), force: true, ...opts });
const run = async (settings, opts) => (await cookIt(settings, opts)).values.get('run').detail.machine;
async function refusedFirst(settings, opts, what) {
  const e = await rejectsWith('over_limit', () => cookIt(settings, opts));
  assert.match(e.message, /would/, `${what}: ${e.message}`);
  return e;
}
// cooked, or the GPU is not here: what a machine with regions does with settings it takes
const cookedOrNoGpu = async (settings, opts) => { try { await cookIt(settings, opts); return 'cooked'; } catch (e) { return `${e.code}: ${e.message}`; } };
const okOrNoGpu = r => r === 'cooked' || r.startsWith('gpu_unavailable');
const bench = { name: 'bench', kind: 'fixed', at: [0, -0.05, 0], shapes: [{ box: [0.5, 0.05, 0.3] }] };
const go = start => [{ name: 'go', when: { at: 0 }, do: [{ start }], once: true }];

// ------------------------------------------------------------------ the node's account
test("a machine's cloth is counted, its sheet and its solver, before the sheet is laid out or the solver made", async () => {
  // (a sheet of 300 x 300 cells: its points fit a node of a million values, its solver's arrays, some 30 values a point,
  // do not: before, it was made and settled)
  const sheet = cells => ({ seconds: 0, bodies: [bench, { name: 'rail', kind: 'fixed', at: [0, 1, 0], shapes: [{ box: [0.5, 0.01, 0.01] }] }],
    cloths: [{ name: 'c', size: [1, 1], cells: [cells, cells], at: [-0.5, 1, 0], pins: [{ edge: 'top', body: 'rail' }], settle: 0, substeps: 1 }] });
  const e = await refusedFirst(sheet(300), { limits: { values: 1e6 } }, 'cloth');
  assert.match(e.message, /cloth 'c'/, e.message);
  // a curtain as scenes give one: as before
  const d = await run({ ...sheet(20), seconds: 0.1, cloths: [{ ...sheet(20).cloths[0], settle: 0.1, substeps: 8 }] }, { limits: { values: 1e6 } });
  assert.equal(d.cloths.c.points, 441);
});

test("a machine's cloth is held to its work, every point's tether to every pin with it, before it settles", () => {
  // (a sheet of 100 x 60 cells pinned at 51 points, 1,000 substeps a frame for 28 s: within the 2^34 point-substeps its
  // settings were held to, but each point is tethered to each pin, fifty times that; before, it ran for hours)
  const r = child(`
    const { graph, cook } = await import('./src/index.js'), { mkdtempSync } = await import('node:fs'), { join } = await import('node:path'), { tmpdir } = await import('node:os');
    const bench = { name: 'bench', kind: 'fixed', at: [0, -0.05, 0], shapes: [{ box: [0.5, 0.05, 0.3] }] };
    const t0 = Date.now();
    try { await cook(graph('t', g => g.machine('run', [], { seconds: 28, bodies: [bench, { name: 'rail', kind: 'fixed', at: [0, 1, 0], shapes: [{ box: [0.6, 0.005, 0.005] }] }], cloths: [{ name: 'c', size: [1, 0.6], cells: [100, 60], at: [-0.5, 1, 0], pins: [{ edge: 'top', body: 'rail', every: 2 }], substeps: 1000 }] })), { cacheDir: mkdtempSync(join(tmpdir(), 'r15-')) }); console.log(JSON.stringify({ code: 'cooked', ms: Date.now() - t0 })); }
    catch (e) { console.log(JSON.stringify({ code: e.code, message: e.message.slice(0, 1000), ms: Date.now() - t0 })); }`, { heap: 1024, timeout: 20000 });
  assert.equal(r.status, 0, `exit ${r.status} ${r.signal ?? ''} (timed out: the cloth ran): ${r.stderr.slice(-300)}`);
  const out = lastLine(r);
  assert.equal(out.code, 'over_limit', JSON.stringify(out)); assert.match(out.message, /machineCloth/);
});

test("a liquid or sand region is counted (its solver's buffers, both copies, its boxes, fill and read-backs) before the run, before a GPU is asked for", async () => {
  // (a region of 40 x 40 x 40 cells: what its solver holds, some hundred values a cell, is more than a node of a million
  // values may hold; before, nothing was counted, and the GPU was asked for it)
  const liquid = { seconds: 0.05, bodies: [bench], rules: go('w'), liquids: [{ name: 'w', min: [-0.12, 0, -0.12], max: [0.12, 0.24, 0.12], dx: 0.006, particles: 20000 }] };
  const e = await refusedFirst(liquid, { limits: { values: 1e6 } }, 'liquid');
  assert.match(e.message, /liquids\[0\] 'w'/, e.message);
  const sand = { seconds: 0.05, bodies: [bench], rules: go('s'), sands: [{ name: 's', min: [-0.15, 0, -0.15], max: [0.15, 0.3, 0.15], dx: 0.006, particles: 20000 }] };
  const e2 = await refusedFirst(sand, { limits: { values: 1e6 } }, 'sand');
  assert.match(e2.message, /sands\[0\] 's'/, e2.message);
  // a cup of water and a heap of sand as scenes give them: as before
  const cup = { seconds: 0.05, bodies: [bench], rules: go('w'), liquids: [{ name: 'w', min: [-0.05, 0, -0.05], max: [0.05, 0.1, 0.05], dx: 0.006, fill: [{ body: 'bench', box: [[-0.02, 0.06, -0.02], [0.02, 0.09, 0.02]] }] }] };
  assert.ok(okOrNoGpu(await cookedOrNoGpu(cup)), 'liquid');
  const heap = { seconds: 0.05, bodies: [bench], rules: go('s'), sands: [{ name: 's', min: [-0.05, 0, -0.05], max: [0.05, 0.1, 0.05], dx: 0.006, floor: 0, fill: [{ body: 'bench', box: [[-0.02, 0.06, -0.02], [0.02, 0.09, 0.02]] }] }] };
  assert.ok(okOrNoGpu(await cookedOrNoGpu(heap)), 'sand');
});

// ------------------------------------------------------------------ hulls (finding 1)
test('a draw piece made into one hull of more points than a hull may have is refused when the graph is built', () => {
  // (a sphere of 2,048 segments and 512 rings is a million points: its segments and rings were each within bounds, and the
  // hull's points were never counted before Rapier was handed them)
  for (const piece of [{ sphere: 0.1, segments: 2048, rings: 512, collide: 'hull' }, { sphere: 0.1, segments: 512, rings: 256, phi: [0, 3] },
    { extrude: { outline: Array.from({ length: 2048 }, (_, i) => [Math.cos(i / 326), Math.sin(i / 326)]), holes: Array.from({ length: 20 }, () => Array.from({ length: 2048 }, (_, i) => [0.1 * Math.cos(i / 326), 0.1 * Math.sin(i / 326)])), depth: 0.1 } },
    { lathe: { profile: Array.from({ length: 512 }, (_, i) => [0.05 + 0.001 * (i % 2), i * 0.001]) }, collide: 'hull', colliderSegments: 256 }]) {
    assert.throws(() => graph(name(), g => g.machine('run', [], { collideAsDrawn: true, seconds: 0, bodies: [bench, { name: 'b', draw: [piece] }] })), e => e instanceof DaedalaError && e.code === 'setting_range' && /hullPoints/.test(e.message), JSON.stringify(piece).slice(0, 60));
  }
  // drawn only, or as scenes draw them: as before
  assert.doesNotThrow(() => graph(name(), g => g.machine('run', [], { collideAsDrawn: true, seconds: 0, bodies: [bench, { name: 'b', draw: [{ sphere: 0.1, segments: 2048, rings: 512, collide: false }, { sphere: 0.02, segments: 24, collide: 'hull' }] }] })));
});

test("a machine's hulls are held to a total, every body's shapes, pieces and draw pieces together, as they are made", async () => {
  // (33 hulls of 65,536 points: each within what a hull may have, together more than MACHINE_LIMITS.hullPointsTotal)
  const big = Array.from({ length: 65536 * 3 }, (_, i) => Math.sin(i * 0.37) * 0.05);
  assert.throws(() => graph(name(), g => g.machine('run', [], { seconds: 0, bodies: [{ name: 'h', kind: 'fixed', shapes: Array.from({ length: 33 }, () => ({ hull: big })) }] })), e => e.code === 'setting_range' && /hullPointsTotal/.test(e.message));
  // (a machine of 40 drawn balls of 65,280 points each, made into hulls: refused as they are made, at once; before, every
  // hull was made and handed to Rapier, minutes of quickhull)
  const r = child(`
    const { graph, cook } = await import('./src/index.js'), { mkdtempSync } = await import('node:fs'), { join } = await import('node:path'), { tmpdir } = await import('node:os');
    const balls = Array.from({ length: 40 }, (_, i) => ({ sphere: 0.01, segments: 254, rings: 255, collide: 'hull', at: [i * 0.03, 0, 0] }));
    const t0 = Date.now();
    try { await cook(graph('t', g => g.machine('run', [], { collideAsDrawn: true, seconds: 0, bodies: [{ name: 'b', kind: 'fixed', draw: balls }] })), { cacheDir: mkdtempSync(join(tmpdir(), 'r15-')) }); console.log(JSON.stringify({ code: 'cooked', ms: Date.now() - t0 })); }
    catch (e) { console.log(JSON.stringify({ code: e.code, message: e.message.slice(0, 300), ms: Date.now() - t0 })); }`, { heap: 2048, timeout: 30000 });
  assert.equal(r.status, 0, `exit ${r.status} ${r.signal ?? ''} (timed out: every hull made): ${r.stderr.slice(-300)}`);
  const out = lastLine(r);
  assert.equal(out.code, 'over_limit', JSON.stringify(out)); assert.match(out.message, /hullPointsTotal/);
});

test("bodies taking their pieces from an input are held to the machine's hulls in all before each body's are made", () => {
  // (one piece of 1,000 points, taken by 3,000 bodies: 3 million hull points; before, each body made its own and Rapier
  // was handed every one)
  const r = child(`
    const { graph, cook } = await import('./src/index.js'), { mkdtempSync } = await import('node:fs'), { join } = await import('node:path'), { tmpdir } = await import('node:os');
    const t0 = Date.now();
    const g = graph('t', g => {
      const ball = g.sphere('ball', { radius: 0.01, rows: 30, cols: 32 });
      g.machine('run', [ball], { seconds: 0, bodies: Array.from({ length: 3000 }, (_, i) => ({ name: 'b' + i, kind: 'fixed', at: [i * 0.03, 0, 0], piecesFrom: 0 })) });
    });
    try { await cook(g, { cacheDir: mkdtempSync(join(tmpdir(), 'r15-')), targets: ['run'] }); console.log(JSON.stringify({ code: 'cooked', ms: Date.now() - t0 })); }
    catch (e) { console.log(JSON.stringify({ code: e.code, message: e.message.slice(0, 300), ms: Date.now() - t0 })); }`, { heap: 1024, timeout: 30000 });
  assert.equal(r.status, 0, `exit ${r.status} ${r.signal ?? ''} (timed out: every body's hulls made): ${r.stderr.slice(-300)}`);
  const out = lastLine(r);
  assert.equal(out.code, 'over_limit', JSON.stringify(out)); assert.match(out.message, /hullPointsTotal/);
});

// ------------------------------------------------------------------ the audit, the contacts and the pieces (finding 2)
const still = (x, n = 3) => { const d = new Float32Array(n * 7); for (let f = 0; f < n; f++) d.set([...x, 0, 0, 0, 1], f * 7); return d; };
const counter = (most = Infinity) => { let total = 0; return { add(n) { total += n; if (total > most) throw new DaedalaError('over_limit', `the audit has taken more than ${most} units`); }, get total() { return total; } }; };

test("the audit counts every pair of shapes of two parts it tries, and every point it measures over a hull's planes", () => {
  // (two parts of 600 small boxes each, interleaved: 360,000 pairs of boxes tried at a pose, none of which overlap: before,
  // a pair whose boxes missed cost nothing)
  const comb = (off, moving) => ({ name: `p${off}`, body: `p${off}`, shapes: Array.from({ length: 600 }, (_, i) => ({ box: [2e-4, 2e-4, 2e-4], at: [0, 0, i * 1e-3 + off * 5e-4] })), data: moving ? (() => { const d = new Float32Array(21); for (let f = 0; f < 3; f++) d.set([0, f * 1e-6, 0, 0, 0, 0, 1], f * 7); return d; })() : still([0, 0, 0]) });
  const w = counter();
  const A = auditRun(R, { parts: [comb(0, false), comb(1, true)], frames: 3, fps: 60, work: w });
  assert.equal(A.ok, 1);
  assert.ok(w.total >= 600 * 600, `counted ${w.total}`);
  // (a hull's distance is its planes, one by one: what a point measured against it costs)
  const ball = []; for (let i = 0; i < 2000; i++) { const y = 1 - 2 * (i + 0.5) / 2000, r = Math.sqrt(1 - y * y), a = i * 2.39996; ball.push(0.02 * r * Math.cos(a), 0.02 * y, 0.02 * r * Math.sin(a)); }
  const f = SDF.shapeSdf({ hull: ball });
  assert.ok(f.cost > 1000, `a hull of 2,000 points on a ball has ${f.cost} planes`);
  assert.equal(SDF.shapeSdf({ box: [0.01, 0.01, 0.01] }).cost, 1);
  // (a ball of a hull overlapping a box: every point of the box inside the ball's bounds measured over its planes)
  const w2 = counter();
  auditRun(R, { parts: [{ name: 'h', body: 'h', shapes: [{ hull: ball }], data: still([0, 0, 0]) }, { name: 'b', body: 'b', shapes: [{ box: [0.01, 0.01, 0.01] }], data: still([0.015, 0, 0]) }], frames: 3, fps: 60, work: w2 });
  assert.ok(w2.total > 100 * f.cost, `counted ${w2.total}`);
  // and past its budget it stops there, not ok, saying so
  const cut = auditRun(R, { parts: [comb(0, false), comb(1, true)], frames: 3, fps: 60, work: counter(100000) });
  assert.equal(cut.ok, 0); assert.match(cut.stopped, /100000 units/);
});

test("cloth and rope points round a part are counted before they are looked at, each part they come near", () => {
  // (a cloth of 40,000 points in two sheets, 0.5 m apart, round 200 still bodies between them: inside its bounds but clear
  // of every point, each body looked at every point; before, a body none of whose points were near cost nothing)
  const n = 40000, data = new Float32Array(3 * n * 3);
  for (let f = 0; f < 3; f++) for (let i = 0; i < n; i++) data.set([(i % 200) * 0.01, 1 + 0.5 * (i % 2), Math.floor(i / 200) * 0.01], (f * n + i) * 3);
  const parts = Array.from({ length: 200 }, (_, k) => ({ name: `s${k}`, body: `s${k}`, shapes: [{ sphere: 0.001 }], data: still([k * 0.01, 1.25, 1]) }));
  const w = counter();
  auditRun(R, { parts, frames: 3, fps: 60, work: w, cloths: [{ name: 'c', n, data, exclude: new Set(), radius: 0 }] });
  assert.ok(w.total >= 3 * 200 * n, `counted ${w.total}`);
});

test("a broken piece's corners, placed each step, and its parts against another's are counted; a contact's planes too", () => {
  const ball = []; for (let i = 0; i < 3000; i++) { const y = 1 - 2 * (i + 0.5) / 3000, r = Math.sqrt(1 - y * y), a = i * 2.39996; ball.push(0.02 * r * Math.cos(a), 0.02 * y, 0.02 * r * Math.sin(a)); }
  const pieces = counter(), contacts = counter();
  // (two balls of hulls, glued, set a millimetre into the bench: the push breaks them apart at once)
  const M = createMachine(R, { pieceContacts: true, bodies: [bench, { name: 'pot', at: [0, 0.019, 0], breakable: 1e-9, shapes: [{ hull: ball, at: [0, 0, 0] }, { hull: ball.map((v, i) => (i % 3 === 0 ? v + 0.039 : v)) }] }] }, { rate: 600, work: { pieces, contacts } });
  for (let k = 0; k < 20; k++) M.step();
  // (once broken, each step places each piece's 3,000 corners: before, a piece cost one unit)
  assert.ok(M.events.some(e => e.kind === 'break'));
  assert.ok(pieces.total > 20 * 3000, `counted ${pieces.total}`);
  // (a point near a hull, measured over its planes)
  const cands = M.near([-0.1, -0.1, -0.1], [0.1, 0.2, 0.1]);
  const before = contacts.total;
  M.probe([0, 0.03, 0], 0.001, cands);
  assert.ok(contacts.total - before > 1000, `counted ${contacts.total - before}`);
  M.free();
});

// ------------------------------------------------------------------ regions' bounds (finding 3)
test("a region's bounds, and a fill box's, the wrong way round are refused when the graph is built", () => {
  // (a sand region whose z runs backwards: its grid's cells came to a count below zero, which neither the cell cap nor the
  // sand budget held, and the GPU was asked for a buffer of no size)
  const refused = r => assert.throws(() => graph(name(), g => g.machine('run', [], { seconds: 1, bodies: [bench], rules: go('s'), ...r })), e => e instanceof DaedalaError && e.code === 'setting_range', JSON.stringify(r).slice(0, 120));
  refused({ sands: [{ name: 's', min: [0, 0, 0], max: [40, 40, -0.07], dx: 0.01, particles: 16000000 }] });
  refused({ sands: [{ name: 's', min: [0, 0, 1], max: [0.1, 0.1, -1], dx: 0.01 }] });
  refused({ sands: [{ name: 's', min: [0, 0, 0], max: [0.1, 0, 0.1], dx: 0.01 }] });
  refused({ liquids: [{ name: 'w', min: [0, 0, 0], max: [0.1, -0.1, 0.1], dx: 0.01 }] });
  refused({ liquids: [{ name: 'w', min: [0, 0, 0], max: [0.1, 0.1, 0.1], dx: 0.01, fill: [{ body: 'bench', box: [[0, 0.05, 0], [0.05, 0.01, 0.05]] }] }] });
  // the right way round: as before
  assert.doesNotThrow(() => graph(name(), g => g.machine('run', [], { seconds: 1, bodies: [bench], sands: [{ name: 's', min: [-0.05, 0, -0.05], max: [0.05, 0.1, 0.05], dx: 0.006, fill: [{ body: 'bench', box: [[-0.02, 0.06, -0.02], [0.02, 0.06, 0.02]] }] }] })));
});

test('a fill box so far out that its spacing is lost to rounding, or with an axis it takes no step along, is not walked for ever', () => {
  // (at x = 1e15 a step of 3 mm leaves x where it was: the walk never ended; a box flat in z was walked over x and y, a
  // billion steps, making nothing)
  for (const box of [[[1e15, 0.05, 0], [1e15 + 1, 0.06, 0.01]], [[-500, 0, 0], [500, 1000, 0]]]) {
    const r = child(`
      const { graph, cook } = await import('./src/index.js'), { mkdtempSync } = await import('node:fs'), { join } = await import('node:path'), { tmpdir } = await import('node:os');
      const bench = { name: 'bench', kind: 'fixed', at: [0, -0.05, 0], shapes: [{ box: [0.5, 0.05, 0.3] }] };
      const t0 = Date.now();
      try { await cook(graph('t', g => g.machine('run', [], { seconds: 0.02, bodies: [bench], rules: [{ name: 'go', when: { at: 0 }, do: [{ start: 's' }] }], sands: [{ name: 's', min: [-0.05, 0, -0.05], max: [0.05, 0.1, 0.05], dx: 0.006, particles: 30000, fill: [{ body: 'bench', box: ${JSON.stringify(box)} }] }] })), { cacheDir: mkdtempSync(join(tmpdir(), 'r15-')) }); console.log(JSON.stringify({ code: 'cooked', ms: Date.now() - t0 })); }
      catch (e) { console.log(JSON.stringify({ code: e.code, message: e.message.slice(0, 200), ms: Date.now() - t0 })); }`, { heap: 512, timeout: 20000 });
    assert.equal(r.status, 0, `${JSON.stringify(box)}: exit ${r.status} ${r.signal ?? ''} (timed out: the fill walked without end): ${r.stderr.slice(-300)}`);
    const out = lastLine(r);
    // (refused, or with no GPU here, stopped at the GPU: either way at once)
    assert.ok(out.code === 'over_limit' || out.code === 'gpu_unavailable', JSON.stringify(out));
  }
});

// ------------------------------------------------------------------ surface points (finding 4)
test("a shape's surface points find their spacing without making the runs of every spacing they pass over", () => {
  // the runs counted without making them are the runs made, for every kind of shape
  let seed = 11; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  for (let k = 0; k < 400; k++) {
    const v = () => [1e-3, 0.02, 0.5, 30, 1e5, NaN, Infinity, -0.1][Math.floor(rnd() * 8)] * (0.5 + rnd());
    const s = [{ box: [v(), v(), v()] }, { roundBox: [v(), v(), v(), v()] }, { sphere: v() }, { capsule: [v(), v()] }, { cylinder: [v(), v()] }, { cone: [v(), v()] }, { hull: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] }, { mesh: {} }][k % 8];
    const sp = [0.002, 0.01, 0.1][k % 3];
    let made = 0; const w = { add(n) { made += n; } };
    for (let t = 0, x = sp; t < 4; t++, x *= 2) { const n = SDF.runCount(s, x); if (n <= SDF.SURFACE_LIMITS.runs) { assert.ok(n >= 0); } }
    SDF.surfacePoints(s, sp, 400, w);
    // (the runs of the spacing kept, and of any whose points came to more than a count holds (a size without end), each
    // half the last: at most twice the most a spacing may make)
    assert.ok(made <= 2 * SDF.SURFACE_LIMITS.runs + 64 * 400, `${JSON.stringify(s)}: ${made}`);
  }
  // (a disc 10^25 m across: each spacing tried made 65,536 rings before it was refused, 64 spacings, for every such shape)
  const r = child(`
    const { surfacePoints } = await import('./src/solvers/shape-sdf.js');
    const t0 = Date.now(); let n = 0;
    for (let k = 0; k < 200; k++) n += surfacePoints({ cylinder: [0.1, 1e25 * (1 + k)] }, 0.002, 400).length + surfacePoints({ cone: [0.1, 1e25] }, 0.002, 400).length;
    console.log(JSON.stringify({ n, ms: Date.now() - t0 }));`, { heap: 512, timeout: 20000 });
  assert.equal(r.status, 0, `exit ${r.status} ${r.signal ?? ''} (timed out: every spacing's runs made): ${r.stderr.slice(-300)}`);
  // and through the audit its setup is counted: a budget stops it there
  const cut = auditRun(R, { parts: [{ name: 'd', body: 'd', shapes: [{ cylinder: [0.1, 0.5] }, { cylinder: [0.1, 0.5] }], data: still([0, 0, 0]) }], frames: 3, fps: 60, work: counter(500) });
  assert.equal(cut.ok, 0); assert.match(cut.stopped, /500 units/);
});

// ------------------------------------------------------------------ ropes (finding 5)
test("a rope's pulleys are bounded, and the ropes' constraints over them each step are counted, chains or not", async () => {
  const many = Array.from({ length: ML.MACHINE_LIMITS.pulleys + 1 }, (_, i) => [i * 0.001, 1, 0]);
  assert.throws(() => graph(name(), g => g.machine('run', [], { seconds: 1, bodies: [bench], ropes: [{ name: 'r', ends: [{ world: [0, 0, 0] }, { world: [1, 0, 0] }], over: many }] })), e => e.code === 'setting_range' && /pulleys/.test(e.message));
  // (a pendulum's rope, at edition 1 (no chain of beads): before, nothing counted its constraints, step after step)
  const pendulum = { seconds: 1, rate: 600, bodies: [{ name: 'bob', at: [0.1, 0.5, 0], shapes: [{ sphere: 0.01 }], material: 'steel' }], ropes: [{ name: 's', ends: [{ body: 'bob' }, { world: [0, 1, 0] }], over: [[0, 1.1, 0]] }] };
  const e = await refusedFirst(pendulum, { limits: { work: 5e-6 } }, 'ropes');
  assert.match(e.message, /machineRopes/);
  // as scenes give them: as before
  assert.ok((await run(pendulum)).seconds > 0.99);
});

// ------------------------------------------------------------------ regions on the GPU (finding 6)
test("a liquid region's work on the GPU is counted, before it starts and frame by frame, walls or none; a sand region's by its cells and particles", async () => {
  // (a liquid region with no walls for an hour: before, its frames cost nothing, the boxes' count being 0)
  const liquid = { seconds: 3600, fps: 60, rate: 600, bodies: [bench], rules: go('w'), liquids: [{ name: 'w', min: [-0.05, 0, -0.05], max: [0.05, 0.1, 0.05], dx: 0.006, particles: 20000, walls: [] }] };
  const e = await refusedFirst(liquid, {}, 'liquid');
  assert.match(e.message, /machineLiquid/);
  // (a sand region of a small grid and many particles: its particles' work, four passes each a substep, was counted as one)
  const sand = { seconds: 2, fps: 60, rate: 600, bodies: [bench], rules: go('s'), sands: [{ name: 's', min: [-0.03, 0, -0.03], max: [0.03, 0.06, 0.03], dx: 0.006, particles: 1000000 }] };
  const steps = Math.round(2 * 60) - 0, substeps = Math.ceil(2.5 * Math.sqrt(900 + 4 * 500 / 3) / 0.006 / 60), cells = 16 * 16 * 16;
  const old = (cells + 1e6) * substeps * steps, now = SIM.mpmWork({ cells, particles: 1e6, frames: steps, substeps }).units;
  assert.ok(now > 3 * old, `${now} ${old}`);
  const e2 = await refusedFirst(sand, { limits: { work: 2 * old / LIMITS.WORK_LIMITS.machineSand } }, 'sand');
  assert.match(e2.message, /machineSand/);
  // a cup of water as scenes give one: as before
  const cup = { seconds: 0.05, bodies: [bench], rules: go('w'), liquids: [{ name: 'w', min: [-0.05, 0, -0.05], max: [0.05, 0.1, 0.05], dx: 0.006, fill: [{ body: 'bench', box: [[-0.02, 0.06, -0.02], [0.02, 0.09, 0.02]] }] }] };
  assert.ok(okOrNoGpu(await cookedOrNoGpu(cup)), 'liquid');
});

// ------------------------------------------------------------------ the machine's steps, and the mpm op
test("a machine's steps are counted: over every collider before it is made, and each step over those awake and moving", () => {
  // (20,000 fixed colliders stepped 20,000 times a second for an hour: refused before the machine is made; 200 boxes
  // tumbling, each step's contacts, past a small cook's budget as it goes. Before, Rapier stepped them, for hours)
  const r = child(`
    const { graph, cook } = await import('./src/index.js'), { mkdtempSync } = await import('node:fs'), { join } = await import('node:path'), { tmpdir } = await import('node:os');
    const bench = { name: 'bench', kind: 'fixed', at: [0, -0.05, 0], shapes: [{ box: [3, 0.05, 3] }] }, out = [];
    const many = { seconds: 3600, rate: 20000, fps: 50, bodies: [bench, { name: 'f', kind: 'fixed', shapes: Array.from({ length: 20000 }, (_, i) => ({ box: [0.001, 0.001, 0.001], at: [(i % 200) * 0.01, 0.3, Math.floor(i / 200) * 0.01] })) }] };
    const pile = { seconds: 100, rate: 600, fps: 60, bodies: [bench, ...Array.from({ length: 200 }, (_, i) => ({ name: 'b' + i, at: [(i % 10) * 0.021, 0.02 + Math.floor(i / 100) * 0.021, (Math.floor(i / 10) % 10) * 0.021], shapes: [{ box: [0.01, 0.01, 0.01] }], canSleep: false }))] };
    for (const [s, limits] of [[many, undefined], [pile, { work: 1e-3 }]]) {
      const t0 = Date.now();
      try { await cook(graph('t', g => g.machine('run', [], s), { edition: 1 }), { cacheDir: mkdtempSync(join(tmpdir(), 'r15-')), ...(limits ? { limits } : {}) }); out.push({ code: 'cooked', ms: Date.now() - t0 }); }
      catch (e) { out.push({ code: e.code, message: e.message.slice(0, 400), ms: Date.now() - t0 }); }
    }
    console.log(JSON.stringify(out));`, { heap: 1024, timeout: 30000 });
  assert.equal(r.status, 0, `exit ${r.status} ${r.signal ?? ''} (timed out: the machine stepped on): ${r.stderr.slice(-300)}`);
  const [many, pile] = lastLine(r);
  assert.equal(many.code, 'over_limit', JSON.stringify(many)); assert.match(many.message, /would take .*WORK_LIMITS\.machineSteps/);
  assert.equal(pile.code, 'over_limit', JSON.stringify(pile)); assert.match(pile.message, /has taken more than .*WORK_LIMITS\.machineSteps/);
});

test("the mpm op's steps are held to their work, before anything is made or the GPU is asked for", async () => {
  // (a cube of sand for an hour at 1,000 steps a second of 256 substeps: before, nothing counted it)
  const sand = settings => cook(graph(name(), g => g.mpm('m', g.fill('f', { shape: 'box', center: [0, 0.3, 0], size: [0.4, 0.4, 0.4], spacing: 0.05, material: 'sand' }), { min: [-1, 0, -1], max: [1, 1, 1], dx: 0.1, ...settings })), { cacheDir: tempDir() });
  const e = await rejectsWith('over_limit', () => sand({ seconds: 3600, fps: 1000, substeps: 256, bakeFps: 0 }));
  assert.match(e.message, /mpm would take .*WORK_LIMITS\.mpm/);
  // the largest real uses are a tenth of it or less: a column's collapse (test/physics/sand-column.ts) and the sand example's
  const column = SIM.mpmWork({ cells: 165 * 45 * 165, particles: 301814, frames: 240, substeps: 40, reads: 2 }).units, example = SIM.mpmWork({ cells: 2324322, particles: 67778, frames: 264, substeps: 104, reads: 67 + 2 }).units;
  assert.ok(10 * Math.max(column, example) <= LIMITS.WORK_LIMITS.mpm, `${column} ${example}`);
  // and a small one cooks as before (or the GPU is not here)
  try { await sand({ seconds: 0.1, fps: 60, substeps: 20, bakeFps: 0 }); } catch (e2) { assert.equal(e2.code, 'gpu_unavailable', e2.message); }
});

// ------------------------------------------------------------------ one set of budgets (item 2)
test("the machine's budgets are WORK_LIMITS' own, raised only by a cook's limits.work", () => {
  for (const k of ['machineSteps', 'mpm', 'machineCloth', 'machineRopes', 'machineContacts', 'machinePieces', 'machineSand', 'machineLiquid', 'machineRegionBodies', 'machineAudit', 'machineAuditParticles', 'machineShapes']) assert.ok(LIMITS.WORK_LIMITS[k] > 0, k);
  assert.equal(ML.MACHINE_WORK, undefined); assert.equal(ML.plannedMachineWork, undefined); assert.equal(ML.machineWorkCounter, undefined);
});
