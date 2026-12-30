// Origin: Swash (https://github.com/Zicore/swash, MIT, Copyright (c) 2026 Zicore; see THIRD_PARTY_NOTICES.md), version of
// 2026-12-19: src/physics/waterForces.ts (feelWater: buoyancy of the part of a body really below the surface, the push of
// the sloping water, pressure drag on every face that looks into the current, skin friction, the current slowing toward
// the bed, a stone's suction on the bed, added mass, the bobbing a body loses to the waves it makes; nearBed) and, from
// src/physics/Engine.ts's integrate(), how the forces are applied: the drag softened by its own rate so an explicit step
// does not overshoot, the added mass carried with the body's, and the blow of going in (the water a body must push out of
// the way takes part of its momentum).
// Changes from the original:
//   2026-12-20  plain JavaScript over plain arrays (a body's state and its shape handed in, the forces handed back) so the
//               rigid world (src/solvers/rigid.js addWaterBody) applies them through Rapier; shapes: a ball or a convex
//               hull (hullShape: its triangles, face normals, volume and centre of mass from three.js's quickhull, as
//               Daedala's pieces are), not Swash's Rigid; the water is a patch (waterPatch: its level, slope, current, rise,
//               bed and how much of it is wet), as surf-bodies.js reads it from a shallow-water run or the rigid op gives
//               it for still water, a current or waves.
//
// What the water does to a body (feelWater):
// - Buoyancy: the body cut by the water's surface (a plane through the level, tilted with the water's slope), the volume
//   below and its centroid exact for a convex hull (each triangle clipped, a tetrahedron to an apex on the plane) and for a
//   ball (the cap); rho g V up through that centroid, and across, -1.5 rho g V times the surface's slope: the pressure that
//   accelerates the water itself (Froude-Krylov) plus its added mass's share (a ball's 0.5).
// - Pressure drag: on each wet face that looks into the current relative to it, 0.5 rho A u|u| times 1.1 (facing it) or
//   0.35 (facing away), plus skin friction 0.5 rho 0.02 A |u| u; the current is the depth-mean one slowed toward the bed as
//   ln(1 + z / z0) (z0 = 0.6 mm, a sand bed), and moves up and down with the surface (its rise, fully at the top); a face
//   below the undisturbed bed feels none. A ball: a drag coefficient of 0.55 on its wet silhouette, and skin friction on its
//   wet cap that brakes its spin and lets the current roll it.
// - A stone on the bed: fast water over it sucks at the part that stands out (0.5 rho 0.22 pi r^2 u^2).
// - Added mass 0.5 rho V, carried with the body's own (no weight).
// - At the surface a body loses its bobbing to the waves it makes: a damping 2 x 0.22 (0.3 for a ball) of critical for the
//   waterplane's stiffness rho g pi r^2, strongest half in.
// All of it times how wet the patch is (smoothstep 0.05..0.5 of its share of wet water), so a body on sand with a film
// running past feels little.
const G0 = 9.81;
export const WATER_DENSITY = 1025;
/** Pressure coefficients of faces looking into the current and away from it (Swash's). */
const FRONT = 1.1, BACK = 0.35;
/** Friction coefficient of a wet skin (a ball's, waves and turbulence included). */
const SKIN = 0.012;
/** Roughness length of a sand bed (m): the current slows toward the bed like ln(1 + height / ROUGH). */
const ROUGH = 0.0006;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/** Share of the depth-mean current at `height` above the bed in water `depth` deep, 0..1. */
export function nearBed(height, depth) {
  if (height <= 0) return 0;
  const log = Math.max(Math.log(1 + Math.max(depth, 0.005) / ROUGH) - 1, 1);
  return Math.min(1, Math.log(1 + height / ROUGH) / log);
}

/** A ball of radius r as feelWater takes it. */
export function ballShape(r) { return { sphere: true, radius: r, meanRadius: r, volume: 4 / 3 * Math.PI * r ** 3, com: [0, 0, 0] }; }

/** A convex hull as feelWater takes it, from points [x, y, z, ...] (any frame) and the hull's faces (convexHullFaces): its
 *  corners about its centre of mass (vertices, indices, a normal per face), volume, centre of mass in the points' frame, and
 *  its farthest and mean distance from that centre (radius, meanRadius: the radius of the ball of its volume). */
export function hullShape(faces) {
  let V6 = 0, cx = 0, cy = 0, cz = 0;
  for (const [a, b, c] of faces) {
    const d = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    V6 += d; cx += d * (a[0] + b[0] + c[0]); cy += d * (a[1] + b[1] + c[1]); cz += d * (a[2] + b[2] + c[2]);
  }
  if (!(V6 > 0)) throw new Error('hullShape: the faces enclose no volume (they must be wound outward).');
  const com = [cx / (4 * V6), cy / (4 * V6), cz / (4 * V6)], volume = V6 / 6;
  const vertices = new Float64Array(faces.length * 9), indices = new Uint32Array(faces.length * 3), normals = new Float64Array(faces.length * 4);
  let radius = 0;
  faces.forEach((f, t) => {
    for (let k = 0; k < 3; k++) { for (let e = 0; e < 3; e++) vertices[t * 9 + k * 3 + e] = f[k][e] - com[e]; indices[t * 3 + k] = t * 3 + k; radius = Math.max(radius, Math.hypot(f[k][0] - com[0], f[k][1] - com[1], f[k][2] - com[2])); }
    const ux = f[1][0] - f[0][0], uy = f[1][1] - f[0][1], uz = f[1][2] - f[0][2], vx = f[2][0] - f[0][0], vy = f[2][1] - f[0][1], vz = f[2][2] - f[0][2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz) || 1;
    normals[t * 4] = nx / l; normals[t * 4 + 1] = ny / l; normals[t * 4 + 2] = nz / l;
  });
  return { sphere: false, vertices, indices, faces: normals, volume, com, radius, meanRadius: Math.cbrt(3 * volume / (4 * Math.PI)) };
}

/** A patch of water: level (m, the surface at cx, cz), gx, gz (its slope), u, v (the depth-mean current), rise (m/s: how
 *  fast the surface rises), base (the bed's height at cx, cz; -Infinity: deep water), baseX, baseZ (its slope), wet (0..1:
 *  how much of the water around is wet), t (when it was read). surface(x, z, t) carries it to a point and a time. */
export function waterPatch(p = {}) {
  const q = { level: 0, gx: 0, gz: 0, u: 0, v: 0, rise: 0, base: -1e4, baseX: 0, baseZ: 0, wet: 1, cx: 0, cz: 0, t: 0, ...p };
  q.surface = (x, z, t) => q.level + q.gx * (x - q.cx) + q.gz * (z - q.cz) + q.rise * (t - q.t);
  return q;
}

const cut = new Float64Array(12);
function clipCorner(V, a, b, da, db, n) {
  if (da < 0) { const o = n * 3; cut[o] = V[a]; cut[o + 1] = V[a + 1]; cut[o + 2] = V[a + 2]; n++; }
  if ((da < 0) !== (db < 0)) {
    const t = da / (da - db), o = n * 3;
    cut[o] = V[a] + (V[b] - V[a]) * t; cut[o + 1] = V[a + 1] + (V[b + 1] - V[a + 1]) * t; cut[o + 2] = V[a + 2] + (V[b + 2] - V[a + 2]) * t;
    n++;
  }
  return n;
}

/**
 * What the water does to a body now. body: { p: [x, y, z] its centre of mass, R: row-major 3 x 3 from its frame to the world,
 * v, w (linear and angular velocity), mass, invInertia (the world inverse inertia, row-major 3 x 3), kind: 'ball' | 'hull' },
 * shape (ballShape or hullShape: vertices about the centre of mass, in the body's frame), patch (waterPatch), time, rho.
 * Returns { lift, liftTorque, drag, dragTorque, dragRate, spinRate, virtualMass, submerged, wetness, part } (N, N m, 1/s, kg,
 * m^3): lift and its torque (about the centre of mass) are buoyancy and the slope's push; drag and its torque the current's.
 */
export function feelWater(body, shape, patch, time = 0, rho = WATER_DENSITY, g = G0) {
  const out = { lift: [0, 0, 0], liftTorque: [0, 0, 0], drag: [0, 0, 0], dragTorque: [0, 0, 0], dragRate: 0, spinRate: 0, virtualMass: 0, submerged: 0, wetness: 0, part: 0 };
  const { p, v, w } = body, R = body.R;
  if (patch.wet < 0.02) return out;
  // the water's plane in the body's frame: n . x < height is below the surface
  const level = patch.surface(p[0], p[2], time), gx = patch.gx, gz = patch.gz, gn = 1 / Math.sqrt(1 + gx * gx + gz * gz);
  const height = (level - p[1]) * gn;
  if (height < -shape.radius) return out;
  const wx = -gx * gn, wy = gn, wz = -gz * gn, wet = smoothstep(0.05, 0.5, patch.wet);
  out.wetness = wet;
  // the water moves up and down with the surface, fully so at the top of the column
  const bed = patch.base, share = clamp((p[1] - bed) / Math.max(level - bed, 0.05), 0, 1);
  const fx = patch.u, fy = patch.rise * share, fz = patch.v;
  let volume = 0, cx = 0, cy = 0, cz = 0, dx = 0, dy = 0, dz = 0, tx = 0, ty = 0, tz = 0;
  if (shape.sphere) {
    const r = shape.radius, s = clamp(r + height, 0, 2 * r);
    volume = Math.PI * s * s * (3 * r - s) / 3;
    if (volume <= 0) return out;
    // the centroid of the cap below the plane, from the centre
    const down = Math.PI * s * s * (2 * r - s) ** 2 / 4 / volume;
    cx = -wx * down; cy = -wy * down; cz = -wz * down;
    const ux = fx - v[0], uy = fy - v[1], uz = fz - v[2], u = Math.hypot(ux, uy, uz);
    // the wet part of the silhouette seen from the side
    const area = r * r * Math.acos(clamp(1 - s / r, -1, 1)) - (r - s) * Math.sqrt(Math.max(0, s * (2 * r - s)));
    const k = 0.5 * rho * 0.55 * area * u;
    dx = k * ux; dy = k * uy; dz = k * uz;
    // friction of the skin at the bottom of the wet cap: brakes a spinning ball, lets the current roll it
    const lever = r - 0.25 * s, bx = -wx * lever, by = -wy * lever, bz = -wz * lever;
    const sx = ux - (w[1] * bz - w[2] * by), sy = uy - (w[2] * bx - w[0] * bz), sz = uz - (w[0] * by - w[1] * bx);
    const rub = 0.5 * rho * SKIN * 2 * Math.PI * r * s * Math.hypot(sx, sy, sz), qx = rub * sx, qy = rub * sy, qz = rub * sz;
    dx += qx; dy += qy; dz += qz;
    tx = by * qz - bz * qy; ty = bz * qx - bx * qz; tz = bx * qy - by * qx;
    // spinning on the spot: friction of a disc the cap's radius
    const capA = Math.max(0, s * (2 * r - s)), pivot = w[0] * wx + w[1] * wy + w[2] * wz;
    const brake = pivot * (0.63 * rho * SKIN * capA * capA * Math.sqrt(capA) * Math.abs(pivot) + 0.4 * rho * Math.sqrt(1.2e-6) * capA * capA * Math.sqrt(Math.abs(pivot)));
    tx -= brake * wx; ty -= brake * wy; tz -= brake * wz;
  } else {
    const V = shape.vertices, T = shape.indices, F = shape.faces;
    // everything in the body's frame, turned back at the end
    const nx = R[0] * wx + R[3] * wy + R[6] * wz, ny = R[1] * wx + R[4] * wy + R[7] * wz, nz = R[2] * wx + R[5] * wy + R[8] * wz;
    // the current and the body's own motion apart: near the bed the current is slower, the body is not
    const cx0 = R[0] * fx + R[3] * fy + R[6] * fz, cy0 = R[1] * fx + R[4] * fy + R[7] * fz, cz0 = R[2] * fx + R[5] * fy + R[8] * fz;
    const vx0 = R[0] * v[0] + R[3] * v[1] + R[6] * v[2], vy0 = R[1] * v[0] + R[4] * v[1] + R[7] * v[2], vz0 = R[2] * v[0] + R[5] * v[1] + R[8] * v[2];
    const ox = R[0] * w[0] + R[3] * w[1] + R[6] * w[2], oy = R[1] * w[0] + R[4] * w[1] + R[7] * w[2], oz = R[2] * w[0] + R[5] * w[1] + R[8] * w[2];
    // height above the undisturbed bed of a point in the body's frame: h0 + m . k; below it the bed shields the body
    const bX = patch.baseX, bZ = patch.baseZ, h0 = p[1] - bed - bX * (p[0] - patch.cx) - bZ * (p[2] - patch.cz);
    const upX = R[3] - bX * R[0] - bZ * R[6], upY = R[4] - bX * R[1] - bZ * R[7], upZ = R[5] - bX * R[2] - bZ * R[8];
    const log = Math.max(Math.log(1 + Math.max(level - bed, 0.005) / ROUGH) - 1, 1), full = ROUGH * Math.expm1(log);
    // an apex on the plane: the lid of the cut body then adds no volume
    const qx = nx * height, qy = ny * height, qz = nz * height;
    let lx = 0, ly = 0, lz = 0, mx = 0, my = 0, mz = 0, sx = 0, sy = 0, sz = 0;
    for (let t = 0; t < T.length; t += 3) {
      const a = T[t] * 3, e = T[t + 1] * 3, c = T[t + 2] * 3;
      const da = V[a] * nx + V[a + 1] * ny + V[a + 2] * nz - height, db = V[e] * nx + V[e + 1] * ny + V[e + 2] * nz - height, dc = V[c] * nx + V[c + 1] * ny + V[c + 2] * nz - height;
      const below = (da < 0) + (db < 0) + (dc < 0);
      if (below === 0) continue;
      let corners = 0;
      if (below === 3) { for (let k = 0; k < 3; k++) { cut[k] = V[a + k]; cut[3 + k] = V[e + k]; cut[6 + k] = V[c + k]; } corners = 3; }
      else { corners = clipCorner(V, a, e, da, db, corners); corners = clipCorner(V, e, c, db, dc, corners); corners = clipCorner(V, c, a, dc, da, corners); }
      const f = t / 3 * 4, fnx = F[f], fny = F[f + 1], fnz = F[f + 2];
      for (let k = 2; k < corners; k++) {
        const i = (k - 1) * 3, j = k * 3;
        const ax = cut[0], ay = cut[1], az = cut[2], bx = cut[i], by = cut[i + 1], bz = cut[i + 2], g1x = cut[j], g1y = cut[j + 1], g1z = cut[j + 2];
        const px = ax - qx, py = ay - qy, pz = az - qz, rx = bx - qx, ry = by - qy, rz = bz - qz, kx = g1x - qx, ky = g1y - qy, kz = g1z - qz;
        const det = (px * (ry * kz - rz * ky) + py * (rz * kx - rx * kz) + pz * (rx * ky - ry * kx)) / 6;
        volume += det;
        sx += det * (ax + bx + g1x + qx); sy += det * (ay + by + g1y + qy); sz += det * (az + bz + g1z + qz);
        // the pressure of the relative current on this wet piece, if it is not in the bed
        const mx1 = (ax + bx + g1x) / 3, my1 = (ay + by + g1y) / 3, mz1 = (az + bz + g1z) / 3, above = h0 + mx1 * upX + my1 * upY + mz1 * upZ;
        if (above <= 0) continue;
        const near = above >= full ? 1 : Math.log(1 + above / ROUGH) / log;
        const vx = near * cx0 - vx0 - (oy * mz1 - oz * my1), vy = near * cy0 - vy0 - (oz * mx1 - ox * mz1), vz = near * cz0 - vz0 - (ox * my1 - oy * mx1);
        const un = vx * fnx + vy * fny + vz * fnz;
        const e1x = bx - ax, e1y = by - ay, e1z = bz - az, e2x = g1x - ax, e2y = g1y - ay, e2z = g1z - az;
        const area = 0.5 * Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x);
        const pressure = 0.5 * rho * area * un * Math.abs(un) * (un < 0 ? FRONT : BACK), skin = 0.5 * rho * 0.02 * area * Math.hypot(vx, vy, vz);
        const hx = fnx * pressure + vx * skin, hy = fny * pressure + vy * skin, hz = fnz * pressure + vz * skin;
        lx += hx; ly += hy; lz += hz;
        mx += my1 * hz - mz1 * hy; my += mz1 * hx - mx1 * hz; mz += mx1 * hy - my1 * hx;
      }
    }
    if (volume <= 1e-12) return out;
    const s = 1 / (4 * volume);
    sx *= s; sy *= s; sz *= s;
    cx = R[0] * sx + R[1] * sy + R[2] * sz; cy = R[3] * sx + R[4] * sy + R[5] * sz; cz = R[6] * sx + R[7] * sy + R[8] * sz;
    dx = R[0] * lx + R[1] * ly + R[2] * lz; dy = R[3] * lx + R[4] * ly + R[5] * lz; dz = R[6] * lx + R[7] * ly + R[8] * lz;
    tx = R[0] * mx + R[1] * my + R[2] * mz; ty = R[3] * mx + R[4] * my + R[5] * mz; tz = R[6] * mx + R[7] * my + R[8] * mz;
  }
  volume = Math.min(volume, shape.volume) * wet;
  const part = volume / shape.volume, gw = rho * g * volume;
  // across, the body also feels the pressure field that accelerates the water itself
  out.lift = [-1.5 * gx * gw, gw, -1.5 * gz * gw];
  out.liftTorque = [cy * out.lift[2] - cz * out.lift[1], cz * out.lift[0] - cx * out.lift[2], cx * out.lift[1] - cy * out.lift[0]];
  out.virtualMass = 0.5 * rho * volume;
  // the current where the body is: at its centre, but not lower than half its size above the bed
  const mean = shape.meanRadius, near = nearBed(Math.max(p[1] - bed, 0.5 * mean), level - bed);
  const ux = near * fx - v[0], uy = near * fy - v[1], uz = near * fz - v[2], across = ux * ux + uz * uz;
  // fast water over a stone on the bed sucks at the part of it that stands out
  if (p[1] - mean < bed + 0.5 * mean) dy += 0.5 * rho * 0.22 * Math.PI * mean * mean * part * clamp((p[1] + mean - bed) / (2 * mean), 0, 1) * across;
  const u = Math.sqrt(across + uy * uy);
  out.drag = [dx * wet, dy * wet, dz * wet];
  out.dragTorque = [tx * wet, ty * wet, tz * wet];
  const total = body.mass + out.virtualMass, force = Math.hypot(...out.drag);
  // the derivative of quadratic drag with speed, per mass: keeps the explicit force from overshooting
  out.dragRate = u > 1e-4 ? 2 * force / (u * total) : 0;
  const I = body.invInertia, inertia = 3 / (I[0] + I[4] + I[8]), torque = Math.hypot(...out.dragTorque), spin = Math.hypot(w[0], w[1], w[2]);
  out.spinRate = 2 * torque * mean / (inertia * Math.max(u, spin * mean, 0.05)) + 1.2 * part;
  // bodies at the surface lose their bobbing to the waves they make
  const edge = 4 * part * (1 - part);
  if (edge > 0.001) {
    const spring = rho * g * Math.PI * mean ** 2 * edge, damping = 2 * (body.kind === 'ball' ? 0.3 : 0.22) * Math.sqrt(spring * total);
    out.drag[1] += damping * uy;
    out.dragRate = Math.max(out.dragRate, damping / total);
  }
  out.submerged = volume; out.part = part;
  return out;
}

/**
 * The velocity change a step of the water gives a body, as Swash's engine integrates it: buoyancy and the slope's push in
 * full, drag softened by its rate (1 / (1 + rate dt)), gravity on the body's own mass, all over the body's mass plus its
 * added mass; and the blow of going in: when its submerged volume grows by dV, the water it pushes aside (rho dV) shares
 * its momentum, moving the body toward the water's velocity by rho dV / (m + 0.5 rho V + rho dV). Returns { force: the
 * force to apply besides gravity (N) so that m a comes out right in an engine that applies m g itself, torque (N m), slam:
 * the velocity change of going in (m/s, applied at once), angularKeep (the spin kept: 1 / (1 + 1.2 part dt)) }.
 */
export function waterStep(body, f, dt, submergedBefore, patch, rho = WATER_DENSITY, g = G0) {
  const m = body.mass, ma = f.virtualMass, soft = 1 / (1 + f.dragRate * dt), softTurn = 1 / (1 + f.spinRate * dt);
  const Fw = [f.lift[0] + f.drag[0] * soft, f.lift[1] + f.drag[1] * soft, f.lift[2] + f.drag[2] * soft];
  // a = (Fw - m g) / (m + ma); the engine adds -g itself, so it is given m a + m g
  const k = m / (m + ma), force = [Fw[0] * k, (Fw[1] + ma * g) * k, Fw[2] * k];
  const torque = [f.liftTorque[0] + f.dragTorque[0] * softTurn, f.liftTorque[1] + f.dragTorque[1] * softTurn, f.liftTorque[2] + f.dragTorque[2] * softTurn];
  let slam = [0, 0, 0];
  if (f.submerged > submergedBefore) {
    const share = rho * (f.submerged - submergedBefore), c = share / (m + 0.5 * rho * submergedBefore + share), v = body.v;
    slam = [(patch.u - v[0]) * c, (patch.rise - v[1]) * c, (patch.v - v[2]) * c];
  }
  return { force, torque, slam, angularKeep: f.part > 0 ? 1 / (1 + 1.2 * f.part * dt) : 1 };
}
