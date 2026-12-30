// A breaking wave's 3D water as fields for pages and bakes (the liquid op's region in the surf zone, src/solvers/
// liquid-surf.js): per frame, a narrow-band signed distance to the water's surface on a fine grid, the water's velocity
// beside it, and how aerated the water at the surface is, kept only in the 8^3-voxel bricks the surface passes through.
// Plain JavaScript with no Node imports: the writer runs in a bake, the reader in a page or a bake.
//
// The level set is the particles' own (Zhu and Bridson 2005, "Animating sand as a fluid", section 3): at each voxel the
// particles within the kernel's reach R, weighted by k(s) = max(0, 1 - s^2)^3 of their distance over R, give a mean
// position xbar; the distance is |x - xbar| - r, r the particles' radius (chosen: their spacing, R three spacings: FLIP's
// particles bunch and part as the water stretches, and a narrower kernel reads the gaps as holes). Negative in water.
// Inside, |x - xbar| - r goes no lower than -r; where the kernel is all but full (the point is a reach or more inside) it is
// eased on down to -band. Voxels no particle reaches read +band (air). It is kept to +-band (at least four voxels) and stored as an int8 scaled by
// the band; past the band only its sign matters, and a brick wholly inside or outside the band keeps only its sign.
// Velocity: the same weighted mean of the particles' velocities, at every second voxel along each axis (the "half" grid),
// as float16 (m/s); 0 where no particle reaches. Aeration (0..1, uint8): the share of the kernel's weight missing from
// what water at rest gives a point that far from a flat surface (rest times G, G the kernel's share under the surface, from
// the distance), so thin sheets, the lip's spray and churned water read white and the smooth face clear (a page adds the
// whitewater points' own).
//
// Frame layout (little-endian): header (int32: magic 'HWB1', version (2; all from 1 to 5 are read), BX, BY, BZ (bricks along each
// axis), count (bricks kept); float32: voxel, band), then the brick map (uint8 per brick, BX*BY*BZ: 0 air, 1 water, 2
// kept), then for each kept brick in map order its index (int32), its 512 int8 distances (x fastest), the largest
// velocity component in it (float32, m/s), its 64 velocities (half grid, x fastest; 3 int8 each, of that largest), its 64
// aerations (half grid, uint8: the mean of the eight voxels each stands for): 776 bytes a brick. (Version 1: 512 int8
// distances, 64 x 3 float16 velocities, 512 uint8 aerations, 1412 bytes. Version 5, for pages that stream frames: as 2 but
// the velocity once a quarter brick, 8 x 3 int8 (x fastest), each the mean of those of its eight half-grid points that hold
// one (0 where none does: a point in the air or past the band holds none), read back to each of the eight; then the
// bubbles' Sauter radius on the half grid, uint8, 0.02 mm a step (0: no air), each its eight voxels' (the brick's r, uint8
// a voxel) weighted by their aeration as a Sauter radius combines (sum a / sum (a / r)); decoded as r, a voxel each, as a:
// index 4 bytes at 0, distances 512 at 4, the largest component (float32) at 516, velocities 24 at 520, aerations 64 at
// 544, radii 64 at 608: 672 bytes a brick. Versions 3 (608 bytes, no radii) and 4 (as 5) are read as they lie and not
// written any more: their means counted the points that hold no velocity as standing still, so that at the surface, where
// half of them do, the water moved at about half its speed.)
//
// Before the level set the particles are smoothed and sorted (Yu and Turk 2013, section 4.2): each moves toward the weighted
// mean of its neighbours within the reach by `smooth` (0.9, theirs; the particles' bunching would otherwise read as bumps
// at their spacing), and one with fewer than `minNeighbours` (4) others within the reach is spray: left out of the surface and
// returned as points. Only the particles near the surface need be given: where none reaches, a voxel takes its sign from the
// solver's own cells (occupancy).
// buildBarrelFrame(P, V, n, { origin: [x, y, z], size: [x, y, z] (m, the box), voxel, band (m), spacing (the particles'
//   rest spacing), radius (m, default 1 spacing), reach (m, default 3 spacing), smooth, minNeighbours, occupancy ({ bits
//   (a bit a cell holding water, x fastest), dims, origin, dx }), solidAt(x, y, z) (with occupancy), air (a Float32Array of
//   the particles' entrained air, 0..1, liquid-surf's entrainedAir: the aeration is then their weighted mean, 0 clear), restWeight (the sum of k a voxel inside water at rest gets;
//   measured from the particles when not given) }) -> { header, map, bricks: Map(index -> { d: Int8Array, v: Uint16Array,
//   a: Uint8Array }), spray: { n, P, V }, stats }
// encodeBarrelFrame(frame, { version }) -> Uint8Array; decodeBarrelFrame(bytes) -> the same shape (versions 4 and 5: each brick's r too)
// barrelField(frame, { origin, distance ('stored' (default): sample's d is the stored field, trilinear; 'estimate': sample's d
//   is that over its gradient's length, a distance in metres within the band, for clearances and contact: the stored field
//   is the level set's, whose slope is not one; to 5 cm within two thirds of a voxel over the surface and a third under it,
//   further out reading further than it is: the trilinear field between voxels clamped at the band is not a distance) }) -> { sample(x, y, z) -> { d, phi (the stored field), grad (its gradient's
//   length, central differences a voxel each side), n: [x, y, z], u: [x, y, z], held (0..1: how much of the velocity's grid about there is
//   stored: it is kept only by the surface, and 0 is a place whose velocity is NOT KNOWN, its u no water at rest) }, distance(x, y, z) (the stored field),
//   aeration(x, y, z), inside(x, y, z) } (coordinates in the region's frame; trilinear; n from the distance's gradient)

export const BRICK = 8, BRICK3 = 512, HALF3 = 64;
// the share of the kernel's weight below a plane a (in kernel radii, -1..1) from its centre: the integral of (1 - u^2)^4 (the
// kernel summed over each plane across it) from -1 to a, over the whole
const UNDER = (() => { const N = 256, t = new Float64Array(N + 1); let s = 0; for (let i = 1; i <= N; i++) { const u0 = -1 + 2 * (i - 1) / N, u1 = -1 + 2 * i / N, um = (u0 + u1) / 2; s += (1 - um * um) ** 4 * (2 / N); t[i] = s; } return t.map(v => v / s); })();
export function underShare(a) { if (a <= -1) return 0; if (a >= 1) return 1; const f = (a + 1) / 2 * 256, i = Math.floor(f); return UNDER[i] + (UNDER[Math.min(256, i + 1)] - UNDER[i]) * (f - i); }
const MAGIC = 0x31425748;   // 'HWB1'

// float16 <-> float32
const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
export function toHalf(v) {
  f32[0] = v; const x = u32[0], s = (x >>> 16) & 0x8000, e = ((x >>> 23) & 0xff) - 112, m = x & 0x7fffff;
  if (e <= 0) return s;
  if (e >= 31) return s | 0x7bff;
  return s | (e << 10) | (m >>> 13);
}
export function fromHalf(h) {
  const s = h & 0x8000 ? -1 : 1, e = (h >>> 10) & 0x1f, m = h & 0x3ff;
  if (e === 0) return s * m * 2 ** -24;
  if (e === 31) return s * 65504;
  return s * (1 + m / 1024) * 2 ** (e - 15);
}

export function buildBarrelFrame(P0, V0, n0, o) {
  const air0 = o.air ?? null;   // (each particle's entrained air, 0..1: the aeration is then their weighted mean)
  const [ox, oy, oz] = o.origin, voxel = o.voxel, band = o.band, sp = o.spacing;
  const r = o.radius ?? sp, R = o.reach ?? 3 * sp, R2 = R * R, lambda = o.smooth ?? 0.9, minN = o.minNeighbours ?? 4;
  const BX = Math.ceil(o.size[0] / voxel / BRICK), BY = Math.ceil(o.size[1] / voxel / BRICK), BZ = Math.ceil(o.size[2] / voxel / BRICK), NB = BX * BY * BZ;
  const CX = Math.ceil(o.size[0] / R) + 2, CY = Math.ceil(o.size[1] / R) + 2, CZ = Math.ceil(o.size[2] / R) + 2, NCc = CX * CY * CZ;
  // particles binned in cells R across (counting sort)
  const bin = (Q, m) => {
    const cellOf = new Int32Array(m), start = new Int32Array(NCc + 1);
    for (let i = 0; i < m; i++) {
      const cx = Math.floor((Q[i * 3] - ox) / R) + 1, cy = Math.floor((Q[i * 3 + 1] - oy) / R) + 1, cz = Math.floor((Q[i * 3 + 2] - oz) / R) + 1;
      if (cx < 0 || cy < 0 || cz < 0 || cx >= CX || cy >= CY || cz >= CZ) { cellOf[i] = -1; continue; }
      const c = (cz * CY + cy) * CX + cx; cellOf[i] = c; start[c + 1]++;
    }
    for (let c = 0; c < NCc; c++) start[c + 1] += start[c];
    const fill = start.slice(0, NCc), order = new Int32Array(start[NCc]);
    for (let i = 0; i < m; i++) if (cellOf[i] >= 0) order[fill[cellOf[i]]++] = i;
    return { start, order };
  };
  // the kernel centres (Yu and Turk 2013, section 4.2): each particle moved toward the weighted mean of its neighbours
  // within R (weight 1 - (d / R)^3) by lambda, which flattens the particles' noise without moving the mean surface; a particle
  // with fewer than minNeighbours others within R is spray, not surface (returned apart)
  const B0 = bin(P0, n0), Pc = new Float32Array(n0 * 3), lone = new Uint8Array(n0);
  let nl = 0;
  for (let i = 0; i < n0; i++) {
    const x = P0[i * 3], y = P0[i * 3 + 1], z = P0[i * 3 + 2], cx = Math.floor((x - ox) / R) + 1, cy = Math.floor((y - oy) / R) + 1, cz = Math.floor((z - oz) / R) + 1;
    let sw = 0, mx = 0, my = 0, mz = 0, nb = 0;
    for (let dz = -1; dz <= 1; dz++) { const zz = cz + dz; if (zz < 0 || zz >= CZ) continue;
      for (let dy = -1; dy <= 1; dy++) { const yy = cy + dy; if (yy < 0 || yy >= CY) continue;
        for (let dxx = -1; dxx <= 1; dxx++) { const xx = cx + dxx; if (xx < 0 || xx >= CX) continue;
          const c = (zz * CY + yy) * CX + xx;
          for (let q = B0.start[c]; q < B0.start[c + 1]; q++) {
            const j = B0.order[q]; if (j === i) continue;
            const ex = P0[j * 3] - x, ey = P0[j * 3 + 1] - y, ez = P0[j * 3 + 2] - z, d2 = ex * ex + ey * ey + ez * ez;
            if (d2 >= R2) continue;
            const w = 1 - Math.sqrt(d2 / R2) ** 3; nb++; sw += w; mx += w * P0[j * 3]; my += w * P0[j * 3 + 1]; mz += w * P0[j * 3 + 2];
          }
        }
      }
    }
    if (nb < minN) { lone[i] = 1; nl++; }
    const k = sw > 0 ? lambda : 0;
    Pc[i * 3] = sw > 0 ? (1 - k) * x + k * mx / sw : x; Pc[i * 3 + 1] = sw > 0 ? (1 - k) * y + k * my / sw : y; Pc[i * 3 + 2] = sw > 0 ? (1 - k) * z + k * mz / sw : z;
  }
  // the surface's particles (smoothed centres, velocities) and the spray (as they were)
  const n = n0 - nl, P = new Float32Array(n * 3), V = V0 ? new Float32Array(n * 3) : null, spray = { n: nl, P: new Float32Array(nl * 3), V: V0 ? new Float32Array(nl * 3) : null };
  const AIR = air0 ? new Float32Array(n) : null;
  for (let i = 0, a = 0, b = 0; i < n0; i++) {
    if (lone[i]) { for (let c = 0; c < 3; c++) { spray.P[b * 3 + c] = P0[i * 3 + c]; if (V0) spray.V[b * 3 + c] = V0[i * 3 + c]; } b++; }
    else { for (let c = 0; c < 3; c++) { P[a * 3 + c] = Pc[i * 3 + c]; if (V0) V[a * 3 + c] = V0[i * 3 + c]; } if (AIR) AIR[a] = air0[i]; a++; }
  }
  const { start, order } = bin(P, n);
  const count = c => start[c + 1] - start[c];
  // where no particle reaches: water or air by the solver's own cells (o.occupancy: { bits, dims, origin, dx }: a bit a cell
  // holding water), else air
  // With occupancy, each of the solver's cells is water, solid (o.solidAt(x, y, z) at its centre: counted as water, so the
  // level set runs on into the bed rather than closing over it) or air, and how many cells it lies from air (0..3,
  // Chebyshev): a voxel two cells or more from air is deep water (-band), whatever particles were left out there.
  const occ = o.occupancy, OD = occ?.dims;
  const cellAt = occ ? (x, y, z) => {
    const i = Math.floor((x - occ.origin[0]) / occ.dx), j = Math.floor((y - occ.origin[1]) / occ.dx), k = Math.floor((z - occ.origin[2]) / occ.dx);
    return i < 0 || j < 0 || k < 0 || i >= OD[0] || j >= OD[1] || k >= OD[2] ? -1 : (k * OD[1] + j) * OD[0] + i;
  } : null;
  let fromAir = null;
  if (occ) {
    const N = OD[0] * OD[1] * OD[2], air = new Uint8Array(N), solidAt = o.solidAt ?? (() => false);
    for (let k = 0; k < OD[2]; k++) for (let j = 0; j < OD[1]; j++) for (let i = 0; i < OD[0]; i++) {
      const q = (k * OD[1] + j) * OD[0] + i;
      air[q] = (occ.bits[q >> 3] >> (q & 7)) & 1 || solidAt(occ.origin[0] + (i + 0.5) * occ.dx, occ.origin[1] + (j + 0.5) * occ.dx, occ.origin[2] + (k + 0.5) * occ.dx) ? 0 : 1;
    }
    // (outside the grid: air above its top, the sea round its other sides)
    fromAir = new Uint8Array(N).fill(3);
    for (let q = 0; q < N; q++) if (air[q]) fromAir[q] = 0;
    for (let d = 1; d <= 2; d++) {
      const prev = fromAir.slice();
      for (let k = 0; k < OD[2]; k++) for (let j = 0; j < OD[1]; j++) for (let i = 0; i < OD[0]; i++) {
        const q = (k * OD[1] + j) * OD[0] + i; if (prev[q] < 3) continue;
        let near = d === 1 && j === OD[1] - 1;
        for (let c = -1; c <= 1 && !near; c++) for (let bb = -1; bb <= 1 && !near; bb++) for (let aa = -1; aa <= 1 && !near; aa++) {
          const ii = i + aa, jj = j + bb, kk = k + c;
          if (ii < 0 || jj < 0 || kk < 0 || ii >= OD[0] || jj >= OD[1] || kk >= OD[2]) continue;
          if (prev[(kk * OD[1] + jj) * OD[0] + ii] === d - 1) near = true;
        }
        if (near) fromAir[q] = d;
      }
    }
  }
  const waterAt = occ ? (x, y, z) => { const q = cellAt(x, y, z); return q >= 0 && fromAir[q] > 0; } : () => false;
  const deepAt = occ ? (x, y, z) => { const q = cellAt(x, y, z); return q >= 0 && fromAir[q] >= 2; } : () => false;
  // the kernel's sum for water at rest (a voxel deep inside), unless given: from the particles' spacing, below
  let rest = o.restWeight;
  // per brick: how full the cells about it are. A brick whose cells, dilated by the band and the reach, are all full is
  // water; one with none holding a particle is air; the rest are computed
  const full = (R / sp) ** 3, pad = band + R;
  const map = new Uint8Array(NB), bricks = new Map();
  const cellRange = (lo, hi, axis) => [Math.max(0, Math.floor((lo - [ox, oy, oz][axis]) / R) + 1), Math.min([CX, CY, CZ][axis] - 1, Math.floor((hi - [ox, oy, oz][axis]) / R) + 1)];
  const work = [];
  for (let bz = 0; bz < BZ; bz++) for (let by = 0; by < BY; by++) for (let bx = 0; bx < BX; bx++) {
    const b = (bz * BY + by) * BX + bx, lo = [ox + bx * BRICK * voxel, oy + by * BRICK * voxel, oz + bz * BRICK * voxel], span = BRICK * voxel;
    const [x0, x1] = cellRange(lo[0] - pad, lo[0] + span + pad, 0), [y0, y1] = cellRange(lo[1] - pad, lo[1] + span + pad, 1), [z0, z1] = cellRange(lo[2] - pad, lo[2] + span + pad, 2);
    let any = false, allFull = true;
    for (let cz = z0; cz <= z1; cz++) for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) {
      const m = count((cz * CY + cy) * CX + cx); if (m > 0) any = true; if (m < 0.55 * full) allFull = false;
    }
    // (with occupancy: a brick whose every cell lies deep in water is water, all of them asked, or a pocket of air between its
    // corners and its centre would be filled; one without particles is what its middle is, unless a cell of it is not)
    if (occ) {
      const from = lo.map((v, c) => Math.floor((v - occ.origin[c]) / occ.dx + 1e-6)), to = lo.map((v, c) => Math.ceil((v + span - occ.origin[c]) / occ.dx - 1e-6) - 1), middle = waterAt(lo[0] + span / 2, lo[1] + span / 2, lo[2] + span / 2);
      let deep = true, one = true;
      for (let k = from[2]; k <= to[2] && (deep || one); k++) for (let j = from[1]; j <= to[1] && (deep || one); j++) for (let i = from[0]; i <= to[0]; i++) {
        const out = i < 0 || j < 0 || k < 0 || i >= OD[0] || j >= OD[1] || k >= OD[2], far = out ? -1 : fromAir[(k * OD[1] + j) * OD[0] + i];
        if (far < 2) deep = false;
        if (!out && (far > 0) !== middle) one = false;
      }
      if (deep) { map[b] = 1; continue; }
      if (!any && (one || !middle)) { map[b] = middle ? 1 : 0; continue; }
      work.push(b); continue;
    }
    if (!any) { map[b] = waterAt(lo[0] + span / 2, lo[1] + span / 2, lo[2] + span / 2) ? 1 : 0; continue; }
    if (allFull) { map[b] = 1; continue; }
    work.push(b);
  }
  const kernelAt = (x, y, z, out) => {
    const cx = Math.floor((x - ox) / R) + 1, cy = Math.floor((y - oy) / R) + 1, cz = Math.floor((z - oz) / R) + 1;
    let sw = 0, mx = 0, my = 0, mz = 0, vx = 0, vy = 0, vz = 0, ma = 0;
    for (let dz = -1; dz <= 1; dz++) { const zz = cz + dz; if (zz < 0 || zz >= CZ) continue;
      for (let dy = -1; dy <= 1; dy++) { const yy = cy + dy; if (yy < 0 || yy >= CY) continue;
        for (let dxx = -1; dxx <= 1; dxx++) { const xx = cx + dxx; if (xx < 0 || xx >= CX) continue;
          const c = (zz * CY + yy) * CX + xx;
          for (let q = start[c]; q < start[c + 1]; q++) {
            const i = order[q], ex = P[i * 3] - x, ey = P[i * 3 + 1] - y, ez = P[i * 3 + 2] - z, d2 = ex * ex + ey * ey + ez * ez;
            if (d2 >= R2) continue;
            const s = 1 - d2 / R2, w = s * s * s;
            sw += w; mx += w * P[i * 3]; my += w * P[i * 3 + 1]; mz += w * P[i * 3 + 2];
            if (V) { vx += w * V[i * 3]; vy += w * V[i * 3 + 1]; vz += w * V[i * 3 + 2]; }
            if (AIR) ma += w * AIR[i];
          }
        }
      }
    }
    out[0] = sw; out[1] = mx; out[2] = my; out[3] = mz; out[4] = vx; out[5] = vy; out[6] = vz; out[7] = ma;
  };
  const tmp = new Float64Array(8);
  // (water at rest: particles a spacing apart, one per sp^3, each weighing (1 - d^2/R^2)^3 within R: the kernel's integral,
  // 4 pi R^3 16/315, over sp^3)
  if (!rest) rest = 4 * Math.PI * (R / sp) ** 3 * 16 / 315;
  const scale = 127 / band;
  let kept = 0;
  for (const b of work) {
    const bx = b % BX, by = Math.floor(b / BX) % BY, bz = Math.floor(b / (BX * BY));
    const d = new Int8Array(BRICK3), v = new Uint16Array(HALF3 * 3), a = new Uint8Array(BRICK3);
    let inside = 0, outside = 0;
    for (let k = 0; k < BRICK; k++) for (let j = 0; j < BRICK; j++) for (let i = 0; i < BRICK; i++) {
      const x = ox + ((bx * BRICK + i) + 0.5) * voxel, y = oy + ((by * BRICK + j) + 0.5) * voxel, z = oz + ((bz * BRICK + k) + 0.5) * voxel;
      kernelAt(x, y, z, tmp);
      const sw = tmp[0], q = (k * BRICK + j) * BRICK + i;
      let phi = waterAt(x, y, z) ? -band : band;
      if (deepAt(x, y, z)) phi = -band;
      else if (sw > 0) {
        phi = Math.hypot(x - tmp[1] / sw, y - tmp[2] / sw, z - tmp[3] / sw) - r;
        // (inside, |x - xbar| - r saturates at -r: where the kernel is all but full the point is deep, so the distance is
        // eased on down to -band as it fills, smoothstep(0.85, 0.99) of its share of the weight water at rest gives it)
        const full = Math.min(1, sw / rest), e = Math.max(0, Math.min(1, (full - 0.85) / 0.14));
        if (e > 0) phi = Math.min(phi, -band * e * e * (3 - 2 * e));
      }
      phi = Math.max(-band, Math.min(band, phi));
      d[q] = Math.round(phi * scale);
      if (d[q] <= -127) inside++; else if (d[q] >= 127) outside++;
      // (the weight water at rest gives a point at this distance from a flat surface: its top particles' centres r under phi's zero)
      const expect = rest * underShare(-(phi + r) / R);
      a[q] = sw > 0 ? Math.round(255 * Math.max(0, Math.min(1, AIR ? tmp[7] / sw : 1 - sw / Math.max(expect, 0.05 * rest)))) : 0;
      if (V && (i & 1) === 0 && (j & 1) === 0 && (k & 1) === 0 && sw > 0) {
        const h = ((k >> 1) * 4 + (j >> 1)) * 4 + (i >> 1);
        v[h * 3] = toHalf(tmp[4] / sw); v[h * 3 + 1] = toHalf(tmp[5] / sw); v[h * 3 + 2] = toHalf(tmp[6] / sw);
      }
    }
    if (inside === BRICK3) { map[b] = 1; continue; }
    if (outside === BRICK3) { map[b] = 0; continue; }
    map[b] = 2; bricks.set(b, { d, v, a }); kept++;
  }
  return { header: { BX, BY, BZ, voxel, band, origin: [ox, oy, oz] }, map, bricks, spray, stats: { kept, computed: work.length, rest, particles: n, spray: nl } };
}

export function encodeBarrelFrame(f, { version = 2 } = {}) {
  if (version === 3 || version === 4) throw new Error(`encodeBarrelFrame: version ${version} is only read: its speeds counted the points in the air as water standing still. Write 5`);
  if (![1, 2, 5].includes(version)) throw new Error(`encodeBarrelFrame: version is 1, 2 or 5, got ${version}`);
  const { BX, BY, BZ, voxel, band } = f.header, NB = BX * BY * BZ, count = f.bricks.size;
  const per = version === 1 ? 4 + BRICK3 + HALF3 * 6 + BRICK3 : version === 5 ? 4 + BRICK3 + 4 + 24 + HALF3 + HALF3 : 4 + BRICK3 + 4 + HALF3 * 3 + HALF3;
  const bytes = new Uint8Array(32 + NB + count * per), dv = new DataView(bytes.buffer);
  dv.setInt32(0, MAGIC, true); dv.setInt32(4, version, true); dv.setInt32(8, BX, true); dv.setInt32(12, BY, true); dv.setInt32(16, BZ, true); dv.setInt32(20, count, true);
  dv.setFloat32(24, voxel, true); dv.setFloat32(28, band, true);
  bytes.set(f.map, 32);
  let at = 32 + NB;
  for (let b = 0; b < NB; b++) {
    if (f.map[b] !== 2) continue;
    const k = f.bricks.get(b);
    dv.setInt32(at, b, true); at += 4;
    bytes.set(new Uint8Array(k.d.buffer, k.d.byteOffset, BRICK3), at); at += BRICK3;
    if (version === 1) {
      for (let q = 0; q < HALF3 * 3; q++) { dv.setUint16(at, k.v[q], true); at += 2; }
      bytes.set(k.a, at); at += BRICK3;
    } else {
      // (version 2: the velocities as int8 over the brick's largest component, the aeration on the half grid, the mean of
      // the eight voxels each stands for)
      let m = 0; const vf = new Float32Array(HALF3 * 3);
      for (let q = 0; q < HALF3 * 3; q++) { vf[q] = fromHalf(k.v[q]); m = Math.max(m, Math.abs(vf[q])); }
      dv.setFloat32(at, m, true); at += 4;
      if (version === 5) {
        // (a quarter brick's eight half-grid points as one: the mean of those that hold a velocity)
        for (let Q = 0; Q < 8; Q++) {
          const sum = [0, 0, 0]; let n = 0;
          for (let e = 0; e < 8; e++) { const h = ((2 * (Q >> 2) + (e >> 2)) * 4 + 2 * ((Q >> 1) & 1) + ((e >> 1) & 1)) * 4 + 2 * (Q & 1) + (e & 1), u = vf.subarray(h * 3, h * 3 + 3); if (!u[0] && !u[1] && !u[2]) continue; n++; for (let c = 0; c < 3; c++) sum[c] += u[c]; }
          for (let c = 0; c < 3; c++) { dv.setInt8(at, n ? Math.round(sum[c] / n / m * 127) : 0); at++; }
        }
      } else for (let q = 0; q < HALF3 * 3; q++) { dv.setInt8(at, m > 0 ? Math.round(vf[q] / m * 127) : 0); at++; }
      for (let h = 0; h < HALF3; h++) {
        const i = (h & 3) * 2, j = ((h >> 2) & 3) * 2, kk = (h >> 4) * 2; let sum = 0;
        for (let c = 0; c < 8; c++) sum += k.a[((kk + (c >> 2)) * BRICK + j + ((c >> 1) & 1)) * BRICK + i + (c & 1)];
        bytes[at++] = Math.round(sum / 8);
      }
      if (version === 5) for (let h = 0; h < HALF3; h++) {
        // (the bubbles' Sauter radius, its eight voxels' combined by their air)
        const i = (h & 3) * 2, j = ((h >> 2) & 3) * 2, kk = (h >> 4) * 2; let sa = 0, sar = 0;
        if (k.r) for (let c = 0; c < 8; c++) { const q = ((kk + (c >> 2)) * BRICK + j + ((c >> 1) & 1)) * BRICK + i + (c & 1), a = k.a[q], r = k.r[q]; if (a > 0 && r > 0) { sa += a; sar += a / r; } }
        bytes[at++] = sar > 0 ? Math.min(255, Math.max(1, Math.round(sa / sar))) : 0;
      }
    }
  }
  return bytes;
}

export function decodeBarrelFrame(bytes, origin = [0, 0, 0]) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (u8.byteLength < 32) throw new Error(`decodeBarrelFrame: a frame of ${u8.byteLength} bytes is too short`);
  if (dv.getInt32(0, true) !== MAGIC) throw new Error('decodeBarrelFrame: not a barrel frame');
  const version = dv.getInt32(4, true);
  if (!(version >= 1 && version <= 5)) throw new Error(`decodeBarrelFrame: version ${version} is not one this reader knows (1 to 5)`);
  const BX = dv.getInt32(8, true), BY = dv.getInt32(12, true), BZ = dv.getInt32(16, true), count = dv.getInt32(20, true), voxel = dv.getFloat32(24, true), band = dv.getFloat32(28, true);
  // (what the header says, held to the bytes there are before anything is made of it)
  const NB = BX * BY * BZ, per = 4 + BRICK3 + (version === 1 ? HALF3 * 6 + BRICK3 : 4 + (version === 2 ? HALF3 * 3 : 24) + HALF3 * (version >= 4 ? 2 : 1));
  if (!(BX > 0 && BY > 0 && BZ > 0 && Number.isSafeInteger(NB) && count >= 0 && count <= NB)) throw new Error(`decodeBarrelFrame: a header of ${BX} x ${BY} x ${BZ} bricks, ${count} of them stored, is no frame's`);
  if (!(voxel > 0 && voxel < Infinity && band > 0 && band < Infinity)) throw new Error(`decodeBarrelFrame: voxels of ${voxel} m and a band of ${band} m are no frame's`);
  if (32 + NB + count * per > u8.byteLength) throw new Error(`decodeBarrelFrame: the header says ${NB} bricks, ${count} of them stored, but the frame holds ${u8.byteLength} bytes`);
  let stored = 0; for (let b = 0; b < NB; b++) { const m = u8[32 + b]; if (m > 2) throw new Error(`decodeBarrelFrame: brick ${b} is of kind ${m}, not 0, 1 or 2`); if (m === 2) stored++; }
  if (stored !== count) throw new Error(`decodeBarrelFrame: ${stored} bricks are marked as stored, the header says ${count}`);
  const map = u8.slice(32, 32 + NB), bricks = new Map();
  let at = 32 + NB;
  for (let c = 0; c < count; c++) {
    const b = dv.getInt32(at, true); at += 4;
    if (map[b] !== 2 || bricks.has(b)) throw new Error(`decodeBarrelFrame: a brick stored for place ${b}, ${bricks.has(b) ? 'for the second time' : 'which holds none'}`);
    const d = new Int8Array(u8.buffer.slice(u8.byteOffset + at, u8.byteOffset + at + BRICK3)); at += BRICK3;
    const v = new Uint16Array(HALF3 * 3);
    let a;
    if (version === 1) {
      for (let q = 0; q < HALF3 * 3; q++) { v[q] = dv.getUint16(at, true); at += 2; }
      a = u8.slice(at, at + BRICK3); at += BRICK3;
    } else {
      const m = dv.getFloat32(at, true); at += 4;
      if (version >= 3) {
        for (let h = 0; h < HALF3; h++) { const Q = (((h >> 4) >> 1) * 2 + (((h >> 2) & 3) >> 1)) * 2 + ((h & 3) >> 1); for (let c = 0; c < 3; c++) v[h * 3 + c] = toHalf(dv.getInt8(at + Q * 3 + c) / 127 * m); }
        at += 24;
      } else for (let q = 0; q < HALF3 * 3; q++) { v[q] = toHalf(dv.getInt8(at) / 127 * m); at++; }
      a = new Uint8Array(BRICK3);
      for (let q = 0; q < BRICK3; q++) { const i = q & 7, j = (q >> 3) & 7, k = q >> 6; a[q] = u8[at + ((k >> 1) * 4 + (j >> 1)) * 4 + (i >> 1)]; }
      at += HALF3;
      if (version >= 4) {
        const r = new Uint8Array(BRICK3);
        for (let q = 0; q < BRICK3; q++) { const i = q & 7, j = (q >> 3) & 7, k = q >> 6; r[q] = u8[at + ((k >> 1) * 4 + (j >> 1)) * 4 + (i >> 1)]; }
        at += HALF3;
        bricks.set(b, { d, v, a, r });
        continue;
      }
    }
    bricks.set(b, { d, v, a });
  }
  return { header: { BX, BY, BZ, voxel, band, origin, version }, map, bricks };
}

// (the least gradient a distance estimate divides by: below it the field is flat, past the band (chosen))
export const GRAD_FLOOR = 0.5;
export function barrelField(frame, o = {}) {
  const { BX, BY, BZ, voxel, band } = frame.header, origin = o.origin ?? frame.header.origin ?? [0, 0, 0], NXv = BX * BRICK, NYv = BY * BRICK, NZv = BZ * BRICK;
  const estimate = o.distance === 'estimate';
  const { map, bricks } = frame, scale = band / 127;
  // the distance at voxel (i, j, k), clamped to the grid
  const dAt = (i, j, k) => {
    i = Math.min(NXv - 1, Math.max(0, i)); j = Math.min(NYv - 1, Math.max(0, j)); k = Math.min(NZv - 1, Math.max(0, k));
    const b = ((k >> 3) * BY + (j >> 3)) * BX + (i >> 3), m = map[b];
    if (m === 0) return band; if (m === 1) return -band;
    return bricks.get(b).d[((k & 7) * BRICK + (j & 7)) * BRICK + (i & 7)] * scale;
  };
  const aAt = (i, j, k) => {
    i = Math.min(NXv - 1, Math.max(0, i)); j = Math.min(NYv - 1, Math.max(0, j)); k = Math.min(NZv - 1, Math.max(0, k));
    const b = ((k >> 3) * BY + (j >> 3)) * BX + (i >> 3);
    return map[b] === 2 ? bricks.get(b).a[((k & 7) * BRICK + (j & 7)) * BRICK + (i & 7)] / 255 : 0;
  };
  // the velocity at half-grid point (i, j, k) (voxel 2i, 2j, 2k): undefined when not held
  const vAt = (i, j, k, out) => {
    const I = Math.min(NXv - 2, Math.max(0, 2 * i)), J = Math.min(NYv - 2, Math.max(0, 2 * j)), K = Math.min(NZv - 2, Math.max(0, 2 * k));
    const b = ((K >> 3) * BY + (J >> 3)) * BX + (I >> 3);
    if (map[b] !== 2) return false;
    const v = bricks.get(b).v, h = (((K & 7) >> 1) * 4 + ((J & 7) >> 1)) * 4 + ((I & 7) >> 1);
    out[0] = fromHalf(v[h * 3]); out[1] = fromHalf(v[h * 3 + 1]); out[2] = fromHalf(v[h * 3 + 2]);
    return out[0] !== 0 || out[1] !== 0 || out[2] !== 0;
  };
  const tri = (get, x, y, z) => {
    const fx = (x - origin[0]) / voxel - 0.5, fy = (y - origin[1]) / voxel - 0.5, fz = (z - origin[2]) / voxel - 0.5;
    const i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz), tx = fx - i, ty = fy - j, tz = fz - k;
    const c00 = get(i, j, k) * (1 - tx) + get(i + 1, j, k) * tx, c10 = get(i, j + 1, k) * (1 - tx) + get(i + 1, j + 1, k) * tx;
    const c01 = get(i, j, k + 1) * (1 - tx) + get(i + 1, j, k + 1) * tx, c11 = get(i, j + 1, k + 1) * (1 - tx) + get(i + 1, j + 1, k + 1) * tx;
    return (c00 * (1 - ty) + c10 * ty) * (1 - tz) + (c01 * (1 - ty) + c11 * ty) * tz;
  };
  const distance = (x, y, z) => tri(dAt, x, y, z);
  const vtmp = [0, 0, 0]; let heldShare = 0;
  const velocity = (x, y, z) => {
    // the half grid's points about (x, y, z), weighted trilinearly; those holding none left out
    const fx = (x - origin[0]) / (2 * voxel) - 0.25, fy = (y - origin[1]) / (2 * voxel) - 0.25, fz = (z - origin[2]) / (2 * voxel) - 0.25;
    const i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz), tx = fx - i, ty = fy - j, tz = fz - k;
    let sw = 0; const u = [0, 0, 0];
    for (let c = 0; c < 8; c++) {
      const a = c & 1, b = (c >> 1) & 1, d = c >> 2, w = (a ? tx : 1 - tx) * (b ? ty : 1 - ty) * (d ? tz : 1 - tz);
      if (w > 0 && vAt(i + a, j + b, k + d, vtmp)) { sw += w; u[0] += w * vtmp[0]; u[1] += w * vtmp[1]; u[2] += w * vtmp[2]; }
    }
    heldShare = sw;
    return sw > 0 ? u.map(v => v / sw) : u;
  };
  return {
    voxel, band, origin, dims: [NXv, NYv, NZv],
    distance, inside: (x, y, z) => distance(x, y, z) < 0, aeration: (x, y, z) => tri(aAt, x, y, z),
    sample(x, y, z) {
      const phi = distance(x, y, z), e = voxel;
      const g = [distance(x + e, y, z) - distance(x - e, y, z), distance(x, y + e, z) - distance(x, y - e, z), distance(x, y, z + e) - distance(x, y, z - e)];
      const l = Math.hypot(...g), grad = l / (2 * e);
      // (distance: 'estimate': phi over its gradient's length, a distance where the stored field is steeper or gentler than
      // one (the level set's own falls to -band within about a voxel under the surface and rises about 1.6 times as fast as
      // the distance over it); where the gradient all but vanishes (past the band, GRAD_FLOOR) phi as stored; never past
      // the band)
      const d = estimate && grad >= GRAD_FLOOR && Math.abs(phi) < band ? Math.max(-band, Math.min(band, phi / grad)) : phi;
      const u = velocity(x, y, z);
      return { d, phi, grad, n: g.map(v => v / (l || 1)), u, held: heldShare };
    },
  };
}

// ---- the tube: the air pocket under the lip, section by section across the wave
// A section is the plane across the region at one place along it (x, in the region's frame). Its water body is the water
// joined to the ground (spray and drops apart from it cover nothing); its covered air is the air with the body above it in
// its column and the body or the ground below it (y up): what the lip hangs over. The pocket is the largest connected piece of
// it (4-neighbours, at `res`), closed when the lip has landed (no path from it to the open air within the section), open
// before. Per section: { x, area (m^2), width, height (its extents across and up), tallest (its tallest column: the most a
// rider can stand), centre: [x, y, z] (its centroid), floor (its lowest point's y), lip: [x, y, z] (the water bounding it
// from above that reaches furthest across, +z: the lip's tip or, landed, the curtain's foot), closed }, or null.
// airPocket(distance(x, y, z), x, { z: [z0, z1], y: [y0, y1], res (0.1), bedAt(x, z) (solid below; default none) })
export function airPocket(distance, x, o) {
  const h = o.res ?? 0.1, [z0, z1] = o.z, [y0, y1] = o.y, NZ = Math.round((z1 - z0) / h), NY = Math.round((y1 - y0) / h), bedAt = o.bedAt ?? (() => -Infinity);
  // per cell: 0 air, 1 water, 2 ground
  const g = new Uint8Array(NZ * NY);
  for (let k = 0; k < NZ; k++) {
    const z = z0 + (k + 0.5) * h, b = bedAt(x, z);
    for (let j = 0; j < NY; j++) { const y = y0 + (j + 0.5) * h; g[k * NY + j] = y < b ? 2 : distance(x, y, z) < 0 ? 1 : 0; }
  }
  // the water body: the water joined (4-neighbours) to the ground or the section's floor; water apart from it (spray, drops,
  // a splash's sheet torn off) covers nothing
  const body = new Uint8Array(NZ * NY), stack0 = [];
  for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) { const c = k * NY + j; if (g[c] === 1 && (j === 0 || g[c - 1] === 2)) { body[c] = 1; stack0.push(c); } }
  while (stack0.length) {
    const c = stack0.pop(), k = Math.floor(c / NY), j = c % NY;
    for (const [dk, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const kk = k + dk, jj = j + dj; if (kk < 0 || kk >= NZ || jj < 0 || jj >= NY) continue; const q = kk * NY + jj; if (g[q] === 1 && !body[q]) { body[q] = 1; stack0.push(q); } }
  }
  for (let c = 0; c < NZ * NY; c++) if (g[c] === 1 && !body[c]) g[c] = 0;
  // covered air: air with the water body above it in its column and the body or the ground below it
  const cov = new Uint8Array(NZ * NY);
  for (let k = 0; k < NZ; k++) {
    let below = false;
    const above = new Uint8Array(NY); let w = false;
    for (let j = NY - 1; j >= 0; j--) { if (g[k * NY + j] === 1) w = true; above[j] = w ? 1 : 0; }
    for (let j = 0; j < NY; j++) { const c = k * NY + j; if (g[c] !== 0) below = true; else if (below && above[j]) cov[c] = 1; }
  }
  const seen = new Uint8Array(NZ * NY); let best = null;
  for (let s0 = 0; s0 < NZ * NY; s0++) {
    if (!cov[s0] || seen[s0]) continue;
    const stack = [s0], cells = []; seen[s0] = 1; let open = false;
    while (stack.length) {
      const c = stack.pop(); cells.push(c);
      const k = Math.floor(c / NY), j = c % NY;
      for (const [dk, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const kk = k + dk, jj = j + dj; if (kk < 0 || kk >= NZ || jj < 0 || jj >= NY) { open = true; continue; }
        const q = kk * NY + jj;
        if (g[q] === 0 && !cov[q]) open = true;
        if (cov[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
      }
    }
    if (!best || cells.length > best.cells.length) best = { cells, open };
  }
  if (!best || best.cells.length < 4) return null;
  let zmin = Infinity, zmax = -Infinity, ymin = Infinity, ymax = -Infinity, zs = 0, ys = 0;
  const cols = new Map();
  for (const c of best.cells) {
    const k = Math.floor(c / NY), j = c % NY, z = z0 + (k + 0.5) * h, y = y0 + (j + 0.5) * h;
    zmin = Math.min(zmin, z); zmax = Math.max(zmax, z); ymin = Math.min(ymin, y); ymax = Math.max(ymax, y); zs += z; ys += y;
    const col = cols.get(k) ?? { n: 0, top: -1 }; col.n++; col.top = Math.max(col.top, j); cols.set(k, col);
  }
  // the lip: over each of the pocket's columns the water just above its top; the one furthest across
  let lip = null;
  for (const [k, col] of cols) { const j = col.top + 1; if (j < NY && g[k * NY + j] === 1 && (!lip || k > lip[0])) lip = [k, j]; }
  const m = best.cells.length, r = v => +v.toFixed(3);
  return {
    x: r(x), area: r(m * h * h), width: r(zmax - zmin + h), height: r(ymax - ymin + h), tallest: r(Math.max(...[...cols.values()].map(c => c.n)) * h),
    centre: [r(x), r(ys / m), r(zs / m)], floor: r(ymin - h / 2), lip: lip ? [r(x), r(y0 + (lip[1] + 0.5) * h), r(z0 + (lip[0] + 0.5) * h)] : null, closed: !best.open,
  };
}

// The tube in one frame from its sections (airPocket at each of xs, in order along the peel, +x). The sections are joined
// into chains: neighbours whose pockets go on, each standing `throwing` m (0.5) or more, the centre within `jump` m (1.5)
// across of the last one's, and none a long flat cavity (as wide as more than `flat` (3) times its height plus 2 m: behind
// the tube the curtain that landed and its splash-up leave long low pockets of air under a sheet of water, which no one
// rides). The tube is the chain with the most sections whose pocket stands `stand` m (1.5, chosen: a rider crouched on a
// board) or more and is `room` m (1, chosen: a board and a body) or more across; those sections are the tube, its mouth
// the furthest along, and the chain's own furthest section the peel point (the lip just thrown). -> { open (a tube exists),
// axis: [[x, y, z]...] (from deep inside to the mouth), size: [[w, h]...], tallest: [...], closed: [...], mouth: { c, n:
// [1, 0, 0] (the region's frame), w, h } | null, lip: [[x, y, z]...], peel: x | null, sections }
export function tubeFrame(sections, { stand = 1.5, room = 1, throwing = 0.5, jump = 1.5, flat = 3 } = {}) {
  const goes = s => s && s.tallest >= throwing && s.width <= flat * s.height + 2;
  const chains = []; let cur = [];
  for (const s of sections) {
    const last = cur[cur.length - 1];
    if (goes(s) && (!last || Math.abs(s.centre[2] - last.centre[2]) <= jump)) cur.push(s);
    else { if (cur.length) chains.push(cur); cur = goes(s) ? [s] : []; }
  }
  if (cur.length) chains.push(cur);
  const none = { open: false, axis: [], size: [], tallest: [], closed: [], mouth: null, lip: [], peel: null, sections };
  if (!chains.length) return none;
  const rideable = ch => ch.filter(s => s.tallest >= stand && s.width >= room);
  let best = chains[0];
  for (const ch of chains) if (rideable(ch).length > rideable(best).length || (rideable(ch).length === rideable(best).length && ch.length > best.length)) best = ch;
  const run = rideable(best), peel = best[best.length - 1].x;
  if (run.length < 2) return { ...none, peel };
  const last = run[run.length - 1];
  return {
    open: true, axis: run.map(s => s.centre), size: run.map(s => [s.width, s.height]), tallest: run.map(s => s.tallest), closed: run.map(s => s.closed),
    mouth: { c: last.centre, n: [1, 0, 0], w: last.width, h: last.height }, lip: run.map(s => s.lip).filter(Boolean), peel, sections,
  };
}
