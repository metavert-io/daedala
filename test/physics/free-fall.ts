// Free fall: a block of water released from rest falls for 0.3 s without touching anything.
// Exact answer: v = -g t = -2.943 m/s; the centre drops g t^2 / 2 = 0.4415 m (from 3.0 to 2.5585).
import { graph } from 'daedala';

export default graph('free-fall', g => {
  const block = g.fill('block', { shape: 'box', center: [0, 3, 0], size: [0.4, 0.4, 0.4], spacing: 0.05, material: 'water', seed: 2 });
  const sim = g.mpm('fall', block, { min: [-1, 0, -1], max: [1, 4, 1], dx: 0.1, seconds: 0.3, fps: 60, substeps: 16, bakeFps: 0 });
  g.assert('velocity_is_gt', sim, { expect: ['approx(point.v.mean.y, -2.943, 0.01)', 'detail.mpm.alive == points'], values: ['point.v.mean.y'] });
  g.assert('drop_is_half_gt2', sim, { expect: 'within(bbox.center.y, 2.5585, 0.02)', values: ['bbox.center.y'] });
});
