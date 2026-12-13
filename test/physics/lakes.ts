// Lakes from priority-flood (the hydrology op), against an answer known beforehand.
// A crater: a bowl (h = 0.002 r^2) inside a rim 20 m high, falling away outside, with a notch cut through the rim along +x
// whose floor is h = 15 + 0.05 |z|. Water filling the bowl rises until it spills through the notch at its lowest point,
// the cells either side of z = 0 (cell centres at z = +-1 m): the lake must stand at exactly 15.05 m, spill at the notch,
// and hold. Then that lake is handed to the shallow-water solver: still water at the spill level stays still (no current
// out of nothing, and none through the notch) and keeps its volume.
// Also: rivers' bankfull width and depth follow Leopold's hydraulic geometry from their flow.
import { graph } from 'daedala';

export default graph('lakes', g => {
  const crater = g.heightfield('crater', { size: [400, 400], dx: 2, layers: {
    height: 'min(min(0.002 * (x * x + z * z), 20 - 0.1 * (sqrt(x * x + z * z) - 100)), 15 + 0.05 * abs(z) + 1000 * (x < 50))',
  } });
  const water = g.hydrology('water', crater, { rain: 1000, minQ: 1e-4 });
  g.assert('lake_at_spill_level', water, { expect: ['detail.hydrology.lakeCount == 1', 'within(detail.hydrology.lakes[0].level, 15.05, 1e-4)', 'detail.hydrology.lakes[0].outlet[0] > 45', 'within(detail.hydrology.lakes[0].outlet[1], 0, 2)'], values: ['detail.hydrology.lakes'] });
  // (every cell under the fill, the lake's shallow edge too, or the edge would be a step the water runs into)
  const filled = g.fieldwrangle('fill_it', water, { reads: ['filled', 'height'], writes: ['water'], code: ({ n, filled: f, height, water: w }) => { for (let i = 0; i < n; i++) w[i] = Math.max(0, f[i] - height[i]); } });
  const still = g.shallow('still', filled, { seconds: 20, manning: 0.03 });
  g.assert('lake_holds', still, { expect: ['fields.terrain.layers.speed.max < 1e-3', 'approx(detail.shallow.volume, detail.shallow.volume0, 1e-5)'], values: ['fields.terrain.layers.speed.max', 'detail.shallow.volume'] });

  // a valley with a river: width and depth per point from its flow, w = 4.0 (4Q)^0.5, d = 0.35 (4Q)^0.4; the flow at the
  // mouth is all the rain that runs off the valley (4 x 2 km, 1500 mm/yr, 60% runs off)
  const valley = g.heightfield('valley', { size: [4000, 2000], dx: 20, layers: { height: '0.01 * (x + 2000) + 0.05 * abs(z)' } });
  const river = g.hydrology('river', valley, { rain: 1500, runoff: 0.6, minQ: 0.05, edges: false, seaLevel: 0.5 });
  const geom = g.wrangle('geometry_error', river, {
    reads: ['Q', 'width', 'depth'],
    code: ({ n, Q, width, depth, detail }) => {
      let worst = 0, qmax = 0;
      for (let i = 0; i < n; i++) { if (Q[i] <= 0) continue; qmax = Math.max(qmax, Q[i]); worst = Math.max(worst, Math.abs(width[i] - 4 * Math.sqrt(4 * Q[i])) / width[i], Math.abs(depth[i] - 0.35 * Math.pow(4 * Q[i], 0.4)) / depth[i]); }
      detail.geometry = { worst, qmax };
    },
  });
  g.assert('hydraulic_geometry', geom, { expect: ['detail.geometry.worst < 1e-5', 'within(detail.geometry.qmax, 4000 * 2000 * 1.5 * 0.6 / 3.15576e7, 0.01)'], values: ['detail.geometry', 'detail.hydrology.rivers'] });
});
