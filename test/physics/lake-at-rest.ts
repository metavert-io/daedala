// A lake at rest stays at rest: still water over an uneven bed, with an island poking out, must not start to flow.
// Schemes that balance the pressure and bed-slope terms badly make currents out of nothing here (the "C-property",
// Bermudez and Vazquez 1994). The water is also conserved exactly by the finite-volume update, apart from rounding.
import { graph } from 'daedala';

export default graph('lake-at-rest', g => {
  const lake = g.heightfield('lake', {
    size: [4, 4], dx: 0.05,
    layers: { height: '0.3 * exp(-((x - 0.4)^2 + z^2) / 0.3) + 0.05 * sin(2 * x) * cos(3 * z) + 0.05', water: 'max(0.2 - height, 0)' },
  });
  const sim = g.shallow('still', lake, { seconds: 2, manning: 0 });
  const sim1 = g.shallow('still_order1', lake, { seconds: 2, manning: 0, order: 1 });
  g.assert('island_and_lake', lake, { expect: ['fields.terrain.layers.height.max > 0.3', 'fields.terrain.layers.water.max > 0.1'] });
  g.assert('stays_at_rest', sim, { expect: 'fields.terrain.layers.speed.max < 1e-4', values: ['fields.terrain.layers.speed.max', 'detail.shallow.substeps'] });
  g.assert('water_kept', sim, { expect: 'approx(detail.shallow.volume, detail.shallow.volume0, 1e-5)', values: ['detail.shallow.volume', 'detail.shallow.volume0'] });
  g.assert('order1_stays_at_rest', sim1, { expect: ['fields.terrain.layers.speed.max < 1e-4', 'approx(detail.shallow.volume, detail.shallow.volume0, 1e-5)'], values: ['fields.terrain.layers.speed.max'] });
});
