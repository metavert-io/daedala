// Trapped air (src/solvers/liquid-surf.js trappedAir) on cells drawn by hand, no GPU: the model's own arithmetic.
// - A sealed pocket squeezed (cells thinned, then taken by the water) and held: its pressure is the adiabatic law's,
//   p0 ((V0 / V)^1.4 - 1), and its air's mass stays V0 (m^3 at p0).
// - A pocket squeezed at a steady rate with one face open to the ambient: the pressure settles where the orifice passes the
//   air it loses, q = Cd A sqrt(2 dp / rho) (with the easing near 0 the model uses), and so within 1 % of
//   dp = rho / 2 (Q / (Cd A))^2.
// - A sealed tube whose first section the water takes: that section's air is driven on along the tube, none lost, and the
//   tube's pressure is the adiabatic law's for the volume left.
// - A pocket under minVolume stays at the ambient pressure however it is squeezed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trappedAir } from '../../src/solvers/liquid-surf.js';

const P0 = 101325;
// a liquid's grid as trappedAir reads it: sides, the origin, and the cells (density, type) as readGrid gives them
function grid(NX, NY, NZ, dx, sides) {
  const info = new Float32Array(NX * NY * NZ * 4);
  const set = (i, j, k, den, type) => { const c = (i + NX * (j + NY * k)) * 4; info[c] = den; info[c + 1] = type; };
  for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) set(i, j, k, 1, 1);
  const liquid = { NX, NY, NZ, dx, origin: [0, 0, 0], sides, U: { origin: null }, pressure: null, setAirPressure(p) { this.pressure = Float32Array.from(p); } };
  return { info, set, liquid };
}
const walls = { x0: 'wall', x1: 'wall', y0: 'wall', y1: 'wall', z0: 'wall', z1: 'wall' };

test('a sealed pocket squeezed: the adiabatic law, its air kept', () => {
  const dx = 0.1, { info, set, liquid } = grid(4, 12, 12, dx, walls);
  // the pocket: planes 1 and 2, 6 x 6 cells each (0.072 m^3)
  const pocket = [];
  for (const i of [1, 2]) for (let k = 3; k <= 8; k++) for (let j = 3; j <= 8; j++) { set(i, j, k, 0, 0); pocket.push([i, j, k]); }
  const air = trappedAir(liquid, { minVolume: 0.01 }), dt = 1 / 120, V0 = 72 * dx ** 3;
  let s = air.update(info, dt);
  assert.equal(s.regions, 1); assert.ok(Math.abs(s.maxDp) < 1e-6 * P0, `${s.maxDp}`);
  // its top row thinned to 0.45 of a cell's water over five updates, held, then taken by the water and held
  const top = pocket.filter(([, j]) => j === 8);
  for (let u = 1; u <= 5; u++) { for (const [i, j, k] of top) set(i, j, k, 0.09 * u, 0); s = air.update(info, dt); }
  s = air.update(info, dt); s = air.update(info, dt);
  const V1 = V0 - top.length * 0.45 * dx ** 3, want1 = P0 * ((V0 / V1) ** 1.4 - 1);
  assert.ok(Math.abs(s.maxDp - want1) < 1e-6 * want1, `thinned: ${s.maxDp} against ${want1}`);
  assert.ok(Math.abs(s.mass - V0) < 1e-9, `mass ${s.mass}`);
  for (const [i, j, k] of top) set(i, j, k, 0.6, 1);
  s = air.update(info, dt); s = air.update(info, dt);
  const V2 = V0 - top.length * dx ** 3, want2 = P0 * ((V0 / V2) ** 1.4 - 1);
  assert.ok(Math.abs(s.maxDp - want2) < 1e-6 * want2, `taken: ${s.maxDp} against ${want2}`);
  assert.ok(Math.abs(s.mass - V0) < 1e-9, `mass ${s.mass}`); assert.equal(s.escaped, 0); assert.equal(s.lost, 0);
  // and the liquid is given that pressure in the pocket's cells, 0 elsewhere
  assert.ok(Math.abs(liquid.pressure[2 + 4 * (5 + 12 * 5)] - want2) < 1e-3 * want2); assert.equal(liquid.pressure[0], 0);
});

test('a pocket squeezed steadily with one face open: the orifice relation', () => {
  const dx = 0.1, NX = 3, NY = 14, NZ = 12, { info, set, liquid } = grid(NX, NY, NZ, dx, { ...walls, y1: 'open' });
  // water to j = 9, the ambient's air above; the pocket j 3..7, k 2..9 in all three planes; beside it in the middle plane a
  // shaft up to the air (k = 10, j 7..9: no water above it, so the ambient's), one face of the pocket open: A = dx^2. (A
  // chimney straight up would uncover the pocket's cells under it: air with nothing over it is the ambient's.)
  for (let k = 0; k < NZ; k++) for (let j = 10; j < NY; j++) for (let i = 0; i < NX; i++) set(i, j, k, 0, 0);
  for (let i = 0; i < NX; i++) for (let k = 2; k <= 9; k++) for (let j = 3; j <= 7; j++) set(i, j, k, 0, 0);
  for (let j = 7; j <= 9; j++) set(1, j, 10, 0, 0);
  const cd = 0.6, eps = 1, air = trappedAir(liquid, { minVolume: 0.01, cd, eps }), dt = 1 / 120, A = dx * dx;
  let s = air.update(info, dt);
  // the bottom row's water rising by 0.04 of a cell an update: Q = 24 cells x 0.04 x dx^3 / dt
  const Q = 24 * 0.04 * dx ** 3 / dt;
  for (let u = 1; u <= 10; u++) { for (let i = 0; i < NX; i++) for (let k = 2; k <= 9; k++) set(i, 3, k, 0.04 * u, 0); s = air.update(info, dt); }
  // steady: the orifice passes the air the squeeze drives out, q = Q (p / p0)^(1/1.4) (as mass at p0), so
  // dp / sqrt(dp + eps) = Q sqrt(rho_up / 2) / (Cd A), rho_up = 1.2 (p / p0)^(1/1.4)
  const rhoUp = 1.2 * ((P0 + s.maxDp) / P0) ** (1 / 1.4), K = Q * Math.sqrt(rhoUp / 2) / (cd * A);
  const want = (K * K + Math.sqrt(K ** 4 + 4 * K * K * eps)) / 2, plain = rhoUp / 2 * (Q / (cd * A)) ** 2;
  assert.ok(Math.abs(s.maxDp - want) < 1e-3 * want, `${s.maxDp} against ${want}`);
  assert.ok(Math.abs(s.maxDp - plain) < 0.01 * plain, `${s.maxDp} against rho/2 (Q/(Cd A))^2 = ${plain}`);
  // the jet leaves from the middle plane (the shaft's), at its own pressure (a little under the end planes', by the drop
  // across the faces the air crosses to reach it): sqrt(2 dp / rho)
  const dpMid = liquid.pressure[1 + NX * (5 + NY * 5)], rhoMid = 1.2 * ((P0 + dpMid) / P0) ** (1 / 1.4);
  assert.ok(Math.abs(s.maxJet - Math.sqrt(2 * dpMid / rhoMid)) < 1e-6 * s.maxJet, `jet ${s.maxJet} against ${Math.sqrt(2 * dpMid / rhoMid)}`);
  assert.ok(s.escaped === 0 && s.lost === 0);
});

test('a sealed tube whose first section the water takes: its air driven on, none lost', () => {
  const dx = 0.1, { info, set, liquid } = grid(6, 10, 10, dx, walls);
  for (let i = 1; i <= 4; i++) for (let k = 3; k <= 6; k++) for (let j = 3; j <= 6; j++) set(i, j, k, 0, 0);
  const air = trappedAir(liquid, { minVolume: 0.01 }), dt = 1 / 120, V0 = 64 * dx ** 3;
  let s = air.update(info, dt);
  for (let k = 3; k <= 6; k++) for (let j = 3; j <= 6; j++) set(1, j, k, 1, 1);
  s = air.update(info, dt); s = air.update(info, dt); s = air.update(info, dt);
  const want = P0 * ((V0 / (48 * dx ** 3)) ** 1.4 - 1);
  assert.ok(Math.abs(s.mass - V0) < 1e-9, `mass ${s.mass}`); assert.equal(s.lost, 0); assert.equal(s.escaped, 0);
  assert.ok(Math.abs(s.maxDp - want) < 1e-6 * want && Math.abs(s.minDp) === 0, `${s.maxDp} against ${want}`);
  for (const i of [2, 3, 4]) assert.ok(Math.abs(liquid.pressure[i + 6 * (4 + 10 * 4)] - want) < 1e-3 * want, `plane ${i}`);
});

test('a region too wide for its band solved by conjugate gradients reads the same', () => {
  const dx = 0.1, { info, set, liquid } = grid(6, 10, 10, dx, walls);
  for (let i = 1; i <= 4; i++) for (let k = 3; k <= 6; k++) for (let j = 3; j <= 6; j++) set(i, j, k, 0, 0);
  const air = trappedAir(liquid, { minVolume: 0.01, bandMax: 0 }), dt = 1 / 120, V0 = 64 * dx ** 3;
  air.update(info, dt);
  for (let k = 3; k <= 6; k++) for (let j = 3; j <= 6; j++) set(1, j, k, 1, 1);
  let s; for (let u = 0; u < 6; u++) s = air.update(info, dt);
  const want = P0 * ((V0 / (48 * dx ** 3)) ** 1.4 - 1);
  assert.ok(Math.abs(s.maxDp - want) < 1e-6 * want, `${s.maxDp} against ${want}`);
});

test('a pocket under minVolume stays at the ambient pressure', () => {
  const dx = 0.1, { info, set, liquid } = grid(3, 8, 8, dx, walls);
  for (let k = 3; k <= 4; k++) for (let j = 3; j <= 4; j++) set(1, j, k, 0, 0);
  const air = trappedAir(liquid, { minVolume: 2 }), dt = 1 / 120;
  air.update(info, dt); set(1, 4, 4, 1, 1);
  const s = air.update(info, dt);
  assert.equal(s.regions, 0); assert.equal(s.maxDp, 0); assert.ok(liquid.pressure.every(v => v === 0));
});

test('its state saved partway and put into another: from there on the same air, bit for bit', () => {
  // a pocket squeezed over ten updates, thinner each time; the second model starts at the sixth from the first's state
  const dx = 0.1, squeeze = (set, u) => { for (const i of [1, 2]) for (let k = 3; k <= 8; k++) for (let j = 3; j <= 8; j++) set(i, j, k, j === 8 ? 0.07 * u : 0, 0); };
  const a = grid(4, 12, 12, dx, walls), b = grid(4, 12, 12, dx, walls);
  const one = trappedAir(a.liquid, { minVolume: 0.01 }), two = trappedAir(b.liquid, { minVolume: 0.01 });
  for (let u = 1; u <= 5; u++) { squeeze(a.set, u); one.update(a.info, 1 / 120); }
  two.update(b.info, 1 / 120);   // (a run that starts from a state has taken a step of its own first)
  two.runState.set(structuredClone(one.runState.get()));
  assert.deepEqual(b.liquid.pressure, a.liquid.pressure);
  for (let u = 6; u <= 10; u++) {
    squeeze(a.set, u); squeeze(b.set, u);
    assert.deepEqual(structuredClone(two.update(b.info, 1 / 120)), structuredClone(one.update(a.info, 1 / 120)));
    assert.deepEqual(b.liquid.pressure, a.liquid.pressure);
  }
  assert.throws(() => trappedAir(grid(3, 3, 3, dx, walls).liquid).runState.set(one.runState.get()), /this region/);
});

test('a state taken from it, or given to it, is not written again as it goes on', () => {
  const dx = 0.1, { info, set, liquid } = grid(4, 12, 12, dx, walls), air = trappedAir(liquid, { minVolume: 0.01 });
  const squeeze = u => { for (const i of [1, 2]) for (let k = 3; k <= 8; k++) for (let j = 3; j <= 8; j++) set(i, j, k, j === 8 ? 0.07 * u : 0, 0); };
  for (let u = 1; u <= 3; u++) { squeeze(u); air.update(info, 1 / 120); }
  const kept = air.runState.get(), as = structuredClone(kept);
  for (let u = 4; u <= 6; u++) { squeeze(u); air.update(info, 1 / 120); }
  assert.deepEqual(kept, as);
  air.runState.set(kept); for (let u = 4; u <= 6; u++) { squeeze(u); air.update(info, 1 / 120); }
  assert.deepEqual(kept, as);
});
