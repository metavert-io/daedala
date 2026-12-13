// Liquid at rest (the liquid op): water 0.5 m deep in a closed tank stays still, its surface flat and at the height its
// volume gives, and its pressure hydrostatic, p = rho g (H - y), at every depth.
// Measured 2026-12-12 (dx 0.05, 23040 particles, 2 s): surface 0.5000 m (0.4996 to 0.5003 over 288 columns), 4659.76 Pa at
// y = 0.025 (rho g h = 4659.75), 2207.24 Pa at y = 0.275 (2207.25), fastest particle 5 mm/s.
import { graph } from 'daedala';

export default graph('liquid-rest', g => {
  const tank = g.liquid('tank', [], { min: [0, 0, 0], max: [1.2, 0.8, 0.6], dx: 0.05, seconds: 2, fps: 30, substeps: 2, fills: [{ min: [0, 0, 0], max: [1.2, 0.5, 0.6] }], probes: [[0.6, 0.025, 0.3], [0.6, 0.275, 0.3], [0.6, 0.475, 0.3]], track: true });
  g.assert('stays_still', tank, { expect: ['detail.liquid.series[60].fastest < 0.02', 'abs(detail.liquid.probe1.vy) < 0.005'], values: ['detail.liquid.series[60].fastest', 'detail.liquid.probe1'] });
  g.assert('surface_flat_at_its_volume', tank, { expect: ['within(detail.liquid.surface.mean, 0.5, 0.002)', 'detail.liquid.surface.max - detail.liquid.surface.min < 0.005'], values: ['detail.liquid.surface'] });
  g.assert('hydrostatic', tank, { expect: ['approx(detail.liquid.probe0.pressure, 1000 * 9.81 * (detail.liquid.surface.mean - 0.025), 0.005)', 'approx(detail.liquid.probe1.pressure, 1000 * 9.81 * (detail.liquid.surface.mean - 0.275), 0.005)', 'approx(detail.liquid.probe2.pressure, 1000 * 9.81 * (detail.liquid.surface.mean - 0.475), 0.03)'], values: ['detail.liquid.probe0.pressure', 'detail.liquid.probe1.pressure', 'detail.liquid.probe2.pressure', 'detail.liquid.pressure'] });
});
