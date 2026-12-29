// Hot glass on a turning pipe (daedala/solvers/hotglass) against answers known beforehand.
// - flow: a hollow ball blown, a rod hanging from its top, a sheet spun flat, a thread drawn in by its own skin, a ripple that levels.
// - twist: a rod half soft and half stiff, its foot held; a round patch gripped on the flat end of a thick one, against the exact answer for a disc turned on thick glass.
// - heat: a sheet in the open against its emissivity, a thick slab on cold steel against erf.
// - glass: a point keeps its place in the piece however far it is drawn out and however often the mesh is laid afresh; nothing is made or lost, by a cut
//   or a gather either; no skin enters a tool; the same run gives the same glass to the bit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHotGlass } from '../../src/solvers/hotglass.js';
import { coolingWall } from '../../src/solvers/glassoptics.js';

const MU = 1000, LIGHT = 2.4, still = { celsius: 1050 }, plain = { viscosity: () => MU, tension: 0, density: LIGHT }, top = { where: ({ end }) => end, v: 0 };   // (a thousandth of glass's weight: its inertia is over at once)
const near = (got, want, part, what) => assert.ok(Math.abs(got / want - 1) < part, `${what}: ${got}, not ${want}`);
// a rod hung by its end, with a hair of a bore
const rod = (R, L, bore, floor) => ({ outer: [[0, -L], ...Array.from({ length: 20 }, (_, i) => [R * (i + 1) / 20, -L]), ...Array.from({ length: 200 }, (_, i) => [R, -L + L * (i + 1) / 200])], inner: [[0, -L + floor], ...Array.from({ length: 4 }, (_, i) => [bore * (i + 1) / 4, -L + floor]), ...Array.from({ length: 200 }, (_, i) => [bore, -L + floor + (L - floor) * (i + 1) / 200])] });
const flat = (R, y, n = 60) => Array.from({ length: n + 1 }, (_, i) => [R * i / n, y]);
const half = R => Array.from({ length: 161 }, (_, i) => { const t = -Math.PI / 2 + Math.PI / 2 * i / 160; return [i ? R * Math.cos(t) : 0, i === 160 ? 0 : R * Math.sin(t)]; });

test('a hollow ball blown: it swells as fast as it should, for as long as it is blown, and every point of the wall stays where it is in the wall', () => {
  // half a ball on a level plane, a inside and b outside: a' = p a / 4 mu (1 - a^3 / b^3)
  const a = 0.03, b = 0.045, p = 900, breath = { flow: 1, most: p }, holds = [top], g = createHotGlass({ outer: half(b), inner: half(a), melt: plain, along: 96, across: 8, skinCell: 1 }), V = g.volume, C = b ** 3 - a ** 3;
  const mid0 = Array.from({ length: 9 }, (_, j) => { const s = g.shape(), n = 48 * 9 + j; return Math.hypot(s.r[n], s.y[n]); }), w0 = Array.from({ length: 9 }, (_, j) => g.shape().w[48 * 9 + j]), depth = R => { let j = 1; while (j < 8 && mid0[j] > R) j++; return w0[j - 1] + (w0[j] - w0[j - 1]) * (mid0[j - 1] - R) / (mid0[j - 1] - mid0[j]); };
  g.step(1e-4, { holds, breath, air: still }); { const s = g.shape(); for (const i of [0, 48, 96]) near(Math.hypot(s.u[i * 9 + 8], s.v[i * 9 + 8]), p * a / (4 * MU * (1 - (a / b) ** 3)), 0.006, `speed of the inner skin, row ${i}`); }
  for (let k = 0; k < 100; k++) g.step(0.01, { holds, breath, air: still });
  let x = a; const n = 20000, dt = (1 + 1e-4) / n; for (let k = 0; k < n; k++) x += dt * p * x / (4 * MU * (1 - x ** 3 / (x ** 3 + C)));
  const s = g.shape(); for (const i of [0, 24, 48, 72, 96]) near(Math.hypot(s.r[i * 9 + 8], s.y[i * 9 + 8]), x, 0.003, `inner radius after a second, row ${i}`); near(g.volume, V, 3e-4, 'glass'); assert.ok(g.stats.laid > 10, `the mesh was laid afresh ${g.stats.laid} times`);
  // what lay a certain share of the way through the wall still says so, half as thick now: the wall is made of shells that each keep their volume
  const inside = Math.hypot(s.r[48 * 9 + 8], s.y[48 * 9 + 8]); for (let j = 0; j <= 8; j++) { const n_ = 48 * 9 + j, R = Math.hypot(s.r[n_], s.y[n_]), was = Math.cbrt(Math.max(R ** 3 - inside ** 3, 0) + a ** 3); assert.ok(Math.abs(s.w[n_] - depth(was)) < 0.004, `${j} of 8 across: it says ${s.w[n_].toFixed(4)}, it was at ${depth(was).toFixed(4)}`); }
  for (const i of [24, 48, 72]) assert.ok(Math.abs(s.s[i * 9] / s.s[96 * 9] - i / 96) < 0.002, `row ${i} is still ${i / 96} of the way along`);
});

test('a rod hung by its top stretches under its own weight, and one drawn in by its skin shortens', () => {
  const L = 0.2, g = createHotGlass({ ...rod(0.01, L, 0.0004, 0.0008), melt: plain, along: 200, across: 4, skinCell: 1, every: 1e9 }); for (let k = 0; k < 8; k++) g.step(1e-4, { gravity: -9810, holds: [top], air: still });
  near(-g.shape().v[0], LIGHT * 9810 * L * L / 6 / MU, 0.005, 'its foot falls (m/s)');
  // a fine bore pulls it in as well: sigma / 3 mu (R - b) a second
  const R = 0.004, bore = 0.0008, sigma = 0.3, t = createHotGlass({ ...rod(R, 0.1, bore, 0.002), melt: { viscosity: () => 100, tension: sigma, density: LIGHT }, along: 200, across: 4, skinCell: 1 }); for (let k = 0; k < 6; k++) t.step(5e-4, { holds: [top], air: still });
  const s = t.shape(), a = 60 * 5, b = 160 * 5; near((s.v[b] - s.v[a]) / (s.y[b] - s.y[a]), -sigma / (300 * (R - bore)), 0.005, 'it shortens by (1/s)');
});

test('a flat sheet spun is flung out as fast at its middle and its rim as it should be', () => {
  // plane stress in a slow liquid, as in an elastic disc that keeps its volume: u / r = rho w^2 (7 R^2 - 3 r^2) / 96 mu
  const R = 0.06, w = 950, g = createHotGlass({ outer: flat(R, 0, 100), inner: flat(R, 0.002, 100), melt: plain, along: 120, across: 4, skinCell: 1 }); g.end = 'free';
  for (let k = 0; k < 6; k++) g.step(5e-5, { holds: [{ where: () => true, within: true, turning: w }, { where: ({ i, j }) => i === 0 && j === 0, v: 0 }], air: still });
  const s = g.shape(); for (const i of [6, 60, 120]) { const n = i * 5 + 2; near(s.u[n] / s.r[n], LIGHT * w * w * (7 * R * R - 3 * s.r[n] ** 2) / 96 / MU, 0.005, `${(s.r[n] * 1e3).toFixed(0)} mm out (1/s)`); }
});

test('a ripple on the skin levels as fast as surface tension draws it down', () => {
  // sigma k / 2 mu a second on deep glass; meanwhile the rod itself shortens and thickens, which draws the ripple out by half as much
  const L = 0.03, R = 0.015, bore = 0.002, k = 2 * Math.PI / 0.004, sigma = 0.3, mu = 300, skin = y => R + 5e-5 * Math.cos(k * y), J = 13, seconds = 0.2;
  const g = createHotGlass({ outer: [[0, -L], ...Array.from({ length: 60 }, (_, i) => [skin(-L) * (i + 1) / 60, -L]), ...Array.from({ length: 1500 }, (_, i) => { const y = -L + L * (i + 1) / 1500; return [skin(y), y]; })], inner: [[0, -L + 0.004], [bore, -L + 0.004], ...Array.from({ length: 300 }, (_, i) => [bore, -L + 0.004 + (L - 0.004) * (i + 1) / 300])], melt: { viscosity: () => mu, tension: sigma, density: LIGHT }, along: 360, across: 12, skinCell: 0.0004, every: 1e9 });
  const was = Float64Array.from(g.shape().y), on = Array.from({ length: 361 }, (_, i) => i * J).filter(n => g.shape().r[n] > 0.012 && was[n] > -0.022 && was[n] < -0.010);
  // how high it stands: the least squares of the skin against a wave, on a slow curve
  const high = () => { const s = g.shape(), M = Array.from({ length: 6 }, () => new Float64Array(7)); for (const n of on) { const x = (was[n] + 0.016) / 0.006, q = [1, x, x * x, x ** 3, Math.cos(k * was[n]), Math.sin(k * was[n]), s.r[n]]; for (let a = 0; a < 6; a++) for (let b = 0; b < 7; b++) M[a][b] += q[a] * q[b]; } for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) if (b !== a) { const h = M[b][a] / M[a][a]; for (let c = a; c < 7; c++) M[b][c] -= h * M[a][c]; } return M[4][6] / M[4][4]; };
  const h0 = high(); for (let q = 0; q < 10; q++) g.step(seconds / 10, { holds: [top], air: still });
  const shorter = sigma / (3 * mu * (R - bore)); near(Math.log(h0 / high()) / seconds, sigma * k / 2 / mu * (1 + shorter * seconds / 2) - shorter / 2, 0.03, 'it levels by (1/s)');
});

test('a rod turned by its top, its foot held: the soft half takes the twist, and says how far it has been turned', () => {
  const L = 0.2, g = createHotGlass({ ...rod(0.01, L, 0.0004, 0.0008), celsius: ({ y }) => (y < -L / 2 ? 1000 : 900), melt: { viscosity: c => (c > 950 ? 100 : 1000), tension: 0, conduct: 0, density: 1 }, along: 200, across: 4, skinCell: 1 });
  for (let k = 0; k < 5; k++) g.step(1e-3, { holds: [{ ...top, u: 0, turning: 5 }, { where: ({ y, j }) => j === 0 && y < -L + 1e-6, turning: 0 }], turning: 5, air: { celsius: 1000 } });
  const s = g.shape(), i = Array.from({ length: 201 }, (_, i) => i).find(i => s.y[i * 5] > -L / 2); near(s.om[i * 5], 50 / 11, 0.002, 'its middle turns at (rad/s)'); assert.ok(Math.abs(s.turn[0] + 5 * 5e-3) < 2e-5, `its foot is ${s.turn[0]} rad behind`);
});

test('tweezers on the flat end of a thick rod turn it as a disc as wide as their grip does, wherever between two rows of the mesh that ends', () => {
  // on glass without end a disc of radius a takes the torque 16/3 mu a^3 for every radian a second (Reissner and Sagoci 1944); the rod's own twist, far from it, says what torque there is, and drawn on to the flat end by how much the disc lags
  const R = 0.040, L = 0.10, line = (a, b, n) => Array.from({ length: n }, (_, k) => [0, 1].map(q => a[q] + (b[q] - a[q]) * (k + 1) / n)), outer = [[0, -L], ...line([0, -L], [R, -L], 60), ...line([R, -L], [R, 0], 60)];
  const inner = [[0, -0.020], ...Array.from({ length: 24 }, (_, k) => { const q = (k + 1) / 24 * Math.PI / 2; return [0.004 * Math.sin(q), -0.016 - 0.004 * Math.cos(q)]; }), [0.004, 0]];
  for (const along of [96, 160]) for (const a of [0.0045, 0.0049, 0.0053, 0.0057, 0.0061]) {
    const g = createHotGlass({ outer, inner, celsius: 1000, along, across: 10, melt: { viscosity: () => 5e7, tension: 0 } }); g.step(1 / 240, { holds: [{ where: ({ end }) => end, u: 0, v: 0, turning: 1 }, { where: ({ j, s }) => j === 0 && s < a, u: 0, v: 0, turning: 0 }], air: { celsius: 1000, blows: 0 } });
    const s = g.shape(), P = Array.from({ length: along + 1 }, (_, i) => i * 11).filter(n => s.r[n] > R * 0.999 && s.y[n] > -0.065 && s.y[n] < -0.035).map(n => [s.y[n] + L, s.om[n]]), mean = q => P.reduce((sum, p) => sum + p[q], 0) / P.length, [x, w] = [mean(0), mean(1)], slope = P.reduce((sum, p) => sum + (p[0] - x) * (p[1] - w), 0) / P.reduce((sum, p) => sum + (p[0] - x) ** 2, 0);
    near(Math.cbrt(3 * slope * Math.PI * R ** 4 / (32 * (w - slope * x))), a, 0.012, `a grip of ${a * 1000} mm on ${along} rows acts as one of`);
  }
});

test('a sheet in the open cools as its emissivity says, and a slab on cold steel chills from the skin in', () => {
  const stiff = { viscosity: () => 1e8, tension: 0 }, holds = [{ where: () => true, u: 0, v: 0, within: true }];
  for (const h of [0.003, 0.009]) {
    const g = createHotGlass({ outer: flat(0.1, 0), inner: flat(0.1, h), celsius: 900, melt: stiff, along: 24, across: 10 }), sheet = coolingWall({ thickness: h, from: 900, density: 2400, heat: 1300 });
    for (let k = 1; k <= 40; k++) { g.step(0.5, { holds, open: 1 }); if (![4, 20, 40].includes(k)) continue; const s = g.shape(), a = 6 * 11; let q = 0; for (let j = 0; j < 10; j++) q += (s.y[a + j + 1] - s.y[a + j]) * (s.celsius[a + j] + s.celsius[a + j + 1]) / 2 / h; assert.ok(Math.abs(q - sheet(k / 2)) < 5, `${h * 1e3} mm, ${k / 2} s: ${q.toFixed(1)} C, not ${sheet(k / 2).toFixed(1)}`); }
  }
  const erf = x => { const t = 1 / (1 + 0.3275911 * x); return 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x); }, seconds = 10, spread = 2 * Math.sqrt(1.5 / 2400 / 1300 * seconds);
  const g = createHotGlass({ outer: flat(0.1, 0), inner: flat(0.1, 0.04), celsius: 1000, melt: { ...stiff, bands: [0, 0], density: 2400, heat: 1300, conduct: 1.5 }, along: 16, across: 24, skinCell: 0.0004 }); for (let k = 0; k < 200; k++) g.step(seconds / 200, { holds: [...holds, { where: ({ j }) => j === 0, celsius: 200, conduct: 1e6 }], open: 0, air: { celsius: 25, blows: 0 } });
  const s = g.shape(); for (const j of [1, 2, 4, 6, 10]) { const n = 5 * 25 + j, want = 200 + 800 * erf(s.y[n] / spread); assert.ok(Math.abs(s.celsius[n] - want) < 4, `${(s.y[n] * 1e3).toFixed(2)} mm in: ${s.celsius[n].toFixed(1)} C, not ${want.toFixed(1)}`); }
});

// a small gather on its pipe with a bubble the size of a cherry stone in it. (The pipe is held nearly level: hung straight down this hot, it would drop off)
const gather = (more = {}) => { const arc = (R, y, turn) => Array.from({ length: 121 }, (_, i) => { const t = -Math.PI / 2 + Math.PI * turn * i / 120; return [i ? R * Math.cos(t) : 0, y + R * Math.sin(t)]; }), outer = arc(0.03, 0, 0.90), [r, y] = outer.at(-1), q = 0.6 * r / Math.sin(0.8 * Math.PI); return createHotGlass({ outer, inner: arc(q, y + q * Math.cos(0.8 * Math.PI), 0.80), celsius: 950, along: 64, across: 8, ...more }); };
const pipe = turning => ({ where: ({ end }) => end, u: 0, v: 0, turning });

test('rolled on steel: no skin goes into the steel, the glass keeps its volume and its skin chills', () => {
  const g = gather(), V = g.volume, spin = 8; let reach = 0.032; const steel = { side: 'outer', gap: r => [reach - r, -1, 0], velocity: [-0.004, 0], celsius: 150, conduct: 1800, share: 0.12 };
  let worst = 0; for (let k = 0; k < 60; k++) { reach -= 0.004 / 30; g.step(1 / 30, { holds: [pipe(spin)], tools: [steel], turning: spin }); const s = g.shape(); for (let i = 0; i <= 64; i++) worst = Math.max(worst, s.r[i * 9] - reach); }
  assert.ok(worst < 1.5e-4, `it stands ${(worst * 1e6).toFixed(0)} um into the steel`); assert.ok(g.stats.contacts > 4); near(g.volume, V, 2e-3, 'glass'); const s = g.shape(), i = Array.from({ length: 65 }, (_, i) => i).reduce((a, b) => (s.r[b * 9] > s.r[a * 9] ? b : a)); assert.ok(s.celsius[i * 9] < 1000 && s.celsius[i * 9 + 4] > s.celsius[i * 9] + 40, `skin ${s.celsius[i * 9].toFixed(0)} C, inside ${s.celsius[i * 9 + 4].toFixed(0)}`);
});

test('blown, broken off, snipped, gathered over, saved and gone back to: the glass adds up, and the same run gives the same glass to the bit', () => {
  const run = g => { for (let k = 0; k < 30; k++) g.step(1 / 30, { holds: [pipe(6)], breath: { flow: 3e-6, most: 4000 }, gravity: -1, turning: 6 }); return g; }, bits = g => { const s = g.shape(); return ['r', 'y', 'celsius', 'turn', 's', 'w'].map(k => Buffer.from(s[k].buffer).toString('base64')).join(); };
  const g = run(gather()), V = g.volume, air = g.cavity; assert.equal(bits(run(gather())), bits(g)); near(air - gather().cavity, 3e-6, 0.02, 'air blown in (m^3)'); near(V, gather().volume, 1e-3, 'glass');
  // more glass from the pot lies outside the old skin (w below 0) and is all there
  const kept = g.save(), over = g.gather(() => 0.002, 1100), s = over.shape(); let area = 0; { const was = createHotGlassFrom(kept).shape(); for (let i = 0; i < 64; i++) { const a = i * 9, b = a + 9; area += Math.PI * (was.r[a] + was.r[b]) * Math.hypot(was.r[b] - was.r[a], was.y[b] - was.y[a]); } }
  near(over.volume - V, area * 0.002, 0.10, 'what was gathered (m^3)'); assert.ok(s.w[32 * 9] < -0.05, `the new skin lies at w ${s.w[32 * 9]}`); assert.ok(s.celsius[32 * 9] > 1090);
  // back to where it was, and on from there as if nothing had happened
  g.load(kept); near(g.volume, V, 1e-9, 'glass'); const other = createHotGlassFrom(kept); g.step(0.1, { holds: [pipe(6)], turning: 6 }); other.step(0.1, { holds: [pipe(6)], turning: 6 }); assert.equal(bits(g), bits(other));
  // broken across near the pipe: a lip, open to the room; then its tip snipped off
  g.load(kept); const at = g.at(0.9, 0).s, all = g.volume; g.cut({ end: at }); assert.equal(g.end, 'free'); assert.ok(g.volume < all && g.volume > 0.6 * all, `${g.volume} of ${all}`); assert.ok(Math.abs(g.at(1, 0).s - at) < 1e-3); const low = g.at(0, 0).y + 0.004, more = g.volume; g.cut({ tip: low }); assert.ok(g.volume < more && g.volume > 0.9 * more); assert.ok(Math.abs(g.at(0, 0).y - low) < 2e-4, `its tip is at ${g.at(0, 0).y}, not ${low}`);
  g.step(0.05, { holds: [{ where: ({ i, j }) => j === 0 && i < 6, u: 0, v: 0, turning: 0 }] }); assert.ok(g.open > 0 && g.open < 1);
});
const createHotGlassFrom = saved => gather().load(saved);

test('held still it only cools, and only once it is stiff; what it does not know stops the run', () => {
  const g = gather({ celsius: 480 }), y = Float64Array.from(g.shape().y), T = g.shape().celsius[0]; g.step(5, { still: true, turning: 3 }); assert.deepEqual(Float64Array.from(g.shape().y), y); assert.ok(g.shape().celsius[0] < T - 5); assert.equal(g.shape().turn[0], 0);
  assert.throws(() => gather().step(1, { still: true }), /still too soft to be held still/); for (const more of [{ tools: [{ side: 'outer', gap: () => [1, 1, 0] }] }, { breath: { flow: 0 } }, { feed: () => 0 }]) assert.throws(() => g.step(1, { still: true, ...more }), /takes no tools, breath or feed/);
  assert.throws(() => gather({ mesh: 3 }), /createHotGlass has no option 'mesh'/); assert.throws(() => gather({ melt: { stiffness: 1 } }), /no option 'stiffness'/); assert.throws(() => g.step(0.1, { wind: 1 }), /no option 'wind'/); assert.throws(() => g.step(0.1, { holds: [{ where: () => false, spin: 1 }] }), /a hold has no option 'spin'/); assert.throws(() => g.step(0.1, { tools: [{ side: 'outer', gap: () => [1, 1, 0], heat: 1 }] }), /a tool has no option 'heat'/);
  assert.throws(() => g.step(0.1, { breath: { rate: 1 } }), /no option 'rate'/); assert.throws(() => g.step(0.1, { air: { speed: 1 } }), /no option 'speed'/); assert.throws(() => g.cut({ at: 1 }), /no option 'at'/); assert.throws(() => { g.end = 'loose'; }, /held or free/); assert.throws(() => createHotGlass({ outer: [[0.01, 0], [0.02, 0], [0.03, 0]], inner: flat(0.03, 0.01) }), /outer is \[\[r, y\]/); assert.throws(() => g.load({ N: 3, M: 2 }), /a piece of 64 by 8 quads, not 3 by 2/);
});

test('a hot lip draws up into a bead, and the marks of its corners stay where the skin still bends', () => {
  // (a quad whose corner lies on a straight stretch of skin is all but folded over: that stopped a fine mesh in the last heat of a real making)
  const R = 0.05, H = 0.08, wall = 0.005, up = n => Array.from({ length: n }, (_, i) => (i + 1) / n), g = createHotGlass({ outer: [[0, 0], ...up(30).map(k => [R * k, 0]), ...up(80).map(k => [R, H * k])], inner: [[0, wall], ...up(30).map(k => [(R - wall) * k, wall]), ...up(80).map(k => [R - wall, wall + (H - wall) * k])], celsius: ({ y }) => 700 + 200 * Math.min(Math.max((y - 0.02) / 0.05, 0), 1), along: 110, across: 10 }); g.end = 'free';
  const V = g.volume, bends = () => { const s = g.shape(), J = s.M + 1, c = s.N * J, turn = (a, b, d) => { const p = s.r[b] - s.r[a], q = s.y[b] - s.y[a], u = s.r[d] - s.r[b], v = s.y[d] - s.y[b]; return Math.atan2(p * v - q * u, p * u + q * v); }; return [turn(c - J, c, c + 1), -turn(c - 1, c + s.M, c + s.M - 1)]; }; let least = Infinity;
  for (let k = 0; k < 320; k++) { g.step(0.05, { holds: [{ where: ({ y }) => y < 1e-4, u: 0, v: 0 }], air: { celsius: 1230, blows: 40 } }); if (k > 120) least = Math.min(least, ...bends()); }
  const s = g.shape(), J = s.M + 1, thick = Array.from({ length: 30 }, (_, i) => { const a = (s.N - i) * J; return Math.hypot(s.r[a] - s.r[a + s.M], s.y[a] - s.y[a + s.M]); }); assert.ok(Math.max(...thick) > 1.3 * wall, `a bead of ${Math.max(...thick)} m`); assert.ok(least > 0.08, `its corners bend by ${least.toFixed(3)} at the least`); near(g.volume, V, 1e-4, 'glass');
});
test('a thick lip that bends round before its corners\' marks: they draw in until no quad there is squeezed, and stay in', () => {
  // (the rim of a bowl as a tool had pushed it open, on a mesh of 256 x 20, mm: beyond the bend the line that ends the mesh ran on along the inner skin. The last quad there was a sliver, was laid just so every time, and folded in the next heat)
  const END = [[53.023, -3.285], [52.877, -3.097], [52.704, -2.933], [52.518, -2.786], [52.320, -2.654], [52.112, -2.538], [51.896, -2.439], [51.673, -2.357], [51.444, -2.291], [51.212, -2.240], [50.977, -2.205], [50.740, -2.183], [50.503, -2.176], [50.265, -2.183], [50.029, -2.205], [49.795, -2.246], [49.566, -2.309], [49.349, -2.402], [49.142, -2.520], [49.000, -2.709], [48.998, -2.945]];
  const OUT = [[54.2, -60], [54.109, -6.790], [54.034, -6.048], [53.920, -5.311], [53.734, -4.588], [53.444, -3.901], END[0]], IN = [[48.96, -54.8], [48.950, -6.691], [48.938, -5.947], [48.930, -5.200], [48.927, -4.448], [48.940, -3.697], END.at(-1)], metres = P => P.map(p => p.map(v => v / 1000));
  const N = 160, M = 20, J = M + 1, floor = ([r, y]) => Array.from({ length: 20 }, (_, i) => [r * i / 20, y]), g = createHotGlass({ outer: metres([...floor(OUT[0]), ...OUT]), inner: metres([...floor(IN[0]), ...IN]), celsius: 912, along: N, across: M }), kept = g.save(); kept.end = 'free'; metres(END).forEach(([r, y], j) => { kept.r[N * J + j] = r; kept.y[N * J + j] = y; }); g.load(kept);
  const q = 1 / Math.sqrt(3), open = j => { const { r, y } = g.shape(), a = (N - 1) * J + j, id = [a, a + J, a + J + 1, a + 1], d = []; for (const e of [-q, q]) for (const x of [-q, q]) { const along = f => ((f[id[1]] - f[id[0]]) * (1 - e) + (f[id[2]] - f[id[3]]) * (1 + e)) / 4, over = f => ((f[id[3]] - f[id[0]]) * (1 - x) + (f[id[2]] - f[id[1]]) * (1 + x)) / 4; d.push(along(r) * over(y) - along(y) * over(r)); } return 4 * Math.min(...d) / d.reduce((a, b) => a + b, 0); };
  g.refresh(); assert.ok(open(M - 1) < 0.2, `it begins squeezed: ${open(M - 1)}`); g.refresh(); for (let k = 0; k < 8; k++) { assert.ok(open(0) > 0.45 && open(M - 1) > 0.45, `laid afresh ${k + 2} times: ${open(0).toFixed(2)}, ${open(M - 1).toFixed(2)}`); g.refresh(); }
});
