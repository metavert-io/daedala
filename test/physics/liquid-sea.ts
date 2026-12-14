// A liquid region set into the sea (the liquid op's `sea`, src/solvers/liquid-ocean.js): its open sides take the sea's waves
// in and let them out, in height and in velocity, with a relaxation zone along them; the box's floor too when it stands in
// deep water. What a page needs of it: the region's water stays at the sea's level (no rise, no pile-up at the sides), its
// surface meets the sea's at the sides, and what comes in goes out again.
// - A slab of the sea, 3 m square and 2.7 m deep, in deep water (a cliff's notch before the cliff is put in): a regular wave
//   0.5 m high, period 4 s (25 m long), eight periods measured after two to settle.
// - A box on a 2 m deep bed fed with a gale's sea brought in from deep water (openSea: each wave shoaled to 2 m).
// - A flume: waves 0.12 m high, period 2 s, in 0.5 m of water, over a step 0.12 m under the still water (they break on it),
//   then up a 1:10 beach.
// Measured 2026-12-12 (two runs; the GPU's races move the last digits): slab sides 7.4 to 7.8 % of the sea's rms off it
// (13 mm rms), its mean level 11 to 12 mm under the sea's, moving 1 mm over eight periods, volume in and out balanced to
// 0.02 % (13 % of the throughput the zone's own additions and removals); fed sea (Hs 0.8 m in 2 m): sides 13 to 18 %, the
// downwave side 26 % (the region's own outgoing waves meet the zone there), mean level 2 mm off; flume: H 0.125 m before
// the step, H/h 1.10 at its edge (breaking), 0.56 at its far end (broken, decaying), run-up 0.064 to 0.074 m against Hunt's
// 0.065 (ratio 0.97 to 1.13). Each case runs in a few seconds.
import { graph } from 'daedala';

export default graph('liquid-sea', g => {
  // the slab: every side and the floor at sea
  const slab = g.liquid('slab', [], { min: [-1.5, -1.3, -1.5], max: [1.5, 1.4, 1.5], dx: 0.15, seconds: 40, fps: 60, substeps: 1, maxSubsteps: 4, pressure: 'multigrid', cycles: 3,
    sea: { waves: { height: 0.5, period: 4 }, sides: ['x0', 'x1', 'z0', 'z1', 'y0'] } });
  // (the mean level: the region's surface less the sea's over the columns clear of the zone, over the first and the last period)
  g.assert('slab_mean_level_held', slab, { expect: ['detail.liquid.sea.periods >= 7.9', 'abs(detail.liquid.sea.mean.drift) < 0.01', 'abs(detail.liquid.sea.mean.all) < 0.025', 'abs(detail.liquid.sea.volume.drift) < 0.01 * detail.liquid.sea.volume.first'], values: ['detail.liquid.sea.mean', 'detail.liquid.sea.volume', 'detail.liquid.sea.periods'] });
  // (each side: the columns a cell inside it against the sea's surface there; rel: rms difference over the sea's rms)
  g.assert('slab_sides_meet_the_sea', slab, { expect: ['detail.liquid.sea.sides.x0.rel < 0.12', 'detail.liquid.sea.sides.x1.rel < 0.12', 'detail.liquid.sea.sides.z0.rel < 0.12', 'detail.liquid.sea.sides.z1.rel < 0.12', 'abs(detail.liquid.sea.sides.x0.bias) < 0.02', 'abs(detail.liquid.sea.sides.z1.bias) < 0.02'], values: ['detail.liquid.sea.sides'] });
  // (what came in through the sides and what went out, with the zone's own additions and removals, against what the box gained:
  // in particles, so exactly; imbalance is net less gained, 0 when every particle is accounted for)
  g.assert('slab_volume_flux_balanced', slab, { expect: ['detail.liquid.sea.flux.balance < 0.01', 'detail.liquid.sea.flux.imbalance == 0', 'detail.liquid.sea.flux.corrected < 0.25'], values: ['detail.liquid.sea.flux'] });

  // a box on the bed in 2 m of water, the open sea's gale brought to that depth
  const cove = g.liquid('fed_from_the_open_sea', [], { min: [-2, -2, -2], max: [2, 1.2, 2], dx: 0.16, seconds: 40, fps: 60, substeps: 1, maxSubsteps: 4, pressure: 'multigrid', cycles: 3,
    sea: { ocean: { wind: 14, fetch: 40000, heading: 0, seed: 5, choppiness: 0.5 }, depth: 2, breaking: 0.4, sides: ['x0', 'x1', 'z0', 'z1'], time: 'biggest', search: 300 } });
  g.assert('fed_sea_holds_its_level', cove, { expect: ['abs(detail.liquid.sea.mean.drift) < 0.05 * detail.liquid.sea.Hs', 'abs(detail.liquid.sea.mean.all) < 0.05 * detail.liquid.sea.Hs', 'detail.liquid.sea.flux.balance < 0.02'], values: ['detail.liquid.sea.mean', 'detail.liquid.sea.Hs', 'detail.liquid.sea.flux', 'detail.liquid.sea.time0'] });
  g.assert('fed_sea_sides_meet_it', cove, { expect: ['detail.liquid.sea.sides.x0.rel < 0.2', 'detail.liquid.sea.sides.z0.rel < 0.2', 'detail.liquid.sea.sides.z1.rel < 0.2', 'detail.liquid.sea.sides.x1.rel < 0.3'], values: ['detail.liquid.sea.sides'] });

  // the flume: 0.5 m deep; a step 0.12 m under the still water from x = 3 to 4.5; a 1:10 beach from there (its toe 0.12 m deep)
  const bed = g.heightfield('flume_bed', { size: [8, 0.1], dx: 0.025, center: [4, 0.05], layers: { height: '-0.5 + (x >= 3) * 0.38 + (x >= 4.5) * min((x - 4.5) * 0.1, 0.6)' } });
  const flume = g.liquid('flume', [g.points('nothing', { positions: [] }), bed], { min: [0, -0.6, 0], max: [8, 0.5, 0.1], dx: 0.025, seconds: 24, fps: 60, substeps: 1, maxSubsteps: 8, pressure: 'multigrid', cycles: 3,
    sea: { waves: { height: 0.12, period: 2, depth: 0.5 }, sides: ['x0'], runup: true, gauges: [[1.5, 0.05], [3.4, 0.05], [4.4, 0.05]] } });
  // (breaking: no higher than about the depth where it meets the step (McCowan's 0.78, Weggel's 0.6 to 1.2 on slopes), then
  // decaying across it toward a broken wave's stable height (0.4 h; Dally, Dean and Dalrymple 1985))
  g.assert('breaks_over_the_step', flume, { expect: ['within(detail.liquid.sea.gauge0.height, 0.12, 0.018)', 'detail.liquid.sea.gauge1.height / 0.12 > 0.6', 'detail.liquid.sea.gauge1.height / 0.12 < 1.2', 'detail.liquid.sea.gauge2.height / 0.12 > 0.35', 'detail.liquid.sea.gauge2.height / 0.12 < 0.78', 'detail.liquid.sea.gauge2.height < 0.75 * detail.liquid.sea.gauge1.height'], values: ['detail.liquid.sea.gauge0', 'detail.liquid.sea.gauge1', 'detail.liquid.sea.gauge2'] });
  // (run-up on the beach behind: Hunt (1959), R = xi H for breaking waves on a smooth slope, xi = tan(slope) / sqrt(H / L0),
  // L0 = g T^2 / (2 pi), H the wave's height at the beach's toe; measured run-ups scatter about it by some 30 % (Battjes 1974))
  g.assert('runs_up_the_beach', flume, { expect: ['detail.liquid.sea.runup / (0.1 / sqrt(detail.liquid.sea.gauge2.height / (9.81 * 4 / (2 * 3.14159265))) * detail.liquid.sea.gauge2.height) > 0.6', 'detail.liquid.sea.runup / (0.1 / sqrt(detail.liquid.sea.gauge2.height / (9.81 * 4 / (2 * 3.14159265))) * detail.liquid.sea.gauge2.height) < 1.4', 'abs(detail.liquid.sea.mean.drift) < 0.01'], values: ['detail.liquid.sea.runup', 'detail.liquid.sea.gauge2', 'detail.liquid.sea.mean', 'detail.liquid.sea.flux'] });
});
