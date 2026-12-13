// TSL nodes for burned and burning wood in a page (three.js WebGPU; browser-safe: import { charShade } from 'daedala/nodes/char').
import { vec3, float, mix, smoothstep, step, clamp, max, exp, mx_noise_float, mx_worley_noise_vec2, time } from 'three/tsl';

// Char on wood that is burning or has burned. since: seconds since this part caught (negative: not yet); radius: of the
// wood (m); position: for the crack pattern; crackScale: cracks per metre; scorch: height (m) up to which a passing surface
// fire blackened the bark; y: height of this point. Returns { color, char (0..1), glow (emissive), keep (false: burned
// away) }. Thin wood burns through (a twig in seconds, a 2 cm limb in about two minutes), thick wood chars and its cracks
// glow while it is hot, cooling over minutes; char that has cooled is matte black with a faint silver sheen.
export function charShade({ since, radius, position, crackScale, scorch, y, years = float(0) }) {
  const burning = step(0.0, since);
  const sc = max(scorch, 0.01);
  const charAmt = smoothstep(0.0, float(2.0).add(radius.mul(120.0)), since).mul(burning).max(float(1).sub(smoothstep(sc.mul(0.55), sc, y)).mul(step(0.02, scorch)));
  // burn-through time grows with the square of thickness (a heat front moving in), patchy
  const n = mx_noise_float(position.mul(5.0)).mul(0.5).add(0.5);
  const tThrough = radius.mul(radius).mul(2.6e5).add(radius.mul(900.0)).add(2.0).mul(n.mul(0.8).add(0.6));
  const keep = since.lessThan(tThrough).or(radius.greaterThan(0.06));
  // alligator cracks: the borders of stretched Voronoi cells
  const w = mx_worley_noise_vec2(position.mul(vec3(crackScale, crackScale.mul(0.45), crackScale)));
  const crack = smoothstep(0.09, 0.0, w.y.sub(w.x));
  // heat: thin wood cools quickly, thick wood stays hot for minutes; the burn-through edge glows
  const cool = radius.mul(1800.0).add(20.0);
  const heat = exp(max(since, 0.0).negate().div(cool)).mul(burning).mul(smoothstep(0.0, 3.0, since));   // (clamped: 0 x Inf is NaN)
  const edge = smoothstep(tThrough.mul(0.7), tThrough, since).mul(step(radius, 0.06));
  const flick = mx_noise_float(position.mul(3.0).add(vec3(0, time.mul(1.3), 0))).mul(0.5).add(0.75);
  const glowC = mix(vec3(1.0, 0.14, 0.02), vec3(1.0, 0.45, 0.08), heat);
  const glow = glowC.mul(crack.mul(heat.mul(heat)).mul(7.0).add(edge.mul(heat).mul(4.0))).mul(flick).mul(charAmt);
  // char: black, the raised blocks a touch lighter; weathering greys it over the years
  const blocks = mix(vec3(0.018, 0.016, 0.015), vec3(0.035, 0.032, 0.03), smoothstep(0.0, 0.3, w.x));
  const color = mix(blocks, vec3(0.11, 0.105, 0.1), clamp(years.div(12.0), 0, 0.7)).mul(float(1).sub(crack.mul(0.6)));
  return { color, char: charAmt, glow, keep };
}
