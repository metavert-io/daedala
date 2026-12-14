// Exact signed distances to a machine's collider shapes, and points spread over their surfaces: what the machine's cloth
// and rope contacts and its interpenetration audit measure with, in plain JavaScript. Rapier answers the same questions,
// but at a bench's scale (shapes a few millimetres across) some of its answers are wrong: a ball over the middle of a small
// flat hull is told it is inside it, and a small capsule beside a thin plate that it is 6 mm into it when it stands 6 mm
// clear. Distances here come from each shape's own formula.
//
// shapeSdf(shape, work) -> { d(p) -> signed distance (m, negative inside), normal(p) -> outward unit normal, r (its reach
//   from its centre), cost (what one d(p) takes: a hull's planes, else 1; normal takes six of them) } for a shape in its own
//   frame (centred at its `at`, turned by its rotation): box, roundBox, sphere, capsule, cylinder, cone (along y, tip up),
//   hull (its points in the frame it is given in); null for any other (a mesh) and for a hull of no planes. A hull's planes:
//   hull.js (at most HULL_LIMITS.points points; its points counted on `work`, { add(n) }, when given).
// surfacePoints(shape, spacing, cap, work) -> [[x, y, z], ...] on its surface, about `spacing` apart, at most `cap` of them
//   (the ones kept are the only ones made), in the same frame; the runs it spreads them in and the points made counted on
//   `work` before they are made, when given.
import { hullPlanes } from './hull.js';

const len3 = (x, y, z) => Math.sqrt(x * x + y * y + z * z);
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

export function shapeSdf(s, work = null) {
  let d, r, cost = 1;
  if (s.box || s.roundBox) {
    const h = s.box ?? s.roundBox.slice(0, 3), rr = s.roundBox ? s.roundBox[3] : 0;
    d = p => { const qx = Math.abs(p[0]) - h[0], qy = Math.abs(p[1]) - h[1], qz = Math.abs(p[2]) - h[2]; return len3(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - rr; };
    r = len3(...h) + rr;
  } else if (s.sphere !== undefined) { d = p => len3(...p) - s.sphere; r = s.sphere; }
  else if (s.capsule) { const [hh, rad] = s.capsule; d = p => len3(p[0], p[1] - clamp(p[1], -hh, hh), p[2]) - rad; r = hh + rad; }
  else if (s.cylinder) { const [hh, rad] = s.cylinder; d = p => { const dx = Math.hypot(p[0], p[2]) - rad, dy = Math.abs(p[1]) - hh; return Math.min(Math.max(dx, dy), 0) + Math.hypot(Math.max(dx, 0), Math.max(dy, 0)); }; r = Math.hypot(hh, rad); }
  else if (s.cone) {
    // a capped cone from radius r1 at y = -h to a point at y = +h (Inigo Quilez's sdCappedCone, r2 = 0)
    const [h, r1] = s.cone, r2 = 0;
    d = p => {
      const qx = Math.hypot(p[0], p[2]), qy = p[1], k1x = r2, k1y = h, k2x = r2 - r1, k2y = 2 * h;
      const cax = qx - Math.min(qx, qy < 0 ? r1 : r2), cay = Math.abs(qy) - h;
      const t = clamp(((k1x - qx) * k2x + (k1y - qy) * k2y) / (k2x * k2x + k2y * k2y), 0, 1);
      const cbx = qx - k1x + k2x * t, cby = qy - k1y + k2y * t, sgn = cbx < 0 && cay < 0 ? -1 : 1;
      return sgn * Math.sqrt(Math.min(cax * cax + cay * cay, cbx * cbx + cby * cby));
    };
    r = Math.hypot(h, r1);
  } else if (s.hull) {
    const pts = []; for (let i = 0; i < s.hull.length; i += 3) pts.push([s.hull[i], s.hull[i + 1], s.hull[i + 2]]);
    // (a hull of no planes, three points or a line of them, has no inside: no distance function, as for a shape of no kind
    // here (its measure is left to Rapier); with none of its planes every point, however far, would read as infinitely deep)
    const planes = hullPlanes(pts, work);
    if (!planes) return null;
    cost = Math.max(1, planes.length);
    // inside: the nearest face's plane is the surface's distance; outside: the farthest plane (exact over a face, a little
    // short past an edge or a corner, which is the safe side for a contact)
    d = p => { let m = -Infinity; for (const q of planes) { const v = q.n[0] * p[0] + q.n[1] * p[1] + q.n[2] * p[2] - q.d; if (v > m) m = v; } return m; };
    r = pts.reduce((a, v) => Math.max(a, len3(...v)), 0);
  } else return null;
  const e = 2e-5;
  const normal = p => { const nx = d([p[0] + e, p[1], p[2]]) - d([p[0] - e, p[1], p[2]]), ny = d([p[0], p[1] + e, p[2]]) - d([p[0], p[1] - e, p[2]]), nz = d([p[0], p[1], p[2] + e]) - d([p[0], p[1], p[2] - e]), l = len3(nx, ny, nz) || 1; return [nx / l, ny / l, nz / l]; };
  return { d, normal, r, cost };
}

// Points over a shape's surface about `spacing` apart, at most `cap` of them: a grid over each face, rings round a round
// shape, a spiral over a sphere, a hull's own points; when there are more than `cap`, every (count / cap)th of them in that
// order. They are counted first and only the ones kept are made: the work and the memory are O(cap) plus a few for each
// ring, however large the shape (a 100 m floor at 2 mm is some 10^10 grid points, of which `cap` are made). Past
// SURFACE_LIMITS.runs rings and faces (a disc thousands of metres across), the spacing is doubled until they fit: the runs a
// spacing would make are counted first (runCount), so only the spacing kept makes any.
export const SURFACE_LIMITS = Object.freeze({ runs: 1 << 16 });
export function surfacePoints(s, spacing = 0.002, cap = 600, work = null) {
  for (let sp = spacing, tries = 0; tries < 64; tries++, sp *= 2) {
    const count = runCount(s, sp);
    if (!(count <= SURFACE_LIMITS.runs)) continue;
    work?.add(count);
    const runs = surfaceRuns(s, sp, SURFACE_LIMITS.runs);
    if (!runs) continue;
    const start = []; let total = 0;
    for (const r of runs) { start.push(total); total += r.n; }
    if (!(total <= 2 ** 52)) continue;
    work?.add(Math.min(total, cap));
    const out = [];
    if (total <= cap) { for (const r of runs) for (let i = 0; i < r.n; i++) out.push(r.at(i)); return out; }
    const step = total / cap;
    for (let i = 0, k = 0; i < cap; i++) {
      const idx = Math.floor(i * step);
      while (k + 1 < runs.length && start[k + 1] <= idx) k++;
      out.push(runs[k].at(idx - start[k]));
    }
    return out;
  }
  return [];
}
// The runs surfaceRuns makes at a spacing, counted without making them (each of its loops' turns, as they run: a loop to a
// bound that is not a number takes none, one to Infinity more than any limit)
export function runCount(s, spacing) {
  const n = (len, min = 2) => Math.max(min, Math.ceil(len / spacing) + 1);
  const past = (m, from) => (m > from ? m - from : 0);
  const disc = rad => 1 + past(n(rad, 2), 1);
  if (s.box || s.roundBox) return 6;
  if (s.sphere !== undefined) return 1;
  if (s.capsule) return 1 + 2 * past(n(s.capsule[1] * Math.PI / 2, 2), 0);
  if (s.cylinder) return 1 + 2 * disc(s.cylinder[1]);
  if (s.cone) { const [h, rad] = s.cone; return disc(rad) + past(n(Math.hypot(2 * h, rad)) - 1, 0) + 1; }
  if (s.hull) return 1;
  return 0;
}
// The points as runs { n, at(i) }, in the order they are spread: a face's grid, a ring, a spiral. null past maxRuns.
function surfaceRuns(s, spacing, maxRuns) {
  const runs = [];
  // (a count that is not a number is none: a NaN size spreads nothing)
  const add = (n, at) => { if (runs.length >= maxRuns) throw TOO_MANY; runs.push({ n: Number.isNaN(n) ? 0 : n, at }); };
  const n = (len, min = 2) => Math.max(min, Math.ceil(len / spacing) + 1);
  const box = (h, rr = 0) => {
    const H = h.map(v => v + rr);
    for (let a = 0; a < 3; a++) {
      const b = (a + 1) % 3, c = (a + 2) % 3, nb = n(2 * H[b]), nc = n(2 * H[c]);
      for (const sgn of [-1, 1]) add(nb * nc, idx => { const i = Math.floor(idx / nc), j = idx - i * nc, p = [0, 0, 0]; p[a] = sgn * H[a]; p[b] = -H[b] + 2 * H[b] * i / (nb - 1); p[c] = -H[c] + 2 * H[c] * j / (nc - 1); return p; });
    }
  };
  const ring = (rad, y, k = n(2 * Math.PI * rad, 6)) => add(k, i => { const a = i / k * Math.PI * 2; return [rad * Math.cos(a), y, rad * Math.sin(a)]; });
  // (rings of one radius stacked along y: one run)
  const rings = (rad, m, yOf) => { const k = n(2 * Math.PI * rad, 6); add(m * k, idx => { const i = Math.floor(idx / k), j = idx - i * k, a = j / k * Math.PI * 2; return [rad * Math.cos(a), yOf(i), rad * Math.sin(a)]; }); };
  const disc = (rad, y) => { add(1, () => [0, y, 0]); for (let k = 1, m = n(rad, 2); k < m; k++) ring(rad * k / (m - 1), y); };
  try {
    if (s.box) box(s.box);
    else if (s.roundBox) box(s.roundBox.slice(0, 3), s.roundBox[3]);
    else if (s.sphere !== undefined) { const R = s.sphere, k = Math.max(12, Math.ceil(4 * Math.PI * R * R / (spacing * spacing))); add(k, i => { const y = 1 - 2 * (i + 0.5) / k, rr = Math.sqrt(1 - y * y), a = i * Math.PI * (3 - Math.sqrt(5)); return [R * rr * Math.cos(a), R * y, R * rr * Math.sin(a)]; }); }
    else if (s.capsule) { const [hh, rad] = s.capsule, m = n(2 * hh); rings(rad, m, i => -hh + 2 * hh * i / (m - 1)); for (const sg of [-1, 1]) for (let i = 1, m2 = n(rad * Math.PI / 2, 2); i <= m2; i++) { const a = i / m2 * Math.PI / 2; ring(rad * Math.cos(a), sg * (hh + rad * Math.sin(a))); } }
    else if (s.cylinder) { const [hh, rad] = s.cylinder, m = n(2 * hh); rings(rad, m, i => -hh + 2 * hh * i / (m - 1)); disc(rad, -hh); disc(rad, hh); }
    else if (s.cone) { const [h, rad] = s.cone; disc(rad, -h); for (let i = 0, m = n(Math.hypot(2 * h, rad)); i < m - 1; i++) { const u = i / (m - 1); ring(rad * (1 - u), -h + 2 * h * u); } add(1, () => [0, h, 0]); }
    else if (s.hull) { const H = s.hull; add(Math.ceil(H.length / 3), i => [H[i * 3], H[i * 3 + 1], H[i * 3 + 2]]); }
  } catch (e) { if (e === TOO_MANY) return null; throw e; }
  return runs;
}
const TOO_MANY = Symbol('too many runs');
