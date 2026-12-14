// Coordinates on a body's skin, for shading what the mesh is too coarse to model: the hands' joints, nails, creases,
// tendons and palms, from a fitted skeleton and the rest-pose mesh. Plain JavaScript, browser-safe, deterministic.
//
//   handCoords(bones, positions, normals, { isSkin, names }) -> Float32Array(n * 4), per vertex
//     [along, across, dorsal, finger]:
//       along   on a finger: 0 at its knuckle, 1 at its middle joint, 2 at its last joint, 3 at its tip (a thumb: 0 at its
//               base by the wrist, 1 at its knuckle, 2 at its last joint, 3 at its tip); over the hand itself, -1 at the
//               wrist to 0 at the knuckles, a little below -1 on the wrist; -9 off the hands
//       across  on a finger: the offset from its axis over its own radius (-1..1, + toward the little finger); on the hand,
//               0 on the index finger's side to 1 on the little finger's
//       dorsal  +1 on the back, -1 on the palm side (round a finger: the cosine from its back)
//       finger  1 thumb .. 5 little finger; 0 the hand itself
//   bones: [{ name, head, tail }] in the mesh's rest space (a MakeHuman skeleton by default: wrist.L, finger1-1.L ..
//   finger5-3.L); positions, normals: flat [x, y, z]; isSkin(i): which vertices count (others get -9)
//   names: { wrist: s => name, finger: (k, j, s) => name } for another skeleton's names
//
// The back of the hand is the knuckle row's side away from the thumb's tip (the plane through the wrist, the index and
// the little finger's knuckles); a thumb's back is turned a further 60 degrees away from the fingers, as its nail is.
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]);
const nrm = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

export const HAND_OFF = -9;
const MH_NAMES = { wrist: s => `wrist.${s}`, finger: (k, j, s) => `finger${k}-${j}.${s}` };

// the frame of one hand: its joints, axes and fingers' segments
function handFrame(by, names, s) {
  const W = by(names.wrist(s)); if (!W) return null;
  const fingers = [];
  for (let k = 1; k <= 5; k++) {
    const b = [1, 2, 3].map(j => by(names.finger(k, j, s)));
    if (b.some(x => !x)) return null;
    fingers.push({ k, J: [b[0].head, b[1].head, b[2].head, b[2].tail] });
  }
  const M2 = fingers[1].J[0], M5 = fingers[4].J[0], M = [2, 3, 4, 5].map(k => fingers[k - 1].J[0]).reduce((a, p) => add(a, p, 0.25), [0, 0, 0]);
  const A = nrm(sub(M, W.head)), handLen = len(sub(M, W.head));
  let D = nrm(cross(sub(M2, W.head), sub(M5, W.head)));
  if (dot(D, sub(fingers[0].J[3], W.head)) > 0) D = D.map(x => -x);          // the thumb's tip is on the palm's side
  let L = sub(M5, M2); L = nrm(add(L, A, -dot(L, A)));                        // across, toward the little finger
  const span = Math.max(1e-4, dot(sub(M5, M2), L));
  for (const f of fingers) {
    f.seg = [0, 1, 2].map(i => {
      const a = f.J[i], b = f.J[i + 1], t = nrm(sub(b, a));
      let d = nrm(add(D, t, -dot(D, t)));
      if (f.k === 1) {
        // (the thumb is turned: its nail faces away from the fingers as much as back)
        const away = nrm(add(L.map(x => -x), t, -dot(L, t) * -1)), c = Math.cos(Math.PI / 3), si = Math.sin(Math.PI / 3);
        d = nrm(add(d.map(x => x * c), away, si));
        d = nrm(add(d, t, -dot(d, t)));
      }
      let l = nrm(cross(t, d)); if (dot(l, L) < 0) l = l.map(x => -x);
      return { a, b, t, d, l, len: Math.max(1e-5, len(sub(b, a))), r: 0.009 };
    });
  }
  return { W: W.head, M, M2, A, D, L, span, handLen, fingers };
}

// the nearest point on a finger's chain of segments: which segment, how far along it (0..1; the last runs on past the
// bone's tail onto the fingertip's pad), the distance
function onFinger(f, p) {
  let best = null;
  f.seg.forEach((g, i) => {
    let u = dot(sub(p, g.a), g.t) / g.len;
    u = i === 2 ? Math.max(0, Math.min(1.35, u)) : Math.max(0, Math.min(1, u));
    const q = add(g.a, g.t, u * g.len), v = sub(p, q), d = len(v);
    if (!best || d < best.d) best = { i, u, d, v };
  });
  return best;
}

export function handCoords(bones, positions, normals, { isSkin = () => true, names = MH_NAMES } = {}) {
  const n = positions.length / 3, out = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) out[i * 4] = HAND_OFF;
  const map = new Map(bones.map(b => [b.name, b])), by = name => map.get(name);
  for (const s of ['L', 'R']) {
    const H = handFrame(by, names, s); if (!H) continue;
    const P = i => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
    // (the vertices of this hand: past the wrist toward the fingers, within a hand's length and a half of the wrist)
    const near = [];
    for (let i = 0; i < n; i++) {
      if (!isSkin(i)) continue;
      const p = P(i), rel = sub(p, H.W);
      if (len(rel) > H.handLen * 2.6) continue;
      const along = dot(rel, H.A) / H.handLen - 1;
      if (along < -1.3) continue;
      near.push(i);
    }
    // (each finger segment's radius: the median distance of the vertices nearest it, so a finger's coordinates scale
    // with the finger)
    const owner = new Map(), dists = H.fingers.map(() => [[], [], []]);
    for (const i of near) {
      const p = P(i); let best = null;
      for (const f of H.fingers) { const o = onFinger(f, p); if (!best || o.d < best.o.d) best = { f, o }; }
      owner.set(i, best);
      if (best.o.u > 0.05 && best.o.u < 0.95 && best.o.d < 0.016) dists[best.f.k - 1][best.o.i].push(best.o.d);
    }
    H.fingers.forEach((f, k) => f.seg.forEach((g, j) => { const a = dists[k][j].sort((x, y) => x - y); if (a.length > 4) g.r = a[a.length >> 1]; }));
    for (const i of near) {
      const p = P(i), { f, o } = owner.get(i), g = f.seg[o.i], along = o.i + o.u;
      const isFinger = o.d < g.r * 1.7 && (f.k === 1 ? along > 0.85 : along > 0.02);
      if (isFinger) {
        const v = o.d > 1e-7 ? o.v.map(x => x / o.d) : g.d;
        out[i * 4] = along; out[i * 4 + 1] = Math.max(-1.5, Math.min(1.5, dot(o.v, g.l) / g.r));
        out[i * 4 + 2] = dot(v, g.d); out[i * 4 + 3] = f.k;
      } else {
        const rel = sub(p, H.W), N = [normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2]];
        out[i * 4] = Math.min(0, dot(rel, H.A) / H.handLen - 1); out[i * 4 + 1] = dot(sub(p, H.M2), H.L) / H.span;
        out[i * 4 + 2] = Math.max(-1, Math.min(1, dot(nrm(N), H.D))); out[i * 4 + 3] = 0;
      }
    }
  }
  return out;
}
