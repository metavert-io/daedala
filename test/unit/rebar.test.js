// Steel bars in concrete (solvers/bonds.js's steel and slip bonds, rcBeam): a bar pulled out of concrete follows fib Model
// Code 2010's bond-slip law (Table 6.1-1, pull-out, good bond: peak tau_max = 2.5 sqrt(fck) = 13.7 MPa at 1-2 mm of slip,
// then softening to 0.4 tau_max: the law Eligehausen, Popov and Bertero (1983) fitted to their pull-out tests); a bar
// bent past yield (B500B: fy = 500 MPa, EN 10080 / EN 1992-1-1 Annex C) carries at most its plastic moment fy d^3 / 6
// and stays bent; a reinforced concrete beam struck hard sheds concrete from round its bars, which bend and hold.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getRapier } from '../../src/host/physics.js';
import { createRigidWorld } from '../../src/solvers/rigid.js';
import { REBAR, CONCRETE, rcBeam } from '../../src/solvers/bonds.js';

const d = 0.012, r = d / 2;
const oct = len => { const L = []; for (const xs of [-len / 2, len / 2]) for (let q = 0; q < 8; q++) { const th = (q + 0.5) * Math.PI / 4; L.push(xs, r * Math.cos(th), r * Math.sin(th)); } return new Float32Array(L); };

test('a bar pulled out of concrete: the bond-slip law of fib Model Code 2010', async () => {
  const R = await getRapier(), dt = 5e-6, w = createRigidWorld(R, { dt, size: 0.05, gravity: 0 });
  const [k] = w.addKinematic([{ local: oct(0.06), c: [0.03, 0, 0], density: REBAR.density }]);
  // embedded 5 bar diameters (a RILEM pull-out specimen's length), in two halves
  const net = w.addBonds([-0.015, 0.015].map(x => ({ a: -1, b: k, at: [0.03 + x, 0, 0], n: [1, 0, 0], t1: [0, 1, 0], A: d * 0.03, I1: 0, I2: 0, c1: r, c2: r, r, kn: 0, ks: CONCRETE.E / (5 * d), tension: CONCRETE.tension, compression: Infinity, cohesion: Infinity, friction: 0, slip: { ...REBAR.slip, perimeter: Math.PI * d, length: 0.03 }, kind: 'slip' })));
  let peak = 0, sPeak = 0, late = 0;
  for (let s = 0; s < 0.17 / dt; s++) {
    const slip = 0.2 * (s + 1) * dt; w.moveKinematic(k, [0.03 + slip, 0, 0]); w.step();
    const F = net.state(0).force[0] + net.state(1).force[0];   // (what the bar pulls the concrete with, along the pull)
    if (F > peak) { peak = F; sPeak = slip; }
    if (Math.abs(slip - 0.01) < 1e-6) late = F;
  }
  const tau = peak / (Math.PI * d * 0.06), tauMax = 2.5 * Math.sqrt(30) * 1e6;
  assert.ok(Math.abs(tau / tauMax - 1) < 0.05, `peak bond stress ${tau / 1e6} MPa, MC2010 ${tauMax / 1e6}`);
  assert.ok(sPeak > 0.9e-3 && sPeak < 2.1e-3, `at ${sPeak * 1e3} mm of slip`);
  assert.ok(Math.abs(late / peak - 0.4) < 0.05, `friction after softening ${late / peak} of the peak`);
  assert.ok(net.events !== undefined && net.broken >= 1, 'past its embedded length the bar has left the concrete');
  w.free();
});

test('a bar bent past yield carries its plastic moment and stays bent', async () => {
  const R = await getRapier(), dt = 5e-6, w = createRigidWorld(R, { dt, size: 0.05, gravity: 0 }), A = Math.PI * r * r, I = Math.PI * d ** 4 / 64;
  const ks = w.addPieces([0, 1, 2, 3, 4].map(i => ({ local: oct(0.1), c: [0.05 + i * 0.1, 0, 0], density: REBAR.density })));
  const steel = () => ({ yieldForce: REBAR.yield * A, yieldMoment: REBAR.yield * d ** 3 / 6, ultimateStrain: REBAR.strainAtMax, length: 0.1, radius: r });
  const net = w.addBonds([0, 1, 2, 3, 4].map(i => ({ a: i === 0 ? -1 : ks[i - 1], b: ks[i], at: [i * 0.1, 0, 0], n: [1, 0, 0], t1: [0, 1, 0], A, I1: I, I2: I, c1: r, c2: r, r, kn: REBAR.E / 0.1, ks: REBAR.E / 2.6 / 0.1, tension: Infinity, compression: Infinity, cohesion: Infinity, friction: 0, steel: steel(), kind: 'bar' })), { damping: 0.5 });
  const tip = w.body(ks[4]); let sMax = 0, yMax = 0;
  for (let s = 0; s < 0.12 / dt; s++) {
    const t = s * dt; if (t < 0.06) tip.setLinvel({ x: tip.linvel().x, y: 4 * Math.sin(Math.PI * t / 0.06), z: 0 }, true);
    w.step(); sMax = Math.max(sMax, net.state(0).sigma); yMax = Math.max(yMax, tip.translation().y);
  }
  for (let s = 0; s < 0.3 / dt; s++) w.step();
  const yRes = w.transform(ks[4]).t.y, Mp = REBAR.yield * d ** 3 / 6;
  // the root's bending stress as an elastic section (M c / I) is capped at the plastic moment's: 32 / (6 pi) fy = 1.70 fy
  assert.ok(Math.abs(sMax / (Mp * r / I) - 1) < 0.05, `root stress ${sMax / 1e6} MPa, plastic moment's ${Mp * r / I / 1e6}`);
  assert.ok(net.state(0).plastic > 0 && net.broken === 0, `plastic ${net.state(0).plastic}`);
  // (elastic, a 0.5 m cantilever of 12 mm bar first yields at a tip deflection of fy L^2 / (1.5 E d) = 35 mm)
  assert.ok(yMax > 0.1 && yRes > 0.4 * yMax, `tip ${yMax * 1e3} mm, left at ${yRes * 1e3} mm`);
  w.free();
});

test('a reinforced concrete beam struck hard: concrete breaks away from its bars, which bend and hold', async () => {
  const R = await getRapier(), dt = 2e-6;
  const beam = rcBeam({ size: [1, 0.12, 0.12], origin: [0, 0.3, -0.06], cell: 0.05, bars: [{ y: 0.025, z: 0.03, d }, { y: 0.025, z: 0.09, d }], segment: 0.1 });
  const box = (c, h) => { const V = [], I = []; for (let k = 0; k < 8; k++) V.push(c[0] + (k & 1 ? h[0] : -h[0]), c[1] + (k & 2 ? h[1] : -h[1]), c[2] + (k & 4 ? h[2] : -h[2])); for (const f of [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]) I.push(f[0], f[1], f[2], f[0], f[2], f[3]); return [new Float32Array(V), new Uint32Array(I)]; };
  const w = createRigidWorld(R, { dt, size: 0.05, gap: 0.0005, friction: 0.6, restitution: 0 });
  for (const [V, I] of [box([0.05, 0.15, 0], [0.03, 0.15, 0.1]), box([0.95, 0.15, 0], [0.03, 0.15, 0.1])]) w.addStatic(V, I);
  w.addPieces(beam.pieces);
  const net = w.addBonds(beam.bonds, { groupOf: beam.groupOf });
  for (let s = 0; s < 0.01 / dt; s++) w.step();
  assert.equal(net.broken, 0, 'it carries its own weight on its supports');
  const rH = Math.cbrt(20 / 7850 / (4 / 3 * Math.PI));   // a 20 kg steel drop weight at 8 m/s (640 J)
  w.addSphere([0.5, 0.42 + rH + 0.002, 0], rH, { density: 7850, velocity: [0, -8, 0] });
  for (let s = 0; s < 0.04 / dt; s++) w.step();
  const alive = new Map(); net.list.forEach(b => { if (b.alive) for (const k of [b.a, b.b]) alive.set(k, (alive.get(k) ?? 0) + 1); });
  let spalled = 0; for (let k = 0; k < beam.concrete; k++) if (!alive.get(k)) spalled++;
  const bars = net.list.filter(b => b.kind === 'bar'), slips = net.list.filter(b => b.kind === 'slip');
  assert.ok(spalled >= 10, `concrete pieces knocked free: ${spalled}`);
  assert.ok(slips.filter(b => !b.alive).length >= 8, 'the cover split off the bars');
  assert.ok(bars.some(b => b.steel.plastic > 0.002), `bars yield: ${Math.max(...bars.map(b => b.steel.plastic))}`);
  assert.ok(bars.every(b => b.alive), 'and hold');
  w.free();
});

test('softened for a page, the bond-slip law keeps its shape: the bar holds what the softened steel and bond should', async () => {
  // soften divides stiffness by itself and strength by its square root, so the slips go by its square root: at 100 the
  // peak is a tenth, at ten times the slip
  const R = await getRapier(), pull = async (soften, dt) => {
    const w = createRigidWorld(R, { dt, size: 0.05, gravity: 0 }), [k] = w.addKinematic([{ local: oct(0.06), c: [0.03, 0, 0], density: REBAR.density }]);
    const net = w.addBonds([{ a: -1, b: k, at: [0.03, 0, 0], n: [1, 0, 0], t1: [0, 1, 0], A: d * 0.06, I1: 0, I2: 0, c1: r, c2: r, r, kn: 0, ks: CONCRETE.E / (5 * d), tension: CONCRETE.tension, compression: Infinity, cohesion: Infinity, friction: 0, slip: { ...REBAR.slip, perimeter: Math.PI * d, length: 0.06 }, kind: 'slip' }], { soften });
    let peak = 0, at = 0; const end = 0.0035 * Math.sqrt(soften);
    for (let s = 0; 0.2 * s * dt < end; s++) { const slip = 0.2 * (s + 1) * dt; w.moveKinematic(k, [0.03 + slip, 0, 0]); w.step(); const F = net.state(0).force[0]; if (F > peak * 1.0001) { peak = F; at = slip; } }
    w.free(); return { tau: peak / (Math.PI * d * 0.06), at };
  };
  const one = await pull(1, 5e-6), soft = await pull(100, 5e-5);
  assert.ok(Math.abs(one.tau / REBAR.slip.tauMax - 1) < 0.05, `${one.tau / 1e6} MPa`);
  assert.ok(Math.abs(soft.tau / (REBAR.slip.tauMax / 10) - 1) < 0.05, `softened 100 times: ${soft.tau / 1e6} MPa for ${REBAR.slip.tauMax / 1e7}`);
  assert.ok(soft.at > 5 * one.at, `at ${soft.at * 1e3} mm of slip, ${one.at * 1e3} mm at full stiffness`);
});
