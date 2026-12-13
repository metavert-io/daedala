// Erosion (the erode op): what must hold whatever the settings.
// - Thermal erosion alone cuts a steep cone back to the talus angle and no further, and moves material without losing any.
// - Hydraulic erosion keeps ground plus sediment exactly (the sediment travels through the same pipes as the water).
// - Rain on a closed bowl carries material from its sides into its bottom: the lowest point rises.
import { graph } from 'daedala';

export default graph('erosion', g => {
  const cone = g.heightfield('cone', { size: [20, 20], dx: 0.2, layers: { height: 'max(0, 6 - 1.7 * sqrt(x * x + z * z))' } });   // sides at 59 degrees
  const slumped = g.erode('slumped', cone, { iterations: 3000, rain: 0, talus: 35, thermalRate: 0.5 });
  g.assert('thermal_stops_at_talus', slumped, { expect: ['within(detail.erode.maxSlopeDeg, 35, 0.5)', 'approx(detail.erode.mass, detail.erode.mass0, 1e-5)', 'detail.erode.eroded > 10'], values: ['detail.erode'] });

  const hill = g.heightfield('hill', { size: [40, 40], dx: 0.25, layers: { height: '0.25 * (20 - x) + 1.5 * sin(z * 0.4) * cos(x * 0.3) + 0.3 * sin(x * 1.7 + z * 2.3)' } });
  const rained = g.erode('rained', hill, { iterations: 2000, rain: 0.01 });
  g.assert('hydraulic_keeps_mass', rained, { expect: ['approx(detail.erode.mass, detail.erode.mass0, 1e-5)', 'detail.erode.eroded > 1', 'detail.erode.deposited > 1'], values: ['detail.erode'] });

  const bowl = g.heightfield('bowl', { size: [30, 30], dx: 0.25, layers: { height: '0.01 * (x * x + z * z) + 0.2 * sin(x * 1.3) * sin(z * 1.1)' } });
  const filled = g.erode('filled', bowl, { iterations: 3000, rain: 0.01, thermalRate: 0.05 });
  g.assert('basin_fills', filled, { expect: ['fields.terrain.layers.height.min > 0.05', 'approx(detail.erode.mass, detail.erode.mass0, 1e-5)'], values: ['fields.terrain.layers.height.min', 'detail.erode.deposited'] });
});
