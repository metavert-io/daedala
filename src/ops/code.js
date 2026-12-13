// What user code (wrangle, fieldwrangle) gets: helpers, and a view of the node's other inputs.
import { fail } from '../errors.js';
import { perlin3, fbm3, cellular3, hash01, perlinTile, cellularTile } from '../rand.js';
import { curveQuery, meshQuery } from '../geo/query.js';
import { makeKit } from '../geo/kit.js';

// The one field an op works on: named, or the only one.
export function pickField(ctx, g, name) {
  if (name) {
    if (!g.fields.has(name)) ctx.fail('missing_field', `There is no field '${name}'.`, { hint: `Fields here: ${[...g.fields.keys()].join(', ') || 'none'}.` });
    return [name, g.fields.get(name)];
  }
  if (g.fields.size !== 1) ctx.fail(g.fields.size ? 'ambiguous_field' : 'missing_field', g.fields.size ? `The input has ${g.fields.size} fields; say which with field: '...'.` : 'The input has no field.', { hint: g.fields.size ? `Fields: ${[...g.fields.keys()].join(', ')}.` : 'Make one with g.heightfield(...).' });
  return [...g.fields][0];
}

// Bilinear interpolation between cell centres; positions outside the field are an error.
export function sampler(f, ctx) {
  const [nx, nz] = f.dims, [ox, , oz] = f.origin, dx = f.dx;
  return (x, z) => {
    if (x < ox || x > ox + nx * dx || z < oz || z > oz + nz * dx) ctx.fail('outside_field', `(${x}, ${z}) is outside the field (x ${ox}..${ox + nx * dx}, z ${oz}..${oz + nz * dx}).`);
    const fx = Math.min(Math.max((x - ox) / dx - 0.5, 0), nx - 1), fz = Math.min(Math.max((z - oz) / dx - 0.5, 0), nz - 1);
    const i0 = Math.min(Math.floor(fx), Math.max(nx - 2, 0)), k0 = Math.min(Math.floor(fz), Math.max(nz - 2, 0));
    const i1 = Math.min(i0 + 1, nx - 1), k1 = Math.min(k0 + 1, nz - 1), tx = fx - i0, tz = fz - k0;
    return d => (d[k0 * nx + i0] * (1 - tx) + d[k0 * nx + i1] * tx) * (1 - tz) + (d[k1 * nx + i0] * (1 - tx) + d[k1 * nx + i1] * tx) * tz;
  };
}

const f64 = new Float64Array(1), u32 = new Uint32Array(f64.buffer);

// Helpers handed to field code (and documented in its settings). noise is Perlin noise around 0.5, in 0..1.
export function codeHelpers(seed) {
  const smooth = (a, b, x) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };
  return {
    noise: (x, y, z) => 0.5 + 0.5 * perlin3(x, y, z, seed),
    // rand(i, k): per element; randf(x): any number hashed to [0, 1)
    randf: x => { f64[0] = x; return hash01(seed, u32[0], u32[1]); },
    fbm: (x, y, z, octaves = 4, gain = 0.5) => fbm3(x, y, z, { seed, octaves, gain }),
    cellular: (x, y, z, jitter = 0.9) => cellular3(x, y, z, jitter, seed),
    rand: (i, k = 0) => hash01(seed, i, k),
    smooth, lerp: (a, b, t) => a + (b - a) * t, clamp: (x, a, b) => Math.min(Math.max(x, a), b),
    // curl(x, y, z): divergence-free swirl [x, y, z] (magnitude about 0.8 on average): the curl of a vector potential made of
    // the same noise as noise() (0..1)
    curl: (x, y, z) => curl3(x, y, z, seed).map(v => v * 0.5),
    // spline(points, step): points every `step` metres along a Catmull-Rom curve through [[x, y, z], ...]
    spline,
    quat: QUAT,
    // seamless tiles: u and v in tiles (0..1 is one tile; the pattern repeats exactly every whole tile), nu x nv lattice cells
    // to a tile (whole numbers; unequal ones stretch the pattern, as bark along a trunk). tnoise is 0..1 like noise, tfbm
    // around 0 like fbm (each octave doubles the cells, so it still repeats), tcellular is cellular's [d1, d2, id] in cells.
    // Warp the lookup by another tile noise and it still repeats.
    tnoise: (u, v, nu, nv, w = 0) => 0.5 + 0.5 * perlinTile(u * nu, v * nv, w, Math.max(1, Math.round(nu)), Math.max(1, Math.round(nv)), seed),
    tfbm: (u, v, nu, nv, octaves = 4, gain = 0.5, w = 0) => {
      let sum = 0, amp = 1, norm = 0;
      for (let o = 0; o < octaves; o++) { const a = Math.max(1, Math.round(nu)) << o, b = Math.max(1, Math.round(nv)) << o; sum += amp * perlinTile(u * a, v * b, w * (1 << o), a, b, (seed + o * 1013) | 0); norm += amp; amp *= gain; }
      return sum / norm;
    },
    tcellular: (u, v, nu, nv, jitter = 0.9) => { const a = Math.max(1, Math.round(nu)), b = Math.max(1, Math.round(nv)); return cellularTile(u * a, v * b, a, b, jitter, seed); },
    // kit: a modelling kit (src/geo/kit.js): kit.mesh() to build polygons with materials, parts, corner uvs and tags, and shapes
    // to start from (rbox, beam, lathe, tube, prism, loft, ellipsoid, stone, culm, lashing, knot); generate takes the mesh back
    kit: makeKit(seed),
  };
}

function curl3(x, y, z, seed) {
  const e = 1e-3, a = (x, y, z) => perlin3(x, y, z, seed), b = (x, y, z) => perlin3(x + 31.4, y + 47.2, z + 12.9, seed), c = (x, y, z) => perlin3(x - 19.1, y + 5.3, z + 77.7, seed);
  const d = (f, dx, dy, dz) => (f(x + dx, y + dy, z + dz) - f(x - dx, y - dy, z - dz)) / (2 * e);
  return [d(c, 0, e, 0) - d(b, 0, 0, e), d(a, 0, 0, e) - d(c, e, 0, 0), d(b, e, 0, 0) - d(a, 0, e, 0)];
}

// Catmull-Rom through the control points (the ends extended by reflection), resampled every `step` metres from the start.
function spline(ctrl, step) {
  const c = [ctrl[0].map((v, k) => 2 * v - ctrl[1][k]), ...ctrl, ctrl[ctrl.length - 1].map((v, k) => 2 * v - ctrl[ctrl.length - 2][k])], dense = [];
  for (let i = 1; i < c.length - 2; i++) for (let j = 0; j < 40; j++) {
    const t = j / 40, t2 = t * t, t3 = t2 * t, [p0, p1, p2, p3] = [c[i - 1], c[i], c[i + 1], c[i + 2]];
    dense.push([0, 1, 2].map(k => 0.5 * (2 * p1[k] + (-p0[k] + p2[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3)));
  }
  dense.push(c[c.length - 2].slice());
  const out = [];
  let acc = 0, next = 0;
  for (let i = 0; i < dense.length; i++) {
    if (i > 0) {
      const a = dense[i - 1], b = dense[i], L = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      while (next <= acc + L && L > 0) { const t = (next - acc) / L; out.push([0, 1, 2].map(k => a[k] + (b[k] - a[k]) * t)); next += step; }
      acc += L;
    } else { out.push(dense[0].slice()); next = step; }
  }
  return out;
}

// Quaternions as [x, y, z, w].
const QUAT = {
  mul: (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]],
  // a turn of `rad` radians about an axis (any length)
  axis: (ax, ay, az, rad) => { const l = Math.hypot(ax, ay, az) || 1, s = Math.sin(rad / 2); return [ax / l * s, ay / l * s, az / l * s, Math.cos(rad / 2)]; },
  // the shortest turn taking +y to the unit vector (nx, ny, nz)
  fromUp: (nx, ny, nz) => { const ax = nz, az = -nx, s = Math.hypot(ax, az); return s < 1e-9 ? (ny > 0 ? [0, 0, 0, 1] : [1, 0, 0, 0]) : QUAT.axis(ax, 0, az, Math.atan2(s, ny)); },
  // v turned by q
  rotate: (q, v) => { const [x, y, z, w] = q, [vx, vy, vz] = v, tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx); return [vx + w * tx + y * tz - z * ty, vy + w * ty + z * tx - x * tz, vz + w * tz + x * ty - y * tx]; },
};

// What field code sees of another input: its points and attributes, and curve queries (built on first use).
export function inputView(g) {
  let q = null, m = null;
  const query = () => (q ??= curveQuery(g)), mesh = () => (m ??= meshQuery(g));
  return {
    geo: g, n: g.pointCount, P: g.pointCount ? g.P : new Float32Array(0),
    attr: name => g.points.data(name),
    nearest: (x, y, z) => query().nearest(x, y, z),
    inside: (x, z) => query().inside(x, z),
    // the first hit of the ray origin + t * dir, t in [0, 1], on this input's polygons: { t, x, y, z, prim } or null
    intersect: (ox, oy, oz, dx, dy, dz) => mesh().intersect(ox, oy, oz, dx, dy, dz),
    // a layer of this input's height field (its only one, or the one named), bilinear between cell centres
    sample(layer, x, z, field) {
      const f = field ? g.fields.get(field) : g.fields.size === 1 ? [...g.fields.values()][0] : null;
      if (!f) fail('missing_field', field ? `This input has no field '${field}'.` : `This input has ${g.fields.size} fields; name one: sample(layer, x, z, field).`);
      const d = f.layer(layer), at = sampler(f, { fail });
      return at(x, z)(d);
    },
  };
}


// input(k) for code with extra inputs; names the helpers so settings can refuse them as attribute or layer names
export function inputsFor(ctx, others) {
  const views = others.map(inputView);
  return k => { if (!Number.isInteger(k) || k < 1 || k > views.length) ctx.fail('bad_input', `input(${k}) does not exist: this node has ${views.length} extra input${views.length === 1 ? '' : 's'} (1..${views.length}).`); return views[k - 1]; };
}
export const HELPER_NAMES = ['noise', 'randf', 'fbm', 'cellular', 'rand', 'smooth', 'lerp', 'clamp', 'curl', 'spline', 'quat', 'tnoise', 'tfbm', 'tcellular', 'kit', 'input', 'params', 'detail', 'n'];
