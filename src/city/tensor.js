// Street directions as a tensor field (Chen, Esch, Wonka, Mueller & Zhang 2008, "Interactive procedural street modeling").
// A 2D symmetric traceless tensor l [cos 2t, sin 2t; sin 2t, -cos 2t] has eigenvectors at angle t (major) and t + 90 deg
// (minor), with no sign: a street has no arrow. Basis fields (a grid at an angle, a radial pattern round a centre, the run
// of a line such as a coast, a river or one you draw, the contours of the ground) are summed with weights that fall off
// with distance, so a grid bends where it meets the river and turns to follow the slope. Streets are streamlines of the
// major and minor eigenvector fields, traced evenly spaced (after Jobard & Lefer 1997): each new line starts a set distance
// from the others and stops when it comes too close to one of its own family, leaves the buildable land or meets a
// degenerate point. Browser-safe.
import { distToPolyline } from './geom2.js';
import { bilinear } from './route.js';

export class TensorField {
  constructor() { this.bases = []; }
  // a grid at angle (radians, the major direction); size: decay radius (m) round center, or Infinity for everywhere
  grid({ angle = 0, center = [0, 0], size = Infinity, weight = 1 } = {}) { this.bases.push({ type: 'grid', angle, center, size, weight }); return this; }
  // radial round center: major lines run out from it, minor lines are rings
  radial({ center = [0, 0], size = 500, weight = 1 } = {}) { this.bases.push({ type: 'radial', center, size, weight }); return this; }
  // along a polyline (coast, river, a drawn stroke): major lines run parallel to it near it
  line({ points, size = 200, weight = 1, closed = false } = {}) {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const p of points) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); }
    this.bases.push({ type: 'line', points, size, weight, closed, box: [x0 - 3 * size, z0 - 3 * size, x1 + 3 * size, z1 + 3 * size] }); return this;
  }
  // the ground's contours (major along them) where the slope passes minSlope (m/m): a height grid
  contours({ height, weight = 1, minSlope = 0.04 } = {}) { this.bases.push({ type: 'height', height, weight, minSlope }); return this; }

  // the summed tensor at (x, z): [a, b] = l (cos 2t, sin 2t)
  at(x, z) {
    let a = 0, b = 0;
    for (const B of this.bases) {
      let w = B.weight, t;
      if (B.type === 'grid') { if (Number.isFinite(B.size)) { const d = Math.hypot(x - B.center[0], z - B.center[1]); w *= Math.exp(-((d / B.size) ** 2)); } t = B.angle; }
      else if (B.type === 'radial') { const dx = x - B.center[0], dz = z - B.center[1], d = Math.hypot(dx, dz); w *= Math.exp(-((d / B.size) ** 2)); if (d < 1e-6) continue; t = Math.atan2(dz, dx); }
      else if (B.type === 'line') {
        if (x < B.box[0] || z < B.box[1] || x > B.box[2] || z > B.box[3]) continue;
        const q = distToPolyline(x, z, B.points, B.closed); w *= Math.exp(-((q.d / B.size) ** 2)); if (w < 1e-4) continue;
        const p0 = B.points[q.i], p1 = B.points[(q.i + 1) % B.points.length]; t = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
      } else {
        const H = B.height, e = H.dx;
        const gx = (bilinear(H, x + e, z) - bilinear(H, x - e, z)) / (2 * e), gz = (bilinear(H, x, z + e) - bilinear(H, x, z - e)) / (2 * e), s = Math.hypot(gx, gz);
        if (s < B.minSlope * 0.5) continue;
        w *= Math.min(1, (s - B.minSlope * 0.5) / B.minSlope); t = Math.atan2(gz, gx) + Math.PI / 2;
      }
      if (w < 1e-6) continue;
      a += w * Math.cos(2 * t); b += w * Math.sin(2 * t);
    }
    return [a, b];
  }
  // unit eigenvector of a family (0 major, 1 minor) at (x, z), and the tensor's size (0 at a degenerate point)
  dir(x, z, family = 0) {
    const [a, b] = this.at(x, z), l = Math.hypot(a, b), t = Math.atan2(b, a) / 2 + (family ? Math.PI / 2 : 0);
    return [Math.cos(t), Math.sin(t), l];
  }
}

// a grid of points for nearness tests
class PointGrid {
  constructor(cell) { this.cell = cell; this.m = new Map(); }
  key(x, z) { return (Math.floor(x / this.cell) + 32768) * 65536 + (Math.floor(z / this.cell) + 32768); }
  add(x, z, id) { const k = this.key(x, z); let l = this.m.get(k); if (!l) this.m.set(k, (l = [])); l.push(x, z, id); }
  // is any point (other than those of line `skip`) within r?
  near(x, z, r, skip = -1) {
    const c = this.cell, i0 = Math.floor((x - r) / c), i1 = Math.floor((x + r) / c), j0 = Math.floor((z - r) / c), j1 = Math.floor((z + r) / c);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const l = this.m.get((i + 32768) * 65536 + (j + 32768)); if (!l) continue;
      for (let q = 0; q < l.length; q += 3) if (l[q + 2] !== skip && (l[q] - x) ** 2 + (l[q + 1] - z) ** 2 < r * r) return true;
    }
    return false;
  }
}

// What a kept streamline holds a point, in 4-byte words: its [x, z], its entry in the nearness grid and its share of the
// seeds it sets off (one every so many points)
const STREAMLINE_WORDS = 28;

// Evenly spaced streamlines of both families. Options:
//   seeds: [[x, z]] to start from; dsep (m between lines of a family, or [major, minor]); dtest (stop when a line comes this
//   close to another of its family, default dsep / 2); step (m, default dsep / 12); domain ((x, z) => true where streets
//   may run); maxLength (m); minLength (lines shorter are dropped); maxLines; existing: [{ points, family }] lines already
//   there (main roads, older streets) that new lines keep away from; degenerate (tensor size below which lines stop); mem
//   (an account, { reserve(words, what) }: a node's, geo/limits.js nodeMemory) each line's points are counted against before
//   they are kept, STREAMLINE_WORDS a point (none: nothing is counted).
// Returns { lines: [{ points: [[x, z]], family }] }.
export function traceStreamlines(field, o = {}) {
  const dsepA = Array.isArray(o.dsep) ? o.dsep : [o.dsep ?? 100, o.dsep ?? 100];
  const dtestA = dsepA.map(d => o.dtest ? (Array.isArray(o.dtest) ? o.dtest : [o.dtest, o.dtest]) : [d * 0.5, d * 0.5]).map((v, f) => v[f]);
  const step = o.step ?? Math.min(...dsepA) / 12, domain = o.domain ?? (() => true), maxLength = o.maxLength ?? 5000, minLength = o.minLength ?? Math.min(...dsepA) * 0.5;
  const maxLines = o.maxLines ?? 2000, degenerate = o.degenerate ?? 1e-3;
  const grids = [new PointGrid(Math.max(dsepA[0], 1) / 2), new PointGrid(Math.max(dsepA[1], 1) / 2)];
  const lines = [];
  for (const e of o.existing ?? []) { const id = -2 - lines.length; for (let i = 0; i < e.points.length; i++) { const p = e.points[i]; grids[e.family ?? 0].add(p[0], p[1], id); if (e.both) grids[1 - (e.family ?? 0)].add(p[0], p[1], id); } }
  const queues = [[], []];
  for (const s of o.seeds ?? []) { queues[0].push(s); queues[1].push(s); }
  // one direction from a seed: RK4 on the eigenvector field, kept pointing the way it set off
  const march = (x, z, fam, sign, id) => {
    const pts = []; let [dx, dz] = field.dir(x, z, fam); dx *= sign; dz *= sign;
    let L = 0;
    const d = (px, pz, rx, rz) => { const [ex, ez, l] = field.dir(px, pz, fam); const s = ex * rx + ez * rz >= 0 ? 1 : -1; return [ex * s, ez * s, l]; };
    for (let n = 0; n < maxLength / step; n++) {
      const k1 = d(x, z, dx, dz); if (k1[2] < degenerate) break;
      const k2 = d(x + k1[0] * step / 2, z + k1[1] * step / 2, k1[0], k1[1]), k3 = d(x + k2[0] * step / 2, z + k2[1] * step / 2, k1[0], k1[1]), k4 = d(x + k3[0] * step, z + k3[1] * step, k1[0], k1[1]);
      let mx = (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]) / 6, mz = (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]) / 6; const ml = Math.hypot(mx, mz) || 1; mx /= ml; mz /= ml;
      const nx = x + mx * step, nz = z + mz * step;
      if (!domain(nx, nz)) break;
      if (grids[fam].near(nx, nz, dtestA[fam], id)) { pts.push([nx, nz]); break; }   // run up to the neighbour (a junction)
      // closing on itself: a loop
      if (L > 4 * dsepA[fam] && pts.length > 8 && Math.hypot(nx - pts[0][0], nz - pts[0][1]) < step * 1.5) { pts.push(pts[0]); break; }
      pts.push([nx, nz]); L += step; x = nx; z = nz; dx = mx; dz = mz;
    }
    return pts;
  };
  const trace = (sx, sz, fam) => {
    const id = lines.length;
    if (!domain(sx, sz) || grids[fam].near(sx, sz, dsepA[fam])) return null;
    const fwd = march(sx, sz, fam, 1, id), back = march(sx, sz, fam, -1, id);
    const pts = [...back.reverse(), [sx, sz], ...fwd];
    let L = 0; for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (L < minLength) return null;
    o.mem?.reserve(pts.length * STREAMLINE_WORDS, "the streamlines' points");
    for (const p of pts) grids[fam].add(p[0], p[1], id);
    lines.push({ points: pts, family: fam, length: L });
    // new seeds: either side at dsep for its own family; points on it for the other family
    const every = Math.max(1, Math.round(dsepA[fam] / step)), other = 1 - fam, every2 = Math.max(1, Math.round(dsepA[other] / step));
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], tx = b[0] - a[0], tz = b[1] - a[1], tl = Math.hypot(tx, tz) || 1;
      if (i % every === 0) for (const s of [1, -1]) queues[fam].push([pts[i][0] - tz / tl * dsepA[fam] * s, pts[i][1] + tx / tl * dsepA[fam] * s]);
      if (i % every2 === Math.floor(every2 / 2)) queues[other].push(pts[i]);
    }
    return lines[lines.length - 1];
  };
  let fam = 0, idle = 0;
  while (lines.length < maxLines && idle < 2) {
    const q = queues[fam]; let made = false;
    while (q.length) { const s = q.shift(); if (trace(s[0], s[1], fam)) { made = true; break; } }
    idle = made ? 0 : idle + 1; fam = 1 - fam;
  }
  return { lines };
}
