// Floating in the liquid (the liquid op's third input, two-way with Rapier): a slab 0.5 x 0.24 x 0.5 m dropped into a tank
// of water 0.5 m deep (1.2 x 1.2 m) settles, flat, at the draft Archimedes gives, from the water's own pressure on it (not a
// formula): half its height under at 500 kg/m^3, a quarter at 250. The water it pushes aside raises the level by its draft x
// 0.25 m^2 / 1.44 m^2. (A slab, not a cube: a cube of a density between 0.21 and 0.79 of water's rolls onto an edge.)
// - 500 kg/m^3: draft 0.12 m, level 0.5 + 0.03 / 1.44 = 0.5208 m; the slab's centre at 0.5208.
// - 250 kg/m^3: draft 0.06 m, level 0.5 + 0.015 / 1.44 = 0.5104 m; centre at 0.5104 - 0.06 + 0.12 = 0.5704.
// The tank sloshes for long after the drop (nothing in it is viscous) and the slab rides it, so its height is averaged over
// the second half of the run. The push comes a frame late; the slab carries half the water it displaces as extra, weightless
// inertia (addedMass), without which the light one's bobbing grows.
// Measured 2026-12-12 (dx 0.04): mean centre 0.5195 m (500 kg/m^3; 1.3 mm off) and 0.5724 m (250; 2 mm off), tilt under 0.02.
import { graph } from 'daedala';

export default graph('liquid-float', g => {
  const none = g.points('none', { positions: [] });   // (no starting liquid from geometry, no obstacles)
  const tank = { min: [0, 0, 0], max: [1.2, 1.0, 1.2], dx: 0.04, seconds: 10, fps: 30, substeps: 2, fills: [{ min: [0, 0, 0], max: [1.2, 0.5, 1.2] }] };
  const slab = (name: string) => g.box(name, { size: [0.5, 0.24, 0.5], center: [0.6, 0.64, 0.6] });
  const half = g.liquid('half', [none, none, slab('slab')], { ...tank, bodyDensity: 500 });
  g.assert('floats_half_under', half, { expect: ['within(detail.liquid.body0.meanY, 0.5208, 0.01)', 'abs(detail.liquid.body0.qx) < 0.05', 'abs(detail.liquid.body0.qz) < 0.05'], values: ['detail.liquid.body0'] });
  const quarter = g.liquid('quarter', [none, none, slab('light_slab')], { ...tank, bodyDensity: 250 });
  g.assert('floats_a_quarter_under', quarter, { expect: ['within(detail.liquid.body0.meanY, 0.5704, 0.01)', 'abs(detail.liquid.body0.qx) < 0.05', 'abs(detail.liquid.body0.qz) < 0.05'], values: ['detail.liquid.body0'] });
});
