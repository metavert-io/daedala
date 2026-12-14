// Characters (face): blinks come about fifteen a minute and last about a quarter second; speech makes syllables at about
// four and a half a second, each an open, wide, round or closed shape, and nothing when silent; the controls are all
// within 0..1 and the same for the same time and seed; the expression units they weigh are MakeHuman's; the jaw and the
// lids posed as bones read back from a clip's local quaternions as they were set; landmarks come from the face bones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRig, ROLES_MAKEHUMAN, humanoidSkeleton, restPose, localQuats } from '../../src/character/rig.js';
import { FACE_CONTROLS, FACE_UNITS, UNIT_NAMES, faceAt, blinkAt, visemeAt, applyFace, unitWeights, faceFromBones, faceLandmarks } from '../../src/character/face.js';

test('blinks: about 15 a minute, each about a quarter second, deterministic', () => {
  let blinks = 0, on = false, closedFrames = 0;
  for (let t = 0; t < 600; t += 1 / 120) {
    const b = blinkAt(t, 3).L;
    if (b > 0.9 && !on) { blinks++; on = true; } else if (b < 0.2) on = false;
    if (b > 0.5) closedFrames++;
  }
  const perMin = blinks / 10;
  assert.ok(perMin > 11 && perMin < 22, `blinks per minute ${perMin}`);
  const meanHalfClosed = closedFrames / 120 / blinks;
  assert.ok(meanHalfClosed > 0.06 && meanHalfClosed < 0.25, `time half closed per blink ${meanHalfClosed}`);
  assert.deepEqual(blinkAt(123.456, 3), blinkAt(123.456, 3));
});

test('speech: syllables at about 4.5 a second in shapes; silence is still', () => {
  const kinds = { open: 0, wide: 0, round: 0, press: 0 };
  let peaks = 0, prev = 0, rising = false;
  for (let t = 0; t < 60; t += 1 / 240) {
    const v = visemeAt(t, 5, 1), s = v.open + v.wide + v.round + v.press;
    for (const k of Object.keys(kinds)) if (v[k] > 0.3) kinds[k]++;
    if (s > prev) rising = true; else if (rising && s < prev && prev > 0.2) { peaks++; rising = false; }
    prev = s;
    for (const x of Object.values(v)) assert.ok(x >= 0 && x <= 1);
  }
  const rate = peaks / 60;
  assert.ok(rate > 2.5 && rate < 5.5, `syllables a second (phrases with pauses) ${rate}`);
  for (const [k, n] of Object.entries(kinds)) assert.ok(n > 0, `${k} used`);
  assert.deepEqual(visemeAt(12.3, 5, 0), { open: 0, wide: 0, round: 0, press: 0, jaw: 0 });
});

test('controls are in range, weigh MakeHuman expression units, and yawns and squints show', () => {
  for (const cues of [{}, { talking: 1 }, { listening: 1, mood: 0.5 }, { squint: 1 }, { yawn: 1 }, { chew: 1 }, { blow: 1 }]) {
    for (let t = 0; t < 30; t += 0.37) {
      const c = faceAt(t, 2, cues);
      for (const k of FACE_CONTROLS) if (k !== 'jaw') assert.ok(c[k] >= 0 && c[k] <= 1, `${k} ${c[k]}`);
      for (const [u, w] of Object.entries(unitWeights(c))) { assert.ok(UNIT_NAMES.includes(u)); assert.ok(w >= 0 && w <= 1); }
    }
  }
  assert.ok(faceAt(3, 1, { yawn: 1 }).jaw > 0.3 && faceAt(3, 1, { squint: 1 }).squint === 1);
  for (const list of Object.values(FACE_UNITS)) for (const [u] of list) assert.match(u, /^(eye|eyebrows|mouth|nose)-/);
});

test('the jaw and the lids as bones, read back from a clip', () => {
  const rig = createRig(humanoidSkeleton({ height: 1.75 }), { roles: ROLES_MAKEHUMAN });
  const pose = restPose(rig);
  applyFace(rig, pose, { jaw: 0.12, blinkL: 1, blinkR: 0 });
  const q = new Float32Array(rig.count * 4); localQuats(rig, pose).forEach((v, i) => q.set(v, i * 4));
  const c = faceFromBones(rig, q, 1, 1, {});
  assert.ok(Math.abs(c.jaw - 0.12) < 0.005, `jaw ${c.jaw}`);
  assert.ok(c.blinkL > 0.95 && c.blinkR < 0.05, `lids ${c.blinkL} ${c.blinkR}`);
  // (a closed jaw at rest presses the lips together)
  const pose0 = restPose(rig); applyFace(rig, pose0, { jaw: 0.015 });
  const q0 = new Float32Array(rig.count * 4); localQuats(rig, pose0).forEach((v, i) => q0.set(v, i * 4));
  assert.ok(faceFromBones(rig, q0, 1, 1, {}).press > 0.3);
});

test('landmarks from the face bones and the mesh', () => {
  const bones = [{ name: 'eye.L', head: [0.032, 1.64, 0.1] }, { name: 'eye.R', head: [-0.032, 1.64, 0.1] }, { name: 'oris05', head: [0, 1.58, 0.13], tail: [0, 1.575, 0.135] }];
  const pts = [[0, 1.6, 0.15], [0, 1.62, 0.13], [0, 1.575, 0.14], [0.085, 1.62, 0.02], [-0.085, 1.62, 0.02], [0, 1.53, 0.12]].flat();
  const L = faceLandmarks(bones, pts);
  assert.deepEqual(L.nose, [0, 1.6, 0.15]);
  assert.ok(L.mouth[2] === 0.14 && L.earL[0] === 0.085 && L.earR[0] === -0.085);
  assert.ok(L.mouthL[0] > 0 && L.mouthR[0] < 0 && L.brow[1] > L.eyeL[1]);
  assert.equal(faceLandmarks([], pts), null);
});
