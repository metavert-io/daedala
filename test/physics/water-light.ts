// Light in water (the medium op): the visibilities divers know, and the reds lost first.
// - The open ocean is clearest (50 m and more), a clear reef 30 to 50 m, a lagoon 10 to 25, green coastal water under 12.
// - Ten metres down on a reef, red daylight is nearly gone while most of the blue is left.
// - The critical angle for water's index (1.333) is 48.6 degrees: Snell's window is 97 degrees across.
import { graph } from 'daedala';

export default graph('water-light', g => {
  const ocean = g.medium('ocean', { type: 'ocean' }), reef = g.medium('reef', { type: 'reef' }), lagoon = g.medium('lagoon', { type: 'lagoon' }), coastal = g.medium('coastal', { type: 'coastal' });
  g.assert('ocean_clearest', ocean, { expect: 'detail.medium.visibility > 50', values: ['detail.medium.visibility'] });
  g.assert('reef_visibility', reef, { expect: ['within(detail.medium.visibility, 40, 10)', 'detail.medium.down.m10[0] < 0.05', 'detail.medium.down.m10[2] > 0.6', 'within(detail.medium.criticalAngle, 48.6, 0.05)'], values: ['detail.medium.visibility', 'detail.medium.down.m10'] });
  g.assert('lagoon_visibility', lagoon, { expect: 'within(detail.medium.visibility, 17.5, 7.5)', values: ['detail.medium.visibility'] });
  g.assert('coastal_murky', coastal, { expect: 'detail.medium.visibility < 12', values: ['detail.medium.visibility'] });
});
