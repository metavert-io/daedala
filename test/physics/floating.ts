// Floating (rigid's water and moorings): a raft of 450 kg/m^3 settles to its Archimedes draft in still water; tethered in a
// current it lies downstream at its line's length; in a sea it keeps floating, pitching and heaving.
import { graph } from 'daedala';

export default graph('floating', g => {
  const raft = g.box('raft', { size: [2, 0.4, 1], center: [0, 1, 0] });
  const still = g.rigid('settled', raft, { seconds: 12, density: 450, angularDamping: 0.5, water: { level: 0 } });
  // 450 / 1025 of 0.4 m is under: the bottom at -0.176, the centre at +0.024
  g.assert('floats_at_its_draft', still, { expect: ['within(bbox.center.y, 0.2 - 0.4 * 450 / 1025, 0.01)'], values: ['bbox.center.y', 'bbox.min.y'] });
  const tethered = g.rigid('tethered', g.transform('raft_low', raft, { translate: [0, -0.95, 0] }), { seconds: 25, density: 450, water: { level: 0, current: [0.8, 0] }, moorings: [{ at: [-1, 0.25, 0], anchor: [-4, 0.2, 0], length: 2.5 }] });
  g.assert('lies_downstream_on_its_line', tethered, { expect: ['bbox.min.x > -1.6', 'bbox.min.x < -1.4'], values: ['bbox.min.x', 'bbox.center'] });
  const sea = g.rigid('in_a_sea', g.transform('raft_sea', raft, { translate: [0, -0.95, 0] }), { seconds: 20, density: 450, water: { level: 0, waves: { wind: 12, fetch: 20000, seed: 2 } } });
  g.assert('keeps_floating_in_a_sea', sea, { expect: ['abs(bbox.center.y) < 0.8', 'point.v.maxLength > 0.05'], values: ['bbox.center.y', 'point.v.maxLength'] });
});
