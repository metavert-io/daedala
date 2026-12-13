// Shapes for the hard-surface tests (uv, boolean, bevel, remesh), built directly as Geometry, and a way to run one op on
// them without a graph.
import { Geometry } from '../../src/geo/geometry.js';
import { icosphere } from '../../src/geo/trimesh.js';
import { registry } from '../../src/ops/index.js';
import { validateSettings } from '../../src/graph/graph.js';
import { fail } from '../../src/errors.js';

export const mesh = (P, polys) => Geometry.fromPositions(Float32Array.from(P)).setPolys(polys);

/** Run one op on Geometry inputs with settings checked as a graph would. */
export async function runOp(name, inputs, settings = {}) {
  const op = registry.get(name), s = validateSettings(op, settings, 'test');
  const ctx = { node: 'test', op: name, fail: (code, message, extra = {}) => fail(code, message, { node: 'test', op: name, ...extra }), log: () => {}, report: () => {} };
  const out = await op.cook(ctx, inputs, s);
  out.validate();
  return out;
}

/** A box of quads, sides sx, sy, sz, centred at c, `d` quads along each edge. */
export function box(sx = 1, sy = 1, sz = 1, d = 1, c = [0, 0, 0]) {
  const ids = new Map(), P = [], polys = [];
  const pt = (i, j, k) => { const key = (i * (d + 1) + j) * (d + 1) + k; let id = ids.get(key); if (id === undefined) { id = P.length / 3; ids.set(key, id); P.push(c[0] + (i / d - 0.5) * sx, c[1] + (j / d - 0.5) * sy, c[2] + (k / d - 0.5) * sz); } return id; };
  for (const [ax, at, a1, a2, flip] of [[0, d, 1, 2, false], [0, 0, 1, 2, true], [1, d, 2, 0, false], [1, 0, 2, 0, true], [2, d, 0, 1, false], [2, 0, 0, 1, true]]) {
    for (let u = 0; u < d; u++) for (let v = 0; v < d; v++) {
      const q = (uu, vv) => { const x = [0, 0, 0]; x[ax] = at; x[a1] = uu; x[a2] = vv; return pt(x[0], x[1], x[2]); };
      const quad = [q(u, v), q(u + 1, v), q(u + 1, v + 1), q(u, v + 1)];
      polys.push(flip ? quad.reverse() : quad);
    }
  }
  return mesh(P, polys);
}

/** A closed cylinder along y: `sides` round, `rings` bands up the side, caps as fans of triangles (or one polygon). */
export function cylinder(r = 0.5, h = 1, sides = 32, rings = 4, { c = [0, 0, 0], capPolygon = false, axis = 'y' } = {}) {
  const P = [], polys = [], put = (x, y, z) => { const p = axis === 'y' ? [x, y, z] : axis === 'x' ? [y, x, z] : [x, z, y]; P.push(p[0] + c[0], p[1] + c[1], p[2] + c[2]); return P.length / 3 - 1; };
  const ring = [];
  for (let k = 0; k <= rings; k++) { const y = -h / 2 + h * k / rings, row = []; for (let i = 0; i < sides; i++) { const a = 2 * Math.PI * i / sides; row.push(put(r * Math.cos(a), y, -r * Math.sin(a))); } ring.push(row); }
  for (let k = 0; k < rings; k++) for (let i = 0; i < sides; i++) { const j = (i + 1) % sides; polys.push([ring[k][i], ring[k][j], ring[k + 1][j], ring[k + 1][i]]); }
  if (capPolygon) { polys.push(ring[rings].slice()); polys.push(ring[0].slice().reverse()); }
  else {
    const top = put(0, h / 2, 0), bot = put(0, -h / 2, 0);
    for (let i = 0; i < sides; i++) { const j = (i + 1) % sides; polys.push([top, ring[rings][i], ring[rings][j]]); polys.push([bot, ring[0][j], ring[0][i]]); }
  }
  // swapping two axes mirrors the shape: put the winding back
  return mesh(P, axis !== 'y' ? polys.map(q => q.slice().reverse()) : polys);
}

/** An icosphere of radius r, subdivided `level` times. */
export function sphere(r = 1, level = 4, c = [0, 0, 0]) {
  const { W, T } = icosphere(level), polys = [];
  for (let i = 0; i < T.length; i += 3) polys.push([T[i], T[i + 1], T[i + 2]]);
  return mesh(W.map((x, i) => x * r + c[i % 3]), polys);
}

/** A torus round y: radii R (to the tube's middle) and r, n x m quads. */
export function torus(R = 1, r = 0.3, n = 48, m = 16) {
  const P = [], polys = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
    const a = 2 * Math.PI * i / n, b = 2 * Math.PI * j / m, d = R + r * Math.cos(b);
    P.push(d * Math.cos(a), r * Math.sin(b), -d * Math.sin(a));
  }
  const id = (i, j) => (i % n) * m + (j % m);
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) polys.push([id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1)]);
  return mesh(P, polys);
}

/** A flat square plate in the xz plane with a round hole: quads between the hole's rim and the square's edge. */
export function holedPlate(size = 2, hole = 0.5, n = 32) {
  const P = [], polys = [];
  for (let i = 0; i < n; i++) {
    const a = 2 * Math.PI * i / n, cs = Math.cos(a), sn = Math.sin(a), k = Math.max(Math.abs(cs), Math.abs(sn));
    P.push(hole * cs, 0, -hole * sn, size / 2 * cs / k, 0, -size / 2 * sn / k);
  }
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; polys.push([i * 2, i * 2 + 1, j * 2 + 1, j * 2]); }
  return mesh(P, polys);
}

/** Surface area and enclosed volume of the closed polygons (fan triangles). */
export function areaVolume(g) {
  const P = g.P; let A = 0, V = 0;
  for (let p = 0; p < g.primCount; p++) {
    if (!g.primClosed[p]) continue;
    const s = g.primStart[p], e = g.primStart[p + 1], a = g.vertPoint[s] * 3;
    for (let v = s + 1; v + 1 < e; v++) {
      const b = g.vertPoint[v] * 3, c = g.vertPoint[v + 1] * 3;
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], wx = P[c] - P[a], wy = P[c + 1] - P[a + 1], wz = P[c + 2] - P[a + 2];
      A += Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx) / 2;
      V += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
    }
  }
  return { area: A, volume: V };
}

/** A closed prism along y from y0 to y1 over an outline in the xz plane ([x, z] pairs, either winding; any simple polygon). */
export function prism(outline, y0, y1) {
  const n = outline.length, P = [], polys = [];
  for (const [x, z] of outline) P.push(x, y0, z);
  for (const [x, z] of outline) P.push(x, y1, z);
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; polys.push([i, j, n + j, n + i]); }
  polys.push([...Array(n).keys()].map(i => n + i)); polys.push([...Array(n).keys()].reverse());
  const g = mesh(P, polys);
  return areaVolume(g).volume < 0 ? mesh(P, polys.map(q => q.slice().reverse())) : g;
}

/** A cylinder along y as a prism: radius r, from y0 to y1, n sides, centred at (cx, cz). */
export const rod = (r, y0, y1, n = 48, cx = 0, cz = 0) => prism(Array.from({ length: n }, (_, i) => [cx + r * Math.cos(2 * Math.PI * i / n), cz + r * Math.sin(2 * Math.PI * i / n)]), y0, y1);

/** A clock wheel's blank and cutters (for boolean difference): a disc of radius R and thickness t (y from -t/2 to t/2), the
 *  spaces between `teeth` teeth (radial flanks below the pitch circle, rounded ogival addenda above it, as clock wheels are
 *  cut), `windows` crossings between spokes, and the arbor hole. */
export function clockWheel({ R = 0.03, t = 0.002, teeth = 60, windows = 4, hole = 0.0012 } = {}) {
  const m = 2 * R / (teeth + 2.76), rp = m * teeth / 2, rf = rp - 1.57 * m, half = Math.PI / teeth;
  const blank = rod(R, -t / 2, t / 2, 240), out = [blank];
  // one space: the right flank of one tooth and the left flank of the next, from the root circle to beyond the tip
  const tw = 1.41 * m / rp / 2;                                    // half a tooth's thickness at the pitch circle, as an angle
  const flank = side => {                                          // points (angle offset from the space's middle, radius)
    const pts = [];
    for (let k = 0; k <= 4; k++) pts.push([side * (half - tw), rf + (rp - rf) * k / 4]);
    // the addendum: the tooth narrowing along an arc from the pitch circle to a rounded point at the tip
    for (let k = 1; k <= 8; k++) { const f = k / 8, r = rp + (R - rp) * f, da = tw * (1 - Math.sqrt(1 - f * f * 0.98)); pts.push([side * (half - tw + da), r]); }
    return pts;
  };
  const right = flank(-1), left = flank(1);
  for (let k = 0; k < teeth; k++) {
    const c = 2 * Math.PI * k / teeth + half, pts = [];
    for (const [a, r] of right) pts.push([r * Math.cos(c + a), r * Math.sin(c + a)]);
    const ra = R + 1.5 * m; pts.push([ra * Math.cos(c - half * 0.98), ra * Math.sin(c - half * 0.98)], [ra * Math.cos(c + half * 0.98), ra * Math.sin(c + half * 0.98)]);
    for (const [a, r] of left.slice().reverse()) pts.push([r * Math.cos(c + a), r * Math.sin(c + a)]);
    out.push(prism(pts, -t, t));
  }
  // crossings: each window between the rim's inner edge and the hub, spokes of a tenth of R
  const rim = rf - 2.2 * m, hub = R * 0.2, spoke = R * 0.1;
  for (let k = 0; k < windows; k++) {
    const a0 = 2 * Math.PI * k / windows, a1 = 2 * Math.PI * (k + 1) / windows, da = Math.asin(spoke / 2 / rim), db = Math.asin(spoke / 2 / hub), pts = [];
    for (let i = 0; i <= 24; i++) { const a = a0 + da + (a1 - a0 - 2 * da) * i / 24; pts.push([rim * Math.cos(a), rim * Math.sin(a)]); }
    for (let i = 0; i <= 6; i++) { const a = a1 - db - (a1 - a0 - 2 * db) * i / 6; pts.push([hub * Math.cos(a), hub * Math.sin(a)]); }
    out.push(prism(pts, -t, t));
  }
  out.push(rod(hole, -t, t, 24));
  return out;
}

/** A machined bracket's parts: [plate, boss] to union, then [bore, two holes, a slot] to cut. */
export function bracketParts() {
  const boss = rod(0.42, -0.25, 0.65, 64, -0.6, 0);
  return { plate: box(2.4, 0.5, 1.4), boss, cutters: [rod(0.22, -1, 1, 64, -0.6, 0), rod(0.12, -1, 1, 40, 0.88, 0.4), rod(0.12, -1, 1, 40, 0.88, -0.4), box(0.45, 0.3, 2, 1, [0.3, 0.25, 0])] };
}

/** The pieces of a clock wheel to cut with a boolean: the blank (radius R to the tips, thickness t, in the xz plane), then N
 *  tooth spaces (a round bottom, flanks opening above it, teeth about a millimetre wide at the tip), the crossings (windows
 *  between `spokes` spokes `spoke` wide, corners rounded) and the arbor hole. */
export function clockWheelParts({ R = 0.03, t = 0.002, N = 60, spokes = 5, spoke = 0.002, hub = 0.006, rim = 0.0035, arbor = 0.001, sides = 240 } = {}) {
  const parts = [cylinder(R, t, sides, 1)];
  const pitch = 2 * Math.PI * (R - 0.0012) / N, root = R - 0.0035, halfRoot = pitch * 0.25, halfTip = (2 * Math.PI * R / N - 0.001) / 2, steps = 6;
  for (let i = 0; i < N; i++) {
    const a = 2 * Math.PI * (i + 0.5) / N, ca = Math.cos(a), sa = Math.sin(a), left = [], right = [], bottom = [];
    for (let k = 0; k <= steps; k++) { const u = k / steps, r = root + (R + 0.001 - root) * u, h = halfRoot + (halfTip - halfRoot) * u * u; right.push([r, h]); left.push([r, -h]); }
    for (let k = 1; k < 8; k++) { const th = Math.PI / 2 + Math.PI * k / 8; bottom.push([root + halfRoot * Math.cos(th), halfRoot * Math.sin(th)]); }
    parts.push(prism([...right.reverse(), ...bottom, ...left].map(([r, h]) => [r * ca - h * sa, -(r * sa + h * ca)]), -t, t));
  }
  const rIn = hub, rOut = R - rim - 0.0035, rc = 0.0007, half = spoke / 2;
  for (let j = 0; j < spokes; j++) {
    const a0 = 2 * Math.PI * j / spokes, a1 = 2 * Math.PI * (j + 1) / spokes, outer = [], inner = [];
    const da0 = a0 + Math.asin(half / rOut), da1 = a1 - Math.asin(half / rOut), di0 = a0 + Math.asin(half / rIn), di1 = a1 - Math.asin(half / rIn);
    for (let k = 0; k <= 16; k++) { const a = da0 + (da1 - da0) * k / 16; outer.push([rOut * Math.cos(a), rOut * Math.sin(a)]); }
    for (let k = 0; k <= 4; k++) { const a = di1 + (di0 - di1) * k / 4; inner.push([rIn * Math.cos(a), rIn * Math.sin(a)]); }
    const sharp = [...outer, ...inner], rounded = [];
    sharp.forEach((p, i) => {
      if (!(i === 0 || i === 16 || i === 17 || i === sharp.length - 1)) { rounded.push(p); return; }
      const pr = sharp[(i - 1 + sharp.length) % sharp.length], nx = sharp[(i + 1) % sharp.length], u = [pr[0] - p[0], pr[1] - p[1]], v = [nx[0] - p[0], nx[1] - p[1]], lu = Math.hypot(...u), lv = Math.hypot(...v);
      const d = Math.min(rc, lu * 0.45, lv * 0.45), A = [p[0] + u[0] / lu * d, p[1] + u[1] / lu * d], B = [p[0] + v[0] / lv * d, p[1] + v[1] / lv * d];
      for (let k = 0; k <= 3; k++) { const s = k / 3; rounded.push([(1 - s) ** 2 * A[0] + 2 * s * (1 - s) * p[0] + s * s * B[0], (1 - s) ** 2 * A[1] + 2 * s * (1 - s) * p[1] + s * s * B[1]]); }
    });
    parts.push(prism(rounded.map(([x, y]) => [x, -y]), -t, t));
  }
  parts.push(cylinder(arbor, 4 * t, 32, 1));
  return parts;
}

/** A cycloidal clock wheel to cut with a boolean, as a wheel-cutting engine cuts one (after BS 978-2): N teeth of module m,
 *  each tooth's face an epicycloid rolled by a circle of a quarter of the mating pinion's pitch diameter (`mate` leaves),
 *  its flank radial below the pitch circle, a rounded crown; the face sampled evenly by length (`steps`, about 0.06 mm
 *  segments here: some thirty outline points a tooth). Returns [blank, spaces]: the blank's outline runs through every
 *  crown (so the cuts leave the crowns whole) and the spaces are cut one per tooth, reaching out past the tips; in the xy
 *  plane, t thick along z. */
export function cycloidalWheelParts({ N = 96, m = 0.00076, mate = 8, t = 0.0021, steps = 14, crownOff = 0 } = {}) {
  const TAU = Math.PI * 2, polar = (r, a) => [r * Math.cos(a), r * Math.sin(a)], rot = ([x, y], a) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
  const R = m * N / 2, rho = m * mate / 4, half = 1.41 * m / 2 / R, top = R + 1.42 * m, rootR = R - 1.69 * m;
  const epi = u => [(R + rho) * Math.cos(-half + u) - rho * Math.cos(-half + (R + rho) / rho * u), (R + rho) * Math.sin(-half + u) - rho * Math.sin(-half + (R + rho) / rho * u)];
  let uEnd = 0; for (let i = 1; i <= 4000; i++) { const u = Math.PI * i / 4000, p = epi(u); if (Math.hypot(...p) > top || Math.atan2(p[1], p[0]) > -half * 0.36) break; uEnd = u; }
  // the face, evenly by length (the curve leaves its cusp on the pitch circle slowly: even steps in roll would crowd it)
  const fine = Array.from({ length: 401 }, (_, i) => epi(uEnd * i / 400)), L = [0];
  for (let i = 1; i < fine.length; i++) L.push(L[i - 1] + Math.hypot(fine[i][0] - fine[i - 1][0], fine[i][1] - fine[i - 1][1]));
  const face = [fine[0]];
  for (let k = 1, j = 1; k < steps; k++) { const s = L[400] * k / steps; while (j < 400 && L[j] < s) j++; const f = (s - L[j - 1]) / (L[j] - L[j - 1]); face.push([fine[j - 1][0] + (fine[j][0] - fine[j - 1][0]) * f, fine[j - 1][1] + (fine[j][1] - fine[j - 1][1]) * f]); }
  face.push(fine[400]);
  const tipR = Math.hypot(...face[face.length - 1]), tipA = Math.atan2(face[face.length - 1][1], face[face.length - 1][0]);
  const right = [polar(rootR, -half), ...face], crown = [1, 2, 3].map(i => polar(tipR + m * 0.12 * Math.sin(Math.PI * i / 4), tipA * (1 - 2 * i / 4)));
  const tooth = [...right, ...crown, ...right.slice().reverse().map(([x, y]) => [x, -y])], mid = Math.floor(tooth.length / 2), pitch = TAU / N;
  // the blank: through every tooth's crown, out over each space
  const outline = [], over = Math.max(...[tooth[mid - 1], tooth[mid], tooth[mid + 1]].map(p => Math.hypot(...p))) * 1.0005;
  // (crownOff: the blank's crowns a hair out from the cutters', as when the blank and the cutters are worked out by separate
  // routines and round differently: the boolean then leaves pairs of points nanometres apart)
  const hair = p => { const r = Math.hypot(...p); return [p[0] * (r + crownOff) / r, p[1] * (r + crownOff) / r]; };
  for (let k = 0; k < N; k++) { for (const p of [tooth[mid - 1], tooth[mid], tooth[mid + 1]]) outline.push(rot(hair(p), pitch * k)); outline.push(polar(over, pitch * (k + 0.5))); }
  const blank = prism(outline.map(([x, y]) => [x, -y]), -t / 2, t / 2);
  // each space: tooth k's far side down to the root, a round bottom, tooth k+1's near side up, and out past the tips
  const spaces = { P: [], polys: [] };
  for (let k = 0; k < N; k++) {
    const a = tooth.slice(mid + 1).map(p => rot(p, pitch * k)), b = tooth.slice(0, mid).map(p => rot(p, pitch * (k + 1)));
    const fa = a[a.length - 1], fb = b[0], cm = [(fa[0] + fb[0]) / 2, (fa[1] + fb[1]) / 2], r = Math.hypot(fb[0] - fa[0], fb[1] - fa[1]) / 2;
    const v0 = [(fa[0] - cm[0]) / r, (fa[1] - cm[1]) / r], cl = Math.hypot(...cm), inw = [-cm[0] / cl, -cm[1] / cl], bottom = [];
    for (let i = 1; i < 8; i++) { const u = Math.PI * i / 8; bottom.push([cm[0] + r * (v0[0] * Math.cos(u) + inw[0] * Math.sin(u)), cm[1] + r * (v0[1] * Math.cos(u) + inw[1] * Math.sin(u))]); }
    let aK = Math.atan2(a[0][1], a[0][0]), aN = Math.atan2(b[b.length - 1][1], b[b.length - 1][0]); while (aN < aK) aN += TAU;
    const poly = [...a, ...bottom, ...b, polar(tipR + 2 * m, aN), polar(tipR + 2 * m, (aK + aN) / 2), polar(tipR + 2 * m, aK)];
    const one = prism(poly.map(([x, y]) => [x, -y]), -t, t), o = spaces.P.length / 3;
    spaces.P.push(...one.P); for (let p = 0; p < one.primCount; p++) spaces.polys.push(Array.from(one.vertPoint.subarray(one.primStart[p], one.primStart[p + 1]), v => v + o));
  }
  // (prism builds along y in the xz plane: turn both to lie in xy, thickness along z)
  const toXY = gm => { const P = gm.P; for (let i = 0; i < P.length; i += 3) { const y = P[i + 1]; P[i + 1] = -P[i + 2]; P[i + 2] = y; } return gm; };
  return [toXY(blank), toXY(mesh(spaces.P, spaces.polys)), { R, tipR, rootR }];
}
