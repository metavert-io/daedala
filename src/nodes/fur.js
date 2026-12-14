// Fur for a page (three.js WebGPU, TSL; browser-safe): strands drawn on the GPU over a skinned body, and the light on
// hair.
//
// The light on hair (HairLightingModel): a strand is a thin tilted cylinder, so its highlights lie along it, not round a
// point. Marschner's three paths, as Kajiya and Kay's tangent model shifted by the cuticle's tilt:
//   R   (reflected off the surface): a white highlight, shifted toward the root;
//   TT  (through the hair and out the far side): the hair's own colour, deep and saturated, strongest with the light
//       behind the hair (the glow round a backlit coat, through ears, at the edges);
//   TRT (in, off the far wall and back out): a broader, coloured highlight shifted toward the tip;
// plus the light scattered many times among the hairs (a soft diffuse along the strand), all dimmed where the light has to
// pass through the coat to reach the hair (by the body's own turn from the light, softened, and by depth in the coat).
//
//   furRoots(pieces, { count, seed, groom, color, tip, extra, jitter, vary, guard, width }) -> data for furStrands (plain
//     JavaScript, no GPU: the strands sampled over any skinned mesh by area and density, in random order)
//     pieces: [{ positions, normals, indices (triangles), skinIndex, skinWeight (4 per vertex), and the grooming either as
//       maps per vertex: groom (4: the way the hair lies xyz + its length), lift (radians off the skin), density (relative),
//       color (3: linear rgb at the root), breath (0..1: how much the skin moves with the breath), hair (per triangle: 0 bare,
//       1 hair) -- or as fields: }]
//     groom(p, n, piece) -> { dir, length, lift, density } and color(p, n, piece) -> [r, g, b] | { root, tip }, used where a
//       piece has no map; tip(root, p, random) -> the tip's colour (default a little lighter than the root: sun-bleached
//       ends); extra: strands placed by hand (whiskers, a tuft): [{ p, n, d, length, lift, width, root, tip, bones,
//       weights, kind (1 whisker: straight, stiff) }]
//     jitter: how far a strand's direction wanders sideways (default 0.32); vary: its length's spread (0.22 either way);
//     guard: { share, factor } longer guard hairs among the rest; width: { min, max, perLength } at the root (metres);
//     clump: { size (m), pull (0..1), shade } hairs gathered into locks: each tip drawn toward its lock's centre, each lock
//     a shade lighter or darker (what makes a coat read as hair rather than a blur)
//     data: { count, root, normal, dir, shape, colorRoot, colorTip, skinIndex, skinWeight, breath } (four floats per strand
//       each but breath: root xyz + a random 0..1; the skin's normal; the way the hair lies (unit, along the skin) + its lift
//       off the skin (radians); length (m), width at the root (m), curl (-0.3..0.3), kind (0 hair, 1 whisker); colours
//       linear rgb; four bones and weights), as daedala/character/dog's dogFur makes it
//     skeleton: the three.js Skeleton the body is skinned with (its boneMatrices are read each frame); the mesh is drawn
//       at world positions less U.origin (put the mesh where the animal is, so transparent things sort right)
//     Each strand is a ribbon of `segments` turned to face the camera, tapering to its tip, never drawn thinner than about
//     a pixel (thinner ones are drawn a pixel wide and that much fainter: what a sub-pixel hair covers), its root on the
//     skin where its bones carry it, leaving at its lift and bending over along the way it lies, drooping a little under
//     its weight. The first n strands are an even sample of all of them: setCount(n) is the level of detail (the strands
//     are widened as they thin out, so the coat keeps its cover).
//     setCount(n, widen): the strands drawn (the first n) and how much wider (default: by how much fewer they are)
//     U: { origin (vec3), breath (m: how far the skin rises with the breath, times each strand's share), pixel (m per
//       pixel at a metre away: 2 tan(fov/2) / height in pixels), widen (>= 1), wind (vec3, m/s), time, clump (0..1: how
//       far the tips gather into their locks) }
//   furBaseMaterial({ occlusion }) -> a material for the skinned body under the fur: the coat's colour from the vertex
//     colours, lit as hair lying along the geometry's tangent (the grooming, which skinning turns with the body), deep in
//     the coat (occlusion: 0..1, default 0.45)
//   HairLightingModel, HairNodeMaterial: the model and a material class using it (hairTangent, hairNormal, hairDepth: view
//     space nodes and 0..1, 0 at the root)
import * as THREE from 'three/webgpu';
import { furRoots } from '../geo/fur.js';
export { furRoots };
import {
  Fn, float, vec3, vec4, attribute, uniform, referenceBuffer, cameraPosition, cameraViewMatrix, positionViewDirection, normalView, tangentView,
  diffuseColor, varying, varyingProperty, int, cos, sin, sqrt, asin, exp, pow, clamp, mix, smoothstep, normalize, cross, dot, max, min, select, abs, vertexColor, fract,
  floor, length, fwidth, positionGeometry, positionView,
} from 'three/tsl';

const TAU = Math.PI * 2;

// a normalised Gaussian
const gauss = (beta, x) => exp(x.mul(x).div(beta * beta * -2)).div(Math.sqrt(TAU) * beta);

export class HairLightingModel extends THREE.LightingModel {
  direct({ lightDirection, lightColor, reflectedLight }, builder) {
    const m = builder.material;
    const T = m.hairTangent ?? tangentView, N = m.hairNormal ?? normalView, depth = m.hairDepth ?? float(1);
    const V = positionViewDirection, L = lightDirection, base = diffuseColor.rgb;
    const sinI = clamp(dot(T, L), -0.999, 0.999), sinR = clamp(dot(T, V), -0.999, 0.999);
    // (the angles: exact, or 'fast': in sine space, the half angle's sine standing for the angle, which is within a few
    // per cent where the lobes are; no inverse trigonometry)
    const fast = m.hairShading !== 'full';
    const thI = fast ? sinI : asin(sinI), thR = fast ? sinR : asin(sinR), thH = thI.add(thR).mul(0.5), thD = thR.sub(thI).mul(0.5);
    const cosD = fast ? max(sqrt(max(float(1).sub(thD.mul(thD)), 0)), 0.55) : max(cos(thD), 0.55);
    // the azimuth between the light and the eye round the strand
    const Lp = normalize(L.sub(T.mul(sinI))), Vp = normalize(V.sub(T.mul(sinR))), cosPhi = clamp(dot(Lp, Vp), -1, 1);
    // the cuticle's tilt (about -7 degrees) and the lobes' widths: rough for animal hair
    const aR = -0.12, bR = 0.2;
    const MR = gauss(bR, thH.sub(aR)), MTT = gauss(bR * 0.5, thH.sub(-aR * 0.5)), MTRT = gauss(bR * 2, thH.sub(-aR * 1.5));
    const NR = sqrt(clamp(cosPhi.mul(0.5).add(0.5), 0, 1)).mul(0.25);
    const NTT = pow(clamp(cosPhi.mul(-0.5).add(0.5), 0, 1), 7);
    const absorbed = fast ? base.mul(base).mul(1.6).min(base) : pow(max(base, vec3(0.0005)), vec3(float(0.85).div(cosD)));
    const kk = sqrt(max(float(1).sub(sinI.mul(sinI)), 0));
    // light reaching the hair through the coat: the body's turn from the light (softened: light creeps round a furry body)
    // and how deep in the coat this part of the strand is
    const nl = dot(N, L), lit = smoothstep(-0.25, 0.45, nl), litBack = smoothstep(-0.6, 0.15, nl);
    const reach = mix(float(0.32), float(1), depth);
    const spec = MR.mul(NR).mul(0.06).mul(lit)
      .add(MTRT.mul(0.22).mul(lit).mul(base.mul(2.2).add(0.02)))
      .add(MTT.mul(NTT).mul(1.6).mul(litBack).mul(absorbed).mul(m.hairThin ?? float(1)));
    const diffuse = base.mul(kk.mul(0.55).add(0.25)).mul(lit).mul(1 / Math.PI);
    reflectedLight.directDiffuse.addAssign(diffuse.mul(lightColor).mul(reach));
    // (a hair seen end on shows little of its side: its highlights fade as the eye looks along it)
    const side = sqrt(max(float(1).sub(sinR.mul(sinR)), 0));
    reflectedLight.directSpecular.addAssign(spec.mul(kk).mul(side).div(cosD.mul(cosD)).mul(lightColor).mul(reach).mul(m.hairSpec ?? float(1)));
  }
  indirect(builder) {
    const { irradiance, reflectedLight } = builder.context, m = builder.material;
    const depth = m.hairDepth ?? float(1);
    reflectedLight.indirectDiffuse.addAssign(irradiance.mul(diffuseColor.rgb).mul(1 / Math.PI).mul(mix(float(0.35), float(1), depth)));
    // the sky's sheen: the surface highlight (R, colourless) from the light all round, a soft band across the hair where
    // the eye sees its side, not its end (what models a black coat in the sky's light, which has no colour of its own to
    // show)
    const T = m.hairTangent ?? tangentView, sinR = clamp(dot(T, positionViewDirection), -0.999, 0.999), side = sqrt(max(float(1).sub(sinR.mul(sinR)), 0));
    reflectedLight.indirectSpecular.addAssign(irradiance.mul(0.022).mul(side.mul(side)).mul(mix(float(0.4), float(1), depth)).mul(m.hairSpec ?? float(1)));
  }
}
export class HairNodeMaterial extends THREE.MeshStandardNodeMaterial {
  static get type() { return 'HairNodeMaterial'; }
  constructor(params) { super(params); this.hairTangent = null; this.hairNormal = null; this.hairDepth = null; this.hairThin = null; this.hairShading = 'fast'; this.hairSpec = null; }
  setupLightingModel() { return new HairLightingModel(); }
}

// the coat's own grain on the skin under the strands: fine streaks lying along the grooming (the geometry's tangent, in
// the bind pose, so they ride with the skin), each `size` across and broken every `length` along it, each a shade lighter
// or darker; a multiplier about 1 (1 +- contrast), faded to 1 where a streak is under about two pixels (no shimmer far off)
const hash3 = p => fract(sin(dot(p, vec3(127.1, 311.7, 74.7))).mul(43758.5453));
export function hairStreaks({ size = 0.0007, length: segment = 0.004, contrast = 0.4 } = {}) {
  const t = normalize(attribute('tangent', 'vec4').xyz), p = positionGeometry;
  const a = dot(p, t), cell = floor(p.sub(t.mul(a)).div(size)), h = hash3(cell);
  const seg = floor(a.div(segment).add(h.mul(13.7)));
  const v = hash3(cell.add(vec3(seg.mul(1.13), seg.mul(2.71), seg.mul(0.61))));
  const pixel = length(fwidth(positionView));
  const k = smoothstep(size * 2.5, size * 1.1, pixel);
  return v.sub(0.5).mul(contrast * 2).mul(k).add(1);
}
// the skinned body under the fur: the coat's colour, lit as hair along the grooming (the geometry's tangent); with
// `streaks` ({ size, length, contrast }: hairStreaks), the coat's grain drawn on it, in its colour and its sheen, so
// wherever the strands are sparse or very short the skin between them reads as more hair, not a bare surface
// (m.furShade: the grain's multiplier, for a caller that sets its own colorNode)
export function furBaseMaterial({ occlusion = 0.45, streaks = null } = {}) {
  const m = new HairNodeMaterial({ roughness: 1, metalness: 0 });
  const shade = streaks ? hairStreaks(streaks) : float(1);
  m.furShade = shade;
  m.colorNode = vec4(vertexColor().rgb.mul(0.6).mul(shade), 1);
  m.hairTangent = normalize(tangentView);
  m.hairDepth = float(occlusion);
  // (the skin under the coat is the coat's deep layer: it hardly shines; its grain's sheen broken with it)
  m.hairSpec = streaks ? shade.mul(shade).mul(0.25) : float(0.25);
  return m;
}

// the strands
export function furStrands({ data, skeleton, segments = 3, maxCount = data.count, shadows = false, shading = 'fast' }) {
  const S = segments, VPS = (S + 1) * 2, n = Math.min(maxCount, data.count);
  // the template: (side -1 | 1, s 0..1 along the strand), a triangle strip as triangles
  const pos = new Float32Array(VPS * 3), idx = [];
  for (let r = 0; r <= S; r++) for (let k = 0; k < 2; k++) { const v = r * 2 + k; pos[v * 3] = k ? 1 : -1; pos[v * 3 + 1] = r / S; }
  for (let r = 0; r < S; r++) { const a = r * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(VPS * 3).fill(0).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  g.setIndex(idx);
  // the strands' data in one interleaved buffer (nine vec4s each: a pipeline takes only a few vertex buffers)
  const F = 36, buf = new Float32Array(n * F);
  for (let i = 0; i < n; i++) {
    const o = i * F, put = (src, k, size = 4) => { for (let j = 0; j < size; j++) buf[o + k * 4 + j] = src[i * size + j]; };
    put(data.root, 0); put(data.normal, 1); buf[o + 7] = data.breath[i]; put(data.dir, 2); put(data.shape, 3);
    put(data.colorRoot, 4); put(data.colorTip, 5); put(data.skinIndex, 6); put(data.skinWeight, 7); if (data.clump) put(data.clump, 8);
  }
  const ib = new THREE.InstancedInterleavedBuffer(buf, F);
  ['fRoot', 'fNormal', 'fDir', 'fShape', 'fColRoot', 'fColTip', 'fSkinIndex', 'fSkinWeight', 'fClump'].forEach((name, k) => g.setAttribute(name, new THREE.InterleavedBufferAttribute(ib, 4, k * 4)));
  g.instanceCount = n;
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);

  const U = { origin: uniform(new THREE.Vector3()), breath: uniform(0), pixel: uniform(0.0012), widen: uniform(1), wind: uniform(new THREE.Vector3()), time: uniform(0), clump: uniform(1) };
  const bones = referenceBuffer('skeleton.boneMatrices', 'mat4', skeleton.bones.length);
  const m = new HairNodeMaterial({ roughness: 1, metalness: 0, transparent: true, depthWrite: false, side: THREE.DoubleSide });
  const aT = attribute('position', 'vec3'), side = aT.x, s = aT.y;
  const root = attribute('fRoot', 'vec4'), nrm = attribute('fNormal', 'vec4'), dir = attribute('fDir', 'vec4'), shape = attribute('fShape', 'vec4');
  const si = attribute('fSkinIndex', 'vec4'), sw = attribute('fSkinWeight', 'vec4'), br = nrm.w;
  const L = shape.x, W0 = shape.y, curl = shape.z, kind = shape.w, lift = dir.w, rnd = root.w;

  // the strand in the body's rest frame: leaving the skin at its lift, bending over toward the way it lies, curling a
  // little sideways; a whisker stays nearly straight
  const n0 = nrm.xyz, d0 = dir.xyz, b0 = normalize(cross(n0, d0));
  const whisker = kind.greaterThan(0.5);
  const bend = select(whisker, float(0.15), float(0.75));
  const ang0 = lift, ang1 = lift.mul(float(1).sub(bend));
  // the point and the tangent at s along a quadratic Bezier from the root, its handle half way out at the leaving angle
  const h = d0.mul(cos(ang0)).add(n0.mul(sin(ang0))).mul(L.mul(0.5));
  const e = d0.mul(cos(ang1)).add(n0.mul(sin(ang1))).mul(L).add(b0.mul(curl.mul(L).mul(0.35))).add(attribute('fClump', 'vec4').xyz.mul(U.clump));
  const restAt = sv => h.mul(sv.mul(float(1).sub(sv)).mul(2)).add(e.mul(sv.mul(sv)));
  const restTan = sv => h.mul(float(1).sub(sv).mul(2)).add(e.sub(h).mul(sv.mul(2)));
  const p0 = root.xyz.add(n0.mul(br.mul(U.breath)));
  const skin = (v, w) => {
    const v4 = vec4(v, w);
    return bones.element(int(si.x)).mul(v4).mul(sw.x).add(bones.element(int(si.y)).mul(v4).mul(sw.y)).add(bones.element(int(si.z)).mul(v4).mul(sw.z)).add(bones.element(int(si.w)).mul(v4).mul(sw.w)).xyz;
  };
  const vs = Fn(() => {
    const pW = skin(p0.add(restAt(s)), 1).toVar();
    const tW = normalize(skin(restTan(max(s, 0.02)), 0)).toVar();
    const nW = normalize(skin(n0, 0));
    // its weight: long hair droops (in the world), and the breeze stirs the tips
    const droop = select(whisker, float(0), L.mul(L).mul(5.5).min(0.5)).mul(s.mul(s));
    const sway = U.wind.mul(L.mul(s.mul(s)).mul(0.006).mul(sin(U.time.mul(3.1).add(rnd.mul(40))).mul(0.5).add(0.7)));
    pW.addAssign(vec3(0, droop.mul(L).negate(), 0).add(sway));
    // a ribbon facing the camera, never thinner than a pixel and its share fainter then
    const toCam = cameraPosition.sub(pW), dCam = toCam.length();
    const across = normalize(cross(tW, toCam.div(dCam)));
    const taper = select(whisker, float(1).sub(s.mul(0.85)), pow(float(1).sub(s), 0.8).mul(0.9).add(0.1).mul(float(1).sub(s.mul(0.1))));
    // (a strand on the far side of the body, its root's skin turned well away from the eye, is hidden: drawn as nothing)
    const facing = dot(nW, toCam.div(dCam));
    const width = W0.mul(taper).mul(U.widen).mul(select(facing.lessThan(-0.3), float(0), float(1)));
    const minW = U.pixel.mul(dCam).mul(0.85);
    const drawn = select(width.greaterThan(0), max(width, minW), float(0));
    pW.addAssign(across.mul(drawn.mul(0.5).mul(side)));
    varyingCover.assign(clamp(width.div(max(drawn, 1e-9)), 0, 1));
    varyingTan.assign(tW); varyingNrm.assign(nW);
    return pW.sub(U.origin);
  });
  const varyingCover = varyingProperty('float', 'vFurCover'), varyingTan = varyingProperty('vec3', 'vFurTan'), varyingNrm = varyingProperty('vec3', 'vFurNrm');
  m.positionNode = vs();
  const sv = varying(s, 'vFurS'), sideV = varying(side, 'vFurSide');
  const colRoot = varying(attribute('fColRoot', 'vec4').xyz, 'vFurColR'), colTip = varying(attribute('fColTip', 'vec4').xyz, 'vFurColT');
  const kindV = varying(kind, 'vFurKind');
  m.colorNode = vec4(mix(colRoot, colTip, pow(sv, 1.4)), 1);
  const toView = v => normalize(cameraViewMatrix.mul(vec4(v, 0)).xyz);
  m.hairTangent = toView(varyingTan);
  m.hairNormal = toView(varyingNrm);
  m.normalNode = m.hairNormal;
  // deep in the coat near the root (light and sky reach it less), out in the open at the tip
  m.hairDepth = select(kindV.greaterThan(0.5), float(1), smoothstep(0.0, 0.85, sv).mul(0.85).add(0.15));
  m.hairThin = mix(float(0.6), float(1.4), sv);
  // the coverage: the ribbon's soft edges, the share of a pixel a thin hair covers, fading at the very tip
  const edge = float(1).sub(abs(sideV)).mul(2.2).clamp(0, 1);
  m.opacityNode = varyingCover.mul(edge).mul(float(1).sub(smoothstep(0.82, 1, sv)).mul(0.85).add(0.15)).mul(select(kindV.greaterThan(0.5), float(0.85), float(1)));
  // (no alpha test: a discard would turn off the early depth test, and every strand hidden behind the body would be shaded)

  const mesh = new THREE.Mesh(g, m);
  mesh.skeleton = skeleton;   // (what the bone matrices are read from)
  // (strands take no shadow maps by default: their self-shadowing is the body's turn from the light and their depth in the
  // coat, and a shadow map's lookups for each light are most of what a strand's pixel would cost)
  m.hairShading = shading;
  mesh.frustumCulled = false; mesh.castShadow = false; mesh.receiveShadow = !!shadows; mesh.renderOrder = 2;
  return {
    mesh, material: m, U, count: n,
    // (widened by how much fewer they are, to keep the coat's cover far off; `widen` overrides it: 1 close up, where the
    // strands are wider than a pixel and fewer of them should mean less cover, and less to shade)
    setCount(k, widen = null) { g.instanceCount = Math.max(0, Math.min(n, Math.round(k))); U.widen.value = widen ?? Math.min(3, Math.sqrt(n / Math.max(1, g.instanceCount)) * 0.85 + 0.15); },
  };
}
