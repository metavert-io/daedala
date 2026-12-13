// Signed distance volumes, read: the distance (metres, negative inside) and the surface normal anywhere in or near a volume
// the sdf op made (a closed mesh, a height field, or both). The same lookups run on the CPU (bakes, tests, a page's own
// steering) and in three.js TSL (compute passes and shaders: boids keeping off the rock, strands and particles kept out of
// it, a flow solver's solid cells). Trilinear between cell centres, as the op samples; outside the box, the value at the
// nearest point of the box plus the distance to it (so things far away read as far away).
//
// createSdf({ data: Float32Array, dims: [nx, ny, nz], origin: [x, y, z] (the box's corner), dx })
// -> { distanceAt(x, y, z), normalAt(x, y, z), inside(x, y, z), tsl: { buffer, distance(p), normal(p) } }
// fromField(field) takes a volume Field (or { dims, origin, dx, layers }) and its 'sdf' layer.
import { float, int, vec3, instancedArray, clamp, floor, mix, length, normalize } from 'three/tsl';

export function createSdf({ data, dims, origin, dx }) {
  const [NX, NY, NZ] = dims;
  if (!(data instanceof Float32Array) || data.length !== NX * NY * NZ) throw new Error(`createSdf: data must be a Float32Array of ${NX * NY * NZ} values`);
  const lo = origin, hi = [origin[0] + NX * dx, origin[1] + NY * dx, origin[2] + NZ * dx];
  const at = (i, j, k) => data[i + NX * (j + NY * k)];
  // trilinear between cell centres, the position clamped into the box
  function distanceAt(x, y, z) {
    const cx = Math.min(Math.max(x, lo[0]), hi[0]), cy = Math.min(Math.max(y, lo[1]), hi[1]), cz = Math.min(Math.max(z, lo[2]), hi[2]);
    const out = Math.hypot(x - cx, y - cy, z - cz);
    const fx = Math.min(Math.max((cx - lo[0]) / dx - 0.5, 0), NX - 1), fy = Math.min(Math.max((cy - lo[1]) / dx - 0.5, 0), NY - 1), fz = Math.min(Math.max((cz - lo[2]) / dx - 0.5, 0), NZ - 1);
    const i = Math.min(Math.floor(fx), Math.max(NX - 2, 0)), j = Math.min(Math.floor(fy), Math.max(NY - 2, 0)), k = Math.min(Math.floor(fz), Math.max(NZ - 2, 0));
    const i1 = Math.min(i + 1, NX - 1), j1 = Math.min(j + 1, NY - 1), k1 = Math.min(k + 1, NZ - 1), tx = fx - i, ty = fy - j, tz = fz - k;
    const l = (jj, kk) => at(i, jj, kk) * (1 - tx) + at(i1, jj, kk) * tx;
    return (l(j, k) * (1 - ty) + l(j1, k) * ty) * (1 - tz) + (l(j, k1) * (1 - ty) + l(j1, k1) * ty) * tz + out;
  }
  // the gradient by central differences over a cell, normalised (pointing out of the solid)
  function normalAt(x, y, z) {
    const e = dx * 0.5, g = [distanceAt(x + e, y, z) - distanceAt(x - e, y, z), distanceAt(x, y + e, z) - distanceAt(x, y - e, z), distanceAt(x, y, z + e) - distanceAt(x, y, z - e)];
    const L = Math.hypot(...g) || 1;
    return g.map(v => v / L);
  }
  let tsl = null;
  const nodes = () => {
    if (tsl) return tsl;
    const buffer = instancedArray(data, 'float').toReadOnly();
    const fetch = (i, j, k) => buffer.element(i.add(j.mul(NX)).add(k.mul(NX * NY)));
    const distance = p => {
      const c = clamp(p, vec3(...lo), vec3(...hi)), out = length(p.sub(c));
      const g = c.sub(vec3(...lo)).div(dx).sub(0.5), f = floor(g);
      const i0 = clamp(int(f.x), 0, Math.max(NX - 2, 0)), j0 = clamp(int(f.y), 0, Math.max(NY - 2, 0)), k0 = clamp(int(f.z), 0, Math.max(NZ - 2, 0));
      const i1 = i0.add(1).min(NX - 1), j1 = j0.add(1).min(NY - 1), k1 = k0.add(1).min(NZ - 1);
      const tx = clamp(g.x.sub(float(i0)), 0, 1), ty = clamp(g.y.sub(float(j0)), 0, 1), tz = clamp(g.z.sub(float(k0)), 0, 1);
      const l = (jj, kk) => mix(fetch(i0, jj, kk), fetch(i1, jj, kk), tx);
      return mix(mix(l(j0, k0), l(j1, k0), ty), mix(l(j0, k1), l(j1, k1), ty), tz).add(out);
    };
    const normal = p => {
      const e = dx * 0.5;
      const g = vec3(distance(p.add(vec3(e, 0, 0))).sub(distance(p.sub(vec3(e, 0, 0)))), distance(p.add(vec3(0, e, 0))).sub(distance(p.sub(vec3(0, e, 0)))), distance(p.add(vec3(0, 0, e))).sub(distance(p.sub(vec3(0, 0, e)))));
      return normalize(g.add(vec3(0, 1e-7, 0)));
    };
    return (tsl = { buffer, distance, normal });
  };
  return {
    dims: [NX, NY, NZ], origin: lo.slice(), dx, box: [lo.slice(), hi], data,
    distanceAt, normalAt, inside: (x, y, z) => distanceAt(x, y, z) < 0,
    get tsl() { return nodes(); },
  };
}

export function fromField(f, layer = 'sdf') {
  const data = f.layers instanceof Map ? f.layers.get(layer) : f.layers[layer];
  if (!data) throw new Error(`fromField: the field has no '${layer}' layer`);
  return createSdf({ data, dims: f.dims, origin: f.origin, dx: f.dx });
}
