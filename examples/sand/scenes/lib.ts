// What the scenes share: the figure's skeleton as shapes, the container and the timing of the run.
// Units are metres and seconds, y is up. The figure sits at the origin facing -x, into the wind; the gust blows along +x.

// ---------------------------------------------------------------- the figure: a person sitting, knees up, arms round them
// Round cones { k: 'cone', a, b, ra, rb, squash } (spheres of radius ra at a and rb at b, joined by their tangent cone; squash
// scales the cross-section across the axis) and
// ellipsoids { k: 'ell', c, r: [side, up, lateral], up } (up tilts the ellipsoid's long axis). The right side is +z; every
// limb is mirrored to -z with small differences so the pose is not a mirror image.
type Shape = { k: 'cone', a: number[], b: number[], ra: number, rb: number, squash?: number[] } | { k: 'ell', c: number[], r: number[], up?: number[] };
const lean = (deg: number) => [-Math.sin(deg * Math.PI / 180), Math.cos(deg * Math.PI / 180), 0];   // tipped forward (-x)
const cone = (a: number[], b: number[], ra: number, rb: number, squash?: number[]): Shape => ({ k: 'cone', a, b, ra, rb, ...(squash ? { squash } : {}) });
const ell = (c: number[], r: number[], up?: number[]): Shape => ({ k: 'ell', c, r, ...(up ? { up } : {}) });
// one limb on both sides: z given for the right (+z) side; d nudges the left side's points (x, y, z added) for asymmetry
const both = (f: (sz: number, d: number[]) => Shape[], d: number[] = [0, 0, 0]) => [...f(1, [0, 0, 0]), ...f(-1, d)];
const at = (p: number[], sz: number, d: number[]) => [p[0] + d[0], p[1] + d[1], p[2] * sz + d[2] * sz];

export const FIGURE_SCALE = 1.12;
export const FIGURE_SHAPES: Shape[] = [
  // trunk: seat, a tapered trunk (flattened front to back), ribcage, belly, shoulder girdle, neck, head and jaw
  ell([0.02, 0.14, 0], [0.125, 0.13, 0.16], lean(-5)),
  cone([0.005, 0.2, 0], [-0.065, 0.455, 0], 0.135, 0.14, [1, 0.7]),
  ell([-0.065, 0.455, 0], [0.108, 0.148, 0.158], lean(15)),
  ell([-0.06, 0.28, 0], [0.09, 0.11, 0.12], lean(10)),
  cone([-0.085, 0.57, -0.135], [-0.085, 0.57, 0.135], 0.056, 0.056),
  cone([-0.095, 0.58, 0], [-0.135, 0.69, 0.01], 0.05, 0.044),
  ell([-0.155, 0.775, 0.012], [0.098, 0.117, 0.083], lean(-14)),
  ell([-0.19, 0.722, 0.01], [0.062, 0.058, 0.058], lean(-10)),
  // legs: thigh, shin, calf, foot (flattened and widened)
  ...both((sz, d) => [
    cone(at([-0.02, 0.13, 0.095], sz, d), at([-0.37, 0.445, 0.112], sz, d), 0.088, 0.056),
    cone(at([-0.37, 0.445, 0.112], sz, d), at([-0.475, 0.075, 0.1], sz, d), 0.052, 0.036),
    ell(at([-0.395, 0.3, 0.108], sz, d), [0.045, 0.115, 0.046], [0.273, 0.962, 0]),
    cone(at([-0.47, 0.042, 0.1], sz, d), at([-0.655, 0.03, 0.116], sz, d), 0.04, 0.03, [1.25, 0.75]),
  ], [0.035, -0.012, -0.005]),
  // arms: shoulder, upper arm, forearm, hand (the hands meet in front of the shins)
  ...both((sz, d) => [
    ell(at([-0.085, 0.555, 0.16], sz, d), [0.052, 0.06, 0.05]),
    cone(at([-0.085, 0.56, 0.168], sz, d), at([-0.27, 0.405, 0.212], sz, d), 0.047, 0.037),
    cone(at([-0.27, 0.405, 0.212], sz, d), at([-0.5, 0.375, 0.068], sz, d), 0.036, 0.027),
    cone(at([-0.5, 0.375, 0.068], sz, d), at([-0.53, 0.362, 0.012], sz, d), 0.03, 0.024, [1.2, 0.75]),
  ], [0.0, 0.015, 0.0]),
];

// ---------------------------------------------------------------- the run
// The container: the figure near its upwind end, room downwind for the blown sand. The floor is y = 0.
export const BOX = { min: [-1.3, 0, -1.3], max: [3.5, 1.5, 1.3] };
export const FPS = 48, BAKE_FPS = 12;
export const RELEASE_START = 0.3;     // s: the first grains let go
export const SETTLE = 1.6;            // s: after the last grain lets go, for the sand to land and the gust to die
