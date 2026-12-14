// Security round 15 (misc): what four ops made before anything counted it, the obstacle grid's ray, the folders made for a
// project's and an op's files, and the hydrology of a large field. Each test here failed before its fix (but the cases that
// show real settings work as before).
//
//   - weather holds the atlas the walls are packed into to the node's limits before it is made: the shelves make it larger
//     than the walls' texels, which were all its plan counted;
//   - streambed holds the 17 layers it adds to the ground's field, fieldwrangle the layers its writes add (and the copies of
//     the layers it reads), and uv the points of its unshared copy, each with every point attribute, before they are made;
//   - solidCells finds the cells inside an obstacle of any height: its ray up reached 1 km, so a cell inside anything
//     taller read as outside;
//   - the folders a check returned for a project's and an op's files (the cook's cache, export's .glb folder, the cache
//     index, the run log, the outputs record, the tracks) are made with makeFolder, each missing folder in its real
//     parent: a link come onto the path since the check is refused, never made through;
//   - hydrology finds a field's lowest cell (no outlet) and its rivers' highest order in loops: spread into Math.min and
//     Math.max, more than about 120,000 cells or rivers overflowed the stack.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { graph, cook } from '../../src/index.js';
import { solidCells } from '../../src/ops/obstacles.js';
import { writeGlb } from '../../src/ops/export.js';
import { DaedalaError } from '../../src/errors.js';
import { codeOf } from './fs-sites.js';
import { rejectsWith, tempDir } from './helpers.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
// limits far below the settings' maxima: an op that makes what it does not count says "has" or "holds" after the fact (the
// cook's output check); one that counts first says "would"
const TIGHT = { points: 1000, prims: 1000, vertices: 4000, values: 10000, chars: 10000 };
const name = () => `t${Math.random().toString(36).slice(2)}`;
const cookIt = (build, limits) => cook(graph(name(), build), { cacheDir: tempDir(), ...(limits ? { limits } : {}) });
async function refusedFirst(build, what, limits = TIGHT) {
  const e = await rejectsWith('over_limit', () => cookIt(build, limits));
  assert.match(e.message, /would/, `${what}: ${e.message}`);
  return e;
}
async function inDir(dir, fn) { const prev = process.cwd(); process.chdir(dir); try { return await fn(); } finally { process.chdir(prev); } }

// ------------------------------------------------------------------ weather
// a mesh as facade gives one, with one wall of the size given: its detail.facade.frames and a point on the wall
const oneWall = (g, L, H) => g.generate('wall', { params: { L, H }, code: ({ params, detail }) => {
  detail.facade = { frames: [{ L: params.L, H: params.H, o: [0, 0, 0], T: [1, 0, 0], N: [0, 0, 1], lod: 0 }] };
  return { P: [0, 0, 0], attribs: { N: { type: 'f32x3', data: [0, 0, 1] }, mat: { type: 'i32', data: [0] }, wall: { type: 'i32', data: [0] } } };
} });

test('weather holds the atlas the walls are packed into to the node\'s limits before it is made, not only the walls\' texels', async () => {
  // (one wall 8 cm wide and 26 m tall at 8 cm a texel: 3 x 327 texels with its border, 9,810 values at 10 a texel, within
  // these limits; packed, it stands on a shelf 64 texels wide: an atlas of 64 x 328, 105,000 values in its five layers)
  const e = await refusedFirst(g => { g.weather('aged', oneWall(g, 0.08, 26), { res: 0.08 }); }, 'weather');
  assert.match(e.message, /atlas of 64 x 328/, e.message);
  // a building as scenes give one (a city's weathering tile: a wall of four bays and five storeys, as facade makes it):
  // the atlas as before, every wall in it
  const { values } = await cookIt(g => {
    const fp = g.generate('fp', { params: { L: 12.8, D: 8 }, code: ({ params }) => ({ P: [0, 0, 0, params.L, 0, 0, params.L, 0, params.D, 0, 0, params.D], polys: [[0, 3, 2, 1]] }) });
    const b = g.facade('wall', fp, { height: 14, floor: 2.8, bay: [3.2, 3.2], shopfronts: 'none', units: 0, ledge: { every: 0, depth: 0.12, height: 0.16 }, roof: { tanks: 0, plant: 0, hut: 0, mast: 0 }, parapet: [0.7, 0.22],
      window: { width: 0.34, height: 0.38, sill: 1.0, recess: 0.14, frame: 0.05 }, sill: [0.08, 0.06], seed: 0 });
    g.weather('aged', b, { res: 0.05, drops: 60, reach: 2.4, seed: 1 });
  });
  const out = values.get('aged'), F = out.fields.get('weather');
  assert.deepEqual(F.dims, out.detail.weather.atlas);
  assert.equal(out.detail.weather.texels, F.dims[0] * F.dims[1]);
  assert.ok(out.detail.weather.walls >= 4 && out.detail.weather.particles > 0, JSON.stringify(out.detail.weather.atlas));
  const wuv2 = out.points.data('wuv2');
  for (let i = 0; i < wuv2.length; i++) assert.ok(wuv2[i] === -1 || (wuv2[i] >= 0 && wuv2[i] <= 1), `wuv2 ${wuv2[i]}`);
});

// ------------------------------------------------------------------ streambed
test("streambed holds the 17 layers it adds to the ground's field to the node's limits before it makes them", async () => {
  // (a ground of 30 x 30 cells, its height layer within these limits; with the bed's 17 layers 18 x 900 = 16,200 values)
  const e = await refusedFirst(g => {
    const ground = g.heightfield('ground', { size: [3, 3], dx: 0.1, layers: { height: 0 } });
    const flow = g.heightfield('flow', { size: [3, 3], dx: 0.15, name: 'flow', layers: { height: 0, water: 0.05, u: 0.2, v: 0 } });
    g.streambed('bed', [ground, flow], {});
  }, 'streambed');
  assert.match(e.message, /18 layers of 30 x 30 cells/, e.message);
  // a bed as the tests and scenes make one: its layers as before
  const { values } = await cookIt(g => {
    const ground = g.heightfield('ground', { size: [2, 0.5], dx: 0.0125, layers: { height: 0 } });
    const flow = g.heightfield('flow', { size: [2.2, 0.6], dx: 0.025, name: 'flow', layers: { height: 0, water: 0.05, u: '0.05 + (x + 1.1) * 0.55', v: 0 } });
    g.streambed('bed', [ground, flow], { gravel: 2000, seed: 3 });
  });
  const bed = values.get('bed'), f = [...bed.fields.values()][0];
  assert.equal(f.layers.size, 18);
  assert.ok(bed.pointCount > 1000, `gravel: ${bed.pointCount}`);
});

// ------------------------------------------------------------------ fieldwrangle
test('fieldwrangle holds the layers its writes add, and its copies of the layers it reads, to the node\'s limits first', async () => {
  // (a field of 30 x 30 cells: twelve more layers make 13 x 900 = 11,700 values)
  const writes = 'abcdefghijkl'.split('');
  const e = await refusedFirst(g => { g.fieldwrangle('w', g.heightfield('f', { size: [3, 3], dx: 0.1, layers: { height: 0 } }), { writes, code: () => {} }); }, 'fieldwrangle writes');
  assert.match(e.message, /13 layers of 30 x 30 cells/, e.message);
  // (the same layer named twenty times in reads: a copy of it for each, 18,000 values; the field itself stays one layer)
  const e2 = await refusedFirst(g => { g.fieldwrangle('w', g.heightfield('f', { size: [3, 3], dx: 0.1, layers: { height: 0 } }), { reads: Array(20).fill('height'), code: () => {} }); }, 'fieldwrangle reads');
  assert.match(e2.message, /copies of the 20 layers it reads/, e2.message);
  // as scenes use it: reads and writes over a field, as before
  const { values } = await cookIt(g => {
    g.fieldwrangle('carve', g.heightfield('f', { size: [8, 8], dx: 0.1, layers: { height: '0.1 * x' } }), { reads: ['height'], writes: ['height', 'wet'], code: ({ n, height, wet }) => { for (let i = 0; i < n; i++) { wet[i] = height[i] < 0 ? 1 : 0; height[i] -= 0.05; } } });
  });
  const f = values.get('carve').fields.get('terrain');
  assert.deepEqual([...f.layers.keys()], ['height', 'wet']);
  assert.ok(Math.abs(f.layer('height')[0] - (0.1 * (-4 + 0.05) - 0.05)) < 1e-6);
});

// ------------------------------------------------------------------ uv
test('uv holds the points of its unshared copy, each with every point attribute, to the node\'s limits before the copy', async () => {
  // (a box of 218 points with 33 values each, within these limits; unwrapped, 294 points of 35: 10,290 values)
  const heavy = g => g.wrangle('w', g.box('b', { size: [1, 1, 1], divisions: 6 }), { reads: ['P'], writes: { heavy: 'f32x16', more: 'f32x14' }, code: ({ n, heavy, more }) => { for (let i = 0; i < n * 16; i++) heavy[i] = i % 7; for (let i = 0; i < n * 14; i++) more[i] = i % 5; } });
  const e = await refusedFirst(g => { g.uv('u', heavy(g), {}); }, 'uv');
  assert.match(e.message, /294 points/, e.message);
  // the same with the node's own limits: the points as before, each attribute carried
  const { values } = await cookIt(g => { g.uv('u', heavy(g), {}); });
  const u = values.get('u');
  assert.equal(u.pointCount, 294);
  assert.deepEqual([...u.points.map.keys()], ['P', 'heavy', 'more', 'uv']);
});

// ------------------------------------------------------------------ solidCells
test('solidCells finds the cells inside an obstacle of any height: the ray up reaches past its top', async () => {
  const box = async (h, y) => (await cookIt(g => { g.box('b', { size: [2, h, 2], center: [0, y, 0] }); })).values.get('b');
  // (a box 3 km tall: every cell of a grid at its foot is inside it)
  const tall = await box(3000, 1500);
  const solid = solidCells(tall, { dims: [4, 3, 4], min: [-0.8, 0, -0.8], dx: 0.4 });
  assert.deepEqual([...solid], Array(48).fill(1), 'inside the tall box');
  // (the same grid above its top, and beside it: outside)
  assert.deepEqual([...solidCells(tall, { dims: [4, 3, 4], min: [-0.8, 3000.5, -0.8], dx: 0.4 })], Array(48).fill(0));
  assert.deepEqual([...solidCells(tall, { dims: [4, 3, 4], min: [5, 0, 5], dx: 0.4 })], Array(48).fill(0));
  // obstacles as scenes give them, within a kilometre: the cells as before (inside the box, 2 x 1 x 2 m, the rest outside)
  const small = await box(1, 0.5), cells = solidCells(small, { dims: [6, 6, 6], min: [-1.3, -0.7, -1.3], dx: 0.4 });
  let inside = 0; for (let k = 0; k < 6; k++) for (let j = 0; j < 6; j++) for (let i = 0; i < 6; i++) {
    const x = -1.3 + (i + 0.5) * 0.4, y = -0.7 + (j + 0.5) * 0.4, z = -1.3 + (k + 0.5) * 0.4, want = Math.abs(x) < 1 && y > 0 && y < 1 && Math.abs(z) < 1 ? 1 : 0;
    assert.equal(cells[i + 6 * (j + 6 * k)], want, `cell ${i} ${j} ${k}`); inside += want;
  }
  assert.equal(inside, 5 * 2 * 5);
});

// ------------------------------------------------------------------ the folders made for a project's and an op's files
const swapForLink = (dir, away) => { renameSync(dir, `${dir}-was`); symlinkSync(away, dir); };

test("the cook's cache folder is made where cook() checked it: a link come onto its path while the nodes cook is refused, nothing made where it leads", async () => {
  const proj = tempDir(), away = tempDir();
  writeFileSync(join(proj, 'daedala.json'), JSON.stringify({ name: 'p' }));
  let swapped = false;
  const err = await inDir(proj, async () => {
    try {
      await cook(graph(name(), g => {
        // (the node's own code swaps the project's .daedala folder for a link out of the project while it cooks)
        g.fieldwrangle('w', g.heightfield('f', { size: [1, 1], dx: 0.5 }), { writes: ['h2'], code: () => { if (!swapped) { mkdirSync(join(proj, '.daedala'), { recursive: true }); swapForLink(join(proj, '.daedala'), away); swapped = true; } } });
      }), { force: true });
      return null;
    } catch (e) { return e; }
  });
  assert.ok(swapped, 'the swap happened');
  assert.equal(existsSync(join(away, 'cache')), false, 'no cache folder made where the link leads');
  assert.ok(err instanceof DaedalaError && err.details?.why === 'moved', `refused: ${err?.code}: ${err?.message}`);
  // a project's cache as it always is: made and filled
  const proj2 = tempDir();
  writeFileSync(join(proj2, 'daedala.json'), JSON.stringify({ name: 'p2' }));
  await inDir(proj2, () => cook(graph(name(), g => { g.box('b', {}); }), { force: true }));
  assert.ok(existsSync(join(proj2, '.daedala', 'cache')));
});

test("export's folder is made where its check put it: a link come onto the path since is refused, nothing made where it leads", () => {
  const top = tempDir(), away = tempDir(), dir = join(top, 'proj');
  mkdirSync(dir);
  // (the real path opWriteFile returned for proj/out/a.glb, the export's folder not there yet; then a link onto its path)
  const file = join(dir, 'out', 'a.glb');
  swapForLink(dir, away);
  const prims = [{ name: 't', mode: 4, attributes: { POSITION: { data: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), size: 3 } } }];
  assert.throws(() => writeGlb(file, prims), e => e.details?.why === 'moved');
  assert.equal(existsSync(join(away, 'out')), false, 'no folder made where the link leads');
  // a folder as it is: made, the file written in it
  const ok = join(tempDir(), 'out', 'deeper', 'b.glb');
  assert.ok(writeGlb(ok, prims) > 0 && existsSync(ok));
});

test('every folder made for a project\'s or an op\'s files goes through makeFolder: no mkdirSync left in their writers', () => {
  for (const f of ['src/graph/cook.js', 'src/ops/export.js', 'src/ops/machine.js', 'src/project/cacheindex.js', 'src/project/log.js', 'src/project/outputs.js', 'src/tracks/writer.js']) {
    const code = codeOf(readFileSync(join(ROOT, f), 'utf8'));
    assert.equal(/\bmkdirSync\b/.test(code), false, `${f} makes a folder with mkdirSync`);
    assert.ok(/\bmakeFolder\(/.test(code), `${f} makes its folder with makeFolder`);
  }
});

// ------------------------------------------------------------------ hydrology of a large field
test('hydrology cooks a field of a million cells with no outlet, and one with hundreds of thousands of rivers (a child process)', () => {
  // (before: Math.min(...height) and Math.max(0, ...orders) overflowed the stack past about 120,000 cells or rivers)
  const script = `import { graph, cook } from ${JSON.stringify(INDEX)};
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const out = {};
for (const [k, layers, settings] of [['closed', { height: '0.01 * x + 0.02 * z + sin(x * 0.1) * cos(z * 0.13)' }, { edges: false }], ['rivers', { height: 'sin(x * 0.37) * 3 + cos(z * 0.53) * 3 + x * 0.001' }, { minQ: 0 }]]) {
  try {
    const r = await cook(graph('h' + k, g => { g.hydrology('w', g.heightfield('f', { size: [1024, 1024], dx: 1, layers }), settings); }), { cacheDir: realpathSync(mkdtempSync(join(tmpdir(), 'daedala-test-'))) });
    const d = r.values.get('w').detail.hydrology;
    out[k] = { rivers: d.rivers, maxOrder: d.maxOrder, lakes: d.lakeCount };
  } catch (e) { out[k] = { code: e.code, message: String(e.message).slice(0, 200) }; }
}
console.log(JSON.stringify(out));`;
  const r = spawnSync(process.execPath, ['--max-old-space-size=1024', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 120000, env: { ...process.env } });
  const out = JSON.parse(r.stdout.trim().split('\n').pop() || '{}');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(out.closed?.rivers, 0, JSON.stringify(out));
  assert.ok(out.closed.lakes > 0, 'the field fills toward its lowest cell');
  assert.ok(out.rivers?.rivers > 200000 && out.rivers.maxOrder >= 2, JSON.stringify(out));
});
