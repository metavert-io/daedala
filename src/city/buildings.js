// Buildings by typology, on lots that know their street (from parcels): each typology decides its footprint within the lot,
// its storeys and its roof, and draws walls and roof into a MeshBuilder. Roofs come from the straight skeleton (hip, gable,
// gable-fronted, mansard), or are flat behind a parapet, or sawtoothed over a factory floor. Windows, doors and the wear of
// years are the renderer's business: every vertex carries uv in metres (u along the wall, v above the street), a material,
// the building's id, and four numbers: [born, died, style, storey height]. Facade (the op) can take the footprints this
// writes for full detail close up. Browser-safe.
import { MeshBuilder, MAT } from './mesh.js';
import { roof as roofOf, inset, straightSkeleton } from './skeleton.js';
import { signedArea, clipHalfPlane, minAreaRect, pointInPolygon, dedupe } from './geom2.js';
import { rng } from '../rand.js';

// wall and roof materials and window patterns, as the shader numbers them; style = wall + 16 roof + 256 windows
export const WALL = { stone: 0, timber: 1, brick: 2, stucco: 3, concrete: 4, glass: 5, render: 6, metal: 7, sandstone: 8, darkbrick: 9 };
export const ROOFS = { thatch: 0, tile: 1, slate: 2, metal: 3, flat: 4, green: 5, copper: 6, glass: 7 };
export const WINDOWS = { cottage: 0, sash: 1, shop: 2, office: 3, curtain: 4, industrial: 5, none: 6, church: 7, hall: 8, mill: 9, loft: 10 };
export const styleOf = (wall, roof, windows) => wall + 16 * roof + 256 * windows;

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
// a lot's frame from its street edge: o on the street, t along it, n into the lot
function frameOf(lot, front) {
  if (front) {
    let [a, b] = front;
    // n must point into the lot: the street edge is walked with the lot on its left
    let cx = 0, cz = 0; for (const p of lot) { cx += p[0]; cz += p[1]; } cx /= lot.length; cz /= lot.length;
    if ((b[0] - a[0]) * (cz - a[1]) - (b[1] - a[1]) * (cx - a[0]) < 0) [a, b] = [b, a];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, t = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
    return { o: a, t, n: [-t[1], t[0]], L };
  }
  const box = minAreaRect(lot), t = [box.ux, box.uz], n = [-t[1], t[0]], o = [box.cx - t[0] * box.hl - n[0] * box.hw, box.cz - t[1] * box.hl - n[1] * box.hw];
  return { o, t, n, L: box.hl * 2 };
}
const at = (F, s, d) => [F.o[0] + F.t[0] * s + F.n[0] * d, F.o[1] + F.t[1] * s + F.n[1] * d];
const local = (F, p) => { const q = sub(p, F.o); return [q[0] * F.t[0] + q[1] * F.t[1], q[0] * F.n[0] + q[1] * F.n[1]]; };
const rectIn = (F, s0, s1, d0, d1) => [at(F, s0, d0), at(F, s1, d0), at(F, s1, d1), at(F, s0, d1)];
const inside = (poly, pts) => pts.every(p => pointInPolygon(p[0], p[1], poly));
// Where a church's nave goes on a lot: { F, s0, w, D0, len, chapel } for rectIn(F, s0, s0 + w, D0, D0 + len), the tower end
// at depth D0 (toward the street). First the old way (centred on the front, 9 m back, shrunk until it fits); else the
// largest nave (by area, nearer the street better) on the lot's own axes and the front's, its centre on a 3 m grid; else a
// chapel on the lot's rectangle.
function churchFit(lot, front) {
  const F = frameOf(lot, front), L = F.L;
  let w = Math.min(14, L * 0.5), len = 34, s0 = (L - w) / 2;
  for (let k = 0; k < 8; k++) { if (inside(lot, rectIn(F, s0, s0 + w, 9, 9 + len))) return { F, s0, w, D0: 9, len }; len *= 0.85; w *= 0.92; s0 = (L - w) / 2; }
  const box = minAreaRect(lot), fm = front ? [(front[0][0] + front[1][0]) / 2, (front[0][1] + front[1][1]) / 2] : [box.cx, box.cz];
  const axes = [[box.ux, box.uz], [-box.uz, box.ux], F.n];
  let best = null, bs = -Infinity;
  for (const u0 of axes) for (const W of [14, 12, 10, 8]) for (const LEN of [36, 30, 25, 20, 16]) {
    if (W * LEN <= (best ? best.w * best.len : 0)) continue;
    for (let a = -box.hl; a <= box.hl; a += 3) for (let b = -box.hw; b <= box.hw; b += 3) {
      const cx = box.cx + box.ux * a - box.uz * b, cz = box.cz + box.uz * a + box.ux * b; if (!pointInPolygon(cx, cz, lot)) continue;
      // the nave's axis u, its tower end the one nearer the street
      const end = sg => [cx + u0[0] * sg * LEN / 2, cz + u0[1] * sg * LEN / 2], sg = Math.hypot(...end(1).map((v, i) => v - fm[i])) < Math.hypot(...end(-1).map((v, i) => v - fm[i])) ? -1 : 1;
      const n = [u0[0] * sg, u0[1] * sg], t = [n[1], -n[0]], o = [cx - n[0] * LEN / 2 - t[0] * W / 2, cz - n[1] * LEN / 2 - t[1] * W / 2], G = { o, t, n, L: W };
      if (!inside(lot, rectIn(G, 0, W, 0, LEN))) continue;
      const sc = W * LEN - 0.4 * Math.hypot(o[0] + t[0] * W / 2 - fm[0], o[1] + t[1] * W / 2 - fm[1]);
      if (sc > bs) { bs = sc; best = { F: G, s0: 0, w: W, D0: 0, len: LEN }; }
    }
  }
  if (best) return best;
  // a chapel: the lot's rectangle less a margin
  const W = Math.max(4, Math.min(9, box.hw * 2 - 2)), LEN = Math.max(6, Math.min(16, box.hl * 2 - 2)), n = [box.ux, box.uz], t = [n[1], -n[0]];
  return { F: { o: [box.cx - n[0] * LEN / 2 - t[0] * W / 2, box.cz - n[1] * LEN / 2 - t[1] * W / 2], t, n, L: W }, s0: 0, w: W, D0: 0, len: LEN, chapel: true };
}
const ccw = p => (signedArea(p) < 0 ? p.slice().reverse() : p);

// the lot up to depth D from its street
const frontPart = (lot, F, D) => dedupe(clipHalfPlane(ccw(lot), F.n[0], F.n[1], D + F.n[0] * F.o[0] + F.n[1] * F.o[1]), 1e-6);
// a mitred outset (eaves overhang)
function outset(poly, d) {
  const p = ccw(poly), n = p.length, out = [];
  for (let i = 0; i < n; i++) {
    const a = p[(i - 1 + n) % n], b = p[i], c = p[(i + 1) % n];
    const t1 = sub(b, a), t2 = sub(c, b), l1 = Math.hypot(...t1) || 1, l2 = Math.hypot(...t2) || 1;
    const n1 = [t1[1] / l1, -t1[0] / l1], n2 = [t2[1] / l2, -t2[0] / l2];
    let m = [n1[0] + n2[0], n1[1] + n2[1]]; const ml = Math.hypot(...m) || 1; m = [m[0] / ml, m[1] / ml];
    const cosh = Math.max(0.35, m[0] * n1[0] + m[1] * n1[1]);
    out.push([b[0] + m[0] * d / cosh, b[1] + m[1] * d / cosh]);
  }
  return out;
}

// clip a triangle (3D, y up) to y <= h: the polygon below
function clipBelow(tri, h) {
  const out = [];
  for (let i = 0; i < 3; i++) {
    const a = tri[i], b = tri[(i + 1) % 3];
    if (a[1] <= h) out.push(a);
    if ((a[1] < h && b[1] > h) || (a[1] > h && b[1] < h)) { const t = (h - a[1]) / (b[1] - a[1]); out.push([a[0] + (b[0] - a[0]) * t, h, a[2] + (b[2] - a[2]) * t]); }
  }
  return out;
}

// A roof over poly at eaves height y (world), drawn into mb. kind: 'flat' | 'hip' | 'gable' | 'gablefront' | 'mansard' |
// 'sawtooth' | 'pyramid'; pitch (deg); overhang (m); parapet (m, flat roofs); gableIf(a, b) picks gable ends by edge.
// Returns the ridge height above y.
export function addRoof(mb, poly, y, { kind = 'hip', pitch = 35, overhang = 0.35, parapet = 0.8, mansardHeight = 3.2, roofMat = MAT.roof, wallMat = MAT.wall, axis = null } = {}) {
  const t = Math.tan(pitch * Math.PI / 180);
  if (kind === 'flat') {
    mb.set(roofMat); mb.cap(poly, y + 0.05, true);
    if (parapet > 0) {
      const inner = inset(poly, 0.3);
      mb.set(MAT.parapet); mb.walls(poly, y, y + parapet, { vBase: y });
      for (const q of inner) { mb.walls(q, y, y + parapet, { vBase: y, inward: true }); }
      // the parapet's top, as a strip round the outline
      const p = ccw(poly), q = inner.length === 1 && inner[0].length === p.length ? inner[0] : null;
      if (q) for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length], c = q[(i + 1) % q.length], d = q[i]; mb.quad([a[0], y + parapet, a[1]], [b[0], y + parapet, b[1]], [c[0], y + parapet, c[1]], [d[0], y + parapet, d[1]], [[a[0], a[1]], [b[0], b[1]], [c[0], c[1]], [d[0], d[1]]], [0, 1, 0]); }
    }
    return parapet;
  }
  if (kind === 'sawtooth') {
    // teeth across the long axis: a sloping roof up to a glazed north light, every ~9 m
    const box = minAreaRect(poly), ux = box.ux, uz = box.uz, vx = -uz, vz = ux, nT = Math.max(1, Math.round(box.hl * 2 / 9)), w = box.hl * 2 / nT, h = Math.min(3.5, w * 0.4);
    const P = (s, d) => [box.cx + ux * s + vx * d, box.cz + uz * s + vz * d];
    for (let k = 0; k < nT; k++) {
      const s0 = -box.hl + k * w, s1 = s0 + w, A = P(s0, -box.hw), B = P(s1, -box.hw), C = P(s1, box.hw), D = P(s0, box.hw);
      mb.set(roofMat); mb.quad([A[0], y, A[1]], [D[0], y, D[1]], [C[0], y + h, C[1]], [B[0], y + h, B[1]], [[0, 0], [box.hw * 2, 0], [box.hw * 2, w], [0, w]], [-ux * h, w, -uz * h]);
      mb.set(MAT.glass); mb.quad([B[0], y, B[1]], [C[0], y, C[1]], [C[0], y + h, C[1]], [B[0], y + h, B[1]], [[0, 0], [box.hw * 2, 0], [box.hw * 2, h], [0, h]], [ux, 0, uz]);
      mb.set(wallMat); mb.tri([A[0], y, A[1]], [B[0], y, B[1]], [B[0], y + h, B[1]], [[0, 0], [w, 0], [w, h]], [-vx, 0, -vz]); mb.tri([D[0], y, D[1]], [C[0], y, C[1]], [C[0], y + h, C[1]], [[0, 0], [w, 0], [w, h]], [vx, 0, vz]);
    }
    return h;
  }
  // skeleton roofs, on the outline grown by the overhang, dropped so the slope meets the wall top at the eaves
  const eave = overhang > 0 ? outset(poly, overhang) : poly, y0 = y - overhang * t;
  const sk = straightSkeleton(eave);
  if (!sk.ok) return addRoof(mb, poly, y, { kind: 'flat', parapet: 0.3, roofMat });
  let gableIf = null;
  if (kind === 'gablefront' && axis) gableIf = (a, b) => Math.abs((b[0] - a[0]) * axis[0] + (b[1] - a[1]) * axis[1]) / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1) > 0.8;
  if (kind === 'gable' && axis) gableIf = (a, b) => Math.abs((b[0] - a[0]) * axis[0] + (b[1] - a[1]) * axis[1]) / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1) < 0.5;
  const r = roofOf(eave, { kind: kind === 'gablefront' || kind === 'gable' ? 'gable' : 'hip', pitch, sk, gableIf });
  const top = kind === 'mansard' ? mansardHeight : Infinity;
  const rec = mb.record ? { kind, poly: ccw(poly), eave, y, y0, pitch, overhang, top: top < Infinity ? y0 + top : null, tris: [], gables: [], id: mb.cur.id, x: mb.cur.x.slice(), roofMat } : null;
  mb.set(roofMat);
  for (const tr of r.tris) {
    const pts = top < Infinity ? clipBelow(tr, top) : tr;
    if (pts.length < 3) continue;
    for (let k = 1; k + 1 < pts.length; k++) {
      const A = [pts[0][0], pts[0][1] + y0, pts[0][2]], B = [pts[k][0], pts[k][1] + y0, pts[k][2]], C = [pts[k + 1][0], pts[k + 1][1] + y0, pts[k + 1][2]];
      mb.tri(A, B, C, [[pts[0][0], pts[0][2]], [pts[k][0], pts[k][2]], [pts[k + 1][0], pts[k + 1][2]]], [0, 1, 0]);
      rec?.tris.push([A, B, C]);
    }
  }
  if (rec) mb.rec.roofs.push(rec);
  if (top < Infinity) { for (const q of inset(eave, top / t, sk)) { mb.set(MAT.roof); mb.cap(q, y0 + top, true); } }
  // gable ends: the wall continues up to the roof line
  mb.set(wallMat);
  for (const g of r.gables) {
    // the gable stands in the wall's plane (the roof's verge overhangs it): moved in by the overhang, its foot at the eaves
    const e = [g[1][0] - g[0][0], g[1][2] - g[0][2]], el = Math.hypot(...e) || 1, ni = [-e[1] / el * overhang, e[0] / el * overhang];
    const a = [g[0][0] + ni[0], y, g[0][2] + ni[1]], b = [g[1][0] + ni[0], y, g[1][2] + ni[1]], c = [g[2][0] + ni[0], Math.min(g[2][1], top) + y0, g[2][2] + ni[1]];
    // its ends along the wall shrink by the overhang too
    const ux = e[0] / el * overhang, uz = e[1] / el * overhang; a[0] += ux; a[2] += uz; b[0] -= ux; b[2] -= uz;
    mb.tri(a, b, c, [[0, 0], [Math.max(0, el - 2 * overhang), 0], [Math.hypot(c[0] - a[0], c[2] - a[2]), c[1] - y]], [e[1], 0, -e[0]]);
    rec?.gables.push([a, b, c]);
  }
  return Math.min(r.ridge, top) - overhang * t;
}

// Every typology: (mb, lot, front, o) -> { footprints: [{ poly, height (top above base), base }] }. o: { ground (x, z) ->
// height, born, died, seed, storeys, floor, wall, roof, windows, pitch, roofKind, towerId (a tower's shaft drawn under
// its own id), ... }
function common(mb, poly, o, storeys, floor, extra = 0) {
  const pts = ccw(poly); let gmin = Infinity, gmax = -Infinity;
  for (const p of pts) { const h = o.ground(p[0], p[1]); gmin = Math.min(gmin, h); gmax = Math.max(gmax, h); }
  const street = o.street ?? gmax, base = gmin - 0.6, eaves = street + extra + storeys * floor;
  return { pts, base, street, eaves };
}
// the walls; in a terrace (row, block) the side walls on the lot's sides are party walls (no windows; matOf), unless the lot
// is on a corner. `info` tells the close-up detail which face is the front and what the building is.
function body(mb, pts, base, street, eaves, wallMat = MAT.wall, { F = null, party = false, o = {}, type = '' } = {}) {
  mb.set(wallMat);
  const matOf = party && F && !o.corner ? (a, b) => { const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return Math.abs(((b[0] - a[0]) * F.t[0] + (b[1] - a[1]) * F.t[1]) / L) < 0.5 ? MAT.party : wallMat; } : null;
  mb.walls(pts, base, eaves, { vBase: street, matOf, info: { type, front: F ? { t: F.t, n: F.n, o: F.o } : null, corner: !!o.corner, eaves, street, base, storeys: o.storeys, use: o.use, grand: !!o.grand, shop: !!o.shopFront, seed: o.seed ?? 0 } });
}
// a chimney (recorded for the close-up detail: caps and pots)
// (in the stack material, not the plinth's: a renderer colours a house's chimney as its own brick, or stone, with soot)
function chimney(mb, cx, cz, sx, sz, y0, y1, angle = 0) { mb.set(MAT.stack); mb.box(cx, cz, sx, sz, y0, y1, angle); if (mb.record) mb.rec.chimneys.push({ c: [cx, cz], sx, sz, y0, y1, angle, id: mb.cur.id }); }

export const TYPOLOGIES = {
  // a cottage set back in its garden: one or two storeys under a steep gable (thatch or tile), a chimney at one end
  cottage(mb, lot, front, o) {
    const F = frameOf(lot, front), r = rng(o.seed), L = F.L;
    let w = Math.min(L - 2, 7 + r() * 4), d = 6 + r() * 2.5, set = 2 + r() * 4;
    let poly = null, s0 = 0;
    for (let k = 0; k < 6 && !poly; k++) { s0 = (L - w) / 2 + (r() - 0.5) * Math.max(0, L - w - 2) * 0.5; const q = rectIn(F, s0, s0 + w, set, set + d); if (w > 3 && inside(lot, q)) poly = q; else { w *= 0.85; d *= 0.9; set *= 0.7; } }
    if (!poly) return { footprints: [] };
    const st = o.storeys ?? (r() < 0.5 ? 1 : 2), fl = o.floor ?? 2.8, { pts, base, street, eaves } = common(mb, poly, { ...o, street: undefined }, st, fl, 0.3);
    body(mb, pts, base, street, eaves, MAT.wall, { F, o: { ...o, storeys: st }, type: 'cottage' });
    const ridge = addRoof(mb, pts, eaves, { kind: 'gable', pitch: o.pitch ?? 45, overhang: 0.45, axis: F.t });
    // a chimney on the ridge near one end
    const c = at(F, s0 + w * (r() < 0.5 ? 0.18 : 0.82), set + d / 2);
    chimney(mb, c[0], c[1], 0.6, 0.6, eaves + ridge * 0.4, eaves + ridge + 0.8, Math.atan2(F.t[1], F.t[0]));
    return { footprints: [{ poly: pts, base, height: eaves + ridge - base }] };
  },
  // a row house (terrace): the front of its lot, wall to wall with its neighbours; gable-fronted (old towns) or with the
  // ridge along the street (later rows), or a mansard
  row(mb, lot, front, o) {
    const F = frameOf(lot, front), r = rng(o.seed), D = o.depth ?? 10 + r() * 4;
    const poly = frontPart(lot, F, D); if (poly.length < 3 || signedArea(poly) < 15) return { footprints: [] };
    const st = o.storeys ?? 3, fl = o.floor ?? 3.1, { pts, base, street, eaves } = common(mb, poly, o, st, fl, 0.4);
    body(mb, pts, base, street, eaves, MAT.wall, { F, party: true, o: { ...o, storeys: st }, type: o.typeName ?? 'row' });
    const kind = o.roofKind ?? 'gablefront', ridge = addRoof(mb, pts, eaves, { kind, pitch: o.pitch ?? (kind === 'gablefront' ? 52 : 38), overhang: kind === 'mansard' ? 0.15 : 0.25, axis: F.t, mansardHeight: 3 });
    if (kind !== 'flat' && r() < 0.7) { const c = at(F, F.L * (0.15 + 0.7 * r()), D * 0.5); chimney(mb, c[0], c[1], 0.5, 0.9, eaves, eaves + ridge * 0.9 + 0.6); }
    return { footprints: [{ poly: pts, base, height: eaves + ridge - base }] };
  },
  // a perimeter block's share: deeper and taller than a row, flat or mansard roof, its back on the courtyard
  block(mb, lot, front, o) { return TYPOLOGIES.row(mb, lot, front, { roofKind: 'mansard', depth: 13 + rng(o.seed)() * 4, storeys: 5, floor: 3.3, typeName: 'block', ...o }); },
  // a tower on a podium: the podium fills the lot's front, the tower stands back from the street
  tower(mb, lot, front, o) {
    const F = frameOf(lot, front), r = rng(o.seed);
    const pod = frontPart(lot, F, o.podiumDepth ?? 28); if (pod.length < 3 || signedArea(pod) < 100) return TYPOLOGIES.block(mb, lot, front, o);
    const pst = o.podium ?? 3, { pts, base, street, eaves } = common(mb, pod, o, pst, 4.2, 0);
    body(mb, pts, base, street, eaves, MAT.wall, { F, o: { ...o, storeys: pst }, type: 'podium' }); addRoof(mb, pts, eaves, { kind: 'flat', parapet: 1.0 });
    // the tower: a rectangle stepped back from the street, as big as fits
    let w = Math.min(F.L - 6, 22 + r() * 14), d = 18 + r() * 10, s0 = (F.L - w) / 2, poly = null;
    for (let k = 0; k < 8 && !poly; k++) { const q = rectIn(F, s0, s0 + w, 5, 5 + d); if (w > 8 && d > 8 && inside(pod, q)) poly = q; else { w *= 0.85; d *= 0.85; s0 = (F.L - w) / 2; } }
    if (!poly) return { footprints: [{ poly: pts, base, height: eaves - base }] };
    const st = o.storeys ?? 20, top = eaves + st * (o.floor ?? 3.6);
    const podiumId = mb.cur.id, podiumX = mb.cur.x;
    mb.set(MAT.wall, o.towerId ?? mb.cur.id, [mb.cur.x[0], mb.cur.x[1], o.towerStyle ?? mb.cur.x[2], o.floor ?? 3.6]);
    mb.walls(poly, eaves, top, { vBase: eaves, info: { type: 'tower', front: { t: F.t, n: F.n, o: F.o }, eaves: top, street: eaves, base: eaves, storeys: st, use: o.use, seed: o.seed ?? 0 } });
    addRoof(mb, poly, top, { kind: 'flat', parapet: 1.4 });
    // plant on the roof
    const c = at(F, s0 + w / 2, 5 + d / 2); mb.set(MAT.roofStuff); mb.box(c[0], c[1], w * 0.4, d * 0.35, top, top + 3.5, Math.atan2(F.t[1], F.t[0]));
    mb.set(MAT.wall, podiumId, podiumX);
    return { footprints: [{ poly: pts, base, height: eaves - base }, { poly, base, height: top + 3.5 - base }] };
  },
  // a detached house in a suburb: two storeys, hip roof, set back behind a front garden
  house(mb, lot, front, o) {
    const F = frameOf(lot, front), r = rng(o.seed), L = F.L;
    let w = Math.min(L - 4, 9 + r() * 4), d = 8 + r() * 3, set = 5 + r() * 3, poly = null;
    for (let k = 0; k < 6 && !poly; k++) { const s0 = (L - w) / 2, q = rectIn(F, s0, s0 + w, set, set + d); if (w > 4 && inside(lot, q)) poly = q; else { w *= 0.85; d *= 0.9; set *= 0.75; } }
    if (!poly) return { footprints: [] };
    const { pts, base, street, eaves } = common(mb, poly, { ...o, street: undefined }, o.storeys ?? 2, 2.9, 0.4);
    body(mb, pts, base, street, eaves, MAT.wall, { F, o: { ...o, storeys: o.storeys ?? 2 }, type: 'house' });
    const ridge = addRoof(mb, pts, eaves, { kind: r() < 0.5 ? 'hip' : 'gable', pitch: o.pitch ?? 28, overhang: 0.6, axis: F.t });
    return { footprints: [{ poly: pts, base, height: eaves + ridge - base }] };
  },
  // a warehouse or factory shed: most of the lot, tall single storey, gable or sawtooth roof; factories get chimneys
  shed(mb, lot, front, o) {
    const r = rng(o.seed), box = minAreaRect(lot), m = 3 + r() * 3;
    let hl = Math.max(4, box.hl - m), hw = Math.max(4, box.hw - m), poly = null;
    for (let k = 0; k < 8 && !poly; k++) { const q = [[-hl, -hw], [hl, -hw], [hl, hw], [-hl, hw]].map(([s, d]) => [box.cx + box.ux * s - box.uz * d, box.cz + box.uz * s + box.ux * d]); if (inside(lot, q)) poly = q; else { hl *= 0.88; hw *= 0.88; } }
    if (!poly) return { footprints: [] };
    const { pts, base, street, eaves } = common(mb, poly, { ...o, street: undefined }, 1, o.height ?? 8 + r() * 5, 0);
    const Fs = front ? frameOf(lot, front) : null;
    body(mb, pts, base, street, eaves, MAT.wall, { F: Fs, o: { ...o, storeys: 1 }, type: 'shed' });
    const kind = o.roofKind ?? (o.factory ? 'sawtooth' : 'gable');
    const ridge = addRoof(mb, pts, eaves, { kind, pitch: 18, overhang: 0.3, axis: [box.ux, box.uz] });
    let top = eaves + ridge; const marks = [];
    if (o.factory) for (let k = 0; k < 1 + Math.floor(r() * 2); k++) { const s = (r() - 0.5) * hl, ch = 22 + r() * 18, cx = box.cx + box.ux * s + box.uz * (hw - 2), cz = box.cz + box.uz * s - box.ux * (hw - 2); mb.set(MAT.stack); mb.cylinder(cx, cz, 1.3, 0.9, base, eaves + ch, 10, true); top = Math.max(top, eaves + ch); marks.push({ kind: 'stack', x: cx, y: eaves + ch, z: cz, r: 0.9, smoke: 'coal' }); }
    return { footprints: [{ poly: pts, base, height: top - base }], marks };
  },
  // a church: nave along the lot, a tower with a spire at the street end
  church(mb, lot, front, o) {
    const r = rng(o.seed);
    // the nave: centred on the street front, 9 m back (shrunk to fit); on a lot that will not take that (a wedge with its
    // narrow end on the street, say) the largest nave the lot holds on its own axes, its tower end toward the street; a
    // small chapel at least, never a plain block (a row with a church's eleven-metre storeys stood as a tall slab)
    const fit = churchFit(lot, front);
    const { F, s0, w, D0 } = fit, nave = rectIn(F, s0, s0 + w, D0, D0 + fit.len);
    const { pts, base, street, eaves } = common(mb, nave, o, 1, fit.chapel ? 7 : 11, 0);
    body(mb, pts, base, street, eaves, MAT.wall, { F, o: { ...o, storeys: 1 }, type: 'church' });
    const ridge = addRoof(mb, pts, eaves, { kind: 'gable', pitch: 50, overhang: 0.3, axis: F.n });
    // the tower at the street end, in front of the nave (or over its first bay if the lot ends there)
    const tw = Math.min(7, w * 0.6), sA = s0 + (w - tw) / 2, sB = s0 + (w + tw) / 2;
    let tq = rectIn(F, sA, sB, D0 - tw + 1, D0 + 1), td = D0 + 0.5 - tw / 2;
    if (!inside(lot, tq)) { tq = rectIn(F, sA, sB, D0, D0 + tw); td = D0 + tw / 2; }
    const th = eaves + ridge + (fit.chapel ? 4 : 10 + r() * 8);
    mb.set(MAT.wall); mb.walls(tq, base, th, { vBase: street, info: { type: 'churchtower', front: { t: F.t, n: F.n, o: F.o }, eaves: th, street, base, storeys: 1, use: o.use, seed: o.seed ?? 0 } }); mb.cap(tq, th, true);
    // the spire: a tall pyramid
    const c = at(F, s0 + w / 2, td), sh = (fit.chapel ? 7 : 14) + r() * (fit.chapel ? 5 : 12);
    mb.set(MAT.roof); for (let k = 0; k < 8; k++) { const a0 = (k / 8) * Math.PI * 2, a1 = ((k + 1) / 8) * Math.PI * 2, R = tw * 0.55; mb.tri([c[0] + Math.cos(a0) * R, th, c[1] + Math.sin(a0) * R], [c[0] + Math.cos(a1) * R, th, c[1] + Math.sin(a1) * R], [c[0], th + sh, c[1]], [[0, 0], [1, 0], [0.5, sh]], [Math.cos((a0 + a1) / 2), 0.4, Math.sin((a0 + a1) / 2)]); }
    return { footprints: [{ poly: pts, base, height: eaves + ridge - base }, { poly: tq, base, height: th + sh - base }] };
  },
  // a market hall: a broad hall under one big hip roof
  market(mb, lot, front, o) {
    const F = frameOf(lot, front), L = F.L;
    // (hallWidth, hallDepth: a smaller hall on the lot's front side, leaving the rest open: a market square's hall)
    let w = Math.min(L - 6, o.hallWidth ?? 40), d = o.hallDepth ?? 24, poly = null;
    for (let k = 0; k < 8 && !poly; k++) { const q = rectIn(F, (L - w) / 2, (L + w) / 2, 4, 4 + d); if (inside(lot, q)) poly = q; else { w *= 0.88; d *= 0.88; } }
    if (!poly) return TYPOLOGIES.row(mb, lot, front, o);
    const { pts, base, street, eaves } = common(mb, poly, o, 1, 8, 0);
    body(mb, pts, base, street, eaves, MAT.wall, { F, o: { ...o, storeys: 1 }, type: 'market' });
    const ridge = addRoof(mb, pts, eaves, { kind: 'hip', pitch: 32, overhang: 1.2 });
    return { footprints: [{ poly: pts, base, height: eaves + ridge - base }] };
  },
  // a railway station: a booking hall on the street and a long train shed behind it, glazed along its ridge
  station(mb, lot, front, o) {
    const F = frameOf(lot, front), L = F.L;
    let w = Math.min(L - 4, 60), d = 16, hall = null;
    for (let k = 0; k < 8 && !hall; k++) { const q = rectIn(F, (L - w) / 2, (L + w) / 2, 3, 3 + d); if (inside(lot, q)) hall = q; else { w *= 0.88; d *= 0.9; } }
    if (!hall) return TYPOLOGIES.row(mb, lot, front, o);
    const { pts, base, street, eaves } = common(mb, hall, o, 2, 5.5, 0);
    body(mb, pts, base, street, eaves, MAT.wall, { F, o: { ...o, storeys: 2 }, type: 'station' }); const ridge = addRoof(mb, pts, eaves, { kind: 'mansard', pitch: 60, overhang: 0.3, mansardHeight: 4 });
    // the clock tower in the middle
    const c = at(F, L / 2, 3 + d / 2); mb.set(MAT.wall); mb.box(c[0], c[1], 6, 6, base, eaves + ridge + 12, Math.atan2(F.t[1], F.t[0])); mb.set(MAT.roof); mb.box(c[0], c[1], 6.6, 6.6, eaves + ridge + 12, eaves + ridge + 13.2, Math.atan2(F.t[1], F.t[0]));
    let sd = 80, shed = null;
    for (let k = 0; k < 8 && !shed; k++) { const q = rectIn(F, (L - w) / 2, (L + w) / 2, 3 + d, 3 + d + sd); if (inside(lot, q)) shed = q; else sd *= 0.85; }
    const out = [{ poly: pts, base, height: eaves + ridge + 13.2 - base }];
    if (shed) { const s = common(mb, shed, o, 1, 9, 0); mb.set(MAT.steel); mb.walls(s.pts, s.base, s.eaves, { vBase: s.street }); const rr = addRoof(mb, s.pts, s.eaves, { kind: 'gable', pitch: 26, overhang: 0.5, axis: F.n, roofMat: MAT.glass, wallMat: MAT.steel }); out.push({ poly: s.pts, base: s.base, height: s.eaves + rr - s.base }); }
    return { footprints: out };
  },
};

// Build buildings into a MeshBuilder: list of { type, lot, front, born, died, style, seed, ...typology options }.
// ground (x, z) -> height. Returns { mb, footprints: [{ poly, base, height, born, died, id }], marks: [{ kind, x, y, z,
// id, ... }] } (marks: where a page puts things that move or smoke: 'stack' tops, water 'wheel's, 'hoist's, a 'slip''s ship).
// each(mb, footprints): called after each building (an op holds what the builder has grown to to a node's limits).
export function buildBuildings(list, { ground, mb = new MeshBuilder(), each = null } = {}) {
  const footprints = [], marks = [];
  list.forEach((b, id) => {
    const T = TYPOLOGIES[b.type]; if (!T) throw new Error(`unknown typology ${b.type}`);
    mb.set(MAT.wall, b.id ?? id, [b.born ?? -1e9, b.died ?? 1e9, b.style ?? 0, b.floor ?? 3]);
    const res = T(mb, b.lot, b.front ?? null, { ground, seed: b.seed ?? id, ...b });
    for (const f of res.footprints) footprints.push({ ...f, born: b.born ?? -1e9, died: b.died ?? 1e9, id: b.id ?? id });
    for (const m of res.marks ?? []) marks.push({ ...m, id: b.id ?? id, born: b.born ?? -1e9, died: b.died ?? 1e9 });
    each?.(mb, footprints);
  });
  return { mb, footprints, marks };
}

// ---------------------------------------------------------------------------------------------------------- industry
// Works, mills and yards, and the shops and halls of commerce. Each returns its footprints and its marks (chimney tops for
// smoke, water wheels, hoists, slipways). Their walls are building walls (windows by the style's pattern, close-up detail);
// frames, stacks, holders and gantries are steel, plinth or timber.
// a rectangle in a lot's frame that fits: s along the street from s0 (centred when s0 is null), d into the lot from d0;
// shrunk until it fits (null if it never does)
function fit(lot, F, w, d, d0 = 2, s0 = null, minW = 4, minD = 4) {
  for (let k = 0; k < 14; k++) {
    const a = s0 ?? (F.L - w) / 2, q = rectIn(F, a, a + w, d0, d0 + d);
    if (w >= minW && d >= minD && inside(lot, q)) return { poly: q, s0: a, w, d0, d };
    w *= 0.9; d *= 0.9; d0 *= 0.8;
  }
  return null;
}
// a lot's frame along its long side (for yards and works with no street edge given)
function longFrame(lot) { const box = minAreaRect(lot), t = [box.ux, box.uz], n = [-t[1], t[0]]; return { o: [box.cx - t[0] * box.hl - n[0] * box.hw, box.cz - t[1] * box.hl - n[1] * box.hw], t, n, L: box.hl * 2, D: box.hw * 2 }; }
// a round chimney stack (tapering, with a cap): its top is a mark for smoke
function stack(mb, marks, x, z, y0, y1, r0 = 1.6, r1 = 1.05, smoke = 'coal') {
  mb.set(MAT.stack); mb.cylinder(x, z, r0, r1, y0, y1, 10, true); mb.set(MAT.rail); mb.cylinder(x, z, r1 + 0.25, r1 + 0.25, y1 - 1.2, y1, 10, true);
  marks.push({ kind: 'stack', x, y: y1, z, r: r1, smoke });
}
// a square stack (brick works, early factories)
function squareStack(mb, marks, x, z, y0, y1, s = 2.6, angle = 0, smoke = 'coal') {
  mb.set(MAT.stack); mb.box(x, z, s, s, y0, y1, angle); mb.set(MAT.rail); mb.box(x, z, s + 0.5, s + 0.5, y1 - 1, y1 + 0.2, angle);
  marks.push({ kind: 'stack', x, y: y1 + 0.2, z, r: s * 0.4, smoke });
}
const dirOf = F => Math.atan2(F.t[1], F.t[0]);
// the lowest ground under a polygon (corners and edge midpoints), less a little: where its walls start
const gmin = (o, pts) => { let m = Infinity; for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; m = Math.min(m, o.ground(a[0], a[1]), o.ground((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)); } return m - 0.6; };

Object.assign(TYPOLOGIES, {
  // a mill: a long block of four to six storeys along the street, rows of windows, a stair tower at one end; steam mills an
  // engine house and a chimney behind. converted: a glass penthouse on a flat roof (lofts)
  mill(mb, lot, front, o) {
    const F = frameOf(lot, front), r = rng(o.seed), marks = [];
    const R = fit(lot, F, Math.min(F.L - 3, o.length ?? 70 + r() * 40), o.depth ?? 15 + r() * 6, 2); if (!R) return TYPOLOGIES.shed(mb, lot, front, o);
    const st = o.storeys ?? 4 + Math.floor(r() * 3), fl = o.floor ?? 3.7, { pts, base, street, eaves } = common(mb, R.poly, o, st, fl, 0.5);
    body(mb, pts, base, street, eaves, MAT.wall, { F, o: { ...o, storeys: st }, type: 'shed' });
    const flat = (o.roofKind ?? (r() < 0.5 ? 'gable' : 'flat')) === 'flat';
    const ridge = addRoof(mb, pts, eaves, flat ? { kind: 'flat', parapet: 1.0 } : { kind: 'gable', pitch: 24, overhang: 0.3, axis: F.t });
    const out = [{ poly: pts, base, height: eaves + ridge - base }];
    // the stair tower: at one end, standing a storey and a pyramid cap above the roof
    const tw = 6.5, tq = rectIn(F, R.s0 + 1.5, R.s0 + 1.5 + tw, R.d0 + R.d - 1, R.d0 + R.d + tw - 1);
    if (inside(lot, tq)) { const tt = eaves + fl * 1.4; mb.set(MAT.wall); mb.walls(tq, base, tt, { vBase: street, info: { type: 'shed', front: null, eaves: tt, street, base, storeys: st + 1, use: o.use, seed: o.seed ?? 0 } }); addRoof(mb, tq, tt, { kind: 'hip', pitch: 42, overhang: 0.3 }); out.push({ poly: tq, base, height: tt + 3 - base }); }
    if (o.steam) {
      const eq = rectIn(F, R.s0 + R.w - 13, R.s0 + R.w - 3, R.d0 + R.d, R.d0 + R.d + 9);
      if (inside(lot, eq)) { mb.set(MAT.wall); mb.walls(eq, base, street + 9, { vBase: street, info: { type: 'shed', eaves: street + 9, street, base, storeys: 2, use: o.use, seed: (o.seed ?? 0) + 1 } }); addRoof(mb, eq, street + 9, { kind: 'gable', pitch: 30, overhang: 0.3, axis: F.n }); out.push({ poly: eq, base, height: 13 }); }
      const c = at(F, R.s0 + R.w - 2.5, R.d0 + R.d + 11), cq = rectIn(F, R.s0 + R.w - 4.5, R.s0 + R.w - 0.5, R.d0 + R.d + 9, R.d0 + R.d + 13);
      const cc = inside(lot, cq) ? c : at(F, R.s0 + R.w - 3, R.d0 + R.d - 3), ch = (o.stackHeight ?? 38 + r() * 18);
      const cp = [[cc[0] - 1.5, cc[1] - 1.5], [cc[0] + 1.5, cc[1] - 1.5], [cc[0] + 1.5, cc[1] + 1.5], [cc[0] - 1.5, cc[1] + 1.5]], cb = Math.min(base, gmin(o, cp)); stack(mb, marks, cc[0], cc[1], cb, street + ch, 1.9, 1.15); out.push({ poly: cp, base: cb, height: street + ch - cb });
    }
    if (o.converted && flat) { const pq = rectIn(F, R.s0 + 4, R.s0 + R.w * 0.55, R.d0 + 2.5, R.d0 + R.d - 2.5); mb.set(MAT.glass); mb.walls(pq, eaves, eaves + 3.4); mb.set(MAT.roof); mb.cap(pq, eaves + 3.5, true); out.push({ poly: pq, base, height: eaves + 3.5 - base }); }
    return { footprints: out, marks };
  },
  // a warehouse: five storeys or so wall to wall with the quay or street, its gable to the front, a hoist's lucam at the top
  warehouse(mb, lot, front, o) {
    const F = frameOf(lot, front), r = rng(o.seed), marks = [];
    const R = fit(lot, F, Math.min(F.L - 2, 26 + r() * 18), o.depth ?? 22 + r() * 10, 1); if (!R) return TYPOLOGIES.shed(mb, lot, front, o);
    const st = o.storeys ?? 4 + Math.floor(r() * 3), fl = o.floor ?? 3.3, { pts, base, street, eaves } = common(mb, R.poly, o, st, fl, 0.6);
    body(mb, pts, base, street, eaves, MAT.wall, { F, o: { ...o, storeys: st }, type: 'shed' });
    const ridge = addRoof(mb, pts, eaves, { kind: o.roofKind ?? 'gablefront', pitch: 34, overhang: 0.25, axis: F.t });
    // the lucam: a timber hood over the loading doors, high on the front
    const h = at(F, R.s0 + R.w / 2, R.d0 - 0.6); mb.set(MAT.timber); mb.box(h[0], h[1], 2.6, 1.4, eaves - 0.5, eaves + 2.2, dirOf(F));
    marks.push({ kind: 'hoist', x: h[0], y: eaves + 1, z: h[1], dir: [-F.n[0], -F.n[1]] });
    return { footprints: [{ poly: pts, base, height: eaves + ridge - base }], marks };
  },
  // works: an office range on the street, workshops behind under sawtooth roofs, one or two chimneys (factory, engineering)
  works(mb, lot, front, o) {
    const F = frameOf(lot, front), r = rng(o.seed), marks = [], out = [];
    const off = fit(lot, F, Math.min(F.L - 4, 40), 10, 2); if (!off) return TYPOLOGIES.shed(mb, lot, front, { ...o, factory: true });
    const s1 = common(mb, off.poly, o, o.officeStoreys ?? 3, 3.6, 0.5);
    body(mb, s1.pts, s1.base, s1.street, s1.eaves, MAT.wall, { F, o: { ...o, storeys: 3 }, type: 'shed' });
    addRoof(mb, s1.pts, s1.eaves, { kind: 'flat', parapet: 0.9 }); out.push({ poly: s1.pts, base: s1.base, height: s1.eaves + 0.9 - s1.base });
    // the shops behind: as deep and wide as the lot allows
    const sh = fit(lot, F, Math.min(F.L - 4, 90), 70, off.d0 + off.d + 1.5, null, 8, 8);
    if (sh) {
      const s2 = common(mb, sh.poly, { ...o, street: undefined }, 1, o.shopHeight ?? 8 + r() * 3, 0);
      body(mb, s2.pts, s2.base, s2.street, s2.eaves, MAT.wall, { F: null, o: { ...o, storeys: 1 }, type: 'shed' });
      const rid = addRoof(mb, s2.pts, s2.eaves, { kind: o.foundry ? 'gable' : 'sawtooth', pitch: 20, overhang: 0.3, axis: F.n });
      // a foundry's ridge vent and its cupolas
      if (o.foundry) { const v = rectIn(F, sh.s0 + 3, sh.s0 + sh.w - 3, sh.d0 + sh.d / 2 - 1.6, sh.d0 + sh.d / 2 + 1.6); mb.set(MAT.roofStuff); mb.walls(v, s2.eaves + rid - 0.5, s2.eaves + rid + 1.6); mb.set(MAT.roof); mb.cap(v, s2.eaves + rid + 1.7, true); for (let k = 0; k < 2; k++) { const c = at(F, sh.s0 + sh.w * (0.3 + 0.4 * k), sh.d0 + 4); stack(mb, marks, c[0], c[1], s2.eaves, s2.eaves + rid + 7, 1.4, 1.2, 'fire'); } }
      out.push({ poly: s2.pts, base: s2.base, height: s2.eaves + rid + 2 - s2.base });
      if (o.steam !== false) for (let k = 0; k < (o.stacks ?? 1 + Math.floor(r() * 2)); k++) { const c = at(F, sh.s0 + sh.w * (k ? 0.82 : 0.12), sh.d0 + sh.d - 3.5), h = s2.street + (o.stackHeight ?? 32 + r() * 16), cp = [[c[0] - 1.5, c[1] - 1.5], [c[0] + 1.5, c[1] - 1.5], [c[0] + 1.5, c[1] + 1.5], [c[0] - 1.5, c[1] + 1.5]], cb = Math.min(s2.base, gmin(o, cp)); stack(mb, marks, c[0], c[1], cb, h); out.push({ poly: cp, base: cb, height: h - cb }); }
    }
    return { footprints: out, marks };
  },
  // a brickworks: bottle kilns and a drying shed (before the 1860s), then a long ring kiln with its tall square chimney
  brickworks(mb, lot, front, o) {
    const F = frameOf(lot, front), r = rng(o.seed), marks = [], out = [];
    const ring = (o.kiln ?? ((o.born ?? 1900) >= 1860 ? 'ring' : 'bottle')) === 'ring';
    const shed = fit(lot, F, Math.min(F.L - 6, 46), 9, 2);
    if (shed) { const s = common(mb, shed.poly, { ...o, street: undefined }, 1, 4.2, 0); mb.set(MAT.timber); mb.walls(s.pts, s.base, s.eaves); addRoof(mb, s.pts, s.eaves, { kind: 'gable', pitch: 24, overhang: 0.6, axis: F.t, roofMat: MAT.roof, wallMat: MAT.timber }); out.push({ poly: s.pts, base: s.base, height: 8 }); }
    const d0 = (shed ? shed.d0 + shed.d : 0) + 4;
    if (ring) {
      const K = fit(lot, F, Math.min(F.L - 8, 64), 16, d0, null, 12, 8);
      if (K) {
        const s = common(mb, K.poly, { ...o, street: undefined }, 1, 4.5, 0);
        body(mb, s.pts, s.base, s.street, s.eaves, MAT.wall, { F: null, o: { ...o, storeys: 1 }, type: 'shed' }); const rid = addRoof(mb, s.pts, s.eaves, { kind: 'gable', pitch: 22, overhang: 0.5, axis: F.t });
        out.push({ poly: s.pts, base: s.base, height: s.eaves + rid - s.base });
        const c = at(F, K.s0 + K.w / 2, K.d0 + K.d / 2); squareStack(mb, marks, c[0], c[1], s.eaves, s.street + (o.stackHeight ?? 36 + r() * 10), 3.0, dirOf(F));
      }
    } else {
      for (let k = 0; k < 3; k++) {
        const c = at(F, F.L * (0.25 + 0.25 * k), d0 + 8); if (!pointInPolygon(c[0], c[1], lot)) continue;
        const sq = rectIn(F, F.L * (0.25 + 0.25 * k) - 6, F.L * (0.25 + 0.25 * k) + 6, d0 + 2, d0 + 14); if (!inside(lot, sq)) continue;
        const g = gmin(o, sq);
        mb.set(MAT.stack); mb.cylinder(c[0], c[1], 5.2, 4.6, g, g + 4, 12, false); mb.cylinder(c[0], c[1], 4.6, 1.6, g + 4, g + 11, 12, false); mb.cylinder(c[0], c[1], 1.6, 1.3, g + 11, g + 14, 12, true);
        marks.push({ kind: 'stack', x: c[0], y: g + 14, z: c[1], r: 1.3, smoke: 'kiln' });
        out.push({ poly: sq, base: g, height: 14.5 });
      }
    }
    if (!out.length) return TYPOLOGIES.shed(mb, lot, front, o);
    return { footprints: out, marks };
  },
  // a gasworks: one or two gasholders (a steel bell in a frame of columns and rings) and the retort house with its chimney;
  // frameOnly: the frame alone (the holder kept as a landmark in a park)
  gasholder(mb, lot, front, o) {
    const F = front ? frameOf(lot, front) : longFrame(lot), r = rng(o.seed), marks = [], out = [];
    const box = minAreaRect(lot), R0 = Math.min(o.radius ?? 24, box.hw - 3, box.hl / (o.frameOnly ? 1 : 2) - 3);
    if (R0 < 6) return TYPOLOGIES.shed(mb, lot, front, o);
    const n = o.frameOnly ? 1 : Math.max(1, Math.min(2, Math.floor((box.hl * 2) / (2 * R0 + 8))));
    for (let k = 0; k < n; k++) {
      const s = n === 1 ? 0 : (k ? 1 : -1) * (R0 + 3), cx = box.cx + box.ux * s, cz = box.cz + box.uz * s, g = gmin(o, Array.from({ length: 12 }, (_, q) => [cx + Math.cos(q / 12 * Math.PI * 2) * (R0 + 0.5), cz + Math.sin(q / 12 * Math.PI * 2) * (R0 + 0.5)]));
      const H = R0 * 1.5 + 6, bell = H * (0.55 + 0.35 * r()), cols = 12;
      if (!o.frameOnly) { mb.set(MAT.steel); mb.cylinder(cx, cz, R0 - 0.6, R0 - 0.6, g, g + bell, 24, true); }
      mb.set(MAT.steel);
      const P = q => [cx + Math.cos(q / cols * Math.PI * 2) * R0, cz + Math.sin(q / cols * Math.PI * 2) * R0];
      for (let q = 0; q < cols; q++) { const p = P(q); mb.box(p[0], p[1], 0.9, 0.9, g, g + H, q / cols * Math.PI * 2); }
      for (const y of [H * 0.34, H * 0.67, H]) for (let q = 0; q < cols; q++) mb.boxAlong(P(q), P(q + 1), 0.5, g + y - 0.7, g + y);
      out.push({ poly: Array.from({ length: 8 }, (_, q) => [cx + Math.cos(q / 8 * Math.PI * 2) * (R0 + 0.5), cz + Math.sin(q / 8 * Math.PI * 2) * (R0 + 0.5)]), base: g, height: H });
    }
    return { footprints: out, marks };
  },
  // a deep mine's pithead: the steel headframe over the shaft (two legs, the stays back to the winding house, sheaves at the
  // top), the winding engine house and its chimney; timber: an older, lower wooden frame
  headframe(mb, lot, front, o) {
    const F = frameOf(lot, front), r = rng(o.seed), marks = [], out = [];
    const eh = fit(lot, F, 16, 11, (F.L > 0 ? 24 : 20), null, 8, 6); if (!eh) return TYPOLOGIES.shed(mb, lot, front, o);
    const s = common(mb, eh.poly, { ...o, street: undefined }, 2, 5, 0);
    body(mb, s.pts, s.base, s.street, s.eaves, MAT.wall, { F, o: { ...o, storeys: 2 }, type: 'shed' }); const rid = addRoof(mb, s.pts, s.eaves, { kind: 'gable', pitch: 30, overhang: 0.3, axis: F.n });
    out.push({ poly: s.pts, base: s.base, height: s.eaves + rid - s.base });
    const sh = at(F, eh.s0 + eh.w / 2, Math.max(4, eh.d0 - 14)), H = o.timber ? 15 : 26 + r() * 10;
    const legFoot = [-1, 1].flatMap(k => [[sh[0] + F.t[0] * 2.6 * k - F.n[0] * 1.6, sh[1] + F.t[1] * 2.6 * k - F.n[1] * 1.6], [sh[0] + F.t[0] * 2.6 * k + F.n[0] * 10, sh[1] + F.t[1] * 2.6 * k + F.n[1] * 10]]), g = gmin(o, legFoot) + 0.6;
    mb.set(o.timber ? MAT.timber : MAT.steel);
    const legs = [-1, 1].map(k => [sh[0] + F.t[0] * 2.6 * k, sh[1] + F.t[1] * 2.6 * k]);
    const top = [sh[0] + F.n[0] * 1.5, g + H, sh[1] + F.n[1] * 1.5];
    for (const L of legs) { mb.tube([[L[0] - F.n[0] * 1.6, g, L[1] - F.n[1] * 1.6], [top[0] + (L[0] - sh[0]) * 0.5, top[1], top[2] + (L[1] - sh[1]) * 0.5]], 0.35); mb.tube([[L[0] + F.n[0] * 10, g, L[1] + F.n[1] * 10], [top[0] + (L[0] - sh[0]) * 0.5, top[1] - 1, top[2] + (L[1] - sh[1]) * 0.5]], 0.3); }
    for (let y = 4; y < H - 2; y += 5) mb.boxAlong([legs[0][0] - F.n[0] * 1.2, legs[0][1] - F.n[1] * 1.2], [legs[1][0] - F.n[0] * 1.2, legs[1][1] - F.n[1] * 1.2], 0.25, g + y, g + y + 0.3);
    mb.box(top[0], top[2], 6.4, 3.2, top[1] - 0.6, top[1], dirOf(F));
    // the sheaves: two wheels standing on the platform (the page turns them)
    for (const k of [-0.9, 0.9]) { const w = [top[0] + F.t[0] * k, top[2] + F.t[1] * k]; mb.box(w[0], w[1], 0.25, 3.4, top[1], top[1] + 3.6, dirOf(F)); marks.push({ kind: 'sheave', x: w[0], y: top[1] + 1.8, z: w[1], r: 1.7, axis: [F.t[0], F.t[1]] }); }
    // the pithead shed round the shaft's foot, the chimney by the engine house
    const ph = rectIn(F, eh.s0 + eh.w / 2 - 5, eh.s0 + eh.w / 2 + 5, Math.max(0.5, eh.d0 - 19), Math.max(0.5, eh.d0 - 19) + 8);
    if (inside(lot, ph)) { const p = common(mb, ph, { ...o, street: undefined }, 1, 5, 0); mb.set(MAT.wall); mb.walls(p.pts, p.base, p.eaves, { vBase: p.street }); addRoof(mb, p.pts, p.eaves, { kind: 'gable', pitch: 20, overhang: 0.3, axis: F.n, roofMat: MAT.roof }); }
    const c = at(F, eh.s0 + eh.w + 3, eh.d0 + eh.d - 3), cc = pointInPolygon(c[0], c[1], lot) ? c : at(F, eh.s0 + eh.w - 2, eh.d0 + eh.d - 2);
    stack(mb, marks, cc[0], cc[1], s.base, s.street + 30 + r() * 8, 1.6, 1.0);
    out.push({ poly: [legs[0], legs[1], [legs[1][0] + F.n[0] * 10, legs[1][1] + F.n[1] * 10], [legs[0][0] + F.n[0] * 10, legs[0][1] + F.n[1] * 10]], base: g - 0.6, height: H + 4 });
    marks.push({ kind: 'shaft', x: sh[0], y: g, z: sh[1] });
    return { footprints: out, marks };
  },
  // a Cornish engine house: tall and narrow in stone, its beam engine's chimney at a corner (mines before the deep shafts)
  enginehouse(mb, lot, front, o) {
    const F = frameOf(lot, front), r = rng(o.seed), marks = [];
    const R = fit(lot, F, 8, 11, 4); if (!R) return TYPOLOGIES.cottage(mb, lot, front, o);
    const s = common(mb, R.poly, { ...o, street: undefined }, 3, 4.2, 0);
    body(mb, s.pts, s.base, s.street, s.eaves, MAT.wall, { F, o: { ...o, storeys: 3 }, type: 'shed' }); const rid = addRoof(mb, s.pts, s.eaves, { kind: 'gable', pitch: 38, overhang: 0.2, axis: F.n });
    const c = at(F, R.s0 + R.w + 1.4, R.d0 + R.d - 1.4), cc = pointInPolygon(c[0], c[1], lot) ? c : at(F, R.s0 + R.w - 1.2, R.d0 + R.d - 1.2);
    stack(mb, marks, cc[0], cc[1], s.base, s.street + 22 + r() * 5, 1.2, 0.8);
    return { footprints: [{ poly: s.pts, base: s.base, height: s.street + 27 - s.base }], marks };
  },
  // a watermill: three storeys of stone by the water, its wheel on the river side (a mark: the page turns it)
  watermill(mb, lot, front, o) {
    const F = frameOf(lot, front), r = rng(o.seed);
    const R = fit(lot, F, Math.min(F.L - 6, 14 + r() * 4), 10, 2); if (!R) return TYPOLOGIES.cottage(mb, lot, front, o);
    const st = o.storeys ?? 3, s = common(mb, R.poly, { ...o, street: undefined }, st, 3.2, 0.4);
    body(mb, s.pts, s.base, s.street, s.eaves, MAT.wall, { F, o: { ...o, storeys: st }, type: 'shed' });
    const rid = addRoof(mb, s.pts, s.eaves, { kind: 'gable', pitch: 42, overhang: 0.35, axis: F.t });
    // the wheel on the far side's middle (toward the water, the side away from the street), standing parallel to that
    // wall, its axle through it into the mill
    const w = at(F, R.s0 + R.w / 2, R.d0 + R.d + 0.9), rad = o.wheel ?? 3.2;
    return { footprints: [{ poly: s.pts, base: s.base, height: s.eaves + rid - s.base }], marks: [{ kind: 'wheel', x: w[0], y: s.base + 0.5 + rad * 0.55, z: w[1], r: rad, axis: [F.n[0], F.n[1]] }] };
  },
  // a sawmill: an open-sided shed on timber posts over the saw benches, an office at one end; the log yard is the page's
  sawmill(mb, lot, front, o) {
    const F = frameOf(lot, front), r = rng(o.seed);
    const R = fit(lot, F, Math.min(F.L - 4, 34), 13, 3); if (!R) return TYPOLOGIES.shed(mb, lot, front, o);
    const s = common(mb, R.poly, { ...o, street: undefined }, 1, 5, 0);
    mb.set(MAT.timber);
    for (let a = 0; a <= R.w + 0.01; a += R.w / Math.max(1, Math.round(R.w / 4))) for (const d of [0.3, R.d - 0.3]) { const p = at(F, R.s0 + Math.min(R.w - 0.3, Math.max(0.3, a)), R.d0 + d); mb.box(p[0], p[1], 0.35, 0.35, s.base, s.eaves, dirOf(F)); }
    addRoof(mb, s.pts, s.eaves, { kind: 'gable', pitch: 26, overhang: 0.6, axis: F.t, wallMat: MAT.timber });
    const q = rectIn(F, R.s0, R.s0 + 6, R.d0, R.d0 + R.d); const t = common(mb, q, { ...o, street: undefined }, 1, 4.5, 0); mb.set(MAT.wall); mb.walls(t.pts, t.base, t.eaves, { vBase: t.street, info: { type: 'shed', eaves: t.eaves, street: t.street, base: t.base, storeys: 1, use: o.use, seed: o.seed ?? 0 } });
    return { footprints: [{ poly: s.pts, base: s.base, height: s.eaves + 4 - s.base }], marks: [{ kind: 'logyard', x: at(F, R.s0 + R.w / 2, R.d0 + R.d + 6)[0], y: s.base, z: at(F, R.s0 + R.w / 2, R.d0 + R.d + 6)[1], dir: F.t }] };
  },
  // a shipyard: a building shed, and a slipway running down into the water with a gantry over it (a mark: the hull on it)
  shipyard(mb, lot, front, o) {
    const F = front ? frameOf(lot, front) : longFrame(lot), r = rng(o.seed), marks = [], out = [];
    const sh = fit(lot, F, Math.min(F.L * 0.4, 40), Math.min(30, (F.D ?? 60) * 0.5), 2, 2, 8, 8);
    if (sh) { const s = common(mb, sh.poly, { ...o, street: undefined }, 1, 14, 0); body(mb, s.pts, s.base, s.street, s.eaves, MAT.wall, { F, o: { ...o, storeys: 1 }, type: 'shed' }); const rid = addRoof(mb, s.pts, s.eaves, { kind: 'gable', pitch: 22, overhang: 0.4, axis: F.n }); out.push({ poly: s.pts, base: s.base, height: s.eaves + rid - s.base }); }
    // (before steel, the slip had timber shores and sheerlegs, not a gantry: o.gantry)
    const gantry = o.gantry ?? (o.born ?? 1900) >= 1880;
    // (the lot's depth from its front: the slips run its full depth, down into the water at its back)
    const depth = F.D ?? Math.max(...lot.map(p => (p[0] - F.o[0]) * F.n[0] + (p[1] - F.o[1]) * F.n[1]));
    // the slips (two where the lot has room, o.slips): from the lot's back (the water side) inland, sloping 1 in 20 down to
    // the water, side by side beyond the shed
    for (let si = 0; si < (o.slips ?? 2); si++) {
      const s0 = (sh ? sh.s0 + sh.w : 0) + 8 + si * 26, w = 14, len = Math.max(30, Math.min(140, depth - 4));
      const a = at(F, s0 + w / 2, 2), b = at(F, s0 + w / 2, 2 + len);
      if (pointInPolygon(a[0], a[1], lot) && pointInPolygon(b[0], b[1], lot)) {
        const ga = Math.max(o.ground(a[0], a[1]), o.water ?? 0), gb = (o.water ?? 0) - 2;
        mb.set(MAT.paving); mb.ribbon([[a[0], ga + 0.3, a[1]], [b[0], gb, b[1]]], w, { thickness: 3 });
        if (gantry) {
          mb.set(MAT.steel);
          for (let t = 0.1; t <= 0.9; t += 0.2) for (const k of [-1, 1]) { const p = [a[0] + (b[0] - a[0]) * t + F.t[0] * (w / 2 + 1) * k, a[1] + (b[1] - a[1]) * t + F.t[1] * (w / 2 + 1) * k]; mb.box(p[0], p[1], 0.8, 0.8, Math.min(ga, gb) - 1, ga + 24, dirOf(F)); }
          for (const k of [-1, 1]) mb.boxAlong([a[0] + F.t[0] * (w / 2 + 1) * k, a[1] + F.t[1] * (w / 2 + 1) * k], [b[0] + F.t[0] * (w / 2 + 1) * k, b[1] + F.t[1] * (w / 2 + 1) * k], 1.2, ga + 23, ga + 25);
        } else {
          // sheerlegs at the slip's head: two timber legs leaning together over it
          mb.set(MAT.timber); const h0 = at(F, s0 + w / 2, 10);
          for (const k of [-1, 1]) mb.tube([[h0[0] + F.t[0] * 5 * k, ga, h0[1] + F.t[1] * 5 * k], [h0[0] + F.n[0] * 3, ga + 18, h0[1] + F.n[1] * 3]], 0.3);
        }
        marks.push({ kind: 'slip', x: (a[0] + b[0]) / 2, y: (ga + gb) / 2 + 1.5, z: (a[1] + b[1]) / 2, dir: [(b[0] - a[0]) / len, (b[1] - a[1]) / len], len: len * 0.7 });
        const sp = rectIn(F, s0 - 1, s0 + w + 1, 2, 2 + len); out.push({ poly: sp, base: Math.min(ga, gb, gmin(o, sp)) - 1, height: 26 });
      }
    }
    if (!out.length) return TYPOLOGIES.shed(mb, lot, front, o);
    return { footprints: out, marks };
  },
  // a big box: a retail or logistics shed with a flat roof behind a parapet, set back behind its car park or yard, an
  // entrance canopy (retail) or loading doors along one side (logistics), plant on the roof
  bigbox(mb, lot, front, o) {
    const F = frameOf(lot, front), r = rng(o.seed), retail = o.use === 'shop';
    const R = fit(lot, F, Math.min(F.L - 8, o.length ?? 120), o.depth ?? 70, retail ? 28 : 12, null, 20, 15); if (!R) return TYPOLOGIES.shed(mb, lot, front, o);
    const s = common(mb, R.poly, { ...o, street: undefined }, 1, o.height ?? (retail ? 8 : 11) + r() * 2, 0);
    body(mb, s.pts, s.base, s.street, s.eaves, MAT.wall, { F, o: { ...o, storeys: 1 }, type: 'shed' }); addRoof(mb, s.pts, s.eaves, { kind: 'flat', parapet: 1.2 });
    if (retail) { const c = rectIn(F, R.s0 + R.w * 0.35, R.s0 + R.w * 0.65, R.d0 - 4, R.d0 + 0.2); mb.set(MAT.glass); mb.walls(rectIn(F, R.s0 + R.w * 0.4, R.s0 + R.w * 0.6, R.d0 - 3, R.d0 + 0.1), s.base, s.street + 5); mb.set(MAT.trim); mb.walls(c, s.street + 5, s.street + 6.2); mb.cap(c, s.street + 6.2, true); }
    mb.set(MAT.roofStuff); for (let k = 0; k < 3; k++) { const p = at(F, R.s0 + R.w * (0.25 + 0.25 * k), R.d0 + R.d * 0.55); mb.box(p[0], p[1], 5, 3, s.eaves, s.eaves + 2.4, dirOf(F)); }
    const marks = retail ? [] : Array.from({ length: Math.max(2, Math.floor(R.w / 9)) }, (_, k) => { const p = at(F, R.s0 + 6 + k * 9, R.d0 - 0.3); return { kind: 'dock', x: p[0], y: s.street, z: p[1], dir: [-F.n[0], -F.n[1]] }; });
    return { footprints: [{ poly: s.pts, base: s.base, height: s.eaves + 3 - s.base }], marks };
  },
  // a shopping mall: a great two-storey box, a glazed atrium along its middle, a taller anchor store at one end
  mall(mb, lot, front, o) {
    const F = frameOf(lot, front), r = rng(o.seed);
    const R = fit(lot, F, Math.min(F.L - 10, 200), o.depth ?? 110, 30, null, 40, 30); if (!R) return TYPOLOGIES.bigbox(mb, lot, front, { ...o, use: 'shop' });
    const s = common(mb, R.poly, { ...o, street: undefined }, 2, 5.5, 0);
    body(mb, s.pts, s.base, s.street, s.eaves, MAT.wall, { F, o: { ...o, storeys: 2 }, type: 'podium' }); addRoof(mb, s.pts, s.eaves, { kind: 'flat', parapet: 1.4 });
    const at0 = rectIn(F, R.s0 + 10, R.s0 + R.w * 0.78, R.d0 + R.d / 2 - 6, R.d0 + R.d / 2 + 6);
    mb.set(MAT.trim); mb.walls(at0, s.eaves, s.eaves + 2.5);
    addRoof(mb, at0, s.eaves + 2.5, { kind: 'gable', pitch: 28, overhang: 0.2, axis: F.t, roofMat: MAT.glass, wallMat: MAT.trim });
    const an = rectIn(F, R.s0 + R.w * 0.8, R.s0 + R.w - 1, R.d0 + 1, R.d0 + R.d - 1);
    mb.set(MAT.wall); mb.walls(an, s.eaves, s.eaves + 5, { vBase: s.street, info: { type: 'podium', eaves: s.eaves + 5, street: s.street, base: s.base, storeys: 3, use: o.use, seed: (o.seed ?? 0) + 3 } }); addRoof(mb, an, s.eaves + 5, { kind: 'flat', parapet: 1.0 });
    for (const k of [0.25, 0.6]) { const c = rectIn(F, R.s0 + R.w * k - 6, R.s0 + R.w * k + 6, R.d0 - 5, R.d0 + 0.1); mb.set(MAT.glass); mb.walls(c, s.base, s.street + 7); mb.set(MAT.trim); mb.cap(c, s.street + 7.2, true); }
    return { footprints: [{ poly: s.pts, base: s.base, height: s.eaves + 9 - s.base }], marks: [] };
  },
  // a department store: a grand corner block of five or six storeys, plate-glass windows on the ground and first floors, a
  // dome on the corner
  deptstore(mb, lot, front, o) {
    const res = TYPOLOGIES.row(mb, lot, front, { roofKind: 'mansard', depth: o.depth ?? 22, storeys: o.storeys ?? 5, floor: 4.2, typeName: 'block', grand: true, corner: true, ...o });
    if (!res.footprints.length) return res;
    const F = frameOf(lot, front), f = res.footprints[0], top = f.base + f.height;
    const c = at(F, 4.5, 4.5); if (!pointInPolygon(c[0], c[1], lot)) return res;
    mb.set(MAT.plinth); mb.cylinder(c[0], c[1], 4.2, 4.2, top - 5, top + 3, 16, false);
    mb.set(MAT.roof); mb.cylinder(c[0], c[1], 4.4, 2.6, top + 3, top + 6.2, 16, false); mb.cylinder(c[0], c[1], 2.6, 0.3, top + 6.2, top + 8.5, 16, true);
    res.footprints.push({ poly: [[c[0] - 4.3, c[1] - 4.3], [c[0] + 4.3, c[1] - 4.3], [c[0] + 4.3, c[1] + 4.3], [c[0] - 4.3, c[1] + 4.3]], base: f.base, height: top + 8.5 - f.base });
    return res;
  },
  // a covered market or an arcade: a hall of iron and glass, low brick walls, a glazed roof with a lantern
  covered(mb, lot, front, o) {
    const F = frameOf(lot, front), r = rng(o.seed);
    const R = fit(lot, F, Math.min(F.L - 3, o.length ?? 60), o.depth ?? 36, 1.5, null, 10, 10); if (!R) return TYPOLOGIES.market(mb, lot, front, o);
    const s = common(mb, R.poly, o, 1, 7.5, 0);
    body(mb, s.pts, s.base, s.street, s.eaves, MAT.wall, { F, o: { ...o, storeys: 1 }, type: 'market' });
    const rid = addRoof(mb, s.pts, s.eaves, { kind: 'gable', pitch: 30, overhang: 0.4, axis: R.w > R.d ? F.t : F.n, roofMat: MAT.glass });
    return { footprints: [{ poly: s.pts, base: s.base, height: s.eaves + rid - s.base }], marks: [] };
  },
  // a theatre: its front on the street with a portico, the auditorium behind, the fly tower standing above it
  theatre(mb, lot, front, o) {
    const F = frameOf(lot, front), r = rng(o.seed);
    const R = fit(lot, F, Math.min(F.L - 2, 34), o.depth ?? 42, 3, null, 14, 20); if (!R) return TYPOLOGIES.block(mb, lot, front, o);
    const s = common(mb, R.poly, o, 3, 5, 0.6);
    body(mb, s.pts, s.base, s.street, s.eaves, MAT.wall, { F, o: { ...o, storeys: 3, grand: true }, type: 'block' }); addRoof(mb, s.pts, s.eaves, { kind: 'flat', parapet: 1.4 });
    const fly = rectIn(F, R.s0 + 4, R.s0 + R.w - 4, R.d0 + R.d * 0.55, R.d0 + R.d - 2); mb.set(MAT.plinth); mb.walls(fly, s.eaves, s.eaves + 11); mb.set(MAT.roof); mb.cap(fly, s.eaves + 11, true);
    mb.set(MAT.trim); for (let k = 0; k < 6; k++) { const p = at(F, R.s0 + R.w * (0.2 + 0.12 * k), R.d0 - 2.2); mb.cylinder(p[0], p[1], 0.45, 0.4, s.street, s.street + 8, 10, false); }
    const pt = rectIn(F, R.s0 + R.w * 0.16, R.s0 + R.w * 0.84, R.d0 - 3, R.d0); mb.walls(pt, s.street + 8, s.street + 9.6); mb.cap(pt, s.street + 9.6, true);
    return { footprints: [{ poly: s.pts, base: s.base, height: s.eaves + 11 - s.base }], marks: [] };
  },
  // a ropewalk: a shed hundreds of metres long and a few wide, along the lot's long side
  ropewalk(mb, lot, front, o) {
    const F = longFrame(lot), r = rng(o.seed);
    const R = fit(lot, F, F.L - 4, 7, Math.max(1, F.D / 2 - 3.5), null, 40, 4); if (!R) return TYPOLOGIES.shed(mb, lot, front, o);
    const s = common(mb, R.poly, { ...o, street: undefined }, 1, 3.4, 0);
    body(mb, s.pts, s.base, s.street, s.eaves, MAT.wall, { F: null, o: { ...o, storeys: 1 }, type: 'shed' });
    const rid = addRoof(mb, s.pts, s.eaves, { kind: 'gable', pitch: 30, overhang: 0.3, axis: F.t });
    return { footprints: [{ poly: s.pts, base: s.base, height: s.eaves + rid - s.base }], marks: [] };
  },
  // a tannery: a long two-storey range, its loft louvred for drying hides (a raised ventilator along the ridge)
  tannery(mb, lot, front, o) {
    const F = frameOf(lot, front), r = rng(o.seed);
    const R = fit(lot, F, Math.min(F.L - 3, 28), 9, 2); if (!R) return TYPOLOGIES.cottage(mb, lot, front, o);
    const s = common(mb, R.poly, { ...o, street: undefined }, 2, 3, 0.3);
    body(mb, s.pts, s.base, s.street, s.eaves, MAT.wall, { F, o: { ...o, storeys: 2 }, type: 'shed' });
    const rid = addRoof(mb, s.pts, s.eaves, { kind: 'gable', pitch: 40, overhang: 0.35, axis: F.t });
    const v = rectIn(F, R.s0 + 2, R.s0 + R.w - 2, R.d0 + R.d / 2 - 0.9, R.d0 + R.d / 2 + 0.9); mb.set(MAT.timber); mb.walls(v, s.eaves + rid - 0.4, s.eaves + rid + 1); mb.set(MAT.roof); mb.cap(v, s.eaves + rid + 1.05, true);
    return { footprints: [{ poly: s.pts, base: s.base, height: s.eaves + rid + 1 - s.base }], marks: [{ kind: 'pits', x: at(F, R.s0 + R.w / 2, R.d0 + R.d + 5)[0], y: s.base, z: at(F, R.s0 + R.w / 2, R.d0 + R.d + 5)[1], dir: F.t }] };
  },
  // a brewery: a brewhouse tower of five storeys, a maltings range with its kiln's pyramid vents, a chimney
  brewery(mb, lot, front, o) {
    const F = frameOf(lot, front), r = rng(o.seed), marks = [], out = [];
    const T = fit(lot, F, 14, 14, 2); if (!T) return TYPOLOGIES.row(mb, lot, front, o);
    const s = common(mb, T.poly, o, 5, 3.6, 0.5);
    body(mb, s.pts, s.base, s.street, s.eaves, MAT.wall, { F, o: { ...o, storeys: 5 }, type: 'shed' }); const rid = addRoof(mb, s.pts, s.eaves, { kind: 'hip', pitch: 38, overhang: 0.3 });
    out.push({ poly: s.pts, base: s.base, height: s.eaves + rid - s.base });
    const M = fit(lot, F, Math.min(F.L - 4, 44), 12, T.d0 + T.d + 2, null, 10, 6);
    if (M) { const m = common(mb, M.poly, { ...o, street: undefined }, 3, 3, 0); body(mb, m.pts, m.base, m.street, m.eaves, MAT.wall, { F: null, o: { ...o, storeys: 3 }, type: 'shed' }); addRoof(mb, m.pts, m.eaves, { kind: 'gable', pitch: 36, overhang: 0.3, axis: F.t }); const k = at(F, M.s0 + M.w * 0.2, M.d0 + M.d / 2); mb.set(MAT.roof); mb.cylinder(k[0], k[1], 3.2, 0.4, m.eaves + 2, m.eaves + 7, 4, true); marks.push({ kind: 'stack', x: k[0], y: m.eaves + 7, z: k[1], r: 0.8, smoke: 'steam' }); out.push({ poly: m.pts, base: m.base, height: m.eaves + 7 - m.base }); }
    const c = at(F, T.s0 + T.w + 2.5, T.d0 + T.d - 2), cc = pointInPolygon(c[0], c[1], lot) ? c : at(F, T.s0 + T.w - 2, T.d0 + T.d - 2);
    if ((o.born ?? 1900) >= 1820) stack(mb, marks, cc[0], cc[1], s.base, s.street + 30, 1.3, 0.9);
    return { footprints: out, marks };
  },
});

// ---------------------------------------------------------------------------------------------------------- airfields
// Hangars, terminals and their piers, control towers and multi-storey car parks. A curved or pitched roof across a
// rectangle in the lot's frame (s0..s0 + W along the front, d0..d0 + D into the lot): profile [u (0..1 across), rise]
// swept along the depth, its two ends closed as gables (fans from the eaves line).
function sweptRoof(mb, F, R, eaves, prof, { roofMat = MAT.roof, gableMat = MAT.wall, over = 0 } = {}) {
  const W = R.w + 2 * over, s0 = R.s0 - over, d0 = R.d0 - over, D = R.d + 2 * over;
  mb.set(roofMat);
  for (let k = 0; k + 1 < prof.length; k++) {
    const [u0, y0] = prof[k], [u1, y1] = prof[k + 1], um = (u0 + u1) / 2, sl = (y1 - y0) / ((u1 - u0) * W || 1);
    const a0 = at(F, s0 + u0 * W, d0), a1 = at(F, s0 + u1 * W, d0), b0 = at(F, s0 + u0 * W, d0 + D), b1 = at(F, s0 + u1 * W, d0 + D);
    const want = [-F.t[0] * sl, 1, -F.t[1] * sl];
    mb.quad([a0[0], eaves + y0, a0[1]], [a1[0], eaves + y1, a1[1]], [b1[0], eaves + y1, b1[1]], [b0[0], eaves + y0, b0[1]], [[u0 * W, 0], [u1 * W, 0], [u1 * W, D], [u0 * W, D]], want);
    // the underside of an overhang
    if (over > 0) mb.quad([a0[0], eaves + y0 - 0.25, a0[1]], [a1[0], eaves + y1 - 0.25, a1[1]], [b1[0], eaves + y1 - 0.25, b1[1]], [b0[0], eaves + y0 - 0.25, b0[1]], [[0, 0], [1, 0], [1, 1], [0, 1]], [F.t[0] * sl, -1, F.t[1] * sl]);
  }
  mb.set(gableMat);
  const m0 = at(F, s0 + W / 2, R.d0), m1 = at(F, s0 + W / 2, R.d0 + R.d);
  for (let k = 0; k + 1 < prof.length; k++) for (const [d, m, sg] of [[R.d0, m0, -1], [R.d0 + R.d, m1, 1]]) {
    const p = at(F, s0 + prof[k][0] * W, d), q = at(F, s0 + prof[k + 1][0] * W, d);
    if (prof[k][1] + prof[k + 1][1] < 0.05) continue;
    mb.tri([m[0], eaves, m[1]], [p[0], eaves + prof[k][1], p[1]], [q[0], eaves + prof[k + 1][1], q[1]], [[0, 0], [1, 0], [0, 1]], [F.n[0] * sg, 0, F.n[1] * sg]);
  }
}
const archProfile = (rise, seg = 10) => Array.from({ length: seg + 1 }, (_, k) => [k / seg, rise * Math.sin(Math.PI * k / seg)]);
const pitchProfile = rise => [[0, 0], [0.5, rise], [1, 0]];
Object.assign(TYPOLOGIES, {
  // an aircraft hangar: a long shed whose front (the lot's front: the apron) is all doors, under a timber gable
  // (roofKind 'timber': the first flying fields), a steel arch ('arched': 1920s-1950s) or a broad low portal frame
  // ('portal': the jet age); a lean-to workshop along one side where the lot allows
  hangar(mb, lot, front, o) {
    const F = frameOf(lot, front), kind = o.roofKind ?? 'arched';
    const R = fit(lot, F, Math.min(F.L - 4, o.width ?? 40), o.depth ?? 40, o.setback ?? 3, null, 10, 10); if (!R) return TYPOLOGIES.shed(mb, lot, front, o);
    const doorH = o.height ?? (kind === 'timber' ? 5.5 : kind === 'arched' ? 8 : 14);
    const s = common(mb, R.poly, { ...o, street: undefined }, 1, doorH + 0.6, 0);
    body(mb, s.pts, s.base, s.street, s.eaves, MAT.wall, { F, o: { ...o, storeys: 1 }, type: 'hangar' });
    const rise = kind === 'arched' ? R.w * 0.2 : kind === 'timber' ? R.w * 0.3 : R.w * 0.07;
    sweptRoof(mb, F, R, s.eaves, kind === 'arched' ? archProfile(rise, 10) : pitchProfile(rise), { roofMat: MAT.roof, gableMat: MAT.wall, over: kind === 'timber' ? 0.4 : 0.2 });
    // the doors: leaves across the whole front, a hair proud of the wall, with their tracks above
    const a = at(F, R.s0 + 0.3, R.d0 - 0.12), b = at(F, R.s0 + R.w - 0.3, R.d0 - 0.12);
    mb.set(MAT.shutter); mb.quad([a[0], s.street, a[1]], [b[0], s.street, b[1]], [b[0], s.street + doorH, b[1]], [a[0], s.street + doorH, a[1]], [[0, 0], [R.w, 0], [R.w, doorH], [0, doorH]], [-F.n[0], 0, -F.n[1]]);
    mb.set(MAT.steel); mb.boxAlong(at(F, R.s0, R.d0 - 0.35), at(F, R.s0 + R.w, R.d0 - 0.35), 0.5, s.street + doorH, s.street + doorH + 0.5);
    const out = [{ poly: s.pts, base: s.base, height: s.eaves + rise - s.base }];
    const L = rectIn(F, R.s0 + R.w, R.s0 + R.w + 6, R.d0 + 4, R.d0 + R.d - 2);
    if (o.annex !== false && inside(lot, L)) { const m = common(mb, L, { ...o, street: undefined }, 1, 3.4, 0); body(mb, m.pts, m.base, m.street, m.eaves, MAT.wall, { F, o: { ...o, storeys: 1 }, type: 'shed' }); addRoof(mb, m.pts, m.eaves, { kind: 'flat', parapet: 0.4 }); out.push({ poly: m.pts, base: m.base, height: m.eaves + 0.4 - m.base }); }
    return { footprints: out, marks: [{ kind: 'hangarDoor', a: [a[0], s.street, a[1]], b: [b[0], s.street + doorH, b[1]] }] };
  },
  // a terminal by era: '1930' a white moderne block with rounded ends and a central tower carrying the glazed control cab
  // (a beacon on its roof); '1955' a long low hall glazed along its airside, a canopy over the kerb; '1972' a big
  // three-storey block under a deep flat roof fascia; '2000' a glass hall under a broad curved roof that overhangs it.
  // The lot's front is the landside (the kerb); piers are their own buildings (pier).
  terminal(mb, lot, front, o) {
    const F = frameOf(lot, front), era = o.era ?? '1972', out = [], marks = [];
    if (era === '1930') {
      const R = fit(lot, F, Math.min(F.L - 6, o.width ?? 56), o.depth ?? 16, o.setback ?? 6, null, 20, 8); if (!R) return TYPOLOGIES.block(mb, lot, front, o);
      // rounded ends: half octagons
      const r0 = R.d / 2, ring = [];
      for (let k = 0; k <= 4; k++) { const a = Math.PI / 2 + Math.PI * k / 4; ring.push(at(F, R.s0 + r0 + Math.cos(a) * r0, R.d0 + r0 - Math.sin(a) * r0)); }
      for (let k = 0; k <= 4; k++) { const a = -Math.PI / 2 + Math.PI * k / 4; ring.push(at(F, R.s0 + R.w - r0 + Math.cos(a) * r0, R.d0 + r0 - Math.sin(a) * r0)); }
      const s = common(mb, ring, o, 2, 3.8, 0.3);
      body(mb, s.pts, s.base, s.street, s.eaves, MAT.wall, { F, o: { ...o, storeys: 2 }, type: 'terminal' }); addRoof(mb, s.pts, s.eaves, { kind: 'flat', parapet: 0.9 });
      // the tower in the middle, its cab glazed all round
      const T = rectIn(F, R.s0 + R.w / 2 - 5, R.s0 + R.w / 2 + 5, R.d0 + 1, R.d0 + R.d - 1), ty = s.eaves + 4.2;
      mb.set(MAT.wall); mb.walls(T, s.eaves, ty, { vBase: s.street, info: { type: 'terminal', eaves: ty, street: s.street, base: s.base, storeys: 3, use: o.use, seed: (o.seed ?? 0) + 1 } }); mb.cap(T, ty, true);
      const c = at(F, R.s0 + R.w / 2, R.d0 + R.d / 2);
      mb.set(MAT.glass); mb.cylinder(c[0], c[1], 3.6, 3.9, ty, ty + 2.8, 8, false); mb.set(MAT.trim); mb.cylinder(c[0], c[1], 4.3, 4.3, ty + 2.8, ty + 3.3, 8, true);
      mb.set(MAT.steel); mb.cylinder(c[0], c[1], 0.12, 0.08, ty + 3.3, ty + 7, 4, true);
      marks.push({ kind: 'beacon', x: c[0], y: ty + 7.2, z: c[1] }, { kind: 'cab', x: c[0], y: ty + 1.4, z: c[1], r: 3.7 });
      out.push({ poly: s.pts, base: s.base, height: ty + 7.2 - s.base });
      return { footprints: out, marks };
    }
    const W0 = era === '1955' ? 120 : era === '1972' ? 200 : 260, D0 = era === '1955' ? 26 : era === '1972' ? 60 : 90;
    const R = fit(lot, F, Math.min(F.L - 8, o.width ?? W0), o.depth ?? D0, o.setback ?? 14, null, 30, 14); if (!R) return TYPOLOGIES.bigbox(mb, lot, front, { ...o, use: 'office' });
    if (era === '2000') {
      const s = common(mb, R.poly, { ...o, street: undefined }, 2, 7.5, 0);
      body(mb, s.pts, s.base, s.street, s.eaves, MAT.glass, { F, o: { ...o, storeys: 2 }, type: 'terminal' });
      // the roof: a broad arch across the depth, overhanging on every side
      const Fd = { o: at(F, R.s0, R.d0), t: F.n, n: [-F.t[0], -F.t[1]], L: R.d };
      const Rd = { s0: 0, w: R.d, d0: -R.w, d: R.w };
      sweptRoof(mb, { ...Fd, n: [-F.t[0], -F.t[1]] }, Rd, s.eaves, archProfile(R.d * 0.09, 12), { roofMat: MAT.roof, gableMat: MAT.glass, over: 9 });
      out.push({ poly: s.pts, base: s.base, height: s.eaves + R.d * 0.09 - s.base });
    } else {
      const st = era === '1955' ? 2 : 3, fl = era === '1955' ? 4.2 : 4.6, s = common(mb, R.poly, { ...o, street: undefined }, st, fl, 0);
      body(mb, s.pts, s.base, s.street, s.eaves, MAT.wall, { F, o: { ...o, storeys: st }, type: 'terminal' });
      addRoof(mb, s.pts, s.eaves, { kind: 'flat', parapet: era === '1972' ? 2.2 : 0.8 });
      // the canopy over the kerb
      const c = rectIn(F, R.s0 + R.w * 0.1, R.s0 + R.w * 0.9, R.d0 - 9, R.d0);
      mb.set(MAT.trim); mb.walls(c, s.street + 5, s.street + 5.8); mb.cap(c, s.street + 5.8, true); mb.cap(c, s.street + 5, false);
      mb.set(MAT.roofStuff); for (let k = 0; k < 4; k++) { const p = at(F, R.s0 + R.w * (0.2 + 0.2 * k), R.d0 + R.d * 0.5); mb.box(p[0], p[1], 8, 5, s.eaves, s.eaves + 2.6, dirOf(F)); }
      out.push({ poly: s.pts, base: s.base, height: s.eaves + 2.6 - s.base });
    }
    return { footprints: out, marks };
  },
  // a pier: a corridor of gates out onto the apron (glazed, flat roofed, one or two storeys), along the lot's long side
  pier(mb, lot, front, o) {
    const F = longFrame(lot), w = Math.min(F.D - 0.5, o.width ?? 14), poly = rectIn(F, 0.5, F.L - 0.5, (F.D - w) / 2, (F.D + w) / 2);
    const s = common(mb, poly, { ...o, street: undefined }, o.storeys ?? 2, 4.0, 0);
    body(mb, s.pts, s.base, s.street, s.eaves, MAT.wall, { F: null, o: { ...o, storeys: o.storeys ?? 2 }, type: 'pier' }); addRoof(mb, s.pts, s.eaves, { kind: 'flat', parapet: 0.6 });
    return { footprints: [{ poly: s.pts, base: s.base, height: s.eaves + 0.6 - s.base }] };
  },
  // a control tower: a shaft (square in the 1950s, round and slender later) carrying a cab glazed all round, its glass
  // leaning out; plant and an antenna on the cab's roof; a two-storey base building
  controltower(mb, lot, front, o) {
    const F = frameOf(lot, front), era = o.era ?? '1972', c = at(F, F.L / 2, 14), H = o.towerHeight ?? (era === '1955' ? 22 : era === '1972' ? 38 : 52);
    const B = fit(lot, F, Math.min(F.L - 4, 26), 12, 2, null, 10, 8), out = [], marks = [];
    let g = o.ground(c[0], c[1]) - 0.6;
    if (B) { const s = common(mb, B.poly, { ...o, street: undefined }, 2, 3.6, 0); body(mb, s.pts, s.base, s.street, s.eaves, MAT.wall, { F, o: { ...o, storeys: 2 }, type: 'shed' }); addRoof(mb, s.pts, s.eaves, { kind: 'flat', parapet: 0.6 }); out.push({ poly: s.pts, base: s.base, height: s.eaves + 0.6 - s.base }); g = s.base; }
    mb.set(MAT.wall);
    const r = era === '1955' ? 3.2 : era === '1972' ? 3.0 : 2.6, n = era === '1955' ? 4 : 12;
    if (era === '1955') mb.box(c[0], c[1], 6, 6, g, g + H, dirOf(F)); else mb.cylinder(c[0], c[1], r * 1.25, r, g, g + H, n, false);
    // the cab: a floor slab, glass leaning out, a roof slab
    const cr = era === '1955' ? 4.6 : era === '1972' ? 6.0 : 7.2, ch = era === '1955' ? 3.0 : 3.6;
    mb.set(MAT.trim); mb.cylinder(c[0], c[1], cr * 0.85, cr, g + H, g + H + 0.8, 8, true);
    mb.set(MAT.glass); mb.cylinder(c[0], c[1], cr, cr * (era === '1955' ? 1 : 1.12), g + H + 0.8, g + H + 0.8 + ch, 8, false);
    mb.set(MAT.trim); mb.cylinder(c[0], c[1], cr * 1.16, cr * 0.95, g + H + 0.8 + ch, g + H + 1.6 + ch, 8, true);
    const top = g + H + 1.6 + ch;
    mb.set(MAT.roofStuff); mb.box(c[0], c[1], cr * 0.7, cr * 0.7, top, top + 1.8, dirOf(F));
    mb.set(MAT.steel); mb.cylinder(c[0], c[1], 0.15, 0.06, top + 1.8, top + 8, 4, true);
    marks.push({ kind: 'cab', x: c[0], y: g + H + 0.8 + ch / 2, z: c[1], r: cr }, { kind: 'obstruction', x: c[0], y: top + 8.2, z: c[1] });
    out.push({ poly: [[c[0] - cr, c[1] - cr], [c[0] + cr, c[1] - cr], [c[0] + cr, c[1] + cr], [c[0] - cr, c[1] + cr]], base: g, height: top + 8.2 - g });
    return { footprints: out, marks };
  },
  // a multi-storey car park: open decks on columns, a parapet round each, the ramp's slope at one end, stairs at a corner
  carpark(mb, lot, front, o) {
    const F = frameOf(lot, front), R = fit(lot, F, Math.min(F.L - 4, o.width ?? 90), o.depth ?? 48, 3, null, 20, 16); if (!R) return { footprints: [] };
    const levels = o.storeys ?? 4, H = 3.0, s = common(mb, R.poly, { ...o, street: undefined }, 0, H, 0), g = s.street;
    mb.set(MAT.plinth);
    for (let k = 1; k <= levels; k++) { const y = g + k * H; mb.cap(s.pts, y, true); mb.cap(s.pts, y - 0.4, false); mb.set(MAT.wall); mb.walls(s.pts, y - 0.4, y + 1.0, { vBase: y - 0.4 }); mb.set(MAT.plinth); }
    for (let a = 2; a < R.w - 1; a += 8) for (const d of [2, R.d / 2, R.d - 2]) { const p = at(F, R.s0 + a, R.d0 + d); mb.box(p[0], p[1], 0.7, 0.7, g, g + levels * H, dirOf(F)); }
    const st = rectIn(F, R.s0 - 4, R.s0, R.d0, R.d0 + 6); if (inside(lot, st)) { mb.set(MAT.wall); mb.walls(st, s.base, g + levels * H + 3, { vBase: g }); mb.cap(st, g + levels * H + 3, true); }
    return { footprints: [{ poly: s.pts, base: s.base, height: g + levels * H + 1.0 - s.base }], marks: [] };
  },
});
