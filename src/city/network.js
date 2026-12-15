// The network: a planar graph on the ground (x, z) with attributes on its nodes and edges. Roads, rail, rivers and power
// lines are all networks. Inserting a segment keeps the graph planar: it snaps its ends to nodes (or onto edges) within
// `snap`, splits every edge it crosses at the crossing, and takes in any node it passes over. Faces are traced from the
// edges' angular order at each node (the face on the left of each half-edge), so blocks are the bounded faces.
// Browser-safe: plain arrays, no Node imports.
import { segIntersect, distToSegment, signedArea } from './geom2.js';

const key = (ix, iz) => (ix + 32768) * 65536 + (iz + 32768);

// What a network holds on the heap, in 4-byte words (geo/limits.js nodeMemory), for a caller that counts it as it grows: a
// node (its x, z, attributes, adjacency list, live flag and place in the hash) about 36, an edge about 30, 6 more a key of
// either's attributes, and 2 a cell of the hash a segment's box covers (its edges are listed in each)
const NETWORK_WORDS = Object.freeze({ node: 36, edge: 30, key: 6, cell: 2 });

export class Network {
  // snap: metres within which points are the same node (or land on an edge); cell: the spatial hash's cell (m); mem: an
  // account ({ reserve(words, what) }, a node's: geo/limits.js nodeMemory) that every node and edge is counted against
  // before it is made, for a caller that does not trust what it is given (none: nothing is counted)
  constructor({ snap = 0.5, cell = 40, mem = null } = {}) {
    this.snap = snap; this.cell = cell; this.mem = mem;
    this.x = []; this.z = []; this.nodeAttr = []; this.adj = []; this.nodeLive = [];
    this.a = []; this.b = []; this.attr = []; this.live = [];
    this.nodeGrid = new Map(); this.edgeGrid = new Map();
    this.liveNodes = 0; this.liveEdges = 0;
  }

  get nodeCount() { return this.liveNodes; }
  get edgeCount() { return this.liveEdges; }

  // ---------------------------------------------------------------- nodes
  _cellOf(v) { return Math.floor(v / this.cell); }
  nearestNode(x, z, r = this.snap) {
    let best = -1, bd = r;
    const i0 = this._cellOf(x - r), i1 = this._cellOf(x + r), j0 = this._cellOf(z - r), j1 = this._cellOf(z + r);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const list = this.nodeGrid.get(key(i, j)); if (!list) continue;
      for (const n of list) { if (!this.nodeLive[n]) continue; const d = Math.hypot(this.x[n] - x, this.z[n] - z); if (d <= bd) { bd = d; best = n; } }
    }
    return best;
  }
  nodesNear(x, z, r) {
    const out = [], i0 = this._cellOf(x - r), i1 = this._cellOf(x + r), j0 = this._cellOf(z - r), j1 = this._cellOf(z + r);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const list = this.nodeGrid.get(key(i, j)); if (!list) continue;
      for (const n of list) if (this.nodeLive[n] && Math.hypot(this.x[n] - x, this.z[n] - z) <= r) out.push(n);
    }
    return out;
  }
  _newNode(x, z, attr) {
    this.mem?.reserve(NETWORK_WORDS.node + (attr ? NETWORK_WORDS.key * Object.keys(attr).length : 0), "the network's nodes");
    const id = this.x.length;
    this.x.push(x); this.z.push(z); this.nodeAttr.push(attr ? { ...attr } : {}); this.adj.push([]); this.nodeLive.push(1); this.liveNodes++;
    const k = key(this._cellOf(x), this._cellOf(z));
    let l = this.nodeGrid.get(k); if (!l) this.nodeGrid.set(k, (l = [])); l.push(id);
    return id;
  }
  // a node at (x, z): an existing one within snap, else a point on an edge within snap (the edge is split), else a new one
  node(x, z, attr = null) {
    let n = this.nearestNode(x, z);
    if (n >= 0) { if (attr) Object.assign(this.nodeAttr[n], attr); return n; }
    const e = this.nearestEdge(x, z, this.snap);
    if (e.edge >= 0) { n = this.splitEdge(e.edge, e.x, e.z); if (attr) Object.assign(this.nodeAttr[n], attr); return n; }
    return this._newNode(x, z, attr);
  }
  degree(n) { return this.adj[n].length; }
  other(e, n) { return this.a[e] === n ? this.b[e] : this.a[e]; }
  edgeBetween(u, v) { for (const e of this.adj[u]) if (this.other(e, u) === v) return e; return -1; }

  // ---------------------------------------------------------------- edges
  _edgeCells(e) {
    const ax = this.x[this.a[e]], az = this.z[this.a[e]], bx = this.x[this.b[e]], bz = this.z[this.b[e]], out = [];
    const i0 = this._cellOf(Math.min(ax, bx)), i1 = this._cellOf(Math.max(ax, bx)), j0 = this._cellOf(Math.min(az, bz)), j1 = this._cellOf(Math.max(az, bz));
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) out.push(key(i, j));
    return out;
  }
  // how many cells of the hash a box covers
  _boxCells(x0, z0, x1, z1) { return (this._cellOf(Math.max(x0, x1)) - this._cellOf(Math.min(x0, x1)) + 1) * (this._cellOf(Math.max(z0, z1)) - this._cellOf(Math.min(z0, z1)) + 1); }
  _newEdge(u, v, attr) {
    this.mem?.reserve(NETWORK_WORDS.edge + (attr ? NETWORK_WORDS.key * Object.keys(attr).length : 0), "the network's edges");
    const id = this.a.length;
    this.a.push(u); this.b.push(v); this.attr.push(attr ? { ...attr } : {}); this.live.push(1); this.liveEdges++;
    this.adj[u].push(id); this.adj[v].push(id);
    for (const k of this._edgeCells(id)) { let l = this.edgeGrid.get(k); if (!l) this.edgeGrid.set(k, (l = [])); l.push(id); }
    return id;
  }
  removeEdge(e) {
    if (!this.live[e]) return;
    this.live[e] = 0; this.liveEdges--;
    for (const n of [this.a[e], this.b[e]]) { const l = this.adj[n], i = l.indexOf(e); if (i >= 0) l.splice(i, 1); }
    for (const k of this._edgeCells(e)) { const l = this.edgeGrid.get(k); if (l) { const i = l.indexOf(e); if (i >= 0) l.splice(i, 1); } }
  }
  removeNode(n) {
    if (!this.nodeLive[n]) return;
    for (const e of this.adj[n].slice()) this.removeEdge(e);
    this.nodeLive[n] = 0; this.liveNodes--;
    const l = this.nodeGrid.get(key(this._cellOf(this.x[n]), this._cellOf(this.z[n]))); if (l) { const i = l.indexOf(n); if (i >= 0) l.splice(i, 1); }
  }
  edgesNear(x0, z0, x1, z1) {
    const out = new Set(), i0 = this._cellOf(Math.min(x0, x1)), i1 = this._cellOf(Math.max(x0, x1)), j0 = this._cellOf(Math.min(z0, z1)), j1 = this._cellOf(Math.max(z0, z1));
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const l = this.edgeGrid.get(key(i, j)); if (l) for (const e of l) if (this.live[e]) out.add(e); }
    return out;
  }
  nearestEdge(x, z, r = this.snap) {
    let best = { edge: -1, d: r, x: 0, z: 0, t: 0 };
    for (const e of this.edgesNear(x - r, z - r, x + r, z + r)) {
      const q = distToSegment(x, z, [this.x[this.a[e]], this.z[this.a[e]]], [this.x[this.b[e]], this.z[this.b[e]]]);
      if (q.d <= best.d) best = { edge: e, d: q.d, x: q.x, z: q.z, t: q.t };
    }
    return best;
  }
  // split edge e at (x, z) (on or near it): returns the node there (an end if it is within snap of one)
  splitEdge(e, x, z) {
    const u = this.a[e], v = this.b[e];
    if (Math.hypot(this.x[u] - x, this.z[u] - z) <= this.snap) return u;
    if (Math.hypot(this.x[v] - x, this.z[v] - z) <= this.snap) return v;
    const near = this.nearestNode(x, z);
    const attr = this.attr[e];
    this.removeEdge(e);
    const n = near >= 0 ? near : this._newNode(x, z);
    if (n !== u && this.edgeBetween(u, n) < 0) this._newEdge(u, n, attr);
    if (n !== v && this.edgeBetween(n, v) < 0) this._newEdge(n, v, attr);
    return n;
  }

  // Insert the segment (x0, z0) - (x1, z1), keeping the graph planar. Returns the ids of the edges now covering it.
  // merge(old, new) decides the attributes where it runs along an existing edge (default: keep the old).
  addSegment(x0, z0, x1, z1, attr = {}, { merge = null } = {}) {
    if (Math.hypot(x1 - x0, z1 - z0) <= this.snap) { this.node(x0, z0); return []; }
    const na = this.node(x0, z0), nb = this.node(x1, z1);
    if (na === nb) return [];
    const A = [this.x[na], this.z[na]], B = [this.x[nb], this.z[nb]], L = Math.hypot(B[0] - A[0], B[1] - A[1]);
    const stops = [[0, na], [1, nb]];
    // crossings with edges not touching either end
    const pad = this.snap;
    // (the cells of the hash round it, scanned for what it crosses and passes over, and where its edges are listed: counted
    // first, for a caller that gave an account; a long diagonal segment covers a great many)
    if (this.mem) {
      const r = L / 2 + this.snap, cx = (A[0] + B[0]) / 2, cz = (A[1] + B[1]) / 2;
      this.mem.reserve(NETWORK_WORDS.cell * (this._boxCells(Math.min(A[0], B[0]) - pad, Math.min(A[1], B[1]) - pad, Math.max(A[0], B[0]) + pad, Math.max(A[1], B[1]) + pad) + this._boxCells(cx - r, cz - r, cx + r, cz + r)), "the cells of the network's hash its segments cover");
    }
    for (const e of this.edgesNear(Math.min(A[0], B[0]) - pad, Math.min(A[1], B[1]) - pad, Math.max(A[0], B[0]) + pad, Math.max(A[1], B[1]) + pad)) {
      if (!this.live[e]) continue;
      const u = this.a[e], v = this.b[e];
      if (u === na || u === nb || v === na || v === nb) continue;
      const C = [this.x[u], this.z[u]], D = [this.x[v], this.z[v]], r = segIntersect(A, B, C, D);
      if (!r) continue;
      if (r.t * L <= this.snap || (1 - r.t) * L <= this.snap) continue;   // at an end: the end's node handles it
      const n = this.splitEdge(e, r.x, r.z);
      stops.push([r.t, n]);
    }
    // nodes it passes over (within snap of the segment)
    for (const n of this.nodesNear((A[0] + B[0]) / 2, (A[1] + B[1]) / 2, L / 2 + this.snap)) {
      if (n === na || n === nb) continue;
      const q = distToSegment(this.x[n], this.z[n], A, B);
      if (q.d <= this.snap && q.t > 0 && q.t < 1) stops.push([q.t, n]);
    }
    stops.sort((p, q) => p[0] - q[0]);
    const out = [];
    for (let k = 0; k + 1 < stops.length; k++) {
      const u = stops[k][1], v = stops[k + 1][1];
      if (u === v) continue;
      const old = this.edgeBetween(u, v);
      if (old >= 0) { if (merge) this.attr[old] = merge(this.attr[old], attr); out.push(old); continue; }
      // a crossing found after a split may still lie on this piece: insert the piece recursively when it crosses anything
      const P = [this.x[u], this.z[u]], Q = [this.x[v], this.z[v]];
      let crossed = false;
      for (const e of this.edgesNear(Math.min(P[0], Q[0]), Math.min(P[1], Q[1]), Math.max(P[0], Q[0]), Math.max(P[1], Q[1]))) {
        const s = this.a[e], t = this.b[e]; if (s === u || s === v || t === u || t === v) continue;
        const r = segIntersect(P, Q, [this.x[s], this.z[s]], [this.x[t], this.z[t]]);
        if (r && r.t > 1e-9 && r.t < 1 - 1e-9 && r.u > 1e-9 && r.u < 1 - 1e-9) { crossed = true; break; }
      }
      if (crossed && Math.hypot(Q[0] - P[0], Q[1] - P[1]) < L * 0.999) { out.push(...this.addSegment(P[0], P[1], Q[0], Q[1], attr, { merge })); continue; }
      out.push(this._newEdge(u, v, attr));
    }
    return out;
  }

  addPolyline(pts, attr = {}, opts = {}) {
    const out = [];
    for (let i = 0; i + 1 < pts.length; i++) out.push(...this.addSegment(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], attr, opts));
    return out;
  }

  // ---------------------------------------------------------------- whole-graph queries
  edges() { const out = []; for (let e = 0; e < this.a.length; e++) if (this.live[e]) out.push(e); return out; }
  nodes() { const out = []; for (let n = 0; n < this.x.length; n++) if (this.nodeLive[n] && this.adj[n].length) out.push(n); return out; }
  length(e) { return Math.hypot(this.x[this.b[e]] - this.x[this.a[e]], this.z[this.b[e]] - this.z[this.a[e]]); }

  // connected components of the nodes that have edges: an array (per node id) of component ids, -1 for none; and the count
  components() {
    const comp = new Int32Array(this.x.length).fill(-1); let c = 0;
    for (const s of this.nodes()) {
      if (comp[s] >= 0) continue;
      const stack = [s]; comp[s] = c;
      while (stack.length) { const u = stack.pop(); for (const e of this.adj[u]) { const v = this.other(e, u); if (comp[v] < 0) { comp[v] = c; stack.push(v); } } }
      c++;
    }
    return { comp, count: c };
  }

  // Faces: every cycle of half-edges with the face on its left. Bounded faces come out counter-clockwise (area > 0), each
  // component's outside clockwise (area < 0). A dead end shows up in its face's cycle twice (there and back).
  // Returns [{ nodes, edges, area }]. On a planar graph V - E + (cycles) = 2 * components (Euler, per component).
  faces() {
    const order = new Map();   // node -> its edges sorted by angle (counter-clockwise)
    const angle = (n, e) => { const m = this.other(e, n); return Math.atan2(this.z[m] - this.z[n], this.x[m] - this.x[n]); };
    for (const n of this.nodes()) order.set(n, this.adj[n].slice().sort((p, q) => angle(n, p) - angle(n, q)));
    const used = new Set(), faces = [];
    const hkey = (e, from) => e * 2 + (this.a[e] === from ? 0 : 1);
    for (const e0 of this.edges()) for (const from0 of [this.a[e0], this.b[e0]]) {
      if (used.has(hkey(e0, from0))) continue;
      const nodes = [], edges = [];
      let e = e0, from = from0, guard = 0;
      while (!used.has(hkey(e, from)) && guard++ < 4 * this.a.length + 8) {
        used.add(hkey(e, from)); nodes.push(from); edges.push(e);
        const to = this.other(e, from), list = order.get(to), i = list.indexOf(e);
        e = list[(i - 1 + list.length) % list.length]; from = to;
      }
      const poly = nodes.map(n => [this.x[n], this.z[n]]);
      faces.push({ nodes, edges, area: signedArea(poly) });
    }
    return faces;
  }

  // bounded faces as polygons with their dead ends taken out (blocks): [{ poly, nodes, edges, area }]
  blocks({ minArea = 0 } = {}) {
    const out = [];
    for (const f of this.faces()) {
      if (f.area <= minArea) continue;
      // strip there-and-back spikes: a half-edge followed by the same edge back cancels (a stack, then the wrap-around)
      const st = [];
      for (let i = 0; i < f.nodes.length; i++) {
        const e = f.edges[i];
        if (st.length && st[st.length - 1][1] === e) st.pop(); else st.push([f.nodes[i], e]);
      }
      while (st.length > 1 && st[0][1] === st[st.length - 1][1]) { st.shift(); st.pop(); }
      const nodes = st.map(h => h[0]), edges = st.map(h => h[1]);
      if (nodes.length < 3) continue;
      const poly = nodes.map(n => [this.x[n], this.z[n]]), A = signedArea(poly);
      if (A <= minArea) continue;
      out.push({ poly, nodes, edges, area: A });
    }
    return out;
  }

  // edges that properly cross (should be none): for checks. O(E * local edges).
  crossings() {
    const out = [];
    for (const e of this.edges()) {
      const u = this.a[e], v = this.b[e], P = [this.x[u], this.z[u]], Q = [this.x[v], this.z[v]];
      for (const f of this.edgesNear(Math.min(P[0], Q[0]), Math.min(P[1], Q[1]), Math.max(P[0], Q[0]), Math.max(P[1], Q[1]))) {
        if (f <= e) continue;
        const s = this.a[f], t = this.b[f]; if (s === u || s === v || t === u || t === v) continue;
        const r = segIntersect(P, Q, [this.x[s], this.z[s]], [this.x[t], this.z[t]]);
        if (r && r.t > 1e-7 && r.t < 1 - 1e-7 && r.u > 1e-7 && r.u < 1 - 1e-7) out.push([e, f]);
      }
    }
    return out;
  }

  // chains of edges between junctions or ends (nodes of degree != 2) with the same attributes: polylines for drawing.
  // Returns [{ nodes, edges, pts, attr, closed }].
  chains(same = (p, q) => p.kind === q.kind && p.width === q.width) {
    const seen = new Uint8Array(this.a.length), out = [];
    const walk = (n, e) => {
      const nodes = [n], edges = [];
      let cur = n, ed = e;
      for (;;) {
        seen[ed] = 1; edges.push(ed); const nx = this.other(ed, cur); nodes.push(nx); cur = nx;
        if (cur === n) return { nodes, edges, closed: true };
        if (this.adj[cur].length !== 2) break;
        const next = this.adj[cur][0] === ed ? this.adj[cur][1] : this.adj[cur][0];
        if (seen[next] || !same(this.attr[ed], this.attr[next])) break;
        ed = next;
      }
      return { nodes, edges, closed: false };
    };
    const isStop = n => this.adj[n].length !== 2 || !same(this.attr[this.adj[n][0]], this.attr[this.adj[n][1]]);
    for (const n of this.nodes()) if (isStop(n)) for (const e of this.adj[n]) if (!seen[e]) {
      // start from the end that is a stop, walking away from it
      out.push(walk(n, e));
    }
    for (const e of this.edges()) if (!seen[e]) out.push(walk(this.a[e], e));   // loops with no stops
    for (const c of out) { c.pts = c.nodes.map(n => [this.x[n], this.z[n]]); c.attr = this.attr[c.edges[0]]; }
    return out;
  }

  // ---------------------------------------------------------------- copy and serialise
  clone() {
    const n = new Network({ snap: this.snap, cell: this.cell });
    for (const k of ['x', 'z', 'nodeLive', 'a', 'b', 'live']) n[k] = this[k].slice();
    n.nodeAttr = this.nodeAttr.map(a => ({ ...a })); n.attr = this.attr.map(a => ({ ...a })); n.adj = this.adj.map(l => l.slice());
    n.nodeGrid = new Map([...this.nodeGrid].map(([k, l]) => [k, l.slice()])); n.edgeGrid = new Map([...this.edgeGrid].map(([k, l]) => [k, l.slice()]));
    n.liveNodes = this.liveNodes; n.liveEdges = this.liveEdges;
    return n;
  }
  // compact form: { nodes: [x, z, ...], edges: [a, b, ...], attr: [{...}], nodeAttr: [{...}] } (only live, renumbered)
  toJSON() {
    const ids = new Map(), nodes = [], nodeAttr = [], edges = [], attr = [];
    for (let i = 0; i < this.x.length; i++) if (this.nodeLive[i]) { ids.set(i, ids.size); nodes.push(this.x[i], this.z[i]); nodeAttr.push(this.nodeAttr[i]); }
    for (const e of this.edges()) { edges.push(ids.get(this.a[e]), ids.get(this.b[e])); attr.push(this.attr[e]); }
    return { snap: this.snap, cell: this.cell, nodes, nodeAttr, edges, attr };
  }
  static fromJSON(o) {
    const n = new Network({ snap: o.snap, cell: o.cell });
    for (let i = 0; i < o.nodes.length / 2; i++) n._newNode(o.nodes[i * 2], o.nodes[i * 2 + 1], o.nodeAttr?.[i]);
    for (let e = 0; e < o.edges.length / 2; e++) n._newEdge(o.edges[e * 2], o.edges[e * 2 + 1], o.attr?.[e]);
    return n;
  }
}

// Shortest paths over a network (Dijkstra), edge cost = length * (weight(attr) or 1). Returns { dist, prev (edge) }.
export function networkDijkstra(net, sources, weight = null) {
  const N = net.x.length, dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1);
  const heap = new MinHeap();
  for (const s of [].concat(sources)) { dist[s] = 0; heap.push(0, s); }
  while (heap.size) {
    const [d, u] = heap.pop(); if (d > dist[u]) continue;
    for (const e of net.adj[u]) {
      const v = net.other(e, u), w = net.length(e) * (weight ? weight(net.attr[e], e) : 1), nd = d + w;
      if (nd < dist[v]) { dist[v] = nd; prev[v] = e; heap.push(nd, v); }
    }
  }
  return { dist, prev };
}

export class MinHeap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, val) {
    const k = this.k, v = this.v; let i = k.length; k.push(key); v.push(val);
    while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; }
    k[i] = key; v[i] = val;
  }
  pop() {
    const k = this.k, v = this.v, tk = k[0], tv = v[0], lk = k.pop(), lv = v.pop(), n = k.length;
    if (n) {
      let i = 0;
      for (;;) { const l = 2 * i + 1, r = l + 1; let m = i, mk = lk; if (l < n && k[l] < mk) { m = l; mk = k[l]; } if (r < n && k[r] < mk) m = r; if (m === i) break; k[i] = k[m]; v[i] = v[m]; i = m; }
      k[i] = lk; v[i] = lv;
    }
    return [tk, tv];
  }
}
