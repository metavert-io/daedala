// Small vector and quaternion helpers for the character modules (arrays: [x, y, z], quaternions [x, y, z, w]).
// Plain JavaScript, browser-safe.

export const v3 = (x = 0, y = 0, z = 0) => [x, y, z];
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = a => Math.hypot(a[0], a[1], a[2]);
export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const normalize = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
export const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const smooth = t => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
export const smoother = t => { t = clamp(t, 0, 1); return t * t * t * (t * (t * 6 - 15) + 10); };
// the part of a perpendicular to n
export const reject = (a, n) => sub(a, scale(n, dot(a, n)));

export const qid = () => [0, 0, 0, 1];
export function qmul(a, b) {
  const [ax, ay, az, aw] = a, [bx, by, bz, bw] = b;
  return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
}
export const qconj = q => [-q[0], -q[1], -q[2], q[3]];
export const qnorm = q => { const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1; return [q[0] / l, q[1] / l, q[2] / l, q[3] / l]; };
export function qrot(q, v) {
  const [x, y, z, w] = q, ix = w * v[0] + y * v[2] - z * v[1], iy = w * v[1] + z * v[0] - x * v[2], iz = w * v[2] + x * v[1] - y * v[0], iw = -x * v[0] - y * v[1] - z * v[2];
  return [ix * w + iw * -x + iy * -z - iz * -y, iy * w + iw * -y + iz * -x - ix * -z, iz * w + iw * -z + ix * -y - iy * -x];
}
export function qaxis(axis, angle) { const s = Math.sin(angle / 2), n = normalize(axis); return [n[0] * s, n[1] * s, n[2] * s, Math.cos(angle / 2)]; }
// the shortest rotation taking unit a to unit b
export function qbetween(a, b) {
  const d = dot(a, b);
  if (d < -0.999999) { let ax = cross([1, 0, 0], a); if (length(ax) < 1e-6) ax = cross([0, 1, 0], a); return qaxis(ax, Math.PI); }
  const c = cross(a, b); return qnorm([c[0], c[1], c[2], 1 + d]);
}
export function qslerp(a, b, t) {
  let [bx, by, bz, bw] = b, c = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (c < 0) { c = -c; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  if (c > 0.9995) return qnorm([a[0] + (bx - a[0]) * t, a[1] + (by - a[1]) * t, a[2] + (bz - a[2]) * t, a[3] + (bw - a[3]) * t]);
  const th = Math.acos(c), s = Math.sin(th), wa = Math.sin((1 - t) * th) / s, wb = Math.sin(t * th) / s;
  return [a[0] * wa + bx * wb, a[1] * wa + by * wb, a[2] * wa + bz * wb, a[3] * wa + bw * wb];
}
export function qangle(a, b) { const c = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]); return 2 * Math.acos(Math.min(1, c)); }
// a rotation as axis * angle (the log map) and back
export function qlog(q) {
  let [x, y, z, w] = q; if (w < 0) { x = -x; y = -y; z = -z; w = -w; }
  const s = Math.hypot(x, y, z); if (s < 1e-12) return [x * 2, y * 2, z * 2];
  const a = 2 * Math.atan2(s, w); return [x / s * a, y / s * a, z / s * a];
}
export function qexp(r) { const a = Math.hypot(r[0], r[1], r[2]); if (a < 1e-12) return qnorm([r[0] / 2, r[1] / 2, r[2] / 2, 1]); return qaxis(r, a); }
// the quaternion of an orthonormal basis (its columns X, Y, Z)
export function qbasis(X, Y, Z) {
  const m00 = X[0], m10 = X[1], m20 = X[2], m01 = Y[0], m11 = Y[1], m21 = Y[2], m02 = Z[0], m12 = Z[1], m22 = Z[2];
  const tr = m00 + m11 + m22; let x, y, z, w;
  if (tr > 0) { const s = 0.5 / Math.sqrt(tr + 1); w = 0.25 / s; x = (m21 - m12) * s; y = (m02 - m20) * s; z = (m10 - m01) * s; }
  else if (m00 > m11 && m00 > m22) { const s = 2 * Math.sqrt(1 + m00 - m11 - m22); w = (m21 - m12) / s; x = 0.25 * s; y = (m01 + m10) / s; z = (m02 + m20) / s; }
  else if (m11 > m22) { const s = 2 * Math.sqrt(1 + m11 - m00 - m22); w = (m02 - m20) / s; x = (m01 + m10) / s; y = 0.25 * s; z = (m12 + m21) / s; }
  else { const s = 2 * Math.sqrt(1 + m22 - m00 - m11); w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = 0.25 * s; }
  return qnorm([x, y, z, w]);
}
// a frame with +Y along `y` and +Z toward `zHint`
export function qframe(y, zHint) {
  const Y = normalize(y); let Z = reject(zHint, Y);
  if (length(Z) < 1e-6) Z = reject(Math.abs(Y[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], Y);
  Z = normalize(Z); return qbasis(cross(Y, Z), Y, Z);
}
// swing (about an axis perpendicular to `axis`) and twist (about `axis`) of q: q = swing * twist
export function swingTwist(q, axis) {
  const p = dot([q[0], q[1], q[2]], axis);
  let tw = qnorm([axis[0] * p, axis[1] * p, axis[2] * p, q[3]]);
  if (Math.hypot(axis[0] * p, axis[1] * p, axis[2] * p, q[3]) < 1e-9) tw = [0, 0, 0, 1];
  return { swing: qmul(q, qconj(tw)), twist: tw };
}
export const yawQ = yaw => [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];   // about +y
// a 4x4 column-major matrix from a rotation and a translation (three.js's layout)
export function mat4(q, p, s = 1) {
  const [x, y, z, w] = q, x2 = x + x, y2 = y + y, z2 = z + z, xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2, wx = w * x2, wy = w * y2, wz = w * z2;
  return [(1 - (yy + zz)) * s, (xy + wz) * s, (xz - wy) * s, 0, (xy - wz) * s, (1 - (xx + zz)) * s, (yz + wx) * s, 0, (xz + wy) * s, (yz - wx) * s, (1 - (xx + yy)) * s, 0, p[0], p[1], p[2], 1];
}
// a pose (position + rotation) composed with another: a * b, and inverted
export const pmul = (a, b) => ({ pos: add(a.pos, qrot(a.rot, b.pos)), rot: qnorm(qmul(a.rot, b.rot)) });
export const pinv = a => { const r = qconj(a.rot); return { pos: scale(qrot(r, a.pos), -1), rot: r }; };
