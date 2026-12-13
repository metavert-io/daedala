// Camera paths for tours: a curve through keyed eye points that never runs into anything, plays at an even speed and looks
// about smoothly. For a page's guided tour (a dive down a reef, a walk through a garden, a flight over a fire).
//
//   1. The curve: centripetal Catmull-Rom through the keys' eye points (no loops or overshoot at tight keys; a key itself too
//      near something moved out first), resampled by arc length.
//   2. Clearance: each point of the curve wants room round it (a clearance function says how much room is left past what
//      is wanted there, and which way is out). The curve is optimised: pulled toward least bending (a bi-Laplacian step) and
//      pushed off whatever it is too near; then smoothed and projected in turn (as position-based dynamics does) until what
//      is left is as smooth as the obstacles allow, and clear. Where a stretch is marked to relax, it is smoothed more (a
//      narrow passage taken a little nearer rather than wavered through).
//   3. Timing: each key's time to its distance along the curve, joined by a monotone cubic (Fritsch-Carlson), so the speed is
//      even, continuous, and slows smoothly into holds.
//   4. The gaze: the keys' look-at points (Catmull-Rom in time) followed by a critically damped spring on the direction of
//      view, so the camera never snaps round.
//   5. A report: the least clearance left, and the eye's acceleration and the gaze's angular acceleration through the tour.
//
// makePath({ keys: [[t, eye, look, tag?], ...], clearance (optional, see below), spacing (m, 0.8), iterations (600),
//   passes (160), hz (30), gaze (spring rate, rad/s, 2.4), relax: (u) => 0..1 (u: position along the keys, 2.5 = halfway from
//   key 2 to key 3: smoothed more there), keep: (u) => 0..1 (the planned curve kept there: no smoothing, its keys held:
//   a close approach and back out that smoothing would round away) }) -> { hz, end, samples: [[t, x, y, z, gaze x, y, z, distance to what it looks at]], report }
// playPath(path) -> (T) => { eye, look }: Catmull-Rom between samples, for a page each frame
// motion(play, end, hz) -> { accel: [[t, m/s^2]], gaze: [[t, rad/s^2]] }
// clearance: { slack(p, u, ctx) -> [room past what is wanted (m, negative: too near), direction out], gather?(p, u) -> ctx }
//   (gather is called now and then per point, its result handed back to slack: e.g. the obstacles near it)
// clearanceFromSamples({ surface: Float32Array (x, y, z, nx, ny, nz, tag per point: a surface sampled, its outward normal),
//   balls: Float32Array (x, y, z, radius, tag), want: (u, tag) -> m, reach (m, 3), soft (m, 0.25) }) -> clearance: the least
//   room over what is near (behind a surface point counts as inside), the way out the directions within `soft` of the least
// clearanceFromSdf(sdf, want: (u) -> m) -> clearance (sdf: { distanceAt(x, y, z), normalAt(x, y, z) }, from daedala/solvers/sdf)

const dist3 = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);

// centripetal Catmull-Rom between p1 and p2 (alpha 0.5)
export function centripetal(p0, p1, p2, p3, t) {
  const d = (a, b) => Math.max(dist3(a, b) ** 0.5, 1e-4);
  const t1 = d(p0, p1), t2 = t1 + d(p1, p2), t3 = t2 + d(p2, p3), u = t1 + (t2 - t1) * t;
  const L = (a, b, ta, tb) => a.map((v, i) => ((tb - u) * v + (u - ta) * b[i]) / (tb - ta));
  const A1 = L(p0, p1, 0, t1), A2 = L(p1, p2, t1, t2), A3 = L(p2, p3, t2, t3), B1 = L(A1, A2, 0, t2), B2 = L(A2, A3, t1, t3);
  return L(B1, B2, t1, t2);
}
// a curve through points (each with its parameter u), evaluated n times per span
function through(P, U, n) {
  const ext = i => (i < 0 ? P[0].map((v, c) => 2 * v - P[1][c]) : i >= P.length ? P[P.length - 1].map((v, c) => 2 * v - P[P.length - 2][c]) : P[i]);
  const out = [], ou = [];
  for (let i = 0; i + 1 < P.length; i++) for (let s = 0; s < n; s++) { out.push(centripetal(ext(i - 1), P[i], P[i + 1], ext(i + 2), s / n)); ou.push(U[i] + (U[i + 1] - U[i]) * s / n); }
  out.push(P[P.length - 1].slice()); ou.push(U[U.length - 1]);
  return [out, ou];
}
// resampled every `step` metres of arc (a number, or a function of u: finer where it is smaller), carrying u
function resample(P, U, step) {
  const st = typeof step === 'function' ? step : () => step;
  const out = [P[0].slice()], ou = [U[0]]; let need = st(U[0]), carry = 0;
  for (let i = 1; i < P.length; i++) {
    const a = P[i - 1], b = P[i], L = dist3(a, b); let t = need - carry;
    while (t <= L) { const f = t / L, u = U[i - 1] + (U[i] - U[i - 1]) * f; out.push(a.map((v, c) => v + (b[c] - v) * f)); ou.push(u); need = st(u); t += need; }
    carry = L - (t - need);
  }
  // (the last point is the curve's end: one that would fall too near it is moved there instead)
  const last = st(U[U.length - 1]);
  if (dist3(out[out.length - 1], P[P.length - 1]) < last * 0.5 && out.length > 1) { out[out.length - 1] = P[P.length - 1].slice(); ou[ou.length - 1] = U[U.length - 1]; }
  else if (dist3(out[out.length - 1], P[P.length - 1]) > 1e-6) { out.push(P[P.length - 1].slice()); ou.push(U[U.length - 1]); }
  return [out, ou];
}

export function makePath(o) {
  const keys = o.keys, spacing0 = o.spacing ?? 0.8, hz = o.hz ?? 30, relax = o.relax ?? (() => 0), keep = o.keep ?? (() => 0), C = o.clearance ?? null;
  // (the control points closer together where the plan is kept: a close approach is short, its turn tight)
  const spacing = u => spacing0 * (1 - 0.85 * keep(u));
  // (a key that is itself nearer than wanted is moved out first, the way out at a time, so the curve is not drawn back in)
  const E = keys.map((k, j) => { const e = k[1].slice(); if (C) for (let it = 0; it < 40; it++) { const [sl, dir] = C.slack(e, j); if (sl >= 0) break; for (let c = 0; c < 3; c++) e[c] += dir[c] * Math.min(-sl, 0.2); } return e; });
  let [P, U] = through(E, E.map((_, i) => i), 80);
  [P, U] = resample(P, U, spacing);
  // the keys are kept: the point nearest each key's place along the curve is set back on the key's eye after every step
  // (softly and broadly: the key's point and its neighbours drawn back together, by a Gaussian of their distance in samples,
  // so the curve is moved as a piece and no corner is made at the key)
  const pin = (strength = 0.5) => { for (let j = 0; j < E.length; j++) { const st = Math.max(strength, keep(j)); let best = -1, bd = Infinity; for (let i = 0; i < U.length; i++) { const d = Math.abs(U[i] - j); if (d < bd) { bd = d; best = i; } } if (best < 0 || bd >= 0.5) continue; const delta = [0, 1, 2].map(c => E[j][c] - P[best][c]); for (let k = best - 6; k <= best + 6; k++) { if (k < 0 || k >= P.length) continue; const w = st * Math.exp(-((k - best) ** 2) / (2 * 2.5 * 2.5)); for (let c = 0; c < 3; c++) P[k][c] += delta[c] * w; } } };
  const slackAll = (P, U, ctx) => P.map((p, i) => (C ? C.slack(p, U[i], ctx?.[i]) : [Infinity, [0, 1, 0]]));
  const gather = () => (C?.gather ? P.map((p, i) => C.gather(p, U[i])) : null);
  const before = Math.min(...slackAll(P, U, gather()).map(s => s[0]));
  // 2a. least bending, pushed off what is near
  let ctx = null;
  if (C) for (let it = 0; it < (o.iterations ?? 600); it++) {
    if (it % 30 === 0) { [P, U] = resample(P, U, spacing); ctx = gather(); }
    const n = P.length, lap = P.map((p, i) => (i === 0 || i === n - 1 ? [0, 0, 0] : [0, 1, 2].map(c => P[i - 1][c] + P[i + 1][c] - 2 * p[c])));
    const Q = P.map(p => p.slice());
    for (let i = 2; i < n - 2; i++) {
      const [sl, dir] = C.slack(P[i], U[i], ctx?.[i]);
      const kp = 1 - 0.8 * keep(U[i]);
      for (let c = 0; c < 3; c++) { let f = -0.05 * kp * (lap[i - 1][c] + lap[i + 1][c] - 2 * lap[i][c]); if (sl < 0) f += dir[c] * Math.min(-sl, 0.1) * 0.3; Q[i][c] += f; }
    }
    P = Q; pin();
  }
  // 2b. projected, then smoothed, in turn
  [P, U] = resample(P, U, spacing);
  if (C) for (let pass = 0; pass < (o.passes ?? 160); pass++) {
    if (pass % 20 === 0) ctx = gather();
    for (let i = 2; i < P.length - 2; i++) for (let k = 0; k < 4; k++) { const [sl, dir] = C.slack(P[i], U[i], ctx?.[i]); if (sl >= 0) break; for (let c = 0; c < 3; c++) P[i][c] += dir[c] * Math.min(-sl, 0.3); }
    const Q = P.map(p => p.slice());
    for (let i = 2; i < P.length - 2; i++) { const kp = 1 - 0.8 * keep(U[i]); for (let c = 0; c < 3; c++) Q[i][c] = P[i][c] + kp * ((P[i - 2][c] + 4 * P[i - 1][c] + 6 * P[i][c] + 4 * P[i + 1][c] + P[i + 2][c]) / 16 - P[i][c]); }
    P = Q; pin(0.15);
  }
  // 2c. where asked, smoother still (and projected again after every pass, so the smoothing never carries it into anything)
  for (let pass = 0; pass < 40; pass++) {
    const Q = P.map(p => p.slice()); let any = false;
    for (let i = 2; i < P.length - 2; i++) { const w = relax(U[i]); if (w <= 0) continue; any = true; for (let c = 0; c < 3; c++) Q[i][c] = P[i][c] + w * ((P[i - 2][c] + 4 * P[i - 1][c] + 6 * P[i][c] + 4 * P[i + 1][c] + P[i + 2][c]) / 16 - P[i][c]); }
    if (!any) break; P = Q;
    if (C) for (let i = 2; i < P.length - 2; i++) for (let k = 0; k < 4; k++) { const [sl, dir] = C.slack(P[i], U[i], ctx?.[i]); if (sl >= 0) break; for (let c = 0; c < 3; c++) P[i][c] += dir[c] * Math.min(-sl, 0.3); }
  }
  // the final curve: through the control points again, finely sampled
  [P, U] = through(P, U, 10);
  [P, U] = resample(P, U, 0.05);
  const after = slackAll(P, U, C?.gather ? P.map((p, i) => C.gather(p, U[i])) : null).map(s => s[0]);
  // 3. timing: keys' times to their distances along, a monotone cubic between
  const S = [0]; for (let i = 1; i < P.length; i++) S.push(S[i - 1] + dist3(P[i - 1], P[i]));
  // each key's moment is where the curve comes nearest its place, among the samples round the key (by u). Two or more keys at
  // the same place make a hold: one place for all of them, the nearest over all their samples, so the eye stands still
  // between them. (By u alone a hold could fall just short of the tip of a hairpin that smoothing had rounded, or just past
  // it: the eye then ran on to the tip and came back, a hook, as it stopped or set off.)
  const keyS = new Array(keys.length);
  for (let j = 0; j < keys.length;) {
    let j1 = j; while (j1 + 1 < keys.length && dist3(E[j1 + 1], E[j]) < 0.01) j1++;
    let best = -1, bd = Infinity, bu = 0;
    for (let i = 0; i < U.length; i++) if (U[i] >= j - 0.5 && U[i] <= j1 + 0.5) { const d = dist3(P[i], E[j]); if (d < bd) { bd = d; best = i; } }
    if (best < 0) for (let i = 0; i < U.length; i++) if (Math.abs(U[i] - j) < Math.abs(U[bu] - j)) best = bu = i;
    for (let k = j; k <= j1; k++) keyS[k] = S[Math.max(best, 0)];
    j = j1 + 1;
  }
  for (let j = 1; j < keyS.length; j++) keyS[j] = Math.max(keyS[j], keyS[j - 1]);
  const KT = keys.map(k => k[0]), nK = KT.length, dS = [], m = new Array(nK).fill(0);
  for (let i = 0; i + 1 < nK; i++) dS.push((keyS[i + 1] - keyS[i]) / (KT[i + 1] - KT[i]));
  m[0] = dS[0]; m[nK - 1] = dS[nK - 2]; for (let i = 1; i < nK - 1; i++) m[i] = dS[i - 1] * dS[i] <= 0 ? 0 : (dS[i - 1] + dS[i]) / 2;
  for (let i = 0; i + 1 < nK; i++) { if (dS[i] === 0) { m[i] = m[i + 1] = 0; continue; } const a = m[i] / dS[i], b = m[i + 1] / dS[i], h = a * a + b * b; if (h > 9) { const t = 3 / Math.sqrt(h); m[i] = t * a * dS[i]; m[i + 1] = t * b * dS[i]; } }
  const sAt = T => { let i = 0; while (i + 2 < nK && KT[i + 1] <= T) i++; const h = KT[i + 1] - KT[i], t = Math.min(Math.max((T - KT[i]) / h, 0), 1), t2 = t * t, t3 = t2 * t; return (2 * t3 - 3 * t2 + 1) * keyS[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * keyS[i + 1] + (t3 - t2) * h * m[i + 1]; };
  const posAt = s => { let lo = 0, hi = S.length - 1; while (hi - lo > 1) { const k = (lo + hi) >> 1; if (S[k] <= s) lo = k; else hi = k; } const f = (s - S[lo]) / Math.max(S[hi] - S[lo], 1e-9); return P[lo].map((v, c) => v + (P[hi][c] - v) * f); };
  // 4. the gaze, by a critically damped spring on the direction of view
  const Lk = keys.map(k => k[2]), lookRaw = T => { let i = 0; while (i + 2 < nK && KT[i + 1] <= T) i++; const t = Math.min(Math.max((T - KT[i]) / (KT[i + 1] - KT[i]), 0), 1), g = j => Lk[Math.max(0, Math.min(nK - 1, j))]; return [0, 1, 2].map(c => 0.5 * (2 * g(i)[c] + (-g(i - 1)[c] + g(i + 1)[c]) * t + (2 * g(i - 1)[c] - 5 * g(i)[c] + 4 * g(i + 1)[c] - g(i + 2)[c]) * t * t + (-g(i - 1)[c] + 3 * g(i)[c] - 3 * g(i + 1)[c] + g(i + 2)[c]) * t * t * t)); };
  const end = KT[nK - 1], w = o.gaze ?? 2.4, dt = 1 / 240, samples = [];
  let Lv = null, V = [0, 0, 0];
  for (let k = 0, T = 0; T <= end + 1e-9; k++, T = k * dt) {
    const eye = posAt(sAt(T)), raw = lookRaw(T), dir = raw.map((v, c) => v - eye[c]), dl = Math.hypot(...dir) || 1, tgt = dir.map(v => v / dl);
    if (!Lv) Lv = tgt.slice();
    for (let c = 0; c < 3; c++) { const a = w * w * (tgt[c] - Lv[c]) - 2 * w * V[c]; V[c] += a * dt; Lv[c] += V[c] * dt; }
    if (k % Math.round(240 / hz) === 0) { const ll = Math.hypot(...Lv) || 1; samples.push([+T.toFixed(4), ...eye.map(v => +v.toFixed(4)), ...Lv.map(v => +(v / ll).toFixed(5)), +dl.toFixed(3)]); }
  }
  const path = { hz, end, samples };
  // 5. the report
  const mo = motion(playPath(path), end, 60), pct = (a, q) => { const s = a.map(x => x[1]).sort((x, y) => x - y); return s[Math.floor(s.length * q)] ?? 0; };
  path.report = {
    length: +S[S.length - 1].toFixed(2), seconds: end,
    clearance: { before: +before.toFixed(3), after: +Math.min(...after).toFixed(3), under: after.filter(x => x < -0.05).length, samples: after.length },
    accel: { max: +Math.max(0, ...mo.accel.map(x => x[1])).toFixed(3), p99: +pct(mo.accel, 0.99).toFixed(3), median: +pct(mo.accel, 0.5).toFixed(3) },
    gaze: { max: +Math.max(0, ...mo.gaze.map(x => x[1])).toFixed(3), p99: +pct(mo.gaze, 0.99).toFixed(3) },
  };
  return path;
}

const cr4 = (a, b, c, d, t) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (-a + 3 * b - 3 * c + d) * t * t * t);
export function playPath(path) {
  const S = path.samples, hz = path.hz;
  return T => {
    const f = Math.min(Math.max(T, 0), path.end) * hz, i = Math.floor(f), t = f - i, g = j => S[Math.max(0, Math.min(S.length - 1, j))];
    const v = [1, 2, 3, 4, 5, 6, 7].map(c => cr4(g(i - 1)[c], g(i)[c], g(i + 1)[c], g(i + 2)[c], t)), gl = Math.hypot(v[3], v[4], v[5]) || 1;
    return { eye: [v[0], v[1], v[2]], look: [v[0] + v[3] / gl * v[6], v[1] + v[4] / gl * v[6], v[2] + v[5] / gl * v[6]], dir: [v[3] / gl, v[4] / gl, v[5] / gl] };
  };
}
// the eye's acceleration and the gaze's angular acceleration, by finite differences at hz (the first and last tenth of a second
// left out)
export function motion(play, end, hz = 60) {
  const h = 1 / hz, accel = [], gaze = [];
  for (let T = 0.1; T < end - 0.1; T += h) {
    const a = play(T - h).eye, b = play(T).eye, c = play(T + h).eye;
    accel.push([T, Math.hypot(...[0, 1, 2].map(k => (a[k] - 2 * b[k] + c[k]) / (h * h)))]);
    const w = t => { const x = play(t - h / 2).dir, y = play(t + h / 2).dir; return Math.acos(Math.min(1, x[0] * y[0] + x[1] * y[1] + x[2] * y[2])) / h; };
    gaze.push([T, Math.abs(w(T + h / 2) - w(T - h / 2)) / h]);
  }
  return { accel, gaze };
}

// clearance from samples: surfaces as points with their outward normals (a point behind one is inside, and is sent out
// along it), things as balls; the room left past what is wanted, over what is within reach; the obstacles near each point
// gathered now and then
export function clearanceFromSamples({ surface = new Float32Array(0), balls = new Float32Array(0), want, reach = 3, soft = 0.25, cell = 1 }) {
  // one table: x, y, z, radius, tag, nx, ny, nz (a ball's normal is zero)
  const n = surface.length / 7 + balls.length / 5, T = new Float32Array(n * 8);
  let k = 0;
  for (let i = 0; i < surface.length; i += 7, k++) T.set([surface[i], surface[i + 1], surface[i + 2], 0, surface[i + 6], surface[i + 3], surface[i + 4], surface[i + 5]], k * 8);
  for (let i = 0; i < balls.length; i += 5, k++) T.set([balls[i], balls[i + 1], balls[i + 2], balls[i + 3], balls[i + 4], 0, 0, 0], k * 8);
  const hash = new Map(), key = (a, b, c) => `${a},${b},${c}`;
  let maxR = 0;
  for (let i = 0; i < n; i++) { const o = i * 8, h = key(Math.floor(T[o] / cell), Math.floor(T[o + 1] / cell), Math.floor(T[o + 2] / cell)); let l = hash.get(h); if (!l) hash.set(h, l = []); l.push(o); maxR = Math.max(maxR, T[o + 3]); }
  const gather = p => {
    const r = reach + maxR, lo = [p[0] - r, p[1] - r, p[2] - r].map(v => Math.floor(v / cell)), hi = [p[0] + r, p[1] + r, p[2] + r].map(v => Math.floor(v / cell)), list = [];
    for (let a = lo[0]; a <= hi[0]; a++) for (let b = lo[1]; b <= hi[1]; b++) for (let c = lo[2]; c <= hi[2]; c++) { const l = hash.get(key(a, b, c)); if (!l) continue; for (const o of l) if (Math.hypot(p[0] - T[o], p[1] - T[o + 1], p[2] - T[o + 2]) - T[o + 3] < reach) list.push(o); }
    return list;
  };
  // (the room left: the least over what is near, signed (behind a surface point: inside); the way out: the directions within
  // `soft` of the least, weighted by how near, so it turns smoothly where the nearest changes)
  const slack = (p, u, list) => {
    list ??= gather(p);
    // the surface: its nearest sample decides inside or out (an sdf from samples); the way out: within `soft` of it, away
    // from the samples (outside) or along their normals (inside). The balls: the least room past each.
    let sMin = Infinity, sO = -1, bLo = Infinity;
    for (const o of list) { const L = Math.hypot(p[0] - T[o], p[1] - T[o + 1], p[2] - T[o + 2]); if (T[o + 5] || T[o + 6] || T[o + 7]) { if (L < sMin) { sMin = L; sO = o; } } }
    const inside = sO >= 0 && (p[0] - T[sO]) * T[sO + 5] + (p[1] - T[sO + 1]) * T[sO + 6] + (p[2] - T[sO + 2]) * T[sO + 7] < 0;
    let sLo = sO >= 0 ? (inside ? -sMin : sMin) - want(u, T[sO + 4]) : Infinity;
    const gs = [0, 0, 0], gb = [0, 0, 0];
    for (const o of list) {
      const dx = p[0] - T[o], dy = p[1] - T[o + 1], dz = p[2] - T[o + 2], L = Math.hypot(dx, dy, dz) || 1e-6, surf = T[o + 5] || T[o + 6] || T[o + 7];
      if (surf) { const w = Math.exp(-(L - sMin) / soft); if (w < 1e-3) continue; if (inside) { gs[0] += w * T[o + 5]; gs[1] += w * T[o + 6]; gs[2] += w * T[o + 7]; } else { gs[0] += w * dx / L; gs[1] += w * dy / L; gs[2] += w * dz / L; } }
      else { const v = L - T[o + 3] - want(u, T[o + 4]); if (v < bLo) bLo = v; }
    }
    for (const o of list) { if (T[o + 5] || T[o + 6] || T[o + 7]) continue; const dx = p[0] - T[o], dy = p[1] - T[o + 1], dz = p[2] - T[o + 2], L = Math.hypot(dx, dy, dz) || 1e-6, v = L - T[o + 3] - want(u, T[o + 4]), w = Math.exp(-(v - bLo) / soft); if (w < 1e-3) continue; gb[0] += w * dx / L; gb[1] += w * dy / L; gb[2] += w * dz / L; }
    if (sLo === Infinity && bLo === Infinity) return [Infinity, [0, 1, 0]];
    const g = sLo <= bLo ? gs : gb, gl = Math.hypot(...g) || 1;
    return [Math.min(sLo, bLo), g.map(v => v / gl)];
  };
  return { slack, gather };
}
export const clearanceFromSdf = (sdf, want) => ({ slack: (p, u) => [sdf.distanceAt(p[0], p[1], p[2]) - want(u), sdf.normalAt(p[0], p[1], p[2])] });
