// leaf and twig: leaves, flowers, needles and fronds as geometry.
// - A maple leaf has the lobes asked for; without jitter its lobe tips mirror each other; flat, its lobes never overlap (the
//   area it covers seen face-on equals the area of its quads); the area grows with the square of the size.
// - Veins are grooves: midrib points lie lower than the blade beside them (maple, bamboo); one layer of blade is thickness 1,
//   veins thicker.
// - A cherry blossom faces the viewer as a round flower of petals about its size; a needle pair is two needles in a sheath.
// - A twig cell keeps inside its cell and margin, its stem at the bottom-centre; coverage steering lands in the range.
// - A fern frond's plan: every pinna starts on the rachis, and the picture has a leaflet where the plan says.
// - The same settings give the same geometry; bad settings are named.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { STEM, MARGIN } from '../../src/geo/plants.js';
import { rejectsWith, tempDir } from './helpers.js';

const run = async build => (await cook(graph('t', build), { cacheDir: tempDir() })).values;
const field = v => [...v.fields.values()][0];
const quadArea = g => { let a = 0; const P = g.P; for (let p = 0; p < g.primCount; p++) { const s = g.primStart[p], e = g.primStart[p + 1]; let A = 0; for (let k = s; k < e; k++) { const i = g.vertPoint[k], j = g.vertPoint[k + 1 < e ? k + 1 : s]; A += P[i * 3] * P[j * 3 + 1] - P[j * 3] * P[i * 3 + 1]; } a += Math.abs(A) / 2; } return a; };
const covered = (b, extra = 0) => { const f = field(b), a = f.layer('alpha'), [W, H] = f.dims, t = b.detail.bake.texel; let s = 0; for (const x of a) s += x; return s * t[0] * t[1] + extra; };

test('maple: the lobes asked for, mirrored tips without jitter, no overlapping lobes, area with the square of the size', async () => {
  const v = await run(g => {
    for (const n of [7, 5, 3]) g.leaf(`m${n}`, { preset: 'maple', lobes: n, size: 0.06, shape: { jitter: 0 } });
    g.leaf('big', { preset: 'maple', size: 0.12, shape: { jitter: 0 } });
    const fr = [-0.045, -0.045, 0.045, 0.045];
    g.bake('b7', g.get('m7'), { frame: fr, res: [512, 512], samples: 3, layers: ['alpha'] });
    g.bake('bbig', g.get('big'), { frame: fr.map(x => x * 2), res: [512, 512], samples: 3, layers: ['alpha'] });
  });
  for (const n of [7, 5, 3]) assert.equal(v.get(`m${n}`).detail.leaf.lobes, n);
  const tips = v.get('m7').detail.leaf.tips;
  for (let k = 0; k < 7; k++) { const a = tips[k], b = tips[6 - k]; assert.ok(Math.abs(a[0] + b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9, `tips ${k} and ${6 - k}: ${a} vs ${b}`); }
  const width = Math.max(...tips.map(t => t[0])) - Math.min(...tips.map(t => t[0]));
  assert.ok(Math.abs(width - 0.06) < 1e-6, `tip to tip ${width}`);
  // flat (no tilt; cupping and curl move points in z only): the area seen face-on is the area of the quads
  const m = v.get('m7'), seen = covered(v.get('b7')), quads = quadArea(m);
  assert.ok(seen / quads > 0.97 && seen / quads < 1.01, `seen ${(seen * 1e4).toFixed(3)} cm2 vs quads ${(quads * 1e4).toFixed(3)} cm2`);
  const ratio = covered(v.get('bbig')) / seen;
  assert.ok(Math.abs(ratio - 4) < 0.25, `area ratio for twice the size ${ratio.toFixed(3)}`);
  // a seven-lobed blade 6 cm across covers a quarter to a half of its 6 cm square
  assert.ok(seen > 0.06 * 0.06 / 4 && seen < 0.06 * 0.06 / 2, `area ${(seen * 1e4).toFixed(2)} cm2`);
});

// mean of (z of vein points - z of the nearest blade points beside them, within r in xy)
function grooves(g, r = 0.0012) {
  const P = g.P, vein = g.points.data('vein'), n = g.pointCount, cell = new Map(), key = (x, y) => `${Math.floor(x / r)},${Math.floor(y / r)}`;
  for (let i = 0; i < n; i++) { if (vein[i] > 0.01) continue; const k = key(P[i * 3], P[i * 3 + 1]); if (!cell.has(k)) cell.set(k, []); cell.get(k).push(i); }
  let d = 0, m = 0;
  for (let i = 0; i < n; i++) {
    if (vein[i] < 0.5) continue;
    const x = P[i * 3], y = P[i * 3 + 1], cx = Math.floor(x / r), cy = Math.floor(y / r); let best = -1, bd = r;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const j of cell.get(`${cx + a},${cy + b}`) ?? []) { const q = Math.hypot(P[j * 3] - x, P[j * 3 + 1] - y); if (q < bd && q > 1e-5) { bd = q; best = j; } }
    if (best >= 0) { d += P[i * 3 + 2] - P[best * 3 + 2]; m++; }
  }
  return { mean: d / m, count: m };
}

test('veins are grooves; one layer of blade is thickness 1, veins thicker', async () => {
  const v = await run(g => {
    g.leaf('maple', { preset: 'maple', size: 0.06, shape: { curl: 0, fold: 0 } });
    g.leaf('bamboo', { preset: 'bamboo', size: 0.10 });
    g.leaf('cherry', { preset: 'cherry', size: 0.09 });
    g.bake('t', g.get('maple'), { frame: [-0.04, -0.04, 0.04, 0.04], res: [400, 400], samples: 2, layers: ['alpha', 'thickness', 'vein'], thicknessAttrib: 'thick', dilate: false });
  });
  for (const name of ['maple', 'bamboo', 'cherry']) {
    const gr = grooves(v.get(name));
    assert.ok(gr.count > 20 && gr.mean < -1e-5, `${name}: veins ${gr.mean * 1000} mm relative to the blade beside them (${gr.count} points)`);
  }
  const f = field(v.get('t')), a = f.layer('alpha'), th = f.layer('thickness'), vn = f.layer('vein'), blade = [], veins = [];
  for (let i = 0; i < a.length; i++) { if (a[i] < 1) continue; (vn[i] > 0.9 ? veins : vn[i] < 0.01 ? blade : []).push(th[i]); }
  blade.sort((x, y) => x - y); veins.sort((x, y) => x - y);
  const med = x => x[Math.floor(x.length / 2)];
  assert.ok(Math.abs(med(blade) - 1) < 0.05, `blade thickness ${med(blade)}`);
  assert.ok(med(veins) > 1.4, `vein thickness ${med(veins)}`);
});

test('a blossom is a round flower about its size; a needle pair is two needles in a sheath', async () => {
  const v = await run(g => {
    g.leaf('flower', { preset: 'blossom', size: 0.032 });
    g.bake('fb', g.get('flower'), { frame: [-0.025, -0.025, 0.025, 0.025], res: [256, 256], samples: 2, layers: ['alpha', 'wood'] });
    g.leaf('pair', { preset: 'needles', size: 0.11 });
    g.leaf('frond', { preset: 'frond', size: 0.5 });
  });
  const f = field(v.get('fb')), a = f.layer('alpha'), w = f.layer('wood'), t = v.get('fb').detail.bake.texel; let petal = 0;
  for (let i = 0; i < a.length; i++) if (a[i] > 0.5 && Math.abs(w[i] - 0.5) < 0.1) petal++;
  const area = petal * t[0] * t[1], disc = Math.PI * 0.016 ** 2;
  assert.ok(area > 0.5 * disc && area < 1.05 * disc, `petals cover ${(area / disc).toFixed(3)} of a disc as wide as the flower`);
  const pair = v.get('pair'), P = pair.P; let ymax = 0; for (let i = 1; i < P.length; i += 3) ymax = Math.max(ymax, P[i]);
  assert.ok(ymax > 0.10 && ymax < 0.12, `needles reach ${ymax}`);
  const wood = pair.points.data('wood'); let wn = 0; for (const x of wood) if (x > 0.5) wn++;
  assert.ok(wn > 0 && wn < pair.pointCount / 4, 'a short sheath of wood');
  const plan = v.get('frond').detail.leaf.plan;
  assert.ok(plan.pinnae.length >= 2 * v.get('frond').detail.leaf.pairs * 0.8, `pinnae ${plan.pinnae.length}`);
  assert.ok(Math.abs(plan.rachis[0][0]) < 1e-9 && Math.abs(plan.rachis[0][1]) < 1e-9, 'the frond stands on the origin');
});

test('twig cells: inside the cell and its margin, stem at the bottom-centre, coverage steered into range', async () => {
  const v = await run(g => {
    g.twig('maple', { preset: 'maple', variant: 1 });
    g.twig('bamboo', { preset: 'bamboo', variant: 2 });
    g.twig('pine_top', { preset: 'pine', variant: 2 });
    g.twig('sparse', { preset: 'maple', variant: 0, coverage: [0.2, 0.3] });
  });
  for (const name of ['maple', 'bamboo']) {
    const t = v.get(name), [w, h] = t.detail.twig.size, P = t.P, wood = t.points.data('wood');
    let low = [0, Infinity];
    for (let i = 0; i < t.pointCount; i++) {
      const x = P[i * 3], y = P[i * 3 + 1];
      assert.ok(Math.abs(x) <= w / 2 - MARGIN * w + 1e-6 && y <= h - MARGIN * h + 1e-6 && y >= STEM * h - 0.002, `${name}: point ${i} at ${x}, ${y} is outside the cell`);
      if (wood[i] > 0.9 && y < low[1]) low = [x, y];
    }
    assert.ok(Math.abs(low[0]) < 0.003 && Math.abs(low[1] - STEM * h) < 0.003, `${name}: the stem starts at ${low}`);
  }
  const m = v.get('maple').detail.twig; assert.ok(m.coverage >= 0.47 && m.coverage <= 0.58, JSON.stringify(m));
  const s = v.get('sparse').detail.twig; assert.ok(s.coverage < m.coverage && s.rich < m.rich, `steered sparser: ${JSON.stringify(s)}`);
  // the top view of a pine tuft is centred on the cell
  const pt = v.get('pine_top'), [w, h] = pt.detail.twig.size; let cx = 0, cy = 0; for (let i = 0; i < pt.pointCount; i++) { cx += pt.P[i * 3]; cy += pt.P[i * 3 + 1]; }
  assert.ok(Math.abs(cx / pt.pointCount) < 0.1 * w && Math.abs(cy / pt.pointCount - h / 2) < 0.1 * h, 'the starburst is centred');
});

test("a fern frond's plan: pinnae start on the rachis, and the picture has leaflets where the plan says", async () => {
  const v = await run(g => {
    const f = g.twig('fern', { preset: 'fern', variant: 1 });
    g.bake('b', f, { frame: [-0.07, 0, 0.07, 0.56], res: [256, 1024], samples: 2, layers: ['alpha'] });
  });
  const t = v.get('fern').detail.twig, plan = t.plan, R = plan.rachis;
  assert.ok(plan.pinnae.length >= 2 * 15 * 0.85, `pinnae ${plan.pinnae.length}`);
  const toRachis = (x, y) => { let d = Infinity; for (let i = 0; i + 1 < R.length; i++) { const [ax, ay] = R[i], [bx, by] = R[i + 1], ex = bx - ax, ey = by - ay, u = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey))); d = Math.min(d, Math.hypot(x - ax - ex * u, y - ay - ey * u)); } return d; };
  const f = field(v.get('b')), a = f.layer('alpha'), [W, H] = f.dims, at = (x, y) => a[Math.floor(y / 0.56 * H) * W + Math.floor((x + 0.07) / 0.14 * W)];
  let onLeaf = 0;
  for (const [fx, fy, tx, ty, L] of plan.pinnae) {
    assert.ok(toRachis(fx, fy) < 0.003, `a pinna starts ${(toRachis(fx, fy) * 1000).toFixed(1)} mm off the rachis`);
    assert.ok(L > 0.003 && Math.hypot(tx - fx, ty - fy) < L * 1.01, 'tips no further than the pinna is long');
    if (at((fx + tx) / 2, (fy + ty) / 2) > 0.5) onLeaf++;
  }
  assert.ok(onLeaf / plan.pinnae.length > 0.9, `${onLeaf} of ${plan.pinnae.length} pinnae have leaf at their middle in the picture`);
});

test('the same settings give the same leaves; bad settings are named', async () => {
  const a = await run(g => { g.twig('c', { preset: 'cherry', variant: 0, seed: 3 }); g.twig('d', { preset: 'cherry', variant: 0, seed: 4 }); });
  const b = await run(g => g.twig('c', { preset: 'cherry', variant: 0, seed: 3 }));
  assert.deepEqual(a.get('c').P, b.get('c').P);
  assert.notEqual(a.get('c').pointCount, a.get('d').pointCount);
  assert.equal(a.get('c').detail.twig.levels, 3);
  await rejectsWith('setting_range', () => run(g => g.leaf('x', { preset: 'maple', lobes: 4 })));
  await rejectsWith('setting_type', () => run(g => g.twig('x', { preset: 'oak' })));
});
