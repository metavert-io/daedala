// glacier: the shallow-ice solver against answers known beforehand, and the crevasses and bergschrund it makes.
// 1. A slab of uniform thickness on an inclined plane: the surface speed is SIA's closed form, 2A/(n+1) (rho g tan a)^n
//    H^(n+1) + f_s (rho g H tan a)^n / H.
// 2. Ice is conserved: what the grid holds equals what it started with, plus the mass balance, less the outflow over the
//    edges, plus what clipping added back, to round-off; and clipping is a negligible share.
// 3. At steady state the flux balances: the accumulation over the glacier equals the ablation (the glacier ends inside the
//    grid), within a few per cent.
// 4. Crevasses only where the tensile stress passes the threshold, each running across sigma1's axis, Nye-deep at most.
// 5. The bergschrund lies at the head, in the accumulation zone, under steep rock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { createGlacier, strainField, RHO, GRAV, SPY } from '../../src/solvers/glacier.js';
import { tempDir } from './helpers.js';

test('a slab on an inclined plane moves at the closed-form SIA speed (creep and sliding)', () => {
  const nx = 40, nz = 40, dx = 25, tan = 0.12, Hs = 150, A = 2.4e-24, n = 3, fs = 5.7e-20, N = nx * nz;
  const bed = new Float64Array(N), H = new Float64Array(N);
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) { bed[k * nx + i] = 3000 - tan * k * dx; H[k * nx + i] = Hs; }
  const G = createGlacier({ nx, nz, dx, bed, H, A, n, fs, maxSpeed: 1e9 });
  for (let c = 0; c < N; c++) G.H[c] = Hs;   // (the solver clears the edge cells; the middle is what is measured)
  const v = G.velocity(), c = 20 * nx + 20, tau = RHO * GRAV * Hs * tan;
  const want = (2 * A / (n + 1) * tau ** n * Hs + fs * tau ** n / Hs) * SPY;
  assert.ok(Math.abs(v.uz[c] - want) / want < 1e-9 && Math.abs(v.ux[c]) < 1e-9, `uz ${v.uz[c]} m/yr, want ${want}`);
  assert.ok(Math.abs(v.ub[c] - fs * tau ** n / Hs * SPY) / v.ub[c] < 1e-9, 'sliding part');
});

// a valley falling north from a cirque, a bed step (riegel) halfway down; the glacier ends inside the grid
const valley = (g, s = {}) => {
  const bed = g.heightfield('bed', { size: [2400, 6000], dx: 20, layers: { height: '2300 + 0.11 * (z + 3000) + 0.0005 * x * x + 160 / (1 + exp(-(z - 0) / 50)) + 900 / (1 + exp(-(z - 2300) / 200))' } });
  return g.glacier('ice', bed, { ela: 3000, years: 1200, ...s });
};
let solved = null;
const solve = async () => (solved ??= (await cook(graph('gvalley', g => { g.output(valley(g)); }), { cacheDir: tempDir() })).values.get('ice'));

test('ice is conserved to round-off, and clipping is negligible', async () => {
  const out = await solve(), d = out.detail.glacier, b = d.budget;
  assert.ok(Math.abs(b.residual) < 1e-6 * Math.abs(b.balance) + 1, `residual ${b.residual} m^3 of a balance of ${b.balance}`);
  assert.ok(b.clipped < 1e-4 * d.accumulation * d.years, `clipped ${b.clipped} m^3 against ${d.accumulation * d.years} m^3 accumulated`);
});

test('at steady state the accumulation balances the ablation', async () => {
  const d = (await solve()).detail.glacier;
  assert.ok(d.steady < 2e-4, `steady ${d.steady}`);
  const net = d.accumulation + d.ablation, outRate = d.budget.outflow / d.years;
  assert.ok(Math.abs(net) / d.accumulation < 0.04, `accumulation ${d.accumulation.toFixed(0)}, ablation ${d.ablation.toFixed(0)} m^3/yr (net ${net.toFixed(0)}), outflow ${outRate.toFixed(0)}`);
  assert.ok(d.aar > 0.45 && d.aar < 0.8, `accumulation area ratio ${d.aar}`);
  assert.ok(d.tongue > 2300 + 20 && d.tongue < 3000, `the tongue at ${d.tongue} m ends inside the grid, below the ELA`);
});

test('crevasses only where the tensile stress passes the threshold, across its axis, no deeper than Nye', async () => {
  const out = await solve(), f = out.fields.get('terrain'), [nx, nz] = f.dims, dx = f.dx, ox = f.origin[0], oz = f.origin[2];
  const sig = f.layer('sigma1'), ang = f.layer('eAngle'), ice = f.layer('ice'), kind = out.prims.data('kind'), P = out.P, W = out.points.data('width'), D = out.points.data('depth');
  const near = (a, x, z) => a[Math.max(0, Math.min(nz - 1, Math.floor((z - oz) / dx))) * nx + Math.max(0, Math.min(nx - 1, Math.floor((x - ox) / dx)))];
  const bil = (a, x, z) => { let fx = (x - ox) / dx - 0.5, fz = (z - oz) / dx - 0.5; fx = Math.max(0, Math.min(nx - 1.0001, fx)); fz = Math.max(0, Math.min(nz - 1.0001, fz)); const i = Math.floor(fx), k = Math.floor(fz), u = fx - i, v = fz - k, c = k * nx + i; return (a[c] * (1 - u) + a[c + 1] * u) * (1 - v) + (a[c + nx] * (1 - u) + a[c + nx + 1] * u) * v; };
  let lines = 0, pts = 0, badStress = 0, badAngle = 0, worstAngle = 0, deep = 0;
  for (let p = 0; p < out.primCount; p++) {
    if (kind[p] === 4) continue;
    lines++;
    for (let v = out.primStart[p]; v < out.primStart[p + 1]; v++) {
      const q = out.vertPoint[v], x = P[q * 3], z = P[q * 3 + 2]; pts++;
      if (bil(sig, x, z) < 120 * 0.999) badStress++;
      if (D[q] > Math.min(bil(ice, x, z), 2 * bil(sig, x, z) * 1000 / (RHO * GRAV)) + 1e-3) deep++;
      if (v + 1 < out.primStart[p + 1]) {
        const r = out.vertPoint[v + 1], tx = P[r * 3] - x, tz = P[r * 3 + 2] - z, tl = Math.hypot(tx, tz), a = near(ang, x, z);
        // the line's direction against sigma1's axis: perpendicular (|cos| near 0)
        const c = Math.abs((tx * Math.cos(a) + tz * Math.sin(a)) / tl), deg = Math.asin(Math.min(1, c)) * 180 / Math.PI;
        worstAngle = Math.max(worstAngle, deg); if (deg > 15) badAngle++;
      }
      assert.ok(W[q] >= 0);
    }
  }
  assert.ok(lines > 20, `${lines} crevasses`);
  assert.equal(badStress, 0, `${badStress} of ${pts} crevasse points below the threshold`);
  assert.ok(badAngle / pts < 0.03, `${badAngle} of ${pts} segments more than 15 deg off perpendicular to sigma1 (worst ${worstAngle.toFixed(1)})`);
  assert.equal(deep, 0, 'no crevasse deeper than the ice or than Nye\'s depth');
  // and a crevasse field over the step: transverse and icefall crevasses there
  const byKind = out.detail.glacier.crevasses.byKind;
  assert.ok(byKind.icefall > 0 && byKind.transverse > 0, JSON.stringify(byKind));
});

test('Nye depth: the strain field\'s depth is 2 sigma1 / (rho g), clipped to the ice', () => {
  const nx = 30, nz = 30, dx = 10, N = nx * nz, H = new Float64Array(N).fill(100), ux = new Float64Array(N), uz = new Float64Array(N);
  // uniform extension along x at 0.05 /yr
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) ux[k * nx + i] = 0.05 * i * dx;
  const F = strainField({ nx, nz, dx, H, ux, uz, smooth: 0 }), c = 15 * nx + 15;
  assert.ok(Math.abs(F.e1[c] - 0.05) < 1e-9 && Math.abs(F.angle[c]) < 1e-9);
  // uniaxial in the plane, e_yy = -0.05 vertically: e_eff = 0.05 / yr, so sigma1 = (e / A)^(1/3)
  const e = 0.05 / SPY, want = 2 * 0.5 * (2.4e-24) ** (-1 / 3) * e ** (-2 / 3) * e;
  assert.ok(Math.abs(F.sigma1[c] - want) / want < 1e-9, `sigma1 ${F.sigma1[c]} Pa, want ${want}`);
  assert.ok(Math.abs(F.depth[c] - Math.min(100, 2 * want / (RHO * GRAV))) < 1e-9);
});

test('the bergschrund lies at the head: above the ELA, in the ice, under a steep bed', async () => {
  const out = await solve(), kind = out.prims.data('kind'), P = out.P, f = out.fields.get('terrain'), [nx, nz] = f.dims, dx = f.dx, ox = f.origin[0], oz = f.origin[2];
  const bed = f.layer('bed'), ice = f.layer('ice');
  let n = 0;
  for (let p = 0; p < out.primCount; p++) if (kind[p] === 4) for (let v = out.primStart[p]; v < out.primStart[p + 1]; v++) {
    const q = out.vertPoint[v], x = P[q * 3], y = P[q * 3 + 1], z = P[q * 3 + 2], c = Math.floor((z - oz) / dx) * nx + Math.floor((x - ox) / dx);
    assert.ok(y > 3000, `at ${y.toFixed(0)} m, above the ELA`); assert.ok(ice[c] > 5 && ice[c] < 80, `${ice[c].toFixed(1)} m of ice`);
    // steep bed within 3 cells uphill of the cell the line passes by (4 cells of the point: a contour lies between cells)
    let steep = false; for (let a = -4; a <= 4; a++) for (let b = -4; b <= 4; b++) { const q2 = c + b * nx + a; if (q2 - nx - 1 < 0 || q2 + nx + 1 >= nx * nz) continue; if (Math.hypot(bed[q2 + 1] - bed[q2 - 1], bed[q2 + nx] - bed[q2 - nx]) / (2 * dx) > Math.tan(30 * Math.PI / 180)) steep = true; }
    assert.ok(steep); n++;
  }
  assert.ok(n > 10, `${n} bergschrund points`);
  assert.ok(out.detail.glacier.bergschrund.plugs.length > 0);
});

test('seracs stand only where the bed is steep, in the ice, most leaning down the flow, with fresh faces and snow caps', async () => {
  const { values } = await cook(graph('gseracs', g => { g.output(g.seracs('blocks', valley(g), { slope: 22, minIce: 12 })); }), { cacheDir: tempDir() });
  const B = values.get('blocks'), d = B.detail.seracs, f = B.fields.get('terrain'), [nx, nz] = f.dims, dx = f.dx, ox = f.origin[0], oz = f.origin[2];
  const bed = f.layer('bed'), ice = f.layer('ice');
  assert.ok(d.count > 20, `${d.count} seracs`);
  assert.ok(d.minBedSlope >= 22, `the gentlest bed under a serac: ${d.minBedSlope} deg`);
  const bil = (a, x, z) => { let fx = (x - ox) / dx - 0.5, fz = (z - oz) / dx - 0.5; fx = Math.max(0, Math.min(nx - 1.0001, fx)); fz = Math.max(0, Math.min(nz - 1.0001, fz)); const i = Math.floor(fx), k = Math.floor(fz), u = fx - i, v = fz - k, c = k * nx + i; return (a[c] * (1 - u) + a[c + 1] * u) * (1 - v) + (a[c + nx] * (1 - u) + a[c + nx + 1] * u) * v; };
  for (const b of d.blocks) {
    const [x, z] = b.site, sl = Math.atan(Math.hypot(bil(bed, x + dx, z) - bil(bed, x - dx, z), bil(bed, x, z + dx) - bil(bed, x, z - dx)) / (2 * dx)) * 180 / Math.PI;
    assert.ok(sl >= 22 - 1e-6 && bil(ice, x, z) >= 12, `block ${b.id}: bed ${sl.toFixed(1)} deg, ice ${bil(ice, x, z).toFixed(1)} m`);
  }
  // most lean forward, down the flow (the valley falls toward -z); a few lean back or have toppled backward
  const fwd = d.blocks.filter(b => b.lean[1] < 0).length;
  assert.ok(fwd / d.blocks.length > 0.75, `${fwd} of ${d.blocks.length} lean down the flow`);
  assert.ok(f.layer('icefallDrop').some(v => v > 1), 'the floor between them is lowered');
  const fresh = B.prims.data('fresh'), snow = B.prims.data('snow');
  assert.ok(fresh.some(v => v > 0.9) && fresh.some(v => v === 0), 'fresh fracture faces and old surfaces');
  assert.ok(snow.filter(v => v === 1).length > d.count * 5, 'snow caps on the tops');
});

test('seracs: no lattice: block sizes vary several times over and their cells face every way', async () => {
  const { values } = await cook(graph('gseracs3', g => { g.output(g.seracs('blocks', valley(g), { slope: 22, minIce: 12 })); }), { cacheDir: tempDir() });
  const d = values.get('blocks').detail.seracs, area = d.blocks.map(b => b.size[0] * b.size[1]).sort((a, b) => a - b);
  const q = p => area[Math.floor(p * (area.length - 1))];
  assert.ok(q(0.9) / q(0.1) > 2.5, `footprints from ${q(0.1).toFixed(0)} to ${q(0.9).toFixed(0)} m^2 (10th to 90th centile)`);
  // a lattice turned to the flow has its blocks' sides along and across it; the cells of a power diagram face every way
  const flow = Math.atan2(d.flow[1], d.flow[0]), off = d.blocks.map(b => { let a = Math.abs(b.yaw - flow) % (Math.PI / 2); if (a > Math.PI / 4) a = Math.PI / 2 - a; return a; });
  const aligned = off.filter(a => a < 15 * Math.PI / 180).length / off.length;
  assert.ok(aligned < 0.6, `${(aligned * 100).toFixed(0)} % of blocks square to the flow (a lattice: nearly all)`);
  // and the spacing between neighbours varies (nearest site distances)
  const S = d.blocks.map(b => b.site), nn = S.map((p, i) => Math.min(...S.filter((_, j) => j !== i).map(q2 => Math.hypot(p[0] - q2[0], p[1] - q2[1])))), m = nn.reduce((a, v) => a + v, 0) / nn.length;
  const cv = Math.sqrt(nn.reduce((a, v) => a + (v - m) ** 2, 0) / nn.length) / m;
  assert.ok(cv > 0.2, `nearest-neighbour spacing varies by ${(cv * 100).toFixed(0)} %`);
});

test('seracs: every point of every block clear of a corridor', async () => {
  const W = 160, { values } = await cook(graph('gseracs4', g => { g.output(g.seracs('blocks', valley(g), { slope: 22, minIce: 12, corridor: [{ points: [[0, -3000], [0, 3000]], width: W }] })); }), { cacheDir: tempDir() });
  const B = values.get('blocks'), P = B.P;
  assert.ok(B.detail.seracs.count > 5, `${B.detail.seracs.count} blocks either side`);
  let near = Infinity; for (let i = 0; i < B.pointCount; i++) near = Math.min(near, Math.abs(P[i * 3]));
  assert.ok(near >= W / 2 - 1e-3, `the nearest point ${near.toFixed(2)} m from the corridor's line (its half width ${W / 2})`);
});

test('seracs: a corridor is kept clear of blocks', async () => {
  const { values } = await cook(graph('gseracs2', g => { g.output(g.seracs('blocks', valley(g), { slope: 22, minIce: 12, corridor: [{ points: [[0, -3000], [0, 3000]], width: 2400 }] })); }), { cacheDir: tempDir() });
  assert.equal(values.get('blocks').detail.seracs.count, 0);
});
