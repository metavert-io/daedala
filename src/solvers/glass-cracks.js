// Glass that breaks the way glass does: a pane of soda-lime float glass struck by a ball, by type.
//
// Annealed (float) glass: the crack network grows from the impact, in time, where the stress drives it:
//  - the Hertzian cone: a ring crack opens round the contact circle on the struck face and runs through the thickness at
//    the cone angle, so a cone (a frustum) is punched out of the back face;
//  - radial cracks: as many start from the cone as Vandenberghe, Vermorel & Villermaux's measured scaling law gives for
//    the impact speed and the plate (PRL 110, 174302, 2013: n = 1.7 Vh^1/2, Vh = (E h / Gamma)^2/3 V / c, E = Y / (1 - nu^2),
//    c = (E / rho)^1/2; the pattern freezes at t = h / V, when the bent region's radius is r_f = h (c / V)^1/2). Beyond r_f
//    the cracks compete for the strain energy round them: each tip's stress intensity grows with the sector of plate it
//    relieves (to the nearest cracks level with it or ahead) and with its distance out, and falls with the bending stress of
//    a centrally loaded plate (the hoop stress (1 + nu) ln(a / r) + 1 - nu, Timoshenko and Woinowsky-Krieger 1959), so the
//    leaders run on and the ones they shield arrest, as in the high-speed films;
//  - each tip runs at the speed the dynamic energy balance allows (Freund 1990: v = c_R (1 - (K_Ic / K)^2)), never faster
//    than soda-lime glass's measured terminal crack speed (1,510 m/s, Schardin et al. 1954; 1,460-1,600 m/s across six
//    studies in Quinn, NIST SP 960-16e2, 2016, Table 5.1);
//  - a tip branches when its stress intensity passes the branching constant (A_b = 2.0 MPa m^1/2, Aoki and Sakata 1980;
//    1.9-2.3 in Quinn section 7.3), into two at the angle the stress state gives (Preston 1935, Quinn section 4.3: 45 degrees
//    under uniaxial tension, 90 at a stress ratio of 0.5, up to 180 equibiaxial), each carrying half the energy;
//  - concentric cracks: as the bending wave's reversed curvature passes outward (its radius (c h t)^1/2), arcs open between
//    neighbouring radial cracks, inside out, and run to them;
//  - a crack that meets another stops there (a T junction: the stress across the first crack is gone); one that reaches the
//    pane's edge stops at it.
// The network then cuts the pane into shards (the faces of the planar graph of the cracks and the edge), the cone into
// wedges; glass-shards.js flies them.
//
// Tempered (fully toughened) glass: its stored stress (a parabolic profile, the surfaces in compression at twice the core's
// tension) sets the fragment size: the strain energy density U_D = (1 - nu) s_s^2 / (5 E) (Nielsen, Kraus and Schneider
// 2022) and U_D = 122.1 J m^-2 / delta (Pourmoghaddam, Kraus, Schneider and Siebert 2019, measured: 3-12 mm fragments).
// One breach anywhere and the fracture front sweeps the whole pane at 1,466 m/s (Nielsen, Olesen and Stang 2009, measured
// with high-speed cameras), dicing it into cells of that size. en12150Count and z97Largest count the fragments as the
// standards do (EN 12150-1: at least 40 in a 50 x 50 mm square for 4-12 mm glass; ANSI Z97.1-2015: the 10 largest weigh no
// more than 6,452 mm^2 of the pane).
//
// Plain JavaScript with no imports: the same file runs in a bake and live in a page. Coordinates are the pane's own: u
// along its width, v up its height, metres, the origin at its centre; times in seconds from the first contact.
//
// annealedFracture({ width, height, thickness, impact: [u, v], speed (m/s, normal to the pane), ball: { radius, E, nu },
//   glass: { ...SODA_LIME overrides }, seed, step (m, a tip's advance per event; default 1.5 mm), maxCracks, tEnd,
//   ringRatio (1.7), rings (6), ringChance (0.85), ringFade (0.8), ringMinGap (8 mm, the narrowest sector an arc opens in):
//   the concentric rings' spacing, count and how many of
//   the sectors each opens in (a laminate's plies, held by the interlayer as they bend, ring far more densely) })
//   -> { cracks: [{ kind, pts: [u, v, t, ...], end }], shards: [{ front, back, area, c, t, ring }], plug: [same],
//        cone: { front, back, angle, mid }, N0, rCore, events, stats }
// annealedFractureJob(o): the same as a generator, yielding every few hundred events (spread over a page's frames).
// temperedFracture({ width, height, thickness, impact, glass, surface (Pa), seed }) -> { cells, delta, U, front } (the
//   dicing itself does not depend on where the pane is struck: it is kept for the next pane of the same size and stress,
//   and only the front's times are new)
// radialCrackCount, coneAngle, crackSpeed, branchAngle, temperedFragmentSize, en12150Count, z97Largest, rayleighSpeed:
//   the laws above, on their own, for checks.

export const SODA_LIME = {
  E: 70e9, nu: 0.22, rho: 2500,   // EN 572-1 (float glass): 70 GPa, 0.2-0.22, 2,500 kg/m^3
  KIc: 0.75e6,                    // Pa m^1/2: K = (2 gamma E')^1/2 with gamma ~ 3-3.9 J/m^2 (Wiederhorn 1969)
  gamma: 3,                       // J/m^2, the fracture energy Vandenberghe et al. 2013 used for soda-lime glass
  vT: 1510,                       // m/s, the terminal crack speed (Schardin et al. 1954, Quinn 2016 Table 5.1)
  KB: 2.0e6,                      // Pa m^1/2, the branching constant (Aoki and Sakata 1980; Quinn 2016 section 7.3)
  strength: 150e6,                // Pa, the struck face's strength where the ring crack of the cone starts (chosen: a
                                  // fresh float surface is 100-200 MPa; it sets only the cone's small front radius)
};

// the Rayleigh wave speed (Viktorov's approximation c_R = c_s (0.862 + 1.14 nu) / (1 + nu))
export function rayleighSpeed(g = SODA_LIME) {
  const cs = Math.sqrt(g.E / (2 * (1 + g.nu) * g.rho));
  return cs * (0.862 + 1.14 * g.nu) / (1 + g.nu);
}

// Vandenberghe, Vermorel and Villermaux 2013 (Eq. 3 with their fitted prefactor 1.7)
export function radialCrackCount({ thickness, speed, glass = SODA_LIME }) {
  const g = { ...SODA_LIME, ...glass }, Ep = g.E / (1 - g.nu * g.nu), c = Math.sqrt(Ep / g.rho);
  const Vh = Math.pow(Ep * thickness / g.gamma, 2 / 3) * (speed / c);
  return 1.7 * Math.sqrt(Vh);
}

// The Hertzian cone's angle from the struck surface (degrees): 22.5-27.5 degrees quasi-statically (an included angle of
// 125-135 degrees, Quinn 2016 section 6.7.5), steeper the faster the impact (included 60-80 degrees for steel balls at
// 250 m/s, Knight, Swain and Chaudhri 1977): taken linearly between the two measurements' midpoints (the line is chosen).
export function coneAngle(speed) {
  return 25 + (55 - 25) * Math.min(Math.max(speed / 250, 0), 1);
}

// Freund's equation of motion for a running crack, capped at the measured terminal speed
export function crackSpeed(K, g = SODA_LIME) {
  if (K <= g.KIc) return 0;
  const cR = rayleighSpeed(g), r = g.KIc / K;
  return Math.min(g.vT, cR * (1 - r * r));
}

// the angle between two branches (degrees) from the ratio of the smaller principal stress to the larger (Preston 1935)
export function branchAngle(ratio) {
  const s = Math.min(Math.max(ratio, 0), 1);
  return s < 0.5 ? 45 + (90 - 45) * s / 0.5 : 90 + (180 - 90) * (s - 0.5) / 0.5;
}

// tempered glass: fragment size (equivalent diameter, m) and the energy density (J/m^3) for a surface compression (Pa)
export function temperedFragmentSize({ surface = 100e6, glass = SODA_LIME } = {}) {
  const g = { ...SODA_LIME, ...glass }, U = (1 - g.nu) * surface * surface / (5 * g.E);
  return { delta: 122.1 / U, U };
}

// small deterministic random numbers
export function glassRandom(seed = 1) {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const polyArea = P => { let a = 0; for (let i = 0, n = P.length / 2; i < n; i++) { const j = (i + 1) % n; a += P[i * 2] * P[j * 2 + 1] - P[j * 2] * P[i * 2 + 1]; } return a / 2; };
const polyCentroid = P => {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0, n = P.length / 2; i < n; i++) { const j = (i + 1) % n, cr = P[i * 2] * P[j * 2 + 1] - P[j * 2] * P[i * 2 + 1]; a += cr; cx += (P[i * 2] + P[j * 2]) * cr; cy += (P[i * 2 + 1] + P[j * 2 + 1]) * cr; }
  return Math.abs(a) < 1e-18 ? [P[0], P[1]] : [cx / (3 * a), cy / (3 * a)];
};
export { polyArea, polyCentroid };

// where segment p->q first crosses segment a->b: the parameter along p->q, or -1
function crossAt(px, py, qx, qy, ax, ay, bx, by) {
  const rx = qx - px, ry = qy - py, sx = bx - ax, sy = by - ay, d = rx * sy - ry * sx;
  if (Math.abs(d) < 1e-20) return -1;
  const t = ((ax - px) * sy - (ay - py) * sx) / d, u = ((ax - px) * ry - (ay - py) * rx) / d;
  return t > 1e-9 && t <= 1 && u >= 0 && u <= 1 ? t : -1;
}

// a binary heap of events by time
function heap() {
  const a = [];
  return {
    get size() { return a.length; },
    push(e) { a.push(e); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p].t <= a[i].t) break; [a[p], a[i]] = [a[i], a[p]]; i = p; } },
    pop() {
      const top = a[0], last = a.pop();
      if (a.length) { a[0] = last; let i = 0; for (;;) { const l = i * 2 + 1, r = l + 1; let m = i; if (l < a.length && a[l].t < a[m].t) m = l; if (r < a.length && a[r].t < a[m].t) m = r; if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m; } }
      return top;
    },
  };
}

// the cone: the contact radius where the ring crack starts (Hertz: the tensile stress at the contact's edge,
// (1 - 2 nu) p0 / 3, reaches the surface's strength, with p0 = 2 E* a / (pi R)), the angle, and its back-face radius
export function hertzCone({ thickness, speed, ball = {}, glass = SODA_LIME }) {
  const g = { ...SODA_LIME, ...glass }, R = ball.radius ?? 0.025, Eb = ball.E ?? 200e9, nb = ball.nu ?? 0.29;
  const Es = 1 / ((1 - g.nu * g.nu) / g.E + (1 - nb * nb) / Eb);
  const p0 = 3 * g.strength / (1 - 2 * g.nu), front = Math.PI * p0 * R / (2 * Es);
  const angle = coneAngle(speed), back = front + thickness / Math.tan(angle * Math.PI / 180);
  return { front, back, angle, mid: (front + back) / 2 };
}

// the same as a resumable job: next() runs a few hundred crack events (about a millisecond) and yields; its return value
// is annealedFracture's result (a page spreads the network over frames: annealedFractureJob(o), then job.next() each frame)
export function annealedFracture(o) { const it = annealedFractureJob(o); let r = it.next(); while (!r.done) r = it.next(); return r.value; }

export function* annealedFractureJob(o, chunk = 400) {
  const g = { ...SODA_LIME, ...o.glass };
  const W = o.width, H = o.height, h = o.thickness, V = Math.max(o.speed, 0.5);
  const [iu, iv] = o.impact ?? [0, 0];
  const rnd = glassRandom(o.seed ?? 1), ds = o.step ?? 0.0015, maxCracks = o.maxCracks ?? 900;
  const Ep = g.E / (1 - g.nu * g.nu), c = Math.sqrt(Ep / g.rho), cR = rayleighSpeed(g);
  const nLaw = radialCrackCount({ thickness: h, speed: V, glass: g });
  const N0 = Math.max(3, Math.min(o.maxRadial ?? 140, Math.round(nLaw)));
  const rCore = h * Math.sqrt(c / V);                       // r_f when the pattern freezes (t = h / V)
  const cone = hertzCone({ thickness: h, speed: V, ball: o.ball, glass: g });
  const rRing = cone.mid;
  const Kc = 1.5 * g.KIc;                                  // the drive at r_f: the frozen star's cracks run at the terminal
                                                           // speed (Freund's speed reaches it at K = 1.4 K_Ic)
  const tEnd = o.tEnd ?? 0.004;
  const u0 = -W / 2, u1 = W / 2, v0 = -H / 2, v1 = H / 2;
  // distance from the impact to the pane's edge along a direction
  const toEdge = (du, dv) => { let t = Infinity; if (du > 1e-12) t = Math.min(t, (u1 - iu) / du); if (du < -1e-12) t = Math.min(t, (u0 - iu) / du); if (dv > 1e-12) t = Math.min(t, (v1 - iv) / dv); if (dv < -1e-12) t = Math.min(t, (v0 - iv) / dv); return t; };
  // the bending stress profile of a centrally loaded plate (simply supported at a): hoop and radial
  const hoop = (r, a) => (1 + g.nu) * Math.log(a / r) + 1 - g.nu, radialS = (r, a) => (1 + g.nu) * Math.log(a / r);

  const cracks = [], segs = [];            // segs: [ax, ay, bx, by, crack, index of its end point in the crack]
  const cell = 0.01, grid = new Map(), gk = (x, y) => Math.floor((x - u0) / cell) * 4096 + Math.floor((y - v0) / cell);
  const addSeg = (cr, k) => {
    const P = cr.pts, ax = P[(k - 1) * 3], ay = P[(k - 1) * 3 + 1], bx = P[k * 3], by = P[k * 3 + 1], id = segs.length;
    segs.push([ax, ay, bx, by, cr.id, k]);
    const x0 = Math.floor((Math.min(ax, bx) - u0) / cell), x1 = Math.floor((Math.max(ax, bx) - u0) / cell), y0 = Math.floor((Math.min(ay, by) - v0) / cell), y1 = Math.floor((Math.max(ay, by) - v0) / cell);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) { const key = x * 4096 + y; let l = grid.get(key); if (!l) grid.set(key, (l = [])); l.push(id); }
  };
  const junctions = [];                    // [crack it ends on, segment end index, u, v, t]
  const q = heap();
  const events = [];
  let branches = 0, arrests = 0;
  const newCrack = (kind, u, v, t, du, dv, extra = {}) => {
    const cr = { id: cracks.length, kind, pts: [u, v, t], du, dv, end: 0, since: 0, len: 0, alive: true, reach: Math.hypot(u - iu, v - iv), ang: Math.atan2(v - iv, u - iu), ...extra };
    cracks.push(cr);
    q.push({ t, cr });
    return cr;
  };

  // the radial cracks of the frozen star, from the cone's ring, at jittered angles
  const phase = rnd() * Math.PI * 2;
  const starts = [];
  for (let k = 0; k < N0; k++) {
    const a = phase + (k + (rnd() - 0.5) * 0.7) * Math.PI * 2 / N0;
    starts.push(a);
  }
  starts.sort((x, y) => x - y);
  const t0 = h / g.vT;                     // the cone's ring crack runs through the thickness first
  for (const a of starts) newCrack('radial', iu + Math.cos(a) * rRing, iv + Math.sin(a) * rRing, t0, Math.cos(a), Math.sin(a), { start: a });
  events.push({ t: 0, kind: 'crack', u: iu, v: iv, speed: g.vT, count: N0 });

  // the sector of plate a radial tip relieves: half the angular gaps to the nearest radial cracks that reach as far
  const radials = () => cracks.filter(c => c.kind !== 'ring');
  const sector = (cr, r) => {
    let left = Math.PI, right = Math.PI;
    for (const o2 of radialList) {
      if (o2 === cr || o2.reach < 0.85 * r) continue;
      let d = o2.ang - cr.ang; d -= Math.round(d / (2 * Math.PI)) * 2 * Math.PI;
      if (d > 0) left = Math.min(left, d); else right = Math.min(right, -d);
    }
    return (left + right) / 2;
  };
  let radialList = radials();
  const dTheta0 = 2 * Math.PI / N0;

  // concentric rings: radii growing by a ratio (chosen 1.7, the spacing seen in struck windows), each opening when the
  // bending wave's front (r = (c h t)^1/2) passes it
  const rings = [];
  const ringRatio = o.ringRatio ?? 1.7, ringMax = o.rings ?? 6;
  for (let r = rCore * 1.25, k = 0; r < 0.92 * Math.min(W, H) / 2 + Math.hypot(iu, iv) * 0.5 && k < ringMax; r *= ringRatio, k++) rings.push({ r, t: r * r / (c * h), k });
  for (const ring of rings) q.push({ t: ring.t, ring });

  const advance = (cr, t) => {
    const P = cr.pts, n = P.length / 3, x = P[(n - 1) * 3], y = P[(n - 1) * 3 + 1];
    const ru = x - iu, rv = y - iv, r = Math.max(Math.hypot(ru, rv), 1e-6);
    let K;
    if (cr.kind === 'ring') K = cr.len > cr.maxLen ? 0 : cr.K;
    else if (r < rCore) K = Kc;
    else {
      const a = Math.max(1.1 * toEdge(ru / r, rv / r) + r, r * 1.02);
      K = Kc * (hoop(r, a) / hoop(rCore, a + rCore)) * Math.sqrt(r * sector(cr, r) / (rCore * dTheta0));
    }
    const v = crackSpeed(K, g);
    if (v <= 0) { cr.alive = false; cr.end = 1; arrests++; return; }
    // branching: at the branching constant, once the crack has run a few millimetres since it last split (chosen 6 mm:
    // a crack branches at the end of its mirror, not on top of the last branch)
    if (cr.kind !== 'ring' && K > g.KB && cr.since > 0.006 && cracks.length < maxCracks - 2) {
      const a = Math.max(1.1 * toEdge(ru / r, rv / r) + r, r * 1.02), ratio = Math.min(radialS(r, a) / hoop(r, a), 1);
      const half = branchAngle(ratio) * Math.PI / 360 * (0.35 + 0.3 * rnd());   // the branches' initial included angle, turning back along the stress
      cr.alive = false; cr.end = 3; branches++;
      for (const s of [-1, 1]) {
        const c2 = Math.cos(s * half), s2 = Math.sin(s * half);
        newCrack('branch', x, y, t, cr.du * c2 - cr.dv * s2, cr.du * s2 + cr.dv * c2, { parent: cr.id });
      }
      radialList = radials();
      events.push({ t, kind: 'crack', u: x, v: y, speed: v, count: 2 });
      return;
    }
    // the direction: a radial crack turns back along the radius (normal to the hoop stress, the larger principal stress),
    // a little uneven; a concentric one runs along its ring, between its start's tangent and the circle's
    let du = cr.du, dv = cr.dv;
    if (cr.kind === 'ring') {
      const tu = -rv / r * cr.sense, tv = ru / r * cr.sense;
      du = du * 0.82 + tu * 0.18; dv = dv * 0.82 + tv * 0.18;
    } else { du += (ru / r - du) * 0.12; dv += (rv / r - dv) * 0.12; }
    const wob = (rnd() - 0.5) * 0.09; du -= dv * wob; dv += du * wob;
    const l = Math.hypot(du, dv); du /= l; dv /= l;
    const step = ds * (0.8 + 0.4 * rnd());
    let nx = x + du * step, ny = y + dv * step, tn = t + step / v;
    // the first existing crack in the way (a T junction), or the pane's edge
    let best = -1, bs = 2;
    const x0 = Math.floor((Math.min(x, nx) - u0) / cell), x1 = Math.floor((Math.max(x, nx) - u0) / cell), y0 = Math.floor((Math.min(y, ny) - v0) / cell), y1 = Math.floor((Math.max(y, ny) - v0) / cell);
    for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) {
      const l2 = grid.get(gx * 4096 + gy); if (!l2) continue;
      for (const id of l2) {
        const S = segs[id];
        if (S[4] === cr.id && S[5] === n - 1) continue;                    // its own last segment
        if ((S[0] === x && S[1] === y) || (S[2] === x && S[3] === y)) continue;   // a segment from the same point (its siblings)
        const s = crossAt(x, y, nx, ny, S[0], S[1], S[2], S[3]);
        if (s >= 0 && s < bs) { bs = s; best = id; }
      }
    }
    let end = 0;
    if (best >= 0) {
      nx = x + (nx - x) * bs; ny = y + (ny - y) * bs; tn = t + step * bs / v;
      const S = segs[best]; junctions.push([S[4], S[5], nx, ny, tn]); end = 2;
    } else if (nx < u0 || nx > u1 || ny < v0 || ny > v1) {
      let s = 1;
      if (nx < u0) s = Math.min(s, (u0 - x) / (nx - x)); if (nx > u1) s = Math.min(s, (u1 - x) / (nx - x));
      if (ny < v0) s = Math.min(s, (v0 - y) / (ny - y)); if (ny > v1) s = Math.min(s, (v1 - y) / (ny - y));
      nx = x + (nx - x) * s; ny = y + (ny - y) * s; tn = t + step * s / v;
      nx = Math.min(Math.max(nx, u0), u1); ny = Math.min(Math.max(ny, v0), v1); end = 4;
    }
    P.push(nx, ny, tn);
    addSeg(cr, n);
    const moved = Math.hypot(nx - x, ny - y);
    cr.len += moved; cr.since += moved; cr.du = du; cr.dv = dv; cr.v = v; cr.K = cr.kind === 'ring' ? cr.K : K;
    cr.reach = Math.max(cr.reach, Math.hypot(nx - iu, ny - iv)); cr.ang = Math.atan2(ny - iv, nx - iu);
    if (end) { cr.alive = false; cr.end = end; return; }
    if (tn < tEnd) q.push({ t: tn, cr });
  };

  const openRing = ({ r, t, k }) => {
    // the radial cracks out past this radius, in order round the impact; an arc opens in some of the sectors between them
    // (fewer further out, where the reversed bending is weaker: chosen 0.85 x 0.8^k), and runs both ways to its neighbours
    const out = cracks.filter(cr => cr.kind !== 'ring' && cr.reach > r * 1.05).map(cr => {
      // the crack's angle where it crosses this radius
      const P = cr.pts; let a = cr.ang;
      for (let i = 1; i < P.length / 3; i++) { const r1 = Math.hypot(P[i * 3] - iu, P[i * 3 + 1] - iv); if (r1 >= r) { a = Math.atan2(P[i * 3 + 1] - iv, P[i * 3] - iu); break; } }
      return a;
    }).sort((x, y) => x - y);
    if (out.length < 2) return;
    for (let i = 0; i < out.length; i++) {
      const a0 = out[i], a1 = i + 1 < out.length ? out[i + 1] : out[0] + Math.PI * 2, gap = a1 - a0;
      if (gap * r < (o.ringMinGap ?? 0.008) || rnd() > (o.ringChance ?? 0.85) * Math.pow(o.ringFade ?? 0.8, k)) continue;
      const am = a0 + gap * (0.5 + (rnd() - 0.5) * 0.4), rr = r * (1 + (rnd() - 0.5) * 0.16);
      const x = iu + Math.cos(am) * rr, y = iv + Math.sin(am) * rr;
      if (x <= u0 || x >= u1 || y <= v0 || y >= v1) continue;
      const tu = -Math.sin(am), tv = Math.cos(am), tilt = (rnd() - 0.5) * 0.5;
      for (const s of [1, -1]) {
        const du = (tu + tilt * Math.cos(am)) * s, dv = (tv + tilt * Math.sin(am)) * s, l = Math.hypot(du, dv);
        newCrack('ring', x, y, t + rnd() * 2e-6, du / l, dv / l, { sense: s, K: 1.6 * g.KIc, maxLen: gap * rr * 1.4 });
      }
    }
    events.push({ t, kind: 'crack', u: iu + r, v: iv, speed: g.vT, count: 1 });
  };

  let processed = 0;
  while (q.size) {
    const e = q.pop();
    if (e.t > tEnd) break;
    if (e.ring) { openRing(e.ring); continue; }
    if (e.cr.alive) { advance(e.cr, e.t); processed++; if (processed % chunk === 0) yield processed; }
  }
  for (const cr of cracks) if (cr.alive) { cr.alive = false; cr.end = 1; }

  const net = { cracks, junctions, iu, iv, rRing, cone, N0, nLaw, rCore, W, H, h, starts };
  const { shards, plug, lines, graph } = yield* shardsFromNetworkJob(net, { rnd });
  // the crack front's measured speed: the furthest any tip has got, against time, over the first radials' run
  let vMax = 0; for (const cr of cracks) if (cr.v > vMax) vMax = cr.v;
  let lead = 0, leadT = 0;
  for (const cr of cracks) { const P = cr.pts; for (let i = 0; i < P.length / 3; i++) { const r = Math.hypot(P[i * 3] - iu, P[i * 3 + 1] - iv); if (P[i * 3 + 2] < 120e-6 && r > lead) { lead = r; leadT = P[i * 3 + 2]; } } }
  return {
    cracks, junctions, shards, plug, lines, graph, cone, N0, nLaw, rCore, events, impact: [iu, iv], width: W, height: H, thickness: h, speed: V,
    stats: { cracks: cracks.length, branches, arrests, events: processed, radial: N0, vMax, frontSpeed: leadT > t0 ? (lead - rRing) / (leadT - t0) : 0, cR, tLast: Math.max(...cracks.map(cr => cr.pts[cr.pts.length - 1])) },
  };
}

// The planar graph of the cracks, the pane's edge and the cone's ring -> its faces (the shards), the cone's plug (as
// wedges), and the crack lines to draw (with their times).
export function shardsFromNetwork(net, o = {}) { const it = shardsFromNetworkJob(net, o); let r = it.next(); while (!r.done) r = it.next(); return r.value; }

// the same, yielding between its stages and every few thousand items within them (a page's frames)
export function* shardsFromNetworkJob(net, { rnd = glassRandom(7), chunk = 4000 } = {}) {
  let work = 0; const tick = (n = 1) => (work += n) >= chunk ? (work = 0, true) : false;
  const { cracks, junctions, iu, iv, rRing, cone, W, H } = net;
  // polylines: every crack (with the junctions that end on it inserted), the edge, the ring
  const extra = new Map();   // crack id -> [[after point index, s along that segment, u, v, t]]
  for (const [cid, k, u, v, t] of junctions) {
    const P = cracks[cid].pts, ax = P[(k - 1) * 3], ay = P[(k - 1) * 3 + 1], bx = P[k * 3], by = P[k * 3 + 1];
    const L = Math.hypot(bx - ax, by - ay) || 1, s = Math.hypot(u - ax, v - ay) / L;
    // the junction's time on the crack it lands on is that crack's own time there (it was there first)
    const tOn = P[(k - 1) * 3 + 2] + (P[k * 3 + 2] - P[(k - 1) * 3 + 2]) * s;
    let l = extra.get(cid); if (!l) extra.set(cid, (l = [])); l.push([k - 1, s, u, v, Math.min(tOn, t)]);
  }
  const lines = [];
  const polylines = [];
  for (const cr of cracks) {
    if (tick(cr.pts.length / 3)) yield;
    const P = cr.pts, n = P.length / 3, ex = (extra.get(cr.id) ?? []).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const out = []; let e = 0;
    for (let i = 0; i < n; i++) {
      out.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
      while (e < ex.length && ex[e][0] === i) { out.push(ex[e][2], ex[e][3], ex[e][4]); e++; }
    }
    if (out.length >= 6) { polylines.push({ pts: out, kind: cr.kind }); lines.push({ pts: out, kind: cr.kind }); }
  }
  // the edge, with the points where cracks reach it, counter-clockwise from the bottom-left corner
  const u0 = -W / 2, u1 = W / 2, v0 = -H / 2, v1 = H / 2, onEdge = [];
  for (const cr of cracks) if (cr.end === 4) { const P = cr.pts, n = P.length / 3; onEdge.push([P[(n - 1) * 3], P[(n - 1) * 3 + 1], P[(n - 1) * 3 + 2]]); }
  const per = (u, v) => (Math.abs(v - v0) < 1e-9 ? u - u0 : Math.abs(u - u1) < 1e-9 ? W + (v - v0) : Math.abs(v - v1) < 1e-9 ? W + H + (u1 - u) : 2 * W + H + (v1 - v));
  const corners = [[u0, v0, 0], [u1, v0, 0], [u1, v1, 0], [u0, v1, 0]].map(p => [...p, per(p[0], p[1])]);
  const edgePts = [...corners, ...onEdge.map(p => [...p, per(p[0], p[1])])].sort((a, b) => a[3] - b[3]);
  const edge = []; for (const p of edgePts) edge.push(p[0], p[1], 0); edge.push(edgePts[0][0], edgePts[0][1], 0);
  polylines.push({ pts: edge, kind: 'edge' });
  // the ring: the radial cracks' starts and enough points between them to be round
  const ringPts = [];
  for (const cr of cracks) if (cr.start !== undefined) ringPts.push([cr.pts[0], cr.pts[1], cr.pts[2], Math.atan2(cr.pts[1] - iv, cr.pts[0] - iu)]);
  ringPts.sort((a, b) => a[3] - b[3]);
  const ring = [];
  for (let i = 0; i < ringPts.length; i++) {
    const a = ringPts[i], b = ringPts[(i + 1) % ringPts.length];
    ring.push(a[0], a[1], a[2]);
    let da = b[3] - a[3]; if (da <= 0) da += Math.PI * 2;
    const m = Math.floor(da / 0.25);
    for (let k = 1; k <= m; k++) { const t = a[3] + da * k / (m + 1); ring.push(iu + Math.cos(t) * rRing, iv + Math.sin(t) * rRing, a[2]); }
  }
  ring.push(ring[0], ring[1], ring[2]);
  polylines.push({ pts: ring, kind: 'cone' });   // (the cone's ring: its points are mapped to the cone's radii on each face)
  lines.push({ pts: ring, kind: 'cone' });

  // vertices by position, edges between consecutive points
  const vid = new Map(), VX = [], VY = [], VT = [], ringV = new Set();
  const idOf = (u, v, t) => {
    const key = Math.round(u * 1e8) + ',' + Math.round(v * 1e8);
    let i = vid.get(key);
    if (i === undefined) { i = VX.length; vid.set(key, i); VX.push(u); VY.push(v); VT.push(t); } else VT[i] = Math.min(VT[i], t);
    return i;
  };
  const adj = new Map(), addE = (a, b) => { if (a === b) return; (adj.get(a) ?? adj.set(a, new Set()).get(a)).add(b); (adj.get(b) ?? adj.set(b, new Set()).get(b)).add(a); };
  for (const pl of polylines) {
    if (tick(pl.pts.length / 3)) yield;
    let prev = -1;
    for (let i = 0; i < pl.pts.length / 3; i++) {
      const id = idOf(pl.pts[i * 3], pl.pts[i * 3 + 1], pl.pts[i * 3 + 2]);
      if (pl.kind === 'cone') ringV.add(id);
      if (prev >= 0) addE(prev, id);
      prev = id;
    }
  }
  // drop the dangling cracks (arrested tips) from the graph: they do not cut the pane
  const deg = v => adj.get(v)?.size ?? 0, stack = [...adj.keys()].filter(v => deg(v) === 1);
  while (stack.length) { const v = stack.pop(); if (deg(v) !== 1) continue; const [w] = adj.get(v); adj.get(v).delete(w); adj.get(w).delete(v); if (deg(w) === 1) stack.push(w); }
  // thin the long jagged chains between junctions (an edge's points within 0.15 mm of the chord through them go)
  const keep = new Set();
  for (const [v, s] of adj) if (s.size && s.size !== 2) keep.add(v);
  const seen = new Set(), ekey = (a, b) => (a < b ? a + ':' + b : b + ':' + a);
  const simple = new Map();
  yield;
  for (const a of keep) for (const b0 of adj.get(a)) {
    if (seen.has(ekey(a, b0))) continue;
    if (tick(8)) yield;
    const chain = [a]; let p = a, cur = b0;
    for (;;) { seen.add(ekey(p, cur)); chain.push(cur); if (keep.has(cur)) break; const nx = [...adj.get(cur)].find(w => w !== p); if (nx === undefined) break; p = cur; cur = nx; }
    // Douglas-Peucker
    const mark = new Uint8Array(chain.length); mark[0] = 1; mark[chain.length - 1] = 1;
    const dp = (i, j) => {
      let best = -1, bd = 0.00015;
      const ax = VX[chain[i]], ay = VY[chain[i]], bx = VX[chain[j]], by = VY[chain[j]], L = Math.hypot(bx - ax, by - ay) || 1e-12;
      for (let k = i + 1; k < j; k++) { const d = Math.abs((bx - ax) * (ay - VY[chain[k]]) - (ax - VX[chain[k]]) * (by - ay)) / L; if (d > bd) { bd = d; best = k; } }
      if (best >= 0) { mark[best] = 1; dp(i, best); dp(best, j); }
    };
    if (chain.length > 2) dp(0, chain.length - 1);
    let last = chain[0];
    for (let k = 1; k < chain.length; k++) if (mark[k]) { const w = chain[k]; (simple.get(last) ?? simple.set(last, new Set()).get(last)).add(w); (simple.get(w) ?? simple.set(w, new Set()).get(w)).add(last); last = w; }
  }
  // closed loops with no junction on them (a ring with no radial left) are kept as they are
  for (const [v, s] of adj) if (s.size === 2 && !seen.has(ekey(v, [...s][0]))) for (const w of s) { (simple.get(v) ?? simple.set(v, new Set()).get(v)).add(w); }
  // faces: at each vertex its edges in angle order; a face's next edge is the one just clockwise of the way back
  const order = new Map();
  for (const [v, s] of simple) order.set(v, [...s].sort((a, b) => Math.atan2(VY[a] - VY[v], VX[a] - VX[v]) - Math.atan2(VY[b] - VY[v], VX[b] - VX[v])));
  const used = new Set(), faces = [];
  yield;
  for (const [a, nb] of order) for (const b of nb) {
    if (used.has(a + '>' + b)) continue;
    if (tick(6)) yield;
    const loop = []; let u = a, v = b, guard = 0;
    while (!used.has(u + '>' + v) && guard++ < 100000) {
      used.add(u + '>' + v); loop.push(u);
      const o = order.get(v), i = o.indexOf(u), w = o[(i - 1 + o.length) % o.length];
      u = v; v = w;
    }
    if (loop.length >= 3) faces.push(loop);
  }
  // each face a polygon; the one inside the ring is the plug; the outer face (clockwise) is not a shard
  const rFront = cone.front, rBack = cone.back;
  const map = (id, side) => {
    if (!ringV.has(id)) return [VX[id], VY[id]];
    const du = VX[id] - iu, dv = VY[id] - iv, r = Math.hypot(du, dv) || 1, R = side > 0 ? rFront : rBack;
    return [iu + du / r * R, iv + dv / r * R];
  };
  const shards = [], plug = [];
  yield;
  for (const f of faces) {
    if (tick(f.length * 4)) yield;
    const flat = []; for (const id of f) flat.push(VX[id], VY[id]);
    const A = polyArea(flat);
    if (A <= 1e-9) continue;
    const allRing = f.every(id => ringV.has(id));
    const front = [], back = [], times = []; let t = 0;
    for (const id of f) { const a = map(id, 1), b = map(id, -1); front.push(a[0], a[1]); back.push(b[0], b[1]); times.push(VT[id]); t = Math.max(t, VT[id]); }
    if (allRing) {
      // the plug: wedges of the cone between its radial cracks, about 30 degrees each
      const ringIds = f, m = ringIds.length, per = Math.max(1, Math.round(m * 30 / 360));
      for (let s = 0; s < m; s += per) {
        const F = [iu, iv], B = [iu, iv], T = [VT[ringIds[s % m]]];
        for (let k = s; k <= Math.min(s + per, m); k++) { const id = ringIds[k % m], a = map(id, 1), b = map(id, -1); F.push(a[0], a[1]); B.push(b[0], b[1]); T.push(VT[id]); }
        plug.push({ front: F, back: B, times: T, area: (Math.abs(polyArea(F)) + Math.abs(polyArea(B))) / 2, c: polyCentroid(B), t: Math.max(...T), ring: true });
      }
      continue;
    }
    shards.push({ front, back, times, area: (Math.abs(polyArea(front)) + Math.abs(polyArea(back))) / 2, c: polyCentroid(flat), t, ring: f.some(id => ringV.has(id)) });
  }
  let E = 0; for (const s2 of simple.values()) E += s2.size;
  return { shards, plug, lines, graph: { V: simple.size, E: E / 2, F: faces.length } };
}

// Tempered glass: the pane diced into cells of the fragment size its stored stress gives (a Voronoi tessellation of
// jittered seeds a cell apart), each crack between two cells reached by the front from the breach at its measured speed.
const DICED = new Map();
export function temperedFracture(o) {
  const g = { ...SODA_LIME, ...o.glass }, W = o.width, H = o.height, [iu, iv] = o.impact ?? [0, 0];
  const { delta, U } = temperedFragmentSize({ surface: o.surface ?? 100e6, glass: g });
  const front = o.frontSpeed ?? 1466;
  const key = [W, H, delta, o.seed ?? 3].join(',');
  let diced = DICED.get(key);
  if (!diced) { diced = diceCells(W, H, delta, o.seed ?? 3); DICED.set(key, diced); if (DICED.size > 8) DICED.delete(DICED.keys().next().value); }
  const rnd = glassRandom((o.seed ?? 3) + 1000);
  // the front's times, from this breach
  const cells = diced.cells.map(d => {
    let far = 0; const times = new Array(d.poly.length / 2);
    for (let k = 0; k < d.poly.length; k += 2) { const r = Math.hypot(d.poly[k] - iu, d.poly[k + 1] - iv); times[k / 2] = r / front; far = Math.max(far, r); }
    return { poly: d.poly, area: d.area, c: d.c, gi: d.gi, gj: d.gj, times, t: far / front * (1 + (rnd() - 0.5) * 0.04), tNear: Math.hypot(d.c[0] - iu, d.c[1] - iv) / front };
  });
  return { cells, delta, U, front, nx: diced.nx, ny: diced.ny, impact: [iu, iv], width: W, height: H, thickness: o.thickness };
}

function diceCells(W, H, delta, seed) {
  const rnd = glassRandom(seed);
  // seeds: a jittered grid with one cell per fragment of area pi delta^2 / 4 (delta is the equivalent diameter)
  const s = Math.sqrt(Math.PI * delta * delta / 4), nx = Math.max(2, Math.round(W / s)), ny = Math.max(2, Math.round(H / s)), sx = W / nx, sy = H / ny;
  const S = new Float64Array(nx * ny * 2);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const k = j * nx + i; S[k * 2] = -W / 2 + (i + 0.5 + (rnd() - 0.5) * 0.8) * sx; S[k * 2 + 1] = -H / 2 + (j + 0.5 + (rnd() - 0.5) * 0.8) * sy; }
  const cells = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i, px = S[k * 2], py = S[k * 2 + 1];
    // the cell: the pane's rectangle clipped by the bisector with each neighbour two cells round
    let P = [[-W / 2, -H / 2], [W / 2, -H / 2], [W / 2, H / 2], [-W / 2, H / 2]].map(([x, y]) => [Math.min(Math.max(x, px - 3 * sx), px + 3 * sx), Math.min(Math.max(y, py - 3 * sy), py + 3 * sy)]);
    for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) {
      if (!a && !b) continue; const ii = i + a, jj = j + b; if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue;
      const m = jj * nx + ii, qx = S[m * 2], qy = S[m * 2 + 1], mx = (px + qx) / 2, my = (py + qy) / 2, dx = qx - px, dy = qy - py;
      const inside = p => (p[0] - mx) * dx + (p[1] - my) * dy <= 0, out = [];
      for (let e = 0; e < P.length; e++) {
        const A = P[e], B = P[(e + 1) % P.length], ia = inside(A), ib = inside(B);
        if (ia) out.push(A);
        if (ia !== ib) { const da = (A[0] - mx) * dx + (A[1] - my) * dy, db = (B[0] - mx) * dx + (B[1] - my) * dy, t = da / (da - db); out.push([A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t]); }
      }
      P = out; if (P.length < 3) break;
    }
    if (P.length < 3) continue;
    // (the front reaches the cell's far side last: the cell is free when every crack round it has formed)
    const poly = P.flat();
    cells.push({ poly, area: Math.abs(polyArea(poly)), c: polyCentroid(poly), gi: i, gj: j });
  }
  return { cells, nx, ny };
}

// EN 12150-1's count: the fewest crack-free particles in a 50 x 50 mm square over the pane, the square kept 100 mm from
// the impact and 25 mm from the edges (a particle partly inside counts as a half)
export function en12150Count(cells, { width, height, impact = [0, 0], square = 0.05, exclude = 0.1, band = 0.025, step = 0.01 }) {
  let fewest = Infinity, at = null;
  for (let y = -height / 2 + band; y + square <= height / 2 - band + 1e-9; y += step) for (let x = -width / 2 + band; x + square <= width / 2 - band + 1e-9; x += step) {
    // the square's nearest point to the impact must be 100 mm away
    const cx = Math.min(Math.max(impact[0], x), x + square), cy = Math.min(Math.max(impact[1], y), y + square);
    if (Math.hypot(cx - impact[0], cy - impact[1]) < exclude) continue;
    let n = 0;
    for (const c of cells) {
      if (c.c[0] < x - 0.02 || c.c[0] > x + square + 0.02 || c.c[1] < y - 0.02 || c.c[1] > y + square + 0.02) continue;
      let inn = 0, tot = 0; const P = c.poly;
      for (let i = 0; i < P.length; i += 2) { tot++; if (P[i] >= x && P[i] <= x + square && P[i + 1] >= y && P[i + 1] <= y + square) inn++; }
      if (inn === tot) n += 1; else if (inn > 0 || (c.c[0] >= x && c.c[0] <= x + square && c.c[1] >= y && c.c[1] <= y + square)) n += 0.5;
    }
    if (n < fewest) { fewest = n; at = [x, y]; }
  }
  return { count: fewest, at };
}

// ANSI Z97.1-2015's center-punch criterion: the 10 largest particles weigh no more than 6,452 mm^2 (10 in^2) of the pane
export function z97Largest(cells, { thickness, rho = SODA_LIME.rho }) {
  const top = cells.map(c => c.area).sort((a, b) => b - a).slice(0, 10), area = top.reduce((a, b) => a + b, 0);
  return { mass: area * thickness * rho, limit: 6.452e-3 * thickness * rho, area };
}
