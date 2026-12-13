// Cables against exact answers.
// Catenary: a chain 12 m long hung between supports 10 m apart at the same height takes the shape y = a cosh(x / a) with
// 12 = 2 a sinh(5 / a): a = 4.69542, so it sags 2.92344 m at the middle and 2.24202 m below the supports at x = +-2.5.
// Pendulum: a bob on a 1 m string released at 10 degrees swings with period T = 2 pi sqrt(L / g) (1 + th^2 / 16 + 11 th^4 / 3072)
// = 2.00989 s; it passes the bottom (x = 0) at T / 4 = 0.50247 s and again at 3 T / 4 = 1.50742 s, so at 0.502 s it is still
// 0.257 mm short of the bottom and at 1.507 s 0.229 mm short on the other side.
// Wind: drag pulling the bob toward a 3 m/s wind at 2 per second balances gravity at tan th = 2 x 3 / g: th = 31.45 degrees,
// bob at x = 0.52177 m, 0.85309 m below the pivot.
// Measured 2026-12-11: sag 2.9239 m (an 80-link chain), depth at x = 2.5 m 2.2418; pendulum 0.259 and -0.227 mm (period
// 2.00989 s); wind 0.52177, 0.85309. (In float32 the pendulum ran 1.3% slow: a substep's g h^2 was below its resolution.)
import { graph } from 'daedala';

export default graph('cables', g => {
  const chain = g.cables('catenary', g.line('span', { from: [-5, 10, 0], to: [5, 10, 0] }), { segments: 80, slack: 0.2, damping: 2, seconds: 30, substeps: 60, iterations: 10 });
  g.assert('chain_length', chain, { expect: 'detail.cables.maxStretch < 1e-4', values: ['detail.cables.maxStretch'] });
  g.assert('catenary_sag', chain, { expect: ['within(10 - bbox.min.y, 2.92344, 0.002)', 'point.v.maxLength < 1e-3'], values: ['10 - bbox.min.y', 'point.v.maxLength'] });
  const atX = g.wrangle('depth_at_quarter', chain, { reads: ['P'], code: ({ n, P, detail }) => {
    // the depth below the supports where the chain crosses x = 2.5 (between the two nodes either side)
    for (let i = 1; i < n; i++) if ((P[i * 3 - 3] - 2.5) * (P[i * 3] - 2.5) <= 0) { const t = (2.5 - P[i * 3 - 3]) / (P[i * 3] - P[i * 3 - 3]); detail.depth = 10 - (P[i * 3 - 2] + (P[i * 3 + 1] - P[i * 3 - 2]) * t); }
  } });
  g.assert('catenary_shape', atX, { expect: 'within(detail.depth, 2.24202, 0.005)', values: ['detail.depth'] });

  const th = 10 * Math.PI / 180, bob = g.line('pendulum', { from: [0, 2, 0], to: [Math.sin(th), 2 - Math.cos(th), 0] });
  const swing = (name: string, t: number) => g.cables(name, bob, { pinEnds: 'first', damping: 0, seconds: t, fps: 1000, substeps: 4 });
  g.assert('pendulum_quarter', swing('at_quarter', 0.502), { expect: 'within(point.P.max.x, 0.000257, 0.0005)', values: ['point.P.max.x'] });
  g.assert('pendulum_three_quarters', swing('at_three_quarters', 1.507), { expect: 'within(point.P.min.x, -0.000229, 0.0005)', values: ['point.P.min.x'] });

  const windy = g.cables('in_the_wind', g.line('hanging', { from: [0, 2, 0], to: [0, 1, 0] }), { pinEnds: 'first', drag: 2, wind: [3, 0, 0], damping: 1, seconds: 15 });
  g.assert('wind_angle', windy, { expect: ['within(point.P.max.x, 0.52177, 0.0005)', 'within(2 - bbox.min.y, 0.85309, 0.0005)'], values: ['point.P.max.x', '2 - bbox.min.y'] });
});
