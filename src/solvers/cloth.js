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
//      broken (count), waterTotal(), stretch(), setPin(i, [x, y, z]) (move a pinned point, with the copies a tear has made of it: a sail's mast, a curtain's ring),
//      reactions (with o.reactions: per point, the force the cloth pulls each pinned point with over the last step, N) }
//
// Tearing (o.tear, off unless given; see tearMaterial and TEAR_MATERIALS below): the sheet's stiffness lives in its
// triangles (each keeps its own three edges, so a triangle keeps its shape whatever happens round it), and it tears between
// them. Each step the strain of every triangle is measured against its rest shape (the stretch across each edge, from the
// right Cauchy-Green tensor in the material's own axes: u along the grain, machine direction or warp, v across it). An edge
// opens when the stretch across it reaches the material's strain at break in that direction (in the sheet's plane: a strip
// pulled apart, a cut opened), or, at a crack's tip, when the pull tearing the tip open reaches the tear energy G along the
// edge (out of the sheet's plane, as a sheet is torn: the two faces' edges pull on the tip, and the difference of their
// pulls across the sheet is what tears it; a trouser test's legs, 180 degrees apart with F each, pull it with 2 F = G:
// Rivlin and Thomas 1953). (Its limit: the pull is the force at the tip's point, and in a stiff sheet that point also carries
// membrane forces of the sheet's own, set up where the legs must bend away at the tip, that do not tear it: so paper and
// board, far stiffer in their plane than cloth, tear at a third to a fifth of their trouser-test force, the more so the finer
// the mesh, while limp cloth comes out right. A mesh-objective measure, the energy a tip's advance releases, would replace
// it. A J-integral in its domain form over the edge springs and the bending pairs was tried: in a still trouser specimen
// it is the same on every annulus and comes to 2.05 F for paper, board and cotton alike, but in the sharp folds a running
// tear leaves, the bending pairs (distances across edges, not a shell's hinges) carry forces no triangle's stress can
// represent, so it loses its path independence there (cotton 3.2 F, board 26-46 F) and is not used. It needs bending as
// hinge moments, as solvers/shell.js has them, and J's moment terms.) The most overloaded edges open first, so the tear runs where the sheet is strained most, across
// the line of greatest strain. A point whose ring of triangles the open edges split in two is copied (same place and
// velocity, its area and water shared), so the sheet really parts; triangles keep their count but point at the copies. With `weave`, only edges along the
// threads can open (a woven fabric tears along a thread line, breaking the threads across it one by one).
// The page re-reads tris (and the points up to n) when `version` changes; `torn` lists the copies made in the last step,
// `root[i]` is the point of the input a point was copied from (for its uv), `parent[i]` the point it was copied from (itself
// for an input point), `born[i]` the time it parted (s, the solver's own clock), `cuts` how many edges have opened. P, V and the like are sized for `capacity` points (n grows into them).
export function createCloth(o) {
  const n0 = o.P.length / 3, tris = Int32Array.from(o.tris), nt = tris.length / 3;
  const tear = o.tear ? tearMaterial(o.tear) : null, cap = tear ? Math.max(n0, Math.floor(tear.capacity ?? n0 * 2 + 64)) : n0;
  let n = n0;
  const P = new Float64Array(cap * 3), V = new Float64Array(cap * 3), prev = new Float64Array(cap * 3);
  P.set(o.P);
  const g = o.gravity ?? 9.81, damping = o.damping ?? 0.5, dragK = o.drag ?? 0.6, thick = o.thickness ?? 0.01, friction = o.friction ?? 0.5;
  const aStretch = o.stretch ?? 0, aBend = o.bend ?? tear?.bend ?? 1e-3, density = o.density ?? tear?.density ?? 0.3, pre = 1 - Math.min(0.3, Math.max(0, o.tension ?? 0));
  // the points' share of the cloth's area (for mass, rain and the air) and which edges are free (on one triangle only)
  const area = new Float64Array(cap), edgeCount = new Map(), key = (a, b) => a < b ? a * n0 + b : b * n0 + a;
  const triArea = t => { const [a, b, c] = [tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]]; const e1 = [0, 1, 2].map(k => P[b * 3 + k] - P[a * 3 + k]), e2 = [0, 1, 2].map(k => P[c * 3 + k] - P[a * 3 + k]); return Math.hypot(e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]) / 2; };
  for (let t = 0; t < nt; t++) {
    const A = triArea(t);
    for (let k = 0; k < 3; k++) { area[tris[t * 3 + k]] += A / 3; const a = tris[t * 3 + k], b = tris[t * 3 + (k + 1) % 3], kk = key(a, b); const e = edgeCount.get(kk); if (e) e.tris.push(t); else edgeCount.set(kk, { a, b, tris: [t] }); }
  }
  const pinned = new Uint8Array(cap); if (o.pinned) pinned.set(o.pinned);
  const boxes = (o.boxes ?? []).map(b => [...b.min, ...b.max]);
  const water = new Float64Array(cap), edge = new Uint8Array(cap);
  // (a floor on a point's mass: a milligram for sheets that do not tear, as always; a tearing sheet is fine and light, a
  // point of 80 g/m^2 paper 3 mm apart under a milligram, so only a floor against nothing)
  const minMass = tear ? 1e-12 : 1e-6, mass = i => area[i] * density + water[i], inv = i => pinned[i] ? 0 : 1 / Math.max(mass(i), minMass);
  // constraints: [a, b, rest, compliance, kind (0 along an edge, 1 bending across one)]
  const C = [];
  if (!tear) for (const e of edgeCount.values()) {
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
  // (not on a sheet that tears unless asked: a tether would hold the torn parts together)
  if ((tear ? o.tethers === true : o.tethers !== false) && holds.length <= 64) for (const hd of holds) for (let i = 0; i < n; i++) if (!pinned[i] && i !== hd.from) tethers.push([i, hd.at[0], hd.at[1], hd.at[2], dist(i, hd.from) * 1.01 + hd.extra + Math.hypot(P[hd.from * 3] - hd.at[0], P[hd.from * 3 + 1] - hd.at[1], P[hd.from * 3 + 2] - hd.at[2]), hd.tie, hd.tie < 0 ? hd.from : -1]);
  const reactions = o.reactions ? new Float64Array(cap * 3) : null;
  let broken = 0, spills = [];
  const triN = new Float64Array(nt * 3);
  const T = tear ? tearing() : null;

  // Tearing (o.tear): each triangle's rest shape in the material's axes, the edges between triangles, and what opens them
  function tearing() {
    const M = tear, ROOT = new Int32Array(cap), PARENT = new Int32Array(cap), BORN = new Float64Array(cap), tip = new Uint8Array(cap);
    for (let i = 0; i < n0; i++) { ROOT[i] = i; PARENT[i] = i; }
    const G = M.grain ?? [1, 0, 0], [Eu, Ev] = M.stiffness ?? [Infinity, Infinity], [eu, ev] = M.strain;
    // stretch stiffness (N/m) along a direction given by its cosine and sine from u; strain at break pulled along it
    const Edir = (c, s) => 1 / (c * c / Eu + s * s / Ev), Fdir = (c, s) => 1 / Math.hypot(c / eu, s / ev);
    const energy = Array.isArray(M.energy) ? M.energy : [M.energy ?? 0, M.energy ?? 0], tipK = M.tip ?? 1;
    const thread = Math.cos((M.threadAngle ?? 10) * Math.PI / 180);
    // per triangle: rest area, the inverse of its rest edges in (u, v); per edge k (corner k to k + 1): rest length, its
    // spring's compliance (E t A / l^2, an equilateral spring network's stiffness for a sheet of E t), the normal across it
    const A = new Float64Array(nt), Dinv = new Float64Array(nt * 4), L = new Float64Array(nt * 3), Ac = new Float64Array(nt * 3), Nk = new Float64Array(nt * 6), Dk = new Float64Array(nt * 6);
    // (the rest shape: M.rest, the sheet laid flat, when it starts folded or crumpled; else where it starts)
    const R0 = M.rest ?? o.P, X = (i, q) => R0[i * 3 + q];
    for (let t = 0; t < nt; t++) {
      const i0 = tris[t * 3], i1 = tris[t * 3 + 1], i2 = tris[t * 3 + 2];
      const e1 = [0, 1, 2].map(q => X(i1, q) - X(i0, q)), e2 = [0, 1, 2].map(q => X(i2, q) - X(i0, q));
      const cr = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]], cl = Math.hypot(...cr) || 1e-30, N = cr.map(x => x / cl);
      A[t] = cl / 2;
      const gn = G[0] * N[0] + G[1] * N[1] + G[2] * N[2]; let u = [G[0] - gn * N[0], G[1] - gn * N[1], G[2] - gn * N[2]], ul = Math.hypot(...u);
      if (ul < 1e-6) { u = e1; ul = Math.hypot(...e1); }
      u = u.map(x => x / ul);
      const v = [N[1] * u[2] - N[2] * u[1], N[2] * u[0] - N[0] * u[2], N[0] * u[1] - N[1] * u[0]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      const m00 = dot(u, e1), m01 = dot(u, e2), m10 = dot(v, e1), m11 = dot(v, e2), det = m00 * m11 - m01 * m10 || 1e-30;
      Dinv[t * 4] = m11 / det; Dinv[t * 4 + 1] = -m01 / det; Dinv[t * 4 + 2] = -m10 / det; Dinv[t * 4 + 3] = m00 / det;
      for (let k = 0; k < 3; k++) {
        const a = tris[t * 3 + k], b = tris[t * 3 + (k + 1) % 3], d = [0, 1, 2].map(q => X(b, q) - X(a, q)), l = Math.hypot(...d) || 1e-30, c = dot(u, d) / l, s = dot(v, d) / l;
        L[t * 3 + k] = l * pre;
        const kk = Edir(c, s) * A[t] / (l * l);
        Ac[t * 3 + k] = Number.isFinite(kk) && kk > 0 ? 1 / kk : (M.stiffness ? 0 : 2 * aStretch);
        Nk[t * 6 + k * 2] = s; Nk[t * 6 + k * 2 + 1] = -c; Dk[t * 6 + k * 2] = c; Dk[t * 6 + k * 2 + 1] = s;
      }
    }
    // the edges between triangles, by their two input points
    const ids = new Map(), eT1 = [], eT2 = [], eK1 = [], eK2 = [], eA = [], eB = [], triEdge = new Int32Array(nt * 3);
    for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) {
      const a = tris[t * 3 + k], b = tris[t * 3 + (k + 1) % 3], kk = key(a, b);
      let e = ids.get(kk);
      if (e === undefined) { e = eT1.length; ids.set(kk, e); eT1.push(t); eK1.push(k); eT2.push(-1); eK2.push(-1); eA.push(a); eB.push(b); }
      else if (eT2[e] < 0) { eT2[e] = t; eK2[e] = k; }
      triEdge[t * 3 + k] = e;
    }
    const ne = eT1.length, eCut = new Uint8Array(ne), eOK = new Uint8Array(ne), eFail = new Float64Array(ne), eGl = new Float64Array(ne), eBend = new Float64Array(ne), eTime = new Float64Array(ne);
    const tearG = energy[0] > 0 || energy[1] > 0;
    for (let e = 0; e < ne; e++) {
      const t = eT1[e], k = eK1[e], c = Dk[t * 6 + k * 2], s = Dk[t * 6 + k * 2 + 1];
      if (eT2[e] < 0) { edge[eA[e]] = 1; edge[eB[e]] = 1; continue; }
      eOK[e] = M.weave ? (Math.abs(c) >= thread || Math.abs(s) >= thread ? 1 : 0) : 1;
      // pulled across the edge: along its normal (s, -c)
      eFail[e] = Fdir(s, c);
      const Gl = energy[0] * c * c + energy[1] * s * s;
      eGl[e] = Gl;
      const f1 = tris[t * 3 + (k + 2) % 3], f2 = tris[eT2[e] * 3 + (eK2[e] + 2) % 3];
      eBend[e] = Math.hypot(X(f1, 0) - X(f2, 0), X(f1, 1) - X(f2, 1), X(f1, 2) - X(f2, 2)) * pre;
    }
    // the triangles round each point
    const vt = Array.from({ length: cap }, () => []);
    for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) vt[tris[t * 3 + k]].push(t);
    area.fill(0); for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) area[tris[t * 3 + k]] += A[t] / 3;
    const rebuild = () => {
      C.length = 0;
      for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) C.push([tris[t * 3 + k], tris[t * 3 + (k + 1) % 3], L[t * 3 + k], Ac[t * 3 + k], 0]);
      for (let e = 0; e < ne; e++) if (!eCut[e] && eT2[e] >= 0) C.push([tris[eT1[e] * 3 + (eK1[e] + 2) % 3], tris[eT2[e] * 3 + (eK2[e] + 2) % 3], eBend[e], aBend, 1]);
    };
    const has = (t, v) => tris[t * 3] === v || tris[t * 3 + 1] === v || tris[t * 3 + 2] === v;
    const onV = (t, k, v) => tris[t * 3 + k] === v || tris[t * 3 + (k + 1) % 3] === v;
    // a crack's tip: a point with an open edge whose two triangles still share it
    const isTip = v => { for (const t of vt[v]) for (let k = 0; k < 3; k++) { if (!onV(t, k, v)) continue; const e = triEdge[t * 3 + k]; if (eCut[e] && eT2[e] >= 0 && has(eT1[e] === t ? eT2[e] : eT1[e], v)) return 1; } return 0; };
    let version = 0, cuts = 0, full = false, torn = [], sub = 0, clock = 0, peakS = 0, dirty = false;
    // copy a point for each group of its triangles that open edges have parted from the rest (the biggest keeps it)
    const split = v => {
      const fan = vt[v]; if (fan.length < 2) return [];
      const at = new Map(fan.map((t, j) => [t, j])), up = fan.map((_, j) => j), find = j => { while (up[j] !== j) j = up[j] = up[up[j]]; return j; };
      for (const t of fan) for (let k = 0; k < 3; k++) {
        if (!onV(t, k, v)) continue;
        const e = triEdge[t * 3 + k]; if (eCut[e] || eT2[e] < 0) continue;
        const j = at.get(eT1[e] === t ? eT2[e] : eT1[e]); if (j === undefined) continue;
        const a = find(at.get(t)), b = find(j); if (a !== b) up[a] = b;
      }
      const groups = new Map(); fan.forEach((t, j) => { const r = find(j); const gl = groups.get(r); if (gl) gl.push(t); else groups.set(r, [t]); });
      if (groups.size < 2) return [];
      const list = [...groups.values()].sort((x, y) => y.length - x.length || x[0] - y[0]), made = [], av = area[v], wv = water[v];
      vt[v] = list[0];
      for (const grp of list.slice(1)) {
        if (n >= cap) { full = true; vt[v] = vt[v].concat(grp); continue; }
        const c = n++;
        for (let q = 0; q < 3; q++) { P[c * 3 + q] = P[v * 3 + q]; V[c * 3 + q] = V[v * 3 + q]; prev[c * 3 + q] = prev[v * 3 + q]; }
        pinned[c] = pinned[v]; ROOT[c] = ROOT[v]; PARENT[c] = v; BORN[c] = clock; edge[c] = 1;
        for (const t of grp) for (let k = 0; k < 3; k++) if (tris[t * 3 + k] === v) tris[t * 3 + k] = c;
        vt[c] = grp; made.push(c);
      }
      edge[v] = 1;
      for (const x of [v, ...made]) { let s = 0; for (const t of vt[x]) s += A[t] / 3; area[x] = s; water[x] = av > 0 ? wv * s / av : 0; }
      return made;
    };
    const cut = e => {
      if (eCut[e]) return;
      eCut[e] = 1; cuts++; eTime[e] = clock;
      const t1 = eT1[e], k1 = eK1[e], a = tris[t1 * 3 + k1], b = tris[t1 * 3 + (k1 + 1) % 3];
      const made = [...split(a), ...split(b)];
      for (const v of [a, b, ...made]) { tip[v] = isTip(v); if (tip[v]) tipList.add(v); else tipList.delete(v); }
      if (made.length) version++;
      torn.push({ at: [P[a * 3], P[a * 3 + 1], P[a * 3 + 2]], points: [a, b], copies: made, time: clock });
      dirty = true;
    };
    // the stretch across every triangle's edges, from its right Cauchy-Green tensor in (u, v)
    const Cs = new Float64Array(nt * 3);
    const strain = () => {
      for (let t = 0; t < nt; t++) {
        const i0 = tris[t * 3] * 3, i1 = tris[t * 3 + 1] * 3, i2 = tris[t * 3 + 2] * 3, d = t * 4;
        const ax = P[i1] - P[i0], ay = P[i1 + 1] - P[i0 + 1], az = P[i1 + 2] - P[i0 + 2], bx = P[i2] - P[i0], by = P[i2 + 1] - P[i0 + 1], bz = P[i2 + 2] - P[i0 + 2];
        const f0x = ax * Dinv[d] + bx * Dinv[d + 2], f0y = ay * Dinv[d] + by * Dinv[d + 2], f0z = az * Dinv[d] + bz * Dinv[d + 2];
        const f1x = ax * Dinv[d + 1] + bx * Dinv[d + 3], f1y = ay * Dinv[d + 1] + by * Dinv[d + 3], f1z = az * Dinv[d + 1] + bz * Dinv[d + 3];
        Cs[t * 3] = f0x * f0x + f0y * f0y + f0z * f0z; Cs[t * 3 + 1] = f0x * f1x + f0y * f1y + f0z * f1z; Cs[t * 3 + 2] = f1x * f1x + f1y * f1y + f1z * f1z;
      }
    };
    // (each point's tensor, its triangles' averaged by area: an edge is judged on the strain round its two ends, not on
    // one triangle's, which a jittered mesh's springs scatter by tens of percent about the sheet's own)
    const Cv = new Float64Array(cap * 3);
    const smooth = () => {
      for (let v = 0; v < n; v++) {
        let w = 0, c0 = 0, c1 = 0, c2 = 0;
        for (const t of vt[v]) { const a = A[t]; w += a; c0 += a * Cs[t * 3]; c1 += a * Cs[t * 3 + 1]; c2 += a * Cs[t * 3 + 2]; }
        if (w > 0) { Cv[v * 3] = c0 / w; Cv[v * 3 + 1] = c1 / w; Cv[v * 3 + 2] = c2 / w; }
      }
    };
    const across = (t, k) => {
      const x = Nk[t * 6 + k * 2], y = Nk[t * 6 + k * 2 + 1], a = tris[t * 3 + k] * 3, b = tris[t * 3 + (k + 1) % 3] * 3;
      const c0 = 0.5 * (Cv[a] + Cv[b]), c1 = 0.5 * (Cv[a + 1] + Cv[b + 1]), c2 = 0.5 * (Cv[a + 2] + Cv[b + 2]);
      return Math.sqrt(Math.max(0, c0 * x * x + 2 * c1 * x * y + c2 * y * y)) - 1;
    };
    // the pull tearing a tip open: at a tip v, with the edge e2 opened next, v's triangles fall in two (the faces either side
    // of the tear); each face's edges pull on v (their tensions, along them), and the difference of the two pulls across the
    // sheet (along the normal of the two triangles on e2) is what tears it, out of the sheet's plane as tearing does: a
    // trouser test's legs, pulled apart at 180 degrees with F each, pull it with 2 F, its tear energy G (Rivlin and Thomas
    // 1953). In the sheet's plane a tear is judged by its strain at break.
    const tipPull = (v, e2) => {
      const fan = vt[v], at = new Map(fan.map((t, j) => [t, j])), up = fan.map((_, j) => j), find = j => { while (up[j] !== j) j = up[j] = up[up[j]]; return j; };
      for (const t of fan) for (let k = 0; k < 3; k++) {
        if (!onV(t, k, v)) continue;
        const e = triEdge[t * 3 + k]; if (e === e2 || eCut[e] || eT2[e] < 0) continue;
        const j = at.get(eT1[e] === t ? eT2[e] : eT1[e]); if (j === undefined) continue;
        const a = find(at.get(t)), b = find(j); if (a !== b) up[a] = b;
      }
      const ga = find(at.get(eT1[e2])), gb = find(at.get(eT2[e2])); if (ga === gb) return 0;
      const f = [0, 0, 0];
      fan.forEach((t, j) => {
        const g = find(j), sg = g === ga ? 1 : g === gb ? -1 : 0; if (!sg) return;
        for (let k = 0; k < 3; k++) {
          if (!onV(t, k, v)) continue;
          const c = C[t * 3 + k], o2 = c[0] === v ? c[1] : c[0], T5 = c[5] ?? 0;
          const dx = P[o2 * 3] - P[v * 3], dy = P[o2 * 3 + 1] - P[v * 3 + 1], dz = P[o2 * 3 + 2] - P[v * 3 + 2], l = Math.hypot(dx, dy, dz) || 1;
          f[0] += sg * T5 * dx / l; f[1] += sg * T5 * dy / l; f[2] += sg * T5 * dz / l;
        }
      });
      // the normal of the two triangles on e2
      const nrm = [0, 0, 0];
      for (const t of [eT1[e2], eT2[e2]]) { const i0 = tris[t * 3] * 3, i1 = tris[t * 3 + 1] * 3, i2 = tris[t * 3 + 2] * 3, ax = P[i1] - P[i0], ay = P[i1 + 1] - P[i0 + 1], az = P[i1 + 2] - P[i0 + 2], bx = P[i2] - P[i0], by = P[i2 + 1] - P[i0 + 1], bz = P[i2 + 2] - P[i0 + 2]; const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx, cl = Math.hypot(cx, cy, cz) || 1, sg = t === eT1[e2] ? 1 : (nrm[0] * cx + nrm[1] * cy + nrm[2] * cz < 0 ? -1 : 1); nrm[0] += sg * cx / cl; nrm[1] += sg * cy / cl; nrm[2] += sg * cz / cl; }
      const nl = Math.hypot(...nrm) || 1;
      return Math.abs(f[0] * nrm[0] + f[1] * nrm[1] + f[2] * nrm[2]) / nl;
    };
    const tipList = new Set();
    const raw = (t, k) => { const x = Nk[t * 6 + k * 2], y = Nk[t * 6 + k * 2 + 1]; return Math.sqrt(Math.max(0, Cs[t * 3] * x * x + 2 * Cs[t * 3 + 1] * x * y + Cs[t * 3 + 2] * y * y)) - 1; };
    const every = Math.max(1, Math.floor(M.every ?? 1)), perCheck = Math.max(1, Math.floor(M.perCheck ?? 1));
    const check = h => {
      clock += h;
      if (++sub % every || full) return;
      strain(); smooth();
      let best = []; peakS = 0;
      const take = (r, e) => {
        for (const x of best) if (x[1] === e) { x[0] = Math.max(x[0], r); best.sort((p, q) => q[0] - p[0]); return; }
        if (best.length < perCheck) { best.push([r, e]); best.sort((x, y) => y[0] - x[0]); }
        else if (r > best[perCheck - 1][0]) { best[perCheck - 1] = [r, e]; best.sort((x, y) => y[0] - x[0]); }
      };
      for (let e = 0; e < ne; e++) {
        if (eCut[e] || !eOK[e]) continue;
        // (an edge at a crack's tip is judged on its own two triangles' strain, unsmoothed: the tip is where the strain gathers)
        const t1 = eT1[e], k1 = eK1[e], a = tris[t1 * 3 + k1], b = tris[t1 * 3 + (k1 + 1) % 3], s = tip[a] || tip[b] ? 0.5 * (raw(t1, k1) + raw(eT2[e], eK2[e])) : across(t1, k1);
        if (s > peakS) peakS = s;
        if (s <= 0) continue;
        const r = s / eFail[e];
        if (r >= 1) take(r, e);
      }
      // tips: each edge from one, by the pull tearing it open against the tear energy along it
      if (tearG) for (const v of tipList) for (const t of vt[v]) for (let k = 0; k < 3; k++) {
        if (!onV(t, k, v)) continue;
        const e = triEdge[t * 3 + k]; if (eCut[e] || !eOK[e] || eT1[e] !== t) continue;
        const r = tipPull(v, e) / (tipK * eGl[e]);
        if (r >= 1) take(r, e);
      }
      for (const [, e] of best) cut(e);
      if (dirty) { rebuild(); dirty = false; }
    };
    rebuild();
    for (const [a, b] of M.cut ?? []) { const e = ids.get(key(a, b)); if (e !== undefined && eT2[e] >= 0) cut(e); }
    if (dirty) { rebuild(); dirty = false; }
    torn = [];
    return {
      check, root: ROOT, parent: PARENT, born: BORN,
      begin() { torn = []; },
      get torn() { return torn; }, get version() { return version; }, get cuts() { return cuts; }, get full() { return full; },
      peak: () => peakS,
      cutEdges() { const out = []; for (let e = 0; e < ne; e++) if (eCut[e]) out.push({ points: [eA[e], eB[e]], mid: [0, 1, 2].map(q => (X(eA[e], q) + X(eB[e], q)) / 2), time: eTime[e] }); return out; },
    };
  }

  function step(dt, substeps = 10, wind = null, time = 0) {
    const h = dt / substeps;
    spills = [];
    if (reactions) reactions.fill(0);
    // the air on each triangle: drag on the wind across its face, shared by its three points (once per frame)
    const F = new Float64Array((T ? cap : n) * 3);
    if (T) T.begin();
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
        if (T) c[5] = -lam / (h * h);   // (its tension, N: a tearing sheet's tips are judged by it)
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
      if (T) T.check(h);
    }
    // a pinned point's own weight and the air on its share of the cloth are on the pin too
    if (reactions) for (let i = 0; i < n; i++) if (pinned[i]) { reactions[i * 3] += F[i * 3]; reactions[i * 3 + 1] += F[i * 3 + 1] - mass(i) * g; reactions[i * 3 + 2] += F[i * 3 + 2]; }
  }
  return {
    step, P, V, water, ties, tris, reactions, pinned, get n() { return n; }, capacity: cap,
    // tearing (o.tear): see the header
    get version() { return T ? T.version : 0; }, get torn() { return T ? T.torn : []; }, get cuts() { return T ? T.cuts : 0; },
    root: T ? T.root : null, parent: T ? T.parent : null, born: T ? T.born : null, tear,
    // the edges opened so far, as pairs of input points, and where they were at rest (midpoints): for drawing and checks
    cutEdges() { return T ? T.cutEdges() : []; },
    // energy and momentum (for checks): the points' kinetic energy and momentum, and the elastic energy in the edges
    kinetic() { let k = 0; for (let i = 0; i < n; i++) if (!pinned[i]) k += 0.5 * mass(i) * (V[i * 3] ** 2 + V[i * 3 + 1] ** 2 + V[i * 3 + 2] ** 2); return k; },
    momentum() { const m = [0, 0, 0]; for (let i = 0; i < n; i++) for (let q = 0; q < 3; q++) m[q] += mass(i) * V[i * 3 + q]; return m; },
    elastic() { let e = 0; for (const [a, b, rest, alpha, kind] of C) if (!kind && alpha > 0) e += 0.5 * (dist(a, b) - rest) ** 2 / alpha; return e; },
    // the most any intact edge was stretched across at the last look (a tearing sheet's own measure, fraction of its rest)
    tearStrain() { return T ? T.peak() : 0; },
    setPin(i, p) {
      P[i * 3] = p[0]; P[i * 3 + 1] = p[1]; P[i * 3 + 2] = p[2];
      // (and the pinned copies a tear has made of it: they are the same ring, the same mast)
      if (T) for (let c = T.root.length ? n0 : n; c < n; c++) { if (!pinned[c]) continue; let q = c; while (q !== i && T.parent[q] !== q) q = T.parent[q]; if (q === i) { P[c * 3] = p[0]; P[c * 3 + 1] = p[1]; P[c * 3 + 2] = p[2]; } }
    },
    get spills() { return spills; }, get broken() { return broken; },
    waterTotal() { let s = 0; for (let i = 0; i < n; i++) s += water[i]; return s; },
    // the most any edge is stretched (fraction of its rest length)
    stretch() { let m = 0; for (const [a, b, rest, , kind] of C) if (!kind && rest > 0) m = Math.max(m, dist(a, b) / rest - 1); return m; },
  };
}

// Materials that tear, from measurements. stiffness: stretch stiffness E t along u and v (N/m; the secant to the break,
// strength over strain at break, since paper and cloth soften before they break); strain: strain at break along u and v;
// energy: tear energy (J/m of tear), twice the force of a trouser or Elmendorf tear (G = 2 F, Rivlin and Thomas 1953); density
// (kg/m^2); bend: the bending compliance chosen for each (stiff paper and board, limp cloth: chosen, not measured).
//  - paper, 80 g/m^2 copy paper: tensile strength 3.6 kN/m (machine direction) and 2.6 kN/m (cross), strain at break 1.8 %
//    and 4.7 % (bond paper, Paper on Web, "Properties of paper", paperonweb.com/paperpro.htm; IS 14490:1997, plain copier
//    paper, asks for a tensile index of 40 and 25 N m/g at least: 3.2 and 2.0 kN/m at 80 g/m^2); Elmendorf tear 500-600 mN
//    for 80 g/m^2 office paper (Paper on Web; IS 14490 asks for a tear index of 4.5 mN m^2/g at least: 360 mN), 550 mN taken.
//  - cardboard, a 186 g/m^2 test liner: tensile index 175 and 80 N m/g (Paper on Web), Elmendorf tear 1,800 mN (Paper on Web);
//    strain at break 2 % and 4 %, chosen (that page gives none for board; paper's own run 1.8 % and 4.7 %).
//  - fabric, plain-woven cotton, 105 g/m^2: strip tensile strength (ISO 13934-1, 50 mm) 525 N warp and 517 N weft (Ijaz 2020,
//    J. Eng. Appl. Sci. 39(1) 65-69); elongation at maximum force 22 % warp and 12 % weft (Afroz and Islam 2021, Heliyon 7
//    e08243, a 100 x 60 plain weave); Elmendorf tear (ASTM D1424) 1,150 gf warp and 1,156 gf weft, 11.3 N, for a 120 g/m^2
//    100 % cotton plain weave (Lakshmaiya et al. 2024, Eng. Proc. 61(1) 15). Tears only along its threads (weave).
// u is the grain (machine direction, warp): o.tear.grain gives it in the sheet's rest frame ([1, 0, 0] if not given).
export const TEAR_MATERIALS = {
  paper: { density: 0.08, strength: [3600, 2600], strain: [0.018, 0.047], energy: 1.1, bend: 0.02 },
  cardboard: { density: 0.186, strength: [32550, 14880], strain: [0.02, 0.04], energy: 3.6, bend: 0.004 },
  fabric: { density: 0.105, strength: [10500, 10340], strain: [0.22, 0.12], energy: 22.6, bend: 0.5, weave: true },
};

// A tear setting resolved: a material's name, or { material, ...what to change } (strength N/m or stiffness N/m, strain,
// energy J/m, grain, weave, threadAngle (degrees off a thread an edge may be and still lie along it, 10), tip (a factor on
// the tear energy at a tip, 1), every
// (substeps between looks, 1), perCheck (edges opened at most per look, 1), capacity (points, twice the input's and 64),
// cut: [[a, b], ...] edges of the input to open at the start: a starter cut, rest: the sheet's rest positions when it
// starts folded or crumpled).
export function tearMaterial(spec) {
  const s = typeof spec === 'string' ? { material: spec } : { ...spec };
  const base = s.material ? TEAR_MATERIALS[s.material] : {};
  if (s.material && !base) throw new Error(`No tear material '${s.material}': ${Object.keys(TEAR_MATERIALS).join(', ')}.`);
  const m = { ...base, ...s }, pair = x => Array.isArray(x) ? [x[0], x[1] ?? x[0]] : [x, x];
  m.strain = pair(m.strain ?? 0.05);
  if (!(m.strain[0] > 0 && m.strain[1] > 0)) throw new Error('A tear needs a strain at break above 0.');
  if (s.stiffness === undefined && m.strength !== undefined) { const st = pair(m.strength); m.stiffness = [st[0] / m.strain[0], st[1] / m.strain[1]]; }
  else if (m.stiffness !== undefined) m.stiffness = pair(m.stiffness);
  if (m.strength !== undefined) m.strength = pair(m.strength);
  return m;
}

// A sheet to tear: w x h (m), points about `spacing` apart, in the xz plane at height y (plane 'xz', flat) or the xy plane at
// depth z (plane 'xy'), its corner at `origin` ([x, y, z]: the low corner). jitter (a share of the spacing) moves the inner
// points at random, and each quad's diagonal is chosen at random, so tears come out ragged (paper, board); 0 keeps a regular
// grid (cloth, its threads along the grid). angle (radians) turns the grid within the sheet (a fabric cut on the bias: its
// outline then steps along the threads). keepRow: a row of points (its v, m from the low corner) kept straight, for a slit.
// outline(x, y) (m within the sheet): false where there is no sheet (a test piece's shape).
// -> { P: Float32Array, tris: Int32Array, uv: Float32Array, spacing }
export function tearSheet({ w = 0.21, h = 0.297, spacing = 0.005, jitter = 0.3, seed = 1, plane = 'xz', origin = [0, 0, 0], angle = 0, keepRow = null, outline = null } = {}) {
  let r = (seed >>> 0) || 1; const rnd = () => { r ^= r << 13; r >>>= 0; r ^= r >>> 17; r ^= r << 5; r >>>= 0; return r / 4294967296; };
  const ca = Math.cos(angle), sa = Math.sin(angle), R = Math.hypot(w, h), cx = w / 2, cy = h / 2;
  // the grid in its own frame (turned by angle about the sheet's centre), wide enough to cover the sheet
  const nx = Math.max(2, Math.ceil((angle ? R : w) / spacing) + 1), ny = Math.max(2, Math.ceil((angle ? R : h) / spacing) + 1);
  const sx = (angle ? R : w) / (nx - 1), sy = (angle ? R : h) / (ny - 1), ox = angle ? -R / 2 : -cx, oy = angle ? -R / 2 : -cy;
  const keepJ = keepRow !== null && !angle ? Math.round(keepRow / sy) : -1;
  const idx = new Int32Array(nx * ny).fill(-1), inside = (x, y) => x >= -1e-9 && x <= w + 1e-9 && y >= -1e-9 && y <= h + 1e-9 && (!outline || outline(x, y));
  const at = (i, j) => {
    let gx = ox + i * sx, gy = oy + j * sy;
    const edgeI = i === 0 || i === nx - 1, edgeJ = j === 0 || j === ny - 1, straight = j === keepJ;
    if (straight) gy = keepRow - cy;
    if (jitter > 0 && !angle) { if (!edgeI) gx += (rnd() - 0.5) * jitter * sx; if (!edgeJ && !straight) gy += (rnd() - 0.5) * jitter * sy; }
    return [cx + gx * ca - gy * sa, cy + gx * sa + gy * ca];
  };
  const pts = []; for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) pts.push(at(i, j));
  const T = [];
  for (let j = 0; j + 1 < ny; j++) for (let i = 0; i + 1 < nx; i++) {
    const a = j * nx + i, b = a + 1, c = a + nx + 1, d = a + nx, flip = jitter > 0 ? rnd() < 0.5 : false;
    for (const t of flip ? [[a, b, d], [b, c, d]] : [[a, b, c], [a, c, d]]) {
      const mx = (pts[t[0]][0] + pts[t[1]][0] + pts[t[2]][0]) / 3, my = (pts[t[0]][1] + pts[t[1]][1] + pts[t[2]][1]) / 3;
      if (inside(mx, my)) T.push(t);
    }
  }
  const P = [], uv = [], tris = [];
  for (const t of T) for (const v of t) if (idx[v] < 0) {
    idx[v] = P.length / 3; const [x, y] = pts[v]; uv.push(x / w, y / h);
    if (plane === 'xy') P.push(origin[0] + x, origin[1] + y, origin[2]); else P.push(origin[0] + x, origin[1], origin[2] + y);
  }
  for (const t of T) tris.push(idx[t[0]], idx[t[1]], idx[t[2]]);
  return { P: Float32Array.from(P), tris: Int32Array.from(tris), uv: Float32Array.from(uv), spacing };
}

// The edges of a mesh along a line from one point to another (a starter cut, a slit): from the point nearest `from`, step
// along edges to the neighbour nearest `to` while it gets nearer. -> [[a, b], ...]
export function edgesAlong(P, tris, from, to) {
  const n = P.length / 3, nb = Array.from({ length: n }, () => new Set());
  for (let t = 0; t < tris.length; t += 3) for (let k = 0; k < 3; k++) { const a = tris[t + k], b = tris[t + (k + 1) % 3]; nb[a].add(b); nb[b].add(a); }
  const d2 = (i, p) => (P[i * 3] - p[0]) ** 2 + (P[i * 3 + 1] - p[1]) ** 2 + (P[i * 3 + 2] - p[2]) ** 2;
  let v = 0; for (let i = 1; i < n; i++) if (d2(i, from) < d2(v, from)) v = i;
  const out = [];
  for (let guard = 0; guard < n; guard++) {
    let best = -1, bd = d2(v, to);
    for (const u of nb[v]) { const d = d2(u, to); if (d < bd) { bd = d; best = u; } }
    if (best < 0) break;
    out.push([v, best]); v = best;
  }
  return out;
}

// A torn sheet's frames for playback with its triangles as they ended: frames, each a Float32Array of the points there were
// then (xyz each, as P.subarray(0, n * 3) at that frame), parent (the solver's), n (the points at the end) -> one
// Float32Array of frames.length x n x 3, each copy where the point it was copied from was until it parted (so the sheet
// shows whole until it tears, then opens). out: an array of that size to fill (else one is made).
export function tornFrames(frames, parent, n, out = null) {
  const data = out ?? new Float32Array(frames.length * n * 3);
  frames.forEach((f, q) => {
    const m = f.length / 3, base = q * n * 3;
    data.set(f, base);
    for (let i = m; i < n; i++) { let r = parent[i]; while (r >= m) r = parent[r]; for (let c = 0; c < 3; c++) data[base + i * 3 + c] = data[base + r * 3 + c]; }
  });
  return data;
}
