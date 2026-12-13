// Volume is kept: a 1 m cube of water collapses into a 2 m container (walls within half a cell: 2.1 m inside) and settles.
// Each particle carries (dx / 2)^3 = 1.25e-4 m^3; 8,000 particles = 1 m^3, so the settled depth is 1 / 2.1^2 = 0.227 m
// and the particles' mean height is half of that. Water is slightly compressible in the solver (K = 900 m^2/s^2):
// the bottom compresses by g h / K, about 0.25%, which is far inside the tolerance.
import { graph } from 'daedala';

export default graph('water-settle', g => {
  const cube = g.fill('cube', { shape: 'box', center: [-0.45, 0.5, -0.45], size: [1, 1, 1], spacing: 0.05, material: 'water', seed: 4 });
  const sim = g.mpm('settle', cube, { min: [-1, 0, -1], max: [1, 1.2, 1], dx: 0.1, seconds: 6, fps: 60, substeps: 16, bakeFps: 5 });
  g.assert('count', cube, { expect: 'points == 8000' });
  g.assert('nothing_lost', sim, { expect: 'detail.mpm.alive == points' });
  // 2026-12-11: 0.231 m (dx 0.05: 0.2396 vs 0.2380). Before the ghost-mass fix in the solver it settled a cell short (0.125 m).
  g.assert('depth_from_volume', sim, { expect: 'approx(2 * point.P.mean.y, 0.227, 0.03)', values: ['2 * point.P.mean.y', 'bbox.max.y', 'point.v.maxLength'] });
});
