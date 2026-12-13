// A meadow round a scene, rising into rolling hills and then low mountains far off, all in TSL (a plane displaced in the
// vertex shader, its normal from the same height function). hello stands its own ground in a square hole in it; the
// baked animation's yard sits on it.
import * as THREE from 'three/webgpu';
import { Fn, vec2, vec3, positionWorld, positionLocal, length, max, abs, mix, smoothstep, normalize, mx_fractal_noise_float, transformNormalToView } from 'three/tsl';

// grass colour from far off: patches of lusher and drier grass (hello's ground fades into it at its border)
export const grassAt = Fn(([p]) => {
  const big = mx_fractal_noise_float(vec3(p.mul(0.045), 1.7), 4, 2.0, 0.5).mul(0.5).add(0.5);
  const mid = mx_fractal_noise_float(vec3(p.mul(0.33), 4.2), 3, 2.0, 0.5).mul(0.5).add(0.5);
  const dry = smoothstep(0.35, 0.75, big.mul(0.7).add(mid.mul(0.3)));
  return mix(vec3(0.065, 0.15, 0.03), vec3(0.15, 0.18, 0.05), dry);
});
export const fine = p => mx_fractal_noise_float(vec3(p.mul(7.0), 0.5), 3, 2.2, 0.6).mul(0.5).add(0.5);

// createMeadow({ hole, flat }): hole: half the width of a square left out round the origin (0: none); flat: how far out
// (m) the ground stays level before it starts to roll
export function createMeadow({ hole = 0, flat = 19 } = {}) {
  const g = new THREE.PlaneGeometry(2400, 2400, 300, 300).rotateX(-Math.PI / 2);
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.97, metalness: 0 });
  const hill = Fn(([q]) => {
    const r = length(q), rise = smoothstep(60, 420, r), roll = smoothstep(flat, flat + 26, r);
    const far = mx_fractal_noise_float(vec3(q.mul(0.004), 3.1), 5, 2.0, 0.5).mul(0.5).add(0.55).mul(rise).mul(rise.mul(70).add(6));
    const near = mx_fractal_noise_float(vec3(q.mul(0.035), 7.7), 3, 2.0, 0.5).mul(0.5).add(0.5).mul(roll).mul(roll.mul(3.5).add(0.5));
    return far.add(near).sub(0.03);
  });
  m.positionNode = vec3(positionLocal.x, hill(positionLocal.xz), positionLocal.z);
  const e = 1.5, q = positionWorld.xz, h0 = hill(q);
  m.normalNode = transformNormalToView(normalize(vec3(h0.sub(hill(q.add(vec2(e, 0)))), e, h0.sub(hill(q.add(vec2(0, e)))))));
  m.colorNode = mix(grassAt(q).mul(fine(q).mul(0.4).add(0.62)), vec3(0.08, 0.115, 0.05), smoothstep(80, 700, length(q)));
  if (hole > 0) m.maskNode = max(abs(q.x), abs(q.y)).greaterThan(hole - 0.05);
  const mesh = new THREE.Mesh(g, m); mesh.receiveShadow = true; mesh.name = 'meadow';
  return mesh;
}
