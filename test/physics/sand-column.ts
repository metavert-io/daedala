// Granular column collapse against experiment.
// Lube, Huppert, Sparks & Hallworth (2004), "Axisymmetric collapses of granular columns", J. Fluid Mech. 508, 175-199.
// A dry sand cylinder of radius r0 and height h0 (aspect a = h0 / r0) is released on a rough floor. They found:
//   runout   (r_inf - r0) / r0 = 1.24 a          for a < 1.7     (1.6 a^0.5 above)
//   height   h_inf / r0 = 0.88 a^(1/6)          for a > 0.74
// Here r0 = 1 m, h0 = 1.5 m (a = 1.5): runout r_inf = 2.86 m, final height 0.94 m.
// Measured on the deposit: runout = the largest particle radius (r95 would be steadier; stats give max), height = max y.
//
// 2026-12-12, sand friction tan 32 deg (0.62) and a Coulomb floor (0.6): at dx 0.05 the runout is 2.79 m and the height
// 0.80 m. At dx 0.1 (ten cells across the radius) it stops at 2.35 m, so this runs at 0.05: 300,000 particles, about 15 s.
// Before, the floor "friction" was a damping that glued the foot of the pile (runout 1.93 m), and friction 0.75 (37 deg)
// gave 2.38 m at dx 0.05.
import { graph } from 'daedala';

export default graph('sand-column', g => {
  const column = g.fill('column', { shape: 'cylinder', center: [0, 0, 0], radius: 1, height: 1.5, spacing: 0.025, material: 'sand', seed: 1 });
  const sim = g.mpm('collapse', column, { min: [-4, 0, -4], max: [4, 2, 4], dx: 0.05, seconds: 4, fps: 60, substeps: 40, bakeFps: 0 });
  const radius = g.wrangle('radius', sim, {
    reads: ['P'], writes: { r: 'f32' },
    code: ({ n, P, r }) => { for (let i = 0; i < n; i++) r[i] = Math.hypot(P[i * 3], P[i * 3 + 2]); },
  });
  g.assert('mass_kept', sim, { expect: 'detail.mpm.alive == points' });
  g.assert('runout_lube_2004', radius, {
    expect: ['within(point.r.max, 2.86, 0.3)', 'within(bbox.max.y, 0.94, 0.2)', 'point.v.maxLength < 0.05'],
    values: ['point.r.max', 'bbox.max.y', 'point.v.maxLength'],
  });
});
