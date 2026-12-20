// Colliders as drawn (daedala/solvers/colliders), against where things come to rest.
// An 8-sided post 0.4 m across (an extruded octagon standing on its end): a 0.1 m cube set down on its top rests with its
// centre 0.05 m above it. Rapier's contact takes 4 corners of a face, and on the post's own hull the cube sank 41 % of its
// size into it; cut so no face has more than 4, it rests on it.
// An L-shaped bracket (an extruded L, its legs 0.1 m thick and 0.4 m long): a ball 0.05 m in radius dropped over the
// inside of the L comes to rest on the lower leg, its centre 0.15 m up. The L's hull would fill the inside of the L, and
// the ball would land on its slope 0.13 m higher and roll off it; cut into its convex pieces, the L is as drawn.
// A machine's surroundings (the room it stands in) collide as drawn: a ball rolled off a bench lands on the floor, its
// centre its radius up.
// Measured 2026-12-20: cube 0.44994 m; ball 0.14993 m; floor 0.019932 m (each within 1 mm).
import { graph } from 'daedala';

const oct = Array.from({ length: 8 }, (_, i) => [0.2 * Math.cos(Math.PI * (i + 0.5) / 4), 0.2 * Math.sin(Math.PI * (i + 0.5) / 4)]);
const L = [[0, 0], [0.4, 0], [0.4, 0.1], [0.1, 0.1], [0.1, 0.4], [0, 0.4]];

export default graph('colliders', g => {
  const run = g.machine('rest', [], {
    collideAsDrawn: true, seconds: 1.5, rate: 600,
    bodies: [
      { name: 'floor', kind: 'fixed', at: [0, -0.05, 0], draw: [{ box: [2, 0.05, 2] }] },
      // (the octagon in the piece's xy, extruded along its z, turned to stand along y: its top at 0.4 m)
      { name: 'post', kind: 'fixed', at: [-0.6, 0.2, 0], rotate: [90, 0, 0], draw: [{ extrude: { outline: oct, depth: 0.4 } }] },
      { name: 'cube', at: [-0.6, 0.4505, 0], draw: [{ box: [0.05, 0.05, 0.05] }] },
      { name: 'bracket', kind: 'fixed', at: [0.4, 0, 0], draw: [{ extrude: { outline: L, depth: 0.3 } }] },
      { name: 'ball', at: [0.65, 0.6, 0], draw: [{ sphere: 0.05, material: 'steel' }] },
    ],
    measures: [{ name: 'cube', kind: 'height', of: 'cube' }, { name: 'ball', kind: 'height', of: 'ball' }],
  });
  g.assert('cube_rests_on_the_post', run, { expect: 'within(detail.machine.measures.cube.final, 0.45, 0.001)', values: ['detail.machine.measures.cube.final'] });
  g.assert('ball_rests_inside_the_L', run, { expect: 'within(detail.machine.measures.ball.final, 0.15, 0.001)', values: ['detail.machine.measures.ball.final'] });

  const room = g.machine('room', [], {
    seconds: 1.2, rate: 600,
    surroundings: [{ box: [2, 0.05, 2], at: [0, -0.05, 0] }, { box: [0.05, 1, 2], at: [1.2, 1, 0] }],
    bodies: [
      { name: 'bench', kind: 'fixed', at: [0, 0.4, 0], shapes: [{ box: [0.3, 0.02, 0.2] }] },
      { name: 'ball', at: [0.25, 0.45, 0], velocity: [1.5, 0, 0], shapes: [{ sphere: 0.02 }], material: 'steel' }],
    measures: [{ name: 'y', kind: 'height', of: 'ball' }],
  });
  g.assert('lands_on_the_floor', room, { expect: ['within(detail.machine.measures.y.final, 0.02, 0.001)', 'len(detail.machine.fell) == 0'], values: ['detail.machine.measures.y.final', 'detail.machine.fell'] });
});
