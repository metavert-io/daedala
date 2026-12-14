// A dog: its skeleton, its body (shapes hung on the bones, for daedala/solvers/body's buildBody), its coat's colours,
// and its postures as joint positions (standing, sitting, lying like a sphinx; trotting by distance) that a rig
// (daedala/character/rig) is posed from: every bone aimed from its joint to the next, the head turned to look at a
// point, the ears, the jaw and tongue (panting), the tail (wagging) and the breath on top. Plain JavaScript,
// browser-safe; every pose a function of its inputs (time is one of them), so a page can play any moment.
//
// DOG_JOINTS: the standing dog's joints (metres; facing +Z, the ground y = 0, its left +X), a medium mixed breed of about
//   0.55 m at the withers
// dogSkeleton(joints = DOG_JOINTS) -> { bones: [{ name, parent, head, tail, normal }] } for createRig
// dogParts(skeleton) -> parts for buildBody (tagged: 0 coat, 1 nose, 2 eye, 3 pad, 4 tongue)
// dogCoat(p, n, tag) -> [r, g, b] (linear): tan with a black saddle and muzzle, a white blaze on the chest, darker ears
// dogJoints({ posture: { stand, sit, lie } (weights), trot: { phase, stride } | null, look: [x, y, z] (in the dog's
//   frame) | null, pant, wag: { amp, freq }, ears, t, shift }) -> joints in the dog's frame
// poseFromJoints(rig, joints) -> a pose for the rig
import { add, sub, scale, dot, cross, normalize, length, lerp, clamp, qmul, qconj, qnorm, qbasis, qrot, qaxis, reject } from './math.js';
import { restPose } from './rig.js';

const J = (x, y, z) => [x, y, z];
export const DOG_JOINTS = {
  pelvis: J(0, 0.5, -0.26), spine1: J(0, 0.52, -0.12), spine2: J(0, 0.54, 0.02), chest: J(0, 0.555, 0.15), neck: J(0, 0.6, 0.24),
  head: J(0, 0.72, 0.34), muzzle: J(0, 0.665, 0.53), jaw: J(0, 0.675, 0.375), chin: J(0, 0.635, 0.5),
  tongue: J(0, 0.652, 0.4), tongue1: J(0, 0.647, 0.47), tongueTip: J(0, 0.638, 0.515),
  earL: J(0.045, 0.765, 0.355), earL1: J(0.07, 0.83, 0.35), earLTip: J(0.082, 0.862, 0.375),
  earR: J(-0.045, 0.765, 0.355), earR1: J(-0.07, 0.83, 0.35), earRTip: J(-0.082, 0.862, 0.375),
  tail: J(0, 0.52, -0.33), tail1: J(0, 0.47, -0.41), tail2: J(0, 0.41, -0.46), tail3: J(0, 0.35, -0.48), tail4: J(0, 0.29, -0.48), tailTip: J(0, 0.23, -0.47),
  scapL: J(0.07, 0.53, 0.17), elbowL: J(0.085, 0.32, 0.11), wristL: J(0.085, 0.13, 0.12), pawL: J(0.085, 0.035, 0.14), toeL: J(0.085, 0.012, 0.19),
  scapR: J(-0.07, 0.53, 0.17), elbowR: J(-0.085, 0.32, 0.11), wristR: J(-0.085, 0.13, 0.12), pawR: J(-0.085, 0.035, 0.14), toeR: J(-0.085, 0.012, 0.19),
  hipL: J(0.075, 0.48, -0.26), stifleL: J(0.09, 0.31, -0.17), hockL: J(0.09, 0.15, -0.33), hpawL: J(0.09, 0.035, -0.31), htoeL: J(0.09, 0.012, -0.26),
  hipR: J(-0.075, 0.48, -0.26), stifleR: J(-0.09, 0.31, -0.17), hockR: J(-0.09, 0.15, -0.33), hpawR: J(-0.09, 0.035, -0.31), htoeR: J(-0.09, 0.012, -0.26),
  eyeL: J(0.034, 0.738, 0.455), eyeR: J(-0.034, 0.738, 0.455),
};
// bones: [name, parent, from joint, to joint]
const BONES = [
  ['root', null, 'pelvis', 'spine1'], ['spine1', 'root', 'spine1', 'spine2'], ['spine2', 'spine1', 'spine2', 'chest'], ['chest', 'spine2', 'chest', 'neck'],
  ['neck', 'chest', 'neck', 'head'], ['head', 'neck', 'head', 'muzzle'], ['jaw', 'head', 'jaw', 'chin'],
  ['tongue', 'jaw', 'tongue', 'tongue1'], ['tongue1', 'tongue', 'tongue1', 'tongueTip'],
  ['earL', 'head', 'earL', 'earL1'], ['earL1', 'earL', 'earL1', 'earLTip'], ['earR', 'head', 'earR', 'earR1'], ['earR1', 'earR', 'earR1', 'earRTip'],
  ['eyeL', 'head', 'eyeL', null], ['eyeR', 'head', 'eyeR', null],
  ['tail', 'root', 'tail', 'tail1'], ['tail1', 'tail', 'tail1', 'tail2'], ['tail2', 'tail1', 'tail2', 'tail3'], ['tail3', 'tail2', 'tail3', 'tail4'], ['tail4', 'tail3', 'tail4', 'tailTip'],
  ...['L', 'R'].flatMap(s => [
    [`scap${s}`, 'chest', `scap${s}`, `elbow${s}`], [`fore${s}`, `scap${s}`, `elbow${s}`, `wrist${s}`], [`pastern${s}`, `fore${s}`, `wrist${s}`, `paw${s}`], [`paw${s}`, `pastern${s}`, `paw${s}`, `toe${s}`],
    [`thigh${s}`, 'root', `hip${s}`, `stifle${s}`], [`shin${s}`, `thigh${s}`, `stifle${s}`, `hock${s}`], [`meta${s}`, `shin${s}`, `hock${s}`, `hpaw${s}`], [`hpaw${s}`, `meta${s}`, `hpaw${s}`, `htoe${s}`],
  ]),
];
export const DOG_BONES = BONES.map(b => b[0]);

export function dogSkeleton(joints = DOG_JOINTS) {
  const idx = new Map(BONES.map((b, i) => [b[0], i]));
  return {
    bones: BONES.map(([name, parent, a, b]) => {
      const head = joints[a].slice(), tail = b ? joints[b].slice() : add(head, [0, 0, 0.02]);
      return { name, parent: parent ? idx.get(parent) : -1, head, tail, normal: [1, 0, 0] };
    }),
  };
}

// the body as shapes on the bones; tags: 0 coat, 1 nose, 2 eye, 3 pad, 4 tongue
export function dogParts(skel) {
  const b = n => skel.bones.findIndex(x => x.name === n), P = DOG_JOINTS;
  const cone = (bone, a, c, r0, r1, tag = 0) => ({ bone: b(bone), kind: 'cone', a, b: c, r0, r1, tag });
  const ell = (bone, c, radii, tag = 0, axes) => ({ bone: b(bone), kind: 'ellipsoid', c, radii, tag, ...(axes ? { axes } : {}) });
  const parts = [
    // the trunk: a deep chest, a tucked loin, the haunches
    ell('chest', J(0, 0.47, 0.1), [0.125, 0.155, 0.18]), ell('spine2', J(0, 0.49, -0.04), [0.108, 0.12, 0.13]),
    ell('spine1', J(0, 0.485, -0.15), [0.095, 0.092, 0.12]), ell('root', J(0, 0.465, -0.26), [0.106, 0.105, 0.105]),
    ell('chest', J(0, 0.52, 0.2), [0.095, 0.1, 0.08]),
    // the neck and the head: skull, stop, muzzle, nose, jaw, cheeks
    cone('neck', J(0, 0.56, 0.2), J(0, 0.69, 0.33), 0.092, 0.07),
    ell('head', J(0, 0.74, 0.37), [0.074, 0.068, 0.08]), ell('head', J(0, 0.712, 0.39), [0.066, 0.056, 0.058]),
    cone('head', J(0, 0.714, 0.43), J(0, 0.682, 0.52), 0.044, 0.029),
    ell('head', J(0, 0.686, 0.538), [0.022, 0.017, 0.014], 1),
    cone('jaw', J(0, 0.675, 0.4), J(0, 0.65, 0.5), 0.034, 0.02),
    ell('head', J(0.036, 0.7, 0.425), [0.028, 0.03, 0.04]), ell('head', J(-0.036, 0.7, 0.425), [0.028, 0.03, 0.04]),
    ell('eyeL', P.eyeL, [0.0115, 0.0115, 0.0115], 2), ell('eyeR', P.eyeR, [0.0115, 0.0115, 0.0115], 2),
    // the ears: soft, half-pricked, folding at the tip
    ...['L', 'R'].flatMap(s => {
      const a = P[`ear${s}`], m = P[`ear${s}1`], t = P[`ear${s}Tip`], sg = s === 'L' ? 1 : -1;
      const ax = (p, q) => { const y = normalize(sub(q, p)); const x = normalize(reject([sg, 0.35, 0], y)); return [x, y, cross(x, y)]; };
      return [ell(`ear${s}`, lerp(a, m, 0.5), [0.009, 0.05, 0.036], 0, ax(a, m)), ell(`ear${s}1`, lerp(m, t, 0.5), [0.007, 0.026, 0.024], 0, ax(m, t))];
    }),
    // the tail, tapering
    cone('tail', P.tail, P.tail1, 0.03, 0.025), cone('tail1', P.tail1, P.tail2, 0.022, 0.018), cone('tail2', P.tail2, P.tail3, 0.018, 0.014),
    cone('tail3', P.tail3, P.tail4, 0.014, 0.011), cone('tail4', P.tail4, P.tailTip, 0.011, 0.006),
    // the legs
    ...['L', 'R'].flatMap(s => [
      cone(`scap${s}`, add(P[`scap${s}`], [0, 0.02, 0]), P[`elbow${s}`], 0.058, 0.04), cone(`fore${s}`, P[`elbow${s}`], P[`wrist${s}`], 0.031, 0.021),
      cone(`pastern${s}`, P[`wrist${s}`], P[`paw${s}`], 0.021, 0.019), ell(`paw${s}`, add(P[`paw${s}`], [0, -0.008, 0.028]), [0.023, 0.016, 0.034]),
      ell(`paw${s}`, add(P[`paw${s}`], [0, -0.02, 0.03]), [0.02, 0.006, 0.026], 3),
      ell(`thigh${s}`, lerp(P[`hip${s}`], P[`stifle${s}`], 0.45), [0.06, 0.115, 0.085]), cone(`shin${s}`, P[`stifle${s}`], P[`hock${s}`], 0.042, 0.023),
      cone(`meta${s}`, P[`hock${s}`], P[`hpaw${s}`], 0.019, 0.017), ell(`hpaw${s}`, add(P[`hpaw${s}`], [0, -0.008, 0.026]), [0.022, 0.016, 0.032]),
      ell(`hpaw${s}`, add(P[`hpaw${s}`], [0, -0.02, 0.028]), [0.019, 0.006, 0.024], 3),
    ]),
  ];
  return parts.filter(p => p.bone >= 0);
}
// the tongue, a part of its own (it moves in and out of the mouth)
export function dogTongueParts(skel) {
  const b = n => skel.bones.findIndex(x => x.name === n), P = DOG_JOINTS;
  return [{ bone: b('tongue'), kind: 'ellipsoid', c: lerp(P.tongue, P.tongue1, 0.5), radii: [0.021, 0.006, 0.042], tag: 4 }, { bone: b('tongue1'), kind: 'ellipsoid', c: lerp(P.tongue1, P.tongueTip, 0.5), radii: [0.02, 0.005, 0.03], tag: 4 }];
}

// the coat's colour at a point of the standing dog: tan, a black saddle over the back and down the tail's top, a dark
// muzzle and ear tips, a white blaze down the chest and white toes
export function dogCoat(p, n, tag) {
  if (tag === 1) return [0.02, 0.018, 0.018];
  if (tag === 2) return [0.06, 0.035, 0.02];
  if (tag === 3) return [0.05, 0.04, 0.04];
  if (tag === 4) return [0.55, 0.16, 0.17];
  const [x, y, z] = p, tan = [0.46, 0.24, 0.085], dark = [0.022, 0.018, 0.016], cream = [0.62, 0.52, 0.4];
  const sm = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  let c = tan;
  // the saddle: the back's top from the withers to the tail, fading down the flanks
  const back = sm(-0.15, -0.07, y - 0.5 - 0.05 * Math.cos(Math.max(-1.5, Math.min(1.5, (z + 0.06) * 6)))) * sm(0.26, 0.12, z) * sm(-0.45, -0.32, z) * sm(-0.55, 0.0, n[1]);
  const tailTop = z < -0.32 ? sm(-0.2, 0.4, n[1] - 0.2 * n[2]) : 0;
  c = lerp(c, dark, Math.max(back * 0.92, tailTop * 0.85));
  // the muzzle and the ears' tips
  if (z > 0.46) c = lerp(c, dark, sm(0.46, 0.52, z) * 0.85);
  if (y > 0.8) c = lerp(c, dark, sm(0.8, 0.85, y) * 0.7);
  // the chest's blaze and the toes
  const blaze = sm(0.05, 0.0, Math.abs(x)) * sm(0.2, 0.3, z) * sm(0.6, 0.42, y) * sm(0.25, 0.32, y) * Math.max(0, n[2]);
  c = lerp(c, cream, blaze);
  if (y < 0.05) c = lerp(c, cream, sm(0.05, 0.02, y) * 0.8);
  return c;
}

const POSTURES = {
  // sitting up: haunches on the ground, the front legs straight, the chest high
  sit: {
    pelvis: J(0, 0.16, -0.21), spine1: J(0, 0.25, -0.14), spine2: J(0, 0.34, -0.07), chest: J(0, 0.43, 0.02), neck: J(0, 0.53, 0.09),
    scapL: J(0.068, 0.43, 0.07), elbowL: J(0.082, 0.25, 0.07), wristL: J(0.082, 0.1, 0.09), pawL: J(0.082, 0.033, 0.11), toeL: J(0.082, 0.012, 0.16),
    scapR: J(-0.068, 0.43, 0.07), elbowR: J(-0.082, 0.25, 0.07), wristR: J(-0.082, 0.1, 0.09), pawR: J(-0.082, 0.033, 0.11), toeR: J(-0.082, 0.012, 0.16),
    hipL: J(0.078, 0.17, -0.2), stifleL: J(0.115, 0.13, -0.05), hockL: J(0.1, 0.045, -0.27), hpawL: J(0.095, 0.033, -0.12), htoeL: J(0.095, 0.012, -0.07),
    hipR: J(-0.078, 0.17, -0.2), stifleR: J(-0.115, 0.13, -0.05), hockR: J(-0.1, 0.045, -0.27), hpawR: J(-0.095, 0.033, -0.12), htoeR: J(-0.095, 0.012, -0.07),
    tail: J(0, 0.13, -0.27), tailDir: [0, -0.15, -1],
  },
  // lying like a sphinx: the elbows down, the forelegs out in front, the hind legs folded under
  lie: {
    pelvis: J(0, 0.15, -0.25), spine1: J(0, 0.18, -0.11), spine2: J(0, 0.2, 0.02), chest: J(0, 0.21, 0.14), neck: J(0, 0.26, 0.24),
    scapL: J(0.07, 0.2, 0.15), elbowL: J(0.085, 0.045, 0.12), wristL: J(0.085, 0.032, 0.29), pawL: J(0.085, 0.03, 0.34), toeL: J(0.085, 0.012, 0.39),
    scapR: J(-0.07, 0.2, 0.15), elbowR: J(-0.085, 0.045, 0.12), wristR: J(-0.085, 0.032, 0.29), pawR: J(-0.085, 0.03, 0.34), toeR: J(-0.085, 0.012, 0.39),
    hipL: J(0.08, 0.15, -0.25), stifleL: J(0.14, 0.06, -0.12), hockL: J(0.1, 0.04, -0.35), hpawL: J(0.13, 0.03, -0.2), htoeL: J(0.14, 0.012, -0.15),
    hipR: J(-0.08, 0.15, -0.25), stifleR: J(-0.14, 0.06, -0.12), hockR: J(-0.1, 0.04, -0.35), hpawR: J(-0.13, 0.03, -0.2), htoeR: J(-0.14, 0.012, -0.15),
    tail: J(0, 0.14, -0.32), tailDir: [0.5, -0.3, -1],
  },
};
const hashN = (i, s) => { const x = Math.sin(i * 12.9898 + s * 78.233) * 43758.5453; return x - Math.floor(x); };
const noise = (t, s) => { const i = Math.floor(t), f = t - i, u = f * f * (3 - 2 * f); return (hashN(i, s) * (1 - u) + hashN(i + 1, s) * u) * 2 - 1; };

export function dogJoints({ posture = { stand: 0, sit: 1, lie: 0 }, trot = null, look = null, pant = 0.6, wag = { amp: 0.4, freq: 2.2 }, ears = 0.7, t = 0, shift = 0 } = {}) {
  const S = DOG_JOINTS, out = {};
  const w = { stand: posture.stand ?? 0, sit: posture.sit ?? 0, lie: posture.lie ?? 0 }, tot = w.stand + w.sit + w.lie || 1;
  // the posture's body and legs
  for (const k of Object.keys(S)) {
    let p = scale(S[k], w.stand / tot);
    for (const ps of ['sit', 'lie']) if (w[ps] > 0) p = add(p, scale(POSTURES[ps][k] ?? S[k], w[ps] / tot));
    out[k] = p;
  }
  // a trot: diagonal pairs (left fore with right hind), each paw swinging forward and lifting by the cycle's phase
  if (trot) {
    const legs = [['L', 'paw', 0], ['R', 'paw', 0.5], ['L', 'hpaw', 0.5], ['R', 'hpaw', 0]];
    for (const [s, paw, off] of legs) {
      const ph = (trot.phase + off) % 1, swing = ph < 0.45, u = swing ? ph / 0.45 : (ph - 0.45) / 0.55;
      const dz = swing ? (-0.5 + u) * trot.stride : (0.5 - u) * trot.stride, lift = swing ? Math.sin(Math.PI * u) * 0.06 : 0;
      const chain = paw === 'paw' ? ['wrist', 'paw', 'toe'] : ['hock', 'hpaw', 'htoe'];
      for (const c of chain) out[`${c}${s}`] = add(out[`${c}${s}`], [0, lift * (c === 'wrist' || c === 'hock' ? 1.2 : 1), dz]);
      // the joints above follow half way (the knee and the elbow)
      const mid = paw === 'paw' ? `elbow${s}` : `stifle${s}`;
      out[mid] = add(out[mid], [0, lift * 0.5, dz * 0.4]);
    }
    const bob = Math.sin(trot.phase * 4 * Math.PI) * 0.012;
    for (const k of ['pelvis', 'spine1', 'spine2', 'chest', 'neck', 'head', 'muzzle', 'jaw', 'chin', 'tongue', 'tongue1', 'tongueTip', 'earL', 'earL1', 'earLTip', 'earR', 'earR1', 'earRTip', 'eyeL', 'eyeR', 'tail', 'tail1', 'tail2', 'tail3', 'tail4', 'tailTip', 'scapL', 'scapR', 'hipL', 'hipR']) out[k] = add(out[k], [0, bob, 0]);
  }
  // breathing (fast when panting) and the weight shifting a little from side to side
  const br = Math.sin(t * Math.PI * 2 * (1.2 + pant * 2.2)) * (0.004 + pant * 0.004);
  const sway = (noise(t * 0.25, 3) * 0.012 + shift);
  for (const k of ['chest', 'spine2', 'neck']) out[k] = add(out[k], [sway * (k === 'neck' ? 0.6 : 1), br, 0]);
  // the head: from the neck, its own points (skull, muzzle, jaw, ears, eyes, tongue) carried by the neck's place and
  // turned to look, each within a dog's reach (yaw 75 degrees, pitch 45)
  const headKeys = ['head', 'muzzle', 'jaw', 'chin', 'tongue', 'tongue1', 'tongueTip', 'earL', 'earL1', 'earLTip', 'earR', 'earR1', 'earRTip', 'eyeL', 'eyeR'];
  // (the head's points as the posture carries them: offset from the standing head by how far the neck moved)
  const dn = sub(out.neck, S.neck);
  for (const k of headKeys) out[k] = add(S[k], dn);
  let yaw = 0, pitch = 0;
  if (look) {
    const v = sub(look, out.head);
    yaw = clamp(Math.atan2(v[0], v[2]), -1.3, 1.3);
    pitch = clamp(Math.atan2(v[1], Math.hypot(v[0], v[2])), -0.8, 0.7);
  }
  // (and a little restless movement of the head of an eager dog)
  yaw += noise(t * 0.6, 7) * 0.08; pitch += noise(t * 0.5, 9) * 0.05;
  const turnHead = q => k => { out[k] = add(out.neck, qrot(q, sub(out[k], out.neck))); };
  const qh = qmul(qaxis([0, 1, 0], yaw), qaxis([1, 0, 0], -pitch * 0.9 + 0.05));
  headKeys.forEach(turnHead(qh));
  // the jaw open (panting, or taking the treat), the tongue out over the lower teeth
  const pantCycle = 0.5 + 0.5 * Math.sin(t * Math.PI * 2 * (2.6 + pant));
  const open = pant * (0.28 + 0.08 * pantCycle);
  const hingeAxis = qrot(qh, [1, 0, 0]);
  const qj = qaxis(hingeAxis, open);
  for (const k of ['chin', 'tongue', 'tongue1', 'tongueTip']) out[k] = add(out.jaw, qrot(qj, sub(out[k], out.jaw)));
  const tongueOut = pant * (0.6 + 0.4 * pantCycle);
  const fwdH = normalize(sub(out.muzzle, out.head));
  out.tongue1 = add(out.tongue1, add(scale(fwdH, 0.02 * tongueOut), qrot(qh, [0, -0.01 * tongueOut, 0])));
  out.tongueTip = add(out.tongueTip, add(scale(fwdH, 0.038 * tongueOut), qrot(qh, [0, -0.04 * tongueOut, 0])));
  // the ears: pricked forward when interested, back and soft when content; a flick now and then
  const flick = Math.max(0, noise(t * 0.9, 11) - 0.7) * 2.5;
  for (const s of ['L', 'R']) {
    const sg = s === 'L' ? 1 : -1, base = out[`ear${s}`];
    const qe = qmul(qh, qmul(qaxis([0, 0, 1], sg * (0.25 - ears * 0.25 + flick * 0.3 * (s === 'L' ? 1 : 0))), qaxis([1, 0, 0], (1 - ears) * 0.5)));
    for (const k of [`ear${s}1`, `ear${s}Tip`]) out[k] = add(base, qrot(qe, sub(qrot([-qh[0], -qh[1], -qh[2], qh[3]], sub(out[k], base)), [0, 0, 0])));
  }
  // the tail: from its root, curving down, swinging side to side
  const tb = out.tail, dir0 = normalize(posture.sit > 0.5 ? POSTURES.sit.tailDir : posture.lie > 0.5 ? POSTURES.lie.tailDir : [0, -0.6, -0.8]);
  const wagA = wag.amp * Math.sin(t * Math.PI * 2 * wag.freq);
  let p = tb, d = dir0;
  const segs = ['tail1', 'tail2', 'tail3', 'tail4', 'tailTip'], L = [0.093, 0.078, 0.065, 0.06, 0.06];
  segs.forEach((k, i) => {
    // each segment bends a little further down and swings more than the one before (the wave travels to the tip)
    const swing = wag.amp * Math.sin(t * Math.PI * 2 * wag.freq - i * 0.45) * (0.5 + i * 0.25);
    d = normalize(qrot(qmul(qaxis([0, 1, 0], swing * 0.55), qaxis([1, 0, 0], 0.12)), d));
    if (posture.sit > 0.5 || posture.lie > 0.5) { const yGround = 0.012 + 0.012 * i; const np = add(p, scale(d, L[i])); if (np[1] < yGround) d = normalize([d[0], 0.02, d[2]]); }
    p = add(p, scale(d, L[i])); out[k] = p;
  });
  void wagA;
  return out;
}

// pose a rig made from dogSkeleton(): every bone aimed from its joint to the next, its X kept across the body
export function poseFromJoints(rig, joints) {
  const pose = restPose(rig), B = rig.bones, world = new Array(B.length);
  const ends = new Map(BONES.map(b => [b[0], [b[2], b[3]]]));
  pose.root.pos = joints.pelvis.slice();
  for (let i = 0; i < B.length; i++) {
    const b = B[i], [a, c] = ends.get(b.name);
    const pr = b.parent < 0 ? [0, 0, 0, 1] : world[b.parent];
    let R;
    if (c) {
      const y = normalize(sub(joints[c], joints[a]));
      // across: the parent's X (or the body's), made perpendicular
      let x = reject(qrot(pr, [1, 0, 0]), y); if (length(x) < 1e-6) x = reject([1, 0, 0], y); x = normalize(x);
      R = qbasis(x, y, cross(x, y));
    } else R = qmul(pr, b.restLocalRot);
    world[i] = R;
    pose.d[i] = b.parent < 0 ? qnorm(qmul(qconj(qmul(pose.root.rot, b.restRot)), R)) : qnorm(qmul(qconj(qmul(pr, b.restLocalRot)), R));
  }
  return pose;
}
