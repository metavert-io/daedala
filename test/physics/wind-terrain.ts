// The wind op over terrain, against answers known beforehand.
// 1. Speed-up over a low ridge: potential flow over a Witch of Agnesi ridge h = H a^2 / (x^2 + a^2) (H / a = 0.1) speeds the
//    wind over the crest by H a / (a + y)^2 at height y above the plain (linear theory: the Hilbert transform of the slope;
//    Jackson and Hunt's inviscid outer layer). At 10 m above the crest (y = 30 m): 0.0756. The field must also be
//    divergence-free (mass kept) to a small fraction of U / dx.
// 2. Separation: a steep ridge (H = 100 m, lee slopes to 47 deg) sheds a bubble: the wind near the ground turns back toward
//    the crest one to four crest heights into the lee, upwind of the crest it does not, and it has reattached by 12 H.
// 3. Channelling: a valley 200 m deep at 45 deg to the wind; in stable air (stability 3) the wind on its floor blows along
//    it (within 10 deg of its axis), at about the free wind's component along it (cos 45 = 0.71); in neutral air less so.
// 4. A col: a ridge across the wind with a gap; stable air squeezes through the gap faster than it blows upstream.
import { graph } from 'daedala';

export default graph('wind-terrain', g => {
  // 1. a low ridge along z (walls at the z sides: an infinite ridge)
  const low = g.heightfield('low_ridge', { size: [4000, 80], dx: 10, layers: { height: '20 * 200 * 200 / (x * x + 200 * 200)' } });
  const lw = g.wind('low_wind', low, { toward: 0, speed: 10, dx: 10, dy: 2.5, depth: 0, subgrid: 0, separate: 90, sides: 'closed-z', probe: 10, top: 600, cycles: 24 });
  const crest = g.fieldwrangle('crest', lw, {
    field: 'terrain', reads: ['speedup'], writes: [],
    code: ({ n, x, z, speedup, detail }) => {
      let best = 1e9, s = 0; for (let i = 0; i < n; i++) if (Math.abs(x[i]) + Math.abs(z[i]) < best) { best = Math.abs(x[i]) + Math.abs(z[i]); s = speedup[i] - 1; }
      const want = 20 * 200 / (230 * 230);
      detail.crest = { speedup: s, linear: want, relative: (s - want) / want };
    },
  });
  g.assert('crest_speedup', crest, { expect: ['abs(detail.crest.relative) < 0.15', 'detail.wind.maxDivergence < 0.01'], values: ['detail.crest', 'detail.wind.maxDivergence'] });

  // 2. a steep ridge: a separation bubble in its lee
  const steep = g.heightfield('steep_ridge', { size: [3000, 80], dx: 10, layers: { height: '100 * 60 * 60 / (x * x + 60 * 60)' } });
  const sw = g.wind('steep_wind', steep, { toward: 0, speed: 10, dx: 10, dy: 5, depth: 0, subgrid: 0, sides: 'closed-z', probe: 5, top: 600 });
  const lee = g.fieldwrangle('lee', sw, {
    field: 'terrain', reads: ['windX', 'sep'], writes: [],
    code: ({ n, x, windX, sep, detail }) => {
      const span = (lo, hi) => { let s = 0, c = 0, minU = Infinity, sp = 0; for (let i = 0; i < n; i++) if (x[i] > lo && x[i] < hi) { s += windX[i]; c++; minU = Math.min(minU, windX[i]); sp += sep[i]; } return { mean: s / c, min: minU, sep: sp / c }; };
      detail.lee = { windward: span(-400, -150), lee: span(100, 400), far: span(1200, 1450) };
    },
  });
  g.assert('lee_reverse_flow', lee, { expect: ['detail.lee.lee.mean < 0', 'detail.lee.lee.sep > 0.9', 'detail.lee.windward.min > 0', 'detail.lee.windward.sep == 0', 'detail.lee.far.min > 0', 'detail.wind.bubbleCells > 0'], values: ['detail.lee'] });

  // 3. a valley at 45 deg to the wind (which blows toward +x), in stable and in neutral air
  const valley = g.heightfield('valley', { size: [960, 960], dx: 10, layers: { height: '200 * (1 - exp(-((z - x) * 0.7071) ^ 2 / (2 * 110 * 110)))' } });
  const along = (name, stability) => {
    const w = g.wind(`${name}_wind`, valley, { toward: 0, speed: 10, dx: 10, dy: 5, depth: 0, subgrid: 0, separate: 90, stability, probe: 10, top: 400 });
    return g.fieldwrangle(name, w, {
      field: 'terrain', reads: ['windX', 'windZ'], writes: [],
      code: ({ n, x, z, windX, windZ, detail }) => {
        // the valley floor near the middle: |n| < 20 m, |x| < 150 m
        let ax = 0, az = 0, c = 0;
        for (let i = 0; i < n; i++) if (Math.abs((z[i] - x[i]) * 0.7071) < 20 && Math.abs(x[i]) < 150) { ax += windX[i]; az += windZ[i]; c++; }
        detail.floor = { angle: Math.atan2(az, ax) * 180 / Math.PI, speed: Math.hypot(ax, az) / c / 10, cells: c };
      },
    });
  };
  const stable = along('valley_stable', 3), neutral = along('valley_neutral', 1);
  g.assert('valley_channelling', stable, { expect: ['abs(detail.floor.angle - 45) < 10', 'approx(detail.floor.speed, 0.71, 0.15)'], values: ['detail.floor'] });
  g.assert('valley_neutral_turns_less', neutral, { expect: ['detail.floor.angle > 15', 'detail.floor.angle < 44'], values: ['detail.floor'] });

  // 4. a col: a ridge across the wind (along z) with a gap at z = 0
  const col = g.heightfield('col', { size: [1600, 1600], dx: 10, layers: { height: '220 * exp(-x * x / (2 * 90 * 90)) * (1 - 0.8 * exp(-z * z / (2 * 120 * 120)))' } });
  const cw = g.wind('col_wind', col, { toward: 0, speed: 10, dx: 10, dy: 5, depth: 0, subgrid: 0, separate: 90, stability: 3, probe: 10, top: 400 });
  const gap = g.fieldwrangle('gap', cw, {
    field: 'terrain', reads: ['windX', 'windZ'], writes: [],
    code: ({ n, x, z, windX, windZ, detail }) => {
      let colU = 0, up = 0, cu = 0;
      for (let i = 0; i < n; i++) {
        if (Math.abs(x[i]) < 10 && Math.abs(z[i]) < 10) colU = Math.max(colU, Math.hypot(windX[i], windZ[i]));
        if (x[i] < -600 && x[i] > -700 && Math.abs(z[i]) < 50) { up += Math.hypot(windX[i], windZ[i]); cu++; }
      }
      detail.gap = { col: colU, upstream: up / cu, ratio: colU / (up / cu) };
    },
  });
  g.assert('col_squeeze', gap, { expect: ['detail.gap.ratio > 1.15'], values: ['detail.gap'] });
});
