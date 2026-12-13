// Crowds of people walking, cheaply: one body per kind of clothing, its walk baked once into frames, drawn as instances.
// Browser-safe plain JavaScript (runs in a worker as well).
//
// humanFigure({ height, build, clothing: 'trousers' | 'coat' | 'longdress' | 'skirt', hat }) -> { bones, parts, legs }:
//   a person blocked in on a standard skeleton (pelvis, chest, head, thighs, shins, feet, upper arms, forearms), with the
//   clothing as shapes too (a coat's skirts, a dress, a hat), each part tagged (TAGS: skin, hair, top, bottom, shoes, hat)
//   so the page colours clothes by period.
// bakeWalk(figure, { cell, frames, speed }) -> { count, indices, tag, frames, positions, normals (Float32Array of
//   (frames + 1) x count x 4: the walk's frames, then a standing pose), cycle (metres walked in one cycle), speed }:
//   the body made with Daedala's body (surface nets over the blended shapes, skinned to the nearest bones), walked on flat
//   ground by Daedala's gait (biped, feet planted), the arms swinging against the legs, the hips swaying and the shoulders
//   turning against them, and every frame skinned (linear blend). A page plays it by distance walked: frame =
//   fract(distance / cycle) x frames, so the feet stay where they were put down.
import { buildBody } from './body.js';
import { createGait, solveTwoBone } from './gait.js';

export const TAGS = { skin: 0, hair: 1, top: 2, bottom: 3, shoes: 4, hat: 5 };
const B = { pelvis: 0, chest: 1, head: 2, thighL: 3, shinL: 4, footL: 5, thighR: 6, shinR: 7, footR: 8, armL: 9, foreL: 10, armR: 11, foreR: 12 };
export const HUMAN_BONES = Object.keys(B);

export function humanFigure({ height = 1.72, build = 1, clothing = 'trousers', hat = false } = {}) {
  const s = height / 1.72, w = build;
  const P = (x, y, z = 0) => [x * s * (Math.abs(x) > 0 ? w : 1), y * s, z * s];
  const hipY = 0.93, kneeY = 0.5, ankleY = 0.08, hx = 0.095, shY = 1.42, elY = 1.14, wrY = 0.88;
  const bones = [
    { name: 'pelvis', parent: -1, head: P(0, hipY), tail: P(0, 1.06) },
    { name: 'chest', parent: 0, head: P(0, 1.06), tail: P(0, 1.44) },
    { name: 'head', parent: 1, head: P(0, 1.46), tail: P(0, 1.75) },
    { name: 'thighL', parent: 0, head: P(-hx, hipY), tail: P(-hx, kneeY) },
    { name: 'shinL', parent: 3, head: P(-hx, kneeY), tail: P(-hx, ankleY) },
    { name: 'footL', parent: 4, head: P(-hx, ankleY), tail: P(-hx, 0.03, 0.17) },
    { name: 'thighR', parent: 0, head: P(hx, hipY), tail: P(hx, kneeY) },
    { name: 'shinR', parent: 6, head: P(hx, kneeY), tail: P(hx, ankleY) },
    { name: 'footR', parent: 7, head: P(hx, ankleY), tail: P(hx, 0.03, 0.17) },
    { name: 'armL', parent: 1, head: P(-0.19, shY), tail: P(-0.215, elY) },
    { name: 'foreL', parent: 9, head: P(-0.215, elY), tail: P(-0.225, wrY) },
    { name: 'armR', parent: 1, head: P(0.19, shY), tail: P(0.215, elY) },
    { name: 'foreR', parent: 11, head: P(0.215, elY), tail: P(0.225, wrY) },
  ];
  const T = TAGS, cone = (bone, a, b, r0, r1, tag, weight) => ({ bone, kind: 'cone', a, b, r0: r0 * s, r1: r1 * s, tag, weight }), ell = (bone, c, radii, tag, weight) => ({ bone, kind: 'ellipsoid', c, radii: radii.map(r => r * s), tag, weight });
  const coat = clothing === 'coat', dress = clothing === 'longdress', skirt = clothing === 'skirt';
  const legTag = dress || skirt ? T.skin : T.bottom;
  const parts = [
    // the body: hips, belly, chest, shoulders, neck and head
    ell(B.pelvis, P(0, 0.95), [0.16 * w, 0.11, 0.11], T.bottom),
    ell(B.pelvis, P(0, 1.07), [0.145 * w, 0.12, 0.095], T.top),
    ell(B.chest, P(0, 1.27, 0.005), [0.165 * w, 0.17, 0.105], T.top),
    cone(B.chest, P(-0.17, 1.4), P(0.17, 1.4), 0.06, 0.06, T.top),
    cone(B.head, P(0, 1.43), P(0, 1.52), 0.05, 0.048, T.skin),
    ell(B.head, P(0, 1.615, 0.012), [0.082, 0.108, 0.098], T.skin),
    ell(B.head, P(0, 1.655, -0.012), [0.087, 0.085, 0.098], T.hair),
    // legs and feet
    cone(B.thighL, P(-hx, hipY - 0.02), P(-hx, kneeY), 0.072, 0.052, legTag), cone(B.shinL, P(-hx, kneeY), P(-hx, ankleY + 0.02), 0.05, 0.036, legTag),
    cone(B.thighR, P(hx, hipY - 0.02), P(hx, kneeY), 0.072, 0.052, legTag), cone(B.shinR, P(hx, kneeY), P(hx, ankleY + 0.02), 0.05, 0.036, legTag),
    cone(B.footL, P(-hx, 0.06, -0.02), P(-hx, 0.04, 0.16), 0.045, 0.038, T.shoes), cone(B.footR, P(hx, 0.06, -0.02), P(hx, 0.04, 0.16), 0.045, 0.038, T.shoes),
    // arms and hands
    cone(B.armL, P(-0.19, shY), P(-0.215, elY), 0.045, 0.038, T.top), cone(B.foreL, P(-0.215, elY), P(-0.225, wrY + 0.03), 0.036, 0.03, coat ? T.top : T.skin),
    cone(B.armR, P(0.19, shY), P(0.215, elY), 0.045, 0.038, T.top), cone(B.foreR, P(0.215, elY), P(0.225, wrY + 0.03), 0.036, 0.03, coat ? T.top : T.skin),
    ell(B.foreL, P(-0.226, wrY - 0.02), [0.032, 0.05, 0.022], T.skin), ell(B.foreR, P(0.226, wrY - 0.02), [0.032, 0.05, 0.022], T.skin),
  ];
  // clothes over the body: a coat's skirts to the knee, a dress to the ankle, a skirt to the knee (light weights: they
  // follow the pelvis, the legs swing inside)
  if (coat) parts.push(cone(B.chest, P(0, 1.3), P(0, 1.02), 0.175 * w, 0.17 * w, T.top), cone(B.pelvis, P(0, 1.0), P(0, 0.56), 0.17 * w, 0.215 * w, T.top, 0.6));
  if (dress) parts.push(cone(B.pelvis, P(0, 1.02), P(0, 0.12), 0.15 * w, 0.29 * w, T.bottom, 0.7));
  if (skirt) parts.push(cone(B.pelvis, P(0, 1.02), P(0, 0.52), 0.15 * w, 0.23 * w, T.bottom, 0.7));
  if (hat) parts.push(cone(B.head, P(0, 1.7), P(0, 1.84), 0.082, 0.078, T.hat), ell(B.head, P(0, 1.71), [0.15, 0.012, 0.15], T.hat));
  const legs = [
    { name: 'L', hip: P(-hx, hipY), lengths: [(hipY - kneeY) * s, (kneeY - ankleY) * s], bend: 1, side: -1 },
    { name: 'R', hip: P(hx, hipY), lengths: [(hipY - kneeY) * s, (kneeY - ankleY) * s], bend: 1, side: 1 },
  ];
  return { bones, parts, legs, height, hipY: hipY * s, ankleY: ankleY * s, clothing, stride: dress ? 0.82 : 1 };
}

// rotation taking unit a to unit b (3x3, row-major)
function rotBetween(a, b) {
  const v = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], c = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  if (c < -0.9999) return [-1, 0, 0, 0, 1, 0, 0, 0, -1];
  const k = 1 / (1 + c);
  return [v[0] * v[0] * k + c, v[0] * v[1] * k - v[2], v[0] * v[2] * k + v[1], v[1] * v[0] * k + v[2], v[1] * v[1] * k + c, v[1] * v[2] * k - v[0], v[2] * v[0] * k - v[1], v[2] * v[1] * k + v[0], v[2] * v[2] * k + c];
}
const mulM = (A, Bm) => { const o = new Array(9).fill(0); for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) o[r * 3 + c] += A[r * 3 + k] * Bm[k * 3 + c]; return o; };
const apply = (M, v) => [M[0] * v[0] + M[1] * v[1] + M[2] * v[2], M[3] * v[0] + M[4] * v[1] + M[5] * v[2], M[6] * v[0] + M[7] * v[1] + M[8] * v[2]];
const rotY = a => [Math.cos(a), 0, Math.sin(a), 0, 1, 0, -Math.sin(a), 0, Math.cos(a)];
const rotZ = a => [Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a), 0, 0, 0, 1];
const rotX = a => [1, 0, 0, 0, Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a)];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const norm = a => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

export function bakeWalk(figure, { cell = 0.025, frames = 24, speed = 1.35, blend = 0.022, skinBlend = 0.03 } = {}) {
  const body = buildBody({ parts: figure.parts, cell, blend, skinBlend });
  const strideOf = v => (0.5 + 0.38 * v) * (figure.height / 1.72) * figure.stride;
  // (the gait's feet are the ankles: planted at the ankle's height over flat ground; the hips a centimetre under full reach)
  const gait = createGait({ gait: { duty: 0.58, offsets: { L: 0, R: 0.5 }, bobs: 2, bob: 0, pitch: 0 }, legs: figure.legs, ground: () => figure.ankleY, height: figure.hipY - figure.ankleY, lift: 0.07 * figure.height / 1.72, stride: strideOf });
  const legLen = figure.legs[0].lengths[0] + figure.legs[0].lengths[1];
  const cycle = strideOf(speed), n = body.count, NB = figure.bones.length;
  const positions = new Float32Array((frames + 1) * n * 4), normals = new Float32Array((frames + 1) * n * 4);
  const restDir = figure.bones.map(b => norm(sub(b.tail, b.head)));
  // walk on to settle, then one cycle frame by frame (each step one frame's share of a stride)
  const dt = cycle / frames / speed; let z = 0;
  for (let k = 0; k < frames * 3; k++) { z += speed * dt; gait.step(dt, { position: [0, 0, z], yaw: 0, speed }); }
  for (let f = 0; f <= frames; f++) {
    let pose;
    if (f < frames) { z += speed * dt; const r = gait.step(dt, { position: [0, 0, z], yaw: 0, speed }); pose = r; }
    // the bones' posed transforms: rotation R and the posed head, in the walker's own frame (z relative to its position)
    const M = new Array(NB), H = new Array(NB);
    const local = p => [p[0], p[1], p[2] - z];
    const standing = f === frames;
    const cyc = standing ? 0 : gait.cycle, sway = standing ? 0 : Math.sin(cyc * Math.PI * 2) * 0.05, twist = standing ? 0 : Math.sin(cyc * Math.PI * 2) * 0.09;
    // the pelvis as high as the standing legs let it be (they reach their planted feet, nearly straight at mid-stance): it
    // dips at double support and rises over the standing foot, as people's hips do
    let hipY = figure.hipY;
    if (!standing) for (const l of pose.legs) { if (!l.stance) continue; const dx = l.foot[0] - l.hip[0], dz = l.foot[2] - z; hipY = Math.min(hipY, figure.ankleY + Math.sqrt(Math.max(0, (legLen * 0.995) ** 2 - dx * dx - dz * dz))); }
    const lift = hipY - figure.hipY;
    const pelvisR = rotZ(sway), pelvisH = add(figure.bones[0].head, [0, lift, 0]);
    M[0] = pelvisR; H[0] = pelvisH;
    // the chest turns against the hips; the head stays level
    const chestR = mulM(rotY(-twist), rotZ(-sway * 0.6)); M[1] = chestR; H[1] = add(pelvisH, apply(pelvisR, sub(figure.bones[1].head, figure.bones[0].head)));
    M[2] = rotY(-twist * 0.3); H[2] = add(H[1], apply(chestR, sub(figure.bones[2].head, figure.bones[1].head)));
    const legJ = standing ? figure.legs.map(l => [add(l.hip, [0, 0, 0]), [l.hip[0], figure.hipY - l.lengths[0], 0], [l.hip[0], figure.ankleY, 0]])
      : pose.legs.map(l => { const hip = add(apply(pelvisR, sub([l.hip[0], figure.hipY, 0], figure.bones[0].head)), pelvisH), foot = local(l.foot), r = solveTwoBone(hip, foot, l.lengths[0], l.lengths[1], [0, 0, 1]); return [hip, r.knee, r.end]; });
    // (the gait's hip is at the ankles' height plus its own: in the figure's frame that is the pelvis's)
    const thighAng = [];
    [[B.thighL, B.shinL, B.footL, 0], [B.thighR, B.shinR, B.footR, 1]].forEach(([bt, bs, bf, i]) => {
      const [hip, knee, ankle] = legJ[i];
      M[bt] = rotBetween(restDir[bt], norm(sub(knee, hip))); H[bt] = hip;
      M[bs] = rotBetween(restDir[bs], norm(sub(ankle, knee))); H[bs] = knee;
      // the foot flat (pitched up a little as it leaves the ground and down as it lands)
      const sw = standing ? 0 : pose.legs[i].swing, pitch = sw > 0 ? Math.sin(sw * Math.PI * 2) * 0.3 : 0;
      M[bf] = rotX(pitch); H[bf] = ankle;
      thighAng.push(Math.atan2(knee[2] - hip[2], hip[1] - knee[1]));
    });
    // arms against the legs: an arm swings forward as the other leg does; the elbow bends more going forward
    [[B.armL, B.foreL, 1], [B.armR, B.foreR, 0]].forEach(([ba, bfo, other]) => {
      const a = standing ? 0.04 : thighAng[other] * 0.9, sh = add(H[1], apply(chestR, sub(figure.bones[ba].head, figure.bones[1].head)));
      const Ra = mulM(chestR, rotX(-a)); M[ba] = Ra; H[ba] = sh;
      const el = add(sh, apply(Ra, sub(figure.bones[ba].tail, figure.bones[ba].head)));
      M[bfo] = mulM(Ra, rotX(-(0.18 + Math.max(0, a) * 0.6))); H[bfo] = el;
    });
    // skin every vertex
    for (let v = 0; v < n; v++) {
      const p = [body.positions[v * 3], body.positions[v * 3 + 1], body.positions[v * 3 + 2]], nn = [body.normals[v * 3], body.normals[v * 3 + 1], body.normals[v * 3 + 2]];
      let px = 0, py = 0, pz = 0, nx = 0, ny = 0, nz = 0;
      for (let k = 0; k < 4; k++) {
        const wgt = body.skinWeight[v * 4 + k]; if (wgt <= 0) continue;
        const bi = body.skinIndex[v * 4 + k], q = add(H[bi], apply(M[bi], sub(p, figure.bones[bi].head))), r = apply(M[bi], nn);
        px += q[0] * wgt; py += q[1] * wgt; pz += q[2] * wgt; nx += r[0] * wgt; ny += r[1] * wgt; nz += r[2] * wgt;
      }
      const o = (f * n + v) * 4, nl = Math.hypot(nx, ny, nz) || 1;
      positions[o] = px; positions[o + 1] = py; positions[o + 2] = pz; normals[o] = nx / nl; normals[o + 1] = ny / nl; normals[o + 2] = nz / nl;
    }
  }
  return { count: n, indices: body.indices, tag: body.tag, skinIndex: body.skinIndex, skinWeight: body.skinWeight, frames, positions, normals, cycle, speed, height: figure.height, clothing: figure.clothing };
}
