// The figure: a person sitting on the sand, knees drawn up and arms round them, face turned into the wind. It is blocked in
// from SDF-style shapes hung on a skeleton (round cones from joint to joint, ellipsoids for the trunk, head, calves, hands
// and feet), then joined into one smooth closed surface by two voxel remeshes: the first grows the union by FILLET, the
// second shrinks it back, which leaves rounded fillets where limbs meet (a closing).
//
//   daedala test scenes/figure.ts
//   daedala render scenes/figure.ts figure --view persp
import { graph } from 'daedala';
import { FIGURE_SCALE, FIGURE_SHAPES } from './lib.ts';

const VOXEL = 0.008, FILLET = 0.03;

export function buildFigure(g: any) {
  return g.once('figure', () => {
    // every shape a closed mesh of its own: remesh measures each piece on its own and keeps the least distance (a union)
    const blocks = g.generate('blocks', {
      params: { shapes: FIGURE_SHAPES, scale: FIGURE_SCALE },
      code: ({ params: p }: any) => {
        const P: number[] = [], polys: number[][] = [];
        const norm = (v: number[]) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
        const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
        // a surface of revolution round axis w through o: profile [[along, radius], ...] from one pole to the other
        const revolve = (o: number[], w: number[], prof: number[][], seg: number, squash: number[] = [1, 1]) => {
          const ref = Math.abs(w[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
          const u = norm(cross(ref, w)), v = cross(w, u), base = P.length / 3;
          const at = (a: number, r: number, k: number) => {
            const t = k / seg * Math.PI * 2, cu = Math.cos(t) * r * squash[0], sv = Math.sin(t) * r * squash[1];
            P.push(o[0] + w[0] * a + u[0] * cu + v[0] * sv, o[1] + w[1] * a + u[1] * cu + v[1] * sv, o[2] + w[2] * a + u[2] * cu + v[2] * sv);
          };
          at(prof[0][0], 0, 0);                                      // first pole
          for (let j = 1; j < prof.length - 1; j++) for (let k = 0; k < seg; k++) at(prof[j][0], prof[j][1], k);
          at(prof[prof.length - 1][0], 0, 0);                        // last pole
          const rings = prof.length - 2, ring = (j: number, k: number) => base + 1 + j * seg + (k % seg), last = base + 1 + rings * seg;
          for (let k = 0; k < seg; k++) polys.push([base, ring(0, k + 1), ring(0, k)]);
          for (let j = 0; j < rings - 1; j++) for (let k = 0; k < seg; k++) polys.push([ring(j, k), ring(j, k + 1), ring(j + 1, k + 1), ring(j + 1, k)]);
          for (let k = 0; k < seg; k++) polys.push([last, ring(rings - 1, k), ring(rings - 1, k + 1)]);
        };
        const S = p.scale, sc = (v: number[]) => v.map(x => x * S);
        for (const s of p.shapes) {
          if (s.k === 'cone') {
            // a round cone: spheres of radius ra at a and rb at b, joined by the cone tangent to both
            const a = sc(s.a), b = sc(s.b), ra = s.ra * S, rb = s.rb * S;
            const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], L = Math.hypot(d[0], d[1], d[2]), w = norm(d);
            const al = Math.acos(Math.max(-1, Math.min(1, (ra - rb) / L))), prof: number[][] = [];
            for (let j = 0; j <= 10; j++) { const ps = Math.PI - (Math.PI - al) * j / 10; prof.push([ra * Math.cos(ps), ra * Math.sin(ps)]); }
            for (let j = 0; j <= 8; j++) { const ps = al - al * j / 8; prof.push([L + rb * Math.cos(ps), rb * Math.sin(ps)]); }
            revolve(a, w, prof, 20, s.squash ?? [1, 1]);
          } else {
            // an ellipsoid: radii r along (side, up, lateral) of a frame whose up is s.up
            const c = sc(s.c), r = sc(s.r), up = norm(s.up ?? [0, 1, 0]), prof: number[][] = [];
            for (let j = 0; j <= 16; j++) { const ps = Math.PI - Math.PI * j / 16; prof.push([r[1] * Math.cos(ps), Math.sin(ps)]); }
            // revolve a unit circle round up, then squash it to rx, rz in the frame (side = up x lateral)
            const lat = [0, 0, 1], side = norm(cross(up, lat)), lat2 = cross(side, up), base = P.length / 3, seg = 24;
            const at = (a: number, rr: number, k: number) => {
              const t = k / seg * Math.PI * 2, x = Math.cos(t) * rr * r[0], z = Math.sin(t) * rr * r[2];
              P.push(c[0] + up[0] * a + side[0] * x + lat2[0] * z, c[1] + up[1] * a + side[1] * x + lat2[1] * z, c[2] + up[2] * a + side[2] * x + lat2[2] * z);
            };
            at(prof[0][0], 0, 0);
            for (let j = 1; j < prof.length - 1; j++) for (let k = 0; k < seg; k++) at(prof[j][0], prof[j][1], k);
            at(prof[prof.length - 1][0], 0, 0);
            const rings = prof.length - 2, ring = (j: number, k: number) => base + 1 + j * seg + (k % seg), last = base + 1 + rings * seg;
            for (let k = 0; k < seg; k++) polys.push([base, ring(0, k + 1), ring(0, k)]);
            for (let j = 0; j < rings - 1; j++) for (let k = 0; k < seg; k++) polys.push([ring(j, k), ring(j, k + 1), ring(j + 1, k + 1), ring(j + 1, k)]);
            for (let k = 0; k < seg; k++) polys.push([last, ring(rings - 1, k), ring(rings - 1, k + 1)]);
          }
        }
        return { P, polys, closed: true };
      },
    });
    // grow by the fillet radius (one closed surface: the union, its crevices filled), then shrink back to the true size
    const grown = g.remesh('grown', blocks, { mode: 'voxel', voxel: VOXEL, offset: FILLET, iterations: 2, measure: false });
    const skin = g.remesh('skin', grown, { mode: 'voxel', voxel: VOXEL, offset: -FILLET, iterations: 3, smooth: 6, measure: false });
    const figure = g.normal('figure', skin);
    return { blocks, figure };
  });
}

export default graph('figure', g => {
  const { figure } = buildFigure(g);
  const s = FIGURE_SCALE;
  // one closed surface (no open or shared edges), sitting on the ground and about a seated person's size
  g.assert('figure_closed', figure, { expect: ['mesh.openEdges == 0', 'mesh.nonManifoldEdges == 0', 'points > 5000'], values: ['points', 'prims'] });
  g.assert('figure_size', figure, {
    expect: [`within(bbox.min.y, 0, 0.02)`, `within(bbox.size.y, ${0.89 * s}, ${0.06 * s})`, `bbox.size.x > ${0.6 * s}`, `bbox.size.z < ${0.62 * s}`],
    values: ['bbox.min', 'bbox.max', 'bbox.size'],
  });
  g.output(figure);
});
