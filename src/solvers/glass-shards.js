// Glass shards in flight: thin prisms (a polygon on each face, the glass's thickness between) that leave the pane with the
// momentum the ball gave them, spin, fall, strike the floor, break again when they strike it hard enough, slide and lie
// flat. Between contacts a shard's motion is exact (a parabola and a steady spin: the torque-free precession of a thin
// plate over a fall of a second is neglected), so a run's pose is the same at any time asked, either way, at any time
// scale: a bake keeps each piece's segments (flight, slide, rest), not frames. Contacts are found at the step rate (4,000
// a second by default) and refined by bisection.
//
// Floor contact: an impulse at the lowest corner with restitution and Coulomb friction (glass on concrete: chosen e = 0.25,
// mu = 0.4, typical of hard brittle pieces on a floor). Secondary fracture: a strike bends a shard the way an impact bends
// a plate (curvature V / (c h), so a stress E' V / (2 c): Vandenberghe et al. 2013), concentrated at the corner it lands on
// (chosen 3 x); it snaps across where it struck when that passes annealed glass's characteristic bending strength (45 MPa,
// EN 16612), about 2 m/s onto the floor; pieces shorter than six thicknesses do not bend and only bounce. The line runs
// across the shard's long axis, give or take 35 degrees.
//
// createShards({ pieces: [{ front: [u, v, ...], back: [u, v, ...], t (release time, s), v: [x, y, z], w: [x, y, z]
//   (world, rad/s), held }], frame: { origin: [x, y, z], U, V, N } (the pane's centre and its axes in the world: u, v and
//   the normal, the way the ball travels), thickness, rho, gravity, floor (y), restitution, friction, maxGen, dt,
//   record, seed, KIc, E, strength, concentration, bounds: [xMin, xMax] (pieces break up against what stands there) })
//   -> { step(dt), time, pieces (all, the broken ones' children appended: { front, back, c, area, mass, gen, parent, born,
//        died }), pose(i, p, q) (the current pose: position and quaternion [x, y, z, w]), segments (with record),
//        events (since the last step), allEvents (with record), momentum() }
// launchAnnealed(fracture, { frame, ball: { p, v, mass, radius }, clamps, seed }) and launchTempered(...): each piece's
//   release time, velocity and spin from the impact, and the ball's velocity after (momentum conserved).
import { polyArea, polyCentroid, glassRandom, SODA_LIME } from './glass-cracks.js';

const G0 = 9.81;
const PROPS = new WeakMap();   // polygon -> its piece's mass properties
// quaternions [x, y, z, w]
const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const qexp = (w, t) => { const a = Math.hypot(w[0], w[1], w[2]) * t; if (a < 1e-12) return [0, 0, 0, 1]; const s = Math.sin(a / 2) / (a / t); return [w[0] * s, w[1] * s, w[2] * s, Math.cos(a / 2)]; };
const qrot = (q, v) => { const [x, y, z, w] = q, tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]); return [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx]; };
const qnorm = q => { const l = Math.hypot(...q) || 1; return q.map(x => x / l); };
const qslerp = (a, b, t) => { let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]; const bb = d < 0 ? b.map(x => -x) : b; d = Math.abs(d); if (d > 0.9995) return qnorm(a.map((x, k) => x + (bb[k] - x) * t)); const th = Math.acos(d), s = Math.sin(th); return a.map((x, k) => (x * Math.sin((1 - t) * th) + bb[k] * Math.sin(t * th)) / s); };
const fromBasis = (U, V, N) => {   // the rotation whose columns are U, V, N
  const m00 = U[0], m01 = V[0], m02 = N[0], m10 = U[1], m11 = V[1], m12 = N[1], m20 = U[2], m21 = V[2], m22 = N[2], tr = m00 + m11 + m22;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; return qnorm([(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, s / 4]); }
  if (m00 > m11 && m00 > m22) { const s = Math.sqrt(1 + m00 - m11 - m22) * 2; return qnorm([s / 4, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]); }
  if (m11 > m22) { const s = Math.sqrt(1 + m11 - m00 - m22) * 2; return qnorm([(m01 + m10) / s, s / 4, (m12 + m21) / s, (m02 - m20) / s]); }
  const s = Math.sqrt(1 + m22 - m00 - m11) * 2; return qnorm([(m02 + m20) / s, (m12 + m21) / s, s / 4, (m10 - m01) / s]);
};
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export { qmul, qrot, qexp, qslerp, fromBasis };
export { splitPoly };

// second moments of a polygon about its centroid: [area, Iuu (int v^2), Ivv (int u^2), Iuv (int u v)]
function moments(P) {
  const [cx, cy] = polyCentroid(P);
  let a = 0, xx = 0, yy = 0, xy = 0;
  for (let i = 0, n = P.length / 2; i < n; i++) {
    const j = (i + 1) % n, x0 = P[i * 2] - cx, y0 = P[i * 2 + 1] - cy, x1 = P[j * 2] - cx, y1 = P[j * 2 + 1] - cy, cr = x0 * y1 - x1 * y0;
    a += cr; xx += (y0 * y0 + y0 * y1 + y1 * y1) * cr; yy += (x0 * x0 + x0 * x1 + x1 * x1) * cr; xy += (x0 * y1 + 2 * x0 * y0 + 2 * x1 * y1 + x1 * y0) * cr;
  }
  const s = a < 0 ? -1 : 1;
  return [Math.abs(a) / 2, s * xx / 12, s * yy / 12, s * xy / 24];
}
const inv3 = m => {
  const [a, b, c, d, e, f, g, h, i] = m, A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g, det = a * A + b * B + c * C || 1e-30;
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
};
const mv = (m, v) => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];

// split a polygon by the line through (px, py) along (dx, dy): the two sides (Sutherland-Hodgman on each half-plane)
function splitPoly(P, px, py, dx, dy) {
  const nx = -dy, ny = dx, side = s => { const out = []; const n = P.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, ax = P[i * 2], ay = P[i * 2 + 1], bx = P[j * 2], by = P[j * 2 + 1], da = ((ax - px) * nx + (ay - py) * ny) * s, db = ((bx - px) * nx + (by - py) * ny) * s;
      if (da >= 0) out.push(ax, ay);
      if ((da >= 0) !== (db >= 0)) { const t = da / (da - db); out.push(ax + (bx - ax) * t, ay + (by - ay) * t); }
    }
    return out; };
  return [side(1), side(-1)];
}

export function createShards(o) { const it = createShardsJob(o, Infinity); let r = it.next(); while (!r.done) r = it.next(); return r.value; }

// the same as a resumable job (yields every `batch` pieces made: a page makes ten thousand over frames)
export function* createShardsJob(o, batch = 1500) {
  const F = o.frame, h = o.thickness, rho = o.rho ?? SODA_LIME.rho, g = o.gravity ?? G0, floor = o.floor ?? 0;
  const e = o.restitution ?? 0.25, mu = o.friction ?? 0.4, maxGen = o.maxGen ?? 3, dtS = o.dt ?? 1 / 4000;
  const Ep = (o.E ?? SODA_LIME.E) / (1 - SODA_LIME.nu ** 2), Gc = (o.KIc ?? SODA_LIME.KIc) ** 2 / Ep, cPlate = Math.sqrt(Ep / rho);
  // a strike bends a shard as a struck plate bends (curvature V / (c h): stress E' V / (2 c)), concentrated at the corner it
  // lands on (chosen 3); it snaps where that passes annealed glass's characteristic bending strength (45 MPa, EN 16612)
  const fk = o.strength ?? 45e6, kc = o.concentration ?? 3;
  const rnd = glassRandom(o.seed ?? 11), record = !!o.record;
  const q0 = fromBasis(F.U, F.V, F.N);
  const pieces = [], state = [], segments = [], allEvents = [];
  let events = [], time = 0;
  const local = (u, v) => [F.origin[0] + F.U[0] * u + F.V[0] * v, F.origin[1] + F.U[1] * u + F.V[1] * v, F.origin[2] + F.U[2] * u + F.V[2] * v];

  // a piece: its polygons about its own centroid, its corners (for contacts), mass and inertia (kept for the same
  // polygons next time: a tempered pane's cells are the same from one shot to the next)
  const addPiece = (front, back, extra) => {
    const known = PROPS.get(front);
    if (known && known.back === back && known.h === h && known.rho === rho) { const pc = { id: pieces.length, ...known.pc, gen: 0, parent: -1, born: 0, died: Infinity, ...extra }; pieces.push(pc); return pc; }
    const mean = front.map((x, k) => (x + back[k]) / 2), c = polyCentroid(mean);
    const fr = front.map((x, k) => x - c[k & 1]), bk = back.map((x, k) => x - c[k & 1]);
    const [A, Iv, Iu, Iuv] = moments(mean), m = rho * A * h;
    const Ib = [rho * h * Iv + m * h * h / 12, -rho * h * Iuv, 0, -rho * h * Iuv, rho * h * Iu + m * h * h / 12, 0, 0, 0, rho * h * (Iu + Iv)];
    const corners = []; for (let k = 0; k < fr.length; k += 2) corners.push([fr[k], fr[k + 1], -h / 2], [bk[k], bk[k + 1], h / 2]);
    let rb = 0; for (const p of corners) rb = Math.max(rb, Math.hypot(...p));
    // the long axis (for where a strike snaps it)
    const ang = 0.5 * Math.atan2(2 * Iuv, Iu - Iv);
    const props = { front: fr, back: bk, c, area: A, mass: m, IbInv: inv3(Ib), corners, rb, axis: [Math.cos(ang), Math.sin(ang)] };
    if (Array.isArray(front)) PROPS.set(front, { back, h, rho, pc: props });
    const pc = { id: pieces.length, ...props, gen: 0, parent: -1, born: 0, died: Infinity, ...extra };
    pieces.push(pc);
    return pc;
  };
  // bounds [xMin, xMax]: what stands either side along the line (the next target, the last one): a piece that reaches it
  // breaks up against it there (the time it crosses, exact for a flight or a slide)
  const xMin = o.bounds?.[0] ?? -Infinity, xMax = o.bounds?.[1] ?? Infinity;
  const crossing = s => {
    const x0 = s.p[0], vx = s.v[0]; if (vx === 0) return Infinity;
    if (s.kind === 0) { if (vx > 0 && xMax < Infinity) return s.t0 + Math.max((xMax - x0) / vx, 0); if (vx < 0 && xMin > -Infinity) return s.t0 + Math.max((xMin - x0) / vx, 0); return Infinity; }
    if (s.kind === 1 && s.dur > 0) {
      // x = x0 + vx (tau - tau^2 / (2 dur)), furthest at tau = dur
      const wall = vx > 0 ? xMax : xMin, reach = x0 + vx * s.dur / 2;
      if (!Number.isFinite(wall) || (vx > 0 ? reach < wall : reach > wall)) return Infinity;
      // (the first of the two roots, whichever way it slides; one already past the bound is there now)
      return s.t0 + s.dur * (1 - Math.sqrt(1 - Math.min(Math.max(2 * (wall - x0) / (vx * s.dur), 0), 1)));
    }
    return Infinity;
  };
  const begin = (i, t, kind, p, v, q, w, extra = {}) => {
    const s = { i, t0: t, kind, p: p.slice(), v: v.slice(), q: q.slice(), w: w.slice(), ...extra };
    if (kind === 0) {   // when its bounding sphere could first reach the floor
      const pc = pieces[i], reach = pc.rb < 0.012 ? Math.max(h / 2, pc.rb * 0.55) : pc.rb;
      const a = -g / 2, b = v[1], cc = p[1] - floor - reach, disc = b * b - 4 * a * cc;
      s.check = cc <= 0 ? (b > 0 ? t + 2 * b / g : t) : t + (-b - Math.sqrt(Math.max(disc, 0))) / (2 * a);
    }
    s.wall = crossing(s);
    state[i] = s; if (record) segments.push(s);
    return s;
  };
  const at = (s, t, outP, outQ) => {
    const tau = Math.max(t - s.t0, 0);
    if (s.kind === 0) {
      outP[0] = s.p[0] + s.v[0] * tau; outP[1] = s.p[1] + s.v[1] * tau - g * tau * tau / 2; outP[2] = s.p[2] + s.v[2] * tau;
      const r = qmul(qexp(s.w, tau), s.q); outQ[0] = r[0]; outQ[1] = r[1]; outQ[2] = r[2]; outQ[3] = r[3];
    } else if (s.kind === 1) {
      const tt = Math.min(tau, s.dur), k = s.dur > 0 ? tt - tt * tt / (2 * s.dur) : 0;
      outP[0] = s.p[0] + s.v[0] * k; outP[1] = s.p[1]; outP[2] = s.p[2] + s.v[2] * k;
      const r = qslerp(s.q, s.qTo, Math.min(tau / 0.04, 1)); outQ[0] = r[0]; outQ[1] = r[1]; outQ[2] = r[2]; outQ[3] = r[3];
    } else { outP[0] = s.p[0]; outP[1] = s.p[1]; outP[2] = s.p[2]; outQ[0] = s.q[0]; outQ[1] = s.q[1]; outQ[2] = s.q[2]; outQ[3] = s.q[3]; }
  };
  const P_ = [0, 0, 0], Q_ = [0, 0, 0, 1];
  const lowest = (pc, p, q) => { let lo = Infinity, at2 = null; for (const c of pc.corners) { const r = qrot(q, c); const y = p[1] + r[1]; if (y < lo) { lo = y; at2 = r; } } return [lo, at2]; };
  const emit = ev => { events.push(ev); if (record) allEvents.push(ev); };

  let made = 0;
  for (const src of o.pieces) {
    const pc = addPiece(src.front, src.back, { held: !!src.held, release: src.t ?? 0, times: src.times });
    const p = local(pc.c[0], pc.c[1]);
    begin(pc.id, 0, 2, p, [0, 0, 0], q0, [0, 0, 0]);
    pc.launch = { v: src.v ?? [0, 0, 0], w: src.w ?? [0, 0, 0] };
    if (++made % batch === 0) yield made;
  }

  const settle = (i, t, p, q, v) => {
    const pc = pieces[i], n = qrot(q, [0, 0, 1]), up = n[1] >= 0 ? 1 : -1;
    // the shortest turn that lays its face on the floor, the same heading kept
    const from = n.map(x => x * up), axis = cross(from, [0, 1, 0]), s = Math.hypot(...axis), c2 = from[1];
    const turn = s < 1e-9 ? [0, 0, 0, 1] : qnorm([axis[0] / s * Math.sin(Math.atan2(s, c2) / 2), axis[1] / s * Math.sin(Math.atan2(s, c2) / 2), axis[2] / s * Math.sin(Math.atan2(s, c2) / 2), Math.cos(Math.atan2(s, c2) / 2)]);
    const qTo = qmul(turn, q), vh = [v[0], 0, v[2]], sp = Math.hypot(vh[0], vh[2]), dur = sp / (mu * g);
    begin(i, t, 1, [p[0], floor + h / 2, p[2]], dur > 0 ? [vh[0] * 2 / 2, 0, vh[2]] : [0, 0, 0], q, [0, 0, 0], { qTo, dur });
    pc.restAt = t + Math.max(dur, 0.04);
  };

  const strike = (i, t) => {
    const pc = pieces[i], s = state[i];
    at(s, t, P_, Q_);
    const p = P_.slice(), q = Q_.slice(), tau = t - s.t0;
    const v = [s.v[0], s.v[1] - g * tau, s.v[2]], w = s.w.slice();
    const [lo, r] = lowest(pc, p, q);
    p[1] += floor - lo;                          // resting on the floor at the contact
    const R = qrot.bind(null, q), Ii = (() => {   // world inverse inertia R Ib^-1 R^T
      const cols = [0, 1, 2].map(k => R([k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0]));
      const M = new Array(9).fill(0);
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) { let acc = 0; for (let k = 0; k < 3; k++) for (let l = 0; l < 3; l++) acc += cols[k][a] * pc.IbInv[k * 3 + l] * cols[l][b]; M[a * 3 + b] = acc; }
      return M;
    })();
    const n = [0, 1, 0], vc = v.map((x, k) => x + cross(w, r)[k]), vn = dot(vc, n);
    const Kn = 1 / pc.mass + dot(n, cross(mv(Ii, cross(r, n)), r));
    const jn = vn < 0 ? -(1 + e) * vn / Kn : 0;
    const vt = vc.map((x, k) => x - vn * n[k]), vts = Math.hypot(...vt);
    let J = n.map(x => x * jn);
    if (vts > 1e-9 && jn > 0) {
      const tt = vt.map(x => x / vts), Kt = 1 / pc.mass + dot(tt, cross(mv(Ii, cross(r, tt)), r)), jt = Math.min(mu * jn, vts / Kt);
      J = J.map((x, k) => x - tt[k] * jt);
    }
    for (let k = 0; k < 3; k++) v[k] += J[k] / pc.mass;
    const dw = mv(Ii, cross(r, J)); for (let k = 0; k < 3; k++) w[k] += dw[k];
    pc.hits = (pc.hits ?? 0) + 1;
    const Ein = 0.5 * vn * vn / Kn;
    const at3 = [p[0] + r[0], floor, p[2] + r[2]];
    emit({ t, kind: 'hit', p: at3, speed: -vn, energy: Ein, mass: pc.mass, size: pc.rb * 2, piece: i, material: 'glass' });
    // secondary fracture: across the shard through where it struck
    if (pc.gen < maxGen && pc.area > 4e-5 && -vn > 0.5) {
      const loc = qrot([-q[0], -q[1], -q[2], q[3]], r), ang = (rnd() - 0.5) * 1.2, ax = pc.axis;
      const dx = -ax[1] * Math.cos(ang) - ax[0] * Math.sin(ang), dy = ax[0] * Math.cos(ang) - ax[1] * Math.sin(ang);
      // (struck at a corner or an end, a shard snaps some way along its length, where the bending wave from the strike
      // peaks: chosen a quarter to three fifths of its span in from the struck end)
      const mean = pc.front.map((x, k) => (x + pc.back[k]) / 2);
      const prj = []; for (let k = 0; k < mean.length; k += 2) prj.push(mean[k] * ax[0] + mean[k + 1] * ax[1]);
      const lo = Math.min(...prj), hi = Math.max(...prj), at = loc[0] * ax[0] + loc[1] * ax[1], fromLo = at - lo < hi - at;
      const along = fromLo ? lo + (hi - lo) * (0.25 + 0.35 * rnd()) : hi - (hi - lo) * (0.25 + 0.35 * rnd());
      const off = along - at, sx = loc[0] + ax[0] * off, sy = loc[1] + ax[1] * off;
      const [A, B] = splitPoly(mean, sx, sy, dx, dy);
      // the crack's length across the shard
      let L = 0; if (A.length >= 6 && B.length >= 6) { const proj = []; for (let k = 0; k < mean.length; k += 2) proj.push((mean[k] - sx) * dx + (mean[k + 1] - sy) * dy); L = Math.max(...proj) - Math.min(...proj); }
      const aA = A.length >= 6 ? Math.abs(polyArea(A)) : 0, aB = B.length >= 6 ? Math.abs(polyArea(B)) : 0;
      // (its length along its long axis is the span that bends)
      const span = hi - lo;
      if (L > 0 && span > 6 * h && Ep * -vn / (2 * cPlate) * kc > fk && aA > pc.area * 0.06 && aB > pc.area * 0.06) {
        pc.died = t; state[i] = null;
        emit({ t, kind: 'split', p: at3, speed: -vn, energy: Gc * h * L, mass: pc.mass, size: L, piece: i, count: 2, material: 'glass' });
        const normal = qrot(q, [-dy, dx, 0]);
        for (const [poly, sgn] of [[A, 1], [B, -1]]) {
          const ch = addPiece(poly, poly, { gen: pc.gen + 1, parent: i, born: t, held: false, release: t, times: new Array(poly.length / 2).fill(t) });
          const off = qrot(q, [ch.c[0], ch.c[1], 0]), pp = [p[0] + off[0], p[1] + off[1], p[2] + off[2]];
          const vv = v.map((x, k) => x + cross(w, off)[k] + normal[k] * sgn * (0.15 + 0.25 * rnd()));
          const ww = w.map(x => x * (0.85 + 0.15 * rnd()));   // (a break takes a little of the spin, never adds to it)
          // its polygon is about its own centroid now: the parent's rotation carries over
          begin(ch.id, t, 0, pp, vv, q, ww); active.add(ch.id);
        }
        return;
      }
    }
    const speed = Math.hypot(...v) + Math.hypot(...w) * pc.rb;
    if (pc.hits >= 3 || speed < 0.7) settle(i, t, p, q, v);
    else begin(i, t, 0, p, v, q, w);
  };

  // the pieces waiting to be let go, in order; the ones moving now
  const pending = pieces.filter(pc => !pc.held && pc.launch && Number.isFinite(pc.release)).sort((a, b) => a.release - b.release).map(pc => pc.id);
  let next = 0;
  const active = new Set();
  function step(dt) {
    events = [];
    const tEnd = time + dt;
    while (time < tEnd - 1e-12) {
      const t1 = Math.min(time + dtS, tEnd);
      while (next < pending.length && pieces[pending[next]].release <= t1) {
        // released: from where it rests, with the velocity the impact gave it
        const i = pending[next++], pc = pieces[i], t = Math.max(pc.release, time);
        at(state[i], t, P_, Q_); begin(i, t, 0, P_, pc.launch.v, Q_, pc.launch.w); pc.launch = null; active.add(i);
      }
      for (const i of active) {
        const pc = pieces[i], s = state[i];
        if (!s || s.kind === 2) { active.delete(i); continue; }
        if (s.wall <= t1) {
          at(s, s.wall, P_, Q_);
          emit({ t: s.wall, kind: 'split', p: P_.slice(), speed: Math.hypot(...s.v), energy: 0.5 * pc.mass * (s.v[0] ** 2 + s.v[2] ** 2), mass: pc.mass, size: pc.rb * 2, piece: i, count: 0, material: 'glass', against: 'bounds' });
          pc.died = s.wall; state[i] = null; active.delete(i); continue;
        }
        if (s.kind === 1) { if (t1 >= pc.restAt) { at(s, pc.restAt, P_, Q_); begin(i, pc.restAt, 2, P_, [0, 0, 0], Q_, [0, 0, 0]); active.delete(i); } continue; }
        if (s.kind !== 0 || t1 < s.check) continue;
        // a small fragment strikes when its bounding sphere does (solved exactly when the flight began)
        if (pc.rb < 0.012) { const tc = Math.max(s.check, s.t0 + 1e-7); if (tc <= t1) { strike(i, tc); } continue; }
        at(s, t1, P_, Q_);
        const [lo] = lowest(pc, P_, Q_);
        if (lo > floor) continue;
        // bisect for the moment of contact
        let a = Math.max(time, s.t0, s.check - dtS), b = t1;
        at(s, a, P_, Q_); if (lowest(pc, P_, Q_)[0] <= floor) a = s.t0;
        for (let k = 0; k < 12; k++) { const m = (a + b) / 2; at(s, m, P_, Q_); if (lowest(pc, P_, Q_)[0] > floor) a = m; else b = m; }
        strike(i, b);
      }
      time = t1;
    }
  }

  function pose(i, p, q) { const s = state[i]; if (!s) { p[0] = p[1] = p[2] = 0; q[0] = q[1] = q[2] = 0; q[3] = 1; return false; } at(s, time, p, q); return true; }
  function momentum(t = time) {
    const M = [0, 0, 0];
    for (let i = 0; i < pieces.length; i++) {
      const s = state[i], pc = pieces[i]; if (!s || pc.held) continue;
      const v = s.kind === 0 ? [s.v[0], s.v[1] - g * (t - s.t0), s.v[2]] : [0, 0, 0];
      for (let k = 0; k < 3; k++) M[k] += pc.mass * v[k];
    }
    return M;
  }
  return { step, pose, momentum, pieces, segments, allEvents, get events() { return events; }, get time() { return time; }, at, state, local, q0 };
}

// evaluate a recorded run: each piece's segments in time order -> its pose at any time
export function shardPlayer(pieces, segments, { gravity = G0, frame } = {}) {
  const byPiece = pieces.map(() => []);
  for (const s of segments) byPiece[s.i].push(s);
  for (const l of byPiece) l.sort((a, b) => a.t0 - b.t0);
  const g = gravity;
  // poseIf: the same, but says when nothing has moved since the last call for that piece (still at rest in the same
  // segment, or still not there), so a page re-places only the pieces that move: 0 not there, 1 placed, 2 unchanged
  const last = new Int32Array(pieces.length).fill(-2);
  return {
    poseIf(i, t, p, q) {
      const pc = pieces[i];
      if (t < pc.born || t >= pc.died) { if (last[i] === -1) return 2; last[i] = -1; return 0; }
      const l = byPiece[i]; if (!l.length) { if (last[i] === -1) return 2; last[i] = -1; return 0; }
      let lo = 0, hi = l.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (l[m].t0 <= t) lo = m; else hi = m - 1; }
      const s = l[lo];
      const still = s.kind === 2 || (s.kind === 1 && t - s.t0 >= Math.max(s.dur, 0.04));   // (at rest, or slid to a stop)
      if (still && last[i] === lo) return 2;
      last[i] = lo;
      this.pose(i, t, p, q);
      return 1;
    },
    pose(i, t, p, q) {
      const pc = pieces[i];
      if (t < pc.born || t >= pc.died) return false;
      const l = byPiece[i]; if (!l.length) return false;
      let lo = 0, hi = l.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (l[m].t0 <= t) lo = m; else hi = m - 1; }
      const s = l[lo], tau = Math.max(t - s.t0, 0);
      if (s.kind === 0) {
        p[0] = s.p[0] + s.v[0] * tau; p[1] = s.p[1] + s.v[1] * tau - g * tau * tau / 2; p[2] = s.p[2] + s.v[2] * tau;
        const r = qmul(qexp(s.w, tau), s.q); q[0] = r[0]; q[1] = r[1]; q[2] = r[2]; q[3] = r[3];
      } else if (s.kind === 1) {
        const tt = Math.min(tau, s.dur), k = s.dur > 0 ? tt - tt * tt / (2 * s.dur) : 0;
        p[0] = s.p[0] + s.v[0] * k; p[1] = s.p[1]; p[2] = s.p[2] + s.v[2] * k;
        const r = qslerp(s.q, s.qTo, Math.min(tau / 0.04, 1)); q[0] = r[0]; q[1] = r[1]; q[2] = r[2]; q[3] = r[3];
      } else { p[0] = s.p[0]; p[1] = s.p[1]; p[2] = s.p[2]; q[0] = s.q[0]; q[1] = s.q[1]; q[2] = s.q[2]; q[3] = s.q[3]; }
      return true;
    },
  };
}

// The impact's kinematics for an annealed pane's pieces (the cone's wedges and the shards):
//  - in the ball's path (within its radius of the impact): pushed ahead of the ball, a little faster than it (they spring
//    off its face) and spread outward off its curve, each when the ball's front reaches it (the cone first);
//  - beyond it: the plate's own motion under the ball, w = V t f(r / r_f) with f(x) = 1 - x^2 + 2 x^2 ln x and
//    r_f = (c h t)^1/2 (Vandenberghe et al. 2013, after Love 1944), whose velocity is V (1 - r^2 / r_f^2), taken when the
//    ball has gone a radius past the pane; its gradient across a shard gives the shard's spin;
//  - pieces that touch a clamp stay; the rest fall once free (a short wait while they unlock from their neighbours, chosen
//    (2 x 0.3 mm / g)^1/2 = 8 ms, as the cracks open by a fraction of a millimetre);
// the ball loses exactly the momentum the pieces carry.
export function launchAnnealed(fr, opts) { const it = launchAnnealedJob(fr, opts); let r = it.next(); while (!r.done) r = it.next(); return r.value; }

// the same as a resumable job (yields every 60 pieces)
export function* launchAnnealedJob(fr, { frame, ball, clamps = [], seed = 5, glass = SODA_LIME }, batch = 60) {
  const g = { ...SODA_LIME, ...glass }, rnd = glassRandom(seed), h = fr.thickness, [iu, iv] = fr.impact;
  const N = frame.N, vN = dot(ball.v, N), Rb = ball.radius, mb = ball.mass;
  const Ep = g.E / (1 - g.nu * g.nu), c = Math.sqrt(Ep / g.rho);
  const tPass = (h + Rb) / Math.max(vN, 1), Rpush = Math.sqrt(c * h * tPass), unlock = Math.sqrt(2 * 0.0003 / G0);
  const inClamp = (P) => clamps.some(b => { for (let k = 0; k < P.length; k += 2) if (P[k] >= b.min[0] && P[k] <= b.max[0] && P[k + 1] >= b.min[1] && P[k + 1] <= b.max[1]) return true; return false; });
  const all = [...fr.plug.map(s => ({ ...s, plug: true })), ...fr.shards];
  const world = (a, b, n) => [frame.U[0] * a + frame.V[0] * b + N[0] * n, frame.U[1] * a + frame.V[1] * b + N[1] * n, frame.U[2] * a + frame.V[2] * b + N[2] * n];
  // first the pieces and their own random numbers, then the ball's speed after: m_b v_N = m_b v' + sum(ahead) m f v' + p_rest
  const info = [];
  for (const s of all) {
    const mean = s.front.map((x, k) => (x + s.back[k]) / 2), [cu, cv] = polyCentroid(mean), du = cu - iu, dv = cv - iv, r = Math.hypot(du, dv);
    info.push({ s, du, dv, r, m: g.rho * s.area * h, held: !s.plug && inClamp(s.front), ahead: !!s.plug || r < Rb, f: 1.04 + 0.1 * rnd(), spread: 0.6 + 0.8 * rnd(), spin: [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5], wait: 0.5 + rnd() });
    if (info.length % batch === 0) yield info.length;
  }
  // the plate's velocity where a piece is when it comes free (the bent region grows as (c h t)^1/2 until the ball is past)
  const bend = (r, t) => { const R2 = c * h * Math.min(Math.max(t, 0), tPass); return r * r < R2 ? vN * (1 - r * r / R2) : 0; };
  let mAhead = 0, pRest = 0;
  for (const p of info) { if (p.held) continue; p.vb = bend(p.r, p.s.t); if (p.ahead) mAhead += p.m * p.f; else pRest += p.m * p.vb; }
  const vAfter = (mb * vN - pRest) / (mb + mAhead);
  const out = info.map(p => {
    const { s, du, dv, r, m, held } = p;
    let vn = 0, vr = 0, w = [0, 0, 0], t = s.t;
    if (p.ahead) {
      vn = vAfter * p.f; vr = vAfter * 0.25 * Math.min(r / Rb, 1) * p.spread; w = world(p.spin[0] * 400, p.spin[1] * 400, p.spin[2] * 200);
      // it goes when the ball's front reaches its nearest corner: the ball's section is r wide once it has pressed in
      // R - (R^2 - r^2)^1/2, so the cone (a few millimetres across) is driven out first and the glass round it after
      let rMin = Infinity; for (let k = 0; k < s.back.length; k += 2) rMin = Math.min(rMin, Math.hypot(s.back[k] - iu, s.back[k + 1] - iv));
      if (!s.plug) t = Math.max(s.t, (Rb - Math.sqrt(Math.max(Rb * Rb - Math.min(rMin, Rb) ** 2, 0))) / Math.max(vN, 1));
    }
    else if (p.vb > 0) {
      const R2 = c * h * Math.min(s.t, tPass);
      vn = p.vb;
      const dvdr = -2 * vN * r / R2;                           // its spin: the velocity's gradient across it
      w = world(dvdr * dv / r, -dvdr * du / r, p.spin[2] * 20); vr = vn * 0.05;
    } else { t = s.t + unlock * p.wait; w = world(p.spin[0] * 2, p.spin[1] * 2, p.spin[2] * 2); }
    const v = held ? [0, 0, 0] : world(du / (r || 1) * vr, dv / (r || 1) * vr, vn);
    return { front: s.front, back: s.back, times: s.times, t, v, w: held ? [0, 0, 0] : w, held, m };
  });
  // the ball's exact velocity after: what it had less what every piece that moves now carries
  const P = [0, 0, 0]; for (const s of out) if (!s.held) for (let k = 0; k < 3; k++) P[k] += s.m * s.v[k];
  const vBall = ball.v.map((x, k) => x - P[k] / mb);
  return { pieces: out, ball: vBall, transferred: P, Rpush, tPass };
}

// Tempered: the front frees each fragment as it passes; those in the ball's path go ahead of it, those within the plate's
// bent region fly out with its motion, the rest are let go as the pane unlocks (the fragments below and beside must move a
// fraction of a millimetre first: chosen 0.3 mm, so (2 x 0.3 mm / g)^1/2 = 8 ms a fragment's width, a front climbing from
// the hole and the free bottom edge), with a little of the stored energy as their speed (chosen 1 % of U_D: 0.4 m/s); the
// fragments at the clamps and one round them stay held.
export function launchTempered(tf, opts) { const it = launchTemperedJob(tf, opts); let r = it.next(); while (!r.done) r = it.next(); return r.value; }

// the same as a resumable job (yields between its passes over the fragments and every few thousand of them)
export function* launchTemperedJob(tf, { frame, ball, clamps = [], seed = 9, glass = SODA_LIME }, batch = 2500) {
  const g = { ...SODA_LIME, ...glass }, rnd = glassRandom(seed), h = tf.thickness, [iu, iv] = tf.impact;
  const N = frame.N, vN = dot(ball.v, N), Rb = ball.radius, mb = ball.mass;
  const Ep = g.E / (1 - g.nu * g.nu), c = Math.sqrt(Ep / g.rho);
  const tPass = (h + Rb) / Math.max(vN, 1), Rpush = Math.sqrt(c * h * tPass), unlock = Math.sqrt(2 * 0.0003 / G0);
  const vStored = Math.sqrt(2 * 0.01 * tf.U / g.rho);
  const world = (a, b, n) => [frame.U[0] * a + frame.V[0] * b + N[0] * n, frame.U[1] * a + frame.V[1] * b + N[1] * n, frame.U[2] * a + frame.V[2] * b + N[2] * n];
  const cells = tf.cells, n = cells.length;
  // the fragments by grid place, to find neighbours
  const NX = tf.nx, NY = tf.ny, idxA = new Int32Array(NX * NY).fill(-1); cells.forEach((cl, k) => { idxA[cl.gj * NX + cl.gi] = k; });
  const idx = { get: key => key }; const at = (i, j) => (i < 0 || j < 0 || i >= NX || j >= NY ? -1 : idxA[j * NX + i]);
  const held = new Uint8Array(n);
  const inClamp = cl => clamps.some(b => cl.c[0] >= b.min[0] - 0.004 && cl.c[0] <= b.max[0] + 0.004 && cl.c[1] >= b.min[1] - 0.004 && cl.c[1] <= b.max[1] + 0.004);
  cells.forEach((cl, k) => { if (inClamp(cl)) held[k] = 1; });
  // release times: Dijkstra from the hole and the bottom edge, a fragment freed once one below or beside it has moved
  const tRel = new Float64Array(n).fill(Infinity), mode = new Uint8Array(n);
  const open = [];
  cells.forEach((cl, k) => {
    if (held[k]) return;
    const r = Math.hypot(cl.c[0] - iu, cl.c[1] - iv);
    const R2 = c * h * Math.min(cl.t, tPass);
    if (r < Rb || r * r < R2) { tRel[k] = cl.t; mode[k] = r < Rb ? 1 : 2; open.push(k); }
    else if (cl.gj === 0) { tRel[k] = cl.t + unlock; mode[k] = 3; open.push(k); }
  });
  const pq = open.map(k => [tRel[k], k]).sort((a, b) => a[0] - b[0]);
  const heapPush = x => { pq.push(x); let i = pq.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (pq[p][0] <= pq[i][0]) break; [pq[p], pq[i]] = [pq[i], pq[p]]; i = p; } };
  const heapPop = () => { const top = pq[0], last = pq.pop(); if (pq.length) { pq[0] = last; let i = 0; for (;;) { const l = i * 2 + 1, r = l + 1; let m = i; if (l < pq.length && pq[l][0] < pq[m][0]) m = l; if (r < pq.length && pq[r][0] < pq[m][0]) m = r; if (m === i) break; [pq[m], pq[i]] = [pq[i], pq[m]]; i = m; } } return top; };
  const done = new Uint8Array(n);
  yield 0;
  let pops = 0;
  while (pq.length) {
    const [t, k] = heapPop(); if (done[k]) continue; done[k] = 1;
    if (++pops % batch === 0) yield pops;
    const cl = cells[k];
    for (const [di, dj, w] of [[0, 1, 1], [1, 0, 1.6], [-1, 0, 1.6], [0, -1, 2.5]]) {   // freed upward first, then sideways
      const m = at(cl.gi + di, cl.gj + dj); if (m < 0 || held[m] || done[m]) continue;
      const tt = Math.max(t + unlock * w * (0.7 + 0.6 * rnd()), cells[m].t);
      if (tt < tRel[m]) { tRel[m] = tt; mode[m] = 3; heapPush([tt, m]); }
    }
  }
  const out = [];
  const P = [0, 0, 0];
  let vAfter = vN;
  // the ball's speed after, from the momentum the fragments in its path and the bent region take
  for (let iter = 0; iter < 3; iter++) {
    let pRest = 0, mAhead = 0;
    cells.forEach((cl, k) => { const m = g.rho * cl.area * h, r = Math.hypot(cl.c[0] - iu, cl.c[1] - iv); if (mode[k] === 1) mAhead += m * 1.09; else if (mode[k] === 2) pRest += m * vN * (1 - r * r / (c * h * Math.min(cl.t, tPass))); });
    vAfter = (mb * vN - pRest) / (mb + mAhead);
  }
  yield n;
  for (let k = 0; k < n; k++) {
    if (k && k % batch === 0) yield k;
    const cl = cells[k];
    const m = g.rho * cl.area * h, du = cl.c[0] - iu, dv = cl.c[1] - iv, r = Math.hypot(du, dv) || 1;
    let v = [0, 0, 0], w = [0, 0, 0];
    const rand3 = s => world((rnd() - 0.5) * s, (rnd() - 0.5) * s, (rnd() - 0.5) * s);
    if (mode[k] === 1) { const vn = vAfter * (1.04 + 0.1 * rnd()), vr = vAfter * 0.25 * Math.min(r / Rb, 1); v = world(du / r * vr, dv / r * vr, vn); w = rand3(600); }
    else if (mode[k] === 2) { const vn = vN * (1 - r * r / (c * h * Math.min(cl.t, tPass))); v = world(du / r * vn * 0.08, dv / r * vn * 0.08, vn); w = rand3(300); }
    else if (mode[k] === 3) { const d = rand3(1), l = Math.hypot(...d) || 1; v = d.map(x => x / l * vStored * (0.5 + rnd())); w = rand3(60); }
    out.push({ front: cl.poly, back: cl.poly, times: cl.times, t: tRel[k], v, w, held: !!held[k] || tRel[k] === Infinity, m, mode: mode[k] });
  }
  // the stored energy's kicks are the pane's own: they sum to nothing (the mean taken out)
  const K3 = [0, 0, 0]; let M3 = 0;
  for (const p of out) if (!p.held && p.mode === 3) { M3 += p.m; for (let a = 0; a < 3; a++) K3[a] += p.m * p.v[a]; }
  for (const p of out) if (!p.held && p.mode === 3) for (let a = 0; a < 3; a++) p.v[a] -= K3[a] / M3;
  for (const p of out) { if (p.held) { p.v = [0, 0, 0]; p.w = [0, 0, 0]; continue; } for (let a = 0; a < 3; a++) P[a] += p.m * p.v[a]; }
  // the stored energy's share pushes fragments both ways (it is the pane's own, and sums to nothing over many); the ball
  // gives up exactly what the ones it and the bent plate moved carry
  const vBall = ball.v.map((x, k) => x - P[k] / mb);
  return { pieces: out, ball: vBall, transferred: P, Rpush, tPass, vStored };
}

// the shards as rigid bodies that collide (Rapier): see glass-rigid.js
export { createShardWorld, createShardWorldJob, shardTracks } from './glass-rigid.js';
