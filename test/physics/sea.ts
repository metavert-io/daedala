// An open sea (shallow's sea): a beach sloping up out of a sea held along its far edge.
// - The tide comes in: half a 2 m range over a quarter of its 120 s period lifts the sea 1 m; on a 1:5 slope the waterline
//   moves about 5 m up the beach.
// - A tide pool: a basin in a ledge above low water fills when the tide overtops its rim and keeps its water, brim-full, when
//   the tide goes out again; the ledge around it dries.
// - Waves: with a sea running (wind 12 m/s) the water runs up past the still waterline (the record shows where it reached).
// - Foam: the same surf turns white where it breaks and runs up the beach, not out in the sea's band, never above 1.
import { graph } from 'daedala';

export default graph('sea', g => {
  // the beach: x from -12 (the sea, 2.4 m deep at mean level) to 12 (2.4 m up); the sea band is the first 2 m
  const beach = g.heightfield('beach', { size: [24, 4], dx: 0.2, layers: { height: '0.2 * x', water: 'max(-0.2 * x, 0)', sea: 'clamp((-10 - x) / 2 + 1, 0, 1)' } });
  const rising = g.shallow('rising', beach, { seconds: 30, manning: 0.02, sea: { layer: 'sea', level: 0, tide: [2, 120], rate: 3 } });
  const shore = g.fieldwrangle('shoreline', rising, { reads: ['water'], writes: ['wetx'], code: ({ n, x, water, wetx }) => { for (let i = 0; i < n; i++) wetx[i] = water[i] > 0.01 ? x[i] : -99; } });
  g.assert('tide_floods_the_beach', shore, { expect: ['approx(fields.terrain.layers.wetx.max, 5, 0.12)', 'approx(detail.shallow.sea.levelEnd, 1, 1e-6)'], values: ['fields.terrain.layers.wetx.max', 'detail.shallow.sea'] });

  // the pool: a ledge from x = 1.5 to 6, 0.75 m above mean water and rising gently inland, with a basin 0.5 m deep in it; the
  // basin's lowest rim (seaward, 0.78 m) is what it keeps its water to (0.44 to 0.47 m deep)
  const ledge = g.heightfield('ledge', { size: [24, 4], dx: 0.2, layers: { height: '0.2 * x + (x > 1.5 && x < 6) * (0.75 + 0.03 * (x - 1.5) - 0.2 * x) - 0.5 * (abs(x - 3.5) < 1 && abs(z) < 1)', water: 'max(-0.2 - height, 0)', sea: 'clamp((-10 - x) / 2 + 1, 0, 1)' } });
  const cycle = g.shallow('tide_cycle', ledge, { seconds: 120, manning: 0.02, sea: { layer: 'sea', level: -0.2, tide: [2.4, 120], rate: 3 } });
  const pool = g.fieldwrangle('pool_check', cycle, { reads: ['water', 'height'], writes: ['inPool', 'onLedge'], code: ({ n, x, z, water, inPool, onLedge }) => {
    for (let i = 0; i < n; i++) { const inside = Math.abs(x[i] - 3.5) < 0.9 && Math.abs(z[i]) < 0.9; inPool[i] = inside ? water[i] : 1; onLedge[i] = (x[i] > 4.7 && x[i] < 5.9) ? water[i] : 0; }
  } });
  g.assert('pool_fills_and_keeps_its_water', pool, { expect: ['fields.terrain.layers.inPool.min > 0.4', 'fields.terrain.layers.onLedge.max < 0.02'], values: ['fields.terrain.layers.inPool.min', 'fields.terrain.layers.onLedge.max', 'detail.shallow.sea.levelEnd'] });

  // waves running up: wind 12 m/s, the record of where the water reached
  const surf = g.shallow('surf', beach, { seconds: 40, manning: 0.02, record: true, sea: { layer: 'sea', level: 0, rate: 3, waves: { wind: 12, heading: 0, fetch: 20000, seed: 3 } } });
  const reach = g.fieldwrangle('runup', surf, { reads: ['wetTime'], writes: ['reached'], code: ({ n, x, wetTime, reached }) => { for (let i = 0; i < n; i++) reached[i] = wetTime[i] > 0 ? x[i] : -99; } });
  const white = g.shallow('surf_foam', beach, { seconds: 40, manning: 0.02, foam: { life: 4 }, sea: { layer: 'sea', level: 0, rate: 3, waves: { wind: 12, heading: 0, fetch: 20000, seed: 3 } } });
  const where = g.fieldwrangle('foam_where', white, { reads: ['foam'], writes: ['inSurf', 'inBand'], code: ({ n, x, foam, inSurf, inBand }) => { for (let i = 0; i < n; i++) { inSurf[i] = x[i] > -4 ? foam[i] : 0; inBand[i] = x[i] < -11 ? foam[i] : 0; } } });
  g.assert('surf_turns_white_where_it_breaks', where, { expect: ['fields.terrain.layers.inSurf.max > 0.3', 'fields.terrain.layers.foam.max <= 1', 'fields.terrain.layers.inBand.max < 0.05'], values: ['fields.terrain.layers.inSurf.max', 'fields.terrain.layers.inBand.max', 'fields.terrain.layers.foam.max'] });
  g.assert('waves_run_up_the_beach', reach, { expect: ['fields.terrain.layers.reached.max > 0.5', 'detail.shallow.sea.Hs > 0.6'], values: ['fields.terrain.layers.reached.max', 'detail.shallow.sea'] });
});
