// fracture: cut closed meshes into Voronoi pieces. Each piece is the mesh clipped by the planes halfway between its seed and
// the others (the nearest ones), and the cut is closed with a cap (ear clipping, so non-convex cuts work). Cut faces are
// marked inside = 1 (for shading, dust, glue). Each connected part (or each value of a prim attribute) is cut on its own.
import { Geometry } from '../geo/geometry.js';
import { meshQuery } from '../geo/query.js';
import { codeHelpers } from './code.js';

const EPS = 1e-9;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

// A triangle soup: tris = [[a, b, c, inside]...] over points P (array of [x, y, z]). Clip to the side dot(n, x) <= d, and cap.
function clip(P, tris, n, d) {
  const side = P.map(p => dot(n, p) - d), out = [], cut = new Map(), segs = [];
  const edgePoint = (i, j) => {   // the point where edge i-j crosses the plane, shared by both triangles on that edge
    const key = i < j ? `${i},${j}` : `${j},${i}`;
    let k = cut.get(key);
    if (k === undefined) { const t = side[i] / (side[i] - side[j]); k = P.length; P.push([0, 1, 2].map(c => P[i][c] + (P[j][c] - P[i][c]) * t)); side.push(0); cut.set(key, k); }
    return k;
  };
  for (const [a, b, c, ins] of tris) {
    const v = [a, b, c], keep = v.map(i => side[i] <= EPS);
    const nk = keep.filter(Boolean).length;
    if (nk === 3) { out.push([a, b, c, ins]); continue; }
    if (nk === 0) continue;
    // walk the triangle's edges, keeping inside vertices and adding crossings: a polygon of 3 or 4 points
    const poly = [], cuts = [];
    for (let k = 0; k < 3; k++) {
      const i = v[k], j = v[(k + 1) % 3];
      if (keep[k]) poly.push(i);
      if (keep[k] !== keep[(k + 1) % 3]) { const m = side[i] > EPS || side[j] > EPS ? edgePoint(i, j) : (keep[k] ? j : i); poly.push(m); cuts.push(m); }
    }
    for (let k = 1; k + 1 < poly.length; k++) out.push([poly[0], poly[k], poly[k + 1], ins]);
    // the cut edge runs p -> q around this polygon; the cap shares it the other way (q -> p), which keeps the surface closed
    // and the cap facing out of the kept side
    if (cuts.length === 2 && cuts[0] !== cuts[1]) {
      const L = poly.length; let k = 0;
      while (k < L && !(cuts.includes(poly[k]) && cuts.includes(poly[(k + 1) % L]) && poly[k] !== poly[(k + 1) % L])) k++;
      if (k < L) segs.push([poly[(k + 1) % L], poly[k]]);
    }
  }
  // cap: chain the segments into loops and triangulate each (ear clipping in the plane)
  const next = new Map(); for (const [s, e] of segs) next.set(s, e);
  const used = new Set(), u = Math.abs(n[0]) < 0.9 ? cross(n, [1, 0, 0]) : cross(n, [0, 1, 0]), ul = Math.hypot(...u), U = u.map(x => x / ul), V = cross(n, U);
  for (const start of next.keys()) {
    if (used.has(start)) continue;
    const loop = []; let k = start;
    while (k !== undefined && !used.has(k)) { used.add(k); loop.push(k); k = next.get(k); }
    if (k !== start || loop.length < 3) continue;
    // 2D coordinates; ear clipping (the loop is counter-clockwise seen from +n when the cap faces +n)
    const q = loop.map(i => [dot(P[i], U), dot(P[i], V)]);
    let area = 0; for (let i = 0; i < q.length; i++) { const a = q[i], b = q[(i + 1) % q.length]; area += a[0] * b[1] - b[0] * a[1]; }
    const idx = loop.map((_, i) => i); if (area < 0) idx.reverse();
    const isEar = (ia, ib, ic) => {
      const a = q[ia], b = q[ib], c = q[ic], cr = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (cr <= 1e-14) return false;
      for (const j of idx) { if (j === ia || j === ib || j === ic) continue; const p = q[j];
        const d1 = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]), d2 = (c[0] - b[0]) * (p[1] - b[1]) - (c[1] - b[1]) * (p[0] - b[0]), d3 = (a[0] - c[0]) * (p[1] - c[1]) - (a[1] - c[1]) * (p[0] - c[0]);
        if (d1 >= 0 && d2 >= 0 && d3 >= 0) return false; }
      return true;
    };
    let guard = 0;
    while (idx.length > 3 && guard++ < 10000) {
      let cut = false;
      for (let i = 0; i < idx.length; i++) { const ia = idx[(i + idx.length - 1) % idx.length], ib = idx[i], ic = idx[(i + 1) % idx.length]; if (isEar(ia, ib, ic)) { out.push(area < 0 ? [loop[ia], loop[ic], loop[ib], 1] : [loop[ia], loop[ib], loop[ic], 1]); idx.splice(i, 1); cut = true; break; } }
      if (!cut) break;   // degenerate: fall back to a fan for what is left
    }
    for (let i = 1; i + 1 < idx.length; i++) out.push(area < 0 ? [loop[idx[0]], loop[idx[i + 1]], loop[idx[i]], 1] : [loop[idx[0]], loop[idx[i]], loop[idx[i + 1]], 1]);
  }
  return out;
}

const volumeOf = (P, tris) => tris.reduce((v, [a, b, c]) => v + dot(P[a], cross(P[b], P[c])) / 6, 0);

const fracture = {
  name: 'fracture', version: 1, category: 'modify',
  summary: 'Cut closed meshes into Voronoi pieces (stone, concrete, glass, ice): each piece is the part of the mesh nearer its seed point than any other, closed with caps marked inside = 1. Each part is cut on its own.',
  inputs: { min: 1, max: 2, doc: 'A closed mesh; optionally seed points (else count random seeds inside each part).' },
  settings: {
    count: { type: 'int', default: 10, min: 1, max: 5000, doc: 'Seeds per part, scattered inside it (when no seed points are given).' },
    seed: { type: 'int', default: 0 },
    by: { type: 'string', default: '', doc: 'A prim attribute that says which polygons belong together (cut separately); empty: connected parts.' },
    neighbours: { type: 'int', default: 24, min: 1, max: 500, doc: 'How many of the nearest other seeds bound each piece (more is exact for odd layouts, slower).' },
  },
  reads: ['P', 'closed polygons', 'by attribute?'], writes: ['P', 'prim piece (i32)', 'prim inside (i32: 1 on cut faces)', 'prim part (i32)', 'point centre (f32x3: the piece\'s centre of volume)', 'detail.fracture'],
  example: "g.fracture('rubble', wall, { count: 40, seed: 3 })",
  pitfalls: ['The mesh must be closed (watertight): the volume test that places seeds and the caps both need an inside.', 'A cut through a hollow (a ring, a cup) closes each loop of the cut separately; a loop inside another (a hole in the cut) is not supported.'],
  cook(ctx, [src, seeds], s) {
    const g = src;
    if (!g.primCount) ctx.fail('no_polygons', 'fracture needs a closed mesh.');
    // the parts: by attribute, or connected components of the polygons
    const np = g.primCount, partOf = new Int32Array(np);
    if (s.by) {
      if (!g.prims.has(s.by)) ctx.fail('missing_attribute', `There is no prim attribute '${s.by}'.`);
      const a = g.prims.data(s.by), ids = new Map(); for (let p = 0; p < np; p++) { const k = a[p]; if (!ids.has(k)) ids.set(k, ids.size); partOf[p] = ids.get(k); }
    } else {
      const par = Int32Array.from({ length: g.pointCount }, (_, i) => i), find = i => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
      for (let p = 0; p < np; p++) { const a = find(g.vertPoint[g.primStart[p]]); for (let k = g.primStart[p] + 1; k < g.primStart[p + 1]; k++) { const b = find(g.vertPoint[k]); if (a !== b) par[b] = a; } }
      const ids = new Map(); for (let p = 0; p < np; p++) { const r = find(g.vertPoint[g.primStart[p]]); if (!ids.has(r)) ids.set(r, ids.size); partOf[p] = ids.get(r); }
    }
    const nparts = partOf.reduce((m, v) => (v > m ? v : m), -1) + 1,   // (not Math.max(...): a big mesh overflows the stack)
     Pin = g.P, { randf } = codeHelpers(s.seed);
    const outP = [], outT = [], piece = [], inside = [], part = [], centres = [];
    let volIn = 0, volOut = 0, pieces = 0, empty = 0;
    for (let pi = 0; pi < nparts; pi++) {
      // this part's triangles over its own point list
      const map = new Map(), P = [], tris = [];
      const at = i => { let k = map.get(i); if (k === undefined) { k = P.length; map.set(i, k); P.push([Pin[i * 3], Pin[i * 3 + 1], Pin[i * 3 + 2]]); } return k; };
      for (let p = 0; p < np; p++) if (partOf[p] === pi && g.primClosed[p]) { const a = g.primStart[p], b = g.primStart[p + 1]; for (let k = a + 1; k + 1 < b; k++) tris.push([at(g.vertPoint[a]), at(g.vertPoint[k]), at(g.vertPoint[k + 1]), 0]); }
      if (!tris.length) continue;
      const vol = volumeOf(P, tris); volIn += Math.abs(vol);
      if (vol < 0) for (const t of tris) { const x = t[1]; t[1] = t[2]; t[2] = x; }   // wound inward: turn it outward
      // seeds: given points inside this part, or random ones inside it (ray parity against its triangles)
      const lo = [0, 1, 2].map(c => Math.min(...P.map(p => p[c]))), hi = [0, 1, 2].map(c => Math.max(...P.map(p => p[c])));
      const partGeo = Geometry.fromPositions(Float32Array.from(P.flat())); partGeo.setPolys(tris.map(t => t.slice(0, 3)));
      const mq = meshQuery(partGeo);
      const isInside = (x, y, z) => { let n = 0, oy = y; for (let t = 0; t < 64; t++) { const h = mq.intersect(x, oy, z, 0, (hi[1] - lo[1]) * 4 + 1, 0); if (!h) break; n++; oy = h.y + 1e-7; } return n % 2 === 1; };
      let S = [];
      if (seeds?.pointCount) { const Q = seeds.P; for (let i = 0; i < seeds.pointCount; i++) if (isInside(Q[i * 3], Q[i * 3 + 1], Q[i * 3 + 2])) S.push([Q[i * 3], Q[i * 3 + 1], Q[i * 3 + 2]]); }
      else for (let k = 0; k < s.count * 400 && S.length < s.count; k++) { const q = [0, 1, 2].map(c => lo[c] + (hi[c] - lo[c]) * randf(pi * 7919 + k * 3 + c + 0.5)); if (isInside(...q)) S.push(q); }
      if (S.length < 2) {   // one piece: the part itself
        const base = outP.length / 3; P.forEach(p => outP.push(...p)); for (const t of tris) { outT.push([base + t[0], base + t[1], base + t[2]]); piece.push(pieces); inside.push(0); part.push(pi); }
        let cw = 0; const c = [0, 0, 0];
        for (const [a, b, d] of tris) { const w = dot(P[a], cross(P[b], P[d])) / 6; cw += w; for (let q = 0; q < 3; q++) c[q] += w * (P[a][q] + P[b][q] + P[d][q]) / 4; }
        for (let k = 0; k < P.length; k++) centres.push(...c.map(v => v / (cw || 1)));
        volOut += Math.abs(cw); pieces++; continue;
      }
      for (let i = 0; i < S.length; i++) {
        const near = S.map((q, j) => [j, (q[0] - S[i][0]) ** 2 + (q[1] - S[i][1]) ** 2 + (q[2] - S[i][2]) ** 2]).filter(([j]) => j !== i).sort((a, b) => a[1] - b[1]).slice(0, s.neighbours);
        const PP = P.map(p => p.slice()); let T = tris.map(t => t.slice());
        for (const [j] of near) {
          const n = sub(S[j], S[i]), l = Math.hypot(...n), nn = n.map(x => x / l), mid = S[i].map((v, c) => (v + S[j][c]) / 2);
          T = clip(PP, T, nn, dot(nn, mid));
          if (!T.length) break;
        }
        if (!T.length) { empty++; continue; }
        const v = volumeOf(PP, T); volOut += v;
        // keep only the points this piece uses
        const remap = new Map(), base = outP.length / 3; let cx = 0, cy = 0, cz = 0, cw = 0;
        for (const t of T) {
          for (let k = 0; k < 3; k++) if (!remap.has(t[k])) { remap.set(t[k], base + remap.size); outP.push(...PP[t[k]]); }
          const w = dot(PP[t[0]], cross(PP[t[1]], PP[t[2]])) / 6;   // the tetrahedron to the origin: its centre is the mean of the four corners
          cx += w * (PP[t[0]][0] + PP[t[1]][0] + PP[t[2]][0]) / 4; cy += w * (PP[t[0]][1] + PP[t[1]][1] + PP[t[2]][1]) / 4; cz += w * (PP[t[0]][2] + PP[t[1]][2] + PP[t[2]][2]) / 4; cw += w;
        }
        for (const t of T) { outT.push([remap.get(t[0]), remap.get(t[1]), remap.get(t[2])]); piece.push(pieces); inside.push(t[3]); part.push(pi); }
        const c = cw ? [cx / cw, cy / cw, cz / cw] : S[i];
        for (let k = 0; k < remap.size; k++) centres.push(...c);
        pieces++;
      }
    }
    const out = Geometry.fromPositions(Float32Array.from(outP));
    out.setPolys(outT);
    out.prims.add('piece', 'i32', 1).data.set(Int32Array.from(piece));
    out.prims.add('inside', 'i32', 1).data.set(Int32Array.from(inside));
    out.prims.add('part', 'i32', 1).data.set(Int32Array.from(part));
    out.points.set('centre', 'f32', 3, Float32Array.from(centres));
    out.detail = { ...structuredClone(g.detail), fracture: { parts: nparts, pieces, emptyCells: empty, volume: volIn, piecesVolume: volOut } };
    return out;
  },
};

export default [fracture];
