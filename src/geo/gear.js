// Climbing hardware, modelled for close views: generic and invented (no makers' shapes or names). Plain JavaScript on kit's
// modelling (browser-safe): `generate`'s code gets it as kit.gear(kind), pages import 'daedala/gear' and build buffers.
//
// Every piece is made in its anchor's frame: the origin where it meets the surface, +y out of the surface (its normal), +z
// down the fall line along the surface (the way a load pulls), x across (y cross z). Hanging pieces (quickdraws, slings,
// chains) are made hanging along -y from their clip at the origin: a page turns them to hang with gravity.
//   bolt      an expansion bolt: nut and washer on a bent steel hanger, the clip hole in its ear
//   piton     a blade piton driven into a crack, its eye standing out
//   screw     an ice screw a few centimetres proud: threads, the hanger, a folding crank
//   vthread   a V-thread: cord through two drilled holes joined inside the ice, tied off in a loop
//   picket    an aluminium T-section picket driven in with 12 cm showing, a sling girth-hitched at the surface
//   deadman   a buried aluminium plate, its steel cable coming out of the snow to an eye
//   wand      a cane with a strip of fluorescent tape at the top, 30 cm into the snow
//   cairn     a stack of stones (seeded)
//   quickdraw two carabiners on a sewn sling (hangs from the origin)
//   sling     a sewn sling with a carabiner (a deviation at an edge; hangs from the origin)
//   carabiner, link, ring   the parts: a D carabiner, a chain link, a rappel ring
// Materials (prim mat): steel, steelOld, alu, aluRed, aluBlue, aluGold, sling, slingRed, cord, cable, cane, flag, hole, stone.
//
// gearMesh(kind, { seed }) -> kit Mesh; gearArrays(kind, opts) -> { position, normal, index, groups: [{ mat, start, count }] };
// clipPoint(kind) -> [x, y, z] where a carabiner or the rope clips in (in the frame above); GEAR_KINDS.
import { Mesh, V, M4, rbox, lathe, tube, prism, stone, culm, mulberry } from './kit.js';

export const GEAR_KINDS = ['bolt', 'piton', 'screw', 'vthread', 'picket', 'deadman', 'wand', 'cairn', 'quickdraw', 'sling', 'carabiner', 'link', 'ring'];
const TAU = Math.PI * 2;

// a closed path round a D (the spine straight up the left, a round top and bottom, the gate on the right) in the x-y plane
function dPath(h, w, n = 28) {
  const pts = [], r = w / 2;
  // spine: from bottom to top on x = -r
  for (let k = 0; k <= 4; k++) pts.push([-r, -h / 2 + r + (h - 2 * r) * k / 4, 0]);
  // top arc to the gate's top
  for (let k = 1; k <= n / 2; k++) { const a = Math.PI - Math.PI * k / (n / 2); pts.push([r * Math.cos(a), h / 2 - r + r * Math.sin(a) * 1.1, 0]); }
  // the gate side bows out a little toward the bottom (a D is wider at the top)
  for (let k = 1; k < 4; k++) pts.push([r * (0.92 - 0.1 * k / 4), h / 2 - r - (h - 2 * r) * k / 4, 0]);
  for (let k = 0; k <= n / 2; k++) { const a = -Math.PI * k / (n / 2); pts.push([r * 0.82 * Math.cos(a), -h / 2 + r + r * 0.9 * Math.sin(a), 0]); }
  return pts;
}
export function carabiner({ h = 0.1, w = 0.058, rod = 0.0048, mat = 'aluBlue', gate = 'aluGold' } = {}) {
  const P = dPath(h, w), m = new Mesh();
  // the body, all but the gate: from the gate's bottom round to its top
  const gi = P.findIndex(p => p[0] > w * 0.35 && p[1] < h / 2 - w / 2 - 0.002);
  const body = P.slice(0, gi), gatePts = P.slice(gi - 1, gi + 4);
  m.add(tube([...P.slice(gi + 3), ...body], rod, { sides: 7, mat }));
  m.add(tube(gatePts, rod * 0.75, { sides: 6, mat: gate }));
  return m;
}
export function chainLink({ len = 0.034, wid = 0.02, rod = 0.0038, mat = 'steel' } = {}) {
  const pts = [], r = wid / 2 - rod, s = len / 2 - wid / 2;
  for (let k = 0; k < 24; k++) { const a = TAU * k / 24, c = Math.cos(a), sn = Math.sin(a); pts.push([r * c, (sn >= 0 ? s : -s) + r * sn, 0]); }
  pts.push(pts[0]);
  return tube(pts, rod, { sides: 6, mat, caps: false });
}
export function ring({ R = 0.026, rod = 0.0055, mat = 'steel' } = {}) {
  const pts = []; for (let k = 0; k <= 28; k++) { const a = TAU * k / 28; pts.push([R * Math.cos(a), R * Math.sin(a), 0]); }
  return tube(pts, rod, { sides: 8, mat, caps: false });
}
// a flat plate with a round hole: in the x-y plane, thickness along z, its centre at the origin
function holePlate(w, h, t, hole, hy, mat) {
  const m = new Mesh(), n = 16, I = [], O = [];
  // outline: a rounded-top rectangle; inner: the hole; joined face to face front and back, sides between
  const outline = [];
  for (let k = 0; k < n; k++) {
    const a = TAU * k / n, x = Math.cos(a), y = Math.sin(a);
    outline.push([Math.max(-1, Math.min(1, x * 1.4)) * w / 2, y > 0 ? hy + y * (h / 2 - hy) : -h / 2 + (y + 1) * (h / 2 + hy), 0]);
  }
  for (const z of [-t / 2, t / 2]) {
    I.push(Array.from({ length: n }, (_, k) => m.vert([hole * Math.cos(TAU * k / n), hy + hole * Math.sin(TAU * k / n), z])));
    O.push(outline.map(p => m.vert([p[0], p[1], z])));
  }
  m.quads([O[1], I[1]], mat, { wrap: true });
  m.quads([I[0], O[0]], mat, { wrap: true });
  m.quads([O[0], O[1]], mat, { wrap: true });
  m.quads([I[1], I[0]], mat, { wrap: true });
  return m;
}
const turn = (m, M) => m.xf(M);

function bolt() {
  const m = new Mesh();
  // the hanger: a plate on the rock and its ear bent out, the clip hole in the ear
  m.add(rbox(0.026, 0.0028, 0.04, { r: 0.0012, mat: 'steel' }), M4.translate(0, 0.0014, 0.008));
  m.add(turn(holePlate(0.026, 0.034, 0.0028, 0.0058, 0.004, 'steel'), M4.mul(M4.translate(0, 0.017, 0.0285), M4.rotate('x', -0.12))));
  // the bend between them
  const bend = []; for (let k = 0; k <= 6; k++) { const a = k / 6 * Math.PI / 2; bend.push([0, 0.0028 + 0.004 * (1 - Math.cos(a)), 0.026 + 0.004 * Math.sin(a)]); }
  for (const x of [-0.011, -0.0055, 0, 0.0055, 0.011]) m.add(tube(bend.map(p => [x, p[1], p[2]]), 0.0016, { sides: 5, mat: 'steel' }));
  // washer, nut and the stud's end, on the plate's upper part
  m.add(lathe([[0, 0.0028], [0.011, 0.0028], [0.011, 0.0048], [0, 0.0048]], 18, { mat: 'steel' }), M4.translate(0, 0, -0.002));
  m.add(prism(6, [[0.0078, 0.0048], [0.0078, 0.0118]], { mat: 'steel', e: 0.0008 }), M4.translate(0, 0, -0.002));
  m.add(lathe([[0, 0.0118], [0.0052, 0.0118], [0.0052, 0.0152], [0.0035, 0.0162], [0, 0.0162]], 12, { mat: 'steel' }), M4.translate(0, 0, -0.002));
  return m;
}
function piton() {
  const m = new Mesh();
  // the blade in the crack (mostly hidden), slightly down-angled; the head flattened by hammering; the eye standing out
  m.add(rbox(0.0035, 0.11, 0.013, { r: 0.0008, mat: 'steelOld' }), M4.mul(M4.rotate('x', 0.12), M4.translate(0, -0.05, 0)));
  m.add(rbox(0.009, 0.008, 0.02, { r: 0.0015, mat: 'steelOld' }), M4.translate(0, 0.004, 0));
  m.add(turn(holePlate(0.032, 0.03, 0.0035, 0.0065, 0.002, 'steelOld'), M4.mul(M4.translate(0, 0.022, 0.004), M4.rotate('y', Math.PI / 2))));
  return m;
}
function screw() {
  const m = new Mesh(), r = 0.0085, top = 0.035, bottom = -0.13;
  // the tube (hollow: the core shows at the top), its thread a helix 2 mm proud with an 8 mm pitch
  m.add(lathe([[r * 0.7, bottom], [r, bottom + 0.004], [r, top], [r * 0.72, top], [r * 0.72, top - 0.02]], 16, { mat: 'steel' }));
  const helix = []; for (let y = bottom + 0.004; y < top - 0.008; y += 0.0006) { const a = (y - bottom) / 0.008 * TAU; helix.push([(r + 0.0009) * Math.cos(a), y, (r + 0.0009) * Math.sin(a)]); }
  m.add(tube(helix, 0.0011, { sides: 4, mat: 'steel' }));
  // the hanger: a collar round the top with an ear (the clip hole), and the folding crank with its knob
  m.add(lathe([[r, top - 0.002], [0.0165, top - 0.002], [0.0165, top + 0.002], [r, top + 0.002]], 18, { mat: 'aluRed' }));
  m.add(turn(holePlate(0.022, 0.026, 0.0025, 0.0055, 0.002, 'aluRed'), M4.mul(M4.translate(0, top, 0.022), M4.rotate('x', -Math.PI / 2))));
  m.add(rbox(0.006, 0.004, 0.034, { r: 0.0012, mat: 'aluRed' }), M4.translate(0, top + 0.004, -0.017));
  m.add(lathe([[0, 0], [0.0045, 0], [0.0045, 0.012], [0, 0.014]], 10, { mat: 'aluRed' }), M4.translate(0, top + 0.006, -0.032));
  return m;
}
function vthread() {
  const m = new Mesh();
  // the two holes (dark), the cord coming out of each and tied in an overhand, its loop hanging below
  for (const x of [-0.07, 0.07]) m.add(lathe([[0, 0.0005], [0.0065, 0.0005], [0.0065, 0.0012], [0, 0.0012]], 12, { mat: 'hole' }), M4.translate(x, 0, 0));
  const strand = s => [[s * 0.07, -0.01, 0], [s * 0.069, 0.004, 0.006], [s * 0.05, 0.012, 0.05], [s * 0.02, 0.014, 0.1], [s * 0.004, 0.014, 0.125]];
  m.add(tube(strand(-1), 0.0035, { sides: 6, mat: 'cord' })); m.add(tube(strand(1), 0.0035, { sides: 6, mat: 'cord' }));
  m.add(rbox(0.018, 0.013, 0.02, { r: 0.006, mat: 'cord' }), M4.translate(0, 0.016, 0.132));
  const loop = []; for (let k = 0; k <= 20; k++) { const a = Math.PI * k / 20; loop.push([0.012 * Math.cos(a) - 0.0, 0.016 + 0.004 * Math.sin(a), 0.14 + 0.13 * Math.sin(a * 0.5) ** 0.7 * (k <= 10 ? 1 : 1)]); }
  const hang = []; for (let k = 0; k <= 16; k++) { const a = TAU * k / 16; hang.push([0.014 * Math.cos(a), 0.017, 0.2 + 0.065 * Math.sin(a)]); }
  m.add(tube([[0.006, 0.016, 0.14], [0.012, 0.017, 0.18], ...hang.slice(4, 13), [-0.012, 0.017, 0.18], [-0.006, 0.016, 0.14]], 0.0035, { sides: 6, mat: 'cord' }));
  void loop;
  return m;
}
function picket() {
  const m = new Mesh(), L = 0.6, out = 0.12, mid = out - L / 2;
  // a T-section: the flange faces the load (down the slope, +z), the stem behind it
  m.add(rbox(0.045, L, 0.003, { r: 0.0012, mat: 'alu' }), M4.translate(0, mid, 0.0015));
  m.add(rbox(0.003, L, 0.03, { r: 0.0012, mat: 'alu' }), M4.translate(0, mid, -0.015));
  // its top: a punched hole near the end, the sling girth-hitched at the snow
  m.add(lathe([[0, 0], [0.004, 0], [0.004, 0.0035], [0, 0.0035]], 10, { mat: 'hole' }), M4.mul(M4.translate(0, out - 0.02, 0.0018), M4.rotate('x', Math.PI / 2)));
  const hitch = []; for (let k = 0; k <= 16; k++) { const a = TAU * k / 16; hitch.push([0.028 * Math.cos(a), 0.012 + 0.002 * Math.sin(a * 2), -0.008 + 0.024 * Math.sin(a)]); }
  m.add(tube(hitch, 0.004, { sides: 5, mat: 'slingRed', caps: false }));
  // the sling's two strands down the snow to the carabiner, 30 cm down the slope
  m.add(tube([[0.006, 0.012, 0.016], [0.006, 0.01, 0.12], [0.004, 0.012, 0.26], [0.001, 0.02, 0.3]], 0.004, { sides: 5, mat: 'slingRed' }));
  m.add(tube([[-0.006, 0.012, 0.016], [-0.006, 0.01, 0.12], [-0.004, 0.012, 0.26], [-0.001, 0.02, 0.3]], 0.004, { sides: 5, mat: 'slingRed' }));
  m.add(carabiner({ h: 0.09, w: 0.052, mat: 'aluGold', gate: 'aluGold' }), M4.mul(M4.translate(0, 0.03, 0.34), M4.rotate('x', -Math.PI / 2)));
  return m;
}
function deadman() {
  const m = new Mesh();
  // the plate 45 cm down, leaning back 40 degrees from the load; the cable up and out of the snow a metre down the slope
  m.add(rbox(0.25, 0.004, 0.2, { r: 0.002, mat: 'alu' }), M4.mul(M4.translate(0, -0.45, -0.05), M4.rotate('x', -0.7)));
  m.add(tube([[0, -0.43, 0], [0, -0.3, 0.25], [0, -0.12, 0.55], [0, -0.01, 0.8], [0, 0.012, 0.86]], 0.0028, { sides: 6, mat: 'cable' }));
  // the slot cut in the snow where the cable runs (dark), the swaged eye at the end, a carabiner
  m.add(rbox(0.03, 0.002, 0.25, { r: 0.0008, mat: 'hole' }), M4.translate(0, 0.0005, 0.68));
  m.add(rbox(0.012, 0.009, 0.03, { r: 0.003, mat: 'steel' }), M4.translate(0, 0.014, 0.87));
  const eye = []; for (let k = 0; k <= 18; k++) { const a = TAU * k / 18; eye.push([0.014 * Math.sin(a), 0.016, 0.9 + 0.022 * (1 - Math.cos(a))]); }
  m.add(tube(eye, 0.003, { sides: 6, mat: 'cable', caps: false }));
  m.add(carabiner({ h: 0.1, w: 0.058, mat: 'aluGold', gate: 'aluGold' }), M4.mul(M4.translate(0, 0.024, 0.97), M4.rotate('x', -Math.PI / 2)));
  return m;
}
function wand(seed = 0) {
  const R = mulberry(seed * 31 + 7), m = new Mesh(), L = 1.75, buried = 0.3;
  m.add(culm(L, 0.0075, { sides: 8, nodes: [0.31, 0.62, 0.93, 1.24, 1.55].map(z => z + (R() - 0.5) * 0.04), taper: 0.25, ridge: 0.12, mat: 'cane', top: 'node' }).zUp(), M4.translate(0, -buried, 0));
  // the tape: wound twice round the top and a tail streaming off it
  const top = L - buried - 0.04;
  m.add(lathe([[0.0085, top - 0.015], [0.0085, top + 0.015]], 10, { mat: 'flag' }));
  const tail = [], a0 = R() * TAU; for (let k = 0; k <= 8; k++) { const t = k / 8; tail.push([Math.cos(a0) * (0.009 + 0.26 * t), top - 0.06 * t * t - 0.004 * Math.sin(t * 9), Math.sin(a0) * (0.009 + 0.26 * t)]); }
  // (a ribbon: two rows of points 3 cm apart)
  const rows = [tail.map(p => [p[0], p[1] + 0.014, p[2]]), tail.map(p => [p[0], p[1] - 0.014, p[2]])];
  m.grid(rows, 'flag'); m.grid(rows.map(r => r.slice()).reverse(), 'flag');
  return m;
}
function cairn(seed = 0) {
  const R = mulberry(seed * 977 + 3), m = new Mesh();
  let y = -0.05;
  const n = 6 + Math.floor(R() * 3);
  for (let k = 0; k < n; k++) {
    const f = 1 - k / (n + 1.5), sx = 0.42 * f + 0.06 * R(), sz = 0.36 * f + 0.06 * R(), sy = 0.12 + 0.08 * R() * f;
    const s = stone(sx, sz, sy, { seed: seed * 17 + k, flatTop: 0.6, lump: 0.012, rough: 0.003, mat: 'stone', rand: mulberry(seed * 101 + k) }).zUp();
    m.add(s, M4.mul(M4.translate((R() - 0.5) * 0.06 * k / n, y + sy / 2, (R() - 0.5) * 0.06 * k / n), M4.rotate('y', R() * TAU)));
    y += sy * 0.86;
  }
  return m;
}
function quickdraw() {
  const m = new Mesh();
  // hangs from its top carabiner's clip at the origin: carabiner, the sewn sling (a dogbone), the rope's carabiner turned a
  // quarter
  m.add(carabiner({ h: 0.098, w: 0.056, mat: 'aluBlue', gate: 'aluGold' }), M4.translate(0, -0.046, 0));
  m.add(rbox(0.016, 0.115, 0.009, { r: 0.004, mat: 'sling', seg: [1, 3, 1] }), M4.translate(0, -0.135, 0));
  m.add(carabiner({ h: 0.098, w: 0.056, mat: 'aluGold', gate: 'aluBlue' }), M4.mul(M4.translate(0, -0.225, 0), M4.rotate('y', Math.PI / 2)));
  return m;
}
function sling() {
  const m = new Mesh(), L = 0.3;
  const loop = []; for (let k = 0; k <= 24; k++) { const a = TAU * k / 24; loop.push([0.012 * Math.sin(a), -L / 2 + (L / 2) * Math.cos(a), 0.003 * Math.sin(a)]); }
  m.add(tube(loop, 0.005, { sides: 5, mat: 'slingRed', caps: false }));
  m.add(carabiner({ h: 0.1, w: 0.058, mat: 'aluRed', gate: 'aluRed' }), M4.translate(0, -L - 0.04, 0));
  return m;
}

export function gearMesh(kind, { seed = 0 } = {}) {
  switch (kind) {
    case 'bolt': return bolt();
    case 'piton': return piton();
    case 'screw': return screw();
    case 'vthread': return vthread();
    case 'picket': return picket();
    case 'deadman': return deadman();
    case 'wand': return wand(seed);
    case 'cairn': return cairn(seed);
    case 'quickdraw': return quickdraw();
    case 'sling': return sling();
    case 'carabiner': return carabiner();
    case 'link': return chainLink();
    case 'ring': return ring();
  }
  throw new Error(`gear: no kind '${kind}' (kinds: ${GEAR_KINDS.join(', ')})`);
}

// where a carabiner, a chain or the rope clips in, in the piece's frame
export function clipPoint(kind) {
  return { bolt: [0, 0.022, 0.03], piton: [0, 0.024, 0.006], screw: [0, 0.035, 0.026], vthread: [0, 0.017, 0.26], picket: [0, 0.03, 0.36], deadman: [0, 0.024, 1.0], sling: [0, 0, -0.37], quickdraw: [0, -0.255, 0], wand: [0, 0, 0], cairn: [0, 0, 0], carabiner: [0, -0.04, 0], link: [0, -0.013, 0], ring: [0, -0.026, 0] }[kind] ?? [0, 0, 0];
}

// a kit mesh as triangle buffers for a page: positions, normals (smooth within each material), indices and a group per material
export function gearArrays(kind, opts = {}) {
  const b = gearMesh(kind, opts).build({ uvs: false }), N = b.attribs.N.data, mats = b.primAttribs.mat.data;
  const order = [...new Set(mats)].sort(), groups = [], index = [];
  // (points shared across materials keep one normal: fine at these sizes)
  for (const mat of order) {
    const start = index.length;
    b.polys.forEach((poly, k) => { if (mats[k] !== mat) return; for (let t = 1; t + 1 < poly.length; t++) index.push(poly[0], poly[t], poly[t + 1]); });
    groups.push({ mat, start, count: index.length - start });
  }
  return { position: b.P, normal: N, index: Uint32Array.from(index), groups, clip: clipPoint(kind) };
}

// the links of a chain hung between two points (a, b), sagging by `sag` m: each link's centre, its direction along the chain
// and a quarter turn every other link, for a page's instanced links
export function chainLinks(a, b, { sag = 0.03, pitch = 0.026 } = {}) {
  const L = V.len(V.sub(b, a)), n = Math.max(2, Math.round(L / pitch)), pts = [];
  for (let k = 0; k <= n; k++) { const t = k / n, p = V.lerp(a, b, t); p[1] -= 4 * sag * t * (1 - t); pts.push(p); }
  const out = [];
  for (let k = 0; k < n; k++) out.push({ at: V.lerp(pts[k], pts[k + 1], 0.5), dir: V.norm(V.sub(pts[k + 1], pts[k])), twist: k % 2 ? Math.PI / 2 : 0 });
  return out;
}

// An anchor's frame from its surface normal: [x, y, z] with y the normal, z down the fall line along the surface (or `hint`
// where the ground is level), x = y cross z
export function anchorFrame(n, hint = [0, 0, 1]) {
  const y = V.norm(n);
  let z = V.sub([0, -1, 0], V.mul(y, -y[1]));
  if (V.len(z) < 0.15) z = V.sub(hint, V.mul(y, V.dot(hint, y)));
  z = V.norm(z);
  return [V.cross(y, z), y, z];
}
// where a fixed line is tied off at a piece (a figure-eight on a bight clipped into it), in its frame: through the hanger
// and a carabiner on bolts, pitons and screws; the V-thread's loop; the picket's and deadman's carabiners; the ring of a
// station (between its two points, hanging below them); a sling at an edge holds the rope 8 cm off the rock
export function ropePoint(kind) {
  return { bolt: [0, 0.03, 0.08], piton: [0, 0.03, 0.06], screw: [0, 0.04, 0.08], vthread: [0, 0.02, 0.27], picket: [0, 0.035, 0.4], deadman: [0, 0.035, 1.04], sling: [0, 0.08, 0.02] }[kind] ?? [0, 0.05, 0];
}
// a point in a frame to the world
export const toWorld = (frame, at, p) => [at[0] + frame[0][0] * p[0] + frame[1][0] * p[1] + frame[2][0] * p[2], at[1] + frame[0][1] * p[0] + frame[1][1] * p[1] + frame[2][1] * p[2], at[2] + frame[0][2] * p[0] + frame[1][2] * p[1] + frame[2][2] * p[2]];
// where a rope runs through a quickdraw hung from a piece (its lower carabiner, a redirect), in the piece's frame: the draw
// hangs from the clip point 25 cm down the fall line
export function throughPoint(kind) { const c = clipPoint(kind); return [c[0], c[1] + 0.012, c[2] + 0.255]; }
