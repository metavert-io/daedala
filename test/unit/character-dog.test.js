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
    // (well below the lips: the chin and the lower jaw; not the corner of the mouth's own skin)
    if (y < 0.6705) assert.ok(w > 0.95, 'the chin goes with the jaw');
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
  // (about twice: the upper lips flare a little wider than the nose leather at the front)
  assert.ok(skull.w > 1.4 * stop.w && skull.w > 2.2 * nose.w, `the skull ${skull.w.toFixed(3)} against the muzzle at the stop ${stop.w.toFixed(3)} and near the nose ${nose.w.toFixed(3)}`);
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

test('the head against its neck: behind the skull the neck narrower and shallower than the head, with their coats too; the cheeks\' hair framing the face, the nape\'s lying closer than the ruff', async () => {
  const { dogGroom } = await import('../../src/character/dog.js');
  const B = body(), J = B.joints ?? DOG_JOINTS, HEAD = /^(head|nose|flews|lid|eye|jaw|lip|chin)/;
  // (every vertex, or with `fur` each haired one's hair tip: its way along the skin lifted off it, its length out)
  const points = fur => {
    const out = [];
    for (const p of B.pieces) {
      if (!HEAD.test(p.name) && p.name !== 'body') continue;
      const haired = new Uint8Array(p.count);
      if (fur && p.hair) for (let t = 0; t < p.indices.length / 3; t++) if (p.hair[t]) for (let k = 0; k < 3; k++) haired[p.indices[t * 3 + k]] = 1;
      for (let v = 0; v < p.count; v++) {
        const P = [0, 1, 2].map(i => p.positions[v * 3 + i]);
        if (!haired[v]) { out.push({ P, head: HEAD.test(p.name) }); continue; }
        const n = [0, 1, 2].map(i => p.normals[v * 3 + i]), d = [0, 1, 2].map(i => p.groom[v * 4 + i]), L = p.groom[v * 4 + 3], a = p.lift[v];
        const dn = d[0] * n[0] + d[1] * n[1] + d[2] * n[2], t = d.map((x, i) => x - n[i] * dn), tl = Math.hypot(...t) || 1;
        out.push({ P: P.map((x, i) => x + (t[i] / tl * Math.cos(a) + n[i] * Math.sin(a)) * L), head: HEAD.test(p.name) });
      }
    }
    return out;
  };
  const span = (S, f) => { let lo = Infinity, hi = -Infinity; for (const q of S) { const v = f(q.P); lo = Math.min(lo, v); hi = Math.max(hi, v); } return hi - lo; };
  // the head across its cheekbones (front) and deep halfway from its joint to the eyes (side); the neck where a collar
  // sits, a slice across its axis 4 cm behind the skull's joint, wide (front) and deep (across the axis, side)
  const ax = J.head.map((v, i) => v - J.neck1[i]), al = Math.hypot(...ax), u = ax.map(v => v / al), c0 = J.head.map((v, i) => v - u[i] * 0.04);
  const measure = S => {
    const H = S.filter(q => q.head), C = S.filter(q => !q.head && Math.abs((q.P[0] - c0[0]) * u[0] + (q.P[1] - c0[1]) * u[1] + (q.P[2] - c0[2]) * u[2]) < 0.005);
    const mid = (J.head[2] + J.eyeL[2]) / 2;
    return { headW: span(H, P => P[0]), headD: span(H.filter(q => Math.abs(q.P[2] - mid) < 0.012), P => P[1]), neckW: span(C, P => P[0]), neckD: span(C, P => P[1] * u[2] - P[2] * u[1]) };
  };
  // (a dog's neck at the atlas is narrower than its skull across the cheekbones: a neck as wide and as deep as the head
  // behind it, the coat over both, makes the head read small on it)
  const skin = measure(points(false)), coat = measure(points(true));
  assert.ok(skin.neckW < skin.headW, `the neck behind the skull ${skin.neckW.toFixed(3)} wide, the head ${skin.headW.toFixed(3)}`);
  assert.ok(skin.neckD < 0.88 * skin.headD, `the neck behind the skull ${skin.neckD.toFixed(3)} deep, the head ${skin.headD.toFixed(3)}`);
  assert.ok(coat.neckW < coat.headW && coat.neckD < coat.headD, `with their coats: the neck ${coat.neckW.toFixed(3)} by ${coat.neckD.toFixed(3)}, the head ${coat.headW.toFixed(3)} by ${coat.headD.toFixed(3)}`);
  // the cheeks behind the cheekbones: longer hair standing off the skin, several times the forehead's, and no step in it
  // from the cheek forward to the face
  const side = [1, 0, 0], forehead = dogGroom([0, 0.765, 0.44], [0, 1, 0]), cheek = z => dogGroom([0.05, 0.7, z], side);
  assert.ok(cheek(0.4).length > 3 * forehead.length && cheek(0.4).lift > 0.4, `the cheek's hair ${cheek(0.4).length.toFixed(4)} long, lifted ${cheek(0.4).lift.toFixed(2)}`);
  for (const z of [0.39, 0.41, 0.43, 0.45]) {
    const a = cheek(z - 0.0005).length, b = cheek(z + 0.0005).length;
    assert.ok(Math.abs(a - b) < 0.1 * Math.max(a, b), `the cheek's hair continuous at ${z} (${a.toFixed(4)}, ${b.toFixed(4)})`);
  }
  // behind the ears the coat lies closer and shorter than the ruff lower on the neck
  const nape = dogGroom([0, 0.65, 0.32], [0, 0.8, -0.6]), ruff = dogGroom([0.07, 0.5, 0.25], side);
  assert.ok(nape.length < 0.75 * ruff.length && nape.lift < ruff.lift - 0.1, `the nape's hair ${nape.length.toFixed(4)} (lift ${nape.lift.toFixed(2)}), the ruff's ${ruff.length.toFixed(4)} (lift ${ruff.lift.toFixed(2)})`);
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

// (which side of the head's skin a point is: + outside, - inside, by the nearest vertex of the head and its normal)
function skinSide(B) {
  const head = B.pieces.find(p => p.name === 'head'), P = head.positions, N = head.normals, cell = 0.004, grid = new Map();
  const key = (i, j, k) => `${i},${j},${k}`;
  for (let v = 0; v < head.count; v++) { const k = key(...[0, 1, 2].map(a => Math.floor(P[v * 3 + a] / cell))); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(v); }
  return p => {
    const c = p.map(x => Math.floor(x / cell)); let best = Infinity, q = -1;
    for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) for (let d = -2; d <= 2; d++) for (const v of grid.get(key(c[0] + a, c[1] + b, c[2] + d)) ?? []) { const r = Math.hypot(P[v * 3] - p[0], P[v * 3 + 1] - p[1], P[v * 3 + 2] - p[2]); if (r < best) { best = r; q = v; } }
    if (q < 0) return { d: Infinity, side: Infinity, tag: -1 };
    return { d: best, side: (p[0] - P[q * 3]) * N[q * 3] + (p[1] - P[q * 3 + 1]) * N[q * 3 + 1] + (p[2] - P[q * 3 + 2]) * N[q * 3 + 2], tag: head.tag[q] };
  };
}
const median = a => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

test('the muzzle: hair all the way to the nose leather, shortest there, dense enough to cover the skin; whiskers rooted on the skin', () => {
  const B = body(), F = dogFur(B, { count: 200000 }), n = 110000;
  const nose = B.pieces.find(p => p.name === 'nose'); let front = 0; for (let v = 0; v < nose.count; v++) front = Math.max(front, nose.positions[v * 3 + 2]);
  const nearL = [], farL = []; let muzzle = 0;
  for (let i = 0; i < n; i++) {
    const y = F.root[i * 4 + 1], z = F.root[i * 4 + 2]; if (y < 0.6 || z < 0.5) continue;
    muzzle++;
    if (z > front - 0.022) nearL.push(F.shape[i * 4]); else if (z < 0.53) farL.push(F.shape[i * 4]);
  }
  assert.ok(nearL.length > 400, `hair within 2.2 cm of the nose's front (${nearL.length})`);
  assert.ok(median(nearL) < 0.65 * median(farL), `shorter at the nose (${(median(nearL) * 1000).toFixed(1)} mm) than at the stop (${(median(farL) * 1000).toFixed(1)} mm)`);
  // (strands per square centimetre of the muzzle's haired skin: each drawn strand a few real hairs, ~0.4 mm by 5 mm)
  const head = B.pieces.find(p => p.name === 'head'), P = head.positions, I = head.indices; let area = 0;
  for (let t = 0; t < I.length / 3; t++) {
    if (!head.hair[t]) continue;
    const [a, b, c] = [I[t * 3], I[t * 3 + 1], I[t * 3 + 2]]; if ((P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3 < 0.5) continue;
    const u = [0, 1, 2].map(k => P[b * 3 + k] - P[a * 3 + k]), v = [0, 1, 2].map(k => P[c * 3 + k] - P[a * 3 + k]);
    area += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
  }
  const flews = B.pieces.filter(p => /^flews/.test(p.name)).length;
  assert.ok(muzzle / (area * 1e4) > 60, `${(muzzle / (area * 1e4)).toFixed(0)} strands per cm2 on the muzzle (flews ${flews})`);
  // the whiskers: their roots at the skin (within the head's grain), the muzzle's on the whisker pads
  const side = skinSide(B);
  for (const w of B.whiskers) { const s = side(w.p); assert.ok(s.d < 0.004 && s.side < 0.0005 && s.side > -0.0025, `a whisker at ${w.p.map(x => x.toFixed(4))}: ${s.side.toFixed(4)} from the skin`); }
});

test('the lips: the flews over the lower lip from the corner round to the middle, haired outside, a black lining, hanging below the slit', async () => {
  const { lipLineY, FLEWS } = await import('../../src/character/dog.js');
  const B = body(), side = skinSide(B);
  for (const s of ['L', 'R']) {
    const F = B.pieces.find(p => p.name === `flews${s}`), P = F.positions;
    assert.ok(F && F.count > 300, `flews${s}`);
    assert.deepEqual([...new Set(F.tag)].sort(), [DOG_TAGS.coat, DOG_TAGS.lip].sort());
    assert.ok(F.hair.some(h => h), 'hair on its outside');
    let low = Infinity, mid = Infinity, inside = 0, lining = 0;
    for (let v = 0; v < F.count; v++) {
      const p = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
      if (p[2] > 0.53 && p[2] < 0.57) low = Math.min(low, p[1] - lipLineY(p[2]));
      mid = Math.min(mid, Math.abs(p[0]));
      // (the lining below the slit lies on the lower lip, not in it)
      if (F.tag[v] === DOG_TAGS.lip && p[1] < lipLineY(p[2]) - 0.003) { lining++; if (side(p).side < -0.0006) inside++; }
    }
    assert.ok(low < -0.0026 - FLEWS.drop * 0.6, `hanging ${(low * 1000).toFixed(1)} mm under the lips' line`);
    assert.ok(mid < 0.002, 'round to the middle under the nose');
    assert.ok(inside < lining * 0.05, `its lining outside the lower lip (${inside} of ${lining} in it)`);
  }
});

test('the tongue: a flat grooved blade, thin at its edges, inside the mouth at rest; lolling, draped down and its end curling', async () => {
  const { qrot } = await import('../../src/character/math.js');
  const B = body(), T = B.pieces.find(p => p.name === 'tongue'), P = T.positions, side = skinSide(B);
  // flat: near its front, far wider than thick; a groove down the middle of its top
  let w = 0, ylo = Infinity, yhi = -Infinity, topMid = -Infinity, topOut = -Infinity;
  for (let v = 0; v < T.count; v++) {
    const x = Math.abs(P[v * 3]), y = P[v * 3 + 1], z = P[v * 3 + 2];
    if (z < 0.5 || z > 0.51) continue;
    w = Math.max(w, x); ylo = Math.min(ylo, y); yhi = Math.max(yhi, y);
    if (x < 0.0008) topMid = Math.max(topMid, y); else if (x > 0.003 && x < 0.0045) topOut = Math.max(topOut, y);
  }
  assert.ok(2 * w / (yhi - ylo) > 2, `flat: ${(2 * w * 1000).toFixed(1)} mm wide, ${((yhi - ylo) * 1000).toFixed(1)} mm thick`);
  assert.ok(topOut - topMid > 0.0004, `a groove ${((topOut - topMid) * 1000).toFixed(2)} mm deep`);
  // thin at its edges and tip (the light through it), thick in its body
  const thinAt = f => { const a = []; for (let v = 0; v < T.count; v++) if (f(Math.abs(P[v * 3]), P[v * 3 + 2])) a.push(T.thin[v]); return a.reduce((s, x) => s + x, 0) / a.length; };
  assert.ok(T.thin.every(x => x >= 0 && x <= 1));
  assert.ok(thinAt((x, z) => z < 0.5 && x > 0.008) > thinAt((x, z) => z < 0.5 && x < 0.002) + 0.2, 'thinner at its edges');
  // in the mouth at rest: nowhere through the coat's skin
  let out = 0; for (let v = 0; v < T.count; v++) { const s = side([P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]); if (s.side > 0.0003 && s.tag === DOG_TAGS.coat) out++; }
  assert.equal(out, 0, 'the tongue inside the mouth');
  // panting: down from its middle, its end turned back forward; swinging with the breath
  const { rig, Q, plan } = evening(), bi = n => rig.bones.findIndex(b => b.name === n), dir = (W, i) => qrot(W.rot[i], [0, 1, 0]);
  const ang = (a, b) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
  let t0 = null; for (let t = 1; t < 48 && t0 === null; t += 0.05) if (Q.pose(plan, t, {}).face.tongue > 0.85) t0 = t;
  assert.ok(t0 !== null, 'it pants while it sits eager');
  const W = fk(rig, Q.pose(plan, t0, {}).pose), d1 = dir(W, bi('tongue1')), d2 = dir(W, bi('tongue2')), d3 = dir(W, bi('tongue3'));
  assert.ok(ang(d1, d2) > 0.5, `draped (${ang(d1, d2).toFixed(2)} rad)`);
  assert.ok(ang(d1, d3) < ang(d1, d2), 'its end curling back forward');
  let lo = Infinity, hi = -Infinity; for (let k = 0; k < 30; k++) { const Wk = fk(rig, Q.pose(plan, t0 + k / 60, {}).pose), a = ang(dir(Wk, bi('tongue2')), dir(Wk, bi('tongue3'))); lo = Math.min(lo, a); hi = Math.max(hi, a); }
  assert.ok(hi - lo > 0.02, `swinging with the breath (${(hi - lo).toFixed(3)} rad)`);
});

test('the lower jaw: the muzzle\'s depth falling from the stop to the nose, the lower jaw a U shallower than the upper', () => {
  const B = body(), head = B.pieces.find(p => p.name === 'head'), P = head.positions;
  const slice = z => { let top = -1, bot = 9; for (let v = 0; v < head.count; v++) { if (Math.abs(P[v * 3 + 2] - z) > 0.0025 || Math.abs(P[v * 3]) > 0.005) continue; top = Math.max(top, P[v * 3 + 1]); bot = Math.min(bot, P[v * 3 + 1]); } return { top, bot, depth: top - bot }; };
  const stop = slice(0.505), mid = slice(0.55), nose = slice(0.6);
  assert.ok(nose.depth / stop.depth > 0.55 && nose.depth / stop.depth < 0.75, `the depth at the nose ${(nose.depth / stop.depth * 100).toFixed(0)}% of the stop's`);
  assert.ok(stop.depth > mid.depth && mid.depth > nose.depth, 'falling all the way');
  assert.ok(nose.bot > stop.bot + 0.003, 'the jaw\'s lower edge rising to the chin');
});

test('the muzzle proportion: shorter ahead of the stop only, the skull and the eyes where they were', () => {
  const a = body(), b = dogBody(dogSkeleton({ muzzle: 0.88 }), { detail: 0 });
  const ha = a.pieces.find(p => p.name === 'head'), hb = b.pieces.find(p => p.name === 'head');
  assert.equal(ha.count, hb.count);
  // (the skull and round the eyes; not the corners of the mouth, whose bones the muzzle carries)
  let skull = 0; for (let v = 0; v < ha.count; v++) if (ha.positions[v * 3 + 2] < 0.486 && ha.positions[v * 3 + 1] > 0.712) skull = Math.max(skull, dist([0, 1, 2].map(k => ha.positions[v * 3 + k]), [0, 1, 2].map(k => hb.positions[v * 3 + k])));
  assert.ok(skull < 0.0003, `the skull moved ${(skull * 1000).toFixed(2)} mm`);
  const front = pc => { let z = 0; for (let v = 0; v < pc.count; v++) z = Math.max(z, pc.positions[v * 3 + 2]); return z; };
  const na = front(a.pieces.find(p => p.name === 'nose')), nb = front(b.pieces.find(p => p.name === 'nose'));
  assert.ok(Math.abs((na - nb) - 0.12 * (na - 0.498)) < 0.004, `the nose back by ${((na - nb) * 1000).toFixed(1)} mm`);
  assert.deepEqual(b.joints.eyeL, a.joints?.eyeL ?? DOG_JOINTS.eyeL);
});

test('thin: every piece says how thin it is; the ears\' leather thinner toward the rim and the tip', () => {
  const B = body();
  for (const pc of B.pieces) { assert.equal(pc.thin.length, pc.count, pc.name); assert.ok(pc.thin.every(x => x >= 0 && x <= 1), pc.name); }
  const ear = B.pieces.find(p => p.name === 'earL');
  const base = DOG_JOINTS.earL; let lowT = 0, lowN = 0, hiT = 0, hiN = 0;
  for (let v = 0; v < ear.count; v++) { const h = ear.positions[v * 3 + 1] - base[1]; if (h < 0.02) { lowT += ear.thin[v]; lowN++; } else if (h > 0.08) { hiT += ear.thin[v]; hiN++; } }
  assert.ok(hiT / hiN > lowT / lowN + 0.2, 'thin toward the tip');
});
