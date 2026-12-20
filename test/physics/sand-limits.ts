// Wet sand (shallow's sand) where its explicit steps are tested hardest, and beside what it cannot move.
// - The ground water stays finite and its water is kept on fine cells and in coarse sand: its diffusion, K D dt / (S_y dx^2),
//   is 0.83 at dx 1 cm and 60 frames a second with the defaults, and in coarse sand (K 0.05 m/s) at dx 10 cm: past 2-D
//   explicit diffusion's limit of 0.25, so it must take substeps. A puddle soaking into a sand pan with its table 5 cm below
//   the surface, for 10 s: the water above and in the sand together kept within 1e-4 of what there was (chosen: rounding
//   over the substeps).
// - Sand beside a wall stays where it is: dry, flat sand round a 2 m wall (an obstacle) for 30 s. Slumping takes each face's
//   own slope between two cells, so the wall is no part of a sand cell's slope; its neighbours' bed moves less than 1 mm
//   (chosen).
// - Ridges of sand steeper than it stands slump the same whichever way they lie on the grid: along it, at 45 and at 30
//   degrees.
// - A spill over sand is found on the bed the water moved: a sand step steeper than the sand stands slumps while water runs
//   over it, and each spill point sits on the water's surface over the moved bed (within 0.1 mm, chosen).
import { graph } from 'daedala';

export default graph('sand-limits', g => {
  // a sand pan, a puddle in its middle third, the table 5 cm below the surface: the closed grid keeps every drop
  const kept = (name: string, dx: number, conductivity: number) => {
    const pan = g.heightfield(`${name}_pan`, { size: [1, 0.3], dx, layers: { height: 0, water: '0.02 * (abs(x) < 0.17)' } });
    const run = g.shallow(name, pan, { seconds: 10, fps: 60, manning: 0.03, sand: { table: -0.05, conductivity } });
    const total = g.wrangle(`${name}_total`, run, { code: ({ detail }) => { const w = detail.shallow.sand.water; detail.before = w.surface0 + w.ground0; detail.after = w.surface + w.ground; } });
    g.assert(`${name}_stays_finite_and_kept`, total, { expect: ['fields.terrain.layers.table.max < 1', 'fields.terrain.layers.table.min > -1', 'approx(detail.after, detail.before, 1e-4)'], values: ['detail.before', 'detail.after', 'fields.terrain.layers.table.min', 'fields.terrain.layers.table.max'] });
  };
  kept('fine_cells', 0.01, 5e-4);
  kept('coarse_sand', 0.1, 0.05);

  // dry, flat sand round a wall 2 m high and 0.2 m thick
  const yard = g.heightfield('yard', { size: [4, 1], dx: 0.05, layers: { height: 0, water: 0, wall: '2 * (abs(x) < 0.1)' } });
  const standing = g.shallow('wall_in_sand', yard, { seconds: 30, fps: 60, obstacles: 'wall', sand: { table: -1 } });
  const beside = g.fieldwrangle('beside_the_wall', standing, { reads: ['erosion', 'wall'], writes: ['sandMoved'], code: ({ n, erosion, wall, sandMoved }) => { for (let i = 0; i < n; i++) sandMoved[i] = wall[i] > 0 ? 0 : Math.abs(erosion[i]); } });
  g.assert('sand_beside_a_wall_stays', beside, { expect: 'fields.terrain.layers.sandMoved.max < 0.001', values: ['fields.terrain.layers.sandMoved.max'] });

  // dry sand ridges, their flanks at 0.778 (past the 0.675 the sand stands at), along the grid, across it at 45 degrees and at
  // 30: each slumps, its crest coming down by more than 5 cm in 20 s, and as much whichever way it lies, the sand each moves
  // within 25 % of the one along the grid (both chosen)
  const ridge = (name: string, deg: number) => {
    const c = Math.cos(deg * Math.PI / 180), sn = Math.sin(deg * Math.PI / 180);
    const f = g.heightfield(`${name}_sand`, { size: [8, 8], dx: 0.1, layers: { height: `5 - 0.778 * abs(${c} * x + ${sn} * z)`, water: 0 } });
    const run = g.shallow(name, f, { seconds: 20, fps: 30, sand: { table: -10 } });
    return g.fieldwrangle(`${name}_moved`, run, { reads: ['erosion'], writes: ['mark'], code: ({ n, erosion, mark, detail }) => { let m = 0, top = 0; for (let i = 0; i < n; i++) { m += Math.abs(erosion[i]); top = Math.max(top, erosion[i]); mark[i] = 0; } detail.moved = m; detail.top = top; } });
  };
  const r0 = ridge('ridge_0', 0), r45 = ridge('ridge_45', 45), r30 = ridge('ridge_30', 30);
  const ridges = g.wrangle('ridges', [r0, r45, r30], { code: ({ detail, input }) => { detail.top0 = detail.top; detail.moved0 = detail.moved; detail.top45 = input(1).geo.detail.top; detail.moved45 = input(1).geo.detail.moved; detail.top30 = input(2).geo.detail.top; detail.moved30 = input(2).geo.detail.moved; } });
  g.assert('ridges_slump_whichever_way_they_lie', ridges, { expect: ['detail.top0 > 0.05', 'detail.top45 > 0.05', 'detail.top30 > 0.05', 'approx(detail.moved45, detail.moved0, 0.25)', 'approx(detail.moved30, detail.moved0, 0.25)'], values: ['detail.top0', 'detail.top45', 'detail.top30', 'detail.moved0', 'detail.moved45', 'detail.moved30'] });

  // a sand step 0.3 m high over 0.15 m (steeper than the sand stands), water running over it from a spring upstream
  const step = g.heightfield('step', { size: [4, 0.4], dx: 0.05, layers: { height: 'clamp(-2 * x, 0, 0.3)', water: 0 } });
  const pour = g.shallow('spill_over_sand', step, { seconds: 8, fps: 60, manning: 0.03, sources: [{ at: [-1.5, 0], radius: 0.2, flow: 0.01 }], sand: { table: -1 }, spill: { drop: 0.01 } });
  const onSurface = g.fieldwrangle('spill_on_the_surface', [pour, pour], { reads: ['water', 'height'], writes: ['mark'], code: ({ n, water, height, mark, input, detail }) => {
    const p = input(1), cell = p.attr('cell'); let worst = 0;
    for (let k = 0; k < p.n; k++) { const c = cell[k]; worst = Math.max(worst, Math.abs(p.P[k * 3 + 1] - (height[c] + water[c]))); }
    for (let i = 0; i < n; i++) mark[i] = 0;
    detail.points = p.n; detail.worst = worst;
  } });
  g.assert('spill_on_the_moved_bed', onSurface, { expect: ['detail.points > 0', 'detail.worst < 1e-4', 'fields.terrain.layers.erosion.max > 0.005'], values: ['detail.points', 'detail.worst', 'fields.terrain.layers.erosion.max'] });
});
