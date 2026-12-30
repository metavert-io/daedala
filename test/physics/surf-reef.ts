// The surf zone at reef scale (shallow with surf.scale 10 and sea.swell): the long-wave laws a reef's surf zone rests on.
// - Celerity: a small hump on flat water 5 m deep splits into two waves running at sqrt(g d) = 7.004 m/s (shallow-water
//   theory; the hump's height, 2 cm, adds 3a/(4d) = 0.15 % to it). The crest of the wave running +x is found at 20 s and its
//   speed taken from where it started. Tolerance (chosen): 1 %.
// - Shoaling, Green's law (1838): a long wave's height grows as the depth's -1/4 power as it runs up a gentle slope (its
//   energy flux kept, linear theory, no reflection). A swell 4 cm high, period 30 s, from a 10 m shelf up a 1:100 slope to a
//   2 m flat long enough that nothing comes back from its end in time; gauges where the still water is 10, 8, 6, 4 and
//   2.5 m deep: heights 1, 1.057, 1.136, 1.257 and 1.414 times the shelf's. Tolerance (chosen): 4 % (what reflection off
//   the slope leaves). With the mc limiter (limiter: 'mc'); minmod clips each crest and trough at every stage, and at the 7
//   substeps a frame this run takes the waves arrive 5 % short at 2.5 m (measured 2026-12-20).
// - The breaker index: regular swell (1 m Hs at the rim, period 10 s) breaking on a 1:30 slope at reef scale; where it
//   breaks (the surf zone's breaking criterion first fires, seaward-most over the run), the wave height over the still
//   water's depth there, against McCowan's 0.78 (1894; Weggel's slope relation gives 0.83 on 1:30 for these waves; field
//   and flume measurements scatter 0.6 to 1.2). Tolerance (chosen): 0.6 to 1.1. Twice: the shallow-water equations alone
//   (known: they break far too early) and with the dispersive terms (shallow's dispersion: Madsen and Sørensen 1992,
//   breaking by Kennedy et al. 2000).
// - Dispersion: a standing wave 1 cm high in a closed basin 5 m deep, one wavelength long, kh = 1: its period against linear
//   theory's, T = 2 pi / sqrt(g k tanh(k h)) = 5.140 s. With the dispersive terms within 1 % (chosen; Madsen and Sørensen's
//   own relation is within 0.02 % of it there); the shallow-water equations alone give 2 pi / (k sqrt(g h)) = 4.486 s.
import { graph } from 'daedala';

export default graph('surf-reef', g => {
  // celerity: a hump on flat water, 300 m by 4 cells at 0.25 m
  const flat = g.heightfield('flat', { size: [300, 1], dx: 0.25, center: [100, 0], layers: { height: -5, water: '5 + 0.02 * exp(-((x / 6) ** 2))' } });
  const run = g.shallow('hump', flat, { seconds: 20, fps: 60, manning: 0, surf: { scale: 10 } });
  const crest = g.fieldwrangle('hump_crest', run, {
    reads: ['water'], writes: ['mark'],
    code: ({ n, x, water, mark, detail }) => { let best = -1, at = 0; for (let i = 0; i < n; i++) { mark[i] = 0; if (x[i] > 50 && water[i] > best) { best = water[i]; at = x[i]; } } detail.speed = at / 20; detail.crest = best - 5; },
  });
  g.assert('celerity_sqrt_gd', crest, { expect: 'approx(detail.speed, 7.004, 0.01)', values: ['detail.speed', 'detail.crest'] });

  // Green's law: the rim's band over the first 60 m, a shelf 10 m deep to 150 m, a 1:100 slope up to 2 m deep at 950 m,
  // then 2 m deep to 3000 m, long enough that what the far end sends back reaches no gauge before the run ends; heights
  // measured over the waves passing between 240 and 420 s (the swell ramps in over its first 60 s)
  const ramp = g.heightfield('shoal', { size: [3000, 4], dx: 1, center: [1500, 0], layers: {
    height: 'clamp(-10 + (x - 150) / 100, -10, -2)', water: '-height', sea: 'clamp((60 - x) / 60, 0, 1) ** 2',
  } });
  const depthAt = (d: number) => 150 + (10 - d) * 100;
  const shoal = g.shallow('shoaling', ramp, { seconds: 420, fps: 20, manning: 0, limiter: 'mc', gauges: { at: [100, depthAt(8), depthAt(6), depthAt(4), depthAt(2.5)].map(x => [x, 2]), from: 240 }, sea: { layer: 'sea', level: 0, rate: 1, swell: { height: 0.04 * 1.41421356, period: 30, heading: 0, regular: 1, depth: 10 } } });
  const ratio = (q: number) => `detail.shallow.gauges[${q}].Hmean / detail.shallow.gauges[0].Hmean`;
  g.assert('greens_law_shoaling', shoal, {
    expect: [`approx(${ratio(1)}, 1.0574, 0.04)`, `approx(${ratio(2)}, 1.1362, 0.04)`, `approx(${ratio(3)}, 1.2574, 0.04)`, `approx(${ratio(4)}, 1.4142, 0.04)`],
    values: ['detail.shallow.gauges'],
  });

  // the breaker index: band 0..30 m, a shelf 5 m deep to 60 m, a 1:30 slope up past the shoreline (x 210); gauges where
  // the still water is 3.0 m down to 0.4 m deep, every 0.1 m; the break point is where the waves stand highest
  const slope = g.heightfield('slope', { size: [280, 1], dx: 0.25, center: [140, 0], layers: { height: 'max(-5, (x - 210) / 30)', water: 'max(-height, 0)', sea: 'clamp((30 - x) / 30, 0, 1) ** 2' } });
  const depths = Array.from({ length: 27 }, (_, q) => +(3 - q * 0.1).toFixed(2));
  const breaking = g.shallow('breaking', slope, { seconds: 160, fps: 60, manning: 0.02, limiter: 'mc', surf: { scale: 10 }, gauges: { at: depths.map(d => [210 - 30 * d, 0]), from: 80 }, sea: { layer: 'sea', level: 0, rate: 14, swell: { height: 1, period: 10, heading: 0, regular: 1 } } });
  const index = g.fieldwrangle('breaker_point', breaking, {
    reads: ['water'], writes: ['mark'],
    code: ({ n, mark, detail }) => {
      for (let i = 0; i < n; i++) mark[i] = 0;
      const gs = detail.shallow.gauges; let best = 0;
      for (let q = 1; q < gs.length; q++) if (gs[q].Hmean > gs[best].Hmean) best = q;
      const d = 3 - best * 0.1;
      detail.breaker = { depth: +d.toFixed(2), height: gs[best].Hmean, index: +(gs[best].Hmean / d).toFixed(4), profile: gs.map((s, q) => [+(3 - q * 0.1).toFixed(2), s.Hmean]) };
    },
  });
  // the same with the dispersive terms
  const breakingD = g.shallow('breaking_dispersive', slope, { seconds: 160, fps: 60, manning: 0.02, limiter: 'mc', dispersion: {}, surf: { scale: 10 }, gauges: { at: depths.map(d => [210 - 30 * d, 0]), from: 80 }, sea: { layer: 'sea', level: 0, rate: 14, swell: { height: 1, period: 10, heading: 0, regular: 1 } } });
  const indexD = g.fieldwrangle('breaker_point_dispersive', breakingD, {
    reads: ['water'], writes: ['mark'],
    code: ({ n, mark, detail }) => {
      for (let i = 0; i < n; i++) mark[i] = 0;
      const gs = detail.shallow.gauges; let best = 0;
      for (let q = 1; q < gs.length; q++) if (gs[q].Hmean > gs[best].Hmean) best = q;
      const d = 3 - best * 0.1;
      detail.breaker = { depth: +d.toFixed(2), height: gs[best].Hmean, index: +(gs[best].Hmean / d).toFixed(4), profile: gs.map((s, q) => [+(3 - q * 0.1).toFixed(2), s.Hmean]) };
    },
  });
  g.assert('breaker_index_dispersive', indexD, { expect: ['detail.breaker.index > 0.6', 'detail.breaker.index < 1.1'], values: ['detail.breaker'] });
  // the same with the correction that makes no momentum where the water breaks (conserve)
  const breakingC = g.shallow('breaking_dispersive_conserve', slope, { seconds: 160, fps: 60, manning: 0.02, limiter: 'mc', dispersion: { conserve: true }, surf: { scale: 10 }, gauges: { at: depths.map(d => [210 - 30 * d, 0]), from: 80 }, sea: { layer: 'sea', level: 0, rate: 14, swell: { height: 1, period: 10, heading: 0, regular: 1 } } });
  const indexC = g.fieldwrangle('breaker_point_dispersive_conserve', breakingC, {
    reads: ['water'], writes: ['mark'],
    code: ({ n, mark, detail }) => {
      for (let i = 0; i < n; i++) mark[i] = 0;
      const gs = detail.shallow.gauges; let best = 0;
      for (let q = 1; q < gs.length; q++) if (gs[q].Hmean > gs[best].Hmean) best = q;
      const d = 3 - best * 0.1;
      detail.breaker = { depth: +d.toFixed(2), height: gs[best].Hmean, index: +(gs[best].Hmean / d).toFixed(4), profile: gs.map((s, q) => [+(3 - q * 0.1).toFixed(2), s.Hmean]) };
    },
  });
  g.assert('breaker_index_dispersive_conserve', indexC, { expect: ['detail.breaker.index > 0.6', 'detail.breaker.index < 1.1'], values: ['detail.breaker'] });

  // dispersion: a standing wave one wavelength long (kh = 1 in 5 m), its period at the wall
  const L = 2 * Math.PI * 5;
  const basin = g.heightfield('basin', { size: [L, 2 * L / 126], dx: L / 126, center: [L / 2, 0], layers: { height: -5, water: `5 + 0.01 * cos(x * ${(2 * Math.PI / L).toFixed(8)})` } });
  const standingD = g.shallow('standing_dispersive', basin, { seconds: 32, fps: 60, manning: 0, limiter: 'mc', dispersion: {}, gauges: { at: [[0.05, 0]], from: 0 } });
  const standing = g.shallow('standing_hydrostatic', basin, { seconds: 32, fps: 60, manning: 0, limiter: 'mc', gauges: { at: [[0.05, 0]], from: 0 } });
  g.assert('dispersion_linear_period', standingD, { expect: 'approx(detail.shallow.gauges[0].Tmean, 5.1401, 0.01)', values: ['detail.shallow.gauges'] });
  // (and with the correction once a frame: split)
  const standingS = g.shallow('standing_dispersive_split', basin, { seconds: 32, fps: 60, manning: 0, limiter: 'mc', dispersion: { split: true }, gauges: { at: [[0.05, 0]], from: 0 } });
  g.assert('dispersion_linear_period_split', standingS, { expect: 'approx(detail.shallow.gauges[0].Tmean, 5.1401, 0.01)', values: ['detail.shallow.gauges'] });
  g.assert('hydrostatic_period_shallow_water', standing, { expect: 'approx(detail.shallow.gauges[0].Tmean, 4.4857, 0.01)', values: ['detail.shallow.gauges'] });

  g.assert('breaker_index', index, {
    expect: ['detail.breaker.index > 0.6', 'detail.breaker.index < 1.1'], values: ['detail.breaker'],
    known: '2026-12-20: the shallow-water equations have no dispersion, so a swell steepens into a bore well before a real wave would break: here the waves stand highest 2.5 m deep, H 0.81 m, an index of 0.32, and decay shoreward as bores (H/d 0.56 at 1 m, 0.78 at 0.5 m). A real breaker index needs a dispersive (Boussinesq-type) surf zone; the barrel itself breaks in the 3D region, which has it',
  });
});
