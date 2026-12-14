// Exact signed distances to a machine's collider shapes, and points spread over their surfaces: what the machine's cloth
// and rope contacts and its interpenetration audit measure with, in plain JavaScript. Rapier answers the same questions,
// but at a bench's scale (shapes a few millimetres across) some of its answers are wrong: a ball over the middle of a small
// flat hull is told it is inside it, and a small capsule beside a thin plate that it is 6 mm into it when it stands 6 mm
// clear. Distances here come from each shape's own formula.
//
// shapeSdf(shape) -> { d(p) -> signed distance (m, negative inside), normal(p) -> outward unit normal, r (its reach from
//   its centre) } for a shape in its own frame (centred at its `at`, turned by its rotation): box, roundBox, sphere, capsule,
//   cylinder, cone (along y, tip up), hull (its points in the frame it is given in).
// surfacePoints(shape, spacing) -> [[x, y, z], ...] on its surface, about `spacing` apart (capped), in the same frame.
import { hullPlanes } from './hull.js';

const len3 = (x, y, z) => Math.sqrt(x * x + y * y + z * z);
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

export function shapeSdf(s) {
  let d, r;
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
    const planes = hullPlanes(pts) ?? [];
    // inside: the nearest face's plane is the surface's distance; outside: the farthest plane (exact over a face, a little
    // short past an edge or a corner, which is the safe side for a contact)
    d = p => { let m = -Infinity; for (const q of planes) { const v = q.n[0] * p[0] + q.n[1] * p[1] + q.n[2] * p[2] - q.d; if (v > m) m = v; } return m; };
    r = pts.reduce((a, v) => Math.max(a, len3(...v)), 0);
  } else return null;
  const e = 2e-5;
  const normal = p => { const nx = d([p[0] + e, p[1], p[2]]) - d([p[0] - e, p[1], p[2]]), ny = d([p[0], p[1] + e, p[2]]) - d([p[0], p[1] - e, p[2]]), nz = d([p[0], p[1], p[2] + e]) - d([p[0], p[1], p[2] - e]), l = len3(nx, ny, nz) || 1; return [nx / l, ny / l, nz / l]; };
  return { d, normal, r };
}

// points over a shape's surface about `spacing` apart (at most `cap` of them)
export function surfacePoints(s, spacing = 0.002, cap = 600) {
  const out = [];
  const n = (len, min = 2) => Math.max(min, Math.ceil(len / spacing) + 1);
  const box = (h, rr = 0) => {
    const H = h.map(v => v + rr);
    for (let a = 0; a < 3; a++) {
      const b = (a + 1) % 3, c = (a + 2) % 3, nb = n(2 * H[b]), nc = n(2 * H[c]);
      for (const sgn of [-1, 1]) for (let i = 0; i < nb; i++) for (let j = 0; j < nc; j++) { const p = [0, 0, 0]; p[a] = sgn * H[a]; p[b] = -H[b] + 2 * H[b] * i / (nb - 1); p[c] = -H[c] + 2 * H[c] * j / (nc - 1); out.push(p); }
    }
  };
  const ring = (rad, y, k = n(2 * Math.PI * rad, 6)) => { for (let i = 0; i < k; i++) { const a = i / k * Math.PI * 2; out.push([rad * Math.cos(a), y, rad * Math.sin(a)]); } };
  const disc = (rad, y) => { out.push([0, y, 0]); for (let k = 1, m = n(rad, 2); k < m; k++) ring(rad * k / (m - 1), y); };
  if (s.box) box(s.box);
  else if (s.roundBox) box(s.roundBox.slice(0, 3), s.roundBox[3]);
  else if (s.sphere !== undefined) { const R = s.sphere, k = Math.max(12, Math.ceil(4 * Math.PI * R * R / (spacing * spacing))); for (let i = 0; i < k; i++) { const y = 1 - 2 * (i + 0.5) / k, rr = Math.sqrt(1 - y * y), a = i * Math.PI * (3 - Math.sqrt(5)); out.push([R * rr * Math.cos(a), R * y, R * rr * Math.sin(a)]); } }
  else if (s.capsule) { const [hh, rad] = s.capsule; for (let i = 0, m = n(2 * hh); i < m; i++) ring(rad, -hh + 2 * hh * i / (m - 1)); for (const sg of [-1, 1]) for (let i = 1, m = n(rad * Math.PI / 2, 2); i <= m; i++) { const a = i / m * Math.PI / 2; ring(rad * Math.cos(a), sg * (hh + rad * Math.sin(a))); } }
  else if (s.cylinder) { const [hh, rad] = s.cylinder; for (let i = 0, m = n(2 * hh); i < m; i++) ring(rad, -hh + 2 * hh * i / (m - 1)); disc(rad, -hh); disc(rad, hh); }
  else if (s.cone) { const [h, rad] = s.cone; disc(rad, -h); for (let i = 0, m = n(Math.hypot(2 * h, rad)); i < m - 1; i++) { const u = i / (m - 1); ring(rad * (1 - u), -h + 2 * h * u); } out.push([0, h, 0]); }
  else if (s.hull) {
    const pts = []; for (let i = 0; i < s.hull.length; i += 3) pts.push([s.hull[i], s.hull[i + 1], s.hull[i + 2]]);
    out.push(...pts);
  }
  if (out.length <= cap) return out;
  const step = out.length / cap, thin = []; for (let i = 0; i < cap; i++) thin.push(out[Math.floor(i * step)]);
  return thin;
}
