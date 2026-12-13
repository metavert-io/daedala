// The notch at sea: a sea cliff with a slot cut into it at the waterline, boulders fallen at its foot, and the open sea's
// swell running in. The cliff is a rock face from the modelling kit (beds set back in ledges, noise at three scales), the slot
// cut out of it with a boolean (a rough cutter of its own); the boulders are the stone op's. Their signed-distance volume
// (sdf) is the liquid's obstacle. The liquid op's box stands in deep water in front of the cliff, its sea sides (and its
// floor) open to the waves (src/solvers/liquid-ocean.js); the swell runs in under the overhang, slaps the back of the slot
// and drains.
// - The cliff and the boulders are closed (the sdf's inside is decided by parity), and the slot goes through the face.
// - The sea comes into the slot: water at its back, under the roof, at the end.
// - In front of the cliff the region's mean level holds to the sea's (wave gauges 1.7 m off the face; the op's own mean over
//   the columns clear of the zone takes in the run-up on the face, a sheet's top, not the water's level), and the box neither
//   fills nor drains: what came in through the sides, what the zone added and took away and what went out add up to what it
//   gained, and its volume over the last period is within 5 % of the first's. (The op's flux balance compares the box's end
//   with its start, one instant each, which in seas of Hs 1.3 m over a box 4 m across is mostly the waves' phase.)
// - The seaward side meets the sea, the cliff's reflection running back out through it (the sides along z run into the cliff,
//   where the reflected waves make the region's surface differ from the open sea's, as it should).
//
//   daedala test scenes/notch.ts           daedala params set notchSwell=1.6 notchPeriod=10
import { graph } from 'daedala';
import { NOTCH, cliffCode, slotCode, nothing } from './lib.ts';

export const notchParams = (g: any) => ({
  swell: g.param('notchSwell', { type: 'number', default: NOTCH.swell.height, min: 0.2, max: 2.5, step: 0.1, doc: 'm: the swell\'s height at the notch (on top of a fresh 10 m/s wind sea)' }),
  period: g.param('notchPeriod', { type: 'number', default: NOTCH.swell.period, min: 4, max: 14, step: 0.5, doc: 's: the swell\'s period' }),
  dx: g.param('notchDx', { type: 'number', default: 0.1, min: 0.06, max: 0.16, step: 0.01, doc: 'm: the liquid\'s cell at the notch (59,000 cells at 0.1)' }),
});

// the cliff with its slot, the boulders (closed, and split along their sharp edges for drawing) and the sdf of both
export function buildNotchRock(g: any) {
  return g.once('notch_rock', () => {
    const body = g.generate('cliff_body', { code: cliffCode, params: { ...NOTCH.cliff, fine: 0.12, coarse: 0.7, seed: 4 } });
    const cutter = g.generate('slot_cutter', { code: slotCode, params: { ...NOTCH.slot, cell: 0.1, seed: 9 } });
    const cliff = g.normal('cliff', g.boolean('cliff_cut', [body, cutter], { operation: 'difference' }));
    const S = NOTCH.stones, plan = g.points('boulder_plan', { positions: S.map(s => s.at), attribs: { kind: S.map(s => s.kind), size: S.map(s => s.size), seed: S.map(s => s.seed), yaw: S.map(s => s.yaw), squash: S.map(s => s.squash) } });
    const boulders = g.stone('boulders', plan, { density: 1200 });
    const bouldersClosed = g.stone('boulders_closed', plan, { density: 1200, split_points: false });
    const lo = NOTCH.box.min.map(v => v - 0.3), hi = NOTCH.box.max.map(v => v + 0.3);
    const sdf = g.sdf('notch_sdf', [cliff, bouldersClosed], { dx: 0.05, box: [lo, hi] });
    return { body, cutter, cliff, boulders, bouldersClosed, sdf };
  });
}

// the run; with a cache (the bake), a stretch of the biggest sets written as a streamed cache for the page's baked playback
export function buildNotch(g: any, cache: any = null) {
  return g.once(cache ? 'notch_baked' : 'notch', () => {
    const { sdf } = buildNotchRock(g), p = notchParams(g);
    const sea = { ocean: { ...NOTCH.ocean, swell: { height: p.swell, period: p.period, heading: NOTCH.swell.heading } }, sides: NOTCH.sides, time: 'biggest', gauges: NOTCH.gauges };
    const notch = g.liquid(cache ? 'notch_baked' : 'notch', [nothing(g), sdf], {
      min: NOTCH.box.min, max: NOTCH.box.max, dx: p.dx, seconds: cache ? cache.seconds : 8 * p.period, fps: 60, substeps: 1, maxSubsteps: 4,
      pressure: 'multigrid', cycles: 3, sea, probes: [[1.5, -0.3, 0], [1.5, 0.4, 0]],
      ...(cache ? { whitewater: true, whitewaterOptions: { count: 60000, trappedAir: 6, crest: 10, speed: [1.6, 5] }, cache: { dir: cache.dir, fps: cache.fps, whitewater: true, surface: cache.surface, above: cache.above } } : {}),
    });
    return { notch };
  });
}

export default graph('notch', g => {
  const { body, cutter, cliff, boulders, bouldersClosed } = buildNotchRock(g);
  const { notch } = buildNotch(g);
  g.assert('cliff_is_closed', cliff, { expect: ['mesh.openEdges == 0', 'mesh.nonManifoldEdges == 0', 'bbox.min.x < -0.5', `bbox.size.z > ${NOTCH.cliff.z[1] - NOTCH.cliff.z[0] - 0.01}`], values: ['prims', 'bbox.min', 'bbox.max'] });
  g.assert('slot_cut_through', cliff, { expect: ['detail.boolean.volume < detail.boolean.inputVolumes[0] - 1.5'], values: ['detail.boolean'] });
  g.assert('boulders_are_closed', bouldersClosed, { expect: ['mesh.openEdges == 0', `detail.stone.stones == ${NOTCH.stones.length}`], values: ['prims', 'detail.stone'] });
  // the sea in the slot: its back, below the sea's level, holds water at the end
  g.assert('sea_in_the_slot', notch, { expect: ['detail.liquid.probe0.density > 0.5'], values: ['detail.liquid.probe0', 'detail.liquid.probe1'] });
  g.assert('mean_level_held', notch, { expect: ['abs(detail.liquid.sea.gauge0.mean) < 0.03 * detail.liquid.sea.Hs', 'abs(detail.liquid.sea.gauge1.mean) < 0.03 * detail.liquid.sea.Hs', 'detail.liquid.sea.periods > 12'], values: ['detail.liquid.sea.gauge0', 'detail.liquid.sea.gauge1', 'detail.liquid.sea.gauge2', 'detail.liquid.sea.Hs', 'detail.liquid.sea.mean'] });
  g.assert('volume_in_and_out_balanced', notch, { expect: ['abs(detail.liquid.sea.flux.net - detail.liquid.sea.flux.gained) < 1e-6', 'abs(detail.liquid.sea.volume.drift) < 0.05 * detail.liquid.sea.volume.first'], values: ['detail.liquid.sea.flux', 'detail.liquid.sea.volume'] });
  g.assert('seaward_side_meets_the_sea', notch, { expect: ['detail.liquid.sea.sides.x0.rel < 0.35', 'abs(detail.liquid.sea.sides.x0.bias) < 0.1'], values: ['detail.liquid.sea.sides'] });
  g.output(cliff, boulders, notch);
  void body; void cutter;
});
