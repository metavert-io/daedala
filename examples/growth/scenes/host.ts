// The host: a pierced standing figure two metres tall, for the veins to grow over. Blocked in the way a sculptor blocks a
// figure in clay, as soft shapes run into each other: a heavy hip with a heel, and a limb that rises from it, arches over the
// top and comes down into it again, leaving a hole through the middle; a leaning shoulder where the arch turns down; shallow
// scoops pressed into the hip and the shoulder. The shapes are signed distances (ellipsoids, round cones along the limb's
// path) joined by a polynomial smooth minimum (each shape's blend is the width of its fillet where it meets the rest), with
// a slow noise pressed into the surface, found on a 1.1 cm grid (surface nets), made one closed surface by remesh's voxel
// mode, set on its foot and evened out to one-centimetre edges by remesh's isotropic mode: the graph the veins are routed
// over. (A grow-then-shrink pair of voxel remeshes fillets too, but left ridges across the fillets where shapes cross.)
//   daedala test scenes/host.ts
//   daedala render scenes/host.ts host --view persp
import { graph } from 'daedala';

export function buildHost(g: any) {
  return g.once('host', () => {
    const blocked = g.generate('host_blocked', {
      seed: 5,
      params: {
        cell: 0.011, blend: 0.17,   // the grid's cell and the widest blend (m): the grid reaches that far past every shape
        // ellipsoids: [centre, radii, turn about z in degrees, blend]
        lobes: [
          [[-0.02, 0.36, 0.00], [0.54, 0.36, 0.36], 3, 0.17],    // the hip, heavy and low
          [[0.50, 0.17, -0.06], [0.24, 0.17, 0.23], 0, 0.09],    // a heel to the right
          [[0.36, 1.60, -0.05], [0.31, 0.19, 0.22], -36, 0.14],  // the shoulder, where the arch turns down, leaning out
        ],
        // the limb, a closed loop: [x, y, z, radius] round it (a smooth closed curve through them)
        limb: [[0.00, 0.62, 0.04, 0.22], [-0.30, 0.80, 0.12, 0.23], [-0.44, 1.12, 0.17, 0.21], [-0.38, 1.48, 0.13, 0.18], [-0.12, 1.72, 0.04, 0.16],
          [0.20, 1.72, -0.06, 0.16], [0.42, 1.48, -0.13, 0.14], [0.44, 1.12, -0.14, 0.12], [0.30, 0.80, -0.06, 0.16]],
        // pressed in: [centre, radii, blend]
        scoops: [[[-0.24, 0.40, 0.42], [0.20, 0.15, 0.12], 0.08], [[0.30, 1.50, 0.22], [0.15, 0.12, 0.07], 0.06]],
        press: { amplitude: 0.03, frequency: 1.3 },
      },
      code: ({ params: q, noise }) => {
        const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        // Inigo Quilez's ellipsoid bound and round cone (exact)
        const sdEllipsoid = (x, y, z, e) => {
          const qx = (x - e.c[0]) * e.cos + (y - e.c[1]) * e.sin, qy = -(x - e.c[0]) * e.sin + (y - e.c[1]) * e.cos, qz = z - e.c[2], r = e.r;
          const k0 = Math.hypot(qx / r[0], qy / r[1], qz / r[2]), k1 = Math.hypot(qx / (r[0] * r[0]), qy / (r[1] * r[1]), qz / (r[2] * r[2]));
          return k1 > 1e-12 ? k0 * (k0 - 1) / k1 : -Math.min(r[0], r[1], r[2]);
        };
        const sdRoundCone = (p, a, b, r0, r1) => {
          const ba = sub(b, a), l2 = dot(ba, ba), rr = r0 - r1, a2 = l2 - rr * rr, il2 = 1 / Math.max(l2, 1e-12);
          const pa = sub(p, a), y = dot(pa, ba), z = y - l2;
          const xv = [pa[0] * l2 - ba[0] * y, pa[1] * l2 - ba[1] * y, pa[2] * l2 - ba[2] * y], x2 = dot(xv, xv), y2 = y * y * l2, z2 = z * z * l2;
          const k = Math.sign(rr) * rr * rr * x2;
          if (Math.sign(z) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - r1;
          if (Math.sign(y) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - r0;
          return (Math.sqrt(x2 * a2 * il2) + y * rr) * il2 - r0;
        };
        // polynomial smooth minimum and maximum (fillets of width k)
        const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
        const smax = (a, b, k) => -smin(-a, -b, k);
        // the limb's path: a closed Catmull-Rom through its points, 16 steps a span, as round cones
        const L = q.limb, nL = L.length, path = [];
        for (let i = 0; i < nL; i++) {
          const a = L[(i - 1 + nL) % nL], b = L[i], c = L[(i + 1) % nL], d = L[(i + 2) % nL];
          for (let s = 0; s < 16; s++) {
            const t = s / 16, t2 = t * t, t3 = t2 * t;
            path.push([0, 1, 2, 3].map(j => 0.5 * (2 * b[j] + (-a[j] + c[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t2 + (-a[j] + 3 * b[j] - 3 * c[j] + d[j]) * t3)));
          }
        }
        const cones = path.map((p, i) => { const n2 = path[(i + 1) % path.length]; return { a: [p[0], p[1], p[2]], b: [n2[0], n2[1], n2[2]], r0: p[3], r1: n2[3] }; });
        const lobes = q.lobes.map(([c, r, turn, k]) => ({ c, r, k, cos: Math.cos(turn * Math.PI / 180), sin: Math.sin(turn * Math.PI / 180) }));
        const scoops = q.scoops.map(([c, r, k]) => ({ c, r, k, cos: 1, sin: 0 }));
        // the grid round everything
        const h = q.cell, K = q.blend, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        const grow = (c, R) => { for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], c[i] - R); hi[i] = Math.max(hi[i], c[i] + R); } };
        for (const e of lobes) grow(e.c, Math.max(...e.r));
        for (const p of path) grow(p, p[3]);
        for (let i = 0; i < 3; i++) { lo[i] -= K + 3 * h; hi[i] += K + 3 * h; }
        const nx = Math.ceil((hi[0] - lo[0]) / h) + 1, ny = Math.ceil((hi[1] - lo[1]) / h) + 1, nz = Math.ceil((hi[2] - lo[2]) / h) + 1, N = nx * ny * nz;
        const at = (i, j, k) => (k * ny + j) * nx + i, X = i => lo[0] + i * h, Y = j => lo[1] + j * h, Z = k => lo[2] + k * h;
        // each shape measured only in its own box (grown by the blend), the limb's cones by a hard minimum (one smooth tube)
        const FAR = 1, limb = new Float32Array(N).fill(FAR), f = new Float32Array(N);
        const box = (c0, c1, fn) => {
          const i0 = Math.max(0, Math.floor((c0[0] - lo[0]) / h)), i1 = Math.min(nx - 1, Math.ceil((c1[0] - lo[0]) / h));
          const j0 = Math.max(0, Math.floor((c0[1] - lo[1]) / h)), j1 = Math.min(ny - 1, Math.ceil((c1[1] - lo[1]) / h));
          const k0 = Math.max(0, Math.floor((c0[2] - lo[2]) / h)), k1 = Math.min(nz - 1, Math.ceil((c1[2] - lo[2]) / h));
          for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) fn(at(i, j, k), X(i), Y(j), Z(k));
        };
        const m = K + 2 * h;
        for (const c of cones) {
          const R = Math.max(c.r0, c.r1) + m;
          box([0, 1, 2].map(i => Math.min(c.a[i], c.b[i]) - R), [0, 1, 2].map(i => Math.max(c.a[i], c.b[i]) + R), (id, x, y, z) => { const d = sdRoundCone([x, y, z], c.a, c.b, c.r0, c.r1); if (d < limb[id]) limb[id] = d; });
        }
        f.set(limb);
        for (const e of lobes) { const R = Math.max(...e.r) + m; box(e.c.map(v => v - R), e.c.map(v => v + R), (id, x, y, z) => { f[id] = smin(f[id], sdEllipsoid(x, y, z, e), e.k); }); }
        for (const e of scoops) { const R = Math.max(...e.r) + e.k + 2 * h; box(e.c.map(v => v - R), e.c.map(v => v + R), (id, x, y, z) => { f[id] = smax(f[id], -sdEllipsoid(x, y, z, e), e.k); }); }
        // pressed: a slow noise, as a hand pressing the clay
        const pa = q.press.amplitude, pf = q.press.frequency;
        for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const id = at(i, j, k); if (Math.abs(f[id]) < 0.1) f[id] += pa * 2 * (noise(X(i) * pf, Y(j) * pf, Z(k) * pf) - 0.5); }
        // surface nets: a point in every cell the surface crosses (the mean of its edge crossings), a quad across every grid
        // edge it crosses, wound to face outward
        const vid = new Int32Array(N).fill(-1), P = [];
        const E = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
        const corner = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]], v = new Float64Array(8);
        for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
          let inside = 0;
          for (let c = 0; c < 8; c++) { v[c] = f[at(i + corner[c][0], j + corner[c][1], k + corner[c][2])]; if (v[c] < 0) inside++; }
          if (inside === 0 || inside === 8) continue;
          let sx = 0, sy = 0, sz = 0, cnt = 0;
          for (const [a, b] of E) {
            if ((v[a] < 0) === (v[b] < 0)) continue;
            const t = v[a] / (v[a] - v[b]);
            sx += corner[a][0] + (corner[b][0] - corner[a][0]) * t; sy += corner[a][1] + (corner[b][1] - corner[a][1]) * t; sz += corner[a][2] + (corner[b][2] - corner[a][2]) * t; cnt++;
          }
          vid[at(i, j, k)] = P.length / 3;
          P.push(X(i) + sx / cnt * h, Y(j) + sy / cnt * h, Z(k) + sz / cnt * h);
        }
        const polys = [];
        for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
          const f0 = f[at(i, j, k)];
          // along x: the cells round this edge, counter-clockwise seen from +x (y then z)
          if (i < nx - 1 && (f0 < 0) !== (f[at(i + 1, j, k)] < 0)) { const r = [vid[at(i, j - 1, k - 1)], vid[at(i, j, k - 1)], vid[at(i, j, k)], vid[at(i, j - 1, k)]]; polys.push(f0 < 0 ? r : r.reverse()); }
          if (j < ny - 1 && (f0 < 0) !== (f[at(i, j + 1, k)] < 0)) { const r = [vid[at(i - 1, j, k - 1)], vid[at(i - 1, j, k)], vid[at(i, j, k)], vid[at(i, j, k - 1)]]; polys.push(f0 < 0 ? r : r.reverse()); }
          if (k < nz - 1 && (f0 < 0) !== (f[at(i, j, k + 1)] < 0)) { const r = [vid[at(i - 1, j - 1, k)], vid[at(i, j - 1, k)], vid[at(i, j, k)], vid[at(i - 1, j, k)]]; polys.push(f0 < 0 ? r : r.reverse()); }
        }
        return { P, polys };
      },
    });
    // one closed surface (surface nets can pinch where two sheets pass within a cell), then on its foot: the lowest
    // centimetres flattened softly, the middle over the origin, exactly two metres tall
    const closed = g.remesh('host_closed', blocked, { mode: 'voxel', voxel: 0.011, iterations: 0, smooth: 2, measure: false });
    const stood = g.wrangle('host_stood', closed, {
      reads: ['P'], writes: { P: 'f32x3' }, params: { height: 2.0, foot: 0.03 },
      code: ({ n, P, params: q }) => {
        let lo = Infinity, hi = -Infinity, cx = 0, cz = 0;
        for (let i = 0; i < n; i++) { lo = Math.min(lo, P[i * 3 + 1]); hi = Math.max(hi, P[i * 3 + 1]); cx += P[i * 3]; cz += P[i * 3 + 2]; }
        cx /= n; cz /= n;
        const s = q.height / (hi - lo);
        for (let i = 0; i < n; i++) {
          let y = (P[i * 3 + 1] - lo) * s;
          if (y < q.foot) y = q.foot * (y / q.foot) ** 2;
          P[i * 3] = (P[i * 3] - cx) * s; P[i * 3 + 1] = y; P[i * 3 + 2] = (P[i * 3 + 2] - cz) * s;
        }
      },
    });
    // even one-centimetre triangles (the graph the veins are routed over), with point normals
    return g.normal('host', g.remesh('host_even', stood, { mode: 'isotropic', edgeLength: 0.0105, iterations: 4, featureAngle: 180, measure: false }));
  });
}

export default graph('host', g => {
  const host = buildHost(g);
  // one closed surface with one hole through it (genus from the boolean op's clean-up of it)
  const topology = g.boolean('host_topology', [host]);
  g.assert('host_is_closed', host, { expect: ['mesh.openEdges == 0', 'mesh.nonManifoldEdges == 0', 'bbox.size.y > 1.99', 'bbox.size.y < 2.01', 'bbox.size.x > 1.0', 'bbox.size.z > 0.5', 'points > 30000', 'points < 90000'], values: ['points', 'bbox.size'] });
  g.assert('host_pierced', topology, { expect: ['detail.boolean.genus == 1', 'detail.boolean.components == 1'], values: ['detail.boolean'] });
  g.output(host);
});
