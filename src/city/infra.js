// Bridges, tunnels, rail and quays. A bridge is chosen by its span and its age: masonry arches (many short spans) before
// industry; an iron or steel arch for a single span up to ~150 m in the age of iron and later; a beam (girder) bridge on
// piers for modern crossings; a suspension bridge for the longest. Its deck runs along the route's own grade-limited
// heights (route.js profile). Railways keep to their gradient (the same profile with a railway's grade) and go into
// tunnels where the ground stands too high: portals at each end, nothing drawn inside. Quays are walls along the shore.
// Browser-safe.
import { MAT } from './mesh.js';

// what to build over a gap: span (m) and the year it is built
export function bridgeType(span, year) {
  if (year < 1820) return span <= 400 ? 'masonry' : 'beam';
  if (year < 1950) return span <= 160 ? 'arch' : 'suspension';
  return span <= 280 ? 'beam' : 'suspension';
}

// The main cable of a suspension bridge: a parabola from tower top to tower top sagging `sag` at mid-span (the shape a
// cable takes under a deck's evenly spread weight). Returns y at distance x from the first tower.
export const cableY = (x, span, top, sag) => top - 4 * sag * (x / span) * (1 - x / span);
// the parabola's length (exact): for half-span a and sag f, 2 * (a/2) [sqrt(1 + k^2) + asinh(k) / k] with k = 4f/(2a)... in
// the usual form L = sqrt(s^2/4 + 4f^2) + s^2/(8f) asinh(4f/s)
export function cableLength(span, sag) { const s = span, f = sag; return Math.sqrt(s * s / 4 + 4 * f * f) + (s * s) / (8 * f) * Math.asinh(4 * f / s); }

// Draw a bridge along deck points [[x, y, z]] (the deck's top), width w. o: { type, ground (x, z) -> ground or bed height,
// water (x, z) -> level or null, year }. Returns { type, span, piers }.
export function addBridge(mb, deck, w, o = {}) {
  const n = deck.length, s = [0]; for (let i = 1; i < n; i++) s.push(s[i - 1] + Math.hypot(deck[i][0] - deck[i - 1][0], deck[i][2] - deck[i - 1][2]));
  const span = s[n - 1], type = o.type ?? bridgeType(span, o.year ?? 2000), ground = o.ground ?? (() => 0);
  const at = d => { let i = 0; while (i + 2 < n && s[i + 1] < d) i++; const t = Math.max(0, Math.min(1, (d - s[i]) / ((s[i + 1] - s[i]) || 1))); return [deck[i][0] + (deck[i + 1][0] - deck[i][0]) * t, deck[i][1] + (deck[i + 1][1] - deck[i][1]) * t, deck[i][2] + (deck[i + 1][2] - deck[i][2]) * t]; };
  const dirAt = d => { const a = at(Math.max(0, d - 1)), b = at(Math.min(span, d + 1)), l = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1; return [(b[0] - a[0]) / l, (b[2] - a[2]) / l]; };
  const thick = type === 'masonry' ? 1.2 : type === 'beam' ? 1.8 : 1.0;
  mb.set(type === 'masonry' ? MAT.plinth : MAT.paving); mb.ribbon(deck, w, { thickness: thick });
  // parapets
  mb.set(type === 'masonry' ? MAT.plinth : MAT.steel);
  for (const side of [1, -1]) {
    const line = deck.map((p, i) => { const [tx, tz] = dirAt(s[i]); return [p[0] - tz * side * (w / 2 - 0.15), p[1], p[2] + tx * side * (w / 2 - 0.15)]; });
    if (type === 'masonry') mb.ribbon(line.map(p => [p[0], p[1] + 1.0, p[2]]), 0.4, { thickness: 1.0 });
    else { mb.tube(line.map(p => [p[0], p[1] + 1.05, p[2]]), 0.05); }
  }
  let piers = 0;
  const pier = (d, wide = 1.6) => {
    const p = at(d), g = ground(p[0], p[2]) - 2, [tx, tz] = dirAt(d), ang = Math.atan2(tz, tx);
    if (type === 'masonry') { mb.set(MAT.plinth); mb.box(p[0], p[2], wide, w * 0.9, g, p[1] - thick, ang); piers++; return; }
    // two columns under the deck's edges (tapering a little as they rise), a crosshead under the beams
    mb.set(MAT.paving);
    const nx = -tz, nz = tx, off = w * 0.3, top = p[1] - thick, r = Math.min(1.6, 0.9 + (top - g) * 0.012);
    for (const side of [1, -1]) mb.cylinder(p[0] + nx * off * side, p[2] + nz * off * side, r, r * 0.8, g, top - 1.2, 8, false);
    mb.box(p[0], p[2], 2.2, w * 0.82, top - 1.4, top, ang); piers++;
  };
  if (type === 'masonry') {
    // arches of 12..22 m, each a semicircle (a segment where the deck is low) springing from piers
    const k = Math.max(1, Math.round(span / 18)), a = span / k;
    for (let j = 0; j <= k; j++) if (j > 0 && j < k) pier(j * a, 2.6);
    mb.set(MAT.plinth);
    for (let j = 0; j < k; j++) {
      const d0 = j * a, d1 = d0 + a, [tx, tz] = dirAt((d0 + d1) / 2), nx = -tz, nz = tx, top = at((d0 + d1) / 2)[1] - thick;
      const spring = Math.min(ground(at(d0)[0], at(d0)[2]), ground(at(d1)[0], at(d1)[2]), top - a / 2) , rise = Math.min(a / 2, top - spring - 0.5);
      if (rise < 0.5) continue;
      // the spandrel walls each side: from the arch's curve up to the deck
      const steps = 10;
      for (const side of [1, -1]) for (let q = 0; q < steps; q++) {
        const u0 = q / steps, u1 = (q + 1) / steps, y0 = spring + rise * Math.sin(Math.PI * u0), y1 = spring + rise * Math.sin(Math.PI * u1);
        const p0 = at(d0 + a * u0), p1 = at(d0 + a * u1), off = side * w / 2;
        mb.quad([p0[0] + nx * off, y0, p0[2] + nz * off], [p1[0] + nx * off, y1, p1[2] + nz * off], [p1[0] + nx * off, p1[1] - 0.01, p1[2] + nz * off], [p0[0] + nx * off, p0[1] - 0.01, p0[2] + nz * off], [[a * u0, 0], [a * u1, 0], [a * u1, 1], [a * u0, 1]], [nx * side, 0, nz * side]);
        // the arch's soffit
        if (side === 1) mb.quad([p0[0] + nx * w / 2, y0, p0[2] + nz * w / 2], [p0[0] - nx * w / 2, y0, p0[2] - nz * w / 2], [p1[0] - nx * w / 2, y1, p1[2] - nz * w / 2], [p1[0] + nx * w / 2, y1, p1[2] + nz * w / 2], [[0, a * u0], [w, a * u0], [w, a * u1], [0, a * u1]], [0, -1, 0]);
      }
    }
  } else if (type === 'beam') {
    const k = Math.max(1, Math.round(span / 45));
    for (let j = 1; j < k; j++) pier(j * span / k);
  } else if (type === 'arch') {
    // a steel arch over the whole span: two ribs, hangers down to the deck
    const rise = span * 0.18, base = at(0)[1] - thick;
    mb.set(MAT.steel);
    for (const side of [1, -1]) {
      const rib = []; for (let q = 0; q <= 24; q++) { const d = span * q / 24, p = at(d), [tx, tz] = dirAt(d); rib.push([p[0] - tz * side * w / 2, base + 4 * rise * (q / 24) * (1 - q / 24) + (p[1] - base) * 0, p[2] + tx * side * w / 2]); }
      mb.tube(rib, 0.45);
      for (let q = 2; q < 24; q += 2) { const p = rib[q], d = at(span * q / 24); if (p[1] > d[1] + 0.5) mb.tube([[p[0], d[1], p[2]], p], 0.05); }
    }
    pier(0.5, 3); pier(span - 0.5, 3);
  } else {
    // suspension: two towers at a fifth of the way in, main cables sagging a tenth of the main span, hangers every 10 m
    const t0 = span * 0.18, t1 = span * 0.82, main = t1 - t0, sag = main / 10, deckY = Math.max(at(t0)[1], at(t1)[1]), top = deckY + sag + 12;
    for (const d of [t0, t1]) {
      const p = at(d), [tx, tz] = dirAt(d), nx = -tz, nz = tx, g = ground(p[0], p[2]) - 2;
      mb.set(MAT.paving);
      for (const side of [1, -1]) mb.box(p[0] + nx * side * (w / 2 + 0.8), p[2] + nz * side * (w / 2 + 0.8), 2.4, 2.4, g, top + 2, Math.atan2(tz, tx));
      mb.box(p[0], p[2], 2.4, w + 4, top - 3, top - 1, Math.atan2(tz, tx));   // the portal beam
      piers++;
    }
    mb.set(MAT.steel);
    for (const side of [1, -1]) {
      const cable = [];
      for (let q = 0; q <= 40; q++) { const d = t0 + main * q / 40, p = at(d), [tx, tz] = dirAt(d); cable.push([p[0] - tz * side * (w / 2 + 0.8), cableY(d - t0, main, top, sag), p[2] + tx * side * (w / 2 + 0.8)]); }
      mb.tube(cable, 0.35);
      // back stays to the anchorages
      for (const [d, e] of [[t0, 0], [t1, span]]) { const p = at(d), q = at(e), [tx, tz] = dirAt(d); mb.tube([[p[0] - tz * side * (w / 2 + 0.8), top, p[2] + tx * side * (w / 2 + 0.8)], [q[0] - tz * side * (w / 2 + 0.8), q[1], q[2] + tx * side * (w / 2 + 0.8)]], 0.35); }
      for (let q = 1; q < 40; q++) { const c = cable[q], d = at(t0 + main * q / 40); mb.tube([[c[0], d[1], c[2]], c], 0.04); }
    }
    for (let j = 1; j < 6; j++) { const d = j < 3 ? t0 * j / 3 : t1 + (span - t1) * (j - 3) / 3; if (d > 0 && d < span) pier(d); }
  }
  return { type, span, piers };
}

// A railway's bed along 3D points (top of rail height): ballast shoulders, the rails (tubes) and a timber/concrete
// sleeper band for the shader. Tunnel runs (kind 2) are left out but for a portal at each mouth. kinds per point from the
// profile (0 ground, 1 bridge, 2 tunnel).
export function addTrack(mb, pts, kinds = null, { gauge = 1.435, tracks = 2, ground = null } = {}) {
  const runs = []; let cur = null;
  for (let i = 0; i < pts.length; i++) {
    const k = kinds ? kinds[i] : 0;
    if (k === 2) { if (cur) { cur.push(pts[i]); runs.push(cur); cur = null; } continue; }
    if (!cur) cur = i > 0 ? [pts[i - 1]] : [];
    cur.push(pts[i]);
  }
  if (cur && cur.length > 1) runs.push(cur);
  const bedW = 4.2 + (tracks - 1) * 4;
  for (const r of runs) {
    mb.set(MAT.gravel); mb.ribbon(r.map(p => [p[0], p[1] - 0.25, p[2]]), bedW, { thickness: 0.8, slope: 1.2 });
    mb.set(MAT.rail);
    for (let t = 0; t < tracks; t++) {
      const off = (t - (tracks - 1) / 2) * 4;
      for (const side of [-1, 1]) {
        const line = r.map((p, i) => { const a = r[Math.max(0, i - 1)], b = r[Math.min(r.length - 1, i + 1)], tx = b[0] - a[0], tz = b[2] - a[2], l = Math.hypot(tx, tz) || 1, nx = -tz / l, nz = tx / l, o2 = off + side * gauge / 2; return [p[0] + nx * o2, p[1] - 0.08, p[2] + nz * o2]; });
        mb.tube(line, 0.07);
      }
    }
  }
  // portals: a stone headwall where each tunnel run starts and ends: piers either side, the wall over the arch up into the
  // hillside, the spandrels filled round the arch, and the dark mouth set back inside it
  let portals = 0;
  for (let i = 1; i < pts.length; i++) {
    const k0 = kinds ? kinds[i - 1] : 0, k1 = kinds ? kinds[i] : 0;
    if ((k0 === 2) === (k1 === 2)) continue;
    const p = k1 === 2 ? pts[i - 1] : pts[i], q = k1 === 2 ? pts[i] : pts[i - 1], tx = q[0] - p[0], tz = q[2] - p[2], l = Math.hypot(tx, tz) || 1;
    const ux = tx / l, uz = tz / l, nx = -uz, nz = ux, y0 = p[1] - 1.2, R = bedW / 2 + 0.6, spring = y0 + 4.5, half = R + 3.2;
    const inner = [p[0] + ux * 14, p[2] + uz * 14], top = Math.max(spring + R + 2.5, ground ? ground(inner[0], inner[1]) + 1.5 : 0);
    const cx = p[0] + ux * 0.8, cz = p[2] + uz * 0.8, ang = Math.atan2(uz, ux);
    mb.set(MAT.plinth);
    // the piers, and the wall over the arch's crown
    for (const side of [1, -1]) { const m = (R + half) / 2; mb.box(cx + nx * side * m, cz + nz * side * m, 1.6, half - R, y0 - 2, top, ang); }
    mb.box(cx, cz, 1.6, 2 * R, spring + R, top, ang);
    // the spandrels: between the arch and the square it sits in, both faces
    const steps = 10, P = (a, r, y) => [cx + nx * Math.cos(a) * r, y, cz + nz * Math.cos(a) * r];
    for (let s2 = 0; s2 < steps; s2++) {
      const a0 = Math.PI * s2 / steps, a1 = Math.PI * (s2 + 1) / steps;
      for (const f of [-0.8, 0.8]) {
        const sh = v => [v[0] + ux * f, v[1], v[2] + uz * f];
        mb.quad(sh(P(a0, R, spring + Math.sin(a0) * R)), sh(P(a1, R, spring + Math.sin(a1) * R)), sh(P(a1, R, spring + R)), sh(P(a0, R, spring + R)), [[0, 0], [1, 0], [1, 1], [0, 1]], [ux * Math.sign(f), 0, uz * Math.sign(f)]);
      }
      // the arch's soffit (the stone ring's underside)
      mb.quad([...P(a0, R, spring + Math.sin(a0) * R)].map((v, k) => v + (k === 0 ? ux * 0.8 : k === 2 ? uz * 0.8 : 0)), [...P(a1, R, spring + Math.sin(a1) * R)].map((v, k) => v + (k === 0 ? ux * 0.8 : k === 2 ? uz * 0.8 : 0)), [...P(a1, R, spring + Math.sin(a1) * R)].map((v, k) => v - (k === 0 ? ux * 0.8 : k === 2 ? uz * 0.8 : 0)), [...P(a0, R, spring + Math.sin(a0) * R)].map((v, k) => v - (k === 0 ? ux * 0.8 : k === 2 ? uz * 0.8 : 0)), [[0, 0], [1, 0], [1, 1], [0, 1]], [0, -1, 0]);
    }
    // the dark inside: the opening's shape, three metres in
    mb.set(MAT.door);
    const d = 3, D = (a, r, y) => [cx + ux * d + nx * Math.cos(a) * r, y, cz + uz * d + nz * Math.cos(a) * r];
    mb.quad(D(0, R, y0 - 1), D(Math.PI, R, y0 - 1), D(Math.PI, R, spring), D(0, R, spring), [[0, 0], [1, 0], [1, 1], [0, 1]], [-ux, 0, -uz]);
    for (let s2 = 0; s2 < steps; s2++) { const a0 = Math.PI * s2 / steps, a1 = Math.PI * (s2 + 1) / steps; mb.tri(D(a0, R, spring + Math.sin(a0) * R), D(a1, R, spring + Math.sin(a1) * R), D(0, 0, spring), [[0, 0], [1, 0], [0.5, 1]], [-ux, 0, -uz]); }
    portals++;
  }
  return { runs: runs.length, portals };
}

// A quay wall along a shoreline polyline [[x, z]]: from the bed up to `top`, its face toward the water (side +1 left of
// the line's direction), and its top paved back `width` m. ground (x, z) -> bed height.
export function addQuay(mb, line, top, { width = 12, side = 1, ground = () => -6 } = {}) {
  const deck = line.map(([x, z]) => [x, top, z]);
  const back = line.map(([x, z], i) => { const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)], tx = b[0] - a[0], tz = b[1] - a[1], l = Math.hypot(tx, tz) || 1; return [x + tz / l * side * width / 2, top, z - tx / l * side * width / 2]; });
  mb.set(MAT.paving); mb.ribbon(back, width, { thickness: 0 });
  mb.set(MAT.plinth);
  for (let i = 0; i + 1 < deck.length; i++) {
    const a = deck[i], b = deck[i + 1], ga = ground(a[0], a[2]) - 1, gb = ground(b[0], b[2]) - 1, tx = b[0] - a[0], tz = b[2] - a[2];
    mb.quad([a[0], ga, a[2]], [b[0], gb, b[2]], [b[0], top, b[2]], [a[0], top, a[2]], [[0, 0], [1, 0], [1, 1], [0, 1]], [-tz * side, 0, tx * side]);
  }
}
