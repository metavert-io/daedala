// The campfire, desert and character additions (PR #13) bounded against bad input: MakeHuman meshes and skeletons and
// baked clips from elsewhere are checked before they are allocated or walked (MAKEHUMAN_LIMITS, CLIP_LIMITS); a skeleton
// whose bones are their own ancestors is refused, not recursed into; the campfire's start, fuel and time step, the
// desert plants' sizes and counts, the desert scatter's densities, spacing, area and darts, and the twig op's desert
// sprays all stay within limits, so no setting can make a cook loop or allocate without bound. Each test here failed
// before its fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { parseObj, renderMesh, vertexNormals, fitSkeleton, parseWeights, MAKEHUMAN_LIMITS } from '../../src/character/makehuman.js';
import { createRig, humanoidSkeleton } from '../../src/character/rig.js';
import { clipRecorder, packClip, unpackClip, createSampler, CLIP_LIMITS } from '../../src/character/clip.js';
import { createCampfire, runCampfire, roastHotdog, CAMPFIRE_LIMITS } from '../../src/solvers/campfire.js';
import { buildPlant, DESERT_LIMITS } from '../../src/geo/desert.js';
import { desertScatter, DESERT_SPECIES, DESERT_SCATTER_LIMITS } from '../../src/solvers/desertscatter.js';
import { rejectsWith } from './helpers.js';

const refused = (fn, re) => assert.throws(fn, e => e instanceof Error && !(e instanceof RangeError) && !(e instanceof TypeError) && re.test(e.message), `refused with its own message (${re})`);
const run = (build, opts = {}) => cook(graph('t', build), { cache: false, log: () => {}, ...opts });
const lying = pos => ({ pos, quat: [0, 0, Math.SQRT1_2, Math.SQRT1_2] });
const stick = (id, extra = {}) => ({ id, type: 'stick', length: 0.3, diameter: 0.02, tPlace: 0, pose: lying([0, 0.02, 0]), ...extra });

// ------------------------------------------------------------------ 1. MakeHuman meshes

test("makehuman: an .obj's face indices, counts and groups are checked before anything is allocated for them", () => {
  // a 25-byte file whose face names vertex 300 million (a render mesh's normals would allocate 3.6 GB for it)
  refused(() => parseObj('v 0 0 0\nf 300000000 1 1\n'), /parseObj: .*vertex 300000000/);
  // relative (negative) and zero indices, a texture coordinate past the list, a fractional index
  refused(() => parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf -1 -2 -3\n'), /parseObj/);
  refused(() => parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 0 1 2\n'), /parseObj/);
  refused(() => parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nf 1/1 2/2 3/1\n'), /parseObj: .*texture coordinate 2/);
  refused(() => parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 2.5\n'), /parseObj/);
  // more groups or vertices than MAKEHUMAN_LIMITS (groups were looked up one by one in a list: quadratic)
  let groups = 'v 0 0 0\n'; for (let i = 0; i <= MAKEHUMAN_LIMITS.groups; i++) groups += `g g${i}\n`;
  refused(() => parseObj(groups), /MAKEHUMAN_LIMITS\.groups/);
  refused(() => parseObj('v 0 0 0\n'.repeat(MAKEHUMAN_LIMITS.vertices + 1)), /MAKEHUMAN_LIMITS\.vertices/);
  // a good mesh still reads, its groups in order
  const o = parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\ng a\nf 1/1 2/1 3/1\ng b\nf 1 3 2\ng a\nf 1 2 3\n');
  assert.deepEqual(o.groups, ['a', 'b']); assert.deepEqual(Array.from(o.faces.group), [0, 1, 0]);
});

test('makehuman: renderMesh and vertexNormals check the indices they are given; a big mesh never spreads onto the stack', () => {
  // a mesh of 200,000 render vertices (MakeHuman's with its proxies and seams is well under, a scanned one is not)
  const n = 200000, P = new Float32Array(n * 3);
  P[3] = 1; P[7] = 1;
  const N = vertexNormals(P, Uint32Array.from([0, 1, 2]));
  assert.equal(N.length, n * 3); assert.ok(Math.abs(Math.abs(N[2]) - 1) < 1e-6);
  // indices out of range: refused, not read as undefined
  const o = { positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]), uvs: new Float32Array(0), faces: { v: Int32Array.from([0, 1, 7]), t: Int32Array.from([-1, -1, -1]), start: Int32Array.from([0, 3]), group: Int32Array.from([0]) } };
  refused(() => renderMesh(o), /renderMesh: .*vertex 7/);
  refused(() => renderMesh({ ...o, faces: { ...o.faces, v: Int32Array.from([0, 1, -1]) } }), /renderMesh/);
  refused(() => renderMesh({ ...o, faces: { ...o.faces, v: Int32Array.from([0, 1, 2]), t: Int32Array.from([0, -1, -1]) } }), /renderMesh: .*texture coordinate/);
  refused(() => renderMesh({ ...o, faces: { ...o.faces, v: Int32Array.from([0, 1, 2]), start: Int32Array.from([0, 30]) } }), /renderMesh/);
  refused(() => vertexNormals(o.positions, Uint32Array.from([0, 1, 5])), /vertexNormals/);
  refused(() => vertexNormals(o.positions, Uint32Array.from([0, 1, 2]), Int32Array.from([0, -1, 2])), /vertexNormals/);
  // a source that names a vertex far past any mesh (300 million: 3.6 GB of normals)
  refused(() => vertexNormals(o.positions, Uint32Array.from([0, 1, 2]), Int32Array.from([0, 1, 300000000])), /MAKEHUMAN_LIMITS/);
  // negative or fractional weight indices are skipped, not pushed onto a list that is not there
  const W = parseWeights({ weights: { root: [[-1, 0.5], [0.5, 0.5], [1, 1]] } }, ['root'], 2);
  assert.equal(W.weight[4], 1);
});

// ------------------------------------------------------------------ 2. skeletons

const joints = n => Object.fromEntries(Array.from({ length: n + 1 }, (_, i) => [`j${i}`, [0]]));
const chain = n => ({ bones: Object.fromEntries(Array.from({ length: n }, (_, i) => [`b${String(i).padStart(5, '0')}`, { head: `j${i}`, tail: `j${i + 1}`, parent: i ? `b${String(i - 1).padStart(5, '0')}` : null }])), joints: joints(n) });
const P1 = Float32Array.from([0, 0, 0]);

test("skeleton: a bone that is its own ancestor, a missing or inherited bone, joint or plane, or too many bones are refused", () => {
  // two bones each the other's parent, and one its own (before: endless recursion)
  refused(() => fitSkeleton({ bones: { a: { head: 'j0', tail: 'j1', parent: 'b' }, b: { head: 'j0', tail: 'j1', parent: 'a' } }, joints: joints(1) }, P1), /own ancestor/);
  refused(() => fitSkeleton({ bones: { a: { head: 'j0', tail: 'j1', parent: 'a' } }, joints: joints(1) }, P1), /own ancestor/);
  // names that are not the skeleton's own: Object's prototype is not a bone, a joint or a plane
  refused(() => fitSkeleton({ bones: { a: { head: 'j0', tail: 'j1', parent: 'constructor' } }, joints: joints(1) }, P1), /no bone constructor/);
  refused(() => fitSkeleton({ bones: { a: { head: 'toString', tail: 'j1', parent: null } }, joints: joints(1) }, P1), /no joint toString/);
  refused(() => fitSkeleton({ bones: { a: { head: 'j0', tail: 'j1', parent: 'missing' } }, joints: joints(1) }, P1), /no bone missing/);
  refused(() => fitSkeleton({ bones: { a: { head: 'j0', tail: 'j1', parent: null, rotation_plane: 'p' } }, joints: joints(1), planes: { p: ['j0', 'j1'] } }, P1), /plane p/);
  // a joint at a vertex the mesh does not have
  refused(() => fitSkeleton({ bones: { a: { head: 'j0', tail: 'j1', parent: null } }, joints: { j0: [0], j1: [5] } }, P1), /joint j1 names vertex 5/);
  // a chain deeper than MAKEHUMAN_LIMITS.bones (before: one stack frame a bone); one within it is fitted, parents first
  refused(() => fitSkeleton(chain(MAKEHUMAN_LIMITS.bones + 1), P1), /MAKEHUMAN_LIMITS\.bones/);
  const f = fitSkeleton(chain(MAKEHUMAN_LIMITS.bones), P1);
  assert.equal(f.bones.length, MAKEHUMAN_LIMITS.bones);
  assert.ok(f.bones.every((b, i) => b.parent === i - 1));
});

test("createRig: a bone's parent must come before it (else a walk down the children would never end)", () => {
  const bone = (name, parent) => ({ name, parent, head: [0, 0, 0], tail: [0, 1, 0], normal: [1, 0, 0] });
  refused(() => createRig({ bones: [bone('a', 1), bone('b', 0)] }), /createRig: bone 0/);
  refused(() => createRig({ bones: [bone('a', 0)] }), /createRig/);
  refused(() => createRig({ bones: [bone('a', -1), bone('b', 0.5)] }), /createRig/);
  assert.equal(createRig(humanoidSkeleton({ height: 1.75 })).count, 91);
});

// ------------------------------------------------------------------ 3. baked clips

test('unpackClip: a header and arrays that do not agree are refused before anything is allocated for them', () => {
  const rec = clipRecorder(2, 30);
  for (let f = 0; f < 5; f++) rec.push(Float32Array.from([0, 0, Math.sin(f * f / 10), Math.cos(f * f / 10), 0, 0, 0, 1]), [f, 0, 0]);
  const packed = packClip(rec.finish()), A = Object.fromEntries(packed.arrays), get = over => n => over[n] ?? A[n];
  assert.ok(A.keyStart[1] - A.keyStart[0] > 2, 'the turning bone keeps several keys');
  // keyStart too short for its bones (before: the missing bone's keys were every key)
  refused(() => unpackClip({ ...packed.header, bones: 3 }, get({})), /unpackClip: keyStart/);
  // a bone with no keys (before: the sampler read q[-4]), keys out of order, too few quaternions, no root keys
  refused(() => unpackClip(packed.header, get({ keyStart: Uint32Array.from([0, 0, A.keyStart[2]]) })), /unpackClip: bone 0/);
  refused(() => unpackClip(packed.header, get({ keyFrames: Uint32Array.from(A.keyFrames).reverse() })), /unpackClip: bone/);
  refused(() => unpackClip(packed.header, get({ keyQuats: A.keyQuats.subarray(0, 4) })), /unpackClip: keyQuats/);
  refused(() => unpackClip(packed.header, get({ rootFrames: new Uint32Array(0) })), /unpackClip: the root/);
  refused(() => unpackClip(packed.header, get({ keyStart: [0, 1, 2] })), /keyStart must be a Uint32Array/);
  // a header that claims a hundred million bones over a few bytes (before: a hundred million key objects)
  refused(() => unpackClip({ ...packed.header, bones: 1e8 }, get({})), /CLIP_LIMITS/);
  refused(() => unpackClip({ ...packed.header, bones: CLIP_LIMITS.bones + 1 }, get({})), /CLIP_LIMITS/);
  refused(() => unpackClip({ ...packed.header, frames: Infinity }, get({})), /unpackClip: frames/);
  // the clip as packed still plays
  const back = unpackClip(packed.header, get({})), q = new Float32Array(8), r = new Float32Array(3);
  createSampler(back).sample(4 / 30, q, r);
  assert.ok(Math.abs(r[0] - 4) < 1e-4);
});

// ------------------------------------------------------------------ 4 and 5. the campfire

test("campfire: start is bounded and the run is a whole number of steps; the solver's time always advances", async () => {
  // a start before 0 or past CAMPFIRE_LIMITS.time is refused (before: 1e16 + 0.1 is 1e16, so the run never ended)
  await rejectsWith('setting_range', () => run(g => g.campfire('f', { fuel: [stick('s')], start: -5, seconds: 0.2 })));
  await rejectsWith('setting_range', () => run(g => g.campfire('f', { fuel: [stick('s')], start: 1e16, seconds: 10 })));
  // the solver refuses a start it cannot step from, a time step too small to move it, a run past its limit
  refused(() => createCampfire({ t0: 1e16 }), /CAMPFIRE_LIMITS\.time/);
  refused(() => createCampfire({ dt: 1e-9 }), /campfire: dt/);
  refused(() => createCampfire({}).advance(1e16), /CAMPFIRE_LIMITS\.time/);
  refused(() => runCampfire({}, { until: 1e16 }), /CAMPFIRE_LIMITS\.time/);
  refused(() => runCampfire({}, { until: 10, every: 0 }), /every/);
  refused(() => roastHotdog({ path: [[0, 0, 0, 0], [1e16, 0, 0, 0]], heat: () => ({ gas: 300, velocity: 0, radiation: 0 }) }), /CAMPFIRE_LIMITS\.time/);
  // a run at the largest start takes its whole number of steps and ends where it should
  const { values } = await run(g => g.campfire('f', { fuel: [stick('s', { tPlace: CAMPFIRE_LIMITS.time })], start: CAMPFIRE_LIMITS.time, seconds: 1, dt: 0.1, every: 0.5 }));
  // (recorded at the start, half a second on, and at the end: ten steps of 0.1 s)
  assert.equal(values.get('f').detail.campfire.series.t.length, 3);
});

test("campfire: the fuel is bounded: pieces, each piece's length and diameter, a bundle's segments, the wood's type", async () => {
  // a type that is only Object's (before: 'toString' passed the check)
  await rejectsWith('setting_value', () => run(g => g.campfire('f', { fuel: [stick('s', { type: 'toString' })], seconds: 0.2 })));
  // more pieces than CAMPFIRE_LIMITS.pieces, a piece longer or thicker than its limit
  const many = Array.from({ length: CAMPFIRE_LIMITS.pieces + 1 }, (_, i) => stick(`s${i}`, { tPlace: 1e5 }));
  await rejectsWith('setting_value', () => run(g => g.campfire('f', { fuel: many, seconds: 0.2 })));
  await rejectsWith('setting_value', () => run(g => g.campfire('f', { fuel: [stick('t', { type: 'tinder', length: 400, diameter: 0.1 })], seconds: 0.2 })));
  await rejectsWith('setting_value', () => run(g => g.campfire('f', { fuel: [stick('l', { type: 'log', diameter: 3 })], seconds: 0.2 })));
  // the solver checks the same, and lay() too
  refused(() => createCampfire({ fuel: many }), /CAMPFIRE_LIMITS\.pieces/);
  refused(() => createCampfire({ fuel: [stick('t', { type: 'tinder', length: 1e7, diameter: 0.1 })] }), /CAMPFIRE_LIMITS\.length/);
  refused(() => createCampfire({ fuel: [stick('s', { type: 'constructor' })] }), /type 'constructor'/);
  const fire = createCampfire({ fuel: many.slice(0, CAMPFIRE_LIMITS.pieces) });
  refused(() => fire.lay([stick('one more')]), /CAMPFIRE_LIMITS\.pieces/);
  // a long bundle of tinder is at most CAMPFIRE_LIMITS.bundleSegments segments (before: one per 4 cm)
  const f2 = createCampfire({ fuel: [stick('t', { type: 'tinder', length: 4, diameter: 0.1 })] });
  f2.step();
  assert.equal(f2.pieces[0].segs.length, CAMPFIRE_LIMITS.bundleSegments);
});

// ------------------------------------------------------------------ 6. desert plants

test('desertplant: height, arms, ribs and holes are bounded, in the op and in buildPlant', async () => {
  // a name that is only Object's (before: PRESETS.constructor is Object, and its build is not there)
  refused(() => buildPlant('constructor'), /unknown desert plant/);
  // ribs past the limit on a small, far plant (before: built, a hundred ribs' worth)
  await rejectsWith('setting_range', () => run(g => g.desertplant('p', { preset: 'saguaro', height: 1, ribs: DESERT_LIMITS.ribs + 1, lod: 2 })));
  refused(() => buildPlant('saguaro', { height: 1, lod: 2, ribs: DESERT_LIMITS.ribs + 1 }), /DESERT_LIMITS\.ribs/);
  for (const [k, v] of [['height', 10000], ['arms', 100000], ['holes', 1000000]]) {
    await rejectsWith('setting_range', () => run(g => g.desertplant('p', { preset: 'saguaro', [k]: v })));
  }
  refused(() => buildPlant('saguaro', { height: 1e308 }), /DESERT_LIMITS\.height/);
  refused(() => buildPlant('saguaro', { arms: 1e5 }), /DESERT_LIMITS\.arms/);
  refused(() => buildPlant('saguaro', { holes: 1.5 }), /holes/);
  // at the limits a plant is still made
  const { mesh } = buildPlant('saguaro', { height: DESERT_LIMITS.height, ribs: DESERT_LIMITS.ribs, arms: DESERT_LIMITS.arms, holes: DESERT_LIMITS.holes, lod: 2 });
  assert.ok(mesh.T.length > 0);
});

// ------------------------------------------------------------------ 7. the desert scatter

const land = g => g.heightfield('land', { size: [20, 20], dx: 1, layers: { height: '0', water: '0', rock: '0.3', wash: '0' } });

test('desertscatter: densities, spacing, species and area are checked; the darts thrown are bounded', async () => {
  // species and densities that are only Object's, or not numbers (before: passed, and crashed or did nothing)
  await rejectsWith('setting_value', () => run(g => g.desertscatter('s', land(g), { densities: { toString: 1 } })));
  await rejectsWith('setting_value', () => run(g => g.desertscatter('s', land(g), { species: ['toString'] })));
  await rejectsWith('setting_range', () => run(g => g.desertscatter('s', land(g), { densities: { creosote: 'lots' } })));
  // an area that is not four numbers in order
  await rejectsWith('setting_value', () => run(g => g.desertscatter('s', land(g), { area: [5, 5, 0, 0] })));
  await rejectsWith('setting_value', () => run(g => g.desertscatter('s', land(g), { area: [0, 0, 'x', 5] })));
  // multipliers and spacing past their limits (before: a billion darts, or every dart scanning the whole field)
  await rejectsWith('setting_range', () => run(g => g.desertscatter('s', land(g), { density: 1e9 })));
  await rejectsWith('setting_range', () => run(g => g.desertscatter('s', land(g), { densities: { creosote: 1e9 } })));
  await rejectsWith('setting_range', () => run(g => g.desertscatter('s', land(g), { competition: 1000 })));
  // an area far past the field is clipped to it (before: a million metres a side at full density)
  const { values } = await run(g => g.desertscatter('s', land(g), { area: [-5, -5, 1e6, 1e6], seed: 3 }));
  const d = values.get('s').detail.desertscatter;
  assert.ok(d.area[2] < 11 && d.area[3] < 11, `area ${d.area}`);
  // the solver checks the same, and stops at DESERT_SCATTER_LIMITS.darts (a species asking for a million per square metre)
  const at = () => ({ water: 0, rock: 0, wash: 0, slope: 0, exclude: 0, height: 0 });
  refused(() => desertScatter({ area: [0, 0, 10, 10], at, density: 1e9 }), /DESERT_SCATTER_LIMITS\.multiplier/);
  refused(() => desertScatter({ area: [0, 0, 10, 10], at, competition: 1000 }), /DESERT_SCATTER_LIMITS\.spacing/);
  refused(() => desertScatter({ area: [0, 0, NaN, 10], at }), /area/);
  // (its habitat perfect where it is sampled, every dart after landing where nothing may grow: only the darts cost)
  let calls = 0;
  const sampled = () => ({ ...at(), exclude: ++calls > 3000 ? 1 : 0 });
  const greedy = { weed: { root: 0.2, density: 1e6, size: [1, 1], habitat: () => 1 } };
  refused(() => desertScatter({ area: [0, 0, 10, 10], at: sampled, species: greedy }), /DESERT_SCATTER_LIMITS\.darts/);
  assert.ok(Object.keys(DESERT_SPECIES).length === 10);
});

// ------------------------------------------------------------------ 8. the twig op's desert sprays

test("twig: a desert spray's work does not grow with its cell; the cell is at most 2 m", async () => {
  await rejectsWith('setting_range', () => run(g => g.twig('p', { preset: 'petal', size: [3, 3] })));
  // a 1.5 m palo verde cell (before: four levels of branching, each by the length: hundreds of thousands of twigs)
  const t0 = Date.now();
  const { values } = await run(g => g.twig('p', { preset: 'paloverde', size: [1.5, 1.5], steer: false }));
  const big = values.get('p').pointCount;
  const { values: v2 } = await run(g => g.twig('p', { preset: 'paloverde', size: [0.4, 0.4], steer: false }));
  assert.ok(big <= v2.get('p').pointCount * 1.01, `${big} points in a 1.5 m cell, ${v2.get('p').pointCount} in a 0.4 m one`);
  assert.ok(Date.now() - t0 < 60000);
  // the creosote and the rest the same; rich is bounded for them
  const { values: v3 } = await run(g => g.twig('c', { preset: 'creosote', size: [1.5, 1.5], steer: false }));
  assert.ok(v3.get('c').pointCount > 0);
  await rejectsWith('setting_range', () => run(g => g.twig('b', { preset: 'brittlebush', rich: 1000000, steer: false })));
  const { values: v4 } = await run(g => g.twig('b', { preset: 'brittlebush', rich: 8, steer: false }));
  assert.ok(v4.get('b').pointCount < 1e6);
  await rejectsWith('setting_range', () => run(g => g.twig('p', { preset: 'paloverde', size: [3, 3] })));
});
