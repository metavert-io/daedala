// Air drag on a rigid body, one law for every solver that moves bodies through air: F = 1/2 rho cd A |v| v against its
// velocity, A the body's area seen along v (the shadow it casts on a plane across its motion), at its centre of mass (no
// torque: chosen). Over a step dt along a fixed direction dv/dt = -k |v| v, k = 1/2 rho cd A / m, has the exact solution
// v' = v / (1 + k |v| dt): stable at any step, never reversing a body, so a step multiplies its velocity by dragFactor.
//   AIR: { rho: 1.204 kg/m^3 (dry air at 20 C and 101.325 kPa), cd: 0.47 } (a sphere's, the default of dragFactor)
//   DRAG_COEFFICIENTS: { ball: 0.47, bluff: 1.05 }: a sphere's and a cube's face on, both at Reynolds numbers of 1e4 to
//     1e5 (Hoerner, "Fluid-Dynamic Drag", 1965, 3-8 and 3-12); a body that is not one ball takes the cube's (chosen: its
//     shape's own area along its motion carries the rest, a flat piece edge on casting little shadow)
//   prismFaces(front, back, thickness) -> Float64Array: the area vectors (x y z, m^2: each face's normal times its area,
//     in the body's frame) of a slab whose outline is front at z = -thickness / 2 and back at +thickness / 2 (x y x y ...,
//     corner for corner, about the body's centre): its two faces and a quad for each edge between them
//   areaVectors([{ n: [x, y, z] (unit), a (m^2) }, ...]) -> the same from a list of faces
//   hullAreaVectors(points (x y z ..., the body's frame)) -> the same for the convex hull of the points (its triangles), or
//     null when they are flat
//   areaAlong(faces, q, v) -> m^2: half the sum of |a . v^| over the faces, with the body turned by q (x y z w) and v in
//     the world: exact for a convex body (a body that is not convex is taken as its hull by hullAreaVectors: its
//     shadow is not larger than its hull's); for a slab whose outline is not convex its sides' shadows overlap a little
//     where the outline turns in, and are counted twice there (chosen: those sides are a small part of a slab's area)
//   dragFactor(speed (m/s), area (m^2), mass (kg), dt (s), air = AIR) -> what v is multiplied by over dt
//   terminalSpeed(mass, area, gravity, air = AIR) -> m/s, sqrt(2 m g / (rho cd A))
import { convexHullFaces } from './hull.js';

export const AIR = Object.freeze({ rho: 1.204, cd: 0.47 });
export const DRAG_COEFFICIENTS = Object.freeze({ ball: 0.47, bluff: 1.05 });

export function prismFaces(front, back, thickness) {
  const n = front.length / 2, h = thickness / 2, out = new Float64Array((n + 2) * 3);
  // (the faces: their area vectors by the shoelace formula, the back's outward along +z, the front's along -z)
  let af = 0, ab = 0;
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; af += front[i * 2] * front[j * 2 + 1] - front[j * 2] * front[i * 2 + 1]; ab += back[i * 2] * back[j * 2 + 1] - back[j * 2] * back[i * 2 + 1]; }
  out[2] = -Math.abs(af) / 2; out[5] = Math.abs(ab) / 2;
  // (each side: the quad front i, front j, back j, back i; its area vector half the cross product of its diagonals)
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, p0 = [front[i * 2], front[i * 2 + 1], -h], p2 = [back[j * 2], back[j * 2 + 1], h], p1 = [front[j * 2], front[j * 2 + 1], -h], p3 = [back[i * 2], back[i * 2 + 1], h];
    const d1 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]], d2 = [p3[0] - p1[0], p3[1] - p1[1], p3[2] - p1[2]], o = (i + 2) * 3;
    out[o] = (d1[1] * d2[2] - d1[2] * d2[1]) / 2; out[o + 1] = (d1[2] * d2[0] - d1[0] * d2[2]) / 2; out[o + 2] = (d1[0] * d2[1] - d1[1] * d2[0]) / 2;
  }
  return out;
}

export function areaVectors(list) {
  const out = new Float64Array(list.length * 3);
  list.forEach(({ n, a }, k) => { out[k * 3] = n[0] * a; out[k * 3 + 1] = n[1] * a; out[k * 3 + 2] = n[2] * a; });
  return out;
}

export function hullAreaVectors(points) {
  const P = []; for (let k = 0; k + 2 < points.length; k += 3) P.push([points[k], points[k + 1], points[k + 2]]);
  const faces = convexHullFaces(P); if (!faces) return null;
  // (each triangle's area vector: half the cross product of two of its edges; the sign does not matter to areaAlong. A
  // hull with no volume, flat, is none)
  const out = new Float64Array(faces.length * 3); let v6 = 0, ext = 0;
  faces.forEach(([a, b, c], k) => {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    out[k * 3] = (u[1] * v[2] - u[2] * v[1]) / 2; out[k * 3 + 1] = (u[2] * v[0] - u[0] * v[2]) / 2; out[k * 3 + 2] = (u[0] * v[1] - u[1] * v[0]) / 2;
    v6 += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    for (const p of [a, b, c]) ext = Math.max(ext, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
  });
  return Math.abs(v6) > 1e-9 * ext ** 3 ? out : null;
}

export function areaAlong(faces, q, v) {
  const s = Math.hypot(v[0], v[1], v[2]); if (!(s > 0)) return 0;
  // (v into the body's frame: turned by q's inverse)
  const [qx, qy, qz, qw] = q, x = -qx, y = -qy, z = -qz, vx = v[0] / s, vy = v[1] / s, vz = v[2] / s;
  const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  const lx = vx + qw * tx + (y * tz - z * ty), ly = vy + qw * ty + (z * tx - x * tz), lz = vz + qw * tz + (x * ty - y * tx);
  let A = 0; for (let k = 0; k < faces.length; k += 3) A += Math.abs(faces[k] * lx + faces[k + 1] * ly + faces[k + 2] * lz);
  return A / 2;
}

export function dragFactor(speed, area, mass, dt, air = AIR) {
  if (!(speed > 0) || !(area > 0) || !(mass > 0)) return 1;
  return 1 / (1 + 0.5 * air.rho * air.cd * area / mass * speed * dt);
}

export const terminalSpeed = (mass, area, gravity = 9.81, air = AIR) => Math.sqrt(2 * mass * gravity / (air.rho * air.cd * area));
