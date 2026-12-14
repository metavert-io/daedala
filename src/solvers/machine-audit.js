// The interpenetration audit of a machine's run: does anything pass through anything else? Over every recorded frame and
// halfway between (where a page blends the tracks), every part's colliders (with collideAsDrawn, what it is drawn as) are
// posed from the run's tracks and tested against every other part's with Rapier's contact query; cloth points and rope
// beads against the parts too. Pairs made to touch (joined: a pin in its bracket, gears in mesh, two bodies a joint joins)
// are left out. A pair deeper than `limit` fails, unless it is a hard strike's dent: no deeper than impact[0] for no more
// than impact[1] frames. Plain JavaScript on the Rapier module.
//
// auditRun(R, { parts: [{ name, body, kind, shapes, data (Float32Array 7 per frame) }], frames, fps, joined: Set('a|b'),
//   cloths: [{ name, n, frames (Float32Array), exclude: Set(body), radius }], ropes: [{ name, n, data, exclude, radius }],
//   limit, impact }) -> { ok, limit, worst, parts: [...], cloth: [...], ropes: [...] }
const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const qrot = (q, v) => { const u = [q[0], q[1], q[2]], c = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], t = c(u, v).map(x => x * 2), w = c(u, t); return [v[0] + t[0] * q[3] + w[0], v[1] + t[1] * q[3] + w[1], v[2] + t[2] * q[3] + w[2]]; };
import { hullPlanes, hullDistance } from './hull.js';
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
  const planes = s.hull ? hullPlanes(Array.from({ length: s.hull.length / 3 }, (_, i) => [s.hull[i * 3], s.hull[i * 3 + 1], s.hull[i * 3 + 2]])) : null;
  return { shape: d.shape, at: (s.hull || s.mesh) ? [0, 0, 0] : at, q: (s.hull || s.mesh) ? [0, 0, 0, 1] : q, r, mesh: !!s.mesh, planes, ball: s.sphere !== undefined ? s.sphere : null };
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
  const { frames, fps, limit = 0.003, impact = [0.004, 3] } = o, joined = o.joined ?? new Set();
  const parts = o.parts.map((p, k) => {
    const shapes = p.shapes.map(s => shapeOf(R, s)).filter(Boolean);
    let moving = false; const d = p.data;
    for (let f = 1; f < frames && !moving; f++) for (let c = 0; c < 7; c++) if (Math.abs(d[f * 7 + c] - d[c]) > 1e-7) { moving = true; break; }
    const reach = shapes.reduce((a, s) => Math.max(a, Math.hypot(...s.at) + s.r), 0);
    return { ...p, k, shapes, moving, reach };
  }).filter(p => p.shapes.length);
  const times = [];
  for (let f = 0; f < frames; f++) { times.push(f / fps); if (f + 1 < frames) times.push((f + 0.5) / fps); }
  const posed = (p, t) => { const { p: x, q } = poseAt(p.data, frames, fps, t); return { x, q, s: p.shapes.map(s => ({ s, c: qrot(q, s.at).map((v, i) => v + x[i]), q: qmul(q, s.q) })) }; };
  const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const isJoined = (A, B) => joined.has(pairKey(A.body, B.body)) || joined.has(pairKey(A.name, B.name)) || joined.has(pairKey(A.body, B.name)) || joined.has(pairKey(A.name, B.body));
  const worst = new Map();
  const note = (map, key, depth, t) => { const w = map.get(key) ?? { depth: 0, t, first: t, last: t, frames: 0 }; if (depth > w.depth) { w.depth = depth; w.t = t; } if (depth > limit) { if (!w.over) w.first = t; w.over = true; w.last = t; w.frames++; } map.set(key, w); };
  for (const t of times) {
    const P = parts.map(p => ({ p, at: poseAt(p.data, frames, fps, t).p }));
    let cache = new Map();
    const get = p => { let v = cache.get(p.k); if (!v) cache.set(p.k, v = posed(p, t)); return v; };
    for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) {
      const A = P[i].p, B = P[j].p;
      if (!A.moving && !B.moving && t > 0) continue;   // (two still parts: as they were at the start)
      if (A.body === B.body && !(A.piece >= 0 && o.piecesApart !== false)) continue;   // (a breakable body's pieces, once apart, are checked)
      if (isJoined(A, B)) continue;
      const da = P[i].at, db = P[j].at;
      if (Math.hypot(da[0] - db[0], da[1] - db[1], da[2] - db[2]) > A.reach + B.reach) continue;
      const SA = get(A).s, SB = get(B).s;
      let deepest = 0;
      for (const a of SA) for (const b of SB) {
        if (a.s.mesh && b.s.mesh) continue;
        if (Math.hypot(a.c[0] - b.c[0], a.c[1] - b.c[1], a.c[2] - b.c[2]) > a.s.r + b.s.r) continue;
        // (a ball against a hull: from the hull's planes; Rapier's contact goes wrong for some small flat hulls)
        const hb = a.s.planes && b.s.ball !== null ? [a, b] : b.s.planes && a.s.ball !== null ? [b, a] : null;
        if (hb) { const [h, bl] = hb, lp = qrot([-h.q[0], -h.q[1], -h.q[2], h.q[3]], [bl.c[0] - h.c[0], bl.c[1] - h.c[1], bl.c[2] - h.c[2]]), d = bl.s.ball - hullDistance(h.s.planes, lp).d; if (d > deepest) deepest = d; continue; }
        const [x, y] = a.s.mesh ? [b, a] : [a, b];
        const hit = x.s.shape.contactShape({ x: x.c[0], y: x.c[1], z: x.c[2] }, { x: x.q[0], y: x.q[1], z: x.q[2], w: x.q[3] }, y.s.shape, { x: y.c[0], y: y.c[1], z: y.c[2] }, { x: y.q[0], y: y.q[1], z: y.q[2], w: y.q[3] }, 0);
        if (hit && -hit.distance > deepest) deepest = -hit.distance;
      }
      if (deepest > 5e-5) note(worst, `${A.name} / ${B.name}`, deepest, t);
    }
  }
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
          const x = poseAt(p.data, frames, fps, t).p;
          if (x[0] + p.reach < lo[0] || x[0] - p.reach > hi[0] || x[1] + p.reach < lo[1] || x[1] - p.reach > hi[1] || x[2] + p.reach < lo[2] || x[2] - p.reach > hi[2]) continue;
          const near = [];
          for (let i = 0; i < n; i++) if (Math.hypot(buf[i * 3] - x[0], buf[i * 3 + 1] - x[1], buf[i * 3 + 2] - x[2]) <= p.reach + L.radius) near.push(i);
          if (!near.length) continue;
          const S = posed(p, t).s;
          for (const sh of S) for (const i of near) {
            const px = buf[i * 3], py = buf[i * 3 + 1], pz = buf[i * 3 + 2];
            if (Math.hypot(px - sh.c[0], py - sh.c[1], pz - sh.c[2]) > sh.s.r + L.radius) continue;
            if (sh.s.planes) { const lp = qrot([-sh.q[0], -sh.q[1], -sh.q[2], sh.q[3]], [px - sh.c[0], py - sh.c[1], pz - sh.c[2]]), h = hullDistance(sh.s.planes, lp); if (-h.d > 5e-5) note(out, `${kind}:${L.name} / ${p.name}`, -h.d, t); continue; }
            const pr = sh.s.shape.projectPoint({ x: sh.c[0], y: sh.c[1], z: sh.c[2] }, { x: sh.q[0], y: sh.q[1], z: sh.q[2], w: sh.q[3] }, { x: px, y: py, z: pz }, false);
            if (!pr || !pr.isInside) continue;
            const d = Math.hypot(pr.point.x - px, pr.point.y - py, pr.point.z - pz);
            if (d > 5e-5) note(out, `${kind}:${L.name} / ${p.name}`, d, t);
          }
        }
      }
    }
    return out;
  };
  const cloth = pointsIn(o.cloths ?? [], 'cloth'), ropes = pointsIn(o.ropes ?? [], 'rope');
  const fails = w => w.depth > limit && !(w.depth <= impact[0] && w.frames <= 2 * impact[1] + 1);
  const rows = m => [...m.entries()].filter(([, w]) => w.depth > limit * 0.5).sort((a, b) => b[1].depth - a[1].depth).slice(0, 40)
    .map(([k, w]) => ({ pair: k, depth: +w.depth.toFixed(5), at: +w.t.toFixed(3), from: +w.first.toFixed(3), to: +w.last.toFixed(3), fails: fails(w) }));
  const all = [...worst.values(), ...cloth.values(), ...ropes.values()], bad = all.filter(fails);
  const deepest = [...worst.entries(), ...cloth.entries(), ...ropes.entries()].sort((a, b) => b[1].depth - a[1].depth)[0];
  return {
    ok: bad.length === 0 ? 1 : 0, limit, impact, failing: bad.length,
    worst: deepest ? { pair: deepest[0], depth: +deepest[1].depth.toFixed(5), at: +deepest[1].t.toFixed(3) } : null,
    parts: rows(worst), cloth: rows(cloth), ropes: rows(ropes), poses: times.length,
  };
}
