// Plane geometry on the ground (x, z) for the city modules. Browser-safe (no Node imports).
// A polygon is an array of [x, z] points, not repeating the first; positive signed area = counter-clockwise when x points
// right and z points up the page (the maths convention: z plays the role of y). Polylines are arrays of [x, z] too.

export const EPS = 1e-9;

// The work counter the polygon work of the city modules (straight skeletons, ear clipping, smallest boxes) is held to while
// an op cooks: an op's geo/limits.js workCounter, set for the length of one call by withPolygonWork; none for a page, which
// counts nothing. Each counts its pairs of vertices (a vertex against an edge, a segment against another) before it does
// them, so one polygon of very many corners cannot run on for hours. A pair is about what the skeleton's network costs to
// check a segment against another (some 10 to 30 ns); a smallest box's pair, far cheaper, counts as a sixteenth.
export let polygonTally = null;
export function withPolygonWork(tally, fn) {
  const before = polygonTally; polygonTally = tally;
  try { return fn(); } finally { polygonTally = before; }
}

export function signedArea(poly) {
  let a = 0;
  for (let i = 0, n = poly.length; i < n; i++) { const p = poly[i], q = poly[(i + 1) % n]; a += p[0] * q[1] - q[0] * p[1]; }
  return a / 2;
}
export const area = poly => Math.abs(signedArea(poly));
export const ccw = poly => (signedArea(poly) < 0 ? poly.slice().reverse() : poly);

export function centroid(poly) {
  let a = 0, cx = 0, cz = 0;
  for (let i = 0, n = poly.length; i < n; i++) {
    const p = poly[i], q = poly[(i + 1) % n], c = p[0] * q[1] - q[0] * p[1];
    a += c; cx += (p[0] + q[0]) * c; cz += (p[1] + q[1]) * c;
  }
  if (Math.abs(a) < EPS) { let x = 0, z = 0; for (const p of poly) { x += p[0]; z += p[1]; } return [x / poly.length, z / poly.length]; }
  return [cx / (3 * a), cz / (3 * a)];
}

export function bbox(pts) {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const p of pts) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < z0) z0 = p[1]; if (p[1] > z1) z1 = p[1]; }
  return [x0, z0, x1, z1];
}

// even-odd rule
export function pointInPolygon(x, z, poly) {
  let inside = false;
  for (let i = 0, n = poly.length, j = n - 1; i < n; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > z) !== (b[1] > z) && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

// proper intersection of segments ab and cd: { t (along ab), u (along cd), x, z } or null (parallel or apart)
export function segIntersect(a, b, c, d) {
  const rx = b[0] - a[0], rz = b[1] - a[1], sx = d[0] - c[0], sz = d[1] - c[1], den = rx * sz - rz * sx;
  if (Math.abs(den) < EPS * (Math.hypot(rx, rz) * Math.hypot(sx, sz) + EPS)) return null;
  const qx = c[0] - a[0], qz = c[1] - a[1], t = (qx * sz - qz * sx) / den, u = (qx * rz - qz * rx) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { t, u, x: a[0] + rx * t, z: a[1] + rz * t };
}

// where two lines meet (point + direction each): [x, z] or null if parallel
export function lineIntersect(p, d, q, e) {
  const den = d[0] * e[1] - d[1] * e[0];
  if (Math.abs(den) < 1e-12) return null;
  const t = ((q[0] - p[0]) * e[1] - (q[1] - p[1]) * e[0]) / den;
  return [p[0] + d[0] * t, p[1] + d[1] * t];
}

// distance from point to segment ab, and the parameter of the nearest point
export function distToSegment(x, z, a, b) {
  const dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz;
  let t = L2 > 0 ? ((x - a[0]) * dx + (z - a[1]) * dz) / L2 : 0;
  t = Math.max(0, Math.min(1, t));
  const px = a[0] + dx * t, pz = a[1] + dz * t;
  return { d: Math.hypot(x - px, z - pz), t, x: px, z: pz };
}

export function distToPolyline(x, z, line, closed = false) {
  let best = { d: Infinity, i: -1, t: 0, x: 0, z: 0 };
  const n = line.length, m = closed ? n : n - 1;
  for (let i = 0; i < m; i++) { const r = distToSegment(x, z, line[i], line[(i + 1) % n]); if (r.d < best.d) best = { ...r, i }; }
  return best;
}

// Sutherland-Hodgman against the half-plane n . p <= c (convex or monotone polygons; a concave polygon cut into several
// pieces comes back joined by zero-width bridges: use splitByLine for those)
export function clipHalfPlane(poly, nx, nz, c) {
  const out = [], n = poly.length;
  if (!n) return out;
  for (let i = 0; i < n; i++) {
    const p = poly[i], q = poly[(i + 1) % n], sp = nx * p[0] + nz * p[1] - c, sq = nx * q[0] + nz * q[1] - c;
    if (sp <= 0) out.push(p);
    if ((sp < 0 && sq > 0) || (sp > 0 && sq < 0)) { const t = sp / (sp - sq); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
  }
  return dedupe(out);
}

// drop repeated points (within tol) and the closing repeat
export function dedupe(poly, tol = 1e-9) {
  const out = [];
  for (const p of poly) { const l = out[out.length - 1]; if (!l || Math.abs(l[0] - p[0]) > tol || Math.abs(l[1] - p[1]) > tol) out.push(p); }
  while (out.length > 1 && Math.abs(out[0][0] - out[out.length - 1][0]) <= tol && Math.abs(out[0][1] - out[out.length - 1][1]) <= tol) out.pop();
  return out;
}

// Split a simple polygon (convex or not) by the infinite line through p along d. Returns { left: [polys], right: [polys] }
// (left: cross(d, x - p) > 0). Every piece keeps the polygon's orientation. Vertices lying on the line are handled by moving
// the line a hair (1e-9 of the polygon's size), which never changes an area by more than that.
export function splitByLine(poly, p, d) {
  const L = Math.hypot(d[0], d[1]); if (!L) return { left: [poly], right: [] };
  const dx = d[0] / L, dz = d[1] / L, size = Math.max(1e-9, ...bbox(poly).map(Math.abs));
  let off = 0, s;
  for (let attempt = 0; attempt < 8; attempt++) {
    s = poly.map(v => dx * (v[1] - p[1]) - dz * (v[0] - p[0]) - off);
    if (s.every(v => Math.abs(v) > 1e-12 * size)) break;
    off += size * 1e-9 * (attempt + 1);
  }
  const n = poly.length, ring = [], cross = [];   // ring entries: { p, k (crossing index or -1) }
  for (let i = 0; i < n; i++) {
    ring.push({ p: poly[i], k: -1, side: s[i] > 0 ? 1 : -1 });
    const j = (i + 1) % n;
    if ((s[i] > 0) !== (s[j] > 0)) {
      const t = s[i] / (s[i] - s[j]), q = [poly[i][0] + (poly[j][0] - poly[i][0]) * t, poly[i][1] + (poly[j][1] - poly[i][1]) * t];
      cross.push({ at: ring.length, along: q[0] * dx + q[1] * dz });
      ring.push({ p: q, k: cross.length - 1, side: 0 });
    }
  }
  if (!cross.length) return s[0] > 0 ? { left: [poly], right: [] } : { left: [], right: [poly] };
  // along the line, crossings pair up: in, out, in, out
  const sorted = cross.map((c, k) => k).sort((a, b) => cross[a].along - cross[b].along), partner = new Array(cross.length);
  for (let k = 0; k + 1 < sorted.length; k += 2) { partner[sorted[k]] = sorted[k + 1]; partner[sorted[k + 1]] = sorted[k]; }
  const seen = new Uint8Array(ring.length), left = [], right = [];
  for (let start = 0; start < ring.length; start++) {
    if (seen[start] || ring[start].k >= 0) continue;
    const piece = [], side = ring[start].side;
    let i = start, guard = 0;
    while (guard++ < ring.length * 2 + 4) {
      if (i === start && piece.length) break;
      seen[i] = 1; piece.push(ring[i].p);
      if (ring[i].k >= 0) {
        const j = cross[partner[ring[i].k]].at; piece.push(ring[j].p); seen[j] = 1; i = (j + 1) % ring.length;
      } else i = (i + 1) % ring.length;
    }
    const pc = dedupe(piece);
    if (pc.length >= 3) (side > 0 ? left : right).push(pc);
  }
  return { left, right };
}

export function convexHull(pts) {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], hi = [];
  for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (hi.length >= 2 && cr(hi[hi.length - 2], hi[hi.length - 1], q) <= 0) hi.pop(); hi.push(q); }
  return lo.slice(0, -1).concat(hi.slice(0, -1));
}

// the smallest-area rectangle round the points (one side always lies along a hull edge): centre, unit axis u (the long
// side), half length and half width
export function minAreaRect(pts) {
  polygonTally?.add(pts.length * Math.log2(pts.length + 2) / 16);
  const h = convexHull(pts);
  polygonTally?.add(h.length * h.length / 16);
  let best = null;
  for (let i = 0; i < h.length; i++) {
    const a = h[i], b = h[(i + 1) % h.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (L < 1e-12) continue;
    const ux = (b[0] - a[0]) / L, uz = (b[1] - a[1]) / L;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const q of h) { const u = q[0] * ux + q[1] * uz, v = -q[0] * uz + q[1] * ux; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    const A = (u1 - u0) * (v1 - v0);
    if (!best || A < best.area) {
      const uc = (u0 + u1) / 2, vc = (v0 + v1) / 2;
      best = { area: A, cx: uc * ux - vc * uz, cz: uc * uz + vc * ux, ux, uz, hl: (u1 - u0) / 2, hw: (v1 - v0) / 2 };
    }
  }
  if (!best) return { area: 0, cx: h[0]?.[0] ?? 0, cz: h[0]?.[1] ?? 0, ux: 1, uz: 0, hl: 0, hw: 0 };
  if (best.hw > best.hl) best = { ...best, ux: -best.uz, uz: best.ux, hl: best.hw, hw: best.hl };
  return best;
}

// Douglas-Peucker on an open polyline
export function simplifyLine(pts, tol) {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop(); let dmax = -1, k = -1;
    for (let m = i + 1; m < j; m++) { const d = distToSegment(pts[m][0], pts[m][1], pts[i], pts[j]).d; if (d > dmax) { dmax = d; k = m; } }
    if (dmax > tol) { keep[k] = 1; stack.push([i, k], [k, j]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// a closed polygon simplified: points closer than tol to the line through their neighbours go, repeatedly
export function simplifyPolygon(poly, tol) {
  let p = dedupe(poly, 1e-6), changed = true;
  while (changed && p.length > 3) {
    changed = false;
    for (let i = 0; i < p.length && p.length > 3; i++) {
      const a = p[(i + p.length - 1) % p.length], b = p[i], c = p[(i + 1) % p.length];
      const d = distToSegment(b[0], b[1], a, c);
      if (d.d < tol && d.t > 0 && d.t < 1) { p.splice(i, 1); changed = true; i--; }
    }
  }
  return p;
}

export function polylineLength(pts) { let L = 0; for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return L; }

// points every `step` metres along a polyline (the ends kept)
export function resample(pts, step) {
  if (pts.length < 2) return pts.slice();
  const out = [pts[0]]; let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let s = step - carry;
    while (s < L) { const t = s / L; out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); s += step; }
    carry = L - (s - step);
  }
  const last = pts[pts.length - 1], l = out[out.length - 1];
  if (Math.hypot(last[0] - l[0], last[1] - l[1]) > step * 0.3) out.push(last); else out[out.length - 1] = last;
  return out;
}

// Chaikin corner cutting (ends fixed), iterations times
export function chaikin(pts, iterations = 2) {
  let p = pts;
  for (let it = 0; it < iterations && p.length > 2; it++) {
    const q = [p[0]];
    for (let i = 0; i + 1 < p.length; i++) {
      const a = p[i], b = p[i + 1];
      q.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25], [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    q.push(p[p.length - 1]);
    p = q;
  }
  return p;
}

// offset a polyline sideways by d (left positive), mitred joints clamped to 3 d
export function offsetPolyline(pts, d) {
  const n = pts.length, out = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[i], c = pts[Math.min(n - 1, i + 1)];
    let t1x = b[0] - a[0], t1z = b[1] - a[1], t2x = c[0] - b[0], t2z = c[1] - b[1];
    const l1 = Math.hypot(t1x, t1z) || 1, l2 = Math.hypot(t2x, t2z) || 1; t1x /= l1; t1z /= l1; t2x /= l2; t2z /= l2;
    if (i === 0) { t1x = t2x; t1z = t2z; } if (i === n - 1) { t2x = t1x; t2z = t1z; }
    let mx = -(t1z + t2z), mz = t1x + t2x; const ml = Math.hypot(mx, mz) || 1; mx /= ml; mz /= ml;
    const cosh = Math.max(1 / 3, mx * -t1z + mz * t1x);
    out.push([b[0] + mx * d / cosh, b[1] + mz * d / cosh]);
  }
  return out;
}

// is polygon simple (no two non-adjacent edges cross)? O(n^2), for tests and checks
export function isSimple(poly) {
  const n = poly.length;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    if (j === i + 1 || (i === 0 && j === n - 1)) continue;
    const r = segIntersect(poly[i], poly[(i + 1) % n], poly[j], poly[(j + 1) % n]);
    if (r) return false;
  }
  return true;
}
