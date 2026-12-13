// Rigid bodies against Newton and Coulomb.
// Free fall: a block released from rest falls v = -g t; after 0.5 s, -4.905 m/s and 1.226 m down.
// Rest: a 0.4 m cube dropped onto flat ground comes to rest with its centre 0.2 m above it.
// Friction on a slope: a block on a 20 degree incline stays put when the friction coefficient is above tan 20 = 0.364; at
// mu = 0.3 it slides down with a = g (sin 20 - mu cos 20) = 0.590 m/s^2, so 1 s after release it moves at 0.590 m/s.
// Measured 2026-12-11: -4.905 m/s; centre at 0.19993 m; held at 0 m/s; 0.5918 m/s.
import { graph } from 'daedala';

export default graph('rigid-slope', g => {
  const block = (name: string, y: number) => g.box(name, { size: [0.4, 0.4, 0.4], center: [0, y, 0] });
  const ground = g.box('ground', { size: [8, 0.5, 8], center: [0, -0.25, 0] });

  const fall = g.rigid('fall', block('falling', 5), { seconds: 0.5, fps: 60, substeps: 4 });
  g.assert('free_fall', fall, { expect: ['approx(point.v.mean.y, -4.905, 0.01)', 'within(bbox.center.y, 5 - 1.226, 0.01)'], values: ['point.v.mean.y', 'bbox.center.y'] });

  const settled = g.rigid('settled', [block('settling', 0.5), ground], { seconds: 2, friction: 0.6, restitution: 0 });
  g.assert('rests_at_half_height', settled, { expect: ['within(bbox.center.y, 0.2, 0.005)', 'point.v.maxLength < 0.01'], values: ['bbox.center.y', 'point.v.maxLength'] });

  // the incline: ground and block tilted together by 20 degrees about z, the block resting on it
  const tilt = (name: string, src: any) => g.transform(name, src, { rotate: [0, 0, 20] });
  const slope = tilt('slope', ground);
  const onSlope = (name: string, mu: number) => g.rigid(name, [tilt(`${name}_block`, block(`${name}_flat`, 0.2005)), slope], { seconds: 1, fps: 60, substeps: 8, friction: mu, restitution: 0 });
  g.assert('holds_at_mu_0_5', onSlope('grip', 0.5), { expect: 'point.v.maxLength < 0.01', values: ['point.v.maxLength'] });
  g.assert('slides_at_mu_0_3', onSlope('slide', 0.3), { expect: 'approx(len(point.v.mean), 0.590, 0.02)', values: ['len(point.v.mean)'] });
});
