// A dog: a medium shepherd-type mix (about 0.58 m at the withers, 28 kg), its skeleton, its body, its coat and its fur's
// grooming, and its behaviour as poses: sitting eagerly, trotting in diagonal pairs, walking, lying down front first
// after a turn round, dozing, getting up. Plain JavaScript, browser-safe; every pose a function of the story time and a
// seed, so a page can play any moment and jump.
//
// The body (dogBody): the trunk, neck, legs and tail grown from shapes on the bones (daedala/solvers/body); the head at a
// finer grain, its mouth a slit cut between the lips (so the jaw opens on a mouth, not a rubber mask) and sockets for the
// eyes; paws with toes, pads, nails and the forelegs' dewclaws; erect ears modelled as cupped shells; eyeballs with a
// cornea; eyelids as shells over them that close; a tongue; teeth. Each piece: positions, normals, triangles, four
// bones and weights per vertex, a tag (what the vertex is: coat, nose, eye, pad, tongue, lip, mouth, nail, inner ear, lid
// rim, tooth), the coat's colour, the fur's grooming (the way the hair lies there, its length) and how much the vertex
// moves with the breath.
// The fur (dogFur): strands rooted over the body, as many as asked, in random order (so the first n are an even sample:
// a level of detail is a count), each with its root, the skin's normal there, the way it lies (flowing back along the
// spine, down the legs, round in whorls at the elbows and the flanks), its length (short on the face and the legs,
// longer in the ruff, the britches and the tail), its lift off the skin, its width, its colour at the root and at the
// tip (the black-tipped hairs of the saddle) and the bones it rides on; and the whiskers.
// The coat (dogCoat): tan with a black saddle, a dark mask and ears, tan cheeks and the spots over the eyes, a cream
// throat, belly and insides of the legs, the tail black above and tan below, black at its tip.
//
// The behaviour (dogPlan, dogPose): a plan made once from the evening's actions (sit, take-treat, lie) and the hand-over
// to the dog (where and when the hand holds the treat out), then any moment's pose from it:
//   - sitting: haunches down, hocks flat, forelegs straight; the weight shifting, a front paw lifted and set down again on
//     the same spot, the head tilting and turning to what moves, the ears perking at sounds (each piece put on the fire,
//     a camper moving) and turning back, panting in bouts with the jaw open, the tongue out and the chest heaving,
//     swallowing and licking its lips while there is food, the tail sweeping the ground;
//   - getting up from a sit (the hind end rising under it), from lying (the front first);
//   - the trot: diagonal pairs (left fore with right hind), the stride and its rate by speed from dogs' own gaits, the
//     feet planted where they land and never sliding, the withers rising and falling twice a stride;
//   - the walk: a four-beat lateral sequence (hind, fore on the same side, then the other), for slow turns and the last
//     metres;
//   - lying down: a turn round on the spot, then down front first (the elbows to the ground, then the hind end, rolled
//     onto one hip), the head held up, then lowered onto the forepaws;
//   - dozing: slow breathing, the eyes shut, now and then an ear flicking, a paw or the lips twitching, the tail thumping
//     once, a sigh (a deep breath in, a long one out, the head settling).
//
//   DOG_JOINTS, DOG_BONES, dogSkeleton() -> { bones } for createRig (daedala/character/rig)
//   dogBody(skeleton, { coat, hair (1, or 'short' | 'medium' | 'long'), detail }) -> { whiskers, pieces: [{ name, positions, normals, indices, skinIndex (Uint16 x4), skinWeight
//     (Float32 x4), tag (Uint8), color (Float32 x3, linear), groom (Float32 x4: the hair's way xyz, its length), breath
//     (Float32), count }] }
//   DOG_PROPORTIONS, dogJointsFor(proportions): { height (m at the withers), length (of the body, 1 the reference), legs,
//     girth, bone, head, muzzle, ears: { length, type: 'erect' | 'semi' | 'drop' }, tail }
//   dogCoatPlain(p, n, tag) and dogSkinColor(tag): colours; a coat function gets a point of the reference dog standing
//     (DOG_JOINTS, metres, facing +Z), so a pattern means the same on any proportions; coatNoise(p, freq) for its edges
//   dogGroom(p, n, tag) -> { dir, length, lift, density } (the reference dog's)
//   dogFur(body, { count, seed }) -> { count, root, normal, dir (xyz + lift), shape (length, width, curl, kind), colorRoot,
//     colorTip, skinIndex, skinWeight, breath } (typed arrays, 4 per strand but breath)
//   dogPlan({ actions, spot, gives, T_END, seed }) -> plan;   dogPose(plan, rig, t, { ground, look, events }) -> { pose (for
//     the rig), joints (world points: paws, head, ...), face: { lids, jaw, tongue, lick, ears }, breath, state }
//   poseFromFrames(rig, rotations) -> a pose from each bone's world rotation
import { buildBody, sdEllipsoid, sdRoundCone } from '../solvers/body.js';
import { add, sub, scale, dot, cross, normalize, length, lerp, clamp, qmul, qconj, qnorm, qrot, qaxis, qbasis, reject, dist } from './math.js';
import { restPose, fk, createRig } from './rig.js';
import { furRoots } from '../geo/fur.js';
import { createQuadruped, poseFromFrames as qPoseFromFrames, frameXY as qFrameXY } from './quadruped.js';

const J = (x, y, z) => [x, y, z];
const mirror = p => [-p[0], p[1], p[2]];
const mixf = (a, b, t) => a + (b - a) * t;
const sm = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// ---- the skeleton, standing (metres; facing +Z, its left +X, the ground y = 0)
const LEFT = {
  scapL: J(0.055, 0.555, 0.16), shoulderL: J(0.075, 0.405, 0.255), elbowL: J(0.085, 0.29, 0.155), wristL: J(0.08, 0.1, 0.165), pawL: J(0.078, 0.03, 0.19), toeL: J(0.078, 0.008, 0.238),
  hipL: J(0.075, 0.455, -0.315), stifleL: J(0.09, 0.285, -0.225), hockL: J(0.085, 0.13, -0.385), hpawL: J(0.082, 0.032, -0.355), htoeL: J(0.082, 0.008, -0.306),
  earL: J(0.047, 0.768, 0.418), earL1: J(0.062, 0.822, 0.424), earLTip: J(0.081, 0.877, 0.43),
  eyeL: J(0.0405, 0.737, 0.487), eyeLf: J(0.0535, 0.733, 0.519),
  lipL: J(0.027, 0.686, 0.478), lipLc: J(0.0245, 0.6825, 0.516),
  lidULt: J(0.0425, 0.749, 0.495), lidLLt: J(0.0425, 0.725, 0.495),
};
const CENTRE = {
  pelvis: J(0, 0.505, -0.3), spine1: J(0, 0.515, -0.17), spine2: J(0, 0.52, -0.04), chest: J(0, 0.515, 0.08),
  neck: J(0, 0.5, 0.22), neck1: J(0, 0.6, 0.3), head: J(0, 0.69, 0.37), snout: J(0, 0.705, 0.62),
  jaw: J(0, 0.695, 0.43), chin: J(0, 0.669, 0.596),
  tongue: J(0, 0.664, 0.4), tongue1: J(0, 0.676, 0.458), tongue2: J(0, 0.679, 0.518), tongue3: J(0, 0.675, 0.562), tongueTip: J(0, 0.664, 0.585),
  tail0: J(0, 0.49, -0.385), tail1: J(0, 0.44, -0.44), tail2: J(0, 0.37, -0.465), tail3: J(0, 0.3, -0.475), tail4: J(0, 0.23, -0.47), tail5: J(0, 0.17, -0.455), tailTip: J(0, 0.12, -0.43),
};
// the right side's joint for a left one (scapL -> scapR, earL1 -> earR1, eyeLf -> eyeRf, lidULt -> lidURt)
const rightName = k => (k === 'lidULt' ? 'lidURt' : k === 'lidLLt' ? 'lidLRt' : k === 'lipLc' ? 'lipRc' : k.replace(/L(1|Tip|f)?$/, 'R$1'));
export const DOG_JOINTS = { ...CENTRE };
for (const [k, v] of Object.entries(LEFT)) { DOG_JOINTS[k] = v.slice(); DOG_JOINTS[rightName(k)] = mirror(v); }
export const EYE_RADIUS = 0.0117;

// bones: [name, parent, from joint, to joint]
const BONES = [
  ['root', null, 'pelvis', 'spine1'], ['spine1', 'root', 'spine1', 'spine2'], ['spine2', 'spine1', 'spine2', 'chest'], ['chest', 'spine2', 'chest', 'neck'],
  ['neck', 'chest', 'neck', 'neck1'], ['neck1', 'neck', 'neck1', 'head'], ['head', 'neck1', 'head', 'snout'], ['jaw', 'head', 'jaw', 'chin'],
  ['tongue', 'jaw', 'tongue', 'tongue1'], ['tongue1', 'tongue', 'tongue1', 'tongue2'], ['tongue2', 'tongue1', 'tongue2', 'tongue3'], ['tongue3', 'tongue2', 'tongue3', 'tongueTip'],
  ['tail0', 'root', 'tail0', 'tail1'], ['tail1', 'tail0', 'tail1', 'tail2'], ['tail2', 'tail1', 'tail2', 'tail3'], ['tail3', 'tail2', 'tail3', 'tail4'], ['tail4', 'tail3', 'tail4', 'tail5'], ['tail5', 'tail4', 'tail5', 'tailTip'],
  ...['L', 'R'].flatMap(s => [
    [`ear${s}`, 'head', `ear${s}`, `ear${s}1`], [`ear${s}1`, `ear${s}`, `ear${s}1`, `ear${s}Tip`],
    [`eye${s}`, 'head', `eye${s}`, `eye${s}f`], [`lidU${s}`, 'head', `eye${s}`, `lidU${s}t`], [`lidL${s}`, 'head', `eye${s}`, `lidL${s}t`],
    [`lip${s}`, 'head', `lip${s}`, `lip${s}c`],
    [`scap${s}`, 'chest', `scap${s}`, `shoulder${s}`], [`humerus${s}`, `scap${s}`, `shoulder${s}`, `elbow${s}`], [`fore${s}`, `humerus${s}`, `elbow${s}`, `wrist${s}`],
    [`pastern${s}`, `fore${s}`, `wrist${s}`, `paw${s}`], [`paw${s}`, `pastern${s}`, `paw${s}`, `toe${s}`],
    [`thigh${s}`, 'root', `hip${s}`, `stifle${s}`], [`shin${s}`, `thigh${s}`, `stifle${s}`, `hock${s}`], [`meta${s}`, `shin${s}`, `hock${s}`, `hpaw${s}`], [`hpaw${s}`, `meta${s}`, `hpaw${s}`, `htoe${s}`],
  ]),
];
export const DOG_BONES = BONES.map(b => b[0]);
const JR = DOG_JOINTS;

// ---- proportions: the reference dog above (0.58 m at the withers) made taller or shorter, longer in the body, higher on
// its legs, broader, heavier boned, with a bigger head or a longer muzzle, its ears longer and erect, half-folded or
// dropped, its tail longer
export const DOG_PROPORTIONS = { height: 0.58, length: 1, legs: 1, girth: 1, bone: 1, head: 1, muzzle: 1, ears: { length: 1, type: 'erect' }, tail: 1 };
const FRONT = /^(chest|neck|neck1|head|snout|jaw|chin|tongue|tongue\d|tongueTip|ear|eye|lid|scap|shoulder|elbow|wrist|paw|toe)/;
const HIND = /^(pelvis|hip|stifle|hock|hpaw|htoe|tail)/;
const HEADJ = /^(snout|jaw|chin|tongue|ear|eye|lid)/;
export function dogJointsFor(prop = {}) {
  const P = { ...DOG_PROPORTIONS, ...prop, ears: { ...DOG_PROPORTIONS.ears, ...(prop.ears ?? {}) } };
  const J0 = DOG_JOINTS, out = {};
  const zP = J0.pelvis[2], zC = J0.chest[2], dL = (P.length - 1) * (zC - zP), leg = 0.29, stop = 0.49;
  for (const [k, v] of Object.entries(J0)) {
    let [x, y, z] = v;
    // the head: the muzzle drawn out ahead of the stop, then the whole head scaled about its joint
    if (HEADJ.test(k) && !/^(ear|eye|lid)/.test(k) && z > stop) z = stop + (z - stop) * P.muzzle;
    if (HEADJ.test(k)) { const h = J0.head; x = h[0] + (x - h[0]) * P.head; y = h[1] + (y - h[1]) * P.head; z = h[2] + (z - h[2]) * P.head; }
    // the trunk drawn out between the shoulders and the hips
    if (FRONT.test(k)) z += dL / 2; else if (HIND.test(k)) z -= dL / 2; else z += dL * ((z - zP) / (zC - zP) - 0.5);
    // the legs below the elbows and stifles longer, everything above them lifted
    y = y < leg ? y * P.legs : y + leg * (P.legs - 1);
    out[k] = [x, y, z];
  }
  // the ears: longer, and erect, half-folded at their tips or dropped beside the head
  for (const s of ['L', 'R']) {
    const b = out[`ear${s}`], m = out[`ear${s}1`], t = out[`ear${s}Tip`], sg = s === 'L' ? 1 : -1;
    let m2 = add(b, scale(sub(m, b), P.ears.length)), t2 = add(m2, scale(sub(t, m), P.ears.length));
    if (P.ears.type === 'semi') { const seg = length(sub(t2, m2)); t2 = add(m2, scale(normalize([sg * 0.25, 0.1, 1]), seg)); }
    if (P.ears.type === 'drop') { const l1 = length(sub(m2, b)), l2 = length(sub(t2, m2)); m2 = add(b, scale(normalize([sg * 0.9, -0.2, 0.25]), l1)); t2 = add(m2, scale(normalize([sg * 0.25, -1, 0.1]), l2)); }
    out[`ear${s}1`] = m2; out[`ear${s}Tip`] = t2;
  }
  // the tail longer or shorter from its root
  const tb = out.tail0;
  for (const k of ['tail1', 'tail2', 'tail3', 'tail4', 'tail5', 'tailTip']) out[k] = add(tb, scale(sub(out[k], tb), P.tail));
  // and all of it to the height
  const sc = P.height / DOG_PROPORTIONS.height;
  for (const k of Object.keys(out)) out[k] = scale(out[k], sc);
  return out;
}
export function dogSkeleton(prop = {}) {
  const joints = prop && prop.pelvis ? prop : dogJointsFor(prop);
  const idx = new Map(BONES.map((b, i) => [b[0], i]));
  return {
    proportions: prop && prop.pelvis ? null : { ...DOG_PROPORTIONS, ...prop }, joints,
    bones: BONES.map(([name, parent, a, b]) => {
      const head = joints[a].slice(), tail = joints[b].slice();
      // (the eyes' and lids' X: across the eye, level; everything else's: the dog's left)
      let normal = [1, 0, 0];
      if (/^(eye|lid)/.test(name)) { const s = name.endsWith('L') ? 'L' : 'R', g = normalize(sub(joints[`eye${s}f`], joints[`eye${s}`])); normal = normalize(cross([0, 1, 0], g)); }
      return { name, parent: parent ? idx.get(parent) : -1, head, tail, normal };
    }),
  };
}

// ---- noise (deterministic, for the coat's ragged edges and the fur)
const hash1 = (a, b = 0, c = 0) => { const x = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453; return x - Math.floor(x); };
function vnoise3(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z), xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  const n = (a, b, c) => hash1(xi + a, yi + b, zi + c);
  const l = (a, b, t) => a + (b - a) * t;
  return l(l(l(n(0, 0, 0), n(1, 0, 0), u), l(n(0, 1, 0), n(1, 1, 0), u), v), l(l(n(0, 0, 1), n(1, 0, 1), u), l(n(0, 1, 1), n(1, 1, 1), u), v), w);
}
const fbm = (p, f) => vnoise3(p[0] * f, p[1] * f, p[2] * f) * 0.6 + vnoise3(p[0] * f * 2.3 + 5, p[1] * f * 2.3, p[2] * f * 2.3) * 0.4;
export function seededRandom(seed) {
  let a = (seed >>> 0) || 1;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// ---- the body as shapes on the bones
const TAG = { coat: 0, nose: 1, eye: 2, pad: 3, tongue: 4, lip: 5, mouth: 6, nail: 7, innerEar: 8, lidRim: 9, tooth: 10 };
export const DOG_TAGS = TAG;
function shapesFor(skel) {
  const b = n => skel.bones.findIndex(x => x.name === n), P = JR;
  const cone = (bone, a, c, r0, r1, tag = 0, weight) => ({ bone: b(bone), kind: 'cone', a, b: c, r0, r1, tag, ...(weight ? { weight } : {}) });
  const ell = (bone, c, radii, tag = 0, axes) => ({ bone: b(bone), kind: 'ellipsoid', c, radii, tag, ...(axes ? { axes } : {}) });
  // an ellipsoid along a direction (its y radius along it)
  const along = (bone, c, radii, dir, tag = 0) => { const y = normalize(dir), x = normalize(reject([1, 0, 0], y)); return ell(bone, c, radii, tag, [x, y, cross(x, y)]); };
  const sides = f => ['L', 'R'].flatMap(s => f(s, s === 'L' ? 1 : -1));
  const X = (p, sg) => [p[0] * sg, p[1], p[2]];
  const body = [
    // the trunk: a deep chest (to the elbows), the forechest, the barrel, a tucked loin, the croup
    ell('chest', J(0, 0.428, 0.07), [0.107, 0.148, 0.185]), ell('chest', J(0, 0.388, 0.226), [0.079, 0.092, 0.07]),
    ell('spine2', J(0, 0.472, -0.045), [0.098, 0.088, 0.13]), ell('spine2', J(0, 0.405, -0.03), [0.088, 0.07, 0.12]),
    ell('spine1', J(0, 0.497, -0.17), [0.083, 0.064, 0.11]), ell('root', J(0, 0.478, -0.305), [0.09, 0.076, 0.1]),
    // the neck: deep where it meets the chest, a crest along its top, the throat
    cone('neck', J(0, 0.47, 0.21), J(0, 0.59, 0.3), 0.102, 0.08), cone('neck1', J(0, 0.59, 0.3), J(0, 0.672, 0.368), 0.08, 0.06),
    ell('neck', J(0, 0.565, 0.245), [0.062, 0.068, 0.088]), ell('neck1', J(0, 0.565, 0.315), [0.052, 0.058, 0.055]),
    // the tail, tapering (the fur makes the brush)
    cone('tail0', P.tail0, P.tail1, 0.03, 0.026), cone('tail1', P.tail1, P.tail2, 0.026, 0.022), cone('tail2', P.tail2, P.tail3, 0.022, 0.018),
    cone('tail3', P.tail3, P.tail4, 0.018, 0.015), cone('tail4', P.tail4, P.tail5, 0.015, 0.012), cone('tail5', P.tail5, P.tailTip, 0.012, 0.007),
    ...sides((s, sg) => [
      // the shoulder blade and its muscles, the upper arm and the triceps behind it, the elbow's point, the forearm
      along(`scap${s}`, lerp(P[`scap${s}`], P[`shoulder${s}`], 0.45), [0.04, 0.1, 0.06], sub(P[`shoulder${s}`], P[`scap${s}`])),
      along(`humerus${s}`, lerp(P[`shoulder${s}`], P[`elbow${s}`], 0.45), [0.042, 0.085, 0.05], sub(P[`elbow${s}`], P[`shoulder${s}`])),
      ell(`humerus${s}`, X(J(0.074, 0.335, 0.168), sg), [0.038, 0.058, 0.044]),
      ell(`fore${s}`, X(J(0.086, 0.288, 0.141), sg), [0.025, 0.027, 0.025]),
      cone(`fore${s}`, P[`elbow${s}`], P[`wrist${s}`], 0.03, 0.019), ell(`fore${s}`, X(J(0.084, 0.24, 0.165), sg), [0.031, 0.062, 0.033]),
      ell(`pastern${s}`, P[`wrist${s}`], [0.019, 0.018, 0.02]), cone(`pastern${s}`, P[`wrist${s}`], P[`paw${s}`], 0.0165, 0.016),
      // the haunch: the thigh broad from the stifle back to the point of the buttock, the gaskin, the hock's point
      along(`thigh${s}`, X(J(0.07, 0.37, -0.276), sg), [0.055, 0.12, 0.1], sub(P[`stifle${s}`], P[`hip${s}`])),
      ell(`thigh${s}`, X(J(0.058, 0.365, -0.357), sg), [0.047, 0.095, 0.055]), ell('root', X(J(0.04, 0.432, -0.383), sg), [0.034, 0.04, 0.03]),
      cone(`shin${s}`, P[`stifle${s}`], P[`hock${s}`], 0.038, 0.017), ell(`shin${s}`, X(J(0.086, 0.232, -0.292), sg), [0.033, 0.068, 0.038]),
      ell(`meta${s}`, X(J(0.085, 0.134, -0.396), sg), [0.014, 0.019, 0.015]), cone(`meta${s}`, P[`hock${s}`], P[`hpaw${s}`], 0.0165, 0.016),
    ]),
  ];
  // the head: the skull and its brows, the cheeks, the muzzle (narrowing to the nose), the upper lips, the nose's leather,
  // the lower jaw and chin, the masseters, the throat under the jaw, the top of the neck it grows from
  const head = [
    // the skull: the cranium, the occiput running into the neck, the forehead down to a shallow stop
    ell('head', J(0, 0.748, 0.425), [0.05, 0.046, 0.066]), ell('head', J(0, 0.725, 0.39), [0.043, 0.044, 0.04]),
    ell('head', J(0, 0.752, 0.474), [0.031, 0.022, 0.035]),
    ...sides((s, sg) => [
      // the cheekbones (behind and below the eyes), the brows, the fill under the eye to the muzzle, the upper lips (flews),
      // the masseters on the jaw
      ell('head', X(J(0.043, 0.711, 0.442), sg), [0.022, 0.02, 0.04]), ell('head', X(J(0.031, 0.758, 0.483), sg), [0.021, 0.0125, 0.024]),
      ell('head', X(J(0.027, 0.713, 0.49), sg), [0.019, 0.021, 0.03]),
      // (the cheek's plane from under the eye down to the muzzle: a flat oval)
      ell('head', X(J(0.0262, 0.716, 0.518), sg), [0.0085, 0.019, 0.034]),
      ell('head', X(J(0.0125, 0.6945, 0.551), sg), [0.0108, 0.0122, 0.045]), ell('jaw', X(J(0.036, 0.69, 0.44), sg), [0.022, 0.028, 0.033]),
    ]),
    // the muzzle: in section a rounded wedge (a narrow bridge over broader jaws), deep and broad at the stop, narrowing to
    // the nose, its bridge nearly straight
    ell('head', J(0, 0.73, 0.52), [0.017, 0.018, 0.05]), ell('head', J(0, 0.7265, 0.564), [0.0132, 0.0145, 0.04]), ell('head', J(0, 0.7225, 0.597), [0.0108, 0.012, 0.02]),
    ell('head', J(0, 0.713, 0.52), [0.0275, 0.024, 0.05]), ell('head', J(0, 0.7095, 0.563), [0.0198, 0.0195, 0.04]), ell('head', J(0, 0.7075, 0.596), [0.0152, 0.0158, 0.021]),
    ell('head', J(0, 0.7145, 0.6195), [0.016, 0.0112, 0.007], TAG.nose),
    cone('jaw', J(0, 0.684, 0.452), J(0, 0.672, 0.58), 0.023, 0.0112), ell('jaw', J(0, 0.6695, 0.574), [0.0135, 0.0102, 0.015]),
    ell('neck1', J(0, 0.655, 0.408), [0.034, 0.03, 0.05]), cone('neck1', J(0, 0.62, 0.33), J(0, 0.672, 0.368), 0.066, 0.058),
  ];
  // the mouth's slit (the lips' line, closing at the corners) and the eyes' sockets
  const cuts = [
    { kind: 'ellipsoid', c: J(0, 0.6815, 0.578), radii: [0.04, 0.0026, 0.072] },
    ...sides((s, sg) => [{ kind: 'ellipsoid', c: X(LEFT.eyeL, sg), radii: [EYE_RADIUS + 0.0003, EYE_RADIUS + 0.0003, EYE_RADIUS + 0.0003] }]),
  ];
  return { body, head, cuts };
}
// a paw's shapes, about its joint: four toes (the middle two ahead), the knuckles, the big pad and a pad under each toe,
// the nails, the pastern it grows from; a foreleg's dewclaw on its inside, and the carpal pad behind the wrist
function pawShapes(skel, s, fore) {
  const b = n => skel.bones.findIndex(x => x.name === n), P = JR, sg = s === 'L' ? 1 : -1;
  const pj = fore ? P[`paw${s}`] : P[`hpaw${s}`], bone = fore ? `paw${s}` : `hpaw${s}`, upper = fore ? `pastern${s}` : `meta${s}`;
  const ell = (bn, c, radii, tag = 0) => ({ bone: b(bn), kind: 'ellipsoid', c, radii, tag });
  const cone = (bn, a, c, r0, r1, tag = 0) => ({ bone: b(bn), kind: 'cone', a, b: c, r0, r1, tag });
  const at = (dx, dy, dz) => [pj[0] + dx * sg, pj[1] + dy, pj[2] + dz];
  const len = fore ? 1 : 1.04, out = [], k = 1.12;
  const toes = [[0.0102, 0.034 * len, 0.0105 * k, 0.017 * k], [-0.0102, 0.034 * len, 0.0105 * k, 0.017 * k], [0.0275, 0.018 * len, 0.0095 * k, 0.015 * k], [-0.0275, 0.018 * len, 0.0095 * k, 0.015 * k]];
  for (const [dx, dz, r, l] of toes) {
    out.push(ell(bone, at(dx, -0.016, dz), [r, 0.0118, l]), ell(bone, at(dx * 0.98, -0.0235, dz + 0.001), [r * 0.8, 0.0058, l * 0.6], TAG.pad));
    out.push(cone(bone, at(dx * 0.95, -0.011, dz + l * 0.78), at(dx * 0.93, -0.024, dz + l * 1.45), 0.0034, 0.0011, TAG.nail));
  }
  out.push(ell(bone, at(0, -0.004, 0.006), [0.029, 0.019, 0.028]), ell(bone, at(0, -0.0225, -0.001), [0.0185, 0.0078, 0.015], TAG.pad));
  out.push(cone(upper, add(pj, [0, 0.042, fore ? -0.011 : -0.013]), pj, 0.0165, 0.0185));
  if (fore) {
    const w = P[`wrist${s}`];
    out.push(ell(upper, [w[0] - 0.018 * sg, 0.058, w[2] + 0.017], [0.0055, 0.0095, 0.0065]));
    out.push(cone(upper, [w[0] - 0.02 * sg, 0.054, w[2] + 0.022], [w[0] - 0.02 * sg, 0.046, w[2] + 0.027], 0.0022, 0.0008, TAG.nail));
    out.push(ell(upper, [w[0], 0.088, w[2] - 0.016], [0.0075, 0.011, 0.0065], TAG.pad));
  }
  return out;
}

// ---- the coat's colours (linear) at a point of the standing dog
const C = {
  black: [0.011, 0.0085, 0.0075], sable: [0.05, 0.024, 0.009], tan: [0.4, 0.165, 0.045], ltan: [0.52, 0.27, 0.1], cream: [0.6, 0.44, 0.26],
  nose: [0.012, 0.01, 0.0105], pad: [0.022, 0.018, 0.017], tongue: [0.5, 0.11, 0.13], lip: [0.014, 0.011, 0.011], mouth: [0.1, 0.025, 0.03],
  nail: [0.025, 0.02, 0.016], innerEar: [0.26, 0.13, 0.1], lidRim: [0.012, 0.01, 0.01], tooth: [0.7, 0.64, 0.52], eye: [0.06, 0.03, 0.012],
};
export const DOG_COLORS = C;
// the colour of a dog's bare parts by tag (nose, pads, tongue, lips, gums, nails, the insides of the ears, the lids'
// rims, teeth, eyes), for a coat function to use where the tag is not coat
export function dogSkinColor(tag) {
  switch (tag) {
    case TAG.nose: return C.nose; case TAG.pad: return C.pad; case TAG.tongue: return C.tongue; case TAG.lip: return C.lip; case TAG.mouth: return C.mouth;
    case TAG.nail: return C.nail; case TAG.innerEar: return C.innerEar; case TAG.lidRim: return C.lidRim; case TAG.tooth: return C.tooth; case TAG.eye: return C.eye;
    default: return null;
  }
}
// a plain coat (the default): one colour, paler under the throat, the belly and inside the legs, darker along the back
export function dogCoatPlain(p, n, tag = 0, { base = C.tan, under = C.cream, back = C.sable } = {}) {
  const sk = dogSkinColor(tag); if (sk) return sk;
  let c = base;
  c = lerp(c, back, sm(0.5, 0.58, p[1]) * sm(0.2, 0.7, n[1]) * 0.35);
  c = lerp(c, under, sm(-0.35, -0.8, n[1]) * sm(0.46, 0.38, p[1]) * 0.7);
  return c;
}
// smooth noise for a pattern's ragged edges (0..1), at a frequency (per metre)
export const coatNoise = (p, freq = 22) => fbm(p, freq);
export const smoothstep = sm;

// ---- the fur's grooming at a point of the standing dog: which way the hair lies (a unit vector along the skin), how
// long it is, how far it stands off the skin (radians), how dense the strands are (relative)
const WHORLS = [
  // [centre (left; mirrored for the right), radius, turn (+: counter-clockwise seen from outside)]
  [J(0.1, 0.33, 0.19), 0.045, 0.8], [J(0.085, 0.4, -0.17), 0.05, -0.45], [J(0.04, 0.3, -0.3), 0.035, 0.5],
];
const TAILJ = ['tail0', 'tail1', 'tail2', 'tail3', 'tail4', 'tail5', 'tailTip'];
function nearestOnTail(p) {
  let best = Infinity, dir = [0, -1, 0], u = 0;
  for (let i = 0; i < TAILJ.length - 1; i++) {
    const a = JR[TAILJ[i]], b = JR[TAILJ[i + 1]], ab = sub(b, a), t = clamp(dot(sub(p, a), ab) / dot(ab, ab), 0, 1), q = add(a, scale(ab, t)), d = dist(p, q);
    if (d < best) { best = d; dir = normalize(ab); u = (i + t) / (TAILJ.length - 1); }
  }
  return { d: best, dir, u };
}
export function dogGroom(p, n, tag = 0) {
  const [x, y, z] = p, ax = Math.abs(x), sg = x >= 0 ? 1 : -1;
  let dir = [0, -0.45, -1], len = 0.032, lift = 0.26, dens = 1;
  const isHead = z > 0.355 && y > 0.6, isTail = z < -0.372 && y < 0.5;
  if (isHead) {
    // back from the nose over the head; down and back on the cheeks; round the eyes
    dir = [0, 0.08, -1]; len = 0.0085; lift = 0.1; dens = 2.8;
    if (z > 0.5) { len = z > 0.598 ? 0 : z > 0.588 ? 0.0022 : 0.0046; lift = z > 0.588 ? 0.05 : 0.08; dens = 3; dir = [0, 0.15 * Math.sign(n[1] + 0.3), -1]; }
    else if (z > 0.465) { len = 0.0062; lift = 0.08; }
    if (ax > 0.03 && y < 0.73) { dir = [sg * 0.2, -0.45, -1]; len = z < 0.47 ? 0.015 : 0.008; lift = 0.12; }
    if (z < 0.43) { len = mixf(0.011, 0.034, sm(0.43, 0.37, z)); dir = [0, -0.3, -1]; lift = mixf(0.1, 0.3, sm(0.43, 0.37, z)); }
    if (n[1] < -0.4) { dir = [0, -0.3, -1]; len = Math.max(len, 0.014); }
    const e = [sg * LEFT.eyeL[0], LEFT.eyeL[1], LEFT.eyeL[2]], de = dist(p, e);
    if (de < 0.025) { const away = normalize(sub(p, e)); dir = lerp(dir, add(scale(away, 0.7), [0, 0, -0.5]), sm(0.025, 0.012, de)); len = Math.min(len, 0.006); }
  } else if (isTail) {
    const T = nearestOnTail(p);
    dir = add(scale(T.dir, 1), scale(n, 0.15)); len = mixf(0.05, 0.072, T.u) * (n[2] > 0.2 ? 1.12 : 1); lift = 0.42; dens = 1.05;
    if (T.u > 0.9) len *= 0.85;
  } else {
    // the neck: down from the head toward the shoulders and the chest; the ruff longer
    if (z > 0.2 && y > 0.42) { dir = n[1] > 0.2 ? [0, -0.75, -1] : [0, -1, -0.25]; len = mixf(0.038, 0.064, sm(0.43, 0.56, y) * sm(0.37, 0.25, z)); lift = 0.42; }
    // the chest's front: straight down
    if (z > 0.18 && y <= 0.42 && n[2] > 0.25) { dir = [0, -1, 0.1]; len = 0.038; lift = 0.3; }
    // the belly: back toward the hind legs, shorter
    if (n[1] < -0.55 && y < 0.42 && z < 0.12) { dir = [0, 0.05, -1]; len = 0.022; lift = 0.22; }
    // the legs: down; the backs of the forearms feathered; short over the pasterns and the paws
    if (y < 0.33) {
      dir = [0, -1, 0]; len = mixf(0.008, 0.016, sm(0.06, 0.3, y)); lift = 0.18; dens = 1.5;
      if (z > 0 && n[2] < -0.3 && y > 0.12) { dir = [0, -1, -0.45]; len = 0.026; lift = 0.3; }
      if (y < 0.06) { dir = [0, -0.6, 1]; len = 0.0055; lift = 0.14; dens = 2; }
    }
    // the haunches: down and back, the britches long at the back of the thighs
    if (z < -0.2 && y >= 0.22 && y < 0.47) {
      if (y >= 0.33) { dir = [0, -0.8, -1]; len = 0.03; }
      const back = sm(-0.32, -0.38, z) * sm(0.2, 0.45, -n[2]) * sm(0.22, 0.3, y) * sm(0.47, 0.4, y);
      if (back > 0) { dir = lerp(dir, [0, -1, -0.25], back); len = mixf(len, 0.062, back); lift = mixf(lift, 0.36, back); }
    }
    // whorls: the hair turning round a point at the elbows and the flanks
    for (const [c0, r, turn] of WHORLS) {
      const c = [c0[0] * sg, c0[1], c0[2]], d = dist(p, c);
      if (d > r * 2.2) continue;
      const k = Math.exp(-(d / r) * (d / r));
      const around = normalize(cross(n, normalize(sub(p, c))));
      dir = add(scale(normalize(dir), 1 - k * 0.8), scale(around, k * turn * sg));
    }
  }
  // (fewer strands where they are seldom seen: under the chest and belly, inside the legs; most hide against the ground
  // when it lies)
  if (n[1] < -0.55 && y < 0.45) dens *= mixf(1, 0.45, sm(-0.55, -0.85, n[1]));
  if (y < 0.32 && !isTail && n[0] * Math.sign(x || 1) < -0.4) dens *= 0.65;
  if (tag !== 0) { len = 0; dens = 0; }
  let t = reject(dir, n);
  if (length(t) < 1e-5) t = reject([0, -1, -1], n);
  return { dir: normalize(t), length: len, lift, density: dens };
}

// ---- the ears: cupped shells, open forward, a little thicker at the base; the inside bare skin with long pale hairs
function earMesh(skel, s) {
  const b = n => skel.bones.findIndex(x => x.name === n), sg = s === 'L' ? 1 : -1;
  const base = JR[`ear${s}`], tip = JR[`ear${s}Tip`];
  const up = normalize(sub(tip, base)), H = dist(tip, base) + 0.008;
  // the ear's frame: up along it, its opening forward and a little out, across
  const fwd = normalize(reject([sg * 0.35, 0, 1], up)), side = normalize(cross(up, fwd));
  // the shape: a broad base wrapping round its bowl, narrowing to a rounded point; the bowl deep at the base and shallow
  // toward the tip; the leather nine millimetres thick at the base, thin at its rim and its tip; the back bulging a little
  // along its length; the base sunk into the skull
  const NU = 22, NA = 26, A = 2.05, P = [], N = [], T = [], W = [], I = [], G = [], AO = [];
  const width = u => 0.041 * Math.pow(Math.max(0, 1 - u), 0.68) * (1 - 0.15 * u * u) * Math.sqrt(Math.max(0, 1 - Math.pow(Math.max(0, u), 8))) * (u < 0.06 ? 1 + (0.06 - u) * 2.5 : 1);
  const depth = u => 0.88 - 0.5 * u;
  const thick = (u, e) => (0.0012 + 0.0078 * Math.pow(Math.max(0, 1 - u), 1.6)) * (0.3 + 0.7 * Math.cos(Math.min(1, e) * Math.PI / 2));
  const point = (u, a, inner) => {
    const w = Math.max(0.0006, width(u)), d = w * depth(u), e = Math.abs(a) / A;
    let x = Math.sin(a) * w, z = -Math.cos(a) * d + d * 0.5;
    // the back bulges along the ear (behind the bowl), the rim rolls in a little at the top
    z -= 0.0055 * Math.sin(Math.PI * Math.min(1, u * 1.2)) * (1 - e * 0.5);
    if (inner) {
      // the inner surface: in from the outer one by the leather's thickness, along the U's normal
      // (never thicker than a share of the ear's width: near the tip the inner surface would pass through the outer)
      const nx = Math.sin(a) * d, nz = -Math.cos(a) * w, nl = Math.hypot(nx, nz) || 1, th = Math.min(thick(u, e), 0.35 * w);
      x -= nx / nl * th; z -= nz / nl * th;
    }
    return add(add(add(base, scale(up, u * H - 0.012)), scale(side, x)), scale(fwd, z));
  };
  const idx = (surf, i, j) => surf * (NU + 1) * (NA + 1) + i * (NA + 1) + j;
  for (let surf = 0; surf < 2; surf++) for (let i = 0; i <= NU; i++) for (let j = 0; j <= NA; j++) {
    const u = i / NU, a = -A + 2 * A * j / NA, p = point(u, a, surf === 1);
    const du = sub(point(Math.min(1, u + 0.01), a, surf === 1), point(Math.max(0, u - 0.01), a, surf === 1));
    const da = sub(point(u, a + 0.02, surf === 1), point(u, a - 0.02, surf === 1));
    let nn = normalize(cross(du, da));
    const axis = add(base, scale(up, u * H));
    if (dot(nn, sub(p, axis)) * (surf === 0 ? 1 : -1) < 0) nn = scale(nn, -1);
    P.push(...p); N.push(...nn); T.push(surf === 0 ? TAG.coat : TAG.innerEar);
    const wHi = sm(0.25, 0.6, u);
    W.push([b(`ear${s}`), b(`ear${s}1`), b('head'), 0], [(1 - wHi) * (u < 0.1 ? 0.5 + u * 5 : 1), wHi, u < 0.1 ? 0.5 - u * 5 : 0, 0]);
    G.push(u, a / A);
    // (deep in the bowl, little of the sky or the fire reaches: darker toward its middle and its bottom)
    AO.push(surf === 1 ? 1 - 0.62 * Math.pow(1 - Math.abs(a) / A, 1.4) * Math.pow(Math.max(0, 1 - u), 0.7) : 1);
  }
  for (let surf = 0; surf < 2; surf++) for (let i = 0; i < NU; i++) for (let j = 0; j < NA; j++) {
    const a0 = idx(surf, i, j), a1 = idx(surf, i + 1, j), b0 = idx(surf, i, j + 1), b1 = idx(surf, i + 1, j + 1);
    if (surf === 0) I.push(a0, b0, a1, b0, b1, a1); else I.push(a0, a1, b0, b0, a1, b1);
  }
  // the rims: the two edges joined between the surfaces
  for (let i = 0; i < NU; i++) for (const j of [0, NA]) {
    const o0 = idx(0, i, j), o1 = idx(0, i + 1, j), i0 = idx(1, i, j), i1 = idx(1, i + 1, j);
    if (j === 0) I.push(o0, o1, i0, i0, o1, i1); else I.push(o0, i0, o1, i0, i1, o1);
  }
  return { P, N, T, W, I, G, AO, sg, frame: { up, fwd, side, base } };
}

// ---- the eyes: a ball whose front bulges as the cornea; the lids: shells over them that turn shut about the eye's
// across axis (the upper most of the way down, the lower a little up)
function eyeMesh(skel, s) {
  const b = n => skel.bones.findIndex(x => x.name === n);
  const c = JR[`eye${s}`], g = normalize(sub(JR[`eye${s}f`], c)), x = normalize(cross([0, 1, 0], g)), y = cross(g, x), r = EYE_RADIUS;
  const P = [], N = [], I = [], E = [], NT = 24, NP = 32;
  for (let i = 0; i <= NT; i++) for (let j = 0; j <= NP; j++) {
    const th = Math.PI * i / NT, ph = 2 * Math.PI * j / NP, ct = Math.cos(th), st = Math.sin(th);
    // the cornea: the front 35 degrees bulging out by 0.9 mm
    const bulge = 1 + 0.085 * Math.pow(Math.max(0, (ct - 0.82) / 0.18), 1.5);
    const l = [st * Math.cos(ph), st * Math.sin(ph), ct], p = add(c, add(add(scale(x, l[0] * r * bulge), scale(y, l[1] * r * bulge)), scale(g, l[2] * r * bulge)));
    P.push(...p); N.push(...normalize(sub(p, c))); E.push(l[0], l[1], l[2]);
  }
  for (let i = 0; i < NT; i++) for (let j = 0; j < NP; j++) { const a = i * (NP + 1) + j, d = a + NP + 1; I.push(a, d, a + 1, a + 1, d, d + 1); }
  return { P, N, I, E, bone: b(`eye${s}`), frame: { x, y, g, c } };
}
// a lid: the part of a shell round the eye on one side of the plane through its across axis, open by `open` radians
export const LID_OPEN = { upper: 0.46, lower: -0.5 };
function lidMesh(skel, s, which) {
  const b = n => skel.bones.findIndex(x => x.name === n), sd = s === 'L' ? 1 : -1;
  const c = JR[`eye${s}`], g = normalize(sub(JR[`eye${s}f`], c)), x0 = normalize(cross([0, 1, 0], g)), y0 = cross(g, x0);
  // (the opening tilted, its outer corner up)
  const tilt = 0.14, x = normalize(add(scale(x0, Math.cos(tilt)), scale(y0, Math.sin(tilt) * sd))), y = cross(g, x);
  const rIn = EYE_RADIUS + 0.0011, rOut = EYE_RADIUS + 0.003, sgn = which === 'upper' ? 1 : -1;
  // the lid in its own rest frame: the edge at a height off the gaze that falls from LID_OPEN in the middle to nothing at
  // the corners (an almond, the lids meeting at the corners), reaching round the eye 110 degrees from the edge and past the
  // corners at the sides
  const open = which === 'upper' ? LID_OPEN.upper : LID_OPEN.lower, corner = LID_CORNER;
  const P = [], N = [], T = [], I = [], NE = 12, NS = 28;
  const pt = (e, a, r) => {
    // e: 0 at the edge, 1 deep under the brow; a: -1..1 across
    const az = a * 1.85, f = Math.max(0, 1 - (az / corner) ** 2), edge = open * f - sgn * 0.02;
    const el = edge + sgn * e * 1.9, azz = az * (1 - 0.2 * e);
    const dirL = [Math.sin(azz) * Math.cos(el), Math.sin(el), Math.cos(azz) * Math.cos(el)];
    return add(c, scale(normalize(add(add(scale(x, dirL[0]), scale(y, dirL[1])), scale(g, dirL[2]))), r));
  };
  const idx = (surf, i, j) => surf * (NE + 1) * (NS + 1) + i * (NS + 1) + j;
  for (let surf = 0; surf < 2; surf++) for (let i = 0; i <= NE; i++) for (let j = 0; j <= NS; j++) {
    const e = i / NE, a = -1 + 2 * j / NS, r = surf === 0 ? rOut : rIn;
    const p = pt(e, a, r); P.push(...p);
    const nn = normalize(sub(p, c)); N.push(...(surf === 0 ? nn : scale(nn, -1)));
    T.push(surf === 0 ? (e < 0.13 ? TAG.lidRim : TAG.coat) : TAG.lidRim);
  }
  for (let surf = 0; surf < 2; surf++) for (let i = 0; i < NE; i++) for (let j = 0; j < NS; j++) {
    const a0 = idx(surf, i, j), a1 = idx(surf, i + 1, j), b0 = idx(surf, i, j + 1), b1 = idx(surf, i + 1, j + 1);
    const flip = (surf === 1) !== (sgn < 0);
    if (flip) I.push(a0, a1, b0, b0, a1, b1); else I.push(a0, b0, a1, b0, b1, a1);
  }
  for (let j = 0; j < NS; j++) { const o0 = idx(0, 0, j), o1 = idx(0, 0, j + 1), i0 = idx(1, 0, j), i1 = idx(1, 0, j + 1); if (sgn > 0) I.push(o0, i0, o1, o1, i0, i1); else I.push(o0, o1, i0, o1, i1, i0); }
  return { P, N, T, I, bone: b(`lid${which === 'upper' ? 'U' : 'L'}${s}`) };
}
// the lids' edges: how far above and below the gaze they stand open (radians), and the half-width of the opening (where
// they meet); shut, the upper turns down and the lower up until they overlap everywhere: LID_TRAVEL (upper + lower >=
// upper - lower open)
export const LID_CORNER = 1.2;
export const LID_TRAVEL = { upper: 0.84, lower: 0.24 };

// the nose's leather as shapes and cuts (on the head bone)
function noseShapes(hb) {
  const ell = (c, radii, tag = TAG.nose) => ({ bone: hb, kind: 'ellipsoid', c, radii, tag });
  const parts = [
    ell(J(0, 0.7145, 0.6195), [0.0172, 0.0124, 0.0085]), ell(J(0, 0.7212, 0.6125), [0.0128, 0.0068, 0.0095]),
    ell(J(0.0103, 0.7118, 0.6212), [0.0082, 0.0086, 0.0074]), ell(J(-0.0103, 0.7118, 0.6212), [0.0082, 0.0086, 0.0074]),
    ell(J(0, 0.7052, 0.6185), [0.0105, 0.0058, 0.0068]),
  ];
  const nostrils = [];
  for (const sg of [1, -1]) {
    nostrils.push({ kind: 'ellipsoid', c: J(0.0089 * sg, 0.7112, 0.628), radii: [0.0032, 0.0029, 0.0042], tag: TAG.nose });
    nostrils.push({ kind: 'ellipsoid', c: J(0.0118 * sg, 0.7088, 0.6262), radii: [0.0024, 0.0016, 0.0032], tag: TAG.nose });
  }
  const philtrum = { kind: 'ellipsoid', c: J(0, 0.7058, 0.6268), radii: [0.0007, 0.0062, 0.0019], tag: TAG.nose };
  return { parts, nostrils, cuts: [...nostrils, philtrum] };
}
// turn each triangle to face the way its vertices' normals do
function orientTriangles(P, N, I) {
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t], b = I[t + 1], c = I[t + 2];
    const u = [P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]], v = [P[c * 3] - P[a * 3], P[c * 3 + 1] - P[a * 3 + 1], P[c * 3 + 2] - P[a * 3 + 2]];
    const g = cross(u, v), n = [N[a * 3] + N[b * 3] + N[c * 3], N[a * 3 + 1] + N[b * 3 + 1] + N[c * 3 + 1], N[a * 3 + 2] + N[b * 3 + 2] + N[c * 3 + 2]];
    if (dot(g, n) < 0) { I[t + 1] = c; I[t + 2] = b; }
  }
  return I;
}
// ---- the whole body
export function dogBody(skel = dogSkeleton(), { coat = dogCoatPlain, hair = 1, detail = 1 } = {}) {
  // (everything is built on the reference dog, then carried to this skeleton's proportions bone by bone)
  const ref = dogSkeleton();
  const S = shapesFor(ref), pieces = [], fine = detail >= 1 ? 1 : 1.6;
  const hairLen = typeof hair === 'number' ? hair : { short: 0.6, medium: 1, long: 1.7 }[hair] ?? 1;
  const bi = n => skel.bones.findIndex(x => x.name === n);
  const finish = (name, B, extra = {}) => {
    const n = B.count, color = new Float32Array(n * 3), groom = new Float32Array(n * 4), lift = new Float32Array(n), density = new Float32Array(n), breath = new Float32Array(n), tag = new Uint8Array(n);
    const bodyField = name !== 'body' ? pieces.find(q => q.name === 'body')?.field : null;
    for (let v = 0; v < n; v++) {
      const p = [B.positions[v * 3], B.positions[v * 3 + 1], B.positions[v * 3 + 2]];
      let nn = [B.normals[v * 3], B.normals[v * 3 + 1], B.normals[v * 3 + 2]];
      // (where another piece lies over the body's skin (the head's back on the neck, a paw's top on its leg) its pattern and
      // its hair go by the body's own surface there, so the coat runs across the join without a seam)
      if (bodyField) {
        const f0 = bodyField(p[0], p[1], p[2]);
        if (Math.abs(f0) < 0.014) {
          const h = 0.002, g = normalize([bodyField(p[0] + h, p[1], p[2]) - bodyField(p[0] - h, p[1], p[2]), bodyField(p[0], p[1] + h, p[2]) - bodyField(p[0], p[1] - h, p[2]), bodyField(p[0], p[1], p[2] + h) - bodyField(p[0], p[1], p[2] - h)]);
          nn = normalize(lerp(g, nn, sm(0.004, 0.014, Math.abs(f0))));
        }
      }
      const tg = extra.tagAt ? extra.tagAt(p, nn, Math.round(B.tag[v])) : Math.round(B.tag[v]);
      tag[v] = tg; color.set(coat(p, nn, tg), v * 3);
      const gr = dogGroom(p, nn, tg); groom.set([...gr.dir, gr.length * hairLen], v * 4); lift[v] = gr.lift; density[v] = gr.density;
      breath[v] = name === 'body' ? breathMask(p, nn) : 0;
    }
    pieces.push({ name, positions: B.positions, normals: B.normals, indices: B.indices, skinIndex: Uint16Array.from(B.skinIndex), skinWeight: Float32Array.from(B.skinWeight), tag, color, groom, lift, density, breath, ao: new Float32Array(n).fill(1), count: n, field: B.field ?? null });
  };
  // the trunk, neck, legs and tail
  finish('body', buildBody({ parts: S.body, cell: 0.0062 * fine, blend: 0.016, skinBlend: 0.03 }));
  // the head, finer, the mouth cut; its weights: the jaw's below the lips' line ahead of the corners, the head's above
  const H = buildBody({ parts: S.head, cell: 0.0028 * fine, blend: 0.008, skinBlend: 0.012, cuts: S.cuts });
  const jaw = bi('jaw'), head = bi('head'), neck1 = bi('neck1'), lipLb = bi('lipL'), lipRb = bi('lipR');
  for (let v = 0; v < H.count; v++) {
    const x = H.positions[v * 3], y = H.positions[v * 3 + 1], z = H.positions[v * 3 + 2];
    // the lips' line and the corners of the mouth
    const lipY = 0.6815, ahead = sm(0.49, 0.52, z), below = sm(lipY + 0.0025, lipY - 0.0025, y);
    let wj = below * ahead, wn = 0, wh;
    // behind the corners the cheek stretches between them; the throat under the jaw goes with the jaw a little
    if (z <= 0.52) wj = Math.max(wj, sm(0.43, 0.515, z) * sm(lipY + 0.004, lipY - 0.012, y) * 0.9 * (1 - ahead) + ahead * below);
    if (z < 0.47 && y < 0.67) wj = Math.max(wj * 0.6, 0.35 * sm(0.38, 0.45, z));
    // the back of the head runs into the neck
    wn = sm(0.4, 0.355, z + (0.7 - y) * 0.25);
    wh = Math.max(0, 1 - wj - wn);
    // the corners of the mouth: drawn back (and the lips with them) by their own bones when the dog pants
    const lipC = x >= 0 ? JR.lipLc : JR.lipRc, dl = Math.hypot(x - lipC[0], (y - lipC[1]) * 1.6, z - lipC[2]);
    const wl = Math.exp(-((dl / 0.014) ** 2)) * sm(0.465, 0.49, z) * sm(0.575, 0.545, z);
    const lipB = x >= 0 ? lipLb : lipRb;
    const ws = [[head, wh * (1 - wl)], [jaw, wj * (1 - wl)], [neck1, wn * (1 - wl)], [lipB, wl]].filter(e => e[1] > 1e-4), sum = ws.reduce((a, e) => a + e[1], 0) || 1;
    for (let k = 0; k < 4; k++) { H.skinIndex[v * 4 + k] = ws[k]?.[0] ?? head; H.skinWeight[v * 4 + k] = ws[k] ? ws[k][1] / sum : 0; }
  }
  const noseShape = S.head.find(x => x.tag === TAG.nose);
  finish('head', H, { tagAt: (p, n, tg) => {
    // the nose's leather only where its own shape is the skin (not the muzzle round it, which the blend made nearest it)
    if (tg === TAG.nose) return sdEllipsoid(p, noseShape.c, noseShape.radii) < 0.0012 ? TAG.nose : 0;
    if (tg !== 0) return tg;
    // the mouth's walls (inside the cut) are gums; the lips' edges black, a few millimetres round the slit
    const slit = sdEllipsoid(p, S.cuts[0].c, S.cuts[0].radii);
    if (slit < 0.0016 && p[2] > 0.5) return n[1] * (p[1] - 0.6815) < 0 || Math.abs(n[1]) > 0.7 ? TAG.mouth : TAG.lip;
    if (slit < 0.0055 && p[2] > 0.5) return TAG.lip;
    // round the eyes, the dark rims of the sockets
    for (const sg of [1, -1]) { const e = [LEFT.eyeL[0] * sg, LEFT.eyeL[1], LEFT.eyeL[2]]; if (dist(p, e) < EYE_RADIUS + 0.0022) return TAG.lidRim; }
    return 0;
  } });
  // the nose's leather, finer: its front plate, the wings round the nostrils, its top running back into the muzzle's hair,
  // the nostrils (commas opening down and out) and the groove down its middle to the lip cut into it; dark inside the
  // nostrils
  {
    const hb = bi('head'), N = noseShapes(hb);
    const B = buildBody({ parts: N.parts, cell: 0.0011 * fine, blend: 0.0028, skinBlend: 0.004, cuts: N.cuts });
    for (let v = 0; v < B.count; v++) { B.skinIndex[v * 4] = hb; B.skinWeight[v * 4] = 1; for (let k = 1; k < 4; k++) { B.skinIndex[v * 4 + k] = 0; B.skinWeight[v * 4 + k] = 0; } }
    finish('nose', B, { tagAt: () => TAG.nose });
    const pc = pieces[pieces.length - 1];
    for (let v = 0; v < pc.count; v++) {
      const p = [pc.positions[v * 3], pc.positions[v * 3 + 1], pc.positions[v * 3 + 2]];
      let d = Infinity; for (const c of N.nostrils) d = Math.min(d, sdEllipsoid(p, c.c, c.radii));
      // (inside a nostril little light gets in; the leather round it a little shadowed)
      pc.ao[v] = d < 0.0012 ? 0.12 + 0.6 * sm(0.0, 0.0012, d) : 0.72 + 0.28 * sm(0.0012, 0.004, d);
    }
  }
  // the paws
  for (const [s, fore] of [['L', true], ['R', true], ['L', false], ['R', false]]) {
    const B = buildBody({ parts: pawShapes(ref, s, fore), cell: 0.0021 * fine, blend: 0.004, skinBlend: 0.008 });
    B.tag = Float32Array.from(B.tag);
    finish(`paw${fore ? 'F' : 'H'}${s}`, B);
  }
  // the ears
  for (const s of ['L', 'R']) {
    const E = earMesh(ref, s), n = E.P.length / 3;
    const earBack = coat(E.frame.base, E.frame.up, TAG.coat), earInner = coat(E.frame.base, scale(E.frame.fwd, 1), TAG.innerEar) ?? C.innerEar;
    const B = { positions: Float32Array.from(E.P), normals: Float32Array.from(E.N), indices: orientTriangles(E.P, E.N, Uint32Array.from(E.I)), count: n, tag: Float32Array.from(E.T), skinIndex: new Uint16Array(n * 4), skinWeight: new Float32Array(n * 4) };
    E.W.forEach((w, k) => { if (k % 2 === 0) B.skinIndex.set(w, (k / 2) * 4); else B.skinWeight.set(w, ((k - 1) / 2) * 4); });
    finish(`ear${s}`, B, { tagAt: (p, nn, tg) => tg });
    // (the ear's groom: from its base to its tip on the back; the inside's hairs out of the cup)
    const pc = pieces[pieces.length - 1], up = E.frame.up;
    for (let v = 0; v < n; v++) {
      const inner = pc.tag[v] === TAG.innerEar, nn = [pc.normals[v * 3], pc.normals[v * 3 + 1], pc.normals[v * 3 + 2]];
      const t = normalize(reject(inner ? add(up, scale(E.frame.fwd, 0.6)) : up, nn));
      const u = E.G[v * 2];
      pc.groom.set([...t, inner ? (u < 0.72 ? 0.026 * (1 - u * 0.75) : 0) : 0.0075 + 0.005 * (1 - u)], v * 4); pc.lift[v] = inner ? 0.6 : 0.22; pc.density[v] = inner ? 1.8 : 2.6;
      // (the ear's colours: the caller's coat at the ear's base for its back, darker toward the edges and the tip; inside,
      // its pale hair over the skin)
      const edge = Math.abs(E.G[v * 2 + 1]), ao = E.AO[v];
      if (inner) { pc.color.set(lerp(lerp(earInner, [0.6, 0.48, 0.36], 0.55), C.black, sm(0.82, 0.98, edge) * 0.8), v * 3); pc.ao[v] = ao; }
      else pc.color.set(lerp(earBack, C.black, clamp(sm(0.45, 0.95, edge) * 0.7 + sm(0.45, 0.95, u) * 0.6, 0, 1)), v * 3);
    }
  }
  // the eyes and lids
  for (const s of ['L', 'R']) {
    const E = eyeMesh(ref, s), n = E.P.length / 3;
    const B = { positions: Float32Array.from(E.P), normals: Float32Array.from(E.N), indices: orientTriangles(E.P, E.N, Uint32Array.from(E.I)), count: n, tag: new Float32Array(n).fill(TAG.eye), skinIndex: new Uint16Array(n * 4), skinWeight: new Float32Array(n * 4) };
    for (let v = 0; v < n; v++) { B.skinIndex[v * 4] = E.bone; B.skinWeight[v * 4] = 1; }
    finish(`eye${s}`, B, { tagAt: () => TAG.eye });
    pieces[pieces.length - 1].eyeLocal = Float32Array.from(E.E);
    for (const which of ['upper', 'lower']) {
      const L = lidMesh(ref, s, which), m = L.P.length / 3;
      const BL = { positions: Float32Array.from(L.P), normals: Float32Array.from(L.N), indices: orientTriangles(L.P, L.N, Uint32Array.from(L.I)), count: m, tag: Float32Array.from(L.T), skinIndex: new Uint16Array(m * 4), skinWeight: new Float32Array(m * 4) };
      for (let v = 0; v < m; v++) { BL.skinIndex[v * 4] = L.bone; BL.skinWeight[v * 4] = 1; }
      finish(`lid${which === 'upper' ? 'U' : 'L'}${s}`, BL, { tagAt: (p, nn, tg) => tg });
      // (the lids' fur very short, back over the brow)
      const pc = pieces[pieces.length - 1];
      for (let v = 0; v < m; v++) if (pc.tag[v] === TAG.coat) { const nn = [pc.normals[v * 3], pc.normals[v * 3 + 1], pc.normals[v * 3 + 2]]; pc.groom.set([...normalize(reject([0, which === 'upper' ? 0.6 : -0.6, -1], nn)), 0.0038], v * 4); pc.lift[v] = 0.12; pc.density[v] = 2.6; } else pc.groom[v * 4 + 3] = 0;
    }
  }
  // the tongue (flat, on its bones) and the teeth (the canines and the incisors' arc)
  {
    const P = JR, tb = ['tongue', 'tongue1', 'tongue2', 'tongue3'], tj = ['tongue', 'tongue1', 'tongue2', 'tongue3', 'tongueTip'];
    const parts = tb.map((bn, i) => {
      const a = P[tj[i]], c = P[tj[i + 1]], y = normalize(sub(c, a)), x = [1, 0, 0], z = normalize(cross(x, y));
      const w = [0.019, 0.021, 0.02, 0.016][i];
      return { bone: bi(bn), kind: 'ellipsoid', c: lerp(a, c, 0.5), radii: [w, dist(a, c) * 0.62, 0.0055], axes: [x, y, cross(x, y)], tag: TAG.tongue };
    });
    finish('tongue', buildBody({ parts, cell: 0.0024 * fine, blend: 0.004, skinBlend: 0.012 }));
    // the teeth, a little inside the lips, each set into its gum: the canines, three incisors a side
    const T = [];
    for (const sg of [1, -1]) {
      T.push({ bone: head, kind: 'cone', a: [0.0152 * sg, 0.687, 0.581], b: [0.0143 * sg, 0.6755, 0.5835], r0: 0.0031, r1: 0.0007, tag: TAG.tooth });
      T.push({ bone: jaw, kind: 'cone', a: [0.013 * sg, 0.676, 0.572], b: [0.0146 * sg, 0.6865, 0.5685], r0: 0.0028, r1: 0.0007, tag: TAG.tooth });
      for (let k = 0; k < 3; k++) {
        const ux = (0.0033 + k * 0.0042) * sg, uz = 0.5935 - k * k * 0.0017;
        T.push({ bone: head, kind: 'cone', a: [ux, 0.6855, uz], b: [ux, 0.6812, uz + 0.0009], r0: 0.0015, r1: 0.001, tag: TAG.tooth });
        T.push({ bone: jaw, kind: 'cone', a: [ux * 0.92, 0.676, uz - 0.006], b: [ux * 0.92, 0.6798, uz - 0.0052], r0: 0.0014, r1: 0.0009, tag: TAG.tooth });
      }
    }
    // the gums: a ridge along each jaw where the teeth stand, dark, wet
    const G = [];
    for (const [bone, y, z0] of [[head, 0.6868, 0], [jaw, 0.6748, -0.006]]) {
      for (const sg of [1, -1]) G.push({ bone, kind: 'cone', a: [0.0165 * sg, y, 0.552 + z0], b: [0.0128 * sg, y, 0.586 + z0], r0: 0.0035, r1: 0.003, tag: TAG.mouth });
      G.push({ bone, kind: 'cone', a: [0.0128, y, 0.586 + z0], b: [-0.0128, y, 0.586 + z0], r0: 0.003, r1: 0.003, tag: TAG.mouth });
      G.push({ bone, kind: 'ellipsoid', c: [0, y, 0.591 + z0], radii: [0.011, 0.003, 0.0045], tag: TAG.mouth });
    }
    for (const [name, bone] of [['gumsUpper', head], ['gumsLower', jaw]]) finish(name, buildBody({ parts: G.filter(p => p.bone === bone), cell: 0.001 * fine, blend: 0.0015, skinBlend: 0.002 }), { tagAt: () => TAG.mouth });
    for (const [name, bone] of [['teethUpper', head], ['teethLower', jaw]]) {
      const B = buildBody({ parts: T.filter(p => p.bone === bone), cell: 0.001 * fine, blend: 0.0006, skinBlend: 0.002 });
      finish(name, B, { tagAt: () => TAG.tooth });
    }
  }
  // where hair grows: every triangle of the coat on the body, head, paws, ears and lids, but not inside another piece
  // (the head's back inside the neck, the paws' tops inside the legs)
  const solid = pieces.filter(p => p.field);
  for (const pc of pieces) {
    const I = pc.indices, P = pc.positions, nt = I.length / 3, hair = new Uint8Array(nt);
    if (/^(body|head|paw|ear|lid)/.test(pc.name)) for (let t = 0; t < nt; t++) {
      const a = I[t * 3], b = I[t * 3 + 1], c = I[t * 3 + 2];
      if (pc.tag[a] !== TAG.coat && pc.tag[b] !== TAG.coat && pc.tag[c] !== TAG.coat) continue;
      if (pc.groom[a * 4 + 3] + pc.groom[b * 4 + 3] + pc.groom[c * 4 + 3] <= 0) continue;
      const x = (P[a * 3] + P[b * 3] + P[c * 3]) / 3, y = (P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3, z = (P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3;
      let inside = false;
      for (const o of solid) if (o !== pc && o.field(x, y, z) < -0.0015) { inside = true; break; }
      if (!inside) hair[t] = 1;
    }
    pc.hair = hair;
  }
  for (const pc of pieces) delete pc.field;
  // carried to this dog's proportions: each vertex by its bones' moves from the reference's rest to this one's, each bone
  // stretched along itself to its new length and across by the build (girth for the trunk, bone for the legs)
  const D = restDeform(ref, skel);
  for (const pc of pieces) {
    const n = pc.count, P = pc.positions, N = pc.normals, G = pc.groom;
    for (let v = 0; v < n; v++) {
      let px = 0, py = 0, pz = 0, nx = 0, ny = 0, nz = 0, gx = 0, gy = 0, gz = 0;
      const p = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]], nv = [N[v * 3], N[v * 3 + 1], N[v * 3 + 2]], gv = [G[v * 4], G[v * 4 + 1], G[v * 4 + 2]];
      for (let k = 0; k < 4; k++) {
        const w = pc.skinWeight[v * 4 + k]; if (w <= 0) continue;
        const b = pc.skinIndex[v * 4 + k], q = D.point(p, b), qn = D.normal(nv, b), qg = D.dir(gv, b);
        px += q[0] * w; py += q[1] * w; pz += q[2] * w; nx += qn[0] * w; ny += qn[1] * w; nz += qn[2] * w; gx += qg[0] * w; gy += qg[1] * w; gz += qg[2] * w;
      }
      P[v * 3] = px; P[v * 3 + 1] = py; P[v * 3 + 2] = pz;
      const nl = Math.hypot(nx, ny, nz) || 1, gl = Math.hypot(gx, gy, gz) || 1;
      N[v * 3] = nx / nl; N[v * 3 + 1] = ny / nl; N[v * 3 + 2] = nz / nl;
      G[v * 4] = gx / gl; G[v * 4 + 1] = gy / gl; G[v * 4 + 2] = gz / gl;
    }
  }
  const headB = skel.bones.findIndex(x => x.name === 'head'), jawB = skel.bones.findIndex(x => x.name === 'jaw');
  const whiskers = whiskerRoots().map(w => { const b = w.chin ? jawB : headB; return { ...w, p: D.point(w.p, b), n: normalize(D.normal(w.n, b)), d: normalize(D.dir(w.d, b)), len: w.len * D.scaleOf(b) }; });
  return { pieces, skeleton: skel, joints: skel.joints ?? null, whiskers };
}
// the moves from the reference dog's rest to another skeleton's, per bone (both made by dogSkeleton)
function restDeform(ref, skel) {
  const RT = createRig(ref), RN = createRig(skel), sc = (skel.proportions?.height ?? DOG_PROPORTIONS.height) / DOG_PROPORTIONS.height, pr = { ...DOG_PROPORTIONS, ...(skel.proportions ?? {}) };
  const per = RT.bones.map((bt, i) => {
    const bn = RN.bones[i], name = bt.name;
    let along = bn.length / Math.max(1e-9, bt.length), across = sc;
    if (/^(root|spine|chest|neck)/.test(name)) across = sc * pr.girth;
    else if (/^(scap|humerus|fore|pastern|paw|thigh|shin|meta|hpaw)/.test(name)) across = sc * pr.bone;
    else if (/^(head|jaw|tongue)/.test(name)) across = sc * pr.head;
    else if (/^(eye|lid)/.test(name)) { across = sc * pr.head; along = across; }
    else if (/^ear/.test(name)) across = sc * Math.sqrt(pr.ears?.length ?? 1);
    else if (/^tail/.test(name)) across = sc * (1 + (pr.girth - 1) * 0.5);
    return { Rt: bt.restRot, Rti: qconj(bt.restRot), Rn: bn.restRot, Th: bt.head, Nh: bn.head, S: [across, along, across] };
  });
  const loc = (b, v) => qrot(per[b].Rti, v);
  return {
    point: (p, b) => { const B = per[b], l = loc(b, sub(p, B.Th)); return add(B.Nh, qrot(B.Rn, [l[0] * B.S[0], l[1] * B.S[1], l[2] * B.S[2]])); },
    dir: (d, b) => { const B = per[b], l = loc(b, d); return qrot(B.Rn, [l[0] * B.S[0], l[1] * B.S[1], l[2] * B.S[2]]); },
    normal: (n, b) => { const B = per[b], l = loc(b, n); return qrot(B.Rn, [l[0] / B.S[0], l[1] / B.S[1], l[2] / B.S[2]]); },
    scaleOf: b => Math.cbrt(per[b].S[0] * per[b].S[1] * per[b].S[2]),
  };
}
// how much the skin rises and falls with the breath: the ribs' sides and floor most, the belly and the flank less,
// nothing along the spine, the legs and the neck
function breathMask(p, n) {
  const [x, y, z] = p;
  const ribs = sm(0.28, 0.12, Math.abs(z - 0.03)) * sm(0.56, 0.48, y) * sm(0.24, 0.3, y);
  const belly = sm(0.2, 0.06, Math.abs(z + 0.1)) * sm(0.46, 0.4, y) * sm(0.3, 0.34, y) * 0.8;
  return clamp(Math.max(ribs, belly) * sm(0.0, 0.4, Math.abs(n[0]) + Math.max(0, -n[1])), 0, 1);
}

// ---- the fur: strands sampled over the coat (by area and density), in random order
export function dogFur(body, { count = 120000, seed = 7, whiskers = true, tip = null } = {}) {
  const head = body.skeleton.bones.findIndex(x => x.name === 'head'), jaw = body.skeleton.bones.findIndex(x => x.name === 'jaw');
  const rnd = seededRandom(seed + 1);
  const extra = whiskers ? (body.whiskers ?? []).map(w => {
    const col = rnd() < 0.7 ? [0.02, 0.016, 0.014] : [0.45, 0.4, 0.33];
    return { p: w.p, n: w.n, d: w.d, length: w.len, lift: 0, width: 0.00022, root: col, tip: col.map(x => x * 1.3), bones: [w.chin ? jaw : head], weights: [1], kind: 1 };
  }) : [];
  // (a dog's coat: hairs a little over half a millimetre wide as drawn (each strand a few real hairs), gathered into locks
  // about a centimetre across)
  return furRoots(body.pieces.filter(p => p.hair), { count, seed, extra, tip, width: { min: 0.00036, max: 0.0008, perLength: 0.012 }, clump: { size: 0.0085, pull: 0.75, shade: 0.24 } });
}
// where the whiskers grow (the mystacial pad on each side of the muzzle in four rows, a few over each eye, a tuft under
// the chin): position, the skin's normal, the way they point, how long, the lift
function whiskerRoots() {
  const out = [], rnd = seededRandom(91);
  for (const sg of [1, -1]) {
    for (let row = 0; row < 4; row++) for (let i = 0; i < 5; i++) {
      const z = 0.556 + i * 0.0095 - row * 0.002, y = 0.6915 + row * 0.0045 - i * 0.0006, x = sg * (0.0205 - i * 0.0012 + row * 0.0012);
      const n = normalize([sg, 0.15, 0.25]);
      const d = normalize([sg * (0.55 + rnd() * 0.3), -0.05 + row * 0.07 + (rnd() - 0.5) * 0.12, -0.75 + (rnd() - 0.5) * 0.3]);
      out.push({ p: [x, y, z], n, d, len: 0.045 + 0.025 * rnd() - row * 0.004, lift: 0.0 });
    }
    for (let i = 0; i < 3; i++) out.push({ p: [sg * (0.03 + i * 0.003), 0.757, 0.487 - i * 0.004], n: normalize([sg * 0.5, 0.8, 0.2]), d: normalize([sg * 0.4, 0.75, -0.25 + rnd() * 0.2]), len: 0.03 + 0.012 * rnd(), lift: 0 });
    out.push({ p: [sg * 0.024, 0.705, 0.488], n: normalize([sg, 0, 0]), d: normalize([sg * 0.7, 0.1, -0.6]), len: 0.032, lift: 0 });
  }
  for (let i = 0; i < 4; i++) out.push({ p: [(i - 1.5) * 0.004, 0.664, 0.548 + (i % 2) * 0.004], n: [0, -1, 0], d: normalize([(i - 1.5) * 0.3, -0.85, 0.35]), len: 0.022 + 0.01 * rnd(), lift: 0, chin: true });
  return out;
}

export const poseFromFrames = qPoseFromFrames;
export const frameXY = qFrameXY;

// ---- the dog's motion: its roles for daedala/character/quadruped, its gaits from dogs' own (a lateral-sequence walk,
// duty about two thirds; a trot in diagonal pairs, the hind landing a moment after its fore, duty about a half, near two
// strides a second), its postures (standing square; sitting with its haunches down, hocks flat and forelegs straight;
// lying on its chest, elbows down, forearms forward, hindquarters rolled a little onto a hip), how it changes between
// them (lying down front first, then the hind end; up from lying front first; up from a sit hind end first, the forepaws
// staying where they are) and its habits (breathing, panting, licking its lips, tilting its head, its ears and tail by
// mood, a dozing dog's twitches and sighs). Sizes scale with the dog (its pelvis' height standing).
export function dogMotionSpec(rig, { habits = {} } = {}) {
  const k = rig.bones[rig.index.get('root')].head[1] / 0.505, S = v => v * k;
  const sides = f => ({ L: f('L'), R: f('R') });
  return {
    roles: {
      trunk: ['root', 'spine1', 'spine2', 'chest'], neck: ['neck', 'neck1'], head: 'head', jaw: 'jaw', tongue: ['tongue', 'tongue1', 'tongue2', 'tongue3'],
      tail: ['tail0', 'tail1', 'tail2', 'tail3', 'tail4', 'tail5'], ears: sides(s => [`ear${s}`, `ear${s}1`]), eyes: sides(s => `eye${s}`),
      lids: { upper: sides(s => `lidU${s}`), lower: sides(s => `lidL${s}`) },
      legs: { LF: ['scapL', 'humerusL', 'foreL', 'pasternL', 'pawL'], RF: ['scapR', 'humerusR', 'foreR', 'pasternR', 'pawR'], LH: ['thighL', 'shinL', 'metaL', 'hpawL'], RH: ['thighR', 'shinR', 'metaR', 'hpawR'] },
    },
    gaits: {
      walk: { offsets: { LH: 0, LF: 0.25, RH: 0.5, RF: 0.75 }, duty: v => clamp(0.74 - 0.08 * v, 0.6, 0.74), freq: v => (0.95 + 0.45 * v) / Math.sqrt(k), lift: S(0.05), bob: S(0.005), bobs: 2, roll: 0.03, speed: S(0.85), accel: 1.6, minRate: 1.1, minStep: S(0.03), turnRate: 0.85, turnSteps: 2.4 },
      trot: { offsets: { LF: 0, RH: 0.03, RF: 0.5, LH: 0.53 }, duty: v => clamp(0.6 - 0.05 * v / k, 0.42, 0.58), freq: v => (1.9 + 0.2 * v / k) / Math.sqrt(k), lift: S(0.075), bob: S(0.011), bobs: 2, roll: 0.012, pitch: -0.02, neck: -0.12, speed: S(1.5), accel: 3.2, minRate: 1.4, minStep: S(0.03) },
    },
    postures: {
      stand: { height: S(0.505), pitch: [0, 0, 0, 0], neck: [0, 0], head: 0, feet: { fore: { rest: true, u: [0, 0.94, -0.34], toe: [0, -0.42, 0.91], pole: [0, -0.3, -1] }, hind: { rest: true, u: [0, 0.956, -0.29], toe: [0, -0.45, 0.89], pole: [0, 0.2, 1] } } },
      sit: { height: S(0.19), pitch: [0.9, 0.74, 0.56, 0.3], neck: [0.1, 0.02], head: 0.05, tailLift: -0.35,
        feet: { fore: { x: S(0.066), z: S(0.01), u: [0, 1, -0.3], toe: [0, -0.35, 0.94], pole: [0, -0.2, -1] }, hind: { x: S(0.102), z: S(0.17), y: S(0.03), u: [0.05, 0.1, -1], toe: [0.05, -0.2, 1], pole: [0.75, 0.35, 1] } } },
      // (on its chest, its hindquarters rolled onto the right hip: the right hind folded under it, its paw forward by the
      // belly; the left hind out to the side, its stifle forward, its paw beside the elbow; the tail curled round)
      lie: { height: S(0.175), pitch: [0.07, 0.1, 0.08, -0.02], roll: 0.26, neck: [-0.32, -0.28], head: 0.08, tailLift: -0.7, tailCurl: 0.34,
        feet: { fore: { x: S(0.07), z: S(0.27), y: S(0.026), u: [0, 0.1, -1], toe: [0, -0.2, 1], pole: [0, -1, -0.2], scap: 0.25 },
          hind: { x: S(0.13), z: S(0.2), y: S(0.03), u: [0.12, 0.06, -1], toe: [0.15, -0.2, 1], pole: [0.65, -0.15, 1],
            L: { x: S(0.2), z: S(0.06), u: [0.45, 0.05, -1], toe: [0.35, -0.2, 1], pole: [1, -0.45, 0.35] },
            R: { x: S(0.05), z: S(0.21), u: [0.3, 0.04, -1], toe: [-0.1, -0.2, 1], pole: [0.15, -0.35, 1] } } } },
    },
    transitions: { 'sit-stand': 0.85, 'stand-sit': 1.1, 'stand-lie': 2.6, 'lie-stand': 1.7, 'sit-lie': 2, 'lie-sit': 1.3 },
    anchors: { 'sit-stand': 'paws', 'stand-sit': 'paws', 'stand-lie': 'pelvis', 'lie-stand': 'pelvis' },
    // the order of a change: which part moves when (0..1 of its time)
    sequences: {
      'stand-lie': { fore: [0, 0.5], hind: [0.42, 1], trunkBones: [[0.42, 1], [0.3, 0.9], [0.12, 0.7], [0, 0.55]], height: [0.42, 1], foreStep: [0.02, 0.48], hindStep: [0.45, 0.95], place: [0.4, 1], bow: { at: [0.02, 0.95], pitch: -0.42 } },
      'lie-stand': { fore: [0, 0.5], hind: [0.38, 1], trunkBones: [[0.38, 1], [0.25, 0.85], [0.08, 0.6], [0, 0.5]], height: [0.38, 1], foreStep: [0.05, 0.5], hindStep: [0.4, 0.92], place: [0.3, 1], bow: { at: [0.02, 0.9], pitch: 0.35 } },
      'sit-stand': { fore: [0.2, 0.9], hind: [0, 0.8], trunkBones: [[0, 0.8], [0, 0.85], [0.05, 0.9], [0.1, 0.95]], height: [0, 0.8], hindStep: [0.55, 1], place: [0, 0.85] },
      'stand-sit': { fore: [0, 0.8], hind: [0.1, 1], trunkBones: [[0.1, 1], [0.08, 0.95], [0.05, 0.9], [0, 0.85]], height: [0.1, 1], hindStep: [0, 0.45], place: [0.1, 1] },
    },
    reach: S(0.9), circleRadius: S(0.36), turnRadius: S(0.3),
    look: { yaw: 1.35, up: 0.75, down: -0.95 },
    lidTravel: LID_TRAVEL,
    habits: {
      breathsAwake: 24, breathsAsleep: 15, pantRate: 3.3, pantJaw: 0.24, blinkEvery: 4.5, settle: 16,
      pant: { eager: 0.7, begging: 0.85, content: 0.3, sleepy: 0 },
      lickEvery: 9, tiltEvery: 22, glanceEvery: 3, earEvery: 6, pawLiftEvery: 26, twitchEvery: 18, sighEvery: 70,
      wag: { eager: { amp: 0.3, rate: 2, bouts: 0.55 }, begging: { amp: 0.48, rate: 2.4, bouts: 0.75 }, content: { amp: 0.17, rate: 1.4, bouts: 0.35 }, sleepy: { amp: 0.04, rate: 0.8, bouts: 0.1 } },
      ears: { eager: { fwd: 0.12, out: 0.0 }, begging: { fwd: 0.18, out: -0.05 }, content: { fwd: -0.06, out: 0.16 }, sleepy: { fwd: -0.45, out: 0.4 } }, earsAsleep: { fwd: -0.85, out: 0.75, tip: -0.45 },
      tailCarriage: { eager: 0.95, begging: 0.9, content: 1.1, sleepy: 1.2 }, tailCurl: 0.1,
      earGive: 0.07, earTwitchEvery: 5,
      ...habits,
    },
  };
}
// the dog's motion for a rig made from dogSkeleton: daedala/character/quadruped with the dog's parameters
export function createDogMotion(rig, opts = {}) { return createQuadruped(rig, dogMotionSpec(rig, opts)); }
