// Vertex animation textures for a page (three.js WebGPU; browser-safe: import from 'daedala/nodes/vat'): an animation baked by
// the vat op (cloth, soft bodies, sway, any per-frame point cache of a fixed mesh; or rigid pieces) played back on the GPU,
// with no simulation and no CPU work per frame: the vertex shader reads where each point is at the frame it is showing.
//
// Two kinds:
//   soft:  one texel per point per frame (two with normals 'oct16': the normal in the second, 16 + 16 bits): its offset
//          from the rest position (x, y, z) and its normal (octahedral, 8 + 8
//          bits) in w. 'u16': offsets quantised to 16 bits over their box; 'half': offsets as half floats (exact near
//          zero, coarser far from it); 'u8': 8 bits over the box (small motion: sway).
//   rigid: two texels per piece per frame: its pivot's position (16 bits over the box the pivots move in) and its rotation
//          (a quaternion, 16 bits a component). Each point carries its piece and its piece's pivot at rest; the shape of
//          a piece cannot change.
// Rows: point (or piece) i at frame f is texel (i % W, f * rowsPerFrame + floor(i / W)) (texel pairs for rigid).
//
// API
//   vatFromBake(result) / loadVat(url) -> vat { texture, geometry, manifest }: the op's result in Node, or its files in a page
//   vatNodes({ vat, time, speed, offset, loop, interpolate, index, rest, restNormal, piece, pivot })
//     -> { position, normal, frame }: object-space TSL nodes (material.positionNode = position; material.normalNode =
//     transformNormalToView(normal)); time in seconds (a uniform or TSL time), offset per instance (seconds)
//   createVatInstances(vat, material, { capacity }) -> { mesh, set(k, x, y, z, scale, yaw, offset, speed), count, commit() }
//   vatDecode(vat, i, t, out) (JS): the same playback on the CPU (tests, collision, picking)
import * as THREE from 'three/webgpu';
import { octPack, octUnpack, vatFrame, halfToFloat, floatToHalf, decodeRaw, textureData } from './vat-core.js';
export { octPack, octUnpack, vatFrame, halfToFloat, floatToHalf, decodeRaw, textureData };
import { Fn, float, int, uint, uvec4, ivec2, vec2, vec3, vec4, uniform, attribute, varying, textureLoad, positionGeometry, normalGeometry, floor, fract, mod, min, max, abs, clamp, mix, normalize, select, cross, dot, unpackHalf2x16, sin, cos, transformNormalToView, time as timeNode } from 'three/tsl';

// ------------------------------------------------------------------ in Node or a page: the op's data as a texture and a mesh
function build(manifest, data, mesh) {
  const m = manifest, ArrayT = m.format === 'u8' ? Uint8Array : Uint16Array;
  data = data instanceof ArrayT ? data : new ArrayT(data);
  // (WebGPU through three takes 32-bit integer textures: a sample's four 16-bit values packed into two 32-bit channels, or
  // its four bytes into one)
  const n = m.W * m.H, u8 = m.format === 'u8', packed = new Uint32Array(n * (u8 ? 1 : 2));
  for (let i = 0; i < n; i++) {
    if (u8) packed[i] = (data[i * 4] | (data[i * 4 + 1] << 8) | (data[i * 4 + 2] << 16) | (data[i * 4 + 3] << 24)) >>> 0;
    else { packed[i * 2] = (data[i * 4] | (data[i * 4 + 1] << 16)) >>> 0; packed[i * 2 + 1] = (data[i * 4 + 2] | (data[i * 4 + 3] << 16)) >>> 0; }
  }
  const tex = new THREE.DataTexture(packed, m.W, m.H, u8 ? THREE.RedIntegerFormat : THREE.RGIntegerFormat, THREE.UnsignedIntType);
  Object.assign(tex, { magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter, generateMipmaps: false, flipY: false, needsUpdate: true });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(mesh.P, 3));
  if (mesh.N) geo.setAttribute('normal', new THREE.BufferAttribute(mesh.N, 3));
  if (mesh.uv) geo.setAttribute('uv', new THREE.BufferAttribute(mesh.uv, 2));
  geo.setAttribute('vatIndex', new THREE.BufferAttribute(Float32Array.from({ length: mesh.P.length / 3 }, (_, i) => i), 1));
  if (mesh.piece) { geo.setAttribute('vatPiece', new THREE.BufferAttribute(mesh.piece, 1)); geo.setAttribute('vatPivot', new THREE.BufferAttribute(mesh.pivot, 3)); }
  if (mesh.index) geo.setIndex(new THREE.BufferAttribute(mesh.index, 1));
  if (!mesh.N) geo.computeVertexNormals();
  // (the animation's whole reach, so it is not culled when it moves away from the rest pose)
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(...m.sphere.center), m.sphere.radius);
  return { texture: tex, geometry: geo, manifest: m, data };
}
// The vat op's result (its detail.vat and field, points and polygons) as a vat, in Node or a page.
export function vatFromBake(result) {
  const m = result.detail.vat;
  return build(m, textureData(m, result.fields.get(m.field)), meshOf(result));
}
// a Daedala geometry's points and triangles as a three mesh (one vertex a point: the VAT's texels are the points)
export function meshOf(g) {
  const P = Float32Array.from(g.P), tri = [];
  for (let p = 0; p < g.primCount; p++) { const a = g.primStart[p], b = g.primStart[p + 1]; if (!g.primClosed[p] || b - a < 3) continue; for (let k = a + 1; k + 1 < b; k++) tri.push(g.vertPoint[a], g.vertPoint[k], g.vertPoint[k + 1]); }
  const out = { P, index: Uint32Array.from(tri) };
  if (g.points.has('N')) out.N = Float32Array.from(g.points.data('N'));
  if (g.points.has('uv')) out.uv = Float32Array.from(g.points.data('uv'));
  if (g.points.has('vatPiece')) { out.piece = Float32Array.from(g.points.data('vatPiece')); out.pivot = Float32Array.from(g.points.data('vatPivot')); }
  return out;
}
// The files writeVat makes (<file>.json and <file>.bin), in a page.
export async function loadVat(url) {
  const m = await (await fetch(url)).json(), base = new URL(url, typeof location !== 'undefined' ? location.href : 'file:///');
  const buf = await (await fetch(new URL(m.bin, base).href)).arrayBuffer(), b = m.buffers;
  const view = (T, k) => (b[k] ? new T(buf, b[k].offset, b[k].length) : null);
  const mesh = { P: view(Float32Array, 'P'), N: view(Float32Array, 'N'), uv: view(Float32Array, 'uv'), index: view(Uint32Array, 'index'), piece: view(Float32Array, 'piece'), pivot: view(Float32Array, 'pivot') };
  return build(m, view(m.format === 'u8' ? Uint8Array : Uint16Array, 'data'), mesh);
}

// ------------------------------------------------------------------ the CPU playback (the GPU's, in JS)
/** vatDecode(vat, i, t, { loop }) -> { P, N }: point i at time t (s), as the vertex shader plays it. */
export function vatDecode(vat, i, t, opts) {
  const g = vat.geometry, raw = { manifest: vat.manifest, data: vat.data, P: g.getAttribute('position').array, N: g.getAttribute('normal').array, piece: g.getAttribute('vatPiece')?.array, pivot: g.getAttribute('vatPivot')?.array };
  return decodeRaw(raw, i, t, opts);
}

// ------------------------------------------------------------------ the GPU playback (TSL)
const octDecodeNode = (w, bits) => {
  const m = (1 << bits) - 1, uu = float(w.shiftRight(uint(bits)).bitAnd(uint(m))).div(m).mul(2).sub(1), vv = float(w.bitAnd(uint(m))).div(m).mul(2).sub(1);
  const y = float(1).sub(abs(uu)).sub(abs(vv)), su = select(uu.lessThan(0), float(-1), float(1)), sv = select(vv.lessThan(0), float(-1), float(1));
  return normalize(vec3(select(y.lessThan(0), float(1).sub(abs(vv)).mul(su), uu), y, select(y.lessThan(0), float(1).sub(abs(uu)).mul(sv), vv)));
};
const oct16DecodeNode = T => {
  const uu = float(T.x).div(65535).mul(2).sub(1), vv = float(T.y).div(65535).mul(2).sub(1);
  const y = float(1).sub(abs(uu)).sub(abs(vv)), su = select(uu.lessThan(0), float(-1), float(1)), sv = select(vv.lessThan(0), float(-1), float(1));
  return normalize(vec3(select(y.lessThan(0), float(1).sub(abs(vv)).mul(su), uu), y, select(y.lessThan(0), float(1).sub(abs(uu)).mul(sv), vv)));
};
const qrotNode = (q, v) => { const t = cross(q.xyz, v).mul(2); return v.add(t.mul(q.w)).add(cross(q.xyz, t)); };

/**
 * TSL playback. time: seconds (a node: a uniform, or three's `time`); speed (x time), offset (seconds, e.g. per instance);
 * loop: 'loop' | 'clamp' | 'pingpong'; interpolate: blend between stored frames (false: hold each). index / rest / restNormal
 * / piece / pivot: where the point's VAT index, rest position and normal come from (default the mesh's vatIndex,
 * position, normal, vatPiece, vatPivot attributes; give storage-buffer reads in a compute pass).
 * Returns { position, normal, frame } in the object's space. Drawn as a mesh (no index, rest or piece given), the normal is
 * decoded per vertex and passed on as a varying, so it can be used in a material's normalNode or colorNode.
 */
export function vatNodes({ vat, time, speed = 1, offset = 0, loop = null, interpolate = true, index = null, rest = null, restNormal = null, piece = null, pivot = null }) {
  const m = vat.manifest, tex = vat.texture, n = m.frames, W = m.W, rpf = m.rowsPerFrame, Q = m.format === 'u8' ? 255 : 65535;
  loop = loop ?? m.loop ?? 'loop';
  const x = float(time).mul(speed).add(offset).mul(m.fps);
  let f0, f1, a;
  if (n < 2) { f0 = float(0); f1 = float(0); a = float(0); }
  else if (loop === 'loop') { const p = mod(mod(x, n).add(n), n); f0 = floor(p); f1 = mod(f0.add(1), n); a = p.sub(f0); }
  else if (loop === 'pingpong') { const L = 2 * (n - 1), p = mod(mod(x, L).add(L), L), q = select(p.lessThanEqual(n - 1), p, float(L).sub(p)); f0 = min(floor(q), n - 2); f1 = f0.add(1); a = q.sub(f0); }
  else { const q = clamp(x, 0, n - 1); f0 = min(floor(q), n - 2); f1 = f0.add(1); a = q.sub(f0); }
  if (!interpolate) a = float(0);
  const lo = vec3(...m.lo), span = vec3(...m.hi.map((h, c) => h - m.lo[c]));
  const at = (k, f) => {
    const raw = uvec4(textureLoad(tex, ivec2(int(mod(k, W)), int(f.mul(rpf).add(floor(k.div(W))))))).toVar();
    const lo16 = v => v.bitAnd(uint(0xffff)), hi16 = v => v.shiftRight(uint(16)), b8 = (v, k) => v.shiftRight(uint(k * 8)).bitAnd(uint(255));
    return (m.format === 'u8' ? uvec4(b8(raw.x, 0), b8(raw.x, 1), b8(raw.x, 2), b8(raw.x, 3)) : uvec4(lo16(raw.x), hi16(raw.x), lo16(raw.y), hi16(raw.y))).toVar();
  };
  const unq = T => lo.add(vec3(T.xyz).div(Q).mul(span));
  const P0 = rest ?? positionGeometry, N0 = restNormal ?? normalGeometry;
  // (drawn as a mesh, the normal is decoded in the vertex stage and handed to the fragments: read in a material's normalNode
  // it would otherwise be decoded at each fragment's interpolated point index, a different texel every few pixels)
  const perVertex = n => (index == null && rest == null && piece == null ? varying(n) : n);
  if (m.kind === 'rigid') {
    const pc = float(piece ?? attribute('vatPiece', 'float')), pv = pivot ?? attribute('vatPivot', 'vec3');
    const A0 = at(pc.mul(2), f0), B0 = at(pc.mul(2).add(1), f0), A1 = at(pc.mul(2), f1), B1 = at(pc.mul(2).add(1), f1);
    const r0 = vec4(B0).div(65535).mul(2).sub(1), r1raw = vec4(B1).div(65535).mul(2).sub(1), r1 = select(dot(r0, r1raw).lessThan(0), r1raw.negate(), r1raw);
    const r = normalize(mix(r0, r1, a)).toVar(), c = mix(unq(A0), unq(A1), a);
    return { position: c.add(qrotNode(r, P0.sub(pv))), normal: perVertex(qrotNode(r, N0)), frame: f0.add(a) };
  }
  const st = m.stride ?? 1, ix = float(index ?? attribute('vatIndex', 'float')).mul(st);
  const T0 = at(ix, f0), T1 = at(ix, f1);
  const off = T => (m.format === 'half' ? vec3(unpackHalf2x16(T.x.bitOr(T.y.shiftLeft(uint(16)))), unpackHalf2x16(T.z).x) : unq(T));
  const nb = m.format === 'u8' ? 4 : 8;
  // (16-bit normals: the point's second texel holds them, octahedral, one to a channel)
  const nOf = (T, f) => (st === 2 ? oct16DecodeNode(at(ix.add(1), f)) : octDecodeNode(T.w, nb));
  const o = mix(off(T0), off(T1), a), nrm = normalize(mix(nOf(T0, f0), nOf(T1, f1), a));
  return { position: P0.add(o), normal: perVertex(nrm), frame: f0.add(a) };
}

/**
 * Many copies of a baked animation in one draw, each placed, scaled, turned about y and started at its own time.
 *  material: a NodeMaterial for the mesh (its positionNode and normalNode are set here). time: a node (default three's time).
 * Returns { mesh, set(k, x, y, z, scale, yaw, offset, speed), count, commit() }.
 */
export function createVatInstances(vat, material, { capacity = 256, time = null, loop = null, interpolate = true, name = 'vat' } = {}) {
  const src = vat.geometry, geo = new THREE.InstancedBufferGeometry();
  for (const [k, v] of Object.entries(src.attributes)) geo.setAttribute(k, v);
  geo.index = src.index; geo.instanceCount = 0;
  const A = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4), B = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
  // (not DynamicDrawUsage: three's WebGPU renderer uploads such a buffer whole on every render call; commit() uploads the
  // instances in use once, when they change)
  geo.setAttribute('iVatA', A); geo.setAttribute('iVatB', B);
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
  const ia = attribute('iVatA', 'vec4'), ib = attribute('iVatB', 'vec4');
  const t = time ?? timeNode;
  const V = vatNodes({ vat, time: t, speed: ib.z, offset: ib.y, loop, interpolate });
  const c = cos(ib.x), s = sin(ib.x), turn = v => vec3(v.x.mul(c).add(v.z.mul(s)), v.y, v.z.mul(c).sub(v.x.mul(s)));
  material.positionNode = ia.xyz.add(turn(V.position).mul(ia.w));
  // (object space is world space here: the mesh stands at the origin)
  material.normalNode = transformNormalToView(turn(V.normal));
  const mesh = new THREE.Mesh(geo, material); mesh.frustumCulled = false; mesh.name = name;
  return {
    mesh, nodes: V,
    set(k, x, y, z, scale = 1, yaw = 0, offset = 0, speed = 1) { A.array.set([x, y, z, scale], k * 4); B.array.set([yaw, offset, speed, 0], k * 4); },
    get count() { return geo.instanceCount; }, set count(n) { geo.instanceCount = Math.min(n, capacity); },
    commit() { const n = geo.instanceCount; for (const a of [A, B]) { a.clearUpdateRanges(); a.addUpdateRange(0, Math.max(1, n) * 4); a.needsUpdate = true; } },
  };
}
