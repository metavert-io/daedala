// A small triangle-mesh builder for the city's buildings and structures: positions, normals, uv (metres) and a few
// per-vertex numbers (mat: what the surface is; id: which building or structure; and four values the caller fills, such
// as the years it stands and its style). Indexed, growing typed arrays. Browser-safe.
import { earClip } from './skeleton.js';
import { signedArea } from './geom2.js';

export const MAT = { wall: 0, frame: 1, glass: 2, trim: 3, shopGlass: 4, shutter: 5, fascia: 6, roof: 7, parapet: 8, roofStuff: 9, door: 10, ridge: 11, gutter: 12, pot: 13, ground: 14, paving: 15, plinth: 16, steel: 17, rail: 18, water: 19, timber: 20, lawn: 21, gravel: 22, road: 23, kerb: 24, party: 25, awning: 26, reveal: 27, sign: 28, stack: 29 };

class Grow {
  constructor(C, n = 4096) { this.C = C; this.a = new C(n); this.n = 0; }
  push(...v) { if (this.n + v.length > this.a.length) { const b = new this.C(Math.max(this.a.length * 2, this.n + v.length)); b.set(this.a); this.a = b; } for (const x of v) this.a[this.n++] = x; }
  out() { return this.a.slice(0, this.n); }
}

export class MeshBuilder {
  // normals and extra: false to leave them out (a renderer that makes flat normals itself and looks a building's data up by
  // its id needs only position, uv, mat and id).
  // centredU: walls' u runs from -L/2 to L/2 on each face (0 at its middle) instead of on round the outline, so a renderer
  // can lay windows out symmetrically on every face; face: a per-vertex channel with the face's length (0 off walls), so it
  // knows where the face ends. record: walls of MAT.wall and MAT.party are not drawn but listed in `rec.walls` (with roofs,
  // gables and chimneys in rec.roofs, rec.gables, rec.chimneys), for the close-up detail (detail.js) to draw them with real
  // openings.
  constructor({ normals = true, extra = true, centredU = false, face = false, record = false } = {}) { this.withN = normals; this.withX = extra; this.centredU = centredU; this.withF = face; this.record = record; this.P = new Grow(Float32Array); this.N = new Grow(Float32Array); this.UV = new Grow(Float32Array); this.M = new Grow(Float32Array); this.ID = new Grow(Float32Array); this.X = new Grow(Float32Array); this.FL = new Grow(Float32Array); this.I = new Grow(Uint32Array); this.cur = { mat: 0, id: 0, x: [0, 0, 0, 0] }; this.faceLen = 0; this.rec = { walls: [], roofs: [], gables: [], chimneys: [] }; }
  get vertexCount() { return this.P.n / 3; }
  get triangleCount() { return this.I.n / 3; }
  // what the next faces are: mat, id and the four extra numbers
  set(mat, id = this.cur.id, x = this.cur.x) { this.cur = { mat, id, x }; return this; }
  v(p, n, uv) { const i = this.P.n / 3; this.P.push(p[0], p[1], p[2]); if (this.withN) this.N.push(n[0], n[1], n[2]); this.UV.push(uv[0], uv[1]); this.M.push(this.cur.mat); this.ID.push(this.cur.id); if (this.withX) this.X.push(...this.cur.x); if (this.withF) this.FL.push(this.faceLen); return i; }
  // a triangle facing `want` (its winding fixed to match), with a flat normal
  tri(a, b, c, uvs = [[0, 0], [1, 0], [0, 1]], want = null) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const l = Math.hypot(...n); if (l < 1e-12) return;
    n = n.map(x => x / l);
    if (want && n[0] * want[0] + n[1] * want[1] + n[2] * want[2] < 0) { [b, c] = [c, b]; uvs = [uvs[0], uvs[2], uvs[1]]; n = n.map(x => -x); }
    const i = this.v(a, n, uvs[0]), j = this.v(b, n, uvs[1]), k = this.v(c, n, uvs[2]);
    this.I.push(i, j, k);
  }
  // a planar quad a b c d (in order round it) facing want: four shared vertices, two triangles
  quad(a, b, c, d, uvs, want = null) {
    const u = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], w = [d[0] - b[0], d[1] - b[1], d[2] - b[2]];
    let n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const l = Math.hypot(...n); if (l < 1e-12) { this.tri(a, b, c, [uvs[0], uvs[1], uvs[2]], want); return; }
    n = n.map(x => x / l);
    let P = [a, b, c, d], T = uvs;
    if (want && n[0] * want[0] + n[1] * want[1] + n[2] * want[2] < 0) { P = [a, d, c, b]; T = [uvs[0], uvs[3], uvs[2], uvs[1]]; n = n.map(x => -x); }
    const i = this.v(P[0], n, T[0]), j = this.v(P[1], n, T[1]), k = this.v(P[2], n, T[2]), m = this.v(P[3], n, T[3]);
    this.I.push(i, j, k, i, k, m);
  }
  // a flat polygon at height y facing up (or down), uv = world x, z
  cap(poly, y, up = true) {
    const pts = signedArea(poly) < 0 ? poly.slice().reverse() : poly;
    for (const [i, j, k] of earClip(pts)) this.tri([pts[i][0], y, pts[i][1]], [pts[j][0], y, pts[j][1]], [pts[k][0], y, pts[k][1]], [[pts[i][0], pts[i][1]], [pts[j][0], pts[j][1]], [pts[k][0], pts[k][1]]], [0, up ? 1 : -1, 0]);
  }
  // walls round a polygon from y0 to y1 (y1 may be a function of the point, for gables or sloping tops), facing out;
  // uv: u along the wall (m, continuing round; or centred on each face with centredU), v = y - vBase (m). matOf(a, b, k)
  // picks a face's material (party walls in a terrace, say); `info` goes with each recorded face (record mode).
  walls(poly, y0, y1, { vBase = y0, inward = false, matOf = null, info = null } = {}) {
    const pts = signedArea(poly) < 0 ? poly.slice().reverse() : poly, n = pts.length, keep = this.cur.mat;
    let u = 0;
    for (let k = 0; k < n; k++) {
      const a = pts[k], b = pts[(k + 1) % n], L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L < 1e-6) continue;
      const nx = (b[1] - a[1]) / L, nz = -(b[0] - a[0]) / L, want = inward ? [-nx, 0, -nz] : [nx, 0, nz];
      const ta = typeof y1 === 'function' ? y1(a) : y1, tb = typeof y1 === 'function' ? y1(b) : y1;
      const mat = matOf ? matOf(a, b, k) : keep;
      if (this.record && !inward && (mat === MAT.wall || mat === MAT.party)) {
        this.rec.walls.push({ a: a.slice(), b: b.slice(), y0, ya: ta, yb: tb, vBase, mat, id: this.cur.id, x: this.cur.x.slice(), info });
      } else {
        this.cur.mat = mat; this.faceLen = this.centredU ? L : 0;
        const u0 = this.centredU ? -L / 2 : u, u1 = u0 + L;
        this.quad([a[0], y0, a[1]], [b[0], y0, b[1]], [b[0], tb, b[1]], [a[0], ta, a[1]], [[u0, y0 - vBase], [u1, y0 - vBase], [u1, tb - vBase], [u0, ta - vBase]], want);
        this.faceLen = 0;
      }
      u += L;
    }
    this.cur.mat = keep;
  }
  // a box between two corners in a frame: origin o, unit along t (in the ground plane), width w across, from y0 to y1
  boxAlong(a, b, w, y0, y1, faces = 'tbslre') {
    const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz) || 1, tx = dx / L, tz = dz / L, nx = -tz * w / 2, nz = tx * w / 2;
    const ring = [[a[0] + nx, a[1] + nz], [b[0] + nx, b[1] + nz], [b[0] - nx, b[1] - nz], [a[0] - nx, a[1] - nz]];
    this.walls(ring, y0, y1);
    if (faces.includes('t')) this.cap(ring, y1, true);
    if (faces.includes('b')) this.cap(ring, y0, false);
  }
  box(cx, cz, sx, sz, y0, y1, angle = 0) {
    const c = Math.cos(angle), s = Math.sin(angle), h = [[-sx / 2, -sz / 2], [sx / 2, -sz / 2], [sx / 2, sz / 2], [-sx / 2, sz / 2]].map(([x, z]) => [cx + x * c - z * s, cz + x * s + z * c]);
    this.walls(h, y0, y1); this.cap(h, y1, true);
  }
  // an upright cylinder (prism of n sides), optionally capped
  cylinder(cx, cz, r0, r1, y0, y1, n = 10, cap = true) {
    for (let k = 0; k < n; k++) {
      const a0 = k / n * Math.PI * 2, a1 = (k + 1) / n * Math.PI * 2, am = (a0 + a1) / 2;
      const p = (a, r, y) => [cx + Math.cos(a) * r, y, cz + Math.sin(a) * r];
      this.quad(p(a0, r0, y0), p(a1, r0, y0), p(a1, r1, y1), p(a0, r1, y1), [[k / n * 6, 0], [(k + 1) / n * 6, 0], [(k + 1) / n * 6, y1 - y0], [k / n * 6, y1 - y0]], [Math.cos(am), 0, Math.sin(am)]);
    }
    if (cap && r1 > 0) { const ring = Array.from({ length: n }, (_, k) => [cx + Math.cos(k / n * Math.PI * 2) * r1, cz + Math.sin(k / n * Math.PI * 2) * r1]); this.cap(ring, y1, true); }
  }
  // a tube along a 3D polyline (cables, rails, rods): a square section of half-size r, its four faces facing out
  tube(pts, r) {
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], b = pts[i + 1], d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], L = Math.hypot(...d); if (L < 1e-6) continue;
      const t = d.map(x => x / L), up = Math.abs(t[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
      const cr = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
      let s1 = cr(t, up); const l1 = Math.hypot(...s1); s1 = s1.map(x => x / l1); const s2 = cr(t, s1);
      const sides = [s1, s2, s1.map(x => -x), s2.map(x => -x)];
      for (let k = 0; k < 4; k++) {
        const n = sides[k], m = sides[(k + 1) % 4], c0 = [n[0] + m[0], n[1] + m[1], n[2] + m[2]].map(x => x * r), c1 = [n[0] - m[0], n[1] - m[1], n[2] - m[2]].map(x => x * r);
        const P = (p, c) => [p[0] + c[0], p[1] + c[1], p[2] + c[2]];
        this.quad(P(a, c1), P(b, c1), P(b, c0), P(a, c0), [[0, 0], [L, 0], [L, 1], [0, 1]], n);
      }
    }
  }
  // a flat strip along a 3D polyline (a deck, a road, a track bed): width w, its top at each point's y, uv u across
  // (0..w) and v along (m); with thickness > 0, also its sides and underside
  ribbon(pts, w, { thickness = 0, up = true, slope = 0 } = {}) {
    let s = 0;
    const L = [], R = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], tx = b[0] - a[0], tz = b[2] - a[2], tl = Math.hypot(tx, tz) || 1;
      const nx = -tz / tl, nz = tx / tl, p = pts[i];
      L.push([p[0] + nx * w / 2, p[1], p[2] + nz * w / 2]); R.push([p[0] - nx * w / 2, p[1], p[2] - nz * w / 2]);
    }
    for (let i = 0; i + 1 < pts.length; i++) {
      const ds = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][2] - pts[i][2]);
      this.quad(L[i], R[i], R[i + 1], L[i + 1], [[0, s], [w, s], [w, s + ds], [0, s + ds]], [0, up ? 1 : -1, 0]);
      if (thickness > 0) {
        const dn = (p, k = 1) => [p[0], p[1] - thickness * k, p[2]], sl = slope * thickness;
        const lo = (p, q) => [p[0] + (p[0] - q[0]) / w * sl, p[1] - thickness, p[2] + (p[2] - q[2]) / w * sl];
        this.quad(L[i], L[i + 1], lo(L[i + 1], R[i + 1]), lo(L[i], R[i]), [[s, 0], [s + ds, 0], [s + ds, thickness], [s, thickness]], [L[i][0] - R[i][0], 0, L[i][2] - R[i][2]]);
        this.quad(R[i], R[i + 1], lo(R[i + 1], L[i + 1]), lo(R[i], L[i]), [[s, 0], [s + ds, 0], [s + ds, thickness], [s, thickness]], [R[i][0] - L[i][0], 0, R[i][2] - L[i][2]]);
        this.quad(dn(L[i]), dn(R[i]), dn(R[i + 1]), dn(L[i + 1]), [[0, s], [w, s], [w, s + ds], [0, s + ds]], [0, -1, 0]);
      }
      s += ds;
    }
  }
  // the arrays, for a page (BufferGeometry) or a Geometry
  arrays() { return { position: this.P.out(), normal: this.N.out(), uv: this.UV.out(), mat: this.M.out(), id: this.ID.out(), extra: this.X.out(), face: this.FL.out(), index: this.I.out() }; }
}
