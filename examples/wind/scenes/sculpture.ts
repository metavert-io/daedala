// The sculpture in the wind tunnel and its plinth, modelled in Daedala: a band of soft-cornered section drawn along a figure of
// eight that stands on its small loop, the big loop above turning a quarter turn about the vertical as it rises, the two
// strands passing just in front of and behind each other where they cross. Two capped halves of the band (so neither crosses
// itself) are joined into one closed surface by a grow-then-shrink pair of voxel remeshes, which fillets the crossing too; an isotropic remesh evens the triangles out. The plinth is a lathed drum with a rounded rim. Then the sky each
// point sees (occlusion, against the floor too): the page darkens the ambient light by it.
//   daedala test scenes/sculpture.ts
//   daedala render scenes/sculpture.ts model --view persp
import { graph } from 'daedala';

// Where things are (m): y up, the wind along +x, the sculpture's foot at the origin on the plinth.
export const PLINTH = { radius: 0.76, height: 0.08 };
export const FORM = {
  waist: 0.62,                  // height of the crossing
  upper: [2.0, 0.56],           // the big loop: height above the crossing, half width
  lower: [0.56, 0.36],           // the small loop: depth below the crossing, half width
  weave: 0.05,                  // the strands pass this far in front of and behind each other at the crossing
  twist: 50,                    // degrees the form turns about the vertical from the crossing to the top
  yaw: -58,                     // degrees the small loop's plane is turned from the wind
  lean: 0.1,                    // the top leans downstream (m)
};

// A band along a figure of eight (Gerono's lemniscate, its two loops sized apart), one half of it: t from t0 to t1 (radians;
// the full curve is 0..2 pi, the crossing at 0 and pi, the top at pi / 2, the bottom at 3 pi / 2).
const band = ({ kit, params: q }) => {
  const sm = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const top = q.waist + q.upper[0];
  // the centreline in the loops' plane (p across, y up, d out of the plane), before the twist
  const centre = (t: number) => {
    const g = Math.sin(t), h = Math.sin(t) * Math.cos(t), up = sm(-0.3, 0.3, g);
    const H = q.lower[0] + (q.upper[0] - q.lower[0]) * up, W = q.lower[1] + (q.upper[1] - q.lower[1]) * up;
    const y = q.waist + g * H;
    // the strands cross at t = 0 (rising to the right) and t = pi (falling to the right): one passes in front, one behind
    const d = q.weave * Math.cos(t) * Math.exp(-((g / 0.35) ** 2)) + q.lean * sm(q.waist, top, y) ** 2;
    return [2 * h * W, y, d];
  };
  // the section's half sizes: across the band in its plane (a) and through it (b)
  const section = (y: number) => {
    const u = Math.min(1, Math.max(0, (y - q.waist) / q.upper[0]));
    const lowr = 1 - sm(q.waist - 0.25, q.waist + 0.1, y);   // 1 on the small loop
    const a = 0.11 + 0.15 * Math.sin(Math.PI * Math.min(1, u * 1.15)) ** 0.9 * (1 - 0.4 * u), b = 0.066 + 0.012 * (1 - u);
    const foot = 0.035 * Math.exp(-(((y - (q.waist - q.lower[0])) / 0.1) ** 2));   // the band swells where it stands
    return [a * (1 - lowr) + 0.12 * lowr + foot, b * (1 - lowr) + 0.105 * lowr + foot];
  };
  // the twist about the vertical (through the form's own axis) and the turn of the whole from the wind
  const place = (p: number[]) => {
    const tw = (q.twist * Math.PI / 180) * sm(q.waist - 0.15, top, p[1]) + q.yaw * Math.PI / 180, c = Math.cos(tw), s = Math.sin(tw);
    return [p[0] * c + p[2] * s, p[1], -p[0] * s + p[2] * c];
  };
  const n = 2.6, ring = q.ring, rows: number[][][] = [];
  for (let i = 0; i <= q.steps; i++) {
    const t = q.t0 + (q.t1 - q.t0) * i / q.steps, e = 1e-3;
    const c = centre(t), c1 = centre(t + e), c0 = centre(t - e);
    const T = kit.V.norm(kit.V.sub(c1, c0)), B0 = [0, 0, 1], N = kit.V.norm(kit.V.cross(B0, T)), B = kit.V.cross(T, N);
    const [a, b] = section(c[1]);
    const row: number[][] = [];
    for (let j = 0; j < ring; j++) {
      const th = 2 * Math.PI * j / ring, ct = Math.cos(th), st = Math.sin(th);
      const u = Math.sign(ct) * Math.abs(ct) ** (2 / n), v = Math.sign(st) * Math.abs(st) ** (2 / n);
      row.push(place(kit.V.add(c, kit.V.add(kit.V.mul(N, a * u), kit.V.mul(B, b * v)))));
    }
    rows.push(row);
  }
  const m = kit.mesh(), I = m.grid(rows, 'lacquer', { wrap: true });
  const cap = (k: number) => m.vert(rows[k].reduce((s, p) => kit.V.add(s, p), [0, 0, 0]).map((x: number) => x / ring));
  m.quads([new Array(ring).fill(cap(0)), I[0]], 'lacquer', { wrap: true });
  m.quads([I[I.length - 1], new Array(ring).fill(cap(rows.length - 1))], 'lacquer', { wrap: true });
  return m.outward().build({ uvs: false });
};

// the sculpture: one closed, smooth surface
export function buildSculpture(g: any) {
  return g.once('sculpture', () => {
    const o = 0.32;   // the halves overlap past the top and the bottom
    const halves = [[-Math.PI / 2 - o, Math.PI / 2 + o], [Math.PI / 2 - o, 3 * Math.PI / 2 + o]].map(([t0, t1], k) =>
      g.generate(`band_${k}`, { params: { ...FORM, t0, t1, steps: 260, ring: 40 }, code: band }));
    // the union of the halves, grown by the fillet's radius, then shrunk back by it: smooth fillets where they meet
    const grown = g.remesh('band_grown', g.merge('band_halves', halves), { mode: 'voxel', voxel: 0.012, offset: 0.03, iterations: 0, smooth: 2, measure: false });
    const filleted = g.remesh('band_filleted', grown, { mode: 'voxel', voxel: 0.012, offset: -0.03, iterations: 0, smooth: 3, measure: false });
    // sink the foot a little into the plinth, and even the triangles out
    const set = g.transform('band_set', filleted, { translate: [0, PLINTH.height - 0.02 - (FORM.waist - FORM.lower[0] - 0.155), 0] });
    return g.remesh('sculpture', set, { edgeLength: 0.02, iterations: 4, featureAngle: 80, measure: false });
  });
}

// the plinth: a low drum, its rim rounded
export function buildPlinth(g: any) {
  return g.once('plinth', () => g.generate('plinth', {
    params: { r: PLINTH.radius, h: PLINTH.height, e: 0.016 },
    code: ({ kit, params: q }) => {
      const prof: number[][] = [[0, 0], [q.r - 0.004, 0], [q.r, 0.004]];
      for (let k = 0; k <= 8; k++) { const a = Math.PI / 2 * k / 8; prof.push([q.r - q.e + q.e * Math.cos(a), q.h - q.e + q.e * Math.sin(a)]); }
      prof.push([0, q.h]);
      return kit.lathe(prof, 160, { mat: 'stone' }).outward().build({ uvs: false });
    },
  }));
}

// the sculpture and plinth as a signed-distance volume: the tunnel's solid cells, and what keeps the page's smoke out
export const SDF_BOX = [[-0.8, 0, -0.8], [0.8, 2.95, 0.8]];
export function buildSdf(g: any) {
  return g.once('sdf', () => g.sdf('model_sdf', [buildSculpture(g), buildPlinth(g)], { dx: 0.025, box: SDF_BOX, band: 3 }));
}

// both, with the sky each point sees (the floor and each other shade them)
export function buildModel(g: any) {
  return g.once('model', () => {
    const sculpture = buildSculpture(g), plinth = buildPlinth(g);
    const floor = g.grid('floor', { size: [8, 8], rows: 4, cols: 4 });
    const sAo = g.occlusion('sculpture_ao', [sculpture, plinth, floor], { rays: 96, distance: 1.6 });
    const pAo = g.occlusion('plinth_ao', [plinth, sculpture, floor], { rays: 96, distance: 1.6 });
    return { sculpture: sAo, plinth: pAo, solid: g.merge('solid', [sculpture, plinth]) };
  });
}

export default graph('sculpture', g => {
  const m = buildModel(g), sdf = buildSdf(g);
  const model = g.merge('model', [m.sculpture, m.plinth]);
  // one closed surface with two openings through it (the loops): genus 2, so V - E + F = 2 - 2 * 2
  g.assert('sculpture_is_closed', m.sculpture, { expect: ['mesh.openEdges == 0', 'mesh.nonManifoldEdges == 0', 'points - mesh.edges + prims == -2'], values: ['points', 'prims', 'mesh.edges'] });
  // it stands on the plinth (its foot just below the plinth's top), about 2.7 m tall, within the plinth's round
  g.assert('sculpture_stands', m.sculpture, { expect: [`bbox.min.y < ${PLINTH.height}`, 'bbox.min.y > 0.03', 'within(bbox.max.y, 2.8, 0.1)', `bbox.max.x < ${PLINTH.radius}`, `bbox.min.x > -${PLINTH.radius}`, `bbox.max.z < ${PLINTH.radius}`, `bbox.min.z > -${PLINTH.radius}`], values: ['bbox.min', 'bbox.max'] });
  g.assert('plinth_is_closed', m.plinth, { expect: ['mesh.openEdges == 0', 'points - mesh.edges + prims == 2'] });
  // sky visibility: open on the outside, darker in the crossing and where the foot meets the plinth
  // (the foot's points under the plinth's top are in the dark: leave them out)
  const seen = g.blast('sculpture_seen', m.sculpture, { select: `P.y < ${PLINTH.height + 0.01}` });
  g.assert('occlusion_in_range', seen, { expect: ['point.ao.min > 0.01', 'point.ao.max <= 1', 'within(point.ao.mean, 0.65, 0.25)'], values: ['point.ao.min', 'point.ao.mean'] });
  // the distance field holds the whole model, negative inside it
  g.assert('sdf_holds_the_model', sdf, { expect: ['fields.sdf.layers.sdf.min < -0.05', 'fields.sdf.layers.sdf.max > 0.1'], values: ['fields.sdf.layers.sdf.min', 'fields.sdf.layers.sdf.max'] });
  g.output(model);
});
