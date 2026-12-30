// Bonds: pieces held together by a network of bonds that carry stress and break where they are weakest and most loaded. Each
// bond joins two pieces (or a piece and the fixed ground) across a face: a beam of that face's section with a normal and a
// shear stiffness per area, so it resists the pieces pulling apart, pushing together, sliding, bending and twisting about
// it (the parallel bond of Potyondy and Cundall 2004, "A bonded-particle model for rock", Int. J. Rock Mech. Min. Sci. 41:
// 1329-1364). Every step the force in every bond follows from where the two pieces are (their contacts' impulses, gravity
// and the other bonds have moved them), so the push of an impact runs through the network piece by piece at the speed its
// stiffness and masses give. A bond breaks when the stress at the most loaded edge of its face passes one of its strengths:
// in tension (the face's normal force and bending over its area and section modulus), in compression (crushing), or in
// shear by Mohr-Coulomb (cohesion plus friction times the compression across it, the rule masonry's bed joints follow,
// EN 1052-3). A steel bond (rebar) yields instead: past its yield force or plastic moment its rest shape moves, so a bent
// bar stays bent, and it breaks at its ultimate strain. A slip bond (a bar in concrete) follows a bond-slip law along the
// bar (fib Model Code 2010, 6.1.1, after Eligehausen, Popov and Bertero 1983): it stiffens to a peak bond stress, holds,
// then softens to friction, so a bar pulls out.
// Plain JavaScript, no imports: the rigid world (solvers/rigid.js) uses it in Daedala's rigid op and live in a page.
//
// Materials (MASONRY, BRICK, CONCRETE, REBAR) are measured values with their sources below; bondStiffness() turns a
// material and the two pieces' spacing into stiffness per area. Builders: voronoiCells(min, max, seeds) cuts a box into
// convex cells; brickWall(o) lays a stretcher-bond wall of bricks (each cut into halves or Voronoi pieces) with every bed,
// head and in-brick bond; rcBeam(o) a reinforced concrete beam with its bars. createBondNetwork(R, world, o) runs them
// (rigid.js's addBonds does this for you).
// Keep a bonded assembly near the world's origin: Rapier holds positions in float32, about a micrometre 10 m out, which
// is the size of a mortar bond's stretch at its strength (0.16 MPa over 6e10 Pa/m: 2.7 um). Build it about the origin and
// move what it gives back out (a page's or a bake's station several metres away included).

// --- materials ---------------------------------------------------------------------------------------------------------
// Clay brick masonry, replicated Groningen solid clay brick (210 x 100 x 50 mm units, 10 mm general-purpose mortar joints):
// - masonry: Korswagen, Longo and Rots 2020, "High-resolution monitoring of the initial development of cracks in
//   experimental masonry shear walls and their reproduction in finite element models", Engineering Structures 211:110365,
//   Table 1 (tested on companion specimens unless said): density 1,624 kg/m^3; E perpendicular to the bed joints 3,571 MPa,
//   parallel 2,497 MPa; shear modulus 1,500 MPa (calibrated to the walls' stiffness); bed-joint tensile strength 0.16 MPa;
//   cohesion 0.17 MPa; friction coefficient 0.82; compressive strength 12.93 MPa; tensile fracture energy 11.3 N/m; shear
//   fracture energy 209 N/m; compressive fracture energy 35,590 N/m.
// - the brick units: Licciardello and Esposito 2019, "Material characterisation of replicated solid clay brick masonry",
//   TU Delft report (version 3, 07/10/2019), Table 16 (the 2016 batch, the same bricks): normalised compressive strength
//   28.31 MPa (EN 772-1), elastic modulus 8,049 MPa, flexural strength 6.31 MPa (EN 6790); bond-wrench flexural bond
//   strength 0.15 MPa (EN 1052-5) and initial shear strength 0.20 MPa, friction 0.69 (EN 1052-3) for that batch, in line
//   with the walls' values above.
// A brick's cohesion and friction (not measured) follow from its tensile and compressive strengths by Mohr-Coulomb, c =
// sqrt(fc ft) / 2 and sin(phi) = (fc - ft) / (fc + ft). The brick's tensile strength is its flexural strength: the bond's
// stress includes bending, which is how that strength was measured. The mortar joint's own modulus (not measured) is what
// makes a course of brick plus joint as stiff as the masonry measured: (h + j) / E_masonry = h / E_brick + j / E_joint.
export const BRICK = { E: 8049e6, nu: 0.15, density: 1624, tension: 6.31e6, compression: 28.31e6, ...mohrCoulomb(6.31e6, 28.31e6) };
// - the joints' scatter (bondCoV): Licciardello and Esposito 2019, Table 16: the bond-wrench flexural bond strength of
//   this masonry varies from specimen to specimen by a coefficient of variation of 0.32 (October 2016, 13 tests; July 2018,
//   the walls' batch, 0.32; other batches 0.35-0.60). Its initial shear strength comes from a regression over triplets
//   with no scatter given, so a joint's cohesion takes the same factor as its tensile strength (one bond quality per
//   joint). brickWall's scatter option draws it.
// - the joints' residual friction: the same Table 16, the shear triplets' plateau once the bond has gone: friction
//   coefficient 0.63 for the walls' batch (July 2018; 0.60 and 0.71 for the others) against 0.82 at the peak. A joint's
//   friction falls from one to the other as its damage grows; its residual cohesion (0.04 MPa, a regression's intercept)
//   is left out.
export const MASONRY = {
  density: 1624, Eperp: 3571e6, Epar: 2497e6, G: 1500e6,
  tension: 0.16e6, cohesion: 0.17e6, friction: 0.82, compression: 12.93e6, fractureEnergy: 11.3, shearFractureEnergy: 209, compressionFractureEnergy: 35590,
  bondCoV: 0.32, residualFriction: 0.63,
  brick: [0.21, 0.1, 0.05], joint: 0.01,
};
// Concrete C30/37 (EN 1992-1-1:2004, Table 3.1): fck 30 MPa, mean tensile strength fctm 2.9 MPa, Ecm 33 GPa, density 2,400
// kg/m^3 (normal-weight reinforced concrete, EN 1991-1-1 Table A.1: 25 kN/m^3 with its steel, 24 without). Cohesion and
// friction by Mohr-Coulomb from fctm and fck, as for brick.
export const CONCRETE = { E: 33e9, nu: 0.2, density: 2400, tension: 2.9e6, compression: 30e6, ...mohrCoulomb(2.9e6, 30e6) };
// Reinforcing steel B500B (EN 1992-1-1 Annex C, EN 10080): characteristic yield 500 MPa, ft/fy >= 1.08, strain at maximum
// force >= 5 %; E 200 GPa (EN 1992-1-1 3.2.7); density 7,850 kg/m^3. Bond to concrete, fib Model Code 2010 Table 6.1-1,
// pull-out failure, good bond conditions: tau_max = 2.5 sqrt(fck), s1 = 1 mm, s2 = 2 mm, s3 = the clear rib spacing,
// alpha = 0.4, tau_bf = 0.4 tau_max (the CEB-FIP Model Code 1990 law, from Eligehausen, Popov and Bertero 1983).
export const REBAR = { E: 200e9, nu: 0.3, density: 7850, yield: 500e6, ultimate: 540e6, strainAtMax: 0.05, slip: { tauMax: 2.5 * Math.sqrt(30), s1: 1e-3, s2: 2e-3, s3: 7e-3, alpha: 0.4, residual: 0.4 } };
REBAR.slip.tauMax *= 1e6;

export function mohrCoulomb(ft, fc) { return { cohesion: Math.sqrt(fc * ft) / 2, friction: Math.tan(Math.asin((fc - ft) / (fc + ft))) }; }

// The joint's modulus that makes a course (h of brick, j of joint) as stiff as masonry of modulus Em: (h + j) / Em = h / Eb + j / Ej
export function jointModulus(Em, Eb, h, j) { return j / ((h + j) / Em - h / Eb); }

// Stiffness per area (Pa/m) of a bond between two pieces whose centres are L apart across it: in series, L - j of the piece's
// own material (E, G) and j of joint (Ej, Gj; none: j = 0). { kn, ks }
export function bondStiffness(L, { E, G = E / 2.3, j = 0, Ej = 0, Gj = 0 }) {
  const b = Math.max(L - j, 1e-6);
  return { kn: 1 / (b / E + (j > 0 ? j / Ej : 0)), ks: 1 / (b / G + (j > 0 ? j / Gj : 0)) };
}

// --- small vector and quaternion helpers -------------------------------------------------------------------------------
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
// rotate v by unit quaternion q (x, y, z, w), or by its inverse
function rot(q, v, inv = false) {
  const x = inv ? -q.x : q.x, y = inv ? -q.y : q.y, z = inv ? -q.z : q.z, w = q.w;
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx];
}
const qmul = (a, b) => ({ x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y, y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x, z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w, w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z });
const qconj = q => ({ x: -q.x, y: -q.y, z: -q.z, w: q.w });
const qexp = t => { const a = Math.hypot(t[0], t[1], t[2]), s = a > 1e-12 ? Math.sin(a / 2) / a : 0.5; return { x: t[0] * s, y: t[1] * s, z: t[2] * s, w: Math.cos(a / 2) }; };
// rotation vector of a unit quaternion (the short way round)
const qlog = q => { const sgn = q.w < 0 ? -1 : 1, x = q.x * sgn, y = q.y * sgn, z = q.z * sgn, w = q.w * sgn, s = Math.hypot(x, y, z); if (s < 1e-12) return [2 * x, 2 * y, 2 * z]; const a = 2 * Math.atan2(s, w) / s; return [x * a, y * a, z * a]; };

// A seeded random generator (mulberry32), so builders give the same pieces every run
export function seeded(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// --- convex cells --------------------------------------------------------------------------------------------------------
// A convex cell is a list of faces, each a polygon (points in order, counter-clockwise seen from outside) with its outward
// normal and a tag: the box face it lies on (-1..-6: -x, +x, -y, +y, -z, +z) or the seed it borders (>= 0).
function boxCell(min, max) {
  const [x0, y0, z0] = min, [x1, y1, z1] = max, F = (pts, n, tag) => ({ pts, n, tag });
  return [
    F([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], [-1, 0, 0], -1), F([[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], [1, 0, 0], -2),
    F([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0], -3), F([[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]], [0, 1, 0], -4),
    F([[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]], [0, 0, -1], -5), F([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1], -6),
  ];
}
// clip a convex cell to dot(n, x) <= d; the cut is closed by a new face tagged `tag`
function clipCell(faces, n, d, tag, eps = 1e-12) {
  const out = [], cut = [];
  for (const f of faces) {
    const s = f.pts.map(p => dot(n, p) - d), q = [];
    for (let i = 0; i < f.pts.length; i++) {
      const a = f.pts[i], b = f.pts[(i + 1) % f.pts.length], sa = s[i], sb = s[(i + 1) % f.pts.length];
      if (sa <= eps) q.push(a);
      if ((sa < -eps && sb > eps) || (sa > eps && sb < -eps)) { const t = sa / (sa - sb), p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; q.push(p); cut.push(p); }
      else if (Math.abs(sa) <= eps) cut.push(a);
    }
    if (q.length >= 3) out.push({ pts: q, n: f.n, tag: f.tag });
  }
  if (cut.length >= 3) {
    // the cap: the cut points ordered round their centre, counter-clockwise seen from +n (outward)
    const c = [0, 1, 2].map(k => cut.reduce((t, p) => t + p[k], 0) / cut.length);
    const u = norm(Math.abs(n[0]) < 0.9 ? cross(n, [1, 0, 0]) : cross(n, [0, 1, 0])), v = cross(n, u);
    const uniq = [];
    for (const p of cut) if (!uniq.some(r => Math.hypot(r[0] - p[0], r[1] - p[1], r[2] - p[2]) < 1e-9)) uniq.push(p);
    if (uniq.length >= 3) {
      uniq.sort((a, b) => Math.atan2(dot(sub(a, c), v), dot(sub(a, c), u)) - Math.atan2(dot(sub(b, c), v), dot(sub(b, c), u)));
      out.push({ pts: uniq, n: n.slice(), tag });
    }
  }
  return out;
}
// polygon area vector (normal times area), centroid
function polyArea(pts) {
  let ax = 0, ay = 0, az = 0;
  for (let i = 1; i + 1 < pts.length; i++) { const c = cross(sub(pts[i], pts[0]), sub(pts[i + 1], pts[0])); ax += c[0] / 2; ay += c[1] / 2; az += c[2] / 2; }
  return [ax, ay, az];
}
// a convex cell's volume and centre of volume
export function cellVolume(faces) {
  const o = faces[0].pts[0]; let V = 0, cx = 0, cy = 0, cz = 0;
  for (const f of faces) for (let i = 1; i + 1 < f.pts.length; i++) {
    const a = sub(f.pts[0], o), b = sub(f.pts[i], o), c = sub(f.pts[i + 1], o), v = dot(a, cross(b, c)) / 6;
    V += v; cx += v * (a[0] + b[0] + c[0]) / 4; cy += v * (a[1] + b[1] + c[1]) / 4; cz += v * (a[2] + b[2] + c[2]) / 4;
  }
  return { volume: V, c: V > 0 ? [o[0] + cx / V, o[1] + cy / V, o[2] + cz / V] : o.slice() };
}
// Voronoi cells of the seeds inside the box [min, max]: per seed, { faces, volume, c }; faces between cells are tagged with
// the neighbouring seed's index
export function voronoiCells(min, max, seeds) {
  return seeds.map((s, i) => {
    let faces = boxCell(min, max);
    // nearest first, so most planes clip early and later ones miss
    const order = seeds.map((t, j) => [j, (t[0] - s[0]) ** 2 + (t[1] - s[1]) ** 2 + (t[2] - s[2]) ** 2]).filter(([j]) => j !== i).sort((a, b) => a[1] - b[1]);
    for (const [j] of order) {
      const t = seeds[j], n = norm(sub(t, s)), mid = [(s[0] + t[0]) / 2, (s[1] + t[1]) / 2, (s[2] + t[2]) / 2];
      faces = clipCell(faces, n, dot(n, mid), j);
    }
    return { faces, ...cellVolume(faces) };
  });
}

// The section of a planar convex polygon about its centroid in its own axes (t1, t2 from its principal second moments):
// { A, at (centroid), n, t1, I1 (about t1), I2 (about t2), c1 (furthest point from the t1 axis), c2 (from t2), r (furthest
// point from the centroid) }
export function faceSection(pts, n) {
  const av = polyArea(pts), A = Math.hypot(...av);
  if (!(A > 0)) return null;
  // centroid by triangles
  let cx = 0, cy = 0, cz = 0;
  for (let i = 1; i + 1 < pts.length; i++) { const a = Math.hypot(...cross(sub(pts[i], pts[0]), sub(pts[i + 1], pts[0]))) / 2; cx += a * (pts[0][0] + pts[i][0] + pts[i + 1][0]) / 3; cy += a * (pts[0][1] + pts[i][1] + pts[i + 1][1]) / 3; cz += a * (pts[0][2] + pts[i][2] + pts[i + 1][2]) / 3; }
  const at = [cx / A, cy / A, cz / A];
  const u = norm(Math.abs(n[0]) < 0.9 ? cross(n, [1, 0, 0]) : cross(n, [0, 1, 0])), v = cross(n, u);
  // second moments in (u, v): sum over triangles (centroid, a) of exact triangle moments
  let Iuu = 0, Ivv = 0, Iuv = 0;
  const q = pts.map(p => [dot(sub(p, at), u), dot(sub(p, at), v)]);
  for (let i = 0; i < q.length; i++) {
    const [x0, y0] = q[i], [x1, y1] = q[(i + 1) % q.length], cr = x0 * y1 - x1 * y0;
    Ivv += cr * (x0 * x0 + x0 * x1 + x1 * x1) / 12; Iuu += cr * (y0 * y0 + y0 * y1 + y1 * y1) / 12; Iuv += cr * (x0 * y1 + 2 * x0 * y0 + 2 * x1 * y1 + x1 * y0) / 24;
  }
  const sgn = Iuu + Ivv < 0 ? -1 : 1; Iuu *= sgn; Ivv *= sgn; Iuv *= sgn;
  // principal axes: angle th turns u, v to t1, t2
  const th = 0.5 * Math.atan2(2 * Iuv, Ivv - Iuu), c = Math.cos(th), s = Math.sin(th);
  const t1 = [u[0] * c + v[0] * s, u[1] * c + v[1] * s, u[2] * c + v[2] * s], t2 = cross(n, t1);
  // I1 about t1 = integral of (distance along t2)^2
  let I1 = 0, I2 = 0, c1 = 0, c2 = 0, r = 0;
  const w = pts.map(p => [dot(sub(p, at), t1), dot(sub(p, at), t2)]);
  for (let i = 0; i < w.length; i++) {
    const [x0, y0] = w[i], [x1, y1] = w[(i + 1) % w.length], cr = x0 * y1 - x1 * y0;
    I2 += cr * (x0 * x0 + x0 * x1 + x1 * x1) / 12; I1 += cr * (y0 * y0 + y0 * y1 + y1 * y1) / 12;
    c1 = Math.max(c1, Math.abs(y0)); c2 = Math.max(c2, Math.abs(x0)); r = Math.max(r, Math.hypot(x0, y0));
  }
  return { A, at, n: n.slice(), t1, I1: Math.abs(I1), I2: Math.abs(I2), c1, c2, r };
}
// the overlap of two convex polygons on one plane (normal n): b clipped to a's edges (Sutherland-Hodgman); null if none
function overlap(a, b, n) {
  let q = b.slice();
  for (let i = 0; i < a.length && q.length >= 3; i++) {
    const p0 = a[i], p1 = a[(i + 1) % a.length], en = norm(cross(sub(p1, p0), n)), d = dot(en, p0), out = [];
    for (let k = 0; k < q.length; k++) {
      const x = q[k], y = q[(k + 1) % q.length], sx = dot(en, x) - d, sy = dot(en, y) - d;
      if (sx <= 1e-12) out.push(x);
      if ((sx < -1e-12 && sy > 1e-12) || (sx > 1e-12 && sy < -1e-12)) { const t = sx / (sx - sy); out.push([x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t]); }
    }
    q = out;
  }
  return q.length >= 3 ? q : null;
}

// --- a brick wall ----------------------------------------------------------------------------------------------------------
// brickWall({ length (m, along +x), courses, origin: [x, y, z] (the wall's bottom, left, front corner), brick: [l, t, h],
// joint, split: 2 | (centre, brick index) => pieces (Voronoi pieces for that brick; 2 cuts it in halves across its length,
// the potential crack of a micro-model), seed, footing: true (the bottom course bonded to the ground, mortar on a footing),
// cap: false | 'mortar' | 'glued' (the top course bonded to piece `capPiece`, -1 the fixed ground; glued: epoxy that does
// not break), sides: false | 'mortar' | 'glued' (the ends bonded to the fixed ground: a panel built into a frame),
// material: MASONRY, brickMaterial: BRICK, scatter: 0 (the joints' coefficient of variation, e.g. MASONRY.bondCoV: each
// mortar bond's tensile strength and cohesion times its own lognormal factor of mean 1, drawn from the seed, so the same
// wall is the same every run; the pieces do not change with it) }) -> { pieces: [{ local, c, density, faces (polygons about c, for drawing), brick, course }], bonds (bond specs, see
// createBondNetwork), bricks: count }
// Running (stretcher) bond: each course shifted by half a brick, a half bat at either end of every other course. Each
// brick's piece includes half the joint round it, so the pieces tile the wall and touch at the joints' middle planes.
export function brickWall(o = {}) {
  const m = o.material ?? MASONRY, bm = o.brickMaterial ?? BRICK, [l, t, h] = o.brick ?? m.brick, j = o.joint ?? m.joint;
  const L = l + j, H = h + j, origin = o.origin ?? [0, 0, 0], courses = o.courses ?? 10, nb = o.bricks ?? Math.round((o.length ?? 1) / L);
  const rnd = seeded(o.seed ?? 1), split = o.split ?? 2;
  const pieces = [], bonds = [], cellsOfBrick = [];
  let brick = 0;
  for (let cj = 0; cj < courses; cj++) {
    const y0 = origin[1] + cj * H, y1 = y0 + H, shift = cj % 2 ? L / 2 : 0, edges = [0];
    for (let x = shift; x < nb * L - 1e-9; x += L) if (x > 1e-9) edges.push(x);
    edges.push(nb * L);
    for (let k = 0; k + 1 < edges.length; k++) {
      const min = [origin[0] + edges[k], y0, origin[2]], max = [origin[0] + edges[k + 1], y1, origin[2] + t];
      const size = sub(max, min), centre = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
      let count = typeof split === 'function' ? split(centre, brick) : split;
      if (size[0] < L * 0.75) count = Math.min(count, Math.max(1, Math.round(count / 2)));   // a half bat
      let seeds;
      if (count <= 1) seeds = [centre];
      else if (count === 2) seeds = [[min[0] + size[0] / 4, centre[1], centre[2]], [max[0] - size[0] / 4, centre[1], centre[2]]];
      else {
        // spread seeds: the best of a few random candidates each time (furthest from those placed)
        seeds = [];
        for (let s = 0; s < count; s++) {
          let best = null, bd = -1;
          for (let c = 0; c < 8; c++) { const p = [min[0] + size[0] * (0.08 + 0.84 * rnd()), min[1] + size[1] * (0.12 + 0.76 * rnd()), min[2] + size[2] * (0.12 + 0.76 * rnd())]; const d = seeds.length ? Math.min(...seeds.map(q => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]))) : 1; if (d > bd) { bd = d; best = p; } }
          seeds.push(best);
        }
      }
      const cells = voronoiCells(min, max, seeds), first = pieces.length;
      cells.forEach(cell => {
        const verts = []; for (const f of cell.faces) for (const p of f.pts) if (!verts.some(q => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < 1e-9)) verts.push(p);
        const local = new Float32Array(verts.length * 3); verts.forEach((p, i) => { local[i * 3] = p[0] - cell.c[0]; local[i * 3 + 1] = p[1] - cell.c[1]; local[i * 3 + 2] = p[2] - cell.c[2]; });
        pieces.push({ local, c: cell.c, density: m.density, faces: cell.faces.map(f => ({ pts: f.pts.map(p => sub(p, cell.c)), n: f.n, inside: f.tag >= 0 ? 1 : 0 })), brick, course: cj, cellFaces: cell.faces, volume: cell.volume, box: [min, max] });
      });
      // bonds inside the brick: across each face two of its cells share
      const Eb = bm.E, Gb = bm.E / (2 * (1 + bm.nu));
      cells.forEach((cell, a) => {
        for (const f of cell.faces) {
          if (f.tag < 0 || f.tag <= a) continue;
          const sec = faceSection(f.pts, f.n); if (!sec || sec.A < 1e-7) continue;
          const pa = first + a, pb = first + f.tag, Lc = Math.abs(dot(sub(pieces[pb].c, pieces[pa].c), sec.n));
          bonds.push({ a: pa, b: pb, ...sec, ...bondStiffness(Lc, { E: Eb, G: Gb }), tension: bm.tension, compression: bm.compression, cohesion: bm.cohesion, friction: bm.friction, kind: 'brick' });
        }
      });
      cellsOfBrick.push({ first, count: cells.length, min, max });
      brick++;
    }
  }
  // joints: the faces of different bricks' pieces on the same joint plane, facing each other, bonded where they overlap
  const Ej = jointModulus(m.Eperp, bm.E, h, j), Gb = bm.E / (2 * (1 + bm.nu)), Gj = jointModulus(m.G, Gb, h, j);
  const planes = new Map(), keyOf = (axis, x) => `${axis}:${Math.round(x * 1e6)}`;
  pieces.forEach((p, k) => {
    const [mn, mx] = p.box;
    for (const f of p.cellFaces) {
      if (f.tag >= 0 || f.tag === -5 || f.tag === -6) continue;
      const axis = f.tag >= -2 ? 0 : 1, at = f.tag === -1 || f.tag === -3 ? mn[axis] : mx[axis];
      const key = keyOf(axis, at); let list = planes.get(key); if (!list) planes.set(key, list = []);
      list.push({ k, f, side: f.n[axis] > 0 ? 1 : -1, axis, at });
    }
  });
  const yBottom = origin[1], yTop = origin[1] + courses * H, xLeft = origin[0], xRight = origin[0] + nb * L;
  for (const list of planes.values()) {
    const axis = list[0].axis, at = list[0].at;
    if (axis === 1 && Math.abs(at - yBottom) < 1e-9) {
      if (o.footing !== false) for (const e of list) { const sec = faceSection(e.f.pts, [0, 1, 0]); bonds.push({ a: -1, b: e.k, ...sec, ...bondStiffness(2 * (pieces[e.k].c[1] - at), { E: bm.E, G: Gb, j: j / 2, Ej, Gj }), ...jointStrength(m, o.footingGlued), kind: 'footing' }); }
      continue;
    }
    if (axis === 1 && Math.abs(at - yTop) < 1e-9) {
      if (o.cap && o.capPiece !== undefined && o.capPiece !== null) for (const e of list) { const sec = faceSection(e.f.pts, [0, 1, 0]); bonds.push({ a: e.k, b: o.capPiece, ...sec, ...bondStiffness(2 * (at - pieces[e.k].c[1]), { E: bm.E, G: Gb, j: j / 2, Ej, Gj }), ...jointStrength(m, o.cap === 'glued'), kind: 'cap' }); }
      continue;
    }
    if (axis === 0 && (Math.abs(at - xLeft) < 1e-9 || Math.abs(at - xRight) < 1e-9)) {
      // the wall's ends: free, or (sides) built into a frame: mortar ('mortar') or epoxy ('glued') to the fixed ground
      if (o.sides) for (const e of list) { const sec = faceSection(e.f.pts, [e.side, 0, 0]); const left = e.side < 0; bonds.push({ a: left ? -1 : e.k, b: left ? e.k : -1, ...sec, n: [1, 0, 0], ...bondStiffness(2 * Math.abs(pieces[e.k].c[0] - at), { E: bm.E, G: Gb, j: j / 2, Ej, Gj }), ...jointStrength(m, o.sides === 'glued'), kind: 'side' }); }
      continue;
    }
    const lo = list.filter(e => e.side > 0), hi = list.filter(e => e.side < 0), n = axis === 0 ? [1, 0, 0] : [0, 1, 0];
    for (const A of lo) for (const B of hi) {
      if (pieces[A.k].brick === pieces[B.k].brick) continue;
      const q = overlap(A.f.pts, B.f.pts, n); if (!q) continue;
      const sec = faceSection(q, n); if (!sec || sec.A < 2e-6) continue;
      const Lc = Math.abs(pieces[B.k].c[axis] - pieces[A.k].c[axis]);
      bonds.push({ a: A.k, b: B.k, ...sec, ...bondStiffness(Lc, { E: bm.E, G: Gb, j, Ej, Gj }), ...jointStrength(m), kind: axis === 1 ? 'bed' : 'head' });
    }
  }
  // the joints' scatter: a lognormal factor of mean 1 and coefficient of variation `scatter` per mortar bond (its own
  // generator, so the pieces above are the same with and without it)
  if (o.scatter > 0) {
    const g = seeded(((o.seed ?? 1) * 7919 + 104729) >>> 0), sl = Math.sqrt(Math.log(1 + o.scatter * o.scatter)), mu = -sl * sl / 2;
    for (const b of bonds) if (b.joint) { const u1 = Math.max(g(), 1e-12), u2 = g(), f = Math.exp(mu + sl * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)); b.tension *= f; b.cohesion *= f; b.scatter = f; }
  }
  for (const p of pieces) { delete p.cellFaces; p.brickBox = p.box; delete p.box; }
  return { pieces, bonds, bricks: brick, length: nb * L, height: courses * H, thickness: t, jointModulus: { E: Ej, G: Gj } };
}
// --- reinforced concrete ----------------------------------------------------------------------------------------------------
// rcBeam({ size: [length (along x), height, width], origin (its min corner), cell (m: the concrete's Voronoi pieces' size),
// bars: [{ y, z, d }] (each bar along the whole length at (y, z) from the origin, diameter d), segment (m: the bars' pieces),
// seed, concrete: CONCRETE, steel: REBAR, denser: (p) => factor (more concrete pieces where it is above 1, e.g. near an
// impact) }) -> { pieces (concrete first, then each bar's segments: { local, c, density, faces?, kind: 'concrete' | 'bar',
// bar, segment }), bonds, bars: [[piece indices]], groupOf (collision groups: bars never collide with the concrete they
// are cast in, only with the ground, the ball and each other) }
// Concrete: Voronoi cells bonded across their faces with the concrete's strengths and its fracture energy (fib Model Code
// 2010 5.1.5.2: G_F = 73 fcm^0.18 N/m, fcm = fck + 8 MPa: 140 N/m for C30/37). Bars: octagonal segments bonded end to end by
// steel bonds that yield (fy A in tension, the plastic moment fy d^3 / 6 in bending) and break at the strain at maximum
// force; each segment held to the concrete cell round each half of it by a slip bond (MC2010's bond-slip law along the
// bar, at the secant stiffness to the peak; across it the concrete's cover, its stiffness chosen as E_c / (5 d), giving way
// at the concrete's tensile strength over d times the length: the cover splitting off).
export function rcBeam(o = {}) {
  const [Lx, Ly, Lz] = o.size ?? [1, 0.15, 0.15], org = o.origin ?? [0, 0, 0], cell = o.cell ?? 0.06, seg = o.segment ?? 0.1;
  const C = o.concrete ?? CONCRETE, S = o.steel ?? REBAR, rnd = seeded(o.seed ?? 3), dens = o.denser ?? (() => 1);
  const min = org, max = [org[0] + Lx, org[1] + Ly, org[2] + Lz];
  // seeds: a jittered grid, more where denser() asks (rejection by spacing)
  const seeds = [], tries = Math.ceil(Lx * Ly * Lz / cell ** 3 * 12);
  for (let k = 0; k < tries; k++) {
    const p = [min[0] + Lx * rnd(), min[1] + Ly * rnd(), min[2] + Lz * rnd()], h = cell / Math.cbrt(Math.max(1, dens(p)));
    if (seeds.every(q => (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2 > (0.8 * h) ** 2)) seeds.push(p);
  }
  const cells = voronoiCells(min, max, seeds), pieces = [], bonds = [];
  const Gc = C.E / (2 * (1 + C.nu)), GF = 73 * Math.pow(C.compression / 1e6 + 8, 0.18);
  // (a sliver of a cell, much smaller than the rest, would set the whole run's step: such cells are made heavier, to the
  // mass of a cube a third of the cell size across, which slows only them: density scaling, as explicit discrete-element
  // codes do; their extra mass is reported)
  const vMin = (cell / 3) ** 3;
  let added = 0;
  cells.forEach(cell => {
    const verts = []; for (const f of cell.faces) for (const p of f.pts) if (!verts.some(q => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < 1e-9)) verts.push(p);
    const local = new Float32Array(verts.length * 3); verts.forEach((p, i) => { local[i * 3] = p[0] - cell.c[0]; local[i * 3 + 1] = p[1] - cell.c[1]; local[i * 3 + 2] = p[2] - cell.c[2]; });
    const density = cell.volume < vMin ? C.density * vMin / Math.max(cell.volume, 1e-12) : C.density;
    added += (density - C.density) * cell.volume;
    pieces.push({ local, c: cell.c, density, faces: cell.faces.map(f => ({ pts: f.pts.map(p => sub(p, cell.c)), n: f.n, inside: f.tag >= 0 ? 1 : 0 })), kind: 'concrete' });
  });
  cells.forEach((cell, a) => {
    for (const f of cell.faces) {
      if (f.tag < 0 || f.tag <= a) continue;
      const sec = faceSection(f.pts, f.n); if (!sec || sec.A < 1e-6) continue;
      const Lc = Math.abs(dot(sub(cells[f.tag].c, cell.c), sec.n));
      bonds.push({ a, b: f.tag, ...sec, ...bondStiffness(Lc, { E: C.E, G: Gc }), tension: C.tension, compression: C.compression, cohesion: C.cohesion, friction: C.friction, fractureEnergy: GF, shearFractureEnergy: 10 * GF, kind: 'concrete' });
    }
  });
  // the cell holding a point: the nearest seed's
  const cellOf = p => { let best = 0, bd = Infinity; seeds.forEach((q, i) => { const d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2; if (d < bd) { bd = d; best = i; } }); return best; };
  const bars = [];
  for (const [bi, bar] of (o.bars ?? []).entries()) {
    const d = bar.d ?? 0.012, r = d / 2, ns = Math.max(2, Math.round(Lx / seg)), sl = Lx / ns, y = org[1] + bar.y, z = org[2] + bar.z, list = [];
    const A = Math.PI * r * r, I = Math.PI * d ** 4 / 64, Gs = S.E / (2 * (1 + S.nu));
    for (let k = 0; k < ns; k++) {
      const cx = org[0] + (k + 0.5) * sl, L = [];
      for (const xs of [-sl / 2, sl / 2]) for (let q = 0; q < 8; q++) { const th = (q + 0.5) * Math.PI / 4; L.push(xs, r * Math.cos(th), r * Math.sin(th)); }
      list.push(pieces.length);
      // (its faces, for drawing: eight sides and two octagonal ends, about its centre)
      const ring = xs => Array.from({ length: 8 }, (_, q) => { const th = (q + 0.5) * Math.PI / 4; return [xs, r * Math.cos(th), r * Math.sin(th)]; });
      const a0 = ring(-sl / 2), a1 = ring(sl / 2), faces = [{ pts: [...a0].reverse(), n: [-1, 0, 0], inside: 0 }, { pts: a1, n: [1, 0, 0], inside: 0 }];
      for (let q = 0; q < 8; q++) { const q1 = (q + 1) % 8, th = (q + 1) * Math.PI / 4; faces.push({ pts: [a0[q], a0[q1], a1[q1], a1[q]], n: [0, Math.cos(th), Math.sin(th)], inside: 0 }); }
      pieces.push({ local: new Float32Array(L), c: [cx, y, z], density: S.density, kind: 'bar', bar: bi, segment: k, radius: r, length: sl, faces });
    }
    // end to end: steel that yields
    for (let k = 0; k + 1 < ns; k++) {
      const at = [org[0] + (k + 1) * sl, y, z];
      bonds.push({ a: list[k], b: list[k + 1], at, n: [1, 0, 0], t1: [0, 1, 0], A, I1: I, I2: I, c1: r, c2: r, r, ...bondStiffness(sl, { E: S.E, G: Gs }), tension: Infinity, compression: Infinity, cohesion: Infinity, friction: 0,
        steel: { yieldForce: S.yield * A, yieldMoment: S.yield * d ** 3 / 6, ultimateStrain: S.strainAtMax, length: sl, radius: r }, kind: 'bar' });
    }
    // to the concrete round each half of each segment: slip along the bar, the cover across it
    for (let k = 0; k < ns; k++) for (const h of [-0.25, 0.25]) {
      const at = [org[0] + (k + 0.5 + h) * sl, y, z], cc = cellOf(at), L = sl / 2;
      bonds.push({ a: cc, b: list[k], at, n: [1, 0, 0], t1: [0, 1, 0], A: d * L, I1: 0, I2: 0, c1: r, c2: r, r, kn: 0, ks: C.E / (5 * d), tension: C.tension, compression: Infinity, cohesion: Infinity, friction: 0,
        slip: { ...S.slip, perimeter: Math.PI * d, length: L }, kind: 'slip' });
    }
    bars.push(list);
  }
  const nConcrete = cells.length;
  // collision groups: concrete whole (bit 0) / cracked (bit 1) as the network's defaults; bars in bit 3, colliding with
  // neither (the concrete they are cast in) but with everything else
  const groupOf = (k, intact) => k >= nConcrete ? ((0x0008 << 16) | (0xffff & ~0x000b)) : intact ? ((0x0001 << 16) | (0xffff & ~0x0009)) : ((0x0002 << 16) | (0xffff & ~0x0008));
  return { pieces, bonds, bars, groupOf, concrete: nConcrete, fractureEnergy: GF, addedMass: added, mass: Lx * Ly * Lz * C.density };
}

function jointStrength(m, glued = false) {
  return glued ? { tension: Infinity, compression: Infinity, cohesion: Infinity, friction: 0 } : { tension: m.tension, compression: m.compression, cohesion: m.cohesion, friction: m.friction, fractureEnergy: m.fractureEnergy, shearFractureEnergy: m.shearFractureEnergy, compressionFractureEnergy: m.compressionFractureEnergy, residualFriction: m.residualFriction ?? m.friction, joint: true };
}

// --- the network ----------------------------------------------------------------------------------------------------------
// createBondNetwork(R, world, { bodyOf: k => RigidBody, colliderOf: k => Collider (for the collision groups below), groupOf
// (k, intact) => groups (optional, else the defaults), list: bond specs, dt, damping (0..1 of critical, default 0.2),
// soften (>= 1: stiffness divided by it and strengths by its square root, for a live page that steps far slower than the
// bonds' own period: an impact's peak force grows as the square root of the stiffness, so the same bonds fail) })
// A bond spec: { a, b (piece indices; -1: the fixed ground), at: [x, y, z], n (unit, from a to b), t1 (unit, in the face),
// A, I1, I2, c1, c2, r (faceSection), kn, ks (Pa/m), tension, compression, cohesion (Pa), friction, kind (a name),
// steel: { yieldForce, yieldMoment, ultimateStrain, length (m), radius } (yields instead of breaking in bending and
// tension), slip: { tauMax, s1, s2, s3, alpha, residual, perimeter, length, k0 } (along n: a bar's bond to concrete) }.
// -> { apply(dt) (each substep, before the world steps: forces from where the pieces are, failures), alive, broken (count),
//      events (broken on the last apply: { bond, kind, mode, at }), state(i) (the bond's last force and stresses), list,
//      stableDt() (the largest substep the stiffest piece allows), reaction(k) (the force the bonds put on piece k) }
export function createBondNetwork(R, world, o) {
  const zeta = o.damping ?? 0.2, soften = Math.max(1, o.soften ?? 1), sk = 1 / soften, ss = 1 / Math.sqrt(soften);
  const ground = world.createRigidBody(R.RigidBodyDesc.fixed());
  const bodyOf = k => k < 0 ? ground : o.bodyOf(k);
  const slotOf = new Map(), bodies = [];
  const slot = k => { const b = bodyOf(k); let s = slotOf.get(b.handle); if (s === undefined) { s = bodies.length; slotOf.set(b.handle, s); bodies.push(b); } return s; };
  const bonds = o.list.map((s, id) => {
    const A = bodyOf(s.a), B = bodyOf(s.b), ta = A.translation(), qa = A.rotation(), tb = B.translation(), qb = B.rotation();
    const t1 = s.t1, n = s.n, t2 = cross(n, t1);
    const mA = s.a < 0 ? Infinity : A.mass(), mB = s.b < 0 ? Infinity : B.mass(), mEff = Number.isFinite(mA) && Number.isFinite(mB) ? mA * mB / (mA + mB) : Math.min(mA, mB);
    const kn = s.kn * sk, ks = s.ks * sk, K = s.slip ? (s.slip.k0 ?? s.slip.tauMax / s.slip.s1) * s.slip.perimeter * s.slip.length * sk : Math.max(kn, ks) * s.A, Iavg = mEff * (s.c1 * s.c1 + s.c2 * s.c2) / 3;
    return {
      id, a: s.a, b: s.b, sa: slot(s.a), sb: slot(s.b), kind: s.kind, alive: true,
      aL: rot(qa, sub(s.at, [ta.x, ta.y, ta.z]), true), bL: rot(qb, sub(s.at, [tb.x, tb.y, tb.z]), true),
      nL: rot(qa, n, true), t1L: rot(qa, t1, true), t2L: rot(qa, t2, true), r0: qmul(qconj(qa), qb), un0: 0,
      A: s.A, I1: s.I1, I2: s.I2, J: s.I1 + s.I2, c1: Math.max(s.c1, 1e-9), c2: Math.max(s.c2, 1e-9), r: Math.max(s.r, 1e-9),
      kn, ks, ft: s.tension * ss, fc: s.compression * ss, c: s.cohesion * ss, mu: s.friction ?? 0,
      cl: 2 * zeta * Math.sqrt(K * mEff), ca: 2 * zeta * Math.sqrt(kn * Math.max(s.I1, s.I2) * Iavg), mEff,
      steel: s.steel ? { ...s.steel, yieldForce: s.steel.yieldForce * ss, yieldMoment: s.steel.yieldMoment * ss, plastic: 0 } : null,
      slip: s.slip ? { ...s.slip, k0: (s.slip.k0 ?? s.slip.tauMax / s.slip.s1) * sk, tauMax: s.slip.tauMax * ss, s1: s.slip.s1 / ss, s2: s.slip.s2 / ss, s3: s.slip.s3 / ss, sp: 0, smax: 0 } : null,
      F: [0, 0, 0], sigma: 0, tau: 0, mode: null,
      // softening: R per mode from the fracture energies (none given, or a ratio under 1: brittle)
      RT: Math.max(1, s.fractureEnergy ? 2 * s.fractureEnergy * s.kn / (s.tension * s.tension) : 1),
      RS: Math.max(1, s.shearFractureEnergy ? 2 * s.shearFractureEnergy * s.ks / (s.cohesion * s.cohesion) : 1),
      RC: Math.max(1, s.compressionFractureEnergy ? 2 * s.compressionFractureEnergy * s.kn / (s.compression * s.compression) : 1),
      fmax: 0, fmode: null, Rmax: 1, cracked: false,
      // a mortar joint (brickWall's, not glued): one damage for the joint, its friction kept (below)
      joint: !!s.joint && !s.steel && !s.slip, GII: s.shearFractureEnergy ?? 0, muR: s.residualFriction ?? s.friction ?? 0, fTmax: 0, fCmax: 0, s0: null, smax: 0, D: 0,
      cap: (() => { const f = Math.min(s.tension, s.cohesion + 1e6 * (s.friction ?? 0), s.steel ? s.steel.yieldForce / s.A : Infinity, s.slip ? s.slip.tauMax * s.slip.perimeter * s.slip.length / s.A : Infinity) * ss; const lim = Number.isFinite(f) ? f : 1e9; return { force: lim * s.A, moment: lim * Math.min(s.I1 / Math.max(s.c1, 1e-9), s.I2 / Math.max(s.c2, 1e-9)) }; })(),
    };
  });
  // Collisions: pieces whose bonds are all whole do not collide with each other (the bonds are the material between them);
  // a piece that has lost a bond collides with everything (its crack's faces press and slide on each other). The groups
  // are Rapier collision groups: intact pieces in bit 0 with bit 0 left out of what they collide with; loose ones in bit 1.
  const INTACT = o.groups?.intact ?? ((0x0001 << 16) | 0xfffe), LOOSE = o.groups?.loose ?? ((0x0002 << 16) | 0xffff);
  const colliderOf = o.colliderOf ?? null, loose = new Set();
  const loosen = k => { if (k < 0 || loose.has(k) || !colliderOf) return; loose.add(k); const c = colliderOf(k); if (c) c.setCollisionGroups(o.groupOf?.(k, false) ?? LOOSE); };
  if (colliderOf) for (const B of bonds) for (const k of [B.a, B.b]) if (k >= 0 && !loose.has(k)) { const c = colliderOf(k); if (c && !c.__bondGrouped) { c.setCollisionGroups(o.groupOf?.(k, true) ?? INTACT); c.__bondGrouped = true; } }
  const nb = bodies.length, X = new Float64Array(nb * 3), C = new Float64Array(nb * 3), Q = new Float64Array(nb * 4), Vl = new Float64Array(nb * 3), W = new Float64Array(nb * 3);
  const Fa = new Float64Array(nb * 3), Ta = new Float64Array(nb * 3), dyn = bodies.map(b => b.isDynamic());
  let broken = 0, cracked = 0, events = [];
  const counts = {};

  // tau(s) of the bond-slip law (fib MC2010 6.1.1)
  const slipTau = (L, s) => { s = Math.abs(s); if (s <= L.s1) return L.tauMax * (s / L.s1) ** L.alpha; if (s <= L.s2) return L.tauMax; if (s <= L.s3) return L.tauMax - (L.tauMax - L.tauMax * L.residual) * (s - L.s2) / (L.s3 - L.s2); return L.tauMax * L.residual; };

  function apply(dt) {
    events = [];
    for (let s = 0; s < nb; s++) {
      const b = bodies[s], t = b.translation(), q = b.rotation(), c = b.worldCom ? b.worldCom() : t, v = b.linvel(), w = b.angvel();
      X[s * 3] = t.x; X[s * 3 + 1] = t.y; X[s * 3 + 2] = t.z; C[s * 3] = c.x; C[s * 3 + 1] = c.y; C[s * 3 + 2] = c.z;
      Q[s * 4] = q.x; Q[s * 4 + 1] = q.y; Q[s * 4 + 2] = q.z; Q[s * 4 + 3] = q.w;
      Vl[s * 3] = v.x; Vl[s * 3 + 1] = v.y; Vl[s * 3 + 2] = v.z; W[s * 3] = w.x; W[s * 3 + 1] = w.y; W[s * 3 + 2] = w.z;
    }
    Fa.fill(0); Ta.fill(0);
    for (const B of bonds) {
      if (!B.alive) continue;
      const i = B.sa, j = B.sb, qi = { x: Q[i * 4], y: Q[i * 4 + 1], z: Q[i * 4 + 2], w: Q[i * 4 + 3] }, qj = { x: Q[j * 4], y: Q[j * 4 + 1], z: Q[j * 4 + 2], w: Q[j * 4 + 3] };
      const ai = rot(qi, B.aL), bj = rot(qj, B.bL);
      const pi = [X[i * 3] + ai[0], X[i * 3 + 1] + ai[1], X[i * 3 + 2] + ai[2]], pj = [X[j * 3] + bj[0], X[j * 3 + 1] + bj[1], X[j * 3 + 2] + bj[2]];
      const n = rot(qi, B.nL), t1 = rot(qi, B.t1L), t2 = rot(qi, B.t2L), d = sub(pj, pi);
      let un = dot(d, n) - B.un0;
      const u1 = dot(d, t1), u2 = dot(d, t2);
      // the rotation of j relative to i since the bond was made (or last yielded), in i's frame
      const th = qlog(qmul(qmul(qconj(qi), qj), qconj(B.r0))), thn = dot(th, B.nL), th1 = dot(th, B.t1L), th2 = dot(th, B.t2L);
      let Fn, F1, F2, Mn, M1, M2;
      if (B.slip) {
        // a bar in concrete: along the bar (n), the bond-slip law over the bar's surface; across it, held as the concrete holds
        const L = B.slip, area = L.perimeter * L.length, s = un;
        L.smax = Math.max(L.smax, Math.abs(s));
        let tau = L.k0 * (s - L.sp); const env = slipTau(L, L.smax);
        if (Math.abs(tau) > env) { tau = Math.sign(tau) * env; L.sp = s - tau / L.k0; }
        Fn = tau * area; F1 = B.ks * B.A * u1; F2 = B.ks * B.A * u2; Mn = 0; M1 = 0; M2 = 0;
        B.tau = Math.abs(tau);
        // the concrete round the bar splits off (its tensile strength over the cover's area), or the bar has left the piece
        const across = Math.hypot(F1, F2) / B.A;
        B.sigma = across;
        if (across > B.ft || Math.abs(s) > L.length) { B.alive = false; B.mode = across > B.ft ? 'split' : 'pulled-out'; broken++; loosen(B.a); loosen(B.b); counts[B.kind] = (counts[B.kind] ?? 0) + 1; events.push({ bond: B.id, kind: B.kind, mode: B.mode, at: [(pi[0] + pj[0]) / 2, (pi[1] + pj[1]) / 2, (pi[2] + pj[2]) / 2] }); continue; }
      } else {
        Fn = B.kn * B.A * un; F1 = B.ks * B.A * u1; F2 = B.ks * B.A * u2;
        Mn = B.ks * B.J * thn; M1 = B.kn * B.I1 * th1; M2 = B.kn * B.I2 * th2;
        if (B.steel) {
          // steel yields: past the yield force the rest length moves, past the plastic moment the rest rotation (a hinge),
          // and the bar breaks once the plastic strain at its surface passes the ultimate strain
          const S = B.steel;
          if (Math.abs(Fn) > S.yieldForce) { const over = un - Math.sign(Fn) * S.yieldForce / (B.kn * B.A); B.un0 += over; S.plastic += Math.abs(over) / S.length; Fn = Math.sign(Fn) * S.yieldForce; }
          const Mb = Math.hypot(M1, M2);
          if (Mb > S.yieldMoment) {
            const k = S.yieldMoment / Mb, e1 = th1 * (1 - k), e2 = th2 * (1 - k);
            // move the rest rotation by the plastic part (in i's frame: rotate r0 by the excess)
            const ex = [B.t1L[0] * e1 + B.t2L[0] * e2, B.t1L[1] * e1 + B.t2L[1] * e2, B.t1L[2] * e1 + B.t2L[2] * e2];
            B.r0 = qmul(qexp(ex), B.r0);
            S.plastic += Math.hypot(e1, e2) * S.radius / S.length;
            M1 *= k; M2 *= k;
          }
          B.sigma = Math.abs(Fn) / B.A + Math.hypot(M1, M2) / (B.I1 / B.c1); B.tau = Math.hypot(F1, F2) / B.A;
          if (S.plastic > S.ultimateStrain) { B.alive = false; B.mode = 'ruptured'; broken++; loosen(B.a); loosen(B.b); counts[B.kind] = (counts[B.kind] ?? 0) + 1; events.push({ bond: B.id, kind: B.kind, mode: B.mode, at: [(pi[0] + pj[0]) / 2, (pi[1] + pj[1]) / 2, (pi[2] + pj[2]) / 2] }); continue; }
        } else if (B.joint) {
          // a mortar joint, as the interface of a masonry micro-model (Lourenco and Rots 1997, "Multisurface interface model
          // for analysis of masonry structures", J. Eng. Mech. 123(7): 660-668: tension cut-off and Coulomb friction, each
          // softening over its fracture energy, the friction kept): one damage D for the joint, from its opening past its
          // tensile strength (spent over the mode-I fracture energy, the straight line below: R = 2 G_I kn / ft^2) and its
          // slip past its shear strength (the cohesion lost along a straight line over the mode-II fracture energy: gone
          // once it has slipped 2 G_II / c beyond the slip at its peak). What is left holds ft (1 - D) in tension and
          // c (1 - D) + mu(D) sigma in shear, mu(D) going from the peak's friction to the residual one measured (MASONRY):
          // a cracked joint pressed shut keeps its friction while its cohesion goes, and a joint that has slid is weaker
          // than its neighbours, so the damage stays where it started. At D = 1 the bond is gone and the pieces' contacts
          // carry the friction (give the rigid world the residual coefficient).
          const bend = Math.abs(M1) * B.c1 / Math.max(B.I1, 1e-30) + Math.abs(M2) * B.c2 / Math.max(B.I2, 1e-30);
          const sigT = Fn / B.A + bend, sigC = -Fn / B.A + bend, tau = Math.hypot(F1, F2) / B.A + Math.abs(Mn) * B.r / Math.max(B.J, 1e-30);
          const fT = sigT / B.ft, fC = sigC / B.fc;
          if (fT > B.fTmax) B.fTmax = fT;
          if (fC > B.fCmax) B.fCmax = fC;
          const DT = B.fTmax > 1 ? (B.RT > 1 ? Math.min(1, (B.fTmax - 1) / (B.RT - 1)) : 1) : 0;
          // (crushing as before: past the compressive strength it softens to nothing at RC)
          if (B.fCmax > 1 && Fn < 0) Fn *= Math.max(0, (1 - (B.fCmax - 1) / (B.RC - 1)) / B.fCmax);
          const pressed = Math.max(0, -Fn / B.A), slip = tau / B.ks;
          if (B.s0 === null && tau > B.c + B.mu * pressed) B.s0 = slip;
          if (slip > B.smax) B.smax = slip;
          const DS = B.s0 === null ? 0 : B.GII > 0 && B.c > 0 ? Math.min(1, Math.max(0, B.smax - B.s0) * B.c / (2 * B.GII)) : 1;
          B.D = Math.max(B.D, DT, DS);
          const fS = tau / (B.c + B.mu * pressed), f = Math.max(fT, fC, fS);
          if (f > B.fmax) { B.fmax = f; B.fmode = f === fT ? 'tension' : f === fC ? 'compression' : 'shear'; }
          if ((B.D > 0 || B.fCmax > 1) && !B.cracked) { B.cracked = true; cracked++; }
          B.sigma = sigT; B.tau = tau;
          const mode = B.fCmax >= B.RC ? 'compression' : B.D >= 1 ? (DT >= DS ? 'tension' : 'shear') : null;
          if (mode) { B.alive = false; B.mode = mode; broken++; loosen(B.a); loosen(B.b); counts[B.kind] = (counts[B.kind] ?? 0) + 1; events.push({ bond: B.id, kind: B.kind, mode, at: [(pi[0] + pj[0]) / 2, (pi[1] + pj[1]) / 2, (pi[2] + pj[2]) / 2] }); continue; }
          if (B.D > 0 || B.fTmax > 1) { const kT = (1 - B.D) / Math.max(1, B.fTmax); if (Fn > 0) Fn *= kT; M1 *= kT; M2 *= kT; }
          const cap = B.c * (1 - B.D) + (B.mu + (B.muR - B.mu) * B.D) * pressed;
          if (tau > cap) { const k = cap / tau; F1 *= k; F2 *= k; Mn *= k; }
        } else {
          // stress at the most loaded edge of the face: normal force over the area plus bending over the section moduli
          const bend = Math.abs(M1) * B.c1 / Math.max(B.I1, 1e-30) + Math.abs(M2) * B.c2 / Math.max(B.I2, 1e-30);
          const sigT = Fn / B.A + bend, sigC = -Fn / B.A + bend, tau = Math.hypot(F1, F2) / B.A + Math.abs(Mn) * B.r / Math.max(B.J, 1e-30);
          const pressed = Math.max(0, -Fn / B.A);
          // how far past its strength the bond is pushed, per failure mode (the elastic stress over the strength: a measure
          // of its deformation); past 1 it softens along a straight line to nothing at R, the ratio of the deformation at
          // which its fracture energy is spent to the one at its peak (R = 2 G_f k / f^2: the crack's opening at zero
          // stress over the opening at the strength), so a crack takes its measured fracture energy as it opens
          const fT = sigT / B.ft, fC = sigC / B.fc, fS = tau / (B.c + B.mu * pressed);
          let f = fT, R = B.RT, m = 'tension';
          if (fC > f) { f = fC; R = B.RC; m = 'compression'; }
          if (fS > f) { f = fS; R = B.RS; m = 'shear'; }
          if (f > B.fmax) { B.fmax = f; B.fmode = m; B.Rmax = R; if (f > 1 && !B.cracked) { B.cracked = true; cracked++; } }
          B.sigma = sigT; B.tau = tau;
          const mode = B.fmax >= B.Rmax ? B.fmode : null;
          if (!mode && B.fmax > 1) {
            const k = Math.max(0, (1 - (B.fmax - 1) / (B.Rmax - 1)) / B.fmax);
            if (!(Fn < 0 && B.fmode !== 'compression')) Fn *= k;   // a crack closed in compression still bears
            F1 *= k; F2 *= k; Mn *= k; M1 *= k; M2 *= k;
          }
          if (mode) { B.alive = false; B.mode = mode; broken++; loosen(B.a); loosen(B.b); counts[B.kind] = (counts[B.kind] ?? 0) + 1; events.push({ bond: B.id, kind: B.kind, mode, at: [(pi[0] + pj[0]) / 2, (pi[1] + pj[1]) / 2, (pi[2] + pj[2]) / 2] }); continue; }
        }
      }
      // damping: a dashpot on the relative velocity at the bond and the relative spin
      const p = [(pi[0] + pj[0]) / 2, (pi[1] + pj[1]) / 2, (pi[2] + pj[2]) / 2];
      const ri = [p[0] - C[i * 3], p[1] - C[i * 3 + 1], p[2] - C[i * 3 + 2]], rj = [p[0] - C[j * 3], p[1] - C[j * 3 + 1], p[2] - C[j * 3 + 2]];
      const wi = [W[i * 3], W[i * 3 + 1], W[i * 3 + 2]], wj = [W[j * 3], W[j * 3 + 1], W[j * 3 + 2]], vi = cross(wi, ri), vj = cross(wj, rj);
      const vr = [Vl[j * 3] + vj[0] - Vl[i * 3] - vi[0], Vl[j * 3 + 1] + vj[1] - Vl[i * 3 + 1] - vi[1], Vl[j * 3 + 2] + vj[2] - Vl[i * 3 + 2] - vi[2]];
      const wr = [wj[0] - wi[0], wj[1] - wi[1], wj[2] - wi[2]];
      // the force on j (and its opposite on i), at p; the moment on j (and its opposite on i)
      // (the dashpot never pushes harder than the bond could hold: its force at most the bond's strength over its face, its
      // moment at most that over the section; else a piece knocked out at speed would drag its neighbours with it through
      // bonds that have already given)
      let cl = B.cl, ca = B.ca;
      const vrl = Math.hypot(vr[0], vr[1], vr[2]), wrl = Math.hypot(wr[0], wr[1], wr[2]), cap = B.cap;
      if (cl * vrl > cap.force) cl = cap.force / vrl;
      if (ca * wrl > cap.moment) ca = cap.moment / wrl;
      const F = [0, 1, 2].map(k => -(Fn * n[k] + F1 * t1[k] + F2 * t2[k]) - cl * vr[k]);
      const M = [0, 1, 2].map(k => -(Mn * n[k] + M1 * t1[k] + M2 * t2[k]) - ca * wr[k]);
      B.F = [-F[0], -F[1], -F[2]];   // what j pulls i with (tension: along n)
      const tj = cross(rj, F), ti = cross(ri, F);
      Fa[j * 3] += F[0]; Fa[j * 3 + 1] += F[1]; Fa[j * 3 + 2] += F[2]; Ta[j * 3] += tj[0] + M[0]; Ta[j * 3 + 1] += tj[1] + M[1]; Ta[j * 3 + 2] += tj[2] + M[2];
      Fa[i * 3] -= F[0]; Fa[i * 3 + 1] -= F[1]; Fa[i * 3 + 2] -= F[2]; Ta[i * 3] -= ti[0] + M[0]; Ta[i * 3 + 1] -= ti[1] + M[1]; Ta[i * 3 + 2] -= ti[2] + M[2];
    }
    for (let s = 0; s < nb; s++) {
      if (!dyn[s]) continue;
      const fx = Fa[s * 3] * dt, fy = Fa[s * 3 + 1] * dt, fz = Fa[s * 3 + 2] * dt, tx = Ta[s * 3] * dt, ty = Ta[s * 3 + 1] * dt, tz = Ta[s * 3 + 2] * dt;
      if (fx || fy || fz) bodies[s].applyImpulse({ x: fx, y: fy, z: fz }, true);
      if (tx || ty || tz) bodies[s].applyTorqueImpulse({ x: tx, y: ty, z: tz }, true);
    }
  }
  return {
    apply, list: bonds, ground,
    get broken() { return broken; }, get cracked() { return cracked; }, get events() { return events; }, get counts() { return { ...counts }; },
    get alive() { let a = 0; for (const B of bonds) if (B.alive) a++; return a; },
    state(i) { const B = bonds[i]; return { alive: B.alive, mode: B.mode, kind: B.kind, force: B.F.slice(), sigma: B.sigma, tau: B.tau, plastic: B.steel ? B.steel.plastic : 0, slip: B.slip ? { smax: B.slip.smax, sp: B.slip.sp } : null }; },
    // the force the live bonds put on piece k (N, world), from the last apply (excluding damping's share is not separated)
    reaction(k) { const s = slotOf.get(bodyOf(k).handle); return s === undefined ? [0, 0, 0] : [Fa[s * 3], Fa[s * 3 + 1], Fa[s * 3 + 2]]; },
    // the largest substep the stiffest piece allows (explicit integration: omega dt < 0.5, omega^2 = the sum of its bonds'
    // stiffness over its mass), with the bonds' softening in it
    stableDt() {
      const sum = new Float64Array(nb), rsum = new Float64Array(nb);
      for (const B of bonds) { const k = B.kn * B.A, kr = B.kn * Math.max(B.I1, B.I2) + B.ks * B.A * B.r * B.r; sum[B.sa] += k; sum[B.sb] += k; rsum[B.sa] += kr; rsum[B.sb] += kr; }
      let w = 0;
      for (let s = 0; s < nb; s++) {
        if (!dyn[s]) continue;
        const m = bodies[s].mass(), I = bodies[s].principalInertia(), Imin = Math.min(I.x, I.y, I.z);
        w = Math.max(w, Math.sqrt(sum[s] / m), Imin > 0 ? Math.sqrt(rsum[s] / Imin) : 0);
      }
      return w > 0 ? 0.5 / w : Infinity;   // (explicit integration is stable to 2 / omega: this keeps a factor of four)
    },
  };
}
