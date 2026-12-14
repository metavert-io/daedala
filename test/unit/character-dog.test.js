// character/dog: the dog's skeleton from proportions (the reference's own, scaled, drawn out); its body (a closed skin, a
// mouth cut between the lips, the nose's leather only on the nose, weights summing to one, carried to other proportions
// with its bones); its coat's colours from a caller's pattern; its fur (as many strands as asked, lying along the skin,
// short on the face, long on the tail, whiskers); its evening as a plan (a sit, a trot to a treat and back, a lie with a
// turn round) whose every pose is defined, the planted paws fixed, the lids shut asleep, the same in any order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dogSkeleton, dogJointsFor, DOG_JOINTS, DOG_PROPORTIONS, dogBody, dogFur, dogCoatPlain, dogSkinColor, DOG_TAGS, createDogMotion, dogMotionSpec } from '../../src/character/dog.js';
import { createRig, fk } from '../../src/character/rig.js';

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
let BODY = null;
const body = () => (BODY ??= dogBody(dogSkeleton(), { detail: 0 }));

test('proportions: the reference is itself; taller scales it; a longer body moves the shoulders from the hips', () => {
  const J = dogJointsFor({});
  for (const k of Object.keys(DOG_JOINTS)) assert.ok(dist(J[k], DOG_JOINTS[k]) < 1e-12, k);
  const T = dogJointsFor({ height: DOG_PROPORTIONS.height * 1.2 });
  assert.ok(Math.abs(T.chest[1] / DOG_JOINTS.chest[1] - 1.2) < 1e-9);
  const L = dogJointsFor({ length: 1.2 });
  const span = j => j.chest[2] - j.pelvis[2];
  assert.ok(Math.abs(span(L) / span(DOG_JOINTS) - 1.2) < 1e-9, 'the trunk 20% longer');
  assert.ok(Math.abs(L.pawL[1] - DOG_JOINTS.pawL[1]) < 1e-12, 'the feet still on the ground');
  const D = dogJointsFor({ ears: { type: 'drop' } });
  assert.ok(D.earLTip[1] < D.earL[1], 'a dropped ear hangs');
});

test('the body: a closed skin, the mouth cut open between the lips, the nose leather only on the nose, weights summing to one', () => {
  const B = body(), names = B.pieces.map(p => p.name);
  for (const n of ['body', 'head', 'pawFL', 'pawHR', 'earL', 'eyeR', 'lidUL', 'lidLR', 'tongue', 'teethUpper']) assert.ok(names.includes(n), n);
  const trunk = B.pieces.find(p => p.name === 'body');
  // closed: every directed edge once and its reverse once
  const E = new Map(); const I = trunk.indices;
  for (let t = 0; t < I.length; t += 3) for (let e = 0; e < 3; e++) { const k = `${I[t + e]},${I[t + (e + 1) % 3]}`; E.set(k, (E.get(k) ?? 0) + 1); }
  let open = 0; for (const [k, n] of E) { const [a, b] = k.split(','); if (n !== 1 || !E.has(`${b},${a}`)) open++; }
  assert.equal(open, 0, 'the trunk is closed');
  for (const pc of B.pieces) for (let v = 0; v < pc.count; v++) { let s = 0; for (let k = 0; k < 4; k++) s += pc.skinWeight[v * 4 + k]; assert.ok(Math.abs(s - 1) < 1e-4, `${pc.name} weights ${s}`); }
  const head = B.pieces.find(p => p.name === 'head'), count = tag => head.tag.filter(t => t === tag).length;
  assert.ok(count(DOG_TAGS.mouth) > 50, 'the mouth\'s walls');
  assert.ok(count(DOG_TAGS.lip) > 50, 'the lips\' black edges');
  // the nose leather is small: within a few centimetres of the nose's tip
  for (let v = 0; v < head.count; v++) if (head.tag[v] === DOG_TAGS.nose) assert.ok(head.positions[v * 3 + 2] > 0.595, 'nose leather only at the tip');
  // the jaw moves only what is below the lips' line ahead of the corners
  const jaw = B.skeleton.bones.findIndex(b => b.name === 'jaw');
  for (let v = 0; v < head.count; v++) {
    const y = head.positions[v * 3 + 1], z = head.positions[v * 3 + 2]; if (z < 0.53) continue;
    let w = 0; for (let k = 0; k < 4; k++) if (head.skinIndex[v * 4 + k] === jaw) w += head.skinWeight[v * 4 + k];
    if (y > 0.69) assert.ok(w < 0.05, 'the muzzle stays with the head');
    if (y < 0.672) assert.ok(w > 0.95, 'the chin goes with the jaw');
  }
});

test('the coat: the caller\'s pattern; the bare parts their own colours; the fur from the body', () => {
  const pattern = (p, n, tag) => dogSkinColor(tag) ?? (p[1] > 0.5 ? [0, 0, 0] : [1, 0.5, 0]);
  const B = dogBody(dogSkeleton(), { detail: 0, coat: pattern });
  const trunk = B.pieces.find(p => p.name === 'body');
  let dark = 0, light = 0;
  for (let v = 0; v < trunk.count; v++) { if (trunk.positions[v * 3 + 1] > 0.52) dark += trunk.color[v * 3]; else light += trunk.color[v * 3] > 0.9 ? 1 : 0; }
  assert.equal(dark, 0); assert.ok(light > 1000);
  assert.deepEqual(dogCoatPlain([0, 0.6, 0], [0, 1, 0], DOG_TAGS.nose), dogSkinColor(DOG_TAGS.nose));
  const F = dogFur(body(), { count: 20000, seed: 3 });
  assert.equal(F.hair, 20000); assert.ok(F.count > 20030, 'and whiskers');
  let along = 0, face = [], tail = [];
  for (let i = 0; i < F.hair; i++) {
    const n = [F.normal[i * 4], F.normal[i * 4 + 1], F.normal[i * 4 + 2]], d = [F.dir[i * 4], F.dir[i * 4 + 1], F.dir[i * 4 + 2]];
    along = Math.max(along, Math.abs(n[0] * d[0] + n[1] * d[1] + n[2] * d[2]));
    const z = F.root[i * 4 + 2], y = F.root[i * 4 + 1];
    if (z > 0.52 && y > 0.65) face.push(F.shape[i * 4]); else if (z < -0.42 && Math.abs(F.root[i * 4]) < 0.04) tail.push(F.shape[i * 4]);
  }
  const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
  assert.ok(along < 0.02, 'the hair lies along the skin');
  assert.ok(mean(face) < 0.009 && mean(tail) > 0.045, `the muzzle short (${mean(face)}), the tail long (${mean(tail)})`);
  for (let i = F.hair; i < F.count; i++) assert.equal(F.shape[i * 4 + 3], 1, 'whiskers are kind 1');
});

// the evening of a dog: sitting, a trot to a treat held out and back, lying down by a fire after a turn round
function evening() {
  const rig = createRig(dogSkeleton()), Q = createDogMotion(rig);
  const ground = (x, z) => 0.01 * Math.sin(x * 2) + 0.008 * Math.cos(z * 3);
  const plan = Q.plan([
    { t: 0, kind: 'sit', at: [-1.2, 1.3], facing: [0.68, -0.73], mood: 'eager' },
    { t: 50, kind: 'visit', to: [-1.0, 0.6, -0.6], arrive: 52, leave: 54.5, back: true, gait: 'trot' },
    { t: 70, kind: 'sit', mood: 'content' },
    { t: 100, kind: 'lie', at: [-0.88, 0.96], facing: [0.68, -0.73], mood: 'sleepy', circle: 1, doze: true },
  ], { ground, seed: 5 });
  return { rig, Q, plan, ground };
}

test('motion: every pose defined; planted paws fixed and on the ground; the trot in diagonal pairs, the walk lateral', () => {
  const { rig, Q, plan, ground } = evening();
  const foot = Object.fromEntries(['LF', 'RF', 'LH', 'RH'].map(k => [k, Q.legInfo[k].foot]));
  let slide = 0, contact = 0; const prev = {};
  for (let k = 0; k < 90 * 60; k++) {
    const t = 48 + k / 60, r = Q.pose(plan, t, {}), W = fk(rig, r.pose);
    for (const q of r.pose.d) assert.ok(q.every(Number.isFinite));
    for (const f of r.feet) {
      const p = W.pos[foot[f.leg]];
      if (f.planted && prev[f.leg]?.planted) slide = Math.max(slide, Math.hypot(p[0] - prev[f.leg].p[0], p[2] - prev[f.leg].p[2]));
      if (f.planted && r.state.posture === 'stand') contact = Math.max(contact, Math.min(Math.abs(p[1] - ground(p[0], p[2]) - Q.legInfo[f.leg].footY), Math.abs(f.toe[1] - f.toeGround - 0.008)));
      prev[f.leg] = { p, planted: f.planted };
    }
  }
  assert.ok(slide < 0.005, `planted paws slid ${slide}`);
  assert.ok(contact < 0.015, `a planted paw ${contact} m off the ground`);
  const moves = plan.segs.filter(s => s.kind === 'move');
  assert.ok(moves.some(s => s.gait === 'trot') && moves.some(s => s.gait === 'walk'));
  for (const sg of moves) {
    const all = Q.footfalls(plan, sg), ff = all.filter(f => f.t - sg.t0 > 0.45 && f.t - sg.t0 < sg.tMove - 0.35);
    if (sg.gait === 'trot') for (const f of ff.filter(f => f.leg[1] === 'F')) assert.ok(all.some(g => g.leg === (f.leg === 'LF' ? 'RH' : 'LH') && Math.abs(g.t - f.t) < 0.08), 'each fore lands with the other side\'s hind');
    else { const cyc = ['LH', 'LF', 'RH', 'RF']; for (let i = 1; i < ff.length; i++) assert.equal(cyc[(cyc.indexOf(ff[i - 1].leg) + 1) % 4], ff[i].leg, 'a lateral sequence'); }
  }
});

test('motion: it lies down front first, dozes with its eyes shut, and any moment is the same however it is reached', () => {
  const { rig, Q, plan } = evening();
  const down = plan.segs.find(s => s.kind === 'trans' && s.to === 'lie');
  assert.ok(down);
  // front first: a third of the way down, the chest has dropped further than the pelvis
  const at = u => fk(rig, Q.pose(plan, down.t0 + u * (down.t1 - down.t0), {}).pose);
  const a = at(0), b = at(0.35), ci = rig.index.get('chest'), pi = rig.index.get('root');
  assert.ok((a.pos[ci][1] - b.pos[ci][1]) > 2 * (a.pos[pi][1] - b.pos[pi][1]), 'the forequarters go down first');
  let shut = 0, n = 0;
  for (let t = down.t1 + 40; t < down.t1 + 400; t += 0.5) { const r = Q.pose(plan, t, {}); if (r.state.asleep) { n++; if (r.face.lids.L > 0.86) shut++; } }
  assert.ok(n > 500 && shut / n > 0.99, `asleep ${n}, shut ${shut}`);
  const ts = [60.31, 101.7, 51.2, 300, 20.5, 53.9];
  const first = ts.map(t => Q.pose(plan, t, {}).pose.d), again = ts.slice().reverse().map(t => Q.pose(plan, t, {}).pose.d).reverse();
  first.forEach((d, i) => d.forEach((q, k) => q.forEach((x, c) => assert.ok(Math.abs(x - again[i][k][c]) < 1e-12))));
});

test('motion spec: sizes scale with the dog', () => {
  const big = createRig(dogSkeleton({ height: DOG_PROPORTIONS.height * 1.3 })), small = createRig(dogSkeleton());
  const sb = dogMotionSpec(big), ss = dogMotionSpec(small);
  assert.ok(Math.abs(sb.postures.stand.height / ss.postures.stand.height - 1.3) < 1e-6);
  assert.ok(sb.gaits.trot.freq(1.5) < ss.gaits.trot.freq(1.5), 'a bigger dog strides slower');
});

test('the lids shut: the upper turned down and the lower up overlap all the way across, the opening an almond', async () => {
  const { LID_OPEN, LID_TRAVEL, LID_CORNER } = await import('../../src/character/dog.js');
  for (let a = -LID_CORNER; a <= LID_CORNER; a += 0.05) {
    const f = Math.max(0, 1 - (a / LID_CORNER) ** 2), upper = LID_OPEN.upper * f - LID_TRAVEL.upper, lower = LID_OPEN.lower * f + LID_TRAVEL.lower;
    assert.ok(upper < lower, `a gap at ${a.toFixed(2)}: ${upper} > ${lower}`);
  }
  // open, the opening is widest in the middle and closes at the corners
  assert.ok(LID_OPEN.upper - LID_OPEN.lower > 0.8);
  assert.equal(Math.max(0, 1 - (LID_CORNER / LID_CORNER) ** 2), 0);
});

test('lying: rolled onto a hip, the hind paws on the ground, the tail down along it curling round; and up again, front first', () => {
  const rig = createRig(dogSkeleton()), Q = createDogMotion(rig), ground = () => 0;
  const plan = Q.plan([{ t: 0, kind: 'lie', at: [0, 0], facing: [0, 1], mood: 'sleepy', doze: true }, { t: 100, kind: 'go', to: [0, 3], facing: [0, 1], gait: 'walk' }], { ground, seed: 3 });
  const r = Q.pose(plan, 50, {}), W = fk(rig, r.pose);
  for (const f of r.feet) if (f.leg[1] === 'H') { assert.ok(f.point[1] < 0.05, `${f.leg} paw at ${f.point[1]}`); assert.ok(W.pos[rig.index.get(f.leg === 'LH' ? 'shinL' : 'shinR')][1] < 0.2, 'no stifle up in the air'); }
  const tip = W.pos[rig.index.get('tail5')], base = W.pos[rig.index.get('tail1')];
  assert.ok(tip[1] < 0.05, `the tail along the ground (${tip[1]})`);
  assert.ok(Math.abs(tip[0] - base[0]) > 0.04, 'and curling round to a side');
  // getting up: the chest rises before the pelvis
  const up = plan.segs.find(s => s.kind === 'trans' && s.from === 'lie');
  assert.ok(up);
  const at = u => fk(rig, Q.pose(plan, up.t0 + u * (up.t1 - up.t0), {}).pose), a = at(0), b = at(0.35), ci = rig.index.get('chest'), pi = rig.index.get('root');
  assert.ok((b.pos[ci][1] - a.pos[ci][1]) > 1.5 * (b.pos[pi][1] - a.pos[pi][1]), 'the front rises first');
  for (let t = up.t0; t < up.t1 + 3; t += 0.05) for (const q of Q.pose(plan, t, {}).pose.d) assert.ok(q.every(Number.isFinite));
});

test('the face: a nose of its own with nostrils cut into it, gums under the teeth, the mouth\'s corners on their own bones', () => {
  const B = body(), nose = B.pieces.find(p => p.name === 'nose'), names = B.pieces.map(p => p.name);
  assert.ok(nose && nose.count > 1000);
  assert.ok(nose.ao.filter(a => a < 0.5).length > 50, 'dark inside the nostrils');
  assert.ok(names.includes('gumsUpper') && names.includes('gumsLower'));
  const head = B.pieces.find(p => p.name === 'head'), lipL = B.skeleton.bones.findIndex(b => b.name === 'lipL');
  let onLip = 0; for (let v = 0; v < head.count; v++) for (let k = 0; k < 4; k++) if (head.skinIndex[v * 4 + k] === lipL && head.skinWeight[v * 4 + k] > 0.5) onLip++;
  assert.ok(onLip > 20, `the left corner's bone carries the corner (${onLip})`);
});

test('the head: a wedge from above (the skull about twice the muzzle\'s width), a stop in profile, the eyes in lids that sit in the face', async () => {
  const { EYE_RADIUS, LID_THICK } = await import('../../src/character/dog.js');
  const B = body(), head = B.pieces.find(p => p.name === 'head'), P = head.positions;
  const slice = z => { let w = 0, top = -1; for (let v = 0; v < head.count; v++) { if (Math.abs(P[v * 3 + 2] - z) > 0.004) continue; w = Math.max(w, Math.abs(P[v * 3])); if (Math.abs(P[v * 3]) < 0.006) top = Math.max(top, P[v * 3 + 1]); } return { w, top }; };
  const skull = slice(0.44), stop = slice(0.505), nose = slice(0.6);
  assert.ok(skull.w > 1.4 * stop.w && skull.w > 2.3 * nose.w, `the skull ${skull.w.toFixed(3)} against the muzzle at the stop ${stop.w.toFixed(3)} and near the nose ${nose.w.toFixed(3)}`);
  assert.ok(stop.w > nose.w * 1.4, 'the muzzle tapers');
  // the stop: the forehead stands over the bridge and the profile turns in between them (below the straight line from
  // the forehead to the bridge, where a dome would be above it)
  const fore = slice(0.47), bridge = slice(0.54), chord = (fore.top + bridge.top) / 2;
  assert.ok(fore.top - bridge.top > 0.025 && chord - stop.top > 0.002, `a stop (${((chord - stop.top) * 1000).toFixed(1)} mm in from the line)`);
  // the lids: their outer surface never higher than LID_THICK off the eye, and lowered where the face round them is lower
  const e = B.joints?.eyeL ?? DOG_JOINTS.eyeL;
  for (const n of ['lidUL', 'lidLL']) {
    const L = B.pieces.find(p => p.name === n), outer = 13 * 29;
    let lowered = 0;
    for (let v = 0; v < L.count; v++) {
      const d = dist([L.positions[v * 3], L.positions[v * 3 + 1], L.positions[v * 3 + 2]], e) - EYE_RADIUS;
      assert.ok(d > 0.001 && d < LID_THICK + 1e-6, `${n} at ${d}`);
      if (v < outer && d < LID_THICK - 0.0004) lowered++;
    }
    assert.ok(lowered > 10, `${n}: lowered to the face in places (${lowered})`);
  }
});

test('the ears: a rounded tip, a thick base, pale hair growing only low in the bowl', () => {
  const B = body(), ear = B.pieces.find(p => p.name === 'earL'), base = DOG_JOINTS.earL, tip = DOG_JOINTS.earLTip;
  const up = (() => { const d = [tip[0] - base[0], tip[1] - base[1], tip[2] - base[2]], l = Math.hypot(...d); return d.map(x => x / l); })();
  const side = (() => { const s = [up[1], -up[0], 0], l = Math.hypot(...s); return s.map(x => x / l); })();
  const h = v => (ear.positions[v * 3] - base[0]) * up[0] + (ear.positions[v * 3 + 1] - base[1]) * up[1] + (ear.positions[v * 3 + 2] - base[2]) * up[2];
  let apex = -1; for (let v = 0; v < ear.count; v++) apex = Math.max(apex, h(v));
  let mn = 9, mx = -9;
  for (let v = 0; v < ear.count; v++) if (Math.abs(h(v) - (apex - 0.004)) < 0.0012) { const s = ear.positions[v * 3] * side[0] + ear.positions[v * 3 + 1] * side[1] + ear.positions[v * 3 + 2] * side[2]; mn = Math.min(mn, s); mx = Math.max(mx, s); }
  assert.ok(mx - mn > 0.008, `four millimetres below the tip the ear is ${((mx - mn) * 1000).toFixed(1)} mm across (a rounded tip, not a needle)`);
  let long = 0, high = 0, hairInside = 0;
  for (let v = 0; v < ear.count; v++) if (ear.tag[v] === DOG_TAGS.innerEar && ear.groom[v * 4 + 3] > 0.012) { long++; high = Math.max(high, h(v) / apex); }
  for (let t = 0; t < ear.indices.length / 3; t++) if (ear.hair[t] && [0, 1, 2].some(k => ear.tag[ear.indices[t * 3 + k]] === DOG_TAGS.innerEar)) hairInside++;
  assert.ok(long > 30 && high < 0.6, `long hair inside the ear (${long}) only in its lower part (up to ${high.toFixed(2)} of it)`);
  assert.ok(hairInside > 100, 'hair grows from the bowl, not only its rim');
});

test('the mouth: the lips\' line rising into the corners, the canines the longest teeth, the incisors behind the lips, the lower lip\'s edge serrated', async () => {
  const { lipLineY } = await import('../../src/character/dog.js');
  assert.ok(lipLineY(0.506) - lipLineY(0.56) > 0.003, 'the line rises into the corner of the mouth');
  assert.ok(Math.abs(lipLineY(0.62) - lipLineY(0.6)) < 1e-9, 'level under the nose');
  const B = body(), up = B.pieces.find(p => p.name === 'teethUpper'), lo = B.pieces.find(p => p.name === 'teethLower');
  let canine = 9, incisor = 9, lowCanine = -1, lowIncisor = -1;
  for (let v = 0; v < up.count; v++) { const x = Math.abs(up.positions[v * 3]), y = up.positions[v * 3 + 1], z = up.positions[v * 3 + 2]; if (x > 0.012 && z > 0.57 && z < 0.582) canine = Math.min(canine, y - lipLineY(z)); if (x < 0.0125 && z > 0.59) incisor = Math.min(incisor, y - lipLineY(z)); }
  for (let v = 0; v < lo.count; v++) { const x = Math.abs(lo.positions[v * 3]), y = lo.positions[v * 3 + 1], z = lo.positions[v * 3 + 2]; if (x > 0.012 && z > 0.578 && z < 0.59) lowCanine = Math.max(lowCanine, y - lipLineY(z)); if (x < 0.0085 && z > 0.582) lowIncisor = Math.max(lowIncisor, y - lipLineY(z)); }
  assert.ok(canine < -0.006 && incisor > -0.0015, `the upper canine ${(-canine * 1000).toFixed(1)} mm below the lips' line, the incisors no more than ${(-incisor * 1000).toFixed(1)} mm`);
  assert.ok(lowCanine > 0.004 && lowIncisor < 0, 'the lower canine rises past the line, the lower incisors stay under it');
  // the papillae: their own piece, black, going with the jaw (or the corner's bone)
  const edge = B.pieces.find(p => p.name === 'lipEdge'), jaw = B.skeleton.bones.findIndex(b => b.name === 'jaw'), lips = ['lipL', 'lipR'].map(n => B.skeleton.bones.findIndex(b => b.name === n));
  assert.ok(edge && edge.count > 100 && edge.tag.every(t => t === DOG_TAGS.lip));
  for (let v = 0; v < edge.count; v++) { let w = 0; for (let k = 0; k < 4; k++) if (edge.skinIndex[v * 4 + k] === jaw || lips.includes(edge.skinIndex[v * 4 + k])) w += edge.skinWeight[v * 4 + k]; assert.ok(w > 0.9, `a bump on the lower lip goes with it (${w})`); }
  // the back of the mouth: its top with the head, its bottom with the jaw (it stretches as the mouth opens)
  const back = B.pieces.find(p => p.name === 'mouthBack'), head = B.skeleton.bones.findIndex(b => b.name === 'head');
  let top = 0, bottom = 0;
  for (let v = 0; v < back.count; v++) { const y = back.positions[v * 3 + 1] - lipLineY(back.positions[v * 3 + 2]); if (y > 0.005 && back.skinIndex[v * 4] === head && back.skinWeight[v * 4] > 0.99) top++; if (y < -0.005 && back.skinIndex[v * 4] === jaw && back.skinWeight[v * 4] > 0.99) bottom++; }
  assert.ok(top > 20 && bottom > 20);
});

test('the hair round the eye parts: short and pointing away from it', async () => {
  const { dogGroom, EYE_RADIUS, LID_THICK } = await import('../../src/character/dog.js');
  const e = DOG_JOINTS.eyeL;
  for (const dir of [[0.3, 1, 0.1], [0.4, -1, 0.1], [0.5, 0.2, -1]]) {
    const l = Math.hypot(...dir), d = dir.map(x => x / l), p = e.map((c, i) => c + d[i] * (EYE_RADIUS + LID_THICK + 0.003)), n = [0.85, 0.3, 0.42].map(x => x / Math.hypot(0.85, 0.3, 0.42));
    const g = dogGroom(p, n);
    const along = d.map((x, i) => x - n[i] * (d[0] * n[0] + d[1] * n[1] + d[2] * n[2])), al = Math.hypot(...along);
    assert.ok(g.length < 0.005, `short by the eye (${g.length})`);
    assert.ok((g.dir[0] * along[0] + g.dir[1] * along[1] + g.dir[2] * along[2]) / al > 0.5, 'pointing away from the eye');
  }
});
