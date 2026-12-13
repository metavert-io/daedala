// Floating crates: three slabs of different woods (400, 600 and 250 kg/m^3) dropped into water 0.55 m deep. The liquid op's
// third input: each crate a rigid body (Rapier) in the water, pushed by the water's own pressure (not a formula), the water
// pushed back by it. Slabs, not cubes: a cube between 0.21 and 0.79 of water's density rolls onto an edge.
// - Each settles flat at the draft Archimedes gives (its density over water's, times its height), in water raised by what
//   the three displace; its height averaged over the run's second half, as the tank sloshes for long after the drops.
// - Each lies flat: at the end, still riding the slosh, tilted less than 12 degrees (|qx|, |qz| < 0.1; one on an edge would
//   be at 45).
//
//   daedala test scenes/float.ts
import { graph } from 'daedala';
import { TANK, FLOAT, nothing } from './lib.ts';
import { tankDx } from './tank.ts';

export function buildFloat(g: any) {
  return g.once('float', () => {
    const dx = tankDx(g), [LX, LY, LZ] = TANK.size;
    const crates = g.merge('crates', FLOAT.crates.map((c, k) => g.wrangle(`crate${k}`, g.box(`crate${k}_box`, { size: c.size, center: c.at }), {
      writes: { density: 'f32' }, params: { density: c.density }, code: ({ n, density, params }: any) => { for (let i = 0; i < n; i++) density[i] = params.density; },
    })));
    const float = g.liquid('float', [nothing(g), nothing(g), crates], {
      min: [0, 0, 0], max: [LX, LY, LZ], dx, seconds: FLOAT.seconds, fps: 30, substeps: 2, maxSubsteps: 16,
      fills: [{ min: [0, 0, 0], max: [LX, FLOAT.depth, LZ] }],
    });
    return { crates, float };
  });
}

export default graph('float', g => {
  const { float } = buildFloat(g);
  // the level: the water's depth raised by what the crates displace (their mass over water's density) over the tank's floor
  const [LX, , LZ] = TANK.size, level = FLOAT.depth + FLOAT.crates.reduce((a, c) => a + c.density / 1000 * c.size[0] * c.size[1] * c.size[2], 0) / (LX * LZ);
  FLOAT.crates.forEach((c, k) => {
    const draft = c.density / 1000 * c.size[1], centre = level - draft + c.size[1] / 2;
    g.assert(`crate${k}_floats_at_its_draft`, float, { expect: [`within(detail.liquid.body${k}.meanY, ${centre.toFixed(4)}, 0.012)`, `abs(detail.liquid.body${k}.qx) < 0.1`, `abs(detail.liquid.body${k}.qz) < 0.1`], values: [`detail.liquid.body${k}`, `${centre.toFixed(4)}`] });
  });
  g.output(float);
});
