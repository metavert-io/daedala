// export: geometry to .glb, read back with load (and its JSON checked for curves, points and height fields).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { graph, cook } from '../../src/index.js';
import { tempDir, workInTemp } from './helpers.js';

// (graphs built in code export and load files in temporary folders: from the folder holding them, project/outdir.js)
workInTemp();

const gltfJson = file => { const b = readFileSync(file), n = b.readUInt32LE(12); return JSON.parse(b.subarray(20, 20 + n).toString('utf8')); };

test('export: a box written and loaded back is the same box; Cd goes out as vertex colour', async () => {
  const dir = tempDir(), file = join(dir, 'box.glb');
  const { values } = await cook(graph('t', g => {
    const box = g.wrangle('red', g.box('box', { size: [2, 1, 3] }), { reads: ['P'], writes: { Cd: 'f32x3', foam: 'f32' }, code: ({ n, Cd, foam }) => { for (let i = 0; i < n; i++) { Cd.set([1, 0, 0], i * 3); foam[i] = i; } } });
    const out = g.export('out', box, { file });
    g.load('back', { file });
  }), { cacheDir: tempDir() });
  const back = values.get('back'), box = values.get('red');
  let tris = 0; for (let p = 0; p < box.primCount; p++) tris += box.primStart[p + 1] - box.primStart[p] - 2;
  assert.equal(back.primCount, tris);
  const bb = g => { const P = g.P, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < g.pointCount; i++) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], P[i * 3 + c]); hi[c] = Math.max(hi[c], P[i * 3 + c]); } return [...lo, ...hi]; };
  assert.deepEqual(bb(back), bb(box));
  const json = gltfJson(file), attrs = Object.keys(json.meshes[0].primitives[0].attributes);
  assert.ok(attrs.includes('COLOR_0') && attrs.includes('_FOAM'), attrs.join(', '));
  assert.equal(values.get('out').detail.export.primitives[0].mode, 'triangles');
});

test('export: curves as lines, loose points as points, a height field as a terrain mesh with its layers', async () => {
  const dir = tempDir(), a = join(dir, 'mixed.glb'), b = join(dir, 'terrain.glb');
  await cook(graph('t', g => {
    g.export('mixed', g.merge('both', [g.line('l', { points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]] }), g.points('p', { positions: [[5, 5, 5], [6, 6, 6]] })]), { file: a });
    const hf = g.heightfield('hf', { size: [4, 4], dx: 1, layers: { height: 'x', water: '0.5' } });
    g.export('terrain', hf, { file: b });
  }), { cacheDir: tempDir() });
  const m = gltfJson(a).meshes.map(x => x.primitives[0].mode).sort();
  assert.deepEqual(m, [0, 1], 'points and lines');
  const t = gltfJson(b), pr = t.meshes[0].primitives[0];
  assert.ok(pr.attributes._WATER !== undefined);
  assert.equal(t.accessors[pr.indices].count, 3 * 2 * 3 * 3, 'a 4 x 4 grid of cell centres: 3 x 3 squares, 2 triangles each');
});

test('export then load keeps custom attributes (foam goes out as _FOAM and comes back as foam)', async () => {
  const dir = tempDir(), file = join(dir, 'foam.glb');
  const { values } = await cook(graph('t', g => {
    const box = g.wrangle('tagged', g.box('box', { size: [1, 1, 1] }), { reads: ['P'], writes: { foam: 'f32', flow: 'f32x2' }, code: ({ n, P, foam, flow }) => { for (let i = 0; i < n; i++) { foam[i] = P[i * 3 + 1] + 0.5; flow[i * 2] = i; flow[i * 2 + 1] = -i; } } });
    g.export('out', box, { file });
    g.load('back', { file });
  }), { cacheDir: tempDir() });
  const b = values.get('back'), foam = b.points.data('foam'), P = b.P;
  for (let i = 0; i < b.pointCount; i++) assert.ok(Math.abs(foam[i] - (P[i * 3 + 1] + 0.5)) < 1e-6);
  assert.equal(b.points.get('flow').size, 2);
});
