// Ropes in the weather: fixed lines, handlines and any rope tied between anchors, on Daedala's cables (XPBD). Plain JavaScript
// with no three.js, so the same file runs in the rope op, in tests and live in a page.
//
// What it models:
//   - the rope itself: a kernmantle model's weight per metre and its stretch (EA from the elongation it is sold with: a static
//     rope 3 to 5 % between 50 and 150 kg, a dynamic rope about 8 % under 80 kg), pinned at every anchor and longer than the
//     line between them by `slack`, so each span sags as a catenary;
//   - the wind: drag on a cylinder by the cross-flow principle (the wind's part across the rope pushes with
//     1/2 rho cn d |v_n| v_n per metre), the air given by `wind(x, y, z, t)` (a weather's field) with turbulence on the rope's
//     own scale (`gust`): lines are still in calm air, bow in a steady wind and flap in a blizzard's gusts;
//   - snow on the rope: snowfall caught on the rope's top (a share that sticks: wet snow near 0 C much more than dry), shed
//     when the wind is strong or the rope is steep, up to a sleeve; it adds weight (more tension) and shows white on top;
//   - rime: supercooled cloud freezing on the windward side (Makkonen's icing: dM/dt = E w V d per metre; density by
//     Macklin's parameter), so rime grows into the wind as a vane, thickening the rope (more drag, more weight) and whitening it;
//   - burial: where the snow's surface (`snowSurface(x, z)`) rises over a node it is held in the snow (pinned where it lies)
//     and marked buried; when the surface falls again (scoured), it is let go.
//
// createRope({ lines: [{ points: [[x, y, z], ...], anchors: [point indices], model, slack }], segment (m, 0.5), ground:
//   { distance(x, y, z), normal(x, y, z) } (optional contact), friction (0.6), damping (0.2 /s), substeps (24), iterations (4),
//   seed }) -> {
//   lines: [{ first, count, spans, model, sim }], nodes, positions (Float32Array xyz), state (Float32Array per node: rime
//   thickness m, snow sleeve m, buried 0/1, along m), rimeDir (Float32Array xyz per node),
//   step(dt, env), tension(line) (N per link), report(), setActive(line, on), asleep(line)
// }
// env: { wind(x, y, z, t) -> [u, v, w] or a constant [u, v, w], gust (0..1, turbulence intensity), snowfall (mm/h water),
//   lwc (g/m^3 supercooled liquid water: rime) or rimeFlux(x, y, z, t) (kg/m^2/s on a surface facing the wind), temperature
//   (C), snowSurface(x, z) (m), timeScale (weather seconds per second: a time-lapse grows snow and rime faster; 1 by default),
//   windRef (m/s: the weather's steady wind; a sleeping line wakes when it changes by a fifth, not at every gust), time (s) }
import { createCables, cablesBuffers } from './cables.js';

// Rope models: invented, generic, no brands. mass kg/m, diameter m, ea N (stiffness: tension at 100 % strain), strength N
// (minimum breaking strength, new and dry); sheath: carriers in the braid, the braid's angle to the rope's axis (deg), the
// colours of the carriers (linear RGB) and which colour each carrier pair takes, repeating.
export const ROPE_MODELS = {
  'static-10.5': {
    label: 'Static rope 10.5 mm', kind: 'static', diameter: 0.0105, mass: 0.071, ea: 981 / 0.035, strength: 30000, stretch: '3.5 % from 50 to 150 kg',
    use: 'fixed lines on the headwall', sheath: { carriers: 32, angle: 32, colors: [[0.82, 0.8, 0.74], [0.62, 0.05, 0.035]], pattern: [0, 0, 0, 0, 0, 0, 0, 1] },
  },
  'static-9': {
    label: 'Static rope 9 mm', kind: 'static', diameter: 0.009, mass: 0.053, ea: 981 / 0.04, strength: 22000, stretch: '4 % from 50 to 150 kg',
    use: 'light fixed lines', sheath: { carriers: 32, angle: 32, colors: [[0.78, 0.33, 0.03], [0.05, 0.05, 0.05]], pattern: [0, 0, 0, 1] },
  },
  'fixed-8': {
    label: 'Polyester fixed line 8 mm', kind: 'static', diameter: 0.008, mass: 0.043, ea: 981 / 0.025, strength: 16000, stretch: '2.5 % from 50 to 150 kg',
    use: 'expedition fixed line: long runs on snow and the ridge', sheath: { carriers: 24, angle: 28, colors: [[0.85, 0.84, 0.8], [0.08, 0.16, 0.55]], pattern: [0, 0, 0, 0, 0, 1] },
  },
  'dynamic-9.8': {
    label: 'Dynamic single rope 9.8 mm', kind: 'dynamic', diameter: 0.0098, mass: 0.062, ea: 785 / 0.08, strength: 20000, stretch: '8 % under 80 kg',
    use: 'leading pitches', sheath: { carriers: 48, angle: 35, colors: [[0.03, 0.18, 0.55], [0.75, 0.32, 0.02], [0.8, 0.8, 0.75]], pattern: [0, 1, 0, 2, 0, 1, 1, 0] },
  },
  'handline-11': {
    label: 'Static handline 11 mm', kind: 'static', diameter: 0.011, mass: 0.078, ea: 981 / 0.03, strength: 32000, stretch: '3 % from 50 to 150 kg',
    use: 'handlines over the bergschrund', sheath: { carriers: 32, angle: 30, colors: [[0.62, 0.06, 0.04], [0.82, 0.8, 0.74]], pattern: [0, 0, 1, 0, 0, 1, 1, 1] },
  },
  'cord-7': {
    label: 'Accessory cord 7 mm', kind: 'cord', diameter: 0.007, mass: 0.033, ea: 600 / 0.05, strength: 12000, stretch: '5 % under 60 kg',
    use: 'V-threads, equalising anchors', sheath: { carriers: 24, angle: 30, colors: [[0.12, 0.45, 0.12], [0.85, 0.82, 0.2]], pattern: [0, 0, 1] },
  },
};

// The rope's working limit: knots and wear take it to about 0.6 of its rated strength, and a safety factor of two stays.
export const workingLimit = model => (ROPE_MODELS[model] ?? model).strength * 0.6 / 2;

// The catenary through two supports at one height `span` apart, for a rope `length` long: its parameter a (m: the tension
// at the low point over the weight per metre) and its sag. length = 2 a sinh(span / 2a); sag = a (cosh(span / 2a) - 1).
export function catenary(span, length) {
  if (length <= span) return { a: Infinity, sag: 0 };
  let lo = 1e-6, hi = 1e9;
  for (let k = 0; k < 200; k++) { const a = Math.sqrt(lo * hi), L = 2 * a * Math.sinh(span / (2 * a)); if (L > length) lo = a; else hi = a; }
  const a = Math.sqrt(lo * hi);
  return { a, sag: a * (Math.cosh(span / (2 * a)) - 1), depthAt: x => a * (Math.cosh(span / (2 * a)) - Math.cosh(x / a)) };
}

// Rime's density (kg/m^3) from Macklin's parameter R = -r v / Ts (droplet radius in microns, the droplets' impact speed m/s,
// surface C): soft rime (a couple of hundred) in light air and hard cold, hard rime (toward 800) in strong wind near freezing.
// Cloud droplets on a mountain are about 5 microns across the radius and strike a thin rope at about half the wind's speed.
export const rimeDensity = (V, temperature, r = 5) => { const R = (r * 0.5 * Math.max(V, 0.1)) / Math.max(-Math.min(temperature, -0.5), 0.5); return Math.min(Math.max(110 * R ** 0.76, 150), 800); };
// Rime past a few centimetres breaks off as the rope flaps (more in stronger wind): its vane stays about this long or less.
export const RIME_SHED = 0.05;

// smooth noise for turbulence: a sum of sines in space and time with fixed random headings (cheap, continuous, no tables)
function turbulence(seed) {
  let a = (seed >>> 0) + 0x9e3779b9;
  const rnd = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const waves = [];
  for (let c = 0; c < 3; c++) for (let k = 0; k < 5; k++) {
    const th = rnd() * Math.PI * 2, ph = rnd() * Math.PI * 2, kk = 0.08 * 1.9 ** k * (0.8 + 0.4 * rnd()), f = 0.25 * 1.7 ** k * (0.8 + 0.4 * rnd());
    waves.push([c, Math.cos(th) * kk, (rnd() - 0.5) * kk * 0.6, Math.sin(th) * kk, f * Math.PI * 2, ph, 1 / (1 + k * 0.7)]);
  }
  const norm = 1 / Math.sqrt(waves.filter(w => w[0] === 0).reduce((s, w) => s + w[6] * w[6] / 2, 0));
  // (x, y, z, t) -> three components, each about unit standard deviation
  return (x, y, z, t, out) => {
    out[0] = out[1] = out[2] = 0;
    for (const [c, kx, ky, kz, om, ph, amp] of waves) out[c] += amp * Math.sin(kx * x + ky * y + kz * z - om * t + ph);
    out[0] *= norm; out[1] *= norm; out[2] *= norm;
    return out;
  };
}

// A height field as ground for ropes: signed distance (the height above it over the slope's secant: exact on a plane), its
// normal, and the snow's surface when a snow depth array is given. { nx, nz, dx, origin: [x, z] of the first cell's centre,
// height, snow? } (row-major, x fastest)
export function groundFromHeights({ nx, nz, dx, origin, height, snow = null }) {
  const at = (A, x, z) => {
    const fx = Math.min(Math.max((x - origin[0]) / dx, 0), nx - 1.001), fz = Math.min(Math.max((z - origin[1]) / dx, 0), nz - 1.001);
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, k = j * nx + i;
    return (A[k] * (1 - u) + A[k + 1] * u) * (1 - v) + (A[k + nx] * (1 - u) + A[k + nx + 1] * u) * v;
  };
  const grad = (x, z) => [(at(height, x + dx * 0.5, z) - at(height, x - dx * 0.5, z)) / dx, (at(height, x, z + dx * 0.5) - at(height, x, z - dx * 0.5)) / dx];
  return {
    heightAt: (x, z) => at(height, x, z),
    distance: (x, y, z) => { const [gx, gz] = grad(x, z); return (y - at(height, x, z)) / Math.sqrt(1 + gx * gx + gz * gz); },
    normal: (x, y, z) => { const [gx, gz] = grad(x, z), l = Math.sqrt(1 + gx * gx + gz * gz); return [-gx / l, 1 / l, -gz / l]; },
    snowSurface: snow ? (x, z) => at(height, x, z) + at(snow, x, z) : null,
  };
}

// a line's anchors: the ones given and both ends (ends: 'first' leaves the last end free: a rope hanging from one anchor)
const anchorsOf = L => [...new Set([0, ...(L.anchors ?? []), L.points.length - 1])].sort((a, b) => a - b);
// the segments of a span of the drawn course this long (m)
const spanSegments = (len, segment) => Math.max(2, Math.round(len / segment));

/** How many nodes createRope lays along these lines (o.lines, o.segment), counted from their courses before any is made:
 *  a span kilometres long at a fine segment is hundreds of millions (the rope op holds them to its node's limits). */
export function ropeNodes(o) {
  const segment = o.segment ?? 0.5;
  let nodes = 0;
  for (const L of o.lines) {
    const pts = L.points, anchors = anchorsOf(L);
    for (let k = 0; k + 1 < anchors.length; k++) {
      let len = 0; for (let i = anchors[k] + 1; i <= anchors[k + 1]; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]);
      // (a span's segments and, for the first, its first node; none for a span whose length is not a number)
      const segs = spanSegments(len, segment); if (segs >= 2) nodes += segs + (k === 0 ? 1 : 0);
    }
  }
  return nodes;
}

/**
 * What createRope holds for this many nodes, array by array, in values (4-byte words; a plain array's element two):
 * [[values, what], ...], for an op to reserve before it makes the rope (a page passes nothing). The nodes as they are laid
 * out (plain arrays: position, place along the rope, pin, rest length), their positions, state and rime's direction, the
 * rime and snow (Float64), each line's masses, sizes and links and the copies handed to its cables, the cables' own
 * (cablesBuffers, with a compliance and a tension a link), the air at each node (wind) and the ground's plane cache (ground:
 * a plane a node, nine Float64s). links: at most one a node.
 */
export function ropeMemory(nodes, { links = nodes, ground = false, wind = false } = {}) {
  return [
    [12 * nodes, 'nodes as they are laid out (plain arrays)'], [3 * nodes, 'positions'], [4 * nodes, 'rime, snow, burial and place along the rope'], [3 * nodes, "rime's directions"],
    [12 * nodes, 'rime and snow (mass, direction, density, sleeve)'], [5 * nodes + 10 * links, "lines' masses, sizes and links, and the copies handed to their cables"],
    ...cablesBuffers(nodes, links, { complianceLink: true, tension: true }).map(([v, what]) => [v, `cables' ${what}`]),
    ...(wind ? [[6 * nodes, 'air at each node']] : []), ...(ground ? [[18 * nodes, "ground's plane cache"]] : []),
  ];
}

export function createRope(o) {
  const segment = o.segment ?? 0.5, lines = [], P = [], along = [];
  let nodes = 0;
  // each line: nodes evenly along each span between its anchors (the drawn polyline's own course), pinned at the anchors
  for (const L of o.lines) {
    const model = ROPE_MODELS[L.model ?? 'static-10.5'];
    if (!model) throw new Error(`rope: no model '${L.model}' (models: ${Object.keys(ROPE_MODELS).join(', ')})`);
    const pts = L.points, free = L.ends === 'first', anchors = anchorsOf(L);
    const first = nodes, pinned = [], rest = [], spans = [];
    let u = 0;
    for (let k = 0; k + 1 < anchors.length; k++) {
      const a = anchors[k], b = anchors[k + 1], cum = [0];
      for (let i = a + 1; i <= b; i++) cum.push(cum[cum.length - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]));
      const len = cum[cum.length - 1], segs = spanSegments(len, segment), slack = L.slack ?? o.slack ?? 0.03;
      const chord = Math.hypot(pts[b][0] - pts[a][0], pts[b][1] - pts[a][1], pts[b][2] - pts[a][2]);
      // the rope in this span: the drawn course plus slack (on a chord's measure: a span drawn straight sags by slack)
      const ropeLen = Math.max(len, chord * (1 + slack));
      spans.push({ from: 0, chord, length: ropeLen, nodes: segs });
      // a span drawn straight starts on its catenary (a parabola's depth across the chord, downward), not stretched taut
      const cat = ropeLen > len * 1.0005 ? catenary(chord, ropeLen) : null, ch = [(pts[b][0] - pts[a][0]) / (chord || 1), (pts[b][1] - pts[a][1]) / (chord || 1), (pts[b][2] - pts[a][2]) / (chord || 1)];
      let down = [-ch[0] * -ch[1], -1 - ch[1] * -ch[1], -ch[2] * -ch[1]]; const dl = Math.hypot(...down); down = dl > 1e-6 ? down.map(v => v / dl) : [0, 0, 0];
      const sagNow = cat && !(free && k === anchors.length - 2) ? Math.min(cat.sag, 0.6 * chord) * Math.min(1, Math.hypot(ch[0], ch[2]) * 1.2) : 0;
      for (let s = k === 0 ? 0 : 1, j = 1; s <= segs; s++) {
        const d = len * s / segs; while (j < cum.length - 1 && cum[j] < d) j++;
        const f = cum[j] > cum[j - 1] ? (d - cum[j - 1]) / (cum[j] - cum[j - 1]) : 0, A = pts[a + j - 1], B = pts[a + j], q = 4 * sagNow * (s / segs) * (1 - s / segs);
        P.push(A[0] + (B[0] - A[0]) * f + down[0] * q, A[1] + (B[1] - A[1]) * f + down[1] * q, A[2] + (B[2] - A[2]) * f + down[2] * q);
        along.push(u + ropeLen * s / segs);
        pinned.push(s === 0 || (s === segs && !(free && k === anchors.length - 2)) ? 1 : 0);
        if (s > 0) rest.push(ropeLen / segs);
        nodes++;
      }
      u += ropeLen;
      spans[spans.length - 1].from = nodes - segs - 1;
    }
    lines.push({ first, count: nodes - first, spans, model: L.model ?? 'static-10.5', spec: model, pinned, rest, length: u, id: L.id ?? lines.length });
  }
  // (a span's starting sag never puts it inside the ground: it starts lying on it)
  if (o.ground) for (const L of lines) for (let i = 0; i < L.count; i++) {
    const g = (L.first + i) * 3, d = o.ground.distance(P[g], P[g + 1], P[g + 2]) - L.spec.diameter / 2;
    if (d < 0) { const N = o.ground.normal(P[g], P[g + 1], P[g + 2]); P[g] -= N[0] * d; P[g + 1] -= N[1] * d; P[g + 2] -= N[2] * d; }
  }
  const positions = Float32Array.from(P), state = new Float32Array(nodes * 4), rimeDir = new Float32Array(nodes * 3);
  for (let i = 0; i < nodes; i++) state[i * 4 + 3] = along[i];
  // per node: rime mass (kg/m), its direction (the vector sum of what grew, pointing into the wind), snow (kg/m)
  const rimeMass = new Float64Array(nodes), rimeVec = new Float64Array(nodes * 3), snowMass = new Float64Array(nodes), rimeRho = new Float64Array(nodes).fill(400);
  const turb = turbulence(o.seed ?? 1), tv = [0, 0, 0];
  for (const L of lines) {
    const n = L.count, links = [], inv = new Float32Array(n), mass = new Float64Array(n), alpha = [];
    for (let k = 0; k + 1 < n; k++) { links.push(k, k + 1); const r = L.rest[k]; mass[k] += r * L.spec.mass / 2; mass[k + 1] += r * L.spec.mass / 2; alpha.push(r / L.spec.ea); }
    for (let i = 0; i < n; i++) inv[i] = L.pinned[i] ? 0 : 1 / mass[i];
    L.diameter = new Float32Array(n).fill(L.spec.diameter);
    L.radius = new Float32Array(n).fill(L.spec.diameter / 2);
    L.sim = createCables({
      P: positions.subarray(L.first * 3, (L.first + n) * 3), invMass: inv, links: Int32Array.from(links), rest: Float32Array.from(L.rest),
      complianceLink: Float32Array.from(alpha), damping: o.damping ?? 0.2, iterations: o.iterations ?? 4, gravity: o.gravity ?? 9.81,
      aero: { diameter: L.diameter, rho: o.rho ?? 1.25, cn: 1.2, ct: 0.02 },
      collide: o.ground ? { distance: (x, y, z, i) => L.plane.distance(x, y, z, i), normal: (x, y, z, i) => L.plane.normal(x, y, z, i), radius: L.radius, friction: o.friction ?? 0.6 } : null,
    });
    L.mass0 = mass; L.active = true; L.still = 0; L.peak = 0; L.sleepWind = 0;
  }
  if (o.ground) for (const L of lines) L.plane = planeCache(L);
  const substeps = o.substeps ?? 24;
  // the ground under each node as a plane through its nearest surface point (the node less its distance along the ground's
  // normal there), refreshed when the node has moved 15 cm (a rope's own motion is far smaller): the ground's own queries are
  // costly and a node asks every substep. Height fields and signed distances alike.
  function planeCache(L) {
    const n = L.count, C = new Float64Array(n * 9).fill(NaN), g = o.ground;
    const at = (x, y, z, i) => {
      const k = i * 9;
      if (!(Math.abs(x - C[k + 6]) < 0.15 && Math.abs(y - C[k + 7]) < 0.15 && Math.abs(z - C[k + 8]) < 0.15)) {
        const d = g.distance(x, y, z), N = g.normal(x, y, z);
        C[k] = x - N[0] * d; C[k + 1] = y - N[1] * d; C[k + 2] = z - N[2] * d; C[k + 3] = N[0]; C[k + 4] = N[1]; C[k + 5] = N[2]; C[k + 6] = x; C[k + 7] = y; C[k + 8] = z;
      }
      return k;
    };
    return {
      distance: (x, y, z, i) => { const k = at(x, y, z, i); return (x - C[k]) * C[k + 3] + (y - C[k + 1]) * C[k + 4] + (z - C[k + 2]) * C[k + 5]; },
      normal: (x, y, z, i) => { const k = at(x, y, z, i); return [C[k + 3], C[k + 4], C[k + 5]]; },
    };
  }
  let time = 0;

  // the weather's effect on one line over dt (weather seconds: time-lapse multiplies): rime, snow, burial, masses and sizes
  function weather(L, dtw, env) {
    const sim = L.sim, n = L.count, Pn = sim.P, d0 = L.spec.diameter, temp = env.temperature ?? -8, snow = env.snowfall ?? 0, lwc = (env.lwc ?? 0) / 1000;
    const stick = temp > -1.5 ? 0.85 : temp > -6 ? 0.45 : 0.2;
    let changed = false;
    for (let i = 0; i < n; i++) {
      const g = L.first + i, x = Pn[i * 3], y = Pn[i * 3 + 1], z = Pn[i * 3 + 2];
      // burial: held in the snow where its surface stands over the rope
      if (env.snowSurface) {
        const s = env.snowSurface(x, z), buried = state[g * 4 + 2] > 0.5;
        // (buried once the snow stands 3 cm over the rope's middle, out again under 1 cm: on bare ground, where the snow's
        // surface is the ground's own, a rope lying on it never flickers in and out)
        if (!buried && y < s - 0.03) { state[g * 4 + 2] = 1; if (!L.pinned[i]) sim.pin(i, true); changed = true; }
        else if (buried && y > s - 0.01) { state[g * 4 + 2] = 0; if (!L.pinned[i]) sim.pin(i, false); changed = true; }
      }
      if (dtw <= 0 || state[g * 4 + 2] > 0.5) continue;
      const a = Math.max(i - 1, 0), b = Math.min(i + 1, n - 1);
      let tx = Pn[b * 3] - Pn[a * 3], ty = Pn[b * 3 + 1] - Pn[a * 3 + 1], tz = Pn[b * 3 + 2] - Pn[a * 3 + 2];
      const tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;
      const air = typeof env.wind === 'function' ? env.wind(x, y, z, time) : env.wind ?? [0, 0, 0];
      const along = air[0] * tx + air[1] * ty + air[2] * tz, nx = air[0] - along * tx, ny = air[1] - along * ty, nz = air[2] - along * tz, vn = Math.hypot(nx, ny, nz), V = Math.hypot(air[0], air[1], air[2]);
      // rime (Makkonen): E w V d per metre, E the collection efficiency (about 0.6 for a rope-thick cylinder in cloud), d the
      // width the vane shows the wind (the rope's, widening slowly as the vane grows into the wind)
      const t0 = rimeMass[g] / (rimeRho[g] * L.spec.diameter), width = L.spec.diameter + 0.1 * t0;
      // (a weather's flux is for a surface square to the wind: the rope takes its share across it)
      const flux = env.rimeFlux ? env.rimeFlux(x, y, z, time) * (vn / Math.max(V, 0.1)) : 0.6 * lwc * vn;
      if (flux > 0 && vn > 0.2) {
        const dm = flux * width * dtw, rho = rimeDensity(vn, temp);
        rimeRho[g] = (rimeRho[g] * rimeMass[g] + rho * dm) / (rimeMass[g] + dm);
        rimeMass[g] += dm;
        rimeVec[g * 3] -= nx / vn * dm; rimeVec[g * 3 + 1] -= ny / vn * dm; rimeVec[g * 3 + 2] -= nz / vn * dm;
        changed = true;
      }
      // a long vane breaks off in pieces as the rope flaps: shed toward RIME_SHED, faster in stronger wind
      if (t0 > RIME_SHED * 0.6) {
        const k = 2e-4 * (t0 / RIME_SHED - 0.6) * (1 + V / 10), f = Math.exp(-k * dtw);
        rimeMass[g] *= f; rimeVec[g * 3] *= f; rimeVec[g * 3 + 1] *= f; rimeVec[g * 3 + 2] *= f;
        changed = true;
      }
      // snow on the rope: what falls on its top (a share of the horizontal), what sticks, shed by wind and steepness, to a sleeve
      const flat = Math.sqrt(Math.max(0, 1 - ty * ty)), capture = (snow / 3600) * L.diameter[i] * flat * stick;
      const cap = 140 * (d0 + 0.03) * 0.03 * flat, shed = V > 7 ? 0.004 * (V - 7) : 0;
      const before = snowMass[g];
      snowMass[g] = Math.min(cap, Math.max(0, snowMass[g] + capture * dtw - snowMass[g] * shed * dtw));
      if (snowMass[g] !== before) changed = true;
    }
    if (!changed) return false;
    for (let i = 0; i < n; i++) {
      const g = L.first + i, rv = Math.hypot(rimeVec[g * 3], rimeVec[g * 3 + 1], rimeVec[g * 3 + 2]);
      // rime as a vane as wide as the rope, growing into the wind; a sleeve of snow on top
      const t = rimeMass[g] / (rimeRho[g] * L.spec.diameter), c = snowMass[g] / (140 * (L.spec.diameter + 0.03));
      state[g * 4] = t; state[g * 4 + 1] = c;
      if (rv > 0) { rimeDir[g * 3] = rimeVec[g * 3] / rv; rimeDir[g * 3 + 1] = rimeVec[g * 3 + 1] / rv; rimeDir[g * 3 + 2] = rimeVec[g * 3 + 2] / rv; }
      // what the air sees (the vane side-on counts about half) and what the rope weighs now
      L.diameter[i] = L.spec.diameter + 0.3 * t + 1.2 * c;
      L.radius[i] = L.spec.diameter / 2 + 0.5 * c;
      const share = L.sim.length(i);
      if (!L.pinned[i]) L.sim.setMass(i, L.mass0[i] + share * (rimeMass[g] + snowMass[g]));
    }
    return true;
  }

  // the wind a line feels: the weather's, with turbulence on the rope's scale on top
  function windFor(env) {
    const gust = env.gust ?? 0, base = env.wind;
    if (!base) return null;
    return (x, y, z, t) => {
      const w = typeof base === 'function' ? base(x, y, z, t) : base, V = Math.hypot(w[0], w[1], w[2]);
      if (!gust || V < 1e-6) return w;
      turb(x, y, z, t, tv);
      // along the wind its speed varies by gust; across it, about half as much (the flapping)
      const ux = w[0] / V, uz = w[2] / V, s = 1 + gust * tv[0];
      return [w[0] * s - uz * V * gust * 0.5 * tv[1], w[1] + V * gust * 0.35 * tv[2], w[2] * s + ux * V * gust * 0.5 * tv[1]];
    };
  }

  function step(dt, env = {}) {
    const ts = env.timeScale ?? 1, wind = windFor(env);
    let moved = false;
    for (const L of lines) {
      // (the weather works on every line, near or far: rime, snow and burial build everywhere; only the near ones move,
      // and the far ones take their weather a tenth as often, with the time gathered)
      L.wdt = (L.wdt ?? 0) + dt;
      if (!L.active && (L.tick = (L.tick ?? 0) + 1) % 10) continue;
      const changed = weather(L, L.wdt * ts, env); L.wdt = 0;
      if (!L.active) continue;
      // asleep: nothing changing and nothing moving (under a centimetre a second for a second) while the wind at the line
      // stays as it was when it fell still (within a fifth): no work and nothing to upload. A change of wind wakes it.
      // (the weather's steady wind when it gives one: a gust does not wake a sleeping line, a change of weather does)
      const W = !wind ? 0 : env.windRef ?? maxWind(L, env);
      if (L.still > 60 && !changed && Math.abs(W - L.sleepWind) <= 0.2 * Math.max(L.sleepWind, 1)) continue;
      if (L.still > 60) L.still = 0;
      // the air at each node, once for the step (the weather's field and the turbulence are the costly part)
      let air = wind;
      if (wind && env.perNode !== false) {
        const P = L.sim.P; L.air ??= new Float64Array(L.count * 3);
        for (let i = 0; i < L.count; i++) { const w = wind(P[i * 3], P[i * 3 + 1], P[i * 3 + 2], time); L.air[i * 3] = w[0]; L.air[i * 3 + 1] = w[1]; L.air[i * 3 + 2] = w[2]; }
        air = L.air;
      }
      L.sim.step(dt, substeps, air, time);
      let vmax = 0; const V = L.sim.V;
      for (let i = 0; i < L.count; i++) vmax = Math.max(vmax, Math.hypot(V[i * 3], V[i * 3 + 1], V[i * 3 + 2]));
      L.still = vmax < (o.sleepSpeed ?? 0.01) ? L.still + 1 : 0;
      if (L.still === 61) L.sleepWind = W;
      const T = L.sim.tension(L.tension);
      L.tension = T; if (time >= (o.settle ?? 1)) for (let k = 0; k < T.length; k++) if (T[k] > L.peak) L.peak = T[k];
      positions.set(L.sim.P, L.first * 3);
      moved = true;
    }
    time += dt;
    return moved;
  }
  function maxWind(L, env) {
    if (typeof env.wind !== 'function') { const w = env.wind ?? [0, 0, 0]; return Math.hypot(w[0], w[1], w[2]); }
    const P = L.sim.P, k = Math.floor(L.count / 2), w = env.wind(P[k * 3], P[k * 3 + 1], P[k * 3 + 2], time), w0 = env.wind(P[0], P[1], P[2], time);
    return Math.max(Math.hypot(w[0], w[1], w[2]), Math.hypot(w0[0], w0[1], w0[2]));
  }

  // per line: the largest sag below the chord of any span (m), the peak tension seen (N), against the working limit
  function report() {
    return lines.map(L => {
      let sag = 0;
      for (const sp of L.spans) {
        const a = sp.from - L.first, b = a + sp.nodes, P = L.sim.P;
        for (let i = a + 1; i < b; i++) {
          const t = (i - a) / sp.nodes, cy = P[a * 3 + 1] + (P[b * 3 + 1] - P[a * 3 + 1]) * t;
          sag = Math.max(sag, cy - P[i * 3 + 1]);
        }
      }
      let rime = 0, snow = 0, buried = 0;
      for (let i = 0; i < L.count; i++) { const g = L.first + i; rime = Math.max(rime, state[g * 4]); snow = Math.max(snow, snowMass[g]); buried += state[g * 4 + 2] > 0.5 ? 1 : 0; }
      return { id: L.id, model: L.model, length: +L.length.toFixed(2), spans: L.spans.length, nodes: L.count, maxSag: +sag.toFixed(4), peakTension: +L.peak.toFixed(1), limit: workingLimit(L.model), rime: +rime.toFixed(4), snow: +snow.toFixed(4), buried };
    });
  }
  return {
    lines, nodes, positions, state, rimeDir, rimeMass, snowMass, step, report,
    tension: k => lines[k].sim.tension(),
    setActive: (k, on) => { lines[k].active = on; if (on) lines[k].still = 0; },
    asleep: k => lines[k].still > 60,
    get time() { return time; },
  };
}
