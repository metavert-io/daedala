// A rig for people and animals: bones with rest frames, a pose as each bone's turn away from its rest, forward
// kinematics, skinning matrices and anatomical joint limits. Plain JavaScript, browser-safe.
//
// createRig({ bones: [{ name, parent, head, tail, normal }] }, { roles, limits }) -> rig
//   Each bone's rest frame has +Y along the bone (head to tail) and +X on its rotation plane's normal (a hinge's axis),
//   +Z = X x Y. A pose is { root: { pos, rot }, d: [quaternion per bone] }: the root bone's head is placed at root.pos and
//   turned by root.rot (a figure built facing +Z, standing on y = 0, is turned to face wherever root.rot says); every
//   bone is turned by its d (in its own rest frame) away from its rest. d = identity everywhere is the rest pose.
//   `roles` names the bones a humanoid's solvers need (pelvis, spine, neck, head, jaw, eyes, lids, and per side the
//   clavicle, upper arm, forearm, hand and fingers, thigh, shin, foot and toes): ROLES_MAKEHUMAN fits MakeHuman's default
//   skeleton. Limits come per role from LIMITS (degrees: flexion about X, abduction about Z, twist about Y), turned so
//   that positive flexion is the anatomical one for that joint (measured on the rest pose: a knee's flexion takes the
//   foot back, an elbow's takes the wrist toward the shoulder, a finger's curls it toward the palm).
// restPose(rig), fk(rig, pose) -> { pos: [[x,y,z]], rot: [quat] } world per bone, localQuats(rig, pose) -> the bones'
// quaternions in their parents' frames (what a three.js Bone holds), skinMatrices(rig, world, out) -> Float32Array 16 x n,
// limitJoint(rig, i, q) -> q clamped to that joint's limits, jointAngles(rig, i, q) -> { flex, abd, twist } (radians).
import { add, sub, scale, dot, cross, normalize, length, reject, qid, qmul, qconj, qnorm, qrot, qaxis, qbasis, swingTwist, clamp, mat4, qlog, qexp } from './math.js';

// MakeHuman's default skeleton (163 bones), by role
export const ROLES_MAKEHUMAN = {
  pelvis: 'root', spine: ['spine05', 'spine04', 'spine03', 'spine02', 'spine01'], neck: ['neck01', 'neck02', 'neck03'], head: 'head',
  jaw: 'jaw', tongue: ['tongue00', 'tongue01', 'tongue02', 'tongue03', 'tongue04'],
  eye: { L: 'eye.L', R: 'eye.R' }, lidUpper: { L: 'orbicularis03.L', R: 'orbicularis03.R' }, lidLower: { L: 'orbicularis04.L', R: 'orbicularis04.R' },
  lips: { upper: 'oris01', lower: 'oris02', cornerL: 'oris04.L', cornerR: 'oris04.R' },
  side: s => ({
    clavicle: `clavicle.${s}`, shoulder: `shoulder01.${s}`, upperarm: `upperarm01.${s}`, upperarmTwist: `upperarm02.${s}`,
    forearm: `lowerarm01.${s}`, forearmTwist: `lowerarm02.${s}`, hand: `wrist.${s}`,
    fingers: {
      thumb: [`finger1-1.${s}`, `finger1-2.${s}`, `finger1-3.${s}`],
      index: [`finger2-1.${s}`, `finger2-2.${s}`, `finger2-3.${s}`], middle: [`finger3-1.${s}`, `finger3-2.${s}`, `finger3-3.${s}`],
      ring: [`finger4-1.${s}`, `finger4-2.${s}`, `finger4-3.${s}`], little: [`finger5-1.${s}`, `finger5-2.${s}`, `finger5-3.${s}`],
    },
    metacarpals: [`metacarpal1.${s}`, `metacarpal2.${s}`, `metacarpal3.${s}`, `metacarpal4.${s}`],
    hip: `pelvis.${s}`, thigh: `upperleg01.${s}`, thighTwist: `upperleg02.${s}`, shin: `lowerleg01.${s}`, shinTwist: `lowerleg02.${s}`, foot: `foot.${s}`,
    toes: [`toe1-1.${s}`, `toe2-1.${s}`, `toe3-1.${s}`, `toe4-1.${s}`, `toe5-1.${s}`],
  }),
};

// joint limits (degrees) by kind: [flex lo, hi], [abd lo, hi], [twist lo, hi]; flexion as anatomy has it (positive:
// spine and neck bending forward, a knee bending, an elbow bending, a finger curling, a hip lifting the knee forward)
export const LIMITS = {
  spine: { flex: [-14, 28], abd: [-12, 12], twist: [-13, 13] },
  neck: { flex: [-22, 26], abd: [-14, 14], twist: [-28, 28] },
  head: { flex: [-30, 28], abd: [-18, 18], twist: [-30, 30] },
  jaw: { flex: [-2, 28], abd: [-4, 4], twist: [-3, 3] },
  eye: { flex: [-28, 28], abd: [-38, 38], twist: [0, 0] },
  lid: { flex: [-30, 30], abd: [0, 0], twist: [0, 0] },
  clavicle: { flex: [-15, 20], abd: [-10, 32], twist: [-8, 8] },
  shoulderblade: { flex: [-10, 15], abd: [-10, 20], twist: [-5, 5] },
  // the shoulder: a cone round its rest direction (the arm down and out), with the twist of the humerus
  shoulder: { cone: 150, twist: [-110, 110] },   // (twist measured about the bone after its swing from rest: wide, as swings past 90 degrees fold into it)
  armTwist: { flex: [0, 0], abd: [0, 0], twist: [-60, 60] },
  elbow: { flex: [0, 148], abd: [0, 0], twist: [-25, 25] },
  forearmTwist: { flex: [0, 0], abd: [0, 0], twist: [-85, 85] },
  wrist: { flex: [-70, 80], abd: [-30, 30], twist: [0, 0] },
  metacarpal: { flex: [-3, 12], abd: [-5, 5], twist: [0, 0] },
  fingerBase: { flex: [-15, 92], abd: [-18, 18], twist: [-4, 4] },
  finger: { flex: [-5, 105], abd: [0, 0], twist: [0, 0] },
  fingerTip: { flex: [-5, 85], abd: [0, 0], twist: [0, 0] },
  thumbBase: { flex: [-25, 55], abd: [-35, 40], twist: [-30, 30] },
  thumb: { flex: [-10, 70], abd: [-8, 8], twist: [-10, 10] },
  hipjoint: { flex: [-30, 150], abd: [-35, 65], twist: [-55, 55] },   // (extension to 30 degrees: the trailing leg at a sharp turn)
  legTwist: { flex: [0, 0], abd: [0, 0], twist: [-30, 30] },
  knee: { flex: [0, 155], abd: [0, 0], twist: [-15, 15] },
  ankle: { flex: [-50, 30], abd: [-25, 25], twist: [-10, 10] },
  toe: { flex: [-55, 35], abd: [0, 0], twist: [0, 0] },
  fixed: { flex: [0, 0], abd: [0, 0], twist: [0, 0] },
};
const DEG = Math.PI / 180;

export function createRig(fitted, { roles = null, limits = LIMITS, forward = [0, 0, 1], up = [0, 1, 0] } = {}) {
  const src = fitted.bones;
  // parents before their children (what fitSkeleton gives): forward kinematics and the IK's walks down the children
  // rely on it, and a bone that is its own ancestor would never end them
  src.forEach((b, i) => { if (!Number.isInteger(b.parent) || b.parent < -1 || b.parent >= i) throw new Error(`createRig: bone ${i} (${b.name}) has parent ${b.parent}: a bone's parent comes before it (-1: none)`); });
  const bones = src.map((b, i) => {
    const y = normalize(sub(b.tail, b.head));
    let x = reject(b.normal ?? [1, 0, 0], y);
    if (length(x) < 1e-6) x = reject(Math.abs(y[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1], y);
    x = normalize(x);
    const z = cross(x, y);
    return { name: b.name, parent: b.parent, head: b.head.slice(), tail: b.tail.slice(), length: length(sub(b.tail, b.head)), restRot: qbasis(x, y, z), children: [] };
  });
  bones.forEach((b, i) => { if (b.parent >= 0) bones[b.parent].children.push(i); });
  for (const b of bones) {
    if (b.parent < 0) { b.restLocalPos = [0, 0, 0]; b.restLocalRot = b.restRot; continue; }
    const p = bones[b.parent], inv = qconj(p.restRot);
    b.restLocalPos = qrot(inv, sub(b.head, p.head));
    b.restLocalRot = qnorm(qmul(inv, b.restRot));
  }
  const index = new Map(bones.map((b, i) => [b.name, i]));
  const rig = { bones, index, count: bones.length, forward, up, roles: null, joint: new Array(bones.length).fill(null), bone: n => index.get(n) ?? -1 };
  if (roles) rig.roles = resolveRoles(rig, roles);
  if (rig.roles) setupJoints(rig, limits);
  return rig;
}

function resolveRoles(rig, R) {
  const f = n => (n == null ? -1 : rig.index.get(n) ?? -1);
  const out = {
    pelvis: f(R.pelvis), spine: (R.spine ?? []).map(f), neck: (R.neck ?? []).map(f), head: f(R.head), jaw: f(R.jaw),
    tongue: (R.tongue ?? []).map(f), eye: { L: f(R.eye?.L), R: f(R.eye?.R) }, lidUpper: { L: f(R.lidUpper?.L), R: f(R.lidUpper?.R) },
    lidLower: { L: f(R.lidLower?.L), R: f(R.lidLower?.R) }, lips: Object.fromEntries(Object.entries(R.lips ?? {}).map(([k, v]) => [k, f(v)])), sides: {},
  };
  for (const s of ['L', 'R']) {
    const S = R.side ? R.side(s) : R[s];
    if (!S) continue;
    const fingers = {}; for (const [k, v] of Object.entries(S.fingers ?? {})) fingers[k] = v.map(f);
    out.sides[s] = {
      clavicle: f(S.clavicle), shoulder: f(S.shoulder), upperarm: f(S.upperarm), upperarmTwist: f(S.upperarmTwist), forearm: f(S.forearm),
      forearmTwist: f(S.forearmTwist), hand: f(S.hand), fingers, metacarpals: (S.metacarpals ?? []).map(f), hip: f(S.hip), thigh: f(S.thigh),
      thighTwist: f(S.thighTwist), shin: f(S.shin), shinTwist: f(S.shinTwist), foot: f(S.foot), toes: (S.toes ?? []).map(f),
    };
  }
  return out;
}

// each joint's kind and the sign that makes its flexion (and abduction) anatomical, measured on the rest pose
function setupJoints(rig, limits) {
  const R = rig.roles, B = rig.bones, W = fk(rig, restPose(rig));
  const tailAt = (i, w, d) => { const q = qmul(w.rot[i], d); return add(w.pos[i], qrot(q, [0, B[i].length, 0])); };
  // the sign s for which a small turn of +s about the bone's X moves its tail along `dir` (or, given a function,
  // increases it)
  const signFor = (i, measure) => {
    const e = 0.05, base = measure(tailAt(i, W, qid())), plus = measure(tailAt(i, W, qaxis([1, 0, 0], e)));
    return plus >= base ? 1 : -1;
  };
  const abdSignFor = (i, measure) => {
    const e = 0.05, base = measure(tailAt(i, W, qid())), plus = measure(tailAt(i, W, qaxis([0, 0, 1], e)));
    return plus >= base ? 1 : -1;
  };
  // hinges measure flexion from straight, not from the rest pose: the rest bend (the angle from the parent's direction
  // to the bone's, about the bone's X) is their offset
  const HINGES = new Set(['elbow', 'knee', 'finger', 'fingerTip', 'fingerBase', 'thumb']);
  const set = (i, kind, flexSign = 1, abdSign = 1) => {
    if (i < 0) return;
    let flexOffset = 0;
    if (HINGES.has(kind) && B[i].parent >= 0) {
      const pd = qrot(W.rot[B[i].parent], [0, 1, 0]), bd = qrot(W.rot[i], [0, 1, 0]), x = qrot(W.rot[i], [1, 0, 0]);
      flexOffset = Math.atan2(dot(cross(pd, bd), x), dot(pd, bd)) * flexSign;
    }
    rig.joint[i] = { kind, lim: limits[kind], flexSign, abdSign, flexOffset };
  };
  const fwd = rig.forward, upv = rig.up;
  const along = d => p => dot(p, d);
  for (const i of R.spine) set(i, 'spine', signFor(i, along(fwd)));
  for (const i of R.neck) set(i, 'neck', signFor(i, along(fwd)));
  set(R.head, 'head', R.head >= 0 ? signFor(R.head, along(fwd)) : 1);
  // the jaw opens downward
  if (R.jaw >= 0) set(R.jaw, 'jaw', signFor(R.jaw, along(scale(upv, -1))));
  for (const s of ['L', 'R']) {
    if (R.eye[s] >= 0) set(R.eye[s], 'eye', signFor(R.eye[s], along(scale(upv, -1))));
    if (R.lidUpper[s] >= 0) set(R.lidUpper[s], 'lid', signFor(R.lidUpper[s], along(scale(upv, -1))));
    if (R.lidLower[s] >= 0) set(R.lidLower[s], 'lid', signFor(R.lidLower[s], along(upv)));
  }
  for (const [s, S] of Object.entries(R.sides)) {
    const out = s === 'L' ? 1 : -1, lateral = [out, 0, 0];   // (a figure built facing +Z: its left is +X)
    set(S.clavicle, 'clavicle', signFor(S.clavicle, along(fwd)), abdSignFor(S.clavicle, along(upv)));
    set(S.shoulder, 'shoulderblade', signFor(S.shoulder, along(fwd)), abdSignFor(S.shoulder, along(upv)));
    set(S.upperarm, 'shoulder');
    set(S.upperarmTwist, 'armTwist');
    if (S.forearm >= 0) { const sh = W.pos[S.upperarm]; set(S.forearm, 'elbow', signFor(S.forearm, p => -length(sub(p, sh)))); }
    set(S.forearmTwist, 'forearmTwist');
    // the palm's normal: across the knuckles and along the hand, toward the side the thumb is on
    const hand = S.hand, idx = S.fingers.index?.[0], lit = S.fingers.little?.[0], mid = S.fingers.middle?.[0], th = S.fingers.thumb?.[2];
    let palm = scale(fwd, -1);
    if (idx >= 0 && lit >= 0 && mid >= 0) {
      palm = normalize(cross(sub(W.pos[mid], W.pos[hand]), sub(W.pos[lit], W.pos[idx])));
      if (th >= 0 && dot(sub(tailAt(th, W, qid()), W.pos[hand]), palm) < 0) palm = scale(palm, -1);
      // (the thumb sits a little in front of the palm; check against the knuckles' plane too)
    }
    rig.palm = rig.palm ?? {}; rig.palm[s] = palm;
    if (hand >= 0) set(hand, 'wrist', signFor(hand, along(palm)), abdSignFor(hand, along(lateral)));
    for (const m of S.metacarpals) set(m, 'metacarpal', signFor(m, along(palm)));
    for (const [name, chain] of Object.entries(S.fingers)) chain.forEach((i, k) => {
      if (i < 0) return;
      if (name === 'thumb') {
        // the thumb flexes across the palm toward the little finger
        const target = lit >= 0 ? W.pos[lit] : W.pos[hand];
        set(i, k === 0 ? 'thumbBase' : 'thumb', signFor(i, p => -length(sub(p, target))), abdSignFor(i, along(palm)));
      } else set(i, k === 0 ? 'fingerBase' : k === 1 ? 'finger' : 'fingerTip', signFor(i, along(palm)), abdSignFor(i, along(lateral)));
    });
    set(S.hip, 'fixed');
    set(S.thigh, 'hipjoint', signFor(S.thigh, along(fwd)), abdSignFor(S.thigh, along(lateral)));
    set(S.thighTwist, 'legTwist');
    set(S.shin, 'knee', signFor(S.shin, along(scale(fwd, -1))));
    set(S.shinTwist, 'legTwist');
    set(S.foot, 'ankle', signFor(S.foot, along(upv)), abdSignFor(S.foot, along(lateral)));
    for (const t of S.toes) set(t, 'toe', signFor(t, along(upv)));
  }
}

export function restPose(rig) { return { root: { pos: rig.bones[0].head.slice(), rot: qid() }, d: rig.bones.map(() => qid()) }; }
export function clonePose(p) { return { root: { pos: p.root.pos.slice(), rot: p.root.rot.slice() }, d: p.d.map(q => q.slice()) }; }

// world positions (each bone's head) and rotations; bones are in parents-first order
export function fk(rig, pose, out = null) {
  const n = rig.count, pos = out?.pos ?? new Array(n), rot = out?.rot ?? new Array(n);
  for (let i = 0; i < n; i++) {
    const b = rig.bones[i];
    if (b.parent < 0) { pos[i] = pose.root.pos.slice(); rot[i] = qnorm(qmul(qmul(pose.root.rot, b.restRot), pose.d[i])); continue; }
    const pr = rot[b.parent];
    pos[i] = add(pos[b.parent], qrot(pr, b.restLocalPos));
    rot[i] = qnorm(qmul(qmul(pr, b.restLocalRot), pose.d[i]));
  }
  return { pos, rot };
}
export const tailOf = (rig, world, i) => add(world.pos[i], qrot(world.rot[i], [0, rig.bones[i].length, 0]));

// the bones' quaternions in their parents' frames (the root's in the model's), as three.js bones hold them
export function localQuats(rig, pose) {
  return rig.bones.map((b, i) => (b.parent < 0 ? qnorm(qmul(qmul(pose.root.rot, b.restRot), pose.d[i])) : qnorm(qmul(b.restLocalRot, pose.d[i]))));
}

export function skinMatrices(rig, world, out = new Float32Array(rig.count * 16)) {
  for (let i = 0; i < rig.count; i++) {
    const b = rig.bones[i], q = qmul(world.rot[i], qconj(b.restRot));
    const t = sub(world.pos[i], qrot(q, b.head));
    out.set(mat4(q, t), i * 16);
  }
  return out;
}

// a joint's angles: swing as flexion (about X) and abduction (about Z), and twist about Y, with its signs
export function jointAngles(rig, i, q) {
  const J = rig.joint[i]; const { swing, twist } = swingTwist(q, [0, 1, 0]);
  const r = qlog(swing), tw = 2 * Math.atan2(twist[1], twist[3]);
  return { flex: r[0] * (J?.flexSign ?? 1) + (J?.flexOffset ?? 0), abd: r[2] * (J?.abdSign ?? 1), twist: Math.atan2(Math.sin(tw), Math.cos(tw)) };
}
export function fromAngles(rig, i, { flex = 0, abd = 0, twist = 0 }) {
  const J = rig.joint[i];
  const swing = qexp([(flex - (J?.flexOffset ?? 0)) * (J?.flexSign ?? 1), 0, abd * (J?.abdSign ?? 1)]);
  return qnorm(qmul(swing, qaxis([0, 1, 0], twist)));
}
// (`flexTo`: how far this joint may bend here, degrees, in place of its own limit: an ankle with a person's weight on it goes further than a free one)
export function limitJoint(rig, i, q, flexTo = null) {
  const J = rig.joint[i]; if (!J) return q;
  const L = flexTo == null || !J.lim.flex ? J.lim : { ...J.lim, flex: [J.lim.flex[0], flexTo] };
  if (L.cone != null) {
    const { swing, twist } = swingTwist(q, [0, 1, 0]);
    let r = qlog(swing); const a = length(r), max = L.cone * DEG;
    if (a > max) r = scale(r, max / a);
    let tw = 2 * Math.atan2(twist[1], twist[3]); tw = Math.atan2(Math.sin(tw), Math.cos(tw));
    tw = clamp(tw, L.twist[0] * DEG, L.twist[1] * DEG);
    return qnorm(qmul(qexp([r[0], 0, r[2]]), qaxis([0, 1, 0], tw)));
  }
  const A = jointAngles(rig, i, q);
  return fromAngles(rig, i, {
    flex: clamp(A.flex, L.flex[0] * DEG, L.flex[1] * DEG), abd: clamp(A.abd, L.abd[0] * DEG, L.abd[1] * DEG), twist: clamp(A.twist, L.twist[0] * DEG, L.twist[1] * DEG),
  });
}
// how far (radians) a joint's rotation lies outside its limits
export function limitExcess(rig, i, q) {
  const J = rig.joint[i]; if (!J) return 0;
  const L = J.lim;
  if (L.cone != null) { const { swing } = swingTwist(q, [0, 1, 0]); return Math.max(0, length(qlog(swing)) - L.cone * DEG); }
  const A = jointAngles(rig, i, q), over = (v, r) => Math.max(0, r[0] * DEG - v, v - r[1] * DEG);
  return Math.max(over(A.flex, L.flex), over(A.abd, L.abd), over(A.twist, L.twist));
}

// A plain humanoid skeleton with MakeHuman's default bone names (so ROLES_MAKEHUMAN fits it): a figure of `height`
// metres standing on y = 0, facing +Z, its left +X, the arms down and out at about 45 degrees with the elbows a little
// bent, fingers straight. For figures not made from MakeHuman's assets, and for tests.
export function humanoidSkeleton({ height = 1.75 } = {}) {
  const k = height / 1.75, P = (x, y, z = 0) => [x * k, y * k, z * k];
  const bones = [], idx = new Map();
  const add_ = (name, parent, head, tail, normal = [1, 0, 0]) => { idx.set(name, bones.length); bones.push({ name, parent: parent ? idx.get(parent) : -1, head, tail, normal }); };
  add_('root', null, P(0, 0.98, -0.02), P(0, 1.0, 0.03));
  const sp = [P(0, 1.0, 0.0), P(0, 1.08, -0.01), P(0, 1.17, -0.02), P(0, 1.26, -0.02), P(0, 1.36, -0.02), P(0, 1.47, 0.0)];
  ['spine05', 'spine04', 'spine03', 'spine02', 'spine01'].forEach((n, i) => add_(n, i ? ['spine05', 'spine04', 'spine03', 'spine02'][i - 1] : 'root', sp[i], sp[i + 1]));
  const nk = [P(0, 1.47, 0.0), P(0, 1.51, 0.01), P(0, 1.55, 0.02), P(0, 1.58, 0.03)];
  ['neck01', 'neck02', 'neck03'].forEach((n, i) => add_(n, i ? ['neck01', 'neck02'][i - 1] : 'spine01', nk[i], nk[i + 1]));
  add_('head', 'neck03', P(0, 1.58, 0.03), P(0, 1.75, 0.03));
  add_('jaw', 'head', P(0, 1.6, 0.05), P(0, 1.53, 0.11));
  for (const s of ['L', 'R']) {
    const x = s === 'L' ? 1 : -1;
    add_(`eye.${s}`, 'head', P(0.032 * x, 1.64, 0.1), P(0.032 * x, 1.64, 0.14), [-1, 0, 0]);
    add_(`orbicularis03.${s}`, 'head', P(0.032 * x, 1.64, 0.1), P(0.032 * x, 1.646, 0.14), [-1, 0, 0]);
    add_(`orbicularis04.${s}`, 'head', P(0.032 * x, 1.64, 0.1), P(0.032 * x, 1.633, 0.14), [-1, 0, 0]);
    // the arm: down and out, the forearm a little forward (the plane of the arm's normal is the elbow's hinge)
    const sh = P(0.19 * x, 1.43, 0), el = P(0.36 * x, 1.24, 0.02), wr = P(0.47 * x, 1.06, 0.1);
    const armN = normalize(cross(sub(wr, el), sub(el, sh)));
    add_(`clavicle.${s}`, 'spine01', P(0.02 * x, 1.44, 0.03), P(0.12 * x, 1.46, 0.0), armN);
    add_(`shoulder01.${s}`, `clavicle.${s}`, P(0.12 * x, 1.46, 0.0), sh, armN);
    add_(`upperarm01.${s}`, `shoulder01.${s}`, sh, scale(add(sh, el), 0.5), armN);
    add_(`upperarm02.${s}`, `upperarm01.${s}`, scale(add(sh, el), 0.5), el, armN);
    add_(`lowerarm01.${s}`, `upperarm02.${s}`, el, scale(add(el, wr), 0.5), armN);
    add_(`lowerarm02.${s}`, `lowerarm01.${s}`, scale(add(el, wr), 0.5), wr, armN);
    const hd = normalize(sub(wr, el)), palmN = scale(normalize(cross(hd, [0, 0, 1])), x), across = scale(normalize(cross(palmN, hd)), x);
    const hp = (a, b, c = 0) => add(add(wr, scale(hd, a * k)), add(scale(across, b * k), scale(palmN, c * k)));
    add_(`wrist.${s}`, `lowerarm02.${s}`, wr, hp(0.03, 0), across);
    // the thumb, then four fingers from their metacarpals (index to little across the knuckles)
    add_(`finger1-1.${s}`, `wrist.${s}`, hp(0.02, 0.025, 0.01), hp(0.05, 0.04, 0.02), across);
    add_(`finger1-2.${s}`, `finger1-1.${s}`, hp(0.05, 0.04, 0.02), hp(0.08, 0.05, 0.03), across);
    add_(`finger1-3.${s}`, `finger1-2.${s}`, hp(0.08, 0.05, 0.03), hp(0.105, 0.055, 0.035), across);
    [0.022, 0.007, -0.008, -0.022].forEach((o, f) => {
      const L = [1, 1.08, 1.02, 0.82][f];
      add_(`metacarpal${f + 1}.${s}`, `wrist.${s}`, hp(0.03, o * 0.6), hp(0.09, o), across);
      add_(`finger${f + 2}-1.${s}`, `metacarpal${f + 1}.${s}`, hp(0.09, o), hp(0.09 + 0.045 * L, o), across);
      add_(`finger${f + 2}-2.${s}`, `finger${f + 2}-1.${s}`, hp(0.09 + 0.045 * L, o), hp(0.09 + 0.073 * L, o), across);
      add_(`finger${f + 2}-3.${s}`, `finger${f + 2}-2.${s}`, hp(0.09 + 0.073 * L, o), hp(0.09 + 0.096 * L, o), across);
    });
    // the leg
    const hip = P(0.1 * x, 0.94, 0), kn = P(0.11 * x, 0.5, 0.01), an = P(0.12 * x, 0.08, -0.01);
    add_(`pelvis.${s}`, 'root', P(0, 1.0, 0), hip, [0, 0, -1]);
    add_(`upperleg01.${s}`, `pelvis.${s}`, hip, scale(add(hip, kn), 0.5));
    add_(`upperleg02.${s}`, `upperleg01.${s}`, scale(add(hip, kn), 0.5), kn);
    add_(`lowerleg01.${s}`, `upperleg02.${s}`, kn, scale(add(kn, an), 0.5));
    add_(`lowerleg02.${s}`, `lowerleg01.${s}`, scale(add(kn, an), 0.5), an);
    add_(`foot.${s}`, `lowerleg02.${s}`, an, P(0.125 * x, 0.03, 0.08));
    [0.03, 0.015, 0.0, -0.015, -0.03].forEach((o, f) => add_(`toe${f + 1}-1.${s}`, `foot.${s}`, P((0.125 + o) * x, 0.025, 0.16), P((0.125 + o) * x, 0.02, 0.2)));
  }
  return { bones };
}
