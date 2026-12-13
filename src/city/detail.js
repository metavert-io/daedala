// Close-up detail for the city's buildings: what a typology's plain walls and roofs become when you stand in the street.
// Browser-safe.
//
// buildBuildings(list, { mb: new MeshBuilder({ record: true }) }) draws roofs, gables, parapets and chimneys as usual but
// only lists the walls (mesh.js record mode). detailBuildings(mb) then draws every listed wall with real openings:
//   - windows by pattern (cottage casements, sashes with their glazing bars, office ribbons, curtain walls with fins,
//     industrial steel lights, pointed church lancets, round-headed hall windows): reveals, glass set back in the wall,
//     frames, sills, lintels or architraves, shutters on old houses;
//   - doors with their steps, fanlights, doorcases and porches; shopfronts (stallriser, glazing, pilasters, a fascia for a
//     sign, an awning); loading doors on sheds and a portal on churches;
//   - the wall's relief: plinth, string courses, a cornice, quoins, pilasters, proud timber framing, balconies (iron on
//     19th-century blocks, concrete on modern housing), buttresses;
// and every listed roof with ridge and hip tiles, gutters and downpipes, dormers, and caps and pots on its chimneys.
//
// The window layout is the same function the renderer's far shader uses (windowColumns, PATTERNS), so close and far agree:
// windows centred on each face, one per bay of the pattern's width, storey by storey from the street.
// Per vertex: mat (mesh.js MAT), uv in metres on walls (u centred on the face, v above the street), on glass the room's
// coordinates (metres from its left edge and its floor) with x = [storey, bay, room width, kind] for interior mapping
// (kind 1 a window, 2 a shop, 3 a fanlight or a dormer: no room, lit from inside at night, 4 a balcony's glass front: no
// room, no light), on fascias uv 0..1 over the board with x = [sign, width, height, 0].
import { MAT } from './mesh.js';

// by window pattern (style >> 8 & 15): bay width bw (m), the wall each side of the pane as a share of the bay (x0), sill and
// head as shares of the storey (y0, y1); the shop pattern's ground floor; depth: how far the glass sits back
export const PATTERNS = [
  { name: 'cottage', bw: 3.2, x0: 0.33, y0: 0.36, y1: 0.74, depth: 0.22 },
  { name: 'sash', bw: 2.7, x0: 0.29, y0: 0.3, y1: 0.84, depth: 0.2 },
  { name: 'shop', bw: 2.7, x0: 0.29, y0: 0.3, y1: 0.84, depth: 0.18, ground: { x0: 0.08, y0: 0.04, y1: 0.8 } },
  { name: 'office', bw: 3.0, x0: 0.03, y0: 0.34, y1: 0.86, depth: 0.1 },
  { name: 'curtain', bw: 1.5, x0: 0.035, y0: 0.04, y1: 0.98, depth: 0.03 },
  { name: 'industrial', bw: 4.5, x0: 0.2, y0: 0.25, y1: 0.85, depth: 0.2 },
  { name: 'none' },
  { name: 'church', bw: 4.8, x0: 0.36, y0: 0.2, y1: 0.92, depth: 0.35 },
  { name: 'hall', bw: 5.0, x0: 0.18, y0: 0.3, y1: 0.84, depth: 0.3 },
  // a mill's rows: tall small-paned iron windows close together, segmental heads in brick
  { name: 'mill', bw: 3.2, x0: 0.24, y0: 0.24, y1: 0.8, depth: 0.24 },
  // lofts in an old mill's walls: the same bays (the old openings), opened up to the floor and glazed in thin black steel
  { name: 'loft', bw: 3.2, x0: 0.16, y0: 0.08, y1: 0.86, depth: 0.14 },
];
export const WINDOW_MARGIN = 0.45;
// windows along a face of length L: n bays of width bw centred on the face (0 if too short). The renderer's shader computes
// the same: n = floor((L - 2 margin) / bw + 0.3); bay j's centre at (j - (n - 1) / 2) bw from the middle of the face.
export function windowColumns(L, bw, margin = WINDOW_MARGIN) {
  const n = bw > 0 ? Math.max(0, Math.floor((L - 2 * margin) / bw + 0.3)) : 0;
  return { n, centres: Array.from({ length: n }, (_, j) => (j - (n - 1) / 2) * bw) };
}
// storeys with windows on a face from the street (vBase) to its top: full storeys whose window head stays under the top
export function windowRows(vBase, top, fh, y1) { const out = []; for (let l = 0; l < 200; l++) { if (vBase + (l + y1) * fh > top - 0.05) break; out.push(l); } return out; }

const WALLK = { stone: 0, timber: 1, brick: 2, stucco: 3, concrete: 4, glass: 5, render: 6, metal: 7, sandstone: 8, darkbrick: 9 };
const hash = (a, b = 0, c = 0) => { let h = (a * 374761393 + b * 668265263 + c * 2147483647) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16; return (h >>> 0) / 4294967296; };

// A face's frame: a point at (s along it from its middle, y, d out from the wall) in the world
function faceFrame(w) {
  const L = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]), t = [(w.b[0] - w.a[0]) / L, (w.b[1] - w.a[1]) / L], n = [t[1], -t[0]];
  const m = [(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2];
  return { L, t, n, m, P: (s, y, d) => [m[0] + t[0] * s + n[0] * d, y, m[1] + t[1] * s + n[1] * d] };
}

// drawing in a face's frame: quads facing out (+n), along (+-t), up or down, and boxes with chosen faces
// (uv: u along the face or into it, v above the street vb, in metres)
function painter(mb, F, vb = 0) {
  const N = [F.n[0], 0, F.n[1]], T = [F.t[0], 0, F.t[1]];
  const P = F.P;
  return {
    // in the wall's plane at depth d, facing out (or in)
    front(s0, s1, y0, y1, d, uv = null, out = true) { if (s1 - s0 < 1e-4 || y1 - y0 < 1e-4) return; mb.quad(P(s0, y0, d), P(s1, y0, d), P(s1, y1, d), P(s0, y1, d), uv ?? [[s0, y0 - vb], [s1, y0 - vb], [s1, y1 - vb], [s0, y1 - vb]], out ? N : [-N[0], 0, -N[2]]); },
    // a side at s from d0 to d1, facing +t (dir 1) or -t
    side(s, y0, y1, d0, d1, dir, uv = null) { if (y1 - y0 < 1e-4 || Math.abs(d1 - d0) < 1e-4) return; mb.quad(P(s, y0, d0), P(s, y0, d1), P(s, y1, d1), P(s, y1, d0), uv ?? [[s + d0, y0 - vb], [s + d1, y0 - vb], [s + d1, y1 - vb], [s + d0, y1 - vb]], [T[0] * dir, 0, T[2] * dir]); },
    // a horizontal face at y from s0 to s1 and d0 to d1, facing up (dir 1) or down
    flat(s0, s1, y, d0, d1, dir, uv = null) { if (s1 - s0 < 1e-4 || Math.abs(d1 - d0) < 1e-4) return; mb.quad(P(s0, y, d0), P(s1, y, d0), P(s1, y, d1), P(s0, y, d1), uv ?? [[s0, d0], [s1, d0], [s1, d1], [s0, d1]], [0, dir, 0]); },
    // a box standing out of the wall from d0 to d1: faces f: 'f' front, 'l' 'r' ends, 't' top, 'b' bottom, 'k' back
    box(s0, s1, y0, y1, d0, d1, f = 'flrtb') {
      if (f.includes('f')) this.front(s0, s1, y0, y1, d1);
      if (f.includes('k')) this.front(s0, s1, y0, y1, d0, null, false);
      if (f.includes('l')) this.side(s0, y0, y1, d0, d1, -1);
      if (f.includes('r')) this.side(s1, y0, y1, d0, d1, 1);
      if (f.includes('t')) this.flat(s0, s1, y1, d0, d1, 1);
      if (f.includes('b')) this.flat(s0, s1, y0, d0, d1, -1);
    },
    // a sloping quad from (s0..s1, y0, d0) to (s0..s1, y1, d1) (awnings, pediment slopes)
    slope(s0, s1, y0, d0, y1, d1, want) { mb.quad(P(s0, y0, d0), P(s1, y0, d0), P(s1, y1, d1), P(s0, y1, d1), [[s0, 0], [s1, 0], [s1, 1], [s0, 1]], want); },
    tri(a, b, c, want, uv) { mb.tri(P(...a), P(...b), P(...c), uv ?? [[a[0], a[1]], [b[0], b[1]], [c[0], c[1]]], want); },
    N, T,
  };
}

// a wall with rectangular holes: rows between every distinct opening edge, solid where no opening is
function wallWithHoles(G, s0, s1, y0, y1, holes, d = 0) {
  const ys = new Set([y0, y1]); for (const h of holes) { if (h.y0 > y0 && h.y0 < y1) ys.add(h.y0); if (h.y1 > y0 && h.y1 < y1) ys.add(h.y1); }
  const Y = [...ys].sort((a, b) => a - b);
  for (let r = 0; r + 1 < Y.length; r++) {
    const ya = Y[r], yb = Y[r + 1], ym = (ya + yb) / 2;
    const cut = holes.filter(h => h.y0 <= ym && h.y1 >= ym).map(h => [Math.max(s0, h.s0), Math.min(s1, h.s1)]).filter(c => c[1] > c[0]).sort((a, b) => a[0] - b[0]);
    let s = s0;
    for (const [c0, c1] of cut) { if (c0 > s) G.front(s, c0, ya, yb, d); s = Math.max(s, c1); }
    if (s < s1) G.front(s, s1, ya, yb, d);
  }
}

// an arched head over an opening (round when pointed is false): the wall between the arch and the rectangle above it, the
// glass (or the door) under it and the soffit of the reveal; springing at ys, the opening from s0 to s1, the crown at yc
function archHead(mb, G, F, { s0, s1, ys, yc, depth, pointed, glassMat, x, wallMat, roomS0, roomY0 }) {
  const n = 8, cx = (s0 + s1) / 2, hw = (s1 - s0) / 2, pts = [];
  for (let k = 0; k <= n; k++) {
    const a = Math.PI * (1 - k / n);
    if (!pointed) pts.push([cx + Math.cos(a) * hw, ys + Math.sin(a) * (yc - ys)]);
    else { // two arcs of radius 2 hw from the far springing point (an equilateral arch), scaled to the crown
      const side = k <= n / 2 ? -1 : 1, t = side < 0 ? k / (n / 2) : (n - k) / (n / 2), ang = t * Math.PI / 3, R = 2 * hw;
      const ox = cx - side * hw, px = ox + side * Math.cos(ang) * R, py = Math.sin(ang) * R;
      pts.push([px, ys + py / (R * Math.sin(Math.PI / 3)) * (yc - ys)]);
    }
  }
  // the wall above the curve up to the crown's height (vertical strips per segment), the glass below, the soffit
  mb.set(wallMat);
  for (let k = 0; k < n; k++) {
    const [xa, ya] = pts[k], [xb, yb] = pts[k + 1];
    mb.quad(F.P(xa, ya, 0), F.P(xb, yb, 0), F.P(xb, yc, 0), F.P(xa, yc, 0), [[xa, ya], [xb, yb], [xb, yc], [xa, yc]], G.N);
  }
  mb.set(MAT.reveal);
  for (let k = 0; k < n; k++) {
    const [xa, ya] = pts[k], [xb, yb] = pts[k + 1], nn = [-(yb - ya), xb - xa], l = Math.hypot(...nn) || 1;
    // the soffit faces down and in, toward the opening's middle
    const want = [-(F.t[0] * nn[0] / l), -nn[1] / l, -(F.t[1] * nn[0] / l)];
    mb.quad(F.P(xa, ya, 0), F.P(xb, yb, 0), F.P(xb, yb, -depth), F.P(xa, ya, -depth), [[0, 0], [1, 0], [1, depth], [0, depth]], want);
  }
  mb.set(glassMat, x[4] ?? mb.cur.id, x);
  for (let k = 0; k < n; k++) {
    const [xa, ya] = pts[k], [xb, yb] = pts[k + 1];
    mb.tri(F.P(cx, ys, -depth), F.P(xa, ya, -depth), F.P(xb, yb, -depth), [[cx - roomS0, ys - roomY0], [xa - roomS0, ya - roomY0], [xb - roomS0, yb - roomY0]], G.N);
  }
}

// Every listed wall and roof of the builder's buildings, in detail. opts: { ground (x, z) -> y, era (building id) -> year built,
// signs: number of fascia signs in the page's atlas }
// Returns stats: { faces, windows, doors, shopfronts, faceList: [{ id, L, base, top, holes: area of the rectangular openings,
// arches }] }.
export function detailBuildings(mb, { signs = 24 } = {}) {
  const rec = mb.rec, keepRecord = mb.record, stats = { faces: 0, windows: 0, doors: 0, shopfronts: 0, faceList: [] };
  mb.record = false;
  // faces by building: which face is the front, which is a corner
  const byId = new Map(), baseOf = new Map(); for (const w of rec.walls) { if (!byId.has(w.id)) byId.set(w.id, []); byId.get(w.id).push(w); baseOf.set(w.id, Math.min(baseOf.get(w.id) ?? Infinity, w.vBase)); }
  for (const [, faces] of byId) {
    // the front: the face looking most toward the street (against the lot's inward normal), wide enough for a door
    let fi = -1, best = -Infinity;
    faces.forEach((w, i) => { const F = faceFrame(w), fr = w.info?.front; if (!fr || w.mat === MAT.party) return; const sc = -(F.n[0] * fr.n[0] + F.n[1] * fr.n[1]) + Math.min(1, F.L / 12) * 0.2; if (sc > best) { best = sc; fi = i; } });
    faces.forEach((w, i) => detailFace(mb, w, { front: i === fi && best > 0.5, signs, stats }));
  }
  for (const r of rec.roofs) { detailRoof(mb, r, baseOf.get(r.id) ?? r.y - 10); for (const g of r.gables) detailGable(mb, g, r); }
  for (const c of rec.chimneys) detailChimney(mb, c);
  mb.rec = { walls: [], roofs: [], gables: [], chimneys: [] };
  mb.record = keepRecord;
  return stats;
}

function detailFace(mb, w, { front, signs, stats }) {
  const F = faceFrame(w); if (F.L < 0.3) return;
  const G = painter(mb, F, w.vBase), id = w.id, xb = w.x, born = xb[0], style = xb[2], fh = Math.max(2.4, xb[3]);
  const wall = style % 16, winK = Math.floor(style / 256) % 16, use = Math.floor(style / 4096), info = w.info ?? {};
  const type = info.type ?? '', top = Math.min(w.ya, w.yb), base = w.y0, vB = w.vBase, L = F.L, hs = L / 2;
  const seed = (info.seed ?? id) * 7 + Math.round(F.m[0] * 3 + F.m[1] * 5);
  const party = w.mat === MAT.party || winK === 6;
  const pat = PATTERNS[winK] ?? PATTERNS[1];
  const stucco = wall === WALLK.stucco || wall === WALLK.render, ashlar = wall === WALLK.sandstone || (wall === WALLK.stone && born > 1600), brick = wall === WALLK.brick || wall === WALLK.darkbrick, timber = wall === WALLK.timber;
  const modern = born >= 1945, victorian = born >= 1830 && born < 1918, georgian = born >= 1680 && born < 1830, medieval = born < 1680;
  const grand = type === 'block' || info.grand, house = type === 'cottage' || type === 'row' || type === 'house' || type === 'block';
  const uvW = (s0, s1, y0, y1) => [[s0, y0 - vB], [s1, y0 - vB], [s1, y1 - vB], [s0, y1 - vB]];
  const wallMat = w.mat;
  const holes = [], later = [];
  const set = (mat, x = xb) => mb.set(mat, id, x);

  // ---------------------------------------------------------------- what opens where
  const cols = party ? { n: 0, centres: [] } : windowColumns(L, pat.bw);
  const rows = party ? [] : windowRows(vB, top, fh, pat.y1 ?? 0.84);
  const shopFace = !party && (winK === 2 || info.shop) && (front || info.corner) && type !== 'tower';
  const doorFace = front && !party && (house || type === 'podium' || type === 'church' || type === 'market' || type === 'station' || type === 'shed' || type === 'churchtower');
  // the door's bay: the centre of an odd count, else the first (terraces) or the centre-left
  const doorBay = cols.n ? (cols.n % 2 ? (cols.n - 1) / 2 : (type === 'row' ? 0 : cols.n / 2 - 1)) : -1;
  const bars = { glazing: medieval ? 'leaded' : georgian ? 6 : victorian ? (born < 1870 ? 4 : 2) : 0 };
  const pw = pat.bw ? pat.bw * (1 - 2 * pat.x0) : 0;

  // the ground floor of a shop: one shopfront across the face
  const shopTop = vB + fh * 0.97;
  if (shopFace && cols.n && rows.includes(0)) {
    holes.push({ s0: -hs + 0.35, s1: hs - 0.35, y0: vB - 0.001, y1: shopTop });
    later.push(() => shopfront(mb, G, F, { id, xb, hs, vB, fh, cols, pat, born, seed, signs, modern, medieval }));
  }
  // doors (not on a shop's face: the shopfront has one)
  let door = null;
  if (doorFace && !(shopFace && cols.n && rows.includes(0)) && (cols.n || type === 'church' || type === 'churchtower' || type === 'shed')) {
    const c = cols.n ? cols.centres[doorBay] : 0;
    if (type === 'shed') door = { c, w: Math.min(4.2, L * 0.3), h: Math.min(4.6, (top - vB) * 0.5), kind: 'loading' };
    else if (type === 'church' || type === 'churchtower') door = { c, w: 2.0, h: 3.6, kind: 'portal' };
    else if (type === 'podium') door = { c, w: 3.2, h: 3.0, kind: 'glass' };
    else if (type === 'market' || type === 'station') door = { c, w: 2.6, h: 3.4, kind: 'grand' };
    else door = { c, w: grand ? 1.4 : 1.05, h: grand ? 2.6 : 2.15, kind: grand ? 'grand' : type === 'house' ? 'porch' : 'house' };
    door.steps = door.kind === 'grand' ? 3 : door.kind === 'house' || door.kind === 'porch' ? (medieval ? 0 : 1 + (hash(seed, 3) < 0.4 ? 1 : 0)) : 0;
    door.y0 = vB + door.steps * 0.16;
    door.fan = (georgian || victorian) && (door.kind === 'house' || door.kind === 'grand') ? 0.5 : 0;
    holes.push({ s0: door.c - door.w / 2, s1: door.c + door.w / 2, y0: door.y0, y1: door.y0 + door.h + door.fan });
  }
  // windows
  const wins = [];
  const balconyRow = grand && !modern && born >= 1840 && hash(seed, 11) < 0.6 ? 1 : -1;
  const modernBalc = modern && use === 0 && front && (wall === WALLK.render || wall === WALLK.concrete || brick) && type !== 'house';
  for (const l of rows) for (let j = 0; j < cols.n; j++) {
    if (l === 0 && shopFace) continue;
    if (l === 0 && door && j === doorBay && cols.n > 0 && Math.abs(cols.centres[j] - door.c) < 0.01) continue;
    let y0 = pat.y0, y1 = pat.y1, x0 = pat.x0;
    const french = (l === balconyRow && front) || (modernBalc && l >= 1);
    if (french) y0 = 0.03;
    const c = cols.centres[j], ww = pat.bw * (1 - 2 * x0);
    const o = { l, j, c, s0: c - ww / 2, s1: c + ww / 2, y0: vB + l * fh + y0 * fh, y1: vB + l * fh + y1 * fh, french };
    if (o.y0 < base + 0.05) continue;
    o.arch = winK === 7 ? 'pointed' : winK === 8 || ((winK === 5 || winK === 9 || winK === 10) && born < 1925 && brick) ? 'round' : null;
    if (o.arch) { o.ys = o.y1 - (o.arch === 'pointed' ? ww * 0.9 : ww * (winK === 5 || winK === 9 || winK === 10 ? 0.18 : 0.5)); }
    wins.push(o);
    holes.push({ s0: o.s0, s1: o.s1, y0: o.y0, y1: o.arch ? o.ys : o.y1 });
    if (o.arch) holes.push({ s0: o.s0, s1: o.s1, y0: o.ys, y1: o.y1, head: true });
  }

  stats.faces++; stats.windows += wins.length; if (door) stats.doors++; if (shopFace && cols.n && rows.includes(0)) stats.shopfronts++;
  const rectHoles = holes.filter(h => !h.head).map(h => ({ s0: Math.max(-hs, h.s0), s1: Math.min(hs, h.s1), y0: Math.max(base, h.y0), y1: Math.min(top, h.y1) }));
  stats.faceList.push({ id, L, base, top, a: w.a, b: w.b, mat: w.mat, holes: rectHoles.reduce((t, h) => t + Math.max(0, h.s1 - h.s0) * Math.max(0, h.y1 - h.y0), 0), arches: wins.some(o => o.arch), windows: wins.length, cols: cols.n, rows: rows.length });
  // ---------------------------------------------------------------- the wall itself, less its openings
  set(wallMat);
  wallWithHoles({ front: (s0, s1, y0, y1, d) => G.front(s0, s1, y0, y1, d, uvW(s0, s1, y0, y1)) }, -hs, hs, base, top, holes.filter(h => !h.head), 0);
  // (above each arch's crown the hole list left a gap only up to the crown: the head is filled by archHead)

  // ---------------------------------------------------------------- windows
  for (const o of wins) window_(mb, G, F, o, { id, xb, pat, winK, born, fh, vB, wallMat, bars, wall, stucco, ashlar, brick, timber, medieval, georgian, victorian, modern, seed, grand, cottage: type === 'cottage' || (type === 'row' && medieval) });
  // ---------------------------------------------------------------- doors and their steps
  if (door) doorway(mb, G, F, door, { id, xb, born, vB, wallMat, stucco, ashlar, brick, georgian, victorian, modern, seed, medieval });
  for (const f of later) f();

  // ---------------------------------------------------------------- relief
  const reliefOK = !party || stucco || ashlar;
  // plinth: a course of stone at the foot, broken by doors and shopfronts
  if (!modern && type !== 'shed' && type !== 'tower') {
    const py = vB + (medieval ? 0.3 : 0.5), gaps = holes.filter(h => h.y0 < py && !h.head).map(h => [h.s0, h.s1]).sort((a, b) => a[0] - b[0]);
    set(MAT.plinth); let s = -hs;
    for (const [g0, g1] of gaps) { if (g0 > s + 0.05) G.box(s, g0, base, py, 0, 0.05, 'ftlr'); s = Math.max(s, g1); }
    if (s < hs - 0.05) G.box(s, hs, base, py, 0, 0.05, 'ftlr');
  }
  if (reliefOK && !party) {
    // string courses at the floors (ashlar, stucco, grand brick), not across a shopfront
    if ((stucco || ashlar || (brick && grand)) && !modern && rows.length > 1) {
      set(MAT.trim);
      for (const l of rows) { if (l === 0) continue; if (l === 1 && shopFace) continue; const y = vB + l * fh - 0.02; if (y + 0.16 > top - 0.4) continue; G.box(-hs, hs, y, y + 0.16, 0, 0.05, 'ftb'); }
    }
    // quoins at the corners (ashlar and stucco before the 20th century)
    if ((stucco || ashlar) && !modern && born >= 1600 && L > 3) {
      set(MAT.trim);
      for (const side of [-1, 1]) {
        let k = 0;
        for (let y = vB + 0.6; y + 0.34 < top - 0.3; y += 0.36, k++) {
          const wq = k % 2 ? 0.42 : 0.72, s0 = side < 0 ? -hs : hs - wq, s1 = side < 0 ? -hs + wq : hs;
          G.box(s0, s1, y, y + 0.32, 0, 0.03, side < 0 ? 'ftbr' : 'ftbl');
        }
      }
    }
    // pilasters between the bays of a grand block, from the first floor to the cornice, with capitals
    if (grand && (stucco || ashlar) && !modern && cols.n >= 3 && pat.bw * 2 * pat.x0 > 0.8) {
      set(MAT.trim);
      const y0 = vB + (shopFace ? fh : 0.6), y1 = top - 0.5;
      for (let j = 0; j <= cols.n; j++) { const s = (j - cols.n / 2) * pat.bw; if (Math.abs(s) > hs - 0.3) continue; G.box(s - 0.22, s + 0.22, y0, y1, 0, 0.07, 'flr'); G.box(s - 0.3, s + 0.3, y1 - 0.3, y1, 0.0, 0.13, 'flrtb'); }
    }
    // the cornice at the top: three steps out (flat and mansard roofs on ashlar, stucco and brick blocks; a plain coping band
    // on modern walls)
    if (top - vB > 5 && type !== 'cottage' && type !== 'house' && type !== 'shed' && type !== 'church') {
      set(MAT.trim);
      if (!modern) { G.box(-hs, hs, top - 0.42, top - 0.3, 0, 0.08, 'ftb'); G.box(-hs - 0.1, hs + 0.1, top - 0.3, top - 0.14, 0, 0.2, 'flrtb'); G.box(-hs - 0.2, hs + 0.2, top - 0.14, top, 0, 0.34, 'flrtb'); }
      else if (type !== 'tower') G.box(-hs, hs, top - 0.25, top, 0, 0.04, 'ftb');
    }
    // timber framing: corner posts, posts between the windows, a beam at every floor, braces in the wider panels
    if (timber) {
      set(MAT.timber);
      const tf = 0.045, yA = base + 0.3;
      for (const s of [-hs + 0.13, hs - 0.13]) G.box(s - 0.13, s + 0.13, yA, top, 0, tf, s < 0 ? 'ftr' : 'ftl');
      const floors = []; for (let l = 0; vB + l * fh < top - 0.3; l++) floors.push(vB + l * fh);
      for (const y of floors) G.box(-hs, hs, Math.max(yA, y - 0.12), y + 0.12, 0, tf + 0.01, 'ftb');
      G.box(-hs, hs, top - 0.22, top, 0, tf + 0.01, 'fb');
      // posts either side of each window and braces in the panels between
      const edges = [-hs + 0.26]; for (const c of cols.centres) edges.push(c - pw / 2 - 0.12, c + pw / 2 + 0.12); edges.push(hs - 0.26);
      for (let f = 0; f < floors.length; f++) {
        const y0 = floors[f] + 0.12, y1 = Math.min(top - 0.22, (floors[f + 1] ?? top) - 0.12); if (y1 - y0 < 0.6) continue;
        for (let k = 1; k + 1 < edges.length; k++) G.box(edges[k] - 0.1, edges[k] + 0.1, y0, y1, 0, tf, 'flr');
        for (let k = 0; k + 1 < edges.length; k += 2) {
          const s0 = edges[k] + (k ? 0.1 : 0), s1 = edges[k + 1] - 0.1; if (s1 - s0 < 0.7) continue;
          // a brace across the panel: a strip from one lower corner to the far upper one
          const up = hash(seed, k, f) < 0.5, bw = 0.16, a0 = up ? s0 : s1, a1 = up ? s1 : s0, yy0 = y0, yy1 = y1;
          const dx = a1 - a0, dy = yy1 - yy0, l = Math.hypot(dx, dy), ox = -dy / l * bw / 2, oy = dx / l * bw / 2;
          mb.quad(F.P(a0 + ox, yy0 + oy, tf), F.P(a0 - ox, yy0 - oy, tf), F.P(a1 - ox, yy1 - oy, tf), F.P(a1 + ox, yy1 + oy, tf), [[0, 0], [1, 0], [1, 1], [0, 1]], G.N);
        }
      }
    }
    // buttresses between a church's bays
    if (type === 'church' && cols.n) {
      set(MAT.wall);
      for (let j = 0; j <= cols.n; j++) { const s = (j - cols.n / 2) * pat.bw; if (Math.abs(s) > hs - 0.5) continue; G.box(s - 0.4, s + 0.4, base, top - 2.2, 0, 0.75, 'flrt'); G.slope(s - 0.4, s + 0.4, top - 2.2, 0.75, top - 1.2, 0.05, [F.n[0], 1, F.n[1]]); }
    }
    // balconies: iron on 19th-century blocks (the first floor), concrete with glass on modern housing (every floor)
    if (balconyRow >= 0 && front) for (const o of wins) if (o.l === balconyRow) balcony(mb, G, { id, xb, s0: o.s0 - 0.3, s1: o.s1 + 0.3, y: o.y0, depth: 0.75, kind: 'iron' });
    if (modernBalc) { const ls = [...new Set(wins.filter(o => o.l >= 1).map(o => o.l))]; for (const l of ls) balcony(mb, G, { id, xb, s0: -hs + 0.4, s1: hs - 0.4, y: vB + l * fh + 0.03 * fh, depth: 1.3, kind: 'glass' }); }
    // curtain walls: mullion fins at the bays and a spandrel line at each floor
    if (winK === 4) {
      set(MAT.steel);
      for (let j = 0; j <= cols.n; j++) { const s = (j - cols.n / 2) * pat.bw; if (Math.abs(s) > hs) continue; G.box(s - 0.04, s + 0.04, base + 0.3, top, 0, 0.22, 'flr'); }
      for (const l of rows) G.box(-hs, hs, vB + l * fh - 0.05, vB + l * fh + 0.05, 0, 0.06, 'ftb');
    }
    // office ribbons: a slab edge proud at every floor
    if (winK === 3) { set(MAT.trim); for (const l of rows) if (l) G.box(-hs, hs, vB + l * fh - 0.1, vB + l * fh + 0.25, 0, 0.06, 'ftb'); }
  }
  set(wallMat);
}

// a window in its opening: the reveal, the glass set back, the frame and its bars, the sill and the head
function window_(mb, G, F, o, c) {
  const { id, xb, pat, winK, fh, vB, wallMat } = c, depth = pat.depth ?? 0.18;
  const w = o.s1 - o.s0, h = (o.arch ? o.ys : o.y1) - o.y0;
  // reveals: in the wall's own material (stone or brick turns into the opening)
  mb.set(MAT.reveal, id, xb);
  G.side(o.s0, o.y0, o.arch ? o.ys : o.y1, -depth, 0, 1); G.side(o.s1, o.y0, o.arch ? o.ys : o.y1, -depth, 0, -1);
  if (!o.arch) G.flat(o.s0, o.s1, o.y1, -depth, 0, -1);
  G.flat(o.s0, o.s1, o.y0, -depth, 0, 1);
  // the glass, with the room behind it: x = [storey, bay, room width, kind]
  const roomW = pat.bw, roomS0 = o.c - roomW / 2, roomY0 = vB + o.l * fh, gx = [o.l, o.j, roomW, 1];
  mb.set(MAT.glass, id, gx);
  G.front(o.s0, o.s1, o.y0, o.arch ? o.ys : o.y1, -depth, [[o.s0 - roomS0, o.y0 - roomY0], [o.s1 - roomS0, o.y0 - roomY0], [o.s1 - roomS0, (o.arch ? o.ys : o.y1) - roomY0], [o.s0 - roomS0, (o.arch ? o.ys : o.y1) - roomY0]]);
  if (o.arch) archHead(mb, G, F, { s0: o.s0, s1: o.s1, ys: o.ys, yc: o.y1, depth, pointed: o.arch === 'pointed', glassMat: MAT.glass, x: gx, wallMat, roomS0, roomY0 });
  mb.set(MAT.frame, id, xb);
  const gd = -depth + 0.005, fw = winK === 4 ? 0.04 : winK === 3 ? 0.05 : 0.065, yTop = o.arch ? o.ys : o.y1;
  // the frame round the glass (its face and its inner edges)
  if (winK !== 4) {
    G.box(o.s0, o.s1, o.y0, o.y0 + fw, gd, gd + 0.06, 'ft'); G.box(o.s0, o.s1, yTop - fw, yTop, gd, gd + 0.06, 'fb');
    G.box(o.s0, o.s0 + fw, o.y0 + fw, yTop - fw, gd, gd + 0.06, 'fr'); G.box(o.s1 - fw, o.s1, o.y0 + fw, yTop - fw, gd, gd + 0.06, 'fl');
  }
  const bar = (s0, s1, y0, y1, d = 0.035) => G.box(s0, s1, y0, y1, gd, gd + d, 'f');
  const iy0 = o.y0 + fw, iy1 = yTop - fw, is0 = o.s0 + fw, is1 = o.s1 - fw, iw = is1 - is0;
  if (winK === 1 || winK === 2 || (winK === 8 && c.born < 1930)) {
    // a sash window: the meeting rail, glazing bars by period (six over six, four, two, none)
    const mid = o.french ? iy0 + (iy1 - iy0) * 0.62 : (iy0 + iy1) / 2;
    G.box(is0, is1, mid - 0.03, mid + 0.03, gd, gd + 0.07, 'ftb');
    const n = c.bars.glazing;
    if (n === 6 || n === 4) { const cols = n === 6 ? 3 : 2; for (let k = 1; k < cols; k++) bar(is0 + iw * k / cols - 0.012, is0 + iw * k / cols + 0.012, iy0, iy1); if (n === 6) for (const y of [(iy0 + mid) / 2, (mid + iy1) / 2]) bar(is0, is1, y - 0.012, y + 0.012); }
    else if (n === 2) bar(o.c - 0.015, o.c + 0.015, iy0, iy1);
  } else if (winK === 0) {
    // casements: a mullion, a transom; small leaded panes are the glass's own (the shader's lattice)
    bar(o.c - 0.03, o.c + 0.03, iy0, iy1, 0.05);
    if (h > 1.1) bar(is0, is1, iy0 + (iy1 - iy0) * 0.68 - 0.025, iy0 + (iy1 - iy0) * 0.68 + 0.025, 0.05);
  } else if (winK === 3) {
    if (w > 1.6) bar(o.c - 0.03, o.c + 0.03, iy0, iy1, 0.05);
    bar(is0, is1, iy0 + 0.75 * (iy1 - iy0) - 0.025, iy0 + 0.75 * (iy1 - iy0) + 0.025, 0.05);
  } else if (winK === 10) {
    // lofts: new steel windows in the old openings, a slim transom and two mullions
    for (let k = 1; k < 3; k++) bar(is0 + iw * k / 3 - 0.014, is0 + iw * k / 3 + 0.014, iy0, iy1, 0.03);
    bar(is0, is1, iy0 + (iy1 - iy0) * 0.8 - 0.014, iy0 + (iy1 - iy0) * 0.8 + 0.014, 0.03);
  } else if (winK === 5 || winK === 9) {
    // industrial steel lights: a grid of small panes
    const nc = Math.max(2, Math.round(iw / 0.45)), nr = Math.max(2, Math.round((iy1 - iy0) / 0.42));
    for (let k = 1; k < nc; k++) bar(is0 + iw * k / nc - 0.012, is0 + iw * k / nc + 0.012, iy0, iy1, 0.02);
    for (let k = 1; k < nr; k++) bar(is0, is1, iy0 + (iy1 - iy0) * k / nr - 0.012, iy0 + (iy1 - iy0) * k / nr + 0.012, 0.02);
  } else if (winK === 7) {
    bar(o.c - 0.04, o.c + 0.04, iy0, o.y1 - 0.1, 0.08);
    for (let k = 1; k < 4; k++) bar(is0, is1, iy0 + (iy1 - iy0) * k / 4 - 0.015, iy0 + (iy1 - iy0) * k / 4 + 0.015, 0.03);
  } else if (winK === 8) {
    for (let k = 1; k < 3; k++) bar(is0 + iw * k / 3 - 0.02, is0 + iw * k / 3 + 0.02, iy0, iy1, 0.04);
    bar(is0, is1, iy0 + (iy1 - iy0) * 0.66 - 0.02, iy0 + (iy1 - iy0) * 0.66 + 0.02, 0.04);
  }
  if (winK === 4) return;   // a curtain wall's panes need nothing more
  // the sill (stone, standing out under the window) and the head: a lintel, an architrave or a hood by the wall
  mb.set(MAT.trim, id, xb);
  if (!o.french) G.box(o.s0 - 0.08, o.s1 + 0.08, o.y0 - 0.08, o.y0, -depth + 0.02, 0.06, 'flrtb');
  else if (c.modern) G.box(o.s0 - 0.05, o.s1 + 0.05, o.y0 - 0.04, o.y0, -depth + 0.02, 0.03, 'ft');
  if (c.timber || winK === 3 || o.arch === 'pointed') return;
  if (c.brick && !o.arch) G.box(o.s0 - 0.1, o.s1 + 0.1, o.y1, o.y1 + 0.24, 0, 0.012, 'ftlr');
  else if (c.brick && o.arch) { // the arch's voussoirs: a band round the head
    const n = 7, cx = o.c, hw = w / 2 + 0.06, R2 = o.y1 - o.ys;
    for (let k = 0; k < n; k++) { const a0 = Math.PI * (1 - k / n), a1 = Math.PI * (1 - (k + 1) / n); const p = (a, r) => [cx + Math.cos(a) * hw * r, o.ys + Math.sin(a) * (R2 + 0.06) * r]; const A = p(a0, 1), B = p(a1, 1), C = p(a1, 1.28), D = p(a0, 1.28); mb.quad(F.P(A[0], A[1], 0.012), F.P(B[0], B[1], 0.012), F.P(C[0], C[1], 0.012), F.P(D[0], D[1], 0.012), [[0, 0], [1, 0], [1, 1], [0, 1]], G.N); }
  } else if (c.stucco || c.ashlar) {
    // an architrave round the opening; on a grand first floor, a cornice hood over it
    const a = 0.11, p = 0.035;
    G.box(o.s0 - a, o.s0, o.y0, o.y1, 0, p, 'flr'); G.box(o.s1, o.s1 + a, o.y0, o.y1, 0, p, 'flr'); G.box(o.s0 - a, o.s1 + a, o.y1, o.y1 + a, 0, p, 'flrt');
    if (c.grand && o.l === 1) G.box(o.s0 - a - 0.1, o.s1 + a + 0.1, o.y1 + a + 0.06, o.y1 + a + 0.22, 0, 0.16, 'flrtb');
    if (c.georgian && o.l === 0 && (c.seed % 3 === 0)) { G.box(o.c - 0.12, o.c + 0.12, o.y1 - 0.02, o.y1 + a + 0.04, 0, p + 0.02, 'flrt'); }
  } else if (c.medieval || c.cottage) G.box(o.s0 - 0.12, o.s1 + 0.12, o.y1, o.y1 + 0.18, 0, 0.02, 'ftlr');
  // shutters, open against the wall, on old houses
  if ((c.cottage || (c.medieval && !c.timber) || (c.georgian && c.stucco)) && hash(c.seed, 21) < 0.55 && !o.arch) {
    mb.set(MAT.shutter, id, [hash(c.seed, 22) * 8, 0, 0, 0]);
    const sw = w / 2;
    G.box(o.s0 - 0.1 - sw, o.s0 - 0.1, o.y0 + 0.02, o.y1 - 0.02, 0.015, 0.05, 'flr'); G.box(o.s1 + 0.1, o.s1 + 0.1 + sw, o.y0 + 0.02, o.y1 - 0.02, 0.015, 0.05, 'flr');
  }
}

// a doorway: its reveal, the door leaf (uv 0..1 over it for the shader's panels), a fanlight, steps, and its case or porch
function doorway(mb, G, F, d, c) {
  const { id, xb, vB } = c, depth = d.kind === 'grand' ? 0.45 : d.kind === 'portal' ? 0.6 : d.kind === 'loading' ? 0.15 : 0.3;
  const s0 = d.c - d.w / 2, s1 = d.c + d.w / 2, y0 = d.y0, y1 = d.y0 + d.h, yf = y1 + d.fan;
  mb.set(MAT.reveal, id, xb);
  G.side(s0, y0, yf, -depth, 0, 1); G.side(s1, y0, yf, -depth, 0, -1); G.flat(s0, s1, yf, -depth, 0, -1); G.flat(s0, s1, y0, -depth, 0, 1);
  // the leaf: x = [kind, born, w, h]
  const kind = { house: 0, grand: 1, porch: 2, portal: 3, loading: 4, glass: 5 }[d.kind] ?? 0;
  mb.set(kind === 5 ? MAT.shopGlass : MAT.door, id, [kind, c.born, d.w, d.h]);
  G.front(s0, s1, y0, y1, -depth, [[0, 0], [1, 0], [1, 1], [0, 1]]);
  if (d.fan) { mb.set(MAT.glass, id, [0, 0, d.w, 3]); G.front(s0, s1, y1, yf, -depth, [[0, 0], [d.w, 0], [d.w, d.fan], [0, d.fan]]); mb.set(MAT.frame, id, xb); G.box(s0, s1, y1 - 0.04, y1 + 0.05, -depth, -depth + 0.08, 'ftb'); for (let k = 1; k < 4; k++) { const s = s0 + d.w * k / 4; G.box(s - 0.012, s + 0.012, y1 + 0.05, yf, -depth, -depth + 0.03, 'f'); } }
  // the frame round the leaf
  mb.set(MAT.frame, id, xb);
  G.box(s0, s0 + 0.07, y0, yf, -depth, -depth + 0.05, 'fr'); G.box(s1 - 0.07, s1, y0, yf, -depth, -depth + 0.05, 'fl'); G.box(s0, s1, yf - 0.07, yf, -depth, -depth + 0.05, 'fb');
  // steps up to it
  if (d.steps) { mb.set(MAT.plinth, id, xb); for (let k = 0; k < d.steps; k++) G.box(s0 - 0.25, s1 + 0.25, vB - 0.4, vB + (k + 1) * 0.16, 0, (d.steps - k) * 0.32, 'flrt'); }
  mb.set(MAT.trim, id, xb);
  if (d.kind === 'grand' && (c.stucco || c.ashlar)) {
    // a doorcase: pilasters, an entablature and (Georgian) a pediment
    G.box(s0 - 0.36, s0 - 0.08, y0, yf, 0, 0.12, 'flr'); G.box(s1 + 0.08, s1 + 0.36, y0, yf, 0, 0.12, 'flr');
    G.box(s0 - 0.46, s1 + 0.46, yf, yf + 0.36, 0, 0.2, 'flrtb');
    if (c.georgian) { const pk = yf + 0.36 + 0.6, A = [s0 - 0.5, yf + 0.36, 0.2], B = [s1 + 0.5, yf + 0.36, 0.2], C = [d.c, pk, 0.2]; G.tri(A, B, C, G.N); G.slope(s0 - 0.5, d.c, yf + 0.36, 0.2, pk, 0.2, [0, 1, 0]); mb.quad(F.P(s0 - 0.5, yf + 0.36, 0.2), F.P(d.c, pk, 0.2), F.P(d.c, pk, 0), F.P(s0 - 0.5, yf + 0.36, 0), [[0, 0], [1, 0], [1, 1], [0, 1]], [-(F.t[0]) * 0.6, 0.8, -(F.t[1]) * 0.6]); mb.quad(F.P(d.c, pk, 0.2), F.P(s1 + 0.5, yf + 0.36, 0.2), F.P(s1 + 0.5, yf + 0.36, 0), F.P(d.c, pk, 0), [[0, 0], [1, 0], [1, 1], [0, 1]], [F.t[0] * 0.6, 0.8, F.t[1] * 0.6]); }
  } else if (d.kind === 'porch') {
    // a canopy on two posts
    const pd = 1.4, py = yf + 0.25;
    G.box(s0 - 0.6, s1 + 0.6, py, py + 0.14, 0, pd, 'flrtb');
    mb.set(MAT.frame, id, xb); for (const s of [s0 - 0.5, s1 + 0.4]) G.box(s, s + 0.1, vB, py, pd - 0.15, pd - 0.05, 'flrk');
  } else if (d.kind === 'house' && !c.modern) G.box(s0 - 0.1, s1 + 0.1, yf, yf + 0.16, 0, 0.08, 'flrtb');
  else if (d.kind === 'glass') { G.box(s0 - 1.2, s1 + 1.2, y1 + 0.3, y1 + 0.5, 0, 2.4, 'flrtb'); }
  else if (d.kind === 'portal') { // a pointed hood over the church door
    const hw = d.w / 2 + 0.35, pk = yf + 1.5; mb.quad(F.P(d.c - hw, yf, 0.15), F.P(d.c, pk, 0.15), F.P(d.c, pk, 0), F.P(d.c - hw, yf, 0), [[0, 0], [1, 0], [1, 1], [0, 1]], [-F.t[0] * 0.6, 0.8, -F.t[1] * 0.6]); mb.quad(F.P(d.c, pk, 0.15), F.P(d.c + hw, yf, 0.15), F.P(d.c + hw, yf, 0), F.P(d.c, pk, 0), [[0, 0], [1, 0], [1, 1], [0, 1]], [F.t[0] * 0.6, 0.8, F.t[1] * 0.6]); }
}

// a shopfront across the ground floor: stallriser, glazing bay by bay between pilasters, a recessed door in one bay, a fascia
// (uv 0..1 over the board, x = [sign, width, height, 0]) under a little cornice, an awning on some
function shopfront(mb, G, F, { id, xb, hs, vB, fh, cols, pat, born, seed, signs, modern, medieval }) {
  const s0 = -hs + 0.35, s1 = hs - 0.35, yG = vB + (modern ? 0.15 : 0.55), yT = vB + fh * 0.78, fY0 = yT + 0.12, fY1 = vB + fh * 0.97, dG = modern ? 0.1 : 0.22;
  const doorBay = cols.n % 2 ? (cols.n - 1) / 2 : 0;
  // the reveal round the whole front
  mb.set(MAT.reveal, id, xb); G.side(s0, vB, fY1, -dG, 0, 1); G.side(s1, vB, fY1, -dG, 0, -1); G.flat(s0, s1, fY1, -dG, 0, -1);
  // the stallriser
  mb.set(modern ? MAT.plinth : MAT.frame, id, xb); G.box(s0, s1, vB, yG, -dG, -dG + 0.06, 'ft');
  // the wall behind the fascia (in the shop's own plane)
  mb.set(MAT.frame, id, xb); G.front(s0, s1, yT, fY1, -dG);
  // the glass bay by bay; the door's bay recessed a metre
  const edges = [s0]; for (let j = 1; j < cols.n; j++) edges.push((j - cols.n / 2) * pat.bw); edges.push(s1);
  for (let j = 0; j < cols.n; j++) {
    const a = edges[j] + 0.18, b = edges[j + 1] - 0.18; if (b - a < 0.6) continue;
    const roomS0 = cols.centres[j] - pat.bw / 2, gx = [0, j, pat.bw, 2];
    if (j === doorBay) {
      const dw = Math.min(1.1, b - a - 0.2), dc = (a + b) / 2, dd = dG + 0.9;
      mb.set(MAT.shopGlass, id, gx); G.front(a, dc - dw / 2, vB + 0.5, yT, -dG, [[a - roomS0, 0.5], [dc - dw / 2 - roomS0, 0.5], [dc - dw / 2 - roomS0, yT - vB], [a - roomS0, yT - vB]]); G.front(dc + dw / 2, b, vB + 0.5, yT, -dG, [[dc + dw / 2 - roomS0, 0.5], [b - roomS0, 0.5], [b - roomS0, yT - vB], [dc + dw / 2 - roomS0, yT - vB]]);
      mb.set(MAT.frame, id, xb); G.box(a, dc - dw / 2, vB, vB + 0.5, -dG, -dG + 0.05, 'f'); G.box(dc + dw / 2, b, vB, vB + 0.5, -dG, -dG + 0.05, 'f');
      // the lobby: its glazed sides and the door at the back
      mb.set(MAT.shopGlass, id, gx); G.side(dc - dw / 2, vB + 0.05, yT, -dd, -dG, 1, [[0, 0.05], [1, 0.05], [1, yT - vB], [0, yT - vB]]); G.side(dc + dw / 2, vB + 0.05, yT, -dd, -dG, -1, [[0, 0.05], [1, 0.05], [1, yT - vB], [0, yT - vB]]);
      mb.set(MAT.reveal, id, xb); G.flat(dc - dw / 2, dc + dw / 2, yT, -dd, -dG, -1); mb.set(MAT.paving, id, xb); G.flat(dc - dw / 2, dc + dw / 2, vB + 0.03, -dd, 0, 1);
      mb.set(MAT.door, id, [modern ? 5 : 0, born, dw, yT - vB]); G.front(dc - dw / 2, dc + dw / 2, vB, yT, -dd, [[0, 0], [1, 0], [1, 1], [0, 1]]);
    } else {
      mb.set(MAT.shopGlass, id, gx); G.front(a, b, yG, yT, -dG, [[a - roomS0, yG - vB], [b - roomS0, yG - vB], [b - roomS0, yT - vB], [a - roomS0, yT - vB]]);
      if (!modern) { mb.set(MAT.frame, id, xb); const m = (a + b) / 2; G.box(m - 0.03, m + 0.03, yG, yT, -dG, -dG + 0.05, 'f'); G.box(a, b, yT - 0.42, yT - 0.37, -dG, -dG + 0.05, 'f'); }
    }
    mb.set(MAT.frame, id, xb); G.box(a, b, yT - 0.06, yT, -dG, -dG + 0.06, 'fb');
  }
  // pilasters (with consoles under the fascia's ends)
  mb.set(modern ? MAT.steel : MAT.frame, id, xb);
  for (let j = 0; j <= cols.n; j++) { const s = j === 0 ? s0 + 0.18 : j === cols.n ? s1 - 0.18 : edges[j]; G.box(s - 0.18, s + 0.18, vB, fY0, -dG, modern ? 0.02 : 0.08, 'flr'); if (!modern && (j === 0 || j === cols.n)) G.box(s - 0.14, s + 0.14, fY0 - 0.35, fY1, 0, 0.3, 'flrb'); }
  // the fascia and its sign; a cornice on top
  const sign = Math.floor(hash(seed, 31) * signs), fw = s1 - s0 - 0.3;
  mb.set(MAT.fascia, id, [sign, fw, fY1 - fY0, born]); G.box(s0 + 0.15, s1 - 0.15, fY0, fY1, 0, 0.14, 'f');
  mb.set(MAT.frame, id, xb); G.box(s0 + 0.15, s1 - 0.15, fY0, fY1, 0, 0.14, 'lrb');
  mb.set(MAT.trim, id, xb); G.box(s0, s1, fY1, fY1 + 0.12, 0, 0.26, 'flrtb');
  // an awning (striped) on some, pulled out over the pavement
  if (!medieval && hash(seed, 33) < 0.5) {
    mb.set(MAT.awning, id, [Math.floor(hash(seed, 34) * 6), 0, 0, 0]);
    G.slope(s0 + 0.2, s1 - 0.2, fY0 - 0.05, 0.12, fY0 - 0.75, 1.6, [F.n[0] * 0.4, 1, F.n[1] * 0.4]);
    G.front(s0 + 0.2, s1 - 0.2, fY0 - 1.0, fY0 - 0.75, 1.6, [[0, 0], [1, 0], [1, 1], [0, 1]]);
  }
}

// a balcony: a slab and its railing (iron bars, or a glass panel on modern housing)
function balcony(mb, G, { id, xb, s0, s1, y, depth, kind }) {
  mb.set(MAT.trim, id, xb); G.box(s0, s1, y - 0.16, y, 0, depth, 'flrtb');
  if (kind === 'iron') {
    mb.set(MAT.rail, id, xb);
    G.box(s0, s1, y + 0.95, y + 1.0, depth - 0.06, depth - 0.02, 'flrtb');
    for (let s = s0 + 0.04; s < s1 - 0.02; s += 0.13) G.box(s, s + 0.02, y, y + 0.95, depth - 0.05, depth - 0.03, 'f');
    for (const s of [s0, s1 - 0.04]) G.box(s, s + 0.04, y, y + 0.95, 0.02, depth - 0.02, 'flr');
  } else {
    mb.set(MAT.glass, id, [0, 0, 0, 4]); G.box(s0 + 0.05, s1 - 0.05, y + 0.1, y + 1.0, depth - 0.05, depth - 0.03, 'f');
    mb.set(MAT.steel, id, xb); G.box(s0, s1, y + 1.0, y + 1.05, depth - 0.07, depth - 0.01, 'flrt');
  }
}

// a roof's detail: ridge and hip tiles on its convex edges, gutters along its eaves with downpipes at their ends, dormers on
// steep street-facing slopes
function detailRoof(mb, r, ground) {
  const id = r.id, xb = r.x, style = xb[2], roofK = Math.floor(style / 16) % 16, born = xb[0];
  if (r.kind === 'flat' || r.kind === 'sawtooth') return;
  const key = p => `${Math.round(p[0] * 100)},${Math.round(p[1] * 100)},${Math.round(p[2] * 100)}`;
  const edges = new Map(), centroid = t => [(t[0][0] + t[1][0] + t[2][0]) / 3, (t[0][1] + t[1][1] + t[2][1]) / 3, (t[0][2] + t[1][2] + t[2][2]) / 3];
  const normal = t => { const u = [t[1][0] - t[0][0], t[1][1] - t[0][1], t[1][2] - t[0][2]], v = [t[2][0] - t[0][0], t[2][1] - t[0][1], t[2][2] - t[0][2]]; let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]; const l = Math.hypot(...n) || 1; n = n.map(x => x / l); return n[1] < 0 ? n.map(x => -x) : n; };
  r.tris.forEach((t, i) => { for (let k = 0; k < 3; k++) { const a = t[k], b = t[(k + 1) % 3], ka = key(a), kb = key(b), kk = ka < kb ? ka + '|' + kb : kb + '|' + ka; if (!edges.has(kk)) edges.set(kk, { a, b, f: [] }); edges.get(kk).f.push(i); } });
  const yE = r.y0 + 0.01;
  const thatch = roofK === 0;
  for (const e of edges.values()) {
    const lowA = e.a[1] < yE + 0.02, lowB = e.b[1] < yE + 0.02;
    if (e.f.length === 2) {
      const [i, j] = e.f, ni = normal(r.tris[i]), nj = normal(r.tris[j]); if (ni[0] * nj[0] + ni[1] * nj[1] + ni[2] * nj[2] > 0.995) continue;   // the same plane
      const ci = centroid(r.tris[i]), m = [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, (e.a[2] + e.b[2]) / 2];
      // convex (a ridge or a hip) when the other face's centroid lies below this face's plane through the edge
      const cj = centroid(r.tris[j]), below = (cj[0] - m[0]) * ni[0] + (cj[1] - m[1]) * ni[1] + (cj[2] - m[2]) * ni[2] < -1e-4;
      if (!below || (r.top !== null && Math.abs(e.a[1] - r.top) < 0.02 && Math.abs(e.b[1] - r.top) < 0.02)) continue;
      void ci;
      mb.set(MAT.ridge, id, xb); ridgeRoll(mb, e.a, e.b, thatch ? 0.22 : 0.12, ni, nj);
    } else if (e.f.length === 1 && lowA && lowB && !thatch) {
      // an eave: a gutter along it and a downpipe at each end, down the wall to the ground
      const n = normal(r.tris[e.f[0]]), out = [n[0], 0, n[2]], ol = Math.hypot(out[0], out[2]) || 1; out[0] /= ol; out[2] /= ol;
      mb.set(MAT.gutter, id, xb);
      const g = 0.07, a = [e.a[0] + out[0] * g, e.a[1] - 0.06, e.a[2] + out[2] * g], b = [e.b[0] + out[0] * g, e.b[1] - 0.06, e.b[2] + out[2] * g];
      mb.tube([a, b], 0.065);
      if (born >= 1750) for (const p of [e.a, e.b]) {
        // the pipe stands at the wall's corner under the eave's end, pulled back by the overhang
        const back = r.overhang + 0.05, along = [e.b[0] - e.a[0], e.b[2] - e.a[2]], al = Math.hypot(...along) || 1, inward = p === e.a ? 1 : -1;
        const q = [p[0] - out[0] * back + along[0] / al * (r.overhang + 0.12) * inward, p[2] - out[2] * back + along[1] / al * (r.overhang + 0.12) * inward];
        mb.tube([[q[0], p[1] - 0.08, q[1]], [q[0], ground - 0.1, q[1]]], 0.045);
      }
    }
  }
  // dormers on mansards and on the street slopes of steep terraces (above the wall's window bays, spaced by the bay)
  if ((r.kind === 'mansard' || (r.kind === 'gable' && r.pitch >= 45)) && !thatch && born >= 1600) {
    const P = r.poly, nP = P.length, rr = r.kind === 'mansard' ? (r.top - r.y0) : 0;
    for (let k = 0; k < nP; k++) {
      const a = P[k], b = P[(k + 1) % nP], L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L < 4) continue;
      const t = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], n = [t[1], -t[0]];
      // only slopes, not gable ends: the roof must rise over this edge
      const inMid = [(a[0] + b[0]) / 2 - n[0] * 1.5, (a[1] + b[1]) / 2 - n[1] * 1.5], tri = r.tris.find(T => insideTri(inMid, T)); if (!tri) continue;
      const hN = normal(tri); if (hN[1] > 0.9 || hN[0] * n[0] + hN[2] * n[1] < 0.3) continue;
      const tanP = Math.tan(r.pitch * Math.PI / 180), cols = windowColumns(L, 2.7, 0.8);
      const dH = 1.7, sill = r.y + 0.35, back = (sill - r.y0) / tanP + 0.15;
      for (const c of cols.centres) {
        if (hash(id, Math.round(c * 10), k) < 0.25) continue;
        const m = [(a[0] + b[0]) / 2 + t[0] * c - n[0] * (back - r.overhang), (a[1] + b[1]) / 2 + t[1] * c - n[1] * (back - r.overhang)];
        dormer(mb, { id, xb, m, t, n, sill, h: dH, w: 1.2, depth: Math.max(1.2, rr > 0 ? 1.6 : (dH + 0.6) / tanP + 0.4) });
      }
    }
  }
}
const insideTri = (p, T) => { const s = (a, b, c) => (a[0] - c[0]) * (b[2] - c[2]) - (b[0] - c[0]) * (a[2] - c[2]); const q = [p[0], 0, p[1]], d1 = s(q, T[0], T[1]), d2 = s(q, T[1], T[2]), d3 = s(q, T[2], T[0]); return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0)); };

// a half-round of ridge tiles along an edge between two roof faces
function ridgeRoll(mb, a, b, r, n1, n2) {
  const up = [n1[0] + n2[0], n1[1] + n2[1], n1[2] + n2[2]], ul = Math.hypot(...up) || 1, U = up.map(x => x / ul);
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], dl = Math.hypot(...d) || 1, D = d.map(x => x / dl);
  let S = [D[1] * U[2] - D[2] * U[1], D[2] * U[0] - D[0] * U[2], D[0] * U[1] - D[1] * U[0]]; const sl = Math.hypot(...S) || 1; S = S.map(x => x / sl);
  const ring = [-1, -0.5, 0, 0.5, 1].map(k => { const ang = k * Math.PI / 2; return [S[0] * Math.sin(ang) * r + U[0] * Math.cos(ang) * r * 0.8, S[1] * Math.sin(ang) * r + U[1] * Math.cos(ang) * r * 0.8, S[2] * Math.sin(ang) * r + U[2] * Math.cos(ang) * r * 0.8]; });
  for (let k = 0; k + 1 < ring.length; k++) {
    const p = ring[k], q = ring[k + 1], nn = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2];
    mb.quad([a[0] + p[0], a[1] + p[1], a[2] + p[2]], [b[0] + p[0], b[1] + p[1], b[2] + p[2]], [b[0] + q[0], b[1] + q[1], b[2] + q[2]], [a[0] + q[0], a[1] + q[1], a[2] + q[2]], [[0, k], [dl, k], [dl, k + 1], [0, k + 1]], nn);
  }
}

// a dormer: a front with a window, two cheeks and a little gabled roof, running back into the slope
function dormer(mb, { id, xb, m, t, n, sill, h, w, depth }) {
  const F = { P: (s, y, d) => [m[0] + t[0] * s + n[0] * d, y, m[1] + t[1] * s + n[1] * d], n, t }, G = painter(mb, F), hw = w / 2, top = sill + h;
  mb.set(MAT.wall, id, xb); G.front(-hw, -0.32, sill, top, 0); G.front(0.32, hw, sill, top, 0); G.front(-0.32, 0.32, sill, sill + 0.25, 0); G.front(-0.32, 0.32, top - 0.2, top, 0);
  G.side(-hw, sill - 0.3, top, -depth, 0, -1); G.side(hw, sill - 0.3, top, -depth, 0, 1);
  mb.set(MAT.glass, id, [0, 0, 0.64, 3]); G.front(-0.32, 0.32, sill + 0.25, top - 0.2, -0.08, [[0, 0], [0.64, 0], [0.64, 1], [0, 1]]);
  mb.set(MAT.frame, id, xb); G.box(-0.03, 0.03, sill + 0.25, top - 0.2, -0.08, -0.04, 'f'); G.box(-0.32, 0.32, sill + 0.25 + (h - 0.45) * 0.55, sill + 0.29 + (h - 0.45) * 0.55, -0.08, -0.04, 'f');
  mb.set(MAT.reveal, id, xb); G.side(-0.32, sill + 0.25, top - 0.2, -0.08, 0, 1); G.side(0.32, sill + 0.25, top - 0.2, -0.08, 0, -1); G.flat(-0.32, 0.32, top - 0.2, -0.08, 0, -1); G.flat(-0.32, 0.32, sill + 0.25, -0.08, 0, 1);
  // its roof: two slopes from the eaves to a ridge, and the gable in front
  const ry = top + hw * 0.7;
  mb.set(MAT.wall, id, xb); G.tri([-hw, top, 0], [hw, top, 0], [0, ry, 0], [n[0], 0, n[1]]);
  mb.set(MAT.roof, id, xb);
  for (const s of [-1, 1]) mb.quad(F.P(s * (hw + 0.12), top - 0.08, 0.15), F.P(0, ry + 0.02, 0.15), F.P(0, ry + 0.02, -depth), F.P(s * (hw + 0.12), top - 0.08, -depth), [[0, 0], [1, 0], [1, 1], [0, 1]], [t[0] * s, 1, t[1] * s]);
}

// a gable in detail: a small attic window where the gable is wide enough, set on its face (the gable is one triangle)
function detailGable(mb, g, r) {
  const [a, b, c] = g, L = Math.hypot(b[0] - a[0], b[2] - a[2]), H = c[1] - a[1]; if (L < 3.6 || H < 2.2) return;
  const w = { a: [a[0], a[2]], b: [b[0], b[2]] }, F = faceFrame(w), G = painter(mb, F), id = r.id, xb = r.x;
  // the gable faces the way its triangle does: flip the frame if it points in
  const gn = [(b[2] - a[2]), -(b[0] - a[0])], toC = [c[0] - (a[0] + b[0]) / 2, c[2] - (a[2] + b[2]) / 2];
  void gn; void toC;
  const y0 = a[1] + 0.55, y1 = y0 + Math.min(1.1, H * 0.42), hwAt = y => L / 2 * (1 - (y - a[1]) / H);
  const hw = Math.min(0.42, hwAt(y1) - 0.35); if (hw < 0.25) return;
  const off = (c[0] - (a[0] + b[0]) / 2) * F.t[0] + (c[2] - (a[2] + b[2]) / 2) * F.t[1];
  mb.set(MAT.glass, id, [0, 0, hw * 2, 3]); G.front(off - hw, off + hw, y0, y1, 0.03, [[0, 0], [hw * 2, 0], [hw * 2, y1 - y0], [0, y1 - y0]]);
  mb.set(MAT.frame, id, xb); G.box(off - hw - 0.06, off + hw + 0.06, y0 - 0.06, y0, 0, 0.08, 'ft'); G.box(off - hw - 0.06, off + hw + 0.06, y1, y1 + 0.06, 0, 0.08, 'fb'); G.box(off - hw - 0.06, off - hw, y0, y1, 0, 0.08, 'flr'); G.box(off + hw, off + hw + 0.06, y0, y1, 0, 0.08, 'flr'); G.box(off - 0.02, off + 0.02, y0, y1, 0.03, 0.06, 'f');
  mb.set(MAT.trim, id, xb); G.box(off - hw - 0.12, off + hw + 0.12, y0 - 0.14, y0 - 0.06, 0, 0.12, 'ftb');
}

// a chimney's cap (an oversailing course) and its pots
function detailChimney(mb, c) {
  const id = c.id, ca = Math.cos(c.angle), sa = Math.sin(c.angle);
  mb.set(MAT.plinth, id); mb.box(c.c[0], c.c[1], c.sx + 0.16, c.sz + 0.16, c.y1 - 0.06, c.y1 + 0.12, c.angle);
  mb.set(MAT.pot, id);
  const n = Math.max(1, Math.min(4, Math.round(Math.max(c.sx, c.sz) / 0.3)));
  for (let k = 0; k < n; k++) { const o = (k - (n - 1) / 2) * 0.27 * (c.sx > c.sz ? 1 : 0), p = (k - (n - 1) / 2) * 0.27 * (c.sx > c.sz ? 0 : 1); mb.cylinder(c.c[0] + o * ca - p * sa, c.c[1] + o * sa + p * ca, 0.1, 0.085, c.y1 + 0.12, c.y1 + 0.62 + hash(id, k) * 0.2, 6, true); }
}
