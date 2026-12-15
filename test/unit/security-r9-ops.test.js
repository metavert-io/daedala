// Security round 9: ops whose nested settings, prim attributes or inputs could still make them loop without end or allocate
// before checking. Each test here failed before its fix (but the last of each group, which shows real settings work as
// before).
//
//   - nested settings are held to a shape when the graph is built: the machine's cloths, liquids and sands (a pin every 0
//     points, a sheet of a million cells, a settle of years, a fill far larger than its region), the liquid's sea and
//     whitewater, glacier's erosion and the seracs' rubble, pattern's seed spots, facade's window, ledge, shop and roof,
//     moss's capsules, particles' emitters and what they add over a run;
//   - a building's prim attributes are held to the range of the setting they stand in for (roof_tanks, height, floor);
//   - loops are counted before they start or as they go: glacier's time steps, pattern's seed spots, polyps' places along
//     the branches, snowbridge's samples, facade's bays, liquid's fill lattice, moss's capsule picks;
//   - ops check what they are about to make against the node's limits (plannedFits) before they allocate it: grid,
//     sphere, box, line, fill, subdivide, polyps, rockface, snowbridge, cornice, the machine's recorded frames, the particle
//     pool, moss's hair-cap shoots and cushion surface, boids' column slices; copytopoints and merge count the characters
//     of the str attributes they copy, and merge the field layers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { graph, cook } from '../../src/index.js';
import { registry } from '../../src/ops/index.js';
import { validateSettings } from '../../src/graph/graph.js';
import { rejectsWith, tempDir } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
// limits far below the settings' maxima: an op that allocates before it checks says "has" or "holds" after the fact; one
// that checks first says "would make"
const TIGHT = { points: 1000, prims: 1000, vertices: 4000, values: 10000, chars: 10000 };
const built = (op, given) => () => validateSettings(registry.get(op), given, 'n');
const refused = (code, op, given) => assert.throws(built(op, given), e => e.code === code, `${op} ${JSON.stringify(given).slice(0, 100)}`);
const cookTight = build => cook(graph(`t${Math.random().toString(36).slice(2)}`, build), { cacheDir: tempDir(), limits: TIGHT });
async function refusedBeforeMaking(build, what) {
  const e = await rejectsWith('over_limit', () => cookTight(build));
  assert.match(e.message, /would make/, `${what}: ${e.message}`);
}
// in a child with a time limit (before the fix each of these ran without end, or until memory ran out): the error's code
// and message, or 'stopped'
const cookChild = (build, { timeout = 20000, limits = null } = {}) => {
  const r = spawnSync(process.execPath, ['--max-old-space-size=1024', '--input-type=module', '-e', `import { graph, cook } from ${JSON.stringify(INDEX)};
let out = { code: 'cooked' };
try { await cook(graph('loop', ${build}), { cacheDir: process.argv[1]${limits ? `, limits: ${JSON.stringify(limits)}` : ''} }); } catch (e) { out = { code: e.code ?? String(e), message: e.message }; }
console.log(JSON.stringify(out));`, tempDir()], { encoding: 'utf8', timeout, env: { ...process.env, DAEDALA_NO_GPU: '1' } });
  if (r.status !== 0) return { code: `stopped (${r.signal ?? r.status})`, message: r.stderr.slice(-200) };
  return JSON.parse(r.stdout.trim().split('\n').pop());
};

// ------------------------------------------------------------------ machine
const rod = { name: 'rod', kind: 'fixed', at: [0, 0.5, 0], shapes: [{ box: [0.22, 0.005, 0.005] }] };
const sheet = extra => ({ name: 'c', size: [0.4, 0.3], cells: [16, 12], pins: [{ edge: 'top', body: 'rod' }], ...extra });
const region = extra => ({ name: 'w', min: [-0.1, 0, -0.1], max: [0.1, 0.12, 0.1], dx: 0.008, fill: [{ body: 'rod', box: [[-0.05, 0, -0.05], [0.05, 0.04, 0.05]] }], ...extra });

test("the machine's cloths, liquids and sands are held to a shape: a pin every 0 points, a sheet of a million cells, a settle of years", () => {
  refused('setting_value', 'machine', { bodies: [rod], cloths: [sheet({ pins: [{ edge: 'top', body: 'rod', every: 0 }] })] });
  refused('setting_value', 'machine', { bodies: [rod], cloths: [sheet({ cells: [1e6, 1e6] })] });
  refused('setting_value', 'machine', { bodies: [rod], cloths: [sheet({ cells: [12.5, 8] })] });
  refused('setting_value', 'machine', { bodies: [rod], cloths: [sheet({ settle: 1e9 })] });
  refused('setting_value', 'machine', { bodies: [rod], cloths: [sheet({ substeps: 1e9 })] });
  refused('setting_value', 'machine', { bodies: [rod], cloths: [sheet({ pleats: { depth: 0.01, width: 0 } })] });
  refused('setting_value', 'machine', { bodies: [rod], cloths: [sheet({ nonsense: 1 })] });
  // each value within range, together years of cloth: an hour at 1000 frames a second of a 512 x 512 sheet's 1000 substeps
  refused('setting_range', 'machine', { seconds: 3600, fps: 1000, rate: 1000, bodies: [rod], cloths: [sheet({ cells: [512, 512], substeps: 1000 })] });
  refused('setting_value', 'machine', { bodies: [rod], liquids: [region({ particles: 1e12 })] });
  refused('setting_value', 'machine', { bodies: [rod], liquids: [region({ dx: 0 })] });
  refused('setting_value', 'machine', { bodies: [rod], sands: [region({ seconds: 1e16 })] });
  refused('setting_value', 'machine', { bodies: [rod], liquids: Array.from({ length: 17 }, (_, k) => region({ name: `w${k}` })) });
});

test("a machine region's grid and fill are held to what its solver can take, from its settings alone (before a GPU is asked for)", () => {
  // a fill box far larger than the region, at half a cell apart: billions of points made in plain arrays
  refused('setting_range', 'machine', { bodies: [rod], liquids: [region({ fill: [{ body: 'rod', box: [[-50, 0, -50], [50, 10, 50]] }] })] });
  refused('setting_range', 'machine', { bodies: [rod], sands: [region({ fill: [{ body: 'rod', box: [[-50, 0, -50], [50, 10, 50]] }] })] });
  // a grid of a trillion cells
  refused('setting_range', 'machine', { bodies: [rod], liquids: [region({ min: [-100, 0, -100], max: [100, 100, 100], dx: 0.001 })] });
  refused('setting_range', 'machine', { bodies: [rod], sands: [region({ min: [-100, 0, -100], max: [100, 100, 100], dx: 0.001 })] });
});

test("what a machine records every frame is held to the node's limits before it is allocated", async () => {
  const e = await rejectsWith('over_limit', () => cookTight(g => { g.machine('m', [], { seconds: 2, bodies: [rod, { name: 'ball', at: [0, 1, 0], shapes: [{ sphere: 0.05 }] }], cloths: [sheet()] }); }));
  assert.match(e.message, /would make/);
});

test('the machine as scenes give it builds as before, its events.from among it', () => {
  built('machine', { bodies: [rod], events: { hit: 2e-4, gap: 0.04, from: 0.1 },
    cloths: [sheet({ pleats: { depth: 0.01, width: 0.1 }, thickness: 0.0015, couple: 0.3, settle: 1.5, wind: { breeze: [0.05, 0, 0.45], gust: 0.5 } }),
      { name: 'sail', size: [0.1, 0.12], cells: [8, 9], rotate: [0, -90, 0], density: 0.12, bend: 0.02, drag: 0.7, damping: 0.6, substeps: 20, pins: [{ edge: 'top', body: 'rod' }, { points: [[0, 9], [8, 9]], body: 'rod' }], wind: { jet: 'bellows' } },
      { name: 'curtain', size: [0.4, 0.3], cells: [42, 22], pins: [{ near: [0, 0.49, 0], radius: 0.01, body: 'rod' }], wind: [0, 0, 0.1] }],
    liquids: [region({ seconds: 5, cache: { fps: 30 }, walls: ['rod'], keep: [{ body: 'rod', box: [[-0.06, 0, -0.06], [0.06, 0.1, 0.06]] }, { body: 'rod', cyl: { r: [0.03, 0.03], y: [0.001, 0.05] } }],
      jets: [{ at: [0, 0.1, 0], dir: [0, -1, 0.15], radius: 0.0032, head: { volume: 0.000095, area: 0.01, height: 0.1 } }],
      measures: [{ name: 'held', body: 'rod', box: [[-0.03, 0, -0.03], [0.03, 0.05, 0.03]], weigh: true }], standin: [{ load: { body: 'rod', mass: 0.1, over: 2, at: [0, 0.5, 0] } }, { measure: ['held', 0.1, 2] }] })],
    sands: [region({ name: 's', floor: 0, density: 1550, friction: 0.45, cache: { fps: 30 }, measures: [{ name: 'kg', body: 'rod', box: [[-0.05, 0, -0.05], [0.05, 0.05, 0.05]] }] })] })();
});

// ------------------------------------------------------------------ liquid
test("the liquid's sea and whitewater are bounded: spinup, search, the whitewater pool and its tries", () => {
  const box = { min: [0, 0, 0], max: [1, 1, 1] }, sea = extra => ({ ...box, sea: { waves: { height: 0.5, period: 4 }, ...extra } });
  refused('setting_type', 'liquid', sea({ spinup: 1e16 }));
  refused('setting_type', 'liquid', sea({ time: 'biggest', search: 1e12 }));
  refused('setting_type', 'liquid', sea({ gauges: Array.from({ length: 1000 }, () => [0, 0]) }));
  refused('setting_value', 'liquid', { ...box, whitewater: true, whitewaterOptions: { count: 1e12 } });
  refused('setting_value', 'liquid', { ...box, whitewater: true, whitewaterOptions: { tries: 1e12 } });
  refused('setting_value', 'liquid', { ...box, whitewater: true, whitewaterOptions: { life: [1, 'x'] } });
  // as the examples give them
  built('liquid', { ...box, sea: { ocean: { wind: 12, fetch: 20000, swell: { height: 1.2, period: 9 }, seed: 4 }, depth: 4, sides: ['x0', 'x1', 'z0', 'z1', 'y0'], time: 'biggest', search: 600, spinup: 3 },
    whitewater: true, whitewaterOptions: { count: 60000, trappedAir: 6, crest: 10, speed: [1.6, 5] } })();
});

test("the liquid's fill from a mesh tests no more lattice sites than the largest grid holds", { timeout: 60000 }, () => {
  // (a grid of 200^3 cells, within the liquid's own limit; the mesh to fill, two small boxes 100 m apart, spans a lattice
  // of 40,000^3 sites)
  // (now refused before anything is made: that grid's particles and layers are past what a node may hold)
  const r = cookChild("g => { g.liquid('l', [g.merge('two', [g.box('a', { size: [0.1, 0.1, 0.1] }), g.box('b', { size: [0.1, 0.1, 0.1], center: [100, 100, 100] })])], { min: [0, 0, 0], max: [1, 1, 1], dx: 0.005 }); }");
  assert.equal(r.code, 'over_limit', JSON.stringify(r));
  // and with a grid that fits, the lattice is laid only inside the box: the 40,000^3 sites of the mesh's bounds are never
  // visited (it finishes in moments; this child has no GPU, so it stops there)
  const t0 = Date.now(), ok = cookChild("g => { g.liquid('l', [g.merge('two', [g.box('a', { size: [0.1, 0.1, 0.1], center: [0.5, 0.5, 0.5] }), g.box('b', { size: [0.1, 0.1, 0.1], center: [100, 100, 100] })])], { min: [0, 0, 0], max: [1, 1, 1], dx: 0.05 }); }");
  assert.ok(['cooked', 'gpu_unavailable'].includes(ok.code), JSON.stringify(ok));
  assert.ok(Date.now() - t0 < 30000, 'the fill visits only the box');
});

// ------------------------------------------------------------------ glacier and seracs
const BED = "g.heightfield('bed', { size: [400, 400], dx: 20, layers: { height: '2300 + 0.11 * z' } })";
test('a glacier refuses more time steps than it may take before the first: deep time at a tiny step', { timeout: 60000 }, () => {
  const r = cookChild(`g => { g.glacier('ice', ${BED}, { ela: 3000, years: 1e7, dtMax: 1e-4 }); }`);
  assert.equal(r.code, 'setting_range', JSON.stringify(r));
  assert.match(r.message, /time steps/);
  // erosion's relax runs in full at every update: counted with them
  const e = cookChild(`g => { g.glacier('ice', ${BED}, { ela: 3000, years: 10, erode: { years: 10000, every: 1, relax: 1e6 } }); }`);
  assert.equal(e.code, 'setting_range', JSON.stringify(e));
});

test("glacier's erosion relax and the seracs' rubble have maximums", () => {
  refused('setting_value', 'glacier', { erode: { years: 1000, every: 100, relax: 1e9 } });
  refused('setting_range', 'seracs', { rubble: 1e12 });
  built('glacier', { ela: 3000, years: 400, dtMax: 0.5, erode: { years: 1.2e5, every: 4000, Kg: 5e-5, l: 1, talus: 48, relax: 30 } })();
  built('seracs', { slope: 24, rubble: 0.5 })();
});

test('a glacier as scenes give it runs as before', { timeout: 120000 }, async () => {
  const { values } = await cook(graph('ice', g => { g.glacier('ice', g.heightfield('bed', { size: [400, 400], dx: 20, layers: { height: '2300 + 0.11 * z' } }), { ela: 3000, years: 400, dtMax: 0.5, erode: { years: 1.2e5, every: 4000, Kg: 5e-5, l: 1, talus: 48, relax: 30 } }); }), { cacheDir: tempDir() });
  assert.ok(values.get('ice').detail.glacier.years > 0);
});

// ------------------------------------------------------------------ pattern
test("pattern's seed spots are bounded: their size, and the cells they visit in all (before the GPU is asked for)", { timeout: 60000 }, () => {
  refused('setting_range', 'pattern', { seedSize: 1e6 });
  const tex = cookChild("g => { g.pattern('p', { seeds: 100000, seedSize: 256, res: 64 }); }");
  assert.equal(tex.code, 'setting_range', JSON.stringify(tex));
  const mesh = cookChild("g => { g.pattern('p', g.sphere('s', { rows: 200, cols: 400 }), { seeds: 100000, seedSize: 3 }); }");
  assert.equal(mesh.code, 'setting_range', JSON.stringify(mesh));
});

// ------------------------------------------------------------------ facade
// one 12 x 9 m footprint (or the points given) with these prim attributes
const footprint = (attrs, P = [0, 0, 0, 12, 0, 0, 12, 0, 9, 0, 0, 9]) => `g.wrangle('tag', g.generate('fp', { code: () => ({ P: ${JSON.stringify(P)}, polys: [[0, 1, 2, 3]] }) }), { over: 'prim', params: { attrs: ${JSON.stringify(attrs)} }, writes: Object.fromEntries(Object.keys(${JSON.stringify(attrs)}).map(k => [k, 'f32'])), code: (a) => { for (let i = 0; i < a.n; i++) for (const [k, v] of Object.entries(a.params.attrs)) a[k][i] = v; } })`;
test("a building's prim attributes are held to the ranges of the settings they stand for: roof clutter, height, storeys", { timeout: 120000 }, () => {
  for (const [attrs, settings] of [[{ roof_tanks: 1e9 }, { seed: 1 }], [{ height: -1e12, floor: -1, lod: 1 }, { shopfronts: 'none' }], [{ floor: 0, lod: 1 }, { shopfronts: 'none' }]]) {
    const r = cookChild(`g => { g.facade('f', ${footprint(attrs)}, ${JSON.stringify(settings)}); }`);
    assert.equal(r.code, 'setting_range', `${JSON.stringify(attrs)}: ${JSON.stringify(r)}`);
  }
  // a wall far longer than any building's, its windows all skipped on a low flat building: its bays are counted
  const r = cookChild(`g => { g.facade('f', ${footprint({ lod: 1, height: 1 }, [0, 0, 0, 1e12, 0, 0, 1e12, 0, 9, 0, 0, 9])}, { shopfronts: 'none' }); }`);
  assert.equal(r.code, 'over_limit', JSON.stringify(r));
});

test("facade's height and its window, ledge, shop and roof numbers have ranges", () => {
  refused('setting_range', 'facade', { height: 1e12 });
  refused('setting_type', 'facade', { window: { height: 2 } });
  refused('setting_type', 'facade', { window: { width: 1e9 } });
  refused('setting_type', 'facade', { ledge: { every: 1e9 } });
  refused('setting_type', 'facade', { shop: { pillar: 1e9 } });
  refused('setting_type', 'facade', { roof: { hut: 5 } });
  built('facade', { height: 30, floor: 3.4, bay: [2.5, 2.5], shopfronts: 'none', units: 0, ledge: { every: 0, depth: 0.12, height: 0.16 }, roof: { tanks: 0, plant: 0, hut: 0, mast: 0 }, parapet: [0.7, 0.22], window: { width: 0.7, height: 0.6, sill: 0.9, recess: 0.14, frame: 0.05 }, sill: [0.08, 0.06] })();
});

test("a building's own attributes within range build as before", async () => {
  const { values } = await cook(graph('fa', g => { g.facade('f', g.wrangle('tag', g.generate('fp', { code: () => ({ P: [0, 0, 0, 12, 0, 0, 12, 0, 9, 0, 0, 9], polys: [[0, 1, 2, 3]] }) }), { over: 'prim', writes: { roof_tanks: 'f32', window_width: 'f32', height: 'f32' }, code: ({ n, roof_tanks, window_width, height }) => { for (let i = 0; i < n; i++) { roof_tanks[i] = 3; window_width[i] = 0.4; height[i] = 30; } } }), { seed: 1 }); }), { cacheDir: tempDir() });
  assert.ok(values.get('f').primCount > 1000);
});

// ------------------------------------------------------------------ polyps
test('polyps count what they make before making it, and the places along the branches they visit', { timeout: 60000 }, async () => {
  await refusedBeforeMaking(g => { g.polyps('p', g.line('l', { points: [[0, 0, 0], [100, 0, 0]] }), { spacing: 1e-3 }); }, 'polyps');
  const r = cookChild("g => { g.polyps('p', g.line('l', { points: [[0, 0, 0], [1e5, 0, 0]] }), { spacing: 1e-4 }); }");
  assert.equal(r.code, 'over_limit', JSON.stringify(r));
});

// ------------------------------------------------------------------ particles
test("particles: at most 256 emitters, what they add over a run bounded, the pool held to the node's limits before the GPU", async () => {
  refused('setting_type', 'particles', { emitters: Array.from({ length: 300 }, () => ({ at: [0, 0, 0], burst: 1 })) });
  refused('setting_range', 'particles', { seconds: 3600, emitters: [{ at: [0, 0, 0], rate: 1e8 }] });
  refused('setting_range', 'particles', { seconds: 3600, emitters: Array.from({ length: 4 }, () => ({ at: [0, 0, 0], rate: 1e7 })) });
  // (the pool, before the GPU is asked for: refused here, where there is none)
  await refusedBeforeMaking(g => { g.particles('p', { count: 65536, emitters: [{ at: [0, 0, 0], burst: 10 }] }); }, 'particles');
  built('particles', { seconds: 2, fps: 30, emitters: [{ at: [0, 100, 0], rate: 150, life: [10, 10] }, { at: [0, 0, 0], burst: 1000 }] })();
});

// ------------------------------------------------------------------ sources, fill, subdivide, rockface
test('grid, sphere, box, line, fill, subdivide and rockface check what they make before making it', { timeout: 120000 }, async () => {
  const cases = {
    grid: g => { g.grid('g', { rows: 200, cols: 200 }); },
    sphere: g => { g.sphere('s', { rows: 100, cols: 200 }); },
    box: g => { g.box('b', { divisions: 64 }); },
    line: g => { g.line('l', { segments: 5000 }); },
    fill: g => { g.fill('f', { shape: 'sphere', radius: 1, spacing: 0.05 }); },
    subdivide: g => { g.subdivide('s', g.grid('g', { rows: 15, cols: 15 }), { levels: 4 }); },
    rockface: g => { g.rockface('r', g.heightfield('h', { size: [400, 400], dx: 4, layers: { height: '0.8 * x' } }), { box: [[-100, -100, -100], [100, 100, 100]], dx: 0.6 }); },
  };
  for (const [op, build] of Object.entries(cases)) await refusedBeforeMaking(build, op);
});

// ------------------------------------------------------------------ snowbridge and cornice
const crevasse = len => `g.generate('crevasses', { code: () => ({ P: [0, 0, 0, ${len}, 0, 0], polys: [[0, 1]], closed: false, attribs: { width: { type: 'f32', data: [1, 1] }, depth: { type: 'f32', data: [25, 25] } } }) })`;
test('snowbridge counts its samples along the crevasses before it makes them', { timeout: 60000 }, () => {
  const r = cookChild(`g => { g.snowbridge('b', ${crevasse(3e7)}, { voxel: 0.03 }); }`);
  assert.equal(r.code, 'over_limit', JSON.stringify(r));
  const t = cookChild(`g => { g.snowbridge('b', ${crevasse(3e5)}, { voxel: 0.03, cover: 0 }); }`, { limits: TIGHT });
  assert.equal(t.code, 'over_limit', JSON.stringify(t));
  assert.match(t.message, /samples along it/, 'refused at the samples, before they are made');
});

test("cornice holds its sections and volumes to the node's limits before it grows a section", { timeout: 60000 }, () => {
  const ridge = "g.heightfield('ridge', { size: [120, 60], dx: 1, layers: { height: 'max(40 - 1.19 * abs(x), 0)' } })", crest = "g.generate('crest', { code: () => ({ P: [0, 40, -1e4, 0, 40, 1e4], polys: [[0, 1]], closed: false }) })";
  for (const [settings, limits] of [[{ spacing: 0.5, voxel: 2 }, { ...TIGHT, values: 1e5 }], [{ spacing: 0.5, cell: 0.02, overhang: 30 }, null]]) {
    const r = cookChild(`g => { g.cornice('c', [${ridge}, ${crest}], ${JSON.stringify(settings)}); }`, { limits });
    assert.equal(r.code, 'over_limit', JSON.stringify(r));
  }
});

// ------------------------------------------------------------------ moss
test("moss: capsules at most a shoot each, hair-cap shoots and a cushion's surface checked before they are laid out", { timeout: 60000 }, async () => {
  refused('setting_range', 'moss', { kind: 'haircap', capsules: 1e7 });
  const e = await rejectsWith('over_limit', () => cook(graph('m1', g => { g.moss('m', { kind: 'haircap', form: 'clump', shoots: 100000 }); }), { cacheDir: tempDir() }));
  assert.match(e.message, /hair-cap shoots/, 'refused before the shoots were laid out');
  const c = await rejectsWith('over_limit', () => cook(graph('m2', g => { g.moss('m', { kind: 'cushion', form: 'patch', width: 10 }); }), { cacheDir: tempDir() }));
  assert.match(c.message, /cushion surface/, 'refused before the surface was made');
  await cook(graph('m3', g => { g.moss('m', { kind: 'haircap', form: 'clump', capsules: 3, tall: 1.05, seed: 102 }); }), { cacheDir: tempDir() });
});

// ------------------------------------------------------------------ boids
test("boids' column slices (one a metre of its height) are held to the node's limits before they are made", async () => {
  const { columnGaps } = await import('../../src/ops/boids.js');
  assert.equal(typeof columnGaps, 'function');
  assert.throws(() => columnGaps([0, 2 ** 32], 0, 2 ** 32), e => e.code === 'over_limit');
  assert.throws(() => columnGaps([0, 50000], 0, 50000, TIGHT), e => e.code === 'over_limit');
  // a column as a flock makes it: as before
  assert.equal(columnGaps([0, 0.5, 1, 2, 3, 10, 10.2, 11], 0, 11), 6);
});

// ------------------------------------------------------------------ copytopoints and merge
test("copytopoints and merge count the characters of the str attributes they copy, and merge the field layers", async () => {
  const targets = g => g.generate('t', { code: () => ({ P: Array.from({ length: 30 }, (_, i) => (i % 3 ? 0 : i)), attribs: { name: { type: 'str', data: Array.from({ length: 10 }, () => 'x'.repeat(5000)) } } }) });
  const limits = { ...TIGHT, points: 1e6, prims: 1e6, vertices: 4e6, values: 1e7, chars: 1e5 };
  const tight = build => cook(graph(`c${Math.random().toString(36).slice(2)}`, build), { cacheDir: tempDir(), limits });
  for (const build of [g => { g.copytopoints('c', [g.grid('s', { rows: 9, cols: 9 }), targets(g)], {}); }, g => { const t = targets(g); g.merge('m', [t, t, t, t, t]); }]) {
    const e = await rejectsWith('over_limit', () => tight(build));
    assert.match(e.message, /would make \d+ chars/, e.message);
  }
  const e = await rejectsWith('over_limit', () => cook(graph('mf', g => { g.merge('m', [g.heightfield('a', { size: [100, 100], dx: 1, name: 'fa' }), g.heightfield('b', { size: [100, 100], dx: 1, name: 'fb' })]); }), { cacheDir: tempDir(), limits: { ...TIGHT, values: 15000 } }));
  assert.match(e.message, /would make/, e.message);
});
