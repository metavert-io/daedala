// Desert plants (src/geo/desert.js, the desertplant and desertscatter ops, src/solvers/desertscatter.js): a saguaro's ribs,
// areole spacing and arms by age; every species stands its height at every level of detail with one structure (the same seed
// gives the same plant whatever the detail); the desert sprays fill their atlas cells; and the spacing statistics of the
// scatter: Clark and Evans' ratio is 1 for a Poisson pattern (a known answer), above 1 for plants that compete (creosote
// bush's regular spacing), below 1 for cholla's patches; nurse saguaros stand under their nurse trees.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPlant, PRESETS, SPECIES, MAT, frames } from '../../src/geo/desert.js';
import { desertScatter, nearestNeighbour, DESERT_SPECIES } from '../../src/solvers/desertscatter.js';
import { TWIGS, Shape, Rnd } from '../../src/geo/plants.js';
import { graph, cook } from '../../src/index.js';
import { rng } from '../../src/rand.js';

test('every species builds at every level of detail, stands its height and is lighter further off', () => {
  for (const sp of SPECIES) {
    const tris = [0, 1, 2].map(lod => {
      const { mesh } = buildPlant(sp, { seed: 2, lod, height: PRESETS[sp].height[1] * 0.8 });
      const b = mesh.bbox(), H = PRESETS[sp].height[1] * 0.8;
      assert.ok(Math.abs(b.max[1] - H) < H * 0.25 + 0.1, `${sp} lod ${lod}: top ${b.max[1].toFixed(2)} for ${H.toFixed(2)}`);
      assert.ok(b.min[1] > -0.3, `${sp} lod ${lod}: foot ${b.min[1]}`);
      for (const v of mesh.P) assert.ok(Number.isFinite(v), `${sp}: a NaN`);
      return mesh.T.length / 3;
    });
    assert.ok(tris[0] > tris[1] && tris[1] >= tris[2], `${sp}: triangles ${tris.join(' > ')}`);
  }
});

test('a saguaro: 12 to 24 ribs, an areole every 2.5 cm along each crest, no arms on a young plant and several on an old one', () => {
  const young = buildPlant('saguaro', { seed: 1, height: 3, lod: 0 }), old = buildPlant('saguaro', { seed: 6, height: 10.5, lod: 1 });
  assert.equal(young.info.arms, 0);
  assert.ok(old.info.arms >= 2 && old.info.arms <= 6, `${old.info.arms} arms at 10.5 m`);
  for (const s of [1, 2, 3, 4, 5, 6]) { const r = buildPlant('saguaro', { seed: s, lod: 2 }).info.ribs; assert.ok(r >= 12 && r <= 24, `${r} ribs`); }
  // the areoles: spines start in rows along each crest, 2.5 cm apart (the frames' step); count the rows on the trunk
  const { mesh, info } = young, A = mesh.A;
  const along = new Set();
  for (let i = 0; i < mesh.n; i++) if (A.mat[i] === MAT.spine && A.along[i] > 0.5 && A.along[i] < 2) along.add(Math.round(A.along[i] * 1000));
  const rows = along.size, expect = (2 - 0.5) / 0.025;
  assert.ok(Math.abs(rows - expect) <= 3, `${rows} areole rows over 1.5 m, expected ${expect}`);
  // each row has one areole per rib (with nine spines each)
  let spines = 0; for (let t = 0; t < mesh.T.length; t += 3) if (A.mat[mesh.T[t]] === MAT.spine) spines++;
  assert.ok(spines > info.ribs * expect * 9 * 0.9, `${spines} spines`);
});

test('the same seed gives one plant at every level of detail', () => {
  for (const sp of ['saguaro', 'teddybear', 'pricklypear', 'paloverde', 'barrel']) {
    const b = [0, 1].map(lod => buildPlant(sp, { seed: 4, lod }));
    assert.deepEqual(Object.fromEntries(Object.entries(b[0].info).filter(([k]) => k !== 'lod')), Object.fromEntries(Object.entries(b[1].info).filter(([k]) => k !== 'lod')), sp);
    const B = b.map(x => x.mesh.bbox());
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(B[0].max[k] - B[1].max[k]) < 0.15 + 0.06 * B[0].max[1], `${sp} extent ${k}: ${B[0].max[k].toFixed(2)} vs ${B[1].max[k].toFixed(2)}`);
  }
});

test('the desert sprays fill their cells and stay inside them', () => {
  for (const k of ['creosote', 'paloverde', 'mesquite', 'brittlebush', 'ocotillo']) for (let v = 0; v < 4; v++) {
    const sh = new Shape(); TWIGS[k].build(sh, new Rnd(TWIGS[k].seed, 0, v, 100), 20, 20, v, 0);
    const [lo, hi] = sh.bounds();
    assert.ok(sh.n > 200, `${k} ${v}: ${sh.n} points`);
    assert.ok(lo[0] >= -10 && hi[0] <= 10 && lo[1] >= 0 && hi[1] <= 20, `${k} ${v} leaves its cell: ${lo.map(x => x.toFixed(1))} ${hi.map(x => x.toFixed(1))}`);
  }
});

test("Clark and Evans' ratio is 1 for a random pattern (a known answer) and 2.15 for a hexagonal lattice", () => {
  const r = rng(5), area = [0, 0, 200, 200], P = [];
  for (let i = 0; i < 4000; i++) P.push({ species: 0, x: r() * 200, z: r() * 200 });
  const R = nearestNeighbour(P, { area, edge: 10 }).R;
  assert.ok(Math.abs(R - 1) < 0.05, `random: R = ${R}`);
  const H = [], a = 3; for (let j = 0; j < 70; j++) for (let i = 0; i < 70; i++) H.push({ species: 0, x: i * a + (j % 2) * a / 2, z: j * a * Math.sqrt(3) / 2 });
  const Rh = nearestNeighbour(H, { area: [0, 0, 70 * a, 70 * a * Math.sqrt(3) / 2], edge: 10 }).R;
  assert.ok(Math.abs(Rh - 2.149) < 0.05, `lattice: R = ${Rh}`);
});

test('desertscatter: creosote evenly spaced on the flats, cholla in patches, trees by the water, nurse saguaros under trees', () => {
  const at = (x, z) => ({ water: Math.max(0, 1 - Math.abs(z - 100) / 25), wash: Math.abs(z - 100) < 4 ? 1 : 0, rock: x < 60 ? 0.8 : 0.05, slope: x < 60 ? 0.3 : 0.02, exclude: 0, height: 0 });
  const r = desertScatter({ area: [0, 0, 300, 200], at, seed: 3 });
  const idx = n => r.species.indexOf(n), area = [0, 0, 300, 200];
  const creo = nearestNeighbour(r.plants, { species: idx('creosote'), area, edge: 6 }).R;
  assert.ok(creo > 1.12, `creosote R = ${creo}: competition spaces them evenly`);
  const ted = nearestNeighbour(r.plants, { species: idx('teddybear'), area, edge: 6 }).R;
  assert.ok(ted < 0.8, `teddy-bear cholla R = ${ted}: patches`);
  // no plant in the wash's bed; trees where the water is
  assert.ok(r.plants.every(p => Math.abs(p.z - 100) >= 4 || ['mesquite', 'paloverde'].includes(r.species[p.species]) === false), 'plants in the bed');
  assert.ok(r.plants.filter(p => Math.abs(p.z - 100) < 4).length === 0, 'nothing grows in the bed');
  const mesq = r.plants.filter(p => r.species[p.species] === 'mesquite');
  assert.ok(mesq.length > 3 && mesq.every(p => Math.abs(p.z - 100) < 22), `${mesq.length} mesquite, all by the water`);
  const nursed = r.plants.filter(p => p.nurse >= 0);
  assert.ok(nursed.length > 0, 'young saguaros under nurse trees');
  for (const p of nursed) { const q = r.plants[p.nurse]; assert.ok(Math.hypot(p.x - q.x, p.z - q.z) < DESERT_SPECIES[r.species[q.species]].root, 'a nursed saguaro stands under its nurse'); }
  // competition holds: no two creosote closer than competition x the sum of their root radii
  const C = r.plants.filter(p => p.species === idx('creosote')), rad = p => DESERT_SPECIES.creosote.root * (0.35 + 0.65 * p.size);
  let worst = Infinity;
  for (let i = 0; i < C.length; i++) for (let j = 0; j < i; j++) { const d = Math.hypot(C[i].x - C[j].x, C[i].z - C[j].z); if (d < 6) worst = Math.min(worst, d / (rad(C[i]) + rad(C[j]))); }
  assert.ok(worst >= 0.85 - 1e-6, `creosote too close: ${worst}`);
});

test('the ops cook: a plant with its detail, plants scattered over a height field', async () => {
  const G = graph('desert-test', g => {
    const p = g.desertplant('sag', { preset: 'saguaro', height: 7, seed: 3, lod: 1 });
    const land = g.heightfield('land', { size: [120, 80], dx: 1, layers: { height: '0.02 * z', water: 'max(0, 1 - abs(z - 20) / 15)', rock: '0.1 + 0.7 * clamp((-20 - x) * 10, 0, 1)', wash: 'clamp((3 - abs(z - 20)) * 10, 0, 1)' } });
    const s = g.desertscatter('plants', land, { seed: 2, variants: { saguaro: 6 } });
    g.output(p, s);
  });
  const { values } = await cook(G, { cache: false, log: () => {} });
  const p = values.get('sag'), s = values.get('plants');
  assert.equal(p.detail.desertplant.preset, 'saguaro');
  assert.ok(p.points.has('N') && p.points.has('uv') && p.points.has('sway'));
  assert.ok(Math.abs(p.detail.desertplant.height - 7) < 1e-9);
  assert.ok(s.pointCount > 50, `${s.pointCount} plants`);
  const sp = s.points.data('species'), v = s.points.data('variant'), names = s.detail.desertscatter.species;
  for (let i = 0; i < s.pointCount; i++) if (names[sp[i]] === 'saguaro') assert.ok(v[i] >= 0 && v[i] <= 5);
  const P = s.P; for (let i = 0; i < s.pointCount; i++) assert.ok(Math.abs(P[i * 3 + 2] - 20) >= 3 - 0.5, 'a plant in the wash');
});

test('frames carry a ring round a bend without twisting it', () => {
  const pts = []; for (let i = 0; i <= 40; i++) { const a = i / 40 * Math.PI / 2; pts.push([Math.sin(a), 1 - Math.cos(a), 0]); }
  const { st } = frames(pts, 0.05);
  for (const f of st) { assert.ok(Math.abs(f.n1[0] * f.t[0] + f.n1[1] * f.t[1] + f.n1[2] * f.t[2]) < 1e-6); }
  // in a plane bend the binormal stays put (no twist): n1 or n2 keeps pointing along z
  const z0 = Math.abs(st[0].n1[2]) > 0.9 ? 'n1' : 'n2';
  for (const f of st) assert.ok(Math.abs(f[z0][2]) > 0.999, 'twisted');
});
