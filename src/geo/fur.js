// Fur's strands sampled over a skinned mesh, in plain JavaScript (no GPU): see daedala/nodes/fur, which re-exports
// furRoots and draws what it returns (furStrands).
function seededRandom(seed) {
  let a = (seed >>> 0) || 1;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const nrm3 = (x, y, z) => { const l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; };
export function furRoots(pieces, { count = 100000, seed = 1, groom = null, color = null, tip = null, extra = [], jitter = 0.32, vary = 0.22, guard = { share: 0.07, factor: 1.22 }, width = { min: 0.0003, max: 0.00066, perLength: 0.0065 }, clump = { size: 0.009, pull: 0.7, shade: 0.22 } } = {}) {
  const rnd = seededRandom(seed), tris = [];
  let total = 0;
  const fieldAt = (pc, a, b, c, w0, u, v) => {
    const at = (arr, n, i) => arr[a * n + i] * w0 + arr[b * n + i] * u + arr[c * n + i] * v;
    const p = [at(pc.positions, 3, 0), at(pc.positions, 3, 1), at(pc.positions, 3, 2)], n = nrm3(at(pc.normals, 3, 0), at(pc.normals, 3, 1), at(pc.normals, 3, 2));
    let g;
    if (pc.groom) g = { dir: [at(pc.groom, 4, 0), at(pc.groom, 4, 1), at(pc.groom, 4, 2)], length: at(pc.groom, 4, 3), lift: pc.lift ? at(pc.lift, 1, 0) : 0.25, density: pc.density ? at(pc.density, 1, 0) : 1 };
    else g = groom ? groom(p, n, pc) : { dir: [0, -1, 0], length: 0.01, lift: 0.25, density: 1 };
    let col = pc.color ? [at(pc.color, 3, 0), at(pc.color, 3, 1), at(pc.color, 3, 2)] : color ? color(p, n, pc) : [0.3, 0.2, 0.1];
    return { p, n, g, col, breath: pc.breath ? at(pc.breath, 1, 0) : 0, at };
  };
  for (const pc of pieces) {
    const P = pc.positions, I = pc.indices, nt = I.length / 3;
    for (let t = 0; t < nt; t++) {
      if (pc.hair && !pc.hair[t]) continue;
      const a = I[t * 3], b = I[t * 3 + 1], c = I[t * 3 + 2];
      const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2];
      const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
      const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
      const d = pc.density ? (pc.density[a] + pc.density[b] + pc.density[c]) / 3 : pc.groom ? 1 : fieldAt(pc, a, b, c, 1 / 3, 1 / 3, 1 / 3).g.density ?? 1;
      if (!(area * d > 0)) continue;
      total += area * d; tris.push([pc, a, b, c, total]);
    }
  }
  const N = count + extra.length;
  const root = new Float32Array(N * 4), normal = new Float32Array(N * 4), dir = new Float32Array(N * 4), shape = new Float32Array(N * 4);
  const colorRoot = new Float32Array(N * 4), colorTip = new Float32Array(N * 4), skinIndex = new Uint16Array(N * 4), skinWeight = new Float32Array(N * 4), breath = new Float32Array(N);
  // clumps: hairs near each other gathered into locks (each strand's tip drawn toward its lock's centre, each lock a little
  // lighter or darker than the next), which is most of what makes a coat read as hair
  const clumpV = new Float32Array(N * 4);
  const cellHash = (i, j, k, s) => { const x = Math.sin(i * 127.1 + j * 311.7 + k * 74.7 + s * 19.19) * 43758.5453; return x - Math.floor(x); };
  const find = r => { let lo = 0, hi = tris.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (tris[m][4] < r) lo = m + 1; else hi = m; } return tris[lo]; };
  const tipOf = tip ?? (c => c.map(x => Math.min(1, x * 1.16 + 0.006)));
  let k = 0, tries = 0;
  while (k < count && tris.length && tries++ < count * 4) {
    const [pc, a, b, c] = find(rnd() * total);
    let u = rnd(), v = rnd(); if (u + v > 1) { u = 1 - u; v = 1 - v; }
    const w0 = 1 - u - v, F = fieldAt(pc, a, b, c, w0, u, v), n = F.n;
    // the way the hair lies, kept along the skin
    const gd = F.g.dir, dn = gd[0] * n[0] + gd[1] * n[1] + gd[2] * n[2];
    let g = nrm3(gd[0] - n[0] * dn, gd[1] - n[1] * dn, gd[2] - n[2] * dn);
    const r = rnd(), r2 = rnd(), r3 = rnd(), r4 = rnd(), r5 = rnd(), r6 = rnd();
    const L = F.g.length * (1 - vary + 2 * vary * r) * (r2 < guard.share ? guard.factor : 1);
    if (!(L >= 0.0015)) continue;
    // (jittered sideways a little)
    const sx = n[1] * g[2] - n[2] * g[1], sy = n[2] * g[0] - n[0] * g[2], sz = n[0] * g[1] - n[1] * g[0], j = (r6 - 0.5) * jitter;
    g = nrm3(g[0] + sx * j, g[1] + sy * j, g[2] + sz * j);
    root.set([F.p[0], F.p[1], F.p[2], r3], k * 4); normal.set([n[0], n[1], n[2], 0], k * 4);
    dir.set([g[0], g[1], g[2], (F.g.lift ?? 0.25) * (0.75 + 0.5 * r4)], k * 4);
    shape.set([L, Math.min(width.max, Math.max(width.min, width.min + L * width.perLength)), (r5 - 0.5) * 0.6, 0], k * 4);
    const vy = 0.86 + 0.28 * rnd();
    const c0 = Array.isArray(F.col) ? F.col : F.col.root, c1 = Array.isArray(F.col) ? null : F.col.tip;
    const col = [c0[0] * vy, c0[1] * vy, c0[2] * vy], tc = c1 ? c1.map(x => x * vy) : tipOf(col, F.p, rnd);
    colorRoot.set([col[0], col[1], col[2], 0], k * 4); colorTip.set([tc[0], tc[1], tc[2], 0], k * 4);
    // the bones: the triangle's corner nearest the sample
    const near = w0 >= u && w0 >= v ? a : u >= v ? b : c;
    for (let q = 0; q < 4; q++) { skinIndex[k * 4 + q] = pc.skinIndex[near * 4 + q]; skinWeight[k * 4 + q] = pc.skinWeight[near * 4 + q]; }
    breath[k] = F.breath;
    if (clump && clump.size > 0) {
      // the lock: the nearest of jittered centres on a grid of the clump's size (a Voronoi cell)
      const cs = clump.size, ci = Math.floor(F.p[0] / cs), cj = Math.floor(F.p[1] / cs), ck = Math.floor(F.p[2] / cs);
      let best = Infinity, cc = null, cr = 0;
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (let dk = -1; dk <= 1; dk++) {
        const I = ci + di, Jj = cj + dj, K = ck + dk, q = [(I + cellHash(I, Jj, K, 1)) * cs, (Jj + cellHash(I, Jj, K, 2)) * cs, (K + cellHash(I, Jj, K, 3)) * cs];
        const d2 = (q[0] - F.p[0]) ** 2 + (q[1] - F.p[1]) ** 2 + (q[2] - F.p[2]) ** 2;
        if (d2 < best) { best = d2; cc = q; cr = cellHash(I, Jj, K, 4); }
      }
      // (the pull along the skin, at most a lock's width; scaled by the hair's length, so short hair hardly clumps)
      let o = [cc[0] - F.p[0], cc[1] - F.p[1], cc[2] - F.p[2]]; const on = o[0] * n[0] + o[1] * n[1] + o[2] * n[2];
      o = [o[0] - n[0] * on, o[1] - n[1] * on, o[2] - n[2] * on];
      const pull = clump.pull * Math.min(1, L / 0.02);
      clumpV.set([o[0] * pull, o[1] * pull, o[2] * pull, cr], k * 4);
      const sh = 1 + (cr - 0.5) * 2 * clump.shade;
      for (let q = 0; q < 3; q++) { colorRoot[k * 4 + q] *= sh; colorTip[k * 4 + q] *= sh; }
    }
    k++;
  }
  const hair = k;
  for (const e of extra) {
    root.set([...e.p, rnd()], k * 4); normal.set([...e.n, 0], k * 4); dir.set([...e.d, e.lift ?? 0], k * 4);
    shape.set([e.length, e.width ?? 0.00022, (rnd() - 0.5) * 0.3, e.kind ?? 1], k * 4);
    colorRoot.set([...e.root, 0], k * 4); colorTip.set([...(e.tip ?? e.root), 0], k * 4);
    for (let q = 0; q < 4; q++) { skinIndex[k * 4 + q] = e.bones?.[q] ?? 0; skinWeight[k * 4 + q] = e.weights?.[q] ?? (q === 0 ? 1 : 0); }
    k++;
  }
  return { count: k, hair, root, normal, dir, shape, colorRoot, colorTip, skinIndex, skinWeight, breath, clump: clumpV };
}
