// A liquid region's sea sides above the sea's surface (src/solvers/liquid-ocean.js): water standing higher than the sea at a
// side leaves through it, as it would run on into the sea or off the rock, where before the side held it like a wall. A
// region's box often cuts through rock the sea washes over (a stack's top, a ledge), and water running off it heaped up
// along the side as a ridge; and a region in big waves kept the water its crests brought in above the sea, its level
// standing a hand's breadth over the sea's for good (by a pier: 0.15 m in a gale, 0.3 m by the sides).
// - A ledge sloping down to the box's x1 side, 0.5 m over a calm sea at the far end, 0.32 m at the side, with a block of
//   water on it: it runs down the ledge and out through the side.
// And the start of a run at sea (the liquid op's sea.spinup): the box starts filled flat to the sea's mean level whatever
// the waves are doing then, so a cache's first frames stood up to half a wave's height off the sea (a raised slab, drawn
// over the sea as a tray). Run a few seconds first, the first frame kept is settled into the waves.
// - A slab of the sea, every side and the floor at sea, a regular wave 0.8 m high and 4 s long, its first frame kept in a
//   trough: with no spin-up and with three seconds of it.
// Measured 2026-12-12 (three runs): the probe a cell over the ledge by the side reads 0.03 to 0.09 of rest at the end (0.40
// with the side as a wall, the water pooled against it); 2408 to 2433 particles gone through the sides (433 as a wall). The
// slab's first frame stands 0.40 m over the sea's trough with no spin-up, 0.03 m over it after three seconds.
import { graph } from 'daedala';

export default graph('liquid-sea-sides', g => {
  // the ledge from x = 0 to past the box's x1 side (x = 1.2), falling 1 in 6 toward it; deep water for x < 0
  const ledge = g.heightfield('ledge', { size: [3, 2], dx: 0.04, center: [0, 0], layers: { height: '(x > 0) * (0.5 - x / 6) + (x <= 0) * -2' } });
  const runs = g.liquid('runs_off', [g.points('nothing', { positions: [] }), ledge], {
    min: [-1.2, -0.8, -0.8], max: [1.2, 1.2, 0.8], dx: 0.08, seconds: 3, fps: 60, substeps: 1, maxSubsteps: 4, pressure: 'multigrid', cycles: 3,
    fills: [{ min: [-1.2, -0.8, -0.8], max: [1.2, 0, 0.8] }, { min: [0.25, 0.48, -0.5], max: [0.75, 0.88, 0.5] }],
    sea: { waves: { height: 0.02, period: 3 }, sides: ['x0', 'x1', 'z0', 'z1', 'y0'], settle: 1 },
    probes: [[1.12, 0.36, 0]],
  });
  g.assert('water_runs_out_through_the_side', runs, { expect: ['detail.liquid.probe0.density < 0.3'], values: ['detail.liquid.probe0', 'detail.liquid.left'] });

  // the slab: its first frame (the sea's clock at 2 s: the trough at the box) with and without a spin-up
  const slab = (name, spinup) => g.liquid(name, [], { min: [-1.2, -1.5, -1.2], max: [1.2, 1.2, 1.2], dx: 0.12, seconds: 0.5, fps: 60, substeps: 1, maxSubsteps: 4, pressure: 'multigrid', cycles: 3,
    sea: { waves: { height: 0.8, period: 4 }, sides: ['x0', 'x1', 'z0', 'z1', 'y0'], time: 2, spinup } });
  g.assert('unsettled_without_a_spinup', slab('no_spinup', 0), { expect: ['detail.liquid.sea.start.mean > 0.25'], values: ['detail.liquid.sea.start'] });
  g.assert('settled_after_a_spinup', slab('spinup', 3), { expect: ['abs(detail.liquid.sea.start.mean) < 0.06', 'detail.liquid.sea.start.at == 3'], values: ['detail.liquid.sea.start'] });
});
