// Airfields: where a runway can go and the airspace it needs, how aircraft fly onto and off it, and the noise their tracks
// leave on the ground. Browser-safe, plain arrays, deterministic.
//
//   - the wind: `windRose({ toward, speed, spread })` (directions as a von Mises spread round the prevailing wind with a
//     uniform share for the weather's variety, speeds Weibull), `crosswindCoverage(heading, rose, limit)` (the share of the
//     time the crosswind component is within the limit: ICAO's usability factor), `bestHeading`;
//   - runways by ICAO Annex 14: `RUNWAY_CODES` (code 1-4 by length: the strip, the effective and local longitudinal grade
//     limits, the crosswind limit, the approach and take-off climb surfaces), `runwayProfile(ground, a, b)` (the graded
//     profile: the ground's long swells kept within the local grade limit, the whole within the effective one, with the
//     cut and fill it takes), `gradesOf`;
//   - the obstacle limitation surfaces: `surfaceLimit(rw, x, z)` (the lowest permitted height there from the approach and
//     take-off climb surfaces of both ends), `surfaceClearance(rw, { ground, obstacles })` (terrain and obstacles through
//     them, the worst named);
//   - siting: `siteRunway({ ground, length, rose, box | centres, allowed, cost, distance, obstacles })`: every centre and
//     every heading with the wind's coverage, graded, costed (earthworks, land, distance), then the cheapest whose surfaces
//     are clear;
//   - flight: `approachTrack(rw, ac, o)` (a lead-in through waypoints with coordinated turns, the 3 degree glide slope from
//     the final approach fix, the exponential flare to the touchdown sink rate, the rollout braking to the exit speed at the
//     first exit it can make, the exit and the taxi to the stand), `departureTrack(rw, ac, o)` (taxi, line-up, the take-off
//     roll with thrust falling off with speed, rotation, lift-off, the climb at the type's gradient, the turn on course at
//     a constant bank), `taxiTrack`, `sampleTrack(track, t)`; tracks are sampled every dt (x, y, z, heading, pitch, roll,
//     speed, phase);
//   - noise: `trackExposure(track, x, y, z, { lw })` (the sound exposure level: the source's power spread over the sphere,
//     atmospheric absorption, the lateral attenuation of sound grazing the ground, integrated over the pass),
//     `noiseGrid({ grid, movements })` (Lden: day, evening +5 dB and night +10 dB over 24 hours, on a grid), `ldenOf`.
//
// Frames: x east, z south (north is -z), y up. A heading is a compass angle in radians (0 north, PI/2 east); its direction
// [x, z] is [sin h, -cos h]. The wind is given as the way it blows (toward), as a world's climate gives it; aircraft take
// off and land into it. Distances in metres, speeds m/s, times s, levels dB.

const TAU = Math.PI * 2, DEG = Math.PI / 180, G = 9.81;
export const dirOf = h => [Math.sin(h), -Math.cos(h)];
export const headingOf = (dx, dz) => { const h = Math.atan2(dx, -dz); return h < 0 ? h + TAU : h; };
// a runway end's designator: the heading landing toward it, in tens of degrees (01-36)
export const designator = h => { const d = Math.round(((h / DEG) % 360 + 360) % 360 / 10); return String(d === 0 ? 36 : d).padStart(2, '0'); };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ------------------------------------------------------------------------------------------------------------ the wind
// A wind rose: [{ toward: [x, z], heading (compass, toward), speed, p }], the calm as one entry of speed 0.
export function windRose({ toward = [1, 0], speed = 5, spread = 0.7, uniform = 0.2, calm = 0.05, dirs = 36, speeds = 16, weibullK = 2 } = {}) {
  const a0 = Math.atan2(toward[1], toward[0]), kappa = 1 / Math.max(1e-3, spread * spread);
  const w = []; let sw = 0;
  for (let i = 0; i < dirs; i++) { const a = a0 + i / dirs * TAU, v = Math.exp(kappa * (Math.cos(a - a0) - 1)); w.push(v); sw += v; }
  // speeds: Weibull with the given mean
  const gamma1 = gammaFn(1 + 1 / weibullK), c = speed / gamma1, vmax = speed * 3.5, dv = vmax / speeds, F = v => 1 - Math.exp(-Math.pow(v / c, weibullK));
  const out = [{ toward: [0, 0], heading: 0, speed: 0, p: calm }];
  for (let i = 0; i < dirs; i++) {
    const a = a0 + i / dirs * TAU, pd = (1 - uniform) * w[i] / sw + uniform / dirs, t = [Math.cos(a), Math.sin(a)];
    for (let j = 0; j < speeds; j++) { const ps = F((j + 1) * dv) - F(j * dv) + (j === speeds - 1 ? 1 - F(vmax) : 0); out.push({ toward: t, heading: headingOf(t[0], t[1]), speed: (j + 0.5) * dv, p: (1 - calm) * pd * ps }); }
  }
  return out;
}
// Lanczos gamma (for the Weibull scale)
function gammaFn(z) {
  if (z < 0.5) return Math.PI / (Math.sin(Math.PI * z) * gammaFn(1 - z));
  const g = 7, p = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  z -= 1; let x = p[0]; for (let i = 1; i < g + 2; i++) x += p[i] / (z + i);
  const t = z + g + 0.5; return Math.sqrt(TAU) * Math.pow(t, z + 0.5) * Math.exp(-t) * x;
}
// the share of the time a runway on this heading (either end) has its crosswind component within `limit` (m/s)
export function crosswindCoverage(heading, rose, limit) {
  const r = dirOf(heading); let ok = 0, all = 0;
  for (const b of rose) { all += b.p; if (b.speed * Math.abs(b.toward[0] * r[1] - b.toward[1] * r[0]) <= limit + 1e-9) ok += b.p; }
  return ok / (all || 1);
}
// the heading (0..PI: a runway serves both ways) with the most coverage
export function bestHeading(rose, limit, step = DEG) {
  let best = 0, bc = -1;
  for (let h = 0; h < Math.PI; h += step) { const c = crosswindCoverage(h, rose, limit); if (c > bc + 1e-12) { bc = c; best = h; } }
  return { heading: best, coverage: bc };
}
// the end to land on and take off from with this wind (into it): the heading whose direction runs against the wind
export function intoWind(heading, toward) { const d = dirOf(heading); return d[0] * toward[0] + d[1] * toward[1] <= 0 ? heading : (heading + Math.PI) % TAU; }

// ------------------------------------------------------------------------------------------------------------ runways
// ICAO Annex 14 by code number (runway length): strip half-width either side of the centreline, the longitudinal grade
// limits (effective: (highest - lowest) / length; local: any part), the crosswind limit (m/s) for 95% usability, and the
// obstacle limitation surfaces: approach (inner edge width, its distance before the threshold, divergence each side,
// sections [length, slope]) and take-off climb (inner edge, its distance past the runway end, divergence, final width,
// length, slope). Non-instrument approaches; `PRECISION_APPROACH` for an instrument runway with an ILS (codes 3-4).
export const RUNWAY_CODES = {
  1: { strip: 30, effective: 0.02, local: 0.02, crosswind: 5.3, approach: { inner: 60, offset: 30, div: 0.10, sections: [[1600, 0.05]] }, takeoff: { inner: 60, offset: 30, div: 0.10, final: 380, length: 1600, slope: 0.05 } },
  2: { strip: 40, effective: 0.02, local: 0.02, crosswind: 5.3, approach: { inner: 80, offset: 60, div: 0.10, sections: [[2500, 0.04]] }, takeoff: { inner: 80, offset: 60, div: 0.10, final: 580, length: 2500, slope: 0.04 } },
  3: { strip: 75, effective: 0.01, local: 0.015, crosswind: 6.7, approach: { inner: 150, offset: 60, div: 0.10, sections: [[3000, 0.0333]] }, takeoff: { inner: 180, offset: 60, div: 0.125, final: 1200, length: 15000, slope: 0.02 } },
  4: { strip: 150, effective: 0.01, local: 0.0125, crosswind: 10.3, approach: { inner: 150, offset: 60, div: 0.10, sections: [[3000, 0.025]] }, takeoff: { inner: 180, offset: 60, div: 0.125, final: 1200, length: 15000, slope: 0.02 } },
};
export const PRECISION_APPROACH = { inner: 300, offset: 60, div: 0.15, sections: [[3000, 0.02], [3600, 0.025], [8400, 0]] };
export const codeOf = length => (length < 800 ? 1 : length < 1200 ? 2 : length < 1800 ? 3 : 4);
export const crosswindLimit = length => (length >= 1500 ? 10.3 : length >= 1200 ? 6.7 : 5.3);

// grades of a profile sampled every `step` metres: effective ((max - min) / length) and the steepest part
export function gradesOf(h, step) {
  let lo = Infinity, hi = -Infinity, local = 0;
  for (let i = 0; i < h.length; i++) { lo = Math.min(lo, h[i]); hi = Math.max(hi, h[i]); if (i) local = Math.max(local, Math.abs(h[i] - h[i - 1]) / step); }
  return { effective: (hi - lo) / Math.max(step, step * (h.length - 1)), local };
}
// The graded profile along a runway from a to b: the ground sampled every `step` m (averaged across `width`), smoothed
// over `window` m; its straight fit through the mean (the grade within `effective`), plus as much of the smoothed ground's
// swells as keeps every part within `local` and the whole within `effective`. Returns { s, ground, level, effective, local, cut, fill (m^3 over `width`), step }.
export function runwayProfile(ground, a, b, { step = 30, width = 60, window = 240, effective = 0.01, local = 0.0125 } = {}) {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(2, Math.round(L / step) + 1), ds = L / (n - 1);
  const u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], nrm = [-u[1], u[0]];
  const s = new Float64Array(n), g = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    s[i] = i * ds; let t = 0; const across = [-0.5, -0.25, 0, 0.25, 0.5];
    for (const f of across) t += ground(a[0] + u[0] * s[i] + nrm[0] * f * width, a[1] + u[1] * s[i] + nrm[1] * f * width);
    g[i] = t / across.length;
  }
  // smoothed
  // (past the ends the ground is reflected through the end point, so a steady grade is kept to the ends)
  const k = Math.max(0, Math.round(window / ds / 2)), p = new Float64Array(n), gx = j => (j < 0 ? 2 * g[0] - g[-j] : j > n - 1 ? 2 * g[n - 1] - g[2 * (n - 1) - j] : g[j]);
  for (let i = 0; i < n; i++) { let t = 0; for (let j = i - k; j <= i + k; j++) t += gx(clamp(j, -(n - 1), 2 * (n - 1))); p[i] = t / (2 * k + 1); }
  // the straight fit (least squares, its grade within the effective limit, through the mean: cut and fill balance), then
  // as much of the ground's swells over it as the local and effective limits allow
  let ms = 0, mg = 0; for (let i = 0; i < n; i++) { ms += s[i]; mg += p[i]; } ms /= n; mg /= n;
  let sxx = 0, sxy = 0; for (let i = 0; i < n; i++) { sxx += (s[i] - ms) ** 2; sxy += (s[i] - ms) * (p[i] - mg); }
  const slope = clamp(sxy / (sxx || 1), -effective * 0.98, effective * 0.98), line = i => mg + slope * (s[i] - ms);
  const blend = f => { const q = new Float64Array(n); for (let i = 0; i < n; i++) q[i] = line(i) + (p[i] - line(i)) * f; return q; };
  const ok = q => { const gq = gradesOf(q, ds); return gq.effective <= effective && gq.local <= local; };
  let f = 1, level = blend(1);
  if (!ok(level)) { let lo = 0, hi = 1; for (let it = 0; it < 30; it++) { const m = (lo + hi) / 2; if (ok(blend(m))) lo = m; else hi = m; } f = lo; level = blend(f); }
  let cut = 0, fill = 0; for (let i = 0; i < n; i++) { const d = level[i] - g[i], w = (i === 0 || i === n - 1 ? 0.5 : 1) * ds * width; if (d > 0) fill += d * w; else cut -= d * w; }
  const gr = gradesOf(level, ds);
  return { s: Array.from(s), ground: Array.from(g), level: Array.from(level), effective: gr.effective, local: gr.local, cut, fill, step: ds, flattened: 1 - f };
}
// the runway's elevation at a distance s from end a (its profile if it has one, else straight between its ends)
export function elevAlong(rw, s) {
  const P = rw.profile;
  if (P && P.level.length > 1) { const i = clamp(Math.floor(s / P.step), 0, P.level.length - 2), t = clamp((s - i * P.step) / P.step, 0, 1); return P.level[i] + (P.level[i + 1] - P.level[i]) * t; }
  const L = runwayLength(rw); return rw.ya + (rw.yb - rw.ya) * clamp(s / (L || 1), 0, 1);
}
export const runwayLength = rw => Math.hypot(rw.b[0] - rw.a[0], rw.b[1] - rw.a[1]);
const endsOf = rw => { const L = runwayLength(rw), u = [(rw.b[0] - rw.a[0]) / L, (rw.b[1] - rw.a[1]) / L]; return [{ name: 'a', p: rw.a, y: rw.ya ?? elevAlong(rw, 0), u: [-u[0], -u[1]] }, { name: 'b', p: rw.b, y: rw.yb ?? elevAlong(rw, L), u }]; };
// the approach surface over an end: the precision approach's where that end has one (rw.precision true, or 'a' or 'b')
const approachOf = (rw, C, E) => (rw.precision === true || rw.precision === E.name ? PRECISION_APPROACH : C.approach);

// ------------------------------------------------------------------------------------------------------------ surfaces
// The lowest permitted height at (x, z) from the approach and take-off climb surfaces off both ends of a runway { a, b, ya,
// yb, code, precision (true: both ends; 'a' or 'b': that end's approach) }, or +Infinity outside them. Each end: the approach to land over it and the climb of a take-off
// over it share its outward side; heights are from that end's elevation.
export function surfaceLimit(rw, x, z) {
  const C = RUNWAY_CODES[rw.code ?? codeOf(runwayLength(rw))], TO = C.takeoff;
  let lim = Infinity;
  for (const E of endsOf(rw)) {
    const AP = approachOf(rw, C, E);
    const dx = x - E.p[0], dz = z - E.p[1], s = dx * E.u[0] + dz * E.u[1], l = Math.abs(-dx * E.u[1] + dz * E.u[0]);
    // approach
    let sa = s - AP.offset;
    if (sa >= 0 && l <= AP.inner / 2 + sa * AP.div) {
      let h = 0, left = sa, total = 0;
      for (const [len, sl] of AP.sections) { total += len; const d = Math.min(left, len); h += d * sl; left -= d; if (left <= 0) break; }
      if (sa <= total) lim = Math.min(lim, E.y + h);
    }
    // take-off climb
    const st = s - TO.offset;
    if (st >= 0 && st <= TO.length && l <= Math.min(TO.inner / 2 + st * TO.div, TO.final / 2)) lim = Math.min(lim, E.y + st * TO.slope);
  }
  return lim;
}
// Terrain and obstacles through a runway's surfaces. ground(x, z); obstacles: [{ x, z, top }] or [{ poly: [[x, z]...], top }];
// inside(x, z) limits the terrain's samples (where the ground is known); reach caps how far out terrain is sampled.
// Returns { clear, worst: { kind, x, z, by, index? } | null, terrain: count, obstacles: count }.
// stop: return at the first penetration found (siting needs only clear or not); obstacles are tried first.
export function surfaceClearance(rw, { ground = null, obstacles = [], step = 40, across = 9, inside = null, reach = Infinity, tolerance = 0, stop = false } = {}) {
  const C = RUNWAY_CODES[rw.code ?? codeOf(runwayLength(rw))], TO = C.takeoff;
  let worst = null, nT = 0, nO = 0;
  const hit = (kind, x, z, by, index) => { if (!worst || by > worst.by) worst = { kind, x, z, by, index }; };
  for (let i = 0; i < obstacles.length; i++) {
    const o = obstacles[i];
    const pts = o.poly ? [...o.poly, o.poly.reduce((c, p) => [c[0] + p[0] / o.poly.length, c[1] + p[1] / o.poly.length], [0, 0])] : [[o.x, o.z]];
    let by = -Infinity, at = pts[0];
    for (const p of pts) { const b = o.top - surfaceLimit(rw, p[0], p[1]); if (b > by) { by = b; at = p; } }
    if (by > tolerance) { nO++; hit('obstacle', at[0], at[1], by, i); if (stop) return { clear: false, worst, terrain: nT, obstacles: nO }; }
  }
  if (ground) for (const E of endsOf(rw)) {
    const AP = approachOf(rw, C, E);
    const shapes = [{ off: AP.offset, len: Math.min(reach, AP.sections.reduce((t, q) => t + q[0], 0)), half: sa => AP.inner / 2 + sa * AP.div }, { off: TO.offset, len: Math.min(reach, TO.length), half: st => Math.min(TO.inner / 2 + st * TO.div, TO.final / 2) }];
    for (const S of shapes) {
      for (let q = 0; q <= S.len; q += step * (1 + q / 2500)) {
        const hw = S.half(q);
        for (let j = 0; j < across; j++) {
          const l = (j / (across - 1) - 0.5) * 2 * hw, x = E.p[0] + E.u[0] * (q + S.off) - E.u[1] * l, z = E.p[1] + E.u[1] * (q + S.off) + E.u[0] * l;
          if (inside && !inside(x, z)) continue;
          const by = ground(x, z) - surfaceLimit(rw, x, z);
          if (by > tolerance) { nT++; hit('terrain', x, z, by); if (stop) return { clear: false, worst, terrain: nT, obstacles: nO }; }
        }
      }
    }
  }
  return { clear: !worst, worst, terrain: nT, obstacles: nO };
}

// ------------------------------------------------------------------------------------------------------------ siting
// Where a runway of `length` can go: every centre (a grid over `box` at `step`, or the given `centres`) and every heading
// whose crosswind coverage meets `coverage`; each laid out, checked `allowed` along its strip, graded (runwayProfile),
// costed: earth moved x earthCost + the land's cost over the strip (cost(x, z) per m^2: what stands there) + distance(x,
// z) at the centre; then, cheapest first, the first `keep` whose surfaces are clear of terrain and obstacles. obstacles
// is an array or a function (site) -> array; with obstacleCost they are priced (each one through the surfaces adds it:
// bought and taken down) instead of refusing the site, and the checked candidates re-ranked. Returns { sites: [{ a, b, centre, heading, coverage, profile, ya, yb, code,
// precision, cost: { earth, land, distance, total }, clearance }], tried, headings }.
export function siteRunway({ ground, length, width = 45, rose, coverage = 0.95, code = codeOf(length), precision = false, box = null, centres = null, step = 200, headingStep = 5 * DEG, allowed = () => true, cost = () => 0, distance = () => 0, obstacles = [], obstacleCost = null, inside = null, reach = Infinity, earthCost = 1, keep = 3, check = 40, strip = null } = {}) {
  const C = RUNWAY_CODES[code], limit = crosswindLimit(length), stripW = strip ?? Math.min(C.strip * 2, width * 3);
  // headings with the wind
  let hs = [];
  for (let h = 0; h < Math.PI - 1e-9; h += headingStep) hs.push({ h, c: rose ? crosswindCoverage(h, rose, limit) : 1 });
  hs.sort((p, q) => q.c - p.c);
  const good = hs.filter(q => q.c >= coverage);
  hs = good.length ? good : hs.slice(0, 3);
  const pts = centres ?? (() => { const out = []; for (let z = box[1]; z <= box[3]; z += step) for (let x = box[0]; x <= box[2]; x += step) out.push([x, z]); return out; })();
  const cand = [];
  for (const c of pts) for (const { h, c: cov } of hs) {
    const u = dirOf(h), a = [c[0] - u[0] * length / 2, c[1] - u[1] * length / 2], b = [c[0] + u[0] * length / 2, c[1] + u[1] * length / 2], nrm = [-u[1], u[0]];
    let ok = true, land = 0;
    for (let s = 0; s <= length && ok; s += 50) for (const f of [-0.5, 0, 0.5]) {
      const x = a[0] + u[0] * s + nrm[0] * f * stripW, z = a[1] + u[1] * s + nrm[1] * f * stripW;
      if (!allowed(x, z)) { ok = false; break; }
      land += cost(x, z) * 50 * stripW / 3;
    }
    if (!ok) continue;
    const P = runwayProfile(ground, a, b, { width: stripW, effective: C.effective, local: C.local });
    const earth = (P.cut + P.fill) * earthCost, dist = distance(c[0], c[1]);
    // (among headings with the coverage, the better aligned with the wind is preferred: each point of coverage short of
    // all of it adds 4% to the cost)
    cand.push({ a, b, centre: c, heading: h, coverage: cov, profile: P, ya: P.level[0], yb: P.level[P.level.length - 1], code, precision, cost: { earth, land, distance: dist, total: (earth + land + dist) * (1 + 4 * (1 - cov)) } });
  }
  cand.sort((p, q) => p.cost.total - q.cost.total);
  const sites = [];
  if (obstacleCost !== null) {
    // obstacles priced, not refused (what stands in the surfaces is bought and taken down): terrain alone refuses a site;
    // the checked candidates re-ranked by their whole cost
    const checked = [];
    for (const s of cand.slice(0, check)) {
      const t = surfaceClearance(s, { ground, inside, reach, stop: true }); if (!t.clear) continue;
      const obs = typeof obstacles === 'function' ? obstacles(s) : obstacles, o = surfaceClearance(s, { obstacles: obs });
      s.clearance = { clear: true, obstacles: o.obstacles, worst: o.worst }; s.cost.obstacles = o.obstacles * obstacleCost; s.cost.total += s.cost.obstacles;
      checked.push(s);
    }
    checked.sort((p, q) => p.cost.total - q.cost.total);
    for (const s of checked) { if (sites.length >= keep) break; if (sites.some(t => Math.hypot(t.centre[0] - s.centre[0], t.centre[1] - s.centre[1]) < length * 0.25)) continue; sites.push(s); }
    return { sites, tried: cand.length, headings: hs.map(q => ({ heading: q.h, coverage: q.c })) };
  }
  for (const s of cand.slice(0, check)) {
    if (sites.length >= keep) break;
    // (not two picks at the same place)
    if (sites.some(t => Math.hypot(t.centre[0] - s.centre[0], t.centre[1] - s.centre[1]) < length * 0.25)) continue;
    const obs = typeof obstacles === 'function' ? obstacles(s) : obstacles;
    s.clearance = surfaceClearance(s, { ground, obstacles: obs, inside, reach, stop: true });
    if (s.clearance.clear) sites.push(s);
  }
  return { sites, tried: cand.length, headings: hs.map(q => ({ heading: q.h, coverage: q.c })) };
}

// ------------------------------------------------------------------------------------------------------------ flight
// An aircraft's performance (SI): approach speed, glide slope (deg), threshold crossing height, flare height, touchdown
// sink rate, rollout braking, exit and taxi speeds, rotation and lift-off speeds, take-off acceleration (a0 - k v^2), climb
// gradient and speed, the height of the turn on course and its bank, the attitudes; tailwheel types sit nose-up on the
// ground (groundPitch) until the tail comes up in the take-off roll.
export const AIRCRAFT = {
  vApp: 70, glide: 3, tch: 15, flareH: 9, sinkTD: 0.9, decel: 2.0, vExit: 15, vTaxi: 9, latAccel: 1.0, taxiAccel: 0.6,
  vR: 75, vLOF: 80, a0: 2.3, k: 6e-5, climb: 0.09, vClimb: 90, climbAccel: 0.35, turnAlt: 150, bank: 20,
  alphaApp: 5.5, alphaClimb: 8, rotateRate: 3, tailwheel: false, groundPitch: 0, wheelH: 0,
};
export const PHASE = { stand: 0, pushback: 1, taxi: 2, lineup: 3, roll: 4, rotate: 5, climb: 6, turn: 7, cruise: 8, approach: 9, final: 10, flare: 11, rollout: 12, exit: 13, water: 14 };
const PHASES = Object.keys(PHASE);
const STRIDE = 8;   // x, y, z, heading, pitch, roll, v, phase

class TrackWriter {
  constructor(dt) { this.dt = dt; this.a = []; this.events = {}; }
  push(x, y, z, h, pitch, roll, v, phase) { this.a.push(x, y, z, h, pitch, roll, v, PHASE[phase]); }
  get t() { return (this.a.length / STRIDE) * this.dt; }
  mark(name) { if (this.events[name] === undefined) this.events[name] = this.t; }
  out() { const data = Float32Array.from(this.a), n = data.length / STRIDE; return { dt: this.dt, n, duration: (n - 1) * this.dt, data, events: this.events }; }
}
// a polyline as distance-parameterised points with headings and curvature
function pathOf(pts) {
  const s = [0]; for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const L = s[s.length - 1];
  const at = d => {
    d = clamp(d, 0, L); let lo = 0, hi = s.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s[m] <= d) lo = m; else hi = m; }
    const t = (d - s[lo]) / ((s[hi] - s[lo]) || 1), p = pts[lo], q = pts[hi];
    return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, headingOf(q[0] - p[0], q[1] - p[1])];
  };
  return { s, L, at, pts };
}
// fillet a polyline's corners with arcs of radius r (as far as each corner's legs allow)
export function fillet(pts, r, seg = 2) {
  if (pts.length < 3 || r <= 0) return pts.map(p => [p[0], p[1]]);
  const out = [[pts[0][0], pts[0][1]]];
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i - 1], q = pts[i], n = pts[i + 1];
    const d1 = [q[0] - p[0], q[1] - p[1]], d2 = [n[0] - q[0], n[1] - q[1]], l1 = Math.hypot(...d1), l2 = Math.hypot(...d2);
    if (l1 < 1e-6 || l2 < 1e-6) continue;
    const u1 = [d1[0] / l1, d1[1] / l1], u2 = [d2[0] / l2, d2[1] / l2], cr = u1[0] * u2[1] - u1[1] * u2[0], dot = clamp(u1[0] * u2[0] + u1[1] * u2[1], -1, 1), turn = Math.acos(dot);
    if (turn < 1e-3) { out.push([q[0], q[1]]); continue; }
    const t = Math.min(r * Math.tan(turn / 2), l1 * 0.5, l2 * 0.5), rr = t / Math.tan(turn / 2);
    const A = [q[0] - u1[0] * t, q[1] - u1[1] * t], side = cr > 0 ? 1 : -1, nA = [-u1[1] * side, u1[0] * side], O = [A[0] + nA[0] * rr, A[1] + nA[1] * rr];
    const a0 = Math.atan2(A[1] - O[1], A[0] - O[0]), steps = Math.max(2, Math.ceil(turn * rr / seg));
    for (let k = 0; k <= steps; k++) { const a = a0 + side * turn * k / steps; out.push([O[0] + Math.cos(a) * rr, O[1] + Math.sin(a) * rr]); }
  }
  out.push([pts[pts.length - 1][0], pts[pts.length - 1][1]]);
  return out;
}
// speeds along a ground path: each point's limit from its curvature (sqrt(latAccel R)), then accelerations and braking
// within limits, from v0 to v1
function speedProfile(P, { v, latAccel, accel, decel, v0, v1 }) {
  const n = P.pts.length, vm = new Float64Array(n).fill(v);
  for (let i = 1; i < n - 1; i++) {
    const a = P.pts[i - 1], b = P.pts[i], c = P.pts[i + 1], h1 = headingOf(b[0] - a[0], b[1] - a[1]), h2 = headingOf(c[0] - b[0], c[1] - b[1]);
    let dh = Math.abs(((h2 - h1 + 3 * Math.PI) % TAU) - Math.PI); const ds = (P.s[i + 1] - P.s[i - 1]) / 2;
    if (dh > 1e-4 && ds > 1e-6) vm[i] = Math.min(v, Math.sqrt(latAccel * ds / dh));
  }
  vm[0] = Math.min(vm[0], v0); vm[n - 1] = Math.min(vm[n - 1], v1);
  for (let i = 1; i < n; i++) vm[i] = Math.min(vm[i], Math.sqrt(vm[i - 1] ** 2 + 2 * accel * (P.s[i] - P.s[i - 1])));
  for (let i = n - 2; i >= 0; i--) vm[i] = Math.min(vm[i], Math.sqrt(vm[i + 1] ** 2 + 2 * decel * (P.s[i + 1] - P.s[i])));
  return vm;
}
// a ground path driven at the speed profile, written every dt (y from height(x, z)); ends at rest if v1 = 0
function driveGround(W, pts, { v, latAccel, accel, decel, v0 = 0, v1 = 0, height, phase, pitch = () => 0, reverse = false, endHeading = null }) {
  if (pts.length < 2) return;
  const P = pathOf(pts), vm = speedProfile(P, { v, latAccel, accel, decel, v0, v1 }), dt = W.dt;
  let d = 0, i = 0, vel = Math.max(v0, 0.5);
  const vAt = dd => { while (i < P.s.length - 2 && P.s[i + 1] < dd) i++; const t = (dd - P.s[i]) / ((P.s[i + 1] - P.s[i]) || 1); return vm[i] + (vm[i + 1] - vm[i]) * clamp(t, 0, 1); };
  let guard = 0;
  while (d < P.L - 1e-3 && guard++ < 100000) {
    const p = P.at(d), h = reverse ? (p[2] + Math.PI) % TAU : p[2];
    W.push(p[0], height(p[0], p[1]), p[1], h, pitch(vel), 0, reverse ? -vel : vel, phase);
    const target = Math.max(0.6, vAt(d));
    vel = target > vel ? Math.min(target, vel + accel * dt) : Math.max(target, vel - decel * dt);
    d += vel * dt;
  }
  const p = P.at(P.L); W.push(p[0], height(p[0], p[1]), p[1], endHeading ?? (reverse ? (p[2] + Math.PI) % TAU : p[2]), pitch(0), 0, v1, phase);
}
// a 3D path in the air through waypoints [x, z, y] with coordinated turns (fillets of the bank's radius), at speed v,
// climbing or descending linearly between waypoints' heights
function flyPath(W, wps, { v, bank, phase, alpha }) {
  if (wps.length < 2) return;
  const R = v * v / (G * Math.tan(bank * DEG)), flat = fillet(wps.map(p => [p[0], p[1]]), R, Math.max(4, v * W.dt * 0.5)), P = pathOf(flat);
  // heights by the waypoints' share of the way
  const wpS = [0]; for (let i = 1; i < wps.length; i++) wpS.push(wpS[i - 1] + Math.hypot(wps[i][0] - wps[i - 1][0], wps[i][1] - wps[i - 1][1]));
  const k = P.L / (wpS[wpS.length - 1] || 1), yAt = d => { const dd = d / k; let j = 0; while (j < wpS.length - 2 && wpS[j + 1] < dd) j++; const t = clamp((dd - wpS[j]) / ((wpS[j + 1] - wpS[j]) || 1), 0, 1); return wps[j][2] + (wps[j + 1][2] - wps[j][2]) * t; };
  let prevH = null;
  for (let d = 0; d < P.L; d += v * W.dt) {
    const p = P.at(d), q = P.at(Math.min(P.L, d + v * W.dt)), y = yAt(d), y2 = yAt(Math.min(P.L, d + v * W.dt));
    const gamma = Math.atan2(y2 - y, Math.max(1e-6, Math.hypot(q[0] - p[0], q[1] - p[1])));
    let dh = prevH === null ? 0 : ((p[2] - prevH + 3 * Math.PI) % TAU) - Math.PI; prevH = p[2];
    const roll = Math.atan(v * (dh / W.dt) / G);
    W.push(p[0], y, p[1], p[2], gamma + alpha * DEG, clamp(roll, -bank * DEG * 1.05, bank * DEG * 1.05), v, phase);
  }
}
// Arrival onto a runway. rw: { a, b, ya, yb, profile? }; land: 'a' (touch down from end a toward b) or 'b'. o: { lead:
// [[x, z, y]...] waypoints before the final approach fix (a circuit, a turn onto final), final (m: the fix's distance from
// the threshold), threshold (m: a displaced threshold's distance in from the end), exits: [s from the threshold where an
// exit leaves the centreline], taxi: (exitS) -> [[x, z]...] from that exit's point on the centreline to the stand, standHeading,
// ground(x, z) for the taxi's height, dt }. Returns a track ({ dt, n, duration, data (stride 8), events: { faf, threshold,
// flare, touchdown, vacate, stand } }) and the exit used.
export function approachTrack(rw, ac0, o = {}) {
  const ac = { ...AIRCRAFT, ...ac0 }, dt = o.dt ?? 0.5, W = new TrackWriter(dt);
  const L = runwayLength(rw), fromA = (o.land ?? 'a') === 'a', T0 = o.threshold ?? 0;
  const u0 = [(rw.b[0] - rw.a[0]) / L, (rw.b[1] - rw.a[1]) / L], u = fromA ? u0 : [-u0[0], -u0[1]], E = fromA ? rw.a : rw.b;
  const sOf = s => (fromA ? T0 + s : L - T0 - s), elev = s => elevAlong(rw, clamp(sOf(s), 0, L)), hdg = headingOf(u[0], u[1]);
  const tanG = Math.tan(ac.glide * DEG), thr = [E[0] + u[0] * T0, E[1] + u[1] * T0], yT = elev(0);
  const P = s => [thr[0] + u[0] * s, thr[1] + u[1] * s];
  const fin = o.final ?? 8000, faf = P(-fin), yFaf = yT + ac.tch + fin * tanG;
  // lead-in to the fix (a circuit or a turn onto final), at the approach speed
  if (o.lead?.length) { flyPath(W, [...o.lead, [faf[0] - u[0] * 1, faf[1] - u[1] * 1, yFaf], [faf[0], faf[1], yFaf]], { v: ac.vApp * 1.05, bank: ac.bank, phase: 'approach', alpha: ac.alphaApp - ac.glide }); }
  W.mark('faf');
  // the glide slope: a straight line in space, tch over the threshold, down to the flare height over the runway below
  let s = -fin, v = ac.vApp, yAbs = yT + ac.tch + fin * tanG;
  for (let guard0 = 0; guard0 < 20000; guard0++) {
    yAbs = yT + ac.tch - s * tanG;
    if (s > -400 && yAbs - elev(Math.max(0, s)) <= ac.flareH) break;
    const p = P(s); if (s >= 0) W.mark('threshold'); W.push(p[0], yAbs, p[1], hdg, (ac.alphaApp - ac.glide) * DEG, 0, v, 'final'); s += v * dt;
  }
  W.mark('threshold');
  // the flare: the sink rate decays exponentially (dh/dt = -k (h + h0)) to the touchdown sink rate at h = 0; speed bleeds off
  W.mark('flare');
  let h = yAbs - elev(Math.max(0, s));
  const k = Math.max(0.05, (v * tanG - ac.sinkTD) / Math.max(0.5, h)), h0 = v * tanG / k - h, vTD = ac.vApp * 0.95;
  let pitch = (ac.alphaApp - ac.glide) * DEG, guard = 0;
  const pitchFlare = (ac.alphaApp - ac.glide + 3.5) * DEG;
  while (h > 0 && guard++ < 1000) {
    const p = P(s); W.push(p[0], elev(s) + h, p[1], hdg, pitch, 0, v, 'flare');
    const hd = -k * (h + h0); h += hd * dt; s += v * dt; v = Math.max(vTD, v - 0.8 * dt);
    pitch = Math.min(pitchFlare, pitch + 1.5 * DEG * dt);
  }
  const sTD = s; W.mark('touchdown');
  // the rollout: braking to the exit speed at the first exit it can make (no harder than the type's braking)
  const exits = (o.exits ?? [L - 2 * T0 - 100]).slice().sort((p, q) => p - q);
  const need = sTD + (v * v - ac.vExit * ac.vExit) / (2 * ac.decel);
  const exitS = exits.find(e => e >= need) ?? exits[exits.length - 1];
  const decel = Math.max(0.3, (v * v - ac.vExit * ac.vExit) / (2 * Math.max(10, exitS - sTD)));
  // (tailwheel types keep their tail up at first, then settle onto it; nosewheel types derotate in a couple of seconds)
  const groundPitch = ac.tailwheel ? ac.groundPitch * DEG : 0;
  let tRoll = 0;
  while (s < exitS && guard++ < 5000) {
    const p = P(s), pt = ac.tailwheel ? groundPitch * clamp(1 - (v - ac.vExit) / (vTD - ac.vExit), 0, 1) : pitch * Math.max(0, 1 - tRoll / 3);
    W.push(p[0], elev(s), p[1], hdg, pt, 0, v, 'rollout');
    v = Math.max(ac.vExit, v - decel * dt); s += v * dt; tRoll += dt;
  }
  W.mark('vacate');
  // the exit and the taxi to the stand
  const gr = o.ground ?? ((x, z) => elev(clamp(((x - thr[0]) * u[0] + (z - thr[1]) * u[1]), 0, L)));
  const path = o.taxi ? o.taxi(exitS) : [P(exitS), P(exitS + 200)];
  driveGround(W, [P(Math.min(s, exitS)), ...path.slice(path.length && Math.hypot(path[0][0] - P(exitS)[0], path[0][1] - P(exitS)[1]) < 1 ? 1 : 0)], { v: ac.vTaxi, latAccel: ac.latAccel, accel: ac.taxiAccel, decel: 1.2, v0: ac.vExit, v1: 0, height: gr, phase: 'taxi', pitch: () => groundPitch, endHeading: o.standHeading ?? null });
  W.mark('stand');
  const out = W.out(); out.exit = exitS; out.touchdownS = sTD; out.landing = fromA ? 'a' : 'b'; out.heading = hdg;
  return out;
}
// Departure from a runway: taxi from the stand (o.pushback: metres pushed back first, o.taxi: [[x, z]...] to the
// holding point), line up at o.lineup (s from the departure end), roll with a = a0 - k v^2, rotate at vR (pitch up at
// rotateRate), lift off at vLOF, climb at the type's gradient accelerating to vClimb, turn at turnAlt onto o.course
// (compass heading) at the type's bank, then on until o.until metres from the runway's far end (or o.duration s).
// o.from: 'a' (roll from end a toward b) or 'b'.
export function departureTrack(rw, ac0, o = {}) {
  const ac = { ...AIRCRAFT, ...ac0 }, dt = o.dt ?? 0.5, W = new TrackWriter(dt);
  const L = runwayLength(rw), fromA = (o.from ?? 'a') === 'a';
  const u0 = [(rw.b[0] - rw.a[0]) / L, (rw.b[1] - rw.a[1]) / L], u = fromA ? u0 : [-u0[0], -u0[1]], E = fromA ? rw.a : rw.b;
  const sOf = s => (fromA ? s : L - s), elev = s => elevAlong(rw, clamp(sOf(s), 0, L)), hdg = headingOf(u[0], u[1]);
  const P = s => [E[0] + u[0] * s, E[1] + u[1] * s], s0 = o.lineup ?? 0;
  const groundPitch = ac.tailwheel ? ac.groundPitch * DEG : 0;
  const gr = o.ground ?? ((x, z) => elev(clamp(((x - E[0]) * u[0] + (z - E[1]) * u[1]), 0, L)));
  // pushback and taxi to the holding point, then onto the runway
  // (o.pushback: metres straight back from o.stand [x, z, heading], or a path [[x, z]...] driven in reverse, the nose
  // trailing; then a pause while the tug lets go)
  if (o.pushback) {
    const pts = Array.isArray(o.pushback) ? o.pushback : (() => { const st = o.stand; return [[st[0], st[1]], [st[0] - Math.sin(st[2]) * o.pushback, st[1] + Math.cos(st[2]) * o.pushback]]; })();
    driveGround(W, pts, { v: 1.4, latAccel: 0.3, accel: 0.3, decel: 0.3, v0: 0, v1: 0, height: gr, phase: 'pushback', pitch: () => groundPitch, reverse: true });
    for (let k = 0; k < (o.pause ?? 20) / dt; k++) { const p = W.a.slice(-STRIDE); W.push(p[0], p[1], p[2], p[3], p[4], 0, 0, 'pushback'); }
  }
  W.mark('taxi');
  if (o.taxi?.length) driveGround(W, [...o.taxi, P(s0), P(s0 + 60)], { v: ac.vTaxi, latAccel: ac.latAccel, accel: ac.taxiAccel, decel: 1.2, v0: 0, v1: 0, height: gr, phase: 'taxi', pitch: () => groundPitch });
  W.mark('lineup');
  // a pause lined up
  let s = o.taxi?.length ? s0 + 60 : s0;
  for (let k = 0; k < (o.hold ?? 8) / dt; k++) { const p = P(s); W.push(p[0], elev(s), p[1], hdg, groundPitch, 0, 0, 'lineup'); }
  // the roll
  W.mark('roll');
  let v = 0, h = 0, pitch = groundPitch, guard = 0;
  while (v < ac.vR && guard++ < 10000) {
    const p = P(s); if (ac.tailwheel) pitch = groundPitch * clamp(1 - v / (ac.vR * 0.55), 0, 1);
    W.push(p[0], elev(s), p[1], hdg, pitch, 0, v, 'roll');
    v += (ac.a0 - ac.k * v * v) * dt; s += v * dt;
  }
  // rotation and lift-off
  W.mark('rotate');
  const climbG = Math.atan(ac.climb), pitchClimb = climbG + ac.alphaClimb * DEG;
  while (v < ac.vLOF && guard++ < 10000) { const p = P(s); W.push(p[0], elev(s), p[1], hdg, pitch, 0, v, 'rotate'); pitch = Math.min(pitchClimb, pitch + ac.rotateRate * DEG * dt); v += (ac.a0 - ac.k * v * v) * dt; s += v * dt; }
  W.mark('liftoff');
  // the climb: the flight path angle builds over a few seconds to the type's gradient
  let gamma = 0, x = P(s)[0], z = P(s)[1], hd = hdg, y = elev(s);
  const course = o.course ?? null, turnRate = () => G * Math.tan(ac.bank * DEG) / v, until = o.until ?? 12000, endT = W.t + (o.duration ?? 600);
  const far = P(L);
  let roll = 0, turned = course === null;
  while (W.t < endT && guard++ < 20000) {
    const agl = y - elev(Math.min(L, (x - E[0]) * u[0] + (z - E[1]) * u[1]));
    const turning = !turned && agl >= ac.turnAlt;
    let phase = 'climb';
    if (turning) {
      const diff = ((course - hd + 3 * Math.PI) % TAU) - Math.PI, rate = turnRate();
      if (Math.abs(diff) < rate * dt) { hd = course; turned = true; roll = 0; } else { hd = (hd + Math.sign(diff) * rate * dt + TAU) % TAU; roll = Math.sign(diff) * ac.bank * DEG; phase = 'turn'; }
    } else roll *= 0.8;
    W.push(x, y, z, hd, pitch, roll, v, phase);
    gamma = Math.min(climbG, gamma + climbG * dt / 3);
    pitch = gamma + ac.alphaClimb * DEG * Math.min(1, 0.6 + 0.4 * gamma / climbG);
    v = Math.min(ac.vClimb, v + ac.climbAccel * dt);
    const d = dirOf(hd); x += d[0] * v * Math.cos(gamma) * dt; z += d[1] * v * Math.cos(gamma) * dt; y += v * Math.sin(gamma) * dt;
    if (Math.hypot(x - far[0], z - far[1]) > until) break;
  }
  W.mark('gone');
  const out = W.out(); out.heading = hdg; out.from = fromA ? 'a' : 'b';
  return out;
}
// A flight through 3D waypoints [[x, z, y]...] at speed v with coordinated turns at the given bank (deg): a circuit, a
// display pass, an overflight at cruising height. o: { v, bank, phase, alpha (deg of attitude above the path), dt }
export function pathTrack(wps, ac0, { v = null, bank = null, phase = 'cruise', alpha = 2, dt = 0.5 } = {}) {
  const ac = { ...AIRCRAFT, ...ac0 }, W = new TrackWriter(dt);
  flyPath(W, wps, { v: v ?? ac.vClimb, bank: bank ?? ac.bank, phase, alpha });
  return W.out();
}
// A ground path alone (a tow, a taxi between stands), at rest at both ends
export function taxiTrack(pts, ac0, { ground, dt = 0.5, phase = 'taxi', endHeading = null } = {}) {
  const ac = { ...AIRCRAFT, ...ac0 }, W = new TrackWriter(dt);
  driveGround(W, pts, { v: ac.vTaxi, latAccel: ac.latAccel, accel: ac.taxiAccel, decel: 1.2, v0: 0, v1: 0, height: ground, phase, pitch: () => (ac.tailwheel ? ac.groundPitch * DEG : 0), endHeading });
  return W.out();
}
// A track's state at time t (clamped to its span; between samples interpolated, angles the short way round):
// { x, y, z, heading, pitch, roll, v, phase }
export function sampleTrack(T, t, out = {}) {
  const f = clamp(t / T.dt, 0, T.n - 1), i = Math.min(T.n - 2, Math.floor(f)), w = f - i, D = T.data, a = i * STRIDE, b = a + STRIDE;
  if (T.n < 2) { out.x = D[0]; out.y = D[1]; out.z = D[2]; out.heading = D[3]; out.pitch = D[4]; out.roll = D[5]; out.v = D[6]; out.phase = PHASES[D[7]]; return out; }
  const lerpA = (p, q) => { const d = ((q - p + 3 * Math.PI) % TAU) - Math.PI; return p + d * w; };
  out.x = D[a] + (D[b] - D[a]) * w; out.y = D[a + 1] + (D[b + 1] - D[a + 1]) * w; out.z = D[a + 2] + (D[b + 2] - D[a + 2]) * w;
  out.heading = lerpA(D[a + 3], D[b + 3]); out.pitch = D[a + 4] + (D[b + 4] - D[a + 4]) * w; out.roll = D[a + 5] + (D[b + 5] - D[a + 5]) * w;
  out.v = D[a + 6] + (D[b + 6] - D[a + 6]) * w; out.phase = PHASES[D[w < 0.5 ? a + 7 : b + 7]];
  return out;
}
export const trackPhase = (T, i) => PHASES[T.data[i * STRIDE + 7]];
export const TRACK_STRIDE = STRIDE;

// ------------------------------------------------------------------------------------------------------------ noise
// The lateral attenuation of sound from a source at elevation angle beta (degrees) above a receiver's horizon: ground
// effect and refraction for sound grazing the ground (SAE AIR 1751 / ECAC Doc 29's long-range term), 10.9 dB at 0, none
// above 50 degrees.
export const lateralAttenuation = beta => (beta >= 50 ? 0 : Math.max(0, 1.137 - 0.0229 * beta + 9.72 * Math.exp(-0.142 * Math.max(0, beta))));
// its energy factor by the sine of the elevation angle (0..1, 257 steps), for the grid
const LAT = Float64Array.from({ length: 257 }, (_, i) => Math.pow(10, -lateralAttenuation(Math.asin((i + 0.5) / 256 > 1 ? 1 : (i + 0.5) / 256) / DEG) / 10));
// The sound exposure level (dB re 1 s) at a receiver from one pass along a track: each sample's sound power (lw: dB re 1
// pW, a number, or a function of the sample index and its phase) spread over the sphere to the receiver, less the air's
// absorption (dB per m) and the lateral attenuation, summed as energy over the sample's time.
export function trackExposure(T, x, y, z, { lw, absorption = 0.005, lateral = true, every = 1 } = {}) {
  const D = T.data, dtE = T.dt * every; let E = 0;
  const lwOf = typeof lw === 'function' ? lw : () => lw;
  for (let i = 0; i < T.n; i += every) {
    const a = i * STRIDE, dx = D[a] - x, dy = D[a + 1] - y, dz = D[a + 2] - z, r2 = dx * dx + dy * dy + dz * dz, r = Math.sqrt(r2) || 0.1;
    let L = lwOf(i, PHASES[D[a + 7]]) - 10 * Math.log10(4 * Math.PI * Math.max(r2, 1)) - absorption * r;
    if (lateral) L -= lateralAttenuation(Math.atan2(Math.max(0, dy), Math.hypot(dx, dz)) / DEG);
    E += Math.pow(10, L / 10) * dtE;
  }
  return E > 0 ? 10 * Math.log10(E) : -Infinity;
}
// Lden from passes: [{ sel, day, evening, night }] (counts per average day; day 07-19, evening 19-23 (+5 dB), night 23-07
// (+10 dB))
export function ldenOf(passes) { let E = 0; for (const p of passes) E += Math.pow(10, p.sel / 10) * ((p.day ?? 0) + 3.1623 * (p.evening ?? 0) + 10 * (p.night ?? 0)); return E > 0 ? 10 * Math.log10(E / 86400) : -Infinity; }
// Lden on a grid ({ nx, nz, dx, origin }) from movements [{ track, lw, day, evening, night }] at `height` above ground(x,
// z) (or 0); receivers further than `cutoff` from every sample of a track skip it. Returns the grid with data: Float32Array
// of Lden (dB; -Infinity where nothing is heard).
export function noiseGrid({ grid, movements, ground = null, height = 1.5, absorption = 0.005, every = 2, cutoff = 20000 }) {
  const { nx, nz, dx, origin } = grid, E = new Float64Array(nx * nz);
  for (const m of movements) {
    const T = m.track, D = T.data, w = (m.day ?? 0) + 3.1623 * (m.evening ?? 0) + 10 * (m.night ?? 0); if (w <= 0) continue;
    const lwOf = typeof m.lw === 'function' ? m.lw : () => m.lw;
    // the samples (decimated), their energy weights, and the track's box
    const S = []; let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (let i = 0; i < T.n; i += every) { const a = i * STRIDE; S.push(D[a], D[a + 1], D[a + 2], Math.pow(10, lwOf(i, PHASES[D[a + 7]]) / 10) * T.dt * every); x0 = Math.min(x0, D[a]); x1 = Math.max(x1, D[a]); z0 = Math.min(z0, D[a + 2]); z1 = Math.max(z1, D[a + 2]); }
    const i0 = Math.max(0, Math.floor((x0 - cutoff - origin[0]) / dx)), i1 = Math.min(nx - 1, Math.floor((x1 + cutoff - origin[0]) / dx));
    const k0 = Math.max(0, Math.floor((z0 - cutoff - origin[1]) / dx)), k1 = Math.min(nz - 1, Math.floor((z1 + cutoff - origin[1]) / dx));
    const c2 = cutoff * cutoff, ka = -absorption * Math.LN10 / 10;
    for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) {
      const x = origin[0] + (i + 0.5) * dx, z = origin[1] + (k + 0.5) * dx, y = (ground ? ground(x, z) : 0) + height;
      let e = 0;
      for (let q = 0; q < S.length; q += 4) {
        const ddx = S[q] - x, ddz = S[q + 2] - z, hz2 = ddx * ddx + ddz * ddz; if (hz2 > c2) continue;
        const dy = S[q + 1] - y, r2 = Math.max(1, hz2 + dy * dy), r = Math.sqrt(r2);
        // (the lateral attenuation by the sine of the elevation angle, from a table)
        const sb = dy > 0 ? dy / r : 0;
        e += S[q + 3] / (4 * Math.PI * r2) * Math.exp(ka * r) * LAT[Math.min(LAT.length - 1, (sb * (LAT.length - 1)) | 0)];
      }
      E[k * nx + i] += e * w;
    }
  }
  const data = new Float32Array(nx * nz); for (let j = 0; j < data.length; j++) data[j] = E[j] > 0 ? 10 * Math.log10(E[j] / 86400) : -Infinity;
  return { nx, nz, dx, origin, data };
}
