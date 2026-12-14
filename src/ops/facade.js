// facade: buildings from footprints. Each wall is cut into storeys and bays; a bay holds a window set into the wall (reveals,
// a frame, glass at the back, a sill), storeys are marked by ledges, the ground floor of a front wall gets shopfronts (glass,
// roller shutters, doors) under a fascia, and the roof a parapet and the things roofs carry (water tanks, plant, stair huts,
// masts). Everything is plain polygons with the attributes a renderer needs to texture and light it: uv in metres, a
// material id, and per window its own coordinates for interior mapping (rooms seen through the glass).
import { Geometry } from '../geo/geometry.js';
import { rng, hash01 } from '../rand.js';
import { fail } from '../errors.js';
import { GEO_LIMITS, nodeMemory, overLimit, workCounter } from '../geo/limits.js';

export const MAT = { wall: 0, frame: 1, glass: 2, trim: 3, shopGlass: 4, shutter: 5, fascia: 6, roof: 7, parapet: 8, roofStuff: 9, door: 10, unit: 11, beacon: 12, grille: 13 };

// polygon triangulation by ear clipping (simple polygons in x, z); mem: the node's account its corner list is counted on;
// work: the op's count of its work (each pass over the corners, and each corner tested inside a candidate ear: a footprint
// with no ear to cut passes over its corners n^2 times)
function earClip(pts, mem, work = null) {
  const n = pts.length, idx = mem.alloc(Array, n, "a roof's corners"), tris = [];
  for (let k = 0; k < n; k++) idx[k] = k;
  let area = 0; for (let k = 0; k < n; k++) { const a = pts[k], b = pts[(k + 1) % n]; area += a[0] * b[1] - b[0] * a[1]; }
  const ccw = area > 0, cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const inside = (p, a, b, c) => { const d1 = cross(a, b, p), d2 = cross(b, c, p), d3 = cross(c, a, p); return ccw ? d1 >= 0 && d2 >= 0 && d3 >= 0 : d1 <= 0 && d2 <= 0 && d3 <= 0; };
  let guard = 0;
  while (idx.length > 3 && guard++ < n * n) {
    if (work) work.add(idx.length);
    for (let k = 0; k < idx.length; k++) {
      const i0 = idx[(k + idx.length - 1) % idx.length], i1 = idx[k], i2 = idx[(k + 1) % idx.length], c = cross(pts[i0], pts[i1], pts[i2]);
      if (ccw ? c <= 0 : c >= 0) continue;
      if (work) work.add(idx.length);
      if (idx.some(j => j !== i0 && j !== i1 && j !== i2 && inside(pts[j], pts[i0], pts[i1], pts[i2]))) continue;
      tris.push([i0, i1, i2]); idx.splice(k, 1); break;
    }
  }
  if (idx.length === 3) tris.push(idx.slice());
  return tris;
}

// the object settings' numbers, each held to a range (shares of a bay or a storey, sizes in metres, counts of roof clutter):
// the settings' own checks, and the same ranges for a building's prim attributes that stand in for them (window_width...)
const OBJECT_RANGES = {
  window: { width: [0, 1], height: [0, 1], sill: [0, 100], recess: [0, 10], frame: [0, 10] },
  ledge: { every: [0, 1000], depth: [0, 10], height: [0, 10] },
  shop: { shutter: [0, 1], door: [0, 1], recess: [0, 10], fascia: [0, 100], pillar: [0, 100] },
  roof: { tanks: [0, 64], plant: [0, 64], hut: [0, 1], mast: [0, 1] },
};
// the tallest building (m): its storeys are walked one by one
const FACADE_MAX_HEIGHT = 1000;
// an object setting of numbers with known keys only (a misspelt key is an error, not silently ignored), each in its range
const numbersObject = ranges => (v, key, op, node) => {
  const keys = Object.keys(ranges);
  for (const [k, x] of Object.entries(v)) {
    if (!keys.includes(k)) fail('setting_type', `${op.name} setting '${key}' has no '${k}' (node '${node}'); it takes ${keys.join(', ')}.`, { node, op: op.name });
    const [min, max] = ranges[k];
    if (typeof x !== 'number' || !Number.isFinite(x) || x < min || x > max) fail('setting_type', `${op.name} setting '${key}.${k}' must be a number from ${min} to ${max} (node '${node}'), got ${JSON.stringify(x)}.`, { node, op: op.name });
  }
  return structuredClone(v);
};

const facade = {
  name: 'facade', version: 5, category: 'build',
  summary: 'Buildings from footprints: walls cut into storeys and bays with recessed windows (reveals, frames, glass, sills) or bay windows or ribbon windows, security grilles, balconies (open or caged), fins, ledges and a cornice, shopfronts on front walls (glass, roller shutters, doors, a fascia), units hung under windows, a parapet and roof clutter (tanks, plant, stair huts, masts). Any setting can differ per building (prim attributes). Writes uv in metres, a material id and per-window coordinates for interior mapping.',
  inputs: { min: 1, max: 1, doc: 'Closed polygons (footprints) at ground height. Prim attributes used if present: height, floor (storey height), seed, front (a direction: walls facing it get shopfronts), lod (0 full detail, 1 flat). All number prim attributes are carried to the points.' },
  settings: {
    height: { type: 'number', default: 20, min: 1, max: FACADE_MAX_HEIGHT, doc: `Height (m) where a footprint has no height attribute, at most ${FACADE_MAX_HEIGHT} (a height attribute too).` },
    floor: { type: 'number', default: 3.2, min: 2, doc: 'Storey height (m) where a footprint has no floor attribute.' },
    groundFloor: { type: 'number', default: 4.2, min: 2, max: 100, doc: 'Height of the ground storey on walls with shopfronts (m).' },
    bay: { type: 'vec2', min: 0.5, default: [2.6, 3.8], doc: 'Range of bay widths (m); each wall is divided into whole bays within it.' },
    window: { type: 'object', check: numbersObject(OBJECT_RANGES.window), default: { width: 0.58, height: 0.56, sill: 0.85, recess: 0.16, frame: 0.05 }, doc: 'Window: width as a share of the bay, height as a share of the storey (each 0 to 1), sill height above the floor (m, at most 100), recess depth and frame width (m, at most 10).' },
    sill: { type: 'vec2', min: 0, default: [0.07, 0.06], doc: 'Sill depth out from the wall and thickness (m); 0 depth: none.' },
    ledge: { type: 'object', check: numbersObject(OBJECT_RANGES.ledge), default: { every: 1, depth: 0.12, height: 0.16 }, doc: 'A band at every Nth storey line (0: none, at most 1000), its depth and height (m, at most 10).' },
    shopfronts: { type: 'enum', values: ['front', 'all', 'none'], default: 'front', doc: "Which walls get shopfronts: those facing the footprint's front attribute, all of them, or none." },
    shop: { type: 'object', check: numbersObject(OBJECT_RANGES.shop), default: { shutter: 0.35, door: 0.15, recess: 0.35, fascia: 0.75, pillar: 0.3 }, doc: 'Shopfronts: share of bays with a roller shutter down, share that are doors (each 0 to 1), recess depth (m, at most 10), fascia height and the pillar between bays (m, at most 100).' },
    units: { type: 'number', default: 0.2, min: 0, max: 1, doc: 'Share of windows with a unit (an air conditioner) hung under them.' },
    parapet: { type: 'vec2', min: 0, default: [0.9, 0.22], doc: 'Parapet height and thickness (m); 0 height: none.' },
    roof: { type: 'object', check: numbersObject(OBJECT_RANGES.roof), default: { tanks: 2, plant: 4, hut: 0.6, mast: 0.5 }, doc: 'Roof clutter: up to this many water tanks and plant boxes (at most 64), the chance of a stair hut and of a mast (with a beacon).' },
    balconies: { type: 'number', default: 0, min: 0, max: 1, doc: 'Share of upper-storey bays with a balcony: a slab out from the wall with a low wall along its edge.' },
    balconyStyle: { type: 'number', default: 0, min: 0, max: 1, doc: '0: open balconies; 1: caged (barred up to the storey above and roofed, as in old Hong Kong blocks).' },
    bayWindows: { type: 'number', default: 0, min: 0, max: 1, doc: 'Share of windows built out from the wall as bay windows (glass on three sides).' },
    grilles: { type: 'number', default: 0, min: 0, max: 1, doc: 'Share of windows with a security grille of bars in front.' },
    fins: { type: 'number', default: 0, min: 0, max: 10, doc: 'Depth (m) of vertical fins between the bays above the ground storey; 0: none.' },
    ribbon: { type: 'number', default: 0, min: 0, max: 1, doc: '1: ribbon windows, each running the whole bay but for a narrow mullion (offices).' },
    cornice: { type: 'number', default: 0, min: 0, max: 100, doc: 'Height (m) of a cornice band round the top of the walls; 0: none.' },
    seed: { type: 'number', default: 0 },
  },
  reads: ['P', 'prims: height?, floor?, seed?, front?, lod?, and any setting by name (window_width, ledge_every, bay_min, bay_max, sill_depth, parapet_height, balconies, grilles, ...)'],
  writes: ['points: N, uv (m), mat (see MAT), wall, bld, level, wuv and wsize and wid (windows and shop glass), the carried prim attributes', 'detail.facade (counts; frames: per wall o, T, N, L, H, bld, lod, front; units: flat [x, y, z, nx, nz, width] per unit; plant: flat [x, y, z, w, h, d] per roof box; sills: flat [x, y, z, nx, nz, width, depth] per window, the middle of its sill\'s top; sillKind: per sill 0 a plain window, 1 behind a grille, 2 a bay window)'],
  example: "g.facade('blocks', footprints, { floor: 3.2, shopfronts: 'front' })",
  pitfalls: [
    'mat ids: 0 wall, 1 frame, 2 glass, 3 trim (sills, ledges, balconies, fins, cornices), 4 shop glass, 5 shutter, 6 fascia, 7 roof, 8 parapet, 9 roof stuff, 10 door, 11 unit, 12 beacon, 13 grille (bars).',
    'Each building can have its own settings: a prim attribute named like the setting overrides it (window_width, ledge_every, shop_shutter, bay_min, bay_max, sill_depth, sill_height, parapet_height, parapet_thickness, balconies, grilles, ribbon, ...).',
    'uv runs left to right as seen from outside each wall; interior mapping wants wuv (0..1 across a pane), wsize (m) and the face normal.',
    'Thousands of windows make a lot of polygons: give distant buildings lod 1 (flat glass, no reveals, sills or clutter).',
  ],
  cook(ctx, [src], S0) {
    // (its roofs' ear clipping, corners looked at, counted as they go: WORK_LIMITS.roofs)
    const roofWork = workCounter(ctx.limits, 'roofs', { where: 'facade', product: "corners looked at in its roofs' ear clipping", ask: 'Simpler footprints: fewer corners, none in a line or crossing' });
    // the settings, then each building's own (prim attributes named like them override them): s, W, LG, SH and RF are reset
    // for every building, and the helpers below read whichever building is being built
    const pairKeys = { bay: ['min', 'max'], sill: ['depth', 'height'], parapet: ['height', 'thickness'] };
    const scalarKeys = ['groundFloor', 'units', 'balconies', 'balconyStyle', 'bayWindows', 'grilles', 'fins', 'ribbon', 'cornice'];
    // (a building's own value is held to the range of the setting it stands for: an attribute is no way round a bound)
    const rangeOf = k => [facade.settings[k].min ?? -Infinity, facade.settings[k].max ?? Infinity];
    const own = (p, name, v, [lo, hi]) => {
      if (!(Number.isFinite(v) && v >= lo && v <= hi)) ctx.fail('setting_range', `Footprint ${p}'s prim attribute '${name}' is ${v}; like the setting it stands for, it must be ${hi === Infinity ? `at least ${lo}` : `from ${lo} to ${hi}`}.`, { hint: 'Fix the attribute upstream, or delete it to use the setting.' });
      return v;
    };
    const settingsFor = p => {
      const o = { ...S0, window: { ...S0.window }, ledge: { ...S0.ledge }, shop: { ...S0.shop }, roof: { ...S0.roof }, bay: S0.bay.slice(), sill: S0.sill.slice(), parapet: S0.parapet.slice() };
      const at = (name, range) => (src.prims.has(name) && src.prims.get(name).size === 1 ? own(p, name, src.prims.data(name)[p], range) : undefined);
      for (const k of scalarKeys) { const v = at(k, rangeOf(k)); if (v !== undefined) o[k] = v; }
      for (const [k, subs] of Object.entries(OBJECT_RANGES)) for (const [sub, range] of Object.entries(subs)) { const v = at(`${k}_${sub}`, range); if (v !== undefined) o[k][sub] = v; }
      for (const [k, subs] of Object.entries(pairKeys)) subs.forEach((sub, i) => { const v = at(`${k}_${sub}`, rangeOf(k)); if (v !== undefined) o[k][i] = v; });
      return o;
    };
    let s = S0, W, LG, SH, RF;
    const useSettings = o => { s = o; W = { width: 0.58, height: 0.56, sill: 0.85, recess: 0.16, frame: 0.05, ...o.window }; LG = { every: 1, depth: 0.12, height: 0.16, ...o.ledge }; SH = { shutter: 0.35, door: 0.15, recess: 0.35, fascia: 0.75, pillar: 0.3, ...o.shop }; RF = { tanks: 2, plant: 4, hut: 0.6, mast: 0.5, ...o.roof }; };
    useSettings(S0);
    const P = src.P, A = name => src.prims.has(name) ? src.prims.get(name) : null;
    const hA = A('height'), fA = A('floor'), sA = A('seed'), frA = A('front'), lA = A('lod');
    const carry = src.prims.names().filter(n => src.prims.get(n).type !== 'str' && !['N', 'uv', 'mat', 'wall', 'bld', 'level', 'wuv', 'wsize', 'wid'].includes(n)).map(n => src.prims.get(n));
    const out = { P: [], N: [], uv: [], mat: [], wall: [], bld: [], level: [], wuv: [], wsize: [], wid: [], carried: carry.map(() => []) };
    const polys = [];
    let cur = { bld: 0, wall: -1, level: 0, carry: [] }, nWin = 0, nShop = 0, nBld = 0, wallId = 0, nBays = 0;
    const wallFrames = [];   // per wall: its frame (origin at the bottom of its u = 0 end, T along, N out), length, height
    // where things were hung, for putting real models in their place: units (centre x, y, z, the wall's outward nx, nz, width),
    // roof plant (base centre x, y, z, width, height, depth), and window sills (the middle of the ledge a pot can stand on,
    // from the glass out over the sill: x, y, z, nx, nz, width, depth; and per sill its kind: 0 a plain window, 1 one behind a
    // grille, 2 a bay window)
    const anchors = { units: [], plant: [], sills: [], sillKind: [] };
    const at3 = (F, u, v, w) => [F.o[0] + F.T[0] * u + F.N[0] * w, F.o[1] + v, F.o[2] + F.T[2] * u + F.N[2] * w];
    const win0 = [0, 0, 0, 0, 0];   // wuv, wsize, wid when not a window
    // (checked as it grows: the buildings never hold more points than the node may have, however tall or cluttered, nor more
    // values: each point holds 17 (P, N, uv, mat, wall, bld, level, wuv, wsize, wid) and every carried prim attribute's)
    const most = ctx.limits?.points ?? GEO_LIMITS.points, maxValues = ctx.limits?.values ?? GEO_LIMITS.values;
    const perPoint = 17 + carry.reduce((t, a) => t + a.size, 0), byValues = Math.floor(maxValues / perPoint) < most, room = byValues ? Math.floor(maxValues / perPoint) : most;
    const tooMany = () => (byValues
      ? overLimit(`facade would make more than ${room} points of ${perPoint} values each (P, N, uv, mat, wall, bld, level, wuv, wsize, wid and the carried prim attributes), more than the ${maxValues} values a node may have (GEO_LIMITS.values)`, 'Fewer or lower buildings, larger bays, less roof clutter, or fewer prim attributes on the footprints.')
      : overLimit(`facade: more than ${most} points (GEO_LIMITS.points)`, 'Fewer or lower buildings, larger bays, or less roof clutter.'));

    // one quad, its corners ordered so its normal is `want` (world vectors); uv per corner; optional window data per corner
    const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], crs = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const emit = (corners, want, mat, uvs, win = null) => {
      let c = corners, u = uvs, w = win;
      const n = crs(sub(c[1], c[0]), sub(c[2], c[0]));
      if (n[0] * want[0] + n[1] * want[1] + n[2] * want[2] < 0) { c = [c[0], c[3], c[2], c[1]]; u = [u[0], u[3], u[2], u[1]]; if (w) w = [w[0], w[3], w[2], w[1]]; }
      const l = Math.hypot(...want) || 1, nn = want.map(x => x / l), b = out.P.length / 3;
      if (b + 4 > room) tooMany();
      c.forEach((p, k) => {
        out.P.push(p[0], p[1], p[2]); out.N.push(...nn); out.uv.push(u[k][0], u[k][1]); out.mat.push(mat); out.wall.push(cur.wall); out.bld.push(cur.bld); out.level.push(cur.level);
        const ww = w ? w[k] : win0; out.wuv.push(ww[0], ww[1]); out.wsize.push(ww[2], ww[3]); out.wid.push(ww[4]);
        cur.carry.forEach((vals, i) => out.carried[i].push(...vals));
      });
      polys.push([b, b + 1, b + 2, b + 3]);
    };
    const tri = (corners, want, mat, uvs) => {
      let c = corners, u = uvs;
      const n = crs(sub(c[1], c[0]), sub(c[2], c[0]));
      if (n[0] * want[0] + n[1] * want[1] + n[2] * want[2] < 0) { c = [c[0], c[2], c[1]]; u = [u[0], u[2], u[1]]; }
      const b = out.P.length / 3;
      if (b + 3 > room) tooMany();
      c.forEach((p, k) => {
        out.P.push(p[0], p[1], p[2]); out.N.push(...want); out.uv.push(u[k][0], u[k][1]); out.mat.push(mat); out.wall.push(cur.wall); out.bld.push(cur.bld); out.level.push(cur.level);
        out.wuv.push(0, 0); out.wsize.push(0, 0); out.wid.push(0); cur.carry.forEach((vals, i) => out.carried[i].push(...vals));
      });
      polys.push([b, b + 1, b + 2]);
    };
    // a box from its min and max corner in a frame (o origin, T along, U up, N out); faces listed are emitted
    const boxIn = (F, u0, v0, w0, u1, v1, w1, mat, faces = 'tbfnlr') => {
      const at = (u, v, w) => [F.o[0] + F.T[0] * u + F.N[0] * w, F.o[1] + v, F.o[2] + F.T[2] * u + F.N[2] * w];
      const T = F.T, N = F.N, neg = x => x.map(c => -c);
      if (faces.includes('t')) emit([at(u0, v1, w0), at(u1, v1, w0), at(u1, v1, w1), at(u0, v1, w1)], [0, 1, 0], mat, [[u0, w0], [u1, w0], [u1, w1], [u0, w1]]);
      if (faces.includes('b')) emit([at(u0, v0, w0), at(u1, v0, w0), at(u1, v0, w1), at(u0, v0, w1)], [0, -1, 0], mat, [[u0, w0], [u1, w0], [u1, w1], [u0, w1]]);
      if (faces.includes('f')) emit([at(u0, v0, w1), at(u1, v0, w1), at(u1, v1, w1), at(u0, v1, w1)], N, mat, [[u0, v0], [u1, v0], [u1, v1], [u0, v1]]);
      if (faces.includes('n')) emit([at(u0, v0, w0), at(u1, v0, w0), at(u1, v1, w0), at(u0, v1, w0)], neg(N), mat, [[u0, v0], [u1, v0], [u1, v1], [u0, v1]]);
      if (faces.includes('l')) emit([at(u0, v0, w0), at(u0, v0, w1), at(u0, v1, w1), at(u0, v1, w0)], neg(T), mat, [[w0, v0], [w1, v0], [w1, v1], [w0, v1]]);
      if (faces.includes('r')) emit([at(u1, v0, w0), at(u1, v0, w1), at(u1, v1, w1), at(u1, v1, w0)], T, mat, [[w0, v0], [w1, v0], [w1, v1], [w0, v1]]);
    };
    // a flat rectangle on the wall plane at depth w (negative: into the building), facing out
    const rect = (F, u0, v0, u1, v1, w, mat, win = null) => {
      const at = (u, v) => [F.o[0] + F.T[0] * u + F.N[0] * w, F.o[1] + v, F.o[2] + F.T[2] * u + F.N[2] * w];
      emit([at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)], F.N, mat, [[u0, v0], [u1, v0], [u1, v1], [u0, v1]], win);
    };
    // an opening in the wall: the wall around it is left to the caller; reveals into depth d, then glass (or a panel)
    const opening = (F, u0, v0, u1, v1, d, backMat, r, { frame = W.frame, sill = true, floorFace = false } = {}) => {
      const at = (u, v, w) => [F.o[0] + F.T[0] * u + F.N[0] * w, F.o[1] + v, F.o[2] + F.T[2] * u + F.N[2] * w];
      const neg = x => x.map(c => -c);
      emit([at(u0, v0, 0), at(u0, v0, -d), at(u0, v1, -d), at(u0, v1, 0)], F.T, MAT.wall, [[0, v0], [d, v0], [d, v1], [0, v1]]);            // left reveal faces +T
      emit([at(u1, v0, 0), at(u1, v0, -d), at(u1, v1, -d), at(u1, v1, 0)], neg(F.T), MAT.wall, [[0, v0], [d, v0], [d, v1], [0, v1]]);       // right reveal
      emit([at(u0, v1, 0), at(u1, v1, 0), at(u1, v1, -d), at(u0, v1, -d)], [0, -1, 0], MAT.wall, [[u0, 0], [u1, 0], [u1, d], [u0, d]]);       // soffit
      emit([at(u0, v0, 0), at(u1, v0, 0), at(u1, v0, -d), at(u0, v0, -d)], [0, 1, 0], floorFace ? MAT.trim : MAT.trim, [[u0, 0], [u1, 0], [u1, d], [u0, d]]);   // inner sill / threshold
      const wid = r(), ww = u1 - u0, wh = v1 - v0;
      const winAt = (a, b) => [a, b, ww, wh, wid];
      rect(F, u0, v0, u1, v1, -d, backMat, (backMat === MAT.glass || backMat === MAT.shopGlass) ? [winAt(0, 0), winAt(1, 0), winAt(1, 1), winAt(0, 1)] : null);
      if (frame > 0 && (backMat === MAT.glass || backMat === MAT.shopGlass)) {
        const fz = -d + 0.012, f = frame;
        rect(F, u0, v0, u0 + f, v1, fz, MAT.frame); rect(F, u1 - f, v0, u1, v1, fz, MAT.frame);
        rect(F, u0 + f, v0, u1 - f, v0 + f, fz, MAT.frame); rect(F, u0 + f, v1 - f, u1 - f, v1, fz, MAT.frame);
        if (ww > 1.05) { const um = (u0 + u1) / 2; rect(F, um - f / 2, v0 + f, um + f / 2, v1 - f, fz, MAT.frame); }
        if (wh > 1.4 && r() < 0.6) { const vt = v0 + wh * 0.72; rect(F, u0 + f, vt - f / 2, u1 - f, vt + f / 2, fz, MAT.frame); }
      }
      if (backMat === MAT.glass) nWin++; else if (backMat === MAT.shopGlass) nShop++;
      if (sill && s.sill[0] > 0) { boxIn(F, u0 - 0.06, v0 - s.sill[1], 0, u1 + 0.06, v0, s.sill[0], MAT.trim, 'tbflr'); anchors.sills.push(...at3(F, (u0 + u1) / 2, v0, -d / 2), F.N[0], F.N[2], u1 - u0, d + s.sill[0]); anchors.sillKind.push(0); }
    };

    // a bay window: glass built out from the wall by `out` on three sides, a roof and a floor of trim; the wall's hole behind
    const bayWindow = (F, u0, v0, u1, v1, out, r) => {
      const at = (u, v, w) => [F.o[0] + F.T[0] * u + F.N[0] * w, F.o[1] + v, F.o[2] + F.T[2] * u + F.N[2] * w], neg = x => x.map(c => -c);
      const wid = r(), ww = u1 - u0, wh = v1 - v0, win = k => [[0, 0, ww, wh, wid], [1, 0, ww, wh, wid], [1, 1, ww, wh, wid], [0, 1, ww, wh, wid]][k];
      rect(F, u0, v0, u1, v1, out, MAT.glass, [win(0), win(1), win(2), win(3)]); nWin++;
      for (const [u, n] of [[u0, neg(F.T)], [u1, F.T]]) emit([at(u, v0, 0), at(u, v0, out), at(u, v1, out), at(u, v1, 0)], n, MAT.glass, [[0, v0], [out, v0], [out, v1], [0, v1]], [[0, 0, out, wh, wid], [1, 0, out, wh, wid], [1, 1, out, wh, wid], [0, 1, out, wh, wid]]);
      boxIn(F, u0 - 0.05, v1, 0, u1 + 0.05, v1 + 0.12, out + 0.05, MAT.trim, 'tbflr'); boxIn(F, u0 - 0.05, v0 - 0.12, 0, u1 + 0.05, v0, out + 0.05, MAT.trim, 'tbflr');
      const f = W.frame, fz = out + 0.01; rect(F, u0, v0, u0 + f, v1, fz, MAT.frame); rect(F, u1 - f, v0, u1, v1, fz, MAT.frame);
      anchors.sills.push(...at3(F, (u0 + u1) / 2, v0, out / 2), F.N[0], F.N[2], u1 - u0, out); anchors.sillKind.push(2);
    };
    // a security grille: bars a hand's breadth in front of a window, a frame round them
    const grille = (F, u0, v0, u1, v1, w) => {
      // (each bar a flat strip facing out: at any distance a bar looks the same, at a third of the polygons)
      const n = Math.max(2, Math.round((u1 - u0) / 0.15));
      for (let k = 0; k <= n; k++) { const u = u0 + (u1 - u0) * k / n; rect(F, u - 0.012, v0, u + 0.012, v1, w, MAT.grille); }
      for (const v of [v0, (v0 + v1) / 2, v1]) boxIn(F, u0, v - 0.015, w - 0.012, u1, v + 0.015, w + 0.012, MAT.grille, 'tbf');
      for (const u of [u0, u1]) boxIn(F, u - 0.015, v0, 0, u + 0.015, v1, w, MAT.grille, 'flr');
    };
    // a balcony: the slab, a low wall along its edge and ends; caged: bars from the wall top to a roof under the storey above
    const balcony = (F, u0, u1, vb, vh, depth, caged) => {
      boxIn(F, u0, vb - 0.08, 0, u1, vb + 0.06, depth, MAT.trim, 'tbflr');
      boxIn(F, u0, vb + 0.06, depth - 0.08, u1, vb + 0.95, depth, MAT.wall, 'tflrn');
      for (const u of [u0, u1 - 0.08]) boxIn(F, u, vb + 0.06, 0, u + 0.08, vb + 0.95, depth - 0.08, MAT.wall, 'tflr');
      if (caged) {
        const top = vb + vh - 0.06, n = Math.max(2, Math.round((u1 - u0) / 0.15));
        for (let k = 0; k <= n; k++) { const u = u0 + (u1 - u0) * k / n; rect(F, u - 0.014, vb + 0.95, u + 0.014, top, depth - 0.03, MAT.grille); }
        for (const d of [0.33, 0.67]) { boxIn(F, u0 - 0.012, vb + 0.95, depth * d - 0.012, u0 + 0.012, top, depth * d + 0.012, MAT.grille, 'lr'); boxIn(F, u1 - 0.012, vb + 0.95, depth * d - 0.012, u1 + 0.012, top, depth * d + 0.012, MAT.grille, 'lr'); }
        boxIn(F, u0, top, 0, u1, top + 0.05, depth, MAT.trim, 'tbflr');
      }
    };
    // (a footprint's points and its carried prim attributes, copied into plain arrays one building at a time: the most a
    // footprint has, counted once)
    {
      let most = 0; for (let p = 0; p < src.primCount; p++) if (src.primClosed[p]) most = Math.max(most, src.primStart[p + 1] - src.primStart[p]);
      const carried = carry.reduce((t, a) => t + a.size, 0);
      (ctx.alloc ? ctx : nodeMemory(ctx.limits, 'facade')).reserve(2 * (most + carried), `a building's footprint points and carried prim attributes (plain arrays: ${most} points, the most one has, and ${carried} numbers)`);
    }
    for (let p = 0; p < src.primCount; p++) {
      if (!src.primClosed[p]) continue;
      const ids = Array.from(src.vertPoint.subarray(src.primStart[p], src.primStart[p + 1]));
      if (ids.length < 3) continue;
      const pts = ids.map(i => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]);
      useSettings(settingsFor(p));
      const y0 = Math.min(...pts.map(q => q[1])), H = hA ? own(p, 'height', hA.data[p], rangeOf('height')) : s.height, FH = fA ? own(p, 'floor', fA.data[p], rangeOf('floor')) : s.floor;
      const bseed = sA ? sA.data[p] : p, r = rng(Math.floor(hash01(s.seed, bseed, 7) * 2 ** 31)), lod = lA ? lA.data[p] : 0;
      const front = frA ? [frA.data[p * 3], frA.data[p * 3 + 1], frA.data[p * 3 + 2]] : null;
      cur = { bld: nBld++, wall: -1, level: 0, carry: carry.map(a => Array.from(a.data.subarray(p * a.size, (p + 1) * a.size))) };
      let area = 0; for (let k = 0; k < pts.length; k++) { const a = pts[k], b = pts[(k + 1) % pts.length]; area += a[0] * b[2] - b[0] * a[2]; }
      const top = y0 + H;
      // the walls' frames; which face the front (shopfronts); one ground storey height for the whole building so storeys meet
      const walls = [];
      for (let k = 0; k < pts.length; k++) {
        const a = pts[k], b = pts[(k + 1) % pts.length], dx = b[0] - a[0], dz = b[2] - a[2], L = Math.hypot(dx, dz);
        if (L < 0.5) continue;
        // outward normal; u runs along cross(up, N) so uv reads left to right from outside
        const N = area > 0 ? [dz / L, 0, -dx / L] : [-dz / L, 0, dx / L], T = [N[2], 0, -N[0]];
        const o0 = (T[0] * dx + T[2] * dz) > 0 ? a : b;
        walls.push({ L, F: { o: [o0[0], y0, o0[2]], T, N }, isFront: s.shopfronts === 'all' || (s.shopfronts === 'front' && !!front && N[0] * front[0] + N[2] * front[2] > 0.7) });
      }
      const G = walls.some(w => w.isFront) ? s.groundFloor : FH;

      for (const { L, F, isFront } of walls) {
        cur.wall = wallId++; cur.level = 0;
        wallFrames.push({ o: F.o, T: F.T, N: F.N, L, H: H + (s.parapet[0] > 0 ? s.parapet[0] : 0), bld: cur.bld, lod, front: isFront });
        const storeys = Math.max(1, Math.floor((H - G) / FH) + 1);
        const bays = Math.max(1, Math.round(L / ((s.bay[0] + s.bay[1]) / 2 * (0.9 + 0.2 * r()))));
        // (bays are walked whether or not a window fits in them: no more of them in all than the node may have points)
        if ((nBays += bays) > most) overLimit(`facade: more than ${most} bays along the walls (GEO_LIMITS.points)`, 'Shorter walls, or wider bays.');
        const BW = L / bays;
        const levelY = lv => lv === 0 ? 0 : G + (lv - 1) * FH, levelH = lv => lv === 0 ? G : FH;
        if (lod >= 1) {
          // flat: one wall plane, glass panes just proud of it
          rect(F, 0, 0, L, H, 0, MAT.wall);
          for (let lv = isFront ? 1 : 0; lv < storeys; lv++) for (let bi = 0; bi < bays; bi++) {
            cur.level = lv;
            const ww = BW * W.width, wh = levelH(lv) * W.height, u0 = bi * BW + (BW - ww) / 2, v0 = levelY(lv) + Math.min(W.sill, levelH(lv) - wh - 0.3), id = r();
            if (v0 + wh > H - 0.3) continue;
            rect(F, u0, v0, u0 + ww, v0 + wh, 0.012, MAT.glass, [[0, 0, ww, wh, id], [1, 0, ww, wh, id], [1, 1, ww, wh, id], [0, 1, ww, wh, id]]); nWin++;
          }
          continue;
        }
        for (let lv = 0; lv < storeys; lv++) {
          cur.level = lv;
          const vb = levelY(lv), vh = Math.min(levelH(lv), H - vb);
          if (vh <= 0.05) break;
          for (let bi = 0; bi < bays; bi++) {
            const cu0 = bi * BW, cu1 = cu0 + BW;
            if (lv === 0 && isFront) {
              // a shopfront: pillars either side, a fascia over the opening, and glass, a shutter or a door at the back
              const pu0 = cu0 + SH.pillar / 2, pu1 = cu1 - SH.pillar / 2, ov1 = vh - SH.fascia, kind = r();
              rect(F, cu0, 0, pu0, vh, 0, MAT.wall); rect(F, pu1, 0, cu1, vh, 0, MAT.wall);
              rect(F, pu0, ov1, pu1, vh, 0.04, MAT.fascia); boxIn(F, pu0, ov1, 0, pu1, vh, 0.04, MAT.fascia, 'tblr');
              const back = kind < SH.shutter ? MAT.shutter : kind < SH.shutter + SH.door ? MAT.door : MAT.shopGlass;
              opening(F, pu0, 0, pu1, ov1, SH.recess, back, r, { sill: false, floorFace: true, frame: back === MAT.shopGlass ? 0.06 : 0 });
              continue;
            }
            const ww = s.ribbon >= 0.5 ? BW - 0.12 : BW * W.width, wh = vh * W.height, wu0 = cu0 + (BW - ww) / 2, wu1 = wu0 + ww;
            const wv0 = vb + Math.min(W.sill, vh - wh - 0.25), wv1 = wv0 + wh;
            if (wv1 > H - 0.2 || wh < 0.4) { rect(F, cu0, vb, cu1, vb + vh, 0, MAT.wall); continue; }
            rect(F, cu0, vb, cu1, wv0, 0, MAT.wall); rect(F, cu0, wv1, cu1, vb + vh, 0, MAT.wall);
            rect(F, cu0, wv0, wu0, wv1, 0, MAT.wall); rect(F, wu1, wv0, cu1, wv1, 0, MAT.wall);
            if (lv > 0 && s.bayWindows > 0 && r() < s.bayWindows) bayWindow(F, wu0, wv0, wu1, wv1, 0.45, r);
            else {
              const sillsBefore = anchors.sillKind.length;
              opening(F, wu0, wv0, wu1, wv1, W.recess, MAT.glass, r);
              if (s.grilles > 0 && r() < s.grilles) { grille(F, wu0 - 0.04, wv0 - 0.02, wu1 + 0.04, wv1 + 0.04, 0.1); if (anchors.sillKind.length > sillsBefore) anchors.sillKind[sillsBefore] = 1; }
            }
            // a balcony along the bay: a slab out from the wall, a low wall on its edge, bars to the storey above if caged
            if (lv > 0 && s.balconies > 0 && r() < s.balconies) balcony(F, cu0 + 0.08, cu1 - 0.08, vb, vh, 1.0, s.balconyStyle >= 0.5);
            // a unit hung under the window: a box on two brackets
            if (s.units > 0 && lv > 0 && r() < s.units) {
              const uw = Math.min(0.85, ww * 0.8), uc = wu0 + ww * (0.3 + 0.4 * r()), uy = wv0 - 0.12 - s.sill[1];
              boxIn(F, uc - uw / 2, uy - 0.55, 0.02, uc + uw / 2, uy, 0.48, MAT.unit, 'tbflr');
              anchors.units.push(...at3(F, uc, uy - 0.275, 0.25), F.N[0], F.N[2], uw);
            }
          }
          // the rest of the band above the last full storey
          if (lv === storeys - 1 && vb + vh < H - 0.01) rect(F, 0, vb + vh, L, H, 0, MAT.wall);
          // a ledge at the storey line above
          if (LG.every > 0 && (lv + 1) % LG.every === 0 && vb + vh < H - 0.3) boxIn(F, 0, vb + vh - LG.height / 2, 0, L + LG.depth, vb + vh + LG.height / 2, LG.depth, MAT.trim, 'tbfr');
        }
        // vertical fins between the bays above the ground storey; a cornice round the top
        if (s.fins > 0) for (let bi = 0; bi <= bays; bi++) { const u = Math.min(L - 0.07, Math.max(0.07, bi * BW)); boxIn(F, u - 0.07, G, 0, u + 0.07, H, s.fins, MAT.trim, 'tbflr'); }
        if (s.cornice > 0) boxIn(F, 0, H - s.cornice, 0, L + 0.3, H, 0.3, MAT.trim, 'tbfr');
        // the parapet's outer face continues the wall; its inner face and top
        if (s.parapet[0] > 0) {
          const ph = s.parapet[0], pt = s.parapet[1];
          rect(F, 0, H, L, H + ph, 0, MAT.wall);
          const at = (u, v, w) => [F.o[0] + F.T[0] * u + F.N[0] * w, F.o[1] + v, F.o[2] + F.T[2] * u + F.N[2] * w];
          emit([at(pt, H, -pt), at(L - pt, H, -pt), at(L - pt, H + ph, -pt), at(pt, H + ph, -pt)], F.N.map(c => -c), MAT.parapet, [[pt, H], [L - pt, H], [L - pt, H + ph], [pt, H + ph]]);
          emit([at(0, H + ph, 0), at(L, H + ph, 0), at(L - pt, H + ph, -pt), at(pt, H + ph, -pt)], [0, 1, 0], MAT.parapet, [[0, 0], [L, 0], [L - pt, pt], [pt, pt]]);
        }
      }
      // the roof
      cur.wall = -1; cur.level = -1;
      const tris = earClip(pts.map(q => [q[0], q[2]]), ctx.alloc ? ctx : nodeMemory(ctx.limits, 'facade'), roofWork);
      for (const [i, j, k] of tris) tri([pts[i], pts[j], pts[k]].map(q => [q[0], top, q[2]]), [0, 1, 0], MAT.roof, [pts[i], pts[j], pts[k]].map(q => [q[0], q[2]]));
      // roof clutter, inside the parapet: tanks (as 10-sided prisms), plant boxes, a stair hut, a mast with a beacon
      const xs = pts.map(q => q[0]), zs = pts.map(q => q[2]), m = s.parapet[1] + 0.7;
      const x0 = Math.min(...xs) + m, x1 = Math.max(...xs) - m, z0 = Math.min(...zs) + m, z1 = Math.max(...zs) - m;
      if (lod < 1 && x1 - x0 > 2 && z1 - z0 > 2) {
        const RF0 = { o: [0, top, 0], T: [1, 0, 0], N: [0, 0, 1] }, taken = [];
        const place = (w, d) => { for (let t = 0; t < 12; t++) { const cx = x0 + w / 2 + r() * Math.max(0, x1 - x0 - w), cz = z0 + d / 2 + r() * Math.max(0, z1 - z0 - d); if (!taken.some(q => Math.abs(q[0] - cx) < (q[2] + w) / 2 && Math.abs(q[1] - cz) < (q[3] + d) / 2)) { taken.push([cx, cz, w, d]); return [cx, cz]; } } return null; };
        if (r() < RF.hut) { const at = place(2.6, 2.4); if (at) boxIn(RF0, at[0] - 1.3, 0, at[1] - 1.2, at[0] + 1.3, 2.7, at[1] + 1.2, MAT.roofStuff, 'tflrn'); }
        const nt = Math.floor(r() * (RF.tanks + 1));
        for (let t = 0; t < nt; t++) {
          const rad = 0.55 + r() * 0.4, h = 1.4 + r() * 1.0, at = place(rad * 2 + 0.3, rad * 2 + 0.3); if (!at) continue;
          const seg = 10, legs = 0.5;
          for (let q = 0; q < seg; q++) {
            const a0 = q / seg * Math.PI * 2, a1 = (q + 1) / seg * Math.PI * 2, c0 = [Math.cos(a0), Math.sin(a0)], c1 = [Math.cos(a1), Math.sin(a1)], am = (a0 + a1) / 2;
            emit([[at[0] + c0[0] * rad, top + legs, at[1] + c0[1] * rad], [at[0] + c1[0] * rad, top + legs, at[1] + c1[1] * rad], [at[0] + c1[0] * rad, top + legs + h, at[1] + c1[1] * rad], [at[0] + c0[0] * rad, top + legs + h, at[1] + c0[1] * rad]],
              [Math.cos(am), 0, Math.sin(am)], MAT.roofStuff, [[q / seg * 4, 0], [(q + 1) / seg * 4, 0], [(q + 1) / seg * 4, h], [q / seg * 4, h]]);
            tri([[at[0], top + legs + h, at[1]], [at[0] + c0[0] * rad, top + legs + h, at[1] + c0[1] * rad], [at[0] + c1[0] * rad, top + legs + h, at[1] + c1[1] * rad]], [0, 1, 0], MAT.roofStuff, [[0, 0], [c0[0], c0[1]], [c1[0], c1[1]]]);
          }
          for (const [lx, lz] of [[-0.6, -0.6], [0.6, -0.6], [-0.6, 0.6], [0.6, 0.6]]) boxIn(RF0, at[0] + lx * rad - 0.04, 0, at[1] + lz * rad - 0.04, at[0] + lx * rad + 0.04, legs, at[1] + lz * rad + 0.04, MAT.roofStuff, 'flrn');
        }
        const np = Math.floor(r() * (RF.plant + 1));
        for (let t = 0; t < np; t++) { const w = 0.8 + r() * 0.8, d = 0.7 + r() * 0.6, h = 0.7 + r() * 0.6, at = place(w, d); if (at) { boxIn(RF0, at[0] - w / 2, 0, at[1] - d / 2, at[0] + w / 2, h, at[1] + d / 2, MAT.unit, 'tflrn'); anchors.plant.push(at[0], top, at[1], w, h, d); } }
        if (r() < RF.mast) {
          const at = place(0.4, 0.4); if (at) { const h = 3 + r() * 4; boxIn(RF0, at[0] - 0.05, 0, at[1] - 0.05, at[0] + 0.05, h, at[1] + 0.05, MAT.roofStuff, 'flrn'); boxIn(RF0, at[0] - 0.09, h, at[1] - 0.09, at[0] + 0.09, h + 0.16, at[1] + 0.09, MAT.beacon, 'tflrn'); }
        }
      }
    }
    if (!polys.length) ctx.fail('nothing_built', 'No closed footprints with three or more points in the input.');
    const g = Geometry.fromPositions(Float32Array.from(out.P));
    g.setPolys(polys, true);
    g.points.set('N', 'f32', 3, Float32Array.from(out.N));
    g.points.set('uv', 'f32', 2, Float32Array.from(out.uv));
    g.points.set('mat', 'f32', 1, Float32Array.from(out.mat));
    g.points.set('wall', 'i32', 1, Int32Array.from(out.wall));
    g.points.set('bld', 'i32', 1, Int32Array.from(out.bld));
    g.points.set('level', 'i32', 1, Int32Array.from(out.level));
    g.points.set('wuv', 'f32', 2, Float32Array.from(out.wuv));
    g.points.set('wsize', 'f32', 2, Float32Array.from(out.wsize));
    g.points.set('wid', 'f32', 1, Float32Array.from(out.wid));
    carry.forEach((a, k) => g.points.set(a.name, a.type === 'i32' ? 'i32' : 'f32', a.size, a.type === 'i32' ? Int32Array.from(out.carried[k]) : Float32Array.from(out.carried[k])));
    g.detail.facade = { buildings: nBld, walls: wallId, windows: nWin, shopfronts: nShop, polygons: polys.length, frames: wallFrames, units: anchors.units, plant: anchors.plant, sills: anchors.sills, sillKind: anchors.sillKind };
    return g;
  },
};

export default [facade];
