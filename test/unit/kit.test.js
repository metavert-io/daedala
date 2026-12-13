// kit: the modelling kit handed to code ops. Known answers: a lathed cylinder's volume is its polygon prism's exactly, a
// rounded box fills its bounding box and is closed, tubes keep their radius, corner uvs split points but not their normals.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { makeKit, Mesh } from '../../src/geo/kit.js';
import { tempDir } from './helpers.js';

const kit = makeKit(1);
// signed volume of a closed mesh (positive when its faces look outward) and its open edges
function volume(m) { let v = 0; for (const f of m.F) { const a = m.P[f.v[0]]; for (let k = 1; k + 1 < f.v.length; k++) { const b = m.P[f.v[k]], c = m.P[f.v[k + 1]]; v += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6; } } return v; }
// open edges, counting points at the same place as one (shells that meet at a crease share a seam, not points)
function openEdges(m) {
  const e = new Map(), at = new Map(), id = i => { const k = m.P[i].map(v => Math.round(v * 1e7)).join(); if (!at.has(k)) at.set(k, at.size); return at.get(k); };
  for (const f of m.F) for (let k = 0; k < f.v.length; k++) { const a = id(f.v[k]), b = id(f.v[(k + 1) % f.v.length]), key = `${b},${a}`; if (e.has(key)) { e.set(key, e.get(key) - 1); if (!e.get(key)) e.delete(key); } else e.set(`${a},${b}`, (e.get(`${a},${b}`) ?? 0) + 1); }
  return e.size;
}

test('kit lathe: a cylinder profile turned with n sides holds exactly the volume of its n-gon prism, closed and outward', () => {
  const r = 0.3, h = 1.2, n = 48, m = kit.lathe([[0, 0], [r, 0], [r, h], [0, h]], n, { axis: 'z' });
  assert.equal(openEdges(m), 0);
  const want = (n / 2) * Math.sin(2 * Math.PI / n) * r * r * h;
  assert.ok(Math.abs(volume(m) - want) < 1e-9, `${volume(m)} vs ${want}`);
  // made round y, it is the z-up one turned: (x, y, z) -> (x, z, -y)
  const y = kit.lathe([[0, 0], [r, 0], [r, h], [0, h]], n), z = kit.lathe([[0, 0], [r, 0], [r, h], [0, h]], n, { axis: 'z' }).zUp();
  assert.ok(y.P.every((p, i) => p.every((v, c) => Math.abs(v - z.P[i][c]) < 1e-12)));
  assert.ok(Math.abs(y.bbox().max[1] - h) < 1e-12, 'round y: the profile runs up y');
});

test('kit rbox: fills its box exactly, closed, faces outward, and its rounding takes a little volume off the corners and edges', () => {
  const m = kit.rbox(0.4, 0.2, 0.1, { r: 0.02, seg: [3, 2, 1] }), bb = m.bbox();
  assert.deepEqual(bb.min.map(v => +v.toFixed(12)), [-0.2, -0.1, -0.05]); assert.deepEqual(bb.max.map(v => +v.toFixed(12)), [0.2, 0.1, 0.05]);
  assert.equal(openEdges(m), 0);
  // each rounded edge is two chords (at 0, 45 and 90 degrees): it cuts (1 - sin 45) r^2 from the square corner along its length
  const r = 0.02, v = volume(m), full = 0.4 * 0.2 * 0.1, edges = 4 * (1 - Math.SQRT1_2) * r * r * (0.4 + 0.2 + 0.1 - 6 * r);
  assert.ok(v < full - edges && v > full - edges - 8 * r ** 3, `${v}: the box less its faceted edges ${full - edges}, less at most a cube of r at each corner`);
  // an open side leaves a hole of 4 + ... edges
  assert.ok(openEdges(kit.rbox(0.4, 0.2, 0.1, { skip: [[2, 0]] })) > 0);
});

test('kit tube: every ring keeps its radius about the path, through bends', () => {
  const path = [[0, 0, 0], [0, 0, 0.5], [0.3, 0, 0.9], [0.8, 0.2, 1.0]], m = kit.tube(path, 0.05, { sides: 8, caps: false });
  for (let i = 0; i < path.length; i++) for (let j = 0; j < 8; j++) assert.ok(Math.abs(Math.hypot(...m.P[i * 8 + j].map((v, c) => v - path[i][c])) - 0.05) < 1e-12);
  assert.equal(kit.tube(path, [0.05, 0.04, 0.03, 0.02], { sides: 6 }).F.length, 6 * 3 + 12, 'quads along it and a fan at each end');
});

test('kit prism, stone, culm, lashing: closed shells where they should be; a culm\'s uvs run along it in metres', () => {
  const hex = kit.prism(6, [[0, 0], [0.2, 0], [0.2, 0.3], [0, 0.3]], { mids: [0.25, 0.5, 0.75], axis: 'z' });
  assert.equal(openEdges(hex), 0); assert.ok(volume(hex) > 0);
  const st = kit.stone(0.4, 0.3, 0.2, { seed: 3, skip: [] });
  assert.equal(openEdges(st), 0);
  const bb = st.bbox(); assert.ok(bb.max[2] - bb.min[2] > 0.17 && bb.max[0] - bb.min[0] < 0.5, JSON.stringify(bb));
  const c = kit.culm(0.6, 0.03, { nodes: [0.2, 0.4], top: 'node', bottom: 'flat' });
  assert.equal(openEdges(c), 0, 'a node-topped culm with a flat foot is closed');
  const body = c.F.filter(f => f.uv && f.v.every(i => c.P[i][2] > 0.01 && c.P[i][2] < 0.59 && Math.hypot(c.P[i][0], c.P[i][1]) > 0.029));
  assert.ok(body.length > 20 && body.every(f => f.v.every((i, k) => Math.abs(f.uv[k][1] - c.P[i][2]) < 1e-12)), 'v = height along the culm');
  const ridge = Math.max(...c.P.filter(p => Math.abs(p[2] - 0.2) < 1e-9).map(p => Math.hypot(p[0], p[1])));
  assert.ok(Math.abs(ridge - 0.03 * 1.075) < 1e-9, 'the node ring stands proud by the ridge');
  assert.equal(openEdges(kit.lashing(0.03, { turns: 2 })), 2 * 8, 'a lashing is a sleeve, open at both ends');
  // every closed shape looks outward (positive volume): an ellipsoid's volume approaches 4/3 pi abc from below
  const el = kit.ellipsoid([0.1, 0.2, 0.3], [0.03, 0.02, 0.05], { seg: 64, rings: 48 }), ve = volume(el), ideal = 4 / 3 * Math.PI * 0.03 * 0.02 * 0.05;
  assert.equal(openEdges(el), 0); assert.ok(ve > 0.98 * ideal && ve < ideal, `${ve} vs ${ideal}`);
  for (const m of [kit.tube([[0, 0, 0], [0, 0, 1], [0.5, 0, 1.5]], 0.05), kit.culm(0.6, 0.03, { nodes: [0.2], bottom: 'flat' }), kit.stone(0.3, 0.2, 0.1, { skip: [] })]) assert.ok(volume(m) > 0);
});

test('kit build: corner uvs split points, normals stay smooth across the split; mat and part as str prim attributes; tags', () => {
  const m = kit.rbox(1, 1, 1, { r: 0.0001, mat: 'stone' }).part('cube').tag('ao', 0.5, [0]);
  const out = m.build({ defaults: { ao: 1 } });
  const n = out.P.length / 3;
  assert.ok(n > m.count, `box uvs split the corners: ${n} points from ${m.count}`);
  assert.deepEqual([...new Set(out.primAttribs.mat.data)], ['stone']); assert.deepEqual([...new Set(out.primAttribs.part.data)], ['cube']);
  // copies of one point keep one normal: group output points by position, their normals agree
  const byPos = new Map(); for (let i = 0; i < n; i++) { const k = [0, 1, 2].map(c => out.P[i * 3 + c].toFixed(5)).join(); (byPos.get(k) ?? byPos.set(k, []).get(k)).push(i); }
  for (const ids of byPos.values()) for (const i of ids) for (let c = 0; c < 3; c++) assert.ok(Math.abs(out.attribs.N.data[i * 3 + c] - out.attribs.N.data[ids[0] * 3 + c]) < 1e-6);
  const ao = out.attribs.ao.data; assert.ok(ao.includes(0.5) && ao.filter(v => v === 1).length === n - ao.filter(v => v === 0.5).length);
  // a face with its own uvs keeps them
  const q = kit.mesh(); q.grid([[[0, 0, 0], [1, 0, 0]], [[0, 1, 0], [1, 1, 0]]], 'paper', { uv: [[[0, 0], [1, 0]], [[0, 1], [1, 1]]] });
  assert.deepEqual([...q.build().attribs.uv.data], [0, 0, 1, 0, 1, 1, 0, 1]);
});

test('generate takes a kit mesh back: points, polygons, normals, uvs, materials and parts in the geometry', async () => {
  const { values } = await cook(graph('t', g => {
    g.generate('post', { code: ({ kit }) => { const m = kit.lathe([[0, 0], [0.1, 0], [0.1, 1], [0.06, 1.1], [0, 1.15]], 12, { mat: 'granite' }); m.add(kit.rbox(0.3, 0.05, 0.3, { mat: 'wood' }).move(0, 1.2, 0)); return m.part('post'); } });
  }), { cacheDir: tempDir() });
  const g = values.get('post');
  assert.ok(g.points.has('N') && g.points.has('uv'));
  assert.deepEqual([...new Set(g.prims.data('mat'))].sort(), ['granite', 'wood']);
  assert.equal(g.prims.get('part').type, 'str');
  assert.ok(Math.abs(g.P.reduce((m, v, i) => (i % 3 === 1 ? Math.max(m, v) : m), -1) - 1.225) < 1e-6);
});
