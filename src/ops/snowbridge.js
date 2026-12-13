// snowbridge: snow bridges over crevasses, as drift fills them from the top: wind-packed snow caught on the downwind lip
// and built out across the gap until it meets the other side, thick and firm at the lips, thin and sagging in the middle
// (its own weight bends it, more the wider the span and the warmer the snow), some of it holed where part has fallen in.
// Static: no collapse here. Built as a signed-distance slab in each crevasse's frame (along it, across it, up) and meshed by
// marching tetrahedra.
//
// Points carry thickness (m, for a material: thin snow glows blue with the light through it), span (0 at a lip, 1 mid-gap),
// hole (1 at a hole's broken edge) and bridge (which crevasse). detail.snowbridge lists each crevasse's bridged stretches.
import { Geometry, Field } from '../geo/geometry.js';
import { marchingTets } from '../geo/remesh.js';
import { heightSampler } from '../solvers/wind.js';
import { rng, fbm3 } from '../rand.js';

/** The bridge across a gap of width w (m) at a point a share x across it (-1..1, 0 mid-gap): the sag of its top below the
 *  lips (m) and its thickness (m). Sag grows with the square of the span (a beam under its own weight); thickness from the
 *  lips' `lip` m to `mid` m in the middle, thinner where it sags. */
export function bridgeProfile(w, x, { lip = 1.2, mid = 0.35, sag = 0.06 } = {}) {
  const t = x * x, S = sag * w * Math.min(1, w / 2);
  return { sag: S * (1 - t), thickness: mid + (lip - mid) * t };
}

const snowbridge = {
  name: 'snowbridge', version: 1, category: 'simulate',
  summary: "Snow bridges over crevasses, as drift fills them from the top: thick and firm at the lips, thin and sagging mid-span (sag growing with the span squared), bridged where the drift brings enough snow for the width (narrow cracks all along, wide ones in stretches), some holed where part has fallen in (static: no collapse). A signed-distance slab per crevasse, meshed. Points carry thickness, span (0 lip, 1 mid-gap), hole and bridge.",
  inputs: { min: 1, max: 2, doc: "Crevasses as polylines along their centre on the surface, with point attributes width and depth (m); optionally the ground as a height field (the lips' height; a drift result's 'deposit' layer sets how much snow there is to bridge with)." },
  settings: {
    cover: { type: 'number', default: 0.75, min: 0, max: 1, doc: 'How much of the crevasses is bridged where the snow is plentiful and the gap narrow (the share falls as gaps widen past `span`).' },
    span: { type: 'number', default: 2.5, min: 0.2, doc: 'Gaps wider than this (m) are bridged less and less.' },
    lip: { type: 'number', default: 1.2, min: 0.05, doc: 'Thickness at the lips, m.' },
    mid: { type: 'number', default: 0.35, min: 0.02, doc: 'Thickness mid-span, m.' },
    sag: { type: 'number', default: 0.06, min: 0, max: 0.5, doc: 'Sag mid-span as a share of the width (for gaps of 2 m and more; less on narrower ones).' },
    holes: { type: 'number', default: 0.25, min: 0, max: 1, doc: 'Share of bridged stretches with a hole where part has fallen in.' },
    overlap: { type: 'number', default: 1.2, min: 0, doc: 'How far the bridge runs onto each lip, m (it merges into the snow there).' },
    voxel: { type: 'number', default: 0.15, min: 0.03, max: 1, doc: 'Mesh voxel, m.' },
    seed: { type: 'int', default: 1 },
  },
  reads: ['curves: P, width, depth', 'field: height?, deposit?'], writes: ['polygons with points: thickness, span, hole, bridge', 'detail.snowbridge'],
  example: "g.snowbridge('bridges', [crevasses, glacier], { cover: 0.7, holes: 0.3 })",
  pitfalls: ['Give the crevasses as their centrelines on the surface, with width and depth per point: the bridge sits at the lips\' height (the height field\'s, if given, else the polyline\'s own y).'],
  cook(ctx, [cv, ground], s) {
    if (!cv.primCount) ctx.fail('missing_input', 'snowbridge needs crevasses as polylines.');
    if (!cv.points.has('width')) ctx.fail('missing_attribute', "The crevasses need a point attribute 'width' (m).");
    const P = cv.P, W = cv.points.data('width'), D = cv.points.has('depth') ? cv.points.data('depth') : null;
    const hf = ground ? [...ground.fields.values()].find(f => f.kind === 'height' && f.layers.has('height')) : null;
    const hAt = hf ? heightSampler(hf.layer('height'), hf.dims[0], hf.dims[1], hf.dx, hf.origin[0], hf.origin[2]) : null;
    const dep = hf && hf.layers.has('deposit') ? heightSampler(hf.layer('deposit'), hf.dims[0], hf.dims[1], hf.dx, hf.origin[0], hf.origin[2]) : null;
    let depMax = 0; if (dep) for (const v of hf.layer('deposit')) depMax = Math.max(depMax, v);
    const R = rng(s.seed), V = s.voxel;
    const outP = [], outT = [], aThick = [], aSpan = [], aHole = [], aBridge = [];
    const report = [];
    for (let p = 0; p < cv.primCount; p++) {
      const a = cv.primStart[p], b = cv.primStart[p + 1]; if (b - a < 2) continue;
      const ids = []; for (let v = a; v < b; v++) ids.push(cv.vertPoint[v]);
      const pt = q => [P[q * 3], P[q * 3 + 1], P[q * 3 + 2]];
      const cum = [0]; for (let t = 1; t < ids.length; t++) { const A = pt(ids[t - 1]), B = pt(ids[t]); cum.push(cum[t - 1] + Math.hypot(B[0] - A[0], B[2] - A[2])); }
      const len = cum[cum.length - 1]; if (len < 1) continue;
      const along = d => {
        let t = 1; while (t < ids.length - 1 && cum[t] < d) t++;
        const f = Math.min(1, Math.max(0, (d - cum[t - 1]) / Math.max(1e-9, cum[t] - cum[t - 1]))), A = pt(ids[t - 1]), B = pt(ids[t]);
        let tx = B[0] - A[0], tz = B[2] - A[2]; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
        return { x: A[0] + (B[0] - A[0]) * f, y: A[1] + (B[1] - A[1]) * f, z: A[2] + (B[2] - A[2]) * f, w: W[ids[t - 1]] + (W[ids[t]] - W[ids[t - 1]]) * f, depth: D ? D[ids[t - 1]] + (D[ids[t]] - D[ids[t - 1]]) * f : 30, tx, tz };
      };
      // which stretches are bridged: plentiful snow and a narrow gap make it likely; noise along the crevasse decides
      const wMax = Math.max(...ids.map(q => W[q]));
      const bridged = d => {
        const q = along(d), supply = dep ? Math.min(1, (dep(q.x, q.z) / Math.max(depMax, 1e-9)) * 1.5 + 0.2) : 1;
        const want = s.cover * supply * (q.w <= s.span ? 1 : Math.exp(-(q.w - s.span) / s.span));
        return fbm3(d / 9, p * 3.7, 0.3, { seed: s.seed, octaves: 2 }) * 1.6 + 0.5 < want * 1.4 ? 1 : 0;
      };
      // holes: per bridged stretch, maybe one, an ellipse somewhere mid-span
      const NSd = Math.ceil(len / V) + 1;
      const on = new Uint8Array(NSd); for (let k = 0; k < NSd; k++) on[k] = bridged(k * V);
      const stretches = []; for (let k = 0; k < NSd;) { if (!on[k]) { k++; continue; } let e = k; while (e + 1 < NSd && on[e + 1]) e++; if ((e - k + 1) * V >= 1) stretches.push([k * V, e * V]); k = e + 1; }
      const holes = [];
      for (const [d0, d1] of stretches) if (R() < s.holes && d1 - d0 > 2) {
        const at = d0 + (d1 - d0) * (0.3 + 0.4 * R()), q = along(at);
        holes.push({ d: at, x: (R() - 0.5) * 0.4, rs: Math.min((d1 - d0) * 0.3, q.w * (0.4 + 0.5 * R())), rn: 0.25 + 0.3 * R() });
      }
      report.push({ crevasse: p, length: len, width: wMax, bridged: stretches.map(([u, v]) => [+u.toFixed(2), +v.toFixed(2)]), holes: holes.length });
      if (!stretches.length) continue;
      // the slab's signed distance in the crevasse's frame: x along (s), y up (v, from the lips' height), z across (n)
      const half = wMax / 2 + s.overlap + 2 * V, vTop = 1.5, vBot = -(s.sag * wMax + s.lip + 1);
      for (const [d0, d1] of stretches) {
        const S0 = d0 - 1, S1 = d1 + 1, NS = Math.ceil((S1 - S0) / V) + 2, NV = Math.ceil((vTop - vBot) / V) + 2, NN = Math.ceil(2 * half / V) + 2;
        const fld = new Field({ kind: 'volume', dims: [NS, NV, NN], origin: [S0, vBot, -half], dx: V });
        const sd = fld.addLayer('sdf', 1);
        const frame = [];
        for (let i = 0; i < NS; i++) {
          const d = Math.min(len, Math.max(0, S0 + i * V)), q = along(d);
          // the lips' height: the ground's either side, else the centreline's own
          const nx = -q.tz, nz = q.tx, hw = q.w / 2 + 0.3;
          const lipY = hAt ? Math.max(hAt(q.x + nx * hw, q.z + nz * hw), hAt(q.x - nx * hw, q.z - nz * hw)) : q.y;
          frame.push({ ...q, nx, nz, lipY });
          // how far into the stretch (rounded ends)
          const endFade = Math.min(S0 + i * V - d0, d1 - (S0 + i * V));
          for (let k = 0; k < NN; k++) {
            const n = -half + k * V, xs = Math.min(1, Math.abs(n) / Math.max(q.w / 2, 0.05));
            const pr = bridgeProfile(q.w, xs, { lip: s.lip, mid: s.mid, sag: s.sag });
            const wob = 0.06 * fbm3(d / 1.3, n / 1.3, p, { seed: s.seed + 5, octaves: 2 });
            const top = -pr.sag + wob, bot = top - pr.thickness;
            for (let j = 0; j < NV; j++) {
              const v = vBot + j * V;
              let val = Math.max(v - top, bot - v);                       // the slab, between its underside and top
              val = Math.max(val, Math.abs(n) - (q.w / 2 + s.overlap));   // onto the lips no further than overlap
              val = Math.max(val, -endFade);                               // rounded off at the stretch's ends
              for (const h of holes) {
                if (h.d < d0 || h.d > d1) continue;
                const e = Math.hypot((S0 + i * V - h.d) / h.rs, (n / (q.w / 2) - h.x) / h.rn) - 1;
                val = Math.max(val, -e * Math.min(h.rs, q.w * h.rn / 2) - 0.08 * fbm3(d * 2, n * 2, 7, { seed: s.seed + 9 }));
              }
              sd[i + NS * (j + NV * k)] = val;
            }
          }
        }
        const m = marchingTets(fld, 'sdf', 0), base = outP.length / 3, nv = m.P.length / 3;
        for (let q = 0; q < nv; q++) {
          const sv = m.P[q * 3], v = m.P[q * 3 + 1], n = m.P[q * 3 + 2];
          const i = Math.max(0, Math.min(NS - 1, Math.round((sv - S0) / V))), f = frame[i];
          outP.push(f.x + f.tx * (sv - (S0 + i * V)) + f.nx * n, f.lipY + v, f.z + f.tz * (sv - (S0 + i * V)) + f.nz * n);
          const xs = Math.min(1, Math.abs(n) / Math.max(f.w / 2, 0.05)), pr = bridgeProfile(f.w, xs, { lip: s.lip, mid: s.mid, sag: s.sag });
          aThick.push(pr.thickness); aSpan.push(1 - xs);
          let hole = 0; for (const h of holes) { const e = Math.hypot((sv - h.d) / h.rs, (n / (f.w / 2) - h.x) / h.rn); if (e < 1.35) hole = Math.max(hole, 1 - Math.max(0, e - 0.9) / 0.45); }
          aHole.push(hole); aBridge.push(p);
        }
        // (along, up, across) = (T, y, T x y) is right-handed: the winding stays
        for (let q = 0; q < m.T.length; q++) outT.push(base + m.T[q]);
      }
    }
    const g = Geometry.fromPositions(Float32Array.from(outP));
    const nT = outT.length / 3, start = new Uint32Array(nT + 1); for (let k = 0; k <= nT; k++) start[k] = k * 3;
    g.setTopology(start, Uint32Array.from(outT), new Uint8Array(nT).fill(1));
    g.points.set('thickness', 'f32', 1, Float32Array.from(aThick)); g.points.set('span', 'f32', 1, Float32Array.from(aSpan));
    g.points.set('hole', 'f32', 1, Float32Array.from(aHole)); g.points.set('bridge', 'f32', 1, Float32Array.from(aBridge));
    g.detail.snowbridge = { crevasses: report, triangles: nT, bridgedLength: report.reduce((t, r) => t + r.bridged.reduce((u, [x, y]) => u + y - x, 0), 0), holes: report.reduce((t, r) => t + r.holes, 0) };
    return g;
  },
};

export default [snowbridge];
