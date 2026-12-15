// Settling things on a substrate without their passing through each other: corals, sponges, clams, anemones, fans on a
// reef; rocks on a slope; props on a floor. Each thing is an instance of a template (a mesh or a point cloud), placed by a
// position, an orientation and a scale. Its volume is a set of spheres fitted to its template (the template's points
// gathered into cells, a sphere round each cell's points), its foot the template's lowest points.
//
// Things are settled one by one, most important and biggest first. A thing on the ground is set on it: lowered or raised so
// that no point of its foot floats more than `float` above the ground nor is buried more than `bury` (a share of its height)
// below it; where the ground slopes too much for that, it is tilted toward the ground under its foot (up to `maxTilt`). Its
// spheres are then tested against the spheres of everything already settled (a spatial hash: a signed distance to what is
// already there): wherever two overlap by more than `tol` (after each one's clearance), it is relaxed: first made smaller
// (a colony that grows stops where its neighbour is), down to its least scale, then moved a little along the ground, and
// if nothing fits it is left out. Fixed things (placed by hand) go first and are never moved or shrunk.
//
// fitShape(P: Float32Array xyz, { cells, pad }) -> { spheres: [[x, y, z, r]], foot: [[x, y, z]], height, radius, min, max }
// settle(things, shapes, { ground: (x, z) -> y, tol, float, bury, maxTilt (rad), shrink, jitter, reach, seed, work })
//   things: [{ p: [x, y, z], q: [x, y, z, w] (orientation), s (scale), shape (index), priority, clearance (m), fixed,
//   minScale (share), onGround }] -> { things (each with p, q, s, kept, shrunk, moved, tilted), report }
// measure(things, shapes, { ground, tol, float, bury, limit (pairs listed, 50), work }) -> { overlaps, worst, pairs: [[i, j, depth]], floating,
//   buried }
// work (optional, an op's: geo/limits.js workCounter): its add(n) is told the work as it goes, each try at a size and place
// (eight, and one a sphere placed) and each look in the hash (one a cell, one a sphere in it); a page passes none

// ---- quaternions and vectors
const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
export const rotate = (q, v) => {
  const [x, y, z, w] = q, ix = w * v[0] + y * v[2] - z * v[1], iy = w * v[1] + z * v[0] - x * v[2], iz = w * v[2] + x * v[1] - y * v[0], iw = -x * v[0] - y * v[1] - z * v[2];
  return [ix * w + iw * -x + iy * -z - iz * -y, iy * w + iw * -y + iz * -x - ix * -z, iz * w + iw * -z + ix * -y - iy * -x];
};
// the rotation taking unit vector a to unit vector b
export const fromTo = (a, b) => {
  const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  if (d < -0.999999) { const ax = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1], c = [a[1] * ax[2] - a[2] * ax[1], a[2] * ax[0] - a[0] * ax[2], a[0] * ax[1] - a[1] * ax[0]], l = Math.hypot(...c); return [c[0] / l, c[1] / l, c[2] / l, 0]; }
  const c = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], w = 1 + d, l = Math.hypot(c[0], c[1], c[2], w);
  return [c[0] / l, c[1] / l, c[2] / l, w / l];
};
export const axisAngle = (ax, a) => { const s = Math.sin(a / 2); return [ax[0] * s, ax[1] * s, ax[2] * s, Math.cos(a / 2)]; };
export { qmul };

// ---- a template's volume as spheres, and its foot
export function fitShape(P, { cells = 4, pad = 0.03 } = {}) {
  const n = P.length / 3, min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { min[c] = Math.min(min[c], P[i * 3 + c]); max[c] = Math.max(max[c], P[i * 3 + c]); }
  const ext = max.map((v, c) => v - min[c]), big = Math.max(...ext, 1e-6), cs = big / cells, key = i => [0, 1, 2].map(c => Math.min(Math.floor((P[i * 3 + c] - min[c]) / cs), Math.max(0, Math.ceil(ext[c] / cs) - 1))).join(',');
  const groups = new Map();
  for (let i = 0; i < n; i++) { const k = key(i); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); }
  const spheres = [];
  for (const ids of groups.values()) {
    const c = [0, 0, 0]; for (const i of ids) for (let k = 0; k < 3; k++) c[k] += P[i * 3 + k] / ids.length;
    let r = 0; for (const i of ids) r = Math.max(r, Math.hypot(P[i * 3] - c[0], P[i * 3 + 1] - c[1], P[i * 3 + 2] - c[2]));
    spheres.push([c[0], c[1], c[2], r + pad * big * 0.1 + 1e-4]);
  }
  // the foot: the lowest points (a tenth of the height), their extremes round about (eight directions) and their middle
  const low = []; for (let i = 0; i < n; i++) if (P[i * 3 + 1] <= min[1] + Math.max(ext[1] * 0.1, 1e-4)) low.push(i);
  const foot = [];
  for (let k = 0; k < 8; k++) { const a = k / 8 * 2 * Math.PI, d = [Math.cos(a), Math.sin(a)]; let best = low[0], bv = -Infinity; for (const i of low) { const v = P[i * 3] * d[0] + P[i * 3 + 2] * d[1]; if (v > bv) { bv = v; best = i; } } foot.push([P[best * 3], P[best * 3 + 1], P[best * 3 + 2]]); }
  const fc = [0, 0, 0]; for (const i of low) for (let k = 0; k < 3; k++) fc[k] += P[i * 3 + k] / low.length; foot.push(fc);
  let radius = 0; for (let i = 0; i < n; i++) radius = Math.max(radius, Math.hypot(P[i * 3], P[i * 3 + 2]));
  return { spheres, foot, height: ext[1], radius, min, max };
}

// world spheres and foot of a thing
const place = (t, sh) => ({
  spheres: sh.spheres.map(([x, y, z, r]) => { const v = rotate(t.q, [x * t.s, y * t.s, z * t.s]); return [t.p[0] + v[0], t.p[1] + v[1], t.p[2] + v[2], r * t.s]; }),
  foot: sh.foot.map(f => { const v = rotate(t.q, [f[0] * t.s, f[1] * t.s, f[2] * t.s]); return [t.p[0] + v[0], t.p[1] + v[1], t.p[2] + v[2]]; }),
});

// a spatial hash of spheres: which settled thing each belongs to. Cells are keyed by a number (three 17-bit fields) while
// they fit, else by text; lists keep their insertion order, so answers do not depend on the key.
function sphereHash(cell) {
  const map = new Map(), F = 65536, W = 131072, out = [0, -1];
  let seen = 0;
  const key = (a, b, c) => (a > -F && a < F && b > -F && b < F && c > -F && c < F ? ((a + F) * W + (b + F)) * W + (c + F) : `${a},${b},${c}`);
  return {
    add(s, owner, clearance) {
      const x = s[0], y = s[1], z = s[2], r = s[3], e = [x, y, z, r, owner, clearance];
      const a0 = Math.floor((x - r) / cell), b0 = Math.floor((y - r) / cell), c0 = Math.floor((z - r) / cell), a1 = Math.floor((x + r) / cell), b1 = Math.floor((y + r) / cell), c1 = Math.floor((z + r) / cell);
      for (let a = a0; a <= a1; a++) for (let b = b0; b <= b1; b++) for (let c = c0; c <= c1; c++) { seen++; const k = key(a, b, c), l = map.get(k); if (l) l.push(e); else map.set(k, [e]); }
    },
    // the cells and spheres looked at since the last call
    looked() { const k = seen; seen = 0; return k; },
    // the deepest overlap of a sphere with anything else's (its clearance and theirs taken), and whose: [depth, owner] in an
    // array reused by the next call. Given tol, only depths above it are asked for: a sphere too far away to overlap by
    // more than tol is passed over on its squared distance (with room to spare for rounding), so the answer is exact
    // whenever it is above tol, and otherwise some depth at or below tol.
    deepest(s, clearance, self, tol = -Infinity) {
      const x = s[0], y = s[1], z = s[2], r = s[3], bound = tol > -Infinity; let worst = -Infinity, who = -1;
      const a0 = Math.floor((x - r) / cell), b0 = Math.floor((y - r) / cell), c0 = Math.floor((z - r) / cell), a1 = Math.floor((x + r) / cell), b1 = Math.floor((y + r) / cell), c1 = Math.floor((z + r) / cell);
      for (let a = a0; a <= a1; a++) for (let b = b0; b <= b1; b++) for (let c = c0; c <= c1; c++) {
        seen++; const list = map.get(key(a, b, c)); if (!list) continue;
        seen += list.length;
        for (let q = 0; q < list.length; q++) {
          const o = list[q]; if (o[4] === self) continue;
          const dx = x - o[0], dy = y - o[1], dz = z - o[2], reach = r + o[3] + Math.max(clearance, o[5]);
          if (bound) { const lim = reach - tol; if (lim <= 0 || dx * dx + dy * dy + dz * dz > lim * lim * (1 + 1e-9) + 1e-12) continue; }   // cannot overlap by more than tol
          const d = reach - Math.hypot(dx, dy, dz); if (d > worst) { worst = d; who = o[4]; }
        }
      }
      out[0] = worst; out[1] = who;
      return out;
    },
  };
}

const rng = seed => { let s = (seed >>> 0) || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; };

// set a thing on the ground: the height that keeps its foot neither floating nor buried, tilting it toward the ground under
// its foot if it must. Returns false if it cannot be set there.
function setOnGround(t, sh, ground, o) {
  const fit = () => {
    const foot = place(t, sh).foot, lift = foot.map(f => f[1] - t.p[1]), g = foot.map(f => ground(f[0], f[2]));
    // p.y between: no point buried deeper than bury, none floating higher than float
    const bury = o.bury * sh.height * t.s, lo = Math.max(...g.map((gi, i) => gi - lift[i])) - bury, hi = Math.min(...g.map((gi, i) => gi - lift[i])) + o.float;
    return { lo, hi, foot, g };
  };
  let f = fit();
  if (f.lo > f.hi && o.maxTilt > 0) {
    // the ground under the foot as a plane (least squares), the thing's up turned toward its normal (up to maxTilt)
    const fp = f.foot.map((p, i) => [p[0], f.g[i], p[2]]), m = fp.reduce((a, p) => [a[0] + p[0] / fp.length, a[1] + p[1] / fp.length, a[2] + p[2] / fp.length], [0, 0, 0]);
    let sxx = 0, sxz = 0, szz = 0, sxy = 0, szy = 0; for (const p of fp) { const x = p[0] - m[0], z = p[2] - m[2], y = p[1] - m[1]; sxx += x * x; sxz += x * z; szz += z * z; sxy += x * y; szy += z * y; }
    const det = sxx * szz - sxz * sxz;
    if (Math.abs(det) > 1e-9) {
      const a = (sxy * szz - szy * sxz) / det, b = (szy * sxx - sxy * sxz) / det, nrm = [-a, 1, -b], l = Math.hypot(...nrm), n = nrm.map(v => v / l);
      const up = rotate(t.q, [0, 1, 0]), ang = Math.acos(Math.min(1, Math.max(-1, up[0] * n[0] + up[1] * n[1] + up[2] * n[2])));
      if (ang > 1e-4) {
        const turn = fromTo(up, n), k = Math.min(1, o.maxTilt / ang), part = slerpId(turn, k);
        t.q = qmul(part, t.q); t.tilted = true; f = fit();
      }
    }
  }
  if (f.lo > f.hi + 1e-6) return false;
  const embed = o.embed * sh.height * t.s;
  t.p[1] = Math.min(Math.max(f.lo + (f.hi - f.lo) * 0.5 - embed, f.lo), f.hi);
  return true;
}
// a share of a rotation (from the identity)
function slerpId(q, k) { const w = Math.min(1, Math.max(-1, q[3])), a = Math.acos(w) * k, s = Math.sin(Math.acos(w)); if (s < 1e-6) return [0, 0, 0, 1]; const f = Math.sin(a) / s; return [q[0] * f, q[1] * f, q[2] * f, Math.cos(a)]; }

export function settle(things, shapes, o = {}) {
  const opt = { tol: o.tol ?? 0.01, float: o.float ?? 0.03, bury: o.bury ?? 0.15, embed: o.embed ?? 0.03, maxTilt: o.maxTilt ?? 0.6, shrink: o.shrink ?? 0.88, jitter: o.jitter ?? 6, reach: o.reach ?? 0.35, ground: o.ground ?? null, work: o.work ?? null };
  const work = opt.work;
  const rand = rng(o.seed ?? 1);
  const maxR = Math.max(...shapes.map(sh => Math.max(...sh.spheres.map(s => s[3])))) * Math.max(...things.map(t => t.s ?? 1), 1);
  const hash = sphereHash(Math.max(maxR, 0.05));
  const order = things.map((t, i) => i).sort((a, b) => ((things[b].fixed ? 1e9 : 0) + (things[b].priority ?? 0) * 1e3 + (things[b].s ?? 1) * shapes[things[b].shape ?? 0].radius) - ((things[a].fixed ? 1e9 : 0) + (things[a].priority ?? 0) * 1e3 + (things[a].s ?? 1) * shapes[things[a].shape ?? 0].radius));
  const rep = { candidates: things.length, kept: 0, rejected: 0, shrunk: 0, moved: 0, tilted: 0, fixed: 0 };
  for (const i of order) {
    const t0 = things[i], sh = shapes[t0.shape ?? 0], clr = t0.clearance ?? 0;
    const base = { p: t0.p.slice(), q: (t0.q ?? [0, 0, 0, 1]).slice(), s: t0.s ?? 1 };
    let done = null;
    if (t0.fixed) { done = { ...base }; rep.fixed++; }
    else {
      const minS = base.s * (t0.minScale ?? 0.55), ongr = (t0.onGround ?? !!opt.ground) && opt.ground;
      const tries = [[0, 0]]; for (let k = 0; k < opt.jitter; k++) { const a = rand() * 2 * Math.PI, r = (0.3 + 0.7 * rand()) * opt.reach * sh.radius * base.s; tries.push([Math.cos(a) * r, Math.sin(a) * r]); }
      outer: for (const [ox, oz] of tries) {
        for (let s = base.s; s >= minS - 1e-9; s *= opt.shrink) {
          // (every try counts, one that cannot stand where it is too: a least scale of 0 shrinks without end)
          if (work) work.add(8 + sh.spheres.length + hash.looked());
          const t = { p: [base.p[0] + ox, base.p[1], base.p[2] + oz], q: base.q.slice(), s, tilted: false };
          if (ongr) { if (!setOnGround(t, sh, opt.ground, opt)) continue; }
          else if (ox || oz) continue;   // (things on a mesh, not the ground, are not moved)
          const w = place(t, sh);
          let bad = false; for (const sp of w.spheres) { if (hash.deepest(sp, clr, i, opt.tol)[0] > opt.tol) { bad = true; break; } }
          if (bad) continue;
          done = t; if (s < base.s - 1e-9) rep.shrunk++; if (ox || oz) rep.moved++; if (t.tilted) rep.tilted++;
          break outer;
        }
      }
    }
    if (!done) { things[i].kept = false; rep.rejected++; continue; }
    Object.assign(things[i], { p: done.p, q: done.q, s: done.s, kept: true, shrunk: done.s / base.s, moved: done.p[0] !== base.p[0] || done.p[2] !== base.p[2], tilted: !!done.tilted });
    for (const sp of place(things[i], sh).spheres) hash.add(sp, i, clr);
    if (work) work.add(hash.looked());
    rep.kept++;
  }
  return { things, report: { ...rep, ...measure(things.filter(t => t.kept), shapes, opt) } };
}

// how well a set of things sits: pairs of things whose spheres overlap by more than tol (each pair once, its deepest),
// things whose foot floats above the ground or is buried past their base
export function measure(things, shapes, o = {}) {
  const tol = o.tol ?? 0.01, maxR = Math.max(0.05, ...shapes.map(sh => Math.max(...sh.spheres.map(s => s[3])))) * Math.max(1, ...things.map(t => t.s ?? 1));
  const hash = sphereHash(maxR), placed = things.map(t => place(t, shapes[t.shape ?? 0]));
  placed.forEach((w, i) => { for (const sp of w.spheres) hash.add(sp, i, 0); });
  if (o.work) o.work.add(hash.looked());
  const pairs = new Map();
  // (two fixed things overlapping are the author's doing: not counted)
  placed.forEach((w, i) => { for (const sp of w.spheres) { const [d, j] = hash.deepest(sp, 0, i, tol); if (j >= 0 && d > tol && !(things[i].fixed && things[j].fixed)) { const k = i < j ? `${i},${j}` : `${j},${i}`; pairs.set(k, Math.max(pairs.get(k) ?? 0, d)); } } if (o.work) o.work.add(hash.looked()); });
  let floating = 0, buried = 0;
  if (o.ground) things.forEach((t, i) => {
    if (t.onGround === false || t.onGround === 0) return;
    const sh = shapes[t.shape ?? 0], g = placed[i].foot.map(f => [f[1], o.ground(f[0], f[2])]);
    if (g.some(([y, gy]) => y - gy > (o.float ?? 0.03) + 1e-3)) floating++;
    if (g.some(([y, gy]) => gy - y > (o.bury ?? 0.15) * sh.height * (t.s ?? 1) + 1e-3)) buried++;
  });
  const list = [...pairs.entries()].map(([k, d]) => [...k.split(',').map(Number), d]).sort((a, b) => b[2] - a[2]);
  return { overlaps: list.length, worst: list[0]?.[2] ?? 0, pairs: list.slice(0, o.limit ?? 50), floating, buried };
}
