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
import { MeshPhysicalNodeMaterial, PhysicalLightingModel, MeshStandardNodeMaterial } from 'three/webgpu';
import {
  float, vec2, vec3, vec4, uv, texture, normalView, positionViewDirection, diffuseColor, positionLocal, mix, smoothstep, clamp, fract, floor,
  abs, sin, max, min, dot, step, fwidth, attribute, select, luminance, normalize, length, cos, pow, Fn,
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

export function skinMaterial({ map, tint = [1, 1, 1], stubble = 0, thin = null, roughness = 0.52 } = {}) {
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
  m.colorNode = vec4(col, 1);
  m.roughnessNode = float(roughness).add(pores.sub(0.5).mul(0.12)).add(blotch.sub(0.5).mul(0.08));
  m.specularIntensity = 0.5;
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
export function clothMaterial({ map = null, normalMap = null, aoMap = null, looks = [{ look: 'canvas' }], garment = null, uvScale = 2 } = {}) {
  const m = new MeshPhysicalNodeMaterial();
  const uvn = uv();
  const orig = map ? texture(map, uvn) : vec4(0.6, 0.6, 0.6, 1);
  const luma = luminance(orig.rgb);
  // metres on the cloth from its uv (for the weave and the checks)
  const mu = uvn.x.mul(uvScale), mv = uvn.y.mul(uvScale);
  const lookColor = (L) => {
    const tint = vec3(...(L.tint ?? [0.5, 0.5, 0.5]));
    const lum = map ? luma : float(0.55);
    switch (L.look) {
      case 'flannel': {
        const { dark, line } = plaid(mu, mv, L.pattern);
        const ground = tint, black = vec3(0.025, 0.022, 0.024);
        let c = mix(ground, black, dark.mul(L.pattern?.startsWith('buffalo') ? 1 : 0.85));
        c = mix(c, vec3(0.55, 0.45, 0.12), line.mul(0.6));
        // brushed fibres: a soft unevenness; the asset's own shading for its seams and creases
        return c.mul(float(0.9).add(vnoise(vec3(mu, mv, 0).mul(900)).mul(0.2))).mul(lum.mul(0.9).add(0.55).min(1.25));
      }
      case 'canvas': {
        // duck canvas: a fine plain weave, worn paler on the high spots of the asset's own shading
        const weave = tri(mu.mul(1 / 0.0009)).mul(tri(mv.mul(1 / 0.0009))).mul(fade(float(1 / 0.0009), vec2(mu, mv)));
        return tint.mul(lum.mul(1.0).add(0.45)).mul(float(0.94).add(weave.mul(0.12)));
      }
      case 'denim': return map ? orig.rgb.mul(vec3(0.86, 0.9, 0.95)) : tint;
      case 'leather': return tint.mul(lum.mul(1.1).add(0.35));
      case 'felt': return tint.mul(lum.mul(0.35).add(0.72)).mul(float(0.95).add(vnoise(vec3(mu, mv, 0).mul(400)).mul(0.1)));
      case 'twill': {
        const tw = tri(mu.add(mv).mul(1 / 0.0012)).mul(fade(float(1 / 0.0012), vec2(mu, mv)));
        return tint.mul(float(0.92).add(tw.mul(0.1)));
      }
      default: return tint.mul(lum.add(0.4));
    }
  };
  const roughOf = L => ({ flannel: 0.92, canvas: 0.88, denim: 0.9, leather: 0.52, felt: 0.95, twill: 0.86 }[L.look] ?? 0.85);
  const sheenOf = L => ({ flannel: 0.6, felt: 0.5, canvas: 0.15, denim: 0.2, twill: 0.2, leather: 0 }[L.look] ?? 0.1);
  let col = lookColor(looks[0]), rough = float(roughOf(looks[0])), sh = float(sheenOf(looks[0]));
  if (garment && looks.length > 1) for (let k = 1; k < looks.length; k++) {
    const is = step(k - 0.5, garment).mul(step(garment, k + 0.5));
    col = mix(col, lookColor(looks[k]), is); rough = mix(rough, float(roughOf(looks[k])), is); sh = mix(sh, float(sheenOf(looks[k])), is);
  }
  if (aoMap) col = col.mul(texture(aoMap, uvn).r.mul(0.6).add(0.4));
  m.colorNode = vec4(col, 1);
  m.roughnessNode = rough;
  m.sheenNode = sh; m.sheenRoughnessNode = float(0.75); m.sheenColorNode = col.mul(1.3).min(vec3(1));
  if (normalMap) { m.normalMap = normalMap; m.normalScale.set(1, -1); }
  return m;
}

export function hairMaterial({ map, tint = [0.3, 0.22, 0.15], alphaTest = 0.45 } = {}) {
  const m = new MeshPhysicalNodeMaterial({ side: 2 });
  const t = texture(map, uv());
  const strand = luminance(t.rgb);
  m.colorNode = vec4(vec3(...tint).mul(strand.mul(1.5).add(0.35)), t.a);
  m.opacityNode = t.a;
  m.alphaTest = alphaTest;
  m.roughness = 0.42;
  m.sheen = 0.8; m.sheenRoughness = 0.35; m.sheenColorNode = vec3(...tint).mul(1.8).min(vec3(1));
  m.specularIntensity = 0.6;
  return m;
}
export function eyeMaterial({ map } = {}) {
  // (MakeHuman's eye texture holds the cornea's layer nearly transparent: it is cut away, the eyeball's clear coat is the
  // wet surface)
  const m = new MeshPhysicalNodeMaterial();
  const t = texture(map, uv());
  m.colorNode = t; m.opacityNode = t.a; m.alphaTest = 0.5;
  m.roughness = 0.25; m.clearcoat = 1; m.clearcoatRoughness = 0.02; m.specularIntensity = 0.8;
  return m;
}
export function cardMaterial({ map, tint = [0.2, 0.15, 0.1], alphaTest = 0.3 } = {}) {
  const m = new MeshStandardNodeMaterial({ side: 2 });
  const t = texture(map, uv());
  m.colorNode = vec4(vec3(...tint).mul(0.8), t.a);
  m.opacityNode = t.a; m.alphaTest = alphaTest; m.roughness = 0.6;
  return m;
}
export function teethMaterial({ map } = {}) {
  const m = new MeshPhysicalNodeMaterial();
  m.colorNode = texture(map, uv()).mul(0.9);
  m.roughness = 0.3; m.clearcoat = 0.5;
  return m;
}
