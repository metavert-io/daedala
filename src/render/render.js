// Pictures of geometry, headless: polygons as lit meshes, polylines as lines, loose points as small spheres, heightfields
// as surfaces. Cameras frame the bounding box automatically, or stand where `cam` says (eye and target, with `fov`).
// `sheet` puts four views in one image; `frames` tiles chosen frames into one picture, a filmstrip framed on all of them;
// a list of geometries draws them together, each in a tint of its own.
// Colour: the Cd attribute if present, or false colour of any attribute (`color: 'v'`), with the range reported back; or a
// checker texture through the uv attribute (`checker: squares` across the unit square), to judge an unwrap. Normals: the
// vertex attribute N (per corner) where there is one, else the point attribute N, else flat.
// Looking inside and checking: `clip` ('y<2.5') cuts every triangle, line and cell at an axis plane and keeps one side (the
// camera frames what is kept); `wireframe` draws the edges over the faces; `normals` colours faces by their world normal
// (a face turned inside out shows the wrong colour); `axes` adds the world's axes and a 1 m grid.
//
// Bounded: what one render may draw (RENDER_LIMITS, beside the other limits in geo/limits.js: width, height, frames, nodes,
// and width x height x frames x nodes in all) is checked before the GPU is asked for anything; everything a render makes
// on the GPU (geometries, materials, textures, its target) is released once its pixels are read.
import { getGpu } from '../host/gpu.js';
import { encodePNG } from '../host/png.js';
import { triangulate } from '../geo/geometry.js';
import { RENDER_LIMITS, renderFits } from '../geo/limits.js';
import { fail } from '../errors.js';

const VIEWS = ['persp', 'top', 'front', 'side'];
// the views render takes, and the ranges of its numbers: the CLI, the MCP tools and render() hold to these same ones
export const RENDER_VIEWS = Object.freeze([...VIEWS, 'sheet']);
export const RENDER_RANGES = Object.freeze({ fov: [5, 150], checker: [1, 1024], frame: 1 << 24, coordinate: 1e7 });
// the tints of overlaid geometries: the first is the one a single geometry has always had
const OVERLAY_TINTS = [0xc9a27a, 0x6baed6, 0x74c476, 0xe68a9c, 0xb39ddb, 0xffcc66, 0x66d9cf, 0xf28e5c];

// viridis-like ramp, 0..1 -> rgb
const RAMP = [[0.267, 0.005, 0.329], [0.229, 0.322, 0.546], [0.128, 0.567, 0.551], [0.369, 0.789, 0.383], [0.993, 0.906, 0.144]];
function ramp(t) {
  t = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0)) * (RAMP.length - 1);
  const i = Math.min(RAMP.length - 2, Math.floor(t)), f = t - i;
  return RAMP[i].map((a, k) => a + (RAMP[i + 1][k] - a) * f);
}

const finiteIn = (x, lim) => Number.isFinite(x) && Math.abs(x) <= lim;

// 'x,y,z,tx,ty,tz' (or { eye: [x, y, z], look: [x, y, z] }) -> { eye, look }; null for none
export function parseCam(spec) {
  if (spec === undefined || spec === null || spec === '') return null;
  const lim = RENDER_RANGES.coordinate;
  let parts;
  if (typeof spec === 'object' && Array.isArray(spec.eye) && Array.isArray(spec.look) && spec.eye.length === 3 && spec.look.length === 3) parts = [...spec.eye, ...spec.look].map(Number);
  else parts = String(spec).length <= 256 ? String(spec).split(',').map(s => (s.trim() === '' ? NaN : Number(s.trim()))) : [];
  if (parts.length !== 6 || !parts.every(x => finiteIn(x, lim))) fail('bad_cam', `The camera must be 6 numbers, x,y,z,tx,ty,tz, each within ±${lim} (got '${String(typeof spec === 'object' ? JSON.stringify(spec) : spec).slice(0, 80)}').`, { hint: 'e.g. --cam 4,2.5,5,0,1,0: the eye at (4, 2.5, 5) looking at (0, 1, 0).' });
  const eye = parts.slice(0, 3), look = parts.slice(3, 6);
  if (Math.hypot(eye[0] - look[0], eye[1] - look[1], eye[2] - look[2]) < 1e-9) fail('bad_cam', 'The camera\'s eye and the point it looks at must not be the same point.');
  return { eye, look };
}

// 'y<2.5' | 'x>=0' | 'z<=1.2' | 'x>-3' (or { axis: 0 | 1 | 2, op, value }) -> { axis, op, value }: the side kept
export function parseClip(spec) {
  if (spec === undefined || spec === null || spec === '') return null;
  const lim = RENDER_RANGES.coordinate;
  if (typeof spec === 'object') {
    if (Number.isInteger(spec.axis) && spec.axis >= 0 && spec.axis <= 2 && ['<', '<=', '>', '>='].includes(spec.op) && finiteIn(spec.value, lim)) return { axis: spec.axis, op: spec.op, value: spec.value };
    fail('bad_clip', 'A clip is { axis: 0 | 1 | 2, op: \'<\' | \'<=\' | \'>\' | \'>=\', value }.');
  }
  const m = String(spec).length <= 64 ? /^\s*([xyzXYZ])\s*(<=|>=|<|>)\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*$/.exec(String(spec)) : null;
  if (!m) fail('bad_clip', `The clip must look like y<2.5 or x>=0 (got '${String(spec).slice(0, 64)}').`, { hint: 'An axis x, y or z, then <, <=, > or >=, then a number: the side kept.' });
  const value = Number(m[3]);
  if (!finiteIn(value, lim)) fail('bad_clip', `The clip's value must be a number within ±${lim} (got '${m[3]}').`);
  return { axis: { x: 0, y: 1, z: 2 }[m[1].toLowerCase()], op: m[2], value };
}

// signed distance into the kept side (> 0 kept; 0 on the plane, kept by <= and >=)
const side = (clip, v) => (clip.op[0] === '<' ? clip.value - v : v - clip.value);
const keeps = (clip, s) => (clip.op.length === 2 ? s >= 0 : s > 0);
export function clipKeep(clip, x, y, z) { return !clip || keeps(clip, side(clip, clip.axis === 0 ? x : clip.axis === 1 ? y : z)); }

// '0,15,30,45' (or [0, 15, 30, 45]) -> [0, 15, 30, 45]: at most RENDER_LIMITS.frames, each a whole number (negative: from
// the end); null for none
export function parseFrames(spec) {
  if (spec === undefined || spec === null || spec === '') return null;
  const raw = Array.isArray(spec) ? spec : String(spec).length <= 1024 ? String(spec).split(',').map(s => s.trim()).filter(Boolean) : null;
  if (!raw) fail('bad_frame', 'The frames are a list of at most 16 whole numbers, e.g. 0,15,30,45.');
  if (!raw.length) fail('bad_frame', 'The frames need at least one frame number, e.g. --frames 0,15,30,45.');
  if (raw.length > RENDER_LIMITS.frames) fail('bad_frame', `A filmstrip has at most ${RENDER_LIMITS.frames} frames (RENDER_LIMITS.frames); got ${raw.length}.`);
  return raw.map(v => {
    if (!/^-?\d{1,9}$/.test(String(v)) || !(Math.abs(Number(v)) <= RENDER_RANGES.frame)) fail('bad_frame', `Bad frame number '${String(v).slice(0, 20)}' in the frames: a whole number within ±${RENDER_RANGES.frame}.`);
    return Number(v);
  });
}

// The machine's interpenetration audit (detail.machine.penetration) as a close-up: the deepest finding (or the first whose
// pair names `pair`), seen from a little way off its deepest point (the world point the audit measured it at, at its time)
// so the contact is in the middle of the picture. geos: one geometry or several (the audit is read from the first that
// has one). Returns { cam, pair, depth, at, point, focus, frame, shown } or null when there is no finding to look at.
// frame: the frame nearest the finding's time in the geometry that records frames (null when none does), which the render
// shows; shown says what the picture shows: 'at the hit' (that frame) or 'as it ended' (no frames: where each part ended,
// as the machine's own result holds them).
export function auditHitCamera(geoOrList, { pair = null } = {}) {
  const geos = (Array.isArray(geoOrList) ? geoOrList : [geoOrList]).filter(Boolean);
  const pen = geos.map(g => g?.detail?.machine?.penetration).find(p => p && typeof p === 'object');
  if (!pen) return null;
  let hit;
  if (typeof pair === 'string' && pair.trim()) {
    const want = pair.trim().toLowerCase();
    hit = [...(pen.parts ?? []), ...(pen.cloth ?? []), ...(pen.ropes ?? []), ...(pen.particles ?? [])].find(r => String(r?.pair ?? '').toLowerCase().includes(want)) ?? null;
  } else hit = pen.worst ?? null;
  if (!hit || !hit.pair) return null;
  const at = Number.isFinite(hit.at) ? hit.at : 0;
  // the frame at the finding's time, in the first geometry that records frames
  let frame = null;
  for (const g of geos) {
    const t = g?.frames?.times;
    if (!t?.length) continue;
    let best = 0;
    for (let k = 1; k < t.length; k++) if (Math.abs(t[k] - at) < Math.abs(t[best] - at)) best = k;
    frame = best; break;
  }
  // the scene's size, for how far off to stand
  const { mn, mx } = boundsOf(geos.map(g => ({ geo: g, P: frame !== null && g.frames ? positionsAt(g, frame) : g.P ?? new Float32Array(0) })));
  const diag = Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) || 1;
  const bodies = String(hit.pair).split('/').map(s => s.trim()).filter(Boolean);
  let focus;
  if (Array.isArray(hit.point) && hit.point.length === 3 && hit.point.every(Number.isFinite)) focus = hit.point.slice();
  else {
    // (an audit from before findings had their point: the middle of the two parts where they are)
    const pts = [];
    for (const g of geos) {
      const names = g.points?.has('name') ? g.points.data('name') : null, P = g.P ?? [];
      if (!names) continue;
      for (let i = 0; i < g.pointCount; i++) if (bodies.some(b => names[i] === b || String(names[i]).startsWith(`${b}.`))) pts.push([P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]);
    }
    focus = pts.length ? [0, 1, 2].map(c => pts.reduce((t, p) => t + p[c], 0) / pts.length) : [0, 1, 2].map(c => (mn[c] + mx[c]) / 2);
  }
  const dist = Math.min(Math.max(0.3, diag * 0.25), 4);
  const dir = [0.62, 0.48, 0.62], l = Math.hypot(...dir), eye = focus.map((f, c) => f + dir[c] / l * dist);
  return { cam: { eye, look: focus }, pair: hit.pair, depth: hit.depth ?? 0, at, point: hit.point ?? null, focus, bodies, frame, shown: frame !== null ? 'at the hit' : 'as it ended' };
}

// Does this geometry have `color` to false-colour by: a point attribute, or a layer of one of its volumes?
const hasColor = (geo, color) => geo.points.has(color) || [...geo.fields.values()].some(f => f.kind === 'volume' && f.layers.has(color));

// The values of the point attribute `color` (a scalar, or the length of a vector) and their range.
function colorValues(geo, color) {
  const n = geo.pointCount, a = geo.points.get(color);
  if (a.type === 'str') fail('bad_color', `Cannot colour by the string attribute '${color}'.`);
  const val = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s2 = 0; for (let c = 0; c < a.size; c++) { const x = a.data[i * a.size + c]; s2 += x * x; } val[i] = a.size === 1 ? a.data[i] : Math.sqrt(s2); }
  let lo = Infinity, hi = -Infinity;
  for (const x of val) { if (x < lo) lo = x; if (x > hi) hi = x; }
  return { val, lo, hi, of: a.size === 1 ? 'value' : 'length' };
}
// Per-point colours: Cd, or false colour of `color` over `range` ({ min, max }: one scale for every geometry drawn; else
// this one's own). Returns { rgb, range } or null.
function pointColors(geo, color, range = null) {
  if (color) {
    const { val, lo, hi, of } = colorValues(geo, color), r0 = range ?? { min: lo, max: hi };
    const n = geo.pointCount, rgb = new Float32Array(n * 3), span = r0.max - r0.min || 1;
    for (let i = 0; i < n; i++) rgb.set(ramp((val[i] - r0.min) / span), i * 3);
    return { rgb, range: { attrib: color, min: r0.min, max: r0.max, of } };
  }
  if (geo.points.has('Cd')) { const a = geo.points.get('Cd', { type: 'f32' }); if (a.size === 3) return { rgb: a.data, range: null }; }
  return null;
}

function positionsAt(geo, frame) {
  if (!geo.pointCount) return new Float32Array(0);   // a bare field has no points
  if (frame === undefined || frame === null || !geo.frames) return geo.P;
  const f = geo.frames, nf = f.times.length, k = frame < 0 ? nf + frame : frame;
  if (k < 0 || k >= nf) fail('bad_frame', `Frame ${frame} is out of range (0..${nf - 1}).`);
  const a = f.attribs.get('P'), n = geo.pointCount;
  return a.data.subarray(k * n * 3, (k + 1) * n * 3);
}

// the box round every point and field of a list of { geo, P }
function boundsOf(items) {
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (const { geo, P } of items) {
    for (let i = 0; i < P.length; i += 3) for (let c = 0; c < 3; c++) { const v = P[i + c]; if (v < mn[c]) mn[c] = v; if (v > mx[c]) mx[c] = v; }
    for (const f of geo.fields?.values() ?? []) {
      if (f.kind === 'volume') { for (let c = 0; c < 3; c++) { mn[c] = Math.min(mn[c], f.origin[c]); mx[c] = Math.max(mx[c], f.origin[c] + f.dims[c] * f.dx); } continue; }
      if (f.kind !== 'height') continue;
      const h = f.layers.get('height'); if (!h) continue;
      const w = f.layers.get('water');
      let lo = Infinity, hi = -Infinity; for (let i = 0; i < h.length; i++) { const v = h[i]; if (v < lo) lo = v; if (v + (w ? w[i] : 0) > hi) hi = v + (w ? w[i] : 0); }
      mn[0] = Math.min(mn[0], f.origin[0]); mx[0] = Math.max(mx[0], f.origin[0] + f.dims[0] * f.dx);
      mn[2] = Math.min(mn[2], f.origin[2]); mx[2] = Math.max(mx[2], f.origin[2] + f.dims[1] * f.dx);
      mn[1] = Math.min(mn[1], lo); mx[1] = Math.max(mx[1], hi);
    }
  }
  if (!Number.isFinite(mn[0])) return { mn: [-1, -1, -1], mx: [1, 1, 1] };
  return { mn, mx };
}
// a box that grows as points are added (the bounds of what a clipped render keeps)
const growBox = () => ({ mn: [Infinity, Infinity, Infinity], mx: [-Infinity, -Infinity, -Infinity], add(x, y, z) { const v = [x, y, z]; for (let c = 0; c < 3; c++) { if (v[c] < this.mn[c]) this.mn[c] = v[c]; if (v[c] > this.mx[c]) this.mx[c] = v[c]; } } });

// uv for the checker: the vertex attribute where there is one, else the point attribute
function uvSource(geo) {
  if (geo.verts.has('uv')) return { perVertex: true, data: geo.verts.data('uv', { type: 'f32', size: 2 }) };
  if (geo.points.has('uv')) return { perVertex: false, data: geo.points.data('uv', { type: 'f32', size: 2 }) };
  fail('bad_checker', 'A checker render needs a uv attribute (point or vertex, f32x2).', { hint: "Unwrap the mesh first: g.uv('unwrapped', mesh)." });
}
// squares light and dark, tinted red along u and blue along v (so turns and mirrors show), with a thin line round each
function checkerTexture(THREE, squares) {
  const size = 1024, cell = size / squares, d = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = Math.floor(x / cell), j = Math.floor(y / cell), dark = (i + j) & 1, fx = (x % cell) / cell, fy = (y % cell) / cell;
    const edge = fx < 0.04 || fy < 0.04, u = x / size, v = y / size, o = (y * size + x) * 4;
    const k = edge ? 0.15 : dark ? 0.35 : 0.92;
    d[o] = Math.round(255 * k * (0.55 + 0.45 * u)); d[o + 1] = Math.round(255 * k * 0.8); d[o + 2] = Math.round(255 * k * (0.55 + 0.45 * v)); d[o + 3] = 255;
  }
  const t = new THREE.DataTexture(d, size, size, THREE.RGBAFormat);
  t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true;
  return t;
}

// Triangles (a soup: three corners each, with their attributes) cut at the clip's plane: each kept whole, dropped, or cut
// into the part on the kept side (one or two triangles), its corners' attributes interpolated along the cut edges.
// soup: { pos, nor?, col?, uv? } (per corner: 3, 3, 3 and 2 numbers). Returns the same shape.
export function clipTriangles(soup, clip) {
  const n = soup.pos.length / 9, keys = ['pos', 'nor', 'col', 'uv'].filter(k => soup[k]), width = { pos: 3, nor: 3, col: 3, uv: 2 };
  const out = Object.fromEntries(keys.map(k => [k, []]));
  const corner = (t, j) => Object.fromEntries(keys.map(k => [k, Array.from(soup[k].subarray((t * 3 + j) * width[k], (t * 3 + j + 1) * width[k]))]));
  const mix = (a, b, f) => Object.fromEntries(keys.map(k => [k, a[k].map((v, c) => v + (b[k][c] - v) * f)]));
  const emit = c => { for (const k of keys) out[k].push(...c[k]); };
  for (let t = 0; t < n; t++) {
    const cs = [corner(t, 0), corner(t, 1), corner(t, 2)], s = cs.map(c => side(clip, c.pos[clip.axis])), inside = s.map(v => keeps(clip, v));
    if (inside.every(Boolean)) { cs.forEach(emit); continue; }
    if (!inside.some(Boolean)) continue;
    // Sutherland-Hodgman against one plane: the polygon on the kept side (three or four corners), then a fan
    const poly = [];
    for (let j = 0; j < 3; j++) {
      const a = cs[j], b = cs[(j + 1) % 3], sa = s[j], sb = s[(j + 1) % 3];
      if (inside[j]) poly.push(a);
      if (inside[j] !== inside[(j + 1) % 3] && sa !== sb) poly.push(mix(a, b, sa / (sa - sb)));
    }
    for (let j = 1; j + 1 < poly.length; j++) { emit(poly[0]); emit(poly[j]); emit(poly[j + 1]); }
  }
  return Object.fromEntries(keys.map(k => [k, Float32Array.from(out[k])]));
}

function addAxes(THREE, scene, mn, mx) {
  const span = Math.max(1, Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]));
  const gridSize = Math.max(2, Math.ceil(Math.max(mx[0] - mn[0], mx[2] - mn[2], 2)));
  const step = gridSize > 40 ? Math.pow(10, Math.floor(Math.log10(gridSize / 10))) : 1;
  const divisions = Math.max(2, Math.min(60, Math.round(gridSize / step)));
  const y0 = mn[1] <= 0 && mx[1] >= 0 ? 0 : mn[1];
  const cx = Math.round((mn[0] + mx[0]) / 2 / step) * step, cz = Math.round((mn[2] + mx[2]) / 2 / step) * step;
  const grid = new THREE.GridHelper(divisions * step, divisions, 0x566070, 0x333944);
  grid.position.set(cx, y0, cz);
  scene.add(grid);
  const len = Math.max(0.5, span * 0.35);
  const pos = new Float32Array([0, 0, 0, len, 0, 0, 0, 0, 0, 0, len, 0, 0, 0, 0, 0, 0, len]);
  const col = new Float32Array([1, 0.25, 0.25, 1, 0.25, 0.25, 0.25, 1, 0.35, 0.25, 1, 0.35, 0.3, 0.55, 1, 0.3, 0.55, 1]);
  const bg = new THREE.BufferGeometry();
  bg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  bg.setAttribute('color', new THREE.BufferAttribute(col, 3));
  scene.add(new THREE.LineSegments(bg, new THREE.LineBasicMaterial({ vertexColors: true })));
}

// What one geometry draws, made ready (clipped when asked): its triangles as a soup, its lines' ends, its loose points,
// its heightfields as soups or grids, its volumes' cells. box: when clipping, grown by everything kept.
function prepare(geo, P, { color, checker, clip, normals, range, box }) {
  // (a geometry drawn with others that lacks the attribute keeps its tint; a volume's layer is coloured with the volume)
  const colors = normals || (color && !geo.points.has(color)) ? null : pointColors(geo, color, range);
  const { tri } = triangulate(geo);
  const usedByPrim = new Uint8Array(geo.pointCount);
  for (let v = 0; v < geo.vertCount; v++) usedByPrim[geo.vertPoint[v]] = 1;
  const r = { geo, P, colors, soup: null, segs: null, loose: [], heights: [], volumes: [] };
  if (tri.length) {
    const vN = geo.verts.has('N') && geo.verts.get('N').type === 'f32' && geo.verts.get('N').size === 3 ? geo.verts.data('N') : null;
    const nT = tri.length, pos = new Float32Array(nT * 3), col = colors ? new Float32Array(nT * 3) : null, nor = vN || geo.points.has('N') ? new Float32Array(nT * 3) : null;
    const N = nor && !vN ? geo.points.data('N') : null;
    // (a geometry drawn with others that has no uv keeps its tint; render() makes sure one of them has it)
    const uvAt = checker && (geo.verts.has('uv') || geo.points.has('uv')) ? uvSource(geo) : null, uvs = uvAt ? new Float32Array(nT * 2) : null;
    for (let k = 0; k < nT; k++) {
      const p = geo.vertPoint[tri[k]];
      pos.set(P.subarray(p * 3, p * 3 + 3), k * 3);
      if (col) col.set(colors.rgb.subarray(p * 3, p * 3 + 3), k * 3);
      if (vN) nor.set(vN.subarray(tri[k] * 3, tri[k] * 3 + 3), k * 3); else if (nor) nor.set(N.subarray(p * 3, p * 3 + 3), k * 3);
      if (uvs) { const i = uvAt.perVertex ? tri[k] : p; uvs[k * 2] = uvAt.data[i * 2]; uvs[k * 2 + 1] = uvAt.data[i * 2 + 1]; }
    }
    let soup = { pos, ...(nor ? { nor } : {}), ...(col ? { col } : {}), ...(uvs ? { uv: uvs } : {}) };
    if (clip) soup = clipTriangles(soup, clip);
    if (soup.pos.length) r.soup = soup;
    if (box) for (let i = 0; i < soup.pos.length; i += 3) box.add(soup.pos[i], soup.pos[i + 1], soup.pos[i + 2]);
  }
  // polylines: each segment kept, dropped, or cut at the plane
  const seg = [];
  for (let p = 0; p < geo.primCount; p++) {
    if (geo.primClosed[p]) continue;
    for (let v = geo.primStart[p]; v + 1 < geo.primStart[p + 1]; v++) {
      const a = geo.vertPoint[v], b = geo.vertPoint[v + 1], A = [P[a * 3], P[a * 3 + 1], P[a * 3 + 2]], B = [P[b * 3], P[b * 3 + 1], P[b * 3 + 2]];
      if (!clip) { seg.push(...A, ...B); continue; }
      const sa = side(clip, A[clip.axis]), sb = side(clip, B[clip.axis]), ka = keeps(clip, sa), kb = keeps(clip, sb);
      if (!ka && !kb) continue;
      const cut = (ka && kb) || sa === sb ? null : A.map((x, c) => x + (B[c] - x) * (sa / (sa - sb)));
      const e0 = ka ? A : cut, e1 = kb ? B : cut;
      seg.push(...e0, ...e1);
      if (box) { box.add(...e0); box.add(...e1); }
    }
  }
  if (seg.length) r.segs = Float32Array.from(seg);
  for (let i = 0; i < geo.pointCount; i++) if (!usedByPrim[i] && clipKeep(clip, P[i * 3], P[i * 3 + 1], P[i * 3 + 2])) { r.loose.push(i); if (box) box.add(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); }
  // heightfields: a grid of at most 512 a side; clipped, its triangles cut as a soup
  for (const f of geo.fields.values()) {
    if (f.kind !== 'height' || !f.layers.has('height')) continue;
    const [nx, nz] = f.dims, h = f.layers.get('height'), step = Math.max(1, Math.ceil(Math.max(nx, nz) / 512));
    const mx = Math.ceil(nx / step), mz = Math.ceil(nz / step), pos = new Float32Array(mx * mz * 3), idx = [];
    for (let z = 0; z < mz; z++) for (let x = 0; x < mx; x++) {
      const ix = Math.min(nx - 1, x * step), iz = Math.min(nz - 1, z * step), k = (z * mx + x) * 3;
      pos[k] = f.origin[0] + (ix + 0.5) * f.dx; pos[k + 1] = h[iz * nx + ix]; pos[k + 2] = f.origin[2] + (iz + 0.5) * f.dx;
    }
    for (let z = 0; z + 1 < mz; z++) for (let x = 0; x + 1 < mx; x++) { const a = z * mx + x; idx.push(a, a + mx, a + 1, a + 1, a + mx, a + mx + 1); }
    // water on it: the surface (height + water) wherever a triangle has a wet corner
    const w = f.layers.get('water');
    let water = null;
    if (w) {
      const wp = pos.slice(), wet = new Uint8Array(mx * mz), widx = [];
      for (let z = 0; z < mz; z++) for (let x = 0; x < mx; x++) {
        const ix = Math.min(nx - 1, x * step), iz = Math.min(nz - 1, z * step), d = w[iz * nx + ix], k = z * mx + x;
        wet[k] = d > 1e-3 ? 1 : 0; wp[k * 3 + 1] += d;
      }
      for (let t = 0; t < idx.length; t += 3) if (wet[idx[t]] || wet[idx[t + 1]] || wet[idx[t + 2]]) widx.push(idx[t], idx[t + 1], idx[t + 2]);
      if (widx.length) water = { pos: wp, idx: widx };
    }
    const asSoup = (p, ix) => { const s = new Float32Array(ix.length * 3); ix.forEach((v, k) => s.set(p.subarray(v * 3, v * 3 + 3), k * 3)); return clipTriangles({ pos: s }, clip).pos; };
    if (clip) {
      const ground = asSoup(pos, idx), wsoup = water ? asSoup(water.pos, water.idx) : null;
      for (const s of [ground, wsoup]) if (s && box) for (let i = 0; i < s.length; i += 3) box.add(s[i], s[i + 1], s[i + 2]);
      r.heights.push({ ground: { soup: ground }, water: wsoup?.length ? { soup: wsoup } : null });
    } else r.heights.push({ ground: { pos, idx }, water });
  }
  // volumes: the cells where a layer (the one asked for, else density, else the first) is above a few per cent of its
  // largest value, as small cubes coloured by it; solid cells as grey cubes; clipped, the cells whose centre is kept
  for (const f of geo.fields.values()) {
    if (f.kind !== 'volume') continue;
    const name = color && f.layers.has(color) ? color : f.layers.has('density') ? 'density' : [...f.layers.keys()][0];
    if (!name) continue;
    const d = f.layer(name), solid = f.layers.get('solid'), [NX, NY, NZ] = f.dims;
    let hi = 0; for (const v of d) hi = Math.max(hi, Math.abs(v));
    const show = [], walls = [];
    for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
      const x = f.origin[0] + (i + 0.5) * f.dx, y = f.origin[1] + (j + 0.5) * f.dx, z = f.origin[2] + (k + 0.5) * f.dx;
      if (clip && !clipKeep(clip, x, y, z)) continue;
      const c = i + NX * (j + NY * k);
      const kept = solid && solid[c] > 0.5 ? walls : hi > 0 && Math.abs(d[c]) > hi * 0.04 ? show : null;
      if (kept) { kept.push(c); if (box) { box.add(x - f.dx / 2, y - f.dx / 2, z - f.dx / 2); box.add(x + f.dx / 2, y + f.dx / 2, z + f.dx / 2); } }
    }
    r.volumes.push({ f, d, hi, show, walls });
  }
  return r;
}

// Everything prepared, into a scene. tint: this geometry's colour; first: the first geometry (whose loose points keep the
// colour they always had); bounds: the frame's box (loose points are sized to it).
function addToScene(THREE, scene, r, { checker, wireframe, normals, tint, first, bounds }) {
  const { geo, P, colors } = r;
  if (r.soup) {
    const { pos, nor, col, uv } = r.soup, nT = pos.length / 3;
    const bg = new THREE.BufferGeometry();
    bg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    bg.computeVertexNormals();
    if (nor) {   // use N where it is a real direction; zero-length N (e.g. filled in by merge) falls back to the face normal
      const face = bg.getAttribute('normal').array;
      for (let k = 0; k < nT; k++) if (Math.hypot(nor[k * 3], nor[k * 3 + 1], nor[k * 3 + 2]) < 0.5) nor.set(face.subarray(k * 3, k * 3 + 3), k * 3);
      bg.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    }
    let c = col;
    if (normals) {   // the world normal as a colour: x red, y green, z blue, each from -1 (dark) to 1 (bright)
      const n = bg.getAttribute('normal').array;
      c = new Float32Array(nT * 3);
      for (let k = 0; k < nT * 3; k++) c[k] = n[k] * 0.5 + 0.5;
    }
    if (c) bg.setAttribute('color', new THREE.BufferAttribute(c, 3));
    if (uv) bg.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    const m = normals
      ? new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide })
      : new THREE.MeshStandardMaterial({ color: c || uv ? 0xffffff : new THREE.Color(tint), vertexColors: !!c, roughness: 0.75, metalness: 0, side: THREE.DoubleSide, flatShading: !nor, ...(uv ? { map: checkerTexture(THREE, checker) } : {}) });
    scene.add(new THREE.Mesh(bg, m));
    if (wireframe) scene.add(new THREE.Mesh(bg, new THREE.MeshBasicMaterial({ color: 0x10141a, wireframe: true, transparent: true, opacity: 0.55 })));
  }
  if (r.segs) {
    const bg = new THREE.BufferGeometry(); bg.setAttribute('position', new THREE.BufferAttribute(r.segs, 3));
    scene.add(new THREE.LineSegments(bg, new THREE.LineBasicMaterial({ color: first ? 0xffe0b0 : tint })));
  }
  // loose points: instanced spheres sized to the cloud
  const loose = r.loose;
  if (loose.length) {
    const { mn, mx } = bounds, diag = Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) || 1;
    const rad = geo.points.has('pscale') ? null : Math.max(diag / Math.cbrt(loose.length) * 0.18, diag * 0.0015);
    const sp = new THREE.IcosahedronGeometry(1, loose.length > 200000 ? 0 : 1);
    const mesh = new THREE.InstancedMesh(sp, new THREE.MeshStandardMaterial({ color: colors ? 0xffffff : first ? 0xd8b48a : tint, roughness: 0.8 }), loose.length);
    const m4 = new THREE.Matrix4(), c = new THREE.Color(), ps = rad ? null : geo.points.data('pscale');
    loose.forEach((i, k) => {
      const s = rad ?? ps[i];
      m4.makeScale(s, s, s).setPosition(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
      mesh.setMatrixAt(k, m4);
      if (colors) mesh.setColorAt(k, c.setRGB(colors.rgb[i * 3], colors.rgb[i * 3 + 1], colors.rgb[i * 3 + 2]));
    });
    scene.add(mesh);
  }
  for (const { ground, water } of r.heights) {
    const surface = (part, mat) => {
      const bg = new THREE.BufferGeometry();
      if (part.soup) bg.setAttribute('position', new THREE.BufferAttribute(part.soup, 3));
      else { bg.setAttribute('position', new THREE.BufferAttribute(part.pos, 3)); bg.setIndex(part.idx); }
      bg.computeVertexNormals();
      scene.add(new THREE.Mesh(bg, mat));
    };
    if (ground.soup ? ground.soup.length : ground.idx.length) surface(ground, new THREE.MeshStandardMaterial({ color: 0x8f9a6e, roughness: 0.9, ...(wireframe ? { wireframe: true } : {}) }));
    if (water) surface(water, new THREE.MeshStandardMaterial({ color: 0x3f7fbf, roughness: 0.25, transparent: true, opacity: 0.8 }));
  }
  for (const { f, d, hi, show, walls } of r.volumes) {
    const [NX, NY] = f.dims;
    const cube = new THREE.BoxGeometry(f.dx * 0.9, f.dx * 0.9, f.dx * 0.9), m = new THREE.Matrix4(), col = new THREE.Color();
    const place = (list, mat, ramped) => {
      const step = Math.max(1, Math.ceil(list.length / 300000)), n = Math.ceil(list.length / step), mesh = new THREE.InstancedMesh(cube, mat, n);
      for (let q = 0; q < n; q++) {
        const c = list[q * step], i = c % NX, j = Math.floor(c / NX) % NY, k = Math.floor(c / (NX * NY));
        m.makeTranslation(f.origin[0] + (i + 0.5) * f.dx, f.origin[1] + (j + 0.5) * f.dx, f.origin[2] + (k + 0.5) * f.dx); mesh.setMatrixAt(q, m);
        if (ramped) { const [rr, gg, bb] = ramp(Math.abs(d[c]) / hi); mesh.setColorAt(q, col.setRGB(rr, gg, bb)); }
      }
      scene.add(mesh);
    };
    if (walls.length) place(walls, new THREE.MeshStandardMaterial({ color: 0x777777, roughness: 0.9 }), false);
    if (show.length) place(show, new THREE.MeshStandardMaterial({ roughness: 1 }), true);
  }
}

// The scene of one frame of every geometry: lights, each geometry in its tint, the axes when asked. Returns { scene,
// bounds, range }: bounds, the frame's box (the clipped content when clipping, else every point and field), unless
// opts.bounds gives one (a filmstrip frames every tile alike).
function buildScene(THREE, geos, opts) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1d2128);
  scene.add(new THREE.HemisphereLight(0xe8eefc, 0x3a3328, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2); sun.position.set(0.6, 1, 0.45); scene.add(sun);
  const items = geos.map(geo => ({ geo, P: positionsAt(geo, opts.frame) }));
  const box = opts.clip ? growBox() : null;
  const prepared = items.map(({ geo, P }) => prepare(geo, P, { ...opts, box }));
  const bounds = opts.bounds ?? (box && Number.isFinite(box.mn[0]) ? { mn: box.mn, mx: box.mx } : box ? { mn: [-1, -1, -1], mx: [1, 1, 1] } : boundsOf(items));
  prepared.forEach((r, k) => addToScene(THREE, scene, r, { ...opts, tint: OVERLAY_TINTS[k % OVERLAY_TINTS.length], first: k === 0, bounds }));
  if (opts.axes) addAxes(THREE, scene, bounds.mn, bounds.mx);
  return { scene, bounds, range: prepared.find(r => r.colors?.range)?.colors.range ?? null };
}

// Release what a scene made on the GPU: every geometry, material and texture in it (three.js frees the buffers when told)
function disposeScene(scene) {
  const seen = new Set();
  const free = x => { if (x && !seen.has(x) && typeof x.dispose === 'function') { seen.add(x); x.dispose(); } };
  scene.traverse(o => {
    free(o.geometry);
    for (const m of [].concat(o.material ?? [])) { if (!m) continue; for (const v of Object.values(m)) if (v?.isTexture) free(v); free(m); }
    if (o.isInstancedMesh) free(o);
  });
}

function camera(THREE, view, mn, mx, aspect, cam = null, fov = 35) {
  const c = mn.map((v, i) => (v + mx[i]) / 2), half = mx.map((v, i) => Math.max((v - mn[i]) / 2, 1e-4)), r = Math.hypot(...half);
  if (cam) {
    // where it was asked to stand, looking where it was asked: near and far wide enough for the whole box from there
    const dist = Math.hypot(cam.eye[0] - cam.look[0], cam.eye[1] - cam.look[1], cam.eye[2] - cam.look[2]);
    const reach = Math.hypot(cam.eye[0] - c[0], cam.eye[1] - c[1], cam.eye[2] - c[2]) + r;
    const p = new THREE.PerspectiveCamera(fov, aspect, Math.max(Math.min(dist, reach) * 0.002, 1e-4), Math.max(reach * 2, dist * 4, 1));
    p.position.set(...cam.eye); p.lookAt(...cam.look);
    return p;
  }
  if (view === 'persp') {
    // place the camera along a 3/4 direction at the distance where all eight corners of the box fit the frame
    const ty = Math.tan(fov / 2 * Math.PI / 180), tx = ty * aspect;
    const dir = new THREE.Vector3(0.62, 0.48, 0.62).normalize(), up = new THREE.Vector3(0, 1, 0);
    const right = new THREE.Vector3().crossVectors(up, dir).normalize(), camUp = new THREE.Vector3().crossVectors(dir, right);
    let d = 0;
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
      const o = new THREE.Vector3(sx * half[0], sy * half[1], sz * half[2]);
      const z = o.dot(dir), x = Math.abs(o.dot(right)), y = Math.abs(o.dot(camUp));
      d = Math.max(d, z + x / tx, z + y / ty);
    }
    d *= 1.06;
    const p = new THREE.PerspectiveCamera(fov, aspect, Math.max(d - r * 1.5, d * 0.01), d + r * 2);
    p.position.set(c[0] + dir.x * d, c[1] + dir.y * d, c[2] + dir.z * d); p.lookAt(c[0], c[1], c[2]);
    return p;
  }
  // orthographic: fit the two axes the view sees
  const [w, h] = view === 'top' ? [half[0], half[2]] : view === 'front' ? [half[0], half[1]] : [half[2], half[1]];
  const k = Math.max(h, w / aspect) * 1.08, o = new THREE.OrthographicCamera(-k * aspect, k * aspect, k, -k, -r * 10, r * 10);
  if (view === 'top') { o.position.set(c[0], c[1] + r * 2, c[2]); o.up.set(0, 0, -1); }
  else if (view === 'front') o.position.set(c[0], c[1], c[2] + r * 2);
  else o.position.set(c[0] + r * 2, c[1], c[2]);
  o.lookAt(c[0], c[1], c[2]);
  return o;
}

// One colour scale for every geometry and frame drawn: the attribute's range over all of them (those that have it; a
// volume's layer is scaled by its own largest value). null when none has it as a point attribute.
function sharedRange(geos, color) {
  let lo = Infinity, hi = -Infinity;
  for (const g of geos) if (g.points.has(color)) { const v = colorValues(g, color); lo = Math.min(lo, v.lo); hi = Math.max(hi, v.hi); }
  return Number.isFinite(lo) ? { min: lo, max: hi } : null;
}

// render(geo | [geo, ...], { view, width, height, color, frame, frames, checker, cam, fov, clip, wireframe, normals, axes })
//   -> { png: Buffer, width, height, views, range, frames? }
// The picture's size, its frames and the geometries drawn are held to RENDER_LIMITS before the GPU is asked for anything.
export async function render(geoOrList, opts = {}) {
  const geos = Array.isArray(geoOrList) ? geoOrList : [geoOrList];
  if (!geos.length || geos.some(g => !g || typeof g.pointCount !== 'number')) fail('bad_render', 'render needs a geometry, or a list of them.');
  const view = opts.view ?? 'persp';
  if (!RENDER_VIEWS.includes(view)) fail('bad_view', `Unknown view '${String(view).slice(0, 40)}'.`, { hint: `Views: ${RENDER_VIEWS.join(', ')}.` });
  const cam = parseCam(opts.cam), clip = parseClip(opts.clip), frameList = parseFrames(opts.frames);
  const fov = opts.fov !== undefined ? Number(opts.fov) : 35, [f0, f1] = RENDER_RANGES.fov;
  if (!(fov >= f0 && fov <= f1)) fail('bad_fov', `The field of view must be from ${f0} to ${f1} degrees (got ${String(opts.fov).slice(0, 20)}).`);
  const W = opts.width ?? 960, H = opts.height ?? 640;
  if (opts.checker !== undefined) { const [c0, c1] = RENDER_RANGES.checker; if (!(opts.checker >= c0 && opts.checker <= c1)) fail('bad_checker', `A checker has from ${c0} to ${c1} squares across (got ${String(opts.checker).slice(0, 20)}).`); }
  // (the pixels drawn in all, before anything is made: a filmstrip's frames and the geometries overlaid each draw them)
  renderFits({ width: W, height: H, frames: frameList?.length ?? 1, nodes: geos.length });
  // (false colour asked for that no geometry has: the error the first one gives)
  if (opts.color && !geos.some(g => hasColor(g, opts.color))) colorValues(geos[0], opts.color);
  // (a checker asked for that no geometry has a uv for: the error the first one gives)
  if (opts.checker !== undefined && !geos.some(g => g.verts.has('uv') || g.points.has('uv'))) uvSource(geos[0]);
  const range = opts.color ? sharedRange(geos, opts.color) : null;
  const { THREE, renderer } = await getGpu();
  const base = { ...opts, cam, clip, fov, range };
  const out = new Uint8Array(W * H * 4);
  const grab = async (scene, cams, cols, rows) => {
    const tw = Math.floor(W / cols), th = Math.floor(H / rows);
    const rt = new THREE.RenderTarget(tw, th, { samples: 4, colorSpace: THREE.SRGBColorSpace });
    try {
      for (let k = 0; k < cams.length; k++) {
        renderer.setRenderTarget(rt);
        renderer.render(scene, cams[k](tw / th));
        const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, tw, th);
        const ox = (k % cols) * tw, oy = Math.floor(k / cols) * th;
        for (let y = 0; y < th; y++) out.set(px.subarray(y * tw * 4, (y + 1) * tw * 4), ((oy + y) * W + ox) * 4);
      }
    } finally { renderer.setRenderTarget(null); rt.dispose(); }
  };
  if (frameList) {
    // a filmstrip: each frame a tile, all framed alike (on every frame's box, or what every frame keeps when clipping)
    const cols = Math.ceil(Math.sqrt(frameList.length)), rows = Math.ceil(frameList.length / cols), tw = Math.floor(W / cols), th = Math.floor(H / rows);
    let bounds = null;
    if (clip) {
      const box = growBox();
      for (const f of frameList) for (const g of geos) prepare(g, positionsAt(g, f), { ...base, box });
      bounds = Number.isFinite(box.mn[0]) ? { mn: box.mn, mx: box.mx } : { mn: [-1, -1, -1], mx: [1, 1, 1] };
    } else bounds = boundsOf(frameList.flatMap(f => geos.map(g => ({ geo: g, P: positionsAt(g, f) }))));
    const tileView = view === 'sheet' ? 'persp' : view;
    let firstRange = null;
    const rt = new THREE.RenderTarget(tw, th, { samples: 4, colorSpace: THREE.SRGBColorSpace });
    try {
      for (let k = 0; k < frameList.length; k++) {
        const built = buildScene(THREE, geos, { ...base, frame: frameList[k], bounds });
        firstRange ??= built.range;
        try {
          renderer.setRenderTarget(rt);
          renderer.render(built.scene, camera(THREE, tileView, bounds.mn, bounds.mx, tw / th, cam, fov));
          const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, tw, th);
          const ox = (k % cols) * tw, oy = Math.floor(k / cols) * th;
          for (let y = 0; y < th; y++) out.set(px.subarray(y * tw * 4, (y + 1) * tw * 4), ((oy + y) * W + ox) * 4);
        } finally { renderer.setRenderTarget(null); disposeScene(built.scene); }
      }
    } finally { rt.dispose(); }
    return { png: encodePNG(out, W, H), width: W, height: H, views: [cam ? 'cam' : tileView], frames: frameList, range: firstRange };
  }
  const { scene, bounds: { mn, mx }, range: r } = buildScene(THREE, geos, base);
  try {
    const views = !cam && view === 'sheet' ? VIEWS : [cam ? 'cam' : view], sheet = views.length > 1;
    await grab(scene, views.map(v => aspect => camera(THREE, v, mn, mx, aspect, cam, fov)), sheet ? 2 : 1, sheet ? 2 : 1);
    return { png: encodePNG(out, W, H), width: W, height: H, views, range: r };
  } finally { disposeScene(scene); }
}
