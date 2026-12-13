// airframe: an aircraft from a short spec, in three levels of detail, for pages that draw many of them instanced.
//   - the fuselage: elliptical rings lofted nose to tail (an elliptical nose, a tail cone that tapers and sweeps up), or a
//     flying boat's hull (a vee bottom with a step); the cockpit's glazing as its own part;
//   - wings, tailplane and fin: airfoil sections (a cambered NACA 4-digit shape at the spec's thickness) lofted root to tip
//     with sweep, taper and dihedral; biplanes give two wings and interplane struts;
//   - engines: jet nacelles turned on a lathe (intake lip, cowl, exhaust cone) on pylons; piston and turboprop cowlings with
//     a spinner and blades (part prop + engine index: a page spins them about the engine's axis); radials with a dark face;
//   - gear: legs and wheels (part gear, or gearFixed for fixed gear: a page folds the retractable gear away in flight);
//   - floats: a flying boat's wingtip floats or a seaplane's pair.
// Model frame: x forward (the nose at +x), y up, z to starboard; the main wheels' contact at y = 0, x = 0 (rotation about
// them). Returns { mesh (a kit Mesh with face materials as part names), arrays: { position, normal, part, index }, marks:
// { navPort, navStarboard, tail, beacon, strobes, landing, exhausts, hubs: [[x, y, z]...], box: [minx, miny, minz, maxx,
// maxy, maxz], wingArea } }. LOD 0 near (a few thousand triangles), 1 middle, 2 far (a few hundred).
import { Mesh, lathe, tube, loft, V } from './kit.js';

export const AIR_PART = { skin: 0, wing: 1, tail: 2, nacelle: 3, dark: 4, glass: 5, gear: 6, strut: 7, float: 8, gearFixed: 9, intake: 10, prop: 16 };
const TAU = Math.PI * 2, DEG = Math.PI / 180;

// an airfoil section (closed loop, trailing edge first, over the top to the leading edge and back under), chord along -x
// from the leading edge at the origin, thickness t (of chord), camber m at 40%; n points a side
function airfoil(n, t, m = 0.02) {
  const pts = [], yt = x => 5 * t * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4), yc = x => (x < 0.4 ? m / 0.16 * (0.8 * x - x * x) : m / 0.36 * (0.2 + 0.8 * x - x * x));
  // cosine spacing from the trailing edge (x = 1) to the leading edge (x = 0) over the top, then back under
  for (let i = 0; i < n; i++) { const x = 0.5 * (1 + Math.cos(Math.PI * i / n)); pts.push([x, yc(x) + yt(x)]); }
  for (let i = 0; i < n; i++) { const x = 0.5 * (1 - Math.cos(Math.PI * i / n)); pts.push([x, yc(x) - yt(x)]); }
  return pts;
}
// a lifting surface: root and tip sections, both sides if `mirror`; vertical (a fin) if `vertical`
function surface(mesh, s, { n, stations, mat, mirror = true, vertical = false }) {
  const foil = airfoil(n, s.thick ?? 0.12, vertical ? 0 : (s.camber ?? 0.02)), half = vertical ? s.height : s.span / 2 - (s.z0 ?? 0);
  const rings = [];
  for (let k = 0; k <= stations; k++) {
    const f = k / stations, c = s.root + (s.tip - s.root) * f, d = f * half;
    const xle = s.x - d * Math.tan((s.sweep ?? 0) * DEG), lift = vertical ? 0 : d * Math.tan((s.dihedral ?? 0) * DEG);
    rings.push(foil.map(([u, v]) => vertical ? [xle - u * c, s.y + d, (s.z ?? 0) + v * c] : [xle - u * c, s.y + lift + v * c, (s.z0 ?? 0) + d]));
  }
  const sides = vertical || !mirror ? [1] : [1, -1];
  for (const sd of sides) {
    const R = rings.map(r => r.map(p => [p[0], p[1], p[2] * sd]));
    mesh.add(loft(R, { mat, caps: [true, true] }).outward());
  }
  // planform area (both sides)
  return (s.root + s.tip) / 2 * half * (vertical || !mirror ? 1 : 2);
}
// the fuselage: rings along x; spec { x0 (nose), length, width, height, y (centre on the ground), nose, tail, upsweep,
// tailR, hull }
function fuselage(mesh, F, { around, stations }) {
  const rings = [], nose = F.nose ?? 0.12, tail = F.tail ?? 0.35, tailR = F.tailR ?? 0.12, up = F.upsweep ?? 0.35;
  const ts = []; for (let k = 0; k <= stations; k++) { const u = k / stations; ts.push(u < 0.5 ? 0.5 * (1 - Math.cos(Math.PI * u)) : u); }
  const glassAt = [];
  for (const t of ts) {
    let s; if (t < nose) s = Math.sqrt(Math.max(0, 1 - (1 - t / nose) ** 2)); else if (t > 1 - tail) s = 1 - (1 - tailR) * ((t - (1 - tail)) / tail) ** 1.3; else s = 1;
    s = Math.max(s, t === 0 ? 0 : 0.04);
    const x = F.x0 - t * F.length, yc = F.y + (t > 1 - tail ? up * F.height / 2 * ((t - (1 - tail)) / tail) ** 1.5 : 0);
    const ring = [];
    for (let j = 0; j < around; j++) {
      const a = TAU * j / around, cy = Math.cos(a), cz = Math.sin(a);
      let y = cy * F.height / 2 * s, z = cz * F.width / 2 * s;
      // a boat hull: below the chine a vee to the keel, flattened at the chine
      if (F.hull && cy < 0) { const k = Math.abs(cz); y = -F.height / 2 * s * (1 - 0.55 * k ** 1.5) * (t > 0.55 && t < 0.62 ? 0.93 : 1); z = cz * F.width / 2 * s * 1.03; }
      ring.push([x, yc + y, z]);
    }
    rings.push(ring);
    glassAt.push(t);
  }
  const m = loft(rings, { mat: 'skin', caps: [false, true] });
  // the cockpit's glazing: faces on the upper front of the nose's shoulder
  // (a band round the nose's shoulder, the windscreen and side windows: above the middle, below the crown)
  const g0 = nose * (F.cockpit === 'open' ? 2.6 : 0.62), g1 = nose * (F.cockpit === 'open' ? 3.2 : 1.12);
  m.F.forEach((f, i) => {
    const row = Math.floor(i / around); if (row >= ts.length - 1) return;
    const t = (glassAt[row] + glassAt[row + 1]) / 2, j = i % around, a = TAU * (j + 0.5) / around, c = Math.cos(a);
    if (t > g0 && t < g1 && (F.cockpit === 'open' ? c > 0.35 : c > 0.3 && c < 0.8) && Math.abs(Math.sin(a)) < 0.8) f.mat = F.cockpit === 'open' ? 'dark' : 'glass';
  });
  mesh.add(m.outward());
}
// a jet nacelle (lathe along x) or a propeller engine's cowling with spinner; returns its hub
function engine(mesh, E, { around, lod, index }) {
  const L = E.len, r = E.r, x = E.x;
  if (E.kind === 'jet') {
    const prof = lod > 1 ? [[0, 0.01], [r, 0], [r * 0.8, -0.9 * L], [0, -1.05 * L]] : [[r * 0.82, 0], [r, -0.06 * L], [r * 1.0, -0.45 * L], [r * 0.78, -0.9 * L], [r * 0.5, -L], [r * 0.18, -1.1 * L], [0, -1.12 * L]];
    const n = lathe(prof.map(([rr, z]) => [rr, z]), around, { mat: 'nacelle', axis: 'z' });
    n.P = n.P.map(p => [x + p[2], E.y + p[1], E.z + p[0]]);
    mesh.add(n.outward());
    // the intake's dark face
    if (lod > 1) return null;
    const face = lathe([[0, -0.08 * L], [r * 0.8, -0.02 * L]], around, { mat: 'intake', axis: 'z' });
    face.P = face.P.map(p => [x + p[2], E.y + p[1], E.z + p[0]]); mesh.add(face);
    if (E.pylon) { const py = tube([[x - L * 0.4, E.y + r * 0.6, E.z], [E.pylon[0], E.pylon[1], E.z]], r * 0.22, { sides: lod ? 4 : 6, mat: 'nacelle' }); mesh.add(py); }
    return null;
  }
  // a cowling, round or faired into the wing, a spinner ahead of it
  const prof = lod > 1 ? [[0, 0.02 * L], [r, 0], [r * 0.6, -L], [0, -1.02 * L]] : E.kind === 'radial' ? [[r * 0.55, 0.02 * L], [r, 0], [r, -0.35 * L], [r * 0.8, -L], [0, -L * 1.02]] : [[r * 0.6, 0], [r, -0.15 * L], [r * 0.95, -0.7 * L], [r * 0.4, -L], [0, -1.05 * L]];
  const c = lathe(prof, around, { mat: 'nacelle', axis: 'z' }); c.P = c.P.map(p => [x + p[2], E.y + p[1], E.z + p[0]]); mesh.add(c.outward());
  const hub0 = [x + 0.06 * L, E.y, E.z];
  if (lod > 1) return hub0;
  if (E.kind === 'radial') { const face = lathe([[0, 0.03 * L], [r * 0.56, 0.025 * L]], around, { mat: 'dark', axis: 'z' }); face.P = face.P.map(p => [x + p[2], E.y + p[1], E.z + p[0]]); mesh.add(face); }
  const sp = lathe([[0, 0.12 * L + r * 0.45], [r * 0.18, 0.12 * L + r * 0.2], [r * 0.24, 0.02 * L], [0, 0]], Math.max(4, around >> 1), { mat: 'dark', axis: 'z' });
  sp.P = sp.P.map(p => [x + p[2], E.y + p[1], E.z + p[0]]); mesh.add(sp.outward());
  // blades (not at the far level): thin twisted slabs from the hub, part prop + engine index
  const hub = [x + 0.06 * L, E.y, E.z];
  if (lod < 2 && E.propR) {
    const nb = E.blades ?? 3, R = E.propR, mat = `prop${index}`;
    for (let b = 0; b < nb; b++) {
      const a = TAU * b / nb, d = [0, Math.cos(a), Math.sin(a)], side = [0, -Math.sin(a), Math.cos(a)], w0 = R * 0.09, w1 = R * 0.05, th = R * 0.012;
      const at = (f, w, s, t) => V.add(V.add(V.add(hub, V.mul(d, f * R)), V.mul(side, w * s)), [t, 0, 0]);
      const m = new Mesh(), q = [at(0.15, w0, -1, th), at(0.15, w0, 1, -th), at(1, w1, 1, -th), at(1, w1, -1, th)].map(p => m.vert(p));
      const qb = [at(0.15, w0, -1, -th), at(0.15, w0, 1, th), at(1, w1, 1, th), at(1, w1, -1, -th)].map(p => m.vert(p));
      m.face(q, mat); m.face(qb.slice().reverse(), mat);
      mesh.add(m);
    }
  }
  return hub;
}
// gear: legs and wheels; spec { kind: 'tricycle' | 'tail' | 'none', main: [x, halfTrack, legH], nose: x, tail: x, wheelR,
// fixed }
function gear(mesh, Gs, { lod }) {
  if (!Gs || Gs.kind === 'none') return [];
  const mat = Gs.fixed ? 'gearFixed' : 'gear', R = Gs.wheelR ?? 0.5, wheels = [], sides = lod ? 6 : 10;
  const wheel = (x, z, r, w) => { const m = lathe([[0, -w / 2], [r * 0.6, -w / 2], [r, -w * 0.3], [r, w * 0.3], [r * 0.6, w / 2], [0, w / 2]], sides, { mat: 'dark', axis: 'z' }); const lo = Math.min(...m.P.map(p => p[1])); m.P = m.P.map(p => [x + p[0], p[1] - lo, z + p[2]]); mesh.add(m.outward()); wheels.push([x, 0, z]); };
  const [mx, half, legH] = Gs.main;
  for (const s of [-1, 1]) {
    for (const dz of Gs.twin ? [-R * 0.55, R * 0.55] : [0]) wheel(mx, s * half + dz, R, R * 0.6);
    mesh.add(tube([[mx, R, s * half], [mx + 0.05 * legH, legH, s * half * (Gs.splay ?? 0.85)]], R * 0.16, { sides: lod ? 4 : 6, mat }));
  }
  if (Gs.kind === 'tricycle') { wheel(Gs.nose, 0, R * 0.7, R * 0.45); mesh.add(tube([[Gs.nose, R * 0.7, 0], [Gs.nose, legH * 0.95, 0]], R * 0.13, { sides: lod ? 4 : 6, mat })); }
  // (a tailwheel's contact sits tailY above the main wheels' ground: the model is level, so on the ground it sits nose-up)
  if (Gs.kind === 'tail') { const ty = Gs.tailY ?? 0, tr = R * 0.35, m = lathe([[0, -tr * 0.4], [tr, -tr * 0.3], [tr, tr * 0.3], [0, tr * 0.4]], sides, { mat: 'dark', axis: 'z' }); const lo = Math.min(...m.P.map(p => p[1])); m.P = m.P.map(p => [Gs.tail + p[0], ty + p[1] - lo, p[2]]); mesh.add(m.outward()); wheels.push([Gs.tail, ty, 0]); mesh.add(tube([[Gs.tail, ty + tr, 0], [Gs.tail + 0.3, ty + tr + (Gs.tailH ?? 0.6), 0]], R * 0.1, { sides: 4, mat: 'gearFixed' })); }
  return wheels;
}

const LODS = [{ around: 16, stations: 22, foil: 7, span: 2, eng: 12 }, { around: 9, stations: 10, foil: 4, span: 1, eng: 7 }, { around: 6, stations: 6, foil: 2, span: 1, eng: 4 }];
export function airframe(spec, { lod = 0 } = {}) {
  const Lq = LODS[lod], mesh = new Mesh(), F = spec.fuselage;
  fuselage(mesh, F, { around: Lq.around, stations: Lq.stations });
  // (an upper deck's hump: a second, shorter body over the first)
  if (spec.hump) fuselage(mesh, spec.hump, { around: Lq.around, stations: Math.max(4, Lq.stations >> 1) });
  let wingArea = 0;
  for (const w of spec.wings ?? []) wingArea += surface(mesh, w, { n: Lq.foil, stations: Lq.span, mat: 'wing' });
  if (spec.htail) surface(mesh, spec.htail, { n: Math.max(2, Lq.foil - 2), stations: 1, mat: 'tail' });
  for (const v of spec.vtails ?? (spec.vtail ? [spec.vtail] : [])) surface(mesh, v, { n: Math.max(2, Lq.foil - 2), stations: 1, mat: 'tail', vertical: true });
  const hubs = [];
  (spec.engines ?? []).forEach((E, i) => { const h = engine(mesh, E, { around: Lq.eng, lod, index: i }); hubs.push(h ?? [E.x, E.y, E.z]); });
  for (const f of spec.floats ?? []) { const m = lathe([[0, 0], [f.r * 0.7, -f.len * 0.12], [f.r, -f.len * 0.35], [f.r * 0.8, -f.len * 0.8], [0, -f.len]], Math.max(5, Lq.eng), { mat: 'float', axis: 'z' }); m.P = m.P.map(p => [f.x + p[2], f.y + p[1] * 0.75, f.z + p[0]]); mesh.add(m.outward()); if (f.strut) mesh.add(tube([[f.x - f.len * 0.4, f.y + f.r * 0.6, f.z], f.strut], 0.06 * Math.max(1, f.r), { sides: 4, mat: 'strut' })); }
  for (const [a, b, r] of lod < 2 ? spec.struts ?? [] : []) mesh.add(tube([a, b], r ?? 0.05, { sides: lod ? 3 : 5, mat: 'strut', caps: false }));
  // (no gear at the far level: too small to see, and most of the triangles a far aircraft would have)
  const wheels = lod > 1 ? [] : gear(mesh, spec.gear, { lod });
  // marks for lights and effects
  const W = spec.wings?.[0], tipX = W ? W.x - W.span / 2 * Math.tan((W.sweep ?? 0) * DEG) - W.tip * 0.3 : 0, tipY = W ? W.y + W.span / 2 * Math.tan((W.dihedral ?? 0) * DEG) : F.y;
  const tailX = F.x0 - F.length, fin = spec.vtail ?? spec.vtails?.[0];
  const marks = {
    navPort: [tipX, tipY, -(W?.span ?? 2) / 2], navStarboard: [tipX, tipY, (W?.span ?? 2) / 2], tail: [tailX - 0.2, F.y + (F.upsweep ?? 0.35) * F.height / 2, 0],
    beacon: [F.x0 - F.length * 0.45, F.y + F.height / 2 + 0.15, 0], beaconBelow: [F.x0 - F.length * 0.5, F.y - F.height / 2 - 0.1, 0],
    finTop: fin ? [fin.x - fin.height * Math.tan((fin.sweep ?? 0) * DEG) - fin.tip * 0.5, fin.y + fin.height, 0] : null,
    landing: W ? [W.x - W.root * 0.1, W.y, (F.width / 2 + 1.2)] : null,
    exhausts: (spec.engines ?? []).map(E => [E.x - E.len * 1.1, E.y, E.z]), hubs, wheels, wingArea,
  };
  // arrays for a page: triangles (fans), per-vertex part number, normals from the shared points
  const b = mesh.build({ uvs: false, normals: true }), names = b.primAttribs?.mat?.data ?? [];
  const partOf = name => (name.startsWith('prop') ? AIR_PART.prop + (+name.slice(4) || 0) : AIR_PART[name] ?? 0);
  // (a point shared by faces of two parts is split, so each vertex has one part)
  const P = [], N = [], part = [], idx = [], key = new Map();
  b.polys.forEach((poly, k) => {
    const pt = partOf(names[k]), ids = poly.map(i => { const kk = i * 64 + pt; let j = key.get(kk); if (j === undefined) { j = P.length / 3; key.set(kk, j); P.push(b.P[i * 3], b.P[i * 3 + 1], b.P[i * 3 + 2]); N.push(b.attribs.N.data[i * 3], b.attribs.N.data[i * 3 + 1], b.attribs.N.data[i * 3 + 2]); part.push(pt); } return j; });
    for (let t = 1; t + 1 < ids.length; t++) idx.push(ids[0], ids[t], ids[t + 1]);
  });
  const position = Float32Array.from(P);
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < position.length; i += 3) for (let c = 0; c < 3; c++) { box[c] = Math.min(box[c], position[i + c]); box[c + 3] = Math.max(box[c + 3], position[i + c]); }
  marks.box = box;
  return { mesh, arrays: { position, normal: Float32Array.from(N), part: Float32Array.from(part), index: position.length / 3 > 65535 ? Uint32Array.from(idx) : Uint16Array.from(idx) }, marks, tris: idx.length / 3 };
}
