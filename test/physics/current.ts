// A current in water (the smoke op with water and a current).
// - Through an empty box it stays the current: every component of the mean velocity, at an angle too, and nothing faster.
// - Squeezed to half the width past a block it runs twice as fast across the gap (continuity: the same water through half
//   the width).
// - Behind a coral head (a sphere given as a signed-distance volume) it slows and eddies; beside it it is faster.
// - With drag over the ground it is slower near the bottom than above.
import { graph } from 'daedala';

export default graph('current', g => {
  const empty = g.smoke('empty', { min: [0, 0, 0], max: [16, 4, 8], dx: 0.5, water: true, current: [0.5, 0], seconds: 8, fps: 20 });
  g.assert('stays_the_current', empty, { expect: ['approx(detail.smoke.meanVelocity[0], 0.5, 0.01)', 'within(detail.smoke.meanVelocity[1], 0, 0.005)', 'detail.smoke.maxSpeed < 0.53'], values: ['detail.smoke.meanVelocity', 'detail.smoke.maxSpeed', 'detail.smoke.maxDivergence'] });
  const angled = g.smoke('angled', { min: [0, 0, 0], max: [12, 4, 12], dx: 0.5, water: true, current: [0.3, -0.4], seconds: 8, fps: 20 });
  g.assert('at_an_angle', angled, { expect: ['approx(detail.smoke.meanVelocity[0], 0.3, 0.02)', 'approx(detail.smoke.meanVelocity[2], -0.4, 0.02)'], values: ['detail.smoke.meanVelocity'] });

  // a channel 8 m wide with a block filling half its width for 6 m: the gap carries the whole flow
  const block = g.box('block', { size: [6, 6, 4], center: [15, 2, 2] });
  const gap = [4.25, 4.75, 5.25, 5.75, 6.25, 6.75, 7.25, 7.75].map(z => [15, 2, z]);
  const squeeze = g.smoke('squeeze', [g.points('none', { positions: [] }), block], { min: [0, 0, 0], max: [30, 4, 8], dx: 0.5, water: true, current: [0.4, 0], seconds: 12, fps: 20, probes: [...gap, [4, 2, 4]] });
  const across = gap.map((_, q) => `detail.smoke.probes[${q}].mean[0]`).join(' + ');
  g.assert('twice_as_fast_through_half_the_gap', squeeze, { expect: [`approx((${across}) / 8, 0.8, 0.05)`, 'approx(detail.smoke.probes[8].mean[0], 0.4, 0.05)'], values: [`(${across}) / 8`, 'detail.smoke.probes[3].mean', 'detail.smoke.probes[8].mean'] });

  // a coral head 2 m across on the floor of a 4 m deep channel
  const head = g.sdf('head', g.sphere('head_mesh', { radius: 1.2, center: [8, 0.4, 4], rows: 24, cols: 48 }), { dx: 0.25, box: [[0, 0, 0], [24, 4, 8]] });
  const wake = g.smoke('wake', [g.points('none2', { positions: [] }), head], { min: [0, 0, 0], max: [24, 4, 8], dx: 0.25, water: true, current: [0.5, 0], seconds: 16, fps: 30, turbulence: 0.02, probes: [[10.6, 1, 4.1], [8, 1, 6.3], [3, 1, 4]] });
  g.assert('slows_and_eddies_behind_a_head', wake, { expect: ['detail.smoke.probes[0].mean[0] < 0.3', 'detail.smoke.probes[0].std[2] > 0.01 || detail.smoke.probes[0].std[0] > 0.01', 'detail.smoke.probes[1].mean[0] > 0.5'], values: ['detail.smoke.probes[0].mean', 'detail.smoke.probes[0].std', 'detail.smoke.probes[1].mean', 'detail.smoke.solid'] });

  // drag over a flat floor (a height field just above the box's bottom)
  const floor = g.heightfield('floor', { size: [16, 8], center: [8, 4], dx: 0.5, layers: { height: 0.5 } });
  const shear = g.smoke('shear', [g.points('none3', { positions: [] }), floor], { min: [0, 0, 0], max: [16, 4, 8], dx: 0.5, water: true, current: [0.5, 0], wallDrag: 0.4, seconds: 10, fps: 20, probes: [[10, 0.75, 4], [10, 3.25, 4]] });
  g.assert('slower_over_the_ground', shear, { expect: ['detail.smoke.probes[0].mean[0] < 0.8 * detail.smoke.probes[1].mean[0]', 'detail.smoke.probes[0].mean[0] > 0.2 * detail.smoke.probes[1].mean[0]'], values: ['detail.smoke.probes[0].mean', 'detail.smoke.probes[1].mean'] });
});
