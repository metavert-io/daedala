// The test tank, made with Daedala's ops: its floor, concrete walls, glass and steel frame, the dam's gate, the jets'
// nozzles and the crates (generate with the modelling kit), and the dam break's concrete block (box, then bevel), with the
// block's signed-distance volume (sdf), which the liquid takes as its obstacle in the scenes and in the page.
//
//   daedala test scenes/tank.ts
import { graph } from 'daedala';
import { TANK, DAM, JETS, FLOAT, tankCode } from './lib.ts';

export function buildTank(g: any) {
  return g.once('tank', () => {
    const parts = g.generate('tank_parts', { code: tankCode, params: { tank: TANK, dam: DAM, jets: JETS, float: FLOAT } });
    const block = g.bevel('block', g.box('block_box', { size: DAM.block.size, center: DAM.block.centre, divisions: 2 }), { width: 0.03, segments: 3 });
    const c = DAM.block.centre, h = DAM.block.size.map(v => v / 2 + 0.1);
    const blockSdf = g.sdf('block_sdf', block, { dx: 0.02, box: [[c[0] - h[0], -0.06, c[2] - h[2]], [c[0] + h[0], c[1] + h[1], c[2] + h[2]]] });
    return { parts, block, blockSdf };
  });
}

// the resolution every tank scene runs at, and the page's default
export const tankDx = (g: any) => g.param('tankDx', { type: 'number', default: 0.04, min: 0.025, max: 0.08, step: 0.005, doc: 'm: the tank\'s grid cell (eight particles per cell). 0.04 is 114,000 cells and 150,000 particles in the dam break; halving it is eight times the work' });

export default graph('tank', g => {
  const { parts, block, blockSdf } = buildTank(g);
  // the tank stands round the liquid's box: its walls outside it, the gate's guides standing 1.3 m over its top
  g.assert('tank_round_the_box', parts, { expect: [`bbox.max.y > ${TANK.size[1] + 1}`, `bbox.max.y < ${TANK.size[1] + 1.5}`, `bbox.min.x < -${(TANK.wall - 0.01).toFixed(2)}`, `bbox.max.z > ${TANK.size[2]}`, 'prims > 100'], values: ['bbox.min', 'bbox.max', 'prims'] });
  // the block: closed (the sdf's inside is decided by parity), its bevel all round, and inside its sdf
  g.assert('block_closed', block, { expect: ['mesh.openEdges == 0', 'mesh.nonManifoldEdges == 0', `approx(bbox.size.y, ${DAM.block.size[1]}, 1e-3)`], values: ['prims', 'bbox.size'] });
  g.assert('block_sdf_inside', blockSdf, { expect: ['fields.sdf.layers.sdf.min < -0.1', 'fields.sdf.layers.sdf.max > 0.05'], values: ['fields.sdf.layers.sdf'] });
  g.output(parts, block);
});
