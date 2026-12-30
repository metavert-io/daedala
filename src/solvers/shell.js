// Thin shells of metal: a drinks can crushed in a press, a steel panel dented by a ball, a sheet torn. A triangle mesh of
// point masses whose membrane is a constant-strain triangle (plane-stress St Venant-Kirchhoff on the Green strain, so it
// rotates freely) and whose bending is a hinge across every inner edge (the discrete shell of Grinspun, Hirani, Desbrun and
// Schroeder 2003, with the dihedral angle's gradient after Bridson, Marino and Fedkiw 2003), stepped explicitly
// (symplectic Euler) at the step the waves in it allow. Metal yields: each triangle's plastic strain grows past von Mises'
// yield (a return to the yield surface, plane stress, isotropic linear hardening to the tensile strength), and each hinge's
// plastic rest angle moves once its moment passes the fully plastic moment sigma_y t^2 / 4 per unit length, so a dent stays
// and a fold stays folded. Past the material's failure strain a triangle's edge across its greatest tension breaks and the
// mesh is split there (its points duplicated where the broken edges cut a point's fan of triangles in two), so a tear opens
// and runs, ragged as the mesh. Contacts: the ground, moving rigid plates (a press: plates driven at a speed, with points
// clamped to them or pushed by them, each reporting the force on it), dynamic spheres (a steel ball: its momentum exchanged
// with the points it hits, both ways), and the shell on itself (folds do not pass through each other). Plain JavaScript
// with no imports, so the same file runs in a scene, a bake and live in a web page.
//
// createShell({ P: Float32Array|Float64Array (xyz per point), tris: Int32Array|Array (three points each), material (a
// SHELL_MATERIALS entry or { E (Pa), nu, density (kg/m^3), yield (Pa), uts (Pa), elongation (the plastic strain taken in
// tension that tears it), hardening (Pa; default (uts - yield) / elongation), tearEnergy (J/m^2 of crack, optional: the
// failure strain is then what makes the band the tear runs in, an element wide but never narrower than the sheet is thick,
// dissipate that much per area it opens) }), thickness (m, or per triangle: Float32Array), pinned: Uint8Array (per point),
// ground: y | (x, z) => y | null, friction (0..1), platens: [{ point: [x, y, z], normal (toward the shell), velocity:
// [x, y, z] | (t) => [x, y, z], clamp: [point indices] (they move with the plate), contact (true: points are pushed by
// it) }], spheres: [{ center, radius, mass, velocity }], gravity (m/s^2), damping (1/s), massScale (>= 1: every point
// that much heavier, for a slow press, so the step can be longer; impacts keep 1), selfContact (false, true or a distance
// in m), tear (true: break past the failure strain), maxPoints (room for the points tearing adds) })
// -> { step(dt, substeps = 0 (0: as many as the stable step needs; returns how many it took)), P (Float64Array, capacity
//      maxPoints; the first count() points), V, tris() (changes as it tears), count(), triCount(), plastic (per triangle,
//      equivalent plastic strain), damage (per triangle, the part taken in tension), hingePlastic, parentOf (per point, the
//      point a tear split it from, -1 for the mesh's own), torn (edges broken), platens (each with force [x, y, z] and load
//      (N, pushing it back along its normal), averaged over the last step, and travel (m)), spheres (center, velocity,
//      impulse over the last step), time, stableDt(), cutWhere((a, b) => bool) (notch it: cut the inner edges whose points
//      pass), setDamping(c), forces() (for tests), energy() -> { kinetic, elastic, membrane, bending, plastic, damping,
//      contact, contactSpring, external, gravity } (J), momentum() -> [x, y, z] (points and spheres), maxPlastic() }
// recordShell(shell) records a run for a page; shellCan and shellSheet make the meshes. Two resolutions, as a page and a
// bake want them (costs on this machine, one core): a can of 24 segments round (384 points) hit by the ball, 1/2000 slow
// motion, 2.7 ms a page frame; 96 segments (5,952 points), pressed, about 2 ms a step, 50 s for a 30 mm crush. A 0.5 m
// steel panel of 35 mm sides, 1/1000 slow motion, 1.1 ms a frame (25 mm: 2.9 ms); 10 mm sides drawn in to 4 mm under the
// ball, 0.7 ms a step of 0.33 us. The step is the explicit one the metal's waves allow (about the narrowest triangle's
// height over 5 km/s): live, metal is filmed in slow motion, or pressed with massScale.
//
// Measured data the presets use (each test cites its own checks):
// - 3104-H19 can body stock: E 69.0 GPa, nu 0.33, yield 293 MPa, tensile 328 MPa, elongation 6.1 % (tensile tests of milled
//   can-wall specimens, PN-EN 10002-1): Wedrychowicz, Kustra and Milenin, "A numerical and experimental analysis of the
//   mechanical behavior of the aluminum beverage can with internal varnish layers during axial load force testing",
//   Materials 16(19) 6603 (2023), doi:10.3390/ma16196603. Wall 95 um; density 2,720 kg/m^3 (AA3104, Aluminum
//   Association). Their measured axial collapse load: 1,031 +- 24 N.
// - DC04 cold-rolled deep-drawing steel (EN 10130; e.g. SSAB Form 04's sheet, which meets it: yield at most 210 MPa,
//   tensile 270-350 MPa, elongation A80 >= 38 %; the standard's yield 140-210 MPa): E 210 GPa, nu 0.3, density
//   7,850 kg/m^3. The preset takes the middle of each range (yield 175 MPa, tensile 310 MPa): chosen, any DC04 sheet is in
//   them.
// - 5754-H111 aluminium sheet, 1.8 mm: yield 153.9 MPa, tensile 265 MPa, E 68 GPa, and its essential work of fracture
//   63 kJ/m^2 (DENT specimens 60 mm wide, ligaments 4-14 mm): Abdellah, Ghazaly, Kamal, Seleem and Abdel-Jaber, "Ductile
//   fracture toughness of Al 5754-H111 alloy using essential work of fracture method", AIMS Materials Science 10(2)
//   370-389 (2023), doi:10.3934/matersci.2023020. Their elongation (1.2) is not usable; the preset takes 17 %, about
//   EN 485-2's least for H111 sheet (chosen: it sets only how fast the metal hardens to its tensile strength).
export const SHELL_MATERIALS = {
  can3104: { name: '3104-H19 can body', E: 69e9, nu: 0.33, density: 2720, yield: 293e6, uts: 328e6, elongation: 0.061, thickness: 95e-6 },
  steelDC04: { name: 'DC04 deep-drawing steel', E: 210e9, nu: 0.3, density: 7850, yield: 175e6, uts: 310e6, elongation: 0.38, thickness: 0.8e-3 },
  al5754: { name: '5754-H111 aluminium sheet', E: 68e9, nu: 0.33, density: 2670, yield: 153.9e6, uts: 265e6, elongation: 0.17, tearEnergy: 63e3, thickness: 1.8e-3 },
};

// the bending hinges' energy scale on the meshes the builders make (near-equilateral triangles): the discrete shell's
// energy (D/2) theta^2 |e|^2 / A_e (A_e a third of the two triangles' area) against the plate's D kappa^2 / 2, measured
// on a sheet of them bent into a cylinder: three times the plate's, so a third (test/unit/shell.test.js checks it)
export const HINGE_CALIBRATION = 1 / 3;

export function createShell(o) {
  const mat = { ...(o.material ?? SHELL_MATERIALS.steelDC04) };
  const E = mat.E, nu = mat.nu ?? 0.3, rho = mat.density ?? 7850, sy0 = mat.yield ?? Infinity, uts = Math.max(mat.uts ?? sy0, sy0);
  const elong = mat.elongation ?? Infinity, Hk = mat.hardening ?? (Number.isFinite(elong) && elong > 0 ? (uts - sy0) / elong : 0);
  const flow = ep => Math.min(uts, sy0 + Hk * ep);
  const lam = E * nu / (1 - nu * nu), mu = E / (2 * (1 + nu));
  const n0 = o.P.length / 3, cap = Math.max(n0, o.maxPoints ?? (o.tear ? Math.ceil(n0 * 1.5) + 64 : n0));
  const P = new Float64Array(cap * 3), V = new Float64Array(cap * 3), F = new Float64Array(cap * 3);
  P.set(o.P);
  const pinned = new Uint8Array(cap); if (o.pinned) pinned.set(o.pinned);
  const massScale = Math.max(1, o.massScale ?? 1), g = o.gravity ?? 9.81, friction = o.friction ?? 0.3;
  let damping = o.damping ?? 0;
  let n = n0;
  let T = Int32Array.from(o.tris);
  const nt = T.length / 3;
  const thick = new Float64Array(nt);
  if (typeof o.thickness === 'number' || o.thickness == null) thick.fill(o.thickness ?? mat.thickness ?? 1e-3); else thick.set(o.thickness);
  // rest shape of each triangle: its inverse rest matrix in its own plane, its area; plastic strain (Green, rest frame)
  const Bm = new Float64Array(nt * 4), A0 = new Float64Array(nt), Ep = new Float64Array(nt * 3), eq = new Float64Array(nt), hAlt = new Float64Array(nt);
  // the plastic strain a triangle took while stretched (its in-plane mean stress tensile): what tears it (metal folded or
  // crushed flows far past its tensile elongation without breaking)
  const dmg = new Float64Array(nt), failed = new Uint8Array(nt);
  for (let t = 0; t < nt; t++) {
    const a = T[t * 3], b = T[t * 3 + 1], c = T[t * 3 + 2];
    const e1 = [P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]], e2 = [P[c * 3] - P[a * 3], P[c * 3 + 1] - P[a * 3 + 1], P[c * 3 + 2] - P[a * 3 + 2]];
    const l1 = Math.hypot(e1[0], e1[1], e1[2]), u = e1.map(x => x / l1);
    const nn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]], ln = Math.hypot(nn[0], nn[1], nn[2]);
    if (!(ln > 0)) throw new Error(`Triangle ${t} has no area.`);
    const w = [(nn[1] * u[2] - nn[2] * u[1]) / ln, (nn[2] * u[0] - nn[0] * u[2]) / ln, (nn[0] * u[1] - nn[1] * u[0]) / ln];
    const d1x = l1, d1y = 0, d2x = e2[0] * u[0] + e2[1] * u[1] + e2[2] * u[2], d2y = e2[0] * w[0] + e2[1] * w[1] + e2[2] * w[2];
    const det = d1x * d2y - d2x * d1y;
    Bm[t * 4] = d2y / det; Bm[t * 4 + 1] = -d2x / det; Bm[t * 4 + 2] = -d1y / det; Bm[t * 4 + 3] = d1x / det;
    A0[t] = Math.abs(det) / 2;
    const l2 = Math.hypot(e2[0], e2[1], e2[2]), l3 = Math.hypot(e2[0] - e1[0], e2[1] - e1[1], e2[2] - e1[2]);
    hAlt[t] = 2 * A0[t] / Math.max(l1, l2, l3);
  }
  // each triangle's failure strain: the material's, or (with a tear energy) what makes the band a tear runs in dissipate
  // that energy per area of crack: G = sigma_flow eps_f b, sigma_flow the mean of yield and tensile strength, b the band's
  // width: the element's, but never narrower than the sheet is thick (a sheet tears in a neck about as tall as it is
  // thick: Cotterell and Reddel, Int. J. Fracture 13 (1977) 267, so smaller elements share one neck)
  const epsF = new Float64Array(nt).fill(elong);
  if (mat.tearEnergy) for (let t = 0; t < nt; t++) epsF[t] = mat.tearEnergy / ((sy0 + uts) / 2 * Math.max(hAlt[t], thick[t]));
  // which triangle edges are cut (the tear): cut[t * 3 + k] for the edge from corner k to corner k + 1
  const cut = new Uint8Array(nt * 3);
  const mass = new Float64Array(cap), inv = new Float64Array(cap);
  const remass = () => {
    mass.fill(0);
    for (let t = 0; t < nt; t++) { const m = A0[t] * thick[t] * rho / 3; for (let k = 0; k < 3; k++) mass[T[t * 3 + k]] += m; }
    for (let i = 0; i < n; i++) inv[i] = pinned[i] || !(mass[i] > 0) ? 0 : 1 / (mass[i] * massScale);
  };
  remass();
  // hinges: [a, b] the edge, c and d the far corners of its two triangles (t1, t2), rest angle (plastic), stiffness, plastic
  let H = null, nh = 0;
  const hingeState = new Map();   // triangle pair -> [rest angle, plastic strain] (kept across tears)
  const D0 = t => E * t ** 3 / (12 * (1 - nu * nu));
  function dihedral(a, b, c, d) {
    // the angle between the triangles (c, a, b) and (d, b, a) across the edge a-b, signed; 0 flat
    const ex = P[b * 3] - P[a * 3], ey = P[b * 3 + 1] - P[a * 3 + 1], ez = P[b * 3 + 2] - P[a * 3 + 2];
    const n1 = crossAt(c, a, b), n2 = crossAt(d, b, a);
    const l1 = Math.hypot(n1[0], n1[1], n1[2]), l2 = Math.hypot(n2[0], n2[1], n2[2]), le = Math.hypot(ex, ey, ez);
    if (!(l1 > 0 && l2 > 0 && le > 0)) return 0;
    const cs = (n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2]) / (l1 * l2);
    const cx = n1[1] * n2[2] - n1[2] * n2[1], cy = n1[2] * n2[0] - n1[0] * n2[2], cz = n1[0] * n2[1] - n1[1] * n2[0];
    const sn = (cx * ex + cy * ey + cz * ez) / (l1 * l2 * le);
    return Math.atan2(sn, cs);
  }
  function crossAt(p, q, r) {   // (p - q) x (p - r)
    const ax = P[p * 3] - P[q * 3], ay = P[p * 3 + 1] - P[q * 3 + 1], az = P[p * 3 + 2] - P[q * 3 + 2];
    const bx = P[p * 3] - P[r * 3], by = P[p * 3 + 1] - P[r * 3 + 1], bz = P[p * 3 + 2] - P[r * 3 + 2];
    return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
  }
  // rest positions (for the hinges' rest angles and stiffness, from the shape as made)
  const R0 = Float64Array.from(o.P);
  function restDihedral(a, b, c, d) {
    const save = [a, b, c, d].map(i => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]), src = [a, b, c, d].map(i => origin[i]);
    [a, b, c, d].forEach((i, k) => { P[i * 3] = R0[src[k] * 3]; P[i * 3 + 1] = R0[src[k] * 3 + 1]; P[i * 3 + 2] = R0[src[k] * 3 + 2]; });
    const th = dihedral(a, b, c, d);
    [a, b, c, d].forEach((i, k) => { P[i * 3] = save[k][0]; P[i * 3 + 1] = save[k][1]; P[i * 3 + 2] = save[k][2]; });
    return th;
  }
  const origin = new Int32Array(cap); for (let i = 0; i < n0; i++) origin[i] = i;   // the rest point a split point came from
  const parent = new Int32Array(cap).fill(-1);   // the point a split point was split from (-1: one of the mesh's own)
  function buildHinges() {
    const edges = new Map(); nh = 0;
    for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) {
      if (cut[t * 3 + k]) continue;
      const a = T[t * 3 + k], b = T[t * 3 + (k + 1) % 3], key = a < b ? a * cap + b : b * cap + a;
      const e = edges.get(key); if (e) e.push(t, k); else edges.set(key, [t, k]);
    }
    const list = [];
    for (const e of edges.values()) {
      if (e.length !== 4) continue;
      const [t1, k1, t2, k2] = e;
      if (cut[t2 * 3 + k2]) continue;
      const a = T[t1 * 3 + k1], b = T[t1 * 3 + (k1 + 1) % 3], c = T[t1 * 3 + (k1 + 2) % 3], d = T[t2 * 3 + (k2 + 2) % 3];
      list.push([a, b, c, d, t1, t2]);
    }
    H = { a: new Int32Array(list.length), b: new Int32Array(list.length), c: new Int32Array(list.length), d: new Int32Array(list.length), t1: new Int32Array(list.length), t2: new Int32Array(list.length), rest: new Float64Array(list.length), k: new Float64Array(list.length), Mp: new Float64Array(list.length), len: new Float64Array(list.length), Ae: new Float64Array(list.length), th: new Float64Array(list.length), eq: new Float64Array(list.length) };
    list.forEach(([a, b, c, d, t1, t2], h) => {
      H.a[h] = a; H.b[h] = b; H.c[h] = c; H.d[h] = d; H.t1[h] = t1; H.t2[h] = t2;
      const ra = origin[a], rb = origin[b], le = Math.hypot(R0[rb * 3] - R0[ra * 3], R0[rb * 3 + 1] - R0[ra * 3 + 1], R0[rb * 3 + 2] - R0[ra * 3 + 2]);
      const Ae = (A0[t1] + A0[t2]) / 3, th = (thick[t1] + thick[t2]) / 2;
      H.len[h] = le; H.Ae[h] = Ae; H.th[h] = th;
      H.k[h] = HINGE_CALIBRATION * D0(th) * le * le / Ae;
      const key = t1 < t2 ? t1 * nt + t2 : t2 * nt + t1, st = hingeState.get(key);
      if (st) { H.rest[h] = st[0]; H.eq[h] = st[1]; } else { H.rest[h] = restDihedral(a, b, c, d); H.eq[h] = 0; }
    });
    nh = list.length;
  }
  const saveHinges = () => { if (!H) return; for (let h = 0; h < nh; h++) { const t1 = H.t1[h], t2 = H.t2[h]; hingeState.set(t1 < t2 ? t1 * nt + t2 : t2 * nt + t1, [H.rest[h], H.eq[h]]); } };
  buildHinges();
  // neighbours of each point in the mesh as it was made (CSR), for self-contact to skip the points it is joined to
  let nbStart = null, nbList = null;
  function buildNeighbours() {
    const deg = new Int32Array(n + 1);
    for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) deg[T[t * 3 + k] + 1] += 2;
    for (let i = 0; i < n; i++) deg[i + 1] += deg[i];
    const fill = deg.slice(0, n), list = new Int32Array(deg[n]);
    for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) { const a = T[t * 3 + k], b = T[t * 3 + (k + 1) % 3], c = T[t * 3 + (k + 2) % 3]; list[fill[a]++] = b; list[fill[a]++] = c; }
    nbStart = deg; nbList = list;
  }
  const scDist = o.selfContact === true ? null : (typeof o.selfContact === 'number' ? o.selfContact : 0);
  let rc = 0;
  if (o.selfContact) {
    let s = 0, cnt = 0; for (let t = 0; t < nt; t++) { s += Math.sqrt(A0[t] * 4 / Math.sqrt(3)); cnt++; }
    rc = scDist ?? 0.65 * s / cnt;
    buildNeighbours();
  }
  const platens = (o.platens ?? []).map(p => ({ point: Float64Array.from(p.point), point0: Float64Array.from(p.point), normal: normalize(p.normal ?? [0, 1, 0]), velocity: p.velocity ?? [0, 0, 0], clamp: Int32Array.from(p.clamp ?? []), contact: p.contact ?? !p.clamp, force: [0, 0, 0], load: 0, travel: 0, clampAt: null }));
  for (const p of platens) p.clampAt = Float64Array.from([...p.clamp].flatMap(i => [P[i * 3] - p.point[0], P[i * 3 + 1] - p.point[1], P[i * 3 + 2] - p.point[2]]));
  const spheres = (o.spheres ?? []).map(s => ({ center: Float64Array.from(s.center), velocity: Float64Array.from(s.velocity ?? [0, 0, 0]), radius: s.radius, mass: s.mass, impulse: [0, 0, 0] }));
  const groundAt = o.ground == null ? null : typeof o.ground === 'number' ? () => o.ground : o.ground;
  const tearOn = !!o.tear && (Number.isFinite(elong) || !!mat.tearEnergy);
  let time = 0, torn = 0;
  const W = { plastic: 0, damping: 0, contact: 0, external: 0 };

  // the stable step: the fastest membrane wave across the narrowest triangle, and the stiffest hinge on its lightest point
  function stableDt() {
    const c = Math.sqrt(E / (rho * massScale * (1 - nu * nu)));
    let dt = Infinity; for (let t = 0; t < nt; t++) dt = Math.min(dt, hAlt[t] / c);
    for (let h = 0; h < nh; h++) {
      const ms = Math.min(mass[H.a[h]], mass[H.b[h]], mass[H.c[h]], mass[H.d[h]]) * massScale;
      // |grad theta|^2 summed over the hinge's points is about 4 (|e| / h)^2 / |e|^2 = 4 / h^2 per point, h the altitude
      const hh = Math.min(hAlt[H.t1[h]], hAlt[H.t2[h]]), w2 = H.k[h] * 8 / (hh * hh * ms);
      dt = Math.min(dt, 2 / Math.sqrt(w2));
    }
    return 0.5 * dt;
  }
  let dtStable = stableDt();

  function forces() {
    F.fill(0, 0, n * 3);
    // gravity (on the points' real mass)
    if (g) for (let i = 0; i < n; i++) F[i * 3 + 1] -= mass[i] * g;
    // membranes
    for (let t = 0; t < nt; t++) {
      const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3;
      const s1x = P[b] - P[a], s1y = P[b + 1] - P[a + 1], s1z = P[b + 2] - P[a + 2], s2x = P[c] - P[a], s2y = P[c + 1] - P[a + 1], s2z = P[c + 2] - P[a + 2];
      const b00 = Bm[t * 4], b01 = Bm[t * 4 + 1], b10 = Bm[t * 4 + 2], b11 = Bm[t * 4 + 3];
      const f0x = s1x * b00 + s2x * b10, f0y = s1y * b00 + s2y * b10, f0z = s1z * b00 + s2z * b10;
      const f1x = s1x * b01 + s2x * b11, f1y = s1y * b01 + s2y * b11, f1z = s1z * b01 + s2z * b11;
      const e00 = (f0x * f0x + f0y * f0y + f0z * f0z - 1) / 2 - Ep[t * 3], e11 = (f1x * f1x + f1y * f1y + f1z * f1z - 1) / 2 - Ep[t * 3 + 1], e01 = (f0x * f1x + f0y * f1y + f0z * f1z) / 2 - Ep[t * 3 + 2];
      let S00 = lam * (e00 + e11) + 2 * mu * e00, S11 = lam * (e00 + e11) + 2 * mu * e11, S01 = 2 * mu * e01;
      // the true (Kirchhoff) stress's von Mises measure: its principal values are those of S C (the metal keeps its
      // volume, so J = 1), which at large stretch is well above S's own
      const C00 = f0x * f0x + f0y * f0y + f0z * f0z, C11 = f1x * f1x + f1y * f1y + f1z * f1z, C01 = f0x * f1x + f0y * f1y + f0z * f1z;
      const vmOf = (s00, s11, s01) => {
        const m00 = s00 * C00 + s01 * C01, m11 = s01 * C01 + s11 * C11, m01 = s00 * C01 + s01 * C11, m10 = s01 * C00 + s11 * C01;
        const tr = (m00 + m11) / 2, dd = Math.sqrt(Math.max(0, tr * tr - (m00 * m11 - m01 * m10))), a1 = tr + dd, a2 = tr - dd;
        return Math.sqrt(Math.max(0, a1 * a1 - a1 * a2 + a2 * a2));
      };
      let vm = vmOf(S00, S11, S01), sy = flow(eq[t]);
      if (vm > sy) {
        // return to the yield surface (plane stress, a few radial steps): the plastic strain grows along the flow direction
        let dep = 0;
        for (let it = 0; it < 6 && vm > sy * 1.0001; it++) {
          const vs = Math.sqrt(Math.max(1e-30, S00 * S00 - S00 * S11 + S11 * S11 + 3 * S01 * S01)), d = (vm - sy) / (3 * mu + Hk) * vs / vm;
          const n00 = (2 * S00 - S11) / (2 * vs), n11 = (2 * S11 - S00) / (2 * vs), n01 = 1.5 * S01 / vs;
          Ep[t * 3] += d * n00; Ep[t * 3 + 1] += d * n11; Ep[t * 3 + 2] += d * n01; eq[t] += d; dep += d;
          const w0 = S00 * n00 + S11 * n11 + 2 * S01 * n01;
          const ee00 = (f0x * f0x + f0y * f0y + f0z * f0z - 1) / 2 - Ep[t * 3], ee11 = (f1x * f1x + f1y * f1y + f1z * f1z - 1) / 2 - Ep[t * 3 + 1], ee01 = (f0x * f1x + f0y * f1y + f0z * f1z) / 2 - Ep[t * 3 + 2];
          S00 = lam * (ee00 + ee11) + 2 * mu * ee00; S11 = lam * (ee00 + ee11) + 2 * mu * ee11; S01 = 2 * mu * ee01;
          vm = vmOf(S00, S11, S01); sy = flow(eq[t]);
          // the work the plastic flow dissipates: S : dEp (the stress before and after the step, averaged)
          W.plastic += (w0 + S00 * n00 + S11 * n11 + 2 * S01 * n01) / 2 * d * A0[t] * thick[t] * Math.exp(-(Ep[t * 3] + Ep[t * 3 + 1]));
        }
        if (S00 + S11 > 0) dmg[t] += dep;
      }
      const p0x = f0x * S00 + f1x * S01, p0y = f0y * S00 + f1y * S01, p0z = f0z * S00 + f1z * S01;
      const p1x = f0x * S01 + f1x * S11, p1y = f0y * S01 + f1y * S11, p1z = f0z * S01 + f1z * S11;
      // the sheet thins as it flows (its volume kept: the thickness strain is minus the in-plane plastic strains'), so a
      // stretched band carries less and less: the neck a tear starts from
      const k = -A0[t] * thick[t] * Math.exp(-(Ep[t * 3] + Ep[t * 3 + 1]));
      const h1x = k * (p0x * b00 + p1x * b01), h1y = k * (p0y * b00 + p1y * b01), h1z = k * (p0z * b00 + p1z * b01);
      const h2x = k * (p0x * b10 + p1x * b11), h2y = k * (p0y * b10 + p1y * b11), h2z = k * (p0z * b10 + p1z * b11);
      F[b] += h1x; F[b + 1] += h1y; F[b + 2] += h1z; F[c] += h2x; F[c + 1] += h2y; F[c + 2] += h2z;
      F[a] -= h1x + h2x; F[a + 1] -= h1y + h2y; F[a + 2] -= h1z + h2z;
    }
    // hinges
    for (let h = 0; h < nh; h++) {
      const a = H.a[h], b = H.b[h], c = H.c[h], d = H.d[h];
      const ex = P[b * 3] - P[a * 3], ey = P[b * 3 + 1] - P[a * 3 + 1], ez = P[b * 3 + 2] - P[a * 3 + 2], le = Math.hypot(ex, ey, ez);
      // n1 = (c - a) x (c - b), n2 = (d - b) x (d - a), written out (no arrays made in the loop)
      const pcx = P[c * 3], pcy = P[c * 3 + 1], pcz = P[c * 3 + 2], pdx = P[d * 3], pdy = P[d * 3 + 1], pdz = P[d * 3 + 2];
      const pax = P[a * 3], pay = P[a * 3 + 1], paz = P[a * 3 + 2], pbx = P[b * 3], pby = P[b * 3 + 1], pbz = P[b * 3 + 2];
      const u1x = pcx - pax, u1y = pcy - pay, u1z = pcz - paz, v1x = pcx - pbx, v1y = pcy - pby, v1z = pcz - pbz;
      const u2x = pdx - pbx, u2y = pdy - pby, u2z = pdz - pbz, v2x = pdx - pax, v2y = pdy - pay, v2z = pdz - paz;
      const n1x = u1y * v1z - u1z * v1y, n1y = u1z * v1x - u1x * v1z, n1z = u1x * v1y - u1y * v1x;
      const n2x = u2y * v2z - u2z * v2y, n2y = u2z * v2x - u2x * v2z, n2z = u2x * v2y - u2y * v2x;
      const q1 = n1x * n1x + n1y * n1y + n1z * n1z, q2 = n2x * n2x + n2y * n2y + n2z * n2z;
      if (!(q1 > 1e-30 && q2 > 1e-30 && le > 0)) continue;
      const l1 = Math.sqrt(q1), l2 = Math.sqrt(q2);
      const cs = (n1x * n2x + n1y * n2y + n1z * n2z) / (l1 * l2);
      const cx = n1y * n2z - n1z * n2y, cy = n1z * n2x - n1x * n2z, cz = n1x * n2y - n1y * n2x;
      const th = Math.atan2((cx * ex + cy * ey + cz * ez) / (l1 * l2 * le), cs);
      let dth = th - H.rest[h]; if (dth > Math.PI) dth -= 2 * Math.PI; else if (dth < -Math.PI) dth += 2 * Math.PI;
      let M = H.k[h] * dth;
      const Mp = flow(H.eq[h]) * H.th[h] * H.th[h] / 4 * H.len[h];
      if (Math.abs(M) > Mp) {
        // a plastic hinge: the rest angle follows, the moment stays at the fully plastic moment
        const over = (Math.abs(M) - Mp) / H.k[h], sgn = M > 0 ? 1 : -1;
        H.rest[h] += sgn * over; dth -= sgn * over; M = sgn * Mp;
        W.plastic += Mp * over;
        H.eq[h] += H.th[h] / 2 * over * H.len[h] / H.Ae[h];
      }
      // dtheta/dx for the four points (Bridson, Marino and Fedkiw 2003; the angle above falls along them, so the force,
      // -M dtheta/dx, is +M times them: checked against the energy's finite differences in the tests)
      const ieL = 1 / le, w1 = le / q1, w2 = le / q2;
      const dA1 = (v1x * ex + v1y * ey + v1z * ez) * ieL / q1, dA2 = (u2x * ex + u2y * ey + u2z * ez) * ieL / q2;
      const dB1 = (u1x * ex + u1y * ey + u1z * ez) * ieL / q1, dB2 = (v2x * ex + v2y * ey + v2z * ez) * ieL / q2;
      const mc = M * w1, md = M * w2;
      F[c * 3] += mc * n1x; F[c * 3 + 1] += mc * n1y; F[c * 3 + 2] += mc * n1z;
      F[d * 3] += md * n2x; F[d * 3 + 1] += md * n2y; F[d * 3 + 2] += md * n2z;
      F[a * 3] += M * (dA1 * n1x + dA2 * n2x); F[a * 3 + 1] += M * (dA1 * n1y + dA2 * n2y); F[a * 3 + 2] += M * (dA1 * n1z + dA2 * n2z);
      F[b * 3] -= M * (dB1 * n1x + dB2 * n2x); F[b * 3 + 1] -= M * (dB1 * n1y + dB2 * n2y); F[b * 3 + 2] -= M * (dB1 * n1z + dB2 * n2z);
    }
    if (rc > 0) selfContact();
  }

  function elasticEnergy(split) {
    let e = 0, eb = 0;
    for (let t = 0; t < nt; t++) {
      const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3;
      const s1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], s2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
      const b00 = Bm[t * 4], b01 = Bm[t * 4 + 1], b10 = Bm[t * 4 + 2], b11 = Bm[t * 4 + 3];
      const f0 = s1.map((x, k) => x * b00 + s2[k] * b10), f1 = s1.map((x, k) => x * b01 + s2[k] * b11);
      const e00 = (dot3(f0, f0) - 1) / 2 - Ep[t * 3], e11 = (dot3(f1, f1) - 1) / 2 - Ep[t * 3 + 1], e01 = dot3(f0, f1) / 2 - Ep[t * 3 + 2];
      const S00 = lam * (e00 + e11) + 2 * mu * e00, S11 = lam * (e00 + e11) + 2 * mu * e11, S01 = 2 * mu * e01;
      e += (S00 * e00 + S11 * e11 + 2 * S01 * e01) / 2 * A0[t] * thick[t] * Math.exp(-(Ep[t * 3] + Ep[t * 3 + 1]));
    }
    for (let h = 0; h < nh; h++) { let d = dihedral(H.a[h], H.b[h], H.c[h], H.d[h]) - H.rest[h]; if (d > Math.PI) d -= 2 * Math.PI; else if (d < -Math.PI) d += 2 * Math.PI; eb += H.k[h] * d * d / 2; }
    return split ? { membrane: e, bending: eb } : e + eb;
  }

  // the tear: a triangle past its failure strain, in tension, breaks its edge most nearly across the greatest tension
  function tearCheck() {
    let any = false;
    for (let t = 0; t < nt; t++) {
      if (failed[t] || dmg[t] < epsF[t]) continue;
      const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3;
      const s1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], s2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
      const b00 = Bm[t * 4], b01 = Bm[t * 4 + 1], b10 = Bm[t * 4 + 2], b11 = Bm[t * 4 + 3];
      const f0 = s1.map((x, k) => x * b00 + s2[k] * b10), f1 = s1.map((x, k) => x * b01 + s2[k] * b11);
      const e00 = (dot3(f0, f0) - 1) / 2 - Ep[t * 3], e11 = (dot3(f1, f1) - 1) / 2 - Ep[t * 3 + 1], e01 = dot3(f0, f1) / 2 - Ep[t * 3 + 2];
      const S00 = lam * (e00 + e11) + 2 * mu * e00, S11 = lam * (e00 + e11) + 2 * mu * e11, S01 = 2 * mu * e01;
      // greatest principal stress and its direction (rest frame), then in the world through F
      const m = (S00 + S11) / 2, r = Math.hypot((S00 - S11) / 2, S01), s1max = m + r;
      if (!(s1max > 0)) continue;
      const ang = 0.5 * Math.atan2(2 * S01, S00 - S11), dr = [Math.cos(ang), Math.sin(ang)];
      const dw = [0, 1, 2].map(k => f0[k] * dr[0] + f1[k] * dr[1]), dl = Math.hypot(dw[0], dw[1], dw[2]) || 1;
      let best = -1, bestDot = 2;
      for (let k = 0; k < 3; k++) {
        if (cut[t * 3 + k]) continue;
        const p = T[t * 3 + k] * 3, q = T[t * 3 + (k + 1) % 3] * 3, ev = [P[q] - P[p], P[q + 1] - P[p + 1], P[q + 2] - P[p + 2]], el = Math.hypot(ev[0], ev[1], ev[2]) || 1;
        if (!sharedEdge(t, k)) continue;
        const dd = Math.abs(dot3(ev, dw)) / (el * dl);
        if (dd < bestDot) { bestDot = dd; best = k; }
      }
      if (best < 0 || bestDot > 0.75) continue;
      cutEdge(t, best); failed[t] = 1; any = true;
    }
    if (any) splitPoints();
  }
  let edgeOwner = null;   // edge key -> [t, k, t2, k2]
  function edgeKey(a, b) { return a < b ? a * cap + b : b * cap + a; }
  function rebuildEdges() {
    edgeOwner = new Map();
    for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) { const key = edgeKey(T[t * 3 + k], T[t * 3 + (k + 1) % 3]); const e = edgeOwner.get(key); if (e) e.push(t, k); else edgeOwner.set(key, [t, k]); }
  }
  function sharedEdge(t, k) { if (!edgeOwner) rebuildEdges(); const e = edgeOwner.get(edgeKey(T[t * 3 + k], T[t * 3 + (k + 1) % 3])); return e && e.length === 4; }
  const pendingSplit = new Set();
  function cutEdge(t, k) {
    const e = edgeOwner.get(edgeKey(T[t * 3 + k], T[t * 3 + (k + 1) % 3]));
    for (let j = 0; j < e.length; j += 2) cut[e[j] * 3 + e[j + 1]] = 1;
    pendingSplit.add(T[t * 3 + k]); pendingSplit.add(T[t * 3 + (k + 1) % 3]);
    torn++;
  }
  // a point whose fan of triangles the cut edges separate becomes one point per separate group
  function splitPoints() {
    saveHinges();
    const fans = new Map();
    for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) { const v = T[t * 3 + k]; if (!pendingSplit.has(v)) continue; let f = fans.get(v); if (!f) fans.set(v, f = []); f.push(t); }
    // (every fan's groups first: the edges are looked up by point, and the splitting gives points new numbers)
    const splits = [];
    for (const [v, fan] of fans) {
      // groups: triangles of the fan joined across uncut edges through v
      const group = new Map(); fan.forEach(t => group.set(t, t));
      const root = t => { while (group.get(t) !== t) t = group.get(t); return t; };
      for (const t of fan) for (let k = 0; k < 3; k++) {
        const p = T[t * 3 + k], q = T[t * 3 + (k + 1) % 3]; if (p !== v && q !== v) continue;
        if (cut[t * 3 + k]) continue;
        const e = edgeOwner.get(edgeKey(p, q)); if (!e || e.length !== 4) continue;
        const other = e[0] === t ? e[2] : e[0], ok = e[0] === t ? e[3] : e[1];
        if (cut[other * 3 + ok]) continue;
        const ra = root(t), rb = root(other); if (ra !== rb) group.set(ra, rb);
      }
      const parts = new Map(); for (const t of fan) { const r = root(t); if (parts.has(r)) parts.get(r).push(t); else parts.set(r, [t]); }
      if (parts.size > 1) splits.push([v, [...parts.values()]]);
    }
    for (const [v, parts] of splits) {
      for (let r = 1; r < parts.length; r++) {
        if (n >= cap) break;
        const nv = n++;
        P[nv * 3] = P[v * 3]; P[nv * 3 + 1] = P[v * 3 + 1]; P[nv * 3 + 2] = P[v * 3 + 2];
        V[nv * 3] = V[v * 3]; V[nv * 3 + 1] = V[v * 3 + 1]; V[nv * 3 + 2] = V[v * 3 + 2];
        pinned[nv] = pinned[v]; origin[nv] = origin[v]; parent[nv] = v;
        for (const t of parts[r]) for (let k = 0; k < 3; k++) if (T[t * 3 + k] === v) T[t * 3 + k] = nv;
        for (const p of platens) { const j = [...p.clamp].indexOf(v); if (j >= 0) { p.clamp = Int32Array.from([...p.clamp, nv]); p.clampAt = Float64Array.from([...p.clampAt, p.clampAt[j * 3], p.clampAt[j * 3 + 1], p.clampAt[j * 3 + 2]]); } }
      }
    }
    pendingSplit.clear();
    rebuildEdges(); remass(); buildHinges();
    dtStable = stableDt();
  }

  // the shell on itself: points closer than rc that are not joined push apart with a stiff spring (as stiff as the step
  // allows: a quarter of m / h^2) and a damper on their approach, so folds pile up instead of passing through
  let curH = 1e-6, springE = 0, scBuf = null;
  function selfContact() {
    springE = 0;
    const inv_ = 1 / rc, size = 1 << Math.max(10, Math.ceil(Math.log2(n * 2))), mask = size - 1;
    if (!scBuf || scBuf.head.length !== size || scBuf.next.length < n) scBuf = { head: new Int32Array(size), next: new Int32Array(cap), cell: new Int32Array(cap * 3) };
    const { head, next, cell } = scBuf; head.fill(-1);
    const hash = (x, y, z) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & mask;
    for (let i = 0; i < n; i++) {
      const cx = Math.floor(P[i * 3] * inv_), cy = Math.floor(P[i * 3 + 1] * inv_), cz = Math.floor(P[i * 3 + 2] * inv_);
      cell[i * 3] = cx; cell[i * 3 + 1] = cy; cell[i * 3 + 2] = cz;
      const hh = hash(cx, cy, cz); next[i] = head[hh]; head[hh] = i;
    }
    const r2 = rc * rc, h2 = curH * curH;
    for (let i = 0; i < n; i++) {
      const cx = cell[i * 3], cy = cell[i * 3 + 1], cz = cell[i * 3 + 2];
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        for (let j = head[hash(cx + dx, cy + dy, cz + dz)]; j >= 0; j = next[j]) {
          if (j <= i || cell[j * 3] !== cx + dx || cell[j * 3 + 1] !== cy + dy || cell[j * 3 + 2] !== cz + dz) continue;
          const ddx = P[j * 3] - P[i * 3], ddy = P[j * 3 + 1] - P[i * 3 + 1], ddz = P[j * 3 + 2] - P[i * 3 + 2], q = ddx * ddx + ddy * ddy + ddz * ddz;
          if (q >= r2 || q === 0) continue;
          // (points joined in the mesh as it was made, or copies of one point a tear split, never push)
          const oi = origin[i], oj = origin[j];
          if (oi === oj) continue;
          let joined = false; for (let k = nbStart[oi]; k < nbStart[oi + 1]; k++) if (nbList[k] === oj) { joined = true; break; }
          if (joined) continue;
          const wi = inv[i], wj = inv[j], ws = wi + wj; if (ws === 0) continue;
          const me = 1 / ws, k = 0.25 * me / h2, c = 2 * Math.sqrt(k * me);   // (critically damped, both ways)
          const d = Math.sqrt(q), nx = ddx / d, ny = ddy / d, nz = ddz / d, pen = rc - d;
          const vn = (V[j * 3] - V[i * 3]) * nx + (V[j * 3 + 1] - V[i * 3 + 1]) * ny + (V[j * 3 + 2] - V[i * 3 + 2]) * nz;
          let f = k * pen - c * vn; springE += 0.5 * k * pen * pen; W.contact += c * vn * vn * curH;
          if (f < 0) f = 0;   // (it only pushes)
          F[i * 3] -= f * nx; F[i * 3 + 1] -= f * ny; F[i * 3 + 2] -= f * nz;
          F[j * 3] += f * nx; F[j * 3 + 1] += f * ny; F[j * 3 + 2] += f * nz;
        }
      }
    }
  }

  function substep(h) {
    curH = h;
    forces();
    // platens move; clamped points follow them and the force on each plate is what its points push on it with
    for (const p of platens) {
      const v = typeof p.velocity === 'function' ? p.velocity(time) : p.velocity;
      p.v = v; p.point[0] += v[0] * h; p.point[1] += v[1] * h; p.point[2] += v[2] * h;
      p.f = [0, 0, 0];
      for (let j = 0; j < p.clamp.length; j++) { const i = p.clamp[j]; p.f[0] += F[i * 3]; p.f[1] += F[i * 3 + 1]; p.f[2] += F[i * 3 + 2]; }
    }
    const dmp = damping > 0 ? Math.exp(-damping * h) : 1;
    for (let i = 0; i < n; i++) {
      const w = inv[i]; if (w === 0) continue;
      for (let k = 0; k < 3; k++) {
        const vi = V[i * 3 + k] + F[i * 3 + k] * w * h, vd = vi * dmp;
        if (dmp < 1) W.damping += 0.5 * mass[i] * massScale * (vi * vi - vd * vd);
        V[i * 3 + k] = vd; P[i * 3 + k] += vd * h;
      }
    }
    for (const p of platens) {
      for (let j = 0; j < p.clamp.length; j++) { const i = p.clamp[j]; for (let k = 0; k < 3; k++) { P[i * 3 + k] = p.point[k] + p.clampAt[j * 3 + k]; V[i * 3 + k] = p.v[k]; } }
      W.external += -(p.f[0] * p.v[0] + p.f[1] * p.v[1] + p.f[2] * p.v[2]) * h;
    }
    // spheres: they fall and fly; a triangle they reach (its closest point nearer than the radius and half the sheet) is
    // pushed back onto the surface, and the two meet inelastically there, the triangle's share of the impulse spread over
    // its corners by where it was touched, so momentum is the same before and after (and a ball cannot slip between points)
    for (const s of spheres) {
      s.velocity[1] -= g * h;
      for (let k = 0; k < 3; k++) s.center[k] += s.velocity[k] * h;
      const r = s.radius, sx = s.center[0], sy = s.center[1], sz = s.center[2], iM = 1 / s.mass;
      let jx = 0, jy = 0, jz = 0;
      for (let t = 0; t < nt; t++) {
        const ia = T[t * 3], ib = T[t * 3 + 1], ic = T[t * 3 + 2], rr = r + thick[t] / 2;
        const ax = P[ia * 3], ay = P[ia * 3 + 1], az = P[ia * 3 + 2], bx = P[ib * 3], by = P[ib * 3 + 1], bz = P[ib * 3 + 2], cx = P[ic * 3], cy = P[ic * 3 + 1], cz = P[ic * 3 + 2];
        if (Math.min(ax, bx, cx) > sx + rr || Math.max(ax, bx, cx) < sx - rr || Math.min(ay, by, cy) > sy + rr || Math.max(ay, by, cy) < sy - rr || Math.min(az, bz, cz) > sz + rr || Math.max(az, bz, cz) < sz - rr) continue;
        const [u, v, w] = closestOnTriangle(sx, sy, sz, ax, ay, az, bx, by, bz, cx, cy, cz);
        const qx = u * ax + v * bx + w * cx, qy = u * ay + v * by + w * cy, qz = u * az + v * bz + w * cz;
        let nx = sx - qx, ny = sy - qy, nz = sz - qz; const d = Math.hypot(nx, ny, nz);
        if (d >= rr) continue;
        if (d > 1e-12) { nx /= d; ny /= d; nz /= d; } else { const e1 = [bx - ax, by - ay, bz - az], e2 = [cx - ax, cy - ay, cz - az]; const c3 = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]], l = Math.hypot(c3[0], c3[1], c3[2]) || 1; nx = c3[0] / l; ny = c3[1] / l; nz = c3[2] / l; if (nx * s.velocity[0] + ny * s.velocity[1] + nz * s.velocity[2] > 0) { nx = -nx; ny = -ny; nz = -nz; } }
        const pen = rr - d, wa = inv[ia] * u, wb = inv[ib] * v, wc = inv[ic] * w, wq = wa * u + wb * v + wc * w;
        if (wq > 0) {
          const k = pen / wq;
          P[ia * 3] -= nx * k * wa; P[ia * 3 + 1] -= ny * k * wa; P[ia * 3 + 2] -= nz * k * wa;
          P[ib * 3] -= nx * k * wb; P[ib * 3 + 1] -= ny * k * wb; P[ib * 3 + 2] -= nz * k * wb;
          P[ic * 3] -= nx * k * wc; P[ic * 3 + 1] -= ny * k * wc; P[ic * 3 + 2] -= nz * k * wc;
        } else { s.center[0] += nx * pen; s.center[1] += ny * pen; s.center[2] += nz * pen; }
        const vqx = u * V[ia * 3] + v * V[ib * 3] + w * V[ic * 3], vqy = u * V[ia * 3 + 1] + v * V[ib * 3 + 1] + w * V[ic * 3 + 1], vqz = u * V[ia * 3 + 2] + v * V[ib * 3 + 2] + w * V[ic * 3 + 2];
        const vrel = (vqx - s.velocity[0]) * nx + (vqy - s.velocity[1]) * ny + (vqz - s.velocity[2]) * nz;
        if (vrel <= 0) continue;
        const J = vrel / (wq + iM);
        V[ia * 3] -= J * wa * nx; V[ia * 3 + 1] -= J * wa * ny; V[ia * 3 + 2] -= J * wa * nz;
        V[ib * 3] -= J * wb * nx; V[ib * 3 + 1] -= J * wb * ny; V[ib * 3 + 2] -= J * wb * nz;
        V[ic * 3] -= J * wc * nx; V[ic * 3 + 1] -= J * wc * ny; V[ic * 3 + 2] -= J * wc * nz;
        s.velocity[0] += J * nx * iM; s.velocity[1] += J * ny * iM; s.velocity[2] += J * nz * iM;
        jx += J * nx; jy += J * ny; jz += J * nz;
      }
      s.impulse[0] += jx; s.impulse[1] += jy; s.impulse[2] += jz;
    }
    // plates the points press on (not clamped): pushed back to the plate, their speed into it the plate's
    for (const p of platens) {
      if (!p.contact) continue;
      const nx = p.normal[0], ny = p.normal[1], nz = p.normal[2], vn = p.v[0] * nx + p.v[1] * ny + p.v[2] * nz;
      for (let i = 0; i < n; i++) {
        const w = inv[i]; if (w === 0) continue;
        const half = thick[0] / 2, dd = (P[i * 3] - p.point[0]) * nx + (P[i * 3 + 1] - p.point[1]) * ny + (P[i * 3 + 2] - p.point[2]) * nz - half;
        if (dd >= 0) continue;
        P[i * 3] -= dd * nx; P[i * 3 + 1] -= dd * ny; P[i * 3 + 2] -= dd * nz;
        const vi = V[i * 3] * nx + V[i * 3 + 1] * ny + V[i * 3 + 2] * nz;
        if (vi < vn) {
          const m = 1 / w, dv = vn - vi;
          V[i * 3] += dv * nx; V[i * 3 + 1] += dv * ny; V[i * 3 + 2] += dv * nz;
          // friction against the plate's face
          const tx = V[i * 3] - p.v[0] - (V[i * 3] * nx + V[i * 3 + 1] * ny + V[i * 3 + 2] * nz - vn) * nx, ty = V[i * 3 + 1] - p.v[1] - (V[i * 3] * nx + V[i * 3 + 1] * ny + V[i * 3 + 2] * nz - vn) * ny, tz = V[i * 3 + 2] - p.v[2] - (V[i * 3] * nx + V[i * 3 + 1] * ny + V[i * 3 + 2] * nz - vn) * nz;
          const tl = Math.hypot(tx, ty, tz), k = tl > 0 ? Math.min(1, friction * dv / tl) : 0;
          V[i * 3] -= tx * k; V[i * 3 + 1] -= ty * k; V[i * 3 + 2] -= tz * k;
          p.f[0] -= m * dv * nx / h; p.f[1] -= m * dv * ny / h; p.f[2] -= m * dv * nz / h;
          W.external += m * dv * vn;
          W.contact += 0.5 * m * dv * dv;
        }
      }
    }
    // the ground
    if (groundAt) for (let i = 0; i < n; i++) {
      const w = inv[i]; if (w === 0) continue;
      const gy = groundAt(P[i * 3], P[i * 3 + 2]) + thick[0] / 2;
      if (P[i * 3 + 1] >= gy) continue;
      P[i * 3 + 1] = gy;
      if (V[i * 3 + 1] < 0) {
        const m = mass[i] * massScale, vy = V[i * 3 + 1], vt = Math.hypot(V[i * 3], V[i * 3 + 2]), k = vt > 0 ? Math.max(0, 1 - friction * -vy / vt) : 1;
        W.contact += 0.5 * m * (vy * vy + vt * vt * (1 - k * k));
        V[i * 3 + 1] = 0; V[i * 3] *= k; V[i * 3 + 2] *= k;
      }
    }
    for (const p of platens) { p.acc[0] += p.f[0]; p.acc[1] += p.f[1]; p.acc[2] += p.f[2]; p.accN++; p.travel += Math.hypot(p.v[0], p.v[1], p.v[2]) * h; }
    time += h;
    if (tearOn) tearCheck();
  }

  function step(dt, substeps = 0) {
    const sub = substeps > 0 ? substeps : Math.max(1, Math.ceil(dt / dtStable)), h = dt / sub;
    for (const p of platens) { p.acc = [0, 0, 0]; p.accN = 0; }
    for (const s of spheres) s.impulse = [0, 0, 0];
    for (let s = 0; s < sub; s++) substep(h);
    for (const p of platens) { p.force = p.acc.map(x => x / Math.max(1, p.accN)); p.load = -(p.force[0] * p.normal[0] + p.force[1] * p.normal[1] + p.force[2] * p.normal[2]); }
    return sub;
  }

  rebuildEdges();
  return {
    step, P, V, platens, spheres,
    // cut the mesh along every inner edge whose two points pass test([x, y, z], [x, y, z]) (a notch, a slit, a perforation
    // line), and split it open there; returns how many edges were cut
    cutWhere(test) {
      if (!edgeOwner) rebuildEdges();
      let k0 = torn;
      for (const e of [...edgeOwner.values()]) {
        if (e.length !== 4) continue;
        const a = T[e[0] * 3 + e[1]], b = T[e[0] * 3 + (e[1] + 1) % 3];
        if (test([P[a * 3], P[a * 3 + 1], P[a * 3 + 2]], [P[b * 3], P[b * 3 + 1], P[b * 3 + 2]])) cutEdge(e[0], e[1]);
      }
      const made = torn - k0; torn = k0;
      if (made) splitPoints();
      return made;
    },
    damage: dmg, parentOf: parent,
    // change the damping (1/s), e.g. to let a dented panel settle once the ball has gone
    setDamping(c) { damping = Math.max(0, c); },
    // the forces on every point now (internal and gravity; for tests: this also returns stresses to the yield surface)
    forces() { forces(); return F.slice(0, n * 3); },
    tris: () => T, count: () => n, triCount: () => nt, plastic: eq, get hingePlastic() { return H.eq.subarray(0, nh); },
    get torn() { return torn; }, get time() { return time; }, stableDt: () => dtStable, mass: () => mass,
    thickness: thick, failureStrain: epsF, hinges: () => H, hingeCount: () => nh, material: mat,
    maxPlastic() { let m = 0; for (let t = 0; t < nt; t++) m = Math.max(m, eq[t]); return m; },
    energy() {
      let ke = 0, pe = 0;
      for (let i = 0; i < n; i++) { const m = mass[i] * massScale; ke += 0.5 * m * (V[i * 3] ** 2 + V[i * 3 + 1] ** 2 + V[i * 3 + 2] ** 2); pe += mass[i] * g * P[i * 3 + 1]; }
      for (const s of spheres) { ke += 0.5 * s.mass * (s.velocity[0] ** 2 + s.velocity[1] ** 2 + s.velocity[2] ** 2); pe += s.mass * g * s.center[1]; }
      const el = elasticEnergy(true);
      return { kinetic: ke, elastic: el.membrane + el.bending, membrane: el.membrane, bending: el.bending, plastic: W.plastic, damping: W.damping, contact: W.contact, contactSpring: springE, external: W.external, gravity: pe };
    },
    momentum() {
      const p = [0, 0, 0];
      for (let i = 0; i < n; i++) { if (inv[i] === 0) continue; const m = mass[i] * massScale; for (let k = 0; k < 3; k++) p[k] += m * V[i * 3 + k]; }
      for (const s of spheres) for (let k = 0; k < 3; k++) p[k] += s.mass * s.velocity[k];
      return p;
    },
  };
}
// the closest point of triangle abc to p, as barycentric weights [u, v, w] of a, b, c (Ericson, Real-Time Collision
// Detection, 2005, 5.1.5)
function closestOnTriangle(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz) {
  const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az, apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return [1, 0, 0];
  const bpx = px - bx, bpy = py - by, bpz = pz - bz, d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return [0, 1, 0];
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return [1 - v, v, 0]; }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz, d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return [0, 0, 1];
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return [1 - w, 0, w]; }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); return [0, 1 - w, w]; }
  const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
  return [1 - v - w, v, w];
}
function normalize(v) { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; }
function dot3(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

// Recording a run for a page to play back: capture() each frame, then finish() gives every frame with the final mesh's
// points (a point a tear made later sits, in the frames before, where the point it split from was, so one index buffer,
// the final triangles, draws every frame). -> { points, tris, frames, times, counts (points that existed per frame),
// positions (Float32Array, frames x points x 3), plastic (per frame, each triangle's equivalent plastic strain, if asked) }
export function recordShell(shell, { plastic = false } = {}) {
  const frames = [], counts = [], times = [], strains = [];
  return {
    capture() { const n = shell.count(); frames.push(Float32Array.from(shell.P.subarray(0, n * 3))); counts.push(n); times.push(shell.time); if (plastic) strains.push(Float32Array.from(shell.plastic)); },
    get frames() { return frames.length; },
    finish() {
      const N = shell.count(), par = shell.parentOf, data = new Float32Array(frames.length * N * 3);
      frames.forEach((f, k) => {
        const n = counts[k], o = k * N * 3; data.set(f, o);
        for (let i = n; i < N; i++) { let q = par[i]; while (q >= n) q = par[q]; data[o + i * 3] = f[q * 3]; data[o + i * 3 + 1] = f[q * 3 + 1]; data[o + i * 3 + 2] = f[q * 3 + 2]; }
      });
      return { points: N, tris: Int32Array.from(shell.tris()), frames: frames.length, times: Float32Array.from(times), counts: Int32Array.from(counts), positions: data, plastic: plastic ? strains : null };
    },
  };
}

// a small seeded generator (mulberry32), so a can's imperfections are the same every run
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// A drinks can's wall: a cylinder of radius r and height h standing on y = y0 about the y axis, meshed in near-equilateral
// triangles (segments round, rows offset by half a step). No real can is a perfect cylinder, and a perfect one buckles far
// above any measured can, so the wall carries imperfections (m, the largest radial departure): `imperfection`, a seeded sum
// of `modes` checkerboard modes on Koiter's circle (the classical buckling modes of a cylinder: axial and circumferential
// wavenumbers a and b with a^2 + b^2 = a k_c, k_c = pi / the axisymmetric half-wavelength pi sqrt(R t) / (12 (1 - nu^2))^(1/4)),
// and `ring`, the axisymmetric critical ripple. Both fade to nothing at the rims.
// -> { P, tris, bottom (the lowest ring's points), top (the highest ring's), segments, rows, halfWave }
export function shellCan({ radius = 0.033, height = 0.115, segments = 96, y0 = 0, thickness = 95e-6, nu = 0.33, imperfection = 0, ring = 0, seed = 1, modes = 8 } = {}) {
  const ds = 2 * Math.PI * radius / segments, dy = ds * Math.sqrt(3) / 2, rows = Math.max(2, Math.round(height / dy) + 1), hy = height / (rows - 1);
  const halfWave = Math.PI * Math.sqrt(radius * thickness) / (12 * (1 - nu * nu)) ** 0.25, kc = Math.PI / halfWave;
  const rand = rng(seed), mm = [];
  for (let k = 0; k < modes; k++) {
    const al = 0.15 + 0.7 * rand(), be = Math.sqrt(al * (1 - al));
    mm.push({ n: Math.max(2, Math.round(be * kc * radius)), kx: al * kc, ph: rand() * 2 * Math.PI, ps: rand() * 2 * Math.PI, a: rand() < 0.5 ? -1 : 1 });
  }
  const P = [], tris = [], bottom = [], top = [], W = [];
  let wmax = 0;
  for (let j = 0; j < rows; j++) for (let i = 0; i < segments; i++) {
    const th = (i + (j % 2) * 0.5) * 2 * Math.PI / segments, y = j * hy, end = Math.sin(Math.PI * y / height);
    let w = 0; for (const q of mm) w += q.a * Math.cos(q.n * th + q.ph) * Math.cos(q.kx * y + q.ps);
    w *= end; W.push(w); wmax = Math.max(wmax, Math.abs(w));
  }
  for (let j = 0, k = 0; j < rows; j++) for (let i = 0; i < segments; i++, k++) {
    const th = (i + (j % 2) * 0.5) * 2 * Math.PI / segments, y = j * hy, end = Math.sin(Math.PI * y / height);
    const rr = radius + (wmax > 0 ? imperfection * W[k] / wmax : 0) + ring * Math.cos(Math.PI * (y - height / 2) / halfWave) * end;
    P.push(rr * Math.cos(th), y0 + y, rr * Math.sin(th));
    if (j === 0) bottom.push(k); if (j === rows - 1) top.push(k);
  }
  for (let j = 0; j + 1 < rows; j++) for (let i = 0; i < segments; i++) {
    const a = j * segments + i, b = j * segments + (i + 1) % segments, c = (j + 1) * segments + i, d = (j + 1) * segments + (i + 1) % segments;
    // outward-facing triangles; even rows are offset back, odd rows forward
    if (j % 2 === 0) tris.push(a, c, b, b, c, d); else tris.push(a, d, b, a, c, d);
  }
  return { P: new Float32Array(P), tris: new Int32Array(tris), bottom, top, segments, rows, halfWave };
}

// A flat sheet in the plane normal to `axis` ('y': lying flat in xz; 'z': standing in xy), size [w, h] about center, meshed
// in near-equilateral triangles of side `edge`, jittered by `jitter` of a side (a ragged tear wants an irregular mesh), the
// boundary points listed by side; grade < 1 draws the points in toward the centre (sides there grade times as long, about
// twice as long at the border, which stays put), for an impact at the centre. -> { P, tris, edges: { left, right, bottom, top }, nx, ny }
export function shellSheet({ size = [0.5, 0.5], center = [0, 0, 0], edge = 0.01, axis = 'z', jitter = 0, seed = 1, grade = 1 } = {}) {
  // even rows: nx points a step dx apart; odd rows: nx + 1, offset by half a step, their ends on the sheet's edges
  const nx = Math.max(2, Math.round(size[0] / edge) + 1), ny = Math.max(2, Math.round(size[1] / (edge * Math.sqrt(3) / 2)) + 1);
  const dx = size[0] / (nx - 1), dy = size[1] / (ny - 1), W = (nx - 1) * dx, rand = rng(seed);
  const P = [], tris = [], left = [], right = [], bottom = [], top = [], rowStart = [];
  for (let j = 0; j < ny; j++) {
    rowStart.push(P.length / 3);
    const odd = j % 2 === 1, count = odd ? nx + 1 : nx;
    for (let i = 0; i < count; i++) {
      let u = odd ? Math.min(Math.max((i - 0.5) * dx, 0), W) : i * dx, v = j * dy;
      const onEdge = i === 0 || i === count - 1 || j === 0 || j === ny - 1;
      if (jitter && !onEdge) { u += (rand() - 0.5) * jitter * dx; v += (rand() - 0.5) * jitter * dy * 0.8; }
      let x = u - size[0] / 2, y = v - size[1] / 2;
      if (grade < 1) { const rho = Math.max(Math.abs(x) / (size[0] / 2), Math.abs(y) / (size[1] / 2)), f = grade + (1 - grade) * rho; x *= f; y *= f; }
      const k = P.length / 3;
      if (axis === 'y') P.push(center[0] + x, center[1], center[2] - y); else P.push(center[0] + x, center[1] + y, center[2]);
      if (i === 0) left.push(k); if (i === count - 1) right.push(k); if (j === 0) bottom.push(k); if (j === ny - 1) top.push(k);
    }
  }
  for (let j = 0; j + 1 < ny; j++) {
    const odd = j % 2 === 1, lo = rowStart[j], hi = rowStart[j + 1];
    // e: the row of nx points, o: the row of nx + 1, whichever is below
    const e = i => (odd ? hi : lo) + i, oo = i => (odd ? lo : hi) + i;
    for (let i = 0; i < nx; i++) tris.push(oo(i), oo(i + 1), e(i));
    for (let i = 0; i + 1 < nx; i++) tris.push(e(i), oo(i + 1), e(i + 1));
  }
  // every triangle facing the same way (+z standing, +y lying)
  const ax = axis === 'y' ? 1 : 2;
  for (let t = 0; t < tris.length; t += 3) {
    const [a, b, c] = [tris[t], tris[t + 1], tris[t + 2]];
    const e1 = [0, 1, 2].map(k => P[b * 3 + k] - P[a * 3 + k]), e2 = [0, 1, 2].map(k => P[c * 3 + k] - P[a * 3 + k]);
    const nn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    if (nn[ax] < 0) { tris[t + 1] = c; tris[t + 2] = b; }
  }
  return { P: new Float32Array(P), tris: new Int32Array(tris), edges: { left, right, bottom, top }, nx, ny };
}
