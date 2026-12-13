// What an agent sees instead of a viewport: counts, bounds, attribute ranges, NaNs, mesh defects, fields and frames.
// Assertions are written against these names (see `daedala describe assert`).

function numeric(a, count) {
  const s = a.size, d = a.data;
  const min = new Array(s).fill(Infinity), max = new Array(s).fill(-Infinity), sum = new Array(s).fill(0);
  let nan = 0, maxLen = 0;
  for (let i = 0; i < count; i++) {
    let l2 = 0, bad = false;
    for (let c = 0; c < s; c++) {
      const v = d[i * s + c];
      if (!Number.isFinite(v)) { bad = true; continue; }
      if (v < min[c]) min[c] = v;
      if (v > max[c]) max[c] = v;
      sum[c] += v; l2 += v * v;
    }
    if (bad) nan++;
    else if (l2 > maxLen) maxLen = l2;
  }
  const good = count - nan, r = x => (Number.isFinite(x) ? +x.toPrecision(7) : null);
  const one = arr => (s === 1 ? r(arr[0]) : arr.map(r));
  const o = { type: a.type, size: s, min: one(min), max: one(max), mean: one(sum.map(v => (good ? v / good : NaN))), nan };
  if (s > 1) o.maxLength = r(Math.sqrt(maxLen));
  return o;
}

function tableStats(t) {
  const o = {};
  for (const a of t.map.values()) o[a.name] = a.type === 'str' ? { type: 'str', size: a.size, unique: new Set(a.data).size } : numeric(a, t.count);
  return o;
}

function meshStats(g) {
  let open = 0, nonManifold = 0, degenerate = 0, polygons = 0, polylines = 0;
  const edges = new Map(), n = g.pointCount;
  for (let p = 0; p < g.primCount; p++) {
    const a = g.primStart[p], b = g.primStart[p + 1];
    if (!g.primClosed[p]) { polylines++; continue; }
    polygons++;
    if (b - a < 3) { degenerate++; continue; }
    for (let v = a; v < b; v++) {
      const i = g.vertPoint[v], j = g.vertPoint[v + 1 < b ? v + 1 : a];
      if (i === j) { degenerate++; continue; }
      const k = i < j ? i * n + j : j * n + i;
      edges.set(k, (edges.get(k) || 0) + 1);
    }
  }
  for (const c of edges.values()) { if (c === 1) open++; else if (c > 2) nonManifold++; }
  return { polygons, polylines, edges: edges.size, openEdges: open, nonManifoldEdges: nonManifold, degenerate };
}

export function stats(g) {
  const o = { points: g.pointCount, prims: g.primCount, verts: g.vertCount };
  if (g.pointCount && g.points.has('P')) {
    const P = g.points.data('P'), mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < g.pointCount; i++) for (let c = 0; c < 3; c++) { const v = P[i * 3 + c]; if (v < mn[c]) mn[c] = v; if (v > mx[c]) mx[c] = v; }
    const r = x => +x.toPrecision(7);
    o.bbox = { min: mn.map(r), max: mx.map(r), size: mx.map((v, c) => r(v - mn[c])), center: mx.map((v, c) => r((v + mn[c]) / 2)) };
  } else o.bbox = null;
  o.point = tableStats(g.points);
  o.vertex = tableStats(g.verts);
  o.prim = tableStats(g.prims);
  o.detail = g.detail;
  o.mesh = meshStats(g);
  o.fields = {};
  for (const [name, f] of g.fields) {
    const layers = {};
    for (const [ln, d] of f.layers) layers[ln] = numeric({ type: 'f32', size: 1, data: d }, d.length);
    o.fields[name] = { kind: f.kind, dims: f.dims, origin: f.origin, dx: f.dx, layers };
  }
  o.frames = g.frames ? { count: g.frames.times.length, fps: g.frames.fps, duration: g.frames.times.length ? +g.frames.times[g.frames.times.length - 1].toPrecision(6) : 0, attribs: [...g.frames.attribs.keys()] } : null;
  return o;
}
