// Strands (the strands op): rockweed 0.6 m long on a flat ledge.
// - Covered by still water it floats up: its tip stands most of its length above its root.
// - Uncovered, it falls limp onto the ledge, its tip on the rock (in a heap round its root, as rockweed lies at low tide).
// - Covered by a current it streams downstream.
// - It never stretches: every segment keeps its length.
// - As the tide leaves it, it settles onto the ledge and stays still there; awash (the swell lapping 2 cm over and under it)
//   it lies still too, instead of bobbing in and out of the surface.
// - Seagrass in the surge (no current) sways to and fro at the surge's period, about where it stands.
// - With a restoring stiffness it leans less into a current than without, and stands up again when the current stops.
// - Under a rock (an sdf) it floats up against it and never into it.
import { graph } from 'daedala';

export default graph('strands', g => {
  const ledge = g.heightfield('ledge', { size: [12, 12], dx: 0.25, layers: { height: 0 } });
  const roots = g.points('roots', { positions: Array.from({ length: 25 }, (_, i) => [(i % 5) * 2 - 4, 0, Math.floor(i / 5) * 2 - 4]), attribs: { length: Array(25).fill(0.6) } });
  const covered = g.strands('covered', [roots, ledge], { level: 1.5, buoyancy: 3, seconds: 4 });
  g.assert('floats_up_under_water', covered, { expect: ['detail.strands.meanTipRise > 0.5'], values: ['detail.strands.meanTipRise'] });
  const dry = g.strands('dry', [roots, ledge], { level: -1, seconds: 4 });
  g.assert('lies_on_the_ledge_in_the_air', dry, { expect: ['detail.strands.meanTipRise < 0.03', 'bbox.min.y >= 0', 'bbox.size.x > 8.05'], values: ['detail.strands.meanTipRise', 'bbox.size'] });
  const current = g.strands('current', [roots, ledge], { level: 1.5, flow: [0.6, 0, 0], buoyancy: 3, seconds: 4 });
  g.assert('streams_with_the_current', current, { expect: ['bbox.max.x > 4.3', 'bbox.min.x > -4.05'], values: ['bbox.min.x', 'bbox.max.x'] });
  const ebb = g.strands('ebb', [roots, ledge], { level: 0.5, tide: { to: -0.3, seconds: 3 }, buoyancy: 3, seconds: 6 });
  g.assert('settles_as_the_tide_leaves', ebb, { expect: ['detail.strands.meanTipRise < 0.03', 'detail.strands.meanSpeed < 0.002', 'bbox.min.y >= 0'], values: ['detail.strands.meanTipRise', 'detail.strands.meanSpeed', 'bbox.min.y'] });
  const awash = g.strands('awash', [roots, ledge], { level: 0.012, tide: { swell: [0.02, 1.5] }, buoyancy: 3, seconds: 6 });
  g.assert('lies_still_awash', awash, { expect: ['detail.strands.meanTipRise < 0.03', 'detail.strands.meanAccel < 1.5'], values: ['detail.strands.meanTipRise', 'detail.strands.meanSpeed', 'detail.strands.meanAccel'] });
  const segs = g.wrangle('segment_lengths', covered, { reads: ['P', 'strand'], writes: { err: 'f32' }, code: ({ n, P, strand, err }) => {
    for (let i = 1; i < n; i++) err[i] = strand[i] === strand[i - 1] ? Math.abs(Math.hypot(P[i * 3] - P[i * 3 - 3], P[i * 3 + 1] - P[i * 3 - 2], P[i * 3 + 2] - P[i * 3 - 1]) - 0.12) : 0;
  } });
  g.assert('never_stretches', segs, { expect: 'point.err.max < 0.0024', values: ['point.err.max'] });
  // seagrass: 30 cm blades, a little buoyant, springing back; a surge of 0.3 m/s along x every 7 s
  const grass = g.points('grass', { positions: Array.from({ length: 36 }, (_, i) => [(i % 6) * 0.3 - 0.75, 0, Math.floor(i / 6) * 0.3 - 0.75]), attribs: { length: Array(36).fill(0.3) } });
  const sway = g.strands('sway', [grass, ledge], { level: 2, buoyancy: 1, restore: 1.5, stiffness: 0.5, drag: 6, surge: [0.3, 0, 0, 7], seconds: 28, fps: 30, record: true, nodes: 6 });
  g.assert('sways_with_the_surge', sway, { expect: ['within(detail.strands.tips.period, 7, 0.8)', "detail.strands.tips.axis == 'x'", 'within(detail.strands.tips.mean[0], 0, 0.06)', 'detail.strands.tips.spread[0] > 0.03'], values: ['detail.strands.tips'] });
  const leanSoft = g.strands('lean_soft', [grass, ledge], { level: 2, buoyancy: 1, drag: 6, flow: [0.4, 0, 0], seconds: 6, fps: 30 });
  const leanStiff = g.strands('lean_stiff', [grass, ledge], { level: 2, buoyancy: 1, drag: 6, restore: 3, flow: [0.4, 0, 0], seconds: 6, fps: 30 });
  g.assert('restoring_leans_less', leanStiff, { expect: 'detail.strands.meanTipRise > 0.2', values: ['detail.strands.meanTipRise'] });
  g.assert('limp_leans_more', leanSoft, { expect: 'detail.strands.meanTipRise < 0.2', values: ['detail.strands.meanTipRise'] });
  // a slab of rock 25 cm over the ledge: buoyant weed 60 cm long rises against it
  const slab = g.sdf('slab', g.box('slab_box', { size: [12, 0.2, 12], center: [0, 0.35, 0] }), { dx: 0.05, box: [[-6.5, -0.2, -6.5], [6.5, 1, 6.5]] });
  const under = g.strands('under_rock', [roots, ledge, slab], { level: 1.5, buoyancy: 3, seconds: 4, radius: 0.02 });
  g.assert('kept_out_of_rock', under, { expect: ['bbox.max.y < 0.25 - 0.015', 'detail.strands.meanTipRise > 0.15'], values: ['bbox.max.y', 'detail.strands.meanTipRise'] });
});
