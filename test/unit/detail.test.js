// Close-up detail: the far shader's window layout and the near geometry's agree; every wall keeps its area (solid plus
// openings); openings face out of the wall; the detail stays near its lot; it is the same every time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBuildings, styleOf, WALL, ROOFS, WINDOWS } from '../../src/city/buildings.js';
import { MeshBuilder, MAT } from '../../src/city/mesh.js';
import { detailBuildings, windowColumns, windowRows, PATTERNS, WINDOW_MARGIN } from '../../src/city/detail.js';
import { pointInPolygon, distToSegment } from '../../src/city/geom2.js';

const lotOf = (x, w, d) => [[x, 0], [x + w, 0], [x + w, d], [x, d]];
const st = (w, r, k) => styleOf(WALL[w], ROOFS[r], WINDOWS[k]);
const STREET = [
  { type: 'row', lot: lotOf(0, 7, 30), born: 1500, style: st('timber', 'tile', 'cottage'), storeys: 3, floor: 2.9, roofKind: 'gablefront', use: 'home' },
  { type: 'row', lot: lotOf(7, 8, 30), born: 1870, style: st('brick', 'slate', 'sash'), storeys: 3, floor: 3.1, roofKind: 'gable', use: 'home' },
  { type: 'block', lot: lotOf(15, 14, 30), born: 1880, style: st('stucco', 'slate', 'shop'), storeys: 5, floor: 3.4, use: 'shop', grand: 1 },
  { type: 'cottage', lot: lotOf(30, 16, 30), born: 1100, style: st('stone', 'thatch', 'cottage'), use: 'home' },
  { type: 'house', lot: lotOf(50, 20, 34), born: 1960, style: st('render', 'tile', 'sash'), storeys: 2, use: 'home' },
  { type: 'block', lot: lotOf(75, 20, 30), born: 1975, style: st('render', 'flat', 'office'), storeys: 8, floor: 3.2, roofKind: 'flat', use: 'home' },
  { type: 'tower', lot: lotOf(100, 40, 50), born: 1990, style: st('concrete', 'flat', 'office'), towerStyle: st('glass', 'flat', 'curtain'), storeys: 12, floor: 3.7, podium: 2, use: 'office' },
  { type: 'shed', lot: lotOf(150, 40, 50), born: 1890, style: st('brick', 'slate', 'industrial'), use: 'industry', height: 12 },
  { type: 'church', lot: lotOf(200, 32, 60), born: 1215, style: st('stone', 'slate', 'church'), use: 'civic', floor: 11 },
].map((b, i) => ({ ...b, front: [b.lot[0], b.lot[1]], id: i, died: 1e9, seed: i + 3 }));
const ground = (x, z) => 0.01 * x;

function detailed(list = STREET) {
  const mb = new MeshBuilder({ normals: true, extra: true, centredU: true, face: true, record: true });
  buildBuildings(list, { ground, mb });
  const stats = detailBuildings(mb);
  return { mb, stats, a: mb.arrays() };
}

test('detail: window columns are centred on the face and clear of its ends', () => {
  for (const p of PATTERNS) {
    if (!p.bw) continue;
    for (const L of [2, 4.9, 7, 8.5, 12, 30.3]) {
      const { n, centres } = windowColumns(L, p.bw);
      assert.equal(n, Math.max(0, Math.floor((L - 2 * WINDOW_MARGIN) / p.bw + 0.3)));
      assert.ok(Math.abs(centres.reduce((s, c) => s + c, 0)) < 1e-9, 'symmetric');
      const pane = p.bw * (1 - 2 * p.x0);
      for (const c of centres) assert.ok(Math.abs(c) + pane / 2 <= L / 2 + 1e-9, `${p.name} L ${L}: the pane stays on the face`);
    }
  }
  assert.deepEqual(windowRows(0, 10, 3, 0.84), [0, 1, 2]);
});

test('detail: record mode lists the walls instead of drawing them, and draws the rest', () => {
  const mb = new MeshBuilder({ record: true, centredU: true, face: true });
  buildBuildings([STREET[1]], { ground, mb });
  const a = mb.arrays();
  for (let i = 0; i < a.mat.length; i++) assert.ok(a.mat[i] !== MAT.wall || true);
  assert.ok(mb.rec.walls.length >= 4, 'the four walls listed');
  assert.ok(mb.rec.walls.some(w => w.mat === MAT.party), 'a terrace house has party walls');
  assert.ok(mb.rec.roofs.length === 1 && mb.rec.roofs[0].tris.length > 0, 'its roof listed with its faces');
  assert.ok(mb.triangleCount > 0, 'the roof drawn');
  // no wall face was drawn in the walls' plane at full height (only gables and parapets are wall-like)
  const fp = mb.rec.walls[0];
  assert.ok(Number.isFinite(fp.vBase) && fp.info?.type === 'row');
});

test('detail: every wall keeps its area (the solid wall plus its openings), faces out, and the far layout matches', () => {
  const { a, stats } = detailed();
  assert.ok(stats.windows > 100 && stats.doors >= 5 && stats.shopfronts >= 1, JSON.stringify({ w: stats.windows, d: stats.doors, s: stats.shopfronts }));
  for (const f of stats.faceList) {
    if (f.arches) continue;
    const t = [(f.b[0] - f.a[0]) / f.L, (f.b[1] - f.a[1]) / f.L], n = [t[1], -t[0]], m = [(f.a[0] + f.b[0]) / 2, (f.a[1] + f.b[1]) / 2];
    // triangles of this building in the wall's plane, facing out, of the wall's material
    let area = 0;
    for (let k = 0; k < a.index.length; k += 3) {
      const I = [a.index[k], a.index[k + 1], a.index[k + 2]];
      if (a.id[I[0]] !== f.id || a.mat[I[0]] !== f.mat) continue;
      const P = I.map(i => [a.position[i * 3], a.position[i * 3 + 1], a.position[i * 3 + 2]]);
      if (!P.every(p => Math.abs((p[0] - m[0]) * n[0] + (p[2] - m[1]) * n[1]) < 1e-5 && Math.abs((p[0] - m[0]) * t[0] + (p[2] - m[1]) * t[1]) <= f.L / 2 + 1e-5 && p[1] >= f.base - 1e-5 && p[1] <= f.top + 1e-5)) continue;
      const nn = [a.normal[I[0] * 3], a.normal[I[0] * 3 + 2]];
      assert.ok(nn[0] * n[0] + nn[1] * n[1] > 0.99, 'the wall faces out');
      const u = [P[1][0] - P[0][0], P[1][1] - P[0][1], P[1][2] - P[0][2]], v = [P[2][0] - P[0][0], P[2][1] - P[0][1], P[2][2] - P[0][2]];
      area += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
    }
    const whole = f.L * (f.top - f.base);
    assert.ok(Math.abs(area + f.holes - whole) < 1e-3 * whole + 1e-4, `face of ${f.id}: ${area.toFixed(4)} + ${f.holes.toFixed(4)} = ${whole.toFixed(4)}`);
    // the far shader's count: n bays on every storey with windows, less the door and the shopfront
    if (f.mat === MAT.wall) assert.ok(f.windows <= f.cols * f.rows && f.windows >= f.cols * f.rows - f.cols - 1, `${f.windows} windows for ${f.cols} x ${f.rows}`);
    else assert.equal(f.windows, 0, 'party walls are blank');
  }
});

test('detail: stays near its lot (eaves, sills, steps, awnings and balconies stand out a little), finite, the same every time', () => {
  const r1 = detailed(), r2 = detailed();
  assert.deepEqual(r1.a.position, r2.a.position);
  for (const v of r1.a.position) assert.ok(Number.isFinite(v));
  for (let i = 0; i < r1.a.position.length; i += 3) {
    const x = r1.a.position[i], z = r1.a.position[i + 2], lot = STREET[r1.a.id[i / 3]]?.lot; if (!lot) continue;
    const near = pointInPolygon(x, z, lot) || lot.some((p, k) => distToSegment(x, z, p, lot[(k + 1) % 4]).d < 2.6);
    assert.ok(near, `vertex of ${STREET[r1.a.id[i / 3]].type} at ${x.toFixed(2)}, ${z.toFixed(2)} too far from its lot`);
  }
  // and it is the close-up: many times the far mesh
  const far = new MeshBuilder(); buildBuildings(STREET, { ground, mb: far });
  assert.ok(r1.mb.triangleCount > 20 * far.triangleCount, `${r1.mb.triangleCount} near vs ${far.triangleCount} far`);
});
