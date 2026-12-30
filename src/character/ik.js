// Inverse kinematics for a rig (daedala/character/rig): exact two-bone limbs with a pole and their hands or feet turned
// to a target within the joints' limits (the twist a wrist cannot take goes to the forearm), a look at a point spread over
// the neck, the head and the eyes, and a damped least-squares solver for anything else (the torso bending and turning so
// the hands can reach). Plain JavaScript, browser-safe.
//
// solveLimb(rig, pose, side, 'arm' | 'leg', { pos, rot, pole, flexTo, least }) -> { error (m), reach (0..1), twistAsked }: puts the
//   hand's (or the ankle's) head at pos, its rotation at rot (if given), the elbow or knee toward the pole (a direction);
//   flexTo (degrees): the wrist or ankle may bend this far, in place of its own limit (an ankle with a person's weight on it);
//   least (true): where no way for the elbow or knee to point keeps the upper bone inside its limits, the one that passes them least, not the pole's;
//   twistAsked (rad) is the forearm's (shin's) twist the rotation asked for, before that bone's limit. Modifies pose.d.
// lookAt(rig, pose, point, { weight, eyes, eyePoint }) spreads the turn over the neck and the head (each within its limits)
//   and turns the eyes for the rest (or to eyePoint: the eyes leading the head).
// setChain(rig, pose, bones, { flex, abd, twist }) spreads a bend over a chain (the spine), each bone within its limits.
// solveDLS(x, residuals(x) -> number[], { iters, lambda, lo, hi, step }) -> x: damped least squares with a numerical
//   Jacobian, for a few parameters.
import { add, sub, scale, dot, cross, normalize, length, reject, clamp, qid, qmul, qconj, qnorm, qrot, qaxis, qbetween, swingTwist, qlog, qexp, dist } from './math.js';
import { fk, limitJoint, jointAngles, fromAngles, limitExcess } from './rig.js';

// the world rotation a bone's parent gives it before its own turn (its rest frame in the world)
function parentFrame(rig, world, pose, i) {
  const b = rig.bones[i];
  if (b.parent < 0) return qmul(pose.root.rot, b.restRot);
  return qmul(world.rot[b.parent], b.restLocalRot);
}
// set bone i's world rotation (by changing its d), and update the world rotations and positions of it and below
function setWorldRot(rig, pose, world, i, R) {
  pose.d[i] = qnorm(qmul(qconj(parentFrame(rig, world, pose, i)), R));
  refresh(rig, pose, world, i);
}
// re-run forward kinematics from bone i down (bones are parents-first, so everything after i that descends from it)
function refresh(rig, pose, world, i) {
  const n = rig.count, B = rig.bones;
  const stack = [i];
  while (stack.length) {
    const k = stack.pop(), b = B[k];
    if (b.parent < 0) { world.pos[k] = pose.root.pos.slice(); world.rot[k] = qnorm(qmul(qmul(pose.root.rot, b.restRot), pose.d[k])); }
    else { const pr = world.rot[b.parent]; world.pos[k] = add(world.pos[b.parent], qrot(pr, b.restLocalPos)); world.rot[k] = qnorm(qmul(qmul(pr, b.restLocalRot), pose.d[k])); }
    for (const c of b.children) stack.push(c);
  }
}
export { refresh as refreshFrom, setWorldRot };

export function solveLimb(rig, pose, side, kind, target, world = fk(rig, pose)) {
  const S = rig.roles.sides[side];
  const upper = kind === 'arm' ? S.upperarm : S.thigh, upperTwist = kind === 'arm' ? S.upperarmTwist : S.thighTwist;
  const lower = kind === 'arm' ? S.forearm : S.shin, lowerTwist = kind === 'arm' ? S.forearmTwist : S.shinTwist;
  const end = kind === 'arm' ? S.hand : S.foot;
  // straighten the limb's twist bones' swing (they only twist)
  for (const t of [upperTwist, lowerTwist]) if (t >= 0) { const { twist } = swingTwist(pose.d[t], [0, 1, 0]); pose.d[t] = twist; }
  refresh(rig, pose, world, upper);
  const A = world.pos[upper], E = world.pos[lower], W = world.pos[end];
  const l1 = dist(A, E), l2 = dist(E, W), T = target.pos;
  let d = dist(A, T);
  const maxReach = (l1 + l2) * 0.9995, minReach = Math.abs(l1 - l2) * 1.05 + 1e-4;
  const reach = d / (l1 + l2);
  d = clamp(d, minReach, maxReach);
  // 1. the elbow/knee: its flexion such that |A W| = d (law of cosines), about its hinge
  const cosInner = clamp((l1 * l1 + l2 * l2 - d * d) / (2 * l1 * l2), -1, 1), inner = Math.acos(cosInner);
  const J = rig.joint[lower];
  // the current interior angle and the flexion now
  const cur = jointAngles(rig, lower, pose.d[lower]);
  // flexion f gives an interior angle of about (pi - rest bend - f); find it by solving on the actual geometry
  const restInner = (() => { const q0 = fromAngles(rig, lower, { flex: 0, twist: cur.twist }); pose.d[lower] = q0; refresh(rig, pose, world, lower); const a = sub(world.pos[upper], world.pos[lower]), b = sub(world.pos[end], world.pos[lower]); return Math.acos(clamp(dot(normalize(a), normalize(b)), -1, 1)); })();
  let flex = restInner - inner;
  const lim = J?.lim?.flex; if (lim) flex = clamp(flex, lim[0] * Math.PI / 180, lim[1] * Math.PI / 180);
  pose.d[lower] = fromAngles(rig, lower, { flex, twist: clamp(cur.twist, -0.3, 0.3) });
  refresh(rig, pose, world, lower);
  // 2. swing the upper bone so the end points at the target
  {
    const w = world.pos[end], a = world.pos[upper];
    const R = qbetween(normalize(sub(w, a)), normalize(sub(T, a)));
    setWorldRot(rig, pose, world, upper, qnorm(qmul(R, world.rot[upper])));
  }
  // 3. turn the limb about the line from its root to the target so the elbow/knee points toward the pole
  if (target.pole) {
    const a = world.pos[upper], axis = normalize(sub(world.pos[end], a)), e = world.pos[lower];
    const cur2 = reject(sub(e, a), axis), want = reject(target.pole, axis);
    if (length(cur2) > 1e-5 && length(want) > 1e-5) {
      const c = normalize(cur2), w = normalize(want);
      const ang = Math.atan2(dot(cross(c, w), axis), dot(c, w));
      // (turning about the line to the target never changes the reach: take the turn nearest the pole's that keeps the
      // upper bone inside its limits; if none is, the pole's, or with target.least the one that passes them least, which goes
      // over into those inside without a step)
      const R0 = world.rot[upper], F = parentFrame(rig, world, pose, upper);
      const excessAt = a => limitExcess(rig, upper, qnorm(qmul(qconj(F), qmul(qaxis(axis, a), R0))));
      let best = ang;
      if (excessAt(ang) > 1e-7) {
        let bd = Infinity, least = Infinity, near = ang;
        for (let k = 0; k < 72; k++) {
          const a = ang + Math.PI * (k % 2 ? 1 : -1) * Math.ceil(k / 2) / 36, e = excessAt(a), d = Math.abs(Math.atan2(Math.sin(a - ang), Math.cos(a - ang)));
          if (e <= 1e-7) { if (d < bd) { bd = d; best = a; } } else if (e < least - 1e-6) { least = e; near = a; }
        }
        if (bd === Infinity && target.least) best = near;
      }
      setWorldRot(rig, pose, world, upper, qnorm(qmul(qaxis(axis, best), R0)));
    }
  }
  // keep the upper bone in its cone and twist limits (the elbow's pole may ask too much), swinging back onto the target
  // after each clamp: the reach wins over the pole
  for (let k = 0; k < 4; k++) {
    const before = pose.d[upper];
    pose.d[upper] = limitJoint(rig, upper, pose.d[upper]); refresh(rig, pose, world, upper);
    if (dist(world.pos[end], T) < 1e-5 && before === pose.d[upper]) break;
    const w = world.pos[end], a = world.pos[upper];
    const R = qbetween(normalize(sub(w, a)), normalize(sub(T, a)));
    setWorldRot(rig, pose, world, upper, qnorm(qmul(R, world.rot[upper])));
  }
  pose.d[upper] = limitJoint(rig, upper, pose.d[upper]); refresh(rig, pose, world, upper);
  // 4. the hand or foot: turned to the target's rotation; twist it cannot take goes to the forearm (shin) twist bone
  // (`twistAsked`: the twist the turn asked of that bone, before its limit: within half a turn of where it was)
  let twistAsked = null;
  if (target.rot) {
    let F = parentFrame(rig, world, pose, end), want = qnorm(qmul(qconj(F), target.rot));
    const { swing, twist } = swingTwist(want, [0, 1, 0]);
    if (lowerTwist >= 0) {
      const tw = 2 * Math.atan2(twist[1], twist[3]);
      const prev = jointAngles(rig, lowerTwist, pose.d[lowerTwist]).twist;
      twistAsked = prev + tw;
      pose.d[lowerTwist] = limitJoint(rig, lowerTwist, qaxis([0, 1, 0], prev + tw));
      refresh(rig, pose, world, lowerTwist);
      F = parentFrame(rig, world, pose, end); want = qnorm(qmul(qconj(F), target.rot));
    }
    pose.d[end] = limitJoint(rig, end, want, target.flexTo ?? null);
    refresh(rig, pose, world, end);
  }
  return { error: dist(world.pos[end], T), reach, world, twistAsked };
}

// set a limb's forearm (shin) twist bone to `twist` (rad, within its limits) and turn the hand (foot) as near `rot` as
// its own limits let it from there -> world
export function setTwist(rig, pose, side, kind, twist, rot, world = fk(rig, pose)) {
  const S = rig.roles.sides[side], lowerTwist = kind === 'arm' ? S.forearmTwist : S.shinTwist, end = kind === 'arm' ? S.hand : S.foot;
  if (lowerTwist < 0) return world;
  pose.d[lowerTwist] = limitJoint(rig, lowerTwist, qaxis([0, 1, 0], twist));
  refresh(rig, pose, world, lowerTwist);
  if (rot) { pose.d[end] = limitJoint(rig, end, qnorm(qmul(qconj(parentFrame(rig, world, pose, end)), rot))); refresh(rig, pose, world, end); }
  return world;
}

// spread a bend over a chain of bones, each within its limits (what one cannot take, the next does)
export function setChain(rig, pose, bones, { flex = 0, abd = 0, twist = 0 }, weights = null) {
  const n = bones.length, w = weights ?? bones.map(() => 1 / n);
  let rf = flex, ra = abd, rt = twist;
  bones.forEach((i, k) => {
    if (i < 0) return;
    const share = w[k] / w.slice(k).reduce((a, b) => a + b, 0);
    const J = rig.joint[i]?.lim, D = Math.PI / 180;
    const f = J ? clamp(rf * share, J.flex[0] * D, J.flex[1] * D) : rf * share;
    const a = J ? clamp(ra * share, J.abd[0] * D, J.abd[1] * D) : ra * share;
    const t = J ? clamp(rt * share, J.twist[0] * D, J.twist[1] * D) : rt * share;
    pose.d[i] = fromAngles(rig, i, { flex: f, abd: a, twist: t });
    rf -= f; ra -= a; rt -= t;
  });
  return { left: { flex: rf, abd: ra, twist: rt } };
}

// look at a point: the turn spread over the neck and the head (each within its limits, in passes so what one cannot take
// the others do), then the eyes for the rest. `weight` 0..1 blends from the pose as it is.
export function lookAt(rig, pose, point, { weight = 1, eyes = true, passes = 3, eyePoint = null } = {}) {
  const R = rig.roles, h = R.head; if (h < 0 || (weight <= 0 && !eyePoint)) return;
  const world = fk(rig, pose);
  const faceLocal = qrot(qconj(rig.bones[h].restRot), rig.forward);
  const chain = [...R.neck, h].filter(i => i >= 0), share = chain.map((_, k) => (k === chain.length - 1 ? 0.45 : 0.55 / (chain.length - 1)));
  const eyeMid = () => (R.eye.L >= 0 && R.eye.R >= 0 ? scale(add(world.pos[R.eye.L], world.pos[R.eye.R]), 0.5) : world.pos[h]);
  if (weight > 0) for (let p = 0; p < passes; p++) chain.forEach((i, k) => {
    const face = qrot(world.rot[h], faceLocal), want = normalize(sub(point, eyeMid()));
    const full = qbetween(face, want), a = 2 * Math.acos(clamp(full[3], -1, 1));
    if (a < 1e-5) return;
    const axis = normalize([full[0], full[1], full[2]]);
    const part = qaxis(axis, a * (p === 0 ? share[k] : 0.5) * weight);
    setWorldRot(rig, pose, world, i, qnorm(qmul(part, world.rot[i])));
    pose.d[i] = limitJoint(rig, i, pose.d[i]); refresh(rig, pose, world, i);
  });
  if (eyes) for (const s of ['L', 'R']) {
    const e = R.eye[s]; if (e < 0) continue;
    const Fe = parentFrame(rig, world, pose, e);
    // the eye's gaze is its bone's +Y; the rotation that takes the rest gaze to the point, in the eye's rest frame (the
    // eyes may lead the head: eyePoint)
    const restGaze = qrot(Fe, [0, 1, 0]), want = normalize(sub(eyePoint ?? point, world.pos[e]));
    const q = qnorm(qmul(qconj(Fe), qmul(qbetween(restGaze, want), Fe)));
    pose.d[e] = limitJoint(rig, e, q);
    refresh(rig, pose, world, e);
  }
}

// damped least squares on a few parameters: minimise |r(x)|^2 within [lo, hi]
export function solveDLS(x0, residuals, { iters = 12, lambda = 1e-3, lo = null, hi = null, step = 1e-4 } = {}) {
  let x = x0.slice(), r = residuals(x), n = x.length;
  const clampX = v => v.map((a, i) => clamp(a, lo ? lo[i] : -Infinity, hi ? hi[i] : Infinity));
  for (let it = 0; it < iters; it++) {
    const m = r.length, Jm = Array.from({ length: m }, () => new Float64Array(n));
    for (let j = 0; j < n; j++) { const xp = x.slice(); xp[j] += step; const rp = residuals(xp); for (let k = 0; k < m; k++) Jm[k][j] = (rp[k] - r[k]) / step; }
    // (J^T J + lambda I) dx = -J^T r
    const A = Array.from({ length: n }, () => new Float64Array(n)), g = new Float64Array(n);
    for (let a = 0; a < n; a++) { for (let b = 0; b < n; b++) { let s = 0; for (let k = 0; k < m; k++) s += Jm[k][a] * Jm[k][b]; A[a][b] = s + (a === b ? lambda : 0); } let s = 0; for (let k = 0; k < m; k++) s += Jm[k][a] * r[k]; g[a] = -s; }
    // (a variable the step would take past its bound is held at the bound and the step solved again for the rest:
    // clamping the whole step afterwards leaves it no longer downhill, every step is refused and the solve stalls)
    const dx = boundedStep(A, g, x, lo, hi);
    const xn = clampX(x.map((v, i) => v + dx[i])), rn = residuals(xn);
    const e0 = r.reduce((s, v) => s + v * v, 0), e1 = rn.reduce((s, v) => s + v * v, 0);
    if (e1 < e0) { x = xn; r = rn; lambda *= 0.5; } else lambda *= 4;
    if (e1 < 1e-10) break;
  }
  return x;
}
function boundedStep(A, g, x, lo, hi) {
  const n = g.length, held = new Map();
  for (let pass = 0; pass <= n; pass++) {
    const free = [...Array(n).keys()].filter(i => !held.has(i));
    const Af = free.map(a => free.map(b => A[a][b])), gf = free.map(a => { let s = g[a]; for (const [i, d] of held) s -= A[a][i] * d; return s; });
    const df = free.length ? gauss(Af, gf) : [], dx = new Array(n).fill(0);
    free.forEach((a, k) => { dx[a] = df[k]; }); for (const [i, d] of held) dx[i] = d;
    let more = false;
    for (const i of free) {
      if (hi && x[i] + dx[i] > hi[i]) { held.set(i, hi[i] - x[i]); more = true; } else if (lo && x[i] + dx[i] < lo[i]) { held.set(i, lo[i] - x[i]); more = true; }
    }
    if (!more) return dx;
  }
  return g.map(() => 0);
}
function gauss(A, b) {
  const n = b.length, M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c] || 1e-12;
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / d; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((row, i) => row[n] / (row[i] || 1e-12));
}
