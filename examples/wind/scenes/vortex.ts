// A von Karman vortex street: smoke released in thin streaks upstream of a cylinder in a wind tunnel (the smoke op with
// inflow) is rolled into alternating eddies behind it. Two cells deep, so the flow is two-dimensional; seen from the front.
//   daedala test examples/wind/scenes/vortex.ts
//   daedala render examples/wind/scenes/vortex.ts street --view front
import { graph } from 'daedala';

const D = 0.5, DX = 0.025;
export default graph('vortex-street', g => {
  const cylinder = g.sweep('cylinder', g.line('axis', { points: [[0, 0.013, -0.2], [0, 0.013, 0.25]] }), { radius: D / 2, divisions: 48, caps: true });
  // nine streaks of smoke entering just inside the inlet
  const streaks = Array.from({ length: 9 }, (_, k) => ({ at: [-0.9, (k - 4) * 0.22, DX], radius: 0.03, density: 6, temperature: 0, speed: 0 }));
  const street = g.smoke('street', [g.points('no_points', { positions: [] }), cylinder], {
    min: [-1, -1.5, 0], max: [5, 1.5, 2 * DX], dx: DX, seconds: 24, fps: 60, iterations: 120, inflow: 1, openTop: false, buoyancy: 0,
    sources: streaks, dissipation: 0.02, probes: [[1.5, 0.35, DX]],
  });
  g.assert('sheds_vortices', street, { expect: ['within(detail.smoke.probes[0].frequency * 0.5, 0.15, 0.3)', 'detail.smoke.probes[0].std[1] > 0.1'], values: ['detail.smoke.probes[0].frequency', 'detail.smoke.mass'] });
});
