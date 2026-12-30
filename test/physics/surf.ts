// The surf zone (shallow's surf and sea.swell, ported from Swash).
// - Still water stays still: a beach at rest, its sea band forced by a swell of no height, the surf passes on: nothing moves,
//   no foam, no roller, the water kept.
// - A bore's speed against the shallow-water jump relation: Stoker's dam break onto wet ground (1957; h 1 m behind the dam,
//   0.1 m ahead, flat and frictionless). The exact solution: between the rarefaction and the bore the water stands
//   h_m = 0.3962 m deep and runs u_m = 2.321 m/s; the bore moves at S = h_m u_m / (h_m - h_0) = 3.105 m/s, which is the jump
//   relation's u_m + sqrt(g h_0 (h_m + h_0) / (2 h_m)) from the water behind it. At 2 s it stands at 6.210 m (taken where
//   the depth crosses the middle of the jump, 0.248 m). Tolerances (chosen): 2 % on its place (the solver captures a jump
//   over two or three cells of 5 cm), 1 % on the middle state, 5 % on the roller's speed: the surf zone measures it from the
//   solved water either side of the front by the jump relation, with Swash's 1.5 cm taken off the jump's height (expected
//   +2 % here).
// - Breaking swell turns white where it breaks and runs up, not in the sea's band; foam stays within Swash's bounds (0..2).
import { graph } from 'daedala';

export default graph('surf', g => {
  // a beach at rest: x from -35 (2.5 m deep) to 35, the shoreline at 25, a 6 m band along the seaward edge
  const beach = g.heightfield('beach', { size: [70, 2], dx: 0.1, layers: { height: 'max(0.05 * (x - 25), -2.5)', water: 'max(-height, 0)', sea: 'clamp((-29 - x) / 6, 0, 1) ** 2' } });
  const still = g.shallow('still', beach, { seconds: 20, manning: 0.02, surf: {}, sea: { layer: 'sea', level: 0, rate: 14, swell: { height: 0, period: 8, heading: 0 } } });
  g.assert('still_water_stays_still', still, {
    expect: ['fields.terrain.layers.speed.max < 1e-4', 'fields.terrain.layers.surfFoam.max < 1e-4', 'fields.terrain.layers.roller.max == 0', 'approx(detail.shallow.volume, detail.shallow.volume0, 1e-5)'],
    values: ['fields.terrain.layers.speed.max', 'fields.terrain.layers.surfFoam.max', 'fields.terrain.layers.roller.max', 'detail.shallow.volume', 'detail.shallow.volume0'],
  });

  // Stoker's dam break onto wet ground
  const tank = g.heightfield('tank', { size: [30, 0.2], dx: 0.05, layers: { height: 0, water: '0.1 + 0.9 * (x < 0)' } });
  const bore = g.shallow('bore', tank, { seconds: 2, fps: 60, manning: 0, surf: {} });
  const front = g.fieldwrangle('bore_front', bore, {
    reads: ['water', 'roller', 'rollerSpeed'], writes: ['mark'],
    code: ({ n, x, water, roller, rollerSpeed, mark, detail }) => {
      let xf = -99, best = -1, speed = 0;
      for (let i = 0; i < n; i++) { if (water[i] > 0.248) xf = Math.max(xf, x[i]); if (roller[i] > best) { best = roller[i]; speed = rollerSpeed[i]; } mark[i] = 0; }
      detail.front = xf; detail.rollerSpeed = speed; detail.rollerStrength = best;
    },
  });
  g.assert('bore_speed_jump_relation', front, { expect: 'approx(detail.front, 6.210, 0.02)', values: ['detail.front'] });
  g.assert('bore_middle_state', g.sample('bore_mid', bore, { positions: [[3, 0]], layers: ['water', 'u'] }), { expect: ['approx(point.water.mean, 0.3962, 0.01)', 'approx(point.u.mean, 2.321, 0.01)'], values: ['point.water.mean', 'point.u.mean'] });
  g.assert('roller_speed_jump_relation', front, { expect: ['approx(detail.rollerSpeed, 3.105, 0.05)', 'detail.rollerStrength > 0.5'], values: ['detail.rollerSpeed', 'detail.rollerStrength', 'detail.shallow.surf.fronts'] });
  g.assert('bore_turns_white', bore, { expect: ['fields.terrain.layers.surfFoam.max > 0.5', 'fields.terrain.layers.surfFoam.max <= 2'], values: ['fields.terrain.layers.surfFoam.max', 'fields.terrain.layers.bubbles.max'] });

  // breaking swell on the beach: white in the surf and the swash, not in the band
  const surfing = g.shallow('surfing', beach, { seconds: 40, manning: 0.02, surf: {}, sea: { layer: 'sea', level: 0, rate: 14, swell: { height: 0.6, period: 8, heading: 0 } } });
  const where = g.fieldwrangle('foam_where', surfing, { reads: ['surfFoam'], writes: ['inSurf', 'inBand'], code: ({ n, x, surfFoam, inSurf, inBand }) => { for (let i = 0; i < n; i++) { inSurf[i] = x[i] > -10 ? surfFoam[i] : 0; inBand[i] = x[i] < -29 ? surfFoam[i] : 0; } } });
  g.assert('surf_turns_white_where_it_breaks', where, {
    expect: ['fields.terrain.layers.inSurf.max > 0.3', 'fields.terrain.layers.surfFoam.max <= 2', 'fields.terrain.layers.inBand.max < 0.01', 'detail.shallow.surf.rollers > 0'],
    values: ['fields.terrain.layers.inSurf.max', 'fields.terrain.layers.inBand.max', 'fields.terrain.layers.surfFoam.max', 'detail.shallow.surf.rollers'],
  });
});
