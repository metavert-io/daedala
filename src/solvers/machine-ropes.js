// A machine's ropes as they hang: each rope drawn as a chain of beads (position-based, inextensible) between its two ends,
// as long as the machine's rope is, so it runs straight when the rope is taut, sags when it is slack, wraps the pulleys it
// runs over and goes round whatever lies in its way (pushing on it), and after a cut its two halves fall and dangle from
// what still holds them. The machine's own rope (a constraint between its ends, taut only) still carries the load; the chain
// is the rope's shape, for drawing and for the interpenetration audit, and its contacts are pushed back on the bodies.
//
// createRopeChains(M, { spacing (m between beads, 0.006), substeps (8), iterations (12), gravity, damping (1/s, 2),
//   friction (0.3), radius (m, a rope's own: spec look.radius, 0.0012), contacts (true) }) -> {
//   chains: [{ rope, n, P (Float64Array xyz) }], step(dt) (after the machine's frame), points(rope) -> Float32Array }
// The chain's length: the machine's rope length less what its drums have wound, plus what wrapping the pulleys' wheels
// takes beyond the straight lines through their points (measured as the chain first settles taut).
// ropeBeads(M, { spacing }) -> each rope's bead count (3 to ROPE_BEADS), as createRopeChains makes them: what a caller
// counts before anything is made (its recorded frames, its work). ROPE_SETTLE: the substeps a chain settles taut in first.
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], len = a => Math.hypot(a[0], a[1], a[2]);
export const ROPE_BEADS = 400, ROPE_SETTLE = 120;
const wound = r => { let w = 0; for (const e of r.ends) if (e.kind === 'drum') w += e.wrap * e.radius * e.turn.angle; return w; };
const pathLength = pts => { let s = 0; for (let i = 1; i < pts.length; i++) s += len(sub(pts[i], pts[i - 1])); return s; };
const pathOf = (M, r) => [M.endPoint(r.ends[0]), ...r.over, M.endPoint(r.ends[1])];
const chainLength = (M, r) => Math.max(r.L0 - wound(r), pathLength(pathOf(M, r)));
const beadsOf = (L, spacing) => Math.max(3, Math.min(ROPE_BEADS, Math.ceil(L / spacing) + 1));
export const ropeBeads = (M, o = {}) => M.ropes.map(r => beadsOf(chainLength(M, r), o.spacing ?? 0.006));

export function createRopeChains(M, o = {}) {
  const spacing = o.spacing ?? 0.006, substeps = o.substeps ?? 8, iters = o.iterations ?? 12, g = o.gravity ?? 9.81, damp = o.damping ?? 2, mu = o.friction ?? 0.3;
  const chains = [];
  for (const r of M.ropes) {
    const radius = r.spec.look?.radius ?? r.spec.radius ?? o.radius ?? 0.0012;
    // the path at the start: end, over points, end; beads evenly along it
    const path = pathOf(M, r);
    const L = chainLength(M, r), n = beadsOf(L, spacing);
    const P = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) P.set(along(path, L * i / (n - 1)), i * 3);
    const exclude = new Set(r.ends.filter(e => e.body).map(e => e.body.name));
    chains.push({ rope: r, name: r.name, n, P, prev: Float64Array.from(P), radius, exclude, extra: 0, rest: L / (n - 1), cut: -1, loads: new Map() });
  }
  function along(pts, d) { for (let i = 1; i < pts.length; i++) { const l = len(sub(pts[i], pts[i - 1])); if (d <= l || i === pts.length - 1) { const t = l > 0 ? Math.min(1, d / l) : 0; return [0, 1, 2].map(c => pts[i - 1][c] + (pts[i][c] - pts[i - 1][c]) * t); } d -= l; } return pts.at(-1).slice(); }
  // where an end holds the chain now: a body's point, a fixed point, or where the rope leaves a drum (the tangent from the
  // drum's circle toward the next bead, on the side the rope winds)
  function holdAt(c, k) {
    const e = c.rope.ends[k];
    if (e.kind !== 'drum') return M.endPoint(e);
    const C = M.endPoint(e), a = e.axis, q = M.pose(e.body.name).q, ax = rot(q, rot(inv(e.body.q0), a));
    const j = k === 0 ? 1 : c.n - 2, Q = [c.P[j * 3], c.P[j * 3 + 1], c.P[j * 3 + 2]];
    let d = sub(Q, C); const along = d[0] * ax[0] + d[1] * ax[1] + d[2] * ax[2]; d = [d[0] - ax[0] * along, d[1] - ax[1] * along, d[2] - ax[2] * along];
    const D = len(d); if (D <= e.radius) return C;
    const u = d.map(v => v / D), w = [ax[1] * u[2] - ax[2] * u[1], ax[2] * u[0] - ax[0] * u[2], ax[0] * u[1] - ax[1] * u[0]];
    const cb = e.radius / D, sb = Math.sqrt(1 - cb * cb), s = e.wrap > 0 ? 1 : -1;
    return [0, 1, 2].map(i => C[i] + e.radius * (cb * u[i] + s * sb * w[i]) + ax[i] * along);
  }
  const rot = (q, v) => { const u = [q[0], q[1], q[2]], cr = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], t = cr(u, v).map(x => x * 2), w = cr(u, t); return [v[0] + t[0] * q[3] + w[0], v[1] + t[1] * q[3] + w[1], v[2] + t[2] * q[3] + w[2]]; };
  const inv = q => [-q[0], -q[1], -q[2], q[3]];
  // the colliders near a chain this frame (its beads' bounds and a margin)
  function nearOf(c) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < c.n; i++) for (let q = 0; q < 3; q++) { lo[q] = Math.min(lo[q], c.P[i * 3 + q]); hi[q] = Math.max(hi[q], c.P[i * 3 + q]); }
    // (a margin a fast swing does not outrun in a frame: 3 m/s for a sixtieth of a second, twice over)
    const m = 0.1 + c.radius;
    return M.near(lo.map(v => v - m), hi.map(v => v + m), c.exclude);
  }
  function contacts(c, i, h) {
    const p = [c.P[i * 3], c.P[i * 3 + 1], c.P[i * 3 + 2]];
    for (const k of M.probe(p, c.radius, c.cands)) {
      if (k.depth <= 0) continue;
      const move = k.n.map(v => v * k.depth);
      c.P[i * 3] += move[0]; c.P[i * 3 + 1] += move[1]; c.P[i * 3 + 2] += move[2];
      // friction: the sliding part of this substep's motion relative to the body, slowed
      const v = [0, 1, 2].map(q => c.P[i * 3 + q] - c.prev[i * 3 + q]), vb = M.velAt(k.body, k.at).map(x => x * h), rel = sub(v, vb);
      const vn = rel[0] * k.n[0] + rel[1] * k.n[1] + rel[2] * k.n[2], vt = rel.map((x, q) => x - k.n[q] * vn), lt = len(vt);
      if (lt > 1e-12) { const cut = Math.min(1, mu * k.depth / lt); for (let q = 0; q < 3; q++) c.P[i * 3 + q] -= vt[q] * cut; }
      // the push the body takes: the bead's momentum change, its mass a bead's share of the rope
      const m = (c.rope.spec.massPerMetre ?? 0.002) * c.rest, acc = c.loads.get(k.body) ?? { force: [0, 0, 0], torque: [0, 0, 0], at: k.at };
      for (let q = 0; q < 3; q++) acc.force[q] -= m * move[q] / (h * h);
      c.loads.set(k.body, acc);
    }
  }
  // the beads at the start: let them settle taut along the path through the pulleys (so the chain's own length includes
  // what wrapping the wheels takes), then measure it
  function settle(c) {
    if (o.contacts === false) return;
    c.cands = nearOf(c);
    for (let k = 0; k < ROPE_SETTLE; k++) solve(c, 1 / 600, true);
    let s = 0; for (let i = 1; i < c.n; i++) s += Math.hypot(c.P[i * 3] - c.P[i * 3 - 3], c.P[i * 3 + 1] - c.P[i * 3 - 2], c.P[i * 3 + 2] - c.P[i * 3 - 1]);
    const ideal = M.ropeLength(c.rope) - wound(c.rope);
    c.extra = Math.max(0, s - ideal);
  }
  // one substep: gravity, the ends held, lengths, contacts. (taut: the chain's length is pulled in to the straight path's,
  // for the first settling)
  function solve(c, h, taut = false) {
    const n = c.n, P = c.P, prev = c.prev, kd = Math.exp(-damp * h);
    for (let i = 0; i < n; i++) for (let q = 0; q < 3; q++) { const v = (P[i * 3 + q] - prev[i * 3 + q]) * kd; prev[i * 3 + q] = P[i * 3 + q]; P[i * 3 + q] += v - (q === 1 ? g * h * h : 0); }
    // (cut at its far end, it hangs from the near one only)
    const pin = (k, i) => { if (k === 1 && c.cut === n - 1) return; const a = holdAt(c, k); P[i * 3] = a[0]; P[i * 3 + 1] = a[1]; P[i * 3 + 2] = a[2]; };
    const rest = taut ? Math.min(c.rest, (M.ropeLength(c.rope) - wound(c.rope)) / (n - 1)) : c.rest;
    for (let it = 0; it < iters; it++) {
      pin(0, 0); pin(1, n - 1);
      // (both ways along the chain, so a pull at either end runs through it alike)
      const pass = (i) => {
        if (i === c.cut) return;
        const ax = P[i * 3], ay = P[i * 3 + 1], az = P[i * 3 + 2], dx = P[i * 3 + 3] - ax, dy = P[i * 3 + 4] - ay, dz = P[i * 3 + 5] - az, l = Math.hypot(dx, dy, dz);
        if (l < 1e-12) return;
        const wa = i === 0 ? 0 : 1, wb = i + 1 === n - 1 && c.cut !== n - 1 ? 0 : 1, W = wa + wb; if (!W) return;
        const k = (l - rest) / l / W;
        P[i * 3] += wa * dx * k; P[i * 3 + 1] += wa * dy * k; P[i * 3 + 2] += wa * dz * k;
        P[i * 3 + 3] -= wb * dx * k; P[i * 3 + 4] -= wb * dy * k; P[i * 3 + 5] -= wb * dz * k;
      };
      if (it % 2) for (let i = n - 2; i >= 0; i--) pass(i); else for (let i = 0; i < n - 1; i++) pass(i);
      // (every bead but those an end holds: a rope let go at its far end lies on what it falls on, its last bead too)
      if (o.contacts !== false && it === iters - 1) for (let i = 1; i < (c.cut === n - 1 ? n : n - 1); i++) contacts(c, i, h);
    }
    pin(0, 0); pin(1, n - 1);
  }
  for (const c of chains) settle(c);
  return {
    chains,
    // a frame of dt: the chain's length follows the rope's, then substeps
    step(dt) {
      for (const c of chains) {
        const r = c.rope;
        if (!r.alive && c.cut < 0) {
          // cut: where its fuse burnt it, the two halves free of each other from now on; cut by a rule (a latch let go), its
          // far end lets go (rope spec cutAt: the share of the way along it parts instead, 0 to 1)
          const fz = M.fuses.find(f => f.rope === r), f = fz ? M.fusePoint(fz) : null;
          let best = c.n - 1, bd = Infinity;
          if (f) for (let i = 0; i < c.n - 1; i++) { const d = Math.hypot(c.P[i * 3] - f[0], c.P[i * 3 + 1] - f[1], c.P[i * 3 + 2] - f[2]); if (d < bd) { bd = d; best = i; } }
          else if (r.spec.cutAt !== undefined) best = Math.min(c.n - 1, Math.max(0, Math.round(r.spec.cutAt * (c.n - 1))));
          c.cut = best;
        }
        if (r.alive) c.rest = Math.max(1e-4, (r.L0 - wound(r) + c.extra) / (c.n - 1));
        c.loads.clear();
        if (o.contacts !== false) c.cands = nearOf(c);
        const h = dt / substeps;
        for (let k = 0; k < substeps; k++) solve(c, h);
        for (const L of c.loads.values()) { L.force = L.force.map(v => v / substeps); L.torque = [0, 0, 0]; }
      }
    },
    points(name) { const c = chains.find(x => x.name === name); return c ? Float32Array.from(c.P) : null; },
  };
}
