// A face that lives: blinks with the lids' own shape, squints against brightness, smoke or heat, smiles and raises its
// brows while talking, mouths open, wide and round shapes as it speaks, yawns, chews. Controls (0..1 each, the jaw in
// radians) as seeded functions of time, turned into a rig's face bones (jaw, lids) and into weights for expression
// morphs (MakeHuman's CC0 expression units). Plain JavaScript, browser-safe, deterministic.
//
//   FACE_CONTROLS                 the controls: blink, blinkL, blinkR, squint, smile, browUp, browInner, browDown, open,
//                                 part, wide, round, press, sneer, jaw, lidsUp (the upper lids raised: a face's own resting
//                                 openness, as a morph; let it go as a blink or a squint closes them). open is the mouth
//                                 opened by a morph, the jaw's drop included (MakeHuman's mouth-open drops the chin about
//                                 35 mm at full weight): for a face whose jaw is not a bone. part is the lips parted
//                                 alone, no jaw: what goes with a jaw that is a bone
//   FACE_UNITS                    each control's expression units (MakeHuman's targets/expression/units/<ethnicity>/
//                                 <unit>.target) and weights; UNIT_NAMES: every unit used
//   faceAt(t, seed, cues) -> controls     cues: { talking 0..1 (speaking now), listening, mood 0..1 (a resting smile),
//                                 squint 0..1 (light, smoke, heat), yawn 0..1 (the yawn's envelope: the jaw wide, the
//                                 eyes narrowed, the brows up), chew 0..1, blow 0..1, effort 0..1, gazeShift 0..1 (a big
//                                 shift of gaze now: a blink often comes with it), lidsUp 0..1 (this face's upper lids
//                                 raised at rest), jaw (rad: the jaw at least this open, a bite say) }
//   blinkAt(t, seed, { rate }) -> { L, R }   eyelid closure 0..1 (a fast close, a slower open; doubles and halves)
//   visemeAt(t, seed, talking) -> { open, wide, round, press, jaw }   mouth shapes for speech, syllable by syllable
//   applyFace(rig, pose, controls)        the jaw and the lids (upper, lower) as bones (rig.roles: jaw, lidUpper, lidLower)
//   unitWeights(controls) -> { unit: weight }   the morphs' weights for the controls
//   faceFromBones(rig, quats, t, seed, cues) -> controls   the controls from a played clip (its jaw and lids, as baked),
//                                 with the morph-only ones (smile, brows, the lips' shapes) added from the cues and time.
//                                 The jaw's opening is the bone's alone (open stays 0, the lips part with it); a jaw
//                                 past speech's range (a yawn, a bite) is not read as syllables
//   faceLandmarks(bones, positions, isFace) -> { eyeL, eyeR, nose, mouth, mouthL, mouthR, chin, earL, earR, brow }
//                                 for shading a face: from a MakeHuman-fitted skeleton's face bones and the mesh
import { fromAngles, jointAngles, limitJoint } from './rig.js';
import { qmul, qconj } from './math.js';

const D2R = Math.PI / 180;
// (speech's jaw: visemeAt opens it to 0.16 rad at the most; past this by SPEECH_PAST it is held open, not speaking)
const SPEECH_JAW = 0.17, SPEECH_PAST = 0.06;
// (a yawn's upper lids at its height: more than half down, the eyes narrowed)
const YAWN_LIDS = 0.55;
const hash = n => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
const noise1 = (t, seed = 0) => { const i = Math.floor(t), f = t - i, u = f * f * (3 - 2 * f); return (hash(i + seed * 101.3) * (1 - u) + hash(i + 1 + seed * 101.3) * u) * 2 - 1; };
const clamp01 = x => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = x => { x = clamp01(x); return x * x * (3 - 2 * x); };

export const FACE_CONTROLS = ['blink', 'blinkL', 'blinkR', 'squint', 'smile', 'browUp', 'browInner', 'browDown', 'open', 'part', 'wide', 'round', 'press', 'sneer', 'jaw', 'lidsUp'];
export const FACE_UNITS = {
  blinkL: [['eye-left-closure', 1]], blinkR: [['eye-right-closure', 1]],
  squint: [['eye-left-slit', 0.75], ['eye-right-slit', 0.75], ['eyebrows-left-down', 0.3], ['eyebrows-right-down', 0.3], ['nose-left-elevation', 0.15], ['nose-right-elevation', 0.15]],
  smile: [['mouth-corner-puller', 0.85], ['eye-left-slit', 0.18], ['eye-right-slit', 0.18], ['mouth-upward-retraction', 0.15]],
  browUp: [['eyebrows-left-up', 0.9], ['eyebrows-right-up', 0.9]],
  browInner: [['eyebrows-left-inner-up', 0.9], ['eyebrows-right-inner-up', 0.9]],
  browDown: [['eyebrows-left-down', 0.8], ['eyebrows-right-down', 0.8]],
  open: [['mouth-open', 0.7], ['mouth-parling', 0.3]],
  part: [['mouth-parling', 1]],
  wide: [['mouth-retraction', 0.8]],
  round: [['mouth-pursing', 0.6], ['mouth-protusion', 0.5]],
  press: [['mouth-compression', 0.9]],
  sneer: [['nose-left-elevation', 0.6], ['nose-right-elevation', 0.6], ['nose-compression', 0.4]],
  lidsUp: [['eye-left-opened-up', 1], ['eye-right-opened-up', 1]],
};
export const UNIT_NAMES = [...new Set(Object.values(FACE_UNITS).flat().map(([u]) => u))].sort();
export function unitWeights(c) {
  const w = {};
  for (const [k, list] of Object.entries(FACE_UNITS)) {
    const v = k === 'blinkL' ? Math.max(c.blinkL ?? 0, c.blink ?? 0) : k === 'blinkR' ? Math.max(c.blinkR ?? 0, c.blink ?? 0) : (c[k] ?? 0);
    if (!v) continue;
    for (const [u, s] of list) w[u] = Math.min(1, (w[u] ?? 0) + v * s);
  }
  return w;
}

// ---------------------------------------------------------------------------------------------- blinks
// about 15 a minute at rest (more while talking, fewer while concentrating), each 0.25 s or so: the lid closes in about
// 80 ms and opens over 170; one in eight a double blink, one in six only half way
export function blinkAt(t, seed = 1, { rate = 15 } = {}) {
  const mean = 60 / Math.max(2, rate);
  // (blink times: a jittered grid, so any t finds its last blink without history)
  const cell = Math.floor(t / mean);
  let close = 0;
  for (let k = cell - 1; k <= cell; k++) {
    const t0 = (k + 0.15 + 0.7 * hash(k * 3.1 + seed * 17.3)) * mean, dbl = hash(k * 5.7 + seed) < 0.125, part = hash(k * 9.1 + seed * 3) < 0.16 ? 0.55 : 1;
    for (const off of dbl ? [0, 0.32] : [0]) {
      const x = t - t0 - off;
      if (x < 0 || x > 0.26) continue;
      close = Math.max(close, part * (x < 0.08 ? smooth(x / 0.08) : 1 - smooth((x - 0.08) / 0.18)));
    }
  }
  // (the two lids a frame or so apart, now and then)
  const lag = 0.012 * (hash(Math.floor(t / mean) + seed * 7) - 0.5);
  void lag;
  return { L: close, R: close };
}

// ---------------------------------------------------------------------------------------------- speech
// syllables at about 4.5 a second in phrases of one to three seconds with pauses; each syllable an open, a wide (ee), a
// round (oo) or a closed (m, b, p) shape, the jaw opening with it
export function visemeAt(t, seed = 1, talking = 1) {
  if (talking <= 0) return { open: 0, wide: 0, round: 0, press: 0, jaw: 0 };
  const rate = 4.4 + 0.6 * hash(seed * 3.3), x = t * rate + seed * 0.37, k = Math.floor(x), f = x - k;
  // phrases: on for most syllables, a pause now and then
  const phrase = noise1(t * 0.45, seed + 11) > -0.55 ? 1 : 0;
  const kind = hash(k * 1.7 + seed * 13.1), env = Math.sin(Math.PI * f) * phrase * talking;
  const amp = 0.55 + 0.45 * hash(k * 2.9 + seed);
  const o = { open: 0, wide: 0, round: 0, press: 0, jaw: 0 };
  if (kind < 0.14) o.press = env;                               // m, b, p
  else if (kind < 0.38) { o.wide = env * amp; o.open = env * amp * 0.35; }    // ee, eh
  else if (kind < 0.55) { o.round = env * amp; o.open = env * amp * 0.3; }    // oo, oh, w
  else o.open = env * amp;                                       // ah
  o.jaw = (o.open * 0.16 + o.wide * 0.05 + o.round * 0.06) * (1 - o.press);
  return o;
}

// ---------------------------------------------------------------------------------------------- the whole face
export function faceAt(t, seed = 1, cues = {}) {
  const { talking = 0, listening = 0, mood = 0.1, squint = 0, yawn = 0, chew = 0, blow = 0, effort = 0, gazeShift = 0 } = cues;
  const b = blinkAt(t, seed, { rate: 15 + 6 * talking - 5 * effort + 20 * gazeShift });
  const v = visemeAt(t, seed, talking);
  const c = { blink: 0, blinkL: b.L, blinkR: b.R, squint: 0, smile: 0, browUp: 0, browInner: 0, browDown: 0, open: v.open, part: 0, wide: v.wide, round: v.round, press: Math.max(v.press, 0.45 * (1 - Math.min(1, v.open * 3))), sneer: 0, jaw: v.jaw };
  // smiles: a resting one by mood, more while talking or listening, coming and going over a few seconds
  const sm = Math.max(0, noise1(t * 0.18, seed + 5)) * (0.25 + 0.5 * Math.max(talking, listening * 0.7)) + mood * 0.3;
  c.smile = clamp01(sm);
  // brows: raised on stressed words, a little inner lift listening, down with effort
  c.browUp = clamp01(talking * Math.max(0, noise1(t * 1.3, seed + 7) - 0.2) * 0.9 + listening * 0.1);
  c.browInner = clamp01(listening * Math.max(0, noise1(t * 0.3, seed + 9)) * 0.4);
  c.browDown = clamp01(effort * 0.5 + squint * 0.35);
  // squinting: against bright light, smoke or the fire's heat
  c.squint = clamp01(squint);
  c.sneer = clamp01(squint * 0.25);
  // a yawn: the jaw wide, the eyes narrowed (squeezed, the upper lids more than half down at its height), the brows up
  if (yawn > 0) {
    c.jaw = Math.max(c.jaw, yawn * 0.42); c.open = Math.max(c.open, yawn * 0.9); c.round = Math.max(c.round, yawn * 0.3); c.squint = Math.max(c.squint, yawn * 0.6); c.browUp = Math.max(c.browUp, yawn * 0.5); c.smile *= 1 - yawn;
    c.blinkL = Math.max(c.blinkL, yawn * YAWN_LIDS); c.blinkR = Math.max(c.blinkR, yawn * YAWN_LIDS);
  }
  // chewing: the jaw working, the lips closed over it
  if (chew > 0) { const ch = Math.max(0, Math.sin(t * 2 * Math.PI * 1.6)); c.jaw = Math.max(c.jaw, chew * ch * 0.09); c.press = Math.max(c.press, chew * (1 - ch) * 0.5); }
  // blowing: lips rounded and pushed out
  if (blow > 0) { c.round = Math.max(c.round, blow); c.jaw = Math.max(c.jaw, blow * 0.04); c.squint = Math.max(c.squint, blow * 0.5); }
  // a jaw held open (a bite): at least as open as asked, the rest as it is
  if (cues.jaw > 0) c.jaw = Math.max(c.jaw, cues.jaw);
  // the lids' own resting openness, let go as they close
  c.lidsUp = clamp01((cues.lidsUp ?? 0) * (1 - Math.max(c.blinkL, c.blinkR, c.squint)));
  return c;
}

// the jaw and the lids as bones: the upper lid closes over the eye (its shape: most of the travel at the middle), the
// lower lid rises a little when squinting or smiling
export function applyFace(rig, pose, c) {
  const R = rig.roles;
  for (const s of ['L', 'R']) {
    const bl = Math.max(c.blink ?? 0, c[`blink${s}`] ?? 0), sq = Math.max(c.squint ?? 0, (c.smile ?? 0) * 0.3);
    // (within the lids' and the jaw's limits: a blink while squinting closes no further than a blink)
    if (R.lidUpper?.[s] >= 0) pose.d[R.lidUpper[s]] = limitJoint(rig, R.lidUpper[s], fromAngles(rig, R.lidUpper[s], { flex: (bl * 26 + sq * 7 * (1 - bl)) * D2R }));
    if (R.lidLower?.[s] >= 0) pose.d[R.lidLower[s]] = limitJoint(rig, R.lidLower[s], fromAngles(rig, R.lidLower[s], { flex: (bl * 5 + sq * 6) * D2R }));
  }
  if (R.jaw >= 0) pose.d[R.jaw] = limitJoint(rig, R.jaw, fromAngles(rig, R.jaw, { flex: Math.max(0.015, c.jaw ?? 0) }));
}
// the controls from a clip as it plays (three.js local quaternions, flat): the jaw and lids as they were baked, the mouth
// shapes keyed to the jaw's opening (a jaw that works is speech), the rest from the cues and time
const _q = [0, 0, 0, 1];
export function faceFromBones(rig, quats, t, seed = 1, cues = {}) {
  const R = rig.roles, ang = i => { const b = rig.bones[i]; _q[0] = quats[i * 4]; _q[1] = quats[i * 4 + 1]; _q[2] = quats[i * 4 + 2]; _q[3] = quats[i * 4 + 3];
    // (local = restLocal * d: back to d)
    const d = b.parent < 0 ? _q.slice() : qmul(qconj(b.restLocalRot), _q);
    return jointAngles(rig, i, d).flex; };
  const jaw = R.jaw >= 0 ? ang(R.jaw) : 0;
  const lid = s => (R.lidUpper?.[s] >= 0 ? clamp01(ang(R.lidUpper[s]) / (24 * D2R)) : 0);
  // (how much the jaw's opening is still speech's: past what syllables open it to, it is a yawn or a bite, held open, and
  // the lips' shapes no longer come and go with the syllables)
  const sp = 1 - clamp01((jaw - SPEECH_JAW) / SPEECH_PAST);
  // speech: the baked jaw opening past rest means a syllable; its shape from the syllable's own hash
  const talking = clamp01(cues.talking ?? (jaw > 0.035 ? (jaw - 0.035) / 0.03 : 0) * sp);
  const c = faceAt(t, seed, { ...cues, talking: cues.talking ?? talking });
  const open = clamp01((jaw - 0.02) / 0.12);
  // (the baked jaw governs: the lips' shapes scaled to how open it is: a syllable's within speech's range, past it parted
  // wide and a little rounded)
  const v = visemeAt(t, seed, 1), tot = v.open + v.wide + v.round + 1e-6;
  if (cues.talking == null) { c.open = open * (sp * (v.open / tot + 0.2) + (1 - sp)); c.wide = open * sp * v.wide / tot; c.round = open * (sp * v.round / tot + (1 - sp) * 0.25); c.press = jaw < 0.03 && talking > 0 ? v.press : 0; }
  else c.open = Math.max(c.open, open * 0.8);
  // (a jaw that is a bone opens the mouth as far as the bone has it: the open morph drops the jaw in the mesh as far again
  // (MakeHuman's mouth-open, about 35 mm at the chin), and drawn over the bone a syllable gaped 30-45 mm and a yawn went
  // past what a jaw can do. The lips part with the bone instead)
  if (R.jaw >= 0) { c.part = clamp01(Math.max(c.part, c.open)); c.open = 0; }
  c.jaw = jaw; c.blinkL = lid('L'); c.blinkR = lid('R');
  c.lidsUp = clamp01((cues.lidsUp ?? 0) * (1 - Math.max(c.blinkL, c.blinkR, c.squint ?? 0) * 1.5));
  // (at rest the lips meet: a light press, less as the jaw opens)
  c.press = Math.max(c.press, 0.45 * (1 - clamp01(open * 3)) * (1 - (c.round ?? 0)));
  return c;
}

// ---------------------------------------------------------------------------------------------- landmarks
// where a face's features are, in the mesh's rest space: from a MakeHuman-fitted skeleton's face bones (eyes, lips,
// jaw) and the mesh near them (the nose's tip, the ears' outer edges). bones: [{ name, head, tail }]; positions: flat
// [x, y, z]; isFace(i): which vertices count (e.g. the body's own, not its helpers)
export function faceLandmarks(bones, positions, isFace = () => true) {
  const by = n => bones.find(b => b.name === n);
  const eyeL = by('eye.L')?.head, eyeR = by('eye.R')?.head;
  if (!eyeL || !eyeR) return null;
  const mid = [(eyeL[0] + eyeR[0]) / 2, (eyeL[1] + eyeR[1]) / 2, (eyeL[2] + eyeR[2]) / 2], half = Math.abs(eyeL[0] - eyeR[0]) / 2;
  const n = positions.length / 3;
  let nose = null, earL = null, earR = null, front = -Infinity, mouthZ = -Infinity, chin = null;
  const oris = by('oris05')?.tail ?? by('oris01')?.tail ?? [mid[0], mid[1] - 0.07, mid[2] + 0.03];
  for (let i = 0; i < n; i++) {
    if (!isFace(i)) continue;
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    if (Math.abs(x - mid[0]) < 0.006 && y < mid[1] - 0.01 && y > mid[1] - 0.075 && z > front) { front = z; nose = [x, y, z]; }
    if (Math.abs(x - mid[0]) < 0.006 && Math.abs(y - oris[1]) < 0.012 && z > mouthZ) mouthZ = z;
    if (y > mid[1] - 0.06 && y < mid[1] + 0.02 && z < mid[2] - 0.04 && z > mid[2] - 0.15) {
      if (x - mid[0] > 0.055 && (!earL || x > earL[0])) earL = [x, y, z];
      if (mid[0] - x > 0.055 && (!earR || x < earR[0])) earR = [x, y, z];
    }
    if (Math.abs(x - mid[0]) < 0.008 && z > mid[2] - 0.03 && y < oris[1] - 0.02 && y > oris[1] - 0.09 && (!chin || z + (oris[1] - y) * 0.2 > chin[2] + (oris[1] - chin[1]) * 0.2)) chin = [x, y, z];
  }
  const mouth = [mid[0], oris[1], Number.isFinite(mouthZ) ? mouthZ : oris[2]];
  const mw = half * 0.82;
  return {
    eyeL, eyeR, mid, half, nose: nose ?? [mid[0], mid[1] - 0.045, mid[2] + 0.04], mouth, mouthL: [mid[0] + mw, mouth[1] + 0.002, mouth[2] - 0.012], mouthR: [mid[0] - mw, mouth[1] + 0.002, mouth[2] - 0.012],
    chin: chin ?? [mid[0], mouth[1] - 0.045, mouth[2] - 0.01], earL: earL ?? [mid[0] + 0.075, mid[1] - 0.02, mid[2] - 0.09], earR: earR ?? [mid[0] - 0.075, mid[1] - 0.02, mid[2] - 0.09],
    brow: [mid[0], mid[1] + 0.022, mid[2] + 0.012],
  };
}
void noise1;
