// Glass for a page (three.js WebGPU + TSL): broken panes and their shards, the cracks running through a pane before it
// comes apart, and the fine dust a break throws.
//
// The glass: three's physical transmission (refraction through the piece's thickness, Fresnel reflection, crisp highlights
// from a near-mirror surface, ior 1.52) with soda-lime float glass's own absorption: Rubin's measured extinction
// coefficients for clear float (Solar Energy Materials 12, 1985) give alpha = 4 pi k / lambda = 16.2, 5.0 and 4.9 per metre
// at 650, 550 and 450 nm (iron's absorption: Fe2+ in the red and near infrared), so a 6 mm pane is nearly clear face-on and
// a shard seen through its edge, light running along its width, is the deep blue-green of a float glass edge. A side face
// (an edge) takes its piece's width as the path the light travels; a face its thickness.
//
// pieceGeometry(THREE, pieces, { thickness, capacity }) -> { geometry, add(i, piece), count }
//   pieces: [{ front: [u, v, ...], back: [u, v, ...] }] about each piece's own centroid (the struck face at z = -h/2, the
//   back at +h/2, z the way the ball travels); triangulated caps and side quads, with attributes pid (its index), edge (1
//   on a side face), path (m) and tEdge (when the crack reached that corner: pieces[i].times, per corner). capacity: vertices to keep room for (pieces broken off later, added with add()).
// pieceTransforms(THREE, count) -> { texture, set(i, p, q, scale), hide(i), update() }: each piece's place, rotation and
//   scale in a float texture, read by its vertices (one draw for every piece).
// placeNodes(transforms) -> { position, nW, normalView, q, scale }: the nodes that put a mesh's vertices on those pieces,
//   for a page's own meshes that ride on them (attributes pid, the piece; position and normal in the piece's own frame,
//   its rest pose's): what glassPieceMaterial's positionNode is.
// glassPieceMaterial(THREE, { transforms, thickness, tint, roughness, time, env }) -> MeshPhysicalNodeMaterial for those
//   pieces (time: a uniform, the edges shown once the crack has reached them; env: studioEnvironment(THREE)).
// studioEnvironment(THREE, { boxes }) -> an HDR studio of softboxes for the glass's own reflections; or give the page's own
//   environment as env (an equirectangular HDRI, or its PMREM as three's PMREMGenerator makes it): envScale(THREE, env) (for
//   an equirectangular image; a PMREM's scale is given as `scale`, from the image it was made from) keeps the cracks'
//   mirrors as strong.
// glassPaneMaterial(THREE, { thickness }) -> the same glass for a plain mesh (the intact pane).
// crackFaces(THREE, lines, { frame, thickness, time, fade, attach, env, origin, fracture }) -> Mesh: each crack as the
//   narrow face it is through the glass, bright where it catches the light, drawn up to the time the front has reached
//   (lines: [{ pts: [u, v, t, ...], release: s (when it fades: the pieces either side have gone) }]), its mirror carrying
//   the pieces' fracture relief (origin, fracture as glassPieceMaterial's); plus crackLines(...) the same as hairlines.
//   mesh.setEnvironment(pmrem, scale) moves either onto another prefiltered environment (a page's reflection probe).
// glassDust(THREE, { count, time, gravity, floor, lit, drop }) -> { mesh, emit(list) }: round specks with an exact
//   drag-and-fall path (any time, either way): list [{ p, v, t, size }]; drop: true, water drops (small lenses).
// GLASS_ABSORPTION, glassTransmittance(path) -> [r, g, b]: the absorption above, for checks; GLASS_LOOK_ABSORPTION what the
//   glass is drawn with (chosen: Rubin's red, more in the blue, the green of float glass's edges in photographs).
// glassSurfaceMap(THREE, { size, extent, seed }) -> { texture, extent }: prints, smudges, a wipe and dust for a lab pane;
//   give it to glassPieceMaterial / glassPaneMaterial as surface: { map, offset, strength } (the film a faint clearcoat
//   seen in the highlights, the dust scattering). glassPieceMaterial's side faces carry fracture relief (rib marks and
//   hackle round origin, the break's start in the pane's coordinates; fracture: false for none).
// interlayerBridges(THREE, lines, pieces, { transforms }) -> Mesh: a laminate's PVB across its cracks, white as it is drawn
//   out; interlayerEdge(THREE, { frame, width, height }) -> Mesh: its cut edge round the pane.
import { Fn, attribute, float, vec2, vec3, vec4, int, ivec2, textureLoad, texture, equirectUV, reflect, pmremTexture, uniform, varying, mix, max, min, smoothstep, clamp, exp, dot, normalize, cross, abs, select, cameraViewMatrix, cameraPosition, positionWorld, normalWorld, positionLocal, normalLocal, instancedBufferAttribute, Discard, If, pow, sin, cos, hash, sqrt, length, fwidth, mx_noise_float, uv } from 'three/tsl';

export const GLASS_ABSORPTION = [16.2, 5.0, 4.9];
// What the page draws with (chosen, from photographs of clear float glass's edges, which are green: Rubin's red, and in
// the blue more than his single 450 nm value, as a picture's broad blue band takes in iron's Fe3+ bands at 380-440 nm),
// per metre. Face-on a 4 mm pane stays all but clear (98 % in the green, 97 % in the blue); along a pane's edge the light
// has come tens of centimetres and is green.
export const GLASS_LOOK_ABSORPTION = [16.2, 4.6, 7.5];
// (the light seen at an edge has come in through the faces near it and along the glass by total internal reflection, not
// all the way across a pane: its path taken as the piece's size up to 15 cm, chosen)
export const EDGE_PATH_MAX = 0.15;

// A photographer's studio as glass sees it (an equirectangular HDR image for the glass's own envMap, so its faces carry the
// long bright reflections of softboxes and strip lights, as product shots of glass do, without lighting the rest of the
// scene): a dark room with rectangular lights. boxes: [{ yaw, pitch, w, h (degrees), power }]; yaw 0 is +z, 90 is +x.
export function studioEnvironment(THREE, { width = 1024, boxes } = {}) {
  const H = width / 2, data = new Float32Array(width * H * 4);
  // (a studio for glass: strip lights all round so that pieces at any angle catch one, a big softbox above, and the lit
  // floor and backdrop a little brighter than the dark room)
  const B = boxes ?? [
    { yaw: 0, pitch: 40, w: 80, h: 30, power: 6 },
    ...[-150, -105, -60, -20, 25, 65, 110, 155].map((yaw, k) => ({ yaw, pitch: 6 + (k % 3) * 9, w: 9 + (k % 2) * 5, h: 70, power: 9 + (k % 3) * 4 })),
    { yaw: 180, pitch: 30, w: 50, h: 16, power: 5 },
    // the ceiling's panels, so that shards lying on the floor catch them
    ...[-135, -45, 45, 135].map(yaw => ({ yaw, pitch: 62, w: 30, h: 12, power: 6 })),
    { yaw: 0, pitch: 82, w: 200, h: 8, power: 5 },
    { yaw: 90, pitch: -25, w: 120, h: 20, power: 0.6 },
    { yaw: -90, pitch: -25, w: 120, h: 20, power: 0.6 },
  ];
  for (let j = 0; j < H; j++) for (let i = 0; i < width; i++) {
    const yaw = (i / width) * 360 - 180, pitch = 90 - (j / H) * 180;
    let r = 0.004 + Math.max(0, -pitch) * 0.00004, g = r, b = r * 1.1;   // a dark room, the floor a shade lighter
    for (const q of B) {
      let dy = yaw - q.yaw; dy -= Math.round(dy / 360) * 360;
      const ex = Math.abs(dy) / (q.w / 2), ey = Math.abs(pitch - q.pitch) / (q.h / 2);
      if (ex < 1 && ey < 1) { const soft = (1 - Math.pow(ex, 8)) * (1 - Math.pow(ey, 8)); r += q.power * soft; g += q.power * soft; b += q.power * soft * 1.02; }
    }
    const k = (j * width + i) * 4; data[k] = r; data[k + 1] = g; data[k + 2] = b; data[k + 3] = 1;
  }
  const t = new THREE.DataTexture(data, width, H, THREE.RGBAFormat, THREE.FloatType);
  t.mapping = THREE.EquirectangularReflectionMapping; t.colorSpace = THREE.LinearSRGBColorSpace; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearFilter; t.generateMipmaps = false; t.flipY = true;
  t.needsUpdate = true;
  return t;
}
export const glassTransmittance = d => GLASS_ABSORPTION.map(a => Math.exp(-a * d));

const TW = 1024;   // texels a row in the transforms texture (two a piece)

export function pieceGeometry(THREE, pieces, { thickness, capacity = 0 } = {}) {
  const h = thickness, tri = [];
  const build = (pc, i) => {
    const F = pc.front, B = pc.back, n = F.length / 2, out = [];
    let area = 0; for (let k = 0; k < n; k++) { const j = (k + 1) % n; area += F[k * 2] * F[j * 2 + 1] - F[j * 2] * F[k * 2 + 1]; }
    const ccw = area >= 0, path = Math.min(Math.max(Math.sqrt(Math.abs(area) / 2) * 2, h), EDGE_PATH_MAX), c = pc.c ?? [0, 0];
    const idx = (k) => (ccw ? k : n - 1 - k);
    const shape = [], shapeB = [];
    for (let k = 0; k < n; k++) { shape.push(new THREE.Vector2(F[idx(k) * 2], F[idx(k) * 2 + 1])); shapeB.push(new THREE.Vector2(B[idx(k) * 2], B[idx(k) * 2 + 1])); }
    const faces = THREE.ShapeUtils.triangulateShape(shape.slice(), []);   // (it drops a repeated end point from what it is given)
    const T = pc.times ?? [], tv = k => T[idx(k)] ?? 0;
    const put = (p, nn, edge, te = 0) => out.push(p[0], p[1], p[2], nn[0], nn[1], nn[2], i, edge, edge ? path : h, te, p[0] + c[0], p[1] + c[1]);
    // struck face (z = -h/2, facing -z): reversed winding; back face (+h/2)
    for (const [a, b, c] of faces) {
      for (const k of [a, c, b]) put([shape[k].x, shape[k].y, -h / 2], [0, 0, -1], 0);
      for (const k of [a, b, c]) put([shapeB[k].x, shapeB[k].y, h / 2], [0, 0, 1], 0);
    }
    for (let k = 0; k < n; k++) {
      const j = (k + 1) % n, a = [shape[k].x, shape[k].y, -h / 2], b = [shape[j].x, shape[j].y, -h / 2], c = [shapeB[j].x, shapeB[j].y, h / 2], d = [shapeB[k].x, shapeB[k].y, h / 2];
      const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
      let nn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]; const l = Math.hypot(...nn) || 1; nn = nn.map(x => x / l);
      for (const [p, te] of [[a, tv(k)], [b, tv(j)], [c, tv(j)], [a, tv(k)], [c, tv(j)], [d, tv(k)]]) put(p, nn, 1, te);
    }
    return out;
  };
  let all = []; pieces.forEach((pc, i) => { const o = build(pc, i); for (const x of o) all.push(x); });
  const S = 12, nv = all.length / S, cap = Math.max(nv, capacity);
  const pos = new Float32Array(cap * 3), nor = new Float32Array(cap * 3), pid = new Float32Array(cap), edge = new Float32Array(cap), path = new Float32Array(cap), tEdge = new Float32Array(cap), puv = new Float32Array(cap * 2);
  const write = (arr, at) => { for (let k = 0; k < arr.length / S; k++) { const s = k * S, d = at + k; pos[d * 3] = arr[s]; pos[d * 3 + 1] = arr[s + 1]; pos[d * 3 + 2] = arr[s + 2]; nor[d * 3] = arr[s + 3]; nor[d * 3 + 1] = arr[s + 4]; nor[d * 3 + 2] = arr[s + 5]; pid[d] = arr[s + 6]; edge[d] = arr[s + 7]; path[d] = arr[s + 8]; tEdge[d] = arr[s + 9]; puv[d * 2] = arr[s + 10]; puv[d * 2 + 1] = arr[s + 11]; } };
  write(all, 0); all = null;
  const geometry = new THREE.BufferGeometry();
  // (static: three r187 uploads a dynamic attribute every frame whether or not it changed; these go up only when add()
  // writes a new piece into them, as the ranges it wrote)
  const A = (arr, n) => new THREE.BufferAttribute(arr, n);
  geometry.setAttribute('position', A(pos, 3)); geometry.setAttribute('normal', A(nor, 3));
  geometry.setAttribute('pid', A(pid, 1)); geometry.setAttribute('edge', A(edge, 1)); geometry.setAttribute('path', A(path, 1)); geometry.setAttribute('tEdge', A(tEdge, 1)); geometry.setAttribute('puv', A(puv, 2));
  geometry.setDrawRange(0, Math.max(nv, 3));   // (an empty one draws a single degenerate triangle)
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);
  let count = nv;
  return {
    geometry, get count() { return count; },
    add(i, pc) {
      const o = build(pc, i), n = o.length / S;
      if (count + n > cap) return false;
      write(o, count);
      for (const name of ['position', 'normal', 'pid', 'edge', 'path', 'tEdge', 'puv']) { const a = geometry.getAttribute(name); a.addUpdateRange(count * a.itemSize, n * a.itemSize); a.needsUpdate = true; }
      count += n; geometry.setDrawRange(0, Math.max(count, 3));
      return true;
    },
  };
}

export function pieceTransforms(THREE, count) {
  const rows = Math.max(1, Math.ceil(count * 2 / TW)), data = new Float32Array(TW * rows * 4);
  for (let i = 0; i < count; i++) { data[i * 8 + 3] = 1; data[i * 8 + 7] = 1; }
  const texture = new THREE.DataTexture(data, TW, rows, THREE.RGBAFormat, THREE.FloatType);
  texture.magFilter = THREE.NearestFilter; texture.minFilter = THREE.NearestFilter; texture.generateMipmaps = false; texture.needsUpdate = true;
  return {
    texture, count, data,
    set(i, p, q, s = 1) { const o = i * 8; data[o] = p[0]; data[o + 1] = p[1]; data[o + 2] = p[2]; data[o + 3] = s; data[o + 4] = q[0]; data[o + 5] = q[1]; data[o + 6] = q[2]; data[o + 7] = q[3]; },
    hide(i) { data[i * 8 + 3] = 0; },
    update() { texture.needsUpdate = true; },
  };
}

// a vector turned by a quaternion (TSL)
const qrotate = (q, v) => { const t = cross(q.xyz, v).mul(2); return v.add(t.mul(q.w)).add(cross(q.xyz, t)); };

export function placeNodes(transforms) {
  const id = int(attribute('pid', 'float')).mul(2);
  const at = k => ivec2(id.add(k).mod(TW), id.add(k).div(TW));
  const T0 = textureLoad(transforms.texture, at(0)), T1 = textureLoad(transforms.texture, at(1));
  const position = qrotate(T1, positionLocal.mul(T0.w)).add(T0.xyz);
  const nW = varying(normalize(qrotate(T1, normalLocal)), 'vGlassNormal');
  return { position, normalView: normalize(cameraViewMatrix.mul(vec4(nW, 0)).xyz), scale: T0.w, q: varying(T1, 'vGlassQ'), nW };
}

// A pane as it stands in a lab: faint fingerprints where hands held it, smudges and a cloth's wipe, and settled dust, barely
// there face-on and seen in the highlights (where the reflection of a light crosses them). An RG texture over `extent`
// metres (repeating): red the oily film (fingerprints' ridges, smudges, wipe streaks), green the dust (specks and a few
// fibres). All chosen to look like photographs of lab glass under hard light: a print 16 x 22 mm with ridges 0.5 mm apart
// (adult ridge breadth 0.4 to 0.5 mm), prints near the edges where a pane is handled, a few hundred specks of 0.03 to 0.2 mm
// a square metre... Made once (about 0.1 s) and shared; each pane reads it at its own offset.
// glassSurfaceMap(THREE, { size (texels, 2048), extent (m, 0.6), seed, prints (14), smudge (1), dust (1) }) -> { texture, extent }
const SURFACES = new Map();
export function glassSurfaceMap(THREE, { size = 2048, extent = 0.6, seed = 7, prints = 14, smudge = 1, dust = 1 } = {}) {
  const key = [size, extent, seed, prints, smudge, dust].join();
  if (SURFACES.has(key)) return SURFACES.get(key);
  let sd = seed >>> 0 || 1; const rnd = () => { sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0; return sd / 4294967296; };
  const N = size, px = extent / N, oil = new Float32Array(N * N), grit = new Float32Array(N * N);
  // value noise on a lattice (wrapping), for the smudges' blotches
  const lat = (L, s) => { const a = new Float32Array(L * L); let q = s; for (let i = 0; i < a.length; i++) { q = (Math.imul(q, 1664525) + 1013904223) >>> 0; a[i] = q / 4294967296; } return a; };
  const vn = (a, L, x, y) => { const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const g = (i, j) => a[(((j % L) + L) % L) * L + (((i % L) + L) % L)];
    return (g(xi, yi) * (1 - sx) + g(xi + 1, yi) * sx) * (1 - sy) + (g(xi, yi + 1) * (1 - sx) + g(xi + 1, yi + 1) * sx) * sy; };
  const LS = [lat(8, seed + 1), lat(16, seed + 2), lat(32, seed + 3), lat(64, seed + 4)];
  // smudges: blotches of film (fbm at 1/8 the resolution, then filled in), stretched along the way a hand wiped
  const M = N >> 3, low = new Float32Array(M * M);
  for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) {
    let f = 0, w = 0.5; for (let o = 0; o < 4; o++) { const L = 8 << o; f += w * vn(LS[o], L, (i / M) * L * 1.6, (j / M) * L); w *= 0.5; }
    low[j * M + i] = Math.max(0, (f - 0.64) / 0.14);
  }
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const x = i / 8, y = j / 8, xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, a = (xi % M), b = (yi % M), a1 = (a + 1) % M, b1 = (b + 1) % M;
    const v = (low[b * M + a] * (1 - fx) + low[b * M + a1] * fx) * (1 - fy) + (low[b1 * M + a] * (1 - fx) + low[b1 * M + a1] * fx) * fy;
    oil[j * N + i] = Math.min(1, v) * 0.22 * smudge;
  }
  // a cloth's wipe: a few broad arcs of fine streaks
  for (let k = 0; k < 3; k++) {
    const cx = rnd() * extent, cy = rnd() * extent, R0 = 0.12 + rnd() * 0.25, w = 0.02 + rnd() * 0.03, a0 = rnd() * Math.PI * 2, a1 = a0 + 0.6 + rnd() * 1.2, str = (0.06 + rnd() * 0.06) * smudge;
    const steps = Math.ceil((a1 - a0) * R0 / (px * 0.7));
    for (let s = 0; s < steps; s++) {
      const th = a0 + (a1 - a0) * s / steps, fade = Math.sin(Math.PI * s / steps);
      for (let q = -w; q <= w; q += px * 0.7) {
        const r = R0 + q, x = cx + r * Math.cos(th), y = cy + r * Math.sin(th), i = ((Math.floor(x / px) % N) + N) % N, j = ((Math.floor(y / px) % N) + N) % N;
        const streak = 0.5 + 0.5 * Math.sin(q / 0.0011 * Math.PI + 3 * vn(LS[3], 64, th * 9, q * 200));
        oil[j * N + i] = Math.max(oil[j * N + i], str * fade * streak * (1 - Math.abs(q) / w));
      }
    }
  }
  // fingerprints: ridges round a core (a whorl or a loop), the print fading at its edge and where the finger pressed least
  for (let k = 0; k < prints; k++) {
    const edgeSide = rnd(), along = rnd() * extent, inset = 0.008 + rnd() * 0.05;
    const cx = k < prints * 0.75 ? (edgeSide < 0.25 ? inset : edgeSide < 0.5 ? extent - inset : along) : rnd() * extent;
    const cy = k < prints * 0.75 ? (edgeSide < 0.25 || edgeSide < 0.5 ? along : edgeSide < 0.75 ? inset : extent - inset) : rnd() * extent;
    const ang = rnd() * Math.PI * 2, a = 0.007 + rnd() * 0.002, b = a * (1.3 + rnd() * 0.2), lam = 0.00048 + rnd() * 0.00006, str = (0.35 + rnd() * 0.45) * smudge;
    const loop = rnd() < 0.6, press = rnd() * Math.PI * 2, smear = rnd() < 0.3 ? 0.004 * rnd() : 0;
    const ca = Math.cos(ang), sa = Math.sin(ang), span = Math.ceil((b + smear) * 1.2 / px);
    const ci = Math.round(cx / px), cj = Math.round(cy / px);
    for (let dj = -span; dj <= span; dj++) for (let di = -span; di <= span; di++) {
      let acc = 0;
      for (const [ox, oy] of [[-0.25, -0.25], [0.25, -0.25], [-0.25, 0.25], [0.25, 0.25]]) {
        const wx = (di + ox) * px, wy = (dj + oy) * px, x = wx * ca + wy * sa, y = -wx * sa + wy * ca + (smear ? Math.max(0, x) * 0.0 : 0);
        const e = Math.hypot(x / a, y / b), edgeN = 0.12 * (vn(LS[2], 32, x * 900 + k * 7, y * 900) - 0.5);
        if (e > 1.05 + edgeN) continue;
        const th = Math.atan2(y, x), rho = Math.hypot(x / (a / b), y);
        const ph = (loop ? rho + 0.0016 * Math.max(0, Math.sin(th)) * Math.exp(-rho / 0.004) : rho) / lam + 1.4 * vn(LS[3], 64, x * 400 + k, y * 400);
        const ridge = Math.pow(0.5 + 0.5 * Math.cos(2 * Math.PI * ph), 1.5);
        const p = 0.55 + 0.45 * Math.cos(th - press);   // (one side of the print pressed harder)
        acc += (0.25 + 0.75 * ridge) * p * (1 - smoothstep01(0.7, 1.05 + edgeN, e));
      }
      const i = ((ci + di) % N + N) % N, j = ((cj + dj) % N + N) % N;
      oil[j * N + i] = Math.min(1, oil[j * N + i] + str * acc / 4);
    }
  }
  // dust: specks (most smaller than a texel: their share of it), a little denser toward the bottom edge, and a few fibres
  const specks = Math.round(dust * 900 * (extent * extent) / 0.36);
  for (let k = 0; k < specks; k++) {
    const x = rnd() * extent, y = Math.pow(rnd(), 1.3) * extent, d = 0.00003 + Math.pow(rnd(), 3) * 0.00017, cov = Math.min(1, (d * d) / (px * px) * 1.6);
    const i = Math.floor(x / px) % N, j = Math.floor(y / px) % N; grit[j * N + i] = Math.min(1, grit[j * N + i] + Math.max(cov, 0.15));
  }
  for (let k = 0; k < Math.round(dust * 14 * (extent * extent) / 0.36); k++) {
    let x = rnd() * extent, y = rnd() * extent, th = rnd() * Math.PI * 2; const L = 0.001 + rnd() * 0.003;
    for (let s = 0; s < L; s += px * 0.5) { th += (rnd() - 0.5) * 0.25; x += Math.cos(th) * px * 0.5; y += Math.sin(th) * px * 0.5; const i = ((Math.floor(x / px) % N) + N) % N, j = ((Math.floor(y / px) % N) + N) % N; grit[j * N + i] = Math.min(1, grit[j * N + i] + 0.3); }
  }
  // (packed, with its mipmaps, so a pane far off reads the average, not a speck that flickers)
  const levels = [];
  let w = N, A = new Uint8Array(N * N * 2);
  for (let q = 0; q < N * N; q++) { A[q * 2] = Math.round(Math.min(1, oil[q]) * 255); A[q * 2 + 1] = Math.round(Math.min(1, grit[q]) * 255); }
  levels.push({ data: A, width: N, height: N });
  while (w > 1) {
    const h2 = w >> 1, B = new Uint8Array(h2 * h2 * 2), P = levels[levels.length - 1].data;
    for (let j = 0; j < h2; j++) for (let i = 0; i < h2; i++) for (let c = 0; c < 2; c++) B[(j * h2 + i) * 2 + c] = (P[((2 * j) * w + 2 * i) * 2 + c] + P[((2 * j) * w + 2 * i + 1) * 2 + c] + P[((2 * j + 1) * w + 2 * i) * 2 + c] + P[((2 * j + 1) * w + 2 * i + 1) * 2 + c] + 2) >> 2;
    levels.push({ data: B, width: h2, height: h2 }); w = h2;
  }
  const t = new THREE.DataTexture(A, N, N, THREE.RGFormat, THREE.UnsignedByteType);
  t.mipmaps = levels; t.generateMipmaps = false; t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.anisotropy = 8; t.colorSpace = THREE.NoColorSpace; t.needsUpdate = true;
  const out = { texture: t, extent };
  SURFACES.set(key, out);
  return out;
}
const smoothstep01 = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// the surface's film and dust at pane coordinates uvN (metres): { oil, dust } (TSL)
function surfaceAt(surface, uvN) {
  const o = surface.offset ?? [0, 0], s = texture(surface.map.texture, uvN.div(surface.map.extent).add(vec2(o[0], o[1])));
  const k = surface.strength ?? 1;
  return { oil: s.r.mul(k), dust: s.g.mul(k) };
}

// Fracture faces as glass breaks (Quinn, Fractography of Ceramics and Glasses, NIST SP 960-16, 2016): rib marks (arrest and
// Wallner lines, the front's past places, bowed through the thickness, ahead on the tensile face) across a crack's face, and
// hackle (fine steps along the way the crack ran) toward the glass's two surfaces, where the front twists. As a relief on
// a piece's side faces, its slope chosen (0.1 for the ribs, 0.25 for hackle) and its scale (ribs 0.6 mm apart, hackle 0.12 mm)
// from photographs of broken float glass; faded out where a pixel spans more than it can show (no shimmer far off).
// -> the face's normal in the piece's own frame (TSL)
function fractureNormal(nL, pL, puv, origin, h, { rib = 0.0006, ribSlope = 0.1, hackle = 0.00012, hackleSlope = 0.25 } = {}) {
  const rel = puv.sub(origin), r = max(length(rel), 1e-5), rd = rel.div(r);
  const zz = pL.z.div(h / 2);
  const tL = normalize(vec3(nL.y.negate(), nL.x, 0).add(vec3(1e-6, 0, 0)));
  // (how much of the relief a pixel can show, taken first, outside the branch below: the relief's noise is worked out only
  // where some of it shows, close up, so the glass costs nothing more far off)
  return Fn(() => {
    const fadeR = float(1).sub(smoothstep(rib * 0.25, rib * 0.6, fwidth(r).add(fwidth(pL.z)))).toVar();
    const fadeH = float(1).sub(smoothstep(hackle * 0.3, hackle * 0.8, fwidth(pL.z))).toVar();
    const n = normalize(nL).toVar();
    If(fadeR.add(fadeH).greaterThan(0.001), () => {
      const drds = dot(tL.xy, rd);
      // rib marks: the front's places, bowed through the thickness
      const ph = r.add(zz.mul(zz).mul(h * 0.6)).div(rib).add(mx_noise_float(vec3(r.mul(260), zz.mul(1.5), 0.5)).mul(1.2));
      const c = cos(ph.mul(Math.PI * 2)).mul(ribSlope);
      // hackle: steps along the crack's way, crowded toward the faces
      const near = smoothstep(0.45, 0.95, abs(zz));
      const hz = sin(pL.z.div(hackle).add(mx_noise_float(vec3(r.mul(700), pL.z.mul(900), 2.0)).mul(5)).mul(1)).mul(hackleSlope).mul(near);
      const slopeS = c.mul(drds).mul(fadeR);
      const slopeZ = c.mul(zz.mul(2.4)).mul(fadeR).add(hz.mul(fadeH));
      n.assign(normalize(nL.sub(tL.mul(slopeS)).sub(vec3(0, 0, 1).mul(slopeZ))));
    });
    return n;
  })();
}

function glassLook(THREE, m, { thickness, tint, roughness, env, absorption }) {
  if (env) { m.envMap = env; m.envMapIntensity = 1; }
  m.transmission = 1; m.ior = 1.52; m.metalness = 0; m.roughness = roughness ?? 0.015;
  m.specularIntensity = 1; m.thickness = thickness;
  // the colour light keeps after a metre of glass (attenuationDistance 1 m): exp(-alpha)
  const T = (absorption ?? GLASS_LOOK_ABSORPTION).map(a => Math.exp(-a));
  m.attenuationColor = new THREE.Color(T[0], T[1], T[2]); m.attenuationDistance = 1;
  m.color = new THREE.Color(...(tint ?? [1, 1, 1]));
  m.side = THREE.FrontSide;
  return m;
}
// the light's path through a face at the angle it is seen at (Snell's law into n = 1.52): h / cos(refracted angle)
const slantPath = (h, nW) => { const ci = abs(dot(nW, normalize(cameraPosition.sub(positionWorld)))), st = sqrt(max(float(1).sub(ci.mul(ci)), 0)).div(1.52); return (h?.isNode ? h : float(h)).div(sqrt(float(1).sub(st.mul(st)))); };
// the surface's film and dust on the glass's look: the film a layer of its own on the smooth glass (three's clearcoat: a
// faint, broad reflection of a light where it lies, the view through the glass untouched), the dust scattering (a share
// of the light not transmitted but lit, as a grey speck)
// (both faint: an oily film on glass has nearly glass's own index (1.47 against 1.52), so it reflects little more than the
// glass does; what shows of a print is the light it scatters, a soft halo where the pane reflects a light. The film's
// layer at most 0.3, so where it reflects a dark room it dims what is seen through the pane by under 2 %: at full
// strength the prints dimmed it by 5 % and read as dirty round smudges across a pane that reflects the lab)
function surfaceLook(m, base, S, edge) {
  const onFace = edge ? float(1).sub(edge) : float(1);
  m.roughnessNode = base.add(S.dust.mul(0.3).mul(onFace));
  m.clearcoat = 1; m.clearcoatNode = clamp(S.oil.mul(0.45), 0, 0.3).mul(onFace); m.clearcoatRoughnessNode = float(0.3).add(S.oil.mul(0.3));
  m.transmissionNode = float(1).sub(S.dust.mul(0.2).mul(onFace));
}

export function glassPieceMaterial(THREE, { transforms, thickness, tint, roughness, time, env, absorption, surface, fracture, origin } = {}) {
  const m = glassLook(THREE, new THREE.MeshPhysicalNodeMaterial(), { thickness, tint, roughness, env, absorption });
  const P = placeNodes(transforms);
  m.positionNode = P.position;
  // an edge: the light's path runs along the piece's width (its tint the green of a float glass edge); fresh
  // fracture faces are mirror-smooth but for their ribs and hackle, so the edges glint, broken into fine lines
  const edge = attribute('edge', 'float'), path = attribute('path', 'float');
  if (fracture !== false) {
    const nL = varying(attribute('normal', 'vec3'), 'vGlassNL'), pL = varying(attribute('position', 'vec3'), 'vGlassPL'), puv = varying(attribute('puv', 'vec2'), 'vGlassUV');
    const O = origin?.isNode ? origin : vec2(...(origin ?? [0, 0]));
    const nF = fractureNormal(normalize(nL), pL, puv, O, thickness, fracture ?? {});
    const nW = normalize(qrotate(P.q, mix(normalize(nL), nF, varying(edge))));
    m.normalNode = normalize(cameraViewMatrix.mul(vec4(nW, 0)).xyz);
  } else m.normalNode = P.normalView;
  // (a face's own thickness from its vertices' path: a plain pane's is its thickness, a bottle's varies)
  m.thicknessNode = mix(slantPath(path, P.nW), path, edge);
  const base = mix(float(roughness ?? 0.015), float(0.03), edge);
  if (surface) surfaceLook(m, base, surfaceAt(surface, varying(attribute('puv', 'vec2'), 'vGlassUV')), edge);
  else m.roughnessNode = base;
  // a side face is only there once the crack has reached it: until then the pieces' faces meet in one unbroken pane
  if (time) {
    const tE = varying(attribute('tEdge', 'float'));
    m.maskNode = edge.lessThan(0.5).or(tE.lessThanEqual(time));
  }
  return m;
}

// the same glass for a plain mesh (the intact pane): its faces' path by the angle they are seen at, its edges (faces whose
// normal lies across `axis`, the pane's normal in the mesh's own frame) by edgePath (m); surface: { map, offset } with uv
// (a TSL vec2 of the pane's own coordinates, metres)
export function glassPaneMaterial(THREE, { thickness, tint, roughness, env, absorption, axis = 'x', edgePath = EDGE_PATH_MAX, surface, uv: uvN } = {}) {
  const m = glassLook(THREE, new THREE.MeshPhysicalNodeMaterial(), { thickness, tint, roughness, env, absorption });
  const nG = attribute('normal', 'vec3'), edge = float(1).sub(smoothstep(0.3, 0.7, abs(nG[axis])));
  m.thicknessNode = mix(slantPath(thickness, normalWorld), float(edgePath), edge);
  const base = mix(float(roughness ?? 0.015), float(0.03), edge);
  if (surface && uvN) surfaceLook(m, base, surfaceAt(surface, uvN), edge);
  else m.roughnessNode = base;
  return m;
}

// cracks: per crack segment a quad through the glass's thickness (struck face to back face), with the time the front
// reached each end; a fragment is drawn once the front has passed it
// How bright an environment's lights are: the luminance below which 99.5 % of its texels lie (an equirectangular HDR
// image's data, float or half float). envScale(env) = the studio's over env's, so the cracks' mirrors and glints keep the
// same strength under a photographed HDRI (e.g. a Poly Haven studio) as under studioEnvironment's softboxes.
export function envBrightness(THREE, env) {
  const img = env?.image, d = img?.data; if (!d || !img.width) return 0;
  const half = d instanceof Uint16Array, n = img.width * img.height, step = Math.max(1, Math.floor(n / 40000)), L = [];
  const ch = Math.round(d.length / n);
  for (let i = 0; i < n; i += step) { const v = k => (half ? THREE.DataUtils.fromHalfFloat(d[i * ch + k]) : d[i * ch + k]); L.push(0.2126 * v(0) + 0.7152 * v(1) + 0.0722 * v(2)); }
  L.sort((a, b) => a - b);
  return L[Math.floor(L.length * 0.995)] || 0;
}
let STUDIO_BRIGHT = 0;
export function envScale(THREE, env) {
  if (!env) return 1;
  STUDIO_BRIGHT ||= envBrightness(THREE, studioEnvironment(THREE, { width: 256 }));
  const b = envBrightness(THREE, env); return b > 0 ? STUDIO_BRIGHT / b : 1;
}

// A crack is a mirror-flat gap of air inside the glass: light meeting it at a slant is totally reflected (beyond 41 degrees
// from its normal, for n = 1.52), so it shows what it faces: dark against a lit background where it faces the dark room,
// a glint where it faces a light; a fresh crack's gap is so thin that much of the light still crosses it. With `env` (studioEnvironment) a crack shades as that
// mirror, blended over the scene, not added to it; without, it is drawn as a bright line (added).
function crackShade(env, nW, brightness, scale = 1) {
  const view = normalize(positionWorld.sub(cameraPosition));
  const r = reflect(view, nW), facing = abs(dot(nW, view));
  // (a page's prefiltered environment (PMREM, as three's PMREMGenerator makes it) read at its sharpest level; an
  // equirectangular image read directly)
  const sample = env.isPMREMTexture ? pmremTexture(env, r, float(0)) : texture(env, equirectUV(r));
  const k = 0.07 * brightness, uS = uniform(k * scale);
  const seen = sample.rgb.mul(uS);
  // (a fresh crack is nearly closed: where its gap is thinner than light's wavelength, most of the light crosses it
  // (frustrated total internal reflection), so it hides only part of what lies behind; more at a slant)
  const cover = float(0.22).add(float(1).sub(facing).mul(0.3));
  // (setEnvironment: another prefiltered environment for the same mirrors, as a page's reflection probe, once it has one)
  const setEnvironment = (e, s = 1) => { if (!env.isPMREMTexture || !e?.isPMREMTexture) return false; sample.value = e; uS.value = k * s; return true; };
  return { color: seen.add(vec3(0.03, 0.035, 0.035)), alpha: cover, setEnvironment };
}

export function crackFaces(THREE, lines, { frame, thickness, time, fade = 0.0004, brightness = 1, attach, env, scale = env ? envScale(THREE, env) : 1, origin, fracture } = {}) {
  // attach: { transforms, pieceOf(line, i) -> { pid, c: [u, v] } | null }: each crack segment rides on a piece (laminated
  // glass: the cracks stay, the sheet moves); its corners kept in that piece's own coordinates
  const h = thickness, P = [], TA = [], TR = [], N = [], K = [], PID = [], CP = [];
  let seed = 12345; const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
  const W = (u, v, z) => [frame.origin[0] + frame.U[0] * u + frame.V[0] * v + frame.N[0] * z, frame.origin[1] + frame.U[1] * u + frame.V[1] * v + frame.N[1] * z, frame.origin[2] + frame.U[2] * u + frame.V[2] * v + frame.N[2] * z];
  for (const l of lines) {
    const p = l.pts, rel = l.release ?? 1e9, bright = 0.45 + rnd() * 0.75;   // (each crack opens a little differently)
    for (let i = 1; i < p.length / 3; i++) {
      const u0 = p[i * 3 - 3], v0 = p[i * 3 - 2], t0 = p[i * 3 - 1], u1 = p[i * 3], v1 = p[i * 3 + 1], t1 = p[i * 3 + 2];
      // the cone's ring leans: its struck face at the cone's front radius, its back at the back radius
      const sF = l.cone ? [l.cone.front / l.cone.mid, l.cone.back / l.cone.mid] : [1, 1], c = l.cone?.c ?? [0, 0];
      const on = attach ? attach.pieceOf(l, i) : null;
      if (attach && !on) continue;
      const Wp = on ? (u, v, z) => [u - on.c[0], v - on.c[1], z] : W;
      const a = Wp(c[0] + (u0 - c[0]) * sF[0], c[1] + (v0 - c[1]) * sF[0], -h / 2), b = Wp(c[0] + (u1 - c[0]) * sF[0], c[1] + (v1 - c[1]) * sF[0], -h / 2);
      const cc = Wp(c[0] + (u1 - c[0]) * sF[1], c[1] + (v1 - c[1]) * sF[1], h / 2), d = Wp(c[0] + (u0 - c[0]) * sF[1], c[1] + (v0 - c[1]) * sF[1], h / 2);
      if (on) for (let q = 0; q < 6; q++) PID.push(on.pid);
      const du = u1 - u0, dv = v1 - v0, L = Math.hypot(du, dv) || 1, nn = on ? [-dv / L, du / L, 0] : [frame.U[0] * -dv / L + frame.V[0] * du / L, frame.U[1] * -dv / L + frame.V[1] * du / L, frame.U[2] * -dv / L + frame.V[2] * du / L];
      // (and each corner in the pane's own coordinates, for the face's relief: where on the pane, how deep in the glass)
      const uvA = [c[0] + (u0 - c[0]) * sF[0], c[1] + (v0 - c[1]) * sF[0]], uvB = [c[0] + (u1 - c[0]) * sF[0], c[1] + (v1 - c[1]) * sF[0]], uvC = [c[0] + (u1 - c[0]) * sF[1], c[1] + (v1 - c[1]) * sF[1]], uvD = [c[0] + (u0 - c[0]) * sF[1], c[1] + (v0 - c[1]) * sF[1]];
      for (const [q, t, uv, z] of [[a, t0, uvA, -h / 2], [b, t1, uvB, -h / 2], [cc, t1, uvC, h / 2], [a, t0, uvA, -h / 2], [cc, t1, uvC, h / 2], [d, t0, uvD, h / 2]]) { P.push(...q); TA.push(t); TR.push(rel); N.push(...nn); K.push(bright); CP.push(...uv, z); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(P), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(N), 3));
  g.setAttribute('tA', new THREE.BufferAttribute(new Float32Array(TA), 1));
  g.setAttribute('tR', new THREE.BufferAttribute(new Float32Array(TR), 1));
  g.setAttribute('kB', new THREE.BufferAttribute(new Float32Array(K), 1));
  if (attach) g.setAttribute('pid', new THREE.BufferAttribute(new Float32Array(PID), 1));
  g.setAttribute('cp', new THREE.BufferAttribute(new Float32Array(CP), 3));   // (u, v on the pane, and depth in the glass)
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: env ? THREE.NormalBlending : THREE.AdditiveBlending, side: THREE.DoubleSide });
  // (riding on a piece, the face's normal and the pane's axes turn with it)
  const ride = attach ? placeNodes(attach.transforms) : null, axis = (v, k) => (ride ? qrotate(ride.q, vec3(k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0)) : vec3(...v));
  if (ride) m.positionNode = ride.position;
  // (a crack lies in the same plane as the pieces' edges beside it: drawn a hair in front of them)
  m.polygonOffset = true; m.polygonOffsetFactor = -2; m.polygonOffsetUnits = -8;
  const kB = varying(attribute('kB', 'float'));
  const tA = varying(attribute('tA', 'float')), tR = varying(attribute('tR', 'float'));
  // a crack's faces are mirror-flat: bright where they turn toward the eye at a slant (light caught by total internal
  // reflection), never quite dark
  const nW = normalize(ride ? ride.nW : varying(attribute('normal', 'vec3')));
  const view = normalize(cameraPosition.sub(positionWorld));
  const facing = abs(dot(nW, view));
  const shine = float(0.28).add(pow(float(1).sub(facing), 3).mul(0.9)).add(smoothstep(0.9, 1.0, facing).mul(0.5));
  let sh = null;
  if (env) {
    // the mirror's face carries the fracture's relief, as the pieces' edges do (fractureNormal: rib marks round where the
    // break began, `origin` in the pane's coordinates, and hackle toward the faces), so the mirror breaks into fine lines
    // up close (and is flat far off, where a pixel spans its ribs)
    let nM = nW;
    if (fracture !== false) {
      const O = origin?.isNode ? origin : vec2(...(origin ?? [0, 0]));
      const U = axis(frame.U, 0), V = axis(frame.V, 1), cp = varying(attribute('cp', 'vec3'), 'vCrackP');
      const nF = fractureNormal(normalize(vec3(dot(nW, U), dot(nW, V), 0)), vec3(0, 0, cp.z), cp.xy, O, h, fracture ?? {});
      nM = normalize(U.mul(nF.x).add(V.mul(nF.y)).add(axis(frame.N, 2).mul(nF.z)));
    }
    sh = crackShade(env, nM, brightness, scale);
    // a running crack's tip, seen in the light through the glass, casts a small dark caustic from the stress gathered at
    // it (the shadow-optical method: Manogg 1964, Kalthoff 1987): the last few microseconds of crack behind the front
    // drawn darker and more solid, so the front is seen racing in slow motion (gone in microseconds at full speed)
    const tip = float(1).sub(smoothstep(0.0, 4e-6, time.sub(tA)));
    m.colorNode = Fn(() => { If(tA.greaterThan(time), () => { Discard(); }); return sh.color.mul(kB.mul(0.5).add(0.75)).mul(float(1).sub(tip.mul(0.85))); })();
    m.opacityNode = mix(sh.alpha, float(0.95), tip).mul(float(1).sub(smoothstep(tR, tR.add(fade), time)));
  } else m.colorNode = Fn(() => {
    If(tA.greaterThan(time), () => { Discard(); });
    const life = float(1).sub(smoothstep(tR, tR.add(fade), time));
    return vec3(0.82, 0.88, 0.95).mul(shine).mul(life).mul(kB).mul(brightness);
  })();
  const mesh = new THREE.Mesh(g, m);
  mesh.frustumCulled = false; mesh.renderOrder = 2;
  // mesh.setEnvironment(pmrem, scale): the mirrors reflect another prefiltered environment from now on (false if they
  // were made without one, or with an equirectangular image)
  mesh.setEnvironment = (e, s) => sh?.setEnvironment(e, s) ?? false;
  return mesh;
}

// Laminated glass's interlayer where its plies have cracked: the PVB bridges each crack, debonded from the glass for a
// little way either side, and as the pieces part it is drawn out and turns white (stress whitening: the polymer crazes and
// cavitates as it yields), the white spiderweb of a broken windscreen. Per crack segment a strip on the sheet from one
// piece to the one across the crack, its ends riding on each (so it stretches as they part), white by how far it is
// drawn out. The whitening's start and full (a gap of 0.3 and 1.2 times the strip's width at rest), the debonded length
// either side (0.6 mm) and the gap past which it is drawn as torn (15 mm: PVB's failure strain, 1.6, over a few
// millimetres of debonded sheet) are chosen, from photographs of broken laminated glass; the sheet's own tearing stays
// the solver's (glass-laminate).
// interlayerBridges(THREE, lines, pieces, { transforms, plies: [h0, h1], pvb (m, 0.76 mm), debond (m), color, bow (rad, 1:
//   how far the strip's normal turns across it either side, chosen) }) -> Mesh
//   lines: [{ pts: [u, v, t, ...], ply }]; pieces: [{ front, c, ply }] (front about c, the pane's coordinates)
export function interlayerBridges(THREE, lines, pieces, { transforms, plies = [0.003, 0.003], pvb = 0.00076, debond = 0.0006, from = 0.3, full = 1.2, tear = 0.015, color = [0.93, 0.94, 0.92], bow = 1.0 } = {}) {
  // which piece holds a point (u, v) of a ply: a grid of the pieces' boxes, then the polygon
  const cell = 0.02, grid = new Map(), key = (x, y) => Math.floor(x / cell) * 4096 + Math.floor(y / cell);
  pieces.forEach((pc, i) => { let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity; for (let k = 0; k < pc.front.length; k += 2) { const x = pc.front[k] + pc.c[0], y = pc.front[k + 1] + pc.c[1]; a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y); } for (let x = Math.floor(a / cell); x <= Math.floor(c / cell); x++) for (let y = Math.floor(b / cell); y <= Math.floor(d / cell); y++) { const k = x * 4096 + y; (grid.get(k) ?? grid.set(k, []).get(k)).push(i); } });
  const inside = (pc, x, y) => { const P = pc.front; let c = false; for (let i = 0, n = P.length / 2, j = n - 1; i < n; j = i++) { const xi = P[i * 2] + pc.c[0], yi = P[i * 2 + 1] + pc.c[1], xj = P[j * 2] + pc.c[0], yj = P[j * 2 + 1] + pc.c[1]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; };
  const at = (x, y, ply) => { for (const k of grid.get(key(x, y)) ?? []) { const pc = pieces[k]; if ((pc.ply ?? 0) === ply && inside(pc, x, y)) return k; } return -1; };
  // (the drawn-out sheet is not flat across the crack: it necks and bows between the two pieces, so across the strip its
  // normal turns from the one piece's side to the other's, by `bow` radians either side: a ridge, lit on the side that
  // faces the light, so a crack's whitening is bright or dim by the way it runs to the light, not one white line round
  // every piece)
  const POS = [], PID = [], PB = [], LB = [], NRM = [], sb = Math.sin(bow), cb = Math.cos(bow);
  for (const l of lines) {
    const p = l.pts, ply = l.ply ?? 0, z = ply === 0 ? plies[0] / 2 + pvb / 2 : -plies[1] / 2 - pvb / 2;
    for (let i = 1; i < p.length / 3; i++) {
      const u0 = p[i * 3 - 3], v0 = p[i * 3 - 2], u1 = p[i * 3], v1 = p[i * 3 + 1], du = u1 - u0, dv = v1 - v0, L = Math.hypot(du, dv);
      if (L < 1e-5) continue;
      const nx = -dv / L, ny = du / L, mx = (u0 + u1) / 2, my = (v0 + v1) / 2, e = Math.max(debond, 4e-4);
      const A = at(mx + nx * e, my + ny * e, ply), B = at(mx - nx * e, my - ny * e, ply);
      if (A < 0 || B < 0 || A === B) continue;
      const cA = pieces[A].c, cB = pieces[B].c;
      const vert = (u, v, s, own, other, cO, cT) => { POS.push(u + nx * debond * s - cO[0], v + ny * debond * s - cO[1], z); PID.push(own); PB.push(other); LB.push(u - nx * debond * s - cT[0], v - ny * debond * s - cT[1], z); NRM.push(nx * s * sb, ny * s * sb, cb); };
      // (each corner's partner is the corner across the crack: the strip's width between them)
      const a0 = [u0, v0, 1, A, B, cA, cB], a1 = [u1, v1, 1, A, B, cA, cB], b0 = [u0, v0, -1, B, A, cB, cA], b1 = [u1, v1, -1, B, A, cB, cA];
      for (const q of [a0, a1, b1, a0, b1, b0]) vert(...q);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(POS.length ? POS : [0, 0, 0, 0, 0, 0, 0, 0, 0]), 3));
  g.setAttribute('pid', new THREE.BufferAttribute(new Float32Array(PID.length ? PID : [0, 0, 0]), 1));
  g.setAttribute('pidB', new THREE.BufferAttribute(new Float32Array(PB.length ? PB : [0, 0, 0]), 1));
  g.setAttribute('locB', new THREE.BufferAttribute(new Float32Array(LB.length ? LB : [0, 0, 0, 0, 0, 0, 0, 0, 0]), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(NRM.length ? NRM : [0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
  const m = new THREE.MeshStandardNodeMaterial({ color: new THREE.Color(...color), roughness: 0.65, metalness: 0, transparent: true, depthWrite: false, side: THREE.DoubleSide });
  const P = placeNodes(transforms);
  m.positionNode = P.position;
  // the corner across the crack, where its own piece has it now: the strip's width, over its width at rest (2 debond)
  const idB = int(attribute('pidB', 'float')).mul(2), atB = k => ivec2(idB.add(k).mod(TW), idB.add(k).div(TW));
  const B0 = textureLoad(transforms.texture, atB(0)), B1 = textureLoad(transforms.texture, atB(1));
  const pB = qrotate(B1, attribute('locB', 'vec3')).add(B0.xyz);
  // (the gap the strip spans; as it opens the sheet comes away from the glass further either side, so it whitens rather
  // than tearing, until it cannot: past `tear` across, the sheet has torn there and the pieces part)
  const gap = varying(length(P.position.sub(pB)).sub(debond * 2), 'vPvbGap');
  m.opacityNode = smoothstep(from * debond * 2, full * debond * 2, gap).mul(float(1).sub(smoothstep(tear * 0.8, tear, gap))).mul(0.75);
  m.normalNode = P.normalView;
  // (drawn before the glass, so the glass shows it through itself, refracted, as the frame behind: drawn after, the front
  // ply's pieces hid it wherever they stand in front of it)
  const mesh = new THREE.Mesh(g, m); mesh.frustumCulled = false; mesh.renderOrder = -1; mesh.name = 'glass-interlayer';
  return mesh;
}

// The cut edge of a laminate's interlayer round the pane: a thin line between the plies' green edges, a little milky
// (PVB's edge, cut and slightly hazed). A static strip on the pane's four sides (the sheet is held there).
// interlayerEdge(THREE, { frame, width, height, pvb, color }) -> Mesh
export function interlayerEdge(THREE, { frame, width, height, pvb = 0.00076, color = [0.82, 0.84, 0.8] } = {}) {
  const F = frame, W = (u, v, z) => [0, 1, 2].map(k => F.origin[k] + F.U[k] * u + F.V[k] * v + F.N[k] * z), P = [], N = [];
  const sides = [[[-width / 2, -height / 2], [width / 2, -height / 2], [0, -1]], [[width / 2, -height / 2], [width / 2, height / 2], [1, 0]], [[width / 2, height / 2], [-width / 2, height / 2], [0, 1]], [[-width / 2, height / 2], [-width / 2, -height / 2], [-1, 0]]];
  for (const [a, b, n] of sides) {
    const o = 0.00005, q = [[a[0] + n[0] * o, a[1] + n[1] * o, -pvb / 2], [b[0] + n[0] * o, b[1] + n[1] * o, -pvb / 2], [b[0] + n[0] * o, b[1] + n[1] * o, pvb / 2], [a[0] + n[0] * o, a[1] + n[1] * o, pvb / 2]];
    const nw = [0, 1, 2].map(k => F.U[k] * n[0] + F.V[k] * n[1]);
    for (const k of [0, 1, 2, 0, 2, 3]) { P.push(...W(...q[k])); N.push(...nw); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(P), 3)); g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(N), 3));
  const m = new THREE.MeshStandardNodeMaterial({ color: new THREE.Color(...color), roughness: 0.55, metalness: 0, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(g, m); mesh.name = 'glass-interlayer-edge';
  return mesh;
}

export function crackLines(THREE, lines, { frame, thickness, time, fade = 0.0004, brightness = 1, env, scale = env ? envScale(THREE, env) : 1 } = {}) {
  const P = [], TA = [], TR = [], N = [];
  const W = (u, v, z) => [frame.origin[0] + frame.U[0] * u + frame.V[0] * v + frame.N[0] * z, frame.origin[1] + frame.U[1] * u + frame.V[1] * v + frame.N[1] * z, frame.origin[2] + frame.U[2] * u + frame.V[2] * v + frame.N[2] * z];
  for (const l of lines) {
    const p = l.pts, rel = l.release ?? 1e9;
    for (let i = 1; i < p.length / 3; i++) for (const z of [-thickness / 2 * 1.02, thickness / 2 * 1.02]) {
      P.push(...W(p[i * 3 - 3], p[i * 3 - 2], z), ...W(p[i * 3], p[i * 3 + 1], z)); TA.push(p[i * 3 - 1], p[i * 3 + 2]); TR.push(rel, rel);
      const du = p[i * 3] - p[i * 3 - 3], dv = p[i * 3 + 1] - p[i * 3 - 2], L = Math.hypot(du, dv) || 1;
      const nn = [0, 1, 2].map(k => frame.U[k] * -dv / L + frame.V[k] * du / L); N.push(...nn, ...nn);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(P), 3));
  g.setAttribute('tA', new THREE.BufferAttribute(new Float32Array(TA), 1));
  g.setAttribute('tR', new THREE.BufferAttribute(new Float32Array(TR), 1));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(N), 3));
  const m = new THREE.LineBasicNodeMaterial({ transparent: true, depthWrite: false, blending: env ? THREE.NormalBlending : THREE.AdditiveBlending });
  const tA = varying(attribute('tA', 'float')), tR = varying(attribute('tR', 'float'));
  let sh = null;
  if (env) {
    sh = crackShade(env, normalize(varying(attribute('normal', 'vec3'))), brightness * 2, scale);
    m.colorNode = Fn(() => { If(tA.greaterThan(time), () => { Discard(); }); return sh.color; })();
    m.opacityNode = float(0.8).mul(float(1).sub(smoothstep(tR, tR.add(fade), time)));
  } else m.colorNode = Fn(() => {
    If(tA.greaterThan(time), () => { Discard(); });
    return vec3(0.75, 0.8, 0.88).mul(float(1).sub(smoothstep(tR, tR.add(fade), time))).mul(brightness);
  })();
  const mesh = new THREE.LineSegments(g, m);
  mesh.frustumCulled = false; mesh.renderOrder = 3;
  mesh.setEnvironment = (e, s) => sh?.setEnvironment(e, s) ?? false;   // (as crackFaces')
  return mesh;
}

// dust: specks (tens of microns to a millimetre) thrown with the shards; each follows the exact path of a particle with
// linear drag (time constant tau) under gravity, so any time can be shown either way; they rest on the floor. Each is
// round (its edge smooth at any size); drop: true draws water drops instead, each a small lens (dark in its body, the
// light in its rim and one glint), as a high-speed camera sees spray
export function glassDust(THREE, { count = 4000, time, gravity = 9.81, floor = 0, tau = 0.08, lit = false, drop = false } = {}) {
  const p0 = new Float32Array(count * 3), v0 = new Float32Array(count * 3), born = new Float32Array(count).fill(1e9), size = new Float32Array(count);
  const A0 = new THREE.InstancedBufferAttribute(p0, 3), A1 = new THREE.InstancedBufferAttribute(v0, 3), A2 = new THREE.InstancedBufferAttribute(born, 1), A3 = new THREE.InstancedBufferAttribute(size, 1);
  // (static, as above: emit() marks them for upload when it writes specks)
  // (lit: blended over the scene, grey specks that glint, which read against a bright background as well as a dark one)
  const m = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: lit ? THREE.NormalBlending : THREE.AdditiveBlending });
  const P0 = instancedBufferAttribute(A0), V0 = instancedBufferAttribute(A1), B = instancedBufferAttribute(A2), S = instancedBufferAttribute(A3);
  const age = max(time.sub(B), 0), k = float(1).sub(exp(age.div(-tau)));
  const fall = vec3(0, float(-gravity).mul(age.mul(tau).sub(k.mul(tau * tau))), 0);
  const p = P0.add(V0.mul(k.mul(tau))).add(fall);
  m.positionNode = vec3(p.x, max(p.y, floor + 0.0005), p.z);
  m.scaleNode = S.mul(select(time.lessThan(B), float(0), float(1)));
  // a speck glints as it turns (its own phase), and dims as it settles
  const tw = sin(age.mul(180).add(hash(S.mul(91731)).mul(40))).mul(0.5).add(0.5);
  const q = uv().mul(2).sub(1), d = length(q), round = float(1).sub(smoothstep(float(1).sub(max(fwidth(d), 1e-4).mul(1.5)), float(1), d));
  // (a speck a few pixels across or less: its glint is all of it that shows, so it is drawn as the glint, the light it
  // sends being the light's own: a drop or a flake of glass the size of a pixel is a point of light when it catches one)
  const px = float(2).div(max(fwidth(d), 1e-4)), tiny = float(1).sub(smoothstep(2.5, 7, px));
  // (a flake of glass is clear: seen only when a facet turns the light to the eye, a brief flash as it tumbles, and all
  // but invisible between, not a grey speck (which, out of focus near the lens, read as smudges))
  const flash = pow(tw, 6);
  if (drop) {
    // (the rim bright where the drop bends the light behind it toward the eye, the body dark, a glint up and to one side)
    const rim = smoothstep(0.55, 0.95, d), glint = float(1).sub(smoothstep(0.0, 0.22, length(q.sub(vec2(-0.32, 0.34)))));
    const big = vec4(vec3(0.78, 0.84, 0.9).mul(rim.mul(0.7).add(glint.mul(1.4)).add(0.06)), round.mul(rim.mul(0.55).add(glint).add(0.35)).min(1));
    // (a drop always holds the light's glint somewhere on it, but a drop a pixel across sends the pixel little of it: a
    // tenth of a white card's light, steady (chosen, of the order a sphere's reflection averaged over it gives); brighter
    // as it flashes in flight, the light's own as it turns to the eye; a drop come to rest on the floor does not turn)
    const aloft = smoothstep(floor + 0.0006, floor + 0.004, p.y);
    const small = vec4(vec3(0.9, 0.94, 1.0).mul(flash.mul(aloft).mul(1.4).add(0.12)), round);
    m.colorNode = mix(big, small, tiny);
  } else m.colorNode = lit ? vec4(vec3(0.9, 0.94, 1.0).mul(1.8), round.mul(flash.mul(0.92).add(0.03))) : vec4(vec3(0.85, 0.9, 1.0).mul(tw.mul(0.8).add(0.35)).mul(float(1).sub(smoothstep(0.6, 2.5, age)).mul(0.8).add(0.2)).mul(round), 1);
  const mesh = new THREE.Sprite(m);
  mesh.count = count; mesh.frustumCulled = false; mesh.renderOrder = 4;
  let n = 0;
  return {
    mesh,
    emit(list) {
      for (const d of list) {
        const i = n++ % count;
        p0.set(d.p, i * 3); v0.set(d.v, i * 3); born[i] = d.t; size[i] = d.size ?? 0.0008;
      }
      for (const a of [A0, A1, A2, A3]) a.needsUpdate = true;
    },
    clear() { born.fill(1e9); A2.needsUpdate = true; n = 0; },
  };
}
