// A dam break in 3D (the liquid op): a column of water 0.4 m wide and 0.6 m tall released at one end of a 1.6 m tank. It runs
// out, climbs the far wall in a thin sheet, falls back and sloshes.
// - Volume: every particle is kept, and the volume the liquid fills (density averaged over each cell's neighbours, capped at
//   rest) stays within 1 % of the start, through the impact on the far wall and the sheet falling back.
// - The front: between t = 0.2 and 0.4 s it runs faster than a wave on still water of the column's depth (c0 = sqrt(g h0) =
//   2.43 m/s) and slower than Ritter's ideal front, 2 c0 (no real front reaches it).
// Measured 2026-12-12 (dx 0.025, 49152 particles, about five substeps a frame, more at the impact): volume at least 99.77 %
// of the start; front speed 3.5 m/s (1.45 c0). Without the volume correction the same run loses 12 %.
import { graph } from 'daedala';

export default graph('liquid-dam', g => {
  const dam = g.liquid('dam', [], { min: [0, 0, 0], max: [1.6, 1.8, 0.4], dx: 0.025, seconds: 3, fps: 30, substeps: 2, fills: [{ min: [0, 0, 0], max: [0.4, 0.6, 0.4] }], track: true });
  g.assert('keeps_every_particle', dam, { expect: ['detail.liquid.particles == detail.liquid.series[0].particles', 'detail.liquid.left == 0'], values: ['detail.liquid.particles', 'detail.liquid.substeps'] });
  g.assert('keeps_its_volume', dam, { expect: ['detail.liquid.volumeMin > 0.99 * detail.liquid.volume0', 'detail.liquid.volumeMax < 1.01 * detail.liquid.volume0'], values: ['detail.liquid.volumeMin / detail.liquid.volume0', 'detail.liquid.densest'] });
  g.assert('front_between_c0_and_ritter', dam, { expect: ['(detail.liquid.series[12].max[0] - detail.liquid.series[6].max[0]) / 0.2 > sqrt(9.81 * 0.6)', '(detail.liquid.series[12].max[0] - detail.liquid.series[6].max[0]) / 0.2 < 2 * sqrt(9.81 * 0.6)'], values: ['(detail.liquid.series[12].max[0] - detail.liquid.series[6].max[0]) / 0.2 / sqrt(9.81 * 0.6)'] });
});
