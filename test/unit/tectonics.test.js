// uplift (src/solvers/tectonics.js and the uplift op): plates and the uplift they make.
// - Two plates moving head-on raise a belt centred on their boundary; the crest is `rate` (background 0, no warp).
// - The same two plates moving apart sink a rift there instead (rift * rate at the boundary).
// - The belt falls off as a Gaussian of the given width (at one width: rate / e, within the along-belt variation).
// - Plates sliding past each other (no closing speed) raise nothing.
// - A drawn spine adds a ridge along its line; the edge taper holds the edges at zero.
// - The same seed gives the same field.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tectonics } from '../../src/solvers/tectonics.js';
import { graph, cook } from '../../src/index.js';
import { tempDir } from './helpers.js';

const grid = { nx: 200, nz: 40, dx: 100, origin: [-10000, -2000] };
const two = (vxA, vxB) => [{ x: -5000, z: 0, vx: vxA, vz: 0 }, { x: 5000, z: 0, vx: vxB, vz: 0 }];
const row = (a, k = 20) => Array.from({ length: grid.nx }, (_, i) => a[k * grid.nx + i]);

test('head-on plates raise a belt on their boundary, parting plates sink a rift', () => {
  const up = tectonics({ ...grid, platesList: two(1, -1), rate: 1e-3, width: 2000, warp: 0, background: 0 });
  const r = row(up.uplift), crest = Math.max(...r), at = r.indexOf(crest), xc = grid.origin[0] + (at + 0.5) * grid.dx;
  assert.ok(Math.abs(xc) <= 50, `crest at x = ${xc}`);
  // the along-belt variation scales the crest by 0.55 + 0.9 max(0, v + 0.5), v in about [-1, 1]
  assert.ok(crest > 0.3e-3 && crest < 1.9e-3, `crest ${crest}`);
  assert.ok(Math.abs(r[0]) < 1e-9 && Math.abs(r[grid.nx - 1]) < 1e-9, 'nothing far from the boundary');
  // Gaussian width: at x = +-w the uplift is crest / e, for the local width w = width (0.75 + 0.5 (v / 2 + 0.5)) in [1500, 2500]
  const i1500 = at + 15, i2500 = at + 25;
  assert.ok(r[i1500] < crest * Math.exp(-((1500 / 2500) ** 2)) + 1e-9 && r[i1500] > crest * Math.exp(-1) - 1e-9, 'falls off as a Gaussian');
  assert.ok(r[i2500] < crest * Math.exp(-((2500 / 2500) ** 2)) + 1e-6);
  const apart = tectonics({ ...grid, platesList: two(-1, 1), rate: 1e-3, width: 2000, warp: 0, background: 0, rift: 0.4 });
  const ra = row(apart.uplift);
  assert.ok(Math.min(...ra) < -0.39e-3 && Math.min(...ra) >= -0.4e-3 - 1e-9, `rift ${Math.min(...ra)}`);
  assert.equal(apart.plate[20 * grid.nx + 10], 0); assert.equal(apart.plate[20 * grid.nx + 190], 1);
});

test('plates sliding past each other raise nothing; spines add ridges; edges taper', () => {
  const slide = tectonics({ ...grid, platesList: [{ x: -5000, z: 0, vx: 0, vz: 1 }, { x: 5000, z: 0, vx: 0, vz: -1 }], rate: 1e-3, warp: 0, background: 0 });
  assert.ok(Math.max(...slide.uplift.map(Math.abs)) < 1e-12);
  const sp = tectonics({ ...grid, platesList: [{ x: -5000, z: 0, vx: 0, vz: 1 }, { x: 5000, z: 0, vx: 0, vz: -1 }], rate: 1e-3, warp: 0, background: 0, spines: [{ points: [[-8000, -1000], [-8000, 1000]], height: 0.5, width: 500 }] });
  const r = row(sp.uplift), i = Math.round((-8000 - grid.origin[0]) / grid.dx - 0.5);
  assert.ok(Math.abs(r[i] - 0.5e-3) < 0.02e-3, `spine crest ${r[i]}`);
  for (const j of [i + 3, i + 5, i + 8]) { const d = Math.abs(grid.origin[0] + (j + 0.5) * grid.dx + 8000); assert.ok(Math.abs(r[j] - 0.5e-3 * Math.exp(-((d / 500) ** 2))) < 1e-8, `spine profile at ${d} m`); }
  assert.ok(r[i + 20] < 1e-7);
  const tap = tectonics({ ...grid, platesList: two(1, -1), rate: 1e-3, background: 0.5, warp: 0, edge: 1000 });
  for (let k = 0; k < grid.nz; k++) assert.ok(tap.uplift[k * grid.nx] < 0.01 * 1e-3, "edge cells near zero");
  assert.ok(tap.uplift[20 * grid.nx + 30] > 0.4e-3);
});

test('uplift op: deterministic, layers written', async () => {
  const mk = () => graph('up', g => { const f = g.heightfield('f', { size: [8000, 8000], dx: 100 }); g.uplift('u', f, { seed: 3, plates: 6, rate: 2e-3, width: 1500 }); });
  const dir = tempDir();
  const a = (await cook(mk(), { cacheDir: dir, force: true })).values.get('u'), b = (await cook(mk(), { cacheDir: tempDir(), force: true })).values.get('u');
  const fa = a.fields.get('terrain'), fb = b.fields.get('terrain');
  for (const l of ['uplift', 'plate', 'convergence', 'boundary']) assert.ok(fa.layers.has(l), l);
  assert.deepEqual(Array.from(fa.layer('uplift')), Array.from(fb.layer('uplift')));
  assert.ok(a.detail.uplift.max > 0 && a.detail.uplift.max <= 2e-3 * 1.5);
});
