// Crackle (daedala/solvers/crackle), each check with an answer known beforehand.
// - when it cracks: an even glaze at the temperature where E (a - b) (sets - T) / (1 - nu) is its strength; one that shrinks less than its body, never; one thinner than
//   (K_Ic / s)^2 / 1.98, never, however weak its flaws.
// - how far apart: under one pull, no gap is left in which Xia and Hutchinson's eq. 30 (J. Mech. Phys. Solids 48, 2000) pays for another crack, and none is narrower than a crack
//   could have run beside its neighbour; for two thicknesses the mean gap is the same share of eq. 30's widest (thicker: more apart, though less than twice, for it has more to spend).
// - how they run: later cracks meet older ones at right angles; without unevenness, straight on the skin, a great circle on a ball.
// - a bowl with an upright wall is the flat sheet rolled up, bit for bit; the same settings give the same bits, all at once or a crack at a time.
// - the distances of crackleField against every piece of every crack; coolWall against a thin wall's closed form and the parabola of steady cooling.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { GLAZE, coolWall, crackle, crackleField, crackleJob } from '../../src/solvers/crackle.js';

const show = (...a) => { if (process.env.SHOW) console.log(...a); };
const even = { uneven: 0, wander: 0 }, hash = r => createHash('sha256').update(JSON.stringify(r.cracks)).digest('hex').slice(0, 16);
const toStress = GLAZE.E / (1 - GLAZE.nu);

test('an even glaze cracks where the mismatch passes its strength, and a pressed one never', () => {
  const r = crackle({ width: 0.06, height: 0.05, ...even, flaws: 0 }), at = GLAZE.sets - GLAZE.strength / (toStress * (GLAZE.expansion - 6e-6)), first = r.cracks[0];
  show('first crack at', first.skin, 'by hand', at);
  assert.ok(first.stress >= GLAZE.strength * 0.999 && first.stress < GLAZE.strength * 1.021, `${first.stress}`); // (the pull grows by 2 % of the strength at a time)
  assert.ok(first.skin <= at + 0.01 && first.skin > at - 0.021 * (GLAZE.sets - at), `${first.skin} against ${at}`);
  assert.ok(Math.abs(r.stress - toStress * 3.3e-6 * (GLAZE.sets - 20)) < 1e-6 * r.stress);
  assert.equal(crackle({ width: 0.06, height: 0.05, coat: { expansion: 5e-6 } }).cracks.length, 0);
  assert.equal(crackle({ width: 0.06, height: 0.05, course: [{ t: 0, skin: 700, mean: 700 }, { t: 1, skin: 570, mean: 600 }] }).cracks.length, 0); // (it has not set)
});

test('a coat too thin to pay for a crack does not crack, however weak its flaws', () => {
  const strain = 1e-3, s = strain * toStress, thin = (GLAZE.toughness / s) ** 2 / GLAZE.reach, at = k => crackle({ width: 0.03, height: 0.03, thickness: thin * k, cell: 2e-4, ...even, flaws: 0.9, course: [{ t: 0, strain: 0 }, { t: 1, strain }] }).cracks.length;
  show('thinnest that cracks, by hand (m):', thin, [0.5, 0.98, 1.05, 2].map(at));
  assert.equal(at(0.5), 0); assert.equal(at(0.98), 0); assert.ok(at(1.05) > 0); assert.ok(at(2) > 0);
});

// how far apart the cracks are where the line across the middle meets them
const gapsOf = (r, v) => { const at = []; for (const { points: P } of r.cracks) for (let i = 0; i + 3 < P.length; i += 2) if ((P[i + 1] - v) * (P[i + 3] - v) <= 0 && P[i + 1] !== P[i + 3]) at.push((P[i] + (P[i + 2] - P[i]) * (v - P[i + 1]) / (P[i + 3] - P[i + 1])) * r.width); at.sort((a, b) => a - b); return at.slice(1).map((x, i) => x - at[i]).filter(x => x > 1e-7); };
test('one pull: parallel cracks as far apart as the energy allows, for a thin coat and one twice as thick', () => {
  const coat = { strength: 12e6 }, mean = []; for (const h of [5e-4, 1e-3]) {
    const l = GLAZE.reach * h, strain = 1.2e-3, r = crackle({ width: 0.16, height: 0.05, thickness: h, coat, pull: [1, 0], ...even, course: [{ t: 0, strain: 0 }, { t: 1, strain }] }), pay = (GLAZE.toughness / (strain * toStress)) ** 2 / l, // what a crack costs, of what a lone one frees
      solve = f => { let a = 0, b = 50; for (let i = 0; i < 60; i++) { const m = (a + b) / 2; if (f(m) < pay) a = m; else b = m; } return a * l; }, widest = 2 * solve(x => 2 * Math.tanh(x / 2) - Math.tanh(x)), nearest = solve(x => (1 - Math.exp(-x)) ** 2), gaps = [0.21, 0.5, 0.77].flatMap(v => gapsOf(r, v)), cell = l / 6;
    show('gaps (mm)', Math.min(...gaps) * 1e3, Math.max(...gaps) * 1e3, 'by hand', nearest * 1e3, widest * 1e3, 'of', gaps.length);
    assert.ok(gaps.length > 20); assert.ok(Math.max(...gaps) < widest + cell, `a gap of ${Math.max(...gaps)}: another crack would run in ${widest}`); assert.ok(Math.min(...gaps) > nearest - cell, `a gap of ${Math.min(...gaps)}: no crack runs within ${nearest}`);
    for (const c of r.cracks) assert.ok(Math.abs(c.points[0] - c.points.at(-2)) * r.width < 1e-6); mean.push(gaps.reduce((a, b) => a + b) / gaps.length / widest); }
  show('mean gap, of the widest', mean); assert.ok(Math.abs(mean[1] / mean[0] - 1) < 0.15, `${mean}`);
});

test('what several cracks leave is, midway, what eq. 30 gives', () => { // (the claim in the module's head)
  let worst = 0; for (let x = 0.01; x < 12; x += 0.01) worst = Math.max(worst, Math.abs((1 - Math.exp(-x)) ** 4 - (2 * Math.tanh(x / 2) - Math.tanh(x)))); show('worst', worst); assert.ok(worst < 0.005);
});

test('later cracks meet older ones at right angles, the nearer the finer the grid', () => {
  const l = GLAZE.reach * 8e-4, points = (c, r) => Array.from({ length: c.points.length / 2 }, (_, i) => [c.points[2 * i] * r.width, c.points[2 * i + 1] * r.height]), away = (P, i, d) => { let k = i; while (P[k + d] && Math.hypot(P[k][0] - P[i][0], P[k][1] - P[i][1]) < 0.3 * l) k += d; return P[k]; };
  const at = cells => { const r = crackle({ width: 0.08, height: 0.05, thickness: 8e-4, coat: { expansion: 7.6e-6 }, cell: l / cells }), out = []; for (const c of r.cracks) for (const side of [0, 1]) { const other = r.cracks[c.ends[side]]; if (!other || other === c || c.long < 0.6 * l) continue;
    const P = points(c, r), Q = points(other, r), e = P[side ? P.length - 1 : 0], far = Q.map(q => Math.hypot(q[0] - e[0], q[1] - e[1])), k = far.indexOf(Math.min(...far)), p = away(P, side ? P.length - 1 : 0, side ? -1 : 1), a = away(Q, k, -1), b = away(Q, k, 1); assert.ok(far[k] < 1e-6, `it says it stopped there: ${far[k]}`);
    out.push(Math.acos(Math.min(1, Math.abs((b[0] - a[0]) * (p[0] - e[0]) + (b[1] - a[1]) * (p[1] - e[1])) / Math.hypot(b[0] - a[0], b[1] - a[1]) / Math.hypot(p[0] - e[0], p[1] - e[1]))) * 180 / Math.PI); } return out.sort((a, b) => a - b); };
  const [coarse, fine] = [3, 10].map(at), q = (a, k) => a[Math.floor(a.length * k)]; show('angles', fine.length, 'median', q(coarse, 0.5), q(fine, 0.5), 'tenth', q(coarse, 0.1), q(fine, 0.1));
  assert.ok(fine.length > 60); assert.ok(q(fine, 0.5) > 80, `median ${q(fine, 0.5)}`); assert.ok(q(fine, 0.1) > 60, `tenth ${q(fine, 0.1)}`); assert.ok(q(fine, 0.5) > q(coarse, 0.5));
});

test('on a ball an undisturbed crack is a great circle', () => {
  const R = 0.04, a0 = 0.35, high = R * (Math.PI - 2 * a0), angle = v => a0 + v * (Math.PI - 2 * a0), r = crackle({ height: high, radius: v => R * Math.sin(angle(v)), ...even, seed: 5, cell: 3e-4, coat: { expansion: 6.9e-6, strength: 36e6 }, course: [{ t: 0, skin: 560, mean: 560 }, { t: 1, skin: 20, mean: 20 }] }), c = r.cracks[0], P = []; assert.ok(c.long > 1.5 * R, `${c.long}`);
  for (let i = 0; i < c.points.length; i += 2) { const u = c.points[i] * 2 * Math.PI, a = angle(c.points[i + 1]); P.push([Math.sin(a) * Math.cos(u), Math.cos(a), Math.sin(a) * Math.sin(u)]); }
  const A = P[0], M = P[P.length >> 2], n = [A[1] * M[2] - A[2] * M[1], A[2] * M[0] - A[0] * M[2], A[0] * M[1] - A[1] * M[0]], L = Math.hypot(...n), off = Math.max(...P.map(p => Math.abs(p[0] * n[0] + p[1] * n[1] + p[2] * n[2]) / L)); show('off the plane, of the radius', off, 'over', c.long / R, 'radii'); assert.ok(off < 0.01, `${off}`);
});

test('the same bits: a cylinder and the sheet it unrolls to, all at once or a crack at a time', () => {
  const o = { height: 0.05, thickness: 7e-4, coat: { expansion: 7.6e-6 } }, width = 6.283185307179586 * 0.02, flat = crackle({ ...o, width, wrap: true }), bowl = crackle({ ...o, radius: () => 0.02 }); assert.ok(flat.cracks.length > 20); assert.equal(hash(flat), hash(bowl));
  const job = crackleJob({ ...o, width, wrap: true }); let r, n = 0; while (!(r = job.next()).done) n++; assert.equal(n, flat.cracks.length); assert.equal(hash(r.value), hash(flat)); show('bits', hash(flat));
  assert.equal(hash(flat), 'e3db9d23d97ab75d'); // (made on an Apple M-series Mac, Node 22; the same everywhere, since only + - * / and square roots are used)
  assert.notEqual(hash(crackle({ ...o, width, wrap: true, seed: 2 })), hash(flat));
});

test('only a pull greater than before cracks it further, and the times are those of the course', () => {
  const o = { width: 0.06, height: 0.04, thickness: 8e-4 }, up = [{ t: 0, strain: 0 }, { t: 10, strain: 8e-4 }], a = crackle({ ...o, course: up }), b = crackle({ ...o, course: [...up, { t: 20, strain: 1e-4 }, { t: 30, strain: 8e-4 }] }); assert.ok(a.cracks.length > 3); assert.equal(hash(a), hash(b));
  for (const c of a.cracks) { assert.equal(c.times.length * 2, c.points.length); assert.ok(Math.min(...c.times) === c.t && Math.max(...c.times) <= 10); assert.ok(Math.abs(c.t / 10 * 8e-4 * toStress - c.stress) < 1e-6 * c.stress); }
});

test('crackleField gives the distance to the nearest crack, across the seam too', () => {
  const r = crackle({ width: 0.05, height: 0.03, wrap: true, thickness: 8e-4, coat: { expansion: 7.2e-6 } }), nx = 50, ny = 30, far = 0.004, { distance, nearest } = crackleField(r, { nx, ny, far }); assert.ok(r.cracks.length > 5);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { let best = far; for (const { points: P } of r.cracks) for (let k = 0; k + 3 < P.length; k += 2) { let du = (i + 0.5) / nx - P[k]; du -= Math.round(du); const X = (P[k + 2] - P[k]) * 0.05, Y = (P[k + 3] - P[k + 1]) * 0.03, x = du * 0.05, y = ((j + 0.5) / ny - P[k + 1]) * 0.03, s = Math.max(0, Math.min(1, (x * X + y * Y) / (X * X + Y * Y || 1))); best = Math.min(best, Math.hypot(x - s * X, y - s * Y)); } assert.ok(Math.abs(distance[j * nx + i] - best) < 1e-7, `${i}, ${j}: ${distance[j * nx + i]} for ${best}`); assert.equal(nearest[j * nx + i] < 0, best >= far); }
});

test('coolWall: a thin wall by radiation alone, and the parabola of steady cooling', () => {
  const o = { thickness: 0.002, rho: 1900, c: 1000 }, far = coolWall({ ...o, k: 50, from: 1000, stages: [{ seconds: 60, air: -273.15, h: 0, emissivity: 0.9 }] }).at(-1), K0 = 1273.15, closed = (K0 ** -3 + 3 * 0.9 * 5.67e-8 * far.t / (1900 * 1000 * 0.001)) ** (-1 / 3) - 273.15; show('thin wall', far.mean, closed); assert.ok(Math.abs(far.mean - closed) < 1, `${far.mean} against ${closed}`);
  // once the course has settled, mean - skin = q L / 3 k for a half thickness L losing q
  const L = 0.005, w = coolWall({ thickness: 2 * L, k: 2, from: 900, stages: [{ seconds: 120, air: 20, h: 20, emissivity: 0 }], rho: 1900, c: 1000 }).at(-1), q = 20 * (w.skin - 20), d = q * L / 6; show('mean - skin', w.mean - w.skin, d); assert.ok(Math.abs((w.mean - w.skin) / d - 1) < 0.03);
  const quick = coolWall({ thickness: 0.006, from: 500, stages: [{ seconds: 20, air: 20, h: 1800, emissivity: 0 }] }), slow = coolWall({ thickness: 0.006, from: 500, stages: [{ seconds: 1200 }] }), most = c => Math.max(...c.map(x => x.mean - x.skin)); assert.ok(most(quick) > 5 * most(slow)); // (why a pot put in water crackles more finely)
});

test('what it cannot do stops it, by name', () => {
  const o = { width: 0.05, height: 0.05 }; assert.throws(() => crackle({ ...o, thicknes: 1 }), /no option 'thicknes'/); assert.throws(() => crackle({ ...o, coat: { strong: 1 } }), /no option 'strong'/); assert.throws(() => crackle({ height: 1 }), /width/); assert.throws(() => crackle({ ...o, cell: 1e-6 }), /larger cell/);
  assert.throws(() => crackle({ ...o, thickness: 0 }), /thickness/); assert.throws(() => crackle({ ...o, uneven: 0.9 }), /uneven/); assert.throws(() => crackle({ ...o, course: [{ t: 0 }] }), /course/); assert.throws(() => coolWall({ thickness: 0.01, from: 900 }), /stages/); assert.throws(() => crackleField(crackle({ width: 0.01, height: 0.01 }), { nx: 0, ny: 4 }), /nx/);
});
