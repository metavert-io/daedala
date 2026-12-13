// bake: geometry rasterised into texture layers.
// - A disc's coverage adds up to its area (a polygon of 96 sides: its exact area), whatever the supersampling.
// - A hemisphere's normals and heights as seen from above are the sphere's own, texel by texel.
// - A tile wraps: a disc on a corner comes back in at the other three, its area whole; the last column runs on into the first.
// - Atlas cells: each piece lands in the cell its attribute names, cell 0 top-left.
// - Thickness counts every crossing, once on edges two triangles share (no seams); sums add up any attribute.
// - Occlusion: 1 on open ground, lower under an overhang; attributes of the nearest surface; dilation fills the empty texels.
// - writeImage writes the field's top row first; periodic noise repeats every tile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { join } from 'node:path';
import { graph, cook, writeImage } from '../../src/index.js';
import { codeHelpers } from '../../src/ops/code.js';
import { rejectsWith, tempDir } from './helpers.js';

const run = async build => (await cook(graph('t', build), { cacheDir: tempDir() })).values;
const field = v => [...v.fields.values()][0];

// a disc in the xy plane (front view), n sides, centre (cx, cy), radius r; prims carry id
const disc = (g, name, { n = 96, r = 0.4, cx = 0, cy = 0, z = 0, id = 0, cell = 0 } = {}) => g.generate(name, { params: { n, r, cx, cy, z, id, cell }, code: ({ params: p }) => {
  const P = [p.cx, p.cy, p.z]; for (let k = 0; k < p.n; k++) { const a = k / p.n * 2 * Math.PI; P.push(p.cx + p.r * Math.cos(a), p.cy + p.r * Math.sin(a), p.z); }
  const polys = []; for (let k = 0; k < p.n; k++) polys.push([0, 1 + k, 1 + (k + 1) % p.n]);
  return { P, polys, attribs: { id: Array(p.n + 1).fill(p.id), cell: Array(p.n + 1).fill(p.cell) } };
} });

test("a disc's coverage adds up to its area at every supersampling", async () => {
  const v = await run(g => {
    const d = disc(g, 'd', { r: 0.4 });
    for (const s of [1, 2, 4]) g.bake(`b${s}`, d, { frame: [-0.5, -0.5, 0.5, 0.5], res: [128, 128], samples: s, layers: ['alpha'] });
  });
  const exact = 96 / 2 * 0.4 * 0.4 * Math.sin(2 * Math.PI / 96), texel = (1 / 128) ** 2;
  for (const s of [1, 2, 4]) {
    const a = field(v.get(`b${s}`)).layer('alpha'); let sum = 0; for (const x of a) sum += x;
    const err = Math.abs(sum * texel - exact) / exact;
    assert.ok(err < (s === 1 ? 0.01 : 0.003), `samples ${s}: area ${(sum * texel).toFixed(5)} vs ${exact.toFixed(5)} (${(err * 100).toFixed(3)} %)`);
    for (const x of a) assert.ok(x >= 0 && x <= 1);
  }
  // inside and outside are clean: full coverage at the centre, none in the corners, partial only along the rim
  const a = field(v.get('b4')).layer('alpha');
  assert.equal(a[64 * 128 + 64], 1); assert.equal(a[0], 0);
  let partial = 0; for (const x of a) if (x > 0 && x < 1) partial++;
  assert.ok(partial < 2 * Math.PI * 0.4 * 128 * 1.6, `partial texels ${partial}`);
  assert.deepEqual(v.get('b4').detail.bake.coverage.length, 1);
});

test("a hemisphere's normals and heights seen from above are the sphere's", async () => {
  const R = 0.5;
  const v = await run(g => {
    const dome = g.generate('dome', { params: { R }, code: ({ params: p }) => {
      // a UV hemisphere, y up, with exact point normals
      const P = [], N = [], polys = [], nr = 48, ns = 96;
      for (let i = 0; i <= nr; i++) for (let j = 0; j < ns; j++) { const th = i / nr * Math.PI / 2, ph = j / ns * 2 * Math.PI; const n = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)]; N.push(...n); P.push(...n.map(c => c * p.R)); }
      for (let i = 0; i < nr; i++) for (let j = 0; j < ns; j++) { const a = i * ns + j, b = i * ns + (j + 1) % ns; polys.push([a, b, b + ns, a + ns]); }
      return { P, polys, attribs: { N: { type: 'f32x3', data: N } } };
    } });
    g.bake('b', dome, { view: 'top', frame: [-0.6, -0.6, 0.6, 0.6], res: [96, 96], samples: 3, layers: ['alpha', 'normal', 'height'] });
  });
  const f = field(v.get('b')), [W] = f.dims, nx = f.layer('normal_x'), ny = f.layer('normal_y'), nz = f.layer('normal_z'), h = f.layer('height'), a = f.layer('alpha');
  let errN = 0, errH = 0, n = 0;
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, u = -0.6 + (x + 0.5) * 1.2 / W, w = -0.6 + (y + 0.5) * 1.2 / W, r = Math.hypot(u, w);
    if (r > 0.9 * R || a[i] < 1) continue;
    // view top: u = x, v = -z; the sphere's normal there is (x, -z, y) / R in view terms = (u, v, height) / R
    const hz = Math.sqrt(R * R - r * r);
    errN += Math.abs(nx[i] - u / R) + Math.abs(ny[i] - w / R) + Math.abs(nz[i] - hz / R); errH += Math.abs(h[i] - hz); n++;
  }
  assert.ok(n > 3000, `texels checked ${n}`);
  assert.ok(errN / n / 3 < 0.004, `mean normal error ${(errN / n / 3).toFixed(5)}`);
  assert.ok(errH / n < 0.002, `mean height error ${(errH / n).toFixed(5)} m`);
});

test('a tile wraps: a disc on the corner comes back at the other three, whole; the edges run on into each other', async () => {
  const v = await run(g => {
    const d = disc(g, 'corner', { r: 0.18, cx: 0, cy: 0 });
    const shifted = disc(g, 'shifted', { r: 0.18, cx: 1, cy: 1 });   // the same disc a whole tile along: the same tile
    const e = disc(g, 'edge', { r: 0.12, cx: 0.5, cy: 0.97, n: 40 });
    g.bake('t', g.merge('m', [d, e]), { view: 'front', mode: 'tile', frame: [0, 0, 1, 1], res: [100, 100], samples: 4, layers: ['alpha', 'height'] });
    g.bake('t2', g.merge('m2', [shifted, e]), { view: 'front', mode: 'tile', frame: [0, 0, 1, 1], res: [100, 100], samples: 4, layers: ['alpha', 'height'] });
  });
  const a = field(v.get('t')).layer('alpha'), b = field(v.get('t2')).layer('alpha'), W = 100;
  for (let i = 0; i < a.length; i++) assert.ok(Math.abs(a[i] - b[i]) < 1e-6, `texel ${i}: ${a[i]} vs ${b[i]}`);
  for (const [x, y] of [[0, 0], [W - 1, 0], [0, W - 1], [W - 1, W - 1]]) assert.equal(a[y * W + x], 1, `corner ${x}, ${y}`);
  let sum = 0; for (const x of a) sum += x;
  const exact = 96 / 2 * 0.18 ** 2 * Math.sin(2 * Math.PI / 96) + 40 / 2 * 0.12 ** 2 * Math.sin(2 * Math.PI / 40);
  assert.ok(Math.abs(sum / W / W - exact) / exact < 0.004, `area ${sum / W / W} vs ${exact}`);
  // the top edge's disc spills over onto the bottom rows
  assert.ok(a[0 * W + 50] > 0.9 && a[(W - 1) * W + 50] === 1, 'the disc across the top edge shows at the bottom');
  const colDiff = (p, q) => { let d = 0; for (let y = 0; y < W; y++) d += Math.abs(a[y * W + p] - a[y * W + q]); return d; };
  let inner = 0; for (let x = 0; x < W - 1; x++) inner = Math.max(inner, colDiff(x, x + 1));
  assert.ok(colDiff(W - 1, 0) <= inner + 1e-6, `wrap ${colDiff(W - 1, 0)} vs the largest neighbour step ${inner}`);
});

test('atlas: every piece lands in the cell its attribute names, cell 0 top-left', async () => {
  const v = await run(g => {
    const parts = [0, 1, 2, 3].map(k => disc(g, `c${k}`, { r: 0.1 + 0.05 * k, cx: 0, cy: 0.25, id: k + 1, cell: k }));
    g.bake('atlas', g.merge('all', parts), { mode: 'atlas', cells: [2, 2], frame: [-0.25, 0, 0.25, 0.5], res: [64, 64], samples: 2, layers: ['alpha', 'id'] });
  });
  const f = field(v.get('atlas')), id = f.layer('id'), a = f.layer('alpha'), W = 64, cov = v.get('atlas').detail.bake.coverage;
  // cell centres in field rows (row 0 at the bottom): cell 0 top-left, 1 top-right, 2 bottom-left, 3 bottom-right
  const centre = { 0: [16, 48], 1: [48, 48], 2: [16, 16], 3: [48, 16] };
  for (const [k, [x, y]] of Object.entries(centre)) { assert.equal(a[y * W + x], 1); assert.ok(Math.abs(id[y * W + x] - (+k + 1)) < 1e-6, `cell ${k} shows id ${id[y * W + x]}`); }
  for (let k = 1; k < 4; k++) assert.ok(cov[k] > cov[k - 1], `coverage grows with the radius: ${cov}`);
  assert.ok(Math.abs(cov[0] - Math.PI * 0.01 / 0.25) < 0.02, `cell 0 coverage ${cov[0]}`);
});

test('thickness counts every crossing, edges two triangles share once; sums add attributes', async () => {
  const v = await run(g => {
    // a finely divided sheet (many shared edges), and a second sheet over half of it at z = 0.1 carrying wood = 0.5
    const sheet = g.generate('sheet', { code: () => {
      const P = [], polys = [], n = 37;
      for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) P.push(-0.5 + j / n, -0.5 + i / n, 0);
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const a = i * (n + 1) + j; polys.push([a, a + 1, a + n + 2], [a, a + n + 2, a + n + 1]); }
      return { P, polys, attribs: { wood: Array(P.length / 3).fill(0) } };
    } });
    const over = g.generate('over', { code: () => ({ P: [0, -0.5, 0.1, 0.5, -0.5, 0.1, 0.5, 0.5, 0.1, 0, 0.5, 0.1], polys: [[0, 1, 2, 3]], attribs: { wood: [0.5, 0.5, 0.5, 0.5] } }) });
    g.bake('b', g.merge('m', [sheet, over]), { frame: [-0.5, -0.5, 0.5, 0.5], res: [64, 64], samples: 3, layers: ['alpha', 'thickness', 'wood', 'height'], sums: ['wood'] });
    // a 32 x 32 grid whose lines and diagonals pass exactly through sample centres (frame shifted by half a sample)
    const grid = g.generate('grid', { code: () => {
      const P = [], polys = [], n = 32;
      for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) P.push(-0.5 + j / n, -0.5 + i / n, 0);
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const a = i * (n + 1) + j; polys.push([a, a + 1, a + n + 2], [a, a + n + 2, a + n + 1]); }
      return { P, polys };
    } });
    const e = 0.5 / 128;
    g.bake('aligned', grid, { frame: [-0.5 - e, -0.5 - e, 0.5 - e, 0.5 - e], res: [64, 64], samples: 2, layers: ['alpha', 'thickness'] });
  });
  const al = field(v.get('aligned')), at = al.layer('thickness'), aa = al.layer('alpha');
  for (let y = 1; y < 63; y++) for (let x = 1; x < 63; x++) { assert.equal(aa[y * 64 + x], 1, `pinhole at ${x}, ${y}`); assert.equal(at[y * 64 + x], 1, `on the grid lines at ${x}, ${y}: ${at[y * 64 + x]}`); }
  const f = field(v.get('b')), t = f.layer('thickness'), ws = f.layer('wood_sum'), wd = f.layer('wood'), h = f.layer('height'), W = 64;
  for (let y = 1; y < W - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x, right = x > 32, left = x < 31;
    if (left) { assert.equal(t[i], 1, `left half crossed once at ${x}, ${y}: ${t[i]}`); assert.equal(ws[i], 0); assert.equal(wd[i], 0); assert.equal(h[i], 0); }
    if (right) { assert.equal(t[i], 2, `right half crossed twice at ${x}, ${y}: ${t[i]}`); assert.ok(Math.abs(ws[i] - 0.5) < 1e-6); assert.ok(Math.abs(wd[i] - 0.5) < 1e-6); assert.ok(Math.abs(h[i] - 0.1) < 1e-6); }
  }
});

test('occlusion: open on flat ground, lower under an overhang; dilation fills the empty texels', async () => {
  const v = await run(g => {
    const ground = g.generate('ground', { code: () => ({ P: [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], polys: [[0, 1, 2, 3]], attribs: { id: [1, 1, 1, 1] } }) });
    const roof = g.generate('roof', { code: () => ({ P: [0, -1, 0.3, 1, -1, 0.3, 1, 1, 0.3, 0, 1, 0.3], polys: [[0, 1, 2, 3]], attribs: { id: [2, 2, 2, 2] } }) });
    g.bake('flat', ground, { frame: [-1, -1, 1, 1], res: [40, 40], samples: 2, layers: ['alpha', 'occlusion'], occlusion: { radius: 0.4 } });
    g.bake('step', g.merge('m', [ground, roof]), { frame: [-1, -1, 1, 1], res: [40, 40], samples: 2, layers: ['occlusion'], occlusion: { radius: 0.4 } });
    const dot = disc(g, 'dot', { r: 0.1, id: 7 });
    g.bake('dil', dot, { frame: [-1, -1, 1, 1], res: [40, 40], samples: 2, layers: ['alpha', 'id'] });
    g.bake('raw', dot, { frame: [-1, -1, 1, 1], res: [40, 40], samples: 2, layers: ['alpha', 'id'], dilate: false });
  });
  const flat = field(v.get('flat')).layer('occlusion'); for (const x of flat) assert.ok(Math.abs(x - 1) < 1e-6);
  const st = field(v.get('step')).layer('occlusion'), W = 40;
  const nearStep = st[20 * W + 18], farLeft = st[20 * W + 2], onRoof = st[20 * W + 30];
  assert.ok(nearStep < 0.8 && farLeft > 0.99 && onRoof > 0.99, `beside the step ${nearStep}, far ${farLeft}, on top ${onRoof}`);
  const dil = field(v.get('dil')).layer('id'), raw = field(v.get('raw')).layer('id');
  assert.equal(raw[0], 0); assert.ok(Math.abs(dil[0] - 7) < 1e-5, `corner after dilation ${dil[0]}`);
  for (let i = 0; i < dil.length; i++) assert.ok(Math.abs(dil[i] - 7) < 1e-5);
});

test('occlusion with a slab: light passes beneath thin things; a very thick slab is the solid horizon again', async () => {
  const v = await run(g => {
    // a floor, and a thin bar 0.1 m wide hovering 0.3 m above it across the middle
    const floor = g.generate('floor', { code: () => ({ P: [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], polys: [[0, 1, 2, 3]] }) });
    const bar = g.generate('bar', { code: () => ({ P: [-1, -0.05, 0.3, 1, -0.05, 0.3, 1, 0.05, 0.3, -1, 0.05, 0.3], polys: [[0, 1, 2, 3]] }) });
    const m = g.merge('m', [floor, bar]), o = { frame: [-1, -1, 1, 1], res: [40, 40], samples: 2, layers: ['occlusion'] };
    g.bake('solid', m, { ...o, occlusion: { radius: 0.6 } });
    g.bake('thin', m, { ...o, occlusion: { radius: 0.6, slab: 0.01 } });
    g.bake('thick', m, { ...o, occlusion: { radius: 0.6, slab: 1e6, elevations: 64 } });
  });
  const at = (name, x, y) => field(v.get(name)).layer('occlusion')[y * 40 + x];
  // the floor 0.15 m beside the bar: under the solid model the bar is a wall; as a thin layer it hides only a band of sky
  const solid = at('solid', 20, 16), thin = at('thin', 20, 16), thick = at('thick', 20, 16);
  assert.ok(thin > solid + 0.15, `beside the bar: solid ${solid.toFixed(3)}, thin ${thin.toFixed(3)}`);
  assert.ok(thin < 0.97, `the thin bar still hides some sky: ${thin.toFixed(3)}`);
  assert.ok(Math.abs(thick - solid) < 0.05, `a very thick slab is the horizon model: ${thick.toFixed(3)} vs ${solid.toFixed(3)}`);
  assert.ok(Math.abs(at('thin', 20, 2) - 1) < 1e-6, 'open floor far from the bar');
});

test('writeImage writes the top row first; channels take layers, ranges, constants and functions', async () => {
  const v = await run(g => {
    const tri = g.generate('tri', { code: () => ({ P: [-1, 0, 0, 1, 0, 0, 0, 1, 0], polys: [[0, 1, 2]] }) });
    g.bake('b', tri, { frame: [-1, 0, 1, 1], res: [8, 4], samples: 4, layers: ['alpha', 'normal'] });
  });
  const dir = tempDir(), file = join(dir, 'x.png'), f = field(v.get('b'));
  const out = writeImage(v.get('b'), { r: 'alpha', g: ['normal.z', -1, 1], b: 0.25, a: (at, i) => 1 - at('alpha') * 0.5 }, file);
  assert.equal(out.width, 8); assert.equal(out.height, 4);
  // decode: our PNGs are one IDAT, filter 0 on every row
  const png = readFileSync(file); let o = 8, idat = [];
  while (o < png.length) { const len = png.readUInt32BE(o), type = png.toString('ascii', o + 4, o + 8); if (type === 'IDAT') idat.push(png.subarray(o + 8, o + 8 + len)); o += 12 + len; }
  const raw = inflateSync(Buffer.concat(idat)), px = (x, row) => raw.subarray(row * 33 + 1 + x * 4, row * 33 + 1 + x * 4 + 4);
  const a = f.layer('alpha');
  // image row 0 = field row 3 (the apex of the triangle: little coverage); image row 3 = field row 0 (the base: most)
  for (let x = 0; x < 8; x++) { assert.equal(px(x, 0)[0], Math.round(a[3 * 8 + x] * 255)); assert.equal(px(x, 3)[0], Math.round(a[x] * 255)); }
  assert.equal(px(4, 3)[1], 255); assert.equal(px(4, 3)[2], 64); assert.equal(px(4, 3)[3], Math.round((1 - a[4] * 0.5) * 255));
  await rejectsWith('missing_layer', () => writeImage(v.get('b'), { r: 'colour' }, file));
});

test('periodic noise repeats every tile; bad settings are named', async () => {
  const h = codeHelpers(5);
  for (const [u, w] of [[0.13, 0.71], [0.5, 0.02], [0.99, 0.37]]) {
    assert.ok(Math.abs(h.tnoise(u, w, 6, 3) - h.tnoise(u + 1, w, 6, 3)) < 1e-12);
    assert.ok(Math.abs(h.tnoise(u, w, 6, 3) - h.tnoise(u, w - 2, 6, 3)) < 1e-12);
    assert.ok(Math.abs(h.tfbm(u, w, 5, 2, 4) - h.tfbm(u - 1, w + 1, 5, 2, 4)) < 1e-12);
    const c0 = h.tcellular(u, w, 7, 4), c1 = h.tcellular(u + 3, w - 1, 7, 4);
    assert.ok(Math.abs(c0[0] - c1[0]) < 1e-9 && c0[2] === c1[2]);
  }
  // not a constant
  const vals = Array.from({ length: 50 }, (_, k) => h.tnoise(k / 50, 0.3, 8, 8));
  assert.ok(Math.max(...vals) - Math.min(...vals) > 0.2);
  await rejectsWith('missing_attribute', () => run(g => g.bake('b', disc(g, 'd'), { frame: [-1, -1, 1, 1], layers: ['shade'] })));
  await rejectsWith('missing_attribute', () => run(g => g.bake('b', g.generate('q', { code: () => ({ P: [0, 0, 0, 1, 0, 0, 0, 1, 0], polys: [[0, 1, 2]] }) }), { frame: [-1, -1, 1, 1], mode: 'atlas', cells: [2, 1], res: [8, 4] })));
  await rejectsWith('setting_range', () => run(g => g.bake('b', disc(g, 'd'), { frame: [1, -1, -1, 1] })));
  await rejectsWith('setting_range', () => run(g => g.bake('b', disc(g, 'd'), { frame: [-1, -1, 1, 1], mode: 'atlas', cells: [3, 1], res: [8, 8] })));
});
