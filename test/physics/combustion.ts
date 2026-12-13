// Fire (the combustion op) against what is known.
// Still air: with nothing burning, nothing moves and nothing warms.
// Flame height: Heskestad's correlation for buoyant diffusion flames, L = 0.235 Q^(2/5) - 1.02 D (L and D in m, Q in kW),
// fitted to pool and burner fires over a wide range of heat release. A 1 m burner at three fuel rates, the physical buoyancy
// (g / 290 K), no speed limit and no artificial turbulence; flame height = the height the flames reach half the time (50 %
// intermittency, the correlation's definition). The defaults' air return and stoichiometry are the ones calibrated here.
// Measured 2026-12-12 (dx 0.1 m, 6 s, the second half averaged): 255 kW 1.2 m (Heskestad 1.14), 1.15 MW 3.5 m (2.92),
// 6.5 MW 7.0 m (6.84): within 20 % over a 25-fold range of heat release.
import { graph } from 'daedala';

const phys = { buoyancy: 9.81 / 290, maxSpeed: 100, turbulence: 0, disturbance: 0 };
export default graph('combustion', g => {
  const still = g.combustion('still', [], { min: [0, 0, 0], max: [1, 1, 1], dx: 0.1, seconds: 1 });
  g.assert('nothing_moves', still, { expect: ['detail.combustion.maxSpeed < 1e-6', 'detail.combustion.maxTemperature < 1e-6'], values: ['detail.combustion.maxSpeed', 'detail.combustion.maxTemperature'] });
  for (const [name, F] of [['small', 0.3], ['medium', 1], ['large', 3]]) {
    const fire = g.combustion(`burner_${name}`, [], { min: [-1.6, 0, -1.6], max: [1.6, 9.6, 1.6], dx: 0.1, seconds: 6, ...phys, emitters: [{ a: [0, 0, 0], radius: 0.5, fuel: F, heat: 700 }] });
    g.assert(`heskestad_${name}`, fire, { expect: 'approx(detail.combustion.flameHeight, 0.235 * detail.combustion.heatRelease ^ 0.4 - 1.02, 0.25)', values: ['detail.combustion.flameHeight', 'detail.combustion.heatRelease', '0.235 * detail.combustion.heatRelease ^ 0.4 - 1.02'] });
  }
});
