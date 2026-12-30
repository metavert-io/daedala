// Hair as strand-edged cards: an atlas of card textures (each a fringe of single hairs, dense at the root and thinning to
// uneven tips), cards grown from a scalp (or a hair shell) along a flow, lying on the head and lifting a little off it, and
// a ponytail (cards round a hanging tail, gathered at its tie). Each card carries its strands' direction as a tangent, so a
// hair material can light it along the strands (two highlights, as hair has), and how far along the hair each point is
// (0 at the root, 1 at the tip), for a darker root and for motion that grows toward the tips. Plain JavaScript,
// browser-safe, deterministic.
//
//   strandAtlas({ width, height, cards, strands, seed, locks, gather, curl }) -> { width, height, data (RGBA8), cards }
//     card k fills u in [k / cards, (k + 1) / cards], v from 0 (root) to 1 (tip); alpha: the hairs' coverage (a strand a
//     texel or two wide, each with its own length and a little wave); red: each hair's own shade (0.5 is the mean); green:
//     how far along (0 root .. 1 tip); blue: each hair's own number. gather (0..1): the hairs drawn together toward the tips in
//     `locks` locks a card, as wet hair's are; curl: { across (a share of the card's width), turns }: each hair in coils
//   hairCards(surface, opts) -> mesh
//     surface: { positions, index, normals? } (triangles to grow from: a scalp, a hair shell); opts: { count, where(p, n)
//     -> 0..1 (how many grow here), flow(p, n) -> [x, y, z] (which way they lie; made tangent to the surface), length:
//     metres or (p) => metres, width (m, a card's width at its root), segments, lift (how far a tip stands off, as a
//     fraction of its length), bend (the head's radius, for curving them onto it), offset (m off the surface at the root),
//     twist (radians a card may turn about its length), seed, cards (the atlas's card count), uvRow: [v0, v1] }
//   ponytail({ path, radius, cards, segments, seed, length, gather, atlasCards }) -> mesh with tie: { positions, normals,
//     index } (an elastic round the gathered root). path: points from the tie down the tail (it is followed, resampled).
//   mesh: { positions, normals, tangents (x 4), uvs, index, along (0 root .. 1 tip), root (each vertex's card root,
//     x 3), cards }
//   turnCards(rest, along, out, { pivot, axis, angle, ramp, sway, stride }) -> out: cards turned about a pivot (a
//     ponytail about its tie) by angle round a unit axis, the turn growing from 0 at along ramp[0] to all of it at
//     ramp[1] (the tie holds the root), and moved by sway x along^1.5; for positions (stride 3), or directions (normals,
//     tangents: pivot null, no sway; stride 4 keeps each fourth value). A page calls it each frame on the rest positions,
//     in the bind space, before skinning carries the cards with their bone
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]);
const nrm = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const rotAbout = (v, k, a) => { const c = Math.cos(a), s = Math.sin(a), kv = cross(k, v), kd = dot(k, v); return [0, 1, 2].map(i => v[i] * c + kv[i] * s + k[i] * kd * (1 - c)); };
export function mulberry(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

export function strandAtlas({ width = 1024, height = 512, cards = 8, strands = 70, seed = 7, locks = 3, gather = 0, curl = null } = {}) {
  const data = new Uint8Array(width * height * 4), cov = new Float32Array(width * height), shade = new Float32Array(width * height), id = new Uint8Array(width * height);
  const rnd = mulberry(seed), cw = width / cards;
  for (let k = 0; k < cards; k++) {
    for (let s = 0; s < strands; s++) {
      // (a hair: where it sits across the card, how long it is, how wide, its wave)
      const x0 = (k + 0.04 + 0.92 * rnd()) * cw, end = 0.55 + 0.45 * Math.pow(rnd(), 0.6), start = rnd() * 0.04;
      const w = 0.7 + 0.9 * rnd(), amp = (0.4 + 2.2 * rnd()) * cw / 128, fr = 3 + 6 * rnd(), ph = rnd() * 6.28, sh = 0.2 + 0.6 * rnd(), sid = Math.floor(rnd() * 255);
      const drift = (rnd() - 0.5) * cw * 0.12, lock = (k + (s % locks + 0.5) / locks) * cw, coil = curl ? curl.across * cw : 0, turns = curl ? 2 * Math.PI * curl.turns * (0.8 + 0.4 * sh) : 0;
      for (let y = Math.floor(start * height); y < Math.ceil(end * height); y++) {
        const v = y / height, taper = 1 - Math.max(0, (v - (end - 0.2)) / 0.2), xf = x0 + amp * Math.sin(v * fr + ph) + drift * v + (coil ? coil * Math.sin(v * turns + ph) : 0), xc = gather ? xf + (lock - xf) * gather * Math.pow(v / end, 1.3) : xf, hw = w * Math.max(0.25, taper) * 0.5 + 0.35;
        for (let x = Math.max(Math.floor(k * cw), Math.floor(xc - hw - 1)); x <= Math.min(Math.ceil((k + 1) * cw) - 1, Math.ceil(xc + hw + 1)); x++) {
          const c = Math.max(0, Math.min(1, hw + 0.5 - Math.abs(x + 0.5 - xc))) * Math.min(1, taper * 1.4 + 0.15), o = y * width + x;
          if (c > cov[o]) { shade[o] = sh; id[o] = sid; }
          cov[o] = Math.min(1, cov[o] + c * (1 - cov[o] * 0.5));
        }
      }
    }
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const o = y * width + x;
    data[o * 4] = Math.round(shade[o] * 255); data[o * 4 + 1] = Math.round(y / (height - 1) * 255); data[o * 4 + 2] = id[o]; data[o * 4 + 3] = Math.round(Math.min(1, cov[o]) * 255);
  }
  return { width, height, data, cards };
}

// a triangle mesh's area-weighted samples (with each one's normal), keeping those `where` allows
function samplePoints(surface, count, where, rnd) {
  const P = surface.positions, I = surface.index, nT = I.length / 3, areas = new Float64Array(nT);
  const N = surface.normals ?? null;
  let tot = 0;
  for (let t = 0; t < nT; t++) { const a = I[t * 3], b = I[t * 3 + 1], c = I[t * 3 + 2]; const e1 = [P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]], e2 = [P[c * 3] - P[a * 3], P[c * 3 + 1] - P[a * 3 + 1], P[c * 3 + 2] - P[a * 3 + 2]]; areas[t] = len(cross(e1, e2)) / 2; tot += areas[t]; }
  const cdf = new Float64Array(nT); let acc = 0; for (let t = 0; t < nT; t++) { acc += areas[t] / tot; cdf[t] = acc; }
  const out = [];
  for (let tries = 0; out.length < count && tries < count * 40; tries++) {
    const r = rnd(); let lo = 0, hi = nT - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (cdf[m] < r) lo = m + 1; else hi = m; }
    const t = lo, ia = I[t * 3], ib = I[t * 3 + 1], ic = I[t * 3 + 2];
    let u = rnd(), v = rnd(); if (u + v > 1) { u = 1 - u; v = 1 - v; }
    const pt = i => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]], A = pt(ia), B = pt(ib), C = pt(ic);
    const p = add(add(A, sub(B, A), u), sub(C, A), v);
    let n = N ? nrm(add(add([N[ia * 3], N[ia * 3 + 1], N[ia * 3 + 2]].map(x => x * (1 - u - v)), [N[ib * 3], N[ib * 3 + 1], N[ib * 3 + 2]], u), [N[ic * 3], N[ic * 3 + 1], N[ic * 3 + 2]], v)) : nrm(cross(sub(B, A), sub(C, A)));
    const w = where ? where(p, n) : 1;
    if (w <= 0 || rnd() > w) continue;
    out.push({ p, n });
  }
  return out;
}

function meshOut() {
  const P = [], N = [], T = [], UV = [], A = [], R = [], I = [];
  return { P, N, T, UV, A, R, I, done(extra = {}) { return { positions: Float32Array.from(P), normals: Float32Array.from(N), tangents: Float32Array.from(T), uvs: Float32Array.from(UV), along: Float32Array.from(A), root: Float32Array.from(R), index: Uint32Array.from(I), ...extra }; } };
}
// one card: a ribbon through `pts` (root first), `side` its width axis at each point, `width` at each point
function ribbon(o, pts, side, width, normal, col, cards, rootP, uvRow = [0, 1]) {
  const base = o.P.length / 3, S = pts.length - 1;
  for (let j = 0; j <= S; j++) {
    const t = j / S, tg = nrm(sub(pts[Math.min(S, j + 1)], pts[Math.max(0, j - 1)]));
    for (const x of [0, 1]) {
      const p = add(pts[j], side[j], (x - 0.5) * width[j]);
      o.P.push(...p); o.N.push(...normal[j]); o.T.push(...tg, 1);
      o.UV.push((col + 0.02 + 0.96 * x) / cards, uvRow[0] + (uvRow[1] - uvRow[0]) * t); o.A.push(t); o.R.push(...rootP);
    }
  }
  for (let j = 0; j < S; j++) { const a = base + j * 2; o.I.push(a, a + 1, a + 3, a, a + 3, a + 2); }
}

export function hairCards(surface, { count = 400, where = null, flow = (p, n) => [0, -1, 0], length = 0.025, width = 0.006, segments = 4, lift = 0.12, bend = 0.09, offset = 0.0012, twist = 0.35, seed = 3, cards = 8, uvRow = [0, 1], droop = 0 } = {}) {
  const rnd = mulberry(seed), o = meshOut();
  for (const { p, n } of samplePoints(surface, count, where, rnd)) {
    let d = flow(p, n); d = sub(d, n.map(x => x * dot(d, n))); if (len(d) < 1e-6) continue; d = nrm(d);
    const L = (typeof length === 'function' ? length(p, n) : length) * (0.75 + 0.5 * rnd()); if (L <= 0) continue;
    // (spread a little about the flow, so neighbours do not lie exactly parallel)
    d = rotAbout(d, n, (rnd() - 0.5) * 0.5);
    const side0 = rotAbout(nrm(cross(n, d)), d, (rnd() - 0.5) * 2 * twist), pts = [], side = [], wid = [], nn = [];
    for (let j = 0; j <= segments; j++) {
      const t = j / segments, s = t * L, a = s / bend;
      // (following the head's curve, lifting off it toward the tip, and drooping under its weight)
      let q = add(add(p, d, bend * Math.sin(a)), n, offset - bend * (1 - Math.cos(a)) + L * lift * Math.pow(t, 1.5));
      if (droop) q = add(q, [0, -1, 0], droop * L * t * t);
      pts.push(q); side.push(side0); wid.push(width * (1 - 0.35 * t)); nn.push(nrm(add(n, d, -Math.sin(a) * 0.6)));
    }
    ribbon(o, pts, side, wid, nn, Math.floor(rnd() * cards), cards, p, uvRow);
  }
  return o.done({ cards });
}

export function ponytail({ path, radius = (t) => 0.012 + 0.016 * Math.sin(Math.PI * Math.min(1, t * 1.6)) * (1 - 0.55 * t), cards = 20, segments = 10, seed = 5, gather = 0.011, atlasCards = 8, uvRow = [0, 1] } = {}) {
  const rnd = mulberry(seed), o = meshOut();
  // (the path resampled evenly; a frame along it that does not twist)
  const L = []; let tot = 0; for (let i = 0; i < path.length - 1; i++) { L.push(len(sub(path[i + 1], path[i]))); tot += L[L.length - 1]; }
  const at = s => { let d = s * tot; for (let i = 0; i < L.length; i++) { if (d <= L[i] || i === L.length - 1) return add(path[i], sub(path[i + 1], path[i]), Math.min(1, d / (L[i] || 1))); d -= L[i]; } return path[path.length - 1]; };
  const S = segments, C = [], Tg = [];
  for (let j = 0; j <= S; j++) C.push(at(j / S));
  for (let j = 0; j <= S; j++) Tg.push(nrm(sub(C[Math.min(S, j + 1)], C[Math.max(0, j - 1)])));
  let u = nrm(cross(Tg[0], Math.abs(Tg[0][0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])); const U = [];
  for (let j = 0; j <= S; j++) { u = nrm(sub(u, Tg[j].map(x => x * dot(u, Tg[j])))); U.push(u); }
  for (let k = 0; k < cards; k++) {
    const inner = k >= cards * 0.75, phi = (k / cards) * Math.PI * 2 + rnd() * 0.4, Lk = 0.78 + 0.22 * rnd();
    const pts = [], side = [], wid = [], nn = [];
    for (let j = 0; j <= S; j++) {
      const t = (j / S) * Lk, jj = Math.min(S, Math.round(t * S)), T = Tg[jj], uu = U[jj], vv = cross(T, uu);
      const r = (inner ? 0.45 : 1) * radius(t) * (0.85 + 0.3 * rnd() * (j > 0 ? 1 : 0)), dir = add(uu.map(x => x * Math.cos(phi)), vv, Math.sin(phi));
      const c = at(t);
      pts.push(add(c, dir, j === 0 ? gather * (inner ? 0.4 : 0.9) : r)); side.push(nrm(cross(T, dir)));
      wid.push((j === 0 ? gather * 2.2 : 2 * Math.PI * Math.max(r, gather) / cards * 2.4) * (inner ? 0.8 : 1) * (1 - 0.5 * (t / Lk) ** 3));
      nn.push(dir);
    }
    ribbon(o, pts, side, wid, nn, Math.floor(rnd() * atlasCards), atlasCards, C[0], uvRow);
  }
  // the tie: a band round the gathered root
  const tie = { P: [], I: [] }, ring = 20, tube = 8, T0 = Tg[0], u0 = U[0], v0 = cross(T0, u0), R0 = gather + 0.0018, rt = 0.0024;
  for (let i = 0; i <= ring; i++) for (let j = 0; j <= tube; j++) {
    const a = i / ring * Math.PI * 2, b = j / tube * Math.PI * 2, dir = add(u0.map(x => x * Math.cos(a)), v0, Math.sin(a));
    tie.P.push(...add(add(add(C[0], T0, 0.004), dir, R0 + rt * Math.cos(b)), T0, rt * Math.sin(b) * 1.4));
  }
  for (let i = 0; i < ring; i++) for (let j = 0; j < tube; j++) { const a = i * (tube + 1) + j, b = a + tube + 1; tie.I.push(a, b, a + 1, a + 1, b, b + 1); }
  const tieN = new Float32Array(tie.P.length);
  for (let i = 0; i <= ring; i++) for (let j = 0; j <= tube; j++) { const k = i * (tube + 1) + j, a = i / ring * Math.PI * 2, b = j / tube * Math.PI * 2, dir = add(u0.map(x => x * Math.cos(a)), v0, Math.sin(a)), nv = nrm(add(dir.map(x => x * Math.cos(b)), T0, Math.sin(b))); tieN.set(nv, k * 3); }
  return o.done({ cards, tie: { positions: Float32Array.from(tie.P), normals: tieN, index: Uint32Array.from(tie.I) }, centre: C });
}

export function turnCards(rest, along, out, { pivot = null, axis = [1, 0, 0], angle = 0, ramp = [0, 0.35], sway = null, stride = 3 } = {}) {
  const n = along.length, k = axis, [r0, r1] = ramp;
  for (let v = 0; v < n; v++) {
    const o = v * stride, a = along[v], u = Math.max(0, Math.min(1, (a - r0) / Math.max(1e-6, r1 - r0))), t = angle * u * u * (3 - 2 * u);
    let x = rest[o], y = rest[o + 1], z = rest[o + 2];
    if (pivot) { x -= pivot[0]; y -= pivot[1]; z -= pivot[2]; }
    const c = Math.cos(t), s = Math.sin(t), d = k[0] * x + k[1] * y + k[2] * z;
    let X = x * c + (k[1] * z - k[2] * y) * s + k[0] * d * (1 - c), Y = y * c + (k[2] * x - k[0] * z) * s + k[1] * d * (1 - c), Z = z * c + (k[0] * y - k[1] * x) * s + k[2] * d * (1 - c);
    if (pivot) { X += pivot[0]; Y += pivot[1]; Z += pivot[2]; if (sway) { const w = Math.pow(Math.max(0, a), 1.5); X += sway[0] * w; Y += sway[1] * w; Z += sway[2] * w; } }
    out[o] = X; out[o + 1] = Y; out[o + 2] = Z;
    if (stride === 4) out[o + 3] = rest[o + 3];
  }
  return out;
}
