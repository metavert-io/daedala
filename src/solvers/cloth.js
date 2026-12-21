// Cloth: awnings, tarps, banners, flags, laundry. A triangle mesh of point masses held by distance constraints along its
// edges and across each pair of triangles (bending), solved by XPBD with small steps like the cable solver; the air pushes on
// every triangle across its face (drag on the relative wind), so cloth billows and flaps; ties hold points to fixed anchors
// and break when pulled harder than their strength; the ground stops it. Rain can collect on it: water lands on the parts
// that face up, runs downhill along the edges, weighs the cloth down, and spills off its free edges (spill events say where
// and how much). Plain JavaScript with no imports, so the same file runs in Daedala's cloth op and live in a web page.
//
// createCloth({ P: Float32Array (xyz per point), tris: Int32Array, density (kg/m^2), pinned: Uint8Array (per point),
// ties: [{ point, anchor: [x, y, z], length, strength (N; 0: unbreakable) }], stretch (compliance, m/N), bend (compliance),
// damping (1/s), drag (aerodynamic coefficient: N per m^2 per (m/s)^2 of wind across the face), gravity,
// tension (0..0.3: the rest lengths shortened by this share, so a sheet pinned where it was laid out pulls taut between
// its holds: a tent's fly, a sail, a drum), ground: (x, z) => height, boxes: [{ min: [x, y, z], max: [x, y, z] }] (obstacles), contact (P, prev, h, mass, pinned) => void (solids of
// the caller's own, called each substep after the constraints: it moves points out of them), thickness (m), friction (0..1), rain (kg per m^2 per s landing), flow (how fast water runs, 1/s),
// capacity (kg of water per m^2 a point holds before it runs off a free edge), crest (m: how wide the water pours over an
// edge that drops below the pool's level) })
// -> { step(dt, substeps, wind(x, y, z, t) -> [x, y, z], time), P, V, water, spills (events since the last step), ties,
//      broken (count), waterTotal(), stretch(), setPin(i, [x, y, z]) (move a pinned point: a sail's mast, a curtain's ring),
//      reactions (with o.reactions: per point, the force the cloth pulls each pinned point with over the last step, N) }
export function createCloth(o) {
  const n = o.P.length / 3, tris = Int32Array.from(o.tris), nt = tris.length / 3;
  const P = Float64Array.from(o.P), V = new Float64Array(n * 3), prev = new Float64Array(n * 3);
  const g = o.gravity ?? 9.81, damping = o.damping ?? 0.5, dragK = o.drag ?? 0.6, thick = o.thickness ?? 0.01, friction = o.friction ?? 0.5;
  const aStretch = o.stretch ?? 0, aBend = o.bend ?? 1e-3, density = o.density ?? 0.3, pre = 1 - Math.min(0.3, Math.max(0, o.tension ?? 0));
  // the points' share of the cloth's area (for mass, rain and the air) and which edges are free (on one triangle only)
  const area = new Float64Array(n), edgeCount = new Map(), key = (a, b) => a < b ? a * n + b : b * n + a;
  const triArea = t => { const [a, b, c] = [tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]]; const e1 = [0, 1, 2].map(k => P[b * 3 + k] - P[a * 3 + k]), e2 = [0, 1, 2].map(k => P[c * 3 + k] - P[a * 3 + k]); return Math.hypot(e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]) / 2; };
  for (let t = 0; t < nt; t++) {
    const A = triArea(t);
    for (let k = 0; k < 3; k++) { area[tris[t * 3 + k]] += A / 3; const a = tris[t * 3 + k], b = tris[t * 3 + (k + 1) % 3], kk = key(a, b); const e = edgeCount.get(kk); if (e) e.tris.push(t); else edgeCount.set(kk, { a, b, tris: [t] }); }
  }
  const pinned = o.pinned ? Uint8Array.from(o.pinned) : new Uint8Array(n);
  const boxes = (o.boxes ?? []).map(b => [...b.min, ...b.max]);
  const water = new Float64Array(n), edge = new Uint8Array(n);
  const mass = i => area[i] * density + water[i], inv = i => pinned[i] ? 0 : 1 / Math.max(mass(i), 1e-6);
  // constraints: [a, b, rest, compliance, kind (0 along an edge, 1 bending across one)]
  const C = [];
  for (const e of edgeCount.values()) {
    C.push([e.a, e.b, dist(e.a, e.b) * pre, aStretch, 0]);
    if (e.tris.length === 1) { edge[e.a] = 1; edge[e.b] = 1; }
    if (e.tris.length === 2) {   // bending: the two points across the shared edge
      const far = e.tris.map(t => [tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]].find(v => v !== e.a && v !== e.b));
      C.push([far[0], far[1], dist(far[0], far[1]) * pre, aBend, 1]);
    }
  }
  function dist(a, b) { return Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]); }
  const ties = (o.ties ?? []).map(t => ({ point: t.point, anchor: t.anchor.slice(), length: t.length ?? 0, strength: t.strength ?? 0, alive: true, force: 0 }));
  // long-range tethers (Kim, Chentanez and Mueller 2012): no point may end up further from a pinned point or a tie's anchor
  // than it was across the cloth at rest (plus the tie); this keeps heavy, wet cloth from stretching between its holds
  // without many more iterations. [point, anchor x, y, z, max distance, tie index or -1]
  // (a pinned point's tether follows the point where it is now, so pins may move; a tie's, its anchor)
  const tethers = [];
  const holds = [...[...pinned.keys()].filter(i => pinned[i]).map(i => ({ at: [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]], from: i, extra: 0, tie: -1 })),
    ...ties.map((t, k) => ({ at: t.anchor, from: t.point, extra: t.length, tie: k }))];
  if (o.tethers !== false && holds.length <= 64) for (const hd of holds) for (let i = 0; i < n; i++) if (!pinned[i] && i !== hd.from) tethers.push([i, hd.at[0], hd.at[1], hd.at[2], dist(i, hd.from) * 1.01 + hd.extra + Math.hypot(P[hd.from * 3] - hd.at[0], P[hd.from * 3 + 1] - hd.at[1], P[hd.from * 3 + 2] - hd.at[2]), hd.tie, hd.tie < 0 ? hd.from : -1]);
  const reactions = o.reactions ? new Float64Array(n * 3) : null;
  let broken = 0, spills = [];
  const triN = new Float64Array(nt * 3);

  function step(dt, substeps = 10, wind = null, time = 0) {
    const h = dt / substeps;
    spills = [];
    if (reactions) reactions.fill(0);
    // the air on each triangle: drag on the wind across its face, shared by its three points (once per frame)
    const F = new Float64Array(n * 3);
    for (let t = 0; t < nt; t++) {
      const [a, b, c] = [tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]];
      const e1 = [0, 1, 2].map(k => P[b * 3 + k] - P[a * 3 + k]), e2 = [0, 1, 2].map(k => P[c * 3 + k] - P[a * 3 + k]);
      const cr = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]], l = Math.hypot(...cr) || 1, A = l / 2, nn = cr.map(x => x / l);
      triN.set(nn, t * 3);
      if (!wind && !dragK) continue;
      const cx = (P[a * 3] + P[b * 3] + P[c * 3]) / 3, cy = (P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3, cz = (P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3;
      const w = wind ? wind(cx, cy, cz, time) : [0, 0, 0];
      const rel = [0, 1, 2].map(k => w[k] - (V[a * 3 + k] + V[b * 3 + k] + V[c * 3 + k]) / 3), vn = rel[0] * nn[0] + rel[1] * nn[1] + rel[2] * nn[2];
      const f = dragK * A * vn * Math.abs(vn) / 3;
      for (const v of [a, b, c]) for (let k = 0; k < 3; k++) F[v * 3 + k] += f * nn[k];
    }
    // rain lands on the parts that face up; water runs downhill along the edges; free edges spill what is over capacity
    if (o.rain || water.some(m => m > 0)) {
      // Reuse the rain catchment scratch space for outgoing flow fractions.
      const requested = new Float64Array(n), moved = new Float64Array(n);
      if (o.rain) {
        for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) requested[tris[t * 3 + k]] += Math.abs(triN[t * 3 + 1]);
        for (let i = 0; i < n; i++) water[i] += o.rain * area[i] * Math.min(1, requested[i] / 3) * dt;
        requested.fill(0);
      }
      // At a peak several edges can each request half of the same water. Scale
      // them together, using the inventory at the beginning of this step.
      const flow = (o.flow ?? 25) * dt;
      for (let pass = 0; pass < 2; pass++) for (const [a, b, , , kind] of C) {
        if (kind) continue;
        const dy = P[a * 3 + 1] - P[b * 3 + 1];
        if (Math.abs(dy) < 1e-5) continue;
        const hi = dy > 0 ? a : b, lo = dy > 0 ? b : a;
        const fraction = Math.min(0.5, flow * Math.min(1, Math.abs(dy) * 20));
        if (!pass) requested[hi] += fraction;
        else {
          const q = water[hi] * fraction / Math.max(1, requested[hi]);
          moved[hi] -= q; moved[lo] += q;
        }
      }
      for (let i = 0; i < n; i++) water[i] = Math.max(0, water[i] + moved[i]);
      const cap = o.capacity ?? 2;
      for (let i = 0; i < n; i++) if (edge[i] && water[i] > cap * area[i]) {
        const spill = water[i] - cap * area[i]; water[i] -= spill;
        spills.push({ at: [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]], mass: spill, v: [V[i * 3], V[i * 3 + 1], V[i * 3 + 2]] });
      }
      // the water on the cloth is one pool: where a free edge drops below its level, it pours out over that edge like a
      // weir (1.7 b H^1.5 m^3/s for a crest b wide and H below the level), however the creases between hold it
      let wsum = 0, wy = 0; for (let i = 0; i < n; i++) { wsum += water[i]; wy += water[i] * P[i * 3 + 1]; }
      if (wsum > 1e-3) {
        const level = wy / wsum; let low = -1;
        for (let i = 0; i < n; i++) if (edge[i] && (low < 0 || P[i * 3 + 1] < P[low * 3 + 1])) low = i;
        const head = low >= 0 ? level - P[low * 3 + 1] : 0;
        if (head > 0.01) {
          const out = Math.min(wsum * 0.5, 1000 * 1.7 * (o.crest ?? 0.3) * head ** 1.5 * dt), k = 1 - out / wsum;
          for (let i = 0; i < n; i++) water[i] *= k;
          spills.push({ at: [P[low * 3], P[low * 3 + 1], P[low * 3 + 2]], mass: out, v: [V[low * 3], V[low * 3 + 1], V[low * 3 + 2]] });
        }
      }
    }
    for (let s = 0; s < substeps; s++) {
      for (let i = 0; i < n; i++) {
        prev[i * 3] = P[i * 3]; prev[i * 3 + 1] = P[i * 3 + 1]; prev[i * 3 + 2] = P[i * 3 + 2];
        if (pinned[i]) { V[i * 3] = V[i * 3 + 1] = V[i * 3 + 2] = 0; continue; }
        const w = inv(i), d = Math.exp(-damping * h);
        V[i * 3] = (V[i * 3] + F[i * 3] * w * h) * d; V[i * 3 + 1] = (V[i * 3 + 1] + (F[i * 3 + 1] * w - g) * h) * d; V[i * 3 + 2] = (V[i * 3 + 2] + F[i * 3 + 2] * w * h) * d;
        P[i * 3] += V[i * 3] * h; P[i * 3 + 1] += V[i * 3 + 1] * h; P[i * 3 + 2] += V[i * 3 + 2] * h;
      }
      // distance constraints (XPBD: compliance alpha / h^2)
      for (const c of C) {
        const [a, b, rest, alpha] = c, wa = inv(a), wb = inv(b), W = wa + wb;
        if (W === 0) continue;
        const dx = P[a * 3] - P[b * 3], dy = P[a * 3 + 1] - P[b * 3 + 1], dz = P[a * 3 + 2] - P[b * 3 + 2], l = Math.hypot(dx, dy, dz);
        if (l < 1e-9) continue;
        const lam = -(l - rest) / (W + alpha / (h * h)), nx = dx / l, ny = dy / l, nz = dz / l;
        P[a * 3] += wa * lam * nx; P[a * 3 + 1] += wa * lam * ny; P[a * 3 + 2] += wa * lam * nz;
        P[b * 3] -= wb * lam * nx; P[b * 3 + 1] -= wb * lam * ny; P[b * 3 + 2] -= wb * lam * nz;
        // (what a pinned end feels: the other end's push, lambda n / h^2, back on it)
        if (reactions) { const k = lam / (h * h * substeps); if (wa === 0 && wb > 0) { reactions[a * 3] += k * nx; reactions[a * 3 + 1] += k * ny; reactions[a * 3 + 2] += k * nz; } else if (wb === 0 && wa > 0) { reactions[b * 3] -= k * nx; reactions[b * 3 + 1] -= k * ny; reactions[b * 3 + 2] -= k * nz; } }
      }
      // ties to fixed anchors: a rope that only pulls; the force it takes (lambda / h^2) breaks it past its strength
      for (const t of ties) {
        if (!t.alive) continue;
        const i = t.point, w = inv(i); if (w === 0) continue;
        const dx = P[i * 3] - t.anchor[0], dy = P[i * 3 + 1] - t.anchor[1], dz = P[i * 3 + 2] - t.anchor[2], l = Math.hypot(dx, dy, dz);
        if (l <= t.length || l < 1e-9) { t.force = 0; continue; }
        const lam = -(l - t.length) / w;
        t.force = Math.abs(lam) / (h * h);
        P[i * 3] += w * lam * dx / l; P[i * 3 + 1] += w * lam * dy / l; P[i * 3 + 2] += w * lam * dz / l;
        if (t.strength > 0 && t.force > t.strength) { t.alive = false; broken++; }
      }
      // tethers: only ever pull a point back in
      for (const [i, tx, ty, tz, max, tie, pin] of tethers) {
        if (tie >= 0 && !ties[tie].alive) continue;
        const ax = pin >= 0 ? P[pin * 3] : tx, ay = pin >= 0 ? P[pin * 3 + 1] : ty, az = pin >= 0 ? P[pin * 3 + 2] : tz;
        const dx = P[i * 3] - ax, dy = P[i * 3 + 1] - ay, dz = P[i * 3 + 2] - az, l = Math.hypot(dx, dy, dz);
        if (l > max) {
          const k = (l - max) / l; P[i * 3] -= dx * k; P[i * 3 + 1] -= dy * k; P[i * 3 + 2] -= dz * k;
          if (reactions && pin >= 0) { const f = mass(i) * k / (h * h * substeps); reactions[pin * 3] += dx * f; reactions[pin * 3 + 1] += dy * f; reactions[pin * 3 + 2] += dz * f; }
        }
      }
      // obstacles: boxes the cloth cannot enter (signs, poles, crates): a point inside one is pushed out through the nearest
      // face, and its sliding along that face slowed by the friction
      if (boxes.length) for (let i = 0; i < n; i++) {
        if (pinned[i]) continue;
        const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
        for (const b of boxes) {
          if (x <= b[0] - thick || x >= b[3] + thick || y <= b[1] - thick || y >= b[4] + thick || z <= b[2] - thick || z >= b[5] + thick) continue;
          const d = [x - (b[0] - thick), (b[3] + thick) - x, y - (b[1] - thick), (b[4] + thick) - y, z - (b[2] - thick), (b[5] + thick) - z];
          let k = 0; for (let q = 1; q < 6; q++) if (d[q] < d[k]) k = q;
          const ax = k >> 1, sgn = k & 1 ? 1 : -1;
          P[i * 3 + ax] += sgn * d[k];
          for (let c = 0; c < 3; c++) if (c !== ax) P[i * 3 + c] -= (P[i * 3 + c] - prev[i * 3 + c]) * friction;
        }
      }
      // the ground
      if (o.ground) for (let i = 0; i < n; i++) {
        const gy = o.ground(P[i * 3], P[i * 3 + 2]) + thick;
        if (P[i * 3 + 1] < gy) { P[i * 3 + 1] = gy; const sx = P[i * 3] - prev[i * 3], sz = P[i * 3 + 2] - prev[i * 3 + 2]; P[i * 3] -= sx * friction; P[i * 3 + 2] -= sz * friction; }
      }
      // contacts of the caller's own (o.contact(P, prev, h, mass, pinned): solids the cloth cannot enter, e.g. a machine's
      // bodies, which move points out and take the push themselves); nothing unless given
      if (o.contact) o.contact(P, prev, h, mass, pinned);
      for (let i = 0; i < n * 3; i++) V[i] = (P[i] - prev[i]) / h;
    }
    // a pinned point's own weight and the air on its share of the cloth are on the pin too
    if (reactions) for (let i = 0; i < n; i++) if (pinned[i]) { reactions[i * 3] += F[i * 3]; reactions[i * 3 + 1] += F[i * 3 + 1] - mass(i) * g; reactions[i * 3 + 2] += F[i * 3 + 2]; }
  }
  return {
    step, P, V, water, ties, n, tris, reactions, pinned,
    setPin(i, p) { P[i * 3] = p[0]; P[i * 3 + 1] = p[1]; P[i * 3 + 2] = p[2]; },
    get spills() { return spills; }, get broken() { return broken; },
    waterTotal() { let s = 0; for (let i = 0; i < n; i++) s += water[i]; return s; },
    // the most any edge is stretched (fraction of its rest length)
    stretch() { let m = 0; for (const [a, b, rest, , kind] of C) if (!kind && rest > 0) m = Math.max(m, dist(a, b) / rest - 1); return m; },
  };
}
