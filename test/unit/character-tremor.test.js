// Characters (motion): a hand at rest never shivers. A resting hand whose place is inside the body (a heavy body, the
// hands clasped in front of the belly) is kept out of it; eased back each frame into the body and pushed out again, it
// went back and forth by centimetres six times a second. Physiological tremor is about 8-12 Hz and far under a millimetre
// (McAuley & Marsden 2000, Brain 123:1545-1567): over a millimetre in 3-15 Hz is a visible shiver.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRig, ROLES_MAKEHUMAN, humanoidSkeleton } from '../../src/character/rig.js';
import { createPerformer } from '../../src/character/motion.js';
import { bodyCapsules } from '../../src/character/collide.js';
import { add, sub, scale, length } from '../../src/character/math.js';

const rig = createRig(humanoidSkeleton({ height: 1.75 }), { roles: ROLES_MAKEHUMAN });
const S = rig.roles.sides;
// (each second, every half second: the 3-15 Hz band's RMS (mm) and its frequency from its zero crossings)
function band(xs, fps) {
  const ma = n => xs.map((_, i) => { let s = [0, 0, 0], c = 0; for (let k = Math.max(0, i - (n >> 1)); k <= Math.min(xs.length - 1, i + (n >> 1)); k++) { s = add(s, xs[k]); c++; } return scale(s, 1 / c); });
  const hi = ma(Math.round(fps / 15)), lo = ma(Math.round(fps / 3)), bp = hi.map((v, k) => sub(v, lo[k])), out = [];
  for (let a = 0; a + fps <= xs.length; a += fps / 2) {
    let ss = 0, m = [0, 0, 0];
    for (let k = a; k < a + fps; k++) { ss += length(bp[k]) ** 2; m = add(m, bp[k].map(Math.abs)); }
    const ax = m.indexOf(Math.max(...m)); let zc = 0;
    for (let k = a + 1; k < a + fps; k++) if (Math.sign(bp[k][ax]) !== Math.sign(bp[k - 1][ax])) zc++;
    out.push({ mm: Math.sqrt(ss / fps) * 1000, hz: zc / 2 });
  }
  return out;
}

test('motion: seated at rest, a heavy body\'s hands lie still, with no shiver', () => {
  const acts = [
    { t0: 0, t1: 1.5, kind: 'sit', target: { at: [0, 0.45, 0], facing: [0, 1] } },
    { t0: 1.5, t1: 20, kind: 'sit', target: { idle: true } },
  ];
  const P = createPerformer(rig, { actions: acts, objects: {}, start: { pos: [0, -0.2], facing: [0, 1] }, seed: 7, capsules: bodyCapsules(rig, { scaleR: 1.5 }), idle: { fire: [0, 0.25, 1.4], warmthAt: () => 0.3 } });
  // (at rest: the seconds in which the hand's own place moved less than a millimetre a frame; on its way from one rest to
  // the next it moves as it goes)
  const xs = { L: [], R: [] }, still = { L: [], R: [] }, last = {};
  P.run({ t0: 0, t1: 20, fps: 30, onFrame: (t, pose, info) => {
    if (t < 2) return;
    for (const h of ['L', 'R']) { const T = info.hands[h].target.pos; xs[h].push(info.world.pos[S[h].hand]); still[h].push(!!last[h] && length(sub(T, last[h])) < 0.001); last[h] = T.slice(); }
  } });
  for (const h of ['L', 'R']) {
    const atRest = band(xs[h], 30).filter((w, k) => still[h].slice(k * 15, k * 15 + 30).every(Boolean));
    assert.ok(atRest.length > 8, `the ${h} hand was at rest only ${atRest.length} seconds`);
    const over = atRest.filter(w => w.hz >= 3 && w.mm > 1);
    assert.equal(over.length, 0, `the ${h} hand shivered (over 1 mm in 3-15 Hz) in ${over.length} seconds, up to ${Math.max(0, ...over.map(w => w.mm)).toFixed(1)} mm`);
  }
});
