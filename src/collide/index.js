// Collision against real geometry (browser-safe plain JavaScript: pages, bakes and tests). Named sets of triangles, each with
// flags, are sorted into one bounding-volume tree (src/geo/bvh.js), inline or in a Web Worker; after that these questions are
// cheap and exact:
//   raycast(origin, dir, maxT, mask)   the first triangle along a ray: { t, point, normal (facing the ray), name, flags, tri }
//   down(x, y, z, maxDrop, opts)       what you would stand on under (x, y, z): the first steppable surface a ray straight down
//                                      meets within maxDrop: { y, normal, name }
//   capsule(p, radius, height, opts)   an upright body (its axis from p up `height`): the sideways push that frees it from the
//                                      surface it is deepest into, how many triangles it touches, and whose the deepest is
//   sphere(p, r, opts)                 a ball (a thrown pebble): the push out of what it is deepest into, and that surface's normal
//   nearest(p, maxDist, mask)          the closest point of anything within maxDist (clearance of a camera path, say)
// Flags of a set say who meets it: SOLID (bodies and thrown things), STEP (a walker may step up onto it), RAY (rays hit it).
// A twig is RAY only (clicks find it, bodies pass); a stone SOLID | STEP | RAY; a stand-in shape for bodies (a bamboo culm as a
// prism) SOLID only. A query's mask picks the sets whose flags share a bit with it.
//
// createCollider({ leaf = 4, bins = 12, split = 'sah' | 'middle' (quicker to build), epsilon = 1e-5 (rays ignore hits nearer
// than this: a ray leaving a surface) })
// -> { add(name, positions, indices?, { flags, matrix }), addObject(object3d, name, { flags }), build({ worker }) (a Promise of
//      stats), buildNow(), ray(...) (allocation-free), raycast, down, capsule, sphere, nearest, triangles({ mask, box }),
//      stats, sets, ready, timing }
// build({ worker }): true (the default in a browser) sorts in a module Web Worker (this folder's worker.js), a function
// returning a Worker uses yours (e.g. `() => new Worker(new URL('./my.worker.js', import.meta.url), { type: 'module' })`
// where the worker file is `import 'daedala/collide/worker'`), false sorts here and now. Without Worker (Node) it sorts here.
// Until a build finishes every query answers "nothing".
import { buildBVH, rayBVH, boxBVH, closestOnTri } from '../geo/bvh.js';

export const SOLID = 1, STEP = 2, RAY = 4, ALL = 7;

const xyz = v => Array.isArray(v) || ArrayBuffer.isView(v) ? v : [v.x, v.y, v.z];

// whether the segment a -> b passes through triangle k (both faces)
function segmentMeetsTri(T, k, a, b) {
  const o = 9 * k, ax = T[o], ay = T[o + 1], az = T[o + 2], dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const e1x = T[o + 3] - ax, e1y = T[o + 4] - ay, e1z = T[o + 5] - az, e2x = T[o + 6] - ax, e2y = T[o + 7] - ay, e2z = T[o + 8] - az;
  const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x, det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-14) return false;
  const inv = 1 / det, tx = a[0] - ax, ty = a[1] - ay, tz = a[2] - az, u = (tx * px + ty * py + tz * pz) * inv; if (u < 0 || u > 1) return false;
  const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x, v = (dx * qx + dy * qy + dz * qz) * inv; if (v < 0 || u + v > 1) return false;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv; return t >= 0 && t <= 1;
}

export function createCollider({ leaf = 4, bins = 12, split = 'sah', epsilon = 1e-5 } = {}) {
  const sets = [];                                                     // { name, flags }
  const pending = [];                                                  // { tris: Float32Array, set }
  let pendingCount = 0, tree = null, setOf = null, flagOf = null, ready = false, timing = false, building = null;
  const stats = { triangles: 0, nodes: 0, depth: 0, buildMs: 0, sets: 0, worker: false, rays: 0, rayMs: 0 };
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const setId = (name, flags) => {
    for (let i = 0; i < sets.length; i++) if (sets[i].name === name && sets[i].flags === flags) return i;
    if (sets.length >= 65535) throw new Error('createCollider: more than 65535 sets');
    sets.push({ name, flags }); return sets.length - 1;
  };

  /** Triangles from raw arrays: positions (3 numbers a point), indices (null: a plain triangle list), an optional matrix
   *  (16 numbers, column-major as three.js keeps them, or anything with .elements). Returns the number of triangles added. */
  function add(name, positions, indices = null, { flags = SOLID | RAY, matrix = null } = {}) {
    const P = positions, n = indices ? (indices.length / 3) | 0 : (P.length / 9) | 0;
    if (!n) return 0;
    const out = new Float32Array(n * 9), e = matrix ? (matrix.elements ?? matrix) : null;
    for (let k = 0; k < n * 3; k++) {
      const s = 3 * (indices ? indices[k] : k), x = P[s], y = P[s + 1], z = P[s + 2];
      if (e) { out[3 * k] = e[0] * x + e[4] * y + e[8] * z + e[12]; out[3 * k + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]; out[3 * k + 2] = e[2] * x + e[6] * y + e[10] * z + e[14]; }
      else { out[3 * k] = x; out[3 * k + 1] = y; out[3 * k + 2] = z; }
    }
    pending.push({ tris: out, set: setId(name, flags) }); pendingCount += n;
    return n;
  }
  /** Every mesh under a placed three.js object (instanced meshes too), where it stands now. */
  function addObject(obj, name, { flags = SOLID | RAY } = {}) {
    if (!obj) return 0;
    obj.updateMatrixWorld?.(true);
    let n = 0;
    const m = new Float64Array(16), im = new Float64Array(16);
    obj.traverse(o => {
      if (!o.isMesh || !o.geometry?.attributes?.position) return;
      const P = o.geometry.attributes.position.array, idx = o.geometry.index ? o.geometry.index.array : null, w = o.matrixWorld.elements;
      // (an instance's matrix read straight from instanceMatrix: getMatrixAt wants a three.js Matrix4, which this module does not import)
      if (o.isInstancedMesh) { const A = o.instanceMatrix.array; for (let i = 0; i < o.count; i++) { for (let k = 0; k < 16; k++) im[k] = A[i * 16 + k]; n += add(name, P, idx, { flags, matrix: mul(w, im, m) }); } }
      else n += add(name, P, idx, { flags, matrix: w });
    });
    return n;
  }
  const mul = (a, b, out) => {                                         // column-major 4x4: out = a * b
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    return out;
  };

  // everything added so far (and what an earlier build already holds) as one array, with each triangle's set
  function gather() {
    const had = tree ? tree.tris.length / 9 : 0, n = had + pendingCount, all = new Float32Array(n * 9), setIn = new Uint16Array(n);
    if (had) { all.set(tree.tris); setIn.set(setOf); }
    let at = had;
    for (const p of pending) { const m = p.tris.length / 9; all.set(p.tris, at * 9); setIn.fill(p.set, at, at + m); at += m; }
    pending.length = 0; pendingCount = 0;
    return { all, setIn };
  }
  function adopt(t, setIn) {
    const n = t.tris.length / 9;
    setOf = new Uint16Array(n); flagOf = new Uint8Array(n);
    for (let k = 0; k < n; k++) { const s = setIn[t.order[k]]; setOf[k] = s; flagOf[k] = sets[s].flags; }
    tree = t; ready = n > 0;
    Object.assign(stats, { triangles: n, nodes: t.nodes, depth: t.depth, buildMs: t.ms, sets: sets.length });
    return stats;
  }
  /** Sort everything added so far into the tree, here and now. */
  function buildNow() { const { all, setIn } = gather(); stats.worker = false; return adopt(buildBVH(all, { leaf, bins, split }), setIn); }
  /** Sort it off the main thread when there is a Worker. Resolves with stats once queries can be answered. */
  function build({ worker = true } = {}) {
    if (building) return building.then(() => build({ worker }));
    const canWork = worker !== false && (typeof worker === 'function' || typeof Worker === 'function');
    if (!canWork) return Promise.resolve(buildNow());
    const { all, setIn } = gather();
    building = new Promise(resolve => {
      let w;
      const inline = err => { w?.terminate(); stats.workerError = String(err?.message ?? err); stats.worker = false; resolve(adopt(buildBVH(all, { leaf, bins, split }), setIn)); };
      try { w = typeof worker === 'function' ? worker() : new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }); } catch (err) { inline(err); return; }
      const t0 = now(), copy = all.slice();                                 // (the copy stays here in case the worker fails)
      w.onerror = e => { e.preventDefault?.(); inline(e); };
      w.onmessage = e => { w.terminate(); stats.worker = true; const s = adopt(e.data, setIn); stats.wallMs = now() - t0; resolve(s); };
      w.postMessage({ tris: copy, leaf, bins, split }, [copy.buffer]);
    }).finally(() => { building = null; });
    return building;
  }

  // ---- rays
  const rh = { t: 0, k: -1, u: 0, v: 0 };
  /** The first triangle of the sets in `mask` along origin + t * dir, epsilon < t <= maxT (t in units of dir's length; give a
   *  unit dir for metres). Fills out { t, tri, set, name, flags, x, y, z, nx, ny, nz (facing the ray) }; true if it hit. */
  function ray(ox, oy, oz, dx, dy, dz, maxT, mask, out) {
    if (!ready) return false;
    const t0 = timing ? now() : 0;
    const k = rayBVH(tree, ox, oy, oz, dx, dy, dz, epsilon, maxT, flagOf, mask, rh);
    stats.rays++; if (timing) stats.rayMs += now() - t0;
    if (k < 0) return false;
    if (out) {
      const T = tree.tris, o = 9 * k, e1x = T[o + 3] - T[o], e1y = T[o + 4] - T[o + 1], e1z = T[o + 5] - T[o + 2], e2x = T[o + 6] - T[o], e2y = T[o + 7] - T[o + 1], e2z = T[o + 8] - T[o + 2];
      const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x, l = Math.hypot(nx, ny, nz) || 1, s = (nx * dx + ny * dy + nz * dz) > 0 ? -1 / l : 1 / l;
      const set = sets[setOf[k]];
      out.t = rh.t; out.tri = k; out.set = setOf[k]; out.name = set.name; out.flags = set.flags;
      out.x = ox + dx * rh.t; out.y = oy + dy * rh.t; out.z = oz + dz * rh.t; out.nx = nx * s; out.ny = ny * s; out.nz = nz * s;
    }
    return true;
  }
  const one = {};
  /** The first hit along a ray (dir need not be unit; maxT in metres): { t, point, normal, name, flags, tri } or null. */
  function raycast(origin, dir, maxT = Infinity, mask = RAY) {
    const o = xyz(origin), d = xyz(dir), l = Math.hypot(d[0], d[1], d[2]) || 1;
    if (!ray(o[0], o[1], o[2], d[0] / l, d[1] / l, d[2] / l, maxT, mask, one)) return null;
    return { t: one.t, point: [one.x, one.y, one.z], normal: [one.nx, one.ny, one.nz], name: one.name, flags: one.flags, tri: one.tri };
  }
  const dh = {};
  /** What you would stand on under (x, y, z): the first surface of a set in mask (default STEP) straight down within maxDrop.
   *  { y, normal, name } (into opts.out if given) or null. */
  function down(x, y, z, maxDrop = Infinity, { mask = STEP, out = null } = {}) {
    if (!ray(x, y, z, 0, -1, 0, maxDrop, mask, dh)) return null;
    const r = out ?? {}; r.y = dh.y; r.normal = [dh.nx, dh.ny, dh.nz]; r.name = dh.name; r.flags = dh.flags;
    return r;
  }

  // ---- bodies
  const cq = new Float64Array(3);
  /** An upright capsule: the segment from p up `height`, radius r. The horizontal push { x, z } that frees it from the surface
   *  it is deepest into, its depth, how many triangles come within r of the axis (count) and whose the deepest is (name). Surfaces met mostly
   *  from above or below (what you stand on, a branch overhead) are left to `down`; of the sets that can be stepped on, nothing
   *  lower than stepBelow counts (a walker steps up onto those); of the rest, nothing lower than ignoreBelow. */
  function capsule(p, r, height, { mask = SOLID, stepBelow = -Infinity, ignoreBelow = -Infinity, out = null } = {}) {
    const o = out ?? {}; o.x = 0; o.z = 0; o.depth = 0; o.count = 0; o.name = '';
    if (!ready) return o;
    const [x, y0, z] = xyz(p), y1 = y0 + height, T = tree.tris;
    let deep = 0;
    boxBVH(tree, x - r, y0 - r, z - r, x + r, y1 + r, z + r, k => {
      const f = flagOf[k]; if ((f & mask) === 0) return;
      let s = Math.min(y1, Math.max(y0, (T[9 * k + 1] + T[9 * k + 4] + T[9 * k + 7]) / 3));
      // segment and triangle are both convex: taking turns converges on the closest pair
      closestOnTri(T, k, x, s, z, cq); s = Math.min(y1, Math.max(y0, cq[1])); closestOnTri(T, k, x, s, z, cq); s = Math.min(y1, Math.max(y0, cq[1])); closestOnTri(T, k, x, s, z, cq);
      if (cq[1] < (f & STEP ? stepBelow : ignoreBelow)) return;
      const hx = x - cq[0], hy = s - cq[1], hz = z - cq[2], d = Math.hypot(hx, hy, hz); if (d >= r) return;
      const hl = Math.hypot(hx, hz);
      o.count++;
      let px, pz, depth = r - d;
      if (d < 1e-6) {                                                  // the axis passes through the triangle: out along its face
        const q = 9 * k, e1x = T[q + 3] - T[q], e1y = T[q + 4] - T[q + 1], e1z = T[q + 5] - T[q + 2], e2x = T[q + 6] - T[q], e2y = T[q + 7] - T[q + 1], e2z = T[q + 8] - T[q + 2];
        const nx = e1y * e2z - e1z * e2y, nz = e1x * e2y - e1y * e2x, nl = Math.hypot(nx, nz); if (nl < 1e-9) return; px = nx / nl; pz = nz / nl; depth = r;
      } else { if (hl < 0.35 * d) return; px = hx / hl; pz = hz / hl; }
      if (depth > deep) { deep = depth; o.x = px * depth; o.z = pz * depth; o.name = sets[setOf[k]].name; }
    });
    o.depth = deep;
    return o;
  }
  /** A ball at p of radius r: the push { x, y, z } out of the surface it is deepest into, that surface's normal (nx, ny, nz),
   *  the depth, how many triangles it touches and whose the deepest is. The push is along the line from the closest point to
   *  the centre, which is right while the centre is outside. Give `from` (where the centre was last, outside) and a centre
   *  that has passed through a face is pushed back to the side it came from. */
  function sphere(p, r, { mask = SOLID, out = null, from = null } = {}) {
    const o = out ?? {}; o.x = o.y = o.z = 0; o.nx = 0; o.ny = 1; o.nz = 0; o.depth = 0; o.count = 0; o.name = '';
    if (!ready) return o;
    const [x, y, z] = xyz(p), T = tree.tris, F = from ? xyz(from) : null;
    let deep = 0;
    boxBVH(tree, x - r, y - r, z - r, x + r, y + r, z + r, k => {
      if ((flagOf[k] & mask) === 0) return;
      closestOnTri(T, k, x, y, z, cq);
      const hx = x - cq[0], hy = y - cq[1], hz = z - cq[2], d = Math.hypot(hx, hy, hz); if (d >= r && !F) return;
      const q = 9 * k, e1x = T[q + 3] - T[q], e1y = T[q + 4] - T[q + 1], e1z = T[q + 5] - T[q + 2], e2x = T[q + 6] - T[q], e2y = T[q + 7] - T[q + 1], e2z = T[q + 8] - T[q + 2];
      let fx = e1y * e2z - e1z * e2y, fy = e1z * e2x - e1x * e2z, fz = e1x * e2y - e1y * e2x; const fl = Math.hypot(fx, fy, fz) || 1; fx /= fl; fy /= fl; fz /= fl;
      let nx, ny, nz, depth = r - d;
      // which side of the face's plane the centre came from, and whether it is now on the other side (through the face)
      const was = F ? (F[0] - cq[0]) * fx + (F[1] - cq[1]) * fy + (F[2] - cq[2]) * fz : 0, is = hx * fx + hy * fy + hz * fz;
      if (F && was * is < 0 && segmentMeetsTri(T, k, F, [x, y, z])) {   // it went through this triangle on the way here
        const s = was > 0 ? 1 : -1; nx = fx * s; ny = fy * s; nz = fz * s; depth = r + Math.abs(is);
      } else {
        if (d >= r) return;
        if (d > 1e-9) { nx = hx / d; ny = hy / d; nz = hz / d; }
        else { const s = F ? (was < 0 ? -1 : 1) : (fy < 0 ? -1 : 1); nx = fx * s; ny = fy * s; nz = fz * s; }      // on the face: back where it came from, or up
      }
      o.count++;
      if (depth > deep) { deep = depth; o.nx = nx; o.ny = ny; o.nz = nz; o.x = nx * depth; o.y = ny * depth; o.z = nz * depth; o.name = sets[setOf[k]].name; }
    });
    o.depth = deep;
    return o;
  }
  /** The closest point of a set in mask within maxDist of p: { distance, point, normal (toward p), name } or null. */
  function nearest(p, maxDist = Infinity, mask = ALL) {
    if (!ready) return null;
    const [x, y, z] = xyz(p), T = tree.tris, { bounds, links } = tree;
    let best = maxDist * maxDist, bk = -1; const bq = [0, 0, 0];
    const stack = [0];
    const boxD2 = j => { const b = 6 * j, dx = Math.max(bounds[b] - x, 0, x - bounds[b + 3]), dy = Math.max(bounds[b + 1] - y, 0, y - bounds[b + 4]), dz = Math.max(bounds[b + 2] - z, 0, z - bounds[b + 5]); return dx * dx + dy * dy + dz * dz; };
    while (stack.length) {
      const node = stack.pop(); if (boxD2(node) > best) continue;
      const l = links[2 * node];
      if (l >= 0) { const r = links[2 * node + 1], dl = boxD2(l), dr = boxD2(r); if (dl < dr) stack.push(r, l); else stack.push(l, r); continue; }
      for (let k = -l - 1, end = k + links[2 * node + 1]; k < end; k++) {
        if ((flagOf[k] & mask) === 0) continue;
        closestOnTri(T, k, x, y, z, cq);
        const d2 = (x - cq[0]) ** 2 + (y - cq[1]) ** 2 + (z - cq[2]) ** 2;
        if (d2 <= best) { best = d2; bk = k; bq[0] = cq[0]; bq[1] = cq[1]; bq[2] = cq[2]; }
      }
    }
    if (bk < 0) return null;
    const d = Math.sqrt(best), n = d > 1e-12 ? [(x - bq[0]) / d, (y - bq[1]) / d, (z - bq[2]) / d] : [0, 1, 0];
    return { distance: d, point: bq, normal: n, name: sets[setOf[bk]].name, tri: bk };
  }
  /** The triangles of the sets in mask (all by default), optionally only those whose boxes meet box [[x0, y0, z0], [x1, y1, z1]]:
   *  { positions: Float32Array, indices: Uint32Array, count } (a triangle soup: for a physics engine's static mesh, say). */
  function triangles({ mask = ALL, box = null } = {}) {
    if (!ready) return { positions: new Float32Array(0), indices: new Uint32Array(0), count: 0 };
    const T = tree.tris, keep = [];
    if (box) boxBVH(tree, box[0][0], box[0][1], box[0][2], box[1][0], box[1][1], box[1][2], k => { if (flagOf[k] & mask) keep.push(k); });
    else for (let k = 0; k < flagOf.length; k++) if (flagOf[k] & mask) keep.push(k);
    const positions = new Float32Array(keep.length * 9), indices = new Uint32Array(keep.length * 3);
    keep.forEach((k, i) => { positions.set(T.subarray(9 * k, 9 * k + 9), 9 * i); indices[3 * i] = 3 * i; indices[3 * i + 1] = 3 * i + 1; indices[3 * i + 2] = 3 * i + 2; });
    return { positions, indices, count: keep.length };
  }

  return {
    add, addObject, build, buildNow, ray, raycast, down, capsule, sphere, nearest, triangles, stats, sets,
    /** the tree itself (tris, bounds, links, nodes, order) and each triangle's set and flags, for code that walks it */
    get tree() { return tree; }, get setOf() { return setOf; }, get flagOf() { return flagOf; },
    get ready() { return ready; }, get timing() { return timing; }, set timing(v) { timing = !!v; },
  };
}
