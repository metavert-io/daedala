// Run-up on a plane beach (shallow's record: the highest ground any water reached, 1 mm deep).
// - A solitary wave that does not break, against Synolakis' run-up law (1987, J. Fluid Mech. 185; derived from the shallow-
//   water equations and checked against his laboratory measurements): R / d = 2.831 sqrt(cot b) (H / d)^(5/4). On a 1:19.85
//   beach in 1 m of water with H / d = 0.0185 (it breaks only above 0.818 (cot b)^(-10/9) = 0.0296): R = 0.0861 m. The wave
//   starts centred X1 = d cot b + L seaward of the shoreline, L = arccosh(sqrt 20) / gamma, gamma = sqrt(3 H / (4 d^3)): 38.34 m
//   out, with u = eta sqrt(g / d) toward the beach.
// - Regular swell from the rim (sea.swell, regular 1: the groundswell alone) breaking on a plane beach, against Hunt's formula
//   (1959) for the run-up of breaking waves, R = H0 xi0, xi0 = tan b / sqrt(H0 / L0) (the surf similarity), H0 the wave's
//   deep-water height: the height at the rim over the shoaling coefficient there, Ks = sqrt(cg0 / cg) (linear theory).
//   1:20 beach, rim 2.5 m deep, T 8 s, Hs 0.6 m (H = 0.424 m from crest to trough): Ks 1.168, H0 0.363 m, L0 99.9 m,
//   xi0 0.829, R = 0.301 m. 1:30 beach, rim 2.5 m deep, T 10 s, Hs 0.8 m (H 0.566 m): Ks 1.282, H0 0.441 m, L0 156.1 m,
//   xi0 0.628, R = 0.276 m. Tolerances (chosen): 5 % against the non-breaking law, 20 % against Hunt's formula (a line through
//   laboratory scatter). approx's tolerance is a share of the larger of the two values: measured 2026-12-20, 0.3075 m on 1:20
//   (2 % over Hunt's) and 0.332 m on 1:30 (20.3 % over Hunt's 0.276 m, 16.8 % of 0.332 m): a shallow-water solve has no
//   dispersion, so its waves steepen and break sooner than real ones.
// - The rim matched to the sea it stands for: the regular swell's height from crest to trough just inside the band, measured
//   by a gauge once it is running, within 5 % of what was set (chosen).
import { graph } from 'daedala';

// sech^2 as an expression
const sech2 = (a: string) => `4 / (exp(${a}) + exp(-(${a}))) ** 2`;

export default graph('runup', g => {
  // the solitary waves: x from -80 (seaward) to 6, the shoreline at 0 (the field's x + 37 is X), 4 cells across
  const solitary = (name: string, H: number, gamma: number, X1: number, dx: number) => {
    const eta = `${H} * ${sech2(`${gamma} * (x - 37 + ${X1})`)}`;
    return g.heightfield(name, { size: [86, 4 * dx], dx, layers: { height: 'max((x - 37) / 19.85, -1)', water: `max(${eta} - height, 0)`, u: `${eta} * sqrt(9.81)` } });
  };
  const reached = (name: string, src: any) => g.fieldwrangle(name, src, { reads: ['wetTime', 'height'], writes: ['reached'], code: ({ n, height, wetTime, reached }) => { for (let i = 0; i < n; i++) reached[i] = wetTime[i] > 0 ? height[i] : -99; } });

  const calm = g.shallow('nonbreaking', solitary('beach_small', 0.0185, 0.11779, 38.3425, 0.05), { seconds: 30, manning: 0, record: true });
  g.assert('solitary_runup_synolakis', reached('runup_small', calm), { expect: 'approx(fields.terrain.layers.reached.max, 0.0861, 0.05)', values: ['fields.terrain.layers.reached.max', 'detail.shallow.substeps'] });

  // regular swell: a flat shelf at the rim's depth (the band along its first 6 m), then the plane beach up past the shoreline
  const swellRun = (name: string, slope: number, T: number, Hs: number, length: number) => {
    const half = length / 2, shore = half - 10, toe = shore - 2.5 / slope;
    const beach = g.heightfield(`${name}_beach`, { size: [length, 0.4], dx: 0.1, layers: { height: `max(${slope} * (x - ${shore}), -2.5)`, water: 'max(-height, 0)', sea: `clamp((${-half + 6} - x) / 6, 0, 1) ** 2` } });
    return { toe, run: g.shallow(name, beach, { seconds: 16 * T, manning: 0.02, record: true, gauges: { at: [[-half + 7, 0]], from: 6 * T }, sea: { layer: 'sea', level: 0, rate: 14, swell: { height: Hs, period: T, heading: 0, regular: 1 } } }) };
  };
  const a = swellRun('swell_1_20', 0.05, 8, 0.6, 70), b = swellRun('swell_1_30', 1 / 30, 10, 0.8, 100);
  g.assert('regular_runup_hunt_1_20', reached('runup_1_20', a.run), { expect: 'approx(fields.terrain.layers.reached.max, 0.301, 0.20)', values: ['fields.terrain.layers.reached.max', 'detail.shallow.sea.swell'] });
  g.assert('regular_runup_hunt_1_30', reached('runup_1_30', b.run), { expect: 'approx(fields.terrain.layers.reached.max, 0.276, 0.20)', values: ['fields.terrain.layers.reached.max', 'detail.shallow.sea.swell'] });
  g.assert('rim_height_as_set', a.run, { expect: ['approx(detail.shallow.gauges[0].Hmean, 0.4243, 0.05)', 'approx(detail.shallow.gauges[0].Tmean, 8, 0.01)'], values: ['detail.shallow.gauges'] });
});
