// The temple, stone by stone: a Doric porch of six columns by three on a stepped platform, every stone a closed solid of its
// own. Blocks are prisms from their profiles with their edges rounded by the bevel op; the frieze's triglyph grooves and
// recessed metopes are cut by booleans; the drums are lofted from a fluted outline with entasis, the echinus is a lathe.
//
//   daedala test scenes/temple.ts
//   daedala render scenes/temple.ts temple --view persp
import { graph } from 'daedala';
import * as L from './lib.ts';

// stone ids: drums, echini, abaci, architrave, frieze, cornice, pediments and roof, in that order; the platform 1000 up
export function buildTemple(g: any) {
  return g.once('temple', () => {
    const cols = L.columns();
    let next = 0;
    const take = (n: number) => { const first = next; next += n; return first; };

    const drums = g.generate('drums', { code: L.drumCode, params: { cols, y0: L.Y0, shaftH: L.SHAFT_H, drums: L.NDRUM, flutes: L.NFLUTE, fseg: L.FSEG, rLo: L.R_LO, rHi: L.R_HI, bev: L.BEV, first: take(cols.length * L.NDRUM) } });
    const echinus = g.generate('echinus', { code: L.echinusCode, params: { cols, y: L.Y0 + L.SHAFT_H, profile: L.ECHINUS_PROFILE, segments: 64, first: take(cols.length) } });
    // each list is made once to count it, then again with its first id
    const abaci = L.abaci(take(cols.length));
    const arch = L.architrave(take(L.architrave(0).length));
    const fr = L.frieze(take(L.frieze(0).blocks.length));
    const corn = L.cornice(take(L.cornice(0).length));
    const ped = L.pediment(take(L.pediment(0).length));

    // the frieze: grooves and recesses cut by booleans, in two sets of blocks that never touch each other (a boolean
    // fuses solids that share a face)
    const friezeSets = [0, 1].map(set => g.boolean(`frieze_cut_${set}`, [
      g.generate(`frieze_blocks_${set}`, { code: L.prismCode, params: { stones: fr.blocks.filter(b => b.set === set).map(b => b.prism) } }),
      g.generate(`frieze_cutters_${set}`, { code: L.prismCode, params: { stones: fr.cutters.filter(c => c.set === set).map(c => c.prism) } }),
    ], { operation: 'difference' }));
    const blocks = g.generate('blocks', { code: L.prismCode, params: { stones: [...abaci, ...arch, ...corn, ...ped] } });
    // every block's edges rounded: three faces across a 2 cm round
    const bevelled = g.bevel('bevelled', g.merge('square_stones', [blocks, ...friezeSets]), { width: 0.02, segments: 3, angle: 40 });
    const stones = g.merge('stones', [drums, echinus, bevelled]);

    // the platform: three courses of blocks, rounded the same way; it stays put
    const platform = g.bevel('platform', g.generate('platform_blocks', { code: L.prismCode, params: { stones: L.platformBlocks() } }), { width: 0.02, segments: 3, angle: 40 });
    return { stones, platform, count: next };
  });
}

export default graph('temple', g => {
  const { stones, platform, count } = buildTemple(g);
  const temple = g.merge('temple', [stones, platform]);
  g.assert('stones_closed', stones, { expect: ['mesh.openEdges == 0', 'mesh.nonManifoldEdges == 0', `prim.stone.max == ${count - 1}`, 'prim.stone.min == 0'], values: ['prims', 'points'] });
  g.assert('platform_closed', platform, { expect: ['mesh.openEdges == 0', 'bbox.min.y == 0', `approx(bbox.max.y, ${L.Y0}, 1e-4)`] });
  // the porch's size: 11.5 m of columns along the front plus the cornice's reach, the apex of the pediment
  g.assert('temple_size', temple, { expect: [`approx(bbox.size.x, ${2 * (L.W / 2 + 0.85 + 2 * L.STEP_T)}, 1e-3)`, `approx(bbox.max.y, ${L.APEX}, 1e-3)`], values: ['bbox.size', 'prims'] });
  g.output(temple);
});
