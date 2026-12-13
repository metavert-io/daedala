// facade: buildings from footprints. Faces point out of the building, windows sit in whole bays and storeys, shopfronts only
// on the front, interior-mapping coordinates span each pane, flat detail is cheap, and bad settings are named.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { MAT } from '../../src/ops/facade.js';
import { tempDir } from './helpers.js';

const run = build => cook(graph('t', build), { cacheDir: tempDir() });
// one 12 x 9 m footprint at y = 0, its front facing +z
const block = (g, { height = 22, front = [0, 0, 1], lod = 0, reverse = false } = {}) => {
  const P = [0, 0, 0, 12, 0, 0, 12, 0, 9, 0, 0, 9], poly = reverse ? [3, 2, 1, 0] : [0, 1, 2, 3];
  const fp = g.generate('fp', { code: () => ({ P, polys: [poly] }) });
  return g.wrangle('tag', fp, { over: 'prim', writes: { height: 'f32', front: 'f32x3', lod: 'f32' }, code: ({ n, height, front: f, lod: l }) => { for (let i = 0; i < n; i++) { height[i] = 22; f.set([0, 0, 1], i * 3); l[i] = 0; } } });
};
const counts = g => { const c = {}; for (const m of g.points.get('mat').data) c[m] = (c[m] ?? 0) + 1; return c; };

for (const reverse of [false, true]) test(`walls face out of the building whichever way the footprint is wound (${reverse ? 'clockwise' : 'counter-clockwise'})`, async () => {
  const { values } = await run(g => g.facade('b', block(g, { reverse }), { seed: 1 }));
  const b = values.get('b'), P = b.P, N = b.points.get('N').data, mat = b.points.get('mat').data;
  // every wall-plane face of the outer walls (normal horizontal, standing on the footprint's edge) points away from the centre
  let checked = 0;
  for (let p = 0; p < b.primCount; p++) {
    const i = b.vertPoint[b.primStart[p]];
    if (mat[i] !== MAT.wall || Math.abs(N[i * 3 + 1]) > 0.5) continue;
    // faces lying in an outer wall's plane (all corners on it, normal across it): the wall itself, not reveals
    const corners = Array.from(b.vertPoint.subarray(b.primStart[p], b.primStart[p + 1]));
    const plane = [[0, 0, 0], [0, 12, 0], [2, 0, 1], [2, 9, 1]].find(([axis, at]) => corners.every(q => Math.abs(P[q * 3 + axis] - at) < 1e-4));
    if (!plane || Math.abs(N[i * 3 + plane[0]]) < 0.9) continue;
    // the face's own winding agrees with its N, and N points away from the middle of the footprint
    const [a, c, d] = corners, e1 = [0, 1, 2].map(k => P[c * 3 + k] - P[a * 3 + k]), e2 = [0, 1, 2].map(k => P[d * 3 + k] - P[a * 3 + k]);
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    assert.ok(n[0] * N[i * 3] + n[2] * N[i * 3 + 2] > 0, 'winding agrees with N');
    const mid = plane[0] === 0 ? 6 : 4.5;
    assert.ok((plane[1] - mid) * N[i * 3 + plane[0]] > 0, `wall face on ${plane} faces in`);
    checked++;
  }
  assert.ok(checked > 100, `checked ${checked}`);
});

test('windows in whole storeys and bays; shopfronts only on the front; glass carries its pane coordinates', async () => {
  const { values } = await run(g => g.facade('b', block(g), { seed: 3, floor: 3.2, groundFloor: 4.4 }));
  const b = values.get('b'), d = b.detail.facade, c = counts(b);
  assert.equal(d.buildings, 1); assert.equal(d.walls, 4);
  // storeys above the ground floor: floor((22 - 4.4) / 3.2) = 5, plus the ground storey on the walls with no shops
  assert.ok(d.windows > 50 && d.windows < 120, `windows ${d.windows}`);
  assert.ok(c[MAT.fascia] > 0 && (c[MAT.shopGlass] ?? 0) + (c[MAT.shutter] ?? 0) + (c[MAT.door] ?? 0) > 0, 'a shopfront');
  // every shopfront faces +z (the front)
  const N = b.points.get('N').data, mat = b.points.get('mat').data;
  for (let i = 0; i < b.pointCount; i++) if (mat[i] === MAT.fascia && Math.abs(N[i * 3 + 1]) < 0.5 && Math.abs(N[i * 3 + 2]) > 0.5) assert.ok(N[i * 3 + 2] > 0.99, 'fascia faces the front');
  // glass: wuv spans 0..1, wsize is the pane in metres, every pane has an id
  const wuv = b.points.get('wuv').data, ws = b.points.get('wsize').data, wid = b.points.get('wid').data;
  let panes = 0;
  for (let i = 0; i < b.pointCount; i++) {
    if (mat[i] !== MAT.glass && mat[i] !== MAT.shopGlass) continue;
    panes++;
    assert.ok(wuv[i * 2] >= 0 && wuv[i * 2] <= 1 && wuv[i * 2 + 1] >= 0 && wuv[i * 2 + 1] <= 1);
    assert.ok(ws[i * 2] > 0.5 && ws[i * 2] < 4 && ws[i * 2 + 1] > 0.5 && ws[i * 2 + 1] < 4, `pane ${ws[i * 2]} x ${ws[i * 2 + 1]}`);
    assert.ok(wid[i] >= 0 && wid[i] < 1);
  }
  assert.equal(panes, (d.windows + d.shopfronts) * 4);
  // nothing below the ground or above the parapet's top and the roof clutter
  const P = b.P; let ymin = Infinity, ymax = -Infinity; for (let i = 0; i < b.pointCount; i++) { ymin = Math.min(ymin, P[i * 3 + 1]); ymax = Math.max(ymax, P[i * 3 + 1]); }
  assert.ok(ymin > -1e-6 && ymax < 22 + 8, `y ${ymin} .. ${ymax}`);
});

test('the same seed gives the same building; another seed another', async () => {
  const a = (await run(g => g.facade('b', block(g), { seed: 5 }))).values.get('b');
  const b = (await run(g => g.facade('b', block(g), { seed: 5 }))).values.get('b');
  const c = (await run(g => g.facade('b', block(g), { seed: 6 }))).values.get('b');
  assert.deepEqual(Array.from(a.P), Array.from(b.P));
  assert.notDeepEqual(Array.from(a.P), Array.from(c.P));
});

test('lod 1: flat glass on a plain wall, far fewer polygons', async () => {
  const full = (await run(g => g.facade('b', block(g), { seed: 2 }))).values.get('b');
  const flat = (await run(g => g.facade('b', g.wrangle('flat', block(g), { over: 'prim', writes: { lod: 'f32' }, code: ({ n, lod }) => { for (let i = 0; i < n; i++) lod[i] = 1; } }), { seed: 2 }))).values.get('b');
  assert.ok(flat.primCount * 5 < full.primCount, `${flat.primCount} vs ${full.primCount}`);
  assert.ok(flat.detail.facade.windows > 40);
});

test('a misspelt setting is named, not ignored', async () => {
  await assert.rejects(async () => run(g => g.facade('b', block(g), { window: { widht: 0.5 } })), e => e.code === 'setting_type' && /widht/.test(e.message));
  await assert.rejects(async () => run(g => g.facade('b', g.line('l', {}), {})), e => e.code === 'nothing_built');
});

test('the units and roof plant are listed where they hang, for real models', async () => {
  const b = (await run(g => g.facade('b', block(g), { seed: 3, units: 0.5 }))).values.get('b'), d = b.detail.facade;
  assert.ok(d.units.length >= 6 * 5 && d.units.length % 6 === 0, `units ${d.units.length / 6}`);
  for (let k = 0; k < d.units.length; k += 6) {
    const [x, y, z, nx, nz, w] = d.units.slice(k, k + 6);
    // just off one of the four walls, facing out of it, between the ground and the roof
    const onWall = (Math.abs(x - 12) < 0.4 && nx > 0.99) || (Math.abs(x) < 0.4 && nx < -0.99) || (Math.abs(z - 9) < 0.4 && nz > 0.99) || (Math.abs(z) < 0.4 && nz < -0.99);
    assert.ok(onWall && y > 3 && y < 22 && w > 0.3 && w <= 0.85, `unit ${[x, y, z, nx, nz, w].map(v => v.toFixed(2))}`);
  }
  for (let k = 0; k < d.plant.length; k += 6) assert.ok(Math.abs(d.plant[k + 1] - 22) < 1e-4, 'plant stands on the roof');
  // a sill for every window, its ledge reaching from the glass out over the sill
  assert.equal(d.sills.length / 7, d.windows);
  for (let k = 0; k < d.sills.length; k += 7) assert.ok(d.sills[k + 5] > 0.5 && d.sills[k + 6] > 0.15 && d.sills[k + 1] > 0.5, `sill ${d.sills.slice(k, k + 7)}`);
  assert.equal(d.sillKind.length, d.windows);
});

test('each sill says what window it belongs to: plain, behind a grille, or a bay window', async () => {
  const kinds = async settings => (await run(g => g.facade('b', block(g), { seed: 4, ...settings }))).values.get('b').detail.facade.sillKind;
  assert.ok((await kinds({})).every(k => k === 0), 'plain windows');
  const grilled = await kinds({ grilles: 1 });
  assert.ok(grilled.length > 0 && grilled.every(k => k === 1), 'every window behind a grille');
  const bays = await kinds({ bayWindows: 1 });
  assert.ok(bays.includes(2) && bays.includes(0), 'bay windows above the ground floor, plain ones on it');
});

// two 12 x 9 m blocks side by side, each with its own settings as prim attributes
const pair = (g, attrs) => {
  const fp = g.generate('fp2', { code: () => ({ P: [0, 0, 0, 12, 0, 0, 12, 0, 9, 0, 0, 9, 20, 0, 0, 32, 0, 0, 32, 0, 9, 20, 0, 9], polys: [[0, 1, 2, 3], [4, 5, 6, 7]] }) });
  const names = Object.keys(attrs);
  return g.wrangle('per_building', fp, { over: 'prim', params: { attrs }, writes: Object.fromEntries([['height', 'f32'], ...names.map(n => [n, 'f32'])]), code: (a) => { for (let i = 0; i < a.n; i++) { a.height[i] = 15; for (const [k, v] of Object.entries(a.params.attrs)) a[k][i] = v[i]; } } });
};
const glassWidths = b => { const ws = b.points.data('wsize'), mat = b.points.data('mat'), bld = b.points.data('bld'), out = [[], []]; for (let i = 0; i < b.pointCount; i++) if (mat[i] === MAT.glass) out[bld[i]].push(ws[i * 2]); return out.map(a => a.reduce((x, y) => x + y, 0) / a.length); };

test('each building takes its own settings from prim attributes', async () => {
  const b = (await run(g => g.facade('b', pair(g, { window_width: [0.3, 0.75], grilles: [0, 1] }), { shopfronts: 'none', seed: 1 }))).values.get('b');
  const [narrow, wide] = glassWidths(b);
  assert.ok(wide > narrow * 2, `window widths ${narrow.toFixed(2)} and ${wide.toFixed(2)}`);
  const mat = b.points.data('mat'), bld = b.points.data('bld'); let bars = [0, 0]; for (let i = 0; i < b.pointCount; i++) if (mat[i] === MAT.grille) bars[bld[i]]++;
  assert.ok(bars[0] === 0 && bars[1] > 100, `grille points ${bars}`);
});

test('balconies stand out a metre from the wall; caged ones have bars up to a roof', async () => {
  const run1 = async caged => (await run(g => g.facade('b', block(g), { shopfronts: 'none', units: 0, balconies: 1, balconyStyle: caged ? 1 : 0, seed: 2 }))).values.get('b');
  for (const caged of [false, true]) {
    const b = await run1(caged), P = b.P, mat = b.points.data('mat');
    let out = 0, bars = 0; for (let i = 0; i < b.pointCount; i++) { out = Math.max(out, P[i * 3 + 2] - 9); if (mat[i] === MAT.grille) bars++; }
    assert.ok(out > 0.95 && out < 1.05, `the front wall's balconies reach ${out}`);
    assert.equal(bars > 0, caged);
  }
});

test('ribbon windows run the bay; bay windows stand out from the wall; fins and a cornice', async () => {
  const b = (await run(g => g.facade('b', pair(g, { ribbon: [0, 1], bayWindows: [1, 0], fins: [0, 0.3], cornice: [0.6, 0] }), { shopfronts: 'none', units: 0, seed: 3 }))).values.get('b');
  const [, ribbon] = glassWidths(b), d = b.detail.facade, F = d.frames.find(f => f.bld === 1 && f.N[2] > 0.99), bays = Math.round(F.L / 3.2);
  assert.ok(ribbon > F.L / bays - 0.4, `ribbon width ${ribbon.toFixed(2)} in bays of ${(F.L / bays).toFixed(2)}`);
  // building 0: glass outside the wall plane (bay windows), building 1: trim standing 0.3 m off it (fins)
  const P = b.P, mat = b.points.data('mat'), bld = b.points.data('bld'); let bayOut = 0, finOut = 0, cornice = 0;
  for (let i = 0; i < b.pointCount; i++) {
    const z = P[i * 3 + 2] - 9;
    if (bld[i] === 0 && mat[i] === MAT.glass) bayOut = Math.max(bayOut, z);
    if (bld[i] === 1 && mat[i] === MAT.trim && P[i * 3 + 1] > 6) finOut = Math.max(finOut, z);
    if (bld[i] === 0 && mat[i] === MAT.trim && P[i * 3 + 1] > 14.3) cornice = Math.max(cornice, z);
  }
  assert.ok(Math.abs(bayOut - 0.45) < 0.02, `bay windows stand ${bayOut} out`);
  assert.ok(Math.abs(finOut - 0.3) < 0.02, `fins stand ${finOut} out`);
  assert.ok(Math.abs(cornice - 0.3) < 0.02, `cornice ${cornice}`);
});
