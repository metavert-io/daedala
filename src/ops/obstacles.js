// Solid cells for the grid solvers (smoke, liquid): the cells of a box that obstacles fill. A height field's cells below its
// height layer are solid, and so are cells inside closed meshes (the parity of ray crossings upward from the cell centre). A
// signed-distance volume (from the sdf op) can stand in for both: negative is solid.
import { meshQuery } from '../geo/query.js';
import { sampler as fieldSampler } from './code.js';

// obstacles: a Geometry (closed polygons and/or a height field with a height layer, and/or a volume field with an sdf layer)
// -> Float32Array (1 solid, 0 free) per cell, i + nx (j + ny k)
export function solidCells(obstacles, { dims, min, dx, sdf = null }) {
  const [NX, NY, NZ] = dims, NC = NX * NY * NZ, solid = new Float32Array(NC);
  if (!obstacles && !sdf) return solid;
  const cell = (i, j, k) => [min[0] + (i + 0.5) * dx, min[1] + (j + 0.5) * dx, min[2] + (k + 0.5) * dx];
  const hf = obstacles ? [...obstacles.fields.values()].find(f => f.kind === 'height' && f.layers.has('height')) : null;
  const at = hf ? fieldSampler(hf, { fail: () => null }) : null;
  const meshes = obstacles?.primCount ? meshQuery(obstacles) : null;
  // (the ray up from a cell must reach past the meshes' top, or a cell inside one taller than the ray reads as outside: 1 km,
  // doubled until it passes their highest point from the box's floor. Obstacles within 1 km of the floor keep 1 km exactly;
  // past that, doubling scales the ray test's products by a power of two, exactly, so the hits 1 km reached are the same. A
  // ray past the meshes' top meets no more of their tree than one that ends there: no cell costs more for the length)
  let up = 1e3;
  if (meshes) { const P = obstacles.P; let top = -Infinity; for (let i = 1; i < P.length; i += 3) if (P[i] > top) top = P[i]; while (up <= top - min[1] + dx && up < 1e300) up *= 2; }
  const inside = (x, y, z) => { let n = 0, oy = y; for (let t = 0; t < 64; t++) { const h = meshes.intersect(x, oy, z, 0, up, 0); if (!h) break; n++; oy = h.y + 1e-5; } return n % 2 === 1; };
  for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
    const [x, y, z] = cell(i, j, k), id = i + NX * (j + NY * k);
    if (sdf && sdf.distanceAt(x, y, z) < 0) { solid[id] = 1; continue; }
    if (at) { const [ox, , oz] = hf.origin, inF = x >= ox && x <= ox + hf.dims[0] * hf.dx && z >= oz && z <= oz + hf.dims[1] * hf.dx; if (inF && y < at(x, z)(hf.layer('height'))) { solid[id] = 1; continue; } }
    if (meshes && inside(x, y, z)) solid[id] = 1;
  }
  return solid;
}

// A signed distance (m, negative inside) at the cell centres from a solid mask: the distance to the nearest cell of the other
// kind by a chamfer transform (3-4-5 weights, two passes), less half a cell. Rough (within about a tenth of a cell near the
// surface), enough to keep particles out of a solid that has no sdf of its own.
export function sdfFromSolid(solid, [NX, NY, NZ], dx) {
  const N = NX * NY * NZ, BIG = 1e9;
  const dist = inside => {
    const d = new Float32Array(N);
    for (let c = 0; c < N; c++) d[c] = (solid[c] > 0.5) === inside ? BIG : 0;
    const nb = []; for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let e = -1; e <= 1; e++) { const m = Math.abs(a) + Math.abs(b) + Math.abs(e); if (m) nb.push([a, b, e, m === 1 ? 3 : m === 2 ? 4 : 5]); }
    const fwd = nb.filter(([a, b, e]) => e < 0 || (e === 0 && (b < 0 || (b === 0 && a < 0)))), bwd = nb.filter(n => !fwd.includes(n));
    const pass = (list, order) => {
      for (const k of order(NZ)) for (const j of order(NY)) for (const i of order(NX)) {
        const c = i + NX * (j + NY * k); let v = d[c]; if (!v) continue;
        for (const [a, b, e, w] of list) { const ii = i + a, jj = j + b, kk = k + e; if (ii < 0 || jj < 0 || kk < 0 || ii >= NX || jj >= NY || kk >= NZ) continue; const u = d[ii + NX * (jj + NY * kk)] + w; if (u < v) v = u; }
        d[c] = v;
      }
    };
    const up = n => Array.from({ length: n }, (_, q) => q), down = n => Array.from({ length: n }, (_, q) => n - 1 - q);
    pass(fwd, up); pass(bwd, down);
    return d;
  };
  const out = dist(false), inn = dist(true), sd = new Float32Array(N);
  // (cells with nothing of the other kind anywhere stay far: BIG)
  for (let c = 0; c < N; c++) sd[c] = solid[c] > 0.5 ? -(Math.min(inn[c], BIG) / 3 - 0.5) * dx : (Math.min(out[c], BIG) / 3 - 0.5) * dx;
  return sd;
}
