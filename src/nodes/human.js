// Materials for people in a page (three.js WebGPU, TSL; browser-safe): skin whose light is scattered under it (close up:
// pre-integrated from skin's measured diffusion profile over the surface's curvature, red reaching furthest; further off a
// wrapped, red-shifted diffuse) and through thin parts lit from behind (ears, fingers, the nose's wings), with the measured
// two-lobe specular by region, pores and fine stubble; cloth by its weave (canvas duck,
// flannel in a plaid, denim, leather, felt, twill; a wetsuit's neoprene, lycra, boardshorts' polyester; any of them wet) over a
// garment's own folds; hair cards (wet too); eyes; brows and lashes.
//
//   import { skinMaterial, clothMaterial, hairMaterial, eyeMaterial, cardMaterial, teethMaterial } from 'daedala/nodes/human';
//   skinMaterial({ map, tint, stubble, thin, wet })     map: the skin's colour texture; thin: a node 0..1 (1 thin: ears,
//                                                fingers); wet: 0..1 (a film of water over it, beading)
//   clothMaterial({ map, normalMap, aoMap, looks: [{ look, tint, pattern }], garment, uvScale })
//      garment: a node giving the look's index per vertex (several garments in one mesh); uvScale: metres per uv unit,
//      so a weave or a check has its real size
//   hairMaterial({ map, tint }), eyeMaterial({ map }), cardMaterial({ map, tint }), teethMaterial({ map })
// SkinNodeMaterial is the material class (MeshPhysicalNodeMaterial with `wrapNode`, `scatterColorNode`,
// `translucencyNode` and `thinNode`; close up `scatterTable`, `curvatureNode`, `transmitNode`, `oilNode`,
// `oilRoughnessNode`, `f0Node`). skinScatter, preintegratedSkin, skinCurvature and the measured constants (SKIN_PROFILE,
// SKIN_SPECULAR, SKIN_IOR, SKIN_SIGMA_TR) are below.
import { MeshPhysicalNodeMaterial, PhysicalLightingModel, MeshStandardNodeMaterial, AdditiveBlending, DoubleSide, DataTexture, DataUtils, RGBAFormat, HalfFloatType, LinearFilter } from 'three/webgpu';
import {
  float, vec2, vec3, vec4, uv, texture, normalView, positionViewDirection, diffuseColor, positionLocal, mix, smoothstep, clamp, fract, floor,
  abs, sin, max, min, dot, step, fwidth, attribute, select, luminance, normalize, length, cos, pow, Fn, positionView, positionGeometry,
  normalGeometry, faceDirection, normalMap as normalMapNode, uniformArray, int, exp, atan, sqrt, normalViewGeometry, specularColor, BRDF_GGX,
  modelViewMatrix, tangentLocal, normalWorld, positionWorld, varying,
} from 'three/tsl';

// ---- skin's measured optics

// The diffusion profile of skin as a sum of six Gaussians (d'Eon & Luebke 2007, "Advanced Techniques for Realistic Real-Time
// Skin Rendering", GPU Gems 3 ch. 14, after Donner & Jensen 2005's three-layer fit): [variance (mm^2), weight R, G, B]. Red
// light travels furthest under the skin, blue least.
export const SKIN_PROFILE = [[0.0064, [0.233, 0.455, 0.649]], [0.0484, [0.1, 0.336, 0.344]], [0.187, [0.118, 0.198, 0]],
  [0.567, [0.113, 0.007, 0.007]], [1.99, [0.358, 0.004, 0]], [7.41, [0.078, 0, 0]]];
// The face's specular by region (Weyrich et al. 2006, "Analysis of Human Faces using a Measurement-Based Skin Reflectance
// Model", fig. 15: the mean over 149 faces of a Torrance-Sparrow lobe's Beckmann slope m and its strength rho). The nose is
// sharpest and strongest (sebum, no fine wrinkles), then the eyelids and the forehead; the cheeks and the chin duller.
// `body` (arms, neck, hands) is not in the measurement: a little rougher than the cheeks.
export const SKIN_SPECULAR = { nose: [0.234, 0.3], eyelids: [0.263, 0.29], forehead: [0.269, 0.27], cheeks: [0.271, 0.23],
  beard: [0.281, 0.2], lips: [0.284, 0.29], chin: [0.288, 0.23], body: [0.3, 0.22] };
// skin's index of refraction, 1.4: a Fresnel reflectance at normal incidence of 0.028 (d'Eon & Luebke 2007)
export const SKIN_IOR = 1.4;
// skin's transport per colour (Weyrich et al. 2006: the cheek's measured sigma_tr, 1/mm): what comes through a thin part
export const SKIN_SIGMA_TR = [0.557, 0.975, 1.549];

// Light scattered under curved skin, pre-integrated (Penner & Borshukov 2011, "Pre-Integrated Skin Shading", GPU Pro 2):
// the diffuse a point receives is its neighbours' cos-lit light weighted by the diffusion profile, integrated round a ring
// of the surface's radius r = 1/curvature (arc length s, chord 2 r sin(s / 2r)), normalised by the profile's own weight.
// Flat skin (curvature 0) is Lambert's cosine exactly; the more curved, the further each colour's light reaches past the
// terminator (red most), and the less it fills the lit side's peak: the total over the ring stays the same.
//   skinScatter(theta, k, profile?, scale?) -> [r, g, b]   theta: the angle from the normal to the light (rad); k: 1/mm
//   preintegratedSkin({ angles, rows, maxCurvature, profile, scale }) -> { data (rgba Float32Array, rows x angles), angles,
//     rows, maxCurvature }: x = N.L from -1 to 1, y = sqrt(k / maxCurvature) from 0 to 1
//   scale: the profile's radii scaled (1 is d'Eon's; a darker skin, whose melanin absorbs more, reaches a little less far)
export function skinScatter(theta, k, profile = SKIN_PROFILE, scale = 1) {
  if (!(k > 0)) { const c = Math.max(0, Math.cos(theta)); return [c, c, c]; }
  const r = 1 / k, out = [0, 0, 0], wsum = [0, 0, 0];
  for (const [v0, w] of profile) {
    const v = v0 * scale * scale, sg = Math.sqrt(v), L = Math.min(Math.PI * r, 8 * sg), n = 48, ds = L / n, norm = 1 / Math.sqrt(2 * Math.PI * v);
    let A = 0, B = 0;
    for (let j = -n; j <= n; j++) {
      const s = j * ds, d = 2 * r * Math.sin(Math.abs(s) / (2 * r)), G = norm * Math.exp(-d * d / (2 * v)) * ds * (Math.abs(j) === n ? 0.5 : 1);
      A += G; B += G * Math.max(0, Math.cos(theta + s / r));
    }
    for (let c = 0; c < 3; c++) { out[c] += w[c] * B; wsum[c] += w[c] * A; }
  }
  return out.map((x, c) => (wsum[c] > 0 ? x / wsum[c] : Math.max(0, Math.cos(theta))));
}
export function preintegratedSkin({ angles = 64, rows = 32, maxCurvature = 0.5, profile = SKIN_PROFILE, scale = 1 } = {}) {
  const data = new Float32Array(angles * rows * 4);
  for (let j = 0; j < rows; j++) {
    const u = j / (rows - 1), k = u * u * maxCurvature;
    for (let i = 0; i < angles; i++) {
      const nl = -1 + (2 * i) / (angles - 1), D = skinScatter(Math.acos(nl), k, profile, scale), o = (j * angles + i) * 4;
      data[o] = D[0]; data[o + 1] = D[1]; data[o + 2] = D[2]; data[o + 3] = 1;
    }
  }
  return { data, angles, rows, maxCurvature };
}
// the table as a texture, one per profile scale (half floats: filterable on every GPU)
const skinLuts = new Map();
function skinLutTexture(scale = 1) {
  const key = Math.round(scale * 100);
  if (!skinLuts.has(key)) {
    const T = preintegratedSkin({ scale: key / 100 }), h = new Uint16Array(T.data.length);
    for (let i = 0; i < h.length; i++) h[i] = DataUtils.toHalfFloat(T.data[i]);
    const t = new DataTexture(h, T.angles, T.rows, RGBAFormat, HalfFloatType);
    t.minFilter = t.magFilter = LinearFilter; t.generateMipmaps = false; t.needsUpdate = true;
    skinLuts.set(key, { tex: t, angles: T.angles, rows: T.rows, maxCurvature: T.maxCurvature });
  }
  return skinLuts.get(key);
}

// How curved the skin is at each vertex (1/m, unsigned): the mean over its edges of the normal's turn per length along
// them, (n_i - n_j).(p_i - p_j) / |p_i - p_j|^2 (1/R on a sphere of radius R, 0 on a plane), then averaged once with its
// neighbours. For the scattering's reach: give it to skinMaterial as a per-vertex attribute (`curvature`).
//   skinCurvature(positions, normals, index) -> Float32Array (one per vertex)
export function skinCurvature(positions, normals, index) {
  const n = positions.length / 3, sum = new Float64Array(n), cnt = new Float64Array(n), P = positions, N = normals;
  const edge = (a, b) => {
    const dx = P[a * 3] - P[b * 3], dy = P[a * 3 + 1] - P[b * 3 + 1], dz = P[a * 3 + 2] - P[b * 3 + 2], l2 = dx * dx + dy * dy + dz * dz;
    if (!(l2 > 1e-14)) return;
    const k = Math.abs(((N[a * 3] - N[b * 3]) * dx + (N[a * 3 + 1] - N[b * 3 + 1]) * dy + (N[a * 3 + 2] - N[b * 3 + 2]) * dz) / l2);
    sum[a] += k; cnt[a]++; sum[b] += k; cnt[b]++;
  };
  for (let t = 0; t < index.length; t += 3) { edge(index[t], index[t + 1]); edge(index[t + 1], index[t + 2]); edge(index[t + 2], index[t]); }
  const k0 = Float64Array.from(sum, (s, i) => (cnt[i] ? s / cnt[i] : 0)), acc = Float64Array.from(k0), m = Float64Array.from(cnt, () => 1);
  for (let t = 0; t < index.length; t += 3) for (const [a, b] of [[index[t], index[t + 1]], [index[t + 1], index[t + 2]], [index[t + 2], index[t]]]) { acc[a] += k0[b] * 0.5; m[a] += 0.5; acc[b] += k0[a] * 0.5; m[b] += 0.5; }
  return Float32Array.from(acc, (v, i) => v / m[i]);
}

// How much the blood's colour shows in the flushed parts (cheeks, nose, ears, knuckles), by skin type (Fitzpatrick 1..6):
// melanin hides it (Tsumura et al. 2003: the two chromophores add independently in optical density; Donner & Jensen
// 2006's melanin fractions run 0 to 0.5). Type II (and no type given) is the skin as drawn.
//   skinFlush(skinType, blood = 1) -> a factor on the flush's strength
export function skinFlush(skinType = null, blood = 1) {
  const melanin = skinType == null ? 0.05 : [0.02, 0.05, 0.1, 0.18, 0.3, 0.45][Math.max(0, Math.min(5, Math.round(skinType) - 1))];
  return blood * Math.exp(-3 * (melanin - 0.05));
}

class SkinLightingModel extends PhysicalLightingModel {
  direct({ lightDirection, lightColor, reflectedLight }, builder) {
    const m = builder.material;
    if (m.scatterTable) {
      // light scattered under the skin, pre-integrated over the surface's curvature, by colour. Each colour sees the skin's
      // relief as far as it travels: red (furthest) the mesh's own normal with the pores averaged away, blue the detailed one.
      // What is added here is that diffuse less the plain Lambert the physical model adds below (with the detailed normal)
      const L = lightDirection, Nb = normalView, Ns = normalViewGeometry, lut = m.scatterTable, u = m.curvatureNode;
      const at = nl => { const x = nl.mul(0.5).add(0.5).mul((lut.angles - 1) / lut.angles).add(0.5 / lut.angles), y = u.mul((lut.rows - 1) / lut.rows).add(0.5 / lut.rows); return texture(lut.tex, vec2(x, y)); };
      const nr = mix(Nb, Ns, 0.85).normalize().dot(L), ng = mix(Nb, Ns, 0.4).normalize().dot(L), nb = Nb.dot(L);
      const D = vec3(at(nr).r, at(ng).g, at(nb).b);
      reflectedLight.directDiffuse.addAssign(D.sub(nb.clamp()).mul(lightColor).mul(diffuseColor.rgb).mul(1 / Math.PI));
      if (m.thinNode) {
        // through thin parts lit from behind (ears, the nose's wings, fingers): what survives the skin's thickness, by colour
        // (diffusion's exp(-sigma_tr d), Weyrich's measured sigma_tr), lit as Jimenez et al. 2010 light it: by how far the
        // light is behind the surface, wrapped (0.3 + L.-N)
        const th = m.thinNode, d = mix(float(45), float(8), th).sub(smoothstep(0.96, 1, th).mul(4));
        const T = exp(m.transmitNode.mul(d).negate()).mul(smoothstep(0.5, 0.9, th));
        const back = Ns.dot(L).negate().add(0.3).clamp();
        reflectedLight.directDiffuse.addAssign(T.mul(back).mul(lightColor).mul(m.translucencyNode).mul(diffuseColor.rgb));
      }
      if (m.oilNode) {
        // the second, sharper lobe of skin's specular (two lobes: Kelemen & Szirmay-Kalos 2001, d'Eon & Luebke 2007): its
        // share of the reflectance (f0 and f90 alike), more where the skin is oily (the forehead and nose) or wet (the lips)
        const spec = BRDF_GGX({ lightDirection: L, f0: vec3(m.oilNode.mul(m.f0Node)), f90: m.oilNode, roughness: m.oilRoughnessNode });
        reflectedLight.directSpecular.addAssign(Nb.dot(L).clamp().mul(lightColor).mul(spec));
      }
    } else if (m.wrapNode) {
      // light scattered under the skin reaches past the terminator, reddened (wrap lighting with a scatter colour)
      const nl = normalView.dot(lightDirection), w = m.wrapNode;
      const wrapped = nl.add(w).div(w.add(1)).clamp(), extra = wrapped.sub(nl.clamp()).max(0);
      reflectedLight.directDiffuse.addAssign(extra.mul(lightColor).mul(diffuseColor.rgb).mul(m.scatterColorNode).mul(1 / Math.PI));
      if (m.translucencyNode) {
        // through thin parts lit from behind
        const h = lightDirection.add(normalView.mul(0.25)).normalize();
        const back = positionViewDirection.dot(h.negate()).clamp().pow(3);
        const thin = m.thinNode ?? float(0.3);
        reflectedLight.directDiffuse.addAssign(back.mul(thin).mul(m.translucencyNode).mul(lightColor).mul(m.scatterColorNode).mul(diffuseColor.rgb));
      }
    }
    super.direct({ lightDirection, lightColor, reflectedLight }, builder);
  }
}
export class SkinNodeMaterial extends MeshPhysicalNodeMaterial {
  static get type() { return 'SkinNodeMaterial'; }
  constructor(params) {
    super(params);
    this.wrapNode = float(0.42);
    this.scatterColorNode = vec3(0.9, 0.3, 0.16);
    this.translucencyNode = float(0.6);
    this.thinNode = null;
    // (the close-up model: the pre-integrated scattering table ({ tex, angles, rows, maxCurvature }), the curvature's place
    // in it (0..1), the transport through thin parts by colour (1/mm), the sharper lobe's share and roughness, the
    // reflectance at normal incidence)
    this.scatterTable = null;
    this.curvatureNode = float(0);
    this.transmitNode = vec3(...SKIN_SIGMA_TR);
    this.oilNode = null;
    this.oilRoughnessNode = float(0.22);
    this.f0Node = float(((SKIN_IOR - 1) / (SKIN_IOR + 1)) ** 2);
  }
  setupLightingModel() { return new SkinLightingModel(this.useClearcoat, this.useSheen, this.useIridescence, this.useAnisotropy, this.useTransmission, this.useDispersion); }
}

// value noise in 3D (cheap; for pores, weave irregularity)
// (a hash without sine (after Hoskins): its input folded by fract first, so large coordinates (a pore's cell number, a
// fine weave's) stay well mixed in 32-bit floats, where sin of a large number repeats in bands)
const hash3 = p => { const q = fract(p.mul(vec3(0.1031, 0.103, 0.0973))), r = q.add(dot(q, q.yxz.add(33.33))); return fract(r.x.add(r.y).mul(r.z)); };
const hash3v = c => vec3(hash3(c), hash3(c.add(17.13)), hash3(c.add(31.71)));
const vnoise = Fn(([p]) => {
  const i = floor(p), f = fract(p), u = f.mul(f).mul(float(3).sub(f.mul(2)));
  const n = (x, y, z) => hash3(i.add(vec3(x, y, z)));
  return mix(mix(mix(n(0, 0, 0), n(1, 0, 0), u.x), mix(n(0, 1, 0), n(1, 1, 0), u.x), u.y), mix(mix(n(0, 0, 1), n(1, 0, 1), u.x), mix(n(0, 1, 1), n(1, 1, 1), u.x), u.y), u.z);
});
// fades a fine detail out where it would be finer than a pixel or two
const fade = (scaleNode, p) => float(1).sub(smoothstep(0.25, 0.7, fwidth(p).length().mul(scaleNode)));
const CORNERS = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
// cellular features: the nearest of the jittered points in the eight cells round q (q in cells): its distance (cells)
// and its own random number
const cellNearest = q => {
  const b = floor(q.sub(0.5)); let d = float(9), id = float(0);
  for (const o of CORNERS) { const c = b.add(vec3(...o)), dd = length(q.sub(c.add(hash3v(c).mul(0.7).add(0.15)))); id = select(dd.lessThan(d), hash3(c.add(5.3)), id); d = min(d, dd); }
  return { d, id };
};
// short hairs, one a cell, each from its cell's point along `dir` for `len` m: how much of the pixel they cover (drawn
// at their width where a pixel is finer than them, as their mean cover where it is coarser)
const shortHairs = (p, size, len, width, dir) => {
  const q = p.div(size), b = floor(q.sub(0.5)); let d = float(9);
  for (const o of CORNERS) {
    const c = b.add(vec3(...o)), a = c.add(hash3v(c).mul(0.7).add(0.15)).mul(size), r = hash3(c.add(9.1));
    const dd = dir.add(vec3(r.sub(0.5).mul(0.5), 0, hash3(c.add(2.2)).sub(0.5).mul(0.4))).normalize(), L = r.mul(0.5).add(0.75).mul(len);
    const t = p.sub(a).dot(dd).clamp(0, L); d = min(d, length(p.sub(a.add(dd.mul(t)))));
  }
  const pw = fwidth(p).length().max(1e-7), cover = clamp(float(width).div(pw), 0, 1);
  const line = cover.mul(float(1).sub(smoothstep(float(width * 0.5), max(pw, width).mul(0.75).add(width * 0.5), d)));
  const mean = float(Math.min(1, (len * width) / (size * size)));
  return mix(line, mean, smoothstep(size * 0.6, size * 1.6, pw));
};

// ---- relief as shading: a height field (metres) turned into the normal it gives (Mikkelsen's surface gradient: the
// height's change across the pixel against the surface's), on top of a base normal (a normal map's, or the mesh's)
/** Water on a body just out of it (0..1 of it, over a surface that holds `hold` of it): a clear coat of water, not of varnish.
 *  Its reflectance at normal incidence is water's, 0.0204 (n 1.333), against the 0.04 a clear coat is given; it lies in beads
 *  a few millimetres across and in runs down the limbs with thin film between (chosen), and its own surface bulges there, so
 *  the light comes off it in small sharp points and lines rather than one broad sheen; where they are finer than a pixel their
 *  slopes widen the highlight instead. In the body's own space, so it rides with the skin. -> { coat, rough, normal }
 *  between (0..1): the thin film's share of the water between beads and runs (0.35 on skin; none on cloth, which drinks it).
 *  Beads and runs finer than a pixel go over to their mean (0.12, 0.1 of the surface), so none of them flickers far off. */
const WATER_COAT = 0.0204 / 0.04;
function waterFilm(wet, hold, between = float(0.35)) {
  const p = positionLocal, px = length(fwidth(p)), fine = smoothstep(0.004, 0.0012, px);
  const beads = mix(float(0.12), smoothstep(0.56, 0.8, vnoise(p.mul(230))), fine), runs = mix(float(0.1), smoothstep(0.6, 0.78, vnoise(p.mul(vec3(75, 9, 75)))), smoothstep(0.012, 0.004, px)), there = max(beads.mul(0.9), runs);
  const height = beads.mul(0.0007).add(runs.mul(0.0006));
  return { coat: wet.mul(hold).mul(WATER_COAT).mul(mix(between, float(1), there)), rough: mix(float(0.3), float(0.05), fine.mul(there.mul(0.7).add(0.3))), normal: bumpNormal(height.mul(fine), normalView) };
}
export const bumpNormal = Fn(([h, N]) => {
  const sx = positionView.dFdx(), sy = positionView.dFdy();
  const R1 = sy.cross(N), R2 = N.cross(sx), det = sx.dot(R1).mul(faceDirection);
  const g = det.sign().mul(R1.mul(h.dFdx()).add(R2.mul(h.dFdy())));
  return det.abs().mul(N).sub(g).normalize();
});
// a soft ellipsoid's inside (1 at its centre, 0 past its radii), in the mesh's rest space
const blob = (p, c, r, e = 0.55) => float(1).sub(smoothstep(e, 1, length(p.sub(vec3(...c)).div(vec3(...r)))));
// a crease (1 on it, falling off over w) along the segment a-b
const crease = (p, a, b, w) => {
  const A = vec3(...a), ab = vec3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), L2 = ab.dot(ab);
  const u = p.sub(A).dot(ab).div(L2).clamp(0, 1), d = length(p.sub(A.add(ab.mul(u))));
  return { line: exp(d.div(w).pow(2).negate()), u };
};

// skin. With `face` (faceLandmarks from daedala/character/face: eyes, nose, mouth and its corners, chin, ears, brow, in
// the mesh's rest space) the face gets its own detail: pores as pits (largest on the nose, fine on the forehead) that break
// up its highlights; lines by `age` (0..1, as MakeHuman's: 0.5 is 25 years, 1 is 90) across the forehead, crow's feet at
// the eyes' outer corners, the folds from the nose's wings to the mouth's corners; warmer nose, cheeks and ears; darker
// under the eyes; lips of their own (redder, finely and unevenly lined, a paler rim, wet); the mouth's inside dark; the
// tear ducts pink and the lower lids' rims wet; the highlights by region (an oily forehead and nose, matte cheeks).
// Options, each off unless given:
//   subsurface: true (or { radius }: the diffusion profile's radii scaled, 1 is skin's measured): the close-up model.
//     The diffuse pre-integrated over the surface's curvature from skin's diffusion profile (d'Eon & Luebke's six
//     Gaussians; Penner & Borshukov's pre-integration): Lambert's energy, moved past the terminator by colour, red
//     furthest, more round a tighter curve (the nose, the ears, the fingers), each colour seeing the relief as far as it
//     travels (red the mesh's normal, blue the pores). Light through thin parts (`thin`) by their thickness, by colour.
//     The specular as measured on faces (Weyrich et al. 2006): Fresnel 0.028 at normal incidence, roughness and strength
//     by region (the nose sharpest and strongest, then the eyelids and the forehead; the cheeks and the chin duller), in
//     two lobes (the broad one 1.3 times the measured roughness, a sharper one 0.75 times with a share of 0.15, more
//     where oily or wet), dimmed in the pores, lines and creases, widened where they are finer than a pixel (no
//     sparkle at a distance). The fine hairs' sheen at grazing angles.
//   curvature: a float node, the skin's curvature (1/m) per vertex (skinCurvature from the mesh, as an attribute); else
//     it is estimated from the pixel's derivatives
//   skinType: 1..6 (Fitzpatrick; none: the flush as drawn): its melanin hides the blood's colour (the flushed cheeks,
//     nose, ears, knuckles fainter on darker skin than type II); blood (default 1): how much the blood shows there
//   vellus: 0..1, the fine hairs' sheen (default 0.45 less 0.25 x male); none on the lips, the palms, the nails or
//     where a beard is
//   freckles 0..1: freckles over the nose and cheeks (and fainter on the forehead); marks: [{ at: [x, y, z] (rest space,
//     on the skin), r (m), kind: 'mole' | 'spot' }]
//   beard: { amount 0..1, length (m, the hairs' length: 0.0012 is three or four days), colour }: with `face`, a short
//     beard's hairs and shadow over the jaw, chin, upper lip, the cheeks below their line and under the jaw, in front of
//     the ears (the same every frame)
//   hands: a vec4 node from character/skinmap's handCoords ([along, across, dorsal, finger]): nails with their lunulae
//     and free edges, the knuckles' creases, the palm's and fingers' creases, tendons and veins over the back of the
//     hand, redder fingertips and palms
//   debug: 'beard' | 'hands' | 'pores' | 'regions' shows that mask in place of the skin
export function skinMaterial({ map, tint = [1, 1, 1], stubble = 0, thin = null, roughness = 0.52, face = null, age = 0.5, male = 0.5, subsurface = false, freckles = 0, marks = null, beard = null, hands = null, curvature = null, skinType = null, blood = 1, vellus = null, debug = null, wet = 0 } = {}) {
  const m = new SkinNodeMaterial();
  const uvn = uv(), base = texture(map, uvn).rgb.mul(vec3(...tint));
  // pores and fine unevenness, in the body's own space (1 mm and 5 mm), fading with distance
  const p = positionLocal;
  const pores = vnoise(p.mul(900)), blotch = vnoise(p.mul(140));
  const f = fade(float(900), p);
  let col = base.mul(float(0.96).add(blotch.mul(0.06))).mul(float(1).sub(pores.mul(0.05).mul(f)));
  if (stubble > 0 && !(face && beard)) {
    // a few days' stubble where the skin texture is already shadowed by the beard (its darker, greyer jaw and lip)
    const beardT = smoothstep(0.02, 0.09, base.r.sub(base.b).negate().add(0.32).sub(luminance(base).mul(0.5))).mul(stubble);
    const dots = step(0.62, vnoise(p.mul(2200))).mul(f);
    col = mix(col, col.mul(0.72), beardT.mul(dots.mul(0.6).add(0.25)));
  }
  let rough = float(roughness).add(pores.sub(0.5).mul(0.12)).add(blotch.sub(0.5).mul(0.08));
  const g = positionGeometry, close = !!(subsurface || hands);
  let h = float(0), spec = float(0.5), oil = float(0.12), coat = float(0), dbg = null;
  // (close up: `spec` is the specular's strength, 1 for bare skin, less in a cavity; `oil` the sharper lobe's share; `cav`
  // how deep in a pore, a line or a crease, for the specular's occlusion; `mR` the face's measured roughness by region
  // (Beckmann m), `rho` its strength; `sheenAmt` the fine hairs' sheen by region)
  let cav = float(0), mR = float(SKIN_SPECULAR.body[0]), rho = float(SKIN_SPECULAR.body[1]), sheenAmt = float(1), poreFade = float(1), solid = float(1);
  const flush = skinFlush(skinType, blood);
  if (close) { spec = float(1); oil = float(0.15); }
  if (close) {
    // pores as pits over all the skin (finer where there is no face to place them), and the skin's fine cross-hatched
    // grain; both dull the highlight where they are
    const cg = cellNearest(g.div(0.00072)), pit = float(1).sub(smoothstep(0.08, 0.2, cg.d)).mul(fade(float(1 / 0.00072), g));
    const grain = vnoise(g.mul(vec3(2600, 900, 2600))).add(vnoise(g.mul(vec3(900, 2600, 2600)))).sub(1).mul(fade(float(2600), g));
    h = h.sub(pit.mul(0.00004)).add(grain.mul(0.000008));
    cav = max(cav, pit.mul(0.6));
    rough = rough.add(pit.mul(0.12));
    poreFade = fade(float(1 / 0.00072), g);
    if (debug === 'pores') dbg = vec3(pit);
  }
  if (face) {
    const F = face, yrs = Math.max(0, (age - 0.5) * 2 * 65 + 25);
    const lines = Math.min(1, Math.max(0, (yrs - 22) / 35));            // 0 at 22 years, 1 by 57
    const half = F.half ?? Math.abs(F.eyeL[0] - F.eyeR[0]) / 2, mw = Math.abs(F.mouthL[0] - F.mouth[0]);
    const mid = F.mid ?? [(F.eyeL[0] + F.eyeR[0]) / 2, (F.eyeL[1] + F.eyeR[1]) / 2, (F.eyeL[2] + F.eyeR[2]) / 2];
    const front = smoothstep(0.1, 0.45, normalGeometry.z);
    // the regions
    const forehead = blob(g, [F.brow[0], F.brow[1] + 0.03, F.brow[2] - 0.004], [half * 1.9, 0.03, 0.05]).mul(front);
    const nose = blob(g, [F.nose[0], (F.nose[1] + F.brow[1]) / 2, F.nose[2] - 0.012], [0.016, (F.brow[1] - F.nose[1]) * 0.62, 0.04], 0.4);
    const tzone = max(forehead, nose);
    const eyeOff = s => [F[`eye${s}`][0], F[`eye${s}`][1], F[`eye${s}`][2]];
    const cheek = s => blob(g, [eyeOff(s)[0] + (s === 'L' ? 0.012 : -0.012), eyeOff(s)[1] - 0.032, eyeOff(s)[2] + 0.006], [0.026, 0.02, 0.03]);
    const cheeks = max(cheek('L'), cheek('R'));
    const noseTip = blob(g, [F.nose[0], F.nose[1] + 0.002, F.nose[2] - 0.006], [0.014, 0.012, 0.016]);
    const wings = max(blob(g, [F.nose[0] + 0.014, F.nose[1] - 0.002, F.nose[2] - 0.014], [0.007, 0.008, 0.01]), blob(g, [F.nose[0] - 0.014, F.nose[1] - 0.002, F.nose[2] - 0.014], [0.007, 0.008, 0.01]));
    const ears = max(blob(g, F.earL, [0.022, 0.035, 0.03], 0.3), blob(g, F.earR, [0.022, 0.035, 0.03], 0.3));
    const chin = blob(g, [F.chin[0], F.chin[1] + 0.006, F.chin[2]], [0.02, 0.014, 0.02]);
    const under = s => blob(g, [eyeOff(s)[0] + (s === 'L' ? 0.002 : -0.002), eyeOff(s)[1] - 0.0165, eyeOff(s)[2] + 0.009], [0.017, 0.0085, 0.016]);
    const underEye = max(under('L'), under('R'));
    const lidUp = s => blob(g, [eyeOff(s)[0], eyeOff(s)[1] + 0.009, eyeOff(s)[2] + 0.008], [0.016, 0.005, 0.012]);
    const lids = max(lidUp('L'), lidUp('R'));
    const lipsUp = blob(g, [F.mouth[0], F.mouth[1] + 0.0045, F.mouth[2] - 0.002], [mw + 0.003, 0.0055, 0.012], 0.5);
    const lipsLo = blob(g, [F.mouth[0], F.mouth[1] - 0.0055, F.mouth[2] - 0.003], [mw * 0.92 + 0.002, 0.0065, 0.012], 0.5);
    const lips = max(lipsUp, lipsLo);
    // (round the mouth the mesh is thin only because the mouth's inside lies behind it: no light comes through there)
    // and the eyelids, with the eye and its socket behind them)
    solid = float(1).sub(max(blob(g, [F.mouth[0], F.mouth[1] - 0.006, F.mouth[2] - 0.01], [mw + 0.025, 0.03, 0.04], 0.5),
      max(blob(g, F.eyeL, [0.026, 0.02, 0.025], 0.6), blob(g, F.eyeR, [0.026, 0.02, 0.025], 0.6))));
    // the mouth's inside: behind the lips' front, within the mouth
    const inside = blob(g, [F.mouth[0], F.mouth[1], F.mouth[2] - 0.03], [mw * 1.05, 0.013, 0.03], 0.7).mul(smoothstep(-0.006, -0.012, g.z.sub(F.mouth[2])));
    // the tear ducts (inner corners) and the lower lids' wet rims
    const duct = s => blob(g, [eyeOff(s)[0] + (s === 'L' ? -0.0135 : 0.0135), eyeOff(s)[1] - 0.001, eyeOff(s)[2] + 0.0085], [0.0032, 0.0028, 0.004], 0.3);
    const ducts = max(duct('L'), duct('R'));
    const rim = s => blob(g, [eyeOff(s)[0], eyeOff(s)[1] - 0.0098, eyeOff(s)[2] + 0.0105], [0.0105, 0.0011, 0.003], 0.4);
    const rims = max(rim('L'), rim('R'));
    // relief (metres): pores, the lines of the face, the lips' fine vertical lines
    const ff = fade(float(1400), g), ff2 = fade(float(3500), g);
    const poreAmt = float(0.35).add(nose.mul(0.9)).add(cheeks.mul(0.5)).mul(float(1).sub(lips.mul(0.8)));
    if (close) {
      // (larger, deeper pits on the nose and the cheeks beside it, none on the lips)
      const cg2 = cellNearest(g.div(0.0009)), big = float(1).sub(smoothstep(0.1, 0.24, cg2.d)).mul(fade(float(1 / 0.0009), g)).mul(max(nose.mul(1.2), cheeks.mul(0.5)).min(1)).mul(float(1).sub(lips));
      h = h.sub(big.mul(0.00007)); cav = max(cav, big.mul(0.6));
      h = h.add(vnoise(g.mul(3500)).sub(0.5).mul(0.000015).mul(ff2));
    } else h = h.add(vnoise(g.mul(1400)).sub(0.5).mul(0.00007).mul(ff).mul(poreAmt).add(vnoise(g.mul(3500)).sub(0.5).mul(0.000025).mul(ff2)));
    // the forehead's lines: three or four shallow grooves, a little wavy
    const fy = g.y.sub(F.brow[1]).add(sin(g.x.mul(55)).mul(0.0012));
    const fl = pow(cos(fy.mul(2 * Math.PI / 0.0105)).mul(0.5).add(0.5), 6).mul(smoothstep(0.004, 0.012, fy)).mul(float(1).sub(smoothstep(0.035, 0.05, fy)));
    h = h.sub(fl.mul(forehead).mul(0.00022 * (0.25 + lines)));
    cav = max(cav, fl.mul(forehead).mul(0.5 * Math.min(1, 0.25 + lines)));
    // crow's feet: fine lines fanning out from each eye's outer corner
    for (const s of ['L', 'R']) {
      const c = eyeOff(s), sg = s === 'L' ? 1 : -1, ox = g.x.sub(c[0] + sg * 0.021).mul(sg), oy = g.y.sub(c[1] - 0.001);
      const rho = sqrt(ox.mul(ox).add(oy.mul(oy))), th = atan(oy, ox.max(1e-4));
      const fan = pow(cos(th.mul(19).add(rho.mul(90))).mul(0.5).add(0.5), 8).mul(smoothstep(0.003, 0.007, rho)).mul(float(1).sub(smoothstep(0.016, 0.024, rho))).mul(smoothstep(-0.002, 0.004, ox));
      h = h.sub(fan.mul(front).mul(0.00016 * lines)); cav = max(cav, fan.mul(front).mul(0.5 * lines));
    }
    // the folds from the nose's wings past the mouth's corners
    for (const s of ['L', 'R']) {
      const sg = s === 'L' ? 1 : -1, mc = s === 'L' ? F.mouthL : F.mouthR;
      const a = [F.nose[0] + sg * 0.017, F.nose[1] - 0.004, F.nose[2] - 0.016], b = [mc[0] + sg * 0.008, mc[1] - 0.012, mc[2] - 0.006];
      const c = crease(g, a, b, 0.0026);
      const fold = c.line.mul(smoothstep(0, 0.12, c.u)).mul(float(1).sub(smoothstep(0.85, 1, c.u)));
      h = h.sub(fold.mul(0.0006 * (0.35 + lines))); cav = max(cav, fold.mul(0.6 * Math.min(1, 0.35 + lines)));
    }
    // the lips' fine vertical lines (uneven: their spacing and depth wander), the line where they meet, the rim
    // round them a little proud and paler
    const lx = g.x.add(vnoise(g.mul(vec3(300, 900, 300))).mul(0.0009));
    h = h.sub(pow(cos(lx.mul(2 * Math.PI / 0.0011)).mul(0.5).add(0.5), 5).mul(lips).mul(float(0.00006).add(vnoise(g.mul(800)).mul(0.00006))).mul(ff));
    h = h.sub(exp(g.y.sub(F.mouth[1]).div(0.0011).pow(2).negate()).mul(blob(g, F.mouth, [mw, 0.01, 0.02], 0.7)).mul(0.0006));
    const lipEdge = lips.mul(float(1).sub(lips)).mul(4);
    h = h.add(lipEdge.mul(0.00008));
    // under the eyes: the lids' lower fold, deeper with age
    h = h.sub(underEye.mul(exp(g.y.sub(F.eyeL[1] - 0.0145).div(0.0016).pow(2).negate())).mul(0.00025 * (0.4 + lines)));
    // colour: warmer nose, cheeks, nostrils' wings and ears; darker and cooler under the eyes, the upper lids a little
    // darker; the lips; the mouth's inside; the ducts
    col = mix(col, col.mul(vec3(1.1, 0.84, 0.82)), max(max(noseTip.mul(0.45), wings.mul(0.4)), max(cheeks.mul(0.28), ears.mul(0.4))).mul(flush));
    col = mix(col, col.mul(vec3(1.04, 0.92, 0.9)), chin.mul(0.25 * flush));
    // the forehead a little darker and yellower than the cheeks (Xiao et al. 2017: about 2 in b*, in every group measured)
    col = mix(col, col.mul(vec3(0.985, 0.975, 0.93)), forehead.mul(float(1).sub(nose)).clamp(0, 1));
    col = mix(col, col.mul(vec3(0.84, 0.77, 0.8)), underEye.mul(0.4));
    if (close) col = mix(col, col.mul(vec3(0.93, 0.88, 0.89)), lids.mul(0.18));
    col = mix(col, col.mul(vec3(1.02, 0.7, 0.72)), lips.mul(male > 0.5 ? 0.45 : 0.6));
    if (close) col = mix(col, col.mul(vec3(1.06, 1.0, 0.98)), lipEdge.mul(0.25)).mul(float(1).sub(exp(g.y.sub(F.mouth[1]).div(0.0012).pow(2).negate()).mul(lips).mul(0.35)));
    col = mix(col, vec3(0.09, 0.025, 0.025), inside);
    col = mix(col, col.mul(vec3(1.08, 0.82, 0.82)), ducts.mul(0.45));
    col = mix(col, col.mul(vec3(1.03, 0.93, 0.93)), rims.mul(0.25));
    if (close) {
      // freckles: small brown spots over the nose's bridge and the cheeks, fainter and fewer on the forehead
      if (freckles > 0) {
        const fz = max(max(cheeks.mul(1.2), nose.mul(1.1)), forehead.mul(0.45)).min(1).mul(freckles), cf = cellNearest(g.div(0.0032));
        const fr = float(1).sub(smoothstep(cf.id.mul(0.12).add(0.06), cf.id.mul(0.12).add(0.12), cf.d)).mul(step(float(1).sub(fz.mul(0.85)), cf.id));
        col = mix(col, col.mul(vec3(0.8, 0.66, 0.56)), fr.mul(cf.id.mul(0.5).add(0.35)).mul(fade(float(1 / 0.0032), g)));
      }
      // the highlights by region, as measured (Weyrich et al. 2006): the nose sharpest and strongest, then the eyelids and the
      // forehead, the cheeks and the chin duller; the sharper lobe's share up where sebum is (the T-zone) and on wet lips
      const S = SKIN_SPECULAR, reg = (k, w) => { mR = mix(mR, float(S[k][0]), w); rho = mix(rho, float(S[k][1]), w); };
      reg('cheeks', max(cheeks, max(underEye, wings).mul(0.8))); reg('chin', chin); reg('forehead', forehead); reg('eyelids', lids);
      reg('nose', max(nose, noseTip)); reg('lips', lips);
      oil = oil.add(tzone.mul(0.15)).add(chin.mul(0.05)).sub(cheeks.mul(0.05)).add(lips.mul(0.15)).clamp(0.05, 0.4);
      rough = rough.sub(max(rims, ducts).mul(0.3));
      coat = lips.mul(0.2).add(max(rims, ducts).mul(0.45)).mul(float(1).sub(inside));
      spec = spec.mul(float(1).sub(inside.mul(0.8)));
      // fine hairs: none on the lips or inside the mouth
      sheenAmt = sheenAmt.mul(float(1).sub(lips.mul(0.9))).mul(float(1).sub(inside));
      if (debug === 'regions') dbg = vec3(tzone, cheeks, lips);
    } else {
      // the sheen: oily T-zone, glossy lips, wet rims and ducts; drier cheeks
      rough = rough.sub(tzone.mul(0.14)).add(cheeks.mul(0.05)).sub(lips.mul(0.2)).sub(max(rims, ducts).mul(0.35)).clamp(0.08, 0.9);
      m.clearcoatNode = float(0.06).add(tzone.mul(0.22)).add(lips.mul(0.35)).add(max(rims, ducts).mul(0.45)).mul(float(1).sub(inside));
      m.clearcoatRoughnessNode = float(0.32).sub(max(rims, ducts).mul(0.26)).sub(lips.mul(0.08));
      m.specularIntensityNode = float(0.5).mul(float(1).sub(inside.mul(0.8)));
    }
    // a short beard: its hairs and the shadow of them under the skin, over the jaw, chin, upper lip and the cheeks below
    // their line, under the jaw and down to the throat, in front of the ears; not on the lips
    if (beard && (beard.amount ?? 1) > 0) {
      const amt = beard.amount ?? 1, ax = abs(g.x.sub(mid[0])), earX = Math.abs(F.earL[0] - mid[0]);
      const tl = ax.sub(mw + 0.02).div(Math.max(0.01, earX * 0.88 - mw - 0.02)).clamp(0, 1);
      const yTop = mix(float(F.nose[1] - 0.012), float(F.earL[1] + 0.006), pow(tl, 0.8));
      const yBot = mix(float(F.chin[1] - 0.05), float(F.earL[1] - 0.055), tl);
      const ahead = smoothstep(F.earL[2] - 0.004, F.earL[2] + 0.012, g.z);
      const lowerFace = smoothstep(yTop.add(0.005), yTop.sub(0.004), g.y).mul(smoothstep(yBot.sub(0.012), yBot.add(0.006), g.y)).mul(ahead);
      const moust = smoothstep(mw + 0.012, mw + 0.004, ax).mul(smoothstep(F.mouth[1] + 0.0045, F.mouth[1] + 0.0085, g.y)).mul(smoothstep(F.nose[1] - 0.003, F.nose[1] - 0.009, g.y)).mul(front);
      const burn = smoothstep(earX + 0.004, earX - 0.004, ax).mul(smoothstep(earX - 0.03, earX - 0.018, ax)).mul(smoothstep(F.earL[1] + 0.03, F.earL[1] + 0.018, g.y)).mul(smoothstep(F.earL[2] + 0.004, F.earL[2] + 0.014, g.z)).mul(smoothstep(F.earL[2] + 0.04, F.earL[2] + 0.028, g.z));
      const area = max(max(lowerFace, moust), burn).mul(float(1).sub(lips.mul(1.2)).clamp(0, 1)).mul(float(1).sub(inside));
      // (the edge thins out: fewer hairs toward the cheek line)
      const dens = area.mul(vnoise(g.mul(220)).mul(0.3).add(0.85)).clamp(0, 1).mul(amt);
      const hairs = shortHairs(g, 0.00055, beard.length ?? 0.0012, 0.00008, vec3(0, -0.94, 0.34).normalize());
      const bc = vec3(...(beard.colour ?? [0.06, 0.045, 0.035]));
      col = mix(col, col.mul(vec3(0.8, 0.79, 0.82)), dens.mul(0.55));
      col = mix(col, bc, hairs.mul(dens).mul(0.85));
      rough = mix(rough, float(0.62), dens.mul(0.7)); oil = oil.mul(float(1).sub(dens.mul(0.8))); spec = spec.mul(float(1).sub(dens.mul(0.45)));
      mR = mix(mR, float(SKIN_SPECULAR.beard[0]), dens); rho = mix(rho, float(SKIN_SPECULAR.beard[1]), dens); sheenAmt = sheenAmt.mul(float(1).sub(dens.mul(0.7)));
      h = h.add(hairs.mul(dens).mul(0.00003));
      if (debug === 'beard') dbg = vec3(dens, hairs.mul(dens), area);
    }
  }
  // marks: moles (dark, a little raised) and faint spots, where given on the skin
  if (marks?.length) {
    for (const M of marks) {
      const r = M.r ?? 0.0012, d = length(g.sub(vec3(...M.at))), k = float(1).sub(smoothstep(r * 0.55, r, d.add(vnoise(g.mul(4000)).mul(r * 0.15))));
      const c = M.kind === 'spot' ? col.mul(vec3(0.85, 0.74, 0.66)) : vec3(...(M.colour ?? [0.2, 0.12, 0.085]));
      col = mix(col, c, k.mul(M.kind === 'spot' ? 0.6 : 0.92)); if (M.kind !== 'spot') h = h.add(k.mul(r * 0.12));
    }
  }
  // the hands
  if (hands) {
    const al = hands.x, ac = hands.y, dor = hands.z, fi = hands.w;
    const onHand = step(-1.35, al), fing = step(0.02, al).mul(step(0.5, fi)), body = onHand.mul(step(fi, 0.5));
    const back = smoothstep(0.1, 0.45, dor), palm = smoothstep(-0.1, -0.45, dor), thumb = step(fi, 1.5).mul(fing);
    // nails: from the cuticle's curve to the free edge, on the back of each last joint; the lunula pale at its base
    const nb = mix(float(2.34), float(2.2), thumb).add(ac.mul(ac).mul(0.2)), wN = mix(float(0.62), float(0.7), thumb);
    const nail = fing.mul(smoothstep(nb, nb.add(0.025), al)).mul(float(1).sub(smoothstep(3.02, 3.09, al))).mul(smoothstep(0.32, 0.5, dor)).mul(float(1).sub(smoothstep(wN.sub(0.08), wN, abs(ac))));
    const lun = nail.mul(float(1).sub(smoothstep(nb.add(0.05).sub(ac.mul(ac).mul(0.12)), nb.add(0.08).sub(ac.mul(ac).mul(0.12)), al))).mul(mix(float(0.5), float(1), thumb));
    const freeE = nail.mul(smoothstep(2.92, 2.97, al));
    const nailCol = mix(mix(col.mul(vec3(1.0, 0.82, 0.8)).add(vec3(0.05, 0.03, 0.03)), vec3(0.86, 0.78, 0.72), lun.mul(0.55)), vec3(0.88, 0.84, 0.76), freeE);
    col = mix(col, nailCol, nail);
    const fold = exp(al.sub(nb).div(0.014).pow(2).negate()).mul(fing).mul(smoothstep(0.25, 0.5, dor)).mul(float(1).sub(smoothstep(wN.sub(0.02), wN.add(0.1), abs(ac))));
    h = h.add(nail.mul(0.00022)).sub(fold.mul(0.00018)).add(nail.mul(sin(ac.mul(60)).mul(0.000006)));
    col = col.mul(float(1).sub(fold.mul(0.12)));
    rough = mix(rough, float(0.2), nail); coat = max(coat, nail.mul(0.35)); spec = mix(spec, float(close ? 1 : 0.6), nail);
    sheenAmt = sheenAmt.mul(float(1).sub(nail));
    // the knuckles' creases on the back (at the middle and last joints, a few each, bowed), the big knuckles' bumps
    let wr = float(0);
    for (const k of [1, 2]) for (const i of [-1, 0, 1]) wr = wr.add(exp(al.sub(k + i * 0.045).add(ac.mul(ac).mul(0.05)).div(0.01).pow(2).negate()).mul(k === 1 ? 1 : 0.7));
    wr = wr.mul(fing).mul(back).mul(float(1).sub(smoothstep(0.6, 0.9, abs(ac))));
    const knuckle = exp(al.add(0.03).div(0.1).pow(2).negate()).mul(back).mul(onHand).mul(cos(ac.mul(Math.PI * 2 * 3)).mul(0.25).add(0.75));
    h = h.sub(wr.mul(0.00011)).add(knuckle.mul(0.00035));
    col = col.mul(float(1).sub(wr.mul(0.07))); cav = max(cav, wr.mul(0.5));
    // the palm's side: the fingers' creases at their joints, the palm's own lines
    const fcr = exp(al.sub(0.07).div(0.014).pow(2).negate()).add(exp(al.sub(1.0).div(0.011).pow(2).negate())).add(exp(al.sub(1.06).div(0.009).pow(2).negate()).mul(0.7)).add(exp(al.sub(2.0).div(0.01).pow(2).negate()))
      .mul(fing).mul(palm).mul(float(1).sub(smoothstep(0.8, 1.0, abs(ac))));
    const heart = exp(al.add(0.22).add(pow(float(1).sub(ac).max(0), 2).mul(0.12)).div(0.018).pow(2).negate()).mul(smoothstep(0.12, 0.25, ac));
    const head = exp(al.add(0.4).add(ac.mul(0.16)).div(0.018).pow(2).negate()).mul(smoothstep(-0.02, 0.06, ac)).mul(float(1).sub(smoothstep(0.75, 0.9, ac)));
    const lifeAc = pow(al.negate().sub(0.35).div(0.6).clamp(0, 1), 0.7).mul(0.33).add(0.02);
    const life = exp(ac.sub(lifeAc).div(0.025).pow(2).negate()).mul(smoothstep(-0.3, -0.38, al)).mul(smoothstep(-1.0, -0.9, al));
    const pcr = max(fcr, max(heart, max(head, life)).mul(body).mul(palm));
    h = h.sub(pcr.mul(0.00022)); col = col.mul(float(1).sub(pcr.mul(0.16))); cav = max(cav, pcr.mul(0.5));
    // the back of the hand: the tendons to the fingers (converging toward the wrist) and the veins over them
    let ten = float(0);
    for (let k = 0; k < 4; k++) ten = max(ten, exp(ac.sub(mix(float(k / 3), float(0.5), smoothstep(-0.05, -0.95, al).mul(0.5))).div(0.05).pow(2).negate()));
    ten = ten.mul(body).mul(back).mul(smoothstep(-0.04, -0.2, al)).mul(smoothstep(-1.05, -0.75, al));
    // (a few veins, branching up the back toward the wrist: the zero line of a low noise, thin)
    const vn = pow(float(1).sub(abs(vnoise(g.mul(vec3(22, 30, 22)).add(3.1)).mul(2).sub(1))), 22);
    const veins = vn.mul(back).mul(step(fi, 0.5)).mul(smoothstep(-1.3, -1.0, al)).mul(smoothstep(-0.1, -0.35, al)).mul(onHand);
    h = h.add(ten.mul(0.00022)).add(veins.mul(0.0002));
    col = mix(col, col.mul(vec3(0.88, 0.91, 1.0)), veins.mul(0.35));
    // redder fingertips and palms (and the knuckles); palms paler; the back of the hand drier
    col = col.mul(mix(vec3(1, 1, 1), vec3(1.07, 0.87, 0.86), smoothstep(2.25, 2.85, al).mul(fing).mul(float(1).sub(nail)).mul(0.85 * Math.min(1.2, flush))));
    col = mix(col, col.mul(vec3(1.08, 0.9, 0.87)).add(vec3(0.02, 0.012, 0.01)), palm.mul(onHand).mul(0.6));
    col = col.mul(mix(vec3(1, 1, 1), vec3(1.05, 0.92, 0.9), knuckle.add(wr).clamp(0, 1).mul(0.5 * Math.min(1.2, flush))));
    rough = rough.add(back.mul(onHand).mul(0.05)).sub(palm.mul(onHand).mul(0.02));
    // (fewer fine hairs on the palms)
    sheenAmt = sheenAmt.mul(float(1).sub(palm.mul(onHand).mul(0.7)));
    if (debug === 'hands') dbg = vec3(fract(al.max(0)), nail.add(pcr), back.mul(onHand));
  }
  // wet (0..1): the skin under a film of water is a little darker (the film sends less of the light scattered under the skin
  // back out: chosen, 8 %)
  if (wet > 0) col = col.mul(1 - 0.08 * wet);
  m.colorNode = vec4(dbg ?? col, 1);
  m.roughnessNode = rough;
  if (close) {
    // the scattering: the pre-integrated table for the profile (scaled by subsurface.radius), the surface's curvature (the
    // mesh's, per vertex, when given; else from the pixel's derivatives: Penner's |dN| / |dP|) as its row
    const lut = skinLutTexture(subsurface?.radius ?? 1);
    const kMm = curvature ? float(curvature).mul(0.001) : length(fwidth(normalViewGeometry)).div(length(fwidth(positionView)).max(1e-6)).mul(0.001);
    m.scatterTable = lut; m.curvatureNode = sqrt(kMm.div(lut.maxCurvature).clamp(0, 1));
    m.wrapNode = null;
    // the specular: two lobes round the measured roughness (sqrt(m) as three's roughness), the broad one 1.3 times it and
    // the sharp one 0.75 times (the share `oil` of the reflectance: 0.15 on bare skin, more where oily or wet; the dual lobe
    // of Epic's subsurface profile); Fresnel 0.028 at normal incidence, scaled by the region's measured strength and dimmed
    // in the pores, lines and creases (specular occlusion). Where the pores and the surface's own curve are finer than a
    // pixel, their slopes widen the lobes instead of flickering (Toksvig; Kaplanyan et al. 2016's filtered roughness)
    const r0 = sqrt(mR).add(rough.sub(roughness)), Ns = normalViewGeometry;
    const geo = dot(Ns.dFdx(), Ns.dFdx()).add(dot(Ns.dFdy(), Ns.dFdy())).mul(0.5).min(0.18);
    const varA = float(1).sub(poreFade).mul(0.02).add(geo);
    const aa = r => pow(pow(r.clamp(0.08, 1), 4).add(varA), 0.25).min(1);
    const occ = spec.mul(float(1).sub(cav.clamp(0, 0.85))), strength = occ.mul(rho.div(0.26));
    m.ior = SKIN_IOR;
    m.roughnessNode = aa(r0.mul(1.3));
    m.oilNode = strength.mul(oil); m.oilRoughnessNode = aa(r0.mul(0.75));
    m.specularIntensityNode = strength.mul(float(1).sub(oil));
    m.clearcoatNode = coat; m.clearcoatRoughnessNode = float(0.12);
    m.translucencyNode = float(1);
    m.normalNode = bumpNormal(h, normalView);
    // the fine hairs' sheen at grazing angles (vellus hair: the velvety look, Koenderink & Pont 2003), pale, by region
    const vel = vellus ?? (0.45 - 0.25 * male);
    m.sheenNode = vec3(0.85, 0.8, 0.76).mul(sheenAmt.mul(vel).mul(0.5)); m.sheenRoughnessNode = float(0.45);
  } else {
    if (face) { m.normalNode = bumpNormal(h, normalView); m.translucencyNode = float(0.6); }
    if (!face) m.specularIntensity = 0.5;
    m.sheen = 0.15; m.sheenRoughness = 0.6; m.sheenColor?.setRGB?.(0.9, 0.75, 0.7);
  }
  if (thin) m.thinNode = close && face ? float(thin).mul(solid) : thin;
  if (wet > 0) {
    const W = waterFilm(float(wet), float(1));
    m.clearcoatNode = m.clearcoatNode ? max(m.clearcoatNode, W.coat) : W.coat;
    m.clearcoatRoughnessNode = W.rough; m.clearcoatNormalNode = W.normal;
  }
  return m;
}

// ---- cloth
const tri = x => abs(fract(x).sub(0.5)).mul(2);        // a triangle wave 0..1
const band = (x, w) => smoothstep(w, w.mul(0.5), abs(fract(x).sub(0.5)));
function plaid(u, v, pattern) {
  // checks of two or three colours: a buffalo check (a red ground with black bands both ways) or a hunter plaid (green,
  // black, a fine yellow line); u, v in metres
  if (pattern === 'buffalo-red' || pattern === 'buffalo') {
    const a = step(0.5, fract(u.mul(1 / 0.075))), b = step(0.5, fract(v.mul(1 / 0.075)));
    return { dark: a.add(b).div(2), line: float(0) };   // 0 ground, 0.5 one band, 1 crossing
  }
  const s = 1 / 0.09;
  const a = band(u.mul(s), float(0.22)), b = band(v.mul(s), float(0.22));
  const line = band(u.mul(s).add(0.5), float(0.03)).max(band(v.mul(s).add(0.5), float(0.03)));
  return { dark: a.add(b).div(2), line };
}
// The thread that stitches each look's seams (its colour), and how many rows of stitching its seams have
const THREAD = { denim: [[0.62, 0.44, 0.2], 2], canvas: [[0.42, 0.3, 0.18], 2], flannel: [null, 1], twill: [null, 1], leather: [[0.3, 0.2, 0.12], 1], felt: [null, 0] };

// Cloth by its weave over a garment's own folds (its normal map and occlusion), with these options, each off unless given:
//   seams: a node of [distance to the nearest seam (m), how far along it (m), distance to the nearest open edge (m), -1 on
//     a rim strip], from a garment's mesh (see the project tools' clothAttributes): a raised seam with rows of stitches
//     in the look's thread, a folded hem a couple of centimetres in with its stitching, the cut edge darker
//   wrinkles: { attr (a node: [region, weight, along (m), side]), act (a uniformArray of each region's bend 0..1) }:
//     folds where a joint bends, bunched on the side that closes (inside an elbow, behind a knee, across the front of a
//     seated hip and the waist), set each frame from the joints' angles
//   body: { hipY, kneeY, ankleY, waistY, chestY } (the rest pose's heights, m): where wear and dust go
//   wear 0..1: denim faded over the thighs' fronts, the knees, the seat, the hems and along its seams' ridges; canvas
//     paler at the elbows, cuffs and edges and where the sun falls on the shoulders
//   dust 0..1: the desert's dust on the trousers' hems and the boots, and on the knees (`knees` 0..1 more)
//   details: [{ kind: 'button' | 'rivet' | 'patch' | 'flap' | 'loop' | 'placket' | 'fly', at: [x, y, z] (rest space),
//     side: 'front' | 'back', size: [w, h] (m), garment (index), colour, count, spacing }]: pockets with their edges and
//     stitching, flaps with a shadow under them, buttons, snaps and rivets, belt loops, a shirt's placket of buttons, a
//     fly's curved stitching
//   inside: the garment's inside drawn too (both faces), darker: a cuff or an open collar shows its lining
//   seamMap: { map, seam, edge, below, texel } from character/tailor's seamMap (the texture and its ranges): with
//     seamStyle 'designed', the distances to the seams and the open edges read at the pixel from the map (the `seams`
//     node still gives how far along, the rows and the rim strip): seams drawn only where they are, however coarse the
//     garment's triangles
//   seamStyle: 'designed': `seams` is a vec4 node from character/tailor's seamField ([signed distance to a real seam, along
//     it, distance to the nearest open edge (-1 on a rim strip), its rows]): a seam is a fine groove, its allowance a
//     low ridge on its stitched side, its rows of topstitching (on that side, or each side) thin dashes of thread. Each
//     look may set thread: [r, g, b], threadWidth (m), stitch (m, a stitch's length), rowGap: [first, second] (m from the
//     seam), hem: { fold, stitch } (m from an open edge) or false, edgeRows: { count, spacing, first } (rows of stitching
//     parallel to an open edge: a cap's bill, a hat's bound brim)
//   stain: { attr (a float node: metres above a band's line, below 0 on the band), amount 0..1 }: sweat soaked up from a
//     band, darker toward it, a ragged tide line with a little salt at its edge
//   ao: a float node multiplied in (occlusion baked per vertex: a hat's crease)
//   body.hipX, body.crotchY: with denim's wear, whiskers fan from the crotch across the fronts of the hips and honeycombs
//     lie across the backs of the knees
//   details may also give normal: [x, y, z] (instead of side: on any surface) and kind 'eyelet' (an embroidered ring, a
//     dark hole in it)
//   shadowOffset (m): shadows looked up that far out along the surface's normal (thin, curved things such as a hat's
//     brim otherwise shadow themselves in blotches where the light grazes them); shadowLift 0..1: light that thin cloth
//     lets through into its shadows (a felt brim's), which also softens a coarse shadow map's steps on it
export function clothMaterial({ map = null, normalMap = null, aoMap = null, looks = [{ look: 'canvas' }], garment = null, uvScale = 2, seams = null, seamMap = null, wrinkles = null, body = null, wear = 0, dust = 0, knees = 0, details = null, inside = false, seamStyle = null, stain = null, ao = null, shadowOffset = 0, shadowLift = 0 } = {}) {
  const m = new MeshPhysicalNodeMaterial();
  if (inside) m.side = DoubleSide;
  const uvn = uv();
  const orig = map ? texture(map, uvn) : vec4(0.6, 0.6, 0.6, 1);
  const luma = luminance(orig.rgb);
  // metres on the cloth from its uv (for the weave and the checks)
  const mu = uvn.x.mul(uvScale), mv = uvn.y.mul(uvScale), g = positionGeometry, nG = normalGeometry;
  const fw = (k) => fade(float(k), vec2(mu, mv));
  const lookColor = (L) => {
    const tint = vec3(...(L.tint ?? [0.5, 0.5, 0.5]));
    const lum = map ? luma : float(0.55);
    switch (L.look) {
      case 'flannel': {
        const { dark, line } = plaid(mu, mv, L.pattern);
        const ground = tint, black = vec3(0.025, 0.022, 0.024);
        let c = mix(ground, black, dark.mul(L.pattern?.startsWith('buffalo') ? 1 : 0.85));
        c = mix(c, vec3(0.55, 0.45, 0.12), line.mul(0.6));
        // brushed fibres: a soft unevenness and a fine twill; the asset's own shading for its seams and creases
        const weave = tri(mu.add(mv).mul(1 / 0.0011)).mul(fw(1 / 0.0011));
        return c.mul(float(0.9).add(vnoise(vec3(mu, mv, 0).mul(900)).mul(0.2))).mul(float(0.95).add(weave.mul(0.08))).mul(lum.mul(0.9).add(0.55).min(1.25));
      }
      case 'canvas': {
        // duck canvas: a fine plain weave, worn paler on the high spots of the asset's own shading
        const weave = tri(mu.mul(1 / 0.0009)).mul(tri(mv.mul(1 / 0.0009))).mul(fw(1 / 0.0009));
        return tint.mul(lum.mul(1.0).add(0.45)).mul(float(0.94).add(weave.mul(0.12)));
      }
      case 'denim': {
        if (!L.procedural) return map ? orig.rgb.mul(vec3(0.86, 0.9, 0.95)) : tint;
        // a 3/1 twill: indigo warp on the face in diagonal ribs, the white weft showing between them, slubs along the warp
        const rib = tri(mu.mul(0.9).add(mv.mul(0.45)).mul(1 / 0.0007)), slub = vnoise(vec3(mu.mul(40), mv.mul(1800), 2));
        const indigo = vec3(...(L.tint ?? [0.075, 0.12, 0.24])).mul(float(0.85).add(slub.mul(0.3)));
        const c = mix(indigo, vec3(0.72, 0.74, 0.78), float(0.16).mul(float(1).sub(rib)).mul(fw(1 / 0.0007)).add(0.05));
        return c.mul(map ? luma.mul(0.5).add(0.7) : 1);
      }
      case 'leather': return tint.mul(lum.mul(1.1).add(0.35)).mul(float(0.92).add(vnoise(g.mul(1800)).mul(0.16)));
      case 'felt': {
        if (!L.matted) return tint.mul(lum.mul(0.12).add(0.88)).mul(float(0.95).add(vnoise(vec3(mu, mv, 0).mul(400)).mul(0.1)));
        // matted fur felt: clouds of lighter and darker fibre at several sizes, a fine fuzz (in the rest space, so a
        // crown's or a brim's own uvs leave no rings or streaks in it)
        const q = g.add(7), cl = vnoise(q.mul(35)).mul(0.5).add(vnoise(q.mul(140)).mul(0.3)).add(vnoise(q.mul(600)).mul(0.2));
        return tint.mul(float(0.84).add(cl.mul(0.28))).mul(float(0.96).add(vnoise(q.mul(2600)).mul(0.08).mul(fade(float(2600), g))));
      }
      case 'twill': {
        const tw = tri(mu.add(mv).mul(1 / 0.0012)).mul(fw(1 / 0.0012));
        return tint.mul(float(0.92).add(tw.mul(0.1)));
      }
      case 'neoprene': {
        // a wetsuit's neoprene: its jersey's fine knit (smooth skin: none), panels of an accent where L.accentY's rest-space
        // heights or L.accentX's distances from the midline say (in the body's rest space: m)
        const knit = L.skin === 'smooth' ? float(0) : tri(mu.mul(1 / 0.0007)).mul(tri(mv.mul(1 / 0.0005))).mul(fw(1 / 0.0007));
        let c = tint.mul(float(0.95).add(knit.mul(0.08)));
        const within = (v, [lo, hi]) => step(lo, v).mul(step(v, hi)), panels = [L.accentX && within(abs(g.x), L.accentX), L.accentY && within(g.y, L.accentY)].filter(Boolean);
        if (L.accent && panels.length) c = mix(c, vec3(...L.accent), panels.reduce((a, b) => max(a, b)));
        return c;
      }
      case 'lycra': {
        const knit = tri(mu.mul(1 / 0.0006)).mul(tri(mv.mul(1 / 0.0006))).mul(fw(1 / 0.0006));
        return tint.mul(float(0.93).add(knit.mul(0.1)));
      }
      case 'boardshort': {
        // quick-dry polyester: a fine plain weave, stripes of L.accent down the outsides of the legs where L.stripes's
        // distances from the midline say ([[from, to], ...] m, in the rest space)
        const weave = tri(mu.mul(1 / 0.0005)).mul(tri(mv.mul(1 / 0.0005))).mul(fw(1 / 0.0005));
        let c = tint.mul(float(0.94).add(weave.mul(0.08)));
        for (const [a, b] of L.stripes ?? []) c = mix(c, vec3(...(L.accent ?? [0.85, 0.55, 0.2])), step(a, abs(g.x)).mul(step(abs(g.x), b)));
        return c;
      }
      default: return tint.mul(lum.add(0.4));
    }
  };
  // each look's relief (m): the weave, a leather's grain, a felt's fuzz
  const lookRelief = (L) => {
    switch (L.look) {
      case 'denim': return tri(mu.mul(0.9).add(mv.mul(0.45)).mul(1 / 0.0007)).mul(0.00005).mul(fw(1 / 0.0007));
      case 'canvas': return tri(mu.mul(1 / 0.0009)).add(tri(mv.mul(1 / 0.0009))).mul(0.00003).mul(fw(1 / 0.0009));
      case 'flannel': return tri(mu.add(mv).mul(1 / 0.0011)).mul(0.00002).mul(fw(1 / 0.0011)).add(vnoise(vec3(mu, mv, 3).mul(2500)).mul(0.00002).mul(fw(2500)));
      case 'twill': return tri(mu.add(mv).mul(1 / 0.0012)).mul(0.00003).mul(fw(1 / 0.0012));
      case 'leather': return vnoise(g.mul(2200)).mul(0.00003).mul(fade(float(2200), g));
      case 'felt': return L.matted ? vnoise(g.mul(900).add(3)).mul(0.00003).mul(fade(float(900), g)).add(vnoise(g.mul(70).add(5)).mul(0.00008)) : float(0);
      case 'neoprene': return L.skin === 'smooth' ? float(0) : tri(mu.mul(1 / 0.0007)).mul(0.00002).mul(fw(1 / 0.0007));
      case 'lycra': return tri(mu.mul(1 / 0.0006)).add(tri(mv.mul(1 / 0.0006))).mul(0.000012).mul(fw(1 / 0.0006));
      case 'boardshort': return tri(mu.mul(1 / 0.0005)).add(tri(mv.mul(1 / 0.0005))).mul(0.00001).mul(fw(1 / 0.0005));
      default: return float(0);
    }
  };
  const roughOf = L => ({ flannel: 0.92, canvas: 0.88, denim: 0.9, leather: 0.52, felt: L.matted ? 0.97 : 0.95, twill: 0.86, neoprene: L.skin === 'smooth' ? 0.44 : 0.8, lycra: 0.76, boardshort: 0.8 }[L.look] ?? 0.85);
  const sheenOf = L => ({ flannel: 0.6, felt: L.matted ? 0.15 : 0.5, canvas: 0.15, denim: L.procedural ? 0.06 : 0.2, twill: 0.2, leather: 0, neoprene: 0, lycra: 0.12, boardshort: 0.1 }[L.look] ?? 0.1);
  // wet (a look's L.wet, 0..1): what soaks up water darkens (chosen: polyester and lycra 40 %, neoprene's closed cells 10 %,
  // cotton 45 %), is smoothed, and holds a film of water (a clear coat; most on neoprene, where it sheets)
  // (a wet suit's knit keeps its own dull lobe: the gloss is the water's, in beads and runs alone)
  const soakOf = L => ({ neoprene: 0.1, lycra: 0.4, boardshort: 0.4 }[L.look] ?? 0.45), filmOf = L => ({ neoprene: L.skin === 'smooth' ? 1 : 0.7, lycra: 0.45, boardshort: 0.3 }[L.look] ?? 0.25);
  // the specular's strength against a smooth plastic's (F0 0.04): a knit's fibres shadow it. Measured for a black fabric (the
  // MERL set's fabric-black as Ngan, Durand and Matusik 2005 fit it, supplement: Cook-Torrance m 0.65, specular 0.0098,
  // 0.0058, 0.0038 at F0 0.35, some 0.002 at normal incidence: m 0.65 is a roughness of 0.8 here; its diffuse 0.0095, 0.0043,
  // 0.0025: nearly black), taken for the jersey a wetsuit is lined with; a suit's bare rubber skin is smoother (their
  // neoprene-rubber: m 0.19). The other cloths' are chosen
  const specOf = L => ({ neoprene: L.skin === 'smooth' ? 1 : 0.1, lycra: 0.3, boardshort: 0.3 }[L.look] ?? 1);
  // (each per-look quantity mixed by the vertex's garment)
  const perLook = fnOf => {
    let v = fnOf(looks[0]);
    if (garment && looks.length > 1) for (let k = 1; k < looks.length; k++) v = mix(v, fnOf(looks[k]), step(k - 0.5, garment).mul(step(garment, k + 0.5)));
    return v;
  };
  const is = (name) => perLook(L => float(L.look === name ? 1 : 0));
  // the folds' region, read per vertex only: [its bend this frame times the vertex's weight, 1 where it folds loosely
  // (hips, shoulders, the waist), the weight where it is a hip's, the weight where it is an elbow's], blended across a
  // triangle as values. (The region is an index: blended between corners in two regions it passes through the numbers
  // of others, and a pixel just inside a waist's corner (9) would read 8.99 and take a shoulder's bend, its folds'
  // height jumping there and their normal turned black.)
  const foldV = wrinkles ? (() => {
    const W = wrinkles.attr, r = W.x, on = step(0.5, r);
    const bend = wrinkles.act.element(int(r.sub(0.5).max(0))).mul(on).mul(W.y);
    return varying(vec4(bend, step(4.5, r), step(4.5, r).mul(step(r, 6.5)).mul(W.y), on.mul(step(r, 2.5)).mul(W.y)), 'vClothFold');
  })() : null;
  let col = perLook(lookColor), rough = perLook(L => float(roughOf(L))), sh = perLook(L => float(sheenOf(L)));
  const anyWet = looks.some(L => (L.wet ?? 0) > 0);
  const wetW = anyWet ? perLook(L => float(L.wet ?? 0)) : null;
  if (anyWet) { col = col.mul(float(1).sub(perLook(L => float(soakOf(L))).mul(wetW))); rough = mix(rough, perLook(L => float({ neoprene: roughOf(L), lycra: 0.55, boardshort: 0.6 }[L.look] ?? 0.3)), wetW.mul(0.7)); }
  // folds (a look's L.folds: their height, m; none unless given): a loose cloth's hanging down it, a suit's and a vest's
  // creasing across, in the body's rest space, gone where they are finer than the pixels (chosen sizes)
  const foldsOf = L => {
    if (!L.folds) return float(0);
    const loose = L.look === 'boardshort', big = loose ? vec3(26, 6, 26) : vec3(16, 34, 16), px = length(fwidth(g));
    const ridge = q => float(1).sub(abs(vnoise(q).mul(2).sub(1)));
    return ridge(g.mul(big)).add(ridge(g.mul(big.mul(2.3)).add(9)).mul(0.35)).mul(L.folds).mul(smoothstep(0.02, 0.006, px));
  };
  let h = perLook(L => lookRelief(L).add(foldsOf(L))), metal = float(0);
  if (aoMap) col = col.mul(texture(aoMap, uvn).r.mul(0.6).add(0.4));
  // seams, stitches, hems and the cut edges
  if (seams && seamStyle === 'designed') {
    let sd = seams.x, ed = seams.z;
    const arc = seams.y, rowsN = seams.w, rimS = step(seams.z, -0.5);
    if (seamMap) {
      // (the seam's and the open edge's distances at the pixel, from character/tailor's seamMap; where its signed distance
      // crosses zero between two seams' sides, well short of its unsigned one, it is not a seam: the unsigned one is used)
      const f = texture(seamMap.map, uvn), S = seamMap.seam ?? 0.02, E = seamMap.edge ?? 0.032, E0 = seamMap.below ?? 0.004;
      const r = f.r.mul(2).sub(1).mul(S), un = f.g.mul(S);
      const tol = max(float((seamMap.texel ?? 0.0015) * 1.5), fwidth(uvn).length().mul(uvScale));
      sd = select(abs(r).add(tol).lessThan(un), un, r);
      ed = select(rimS.greaterThan(0.5), float(-1), f.b.mul(E + E0).sub(E0));
    }
    const edgeOn = step(-0.5, ed);
    const nr = abs(rowsN), both = step(rowsN, -0.5), side = select(both.greaterThan(0.5), abs(sd), sd);
    const tw = perLook(L => float((L.threadWidth ?? (L.look === 'denim' ? 0.0004 : 0.00045)) / 2)), sl = perLook(L => float(L.stitch ?? (L.look === 'denim' ? 0.0034 : 0.003)));
    const g1 = perLook(L => float(L.rowGap?.[0] ?? (L.look === 'denim' ? 0.0042 : 0.004))), g2 = perLook(L => float(L.rowGap?.[1] ?? (L.look === 'denim' ? 0.0105 : 0.0095)));
    // (a stitch: the thread surfacing for most of its length, a gap where it goes through; drawn as a raised dash)
    const dashAt = x => { const fr = fract(x.div(sl)); return smoothstep(0.08, 0.2, fr).mul(float(1).sub(smoothstep(0.78, 0.9, fr))); };
    const row = off => exp(side.sub(off).div(tw).pow(2).negate());
    const stitch = row(g1).add(row(g2).mul(step(1.5, nr))).mul(dashAt(arc)).mul(step(0.5, nr)).mul(fade(float(1).div(sl), vec2(arc, sd)));
    // (the seam: a fine groove where the cloths meet, the allowance folded under the stitched side a low ridge)
    const groove = exp(sd.div(0.0006).pow(2).negate()).mul(step(abs(sd), 0.049));
    const ridge = smoothstep(0.0005, 0.002, side).mul(float(1).sub(smoothstep(g2.add(0.002), g2.add(0.004), side))).mul(step(0.5, nr));
    h = h.sub(groove.mul(0.00045)).add(ridge.mul(0.00022)).add(stitch.mul(0.00011));
    col = col.mul(float(1).sub(groove.mul(0.25)));
    // the hem: folded over a couple of centimetres in, stitched along it (dashes along the rest-space position); rows
    // parallel to an edge where a look asks for them
    const hemF = perLook(L => float(L.hem === false ? 0 : (L.hem?.fold ?? 0.017))), hemS = perLook(L => float(L.hem === false ? -1 : (L.hem?.stitch ?? 0.012)));
    const hd = ed, pathArc = g.x.add(g.y).add(g.z);
    const hemFold = exp(hd.sub(hemF).div(0.003).pow(2).negate()).mul(edgeOn).mul(step(0.001, hemF));
    let edgeStitch = exp(hd.sub(hemS).div(tw).pow(2).negate()).mul(edgeOn).mul(step(0, hemS));
    const eCount = perLook(L => float(L.edgeRows?.count ?? 0)), eSp = perLook(L => float(L.edgeRows?.spacing ?? 0.006)), eFirst = perLook(L => float(L.edgeRows?.first ?? 0.005));
    const eu = hd.sub(eFirst).div(eSp), eRow = exp(fract(eu.add(0.5)).sub(0.5).mul(eSp).div(tw).pow(2).negate()).mul(step(-0.5, eu)).mul(step(eu, eCount.sub(0.5))).mul(step(0.5, eCount));
    edgeStitch = max(edgeStitch, eRow.mul(edgeOn));
    const eDash = select(eCount.greaterThan(0.5), dashAt(arc), dashAt(pathArc));
    const hemSt = edgeStitch.mul(eDash).mul(fade(float(1).div(sl), g));
    h = h.add(hemFold.mul(0.0006)).add(hemSt.mul(0.0001)).sub(exp(hd.div(0.0012).pow(2).negate()).mul(edgeOn).mul(0.0004));
    const thread = perLook(L => (L.thread ? vec3(...L.thread) : THREAD[L.look]?.[0] ? vec3(...THREAD[L.look][0]) : vec3(...(L.tint ?? [0.5, 0.5, 0.5])).mul(0.8)));
    // (the thread shaded round itself: lit along its crown, darker at its sides)
    const st = stitch.add(hemSt).clamp(0, 1);
    col = mix(col, thread.mul(st.mul(0.35).add(0.65)), st.mul(0.8));
    rough = mix(rough, float(0.7), st.mul(0.5));
    col = col.mul(float(1).sub(rimS.mul(0.4))).mul(float(1).sub(exp(hd.div(0.0015).pow(2).negate()).mul(edgeOn).mul(0.15)));
    if (wear > 0) {
      // worn paler where the seams' ridges and the hems' folds rub
      const rub = ridge.mul(0.7).add(hemFold).clamp(0, 1).mul(wear).mul(vnoise(g.mul(300)).mul(0.6).add(0.4));
      col = mix(col, col.mul(1.35).add(vec3(0.04, 0.05, 0.07).mul(is('denim'))), rub.mul(0.5));
    }
  } else if (seams) {
    const sd = seams.x, arc = seams.y, hd = seams.z, rimS = step(hd, -0.5);
    h = h.add(exp(sd.div(0.003).pow(2).negate()).mul(0.0007)).sub(exp(sd.div(0.0007).pow(2).negate()).mul(0.0005));
    const dash = smoothstep(0.12, 0.28, fract(arc.div(0.0032))).mul(float(1).sub(smoothstep(0.72, 0.88, fract(arc.div(0.0032)))));
    const rows = perLook(L => float(THREAD[L.look]?.[1] ?? 1));
    const row1 = exp(sd.sub(0.0048).div(0.00055).pow(2).negate()), row2 = exp(sd.sub(0.0108).div(0.00055).pow(2).negate()).mul(step(1.5, rows));
    const stitch = row1.add(row2).mul(dash).mul(step(0.5, rows)).mul(fade(float(1 / 0.0032), vec2(arc, sd)));
    // the hem: folded over a couple of centimetres in, stitched along it (the dash along the rest-space position)
    const hemOn = step(-0.5, hd);
    const hemFold = exp(hd.sub(0.017).div(0.003).pow(2).negate()).mul(hemOn);
    const hdash = smoothstep(0.12, 0.28, fract(g.x.add(g.y).add(g.z).div(0.0032))).mul(float(1).sub(smoothstep(0.72, 0.88, fract(g.x.add(g.y).add(g.z).div(0.0032)))));
    const hemStitch = exp(hd.sub(0.012).div(0.0005).pow(2).negate()).mul(hdash).mul(hemOn).mul(fade(float(1 / 0.0032), g));
    h = h.add(hemFold.mul(0.0006)).add(stitch.add(hemStitch).mul(0.00012)).sub(exp(hd.div(0.0012).pow(2).negate()).mul(hemOn).mul(0.0004));
    const thread = perLook(L => (THREAD[L.look]?.[0] ? vec3(...THREAD[L.look][0]) : vec3(...(L.tint ?? [0.5, 0.5, 0.5])).mul(0.8)));
    col = mix(col, thread, stitch.add(hemStitch).clamp(0, 1).mul(0.85));
    // (the cut edge and the inside of a rim: darker)
    col = col.mul(float(1).sub(rimS.mul(0.4))).mul(float(1).sub(exp(hd.div(0.0015).pow(2).negate()).mul(hemOn).mul(0.15)));
    if (wear > 0) {
      // worn paler where the seams' ridges and the hems' folds rub
      const rub = exp(sd.div(0.0035).pow(2).negate()).add(hemFold).clamp(0, 1).mul(wear).mul(vnoise(g.mul(300)).mul(0.6).add(0.4));
      col = mix(col, col.mul(1.35).add(vec3(0.04, 0.05, 0.07).mul(is('denim'))), rub.mul(0.55));
    }
  }
  // folds where the joints bend
  let foldKeep = float(1);
  if (wrinkles) {
    const along = wrinkles.attr.z, side = wrinkles.attr.w, big = foldV.y;   // hips, shoulders and the waist fold more loosely
    const lam = mix(float(0.024), float(0.036), big), amp = mix(float(0.0024), float(0.0032), big);
    // (where a triangle's corners are in two regions, each measured `along` from its own joint: across it the folds' phase
    // runs several times faster than along any one limb, fine stripes and checks a pixel or two wide. The folds fade
    // there by how fast it runs: its gradient over the rest-space surface, from the pixel's derivatives, in waves per
    // wavelength, is at most 1 on a limb's own triangles, where `along` is a distance along one axis)
    const ph = along.div(lam), sx = g.dFdx(), sy = g.dFdy(), cr = sx.cross(sy);
    const phGrad = length(sy.cross(cr).mul(ph.dFdx()).add(cr.cross(sx).mul(ph.dFdy()))).div(cr.dot(cr).max(1e-30));
    foldKeep = float(1).sub(smoothstep(1.5, 3, phGrad.mul(lam)));
    const bend = foldV.x.mul(foldKeep);
    const wob = vnoise(g.mul(22)).mul(2.6).add(vnoise(g.mul(60)).mul(0.6));
    const closing = smoothstep(-0.25, 0.45, side), opening = smoothstep(-0.2, -0.6, side);
    const folds = sin(along.div(lam).mul(2 * Math.PI).add(wob)).mul(amp).mul(closing);
    // (the stretched side: long shallow pull lines along the limb)
    const pull = sin(g.x.mul(170).add(g.z.mul(170)).add(wob)).mul(0.00012).mul(opening);
    h = h.add(folds.add(pull).mul(bend));
    col = col.mul(float(1).sub(bend.mul(closing).mul(0.12).mul(sin(along.div(lam).mul(2 * Math.PI).add(wob)).mul(-0.5).add(0.5))));
  }
  // wear and dust where the body's heights say
  if (body) {
    const front = smoothstep(0.15, 0.5, nG.z), back = smoothstep(0.15, 0.5, nG.z.negate());
    const y = g.y, n3 = vnoise(g.mul(180)), n4 = vnoise(g.mul(45));
    if (wear > 0) {
      const thigh = smoothstep(body.kneeY + 0.06, body.kneeY + 0.14, y).mul(float(1).sub(smoothstep(body.hipY - 0.12, body.hipY - 0.02, y))).mul(front);
      const knee = exp(y.sub(body.kneeY).div(0.045).pow(2).negate()).mul(front);
      const seat = exp(y.sub(body.hipY - 0.05).div(0.05).pow(2).negate()).mul(back).mul(smoothstep(0.03, 0.08, abs(g.x)));
      // (whiskers: pale streaks fanning from the front of each hip, where a seated leg creases the cloth)
      const whisk = wrinkles ? foldV.z.mul(foldKeep).mul(front)
        .mul(pow(sin(wrinkles.attr.z.div(0.022).mul(2 * Math.PI).add(vnoise(g.mul(30)).mul(2))).mul(0.5).add(0.5), 6)) : float(0);
      let creases = float(0);
      if (body.hipX != null) {
        // whiskers: pale streaks fanning from the crotch out across the fronts of the hips, sloping down outward; and
        // honeycombs: short pale bars stacked across the back of each knee, where it bends
        const cy = body.crotchY ?? body.hipY - 0.08, ax = abs(g.x), xo = ax.sub(0.025), yo = y.sub(cy + 0.035);
        const sl = yo.add(xo.mul(0.42)).add(vnoise(g.mul(28)).sub(0.5).mul(0.012));
        const wk = pow(cos(sl.div(0.0165).mul(2 * Math.PI)).mul(0.5).add(0.5), 7).mul(smoothstep(0.0, 0.03, xo)).mul(float(1).sub(smoothstep(0.09, 0.14, xo)))
          .mul(smoothstep(-0.055, -0.02, yo)).mul(float(1).sub(smoothstep(0.02, 0.05, yo))).mul(front).mul(vnoise(g.mul(vec3(18, 60, 18))).mul(0.8).add(0.4));
        const lx = abs(ax.sub(body.hipX)), ky = y.sub(body.kneeY + 0.01).add(vnoise(g.mul(vec3(40, 10, 40))).sub(0.5).mul(0.01));
        const hc = pow(cos(ky.div(0.019).mul(2 * Math.PI)).mul(0.5).add(0.5), 6).mul(float(1).sub(smoothstep(0.025, 0.05, lx))).mul(exp(ky.div(0.04).pow(2).negate())).mul(back);
        creases = wk.add(hc.mul(0.9));
        h = h.sub(creases.mul(0.00012).mul(is('denim')));
      }
      // (worn indigo: the thighs' fronts paler toward their middles, the knees most, the seat; the creases' streaks)
      const thighMid = body.hipX != null ? exp(abs(g.x).sub(body.hipX + 0.01).div(0.05).pow(2).negate()).mul(0.5).add(0.5) : float(1);
      const denimFade = thigh.mul(0.85).mul(thighMid).add(knee.mul(1.0)).add(seat.mul(0.45)).add(whisk.mul(0.6)).add(creases.mul(1.1)).mul(n4.mul(0.8).add(0.45)).clamp(0, 1).mul(wear).mul(is('denim'));
      col = mix(col, col.mul(vec3(2.3, 2.25, 1.9)).add(vec3(0.045, 0.07, 0.11)), denimFade.mul(0.72));
      // canvas: sun-faded across the shoulders, worn paler at the elbows
      const sun = smoothstep(0.35, 0.8, nG.y).mul(is('canvas')).mul(wear);
      col = mix(col, col.mul(1.25).add(vec3(0.03, 0.025, 0.015)), sun.mul(0.5));
      if (wrinkles) { const el = foldV.w.mul(is('canvas')).mul(wear); col = mix(col, col.mul(1.2), el.mul(n3).mul(0.6)); }
    }
    if (dust > 0 || knees > 0) {
      const dustCol = vec3(0.6, 0.5, 0.38);
      // (fine: a powder settled in the weave, heaviest at the hem and the boots' soles and toes, thinning upward)
      const low = float(1).sub(smoothstep(body.ankleY - 0.06, body.ankleY + 0.2, y)).pow(1.5);
      const kneeD = exp(y.sub(body.kneeY - 0.015).div(0.05).pow(2).negate()).mul(front).mul(knees);
      const grain = vnoise(g.mul(420)).mul(0.25).add(vnoise(g.mul(110)).mul(0.2)).add(0.55);
      const d = low.mul(dust).add(kneeD).mul(grain).clamp(0, 1).mul(0.5);
      col = mix(col, dustCol, d); rough = mix(rough, float(1), d); sh = sh.mul(float(1).sub(d));
      h = h.add(vnoise(g.mul(2500)).mul(0.00002).mul(d));
    }
  }
  // details in the rest space: pockets, flaps, buttons, snaps, rivets, belt loops, a placket, a fly
  if (details?.length) {
    for (const D of details) {
      let n = D.side === 'back' ? [0, 0, -1] : [0, 0, 1], r = D.side === 'back' ? [-1, 0, 0] : [1, 0, 0], u = [0, 1, 0];
      if (D.normal) {
        // (on any surface: its own frame, across and up it)
        const l = Math.hypot(...D.normal); n = D.normal.map(x => x / l);
        const rr = Math.abs(n[1]) < 0.95 ? [n[2], 0, -n[0]] : [1, 0, 0], rl = Math.hypot(...rr); r = rr.map(x => x / rl);
        u = [n[1] * r[2] - n[2] * r[1], n[2] * r[0] - n[0] * r[2], n[0] * r[1] - n[1] * r[0]];
      }
      const c = vec3(...D.at), d = g.sub(c), lx = d.dot(vec3(...r)), ly = D.normal ? d.dot(vec3(...u)) : d.y;
      const facing = D.normal ? smoothstep(0.4, 0.75, nG.dot(vec3(...n))).mul(float(1).sub(smoothstep(0.006, 0.014, abs(d.dot(vec3(...n))))))
        : smoothstep(0.1, 0.35, nG.dot(vec3(...n))).mul(float(1).sub(smoothstep(0.05, 0.09, abs(d.dot(vec3(...n))))));
      const on = D.garment != null && garment ? step(D.garment - 0.5, garment).mul(step(garment, D.garment + 0.5)).mul(facing) : facing;
      const [w, hh] = D.size ?? [0.1, 0.12];
      const box = (x, y, bw, bh) => smoothstep(0.0015, 0, abs(x).sub(bw / 2)).mul(smoothstep(0.0015, 0, abs(y).sub(bh / 2)));
      const edge = (x, y, bw, bh, inset, wd) => { const e = max(abs(x).sub(bw / 2 - inset), abs(y).sub(bh / 2 - inset)); return exp(e.div(wd).pow(2).negate()); };
      const dashes = (x, y) => smoothstep(0.12, 0.28, fract(x.add(y).div(0.0032))).mul(float(1).sub(smoothstep(0.72, 0.88, fract(x.add(y).div(0.0032)))));
      const thread = vec3(...(D.thread ?? [0.5, 0.42, 0.3]));
      const button = (x, y, rad, colr, holes = true) => {
        const rho = sqrt(x.mul(x).add(y.mul(y))), inB = smoothstep(rad, rad * 0.85, rho);
        h = h.add(sqrt(float(1).sub(rho.div(rad).pow(2)).max(0)).mul(rad * 0.25).mul(on));
        col = mix(col, vec3(...colr), inB.mul(on));
        if (holes) { const hx = abs(x).sub(rad * 0.3), hy = abs(y).sub(rad * 0.3); col = col.mul(float(1).sub(smoothstep(rad * 0.16, rad * 0.08, sqrt(hx.mul(hx).add(hy.mul(hy)))).mul(on).mul(0.7))); }
        rough = mix(rough, float(D.rough ?? 0.35), inB.mul(on)); if (D.metal) metal = max(metal, inB.mul(on).mul(D.metal));
        sh = sh.mul(float(1).sub(inB.mul(on)));
      };
      switch (D.kind) {
        case 'eyelet': {
          // an embroidered eyelet: a ring of satin stitches (raised, its stitches running across it) round a dark hole
          const R = D.r ?? 0.0027, rho = sqrt(lx.mul(lx).add(ly.mul(ly))), ang = atan(ly, lx);
          const ringM = smoothstep(R * 0.42, R * 0.52, rho).mul(float(1).sub(smoothstep(R * 0.92, R, rho))).mul(on), hole = float(1).sub(smoothstep(R * 0.36, R * 0.46, rho)).mul(on);
          const satin = cos(ang.mul(42)).mul(0.5).add(0.5);
          h = h.add(ringM.mul(float(0.00025).add(satin.mul(0.00005)))).sub(hole.mul(0.0007));
          col = mix(col, thread.mul(satin.mul(0.25).add(0.75)), ringM.mul(0.9)); col = mix(col, vec3(0.015, 0.012, 0.01), hole.mul(0.92));
          sh = sh.mul(float(1).sub(hole));
          break;
        }
        case 'button': case 'snap': case 'rivet': {
          const rad = D.r ?? (D.kind === 'rivet' ? 0.0035 : D.kind === 'snap' ? 0.0065 : 0.0055);
          button(lx, ly, rad, D.colour ?? (D.kind === 'rivet' ? [0.55, 0.3, 0.14] : [0.85, 0.82, 0.74]), D.kind === 'button');
          break;
        }
        case 'patch': case 'flap': {
          // a pocket: the patch a little raised, its edge, its stitching 4 mm in; a flap over its top with a shadow under it
          const inside_ = box(lx, ly, w, hh);
          h = h.add(inside_.mul(0.0004).mul(on)).add(edge(lx, ly, w, hh, 0, 0.0012).mul(0.0005).mul(on));
          const st = edge(lx, ly, w, hh, 0.004, 0.0005).mul(dashes(lx, ly)).mul(on).mul(fade(float(1 / 0.0032), g));
          h = h.add(st.mul(0.0001)); col = mix(col, thread, st.mul(0.8));
          if (D.kind === 'flap' || D.flap) {
            const fh = D.flapH ?? hh * 0.35, fy = ly.sub(hh / 2 - fh / 2);
            const flap = box(lx, fy, w + 0.004, fh);
            h = h.add(flap.mul(0.0009).mul(on));
            const shadow = smoothstep(0.004, 0, abs(fy.add(fh / 2 + 0.002))).mul(smoothstep(0.002, 0, abs(lx).sub(w / 2))).mul(on);
            col = col.mul(float(1).sub(shadow.mul(0.45)));
            const fst = edge(lx, fy, w + 0.004, fh, 0.004, 0.0005).mul(dashes(lx, fy)).mul(on).mul(flap);
            col = mix(col, thread, fst.mul(0.8));
            if (D.button !== false) button(lx, fy.add(fh / 2 - 0.009), D.buttonR ?? 0.005, D.buttonColour ?? [0.82, 0.79, 0.7], !D.snap);
          }
          break;
        }
        case 'loop': {
          // a belt loop: a raised strip with bar tacks at its ends
          const strip = box(lx, ly, w, hh);
          h = h.add(strip.mul(0.0014).mul(on)).add(edge(lx, ly, w, hh, 0, 0.0008).mul(0.0004).mul(on));
          const tack = exp(abs(ly).sub(hh / 2 - 0.003).div(0.0012).pow(2).negate()).mul(strip).mul(on);
          col = mix(col.mul(float(1).sub(edge(lx, ly, w, hh, 0, 0.0008).mul(on).mul(0.25))), thread, tack.mul(0.7));
          break;
        }
        case 'placket': {
          // a shirt's button band down its front: two folded edges, a row of stitches each side, buttons
          const pw = D.width ?? 0.032, inBand = smoothstep(0.002, 0, abs(lx).sub(pw / 2)).mul(step(D.bottom ?? -10, g.y)).mul(step(g.y, D.top ?? 10));
          h = h.add(exp(abs(lx).sub(pw / 2).div(0.0015).pow(2).negate()).mul(0.0006).mul(inBand.max(0)).mul(on));
          const st = exp(abs(lx).sub(pw / 2 - 0.004).div(0.0005).pow(2).negate()).mul(dashes(ly, float(0))).mul(on).mul(step(D.bottom ?? -10, g.y)).mul(step(g.y, D.top ?? 10));
          col = mix(col, thread, st.mul(0.7));
          const sp = D.spacing ?? 0.09, k = floor(ly.div(sp).add(0.5)), by = ly.sub(k.mul(sp));
          const inRange = step(D.bottom ?? -10, g.y.add(0.01)).mul(step(g.y, (D.top ?? 10) - 0.02));
          const rho = sqrt(lx.mul(lx).add(by.mul(by))), rad = D.r ?? 0.0055, inB = smoothstep(rad, rad * 0.85, rho).mul(inRange).mul(on);
          h = h.add(sqrt(float(1).sub(rho.div(rad).pow(2)).max(0)).mul(rad * 0.25).mul(inRange).mul(on));
          col = mix(col, vec3(...(D.colour ?? [0.85, 0.82, 0.74])), inB);
          col = col.mul(float(1).sub(smoothstep(rad * 0.16, rad * 0.08, sqrt(abs(lx).sub(rad * 0.3).pow(2).add(abs(by).sub(rad * 0.3).pow(2)))).mul(inB).mul(0.7)));
          rough = mix(rough, float(0.3), inB); sh = sh.mul(float(1).sub(inB));
          break;
        }
        case 'fly': {
          // a fly's J of stitching: down the front beside the centre, curving in at its foot
          const fx = lx.sub(D.offset ?? 0.032), depth = D.depth ?? 0.16, t_ = ly.negate().div(depth).clamp(0, 1);
          const curve = fx.add(t_.pow(4).mul(D.offset ?? 0.032));
          const line = exp(curve.div(0.0006).pow(2).negate()).mul(step(ly, 0.0)).mul(step(ly.negate(), depth)).mul(dashes(ly, fx)).mul(on);
          col = mix(col, thread, line.mul(0.85)); h = h.add(line.mul(0.0001)).add(exp(lx.div(0.0012).pow(2).negate()).mul(step(ly, 0)).mul(step(ly.negate(), depth)).mul(on).mul(-0.0004));
          break;
        }
      }
    }
  }
  // sweat soaked up from a band: darker toward it, a ragged tide line at its edge with a little salt in it
  if (stain) {
    const s = stain.attr, amt = stain.amount ?? 1;
    const edge = s.sub(float(0.011).add(vnoise(g.mul(45)).mul(0.009)).add(vnoise(g.mul(170)).mul(0.003)));
    const soaked = smoothstep(0.003, -0.006, edge), tide = exp(edge.div(0.0012).pow(2).negate()).mul(step(-0.03, s));
    const onBand = smoothstep(0.0005, -0.002, s);
    col = col.mul(float(1).sub(soaked.mul(0.28).mul(amt))).mul(float(1).sub(onBand.mul(0.18).mul(amt)));
    col = mix(col, col.mul(0.6).add(vec3(0.36, 0.34, 0.3)), tide.mul(0.22).mul(amt));
    rough = mix(rough, rough.mul(0.85), soaked.mul(amt));
  }
  if (ao) col = col.mul(ao);
  // the inside of the garment (both faces drawn): in its own shade
  if (inside) col = col.mul(select(faceDirection.lessThan(0), float(0.35), float(1)));
  m.colorNode = vec4(col, 1);
  m.roughnessNode = rough; m.metalnessNode = metal;
  if (looks.some(L => specOf(L) !== 1)) m.specularIntensityNode = perLook(L => float(specOf(L)));
  if (shadowOffset > 0) m.receivedShadowPositionNode = positionWorld.add(normalWorld.mul(shadowOffset));
  if (shadowLift > 0) m.receivedShadowNode = Fn(([shadow]) => shadow.mul(1 - shadowLift).add(shadowLift));
  m.sheenNode = sh; m.sheenRoughnessNode = float(0.75); m.sheenColorNode = col.mul(1.3).min(vec3(1));
  if (anyWet) { const W = waterFilm(wetW, perLook(L => float(filmOf(L))), float(0)); m.clearcoatNode = W.coat; m.clearcoatRoughnessNode = W.rough; m.clearcoatNormalNode = W.normal; }
  const baseN = normalMap ? normalMapNode(texture(normalMap, uvn), vec2(1, -1)) : normalView;
  if (normalMap) { m.normalMap = normalMap; m.normalScale.set(1, -1); }
  if (seams || wrinkles || details?.length || stain || looks.some(L => ['denim', 'canvas', 'flannel', 'twill', 'leather', 'neoprene', 'lycra', 'boardshort'].includes(L.look) || L.matted || L.folds)) m.normalNode = bumpNormal(h, baseN);
  return m;
}

// hair lit along its strands (Kajiya and Kay's model, with Marschner's two highlights): a white one from the hairs'
// surfaces, shifted toward their tips, and a coloured one from light that went through them, shifted toward their roots;
// the diffuse light by the angle to the strand, softened round the hair's volume. The tangent is the strands' direction
// (a geometry 'tangent' attribute, carried through skinning); the normal is the head's under them, the same on both faces
class HairLightingModel extends PhysicalLightingModel {
  direct({ lightDirection, lightColor, reflectedLight }, builder) {
    const m = builder.material, L = lightDirection, V = positionViewDirection, N = normalViewGeometry;
    const T = modelViewMatrix.mul(vec4(tangentLocal, 0)).xyz.normalize(), Hh = L.add(V).normalize(), nl = N.dot(L);
    const sinTL = sqrt(float(1).sub(T.dot(L).pow(2)).max(0));
    const diff = mix(nl.add(0.5).div(1.5).clamp(), sinTL.mul(nl.add(0.6).div(1.6).clamp()), 0.5);
    reflectedLight.directDiffuse.addAssign(diff.mul(lightColor).mul(diffuseColor.rgb).mul(1 / Math.PI));
    const kk = (shift, e) => { const t = T.add(N.mul(shift)).normalize(), th = t.dot(Hh); return smoothstep(-1, 0, th).mul(pow(sqrt(float(1).sub(th.mul(th)).max(0)), e)); };
    const shadow = nl.add(0.35).div(1.35).clamp();
    const spec = vec3(kk(m.shift1Node, 80).mul(0.12)).add(diffuseColor.rgb.mul(kk(m.shift2Node, 20)).mul(0.3).mul(m.sparkleNode));
    reflectedLight.directSpecular.addAssign(spec.mul(lightColor).mul(shadow).mul(m.hairSpecNode));
  }
}
export class HairNodeMaterial extends MeshPhysicalNodeMaterial {
  static get type() { return 'HairNodeMaterial'; }
  constructor(params) { super(params); this.shift1Node = float(-0.07); this.shift2Node = float(0.12); this.sparkleNode = float(1); this.hairSpecNode = float(1); }
  setupLightingModel() { return new HairLightingModel(false, false, false, false, false, false); }
}

// hair cards; `strands` breaks their edges into strands (the alpha's cut varies along each card at hair scale, so a
// hairline or a ponytail's edge is a fringe of hairs, not a solid edge). With `tangents` (cards from character/hair, an
// atlas from its strandAtlas: red each hair's shade, green root to tip, blue each hair's number, alpha the hairs) the
// hair is lit along its strands (HairNodeMaterial), darker at the roots (`along`: a node 0 root .. 1 tip, else the
// atlas's green), each hair its own shade and its highlights a little shifted from its neighbours'; soft: the blended
// pass for the cards' soft edges (drawn after a cut-out pass of the same cards: no sorting needed, the fringe smooth).
// (A ponytail that hangs: turn its cards on the CPU with character/hair's turnCards each frame, before skinning.)
export function hairMaterial({ map, tint = [0.3, 0.22, 0.15], alphaTest = 0.45, strands = true, tangents = false, along = null, soft = false, highlight = 1, wet = 0 } = {}) {
  // wet (0..1): hair soaked dark (water fills between the fibres: chosen, 45 % darker) and glossier (the film's sharp lobe)
  if (wet > 0) { tint = tint.map(v => v * (1 - 0.45 * wet)); highlight *= 1 + 0.8 * wet; }
  if (tangents) {
    const m = new HairNodeMaterial({ side: DoubleSide });
    const uvn = uv(), t = texture(map, uvn), root = along ?? t.g;
    const c = vec3(...tint).mul(float(0.42).add(t.r.sub(0.5).mul(0.4))).mul(mix(float(0.5), float(1), smoothstep(0, 0.45, root)));
    // (the cut-out pass keeps only where the hairs are dense; the blended pass draws the rest, so thin hairs averaged by
    // the texture's mips fade instead of breaking into blocks)
    const a = t.a;
    m.colorNode = vec4(c, 1); m.normalNode = normalViewGeometry;
    if (soft) { m.transparent = true; m.depthWrite = false; m.opacityNode = a.mul(0.95); m.alphaTest = 0.03; }
    else { m.opacityNode = a; m.alphaTest = alphaTest; }
    m.shift1Node = float(-0.07).add(t.b.sub(0.5).mul(0.12)); m.shift2Node = float(0.12).add(t.b.sub(0.5).mul(0.16));
    m.sparkleNode = float(0.7).add(t.r.mul(0.6)); m.hairSpecNode = float(highlight);
    m.roughness = 0.55 - 0.2 * wet; m.specularIntensity = 0.3 + 0.3 * wet;
    return m;
  }
  const m = new MeshPhysicalNodeMaterial({ side: 2 });
  const t = texture(map, uv());
  const strand = luminance(t.rgb);
  // (a strand's own shade: a little lighter or darker along it)
  // (and wet, hair hangs in locks: some a few millimetres wide, dark between)
  const vary = (strands ? vnoise(vec3(uv().x.mul(900), uv().y.mul(60), 0)).sub(0.5).mul(0.25) : float(0)).add(wet > 0 ? vnoise(vec3(uv().x.mul(130), uv().y.mul(9), 4)).sub(0.5).mul(0.9 * wet) : 0);
  m.colorNode = vec4(vec3(...tint).mul(strand.mul(1.5).add(0.35)).mul(float(1).add(vary)), t.a);
  m.opacityNode = strands ? t.a.mul(float(0.75).add(vnoise(vec3(uv().x.mul(1400), uv().y.mul(40), 1)).mul(0.5))) : t.a;
  m.alphaTest = alphaTest;
  m.roughness = 0.42 - 0.2 * wet;
  m.sheen = 0.8 * (1 - 0.85 * wet); m.sheenRoughness = 0.35; m.sheenColorNode = vec3(...tint).mul(1.8).min(vec3(1));
  m.specularIntensity = 0.6;
  return m;
}
// an eyeball. With `irises` ([{ c: [u, v], r }] in the texture: each iris's centre and radius) the iris gets fibres
// running out from the pupil and a dark limbal ring where it meets the white; with `sclera` too, the white is warm grey,
// darker and pinker toward its edges, with fine vessels
export function eyeMaterial({ map, irises = null, limbus = 1.45, sclera = false } = {}) {
  // (MakeHuman's eye texture holds the cornea's layer nearly transparent: the cornea is its own part, corneaMaterial)
  const m = new MeshPhysicalNodeMaterial();
  const uvn = uv(), t = texture(map, uvn);
  let col = t.rgb;
  if (irises?.length) {
    let ring = float(0), fib = float(0), inIris = float(0);
    for (const I of irises) {
      const d = uvn.sub(vec2(...I.c)), r = length(d).div(I.r * limbus), ang = atan(d.y, d.x);
      ring = max(ring, smoothstep(0.78, 0.97, r).mul(float(1).sub(smoothstep(1.0, 1.12, r))));
      const iris = float(1).sub(smoothstep(0.92, 1.0, r)).mul(smoothstep(0.3, 0.42, r));
      fib = max(fib, iris.mul(vnoise(vec3(ang.mul(26), r.mul(9), 0)).sub(0.5)));
      inIris = max(inIris, iris);
    }
    col = col.mul(float(1).sub(ring.mul(0.6))).mul(float(1).add(fib.mul(0.5)));
    if (sclera) {
      // the white is not paper white: a little warm and grey, toward its edges darker (the lids' shade) and pinker, with
      // fine red vessels running in from the corners
      let rmin = float(9), angN = float(0);
      for (const I of irises) { const d = uvn.sub(vec2(...I.c)), r = length(d).div(I.r * limbus); angN = select(r.lessThan(rmin), atan(d.y, d.x), angN); rmin = min(rmin, r); }
      const white = smoothstep(1.02, 1.15, rmin);
      const vq = vec3(angN.mul(5), rmin.mul(2.2), 0), vessel = pow(float(1).sub(abs(vnoise(vq).mul(2).sub(1))), 18).add(pow(float(1).sub(abs(vnoise(vq.mul(2.3).add(4.1)).mul(2).sub(1))), 26).mul(0.6));
      const toEdge = smoothstep(1.7, 3.0, rmin);
      let w = col.mul(vec3(0.9, 0.86, 0.82)).mul(float(1).sub(toEdge.mul(0.35)));
      w = mix(w, w.mul(vec3(1.05, 0.88, 0.86)), toEdge.mul(0.5));
      w = mix(w, vec3(0.55, 0.12, 0.1), vessel.mul(smoothstep(1.4, 2.6, rmin)).mul(0.45).mul(fade(float(400), uvn.mul(vec2(1, 1)))));
      col = mix(col, w, white);
    }
    m.roughnessNode = mix(float(0.22), float(0.35), inIris);
  } else m.roughness = 0.25;
  m.colorNode = vec4(col, t.a); m.opacityNode = t.a; m.alphaTest = 0.5;
  m.clearcoat = 1; m.clearcoatRoughness = 0.02; m.specularIntensity = 0.8;
  return m;
}
// the cornea over an eye: clear, wet and sharp: only its reflections (the fire's highlight, the sky) are added to what
// is behind it
export function corneaMaterial() {
  const m = new MeshPhysicalNodeMaterial({ transparent: true, depthWrite: false, blending: AdditiveBlending });
  m.colorNode = vec4(0, 0, 0, 1); m.roughness = 0.025; m.metalness = 0; m.specularIntensity = 1; m.ior = 1.376;
  m.clearcoat = 1; m.clearcoatRoughness = 0.01;
  return m;
}
// brows and lashes as cards of hairs: each hair a little different in shade, the lashes darker toward the lids and with
// some thickness (the cut lower), a hair's sheen
export function cardMaterial({ map, tint = [0.2, 0.15, 0.1], alphaTest = 0.3, role = null } = {}) {
  const m = new MeshPhysicalNodeMaterial({ side: 2 });
  const t = texture(map, uv());
  const shade = vnoise(vec3(uv().x.mul(700), uv().y.mul(80), 0)).sub(0.5).mul(0.35);
  const c = role === 'lashes' ? vec3(...tint).mul(0.35) : vec3(...tint).mul(0.8).mul(float(1).add(shade));
  m.colorNode = vec4(c, t.a);
  if (role === 'lashes' || role === 'brows') {
    // (blended, not cut: each hair's soft edge kept, the card's thickness felt; drawn after the skin)
    m.transparent = true; m.depthWrite = false; m.alphaTest = 0.02;
    m.opacityNode = t.a.mul(role === 'lashes' ? 1.15 : 1.2).min(1);
  } else { m.opacityNode = t.a; m.alphaTest = alphaTest; }
  m.roughness = 0.45; m.sheen = 0.5; m.sheenRoughness = 0.4; m.sheenColorNode = vec3(...tint).mul(1.5).min(vec3(1));
  return m;
}
export function teethMaterial({ map } = {}) {
  const m = new MeshPhysicalNodeMaterial();
  // (inside the mouth: less light reaches them than the face)
  m.colorNode = texture(map, uv()).mul(0.5);
  m.roughness = 0.38; m.clearcoat = 0.25; m.clearcoatRoughness = 0.2; m.specularIntensity = 0.4;
  return m;
}
// a tongue: its texture, wet, in the mouth's shade
export function tongueMaterial({ map = null, tint = [0.62, 0.3, 0.3] } = {}) {
  const m = new MeshPhysicalNodeMaterial();
  const c = map ? texture(map, uv()).rgb : vec3(...tint);
  m.colorNode = vec4(c.mul(0.5).mul(float(0.9).add(vnoise(positionLocal.mul(1500)).mul(0.2))), 1);
  m.roughness = 0.35; m.clearcoat = 0.5; m.clearcoatRoughness = 0.15;
  return m;
}
