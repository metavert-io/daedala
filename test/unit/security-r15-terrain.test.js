// Security round 15 (terrain): the terrain and ice ops that grew their meshes in plain arrays from their settings before
// anything counted them. Each now holds what it makes to the node's limits before it is made, or as it grows:
//   - cornice's and snowbridge's meshes from marching tetrahedra, held to the limits as each is made, and all of them so far
//     before they are copied (and snowbridge's ribbons' numbers);
//   - rockface's surface net, point by point and triangle by triangle, and its numbers before they are made;
//   - the seracs' blocks and rubble as each point and triangle is added, and the glacier's crevasse lines as they are traced
//     (and the cells looked at for their spacing, against WORK_LIMITS.crevasses);
//   - every icicle with those before it, before it is made;
//   - every stone's mesh as it is placed, and all the stones so far before each one's points are copied out;
//   - remesh's carried point attributes before they are made.
// Each test here failed before its fix (but the cases at the end of each, which show real settings work as before).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { graph, cook } from '../../src/index.js';
import { rejectsWith, tempDir } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
// limits far below what these settings make: an op that grows its mesh before it counts it runs on and says "has" or
// "holds" after the fact; one that counts first, or as it grows, says "would"
const TIGHT = { points: 1000, prims: 1000, vertices: 4000, values: 10000, chars: 10000 };
// (and room for everything but the points, or the values: a case that is over only those)
const ROOMY = { points: 1e7, prims: 1e7, vertices: 1e8, values: 1e8, chars: 1e6 };
const name = () => `t${Math.random().toString(36).slice(2)}`;
const cookIt = (build, limits) => cook(graph(name(), build), { cacheDir: tempDir(), force: true, ...(limits ? { limits } : {}) });
async function refusedFirst(build, what, limits = TIGHT) {
  const e = await rejectsWith('over_limit', () => cookIt(build, limits));
  assert.match(e.message, /would/, `${what}: ${e.message}`);
  return e;
}
// in a child with a time limit and a small heap (before the fix each of these ran for hours, or until memory ran out): the
// error's code and message, or 'stopped'
const cookChild = (build, { timeout = 60000, limits = null } = {}) => {
  const r = spawnSync(process.execPath, ['--max-old-space-size=512', '--input-type=module', '-e', `import { graph, cook } from ${JSON.stringify(INDEX)};
let out = { code: 'cooked' };
try { await cook(graph('child', ${build}), { cacheDir: process.argv[1]${limits ? `, limits: ${JSON.stringify(limits)}` : ''} }); } catch (e) { out = { code: e.code ?? String(e), message: e.message }; }
console.log(JSON.stringify(out));`, tempDir()], { encoding: 'utf8', timeout, env: { ...process.env, DAEDALA_NO_GPU: '1' } });
  if (r.status !== 0) return { code: `stopped (${r.signal ?? r.status})`, message: r.stderr.slice(-200) };
  return JSON.parse(r.stdout.trim().split('\n').pop());
};

// ------------------------------------------------------------------ cornice and snowbridge
// (the cornice scene's sharp ridge, 40 m high and 50 deg both sides; two crests given along it; the snow bridge scene's three
// crevasses, 0.8, 2.2 and 5 m wide, across a level glacier)
const ridge = g => g.heightfield('ridge', { size: [120, 60], dx: 1, layers: { height: 'max(40 - 1.19 * abs(x), 0)' } });
const crests = g => g.generate('crests', { code: () => ({ P: [0, 40, -25, 0, 40, -2, 0, 40, 2, 0, 40, 25], polys: [[0, 1], [2, 3]], closed: false }) });
const cracks = g => g.generate('crevasses', { code: () => {
  const pts = [], width = [], depth = [], prims = [];
  [0.8, 2.2, 5].forEach((wd, k) => { const z = -30 + k * 30, start = pts.length / 3; for (let i = 0; i <= 24; i++) { pts.push(-60 + i * 5, 0, z); width.push(wd); depth.push(25); } prims.push([...Array(25).keys()].map(i => start + i)); });
  return { P: pts, polys: prims, closed: false, attribs: { width: { type: 'f32', data: width }, depth: { type: 'f32', data: depth } } };
} });
const level = g => g.heightfield('glacier', { size: [160, 120], dx: 2, layers: { height: 0 } });
const EAST = { toward: 0, windSpeed: 16, overhang: 4, temperature: -6, minLength: 10, voxel: 0.3 };
const BRIDGES = { cover: 0.8, span: 2.5, holes: 1, seed: 3 };

test("cornice holds each crest's mesh to the node's limits as it is made, and all of them before they are copied", async () => {
  // (one crest's mesh: 75,302 points; before, made and copied, and found to have too many by the output's check)
  const e = await refusedFirst(g => { g.cornice('c', ridge(g), EAST); }, 'cornice', { ...ROOMY, points: 1000 });
  assert.match(e.message, /Marching tetrahedra would make more than the 1000 points/, e.message);
  // (two crests of some 31,000 points each: each within the limits, both together not)
  const two = await refusedFirst(g => { g.cornice('c', [ridge(g), crests(g)], { toward: 0, overhang: 4, voxel: 0.3 }); }, 'cornice', { ...ROOMY, points: 40000 });
  assert.match(two.message, /cornice \(crests 0 to 1: 61778 points/, two.message);
  // the cornice as the scenes grow it: as before
  const c = (await cookIt(g => { g.output(g.cornice('east', ridge(g), EAST)); })).values.get('east');
  assert.deepEqual([c.pointCount, c.primCount], [75302, 149808]);
});

test("snowbridge holds each slab's mesh to the node's limits as it is made, all of them before they are copied, and its ribbons' numbers", async () => {
  const e = await refusedFirst(g => { g.snowbridge('b', [cracks(g), level(g)], BRIDGES); }, 'snowbridge', { ...ROOMY, points: 1000 });
  assert.match(e.message, /Marching tetrahedra would make more than the 1000 points/, e.message);
  // (the bridges' stretches, each within 250,000 points, 308,028 by the time the next is made)
  const so = await refusedFirst(g => { g.snowbridge('b', [cracks(g), level(g)], BRIDGES); }, 'snowbridge', { ...ROOMY, points: 250000 });
  assert.match(so.message, /snowbridge \(the bridges so far: 308028 points/, so.message);
  // (the far version's ribbons: 9,000 points of seven numbers each)
  const r = await refusedFirst(g => { g.snowbridge('b', cracks(g), { ...BRIDGES, mode: 'strip', stripStep: 0.2 }); }, 'snowbridge strip', { ...ROOMY, values: 30000 });
  assert.match(r.message, /the ribbons: \d+ points\) would make \d+ values/, r.message);
  // the bridges as the scenes build them: as before
  const b = (await cookIt(g => { g.output(g.snowbridge('bridges', [cracks(g), level(g)], BRIDGES)); })).values.get('bridges');
  assert.deepEqual([b.pointCount, b.primCount], [581960, 1163916]);
});

// ------------------------------------------------------------------ rockface
const slope = g => g.heightfield('ground', { size: [80, 80], dx: 2, layers: { height: '100 + 0.8 * z' } });
const FACE = { box: [[-20, 70, -20], [20, 130, 20]], dx: 1, margin: 2 };
test("rockface holds its surface's points and triangles to the node's limits as each is made", async () => {
  // (a 40 m face at 1 m: 2,912 points and 5,604 triangles)
  const e = await refusedFirst(g => { g.rockface('r', slope(g), FACE); }, 'rockface', { ...ROOMY, points: 1000 });
  assert.match(e.message, /rockface would make more than the 1000 points/, e.message);
  const t = await refusedFirst(g => { g.rockface('r', slope(g), FACE); }, 'rockface', { ...ROOMY, prims: 1000 });
  assert.match(t.message, /rockface would make more than the 1000 triangles/, t.message);
  // the face as before
  const f = (await cookIt(g => { g.output(g.rockface('face', slope(g), FACE)); })).values.get('face');
  assert.deepEqual([f.pointCount, f.primCount], [2912, 5604]);
});

// ------------------------------------------------------------------ glacier and seracs
// (an icefall made directly: a bed at 35 deg under 40 m of ice flowing down it, 400 m square at 8 m)
const icefall = g => g.heightfield('ice', { size: [400, 400], dx: 8, layers: { height: '0.7 * z', bed: '0.7 * z', ice: '40', surface: '0.7 * z + 40', ux: '0', uz: '-10', nye: '30' } });
test("the seracs' blocks and rubble are held to the node's limits as each point and triangle is added", async () => {
  // (713 blocks and their rubble: 56,846 points; before, all made, then found to have too many)
  const e = await refusedFirst(g => { g.seracs('s', icefall(g), { slope: 22, minIce: 12 }); }, 'seracs', { ...ROOMY, points: 1000 });
  assert.match(e.message, /seracs \(\d+ blocks so far, and their rubble\) would make 1001 points/, e.message);
  // (and the numbers they hold with the field: 20,000 in the field's layers, seven a point and five a triangle)
  const v = await refusedFirst(g => { g.seracs('s', icefall(g), { slope: 22, minIce: 12 }); }, 'seracs', { ...ROOMY, values: 100000 });
  assert.match(v.message, /seracs \(\d+ blocks so far, and their rubble\) would make \d+ values/, v.message);
  // the blocks as before
  const b = (await cookIt(g => { g.output(g.seracs('blocks', icefall(g), { slope: 22, minIce: 12 })); })).values.get('blocks');
  assert.deepEqual([b.pointCount, b.primCount, b.detail.seracs.count], [56846, 46962, 713]);
});

// (a small valley glacier: 30 x 150 cells of 40 m, 150 years, a hundred crevasses at the default settings)
const valley = crevasses => `g => { g.glacier('ice', g.heightfield('bed', { size: [1200, 6000], dx: 40, layers: { height: '2300 + 0.11 * (z + 3000) + 0.0005 * x * x + 160 / (1 + exp(-(z - 0) / 50)) + 900 / (1 + exp(-(z - 2300) / 200))' } }), { ela: 3000, years: 150, crevasses: ${JSON.stringify(crevasses)} }); }`;
test("the glacier's crevasse lines are held to the node's points as they are traced, and the cells looked at for their spacing to its work", { timeout: 180000 }, async () => {
  // (lines packed half a metre apart, a point every 5 cm, as long as the ice: tens of millions of points in plain arrays)
  const r = cookChild(valley({ step: 0.05, spacing: 0.5, minSpacing: 0.5, maxLength: 1e7, minLength: 0 }), { limits: { points: 100000 } });
  assert.equal(r.code, 'over_limit', JSON.stringify(r));
  assert.match(r.message, /crevasse lines would make more than the 100000 points/, r.message);
  // (lines a kilometre apart, looked for on a grid of a quarter of a metre: 6e13 cells round the first seed)
  const w = cookChild(valley({ spacing: 1e6, minSpacing: 0.5 }));
  assert.equal(w.code, 'over_limit', JSON.stringify(w));
  assert.match(w.message, /cells looked at for their spacing/, w.message);
  // the crevasses as the largest scene made with Daedala sets them: as before
  const { values } = await cookIt(g => { g.output(g.glacier('ice', g.heightfield('bed', { size: [1200, 6000], dx: 40, layers: { height: '2300 + 0.11 * (z + 3000) + 0.0005 * x * x + 160 / (1 + exp(-(z - 0) / 50)) + 900 / (1 + exp(-(z - 2300) / 200))' } }), { ela: 3000, years: 150, crevasses: { threshold: 75e3, maxWidth: 7, minWidth: 1.2, minSpacing: 15, maxSpacing: 40, minLength: 25, maxLength: 520, icefallSlope: 22, seed: 3 } })); });
  assert.ok(values.get('ice').detail.glacier.crevasses.count > 20, JSON.stringify(values.get('ice').detail.glacier.crevasses));
});

// ------------------------------------------------------------------ icicles
const drips = (g, n) => g.generate('drips', { params: { n }, code: ({ params }) => ({ P: Array.from({ length: params.n }, (_, k) => [k * 0.2, 1, 0]).flat() }) });
test('icicles hold every icicle, with those before it, to the node\'s limits before it is made', async () => {
  // (300 icicles of up to 200 rings of 12 sides: 449,016 points)
  const e = await refusedFirst(g => { g.icicles('i', drips(g, 300), { length: 0.5, sides: 12, step: 0.004 }); }, 'icicles');
  assert.match(e.message, /icicles \(icicles 0 to 0: \d+ points/, e.message);
  // the icicles of the largest scene made with Daedala (900 under a crag's roofs): as before
  const L = 0.55, i = (await cookIt(g => { g.output(g.icicles('ice', drips(g, 900), { peak: 0.7, length: L, radius: 0.01, thick: 0.07, step: L / 7, sides: 6, ripple: 0.06, rippleDepth: 0.1, lean: 0.03, minLength: 0.05, seed: 5 })); })).values.get('ice');
  assert.deepEqual([i.detail.icicles.count, i.pointCount, i.primCount], [900, 42108, 80616]);
});

// ------------------------------------------------------------------ stone
const plan = (g, n, size, more = {}) => g.generate('plan', { params: { n, size, more }, code: ({ params }) => ({ P: Array.from({ length: params.n }, (_, k) => [k * 3, 0, 0]).flat(), attribs: { size: { type: 'f32', data: Array(params.n).fill(params.size) }, ...params.more } }) });
test("stone holds each stone's mesh to the node's points as it is made, and all the stones so far before they are copied out", { timeout: 120000 }, async () => {
  // (one stone of 0.8 m: some ten thousand points placed, 1,008 kept)
  const e = await refusedFirst(g => { g.stone('s', plan(g, 1, 0.8)); }, 'stone');
  assert.match(e.message, /stone would place more than the 1000 points a node may have making one stone's mesh/, e.message);
  // (thirty stones of 0.3 m, each within the limits, 27,236 points together)
  const all = await refusedFirst(g => { g.stone('s', plan(g, 30, 0.3)); }, 'stone', { ...ROOMY, points: 20000 });
  assert.match(all.message, /stone \(stones 0 to \d+: \d+ points, \d+ triangles\) would make \d+ points/, all.message);
  // (a str attribute of 2,000 characters a stone, copied onto every one of its points)
  const chars = await refusedFirst(g => { g.stone('s', plan(g, 3, 0.3, { label: { type: 'str', data: ['x'.repeat(2000), 'y'.repeat(2000), 'z'.repeat(2000)] } })); }, 'stone', { ...ROOMY, chars: 100000 });
  assert.match(chars.message, /would make \d+ chars/, chars.message);
  // (triangles of half a millimetre on a 1 m stone: tens of millions, split round after round)
  const r = cookChild("g => { g.stone('s', g.generate('at', { code: () => ({ P: [0, 0, 0] }) }), { edge: 0.0005 }); }", { limits: { points: 100000 } });
  assert.equal(r.code, 'over_limit', JSON.stringify(r));
  assert.match(r.message, /one stone's mesh/, r.message);
  // the stones as before
  const s = (await cookIt(g => { g.output(g.stone('stones', plan(g, 30, 0.3))); })).values.get('stones');
  assert.deepEqual([s.pointCount, s.primCount], [27236, 48000]);
});

// ------------------------------------------------------------------ remesh
test("remesh holds the point attributes it carries over to the node's limits before it makes them", async () => {
  // (a ball with 96 numbers a point to carry: its 200 points' P and its corners' normals fit these limits, and so does what
  // the passes hold on the way to them; the carried attributes do not)
  const ball = g => g.wrangle('attrs', g.sphere('ball', { rows: 6, cols: 12 }), { reads: [], writes: { a: 'f32x16', b: 'f32x16', c: 'f32x16', d: 'f32x16', e: 'f32x16', f: 'f32x16' }, code: () => {} });
  const e = await refusedFirst(g => { g.remesh('r', ball(g), { edgeLength: 0.25 }); }, 'remesh', { ...ROOMY, values: 23300 });
  assert.match(e.message, /remesh \(200 points with 6 carried attributes, 396 triangles\) would make 23364 values/, e.message);
  // carried as before, within the limits
  const r = (await cookIt(g => { g.output(g.remesh('even', ball(g), { edgeLength: 0.25 })); })).values.get('even');
  assert.deepEqual([r.pointCount, r.points.get('a').size, r.points.get('f').size], [200, 16, 16]);
});
