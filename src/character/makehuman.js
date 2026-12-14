// Readers for MakeHuman's assets (its base mesh hm08, modelling targets, skeleton and weights, and the proxies fitted
// over the body: clothes, hair, eyebrows, eyelashes, eyes, teeth), and the fitting that makes one person from them: the
// macro targets mixed by gender, age, muscle, weight, height and proportions, any number of detail targets (a nose, a
// jaw), the skeleton's joints found on the shaped mesh, and each proxy fitted over it and weighted to the bones. Plain
// JavaScript, browser-safe: every function takes the files' text and returns arrays; the caller reads the files.
// MakeHuman's own assets (the base mesh, targets, skeleton and weights, and its system clothes, hair and skins) are CC0;
// check each asset's licence line before using it.
//
// parseObj(text) -> { positions (Float32Array xyz), uvs (Float32Array uv), faces: { v, t (Int32Array, per corner),
//   start (Int32Array per face, plus the end), group (Int32Array per face) }, groups: [names] }
// parseTarget(text) -> { index (Uint32Array), delta (Float32Array xyz) }
// macroTargets({ gender, age, muscle, weight, height, proportions, african, asian, caucasian }) -> [{ file, weight }]:
//   the macro targets (paths under targets/macrodetails/) and how much of each, 0..1 sliders as MakeHuman has them
//   (gender 0 female .. 1 male; age 0 one year, 0.1875 eleven, 0.5 twenty-five, 1 ninety)
// applyTargets(positions, [{ target, weight }]) -> a new Float32Array
// parseSkeleton(json) / fitSkeleton(skel, positions, { scale }) -> { bones: [{ name, parent, head, tail, normal }] }:
//   each bone's head and tail at the mean of its joint's vertices, the normal of its rotation plane (its roll)
// parseWeights(json, boneNames, count, { max }) -> { index (Uint16Array x max), weight (Float32Array x max) }
// parseProxy(text) -> { name, obj, material, refs (Int32Array x3), w (Float32Array x3), d (Float32Array x3),
//   scale: { x, y, z: [a, b, ref] | null }, deleteVerts (Uint8Array mask, length of the base mesh, or null), zDepth,
//   weights (its own weights file's name, when it has one: read it with parseWeights) }
// fitProxy(proxy, basePositions) -> Float32Array xyz: each proxy vertex on its three base vertices plus its offset,
//   scaled as the body is
// proxyWeights(proxy, baseWeights) -> { index, weight } for the proxy's vertices, from its reference vertices'
// parseMaterial(text) -> { key: value } of an .mhmat (textures, colours)
//
// These files come from elsewhere, so what they claim is checked against MAKEHUMAN_LIMITS before it is allocated or
// walked: a mesh's vertices, texture coordinates, face corners and groups, and every face's indices (1 to the count
// before them; relative, negative indices are refused); a proxy's deleted vertices (each below `vertices`, and no more
// than that many in all); a skeleton's bones (no more than `bones`, each bone's parent a bone, never one of its own
// descendants) and the vertices its joints name. renderMesh and vertexNormals check the indices they are given too.

const num = Number;

// MakeHuman's base mesh has about 19,000 vertices (its skeleton 163 bones); a mesh or a proxy may have up to `vertices`
// vertices and texture coordinates, `corners` face corners and `groups` groups, a skeleton `bones` bones
export const MAKEHUMAN_LIMITS = Object.freeze({ vertices: 1 << 20, corners: 1 << 23, groups: 1 << 16, bones: 4096 });
const own = (o, k) => o !== null && typeof o === 'object' && typeof k === 'string' && Object.hasOwn(o, k);
const deletedVertex = x => {
  const v = num(x);
  if (!Number.isInteger(v) || v < 0 || v >= MAKEHUMAN_LIMITS.vertices) throw new Error(`parseProxy: deleted vertex ${x} is not a vertex index below MAKEHUMAN_LIMITS.vertices (${MAKEHUMAN_LIMITS.vertices})`);
  return v;
};

export function parseObj(text) {
  const P = [], T = [], fv = [], ft = [], start = [0], group = [], groups = [], groupIndex = new Map(), L = MAKEHUMAN_LIMITS;
  const bad = msg => { throw new Error(`parseObj: ${msg}`); };
  let g = -1;
  const lines = text.split('\n');
  for (let li = 0; li < lines.length; li++) {
    const l = lines[li];
    if (l.length < 2) continue;
    const c0 = l.charCodeAt(0), c1 = l.charCodeAt(1);
    if (c0 === 118 && c1 === 32) {                                                                                             // v
      if (P.length >= L.vertices * 3) bad(`more than MAKEHUMAN_LIMITS.vertices (${L.vertices}) vertices`);
      const s = l.trim().split(/\s+/); P.push(num(s[1]), num(s[2]), num(s[3]));
    } else if (c0 === 118 && c1 === 116) {                                                                                     // vt
      if (T.length >= L.vertices * 2) bad(`more than MAKEHUMAN_LIMITS.vertices (${L.vertices}) texture coordinates`);
      const s = l.trim().split(/\s+/); T.push(num(s[1]), num(s[2]));
    } else if (c0 === 102 && c1 === 32) {                                                                                      // f
      const s = l.trim().split(/\s+/);
      if (s.length < 4) bad(`line ${li + 1}: a face of ${s.length - 1} corners (at least 3)`);
      if (fv.length + s.length - 1 > L.corners) bad(`more than MAKEHUMAN_LIMITS.corners (${L.corners}) face corners`);
      for (let k = 1; k < s.length; k++) {
        const p = s[k].split('/'), v = num(p[0]), t = p[1] ? num(p[1]) : 0;
        if (!Number.isInteger(v) || v < 1 || v > P.length / 3) bad(`line ${li + 1}: a face names vertex ${p[0]} of the ${P.length / 3} before it`);
        if (p[1] && (!Number.isInteger(t) || t < 1 || t > T.length / 2)) bad(`line ${li + 1}: a face names texture coordinate ${p[1]} of the ${T.length / 2} before it`);
        fv.push(v - 1); ft.push(p[1] ? t - 1 : -1);
      }
      start.push(fv.length); group.push(g < 0 ? 0 : g);
    } else if (c0 === 103 && c1 === 32) {                                                                                      // g
      const name = l.slice(2).trim();
      g = groupIndex.get(name) ?? -1;
      if (g < 0) { if (groups.length >= L.groups) bad(`more than MAKEHUMAN_LIMITS.groups (${L.groups}) groups`); groups.push(name); g = groups.length - 1; groupIndex.set(name, g); }
    }
  }
  if (!groups.length) groups.push('default');
  return { positions: Float32Array.from(P), uvs: Float32Array.from(T), faces: { v: Int32Array.from(fv), t: Int32Array.from(ft), start: Int32Array.from(start), group: Int32Array.from(group) }, groups };
}

export function parseTarget(text) {
  const idx = [], d = [];
  for (const l of text.split('\n')) {
    if (!l || l[0] === '#') continue;
    const s = l.trim().split(/\s+/); if (s.length < 4) continue;
    idx.push(num(s[0])); d.push(num(s[1]), num(s[2]), num(s[3]));
  }
  return { index: Uint32Array.from(idx), delta: Float32Array.from(d) };
}

// the weights of a slider's two or three anchor targets: below the middle it runs from min to average, above from
// average to max
function triple(v, names) {
  if (v < 0.5) return [[names[0], 1 - v / 0.5], [names[1], v / 0.5]];
  return [[names[1], 1 - (v - 0.5) / 0.5], [names[2], (v - 0.5) / 0.5]];
}
function ageWeights(a) {
  // MakeHuman's age slider: 0 = 1 year, 0.1875 = 11 years, 0.5 = 25 years, 1 = 90 years
  if (a < 0.1875) return [['baby', 1 - a / 0.1875], ['child', a / 0.1875]];
  if (a < 0.5) return [['child', 1 - (a - 0.1875) / 0.3125], ['young', (a - 0.1875) / 0.3125]];
  return [['young', 1 - (a - 0.5) / 0.5], ['old', (a - 0.5) / 0.5]];
}
export function macroTargets({ gender = 0.5, age = 0.5, muscle = 0.5, weight = 0.5, height = 0.5, proportions = 0.5, african = 1 / 3, asian = 1 / 3, caucasian = 1 / 3 } = {}) {
  const out = [];
  const G = [['female', 1 - gender], ['male', gender]], A = ageWeights(age);
  const M = triple(muscle, ['minmuscle', 'averagemuscle', 'maxmuscle']), W = triple(weight, ['minweight', 'averageweight', 'maxweight']);
  const es = african + asian + caucasian || 1, E = [['african', african / es], ['asian', asian / es], ['caucasian', caucasian / es]];
  const add = (file, w) => { if (w > 1e-4) out.push({ file, weight: w }); };
  for (const [e, ew] of E) for (const [g, gw] of G) for (const [a, aw] of A) add(`macrodetails/${e}-${g}-${a}.target`, ew * gw * aw);
  for (const [g, gw] of G) for (const [a, aw] of A) for (const [m, mw] of M) for (const [w, ww] of W) {
    const base = gw * aw * mw * ww;
    add(`macrodetails/universal-${g}-${a}-${m}-${w}.target`, base);
    if (height > 0.5) add(`macrodetails/height/${g}-${a}-${m}-${w}-maxheight.target`, base * (height - 0.5) * 2);
    if (height < 0.5) add(`macrodetails/height/${g}-${a}-${m}-${w}-minheight.target`, base * (0.5 - height) * 2);
    if (proportions > 0.5) add(`macrodetails/proportions/${g}-${a}-${m}-${w}-idealproportions.target`, base * (proportions - 0.5) * 2);
    if (proportions < 0.5) add(`macrodetails/proportions/${g}-${a}-${m}-${w}-uncommonproportions.target`, base * (0.5 - proportions) * 2);
  }
  return out;
}

export function applyTargets(positions, list) {
  const out = Float32Array.from(positions);
  for (const { target, weight } of list) {
    if (!target || !weight) continue;
    const { index, delta } = target;
    for (let k = 0; k < index.length; k++) { const i = index[k] * 3; if (i + 2 >= out.length) continue; out[i] += delta[k * 3] * weight; out[i + 1] += delta[k * 3 + 1] * weight; out[i + 2] += delta[k * 3 + 2] * weight; }
  }
  return out;
}

export const parseSkeleton = json => (typeof json === 'string' ? JSON.parse(json) : json);

const meanOf = (P, ids) => { let x = 0, y = 0, z = 0; for (const i of ids) { x += P[i * 3]; y += P[i * 3 + 1]; z += P[i * 3 + 2]; } const n = ids.length || 1; return [x / n, y / n, z / n]; };
const vsub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], vcross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const vnorm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// the bones in parents-first order, each at its joints on the shaped mesh; `scale` (MakeHuman's decimetres to metres
// is 0.1) and `offset` (added after scaling) put it in the world's units
export function fitSkeleton(skel, positions, { scale = 1, offset = [0, 0, 0] } = {}) {
  const S = parseSkeleton(skel), bad = msg => { throw new Error(`skeleton: ${msg}`); };
  if (!S || typeof S !== 'object' || !S.bones || typeof S.bones !== 'object' || !S.joints || typeof S.joints !== 'object') bad('bones and joints are objects');
  const joints = S.joints, nv = positions.length / 3;
  const P = scale === 1 && !offset.some(Boolean) ? positions : positions.map((v, i) => v * scale + offset[i % 3]);
  const jointAt = name => {
    if (!own(joints, name)) bad(`no joint ${name}`);
    const ids = joints[name];
    if (!Array.isArray(ids)) bad(`joint ${name} is not a list of vertices`);
    for (const i of ids) if (!Number.isInteger(i) || i < 0 || i >= nv) bad(`joint ${name} names vertex ${i} of ${nv}`);
    return meanOf(P, ids);
  };
  const names = Object.keys(S.bones);
  if (names.length > MAKEHUMAN_LIMITS.bones) bad(`more than MAKEHUMAN_LIMITS.bones (${MAKEHUMAN_LIMITS.bones}) bones`);
  // parents first: each bone after the chain of its ancestors not yet placed (walked up, not recursed, so a deep chain
  // cannot overflow the stack, and a bone that is its own ancestor is refused)
  const order = [], seen = new Set();
  for (const n of names.sort()) {
    const chain = [], onChain = new Set();
    for (let c = n; c && !seen.has(c);) {
      if (!own(S.bones, c) || !S.bones[c] || typeof S.bones[c] !== 'object') bad(`no bone ${c}${chain.length ? ` (the parent of ${chain[chain.length - 1]})` : ''}`);
      if (onChain.has(c)) bad(`bone ${c} is its own ancestor`);
      onChain.add(c); chain.push(c); c = S.bones[c].parent;
    }
    for (let i = chain.length - 1; i >= 0; i--) { seen.add(chain[i]); order.push(chain[i]); }
  }
  const index = new Map(order.map((n, i) => [n, i]));
  const bones = order.map(name => {
    const b = S.bones[name], head = jointAt(b.head), tail = jointAt(b.tail);
    let normal = [1, 0, 0];
    const pl = own(S.planes, b.rotation_plane) ? S.planes[b.rotation_plane] : null;
    if (pl) {
      if (!Array.isArray(pl) || pl.length !== 3) bad(`plane ${b.rotation_plane} is not three joints`);
      const [a, c, d] = pl.map(jointAt); const n = vcross(vsub(d, c), vsub(c, a)); if (Math.hypot(...n) > 1e-9) normal = vnorm(n);
    }
    return { name, parent: b.parent ? index.get(b.parent) : -1, head, tail, normal };
  });
  return { bones, index };
}

export function parseWeights(json, boneNames, count, { max = 4 } = {}) {
  if (!(Number.isInteger(count) && count >= 0 && count <= MAKEHUMAN_LIMITS.vertices)) throw new Error(`parseWeights: count must be a whole number up to MAKEHUMAN_LIMITS.vertices (${MAKEHUMAN_LIMITS.vertices}), got ${count}`);
  if (!(Number.isInteger(max) && max >= 1 && max <= 16)) throw new Error(`parseWeights: max must be a whole number from 1 to 16, got ${max}`);
  const W = (typeof json === 'string' ? JSON.parse(json) : json).weights;
  const lists = Array.from({ length: count }, () => []);
  const bi = new Map(boneNames.map((n, i) => [n, i]));
  for (const [bone, pairs] of Object.entries(W)) {
    const b = bi.get(bone); if (b == null) continue;
    for (const [v, w] of pairs) if (Number.isInteger(v) && v >= 0 && v < count && w > 0) lists[v].push([b, w]);
  }
  const index = new Uint16Array(count * max), weight = new Float32Array(count * max);
  for (let v = 0; v < count; v++) {
    const l = lists[v].sort((a, b) => b[1] - a[1]).slice(0, max), s = l.reduce((a, e) => a + e[1], 0);
    if (!l.length) { weight[v * max] = 1; continue; }
    l.forEach(([b, w], k) => { index[v * max + k] = b; weight[v * max + k] = w / s; });
  }
  return { index, weight, max };
}

export function parseProxy(text) {
  const out = { name: '', obj: '', material: '', refs: null, w: null, d: null, scale: { x: null, y: null, z: null }, deleteVerts: null, zDepth: 50, license: null, tags: [] };
  const refs = [], w = [], d = [];
  let mode = '', marked = 0, top = -1;
  const del = [];   // ranges [first, last] of deleted vertices
  for (const raw of text.split('\n')) {
    const l = raw.trim();
    if (!l) continue;
    if (l[0] === '#') { if (/CC0/.test(l)) out.license = out.license ?? 'CC0'; continue; }
    const s = l.split(/\s+/);
    if (mode === 'verts' && /^-?\d/.test(s[0])) {
      // (no more vertices than a mesh may have, each naming base vertices that can be)
      if (refs.length >= MAKEHUMAN_LIMITS.vertices * 3) throw new Error(`parseProxy: more than MAKEHUMAN_LIMITS.vertices (${MAKEHUMAN_LIMITS.vertices}) vertices`);
      const three = s.length >= 9 ? [s[0], s[1], s[2]] : [s[0], s[0], s[0]];
      for (const x of three) { const v = num(x); if (!Number.isInteger(v) || v < 0 || v >= MAKEHUMAN_LIMITS.vertices) throw new Error(`parseProxy: a vertex names base vertex ${x}, not one below MAKEHUMAN_LIMITS.vertices (${MAKEHUMAN_LIMITS.vertices})`); refs.push(v); }
      if (s.length >= 9) { w.push(num(s[3]), num(s[4]), num(s[5])); d.push(num(s[6]), num(s[7]), num(s[8])); }
      else { w.push(1, 0, 0); d.push(0, 0, 0); }
      continue;
    }
    if (mode === 'delete' && /^\d/.test(s[0])) {
      for (let k = 0; k < s.length; k++) {
        const range = s[k + 1] === '-', a = deletedVertex(s[k]), b = range ? deletedVertex(s[k + 2]) : a;
        if (b >= a) {
          marked += b - a + 1;
          if (marked > MAKEHUMAN_LIMITS.vertices) throw new Error(`parseProxy: more than MAKEHUMAN_LIMITS.vertices (${MAKEHUMAN_LIMITS.vertices}) deleted vertices`);
          del.push(a, b); top = Math.max(top, b);
        }
        if (range) k += 2;
      }
      continue;
    }
    // (a keyword inside the vertex list, as some files put their material there, keeps the list going)
    if (mode !== 'verts' || s[0] === 'delete_verts') mode = '';
    switch (s[0]) {
      case 'name': out.name = s[1]; break;
      case 'obj_file': out.obj = s[1]; break;
      case 'material': out.material = s[1]; break;
      case 'x_scale': case 'y_scale': case 'z_scale': out.scale[s[0][0]] = [num(s[1]), num(s[2]), num(s[3])]; break;
      case 'z_depth': out.zDepth = num(s[1]); break;
      case 'license': out.license = s.slice(1).join(' '); break;
      case 'vertexboneweights_file': out.weights = s[1]; break;
      case 'tag': out.tags.push(s.slice(1).join(' ')); break;
      case 'verts': mode = 'verts'; break;
      case 'delete_verts': mode = 'delete'; break;
    }
  }
  out.refs = Int32Array.from(refs); out.w = Float32Array.from(w); out.d = Float32Array.from(d);
  if (del.length) { const m = new Uint8Array(top + 1); for (let i = 0; i < del.length; i += 2) m.fill(1, del[i], del[i + 1] + 1); out.deleteVerts = m; }
  return out;
}

// (a proxy's base vertices, and its scale's, are checked against the base mesh it is fitted to before any is read)
function checkRefs(proxy, nb, fn) {
  const refs = proxy.refs;
  for (let i = 0; i < refs.length; i++) if (!(refs[i] >= 0 && refs[i] < nb)) throw new Error(`${fn}: the proxy names base vertex ${refs[i]} of ${nb}`);
  for (const a of ['x', 'y', 'z']) {
    const sc = proxy.scale?.[a];
    if (sc && !(Number.isInteger(sc[0]) && Number.isInteger(sc[1]) && sc[0] >= 0 && sc[1] >= 0 && sc[0] < nb && sc[1] < nb && Number.isFinite(sc[2]) && sc[2] !== 0)) throw new Error(`${fn}: the proxy's ${a}_scale names base vertices ${sc[0]} and ${sc[1]} of ${nb} over ${sc[2]}`);
  }
}

export function fitProxy(proxy, base) {
  checkRefs(proxy, Math.floor(base.length / 3), 'fitProxy');
  const n = proxy.refs.length / 3, out = new Float32Array(n * 3);
  const sc = a => (proxy.scale[a] ? Math.abs(base[proxy.scale[a][0] * 3 + 'xyz'.indexOf(a)] - base[proxy.scale[a][1] * 3 + 'xyz'.indexOf(a)]) / proxy.scale[a][2] : 1);
  const s = [sc('x'), sc('y'), sc('z')];
  for (let i = 0; i < n; i++) {
    for (let a = 0; a < 3; a++) {
      let v = 0;
      for (let k = 0; k < 3; k++) v += base[proxy.refs[i * 3 + k] * 3 + a] * proxy.w[i * 3 + k];
      out[i * 3 + a] = v + proxy.d[i * 3 + a] * s[a];
    }
  }
  return out;
}

export function proxyWeights(proxy, bw) {
  const max0 = bw.max ?? 4;
  if (!(Number.isInteger(max0) && max0 >= 1 && max0 <= 16)) throw new Error(`proxyWeights: max must be a whole number from 1 to 16, got ${max0}`);
  checkRefs({ refs: proxy.refs }, Math.floor(bw.weight.length / max0), 'proxyWeights');
  const n = proxy.refs.length / 3, max = bw.max ?? 4, index = new Uint16Array(n * max), weight = new Float32Array(n * max);
  const acc = new Map();
  for (let i = 0; i < n; i++) {
    acc.clear();
    for (let k = 0; k < 3; k++) {
      const r = proxy.refs[i * 3 + k], wr = proxy.w[i * 3 + k]; if (wr <= 0) continue;
      for (let j = 0; j < max; j++) { const w = bw.weight[r * max + j]; if (w > 0) { const b = bw.index[r * max + j]; acc.set(b, (acc.get(b) ?? 0) + w * wr); } }
    }
    const l = [...acc.entries()].sort((a, b) => b[1] - a[1]).slice(0, max), s = l.reduce((a, e) => a + e[1], 0) || 1;
    if (!l.length) weight[i * max] = 1;
    l.forEach(([b, w], k) => { index[i * max + k] = b; weight[i * max + k] = w / s; });
  }
  return { index, weight, max };
}

export function parseMaterial(text) {
  const out = {};
  for (const raw of text.split('\n')) {
    const l = raw.trim(); if (!l || l[0] === '#') continue;
    const k = l.indexOf(' '); if (k < 0) continue;
    const key = l.slice(0, k), val = l.slice(k + 1).trim();
    out[key] = /^[-\d.]+(\s+[-\d.]+)*$/.test(val) ? (val.includes(' ') ? val.split(/\s+/).map(num) : num(val)) : val;
  }
  return out;
}

// a mesh's faces as triangles with one vertex per distinct (position, uv) corner: what a GPU draws. `keep(face)` picks
// faces (by group, by deleted vertices); returns { positions, uvs, index, source (the original vertex of each) }
export function renderMesh(obj, positions = obj.positions, keep = () => true) {
  const { v, t, start } = obj.faces, map = new Map(), src = [], uv = [], idx = [];
  const nP = Math.floor(positions.length / 3), nT = Math.floor(obj.uvs.length / 2);
  const corner = (vi, ti) => {
    if (!Number.isInteger(vi) || vi < 0 || vi >= nP) throw new Error(`renderMesh: a face names vertex ${vi} of ${nP}`);
    if (!Number.isInteger(ti) || ti < -1 || ti >= nT) throw new Error(`renderMesh: a face names texture coordinate ${ti} of ${nT}`);
    const key = vi * (nT + 1) + (ti + 1);
    let k = map.get(key);
    if (k == null) { k = src.length; map.set(key, k); src.push(vi); uv.push(ti >= 0 ? obj.uvs[ti * 2] : 0, ti >= 0 ? obj.uvs[ti * 2 + 1] : 0); }
    return k;
  };
  for (let f = 0; f < start.length - 1; f++) {
    if (!keep(f)) continue;
    const a = start[f], n = start[f + 1] - a;
    if (!(a >= 0 && n >= 0 && a + n <= v.length && a + n <= t.length)) throw new Error(`renderMesh: face ${f}'s corners ${a} to ${a + n} are not in the mesh's ${v.length}`);
    const c = []; for (let k = 0; k < n; k++) c.push(corner(v[a + k], t[a + k]));
    // quads split along their shorter diagonal
    if (n === 4) {
      const p = i => [positions[src[c[i]] * 3], positions[src[c[i]] * 3 + 1], positions[src[c[i]] * 3 + 2]];
      const d02 = Math.hypot(...vsub(p(0), p(2))), d13 = Math.hypot(...vsub(p(1), p(3)));
      if (d02 <= d13) idx.push(c[0], c[1], c[2], c[0], c[2], c[3]); else idx.push(c[0], c[1], c[3], c[1], c[2], c[3]);
    } else for (let k = 1; k < n - 1; k++) idx.push(c[0], c[k], c[k + 1]);
  }
  const P = new Float32Array(src.length * 3);
  src.forEach((s, i) => { P[i * 3] = positions[s * 3]; P[i * 3 + 1] = positions[s * 3 + 1]; P[i * 3 + 2] = positions[s * 3 + 2]; });
  return { positions: P, uvs: Float32Array.from(uv), index: Uint32Array.from(idx), source: Int32Array.from(src) };
}

// smooth vertex normals of an indexed triangle mesh, shared across uv seams (by `source`, the original vertex)
export function vertexNormals(positions, index, source = null) {
  const n = Math.floor(positions.length / 3), key = source ?? Int32Array.from({ length: n }, (_, i) => i);
  if (key.length < n) throw new Error(`vertexNormals: source has ${key.length} entries for ${n} vertices`);
  // (the largest source vertex found by a loop: spreading a big mesh's indices into Math.max overflows the stack)
  let m = 0;
  for (let i = 0; i < n; i++) { const k = key[i]; if (!Number.isInteger(k) || k < 0) throw new Error(`vertexNormals: source vertex ${k}`); if (k >= m) m = k + 1; }
  if (m > Math.max(n, MAKEHUMAN_LIMITS.vertices)) throw new Error(`vertexNormals: source names vertex ${m - 1}, past MAKEHUMAN_LIMITS.vertices (${MAKEHUMAN_LIMITS.vertices})`);
  const acc = new Float32Array(m * 3);
  if (index.length % 3) throw new Error(`vertexNormals: ${index.length} indices are not whole triangles`);
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i], b = index[i + 1], c = index[i + 2];
    if (!(Number.isInteger(a) && Number.isInteger(b) && Number.isInteger(c) && a >= 0 && b >= 0 && c >= 0 && a < n && b < n && c < n)) throw new Error(`vertexNormals: triangle ${i / 3} names vertices ${a}, ${b}, ${c} of ${n}`);
    const ax = positions[a * 3], ay = positions[a * 3 + 1], az = positions[a * 3 + 2];
    const e1 = [positions[b * 3] - ax, positions[b * 3 + 1] - ay, positions[b * 3 + 2] - az], e2 = [positions[c * 3] - ax, positions[c * 3 + 1] - ay, positions[c * 3 + 2] - az];
    const fn = vcross(e1, e2);   // (area-weighted)
    for (const v of [a, b, c]) { const k = key[v] * 3; acc[k] += fn[0]; acc[k + 1] += fn[1]; acc[k + 2] += fn[2]; }
  }
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { const k = key[i] * 3, l = Math.hypot(acc[k], acc[k + 1], acc[k + 2]) || 1; out[i * 3] = acc[k] / l; out[i * 3 + 1] = acc[k + 1] / l; out[i * 3 + 2] = acc[k + 2] / l; }
  return out;
}
