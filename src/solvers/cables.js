// Cables, ropes and chains: point masses joined by distance constraints, solved by XPBD with small steps (Macklin, Storey,
// Lu, Terdiman, Chentanez and Mueller 2019: many substeps, one constraint pass each). Plain JavaScript with no imports, so the
// same file runs in Daedala's cables op and live in a web page.
//
// createCables({ P: Float32Array (xyz per node), invMass: Float32Array (0 = pinned), links: Int32Array (pairs of node
// indices), rest: Float32Array (rest length per link), compliance (m/N; 0 = inextensible), damping (1/s), drag (1/s),
// gravity, iterations (constraint passes per substep; long inextensible chains need a few), dragScale (per node) }) -> { step(dt, substeps, wind,
// time), P, V, cut(link), maxStretch() }
//
// For ropes (all optional; without them the solver is as before):
//   complianceLink: Float32Array (m/N per link: a rope's own stretch, rest / EA, so a link's tension is EA times its strain)
//   aero: { diameter: Float32Array (m per node, what the air sees: a rimed rope is thicker), rho (1.25 kg/m^3), cn (1.2),
//     ct (0.02) }: drag on a cylinder by the cross-flow principle (Hoerner): the wind's part across the rope at the node pushes
//     it with 1/2 rho cn d |v_n| v_n per metre, its part along the rope with ct. This replaces `drag` (which is linear).
//   collide: { distance(x, y, z, i) (signed: the ground's, the rock's; i the node), normal(x, y, z, i), radius (m), friction
//     (0..1: the share of sliding taken out per substep on contact) }: nodes kept outside, as a fixed line lies on a slab.
// and the extra calls: setMass(i, kg) (snow and rime loading; pinned nodes stay pinned), pin(i, on) (held where it is: buried
// in snow), tension() (N per link, from the last substep's multipliers), length(i) (the share of rope a node stands for).

/**
 * What createCables holds for n nodes and m links, array by array, in values (4-byte words: a Float64 two, a byte a
 * quarter): [[values, what], ...], for an op to reserve before it makes one (a page passes nothing). Per node its positions,
 * velocities and previous positions (Float64 xyz), its masses now and to go back to, its held flag, its two neighbours and
 * its share of the rope; per link its two nodes, rest length, alive flag and multiplier. o: dragScale, complianceLink (as
 * createCables takes them), tension (tension() called with no array of its own: a new one a link).
 */
export function cablesBuffers(n, m, { dragScale = false, complianceLink = false, tension = false } = {}) {
  return [
    [6 * n, 'positions'], [6 * n, 'velocities'], [6 * n, 'previous positions'], [2 * n, 'masses'], [n / 4, 'held flags'], [2 * n, 'neighbours'], [2 * n, 'shares of the rope'],
    [2 * m, 'links'], [m, 'rest lengths'], [m / 4, 'alive flags'], [2 * m, 'multipliers'],
    ...(dragScale ? [[n, 'drag per node']] : []), ...(complianceLink ? [[2 * m, 'compliance per link']] : []), ...(tension ? [[m, 'tensions']] : []),
  ];
}

export function createCables(o) {
  const n = o.P.length / 3, m = o.links.length / 2;
  // state in 64-bit floats: a substep moves a node by g h^2, which is below float32 resolution at a few metres for small h
  const P = Float64Array.from(o.P), V = new Float64Array(n * 3), prev = new Float64Array(n * 3);
  const w = Float32Array.from(o.invMass), links = Int32Array.from(o.links), rest = Float32Array.from(o.rest), alive = new Uint8Array(m).fill(1);
  const g = o.gravity ?? 9.81, alpha = o.compliance ?? 0, damping = o.damping ?? 0, drag = o.drag ?? 0, iterations = o.iterations ?? 1;
  // drag per node: air pushes light cable harder than a heavy sign (drag scales with area over mass); 1 by default
  const dragScale = o.dragScale ? Float32Array.from(o.dragScale) : null;
  const lambda = new Float64Array(m);
  const alphaLink = o.complianceLink ? Float64Array.from(o.complianceLink) : null;
  // the masses a node goes back to when released (setMass changes them; pinned at the start stays pinned)
  const baseInv = Float32Array.from(o.invMass), held = new Uint8Array(n);
  // each node's neighbours along the chain (for the tangent) and its share of the rope's length
  const nb = new Int32Array(n * 2).fill(-1), share = new Float64Array(n);
  for (let k = 0; k < m; k++) {
    const a = links[k * 2], b = links[k * 2 + 1];
    if (nb[a * 2] < 0) nb[a * 2] = b; else if (nb[a * 2 + 1] < 0) nb[a * 2 + 1] = b;
    if (nb[b * 2] < 0) nb[b * 2] = a; else if (nb[b * 2 + 1] < 0) nb[b * 2 + 1] = a;
    share[a] += rest[k] / 2; share[b] += rest[k] / 2;
  }
  const aero = o.aero ? { rho: o.aero.rho ?? 1.25, cn: o.aero.cn ?? 1.2, ct: o.aero.ct ?? 0.02, d: o.aero.diameter } : null;
  const col = o.collide ?? null;
  let lastH = 0;
  // wind: a velocity [x, y, z] the air moves at, a function (x, y, z, t) -> [x, y, z], or a Float32Array/Float64Array of one
  // velocity per node (3 n: the air at each node for this step, worked out once rather than every substep); drag pulls each
  // node toward it
  const perNode = [0, 0, 0];
  function step(dt, substeps = 20, windIn = null, time = 0) {
    const h = dt / substeps;
    lastH = h;
    const arr = ArrayBuffer.isView(windIn) && windIn.length === n * 3 ? windIn : null;
    const wind = arr ? (x, y, z, t, i) => { perNode[0] = arr[i * 3]; perNode[1] = arr[i * 3 + 1]; perNode[2] = arr[i * 3 + 2]; return perNode; } : windIn;
    for (let s = 0; s < substeps; s++) {
      const t = time + s * h;
      for (let i = 0; i < n; i++) {
        prev[i * 3] = P[i * 3]; prev[i * 3 + 1] = P[i * 3 + 1]; prev[i * 3 + 2] = P[i * 3 + 2];
        if (w[i] === 0) continue;
        let ax = 0, ay = -g, az = 0;
        if (aero) {
          const air = !wind ? null : typeof wind === 'function' ? wind(P[i * 3], P[i * 3 + 1], P[i * 3 + 2], t, i) : wind;
          if (air) {
            // the air's speed past the node, split along and across the rope
            const rx = air[0] - V[i * 3], ry = air[1] - V[i * 3 + 1], rz = air[2] - V[i * 3 + 2];
            const a = nb[i * 2] >= 0 ? nb[i * 2] : i, b = nb[i * 2 + 1] >= 0 ? nb[i * 2 + 1] : i;
            let tx = P[b * 3] - P[a * 3], ty = P[b * 3 + 1] - P[a * 3 + 1], tz = P[b * 3 + 2] - P[a * 3 + 2];
            const tl = Math.hypot(tx, ty, tz); if (tl > 1e-12) { tx /= tl; ty /= tl; tz /= tl; } else { tx = ty = tz = 0; }
            const along = rx * tx + ry * ty + rz * tz, nx = rx - along * tx, ny = ry - along * ty, nz = rz - along * tz, vn = Math.hypot(nx, ny, nz);
            // a = F / m with F = 1/2 rho c d L |v| v; taken as the exact decay of the relative speed over the substep, so a
            // light node in a gale cannot overshoot the air's speed
            const q = 0.5 * aero.rho * aero.d[i] * share[i] * w[i];
            const kn = q * aero.cn * vn, kt = q * aero.ct * Math.abs(along);
            const fn = h > 0 && kn > 0 ? (1 - Math.exp(-kn * h)) / h : 0, ft = h > 0 && kt > 0 ? (1 - Math.exp(-kt * h)) / h : 0;
            ax += fn * nx + ft * along * tx; ay += fn * ny + ft * along * ty; az += fn * nz + ft * along * tz;
          }
        } else if (drag > 0) {
          const air = !wind ? null : typeof wind === 'function' ? wind(P[i * 3], P[i * 3 + 1], P[i * 3 + 2], t, i) : wind;
          const wx = air ? air[0] : 0, wy = air ? air[1] : 0, wz = air ? air[2] : 0;
          const k = dragScale ? drag * dragScale[i] : drag;
          ax += k * (wx - V[i * 3]); ay += k * (wy - V[i * 3 + 1]); az += k * (wz - V[i * 3 + 2]);
        }
        V[i * 3] += ax * h; V[i * 3 + 1] += ay * h; V[i * 3 + 2] += az * h;
        P[i * 3] += V[i * 3] * h; P[i * 3 + 1] += V[i * 3 + 1] * h; P[i * 3 + 2] += V[i * 3 + 2] * h;
      }
      lambda.fill(0);
      const at = alpha / (h * h), ih2 = 1 / (h * h);
      for (let it = 0; it < iterations; it++) for (let k = 0; k < m; k++) {
        if (!alive[k]) continue;
        const a = links[k * 2], b = links[k * 2 + 1], wa = w[a], wb = w[b], ws = wa + wb;
        if (ws === 0) continue;
        const dx = P[a * 3] - P[b * 3], dy = P[a * 3 + 1] - P[b * 3 + 1], dz = P[a * 3 + 2] - P[b * 3 + 2], L = Math.hypot(dx, dy, dz);
        if (L < 1e-12) continue;
        const ak = alphaLink ? alphaLink[k] * ih2 : at;
        const C = L - rest[k], dl = (-C - ak * lambda[k]) / (ws + ak);
        lambda[k] += dl;
        const nx = dx / L, ny = dy / L, nz = dz / L;
        P[a * 3] += wa * dl * nx; P[a * 3 + 1] += wa * dl * ny; P[a * 3 + 2] += wa * dl * nz;
        P[b * 3] -= wb * dl * nx; P[b * 3 + 1] -= wb * dl * ny; P[b * 3 + 2] -= wb * dl * nz;
      }
      if (col) {
        // contact: out of the ground along its normal, and the sliding along it cut by friction
        for (let i = 0; i < n; i++) {
          if (w[i] === 0) continue;
          const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2], r = typeof col.radius === 'number' ? col.radius : col.radius[i];
          const d = col.distance(x, y, z, i) - r;
          if (d >= 0) continue;
          const N = col.normal(x, y, z, i);
          P[i * 3] -= N[0] * d; P[i * 3 + 1] -= N[1] * d; P[i * 3 + 2] -= N[2] * d;
          const mx = P[i * 3] - prev[i * 3], my = P[i * 3 + 1] - prev[i * 3 + 1], mz = P[i * 3 + 2] - prev[i * 3 + 2], mn = mx * N[0] + my * N[1] + mz * N[2];
          const f = col.friction ?? 0.5;
          P[i * 3] -= (mx - mn * N[0]) * f; P[i * 3 + 1] -= (my - mn * N[1]) * f; P[i * 3 + 2] -= (mz - mn * N[2]) * f;
        }
      }
      const keep = damping > 0 ? Math.max(0, 1 - damping * h) : 1;
      for (let i = 0; i < n; i++) {
        if (w[i] === 0) { V[i * 3] = V[i * 3 + 1] = V[i * 3 + 2] = 0; continue; }
        V[i * 3] = (P[i * 3] - prev[i * 3]) / h * keep; V[i * 3 + 1] = (P[i * 3 + 1] - prev[i * 3 + 1]) / h * keep; V[i * 3 + 2] = (P[i * 3 + 2] - prev[i * 3 + 2]) / h * keep;
      }
    }
  }
  function maxStretch() {
    let s = 0;
    for (let k = 0; k < m; k++) if (alive[k]) { const a = links[k * 2], b = links[k * 2 + 1]; s = Math.max(s, Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]) / rest[k] - 1); }
    return s;
  }
  // tension per link (N, pulling), from the last substep's Lagrange multipliers: lambda / h^2 is the constraint's force
  function tension(out = new Float32Array(m)) {
    const k2 = lastH > 0 ? 1 / (lastH * lastH) : 0;
    for (let k = 0; k < m; k++) out[k] = alive[k] ? Math.max(0, -lambda[k] * k2) : 0;
    return out;
  }
  function setMass(i, kg) { baseInv[i] = o.invMass[i] === 0 ? 0 : 1 / Math.max(kg, 1e-9); if (!held[i]) w[i] = baseInv[i]; }
  function pin(i, on = true) {
    held[i] = on ? 1 : 0;
    w[i] = on ? 0 : baseInv[i] || 1;
  }
  return { P, V, w, links, rest, alive, step, cut: k => { alive[k] = 0; }, pin, held, setMass, tension, length: i => share[i], maxStretch };
}
