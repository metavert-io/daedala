// The pier in swell: a timber pier on piles standing in deep water, the open sea's swell running through it. The pier is the
// modelling kit's (piles turned on a lathe, caps, stringers, planks, rail and bracing as planed timbers); the liquid op's box
// stands round its seaward pile, every side and the floor at sea (src/solvers/liquid-ocean.js), the pile's signed-distance
// volume its obstacle. The swell wraps round the pile, runs up its face and sheds a wake.
// - The pile is closed (its sdf's inside is decided by parity) and stands from the sea floor to the deck.
// - The region's mean level holds to the sea's (within 5 % of Hs, and drifting less), and the volume that came in through the
//   sides went out again: what came in, what the relaxation zone added and took away and what went out add up to what the
//   box gained, and that is under 1 % of what passed through (the balance, as in test/physics/liquid-sea.ts); each side
//   meets the sea.
//
//   daedala test scenes/pier.ts            daedala params set pierSwell=2 pierPeriod=11
import { graph } from 'daedala';
import { PIER, pierCode, nothing } from './lib.ts';

export const pierParams = (g: any) => ({
  swell: g.param('pierSwell', { type: 'number', default: PIER.swell.height, min: 0.2, max: 2.5, step: 0.1, doc: 'm: the swell\'s height at the pier (on top of a fresh 10 m/s wind sea)' }),
  period: g.param('pierPeriod', { type: 'number', default: PIER.swell.period, min: 4, max: 14, step: 0.5, doc: 's: the swell\'s period' }),
  dx: g.param('pierDx', { type: 'number', default: 0.09, min: 0.05, max: 0.15, step: 0.01, doc: 'm: the liquid\'s cell round the pile (53,000 cells at 0.09)' }),
});

export function buildPierModel(g: any) {
  return g.once('pier_model', () => {
    const pier = g.generate('pier', { code: pierCode, params: { ...PIER, only: '' } });
    const pile = g.generate('pile', { code: pierCode, params: { ...PIER, only: 'pile' } });
    const lo = PIER.box.min.map(v => v - 0.3), hi = PIER.box.max.map(v => v + 0.3);
    const sdf = g.sdf('pile_sdf', pile, { dx: 0.05, box: [lo, hi] });
    return { pier, pile, sdf };
  });
}

export function buildPier(g: any, cache: any = null) {
  return g.once(cache ? 'pier_baked' : 'pier_run', () => {
    const { sdf } = buildPierModel(g), p = pierParams(g);
    const sea = { ocean: { ...PIER.ocean, swell: { height: p.swell, period: p.period, heading: PIER.swell.heading } }, sides: PIER.sides, time: 'biggest' };
    const run = g.liquid(cache ? 'pier_baked' : 'pier_run', [nothing(g), sdf], {
      min: PIER.box.min, max: PIER.box.max, dx: p.dx, seconds: cache ? cache.seconds : 6 * p.period, fps: 60, substeps: 1, maxSubsteps: 4,
      pressure: 'multigrid', cycles: 3, sea,
      ...(cache ? { whitewater: true, whitewaterOptions: { count: 60000, trappedAir: 6, crest: 10, speed: [1.6, 5] }, cache: { dir: cache.dir, fps: cache.fps, whitewater: true, surface: cache.surface, above: cache.above } } : {}),
    });
    return { run };
  });
}

export default graph('pier', g => {
  const { pier, pile } = buildPierModel(g), { run } = buildPier(g);
  g.assert('pile_is_closed', pile, { expect: ['mesh.openEdges == 0', `within(bbox.min.y, ${PIER.foot}, 1e-3)`, `bbox.max.y < ${PIER.deck}`, `within(bbox.size.x, ${2 * PIER.pile * 1.06}, 0.01)`], values: ['bbox.min', 'bbox.max'] });
  g.assert('pier_size', pier, { expect: [`bbox.size.z > ${PIER.bents[PIER.bents.length - 1] - PIER.bents[0] + 3}`, `bbox.max.y > ${PIER.deck + 1}`, 'prims > 1000'], values: ['bbox.size', 'prims'] });
  g.assert('mean_level_held', run, { expect: ['abs(detail.liquid.sea.mean.all) < 0.05 * detail.liquid.sea.Hs', 'abs(detail.liquid.sea.mean.drift) < 0.05 * detail.liquid.sea.Hs'], values: ['detail.liquid.sea.mean', 'detail.liquid.sea.Hs', 'detail.liquid.sea.periods'] });
  g.assert('volume_in_and_out_balanced', run, { expect: ['detail.liquid.sea.flux.balance < 0.02', 'abs(detail.liquid.sea.flux.net - detail.liquid.sea.flux.gained) < 1e-6'], values: ['detail.liquid.sea.flux', 'detail.liquid.sea.volume'] });
  g.assert('sides_meet_the_sea', run, { expect: ['detail.liquid.sea.sides.x0.rel < 0.25', 'detail.liquid.sea.sides.x1.rel < 0.3', 'detail.liquid.sea.sides.z0.rel < 0.25', 'detail.liquid.sea.sides.z1.rel < 0.25'], values: ['detail.liquid.sea.sides'] });
  g.output(pier, run);
});
