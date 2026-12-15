// cloth: awnings, tarps, banners, flags and laundry (src/solvers/cloth.js): a triangle mesh held by its edges and bending,
// pushed by the wind, tied to anchors that can break, stopped by the ground, and filling with rain that spills off its edges.
import { triangulate } from '../geo/geometry.js';
import { fail } from '../errors.js';
import { createCloth } from '../solvers/cloth.js';
import { plannedFits } from '../geo/limits.js';

const checkTies = (v, key, op, node) => v.map((t, k) => {
  const bad = m => fail('setting_type', `${op.name} tie ${k} (node '${node}'): ${m}`, { node, op: op.name });
  if (!t || !Array.isArray(t.at) || t.at.length !== 3 || !t.at.every(Number.isFinite)) bad('at must be [x, y, z] (the cloth point nearest it is tied).');
  if (!Array.isArray(t.anchor) || t.anchor.length !== 3 || !t.anchor.every(Number.isFinite)) bad('anchor must be [x, y, z].');
  for (const name of Object.keys(t)) if (!['at', 'anchor', 'length', 'strength'].includes(name)) bad(`unknown key '${name}'.`);
  return { at: t.at, anchor: t.anchor, length: t.length ?? 0, strength: t.strength ?? 0 };
});

const cloth = {
  name: 'cloth', version: 2, category: 'simulate',
  summary: 'Cloth (awnings, tarps, banners, flags, laundry): a mesh held along its edges and against bending (XPBD), pushed by the wind across each triangle, pinned or tied to anchors that break past their strength, stopped by the ground, and filling with rain that runs downhill and pours off a free edge once it drops below the pool. Outputs the mesh where it ended (water per point) and optionally its frames.',
  inputs: { min: 1, max: 2, doc: "The cloth (polygons; a point attribute 'pin' > 0 holds a point still), then an optional ground (its first height field)." },
  settings: {
    seconds: { type: 'number', max: 3600, default: 3, min: 0 },
    fps: { type: 'int', default: 60, min: 1, max: 1000 },
    substeps: { type: 'int', default: 16, min: 1, max: 1000 },
    density: { type: 'number', default: 0.25, min: 1e-4, doc: 'kg/m^2 (canvas 0.3 to 0.5, plastic sheet 0.1).' },
    stretch: { type: 'number', default: 0, min: 0, doc: 'Compliance along the edges (m/N); 0: as stiff as the steps allow.' },
    tension: { type: 'number', default: 0, min: 0, max: 0.3, doc: "Pre-tension: the cloth's rest lengths shortened by this share, so a sheet pinned where it was laid out pulls taut between its holds (a tent's fly over its poles, a sail, a drum skin): flat panels, crisp creases from the pins, a little sag only where it is free. 0.01 to 0.04 for a pitched fly." },
    bend: { type: 'number', default: 0.01, min: 0, doc: 'Compliance against bending: larger folds more easily.' },
    damping: { type: 'number', default: 0.5, min: 0, doc: 'Per second.' },
    drag: { type: 'number', default: 0.6, min: 0, doc: 'How hard the air pushes across the cloth: N per m^2 per (m/s)^2 of wind across the face (about half the air density times a drag coefficient).' },
    wind: { type: 'vec3', default: [0, 0, 0] },
    gust: { type: 'number', default: 0, min: 0, doc: 'Gusts: the wind varies by up to this share, over seconds and metres.' },
    rain: { type: 'number', default: 0, min: 0, doc: 'Rain landing on the cloth, mm per hour (it collects where the cloth faces up and makes it heavier).' },
    capacity: { type: 'number', default: 2, min: 0, doc: 'Water (kg/m^2) an edge point holds before the excess runs off.' },
    ties: { type: 'array', default: [], check: checkTies, doc: '[{ at: [x, y, z] (the nearest cloth point is tied), anchor: [x, y, z], length (m), strength (N; 0: unbreakable) }]' },
    obstacles: { type: 'array', default: [], check: (v, key, op, node) => v.map((b, k) => { const ok = q => Array.isArray(q) && q.length === 3 && q.every(Number.isFinite); if (!b || !ok(b.min) || !ok(b.max) || b.min.some((x, c) => x > b.max[c])) fail('setting_type', `${op.name} obstacle ${k} (node '${node}') must be { min: [x, y, z], max: [x, y, z] } with min <= max.`, { node, op: op.name }); return { min: b.min.slice(), max: b.max.slice() }; }), doc: 'Boxes the cloth cannot pass through: [{ min: [x, y, z], max: [x, y, z] }] (signs, poles, crates).' },
    thickness: { type: 'number', default: 0.01, min: 0, doc: 'How far off the ground and the obstacles the cloth stops (m).' },
    bakeFps: { type: 'int', max: 1000, default: 0, min: 0, doc: 'Frames recorded per second (0: only the end). Must divide fps.' },
  },
  reads: ['P', 'pin?', 'height fields (second input)'], writes: ['P', 'v', 'water', 'frames: P', 'detail.cloth'],
  example: "g.cloth('awning', sheet, { seconds: 4, wind: [3, 0, 0], gust: 0.5, ties: [{ at: [0, 3, 0], anchor: [0, 3.2, 0], length: 0.2 }] })",
  pitfalls: ['Coarse meshes (a few hundred points) are enough for awnings and tarps, and fast; fine ones need more substeps to stay unstretched.', 'A point needs a pin or a tie somewhere, or the cloth just falls.'],
  cook(ctx, [src, groundGeo], s) {
    const { tri } = triangulate(src);
    if (!tri.length) ctx.fail('nothing_to_simulate', 'The cloth input has no polygons.');
    const tris = Int32Array.from(tri, v => src.vertPoint[v]);
    if (s.bakeFps && s.fps % s.bakeFps) ctx.fail('setting_range', `bakeFps (${s.bakeFps}) must divide fps (${s.fps}).`);
    const P = src.P, n = src.pointCount, pin = src.points.has('pin') ? src.points.data('pin') : null;
    const nearest = at => { let best = 0, d = Infinity; for (let i = 0; i < n; i++) { const e = (P[i * 3] - at[0]) ** 2 + (P[i * 3 + 1] - at[1]) ** 2 + (P[i * 3 + 2] - at[2]) ** 2; if (e < d) { d = e; best = i; } } return best; };
    const hf = groundGeo ? [...groundGeo.fields.values()].find(f => f.kind === 'height' && f.layers.has('height')) : null;
    if (groundGeo && !hf) ctx.fail('missing_layer', 'The ground input has no height field with a height layer.');
    const ground = hf ? (() => { const h = hf.layer('height'), [nx, nz] = hf.dims; return (x, z) => { const qx = (x - hf.origin[0]) / hf.dx - 0.5, qz = (z - hf.origin[2]) / hf.dx - 0.5, i = Math.floor(qx), k = Math.floor(qz), tx = qx - i, tz = qz - k; const at = (a, b) => h[Math.min(nz - 1, Math.max(0, k + b)) * nx + Math.min(nx - 1, Math.max(0, i + a))]; return (at(0, 0) * (1 - tx) + at(1, 0) * tx) * (1 - tz) + (at(0, 1) * (1 - tx) + at(1, 1) * tx) * tz; }; })() : null;
    const sim = createCloth({ P, tris, density: s.density, pinned: pin ? Uint8Array.from(pin, x => x > 0 ? 1 : 0) : null, ties: s.ties.map(t => ({ point: nearest(t.at), anchor: t.anchor, length: t.length, strength: t.strength })),
      stretch: s.stretch, tension: s.tension, bend: s.bend, damping: s.damping, drag: s.drag, ground, boxes: s.obstacles, thickness: s.thickness, rain: s.rain / 3600, capacity: s.capacity });
    const base = s.wind, gust = s.gust;
    const wind = (base[0] || base[1] || base[2]) ? (x, y, z, t) => { const f = 1 + gust * (Math.sin(t * 1.3 + x * 0.2) * 0.6 + Math.sin(t * 3.1 + z * 0.37) * 0.4); return [base[0] * f, base[1] * f, base[2] * f]; } : null;
    const steps = Math.round(s.seconds * s.fps), every = s.bakeFps ? s.fps / s.bakeFps : 0, frames = [];
    // (the frames it records, every point's position in each, held to the node's limits before the run)
    if (every) { const nf = Math.floor(steps / every) + 1; plannedFits(ctx.limits, { values: nf * (n) * 3 + nf }, `cloth (${nf} frames of ${n} points)`); }
    let spilled = 0, waterMax = 0;
    for (let k = 0; k < steps; k++) {
      sim.step(1 / s.fps, s.substeps, wind, k / s.fps);
      for (const e of sim.spills) spilled += e.mass;
      waterMax = Math.max(waterMax, sim.waterTotal());
      if (every && (k + 1) % every === 0) frames.push(Float32Array.from(sim.P));
      if (!Number.isFinite(sim.P[0])) ctx.fail('sim_diverged', 'The cloth blew up.', { hint: 'Use more substeps, or less drag or wind.' });
    }
    const out = src.clone();
    out.points.set('P', 'f32', 3, Float32Array.from(sim.P));
    out.points.set('v', 'f32', 3, Float32Array.from(sim.V));
    out.points.set('water', 'f32', 1, Float32Array.from(sim.water));
    if (frames.length) { const data = new Float32Array(frames.length * n * 3); frames.forEach((f, q) => data.set(f, q * n * 3)); out.frames = { fps: s.bakeFps, times: Float32Array.from(frames, (_, q) => (q + 1) / s.bakeFps), attribs: new Map([['P', { size: 3, data }]]) }; }
    out.detail.cloth = { points: n, triangles: tris.length / 3, seconds: steps / s.fps, broken: sim.broken, spilled, waterMax, water: sim.waterTotal(), stretch: sim.stretch() };
    return out;
  },
};

export default [cloth];
