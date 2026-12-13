// Sky visibility by rays, the arithmetic the occlusion op runs for each point or cell, kept apart so worker threads run the
// very same code (and so get the very same numbers): occlude-worker.js runs it over a share of the points.
//
// occluders: [{ bvh: { tris, bounds, links, nodes } (bvh.js), opacity }]; dirs: R cosine-weighted directions round +z;
// o: { rays, distance, bias, soft, seed }. Returns seen(px, py, pz, nx, ny, nz, key) -> the share of sky seen, 0..1, and
// counts the rays tested in counter.rays.
import { rayBVH } from './bvh.js';

export const occlusionHash = (a, b) => { let h = (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca77)) >>> 0; h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d) >>> 0; h ^= h >>> 12; return h / 4294967296; };

export function hemisphere(R) {
  const dirs = new Float64Array(R * 3), golden = Math.PI * (3 - Math.sqrt(5));
  for (let k = 0; k < R; k++) { const r = Math.sqrt((k + 0.5) / R), a = k * golden; dirs[k * 3] = r * Math.cos(a); dirs[k * 3 + 1] = r * Math.sin(a); dirs[k * 3 + 2] = Math.sqrt(Math.max(0, 1 - r * r)); }
  return dirs;
}

export function seenBy(occluders, dirs, o, counter) {
  const R = o.rays, hit = { t: 0, k: -1, u: 0, v: 0 };
  return (px, py, pz, nx, ny, nz, key) => {
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    // a frame round the normal, turned by a hash of the place
    let tx = Math.abs(nx) < 0.9 ? 1 : 0, ty = Math.abs(nx) < 0.9 ? 0 : 1, tz = 0;
    let bx = ny * tz - nz * ty, by = nz * tx - nx * tz, bz = nx * ty - ny * tx; const bl = Math.hypot(bx, by, bz); bx /= bl; by /= bl; bz /= bl;
    tx = by * nz - bz * ny; ty = bz * nx - bx * nz; tz = bx * ny - by * nx;
    const th = occlusionHash(key, o.seed) * 2 * Math.PI, c = Math.cos(th), sn = Math.sin(th);
    const ux = tx * c + bx * sn, uy = ty * c + by * sn, uz = tz * c + bz * sn, vx = bx * c - tx * sn, vy = by * c - ty * sn, vz = bz * c - tz * sn;
    const ox = px + nx * o.bias, oy = py + ny * o.bias, oz = pz + nz * o.bias;
    let sky = 0;
    for (let k = 0; k < R; k++) {
      const a = dirs[k * 3], b = dirs[k * 3 + 1], h = dirs[k * 3 + 2];
      const dx = (ux * a + vx * b + nx * h) * o.distance, dy = (uy * a + vy * b + ny * h) * o.distance, dz = (uz * a + vz * b + nz * h) * o.distance;
      let open = 1;
      for (let q = 0; q < occluders.length; q++) {
        const oc = occluders[q];
        counter.rays++;
        // t in [0, 1]: the direction's length bounds the ray
        if (oc.bvh.nodes && rayBVH(oc.bvh, ox, oy, oz, dx, dy, dz, 0, 1, null, 0, hit) >= 0) open *= 1 - oc.opacity * (o.soft ? 1 - hit.t : 1);
        if (open <= 0) break;
      }
      sky += open;
    }
    return sky / R;
  };
}

// Run seen over queries (7 numbers each: px, py, pz, nx, ny, nz, key) from `from` to `to`, writing out[i].
export function seenRange(seen, Q, out, from, to) {
  for (let i = from; i < to; i++) { const q = i * 7; out[i] = seen(Q[q], Q[q + 1], Q[q + 2], Q[q + 3], Q[q + 4], Q[q + 5], Q[q + 6]); }
}
