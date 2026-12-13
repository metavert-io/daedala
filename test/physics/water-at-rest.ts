// Still water stays still: a layer of water filling its container must not start to move on its own
// (spurious currents from the pressure solve or the walls would show up as speed).
import { graph } from 'daedala';

export default graph('water-at-rest', g => {
  const layer = g.fill('layer', { shape: 'box', center: [0, 0.15, 0], size: [2.1, 0.3, 2.1], spacing: 0.05, material: 'water', seed: 3 });
  const sim = g.mpm('rest', layer, { min: [-1, 0, -1], max: [1, 0.8, 1], dx: 0.1, seconds: 2, fps: 60, substeps: 16, bakeFps: 0 });
  g.assert('keeps_its_depth', sim, { expect: ['within(2 * point.P.mean.y, 0.3, 0.01)', 'detail.mpm.alive == points'], values: ['2 * point.P.mean.y'] });
  // 2026-12-12: 0.001 m/s. Before the side walls became mirror planes (the solver's passes 3 and 3b), water rose up the four
  // vertical corners at 0.15 to 0.3 m/s.
  g.assert('stays_still', sim, { expect: 'point.v.maxLength < 0.01', values: ['point.v.maxLength', 'bbox.max.y'] });
});
