// Building geometry: extrude footprints into prisms.
import { Geometry } from '../geo/geometry.js';
import { nodeMemory, plannedFits } from '../geo/limits.js';

const extrude = {
  name: 'extrude', version: 1, category: 'modify',
  summary: 'Extrude closed polygons straight up into prisms (walls and caps), each by a height from a setting or a prim attribute, optionally cut into floors. Footprints for buildings, kerbs, plinths, walls.',
  inputs: { min: 1, max: 1, doc: 'Closed polygons (footprints), usually flat in XZ; open polylines are ignored.' },
  settings: {
    height: { type: 'number', default: 1, doc: 'Height (m) where the prim has no height attribute.' },
    heightAttrib: { type: 'string', default: 'height', doc: "Prim attribute giving each footprint's height, if present." },
    floors: { type: 'number', default: 0, min: 0, doc: 'Cut the walls into storeys this tall (m), for facades; 0: one band.' },
    caps: { type: 'enum', values: ['both', 'top', 'none'], default: 'both' },
  },
  writes: ["prims: part (0 bottom, 1 wall, 2 top), level (storey, from 0), source (the footprint's prim number), and the footprint's prim attributes", 'points: P'],
  example: "g.extrude('towers', footprints, { heightAttrib: 'height', floors: 3.2 })",
  pitfalls: ['Footprints are extruded along +y from their own points: put them at ground height first.', 'Polygons wound clockwise seen from above get inward-facing walls; the winding is fixed automatically.'],
  cook(ctx, [src], s) {
    const P = src.P, pts = [], polys = [], part = [], level = [], source = [];
    const hA = s.heightAttrib && src.prims.has(s.heightAttrib) ? src.prims.data(s.heightAttrib) : null;
    const carry = src.prims.names().filter(n => src.prims.get(n).type !== 'str' && ![ 'part', 'level', 'source'].includes(n)).map(n => src.prims.get(n));
    const carried = carry.map(() => []), carrySize = carry.reduce((t, a) => t + a.size, 0);
    const add = (x, y, z) => { pts.push(x, y, z); return pts.length / 3 - 1; };
    const planned = { points: 0, prims: 0, vertices: 0, values: 0 };
    // (a footprint's points, copied into a plain array one footprint at a time: the most one has, counted once)
    let most = 0; for (let p = 0; p < src.primCount; p++) if (src.primClosed[p]) most = Math.max(most, src.primStart[p + 1] - src.primStart[p]);
    (ctx.alloc ? ctx : nodeMemory(ctx.limits, 'extrude')).reserve(2 * most, `a footprint's points (a plain array: ${most}, the most one has)`);
    for (let p = 0; p < src.primCount; p++) {
      if (!src.primClosed[p]) continue;
      let ids = Array.from(src.vertPoint.subarray(src.primStart[p], src.primStart[p + 1]));
      if (ids.length < 3) continue;
      // counter-clockwise seen from above (shoelace in x, z), so walls face out
      let area = 0; for (let k = 0; k < ids.length; k++) { const a = ids[k], b = ids[(k + 1) % ids.length]; area += P[a * 3] * P[b * 3 + 2] - P[b * 3] * P[a * 3 + 2]; }
      if (area > 0) ids = ids.reverse();
      const h = hA ? hA[p] : s.height, bands = s.floors > 0 ? Math.max(1, Math.round(h / s.floors)) : 1;
      if (!Number.isFinite(h)) ctx.fail('bad_attribute', `Footprint ${p} has height ${h}.`, { hint: 'Heights must be finite numbers.' });
      // (what every footprint so far makes, held to the node's limits before this one's storeys are made: its points (P), its
      // prims (part, level, source and the footprint's prim attributes carried onto each) and their corners)
      planned.points += (bands + 1) * ids.length; planned.prims += bands * ids.length + 2; planned.vertices += bands * ids.length * 4 + 2 * ids.length;
      planned.values += 3 * (bands + 1) * ids.length + (3 + carrySize) * (bands * ids.length + 2);
      plannedFits(ctx.limits, planned, `extrude (footprint ${p}: ${bands} storeys)`);
      const rings = [];
      for (let b = 0; b <= bands; b++) rings.push(ids.map(i => add(P[i * 3], P[i * 3 + 1] + h * b / bands, P[i * 3 + 2])));
      const emit = (poly, pt, lv) => { polys.push(poly); part.push(pt); level.push(lv); source.push(p); carry.forEach((a, k) => { for (let c = 0; c < a.size; c++) carried[k].push(a.data[p * a.size + c]); }); };
      if (s.caps === 'both') emit(rings[0].slice().reverse(), 0, 0);
      for (let b = 0; b < bands; b++) for (let k = 0; k < ids.length; k++) { const k2 = (k + 1) % ids.length; emit([rings[b][k], rings[b][k2], rings[b + 1][k2], rings[b + 1][k]], 1, b); }
      if (s.caps !== 'none') emit(rings[bands].slice(), 2, bands);
    }
    const g = Geometry.fromPositions(Float32Array.from(pts));
    g.setPolys(polys, true);
    g.prims.set('part', 'i32', 1, Int32Array.from(part)); g.prims.set('level', 'i32', 1, Int32Array.from(level)); g.prims.set('source', 'i32', 1, Int32Array.from(source));
    carry.forEach((a, k) => g.prims.set(a.name, a.type, a.size, new a.data.constructor(carried[k])));
    return g;
  },
};

export default [extrude];
