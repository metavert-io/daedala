// Stream-power landscape evolution (streampower), against answers known beforehand.
// 1. Steady-state river profile: a 1D strip draining to a held outlet, uplift U uniform, A = (cells upstream) dx^2. At
//    steady state each cell sits U L / (K A^m) above its receiver (Braun and Willett 2013's implicit solution is exact
//    there), so the profile is h_i = sum_{j <= i} U dx / (K A_j^m). Checked cell by cell.
// 2. Slope-area relation in 2D at steady state: S = (U / K) A^(-m) on every channel cell, so the fit of log S against log A
//    gives theta = m and ks = U / K (Flint's law with the law's own exponent).
// 3. Hack's law on the same network: main-stream length L ~ c A^h with h between 0.5 and 0.6 (Hack 1957: 0.6; D8 networks
//    grown from noise give 0.5-0.6; Rigon et al. 1996).
// 4. Mass balance with sediment, creep, talus and a sea: the volume gained equals the uplift less what left at the outlets
//    and what is still travelling down the rivers, to rounding (measured 5e-7).
import { graph } from 'daedala';

export default graph('stream-power', g => {
  // 1. the 1D profile (100 cells of 100 m, outlet at x = 0)
  const strip = g.heightfield('strip', { size: [10000, 100], dx: 100, layers: { height: 'x * 0.001 + 5', outlet: 'x < -4900' } });
  const profile = g.streampower('profile', strip, { years: 1.2e8, dt: 2e4, uplift: 1e-3, K: 1e-5, m: 0.5, G: 0, kd: 0, kdSea: 0, talus: 89, outlets: 'layer', outletLayer: 'outlet' });
  const err = g.fieldwrangle('profile_error', profile, {
    reads: ['height'], writes: [], params: { U: 1e-3, K: 1e-5, m: 0.5 },
    code: ({ n, nx, dx, height, params: p, detail }) => {
      let h = height[0], worst = 0;
      for (let i = 1; i < nx; i++) { h += p.U * dx / (p.K * Math.pow((nx - i) * dx * dx, p.m)); worst = Math.max(worst, Math.abs(height[i] - h) / h); }
      detail.profile = { worst, top: height[nx - 1], expected: h };
    },
  });
  g.assert('steady_profile', err, { expect: ['detail.profile.worst < 1e-4', 'detail.streampower.steady < 1e-4'], values: ['detail.profile', 'detail.streampower.steady'] });

  // 2 + 3. a 2D block of noise, all four edges held, uniform uplift, run to steady state
  const flat = g.heightfield('block', { size: [25600, 25600], dx: 100, layers: { height: '2' } });
  const block = g.fieldnoise('block_noise', flat, { amplitude: 2, size: 4000, octaves: 6, roughness: 0.6, seed: 5 });
  const net = g.streampower('network', block, { years: 3e7, dt: 1e4, uplift: 1e-3, K: 2e-5, m: 0.45, G: 0, kd: 0, kdSea: 0, talus: 89 });
  g.assert('slope_area', net, { expect: ['within(detail.streampower.slopeArea.theta, 0.45, 0.01)', 'within(detail.streampower.slopeArea.ks, 50, 2.5)', 'detail.streampower.slopeArea.r2 > 0.98', 'detail.streampower.steady < 1e-3'], values: ['detail.streampower.slopeArea', 'detail.streampower.steady'] });
  g.assert('hack_law', net, { expect: ['detail.streampower.hack.h > 0.5', 'detail.streampower.hack.h < 0.62', 'detail.streampower.hack.r2 > 0.9'], values: ['detail.streampower.hack'] });

  // 4. mass balance: a coast (sea on the low side), sediment laid down (G), creep, talus, rain varying
  const ramp = g.heightfield('coast', { size: [12800, 12800], dx: 100, layers: { height: '(x + 2000) * 0.02', rain: '1', uplift: '(x > -1500) * 2e-3' } });
  const coast = g.fieldnoise('coast_rain', g.fieldnoise('coast_noise', ramp, { amplitude: 60, size: 3000, octaves: 5, seed: 2 }), { layer: 'rain', amplitude: 1, size: 5000, octaves: 2, seed: 3 });
  const worn = g.streampower('worn', coast, { years: 2e6, dt: 2000, K: 1e-5, G: 1, kd: 0.05, kdSea: 1, talus: 35, seaLevel: 0, rainLayer: 'rain' });
  g.assert('sediment_mass_balance', worn, { expect: ['approx(detail.streampower.volume - detail.streampower.volume0, detail.streampower.uplifted - detail.streampower.exported - detail.streampower.transit, 1e-5)', 'detail.streampower.exported > 0', 'fields.terrain.layers.alluvium.max > 1'], values: ['detail.streampower', 'fields.terrain.layers.alluvium.max'] });
});
