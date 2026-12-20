// A machine's colliders checked the way things will meet them (`daedala check colliders`): a cube dropped on every face of
// every fixed body's colliders, at the machine's own settings and at a coarser step, and how deep any corner of it went in
// and whether it came to rest on the face or held off it; every body's colliders against what it draws (drawn material a
// collider leaves out, a collider standing out of the drawing); and bodies that start inside each other. It found what no
// other check did: an 8 mm cube sank 11-19 mm into posts whose end faces had more than 4 corners (Rapier's contact takes 4),
// and a cube was held off a bore's walls by contacts predicted 20 mm ahead.
//
// checkMachineColliders(R, spec, opts) -> { settings, cells, faces, drops, worst: { depth, hover }, over (drops deeper than
//   limit), hovering (at rest more than hoverTol off the face; predicted: Rapier holds it there only by contacts it predicted),
//   hint (with hovering: the prediction distance to try), hollows (a cube down each hole of a fixed body's drawn extrusion:
//   how far in it went, m), drawn: [{ body, piece, out, in }], born: [{ a, b, depth }] }
//   spec: the machine's spec with every body's shapes made (the machine op's, its draw pieces made into colliders);
//   opts: { cells: [{ rate, iterations }] (default: the machine's own, then a quarter of its rate at Rapier's 4 iterations),
//   prediction (m: the contact prediction distance, when given; else the machine's own, spec.predictionDistance; else
//   Rapier's, 0.02 lengthUnit), scale (Rapier's units a metre: the machine's own unless given), cube (the most a cube's
//   side may be, m: 0.008), seconds (0.3), limit (m: a drop deeper than this is listed, 0.001), hoverTol (m: 0.0001),
//   places (1: each face's middle; 5: and four places towards its corners), most (faces a body at most, 400), work }
// Every chosen number is labelled: the cube (8 mm, a third of the face's narrower width where that is less), the drops (flat
// from 0.05 mm; turned 0.3 rad about the face's normal and tipped 1.5 degrees, from 0.5 mm), 0.3 s, friction 0.6,
// restitution 0.15.
import { createMachine, vadd, vsub, vdot, vcross, vlen } from './machine.js';
import { colliderPieces, rapierFaces } from './colliders.js';
import { shapeSdf, surfacePoints } from './shape-sdf.js';

const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const qrot = (q, v) => { const u = [q[0], q[1], q[2]], t = vcross(u, v).map(x => 2 * x), w = vcross(u, t); return [v[0] + t[0] * q[3] + w[0], v[1] + t[1] * q[3] + w[1], v[2] + t[2] * q[3] + w[2]]; };
const qinv = q => [-q[0], -q[1], -q[2], q[3]];
const qaxis = (ax, a) => { const l = vlen(ax) || 1, s = Math.sin(a / 2); return [ax[0] / l * s, ax[1] / l * s, ax[2] / l * s, Math.cos(a / 2)]; };
const qnorm = q => { const l = Math.hypot(...q) || 1; return q.map(x => x / l); };
const DEG = Math.PI / 180;
const qeuler = ([x = 0, y = 0, z = 0]) => qmul(qaxis([0, 0, 1], z * DEG), qmul(qaxis([0, 1, 0], y * DEG), qaxis([1, 0, 0], x * DEG)));
const bodyQuat = b => (b.quat ? qnorm(b.quat) : qeuler(b.rotate ?? [0, 0, 0]));
const shapeQuat = s => (s.quat ? qnorm(s.quat) : s.rotate ? qeuler(s.rotate) : [0, 0, 0, 1]);
// (the rotation taking +z to n)
function quatTo(n) {
  const z = [0, 0, 1], c = vdot(z, n), ax = vcross(z, n), s = vlen(ax);
  if (s < 1e-12) return c > 0 ? [0, 0, 0, 1] : [1, 0, 0, 0];
  return qaxis(ax, Math.atan2(s, c));
}

// A shape's faces in its own frame (about its at, turned by its rotation): [{ n, c (a point on it, its middle), w (its
// narrower width), corners }]; a hull's as Rapier merges them, a box's six; none for round shapes and meshes (their top only)
function shapeFaces(s) {
  if (s.box) {
    const out = [];
    for (let e = 0; e < 3; e++) for (const sg of [-1, 1]) { const n = [0, 0, 0]; n[e] = sg; const a = (e + 1) % 3, b = (e + 2) % 3, c = n.map((x, k) => x * s.box[k]); const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => { const p = c.slice(); p[a] = u * s.box[a]; p[b] = v * s.box[b]; return p; }); out.push({ n, c, w: 2 * Math.min(s.box[a], s.box[b]), corners }); }
    return out;
  }
  if (s.hull) {
    const H = colliderPieces({ points: s.hull }, { aspect: 0, corners: false }).pieces[0];
    return rapierFaces(H).map(f => {
      const P = f.poly.map(i => H.V[i]), m = [0, 1, 2].map(e => P.reduce((a, v) => a + v[e], 0) / P.length);
      // (its narrower width: the least, over its edges' directions in its plane, of its extent across that direction)
      let w = Infinity;
      for (let i = 0; i < P.length; i++) { const e = vsub(P[(i + 1) % P.length], P[i]), l = vlen(e); if (l < 1e-9) continue; const across = vcross(f.n, e.map(x => x / l)), xs = P.map(p => vdot(across, p)); w = Math.min(w, Math.max(...xs) - Math.min(...xs)); }
      return { n: f.n, c: m, w, corners: P };
    });
  }
  return [];
}
// (a point's signed distance to a shape of a body posed at (p, q): world point -> body -> shape frame)
const sdfAt = (sdf, s, pose) => w => { const l = qrot(qinv(pose.q), vsub(w, pose.p)), sl = qrot(qinv(shapeQuat(s)), vsub(l, s.at ?? [0, 0, 0])); return sdf.d(sl); };

export function checkMachineColliders(R, spec, opts = {}) {
  const rate0 = spec.rate ?? 600, iter0 = spec.iterations ?? 4, lu = spec.lengthUnit ?? 0.05, g = spec.gravity ?? 9.81;
  const cells = opts.cells ?? [{ rate: rate0, iterations: iter0 }, { rate: Math.max(60, Math.round(rate0 / 4)), iterations: 4 }];
  const cubeMax = opts.cube ?? 0.008, seconds = opts.seconds ?? 0.3, limit = opts.limit ?? 0.001, hoverTol = opts.hoverTol ?? 1e-4, places = opts.places ?? 1, most = opts.most ?? 400;
  // (the prediction distance: given here, else the machine's own (spec.predictionDistance), else Rapier's, read from a
  // world: its normalizedPredictionDistance times lengthUnit, 0.02 in Rapier 0.21; the scale, the machine's own)
  const prediction = opts.prediction ?? spec.predictionDistance ?? null, scale = opts.scale ?? spec.scale ?? 1;
  const w0 = new R.World({ x: 0, y: 0, z: 0 }), np = w0.integrationParameters.normalizedPredictionDistance; w0.free();
  const settings = { rate: rate0, iterations: iter0, lengthUnit: lu, scale, gravity: g, prediction: prediction ?? np * lu, predictionFrom: opts.prediction != null ? 'given' : spec.predictionDistance != null ? "the machine's" : `Rapier's: ${+np.toPrecision(3)} lengthUnit`, faceCut: spec.faceCut ?? 'fixed', cube: cubeMax, seconds, limit, hoverTol };
  const out = { settings, cells, faces: 0, drops: 0, skipped: 0, worst: { depth: 0, hover: 0 }, over: [], hovering: [], moving: 0 };
  const fixed = (spec.bodies ?? []).filter(b => (b.kind ?? 'dynamic') === 'fixed');
  for (const b of fixed) {
    const bp = { p: b.at ?? [0, 0, 0], q: bodyQuat(b) };
    let n = 0;
    for (const [si, s] of (b.shapes ?? []).entries()) {
      if (s.sensor) continue;
      const faces = shapeFaces(s), sdf = shapeSdf(s);
      if (!sdf) { out.skipped++; continue; }
      for (const f of faces) {
        if (n++ >= most) { out.skipped++; continue; }
        out.faces++;
        const side = Math.min(cubeMax, f.w / 3);
        if (!(side >= 1e-4)) { out.skipped++; continue; }
        // (the face in the world: its normal and middle, and its corners for places towards them)
        const sq = shapeQuat(s), toW = v => vadd(qrot(bp.q, vadd(qrot(sq, v), s.at ?? [0, 0, 0])), bp.p);
        const nW = qrot(bp.q, qrot(sq, f.n)), cW = toW(f.c), cornersW = f.corners.map(toW);
        const spots = [cW]; if (places > 1) for (const k of [0, 1, 2, 3].slice(0, places - 1)) { const cc = cornersW[Math.floor(k * cornersW.length / 4)]; spots.push(vadd(cW, vsub(cc, cW).map(x => x * 0.6 * Math.max(0, 1 - side / Math.max(1e-9, vlen(vsub(cc, cW))))))); }
        for (const spot of spots) for (const cell of cells) for (const tipped of [false, true]) {
          const r = drop(R, { spec, b, s, nW, spot, side, cell, tipped, g, lu, prediction, scale, seconds, sdf: sdfAt(sdf, s, bp) });
          out.drops++;
          const at = { body: b.name, shape: si, ...(s.name ? { name: s.name } : {}), face: nW.map(x => +x.toFixed(3)), at: spot.map(x => +x.toFixed(4)), cube: +side.toFixed(5), rate: cell.rate, iterations: cell.iterations, tipped };
          out.worst.depth = Math.max(out.worst.depth, r.depth);
          if (r.depth > limit) out.over.push({ ...at, depth: +r.depth.toFixed(6) });
          if (r.hover === null) out.moving++;
          else {
            out.worst.hover = Math.max(out.worst.hover, r.hover);
            // (held off the face at rest, the gap from its drawn surface: predicted when Rapier holds it there only by contacts it
            // predicted ahead. A cube that touches is not held off, whatever the contacts read: machine.js restingOnAir)
            if (r.hover > hoverTol) out.hovering.push({ ...at, gap: +r.hover.toFixed(6), ...(r.held !== null ? { predicted: true } : {}) });
          }
        }
      }
    }
  }
  // (a cube into each hole of a fixed body's drawn extrusion (a bore), down its axis from its upper end, the cube as wide as
  // the hole's narrowest radius (8 mm at most): it should go in; held at the mouth, it shows a prediction distance wider
  // than the gaps round it, as a 2.55 mm cube was held over a 4.85 mm bore at 20 mm)
  out.hollows = [];
  for (const b of fixed) for (const [k, pc] of (b.draw ?? []).entries()) {
    if (!pc.extrude?.holes?.length || pc.collide === false) continue;
    const bq = bodyQuat(b), pq = pc.quat ? qnorm(pc.quat) : pc.rotate ? qeuler(pc.rotate) : [0, 0, 0, 1], pat = pc.at ?? [0, 0, 0];
    const toW = v => vadd(qrot(bq, vadd(qrot(pq, v), pat)), b.at ?? [0, 0, 0]);
    let ax = qrot(bq, qrot(pq, [0, 0, 1])), end = pc.extrude.depth / 2;
    if (ax[1] < 0) { ax = ax.map(x => -x); end = -end; }
    // (the body's solid shapes: a sensor, a trigger in the bore, is nothing a cube meets)
    const solid = (b.shapes ?? []).filter(x => !x.sensor), sdfs = solid.map(x => ({ x, f: shapeSdf(x) })).filter(x => x.f), bp = { p: b.at ?? [0, 0, 0], q: bq };
    const sdfMany = w => Math.min(...sdfs.map(({ x, f }) => sdfAt(f, x, bp)(w)));
    pc.extrude.holes.forEach((hole, hi) => {
      const m = [0, 1].map(e => hole.reduce((a, p) => a + p[e], 0) / hole.length), r = Math.min(...hole.map(p => Math.hypot(p[0] - m[0], p[1] - m[1])));
      const side = Math.min(cubeMax, r);
      if (!(side >= 1e-4)) { out.skipped++; return; }
      const spot = toW([m[0], m[1], end]);
      for (const cell of cells) for (const tipped of [false, true]) {
        const rr = drop(R, { spec, b, shapes: solid, nW: ax, spot, side, cell, tipped, g, lu, prediction, scale, seconds, sdf: sdfMany });
        out.drops++;
        const row = { body: b.name, piece: k, hole: hi, cube: +side.toFixed(5), in: +Math.max(0, rr.went - side / 2).toFixed(5), rate: cell.rate, iterations: cell.iterations, tipped };
        out.hollows.push(row);
        // (one that stays at the mouth, at rest: held, on its drawn surface's gap or on contacts Rapier only predicted)
        if (rr.hover !== null && rr.went < side && rr.hover > hoverTol) out.hovering.push({ body: b.name, shape: -1, piece: k, hole: hi, face: ax.map(x => +(-x).toFixed(3)), at: spot.map(x => +x.toFixed(4)), cube: +side.toFixed(5), rate: cell.rate, iterations: cell.iterations, tipped, gap: +rr.hover.toFixed(6), ...(rr.held !== null ? { predicted: true } : {}) });
      }
    });
  }
  if (out.hovering.length) out.hint = `cubes held off a face at rest: a prediction distance (${(settings.prediction * 1000).toPrecision(3)} mm here) wider than the gaps they sit over holds them on contacts never reached; try --prediction <m> under those gaps, and the machine's predictionDistance setting to match`;
  return out;
}

// one cube dropped on a face: the cube on the face's normal, gravity turned into the face, the static body with this shape
// alone; -> { depth (deepest any corner went in, m), hover (its gap to the face at rest, m; null if still moving) }
function drop(R, { spec, b, s, shapes = null, nW, spot, side, cell, tipped, g, lu, prediction, scale, seconds, sdf }) {
  const h = side / 2, lift = tipped ? 5e-4 : 5e-5;
  // (its turn: square to the face, then turned 0.3 rad about the normal and tipped 1.5 degrees when tipped)
  let q = quatTo(nW);
  if (tipped) { const t = vcross(nW, Math.abs(nW[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]); q = qmul(qaxis(t, 0.026), qmul(qaxis(nW, 0.3), q)); }
  const reach = tipped ? h * (Math.abs(Math.cos(0.026)) + Math.sin(0.026) * Math.SQRT2) : h;
  const at = vadd(spot, nW.map(x => x * (reach + lift)));
  const M = createMachine(R, {
    gravity: 0, rate: cell.rate, lengthUnit: lu, iterations: cell.iterations, materials: spec.materials, ...(scale !== 1 ? { scale } : {}), ...(prediction !== null ? { predictionDistance: prediction } : {}), ...(spec.faceCut !== undefined ? { faceCut: spec.faceCut } : {}),
    bodies: [
      { name: '__static', kind: 'fixed', at: b.at ?? [0, 0, 0], quat: bodyQuat(b), shapes: (shapes ?? [s]).map(x => ({ ...x, sensor: false })) },
      { name: '__cube', at, quat: q, ccd: true, canSleep: false, shapes: [{ box: [h, h, h], density: 1000, friction: 0.6, restitution: 0.15 }] },
    ],
  }, { rate: cell.rate });
  try {
    // (gravity turned into the face, in Rapier's units: K a metre)
    M.world.gravity = { x: -nW[0] * g * scale, y: -nW[1] * g * scale, z: -nW[2] * g * scale };
    // (a machine that takes no predictionDistance of its own: Rapier's set here, in its units)
    if (prediction !== null) M.world.integrationParameters.normalizedPredictionDistance = prediction * scale / M.world.lengthUnit;
    const corners = []; for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) corners.push([sx * h, sy * h, sz * h]);
    let depth = 0;
    for (let i = 0, n = Math.round(seconds * cell.rate); i < n; i++) {
      M.step();
      for (const c of corners) depth = Math.max(depth, -sdf(M.toWorld('__cube', c)));
    }
    // (at rest, under 1 cm/s (Rapier's speed is in its units, K a metre): its gap to the face, the least distance of 7 x 7
    // points on each of its sides to the shape)
    const e = M.body('__cube'), v = e.rb.linvel();
    let hover = null;
    if (Math.hypot(v.x, v.y, v.z) / scale < 0.01) {
      hover = Infinity;
      for (let f = 0; f < 6 && hover > 0; f++) for (let i = 0; i < 7; i++) for (let j = 0; j < 7; j++) {
        const l = [0, 0, 0]; l[f >> 1] = (f & 1 ? 1 : -1) * h; l[((f >> 1) + 1) % 3] = h * (i / 3 - 1); l[((f >> 1) + 2) % 3] = h * (j / 3 - 1);
        hover = Math.min(hover, Math.max(0, sdf(M.toWorld('__cube', l))));
      }
    }
    // (and whether Rapier holds it up only by contacts predicted ahead, every one a gap: machine.js restingOnAir)
    const held = typeof M.restingOnAir === 'function' ? M.restingOnAir(1e-4).find(h => h.body === '__cube') ?? null : null;
    // (how far it went along the drop: its centre's travel against the face's normal)
    const went = vdot(vsub(at, M.toWorld('__cube', [0, 0, 0])), nW);
    return { depth: Math.max(0, depth), hover, held: held ? held.gap : null, went };
  } finally { M.free(); }
}

// Every body's colliders against what it draws (bodies with draw pieces): for each piece that collides, the drawn points
// outside all of its colliders (drawn material the colliders leave out: `in`, m) and its colliders' surface points
// outside the drawing's hull, or for a piece made into several pieces, off the drawn surface (`out`, m); listed when either
// is over tol (0.1 mm); `exact` on a row whose collider is the primitive itself (a ball, a capsule, a cone, a cylinder:
// the drawing's facets are what is off, and these rows are not findings). The colliders are the ones the run makes: with
// asDrawn (collideAsDrawn, and always for the surroundings) each piece's own, made from it as the machine op makes them;
// without, the body's shapes (its draw is drawn only), each piece's `in` against all of them and each shape's surface
// points counted against the piece they lie nearest (`from: 'shapes'`). drawnColliders, drawnPoints and drawnTriangles
// come from solvers/machine-drawn (passed in, so pages need not load three.js's geometry for the drops).
export function checkDrawn(spec, { drawnColliders, drawnPoints, drawnTriangles }, { tol = 1e-4, cap = 400, asDrawn = true } = {}) {
  const rows = [];
  const PRIMITIVE = ['sphere', 'capsule', 'cone', 'cylinder'], KINDS = ['box', 'roundBox', 'sphere', 'cylinder', 'capsule', 'cone', 'torus', 'tube', 'lathe', 'extrude', 'mesh'];
  const pieceFrame = pc => { const at = pc.at ?? [0, 0, 0], q = pc.quat ? qnorm(pc.quat) : pc.rotate ? qeuler(pc.rotate) : [0, 0, 0, 1]; return p => vadd(qrot(q, p), at); };
  const sdfOf = cols => { const sdfs = cols.map(c => ({ c, f: shapeSdf(c) })).filter(x => x.f); return sdfs.length ? { sdfs, d: p => Math.min(...sdfs.map(({ c, f }) => f.d(qrot(qinv(shapeQuat(c)), vsub(p, c.at ?? [0, 0, 0]))))) } : null; };
  const inOf = (pc, d) => { const toBody = pieceFrame(pc), pts = drawnPoints(pc), step = Math.max(1, Math.floor(pts.length / cap)); let inn = 0; for (let i = 0; i < pts.length; i += step) inn = Math.max(inn, d(toBody(pts[i]))); return inn; };
  // (the colliders' surface where it bounds their union: a collider's surface point inside another of them, deeper than
  // SEAM, is inside the union; one on another's surface (within SEAM) is inside it where the two faces meet back to back
  // (two boxes filling a drawn box side by side share a face inside it), and outside where they face the same way (two
  // boxes the same, or two halves' tops in one plane): their normals, the distances' gradients, tell which)
  const local = (c, p) => qrot(qinv(shapeQuat(c)), vsub(p, c.at ?? [0, 0, 0]));
  const normal = (c, f, p) => { const h = 1e-5, g = [0, 1, 2].map(e => { const a = p.slice(), b = p.slice(); a[e] += h; b[e] -= h; return f.d(local(c, a)) - f.d(local(c, b)); }), l = vlen(g); return l > 0 ? g.map(x => x / l) : g; };
  const inside = (p, j, sdfs) => sdfs.some(({ c: o, f }, i) => { if (i === j) return false; const d = f.d(local(o, p)); if (d < -SEAM) return true; if (d > SEAM) return false; return vdot(normal(o, f, p), normal(sdfs[j].c, sdfs[j].f, p)) < 0; });
  const surface = (sdfs, n) => sdfs.flatMap(({ c }, j) => surfacePoints(c, 0.002, Math.max(8, Math.floor(n / sdfs.length))).map(p => vadd(qrot(shapeQuat(c), p), c.at ?? [0, 0, 0])).filter(p => !inside(p, j, sdfs)));
  // (a point's distance to the nearest of a list of triangles; a triangle of no area, at a lathe's axis, measures nothing)
  const nearest = (p, T) => { let best = Infinity; for (const t of T) { const d = triDist(p, t); if (d < best) best = d; } return best; };
  for (const b of spec.bodies ?? []) {
    const pieces = (b.draw ?? []).map((pc, k) => ({ pc, k })).filter(({ pc }) => pc.collide !== false);
    if (!pieces.length) continue;
    if (asDrawn || b.surroundings) {
      for (const { pc, k } of pieces) {
        let cols; try { cols = drawnColliders(pc, b.kind ?? 'dynamic'); } catch { continue; }
        const S = sdfOf(cols); if (!S) continue;
        const inn = inOf(pc, S.d), toBody = pieceFrame(pc), T = drawnTriangles(pc).map(t => t.map(toBody));
        let outd = 0; for (const p of surface(S.sdfs, cap)) { const d = nearest(p, T); outd = Math.max(outd, d === Infinity ? 0 : d); }
        // (a sphere, capsule, cone or plain cylinder collides as itself, exactly: the drawing is the one that is faceted, and
        // its rows say so: exact)
        const kind = Object.keys(pc).find(x => KINDS.includes(x)), exact = cols.length === 1 && PRIMITIVE.some(x => cols[0][x] !== undefined);
        if (inn > tol || outd > tol) rows.push({ body: b.name, piece: k, ...(pc.name ? { name: pc.name } : {}), kind, in: +inn.toFixed(6), out: +outd.toFixed(6), colliders: cols.length, ...(exact ? { exact: true } : {}) });
      }
      continue;
    }
    // (the body's own shapes: its draw is only drawn)
    const shapes = (b.shapes ?? []).filter(x => !x.sensor), S = sdfOf(shapes);
    if (!S) continue;
    const T = pieces.map(({ pc }) => { const toBody = pieceFrame(pc); return drawnTriangles(pc).map(t => t.map(toBody)); }), outd = pieces.map(() => 0);
    for (const p of surface(S.sdfs, cap)) { let best = Infinity, at = -1; T.forEach((list, j) => { const d = nearest(p, list); if (d < best) { best = d; at = j; } }); if (at >= 0 && best < Infinity) outd[at] = Math.max(outd[at], best); }
    // (exact: the body's one shape is the very primitive the piece would collide as, drawnColliders', of the same size, at
    // the same place and turned the same way as far as its symmetry shows: the drawing is the faceted one. Anything else, a
    // ball of another size or place among them, is measured as it is)
    const near = (x, y, e = 1e-6) => (Array.isArray(x) ? Array.isArray(y) && x.length === y.length && x.every((v, i) => Math.abs(v - y[i]) <= e) : Math.abs(x - y) <= e);
    const isExact = pc => {
      if (shapes.length !== 1) return false;
      let cols; try { cols = drawnColliders(pc, b.kind ?? 'dynamic'); } catch { return false; }
      const c = cols.length === 1 ? cols[0] : null, s0 = shapes[0], prim = c && PRIMITIVE.find(x => c[x] !== undefined);
      if (!prim || s0[prim] === undefined) return false;
      // (turned the same way, as far as the primitive can tell: a ball any way, a cylinder or capsule about its axis and end
      // for end, a cone about its axis)
      const ya = qrot(shapeQuat(s0), [0, 1, 0]), yb = qrot(c.quat ?? [0, 0, 0, 1], [0, 1, 0]), along = vdot(ya, yb);
      const sameTurn = prim === 'sphere' || (prim === 'cone' ? along > 1 - 1e-9 : Math.abs(along) > 1 - 1e-9);
      return near(s0[prim], c[prim], 1e-9) && near(s0.at ?? [0, 0, 0], c.at ?? [0, 0, 0]) && sameTurn;
    };
    pieces.forEach(({ pc, k }, j) => {
      const inn = inOf(pc, S.d), kind = Object.keys(pc).find(x => KINDS.includes(x));
      const exact = isExact(pc);
      if (inn > tol || outd[j] > tol) rows.push({ body: b.name, piece: k, ...(pc.name ? { name: pc.name } : {}), kind, in: +inn.toFixed(6), out: +outd[j].toFixed(6), colliders: shapes.length, from: 'shapes', ...(exact ? { exact: true } : {}) });
    });
  }
  return rows;
}
const SEAM = 1e-6;   // m (chosen: a micrometre, a hundredth of the drawing's tolerance)
// (a point's distance to a triangle)
const triDist = (p, t) => triDistSafe(p, t);
function triDistRaw(p, [a, b, c]) {
  const ab = vsub(b, a), ac = vsub(c, a), ap = vsub(p, a), d1 = vdot(ab, ap), d2 = vdot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return vlen(ap);
  const bp = vsub(p, b), d3 = vdot(ab, bp), d4 = vdot(ac, bp); if (d3 >= 0 && d4 <= d3) return vlen(bp);
  const vc = d1 * d4 - d3 * d2; if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return vlen(vsub(p, vadd(a, ab.map(x => x * v)))); }
  const cp = vsub(p, c), d5 = vdot(ab, cp), d6 = vdot(ac, cp); if (d6 >= 0 && d5 <= d6) return vlen(cp);
  const vb = d5 * d2 - d1 * d6; if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return vlen(vsub(p, vadd(a, ac.map(x => x * w)))); }
  const va = d3 * d6 - d5 * d4; if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); return vlen(vsub(p, vadd(b, vsub(c, b).map(x => x * w)))); }
  const n = vcross(ab, ac), l = vlen(n); return l > 0 ? Math.abs(vdot(n, ap)) / l : vlen(ap);
}
// (a triangle of no area: the distance to its longest edge)
const triDistSafe = (p, t) => { const d = triDistRaw(p, t); if (Number.isFinite(d)) return d; let best = Infinity; for (let i = 0; i < 3; i++) { const a = t[i], b = t[(i + 1) % 3], e = vsub(b, a), ee = vdot(e, e), u = ee > 0 ? Math.max(0, Math.min(1, vdot(vsub(p, a), e) / ee)) : 0; best = Math.min(best, vlen(vsub(p, vadd(a, e.map(x => x * u))))); } return best; };

// Bodies that start inside each other: for every pair of bodies (one of them not fixed) not made to touch (spec.joined,
// a joint between them, gears and racks in mesh), how far the surface points of each one's shapes go into the other's, at
// the start (m). Listed over tol (0.1 mm).
export function checkBorn(spec, { tol = 1e-4, spacing = 0.003, cap = 300 } = {}) {
  // (pairs made to touch, as the run's audit leaves them out: joined ([a, b] or { a, b, why }), two bodies a joint joins,
  // gears and racks in mesh)
  const joined = new Set(), join = (a, b) => { joined.add(`${a}|${b}`); joined.add(`${b}|${a}`); };
  for (const j of spec.joined ?? []) { const [a, b] = Array.isArray(j) ? j : [j.a, j.b]; join(a, b); }
  for (const j of spec.joints ?? []) if (j.a && j.b) join(j.a, j.b);
  for (const g of spec.gears ?? []) join(g.a, g.b);
  for (const r of spec.racks ?? []) join(r.gear, r.rack);
  const B = (spec.bodies ?? []).map(b => {
    const p = b.at ?? [0, 0, 0], q = bodyQuat(b);
    const shapes = (b.shapes ?? []).filter(s => !s.sensor).map(s => ({ s, f: shapeSdf(s), pts: surfacePoints(s, spacing, cap).map(x => vadd(qrot(q, vadd(qrot(shapeQuat(s), x), s.at ?? [0, 0, 0])), p)) }));
    let r = 0; for (const x of shapes) for (const w of x.pts) r = Math.max(r, vlen(vsub(w, p)));
    return { b, p, q, shapes, r };
  });
  const rows = [];
  for (let i = 0; i < B.length; i++) for (let j = 0; j < B.length; j++) {
    if (i === j) continue;
    const A = B[i], C = B[j];
    if ((A.b.kind ?? 'dynamic') === 'fixed' && (C.b.kind ?? 'dynamic') === 'fixed') continue;
    if (joined.has(`${A.b.name}|${C.b.name}`) || vlen(vsub(A.p, C.p)) > A.r + C.r) continue;
    let depth = 0;
    for (const { pts } of A.shapes) for (const w of pts) for (const { s, f } of C.shapes) { if (!f) continue; const l = qrot(qinv(C.q), vsub(w, C.p)), sl = qrot(qinv(shapeQuat(s)), vsub(l, s.at ?? [0, 0, 0])); depth = Math.max(depth, -f.d(sl)); }
    if (depth > tol && i < j) rows.push({ a: A.b.name, b: C.b.name, depth: +depth.toFixed(6) });
    else if (depth > tol && !rows.some(r => r.a === C.b.name && r.b === A.b.name)) rows.push({ a: A.b.name, b: C.b.name, depth: +depth.toFixed(6) });
  }
  return rows;
}
