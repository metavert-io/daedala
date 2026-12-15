// stone: natural garden stones, one per point; reduce: fewer triangles with the same shape.
//
// A stone is made the way a garden stone came to be. A round blank is chipped against random planes (the flat faces of split
// rock) and lumped with noise at several scales (hollows, creases, faint bedding), then meshed again at its real size in
// triangles of one size all over, and weathered round (Taubin smoothing). Then it takes the breaks that never wore round:
//   splits    slabs split off its sides, each a set depth in from the furthest the stone reaches there; some stop at a
//             shelf part way up (a shoulder); a tall stone's head breaks on a slant
//   bedding   the stone is built of layers tilted its own way; each layer stands a little in or out of its neighbours, so
//             the sides step in ledges (the mesh is cut along every joint first, so each ledge has a row of points at its
//             top and its foot) and a split across the layers is a stair
//   chips     flakes knocked off whatever still sticks out
// A stone can also be dressed by a mason (`dress`): its front split to a rough plane that leans back (bedding standing out of
// it as thin ledges, its edges chipped), its top cut level, and channels cut across its top for water to leave by, their
// lip worn round where the water turns over: a waterfall's water-falling stone, a stone cut to sit against a step.
// Below its middle the sides are drawn straight down (no rim overhangs the ground it is set in). Then the mesh is thinned
// (quadric error: flat faces lose triangles, edges keep them), and every edge that turns more than `cusp` degrees is drawn
// sharp (a normal per corner: the points are split there). Each point says how sharp an edge or how deep a crease it sits on
// (`edge`), and each stone the way its layers face (`layer`) and a number of its own (`own`): what a page needs to draw the
// stone close to (worn rims, dirt in the creases, fine joints along the layers, lichen).
import { Geometry } from '../geo/geometry.js';
import { codeHelpers } from './code.js';
import { triangulate } from '../geo/geometry.js';
import * as M from '../geo/trimesh.js';
import * as SH from './shapes.js';
import { GEO_LIMITS, nodeMemory, overLimit, plannedFits, workCounter } from '../geo/limits.js';

export const STONE_KINDS = { boulder: 0, tall: 1, flat: 2, step: 3, pebble: 4, block: 5 };
// A stone's work in point passes (what one round of weathering costs a point: a pass over its neighbours, there and back,
// some 30 ns), measured part by part: each point its even mesh places (every point again as the mesh is evened out); a
// round of weathering; the breaks (the layers cut and stepped, the splits and chips, an eighth of a pass for each split
// twice and each chip three times); straightening; the mason's (and a pass for each of its chips); and what the op does
// after (the curvature, the thinning and the split along sharp edges): each a point of the stone. A stone of more points
// than fit the caches costs more a point: past placedBig placings each placing counts placed / placedBig times, and past
// pointsBig points every pass over them points / pointsBig times. (WORK_LIMITS.stone)
// One stone's working arrays (its outline's bins, the points moved, cut or stood back, the breaks' and chips' reach, its
// curvature): each stone's are gone before the next stone is made, so mem, the node's account, holds the most one stone has
// made, counted as each array is made (begin() a stone). A caller with no account (a test) counts them on one of its own.
function scratchOf(mem = nodeMemory(undefined, 'stone')) {
  let now = 0, most = 0;
  return {
    begin() { now = 0; },
    alloc(Type, n, what) {
      if (!Number.isInteger(n) || n < 0) overLimit(`stone: ${what} asks for ${n} elements`);
      now += Math.ceil(n * (Type.BYTES_PER_ELEMENT ?? 8) / 4);
      if (now > most) { mem.reserve(now - most, `a stone's ${what}`); most = now; }
      return Type === Array ? new Array(n) : new Type(n);
    },
  };
}
export const STONE_WORK = { place: 150, round: 1, breaks: 130, straight: 8, dress: 32, after: 330, placedBig: 2 ** 19, pointsBig: 2 ** 18 };
const KIND_NAMES = Object.keys(STONE_KINDS);

/** The shape of one stone in its own frame (metres; its middle at the origin, y up, unturned). sp: { kind, size, squash,
 *  seed, thin, fine, breaks }; s: the op's settings; most: the most points its even mesh may place (the op's: a node's
 *  points), else no limit; work: a counter ({ add(units) }: the op's, geo/limits.js workCounter) its work is counted on
 *  before each part of it is done (STONE_WORK), else none. Returns { P, T, S, layer, own }. */
export function makeStone(sp, s, dress = null, most = Infinity, work = null, scratch = scratchOf()) {
  scratch.begin();
  const { noise, randf: rand, smooth, lerp } = codeHelpers(0);
  const clamp = (x, a, b) => Math.min(Math.max(x, a), b);
  const k = sp.kind, sd = sp.seed, size = sp.size;
  const kv = k === 1 ? [0.74, 1.9, 0.6] : k === 5 ? [1, 1, 0.86] : [1, 1, 0.78 + 0.25 * rand(sd + 3)];
  const S = [0.5 * size * kv[0], 0.5 * size * sp.squash * kv[1], 0.5 * size * kv[2] * sp.thin];

  // ---- the blank: a ball chipped by planes (as a radius for every direction), lumped with noise
  const cuts = k === 4 ? 5 : k === 3 ? 9 : k === 2 ? 14 : k === 5 ? 12 : 20, planes = [];
  for (let c = 0; c < cuts; c++) {
    let dx = rand(sd * 13.1 + c * 7.7) - 0.5, dy = (rand(sd * 3.3 + c * 5.1) - 0.5) * (k === 1 ? 0.5 : 1), dz = rand(sd * 9.7 + c * 2.3) - 0.5;
    const l = Math.hypot(dx, dy, dz) || 1; dx /= l; dy /= l; dz /= l;
    const r = rand(sd * 1.7 + c * 11.3);
    planes.push([dx, dy, dz, k === 5 ? lerp(0.74, 0.96, r) : k === 4 ? lerp(0.8, 0.97, r) : k === 3 ? lerp(0.62, 0.95, r) : lerp(s.cut[0], s.cut[1], r)]);
  }
  if (k === 2) planes.push([0, 1, 0, 0.42]); else if (k === 3) planes.push([0, 1, 0, 0.28]); else if (k === 5) planes.push([0, 1, 0, 0.55]);   // level tops
  const breaking = k < 3 && sp.breaks;
  const amt = (k === 4 ? 0.35 : k === 3 ? 0.5 : k === 5 ? 0.6 : 1) * (breaking ? 0.75 : 1);   // stones that break later keep their faces flatter
  const radius = (wx, wy, wz) => {
    let r = 1;
    for (const [nx, ny, nz, d] of planes) { const c = wx * nx + wy * ny + wz * nz; if (c > 1e-6 && d / c < r) r = d / c; }
    const x = wx * r, y = wy * r, z = wz * r, qx = x * 1.1 + sd * 17.3, qy = y * 1.1 + sd * 17.3, qz = z * 1.1 + sd * 17.3;
    const level = k === 2 || k === 3 ? (1 - smooth(0.02, 0.2, y)) * 0.94 + 0.06 : k === 5 ? (1 - smooth(0.3, 0.5, y)) * 0.96 + 0.04 : 1;
    const big = noise(qx, qy, qz) - 0.5;
    const ridged = 0.5 - Math.abs(noise(qx * 2.3 + 3, qy * 2.3 + 3, qz * 2.3 + 3) - 0.5) * 2;
    const strata = Math.sin((y + 0.25 * noise(qx * 0.8, qy * 0.8, qz * 0.8)) * s.strataFreq + sd) * 0.5;
    const fine = noise(qx * 6 + 9, qy * 6 + 9, qz * 6 + 9) - 0.5;
    return r + (big * s.lump + ridged * s.lump * 0.45 + strata * s.strata + fine * s.lump * 0.14) * level * amt;
  };
  // (every point the even mesh places counted as it is placed, the new ones and each one again as the mesh is evened out,
  // so the count runs ahead of the points it holds: a tiny edge or a huge stone stops at `most`, long before memory runs out)
  let placed = 0;
  const X = (wx, wy, wz) => {
    work?.add(STONE_WORK.place * Math.max(1, placed / STONE_WORK.placedBig));
    if (++placed > most) overLimit(`stone would place more than the ${most} points a node may have making one stone's mesh, ${+size.toPrecision(4)} m across in triangles of ${+L.toPrecision(4)} m (GEO_LIMITS.points, and GEO_LIMITS.builder: it is built in plain arrays)`, 'A larger edge (or 0: by size), or a smaller size.');
    const r = radius(wx, wy, wz); return [S[0] * r * wx, S[1] * r * wy, S[2] * r * wz];
  };
  const dirOf = (x, y, z) => { const ux = x / S[0], uy = y / S[1], uz = z / S[2], l = Math.hypot(ux, uy, uz) || 1; return [ux / l, uy / l, uz / l]; };

  // ---- even triangles at the real size, then weathered round
  let L = s.edge > 0 ? s.edge : k === 4 ? 0.12 * size : k === 3 ? clamp(0.02 + 0.02 * size, 0.025, 0.04) : clamp(0.013 + 0.012 * size, 0.013, 0.027);
  if (sp.fine > 0.5) L *= 0.65;
  const smin = Math.min(...S) * 0.6, level = clamp(Math.round(Math.log2(1.05 * smin / L)), 1, 6);
  let { P, T } = M.evenMesh(X, dirOf, L, level);
  const round = (k === 4 ? 0.22 : k === 3 ? 0.05 : k === 5 ? 0.04 : 0.06) * size * s.weather, rounds = clamp(Math.round(2 * (round / L) ** 2), 1, 120);
  // (the rest of the stone's work, counted on its points before each part: the weathering's rounds, the straightening and
  // what the op does with the mesh after it; then the breaks and the mason's)
  const passes = work ? P.length / 3 * Math.max(1, P.length / 3 / STONE_WORK.pointsBig) : 0;
  work?.add(passes * (STONE_WORK.round * rounds + STONE_WORK.after + (s.straight ? STONE_WORK.straight : 0)));
  M.smoothMesh(P, T, rounds);

  // ---- the way the stone's layers face (all natural stones; stepping stones, pebbles and the block are level)
  const az = rand(sd + 0.31) * 2 * Math.PI, ln = rand(sd + 0.47);
  const tilt = (k === 2 ? ln * 3 : k === 1 ? (rand(sd + 0.59) < 0.5 ? lerp(60, 84, ln) : lerp(20, 40, ln)) : lerp(6, 36, ln)) * Math.PI / 180;
  const BED = k < 3 ? [Math.sin(tilt) * Math.cos(az), Math.cos(tilt), Math.sin(tilt) * Math.sin(az)] : [0, 1, 0];

  if (breaking) { work?.add(passes * (STONE_WORK.breaks + (2 * s.splits + 3 * s.chips) / 8)); ({ P, T } = breakStone(P, T, { k, sd, size, S, BED, tilt, s, noise, rand, smooth, lerp, clamp, head: sp.head ?? true, scratch })); M.despike(P, T); }

  // ---- straight sides below the middle
  if (s.straight) straighten(P, T, S, smooth, L, lerp, scratch);
  let dressed = null;
  if (dress) { work?.add(passes * (STONE_WORK.dress + (dress.chips ?? 14))); dressed = dressStone(P, T, dress, { sd, noise, rand, smooth, lerp, scratch }); M.despike(P, T); }
  return { P, T, S, layer: BED, own: rand(sd + 0.77), dressed };
}

/** Below its middle the stone's sides go straight down or flare a little, so no rim overhangs the ground it is set in. The
 *  stone's outline (its furthest reach from its upright axis) is measured in 64 directions and 32 heights, from the middle
 *  down to its lowest point; going down, the outline in each direction may not shrink (it keeps the largest it had above).
 *  Each height of the stone is widened about the axis by what its outline lacks there, so the stone's own lumps and chips
 *  ride on the straightened side and nothing folds. Deep down (past 0.6 of the way to the lowest point, well in the ground)
 *  the widening is held back, so a narrow foot is not blown out into a flange. */
function straighten(P, T, S, smooth, L, lerp, scratch) {
  const n = P.length / 3;
  let low = 0; for (let i = 1; i < P.length; i += 3) low = Math.min(low, P[i]);
  const deep = Math.max(-low, 1e-6), NA = 64, NY = Math.min(40, Math.max(4, Math.round(deep / L)));      // (heights no finer than the triangles)
  const az = (x, z) => ((Math.atan2(z, x) / (2 * Math.PI) + 1) % 1) * NA;
  let out = scratch.alloc(Float64Array, NA * NY, "the outline's bins").fill(NaN);
  for (let i = 0; i < n; i++) {
    const y = P[i * 3 + 1]; if (y > 0.04 * S[1]) continue;
    const k = Math.floor(az(P[i * 3], P[i * 3 + 2])) % NA * NY + Math.min(NY - 1, Math.max(0, Math.floor(-y / deep * NY))), r = Math.hypot(P[i * 3], P[i * 3 + 2]);
    if (!(out[k] >= r)) out[k] = r;
  }
  // an empty bin takes its neighbours'
  for (let pass = 0; pass < 64; pass++) {
    let empty = 0; const next = out.slice();
    for (let a = 0; a < NA; a++) for (let j = 0; j < NY; j++) {
      if (!Number.isNaN(out[a * NY + j])) continue;
      let s2 = 0, c = 0;
      for (const [da, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const jj = j + dj; if (jj < 0 || jj >= NY) continue; const v = out[((a + da + NA) % NA) * NY + jj]; if (!Number.isNaN(v)) { s2 += v; c++; } }
      if (c) next[a * NY + j] = s2 / c; else empty++;
    }
    out = next; if (!empty) break;
  }
  const soft = scratch.alloc(Float64Array, NA * NY, "the outline's bins");                                // (the outline at a height: the furthest of its own and the next directions)
  for (let a = 0; a < NA; a++) for (let j = 0; j < NY; j++) { let m = 0; for (let da = -1; da <= 1; da++) for (let dj = -1; dj <= 1; dj++) { const jj = j + dj; if (jj >= 0 && jj < NY) m = Math.max(m, out[((a + da + NA) % NA) * NY + jj]); } soft[a * NY + j] = m; }      // (and of the heights next to it: a slice that caught only the inside of the stone's foot is not its outline)
  // how much wider each height must be: the largest outline above it over its own
  const widen = scratch.alloc(Float64Array, NA * NY, "the outline's bins");
  for (let a = 0; a < NA; a++) { let top = 0; for (let j = 0; j < NY; j++) { const t = (j + 0.5) / NY, o = soft[a * NY + j]; top = Math.max(top, o); widen[a * NY + j] = o > 1e-9 ? Math.min(4, Math.max(1, top * (1 - 0.02 * t) / o)) : 1; } }
  for (let pass = 0; pass < 2; pass++) for (let a = 0; a < NA; a++) {                // (softened up and down, never below what it was: no jag between heights)
    const col = widen.slice(a * NY, a * NY + NY);
    for (let j = 0; j < NY; j++) widen[a * NY + j] = Math.max(col[j], (col[Math.max(j - 1, 0)] + 2 * col[j] + col[Math.min(j + 1, NY - 1)]) / 4);
  }
  const moved = scratch.alloc(Uint8Array, n, 'the points moved');
  for (let i = 0; i < n; i++) {
    const y = P[i * 3 + 1]; if (y >= 0) continue;
    const t = -y / deep, fy = Math.min(Math.min(t, 0.85) * NY - 0.5, NY - 1), fa = az(P[i * 3], P[i * 3 + 2]) - 0.5;   // (the foot below 0.85 widened as the side just above it: no flange)
    const j0 = Math.max(0, Math.floor(fy)), j1 = Math.min(NY - 1, j0 + 1), wy = Math.min(Math.max(fy - j0, 0), 1);
    const a0 = ((Math.floor(fa) % NA) + NA) % NA, a1 = (a0 + 1) % NA, wa = fa - Math.floor(fa);
    const w = (widen[a0 * NY + j0] * (1 - wy) + widen[a0 * NY + j1] * wy) * (1 - wa) + (widen[a1 * NY + j0] * (1 - wy) + widen[a1 * NY + j1] * wy) * wa;
    // (coming in gently below the middle, so no belt marks where the stone's own shape ends; deep in the ground a narrow foot
    // is not blown out into a flange)
    const k = 1 + (Math.min(w, lerp(3, 1.4, smooth(0.6, 0.85, t))) - 1) * smooth(0.0, 0.28, t);
    if (k > 1.0005) { P[i * 3] *= k; P[i * 3 + 2] *= k; moved[i] = 1; }
  }
  // even out what moved a little (heights a bin apart may have been widened by different amounts)
  for (let t = 0; t < T.length; t += 3) if (moved[T[t]] || moved[T[t + 1]] || moved[T[t + 2]]) moved[T[t]] = moved[T[t + 1]] = moved[T[t + 2]] = 2;
  M.smoothMesh(P, T, 2, 0.5, moved);
}

/** The mason's work on one stone, in the stone's own frame. d: { o (a point on the line the face is measured from), dir (the
 *  way the face looks: the water leaves along it), side (to the left facing the face), up, face (m out along dir at the top),
 *  lean (m back for every metre down), level (m: everything this close under the highest point is cut level), channels:
 *  [[t, half width, depth]] (t along side), rough (m), ledge (m), wear (m), chips (count), chip ([min, max] radius, m) }.
 *  Returns { face, top, channels: the lowest point of each channel's floor, cut: points moved }. */
function dressStone(P, T, d, { sd, noise, rand, smooth, lerp, scratch }) {
  const n = P.length / 3, { o, dir, side, up } = d;
  const S_ = i => (P[i * 3] - o[0]) * dir[0] + (P[i * 3 + 1] - o[1]) * dir[1] + (P[i * 3 + 2] - o[2]) * dir[2];
  const T_ = i => (P[i * 3] - o[0]) * side[0] + (P[i * 3 + 1] - o[1]) * side[1] + (P[i * 3 + 2] - o[2]) * side[2];
  const H_ = i => (P[i * 3] - o[0]) * up[0] + (P[i * 3 + 1] - o[1]) * up[1] + (P[i * 3 + 2] - o[2]) * up[2];
  let top = -Infinity; for (let i = 0; i < n; i++) top = Math.max(top, H_(i));
  const rough = d.rough ?? 0.014, ledge = d.ledge ?? 0.008, wear = d.wear ?? 0.022, level = d.level ?? 0.07, ch = d.channels ?? [];
  const cutOf = t => { let c = 0; for (const [tc, hw, dp] of ch) if (dp > 0) c = Math.max(c, dp * (1 - smooth(hw, hw * 2.1 + 0.05, Math.abs(t - tc)))); return c; };   // (a worn dish, not a sawn slot)
  const cut = scratch.alloc(Uint8Array, n, 'the points cut'), onFace = scratch.alloc(Uint8Array, n, 'the points on the face'), Q = scratch.alloc(Float64Array, n * 3, 'the dressed places');
  const floors = ch.map(() => Infinity);
  for (let i = 0; i < n; i++) {
    let s = S_(i), t = T_(i), h = H_(i);
    // the top: dressed level, the channels lower (deepest at the lip, shallower toward the back), a little tooling on it
    const c = cutOf(t), bed = top - c * lerp(0.6, 1.0, smooth(-0.75, -0.05, s - d.face)) - 0.006 * (noise(s * 9 + sd, t * 9, 3) - 0.5) * 2 * smooth(0, 0.03, c)
      - rough * 0.18 * (noise(s * 13 + sd, t * 13, 7) - 0.5) * (1 - smooth(0, 0.03, c));
    if (h > bed || h > top - level) { h = bed; cut[i] = 1; }
    // the face: a rough split leaning back, the bedding standing out of it as thin ledges a finger deep, steps where a bed broke back
    const down = Math.max(top - h, 0), band = Math.floor((down + 0.03 * noise(t * 3 + sd, 1, 9)) / 0.11);
    const face = d.face - d.lean * down + rough * (noise(t * 2.6 + sd, h * 7, 2) - 0.5) + ledge * Math.sin(h * 41 + 4 * noise(t * 1.7, h * 2, 5))
      - (d.steps ?? 0.012) * rand(sd * 3.7 + band * 1.93) * smooth(0.02, 0.06, down) - rough * 0.35 * (noise(t * 9 + sd, h * 9, 11) - 0.5);
    if (s > face) { s = face; cut[i] = onFace[i] = 1; }
    // where the water turns over the edge is worn round (in the channels most, a little all along the lip)
    const edge = smooth(face - 0.07, face, s) * Math.max(smooth(0, 0.02, c), d.wearAll ?? 0.3);
    h -= wear * edge * edge;
    for (let k = 0; k < ch.length; k++) if (Math.abs(t - ch[k][0]) < ch[k][1] && s > d.face - 0.1) floors[k] = Math.min(floors[k], h);
    const q = [o[0] + dir[0] * s + side[0] * t + up[0] * h, o[1] + dir[1] * s + side[1] * t + up[1] * h, o[2] + dir[2] * s + side[2] * t + up[2] * h];
    Q[i * 3] = q[0]; Q[i * 3 + 1] = q[1]; Q[i * 3 + 2] = q[2];
  }
  // chips knocked off the face's edges: the lip, and the arrises down its sides (shell-shaped bites, deeper in the middle)
  const nb = M.neighbours(n, T), edgePts = [];
  for (let i = 0; i < n; i++) { if (!onFace[i]) continue; for (let k = nb.start[i]; k < nb.start[i + 1]; k++) if (!onFace[nb.list[k]]) { edgePts.push(i); break; } }
  const nch = edgePts.length ? (d.chips ?? 14) : 0, [r0, r1] = d.chip ?? [0.02, 0.055];
  for (let c = 0; c < nch; c++) {
    const at = edgePts[Math.floor(rand(sd * 9.1 + c * 4.3) * edgePts.length)], r = lerp(r0, r1, rand(sd * 2.2 + c * 7.9)), depth = r * lerp(0.25, 0.45, rand(sd * 5.5 + c * 3.1));
    const cx = Q[at * 3], cy = Q[at * 3 + 1], cz = Q[at * 3 + 2], dn = [dir[0] + up[0] * 0.6, dir[1] + up[1] * 0.6, dir[2] + up[2] * 0.6], dl = Math.hypot(...dn);
    for (let i = 0; i < n; i++) {
      const e = Math.hypot(Q[i * 3] - cx, Q[i * 3 + 1] - cy, Q[i * 3 + 2] - cz); if (e >= r) continue;
      const m = depth * (1 - (e / r) ** 2) ** 1.5;
      for (let a = 0; a < 3; a++) Q[i * 3 + a] -= dn[a] / dl * m;
      cut[i] = 1;
    }
  }
  for (let i = 0; i < n * 3; i++) P[i] = Q[i];
  let moved = 0; for (const c of cut) moved += c;
  return { face: d.face, top, channels: floors.map(f => +(top - f).toFixed(4)), cut: moved, chips: nch };
}

function breakStone(P, T, { k, sd, size, S, BED, tilt, s, noise, rand, smooth, lerp, clamp, head: headBreak = true, scratch }) {
  const NS = s.splits, NC = s.chips, NB = NS + NC, nchips = clamp(Math.floor(6 + 12 * size), Math.min(6, NC), NC);
  const tdeg = tilt * 180 / Math.PI;
  let SHN = BED;
  if (tdeg >= 40) { const x = rand(sd + 0.11) - 0.5, z = rand(sd + 0.23) - 0.5, l = Math.hypot(x, 2.2, z); SHN = [x / l, 2.2 / l, z / l]; }   // shelves follow the layers where those lie flat enough
  const TH = clamp(0.05 + 0.04 * size, 0.05, 0.16), RISE = clamp(s.riser / TH, 0.03, 0.2);
  // every break: where it strikes (a direction from the middle), the patch it may take, the plane's facing, how deep it cuts
  const BU = [], BN = [], BW = [], BD = [], BS = [];
  for (let j = 0; j < NB; j++) {
    const r1 = rand(sd * 7.7 + j * 3.3), r2 = rand(sd * 5.3 + j * 9.1), r3 = rand(sd * 2.9 + j * 4.7), r4 = rand(sd * 1.3 + j * 6.1);
    const slab = j < NS, head = slab && k === 1 && j === 0 && headBreak;
    const a = slab ? (rand(sd + 0.19) + (j + r1 * 0.7) / NS) * 2 * Math.PI : r1 * 2 * Math.PI;
    const y = head ? lerp(0.75, 0.92, r2) : k === 2 ? lerp(-0.1, 0.12, r2) : slab ? lerp(-0.1, 0.55, r2) : lerp(-0.25, 1.0, r2);
    const h = Math.sqrt(Math.max(1 - y * y, 0)), u = [h * Math.cos(a), y, h * Math.sin(a)];
    const jit = (slab ? 0.5 : 0.9) / Math.max(S[0], S[2]);
    let nn = [u[0] / S[0] + (rand(sd + j * 1.7) - 0.5) * jit, u[1] / S[1] + (rand(sd + j * 2.3) - 0.5) * jit, u[2] / S[2] + (rand(sd + j * 3.1) - 0.5) * jit];
    if (head) nn = [Math.cos(a), lerp(0.7, 1.3, r3), Math.sin(a)];             // the head breaks on a slant
    if (k === 2) nn[1] = 0;                                                     // a slab's top stays level: only its sides break
    const nl = Math.hypot(...nn) || 1; nn = nn.map(v => v / nl);
    BU.push(u); BN.push(nn);
    BW.push(slab ? Math.cos(lerp(58, 78, r3) * Math.PI / 180) : lerp(0.06, 0.15, r3) * clamp(size, 0.6, 1.5));
    let bd = slab ? lerp(s.split[0], s.split[1], r4) : lerp(s.chip[0], s.chip[1], r4) * clamp(size, 0.5, 1.6);
    const shelf = slab && !head && k !== 2 && rand(sd * 4.1 + j * 8.3) < (k === 1 ? 0.75 : 0.6);
    BS.push(shelf ? lerp(0.3, 0.8, rand(sd * 6.7 + j * 2.9)) : -1);
    if (shelf) bd *= 1.5;
    BD.push(bd);
  }
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const unitOf = (x, y, z) => { const ux = x / S[0], uy = y / S[1], uz = z / S[2], l = Math.hypot(ux, uy, uz) || 1; return [ux / l, uy / l, uz / l]; };
  // 1. how far the stone reaches along each split, and how high it stands along the shelves' facing
  let n = P.length / 3, top = -1e9;
  const sup = scratch.alloc(Float64Array, NB, "the breaks' reach").fill(-1e9);
  for (let i = 0; i < n; i++) {
    const q = [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]], U = unitOf(...q);
    top = Math.max(top, dot(q, SHN));
    for (let j = 0; j < NS; j++) if (dot(U, BU[j]) > BW[j]) sup[j] = Math.max(sup[j], dot(q, BN[j]));
  }
  // 2. the splits. What lies beyond a plane is drawn back onto it toward the stone's upright axis (straight down the plane's
  // facing would leave a flap on a thin stone cut on a slant); a shoulder's block above the shelf slides in and down along the
  // line between the two faces until it meets one, so the corner between them comes out sharp
  const ground = -(k === 1 ? 0.5 : k === 2 ? 0.18 : 0.3) * S[1];
  for (let i = 0; i < n; i++) {
    const q = [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]], U = unitOf(...q);
    for (let j = 0; j < NS; j++) {
      const c = dot(U, BU[j]);
      if (c <= BW[j] || sup[j] < 0.02) continue;
      const over = dot(q, BN[j]) - sup[j] * (1 - BD[j]);
      if (over <= 0) continue;
      const fade = smooth(BW[j], lerp(BW[j], 1, 0.35), c);
      if (BS[j] < 0) {
        // (toward the axis, leaning onto the plane's own facing where the axis runs nearly along the plane: a long push there
        // would carry the point past the stone's far side, a thin flap)
        let ix = q[0], iy = q[1] * 0.25, iz = q[2]; let il = Math.hypot(ix, iy, iz) || 1; ix /= il; iy /= il; iz /= il;
        const lean0 = ix * BN[j][0] + iy * BN[j][1] + iz * BN[j][2], wN = Math.max(0, 0.55 - lean0);
        ix += BN[j][0] * wN; iy += BN[j][1] * wN; iz += BN[j][2] * wN; il = Math.hypot(ix, iy, iz) || 1; ix /= il; iy /= il; iz /= il;
        const m = over / Math.max(ix * BN[j][0] + iy * BN[j][1] + iz * BN[j][2], 0.3) * fade;
        q[0] -= ix * m; q[1] -= iy * m; q[2] -= iz * m;
        continue;
      }
      const above = dot(q, SHN) - lerp(ground, top, BS[j]);
      if (above <= 0) continue;
      const m = Math.min(over, above) / Math.max(1 + dot(BN[j], SHN), 0.3) * fade;
      for (let c3 = 0; c3 < 3; c3++) q[c3] -= (BN[j][c3] + SHN[c3]) * m;
    }
    P[i * 3] = q[0]; P[i * 3 + 1] = q[1]; P[i * 3 + 2] = q[2];
  }
  // 3. where a point lies among the layers: whole numbers are the joints between two layers (they undulate a little). The
  // mesh is cut half a riser to either side of every joint, so each ledge gets a row of points along its top and its foot
  const off = rand(sd + 0.37) * 9;
  const layerAt = (x, y, z) => (x * BED[0] + y * BED[1] + z * BED[2]) / TH + (noise(x * 1.7 + sd * 7.3, y * 1.7 + sd * 7.3, z * 1.7 + sd * 7.3) - 0.5) * 0.7 + off;
  for (const sign of [-1, 1]) {
    const f = []; for (let i = 0; i < P.length / 3; i++) f.push(Math.sin(Math.PI * (layerAt(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]) + sign * RISE)));
    ({ P, T } = M.cutLevel(P, T, f, 1e-4));
  }
  n = P.length / 3;
  // 4. the ledges: each bed stands back in its own plane, straight in from the face it shows on (nothing where the face lies
  // along the layers; layers standing on end hardly step: on a face they would show as splinters; a thin stone steps less).
  // Only some joints have opened (`open` of them): the layers between two open joints are one bed and stand back together
  const N = M.vertexNormals(P, T), Q = scratch.alloc(Float64Array, n * 3, 'the places stood back');
  const amp = lerp(s.bed[0], s.bed[1], Math.pow(rand(sd + 0.83), 1.4)) * clamp(size, 0.45, 1.2) * smooth(0.25, 0.8, BED[1]) * clamp(Math.min(S[0], S[2]) / 0.35, 0.35, 1);
  let tlo = Infinity; for (let i = 0; i < n; i++) tlo = Math.min(tlo, layerAt(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]));
  const j0 = Math.floor(tlo) - 2, bedOf = new Map();
  const back = j => {
    if (!bedOf.size) { let b = 0; for (let q = j0; q < j0 + 400; q++) { if (rand(sd * 5.9 + q * 7.13) < s.open) b++; bedOf.set(q, b); } }
    return smooth(0.35, 1, rand(sd * 3.1 + (bedOf.get(Math.min(Math.max(j, j0), j0 + 399)) ?? 0) * 12.9898));
  };
  const best = scratch.alloc(Float64Array, NB, "the chips' best").fill(-2), HIT = scratch.alloc(Float64Array, NB * 3, "the chips' places");
  for (let i = 0; i < n; i++) {
    const q = [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]], t = layerAt(...q), joint = Math.floor(t + 0.5);
    // (and no ledge runs the whole way round: where a bed stands out fades in and out over the stone, a hand or two at a time)
    const patchy = smooth(0.38, 0.62, noise(q[0] * 4.1 + sd * 3.7, q[1] * 4.1 + sd * 1.3, q[2] * 4.1 + sd * 5.9));
    const b = lerp(back(joint - 1), back(joint), smooth(-0.85 * RISE, 0.85 * RISE, t - joint)) * amp * patchy;
    const face = [N[i * 3], N[i * 3 + 1], N[i * 3 + 2]], fb = dot(face, BED), inn = [face[0] - BED[0] * fb, face[1] - BED[1] * fb, face[2] - BED[2] * fb], eo = Math.hypot(...inn);
    const m = b * smooth(0.15, 0.5, eo) / Math.max(eo, 1e-5);
    for (let c = 0; c < 3; c++) q[c] -= inn[c] * m;
    Q[i * 3] = q[0]; Q[i * 3 + 1] = q[1]; Q[i * 3 + 2] = q[2];
    const U = unitOf(...q);
    for (let j = NS; j < NS + nchips; j++) { const d = dot(U, BU[j]); if (d > best[j]) { best[j] = d; HIT[j * 3] = q[0]; HIT[j * 3 + 1] = q[1]; HIT[j * 3 + 2] = q[2]; } }
  }
  // 5. a chip takes a small patch round the point where its direction meets the stone, cut back from how far that patch
  // reaches along the chip's own facing
  const csup = scratch.alloc(Float64Array, NB, "the chips' reach").fill(-1e9), dist = (i, j) => Math.hypot(Q[i * 3] - HIT[j * 3], Q[i * 3 + 1] - HIT[j * 3 + 1], Q[i * 3 + 2] - HIT[j * 3 + 2]);
  for (let i = 0; i < n; i++) for (let j = NS; j < NS + nchips; j++) if (dist(i, j) < BW[j]) csup[j] = Math.max(csup[j], Q[i * 3] * BN[j][0] + Q[i * 3 + 1] * BN[j][1] + Q[i * 3 + 2] * BN[j][2]);
  const out = [];
  for (let i = 0; i < n; i++) {
    const q = [Q[i * 3], Q[i * 3 + 1], Q[i * 3 + 2]];
    for (let j = NS; j < NS + nchips; j++) {
      const d = dist(i, j); if (d >= BW[j]) continue;
      const over = dot(q, BN[j]) - (csup[j] - BD[j]);
      if (over > 0) { const m = over * (1 - smooth(0.6 * BW[j], BW[j], d)); for (let c = 0; c < 3; c++) q[c] -= BN[j][c] * m; }
    }
    out.push(q[0], q[1], q[2]);
  }
  return { P: out, T };
}

const rotY = deg => { const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a); return [c, 0, s, 0, 1, 0, -s, 0, c]; };
const rotAxis = (ax, ay, az, deg) => { const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), C = 1 - c; return [c + ax * ax * C, ax * ay * C - az * s, ax * az * C + ay * s, ay * ax * C + az * s, c + ay * ay * C, ay * az * C - ax * s, az * ax * C - ay * s, az * ay * C + ax * s, c + az * az * C]; };
const mul3 = (A, B) => [0, 1, 2].flatMap(r => [0, 1, 2].map(c => A[r * 3] * B[c] + A[r * 3 + 1] * B[3 + c] + A[r * 3 + 2] * B[6 + c]));
const apply = (R, x, y, z) => [R[0] * x + R[1] * y + R[2] * z, R[3] * x + R[4] * y + R[5] * z, R[6] * x + R[7] * y + R[8] * z];

const range2 = (lo, hi, doc) => ({ type: 'vec2', default: [lo, hi], min: 0, doc });
const stone = {
  name: 'stone', version: 6, category: 'make',
  summary: "Natural garden stones, one at every input point, from a kind (boulder, tall, flat, block; also step for stepping stones and pebble) and a seed: a chipped and lumped blank meshed at its real size in even triangles and weathered round, then breaks that stay sharp (slabs split off its sides, some stopping at a shoulder; a tall stone's head broken on a slant), bedding layers tilted the stone's own way with each layer set back in a ledge, and chips knocked off what sticks out. Straight sides below the middle (no rim overhangs the ground), sharp edges drawn sharp (a normal per corner), thinned to a triangle budget. Each point says how sharp an edge it sits on (edge), each stone the way its layers face (layer) and a number of its own (own).",
  inputs: { min: 1, max: 1, doc: "Points, one per stone: P is the stone's middle. Point attributes (all optional): kind (number: boulder 0, tall 1, flat 2, step 3, pebble 4, block 5; or a string), size (m, default 1), squash (height as a share of the kind's own, default 1), yaw (degrees about +y), seed (default: the point's number + 1), thin (front-to-back depth as a share of the kind's own, default 1), fine (1: finer triangles, for stones seen close), breaks (0: no later breaks, e.g. stones a solved stream already flows round), lean (degrees: overrides the setting for this stone). Every other point attribute is copied onto its stone's points." },
  settings: {
    edge: { type: 'number', default: 0, min: 0, doc: 'Triangle size (m) before thinning; 0: by size (1.3 cm on a small stone to 2.7 cm on a large one, two thirds of that with fine; pebbles a tenth of their size).' },
    density: { type: 'number', default: 1500, min: 0, doc: 'Triangles per square metre of surface kept after thinning (quadric error: flat faces lose theirs first), and at least 1600 a natural stone; 0: no thinning.' },
    weather: { type: 'number', default: 0.85, min: 0, doc: 'How round the old edges are worn (1: about 6 % of a stone\'s size; pebbles far more).' },
    cut: range2(0.42, 0.8, 'How deep the blank\'s chips go: the planes lie this far from the middle (a share of its radius).'),
    lump: { type: 'number', default: 0.4, min: 0, doc: 'Lumps and creases from noise (share of the radius).' },
    strata: { type: 'number', default: 0.035, min: 0, doc: 'Faint bedding in the blank (share of the radius).' },
    strataFreq: { type: 'number', default: 14, min: 0 },
    splits: { type: 'int', default: 6, min: 0, max: 16, doc: 'Slabs split off a natural stone\'s sides (boulder, tall, flat).' },
    chips: { type: 'int', default: 22, min: 0, max: 64, doc: 'Chips knocked off it (at most; small stones take fewer).' },
    split: range2(0.08, 0.2, 'How deep a split cuts: a share of how far the stone reaches there (half again with a shoulder).'),
    chip: range2(0.015, 0.05, 'How deep a chip cuts (m, for a 1 m stone).'),
    bed: range2(0.006, 0.034, 'How far a layer stands in or out of its neighbours (m, for a 1 m stone with level layers).'),
    riser: { type: 'number', default: 0.006, min: 0.001, doc: 'Half the height of the step between two layers (m).' },
    open: { type: 'number', default: 0.4, min: 0, max: 1, doc: 'Share of the joints between layers that have opened into a step; the layers between two open joints stand back together, as one bed.' },
    straight: { type: 'bool', default: true, doc: 'Straight sides below the middle (the outline widened as a ball narrows), so no rim overhangs the ground it is set in.' },
    lean: { type: 'number', default: 9, min: 0, max: 45, doc: 'Boulders and tall stones lean up to this many degrees about a level axis (after the yaw).' },
    cusp: { type: 'number', default: 36, min: 0, max: 180, doc: 'An edge that turns more than this many degrees is drawn sharp.' },
    dress: { type: 'array', check: SH.shaped(SH.listOf(SH.obj({ seed: SH.num(), dir: SH.vec(2), origin: SH.vec(2), face: SH.num(-1e3, 1e3), lean: SH.num(-1e3, 1e3), level: SH.num(0, 1e3), channels: SH.listOf(SH.vec(3), 64), rough: SH.num(0, 10), ledge: SH.num(0, 10), steps: SH.num(0, 10), wear: SH.num(0, 10), wearAll: SH.num(0, 1), chips: SH.int(0, 10000), chip: SH.vec(2, 0, 10), push: SH.num(-1e3, 1e3) }), 256)), default: [], doc: "Stones a mason has dressed, by seed: [{ seed, dir: [x, z] (the way the face looks, in the world), origin: [x, z] (where s and t are measured from; default the stone's point), face (m out along dir at the top), lean (m back for every metre down), level (m: what lies this close under the highest point is cut level; 0.07), channels: [[t, half width, depth]] (cut across the top, t to the left facing the face; a worn dish whose sides rise gently), rough (m, 0.014), ledge (m, 0.008: bedding standing out of the face), steps (m, 0.012: beds broken back), wear (m, 0.022: the lip worn round where water turns over), wearAll (0..1, 0.3: how much the lip outside the channels is worn), chips (14: bites off the face's edges), chip ([min, max] radius, m) }]. A waterfall's water-falling stone; a stone cut to fit." },
    split_points: { type: 'bool', default: true, doc: 'Split the points along sharp edges, so each carries its own normal N (what a page or a pack wants). false: a closed mesh with point normals N (smooth) and corner normals as the vertex attribute N.' },
  },
  reads: ['points: P, kind?, size?, squash?, yaw?, seed?, thin?, fine?, breaks?, head? (0: a tall stone\'s head is not broken on a slant), lean?'],
  writes: ['P', 'N', 'stone (i32: which input point)', 'edge (0 crease, 0.5 flat, 1 sharp outward edge)', 'rockh (-1..1 up the stone in its own frame)', 'layer (f32x3: the way its layers face, turned as the stone is)', 'own (0..1, one number per stone)', 'S (f32x3: half extents of the blank)', 'place (the stone\'s middle)', 'detail.stone'],
  example: "g.stone('stones', g.points('plan', { positions: [[0, 0, 0], [2, 0, 0]], attribs: { kind: [1, 0], size: [1.2, 0.8], squash: [1, 0.7], yaw: [20, 75], seed: [1, 2] } }))",
  pitfalls: [
    'The stone stands with its middle at the point: set it into the ground by moving it down (S.y on its points is its half height; a tall stone is usually buried about a quarter of its height, a boulder a third).',
    'Sizes are in metres across; the blank is chipped, so a stone comes out smaller than size in most directions.',
    'A big stone at fine triangles is tens of thousands of triangles before thinning: keep density for the page.',
    'split_points: true makes the mesh open along sharp edges (each side has its own points); use false for closed-mesh checks or booleans.',
  ],
  cook(ctx, [pts], s) {
    const n = pts.pointCount, C = pts.points;
    const num = (name, def) => (C.has(name) && C.get(name).type !== 'str' ? (i => C.data(name)[i * C.get(name).size]) : () => def);
    const kindOf = (() => {
      if (!C.has('kind')) return () => 0;
      const a = C.get('kind');
      if (a.type === 'str') return i => { const k = STONE_KINDS[a.data[i]]; if (k === undefined) ctx.fail('setting_range', `Point ${i} has kind '${a.data[i]}'.`, { hint: `Kinds: ${KIND_NAMES.join(', ')}.` }); return k; };
      return i => { const k = Math.round(a.data[i * a.size]); if (!(k >= 0 && k <= 5)) ctx.fail('setting_range', `Point ${i} has kind ${a.data[i * a.size]}.`, { hint: 'boulder 0, tall 1, flat 2, step 3, pebble 4, block 5.' }); return k; };
    })();
    const size = num('size', 1), squash = num('squash', 1), yaw = num('yaw', 0), seed = C.has('seed') ? num('seed', 0) : i => i + 1, thin = num('thin', 1), fine = num('fine', 0), breaks = num('breaks', 1), head = num('head', 1), leanA = C.has('lean') ? num('lean', 0) : null;
    const { randf: rand, lerp } = codeHelpers(0);
    const skip = new Set(['P', 'N']), carry = [...C.map.values()].filter(a => !skip.has(a.name));
    const outP = [], outT = [], outN = [], vN = [], stoneId = [], edgeA = [], rockh = [], layerA = [], ownA = [], SA = [], placeA = [], from = [];
    const per = [];
    let sharpTotal = 0;
    // (each stone's mesh held to the node's points as it is made (makeStone); then all the stones so far, before each one's
    // points are copied out: 19 numbers a point and every carried attribute's, the characters of its str attributes, and
    // the triangles' corners (with their normals unless the points are split); the points to GEO_LIMITS.builder too, since
    // they grow in plain arrays)
    const most = Math.min(ctx.limits?.points ?? GEO_LIMITS.points, GEO_LIMITS.builder);
    const OWN = new Set(['stone', 'edge', 'rockh', 'layer', 'own', 'S', 'place']), copied = carry.filter(a => !OWN.has(a.name));
    const perPoint = 19 + copied.reduce((t, a) => t + a.size, 0), strs = copied.filter(a => a.type === 'str');
    let chars = 0;
    // (the work of all the stones on one count, each part counted on a stone's points before it is done: makeStone)
    const work = workCounter(ctx.limits, 'stone', { where: 'stone', product: `point passes (${n} stones)`, ask: 'Fewer or smaller stones, a larger edge (or 0: by size), fewer dress chips, or a lower weather' });
    const scratch = scratchOf(ctx.alloc ? ctx : nodeMemory(ctx.limits, 'stone'));
    for (let i = 0; i < n; i++) {
      const sp = { kind: kindOf(i), size: size(i), squash: squash(i), seed: Math.round(seed(i)), thin: thin(i), fine: fine(i), breaks: breaks(i) > 0.5, head: head(i) > 0.5 };
      if (!(sp.size > 0) || !(sp.squash > 0) || !(sp.thin > 0)) ctx.fail('setting_range', `Stone ${i}: size, squash and thin must be above 0 (got ${sp.size}, ${sp.squash}, ${sp.thin}).`);
      // turned and put in its place: yaw, then (boulders and tall stones) a lean about a level axis
      let R = rotY(yaw(i));
      const maxLean = leanA ? leanA(i) : sp.kind < 2 ? s.lean : 0;
      if (maxLean > 0) {
        let ax = rand(sp.seed + 0.5) - 0.5, az = rand(sp.seed + 1.5) - 0.5; const al = Math.hypot(ax, az) || 1; ax /= al; az /= al;
        R = mul3(rotAxis(ax, 0, az, leanA ? maxLean : lerp(-maxLean, maxLean, rand(sp.seed + 2.5))), R);
      }
      const px = pts.P[i * 3], py = pts.P[i * 3 + 1], pz = pts.P[i * 3 + 2];
      // the mason's dressing, given in the world (where the face is measured from, the way it looks) and taken into the stone's own frame
      const dw = s.dress.find(d => Math.round(d.seed) === sp.seed);
      let dl = null;
      if (dw) {
        const RT = [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]], dd = Math.hypot(dw.dir[0], dw.dir[1]) || 1, dx = dw.dir[0] / dd, dz = dw.dir[1] / dd;
        dl = { ...dw, o: apply(RT, (dw.origin?.[0] ?? px) - px, 0, (dw.origin?.[1] ?? pz) - pz), dir: apply(RT, dx, 0, dz), side: apply(RT, -dz, 0, dx), up: apply(RT, 0, 1, 0), face: dw.face ?? 0, lean: dw.lean ?? 0 };
      }
      let { P, T, S, layer, own, dressed } = makeStone(sp, s, dl, most, work, scratch);
      // thinned to the budget
      let area = 0; { const { A } = M.faceNormals(P, T); for (const a of A) area += a; }
      // how sharp an edge or deep a crease each point sits on: the mean curvature of the even mesh (softened over its
      // neighbours), measured before thinning, where every part of the stone has points of one size; the points that stay
      // keep their own
      let H = M.meanCurvature(P, T);
      { const { start, list } = M.neighbours(P.length / 3, T), h2 = scratch.alloc(Float64Array, H.length, 'the curvature softened'); for (let v = 0; v < H.length; v++) { let sum = H[v] * 2, c = 2; for (let k = start[v]; k < start[v + 1]; k++) { sum += H[list[k]]; c++; } h2[v] = sum / c; } H = h2; }
      if (s.density > 0) {
        const target = Math.max(sp.kind === 3 || sp.kind === 4 ? 200 : 1600, Math.round(s.density * area));   // (a small stone seen close still needs its triangles)
        if (T.length / 3 > target) { const r = M.reduceMesh(P, T, { target }), h = scratch.alloc(Float64Array, r.P.length / 3, 'the curvature kept'); for (let v = 0; v < r.map.length; v++) if (r.map[v] >= 0) h[r.map[v]] = H[v]; ({ P, T } = r); H = h; }
      }
      const sharp = M.sharpEdges(P, T, s.cusp);
      sharpTotal += sharp;
      const L = apply(R, ...layer);
      const local = P.slice();
      for (let v = 0; v < P.length; v += 3) { const w = apply(R, P[v], P[v + 1], P[v + 2]); P[v] = w[0] + px; P[v + 1] = w[1] + py; P[v + 2] = w[2] + pz; }
      let top = -Infinity, bottom = Infinity; for (let v = 1; v < P.length; v += 3) { top = Math.max(top, P[v]); bottom = Math.min(bottom, P[v]); }
      per.push({ seed: sp.seed, kind: KIND_NAMES[sp.kind], ...(dressed ? { dressed } : {}), triangles: T.length / 3, sharp, top: +top.toFixed(4), bottom: +bottom.toFixed(4), volume: +M.meshVolume(P, T).toPrecision(5), area: +area.toPrecision(5) });
      // points out: split along sharp edges (each corner its own normal), or welded with the corner normals as a vertex attribute
      let OP = P, OT = T, ON, src, sp2;
      if (s.split_points) { sp2 = M.splitByNormals(P, T, s.cusp); OP = sp2.P; OT = sp2.T; ON = sp2.N; src = sp2.from; }
      else { ON = M.vertexNormals(P, T); src = scratch.alloc(Array, P.length / 3, "the points' sources"); for (let v = 0; v < src.length; v++) src[v] = v; sp2 = M.splitByNormals(P, T, s.cusp); }
      const base = outP.length / 3, np = base + src.length, nt = (outT.length + OT.length) / 3;
      for (const a of strs) for (let c = 0; c < a.size; c++) chars += src.length * (typeof a.data[i * a.size + c] === 'string' ? a.data[i * a.size + c].length : 0);
      plannedFits(ctx.limits, { points: np, prims: nt, vertices: 3 * nt, values: perPoint * np + (s.split_points ? 0 : 9 * nt), chars }, `stone (stones 0 to ${i}: ${np} points, ${nt} triangles)`);
      if (np > GEO_LIMITS.builder) overLimit(`stone would make ${np} points (stones 0 to ${i}), more than the ${GEO_LIMITS.builder} it may hold in plain arrays (GEO_LIMITS.builder)`, 'Fewer or smaller stones, or a lower density.');
      if (!s.split_points) for (let c = 0; c < T.length; c++) { const q = sp2.T[c]; vN.push(sp2.N[q * 3], sp2.N[q * 3 + 1], sp2.N[q * 3 + 2]); }
      for (let v = 0; v < src.length; v++) {
        const o = src[v];
        outP.push(OP[v * 3], OP[v * 3 + 1], OP[v * 3 + 2]); outN.push(ON[v * 3], ON[v * 3 + 1], ON[v * 3 + 2]);
        stoneId.push(i); edgeA.push(Math.min(1, Math.max(0, 0.5 + 0.5 * H[o] * 0.02))); rockh.push(local[o * 3 + 1] / S[1]);
        layerA.push(L[0], L[1], L[2]); ownA.push(own); SA.push(S[0], S[1], S[2]); placeA.push(px, py, pz); from.push(i);
      }
      for (const q of OT) outT.push(q + base);
    }
    const g = Geometry.fromPositions(Float32Array.from(outP)), np = outP.length / 3;
    g.points.set('N', 'f32', 3, Float32Array.from(outN));
    g.points.set('stone', 'i32', 1, Int32Array.from(stoneId));
    g.points.set('edge', 'f32', 1, Float32Array.from(edgeA));
    g.points.set('rockh', 'f32', 1, Float32Array.from(rockh));
    g.points.set('layer', 'f32', 3, Float32Array.from(layerA));
    g.points.set('own', 'f32', 1, Float32Array.from(ownA));
    g.points.set('S', 'f32', 3, Float32Array.from(SA));
    g.points.set('place', 'f32', 3, Float32Array.from(placeA));
    for (const a of carry) {
      if (g.points.has(a.name)) continue;
      const d = a.type === 'str' ? new Array(np * a.size) : new a.data.constructor(np * a.size);
      for (let v = 0; v < np; v++) for (let c = 0; c < a.size; c++) d[v * a.size + c] = a.data[from[v] * a.size + c];
      g.points.set(a.name, a.type, a.size, d);
    }
    const nt = outT.length / 3, start = new Uint32Array(nt + 1);
    for (let t = 0; t <= nt; t++) start[t] = t * 3;
    g.setTopology(start, Uint32Array.from(outT), new Uint8Array(nt).fill(1));
    if (!s.split_points) g.verts.set('N', 'f32', 3, Float32Array.from(vN));
    g.detail.stone = { stones: n, triangles: nt, points: np, sharpEdges: sharpTotal, perStone: per };
    return g;
  },
};

const reduce = {
  name: 'reduce', version: 1, category: 'modify',
  summary: 'Fewer triangles with the same shape (quadric error, Garland and Heckbert): flat stretches lose their triangles first, sharp edges and corners keep them; no face is turned over and no two parts of the surface are joined. Open edges stay where they are.',
  inputs: { min: 1, max: 1, doc: 'A mesh (polygons are cut into triangles first). Point attributes survive on the points that stay (not interpolated).' },
  settings: {
    keep: { type: 'number', default: 0.25, min: 0, max: 1, doc: 'Share of the triangles kept (when triangles is 0).' },
    triangles: { type: 'int', max: 1 << 24, default: 0, min: 0, doc: 'Triangles to keep (overrides keep).' },
    maxError: { type: 'number', default: 0, min: 0, doc: 'Stop before a collapse that would move the surface further than this (m); 0: no limit.' },
  },
  reads: ['P', 'polygons'], writes: ['P', 'triangles', 'N (recomputed if present)', 'detail.reduce'],
  example: "g.reduce('lighter', rock, { keep: 0.2 })",
  pitfalls: ['Pieces that share no points are thinned separately but in one queue: the flattest go first, wherever they are.', 'Vertex and prim attributes are dropped.'],
  cook(ctx, [src], s) {
    // (the polygons as triangles, and their corners and the points copied into plain arrays for the reduction, before they
    // are made)
    let nt0 = 0; for (let p = 0; p < src.primCount; p++) if (src.primClosed[p]) nt0 += Math.max(0, src.primStart[p + 1] - src.primStart[p] - 2);
    (ctx.alloc ? ctx : nodeMemory(ctx.limits, 'reduce')).reserve(4 * nt0 + 2 * (3 * nt0 + src.P.length), `the mesh as triangles (${nt0}), their corners and its points in plain arrays`);
    const { tri } = triangulate(src), T = Array.from(tri, v => src.vertPoint[v]), P = Array.from(src.P);
    const target = s.triangles > 0 ? s.triangles : Math.round(s.keep * T.length / 3);
    const r = M.reduceMesh(P, T, { target, maxError: s.maxError > 0 ? s.maxError : Infinity });
    const keepIdx = []; for (let v = 0; v < r.map.length; v++) if (r.map[v] >= 0) keepIdx[r.map[v]] = v;
    const g = new Geometry(); g.points = src.points.select(keepIdx);
    g.points.get('P').data.set(r.P);
    const nt = r.T.length / 3, start = new Uint32Array(nt + 1); for (let t = 0; t <= nt; t++) start[t] = t * 3;
    g.setTopology(start, Uint32Array.from(r.T), new Uint8Array(nt).fill(1));
    if (g.points.has('N')) { const N = M.vertexNormals(r.P, r.T); g.points.get('N').data.set(N); }
    g.detail = structuredClone(src.detail); g.detail.reduce = { before: T.length / 3, after: nt };
    return g;
  },
};

export default [stone, reduce];
