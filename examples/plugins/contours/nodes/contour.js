// Contour lines for a page's material (three.js TSL; browser-safe). Lines of even width on screen at every `spacing` of
// height, antialiased by the height's own screen derivative: mix them into a colour, or use them as an emissive mask.
//   import { contourLines } from 'daedala:contours/nodes/contour';
//   material.colorNode = mix(baseColor, vec3(0.1), contourLines({ height: positionWorld.y, spacing: float(0.5) }));
import { abs, float, fract, fwidth, smoothstep } from 'three/tsl';

export function contourLines({ height, spacing = float(0.5), width = float(1.2) }) {
  const h = height.div(spacing);
  const d = abs(fract(h.add(0.5)).sub(0.5));          // distance to the nearest line, in steps
  const w = fwidth(h).mul(width).max(1e-6);            // a line's half width, in steps
  return float(1).sub(smoothstep(w.mul(0.5), w, d));   // 1 on a line, 0 between
}

// The same mask on the CPU (for checks, and for pages that draw lines another way).
export function contourMask(height, spacing, pixel, width = 1.2) {
  const h = height / spacing, d = Math.abs(((h + 0.5) % 1 + 1) % 1 - 0.5), w = Math.max((pixel / spacing) * width, 1e-6);
  const t = Math.min(Math.max((d - w / 2) / (w / 2), 0), 1);
  return 1 - t * t * (3 - 2 * t);
}
