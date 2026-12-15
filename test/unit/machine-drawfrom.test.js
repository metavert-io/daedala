// A machine's bodies drawn from a real loaded model: a .glb written by export (parts, materials, an empty with extras, a
// node with a pivot), read back by load (material names, empties, split corners kept on weld), turned into draw pieces by
// daedala/pieces, and run with collideAsDrawn, so the hammer falls onto the anvil as both are drawn. Also: geoToDrawPieces'
// grouping (mat, else part, else one piece), emptiesOf, the package's exports, and the op's counted memory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { graph, cook, Geometry } from '../../src/index.js';
import { geoToDrawPieces, emptiesOf } from '../../src/geo/pieces.js';
import { rejectsWith, tempDir, workInTemp } from './helpers.js';

workInTemp();

// an anvil block (iron) and a hammer above it: a steel head and an oak grip, one part with two materials; an empty at the
// hammer's head (its pivot) with a custom property, and a loose 'spot' empty on the anvil
const anvilAndHammer = () => {
  const P = [], N = [], polys = [], part = [], mat = [], names = [], owner = [];
  // (each face its own four points with its own normal, as an exporter writes a box with hard edges)
  const box = (x0, y0, z0, x1, y1, z1, name, m) => {
    const c = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
    const faces = [[[0, 3, 2, 1], [0, 0, -1]], [[4, 5, 6, 7], [0, 0, 1]], [[0, 1, 5, 4], [0, -1, 0]], [[2, 3, 7, 6], [0, 1, 0]], [[1, 2, 6, 5], [1, 0, 0]], [[0, 4, 7, 3], [-1, 0, 0]]];
    for (const [q, n] of faces) {
      const b = P.length / 3;
      for (const i of q) { P.push(...c[i]); N.push(...n); names.push(''); owner.push(''); }
      polys.push([b, b + 1, b + 2, b + 3]); part.push(name); mat.push(m);
    }
  };
  box(-0.2, 0, -0.1, 0.2, 0.2, 0.1, 'anvil', 'iron');
  box(-0.06, 0.5, -0.04, 0.06, 0.58, 0.04, 'hammer', 'steel');
  box(-0.015, 0.58, -0.015, 0.015, 0.7, 0.015, 'hammer', 'oak');
  P.push(0, 0.54, 0); N.push(0, 1, 0); names.push('head_pivot'); owner.push('hammer');
  P.push(0.1, 0.2, 0); N.push(0, 1, 0); names.push('spot'); owner.push('anvil');
  return { P, polys, attribs: { N: { type: 'f32x3', data: N }, name: { type: 'str', data: names }, part: { type: 'str', data: owner } }, primAttribs: { part: { type: 'str', data: part }, mat: { type: 'str', data: mat } } };
};

async function writeModel() {
  const dir = tempDir(), file = join(dir, 'anvil.glb');
  await cook(graph('make', g => {
    const m = g.generate('model', { code: anvilAndHammer });
    g.export('out', m, { file, parts: 'part', material: 'mat', empties: 'name', nodes: { hammer: { translation: [0, 0.54, 0] }, head_pivot: { extras: { role: 'pivot', mass: 1.2 } } } });
  }), { cacheDir: tempDir() });
  return file;
}

test('load keeps a glTF model\'s material names, its empties (with extras) and, welded, its corners\' own normals', async () => {
  const file = await writeModel();
  const { values } = await cook(graph('t', g => { g.load('raw', { file }); g.load('welded', { file, weld: true }); }), { cacheDir: tempDir() });
  const raw = values.get('raw'), welded = values.get('welded');
  assert.deepEqual([...raw.detail.load.materials].sort(), ['iron', 'oak', 'steel']);
  assert.deepEqual([...new Set(raw.prims.data('mat'))].sort(), ['iron', 'oak', 'steel']);
  // each triangle's material is the one its polygon had: the anvil's are iron, and below y 0.3 there is nothing else
  const tri = raw.prims.data('mat'), part = raw.prims.data('part'), anvilPart = raw.detail.load.parts.findIndex(p => p.name === 'anvil');
  for (let p = 0; p < raw.primCount; p++) assert.equal(tri[p] === 'iron', part[p] === anvilPart, `prim ${p}`);
  // the empties, where they are in the world (the pivot under the hammer's node), with the extras the file gave
  const E = emptiesOf(raw);
  assert.ok(E.head_pivot && E.spot, Object.keys(E).join(','));
  assert.ok(E.head_pivot.position.every((v, c) => Math.abs(v - [0, 0.54, 0][c]) < 1e-5), JSON.stringify(E.head_pivot.position));
  assert.ok(E.spot.position.every((v, c) => Math.abs(v - [0.1, 0.2, 0][c]) < 1e-5), JSON.stringify(E.spot.position));
  assert.deepEqual(E.head_pivot.extras, { role: 'pivot', mass: 1.2 });
  assert.ok(Math.abs(Math.hypot(...E.head_pivot.quat) - 1) < 1e-6);
  E.head_pivot.position[0] = 99;
  assert.notEqual(emptiesOf(raw).head_pivot.position[0], 99, 'emptiesOf gives copies');
  // welded: the box's corners merged, the faces' own normals kept on the corners (a cube shades flat, not smoothed)
  assert.ok(welded.pointCount < raw.pointCount);
  assert.ok(welded.verts.has('N'), 'the corners whose normals differ keep their own');
  assert.ok(welded.prims.has('mat') && welded.prims.data('mat').length === welded.primCount);
  const vN = welded.verts.data('N');
  for (let v = 0; v < welded.vertCount; v++) assert.ok([0, 1, 2].some(c => Math.abs(Math.abs(vN[v * 3 + c]) - 1) < 1e-5), `corner ${v}: an axis normal`);
});

test('geoToDrawPieces groups by mat, else part, else one piece; only, frame and uvs', () => {
  // two quads, prim part 0 and 1, no mat: grouped by part (the documented fallback), not one piece
  const g = Geometry.fromPositions(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 2, 0, 0, 3, 0, 0, 3, 1, 0, 2, 1, 0]));
  g.setPolys([[0, 1, 2, 3], [4, 5, 6, 7]]);
  g.prims.add('part', 'i32', 1).data.set([0, 1]);
  g.detail.load = { parts: [{ name: 'left' }, { name: 'right' }] };
  const byPart = geoToDrawPieces(g);
  assert.deepEqual(byPart.map(p => p.name), ['left', 'right']);
  assert.ok(byPart.every(p => p.mesh.indices.length === 6 && p.mesh.vertices.length === 12 && p.collide === 'decompose'));
  // mat when there is one
  g.prims.set('mat', 'str', 1, ['steel', 'steel']);
  assert.deepEqual(geoToDrawPieces(g).map(p => p.look), ['steel']);
  // one piece when neither
  const h = Geometry.fromPositions(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0])); h.setPolys([[0, 1, 2]]);
  assert.equal(geoToDrawPieces(h).length, 1);
  assert.equal(geoToDrawPieces(h)[0].name, undefined);
  // only, and a frame: the right quad in a frame at (2, 0, 0) turned 90 degrees about z
  const s = Math.SQRT1_2, [r] = geoToDrawPieces(g, { by: 'part', only: 'right', frame: { at: [2, 0, 0], quat: [0, 0, s, s] } });
  const V = r.mesh.vertices, pts = []; for (let i = 0; i < V.length; i += 3) pts.push(V.slice(i, i + 3).map(x => Math.round(x * 1e6) / 1e6 + 0));
  assert.deepEqual(pts.map(p => p.join(',')).sort(), ['0,-1,0', '0,0,0', '1,-1,0', '1,0,0'].sort());
  // a vertex uv split at a seam: one point a corner where they differ
  const k = Geometry.fromPositions(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]));
  k.setPolys([[0, 1, 2], [0, 2, 3]]);
  k.verts.set('uv', 'f32', 2, new Float32Array([0, 0, 1, 0, 1, 1, 0.5, 0, 1, 1, 0, 1]));
  const [one] = geoToDrawPieces(k);
  assert.equal(one.mesh.vertices.length / 3, 5, 'point 0 is two corners with two uvs');
  assert.equal(one.mesh.uvs.length, 10);
});

test('the package exports geoToDrawPieces and emptiesOf, from its entry and from daedala/pieces', async () => {
  const root = await import('daedala'), sub = await import('daedala/pieces');
  assert.equal(root.geoToDrawPieces, sub.geoToDrawPieces);
  assert.equal(root.emptiesOf, sub.emptiesOf);
  const pkg = JSON.parse((await import('node:fs')).readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8'));
  assert.deepEqual(pkg.exports['./pieces'], { types: './types/modules.d.ts', default: './src/geo/pieces.js' });
});

// a machine whose anvil and hammer are drawn from the model: the anvil fixed, the hammer placed by its empty and dropped
const dropOnto = (file, { by = 'part', seconds = 1.2 } = {}) => graph('drop', g => {
  const none = g.points('none', { positions: [] }), model = g.load('model', { file, weld: true });
  g.machine('run', [none, none, model], {
    seconds, collideAsDrawn: true, audit: { limit: 0.003 },
    bodies: [
      { name: 'anvil', kind: 'fixed', material: 'iron', drawFrom: { input: 2, by, only: by === 'part' ? 'anvil' : 'iron' } },
      { name: 'hammer', material: 'steel', drawFrom: { input: 2, by, only: by === 'part' ? 'hammer' : ['steel', 'oak'], pivot: 'head_pivot' } },
    ],
  });
});

test('machine drawFrom: bodies drawn from a loaded model collide as drawn (the hammer lands on the anvil)', async () => {
  const file = await writeModel();
  const { values } = await cook(dropOnto(file), { cacheDir: tempDir() });
  const run = values.get('run'), names = run.points.data('name'), at = n => { const i = names.indexOf(n); return [run.P[i * 3], run.P[i * 3 + 1], run.P[i * 3 + 2]]; };
  // the hammer's origin is its pivot, 0.04 above the head's underside: it rests with the head on the anvil's top (y 0.2)
  const h = at('hammer');
  assert.ok(h[1] > 0.2 + 0.04 - 0.01 && h[1] < 0.2 + 0.04 + 0.01, `the hammer rests on the anvil: y ${h[1]}`);
  assert.ok(Math.abs(h[0]) < 0.05 && Math.abs(h[2]) < 0.05, `and stays over it: ${h}`);
  const a = at('anvil');
  assert.ok(Math.abs(a[1]) < 1e-6, 'the fixed anvil stays where the model has it (its frame at the origin)');
  const M = run.detail.machine;
  assert.ok(M.penetration, 'the audit ran');
  assert.ok(M.penetration.ok, JSON.stringify(M.penetration.worst));
  // by material: the hammer from its two materials' pieces, the same landing
  const { values: v2 } = await cook(dropOnto(file, { by: 'mat' }), { cacheDir: tempDir() });
  const r2 = v2.get('run'), i2 = r2.points.data('name').indexOf('hammer');
  assert.ok(Math.abs(r2.P[i2 * 3 + 1] - h[1]) < 0.01, `${r2.P[i2 * 3 + 1]} vs ${h[1]}`);
});

test('machine drawFrom: mistakes are loud, and what it makes is counted on the node\'s account first', async () => {
  const file = await writeModel();
  const none = g => g.points('none', { positions: [] });
  // no such input, no such empty, nothing in only, both piecesFrom and drawFrom
  await rejectsWith('missing_input', () => cook(graph('a', g => { g.machine('run', [none(g)], { seconds: 0.1, collideAsDrawn: true, bodies: [{ name: 'b', drawFrom: 3 }] }); }), { cacheDir: tempDir() }));
  const model = g => g.load('model', { file });
  await rejectsWith('bad_machine', () => cook(graph('b', g => { { const n = none(g); g.machine('run', [n, n, model(g)], { seconds: 0.1, collideAsDrawn: true, bodies: [{ name: 'b', drawFrom: { input: 2, pivot: 'nowhere' } }] }); } }), { cacheDir: tempDir() }));
  await rejectsWith('bad_machine', () => cook(graph('c', g => { { const n = none(g); g.machine('run', [n, n, model(g)], { seconds: 0.1, collideAsDrawn: true, bodies: [{ name: 'b', drawFrom: { input: 2, by: 'part', only: 'teapot' } }] }); } }), { cacheDir: tempDir() }));
  await rejectsWith('setting_range', () => cook(graph('d', g => { { const n = none(g); g.machine('run', [n, n, model(g)], { seconds: 0.1, bodies: [{ name: 'b', piecesFrom: 0, drawFrom: 2 }] }); } }), { cacheDir: tempDir() }));
  await rejectsWith('setting_value', () => cook(graph('e', g => { g.machine('run', [none(g)], { seconds: 0.1, bodies: [{ name: 'b', drawFrom: { input: 99 } }] }); }), { cacheDir: tempDir() }));
  // the draw pieces' lists are counted before they are made: an account too small for them refuses, naming them
  const e = await rejectsWith('over_limit', () => cook(graph('f', g => { { const n = none(g); g.machine('run', [n, n, model(g)], { seconds: 0.1, collideAsDrawn: true, bodies: [{ name: 'hammer', drawFrom: { input: 2, by: 'part', only: 'hammer' } }] }); } }), { cacheDir: tempDir(), limits: { values: 4000 } }));
  assert.match(e.message, /draw pieces of input 2/);
});
