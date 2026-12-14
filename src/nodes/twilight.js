// The sky from afternoon through twilight to night, for a page (three.js WebGPU; browser-safe: import from
// 'daedala/nodes/twilight'). By day it is the Preetham model of daedala/nodes/sky, measured against its own zenith and
// scaled to the zenith's real light; as the sun goes down the model leaves off, and this one carries on: the zenith's light
// falling from about 400 cd/m^2 at sunset to the airglow of a moonless night (some seven orders of magnitude, after
// measured twilight values), brighter toward the horizon, the glow over the set sun narrowing and reddening, the Earth's
// shadow rising in the antisolar sky about as fast as the sun sinks, with the pink belt of Venus over it until civil dusk,
// and the airglow at night. Radiance in cd/m^2 times `units` (the page's light units per cd/m^2).
//
//   zenithLuminance(depression) -> cd/m^2 (depression: degrees the sun is below the horizon; negative while it is up)
//   twilightState(sunAltDeg) -> { Lz, wDay, glow, glowH, glowCol, shadowTop, shadowK, belt, zenCol, gamma, cap }: the
//     numbers the sky takes for a sun (plain JS)
//   twilightJS(dir, sunDir, state, { day }) -> [r, g, b] cd/m^2: the same sky on the CPU (day: the day sky's radiance
//     relative to its zenith along dir, from skyRadianceJS, for the blend; omit for twilight alone)
//   createTwilight({ units, preetham }) -> { U, skyAt(dirNode), update(sunDir), state }: uniforms and a TSL function of a
//     direction, for a sky dome's colour and the haze's (update() each time the sun moves)
//   earthShadowTop(depression) -> the Earth's shadow's upper edge (degrees above the antisolar horizon)
import * as THREE from 'three/webgpu';
import { Fn, uniform, vec3, float, normalize, max, mix, exp, pow, dot, clamp, smoothstep, asin } from 'three/tsl';
import { skyRadiance, skyRadianceJS, createSkyUniforms } from './sky.js';

const D = Math.PI / 180;
const smooth = (a, b, v) => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
// the zenith's luminance (cd/m^2) by the sun's depression (degrees; negative while the sun is up), log-linear between
// values of the clear sky's zenith measured through twilight: about 400 at sunset, 8 at civil dusk (6 degrees), 0.035 at
// nautical dusk (12), 4e-4 at astronomical dusk (18) and the moonless airglow's 2e-4 below
export const ZENITH_LUMINANCE = [[-60, 5200], [-30, 4200], [-15, 2600], [-8, 1250], [-4, 760], [0, 400], [2, 150], [4, 42], [6, 8], [8, 1.3], [10, 0.2], [12, 0.035], [14, 0.007], [16, 0.0014], [18, 0.0004], [20, 0.00022], [90, 0.0002]];
export function zenithLuminance(dep) {
  const Z = ZENITH_LUMINANCE;
  if (dep <= Z[0][0]) return Z[0][1];
  for (let i = 1; i < Z.length; i++) if (dep <= Z[i][0]) { const [a, la] = Z[i - 1], [b, lb] = Z[i]; const f = (dep - a) / (b - a); return Math.exp(Math.log(la) * (1 - f) + Math.log(lb) * f); }
  return Z[Z.length - 1][1];
}
// the Earth's shadow's upper edge: it rises in the antisolar sky about as fast as the sun sinks (refraction and the
// air's height keep it a little ahead), and loses its edge in the dark past ten degrees
export const earthShadowTop = dep => Math.max(0, dep * 0.95 + 0.4);

export function twilightState(alt) {
  const dep = -alt;
  return {
    dep, Lz: zenithLuminance(dep),
    // (Preetham carries the day; this model takes over between 5 degrees up and half a degree down)
    wDay: smooth(-0.5, 5, alt),
    // the glow over the set sun: strongest just after sunset, narrowing toward the horizon as it fades
    glow: 2.2 * smooth(-6, 1, dep) * (1 - smooth(9, 15, dep)) + 1.2 * (1 - smooth(-6, 2, dep)),
    glowH: Math.max(5, 22 - dep * 1.3),
    glowCol: [1, 0.42 + 0.25 * (1 - smooth(0, 8, dep)), 0.16 + 0.1 * (1 - smooth(0, 6, dep))],
    shadowTop: earthShadowTop(dep), shadowK: smooth(-1.5, 0.5, dep) * (1 - smooth(7, 10, dep)),
    belt: 2.4 * smooth(-2, 0.8, dep) * (1 - smooth(4.5, 8, dep)),
    zenCol: [0.3 - 0.08 * smooth(2, 10, dep), 0.48 - 0.1 * smooth(2, 10, dep), 1],
    // (with a low sun the day model's aureole spreads too wide and bright against its zenith: its gradients eased)
    gamma: 0.62 + 0.38 * smooth(4, 35, alt), cap: 9 + 30 * smooth(4, 35, alt),
  };
}
const BELT = [1, 0.62, 0.66], SHADOW = [0.55, 0.6, 0.85], NIGHT = [0.34, 0.38, 0.45];
const luma = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

// the sky along a direction on the CPU (cd/m^2), the TSL function's twin
export function twilightJS(dir, sunDir, S, { day = null } = {}) {
  const l = Math.hypot(...dir), d = dir.map(v => v / l), sl = Math.hypot(...sunDir), s = sunDir.map(v => v / sl);
  const eDeg = Math.asin(Math.max(-1, Math.min(1, d[1]))) / D, e = Math.max(d[1], 0);
  const hl = Math.hypot(d[0], d[2]) || 1, sh = Math.hypot(s[0], s[2]) || 1;
  const toward = Math.max(0, Math.min(1, ((d[0] * s[0] + d[2] * s[2]) / (hl * sh)) * 0.5 + 0.5)), away = 1 - toward;
  const hor = 1 + 2.2 * Math.exp(-6 * e) + 1.5 * Math.exp(-18 * e);
  const inShadow = smooth(S.shadowTop + 1.2, S.shadowTop - 1.2, eDeg) * Math.pow(away, 1.5) * S.shadowK;
  const beltW = S.belt * Math.exp(-(((eDeg - S.shadowTop - 5) / 5.5) ** 2)) * Math.pow(away, 1.8);
  const glowW = S.glow * Math.pow(toward, 3) * Math.exp(-Math.max(eDeg, 0) / S.glowH) * (0.25 + 0.75 * Math.pow(toward, 6));
  const out = [0, 1, 2].map(c => {
    const base = S.zenCol[c] * S.Lz * hor * (1 + (SHADOW[c] * 0.45 - 1) * inShadow);
    const twi = base + BELT[c] * S.Lz * beltW * (1 - inShadow) + S.glowCol[c] * S.Lz * glowW;
    const R = day ? Math.pow(Math.max(0, day[c]), S.gamma) : 0, dy = R / (1 + R / S.cap) * S.Lz * 1.1;
    return twi * (1 - S.wDay) + (day ? dy : twi) * S.wDay + NIGHT[c] * 2.2e-4 * (1 + 1.6 * Math.exp(-8 * e));
  });
  return out;
}

// ---- TSL
export function createTwilight({ units = 1, preetham = { turbidity: 2.6, rayleigh: 1.1, mieCoefficient: 0.0045, mieDirectionalG: 0.8 } } = {}) {
  const PU = createSkyUniforms(preetham);
  const U = {
    sunDir: PU.sunDir, units: uniform(units), pz: uniform(0.4), cap: uniform(30), gamma: uniform(1), wDay: uniform(1),
    Lz: uniform(400), zenCol: uniform(new THREE.Color(0.3, 0.48, 1)), glow: uniform(0), glowH: uniform(20), glowCol: uniform(new THREE.Color(1, 0.5, 0.2)),
    shadowTop: uniform(0), shadowK: uniform(0), belt: uniform(0), beltCol: uniform(new THREE.Color(...BELT)), night: uniform(new THREE.Color(...NIGHT)),
  };
  const skyAt = Fn(([dIn]) => {
    const d = normalize(dIn), s = normalize(U.sunDir);
    const eDeg = asin(clamp(d.y, -1, 1)).mul(1 / D), e = max(d.y, 0.0);
    const R = pow(skyRadiance(vec3(d.x, max(d.y, 0.01), d.z), PU).div(U.pz).max(0), vec3(U.gamma));
    const day = R.div(float(1).add(R.div(U.cap))).mul(U.Lz).mul(1.1);
    const hz = normalize(vec3(d.x, 0.0001, d.z)), hs = normalize(vec3(s.x, 0.0001, s.z));
    const toward = dot(hz.xz, hs.xz).mul(0.5).add(0.5).clamp(0, 1), away = float(1).sub(toward).clamp(0, 1);
    const hor = float(1).add(float(2.2).mul(exp(e.mul(-6)))).add(float(1.5).mul(exp(e.mul(-18))));
    const base = U.zenCol.mul(U.Lz).mul(hor);
    const glow = U.glowCol.mul(U.Lz).mul(U.glow).mul(pow(toward, 3.0)).mul(exp(eDeg.max(0).div(U.glowH).negate())).mul(float(0.25).add(float(0.75).mul(pow(toward, 6.0))));
    const inShadow = smoothstep(U.shadowTop.add(1.2), U.shadowTop.sub(1.2), eDeg).mul(pow(away, 1.5)).mul(U.shadowK);
    const belt = U.beltCol.mul(U.Lz).mul(U.belt).mul(exp(eDeg.sub(U.shadowTop).sub(5).div(5.5).pow(2).negate())).mul(pow(away, 1.8));
    const twi = base.mul(mix(vec3(1), vec3(...SHADOW).mul(0.45), inShadow)).add(belt.mul(float(1).sub(inShadow))).add(glow);
    const night = U.night.mul(2.2e-4).mul(float(1).add(float(1.6).mul(exp(e.mul(-8)))));
    return mix(twi, day, U.wDay).add(night).mul(U.units);
  });
  const api = {
    U, skyAt, state: null,
    update(sunDir) {
      const [x, y, z] = sunDir, alt = Math.asin(Math.max(-1, Math.min(1, y / Math.hypot(x, y, z)))) / D, S = twilightState(alt);
      api.state = S;
      U.sunDir.value.set(x, y, z);
      const az = Math.atan2(x, -z), a = Math.max(alt, 1.15) * D;
      const zr = skyRadianceJS([0, 1, 0], [Math.cos(a) * Math.sin(az), Math.sin(a), -Math.cos(a) * Math.cos(az)], preetham);
      U.pz.value = Math.max(1e-5, luma(zr));
      for (const k of ['cap', 'gamma', 'wDay', 'Lz', 'glow', 'glowH', 'shadowTop', 'shadowK', 'belt']) U[k].value = S[k];
      U.zenCol.value.setRGB(...S.zenCol); U.glowCol.value.setRGB(...S.glowCol);
      return S;
    },
  };
  return api;
}
