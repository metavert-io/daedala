// The temple's plan and the code that makes its stones. A Doric porch, six columns by three, every stone its own closed solid:
// a stepped platform (stylobate), fluted column drums with entasis, capitals (echinus and abacus), an architrave, a frieze of
// triglyphs and metopes, a cornice with an inclined soffit, two pediments with raking cornices, and a roof of stone slabs
// laid on ledges of the pediment walls. Metres, y up, the front faces +z.
//
// The stones are kept convex (apart from flutes, grooves and recesses cut into their faces), because the rigid solver
// collides each piece as its convex hull: a stone with an overhang would reach into its neighbour.
// The code functions below go to generate nodes as their code: they must not capture anything from this module (the cache
// key holds their source text and their params, nothing else), so everything they need comes in params.

export const S = 2.3;                          // column spacing (centre to centre)
export const NX = 6, NZ = 3;                   // columns along the front, down the side
export const W = (NX - 1) * S, D = (NZ - 1) * S;
export const STEP_H = 0.30, STEP_T = 0.42, NSTEP = 3;
export const Y0 = STEP_H * NSTEP;              // top of the platform
export const R_LO = 0.52, R_HI = 0.405;        // shaft radius at the foot and under the capital
export const SHAFT_H = 5.6, NDRUM = 5, NFLUTE = 20, FSEG = 4;
export const ECH_H = 0.28, ABA_H = 0.24, ABA_W = 1.22;
export const Y_ARCH = Y0 + SHAFT_H + ECH_H + ABA_H;
export const ARCH_H = 0.78, FRIEZE_H = 0.82, CORN_H = 0.40;
export const Y_FRIEZE = Y_ARCH + ARCH_H, Y_CORN = Y_FRIEZE + FRIEZE_H, Y_PED = Y_CORN + CORN_H;
export const TA = 0.45;                        // half the depth of architrave and frieze
export const TU = 0.47, MU = 0.42, TW = 0.46;  // triglyph face, metope face (out from the beam line), triglyph width
export const CORN_OUT = 0.96;                  // how far the cornice reaches out from the beam line
export const XT = W / 2 + CORN_OUT;            // half the width of the pediment
export const PITCH = 0.26;                     // roof slope (rise over run)
export const RAKE_IN = 0.32;                   // the raking cornice's inner face (in from the beam line): the roof's ledge is inside it
export const TYMP_IN = 0.55, TYMP_OUT = 0.36;  // the pediment wall's faces: deep enough that the raking cornice's weight is over it
export const SLAB_T = 0.15;                    // roof slab thickness
export const BEV = 0.015;                      // the chamfer at the drums' joints
export const zslope = (x: number) => Y_PED + (XT - Math.abs(x)) * PITCH;
export const APEX = zslope(0) + 0.36;

// The boulder: thrown from the right, along the front row at mid-shaft height.
export const BOULDER = { start: [15.5, 4.55, 2.62], dir: [-31, 0.6, -1.25], speed: 31, size: 2.1, density: 7800 };
export const MARBLE = 2700;

type V3 = [number, number, number];
export type Prism = { id: number, a: number[], b: number[] };

const split = (a: number, b: number, target: number) => { const n = Math.max(1, Math.round((b - a) / target)); return Array.from({ length: n + 1 }, (_, i) => a + (b - a) * i / n); };
const dedupe = (pts: V3[]) => pts.filter((p, i) => { const q = pts[(i + pts.length - 1) % pts.length]; return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) > 1e-6; });
const flat = (pts: V3[]) => pts.flat().map(v => +v.toFixed(6));

// the four sides of the beam rectangle: origin (local x = 0), along, outward; out = along x up
const SIDES: Record<string, { o: V3, along: V3, out: V3, L: number }> = {
  F: { o: [-W / 2, 0, D / 2], along: [1, 0, 0], out: [0, 0, 1], L: W },
  R: { o: [W / 2, 0, D / 2], along: [0, 0, -1], out: [1, 0, 0], L: D },
  B: { o: [W / 2, 0, -D / 2], along: [-1, 0, 0], out: [0, 0, -1], L: W },
  L: { o: [-W / 2, 0, -D / 2], along: [0, 0, 1], out: [-1, 0, 0], L: D },
};
const ORDER = ['F', 'R', 'B', 'L'];
const at = (sk: string, x: number, u: number, y: number): V3 => { const s = SIDES[sk]; return [0, 1, 2].map(c => s.o[c] + s.along[c] * x + s.out[c] * u + (c === 1 ? y : 0)) as V3; };

// ---------------------------------------------------------------- the platform: three courses of blocks (static)
export function platformBlocks(): Prism[] {
  const out: Prism[] = [];
  for (let k = 0; k < NSTEP; k++) {
    const ext = 0.85 + STEP_T * (NSTEP - 1 - k), hx = W / 2 + ext, hz = D / 2 + ext, y0 = STEP_H * k, y1 = STEP_H * (k + 1);
    const xs = split(-hx, hx, 1.35), zs = split(-hz, hz, 1.25);
    for (let i = 0; i < xs.length - 1; i++) for (let j = 0; j < zs.length - 1; j++) {
      const edge = i === 0 || i === xs.length - 2 || j === 0 || j === zs.length - 2;
      if (k < NSTEP - 1 && !edge) continue;                       // lower courses: the ring round the edge
      out.push(box(1000 + out.length, xs[i], xs[i + 1], y0, y1, zs[j], zs[j + 1]));
    }
  }
  return out;
}
function box(id: number, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): Prism {
  return { id, a: flat([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]]), b: flat([[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]]) };
}

// ---------------------------------------------------------------- the columns
export function columns(): [number, number][] {
  const c: [number, number][] = [];
  for (let i = 0; i < NX; i++) for (let j = 0; j < NZ; j++) if (i === 0 || i === NX - 1 || j === 0 || j === NZ - 1) c.push([-W / 2 + i * S, -D / 2 + j * S]);
  return c;
}

// ---------------------------------------------------------------- the stones above the columns, as prisms
// A profile (u out from the beam line, v up) run along each side, cut into blocks at the joints, mitred at the corners.
function course(first: number, profile: [number, number][], y: number, joints: (L: number) => number[]): Prism[] {
  const out: Prism[] = [];
  for (const sk of ORDER) {
    const cuts = joints(SIDES[sk].L);
    for (let b = 0; b < cuts.length - 1; b++) {
      const ring = (end: 0 | 1) => dedupe(profile.map(([u, v]) => {
        const x = end === 0 ? (b === 0 ? cuts[b] - u : cuts[b]) : (b === cuts.length - 2 ? cuts[b + 1] + u : cuts[b + 1]);
        return at(sk, x, u, y + v);
      }));
      out.push({ id: first + out.length, a: flat(ring(0)), b: flat(ring(1)) });
    }
  }
  return out;
}

// Convex profiles: the architrave a plain beam, its face flush with the triglyphs; the cornice with an inclined soffit.
const ARCH_PROFILE: [number, number][] = [[-TA, 0], [TU, 0], [TU, ARCH_H], [-TA, ARCH_H]];
const CORN_PROFILE: [number, number][] = [[-TA, 0], [0.50, 0], [0.90, 0.16], [CORN_OUT, 0.20], [CORN_OUT, CORN_H], [-TA, CORN_H]];
const RAKE_PROFILE: [number, number][] = [[-RAKE_IN, 0], [0.52, 0], [0.92, 0.14], [CORN_OUT + 0.03, 0.18], [CORN_OUT + 0.03, 0.36], [-RAKE_IN, 0.36]];

export function architrave(first: number) { return course(first, ARCH_PROFILE, Y_ARCH, L => split(0, L, S)); }
// the cornice's joints fall halfway between the architrave's, so no joint runs straight up through the entablature
export function cornice(first: number) { return course(first, CORN_PROFILE, Y_CORN, L => [0, ...Array.from({ length: Math.round(L / S) }, (_, i) => (i + 0.5) * S), L]); }

// The frieze: one course of blocks (butt-jointed: front and back own the corners), with triglyphs and recessed metopes cut
// into the outer face by booleans. Returns the blocks (in two sets that do not touch, so each boolean sees separate solids)
// and the cutters, each cutter inside one block and carrying that block's stone id.
export function frieze(first: number) {
  type Block = { id: number, sk: string, x0: number, x1: number, set: number, prism: Prism };
  const blocks: Block[] = [];
  for (const sk of ORDER) {
    const L = SIDES[sk].L, fb = sk === 'F' || sk === 'B';
    const cuts = fb ? [-TU, ...split(0, L, S).slice(1, -1), L + TU] : [TA, ...split(0, L, S).slice(1, -1), L - TA];
    for (let b = 0; b < cuts.length - 1; b++) {
      const ring = (x: number) => [at(sk, x, -TA, Y_FRIEZE), at(sk, x, TU, Y_FRIEZE), at(sk, x, TU, Y_FRIEZE + FRIEZE_H), at(sk, x, -TA, Y_FRIEZE + FRIEZE_H)];
      const id = first + blocks.length;
      blocks.push({ id, sk, x0: cuts[b], x1: cuts[b + 1], set: blocks.length % 2, prism: { id, a: flat(ring(cuts[b])), b: flat(ring(cuts[b + 1])) } });
    }
  }
  // the faces: the four sides' own outer faces (u = TU) and the corner blocks' end faces (on the sides' outer planes)
  const owner = (sk: string, x: number) => {
    const L = SIDES[sk].L;
    if (sk === 'F' || sk === 'B') return blocks.find(b => b.sk === sk && x >= b.x0 - 1e-9 && x <= b.x1 + 1e-9)!;
    // a side's face: its own blocks, or the corner of the block across (B at the start, F at the end for L; F, B for R)
    if (x < TA) return blocks.filter(b => b.sk === (sk === 'L' ? 'B' : 'F')).at(-1)!;
    if (x > L - TA) return blocks.find(b => b.sk === (sk === 'L' ? 'F' : 'B'))!;
    return blocks.find(b => b.sk === sk && x >= b.x0 - 1e-9 && x <= b.x1 + 1e-9)!;
  };
  const cutters: { set: number, prism: Prism }[] = [];
  const add = (sk: string, x0: number, x1: number, ring: (x: number) => V3[]) => {
    // split at block boundaries, so every cutter lies in one block
    const L = SIDES[sk].L, fb = sk === 'F' || sk === 'B';
    const bounds = fb ? blocks.filter(b => b.sk === sk).flatMap(b => [b.x0, b.x1]) : [TA, L - TA, ...blocks.filter(b => b.sk === sk).flatMap(b => [b.x0, b.x1])];
    const xs = [x0, ...[...new Set(bounds)].filter(v => v > x0 + 1e-6 && v < x1 - 1e-6).sort((p, q) => p - q), x1];
    for (let k = 0; k < xs.length - 1; k++) {
      const o = owner(sk, (xs[k] + xs[k + 1]) / 2);
      cutters.push({ set: o.set, prism: { id: o.id, a: flat(ring(xs[k])), b: flat(ring(xs[k + 1])) } });
    }
  };
  const yb = Y_FRIEZE - 0.05, yg = Y_FRIEZE + FRIEZE_H - 0.11, yt = Y_FRIEZE + FRIEZE_H + 0.05, gw = TW / 12, gd = 0.04;
  for (const sk of ORDER) {
    const L = SIDES[sk].L, fb = sk === 'F' || sk === 'B', n = Math.round(L / (S / 2));
    const spans: [number, number][] = [];
    for (let i = 0; i <= n; i++) {
      const c = L * i / n;
      spans.push(i === 0 ? [-TU, -TU + TW] : i === n ? [L + TU - TW, L + TU] : [c - TW / 2, c + TW / 2]);
    }
    // metopes: recessed between the triglyphs, the full height
    for (let i = 0; i < n; i++) add(sk, spans[i][1], spans[i + 1][0], x => [at(sk, x, MU, yb), at(sk, x, TU + 0.1, yb), at(sk, x, TU + 0.1, yt), at(sk, x, MU, yt)]);
    // triglyphs: two V grooves and a half groove on each edge, stopping under the top band. The side faces' corner
    // triglyphs are on the front and back blocks' ends: the same cut seen from the side.
    for (const [a, b] of spans) {
      const w = b - a;
      for (const g of [0, w / 3, 2 * w / 3, w]) {
        const x = a + g;
        // a V groove cut straight across, as a prism along the vertical: ring in the horizontal plane, extruded from yb to yg
        const v = (y: number): V3[] => [at(sk, x - gw, TU + 0.02, y), at(sk, x, TU - gd, y), at(sk, x + gw, TU + 0.02, y)];
        const o = owner(sk, Math.min(Math.max(x, a + 1e-4), b - 1e-4));
        if (g > 0 && g < w) cutters.push({ set: o.set, prism: { id: o.id, a: flat(v(yb)), b: flat(v(yg)) } });
        else {
          // a half groove at the edge: only the half over the triglyph (the other half is over the recessed metope)
          const inner = g === 0 ? 1 : -1, h = (y: number): V3[] => [at(sk, x, TU + 0.02, y), at(sk, x, TU - gd, y), at(sk, x + inner * gw, TU + 0.02, y)];
          cutters.push({ set: o.set, prism: { id: o.id, a: flat(h(yb)), b: flat(h(yg)) } });
        }
      }
    }
    if (!fb) continue;
  }
  return { blocks: blocks.map(b => ({ set: b.set, prism: b.prism })), cutters };
}

// ---------------------------------------------------------------- the pediments and the roof
export function pediment(first: number): Prism[] {
  const out: Prism[] = [];
  for (const [sk, sgn] of [['F', 1], ['B', -1]] as const) {
    const zc = sgn * D / 2, zi = zc - sgn * TYMP_IN, zo = zc + sgn * TYMP_OUT;   // the wall's inner and outer face
    const cuts = [-XT, -S * 1.5, -S * 0.5, S * 0.5, S * 1.5, XT];
    for (let b = 0; b < 5; b++) {
      const xa = cuts[b], xb = cuts[b + 1];
      const ring = (z: number) => dedupe([[xa, Y_PED, z], [xb, Y_PED, z], [xb, zslope(xb), z], ...(xa < 0 && xb > 0 ? [[0, zslope(0), z] as V3] : []), [xa, zslope(xa), z]] as V3[]);
      out.push({ id: first + out.length, a: flat(ring(zi)), b: flat(ring(zo)) });
    }
    // raking cornices: three stones a slope, the profile hung vertically from the slope line
    const rk = [0, XT / 3, 2 * XT / 3, XT];
    for (const side of [-1, 1]) for (let b = 0; b < 3; b++) {
      const ring = (x: number) => dedupe(RAKE_PROFILE.map(([u, v]) => [x, zslope(x) + v, zc + sgn * u] as V3));
      out.push({ id: first + out.length, a: flat(ring(side * rk[b])), b: flat(ring(side * rk[b + 1])) });
    }
  }
  // roof slabs, front to back between the pediment walls' ledges (inside the raking cornices), up each slope
  const zr = D / 2 - RAKE_IN, xs = [0, S / 2, S, 1.5 * S, 2 * S, 2.5 * S, XT];
  for (const side of [-1, 1]) for (let b = 0; b < xs.length - 1; b++) {
    const xa = side * xs[b], xb = side * xs[b + 1];
    const ring = (z: number) => [[xa, zslope(xa), z], [xb, zslope(xb), z], [xb, zslope(xb) + SLAB_T, z], [xa, zslope(xa) + SLAB_T, z]] as V3[];
    out.push({ id: first + out.length, a: flat(ring(-zr)), b: flat(ring(zr)) });
  }
  return out;
}

// the abaci: square slabs on the capitals
export function abaci(first: number): Prism[] {
  const y = Y0 + SHAFT_H + ECH_H, h = ABA_W / 2;
  return columns().map(([cx, cz], i) => box(first + i, cx - h, cx + h, y, y + ABA_H, cz - h, cz + h));
}

// ---------------------------------------------------------------- code for generate nodes (self-contained)

// Closed prisms from two end rings (convex polygons, the same count), wound outward; prim attribute stone.
export const prismCode = ({ params }: any) => {
  const P: number[] = [], polys: number[][] = [], stone: number[] = [];
  for (const s of params.stones) {
    const n = s.a.length / 3, base = P.length / 3;
    for (const v of s.a) P.push(v); for (const v of s.b) P.push(v);
    const faces: number[][] = [];
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; faces.push([base + i, base + j, base + n + j, base + n + i]); }
    faces.push(Array.from({ length: n }, (_, i) => base + n - 1 - i), Array.from({ length: n }, (_, i) => base + n + i));
    let vol = 0;
    const p = (i: number) => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
    for (const f of faces) for (let k = 1; k + 1 < f.length; k++) { const a = p(f[0]), b = p(f[k]), c = p(f[k + 1]); vol += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]); }
    for (const f of faces) { polys.push(vol < 0 ? f.slice().reverse() : f); stone.push(s.id); }
  }
  return { P, polys, primAttribs: { stone: { type: 'i32', data: stone } } };
};

// Fluted column drums: twenty shallow flutes meeting at sharp arrises (each flute an arc of a circle), the shaft tapering with a
// slight swelling (entasis), every drum chamfered at its joints so they read. Caps are fans from the axis (the fluted outline
// is not convex, but every point of it sees the axis).
export const drumCode = ({ params: p }: any) => {
  const P: number[] = [], polys: number[][] = [], stone: number[] = [];
  const shaftR = (t: number) => p.rLo + (p.rHi - p.rLo) * t + 0.022 * Math.sin(Math.PI * t);
  const ring = (cx: number, cz: number, y: number, r: number) => {
    const pts: number[] = [];
    for (let k = 0; k < p.flutes; k++) {
      const a0 = 2 * Math.PI * k / p.flutes, a1 = 2 * Math.PI * (k + 1) / p.flutes;
      const A = [Math.cos(a0) * r, Math.sin(a0) * r], B = [Math.cos(a1) * r, Math.sin(a1) * r];
      const M = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2], ml = Math.hypot(M[0], M[1]), nrm = [M[0] / ml, M[1] / ml];
      const c = Math.hypot(B[0] - A[0], B[1] - A[1]), tan = [(B[0] - A[0]) / c, (B[1] - A[1]) / c], d = 0.21 * c;
      const rho = (c * c / 4 + d * d) / (2 * d), C = [M[0] + nrm[0] * (rho - d), M[1] + nrm[1] * (rho - d)], phi0 = Math.asin(c / 2 / rho);
      for (let s = 0; s < p.fseg; s++) {
        const phi = -phi0 + 2 * phi0 * s / p.fseg;
        pts.push(cx + C[0] + rho * (-nrm[0] * Math.cos(phi) + tan[0] * Math.sin(phi)), y, cz + C[1] + rho * (-nrm[1] * Math.cos(phi) + tan[1] * Math.sin(phi)));
      }
    }
    return pts;
  };
  let id = p.first;
  const h = p.shaftH / p.drums;
  for (const [cx, cz] of p.cols) for (let d = 0; d < p.drums; d++) {
    const ya = p.y0 + d * h, yb = ya + h, r0 = shaftR(d / p.drums), r1 = shaftR((d + 1) / p.drums);
    const rings = [ring(cx, cz, ya, r0 - p.bev), ring(cx, cz, ya + p.bev, r0), ring(cx, cz, yb - p.bev, r1), ring(cx, cz, yb, r1 - p.bev)];
    const n = rings[0].length / 3, b0 = P.length / 3;
    for (const r of rings) for (const v of r) P.push(v);
    const ca = P.length / 3; P.push(cx, ya, cz); const cb = P.length / 3; P.push(cx, yb, cz);
    // the outline runs counter-clockwise seen from above (+y): quads up the side face outward this way round
    for (let k = 0; k < rings.length - 1; k++) for (let i = 0; i < n; i++) { const j = (i + 1) % n; polys.push([b0 + k * n + i, b0 + (k + 1) * n + i, b0 + (k + 1) * n + j, b0 + k * n + j]); stone.push(id); }
    const top = b0 + (rings.length - 1) * n;
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; polys.push([ca, b0 + i, b0 + j]); stone.push(id); polys.push([cb, top + j, top + i]); stone.push(id); }
    id++;
  }
  return { P, polys, primAttribs: { stone: { type: 'i32', data: stone } } };
};

// The echinus: the cushion of the capital, a lathe of the classic profile (necking rings, then the flaring curve).
export const echinusCode = ({ params: p }: any) => {
  const P: number[] = [], polys: number[][] = [], stone: number[] = [];
  const n = p.segments;
  let id = p.first;
  for (const [cx, cz] of p.cols) {
    const b0 = P.length / 3;
    for (const [r, dy] of p.profile) for (let i = 0; i < n; i++) { const a = 2 * Math.PI * i / n; P.push(cx + r * Math.cos(a), p.y + dy, cz + r * Math.sin(a)); }
    const ca = P.length / 3; P.push(cx, p.y, cz); const cb = P.length / 3; P.push(cx, p.y + p.profile[p.profile.length - 1][1], cz);
    const m = p.profile.length;
    for (let k = 0; k < m - 1; k++) for (let i = 0; i < n; i++) { const j = (i + 1) % n; polys.push([b0 + k * n + i, b0 + (k + 1) * n + i, b0 + (k + 1) * n + j, b0 + k * n + j]); stone.push(id); }
    const top = b0 + (m - 1) * n;
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; polys.push([ca, b0 + i, b0 + j]); stone.push(id); polys.push([cb, top + j, top + i]); stone.push(id); }
    id++;
  }
  return { P, polys, primAttribs: { stone: { type: 'i32', data: stone } } };
};
export const ECHINUS_PROFILE = [[R_HI - 0.01, 0], [R_HI + 0.012, 0.012], [R_HI + 0.012, 0.04], [R_HI + 0.03, 0.055], [R_HI + 0.03, 0.08], [R_HI + 0.075, 0.13],
  [R_HI + 0.135, 0.19], [ABA_W / 2 - 0.035, 0.245], [ABA_W / 2 - 0.03, ECH_H - 0.008], [ABA_W / 2 - 0.05, ECH_H]];

// Seeds for the fracture: for every stone, points inside it (ray parity against its own triangles), spaced out (no two
// closer than about half the mean piece size, so no slivers), as many as its size and its nearness to the boulder's line
// of flight ask for: pieces per stone for a drum-sized stone, more for bigger ones, up to three times as many where the
// boulder goes through.
export const seedCode = ({ input, params: p, randf, detail }: any) => {
  const geo = input(1).geo, Pin = geo.P, st = geo.prims.data('stone');
  const tris = new Map<number, number[]>();
  for (let q = 0; q < geo.primCount; q++) {
    const a = geo.primStart[q], b = geo.primStart[q + 1];
    let list = tris.get(st[q]); if (!list) tris.set(st[q], list = []);
    for (let k = a + 1; k + 1 < b; k++) list.push(geo.vertPoint[a], geo.vertPoint[k], geo.vertPoint[k + 1]);
  }
  const P: number[] = [], stoneOut: number[] = [];
  const dir = [0.1230, 0.9870, 0.1036], dl = Math.hypot(dir[0], dir[1], dir[2]); for (let c = 0; c < 3; c++) dir[c] /= dl;
  const line = p.line, ll = Math.hypot(line.dir[0], line.dir[1], line.dir[2]), ld = line.dir.map((v: number) => v / ll);
  let total = 0, zone = 0;
  for (const [sid, T] of [...tris.entries()].sort((x, y) => x[0] - y[0])) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    let vol = 0;
    for (let k = 0; k < T.length; k += 3) {
      const a = T[k] * 3, b = T[k + 1] * 3, c = T[k + 2] * 3;
      for (const i of [a, b, c]) for (let q = 0; q < 3; q++) { lo[q] = Math.min(lo[q], Pin[i + q]); hi[q] = Math.max(hi[q], Pin[i + q]); }
      vol += (Pin[a] * (Pin[b + 1] * Pin[c + 2] - Pin[b + 2] * Pin[c + 1]) - Pin[a + 1] * (Pin[b] * Pin[c + 2] - Pin[b + 2] * Pin[c]) + Pin[a + 2] * (Pin[b] * Pin[c + 1] - Pin[b + 1] * Pin[c])) / 6;
    }
    vol = Math.abs(vol);
    const cen = [0, 1, 2].map(q => (lo[q] + hi[q]) / 2);
    const rel = cen.map((v, q) => v - line.start[q]), t = Math.min(Math.max(rel[0] * ld[0] + rel[1] * ld[1] + rel[2] * ld[2], line.t0), line.t1);
    const dist = Math.hypot(...rel.map((v, q) => v - ld[q] * t));
    const near = Math.exp(-((dist / line.radius) ** 2));
    const n = Math.max(1, Math.min(p.max, Math.round(p.perStone * Math.pow(vol / 0.75, 0.4) * (1 + 2 * near))));
    if (near > 0.5) zone++;
    const inside = (x: number, y: number, z: number) => {
      let hits = 0;
      for (let k = 0; k < T.length; k += 3) {   // Moller-Trumbore, ray from (x, y, z) along dir
        const a = T[k] * 3, b = T[k + 1] * 3, c = T[k + 2] * 3;
        const e1 = [Pin[b] - Pin[a], Pin[b + 1] - Pin[a + 1], Pin[b + 2] - Pin[a + 2]], e2 = [Pin[c] - Pin[a], Pin[c + 1] - Pin[a + 1], Pin[c + 2] - Pin[a + 2]];
        const h = [dir[1] * e2[2] - dir[2] * e2[1], dir[2] * e2[0] - dir[0] * e2[2], dir[0] * e2[1] - dir[1] * e2[0]], det = e1[0] * h[0] + e1[1] * h[1] + e1[2] * h[2];
        if (Math.abs(det) < 1e-12) continue;
        const f = 1 / det, s = [x - Pin[a], y - Pin[a + 1], z - Pin[a + 2]], u = f * (s[0] * h[0] + s[1] * h[1] + s[2] * h[2]);
        if (u < 0 || u > 1) continue;
        const qv = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]], v = f * (dir[0] * qv[0] + dir[1] * qv[1] + dir[2] * qv[2]);
        if (v < 0 || u + v > 1) continue;
        if (f * (e2[0] * qv[0] + e2[1] * qv[1] + e2[2] * qv[2]) > 1e-9) hits++;
      }
      return hits % 2 === 1;
    };
    const minGap = 0.55 * Math.cbrt(vol / n), mine: number[][] = [];
    for (let tries = 0; tries < n * 60 && mine.length < n; tries++) {
      const r = [0, 1, 2].map(q => lo[q] + (hi[q] - lo[q]) * randf(sid * 7919.3 + tries * 3.17 + q * 0.71));
      if (mine.some(m => Math.hypot(m[0] - r[0], m[1] - r[1], m[2] - r[2]) < minGap)) continue;
      if (!inside(r[0], r[1], r[2])) continue;
      mine.push(r);
    }
    for (const m of mine) { P.push(m[0], m[1], m[2]); stoneOut.push(sid); }
    total += mine.length;
  }
  detail.seeds = { total, zoneStones: zone };
  return { P, attribs: { stone: { type: 'f32', data: stoneOut } } };
};

// What the solver collides: each piece's extreme points in 42 directions (the 26 of a cube's neighbours and 16 level ones,
// for the drums' round sides), so its hull is the piece's own to within a centimetre. Pieces under minVolume (slivers where a
// cut grazed a rounded edge) are left out of the run and out of the page. Points: piece, part (the stone: glue), density, v.
export const hullCode = ({ input, params: p, detail }: any) => {
  const geo = input(1).geo, Pin = geo.P, pc = geo.prims.data('piece'), part = geo.prims.data('part');
  const pts = new Map<number, Set<number>>(), partOf = new Map<number, number>(), vol = new Map<number, number>();
  for (let q = 0; q < geo.primCount; q++) {
    const k = pc[q], a = geo.primStart[q], b = geo.primStart[q + 1];
    let s = pts.get(k); if (!s) { pts.set(k, s = new Set()); partOf.set(k, part[q]); vol.set(k, 0); }
    for (let v = a; v < b; v++) s.add(geo.vertPoint[v]);
    for (let v = a + 1; v + 1 < b; v++) {
      const i = geo.vertPoint[a] * 3, j = geo.vertPoint[v] * 3, l = geo.vertPoint[v + 1] * 3;
      vol.set(k, vol.get(k)! + (Pin[i] * (Pin[j + 1] * Pin[l + 2] - Pin[j + 2] * Pin[l + 1]) - Pin[i + 1] * (Pin[j] * Pin[l + 2] - Pin[j + 2] * Pin[l]) + Pin[i + 2] * (Pin[j] * Pin[l + 1] - Pin[j + 1] * Pin[l])) / 6);
    }
  }
  const dirs: number[][] = [];
  for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) for (const z of [-1, 0, 1]) if (x || y || z) { const l = Math.hypot(x, y, z); dirs.push([x / l, y / l, z / l]); }
  for (let i = 0; i < 16; i++) { const a = (i + 0.5) * Math.PI / 8; dirs.push([Math.cos(a), 0, Math.sin(a)]); }
  const P: number[] = [], piece: number[] = [], glue: number[] = [], dens: number[] = [];
  let dropped = 0, kept = 0;
  for (const [k, set] of [...pts.entries()].sort((x, y) => x[0] - y[0])) {
    if (Math.abs(vol.get(k)!) < p.minVolume) { dropped++; continue; }
    const ids = [...set], chosen = new Set<number>();
    for (const d of dirs) {
      let best = -Infinity, bi = ids[0];
      for (const i of ids) { const s = Pin[i * 3] * d[0] + Pin[i * 3 + 1] * d[1] + Pin[i * 3 + 2] * d[2]; if (s > best + 1e-7) { best = s; bi = i; } }
      chosen.add(bi);
    }
    for (const i of chosen) { P.push(Pin[i * 3], Pin[i * 3 + 1], Pin[i * 3 + 2]); piece.push(k); glue.push(partOf.get(k)!); dens.push(p.density); }
    kept++;
  }
  detail.hull = { pieces: kept, dropped, points: P.length / 3 };
  return { P, attribs: { piece: { type: 'i32', data: piece }, part: { type: 'i32', data: glue }, density: { type: 'f32', data: dens }, v: { type: 'f32x3', data: new Float32Array(P.length) } } };
};

// Tidy the fracture's pieces: each later Voronoi plane re-cuts the caps the earlier ones made, so a 24-piece drum comes out
// with fifty times the triangles it went in with, nearly all on its flat cut faces. Per piece: triangles that lie in one
// plane and touch are one flat region; a region's outline keeps only its corners (points where three or more regions meet;
// points along a straight edge between two regions, and inside one, go); each outline is cut into triangles again (ear
// clipping). Shared corners are kept on both sides, so every piece stays closed. A region whose outline is not one simple
// loop keeps its own triangles. Prims: piece, inside (1 on cut faces), part (the stone).
export const tidyCode = ({ input, params: p, detail }: any) => {
  const geo = input(1).geo, Pin = geo.P, pc = geo.prims.data('piece'), ins = geo.prims.data('inside'), part = geo.prims.data('part');
  const byPiece = new Map<number, number[][]>(), partOf = new Map<number, number>();
  for (let q = 0; q < geo.primCount; q++) {
    const a = geo.primStart[q], b = geo.primStart[q + 1];
    let list = byPiece.get(pc[q]); if (!list) { byPiece.set(pc[q], list = []); partOf.set(pc[q], part[q]); }
    for (let k = a + 1; k + 1 < b; k++) list.push([geo.vertPoint[a], geo.vertPoint[k], geo.vertPoint[k + 1], ins[q]]);
  }
  const outP: number[] = [], polys: number[][] = [], oPiece: number[] = [], oInside: number[] = [], oPart: number[] = [];
  let before = 0, after = 0, fallbacks = 0, fins = 0;
  const EPS = p.eps;
  for (const [k, T] of [...byPiece.entries()].sort((x, y) => x[0] - y[0])) {
    before += T.length;
    const vid = new Map<number, number>(), V: number[] = [];
    const loc = (i: number) => { let x = vid.get(i); if (x === undefined) { x = V.length; vid.set(i, x); V.push(i); } return x; };
    const tris = T.map(([a, b, c, f]) => [loc(a), loc(b), loc(c), f]);
    const N = V.length, X = (j: number) => Pin[V[j] * 3], Y = (j: number) => Pin[V[j] * 3 + 1], Z = (j: number) => Pin[V[j] * 3 + 2];
    const nT = tris.length, nrm = new Float64Array(nT * 3), area = new Float64Array(nT);
    tris.forEach(([a, b, c], t) => {
      const ux = X(b) - X(a), uy = Y(b) - Y(a), uz = Z(b) - Z(a), vx = X(c) - X(a), vy = Y(c) - Y(a), vz = Z(c) - Z(a);
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz);
      area[t] = l / 2; if (l > 0) { nrm[t * 3] = nx / l; nrm[t * 3 + 1] = ny / l; nrm[t * 3 + 2] = nz / l; }
    });
    const edge = new Map<number, number>();
    tris.forEach(([a, b, c], t) => { edge.set(a * N + b, t); edge.set(b * N + c, t); edge.set(c * N + a, t); });
    // flat regions, grown from the biggest triangles
    const group = new Int32Array(nT).fill(-1), order = Array.from({ length: nT }, (_, i) => i).sort((x, y) => area[y] - area[x]);
    const groups: { members: number[], n: number[], inside: number }[] = [];
    for (const t0 of order) {
      if (group[t0] >= 0) continue;
      const gi = groups.length, n = [nrm[t0 * 3], nrm[t0 * 3 + 1], nrm[t0 * 3 + 2]], a0 = tris[t0][0], d = n[0] * X(a0) + n[1] * Y(a0) + n[2] * Z(a0);
      const G = { members: [t0], n, inside: tris[t0][3] }; groups.push(G); group[t0] = gi;
      if (area[t0] < 1e-12) continue;
      const on = (j: number) => Math.abs(n[0] * X(j) + n[1] * Y(j) + n[2] * Z(j) - d) < EPS;
      const queue = [t0];
      while (queue.length) {
        const t = queue.pop()!, [a, b, c] = tris[t];
        for (const [u, v] of [[a, b], [b, c], [c, a]]) {
          const o = edge.get(v * N + u);
          if (o === undefined || group[o] >= 0 || tris[o][3] !== G.inside) continue;
          if (on(tris[o][0]) && on(tris[o][1]) && on(tris[o][2])) { group[o] = gi; G.members.push(o); queue.push(o); }
        }
      }
    }
    const vg = Array.from({ length: N }, () => new Set<number>());
    tris.forEach((t, i) => { vg[t[0]].add(group[i]); vg[t[1]].add(group[i]); vg[t[2]].add(group[i]); });
    const keep = new Uint8Array(N); for (let j = 0; j < N; j++) keep[j] = vg[j].size >= 3 ? 1 : 0;
    // a region's outline as one loop (null: not one simple loop)
    const outline = (gi: number) => {
      const next = new Map<number, number>();
      for (const t of groups[gi].members) { const [a, b, c] = tris[t]; for (const [u, v] of [[a, b], [b, c], [c, a]]) { const o = edge.get(v * N + u); if (o !== undefined && group[o] === gi) continue; if (next.has(u)) return null; next.set(u, v); } }
      if (!next.size) return null;
      const s = next.keys().next().value!, loop = [s]; let v = next.get(s)!;
      while (v !== s) { if (v === undefined || loop.length > next.size) return null; loop.push(v); v = next.get(v)!; }
      return loop.length === next.size ? loop : null;
    };
    // ear clipping in the region's plane; null when it cannot finish
    const clip = (gi: number, loop: number[]) => {
      const n = groups[gi].n, u0 = Math.abs(n[0]) < 0.9 ? [0, -n[2], n[1]] : [n[2], 0, -n[0]], ul = Math.hypot(...u0), U = u0.map(x => x / ul), Vv = [n[1] * U[2] - n[2] * U[1], n[2] * U[0] - n[0] * U[2], n[0] * U[1] - n[1] * U[0]];
      const q = loop.map(j => [X(j) * U[0] + Y(j) * U[1] + Z(j) * U[2], X(j) * Vv[0] + Y(j) * Vv[1] + Z(j) * Vv[2]]);
      let ar = 0; for (let i = 0; i < q.length; i++) { const a = q[i], b = q[(i + 1) % q.length]; ar += a[0] * b[1] - b[0] * a[1]; }
      if (ar <= 0) return null;
      const idx = loop.map((_, i) => i), out: number[][] = [];
      const cr = (a: number[], b: number[], c: number[]) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      let guard = 0;
      while (idx.length > 3 && guard++ < 100000) {
        let cut = false;
        for (let i = 0; i < idx.length; i++) {
          const ia = idx[(i + idx.length - 1) % idx.length], ib = idx[i], ic = idx[(i + 1) % idx.length], a = q[ia], b = q[ib], c = q[ic];
          if (cr(a, b, c) <= 1e-12) continue;
          let ok = true;
          for (const j of idx) { if (j === ia || j === ib || j === ic) continue; const pp = q[j]; if (cr(a, b, pp) >= -1e-12 && cr(b, c, pp) >= -1e-12 && cr(c, a, pp) >= -1e-12) { ok = false; break; } }
          if (!ok) continue;
          out.push([loop[ia], loop[ib], loop[ic]]); idx.splice(i, 1); cut = true; break;
        }
        if (!cut) return null;
      }
      if (cr(q[idx[0]], q[idx[1]], q[idx[2]]) <= 0) return null;
      out.push([loop[idx[0]], loop[idx[1]], loop[idx[2]]]);
      return out;
    };
    // regions that keep their own triangles keep every point on their outline, so their neighbours keep them too
    const own = new Uint8Array(groups.length), made: (number[][] | null)[] = new Array(groups.length).fill(null);
    for (let round = 0; round < 8; round++) {
      let changed = false;
      for (let gi = 0; gi < groups.length; gi++) {
        if (own[gi]) continue;
        if (groups[gi].members.length < 2) { own[gi] = 1; changed = true; continue; }
        const loop = outline(gi), kept = loop?.filter(j => keep[j]);
        const tri = kept && kept.length >= 3 ? clip(gi, kept) : null;
        if (!tri) { own[gi] = 1; changed = true; continue; }
        made[gi] = tri;
      }
      // points on the outline of a region that keeps its triangles are corners for everyone
      for (let gi = 0; gi < groups.length; gi++) if (own[gi]) for (const t of groups[gi].members) for (let c = 0; c < 3; c++) { const j = tris[t][c]; if (!keep[j]) { const o1 = vg[j].size > 1; if (o1) { keep[j] = 1; changed = true; } } }
      if (!changed) break;
    }
    const base = outP.length / 3, map = new Map<number, number>();
    const pt = (j: number) => { let x = map.get(j); if (x === undefined) { x = base + map.size; map.set(j, x); outP.push(X(j), Y(j), Z(j)); } return x; };
    const all: number[][] = [];
    for (let gi = 0; gi < groups.length; gi++) {
      const list = own[gi] ? groups[gi].members.map(t => tris[t].slice(0, 3)) : made[gi]!;
      if (own[gi] && groups[gi].members.length > 1) fallbacks++;
      for (const t of list) all.push([...t, groups[gi].inside]);
    }
    // a fin of no thickness (a cut that grazed a face): the same three points twice, facing both ways; both go
    const key = (t: number[]) => t.slice(0, 3).sort((x, y) => x - y).join(','), seen = new Map<string, number>();
    all.forEach((t, i) => { const kk = key(t); seen.set(kk, seen.has(kk) ? -1 : i); });
    for (const t of all) {
      if (seen.get(key(t)) === -1) { fins++; continue; }
      polys.push([pt(t[0]), pt(t[1]), pt(t[2])]); oPiece.push(k); oInside.push(t[3]); oPart.push(partOf.get(k)!); after++;
    }
  }
  detail.tidy = { before, after, fallbacks, fins };
  return { P: outP, polys, primAttribs: { piece: { type: 'i32', data: oPiece }, inside: { type: 'i32', data: oInside }, part: { type: 'i32', data: oPart } } };
};
