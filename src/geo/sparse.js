// Sparse symmetric positive definite systems, solved directly: a nested-dissection ordering from points in the plane, and
// an up-looking Cholesky factorisation after Davis's CSparse (cs_etree, cs_ereach, cs_chol, cs_lsolve, cs_ltsolve).
//
// ndOrder(n, adjStart, adj) -> Int32Array new -> old: George's automatic nested dissection. Breadth-first levels from a
//   pseudo-peripheral point; the level holding the middle point is a separator, numbered last, and the levels on either side
//   are ordered the same way, recursively. For meshes of surfaces the factor's fill grows like n log n instead of n^1.5.
// cholesky(N, Cp, Ci, Cx) -> { Lp, Li, Lx } or null when the matrix is not positive definite. C holds the upper triangle
//   (row <= column) of the matrix in compressed columns, already in the order to factor.
// cholSolve(F, b) solves L L^T x = b in place.

export function ndOrder(n, adjStart, adj) {
  const out = new Int32Array(n), inPiece = new Int32Array(n).fill(-1), level = new Int32Array(n).fill(-1), queue = new Int32Array(n);
  let end = n, stamp = 0;
  const stack = [Int32Array.from({ length: n }, (_, i) => i)];
  // breadth-first levels from `from` within the piece marked `stamp`; returns the number of points reached and the last one
  const bfs = (from) => {
    let head = 0, tail = 0; queue[tail++] = from; level[from] = 0;
    while (head < tail) {
      const i = queue[head++];
      for (let q = adjStart[i]; q < adjStart[i + 1]; q++) { const j = adj[q]; if (inPiece[j] === stamp && level[j] < 0) { level[j] = level[i] + 1; queue[tail++] = j; } }
    }
    return tail;
  };
  while (stack.length) {
    const ids = stack.pop();
    if (ids.length <= 128) { for (let k = ids.length - 1; k >= 0; k--) out[--end] = ids[k]; continue; }
    stamp++;
    for (const i of ids) { inPiece[i] = stamp; level[i] = -1; }
    // a pseudo-peripheral point: the last reached, twice over
    let reached = bfs(ids[0]), far = queue[reached - 1];
    if (reached < ids.length) {
      // the piece is in several parts: each part is its own piece
      const parts = [], seen = new Set();
      for (const i of ids) {
        if (seen.has(i)) continue;
        for (const j of ids) if (!seen.has(j)) level[j] = -1;
        const got = bfs(i), part = Int32Array.from(queue.subarray(0, got));
        for (const j of part) seen.add(j);
        parts.push(part);
      }
      for (const part of parts) stack.push(part);
      continue;
    }
    for (const i of ids) level[i] = -1;
    reached = bfs(far); far = queue[reached - 1];
    for (const i of ids) level[i] = -1;
    reached = bfs(far);
    // the level holding the middle point is the separator; the levels before and after it are the halves
    const mid = level[queue[reached >> 1]], lo = [], hi = [], sep = [];
    for (const i of ids) { const l = level[i]; if (l < mid) lo.push(i); else if (l > mid) hi.push(i); else sep.push(i); }
    for (let k = sep.length - 1; k >= 0; k--) out[--end] = sep[k];
    if (lo.length) stack.push(Int32Array.from(lo));
    if (hi.length) stack.push(Int32Array.from(hi));
  }
  return out;
}
function quickSelect(a, k) {
  let l = 0, r = a.length - 1;
  while (l < r) {
    const pivot = a[(l + r) >> 1]; let i = l, j = r;
    while (i <= j) { while (a[i] < pivot) i++; while (a[j] > pivot) j--; if (i <= j) { const t = a[i]; a[i] = a[j]; a[j] = t; i++; j--; } }
    if (k <= j) r = j; else if (k >= i) l = i; else break;
  }
  return a[k];
}

export function cholesky(N, Cp, Ci, Cx) {
  // elimination tree
  const parent = new Int32Array(N).fill(-1), anc = new Int32Array(N).fill(-1);
  for (let k = 0; k < N; k++) for (let p = Cp[k]; p < Cp[k + 1]; p++) {
    let i = Ci[p];
    while (i !== -1 && i < k) { const nx = anc[i]; anc[i] = k; if (nx === -1) parent[i] = k; i = nx; }
  }
  // column counts: the pattern of every row of L (ereach), counted
  const s = new Int32Array(N), w = new Int32Array(N).fill(-1), cnt = new Int32Array(N).fill(1);
  const ereach = k => {
    let top = N; w[k] = k;
    for (let p = Cp[k]; p < Cp[k + 1]; p++) {
      let i = Ci[p]; if (i > k) continue;
      let len = 0;
      for (; w[i] !== k; i = parent[i]) { s[len++] = i; w[i] = k; }
      while (len > 0) s[--top] = s[--len];
    }
    return top;
  };
  for (let k = 0; k < N; k++) { const top = ereach(k); for (let q = top; q < N; q++) cnt[s[q]]++; }
  const Lp = new Int32Array(N + 1); for (let k = 0; k < N; k++) Lp[k + 1] = Lp[k] + cnt[k];
  const nnz = Lp[N], Li = new Int32Array(nnz), Lx = new Float64Array(nnz), c = Lp.slice(0, N), x = new Float64Array(N);
  w.fill(-1);
  for (let k = 0; k < N; k++) {
    const top = ereach(k);
    x[k] = 0;
    for (let p = Cp[k]; p < Cp[k + 1]; p++) if (Ci[p] <= k) x[Ci[p]] += Cx[p];
    let d = x[k]; x[k] = 0;
    for (let t = top; t < N; t++) {
      const i = s[t], lki = x[i] / Lx[Lp[i]];
      x[i] = 0;
      for (let p = Lp[i] + 1; p < c[i]; p++) x[Li[p]] -= Lx[p] * lki;
      d -= lki * lki;
      const p = c[i]++; Li[p] = k; Lx[p] = lki;
    }
    if (!(d > 0)) return null;
    const p = c[k]++; Li[p] = k; Lx[p] = Math.sqrt(d);
  }
  return { N, Lp, Li, Lx, nnz };
}

export function cholSolve(F, b) {
  const { N, Lp, Li, Lx } = F;
  for (let j = 0; j < N; j++) { b[j] /= Lx[Lp[j]]; const bj = b[j]; for (let p = Lp[j] + 1; p < Lp[j + 1]; p++) b[Li[p]] -= Lx[p] * bj; }
  for (let j = N - 1; j >= 0; j--) { let v = b[j]; for (let p = Lp[j] + 1; p < Lp[j + 1]; p++) v -= Lx[p] * b[Li[p]]; b[j] = v / Lx[Lp[j]]; }
  return b;
}

// The same for a Hermitian positive definite matrix H = L L^H (complex entries as separate real and imaginary arrays,
// the upper triangle in compressed columns; L's diagonal is real). A real system [[A, -B], [B, A]] (x, y) = (b, c) with A
// symmetric and B antisymmetric is the complex system (A + iB)(x + iy) = b + ic of half the size: the factor has the scalar
// pattern, so it needs about half the memory and work of the real one.
export function choleskyHermitian(N, Cp, Ci, Cre, Cim) {
  const parent = new Int32Array(N).fill(-1), anc = new Int32Array(N).fill(-1);
  for (let k = 0; k < N; k++) for (let p = Cp[k]; p < Cp[k + 1]; p++) {
    let i = Ci[p];
    while (i !== -1 && i < k) { const nx = anc[i]; anc[i] = k; if (nx === -1) parent[i] = k; i = nx; }
  }
  const s = new Int32Array(N), w = new Int32Array(N).fill(-1), cnt = new Int32Array(N).fill(1);
  const ereach = k => {
    let top = N; w[k] = k;
    for (let p = Cp[k]; p < Cp[k + 1]; p++) {
      let i = Ci[p]; if (i > k) continue;
      let len = 0;
      for (; w[i] !== k; i = parent[i]) { s[len++] = i; w[i] = k; }
      while (len > 0) s[--top] = s[--len];
    }
    return top;
  };
  for (let k = 0; k < N; k++) { const top = ereach(k); for (let q = top; q < N; q++) cnt[s[q]]++; }
  const Lp = new Int32Array(N + 1); for (let k = 0; k < N; k++) Lp[k + 1] = Lp[k] + cnt[k];
  const nnz = Lp[N], Li = new Int32Array(nnz), Lr = new Float64Array(nnz), Lm = new Float64Array(nnz), c = Lp.slice(0, N);
  const xr = new Float64Array(N), xm = new Float64Array(N);
  w.fill(-1);
  for (let k = 0; k < N; k++) {
    const top = ereach(k);
    for (let p = Cp[k]; p < Cp[k + 1]; p++) { const i = Ci[p]; if (i <= k) { xr[i] += Cre[p]; xm[i] += Cim[p]; } }
    let d = xr[k]; xr[k] = 0; xm[k] = 0;
    // solve L11 y = H(0:k-1, k) by columns; row k of L is conj(y)
    for (let t = top; t < N; t++) {
      const i = s[t], dii = Lr[Lp[i]], yr = xr[i] / dii, ym = xm[i] / dii;
      xr[i] = 0; xm[i] = 0;
      for (let p = Lp[i] + 1; p < c[i]; p++) { const r = Li[p], a = Lr[p], b = Lm[p]; xr[r] -= a * yr - b * ym; xm[r] -= a * ym + b * yr; }
      d -= yr * yr + ym * ym;
      const p = c[i]++; Li[p] = k; Lr[p] = yr; Lm[p] = -ym;
    }
    if (!(d > 0)) return null;
    const p = c[k]++; Li[p] = k; Lr[p] = Math.sqrt(d); Lm[p] = 0;
  }
  return { N, Lp, Li, Lr, Lm, nnz };
}

export function cholSolveHermitian(F, br, bm) {
  const { N, Lp, Li, Lr, Lm } = F;
  // L y = b
  for (let j = 0; j < N; j++) {
    const d = Lr[Lp[j]]; br[j] /= d; bm[j] /= d;
    const yr = br[j], ym = bm[j];
    for (let p = Lp[j] + 1; p < Lp[j + 1]; p++) { const r = Li[p], a = Lr[p], b = Lm[p]; br[r] -= a * yr - b * ym; bm[r] -= a * ym + b * yr; }
  }
  // L^H x = y
  for (let j = N - 1; j >= 0; j--) {
    let vr = br[j], vm = bm[j];
    for (let p = Lp[j] + 1; p < Lp[j + 1]; p++) { const r = Li[p], a = Lr[p], b = -Lm[p]; vr -= a * br[r] - b * bm[r]; vm -= a * bm[r] + b * br[r]; }
    const d = Lr[Lp[j]]; br[j] = vr / d; bm[j] = vm / d;
  }
}
