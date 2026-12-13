// TSL nodes for fish in a page (three.js WebGPU; browser-safe: import { fishScales, finRays, fishEye, gillLines } from
// 'daedala/nodes/fish'), over the attributes daedala/solvers/creature gives a fish: spine and girth on its body, edge and ray
// on its fins, an eyeball's points and its centre (pivot), gill. All in body units (the creature one long). Each pattern fades
// out where it would be finer than about two pixels, so a school seen far off is not a shimmer of aliased lines.
import { float, vec3, fract, floor, abs, min, max, mix, smoothstep, length, clamp, dot, normalize, select, fwidth, sign, cross, acos, cos, sin } from 'three/tsl';

// how much of a pattern of period p (its coordinate x) to keep on screen: 1 where a period spans several pixels, 0 under two
const keep = (x, p = 1) => smoothstep(0.5, 0.25, fwidth(x).div(p));

// Scales: rows of overlapping scales over the body, like roof tiles from the head back (each scale's free rear edge lies over
// the front of the one behind it), the rows staggered by half a scale. spine and girth: the creature's attributes; size: a
// scale's width (body units; a clownfish's about 0.02). Returns { height (0 at a scale's covered front to 1 at its free edge:
// for a bump), rim (0..1, the line along each free edge: darken it a little), fade (1 near, 0 far: multiply both by it) }.
export function fishScales({ spine, girth, size }) {
  const sz = float(size), u = float(spine).div(sz), v = abs(float(girth)).div(sz.mul(0.8));
  // (of the scales whose discs cover this point, the frontmost is on top: the one with the smallest spine. Only four can be:
  // in this row and the nearer neighbouring one, this cell's scale and the one ahead of it)
  const r = 0.74;
  let best = float(1e3), h = float(0);
  const j0 = floor(v), near = select(fract(v).lessThan(0.5), float(-1), float(1));
  for (const dj of [0, 1]) {
    const j = j0.add(near.mul(dj)), off = fract(j.mul(0.5)), cv = j.add(0.5);
    const i0 = floor(u.sub(off));
    for (const di of [-1, 0]) {
      const cu = i0.add(di).add(off).add(0.5), d = length(vec3(u.sub(cu), v.sub(cv), 0)).div(r), covers = d.lessThan(1);
      const front = select(covers, cu, float(1e3)), better = front.lessThan(best);
      // (on the top scale: rising from under its neighbour toward its free rear edge)
      h = select(better, clamp(u.sub(cu).div(r).mul(0.5).add(0.5), 0, 1).mul(smoothstep(1.0, 0.82, d).mul(0.35).add(0.65)).mul(smoothstep(1.0, 0.9, d).mul(0.2).add(0.8)), h);
      best = select(better, front, best);
    }
  }
  const fade = keep(u);
  const rim = smoothstep(0.78, 0.98, h);
  return { height: h, rim, fade };
}

// Fin rays: the spines and soft rays running from a fin's root to its margin, forking past branch (a share of the way out)
// into two. ray and edge: the creature's attributes. Returns { line (1 on a ray, 0 on the membrane between), fade }.
export function finRays({ ray, edge, branch = 0.55, width = 0.16 }) {
  const r = float(ray), e = float(edge);
  const at = n => { const f = fract(r.mul(n)), d = min(f, float(1).sub(f)), w = max(float(width).mul(mix(float(1), float(0.6), e)), fwidth(r.mul(n)).mul(0.7)); return smoothstep(w, w.mul(0.35), d); };
  // (the forks only where they would still be a couple of pixels apart)
  const fork = smoothstep(float(branch), float(branch).add(0.12), e).mul(keep(r.mul(2)));
  const line = max(at(1).mul(float(1).sub(fork.mul(0.35))), at(2).mul(fork).mul(0.7)).mul(smoothstep(0.0, 0.08, e).mul(0.6).add(0.4));
  return { line, fade: keep(r, 1.5) };
}

// An eye: on an eyeball's points (fin 9; position and centre as the creature gives them, in body units at rest), a black
// pupil in a ring of iris, its rim dark; the pupil turned toward gaze (a direction in the body's frame, e.g. toward the camera;
// the eye turns at most turn radians from its rest axis, and only toward the side it is on). A catchlight where the light from
// above would glint on its cornea: with light (the direction toward the light, in the body's frame) and gaze, where the
// cornea's normal is halfway between them (the light's reflection toward the viewer: one small spot, from any angle, gone when
// the light is behind the eye); without, a fixed spot up and forward of the pupil. Returns { pupil, iris, ring, catchlight }
// (each 0..1) and the eye's axis now.
export function fishEye({ position, centre, gaze = null, turn = 0.5, pupil = 0.32, iris = 0.72, light = null, glint: glintSize = 0.012 }) {
  const p = position, c = centre, dir = normalize(p.sub(c)), sd = sign(c.z.add(1e-6));
  const rest = normalize(vec3(0.1, 0.22, sd));
  let axis = rest;
  if (gaze) {
    // (turned toward the gaze by its angle from rest, at most turn; not at all when the gaze is on the far side of the head)
    const g = normalize(gaze), cg = clamp(dot(g, rest), -1, 1), gp = g.sub(rest.mul(cg)), th = acos(cg);
    const phi = min(th, float(turn)).mul(smoothstep(-0.15, 0.25, cg));
    axis = normalize(rest.mul(cos(phi)).add(normalize(gp.add(vec3(0, 1e-5, 0))).mul(sin(phi))));
  }
  const ca = dot(dir, axis), cPupil = Math.cos(pupil), cIris = Math.cos(iris);
  const w = fwidth(ca).mul(1.5).max(0.004);
  const pup = smoothstep(float(cPupil).sub(w), float(cPupil).add(w), ca);
  const irs = smoothstep(float(cIris).sub(w), float(cIris).add(w), ca);
  const ring = irs.mul(float(1).sub(smoothstep(float(cIris).add(w), float(cIris).add(0.06).add(w), ca)));
  // (the glint: where the cornea faces halfway between the light and the viewer, on the cornea only (over the iris); else where
  // it faces halfway between the axis and straight up, a little forward)
  let glint;
  if (light && gaze) {
    const h = normalize(normalize(light).add(normalize(gaze)).add(vec3(0, 1e-4, 0))), c0 = float(1 - glintSize);
    glint = smoothstep(c0, c0.add(glintSize * 0.6), dot(dir, h)).mul(irs).mul(smoothstep(-0.05, 0.2, dot(normalize(gaze), dir)));
  } else { const hl = normalize(axis.add(vec3(0.35, 0.9, 0))); glint = smoothstep(0.968, 0.986, dot(dir, hl)); }
  return { pupil: pup, iris: irs, ring, catchlight: glint, axis };
}

// Gill lines: the gill cover's edge (one line at gill 0) or a shark's slits (count lines gap apart behind it), from the
// creature's gill attribute. Returns { line (0..1: darken), shadow (just behind the edge: a soft dark band) }.
export function gillLines({ gill, count = 1, gap = 0.016, width = 0.0035 }) {
  const g = float(gill), w = max(float(width), fwidth(g).mul(0.8));
  let line = float(0);
  for (let k = 0; k < Math.max(1, count); k++) line = max(line, smoothstep(w, w.mul(0.3), abs(g.sub(k * gap))));
  const shadow = smoothstep(0.0, 0.004, g).mul(smoothstep(0.03, 0.006, g)).mul(count > 1 ? 0 : 1);
  return { line: line.mul(keep(g, 0.02)), shadow };
}

// A soft band edge: 0 to 1 across d = 0 (signed distance to the edge, body units), its softness at least a pixel.
export const softEdge = (d, soft = 0.004) => { const w = max(float(soft), fwidth(d)); return smoothstep(w.negate(), w, d); };

// The basis of a body turned to swim along fwd with up near up0 (for the page's own orientation of each fish): right, up.
export const bodyFrame = (fwd, up0 = vec3(0, 1, 0)) => { const right = normalize(cross(fwd, up0).add(vec3(0, 0, 1e-4))); return { right, up: cross(right, fwd) }; };
