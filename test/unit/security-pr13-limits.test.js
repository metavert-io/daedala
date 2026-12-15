// A second look at the campfire, desert and character limits (PR #13): the gaps round the first round's bounds (a plant
// far smaller than its kind, clip arrays of the wrong type, a proxy's own vertices, a resize's source image, the twig
// op's rich and shape on every preset, a hot dog's sampling, a scatter's area, species and neighbour checks), and the
// guards that hold whatever a setting misses: every node's output against GEO_LIMITS (or the cook's limits), the plant
// and twig builders as they grow, loop counters on the solvers' step loops, and every op setting's declared range
// enforced. Each test here failed before its fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { validateSettings } from '../../src/graph/graph.js';
import { registry } from '../../src/ops/index.js';
import { GEO_LIMITS, limitsFor, loopGuard, checkGeometry } from '../../src/geo/limits.js';
import { buildPlant, DESERT_LIMITS, PlantMesh, stem, frames } from '../../src/geo/desert.js';
import { Shape } from '../../src/geo/plants.js';
import { clipRecorder, packClip, unpackClip } from '../../src/character/clip.js';
import { parseObj, parseProxy, fitProxy, proxyWeights, parseWeights, MAKEHUMAN_LIMITS } from '../../src/character/makehuman.js';
import { resizeImage } from '../../src/host/png.js';
import { roastHotdog } from '../../src/solvers/campfire.js';
import { desertScatter } from '../../src/solvers/desertscatter.js';
import { createStarSky, noiseVolume, STAR_LIMITS } from '../../src/nodes/stars.js';
import { rejectsWith } from './helpers.js';

const refused = (fn, re) => assert.throws(fn, e => e instanceof Error && !(e instanceof RangeError) && !(e instanceof TypeError) && re.test(e.message), `refused with its own message (${re})`);
const run = (build, opts = {}) => cook(graph('t', build), { cache: false, log: () => {}, ...opts });

// ------------------------------------------------------------------ 1. a plant far smaller than its kind

test('desertplant: a height below DESERT_LIMITS.minHeight is refused, a dome closes in a bounded number of rings, lod is 0 to 2', async () => {
  // (before: 1 cm passed, and 1e-9 m made a chain-fruit cholla's domes hundreds of millions of rings)
  await rejectsWith('setting_range', () => run(g => g.desertplant('p', { preset: 'chainfruit', height: 0.01, lod: 2 })));
  refused(() => buildPlant('chainfruit', { height: 1e-9, lod: 2 }), /DESERT_LIMITS\.minHeight/);
  refused(() => buildPlant('barrel', { lod: 3 }), /lod/);
  assert.ok(buildPlant('chainfruit', { height: DESERT_LIMITS.minHeight, lod: 2 }).mesh.n > 0);
  // a stem whose step is tied to a tiny length and whose dome to its radius
  const m = new PlantMesh();
  stem(m, [[0, 0, 0], [0, 1e-9, 0]], { step: 1e-10, sides: 4, radius: () => 0.07, cap: ['open', 'dome'], capLen: 0.035 });
  assert.ok(m.n < 4 * 64, `${m.n} points`);
  // a path in steps too small to walk
  refused(() => frames([[0, 0, 0], [0, 1, 0]], 1e-12), /GEO_LIMITS\.builder/);
});

// ------------------------------------------------------------------ 2. baked clips of the wrong types

test('unpackClip: each array must be the type packClip makes (fractions, floats and BigInts are refused)', () => {
  const rec = clipRecorder(1, 30);
  for (let f = 0; f < 4; f++) rec.push(Float32Array.from([0, 0, Math.sin(f * f / 10), Math.cos(f * f / 10)]), [f, 0, 0]);
  const packed = packClip(rec.finish()), A = Object.fromEntries(packed.arrays), get = over => n => over[n] ?? A[n];
  // (before: keyStart [0, 0.5] made a bone of no keys, which the sampler read at index -1)
  refused(() => unpackClip(packed.header, get({ keyStart: Float32Array.from([0, 0.5]) })), /keyStart must be a Uint32Array/);
  refused(() => unpackClip(packed.header, get({ keyFrames: BigUint64Array.from(A.keyFrames, BigInt) })), /keyFrames must be a Uint32Array/);
  refused(() => unpackClip(packed.header, get({ keyQuats: Float64Array.from(A.keyQuats) })), /keyQuats must be a Int16Array/);
  refused(() => unpackClip(packed.header, get({ rootFrames: Float32Array.from([NaN]) })), /rootFrames must be a Uint32Array/);
  refused(() => unpackClip(packed.header, get({ rootPos: Float32Array.from([NaN, 0, 0, 1, 0, 0]) })), /rootPos/);
  assert.equal(unpackClip(packed.header, get({})).bones, 1);
});

// ------------------------------------------------------------------ 3. a proxy's own vertices; empty faces

test("makehuman: a proxy's vertices are bounded and checked against the base mesh; a face has at least three corners", () => {
  // (before: an empty face line grew the face lists without a corner, past every limit)
  refused(() => parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf\nf \n'), /parseObj: .*corners/);
  refused(() => parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2\n'), /parseObj: .*corners/);
  // more vertices than a mesh may have, at two bytes a line (before: read into arrays without end)
  refused(() => parseProxy('verts\n' + '0\n'.repeat(MAKEHUMAN_LIMITS.vertices + 1)), /MAKEHUMAN_LIMITS\.vertices/);
  refused(() => parseProxy('verts\n5 6 -1 0.3 0.3 0.4 0 0 0\n'), /parseProxy: .*base vertex -1/);
  refused(() => parseProxy('verts\n1.5\n'), /parseProxy/);
  // fitted to a base mesh: its references and its scale's are checked first
  const base = Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const p = parseProxy('x_scale 0 1 1.0\nverts\n0 1 7 0.3 0.3 0.4 0 0 0\n');
  refused(() => fitProxy(p, base), /fitProxy: .*base vertex 7 of 3/);
  refused(() => fitProxy(parseProxy('x_scale 0 9 1.0\nverts\n0 1 2 0.3 0.3 0.4 0 0 0\n'), base), /x_scale/);
  refused(() => fitProxy(parseProxy('x_scale 0 1 0\nverts\n0 1 2 0.3 0.3 0.4 0 0 0\n'), base), /x_scale/);
  refused(() => proxyWeights(p, parseWeights({ weights: {} }, [], 3)), /proxyWeights: .*base vertex 7/);
  refused(() => parseWeights({ weights: {} }, [], 1e9), /MAKEHUMAN_LIMITS\.vertices/);
  assert.equal(fitProxy(parseProxy('x_scale 0 1 1.0\nverts\n0 1 2 0.3 0.3 0.4 0 0 0\n'), base).length, 3);
});

// ------------------------------------------------------------------ 4. a resize's source image

test("resizeImage: the image it is given is held to PNG_LIMITS and its data must be bytes", () => {
  // (before: a plain array passed; a 1e200-pixel image over data claiming an endless length looped without end)
  refused(() => resizeImage({ width: 2, height: 2, data: Array(16).fill(9) }, 1, 1), /resizeImage: .*Uint8Array/);
  refused(() => resizeImage({ width: 2, height: 2, data: new BigUint64Array(16) }, 1, 1), /resizeImage: .*Uint8Array/);
  refused(() => resizeImage({ width: 1e200, height: 1e200, data: { length: Infinity } }, 1, 1), /PNG_LIMITS/);
  refused(() => resizeImage({ width: 31622, height: 31622, data: { length: 4e9 } }, 1, 1), /PNG_LIMITS/);
  assert.deepEqual(Array.from(resizeImage({ width: 2, height: 1, data: Uint8ClampedArray.from([0, 0, 0, 0, 200, 200, 200, 200]) }, 1, 1).data), [100, 100, 100, 100]);
});

// ------------------------------------------------------------------ 5. the twig op on every preset

test('twig: rich is -8 to 8, shape overrides are plain bounded data, and every preset makes progress whatever they say', async () => {
  // (before: a shape's gap of 1e9 passed; cherry at rich 17, or with a gap of 0, looped without end)
  await rejectsWith('setting_value', () => run(g => g.twig('c', { preset: 'cherry', shape: { gap: 1e9 }, steer: false })));
  await rejectsWith('setting_value', () => run(g => g.twig('c', { preset: 'pine', shape: { nf: Infinity }, steer: false })));
  await rejectsWith('setting_value', () => run(g => g.twig('c', { preset: 'fern', shape: { pairs: { many: 1 } }, steer: false })));
  for (const preset of ['cherry', 'cedar', 'maple', 'azalea']) await rejectsWith('setting_range', () => run(g => g.twig('c', { preset, rich: 17, steer: false })));
  const { values } = await run(g => g.twig('c', { preset: 'cherry', variant: 2, rich: 8, shape: { gap: 0 }, steer: false }));
  assert.ok(values.get('c').pointCount > 0);
  const { values: v2 } = await run(g => g.twig('c', { preset: 'cedar', rich: 8 }));
  assert.ok(v2.get('c').pointCount > 0);
  // the cell's builder stops at GEO_LIMITS.builder points, as it grows
  const sh = new Shape(); sh.co.length = GEO_LIMITS.builder * 3;
  assert.throws(() => sh.add([[0, 0, 0]], []), e => e.code === 'over_limit');
});

// ------------------------------------------------------------------ 6. a hot dog's samples

test("roastHotdog: every is a positive time, and its steps and samples are bounded", () => {
  const heat = () => ({ gas: 300, velocity: 0, radiation: 0 });
  // (before: every 0 or below took a sample at every step, a million-second path at 1 ms a billion of them)
  refused(() => roastHotdog({ path: [[0, 0, 0, 0], [1, 0, 0, 0]], heat, every: 0 }), /every/);
  refused(() => roastHotdog({ path: [[0, 0, 0, 0], [1, 0, 0, 0]], heat, every: -1 }), /every/);
  refused(() => roastHotdog({ path: [[0, 0, 0, 0], [1e6, 0, 0, 0]], heat, dt: 0.001 }), /CAMPFIRE_LIMITS\.steps/);
  refused(() => roastHotdog({ path: [[0, 0, 0, 0], [1e5, 0, 0, 0]], heat, every: 1e-3 }), /samples/);
  refused(() => roastHotdog({ path: [], heat }), /path/);
  refused(() => roastHotdog({ path: [[5, 0, 0, 0], [1, 0, 0, 0]], heat }), /time order/);
  assert.equal(roastHotdog({ path: [[0, 0, 0, 0], [2, 0, 0, 0], [4, 1, 0, 0]], heat, every: 1 }).length, 5);
});

// ------------------------------------------------------------------ 7. the desert scatter

test("desertScatter: an area too large to measure, a species of its own out of bounds, and the plants and checks it makes are refused", () => {
  const at = () => ({ water: 0, rock: 0, wash: 0, slope: 0, exclude: 0, height: 0 });
  refused(() => desertScatter({ area: [0, 0, 10, 10], at, species: { weed: { root: 1e6, density: 0, size: [1, 1], habitat: () => 1 } } }), /species weed/);
  // (before: an area of 1e308 a side spun four million darts at infinity first)
  refused(() => desertScatter({ area: [-1e308, -1e308, 1e308, 1e308], at }), /too large to measure/);
  refused(() => desertScatter({ area: [0, 0, 10, 10], at, species: { weed: { root: 0.1, density: NaN, size: [1, 1], habitat: () => 1 } } }), /species weed/);
  // packed into one cell with almost no spacing: the neighbour checks are counted (before: quadratic, without end)
  const dense = { weed: { root: 0.1, density: 2e5, size: [1, 1], habitat: () => 1 } };
  refused(() => desertScatter({ area: [0, 0, 4, 4], at, species: dense, competition: 1e-6, between: 1e-6, limits: { checks: 1e5 } }), /DESERT_SCATTER_LIMITS\.checks/);
  // with no spacing at all nothing is checked, and the plants are counted
  refused(() => desertScatter({ area: [0, 0, 4, 4], at, species: dense, competition: 0, between: 0, limits: { plants: 1000 } }), /DESERT_SCATTER_LIMITS\.plants/);
});

// ------------------------------------------------------------------ 8. the star sky

test("stars: the faint field's magnitude and count, the dome's segments and the noise volume's size are bounded", () => {
  // (before: a dome of 100,000 segments was made; faint 25 asked for 2.6e12 stars, a noise volume of 4096 for 68 GB)
  refused(() => createStarSky({ sphere: [100000, 3] }), /createStarSky: sphere/);
  refused(() => noiseVolume(4096), /noiseVolume: .*STAR_LIMITS\.noise/);
  refused(() => noiseVolume(96, 1e6), /noiseVolume/);
  refused(() => createStarSky({ faint: 25 }), /STAR_LIMITS\.faint/);
  refused(() => createStarSky({ faint: NaN }), /faint/);
  refused(() => createStarSky({ faint: STAR_LIMITS.faint }), /STAR_LIMITS\.faintCount/);
  refused(() => createStarSky({ faintCount: 1e9 }), /STAR_LIMITS\.faintCount/);
  refused(() => createStarSky({ faintCount: 2.5 }), /faintCount/);
  refused(() => createStarSky({ sphere: [96, 0] }), /createStarSky: sphere/);
  refused(() => createStarSky({ radius: -1 }), /radius/);
  // within the limits a sky is made, its faint field as many as asked
  assert.equal(createStarSky({ faint: STAR_LIMITS.faint, faintCount: 2000, sphere: [STAR_LIMITS.sphere, STAR_LIMITS.sphere] }).count.faint, 2000);
});

// ------------------------------------------------------------------ the generic guards

test("every node's output is checked against GEO_LIMITS (or the cook's limits), raised only by what its own settings ask", async () => {
  // a 50 x 50 grid is 2,601 points: over a cook's limit of 1,000 (before: cook had no limits)
  await rejectsWith('over_limit', () => run(g => g.grid('g', { size: [1, 1], rows: 50, cols: 50 }), { limits: { points: 1000 } }));
  // a scatter asks for its points by its count, so it may have more than GEO_LIMITS, but never more than a cook's own
  // limits (round 8: a caller's limits are a ceiling no setting lifts)
  const { values } = await run(g => g.scatter('s', g.grid('g', { size: [1, 1], rows: 2, cols: 2 }), { count: 2000 }), { limits: { points: 2000 } });
  assert.equal(values.get('s').pointCount, 2000);
  await rejectsWith('over_limit', () => run(g => g.scatter('s', g.grid('g', { size: [1, 1], rows: 2, cols: 2 }), { count: 2001 }), { limits: { points: 2000 } }));
  assert.equal(limitsFor(undefined, { points: 2e7 }).points, 2e7);
  // the check itself, on any geometry
  const fake = { pointCount: GEO_LIMITS.points + 1, primCount: 0, vertCount: 0, points: { map: new Map() }, verts: { map: new Map() }, prims: { map: new Map() } };
  assert.throws(() => checkGeometry(fake), e => e.code === 'over_limit' && /GEO_LIMITS\.points/.test(e.message));
});

test('the plant builder stops at GEO_LIMITS.builder points as it grows; loop guards stop a loop past its count', () => {
  const m = new PlantMesh(); m.P.length = GEO_LIMITS.builder * 3;
  assert.throws(() => m.vert([0, 0, 0]), e => e.code === 'over_limit');
  const guard = loopGuard('a test loop', 10);
  for (let i = 0; i < 10; i++) guard();
  assert.throws(() => guard(), e => e.code === 'over_limit' && /a test loop: more than 10 iterations/.test(e.message));
});

test("every op setting's declared range is enforced, for every type that declares one, and its default is in it", () => {
  // a list of numbers with a range is held to it (before: only single numbers and vectors were)
  const op = { name: 'x', settings: { s: { type: 'numbers', default: [], min: 0, max: 1 }, k: { type: 'scale', default: 1, min: 0.5, max: 2 } } };
  assert.throws(() => validateSettings(op, { s: [0.5, 5] }, 'n'), e => e.code === 'setting_range');
  assert.throws(() => validateSettings(op, { k: 4 }, 'n'), e => e.code === 'setting_range');
  assert.throws(() => validateSettings(op, { k: [1, 1, 0.1] }, 'n'), e => e.code === 'setting_range');
  // every core op: a range only on a type that enforces it, min <= max, the default inside, and values past either end
  // (and NaN and Infinity) refused
  const RANGED = ['number', 'int', 'vec2', 'vec3', 'vec4', 'numbers', 'scale'];
  const fill = spec => (spec.type === 'enum' ? spec.values[0] : spec.type === 'string' ? 'a' : spec.type === 'bool' ? false : spec.type === 'function' ? () => ({}) : spec.type === 'number' || spec.type === 'int' ? spec.min ?? 0 : spec.type.startsWith('vec') ? Array(+spec.type[3]).fill(spec.min ?? 0) : spec.type === 'expr' ? '1' : []);
  let checked = 0;
  for (const o of registry.values()) {
    // (a required setting whose own check wants real data gets some: round 8 checks rockface's box)
    const REAL = { 'rockface.box': [[0, 0, 0], [1, 1, 1]] };
    const required = Object.fromEntries(Object.entries(o.settings ?? {}).filter(([, v]) => v.required).map(([k, v]) => [k, REAL[`${o.name}.${k}`] ?? fill(v)]));
    for (const [k, spec] of Object.entries(o.settings ?? {})) {
      if (spec.min === undefined && spec.max === undefined) continue;
      assert.ok(RANGED.includes(spec.type), `${o.name}.${k}: a range on a ${spec.type} setting is not enforced`);
      if (spec.min !== undefined && spec.max !== undefined) assert.ok(spec.min <= spec.max, `${o.name}.${k}: min > max`);
      const d = spec.default;
      if (typeof d === 'number') assert.ok((spec.min === undefined || d >= spec.min) && (spec.max === undefined || d <= spec.max), `${o.name}.${k}: default ${d} outside its range`);
      const one = x => (spec.type.startsWith('vec') ? Array(+spec.type[3]).fill(x) : spec.type === 'numbers' ? [x] : x);
      const past = [];
      if (spec.min !== undefined) past.push(spec.type === 'int' ? Math.ceil(spec.min) - 1 : spec.min - Math.max(1, Math.abs(spec.min)));
      if (spec.max !== undefined) past.push(spec.type === 'int' ? Math.floor(spec.max) + 1 : spec.max + Math.max(1, Math.abs(spec.max)));
      for (const x of past) assert.throws(() => validateSettings(o, { ...required, [k]: one(x) }, 'n'), e => e.code === 'setting_range', `${o.name}.${k} = ${x} was not refused`);
      if (spec.type === 'number') for (const x of [NaN, Infinity, -Infinity]) assert.throws(() => validateSettings(o, { ...required, [k]: x }, 'n'), e => e.code === 'setting_type', `${o.name}.${k} = ${x} was not refused`);
      checked++;
    }
  }
  assert.ok(checked > 600, `${checked} ranged settings checked`);
});
