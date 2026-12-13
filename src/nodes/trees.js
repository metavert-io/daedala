// TSL nodes for trees drawn in a page (three.js WebGPU): layered wind. Browser-safe: import { treeWind } from 'daedala/nodes/trees'.
import { vec2, vec3, float, clamp, max, sin, length, mx_noise_float, time } from 'three/tsl';

// Layered wind on a tree: the whole tree leans and sways with the gusts (bending most at the top), limbs bob and swing with
// their own phase (more the further out they reach), needles flutter. Returns the offset (world directions) to add to the
// placed position (in an instanced mesh: positionLocal, which is already placed).
// position: the vertex in the tree's own space (positionGeometry); height: its height above the foot (m); H: tree height;
// reach: distance from the trunk axis (m); seed: per tree (0..1); branch: per limb id (any number); wind: vec3 m/s;
// gust: 0..1 how gusty; flutter: 0..1.
export function treeWind({ position, height, H, reach, seed, branch, wind, gust, time: t = time, flutter = float(0) }) {
  const speed = length(wind), dir = wind.div(max(speed, 1e-3));
  const rel = clamp(height.div(H), 0, 1), s2 = speed.mul(speed);
  // gusts: slow, per tree
  const g = mx_noise_float(vec2(t.mul(0.22).add(seed.mul(37.0)), seed.mul(11.0))).mul(gust).add(1).max(0);
  const fTrunk = float(9.0).div(H.add(6.0));   // natural sway: about 0.25 Hz for a 30 m tree
  const sway = sin(t.mul(fTrunk.mul(6.2832)).add(seed.mul(40.0))).mul(0.35).add(0.65).mul(g);
  const bendTrunk = rel.mul(rel).mul(H).mul(s2).mul(0.00055).mul(sway);
  // limbs: bob up and down and swing a little across, with their own phase; their tips most
  const ph = branch.mul(1.731).add(seed.mul(19.0));
  const r = reach.div(reach.add(1.5)).mul(reach);
  const bob = sin(t.mul(float(2.1).add(seed)).add(ph)).mul(speed).mul(0.012).mul(r).mul(g);
  const swing = sin(t.mul(1.37).add(ph.mul(1.3))).mul(speed).mul(0.008).mul(r).mul(g);
  // needles: quick, small
  const fl = mx_noise_float(position.mul(1.7).add(vec3(t.mul(3.2), 0, seed.mul(9.0)))).mul(speed).mul(0.01).mul(flutter);
  const side = vec3(dir.z.negate(), 0, dir.x);
  return vec3(dir.x, 0, dir.z).mul(bendTrunk.add(swing.mul(0.5)).add(fl)).add(side.mul(swing)).add(vec3(0, bob.add(fl.mul(0.6)), 0));
}
