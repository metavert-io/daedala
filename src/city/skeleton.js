// The straight skeleton of a simple polygon (Aichholzer et al. 1995), by the wavefront events of Felkel & Obdrzalek (1998):
// every edge moves inward at unit speed; where two neighbours' bisectors meet an edge collapses (an edge event), where a
// reflex vertex runs into an edge the wavefront splits (a split event). The arcs the vertices trace are the skeleton; the
// time at which a skeleton node forms is its distance from the edges that made it, so the skeleton is also a hip roof
// (height = time * pitch) and its contours at time d are the polygon inset by d.
// The event loop follows Bottfy's polyskel (MIT); faces come from the planar network of the polygon and its arcs.
// Browser-safe.
import { Network } from './network.js';
import { signedArea, dedupe, simplifyPolygon, area as polyArea, centroid, polygonTally } from './geom2.js';

const EPS = 1e-5;
// What a skeleton costs, counted as it goes against the polygon work counter (geom2.js polygonTally; none for a page), in
// pairs of vertices: the arcs' network checks each of its segments against the others (S^2, S the polygon's edges and the
// arcs); in the event loop, where a pair costs some sixteen of those (edge: the vectors made for each), a reflex vertex's
// next event looks at every edge (n), a split looks through the live vertices (at most 2n), starts their lists again and
// finds two next events, and each event costs a little besides; and each polygon a fixed amount (its network, faces, lists)
const SKELETON_PAIRS = Object.freeze({ polygon: 2048, edge: 16, event: 16, split: 3 });
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]], add = (a, b) => [a[0] + b[0], a[1] + b[1]], mul = (a, s) => [a[0] * s, a[1] * s];
const len = a => Math.hypot(a[0], a[1]), nrm = a => { const l = len(a); return l > 0 ? [a[0] / l, a[1] / l] : [0, 0]; };
const cross = (a, b) => a[0] * b[1] - b[0] * a[1];

// lines and rays: { p, d }. Returns [point, t along A, u along B] or null when parallel.
function meet(A, B) {
  const den = B.d[1] * A.d[0] - B.d[0] * A.d[1];
  if (Math.abs(den) < 1e-14) return null;
  const dy = A.p[1] - B.p[1], dx = A.p[0] - B.p[0];
  const ua = (B.d[0] * dy - B.d[1] * dx) / den, ub = (A.d[0] * dy - A.d[1] * dx) / den;
  return [[A.p[0] + ua * A.d[0], A.p[1] + ua * A.d[1]], ua, ub];
}
const rayRay = (A, B) => { const m = meet(A, B); return m && m[1] >= 0 && m[2] >= 0 ? m[0] : null; };
const lineRay = (L, R) => { const m = meet(L, R); return m && m[2] >= 0 ? m[0] : null; };
const lineLine = (A, B) => { const m = meet(A, B); return m ? m[0] : null; };
const distLine = (p, e) => Math.abs(cross(e.dir, sub(p, e.p)));
const near = (a, b) => Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;

class Edge { constructor(p, q, i) { this.p = p; this.q = q; this.v = sub(q, p); this.dir = nrm(this.v); this.i = i; this.bisL = null; this.bisR = null; } }

class Vertex {
  // edgeLeft ends here, edgeRight starts here; dirs (optional) decide reflexness for vertices made by events
  constructor(point, edgeLeft, edgeRight, dirs = null) {
    this.point = point; this.edgeLeft = edgeLeft; this.edgeRight = edgeRight; this.prev = this.next = null; this.lav = null; this.valid = true;
    const c0 = mul(edgeLeft.dir, -1), c1 = edgeRight.dir, dv = dirs ?? [c0, c1];
    this.reflex = cross(dv[0], dv[1]) < 0;
    let d = add(c0, c1);
    if (len(d) < 1e-12) d = [c1[1], -c1[0]];   // a straight vertex: along the edge's inward normal
    this.bisector = { p: point, d: this.reflex ? mul(d, -1) : d };
  }
  nextEvent(edges) {
    const events = [];
    if (this.reflex) {
      for (const edge of edges) {
        if (edge === this.edgeLeft || edge === this.edgeRight) continue;
        const ld = Math.abs(this.edgeLeft.dir[0] * edge.dir[0] + this.edgeLeft.dir[1] * edge.dir[1]);
        const rd = Math.abs(this.edgeRight.dir[0] * edge.dir[0] + this.edgeRight.dir[1] * edge.dir[1]);
        const self = ld < rd ? this.edgeLeft : this.edgeRight;
        const i = lineLine({ p: self.p, d: self.v }, { p: edge.p, d: edge.v });
        if (!i || near(i, this.point)) continue;
        const linvec = nrm(sub(this.point, i));
        let edvec = edge.dir; if (linvec[0] * edvec[0] + linvec[1] * edvec[1] < 0) edvec = mul(edvec, -1);
        const bisecvec = add(edvec, linvec); if (len(bisecvec) < 1e-12) continue;
        const b = lineRay({ p: i, d: bisecvec }, this.bisector); if (!b) continue;
        const xl = cross(nrm(edge.bisL.d), nrm(sub(b, edge.bisL.p))) > -EPS;
        const xr = cross(nrm(edge.bisR.d), nrm(sub(b, edge.bisR.p))) < EPS;
        const xe = cross(edge.dir, nrm(sub(b, edge.p))) < EPS;
        if (!(xl && xr && xe)) continue;
        events.push({ kind: 'split', distance: distLine(b, edge), point: b, vertex: this, opposite: edge });
      }
    }
    const ip = rayRay(this.bisector, this.prev.bisector), inx = rayRay(this.bisector, this.next.bisector);
    if (ip) events.push({ kind: 'edge', distance: distLine(ip, this.edgeLeft), point: ip, a: this.prev, b: this });
    if (inx) events.push({ kind: 'edge', distance: distLine(inx, this.edgeRight), point: inx, a: this, b: this.next });
    if (!events.length) return null;
    let best = null, bd = Infinity;
    for (const e of events) { const d = len(sub(this.point, e.point)); if (d < bd) { bd = d; best = e; } }
    return best;
  }
}

class Lav {
  constructor() { this.head = null; this.len = 0; }
  // (a list a degenerate polygon has broken may not come back to its head: walked a million steps at most, each 1,024
  // counted as the event loop's pairs are, beyond what an event counts for its lists)
  *[Symbol.iterator]() { if (!this.head) return; let v = this.head, g = 0; do { yield v; v = v.next; if ((g & 1023) === 1023) polygonTally?.add(SKELETON_PAIRS.edge * 1024); } while (v !== this.head && g++ < 1e6); }
  static fromChain(head) { const l = new Lav(); l.head = head; for (const v of l) { l.len++; v.lav = l; } return l; }
}

class Heap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(e) { if (!e) return; const a = this.a; a.push(e); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p].distance <= e.distance) break; a[i] = a[p]; i = p; } a[i] = e; }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) { let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i, mk = last.distance; if (l < a.length && a[l].distance < mk) { m = l; mk = a[l].distance; } if (r < a.length && a[r].distance < mk) m = r; if (m === i) break; a[i] = a[m]; i = m; } a[i] = last; }
    return top;
  }
}

// the event loop on a polygon in polyskel's orientation (clockwise in x, z): returns arcs [{ source, height, sinks }]
function skeletonArcs(poly) {
  const lav = new Lav(), n = poly.length, verts = [];
  for (let i = 0; i < n; i++) {
    const prev = poly[(i - 1 + n) % n], p = poly[i], next = poly[(i + 1) % n];
    verts.push(new Vertex(p, new Edge(prev, p, (i - 1 + n) % n), new Edge(p, next, i)));
  }
  for (let i = 0; i < n; i++) { verts[i].prev = verts[(i - 1 + n) % n]; verts[i].next = verts[(i + 1) % n]; verts[i].lav = lav; }
  lav.head = verts[0]; lav.len = n;
  // the original edges, each with the bisectors at its two ends (the edge from vertex i-1 to vertex i)
  const edges = verts.map(v => { const e = v.edgeLeft; e.bisL = v.prev.bisector; e.bisR = v.bisector; return e; });
  // vertices must refer to these edge objects (the vertex's own edgeRight is its next's edgeLeft)
  for (let i = 0; i < n; i++) { verts[i].edgeLeft = edges[i]; verts[i].edgeRight = edges[(i + 1) % n]; }
  const lavs = new Set([lav]), heap = new Heap(), out = [], tally = polygonTally;
  if (tally) { let reflex = 0; for (const v of verts) if (v.reflex) reflex++; tally.add(SKELETON_PAIRS.edge * (n + reflex * n)); }
  for (const v of verts) heap.push(v.nextEvent(edges));
  let guard = 0;
  while (heap.size && lavs.size && guard++ < 20000) {
    tally?.add(SKELETON_PAIRS.event);
    const ev = heap.pop();
    if (ev.kind === 'edge') {
      // (a vertex no list holds, left by a split that went wrong on a degenerate polygon: gone, as an invalid one is; the
      // skeleton then fails, as such a polygon's does)
      if (!ev.a.valid || !ev.b.valid || !ev.a.lav) continue;
      const L = ev.a.lav;
      if (ev.a.prev === ev.b.next) {
        // a peak: the last triangle closes
        lavs.delete(L); const sinks = [];
        tally?.add(SKELETON_PAIRS.edge * L.len);
        for (const v of [...L]) { sinks.push(v.point); v.valid = false; }
        out.push({ source: ev.point, height: ev.distance, sinks });
        continue;
      }
      const a = ev.a, b = ev.b;
      const nv = new Vertex(ev.point, a.edgeLeft, b.edgeRight, [nrm(b.bisector.d), nrm(a.bisector.d)]);
      nv.lav = L; if (L.head === a || L.head === b) L.head = nv;
      a.prev.next = nv; b.next.prev = nv; nv.prev = a.prev; nv.next = b.next; a.valid = b.valid = false; L.len--;
      out.push({ source: ev.point, height: ev.distance, sinks: [a.point, b.point] });
      tally?.add(SKELETON_PAIRS.edge * (nv.reflex ? n : 1));
      heap.push(nv.nextEvent(edges));
    } else {
      const v = ev.vertex; if (!v.valid) continue;
      const L = v.lav, I = ev.point, opp = ev.opposite;
      // (the live vertices looked through, their lists started again, and the next events of two new ones)
      tally?.add(SKELETON_PAIRS.edge * SKELETON_PAIRS.split * 2 * n);
      let x = null, y = null;
      search: for (const l of lavs) for (const w of l) {
        if (w.edgeLeft === opp) { x = w; y = w.prev; } else if (w.edgeRight === opp) { y = w; x = w.next; }
        if (x) {
          const dy = sub(I, y.point), dx = sub(I, x.point);
          const xl = len(dy) < 1e-12 || cross(nrm(y.bisector.d), nrm(dy)) >= -EPS;
          const xr = len(dx) < 1e-12 || cross(nrm(x.bisector.d), nrm(dx)) <= EPS;
          if (xl && xr) break search;
          x = y = null;
        }
      }
      if (!x) continue;   // a split that no longer happens
      const v1 = new Vertex(I, v.edgeLeft, opp), v2 = new Vertex(I, opp, v.edgeRight);
      v1.prev = v.prev; v1.next = x; v.prev.next = v1; x.prev = v1;
      v2.prev = y; v2.next = v.next; v.next.prev = v2; y.next = v2;
      lavs.delete(L);
      let fresh;
      if (L !== x.lav) { lavs.delete(x.lav); fresh = [Lav.fromChain(v1)]; } else fresh = [Lav.fromChain(v1), Lav.fromChain(v2)];
      const sinks = [v.point], starts = [];
      for (const l of fresh) {
        if (l.len > 2) { lavs.add(l); starts.push(l.head); }
        else { sinks.push(l.head.next.point); for (const w of [...l]) w.valid = false; }
      }
      v.valid = false;
      out.push({ source: I, height: ev.distance, sinks });
      for (const w of starts) heap.push(w.nextEvent(edges));
    }
  }
  return out;
}

// Straight skeleton of a simple polygon ([x, z] points, either orientation; holes are not taken).
// Returns { ok, poly (counter-clockwise, cleaned), nodes: [[x, z, h]], faces: [{ edge, nodes }] (one per polygon edge,
// counter-clockwise, edge = index of its polygon edge (from poly[edge] to poly[edge + 1])), arcs: [[i, j]] }.
// ok is false when the faces do not tile the polygon one per edge (a degenerate input): callers fall back (a flat roof).
export function straightSkeleton(input, { clean = 1e-3 } = {}) {
  let poly = dedupe(input, 1e-7);
  if (signedArea(poly) < 0) poly = poly.slice().reverse();
  if (clean > 0) poly = simplifyPolygon(poly, clean);
  const n = poly.length, fail = { ok: false, poly, nodes: poly.map(p => [p[0], p[1], 0]), faces: [], arcs: [] };
  if (n < 3) return fail;
  // the event loop wants clockwise in (x, z): mirror z, run, mirror back
  polygonTally?.add(SKELETON_PAIRS.polygon);
  const arcs = skeletonArcs(poly.map(p => [p[0], -p[1]]));
  // (the network of the polygon and its arcs, its hash's cell half the polygon's size: each segment is checked against
  // about every other as it goes in, and again for crossings)
  if (polygonTally) { let S = n; for (const a of arcs) S += a.sinks.length; polygonTally.add(S * S); }
  const size = Math.max(1, Math.sqrt(Math.abs(signedArea(poly))));
  const net = new Network({ snap: size * 1e-6, cell: size / 2 });
  const H = new Map();
  const nodeAt = (p, h) => { const id = net.node(p[0], p[1]); if (!H.has(id)) H.set(id, h); return id; };
  const ring = poly.map(p => nodeAt(p, 0));
  for (let i = 0; i < n; i++) net.addSegment(poly[i][0], poly[i][1], poly[(i + 1) % n][0], poly[(i + 1) % n][1], { arc: 0 });
  for (const a of arcs) {
    const s = [a.source[0], -a.source[1]]; nodeAt(s, a.height);
    for (const k of a.sinks) { const q = [k[0], -k[1]]; if (Math.hypot(q[0] - s[0], q[1] - s[1]) > net.snap) net.addSegment(s[0], s[1], q[0], q[1], { arc: 1 }); }
  }
  // heights for nodes the network made at crossings (there should be none): distance to the nearest polygon edge
  if (polygonTally) { let missing = 0; for (const id of net.nodes()) if (!H.has(id)) missing++; polygonTally.add(missing * n); }
  for (const id of net.nodes()) if (!H.has(id)) {
    let h = Infinity; for (let i = 0; i < n; i++) { const a = poly[i], b = poly[(i + 1) % n], d = nrm(sub(b, a)); h = Math.min(h, Math.abs(cross(d, sub([net.x[id], net.z[id]], a)))); }
    H.set(id, h);
  }
  const faces = net.faces().filter(f => f.area > 0);
  const ids = new Map(), nodes = [];
  const idOf = k => { if (!ids.has(k)) { ids.set(k, nodes.length); nodes.push([net.x[k], net.z[k], H.get(k)]); } return ids.get(k); };
  ring.forEach(idOf);
  const outFaces = [], ringPos = new Map(ring.map((r, i) => [r, i]));
  let tiled = 0;
  for (const f of faces) {
    // its polygon edge: consecutive ring nodes (i, i + 1) in the face's order
    let edge = -1;
    for (let k = 0; k < f.nodes.length; k++) {
      const u = f.nodes[k], v = f.nodes[(k + 1) % f.nodes.length];
      if (ringPos.has(u) && ringPos.has(v) && (ringPos.get(u) + 1) % n === ringPos.get(v)) { if (edge >= 0) { edge = -2; break; } edge = ringPos.get(u); }
    }
    if (edge < 0) continue;
    // start the face at its edge
    const k0 = f.nodes.indexOf(ring[edge]), list = [];
    for (let k = 0; k < f.nodes.length; k++) list.push(idOf(f.nodes[(k0 + k) % f.nodes.length]));
    outFaces.push({ edge, nodes: list }); tiled += f.area;
  }
  const arcList = []; for (const e of net.edges()) if (net.attr[e].arc) arcList.push([idOf(net.a[e]), idOf(net.b[e])]);
  const A = signedArea(poly);
  const ok = outFaces.length === n && new Set(outFaces.map(f => f.edge)).size === n && Math.abs(tiled - A) < 1e-6 * A + 1e-9 && net.crossings().length === 0;
  outFaces.sort((p, q) => p.edge - q.edge);
  return { ok, poly, nodes, faces: outFaces, arcs: arcList };
}

// Polygon inset by d: the skeleton's contour at height d. Returns [polygons] (counter-clockwise); [] if nothing is left.
// With an existing skeleton (from straightSkeleton) pass it as sk.
export function inset(polyIn, d, sk = null) {
  sk = sk ?? straightSkeleton(polyIn);
  if (!sk.ok) return insetFallback(sk.poly, d);
  let dd = d;
  for (const p of sk.nodes) if (Math.abs(p[2] - dd) < 1e-9) dd += 1e-7;
  const N = sk.nodes, cache = new Map(), segs = [];
  const cut = (i, j) => {
    const k = i < j ? `${i},${j}` : `${j},${i}`; let p = cache.get(k);
    if (!p) { const a = N[i < j ? i : j], b = N[i < j ? j : i], t = (dd - a[2]) / (b[2] - a[2]); p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, k]; cache.set(k, p); }
    return p;
  };
  for (const f of sk.faces) {
    const pts = [];
    for (let k = 0; k < f.nodes.length; k++) {
      const i = f.nodes[k], j = f.nodes[(k + 1) % f.nodes.length], hi = N[i][2] - dd, hj = N[j][2] - dd;
      if ((hi < 0 && hj > 0) || (hi > 0 && hj < 0)) pts.push(cut(i, j));
    }
    if (pts.length < 2) continue;
    // order along the face's edge direction (the inset runs the same way round as the polygon)
    const a = sk.poly[f.edge], b = sk.poly[(f.edge + 1) % sk.poly.length], dir = nrm(sub(b, a));
    pts.sort((p, q) => (p[0] - q[0]) * dir[0] + (p[1] - q[1]) * dir[1]);
    for (let k = 0; k + 1 < pts.length; k += 2) segs.push([pts[k], pts[k + 1]]);
  }
  // chain the segments end to start
  const byStart = new Map(); for (const s of segs) byStart.set(s[0][2], s);
  const used = new Set(), loops = [];
  for (const s of segs) {
    if (used.has(s)) continue;
    const loop = []; let cur = s, g = 0;
    while (cur && !used.has(cur) && g++ < segs.length + 2) { used.add(cur); loop.push([cur[0][0], cur[0][1]]); cur = byStart.get(cur[1][2]); }
    const l = dedupe(loop, 1e-9);
    if (l.length >= 3 && signedArea(l) > 1e-9) loops.push(l);
  }
  return loops;
}

// a plain mitred inset for when the skeleton fails: each edge moved in by d, neighbours met; dropped if it turns inside out
function insetFallback(poly, d) {
  const n = poly.length, lines = [];
  for (let i = 0; i < n; i++) { const a = poly[i], b = poly[(i + 1) % n], t = nrm(sub(b, a)), nn = [-t[1], t[0]]; lines.push({ p: add(a, mul(nn, d)), d: t }); }
  const out = [];
  for (let i = 0; i < n; i++) { const p = lineLine(lines[(i - 1 + n) % n], lines[i]); out.push(p ?? lines[i].p); }
  return signedArea(out) > 0 && signedArea(out) < signedArea(poly) ? [out] : [];
}

// A roof over a footprint from its skeleton: hip (every face sloping at pitch), gable (the short ends of a hip that are
// triangles stand up as walls: their apex moves out to the eave; gableIf(a, b) picks which edges, else the short ones),
// or flat. Returns { ok, tris: [[x, y, z] x 3 ...],
// gables: [[x, y, z] x 3] (vertical triangles), ridge (m above the eaves), kind }. y is height above the eaves.
export function roof(polyIn, { kind = 'hip', pitch = 35, sk = null, gableIf = null } = {}) {
  const t = Math.tan(pitch * Math.PI / 180);
  sk = sk ?? straightSkeleton(polyIn);
  const flat = () => ({ ok: kind === 'flat', kind: 'flat', tris: earClip(sk.poly).map(tr => tr.map(i => [sk.poly[i][0], 0, sk.poly[i][1]])), gables: [], ridge: 0 });
  if (kind === 'flat' || !sk.ok) return flat();
  const N = sk.nodes.map(p => p.slice()), gables = [];
  // (a gable end looks for the polygon's longest edge, and each face whether it is one)
  polygonTally?.add(sk.faces.length * sk.poly.length);
  if (kind === 'gable') {
    // a triangular face (its edge and one apex) whose apex is shared only with its two neighbours: move the apex onto the edge
    for (const f of sk.faces) {
      if (f.nodes.length !== 3) continue;
      const apex = f.nodes[2], a = sk.poly[f.edge], b = sk.poly[(f.edge + 1) % sk.poly.length];
      const L = len(sub(b, a));
      if (gableIf ? !gableIf(a, b) : L > 0.75 * longest(sk.poly)) continue;   // the edges asked for, or the short ends
      const d = nrm(sub(b, a)), q = sub([N[apex][0], N[apex][1]], a), s = q[0] * d[0] + q[1] * d[1];
      N[apex][0] = a[0] + d[0] * s; N[apex][1] = a[1] + d[1] * s;
      gables.push(f.edge);
    }
  }
  const tris = [], gtris = [];
  for (const f of sk.faces) {
    const pts = f.nodes.map(i => [N[i][0], N[i][1]]), hs = f.nodes.map(i => N[i][2] * t);
    if (gables.includes(f.edge)) { gtris.push(f.nodes.map((i, k) => [pts[k][0], hs[k], pts[k][1]])); continue; }
    for (const tr of earClip(pts)) tris.push(tr.map(k => [pts[k][0], hs[k], pts[k][1]]));
  }
  return { ok: true, kind, tris, gables: gtris, ridge: Math.max(...sk.nodes.map(p => p[2])) * t };
}
const longest = poly => { let m = 0; for (let i = 0; i < poly.length; i++) m = Math.max(m, len(sub(poly[(i + 1) % poly.length], poly[i]))); return m; };

// triangulation of a simple polygon by ear clipping: index triples (counter-clockwise like the input when it is)
export function earClip(pts) {
  const n = pts.length; if (n < 3) return [];
  const idx = [...Array(n).keys()], tris = [], ccwP = signedArea(pts) > 0, tally = polygonTally;
  const cr = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const inside = (p, a, b, c) => { const d1 = cr(a, b, p), d2 = cr(b, c, p), d3 = cr(c, a, p); return ccwP ? d1 >= -1e-12 && d2 >= -1e-12 && d3 >= -1e-12 : d1 <= 1e-12 && d2 <= 1e-12 && d3 <= 1e-12; };
  let guard = 0;
  // (counted as it goes: the corners looked at for an ear each time round, and every corner tested against each one)
  while (idx.length > 3 && guard++ < n * n) {
    tally?.add(idx.length);
    let clipped = false;
    for (let k = 0; k < idx.length; k++) {
      const i0 = idx[(k + idx.length - 1) % idx.length], i1 = idx[k], i2 = idx[(k + 1) % idx.length], c = cr(pts[i0], pts[i1], pts[i2]);
      if (ccwP ? c <= 1e-12 : c >= -1e-12) continue;
      tally?.add(idx.length);
      if (idx.some(j => j !== i0 && j !== i1 && j !== i2 && !near(pts[j], pts[i0]) && !near(pts[j], pts[i1]) && !near(pts[j], pts[i2]) && inside(pts[j], pts[i0], pts[i1], pts[i2]))) continue;
      tris.push([i0, i1, i2]); idx.splice(k, 1); clipped = true; break;
    }
    if (!clipped) { // degenerate (collinear runs): drop the flattest vertex
      let best = 0, bv = Infinity; for (let k = 0; k < idx.length; k++) { const c = Math.abs(cr(pts[idx[(k + idx.length - 1) % idx.length]], pts[idx[k]], pts[idx[(k + 1) % idx.length]])); if (c < bv) { bv = c; best = k; } }
      idx.splice(best, 1);
    }
  }
  if (idx.length === 3) tris.push(idx.slice());
  return tris;
}

export { polyArea, centroid };
