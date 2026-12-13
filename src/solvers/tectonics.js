// Tectonic uplift from plates: Voronoi plates, each moving at its own velocity; where two plates converge a mountain belt
// rises along their boundary, where they pull apart a rift sinks. Plain JavaScript (runs in Node and in a page).
//
// tectonics({ nx, nz, dx, origin: [x0, z0], seed, plates, rate, width, warp, rift, background, edge, spines })
//   plates      number of plates (their seeds are scattered over an area 1.6 times the grid, so boundaries cross it)
//   rate        uplift (m/yr) of a head-on collision at full plate speed (the belt's crest)
//   width       half-width (m) of a mountain belt (Gaussian), varied along the belt
//   warp        how far (m) plate boundaries wander from straight Voronoi edges (fBm domain warp)
//   rift        subsidence of a divergent boundary, as a share of rate
//   background  uplift everywhere, as a share of rate (a slowly rising craton; 0 for none)
//   edge        metres over which uplift fades to zero at the grid's edges (0: none), so held edges do not tear
//   spines      drawn ridges: [{ points: [[x, z], ...], height (share of rate), width (m) }]
// -> { uplift: Float32Array (m/yr), plate: Uint8Array (index), convergence: Float32Array (closing speed at the nearest
//      boundary, -1..1 of the fastest possible), boundary: Float32Array (m to the nearest plate boundary), plates: [...] }
//
// The boundary distance is the distance to the bisector of the two nearest plate seeds (exact for straight Voronoi edges,
// measured in the warped space). Convergence is (v1 - v2) . n, n the unit vector from this cell's plate seed to the other's.
import { rng, fbm3 } from '../rand.js';

export function makePlates({ seed = 1, plates = 8, extent }) {
  const r = rng(seed * 7919 + 13), [x0, z0, x1, z1] = extent, out = [];
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, sx = (x1 - x0) * 0.8, sz = (z1 - z0) * 0.8;
  for (let p = 0; p < plates; p++) {
    const a = r() * Math.PI * 2, s = 0.35 + 0.65 * r();
    out.push({ x: cx + (r() - 0.5) * 2 * sx, z: cz + (r() - 0.5) * 2 * sz, vx: Math.cos(a) * s, vz: Math.sin(a) * s });
  }
  return out;
}

function segDist(px, pz, ax, az, bx, bz) {
  const ex = bx - ax, ez = bz - az, l2 = ex * ex + ez * ez;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * ex + (pz - az) * ez) / l2)) : 0;
  return Math.hypot(px - ax - ex * t, pz - az - ez * t);
}
export function polylineDistance(points, x, z) {
  if (points.length === 1) return Math.hypot(x - points[0][0], z - points[0][1]);
  let d = Infinity;
  for (let k = 0; k + 1 < points.length; k++) d = Math.min(d, segDist(x, z, points[k][0], points[k][1], points[k + 1][0], points[k + 1][1]));
  return d;
}

export function tectonics(o) {
  const { nx, nz, dx } = o, [x0, z0] = o.origin ?? [-(nx * dx) / 2, -(nz * dx) / 2];
  const seed = o.seed ?? 1, rate = o.rate ?? 1e-3, width = o.width ?? 3000, warp = o.warp ?? 2500, rift = o.rift ?? 0.3, bg = o.background ?? 0.05, edge = o.edge ?? 0;
  const W = nx * dx, H = nz * dx;
  const plates = o.platesList ?? makePlates({ seed, plates: o.plates ?? 8, extent: [x0, z0, x0 + W, z0 + H] });
  const N = nx * nz, uplift = new Float32Array(N), plate = new Uint8Array(N), convergence = new Float32Array(N), boundary = new Float32Array(N);
  const spines = (o.spines ?? []).filter(s => s.points?.length);
  // the warp and the along-belt variation are smooth: evaluate them on a coarse lattice and interpolate (the noise is costly)
  const step = Math.max(1, Math.round(250 / dx)), cnx = Math.ceil(nx / step) + 2, cnz = Math.ceil(nz / step) + 2;
  const wx = new Float32Array(cnx * cnz), wz = new Float32Array(cnx * cnz);
  const fs = 1 / (warp > 0 ? Math.max(warp * 3, 4000) : 4000);
  for (let k = 0; k < cnz; k++) for (let i = 0; i < cnx; i++) {
    const x = x0 + i * step * dx, z = z0 + k * step * dx, c = k * cnx + i;
    wx[c] = warp * fbm3(x * fs, 1.7, z * fs, { seed: seed + 101, octaves: 4 });
    wz[c] = warp * fbm3(x * fs, 5.3, z * fs, { seed: seed + 202, octaves: 4 });
  }
  const lerp2 = (a, fi, fk) => { const i = Math.min(cnx - 2, Math.floor(fi)), k = Math.min(cnz - 2, Math.floor(fk)), u = fi - i, v = fk - k, c = k * cnx + i; return (a[c] * (1 - u) + a[c + 1] * u) * (1 - v) + (a[c + cnx] * (1 - u) + a[c + cnx + 1] * u) * v; };
  let vmax = 0; for (const p of plates) for (const q of plates) vmax = Math.max(vmax, Math.hypot(p.vx - q.vx, p.vz - q.vz));
  vmax ||= 1;
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
    const c = k * nx + i, x = x0 + (i + 0.5) * dx, z = z0 + (k + 0.5) * dx, fi = (i + 0.5) / step, fk = (k + 0.5) / step;
    const px = x + lerp2(wx, fi, fk), pz = z + lerp2(wz, fi, fk);
    let a = 0, b = 1, da = Infinity, db = Infinity;
    for (let p = 0; p < plates.length; p++) {
      const d = (plates[p].x - px) ** 2 + (plates[p].z - pz) ** 2;
      if (d < da) { db = da; b = a; da = d; a = p; } else if (d < db) { db = d; b = p; }
    }
    const A = plates[a], B = plates[b], ex = B.x - A.x, ez = B.z - A.z, el = Math.hypot(ex, ez) || 1, nxv = ex / el, nzv = ez / el;
    const sd = (px - (A.x + B.x) / 2) * nxv + (pz - (A.z + B.z) / 2) * nzv, dist = Math.abs(sd);
    const conv = ((A.vx - B.vx) * nxv + (A.vz - B.vz) * nzv) / vmax;
    let u = bg;
    if (dist < width * 4) {
      // the belt's width and height vary along it (sampled where the cell projects onto the boundary, so a cross-section
      // through the belt sees one value)
      const v = fbm3((px - nxv * sd) / 7000, 9.1, (pz - nzv * sd) / 7000, { seed: seed + 303, octaves: 3 }), w = width * (0.75 + 0.5 * (v * 0.5 + 0.5));
      if (conv > 0) u += conv * Math.exp(-((dist / w) ** 2)) * (0.55 + 0.9 * Math.max(0, v + 0.5));
      else u += rift * conv * Math.exp(-((dist / (w * 0.6)) ** 2));
    }
    for (const s of spines) { const d = polylineDistance(s.points, x, z), sw = s.width ?? width * 0.7; u += (s.height ?? 1) * Math.exp(-((d / sw) ** 2)); }
    if (edge > 0) { const e = Math.min(x - x0, x0 + W - x, z - z0, z0 + H - z); u *= Math.max(0, Math.min(1, e / edge)) ** 2 * (3 - 2 * Math.max(0, Math.min(1, e / edge))); }
    uplift[c] = rate * u; plate[c] = a; convergence[c] = conv; boundary[c] = dist;
  }
  return { uplift, plate, convergence, boundary, plates };
}
