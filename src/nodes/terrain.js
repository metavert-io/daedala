// Terrain level of detail and streaming for pages (plain JavaScript; the shader half is a few lines in the page's TSL).
//
// CDLOD (Strugar 2009, "Continuous Distance-Dependent Level of Detail for Rendering Heightmaps"): a quadtree over the ground;
// a node splits while the camera is within K times its size, so nodes grow with distance; every node is drawn with the same
// patch of P x P quads (instanced). Near the far edge of its range a node's odd vertices slide onto its parent's grid
// (morphFactor, morphOffset), so where it meets a coarser neighbour the two edges match: no cracks, no popping. The patch has
// a skirt as a second guard.
//   selectNodes({ root: [x0, z0, size], leaf, K, camera: [x, y, z], heightAt(x, z), maxNodes, visible }) -> Float32Array of
//     (x, z, size, level) per node, level 0 the leaves; visible(x0, z0, x1, z1) -> bool (optional) leaves out the nodes
//     the camera cannot see (and everything under them): pass a frustum test over the node's box (createHeightBounds gives
//     its heights)
//   createHeightBounds(height, nx, nz) -> { range(i0, k0, i1, k1) -> [min, max] }: a min/max pyramid of a height grid, for
//     the boxes of nodes (cells i0..i1, k0..k1, clamped)
//   patchGeometry(P) -> { position, guv (i, k, skirt flag), index } for an instanced patch of P x P quads
//   morphFactor(d, size, K) and morphOffset(i, k, P, size, m): the same formula the vertex shader uses
// Streaming: createTileCache({ produce(key) -> value | Promise, capacity }) keeps what the camera is near (want(keys) each
//   time the view moves), makes what is missing a few at a time, and drops the least recently wanted beyond capacity.
export function selectNodes({ root, leaf, K = 2.2, camera, heightAt = () => 0, maxNodes = 4096, visible = null }) {
  const out = [], [cx, cy, cz] = camera;
  const visit = (x, z, s) => {
    // (a node the camera cannot see is left out with all its children: visible(x0, z0, x1, z1) -> false)
    if (visible && !visible(x, z, x + s, z + s)) return;
    const nx = Math.max(x, Math.min(cx, x + s)), nz = Math.max(z, Math.min(cz, z + s));
    const d = Math.hypot(nx - cx, nz - cz, Math.max(0, cy - heightAt(nx, nz)));
    if (s > leaf && d < K * s && out.length / 4 + 4 <= maxNodes) { const h = s / 2; visit(x, z, h); visit(x + h, z, h); visit(x, z + h, h); visit(x + h, z + h, h); return; }
    out.push(x, z, s, Math.round(Math.log2(s / leaf)));
  };
  visit(root[0], root[1], root[2]);
  return Float32Array.from(out);
}

// how far a vertex at distance d has slid toward its node's parent's grid: 0 within 1.6 K size, 1 at 2 K size
export function createHeightBounds(height, nx, nz) {
  // levels of 2 x 2 min and max, down to one cell
  const levels = [{ w: nx, h: nz, mn: Float32Array.from(height), mx: Float32Array.from(height) }];
  while (levels[levels.length - 1].w > 1 || levels[levels.length - 1].h > 1) {
    const L = levels[levels.length - 1], w = Math.ceil(L.w / 2), h = Math.ceil(L.h / 2), mn = new Float32Array(w * h), mx = new Float32Array(w * h);
    for (let k = 0; k < h; k++) for (let i = 0; i < w; i++) {
      let a = Infinity, b = -Infinity;
      for (let q = 0; q < 2; q++) for (let p = 0; p < 2; p++) { const ii = Math.min(L.w - 1, i * 2 + p), kk = Math.min(L.h - 1, k * 2 + q), c = kk * L.w + ii; a = Math.min(a, L.mn[c]); b = Math.max(b, L.mx[c]); }
      mn[k * w + i] = a; mx[k * w + i] = b;
    }
    levels.push({ w, h, mn, mx });
  }
  return {
    levels,
    // the heights over cells i0..i1, k0..k1 (inclusive): from the level where the span is a few cells (conservative)
    range(i0, k0, i1, k1) {
      i0 = Math.max(0, Math.min(nx - 1, i0)); i1 = Math.max(0, Math.min(nx - 1, i1)); k0 = Math.max(0, Math.min(nz - 1, k0)); k1 = Math.max(0, Math.min(nz - 1, k1));
      const span = Math.max(i1 - i0, k1 - k0) + 1, l = Math.min(levels.length - 1, Math.max(0, Math.floor(Math.log2(span)) - 1)), L = levels[l], f = 2 ** l;
      let a = Infinity, b = -Infinity;
      for (let k = Math.floor(k0 / f); k <= Math.floor(k1 / f); k++) for (let i = Math.floor(i0 / f); i <= Math.floor(i1 / f); i++) { const c = Math.min(L.h - 1, k) * L.w + Math.min(L.w - 1, i); a = Math.min(a, L.mn[c]); b = Math.max(b, L.mx[c]); }
      return [a, b];
    },
  };
}

export const morphFactor = (d, size, K = 2.2) => Math.max(0, Math.min(1, (d - 1.6 * K * size) / (0.4 * K * size)));
// the slide of grid vertex (i, k) of a P x P patch: odd vertices move one quad back toward the even one before them
export const morphOffset = (i, k, P, size, m) => [((i % 2) / P) * size * m, ((k % 2) / P) * size * m];

export function patchGeometry(P) {
  const position = [], guv = [], index = [];
  for (let k = 0; k <= P; k++) for (let i = 0; i <= P; i++) { position.push(0, 0, 0); guv.push(i, k, 0); }
  for (let k = 0; k < P; k++) for (let i = 0; i < P; i++) { const a = k * (P + 1) + i, b = a + 1, c = a + P + 1, d = c + 1; index.push(a, c, b, b, c, d); }
  const ring = []; for (let i = 0; i < P; i++) ring.push([i, 0]); for (let k = 0; k < P; k++) ring.push([P, k]); for (let i = P; i > 0; i--) ring.push([i, P]); for (let k = P; k > 0; k--) ring.push([0, k]);
  const base = (P + 1) * (P + 1);
  ring.forEach(([i, k]) => { position.push(0, 0, 0); guv.push(i, k, 1); });
  for (let r = 0; r < ring.length; r++) { const n = ring.length, a = ring[r][1] * (P + 1) + ring[r][0], b = ring[(r + 1) % n][1] * (P + 1) + ring[(r + 1) % n][0], sa = base + r, sb = base + (r + 1) % n; index.push(a, b, sa, b, sb, sa); }
  return { position: Float32Array.from(position), guv: Float32Array.from(guv), index: Uint32Array.from(index) };
}

export function createTileCache({ produce, capacity = 256, perCall = 4 }) {
  const tiles = new Map(), pending = new Set(); let tick = 0;
  return {
    get size() { return tiles.size; }, get pending() { return pending.size; },
    has: key => tiles.has(key), get: key => tiles.get(key)?.value,
    // keys wanted now, nearest first: makes up to perCall missing ones; returns how many arrived this call
    want(keys) {
      tick++; let made = 0;
      for (const key of keys) {
        const t = tiles.get(key); if (t) { t.used = tick; continue; }
        if (pending.has(key) || made >= perCall) continue;
        const v = produce(key); made++;
        if (v && typeof v.then === 'function') { pending.add(key); v.then(val => { pending.delete(key); tiles.set(key, { value: val, used: tick }); }); }
        else tiles.set(key, { value: v, used: tick });
      }
      // beyond capacity, the least recently wanted go
      if (tiles.size > capacity) [...tiles.entries()].sort((a, b) => a[1].used - b[1].used).slice(0, tiles.size - capacity).forEach(([k]) => tiles.delete(k));
      return made;
    },
    // drop everything not wanted on the last call (a page that keeps only what is near)
    keepOnly(keys) { const s = new Set(keys); for (const k of [...tiles.keys()]) if (!s.has(k)) tiles.delete(k); },
    clear() { tiles.clear(); pending.clear(); },
    entries: () => [...tiles.entries()].map(([k, t]) => [k, t.value]),
  };
}
