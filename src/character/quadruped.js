// A four-legged animal's motion, as a function of time: gaits with planted feet, sitting, lying down and getting up the
// way the animal does, and the life in it while it stays put (breathing, panting, looking about, the ears, the tail, the
// eyes blinking and shut, the small movements of a dozing animal). Plain JavaScript, browser-safe. Every pose is a
// function of the time and a seed, worked out from a plan made once, so a page can show any moment, in any order.
//
//   const Q = createQuadruped(rig, spec)     (spec: the animal's roles, measures, gaits, postures and habits; see
//                                             daedala/character/dog's DOG_MOTION for a dog's)
//   const plan = Q.plan(activities, { ground: (x, z) => y, seed, start })
//   const r = Q.pose(plan, t, { attention: t => [{ point: [x, y, z], weight }], events: [{ t, point, strength }] })
//   r = { pose (for the rig), feet: [{ leg, point, planted }], state: { kind, posture, mood, moving }, face: { lids:
//     { L, R } (0 open .. 1 shut), jaw, tongue, lick }, breath (m the chest rises now), anchor (a world point near it) }
//
// Activities (in time order): { t, kind: 'sit' | 'stand' | 'lie', at: [x, z], facing: [x, z], mood } (sit: its forepaws
// either side of `at`; lie: its chest over `at`; mood: 'eager' | 'begging' | 'content' | 'sleepy'), { t, kind: 'visit',
// to: [x, y, z] (where its muzzle meets something held out), arrive, leave (times), back: true, gait }, { t, kind: 'go',
// to: [x, z], gait, speed }. A lie may circle first (circle: turns) and doze (doze: true). Between activities the animal
// gets up, turns and goes, and settles again, by its own transitions: getting up from a sit hind end first, from lying
// front first; lying down front first (the elbows to the ground, then the hindquarters, rolled onto a hip), the head held
// up a while and then laid on the forepaws.
//
// Gaits (spec.gaits): each leg's phase in the cycle and its share of the cycle on the ground (duty), the stride's rate
// by speed (strides per second); the cycle advances with the distance covered (and on to land the last steps as it
// stops), each foot planted where it lands (under its hip at mid-stance) and fixed until it lifts, swinging in an arc
// to the next. A walk is a lateral sequence (hind, fore of the same side, then the other side), a trot diagonal pairs.
//   footfalls(plan, leg) lists a move's steps (times, places) for checks.
// Habits (spec.habits): breaths per minute awake, asleep and panting; how often it blinks; panting in bouts; licking its
// lips; tilting its head; perking its ears at what it hears; its tail's sweep by mood; shifting its weight and lifting a
// forepaw; a dozing animal's twitches, ear flicks, tail thumps and sighs.
import { add, sub, scale, dot, cross, normalize, length, lerp, clamp, smooth, qmul, qconj, qnorm, qrot, qaxis, qbasis, reject, dist } from './math.js';
import { restPose, fk } from './rig.js';
import { solveTwoBone } from '../solvers/gait.js';

const mixf = (a, b, t) => a + (b - a) * t;
const sstep = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const wrap = a => a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI;
const hashf = (a, b = 0) => { const x = Math.sin(a * 127.1 + b * 311.7 + 17.3) * 43758.5453; return x - Math.floor(x); };
const noise1 = (t, s) => { const i = Math.floor(t), f = t - i, u = f * f * (3 - 2 * f); return (hashf(i, s) * (1 - u) + hashf(i + 1, s) * u) * 2 - 1; };
const yawOf = v => Math.atan2(v[0], v[v.length === 2 ? 1 : 2]);
const fwdOf = yaw => [Math.sin(yaw), 0, Math.cos(yaw)];
export const LEGS = ['LF', 'RF', 'LH', 'RH'];

// a frame from Y along `y` and X toward `x`
export const frameXY = (x, y) => { const Y = normalize(y); let X = reject(x, Y); if (length(X) < 1e-6) X = reject([0, 0, 1], Y); X = normalize(X); return qbasis(X, Y, cross(X, Y)); };
// a pose from each bone's world rotation (bones parents first) and the root's place
export function poseFromFrames(rig, rot, rootPos) {
  const pose = restPose(rig), B = rig.bones;
  pose.root.pos = rootPos.slice();
  for (let i = 0; i < B.length; i++) {
    const b = B[i], R = rot[i];
    pose.d[i] = b.parent < 0 ? qnorm(qmul(qconj(b.restRot), R)) : qnorm(qmul(qconj(qmul(rot[b.parent], b.restLocalRot)), R));
  }
  return pose;
}

// ---- events in time, seeded: a schedule of moments (each with its own random numbers) at a mean rate, any of which can
// be read at any time without the ones before it
function schedule(seed, rate, t0, t1) {
  const out = [], rnd = mulberry(seed);
  let t = t0;
  while (t < t1) { t += -Math.log(1 - rnd() * 0.999) / Math.max(1e-6, rate); if (t < t1) out.push({ t, r: rnd(), r2: rnd(), r3: rnd() }); }
  return out;
}
function mulberry(seed) {
  let a = (seed >>> 0) || 1;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let x = a; x = Math.imul(x ^ (x >>> 15), x | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
}
// the last event of a list at or before t (binary search), and the one after
function around(list, t) {
  let lo = 0, hi = list.length - 1, k = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (list[m].t <= t) { k = m; lo = m + 1; } else hi = m - 1; }
  return { prev: k >= 0 ? list[k] : null, next: list[k + 1] ?? null };
}
// a bump over [0, d]: up in `a`, held, down in `b` (0..1)
const bump = (x, d, a, b) => (x < 0 || x > d ? 0 : Math.min(sstep(0, a, x), 1 - sstep(d - b, d, x)));

// ---- paths: a smooth curve from a place and heading to another, sampled by arc length
function hermitePath(p0, d0, p1, d1, k = 1) {
  const L = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), m = Math.max(0.15, L * k);
  const P = [];
  for (let i = 0; i <= 64; i++) {
    const u = i / 64, h00 = 2 * u ** 3 - 3 * u * u + 1, h10 = u ** 3 - 2 * u * u + u, h01 = -2 * u ** 3 + 3 * u * u, h11 = u ** 3 - u * u;
    P.push([h00 * p0[0] + h10 * m * d0[0] + h01 * p1[0] + h11 * m * d1[0], h00 * p0[1] + h10 * m * d0[1] + h01 * p1[1] + h11 * m * d1[1]]);
  }
  return polyPath(P);
}
function circlePath(c, r, a0, turns, dir) {
  const P = [], n = Math.max(16, Math.round(48 * turns));
  for (let i = 0; i <= n; i++) { const a = a0 + dir * turns * 2 * Math.PI * i / n; P.push([c[0] + r * Math.sin(a), c[1] + r * Math.cos(a)]); }
  return polyPath(P);
}
// a route from a place and heading to another: the shortest that never turns tighter than radius r (Dubins: an arc, a
// straight or a third arc, and an arc), sampled every few centimetres. Headings: the direction (sin h, cos h) in x, z, so
// a turn to the left is h increasing.
const mod2pi = a => { const t = a % (2 * Math.PI); return t < 0 ? t + 2 * Math.PI : t; };
export function dubins(p0, h0, p1, h1, r) {
  // (in the plane X = z, Y = x, where the heading is the usual angle and left is anticlockwise)
  const X0 = p0[1], Y0 = p0[0], X1 = p1[1], Y1 = p1[0];
  const dx = X1 - X0, dy = Y1 - Y0, d = Math.hypot(dx, dy) / r, th = mod2pi(Math.atan2(dy, dx));
  const al = mod2pi(h0 - th), be = mod2pi(h1 - th), sa = Math.sin(al), sb = Math.sin(be), ca = Math.cos(al), cb = Math.cos(be), cab = Math.cos(al - be);
  const words = [];
  { const tmp = 2 + d * d - 2 * cab + 2 * d * (sa - sb); if (tmp >= 0) { const p = Math.sqrt(tmp), at = Math.atan2(cb - ca, d + sa - sb); words.push(['LSL', mod2pi(-al + at), p, mod2pi(be - at)]); } }
  { const tmp = 2 + d * d - 2 * cab + 2 * d * (sb - sa); if (tmp >= 0) { const p = Math.sqrt(tmp), at = Math.atan2(ca - cb, d - sa + sb); words.push(['RSR', mod2pi(al - at), p, mod2pi(-be + at)]); } }
  { const tmp = -2 + d * d + 2 * cab + 2 * d * (sa + sb); if (tmp >= 0) { const p = Math.sqrt(tmp), t2 = Math.atan2(-ca - cb, d + sa + sb) - Math.atan2(-2, p); words.push(['LSR', mod2pi(-al + t2), p, mod2pi(-be + t2)]); } }
  { const tmp = -2 + d * d + 2 * cab - 2 * d * (sa + sb); if (tmp >= 0) { const p = Math.sqrt(tmp), t2 = Math.atan2(ca + cb, d - sa - sb) - Math.atan2(2, p); words.push(['RSL', mod2pi(al - t2), p, mod2pi(be - t2)]); } }
  { const tmp = (6 - d * d + 2 * cab + 2 * d * (sa - sb)) / 8; if (Math.abs(tmp) <= 1) { const p = mod2pi(2 * Math.PI - Math.acos(tmp)), t = mod2pi(al - Math.atan2(ca - cb, d - sa + sb) + p / 2); words.push(['RLR', t, p, mod2pi(al - be - t + p)]); } }
  { const tmp = (6 - d * d + 2 * cab + 2 * d * (sb - sa)) / 8; if (Math.abs(tmp) <= 1) { const p = mod2pi(2 * Math.PI - Math.acos(tmp)), t = mod2pi(-al - Math.atan2(ca - cb, d + sa - sb) + p / 2); words.push(['LRL', t, p, mod2pi(be - al - t + p)]); } }
  if (!words.length) return [p0.slice(), p1.slice()];
  words.sort((a, b) => (a[1] + a[2] + a[3]) - (b[1] + b[2] + b[3]));
  const [w, t, p, q] = words[0], pts = [[X0, Y0]];
  let x = X0, y = Y0, h = h0;
  const seg = (kind, L) => {
    const n = Math.max(1, Math.ceil(L * r / 0.02)), dl = L / n;
    for (let i = 0; i < n; i++) {
      if (kind === 'S') { x += Math.cos(h) * dl * r; y += Math.sin(h) * dl * r; }
      else { const sg = kind === 'L' ? 1 : -1, nh = h + sg * dl; x += r * sg * (Math.sin(nh) - Math.sin(h)); y += r * sg * (-Math.cos(nh) + Math.cos(h)); h = nh; }
      pts.push([x, y]);
    }
  };
  seg(w[0], t); seg(w[1], p); seg(w[2], q);
  return pts.map(([X, Y]) => [Y, X]);
}
function routePath(p0, yaw0, p1, yaw1, r = 0.26) { return polyPath(dubins(p0, yaw0, p1, yaw1, r)); }
function polyPath(P) {
  const s = [0];
  for (let i = 1; i < P.length; i++) s.push(s[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
  const total = s[s.length - 1];
  const at = d => {
    d = clamp(d, 0, total);
    let lo = 0, hi = s.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s[m] <= d) lo = m; else hi = m; }
    const u = (d - s[lo]) / Math.max(1e-9, s[hi] - s[lo]), a = P[lo], b = P[hi];
    return { p: [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u], heading: Math.atan2(b[0] - a[0], b[1] - a[1]) };
  };
  // the heading smoothed over a short stretch (so the body turns, not snaps, at the samples)
  const headingAt = d => { const a = at(d - 0.06), b = at(d + 0.06); return Math.atan2(b.p[0] - a.p[0], b.p[1] - a.p[1]); };
  return { total, at, headingAt, points: P };
}

// ---- the animal
export function createQuadruped(rig, spec) {
  const B = rig.bones, bi = n => { const i = rig.index.get(n); if (i === undefined) throw new Error(`quadruped: no bone '${n}'`); return i; };
  const R = spec.roles;
  const roles = {
    trunk: R.trunk.map(bi), neck: R.neck.map(bi), head: bi(R.head), jaw: R.jaw ? bi(R.jaw) : -1, tongue: (R.tongue ?? []).map(bi), tail: (R.tail ?? []).map(bi),
    ears: Object.fromEntries(['L', 'R'].map(s => [s, (R.ears?.[s] ?? []).map(bi)])), eyes: Object.fromEntries(['L', 'R'].map(s => [s, R.eyes?.[s] ? bi(R.eyes[s]) : -1])),
    lids: { upper: Object.fromEntries(['L', 'R'].map(s => [s, R.lids?.upper?.[s] ? bi(R.lids.upper[s]) : -1])), lower: Object.fromEntries(['L', 'R'].map(s => [s, R.lids?.lower?.[s] ? bi(R.lids.lower[s]) : -1])) },
    legs: Object.fromEntries(LEGS.map(k => [k, R.legs[k].map(bi)])),
  };
  // the rest: every bone's world frame, standing, facing +Z
  const W0 = fk(rig, restPose(rig));
  const restDir = B.map((b, i) => qrot(W0.rot[i], [0, 1, 0])), restX = B.map((b, i) => qrot(W0.rot[i], [1, 0, 0]));
  const len = B.map(b => b.length);
  const isFore = k => k[1] === 'F', sideOf = k => (k[0] === 'L' ? 1 : -1);
  // the legs' measures: the chain (fore: shoulder blade, upper arm, forearm, pastern, paw; hind: thigh, shin, metatarsus,
  // paw), the foot joint's height standing, where each foot stands under the body at rest (relative to the chest's joint)
  const chest = roles.trunk[roles.trunk.length - 1], pelvis = roles.trunk[0];
  const legInfo = Object.fromEntries(LEGS.map(k => {
    const ch = roles.legs[k], foot = ch[ch.length - 1], upper = isFore(k) ? ch.slice(1, 4) : ch.slice(0, 3);
    return [k, { chain: ch, foot, lens: upper.map(i => len[i]), toe: len[foot], footY: W0.pos[foot][1], rest: sub(W0.pos[foot], W0.pos[chest]) }];
  }));
  // the signs that turn a local bone the way we want, measured on the rest (so any rig built facing +Z works)
  const signDown = i => { if (i < 0) return 1; const q = qmul(W0.rot[i], qaxis([1, 0, 0], 0.1)); return qrot(q, [0, 1, 0])[1] < restDir[i][1] ? 1 : -1; };
  const sign = {
    jaw: signDown(roles.jaw),
    lidUp: { L: signDown(roles.lids.upper.L), R: signDown(roles.lids.upper.R) }, lidLow: { L: -signDown(roles.lids.lower.L), R: -signDown(roles.lids.lower.R) },
    earFwd: Object.fromEntries(['L', 'R'].map(s => { const i = roles.ears[s][0]; if (i === undefined) return [s, 1]; const q = qmul(W0.rot[i], qaxis([1, 0, 0], 0.1)); return [s, qrot(q, [0, 1, 0])[2] > restDir[i][2] ? 1 : -1]; })),
  };
  const P = spec.postures, G = spec.gaits, H = spec.habits ?? {};

  // ---- a posture: the trunk's place and bend, and where the feet go (in the body's frame: origin the ground under the
  // pelvis' joint, +Z forward, +X left), worked out by forward kinematics from the trunk's pitches
  function trunkFrames(post, rootPos, yaw, roll = 0, bend = 0, extra = null) {
    const qy = qaxis([0, 1, 0], yaw), left = qrot(qy, [1, 0, 0]);
    const rot = [], pos = [rootPos];
    roles.trunk.forEach((b, k) => {
      const pitch = (post.pitch[k] ?? 0) + (extra?.pitch?.[k] ?? 0), yawk = bend * (k + 1) / roles.trunk.length + (extra?.yaw?.[k] ?? 0);
      const qb = qmul(qy, qmul(qaxis([0, 1, 0], yawk), qmul(qaxis([1, 0, 0], -pitch), qaxis([0, 0, 1], roll * (1 - k / roles.trunk.length)))));
      const y = qrot(qb, restDir[b]), x = qrot(qb, restX[b]);
      rot.push(frameXY(x, y));
      if (k < roles.trunk.length - 1) pos.push(add(pos[k], scale(normalize(y), len[b])));
    });
    return { rot, pos, left };
  }
  // where a child bone's head sits, given its parent's world frame and position
  const childPos = (i, parentPos, parentRot) => add(parentPos, qrot(parentRot, B[i].restLocalPos));
  // the canonical places of the feet for a posture, standing at `place` (pelvis ground point) facing `yaw`
  function postureFeet(post, place, yaw, ground) {
    const qy = qaxis([0, 1, 0], yaw), out = {};
    const rp = [place[0], ground(place[0], place[1]) + post.height, place[1]];
    const T = trunkFrames(post, rp, yaw), cP = T.pos[T.pos.length - 1], cR = T.rot[T.rot.length - 1];
    for (const k of LEGS) {
      const L = legInfo[k], f0 = post.feet[isFore(k) ? 'fore' : 'hind'], f = { ...f0, ...(f0[k[0]] ?? {}) };
      let fx, fz;
      if (f.rest) {
        // where it stands at rest, relative to its pelvis
        const r = qrot(qy, sub(W0.pos[L.foot], W0.pos[pelvis]));
        fx = rp[0] + r[0]; fz = rp[2] + r[2];
      } else {
        // under the leg's root (the shoulder joint or the hip), offset as the posture says
        let top;
        if (isFore(k)) { const sp = childPos(L.chain[0], cP, cR), sr = qmul(cR, B[L.chain[0]].restLocalRot); top = childPos(L.chain[1], sp, sr); }
        else top = childPos(L.chain[0], T.pos[0], T.rot[0]);
        const off = qrot(qy, [sideOf(k) * (f.x ?? Math.abs(L.rest[0])), 0, f.z ?? 0]);
        fx = top[0] + off[0]; fz = top[2] + off[2];
      }
      out[k] = [fx, ground(fx, fz) + (f.y ?? L.footY), fz];
    }
    return out;
  }

  // ---- the gait over a move: the cycle against time (driven by the distance), each leg's steps
  function makeMove(path, gaitName, speed, t0, startFeet, startYaw, endPost, ground, place0) {
    const g = G[gaitName], total = path.total;
    const accel = g.accel ?? 2.2, v = speed, alat = g.turnAccel ?? 3.5;
    // the speed along the path: up to v, slower round tight turns (a sideways acceleration at most alat), down to nothing
    // at the end; then the time at each distance, and the distance at each time
    const N = Math.max(8, Math.ceil(total / 0.01)), ds = total / N, vs = new Float64Array(N + 1), ts = new Float64Array(N + 1);
    for (let i = 0; i <= N; i++) {
      const h0 = path.headingAt(i * ds - 0.05), h1 = path.headingAt(i * ds + 0.05), curv = Math.abs(wrap(h1 - h0)) / 0.1;
      vs[i] = Math.min(v, curv > 1e-3 ? Math.sqrt(alat / curv) : v, curv > 1e-3 ? (g.turnRate ?? 1.3) / curv : v);
    }
    vs[0] = 0; vs[N] = 0;
    for (let i = 1; i <= N; i++) vs[i] = Math.min(vs[i], Math.sqrt(vs[i - 1] ** 2 + 2 * accel * ds));
    for (let i = N - 1; i >= 0; i--) vs[i] = Math.min(vs[i], Math.sqrt(vs[i + 1] ** 2 + 2 * accel * ds));
    for (let i = 1; i <= N; i++) ts[i] = ts[i - 1] + ds / Math.max(0.03, (vs[i] + vs[i - 1]) / 2);
    const tMove = ts[N];
    const sAt = tt => {
      if (tt <= 0) return 0; if (tt >= tMove) return total;
      let lo = 0, hi = N; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (ts[m] <= tt) lo = m; else hi = m; }
      return (lo + (tt - ts[lo]) / Math.max(1e-9, ts[hi] - ts[lo])) * ds;
    };
    // the cycle: strides per second by speed, never slower than the gait's least rate (so the last steps land)
    const dt = 1 / 120, n = Math.ceil((tMove + 2.5) / dt) + 1, C = new Float64Array(n), S = new Float64Array(n);
    let c = 0;
    for (let i = 0; i < n; i++) {
      const tt = i * dt, s1 = sAt(tt), s0 = sAt(tt - dt), vel = (s1 - s0) / dt;
      // (turning, it steps more often: a stride for so many radians of turn)
      const om = Math.abs(wrap(path.headingAt(s1 + 0.05) - path.headingAt(s1 - 0.05))) / 0.1 * vel;
      if (i > 0) c += dt * Math.max(vel > 0.02 ? g.freq(vel) : 0, om * (g.turnSteps ?? 1.1), (g.minRate ?? 1.2) * (tt < tMove ? sstep(0, 0.25, tt) : 1));
      C[i] = c; S[i] = s1;
    }
    const cAt = tt => { const x = clamp(tt / dt, 0, n - 1), i = Math.floor(x), f = x - i; return i >= n - 1 ? C[n - 1] + (tt - (n - 1) * dt) * (g.minRate ?? 1.2) : C[i] + (C[i + 1] - C[i]) * f; };
    const tOfC = cv => { let lo = 0, hi = n - 1; if (cv <= C[0]) return 0; if (cv >= C[n - 1]) return (n - 1) * dt + (cv - C[n - 1]) / (g.minRate ?? 1.2); while (hi - lo > 1) { const m = (lo + hi) >> 1; if (C[m] <= cv) lo = m; else hi = m; } return (lo + (cv - C[lo]) / Math.max(1e-12, C[hi] - C[lo])) * dt; };
    // where the body is at a distance along the path (its pelvis' ground point and heading), and the feet's places there
    const yawAt = s => (s <= 0 ? startYaw : path.headingAt(s));
    const bodyAt = s => { const a = path.at(s); return { place: a.p, yaw: yawAt(s) }; };
    const stand = P.stand;
    const canon = (k, s) => { const b = bodyAt(s); return postureFeet(stand, b.place, b.yaw, ground)[k]; };
    const endFeet = (() => { const b = bodyAt(total); return postureFeet(endPost ?? stand, b.place, b.yaw, ground); })();
    // each leg's steps: touch down at cycle k + phase, lift at + duty; planted at the place under the hip at mid-stance
    const legs = {};
    for (const k of LEGS) {
      const ph = g.offsets[k], duty = g.duty(v), steps = [];
      // the first stance: where the foot is now; it lifts when its phase leaves the stance (at once if it is in its swing)
      const x0 = ((0 - ph) % 1 + 1) % 1, cUp0 = x0 < duty ? Math.min(duty - x0, g.firstLift ?? 0.35) : 0.001;
      steps.push({ cDown: -1e9, cUp: cUp0, at: startFeet[k] });
      for (let m = Math.ceil(cUp0 - ph + 1e-9); m < 400; m++) {
        const cDown = m + ph;
        if (cDown <= cUp0 + 0.05) continue;
        const cUp = cDown + duty;
        const tMid = tOfC(cDown + duty / 2), sMid = sAt(tMid);
        let at = sMid >= total - 1e-4 ? endFeet[k] : canon(k, Math.min(total, sMid));
        // (a step shorter than a few centimetres is not taken)
        const prev = steps[steps.length - 1].at;
        if (Math.hypot(at[0] - prev[0], at[2] - prev[2]) < (g.minStep ?? 0.03)) at = prev;
        steps.push({ cDown, cUp, at, tDown: tOfC(cDown) });
        if (tOfC(cDown) > tMove && Math.hypot(at[0] - endFeet[k][0], at[2] - endFeet[k][2]) < 0.01) break;
        if (tOfC(cDown) > tMove + 2.4) break;
      }
      // the last step goes to the end place if it is not there yet
      const last = steps[steps.length - 1];
      if (Math.hypot(last.at[0] - endFeet[k][0], last.at[2] - endFeet[k][2]) > 0.01) { const cDown = last.cUp + (1 - duty); steps.push({ cDown, cUp: cDown + duty, at: endFeet[k], tDown: tOfC(cDown) }); }
      legs[k] = { steps, duty };
    }
    // the time when every foot is down at its end place
    let tEnd = tMove;
    for (const k of LEGS) { const st = legs[k].steps; tEnd = Math.max(tEnd, tOfC(st[st.length - 1].cDown) + 0.05); }
    // (where the feet really end: the last place each was set down)
    const finalFeet = Object.fromEntries(LEGS.map(k => [k, legs[k].steps[legs[k].steps.length - 1].at]));
    return { kind: 'move', gait: gaitName, path, t0, t1: t0 + tEnd, tMove, sAt, cAt, tOfC, legs, bodyAt, speed: v, total, endFeet: finalFeet };
  }
  // a leg's foot during a move at cycle value c: planted (and where) or swinging (from, to, how far)
  function footInMove(M, k, c) {
    const st = M.legs[k].steps;
    let lo = 0, hi = st.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (st[m].cDown <= c) lo = m; else hi = m; }
    if (c < st[0].cUp || (st[lo].cDown <= c && c < st[lo].cUp)) { const s0 = c < st[0].cUp ? st[0] : st[lo]; return { planted: true, at: s0.at }; }
    // after the last step's lift (it never lifts: the last step stays)
    const cur = st[lo], nxt = st[lo + 1];
    if (!nxt || c >= cur.cUp && lo === st.length - 1) return { planted: true, at: cur.at };
    if (c < cur.cUp) return { planted: true, at: cur.at };
    const u = (c - cur.cUp) / Math.max(1e-6, nxt.cDown - cur.cUp);
    if (cur.at === nxt.at) return { planted: true, at: cur.at };
    return { planted: false, from: cur.at, to: nxt.at, u: clamp(u, 0, 1) };
  }

  // ---- the plan: activities expanded into segments, each knowing where it starts (the feet, the place, the heading)
  function plan(activities, { ground = () => 0, seed = 1, start = -1e6 } = {}) {
    const segs = [], acts = activities.slice().sort((a, b) => a.t - b.t);
    let state = null;   // { posture, place (pelvis xz), yaw, feet, mood }
    const placeFor = (post, at, facing, ref) => {
      // the pelvis' place such that the posture's reference point (forepaws for a sit or stand, the chest for a lie) is at `at`
      const yaw = typeof facing === 'number' ? facing : yawOf(facing);
      const probe = postureFeet(post, [0, 0], yaw, () => 0);
      const T = trunkFrames(post, [0, post.height, 0], yaw);
      const refPt = ref === 'chest' ? T.pos[T.pos.length - 1] : [(probe.LF[0] + probe.RF[0]) / 2, 0, (probe.LF[2] + probe.RF[2]) / 2];
      return { place: [at[0] - refPt[0], at[1] - refPt[2]], yaw };
    };
    const hold = (t0, posture, place, yaw, feet, mood, extra = {}) => { segs.push({ kind: 'hold', t0, t1: Infinity, posture, place, yaw, feet, mood, ...extra }); };
    const trans = (t0, from, to, place, yaw, feetFrom, mood, dur) => {
      // what stays where it is: the forepaws (getting up from a sit, sitting down) or the hindquarters (lying down, up)
      let placeTo = place;
      if ((spec.anchors?.[`${from}-${to}`] ?? 'pelvis') === 'paws') {
        const mid = [(feetFrom.LF[0] + feetFrom.RF[0]) / 2, (feetFrom.LF[2] + feetFrom.RF[2]) / 2];
        placeTo = placeFor(P[to], mid, yaw, 'paws').place;
      }
      const feetTo = postureFeet(P[to], placeTo, yaw, ground);
      // (anchored forepaws stay exactly where they were)
      if ((spec.anchors?.[`${from}-${to}`] ?? 'pelvis') === 'paws') { feetTo.LF = feetFrom.LF; feetTo.RF = feetFrom.RF; }
      const s = { kind: 'trans', t0, t1: t0 + dur, from, to, place, placeTo, yaw, feetFrom, feetTo, mood };
      segs.push(s); state = state && { ...state, place: placeTo }; return s;
    };
    const close = t => { const last = segs[segs.length - 1]; if (last && last.t1 > t) last.t1 = t; };
    for (const a of acts) {
      if (!state) {
        const post = a.kind === 'lie' ? 'lie' : a.kind === 'stand' ? 'stand' : 'sit';
        const { place, yaw } = placeFor(P[post], a.at, a.facing, post === 'lie' ? 'chest' : 'paws');
        const feet = postureFeet(P[post], place, yaw, ground);
        state = { posture: post, place, yaw, feet, mood: a.mood ?? 'content' };
        hold(start, post, place, yaw, feet, state.mood, { doze: a.doze });
        continue;
      }
      if (a.kind === 'sit' && state.posture === 'sit' && !a.at) { close(a.t); hold(a.t, 'sit', state.place, state.yaw, state.feet, a.mood ?? state.mood); state.mood = a.mood ?? state.mood; continue; }
      if ((a.kind === 'sit' || a.kind === 'stand') && !a.at) {
        close(a.t);
        if (state.posture !== a.kind) {
          const tr = trans(a.t, state.posture, a.kind, state.place, state.yaw, state.feet, a.mood ?? state.mood, spec.transitions[`${state.posture}-${a.kind}`] ?? 1);
          state = { ...state, posture: a.kind, feet: tr.feetTo, place: tr.placeTo };
          hold(tr.t1, a.kind, state.place, state.yaw, state.feet, a.mood ?? state.mood);
        } else hold(a.t, a.kind, state.place, state.yaw, state.feet, a.mood ?? state.mood);
        state.mood = a.mood ?? state.mood;
        continue;
      }
      if (a.kind === 'visit' || a.kind === 'go' || a.kind === 'lie' || a.kind === 'sit' || a.kind === 'stand') {
        // get up first
        let t = a.t;
        close(t);
        const wasPosture = state.posture, wasPlace = state.place.slice(), wasYaw = state.yaw;
        if (state.posture !== 'stand') {
          const tr = trans(t, state.posture, 'stand', state.place, state.yaw, state.feet, state.mood, spec.transitions[`${state.posture}-stand`] ?? 1);
          state = { ...state, posture: 'stand', feet: tr.feetTo, place: tr.placeTo }; t = tr.t1;
        }
        const gaitName = a.gait ?? (a.kind === 'visit' ? 'trot' : 'walk'), g = G[gaitName], speed = a.speed ?? g.speed;
        const go = (target, endYaw, tStart, endPost = null, curl = 1) => {
          const path = routePath(state.place, state.yaw, target, endYaw, spec.turnRadius ?? 0.26);
          const M = makeMove(path, gaitName, speed, tStart, state.feet, state.yaw, endPost, ground);
          segs.push({ ...M, mood: state.mood });
          state = { ...state, place: target, yaw: endYaw, feet: M.endFeet };
          return M;
        };
        if (a.kind === 'visit') {
          // to where its muzzle meets the point when it arrives, facing it; it waits, takes it, and goes back
          const from = { place: wasPlace, yaw: wasYaw, posture: wasPosture, mood: state.mood };
          const dir = normalize([a.to[0] - state.place[0], 0, a.to[2] - state.place[1]]), yawTo = yawOf(dir);
          const reach = spec.reach ?? 0.62;   // pelvis ground point to the muzzle, standing, head held forward and low
          const target = [a.to[0] - dir[0] * reach, a.to[2] - dir[2] * reach];
          // leave so as to arrive on time (trial: the move's own length)
          const trial = makeMove(routePath(state.place, state.yaw, target, yawTo, spec.turnRadius ?? 0.26), gaitName, speed, 0, state.feet, state.yaw, null, ground);
          const tGo = Math.max(t, (a.arrive ?? t + trial.tMove) - trial.tMove);
          if (tGo > t) { hold(t, 'stand', state.place, state.yaw, state.feet, state.mood, { alert: true }); close(tGo); }
          const M1 = go(target, yawTo, tGo);
          const tLeave = Math.max(M1.t1, a.leave ?? M1.t1 + 2);
          hold(M1.t1, 'stand', state.place, state.yaw, state.feet, 'begging', { take: { point: a.to, t: a.arrive ?? M1.t1, until: tLeave } });
          close(tLeave);
          if (a.back !== false) {
            // back to where it was, arriving facing the way it faced, and settle as it was
            // (standing where it will sit again: its forepaws where they were)
            const back = from.posture === 'sit' ? placeFor(P.stand, (() => { const f = postureFeet(P[from.posture], from.place, from.yaw, ground); return [(f.LF[0] + f.RF[0]) / 2, (f.LF[2] + f.RF[2]) / 2]; })(), from.yaw, 'paws').place : from.place, endYaw = from.yaw;
            const M2 = go(back, endYaw, tLeave, null, 1.6);
            if (from.posture !== 'stand') {
              const tr = trans(M2.t1, 'stand', from.posture, state.place, state.yaw, state.feet, 'content', spec.transitions[`stand-${from.posture}`] ?? 1);
              state = { ...state, posture: from.posture, feet: tr.feetTo, place: tr.placeTo };
              hold(tr.t1, from.posture, state.place, state.yaw, state.feet, 'content');
            } else hold(M2.t1, 'stand', state.place, state.yaw, state.feet, 'content');
          } else hold(M1.t1 + 0.01, 'stand', state.place, state.yaw, state.feet, state.mood);
          continue;
        }
        const post = a.kind === 'go' ? 'stand' : a.kind;
        const facing = a.facing ?? [Math.sin(state.yaw), Math.cos(state.yaw)];
        const { place, yaw } = placeFor(P[post], a.at ?? a.to, facing, post === 'lie' ? 'chest' : 'paws');
        if (a.circle) {
          // over to the spot, round on it (a turn or more, as a dog settles), and into the place it will lie, facing its way:
          // one walk along the whole of it
          const r = spec.circleRadius ?? 0.28, turns = a.circle, dirn = a.circleDir ?? 1;
          const c = place, a0 = wrap(yaw + Math.PI);
          const onCircle = [c[0] + r * Math.sin(a0), c[1] + r * Math.cos(a0)], hC = a0 + dirn * Math.PI / 2;
          const toCircle = routePath(state.place, state.yaw, onCircle, hC, spec.turnRadius ?? 0.26).points;
          const circ = circlePath(c, r, a0, turns, dirn).points;
          const endC = circ[circ.length - 1];
          const into = routePath(endC, hC + dirn * turns * 2 * Math.PI, place, yaw, spec.turnRadius ?? 0.26).points;
          const full = polyPath([...toCircle, ...circ.slice(1), ...into.slice(1)]);
          const M = makeMove(full, 'walk', (a.speed ?? G.walk.speed) * 0.8, t, state.feet, state.yaw, null, ground);
          segs.push({ ...M, mood: state.mood });
          state = { ...state, place: full.at(full.total).p, yaw: full.headingAt(full.total - 0.01), feet: M.endFeet };
        } else go(place, yaw, t);
        const tA = segs[segs.length - 1].t1;
        if (post !== 'stand') {
          const tr = trans(tA, 'stand', post, state.place, state.yaw, state.feet, a.mood ?? state.mood, spec.transitions[`stand-${post}`] ?? 1.2);
          state = { ...state, posture: post, feet: tr.feetTo, place: tr.placeTo, mood: a.mood ?? state.mood };
          hold(tr.t1, post, state.place, state.yaw, state.feet, state.mood, { doze: a.doze, since: tr.t1 });
        } else hold(tA, 'stand', state.place, state.yaw, state.feet, a.mood ?? state.mood);
        continue;
      }
    }
    // habits' schedules over the whole plan
    const tA = segs[0]?.t0 ?? 0, tB = Math.max(...segs.map(s => (Number.isFinite(s.t1) ? s.t1 : s.t0 + 1)), 0) + 4000;
    const lo = Math.max(tA, -4000);
    const sched = {
      blink: schedule(seed * 7 + 1, 1 / (H.blinkEvery ?? 4.5), lo, tB),
      pant: schedule(seed * 7 + 2, 1 / 22, lo, tB),
      lick: schedule(seed * 7 + 3, 1 / (H.lickEvery ?? 11), lo, tB),
      tilt: schedule(seed * 7 + 4, 1 / (H.tiltEvery ?? 26), lo, tB),
      glance: schedule(seed * 7 + 5, 1 / (H.glanceEvery ?? 3.2), lo, tB),
      ear: schedule(seed * 7 + 6, 1 / (H.earEvery ?? 7), lo, tB),
      shift: schedule(seed * 7 + 8, 1 / (H.pawLiftEvery ?? 30), lo, tB),
      twitch: schedule(seed * 7 + 9, 1 / (H.twitchEvery ?? 23), lo, tB),
      sigh: schedule(seed * 7 + 10, 1 / (H.sighEvery ?? 75), lo, tB),
      wagBout: schedule(seed * 7 + 11, 1 / 9, lo, tB),
      earTwitch: schedule(seed * 7 + 12, 1 / (H.earTwitchEvery ?? 6), lo, tB),
    };
    return { segs, sched, seed, ground };
  }
  const segAt = (plan, t) => { const S = plan.segs; let lo = 0, hi = S.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (S[m].t0 <= t) lo = m; else hi = m - 1; } return S[lo]; };

  // ---- the body at time t: where the pelvis is, the trunk's pitches, the feet's places and how the legs hold them
  function bodyAt(plan, t) {
    const sg = segAt(plan, t), ground = plan.ground;
    if (sg.kind === 'hold') return holdBody(plan, sg, t);
    if (sg.kind === 'trans') return transBody(plan, sg, t);
    return moveBody(plan, sg, t);
  }
  const postBlend = (a, b, u) => ({
    height: mixf(a.height, b.height, u), pitch: a.pitch.map((x, i) => mixf(x, b.pitch[i], u)), neck: a.neck.map((x, i) => mixf(x, b.neck[i], u)),
    head: mixf(a.head, b.head, u), roll: mixf(a.roll ?? 0, b.roll ?? 0, u), tail: mixf(a.tailLift ?? 0, b.tailLift ?? 0, u),
    feet: { fore: a.feet.fore, hind: a.feet.hind },
    legMode: { fore: u < 0.5 ? a.feet.fore : b.feet.fore, hind: u < 0.5 ? a.feet.hind : b.feet.hind },
    w: { a, b, u },
  });
  function holdBody(plan, sg, t) {
    const post = P[sg.posture];
    const sideMode = (k, f) => ({ ...f, ...(f[k[0]] ?? {}) });
    const feet = {}; for (const k of LEGS) feet[k] = { at: sg.feet[k], planted: true, mode: sideMode(k, isFore(k) ? post.feet.fore : post.feet.hind) };
    // a forepaw lifted and set down again on the same spot now and then (eager or begging, sitting)
    if (sg.posture === 'sit' && (sg.mood === 'eager' || sg.mood === 'begging')) {
      const { prev } = around(plan.sched.shift, t);
      if (prev && prev.t >= sg.t0 && t - prev.t < 0.9) {
        const k = prev.r < 0.5 ? 'LF' : 'RF', u = (t - prev.t) / 0.9;
        feet[k] = { ...feet[k], planted: u <= 0 || u >= 1, lift: Math.sin(Math.PI * u) * (0.04 + prev.r2 * 0.03), forward: Math.sin(Math.PI * u) * 0.03 };
      }
    }
    return { posture: post, postName: sg.posture, place: sg.place, yaw: sg.yaw, feet, seg: sg, moving: 0 };
  }
  function transBody(plan, sg, t) {
    const u = clamp((t - sg.t0) / (sg.t1 - sg.t0), 0, 1), A = P[sg.from], Bp = P[sg.to], key = `${sg.from}-${sg.to}`;
    const seq = spec.sequences?.[key] ?? { trunk: [[0, 1]], fore: [0, 1], hind: [0, 1] };
    // the order of it: which part of the body moves when (front first lying down; hind end first getting up from a sit)
    const ph = (r) => sstep(r[0], r[1], u);
    const uFore = ph(seq.fore), uHind = ph(seq.hind);
    // (and on the way, the trunk tipped: lying down the chest goes down before the hindquarters, the back sloping down to
    // the front for a moment; getting up from lying the front rises first)
    const bowAt = seq.bow ? Math.sin(Math.PI * clamp((u - seq.bow.at[0]) / (seq.bow.at[1] - seq.bow.at[0]), 0, 1)) * seq.bow.pitch : 0;
    const pitch = A.pitch.map((x, i) => { const r = seq.trunkBones?.[i] ?? seq.fore; return mixf(x, Bp.pitch[i], ph(r)) + bowAt * (0.5 + 0.5 * i / Math.max(1, A.pitch.length - 1)); });
    const height = mixf(A.height, Bp.height, ph(seq.height ?? seq.hind));
    const post = { height, pitch, neck: A.neck.map((x, i) => mixf(x, Bp.neck[i], uFore)), head: mixf(A.head, Bp.head, uFore), roll: mixf(A.roll ?? 0, Bp.roll ?? 0, uHind), tailLift: mixf(A.tailLift ?? 0, Bp.tailLift ?? 0, uHind), feet: { fore: uFore < 0.5 ? A.feet.fore : Bp.feet.fore, hind: uHind < 0.5 ? A.feet.hind : Bp.feet.hind } };
    const feet = {};
    for (const k of LEGS) {
      const uk = isFore(k) ? uFore : uHind, a = sg.feetFrom[k], b = sg.feetTo[k], far = Math.hypot(a[0] - b[0], a[2] - b[2]);
      // a foot that has to move takes a step (lifted), one that hardly does stays planted
      const side = f => ({ ...f, ...(f[k[0]] ?? {}) });
      const fA = side(isFore(k) ? A.feet.fore : A.feet.hind), fB = side(isFore(k) ? Bp.feet.fore : Bp.feet.hind);
      const mode = { ...(uk < 0.5 ? fA : fB), blend: { a: fA, b: fB, u: uk } };
      if (far < 0.02) feet[k] = { at: a, planted: true, mode };
      else {
        const slide = (isFore(k) ? seq.foreSlide : seq.hindSlide) ?? false;
        const w = (isFore(k) ? seq.foreStep : seq.hindStep) ?? (isFore(k) ? seq.fore : seq.hind), uu = sstep(w[0], w[1], u) * (1 - (sideOf(k) > 0 ? 0 : 0.0));
        // (the two feet of a pair a little apart in time)
        const lag = sideOf(k) > 0 ? 0 : 0.08, us = clamp((u - w[0] - lag) / Math.max(0.05, w[1] - w[0] - 0.08), 0, 1), e = us * us * (3 - 2 * us);
        const at = lerp(a, b, e);
        feet[k] = { at, planted: us <= 0 || us >= 1, lift: slide ? 0 : Math.sin(Math.PI * us) * 0.05, mode, sliding: slide && us > 0 && us < 1 };
      }
    }
    let place;
    if ((spec.anchors?.[key] ?? 'pelvis') === 'paws') {
      // the pelvis wherever keeps the shoulders over the forepaws, which stay put
      const probe = postureFeet({ ...post, feet: { fore: A.feet.fore, hind: A.feet.hind } }, [0, 0], sg.yaw, () => 0);
      const mid = [(sg.feetFrom.LF[0] + sg.feetFrom.RF[0]) / 2, (sg.feetFrom.LF[2] + sg.feetFrom.RF[2]) / 2];
      const pm = [(probe.LF[0] + probe.RF[0]) / 2, (probe.LF[2] + probe.RF[2]) / 2];
      // (a standing dog's forepaws are a little behind its shoulders, a sitting one's under them: blend the offset)
      const offA = (() => { const q = postureFeet(A, [0, 0], sg.yaw, () => 0); return [(q.LF[0] + q.RF[0]) / 2 - pm[0], (q.LF[2] + q.RF[2]) / 2 - pm[1]]; })();
      const offB = (() => { const q = postureFeet(Bp, [0, 0], sg.yaw, () => 0), pb = postureFeet({ ...Bp, feet: { fore: A.feet.fore, hind: A.feet.hind } }, [0, 0], sg.yaw, () => 0); return [(q.LF[0] + q.RF[0]) / 2 - (pb.LF[0] + pb.RF[0]) / 2, (q.LF[2] + q.RF[2]) / 2 - (pb.LF[2] + pb.RF[2]) / 2]; })();
      const uO = ph(seq.fore);
      place = [mid[0] - pm[0] - mixf(offA[0], offB[0], uO), mid[1] - pm[1] - mixf(offA[1], offB[1], uO)];
    } else { const uP = ph(seq.place ?? seq.height ?? seq.hind); place = [mixf(sg.place[0], sg.placeTo[0], uP), mixf(sg.place[1], sg.placeTo[1], uP)]; }
    return { posture: post, postName: u < 0.5 ? sg.from : sg.to, place, yaw: sg.yaw, feet, seg: sg, moving: 0, trans: { key, u } };
  }
  function moveBody(plan, sg, t) {
    const tt = t - sg.t0, s = sg.sAt(tt), c = sg.cAt(tt), b = sg.bodyAt(s), g = G[sg.gait];
    const vel = (sg.sAt(tt + 0.02) - sg.sAt(tt - 0.02)) / 0.04;
    const feet = {};
    for (const k of LEGS) {
      const f = footInMove(sg, k, c);
      if (f.planted) feet[k] = { at: f.at, planted: true, mode: isFore(k) ? P.stand.feet.fore : P.stand.feet.hind };
      else {
        const u = f.u, e = u * u * (3 - 2 * u), at = lerp(f.from, f.to, e);
        // (the swing's height: an arc, fores higher; the foot folding up under the leg)
        at[1] = mixf(f.from[1], f.to[1], e) + Math.sin(Math.PI * u) * (isFore(k) ? g.lift : g.lift * 0.85) * clamp(dist(f.from, f.to) / 0.25, 0.4, 1);
        feet[k] = { at, planted: false, swing: u, mode: isFore(k) ? P.stand.feet.fore : P.stand.feet.hind };
      }
    }
    // the trunk rises and falls (twice a stride at a trot, at each pair's mid-stance; four times at a walk) and rolls a
    // little toward the foot on the ground; the spine bends with the turn
    const going = sstep(0, 0.4, vel);
    const bob = g.bob * going * Math.cos(c * 2 * Math.PI * g.bobs);
    const roll = g.roll * going * Math.sin(c * 2 * Math.PI);
    const turn = wrap(sg.path.headingAt(s + 0.15) - sg.path.headingAt(Math.max(0, s - 0.15)));
    const post = { ...P.stand, height: P.stand.height + bob - (g.crouch ?? 0) * going, pitch: P.stand.pitch.map((x, i) => x + (g.pitch ?? 0) * going), neck: P.stand.neck.map((x, i) => x + (g.neck ?? 0) * going) };
    return { posture: post, postName: 'stand', place: b.place, yaw: b.yaw, feet, seg: sg, moving: going, vel, bend: clamp(turn * 0.8, -0.28, 0.28) * going, roll, cycle: c };
  }

  // ---- the whole pose: the body, then the life in it (the head where it looks, the face, the ears, the tail, the breath)
  function pose(plan, t, { attention = null, events = [] } = {}) {
    const ground = plan.ground, body = bodyAt(plan, t), sg = body.seg, post = body.posture;
    const mood = sg.mood ?? 'content', asleep = sg.doze && sg.kind === 'hold' && t > (sg.since ?? sg.t0) + (H.settle ?? 14);
    // the pelvis: over the ground at the posture's height, the trunk pitched with the slope under the feet
    const yaw = body.yaw, place = body.place, qy = qaxis([0, 1, 0], yaw);
    const fwd = qrot(qy, [0, 0, 1]), left = qrot(qy, [1, 0, 0]);
    const gF = (ground(place[0] + fwd[0] * 0.45, place[1] + fwd[2] * 0.45) + ground(place[0] + fwd[0] * 0.3, place[1] + fwd[2] * 0.3)) / 2, gH = ground(place[0], place[1]);
    const slope = Math.atan2(gF - gH, 0.4) * (body.postName === 'lie' ? 0.3 : 1);
    // breathing: slow awake, slower and deeper asleep, fast and shallow panting; a sigh now and then asleep
    const pantNow = pantLevel(plan, t, mood, body, sg);
    const br = breathing(plan, t, asleep, pantNow);
    const rootPos = [place[0], gH + post.height + br.lift * 0.3, place[1]];
    // weight shifting from side to side while it sits or stands
    const shift = sg.kind === 'hold' && !asleep ? noise1(t * 0.18, plan.seed * 3 + 1) * 0.6 : 0;
    const T = trunkFrames(post, rootPos, yaw, (body.roll ?? 0) + (post.roll ?? 0), (body.bend ?? 0) + shift * 0.05, { pitch: post.pitch.map((_, i) => (i === 0 ? slope : slope * 0.5) + br.lift * (i === post.pitch.length - 1 ? 0.5 : 0)) });
    const rot = new Array(B.length), pos = new Array(B.length);
    roles.trunk.forEach((b, k) => { rot[b] = T.rot[k]; pos[b] = T.pos[k]; });
    const chestPos = T.pos[T.pos.length - 1], chestRot = T.rot[T.rot.length - 1];
    // the neck and the head: the head turned to what it attends to, within its reach; a tilt now and then
    const look = attend(plan, t, attention, events, body, asleep, rootPos, yaw, sg);
    const tilt = asleep ? 0 : headTilt(plan, t, mood);
    let p = add(chestPos, qrot(chestRot, [0, len[chest], 0]));
    const neckBones = roles.neck, nN = neckBones.length;
    // the head's wanted heading: yaw and pitch from the body's forward
    const headPos0 = (() => { let q = p; for (let k = 0; k < nN; k++) q = add(q, scale(qrot(qmul(qy, qaxis([1, 0, 0], -(post.neck[k] ?? 0))), restDir[neckBones[k]]), len[neckBones[k]])); return q; })();
    let lyaw = 0, lpitch = post.head ?? 0;
    if (look.point) {
      const v = sub(look.point, headPos0), vl = [dot(v, left), v[1], dot(v, fwd)];
      lyaw = clamp(Math.atan2(vl[0], vl[2]), -(spec.look?.yaw ?? 1.3), spec.look?.yaw ?? 1.3);
      lpitch = clamp(Math.atan2(vl[1], Math.hypot(vl[0], vl[2])), spec.look?.down ?? -0.9, spec.look?.up ?? 0.75);
      lyaw = mixf(0, lyaw, look.w); lpitch = mixf(post.head ?? 0, lpitch, look.w);
    }
    // a relaxed carriage (spec.carriage, radians: the nose a little lower than the gaze, following only part of a look up;
    // the eyes make up the rest) and small movements while the head holds still (spec.headIdle); both fade when the muzzle
    // must reach something near (a treat held out), and asleep
    {
      const near = look.point ? look.w * sstep(0.7, 0.3, dist(look.point, headPos0)) : 0, keep = asleep ? 0 : 1 - near, before = lpitch;
      if (spec.carriage) lpitch += (spec.carriage - Math.max(0, lpitch - (post.head ?? 0)) * 0.25) * keep;
      look.eyeExtra = before - lpitch;
      if (spec.headIdle && keep > 0) { const a = spec.headIdle * keep; lyaw += a * noise1(t * 0.23, plan.seed * 7 + 3); lpitch += a * 0.6 * noise1(t * 0.31, plan.seed * 7 + 5); }
    }
    // (lying with its head down: the chin to the forepaws)
    const headDown = body.postName === 'lie' ? (look.down ?? 0) : 0;
    neckBones.forEach((b, k) => {
      const share = (k + 1) / (nN + 1);
      const pitchK = (post.neck[k] ?? 0) + (lpitch - (post.head ?? 0)) * 0.45 * share - headDown * (k === 0 ? 0.55 : 0.9);
      const qb = qmul(qy, qmul(qaxis([0, 1, 0], lyaw * 0.55 * share * 1.5), qaxis([1, 0, 0], -pitchK)));
      rot[b] = frameXY(qrot(qb, restX[b]), qrot(qb, restDir[b])); pos[b] = p;
      p = add(p, scale(normalize(qrot(qb, restDir[b])), len[b]));
    });
    {
      const b = roles.head;
      const qb = qmul(qy, qmul(qaxis([0, 1, 0], lyaw), qmul(qaxis([1, 0, 0], -(lpitch - headDown * 0.2)), qaxis([0, 0, 1], tilt))));
      // (the head's rest direction already points along the muzzle)
      rot[b] = frameXY(qrot(qb, restX[b]), qrot(qb, restDir[b])); pos[b] = p;
    }
    const headRot = rot[roles.head];
    // the legs
    const feetOut = [];
    for (const k of LEGS) legPose(k, body, rot, pos, T, ground, feetOut, t, asleep, plan, br);
    // the tail
    tailPose(rot, pos, T, body, mood, asleep, t, plan, post);
    // the face: jaw, tongue, lids, eyes, ears (local turns from the rest)
    const face = faceAt(plan, t, mood, asleep, pantNow, body, look, sg);
    const local = (i, q) => { rot[i] = qnorm(qmul(qmul(rot[B[i].parent], B[i].restLocalRot), q)); };
    const fill = i => { if (!rot[i]) local(i, [0, 0, 0, 1]); };
    for (let i = 0; i < B.length; i++) {
      if (rot[i]) continue;
      const par = B[i].parent; if (par >= 0 && !rot[par]) fill(par);
      if (i === roles.jaw) local(i, qaxis([1, 0, 0], sign.jaw * face.jaw));
      else if (roles.tongue.includes(i)) { const k = roles.tongue.indexOf(i); local(i, qaxis([1, 0, 0], sign.jaw * face.tongueBend[k])); }
      else if (i === roles.lids.upper.L || i === roles.lids.upper.R) { const s = i === roles.lids.upper.L ? 'L' : 'R'; local(i, qaxis([1, 0, 0], sign.lidUp[s] * face.lids[s] * (spec.lidTravel?.upper ?? 0.62))); }
      else if (i === roles.lids.lower.L || i === roles.lids.lower.R) { const s = i === roles.lids.lower.L ? 'L' : 'R'; local(i, qaxis([1, 0, 0], sign.lidLow[s] * face.lids[s] * (spec.lidTravel?.lower ?? 0.2))); }
      else if (i === roles.eyes.L || i === roles.eyes.R) local(i, qmul(qaxis([0, 0, 1], 0), qaxis([1, 0, 0], -face.eyePitch)));
      else if (roles.ears.L.includes(i) || roles.ears.R.includes(i)) {
        const s = roles.ears.L.includes(i) ? 'L' : 'R', k = roles.ears[s].indexOf(i), e = face.ears[s];
        local(i, k === 0 ? qmul(qaxis([0, 1, 0], -sideOf(s + 'F') * e.swivel), qmul(qaxis([0, 0, 1], sideOf(s + 'F') * e.out), qaxis([1, 0, 0], sign.earFwd[s] * e.fwd))) : qaxis([1, 0, 0], sign.earFwd[s] * e.tip));
      } else local(i, [0, 0, 0, 1]);
    }
    const poseOut = poseFromFrames(rig, rot, rootPos);
    return {
      pose: poseOut, feet: feetOut, breath: br.chest, anchor: [rootPos[0], gH, rootPos[2]],
      state: { kind: sg.kind, posture: body.postName, mood, asleep, moving: body.moving, gait: sg.gait ?? null, trans: body.trans ?? null, take: sg.take ?? null },
      face: { lids: face.lids, jaw: face.jaw, tongue: face.tongueOut, lick: face.lick, pant: pantNow, smile: face.smile },
      look: look.point, facing: yaw,
    };
  }

  // a leg's bones: the foot where the body says, the lower segment (pastern, metatarsus) at the posture's or the swing's
  // angle, the two above solved to it with the elbow back and the stifle forward
  function legPose(k, body, rot, pos, T, ground, out, t, asleep, plan, br) {
    const L = legInfo[k], ch = L.chain, f = body.feet[k], mode = f.mode, qy = qaxis([0, 1, 0], body.yaw);
    const fwd = qrot(qy, [0, 0, 1]), left = qrot(qy, [1, 0, 0]), up = [0, 1, 0], sd = sideOf(k);
    let foot = f.at.slice();
    if (f.lift) foot = add(foot, [0, f.lift, 0]);
    if (f.forward) foot = add(foot, scale(fwd, f.forward));
    // a dozing animal's paw twitching
    const tw = asleep ? twitch(plan, t, k) : 0;
    const toBody = v => qrot(qy, v);
    const mb = mode.blend;
    const vecOf = (m, key, dflt) => m?.[key] ?? dflt;
    const blendV = (key, dflt) => (mb ? normalize(lerp(vecOf(mb.a, key, dflt), vecOf(mb.b, key, dflt), mb.u)) : vecOf(mode, key, dflt));
    // (the posture's directions are for the left legs, mirrored for the right)
    const mx = v => [v[0] * sd, v[1], v[2]];
    let u = toBody(mx(normalize(blendV('u', [0, 1, -0.35]))));
    let toe = toBody(mx(normalize(blendV('toe', [0, -0.25, 1]))));
    const pole = toBody(mx(normalize(blendV('pole', isFore(k) ? [0, -0.2, -1] : [0, 0.2, 1]))));
    if (f.swing !== undefined) {
      // swinging: the pastern folds back (the paw tucked up), the hind's hock flexes; the toes curl
      const fold = Math.sin(Math.PI * f.swing);
      u = normalize(lerp(u, toBody(isFore(k) ? [0, 0.35, 1] : [0, 0.75, -0.55]), fold * (isFore(k) ? 0.85 : 0.55)));
      toe = normalize(lerp(toe, toBody([0, -1, -0.4]), fold * 0.7));
    }
    if (f.lift && f.swing === undefined) { const fold = clamp(f.lift / 0.06, 0, 1); u = normalize(lerp(u, toBody([0, 0.3, 1]), fold * 0.6)); toe = normalize(lerp(toe, toBody([0, -1, -0.3]), fold * 0.6)); }
    if (tw) { toe = normalize(add(toe, scale(up, tw * 0.6))); u = normalize(add(u, scale(fwd, tw * 0.3))); }
    const ch0 = ch[0], parent = B[ch0].parent;
    let top;
    if (isFore(k)) {
      // the shoulder blade swings with the leg (forward as the foot goes ahead of it)
      const sp = childPos(ch0, pos[parent], rot[parent]);
      const reachF = dot(sub(foot, sp), fwd), swing = clamp((reachF - (L.rest[2] - 0.08 * len[ch0] / 0.17)) * (spec.scapSwing ?? 1.5), -0.5, 0.5) + (mode.scap ?? 0);
      const qs = qmul(qaxis(left, -swing), rot[parent]);
      const sr = qmul(qs, B[ch0].restLocalRot);
      rot[ch0] = qnorm(sr); pos[ch0] = sp;
      top = add(sp, scale(qrot(rot[ch0], [0, 1, 0]), len[ch0]));
    } else top = childPos(ch0, pos[parent], rot[parent]);
    const [l1, l2, l3] = L.lens, iA = isFore(k) ? ch[1] : ch[0], iB = isFore(k) ? ch[2] : ch[1], iC = isFore(k) ? ch[3] : ch[2], iD = isFore(k) ? ch[4] : ch[3];
    let lower = add(foot, scale(u, l3));
    // (a foot beyond the reach of the two bones above: the lower segment lowered toward the line so it reaches)
    const reach = l1 + l2;
    if (dist(top, lower) > reach * 0.995) {
      for (let it = 0; it < 6 && dist(top, lower) > reach * 0.995; it++) { u = normalize(lerp(u, normalize(sub(top, foot)), 0.35)); lower = add(foot, scale(u, l3)); }
    }
    const { knee, end } = solveTwoBone(top, lower, l1, l2, pole);
    const lowerEnd = end, footEnd = add(lowerEnd, scale(normalize(sub(foot, lowerEnd)), l3));
    pos[iA] = top; rot[iA] = frameXY(left, sub(knee, top));
    pos[iB] = knee; rot[iB] = frameXY(left, sub(lowerEnd, knee));
    pos[iC] = lowerEnd; rot[iC] = frameXY(left, sub(footEnd, lowerEnd));
    // toe-off: a planted paw the leg cannot quite reach (the end of a stride) rolls onto its toes, which stay where they were
    let toeTip = add(footEnd, scale(toe, len[iD]));
    if (f.planted && !f.lift && dist(footEnd, foot) > 0.002) {
      const toeAt = add(foot, scale(toe, len[iD])), d = sub(toeAt, footEnd);
      if (length(d) > 1e-6) { toe = normalize(d); toeTip = add(footEnd, scale(toe, len[iD])); }
    }
    pos[iD] = footEnd; rot[iD] = frameXY(left, toe);
    out.push({ leg: k, point: footEnd, toe: toeTip, target: foot, planted: !!f.planted && !f.lift, sliding: !!f.sliding, ground: ground(footEnd[0], footEnd[2]), toeGround: ground(toeTip[0], toeTip[2]) });
  }
  // the tail: from the croup, by the posture (down when it stands, along the ground when it sits or lies), swinging by
  // mood (a sweep along the ground sitting), thumping once asleep now and then
  function tailPose(rot, pos, T, body, mood, asleep, t, plan, post) {
    const tb = roles.tail; if (!tb.length) return;
    const qy = qaxis([0, 1, 0], body.yaw), left = qrot(qy, [1, 0, 0]), fwd = qrot(qy, [0, 0, 1]);
    const par = B[tb[0]].parent;
    let p = childPos(tb[0], pos[par], rot[par]);
    const wag = wagAt(plan, t, mood, asleep, body);
    const lying = body.postName === 'lie', sitting = body.postName === 'sit';
    // the base: how far it hangs below the line of the back (radians from the back's backward direction)
    const backDir = scale(qrot(rot[par], [0, 1, 0]), -1);
    const hang = (post.tailLift !== undefined ? -post.tailLift : 0) + (H.tailCarriage?.[mood] ?? 0.9) - (body.moving ? 0.25 : 0);
    const gnd = plan.ground;
    tb.forEach((b, k) => {
      const share = (k + 1) / tb.length;
      const sw = wag.amp * Math.sin(wag.phase - k * 0.5) * (0.45 + share * 0.8);
      let d = normalize(qrot(qaxis(left, -(hang * (k === 0 ? 1 : 0.15) + (H.tailCurl ?? 0.1) * (k - 2) * (k > 2 ? 1 : 0))), backDir));
      if (k === 0) { /* base */ }
      else d = normalize(lerp(qrot(rot[tb[k - 1]], [0, 1, 0]), d, 0.35));
      // (a tail that rests in a shape of its own, curled over the back or carried out: that shape on the posed croup, by
      // spec.tailRest, the wag and the mood's lift over it)
      if (spec.tailRest) { const pr = k === 0 ? rot[par] : rot[tb[k - 1]]; d = normalize(lerp(d, normalize(qrot(qmul(pr, B[b].restLocalRot), [0, 1, 0])), spec.tailRest)); }
      d = normalize(qrot(qaxis([0, 1, 0], sw + (post.tailCurl ?? 0) * (k + 1) * 0.5), d));
      d = normalize(add(d, scale([0, 1, 0], wag.lift * (k === 0 ? 1 : 0.3))));
      // lying: from the croup down to the ground, then along it, curling round toward the side
      if (lying && post.tailCurl) {
        const back = normalize([-fwd[0], 0, -fwd[2]]), turn = (post.tailCurl) * Math.max(0, k - 0.5) * (H.tailCurlSide ?? 1);
        const flat = qrot(qaxis([0, 1, 0], turn + sw * 0.3), back);
        d = k === 0 ? normalize(add(scale(flat, 0.55), [0, -0.83, 0])) : normalize(add(flat, [0, (gnd(p[0], p[2]) + 0.02 - p[1]) / len[b], 0]));
      }
      // kept above the ground: a tail on the ground lies along it (and sweeps it)
      const np = add(p, scale(d, len[b])), gy = gnd(np[0], np[2]) + 0.025 - k * 0.002;
      if (np[1] < gy) { const flat = normalize([d[0], 0, d[2]]); d = normalize(add(flat, [0, (gy - p[1]) / len[b], 0])); }
      rot[b] = frameXY(left, d); pos[b] = p;
      p = add(p, scale(d, len[b]));
    });
  }
  // ---- habits
  function pantLevel(plan, t, mood, body, sg) {
    if (sg.doze) return 0;
    // after running it pants hard for a while; eager and begging it pants in bouts
    let level = 0;
    const moved = plan.segs.filter(s => s.kind === 'move' && s.t0 <= t).slice(-1)[0];
    if (moved) level = Math.max(level, (1 - sstep(moved.t1 + 10, moved.t1 + 50, t)) * (t >= moved.t0 ? 1 : 0) * (moved.gait === 'trot' ? 1 : 0.5));
    const base = H.pant?.[mood] ?? 0;
    if (base > 0) {
      const { prev } = around(plan.sched.pant, t);
      const on = prev ? (t - prev.t) < 8 + prev.r * 14 ? (prev.r2 < base ? 1 : 0.15) : 0 : 0;
      const ramp = prev ? Math.min(sstep(prev.t, prev.t + 1.2, t), 1 - sstep(prev.t + 7 + prev.r * 14, prev.t + 8 + prev.r * 14, t)) : 0;
      level = Math.max(level, on * ramp * (0.7 + 0.3 * base));
    }
    return clamp(level, 0, 1);
  }
  function breathing(plan, t, asleep, pant) {
    const rate = asleep ? (H.breathsAsleep ?? 16) : (H.breathsAwake ?? 24), depth = asleep ? 0.009 : 0.005;
    let chest = Math.sin(t * 2 * Math.PI * rate / 60) * depth;
    // a sigh: a deep breath in, held, a long breath out
    let lift = 0;
    if (asleep) {
      const { prev } = around(plan.sched.sigh, t);
      if (prev) { const x = t - prev.t; if (x < 4.5) { const s = x < 1.6 ? sstep(0, 1.6, x) : 1 - sstep(2, 4.5, x); chest += s * 0.012; lift = s; } }
    }
    if (pant > 0) chest = mixf(chest, Math.sin(t * 2 * Math.PI * (H.pantRate ?? 3.2)) * 0.0045, pant);
    return { chest, lift: lift * 0.03 };
  }
  // what it looks at: one of the things it is offered (attention(t): points with weights), a glance now and then to
  // another, sudden turns toward what it hears (events), its own rest otherwise; turning in about a third of a second
  function attend(plan, t, attention, events, body, asleep, rootPos, yaw, sg) {
    if (asleep) {
      const since = t - (sg.since ?? sg.t0);
      return { point: null, w: 0, down: sstep(H.settle ?? 14, (H.settle ?? 14) + 2, since) };
    }
    if (sg.take && t >= sg.take.t - 0.6) return { point: sg.take.point, w: 1, down: 0 };
    const lying = body.postName === 'lie';
    // the candidates now; the glance schedule picks among them
    const cands = attention ? attention(t) ?? [] : [];
    const pick = ev => {
      if (!ev || !cands.length) return null;
      const tot = cands.reduce((a, c) => a + (c.weight ?? 1), 0); let r = ev.r * tot;
      for (const c of cands) { r -= (c.weight ?? 1); if (r <= 0) return c.point; }
      return cands[cands.length - 1].point;
    };
    const { prev } = around(plan.sched.glance, t);
    let target = pick(prev), w = 1;
    // a sound or a movement: a quick turn toward it, held a moment
    for (const e of events) { const x = t - e.t; if (x >= 0 && x < 1.6 + (e.strength ?? 1)) { target = e.point; w = 1; } }
    if (!target) { const f = fwdOf(yaw); target = [rootPos[0] + f[0] * 2, lying ? 0.15 : 0.3, rootPos[2] + f[2] * 2]; w = 0.6; }
    // (the turn from the last target: blended over a third of a second after a switch)
    if (prev && t - prev.t < 0.35) {
      const before = around(plan.sched.glance, prev.t - 1e-6).prev, from = pick(before);
      if (from && target) target = lerp(from, target, sstep(0, 0.35, t - prev.t));
    }
    return { point: target, w, down: 0 };
  }
  function headTilt(plan, t, mood) {
    if (!(mood === 'eager' || mood === 'begging')) return 0;
    const { prev } = around(plan.sched.tilt, t);
    if (!prev) return 0;
    const d = 1.2 + prev.r * 1.6;
    return bump(t - prev.t, d, 0.25, 0.35) * (prev.r2 < 0.5 ? -1 : 1) * (0.22 + prev.r3 * 0.2);
  }
  function wagAt(plan, t, mood, asleep, body) {
    if (asleep) {
      // a thump: the tail lifted and dropped once or twice
      const { prev } = around(plan.sched.twitch, t);
      if (prev && prev.r3 < 0.3) { const x = t - prev.t; return { amp: 0, phase: 0, lift: x < 0.8 ? Math.max(0, Math.sin(Math.PI * x / 0.4)) * 0.6 : 0 }; }
      return { amp: 0.02, phase: t, lift: 0 };
    }
    const W = H.wag?.[mood] ?? { amp: 0.2, rate: 1.5 };
    const { prev } = around(plan.sched.wagBout, t);
    const bout = prev ? (prev.r < (W.bouts ?? 0.6) ? 1 : 0.25) * Math.min(sstep(prev.t, prev.t + 0.5, t), 1) : 0.4;
    const amp = W.amp * mixf(0.35, 1, bout) * (body.moving ? 0.6 : 1);
    return { amp, phase: t * 2 * Math.PI * W.rate, lift: body.moving ? 0.15 : 0 };
  }
  function twitch(plan, t, leg) {
    const { prev } = around(plan.sched.twitch, t);
    if (!prev || prev.r3 >= 0.75 || LEGS[Math.floor(prev.r * 4)] !== leg) return 0;
    const x = t - prev.t; return x < 0.5 ? Math.sin(Math.PI * x / 0.25) * Math.exp(-x * 4) * 0.5 : 0;
  }
  function faceAt(plan, t, mood, asleep, pant, body, look, sg) {
    // the lids: shut asleep (with a flutter now and then), a blink every few seconds awake, a little heavier when content
    let lids = asleep ? 1 : mood === 'sleepy' ? 0.35 : mood === 'content' ? 0.12 : 0.02;
    if (!asleep) {
      const { prev } = around(plan.sched.blink, t);
      if (prev) { const x = t - prev.t; if (x < 0.22) lids = Math.max(lids, Math.sin(Math.PI * x / 0.22)); }
    } else {
      const { prev } = around(plan.sched.twitch, t);
      if (prev && prev.r3 >= 0.75 && prev.r3 < 0.85 && t - prev.t < 0.6) lids = 1 - 0.12 * Math.sin(Math.PI * (t - prev.t) / 0.6);
    }
    // settling down to sleep: the lids grow heavy over the minute after lying down
    if (sg.doze && !asleep && sg.since !== undefined) lids = Math.max(lids, sstep(0, H.settle ?? 14, t - sg.since) * 0.85);
    // the jaw: panting open (a little more on each breath out), chewing what it was given, shut asleep
    const pc = 0.5 + 0.5 * Math.sin(t * 2 * Math.PI * (H.pantRate ?? 3.2));
    let jaw = pant * ((H.pantJaw ?? 0.3) + 0.08 * pc);
    let tongueOut = pant * (0.75 + 0.25 * pc), lick = 0;
    if (sg.take && t >= sg.take.t && t < sg.take.until + 3) { const x = t - sg.take.t; jaw = Math.max(jaw, x < 0.4 ? sstep(0, 0.2, x) * 0.3 : Math.max(0, Math.sin((x - 0.4) * 2 * Math.PI * 2.2)) * 0.18 * (1 - sstep(2.5, 4, x))); }
    // licking its lips: the tongue out and up over the nose, once or twice (begging, there being food)
    if (!asleep && (mood === 'begging' || (sg.take && t < sg.take.until + 6))) {
      const { prev } = around(plan.sched.lick, t);
      if (prev) { const x = t - prev.t, n = prev.r < 0.5 ? 1 : 2, d = 0.45 * n; if (x < d) { lick = Math.sin(Math.PI * ((x / 0.45) % 1)); jaw = Math.max(jaw * (1 - lick), 0.1 * lick); tongueOut = Math.max(tongueOut * (1 - lick), lick); } }
    }
    // a dozing dog's lips and jaw twitching now and then
    if (asleep) { const { prev } = around(plan.sched.twitch, t); if (prev && prev.r3 >= 0.85 && t - prev.t < 0.4) jaw = 0.04 * Math.sin(Math.PI * (t - prev.t) / 0.2); }
    // the tongue's bones: lying in the jaw, out over the teeth and curling down when panting, up over the nose licking
    // (spec.tongueLoll: each bone's bend fully out, root first, if given; hanging out, the tongue swings with each pant by
    // habits.tongueSway, more toward its tip)
    const nT = roles.tongue.length, loll = spec.tongueLoll ?? null;
    const tongueBend = roles.tongue.map((_, k) => {
      const share = k / Math.max(1, nT - 1);
      const outB = tongueOut * (loll ? (loll[k] ?? 0) : k === 0 ? -0.05 : k === nT - 1 ? 0.8 : 0.3 * share);
      const lickB = lick * (k === 0 ? -0.15 : -0.5 * share);
      const sway = pant * tongueOut * (H.tongueSway ?? 0) * (pc - 0.5) * share * (1 - lick);
      return outB + lickB + sway;
    });
    // the ears: by mood, perked toward what it hears, a flick now and then, each ear turning on its own
    const base = H.ears?.[mood] ?? { fwd: 0, out: 0.1 };
    const ears = {};
    for (const s of ['L', 'R']) {
      let fwd = asleep ? (H.earsAsleep?.fwd ?? -0.35) : base.fwd, out = asleep ? (H.earsAsleep?.out ?? 0.35) : base.out, swivel = 0, tip = asleep ? (H.earsAsleep?.tip ?? 0) : 0;
      const { prev } = around(plan.sched.ear, t);
      if (prev && !asleep) {
        const x = t - prev.t, d = 1.2 + prev.r * 2;
        // one ear turned back to listen behind, or both perked forward
        if (prev.r2 < 0.45) { if ((prev.r3 < 0.5) === (s === 'L')) swivel += bump(x, d, 0.15, 0.4) * 0.7; }
        else { fwd += bump(x, d, 0.12, 0.5) * 0.25; out -= bump(x, d, 0.12, 0.5) * 0.12; }
      }
      if (asleep) { const { prev: p2 } = around(plan.sched.ear, t); if (p2 && (p2.r3 < 0.5) === (s === 'L') && t - p2.t < 0.35) { swivel += Math.sin(Math.PI * (t - p2.t) / 0.35) * 0.6; fwd += Math.sin(Math.PI * (t - p2.t) / 0.35) * 0.3; } }
      if (look.point && !asleep && look.w > 0.9) { fwd += 0.08; }
      if (!asleep) {
        // the leather gives: the tip flexing a little as the head moves, bouncing at the trot
        tip += (H.earGive ?? 0) * (noise1(t * 1.7, plan.seed * 5 + (s === 'L' ? 1 : 2)) + (body.moving ? 1.6 * body.moving * Math.sin((body.cycle ?? 0) * 4 * Math.PI) : 0));
        // a twitch now and then: one ear flicked back and forth in a fifth of a second
        const tw = around(plan.sched.earTwitch, t).prev;
        if (tw && (tw.r < 0.5) === (s === 'L')) { const x = t - tw.t; if (x < 0.22) { const k = Math.sin(Math.PI * x / 0.11) * Math.exp(-x * 9); swivel += 0.45 * k; fwd -= 0.15 * Math.abs(k); } }
      }
      ears[s] = { fwd, out, swivel, tip };
    }
    const eyePitch = asleep ? 0 : clamp((look.point ? 0.05 : 0) + (look.eyeExtra ?? 0), -0.25, 0.25);
    // (the corners of the mouth drawn back while it pants: the relaxed smile)
    const smile = clamp(pant * 1.1, 0, 1) * (1 - lick);
    return { lids: { L: clamp(lids, 0, 1), R: clamp(lids, 0, 1) }, jaw, tongueOut, tongueBend, lick, ears, eyePitch, smile };
  }

  return {
    rig, spec, roles, legInfo, plan, pose, bodyAt, segAt,
    // every step a move takes (for checks): [{ leg, tDown, at }]
    footfalls(plan, seg) { const out = []; for (const k of LEGS) for (const s of seg.legs[k].steps) if (s.tDown !== undefined) out.push({ leg: k, t: seg.t0 + s.tDown, at: s.at }); return out.sort((a, b) => a.t - b.t); },
  };
}
