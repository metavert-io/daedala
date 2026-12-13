// Particles held until a release time, and wind on released particles (the mpm op's release and drag attributes, wind setting).
// - A sand block held until 1 s has not moved at 0.5 s; released, it has slumped by 2 s.
// - An isolated grain falling through a steady wind of 3 m/s with drag k = 2 / s takes the wind's speed as
//   vx(t) = 3 (1 - exp(-k t)) = 1.896 m/s at 0.5 s, and falls toward its terminal speed: vy(t) = -(g / k) (1 - exp(-k t))
//   = -3.101 m/s (the drag acts on all of the velocity relative to the air).
import { graph } from 'daedala';

export default graph('wind-and-release', g => {
  const block = g.fill('block', { shape: 'box', center: [0, 0.4, 0], size: [0.4, 0.8, 0.4], spacing: 0.05, material: 'sand', seed: 1 });
  const held = g.wrangle('held', block, { reads: ['P'], writes: { release: 'f32' }, code: ({ n, release }) => { for (let i = 0; i < n; i++) release[i] = 1; } });
  const box = { min: [-1.5, 0, -1.5], max: [1.5, 1, 1.5], dx: 0.1, fps: 60, substeps: 20, bakeFps: 0 };
  const early = g.mpm('still_held', held, { ...box, seconds: 0.5 });
  g.assert('held_until_release', early, { expect: ['point.v.maxLength == 0', 'approx(bbox.max.y, 0.775, 0.02)'], values: ['point.v.maxLength', 'bbox.max.y'] });
  const late = g.mpm('released', held, { ...box, seconds: 2 });
  g.assert('slumps_after_release', late, { expect: 'bbox.max.y < 0.65', values: ['bbox.max.y'] });

  const grain = g.fill('grain', { shape: 'box', center: [0, 3, 0], size: [0.05, 0.05, 0.05], spacing: 0.05, material: 'sand', seed: 2 });
  const blown = g.mpm('blown', grain, { min: [-1, 0, -1], max: [3, 3.5, 1], dx: 0.1, seconds: 0.5, fps: 60, substeps: 20, bakeFps: 0, wind: { velocity: [3, 0, 0], drag: 2 } });
  g.assert('takes_the_wind', blown, { expect: ['points == 1', 'approx(point.v.mean.x, 1.896, 0.02)', 'approx(point.v.mean.y, -3.101, 0.02)'], values: ['point.v.mean'] });
});
