// character/dog breeds: every breed built from its proportions measures what the breed should (its silhouettes' and
// joints' landmarks within each target's tolerance), so a preset cannot drift; a mix lands between its parents; overrides
// apply on top; the new proportions are the reference's own unless set; ears fold forward or drop beside the head and the
// tail curls over the back as asked; the coats' patterns have soft edges (a mask with no line).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOG_BREEDS, DOG_JOINTS, DOG_PROPORTIONS, MEASURES, dogBreed, dogBody, dogSkeleton, dogJointsFor, dogMeasure, dogProportions, dogCoatPattern, dogSilhouette, earFoldAt, dogMotionSpec } from '../../src/character/dog.js';
import { createRig } from '../../src/character/rig.js';

const built = new Map();
const measure = spec => { const k = JSON.stringify(spec); if (!built.has(k)) { const B = dogBreed(spec); const body = dogBody(dogSkeleton(B.proportions), { detail: 0, coat: B.coat }); built.set(k, { B, body, M: dogMeasure(body) }); } return built.get(k); };

for (const name of Object.keys(DOG_BREEDS)) {
  test(`breed ${name}: measures as the breed should (${DOG_BREEDS[name].standard})`, () => {
    const { B, M } = measure(name);
    assert.ok(Object.keys(B.targets).length >= 7, 'enough targets');
    for (const [k, [v, tol]] of Object.entries(B.targets)) {
      assert.ok(MEASURES.includes(k), k);
      assert.ok(Math.abs(M[k] - v) <= tol, `${name} ${k} ${M[k]} not within ${v} +- ${tol}`);
    }
  });
}

test('the breeds differ where they should: ears erect, folded or dropped; the tail hanging, held out or curled over the back', () => {
  const g = measure('german-shepherd').M, l = measure('labrador').M, b = measure('border-collie').M, h = measure('husky').M;
  assert.ok(g.earTip > 0.5 && h.earTip > 0.4, 'erect ears stand well over the skull');
  assert.ok(b.earTip > 0 && b.earTip < g.earTip - 0.25, 'a semi-erect ear stands, its tip folded down');
  assert.ok(l.earTip < -0.3, 'a dropped ear hangs below the skull');
  assert.ok(g.tailTip < -0.5 && l.tailTip > g.tailTip + 0.3, 'the shepherd\'s tail hangs; the retriever\'s is held out');
  assert.ok(h.tailForward > 0.05 && h.tailTip > 0.2, 'the husky\'s tail curls up and over its back');
  assert.ok(l.skullWidth > g.skullWidth + 0.05, 'the retriever\'s skull is broader');
});

test('a mix lands between its parents', () => {
  const a = measure('german-shepherd').M, b = measure('labrador').M, m = measure({ mix: { 'german-shepherd': 0.5, labrador: 0.5 } });
  assert.deepEqual(m.B.breeds, { 'german-shepherd': 0.5, labrador: 0.5 });
  for (const k of ['withers', 'trunk', 'chest', 'head', 'skullWidth', 'earTip', 'tailTip', 'neckCarriage']) {
    const lo = Math.min(a[k], b[k]), hi = Math.max(a[k], b[k]), slack = 0.1 * (hi - lo) + 0.01 * Math.abs(hi);
    assert.ok(m.M[k] >= lo - slack && m.M[k] <= hi + slack, `${k}: ${m.M[k]} between ${a[k]} and ${b[k]}`);
  }
  // (the parameters themselves blended by weight)
  const p = dogBreed({ mix: { 'german-shepherd': 3, labrador: 1 } }).proportions, G = DOG_BREEDS['german-shepherd'].proportions, L = DOG_BREEDS.labrador.proportions;
  assert.ok(Math.abs(p.skull - (0.75 * G.skull + 0.25 * L.skull)) < 1e-9 && Math.abs(p.ears.fold - 0.25) < 1e-9 && p.ears.type === 'semi');
  assert.throws(() => dogBreed('wolfhound'), /no breed/);
});

test('overrides apply over a breed or a mix, nested keys kept', () => {
  const B = dogBreed('german-shepherd', { neck: { carriage: 40 }, hair: 0.8, coat: { mask: { amount: 0.5 } } });
  assert.equal(B.proportions.neck.carriage, 40);
  assert.equal(B.proportions.neck.girth, DOG_BREEDS['german-shepherd'].proportions.neck.girth);
  assert.equal(B.hair, 0.8); assert.equal(B.coatSpec.mask.amount, 0.5); assert.equal(B.coatSpec.mask.reach, 1);
});

test('the new proportions are the reference\'s own unless set; the neck turns about its base with the head level', () => {
  const P = dogProportions({});
  assert.equal(P.skull, 1); assert.equal(P.neck.carriage, null); assert.equal(P.ears.fold, 0); assert.deepEqual(P.tail, { length: 1, girth: 1, carriage: 0, curl: 0 });
  assert.equal(dogProportions({ tail: 1.2 }).tail.length, 1.2);
  const J = dogJointsFor({ neck: { carriage: 40 } }), d = (a, b) => [0, 1, 2].map(i => a[i] - b[i]);
  const ang = Math.atan2(J.head[1] - J.neck[1], J.head[2] - J.neck[2]) * 180 / Math.PI;
  assert.ok(Math.abs(ang - 40) < 1e-6, `carried at ${ang}`);
  const h0 = d(DOG_JOINTS.snout, DOG_JOINTS.head), h1 = d(J.snout, J.head);
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(h0[i] - h1[i]) < 1e-9, 'the head moved, not turned');
  assert.equal(DOG_PROPORTIONS.height, 0.58);
});

test('ears: folded forward at their tips, or dropped beside the head; their weights still sum to one', () => {
  const e = earFoldAt(0), s = earFoldAt(0.5), d = earFoldAt(1);
  assert.ok(e.d2[1] > 0.9 && s.d2[1] < 0 && s.d2[2] > 0.8, 'semi: the tip turned forward and down');
  assert.ok(d.d1[0] > 0.8 && d.d2[1] < -0.9, 'drop: out from the skull, then hanging');
  const { body } = measure('labrador'), ear = body.pieces.find(p => p.name === 'earL'), J = body.joints;
  let below = 0; for (let v = 0; v < ear.count; v++) if (ear.positions[v * 3 + 1] < J.earL[1] - 0.03) below++;
  assert.ok(below > ear.count * 0.4, 'most of a dropped ear hangs below its base');
  for (let v = 0; v < ear.count; v++) { let w = 0; for (let k = 0; k < 4; k++) w += ear.skinWeight[v * 4 + k]; assert.ok(Math.abs(w - 1) < 1e-5, `weights ${w}`); }
});

test('coats: a mask that fades from the nose to the eyes with no line; patterns by breed', () => {
  const g = dogCoatPattern(DOG_BREEDS['german-shepherd'].coat), lum = c => c[0] * 0.3 + c[1] * 0.6 + c[2] * 0.1;
  // (along the side of the muzzle from under the eye to the nose: dark at the nose, light by the eye, no step)
  let prev = null, maxStep = 0; const a = [];
  for (let z = 0.47; z <= 0.61; z += 0.002) { const c = lum(g([0.024, 0.71, z], [1, 0.2, 0.2], 0)); a.push(c); if (prev !== null) maxStep = Math.max(maxStep, Math.abs(c - prev)); prev = c; }
  assert.ok(a[0] > 4 * a[a.length - 1], 'dark at the nose, light by the eye');
  assert.ok(maxStep < 0.25 * (a[0] - a[a.length - 1]), `a gradual mask (largest step ${(maxStep / (a[0] - a[a.length - 1])).toFixed(2)} of the change)`);
  // (the mask reaches up the bridge between the eyes)
  assert.ok(lum(g([0, 0.755, 0.47], [0, 1, 0.3], 0)) < lum(g([0.03, 0.73, 0.44], [1, 0.3, 0], 0)), 'darker up the bridge than on the cheek');
  const lab = dogCoatPattern(DOG_BREEDS.labrador.coat), bc = dogCoatPattern(DOG_BREEDS['border-collie'].coat), hk = dogCoatPattern(DOG_BREEDS.husky.coat);
  const back = [0, 0.56, -0.1], up = [0, 1, 0];
  assert.ok(lum(g(back, up)) < 0.03 && lum(lab(back, up)) > 0.2, 'a shepherd\'s saddle; a retriever plain');
  assert.ok(lum(bc([0, 0.52, 0.28], [0, 0.5, 0.8])) > 0.4 && lum(bc(back, up)) < 0.03, 'a collie\'s white collar on black');
  assert.ok(lum(hk([0.025, 0.7, 0.56], [1, 0, 0.2])) > 0.4 && lum(hk([0, 0.79, 0.43], [0, 1, 0])) < 0.08, 'a husky\'s pale face under a dark cap');
  assert.ok(lab.earEdge.amount < 0.5 && g.earEdge.amount === 1, 'ears dark at the edges only where the pattern says');
});

test('silhouettes: a side outline without the tail, the head over the withers', () => {
  const { body, M } = measure('german-shepherd'), S = dogSilhouette(body, { cell: 0.004 });
  let n = 0; for (const v of S.g) n += v;
  assert.ok(n * 0.004 * 0.004 > 0.15 && n * 0.004 * 0.004 < 0.5, `area ${(n * 16e-6).toFixed(3)} m2`);
  assert.ok(S.top(M.at.crown[0]) > M.withers * 1.15, 'the head carried over the withers');
});

test('motion: a dropped ear moves only a little of what an erect one does', () => {
  const erect = dogMotionSpec(createRig(dogSkeleton({}))).habits, drop = dogMotionSpec(createRig(dogSkeleton(dogBreed('labrador').proportions))).habits;
  assert.equal(erect.ears.sleepy.out, 0.4); assert.equal(erect.earGive, 0.07);
  assert.ok(Math.abs(drop.ears.sleepy.out) < 0.4 * 0.3 && drop.earGive < 0.07 * 0.3 && Math.abs(drop.earsAsleep.fwd) < 0.7 * 0.3);
});

test('motion: a relaxed carriage, nose a little down and never quite still; a curled tail kept curled standing', async () => {
  const { createDogMotion } = await import('../../src/character/dog.js'), { fk } = await import('../../src/character/rig.js');
  const ref = dogMotionSpec(createRig(dogSkeleton({})));
  assert.ok(ref.carriage < -0.05 && ref.headIdle > 0 && ref.tailRest === 0);
  const rig = createRig(dogSkeleton(dogBreed('husky').proportions)), M = createDogMotion(rig);
  assert.ok(M && dogMotionSpec(rig).tailRest > 0.9);
  const plan = M.plan([{ t: 0, kind: 'stand', at: [0, 0], facing: 0, mood: 'content' }], { ground: () => 0, seed: 2 });
  const tipAt = t => { const W = fk(rig, M.pose(plan, t, {}).pose), b = rig.bones.findIndex(x => x.name === 'tail5'), r = rig.bones.findIndex(x => x.name === 'tail0'), q = W.rot[b], y = [2 * (q[0] * q[1] - q[3] * q[2]), 1 - 2 * (q[0] * q[0] + q[2] * q[2]), 2 * (q[1] * q[2] + q[3] * q[0])]; return { tip: W.pos[b].map((v, k) => v + y[k] * rig.bones[b].length), root: W.pos[r] }; };
  const a = tipAt(5);
  assert.ok(a.tip[1] > a.root[1] + 0.05, 'the husky\'s tail up over its back standing');
  // (the head moves a little while it stands)
  const h = t => fk(rig, M.pose(plan, t, {}).pose).rot[rig.bones.findIndex(x => x.name === 'head')];
  const q1 = h(5), q2 = h(9); assert.ok(Math.abs(q1[0] - q2[0]) + Math.abs(q1[1] - q2[1]) + Math.abs(q1[2] - q2[2]) > 1e-3, 'not quite still');
});

test('the mask by value: near-black at the nose and the lips, browner over the bridge', () => {
  const g = dogCoatPattern(DOG_BREEDS['german-shepherd'].coat), lum = c => c[0] * 0.3 + c[1] * 0.6 + c[2] * 0.1;
  const bridge = lum(g([0, 0.742, 0.545], [0, 1, 0.15], 0)), lips = lum(g([0.014, 0.686, 0.6], [0.7, -0.2, 0.6], 0));
  assert.ok(bridge > 1.4 * lips, `bridge ${bridge.toFixed(4)} over lips ${lips.toFixed(4)}`);
});
