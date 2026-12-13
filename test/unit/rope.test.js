// rope: fixed lines in the weather (src/solvers/rope.js on the cables solver) against known answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRope, catenary, workingLimit, rimeDensity, groundFromHeights, ROPE_MODELS } from '../../src/solvers/rope.js';
import { createCables } from '../../src/solvers/cables.js';

const settle = (r, seconds, env = {}) => { for (let k = 0; k < seconds * 60; k++) r.step(1 / 60, env); return r; };

test('a span sags as a catenary and pulls on its anchors with the catenary\'s tension (elastic stretch included)', () => {
  const span = 30, slack = 0.05, m = ROPE_MODELS['static-10.5'];
  const r = settle(createRope({ lines: [{ points: [[-15, 10, 0], [15, 10, 0]], model: 'static-10.5', slack }], segment: 0.25, damping: 1.5 }), 20);
  // the elastic catenary: the rope stretches by its mean tension over EA, then hangs as an inextensible one of that length
  let L = span * (1 + slack), c = catenary(span, L);
  for (let it = 0; it < 5; it++) { const T = m.mass * 9.81 * c.a * Math.cosh(span / (4 * c.a)); c = catenary(span, span * (1 + slack) * (1 + T / m.ea)); }
  const rep = r.report()[0];
  assert.ok(Math.abs(rep.maxSag - c.sag) < 0.02 * c.sag, `sag ${rep.maxSag} against ${c.sag.toFixed(4)}`);
  const Tsup = m.mass * 9.81 * c.a * Math.cosh(span / (2 * c.a)), T = Math.max(...r.tension(0));
  assert.ok(Math.abs(T - Tsup) < 0.03 * Tsup, `support tension ${T.toFixed(2)} N against ${Tsup.toFixed(2)}`);
});

test('wind across a hanging rope: it leans to where drag across it balances its weight (cross-flow principle)', () => {
  const V = 10, m = ROPE_MODELS['static-10.5'];
  const r = settle(createRope({ lines: [{ points: [[0, 2, 0], [0, 0, 0]], ends: 'first', model: 'static-10.5' }], segment: 0.05, damping: 1 }), 20, { wind: [V, 0, 0] });
  // straight at theta from the vertical with m g sin(theta) = 1/2 rho cn d V^2 cos^2(theta)
  const k = 0.5 * 1.25 * 1.2 * m.diameter * V * V / (m.mass * 9.81), th = Math.asin((-1 + Math.sqrt(1 + 4 * k * k)) / (2 * k)) * 180 / Math.PI;
  const P = r.positions, n = r.nodes, mid = Math.floor(n / 2);
  const lean = Math.atan2(P[(mid + 1) * 3] - P[mid * 3], P[mid * 3 + 1] - P[(mid + 1) * 3 + 1]) * 180 / Math.PI;
  assert.ok(Math.abs(lean - th) < 0.3, `lean ${lean.toFixed(3)} against ${th.toFixed(3)} degrees`);
});

test('snow on the line adds its weight: the tension grows with the load per metre; it is shed in strong wind', () => {
  const line = () => createRope({ lines: [{ points: [[-12, 10, 0], [12, 10, 0]], model: 'static-10.5', slack: 0.04 }], segment: 0.4, damping: 1.5 });
  const bare = settle(line(), 12), snowy = settle(line(), 12, { snowfall: 3, temperature: -1, timeScale: 3600 * 6 / 12 });
  const q = snowy.snowMass.reduce((a, v) => a + v, 0) / snowy.nodes;
  assert.ok(q > 0.02, `wet snow sticks: ${q.toFixed(3)} kg/m`);
  const ratio = Math.max(...snowy.tension(0)) / Math.max(...bare.tension(0)), want = (0.071 + q) / 0.071;
  assert.ok(Math.abs(ratio - want) < 0.12 * want, `tension x${ratio.toFixed(2)} for weight x${want.toFixed(2)}`);
  const windy = settle(line(), 12, { snowfall: 3, temperature: -1, wind: [20, 0, 0], timeScale: 3600 * 6 / 12 });
  assert.ok(windy.snowMass.reduce((a, v) => a + v, 0) / windy.nodes < q * 0.2, 'a gale strips it');
});

test('rime grows into the wind at Makkonen\'s rate, thickening and weighting the line', () => {
  const V = 12, lwc = 0.3, hours = 2;
  const r = settle(createRope({ lines: [{ points: [[0, 5, -10], [0, 5, 10]], model: 'static-10.5', slack: 0.02 }], segment: 0.5, damping: 1 }), 10, { wind: [V, 0, 0], lwc, temperature: -6, timeScale: hours * 3600 / 10 });
  const mid = Math.floor(r.nodes / 2), dir = [...r.rimeDir.slice(mid * 3, mid * 3 + 3)];
  assert.ok(dir[0] < -0.99, `the vane points upwind (${dir.map(v => v.toFixed(3))})`);
  // E w V t / rho for a vane as wide as the rope (it widens a little as it grows: within 15 %)
  const want = 0.6 * lwc / 1000 * V * hours * 3600 / rimeDensity(V, -6), got = r.state[mid * 4];
  assert.ok(got > want * 0.97 && got < want * 1.15, `rime ${(got * 100).toFixed(2)} cm against ${(want * 100).toFixed(2)}`);
  // the wind's side only: a second wind the other way grows a vane that way, and the rope's own direction stays clear
  const along = settle(createRope({ lines: [{ points: [[-10, 5, 0], [10, 5, 0]], model: 'static-10.5', slack: 0.02 }], segment: 0.5 }), 5, { wind: [V, 0, 0], lwc, temperature: -6, timeScale: 3600 });
  assert.ok(along.state[Math.floor(along.nodes / 2) * 4] < got * 0.2, 'wind along the rope builds little rime');
  assert.ok(rimeDensity(4, -20) < rimeDensity(20, -2), 'soft rime in light air and hard cold, hard rime in a gale near freezing');
});

test('the worst wind: a rimed fixed line in a blizzard flaps but stays within its working limit', () => {
  const r = createRope({ lines: [{ points: [[0, 5, -15], [0, 5, 15]], model: 'static-10.5', slack: 0.03 }], segment: 0.5, damping: 0.2 });
  const pos = [];
  for (let k = 0; k < 60 * 15; k++) { r.step(1 / 60, { wind: [35, 0, 0], gust: 0.45, lwc: 0.4, snowfall: 4, temperature: -12, timeScale: 6 * 3600 / 15 }); if (k > 600) pos.push(r.positions[Math.floor(r.nodes / 2) * 3]); }
  const rep = r.report()[0];
  assert.ok(rep.rime > 0.02, `rimed: ${rep.rime}`);
  assert.ok(rep.peakTension < workingLimit('static-10.5'), `peak ${rep.peakTension} N against ${workingLimit('static-10.5')} N`);
  const swing = Math.max(...pos) - Math.min(...pos);
  assert.ok(swing > 0.3, `flapping: the middle moves ${swing.toFixed(2)} m in the gusts`);
});

test('calm air: a line comes to rest and then sleeps (no work, nothing to upload)', () => {
  const r = createRope({ lines: [{ points: [[-10, 5, 0], [10, 5, 0]], model: 'static-10.5', slack: 0.03 }], segment: 0.5, damping: 2 });
  let moved = 0;
  for (let k = 0; k < 60 * 20; k++) if (r.step(1 / 60, {})) moved = k;
  assert.ok(r.asleep(0), 'asleep');
  assert.ok(moved < 60 * 20 - 30, 'no steps once still');
  assert.ok(r.step(1 / 60, { wind: [8, 0, 0] }), 'woken by wind');
});

test('burial: under a drift\'s surface the line is held in the snow and marked; scoured clear it moves again', () => {
  const nx = 61, nz = 21, height = new Float32Array(nx * nz), snow = new Float32Array(nx * nz);
  const ground = { nx, nz, dx: 1, origin: [-30, -10], height, snow };
  // a drift 1.5 m deep over the middle third of a line hung 1 m off the ground
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) snow[j * nx + i] = Math.abs(i - 30) < 10 ? 1.5 : 0;
  const G = groundFromHeights(ground);
  const r = createRope({ lines: [{ points: [[-25, 1, 0], [25, 1, 0]], model: 'static-10.5', slack: 0.01 }], segment: 0.5, ground: G, damping: 1 });
  settle(r, 3, { snowSurface: G.snowSurface });
  const P = r.positions, buried = [];
  for (let i = 0; i < r.nodes; i++) if (r.state[i * 4 + 2] > 0.5) buried.push(P[i * 3]);
  assert.ok(buried.length > 20 && buried.every(x => Math.abs(x) < 10.5), `buried in the drift only (${buried.length} nodes)`);
  // the wind scours the drift away: the line comes out
  snow.fill(0);
  settle(r, 3, { snowSurface: groundFromHeights(ground).snowSurface });
  assert.equal(r.report()[0].buried, 0);
});

test('a line lies on the slope it crosses: kept above the ground', () => {
  const nx = 41, nz = 41, height = new Float32Array(nx * nz);
  // a convex roll in the middle: the chord between the anchors passes through it
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) height[j * nx + i] = 2 * Math.exp(-((i - 20) ** 2) / 40);
  const G = groundFromHeights({ nx, nz, dx: 1, origin: [-20, -20], height });
  const r = settle(createRope({ lines: [{ points: [[-15, 0.05, 0], [15, 0.05, 0]], model: 'static-10.5', slack: 0.05 }], segment: 0.25, ground: G, damping: 1 }), 6);
  let lowest = Infinity;
  for (let i = 0; i < r.nodes; i++) lowest = Math.min(lowest, G.distance(r.positions[i * 3], r.positions[i * 3 + 1], r.positions[i * 3 + 2]));
  assert.ok(lowest > -0.01, `never inside the ground (${lowest.toFixed(4)} m)`);
});

test('cables: per-link compliance is a rope\'s EA (tension = EA x strain); the old options are unchanged', () => {
  // a 1 m link holding 10 kg: stretch m g / EA
  const EA = 20000, sim = createCables({ P: new Float32Array([0, 1, 0, 0, 0, 0]), invMass: new Float32Array([0, 0.1]), links: new Int32Array([0, 1]), rest: new Float32Array([1]), complianceLink: new Float32Array([1 / EA]), damping: 5 });
  for (let k = 0; k < 600; k++) sim.step(1 / 60, 20);
  const stretch = 1 - sim.P[4] - 1;
  assert.ok(Math.abs(stretch - 10 * 9.81 / EA) < 2e-5, `stretch ${stretch} against ${10 * 9.81 / EA}`);
  assert.ok(Math.abs(sim.tension()[0] - 98.1) < 0.5, `tension ${sim.tension()[0]}`);
});
