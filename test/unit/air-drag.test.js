// air-drag: a slab's area seen along its motion (its face head on, its side edge on, between them the two added), a
// hull's (a cube's face, a ball's disc), the step's exact factor (a thin chip falling flat reaches its terminal speed,
// sqrt(2 m g / (rho cd A))), and the rigid world's and the machine's bodies slowed by it in flight (a cube thrown face
// first at 30 m/s with no gravity keeps v0 / (1 + k v0 t)), and not at all without air.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import R from '@dimforge/rapier3d-simd-compat';
import { prismFaces, areaVectors, areaAlong, dragFactor, hullAreaVectors, terminalSpeed, AIR, DRAG_COEFFICIENTS } from '../../src/solvers/air-drag.js';
import { createRigidWorld } from '../../src/solvers/rigid.js';
import { createMachine } from '../../src/solvers/machine.js';

await R.init();
const sq = (u0, v0, a, b = a) => [u0, v0, u0 + a, v0, u0 + a, v0 + b, u0, v0 + b];
const cube = h => { const L = []; for (const a of [-1, 1]) for (const b of [-1, 1]) for (const c of [-1, 1]) L.push(a * h, b * h, c * h); return Float32Array.from(L); };

test('a slab is seen by its face head on, by its side edge on, and by both at an angle', () => {
  const F = prismFaces(sq(-0.005, -0.005, 0.01), sq(-0.005, -0.005, 0.01), 0.004), q = [0, 0, 0, 1];
  assert.ok(Math.abs(areaAlong(F, q, [0, 0, 3]) - 1e-4) < 1e-12, `face: ${areaAlong(F, q, [0, 0, 3])}`);
  assert.ok(Math.abs(areaAlong(F, q, [-2, 0, 0]) - 4e-5) < 1e-12, `side: ${areaAlong(F, q, [-2, 0, 0])}`);
  const c = Math.SQRT1_2; assert.ok(Math.abs(areaAlong(F, q, [c, 0, c]) - (1e-4 + 4e-5) * c) < 1e-12, 'at 45 degrees');
  // (turned a quarter about y, the face looks along x)
  const s = Math.sin(Math.PI / 4); assert.ok(Math.abs(areaAlong(F, [0, s, 0, s], [1, 0, 0]) - 1e-4) < 1e-12, 'turned');
  const L = areaVectors([{ n: [0, 0, 1], a: 2 }, { n: [0, 0, -1], a: 2 }]); assert.ok(Math.abs(areaAlong(L, q, [0, 0, 1]) - 2) < 1e-12, 'from a list');
});

test("a hull's area along its motion: a cube's face head on, its diagonal's hexagon corner on, a ball's disc", () => {
  const F = hullAreaVectors(Array.from(cube(0.05), x => Math.sign(x) * 0.05)), q = [0, 0, 0, 1];
  assert.ok(Math.abs(areaAlong(F, q, [0, -1, 0]) - 0.01) < 1e-12, `face: ${areaAlong(F, q, [0, -1, 0])}`);
  // (along the body diagonal a cube of side a casts a regular hexagon of area sqrt(3) a^2)
  assert.ok(Math.abs(areaAlong(F, q, [1, 1, 1]) - Math.sqrt(3) * 0.01) < 1e-12, `corner on: ${areaAlong(F, q, [1, 1, 1])}`);
  // (a ball of 400 points on its surface: its hull's shadow within 1 % of pi r^2 whichever way it moves)
  const P = []; for (let k = 0; k < 400; k++) { const y = 1 - 2 * (k + 0.5) / 400, r = Math.sqrt(1 - y * y), a = k * Math.PI * (3 - Math.sqrt(5)); P.push(0.1 * r * Math.cos(a), 0.1 * y, 0.1 * r * Math.sin(a)); }
  const B = hullAreaVectors(P);
  for (const v of [[1, 0, 0], [0, 1, 0], [0.3, -0.5, 0.8]]) assert.ok(Math.abs(areaAlong(B, q, v) / (Math.PI * 0.01) - 1) < 0.01, `ball: ${areaAlong(B, q, v)}`);
  assert.equal(hullAreaVectors([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]), null);
});

test('a thin chip falling flat in air reaches its terminal speed', () => {
  const A = 25e-6, m = 2500 * A * 0.004, g = 9.81, dt = 1e-3, vt = terminalSpeed(m, A, g, AIR);
  assert.ok(Math.abs(vt - Math.sqrt(2 * m * g / (AIR.rho * AIR.cd * A))) < 1e-12);
  let v = 0; for (let k = 0; k < 20000; k++) { v += g * dt; v *= dragFactor(v, A, m, dt, AIR); }
  assert.ok(Math.abs(v - vt) / vt < 1e-3, `${v} m/s against ${vt}`);
  assert.equal(dragFactor(0, A, m, dt, AIR), 1);
});

test('rigid world: a cube thrown face first slows as quadratic drag says (the bluff coefficient), and not at all without air', () => {
  const fly = air => {
    const W = createRigidWorld(R, { gravity: 0, size: 0.1, dt: 1 / 1000, ...(air ? { air } : {}) });
    W.addPieces([{ local: cube(0.05), c: [0, 1, 0], density: 500 }], { velocity: [30, 0, 0] });
    for (let k = 0; k < 100; k++) W.step();
    const v = W.velocity(0).x; W.free(); return v;
  };
  const m = 500 * 0.001, k = 0.5 * AIR.rho * DRAG_COEFFICIENTS.bluff * 0.01 / m, want = 30 / (1 + k * 30 * 0.1);
  assert.ok(Math.abs(fly(null) - 30) < 1e-3, `without: ${fly(null)}`);
  assert.ok(Math.abs(fly(true) - want) / want < 0.002, `with: ${fly(true)} m/s against ${want}`);
  // (a coefficient given is every body's)
  const k2 = 0.5 * AIR.rho * 2 * 0.01 / m, want2 = 30 / (1 + k2 * 30 * 0.1);
  assert.ok(Math.abs(fly({ cd: 2 }) - want2) / want2 < 0.002, `cd 2: ${fly({ cd: 2 })} m/s against ${want2}`);
});

test("machine: a ball flies with a sphere's coefficient, a box with the bluff one, each by its own shadow", () => {
  const fly = air => {
    const M = createMachine(R, { gravity: 0, rate: 1000, ...(air ? { air } : {}), bodies: [
      { name: 'ball', at: [0, 1, 0], velocity: [20, 0, 0], shapes: [{ sphere: 0.05, density: 300 }] },
      { name: 'box', at: [0, 2, 0], velocity: [20, 0, 0], shapes: [{ box: [0.05, 0.05, 0.05], density: 300 }] }] });
    for (let k = 0; k < 100; k++) M.step();
    const out = [V(M.body('ball').rb.linvel()), V(M.body('box').rb.linvel())]; M.free(); return out;
  };
  const V = o => o.x;
  const [b0, x0] = fly(false), [b1, x1] = fly(true);
  assert.ok(Math.abs(b0 - 20) < 1e-3 && Math.abs(x0 - 20) < 1e-3, `without: ${b0}, ${x0}`);
  const mb = 300 * 4 / 3 * Math.PI * 0.05 ** 3, kb = 0.5 * AIR.rho * DRAG_COEFFICIENTS.ball * Math.PI * 0.05 ** 2 / mb, wb = 20 / (1 + kb * 20 * 0.1);
  const mx = 300 * 0.001, kx = 0.5 * AIR.rho * DRAG_COEFFICIENTS.bluff * 0.01 / mx, wx = 20 / (1 + kx * 20 * 0.1);
  // (the ball's 64 points' hull casts a little less than its disc)
  assert.ok(Math.abs(b1 - wb) / wb < 0.003, `ball: ${b1} m/s against ${wb}`);
  assert.ok(Math.abs(x1 - wx) / wx < 0.002, `box: ${x1} m/s against ${wx}`);
});

test('the same body loses the same speed at 1 and 100 units a metre, in the rigid world and in the machine', () => {
  // (a 10 cm cube of 0.01 kg launched at 10 m/s with no gravity: each step's exact factor makes it v0 / (1 + k v0 t) after
  // t, k = 1/2 rho cd A / m: 1.366 m/s after 1 s)
  const k = 0.5 * AIR.rho * DRAG_COEFFICIENTS.bluff * 0.01 / 0.01, want = 10 / (1 + k * 10 * 1);
  for (const scale of [1, 100]) {
    const W = createRigidWorld(R, { gravity: 0, size: 0.1, dt: 1 / 240, air: true, scale });
    W.addPieces([{ local: cube(0.05), c: [0, 1, 0], density: 10 }], { velocity: [10, 0, 0] });
    for (let s = 0; s < 240; s++) W.step();
    const vw = W.velocity(0).x; W.free();
    const M = createMachine(R, { gravity: 0, rate: 240, air: true, scale, bodies: [{ name: 'cube', at: [0, 1, 0], velocity: [10, 0, 0], shapes: [{ box: [0.05, 0.05, 0.05], mass: 0.01 }] }] });
    for (let s = 0; s < 240; s++) M.step();
    const vm = M.fromRapier(M.body('cube').rb.linvel())[0]; M.free();
    assert.ok(Math.abs(vw / want - 1) < 1e-3, `rigid world at ${scale} units a metre: ${vw} m/s against ${want}`);
    assert.ok(Math.abs(vm / want - 1) < 1e-3, `machine at ${scale} units a metre: ${vm} m/s against ${want}`);
  }
});
