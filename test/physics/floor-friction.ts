// Coulomb friction at the floor: a sheet of sand sliding on it slows at mu * g, whatever its speed, and stops at v0 / (mu g).
// Sand's floor friction in the solver is mu = 0.6, so from 2 m/s: after 0.2 s, v = 2 - 0.6 * 9.81 * 0.2 = 0.823 m/s.
// Water's floor friction is 0: the same sheet of water keeps its speed.
import { graph } from 'daedala';

const sheet = (g, name, material) => g.fill(name, { shape: 'box', center: [-1, 0.05, 0], size: [1, 0.1, 1], spacing: 0.05, material, velocity: [2, 0, 0], seed: 2 });
const box = { min: [-2, 0, -1], max: [2, 1, 1], dx: 0.1, seconds: 0.2, fps: 60, substeps: 20, bakeFps: 0 };

export default graph('floor-friction', g => {
  const sand = g.mpm('sand_slides', sheet(g, 'sand_sheet', 'sand'), box);
  g.assert('sand_slows_at_mu_g', sand, { expect: 'approx(point.v.mean.x, 0.823, 0.06)', values: ['point.v.mean.x'] });
  const water = g.mpm('water_slides', sheet(g, 'water_sheet', 'water'), box);
  g.assert('water_keeps_its_speed', water, { expect: 'approx(point.v.mean.x, 2, 0.01)', values: ['point.v.mean.x'] });
});
