// Wind waves as FFT cascades beside the Gerstner sea (windwaves, ported from Swash), against the spectrum they are drawn from.
// - One sea: the Gerstner waves longer than the 8 m cutoff and the cascades shorter than it together carry JONSWAP's growth
//   law for the significant height, g Hs / U^2 = 0.0016 (g F / U^2)^(1/2) (Hasselmann et al. 1973), measured on the GPU's
//   fields (four standard deviations of the height over each tile).
// - Each cascade's band carries the spectrum's own share: the variance measured over its tile against the integral of the
//   JONSWAP spectrum over its band of wavenumbers (cos^2 spreading; w^2 = (g k + sigma k^3 / rho) tanh k d).
// - Whitecaps: the share of the sea white with foam, after its history, against Monahan and O'Muircheartaigh (1980),
//   W = 3.84e-6 U^3.41, for winds of 10 and 14 m/s, under cutoffs that leave the largest tile empty or a sliver too; and at
//   time 0 the same as a period later (the history is there too).
import { graph } from 'daedala';

export default graph('wind-waves', g => {
  for (const [U, F, depth] of [[6, 4000, 0], [9, 20000, 0], [12, 60000, 0], [9, 20000, 5]]) {
    const sea = g.windwaves(`sea_${U}_${depth}`, { size: [8, 8], dx: 0.5, wind: U, fetch: F, depth, time: 20, seed: 4 });
    g.assert(`one_sea_${U}_${depth}`, sea, { expect: ['approx(detail.windwaves.HsSea, detail.windwaves.HsLaw, 0.02)'], values: ['detail.windwaves.HsSea', 'detail.windwaves.HsLaw', 'detail.windwaves.HsLong', 'detail.windwaves.Hs', 'detail.windwaves.share'] });
    g.assert(`bands_carry_the_spectrum_${U}_${depth}`, sea, { expect: ['approx(detail.windwaves.bands[0].ratio, 1, 0.05)', 'approx(detail.windwaves.bands[1].ratio, 1, 0.05)', 'approx(detail.windwaves.bands[2].ratio, 1, 0.05)'], values: ['detail.windwaves.bands'] });
  }
  for (const U of [10, 14]) {
    const sea = g.windwaves(`white_${U}`, { size: [4, 4], dx: 0.5, wind: U, fetch: 80000, time: 30, seed: 7 });
    g.assert(`whitecaps_${U}`, sea, { expect: [`approx(detail.windwaves.whitecaps.measured, ${(3.84e-6 * U ** 3.41).toFixed(6)}, 0.3)`], values: ['detail.windwaves.whitecaps'] });
  }
  // whitecaps where a small cutoff leaves the largest tile empty (0.6 m) or a sliver of it (0.97 m): the cascade carrying the
  // most of the wind waves makes them, at Monahan's cover as above
  for (const cutoff of [0.6, 0.97]) {
    const sea = g.windwaves(`white_cut_${Math.round(cutoff * 100)}cm`, { size: [4, 4], dx: 0.5, wind: 14, fetch: 80000, time: 30, seed: 7, cutoff });
    g.assert(`whitecaps_under_a_${Math.round(cutoff * 100)}_cm_cutoff`, sea, { expect: [`approx(detail.windwaves.whitecaps.measured, ${(3.84e-6 * 14 ** 3.41).toFixed(6)}, 0.3)`], values: ['detail.windwaves.whitecaps'] });
  }
  // the foam has its whole history at time 0 too: the sea repeats every 1024 s, so at 0 and at 1024 it is the same sea, its
  // whitecaps the same share (within 1 %, chosen: rounding of the cascades' phases)
  const at0 = g.windwaves('white_at_0', { size: [4, 4], dx: 0.5, wind: 12, fetch: 80000, time: 0, seed: 7 });
  const at1024 = g.windwaves('white_at_1024', { size: [4, 4], dx: 0.5, wind: 12, fetch: 80000, time: 1024, seed: 7 });
  const same = g.wrangle('white_same', [at0, at1024], { code: ({ detail, input }) => { detail.at0 = detail.windwaves.whitecaps.measured; detail.at1024 = input(1).geo.detail.windwaves.whitecaps.measured; } });
  g.assert('whitecaps_have_their_history_at_time_0', same, { expect: ['detail.at1024 > 0', 'approx(detail.at0, detail.at1024, 0.01)'], values: ['detail.at0', 'detail.at1024'] });
});
