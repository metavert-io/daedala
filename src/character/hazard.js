// Reaching into danger carefully (a fire's heat, or any scalar hazard field): a hazard field from a baked grid, how a
// careful person takes and releases a piece there (by the end that stays out of it, released from outside the hot zone
// and let go the last of the way), and a body part's exposure over time against limits. Plain JavaScript,
// browser-safe. daedala/character/motion's `place` uses these when given a hazard; any performer may.
//
//   hazardGrid({ dims: [nx, ny, nz], min, max, every, values, order, centre, ground }) -> at(p, t)
//     values: Float32Array of the hazard (e.g. kW/m^2) per point per frame, frames `every` seconds apart; order 'xzy'
//     (x fastest, then z, then y; y as height over `ground(x, z)`) or 'xyz'. Trilinear in space, linear in time; beyond
//     the grid, falling off as the square of the distance from `centre` (a radiant source's), blended between `farFrom`
//     and `farBy` (m from the centre) into `far(p, t, d)` if given (a far-field model, such as a point source)
//   farEndGrip(pose, length, at, t, { centre }) -> { along, end }   where to hold a piece so the hand is at its end away
//     from the hazard (the end where `at` is lower; with a centre, the end farther from it)
//   safeRelease(pose, { along, at, t, limit, centre, toward, step, min, max, lift }) -> { pose, out, hazard }   the piece's pose
//     to let go of it from: its final pose moved out (toward `toward`, the one placing it) along the ground and lifted until
//     the grip point's hazard is
//     under `limit`, at most `max` m; the rest of the way it slides or drops by itself
//   exposure(samples, { peak, peakFor, sustained, window }) -> { peak, longestOverPeak, sustainedMax, dose, ok }
//     samples [[t, value]]: the highest value, the longest stretch above `peak` (s), the highest `window`-second average,
//     the thermal dose (integral of q^(4/3) dt, (kW/m^2)^(4/3) s); ok when the stretch is under `peakFor` and the average
//     under `sustained`
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const qrot = (q, v) => { const [x, y, z, w] = q, ix = w * v[0] + y * v[2] - z * v[1], iy = w * v[1] + z * v[0] - x * v[2], iz = w * v[2] + x * v[1] - y * v[0], iw = -x * v[0] - y * v[1] - z * v[2]; return [ix * w + iw * -x + iy * -z - iz * -y, iy * w + iw * -y + iz * -x - ix * -z, iz * w + iw * -z + ix * -y - iy * -x]; };

export function hazardGrid({ dims, min, max, every, values, order = 'xzy', centre = null, ground = () => 0, far = null, farFrom = null, farBy = null }) {
  const [nx, ny, nz] = dims, per = nx * ny * nz, frames = Math.floor(values.length / per);
  const c = centre ?? [(min[0] + max[0]) / 2, min[1], (min[2] + max[2]) / 2];
  const idx = order === 'xzy' ? (i, j, k) => (j * nz + k) * nx + i : (i, j, k) => (k * ny + j) * nx + i;
  const cellAt = (f, x, y, z) => {
    const fx = clamp((x - min[0]) / (max[0] - min[0]) * (nx - 1), 0, nx - 1), fy = clamp((y - min[1]) / (max[1] - min[1]) * (ny - 1), 0, ny - 1), fz = clamp((z - min[2]) / (max[2] - min[2]) * (nz - 1), 0, nz - 1);
    const i = Math.min(nx - 2, Math.floor(fx)), j = Math.min(ny - 2, Math.floor(fy)), k = Math.min(nz - 2, Math.floor(fz)), u = fx - i, v = fy - j, w = fz - k, o = f * per;
    const g = (a, b, cc) => values[o + idx(a, b, cc)];
    const l = (a, b, t) => a + (b - a) * t;
    return l(l(l(g(i, j, k), g(i + 1, j, k), u), l(g(i, j + 1, k), g(i + 1, j + 1, k), u), v), l(l(g(i, j, k + 1), g(i + 1, j, k + 1), u), l(g(i, j + 1, k + 1), g(i + 1, j + 1, k + 1), u), v), w);
  };
  return (p, t) => {
    if (!frames) return 0;
    const ft = clamp(t / every, 0, frames - 1), f0 = Math.floor(ft), f1 = Math.min(frames - 1, f0 + 1), a = ft - f0;
    const h = p[1] - ground(p[0], p[2]);
    const inside = p[0] >= min[0] && p[0] <= max[0] && p[2] >= min[2] && p[2] <= max[2] && h >= min[1] && h <= max[1];
    if (inside) return cellAt(f0, p[0], h, p[2]) * (1 - a) + cellAt(f1, p[0], h, p[2]) * a;
    // (beyond the grid: its nearest edge's value, falling off with the square of the distance from the source)
    const q = [clamp(p[0], min[0], max[0]), clamp(h, min[1], max[1]), clamp(p[2], min[2], max[2])];
    const de = Math.hypot(q[0] - c[0], q[1] - c[1], q[2] - c[2]), dp = Math.hypot(p[0] - c[0], h - c[1], p[2] - c[2]);
    const v = cellAt(f0, q[0], q[1], q[2]) * (1 - a) + cellAt(f1, q[0], q[1], q[2]) * a;
    const near = v * Math.min(1, (de / Math.max(dp, 1e-3)) ** 2);
    if (!far) return near;
    // (a far-field model blended in between farFrom and farBy metres from the centre: e.g. a point source of the fire's
    // own radiant power past two or three flame diameters)
    const w = Math.min(1, Math.max(0, (dp - (farFrom ?? de)) / Math.max(1e-3, (farBy ?? de * 2) - (farFrom ?? de)))), ws = w * w * (3 - 2 * w);
    return near * (1 - ws) + far(p, t, dp) * ws;
  };
}

export function farEndGrip(pose, length, at, t, { centre = null, inset = 0.06 } = {}) {
  const ax = qrot(pose.quat ?? pose.rot, [0, 1, 0]), half = length / 2;
  const e1 = [pose.pos[0] + ax[0] * half, pose.pos[1] + ax[1] * half, pose.pos[2] + ax[2] * half], e2 = [pose.pos[0] - ax[0] * half, pose.pos[1] - ax[1] * half, pose.pos[2] - ax[2] * half];
  let end;
  if (centre) end = Math.hypot(e1[0] - centre[0], e1[2] - centre[2]) >= Math.hypot(e2[0] - centre[0], e2[2] - centre[2]) ? 1 : -1;
  else end = at(e1, t) <= at(e2, t) ? 1 : -1;
  return { along: end * Math.max(0, half - inset), end };
}

export function safeRelease(pose, { along = 0, at, t, limit = 9, centre = [0, 0, 0], toward = null, step = 0.02, min = 0, max = 0.4, lift = 0.05, rise = 0.25 } = {}) {
  const q = pose.quat ?? pose.rot, ax = qrot(q, [0, 1, 0]);
  const grip = [pose.pos[0] + ax[0] * along, pose.pos[1] + ax[1] * along, pose.pos[2] + ax[2] * along];
  // (out toward the one placing it, else out from the centre through the grip)
  const from = toward ?? grip;
  let dir = [from[0] - centre[0], 0, from[2] - centre[2]]; const L = Math.hypot(dir[0], dir[2]) || 1; dir = [dir[0] / L, 0, dir[2] / L];
  let out = 0, h = Infinity;
  for (out = Math.min(min, max); out <= max + 1e-9; out += step) {
    const up = lift + out * rise, g = [grip[0] + dir[0] * out, grip[1] + up, grip[2] + dir[2] * out];
    h = at(g, t); if (h <= limit) break;
  }
  out = Math.min(out, max);
  const up = lift + out * rise;
  return { pose: { pos: [pose.pos[0] + dir[0] * out, pose.pos[1] + up, pose.pos[2] + dir[2] * out], quat: q.slice() }, out, up, dir, hazard: h };
}

export function exposure(samples, { peak = 10, peakFor = 1, sustained = 3, window = 5 } = {}) {
  let max = 0, maxAt = null, longest = 0, run = 0, runStart = null, longestAt = null, dose = 0, sMax = 0, sAt = null;
  const n = samples.length;
  // (a running window average by two pointers)
  let j = 0, acc = 0;
  for (let i = 0; i < n; i++) {
    const [t, v] = samples[i], dt = i ? t - samples[i - 1][0] : 0;
    if (v > max) { max = v; maxAt = t; }
    if (v > peak) { if (run === 0) runStart = i ? samples[i - 1][0] : t; run = t - runStart; if (run > longest) { longest = run; longestAt = runStart; } } else run = 0;
    if (i) dose += Math.pow(Math.max(0, (v + samples[i - 1][1]) / 2), 4 / 3) * dt;
    acc += v * dt;
    while (j < i && t - samples[j][0] > window) { acc -= samples[j + 1][1] * (samples[j + 1][0] - samples[j][0]); j++; }
    const span = t - samples[j][0];
    if (span >= window * 0.9) { const avg = acc / span; if (avg > sMax) { sMax = avg; sAt = t; } }
  }
  return { peak: max, peakAt: maxAt, longestOverPeak: longest, longestAt, sustainedMax: sMax, sustainedAt: sAt, dose, ok: longest < peakFor && sMax <= sustained };
}
