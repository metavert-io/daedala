// Dog breeds for character/dog: a table of breeds, each its measured proportions (what a dog of the breed measures: the
// breed standard's ratios where it gives them, anatomy's where it does not) and the parameters that build it, its coat
// (length, pattern and colours) and its ears and tail; mixes of breeds by weight; and the measuring of a built dog from
// its silhouettes, so a breed is checked against what it should measure. Plain JavaScript, browser-safe.
//
//   DOG_BREEDS: { 'german-shepherd', labrador, 'border-collie', husky } -> { name, standard, proportions (for dogSkeleton),
//     hair (the coat's length, 1 a medium double coat), coat (a pattern spec for dogCoatPattern), targets: { measure:
//     [value, tolerance] } }
//   dogBreed(spec, overrides) -> { proportions, hair, coat (a coat function), coatSpec, tip (the hairs' tips), targets }
//     spec: a breed's name, or { mix: { name: weight, ... } } (weights normalized; numbers and colours blended, the ears'
//     fold and the tail's carriage and curl too, so a mix of an erect- and a drop-eared breed has softer ears)
//     overrides: any proportions (deep-merged), and { hair, coat: { ...pattern keys } }
//   dogCoatPattern(spec) -> coat(p, n, tag): a colour (linear) at a point of the reference dog standing: a base colour; a
//     saddle (dark over the back and down the flanks, ragged at its edge); a mask (dark on the muzzle, blending up the bridge
//     and round the eyes, no line); a cap (dark over the crown, the ears' bases and round the eyes, a pale face below it); tan
//     points (spots over the eyes, the cheeks, the legs); white (a blaze up the face, a collar, the chest and belly, socks,
//     the tail's tip); paler undersides. Every edge soft.
//   dogMeasure(body) -> the measures (see MEASURES), from the body's rest pose: its side, front and top silhouettes (the
//     tail apart) and its joints
import { DOG_JOINTS, dogProportions, dogSkinColor, coatNoise, smoothstep as sm, REF_NECK_CARRIAGE, REF_EYE_ANGLE } from './dog.js';

const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const hyp = Math.hypot;

// ---- measuring a dog
// MEASURES (lengths as shares; angles in degrees):
//   withers (m: the topline over the shoulder blades' tops), trunk (point of the shoulder to the point of the buttock /
//   withers), chest (its depth / withers), legs (the ground to the brisket / withers), head (the nose's tip to the skull over
//   the atlas / withers), skullMuzzle (the occiput to the stop / the stop to the nose), skullWidth (across the cheekbones /
//   the skull's length), stopDepth (how far the profile falls in under the line from the crown to the nose / head),
//   muzzleDepthStop and muzzleDepthNose (its depth at the stop and 2 cm behind the nose's tip, over the chin / head), muzzleWidthNose
//   (/ skull width), eyeAlong (the nose to the eye's centre / head), eyeAngle (its gaze off the midline), neckCarriage (its
//   axis above the horizontal), neckLength (the withers to the nape along the crest / head), neckDepth (across its axis near
//   the head / head), earLength (/ the skull's length), earTip (the tip's height over the skull's top there / the skull's
//   length: below zero hanging), tailTip (the tail's tip over its root / withers), tailForward (its tip ahead of its root /
//   withers: above zero curled over the back)
export const MEASURES = ['withers', 'trunk', 'chest', 'legs', 'head', 'skullMuzzle', 'skullWidth', 'stopDepth', 'muzzleDepthStop', 'muzzleDepthNose', 'muzzleWidthNose', 'eyeAlong', 'eyeAngle', 'neckCarriage', 'neckLength', 'neckDepth', 'earLength', 'earTip', 'tailTip', 'tailForward'];
function raster(pieces, proj, cell, keep) {
  let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
  for (const pc of pieces) for (let v = 0; v < pc.count; v++) { const q = proj(pc.positions, v); u0 = Math.min(u0, q[0]); u1 = Math.max(u1, q[0]); v0 = Math.min(v0, q[1]); v1 = Math.max(v1, q[1]); }
  const nu = Math.ceil((u1 - u0) / cell) + 2, nv = Math.ceil((v1 - v0) / cell) + 2, g = new Uint8Array(nu * nv);
  for (const pc of pieces) {
    const I = pc.indices;
    for (let t = 0; t < I.length; t += 3) {
      if (keep && (!keep(pc, I[t]) || !keep(pc, I[t + 1]) || !keep(pc, I[t + 2]))) continue;
      const q = [I[t], I[t + 1], I[t + 2]].map(i => { const p = proj(pc.positions, i); return [(p[0] - u0) / cell, (p[1] - v0) / cell]; }), [A, B, C] = q;
      for (const P of q) g[Math.floor(P[0]) + Math.floor(P[1]) * nu] = 1;
      const d = (B[1] - C[1]) * (A[0] - C[0]) + (C[0] - B[0]) * (A[1] - C[1]); if (Math.abs(d) < 1e-12) continue;
      const x0 = Math.floor(Math.min(A[0], B[0], C[0])), x1 = Math.ceil(Math.max(A[0], B[0], C[0])), y0 = Math.floor(Math.min(A[1], B[1], C[1])), y1 = Math.ceil(Math.max(A[1], B[1], C[1]));
      for (let y = Math.max(0, y0); y <= Math.min(nv - 1, y1); y++) for (let x = Math.max(0, x0); x <= Math.min(nu - 1, x1); x++) {
        const l1 = ((B[1] - C[1]) * (x + 0.5 - C[0]) + (C[0] - B[0]) * (y + 0.5 - C[1])) / d, l2 = ((C[1] - A[1]) * (x + 0.5 - C[0]) + (A[0] - C[0]) * (y + 0.5 - C[1])) / d;
        if (l1 >= 0 && l2 >= 0 && l1 + l2 <= 1) g[x + y * nu] = 1;
      }
    }
  }
  const at = (u, v) => { const x = Math.floor((u - u0) / cell), y = Math.floor((v - v0) / cell); return x >= 0 && y >= 0 && x < nu && y < nv && g[x + y * nu] === 1; };
  const col = (u, top) => { const x = Math.floor((u - u0) / cell); if (x < 0 || x >= nu) return null; if (top) { for (let y = nv - 1; y >= 0; y--) if (g[x + y * nu]) return v0 + (y + 1) * cell; } else for (let y = 0; y < nv; y++) if (g[x + y * nu]) return v0 + y * cell; return null; };
  const row = (v, hi) => { const y = Math.floor((v - v0) / cell); if (y < 0 || y >= nv) return null; if (hi) { for (let x = nu - 1; x >= 0; x--) if (g[x + y * nu]) return u0 + (x + 1) * cell; } else for (let x = 0; x < nu; x++) if (g[x + y * nu]) return u0 + x * cell; return null; };
  return { g, u0, v0, nu, nv, cell, at, top: u => col(u, true), bot: u => col(u, false), front: v => row(v, true), back: v => row(v, false), reach: (p, d) => { let s = 0; while (at(p[0] + d[0] * s, p[1] + d[1] * s) && s < 0.6) s += cell * 0.25; return s; } };
}
// the side silhouette (z across, y up) of the given pieces, without the tail: for drawing a dog's outline over a target
export function dogSilhouette(body, { cell = 0.002, view = 'side', parts = null } = {}) {
  const bones = body.skeleton.bones, tail = new Set(bones.map((b, i) => (/^tail/.test(b.name) ? i : -1)).filter(i => i >= 0));
  const on = (pc, v, S) => { let w = 0; for (let k = 0; k < 4; k++) if (S.has(pc.skinIndex[v * 4 + k])) w += pc.skinWeight[v * 4 + k]; return w; };
  const pcs = body.pieces.filter(p => (parts ? parts.test(p.name) : !/^(tongue|teeth|gums|mouthBack|lipEdge)/.test(p.name)));
  const proj = view === 'front' ? (P, v) => [P[v * 3], P[v * 3 + 1]] : view === 'top' ? (P, v) => [P[v * 3], P[v * 3 + 2]] : (P, v) => [P[v * 3 + 2], P[v * 3 + 1]];
  return raster(pcs, proj, cell, view === 'side' ? (pc, v) => on(pc, v, tail) < 0.5 : null);
}
export function dogMeasure(body, { cell = 0.001 } = {}) {
  const J = body.joints ?? DOG_JOINTS, bones = body.skeleton.bones;
  const set = re => new Set(bones.map((b, i) => (re.test(b.name) ? i : -1)).filter(i => i >= 0));
  const tailB = set(/^tail/), trunkB = set(/^(root|spine|chest|neck)/);
  const on = (pc, v, S) => { let w = 0; for (let k = 0; k < 4; k++) if (S.has(pc.skinIndex[v * 4 + k])) w += pc.skinWeight[v * 4 + k]; return w; };
  const piece = n => body.pieces.find(p => p.name === n);
  const headParts = body.pieces.filter(p => /^(head|nose|flews|lid|eye)/.test(p.name));
  const side = (P, v) => [P[v * 3 + 2], P[v * 3 + 1]];
  const S = raster(body.pieces.filter(p => !/^(ear|tongue|teeth|gums|mouthBack|lipEdge)/.test(p.name)), side, cell, (pc, v) => on(pc, v, tailB) < 0.5);
  const SB = raster([piece('body')], side, cell, (pc, v) => on(pc, v, tailB) < 0.5);
  const ST = raster([piece('body')], side, cell, (pc, v) => on(pc, v, trunkB) > 0.6);
  const SH = raster(headParts, side, cell);
  // the withers, the points of the shoulder and the buttock, the brisket
  const W = SB.top(J.scapL[2]), wz = J.scapL[2];
  let pro = -Infinity; for (let y = J.shoulderL[1] - 0.07 * W / 0.6; y <= J.shoulderL[1]; y += cell) pro = Math.max(pro, SB.front(y) ?? -Infinity);
  let butt = Infinity; for (let y = J.hipL[1] - 0.1 * W / 0.6; y <= J.hipL[1]; y += cell) butt = Math.min(butt, SB.back(y) ?? Infinity);
  let floor = Infinity; for (let z = J.elbowL[2] - 0.1 * W / 0.6; z <= J.elbowL[2] + 0.04 * W / 0.6; z += cell) { const b = ST.bot(z); if (b != null) floor = Math.min(floor, b); }
  // the head: its nose, the skull over the atlas, the crown, the stop
  let nose = -Infinity; for (const pc of headParts) for (let v = 0; v < pc.count; v++) nose = Math.max(nose, pc.positions[v * 3 + 2]);
  const occZ = J.head[2], HL = nose - occZ, e = J.eyeL;
  let crown = -Infinity, crownZ = occZ; for (let z = occZ - 0.03; z <= e[2]; z += cell) { const t = S.top(z); if (t > crown) { crown = t; crownZ = z; } }
  const nz = nose - 0.012, ny = S.top(nz);
  let stop = { d: -Infinity, z: e[2] }; for (let z = crownZ + 0.005; z <= nz - 0.02; z += cell) { const t = S.top(z), ch = crown + (ny - crown) * (z - crownZ) / (nz - crownZ); if (ch - t > stop.d) stop = { d: ch - t, z }; }
  const skullL = stop.z - occZ, muzzleL = nose - stop.z;
  let skullW = 0, mwNose = 0;
  for (const pc of headParts) for (let v = 0; v < pc.count; v++) {
    const P = pc.positions, x = 2 * Math.abs(P[v * 3]), y = P[v * 3 + 1], z = P[v * 3 + 2];
    if (z >= occZ && z <= e[2] && Math.abs(y - e[1]) < 0.03) skullW = Math.max(skullW, x);
    if (z >= nose - 0.015 && z <= nose - 0.009) mwNose = Math.max(mwNose, x);
  }
  const depth = z => SH.top(z) - SH.bot(z);
  // the neck: its axis from its base to the skull's joint; the crest from the withers to the nape; its depth across near
  // the head
  let nape = { d: -Infinity, z: occZ, y: S.top(occZ) }; const occY = S.top(occZ);
  for (let z = wz; z <= occZ; z += cell) { const t = S.top(z), ch = W + (occY - W) * (z - wz) / (occZ - wz); if (ch - t > nape.d) nape = { d: ch - t, z, y: t }; }
  const ax = [J.head[2] - J.neck[2], J.head[1] - J.neck[1]], al = hyp(...ax), n = [-ax[1] / al, ax[0] / al], p8 = [J.neck[2] + ax[0] * 0.8, J.neck[1] + ax[1] * 0.8];
  const neckDepth = S.reach(p8, n) + S.reach(p8, [-n[0], -n[1]]);
  // the ears (along their bones) and the tail (its joints)
  const earLen = hyp(...J.earL1.map((v, i) => v - J.earL[i])) + hyp(...J.earLTip.map((v, i) => v - J.earL1[i]));
  const r = (x, d = 3) => +x.toFixed(d);
  return {
    withers: r(W), trunk: r((pro - butt) / W), chest: r((W - floor) / W), legs: r(floor / W), head: r(HL / W), skullMuzzle: r(skullL / muzzleL), skullWidth: r(skullW / skullL),
    stopDepth: r(stop.d / HL), muzzleDepthStop: r(depth(stop.z) / HL), muzzleDepthNose: r(depth(nose - 0.02) / HL), muzzleWidthNose: r(mwNose / skullW),
    eyeAlong: r((nose - e[2]) / HL), eyeAngle: r(Math.atan2(J.eyeLf[0] - e[0], J.eyeLf[2] - e[2]) * 180 / Math.PI, 1),
    neckCarriage: r(Math.atan2(ax[1], ax[0]) * 180 / Math.PI, 1), neckLength: r(hyp(nape.z - wz, nape.y - W) / HL), neckDepth: r(neckDepth / HL),
    earLength: r(earLen / skullL), earTip: r((J.earLTip[1] - S.top(J.earL[2])) / skullL),
    tailTip: r((J.tailTip[1] - J.tail0[1]) / W), tailForward: r((J.tailTip[2] - J.tail0[2]) / W),
    // (where things are, for drawing them)
    at: { withers: [wz, W], prosternum: pro, buttock: butt, brisket: floor, nose, occiput: [occZ, occY], crown: [crownZ, crown], stop: stop.z, nape: [nape.z, nape.y], eye: [e[2], e[1]] },
  };
}

// ---- coats: a pattern by regions of the reference dog standing, every edge soft (noise-ragged smoothsteps)
const mixc = (a, b, t) => lerp3(a, b, clamp(t, 0, 1));
// the reference's eyes (left), the stop
const EYE = [0.0362, 0.737, 0.487];
export const COAT_DEFAULTS = {
  base: [0.4, 0.165, 0.045],
  under: { color: [0.6, 0.44, 0.26], amount: 0 }, legsInside: { color: [0.52, 0.27, 0.1], amount: 0 },
  nape: { color: [0.05, 0.024, 0.009], amount: 0 },
  saddle: { color: [0.011, 0.0085, 0.0075], amount: 0, low: 0.425 },
  mask: { color: [0.024, 0.0185, 0.0155], brown: [0.062, 0.032, 0.014], vary: 1, amount: 0, reach: 1 },
  cap: { color: [0.05, 0.024, 0.009], amount: 0, goggles: 0 },
  points: { color: [0.52, 0.27, 0.1], amount: 0 },
  white: { color: [0.62, 0.6, 0.55], blaze: 0, collar: 0, chest: 0, belly: 0, socks: 0, tailTip: 0, face: 0 },
  tail: { top: [0.011, 0.0085, 0.0075], topAmount: 0, tip: [0.011, 0.0085, 0.0075], tipAmount: 0, under: [0.52, 0.27, 0.1], underAmount: 0 },
  ears: { color: [0.011, 0.0085, 0.0075], amount: 1 },
  tips: { dark: 0, color: [0.011, 0.0085, 0.0075], lighten: 0.16, grizzle: 0, grizzleColor: [0.11, 0.06, 0.028] },
};
const deepMerge = (a, b) => { if (!b) return a; const o = Array.isArray(a) ? a.slice() : { ...a }; for (const [k, v] of Object.entries(b)) o[k] = v && typeof v === 'object' && !Array.isArray(v) && a?.[k] && typeof a[k] === 'object' ? deepMerge(a[k], v) : v; return o; };
export function dogCoatPattern(spec = {}) {
  const S = deepMerge(COAT_DEFAULTS, spec);
  const coat = (p, n, tag = 0) => {
    const sk = dogSkinColor(tag); if (sk) return sk;
    const [x, y, z] = p, ax = Math.abs(x), nz = coatNoise(p, 22) - 0.5, nz2 = coatNoise(p, 60) - 0.5;
    let c = S.base;
    // the shoulders and the back of the neck sable, running into the saddle
    const nape = sm(0.12, 0.3, z) * sm(0.5, 0.62, y) * sm(-0.1, 0.5, n[1] - 0.25 * Math.abs(n[0])) * (z < 0.4 ? 1 : 0);
    c = mixc(c, S.nape.color, (nape * 0.75 + nz2 * 0.2) * S.nape.amount);
    // the saddle: down the flanks to about the middle of the ribs, from behind the shoulders to the croup, ragged at its edge
    const line = S.saddle.low + 0.035 * Math.cos(clamp((z + 0.08) * 7, -Math.PI, Math.PI)) + nz * 0.05;
    const saddle = sm(line - 0.02, line + 0.035, y) * sm(0.2, 0.08, z + nz * 0.05) * sm(-0.43, -0.33, z) * (z < -0.36 ? sm(0.2, 0.6, n[1]) : 1);
    c = mixc(c, S.saddle.color, saddle * 0.96 * S.saddle.amount);
    // the tail: its top (facing away) and its tip, its underside
    if (z < -0.37 && y < 0.5 && ax < 0.05) {
      const top = sm(0.35, -0.35, n[2]) * sm(0.1, 0.42, y + 0.1 * n[1]);
      c = mixc(c, S.tail.under, S.tail.underAmount);
      c = mixc(c, S.tail.top, top * 0.95 * S.tail.topAmount);
      c = mixc(c, S.tail.tip, sm(0.19, 0.15, y) * S.tail.tipAmount);
      c = mixc(c, S.white.color, sm(0.18, 0.13, y) * S.white.tailTip);
    }
    // the head
    if (z > 0.36 && y > 0.6) {
      const dE = Math.hypot(ax - EYE[0], y - EYE[1], z - EYE[2]);
      // the cap: the crown and the forehead dark, coming down round the eyes (goggles) and to the ears' bases
      c = mixc(c, S.nape.color, sm(0.73, 0.775, y) * 0.75 * S.nape.amount);
      const crown = sm(0.735, 0.78, y) * sm(-0.1, 0.4, n[1]) * (1 - sm(0.47, 0.5, z) * 0.3) * (0.45 + 0.55 * sm(0.022, 0.0, ax));
      const goggles = sm(0.03, 0.016, dE) * S.cap.goggles;
      c = mixc(c, S.cap.color, Math.max(crown, goggles) * 0.8 * S.cap.amount);
      // the mask: black from the nose back over the muzzle, fading into the head's colour from mid-muzzle to the eyes (no
      // line), lighter low on the cheeks behind the mouth; a darker band up the bridge between the eyes; dark round the eyes
      const reach = S.mask.reach, along = sm(0.47 - 0.02 * reach, 0.575 - 0.02 * reach, z + nz * 0.03);
      // (lighter on the cheeks: below the eyes and back from the corners of the mouth the head's own colour, the mask a
      // muzzle's, not a block over the lower face)
      const sides = Math.max(sm(0.022, 0.042, ax) * sm(0.56, 0.5, z) * sm(0.72, 0.69, y), sm(0.026, 0.04, ax) * sm(0.53, 0.49, z) * sm(0.745, 0.715, y) * 0.8);
      const bridge = sm(0.02, 0.006, ax + nz * 0.006) * sm(0.43, 0.5, z) * sm(0.79, 0.745, y) * reach;
      const round = sm(0.029, 0.0135, dE + nz * 0.006) * reach;
      const under = sm(-0.2, -0.7, n[1]) * sm(0.52, 0.58, z);
      const mask = clamp(Math.max(along * (1 - 0.9 * sides), bridge * 0.8, round * 0.75, under * along), 0, 1);
      // (by value: near-black at the nose and on the lips, browner over the bridge's top and round the eyes, so the muzzle
      // has form, not one flat black)
      const top = sm(0.35, 0.85, n[1]) * sm(0.615, 0.53, z), lips = Math.max(sm(0.6, 0.63, z), sm(0.693, 0.684, y) * sm(0.5, 0.53, z));
      const maskCol = mixc(mixc(S.mask.color, S.mask.brown, Math.max(top * 0.55, round * 0.7, bridge * 0.5 * sm(0.5, 0.47, z)) * S.mask.vary), S.mask.color.map(v => v * 0.55), lips * S.mask.vary);
      c = mixc(c, maskCol, mask * 0.97 * S.mask.amount);
      // tan points: the cheeks and spots over the eyes
      const cheeks = sm(0.024, 0.038, ax) * sm(0.745, 0.712, y) * sm(0.56, 0.48, z) * sm(0.39, 0.43, z);
      const pips = Math.max(0, 1 - Math.hypot(ax - 0.031, y - 0.761, z - 0.476) / 0.011);
      c = mixc(c, S.points.color, (cheeks * (1 - mask * S.mask.amount * 0.6) + pips * 0.85) * S.points.amount);
      // white on the face: a blaze up the middle from the nose to the forehead; a pale face under a cap
      const blaze = sm(0.012 + 0.004 * (z < 0.5 ? 1 : 0), 0.004, ax + nz * 0.005) * sm(0.43, 0.47, z) * (y > 0.725 || z > 0.6 ? 1 : 0);
      const face = sm(0.745, 0.72, y + nz * 0.01) * sm(0.4, 0.46, z) * (1 - sm(0.03, 0.016, dE) * S.cap.goggles);
      c = mixc(c, S.white.color, Math.max(blaze * S.white.blaze, face * S.white.face));
      // the throat under the jaw lighter
      c = mixc(c, S.points.color, sm(-0.3, -0.75, n[1]) * sm(0.6, 0.5, z) * (1 - mask) * S.points.amount);
    }
    // white: a collar round the neck, the chest, the belly, socks
    const collar = sm(0.18, 0.24, z + nz * 0.04) * sm(0.36, 0.3, z + nz * 0.04) * sm(0.42, 0.5, y);
    const chest = sm(0.12, 0.24, z) * sm(0.55, 0.38, y) * sm(-0.1, 0.6, n[2] - 0.6 * n[1]) * sm(0.075, 0.03, ax + nz * 0.02);
    const belly = sm(-0.3, -0.75, n[1]) * sm(0.45, 0.38, y);
    const socks = sm(0.12 + nz * 0.04, 0.06, y);
    c = mixc(c, S.white.color, Math.max(collar * S.white.collar, chest * S.white.chest, belly * S.white.belly, socks * S.white.socks));
    // paler undersides: the throat, the forechest and the belly, a little blaze on the chest; the insides of the legs; the feet
    const under = sm(-0.35, -0.8, n[1]) * sm(0.46, 0.38, y) * (z > -0.36 ? 1 : 0);
    c = mixc(c, S.under.color, under * 0.75 * S.under.amount);
    const fore = sm(0.15, 0.27, z) * sm(0.45, 0.33, y) * sm(0.2, 0.75, n[2]) * sm(0.06, 0.02, ax);
    c = mixc(c, S.under.color, fore * 0.65 * S.under.amount);
    const inner = (y < 0.32 ? 1 : 0) * sm(0.2, -0.6, n[0] * Math.sign(x || 1)) * sm(0.32, 0.22, y);
    c = mixc(c, S.legsInside.color, inner * 0.6 * S.legsInside.amount);
    if (y < 0.06) c = mixc(c, S.legsInside.color, sm(0.06, 0.02, y) * 0.5 * S.legsInside.amount);
    return c;
  };
  // (the ears' backs darkened toward their edges and tips with this, by this much)
  coat.earEdge = { color: S.ears.color, amount: S.ears.amount };
  return coat;
}
// the colour at a hair's tip from its root's: tipped dark where the coat is sable (tan hairs tipped black), else lighter
export function dogCoatTip(spec = {}) {
  const T = deepMerge(COAT_DEFAULTS.tips, spec.tips);
  // (grizzle: a share of the hairs where the coat is a mask's brown-black (not the saddle's black, not the lips'), picked by
  // where they grow, tipped lighter: the lighter fur through a mask)
  const pick = p => { const x = Math.sin(p[0] * 91731.7 + p[1] * 31337.1 + p[2] * 7919.3) * 43758.5453; return x - Math.floor(x); };
  return (root, p = null) => {
    const lum = root[0] * 0.3 + root[1] * 0.6 + root[2] * 0.1;
    if (T.grizzle > 0 && p && lum > 0.013 && lum <= 0.03 && pick(p) < T.grizzle) return lerp3(root, T.grizzleColor, 0.85);
    if (T.dark > 0 && lum > 0.025 && lum < 0.11) return lerp3(root, T.color, 0.75 * T.dark);
    return root.map(v => Math.min(1, v * (1 + T.lighten) + 0.006));
  };
}

// ---- the breeds. `proportions` builds the dog (dogSkeleton); `targets` is what it measures (dogMeasure): [value, tolerance]
// Sources: the FCI standards (166 German Shepherd Dog, 122 Labrador Retriever, 297 Border Collie, 270 Siberian Husky) for
// the ratios they give (trunk to withers, chest, the skull to the muzzle, the neck's carriage, the ears and the tail); dog
// anatomy for the rest (the head's length to the withers, depths and breadths, where the eye sits).
const lin = (r, g, b) => [r, g, b].map(v => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); });
const BLACK = [0.011, 0.0085, 0.0075];
export const DOG_BREEDS = {
  'german-shepherd': {
    name: 'German Shepherd Dog', standard: 'FCI 166',
    proportions: { height: 0.57, length: 0.85, legs: 1, girth: 1, bone: 1.1, chest: 0.88, head: 1, muzzle: 1, skull: 1.18, muzzleWidth: 1.05, muzzleDepth: 1.12, stop: 1, neck: { length: 1, carriage: 45, girth: 1.05 }, eyes: { angle: 20 }, ears: { length: 0.96, width: 0.84, fold: 0 }, tail: { length: 1.05, girth: 1, carriage: 0, curl: 0 } },
    hair: 1,
    coat: { base: [0.4, 0.165, 0.045], nape: { amount: 1 }, saddle: { amount: 1, low: 0.425 }, mask: { amount: 1, reach: 1 }, cap: { color: [0.02, 0.012, 0.007], amount: 0.9 }, points: { amount: 1 }, under: { amount: 1 }, legsInside: { amount: 1 }, tail: { topAmount: 1, tipAmount: 1, underAmount: 1 }, ears: { amount: 1 }, tips: { dark: 1, grizzle: 0.3 } },
    targets: { withers: [0.6, 0.03], trunk: [1.135, 0.04], chest: [0.465, 0.03], head: [0.41, 0.025], skullMuzzle: [1, 0.1], skullWidth: [1, 0.15], muzzleDepthStop: [0.36, 0.04], muzzleDepthNose: [0.24, 0.04], eyeAlong: [0.53, 0.035], eyeAngle: [20, 2], neckCarriage: [45, 3], earLength: [0.95, 0.15], earTip: [0.7, 0.2], tailTip: [-0.62, 0.1] },
  },
  labrador: {
    name: 'Labrador Retriever', standard: 'FCI 122',
    proportions: { height: 0.52, length: 0.75, legs: 1.04, girth: 1.06, bone: 1.12, chest: 0.84, head: 1.07, muzzle: 0.9, skull: 1.3, muzzleWidth: 1.24, muzzleDepth: 1.22, stop: 1.25, neck: { length: 0.92, carriage: 42, girth: 1.1 }, eyes: { angle: 21 }, ears: { length: 1, width: 1.28, fold: 1 }, tail: { length: 0.9, girth: 1.8, carriage: 45, curl: 60 } },
    hair: 0.4,
    coat: { base: lin(205, 160, 100), under: { color: lin(232, 208, 165), amount: 0.8 }, legsInside: { color: lin(225, 195, 145), amount: 0.6 }, ears: { color: lin(160, 110, 62), amount: 0.3 }, tips: { lighten: 0.1 } },
    targets: { withers: [0.56, 0.03], trunk: [1.07, 0.05], chest: [0.5, 0.04], head: [0.4, 0.03], skullMuzzle: [1.05, 0.12], skullWidth: [1.15, 0.15], eyeAngle: [21, 2], neckCarriage: [42, 3], earTip: [-0.6, 0.35], tailTip: [-0.15, 0.15] },
  },
  'border-collie': {
    name: 'Border Collie', standard: 'FCI 297',
    proportions: { height: 0.505, length: 0.88, legs: 1.02, girth: 0.92, bone: 0.95, chest: 0.92, head: 0.98, muzzle: 1, skull: 1.08, muzzleWidth: 0.92, muzzleDepth: 0.95, stop: 1.3, neck: { length: 1, carriage: 40, girth: 0.98 }, eyes: { angle: 20 }, ears: { length: 0.86, width: 0.9, fold: 0.5 }, tail: { length: 1.05, girth: 1, carriage: -5, curl: 40 } },
    hair: 1.4,
    coat: { base: [0.012, 0.0095, 0.009], white: { color: lin(236, 232, 224), blaze: 1, collar: 1, chest: 1, belly: 0.8, socks: 1, tailTip: 1 }, ears: { color: [0.012, 0.0095, 0.009], amount: 0 }, tips: { lighten: 0.3 } },
    targets: { withers: [0.53, 0.03], trunk: [1.1, 0.05], head: [0.4, 0.03], skullMuzzle: [1, 0.12], eyeAngle: [20, 2], neckCarriage: [40, 3], earTip: [0.25, 0.25], tailTip: [-0.55, 0.15] },
  },
  husky: {
    name: 'Siberian Husky', standard: 'FCI 270',
    proportions: { height: 0.53, length: 0.86, legs: 1, girth: 0.98, bone: 1, chest: 0.95, head: 0.98, muzzle: 1, skull: 1.08, muzzleWidth: 1, muzzleDepth: 1, stop: 1.15, neck: { length: 1, carriage: 48, girth: 1.12 }, eyes: { angle: 20 }, ears: { length: 0.78, width: 0.92, fold: 0 }, tail: { length: 0.95, girth: 1.15, carriage: 110, curl: 190 } },
    hair: 1.3,
    coat: { base: lin(120, 118, 118), saddle: { color: lin(45, 43, 45), amount: 0.85, low: 0.45 }, cap: { color: lin(40, 38, 40), amount: 1, goggles: 0.9 }, white: { color: lin(238, 236, 232), face: 1, chest: 1, belly: 1, socks: 0.8 }, tail: { top: lin(50, 48, 50), topAmount: 0.8, tip: lin(30, 29, 30), tipAmount: 0.6 }, ears: { color: lin(40, 38, 40), amount: 0.8 }, tips: { dark: 0.6, color: lin(30, 29, 30) } },
    targets: { withers: [0.555, 0.035], trunk: [1.1, 0.05], head: [0.4, 0.03], skullMuzzle: [1, 0.12], eyeAngle: [20, 2], neckCarriage: [48, 3], earTip: [0.6, 0.2], tailForward: [0.15, 0.15] },
  },
};
// blend values by weight: numbers, colours (arrays) and objects key by key; anything else from the heaviest
function blend(items) {
  const [v0] = items[0];
  if (typeof v0 === 'number') return items.reduce((a, [v, w]) => a + v * w, 0);
  if (Array.isArray(v0)) return v0.map((_, i) => items.reduce((a, [v, w]) => a + v[i] * w, 0));
  if (v0 && typeof v0 === 'object') { const keys = new Set(items.flatMap(([v]) => Object.keys(v))), o = {}; for (const k of keys) { const its = items.filter(([v]) => v[k] !== undefined).map(([v, w]) => [v[k], w]), tw = its.reduce((a, e) => a + e[1], 0); o[k] = blend(its.map(([v, w]) => [v, w / tw])); } return o; }
  return items.slice().sort((a, b) => b[1] - a[1])[0][0];
}
// a breed's proportions with every key (the reference's where it leaves one out), the ears by fold
const fullProps = p => { const P = dogProportions(p); delete P.ears.type; P.neck.carriage ??= REF_NECK_CARRIAGE; P.eyes.angle ??= REF_EYE_ANGLE; return P; };
export function dogBreed(spec = 'german-shepherd', overrides = {}) {
  const w = typeof spec === 'string' ? { [spec]: 1 } : { ...(spec.mix ?? spec) };
  for (const k of Object.keys(w)) if (!DOG_BREEDS[k]) throw new Error(`dogBreed: no breed '${k}' (${Object.keys(DOG_BREEDS).join(', ')})`);
  const tot = Object.values(w).reduce((a, b) => a + b, 0); if (!(tot > 0)) throw new Error('dogBreed: the weights must add up to more than nothing');
  const items = Object.entries(w).filter(([, x]) => x > 0).map(([k, x]) => [DOG_BREEDS[k], x / tot]);
  let proportions = blend(items.map(([b, x]) => [fullProps(b.proportions), x]));
  const hair = blend(items.map(([b, x]) => [b.hair, x]));
  let coatSpec = blend(items.map(([b, x]) => [deepMerge(COAT_DEFAULTS, b.coat), x]));
  const keys = new Set(items.flatMap(([b]) => Object.keys(b.targets))), targets = {};
  for (const k of keys) { const its = items.filter(([b]) => b.targets[k]); if (its.length === items.length) targets[k] = [blend(its.map(([b, x]) => [b.targets[k][0], x])), Math.max(...its.map(([b]) => b.targets[k][1]))]; }
  const { hair: hairO, coat: coatO, ...propO } = overrides;
  proportions = deepMerge(proportions, propO);
  if (coatO) coatSpec = deepMerge(coatSpec, coatO);
  const f = proportions.ears.fold; proportions.ears.type = f < 0.25 ? 'erect' : f < 0.75 ? 'semi' : 'drop';
  return { breeds: Object.fromEntries(items.map(([b, x]) => [Object.keys(DOG_BREEDS).find(k => DOG_BREEDS[k] === b), x])), proportions, hair: hairO ?? hair, coatSpec, coat: dogCoatPattern(coatSpec), tip: dogCoatTip(coatSpec), targets };
}
