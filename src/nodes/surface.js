// Shading helpers for any surface in a page (three.js TSL; browser-safe: import from 'daedala/nodes/surface'): relief from
// a height with no UVs or tangents, and a texture projected along three axes and blended by the normal, for meshes whose
// UVs are missing (procedural, merged, sculpted, cut) or stretch.
//
// ---- relief from a height (Mikkelsen's surface gradient)
// A height h (metres along the normal; any TSL float: noise, a texture read, a mix of them) changes across a pixel by
// dh/dx and dh/dy on screen while the point on the surface moves by dP/dx and dP/dy. The gradient of h along the surface
// is the vector g in the surface's plane with g . dP/dx = dh/dx and g . dP/dy = dh/dy:
//   g = (dh/dx (dP/dy x N) + dh/dy (N x dP/dx)) / (dP/dx . (dP/dy x N)),
// and the normal of the surface raised by h along N is normalize(N - g). No UVs and no tangents, so it works on any mesh,
// any height and any projection; and it is metric: a ramp rising 1 cm a metre tilts the normal by atan(0.01) seen from any
// distance. (three's bumpMap reads a texture again a pixel along, so it takes the height's change across a pixel for the
// slope, the same relief bumping harder further off, and finds no relief in a procedural height.)
// Gradients add: the relief of several heights is perturbNormal of the sum of their gradients.
//   Mikkelsen, "Bump Mapping Unparametrized Surfaces on the GPU", Journal of Graphics, GPU, and Game Tools 15(1), 2010;
//   Mikkelsen, "Surface Gradient-Based Bump Mapping Framework", Journal of Computer Graphics Techniques 9(3), 2020.
// The signs look after themselves: g carries the sign of its denominator, so a mirrored transform (a scale of -1), a
// camera rolled over or WebGPU's screen y running down all give the same g. Seen from behind (a double-sided material's
// back faces) `faces` says whose relief it is: 'front' (the default, as three's own bumpMap): the front face's, seen from
// its other side (a ridge in front is a groove behind, as on a thin embossed sheet); 'both': raised toward the eye on
// either side (seams on both sides of a cloth). Degenerate derivatives never give a NaN: the two screen steps are made
// unit first (the height's changes divided by their lengths, so the denominator is a pure number in -1..1) and the
// division is guarded, so where the steps are parallel or the normal lies in the triangle's plane (a triangle seen edge
// on, a base normal bent past the face) there is no relief instead of one growing without bound, a step of zero length
// gives none, and a slope is held under 10^4.
// Screen derivatives are defined only in uniform control flow: call these outside If and Loop (select is fine), or take
// the derivatives there and pass dh and dp (then nothing here takes one, and the call may go in a branch, a loop or a
// compute shader); for a height known only inside a loop (where a parallax march lands) work its slope out without
// derivatives (finite differences, or exactly) and give it to perturbNormal.
//
// surfaceGradient(height, { space = 'view', normal, dh, dp }) -> vec3: the height's gradient along the surface (metres of
//   height a metre across it), in view or world space (`space`: the normal's and the result's). normal: the surface's
//   (default normalView or normalWorld); dh: [dh/dx, dh/dy], the height's screen derivatives when you have them (worked
//   out exactly, faded where the relief is finer than a pixel, or taken earlier in uniform flow; height may then be null);
//   dp: [dP/dx, dP/dy], the position's, in `space`. Also a direction along the surface: a grain's from the gradient of
//   `along`, a tangent from a uv's.
// surfaceBump(height, { scale = 1, space = 'view', normal, faces = 'front', dh, dp }) -> vec3: the unit normal of the
//   surface raised by height x scale along `normal` (default normalView, which three turns toward the eye on back faces):
//   a material's normalNode as it is. To stack bumps, pass one's result as the next one's normal (or add their gradients).
// perturbNormal(gradient, { scale = 1, space = 'view', normal, faces = 'front' }) -> vec3: the same from a gradient (a
//   sum of surfaceGradient's and triplanarGradient's, or a 3-D gradient worked out without derivatives: it is projected
//   onto the surface first). Takes no derivatives: it runs anywhere.
//
// ---- a texture projected along three axes (triplanar)
// Each axis projects the texture onto the planes across it, the position x scale as uvs; the three reads are blended by
// the normal, each plane's weight |n|^sharpness over their sum, so the weights sum to 1 (a uniform texture reads uniform)
// and a plane seen edge on, whose texels would stretch, fades out. Each plane's u turns with the side its normal faces, so
// every face reads the right way round seen from outside, none mirrored: on the four sides v runs up (+y) and u to the
// right; on top and underneath u runs along +x, v toward -z on top and +z underneath.
//   Geiss, "Generating Complex Procedural Terrains Using the GPU", GPU Gems 3, ch. 1, 2007; Mikkelsen 2020 above.
// triplanarWeights(normal, sharpness = 4) -> vec3: the planes' weights (across x, y, z), summing to 1 (a third each for a
//   zero normal); sharpness 1 blends broadly, 4 over a narrow band, 16 and up all but a hard seam.
// triplanarSample(tex, { scale = 1, sharpness = 4, space = 'world', position, normal, level, grad }) -> vec4: a texture
//   (THREE.Texture, or a texture node) read along three axes and blended. scale: repeats a metre. space: 'world'
//   (positionWorld and normalWorldGeometry: the texture stays put as things move through it) or 'object'
//   (positionGeometry and normalGeometry: it moves and bends with the mesh, a skinned one's by its rest pose); position,
//   normal: your own instead (the normal sets the weights and the sides only). Read with the hardware's own mip level
//   (uniform control flow), or with level (an explicit mip level: inside loops and branches, and in compute shaders, where
//   derivatives are undefined) or grad ([dP/dx, dP/dy] of the position, taken in uniform flow; each plane's uv gradients
//   follow from them, filtered as the hardware would).
// triplanarGradient(tex, { height = t => t.r, result = 'view', ...triplanarSample's }) -> vec3: the surface gradient of
//   a height read along three axes (height(texel) for each plane's read), for perturbNormal (its scale: metres per unit
//   of height): each plane's own gradient, blended by the weights. (Blending the heights and bumping the blend would add
//   the weights' own change across a curved surface: a false slope along the seams.) result: 'view' or 'world'. Takes
//   screen derivatives: uniform control flow.
import { float, vec2, vec3, vec4, abs, max, clamp, pow, sign, smoothstep, dot, cross, normalize, length, select, dFdx, dFdy, texture, faceDirection,
  positionView, positionWorld, positionGeometry, normalView, normalWorld, normalWorldGeometry, normalGeometry, cameraViewMatrix,
  cameraWorldMatrix } from 'three/tsl';

const node = v => (typeof v === 'number' ? float(v) : v);
// (the least denominator: below it, a frame within a twentieth of a degree of degenerate (a degenerate one's rounding in
// 32-bit floats is far smaller), no relief; exact from twice it, a smooth step between)
const EPS = 1e-3;
const MAX_SLOPE = 1e4;

const isNode = v => v != null && v.isNode === true;
const nodeOrNumber = v => isNode(v) || (typeof v === 'number' && Number.isFinite(v));
function oneOf(fn, name, v, values) {
  if (v != null && !values.includes(v)) throw new Error(`${fn}: ${name} must be ${values.map(s => `'${s}'`).join(' or ')}, got ${JSON.stringify(v)}`);
}
function pair(fn, name, v, what, ok) {
  if (v != null && !(Array.isArray(v) && v.length === 2 && v.every(ok))) throw new Error(`${fn}: ${name} must be a pair [d/dx, d/dy] of ${what}`);
}
function bumpNormal(fn, o) {
  oneOf(fn, 'space', o.space, ['view', 'world']);
  oneOf(fn, 'faces', o.faces, ['front', 'both']);
  if (!nodeOrNumber(o.scale)) throw new Error(`${fn}: scale must be a number or a node`);
  if (o.normal != null && !isNode(o.normal)) throw new Error(`${fn}: normal must be a node (vec3)`);
  pair(fn, 'dh', o.dh, 'nodes or numbers', nodeOrNumber); pair(fn, 'dp', o.dp, 'vec3 nodes', isNode);
  return normalize(o.normal ?? (o.space === 'world' ? normalWorld : normalView));
}

// the gradient from the screen derivatives, in whatever space dPdx, dPdy and N share
function gradientFrom(dPdx, dPdy, dhdx, dhdy, N) {
  // (the steps made unit and the height's changes made slopes along them: the same g, a denominator in -1..1)
  const ix = float(1).div(max(length(dPdx), 1e-20)), iy = float(1).div(max(length(dPdy), 1e-20));
  const sx = dPdx.mul(ix), sy = dPdy.mul(iy);
  const ax = clamp(node(dhdx).mul(ix), -MAX_SLOPE, MAX_SLOPE), ay = clamp(node(dhdy).mul(iy), -MAX_SLOPE, MAX_SLOPE);
  const R1 = cross(sy, N), R2 = cross(N, sx), det = dot(sx, R1), ad = abs(det);
  // (1 / det where the frame is sound, 0 where it is not; never a division by 0, at most 1 / (2 EPS))
  return R1.mul(ax).add(R2.mul(ay)).mul(sign(det).mul(smoothstep(EPS, 2 * EPS, ad)).div(max(ad, EPS)));
}

function gradientAt(fn, height, o, N) {
  if (height != null && !nodeOrNumber(height)) throw new Error(`${fn}: height must be a node (float) or a number`);
  const dh = o.dh ?? (height != null ? [dFdx(node(height)), dFdy(node(height))] : null);
  if (!dh) throw new Error(`${fn}: height is required (or its screen derivatives as dh)`);
  if (o.dp) return gradientFrom(node(o.dp[0]), node(o.dp[1]), dh[0], dh[1], N);
  const dPdx = dFdx(positionView), dPdy = dFdy(positionView);
  if (o.space === 'view') return gradientFrom(dPdx, dPdy, dh[0], dh[1], N);
  // (world: worked in view space, where a point's place relative to the camera keeps its precision as a world coordinate
  // kilometres from the origin would not, and turned back; the camera's matrices are rigid, so lengths stay)
  const g = gradientFrom(dPdx, dPdy, dh[0], dh[1], cameraViewMatrix.mul(vec4(N, 0)).xyz);
  return cameraWorldMatrix.mul(vec4(g, 0)).xyz;
}

function perturbed(gradient, o, N) {
  const G = node(gradient), g = G.sub(N.mul(dot(N, G)));         // (onto the surface: a 3-D gradient works too)
  const k = node(o.scale), side = o.faces === 'front' ? k.mul(faceDirection) : k;
  // (|N - side g|^2 = 1 + side^2 |g|^2 >= 1, g being across N: never a zero vector to normalise)
  return normalize(N.sub(g.mul(side)));
}

// A height's gradient along the surface (metres a metre), in view or world space.
export function surfaceGradient(height, { space = 'view', normal = null, dh = null, dp = null } = {}) {
  const o = { space, normal, dh, dp, scale: 1 };
  return gradientAt('surfaceGradient', height, o, bumpNormal('surfaceGradient', o));
}

// The normal of the surface raised by height x scale (metres) along the normal: a material's normalNode.
export function surfaceBump(height, { scale = 1, space = 'view', normal = null, faces = 'front', dh = null, dp = null } = {}) {
  const o = { scale, space, normal, faces, dh, dp }, N = bumpNormal('surfaceBump', o);
  return perturbed(gradientAt('surfaceBump', height, o, N), o, N);
}

// The normal tilted by a gradient (a sum of surface gradients, or a 3-D one): no derivatives, any control flow.
export function perturbNormal(gradient, { scale = 1, space = 'view', normal = null, faces = 'front' } = {}) {
  if (!isNode(gradient)) throw new Error('perturbNormal: gradient must be a node (vec3)');
  const o = { scale, space, normal, faces };
  return perturbed(gradient, o, bumpNormal('perturbNormal', o));
}

// The three planes' weights for a normal (across x, y, z), summing to 1.
export function triplanarWeights(normal, sharpness = 4) {
  if (!isNode(normal)) throw new Error('triplanarWeights: normal must be a node (vec3)');
  if (!(isNode(sharpness) || (typeof sharpness === 'number' && sharpness > 0 && sharpness <= 64))) throw new Error(`triplanarWeights: sharpness must be a number above 0 and at most 64, or a node; got ${sharpness}`);
  // (|n| plus a hair, scaled so its largest is 1: no 0^k, a sum of at least 1 to divide by, a third each for a zero normal)
  const a = abs(normal).add(1e-6), m = max(max(a.x, a.y), a.z), w = pow(a.div(m), vec3(node(sharpness)));
  return w.div(w.x.add(w.y).add(w.z));
}

function triplanarReads(fn, tex, o) {
  if (!(tex?.isTexture || tex?.isTextureNode)) throw new Error(`${fn}: tex must be a THREE.Texture or a texture node`);
  oneOf(fn, 'space', o.space, ['world', 'object']);
  if (!nodeOrNumber(o.scale)) throw new Error(`${fn}: scale must be a number or a node`);
  for (const k of ['position', 'normal']) if (o[k] != null && !isNode(o[k])) throw new Error(`${fn}: ${k} must be a node (vec3)`);
  if (o.level != null && !nodeOrNumber(o.level)) throw new Error(`${fn}: level must be a number or a node`);
  if (o.grad != null && !(Array.isArray(o.grad) && o.grad.length === 2 && o.grad.every(isNode))) throw new Error(`${fn}: grad must be [dP/dx, dP/dy] (vec3 nodes)`);
  if (o.level != null && o.grad != null) throw new Error(`${fn}: give level or grad, not both`);
  const world = o.space === 'world';
  const P = o.position ?? (world ? positionWorld : positionGeometry), N = o.normal ?? (world ? normalWorldGeometry : normalGeometry);
  const w = triplanarWeights(N, o.sharpness), k = node(o.scale);
  // (each plane's u turned with the side its normal faces; linear in the position, so the same maps take its derivatives)
  const side = c => select(c.lessThan(0), float(-1), float(1));
  const sx = side(N.x), sy = side(N.y), sz = side(N.z);
  const planes = [p => vec2(p.z.mul(sx).negate(), p.y), p => vec2(p.x, p.z.mul(sy).negate()), p => vec2(p.x.mul(sz), p.y)];
  const read = plane => {
    const uv = plane(P).mul(k), t = tex.isTextureNode ? tex.sample(uv) : texture(tex, uv);
    if (o.level != null) return t.level(node(o.level));
    if (o.grad) return t.grad(plane(o.grad[0]).mul(k), plane(o.grad[1]).mul(k));
    return t;
  };
  return { w, reads: planes.map(read) };
}

// A texture read along three axes and blended by the normal (world or object space).
export function triplanarSample(tex, { scale = 1, sharpness = 4, space = 'world', position = null, normal = null, level = null, grad = null } = {}) {
  const { w, reads } = triplanarReads('triplanarSample', tex, { scale, sharpness, space, position, normal, level, grad });
  return reads[0].mul(w.x).add(reads[1].mul(w.y)).add(reads[2].mul(w.z));
}

// A height read along three axes, as its surface gradient (each plane's own, blended), for perturbNormal.
export function triplanarGradient(tex, { height = t => t.r, result = 'view', scale = 1, sharpness = 4, space = 'world', position = null, normal = null, level = null, grad = null } = {}) {
  if (typeof height !== 'function') throw new Error('triplanarGradient: height must be a function texel => height');
  oneOf('triplanarGradient', 'result', result, ['view', 'world']);
  const { w, reads } = triplanarReads('triplanarGradient', tex, { scale, sharpness, space, position, normal, level, grad });
  // (the gradient is linear in the height's derivatives: the weighted sum of each plane's is the blend of their gradients)
  const h = reads.map(t => node(height(t)));
  const dhdx = dFdx(h[0]).mul(w.x).add(dFdx(h[1]).mul(w.y)).add(dFdx(h[2]).mul(w.z));
  const dhdy = dFdy(h[0]).mul(w.x).add(dFdy(h[1]).mul(w.y)).add(dFdy(h[2]).mul(w.z));
  return surfaceGradient(null, { space: result, dh: [dhdx, dhdy] });
}
