// Checks for terrace, against what a terrace must be: a ramp of heights from -2.5 to 2.5 m stepped by 0.5 m has ten levels,
// 80 % of it lies on flats when a fifth of each step rises, it is never raised, and it keeps its extent.
//   daedala plugin test contours     (or: daedala test checks)
import { graph } from 'daedala';

export default graph('terrace-checks', g => {
  const ramp = g.heightfield('ramp', { size: [20, 4], dx: 0.05, layers: { height: '0.25 * x' } });
  const steps = g.terrace('steps', ramp, { step: 0.5, sharpness: 0.2 });
  g.assert('ten_levels', steps, { expect: 'detail.terrace.levels == 10', values: ['detail.terrace.levels'] });
  g.assert('flat_share', steps, { expect: 'approx(detail.terrace.flat, 0.8, 0.01)', values: ['detail.terrace.flat'] });
  g.assert('never_raised', steps, { expect: ['fields.terrain.layers.height.max <= 2.5', 'fields.terrain.layers.height.min >= -2.5'], values: ['fields.terrain.layers.height.max'] });
  const sheer = g.terrace('sheer', ramp, { step: 0.5, sharpness: 0 });
  g.assert('sheer_is_all_flat', sheer, { expect: 'detail.terrace.flat == 1' });
  const box = g.terrace('box_steps', g.box('box', { size: [1, 3, 1], divisions: 12 }), { step: 1, sharpness: 0 });
  g.assert('points_too', box, { expect: 'detail.terrace.levels == 4', values: ['bbox.size.y'] });
  const paddies = g.preset('paddies', 'paddies', ramp);
  g.assert('preset_steps', paddies, { expect: 'detail.terrace.levels == 20' });
});
