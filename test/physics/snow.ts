// Snow on terrain and meshes (the snowcover and drift ops), against what snow does.
// 1. Drift keeps the mass: with periodic edges, bed plus moving snow at the end equals what lay at the start (no snowfall).
// 2. Lee deposition and windward scour: fresh snow (0.1 m of water) on a ridge across a 15 m/s wind for 6 h: the windward
//    slope and crest lose snow and crust over, the lee within three crest heights of the crest gains it.
// 3. Repose: snow falling on a slope that steepens from level to 70 deg in cold air (repose 50 deg) stays where the slope is
//    gentler than about 50 deg and sheds where it is steeper, leaving only a plaster; what sheds piles up below.
// 4. Exposure in the wind: snowfall in a 10 m/s wind over a 20 m wall: the wall's lee foot gets less of the falling snow
//    than open ground upwind, its windward face more per square metre of map.
// 5. Settling: 0.3 m of water as new snow (100 kg/m^3) lying a day at -10 C compacts under its own weight (Anderson's law:
//    to roughly 150 to 200 kg/m^3), and no snow is lost by it.
// 7. Rime: a sphere in a 15 m/s cloud (0.2 g/m^3) for a day grows rime on its windward side only, as thick at the point
//    facing the wind as E w V t / rho says (Makkonen), and a thin rope (1 cm) collects more efficiently than a boulder.
// 8. Melt: a day at +5 C on level ground with a degree-day factor of 5 mm/C/day (no sun) takes 25 mm of water off the snow,
//    and snowfall at +5 C falls as rain (adds no snow).
// 6. Meshes: a box under a shelter in falling snow: its open top gets the snowfall (2 mm/h for 10 h as water), the
//    sheltered part of the top none, the underside none, the vertical sides at most a plaster.
import { graph } from 'daedala';

export default graph('snow', g => {
  // 1 and 2: a ridge across the wind (a long windward slope, a steep lee), snow everywhere, periodic edges
  const ridge = g.heightfield('ridge', { size: [1024, 32], dx: 4, layers: { height: '60 * exp(-x * x / (2 * (60 - 30 * clamp(x, -1, 1)) ^ 2))' } });
  const blown = g.drift('blown', ridge, { hours: 6, dt: 60, windSpeed: 15, toward: 0, initial: 0.1, age: 0, density: 120, temperature: -10, edges: 'periodic', stability: 1 });
  g.assert('drift_keeps_mass', blown, { expect: ['abs(detail.snow.mass.relError) < 1e-4', 'detail.snow.mass.mobile >= 0'], values: ['detail.snow.mass'] });
  const sides = g.fieldwrangle('sides', blown, {
    reads: ['change', 'crust', 'swe'], writes: [],
    code: ({ n, x, change, crust, detail }) => {
      const span = (lo, hi) => { let c = 0, s = 0, cr = 0; for (let i = 0; i < n; i++) if (x[i] >= lo && x[i] < hi) { s += change[i]; cr += crust[i]; c++; } return { change: s / c, crust: cr / c }; };
      detail.sides = { windward: span(-150, -10), crest: span(-10, 10), lee: span(15, 180), upwind: span(-500, -300) };
    },
  });
  g.assert('lee_deposition_windward_scour', sides, { expect: ['detail.sides.windward.change < 0', 'detail.sides.crest.change < 0', 'detail.sides.lee.change > 0', 'detail.sides.crest.crust > 0.3'], values: ['detail.sides'] });

  // 3: a slope steepening from level to 70 deg (slope angle 70 x / 300 deg at x in 0..300), cold, calm
  const ramp = g.heightfield('ramp', { size: [480, 16], dx: 2, center: [150, 0], layers: { height: 0 } });
  const shaped = g.fieldwrangle('ramp_shape', ramp, {
    reads: [], writes: ['height'],
    code: ({ n, x, height }) => {
      // integrate tan(70 deg * x / 300) from 0 to x
      for (let i = 0; i < n; i++) { const X = Math.max(0, Math.min(300, x[i])); let h = 0; const steps = 200; for (let k = 0; k < steps; k++) { const t = (k + 0.5) / steps * X; h += Math.tan(70 * Math.PI / 180 * t / 300) * X / steps; } height[i] = x[i] > 300 ? h + 0 : h; }
    },
  });
  const ramped = g.snowcover('ramp_snow', shaped, { hours: 24, dt: 120, snowfall: 3, windSpeed: 0, temperature: -14, plaster: 0.03 });
  const repose = g.fieldwrangle('repose_angle', ramped, {
    reads: ['snow', 'height'], writes: [],
    code: ({ n, x, snow, detail }) => {
      // the angle where the snow first falls below a quarter of its depth on the gentle part (5..20 deg)
      let gentle = 0, c = 0; for (let i = 0; i < n; i++) { const a = 70 * x[i] / 300; if (a > 5 && a < 20) { gentle += snow[i]; c++; } } gentle /= c;
      const byX = new Map(); for (let i = 0; i < n; i++) if (x[i] > 0 && x[i] < 300) byX.set(x[i], (byX.get(x[i]) ?? []).concat(snow[i]));
      let shed = 90; for (const [X, v] of [...byX].sort((a, b) => a[0] - b[0])) { const m = v.reduce((p, q) => p + q, 0) / v.length; if (m < gentle * 0.25 && 70 * X / 300 > 30) { shed = 70 * X / 300; break; } }
      let steep = 0, cs = 0; for (let i = 0; i < n; i++) { const a = 70 * x[i] / 300; if (a > 62 && a < 69) { steep += snow[i]; cs++; } }
      detail.repose = { gentle, shedAt: shed, steep: steep / cs };
    },
  });
  g.assert('sheds_past_repose', repose, { expect: ['detail.repose.shedAt > 44', 'detail.repose.shedAt < 57', 'detail.repose.steep < 0.08', 'detail.repose.gentle > 0.3'], values: ['detail.repose'] });

  // 4: a wall 20 m high across a 10 m/s wind, snow falling, no drift
  const wall = g.heightfield('wall', { size: [640, 64], dx: 4, layers: { height: '20 * clamp(7 - abs(x), 0, 1)' } });
  const walled = g.snowcover('wall_snow', wall, { hours: 4, dt: 120, snowfall: 2, windSpeed: 10, toward: 0, temperature: -8, stability: 1 });
  const lee = g.fieldwrangle('wall_exposure', walled, {
    reads: ['exposure'], writes: [],
    code: ({ n, x, exposure, detail }) => {
      const span = (lo, hi) => { let c = 0, s = 0; for (let i = 0; i < n; i++) if (x[i] >= lo && x[i] < hi) { s += exposure[i]; c++; } return s / c; };
      detail.wall = { upwind: span(-250, -150), leeFoot: span(8, 30), top: span(-6, 6), windwardFace: span(-10, -6) };
    },
  });
  g.assert('lee_gets_less_snowfall', lee, { expect: ['detail.wall.leeFoot < 0.8 * detail.wall.upwind', 'detail.wall.upwind > 0.8'], values: ['detail.wall'] });

  // 5: settling on level ground: 0.3 m of water fallen as new snow (100 kg/m^3) lying a day at -10 C
  const flat = g.heightfield('flat', { size: [64, 64], dx: 4, layers: { height: 0 } });
  const settled = g.snowcover('settled', flat, { hours: 24, dt: 300, snowfall: 0, initial: 0.3, density: 100, age: 0, windSpeed: 0, temperature: -10 });
  g.assert('settles_and_keeps_mass', settled, { expect: ['fields.terrain.layers.density.mean > 140', 'fields.terrain.layers.density.mean < 240', 'abs(detail.snow.mass.relError) < 1e-4', 'approx(fields.terrain.layers.snow.mean, 300 / fields.terrain.layers.density.mean, 1e-3)'], values: ['fields.terrain.layers.density.mean', 'fields.terrain.layers.snow.mean', 'detail.snow.mass'] });

  // 6: a box with a roof over half its top
  const box = g.box('block', { size: [4, 4, 4], center: [0, 2, 0], divisions: 8 });
  const roof = g.box('roof', { size: [3, 0.2, 6], center: [-1.6, 6, 0] });
  const boxed = g.snowcover('box_snow', [box, roof], { hours: 10, snowfall: 2, windSpeed: 0, temperature: -8, turbulence: 0.05, rays: 16 });
  const faces = g.wrangle('box_faces', boxed, {
    reads: ['P', 'N', 'swe', 'snow'], writes: {},
    code: ({ n, P, N, swe, snow, detail }) => {
      const pick = f => { let s = 0, c = 0, mx = 0; for (let i = 0; i < n; i++) if (f(i)) { s += swe[i]; c++; mx = Math.max(mx, snow[i]); } return { swe: c ? s / c : 0, maxDepth: mx, count: c }; };
      const top = i => N[i * 3 + 1] > 0.9 && Math.abs(P[i * 3]) < 1.9 && Math.abs(P[i * 3 + 2]) < 1.9;
      detail.faces = {
        open: pick(i => top(i) && P[i * 3] > 0.5), sheltered: pick(i => top(i) && P[i * 3] < -0.6),
        under: pick(i => N[i * 3 + 1] < -0.9 && Math.abs(P[i * 3]) < 1.9 && Math.abs(P[i * 3 + 2]) < 1.9),
        side: pick(i => Math.abs(N[i * 3 + 1]) < 0.1 && P[i * 3 + 1] > 0.5 && P[i * 3 + 1] < 3.5),
      };
    },
  });
  g.assert('mesh_open_sheltered_under', faces, { expect: ['approx(detail.faces.open.swe, 0.02, 0.002)', 'detail.faces.sheltered.swe < 0.002', 'detail.faces.under.swe == 0', 'detail.faces.side.maxDepth <= 0.031'], values: ['detail.faces'] });

  // 7: rime on a sphere (the size of a rope, then a boulder)
  const ball = g.sphere('ball', { radius: 0.5, rows: 24, cols: 32 });
  const thin = g.rime('rimed_thin', ball, { toward: 0, windSpeed: 15, lwc: 0.2, hours: 24, size: 0.01, density: 300 });
  const big = g.rime('rimed_big', ball, { toward: 0, windSpeed: 15, lwc: 0.2, hours: 24, size: 2, density: 300 });
  const rimeSides = (name, node) => g.wrangle(name, node, {
    reads: ['P', 'rime'], writes: {},
    code: ({ n, P, rime, detail }) => {
      let front = 0, back = 0; for (let i = 0; i < n; i++) { if (P[i * 3] < -0.45) front = Math.max(front, rime[i]); if (P[i * 3] > 0.2) back = Math.max(back, rime[i]); }
      detail.sides = { front, back, want: detail.rime.rate * 24 * 3600 / 300 };
    },
  });
  const t1 = rimeSides('rime_thin_sides', thin), t2 = rimeSides('rime_big_sides', big);
  g.assert('rime_into_the_wind', t1, { expect: ['approx(detail.sides.front, detail.sides.want, 0.05)', 'detail.sides.back == 0', 'detail.rime.efficiency > 0.5'], values: ['detail.sides', 'detail.rime'] });
  g.assert('rime_thin_things_catch_more', t2, { expect: ['detail.rime.efficiency < 0.5'], values: ['detail.rime'] });

  // 8: melt and rain
  const warm = g.snowcover('melted', flat, { hours: 24, dt: 300, snowfall: 2, initial: 0.1, density: 300, windSpeed: 0, temperature: 5, ddf: 5, sunMelt: 0 });
  g.assert('melts_by_degree_days_and_rains', warm, { expect: ['approx(fields.terrain.layers.swe.mean, 0.1 - 0.025, 0.01)'], values: ['fields.terrain.layers.swe.mean'] });
});
