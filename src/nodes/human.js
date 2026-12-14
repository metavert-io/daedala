// Materials for people in a page (three.js WebGPU, TSL; browser-safe): skin that glows warm where the light turns away
// (a wrapped, red-shifted diffuse: light scattered under the skin and out again a little way off) and through thin parts
// lit from behind (ears, fingers, the nose's wings), with pores and fine stubble; cloth by its weave (canvas duck,
// flannel in a plaid, denim, leather, felt, twill) over a garment's own folds; hair cards; eyes; brows and lashes.
//
//   import { skinMaterial, clothMaterial, hairMaterial, eyeMaterial, cardMaterial, teethMaterial } from 'daedala/nodes/human';
//   skinMaterial({ map, tint, stubble, thin })     map: the skin's colour texture; thin: a node 0..1 (1 thin: ears, fingers)
//   clothMaterial({ map, normalMap, aoMap, looks: [{ look, tint, pattern }], garment, uvScale })
//      garment: a node giving the look's index per vertex (several garments in one mesh); uvScale: metres per uv unit,
//      so a weave or a check has its real size
//   hairMaterial({ map, tint }), eyeMaterial({ map }), cardMaterial({ map, tint }), teethMaterial({ map })
// SkinNodeMaterial is the material class (MeshPhysicalNodeMaterial with `wrapNode`, `scatterColorNode`,
// `translucencyNode` and `thinNode`).
import { MeshPhysicalNodeMaterial, PhysicalLightingModel, MeshStandardNodeMaterial, AdditiveBlending, DoubleSide } from 'three/webgpu';
import {
  float, vec2, vec3, vec4, uv, texture, normalView, positionViewDirection, diffuseColor, positionLocal, mix, smoothstep, clamp, fract, floor,
  abs, sin, max, min, dot, step, fwidth, attribute, select, luminance, normalize, length, cos, pow, Fn, positionView, positionGeometry,
  normalGeometry, faceDirection, normalMap as normalMapNode, uniformArray, int, exp, atan, sqrt,
} from 'three/tsl';

class SkinLightingModel extends PhysicalLightingModel {
  direct({ lightDirection, lightColor, reflectedLight }, builder) {
    const m = builder.material;
    if (m.wrapNode) {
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
  }
  setupLightingModel() { return new SkinLightingModel(this.useClearcoat, this.useSheen, this.useIridescence, this.useAnisotropy, this.useTransmission, this.useDispersion); }
}

// value noise in 3D (cheap; for pores, weave irregularity)
const hash3 = p => fract(sin(dot(p, vec3(127.1, 311.7, 74.7))).mul(43758.5453));
const vnoise = Fn(([p]) => {
  const i = floor(p), f = fract(p), u = f.mul(f).mul(float(3).sub(f.mul(2)));
  const n = (x, y, z) => hash3(i.add(vec3(x, y, z)));
  return mix(mix(mix(n(0, 0, 0), n(1, 0, 0), u.x), mix(n(0, 1, 0), n(1, 1, 0), u.x), u.y), mix(mix(n(0, 0, 1), n(1, 0, 1), u.x), mix(n(0, 1, 1), n(1, 1, 1), u.x), u.y), u.z);
});
// fades a fine detail out where it would be finer than a pixel or two
const fade = (scaleNode, p) => float(1).sub(smoothstep(0.25, 0.7, fwidth(p).length().mul(scaleNode)));

// ---- relief as shading: a height field (metres) turned into the normal it gives (Mikkelsen's surface gradient: the
// height's change across the pixel against the surface's), on top of a base normal (a normal map's, or the mesh's)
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
// the mesh's rest space) the face gets its own detail: pores most on the nose and cheeks; lines by `age` (0..1, as
// MakeHuman's: 0.5 is 25 years, 1 is 90) across the forehead, crow's feet at the eyes' outer corners, the folds from the
// nose's wings to the mouth's corners; warmer nose, cheeks and ears; darker under the eyes; lips of their own (redder,
// finely lined, with a sheen); the mouth's inside dark; the tear ducts pink and the lower lids' rims wet; an oilier T-zone
// (a second, sharper specular lobe as a clear coat).
export function skinMaterial({ map, tint = [1, 1, 1], stubble = 0, thin = null, roughness = 0.52, face = null, age = 0.5, male = 0.5 } = {}) {
  const m = new SkinNodeMaterial();
  const uvn = uv(), base = texture(map, uvn).rgb.mul(vec3(...tint));
  // pores and fine unevenness, in the body's own space (1 mm and 5 mm), fading with distance
  const p = positionLocal;
  const pores = vnoise(p.mul(900)), blotch = vnoise(p.mul(140));
  const f = fade(float(900), p);
  let col = base.mul(float(0.96).add(blotch.mul(0.06))).mul(float(1).sub(pores.mul(0.05).mul(f)));
  if (stubble > 0) {
    // a few days' stubble where the skin texture is already shadowed by the beard (its darker, greyer jaw and lip)
    const beard = smoothstep(0.02, 0.09, base.r.sub(base.b).negate().add(0.32).sub(luminance(base).mul(0.5))).mul(stubble);
    const dots = step(0.62, vnoise(p.mul(2200))).mul(f);
    col = mix(col, col.mul(0.72), beard.mul(dots.mul(0.6).add(0.25)));
  }
  let rough = float(roughness).add(pores.sub(0.5).mul(0.12)).add(blotch.sub(0.5).mul(0.08));
  if (face) {
    const g = positionGeometry, F = face, yrs = Math.max(0, (age - 0.5) * 2 * 65 + 25);
    const lines = Math.min(1, Math.max(0, (yrs - 22) / 35));            // 0 at 22 years, 1 by 57
    const half = F.half ?? Math.abs(F.eyeL[0] - F.eyeR[0]) / 2, mw = Math.abs(F.mouthL[0] - F.mouth[0]);
    const front = smoothstep(0.1, 0.45, normalGeometry.z);
    // the regions
    const forehead = blob(g, [F.brow[0], F.brow[1] + 0.03, F.brow[2] - 0.004], [half * 1.9, 0.03, 0.05]).mul(front);
    const nose = blob(g, [F.nose[0], (F.nose[1] + F.brow[1]) / 2, F.nose[2] - 0.012], [0.016, (F.brow[1] - F.nose[1]) * 0.62, 0.04], 0.4);
    const tzone = max(forehead, nose);
    const eyeOff = s => [F[`eye${s}`][0], F[`eye${s}`][1], F[`eye${s}`][2]];
    const cheek = s => blob(g, [eyeOff(s)[0] + (s === 'L' ? 0.012 : -0.012), eyeOff(s)[1] - 0.032, eyeOff(s)[2] + 0.006], [0.026, 0.02, 0.03]);
    const cheeks = max(cheek('L'), cheek('R'));
    const noseTip = blob(g, [F.nose[0], F.nose[1] + 0.002, F.nose[2] - 0.006], [0.014, 0.012, 0.016]);
    const ears = max(blob(g, F.earL, [0.022, 0.035, 0.03], 0.3), blob(g, F.earR, [0.022, 0.035, 0.03], 0.3));
    const under = s => blob(g, [eyeOff(s)[0] + (s === 'L' ? 0.002 : -0.002), eyeOff(s)[1] - 0.0165, eyeOff(s)[2] + 0.009], [0.016, 0.0075, 0.016]);
    const underEye = max(under('L'), under('R'));
    const lipsUp = blob(g, [F.mouth[0], F.mouth[1] + 0.0045, F.mouth[2] - 0.002], [mw + 0.003, 0.0055, 0.012], 0.5);
    const lipsLo = blob(g, [F.mouth[0], F.mouth[1] - 0.0055, F.mouth[2] - 0.003], [mw * 0.92 + 0.002, 0.0065, 0.012], 0.5);
    const lips = max(lipsUp, lipsLo);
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
    let h = vnoise(g.mul(1400)).sub(0.5).mul(0.00007).mul(ff).mul(poreAmt).add(vnoise(g.mul(3500)).sub(0.5).mul(0.000025).mul(ff2));
    // the forehead's lines: three or four shallow grooves, a little wavy
    const fy = g.y.sub(F.brow[1]).add(sin(g.x.mul(55)).mul(0.0012));
    const fl = pow(cos(fy.mul(2 * Math.PI / 0.0105)).mul(0.5).add(0.5), 6).mul(smoothstep(0.004, 0.012, fy)).mul(float(1).sub(smoothstep(0.035, 0.05, fy)));
    h = h.sub(fl.mul(forehead).mul(0.00022 * (0.25 + lines)));
    // crow's feet: fine lines fanning out from each eye's outer corner
    for (const s of ['L', 'R']) {
      const c = eyeOff(s), sg = s === 'L' ? 1 : -1, ox = g.x.sub(c[0] + sg * 0.021).mul(sg), oy = g.y.sub(c[1] - 0.001);
      const rho = sqrt(ox.mul(ox).add(oy.mul(oy))), th = atan(oy, ox.max(1e-4));
      const fan = pow(cos(th.mul(19).add(rho.mul(90))).mul(0.5).add(0.5), 8).mul(smoothstep(0.003, 0.007, rho)).mul(float(1).sub(smoothstep(0.016, 0.024, rho))).mul(smoothstep(-0.002, 0.004, ox));
      h = h.sub(fan.mul(front).mul(0.00016 * lines));
    }
    // the folds from the nose's wings past the mouth's corners
    for (const s of ['L', 'R']) {
      const sg = s === 'L' ? 1 : -1, mc = s === 'L' ? F.mouthL : F.mouthR;
      const a = [F.nose[0] + sg * 0.017, F.nose[1] - 0.004, F.nose[2] - 0.016], b = [mc[0] + sg * 0.008, mc[1] - 0.012, mc[2] - 0.006];
      const c = crease(g, a, b, 0.0026);
      h = h.sub(c.line.mul(smoothstep(0, 0.12, c.u)).mul(float(1).sub(smoothstep(0.85, 1, c.u))).mul(0.0006 * (0.35 + lines)));
    }
    // the lips' fine vertical lines, and the line where they meet
    h = h.sub(pow(cos(g.x.mul(2 * Math.PI / 0.0017)).mul(0.5).add(0.5), 4).mul(lips).mul(0.00008).mul(ff));
    h = h.sub(exp(g.y.sub(F.mouth[1]).div(0.0011).pow(2).negate()).mul(blob(g, F.mouth, [mw, 0.01, 0.02], 0.7)).mul(0.0006));
    // under the eyes: the lids' lower fold, deeper with age
    h = h.sub(underEye.mul(exp(g.y.sub(F.eyeL[1] - 0.0145).div(0.0016).pow(2).negate())).mul(0.00025 * (0.4 + lines)));
    m.normalNode = bumpNormal(h, normalView);
    // colour: warmer nose, cheeks and ears; darker and cooler under the eyes; the lips; the mouth's inside; the ducts
    col = mix(col, col.mul(vec3(1.1, 0.84, 0.82)), max(noseTip.mul(0.45), max(cheeks.mul(0.28), ears.mul(0.4))));
    col = mix(col, col.mul(vec3(0.86, 0.8, 0.86)), underEye.mul(0.4));
    col = mix(col, col.mul(vec3(1.02, 0.7, 0.72)), lips.mul(male > 0.5 ? 0.45 : 0.6));
    col = mix(col, vec3(0.09, 0.025, 0.025), inside);
    col = mix(col, col.mul(vec3(1.08, 0.82, 0.82)), ducts.mul(0.45));
    col = mix(col, col.mul(vec3(1.03, 0.93, 0.93)), rims.mul(0.25));
    // the sheen: oily T-zone, glossy lips, wet rims and ducts; drier cheeks
    rough = rough.sub(tzone.mul(0.14)).add(cheeks.mul(0.05)).sub(lips.mul(0.2)).sub(max(rims, ducts).mul(0.35)).clamp(0.08, 0.9);
    m.clearcoatNode = float(0.06).add(tzone.mul(0.22)).add(lips.mul(0.35)).add(max(rims, ducts).mul(0.45)).mul(float(1).sub(inside));
    m.clearcoatRoughnessNode = float(0.32).sub(max(rims, ducts).mul(0.26)).sub(lips.mul(0.08));
    m.specularIntensityNode = float(0.5).mul(float(1).sub(inside.mul(0.8)));
    m.translucencyNode = float(0.6);
  }
  m.colorNode = vec4(col, 1);
  m.roughnessNode = rough;
  if (!face) m.specularIntensity = 0.5;
  m.sheen = 0.15; m.sheenRoughness = 0.6; m.sheenColor?.setRGB?.(0.9, 0.75, 0.7);
  if (thin) m.thinNode = thin;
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
const THREAD = { denim: [[0.78, 0.52, 0.2], 2], canvas: [[0.42, 0.3, 0.18], 2], flannel: [null, 1], twill: [null, 1], leather: [[0.3, 0.2, 0.12], 1], felt: [null, 0] };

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
export function clothMaterial({ map = null, normalMap = null, aoMap = null, looks = [{ look: 'canvas' }], garment = null, uvScale = 2, seams = null, wrinkles = null, body = null, wear = 0, dust = 0, knees = 0, details = null, inside = false } = {}) {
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
      case 'felt': return tint.mul(lum.mul(0.12).add(0.88)).mul(float(0.95).add(vnoise(vec3(mu, mv, 0).mul(400)).mul(0.1)));
      case 'twill': {
        const tw = tri(mu.add(mv).mul(1 / 0.0012)).mul(fw(1 / 0.0012));
        return tint.mul(float(0.92).add(tw.mul(0.1)));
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
      default: return float(0);
    }
  };
  const roughOf = L => ({ flannel: 0.92, canvas: 0.88, denim: 0.9, leather: 0.52, felt: 0.95, twill: 0.86 }[L.look] ?? 0.85);
  const sheenOf = L => ({ flannel: 0.6, felt: 0.5, canvas: 0.15, denim: 0.2, twill: 0.2, leather: 0 }[L.look] ?? 0.1);
  // (each per-look quantity mixed by the vertex's garment)
  const perLook = fnOf => {
    let v = fnOf(looks[0]);
    if (garment && looks.length > 1) for (let k = 1; k < looks.length; k++) v = mix(v, fnOf(looks[k]), step(k - 0.5, garment).mul(step(garment, k + 0.5)));
    return v;
  };
  const is = (name) => perLook(L => float(L.look === name ? 1 : 0));
  let col = perLook(lookColor), rough = perLook(L => float(roughOf(L))), sh = perLook(L => float(sheenOf(L)));
  let h = perLook(lookRelief), metal = float(0);
  if (aoMap) col = col.mul(texture(aoMap, uvn).r.mul(0.6).add(0.4));
  // seams, stitches, hems and the cut edges
  if (seams) {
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
  if (wrinkles) {
    const W = wrinkles.attr, id = W.x, wt = W.y, along = W.z, side = W.w;
    const act = select(id.greaterThan(0.5), wrinkles.act.element(int(id.sub(1).max(0))), float(0));
    const big = step(4.5, id);                            // hips, shoulders and the waist fold more loosely
    const lam = mix(float(0.024), float(0.036), big), amp = mix(float(0.0024), float(0.0032), big);
    const wob = vnoise(g.mul(22)).mul(2.6).add(vnoise(g.mul(60)).mul(0.6));
    const closing = smoothstep(-0.25, 0.45, side), opening = smoothstep(-0.2, -0.6, side);
    const folds = sin(along.div(lam).mul(2 * Math.PI).add(wob)).mul(amp).mul(closing);
    // (the stretched side: long shallow pull lines along the limb)
    const pull = sin(g.x.mul(170).add(g.z.mul(170)).add(wob)).mul(0.0004).mul(opening);
    h = h.add(folds.add(pull).mul(act).mul(wt));
    col = col.mul(float(1).sub(act.mul(wt).mul(closing).mul(0.12).mul(sin(along.div(lam).mul(2 * Math.PI).add(wob)).mul(-0.5).add(0.5))));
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
      const whisk = wrinkles ? select(wrinkles.attr.x.greaterThan(4.5).and(wrinkles.attr.x.lessThan(6.5)), wrinkles.attr.y, float(0)).mul(front)
        .mul(pow(sin(wrinkles.attr.z.div(0.022).mul(2 * Math.PI).add(vnoise(g.mul(30)).mul(2))).mul(0.5).add(0.5), 6)) : float(0);
      const denimFade = thigh.mul(0.7).add(knee.mul(0.8)).add(seat.mul(0.5)).add(whisk.mul(0.6)).mul(n4.mul(0.8).add(0.4)).clamp(0, 1).mul(wear).mul(is('denim'));
      col = mix(col, col.mul(vec3(2.1, 2.0, 1.75)).add(vec3(0.03, 0.05, 0.09)), denimFade.mul(0.6));
      // canvas: sun-faded across the shoulders, worn paler at the elbows
      const sun = smoothstep(0.35, 0.8, nG.y).mul(is('canvas')).mul(wear);
      col = mix(col, col.mul(1.25).add(vec3(0.03, 0.025, 0.015)), sun.mul(0.5));
      if (wrinkles) { const el = select(wrinkles.attr.x.lessThan(2.5), wrinkles.attr.y, float(0)).mul(is('canvas')).mul(wear); col = mix(col, col.mul(1.2), el.mul(n3).mul(0.6)); }
    }
    if (dust > 0 || knees > 0) {
      const dustCol = vec3(0.6, 0.5, 0.38);
      // (fine: a powder settled in the weave, heaviest at the hem and the boots' soles and toes, thinning upward)
      const low = float(1).sub(smoothstep(body.ankleY - 0.06, body.ankleY + 0.2, y)).pow(1.5);
      const kneeD = exp(y.sub(body.kneeY - 0.015).div(0.05).pow(2).negate()).mul(front).mul(knees);
      const grain = vnoise(g.mul(420)).mul(0.6).add(vnoise(g.mul(110)).mul(0.5)).sub(0.25).clamp(0, 1);
      const d = low.mul(dust).add(kneeD).mul(grain).clamp(0, 1).mul(0.55);
      col = mix(col, dustCol, d); rough = mix(rough, float(1), d); sh = sh.mul(float(1).sub(d));
      h = h.add(vnoise(g.mul(2500)).mul(0.00002).mul(d));
    }
  }
  // details in the rest space: pockets, flaps, buttons, snaps, rivets, belt loops, a placket, a fly
  if (details?.length) {
    for (const D of details) {
      const n = D.side === 'back' ? [0, 0, -1] : [0, 0, 1], r = D.side === 'back' ? [-1, 0, 0] : [1, 0, 0];
      const c = vec3(...D.at), d = g.sub(c), lx = d.dot(vec3(...r)), ly = d.y;
      const facing = smoothstep(0.1, 0.35, nG.dot(vec3(...n))).mul(float(1).sub(smoothstep(0.05, 0.09, abs(d.dot(vec3(...n))))));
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
  // the inside of the garment (both faces drawn): in its own shade
  if (inside) col = col.mul(select(faceDirection.lessThan(0), float(0.35), float(1)));
  m.colorNode = vec4(col, 1);
  m.roughnessNode = rough; m.metalnessNode = metal;
  m.sheenNode = sh; m.sheenRoughnessNode = float(0.75); m.sheenColorNode = col.mul(1.3).min(vec3(1));
  const baseN = normalMap ? normalMapNode(texture(normalMap, uvn), vec2(1, -1)) : normalView;
  if (normalMap) { m.normalMap = normalMap; m.normalScale.set(1, -1); }
  if (seams || wrinkles || details?.length || looks.some(L => ['denim', 'canvas', 'flannel', 'twill', 'leather'].includes(L.look))) m.normalNode = bumpNormal(h, baseN);
  return m;
}

// hair cards; `strands` breaks their edges into strands (the alpha's cut varies along each card at hair scale, so a
// hairline or a ponytail's edge is a fringe of hairs, not a solid edge)
export function hairMaterial({ map, tint = [0.3, 0.22, 0.15], alphaTest = 0.45, strands = true } = {}) {
  const m = new MeshPhysicalNodeMaterial({ side: 2 });
  const t = texture(map, uv());
  const strand = luminance(t.rgb);
  // (a strand's own shade: a little lighter or darker along it)
  const vary = strands ? vnoise(vec3(uv().x.mul(900), uv().y.mul(60), 0)).sub(0.5).mul(0.25) : float(0);
  m.colorNode = vec4(vec3(...tint).mul(strand.mul(1.5).add(0.35)).mul(float(1).add(vary)), t.a);
  m.opacityNode = strands ? t.a.mul(float(0.75).add(vnoise(vec3(uv().x.mul(1400), uv().y.mul(40), 1)).mul(0.5))) : t.a;
  m.alphaTest = alphaTest;
  m.roughness = 0.42;
  m.sheen = 0.8; m.sheenRoughness = 0.35; m.sheenColorNode = vec3(...tint).mul(1.8).min(vec3(1));
  m.specularIntensity = 0.6;
  return m;
}
// an eyeball. With `irises` ([{ c: [u, v], r }] in the texture: each iris's centre and radius) the iris gets fibres
// running out from the pupil and a dark limbal ring where it meets the white; the white a little warmer toward its edges
export function eyeMaterial({ map, irises = null, limbus = 1.45 } = {}) {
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
