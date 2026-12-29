// The light inside a piece of hot glass (daedala/solvers/glasslight), and how white canes look in it (daedala/nodes/glass), each check with an answer known beforehand.
// - known by reckoning: a closed piece that lets no light through and has one heat all over is a furnace, its wall and its hollow as bright as a black body; and half a ball, open, whose wall shows every place in it one half of its view.
// - counted: light paths followed one by one through a hollow ball with a hot end and a cold one, a coat in its skin and white canes: what falls on a face in the wall, what falls on the inner skin,
//   and what the canes and the glass beside them show from outside. The counting shares nothing with the solver or with the drawing but the glass: its numbers are for a grey glass, so that one wavelength says it all.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu, closeGpu } from '../../src/index.js';
import { createGlassLight } from '../../src/solvers/glasslight.js';
import { blackbody, createGlassOptics } from '../../src/solvers/glassoptics.js';
import { createPieceField } from '../../src/solvers/piecefield.js';
import { createGlass } from '../../src/nodes/glass.js';
import * as TSL from 'three/tsl';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

const TAU = Math.PI * 2, IOR = 1.52, close = (a, b, by, what) => assert.ok(Math.abs(a / b - 1) < by, `${what}: ${a.toFixed(1)} for ${b.toFixed(1)}, ${((a / b - 1) * 100).toFixed(1)} % off`);
// a hollow ball (or as much of one as `far` says, from the bottom up), its wall T, with a heat for every place: ({ s, w }) => celsius
const ball = ({ R = 0.05, T = 0.008, far = Math.PI, heat, N = 96, M = 10 }) => { const J = M + 1, z = { N, M }; for (const k of ['r', 'y', 's', 'w', 'turn', 'celsius']) z[k] = new Float64Array((N + 1) * J); for (let i = 0; i <= N; i++) for (let j = 0; j <= M; j++) { const n = i * J + j, a = far * i / N, q = R - T * j / M; z.r[n] = i && (i < N || far < 3.14) ? q * Math.sin(a) : 0; z.y[n] = -q * Math.cos(a); z.s[n] = (R - T / 2) * a; z.w[n] = j / M; z.celsius[n] = heat({ s: z.s[n], w: z.w[n] }); } return z; };
const grey = a => ({ doc: 'takes in as much of every colour', absorb: () => a }), CLEAR = grey(7.4), BLUE = grey(4000), BLACK = grey(1e7);

test('what it does not know stops the run and is named', () => {
  assert.throws(() => createGlassLight({ colour: 'cobalt' }), /colour/); assert.throws(() => createGlassLight({ canes: { count: 18 } }), /rods/); assert.throws(() => createGlassLight({ canes: { count: 18, whiteness: 7500, rods: [{ width: 0.1, thick: 0.1, wide: 1 }] } }), /wide/);
  const light = createGlassLight(), z = ball({ heat: () => 900 }); assert.throws(() => light.of(z, { cover: 1 }), /cover/); assert.throws(() => light.of({ N: 4, M: 2 }), /shape/); assert.throws(() => light.of(), /shape/);
});

test('white canes that were pushed together: twice as many times their share is as good as twice as wide, and three times as much white in the way as three times as milky', () => {
  const z = ball({ heat: ({ s }) => 700 + 3000 * s }), wide = (width, whiteness = 7500) => createGlassLight({ glass: CLEAR, coat: BLUE, canes: { count: 18, whiteness, rods: [{ width, depth: 0.05, thick: 0.165 }, { width: width / 3, depth: 0.05, thick: 0.09, missing: 0.3 }] } }), coated = () => 1e-4, at = [0.005, 0.03, 0.07, 0.12];
  const same = (a, b, what) => { for (const s of at) for (const e of [0, 1]) { close(a.wall(s)[e], b.wall(s)[e], 1e-9, `${what}, the wall at ${s} m`); close(a.hollow(s)[e], b.hollow(s)[e], 1e-9, `${what}, the hollow at ${s} m`); } };
  same(wide(0.15).of(z, { coated, white: () => 2 }), wide(0.30).of(z, { coated }), 'twice their share'); same(wide(0.15).of(z, { coated, deeper: () => 3 }), wide(0.15, 22500).of(z, { coated }), 'three times as deep'); assert.ok(Math.abs(wide(0.15).of(z, { coated }).wall(0.07)[0] / wide(0.30).of(z, { coated }).wall(0.07)[0] - 1) > 0.02, 'and it matters');
});

test('white canes that lie shallower than they are told are ones that are told so shallow', () => {
  const z = ball({ heat: ({ s }) => 700 + 3000 * s }), of = (k, more) => createGlassLight({ glass: CLEAR, coat: BLUE, canes: { count: 18, whiteness: 7500, rods: [{ width: 0.15, depth: 0.05 * k, thick: 0.165 * k }, { width: 0.05, depth: 0.05 * k, thick: 0.09 * k, lens: 3 }] } }).of(z, { coated: () => 1e-4, ...more }), a = of(1, { shallower: () => 0.3 }), b = of(0.3), c = of(1);
  for (const s of [0.005, 0.03, 0.07, 0.12]) { close(a.wall(s)[0], b.wall(s)[0], 1e-9, `the wall at ${s} m`); close(a.hollow(s)[0], b.hollow(s)[0], 1e-9, `the hollow at ${s} m`); } assert.ok(Math.abs(c.wall(0.07)[0] / b.wall(0.07)[0] - 1) > 0.02, 'and it matters');
});

test('white canes that are thinner toward their sides: as good as ones that are as white all across, and by so much less milky', () => {
  // (the depth of an ellipse to the power of 1 + lens, its mean over that of the depth itself: 8 / 3 pi for 1, 32 / 15 pi for 3)
  const z = ball({ heat: ({ s }) => 700 + 3000 * s }), with_ = (lens, whiteness) => createGlassLight({ glass: CLEAR, coat: BLUE, canes: { count: 18, whiteness, rods: [{ width: 0.15, depth: 0.05, thick: 0.165, lens }, { width: 0.05, depth: 0.05, thick: 0.09, lens }] } }).of(z, { coated: () => 1e-4 });
  for (const [lens, share] of [[1, 8 / 3 / Math.PI], [3, 32 / 15 / Math.PI], [0.5, 0.5 + 4 / 3 / Math.PI]]) { const a = with_(lens, 7500), b = with_(0, 7500 * share); for (const s of [0.005, 0.03, 0.07, 0.12]) { close(a.wall(s)[0], b.wall(s)[0], 1e-6, `lens ${lens}, the wall at ${s} m`); close(a.hollow(s)[0], b.hollow(s)[0], 1e-6, `lens ${lens}, the hollow at ${s} m`); } }
  for (const lens of [-1, 5]) assert.throws(() => with_(lens, 7500), /`lens` is 0 to 4/);
});

test('a closed piece that lets nothing through, of one heat, is a furnace: its wall and its hollow are as bright as a black body, white canes or none', () => {
  for (const [name, canes] of [['bare', null], ['with canes', { count: 18, rods: [{ width: 0.145, depth: 0.05, thick: 0.165 }, { width: 0.05, depth: 0.05, thick: 0.09, missing: 0.3 }], whiteness: 7500 }]]) for (const celsius of [800, 1000]) {
    const L = createGlassLight({ glass: CLEAR, coat: BLACK, canes }).of(ball({ heat: () => celsius }), { coated: () => 1e-4 }), all = blackbody(celsius);
    for (const s of [0.005, 0.03, 0.07, 0.12, 0.14]) for (const e of [0, 1]) { close(L.wall(s)[e], all[e], 0.005, `${name}, ${celsius} C, the wall at ${s * 100} cm`); close(L.hollow(s)[e], all[e], 0.005, `${name}, ${celsius} C, the hollow at ${s * 100} cm`); }
  }
});

test('the light in an open bowl: of half a ball every place sees the wall by one half and the mouth by the other', () => {
  // (any two places in a ball see one another alike, so half of it fills one half of the view from each. What falls on the skin, H, is half of what the wall shows: its own light, but for the F that the skin keeps back, and F of what falls on it: H = ((1 - F) B + F H) / 2)
  const L = createGlassLight({ glass: CLEAR, coat: BLACK }).of(ball({ far: Math.PI / 2, T: 0.002, heat: () => 900 }), { coated: () => 1e-4 }); let F = 0; for (let i = 0; i < 1000; i++) { const c = (i + 0.5) / 1000; F += 2 * c * mirrored(c, 1 / IOR) / 1000; }
  const want = blackbody(900)[0] * (1 - F) / 2 / (1 - F / 2); for (const s of [0.004, 0.02, 0.04, 0.06, 0.072]) { if (process.env.SHOW) console.log(`half a ball, ${s * 100} cm up: ${L.hollow(s)[0].toFixed(1)} for ${want.toFixed(1)}`); close(L.hollow(s)[0], want, 0.04, `${s * 100} cm up`); }
});

// ---- light paths, one by one
// the share that a skin mirrors, for the cosine on the side that the light comes from and n1 / n2
function mirrored(c, k) { const s2 = k * k * (1 - c * c); if (s2 >= 1) return 1; const t = Math.sqrt(1 - s2), a = (k * c - t) / (k * c + t), b = (c - k * t) / (c + k * t); return (a * a + b * b) / 2; }
const PIECE = { R: 0.05, T: 0.008, S: 7500, count: 18, rods: [{ at: 0, width: 0.145, depth: 0.04, thick: 0.165, lens: 1 }, { at: 0.44, width: 0.05, depth: 0.04, thick: 0.092, lens: 1 }], to: 0.017,
  // hot at the bottom and cold at the top, its skin the colder; the coat five times as strong at the top; the canes keep a third of their white from 880 C on, and all of it below 780
  heat: ({ s, w }) => 1010 - 210 * Math.sin(Math.min(s / 0.046, Math.PI) / 2) ** 2 - 130 * Math.exp(-w / 0.15), blue: s => 0.15 + 0.60 * Math.sin(Math.min(s / 0.046, Math.PI) / 2) ** 4, keeps: c => { const t = Math.min(Math.max((c - 780) / 100, 0), 1); return 0.3 ** (t * t * (3 - 2 * t)); } };
// from: where a path sets out, { at: the angle up from the bottom, turn: in repeats of the canes, where: 'outside' (straight in through the skin), 'hollow' (from the inner skin into the hollow, by the cosine) or 'wall' (at a depth within the canes', by the
// cosine, the ways that the skins throw back, half of them upward) } -> the light that comes along it, on the mean of N paths
function counted({ R, T, S, count, rods, to, heat, blue, keeps }, { at, turn = null, where }, N, seed = 1) {
  let q = seed * 7919 + 13; const rnd = () => { q = (q + 0x6D2B79F5) | 0; let t = Math.imul(q ^ (q >>> 15), 1 | q); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const every = TAU / count, Ri = R - T, sOf = (x, y, z) => (R - T / 2) * Math.acos(Math.min(Math.max(-y / Math.hypot(x, y, z), -1), 1)), B = Float64Array.from({ length: 1101 }, (_, c) => blackbody(c)[0]), glows = c => B[Math.min(Math.max(Math.round(c), 0), 1100)];
  const whiteAt = (x, z, w) => { if (w > 0.14) return 0; let most = 0; const f = Math.atan2(z, x) / every; for (const o of rods) { let a = f - o.at; a = (a - Math.round(a)) / (o.width / 2); const b = (w - o.depth) / (o.thick / 2); if (a * a + b * b < 1) most = Math.max(most, Math.sqrt(1 - a * a) * o.lens + 1 - o.lens); } return most; };
  const reach = (p, d, ρ, far) => { const b = p[0] * d[0] + p[1] * d[1] + p[2] * d[2], c = p[0] ** 2 + p[1] ** 2 + p[2] ** 2 - ρ * ρ, D = b * b - c; if (D < 0) return Infinity; const t = -b + (far ? 1 : -1) * Math.sqrt(D); return t > 1e-9 ? t : Infinity; };
  const about = (n, c, f) => { const a = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], u = [a[1] * n[2] - a[2] * n[1], a[2] * n[0] - a[0] * n[2], a[0] * n[1] - a[1] * n[0]], l = Math.hypot(...u), v = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]], s = Math.sqrt(Math.max(1 - c * c, 0)); return [0, 1, 2].map(i => n[i] * c + (u[i] * Math.cos(f) + v[i] * Math.sin(f)) / l * s); };
  // over the hollow, from a place on its wall along d, thrown back there or into the glass: the place and the way it goes on, there
  const over = (p, d) => { for (;;) { const t = -2 * (p[0] * d[0] + p[1] * d[1] + p[2] * d[2]); p = p.map((v, i) => v + d[i] * t); const n = p.map(v => v / Ri), c = d[0] * n[0] + d[1] * n[1] + d[2] * n[2]; if (rnd() < mirrored(c, 1 / IOR)) { d = d.map((v, i) => v - 2 * c * n[i]); continue; } const ct = Math.sqrt(1 - (1 - c * c) / IOR ** 2); return [p, d.map((v, i) => v / IOR + (ct - c / IOR) * n[i])]; } };
  let sum = 0; for (let k = 0; k < N; k++) {
    const f0 = (turn ?? rnd() * count) * every, n0 = [Math.sin(at) * Math.cos(f0), -Math.cos(at), Math.sin(at) * Math.sin(f0)]; let p, d, thr = 1;
    if (where === 'outside') { p = n0.map(v => v * R * (1 - 1e-9)); d = n0.map(v => -v); } else if (where === 'hollow') [p, d] = over(n0.map(v => v * Ri), about(n0.map(v => -v), Math.sqrt(rnd()), TAU * rnd())); else { const w = 0.10; if (whiteAt(n0[0], n0[2], w)) { k--; continue; } p = n0.map(v => v * (R - w * T)); d = about(n0, Math.sqrt(rnd() * (1 - 1 / IOR ** 2)) * (rnd() < 0.5 ? 1 : -1), TAU * rnd()); }
    for (let i = 0; i < 40000 && thr > 2e-3; i++) {
      const l = Math.hypot(...p), w = (R - l) / T, near = w < 0.142, white = near ? whiteAt(p[0], p[2], w) : 0, s = sOf(...p), c = heat({ s, w }); let go = near ? 4e-5 : 1e-3, skin = 0, hit = false;
      if (white) { const x = -Math.log(1 - rnd()) * 0.75 / (S * keeps(c)); if (x < go) { go = x; hit = rnd() < white; } }
      if (!near) go = Math.min(go, reach(p, d, R - 0.1419 * T, true)); { const o = reach(p, d, R, true), n = reach(p, d, Ri, false); if (o <= go) { go = o; skin = 1; hit = false; } if (n <= go) { go = n; skin = -1; hit = false; } }
      p = p.map((v, j) => v + d[j] * go); if (!white) { const t = Math.exp(-(w < to ? 4000 * blue(s) : 7.4) * go); sum += thr * (1 - t) * glows(c); thr *= t; }
      if (hit) { d = about([0, 1, 0], 2 * rnd() - 1, TAU * rnd()); continue; }
      if (skin) { const ρ = skin > 0 ? R : Ri, m = p.map(v => v / Math.hypot(...p)), n = m.map(v => v * skin), co = d[0] * n[0] + d[1] * n[1] + d[2] * n[2]; p = m.map(v => v * (ρ - skin * 1e-9)); if (rnd() < mirrored(co, IOR)) { d = d.map((v, j) => v - 2 * co * n[j]); continue; } if (skin > 0) break; const ct = Math.sqrt(1 - IOR ** 2 * (1 - co * co)); [p, d] = over(m.map(v => v * Ri), d.map((v, j) => v * IOR + (ct - IOR * co) * n[j])); }
    } }
  return sum / N;
}
const solved = () => createGlassLight({ glass: CLEAR, coat: BLUE, canes: { count: PIECE.count, rods: PIECE.rods, whiteness: PIECE.S, keeps: PIECE.keeps } }).of(ball({ ...PIECE }), { coated: s => PIECE.to * PIECE.T * PIECE.blue(s) }), UP = [40, 70, 100, 130], sAt = a => (PIECE.R - PIECE.T / 2) * a * Math.PI / 180;

test('the light that runs in a hot wall and the light in its hollow, against light paths counted one by one: a ball with a hot end and a cold one, a coat and white canes', () => {
  const L = solved(), off = []; for (const a of UP) { const wall = counted(PIECE, { at: a * Math.PI / 180, where: 'wall' }, 2500), hollow = counted(PIECE, { at: a * Math.PI / 180, where: 'hollow' }, 1200), w = L.wall(sAt(a))[0], h = L.hollow(sAt(a))[0], own = blackbody(PIECE.heat({ s: sAt(a), w: 0.5 }))[0]; off.push(w / wall - 1);
    if (process.env.SHOW) console.log(`${a} degrees up: in the wall ${w.toFixed(0)}, counted ${wall.toFixed(0)}; in the hollow ${h.toFixed(0)}, counted ${hollow.toFixed(0)}; a black body as hot as the middle of the wall there ${own.toFixed(0)}`); close(w, wall, 0.30, `in the wall, ${a} degrees up`); close(h, hollow, 0.25, `in the hollow, ${a} degrees up`); }
});

// the same ball drawn, looked at square on from outside: what a broad cane shows along its middle, a thread, and the glass between them; `lit`: what the node is told of the light inside
async function drawn({ hot = true, lit }) {
  const { renderer, THREE } = gpu, { vec3, float, clamp, max, abs, dot, pow, select, smoothstep } = TSL, half = THREE.DataUtils.fromHalfFloat, z = ball({ ...PIECE }), field = createPieceField(renderer, { along: z.N, across: z.M, res: [768, 768] }).set(z).bake(), optics = createGlassOptics(THREE, TSL, [CLEAR, BLUE]);
  const table = (f, n = 24) => { const step = sAt(180) / n, v = Array.from({ length: n + 1 }, (_, i) => f(i * step)); return s => v.reduce((q, c, i) => q.add(vec3(...c).mul(max(float(1).sub(abs(float(s).div(step).sub(i))), 0))), vec3(0)); }, wall = lit && table(lit.wall), hollow = lit && table(lit.hollow), rising = table(s => [PIECE.blue(s), 0, 0], 40);
  const g = createGlass({ field, optics, body: CLEAR, ior: IOR, samples: 1, bounces: 16, surroundings: () => vec3(0), light: ({ point, normal, s }) => (lit ? select(dot(point, normal).lessThan(0), hollow(s), vec3(0)) : vec3(0)), ...(lit && { inside: ({ s }) => wall(s) }),
    coats: [{ glass: BLUE, from: 0, to: PIECE.to, vary: ({ s }) => rising(s).x }], canes: { count: PIECE.count, rods: PIECE.rods, keeps: c => pow(float(0.3), smoothstep(780, 880, c)) } });
  g.U.hot.value = hot ? 1 : 0; g.U.whiteness.value = PIECE.S; g.U.white.value.set(1, 1, 1); g.U.bright.value = 1e6; const scene = new THREE.Scene(); scene.add(g.mesh); const W = 441, H = 5, rt = new THREE.RenderTarget(W, H, { type: THREE.HalfFloatType }), away = 0.4, out = [];
  for (const a of UP) { const t = a * Math.PI / 180, n = [Math.sin(t), -Math.cos(t), 0], wide = 0.55 * TAU * PIECE.R * n[0] / PIECE.count, cam = new THREE.PerspectiveCamera(2 * Math.atan(wide * H / W / away) * 180 / Math.PI, W / H, 0.01, 2); cam.up.set(-n[1], n[0], 0); cam.position.set(...n.map(v => v * (PIECE.R + away))); cam.lookAt(...n.map(v => v * PIECE.R)); cam.updateMatrixWorld();
    renderer.setClearColor(0, 0); renderer.setRenderTarget(rt); renderer.render(scene, cam); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H); renderer.setRenderTarget(null); const at = x => { let q = 0; for (const d of [-1, 0, 1]) q += half(px[4 * (2 * W + Math.round(W / 2 - 0.5 + x / 0.55 * W / 2) + d)]) / 3; return q; };
    out.push({ broad: at(0), thread: at(-0.44), beside: at(-0.22) }); }
  rt.dispose(); g.material.dispose(); optics.dispose(); field.dispose(); return out;
}
gpuTest('white canes in hot glass, against light paths counted one by one: a ball with a hot end and a cold one, seen from outside, the light in it by the solver', async () => {
  const L = solved(), got = await drawn({ lit: L }), alone = await drawn({ lit: null }), F0 = ((IOR - 1) / (IOR + 1)) ** 2;
  for (const [i, a] of UP.entries()) for (const [what, turn, by] of [['broad', 0, 0.30], ['thread', 0.44, 0.30], ['beside', 0.22, 0.15]]) {
    const want = counted(PIECE, { at: a * Math.PI / 180, turn, where: 'outside' }, what === 'beside' ? 600 : 1500) * (1 - F0); if (process.env.SHOW) console.log(`${a} degrees up, ${what}: ${got[i][what].toFixed(1)}, counted ${want.toFixed(1)} (${((got[i][what] / want - 1) * 100).toFixed(0)} %); told nothing of the light inside ${alone[i][what].toFixed(1)} (${((alone[i][what] / want - 1) * 100).toFixed(0)} %)`);
    close(got[i][what], want, by, `${a} degrees up, ${what}`);
  }
});
