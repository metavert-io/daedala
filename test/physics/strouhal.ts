// Vortex shedding behind a cylinder in a wind tunnel (the smoke solver with inflow). A cylinder across a uniform stream sheds
// vortices alternately from each side at a frequency f with Strouhal number St = f D / U close to 0.2 over a wide range of
// Reynolds numbers (Roshko 1954: St = 0.212 (1 - 21.2 / Re) from Re 50 to 150, about 0.2 from 300 to 2e5).
// Here D = 0.5 m, U = 1 m/s: shedding near 0.4 Hz. The tunnel is two cells deep, so the flow is two-dimensional; flows
// computed in two dimensions shed somewhat faster than measured ones at high Reynolds numbers (the three-dimensional
// breakdown of the wake that slows it is missing), so the band is 0.18 to 0.26. The tunnel is 12 diameters wide: at 5 the
// flow squeezed past the cylinder 25% faster and St read 0.27. The cylinder sits a quarter of a cell off the centreline: a
// perfectly symmetric setup on a symmetric grid never starts shedding.
// 2026-12-12: 0.4875 Hz (St 0.244) at every probe with MacCormack velocity advection, about 5 s to run. (Semi-Lagrangian
// advection, more viscous, gave 0.41 Hz in a narrower tunnel.)
import { graph } from 'daedala';

const D = 0.5, U = 1, DX = 0.025;
export default graph('strouhal', g => {
  const axis = g.line('axis', { points: [[0, 0.013, -0.2], [0, 0.013, 0.25]] });
  const cylinder = g.sweep('cylinder', axis, { radius: D / 2, divisions: 48, caps: true });
  const air = g.smoke('tunnel', [g.points('no_sources', { positions: [] }), cylinder], {
    min: [-1, -3, 0], max: [5, 3, 2 * DX], dx: DX, seconds: 40, fps: 60, iterations: 200, inflow: U, openTop: false, buoyancy: 0,
    probes: [[1.5, 0.35, DX], [1.5, -0.35, DX], [3, 0, DX]],
  });
  g.assert('sheds_at_strouhal', air, {
    expect: [`within(detail.smoke.probes[0].frequency * ${D / U}, 0.18, 0.26)`, `within(detail.smoke.probes[1].frequency * ${D / U}, 0.18, 0.26)`, 'detail.smoke.probes[0].std[1] > 0.1'],
    values: ['detail.smoke.probes[0].frequency', 'detail.smoke.probes[1].frequency', 'detail.smoke.probes[2].frequency', 'detail.smoke.probes[0].std', 'detail.smoke.maxDivergence'],
  });
});
