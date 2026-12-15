// Security round 15 (geo): loops a setting or an input could make run for hours, and copies of an input held outside the
// node's account. remesh's voxel mode copied the whole input once for every separate piece of it (and counted every piece,
// however many, before finding more than 32 and using none); occlusion cast rays, built its trees and held its queries,
// results and shared copies with nothing counted; weather's rivulets, lightning's leader steps, stone's meshes and cornice's
// growth had no budget; remesh's passes had none either. Each now counts its work (WORK_LIMITS) and what it holds (the
// node's account) before it does it. Each test here failed before its fix (but the cases that show real settings work as
// before: each cooks with a tenth of its budget, so it uses less than a tenth).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { graph, cook } from '../../src/index.js';
import { Geometry } from '../../src/geo/geometry.js';
import { rejectsWith, tempDir } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
const name = () => `g${Math.random().toString(36).slice(2)}`;
const cookIt = (build, limits) => cook(graph(name(), build), { cacheDir: tempDir(), ...(limits ? { limits } : {}) });
// refused before the work starts: a budget's check says "would", a count kept as the work goes says "has taken"
async function refused(build, limits, pattern) {
  const e = await rejectsWith('over_limit', () => cookIt(build, limits));
  assert.match(e.message, pattern, e.message);
  return e;
}
// a vanishing budget: an op that counts its work stops at its first count; one that does not cooks on
const TINY = { work: 1e-6 };
// a tenth of every budget: real settings use less than that
const TENTH = { work: 0.1 };
// in a child with a time limit and a small heap (before the fixes these ran on for minutes or hours): the error's code and
// message and how long it took, or 'stopped'
const cookChild = (build, { timeout = 20000, heap = 512, limits = null } = {}) => {
  const t = performance.now();
  const r = spawnSync(process.execPath, [`--max-old-space-size=${heap}`, '--input-type=module', '-e', `import { graph, cook } from ${JSON.stringify(INDEX)};
let out = { code: 'cooked' };
try { await cook(graph('big', ${build}), { cacheDir: process.argv[1]${limits ? `, limits: ${JSON.stringify(limits)}` : ''} }); } catch (e) { out = { code: e.code ?? String(e), message: e.message }; }
console.log(JSON.stringify(out));
process.exit(0);`, tempDir()], { encoding: 'utf8', timeout, env: { ...process.env, DAEDALA_NO_GPU: '1' } });
  const ms = performance.now() - t;
  if (r.status !== 0) return { code: `stopped (${r.signal ?? r.status})`, message: r.stderr.slice(-300), ms };
  return { ...JSON.parse(r.stdout.trim().split('\n').pop()), ms };
};
const refusedInChild = (build, pattern, opts = {}) => {
  const r = cookChild(build, opts);
  assert.equal(r.code, 'over_limit', JSON.stringify(r));
  assert.match(r.message, pattern, r.message);
  assert.ok(r.ms < (opts.within ?? 15000), `took ${r.ms} ms`);
};

// ------------------------------------------------------------------ remesh
// n small closed tetrahedra on a grid a metre apart, each a separate piece
const tetrahedra = (g, n) => g.generate('tets', { params: { n }, code: ({ params }) => {
  const P = [], polys = [], side = Math.ceil(Math.cbrt(params.n));
  for (let k = 0; k < params.n; k++) {
    const x = k % side, y = Math.floor(k / side) % side, z = Math.floor(k / side / side), b = P.length / 3;
    P.push(x, y, z, x + 0.3, y, z, x, y + 0.3, z, x, y, z + 0.3);
    polys.push([b, b + 2, b + 1], [b, b + 1, b + 3], [b, b + 3, b + 2], [b + 1, b + 2, b + 3]);
  }
  return { P, polys };
} });
// the positions every Geometry.fromPositions is given while fn runs (what remesh's pieces copied of the input)
async function positionsMade(fn) {
  const made = [], from = Geometry.fromPositions;
  Geometry.fromPositions = P => { made.push(P.length); return from.call(Geometry, P); };
  try { await fn(); } finally { Geometry.fromPositions = from; }
  return made;
}
test("remesh's voxel mode copies only each piece's own points, and none once there are more than 32 pieces", async () => {
  // (1,000 tetrahedra, 12,000 numbers of points: before, every one of the 1,000 pieces was a copy of all of them, twelve
  // million numbers, and all were dropped for being more than 32; 50,000 triangles made that some 90 GB)
  const dir = tempDir(), G = graph(name(), g => { g.remesh('r', tetrahedra(g, 1000), { mode: 'voxel', voxel: 0.1, iterations: 0, smooth: 0, measure: false }); });
  await cook(G, { cacheDir: dir, targets: ['tets'] });
  let out = null;
  const made = await positionsMade(async () => { out = (await cook(G, { cacheDir: dir, targets: ['r'] })).values.get('r'); });
  const copied = made.reduce((t, n) => t + n, 0) - out.pointCount * 3;
  assert.ok(copied <= 12000, `copied ${copied} numbers of the input's points (${made.length} geometries made)`);
  // three pieces: each its own four points (before, each all twelve), and the surface round all three
  const G3 = graph(name(), g => { g.remesh('r', tetrahedra(g, 3), { mode: 'voxel', voxel: 0.05, iterations: 0, smooth: 0, measure: false }); });
  const dir3 = tempDir();
  await cook(G3, { cacheDir: dir3, targets: ['tets'] });
  let three = null;
  const made3 = await positionsMade(async () => { three = (await cook(G3, { cacheDir: dir3, targets: ['r'] })).values.get('r'); });
  assert.deepEqual(made3.slice(0, 3), [12, 12, 12]);
  assert.ok(three.primCount > 100, `${three.primCount} triangles`);
  // the pieces' copies are counted on the node's account: a node that may hold only a little refuses them first
  // (thirty tetrahedra: their 360 numbers of points fit these limits; the input's copies, the pieces' lists and their
  // points do not, as the node may hold four times what its output may)
  const e = await refused(g => { g.remesh('r', tetrahedra(g, 30), { mode: 'voxel', voxel: 0.1, iterations: 0, smooth: 0, measure: false }); }, { values: 800 }, /would hold \d+ values while it cooks \((the pieces'|a piece's)/);
  assert.match(e.message, /remesh 'r'/, e.message);
});

test('remesh counts its passes before they start: a fine edge with many iterations is refused at once', async () => {
  await refused(g => { g.remesh('r', g.box('b', { size: [1, 1, 1] }), { edgeLength: 0.1, measure: false }); }, TINY, /remesh would take .* triangle passes/);
  // (a ball split toward 4 mm edges, some 1.8 million triangles, twenty passes over them: before, an hour; now refused)
  refusedInChild(`g => { g.remesh('r', g.sphere('s', { radius: 1, rows: 64, cols: 64 }), { edgeLength: 0.004, iterations: 20, measure: false }); }`, /remesh would take .* triangle passes \(20 passes over about \d+ triangles\)/);
  // a ball evened out in two passes (some 58,000 triangles), within a tenth of the budget (the largest real use, the growth
  // example's host_even, takes 3.4 million triangle passes: less than a tenth)
  const r = (await cookIt(g => { g.output(g.remesh('even', g.sphere('s', { radius: 1, rows: 120, cols: 240 }), { iterations: 2, measure: false })); }, TENTH)).values.get('even');
  assert.ok(r.primCount > 40000, `${r.primCount} triangles`);
});

// ------------------------------------------------------------------ occlusion
test('occlusion counts its rays and trees before it builds a tree or casts a ray', async () => {
  await refused(g => { g.occlusion('ao', g.sphere('s', { rows: 16, cols: 32 }), { rays: 16 }); }, TINY, /occlusion would take \d+ ray casts \(\d+ points x 16 rays x 1 occluders/);
  // (300,000 points of a ball, 1,024 rays each against itself and a ground: 6e8 casts, minutes on every core; refused at once)
  refusedInChild(`g => { g.occlusion('ao', [g.sphere('s', { radius: 1, rows: 387, cols: 776 }), g.grid('ground', { size: [4, 4], rows: 8, cols: 8 })], { rays: 1024 }); }`, /occlusion would take .* ray casts \(\d+ points x 1024 rays x 2 occluders/, { timeout: 30000 });
  // the sky over a ground among blocks as the bench measures it (2.9 million rays), within a tenth of the budget
  const r = (await cookIt(g => {
    const hf = g.heightfield('ground', { size: [30, 30], dx: 0.1, layers: { height: 'sin(x * 0.7) * cos(z * 0.5) * 1.5' } });
    const blocks = g.copytopoints('blocks', [g.box('b', { size: [1, 3, 1] }), g.scatter('spots', g.grid('area', { size: [26, 26], rows: 10, cols: 10 }), { count: 60, seed: 3 })], { align: 'none' });
    g.output(g.occlusion('ao', [hf, blocks], { rays: 16, distance: 3, step: 1 }));
  }, TENTH)).values.get('ao');
  assert.ok(r.detail.occlusion.rays > 2e6, `${r.detail.occlusion.rays} rays`);
});

test("occlusion holds its ray trees, queries and shared copies on the node's account before it makes them", async () => {
  // (a thousand points under a height field of 90,000 cells: the points and the field fit these limits, the field's ray
  // tree, nine numbers for each of its 180,000 triangles and more, does not)
  const e = await refused(g => {
    const hf = g.heightfield('hills', { size: [300, 300], dx: 1, layers: { height: '5 * sin(x * 0.05) * cos(z * 0.04)' } });
    g.occlusion('ao', [g.scatter('pts', g.grid('area', { size: [200, 200], rows: 4, cols: 4 }), { count: 1000, seed: 2 }), hf], { rays: 8, self: false, heightStep: 1 });
  }, { values: 100000 }, /would allocate [\d.e+]+ values for input 1\.\w+'s ray tree/);
  assert.match(e.message, /occlusion/, e.message);
  // within roomier limits, as before
  const r = (await cookIt(g => {
    const hf = g.heightfield('hills', { size: [300, 300], dx: 1, layers: { height: '5 * sin(x * 0.05) * cos(z * 0.04)' } });
    g.output(g.occlusion('ao', [g.scatter('pts', g.grid('area', { size: [200, 200], rows: 4, cols: 4 }), { count: 1000, seed: 2 }), hf], { rays: 8, self: false, heightStep: 1 }));
  })).values.get('ao');
  assert.equal(r.detail.occlusion.measured, 1000);
});

// ------------------------------------------------------------------ weather
const facade = (g, height, weather) => {
  const fp = g.generate('fp', { code: () => ({ P: [0, 0, 0, 30, 0, 0, 30, 0, 12, 0, 0, 12], polys: [[0, 3, 2, 1]] }) });
  return g.weather('w', g.facade('b', fp, { height, seed: 4, shopfronts: 'none', units: 0 }), { seed: 1, ...weather });
};
test("weather counts its rivulets' steps before the first drop runs", async () => {
  await refused(g => { facade(g, 12, {}); }, TINY, /weather would take .* rivulet steps \(\d+ texels of openings, and at most \d+ steps of drops/);
  // (10,000 drops from every drip point of a 60 m facade at 5 cm texels, running to the foot of the wall: before, hours)
  refusedInChild(`g => { const fp = g.generate('fp', { code: () => ({ P: [0, 0, 0, 30, 0, 0, 30, 0, 12, 0, 0, 12], polys: [[0, 3, 2, 1]] }) }); g.weather('w', g.facade('b', fp, { height: 60, seed: 4, shopfronts: 'none', units: 0 }), { res: 0.05, drops: 10000, reach: 1000, seed: 1 }); }`, /weather would take .* rivulet steps/);
  // Polis's office wall (four bays, five storeys of 3.6 m, 5 cm texels, 60 drops), within a tenth of the budget
  const p = { bw: 3.0, fh: 3.6, x0: 0.03, y0: 0.34, y1: 0.86 };
  const r = (await cookIt(g => {
    const fp = g.generate('fp', { code: () => ({ P: [0, 0, 0, 12, 0, 0, 12, 0, 8, 0, 0, 8], polys: [[0, 3, 2, 1]] }) });
    const b = g.facade('wall', fp, { height: p.fh * 5, floor: p.fh, bay: [p.bw, p.bw], shopfronts: 'none', units: 0, ledge: { every: 0, depth: 0.12, height: 0.16 }, roof: { tanks: 0, plant: 0, hut: 0, mast: 0 }, parapet: [0.7, 0.22], window: { width: 1 - 2 * p.x0, height: p.y1 - p.y0, sill: p.y0 * p.fh, recess: 0.14, frame: 0.05 }, sill: [0.08, 0.06], seed: 2 });
    g.output(g.weather('aged', b, { res: 0.05, drops: 60, reach: 2.4, seed: 3 }));
  }, TENTH)).values.get('aged');
  assert.ok(r.detail.weather.particles > 10000, `${r.detail.weather.particles} particles`);
});

// ------------------------------------------------------------------ lightning
test("lightning counts its leader's steps as they go, each step's candidates too", async () => {
  const ground = g => g.heightfield('spur', { size: [320, 320], dx: 4, layers: { height: '20 * exp(-(x * x) / 2000)' } });
  await refused(g => { g.lightning('bolt', ground(g), { cloudHeight: 400, radius: 40, seed: 1 }); }, TINY, /lightning has taken more than .* site visits/);
  // (a bushy leader at 1 m cells under a cloud 1 km up: every step looks at every candidate, tens of thousands of steps;
  // before, minutes; here at a hundredth of the budget, a second)
  refusedInChild(`g => { g.lightning('bolt', g.heightfield('flat', { size: [100, 100], dx: 1 }), { cloudHeight: 1000, radius: 5, extent: 20, cell: 1, threshold: 0, eta: 0.5, seed: 1 }); }`, /lightning has taken more than .* site visits/, { limits: { work: 0.01 } });
  // the physics scene's storm, 24 bolts round a snag, within a tenth of the budget
  const r = (await cookIt(g => {
    const stand = g.generate('stand', { code: () => ({ P: [0, 20, 0, -60, 20 * Math.exp(-1.8), 30, 50, 20 * Math.exp(-1.25), -40], attribs: { height: [35, 20, 20] } }) });
    g.output(g.lightning('storm', [ground(g), stand], { cloudHeight: 400, radius: 40, count: 24, seed: 1 }));
  }, TENTH)).values.get('storm');
  assert.equal(r.detail.lightning.bolts, 24);
});

// ------------------------------------------------------------------ stone
const stones = (g, n, attribs = {}) => g.generate('at', { params: { n, attribs }, code: ({ params }) => {
  const P = []; for (let i = 0; i < params.n; i++) P.push((i % 20) * 3, 0, Math.floor(i / 20) * 3);
  return { P, attribs: params.attribs };
} });
test("stone counts every stone's work as it is made, all the stones on one count", async () => {
  await refused(g => { g.stone('s', stones(g, 1)); }, TINY, /stone has taken more than .* point passes/);
  // (two hundred 1 m stones in triangles of 6 mm, each fine on its own: before, many minutes; here at a twentieth of the
  // budget, refused after a few)
  refusedInChild(`g => { g.stone('s', g.generate('at', { code: () => { const P = []; for (let i = 0; i < 200; i++) P.push((i % 20) * 3, 0, Math.floor(i / 20) * 3); return { P }; } }), { edge: 0.006 }); }`, /stone has taken more than .* point passes \(200 stones\)/, { limits: { work: 0.05 }, timeout: 40000, within: 30000 });
  // (a mason's 10,000 chips on a block of 1.6 m in 8 mm triangles: each chip looks at every point; before, half a minute)
  refusedInChild(`g => { g.stone('s', g.generate('at', { code: () => ({ P: [0, 0, 0], attribs: { kind: { type: 'f32', data: [5] }, size: { type: 'f32', data: [1.6] }, seed: { type: 'f32', data: [7] } } }) }), { edge: 0.008, dress: [{ seed: 7, dir: [1, 0], face: 0.3, lean: 0.1, chips: 10000 }] }); }`, /stone has taken more than .* point passes \(1 stones\)/, { limits: { work: 0.1 }, timeout: 30000, within: 25000 });
  // Icefall's lab boulder (3.2 m, the largest real stone), within a tenth of the budget
  const r = (await cookIt(g => { g.output(g.stone('boulder', stones(g, 1, { kind: { type: 'f32', data: [0] }, size: { type: 'f32', data: [3.2] }, seed: { type: 'f32', data: [7] } }), {})); }, TENTH)).values.get('boulder');
  assert.ok(r.primCount > 10000, `${r.primCount} triangles`);
});

// ------------------------------------------------------------------ cornice
// Icefall's lab ridge: along z, 50 degrees on both sides, its crest 45 m above a level floor
const ridge = (g, len = 160) => g.fieldwrangle('ridge', g.heightfield('rg', { size: [240, len], dx: 1, layers: { height: 0 } }), { reads: [], writes: ['height'], params: { v: 1 }, code: ({ n, x, z, height, noise }) => { for (let i = 0; i < n; i++) { const cx = 3 * Math.sin(z[i] / 23) + 1.5 * Math.sin(z[i] / 7.1), d = Math.abs(x[i] - cx); height[i] = Math.max(0, 45 - 1.19 * d) + 1.4 * (noise(x[i] / 9, 0, z[i] / 9) - 0.5) + 0.25 * (noise(x[i] / 2.1, 1, z[i] / 2.1) - 0.5); } } });
const LAB = { toward: 0, windSpeed: 17, temperature: -8, overhang: 4.5, minSlope: 38, lee: 12, minLength: 40, spacing: 2, voxel: 0.25, crack: 0.7 };
test("cornice counts its sections' growth and its volume before any section is grown", async () => {
  await refused(g => { g.cornice('c', ridge(g, 60), { ...LAB, minLength: 20, spacing: 10 }); }, TINY, /cornice has taken more than .* cell steps/);
  // (a 30 m overhang in one storm on 2.5 cm cells: each of its 17 million cells looks thousands of cells up and back,
  // twelve times over with the calibration; before, hours)
  const crest = `g.generate('crest', { code: () => ({ P: [0, 45, -10, 0, 45, 10], polys: [[0, 1]], closed: false }) })`;
  const field = `g.heightfield('rg', { size: [120, 40], dx: 1, layers: { height: '45 - 1.19 * abs(x)' } })`;
  refusedInChild(`g => { g.cornice('c', [${field}, ${crest}], { toward: 0, overhang: 30, layers: 1, cell: 0.025, voxel: 1, spacing: 20 }); }`, /cornice has taken more than .* cell steps/);
  // (warm snow, 200 C: the hanging lip's creep moves its snow a cell at a time, without end)
  refusedInChild(`g => { g.cornice('c', [${field}, ${crest}], { toward: 0, temperature: 200 }); }`, /cornice has taken more than .* cell steps/);
  // Icefall's lab cornice on its ridge, within a tenth of the budget
  const r = (await cookIt(g => { g.output(g.cornice('lab', ridge(g), LAB)); }, TENTH)).values.get('lab');
  assert.ok(r.detail.cornice.maxOverhang > 3, `${r.detail.cornice.maxOverhang} m`);
});
