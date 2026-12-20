// The interpenetration audit of a machine's run: does anything pass through anything else? Over every recorded frame and
// halfway between (where a page blends the tracks), every part's colliders (with collideAsDrawn, what it is drawn as) are
// posed from the run's tracks and tested against every other part's: points over each one's surface measured by the
// other's own distance function (shape-sdf.js); cloth points and rope beads against the parts too. Pairs made to touch (joined: a pin in its bracket, gears in mesh, two bodies a joint joins)
// are left out. A pair deeper than `limit` fails, unless it is a hard strike's dent: no deeper than impact[0] for no more
// than impact[1] frames. Plain JavaScript on the Rapier module.
//
// auditRun(R, { parts: [{ name, body, kind, shapes, data (Float32Array 7 per frame) }], frames, fps, partFrames, partFps
//   (the parts' own rate, when their tracks are recorded between frames too: trackFps), joined: Set('a|b'),
//   cloths: [{ name, n, frames (Float32Array), exclude: Set(body), radius }], ropes: [{ name, n, data, exclude, radius }],
//   limit, impact }) -> { ok, limit, worst, parts: [...], cloth: [...], ropes: [...], poses, work, stopped? }: each row (and
//   worst) { pair, depth, at (s), point: [x, y, z] (the world point of the deepest overlap: a point of one inside the
//   other), from, to, fails }; work, the units it counted; stopped, why it stopped short (its budget)
//
// Bounded: each pose, only pairs whose boxes overlap along one axis are tried (sweep and prune: the parts sorted along the
// axis their centres spread most on, each against those still open beside it), each pair kept track of under one key, at
// most MACHINE_LIMITS.auditPairs pairs, and the whole audit at most WORK_LIMITS.machineAudit units (the shapes' surface
// points spread and their hulls' points, poses placed and sorted, pairs tried, and every point measured, each over the
// other's planes when it is a hull: geo/limits.js workCounter). Past either it stops where it is: the result says so
// (`stopped`), is not ok, and holds what it had found. o.limits: the node's (its work multiplier); o.work: a counter of its
// own ({ add(n) }) in place of the budget; o.mem: the node's account ({ reserve(n, what) }) that what it holds is counted
// on before it is made (its shapes' surface points and their copies in the world, its pairs, a pose's candidates), or none.
const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const qrot = (q, v) => { const u = [q[0], q[1], q[2]], c = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], t = c(u, v).map(x => x * 2), w = c(u, t); return [v[0] + t[0] * q[3] + w[0], v[1] + t[1] * q[3] + w[1], v[2] + t[2] * q[3] + w[2]]; };
import { shapeSdf, surfacePoints } from './shape-sdf.js';
import { MACHINE_LIMITS } from './machine-limits.js';
import { overLimit, workCounter } from '../geo/limits.js';
const DEG = Math.PI / 180;
const qaxis = (ax, rad) => { const s = Math.sin(rad / 2); return [ax[0] * s, ax[1] * s, ax[2] * s, Math.cos(rad / 2)]; };
const qeuler = ([x = 0, y = 0, z = 0]) => qmul(qaxis([0, 0, 1], z * DEG), qmul(qaxis([0, 1, 0], y * DEG), qaxis([1, 0, 0], x * DEG)));

// a collider shape's reach from its centre, where it sits in its part and how it is turned there (null: a sensor, or a shape
// the audit does not measure). (Plain numbers: the shapes are measured by their own formulas, shape-sdf.js, never by
// Rapier, so nothing is made in Rapier's memory for them.)
export function shapeOf(R, s) {
  let r = 0, known = true;
  if (s.box) r = Math.hypot(...s.box);
  else if (s.roundBox) r = Math.hypot(...s.roundBox.slice(0, 3)) + s.roundBox[3];
  else if (s.sphere !== undefined) r = s.sphere;
  else if (s.cylinder) r = Math.hypot(...s.cylinder);
  else if (s.capsule) r = s.capsule[0] + s.capsule[1];
  else if (s.cone) r = Math.hypot(...s.cone);
  else if (s.hull) { for (let i = 0; i < s.hull.length; i += 3) r = Math.max(r, Math.hypot(s.hull[i], s.hull[i + 1], s.hull[i + 2])); }
  else if (s.mesh) { for (let i = 0; i < s.mesh.vertices.length; i += 3) r = Math.max(r, Math.hypot(s.mesh.vertices[i], s.mesh.vertices[i + 1], s.mesh.vertices[i + 2])); }
  else known = false;
  if (!known || s.sensor) return null;
  const q = s.quat ?? (s.rotate ? qeuler(s.rotate) : [0, 0, 0, 1]), at = s.at ?? [0, 0, 0];
  return { at: (s.hull || s.mesh) ? [0, 0, 0] : at, q: (s.hull || s.mesh) ? [0, 0, 0, 1] : q, r, mesh: !!s.mesh };
}

// a part's pose at time t: between frames, positions blended and rotations nlerped (the shorter way)
function poseAt(data, frames, fps, t) {
  const f = Math.min(Math.max(t * fps, 0), frames - 1), f0 = Math.floor(f), f1 = Math.min(f0 + 1, frames - 1), a = f - f0;
  const A = data.subarray(f0 * 7, f0 * 7 + 7), B = data.subarray(f1 * 7, f1 * 7 + 7);
  const p = [A[0] + (B[0] - A[0]) * a, A[1] + (B[1] - A[1]) * a, A[2] + (B[2] - A[2]) * a];
  const s = A[3] * B[3] + A[4] * B[4] + A[5] * B[5] + A[6] * B[6] < 0 ? -1 : 1;
  let q = [A[3] + (s * B[3] - A[3]) * a, A[4] + (s * B[4] - A[4]) * a, A[5] + (s * B[5] - A[5]) * a, A[6] + (s * B[6] - A[6]) * a];
  const l = Math.hypot(...q) || 1; q = q.map(x => x / l);
  return { p, q };
}

export function auditRun(R, o) {
  const { frames, fps, limit = 0.003, impact = [0.004, 3] } = o, pf = o.partFrames ?? frames, pfps = o.partFps ?? fps, joined = o.joined ?? new Set(), spacing = o.spacing ?? 0.002;
  // (what it does, counted: its shapes' points spread and hulls made, poses placed, pairs tried, points measured; past the
  // budget it stops where it is)
  const work = o.work ?? workCounter(o.limits, 'machineAudit', { where: "the machine's interpenetration audit", product: 'shapes\' points, poses, pairs and points measured over their planes', ask: 'Fewer moving parts, fewer poses (a lower trackFps or a shorter run), or audit: false' });
  const hold = o.mem ? (n, what) => o.mem.reserve(n, `the audit's ${what}`) : () => {};
  let stopped = null;
  // (every part's shapes measured by their own formulas (shape-sdf.js): Rapier's contact queries go wrong for some small
  // shapes. Each shape: its distance function, points over its surface, where it sits in its part; its points held as a
  // list, in a copy, and one more placed in the world: 20 values a point)
  const setup = () => o.parts.map((p, k) => {
    const shapes = [];
    for (const sd of p.shapes) {
      const sh = shapeOf(R, sd), f = sh ? shapeSdf(sd, work) : null; if (!sh || !f) continue;
      const pts = surfacePoints(sd, spacing, 400, work);
      hold(64 + 20 * pts.length, `surface points of '${p.name}'`);
      const flat = new Float64Array(pts.length * 3); pts.forEach((v, i) => flat.set(v, i * 3));
      // (its bounds in its own frame: a centre and half extents, which turned give a box round it in the world)
      let bc = [0, 0, 0], bh;
      if (sd.box) bh = sd.box.slice(); else if (sd.roundBox) bh = sd.roundBox.slice(0, 3).map(v => v + sd.roundBox[3]); else if (sd.sphere !== undefined) bh = [sd.sphere, sd.sphere, sd.sphere];
      else if (sd.capsule) bh = [sd.capsule[1], sd.capsule[0] + sd.capsule[1], sd.capsule[1]]; else if (sd.cylinder) bh = [sd.cylinder[1], sd.cylinder[0], sd.cylinder[1]]; else if (sd.cone) bh = [sd.cone[1], sd.cone[0], sd.cone[1]];
      else { const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (const v of pts) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], v[k]); hi[k] = Math.max(hi[k], v[k]); } bc = lo.map((v, k) => (v + hi[k]) / 2); bh = lo.map((v, k) => (hi[k] - v) / 2); }
      shapes.push({ ...sh, f, pts: flat, n: pts.length, r: Math.max(sh.r, f.r), bc, bh });
    }
    let moving = false; const d = p.data;
    for (let f = 1; f < pf && !moving; f++) for (let c = 0; c < 7; c++) if (Math.abs(d[f * 7 + c] - d[c]) > 1e-7) { moving = true; break; }
    const reach = shapes.reduce((a, s) => Math.max(a, Math.hypot(...s.at) + s.r), 0);
    return { ...p, k, shapes, moving, reach };
  }).filter(p => p.shapes.length);
  let parts = [];
  try { parts = setup(); } catch (e) { if (e?.code !== 'over_limit') throw e; stopped = e.message; }
  // (the poses: every recorded frame and halfway between, the sample's time worked out from its number, never kept in a list)
  const poses = Math.max(0, 2 * pf - 1), timeOf = k => (k % 2 ? ((k - 1) / 2 + 0.5) / pfps : k / 2 / pfps);
  // (a part's pose at t, its shapes placed only when it has moved, and a count of the poses it has had, so a pair of parts
  // neither of which has moved since they were last compared is not compared again)
  const place = (p, t) => {
    const { p: x, q } = poseAt(p.data, pf, pfps, t);
    // (a part that has moved less than a twentieth of a millimetre since it was last placed counts as where it was: depths
    // change by no more than that)
    if (p.x && Math.max(Math.abs(x[0] - p.x[0]), Math.abs(x[1] - p.x[1]), Math.abs(x[2] - p.x[2])) < 5e-5 && Math.max(Math.abs(q[0] - p.q[0]), Math.abs(q[1] - p.q[1]), Math.abs(q[2] - p.q[2]), Math.abs(q[3] - p.q[3])) * p.reach < 5e-5) return;
    p.x = x; p.q = q; p.version = (p.version ?? 0) + 1;
    // (each shape's surface points in the world are made when a comparison first needs them, once a pose)
    p.s = p.shapes.map(s => {
      const c = qrot(q, s.at).map((v, i) => v + x[i]), qq = qmul(q, s.q), bc = qrot(qq, s.bc).map((v, i) => v + c[i]);
      // (its box in the world: the turned half extents' reach along each axis)
      const ax = [qrot(qq, [1, 0, 0]), qrot(qq, [0, 1, 0]), qrot(qq, [0, 0, 1])], ext = [0, 1, 2].map(k => Math.abs(ax[0][k]) * s.bh[0] + Math.abs(ax[1][k]) * s.bh[1] + Math.abs(ax[2][k]) * s.bh[2]);
      return { s, c, q: qq, qi: [-qq[0], -qq[1], -qq[2], qq[3]], w: null, lo: bc.map((v, k) => v - ext[k]), hi: bc.map((v, k) => v + ext[k]) };
    });
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const e of p.s) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], e.lo[k]); hi[k] = Math.max(hi[k], e.hi[k]); }
    p.lo = lo; p.hi = hi;
  };
  // how deep the points over b's surface go into a (0 if none is inside)
  const worldOf = e => {
    if (e.w) return e.w;
    const s = e.s, c = e.c, w = new Float64Array(s.n * 3), [ux, uy, uz, uw] = e.q;
    for (let i = 0; i < s.n; i++) {
      const vx = s.pts[i * 3], vy = s.pts[i * 3 + 1], vz = s.pts[i * 3 + 2];
      const tx = 2 * (uy * vz - uz * vy), ty = 2 * (uz * vx - ux * vz), tz = 2 * (ux * vy - uy * vx);
      w[i * 3] = c[0] + vx + uw * tx + (uy * tz - uz * ty); w[i * 3 + 1] = c[1] + vy + uw * ty + (uz * tx - ux * tz); w[i * 3 + 2] = c[2] + vz + uw * tz + (ux * ty - uy * tx);
    }
    return (e.w = w);
  };
  const lp = [0, 0, 0], at = [0, 0, 0];   // (into: where its deepest point was, in the world)
  const into = (a, b) => {
    let deep = 0;
    const [ux, uy, uz, uw] = a.qi, W = worldOf(b), f = a.s.f, lo = a.lo, hi = a.hi;
    // (the points in a's box are measured, each over its planes: counted before they are)
    let m = 0;
    for (let i = 0; i < b.s.n; i++) { const X = W[i * 3], Y = W[i * 3 + 1], Z = W[i * 3 + 2]; if (!(X < lo[0] || X > hi[0] || Y < lo[1] || Y > hi[1] || Z < lo[2] || Z > hi[2])) m++; }
    work.add(m * f.cost);
    for (let i = 0; i < b.s.n; i++) {
      const X = W[i * 3], Y = W[i * 3 + 1], Z = W[i * 3 + 2];
      if (X < lo[0] || X > hi[0] || Y < lo[1] || Y > hi[1] || Z < lo[2] || Z > hi[2]) continue;
      const dx = X - a.c[0], dy = Y - a.c[1], dz = Z - a.c[2];
      const tx = 2 * (uy * dz - uz * dy), ty = 2 * (uz * dx - ux * dz), tz = 2 * (ux * dy - uy * dx);
      lp[0] = dx + uw * tx + (uy * tz - uz * ty); lp[1] = dy + uw * ty + (uz * tx - ux * tz); lp[2] = dz + uw * tz + (ux * ty - uy * tx);
      const d = f.d(lp);
      if (-d > deep) { deep = -d; at[0] = X; at[1] = Y; at[2] = Z; }
    }
    return deep;
  };
  const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const isJoined = (A, B) => joined.has(pairKey(A.body, B.body)) || joined.has(pairKey(A.name, B.name)) || joined.has(pairKey(A.body, B.name)) || joined.has(pairKey(A.name, B.body));
  const worst = new Map();
  // (each pair's deepest overlap: how deep, when, and the point in the world where it was)
  const note = (map, key, depth, t, point) => { if (!map.has(key)) hold(64, 'findings'); const w = map.get(key) ?? { depth: 0, t, first: t, last: t, frames: 0, point: null }; if (depth > w.depth) { w.depth = depth; w.t = t; w.point = point ? point.slice() : w.point; } if (depth > limit) { if (!w.over) w.first = t; w.over = true; w.last = t; w.frames++; } map.set(key, w); };
  // (each pair near enough to be tried: the poses of both when last tried (a pair neither of which has moved since is not
  // tried again) and what was found; under one key, the pair's two indices)
  const lastSeen = new Map(), N = parts.length;
  const pairsOf = makeSweep(parts, hold);
  if (!stopped) try {
    for (let k = 0; k < poses; k++) {
      const t = timeOf(k);
      let placed = 0;
      for (const p of parts) if (p.moving || t === 0) { place(p, t); placed += p.shapes.length; }
      work.add(placed + N);
      // (the pairs whose boxes overlap along the sweep's axis, at least one of them moving after the start, in the order
      // every pair was once tried in: by the first part's index, then the second's)
      for (const key of pairsOf(t === 0, work)) {
        const i = Math.floor(key / N), A = parts[i], B = parts[key - i * N];
        work.add(1);
        if (!A.moving && !B.moving && t > 0) continue;   // (two still parts: as they were at the start)
        // (a breakable body's pieces are one piece of work while glued: checked against each other once either has broken off)
        if (A.body === B.body && !(A.piece >= 0 && o.piecesApart !== false && Math.min(o.freeAt?.get(A.name) ?? Infinity, o.freeAt?.get(B.name) ?? Infinity) <= t)) continue;
        if (isJoined(A, B)) continue;
        if (Math.hypot(A.x[0] - B.x[0], A.x[1] - B.x[1], A.x[2] - B.x[2]) > A.reach + B.reach) continue;
        if (A.hi[0] < B.lo[0] || B.hi[0] < A.lo[0] || A.hi[1] < B.lo[1] || B.hi[1] < A.lo[1] || A.hi[2] < B.lo[2] || B.hi[2] < A.lo[2]) continue;
        let seen = lastSeen.get(key);
        if (seen && seen.a === A.version && seen.b === B.version) { if (seen.d > 5e-5) note(worst, `${A.name} / ${B.name}`, seen.d, t, seen.p); continue; }
        if (!seen) {
          if (lastSeen.size >= MACHINE_LIMITS.auditPairs) overLimit(`the machine's interpenetration audit has more than ${MACHINE_LIMITS.auditPairs} pairs of parts near each other to keep track of (MACHINE_LIMITS.auditPairs)`);
          hold(16, 'pairs kept track of');
          lastSeen.set(key, seen = { a: 0, b: 0, d: 0, p: null });
        }
        seen.a = A.version; seen.b = B.version;
        const box = (e, P) => !(e.hi[0] < P.lo[0] || e.lo[0] > P.hi[0] || e.hi[1] < P.lo[1] || e.lo[1] > P.hi[1] || e.hi[2] < P.lo[2] || e.lo[2] > P.hi[2]);
        const inB = e => box(e, B), inA = e => box(e, A);
        work.add(A.s.length + B.s.length);
        const SA = A.s.filter(inB), SB = B.s.filter(inA);
        let deepest = 0, point = null;
        work.add(SA.length * SB.length);
        for (const a of SA) for (const b of SB) {
          if (a.hi[0] < b.lo[0] || a.lo[0] > b.hi[0] || a.hi[1] < b.lo[1] || a.lo[1] > b.hi[1] || a.hi[2] < b.lo[2] || a.lo[2] > b.hi[2]) continue;
          for (const [x, y] of [[a, b], [b, a]]) { work.add(y.s.n); const d = into(x, y); if (d > deepest) { deepest = d; point = at.slice(); } }
        }
        seen.d = deepest; seen.p = point;
        if (deepest > 5e-5) note(worst, `${A.name} / ${B.name}`, deepest, t, point);
      }
    }
  } catch (e) { if (e?.code !== 'over_limit') throw e; stopped = e.message; }
  const posed = (p, t) => { place(p, t); return { s: p.s }; };
  // cloth points and rope beads: how far inside a part each goes (beyond its own radius, which is its thickness)
  const pointsIn = (list, kind, out) => {
    for (const L of list) {
      hold(3 * L.n, `copy of ${kind} ${L.name}'s points`);
      const n = L.n, buf = new Float32Array(n * 3);
      for (let f = 0; f < frames; f++) {
        work.add(n + parts.length);
        buf.set(L.data.subarray(f * n * 3, f * n * 3 + n * 3));
        const t = f / fps, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], buf[i * 3 + c]); hi[c] = Math.max(hi[c], buf[i * 3 + c]); }
        for (const p of parts) {
          if (L.exclude?.has(p.body)) continue;
          const x = poseAt(p.data, pf, pfps, t).p;
          if (x[0] + p.reach < lo[0] || x[0] - p.reach > hi[0] || x[1] + p.reach < lo[1] || x[1] - p.reach > hi[1] || x[2] + p.reach < lo[2] || x[2] - p.reach > hi[2]) continue;
          // (every point looked at round the part, and the part placed: counted before)
          work.add(n + p.shapes.length);
          const near = [];
          for (let i = 0; i < n; i++) if (Math.hypot(buf[i * 3] - x[0], buf[i * 3 + 1] - x[1], buf[i * 3 + 2] - x[2]) <= p.reach + L.radius) near.push(i);
          if (!near.length) continue;
          const S = posed(p, t).s;
          work.add(S.length * near.length);
          for (const sh of S) {
            const inBox = i => { const px = buf[i * 3], py = buf[i * 3 + 1], pz = buf[i * 3 + 2]; return !(px < sh.lo[0] - L.radius || px > sh.hi[0] + L.radius || py < sh.lo[1] - L.radius || py > sh.hi[1] + L.radius || pz < sh.lo[2] - L.radius || pz > sh.hi[2] + L.radius); };
            // (the points in its box measured, each over its planes: counted before they are)
            let m = 0; for (const i of near) if (inBox(i)) m++;
            work.add(m * sh.s.f.cost);
            for (const i of near) {
              if (!inBox(i)) continue;
              const px = buf[i * 3], py = buf[i * 3 + 1], pz = buf[i * 3 + 2];
              const d = -sh.s.f.d(qrot(sh.qi, [px - sh.c[0], py - sh.c[1], pz - sh.c[2]]));
              if (d > 5e-5) note(out, `${kind}:${L.name} / ${p.name}`, d, t, [px, py, pz]);
            }
          }
        }
      }
    }
  };
  const cloth = new Map(), ropes = new Map();
  if (!stopped) try { pointsIn(o.cloths ?? [], 'cloth', cloth); pointsIn(o.ropes ?? [], 'rope', ropes); } catch (e) { if (e?.code !== 'over_limit') throw e; stopped = e.message; }
  // (impact[1] frames of a strike: twice as many of the parts' samples (a pose and the halfway one) for each recorded frame)
  const fails = (w, per = 2 * pfps / fps) => w.depth > limit && !(w.depth <= impact[0] && w.frames <= per * impact[1] + 1);
  const pt = p => (p ? p.map(v => +v.toFixed(5)) : null);
  const rows = (m, per) => [...m.entries()].filter(([, w]) => w.depth > limit * 0.5).sort((a, b) => b[1].depth - a[1].depth).slice(0, 40)
    .map(([k, w]) => ({ pair: k, depth: +w.depth.toFixed(5), at: +w.t.toFixed(3), point: pt(w.point), from: +w.first.toFixed(3), to: +w.last.toFixed(3), fails: fails(w, per) }));
  const bad = [...[...worst.values()].filter(w => fails(w)), ...[...cloth.values(), ...ropes.values()].filter(w => fails(w, 2))];
  const deepest = [...worst.entries(), ...cloth.entries(), ...ropes.entries()].sort((a, b) => b[1].depth - a[1].depth)[0];
  return {
    ok: bad.length === 0 && !stopped ? 1 : 0, limit, impact, failing: bad.length,
    worst: deepest ? { pair: deepest[0], depth: +deepest[1].depth.toFixed(5), at: +deepest[1].t.toFixed(3), point: pt(deepest[1].point) } : null,
    parts: rows(worst), cloth: rows(cloth, 2), ropes: rows(ropes, 2), poses,
    // (what it did, counted: points spread, poses placed, pairs tried and points measured; WORK_LIMITS.machineAudit)
    work: work.total,
    // (an audit that stopped at its budget: why, and what it had found until then is above; it is not ok)
    ...(stopped ? { stopped } : {}),
  };
}

// Sweep and prune: the parts' boxes (lo, hi, as place() leaves them) sorted along one axis (the one their centres spread
// most on at the start), each against those before it whose boxes still reach it there. pairsOf(all, work) -> the keys
// (i * N + j, i < j) of the pairs that overlap along the axis, ascending (with all false, only pairs with a moving part).
// The sort is Array.prototype.sort's, which takes a nearly sorted list (most poses move few parts far) in about one pass.
function makeSweep(parts, hold = () => {}) {
  const N = parts.length, order = parts.map((p, i) => ({ p, i }));
  let ax = -1, held = 0;
  return (all, work) => {
    if (ax < 0) {
      const mean = [0, 1, 2].map(k => parts.reduce((t, p) => t + (p.x?.[k] ?? 0), 0) / Math.max(1, N));
      const spread = [0, 1, 2].map(k => parts.reduce((t, p) => t + ((p.x?.[k] ?? 0) - mean[k]) ** 2, 0));
      ax = spread[0] >= spread[1] && spread[0] >= spread[2] ? 0 : spread[1] >= spread[2] ? 1 : 2;
    }
    order.sort((a, b) => a.p.lo[ax] - b.p.lo[ax]);
    const keys = [], active = [];
    for (const e of order) {
      const lo = e.p.lo[ax];
      let w = 0;
      for (let k = 0; k < active.length; k++) if (active[k].p.hi[ax] >= lo) active[w++] = active[k];
      active.length = w;
      work.add(w + 1);
      // (the pose's candidates, held as a list and then sorted in a copy: four values each, the most a pose has had counted)
      if (keys.length + w > held) { const more = Math.max(keys.length + w, 2 * held, 1024) - held; hold(4 * more, 'candidates in one pose'); held += more; }
      for (let k = 0; k < w; k++) { const o = active[k]; if (all || e.p.moving || o.p.moving) keys.push(e.i < o.i ? e.i * N + o.i : o.i * N + e.i); }
      if (keys.length > MACHINE_LIMITS.auditCandidates) overLimit(`the machine's interpenetration audit has more than ${MACHINE_LIMITS.auditCandidates} pairs of parts side by side in one pose (MACHINE_LIMITS.auditCandidates)`);
      active.push(e);
    }
    work.add(keys.length * Math.ceil(Math.log2(keys.length + 2)));
    return Float64Array.from(keys).sort();
  };
}

// Parts that fell away: a moving part whose centre went below the lowest point of every fixed body (it fell past all of
// them: nothing it is drawn on or in would hold it), and one still falling when the run ends (moving down faster than
// FALLING over its last recorded frames). Reported, not failed: the page draws where it went, so it may be what was meant;
// a room drawn by the page only, not in the machine, is the usual cause (give it as the machine's surroundings). Each part
// is looked at only from when it was free to fall (`from`, s: fallFrom), never while it was fixed or hung on a joint or
// rope from something fixed; given no `from`, a part of kind 'fixed' never is and any other from the start.
//   fallen({ parts: [{ name, body, kind, from, data (7 per frame) }], fps, lowest (m: the lowest fixed point; null: none) })
//   -> [{ part, body, why: 'below' | 'falling', t (s: when it went below, or the run's end), y (m), vy (m/s, falling) }]
export const FALLING = 0.5;   // m/s (chosen: a free fall of 50 ms)
export function fallen({ parts, fps, lowest = null }) {
  const out = [];
  for (const p of parts) {
    const from = p.from ?? (p.kind === 'fixed' ? Infinity : 0);
    if (!(from < Infinity)) continue;
    const d = p.data, n = d.length / 7, f0 = Math.max(0, Math.ceil(from * fps - 1e-6));
    if (n < 1 || f0 >= n) continue;
    let below = -1;
    if (lowest !== null) for (let f = f0; f < n; f++) if (d[f * 7 + 1] < lowest) { below = f; break; }
    if (below >= 0) { out.push({ part: p.name, body: p.body, why: 'below', t: +(below / fps).toFixed(4), y: +d[below * 7 + 1].toFixed(5) }); continue; }
    if (n - 2 >= f0) { const vy = (d[(n - 1) * 7 + 1] - d[(n - 2) * 7 + 1]) * fps; if (vy < -FALLING) out.push({ part: p.name, body: p.body, why: 'falling', t: +((n - 1) / fps).toFixed(4), y: +d[(n - 1) * 7 + 1].toFixed(5), vy: +vy.toFixed(4) }); }
  }
  return out;
}
// When each part was free to fall (s), as the run went: a body that is not fixed, from the start, a fixed one from when a
// rule released it (its first release), a piece from when it broke off its body if that came first; and not while it hung,
// through joints and ropes not yet cut, from the world or a body still fixed (a pendulum's bob, a weight on a rope over a
// pulley, a lamp on a hook released later): from when the last of those holds went, never if one holds it at the end.
//   fallFrom({ parts: [{ name, body, piece (-1: the whole body) }], bodies: [{ name, kind }], events (the machine's: release,
//   break { body, piece (name) }, cut { joint | rope }, unlock { joint }), joints: [{ name, a, b (null: the world), kind,
//   axis (world, at the start), limits, motor (any), friction }], ropes: [{ name, ends: [body name | null (the world)] }] })
//   -> { from: [s, one a part (Infinity: never)], anchors: Set (bodies fixed throughout) }
const LEVEL = 1e-6;   // a slider's axis rising more than this share of its length is not level (chosen)
export function fallFrom({ parts, bodies, events = [], joints = [], ropes = [] }) {
  const kind = new Map(bodies.map(b => [b.name, b.kind ?? 'dynamic']));
  const first = (k, f) => { for (const e of events) if (e.kind === k && f(e)) return e.t; return Infinity; };
  const released = new Map(bodies.map(b => [b.name, first('release', e => e.body === b.name)]));
  const anchors = new Set(bodies.filter(b => kind.get(b.name) === 'fixed' && released.get(b.name) === Infinity).map(b => b.name));
  // (a joint holds a part up unless it lets it fall: a slider whose axis is not level, with no limits, motor or friction, a
  // limited one from when a rule unlocks it)
  const slides = j => j.kind === 'slider' && Array.isArray(j.axis) && Math.abs(j.axis[1]) > LEVEL * Math.hypot(...j.axis) && !j.motor && !(j.friction > 0);
  const jointLinks = joints.flatMap(j => { const cut = first('cut', e => e.joint === j.name); if (!slides(j)) return [{ ends: [j.a, j.b ?? null], cut }]; return j.limits ? [{ ends: [j.a, j.b ?? null], cut: Math.min(cut, first('unlock', e => e.joint === j.name)) }] : []; });
  const links = [...jointLinks, ...ropes.map(r => ({ ends: r.ends, cut: first('cut', e => e.rope === r.name) }))];
  // (held at t: joined to the world, or to a body fixed then (fixed from the start and not yet released), by links not cut
  // by t; links are only ever cut and fixed bodies only released, so a body's hold goes once)
  const heldUntil = new Map(), names = bodies.map(b => b.name), WORLD = '\u0000world';
  const fixedUntil = names.filter(x => kind.get(x) === 'fixed').map(x => [x, released.get(x)]);
  const times = [0, ...[...new Set([...links.map(l => l.cut), ...fixedUntil.map(([, t]) => t)].filter(Number.isFinite))].sort((x, y) => x - y)];
  for (const t of times) {
    const root = new Map(), find = x => { let r = x; while (root.has(r) && root.get(r) !== r) r = root.get(r); return r; }, join = (x, y) => { const a = find(x), b = find(y); if (a !== b) root.set(a, b); };
    for (const x of [...names, WORLD]) root.set(x, x);
    for (const [x, until] of fixedUntil) if (until > t) join(x, WORLD);
    for (const l of links) if (l.cut > t) { const ends = l.ends.map(e => e ?? WORLD).filter(e => root.has(e)); for (let i = 1; i < ends.length; i++) join(ends[0], ends[i]); }
    const w = find(WORLD);
    for (const x of names) if (!heldUntil.has(x) && find(x) !== w) heldUntil.set(x, t);
  }
  const bodyFrom = name => (anchors.has(name) ? Infinity : Math.max(kind.get(name) === 'fixed' ? released.get(name) : 0, heldUntil.get(name) ?? Infinity));
  const from = parts.map(p => { const b = bodyFrom(p.body); if (!(p.piece >= 0)) return b; const off = first('break', e => e.body === p.body && e.piece === p.name); return Math.min(b, off); });
  return { from, anchors };
}
// the lowest point of a machine's fixed bodies (m): their shapes' corners or surface points, placed; null with none
export function lowestFixed(bodies) {
  let lo = Infinity;
  for (const b of bodies) {
    if ((b.kind ?? 'dynamic') !== 'fixed') continue;
    const q = b.quat ? qnormA(b.quat) : qeulerA(b.rotate ?? [0, 0, 0]), at = b.at ?? [0, 0, 0];
    for (const s of b.shapes ?? []) {
      if (s.sensor) continue;
      const sq = s.quat ? qnormA(s.quat) : s.rotate ? qeulerA(s.rotate) : [0, 0, 0, 1], sa = s.at ?? [0, 0, 0];
      // (a shape's points in its own frame, placed by its at and turn in the body, the body's in the world)
      let pts;
      if (s.mesh) { pts = []; for (let i = 0; i + 2 < s.mesh.vertices.length; i += 3) pts.push([s.mesh.vertices[i], s.mesh.vertices[i + 1], s.mesh.vertices[i + 2]]); }
      else if (s.hull) { pts = []; for (let i = 0; i + 2 < s.hull.length; i += 3) pts.push([s.hull[i], s.hull[i + 1], s.hull[i + 2]]); }
      else pts = surfacePoints(s, 0.01, 400);
      for (const p of pts) { const r = qrot(sq, p), w = qrot(q, [r[0] + sa[0], r[1] + sa[1], r[2] + sa[2]]); lo = Math.min(lo, w[1] + at[1]); }
    }
  }
  return Number.isFinite(lo) ? lo : null;
}
const qnormA = q => { const l = Math.hypot(...q) || 1; return q.map(x => x / l); };
const qaxisA = (ax, a) => { const s = Math.sin(a / 2); return [ax[0] * s, ax[1] * s, ax[2] * s, Math.cos(a / 2)]; };
const qeulerA = ([x = 0, y = 0, z = 0]) => { const D = Math.PI / 180; return qmul(qaxisA([0, 0, 1], z * D), qmul(qaxisA([0, 1, 0], y * D), qaxisA([1, 0, 0], x * D))); };
