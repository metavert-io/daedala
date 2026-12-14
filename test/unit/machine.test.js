// The machine solver (src/solvers/machine.js) against known answers: a pendulum on a rope, an Atwood machine over a pulley,
// a ball rolling down an incline and slowed by rolling resistance, two gears in mesh, a weight unwinding a drum, Coulomb
// friction in a joint, a string heated to ignition, bellows expelling their volume, a round jet's decay; and its bookkeeping:
// hinge and slider signs, rules, stages in order, hits, per-shape masses, turns, errors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getRapier } from '../../src/host/physics.js';
import { createMachine, fuseIgnitionTime, jetVelocity, FUSE_MATERIALS } from '../../src/solvers/machine.js';

const R = await getRapier();
const g = 9.81, DEG = Math.PI / 180;
const near = (a, b, rel, what) => assert.ok(Math.abs(a - b) <= rel * Math.abs(b), `${what}: ${a} against ${b} (within ${rel * 100}%)`);
const steps = (m, seconds) => { const n = Math.round(seconds * m.rate); for (let i = 0; i < n; i++) m.step(); };

test('a pendulum on a rope swings at 2 pi sqrt(L/g) (1 + th^2/16)', () => {
  const L = 0.5, th = 10 * DEG, top = [0, 1, 0];
  const m = createMachine(R, { rate: 1200, bodies: [{ name: 'bob', at: [L * Math.sin(th), 1 - L * Math.cos(th), 0], shapes: [{ sphere: 0.01 }], material: 'steel', canSleep: false }],
    ropes: [{ name: 'r', ends: [{ body: 'bob' }, { world: top }] }] });
  let last = m.pose('bob').p[0]; const crossings = [];
  for (let i = 0; i < 1200 * 5; i++) { m.step(); const x = m.pose('bob').p[0]; if (last > 0 && x <= 0) crossings.push(m.time); last = x; }
  const T = (crossings.at(-1) - crossings[0]) / (crossings.length - 1);
  near(T, 2 * Math.PI * Math.sqrt(L / g) * (1 + th * th / 16), 0.005, 'period');
  m.free();
});

test('an Atwood machine over two pulleys: a = g (m1 - m2) / (m1 + m2), T = 2 m1 m2 g / (m1 + m2)', () => {
  const m1 = 0.3, m2 = 0.2;
  const m = createMachine(R, { rate: 600, bodies: [{ name: 'a', at: [-0.1, 0.5, 0], mass: m1, shapes: [{ box: [0.02, 0.02, 0.02] }] }, { name: 'b', at: [0.1, 0.5, 0], mass: m2, shapes: [{ box: [0.02, 0.02, 0.02] }] }],
    ropes: [{ name: 'r', ends: [{ body: 'a', at: [-0.1, 0.52, 0] }, { body: 'b', at: [0.1, 0.52, 0] }], over: [[-0.1, 1, 0], [0.1, 1, 0]] }] });
  steps(m, 0.5);
  near(2 * (0.5 - m.pose('a').p[1]) / 0.25, g * (m1 - m2) / (m1 + m2), 0.01, 'acceleration');
  near(m.rope('r').tension, 2 * m1 * m2 * g / (m1 + m2), 0.01, 'tension');
  m.free();
});

test('a ball rolls down a 10 degree slope at 5/7 g sin(th), and rolling resistance slows it at 5/7 C g', () => {
  const th = 10, s = Math.sin(th * DEG), c = Math.cos(th * DEG), r = 0.02;
  const m = createMachine(R, { rate: 600, bodies: [
    { name: 'slope', kind: 'fixed', rotate: [0, 0, -th], shapes: [{ box: [2, 0.05, 0.3] }], material: 'oak' },
    { name: 'ball', at: [-1.5 * c + (0.05 + r) * s, 1.5 * s + (0.05 + r) * c, 0], shapes: [{ sphere: r }], material: 'steel', rolling: 0 }] });
  steps(m, 1);
  const v = m.body('ball').rb.linvel();
  near(Math.hypot(v.x, v.y, v.z), 5 / 7 * g * s * m.time, 0.01, 'speed after 1 s');
  m.free();
  const C = 0.01;
  const f = createMachine(R, { rate: 600, bodies: [
    { name: 'floor', kind: 'fixed', at: [0, -0.05, 0], shapes: [{ box: [5, 0.05, 0.5] }], material: 'oak' },
    { name: 'ball', at: [0, r, 0], velocity: [1, 0, 0], angular: [0, 0, -1 / r], shapes: [{ sphere: r }], material: 'steel', rolling: C, canSleep: false }] });
  steps(f, 0.2); const v1 = f.body('ball').rb.linvel().x, t1 = f.time;
  steps(f, 1); const v2 = f.body('ball').rb.linvel().x;
  near((v1 - v2) / (f.time - t1), 5 / 7 * C * g, 0.02, 'deceleration');
  f.free();
});

test('two gears in mesh hold their ratio; a torque on one turns both as one inertia I_a + ratio^2 I_b', () => {
  const tau = 0.001;
  const m = createMachine(R, { rate: 600, gravity: 0, bodies: [
    { name: 'a', at: [0, 0, 0], shapes: [{ cylinder: [0.005, 0.04], rotate: [90, 0, 0] }], material: 'brass', canSleep: false },
    { name: 'b', at: [0.07, 0, 0], shapes: [{ cylinder: [0.005, 0.02], rotate: [90, 0, 0] }], material: 'brass', canSleep: false }],
    joints: [{ name: 'ja', a: 'a', axis: [0, 0, 1] }, { name: 'jb', a: 'b', axis: [0, 0, 1] }],
    gears: [{ name: 'g', a: 'a', b: 'b', ratio: -2 }] });
  m.setLoad('a', { torque: [0, 0, tau] });
  steps(m, 1);
  const wa = m.body('a').rb.angvel().z, wb = m.body('b').rb.angvel().z;
  const Ia = 1 / m.body('a').rb.effectiveWorldInvInertia().m33, Ib = 1 / m.body('b').rb.effectiveWorldInvInertia().m33;
  near(wb / wa, -2, 0.002, 'ratio');
  near(wa, tau / (Ia + 4 * Ib), 0.01, 'angular speed of a');
  m.free();
});

test('a weight unwinding a drum falls at g m / (m + I / r^2); Coulomb friction in the axle holds it below its torque', () => {
  const r = 0.03, M = 0.5;
  const drum = (friction = 0, mass = M) => createMachine(R, { rate: 600, bodies: [
    { name: 'drum', at: [0, 1, 0], shapes: [{ cylinder: [0.02, r], rotate: [90, 0, 0] }], material: 'oak', canSleep: false },
    { name: 'w', at: [r, 0.6, 0], mass, shapes: [{ box: [0.01, 0.01, 0.01] }], canSleep: false }],
    joints: [{ name: 'axle', a: 'drum', axis: [0, 0, 1], friction }],
    ropes: [{ name: 'r', ends: [{ body: 'w', at: [r, 0.61, 0] }, { drum: 'drum', radius: r, axis: [0, 0, 1], wrap: -1 }], over: [[r, 1, 0]] }] });
  const m = drum();
  steps(m, 0.5);
  const I = 1 / m.body('drum').rb.effectiveWorldInvInertia().m33;
  near(2 * (0.6 - m.pose('w').p[1]) / 0.25, g * M / (M + I / (r * r)), 0.01, 'acceleration');
  m.free();
  // the load torque m g r = 0.0215 N m: an axle friction of 0.03 holds it, 0.01 lets it go
  const held = drum(0.03, 0.073); steps(held, 2);
  assert.ok(0.6 - held.pose('w').p[1] < 0.001, `held: dropped ${0.6 - held.pose('w').p[1]}`); held.free();
  const slips = drum(0.01, 0.073); steps(slips, 2);
  assert.ok(0.6 - slips.pose('w').p[1] > 0.1, `slips: dropped ${0.6 - slips.pose('w').p[1]}`); slips.free();
});

test('a cotton string in hot gas lights after tau ln((Tg - T0) / (Tg - T_ig)), tau = rho c d / 4 h', () => {
  const m = createMachine(R, { rate: 1000, bodies: [{ name: 'w', at: [0, 0, 0], kind: 'fixed', shapes: [{ box: [0.01, 0.01, 0.01] }] }],
    ropes: [{ name: 's', ends: [{ body: 'w', at: [0, 0, 0] }, { world: [0, 0.1, 0] }] }],
    heat: [{ name: 'f', kind: 'flame', at: [0, 0.05, 0], temperature: 1000, radius: 100, height: 100, h: 80, eps: 0 }],
    fuses: [{ name: 'fz', rope: 's', at: [0, 0.05, 0], diameter: 0.0015, material: 'cotton', losses: 0 }] });
  steps(m, 6);
  const C = FUSE_MATERIALS.cotton, want = fuseIgnitionTime({ Tg: 1000, T1: C.ignite, h: 80, density: C.density, heat: C.heat, diameter: 0.0015 });
  const rep = m.report().fuses.fz;
  near(rep.lit, want, 0.01, 'ignition');
  near(rep.parted - rep.lit, C.burn, 0.01, 'burn-through');
  assert.equal(m.report().ropes.s.cut >= 0, true, 'the rope is cut');
  m.free();
});

test('hinges and sliders: positive torque turns positive, limits hold, motors in degrees', () => {
  for (const [torque, rot] of [[0.01, 0], [-0.01, 0], [0.01, 30]]) {
    const m = createMachine(R, { gravity: 0, bodies: [{ name: 'arm', rotate: [0, 0, rot], shapes: [{ box: [0.1, 0.01, 0.01] }], canSleep: false }],
      joints: [{ name: 'h', a: 'arm', axis: [0, 0, 1], limits: [-20, 10] }] });
    m.setLoad('arm', { torque: [0, 0, torque] }); steps(m, 1);
    near(m.jointValue('h') / DEG, torque > 0 ? 10 : -20, 0.01, `hinge limit (torque ${torque}, start ${rot})`); m.free();
  }
  const s = createMachine(R, { gravity: 0, bodies: [{ name: 'arm', shapes: [{ box: [0.1, 0.01, 0.01] }], canSleep: false }], joints: [{ name: 'h', a: 'arm', axis: [0, 0, 1], motor: { speed: 30, force: 1 } }] });
  steps(s, 1); near(s.jointValue('h') / DEG, 30, 0.01, 'motor at 30 degrees a second'); s.free();
  const p = createMachine(R, { gravity: 0, bodies: [{ name: 'arm', shapes: [{ box: [0.1, 0.01, 0.01] }], canSleep: false }], joints: [{ name: 'h', a: 'arm', axis: [0, 0, 1], motor: { target: 40, stiffness: 1, damping: 0.1 } }] });
  steps(p, 3); near(p.jointValue('h') / DEG, 40, 0.01, 'position motor'); p.free();
  for (const F of [0.5, -0.5]) {
    const m = createMachine(R, { gravity: 0, bodies: [{ name: 'c', rotate: [0, 30, 0], shapes: [{ box: [0.02, 0.01, 0.01] }], canSleep: false }],
      joints: [{ name: 's', kind: 'slider', a: 'c', axis: [1, 0, 0], limits: [-0.05, 0.1] }] });
    m.setLoad('c', { force: [F, 0, 0] }); steps(m, 2);
    near(m.jointValue('s'), F > 0 ? 0.1 : -0.05, 0.01, `slider limit (force ${F})`); near(m.pose('c').p[0], F > 0 ? 0.1 : -0.05, 0.01, 'slider travel along +x'); m.free();
  }
});

test('bellows closing expel the wedge they lose, L^2 W (sin a0 - sin a) / 2, and the jet falls off as 5.8 d / x', () => {
  const L = 0.2, W = 0.1, open = 20;
  const m = createMachine(R, { rate: 960, bodies: [
    { name: 'base', kind: 'fixed', at: [-L / 2, 0, 0], shapes: [{ box: [L / 2, 0.005, W / 2] }] },
    { name: 'top', at: [-L / 2 * Math.cos(open * DEG), 0.01 + L / 2 * Math.sin(open * DEG), 0], rotate: [0, 0, -open], mass: 1, shapes: [{ box: [L / 2, 0.005, W / 2] }], canSleep: false }],
    joints: [{ name: 'hinge', a: 'top', at: [0, 0.01, 0], axis: [0, 0, 1], limits: [0, open - 0.5] }],
    bellows: [{ name: 'b', joint: 'hinge', length: L, width: W, open, sign: -1, nozzle: { body: 'base', at: [0.01, 0.005, 0], dir: [1, 0, 0], diameter: 0.012 } }] });
  // (the board's weight against the air pushed out through the nozzle: it closes slowly, a few degrees a second)
  steps(m, 3);
  const shut = m.jointValue('hinge') / DEG, rep = m.report().bellows.b, want = 0.5 * L * L * W * (Math.sin(open * DEG) - Math.sin((open - shut) * DEG));
  assert.ok(shut > 3 && shut < open, `closed by ${shut} degrees`);
  near(rep.volume, want, 0.1, 'volume expelled');
  assert.ok(rep.peak > 0.3, `a jet: peak ${rep.peak} m/s`);
  m.free();
  const d = 0.01, u0 = 10;
  near(jetVelocity(u0, d, 0.03, 0), u0, 1e-9, 'in the core');
  near(jetVelocity(u0, d, 0.2, 0), u0 * 5.8 * d / 0.2, 1e-9, 'past the core');
  near(jetVelocity(u0, d, 0.2, 0.094 * 0.2), u0 * 5.8 * d / 0.2 / 2, 1e-6, 'half the centreline speed at the half-width');
});

// a ball dropped onto the long arm of a lever, which tips: rules, stages, hits
const lever = extra => ({ rate: 960, events: { hit: 1e-4, from: 0 }, bodies: [
  { name: 'floor', kind: 'fixed', at: [0, -0.05, 0], shapes: [{ box: [1, 0.05, 1] }] },
  { name: 'arm', at: [0, 0.1, 0], shapes: [{ box: [0.2, 0.005, 0.02] }], material: 'birch', canSleep: false },
  { name: 'ball', kind: 'fixed', at: [0.15, 0.3, 0], shapes: [{ sphere: 0.015 }], material: 'steel', ccd: true, restitution: 0 }],
  joints: [{ name: 'pivot', a: 'arm', axis: [0, 0, 1], limits: [-25, 25] }],
  rules: [{ name: 'let_go', when: { at: 0.2 }, do: [{ release: 'ball' }] }], ...extra });

test('rules and stages: what started when, what it did, in order', () => {
  const m = createMachine(R, lever({ stages: [
    { name: 'drop', when: { rule: 'let_go' }, done: { hit: ['ball', 'arm'] }, window: [0, 1] },
    { name: 'tip', when: { angle: ['pivot', '<', -2] }, done: { angle: ['pivot', '<', -20] }, window: [0, 2] }] }));
  steps(m, 1.5);
  const r = m.report();
  assert.equal(r.stages.drop.ok, 1); assert.equal(r.stages.tip.ok, 1);
  near(r.stages.drop.t, 0.2, 0.01, 'the rule fired');
  assert.ok(r.stages.tip.t > r.stages.drop.t && r.stages.tip.done > r.stages.tip.t, JSON.stringify(r.stages));
  assert.equal(r.sequence.ordered, 1); assert.equal(r.sequence.complete, 1); assert.equal(r.sequence.firstFailed, '');
  assert.ok(m.events.some(e => e.kind === 'release' && e.body === 'ball'));
  m.free();
  // the same stages listed the other way round: both fire, but out of order
  const o = createMachine(R, lever({ stages: [
    { name: 'tip', when: { angle: ['pivot', '<', -2] }, done: { angle: ['pivot', '<', -20] } },
    { name: 'drop', when: { rule: 'let_go' }, done: { hit: ['ball', 'arm'] } }] }));
  steps(o, 1.5);
  assert.equal(o.report().sequence.ordered, 0); assert.equal(o.report().sequence.complete, 0); assert.equal(o.report().sequence.firstFailed, 'drop');
  o.free();
});

test('a ball dropped with no bounce records one hit of impulse m v', () => {
  const h = 0.2, r = 0.01;
  const m = createMachine(R, { rate: 960, events: { hit: 1e-4, from: 0 }, bodies: [
    { name: 'floor', kind: 'fixed', at: [0, -0.05, 0], shapes: [{ box: [1, 0.05, 1] }], restitution: 0 },
    { name: 'ball', at: [0, r + h, 0], shapes: [{ sphere: r }], material: 'steel', restitution: 0, ccd: true }] });
  steps(m, 0.6);
  const hits = m.hits.filter(x => x.a === 'ball' || x.b === 'ball');
  assert.equal(hits.length, 1, JSON.stringify(hits));
  const mass = m.body('ball').rb.mass();
  near(hits[0].J, mass * Math.sqrt(2 * g * h), 0.05, 'impulse');
  near(hits[0].speed, Math.sqrt(2 * g * h), 0.05, 'speed');
  assert.equal(hits[0].ma === 'steel' || hits[0].mb === 'steel', true);
  m.free();
});

test('per-shape masses, and a turns measure that counts past one turn', () => {
  const m = createMachine(R, { gravity: 0, bodies: [{ name: 'cup', shapes: [{ box: [0.04, 0.003, 0.04], mass: 0.03 }, { box: [0.003, 0.03, 0.04], at: [0.04, 0.03, 0], mass: 0.02 }] },
    { name: 'wheel', at: [1, 0, 0], angular: [0, 0, 4 * Math.PI], shapes: [{ cylinder: [0.005, 0.05], rotate: [90, 0, 0] }], canSleep: false }],
    joints: [{ name: 'axle', a: 'wheel', axis: [0, 0, 1] }], measures: [{ name: 'turns', kind: 'turns', of: 'axle' }] });
  steps(m, 1.5);
  // (Rapier sums the shapes' masses into the body's at the first step)
  near(m.body('cup').rb.mass(), 0.05, 1e-3, 'mass');
  near(m.report().measures.turns.final, 3, 0.01, 'turns in 1.5 s at two a second');
  m.free();
});

test('a rule naming a body that is not there is a bad_machine error with a hint', () => {
  const m = createMachine(R, { bodies: [{ name: 'a', shapes: [{ sphere: 0.01 }] }], rules: [{ when: { below: ['nope', 0] }, do: [{ wake: 'a' }] }] });
  let err = null;
  try { m.step(); } catch (e) { err = e; }
  assert.equal(err?.code, 'bad_machine'); assert.match(err.message, /nope/); assert.match(err.hint, /Bodies: a/);
  m.free();
  assert.throws(() => createMachine(R, { bodies: [{ name: 'a', shapes: [] }] }), e => e.code === 'bad_machine');
});
