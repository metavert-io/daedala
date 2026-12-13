// Impostors for a page (three.js WebGPU; browser-safe: import from 'daedala/nodes/impostor'): an object drawn once from many
// directions into atlases, then drawn far off as one camera-facing quad that shows it as the views nearest the camera's
// would, lit by the scene's lights through the normals it was baked with.
//
// The views (Ryan Brucks' octahedral impostors): a direction maps to a point of the square [-1, 1]^2 and the N x N frames
// sit at the centres of its cells.
//   hemi (things standing on the ground, never seen from below): the upper hemisphere fills the square,
//     p = d.xz / (|d.x| + |d.y| + |d.z|),  uv = (p.x + p.z, p.x - p.z)
//   sphere (hemi: false; things seen from every side): the whole octahedron folded into the square,
//     uv = d.xz / (|d.x| + |d.y| + |d.z|), the lower half folded out over the corners.
// Each frame is an orthographic view of the object's bounding sphere (centre, radius) from its direction; its image
// right and up are frameBasis(d) (right = up x d, the camera's up the world's up). Three atlases, every frame in each:
//   color:  albedo (linear values; the texture is sRGB so dark foliage keeps its precision) and coverage in alpha
//   normal: the surface normal in the object's frame (0..1), coverage in alpha
//   extra:  r depth toward the viewer (0..1 over the sphere: 0.5 its centre plane), g roughness, b translucency (how much
//           light the surface lets through: 1 for leaves and needles), coverage in alpha
// All three are cleared to zero, so dividing by alpha after filtering undoes the fade at the edges. Frame (a, b) of slot s
// is column a and row b of the slot's square, rows counted from the top of the texture.
//
// Drawing: a quad faces the camera from the object's centre (pulled toward the camera by the radius so the ground under
// it does not cut it), sized to the sphere's outline. Each fragment's line of sight is cut with each of the four nearest
// frames' planes (where the frame shows that line of sight) and moved along it by the depth the frame stored there (depth
// parallax: the views agree on where things are, so blending them does not double the image and silhouettes hold as the
// view turns), then the frames are blended. The normal is turned into the world and lit by the scene's lights as a
// standard material; roughness comes from the bake; foliage can add light through the leaves from the sun.
//
// API
//   octEncode / octDecode (hemi), sphereEncode / sphereDecode, frameDir(a, b, N, hemi), frameBasis(d)     the mapping
//   frameBlend(d, N, hemi) -> [[a, b, w] x 4]; frameUV(d, p, rd, depthAt?, steps?) -> { uv, hit }           the drawing's math
//   captureMaterials({ colorNode, opacityNode, alphaTest, side, roughnessNode, translucency }) -> { material, albedo, normal }
//   bakeImpostors(renderer, items, { frames, size, columns, hemi, precision }) -> atlas
//     items: [{ object, center: [x, y, z], radius, extent?, translucency? }]; extent [across, up] (m): the frame's half width
//     and height, the radius both ways by default; tall things (trees, towers) need only their horizontal reach across (a
//     frame's right is always level), so give extent [reach, radius] and frames `height` texels tall for `size` wide;
//     meshes draw with mesh.userData.impostor.material
//     (from captureMaterials) if they have one, else with their own material (its colour, cut-out, normal map, roughness)
//   impostorNodes({ atlas, center, radius, slot, turn, rotation, parallax, blend, depth }) -> TSL nodes for your own material
//     (rotation: a quaternion node, object to world, for things that lie at any angle; with a whole-sphere bake, hemi: false)
//   impostorMaterial({ atlas, ... }) -> a MeshStandardNodeMaterial for a quad mesh (position, colour, normal, roughness, mask)
//   createImpostors(atlas, { capacity, rotate, ... }) -> { mesh, set(k, ...), rotate(k, q), count, commit() }: every instance in
//     one draw (rotate: true gives each instance a full rotation, a quaternion, instead of a turn about y)
//   handoff(distance, { at, band }) (JS) and ditherKeep(fade, invert) (TSL): the dithered hand-off to the mesh
//   atlasFromBake(result) -> atlas: the impostor op's bake as textures (Node and pages)
//   loadImpostorAtlas(url) -> atlas: the files the impostor op writes (pages)
import * as THREE from 'three/webgpu';
import { Fn, float, int, vec2, vec3, vec4, uniform, uniformArray, texture, attribute, positionGeometry, positionView, cameraPosition, cameraWorldMatrix, cameraViewMatrix, cameraProjectionMatrix, cameraNear, cameraFar, normalize, cross, abs, max, min, floor, fract, clamp, mix, sin, cos, select, varying, normalWorld, dot, mrt, diffuseColor, roughness as roughnessProperty, screenCoordinate, sqrt, transformNormalToView, viewZToPerspectiveDepth, viewZToLogarithmicDepth, viewZToOrthographicDepth, viewZToReversedPerspectiveDepth, step, If, Discard, pow, sign, Loop, Break } from 'three/tsl';

// ------------------------------------------------------------------ the mapping (JS)
export function octEncode([x, y, z]) {
  const s = Math.abs(x) + Math.max(0, y) + Math.abs(z) || 1, px = x / s, pz = z / s;
  return [px + pz, px - pz];
}
export function octDecode(u, v) {
  const px = (u + v) / 2, pz = (u - v) / 2, y = Math.max(0, 1 - Math.abs(px) - Math.abs(pz)), l = Math.hypot(px, y, pz) || 1;
  return [px / l, y / l, pz / l];
}
const sgn = v => (v < 0 ? -1 : 1);
export function sphereEncode([x, y, z]) {
  const s = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1; let px = x / s, pz = z / s;
  if (y < 0) [px, pz] = [(1 - Math.abs(pz)) * sgn(px), (1 - Math.abs(px)) * sgn(pz)];
  return [px, pz];
}
export function sphereDecode(u, v) {
  let px = u, pz = v; const y = 1 - Math.abs(u) - Math.abs(v);
  if (y < 0) [px, pz] = [(1 - Math.abs(v)) * sgn(u), (1 - Math.abs(u)) * sgn(v)];
  const l = Math.hypot(px, y, pz) || 1;
  return [px / l, y / l, pz / l];
}
export const frameDir = (a, b, N, hemi = true) => (hemi ? octDecode : sphereDecode)(-1 + (2 * a + 1) / N, -1 + (2 * b + 1) / N);
// a frame's image axes: right = up x d (normalised; +x where d is vertical), up = d x right
export function frameBasis([dx, dy, dz]) {
  let rx = dz, rz = -dx; const l = Math.hypot(rx, rz);
  if (l < 1e-4) { rx = 1; rz = 0; } else { rx /= l; rz /= l; }
  const right = [rx, 0, rz], up = [dy * rz, dz * rx - dx * rz, -dy * rx];
  return { right, up };
}
// the four frames nearest a direction (in the object's frame) and their bilinear weights
export function frameBlend(d, N, hemi = true) {
  const [u, v] = hemi ? octEncode([d[0], Math.max(0, d[1]), d[2]]) : sphereEncode(d);
  const gx = (u * 0.5 + 0.5) * N - 0.5, gy = (v * 0.5 + 0.5) * N - 0.5;
  const ax = Math.min(N - 1, Math.max(0, Math.floor(gx))), ay = Math.min(N - 1, Math.max(0, Math.floor(gy)));
  const fx = Math.min(1, Math.max(0, gx - ax)), fy = Math.min(1, Math.max(0, gy - ay)), bx = Math.min(ax + 1, N - 1), by = Math.min(ay + 1, N - 1);
  return [[ax, ay, (1 - fx) * (1 - fy)], [bx, ay, fx * (1 - fy)], [ax, by, (1 - fx) * fy], [bx, by, fx * fy]];
}
// where frame d shows the line of sight through p along rd (both in the object's frame, in units of the radius, p relative
// to the centre): uv in the frame (0..1, v up) and the point hit. depthAt(uv) -> height toward the viewer (units of the
// radius) moves the point along the line of sight by the frame's depth, `steps` times.
export function frameUV(d, p, rd, depthAt = null, steps = 1) {
  const { right, up } = frameBasis(d), dd = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const den = dd(rd, d), t = -dd(p, d) / den, X = [p[0] + rd[0] * t, p[1] + rd[1] * t, p[2] + rd[2] * t];
  const proj = Y => [dd(Y, right) * 0.5 + 0.5, dd(Y, up) * 0.5 + 0.5];
  let uv = proj(X), hit = X;
  if (depthAt) for (let k = 0; k < steps; k++) { const h = depthAt(uv), s = -den; hit = [X[0] - rd[0] * h / s, X[1] - rd[1] * h / s, X[2] - rd[2] * h / s]; uv = proj(hit); }
  return { uv, hit };
}

// ------------------------------------------------------------------ the hand-off
// fade 0: the mesh alone, 1: the impostor alone; between, each pixel is drawn by exactly one of them (ditherKeep)
export function handoff(distance, { at, band = 0 }) {
  if (!(band > 0)) return distance >= at ? 1 : 0;
  return Math.min(1, Math.max(0, (distance - (at - band / 2)) / band));
}
// TSL: keep this fragment? The mesh's material keeps where the screen's dither threshold is at or above the fade, the
// impostor's (invert) where it is below: complementary, so nothing is drawn twice and nothing is missing.
// (interleaved gradient noise: an even, fine pattern fixed to the screen)
export const ditherThreshold = () => fract(float(52.9829189).mul(fract(dot(floor(screenCoordinate.xy), vec2(0.06711056, 0.00583715)))));
export const ditherKeep = (fade, invert = false) => (invert ? ditherThreshold().lessThan(fade) : ditherThreshold().greaterThanEqual(fade));

// ------------------------------------------------------------------ the bake
const BAKE = { R: uniform(1), trans: uniform(0), rough: uniform(1) };
// what the bake writes into the three atlases, for every material (each material's own colour, normal and roughness)
const bakeMRT = () => mrt({
  color: vec4(diffuseColor.rgb, 1),
  normal: vec4(normalWorld.mul(0.5).add(0.5), 1),
  // (the camera stands 2R from the centre: view z -3R .. -R over the sphere)
  extra: vec4(clamp(positionView.z.div(BAKE.R.mul(2)).add(1.5), 0, 1), clamp(roughnessProperty, 0, 1), BAKE.trans, 1),
});
// materials without a roughness of their own (basic, lambert) write the mesh's (userData.roughness, else 1)
const flatMRT = () => mrt({ extra: vec4(clamp(positionView.z.div(BAKE.R.mul(2)).add(1.5), 0, 1), BAKE.rough, BAKE.trans, 1) });

// For a material whose roughness or translucency varies over it (attributes, textures): set material.mrtNode to this while
// baking, and the bake writes them (nodes or numbers) instead of the material's roughness and the mesh's translucency.
export const bakeExtra = ({ roughness = null, translucency = null } = {}) => mrt({ extra: vec4(clamp(positionView.z.div(BAKE.R.mul(2)).add(1.5), 0, 1), roughness === null ? clamp(roughnessProperty, 0, 1) : float(roughness), translucency === null ? BAKE.trans : float(translucency), 1) });

export function captureMaterials({ colorNode, opacityNode = null, alphaTest = 0.5, side = THREE.FrontSide, roughnessNode = null, roughness = 0.85, translucency = null } = {}) {
  const material = new THREE.MeshStandardNodeMaterial({ side, metalness: 0, roughness, alphaTest: opacityNode ? alphaTest : 0 });
  material.colorNode = colorNode; if (opacityNode) material.opacityNode = opacityNode; if (roughnessNode) material.roughnessNode = roughnessNode;
  if (translucency !== null) material.userData.translucency = translucency;
  // (the older pair: unlit albedo and world normal, for pages that render the views themselves)
  const albedo = new THREE.MeshBasicNodeMaterial({ side, alphaTest: opacityNode ? alphaTest : 0 });
  albedo.colorNode = colorNode; if (opacityNode) albedo.opacityNode = opacityNode;
  const normal = new THREE.MeshBasicNodeMaterial({ side, alphaTest: opacityNode ? alphaTest : 0 });
  normal.colorNode = vec4(normalWorld.mul(0.5).add(0.5), 1); if (opacityNode) normal.opacityNode = opacityNode;
  for (const m of [albedo, normal]) { m.toneMapped = false; m.fog = false; }
  return { material, albedo, normal };
}

// how much light a mesh lets through, unless told: leaves and needles (cut out and drawn from both sides) 1, else 0
function translucencyOf(mesh, mat, item) {
  const t = mesh.userData.translucency ?? mat.userData?.translucency ?? item.translucency;
  if (typeof t === 'number') return t;
  const cut = mat.alphaTest > 0 || mat.maskNode || mat.opacityNode || mat.alphaToCoverage;
  return mat.side === THREE.DoubleSide && cut ? 1 : 0;
}

export function bakeImpostors(renderer, items, { frames: N = 8, size: F = 128, height: Fh = F, columns = 4, hemi = true, precision = 'byte' } = {}) {
  if (!items.length) throw new Error('bakeImpostors: no items');
  const cols = Math.min(columns, items.length), rows = Math.ceil(items.length / cols), W = cols * N * F, H = rows * N * Fh;
  const half = precision === 'half';
  const rt = new THREE.RenderTarget(W, H, { count: 3, depthBuffer: true, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, type: half ? THREE.HalfFloatType : THREE.UnsignedByteType });
  ['color', 'normal', 'extra'].forEach((n, i) => { const t = rt.textures[i]; t.name = n; t.colorSpace = i === 0 && !half ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.mipmapsAutoUpdate = false; t.anisotropy = 4; });
  const scene = new THREE.Scene(), cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 10), Mb = new THREE.Matrix4();
  const prev = { target: renderer.getRenderTarget(), autoClear: renderer.autoClear, clear: renderer.getClearColor(new THREE.Color()), alpha: renderer.getClearAlpha(), tone: renderer.toneMapping, mrt: renderer.getMRT() };
  renderer.setClearColor(0x000000, 0); renderer.toneMapping = THREE.NoToneMapping; renderer.setMRT(bakeMRT());
  renderer.setRenderTarget(rt); renderer.autoClear = false; renderer.clear(true, true, true);
  const flat = flatMRT();
  items.forEach((it, s) => {
    const o = it.object, parent = o.parent, swap = [], groups = new Map();
    o.updateMatrixWorld(true);
    o.traverse(m => {
      if (!m.isMesh || !m.visible) return;
      const cap = m.userData.impostor?.material;
      if (cap) swap.push([m, 'material', m.material]), (m.material = cap);
      const mat = m.material;
      if (!mat.isMeshStandardMaterial && mat.isNodeMaterial && !mat.mrtNode) swap.push([mat, 'mrtNode', mat.mrtNode]), (mat.mrtNode = flat);
      const key = `${translucencyOf(m, mat, it)}|${m.userData.roughness ?? 1}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(m);
    });
    const meshes = [...groups.values()].flat();
    scene.add(o);
    const [cx, cy, cz] = it.center, R = it.radius, [ex, ey] = it.extent ?? [R, R], sx = (s % cols) * N * F, sy = Math.floor(s / cols) * N * Fh;
    Object.assign(cam, { left: -ex, right: ex, top: ey, bottom: -ey, near: R * 0.5, far: R * 3.5 }); cam.updateProjectionMatrix();
    BAKE.R.value = R;
    for (let b = 0; b < N; b++) for (let a = 0; a < N; a++) {
      const d = frameDir(a, b, N, hemi), { right, up } = frameBasis(d);
      cam.position.set(cx + d[0] * R * 2, cy + d[1] * R * 2, cz + d[2] * R * 2);
      Mb.makeBasis(new THREE.Vector3(...right), new THREE.Vector3(...up), new THREE.Vector3(...d)); cam.quaternion.setFromRotationMatrix(Mb); cam.updateMatrixWorld(true);
      // frame (a, b): column a, row b of the slot, rows from the top of the texture (WebGPU's viewport y runs down)
      rt.viewport.set(sx + a * F, sy + b * Fh, F, Fh); rt.scissor.copy(rt.viewport); rt.scissorTest = true;
      for (const [key, ms] of groups) {
        const [tr, ro] = key.split('|').map(Number);
        BAKE.trans.value = tr; BAKE.rough.value = ro;
        for (const m of meshes) m.visible = ms.includes(m);
        renderer.render(scene, cam);
      }
      for (const m of meshes) m.visible = true;
    }
    scene.remove(o); if (parent) parent.add(o);
    for (const [obj, key, v] of swap) obj[key] = v;
  });
  rt.scissorTest = false; rt.viewport.set(0, 0, W, H); rt.scissor.set(0, 0, W, H);
  // mip-maps once, at the end (three would make them again after every view)
  for (const t of rt.textures) renderer.backend.generateMipmaps?.(t);
  renderer.setRenderTarget(prev.target); renderer.autoClear = prev.autoClear; renderer.setClearColor(prev.clear, prev.alpha); renderer.toneMapping = prev.tone; renderer.setMRT(prev.mrt);
  return { color: rt.textures[0], normal: rt.textures[1], extra: rt.textures[2], N, F, Fh, cols, rows, W, H, hemi, slots: items.map((it, s) => ({ col: s % cols, row: Math.floor(s / cols), center: it.center, radius: it.radius, extent: it.extent ?? [it.radius, it.radius] })), targets: [rt] };
}

// ------------------------------------------------------------------ drawing (TSL)
// the frame's image axes (as frameBasis)
const basis = w => { const r0 = vec3(w.z, 0, w.x.negate()), rl = r0.length(); const right = select(rl.lessThan(1e-4), vec3(1, 0, 0), r0.div(max(rl, 1e-6))); return { right, up: cross(w, right) }; };
// rotations about y: the object stands turned by `turn`
const toLocal = (v, c, s) => vec3(v.x.mul(c).sub(v.z.mul(s)), v.y, v.x.mul(s).add(v.z.mul(c)));
const toWorld = (v, c, s) => vec3(v.x.mul(c).add(v.z.mul(s)), v.y, v.z.mul(c).sub(v.x.mul(s)));
// a vector turned by a unit quaternion q (x, y, z, w), and back by its conjugate: v + 2 q.xyz x (q.xyz x v + q.w v)
export const quatRotate = (q, v) => { const u = q.xyz, t = cross(u, v).add(v.mul(q.w)); return v.add(cross(u, t).mul(2)); };
export const quatRotateBack = (q, v) => quatRotate(vec4(q.xyz.negate(), q.w), v);
// JS twins (q as [x, y, z, w])
export function quatApply([x, y, z, w], v) { const t = [y * v[2] - z * v[1] + w * v[0], z * v[0] - x * v[2] + w * v[1], x * v[1] - y * v[0] + w * v[2]]; return [v[0] + 2 * (y * t[2] - z * t[1]), v[1] + 2 * (z * t[0] - x * t[2]), v[2] + 2 * (x * t[1] - y * t[0])]; }
// TSL decode of a frame's direction from its square coordinates
const decodeNode = (u, v, hemi) => {
  if (hemi) { const px = u.add(v).mul(0.5), pz = u.sub(v).mul(0.5), y = max(float(1).sub(abs(px)).sub(abs(pz)), 0); return normalize(vec3(px, y, pz)); }
  const y = float(1).sub(abs(u)).sub(abs(v)), sx = select(u.lessThan(0), float(-1), float(1)), sz = select(v.lessThan(0), float(-1), float(1));
  const fx = select(y.lessThan(0), float(1).sub(abs(v)).mul(sx), u), fz = select(y.lessThan(0), float(1).sub(abs(u)).mul(sz), v);
  return normalize(vec3(fx, y, fz));
};
// a perspective camera's projection has w row (0, 0, -1, 0); an orthographic one's (0, 0, 0, 1)
const isOrtho = () => cameraProjectionMatrix.element(3).w.greaterThan(0.5);
// the direction toward the camera from a world point: for an orthographic camera (a directional light's shadow) its axis
const toCameraFrom = p => select(isOrtho(), normalize(cameraWorldMatrix.element(2).xyz), normalize(cameraPosition.sub(p)));

/**
 * TSL for a unit quad (geometry corners at +-0.5 in x and y) drawn as the impostor of atlas slot `slot`, standing at `center`
 * (world) with bounding radius `radius` (world metres; the bake's sphere scaled), turned by `turn` about y, or by `rotation`
 * (a quaternion node, x y z w, the object's frame to the world's) for things that lie at any angle: corals tilted to the
 * rock, a fallen log, debris. A rotated thing is seen from below its own horizon, so bake it whole-sphere (hemi: false).
 *  parallax: how each fragment finds what it shows.
 *    0      the quad's own point in every frame (the cheapest; frames disagree off the centre plane, so blending ghosts)
 *    'plane' where each frame's plane meets the fragment's line of sight (right on the centre plane, ghosts off it)
 *    K (> 0) a march of K steps along the line of sight through the nearest frame's depth to the surface (default 8 when
 *           the atlas has depth): every frame is then read where it shows that point, and frames that see something else
 *           in front of it there are left out, so the views agree and thin parts (twigs, poles) do not double
 *  blend: 4 (the four nearest frames, weighted) or 1 (the nearest, for the farthest rings).
 *  thickness: how deep (units of the radius) a surface seen in a frame is taken to be for the march (0.6 by default, at
 *    least two steps): deeper and silhouettes spread toward where the frame saw more of a thing, shallower and lines of
 *    sight may pass through.
 *  depth: true writes the depth of the surface found (not the quad's), so impostors meet the ground and each other where
 *    the object would; it costs the early depth test.
 * Returns { position, albedo, alpha, normal (world), roughness, translucency, viewDir, depth (a depthNode or null), hit }.
 */
export function impostorNodes({ atlas, center, radius, slot, turn = 0, rotation = null, extent = null, parallax = null, blend = 4, depth = false, thickness = null }) {
  const N = atlas.N, cols = atlas.cols, rows = atlas.rows, hemi = atlas.hemi !== false, hasExtra = !!atlas.extra;
  const mode = parallax === 'plane' ? 'plane' : (parallax === null ? (hasExtra ? 8 : 0) : (hasExtra ? +parallax : 0)) > 0 ? 'march' : (parallax === 'plane' ? 'plane' : 'quad');
  const K = mode === 'march' ? Math.max(2, parallax === null ? 8 : +parallax) : 0;
  const thick = float(Math.max(thickness ?? 0.6, K ? 2.2 * 2 / (K - 1) : 0));
  center = vec3(center); radius = float(radius); turn = float(turn);
  const rot = rotation === null ? null : vec4(rotation);
  // the frame's half width and height (m): the sphere's radius both ways, or less across (tall things: trees, towers)
  const ext = extent === null ? vec2(radius, radius) : Array.isArray(extent) ? vec2(...extent) : vec2(extent);
  // ---- vertex: the quad facing the camera, as wide as the sphere's outline seen from there
  const toCam = cameraPosition.sub(center), dist = max(toCam.length(), 1e-3);
  const w = select(isOrtho(), normalize(cameraWorldMatrix.element(2).xyz), toCam.div(dist));
  const { right, up } = basis(w);
  const pull = select(isOrtho(), radius, min(radius, dist.mul(0.5))), k = select(isOrtho(), float(1), dist.sub(pull).div(dist));
  const outline = select(isOrtho(), float(1), dist.div(sqrt(max(dist.mul(dist).sub(radius.mul(radius)), dist.mul(dist).mul(0.0625)))));
  const q = positionGeometry.xy;
  // (across, anything within the extent may stand up to a radius nearer the camera than the centre, and spread wider)
  const side = select(isOrtho(), float(1), dist.div(max(dist.sub(radius), dist.mul(0.25))));
  const grow = vec2(side, outline).mul(1.02);
  const position = center.add(w.mul(pull)).add(right.mul(q.x.mul(ext.x).mul(grow.x)).add(up.mul(q.y.mul(ext.y).mul(grow.y))).mul(float(2).mul(k)));
  // the view in the object's frame, as continuous frame coordinates (the same for every vertex of the quad)
  const c = cos(turn), s = sin(turn), wl = rot ? quatRotateBack(rot, w) : toLocal(w, c, s);
  let gu, gv;
  if (hemi) { const den = abs(wl.x).add(max(wl.y, 0)).add(abs(wl.z)).max(1e-6), px = wl.x.div(den), pz = wl.z.div(den); gu = px.add(pz); gv = px.sub(pz); }
  else {
    const den = abs(wl.x).add(abs(wl.y)).add(abs(wl.z)).max(1e-6), px = wl.x.div(den), pz = wl.z.div(den);
    const sx = select(px.lessThan(0), float(-1), float(1)), sz = select(pz.lessThan(0), float(-1), float(1)), low = wl.y.lessThan(0);
    gu = select(low, float(1).sub(abs(pz)).mul(sx), px); gv = select(low, float(1).sub(abs(px)).mul(sz), pz);
  }
  const g = vec2(gu, gv).mul(0.5).add(0.5).mul(N).sub(0.5);
  // (the quad is a little larger than the frame, to hold the sphere's outline: its own point in the frame's terms)
  const vG = varying(g, 'vImpG'), vQ = varying(q.mul(grow).add(0.5), 'vImpQ'), vSlot = varying(float(slot), 'vImpSlot');
  const vC = varying(vec4(center, radius), 'vImpC'), vT = varying(vec2(c, s), 'vImpT'), vP = varying(position, 'vImpP'), vE = varying(vec2(radius).div(ext), 'vImpE');
  const vR = rot ? varying(rot, 'vImpR') : null;
  // (into the object's frame and back: its turn about y, or its rotation)
  const inLocal = v => (vR ? quatRotateBack(vR, v) : toLocal(v, vT.x, vT.y)), inWorld = v => (vR ? quatRotate(vR, v) : toWorld(v, vT.x, vT.y));
  const sc = vSlot.mod(cols), sr = floor(vSlot.div(cols));
  const cellUV = (a, b, st) => vec2(sc.mul(N).add(a).add(st.x).div(cols * N), sr.mul(N).add(b).add(float(1).sub(st.y)).div(rows * N));
  const inFrame = st => step(0.0, st.x).mul(step(st.x, 1.0)).mul(step(0.0, st.y)).mul(step(st.y, 1.0));
  const edge = vec2(0.5 / atlas.F, 0.5 / (atlas.Fh ?? atlas.F)), clampSt = st => clamp(st, edge, vec2(1).sub(edge));
  // ---- fragment. (plain nodes, not an Fn, except the march: the results are made variables, so each texture is read once)
  const g0 = clamp(floor(vG), 0, N - 1).toVar('impG0'), f = clamp(vG.sub(g0), 0, 1).toVar('impF'), g1 = min(g0.add(1), N - 1).toVar('impG1');
  const C = vC.xyz, Rr = vC.w;
  // the line of sight in the object's frame, in units of the radius, from the quad's point
  const rdW = toCameraFrom(vP).negate(), p = inLocal(vP.sub(C)).div(Rr).toVar('impP'), rd = inLocal(rdW).toVar('impRd');
  const frameOf = (a, b) => {
    const d = decodeNode(a.add(0.5).mul(2 / N).sub(1), b.add(0.5).mul(2 / N).sub(1), hemi), B = basis(d);
    const sDen = max(dot(rd, d).negate(), 0.05);   // how squarely the line of sight meets the frame (>0)
    return { d, B, sDen, proj: Y => vec2(dot(Y, B.right), dot(Y, B.up)).mul(vE).mul(0.5).add(0.5), plane: p.add(rd.mul(dot(p, d).div(sDen))) };
  };
  const fx = float(1).sub(f.x), fy = float(1).sub(f.y);
  const nearA = select(f.x.greaterThan(0.5), g1.x, g0.x).toVar('impNA'), nearB = select(f.y.greaterThan(0.5), g1.y, g0.y).toVar('impNB');
  const list = blend === 1 ? [[nearA, nearB, float(1), true]] : [[g0.x, g0.y, fx.mul(fy)], [g1.x, g0.y, f.x.mul(fy)], [g0.x, g1.y, fx.mul(f.y)], [g1.x, g1.y, f.x.mul(f.y)]].map(([a, b, wt]) => [a, b, wt, a.equal(nearA).and(b.equal(nearB))]);
  // (texture gradients from the smooth plane projection of the nearest frame: a jump in what is shown is not a reason to
  // read a blurrier level)
  const near = frameOf(nearA, nearB), uvPlane = cellUV(nearA, nearB, near.proj(near.plane)).toVar('impUVn');
  const gx = uvPlane.dFdx().toVar('impGx'), gy = uvPlane.dFdy().toVar('impGy');
  const tx = vec2(atlas.W, atlas.H), lod = clamp(max(gx.mul(tx).length(), gy.mul(tx).length()).max(1e-6).log2(), 0, 12).toVar('impLod');
  const read = (tex, uv) => texture(tex, uv).grad(gx, gy);
  let found = float(1), Y = null;
  if (mode === 'march') {
    // along the line of sight from the front of the sphere (height +1 toward the nearest frame's viewer) to its back, the
    // first step that is behind the frame's surface; then between it and the step before, where the two cross
    const hit = Fn(() => {
      const hitH = float(-9).toVar(), prevH = float(1.5).toVar(), prevD = float(-9).toVar();
      Loop(K, ({ i }) => {
        const h = float(1).sub(float(i).mul(2 / (K - 1)));
        const st = near.proj(near.plane.sub(rd.mul(h.div(near.sDen))));
        const e = texture(atlas.extra, cellUV(nearA, nearB, clampSt(st))).level(lod);
        const cov = e.w.mul(inFrame(st)), surf = select(cov.greaterThan(0.5), e.x.div(max(e.w, 1e-4)).mul(2).sub(1), float(-9));
        // (the surface as a shell `thickness` deep, not a solid running back from it: a line of sight that passes beside
        // a thing, behind its front in this frame's view, goes on)
        If(h.lessThanEqual(surf).and(h.greaterThanEqual(surf.sub(thick))), () => {
          hitH.assign(h);
          Break();
        });
        prevH.assign(h); prevD.assign(surf);
      });
      // between the step that hit and the one before, by halves: the crossing itself (a straight line between the two
      // would cut across a jump in depth, at a thing's edge, and land beside it)
      If(hitH.greaterThan(-5), () => {
        const hi = select(hitH.greaterThanEqual(1), hitH, hitH.add(2 / (K - 1))).toVar(), lo = hitH.toVar();
        Loop(4, () => {
          const m = hi.add(lo).mul(0.5), st = near.proj(near.plane.sub(rd.mul(m.div(near.sDen))));
          const e = texture(atlas.extra, cellUV(nearA, nearB, clampSt(st))).level(lod);
          const surf = select(e.w.mul(inFrame(st)).greaterThan(0.5), e.x.div(max(e.w, 1e-4)).mul(2).sub(1), float(-9));
          If(m.lessThanEqual(surf).and(m.greaterThanEqual(surf.sub(thick))), () => { lo.assign(m); }).Else(() => { hi.assign(m); });
        });
        hitH.assign(lo);
      });
      return hitH;
    })().toVar('impHitH');
    found = step(-5, hit);
    Y = near.plane.sub(rd.mul(hit.div(near.sDen))).toVar('impY');
  }
  // each frame read where it shows the point found (march), its plane's crossing ('plane') or the quad's own point
  let Cs = vec4(0), Ns = vec4(0), Es = vec4(0), Hs = vec3(0), Ws = float(0), Es2 = float(0), Wt2 = float(0);
  list.forEach(([a, b, wt, isNear], j) => {
    const fr = frameOf(a, b);
    const st = mode === 'march' ? fr.proj(Y) : mode === 'plane' ? fr.proj(fr.plane) : vQ;
    const uv = cellUV(a, b, clampSt(st)).toVar(`impUV${j}`), inside = inFrame(st);
    const Ck = read(atlas.color, uv).mul(inside), Nk = read(atlas.normal, uv).mul(inside), Ek = hasExtra ? read(atlas.extra, uv).mul(inside) : vec4(0.5, 0.85, 0, 1);
    let wk = wt;
    if (mode === 'march') {
      // a frame that sees something well in front of the point there is looking at something else: leave it out (the
      // nearest frame always counts a little, so a point no frame agrees on still shows); a frame that sees nothing there,
      // or sees past it to something well behind, says the point is empty air (the march found it beside a thing, behind
      // its front in the nearest frame's view): those votes, by weight, take it away
      const seen = Ek.x.div(max(Ek.w, 1e-4)).mul(2).sub(1), mine = dot(Y, fr.d), tol = float(2 / (K - 1)).add(4 / atlas.F);
      const empty = max(float(1).sub(step(0.5, Ck.w)), step(tol, mine.sub(seen)));
      Es2 = Es2.add(wt.mul(empty)); Wt2 = Wt2.add(wt);
      wk = wt.mul(step(seen.sub(mine), tol.mul(2))).add(select(isNear, float(1e-3), float(0)));
    }
    Cs = Cs.add(Ck.mul(wk)); Ns = Ns.add(Nk.mul(wk)); Es = Es.add(Ek.mul(wk));
    if (mode !== 'march') { const wa = wk.mul(Ck.w); Hs = Hs.add((mode === 'plane' ? fr.plane : p).mul(wa)); Ws = Ws.add(wa); }
    else Ws = Ws.add(wk);
  });
  const S = { Cs: Cs.toVar('impCs'), Ns: Ns.toVar('impNs'), Es: Es.toVar('impEs') };
  const hitL = mode === 'march' ? Y : Hs.div(max(Ws, 1e-4));
  const hitW = C.add(inWorld(hitL.mul(Rr))).toVar('impHit');
  // coverage: the march decides (the frames' own, filtered, keep thin needles' grain); without it the blended frames
  const alpha = mode === 'march' ? found.mul(S.Cs.w.div(max(Ws, 1e-4)).mul(1.5).min(1)).mul(clamp(float(1).sub(Es2.div(max(Wt2, 1e-4)).mul(2)), 0, 1)) : S.Cs.w;
  const albedo = S.Cs.rgb.div(max(S.Cs.w, 1e-4));
  const nl = S.Ns.rgb.div(max(S.Ns.w, 1e-4)).mul(2).sub(1);
  const normal = normalize(inWorld(nl));
  const roughness = S.Es.y.div(max(S.Es.w, 1e-4)), translucency = S.Es.z.div(max(S.Es.w, 1e-4));
  let depthNode = null;
  if (depth) {
    depthNode = Fn(builder => {
      const vz = cameraViewMatrix.mul(vec4(hitW, 1)).z, { renderer, camera } = builder;
      if (renderer.logarithmicDepthBuffer && !camera.isOrthographicCamera) return viewZToLogarithmicDepth(vz, cameraNear, cameraFar);
      if (camera.isOrthographicCamera) return viewZToOrthographicDepth(vz, cameraNear, cameraFar);
      return renderer.reversedDepthBuffer ? viewZToReversedPerspectiveDepth(vz, cameraNear, cameraFar) : viewZToPerspectiveDepth(vz, cameraNear, cameraFar);
    })();
  }
  return { position, albedo, alpha, normal, roughness, translucency, viewDir: w, depth: depthNode, hit: hitW, mode };
}

/**
 * A finished material for an impostor quad (a Mesh with identity placement; positionNode puts the quad in the world).
 *  center, radius, slot, turn: nodes or numbers as for impostorNodes. cut: the coverage below which a pixel is empty.
 *  fade: a node 0..1 (the hand-off: 1 the impostor alone), dithered against the mesh's ditherKeep(fade).
 *  tint: a vec3 node the albedo is multiplied by. sun: { direction (toward the sun, world; a uniform), color, strength }
 *  adds the light that comes through leaves (translucency from the bake) when the sun is behind them.
 */
export function impostorMaterial({ atlas, center, radius, slot = 0, turn = 0, rotation = null, extent = null, parallax = null, blend = 4, depth = false, cut = 0.42, fade = null, tint = null, roughness = null, sun = null, side = THREE.DoubleSide } = {}) {
  const m = new THREE.MeshStandardNodeMaterial({ metalness: 0, side });
  const I = impostorNodes({ atlas, center, radius, slot, turn, rotation, extent, parallax, blend, depth });
  m.positionNode = I.position;
  const albedo = tint ? I.albedo.mul(tint) : I.albedo;
  m.colorNode = albedo;
  m.normalNode = transformNormalToView(I.normal);
  m.roughnessNode = roughness !== null ? float(roughness) : I.roughness;
  let keep = I.alpha.greaterThan(cut);
  if (fade !== null) keep = keep.and(ditherKeep(fade, true));
  m.maskNode = keep;
  if (depth) m.depthNode = I.depth;
  if (sun) {
    // light through the leaves: the sun behind a translucent surface (its normal facing away from the sun), forward-scattered
    // toward the eye
    const L = normalize(sun.direction), V = I.viewDir;
    const through = max(dot(I.normal, L).negate(), 0).mul(0.6).add(pow(max(dot(V, L).negate(), 0), 4).mul(0.4));
    m.emissiveNode = albedo.mul(I.translucency).mul(sun.color).mul(sun.strength ?? 0.5).mul(through);
  }
  m.impostor = I;
  return m;
}

/**
 * Many impostors in one draw: a quad per instance on the GPU, every atlas slot in the same mesh.
 *  capacity: the most instances. slots: per atlas slot { center: [x, y, z] (from the instance's origin, unscaled), radius }
 *  (default the bake's). Other options as impostorMaterial (fade comes per instance).
 * Returns { mesh, set(k, x, y, z, scale, turn, slot, fade), count (get/set), commit() }: set the instances' origins (an
 * object's own origin, e.g. a tree's foot), scales, turns about y, slots and hand-off fades (1: the impostor alone), set
 * count, then commit() once a frame.
 *  rotate: true gives each instance a full rotation instead of a turn: rotate(k, [x, y, z, w]) (a unit quaternion, the
 *  object's frame to the world's; the turn is then ignored). Bake such atlases whole-sphere (hemi: false).
 */
export function createImpostors(atlas, { capacity = 1024, slots = null, name = 'impostors', rotate = false, ...opts } = {}) {
  const quad = new THREE.PlaneGeometry(1, 1), geo = new THREE.InstancedBufferGeometry();
  geo.index = quad.index; geo.setAttribute('position', quad.getAttribute('position')); geo.setAttribute('uv', quad.getAttribute('uv'));
  const A = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4), Bt = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
  // (not DynamicDrawUsage: three's WebGPU renderer uploads such a buffer whole on every render call, shadow passes too;
  // commit() uploads the instances in use once, when they change)
  geo.setAttribute('iImpA', A); geo.setAttribute('iImpB', Bt); geo.instanceCount = 0; geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
  const Rq = rotate ? new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4) : null;
  if (Rq) { for (let k = 0; k < capacity; k++) Rq.array[k * 4 + 3] = 1; geo.setAttribute('iImpR', Rq); }
  const S = uniformArray((slots ?? atlas.slots).map(q => new THREE.Vector4(q.center[0], q.center[1], q.center[2], q.radius)), 'vec4');
  const X = uniformArray((slots ?? atlas.slots).map(q => new THREE.Vector2(...(q.extent ?? [q.radius, q.radius]))), 'vec2');
  const ia = attribute('iImpA', 'vec4'), ib = attribute('iImpB', 'vec4'), sl = S.element(int(ib.y)), ex = X.element(int(ib.y));
  const c = cos(ib.x), s = sin(ib.x), q = Rq ? attribute('iImpR', 'vec4') : null;
  const center = ia.xyz.add(q ? quatRotate(q, sl.xyz.mul(ia.w)) : toWorld(sl.xyz.mul(ia.w), c, s)), radius = sl.w.mul(ia.w);
  const material = impostorMaterial({ atlas, center, radius, extent: ex.mul(ia.w), slot: ib.y, turn: ib.x, rotation: q, fade: varying(ib.z, 'vImpFade'), ...opts });
  const mesh = new THREE.Mesh(geo, material); mesh.frustumCulled = false; mesh.name = name;
  return {
    mesh, material, capacity,
    set(k, x, y, z, scale = 1, turn = 0, slot = 0, fade = 1) { A.array.set([x, y, z, scale], k * 4); Bt.array.set([turn, slot, fade, 0], k * 4); },
    rotate(k, quat) { if (!Rq) throw new Error('createImpostors: rotate(k, q) needs { rotate: true }'); Rq.array.set(quat, k * 4); },
    get count() { return geo.instanceCount; }, set count(n) { geo.instanceCount = Math.min(n, capacity); },
    commit() { const n = geo.instanceCount; for (const a of [A, Bt, Rq]) { if (!a) continue; a.clearUpdateRanges(); a.addUpdateRange(0, Math.max(1, n) * 4); a.needsUpdate = true; } },
  };
}

// ------------------------------------------------------------------ atlases baked by the impostor op
// The op's result (a Geometry with the field and detail.impostor, or { field, detail }) as textures, for Node or a page.
export function atlasFromBake(result, { name = null } = {}) {
  const det = result.detail?.impostor ?? result.impostor, field = result.fields ? result.fields.get(name ?? det.field) : result.field;
  const { W, H } = det, L = k => field.layers.get(k), alpha = L('alpha');
  const toSrgb = x => (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055);
  const pack = (fn, srgb) => {
    const px = new Uint8Array(W * H * 4);
    for (let r = 0; r < H; r++) { const y = H - 1 - r; for (let x = 0; x < W; x++) { const i = y * W + x, o = (r * W + x) * 4, v = fn(i), a = alpha[i]; for (let c = 0; c < 3; c++) px[o + c] = Math.round(Math.min(1, Math.max(0, srgb ? toSrgb(v[c]) : v[c])) * a * 255); px[o + 3] = Math.round(a * 255); } }
    const t = new THREE.DataTexture(px, W, H, THREE.RGBAFormat, THREE.UnsignedByteType);
    Object.assign(t, { colorSpace: srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, flipY: false, anisotropy: 4, needsUpdate: true });
    return t;
  };
  const cr = L('Cd_r'), cg = L('Cd_g'), cb = L('Cd_b'), nx = L('normal_x'), ny = L('normal_y'), nz = L('normal_z'), dp = L('depth'), ro = L('roughness'), tr = L('translucency');
  return {
    color: pack(i => [cr[i], cg[i], cb[i]], true),
    normal: pack(i => [nx[i] * 0.5 + 0.5, ny[i] * 0.5 + 0.5, nz[i] * 0.5 + 0.5], false),
    extra: pack(i => [dp[i] * 0.5 + 0.5, ro[i], tr[i]], false),
    N: det.frames, F: det.size, Fh: det.height ?? det.size, cols: 1, rows: 1, W, H, hemi: det.hemi, slots: [{ col: 0, row: 0, center: det.center, radius: det.radius, extent: det.extent ?? [det.radius, det.radius] }],
  };
}

// The files the impostor op writes (its `file` setting: <file>.json and three PNGs beside it), loaded in a page.
export async function loadImpostorAtlas(url, { loader = new THREE.TextureLoader() } = {}) {
  const m = await (await fetch(url)).json(), base = new URL(url, typeof location !== 'undefined' ? location.href : 'file:///');
  const load = async (file, srgb) => {
    const t = await loader.loadAsync(new URL(file, base).href);
    Object.assign(t, { colorSpace: srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace, flipY: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, anisotropy: 4, needsUpdate: true });
    return t;
  };
  const [color, normal, extra] = await Promise.all([load(m.files.color, true), load(m.files.normal, false), load(m.files.extra, false)]);
  return { color, normal, extra, N: m.frames, F: m.size, Fh: m.height ?? m.size, cols: m.cols ?? 1, rows: m.rows ?? 1, W: m.W, H: m.H, hemi: m.hemi, slots: m.slots.map(q => ({ ...q, extent: q.extent ?? [q.radius, q.radius] })) };
}
