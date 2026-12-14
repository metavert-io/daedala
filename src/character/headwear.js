// Hats and caps built to a head: the line round the head where a band sits, a six-panel cap (its panels puffed between
// their seams, a top button, eyelets, a curved bill with rows of stitching, the opening at the back over its strap) and a
// wide-brimmed felt hat (its crown creased down the middle, dented at the sides and pinched at the front, a band, a brim
// that curls up at the sides with its edge bound, a sweatband inside). Each is a mesh with its parts (for their looks), its
// seams and edges (for stitching, as character/tailor's seamField gives them) and how far above the band each point of
// the crown is (for sweat stains). Plain JavaScript, browser-safe, deterministic.
//
//   headBand(positions, { keep, eyeL, eyeR, front, back, clearance, samples }) -> band
//     the band's line round a head: the forehead `front` m above the eyes' centres (default 0.04), the back `back` m above
//     them (0.02), `clearance` m out from the skin (0.006, room for hair under it); band.radius(theta) (theta 0 at the front,
//     + toward the head's left), band.point(theta, h, out) (a point h m up the band's own up and out m beyond it),
//     band.centre, band.up (the band plane's normal, tilted back), band.frame(theta) -> { e (out), up }
//   capMesh(band, opts) -> mesh      a six-panel cap: opts { height, panels 6, bulge, bill: { width, span, curve, pitch,
//     thickness }, opening: { width, height, strap }, button, rings, segs }
//   hatMesh(band, opts) -> mesh      a wide-brimmed felt hat: opts { height, taper, fillet, crease: { depth, width },
//     dents: { depth, at, width }, pinch: { depth, at, width }, brim: { width, curl, dipFront, dipBack, thickness },
//     band: { height, proud }, binding, sweatband, rings, segs }; its parts felt, band, binding, sweatband and under (the
//     brim's underside)
//   mesh: { positions, normals, uvs (metres on the cloth), index, part (Uint8: the part's index into mesh.parts), seam
//     (Float32 x 4: signed distance to a seam, along it, distance to the nearest edge, rows), stain (Float32: metres above
//     the band's top on the crown, below 0 on the band and the sweatband, 1 elsewhere), parts (names), details (eyelets:
//     [{ kind: 'eyelet', at, normal, r, part }]), inside(p, margin) -> p pushed inside the crown (for hair under it),
//     proxies: [{ name, a, b, r }] (capsules in the same rest space, for keeping hands and arms off it: the crown as one,
//     a hat's brim as a ring of eight, a cap's bill as one), all from the same parameters as the mesh }
const TAU = Math.PI * 2;
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const nrm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export function headBand(positions, { keep = null, eyeL, eyeR, front = 0.04, back = 0.02, clearance = 0.006, samples = 64 } = {}) {
  const n = positions.length / 3, m = [(eyeL[0] + eyeR[0]) / 2, (eyeL[1] + eyeR[1]) / 2, (eyeL[2] + eyeR[2]) / 2];
  const pts = []; for (let i = 0; i < n; i++) if (!keep || keep(i)) pts.push([positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]]);
  // (the head's section at a height: its centre and its front and back)
  const section = (yAt, slab) => pts.filter(p => Math.abs(p[1] - yAt(p)) < slab && Math.hypot(p[0] - m[0], p[2] - (m[2] - 0.08)) < 0.16);
  let y0 = m[1] + (front + back) / 2, slope = 0;
  let sec = section(() => y0, 0.006);
  if (sec.length < 8) throw new Error('headBand: no head at the band\'s height (check eyeL, eyeR and keep)');
  let cz = sec.reduce((s, p) => s + p[2], 0) / sec.length, cx = sec.reduce((s, p) => s + p[0], 0) / sec.length;
  const zF = Math.max(...sec.map(p => p[2])), zB = Math.min(...sec.map(p => p[2]));
  slope = (front - back) / Math.max(0.05, zF - zB);               // front higher than the back
  const yAt = p => y0 + slope * (p[2] - cz);
  sec = section(yAt, 0.006);
  cz = sec.reduce((s, p) => s + p[2], 0) / sec.length; cx = sec.reduce((s, p) => s + p[0], 0) / sec.length;
  const centre = [cx, y0, cz], up = nrm([0, 1, -slope]);
  // (the section's radius in each direction: the furthest skin within the slab, out from the centre)
  const raw = new Float64Array(samples).fill(-1);
  for (const p of sec) {
    const dx = p[0] - cx, dz = p[2] - cz, th = Math.atan2(dx, dz), k = ((Math.round(th / TAU * samples) % samples) + samples) % samples;
    raw[k] = Math.max(raw[k], Math.hypot(dx, dz));
  }
  for (let k = 0; k < samples; k++) if (raw[k] < 0) { let a = k, b = k; while (raw[(a - 1 + samples) % samples] < 0 && a > k - samples) a--; while (raw[(b + 1) % samples] < 0 && b < k + samples) b++; const ra = raw[(a - 1 + samples) % samples], rb = raw[(b + 1) % samples]; raw[k] = ra > 0 && rb > 0 ? (ra + rb) / 2 : Math.max(ra, rb, 0.08); }
  // (smoothed to its first four harmonics, then out until it clears the skin everywhere)
  const R = new Float64Array(samples);
  for (let h = 0; h <= 4; h++) {
    let c = 0, s = 0; for (let k = 0; k < samples; k++) { const a = k / samples * TAU * h; c += raw[k] * Math.cos(a); s += raw[k] * Math.sin(a); }
    c *= (h ? 2 : 1) / samples; s *= (h ? 2 : 1) / samples;
    for (let k = 0; k < samples; k++) { const a = k / samples * TAU * h; R[k] += c * Math.cos(a) + s * Math.sin(a); }
  }
  let deficit = 0; for (let k = 0; k < samples; k++) deficit = Math.max(deficit, raw[k] - R[k]);
  for (let k = 0; k < samples; k++) R[k] += deficit + clearance;
  const radius = th => { const x = ((th / TAU * samples) % samples + samples) % samples, k = Math.floor(x), f = x - k; return R[k] * (1 - f) + R[(k + 1) % samples] * f; };
  const frame = th => { const e0 = [Math.sin(th), 0, Math.cos(th)], e = nrm(add(e0, up, -dot(e0, up))); return { e, up }; };
  const point = (th, h = 0, out = 0) => { const { e } = frame(th); return add(add(centre, e, radius(th) + out), up, h); };
  return { centre, up, slope, radius, frame, point, samples: Array.from(R), front, back };
}

// ---- mesh assembly
function builder() {
  const P = [], UV = [], PART = [], SEAM = [], STAIN = [], I = [];
  return {
    P, UV, PART, SEAM, STAIN, I,
    v(p, uv, part, seam = [1, 0, 1, 0], stain = 1) { P.push(...p); UV.push(...uv); PART.push(part); SEAM.push(...seam); STAIN.push(stain); return P.length / 3 - 1; },
    quad(a, b, c, d, flip = false) { if (flip) I.push(a, c, b, a, d, c); else I.push(a, b, c, a, c, d); },
    grid(rows, cols, at, { flip = false, wrapCols = false, skip = null } = {}) {
      // vertices rows x cols from at(r, c) -> index; quads between them (cols wrapping round when wrapCols)
      const id = []; for (let r = 0; r < rows; r++) { id.push([]); for (let c = 0; c < cols; c++) id[r].push(at(r, c)); }
      const cc = wrapCols ? cols : cols - 1;
      for (let r = 0; r < rows - 1; r++) for (let c = 0; c < cc; c++) {
        const c1 = (c + 1) % cols, q = [id[r][c], id[r][c1], id[r + 1][c1], id[r + 1][c]];
        if (skip && skip(r, c)) continue;
        this.quad(...q, flip);
      }
      return id;
    },
    done(parts, extra = {}) {
      const n = P.length / 3, normals = vertexNormals(P, I);
      return { positions: Float32Array.from(P), normals, uvs: Float32Array.from(UV), index: Uint32Array.from(I), part: Uint8Array.from(PART), seam: Float32Array.from(SEAM), stain: Float32Array.from(STAIN), parts, vertices: n, ...extra };
    },
  };
}
// smooth vertex normals, vertices at the same place (a closed ring's seam) sharing theirs
function vertexNormals(P, I) {
  const n = P.length / 3, N = new Float32Array(n * 3), key = i => `${Math.round(P[i * 3] * 1e5)},${Math.round(P[i * 3 + 1] * 1e5)},${Math.round(P[i * 3 + 2] * 1e5)}`;
  const acc = new Map();
  for (let t = 0; t < I.length; t += 3) {
    const [a, b, c] = [I[t], I[t + 1], I[t + 2]];
    const e1 = [P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]], e2 = [P[c * 3] - P[a * 3], P[c * 3 + 1] - P[a * 3 + 1], P[c * 3 + 2] - P[a * 3 + 2]];
    const f = cross(e1, e2);
    for (const v of [a, b, c]) { const k = key(v); const s = acc.get(k) ?? [0, 0, 0]; acc.set(k, add(s, f)); }
  }
  for (let i = 0; i < n; i++) { const s = nrm(acc.get(key(i)) ?? [0, 1, 0]); N[i * 3] = s[0]; N[i * 3 + 1] = s[1]; N[i * 3 + 2] = s[2]; }
  return N;
}

// ---- the cap
export function capMesh(band, {
  height = 0.1, panels = 6, bulge = 0.0035, rings = 26, segs = 120,
  bill = {}, opening = {}, button = 0.0085,
} = {}) {
  const B = { width: 0.072, span: 2.5, curve: 0.024, pitch: 0.16, thickness: 0.0032, ...bill };
  const O = { width: 0.078, height: 0.052, strap: 0.02, ...opening };
  const b = builder(), H = height, seamAng = TAU / panels;
  const pExp = th => 2.05 + 0.6 * Math.max(0, Math.cos(th));       // the front panels stand up straighter, the back rounder
  const prof = (th, s) => { const p = pExp(th), ph = s * Math.PI / 2, c = Math.cos(ph), si = Math.sin(ph); return { r: Math.pow(Math.max(0, c), 2 / p), h: H * Math.pow(Math.max(0, si), 2 / p) }; };
  const R = band.radius;
  // (the opening at the back: an arch over the strap; in metres round the band from the back's middle and up from it)
  const inArch = (a, h) => { const y = (h - O.strap) / O.height; return y >= 0 && y <= 1 && Math.abs(a) < (O.width / 2) * Math.sqrt(Math.max(0, 1 - y * y)); };
  const archDist = (a, h) => { let best = Infinity; for (let k = 0; k <= 64; k++) { const t = k / 64 * Math.PI, ea = Math.cos(t) * O.width / 2, eh = O.strap + Math.sin(t) * O.height; best = Math.min(best, Math.hypot(a - ea, h - eh)); } if (h >= O.strap - 0.002 && Math.abs(a) <= O.width / 2) best = Math.min(best, Math.abs(h - O.strap) + (inArch(a, h) ? 0 : 0)); return best; };
  // the crown: rings from the band up to the apex, panels puffed between their seams
  const crownAt = (th, s) => {
    const { r, h } = prof(th, s), d = Math.abs(wrap(th - Math.round(th / seamAng) * seamAng)), dm = d / (seamAng / 2);
    const puff = bulge * Math.pow(Math.sin(dm * Math.PI / 2), 2) * Math.sin(Math.PI * Math.min(1, s * 1.15)) - 0.0011 * Math.exp(-((d * R(th) * r / 0.0024) ** 2)) * Math.sin(Math.PI * s);
    const { e, up } = band.frame(th), rad = R(th) * r + puff;
    return add(add(band.centre, e, rad), up, h);
  };
  const tops = [];
  const crown = b.grid(rings + 1, segs + 1, (ri, c) => {
    const s = ri / rings * 0.985, th = c / segs * TAU, p = crownAt(th, s);
    const { r, h } = prof(th, s), rr = R(th) * r;
    // (seams: signed metres round from the nearest panel seam; a row of stitching each side)
    const k = Math.round(th / seamAng), dth = wrap(th - k * seamAng), sd = dth * rr;
    const a = wrap(th - Math.PI) * R(th), ed = h;
    const part = Math.abs(a) < O.width / 2 + 0.012 && h < O.strap ? 4 : 0;
    if (ri === rings) tops.push(p);
    // (each panel's cloth its own: across it from its middle (mirrored either side, so it is continuous at the seams),
    // up it along the meridian, so its weave runs straight in the panel)
    const pc = (Math.floor(th / seamAng) + 0.5) * seamAng, across = Math.abs(wrap(th - pc)) * rr;
    return b.v(p, [across, s * (H + R(th)) * 0.8], part, [Math.abs(sd) < 0.03 ? sd : 0.05, s * (H + 0.06), ed, -1], h - 0.03);
  }, { wrapCols: false, skip: (r, c) => { const th = (c + 0.5) / segs * TAU, s = (r + 0.5) / rings * 0.985, { h } = prof(th, s); return inArch(wrap(th - Math.PI) * R(th), h); } });
  // (the arch's edge made smooth: each vertex on it moved onto the arch's curve)
  {
    const used = new Set(b.I);
    for (let ri = 0; ri <= rings; ri++) for (let c = 0; c <= segs; c++) {
      const id = crown[ri][c]; if (!used.has(id)) continue;
      const th = c / segs * TAU, s = ri / rings * 0.985, { h } = prof(th, s), a = wrap(th - Math.PI) * R(th);
      if (archDist(a, h) > 0.006 || h < O.strap - 0.004) continue;
      // (the nearest point on the arch, then back to the crown's surface there)
      let best = null; for (let k = 0; k <= 128; k++) { const t = k / 128 * Math.PI, ea = Math.cos(t) * O.width / 2, eh = O.strap + Math.sin(t) * O.height, d = Math.hypot(a - ea, h - eh); if (!best || d < best.d) best = { d, ea, eh }; }
      if (!best || best.d > 0.006) continue;
      const th2 = Math.PI + best.ea / R(th), pE = pExp(th2), s2 = Math.asin(Math.min(1, Math.pow(Math.max(0, best.eh / H), pE / 2))) / (Math.PI / 2);
      const q = crownAt(th2, s2); b.P[id * 3] = q[0]; b.P[id * 3 + 1] = q[1]; b.P[id * 3 + 2] = q[2]; b.SEAM[id * 4 + 2] = 0;
    }
  }
  // the top button: a covered dome at the apex
  const apex = tops.reduce((s, p) => add(s, p, 1 / tops.length), [0, 0, 0]), up = band.up;
  b.grid(7, 25, (r, c) => {
    const ph = r / 6 * Math.PI / 2, th = c / 24 * TAU, e = [Math.sin(th), 0, Math.cos(th)], e2 = nrm(add(e, up, -dot(e, up)));
    const p = add(add(apex, e2, button * Math.cos(ph)), up, 0.0012 + button * 0.55 * Math.sin(ph));
    return b.v(p, [th * button, ph * button], 3, [0.05, 0, button * (1 - Math.cos(ph)) + 0.001, 0], 1);
  }, { flip: true });
  // the bill: a curved plate out from the band's front, top and underside joined round its edge
  const bill0 = b.P.length / 3, nU = 10, nT = 48, half = B.span / 2;
  const billAt = (th, u, side) => {
    const { e, up: U } = band.frame(th), base = add(band.point(th, 0.0015, 0.0008), U, 0);
    const fwd = nrm(add(add(band.frame(0).e.map(x => x * 0.68), e, 0.32), U, -Math.tan(B.pitch)));
    const w = B.width * Math.pow(Math.max(0, 1 - (th / half) ** 2), 0.55), x = u * w;
    const p = add(add(base, fwd, x), U, -B.curve * (th / half) ** 2 * Math.pow(u, 0.8) - side * B.thickness / 2);
    return { p, w };
  };
  // (round the profile: the underside from the band out, the edge, the top back in)
  const prof2 = [];
  for (let k = 0; k <= nU; k++) prof2.push([k / nU, 1]);
  for (let k = 1; k < 4; k++) prof2.push([1 + 0.0001 * k, 1 - k / 2]);
  for (let k = nU; k >= 0; k--) prof2.push([k / nU, -1]);
  b.grid(prof2.length, nT + 1, (r, c) => {
    const th = (c / nT - 0.5) * 2 * half * 0.999, [u, side] = prof2[r], { p, w } = billAt(th, Math.min(1, u), side);
    const edgeD = (1 - Math.min(1, u)) * w + (Math.abs(side) < 1 ? 0 : 0.0005);
    return b.v(p, [th * R(th), u * w], side > 0 ? 2 : 1, [0.05, th * R(0), edgeD, 0], 1);
  });
  void bill0;
  // eyelets: one a panel, three fifths of the way up
  const details = [];
  for (let k = 0; k < panels; k++) {
    const th = (k + 0.5) * seamAng, s = 0.6, p = crownAt(th, s), q1 = crownAt(th, s + 0.01), q2 = crownAt(th + 0.01, s);
    let nn = nrm(cross(sub(q2, p), sub(q1, p))); if (dot(nn, sub(p, band.centre)) < 0) nn = nn.map(x => -x);
    details.push({ kind: 'eyelet', at: p, normal: nn, r: 0.0027, part: 0 });
  }
  const inside = (p, margin = 0.002) => {
    const d = sub(p, band.centre), h = dot(d, up), hor = add(d, up, -h), th = Math.atan2(dot(hor, [1, 0, 0]), dot(hor, [0, 0, 1])), r = Math.hypot(...hor);
    if (h < -0.004) return p;
    // (above the crown's inside too: brought down under it, then in)
    const hh = Math.min(h, H - margin * 1.5), pE = pExp(th), s = Math.asin(Math.min(1, Math.pow(Math.max(0, hh / H), pE / 2))) / (Math.PI / 2), lim = Math.max(0.002, R(th) * prof(th, s).r - margin);
    return r > lim || hh < h ? add(add(band.centre, up, hh), hor, Math.min(1, lim / Math.max(r, 1e-6))) : p;
  };
  // (capsules for keeping hands off it: the crown, its axis from low in the band to under the button, as wide as the band
  // is round on average; the bill along its middle)
  const Ravg = [0, 1, 2, 3, 4, 5, 6, 7].reduce((a, k) => a + R(k / 8 * TAU), 0) / 8;
  const proxies = [
    { name: 'crown', a: add(band.centre, up, Math.min(0.02, H * 0.3)), b: add(band.centre, up, Math.max(H - Ravg * 0.8, H * 0.35)), r: Ravg * 0.92 },
    { name: 'bill', a: billAt(-half * 0.6, 0.5, 0).p, b: billAt(half * 0.6, 0.5, 0).p, r: B.thickness / 2 + 0.012 },
  ];
  return b.done(['crown', 'bill', 'under', 'button', 'strap'], { details, apex, inside, proxies, opening: { at: crownAt(Math.PI, (O.strap + O.height * 0.45) / H * 0.8), ...O } });
}

// ---- the hat
export function hatMesh(band, {
  height = 0.115, taper = 0.9, fillet = 0.024, rings = 34, segs = 128,
  crease = {}, dents = {}, pinch = {}, brim = {}, band: bandOpt = {}, binding = 0.009, sweatband = 0.035,
} = {}) {
  const C = { depth: 0.024, width: 0.026, ...crease }, D = { depth: 0.011, at: 0.62, width: 0.02, ...dents }, Pn = { depth: 0.017, at: 0.62, width: 0.32, ...pinch };
  const Br = { width: 0.085, curl: 0.032, dipFront: 0.011, dipBack: 0.007, thickness: 0.0045, ...brim }, Bd = { height: 0.026, proud: 0.0018, ...bandOpt };
  const b = builder(), up = band.up, R = band.radius, Hw = height - fillet;
  // the crown's profile, by arc length: the wall (tapering), the fillet, the top to the middle
  const profile = (th, s) => {
    const R0 = R(th), Rt = R0 * taper, Lw = Math.hypot(Hw, R0 - Rt), Lf = Math.PI * fillet / 2, Lt = Math.max(0.01, Rt - fillet), L = Lw + Lf + Lt, x = s * L;
    if (x <= Lw) { const t = x / Lw; return { r: R0 + (Rt - R0) * t, h: Hw * t, zone: 0, t }; }
    if (x <= Lw + Lf) { const a = (x - Lw) / fillet; return { r: Rt - fillet + fillet * Math.cos(a), h: Hw + fillet * Math.sin(a), zone: 1, t: a / (Math.PI / 2) }; }
    const t = (x - Lw - Lf) / Lt; return { r: (Rt - fillet) * (1 - t), h: height, zone: 2, t };
  };
  const crownAt = (th, s) => {
    const { r, h } = profile(th, s), { e } = band.frame(th);
    // the front pinch: the crown's front quarters pressed in, most toward the top
    const front = Math.max(0, Math.cos(th)), side = Math.abs(Math.sin(th));
    const pin = Pn.depth * Math.exp(-(((Math.abs(wrap(th)) - Pn.at) / Pn.width) ** 2)) * smooth(0.3 * height, height, h) * (front > 0 ? 1 : 0);
    let p = add(add(band.centre, e, r - pin), up, h);
    // the crease down the middle (front to back) and a dent either side of it, on the top and over the fillet
    const loc = sub(p, band.centre), x = dot(loc, [1, 0, 0]), z = dot(loc, nrm(cross([1, 0, 0], up)).map(v => -v));
    const Lz = R(0) * taper, along = Math.max(0, 1 - Math.pow(Math.abs(z) / (Lz * 1.05), 3));
    const hi = smooth(Hw * 0.75, height, h);
    const cr = C.depth * Math.exp(-((x / C.width) ** 2)) * along * hi * (1 - 0.25 * Math.max(0, -z / Lz));
    const dn = D.depth * Math.exp(-(((Math.abs(x) - D.at * R(Math.PI / 2) * taper) / D.width) ** 2)) * along * smooth(Hw * 0.6, height, h);
    p = add(p, up, -(cr + dn)); void front; void side;
    return { p, h, cr: cr + dn };
  };
  // crown
  const crownStart = b.P.length / 3;
  b.grid(rings + 1, segs + 1, (ri, c) => {
    const s = ri / rings, th = c / segs * TAU, { p, h, cr } = crownAt(th, s);
    return b.v(p, [th * R(th) * (1 - 0.6 * s), s * (height + R(th) * taper)], 0, [0.05, 0, Math.max(0, h), 0], h - Bd.height + cr * 0);
  }, { wrapCols: false, flip: true });
  void crownStart;
  // the band: a ribbon round the crown's foot, a little proud of it, with its top and bottom edges turned in
  const bandRows = [[-0.0006, -0.6], [0, 0], [Bd.height * 0.5, 0], [Bd.height, 0], [Bd.height + 0.0006, -0.6]];
  b.grid(bandRows.length, segs + 1, (r, c) => {
    const th = c / segs * TAU, [hh, inn] = bandRows[r], s = Math.max(0, hh) / Math.hypot(Hw, R(th) * (1 - taper)) * (Hw / (Hw + Math.PI * fillet / 2 + R(th) * taper)), { p } = crownAt(th, Math.min(0.2, s));
    const { e } = band.frame(th), q = add(add(p, e, Bd.proud * (1 + inn)), up, 0);
    return b.v(q, [th * R(th), hh], 1, [0.05, th * R(th), Math.min(Math.abs(hh), Math.abs(Bd.height - hh)), 0], hh - Bd.height);
  }, { flip: true });
  // the brim: underside from the crown out, round its edge, top back in; curled up at the sides, dipped at front and back
  const nU = 12, prof = [];
  for (let k = 0; k <= nU; k++) prof.push([k / nU, -1]);
  for (let k = 1; k < 4; k++) prof.push([1, -1 + k / 2]);
  for (let k = nU; k >= 0; k--) prof.push([k / nU, 1]);
  b.grid(prof.length, segs + 1, (r, c) => {
    const th = c / segs * TAU, [u, side] = prof[r], { e } = band.frame(th), W = Br.width;
    const front = Math.max(0, Math.cos(th)), back = Math.max(0, -Math.cos(th)), sn = Math.sin(th) ** 2;
    const lift = Br.curl * sn * Math.pow(u, 1.7) - Br.dipFront * front * front * u - Br.dipBack * back * back * u;
    const round = Math.abs(side) < 1 ? Math.sqrt(1 - side * side) * Br.thickness * 0.5 : 0;
    // (the underside half the thickness below the brim's middle, the top half above, round the edge in a half circle)
    const p = add(add(band.centre, e, R(th) - 0.001 + u * W + round), up, lift + side * Br.thickness * 0.5);
    const edgeD = (1 - u) * W + (Math.abs(side) < 1 ? 0 : 0.0003);
    // (its underside its own part: the felt there in the brim's own shade, matte)
    return b.v(p, [th * (R(th) + u * W), u * W], edgeD < binding ? 2 : side < 0 ? 4 : 0, [0.05, th * (R(th) + W), edgeD, 0], 1);
  }, { flip: false });
  // the sweatband: a leather strip inside the crown's foot
  b.grid(3, segs + 1, (r, c) => {
    const th = c / segs * TAU, hh = r / 2 * sweatband, { e } = band.frame(th), { p } = crownAt(th, 0);
    const q = add(add(p, e, -0.0016 - 0.002 * (r / 2)), up, hh);
    return b.v(q, [th * R(th), hh], 3, [0.05, th * R(th), Math.min(hh, sweatband - hh), 0], -0.005);
  }, { flip: false });
  const inside = (p, margin = 0.002) => {
    const d = sub(p, band.centre), h = dot(d, up), hor = add(d, up, -h), th = Math.atan2(dot(hor, [1, 0, 0]), dot(hor, [0, 0, 1])), r = Math.hypot(...hor);
    if (h < -0.004) return p;
    // (under the crease's floor too)
    const hh = Math.min(h, height - C.depth - margin * 1.5), lim = R(th) + (R(th) * taper - R(th)) * Math.min(1, Math.max(0, hh) / Hw) - margin;
    return r > lim || hh < h ? add(add(band.centre, up, hh), hor, Math.min(1, lim / Math.max(r, 1e-6))) : p;
  };
  // (capsules for keeping hands off it: the crown as one, the brim as a ring of eight round its middle)
  const Ravg = [0, 1, 2, 3, 4, 5, 6, 7].reduce((a, k) => a + R(k / 8 * TAU), 0) / 8;
  const brimAt = th => { const { e } = band.frame(th), u = 0.55, front = Math.max(0, Math.cos(th)), back = Math.max(0, -Math.cos(th)); return add(add(band.centre, e, R(th) + u * Br.width), up, Br.curl * Math.sin(th) ** 2 * Math.pow(u, 1.7) - Br.dipFront * front * front * u - Br.dipBack * back * back * u); };
  const proxies = [{ name: 'crown', a: add(band.centre, up, 0.02), b: add(band.centre, up, Math.max(0.03, height - Ravg * taper * 0.8)), r: Ravg * (1 + taper) / 2 }];
  for (let k = 0; k < 8; k++) proxies.push({ name: `brim${k}`, a: brimAt(k / 8 * TAU), b: brimAt((k + 1) / 8 * TAU), r: Br.thickness / 2 + 0.005 });
  return b.done(['felt', 'band', 'binding', 'sweatband', 'under'], { details: [], inside, proxies });
}
