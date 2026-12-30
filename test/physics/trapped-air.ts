// Trapped air (the liquid op's air: src/solvers/liquid-surf.js trappedAir): a closed tank 1 m square and 0.2 m deep, split
// by a wall from the lid down to 0.2 m above the floor; water to 0.4 m on the left of it and to 0.8 m on the right, joined
// under the wall; the air above each side sealed under the lid (0.054 and 0.018 m^3).
// - With the air's pressure the two air springs hold the levels apart. Their equilibrium: the head between the sides
//   balanced by the pressures of the two pockets, each compressed or expanded adiabatically from the ambient,
//   rho g (h_R - h_L) = p0 ((V_L0 / V_L)^1.4 - (V_R0 / V_R)^1.4), with dV of water across: dV = 0.000372 m^3, h_L 0.4041 m,
//   h_R 0.7959 m, the pockets at +985 and -2858 Pa (a head of 3843 Pa). The levels (from each pocket's volume over the
//   side's 0.09 m^2) within half a cell (chosen: the volume is read from the cells' densities) of these, as a mean over the
//   run's second half (the water rings on its air springs); the pockets' mean pressures apart by the head their mean levels
//   make, within 10 % (chosen).
// - The air's mass kept: at the last update it is what was made less what escaped and was lost, and what was lost (air in
//   bubbles under minVolume, which are not pressed on the water and collapse) under 5 % (chosen).
// - Without it (the air measured but not pressed on the liquid) the water levels out, as a U-tube does: the two sides
//   within a cell of each other.
// Both tanks viscous (0.02 m^2/s, chosen: a U-tube's water otherwise rings for many seconds, and a mean over part of a ring
// is not its rest level; the equilibria above do not depend on viscosity), 6 s, the means over the last 3.
// Measured 2026-12-22 (one run each, 720 updates): with the air the levels 0.4063 and 0.8005 m, the pockets at +177 and
// -3627 Pa (3804 apart; the head between those levels 3867 Pa: the volumes, read from the densities, a little low, put both
// pressures about 800 Pa under the law's), none of the air lost; without it 0.5971 and 0.6090 m. (A first version without
// viscosity, means over 2 s of 4: with the air 0.419 and 0.807 m, 0.9 % of the air lost to bubbles; without it 0.567 and
// 0.648 m, the U-tube still ringing, outside the cell this asks: the scene was made viscous so both settle.)
import { graph } from 'daedala';

export default graph('trapped-air', g => {
  const wall = g.box('wall', { size: [0.1, 0.85, 0.3], center: [0.5, 0.625, 0.1] });
  const none = g.points('nothing', { positions: [] });
  const tank = {
    min: [0, 0, 0], max: [1, 1, 0.2], dx: 0.05, seconds: 6, fps: 120, substeps: 1, maxSubsteps: 4, viscosity: 0.02,
    sides: { x0: 'wall', x1: 'wall', y0: 'wall', y1: 'wall', z0: 'wall', z1: 'wall' },
    fills: [{ min: [0, 0, 0], max: [0.45, 0.4, 0.2] }, { min: [0.55, 0, 0], max: [1, 0.8, 0.2] }, { min: [0.45, 0, 0], max: [0.55, 0.2, 0.2] }],
  };
  // (minVolume: 74 cells, as 2 m^3 is at a 0.3 m cell)
  const held = g.liquid('held', [none, wall], { ...tank, air: { minVolume: 74 * 0.05 ** 3 } });
  const free = g.liquid('free', [none, wall], { ...tank, air: { apply: false, minVolume: 74 * 0.05 ** 3 } });
  const hL = 'detail.liquid.air.mean[0]', hR = 'detail.liquid.air.mean[1]';
  g.assert('air_holds_the_levels', held, {
    expect: [`within(1 - ${hL}.volume / 0.09, 0.4041, 0.025)`, `within(1 - ${hR}.volume / 0.09, 0.7959, 0.025)`], values: ['detail.liquid.air'],
  });
  g.assert('pressures_balance_the_head', held, {
    expect: [`approx(${hL}.dp - ${hR}.dp, 1000 * 9.81 * (${hL}.volume - ${hR}.volume) / 0.09, 0.1)`], values: ['detail.liquid.air.mean'],
  });
  g.assert('air_kept', held, {
    expect: ['approx(detail.liquid.air.mass.last, detail.liquid.air.made - detail.liquid.air.escaped - detail.liquid.air.lost, 1e-6)', 'detail.liquid.air.lost < 0.05 * detail.liquid.air.mass.first'],
    values: ['detail.liquid.air.mass', 'detail.liquid.air.made', 'detail.liquid.air.escaped', 'detail.liquid.air.lost'],
  });
  g.assert('levels_out_without_it', free, {
    expect: [`abs(${hL}.volume - ${hR}.volume) / 0.09 < 0.05`], values: ['detail.liquid.air.mean'],
  });
});
