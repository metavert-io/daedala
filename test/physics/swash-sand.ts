// Wet sand under the swash (shallow's sand, ported from Swash), on the sea check's beach (sea.ts): a 1:5 slope out of a sea
// held along its far edge.
// - Still water moves no sand: a lake at rest over sand leaves its bed untouched to the last bit (its flow is under Shields'
//   threshold everywhere: there is none).
// - Sand is conserved: waves run up and back for 40 s and move the bed by the Exner equation; the sand's volume is what it
//   was, to rounding.
// - The sand under the sea is soaked (moisture 1); the swash leaves the sand it reaches wetter than the band capillary rise
//   holds over the table, and the sand the waves never reach keeps the moisture capillary rise holds over its water table (Hallin et al. 2023, the drying branch of a beach's retention curve,
//   faded out between 0.45 and 0.9 m above it as Schmutz and Namikas 2018 measured the surface dry there).
// - Swash marks lie at the run-up's limit: the highest marked cell is within two cells of the highest the water reached.
import { graph } from 'daedala';

const band = (a: number) => {
  const sm = (e0: number, e1: number, v: number) => { const t = Math.min(1, Math.max(0, (v - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
  const ret = 0.0286 + 0.9714 * (1 + (3.5 * Math.max(a, 0)) ** 4.5) ** -0.42;
  return Math.min(ret, 0.9 + (0.7 - 0.9) * sm(0.015, 0.1, a)) * (1 - sm(0.45, 0.9, a));
};

export default graph('swash-sand', g => {
  // a lake at rest in a sandy basin: no sand moves
  const basin = g.heightfield('basin', { size: [8, 4], dx: 0.1, layers: { height: '0.05 * x * x - 0.5', water: 'max(-0.1 - height, 0)' } });
  const lake = g.shallow('lake', basin, { seconds: 5, sand: { table: -0.1 } });
  g.assert('still_water_moves_no_sand', lake, { expect: ['fields.terrain.layers.erosion.max == 0', 'fields.terrain.layers.erosion.min == 0', 'fields.terrain.layers.moisture.max <= 1'], values: ['fields.terrain.layers.erosion.max', 'fields.terrain.layers.erosion.min'] });

  // the beach, waves running up (as sea.ts's), with sand, foam and the record of where the water reached
  const beach = g.heightfield('beach', { size: [24, 4], dx: 0.2, layers: { height: '0.2 * x', water: 'max(-0.2 * x, 0)', sea: 'clamp((-10 - x) / 2 + 1, 0, 1)' } });
  const surf = g.shallow('surf', beach, { seconds: 40, manning: 0.02, record: true, foam: { life: 4 }, sand: { table: 'resting' }, sea: { layer: 'sea', level: 0, rate: 3, waves: { wind: 12, heading: 0, fetch: 20000, seed: 3 } } });
  g.assert('sand_is_conserved', surf, { expect: ['detail.shallow.sand.eroded > 0.01', 'within(detail.shallow.sand.volume, detail.shallow.sand.volume0, 1e-4 * detail.shallow.sand.eroded + 1e-6)'], values: ['detail.shallow.sand'] });
  const check = g.fieldwrangle('moisture_check', surf, { reads: ['wetTime', 'dryFor', 'moisture', 'height', 'table', 'marks'], writes: ['underSea', 'swashExcess', 'bandError', 'reachX', 'markX'], code: ({ n, x, wetTime, dryFor, moisture, height, table, marks, underSea, swashExcess, bandError, reachX, markX }) => {
    for (let i = 0; i < n; i++) {
      underSea[i] = wetTime[i] >= 39.9 ? moisture[i] : 1;
      swashExcess[i] = wetTime[i] > 0 && wetTime[i] < 39.9 ? moisture[i] - band(height[i] - table[i]) : 1;
      bandError[i] = dryFor[i] >= 9999 ? Math.abs(moisture[i] - band(height[i] - table[i])) : 0;   // (never covered at all)
      reachX[i] = wetTime[i] > 0 ? x[i] : -99;
      markX[i] = marks[i] > 0.05 ? x[i] : -99;
    }
  } });
  g.assert('the_sea_soaks_the_sand', check, { expect: ['fields.terrain.layers.underSea.min > 0.999'], values: ['fields.terrain.layers.underSea.min'] });
  g.assert('the_swash_wets_the_sand_it_reaches', check, { expect: ['fields.terrain.layers.swashExcess.min >= 0'], values: ['fields.terrain.layers.swashExcess.min', 'fields.terrain.layers.moisture.mean'] });
  g.assert('beyond_the_swash_the_capillary_band', check, { expect: ['fields.terrain.layers.bandError.max < 0.03'], values: ['fields.terrain.layers.bandError.max'] });
  g.assert('swash_marks_at_the_run_up_limit', check, { expect: ['fields.terrain.layers.markX.max > 0', 'within(fields.terrain.layers.markX.max, fields.terrain.layers.reachX.max, 0.4)'], values: ['fields.terrain.layers.markX.max', 'fields.terrain.layers.reachX.max', 'fields.terrain.layers.marks.max'] });
});
