// Rasterising geometry into texture layers on the CPU (deterministic, supersampled): the core of the bake op.
//
// Points are seen through an orthographic view. The view gives every point (u, v, d): u to the right of the image, v up it,
// d toward the viewer. An image of w x h texels covers the frame [u0, v0, u1, v1]; texel (ix, iy) is column ix from the left
// and row iy from the BOTTOM (v up), index iy * w + ix, its centre at u0 + (ix + 0.5) * du, v0 + (iy + 0.5) * dv.
// Each texel is sampled s x s times on a regular grid; the nearest surface (largest d) at every sample decides what the
// sample shows, and every surface the sample's line of sight crosses adds to the sum layers. A texel's coverage is the share
// of its samples that hit something; its other layers are averaged over the samples that hit (straight, not premultiplied).

export const VIEWS = {
  // looking down -y (from above): u = x, v = -z (north up), d = y
  top: { u: [1, 0, 0], v: [0, 0, -1], d: [0, 1, 0] },
  // looking along -z (from the front): u = x, v = y, d = z
  front: { u: [1, 0, 0], v: [0, 1, 0], d: [0, 0, 1] },
  // looking along -x (from the right-hand side): u = -z, v = y, d = x
  side: { u: [0, 0, -1], v: [0, 1, 0], d: [1, 0, 0] },
};

const dot = (a, x, y, z) => a[0] * x + a[1] * y + a[2] * z;

/** Points and triangles in view space. tri: vertex indices (3 per triangle) into vertPoint; returns typed arrays. */
export function toView(P, view) {
  const V = VIEWS[view], n = P.length / 3, U = new Float64Array(n), W = new Float64Array(n), D = new Float64Array(n);
  for (let i = 0; i < n; i++) { const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2]; U[i] = dot(V.u, x, y, z); W[i] = dot(V.v, x, y, z); D[i] = dot(V.d, x, y, z); }
  return { U, V: W, D };
}

/**
 * Rasterise triangles into one image.
 *  pts: { U, V, D } view coordinates per point. tris: Uint32Array of point indices, 3 per triangle (any winding).
 *  frame [u0, v0, u1, v1], w, h, samples (per axis), wrap (the image repeats: triangles crossing an edge come in at the other).
 *  channels: [{ name, size, at: 'point' | 'prim', data, prim: Uint32Array triangle -> prim (for at 'prim') }] values of the
 *  nearest surface; normal: { data (point normals in view space, or null for face normals), twoSided } or null;
 *  height: true for the nearest d; sums: [{ name, at, data }] added up over every crossing (data null: 1 per crossing).
 * Returns { alpha, layers: Map(name -> Float32Array(w * h)), hits } (vector channels as name_0, name_1, ...; the op names them).
 */
export function rasterize({ pts, tris, triPrim, frame, w, h, samples = 4, wrap = false, channels = [], normal = null, height = false, sums = [] }) {
  const S = samples, SW = w * S, SH = h * S, [u0, v0, u1, v1] = frame;
  const sx = SW / (u1 - u0), sy = SH / (v1 - v0);              // samples per metre
  const nt = tris.length / 3, X = new Float64Array(pts.U.length), Y = new Float64Array(pts.U.length);
  // sample space: sample k's centre at k. Positions snap to 1/256 of a sample so the edge functions are exact: a sample on an
  // edge two triangles share is counted by exactly one of them (no seams of double thickness, no pinholes)
  for (let i = 0; i < X.length; i++) { X[i] = Math.round(((pts.U[i] - u0) * sx - 0.5) * 256) / 256; Y[i] = Math.round(((pts.V[i] - v0) * sy - 0.5) * 256) / 256; }
  const D = pts.D;
  // bins of TILE x TILE texels; a triangle goes into every bin its box touches (with wrap, also shifted by a whole image)
  const TILE = 64, TS = TILE * S, tx = Math.ceil(w / TILE), ty = Math.ceil(h / TILE), bins = Array.from({ length: tx * ty }, () => []);
  for (let t = 0; t < nt; t++) {
    const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
    const xmin = Math.min(X[a], X[b], X[c]), xmax = Math.max(X[a], X[b], X[c]), ymin = Math.min(Y[a], Y[b], Y[c]), ymax = Math.max(Y[a], Y[b], Y[c]);
    if (!(xmax >= xmin) || !(ymax >= ymin)) continue;                         // NaN guard
    const shifts = wrap ? [-1, 0, 1] : [0];
    for (const oy of shifts) for (const ox of shifts) {
      const x0 = xmin + ox * SW, x1 = xmax + ox * SW, y0 = ymin + oy * SH, y1 = ymax + oy * SH;
      if (x1 < -0.5 || y1 < -0.5 || x0 > SW - 0.5 || y0 > SH - 0.5) continue;
      const bx0 = Math.max(0, Math.floor((x0 + 0.5) / TS)), bx1 = Math.min(tx - 1, Math.floor((x1 + 0.5) / TS));
      const by0 = Math.max(0, Math.floor((y0 + 0.5) / TS)), by1 = Math.min(ty - 1, Math.floor((y1 + 0.5) / TS));
      for (let by = by0; by <= by1; by++) for (let bx = bx0; bx <= bx1; bx++) bins[by * tx + bx].push(t, ox, oy);
    }
  }
  const out = new Map(), alpha = new Float32Array(w * h);
  const vec = [];   // [name, size, at, data, prim?]
  for (const c of channels) { for (let k = 0; k < c.size; k++) out.set(c.size === 1 ? c.name : `${c.name}_${k}`, new Float32Array(w * h)); vec.push(c); }
  if (normal) for (const k of ['normal_x', 'normal_y', 'normal_z']) out.set(k, new Float32Array(w * h));
  if (height) out.set('height', new Float32Array(w * h));
  for (const s of sums) out.set(s.name, new Float32Array(w * h));
  // face normals in view space (u, v, d), toward +d where twoSided
  let FN = null;
  if (normal && !normal.data) {
    FN = new Float32Array(nt * 3);
    for (let t = 0; t < nt; t++) {
      const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
      const ex = pts.U[b] - pts.U[a], ey = pts.V[b] - pts.V[a], ez = D[b] - D[a], fx = pts.U[c] - pts.U[a], fy = pts.V[c] - pts.V[a], fz = D[c] - D[a];
      let nx = ey * fz - ez * fy, ny = ez * fx - ex * fz, nz = ex * fy - ey * fx; const l = Math.hypot(nx, ny, nz) || 1;
      FN[t * 3] = nx / l; FN[t * 3 + 1] = ny / l; FN[t * 3 + 2] = nz / l;
    }
  }
  const NS = TS * TS, sTri = new Int32Array(NS), sDep = new Float64Array(NS), sB1 = new Float32Array(NS), sB2 = new Float32Array(NS);
  const sSum = sums.map(() => new Float32Array(NS));
  const sumVals = sums.map(s => s.data);
  let hits = 0;
  // per texel: the distinct triangles among its samples (tri, count, sum of b1, sum of b2): linear in the barycentrics, so the
  // average over a triangle's samples is the value at their average barycentric
  const gT = new Int32Array(S * S), gN = new Int32Array(S * S), g1 = new Float64Array(S * S), g2 = new Float64Array(S * S);
  const sums0 = new Float64Array(sums.length), acc = vec.map(c => new Float64Array(c.size));
  for (let by = 0; by < ty; by++) for (let bx = 0; bx < tx; bx++) {
    const bin = bins[by * tx + bx], X0 = bx * TS, Y0 = by * TS, TW = Math.min(TS, SW - X0), TH = Math.min(TS, SH - Y0);
    if (!bin.length) continue;
    sTri.fill(-1); sDep.fill(-Infinity); for (const a of sSum) a.fill(0);
    for (let q = 0; q < bin.length; q += 3) {
      const t = bin[q], ox = bin[q + 1] * SW - X0, oy = bin[q + 2] * SH - Y0;
      let a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
      let ax = X[a] + ox, ay = Y[a] + oy, bxx = X[b] + ox, byy = Y[b] + oy, cx = X[c] + ox, cy = Y[c] + oy;
      let area = (bxx - ax) * (cy - ay) - (byy - ay) * (cx - ax);
      if (area === 0 || !Number.isFinite(area)) continue;
      let swap = false;
      if (area < 0) { [b, c] = [c, b]; [bxx, cx] = [cx, bxx]; [byy, cy] = [cy, byy]; area = -area; swap = true; }   // counter-clockwise in sample space
      const xs = Math.max(0, Math.ceil(Math.min(ax, bxx, cx))), xe = Math.min(TW - 1, Math.floor(Math.max(ax, bxx, cx)));
      const ys = Math.max(0, Math.ceil(Math.min(ay, byy, cy))), ye = Math.min(TH - 1, Math.floor(Math.max(ay, byy, cy)));
      if (xs > xe || ys > ye) continue;
      const da = D[a], db = D[b], dc = D[c], inv = 1 / area;
      // edge functions w = cross(edge, p - edge start), positive inside; a sample exactly on an edge belongs to the triangle for
      // which that edge runs downward or, level, to the right: the neighbour runs it the other way, so shared edges count once
      const e0x = byy - cy, e0y = cx - bxx, e1x = cy - ay, e1y = ax - cx, e2x = ay - byy, e2y = bxx - ax;   // edges b->c, c->a, a->b
      const k0 = e0x > 0 || (e0x === 0 && e0y > 0), k1 = e1x > 0 || (e1x === 0 && e1y > 0), k2 = e2x > 0 || (e2x === 0 && e2y > 0);
      const sv = sums.map(s => s.data ? (s.at === 'prim' ? [s.data[triPrim[t]], s.data[triPrim[t]], s.data[triPrim[t]]] : [s.data[a], s.data[b], s.data[c]]) : null);
      for (let y = ys; y <= ye; y++) {
        for (let x = xs; x <= xe; x++) {
          const w0 = e0x * (x - bxx) + e0y * (y - byy), w1 = e1x * (x - cx) + e1y * (y - cy), w2 = e2x * (x - ax) + e2y * (y - ay);
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          if ((w0 === 0 && !k0) || (w1 === 0 && !k1) || (w2 === 0 && !k2)) continue;
          const l0 = w0 * inv, l1 = w1 * inv, l2 = 1 - l0 - l1, d = l0 * da + l1 * db + l2 * dc, i = y * TS + x;
          for (let k = 0; k < sv.length; k++) { const v = sv[k]; sSum[k][i] += v ? l0 * v[0] + l1 * v[1] + l2 * v[2] : 1; }
          if (d > sDep[i]) {
            sDep[i] = d; sTri[i] = t;
            // barycentrics of the triangle's own points 1 and 2 (in its stored order)
            const pb = swap ? l2 : l1, pc = swap ? l1 : l2;
            sB1[i] = pb; sB2[i] = pc;
          }
        }
      }
    }
    // resolve the texels of this bin
    const px0 = bx * TILE, py0 = by * TILE, pw = Math.min(TILE, w - px0), ph = Math.min(TILE, h - py0);
    for (let py = 0; py < ph; py++) for (let pxx = 0; pxx < pw; pxx++) {
      let ng = 0, cov = 0; const o = (py0 + py) * w + px0 + pxx;
      sums0.fill(0);
      for (let j = 0; j < S; j++) for (let k = 0; k < S; k++) {
        const i = (py * S + j) * TS + pxx * S + k, t = sTri[i];
        for (let q = 0; q < sums.length; q++) sums0[q] += sSum[q][i];
        if (t < 0) continue;
        cov++;
        let g = 0; while (g < ng && gT[g] !== t) g++;
        if (g === ng) { gT[g] = t; gN[g] = 0; g1[g] = 0; g2[g] = 0; ng++; }
        gN[g]++; g1[g] += sB1[i]; g2[g] += sB2[i];
      }
      if (!cov) continue;
      hits += cov;
      alpha[o] = cov / (S * S);
      for (let q = 0; q < sums.length; q++) out.get(sums[q].name)[o] = sums0[q] / cov;
      let nxs = 0, nys = 0, nzs = 0, hs = 0;
      for (const a of acc) a.fill(0);
      for (let g = 0; g < ng; g++) {
        const t = gT[g], f = gN[g] / cov, b1 = g1[g] / gN[g], b2 = g2[g] / gN[g], b0 = 1 - b1 - b2;
        const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
        for (let q = 0; q < vec.length; q++) {
          const ch = vec[q], z = ch.size, d = ch.data;
          if (ch.at === 'prim') { const p = triPrim[t]; for (let k = 0; k < z; k++) acc[q][k] += f * d[p * z + k]; }
          else for (let k = 0; k < z; k++) acc[q][k] += f * (b0 * d[a * z + k] + b1 * d[b * z + k] + b2 * d[c * z + k]);
        }
        if (normal) {
          let nx, ny, nz;
          if (normal.data) {
            const N = normal.data; nx = b0 * N[a * 3] + b1 * N[b * 3] + b2 * N[c * 3]; ny = b0 * N[a * 3 + 1] + b1 * N[b * 3 + 1] + b2 * N[c * 3 + 1]; nz = b0 * N[a * 3 + 2] + b1 * N[b * 3 + 2] + b2 * N[c * 3 + 2];
            const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
          } else { nx = FN[t * 3]; ny = FN[t * 3 + 1]; nz = FN[t * 3 + 2]; }
          if (normal.twoSided !== false && nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
          nxs += f * nx; nys += f * ny; nzs += f * nz;
        }
        if (height) hs += f * (b0 * D[a] + b1 * D[b] + b2 * D[c]);
      }
      for (let q = 0; q < vec.length; q++) { const ch = vec[q]; for (let k = 0; k < ch.size; k++) out.get(ch.size === 1 ? ch.name : `${ch.name}_${k}`)[o] = acc[q][k]; }
      if (normal) { out.get('normal_x')[o] = nxs; out.get('normal_y')[o] = nys; out.get('normal_z')[o] = nzs; }
      if (height) out.get('height')[o] = hs;
    }
  }
  return { alpha, layers: out, hits };
}

/**
 * Sky visibility seen from the viewer's side, from a height image (the nearest surface toward the viewer): for each texel, the
 * horizon in `dirs` directions out to `radius` texels; open sky above a horizon at elevation e in a direction counts
 * 1 - sin^2 e (cosine-weighted). 1 = open, 0 = closed. Only texels with alpha > 0 are worked out (others 1).
 * texel: [du, dv] metres, so heights (metres) and distances compare. wrap: the image repeats.
 */
// slab > 0: every surface is a layer that thick (leaves, needles), not the top of a solid: a ray that passes below a surface's
// layer goes on under it (what a thin needle or a leaf above does to the sky seen from below: it hides only what it covers).
// Then each direction is tested at `elevations` cosine-weighted elevations instead of taking its horizon.
export function occlusion(height, alpha, w, h, { radius, dirs = 16, texel = [1, 1], wrap = false, steps = 12, slab = 0, elevations = 8 }) {
  const out = new Float32Array(w * h).fill(1), R = Math.max(1, radius);
  const ang = Array.from({ length: dirs }, (_, k) => (k + 0.5) / dirs * 2 * Math.PI);
  const at = (x, y) => {
    if (wrap) { x = ((x % w) + w) % w; y = ((y % h) + h) % h; } else if (x < 0 || y < 0 || x > w - 1 || y > h - 1) return -Infinity;
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0, x1 = wrap ? (x0 + 1) % w : Math.min(x0 + 1, w - 1), y1 = wrap ? (y0 + 1) % h : Math.min(y0 + 1, h - 1);
    return (height[y0 * w + x0] * (1 - fx) + height[y0 * w + x1] * fx) * (1 - fy) + (height[y1 * w + x0] * (1 - fx) + height[y1 * w + x1] * fx) * fy;
  };
  // cosine-weighted elevations: tan(elevation) of stratified samples (zenith angle asin(sqrt(u)))
  const tanE = Array.from({ length: elevations }, (_, k) => { const u = (k + 0.5) / elevations; return Math.sqrt(1 - u) / Math.sqrt(u); });
  const qd = new Float64Array(steps), qh = new Float64Array(steps);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; if (!(alpha[i] > 0)) continue;
    const h0 = height[i]; let vis = 0;
    if (slab > 0) {
      for (const a of ang) {
        const cx = Math.cos(a), cy = Math.sin(a); let m = 0;
        for (let s = 1; s <= steps; s++) { const r = R * (s / steps) ** 1.5 + 0.5, hq = at(x + cx * r, y + cy * r); if (hq === -Infinity) break; qd[m] = Math.hypot(cx * r * texel[0], cy * r * texel[1]); qh[m++] = hq; }
        for (const t of tanE) {
          let open = 1, zp = h0, hp = h0, fp = 0;
          for (let s = 0; s < m; s++) {
            const z = h0 + qd[s] * t, f = z - qh[s];
            if (f < 0 && f > -slab) { open = 0; break; }                   // inside the layer at a sample
            if (fp * f < 0) {                                              // the ray changed sides between two samples: where it met the
              const k = fp / (fp - f), zc = zp + (z - zp) * k;             // surface, was it within the upper layer (a crossing) or under
              if (zc > Math.max(hp, qh[s]) - slab) { open = 0; break; }    // an overhang's edge (passing beneath)?
            }
            zp = z; hp = qh[s]; fp = f;
          }
          vis += open;
        }
      }
      out[i] = vis / (dirs * elevations);
      continue;
    }
    for (const a of ang) {
      const cx = Math.cos(a), cy = Math.sin(a); let best = 0;
      for (let s = 1; s <= steps; s++) {
        const r = R * (s / steps) ** 1.5 + 0.5, hq = at(x + cx * r, y + cy * r);
        if (hq === -Infinity) break;
        const dist = Math.hypot(cx * r * texel[0], cy * r * texel[1]), sl = (hq - h0) / dist;
        if (sl > best) best = sl;
      }
      vis += 1 - (best * best) / (1 + best * best);                 // sin^2 of the horizon's elevation
    }
    out[i] = vis / dirs;
  }
  return out;
}

/** Push-pull fill: every texel with weight 0 takes the weighted mean of the nearest coarser block that has any weight; texels
 *  with weight keep their values. Fills an image's empty parts so mip-maps never fetch black. */
export function dilate(layer, weight, w, h) {
  const levels = [{ c: Float64Array.from(layer, (v, i) => v * weight[i]), wt: Float64Array.from(weight), w, h }];
  while (levels[levels.length - 1].w > 1 || levels[levels.length - 1].h > 1) {
    const L = levels[levels.length - 1], nw = Math.max(1, Math.ceil(L.w / 2)), nh = Math.max(1, Math.ceil(L.h / 2)), c = new Float64Array(nw * nh), wt = new Float64Array(nw * nh);
    for (let y = 0; y < L.h; y++) for (let x = 0; x < L.w; x++) { const j = (y >> 1) * nw + (x >> 1), i = y * L.w + x; c[j] += L.c[i]; wt[j] += L.wt[i]; }
    levels.push({ c, wt, w: nw, h: nh });
  }
  let top = levels[levels.length - 1], cur = Float64Array.from(top.c, (v, i) => top.wt[i] > 0 ? v / top.wt[i] : 0);
  for (let l = levels.length - 2; l >= 0; l--) {
    const L = levels[l], up = levels[l + 1], next = new Float64Array(L.w * L.h);
    for (let y = 0; y < L.h; y++) for (let x = 0; x < L.w; x++) { const i = y * L.w + x; next[i] = L.wt[i] > 0 ? L.c[i] / L.wt[i] : cur[(y >> 1) * up.w + (x >> 1)]; }
    cur = next;
  }
  const out = new Float32Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = weight[i] > 0 ? layer[i] : cur[i];
  return out;
}
