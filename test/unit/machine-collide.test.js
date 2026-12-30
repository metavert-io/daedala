// Machines that collide as they are drawn (edition 2's defaults, given here explicitly): colliders made from what a body
// draws (a cup turned on a lathe holds a ball; a drawn rod stops one; a decoration does not); a small fast ball cannot pass
// through a thin rod at the speeds a bench machine has; cloth drapes over a body instead of passing through it, and pushes
// on it; a rope over a drawn pulley wraps it, sags when slack and dangles when cut; a smashed pot's shards stay out of what
// they meet; and the interpenetration audit catches parts that pass through each other unless they are declared joined.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { drawnColliders, convexPieces2 } from '../../src/solvers/machine-drawn.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadTracks } from '../../src/tracks/player.js';
import { tempDir } from './helpers.js';

const ON = { collideAsDrawn: true, clothContacts: true, ropeContacts: true, contain: true, ccd: 'auto', audit: { limit: 0.003 } };
const run = async settings => (await cook(graph('t', g => g.machine('run', [], settings)), { cacheDir: tempDir(), keepGoing: true })).values.get('run').detail.machine;
const bench = { name: 'bench', kind: 'fixed', at: [0, -0.05, 0], draw: [{ box: [0.5, 0.05, 0.3] }] };
async function inDir(dir, fn) { const prev = process.cwd(); process.chdir(dir); try { return await fn(); } finally { process.chdir(prev); } }
const loadDir = dir => loadTracks({ load: async f => { const b = readFileSync(join(dir, f)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); } });
const cupProfile = [[0, 0], [0.03, 0], [0.04, 0.06], [0.036, 0.06], [0.026, 0.006], [0, 0.006]];

test('a lathe\'s outline cut into convex pieces, turned into boxes sector by sector', () => {
  const pcs = convexPieces2(cupProfile);
  assert.equal(pcs.length, 2, JSON.stringify(pcs));
  const cols = drawnColliders({ lathe: { profile: cupProfile }, segments: 32 });
  assert.ok(cols.length >= 32 && cols.every(c => c.box), `${cols.length} colliders`);
  // every box within 2 mm of the solid it stands for: no corner of one more than 2 mm from the axis-turned outline
  const rOut = y => 0.03 + (0.04 - 0.03) * y / 0.06;
  for (const c of cols) for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    const q = c.quat, v = [sx * c.box[0], sy * c.box[1], sz * c.box[2]], u = [q[0], q[1], q[2]], cr = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], t = cr(u, v).map(x => 2 * x), w = cr(u, t);
    const p = [0, 1, 2].map(k => c.at[k] + v[k] + t[k] * q[3] + w[k]), r = Math.hypot(p[0], p[2]);
    assert.ok(p[1] > -0.002 && p[1] < 0.062 && r < rOut(Math.min(Math.max(p[1], 0), 0.06)) + 0.002, `a box corner at r ${r}, y ${p[1]}`);
  }
  assert.equal(drawnColliders({ box: [0.1, 0.1, 0.1], collide: false }).length, 0);
});

test('colliders from what is drawn: a turned cup holds a ball dropped in it; a drawn rod stops one; a decoration does not', async () => {
  const d = await run({ ...ON, seconds: 1.2, rate: 960, bodies: [bench,
    { name: 'cup', kind: 'fixed', at: [0, 0, 0], draw: [{ lathe: { profile: cupProfile }, segments: 32, material: 'ceramic' }] },
    { name: 'ball', at: [0.004, 0.15, 0.003], draw: [{ sphere: 0.008, material: 'steel' }] },
    { name: 'rod', kind: 'fixed', at: [0.2, 0.05, 0], draw: [{ tube: { points: [[0, 0, -0.05], [0, 0, 0.05]], radius: 0.002, smooth: false } }] },
    { name: 'ball2', at: [0.2, 0.15, 0], draw: [{ sphere: 0.008, material: 'steel' }] },
    { name: 'ghost', kind: 'fixed', at: [-0.2, 0.05, 0], draw: [{ box: [0.05, 0.005, 0.05], collide: false }, { box: [0.001, 0.001, 0.001], at: [0.4, 0, 0] }] },
    { name: 'ball3', at: [-0.2, 0.15, 0], draw: [{ sphere: 0.008, material: 'steel' }] }],
    measures: [{ name: 'y1', kind: 'height', of: 'ball' }, { name: 'y2', kind: 'height', of: 'ball2' }, { name: 'y3', kind: 'height', of: 'ball3' }] });
  assert.ok(Math.abs(d.measures.y1.final - 0.014) < 0.0015, `the ball rests on the cup's floor: ${d.measures.y1.final}`);
  assert.ok(d.measures.y2.min > 0.05 + 0.002 + 0.008 - 0.0015, `the rod stopped the second ball: lowest ${d.measures.y2.min}`);
  assert.ok(d.measures.y3.final < 0.01, `the decoration let the third through to the bench: ${d.measures.y3.final}`);
  assert.equal(d.penetration.ok, 1, JSON.stringify(d.penetration.parts));
});

test('a small fast ball cannot pass through a thin rod at a bench machine\'s speeds (ccd auto)', async () => {
  // a steel ball 16 mm across at up to 8 m/s (a machine's run reaches 1.3) at a brass rod 3 mm thick, in no gravity
  const at = v => ({ seconds: 0.25, rate: 960, gravity: 0, bodies: [
    { name: 'rod', kind: 'fixed', at: [0, 0, 0], draw: [{ capsule: [0.05, 0.0015], material: 'brass' }] },
    { name: 'ball', at: [-0.1, 0.0, 0], velocity: [v, 0, 0], draw: [{ sphere: 0.008, material: 'steel' }] }],
    measures: [{ name: 'x', kind: 'x', of: 'ball' }] });
  for (const v of [1, 2.5, 5, 8]) {
    const d = await run({ ...ON, ...at(v) });
    // (it touches at x -0.0095, may dent a millimetre or two at the strike, and comes back the way it came)
    assert.ok(d.measures.x.max < -0.0095 + 0.002 && d.measures.x.final < -0.0095, `at ${v} m/s the ball got to x ${d.measures.x.max} and ended at ${d.measures.x.final} (touching at -0.0095)`);
  }
});

test('cloth drapes over a body instead of passing through it, and pushes it', async () => {
  const sheet = extra => ({ ...extra, seconds: 1.0, rate: 960, bodies: [bench,
    { name: 'dome', kind: 'fixed', at: [0, 0.05, 0], draw: [{ sphere: 0.05 }] },
    { name: 'peg', kind: 'fixed', at: [0, 0.2, -0.1], draw: [{ box: [0.005, 0.005, 0.005] }] }],
    cloths: [{ name: 'sheet', size: [0.14, 0.14], cells: [14, 14], at: [-0.07, 0.13, -0.07], rotate: [-90, 0, 0], pins: [{ near: [-0.07, 0.13, -0.07], radius: 0.001, body: 'peg' }], substeps: 12, thickness: 0.002, settle: 0 }] });
  const on = await run({ ...ON, ...sheet() });
  assert.equal(on.penetration.cloth.filter(r => r.fails).length, 0, JSON.stringify(on.penetration.cloth));
  const off = await run({ ...ON, clothContacts: false, ...sheet() });
  assert.ok(off.penetration.cloth.some(r => r.pair.includes('dome') && r.fails), `without contacts the sheet falls into the dome: ${JSON.stringify(off.penetration.cloth)}`);
});

test('a rope wraps its pulley, sags when slack and dangles in two when cut; the audit catches what passes through', async () => {
  const dir = tempDir();
  const d = await inDir(dir, () => run({ ...ON, out: 'run', seconds: 1.0, rate: 960, bodies: [bench,
    { name: 'pulley', kind: 'fixed', at: [0, 0.3, 0], draw: [{ cylinder: [0.004, 0.015], rotate: [90, 0, 0] }] },
    { name: 'weight', at: [0.015, 0.15, 0], draw: [{ cylinder: [0.01, 0.01], material: 'iron' }] }],
    ropes: [{ name: 'cord', ends: [{ world: [-0.1, 0.3155, 0] }, { body: 'weight', at: [0.015, 0.16, 0] }], over: [[0, 0.3155, 0], [0.015, 0.3, 0]] },
      { name: 'slack', ends: [{ world: [-0.3, 0.2, 0.1] }, { world: [-0.1, 0.2, 0.1] }], slack: 0.05 }],
    rules: [{ name: 'snip', when: { at: 0.5 }, do: [{ cut: 'cord' }] }] }));
  assert.equal(d.penetration.ropes.filter(r => r.fails).length, 0, JSON.stringify(d.penetration.ropes));
  const T = await loadDir(join(dir, 'run', 'tracks')), M = JSON.parse(readFileSync(join(dir, 'run', 'machine.json'), 'utf8'));
  const beads = (name, t) => { const n = T.manifest.points[T.points.indexOf(`rope:${name}`)].n, b = new Float32Array(n * 3); T.pointsAt(`rope:${name}`, t, b); return { n, b }; };
  // the slack rope (5 cm longer than the 20 cm between its ends) sags in the middle, as a catenary does (about 6 cm)
  const s1 = beads('slack', 0.45), mid = s1.b[Math.floor(s1.n / 2) * 3 + 1];
  assert.ok(mid < 0.2 - 0.04, `the slack rope's middle hangs at ${mid} (its ends at 0.2)`);
  // over the pulley: taut, the beads round the wheel's top (none inside it), straight between
  const c0 = beads('cord', 0.45); let top = -1; for (let i = 0; i < c0.n; i++) top = Math.max(top, c0.b[i * 3 + 1]);
  assert.ok(top > 0.3149 && top < 0.318, `it runs over the wheel's top: highest bead at ${top}`);
  // cut at 0.5 s: the half held at the wall end hangs down from it; the weight's half fell with the weight
  const r = M.ropes.find(x => x.name === 'cord'), c1 = beads('cord', 0.99);
  assert.ok(r.cut > 0.49 && r.cutBead >= 0, JSON.stringify(r));
  const lowest = Math.min(...Array.from({ length: r.cutBead + 1 }, (_, i) => c1.b[i * 3 + 1]));
  assert.ok(lowest < 0.27, `the cut half dangles from the wall end: lowest bead ${lowest}`);
  // an overlap made on purpose fails the audit, and passes once declared joined
  const clash = extra => ({ ...ON, ...extra, seconds: 0.1, rate: 960, bodies: [bench, { name: 'a', kind: 'fixed', at: [0, 0.1, 0], draw: [{ box: [0.02, 0.02, 0.02] }] }, { name: 'b', at: [0.03, 0.1, 0], kind: 'kinematic', draw: [{ box: [0.02, 0.02, 0.02] }] }],
    rules: [{ name: 'go', when: { at: 0.01 }, do: [{ move: { body: 'b', by: [-0.005, 0, 0], seconds: 0.05 } }] }] });
  const bad = await run(clash({}));
  assert.equal(bad.penetration.ok, 0); assert.ok(bad.penetration.parts.some(r => r.pair === 'a / b' && r.fails), JSON.stringify(bad.penetration.parts));
  // (where: the world point of the deepest overlap, inside both boxes, the overlap a slab from x 5 to 20 mm)
  const row = bad.penetration.parts.find(r => r.pair === 'a / b'), [px, py, pz] = row.point ?? [];
  assert.ok(px >= 0.005 - 1e-4 && px <= 0.02 + 1e-4 && Math.abs(py - 0.1) <= 0.02 + 1e-4 && Math.abs(pz) <= 0.02 + 1e-4, `point ${JSON.stringify(row.point)}`);
  assert.deepEqual(bad.penetration.worst.point, row.point, 'the worst pair carries its point too');
  const ok = await run(clash({ joined: [['a', 'b']] }));
  assert.equal(ok.penetration.ok, 1, JSON.stringify(ok.penetration.parts));
});

// (needs WebGPU: skipped without)
let gpuReason = null;
try { const { getGpu } = await import('../../src/index.js'); await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
test('contain: sand is kept out of a body it does not list as a wall', { skip: gpuReason ?? false }, async () => {
  // a ledge under a heap of sand, not in the region's walls; with contain the grains land on it, without they fall through
  const scene = contain => ({ ...ON, contain, seconds: 0.8, rate: 960, bodies: [bench,
    { name: 'ledge', kind: 'fixed', at: [0, 0.05, 0], draw: [{ box: [0.05, 0.004, 0.05] }] }],
    sands: [{ name: 'heap', min: [-0.06, 0, -0.06], max: [0.06, 0.2, 0.06], floor: 0, dx: 0.006, seconds: 0.7, fill: [{ body: 'ledge', box: [[-0.02, 0.02, -0.02], [0.02, 0.06, 0.02]] }], walls: [], measures: [{ name: 'on_ledge', body: 'ledge', box: [[-0.05, 0.004, -0.05], [0.05, 0.07, 0.05]] }], cache: false }],
    rules: [{ name: 'go', when: { at: 0.02 }, do: [{ start: 'heap' }] }] });
  const on = await run(scene(true)), off = await run({ ...scene(false), audit: { limit: 0.003, particles: true } });
  assert.ok(on.measures.on_ledge.final > 0.9 * on.measures.on_ledge.max && on.measures.on_ledge.final > 0, `with contain the sand stays on the ledge: ${JSON.stringify(on.measures.on_ledge)}`);
  assert.equal(on.penetration.particles.filter(p => p.fails).length, 0, JSON.stringify(on.penetration.particles));
  assert.ok(off.measures.on_ledge.final < 0.1 * Math.max(off.measures.on_ledge.max, 1e-9), `without it, it falls through: ${JSON.stringify(off.measures.on_ledge)}`);
});

test('a slack cord lies over a block, and a cord let go at its far end falls onto the bench, neither passing into them', async () => {
  const d = await run({ ...ON, seconds: 2, rate: 960, bodies: [bench,
    { name: 'block', kind: 'fixed', at: [0, 0.1, 0], draw: [{ box: [0.035, 0.05, 0.035] }] },
    { name: 'ball', kind: 'fixed', at: [0.2, 0.3, 0], draw: [{ sphere: 0.03 }] }],
    ropes: [{ name: 'sag', ends: [{ world: [-0.15, 0.2, 0] }, { world: [0.15, 0.2, 0] }], slack: 0.15 },
      { name: 'hold', ends: [{ body: 'ball', at: [0.2, 0.3, 0] }, { world: [0.2, 0.3, 0.3] }] }],
    rules: [{ name: 'go', when: { at: 0.3 }, do: [{ cut: 'hold' }] }] });
  assert.deepEqual(d.penetration.ropes.filter(r => r.fails), [], JSON.stringify(d.penetration.ropes));
});

test('a pot broken by an iron ball: its shards are kept out of the ball, the bench and each other (pieces, trackFps)', async () => {
  // a turned pot cut into sixteen Voronoi pieces, glued until a 3 kg iron ball at 2 m/s breaks it; its shards spin off.
  // Rapier alone lets a shard's thin hulls sink 5 to 7 mm into the ball or each other, and 60 poses a second blend a
  // spinning shard along chords of its arc: with the pieces' own contacts and the tracks at 120 a second, the audit passes
  const r = await cook(graph('t', g => {
    const shell = g.generate('shell', { code: ({ kit }) => kit.lathe([[0, 0], [0.03, 0], [0.042, 0.08], [0.036, 0.08], [0.024, 0.006], [0, 0.006]], 20, { mat: 'terracotta' }).move(0, 0.06, 0) });
    g.machine('run', [g.fracture('pieces', shell, { count: 16, seed: 7 })], { ...ON, seconds: 1.2, rate: 960, trackFps: 120, bodies: [bench,
      { name: 'stand', kind: 'fixed', at: [0, 0.03, 0], draw: [{ box: [0.04, 0.03, 0.04] }] },
      { name: 'pot', at: [0, 0, 0], material: 'terracotta', breakable: 20, piecesFrom: 0 },
      { name: 'ball', at: [0, 0.1, 0.25], velocity: [0, 0, -2], gravityScale: 0, material: 'iron', draw: [{ sphere: 0.03, collide: 'hull', segments: 32, rings: 20, mass: 3 }] }] });
  }), { cacheDir: tempDir(), keepGoing: true });
  const d = r.values.get('run').detail.machine;
  assert.ok(d.events >= 3, `it broke (${d.events} events)`);
  assert.ok(d.penetration.ok, JSON.stringify(d.penetration.parts.slice(0, 3)));
  assert.equal(d.penetration.poses, 2 * (1.2 * 120) + 1, 'the audit samples every recorded pose (120 a second) and halfway');
});

// (two blocks driven together on a chip: with the pieces' own contacts it is squeezed out sideways; without them it stays
// on the line)
const squeezed = async pieceContacts => {
  // two heavy blocks driven together in no gravity, a chip of two thin slabs between them that breaks at the first touch:
  // with the pieces' own contacts the slabs are squeezed out from between the blocks; without, they stay on the line
  const { createMachine } = await import('../../src/solvers/machine.js'), { getRapier } = await import('../../src/host/physics.js'), R = await getRapier();
  const slab = (x0, y0) => { const h = []; for (const x of [x0, x0 + 0.006]) for (const y of [y0, y0 + 0.02]) for (const z of [-0.01, 0.01]) h.push(x, y, z); return h; };
  const out = pieceContacts => {
    const M = createMachine(R, { rate: 960, gravity: 0, pieceContacts, bodies: [
      { name: 'left', at: [-0.022, 0, 0], velocity: [0.3, 0, 0], shapes: [{ box: [0.02, 0.02, 0.02] }], density: 8000 },
      { name: 'right', at: [0.024, 0, 0], velocity: [-0.3, 0, 0], shapes: [{ box: [0.02, 0.02, 0.02] }], density: 8000 },
      { name: 'chip', breakable: 1e-9, shapes: [{ hull: slab(-0.003, -0.01), name: 'chip.0' }, { hull: slab(-0.003, 0.0105), name: 'chip.1' }] }] }, { rate: 960 });
    for (let k = 0; k < 200; k++) M.step();
    const ys = M.parts.map((p, k) => (p.name.startsWith('chip') ? Math.abs(M.partPose(k).p[1]) : 0));
    M.free();
    return Math.max(...ys);
  };
  return out(pieceContacts);
};
test('a piece caught between two bodies closing on it slips out sideways (pieceContacts)', async () => {
  const on = await squeezed(true);
  assert.ok(on > 0.02, `squeezed out past the blocks' sides: ${on}`);
});
test('without the pieces\' own contacts, a piece caught between two bodies stays on the line', { todo: "known 2026-12-19: how far Rapier's own contacts let the chip drift along the line in 200 steps depends on how its polyhedron is built: 0.0076-0.0119 m from Rapier's hull of the same corners in four orders, 0.0157 m from the collider builder's faces (convexMesh)" }, async () => {
  const off = await squeezed(false);
  assert.ok(off < 0.015, `left on the line without: ${off}`);
});
