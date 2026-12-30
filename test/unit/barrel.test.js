// The barrel's fields (src/cache/barrel.js) and the liquid region set into the surf zone (src/solvers/liquid-surf.js).
// - A slab of particles at rest: the level set reads the distance to its surface (within a particle spacing), water inside
//   and air above; encoded and decoded it reads the same to the int8's step; velocity comes back as given.
// - Lone particles are spray, not surface; with the solver's cells, deep water the particles left out reads as water.
// - The air pocket of a section: a curl drawn by distances (a lip over a cylinder of air above water) gives the cylinder's
//   area and height, closed when the lip lands and open before; spray above the water covers nothing; the tube is followed
//   back from the peel point and stops where the pocket turns into a long flat cavity.
// - The region seeded from a shallow-water run holds the water the run has in its footprint (turned or not), and over a run
//   of waves every particle is accounted for (in, out, added, taken away) and its mean level follows the run's.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { buildBarrelFrame, encodeBarrelFrame, decodeBarrelFrame, barrelField, airPocket, tubeFrame, toHalf, fromHalf } from '../../src/cache/barrel.js';
import { getGpu, closeGpu } from '../../src/index.js';

// (the GPU before any test is declared: declared after the CPU's tests, which ran while it started, the file's after()
// closed it under the GPU's tests)
let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

// particles of water filling a box on the lattice of spacing sp (jittered a little), with a velocity
function slab(lo, hi, sp, v = [0, 0, 0], seed = 1) {
  let s = seed; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647 - 0.5) * 0.3 * sp;
  const P = [], V = [];
  for (let z = lo[2] + sp / 2; z < hi[2]; z += sp) for (let y = lo[1] + sp / 2; y < hi[1]; y += sp) for (let x = lo[0] + sp / 2; x < hi[0]; x += sp) { P.push(x + rnd(), y + rnd(), z + rnd()); V.push(...v); }
  return { P: Float32Array.from(P), V: Float32Array.from(V), n: P.length / 3 };
}

// (versions 3 and 4 as earlier writers left them, made from version 5's bytes: 4 has its layout, 3 has no radii)
const older = (e5, version) => {
  const at = 32 + 2, e = version === 4 ? e5.slice() : e5.slice(0, at + 608);   // (2 bricks in the map, one kept)
  new DataView(e.buffer).setInt32(4, version, true); return e;
};

test('version 5: the velocity once a quarter brick, its mean, read back at each of its half-grid points; the rest as version 2; versions 3 and 4 read as they lie', () => {
  const d = new Int8Array(512).map((_, q) => (q % 7) - 3), v = new Uint16Array(192), a = new Uint8Array(512).map((_, q) => q % 200);
  for (let h = 0; h < 64; h++) { const i = h & 3, j = (h >> 2) & 3, k = h >> 4; v[h * 3] = toHalf(i + 1); v[h * 3 + 1] = toHalf(-j); v[h * 3 + 2] = toHalf(2 * k); }
  const F = { header: { BX: 2, BY: 1, BZ: 1, voxel: 0.3, band: 0.6 }, map: Uint8Array.from([2, 0]), bricks: new Map([[0, { d, v, a }]]) };
  const e5 = encodeBarrelFrame(F, { version: 5 }), e2 = encodeBarrelFrame(F, { version: 2 });
  assert.equal(e5.length - e2.length, 672 - 776);
  for (const e of [e5, older(e5, 4), older(e5, 3)]) {
    const b = decodeBarrelFrame(e).bricks.get(0), b2 = decodeBarrelFrame(e2).bricks.get(0);
    assert.deepEqual([...b.d], [...d]); assert.deepEqual([...b.a], [...b2.a]);
    // (a quarter's mean: x 1.5 or 3.5, y -0.5 or -2.5, z 1 or 5; within the int8 step of the largest component, 6 / 127)
    for (let h = 0; h < 64; h++) {
      const i = h & 3, j = (h >> 2) & 3, k = h >> 4, want = [(i >> 1) * 2 + 1.5, -((j >> 1) * 2 + 0.5), (k >> 1) * 4 + 1];
      for (let c = 0; c < 3; c++) assert.ok(Math.abs(fromHalf(b.v[h * 3 + c]) - want[c]) <= 6 / 127 / 2 + 2e-3, `point ${h} component ${c}`);
    }
  }
  for (const version of [3, 4]) assert.throws(() => encodeBarrelFrame(F, { version }), /only read/);
  const later = e5.slice(); new DataView(later.buffer).setInt32(4, 6, true);
  assert.throws(() => decodeBarrelFrame(later), /version 6/);
});

test('version 5: the points in the air hold no velocity and are not counted: water at its surface moves as fast as it does', () => {
  // water 1.5 voxel layers of points deep in the lower quarters, all of it at one velocity: of a lower quarter's eight points
  // four are in the water; one of the upper quarters holds a single point's, the others none
  const u = [6, -2, 1.5], v = new Uint16Array(192), d = new Int8Array(512).fill(20), a = new Uint8Array(512);
  const put = h => u.forEach((q, c) => { v[h * 3 + c] = toHalf(q); });
  for (let h = 0; h < 64; h++) if (((h >> 2) & 3) === 0) put(h);
  put((3 * 4 + 2) * 4 + 1);
  const F = { header: { BX: 2, BY: 1, BZ: 1, voxel: 0.3, band: 0.6 }, map: Uint8Array.from([2, 0]), bricks: new Map([[0, { d, v, a }]]) };
  const b = decodeBarrelFrame(encodeBarrelFrame(F, { version: 5 })).bricks.get(0);
  for (let h = 0; h < 64; h++) {
    const i = h & 3, j = (h >> 2) & 3, k = h >> 4, holds = j < 2 || (k >= 2 && i < 2);
    u.forEach((q, c) => assert.ok(Math.abs(fromHalf(b.v[h * 3 + c]) - (holds ? q : 0)) <= 6 / 127 / 2 + 2e-3, `point ${h} component ${c}: ${fromHalf(b.v[h * 3 + c])}`));
  }
});

test('version 5: the bubbles\' Sauter radius on the half grid, its eight voxels\' combined by their air; version 4\'s read alike, version 3 has none', () => {
  const d = new Int8Array(512).map((_, q) => (q % 7) - 3), v = new Uint16Array(192).map((_, q) => toHalf((q % 5) - 2)), a = new Uint8Array(512), r = new Uint8Array(512);
  // (half-grid point h: its eight voxels hold air 10 and 30 with radii 50 and 100 (1.0 and 2.0 mm): sum a / sum (a / r)
  // = 40 / (0.2 + 0.3) = 80; point 1 no air (radius 0); the rest air 20 with radius 25)
  for (let q = 0; q < 512; q++) { const i = q & 7, j = (q >> 3) & 7, k = q >> 6, h = ((k >> 1) * 4 + (j >> 1)) * 4 + (i >> 1), c = (i & 1) + 2 * (j & 1) + 4 * (k & 1); if (h === 0) { a[q] = c < 4 ? 10 : 30; r[q] = c < 4 ? 50 : 100; } else if (h !== 1) { a[q] = 20; r[q] = 25; } }
  const F = { header: { BX: 2, BY: 1, BZ: 1, voxel: 0.3, band: 0.6 }, map: Uint8Array.from([2, 0]), bricks: new Map([[0, { d, v, a, r }]]) };
  const e5 = encodeBarrelFrame(F, { version: 5 }), b3 = decodeBarrelFrame(older(e5, 3)).bricks.get(0);
  for (const e of [e5, older(e5, 4)]) {
    const b = decodeBarrelFrame(e).bricks.get(0), at = h => b.r[((h >> 4) * 2 * 8 + ((h >> 2) & 3) * 2) * 8 + (h & 3) * 2];
    assert.deepEqual([...b.d], [...b3.d]); assert.deepEqual([...b.v], [...b3.v]); assert.deepEqual([...b.a], [...b3.a]);
    assert.equal(at(0), 80); assert.equal(at(1), 0); assert.equal(at(2), 25);
  }
  assert.equal(b3.r, undefined);
  const plain = encodeBarrelFrame({ ...F, bricks: new Map([[0, { d, v, a }]]) }, { version: 5 });
  assert.ok(decodeBarrelFrame(plain).bricks.get(0).r.every(q => q === 0), 'no radii given: none');
});

test('float16 round trip', () => {
  for (const v of [0, 1, -2.5, 0.001, 37.25, -1000]) assert.ok(Math.abs(fromHalf(toHalf(v)) - v) <= Math.abs(v) * 1e-3 + 1e-4, `${v}`);
});

test('a slab at rest: the distance to its top, encoded and decoded; velocity as given', () => {
  const sp = 0.1, { P, V, n } = slab([0, -1, 0], [2, 0, 2], sp, [1.5, 0, -0.5]);
  const f = buildBarrelFrame(P, V, n, { origin: [0, -1.2, 0], size: [2, 2, 2], voxel: 0.05, band: 0.2, spacing: sp, smooth: 0.9 });
  const F = barrelField(decodeBarrelFrame(encodeBarrelFrame(f), [0, -1.2, 0]));
  // (the surface: a particle spacing about the top particles' centres, y = -0.05; checked away from the slab's sides)
  for (const y of [0.15, 0.08, -0.1, -0.15]) {
    const d = F.distance(1, y, 1);
    assert.ok(Math.abs(d - y) < sp, `at y ${y}: distance ${d}`);
  }
  assert.ok(F.distance(1, -0.6, 1) <= -0.19, 'deep inside: -band');
  assert.ok(F.distance(1, 0.5, 1) >= 0.19, 'far above: +band');
  const s = F.sample(1, 0, 1);
  assert.ok(s.n[1] > 0.95, `normal up: ${s.n}`);
  assert.ok(Math.abs(s.u[0] - 1.5) < 0.01 && Math.abs(s.u[2] + 0.5) < 0.01, `velocity ${s.u}`);
  // encoded: smaller than a dense grid, read the same to the int8's step
  const G = barrelField(f);
  for (const y of [0.1, -0.05, -0.12]) assert.ok(Math.abs(G.distance(1, y, 1) - F.distance(1, y, 1)) < 0.2 / 127 * 2, 'decoded as built');
});

test('lone particles are spray; deep water left out reads as water by the cells', () => {
  const sp = 0.1, a = slab([0, -0.4, 0], [1, 0, 1], sp);
  const P = Float32Array.from([...a.P, 0.5, 0.8, 0.5, 0.2, 0.9, 0.7]), n = a.n + 2;
  const f = buildBarrelFrame(P, null, n, { origin: [0, -1, 0], size: [1, 2, 1], voxel: 0.05, band: 0.2, spacing: sp });
  assert.equal(f.spray.n, 2);
  assert.ok(barrelField(f).distance(0.5, 0.8, 0.5) > 0.15, 'no bead where the spray is');
  // the solver's cells (0.2 m): water up to y = 0 from y = -1; the particles only in the top 0.4 m
  const dims = [5, 10, 5], bits = new Uint8Array(Math.ceil(250 / 8));
  for (let k = 0; k < 5; k++) for (let j = 0; j < 5; j++) for (let i = 0; i < 5; i++) { const q = (k * 10 + j) * 5 + i; bits[q >> 3] |= 1 << (q & 7); }
  const g = buildBarrelFrame(a.P, null, a.n, { origin: [0, -1, 0], size: [1, 2, 1], voxel: 0.05, band: 0.2, spacing: sp, occupancy: { bits, dims, origin: [0, -1, 0], dx: 0.2 } });
  const G = barrelField(g);
  for (const y of [-0.55, -0.7, -0.9]) assert.ok(G.distance(0.5, y, 0.5) < -0.15, `water at ${y}: ${G.distance(0.5, y, 0.5)}`);
  assert.ok(G.distance(0.5, 0.3, 0.5) > 0.15, 'air above');
});

// a curl in a section: water below y = 0; a lip, a ring from radius r to r + t about (z = 0, y = c), over its top half and
// down its front to angle `reach` (radians past the top: pi lands it); spray drops above
function curl({ r = 1.5, t = 0.4, c = 1.4, reach = Math.PI }) {
  return (x, y, z) => {
    if (y < 0) return -1;
    if (Math.hypot(z - 3, y - 6) < 0.2) return -1;   // a drop of spray
    const d = Math.hypot(z, y - c), a = Math.atan2(z, y - c);   // (0 at the top, positive toward +z)
    if (d > r && d < r + t && a > -0.3 && a < reach) return -1;
    if (d > r && d < r + t && a <= -0.3 && y - c > -r) return -1;   // the face behind
    return 1;
  };
}

test('the air pocket of a section: the curl\'s cylinder, open then closed; spray covers nothing', () => {
  const open = airPocket(curl({ reach: 2.2 }), 0, { z: [-4, 4], y: [-1, 8], res: 0.05 });
  assert.ok(open && !open.closed, 'open before the lip lands');
  const shut = airPocket(curl({ reach: Math.PI }), 0, { z: [-4, 4], y: [-1, 8], res: 0.05 });
  assert.ok(shut.closed, 'closed once it has');
  assert.ok(Math.abs(shut.height - (1.4 + 1.5)) < 0.15, `height ${shut.height}`);
  assert.ok(Math.abs(shut.width - 3) < 0.2, `width ${shut.width}`);
  assert.ok(shut.area > 4 && shut.area < Math.PI * 1.5 ** 2 + 1.4 * 3, `area ${shut.area}`);
  assert.ok(shut.lip[1] > 1.4, 'the lip above the pocket');
  assert.equal(airPocket((x, y) => (y < 0 ? -1 : Math.hypot(y - 3, 0) < 0.3 ? -1 : 1), 0, { z: [-2, 2], y: [-1, 5], res: 0.05 }), null, 'a drop alone covers nothing');
});

test('the tube is followed back from the peel point, and stops at the long flat cavity behind it', () => {
  const pk = (x, tallest, width, cz = 0, height = tallest) => ({ x, tallest, width, height, centre: [x, 1, cz], lip: [x, 2.5, cz + 1], closed: false });
  const sections = [pk(0, 0.6, 12, 4, 0.8), pk(1, 2.0, 3), pk(2, 2.2, 3.2), pk(3, 2.1, 3), pk(4, 1.2, 0.6), pk(5, 0.6, 0.3), null, null];
  const T = tubeFrame(sections);
  assert.equal(T.peel, 5);
  assert.deepEqual(T.axis.map(p => p[0]), [1, 2, 3], 'from deep inside to the mouth, the flat cavity left out');
  assert.equal(T.mouth.c[0], 3);
  assert.equal(tubeFrame([null, pk(1, 0.3, 1)]).open, false);
});


// a strip of shallow water 3 m deep with a long wave running in from x = 0 (forced at its band), and a region in it
async function strip({ yaw = 0 } = {}) {
  const { createSWE } = await import('../../src/solvers/swe.js'), { createSwell } = await import('../../src/solvers/swell.js');
  const { createLiquid } = await import('../../src/solvers/liquid.js'), { coupleSurf } = await import('../../src/solvers/liquid-surf.js');
  const dx = 0.5, nx = 240, nz = 40, n = nx * nz, bed = new Float32Array(n).fill(-3), water = new Float32Array(n).fill(3), weight = new Float32Array(n);
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) weight[k * nx + i] = Math.max(0, (10 - (i + 0.5) * dx) / 10) ** 2;
  const swell = createSwell({ height: 0.5, period: 8, heading: 0, regular: 1, depth: 3 });
  const swe = createSWE(gpu.renderer, { nx, nz, dx, bed, water, order: 2, limiter: 'mc', manning: 0, origin: [0, 0], sea: { weight, mean: 0, rate: 4, level: (xz, t) => swell.tsl.level(xz, t), velocity: (xz, t) => swell.tsl.velocity(xz, t), seaOnly: true } });
  for (let f = 0; f < 60 * 12; f++) swe.step(1 / 60, 2);
  const pivot = [60, 10], ld = 0.25, L0 = [pivot[0] - 6, -3.2, pivot[1] - 4], NX = 48, NY = 22, NZ = 32;
  const height = new Float32Array((NX + 2) * (NZ + 2)).fill(-3);
  const liquid = createLiquid(gpu.renderer, { nx: NX, ny: NY, nz: NZ, dx: ld, origin: L0, particles: 600000, perCell: 8, sides: { x0: 'flow', x1: 'flow', y0: 'wall', y1: 'open', z0: 'flow', z1: 'flow' }, ground: { height, nx: NX + 2, nz: NZ + 2, dx: ld, origin: [L0[0] - ld, 0, L0[2] - ld] }, pressure: 'multigrid', cycles: 3 });
  const cp = coupleSurf(gpu.renderer, liquid, swe, { frame: { yaw, pivot }, sides: ['x0', 'x1', 'z0', 'z1'], band: 2 });
  return { swe, liquid, cp, dx, nx, L0, ld, NX, NY, NZ, pivot };
}
// the run's water in the region's footprint over the bed (the box's floor is the bed here): bilinear at the region's columns
async function footprintVolume(s, yaw) {
  const { h } = await s.swe.readback(), c = Math.cos(yaw), sn = Math.sin(yaw);
  let v = 0;
  for (let k = 0; k < s.NZ; k++) for (let i = 0; i < s.NX; i++) {
    const lx = s.L0[0] + (i + 0.5) * s.ld, lz = s.L0[2] + (k + 0.5) * s.ld, x = s.pivot[0] + (lx - s.pivot[0]) * c - (lz - s.pivot[1]) * sn, z = s.pivot[1] + (lx - s.pivot[0]) * sn + (lz - s.pivot[1]) * c;
    const fx = x / s.dx - 0.5, fz = z / s.dx - 0.5, i0 = Math.floor(fx), k0 = Math.floor(fz), tx = fx - i0, tz = fz - k0, H = (a, b) => h[(k0 + b) * s.nx + i0 + a];
    v += ((H(0, 0) * (1 - tx) + H(1, 0) * tx) * (1 - tz) + (H(0, 1) * (1 - tx) + H(1, 1) * tx) * tz) * s.ld * s.ld;
  }
  return v;
}

gpuTest('seeded from the shallow-water run: the water it holds in the footprint, turned or not', async () => {
  for (const yaw of [0, 0.7]) {
    const s = await strip({ yaw });
    s.cp.seed();
    const st = await s.liquid.stats(), want = await footprintVolume(s, yaw);
    assert.ok(Math.abs(st.volume - want) / want < 0.02, `yaw ${yaw}: seeded ${st.volume.toFixed(2)} m^3, the run's ${want.toFixed(2)} m^3`);
  }
});

gpuTest('over a run of waves every particle is accounted for, and the region\'s level follows the run\'s', async () => {
  const { fluxBetween } = await import('../../src/solvers/liquid-ocean.js');
  const s = await strip({ yaw: 0.4 });
  s.cp.seed();
  const f0 = await s.cp.ocean.flux();
  let worst = 0;
  for (let k = 0; k < 8 * 60; k++) {
    s.swe.step(1 / 60, 2); s.liquid.step(1 / 60, 'auto');
    if (k % 60 === 59) {
      await s.liquid.stats();
      const vol = (await s.liquid.stats()).volume, want = await footprintVolume(s, 0.4);
      worst = Math.max(worst, Math.abs(vol - want) / want);
    }
  }
  const f1 = await s.cp.ocean.flux(), b = fluxBetween(f0, f1, s.liquid.Vp);
  assert.equal(b.imbalance, 0, `every particle accounted for: ${JSON.stringify(b)}`);
  // (the region's water against the run's in its footprint, each second: the zone keeps them together)
  assert.ok(worst < 0.04, `the region's volume off the run's by up to ${(100 * worst).toFixed(2)} %`);
});

test('the spit: the air closed sections lose as their pockets shrink leaves at the first open section, nowhere else', async () => {
  const { tubeAir } = await import('../../src/solvers/liquid-surf.js');
  const NX = 7, NY = 10, NZ = 12, dx = 0.5, origin = [0, 0, 0];
  // each plane x: water over the floor (y 0..2), the face (z 2, y 3..7), the lip's roof (y 7..8, z 2..9); closed planes also
  // have the curtain down (z 9, y 3..6); the pocket is the air inside, its top row filled in `fill` planes
  const info = (fill, closedUpTo, openAt) => {
    const a = new Float32Array(NX * NY * NZ * 4);
    const set = (i, j, k) => { a[(i + NX * (j + NY * k)) * 4 + 1] = 1; };
    for (let i = 0; i < NX; i++) {
      if (i > openAt) continue;   // (past the mouth: no lip at all)
      for (let k = 0; k < NZ; k++) for (let j = 0; j <= 2; j++) set(i, j, k);
      for (let j = 3; j <= 8; j++) set(i, j, 2);
      for (let k = 2; k <= 9; k++) for (let j = 7; j <= 8; j++) set(i, j, k);
      if (i <= closedUpTo) for (let j = 3; j <= 6; j++) set(i, j, 9);
      if (fill && i <= closedUpTo) for (let k = 3; k <= 8; k++) set(i, 6, k);
    }
    return a;
  };
  const air = tubeAir({ NX, NY, NZ, dx, origin, U: { origin: { x: 0, y: 0, z: 0 } }, densityNode: () => 0 }, { smooth: 1e-6 });
  air.update(info(false, 3, 4), 0.1);
  assert.ok(air.sections.every(s => s.speed === 0), 'nothing moves before anything collapses');
  air.update(info(true, 3, 4), 0.1);
  // (planes 0..3 closed, each losing a row of 6 cells, 1.5 m^2, in 0.1 s; plane 4 open, its pocket 4 rows under the roof's
  // 7 columns (the curtain's column open), 7 m^2)
  const lost = 4 * 6 * dx * dx / 0.1 * dx, mouth = air.sections[4];
  assert.ok(Math.abs(mouth.speed - lost / (28 * dx * dx)) < 1e-6, `at the mouth ${mouth.speed} m/s, expected ${lost / (28 * dx * dx)}`);
  assert.ok(air.sections[3].speed > 0 && air.sections[0].speed < air.sections[3].speed, 'the flow grows along the collapsing tube');
  assert.equal(air.sections[5].speed, 0, 'nothing past the mouth');
});

test('sample: the stored field as before by default; distance "estimate" a distance where the field rises 1.6 times as fast over the surface and twice as fast under it', () => {
  // a flat surface at y = 1.13 in a 2 x 2 x 2 brick frame (0.3 m voxels, band 0.6 m), the level set's slopes: 1.6 over, 2 under
  const B = 8, BX = 2, BY = 2, BZ = 2, voxel = 0.3, band = 0.6, sc = 127 / band, y0 = 1.13, map = new Uint8Array(8).fill(2), bricks = new Map();
  const phiAt = y => { const t = y - y0; return Math.max(-band, Math.min(band, t > 0 ? 1.6 * t : 2 * t)); };
  for (let b = 0; b < 8; b++) {
    const by = Math.floor(b / BX) % BY, d = new Int8Array(512);
    for (let k = 0; k < B; k++) for (let j = 0; j < B; j++) for (let i = 0; i < B; i++) d[(k * B + j) * B + i] = Math.round(phiAt((by * B + j + 0.5) * voxel) * sc);
    bricks.set(b, { d, v: new Uint16Array(192), a: new Uint8Array(512) });
  }
  const F = { header: { BX, BY, BZ, voxel, band }, map, bricks };
  const plain = barrelField(F), est = barrelField(F, { distance: 'estimate' });
  // (within two thirds of a voxel over the surface and a third under it, to 5 cm, and always nearer than the stored field;
  // further out the trilinear field between its clamped voxels departs from a distance either way)
  for (const t of [-0.1, -0.05, 0.05, 0.1, 0.15, 0.2]) {
    const a = plain.sample(2.4, y0 + t, 2.4), b = est.sample(2.4, y0 + t, 2.4);
    assert.equal(a.d, a.phi, 'by default d is the stored field');
    assert.ok(Math.abs(b.d - t) < 0.05 && Math.abs(b.d - t) < Math.abs(b.phi - t), `the estimate at ${t} m: ${b.d.toFixed(3)} (stored ${b.phi.toFixed(3)}, gradient ${b.grad.toFixed(2)})`);
  }
  // (past the band the field is flat: the estimate leaves it as stored)
  const far = est.sample(2.4, y0 + 1.5, 2.4);
  assert.equal(far.d, far.phi);
});

test('with the solver\'s cells: a tunnel of air a metre wide between a brick\'s corners and its middle is air', () => {
  // voxels as large as the cells (0.2 m), bricks of 8: water everywhere but in cells 2 to 6 by 6 to 10, right along z
  const dx = 0.2, N = 16, dims = [N, N, N], bits = new Uint8Array(N ** 3 / 8), air = (i, j) => i >= 2 && i <= 6 && j >= 6 && j <= 10, P = [];
  for (let k = 0; k < N; k++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) if (!air(i, j)) { const q = (k * N + j) * N + i; bits[q >> 3] |= 1 << (q & 7); P.push((i + 0.5) * dx, (j + 0.5) * dx, (k + 0.5) * dx); }
  for (const pts of [P, []]) {   // (with its particles, and with all of them left out as deep water's are)
    const f = buildBarrelFrame(Float32Array.from(pts), null, pts.length / 3, { origin: [0, 0, 0], size: [3.2, 3.2, 3.2], voxel: dx, band: 0.8, spacing: dx, occupancy: { bits, dims, origin: [0, 0, 0], dx } }), F = barrelField(f);
    assert.ok(F.distance(0.9, 1.7, 1.6) > 0, `in the tunnel: ${F.distance(0.9, 1.7, 1.6)} m`); assert.ok(F.distance(2.5, 0.5, 1.6) < -0.7, 'and deep water beside it');
  }
});

test('a frame that is cut short, or says of itself what cannot be, is refused before anything is made of it', () => {
  const s = slab([0, 0, 0], [1, 0.5, 1], 0.1), good = encodeBarrelFrame(buildBarrelFrame(s.P, s.V, s.n, { origin: [0, 0, 0], size: [1, 1, 1], voxel: 0.05, band: 0.2, spacing: 0.1 }), { version: 5 });
  const bent = (edit, bytes = good) => { const b = bytes.slice(); edit(new DataView(b.buffer), b); return b; }, no = (b, why) => assert.throws(() => decodeBarrelFrame(b), why);
  assert.ok(decodeBarrelFrame(good).bricks.size > 0); assert.ok(decodeBarrelFrame(good.buffer).bricks.size > 0);
  no(good.slice(0, 20), /too short/); no(good.slice(0, 40), /holds 40 bytes/); no(good.slice(0, good.length - 1), /holds/);
  no(bent(d => [8, 12, 16].forEach(at => d.setInt32(at, 1000, true))), /holds/); no(bent(d => d.setInt32(8, -1, true)), /no frame's/); no(bent(d => [8, 12, 16].forEach(at => d.setInt32(at, 2 ** 31 - 1, true))), /no frame's/);
  no(bent(d => d.setInt32(20, -1, true)), /no frame's/); no(bent(d => d.setInt32(20, 1e7, true)), /no frame's/); no(bent(d => d.setFloat32(24, 0, true)), /voxels of 0/); no(bent(d => d.setFloat32(28, NaN, true)), /band of NaN/);
  const NB = 27, first = good.indexOf(2, 32); no(bent((d, b) => { b[32 + 1] = 7; }), /of kind 7/); no(bent((d, b) => { b[first] = 0; }), /marked as stored/);
  no(bent(d => d.setInt32(32 + NB, 9999, true)), /holds none/); no(bent(d => d.setInt32(32 + NB + 672, d.getInt32(32 + NB, true), true)), /second time/);
});
