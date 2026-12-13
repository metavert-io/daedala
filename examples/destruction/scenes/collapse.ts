// The collapse: every stone of the temple cut into Voronoi pieces (fracture, with seeds of our own: more where the boulder
// goes through), the pieces of one stone glued into one body, and a boulder thrown into the front row. Rigid bodies (Rapier):
// stones rest on each other unglued (dry stone), the platform and the ground are static, and a glued piece breaks off its
// stone when a contact pushes on it harder than the glue holds.
//
// The solver collides each piece as its convex hull, so it gets each piece's hull points only (the extreme points in 42
// directions), not the drawn mesh: the run's frames stay small, and the bake fits every piece's motion from its hull points.
//
// Before the throw, the temple settles once with glue that never breaks: the solver's shapes are shrunk by the gap (2 mm), so
// every stone first drops onto the one below; done in the run itself, that drop would knock the glue loose everywhere at once.
//
//   daedala test scenes/collapse.ts
//   daedala params set boulderSpeed=20 glueStrength=300000 && daedala bake
import { graph } from 'daedala';
import * as L from './lib.ts';
import { buildTemple } from './temple.ts';

// the pieces, and the extreme points of each (what the solver collides)
export function buildPieces(g: any) {
  return g.once('pieces', () => {
    const { stones, platform, count } = buildTemple(g);
    const perStone = g.param('piecesPerStone', { type: 'int', default: 8, min: 1, max: 30, doc: 'Voronoi pieces in a drum-sized stone (more in bigger stones, up to three times as many where the boulder goes through)' });
    const line = { start: L.BOULDER.start, dir: [L.BOULDER.dir[0], L.BOULDER.dir[1] - 2.2, L.BOULDER.dir[2]], t0: 8.5, t1: 17.5, radius: 2.3 };
    const seeds = g.generate('seeds', [stones], { code: L.seedCode, params: { perStone, max: 60, line }, seed: 3 });
    const cut = g.fracture('cut', [stones, seeds], { by: 'stone', neighbours: 32 });
    const pieces = g.generate('pieces', [cut], { code: L.tidyCode, params: { eps: 2e-5 } });
    const hull = g.generate('hull_points', [pieces], { code: L.hullCode, params: { density: L.MARBLE, minVolume: 2e-5 } });
    return { stones, platform, seeds, cut, pieces, hull, count };
  });
}

// the boulder: a natural stone from the stone op, heavy (7,800 kg/m3), thrown from the right
export function buildBoulder(g: any) {
  return g.once('boulder', () => {
    const speed = g.param('boulderSpeed', { type: 'number', default: L.BOULDER.speed, min: 5, max: 60, step: 0.5, doc: 'm/s: how fast the boulder is thrown at the front row' });
    const plan = g.points('boulder_plan', { positions: [L.BOULDER.start], attribs: { kind: [0], size: [L.BOULDER.size], squash: [0.92], seed: [7], yaw: [30] } });
    const rock = g.stone('boulder_rock', plan, { density: 900, splits: 4, chips: 14 });
    const l = Math.hypot(...L.BOULDER.dir), v = L.BOULDER.dir.map(c => c / l * speed);
    const boulder = g.wrangle('boulder', rock, {
      writes: { piece: 'i32', part: 'i32', density: 'f32', v: 'f32x3' }, params: { v, density: L.BOULDER.density },
      code: ({ n, piece, part, density, v, params }: any) => { for (let i = 0; i < n; i++) { piece[i] = 100000; part[i] = -1; density[i] = params.density; v.set(params.v, i * 3); } },
    });
    return { boulder, speed };
  });
}

const SIM = { piece: 'piece', glue: 'part', friction: 0.85, restitution: 0.12, gap: 0.002, fps: 30, substeps: 10 };

export function buildCollapse(g: any) {
  return g.once('collapse', () => {
    const { platform, hull } = buildPieces(g);
    const { boulder } = buildBoulder(g);
    const glueStrength = g.param('glueStrength', { type: 'number', default: 1e6, min: 0, max: 5e6, step: 1e4, doc: 'N: a piece breaks off its stone when a contact pushes on it harder than this (0: never). At 400 kN or less the loaded columns crack under the temple\'s own weight; it stands from about 500 kN' });
    const statics = g.merge('statics', [platform, g.box('ground', { size: [240, 1, 240], center: [0, -0.5, 0] })]);
    // settle: every stone onto the one below it, glue that never breaks, then everything at rest
    const settled = g.rigid('settle', [hull, statics], { ...SIM, seconds: 1, glueStrength: 0 });
    const atRest = g.wrangle('at_rest', settled, { writes: { v: 'f32x3' }, code: ({ n, v }: any) => { v.fill(0); } });
    // the temple left alone, for the check that it stands
    const standing = g.rigid('standing', [atRest, statics], { ...SIM, seconds: 4, glueStrength });
    const stood = g.wrangle('stood', [standing, atRest], {
      reads: ['P', 'piece'], code: ({ n, P, piece, input, detail }: any) => {
        const R = input(1).P; let max = 0, moved = new Set();
        for (let i = 0; i < n; i++) { const d = Math.hypot(P[i * 3] - R[i * 3], P[i * 3 + 1] - R[i * 3 + 1], P[i * 3 + 2] - R[i * 3 + 2]); if (d > max) max = d; if (d > 0.01) moved.add(piece[i]); }
        detail.stand = { maxMove: max, piecesMoved: moved.size };
      },
    });
    // the throw: 8 s at 30 steps a second (ten substeps each), 15 frames a second kept for the page
    const collapse = g.rigid('collapse', [g.merge('thrown', [atRest, boulder]), statics], { ...SIM, seconds: 8, bakeFps: 15, glueStrength });
    return { statics, settled, atRest, standing, stood, collapse, glueStrength };
  });
}

export default graph('collapse', g => {
  const { stones, seeds, cut, pieces, hull, count } = buildPieces(g);
  const { boulder } = buildBoulder(g);
  const { stood, collapse, atRest } = buildCollapse(g);
  // the cut keeps every stone's volume, and every piece is a closed solid
  g.assert('cut_keeps_volume', cut, { expect: ['mesh.openEdges == 0', 'approx(detail.fracture.piecesVolume, detail.fracture.volume, 1e-3)', `detail.fracture.parts == ${count}`, 'detail.fracture.emptyCells == 0', 'detail.fracture.pieces > 1200', 'detail.fracture.pieces < 4000'], values: ['detail.fracture', 'prims'] });
  // the tidied pieces: still closed, far fewer triangles
  g.assert('pieces_tidy', pieces, { expect: ['mesh.openEdges == 0', 'mesh.nonManifoldEdges == 0', 'detail.tidy.after < detail.tidy.before / 4'], values: ['detail.tidy', 'points'] });
  g.assert('seeds_inside', seeds, { expect: ['points > 1200', 'detail.seeds.zoneStones > 10'], values: ['points', 'detail.seeds'] });
  g.assert('hulls_small', hull, { expect: ['points < 130000'], values: ['points', 'detail.hull'] });
  g.assert('boulder_size', boulder, { expect: ['bbox.size.x > 1.4', 'bbox.size.x < 2'], values: ['bbox.size', 'detail.stone'] });
  // left alone, the temple stands: nothing breaks off, every stone is at rest after four seconds, none moved 2 cm
  g.assert('temple_stands', stood, { expect: ['detail.rigid.broken == 0', 'detail.rigid.asleep == detail.rigid.bodies', 'detail.stand.maxMove < 0.02'], values: ['detail.stand', 'detail.rigid'] });
  // the throw brings the front down: pieces break off, many fall, the boulder is stopped, nothing goes through the ground
  const fell = g.wrangle('fell', [collapse, atRest], {
    reads: ['P', 'piece', 'v'], code: ({ n, P, piece, v, input, detail }: any) => {
      const R = input(1).P, moved = new Map(), fallen = new Map(); let minY = Infinity, bv = 0;
      for (let i = 0; i < n; i++) {
        const k = piece[i]; minY = Math.min(minY, P[i * 3 + 1]);
        if (k === 100000) { bv = Math.hypot(v[i * 3], v[i * 3 + 1], v[i * 3 + 2]); continue; }
        const d = Math.hypot(P[i * 3] - R[i * 3], P[i * 3 + 1] - R[i * 3 + 1], P[i * 3 + 2] - R[i * 3 + 2]);
        moved.set(k, Math.max(moved.get(k) ?? 0, d)); fallen.set(k, Math.min(fallen.get(k) ?? 0, P[i * 3 + 1] - R[i * 3 + 1]));
      }
      let m = 0, f = 0; for (const [k, d] of moved) { if (d > 0.5) m++; if (fallen.get(k) < -2) f++; }
      detail.fell = { pieces: moved.size, moved: m / moved.size, fell: f / moved.size, minY, boulderSpeed: bv };
    },
  });
  g.assert('front_brought_down', fell, { expect: ['detail.rigid.broken > 200', 'detail.fell.moved > 0.25', 'detail.fell.fell > 0.15', 'detail.fell.minY > -0.05', 'detail.fell.boulderSpeed < 8'], values: ['detail.fell', 'detail.rigid'] });
  g.output(collapse);
});
