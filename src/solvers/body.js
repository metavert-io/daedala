// Bodies for skinned animals, from shapes hung on their bones. Browser-safe plain JavaScript.
//
// An animal's body is described the way a sculptor blocks one in: round cones (capsules whose radius changes along them)
// and ellipsoids, each belonging to a bone, blended into one smooth skin (an exponential smooth union, so the neck runs into
// the chest and the haunch into the leg without a crease). The skin is found as the zero surface of that blend on a grid
// (surface nets: a vertex in every cell the surface passes through, at the mean of where it crosses the cell's edges, and a
// quad across every grid edge it crosses), so it is closed and evenly meshed at the cell's size. Normals are the field's
// gradient. Each vertex is weighted to the bones whose shapes are nearest it (softly, over `skinBlend` metres), at most four,
// summing to one: joints bend smoothly, and the skinning follows where each shape is.
//
// buildBody({ parts: [{ bone: index, kind: 'cone' | 'ellipsoid', a, b, r0, r1 (cone: ends and radii) | c, radii, axes
//   (ellipsoid: centre, radii [x, y, z], optional 3 orthonormal axes), tag (any number: what part this is, e.g. a hoof) }],
//   cell: metres (default 0.012), blend: metres (default 0.02), skinBlend: metres (default 0.035),
//   cuts: [shapes as parts, without bone] (optional: carved out of the skin after the blend, sharply: a mouth's slit, an
//   eye's socket, nostrils; the walls they leave are part of the skin, each vertex on one tagged with the cut's own `tag`
//   or else `cutTag`, if either is given; a cut's `soft` (metres) rounds the edge it leaves over about that width, as a
//   lip's edge is round, instead of a sharp one the grid would show as steps) })
// -> { positions, normals (Float32Array xyz), indices (Uint32Array), skinIndex (Uint16Array x4), skinWeight (Float32Array
//      x4), tag (Float32Array: the tag of the part nearest each vertex), count, field(x, y, z), parts }
// sdRoundCone, sdEllipsoid: the shapes' signed distances (exact for the cone, a close bound for the ellipsoid).

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// a cone with rounded ends from a (radius r0) to b (radius r1) (Inigo Quilez's round cone)
export function sdRoundCone(p, a, b, r0, r1) {
  const ba = sub(b, a), l2 = dot(ba, ba), rr = r0 - r1, a2 = l2 - rr * rr, il2 = 1 / Math.max(l2, 1e-12);
  const pa = sub(p, a), y = dot(pa, ba), z = y - l2;
  const xv = [pa[0] * l2 - ba[0] * y, pa[1] * l2 - ba[1] * y, pa[2] * l2 - ba[2] * y], x2 = dot(xv, xv), y2 = y * y * l2, z2 = z * z * l2;
  const k = Math.sign(rr) * rr * rr * x2;
  if (Math.sign(z) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - r1;
  if (Math.sign(y) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - r0;
  return (Math.sqrt(x2 * a2 * il2) + y * rr) * il2 - r0;
}
// an ellipsoid at c with radii r along the axes (Inigo Quilez's bound: exact on the surface, close near it)
export function sdEllipsoid(p, c, r, axes = null) {
  let q = sub(p, c);
  if (axes) q = [dot(q, axes[0]), dot(q, axes[1]), dot(q, axes[2])];
  const k0 = Math.hypot(q[0] / r[0], q[1] / r[1], q[2] / r[2]), k1 = Math.hypot(q[0] / (r[0] * r[0]), q[1] / (r[1] * r[1]), q[2] / (r[2] * r[2]));
  return k1 > 1e-12 ? k0 * (k0 - 1) / k1 : -Math.min(r[0], r[1], r[2]);
}
const partDist = (pt, p) => (p.kind === 'ellipsoid' ? sdEllipsoid(pt, p.c, p.radii, p.axes) : sdRoundCone(pt, p.a, p.b, p.r0, p.r1));
function partBox(p) {
  if (p.kind === 'ellipsoid') { const R = Math.max(...p.radii); return [p.c.map(v => v - R), p.c.map(v => v + R)]; }
  const R = Math.max(p.r0, p.r1); return [[0, 1, 2].map(i => Math.min(p.a[i], p.b[i]) - R), [0, 1, 2].map(i => Math.max(p.a[i], p.b[i]) + R)];
}

export function buildBody({ parts, cell = 0.012, blend = 0.02, skinBlend = 0.035, cuts = [], cutTag = null }) {
  if (!parts?.length) throw new Error('buildBody: no parts');
  const K = blend, margin = 6 * K + cell * 2;
  // what the cuts carve: the blend's value raised to minus the nearest cut's distance where that is higher (by a smooth
  // maximum over the cut's `soft` width, if it has one)
  const smax = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.max(a, b) + h * h * k * 0.25; };
  const carve = (x, y, z, f) => {
    if (!cuts.length) return f;
    const p = [x, y, z]; let g = f;
    for (const k of cuts) { const c = -partDist(p, k); g = k.soft > 0 ? smax(g, c, k.soft) : Math.max(g, c); }
    return g;
  };
  const cutAt = (x, y, z) => { let c = Infinity; for (const k of cuts) c = Math.min(c, partDist([x, y, z], k)); return c; };
  // the grid round everything
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const boxes = parts.map(p => { const b = partBox(p); for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], b[0][i] - margin); hi[i] = Math.max(hi[i], b[1][i] + margin); } return b; });
  const n = [0, 1, 2].map(i => Math.ceil((hi[i] - lo[i]) / cell) + 1), [nx, ny, nz] = n, N = nx * ny * nz;
  // the blend: the sum of exp(-d / K) over the parts near each grid point, then -K ln(sum)
  const S = new Float32Array(N);
  const pt = [0, 0, 0];
  parts.forEach((p, pi) => {
    const b = boxes[pi], i0 = Math.max(0, Math.floor((b[0][0] - margin - lo[0]) / cell)), i1 = Math.min(nx - 1, Math.ceil((b[1][0] + margin - lo[0]) / cell));
    const j0 = Math.max(0, Math.floor((b[0][1] - margin - lo[1]) / cell)), j1 = Math.min(ny - 1, Math.ceil((b[1][1] + margin - lo[1]) / cell));
    const k0 = Math.max(0, Math.floor((b[0][2] - margin - lo[2]) / cell)), k1 = Math.min(nz - 1, Math.ceil((b[1][2] + margin - lo[2]) / cell));
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      pt[0] = lo[0] + i * cell; pt[1] = lo[1] + j * cell; pt[2] = lo[2] + k * cell;
      const d = partDist(pt, p); if (d > margin) continue;
      S[(k * ny + j) * nx + i] += Math.exp(-d / K);
    }
  });
  const F = new Float32Array(N); for (let c = 0; c < N; c++) F[c] = S[c] > 0 ? -K * Math.log(S[c]) : margin * 4;
  if (cuts.length) for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const c = (k * ny + j) * nx + i; if (F[c] < cell * 2) F[c] = carve(lo[0] + i * cell, lo[1] + j * cell, lo[2] + k * cell, F[c]); }
  const blendAt = (x, y, z) => { let s = 0; for (const p of parts) { const d = partDist([x, y, z], p); if (d < margin) s += Math.exp(-d / K); } return s > 0 ? -K * Math.log(s) : margin * 4; };
  const field = (x, y, z) => carve(x, y, z, blendAt(x, y, z));
  const at = (i, j, k) => F[(k * ny + j) * nx + i];

  // ---- surface nets: a vertex per cell the surface crosses
  const cellVert = new Int32Array((nx - 1) * (ny - 1) * (nz - 1)).fill(-1), P = [];
  const corners = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  const edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const v = new Float32Array(8);
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    let inside = 0;
    for (let c = 0; c < 8; c++) { v[c] = at(i + corners[c][0], j + corners[c][1], k + corners[c][2]); if (v[c] < 0) inside++; }
    if (inside === 0 || inside === 8) continue;
    let sx = 0, sy = 0, sz = 0, m = 0;
    for (const [a, b] of edges) {
      if ((v[a] < 0) === (v[b] < 0)) continue;
      const t = v[a] / (v[a] - v[b]), A = corners[a], B = corners[b];
      sx += A[0] + (B[0] - A[0]) * t; sy += A[1] + (B[1] - A[1]) * t; sz += A[2] + (B[2] - A[2]) * t; m++;
    }
    cellVert[(k * (ny - 1) + j) * (nx - 1) + i] = P.length / 3;
    P.push(lo[0] + (i + sx / m) * cell, lo[1] + (j + sy / m) * cell, lo[2] + (k + sz / m) * cell);
  }
  // ---- a quad across every grid edge the surface crosses, wound so it faces out (toward positive values)
  const I = [], cv = (i, j, k) => (i < 0 || j < 0 || k < 0 || i >= nx - 1 || j >= ny - 1 || k >= nz - 1 ? -1 : cellVert[(k * (ny - 1) + j) * (nx - 1) + i]);
  const quad = (a, b, c, d, flip) => { if (a < 0 || b < 0 || c < 0 || d < 0) return; if (flip) I.push(a, c, b, a, d, c); else I.push(a, b, c, a, c, d); };
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const f0 = at(i, j, k), in0 = f0 < 0;
    if (i + 1 < nx && in0 !== (at(i + 1, j, k) < 0)) quad(cv(i, j - 1, k - 1), cv(i, j, k - 1), cv(i, j, k), cv(i, j - 1, k), !in0);
    if (j + 1 < ny && in0 !== (at(i, j + 1, k) < 0)) quad(cv(i - 1, j, k - 1), cv(i - 1, j, k), cv(i, j, k), cv(i, j, k - 1), !in0);
    if (k + 1 < nz && in0 !== (at(i, j, k + 1) < 0)) quad(cv(i - 1, j - 1, k), cv(i, j - 1, k), cv(i, j, k), cv(i - 1, j, k), !in0);
  }
  const count = P.length / 3, positions = Float32Array.from(P), normals = new Float32Array(count * 3);
  const skinIndex = new Uint16Array(count * 4), skinWeight = new Float32Array(count * 4), tag = new Float32Array(count);
  const h = cell * 0.5, bones = new Map();
  for (let q = 0; q < count; q++) {
    const x = positions[q * 3], y = positions[q * 3 + 1], z = positions[q * 3 + 2];
    // the normal: the blend's gradient
    const gx = field(x + h, y, z) - field(x - h, y, z), gy = field(x, y + h, z) - field(x, y - h, z), gz = field(x, y, z + h) - field(x, y, z - h), gl = Math.hypot(gx, gy, gz) || 1;
    normals[q * 3] = gx / gl; normals[q * 3 + 1] = gy / gl; normals[q * 3 + 2] = gz / gl;
    // the bones: by how near each part is
    bones.clear(); let best = Infinity, bt = 0;
    for (const p of parts) {
      const d = partDist([x, y, z], p); if (d < best) { best = d; bt = p.tag ?? 0; }
      const w = Math.exp(-Math.max(0, d) / skinBlend) * (p.weight ?? 1); if (w < 1e-6) continue;
      bones.set(p.bone, (bones.get(p.bone) ?? 0) + w);
    }
    const top = [...bones.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4), sum = top.reduce((s, e) => s + e[1], 0) || 1;
    top.forEach(([b, w], s) => { skinIndex[q * 4 + s] = b; skinWeight[q * 4 + s] = w / sum; });
    if (!top.length) { skinIndex[q * 4] = parts[0].bone; skinWeight[q * 4] = 1; }
    tag[q] = bt;
    // (a wall a cut left: the cut's own tag, or cutTag)
    if (cuts.length) {
      let near = null, nd = Infinity;
      for (const k of cuts) { const d = Math.abs(partDist([x, y, z], k)); if (d < nd) { nd = d; near = k; } }
      if (nd < cell * 0.75) { const tg = near.tag ?? cutTag; if (tg !== null && tg !== undefined) tag[q] = tg; }
    }
  }
  return { positions, normals, indices: Uint32Array.from(I), skinIndex, skinWeight, tag, count, field, parts };
}
