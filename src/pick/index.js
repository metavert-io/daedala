// Ray picking over many kinds of thing at once (browser-safe plain JavaScript): a click is a ray from the eye, asked of every
// source; the nearest hit answers. That is hitscan: no projectile, the answer is known the instant the ray is cast.
//
// createPicker({ maxT = 80 }) -> { add(source), remove(source), pick(origin, dir, maxT) -> hit | null, sources }
// hit: { kind, name, t, point: [x, y, z], normal: [x, y, z] (facing the ray), source, ...what the source adds }
// Each source is asked with the nearest t found so far as its limit, so a far source does little work once something near
// has answered; ties go to the source added first. Sources (plain objects; these make them):
//   colliderSource(collider, { mask, kind })   the triangles of a daedala/collide collider (name: the set's name)
//   heightSource({ heightAt, top, classify })  a height field (ground, a bed of pebbles): marched in strides that shrink near the
//                                              ground, then halved down to a millimetre; normal from the slope; classify(x, z, y)
//                                              may rename a hit ({ kind, name }), or return null to keep it as it is
//   planeSource({ y, inside })                 a level surface seen from above (a pond), only where inside(x, z)
//   pointsSource({ positions, radii, names, cell, active })  many small balls (leaf sprays, insects), filed in a grid of cells
//                                              the ray walks (Amanatides and Woo); active(name) leaves out whole groups
//   sphereSource({ center, r })                one ball (center may be a function, for something that moves)
//   customSource({ ray(o, d, tMax) })          anything else: return a t, or { t, normal, name, ...extra }, or null
// Rays: origin and dir as [x, y, z] or { x, y, z }; dir is normalised here.
const V = v => Array.isArray(v) || ArrayBuffer.isView(v) ? { x: v[0], y: v[1], z: v[2] } : { x: v.x, y: v.y, z: v.z };

export function createPicker({ maxT = 80 } = {}) {
  const sources = [];
  function pick(origin, dir, limit = maxT) {
    const o = V(origin), d = V(dir), l = Math.hypot(d.x, d.y, d.z) || 1; d.x /= l; d.y /= l; d.z /= l;
    let best = null, bestT = limit;
    for (const s of sources) {
      if (s.enabled === false) continue;
      const h = s.ray(o, d, bestT);
      if (h == null) continue;
      const t = typeof h === 'number' ? h : h.t;
      if (!(t >= 0) || !(t < bestT) || (best && t >= best.t)) continue;
      const n = typeof h === 'object' && h.normal ? h.normal : [-d.x, -d.y, -d.z];
      best = { ...(typeof h === 'object' ? h : null), kind: (typeof h === 'object' && h.kind) || s.kind, name: (typeof h === 'object' && h.name) || s.name || s.kind, t, point: [o.x + d.x * t, o.y + d.y * t, o.z + d.z * t], normal: n, source: s };
      bestT = t;
    }
    return best;
  }
  return { add(s) { sources.push(s); return s; }, remove(s) { const i = sources.indexOf(s); if (i >= 0) sources.splice(i, 1); }, pick, sources };
}

export function colliderSource(collider, { mask = 4, kind = 'solid' } = {}) {
  const hit = {};
  return { kind, ray(o, d, tMax) { return collider.ray(o.x, o.y, o.z, d.x, d.y, d.z, tMax, mask, hit) ? { t: hit.t, name: hit.name, normal: [hit.nx, hit.ny, hit.nz], tri: hit.tri } : null; } };
}

export function heightSource({ heightAt, top = Infinity, kind = 'ground', name = kind, classify = null, start = 0.05, minStep = 0.03, maxStep = 1.5, stride = 0.45, steps = 300, halvings = 12, eps = 0.03 }) {
  return {
    kind, name,
    ray(o, d, tMax) {
      if (d.y > 0 && o.y > top) return null;                            // above the highest ground and climbing
      let t0 = 0, t = start;
      for (let i = 0; i < steps && t < tMax; i++) {
        const y = o.y + d.y * t, g = heightAt(o.x + d.x * t, o.z + d.z * t);
        if (y < g) {
          let a = t0, b = t;
          for (let k = 0; k < halvings; k++) { const m = (a + b) / 2; if (o.y + d.y * m < heightAt(o.x + d.x * m, o.z + d.z * m)) b = m; else a = m; }
          if (b > tMax) return null;
          const x = o.x + d.x * b, z = o.z + d.z * b, gx = heightAt(x + eps, z) - heightAt(x - eps, z), gz = heightAt(x, z + eps) - heightAt(x, z - eps), L = Math.hypot(gx, 2 * eps, gz);
          const h = { t: b, normal: [-gx / L, 2 * eps / L, -gz / L] };
          const c = classify?.(x, z, o.y + d.y * b); if (c) Object.assign(h, c);
          return h;
        }
        t0 = t; t += Math.max(minStep, Math.min((y - g) * stride, maxStep));   // the higher above the ground, the longer the stride
      }
      return null;
    },
  };
}

export function planeSource({ y, inside = () => true, kind = 'plane', name = kind, twoSided = false }) {
  return {
    kind, name,
    ray(o, d, tMax) {
      const level = typeof y === 'function' ? y() : y;
      if (Math.abs(d.y) < 1e-4 || (!twoSided && !(d.y < 0 && o.y > level))) return null;
      const t = (level - o.y) / d.y; if (t < 0 || t > tMax) return null;
      return inside(o.x + d.x * t, o.z + d.z * t) ? { t, normal: [0, o.y > level ? 1 : -1, 0] } : null;
    },
  };
}

export function sphereSource({ center, r, kind = 'sphere', name = kind }) {
  return {
    kind, name,
    ray(o, d, tMax) {
      const c = typeof center === 'function' ? center() : center; if (!c) return null;
      const cx = c.x ?? c[0], cy = c.y ?? c[1], cz = c.z ?? c[2], px = cx - o.x, py = cy - o.y, pz = cz - o.z, along = px * d.x + py * d.y + pz * d.z, off2 = px * px + py * py + pz * pz - along * along;
      if (along <= 0 || off2 >= r * r) return null;
      const t = along - Math.sqrt(r * r - off2); if (t < 0 || t > tMax) return null;
      const hx = o.x + d.x * t - cx, hy = o.y + d.y * t - cy, hz = o.z + d.z * t - cz;
      return { t, normal: [hx / r, hy / r, hz / r] };
    },
  };
}

export function customSource({ ray, kind = 'custom', name = kind }) { return { kind, name, ray }; }

export function pointsSource({ positions, radii = 0.1, names = null, kind = 'points', cell = 0.5, active = null }) {
  const n = (positions.length / 3) | 0, cells = new Map(), R = new Float32Array(n), fb = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  const keyOf = (i, j, k) => ((i + 1024) * 2048 + (j + 1024)) * 2048 + (k + 1024);
  for (let i = 0; i < n; i++) {
    const x = positions[3 * i], y = positions[3 * i + 1], z = positions[3 * i + 2], r = typeof radii === 'number' ? radii : radii[i]; R[i] = r;
    fb[0] = Math.min(fb[0], x - r); fb[1] = Math.min(fb[1], y - r); fb[2] = Math.min(fb[2], z - r); fb[3] = Math.max(fb[3], x + r); fb[4] = Math.max(fb[4], y + r); fb[5] = Math.max(fb[5], z + r);
    for (let a = Math.floor((x - r) / cell); a <= Math.floor((x + r) / cell); a++) for (let b = Math.floor((y - r) / cell); b <= Math.floor((y + r) / cell); b++) for (let e = Math.floor((z - r) / cell); e <= Math.floor((z + r) / cell); e++) {
      const key = keyOf(a, b, e); let list = cells.get(key); if (!list) cells.set(key, list = []); list.push(i);
    }
  }
  const nameOf = i => names == null ? kind : typeof names === 'string' ? names : names[i];
  const on = new Map();
  return {
    kind, count: n,
    ray(o, d, tMax) {
      if (!n) return null;
      // clip the ray to the box that holds every ball
      let t0 = 0, t1 = tMax;
      for (let a = 0; a < 3; a++) {
        const oa = a === 0 ? o.x : a === 1 ? o.y : o.z, da = a === 0 ? d.x : a === 1 ? d.y : d.z;
        if (Math.abs(da) < 1e-9) { if (oa < fb[a] || oa > fb[a + 3]) return null; continue; }
        let u = (fb[a] - oa) / da, v = (fb[a + 3] - oa) / da; if (u > v) { const w = u; u = v; v = w; } if (u > t0) t0 = u; if (v < t1) t1 = v; if (t0 > t1) return null;
      }
      on.clear();
      // walk the cells the ray crosses
      const px = o.x + d.x * t0, py = o.y + d.y * t0, pz = o.z + d.z * t0;
      let i = Math.floor(px / cell), j = Math.floor(py / cell), k = Math.floor(pz / cell);
      const si = d.x > 0 ? 1 : -1, sj = d.y > 0 ? 1 : -1, sk = d.z > 0 ? 1 : -1;
      const dxi = Math.abs(d.x) > 1e-9 ? cell / Math.abs(d.x) : Infinity, dyi = Math.abs(d.y) > 1e-9 ? cell / Math.abs(d.y) : Infinity, dzi = Math.abs(d.z) > 1e-9 ? cell / Math.abs(d.z) : Infinity;
      let tx = dxi === Infinity ? Infinity : t0 + ((d.x > 0 ? (i + 1) * cell - px : px - i * cell) / Math.abs(d.x));
      let ty = dyi === Infinity ? Infinity : t0 + ((d.y > 0 ? (j + 1) * cell - py : py - j * cell) / Math.abs(d.y));
      let tz = dzi === Infinity ? Infinity : t0 + ((d.z > 0 ? (k + 1) * cell - pz : pz - k * cell) / Math.abs(d.z));
      let best = Infinity, bestId = -1;
      for (let guard = 0; guard < 4096; guard++) {
        const list = cells.get(keyOf(i, j, k));
        if (list) for (let q = 0; q < list.length; q++) {
          const id = list[q];
          if (active) { const nm = nameOf(id); let ok = on.get(nm); if (ok === undefined) { ok = !!active(nm); on.set(nm, ok); } if (!ok) continue; }
          const ax = positions[3 * id] - o.x, ay = positions[3 * id + 1] - o.y, az = positions[3 * id + 2] - o.z, along = ax * d.x + ay * d.y + az * d.z; if (along < 0 || along > tMax + R[id]) continue;
          const off2 = ax * ax + ay * ay + az * az - along * along, r2 = R[id] * R[id]; if (off2 > r2) continue;
          const th = Math.max(along - Math.sqrt(r2 - off2), 0); if (th < best) { best = th; bestId = id; }
        }
        const tNext = Math.min(tx, ty, tz); if (best <= tNext || tNext > t1) break;      // the nearest hit lies in a cell already seen
        if (tx <= ty && tx <= tz) { i += si; tx += dxi; } else if (ty <= tz) { j += sj; ty += dyi; } else { k += sk; tz += dzi; }
      }
      if (bestId < 0 || best > tMax) return null;
      return { t: best, name: nameOf(bestId), index: bestId };
    },
  };
}
