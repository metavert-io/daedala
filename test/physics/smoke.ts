// Smoke and moving air against answers that are known.
// Still air: with nothing to stir it, nothing moves.
// Taylor-Green vortex: u = sin x cos y, v = -cos x sin y in a pi x pi box is a steady solution of the inviscid flow
// equations (it satisfies the walls), so its kinetic energy, 0.5 (pi^2 / 2) 0.2 = 0.4935 in a box 0.2 deep, should stay; the
// solver's semi-Lagrangian advection loses some to numerical dissipation, and the flow must stay incompressible.
// Mass: in a closed box with no dissipation, the smoke present is what the source put in (less what advection smears away).
// Buoyancy: warm smoke rises above its source; smoke heavier than air, and not warm, settles below it.
// Measured 2026-12-11: still air 0; the vortex keeps 94.0% of its energy after 1 s at 64 x 64 (divergence 0.00019); the box
// holds 0.1163 of 0.112 injected (MacCormack; plain semi-Lagrangian lost 11%); warm smoke's centre at 0.66 m (source 0.4),
// heavy smoke's at 0.69 m (source 1.2).
import { graph } from 'daedala';

export default graph('smoke', g => {
  const still = g.smoke('still_air', [], { min: [0, 0, 0], max: [2, 2, 2], dx: 0.1, seconds: 1, ambient: 0.3 });
  g.assert('nothing_moves', still, { expect: 'detail.smoke.maxSpeed < 1e-6', values: ['detail.smoke.maxSpeed'] });

  const pi = Math.PI;
  const tg = g.smoke('taylor_green', [], { min: [0, 0, 0], max: [pi, pi, 0.2], dx: pi / 64, seconds: 1, fps: 60, iterations: 100, openTop: false, buoyancy: 0, initial: ['sin(x) * cos(y)', '-cos(x) * sin(y)', '0'] });
  g.assert('vortex_kept', tg, { expect: ['detail.smoke.kineticEnergy / 0.4935 > 0.85', 'detail.smoke.maxDivergence < 0.05'], values: ['detail.smoke.kineticEnergy / 0.4935', 'detail.smoke.maxDivergence'] });

  const box = { min: [-1, 0, -1], max: [1, 2, 1], dx: 0.1, openTop: false };
  const closed = g.smoke('closed_box', [], { ...box, seconds: 2, sources: [{ at: [0, 0.4, 0], radius: 0.25, density: 1, temperature: 1 }], buoyancy: 1 });
  g.assert('smoke_kept', closed, { expect: 'approx(detail.smoke.mass, detail.smoke.injected, 0.05)', values: ['detail.smoke.mass', 'detail.smoke.injected'] });
  g.assert('warm_rises', closed, { expect: 'detail.smoke.centroid[1] > 0.4 + 0.2', values: ['detail.smoke.centroid[1]'] });
  const heavy = g.smoke('heavy_smoke', [], { ...box, seconds: 2, sources: [{ at: [0, 1.2, 0], radius: 0.25, density: 1, temperature: 0 }], buoyancy: 1, weight: 3 });
  g.assert('heavy_sinks', heavy, { expect: 'detail.smoke.centroid[1] < 1.2 - 0.2', values: ['detail.smoke.centroid[1]'] });
  // turbulence stirs still air into motion that stays incompressible
  const stirred = g.smoke('stirred', [], { min: [0, 0, 0], max: [2, 2, 2], dx: 0.1, seconds: 1, turbulence: 2, turbulenceScale: 0.5, openTop: false, iterations: 80 });
  g.assert('turbulence_stirs', stirred, { expect: ['detail.smoke.maxSpeed > 0.05', 'detail.smoke.maxDivergence < 0.02 * detail.smoke.maxSpeed / 0.1'], values: ['detail.smoke.maxSpeed', 'detail.smoke.maxDivergence'] });
});
