// Bubbles and specks (the particles op's bubble and tracer modes).
// - Bubbles rise at the speed their size gives them: a 0.1 mm bubble by Stokes' law (2/9 rho g r^2 / mu: 2.2 cm/s), 2 mm ones
//   at about 24 cm/s, 8 mm ones as spherical caps (0.711 sqrt(g d): 28 cm/s).
// - Rising from 20 m to the last metre they swell as the pressure falls: radius times (P(20 m) / P(1 m))^(1/3) = 1.39.
// - Every bubble released under the surface reaches it and pops there.
// - Merging keeps the gas: what is left plus what popped is what was let out, though fewer bubbles carry it.
// - Specks in a current go with it and settle at their sinking speed.
import { graph } from 'daedala';

const g9 = 9.81, P0 = 101325, rho = 1025;
export default graph('bubbles', g => {
  // (a metre down: its radius 0.969 of its size at the surface)
  const tiny = g.particles('tiny', { mode: 'bubble', level: 1, seconds: 2, fps: 60, count: 500, emitters: [{ at: [0, 0, 0], spread: [0.5, 0, 0.5], burst: 300, size: [0.0001, 0.0001], life: [60, 60] }] });
  const rt = 1e-4 * Math.cbrt(P0 / (P0 + rho * g9 * 0.98));
  g.assert('tiny_rise_by_stokes', tiny, { expect: `approx(point.v.mean[1], ${2 / 9 * 1000 * g9 * rt * rt / 1e-3}, 0.03)`, values: ['point.v.mean'] });
  const mid = g.particles('mid', { mode: 'bubble', level: 100, seconds: 1, fps: 60, count: 500, emitters: [{ at: [0, 0, 0], spread: [0.5, 0, 0.5], burst: 300, size: [0.002, 0.002], life: [60, 60] }] });
  g.assert('millimetres_rise_at_24_cm_s', mid, { expect: 'approx(point.v.mean[1], 0.24, 0.02)', values: ['point.v.mean'] });
  const cap = g.particles('cap', { mode: 'bubble', level: 100, seconds: 0.5, fps: 60, count: 500, emitters: [{ at: [0, 0, 0], spread: [0.5, 0, 0.5], burst: 300, size: [0.008, 0.008], life: [60, 60] }] });
  // (at 100 m down the 8 mm bubble (its size at the surface) is 3.6 mm: the cap formula's speed for that)
  const r100 = 0.008 * Math.cbrt(P0 / (P0 + rho * g9 * 100));
  g.assert('caps_rise_by_davies_taylor', cap, { expect: `approx(point.v.mean[1], ${Math.max(0.711 * Math.sqrt(g9 * 2 * r100), 0.24)}, 0.03)`, values: ['point.v.mean', 'point.radius.mean'] });
  // a big one near the surface: 2 cm across, 0.711 sqrt(g d) = 31 cm/s
  const big = g.particles('big', { mode: 'bubble', level: 5, seconds: 0.5, fps: 60, count: 200, emitters: [{ at: [0, 0, 0], spread: [0.5, 0, 0.5], burst: 100, size: [0.01, 0.01], life: [60, 60] }] });
  const r5 = 0.01 * Math.cbrt(P0 / (P0 + rho * g9 * 4.9));
  g.assert('big_caps_faster', big, { expect: `approx(point.v.mean[1], ${0.711 * Math.sqrt(g9 * 2 * r5)}, 0.03)`, values: ['point.v.mean'] });
  // from 20 m up to the last metre: 19 m at 24 cm/s is about 80 s; give it 70 and look at those near 1 m
  const swell = g.particles('swell', { mode: 'bubble', level: 0, seconds: 74, fps: 20, count: 400, emitters: [{ at: [0, -20, 0], spread: [0.3, 0, 0.3], burst: 200, size: [0.0015, 0.0015], life: [200, 200] }] });
  g.assert('swell_as_they_rise', swell, { expect: [`approx(point.radius.mean / (0.0015 * ${Math.cbrt(P0 / (P0 + rho * g9 * 20))}), ${Math.cbrt((P0 + rho * g9 * 20) / (P0 + rho * g9 * 1))}, 0.06)`], values: ['point.radius.mean', 'point.P.mean', 'points'] });
  const pop = g.particles('pop', { mode: 'bubble', level: 0, seconds: 30, fps: 30, count: 600, emitters: [{ at: [0, -3, 0], spread: [1, 1, 1], burst: 500, size: [0.001, 0.004], life: [100, 100] }] });
  g.assert('all_pop_at_the_surface', pop, { expect: ['detail.particles.popped == 500', 'detail.particles.alive == 0'], values: ['detail.particles'] });
  const merge = g.particles('merge', { mode: 'bubble', level: 0, merge: true, seconds: 2, fps: 60, count: 3000, emitters: [{ at: [0, -5, 0], spread: [0.05, 0.05, 0.05], burst: 2000, size: [0.002, 0.002], life: [100, 100] }] });
  g.assert('merging_keeps_the_gas', merge, { expect: ['points < 1900', 'approx(detail.particles.gasAlive, detail.particles.gasEmitted, 0.01)'], values: ['points', 'detail.particles'] });
  const snow = g.particles('snow', { mode: 'tracer', flow: [0.3, 0, 0.1], sink: 0.01, seconds: 10, fps: 30, count: 500, emitters: [{ at: [0, 0, 0], burst: 400, life: [100, 100] }] });
  g.assert('specks_go_with_the_flow', snow, { expect: ['approx(point.P.mean[0], 3, 0.01)', 'approx(point.P.mean[2], 1, 0.01)', 'approx(point.P.mean[1], -0.1, 0.01)'], values: ['point.P.mean'] });
});
