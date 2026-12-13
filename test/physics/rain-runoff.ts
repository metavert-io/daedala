// Rain running off a sloped plane, against the kinematic-wave solution for sheet flow.
// A plane 20 m long falls 2 cm per metre (S = 0.02), Manning's n = 0.015 (smooth asphalt). Rain falls at i = 100 mm/h
// (2.78e-5 m/s) over all of it; a drain along the bottom edge takes the water away. Once steady, the drains take exactly
// rain x area, and x metres down the slope the sheet carries q = i x per metre of width at depth h = (q n / sqrt(S))^(3/5):
// 1.86 mm at x = 9.5 m and 2.67 mm at x = 18 m.
// Measured 2026-12-11: 1.879 and 2.750 mm; drains 0.0022244 against 0.0022222 m^3/s of rain. (Before friction was applied
// below 1 cm of depth, the sheet ran four times too thin.)
import { graph } from 'daedala';

export default graph('rain-runoff', g => {
  const plane = g.heightfield('plane', { size: [20, 4], dx: 0.25, layers: { height: '-0.02 * (x + 10)', drains: 'x > 9.75' } });
  const run = g.shallow('runoff', plane, { seconds: 400, manning: 0.015, rain: 100, drain: { layer: 'drains' } });
  g.assert('drains_take_the_rain', run, { expect: 'approx(detail.shallow.drainRate, detail.shallow.rainInflow, 0.005)', values: ['detail.shallow.drainRate', 'detail.shallow.rainInflow'] });
  const at = (name: string, x: number) => g.sample(name, run, { line: { from: [x, -1.5], to: [x, 1.5], count: 7 }, layers: ['water'] });
  g.assert('sheet_depth_mid', at('mid', -0.5), { expect: 'approx(point.water.mean, 0.00186, 0.05)', values: ['point.water.mean'] });
  g.assert('sheet_depth_low', at('low', 8), { expect: 'approx(point.water.mean, 0.00267, 0.05)', values: ['point.water.mean'] });
});
