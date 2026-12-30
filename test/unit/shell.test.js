// Thin metal shells (src/solvers/shell.js) against theory and measurements:
// - the forces are the energy's gradient, and the hinges bend a sheet with the plate's energy D kappa^2 / 2;
// - a perfect drinks-can wall (3104-H19, 95 um) is as stiff as E A / L and buckles at the classical load of a cylinder,
//   2 pi E t^2 / sqrt(3 (1 - nu^2)) (Timoshenko and Gere, Theory of Elastic Stability, 1961, 11.4): 2,395 N;
// - with imperfections as large as its wall is thick (chosen: no source gives a can's), it collapses near the measured
//   1,031 +- 24 N of Wedrychowicz, Kustra and Milenin, Materials 16 (2023) 6603, and crushed it folds in lobes round it
//   (three or four in thin tubes: Pugsley and Macaulay, Q. J. Mech. Appl. Math. 13 (1960) 1), its load falling after the
//   collapse;
// - a 30 mm steel ball of 110 g dropped at 6.26 m/s on the centre of a clamped 250 x 250 x 1 mm 5050-H34 panel leaves a
//   dent of 1.15 mm (measured: Shi, Lam, Cui, Zhang, Lu and Gad, "Indentation into an aluminium panel by the impact of a
//   rigid spherical object", Thin-Walled Structures, the worked example of their section 4), and the dent's depth follows
//   their eq. 5 from the work that made it, w0 = sqrt(4 E_PT / (pi sigma_y t));
// - a ball hitting a free panel keeps the momentum of the two, and no energy is made;
// - a notched sheet pulled apart tears across its ligament, the mesh opening (points split) until it is in two.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createShell, shellCan, shellSheet, SHELL_MATERIALS, HINGE_CALIBRATION } from '../../src/solvers/shell.js';

const CAN = SHELL_MATERIALS.can3104;

test('the forces are the gradient of the energy (membrane and hinge)', () => {
  const mat = { E: 70e9, nu: 0.3, density: 2700, yield: Infinity };
  const s = createShell({ P: new Float64Array([0, 0, 0, 1, 0, 0, 0.5, 0.8, 0, 0.5, -0.8, 0]), tris: [2, 0, 1, 3, 1, 0], material: mat, thickness: 0.01, gravity: 0 });
  s.P.set([0, 0, 0.01, 1.01, 0, 0, 0.5, 0.8, 0.3, 0.52, -0.8, 0.2]);
  const F = s.forces();
  let err = 0, mag = 0;
  for (let i = 0; i < 12; i++) {
    const h = 1e-7, x = s.P[i];
    s.P[i] = x + h; const ep = s.energy().elastic; s.P[i] = x - h; const em = s.energy().elastic; s.P[i] = x;
    const num = -(ep - em) / (2 * h); err = Math.max(err, Math.abs(num - F[i])); mag = Math.max(mag, Math.abs(num));
  }
  assert.ok(err / mag < 1e-6, `relative error ${err / mag}`);
  // the hinge alone: a pure fold of one wing, no stretch (its share is what the check above would miss if it were wrong)
  const b = createShell({ P: new Float64Array([0, 0, 0, 1, 0, 0, 0.5, 0.8, 0, 0.5, -0.8, 0]), tris: [2, 0, 1, 3, 1, 0], material: mat, thickness: 0.01, gravity: 0 });
  b.P.set([0, 0, 0, 1, 0, 0, 0.5, 0.8 * Math.cos(0.4), 0.8 * Math.sin(0.4), 0.5, -0.8, 0]);
  const G = b.forces(), z = b.P[8], h = 1e-7;
  b.P[8] = z + h; const e1 = b.energy().bending; b.P[8] = z - h; const e2 = b.energy().bending; b.P[8] = z;
  const fz = -(e1 - e2) / (2 * h);
  assert.ok(Math.abs(fz) > 1 && Math.abs(G[8] - fz) / Math.abs(fz) < 0.02, `hinge force ${G[8]} against ${fz}`);
});

test('the hinges bend a sheet with the plate\'s energy, D kappa^2 / 2 per area, either way and on a jittered mesh', () => {
  const mat = { E: 70e9, nu: 0.3, density: 2700, yield: Infinity }, t = 0.001, rho = 0.5, D = mat.E * t ** 3 / (12 * (1 - 0.09));
  assert.ok(HINGE_CALIBRATION > 0.3 && HINGE_CALIBRATION < 0.34);
  for (const jitter of [0, 0.3]) for (const dir of [0, 1]) {
    const sh = shellSheet({ size: [0.2, 0.2], edge: 0.005, axis: 'z', jitter });
    const s = createShell({ P: sh.P, tris: sh.tris, material: mat, thickness: t, gravity: 0 }), P = s.P;
    for (let i = 0; i < s.count(); i++) { const u = P[i * 3 + dir]; P[i * 3 + dir] = rho * Math.sin(u / rho); P[i * 3 + 2] = rho * (1 - Math.cos(u / rho)); }
    const ratio = s.energy().bending / (D / (2 * rho * rho) * 0.04);
    assert.ok(ratio > 0.96 && ratio < 1.03, `jitter ${jitter}, bent about ${dir ? 'x' : 'y'}: ${ratio}`);
  }
});

// a can's wall pressed axially between rigid ends (the bottom ring held, the top ring carried down by a platen), slowly
// (a smooth start to 5 cm/s), its points 100 times heavier so the step is longer: quasi-static, as the press is
function pressCan({ segments = 96, imperfection = 0, crush = 0.0004, fast = 0, seed = 1 }) {
  const t = CAN.thickness, can = shellCan({ radius: 0.033, height: 0.115, segments, thickness: t, nu: CAN.nu, imperfection, seed });
  const pinned = new Uint8Array(can.P.length / 3); for (const i of can.bottom) pinned[i] = 1;
  let travel = 0, tFast = null;
  const speed = tt => {
    const r = Math.min(1, tt / 0.002), v = 0.05 * r * r * (3 - 2 * r);
    if (!fast) return v;
    if (tFast == null && travel > 0.0004) tFast = tt;
    const q = tFast == null ? 0 : Math.min(1, (tt - tFast) / 0.002);
    return v + (fast - 0.05) * q * q * (3 - 2 * q);
  };
  const s = createShell({ P: can.P, tris: can.tris, material: CAN, thickness: t, pinned, gravity: 0, massScale: 100, damping: 200, selfContact: true,
    platens: [{ point: [0, 0.115, 0], normal: [0, -1, 0], velocity: tt => [0, -speed(tt), 0], clamp: can.top }] });
  const curve = [];
  while (travel < crush) { s.step(1e-4); travel = s.platens[0].travel; curve.push([travel, s.platens[0].load]); }
  return { s, can, curve };
}

test('a perfect can wall is as stiff as E A / L and buckles at the classical load of a cylinder', { timeout: 300000 }, () => {
  const { curve } = pressCan({ segments: 96, crush: 0.0003 });
  const t = CAN.thickness, R = 0.033, A = 2 * Math.PI * R * t, K = CAN.E * A / 0.115;
  const classical = 2 * Math.PI * CAN.E * t * t / Math.sqrt(3 * (1 - CAN.nu ** 2));
  const at = curve.find(([u]) => u > 0.00005), peak = Math.max(...curve.map(c => c[1]));
  assert.ok(Math.abs(at[1] / at[0] / K - 1) < 0.05, `stiffness ${at[1] / at[0]} against ${K}`);
  assert.ok(Math.abs(peak / classical - 1) < 0.04, `buckles at ${peak} N against ${classical}`);
});

test('a can wall with imperfections as deep as its wall is thick collapses near the measured 1,031 N', { timeout: 300000 }, () => {
  const { curve } = pressCan({ segments: 96, imperfection: CAN.thickness, crush: 0.0004 });
  const peak = Math.max(...curve.map(c => c[1]));
  assert.ok(Math.abs(peak / 1031 - 1) < 0.15, `collapses at ${peak} N`);
});

test('crushed, the can folds in lobes round it and carries less than its collapse load', { timeout: 300000 }, () => {
  const { s, can, curve } = pressCan({ segments: 64, imperfection: CAN.thickness, crush: 0.015, fast: 1 });
  const peak = Math.max(...curve.filter(([u]) => u < 0.0004).map(c => c[1]));
  const later = curve.filter(([u]) => u > 0.004), mean = later.reduce((a, c) => a + c[1], 0) / later.length;
  assert.ok(mean < 0.6 * peak, `crushing at ${mean} N after collapsing at ${peak} N`);
  // each ring's radius round its own centre: its strongest harmonic (2..12) in the rings that departed most
  const seg = can.segments, P = s.P, rings = [];
  for (let j = 0; j < can.rows; j++) {
    let cx = 0, cz = 0; for (let i = 0; i < seg; i++) { const k = j * seg + i; cx += P[k * 3] / seg; cz += P[k * 3 + 2] / seg; }
    const r = []; let rb = 0;
    for (let i = 0; i < seg; i++) { const k = j * seg + i; r.push(Math.hypot(P[k * 3] - cx, P[k * 3 + 2] - cz)); rb += r[i] / seg; }
    let best = 0, bn = 0;
    for (let m = 2; m <= 12; m++) { let re = 0, im = 0; for (let i = 0; i < seg; i++) { const th = (i + (j % 2) * 0.5) * 2 * Math.PI / seg; re += (r[i] - rb) * Math.cos(m * th); im += (r[i] - rb) * Math.sin(m * th); } const a = 2 * Math.hypot(re, im) / seg; if (a > best) { best = a; bn = m; } }
    rings.push({ a: best, n: bn });
  }
  const top = rings.slice().sort((x, y) => y.a - x.a).slice(0, 8);
  assert.ok(top[0].a > 0.002, `the lobes stand out ${top[0].a} m`);
  const lobes = top.map(r => r.n).sort((x, y) => x - y)[4];
  assert.ok(lobes >= 2 && lobes <= 5, `lobes round the can: ${top.map(r => r.n)}`);
});

test('a steel ball dropped on a clamped aluminium panel dents it as deep as measured, as deep as the work that made it says', { timeout: 300000 }, () => {
  const mat = { E: 69e9, nu: 0.33, density: 2700, yield: 140e6, uts: 190e6, elongation: 0.08 }, t = 0.001, span = 0.25, h = 0.005;
  // (sides of 5 mm drawn in to 2 mm under the ball: the dent's own width, about sqrt(2 r w0) = 6 mm, wants a few)
  const sh = shellSheet({ size: [span + 4 * h, span + 4 * h], center: [0, 0.5, 0], edge: h, axis: 'y', grade: 0.4 });
  const n = sh.P.length / 3, pinned = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (Math.max(Math.abs(sh.P[i * 3]), Math.abs(sh.P[i * 3 + 2])) > span / 2 - 1e-6) pinned[i] = 1;
  const r = 0.015, s = createShell({ P: sh.P, tris: sh.tris, material: mat, thickness: t, pinned, gravity: 9.81, spheres: [{ center: [0, 0.5 + r + t / 2 + 1e-4, 0], radius: r, mass: 0.11, velocity: [0, -6.26, 0] }] });
  let ci = 0, cd = Infinity; for (let i = 0; i < n; i++) { const d = Math.hypot(sh.P[i * 3], sh.P[i * 3 + 2]); if (d < cd) { cd = d; ci = i; } }
  const ball = s.spheres[0]; let gone = null;
  while (s.time < 0.02) {
    s.step(5e-5);
    if (gone == null && ball.velocity[1] > 0 && ball.center[1] - r > s.P[ci * 3 + 1] + 0.002) { gone = s.time; s.setDamping(1500); }
    if (gone != null && s.time > gone + 0.008) break;
  }
  const w0 = 0.5 - s.P[ci * 3 + 1], e = s.energy(), fromWork = Math.sqrt(4 * e.plastic / (Math.PI * mat.yield * t));
  assert.ok(gone != null, 'the ball bounced off');
  assert.ok(Math.abs(w0 / 0.00115 - 1) < 0.2, `dent ${w0 * 1000} mm against 1.15 mm measured`);
  assert.ok(Math.abs(w0 / fromWork - 1) < 0.5, `dent ${w0 * 1000} mm against ${fromWork * 1000} mm from its plastic work`);
});

test('a ball hitting a free panel keeps the momentum of the two, and makes no energy', () => {
  const sh = shellSheet({ size: [0.2, 0.2], center: [0, 0, 0], edge: 0.01, axis: 'z' }), t = 0.8e-3;
  const s = createShell({ P: sh.P, tris: sh.tris, material: SHELL_MATERIALS.steelDC04, thickness: t, gravity: 0,
    spheres: [{ center: [0.01, 0.02, 0.025 + t / 2 + 1e-4], radius: 0.025, mass: 0.51, velocity: [3, -2, -30] }] });
  const p0 = s.momentum(), e0 = s.energy();
  for (let f = 0; f < 40; f++) s.step(5e-5);
  const p1 = s.momentum(), e1 = s.energy(), scale = Math.hypot(...p0);
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(p1[k] - p0[k]) < 1e-9 * scale, `momentum ${p0} -> ${p1}`);
  const total = e1.kinetic + e1.elastic + e1.plastic + e1.damping;
  assert.ok(e1.plastic > 0, 'the panel yielded');
  assert.ok(total < e0.kinetic * 1.01, `energy ${total} J from ${e0.kinetic} J`);
});

test('cuts side by side open the edges that were cut and no others', () => {
  // (two rows of cuts one edge apart: the strip between them stays one strip)
  const sh = shellSheet({ size: [0.1, 0.1], edge: 0.01, axis: 'z' }), s = createShell({ P: sh.P, tris: sh.tris, material: SHELL_MATERIALS.al5754, thickness: 0.001, gravity: 0, tear: true });
  const ys = [...new Set(Array.from({ length: s.count() }, (_, i) => Math.round(s.P[i * 3 + 1] * 1e6) / 1e6))].sort((a, b) => a - b), rows = [ys[4], ys[5]];
  const open = () => { const m = new Map(), T = s.tris(); for (let t = 0; t < T.length; t += 3) for (let k = 0; k < 3; k++) { const a = T[t + k], b = T[t + (k + 1) % 3], key = Math.min(a, b) * 1e6 + Math.max(a, b); m.set(key, (m.get(key) ?? 0) + 1); } return [...m.values()].filter(x => x === 1).length; };
  const edge = open(), made = s.cutWhere((a, b) => rows.some(y => Math.abs(a[1] - y) < 1e-4 && Math.abs(b[1] - y) < 1e-4));
  assert.ok(made > 10, `${made} cut`);
  assert.equal(open() - edge, 2 * made, 'each cut edge is two open ones now');
});

test('a notched sheet pulled apart tears across its ligament until it is in two', { timeout: 300000 }, () => {
  const mat = SHELL_MATERIALS.al5754, t = mat.thickness, h = 0.002, W = 0.06, H = 0.065;
  const sh = shellSheet({ size: [W, H], edge: h, axis: 'z', jitter: 0.3, seed: 3 });
  const n = sh.P.length / 3, pinned = new Uint8Array(n); for (const i of sh.edges.bottom) pinned[i] = 1;
  const s = createShell({ P: sh.P, tris: sh.tris, material: mat, thickness: t, pinned, gravity: 0, massScale: 1000, damping: 50, tear: true,
    platens: [{ point: [0, H / 2, 0], normal: [0, -1, 0], velocity: tt => { const r = Math.min(1, tt / 0.01); return [0, 0.03 * r * r * (3 - 2 * r), 0]; }, clamp: sh.edges.top }] });
  let ym = 0, best = Infinity; for (let i = 0; i < n; i++) if (Math.abs(sh.P[i * 3 + 1]) < best) { best = Math.abs(sh.P[i * 3 + 1]); ym = sh.P[i * 3 + 1]; }
  const notched = s.cutWhere((a, b) => Math.abs(a[1] - ym) < h * 0.3 && Math.abs(b[1] - ym) < h * 0.3 && Math.min(Math.abs(a[0]), Math.abs(b[0])) > 0.005);
  assert.ok(notched > 10, `notches ${notched}`);
  const before = s.count(); let peak = 0, F = 0;
  for (let f = 0; f < 4000; f++) { s.step(2e-4); F = -s.platens[0].load; peak = Math.max(peak, F); if (s.platens[0].travel > 0.0005 && F < 0.02 * peak) break; }
  assert.ok(s.torn > 3, `edges torn ${s.torn}`);
  assert.ok(s.count() > before, 'the mesh opened');
  assert.ok(F < 0.02 * peak, `still carrying ${F} N of ${peak} N`);
  // in two: the points joined through the triangles fall into a piece held by the grip and one pinned
  const T = s.tris(), m = s.count(), up = Int32Array.from({ length: m }, (_, i) => i), root = i => { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; };
  for (let k = 0; k < T.length; k += 3) for (const [a, b] of [[T[k], T[k + 1]], [T[k + 1], T[k + 2]]]) { const x = root(a), y = root(b); if (x !== y) up[x] = y; }
  assert.notEqual(root(sh.edges.bottom[0]), root(sh.edges.top[0]));
});

// A double-edge-notched strip of 1.8 mm 5754-H111 (60 mm wide, 65 mm between the grips, as Abdellah et al., AIMS
// Materials Science 10 (2023) 370, tested it) pulled apart at two ligaments: the work per ligament area grows with the
// ligament (the plastic zone round it), and extrapolated to none it is the essential work of fracture, measured 63 kJ/m^2.
// (On sides of 1 mm the model gives about 74 kJ/m^2; on 1.5 mm about 138: the tear's neck wants elements no bigger than
// about half the sheet's thickness.)
test('the essential work of tearing 5754 sheet, from two DENT specimens, is near the measured 63 kJ/m^2', { timeout: 900000 }, () => {
  const mat = SHELL_MATERIALS.al5754, t = mat.thickness, h = 0.001, W = 0.06, H = 0.065;
  const specimen = lig => {
    const sh = shellSheet({ size: [W, H], edge: h, axis: 'z', jitter: 0.3, seed: 3 });
    const n = sh.P.length / 3, pinned = new Uint8Array(n); for (const i of sh.edges.bottom) pinned[i] = 1;
    const s = createShell({ P: sh.P, tris: sh.tris, material: mat, thickness: t, pinned, gravity: 0, massScale: 1000, damping: 50, tear: true,
      platens: [{ point: [0, H / 2, 0], normal: [0, -1, 0], velocity: tt => { const r = Math.min(1, tt / 0.01); return [0, 0.03 * r * r * (3 - 2 * r), 0]; }, clamp: sh.edges.top }] });
    let ym = 0, best = Infinity; for (let i = 0; i < n; i++) if (Math.abs(sh.P[i * 3 + 1]) < best) { best = Math.abs(sh.P[i * 3 + 1]); ym = sh.P[i * 3 + 1]; }
    let tipL = -Infinity, tipR = Infinity;
    s.cutWhere((a, b) => { const ok = Math.abs(a[1] - ym) < h * 0.3 && Math.abs(b[1] - ym) < h * 0.3 && Math.min(Math.abs(a[0]), Math.abs(b[0])) > lig / 2 - h / 2; if (ok) for (const x of [a[0], b[0]]) { if (x < 0) tipL = Math.max(tipL, x); else tipR = Math.min(tipR, x); } return ok; });
    let work = 0, peak = 0, prev = 0;
    for (let f = 0; f < 200000; f++) {
      s.step(2e-4);
      const u = s.platens[0].point[1] - H / 2, F = -s.platens[0].load;
      work += F * (u - prev); prev = u; peak = Math.max(peak, F);
      if (u > 0.0005 && F < peak * 0.02) break;
    }
    const L = tipR - tipL;
    return { L, wf: work / (L * t) };
  };
  const a = specimen(0.006), b = specimen(0.014);
  const slope = (b.wf - a.wf) / (b.L - a.L), we = a.wf - slope * a.L;
  assert.ok(slope > 0, `the work per area grows with the ligament: ${a.wf} at ${a.L}, ${b.wf} at ${b.L}`);
  assert.ok(Math.abs(we / 63e3 - 1) < 0.3, `essential work ${we / 1000} kJ/m^2 against 63 measured`);
});
