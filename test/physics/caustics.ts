// Caustics (the caustics op): sunlight through a moving surface, by the density of refracted rays.
// - Under a flat surface the light is even at every depth: no caustics, every texel 1.
// - Under ripples h = a sin(kx) the light keeps its total (mean 1 at every depth), and above the focal depth
//   D_f = 1 / ((1 - 1/n) a k^2) its brightest lines are 1 / (1 - D / D_f) times the mean (a lens's focusing); near D_f
//   they are brightest of all.
// - Counting rays where they land keeps the light's total exactly, past the focus too.
// - Under wind waves the light keeps its total, and the net sharpens with depth from a metre down to five.
import { graph } from 'daedala';

const a = 0.03, lam = 1.6, k = 2 * Math.PI / lam, Df = 1 / ((1 - 1 / 1.333) * a * k * k);

export default graph('caustics', g => {
  const flat = g.heightfield('flat', { size: [8, 8], dx: 0.05, layers: { height: 0 } });
  const even = g.caustics('even', flat, { res: 128, depths: [1, 5, 20], sun: [0.3, 0.9, 0.2] });
  g.assert('flat_water_lights_evenly', even, { expect: ['fields.caustics.layers.c0.min > 0.999', 'fields.caustics.layers.c2.max < 1.001', 'detail.caustics.perDepth[1].contrast < 1e-3'], values: ['detail.caustics.perDepth'] });

  const ripples = g.heightfield('ripples', { size: [16, 16], dx: 0.05, layers: { height: `${a} * sin(${k} * x)` } });
  const lens = g.caustics('lens', ripples, { res: 256, depths: [2, 4.3, Df, 17], dispersion: 0 });
  g.assert('ripples_focus_like_lenses', lens, { expect: [
    'approx(detail.caustics.perDepth[0].mean, 1, 1e-3)', 'approx(detail.caustics.perDepth[2].mean, 1, 1e-3)',
    `approx(detail.caustics.perDepth[0].peak, ${1 / (1 - 2 / Df)}, 0.06)`, `approx(detail.caustics.perDepth[1].peak, ${1 / (1 - 4.3 / Df)}, 0.06)`,
    'detail.caustics.perDepth[2].peak > 3', 'detail.caustics.perDepth[2].peak > detail.caustics.perDepth[1].peak'], values: ['detail.caustics.perDepth'] });

  // the same, counting the rays where they land (every source, past the focus too): the light's total kept exactly
  const counted = g.caustics('counted', ripples, { res: 256, depths: [2, 4.3, Df, 17], dispersion: 0, method: 'splat' });
  g.assert('counted_rays_keep_the_light', counted, { expect: ['approx(detail.caustics.perDepth[2].mean, 1, 1e-3)', 'approx(detail.caustics.perDepth[3].mean, 1, 1e-3)', `approx(detail.caustics.perDepth[1].peak, ${1 / (1 - 4.3 / Df)}, 0.06)`], values: ['detail.caustics.perDepth'] });

  const sea = g.caustics('sea', { wind: 6, tile: 16, res: 256, depths: [1, 5], time: 2 });
  g.assert('wind_waves_net_the_floor', sea, { expect: ['approx(detail.caustics.perDepth[0].mean, 1, 1e-3)', 'approx(detail.caustics.perDepth[1].mean, 1, 1e-3)', 'detail.caustics.perDepth[1].contrast > detail.caustics.perDepth[0].contrast'], values: ['detail.caustics.perDepth'] });
});
