// Buildings: every typology stays inside its lot, stands on the ground, and its roof covers it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBuildings, TYPOLOGIES, addRoof } from '../../src/city/buildings.js';
import { MeshBuilder, MAT } from '../../src/city/mesh.js';
import { pointInPolygon, distToSegment } from '../../src/city/geom2.js';

const lotOf = (x, w, d) => [[x, -6], [x + w, -6], [x + w, -6 - d], [x, -6 - d]];
const SIZES = { cottage: [16, 32], row: [7, 32], block: [9, 30], tower: [34, 46], house: [20, 34], shed: [40, 50], church: [32, 60], market: [50, 34], station: [70, 110],
  mill: [100, 50], warehouse: [40, 36], works: [70, 90], brickworks: [80, 60], gasholder: [130, 60], headframe: [50, 60], enginehouse: [20, 24], watermill: [24, 22], sawmill: [44, 34],
  shipyard: [110, 120], bigbox: [140, 120], mall: [230, 170], deptstore: [40, 30], covered: [70, 44], theatre: [40, 52], ropewalk: [220, 16], tannery: [34, 24], brewery: [50, 50] };

test('buildings: every typology fits its lot (with eaves), stands on the ground and reaches up', () => {
  const ground = (x, z) => 0.02 * x + 0.01 * z;   // a gentle slope
  for (const [type, [w, d]] of Object.entries(SIZES)) {
    const lot = lotOf(0, w, d), { mb, footprints } = buildBuildings([{ type, lot, front: [[0, -6], [w, -6]], seed: 5 }], { ground });
    assert.ok(footprints.length >= 1, `${type}: built`);
    for (const f of footprints) for (const p of f.poly) assert.ok(pointInPolygon(p[0], p[1], lot) || lot.some((a, i) => distToSegment(p[0], p[1], a, lot[(i + 1) % 4]).d < 1e-6), `${type}: footprint inside the lot`);
    const m = mb.arrays(); let ymin = Infinity, ymax = -Infinity, out = 0;
    for (let i = 0; i < m.position.length; i += 3) {
      const x = m.position[i], y = m.position[i + 1], z = m.position[i + 2]; ymin = Math.min(ymin, y); ymax = Math.max(ymax, y);
      const near = pointInPolygon(x, z, lot) || lot.some((a, k) => distToSegment(x, z, a, lot[(k + 1) % 4]).d < 1.3);
      if (!near) out++;
    }
    assert.equal(out, 0, `${type}: nothing reaches past the lot further than an eave`);
    // the lowest point is below the ground everywhere under the building (no floating corner)
    for (const f of footprints) for (const p of f.poly) assert.ok(f.base <= ground(p[0], p[1]) - 0.5, `${type}: walls go into the ground`);
    assert.ok(ymax - ymin > 4, `${type}: ${ymax - ymin} m tall`);
  }
});

test('roofs: a gable house\'s gable walls stand in its wall planes; a mansard stops at its height; flat roofs have parapets', () => {
  const poly = [[0, 0], [12, 0], [12, 8], [0, 8]];
  const mb = new MeshBuilder(); mb.set(MAT.wall);
  const ridge = addRoof(mb, poly, 6, { kind: 'gable', pitch: 45, overhang: 0.5, axis: [1, 0] });
  assert.ok(Math.abs(ridge - 4) < 1e-9, `ridge ${ridge} above the eaves (half the 8 m span at 45 degrees)`);
  const m = mb.arrays();
  for (let t = 0; t < m.index.length; t += 3) {
    if (m.mat[m.index[t]] !== MAT.wall) continue;
    const xs = [0, 1, 2].map(k => m.position[m.index[t + k] * 3]);
    assert.ok(xs.every(x => Math.abs(x) < 1e-6) || xs.every(x => Math.abs(x - 12) < 1e-6), 'gable triangles lie in the end walls (x = 0 or 12)');
  }
  const mm = new MeshBuilder(); addRoof(mm, poly, 10, { kind: 'mansard', pitch: 70, overhang: 0.2, mansardHeight: 3 });
  const a = mm.arrays(); let top = -Infinity; for (let i = 1; i < a.position.length; i += 3) top = Math.max(top, a.position[i]);
  assert.ok(top <= 13 + 1e-6, `mansard top ${top}`);
  const fl = new MeshBuilder(); addRoof(fl, poly, 20, { kind: 'flat', parapet: 1 });
  const f = fl.arrays(); let ptop = -Infinity; for (let i = 1; i < f.position.length; i += 3) ptop = Math.max(ptop, f.position[i]);
  assert.ok(Math.abs(ptop - 21) < 1e-6);
});

test('ops: buildings on parcels in a graph, footprints for the flood', async () => {
  const { graph, cook } = await import('../../src/index.js');
  const { tempDir } = await import('./helpers.js');
  const { values } = await cook(graph('t', g => {
    const block = g.generate('b', { code: () => ({ P: [0, 0, 0, 0, 0, 60, 90, 0, 60, 90, 0, 0], polys: [[0, 1, 2, 3]] }) });
    const lots = g.parcels('lots', block, { depth: 14, width: [6, 9], seed: 2 });
    g.buildings('town', lots, { type: 'row' });
    g.buildings('fp', lots, { type: 'row', output: 'footprints' });
  }), { cacheDir: tempDir() });
  const t = values.get('town'); assert.ok(t.detail.buildings.buildings > 20); assert.ok(t.points.has('life'));
  const fp = values.get('fp'); assert.equal(fp.primCount, fp.detail.buildings.parts); assert.ok(fp.prims.data('height').every(h => h > 8));
});

test('industry: each works draws itself (no fallback) and marks its chimneys, wheels, sheaves and slips', () => {
  const ground = (x, z) => 0.01 * x;
  const expect = { mill: ['stack'], works: ['stack'], brickworks: ['stack'], headframe: ['stack', 'sheave', 'shaft'], enginehouse: ['stack'], watermill: ['wheel'], warehouse: ['hoist'], brewery: ['stack'], shipyard: ['slip'], sawmill: ['logyard'], tannery: ['pits'] };
  for (const [type, kinds] of Object.entries(expect)) {
    const [w, d] = SIZES[type], lot = lotOf(0, w, d), { marks } = buildBuildings([{ type, lot, front: [[0, -6], [w, -6]], seed: 3, steam: true, born: 1900, water: -1 }], { ground });
    for (const k of kinds) assert.ok(marks.some(m => m.kind === k), `${type}: a ${k}`);
    for (const m of marks) assert.ok(pointInPolygon(m.x, m.z, lot) || lot.some((a, i) => distToSegment(m.x, m.z, a, lot[(i + 1) % 4]).d < 2), `${type}: its ${m.kind} on the lot`);
  }
  // a gasholder's frame stands higher than it is wide is not required, but its frame must be there (steel, many faces)
  const g = buildBuildings([{ type: 'gasholder', lot: lotOf(0, 130, 60), seed: 2 }], { ground }), f = buildBuildings([{ type: 'gasholder', lot: lotOf(0, 130, 60), seed: 2, frameOnly: true }], { ground });
  assert.ok(g.footprints.length === 2 && f.footprints.length === 1, 'two holders, or the one frame');
  assert.ok(g.mb.triangleCount > f.mb.triangleCount, 'the bell is drawn only with the holder working');
});

test('a church on an awkward lot (a wedge, its narrow end on the street) still has a nave, a tower and a spire, never a plain block', () => {
  // the shape of a real one: 2,100 m^2 widening away from an 18 m street front
  const lot = [[0, 0], [18, 0], [33, 22], [42, 62], [-20, 62], [-14, 30]];
  const { footprints } = buildBuildings([{ type: 'church', lot, front: [[0, 0], [18, 0]], seed: 7, floor: 11 }], { ground: () => 0 });
  assert.equal(footprints.length, 2, 'a nave and a tower');
  const area = f => { let s = 0; for (let i = 0; i < f.poly.length; i++) { const p = f.poly[i], q = f.poly[(i + 1) % f.poly.length]; s += p[0] * q[1] - q[0] * p[1]; } return Math.abs(s) / 2; };
  const [nave, tower] = footprints.slice().sort((a, b) => area(b) - area(a));
  assert.ok(area(nave) >= 200, `a nave of ${area(nave).toFixed(0)} m^2`);
  assert.ok(nave.height < 25, `its roof ${nave.height.toFixed(1)} m (not a slab of eleven-metre storeys)`);
  assert.ok(tower.height > nave.height + 10 && tower.height < 70, `the tower and spire ${tower.height.toFixed(1)} m`);
  // the tower stands at the end nearer the street
  const c = f => f.poly.reduce((s, p) => [s[0] + p[0] / f.poly.length, s[1] + p[1] / f.poly.length], [0, 0]);
  assert.ok(c(tower)[1] < c(nave)[1], 'the tower toward the street');
  // a lot too small for a nave: a chapel, still with its bell tower
  const small = buildBuildings([{ type: 'church', lot: [[0, 0], [9, 0], [9, 11], [0, 11]], front: [[0, 0], [9, 0]], seed: 2, floor: 11 }], { ground: () => 0 }).footprints;
  assert.equal(small.length, 2, 'a chapel and its tower');
  assert.ok(Math.max(...small.map(f => f.height)) < 30, 'a small one');
});
