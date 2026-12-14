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
//   limit, impact }) -> { ok, limit, worst, parts: [...], cloth: [...], ropes: [...] }: each row (and worst) { pair, depth,
//   at (s), point: [x, y, z] (the world point of the deepest overlap: a point of one inside the other), from, to, fails }
const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const qrot = (q, v) => { const u = [q[0], q[1], q[2]], c = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], t = c(u, v).map(x => x * 2), w = c(u, t); return [v[0] + t[0] * q[3] + w[0], v[1] + t[1] * q[3] + w[1], v[2] + t[2] * q[3] + w[2]]; };
import { shapeSdf, surfacePoints } from './shape-sdf.js';
const DEG = Math.PI / 180;
const qaxis = (ax, rad) => { const s = Math.sin(rad / 2); return [ax[0] * s, ax[1] * s, ax[2] * s, Math.cos(rad / 2)]; };
const qeuler = ([x = 0, y = 0, z = 0]) => qmul(qaxis([0, 0, 1], z * DEG), qmul(qaxis([0, 1, 0], y * DEG), qaxis([1, 0, 0], x * DEG)));

export function shapeOf(R, s) {
  let d = null, r = 0;
  if (s.box) { d = R.ColliderDesc.cuboid(...s.box); r = Math.hypot(...s.box); }
  else if (s.roundBox) { d = R.ColliderDesc.roundCuboid(...s.roundBox); r = Math.hypot(...s.roundBox.slice(0, 3)) + s.roundBox[3]; }
  else if (s.sphere !== undefined) { d = R.ColliderDesc.ball(s.sphere); r = s.sphere; }
  else if (s.cylinder) { d = R.ColliderDesc.cylinder(...s.cylinder); r = Math.hypot(...s.cylinder); }
  else if (s.capsule) { d = R.ColliderDesc.capsule(...s.capsule); r = s.capsule[0] + s.capsule[1]; }
  else if (s.cone) { d = R.ColliderDesc.cone(...s.cone); r = Math.hypot(...s.cone); }
  else if (s.hull) { d = R.ColliderDesc.convexHull(Float32Array.from(s.hull)); for (let i = 0; i < s.hull.length; i += 3) r = Math.max(r, Math.hypot(s.hull[i], s.hull[i + 1], s.hull[i + 2])); }
  else if (s.mesh) { d = R.ColliderDesc.trimesh(Float32Array.from(s.mesh.vertices), Uint32Array.from(s.mesh.indices)); for (let i = 0; i < s.mesh.vertices.length; i += 3) r = Math.max(r, Math.hypot(s.mesh.vertices[i], s.mesh.vertices[i + 1], s.mesh.vertices[i + 2])); }
  if (!d || s.sensor) return null;
  const q = s.quat ?? (s.rotate ? qeuler(s.rotate) : [0, 0, 0, 1]), at = s.at ?? [0, 0, 0];
  return { shape: d.shape, at: (s.hull || s.mesh) ? [0, 0, 0] : at, q: (s.hull || s.mesh) ? [0, 0, 0, 1] : q, r, mesh: !!s.mesh };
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
  // (every part's shapes measured by their own formulas (shape-sdf.js): Rapier's contact queries go wrong for some small
  // shapes. Each shape: its distance function, points over its surface, where it sits in its part)
  const parts = o.parts.map((p, k) => {
    const shapes = [];
    for (const sd of p.shapes) {
      const sh = shapeOf(R, sd), f = shapeSdf(sd); if (!sh || !f) continue;
      const pts = surfacePoints(sd, spacing, 400), flat = new Float64Array(pts.length * 3); pts.forEach((v, i) => flat.set(v, i * 3));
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
  const times = [];
  for (let f = 0; f < pf; f++) { times.push(f / pfps); if (f + 1 < pf) times.push((f + 0.5) / pfps); }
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
  const note = (map, key, depth, t, point) => { const w = map.get(key) ?? { depth: 0, t, first: t, last: t, frames: 0, point: null }; if (depth > w.depth) { w.depth = depth; w.t = t; w.point = point ? point.slice() : w.point; } if (depth > limit) { if (!w.over) w.first = t; w.over = true; w.last = t; w.frames++; } map.set(key, w); };
  const lastSeen = new Map();   // pair -> 'versionA|versionB' when last compared, and what was found
  for (const t of times) {
    for (const p of parts) if (p.moving || t === 0) place(p, t);
    for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) {
      const A = parts[i], B = parts[j];
      if (!A.moving && !B.moving && t > 0) continue;   // (two still parts: as they were at the start)
      // (a breakable body's pieces are one piece of work while glued: checked against each other once either has broken off)
      if (A.body === B.body && !(A.piece >= 0 && o.piecesApart !== false && Math.min(o.freeAt?.get(A.name) ?? Infinity, o.freeAt?.get(B.name) ?? Infinity) <= t)) continue;
      if (isJoined(A, B)) continue;
      if (Math.hypot(A.x[0] - B.x[0], A.x[1] - B.x[1], A.x[2] - B.x[2]) > A.reach + B.reach) continue;
      if (A.hi[0] < B.lo[0] || B.hi[0] < A.lo[0] || A.hi[1] < B.lo[1] || B.hi[1] < A.lo[1] || A.hi[2] < B.lo[2] || B.hi[2] < A.lo[2]) continue;
      const seen = `${A.version}|${B.version}`, pk = A.k * 4096 + B.k;
      if (lastSeen.get(pk) === seen) { const w = lastSeen.get(-pk - 1); if (w?.d > 5e-5) note(worst, `${A.name} / ${B.name}`, w.d, t, w.p); continue; }
      lastSeen.set(pk, seen);
      const box = (e, P) => !(e.hi[0] < P.lo[0] || e.lo[0] > P.hi[0] || e.hi[1] < P.lo[1] || e.lo[1] > P.hi[1] || e.hi[2] < P.lo[2] || e.lo[2] > P.hi[2]);
      const inB = e => box(e, B), inA = e => box(e, A);
      const SA = A.s.filter(inB), SB = B.s.filter(inA);
      let deepest = 0, point = null;
      for (const a of SA) for (const b of SB) {
        if (a.hi[0] < b.lo[0] || a.lo[0] > b.hi[0] || a.hi[1] < b.lo[1] || a.lo[1] > b.hi[1] || a.hi[2] < b.lo[2] || a.lo[2] > b.hi[2]) continue;
        for (const [x, y] of [[a, b], [b, a]]) { const d = into(x, y); if (d > deepest) { deepest = d; point = at.slice(); } }
      }
      lastSeen.set(-pk - 1, { d: deepest, p: point });
      if (deepest > 5e-5) note(worst, `${A.name} / ${B.name}`, deepest, t, point);
    }
  }
  const posed = (p, t) => { place(p, t); return { s: p.s }; };
  // cloth points and rope beads: how far inside a part each goes (beyond its own radius, which is its thickness)
  const pointsIn = (list, kind) => {
    const out = new Map();
    for (const L of list) {
      const n = L.n, buf = new Float32Array(n * 3);
      for (let f = 0; f < frames; f++) {
        buf.set(L.data.subarray(f * n * 3, f * n * 3 + n * 3));
        const t = f / fps, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], buf[i * 3 + c]); hi[c] = Math.max(hi[c], buf[i * 3 + c]); }
        for (const p of parts) {
          if (L.exclude?.has(p.body)) continue;
          const x = poseAt(p.data, pf, pfps, t).p;
          if (x[0] + p.reach < lo[0] || x[0] - p.reach > hi[0] || x[1] + p.reach < lo[1] || x[1] - p.reach > hi[1] || x[2] + p.reach < lo[2] || x[2] - p.reach > hi[2]) continue;
          const near = [];
          for (let i = 0; i < n; i++) if (Math.hypot(buf[i * 3] - x[0], buf[i * 3 + 1] - x[1], buf[i * 3 + 2] - x[2]) <= p.reach + L.radius) near.push(i);
          if (!near.length) continue;
          const S = posed(p, t).s;
          for (const sh of S) for (const i of near) {
            const px = buf[i * 3], py = buf[i * 3 + 1], pz = buf[i * 3 + 2];
            if (px < sh.lo[0] - L.radius || px > sh.hi[0] + L.radius || py < sh.lo[1] - L.radius || py > sh.hi[1] + L.radius || pz < sh.lo[2] - L.radius || pz > sh.hi[2] + L.radius) continue;
            const d = -sh.s.f.d(qrot(sh.qi, [px - sh.c[0], py - sh.c[1], pz - sh.c[2]]));
            if (d > 5e-5) note(out, `${kind}:${L.name} / ${p.name}`, d, t, [px, py, pz]);
          }
        }
      }
    }
    return out;
  };
  const cloth = pointsIn(o.cloths ?? [], 'cloth'), ropes = pointsIn(o.ropes ?? [], 'rope');
  // (impact[1] frames of a strike: twice as many of the parts' samples (a pose and the halfway one) for each recorded frame)
  const fails = (w, per = 2 * pfps / fps) => w.depth > limit && !(w.depth <= impact[0] && w.frames <= per * impact[1] + 1);
  const pt = p => (p ? p.map(v => +v.toFixed(5)) : null);
  const rows = (m, per) => [...m.entries()].filter(([, w]) => w.depth > limit * 0.5).sort((a, b) => b[1].depth - a[1].depth).slice(0, 40)
    .map(([k, w]) => ({ pair: k, depth: +w.depth.toFixed(5), at: +w.t.toFixed(3), point: pt(w.point), from: +w.first.toFixed(3), to: +w.last.toFixed(3), fails: fails(w, per) }));
  const bad = [...[...worst.values()].filter(w => fails(w)), ...[...cloth.values(), ...ropes.values()].filter(w => fails(w, 2))];
  const deepest = [...worst.entries(), ...cloth.entries(), ...ropes.entries()].sort((a, b) => b[1].depth - a[1].depth)[0];
  return {
    ok: bad.length === 0 ? 1 : 0, limit, impact, failing: bad.length,
    worst: deepest ? { pair: deepest[0], depth: +deepest[1].depth.toFixed(5), at: +deepest[1].t.toFixed(3), point: pt(deepest[1].point) } : null,
    parts: rows(worst), cloth: rows(cloth, 2), ropes: rows(ropes, 2), poses: times.length,
  };
}
