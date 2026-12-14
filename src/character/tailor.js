// The seams a garment really has, drawn on its mesh: lines on its surface (along a limb on one side of it, round a limb
// or the trunk, or through points on its front or back), and for each vertex the signed distance to the nearest one, how
// far along it, and how its seam is stitched, so a material stitches real seams only (not every border of the mesh's uv
// islands). Plain JavaScript, browser-safe, deterministic.
//
//   lineAlong(positions, { axis, dir, from, to, samples, slab, keep }) -> points
//     the surface's outermost point in `dir` at each step along a polyline axis ([p0, p1, ...], e.g. a leg's hip, knee
//     and ankle): an outer leg seam (dir: away from the body's middle), an inseam (toward it), a sleeve's underarm seam
//     dir: [x, y, z] or (t, centre) => [x, y, z]; from, to: the fraction of the axis covered; keep(i): which vertices count
//   lineAround(positions, { at, axis, samples, slab, keep }) -> points (closed): the surface's outline round an axis
//     through `at`: a waistband's seam, a cuff, a yoke round the back
//   lineThrough(positions, { points, side, samples, radius, keep }) -> points: through [x, y] points on the front (side
//     'front': the surface's front-most points there) or the back, or [x, z] points on the top ('top': the highest), the
//     curve between them sampled and put onto the surface likewise: a front pocket's scoop, a back yoke's V, a centre back
//     seam, a shoulder seam
//   smoothLine(points, passes) -> points          (a vertex-snapped line made smooth; ends kept)
//   seamField(positions, normals, seams, { reach, keep, edge }) -> Float32Array(n * 4), per vertex
//     [signed distance to the nearest seam (m; + on its stitched side), how far along that seam (m), the distance to the
//     nearest open edge (`edge[i]` when given, else reach), the seam's rows]; reach where no seam is within reach.
//     seams: [{ points, closed, rows, flip, keep }]: rows 1 or 2 (rows of topstitching on the + side), -1 or -2 (on
//     each side), 0 (a plain seam, no topstitching); the + side is to the left walking along the line with the surface's
//     normal up (flip: true turns it); keep(i): the vertices this seam is on (a garment's own)
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]);
const nrm = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const P = (positions, i) => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];

// a point at fraction t along a polyline, and the polyline's direction there
function alongPolyline(axis, t) {
  const L = []; let tot = 0;
  for (let i = 0; i < axis.length - 1; i++) { const l = len(sub(axis[i + 1], axis[i])); L.push(l); tot += l; }
  let d = Math.max(0, Math.min(1, t)) * tot;
  for (let i = 0; i < L.length; i++) {
    if (d <= L[i] || i === L.length - 1) { const u = L[i] > 0 ? Math.min(1, d / L[i]) : 0; return { c: add(axis[i], sub(axis[i + 1], axis[i]), u), a: nrm(sub(axis[i + 1], axis[i])) }; }
    d -= L[i];
  }
  return { c: axis[0], a: [0, 1, 0] };
}
// the surface's point furthest along d among the vertices in a slab across axis a at c (the three furthest, weighted, so
// the line is not stepped by the mesh's edges)
function outermost(positions, keep, c, a, d, slab) {
  const n = positions.length / 3, top = [];
  for (let i = 0; i < n; i++) {
    if (keep && !keep(i)) continue;
    const r = sub(P(positions, i), c);
    if (Math.abs(dot(r, a)) > slab) continue;
    const s = dot(r, d);
    if (top.length < 3 || s > top[2].s) { top.push({ s, i }); top.sort((x, y) => y.s - x.s); if (top.length > 3) top.pop(); }
  }
  if (!top.length) return null;
  let w = 0, p = [0, 0, 0];
  for (const { s, i } of top) { const k = Math.exp((s - top[0].s) / 0.002); w += k; p = add(p, P(positions, i), k); }
  return p.map(x => x / w);
}

export function lineAlong(positions, { axis, dir, from = 0, to = 1, samples = 48, slab = 0.012, keep = null } = {}) {
  const out = [];
  for (let s = 0; s <= samples; s++) {
    const t = from + (to - from) * s / samples, { c, a } = alongPolyline(axis, t);
    let d = typeof dir === 'function' ? dir(t, c) : dir; d = nrm(add(d, a, -dot(d, a)));
    const p = outermost(positions, keep, c, a, d, slab);
    if (p) out.push(p);
  }
  return smoothLine(out, 3);
}

export function lineAround(positions, { at, axis = [0, 1, 0], samples = 72, slab = 0.008, keep = null, up = null } = {}) {
  const a = nrm(axis), ref = up ?? (Math.abs(a[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]);
  const u = nrm(add(ref, a, -dot(ref, a))), w = cross(a, u), out = [];
  for (let s = 0; s < samples; s++) {
    const th = s / samples * Math.PI * 2, d = add(u.map(x => x * Math.cos(th)), w, Math.sin(th));
    const p = outermost(positions, keep, at, a, d, slab);
    if (p) out.push(p);
  }
  return smoothLine(out, 2, true);
}

export function lineThrough(positions, { points, side = 'front', samples = 40, radius = 0.012, keep = null } = {}) {
  // (the curve through the given [x, y] points: a Catmull-Rom spline in x and y, each sample pushed onto the surface)
  const pts = points.map(p => [p[0], p[1]]), out = [], n = positions.length / 3, sg = side === 'back' ? -1 : 1;
  // (the two coordinates given, and the one found: depth for the front and back, height for the top)
  const [ia, ib, ic] = side === 'top' ? [0, 2, 1] : [0, 1, 2];
  const cr = (p0, p1, p2, p3, t) => [0, 1].map(k => 0.5 * (2 * p1[k] + (-p0[k] + p2[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t * t + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t * t * t));
  const segs = Math.max(1, pts.length - 1), per = Math.max(2, Math.round(samples / segs));
  for (let i = 0; i < segs; i++) for (let k = 0; k < per + (i === segs - 1 ? 1 : 0); k++) {
    const t = k / per, q = pts.length === 1 ? pts[0] : cr(pts[Math.max(0, i - 1)], pts[i], pts[Math.min(pts.length - 1, i + 1)], pts[Math.min(pts.length - 1, i + 2)], t);
    let best = null, z = -Infinity, wsum = 0, acc = [0, 0, 0];
    for (let j = 0; j < n; j++) {
      if (keep && !keep(j)) continue;
      const x = positions[j * 3 + ia], y = positions[j * 3 + ib], dz = positions[j * 3 + ic] * sg;
      const d = Math.hypot(x - q[0], y - q[1]); if (d > radius) continue;
      if (dz > z) { z = dz; best = j; }
    }
    if (best == null) continue;
    // (the front-most vertices near it, weighted toward the nearest in x, y: the surface's depth there)
    for (let j = 0; j < n; j++) {
      if (keep && !keep(j)) continue;
      const x = positions[j * 3 + ia], y = positions[j * 3 + ib], dz = positions[j * 3 + ic] * sg;
      const d = Math.hypot(x - q[0], y - q[1]); if (d > radius || dz < z - 0.03) continue;
      const w = Math.exp(-((d / (radius * 0.4)) ** 2)) * Math.exp((dz - z) / 0.004); wsum += w; acc[2] += dz * w;
    }
    const o = []; o[ia] = q[0]; o[ib] = q[1]; o[ic] = (wsum > 0 ? acc[2] / wsum : z) * sg; out.push(o);
  }
  return out;
}

export function smoothLine(points, passes = 2, closed = false) {
  let p = points.map(x => x.slice());
  for (let k = 0; k < passes; k++) {
    const q = p.map(x => x.slice()), n = p.length;
    for (let i = 0; i < n; i++) {
      if (!closed && (i === 0 || i === n - 1)) continue;
      const a = p[(i - 1 + n) % n], b = p[(i + 1) % n];
      for (let c = 0; c < 3; c++) q[i][c] = p[i][c] * 0.5 + (a[c] + b[c]) * 0.25;
    }
    p = q;
  }
  return p;
}

export function seamField(positions, normals, seams, { reach = 0.05, keep = null, edge = null } = {}) {
  const n = positions.length / 3, out = new Float32Array(n * 4);
  // the seams' segments, each with its arc length at its start, in a grid of cells `reach` wide
  const segs = [], cell = reach, grid = new Map(), key = (x, y, z) => `${x},${y},${z}`;
  seams.forEach((S, si) => {
    const pts = S.points; if (!pts || pts.length < 2) return;
    let arc = 0;
    const m = S.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < m; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length], l = len(sub(b, a)); if (l < 1e-6) continue;
      const g = { a, b, l, arc, si, t: nrm(sub(b, a)) };
      segs.push(g); arc += l;
      const lo = [0, 1, 2].map(c => Math.floor((Math.min(a[c], b[c]) - reach) / cell)), hi = [0, 1, 2].map(c => Math.floor((Math.max(a[c], b[c]) + reach) / cell));
      for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) { const k = key(x, y, z); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(segs.length - 1); }
    }
  });
  for (let i = 0; i < n; i++) {
    out[i * 4] = reach; out[i * 4 + 1] = 0; out[i * 4 + 2] = edge ? edge[i] : reach; out[i * 4 + 3] = 0;
    if (keep && !keep(i)) continue;
    const p = P(positions, i), list = grid.get(key(Math.floor(p[0] / cell), Math.floor(p[1] / cell), Math.floor(p[2] / cell)));
    if (!list) continue;
    let best = null;
    for (const k of list) {
      const g = segs[k], S = seams[g.si]; if (S.keep && !S.keep(i)) continue;
      const u = Math.max(0, Math.min(g.l, dot(sub(p, g.a), g.t))), q = add(g.a, g.t, u), d = len(sub(p, q));
      if (d < reach && (!best || d < best.d)) best = { d, g, u, q };
    }
    if (!best) continue;
    const N = nrm([normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2]]), side = cross(N, best.g.t), S = seams[best.g.si];
    const sgn = (dot(sub(p, best.q), side) >= 0 ? 1 : -1) * (S.flip ? -1 : 1);
    out[i * 4] = best.d * sgn; out[i * 4 + 1] = best.g.arc + best.u; out[i * 4 + 3] = S.rows ?? 1;
  }
  return out;
}
