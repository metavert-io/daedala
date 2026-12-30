// Hands for a rig (daedala/character/rig) holding things: where an object sits in a hand for a grip, and the fingers'
// pose that grips it (closed until they touch it). Plain JavaScript, browser-safe.
//
// handFrame(rig, side) -> { palm, along, across, centre, thickness } in the hand bone's own frame: the palm's normal, the
//   direction to the fingers, across the knuckles toward the thumb, the palm's centre and its half thickness (m)
// gripOffset(rig, side, { kind: 'power' | 'pinch' | 'cradle', radius, at, twist, oblique }) -> { pos, rot }: the
//   object's pose in the hand bone's frame. For a round thing (stick, split, log, handle) its long axis (+Y) runs across
//   the palm toward the thumb, `at` metres along it from its middle sits in the palm; `oblique` (radians) turns that axis
//   about the palm's normal, its +Y end toward the fingers: a handle held diagonally across the palm, from the heel of the
//   hand to the index finger's base, as a stick is held, rather than along the knuckles. A pinch holds a small thing
//   between the thumb's and the index finger's tips.
// gripAxis(rig, side, oblique) -> the axis (+Y) of a power grip turned so, in the hand bone's frame
// palmPoint(rig, side) -> the palm's point a held thing passes nearest, in the hand bone's frame
// turnInPalm(rig, side, offset, angle) -> a hold (an offset as gripOffset's) turned in the palm about the palm's normal by
//   `angle`, the end at the index finger's side toward the fingers, about the point of it the palm holds (where its axis
//   passes nearest the palm, 0.6 of the way from the wrist to the middle finger's knuckle): a handle taken along the
//   knuckles turned diagonally across the palm
// gripPose(rig, side, { kind, radius }) -> Map(bone -> quaternion): the fingers and thumb closed round a cylinder of that
//   radius until each phalanx touches it (power), the tips meeting (pinch), slightly cupped ('cup', shielding a flame),
//   'relaxed' (a hand at rest: a little more curl toward the little finger), 'loose' (carried in the air with nothing to do: the
//   fingers side by side, each a little bent, most at its middle joint, the palm a little hollow, the thumb along the index
//   finger's side), or 'open'; beside: true lays an open hand's fingers side by side and its thumb along them too
// applyGrip(rig, pose, side, grip, weight) blends a grip into a pose's fingers (weight 0..1)
import { add, sub, scale, dot, cross, normalize, length, clamp, qid, qmul, qconj, qnorm, qrot, qbasis, qslerp, qaxis } from './math.js';
import { fk, restPose, fromAngles, tailOf } from './rig.js';

const cache = new WeakMap();
function restWorld(rig) { let w = cache.get(rig); if (!w) { w = fk(rig, restPose(rig)); cache.set(rig, w); } return w; }
const FINGERS = ['index', 'middle', 'ring', 'little'];

export function handFrame(rig, side) {
  const S = rig.roles.sides[side], w = restWorld(rig), h = S.hand, inv = qconj(w.rot[h]);
  const loc = p => qrot(inv, sub(p, w.pos[h])), dir = v => normalize(qrot(inv, v));
  const palm = dir(rig.palm[side]), along0 = [0, 1, 0];
  const bases = FINGERS.map(f => S.fingers[f]?.[0]).filter(i => i >= 0).map(i => loc(w.pos[i]));
  const kIndex = bases[0], kLittle = bases[bases.length - 1];
  const across = normalize(sub(kIndex, kLittle));
  const knuck = scale(bases.reduce((a, b) => add(a, b), [0, 0, 0]), 1 / bases.length);
  // the palm's centre: a little back from the knuckles toward the wrist, on the palm's side of the bones
  const along = normalize(sub(knuck, scale(palm, dot(knuck, palm))));
  const centre = add(scale(knuck, 0.72), scale(palm, 0.004));
  return { palm, along: length(along) > 0.5 ? along : along0, across, centre, thickness: 0.016, knuckles: knuck };
}

// a power grip's axis in the hand bone's frame: across the palm toward the thumb, turned `oblique` about the palm's normal
// with its +Y end toward the fingers
export function gripAxis(rig, side, oblique = 0) {
  const F = handFrame(rig, side);
  if (!oblique) return F.across;
  const n = cross(F.palm, F.across), s = dot(n, F.along) >= 0 ? 1 : -1;
  return normalize(add(scale(F.across, Math.cos(oblique)), scale(n, s * Math.sin(oblique))));
}

// (the palm's point a held thing passes nearest, in the hand bone's frame: 0.6 of the way to the middle finger's knuckle)
export function palmPoint(rig, side) {
  const S = rig.roles.sides[side], w = restWorld(rig), mid = S.fingers.middle?.[0] ?? -1;
  return mid >= 0 ? scale(qrot(qconj(w.rot[S.hand]), sub(w.pos[mid], w.pos[S.hand])), 0.6) : [0, 0.05, 0];
}

export function turnInPalm(rig, side, off, angle) {
  const F = handFrame(rig, side), n = cross(F.palm, F.across), R = qaxis(F.palm, (dot(n, F.along) >= 0 ? 1 : -1) * angle);
  const ax = qrot(off.rot, [0, 1, 0]), gp = add(off.pos, scale(ax, dot(sub(palmPoint(rig, side), off.pos), ax)));
  return { pos: add(gp, qrot(R, sub(off.pos, gp))), rot: qmul(R, off.rot) };
}

export function gripOffset(rig, side, { kind = 'power', radius = 0.015, at = 0, twist = 0, oblique = 0 } = {}) {
  const F = handFrame(rig, side);
  if (kind === 'pinch') {
    // between the thumb's and index finger's tips once pinched: the object's +Y along the index finger
    const g = gripPose(rig, side, { kind: 'pinch' }), w = posedHand(rig, side, g), S = rig.roles.sides[side];
    const tip = (ch) => w.tip(ch[2]);
    const p = scale(add(tip(S.fingers.index), tip(S.fingers.thumb)), 0.5);
    const Y = normalize(F.along), Z = F.palm, X = normalize(cross(Y, Z));
    return { pos: p, rot: qbasis(X, Y, cross(X, Y)) };
  }
  if (kind === 'cradle') {
    // lying on the palm and fingers of an open hand, across them
    const Y = F.across, Z = F.palm, X = normalize(cross(Y, Z));
    return { pos: add(F.centre, scale(F.palm, F.thickness + radius)), rot: qbasis(X, Y, cross(X, Y)) };
  }
  // power grip: the object's axis across the palm toward the thumb (or turned diagonally across it), its centre a radius
  // and the palm's thickness off it
  const Y = gripAxis(rig, side, oblique), Z0 = F.palm, X0 = normalize(cross(Y, Z0));
  // (turned about its own axis by `twist`: a split's bark against the palm or the fingers)
  const rot = qmul(qbasis(X0, Y, cross(X0, Y)), qaxis([0, 1, 0], twist));
  const pos = sub(add(F.centre, scale(F.palm, F.thickness + radius)), scale(Y, at));
  return { pos, rot };
}

// the hand's bones posed by a grip (in the hand bone's frame): tips and joints, for testing contact
function posedHand(rig, side, grip) {
  const p = restPose(rig); for (const [i, q] of grip) p.d[i] = q;
  const w = fk(rig, p), h = rig.roles.sides[side].hand, inv = qconj(w.rot[h]);
  const loc = x => qrot(inv, sub(x, w.pos[h]));
  return { w, loc, tip: i => loc(tailOf(rig, w, i)), head: i => loc(w.pos[i]) };
}

const gripCache = new WeakMap();
/** A loose hand (kind 'loose'), chosen: how far each finger bends at the knuckle, its middle and its last joint (deg, index to little; at rest the middle joint is bent the most:
 *  Lee and Jung 2014, Int. J. Occup. Saf. Ergon. 20(1):91-101), how far the ring and the little finger's metacarpals bend in, the hollow of the palm (deg), and how far a
 *  finger's middle joint, last joint and tip lie from its neighbour across the hand, as shares of the knuckles' own spacing (side by side: a finger is a little narrower than its knuckle, and
 *  tapers); an open hand's (beside) bend OPEN_BEND as much. The thumb's tip lies beside the index finger's first bone: this share of the way along it, and off it across the hand and
 *  toward the palm by these shares of that spacing. */
const LOOSE = Object.freeze({ bend: [[20, 26, 12], [23, 29, 14], [26, 33, 16], [30, 37, 18]], hollow: [0, 0, 5, 10], apart: [0.92, 0.84, 0.8], thumb: [0.8, 1.15, 0.45] }), OPEN_BEND = 0.25;
function besideGrip(rig, side, S, share, set) {
  const out = new Map(), D = Math.PI / 180, F = handFrame(rig, side), put = (i, flex, abd = 0) => { if (i >= 0) { out.set(i, fromAngles(rig, i, { flex: flex * D, abd: abd * D })); set(i, flex, abd); } };
  const joints = f => { const H = posedHand(rig, side, out), ch = S.fingers[f]; return [H.head(ch[0]), H.head(ch[1]), H.head(ch[2]), H.tip(ch[2])]; }, have = FINGERS.filter(f => S.fingers[f]);
  FINGERS.forEach((f, k) => { const ch = S.fingers[f]; if (!ch) return; if (S.metacarpals.length === 4) put(S.metacarpals[k], LOOSE.hollow[k] * share); LOOSE.bend[k].forEach((b, j) => put(ch[j], b * share)); });
  const base = have.map(f => joints(f)[0]), gap = base.slice(1).reduce((a, p, i) => a + length(sub(p, base[i])), 0) / Math.max(base.length - 1, 1);
  // (how far a point lies from a finger's line across the hand: one bent further lies under its neighbour too, which is no distance between them)
  const off = (p, line) => { let near = null, least = Infinity; line.slice(1).forEach((b, i) => { const a = line[i], v = sub(b, a), u = clamp(dot(sub(p, a), v) / Math.max(dot(v, v), 1e-12), 0, 1), d = sub(p, add(a, scale(v, u))), l = length(d); if (l < least) { least = l; near = d; } }); return Math.abs(dot(near, F.across)); };
  // (from the middle finger out, each turned about its knuckle, as far as a knuckle turns, until it lies beside its neighbour)
  for (const [f, by] of [['index', 'middle'], ['ring', 'middle'], ['little', 'ring']]) {
    const ch = S.fingers[f], k = FINGERS.indexOf(f); if (!ch || !S.fingers[by]) continue;
    const to = joints(by); let best = 0, least = Infinity;
    for (let a = -18; a <= 18; a += 1) { put(ch[0], LOOSE.bend[k][0] * share, a); const J = joints(f), miss = LOOSE.apart.reduce((m, w, j) => m + Math.abs(off(J[j + 1], to) - w * gap), 0); if (miss < least - 1e-9) { least = miss; best = a; } }
    put(ch[0], LOOSE.bend[k][0] * share, best);
  }
  const th = S.fingers.thumb, ix = S.fingers.index; if (!th || !ix) return;
  put(th[1], 10); put(th[2], 12);
  const J = joints('index'), [along, aside, in_] = LOOSE.thumb, at = add(add(J[0], scale(sub(J[1], J[0]), along)), add(scale(F.across, aside * gap), scale(F.palm, in_ * gap))); let best = [0, 0], least = Infinity;
  for (let a = -25; a <= 55; a += 2.5) for (let b = -35; b <= 40; b += 2.5) { put(th[0], a, b); const d = length(sub(posedHand(rig, side, out).tip(th[2]), at)) + 1e-4 * (Math.abs(a) + Math.abs(b)) / 10; if (d < least) { least = d; best = [a, b]; } }
  put(th[0], ...best);
}

export function gripPose(rig, side, { kind = 'power', radius = 0.015, beside = false } = {}) {
  let byRig = gripCache.get(rig); if (!byRig) { byRig = new Map(); gripCache.set(rig, byRig); }
  const key = `${side}:${kind}:${radius.toFixed(4)}${beside ? ':beside' : ''}`;
  if (byRig.has(key)) return byRig.get(key);
  const S = rig.roles.sides[side], out = new Map(), D = Math.PI / 180;
  const set = (i, flex, abd = 0) => { if (i >= 0) out.set(i, fromAngles(rig, i, { flex: flex * D, abd: abd * D })); };
  if (kind === 'loose' || (kind === 'open' && beside)) besideGrip(rig, side, S, kind === 'loose' ? 1 : OPEN_BEND, set);
  else if (kind === 'relaxed' || kind === 'cup' || kind === 'open') {
    // a hand at rest: the fingers drawn together (each turned toward the middle finger's line, keeping a little of
    // their spread) and curled more toward the little finger; cupped round a flame, curled further; open (laid flat on
    // the ground, a treat on the palm), together and all but straight
    const c = kind === 'cup' ? 1.5 : kind === 'open' ? 0.2 : 1;
    const mid = S.fingers.middle;
    const restDir = (i) => { const H = posedHand(rig, side, new Map()); return normalize(sub(H.tip(i), H.head(i))); };
    const md = mid ? restDir(mid[0]) : null;
    FINGERS.forEach((f, k) => {
      const ch = S.fingers[f]; if (!ch) return;
      let abd = 0;
      if (md && f !== 'middle') {
        // the abduction that brings this finger's base most nearly parallel to the middle finger's
        let best = 0, bd = Infinity;
        for (let a = -24; a <= 24; a += 1) { const m = new Map([[ch[0], fromAngles(rig, ch[0], { abd: a * Math.PI / 180 })]]); const H = posedHand(rig, side, m); const d = length(sub(normalize(sub(H.tip(ch[0]), H.head(ch[0]))), md)); if (d < bd) { bd = d; best = a; } }
        abd = best * 0.75;
      }
      set(ch[0], (18 + 6 * k) * c, abd); set(ch[1], (24 + 7 * k) * c); set(ch[2], (14 + 4 * k) * c);
    });
    const th = S.fingers.thumb; if (th) { set(th[0], 14 * c, 10); set(th[1], 14 * c); set(th[2], 10 * c); }
  } else if (kind === 'pinch') {
    FINGERS.forEach((f, k) => { const ch = S.fingers[f]; if (!ch) return; const curl = f === 'index' ? [38, 42, 18] : [55 + 6 * k, 70, 40]; set(ch[0], curl[0]); set(ch[1], curl[1]); set(ch[2], curl[2]); });
    // the thumb opposed until its tip meets the index finger's
    const th = S.fingers.thumb;
    if (th) {
      let best = null, bd = Infinity;
      for (let a = 0; a <= 50; a += 2.5) for (let b = 0; b <= 60; b += 3) {
        set(th[0], a, 25); set(th[1], b); set(th[2], b * 0.5);
        const H = posedHand(rig, side, out), d = length(sub(H.tip(th[2]), H.tip(S.fingers.index[2])));
        if (d < bd) { bd = d; best = [a, b]; }
      }
      set(th[0], best[0], 25); set(th[1], best[1]); set(th[2], best[1] * 0.5);
    }
  } else {
    // power: close each finger joint by joint until it touches the cylinder (its axis where gripOffset puts it)
    const off = gripOffset(rig, side, { kind: 'power', radius });
    const axisP = off.pos, axisD = qrot(off.rot, [0, 1, 0]);
    const distToAxis = p => { const v = sub(p, axisP); return length(sub(v, scale(axisD, dot(v, axisD)))); };
    const fingerR = 0.0085;
    const close = (ch, limits) => {
      const ang = [0, 0, 0];
      for (let j = 0; j < 3; j++) {
        if (ch[j] < 0) continue;
        for (let a = 0; a <= limits[j]; a += 2) {
          ang[j] = a; set(ch[j], ang[j]);
          // the parts beyond this joint follow with a share of its bend (fingers curl together)
          for (let k = j + 1; k < 3; k++) set(ch[k], Math.min(limits[k], a * 0.6));
          const H = posedHand(rig, side, out);
          const pts = [H.tip(ch[j]), ...(j < 2 ? [H.tip(ch[2])] : [])];
          if (pts.some(p => distToAxis(p) <= radius + fingerR)) break;
        }
      }
    };
    FINGERS.forEach(f => S.fingers[f] && close(S.fingers[f], [90, 100, 80]));
    const th = S.fingers.thumb;
    if (th) {
      // the thumb comes round over the other side of the object
      set(th[0], 20, 35);
      close(th, [55, 65, 70]);
    }
  }
  byRig.set(key, out);
  return out;
}

export function applyGrip(rig, pose, side, grip, weight = 1) {
  if (!grip || weight <= 0) return;
  for (const [i, q] of grip) pose.d[i] = weight >= 1 ? q.slice() : qslerp(pose.d[i], q, weight);
}

// how far the gripping fingers' tips and joints are from a cylinder's surface (for tests): { min, max } of
// distance - radius over the fingers' bones' tails that touch it
export function gripContact(rig, side, grip, { radius }) {
  const off = gripOffset(rig, side, { kind: 'power', radius }), axisP = off.pos, axisD = qrot(off.rot, [0, 1, 0]);
  const H = posedHand(rig, side, grip), S = rig.roles.sides[side];
  const d = p => { const v = sub(p, axisP); return length(sub(v, scale(axisD, dot(v, axisD)))) - radius; };
  const tips = FINGERS.filter(f => S.fingers[f]).map(f => d(H.tip(S.fingers[f][2])));
  const inside = FINGERS.filter(f => S.fingers[f]).flatMap(f => S.fingers[f].map(i => d(H.tip(i))));
  return { tips, minAll: Math.min(...inside) };
}
