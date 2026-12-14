// cloth: a banner hangs straight without stretching; the wind blows it downwind; rain fills a tarp tied at its corners until
// a weak tie gives and the water pours out; dropped on the ground it lies on it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { createCloth } from '../../src/solvers/cloth.js';
import { tempDir } from './helpers.js';

const run = build => cook(graph('t', build), { cacheDir: tempDir() });
// a sheet of nx x ny points: upright in xy (a banner, its top row pinned) or flat in xz (a tarp)
const sheet = (g, name, { w = 1, h = 2, nx = 9, ny = 17, flat = false, y = 3 } = {}) => g.generate(name, { params: { w, h, nx, ny, flat, y }, code: ({ params: { w, h, nx, ny, flat, y } }) => {
  const P = [], pin = [], polys = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const u = i / (nx - 1) * w - w / 2, v = j / (ny - 1) * h; if (flat) P.push(u, y, v - h / 2); else P.push(u, y - v, 0); pin.push(!flat && j === 0 ? 1 : 0); }
  for (let j = 0; j + 1 < ny; j++) for (let i = 0; i + 1 < nx; i++) { const a = j * nx + i; polys.push([a, a + 1, a + nx + 1, a + nx]); }
  return { P, polys, attribs: { pin } };
} });

test('a banner pinned along its top hangs straight down, unstretched', async () => {
  const b = (await run(g => g.cloth('hang', sheet(g, 'banner'), { seconds: 3, damping: 2 }))).values.get('hang');
  const P = b.P; let ymin = Infinity, xmax = 0; for (let i = 0; i < b.pointCount; i++) { ymin = Math.min(ymin, P[i * 3 + 1]); xmax = Math.max(xmax, Math.abs(P[i * 3 + 2])); }
  assert.ok(Math.abs(ymin - 1) < 0.03, `bottom at ${ymin}`);
  assert.ok(xmax < 0.02, `swings out ${xmax}`);
  assert.ok(b.detail.cloth.stretch < 0.02, `stretch ${b.detail.cloth.stretch}`);
});

test('the wind blows a hanging banner downwind', async () => {
  const b = (await run(g => g.cloth('blown', sheet(g, 'banner'), { seconds: 3, wind: [0, 0, 6], damping: 1 }))).values.get('blown');
  let z = 0; for (let i = 0; i < b.pointCount; i++) z += b.P[i * 3 + 2];
  assert.ok(z / b.pointCount > 0.25, `mean downwind ${z / b.pointCount}`);
});

test('rain fills a tarp tied at its corners; a weak tie gives and the water pours out', async () => {
  const tarp = g => sheet(g, 'tarp', { w: 2, h: 2, nx: 13, ny: 13, flat: true });
  const corners = [[-1, 3, -1], [1, 3, -1], [-1, 3, 1], [1, 3, 1]];
  const ties = strength => corners.map((c, k) => ({ at: c, anchor: [c[0], 3.1, c[2]], length: 0.1, strength: k === 3 ? strength : 0 }));
  const holds = (await run(g => g.cloth('holds', tarp(g), { seconds: 20, rain: 540, damping: 1.5, ties: ties(0) }))).values.get('holds');
  assert.equal(holds.detail.cloth.broken, 0);
  assert.ok(holds.detail.cloth.water > 8, `water ${holds.detail.cloth.water}`);
  let mid = Infinity; for (let i = 0; i < holds.pointCount; i++) mid = Math.min(mid, holds.P[i * 3 + 1]);
  assert.ok(mid < 2.7, `sags to ${mid}`);
  const gives = (await run(g => g.cloth('gives', tarp(g), { seconds: 30, rain: 540, damping: 1.5, ties: ties(45) }))).values.get('gives');
  assert.equal(gives.detail.cloth.broken, 1);
  assert.ok(gives.detail.cloth.spilled > gives.detail.cloth.waterMax * 0.8, `spilled ${gives.detail.cloth.spilled} of ${gives.detail.cloth.waterMax}`);
});

test('dropped on the ground it lies on it', async () => {
  const g0 = g => g.heightfield('floor', { size: [6, 6], dx: 0.25, layers: { height: 0.2 } });
  const d = (await run(g => g.cloth('dropped', [sheet(g, 'loose', { w: 1.5, h: 1.5, nx: 9, ny: 9, flat: true, y: 1 }), g0(g)], { seconds: 2, thickness: 0.01 }))).values.get('dropped');
  let ymin = Infinity, ymax = -Infinity; for (let i = 0; i < d.pointCount; i++) { ymin = Math.min(ymin, d.P[i * 3 + 1]); ymax = Math.max(ymax, d.P[i * 3 + 1]); }
  assert.ok(ymin >= 0.2 && ymax < 0.25, `y ${ymin} .. ${ymax}`);
});

test('a sheet dropped on a box drapes over it, never through it', async () => {
  const box = { min: [-0.4, 0, -0.4], max: [0.4, 0.8, 0.4] };
  const d = (await run(g => g.cloth('draped', sheet(g, 'drape', { w: 2, h: 2, nx: 15, ny: 15, flat: true, y: 1.2 }), { seconds: 2.5, obstacles: [box], thickness: 0.01, damping: 1 }))).values.get('draped');
  let inside = 0, top = -Infinity, low = Infinity;
  for (let i = 0; i < d.pointCount; i++) {
    const x = d.P[i * 3], y = d.P[i * 3 + 1], z = d.P[i * 3 + 2];
    if (x > box.min[0] && x < box.max[0] && y > box.min[1] && y < box.max[1] && z > box.min[2] && z < box.max[2]) inside++;
    if (Math.abs(x) < 0.3 && Math.abs(z) < 0.3) top = Math.max(top, y);
    low = Math.min(low, y);
  }
  assert.equal(inside, 0);
  assert.ok(top > 0.8 && top < 0.85, `rests on the box at ${top}`);
  assert.ok(low < 0.5, `hangs down its sides to ${low}`);
});

// the solver on its own: a w x h sheet of nx x ny points hanging in xy from its top row
const hanging = (w, h, nx, ny, y = 2) => {
  const P = [], pinned = [], tris = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { P.push(i / (nx - 1) * w - w / 2, y - j / (ny - 1) * h, 0); pinned.push(j === 0 ? 1 : 0); }
  for (let j = 0; j + 1 < ny; j++) for (let i = 0; i + 1 < nx; i++) { const a = j * nx + i; tris.push(a, a + 1, a + nx + 1, a, a + nx + 1, a + nx); }
  return { P: new Float32Array(P), tris, pinned: new Uint8Array(pinned) };
};
const onPins = c => { const s = [0, 0, 0]; for (let i = 0; i < c.n; i++) if (c.pinned[i]) for (let k = 0; k < 3; k++) s[k] += c.reactions[i * 3 + k]; return s; };
const settle = (c, seconds, wind = null, each = null) => { for (let f = 0; f < 60 * seconds; f++) { each?.(f / 60); c.step(1 / 60, 10, wind, f / 60); } };

test('the pins of a hanging sheet carry its whole weight', () => {
  const c = createCloth({ ...hanging(1, 2, 9, 17), density: 0.3, damping: 2, reactions: true });
  settle(c, 4);
  const [x, y, z] = onPins(c), weight = 1 * 2 * 0.3 * 9.81;
  assert.ok(Math.abs(-y - weight) < weight * 0.01, `pins pulled down by ${-y} N, the sheet weighs ${weight} N`);
  assert.ok(Math.abs(x) < 0.01 && Math.abs(z) < 0.01, `sideways ${x}, ${z}`);
});

test('the wind on a hanging sheet pulls its pins downwind', () => {
  const c = createCloth({ ...hanging(1, 2, 9, 17), density: 0.3, damping: 2, reactions: true });
  settle(c, 4, () => [0, 0, 4]);
  const [x, y, z] = onPins(c);
  assert.ok(z > 1, `downwind ${z} N`);
  assert.ok(Math.abs(x) < z * 0.05, `across the wind ${x} N`);
  assert.ok(y < 0, `still hangs from them (${y} N)`);
});

test('a pinned point moved with setPin takes the sheet with it, unstretched', () => {
  const c = createCloth({ ...hanging(1, 2, 9, 17), density: 0.3, damping: 2 });
  settle(c, 2);
  const corner = (16 * 9 + 4) * 3, before = c.P[corner];
  // the top row slides half a metre along x over a second, then stays
  settle(c, 3, null, t => { for (let i = 0; i < 9; i++) c.setPin(i, [i / 8 - 0.5 + 0.5 * Math.min(t, 1), 2, 0]); });
  assert.ok(Math.abs(c.P[4 * 3] - 0.5) < 1e-9, `the pin is where it was put: ${c.P[4 * 3]}`);
  assert.ok(Math.abs(c.P[corner] - before - 0.5) < 0.01, `the bottom followed to ${c.P[corner]}`);
  assert.ok(c.stretch() < 0.02, `stretch ${c.stretch()}`);
});

// a strip 2 m across, pinned at both ends, 5 % longer than its span: it hangs in a catenary (y = a cosh(x / a), its arc
// 2 a sinh(L / 2a) = 2.1 m), and pre-tension of 6 % pulls it taut
test('a slack strip hangs to the catenary\'s sag; pre-tension pulls it straight', async () => {
  const strip = (g, name) => g.generate(name, { code: () => {
    const N = 41, P = [], pin = [], polys = [], L = 2, len = 2.1;
    // (laid out as a parabola of the right length, sag d: len ~ L + 8 d^2 / (3 L))
    const d = Math.sqrt(3 * L * (len - L) / 8);
    for (const zz of [0, 0.08]) for (let i = 0; i < N; i++) { const x = -L / 2 + L * i / (N - 1); P.push(x, 3 - d * (1 - (2 * x / L) ** 2), zz); pin.push(i === 0 || i === N - 1 ? 1 : 0); }
    for (let i = 0; i + 1 < N; i++) polys.push([i, i + 1, N + i + 1, N + i]);
    return { P, polys, attribs: { pin } };
  } });
  const { values } = await run(g => { const s = strip(g, 'strip'); g.cloth('slack', s, { seconds: 5, damping: 3, substeps: 30 }); g.cloth('taut', s, { seconds: 5, damping: 3, substeps: 30, tension: 0.06 }); });
  const sag = r => { let lo = Infinity; for (let i = 0; i < r.pointCount; i++) lo = Math.min(lo, r.P[i * 3 + 1]); return 3 - lo; };
  // the catenary through the pins with that arc length: solve 2 a sinh(1 / a) = 2.1 for a, its sag a (cosh(1 / a) - 1)
  let lo = 0.1, hi = 100; for (let k = 0; k < 200; k++) { const a = (lo + hi) / 2; if (2 * a * Math.sinh(1 / a) > 2.1) lo = a; else hi = a; }
  const a = (lo + hi) / 2, want = a * (Math.cosh(1 / a) - 1);
  const s0 = sag(values.get('slack')), s1 = sag(values.get('taut'));
  assert.ok(Math.abs(s0 - want) < want * 0.06, `slack: sags ${s0} m, the catenary ${want} m`);
  // (XPBD's edges are as stiff as its steps allow, not rigid: pulled 1.3 % past their rest, the strip sags a few centimetres)
  assert.ok(s1 < want * 0.2, `taut: sags ${s1} m, against ${s0} m slack`);
  assert.ok(values.get('taut').detail.cloth.stretch > 0.03, 'taut: its edges held stretched past their shortened rest');
});
