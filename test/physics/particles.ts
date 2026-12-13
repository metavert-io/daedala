// Particles (the particles op):
// - in a vacuum they fall freely: after 1 s at rest, y = y0 - g t^2 / 2 (to the integration step);
// - with drag they reach terminal speed g / drag;
// - on a ground that kills them they are gone once they reach it; bouncing they stay on it; sliding they stay put on a slope;
// - an emitter's rate adds that many per second; a burst all at once.
import { graph } from 'daedala';

export default graph('particles', g => {
  const fall = g.particles('free_fall', { seconds: 1, fps: 60, substeps: 4, emitters: [{ at: [0, 10, 0], spread: [1, 0, 1], burst: 1000, life: [5, 5] }] });
  g.assert('falls_freely', fall, { expect: ['detail.particles.alive == 1000', 'approx(point.P.mean.y, 10 - 9.81 / 2, 0.003)', 'approx(point.v.mean.y, -9.81, 0.001)'], values: ['point.P.mean.y', 'point.v.mean.y'] });
  const drift = g.particles('terminal', { seconds: 6, fps: 60, substeps: 4, drag: 2, wind: [1, 0, 0], emitters: [{ at: [0, 200, 0], burst: 500, life: [10, 10] }] });
  g.assert('terminal_speed', drift, { expect: ['approx(point.v.mean.y, -9.81 / 2, 0.01)', 'approx(point.v.mean.x, 1, 0.01)'], values: ['point.v.mean'] });
  const flat = g.heightfield('flat', { size: [20, 20], dx: 0.5, layers: { height: 0 } });
  const dies = g.particles('dies', [flat], { seconds: 1.5, emitters: [{ at: [0, 1, 0], spread: [3, 0, 3], burst: 800, life: [5, 5] }] });
  g.assert('die_on_the_ground', dies, { expect: ['detail.particles.emitted == 800', 'detail.particles.alive == 0'], values: ['detail.particles'] });
  const bounces = g.particles('bounces', [flat], { seconds: 3, onGround: 'bounce', bounce: 0.4, emitters: [{ at: [0, 2, 0], spread: [3, 0, 3], burst: 800, life: [9, 9] }] });
  g.assert('bounce_and_rest_on_the_ground', bounces, { expect: ['detail.particles.alive == 800', 'bbox.min.y >= -1e-4', 'bbox.max.y < 0.05'], values: ['bbox.min.y', 'bbox.max.y'] });
  const rate = g.particles('rate', { seconds: 2, fps: 30, emitters: [{ at: [0, 100, 0], rate: 150, life: [10, 10] }] });
  g.assert('emits_at_its_rate', rate, { expect: ['detail.particles.emitted == 300', 'detail.particles.alive == 300'], values: ['detail.particles'] });
});
