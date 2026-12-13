// Creatures for pages: the bodies (daedala/solvers/creature-shapes, re-exported) and how they swim, as a TSL node.
// swimNode({ spine, side, fin, pivot, position, edge?, ray? }, { phase, speed, turn, mode, amplitude, gape, jaw }) -> TSL vec3: the offset to
// add to a body point at rest (body units), the same as swimOffset on the CPU (edge and ray: a fin's flutter).
import { float, vec3, sin, cos, abs, max, clamp, sign, select } from 'three/tsl';
export { PRESETS, buildCreature, swimOffset } from './creature-shapes.js';

const MODES = { carangiform: 0, labriform: 1, thunniform: 2, mobuliform: 3, flipper: 4, bell: 5, anguilliform: 6, crawl: 7 };
// the same in TSL: attributes as nodes (spine, side, fin, pivot, position), the motion as nodes or numbers
export function swimNode({ spine: s, side, fin, pivot = vec3(0), position: p, edge = float(0), ray = float(0) }, { phase, speed = float(1), turn = float(0), mode = 'carangiform', amplitude = float(1), gape = null, jaw = 0.1 }) {
  const md = MODES[mode] ?? 0, A = float(amplitude).mul(clamp(float(speed).mul(0.25).add(0.55), 0, 1.4)), ph = float(phase);
  // the lower jaw dropped by gape, hinged at jaw (no node at all when there is no gape)
  const drop = gape === null ? float(0) : select(s.lessThan(jaw).and(p.y.lessThan(0)), float(gape).max(0).negate().mul(float(1).sub(s.div(jaw))), float(0));
  if (md === 7) return vec3(0, select(fin.greaterThan(9.5), A.mul(0.035).mul(s).mul(s).mul(sin(ph.add(float(side).mul(2 * Math.PI)))), float(0)), 0);
  if (md === 6) return vec3(0, drop, A.mul(s.mul(0.07).add(0.025)).mul(sin(ph.sub(s.mul(2 * Math.PI * 1.6)))).add(clamp(float(turn), -2, 2).mul(0.05).mul(s)));
  if (md <= 2) {
    const env = md === 2 ? max(s.sub(0.55).div(0.45), 0).pow(1.5).mul(0.16).add(0.02) : s.mul(s).mul(0.1).add(0.015).mul(md === 1 ? 0.35 : 1);
    const z0 = A.mul(env).mul(sin(ph.sub(s.mul(2 * Math.PI * (md === 2 ? 0.8 : 1.1))))).add(clamp(float(turn), -2, 2).mul(0.06).mul(s.mul(s)));
    const isP = fin.greaterThan(1.5).and(fin.lessThan(2.5)), f = md === 1 ? 1 : 0.25;
    const y = select(isP, sin(ph.mul(md === 1 ? 1 : 0.5)).mul(abs(p.z).mul(4)).mul(0.06 * f), float(0));
    let z = z0.add(select(isP, sin(ph.add(1)).mul(sign(side)).mul(0.03 * f), float(0)));
    // (the flutter: a ripple back along the median fins, the pectorals rowing, leading rays first)
    const e = float(edge), r = float(ray), median = fin.greaterThan(0.5).and(fin.lessThan(1.5)).or(fin.greaterThan(2.5).and(fin.lessThan(4.5)));
    z = z.add(select(median, A.mul(0.012).mul(e).mul(e).mul(sin(ph.mul(2).sub(r.mul(0.7)))), float(0)));
    const fp = md === 1 ? 1 : 0.35, w = ph.mul(md === 1 ? 1 : 0.5).sub(r.mul(0.3));
    const yF = select(isP, e.mul(0.022 * fp).mul(sin(w)), float(0)), zF = select(isP, e.mul(e).mul(0.014 * fp).mul(sin(w.add(1.2))).mul(sign(side)), float(0));
    return vec3(0, y.add(drop).add(yF), z.add(zF));
  }
  if (md === 3) { const u = abs(side); return vec3(0, A.mul(0.22).mul(u.pow(1.6)).mul(sin(ph.sub(u.mul(1.4)))).add(sin(ph.add(0.5)).mul(0.012)), 0); }
  if (md === 4) {
    const isF = fin.greaterThan(4.5), k = select(fin.lessThan(5.5), float(1), float(0.35)), d = p.sub(pivot), r = vec3(d.x, 0, d.z).length(), a = A.mul(k).mul(0.9).mul(sin(ph));
    return select(isF, vec3(r.mul(-0.25).mul(k).mul(cos(ph)).mul(0.6), sin(a).mul(r), 0), vec3(0, sin(ph.mul(2)).mul(0.004), 0));
  }
  const pulse = max(sin(ph), 0).pow(2), rim = s.min(1).pow(2), arm = select(fin.greaterThan(6.5), sin(ph.sub(s.sub(1).mul(6))).mul(0.04), float(0));
  return vec3(p.x.mul(-0.18).mul(rim).mul(pulse).mul(A), p.y.mul(-0.12).mul(pulse).mul(A).add(arm), p.z.mul(-0.18).mul(rim).mul(pulse).mul(A));
}
