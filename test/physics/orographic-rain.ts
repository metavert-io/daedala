// Orographic rain (the climate op), against answers known beforehand.
// 1. The upslope limit: with no delay (tauC = tauF = 0) and no vapour scale height (Hw = 0), Smith and Barstad's model is
//    exactly P = Cw U . grad h. A Gaussian hill (1 km high, 3 km wide) in a 10 m/s wind: the model's rate (before its clip
//    at zero) against Cw U dh/dx at every cell.
// 2. The rain shadow: a mountain range across the wind (2 km high, 10 km half-width) with the usual delays (1000 s each). Rain
//    on the windward flank (8-25 km upwind of the crest) at least 5 times the lee flank's (8-25 km downwind); the lee below
//    the background (sinking air dries it); the wettest point upwind of the crest. (On narrow ridges, U tau of 10-20 km carries the rain over the crest: the model's known
//    spillover. Small ranges get short delays in practice.)
import { graph } from 'daedala';

export default graph('orographic-rain', g => {
  const hill = g.heightfield('hill', { size: [60000, 60000], dx: 250, layers: { height: '1000 * exp(-(x * x + z * z) / (2 * 3000 * 3000))' } });
  const up = g.climate('upslope', hill, { wind: 0, windSpeed: 10, tauC: 0, tauF: 0, Hw: 0, upslope: true, annual: 0 });
  const err = g.fieldwrangle('upslope_error', up, {
    reads: ['height', 'rainRate'], writes: [], params: { Cw: 0.004, U: 10, s: 3000 },
    code: ({ n, x, z, height, rainRate, params: p, detail }) => {
      let worst = 0, peak = 0;
      for (let i = 0; i < n; i++) { const want = p.Cw * p.U * (-x[i] / (p.s * p.s)) * height[i] * 3600; peak = Math.max(peak, Math.abs(want)); worst = Math.max(worst, Math.abs(rainRate[i] - want)); }
      detail.upslope = { worst, peak, relative: worst / peak };
    },
  });
  g.assert('upslope_limit', err, { expect: ['detail.upslope.relative < 0.01'], values: ['detail.upslope'] });

  const ridge = g.heightfield('ridge', { size: [240000, 60000], dx: 500, layers: { height: '2000 * exp(-(x * x) / (2 * 10000 * 10000))' } });
  const wet = g.climate('shadow', ridge, { wind: 0, windSpeed: 10, annual: 800 });
  const where = g.fieldwrangle('flanks', wet, {
    reads: ['rain'], writes: [],
    code: ({ n, x, z, rain, detail }) => {
      let best = -1, at = 0, w = 0, nw = 0, l = 0, nl = 0;
      for (let i = 0; i < n; i++) {
        if (Math.abs(z[i]) < 1000 && rain[i] > best) { best = rain[i]; at = x[i]; }
        if (x[i] > -25000 && x[i] < -8000) { w += rain[i]; nw++; } else if (x[i] > 8000 && x[i] < 25000) { l += rain[i]; nl++; }
      }
      detail.flanks = { wettestX: at, wettest: best, windward: w / nw, lee: l / nl };
    },
  });
  g.assert('rain_shadow', where, { expect: ['detail.flanks.windward > 5 * detail.flanks.lee', 'detail.flanks.lee < 0.5 * 800', 'detail.flanks.wettestX < 0', 'detail.climate.rain.windward > detail.climate.rain.lee'], values: ['detail.flanks', 'detail.climate.rain'] });
});
