// A fractured block dropped onto the ground (fracture, then rigid).
// - Falling, the pieces move as one: touching pieces push on nothing while all fall at g, so after 0.5 s every piece moves at
//   g t = 4.905 m/s and the block keeps its size (no piece was pushed off by its neighbours: they fit exactly; the rigid op's
//   gap keeps their collision shapes a hair apart, which rounding would otherwise make overlap).
// - Landed, the pieces lie still on the ground, and the block has come apart (it spreads wider than it was).
// Glued (all pieces one body, rigid's glue), weighing 2,600 kg (25.5 kN):
// - unbreakable glue: it lands as one body;
// - glue of 50 kN, twice its weight: resting on the ground it holds (nothing pushes harder than its weight);
// - the same glue dropped 2 m: the impact pushes far harder than 50 kN for a moment, and pieces break off.
import { graph } from 'daedala';

export default graph('fracture-drop', g => {
  const block = g.fracture('pieces', g.box('block', { size: [1, 1, 1], center: [0, 2.5, 0] }), { count: 20, seed: 7 });
  const ground = g.box('ground', { size: [12, 1, 12], center: [0, -0.5, 0] });
  const falling = g.rigid('falling', [block, ground], { seconds: 0.5, fps: 60, substeps: 4, restitution: 0, gap: 0.002 });
  g.assert('falls_as_one', falling, { expect: ['approx(point.v.mean.y, -4.905, 0.01)', 'point.v.maxLength < 4.96', 'approx(bbox.size.x, 1, 0.01)', 'approx(bbox.size.y, 1, 0.01)'], values: ['point.v.mean.y', 'bbox.size'] });
  const landed = g.rigid('landed', [block, ground], { seconds: 4, fps: 60, substeps: 4, restitution: 0, angularDamping: 1, gap: 0.002 });
  const glued = g.wrangle('glued', block, { reads: ['P'], writes: { stone: 'f32' }, code: ({ n, stone }) => { for (let i = 0; i < n; i++) stone[i] = 1; } });
  const whole = g.rigid('lands_whole', [glued, ground], { seconds: 2, fps: 60, substeps: 4, restitution: 0, gap: 0.002, glue: 'stone' });
  g.assert('unbreakable_glue_holds', whole, { expect: ['detail.rigid.bodies == 1', 'detail.rigid.broken == 0', 'detail.rigid.pieces == 20'], values: ['detail.rigid'] });
  const resting = g.rigid('rests', [g.transform('on_ground', glued, { translate: [0, -2, 0] }), ground], { seconds: 2, fps: 60, substeps: 4, restitution: 0, gap: 0.002, glue: 'stone', glueStrength: 50000 });
  g.assert('glue_holds_its_weight', resting, { expect: ['detail.rigid.broken == 0', 'point.v.maxLength < 0.05'], values: ['detail.rigid'] });
  const smashed = g.rigid('smashes', [glued, ground], { seconds: 2, fps: 60, substeps: 4, restitution: 0, gap: 0.002, glue: 'stone', glueStrength: 50000 });
  g.assert('glue_breaks_on_impact', smashed, { expect: ['detail.rigid.broken >= 5', 'detail.rigid.bodies >= 6'], values: ['detail.rigid'] });
  g.assert('lies_on_the_ground', landed, { expect: ['within(bbox.min.y, 0, 0.03)', 'point.v.maxLength < 0.05', 'bbox.size.x > 1.2 || bbox.size.z > 1.2'], values: ['bbox.min.y', 'bbox.size', 'point.v.maxLength'] });
});
