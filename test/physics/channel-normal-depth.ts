// Steady uniform flow in a sloped channel against Manning's equation.
// A channel 20 m long and 1 m wide falls 1 cm per metre (S = 0.01) with roughness n = 0.03. Water enters at the top at
// Q = 0.05 m^3/s and runs out into a basin held at the level the flow should have there. Once steady, the depth along the
// middle must be the normal depth, where friction balances gravity: h = (Q n / (W sqrt(S)))^(3/5) = 0.0805 m, at
// u = Q / (W h) = 0.621 m/s (Froude 0.70, subcritical); and the discharge must equal the inflow at every section.
// Measured 2026-12-11: h 0.080485 m, u 0.62124 m/s, Q 0.050001 and 0.049995 m^3/s.
import { graph } from 'daedala';

export default graph('channel-normal-depth', g => {
  const channel = g.heightfield('channel', { size: [20, 1], dx: 0.05, layers: { height: '-0.01 * x', basin: 'x > 9', water: '(x > 9) * (-0.01 * 9.5 + 0.0805 + 0.01 * x)' } });
  const flow = g.shallow('flow', channel, {
    seconds: 120, manning: 0.03,
    sources: [{ at: [-9.5, 0], radius: 0.5, flow: 0.05 }],
    hold: { layer: 'basin', level: -0.01 * 9.5 + 0.0805 },
  });
  const across = (name: string, x: number) => g.sample(name, flow, { line: { from: [x, -0.475], to: [x, 0.475], count: 20 }, layers: ['water', 'u'] });
  const discharge = (name: string, x: number) => g.wrangle(`${name}_q`, across(name, x), { reads: ['water', 'u'], code: ({ n, water, u, detail }) => { let q = 0; for (let i = 0; i < n; i++) q += water[i] * u[i]; detail.Q = q / n; } });   // mean h u across the 1 m width
  g.assert('normal_depth', across('mid', -3), { expect: ['approx(point.water.mean, 0.0805, 0.01)', 'approx(point.u.mean, 0.621, 0.01)'], values: ['point.water.mean', 'point.u.mean'] });
  g.assert('discharge_upstream', discharge('up', -5), { expect: 'approx(detail.Q, 0.05, 0.005)', values: ['detail.Q'] });
  g.assert('discharge_downstream', discharge('down', 5), { expect: 'approx(detail.Q, 0.05, 0.005)', values: ['detail.Q'] });
});
