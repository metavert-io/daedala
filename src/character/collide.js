// A humanoid's body as capsules and masses, for keeping its limbs out of itself and its weight over its feet
// (daedala/character/rig). Plain JavaScript, browser-safe.
//
//   bodyCapsules(rig, { radii, fit, extra }) -> capsules     a capsule per segment (head, neck, chest, abdomen, pelvis, and per
//     side upper arm, forearm, hand, thigh, shin, foot), each between two points fixed to bones ({ bone, at } in the
//     bone's own frame), its radius from `radii` (by name), else fitted to a mesh (`fit`: { positions, skinIndex,
//     skinWeight } in the rest pose: the median distance of the vertices each segment carries, a core inside the
//     surface), else a default for an adult. Adjacent segments (sharing a joint) are never tested against each other.
//     `extra`: what is worn or grows on the body (a hat's crown and brim, a cap's bill, a ponytail): [{ name, bone (a bone
//     name or index), a: [x, y, z], b: [x, y, z] | hang: m, back?, fwd?, r, group }] in the bone's rest frame; `hang`
//     instead of b: the far end that far from a, straight down in the world, or with `back` (and `fwd`, the face's
//     forward in the bone's frame) along normalize(-back f.x, -1, -back f.z) of the face's forward f (hair hanging); or
//     b: { bone, at }, an end carried by another bone, at in that bone's rest frame (a ponytail from its tie on the head
//     to where it lies on the upper back). They are tested against the arms and the legs only (never the head, the
//     neck, the trunk or each other).
//     `sections`: segments ('hand', 'forearm', 'upperarm', 'thigh', 'shin'; true for all five) also measured by direction
//     round their axis, from `fit` (the outer layer's distance in each of 12 sectors, in three bands along it, scaled as
//     the radius is), for where an arm meets a leg: a thigh's bone runs well behind its middle, so a round capsule about
//     it falls several centimetres short of the thigh's front (where a hand rests, seated) and reaches past its inside; a
//     hand is thinner across the palm than any round capsule that covers its width.
//   posed(capsules, world) -> [{ name, a, b, r, rb, section?, rot? }]     the capsules in the world for a pose's fk (rb: a
//     tapered capsule's radius at b, a thigh's at the knee; radiusAt(c, u); radiusToward(c, u, n): its section's reach
//     toward a world direction, else its radius)
//   pairDepth(A, B) -> { depth, normal, q }   two posed capsules' overlap: by their sections where an arm meets a leg
//   penetrations(capsules, world, { only, limit }) -> [{ a, b, depth, normal, pa, pb }]   pairs that overlap
//   clipPenetration(rig, capsules, sampleAt(t, quats, root), { t0, t1, step, limit, allow }) -> { max, worst: [...],
//     frames }  over a baked clip (daedala/character/clip): every step and halfway between, each pair's worst depth
//   worldFromLocal(rig, quats, root) -> { pos, rot }   forward kinematics from three.js-style local quaternions
//   SEGMENT_MASS, massCentre(rig, world) -> [x, y, z]  the body's centre of mass (Winter 2009's segment fractions)
//   supportHull(points) -> hull, insideHull(hull, p, margin) -> signed distance (m, + inside)
import { add, sub, scale, dot, cross, normalize, length, dist, lerp, clamp, qrot, qmul } from './math.js';
import { fk, restPose } from './rig.js';

// a limb's section by direction (bodyCapsules' `sections`): the segments that may have one, how many sectors round the
// axis, the three bands along it, and which percentile of the distances in a sector is its outer surface (the garment
// over the skin: the skin under a sleeve lies inside it)
const SECTIONED = new Set(['hand', 'forearm', 'upperarm', 'thigh', 'shin']);
const SECTION_SECTORS = 12, SECTION_BANDS = [[0.06, 0.36], [0.36, 0.64], [0.64, 0.94]], SECTION_OUTER = 0.8;

const DEFAULT_R = { head: 0.095, neck: 0.055, chest: 0.115, abdomen: 0.115, pelvis: 0.105, upperarm: 0.045, forearm: 0.036, hand: 0.025, thigh: 0.07, shin: 0.048, foot: 0.035 };

// the segments: two ends each ({ bone role, at }: a point in that bone's rest frame, or 'tail'), the bones whose
// vertices fit its radius
function segmentList(rig) {
  const R = rig.roles, out = [], B = rig.bones;
  const len = i => B[i]?.length ?? 0;
  const P = (bone, at = [0, 0, 0]) => ({ bone, at });
  const tail = bone => ({ bone, at: [0, len(bone), 0] });
  const sp = R.spine, last = sp[sp.length - 1];
  const neck0 = R.neck[0] >= 0 ? R.neck[0] : R.head;
  out.push({ name: 'pelvis', a: P(R.sides.L.thigh), b: P(R.sides.R.thigh), bones: [R.pelvis, R.sides.L.hip, R.sides.R.hip], group: 'trunk' });
  // (the trunk's section is an oval, wider than deep: two capsules side by side, each as thick as the trunk is deep)
  for (const [k, x] of [['L', 1], ['R', -1]]) {
    out.push({ name: `abdomen${k}`, a: P(sp[0]), b: P(sp[Math.min(3, sp.length - 1)]), bones: sp.slice(0, 3), group: 'trunk', oval: x });
    out.push({ name: `chest${k}`, a: P(sp[Math.min(3, sp.length - 1)]), b: P(last, [0, len(last) * 0.6, 0]), bones: sp.slice(3), group: 'trunk', oval: x });
  }
  out.push({ name: 'neck', a: P(neck0), b: P(R.head), bones: R.neck.filter(i => i >= 0), group: 'head' });
  out.push({ name: 'head', a: P(R.head, [0, len(R.head) * 0.35, 0]), b: P(R.head, [0, len(R.head) * 0.6, 0]), bones: [R.head, R.jaw].filter(i => i >= 0), group: 'head' });
  for (const s of ['L', 'R']) {
    const S = R.sides[s], mid = S.fingers.middle?.[0] ?? -1, toe = S.toes.filter(i => i >= 0);
    out.push({ name: `upperarm${s}`, a: P(S.upperarm), b: P(S.forearm), bones: [S.upperarm, S.upperarmTwist], side: s, group: 'arm' });
    out.push({ name: `forearm${s}`, a: P(S.forearm), b: P(S.hand), bones: [S.forearm, S.forearmTwist], side: s, group: 'arm' });
    out.push({ name: `hand${s}`, a: P(S.hand, [0, 0.02, 0]), b: mid >= 0 ? P(mid) : tail(S.hand), bones: [S.hand, ...S.metacarpals, ...Object.values(S.fingers).flat()].filter(i => i >= 0), side: s, group: 'arm' });
    out.push({ name: `thigh${s}`, a: P(S.thigh), b: P(S.shin), bones: [S.thigh, S.thighTwist], side: s, group: 'leg', taper: true });
    out.push({ name: `shin${s}`, a: P(S.shin), b: P(S.foot), bones: [S.shin, S.shinTwist], side: s, group: 'leg' });
    out.push({ name: `foot${s}`, a: P(S.foot, [0, -0.02, 0]), b: toe.length ? P(toe[Math.floor(toe.length / 2)]) : tail(S.foot), bones: [S.foot, ...toe], side: s, group: 'leg' });
  }
  return out;
}
// pairs that share a joint (never tested)
const ADJ0 = [['pelvis', 'abdomen'], ['abdomen', 'chest'], ['chest', 'neck'], ['neck', 'head'], ['pelvis', 'thighL'], ['pelvis', 'thighR'], ['pelvis', 'chest'],
  ['chest', 'upperarmL'], ['chest', 'upperarmR'], ['upperarmL', 'forearmL'], ['upperarmR', 'forearmR'], ['forearmL', 'handL'], ['forearmR', 'handR'],
  ['thighL', 'shinL'], ['thighR', 'shinR'], ['shinL', 'footL'], ['shinR', 'footR'], ['abdomen', 'thighL'], ['abdomen', 'thighR'], ['chest', 'head'],
  ['abdomen', 'abdomen'], ['chest', 'chest']];
// (the trunk's halves stand for 'abdomen' and 'chest' in every pair)
const ADJ = ADJ0.flatMap(([a, b]) => { const ex = n => (n === 'abdomen' || n === 'chest' ? [n + 'L', n + 'R'] : [n]); return ex(a).flatMap(x => ex(b).map(y => [x, y])); }).filter(([a, b]) => a !== b);

export function bodyCapsules(rig, { radii = {}, fit = null, percentile = 0.5, scaleR = 1, extra = [], sections = [] } = {}) {
  const segs = segmentList(rig).filter(s => s.a.bone >= 0 && s.b.bone >= 0);
  const W = fk(rig, restPose(rig));
  const pt = (e, w) => add(w.pos[e.bone], qrot(w.rot[e.bone], e.at));
  // fitted: the median (or `percentile`) distance from each segment's axis of the vertices its bones carry most
  let fitted = {};
  // (a section by direction, for the segments named in `sections` ('hand', 'forearm', 'upperarm', 'thigh', 'shin', or true
  // for all five): the vertices' offsets from the axis, kept with how far along it they lie)
  const secOn = segs.map(s => sections === true ? SECTIONED.has(s.name.replace(/[LR]$/, '')) : Array.isArray(sections) && sections.includes(s.name.replace(/[LR]$/, '')));
  const secPts = segs.map(() => []);
  if (fit) {
    const owner = new Map(); segs.forEach((s, k) => { if (!(s.oval < 0)) s.bones.forEach(b => owner.set(b, k)); });
    const d = segs.map(() => []), dEnd = segs.map(() => []);
    const n = fit.positions.length / 3;
    // (the trunk: every vertex in a half's height band that is not carried by an arm or a leg, its section measured
    // front to back about its middle and side to side; the limbs: the distance from their axis)
    const limbBones = new Set(); segs.forEach(s => { if (s.group === 'arm' || s.group === 'leg' || s.group === 'head') s.bones.forEach(b => limbBones.add(b)); });
    for (const s of ['L', 'R']) for (const b of [rig.roles.sides[s].clavicle, rig.roles.sides[s].shoulder]) if (b >= 0) limbBones.add(b);
    const ovals = segs.map((s, k) => (s.oval > 0 ? { k, a: pt(s.a, W), b: pt(s.b, W) } : null)).filter(Boolean);
    for (let v = 0; v < n; v++) {
      let best = -1, bw = 0;
      for (let k = 0; k < 4; k++) { const w = fit.skinWeight[v * 4 + k]; if (w > bw) { bw = w; best = fit.skinIndex[v * 4 + k]; } }
      const p = [fit.positions[v * 3], fit.positions[v * 3 + 1], fit.positions[v * 3 + 2]];
      if (!limbBones.has(best)) for (const o of ovals) if (p[1] > Math.min(o.a[1], o.b[1]) && p[1] < Math.max(o.a[1], o.b[1])) {
        const u = (p[1] - o.a[1]) / (o.b[1] - o.a[1]), c = lerp(o.a, o.b, u); d[o.k].push([p[2] - c[2], Math.abs(p[0] - c[0])]);
      }
      const k = owner.get(best); if (k == null || segs[k].oval) continue;
      const s = segs[k], a = pt(s.a, W), b = pt(s.b, W);
      const ab = sub(b, a), u = dot(sub(p, a), ab) / (dot(ab, ab) || 1);
      if (u < 0.05 || u > 0.95) continue;                                // (the ends: where the next segment takes over)
      d[k].push(length(sub(p, add(a, scale(ab, u)))));
      if (secOn[k]) secPts[k].push([u, sub(p, add(a, scale(ab, u)))]);
      // (a thigh narrows to the knee: its last quarter measured on its own)
      if (s.taper && u > 0.72) dEnd[k].push(length(sub(p, add(a, scale(ab, u)))));
    }
    const pick = (a, q) => { a.sort((x, y) => x - y); return a[Math.floor(a.length * q)]; };
    segs.forEach((s, k) => {
      if (s.oval) {
        // (the trunk's middle lies in front of the spine: its depth about that middle, its half width side to side)
        const src = d[segs.findIndex(o => o.name === s.name.replace(/R$/, 'L'))];
        if (src.length > 8) { const zs = src.map(e => e[0]), lo = pick(zs, 0.06), hi = pick(zs, 0.94), zc = (lo + hi) / 2, depth = (hi - lo) / 2, half = pick(src.map(e => e[1]), 0.9); fitted[s.name] = depth; fitted[s.name + ':x'] = Math.max(0, half - depth); fitted[s.name + ':z'] = zc; }
      }
      else if (d[k].length > 8) { fitted[s.name] = pick(d[k], percentile); if (s.taper && dEnd[k].length > 8) fitted[s.name + ':b'] = pick(dEnd[k], percentile); }
    });
  }
  const base = n => n.replace(/[LR]$/, '');
  // (each sectioned segment's surface by direction: SECTION_SECTORS sectors round its axis in three bands along it, the
  // outer layer's distance in each (the SECTION_OUTER percentile: the garment over the skin), scaled as the radius is; in
  // the frame of the bone its first end hangs on, so it turns with the limb)
  const sectionOf = k => {
    const s = segs[k], P = secPts[k]; if (P.length < 24) return null;
    const a = pt(s.a, W), b = pt(s.b, W), ax = normalize(sub(b, a));
    let e1 = sub([0, 0, 1], scale(ax, ax[2])); if (length(e1) < 0.3) e1 = sub([1, 0, 0], scale(ax, ax[0]));
    e1 = normalize(e1); const e2 = cross(ax, e1), N = SECTION_SECTORS;
    const sector = o => { let g = Math.atan2(dot(o, e2), dot(o, e1)); if (g >= Math.PI) g -= 2 * Math.PI; return Math.min(N - 1, Math.floor((g + Math.PI) / (2 * Math.PI) * N)); };
    const r = SECTION_BANDS.map(([u0, u1]) => {
      const bins = Array.from({ length: N }, () => []);
      for (const [u, o] of P) if (u >= u0 && u <= u1) bins[sector(o)].push(length(o));
      const row = bins.map(v => { v.sort((x, y) => x - y); return v.length >= 3 ? +(v[Math.min(v.length - 1, Math.floor(v.length * SECTION_OUTER))] * scaleR).toFixed(5) : null; });
      // (a sector the mesh leaves too thin (a limb's inside where it meets the body, a sparse mesh) between its nearest
      // measured neighbours round the axis)
      if (row.every(v => v == null)) return row;
      return row.map((v, j) => {
        if (v != null) return v;
        let a = 1, b = 1; while (row[(j - a + N) % N] == null) a++; while (row[(j + b) % N] == null) b++;
        return +(row[(j - a + N) % N] + (row[(j + b) % N] - row[(j - a + N) % N]) * a / (a + b)).toFixed(5);
      });
    });
    const q = W.rot[s.a.bone], qc = [-q[0], -q[1], -q[2], q[3]];
    return { e1: qrot(qc, e1), e2: qrot(qc, e2), u: SECTION_BANDS.map(([u0, u1]) => (u0 + u1) / 2), r };
  };
  // (the trunk's halves set apart by its width less its depth; a hand no thicker than a hand)
  const caps = segs.map(s => {
    let r = (radii[s.name] ?? radii[base(s.name)] ?? fitted[s.name] ?? DEFAULT_R[base(s.name)] ?? 0.04) * scaleR;
    if (/^hand/.test(s.name)) r = Math.min(r, 0.024);
    const c = { name: s.name, a: s.a, b: s.b, side: s.side ?? null, group: s.group, r };
    // (tapered: the radius at its b end, narrowing linearly from a; never wider than at a)
    if (s.taper && fitted[s.name + ':b'] != null && !radii[s.name] && !radii[base(s.name)]) c.rb = Math.min(r, fitted[s.name + ':b'] * scaleR);
    if (secOn[segs.indexOf(s)]) { const sec = sectionOf(segs.indexOf(s)); if (sec) c.section = sec; }
    if (s.oval) { const x = (fitted[s.name + ':x'] ?? radii[base(s.name) + 'X'] ?? 0.05) * s.oval, z = fitted[s.name + ':z'] ?? 0.02; c.a = { ...s.a, shift: [x, 0, z] }; c.b = { ...s.b, shift: [x, 0, z] }; }
    return c;
  });
  // (a trunk half's sideways shift is along the figure's own left, in its bone's frame)
  for (const c of caps) for (const e of [c.a, c.b]) if (e.shift) { const q = W.rot[e.bone]; e.shift = qrot([-q[0], -q[1], -q[2], q[3]], e.shift); }
  // (worn things and hair, on their bones; never against the head, the neck, the trunk or one another)
  const boneOf = b => (typeof b === 'number' ? b : rig.bones.findIndex(x => x.name === b));
  const worn = new Set();
  for (const e of extra ?? []) {
    const bi = boneOf(e.bone); if (bi < 0) continue;
    // (an end carried by another bone: `b: { bone, at }`, at in that bone's rest frame (a ponytail from its tie on the
    // head to where it lies on the upper back))
    const bOther = e.b && !Array.isArray(e.b) && e.b.bone != null ? boneOf(e.b.bone) : null;
    if (bOther != null && bOther < 0) continue;
    const c = { name: e.name, a: { bone: bi, at: e.a.slice() }, b: bOther != null ? { bone: bOther, at: e.b.at.slice() } : e.hang != null ? { bone: bi, at: e.a.slice(), hang: e.hang, back: e.back ?? 0, fwd: e.fwd ?? [0, 0, 1] } : { bone: bi, at: e.b.slice() }, side: null, group: e.group ?? 'worn', r: e.r };
    worn.add(caps.length); caps.push(c);
  }
  const idx = new Map(caps.map((c, i) => [c.name, i])), adj = new Set();
  for (const [x, y] of ADJ) if (idx.has(x) && idx.has(y)) { adj.add(`${idx.get(x)}|${idx.get(y)}`); adj.add(`${idx.get(y)}|${idx.get(x)}`); }
  for (const i of worn) for (let j = 0; j < caps.length; j++) if (j !== i && (worn.has(j) || caps[j].group === 'head' || caps[j].group === 'trunk')) { adj.add(`${i}|${j}`); adj.add(`${j}|${i}`); }
  const pairs = [];
  for (let i = 0; i < caps.length; i++) for (let j = i + 1; j < caps.length; j++) if (!adj.has(`${i}|${j}`)) pairs.push([i, j]);
  return { caps, pairs, index: idx };
}
export function posed(C, world) {
  const end = e => {
    const p = add(world.pos[e.bone], qrot(world.rot[e.bone], e.shift ? add(e.at, e.shift) : e.at));
    if (e.hang == null) return p;
    if (!e.back) return [p[0], p[1] - e.hang, p[2]];
    const f = qrot(world.rot[e.bone], e.fwd), d = [-e.back * f[0], -1, -e.back * f[2]], L = length(d);
    return add(p, scale(d, e.hang / L));
  };
  return C.caps.map(c => ({ name: c.name, a: end(c.a), b: end(c.b), r: c.r, rb: c.rb, group: c.group, side: c.side, ...(c.section ? { section: c.section, rot: world.rot[c.a.bone] } : {}) }));
}
// a capsule's radius at a point along it (0 at a, 1 at b): tapered ones narrow from r to rb
export const radiusAt = (c, u) => (c.rb != null ? c.r + (c.rb - c.r) * u : c.r);
// how far a posed capsule reaches from its axis toward a direction n (world, unit) at u along it: its section's surface
// that way where it has one (between the sectors' and the bands' middles), else its radius
export function radiusToward(c, u, n) {
  const S = c.section; if (!S || !c.rot) return radiusAt(c, u);
  const nl = qrot([-c.rot[0], -c.rot[1], -c.rot[2], c.rot[3]], n), x = dot(nl, S.e1), y = dot(nl, S.e2);
  if (x * x + y * y < 1e-8) return radiusAt(c, u);
  const N = S.r[0].length, f = ((Math.atan2(y, x) + Math.PI) / (2 * Math.PI)) * N - 0.5, k0 = Math.floor(f), w = f - k0;
  const i0 = ((k0 % N) + N) % N, i1 = (i0 + 1) % N;
  const at = r => (r[i0] == null ? r[i1] : r[i1] == null ? r[i0] : r[i0] + (r[i1] - r[i0]) * w);
  let j = 0; while (j < S.u.length - 2 && u > S.u[j + 1]) j++;
  const t = clamp((u - S.u[j]) / (S.u[j + 1] - S.u[j]), 0, 1), r0 = at(S.r[j]), r1 = at(S.r[j + 1]);
  const v = r0 == null ? r1 : r1 == null ? r0 : r0 + (r1 - r0) * t;
  return v == null ? radiusAt(c, u) : v;
}
// how far two posed capsules overlap (m; negative: apart), with the closest points and the normal from B toward A. Where
// an arm meets a leg (a hand or a forearm resting on a thigh) each is measured by its section toward the other when it
// has one: a round capsule about a thigh's bone falls short of its front, about a hand it is thicker than the palm
export function pairDepth(A, B) {
  const q = segSeg(A.a, A.b, B.a, B.b), n = q.d > 1e-9 ? scale(sub(q.c1, q.c2), 1 / q.d) : [0, 1, 0];
  const armLeg = (A.group === 'arm' && B.group === 'leg') || (A.group === 'leg' && B.group === 'arm');
  const rA = armLeg ? radiusToward(A, q.s, scale(n, -1)) : radiusAt(A, q.s), rB = armLeg ? radiusToward(B, q.t, n) : radiusAt(B, q.t);
  return { depth: rA + rB - q.d, normal: n, q };
}
// the closest points of two segments (Ericson, Real-Time Collision Detection 5.1.9)
export function segSeg(p1, q1, p2, q2) {
  const d1 = sub(q1, p1), d2 = sub(q2, p2), r = sub(p1, p2), a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r);
  let s, t;
  if (a <= 1e-12 && e <= 1e-12) { s = 0; t = 0; }
  else if (a <= 1e-12) { s = 0; t = clamp(f / e, 0, 1); }
  else {
    const c = dot(d1, r);
    if (e <= 1e-12) { t = 0; s = clamp(-c / a, 0, 1); }
    else {
      const b = dot(d1, d2), den = a * e - b * b;
      s = den > 1e-12 ? clamp((b * f - c * e) / den, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = clamp(-c / a, 0, 1); } else if (t > 1) { t = 1; s = clamp((b - c) / a, 0, 1); }
    }
  }
  const c1 = add(p1, scale(d1, s)), c2 = add(p2, scale(d2, t));
  return { c1, c2, d: dist(c1, c2), s, t };
}
export function penetrations(C, world, { only = null, limit = 0, P = null } = {}) {
  const ps = P ?? posed(C, world), out = [];
  for (const [i, j] of C.pairs) {
    if (only && !only.has(i) && !only.has(j)) continue;
    const A = ps[i], B = ps[j], { depth, normal, q } = pairDepth(A, B);
    if (depth > limit) out.push({ a: A.name, b: B.name, i, j, depth, normal, pa: q.c1, pb: q.c2 });
  }
  return out;
}

// world positions and rotations from local quaternions (each in its parent's frame; the root's in the model's) and the
// root bone's position: what a clip's sampler gives
export function worldFromLocal(rig, quats, root) {
  const n = rig.count, pos = new Array(n), rot = new Array(n);
  for (let i = 0; i < n; i++) {
    const b = rig.bones[i], q = [quats[i * 4], quats[i * 4 + 1], quats[i * 4 + 2], quats[i * 4 + 3]];
    if (b.parent < 0) { pos[i] = [root[0], root[1], root[2]]; rot[i] = q; continue; }
    const pr = rot[b.parent];
    pos[i] = add(pos[b.parent], qrot(pr, b.restLocalPos)); rot[i] = qmul(pr, q);
  }
  return { pos, rot };
}
// a baked clip checked for the body passing through itself: at every step and halfway between (where playback blends),
// each pair's worst depth and when; `allow`: names of pairs ('handL|thighL') given a larger limit ({ pair: metres })
export function clipPenetration(rig, C, sampleAt, { t0 = 0, t1 = 1, step = 1 / 30, limit = 0.005, allow = {} } = {}) {
  const quats = new Float32Array(rig.count * 4), root = new Float32Array(3), worst = new Map();
  let frames = 0, max = 0, over = 0;
  for (let t = t0; t <= t1 + 1e-9; t += step / 2) {
    sampleAt(t, quats, root);
    const w = worldFromLocal(rig, quats, root);
    for (const p of penetrations(C, w, { limit: 0 })) {
      const key = `${p.a}|${p.b}`, lim = allow[key] ?? allow[`${p.b}|${p.a}`] ?? limit, ex = p.depth - lim;
      const cur = worst.get(key);
      if (!cur || p.depth > cur.depth) worst.set(key, { pair: key, depth: +p.depth.toFixed(4), t: +t.toFixed(3), limit: lim, frames: (cur?.frames ?? 0) });
      if (ex > 0) { worst.get(key).frames++; over++; max = Math.max(max, ex); }
    }
    frames++;
  }
  const list = [...worst.values()].sort((a, b) => (b.depth - b.limit) - (a.depth - a.limit));
  return { samples: frames, overLimit: over, maxOver: +max.toFixed(4), worst: list };
}

// ---------------------------------------------------------------------------------------------- mass
// segment masses as fractions of the body's, and where each one's centre lies from its proximal end (Winter,
// Biomechanics and Motor Control of Human Movement, 2009, table 4.1, after Dempster)
export const SEGMENT_MASS = { headNeck: [0.081, 1.0], trunk: [0.497, 0.5], upperArm: [0.028, 0.436], forearm: [0.016, 0.43], hand: [0.006, 0.506], thigh: [0.1, 0.433], shank: [0.0465, 0.433], foot: [0.0145, 0.5] };
export function massCentre(rig, world) {
  const R = rig.roles, P = i => world.pos[i];
  let m = 0, c = [0, 0, 0];
  const add_ = (frac, p) => { c = add(c, scale(p, frac)); m += frac; };
  const at = (a, b, k) => lerp(a, b, k);
  const hipMid = scale(add(P(R.sides.L.thigh), P(R.sides.R.thigh)), 0.5), shMid = scale(add(P(R.sides.L.upperarm), P(R.sides.R.upperarm)), 0.5);
  add_(SEGMENT_MASS.trunk[0], at(hipMid, shMid, SEGMENT_MASS.trunk[1]));
  const head = R.head >= 0 ? add(P(R.head), qrot(world.rot[R.head], [0, rig.bones[R.head].length * 0.3, 0])) : shMid;
  add_(SEGMENT_MASS.headNeck[0], head);
  for (const s of ['L', 'R']) {
    const S = R.sides[s], toe = S.toes.filter(i => i >= 0);
    add_(SEGMENT_MASS.upperArm[0], at(P(S.upperarm), P(S.forearm), SEGMENT_MASS.upperArm[1]));
    add_(SEGMENT_MASS.forearm[0], at(P(S.forearm), P(S.hand), SEGMENT_MASS.forearm[1]));
    add_(SEGMENT_MASS.hand[0], add(P(S.hand), qrot(world.rot[S.hand], [0, 0.05, 0])));
    add_(SEGMENT_MASS.thigh[0], at(P(S.thigh), P(S.shin), SEGMENT_MASS.thigh[1]));
    add_(SEGMENT_MASS.shank[0], at(P(S.shin), P(S.foot), SEGMENT_MASS.shank[1]));
    add_(SEGMENT_MASS.foot[0], toe.length ? at(P(S.foot), P(toe[Math.floor(toe.length / 2)]), 0.5) : P(S.foot));
  }
  return scale(c, 1 / m);
}
// a convex hull of points on the ground (x, z), and how far inside it a point lies (negative: outside)
export function supportHull(points) {
  const p = points.map(q => [q[0], q[2]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], hi = [];
  for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (const q of p.slice().reverse()) { while (hi.length >= 2 && cr(hi[hi.length - 2], hi[hi.length - 1], q) <= 0) hi.pop(); hi.push(q); }
  return lo.slice(0, -1).concat(hi.slice(0, -1));
}
export function insideHull(hull, p) {
  const x = p[0], z = p[2];
  if (hull.length < 3) { let d = Infinity; for (let i = 0; i < hull.length; i++) { const a = hull[i], b = hull[(i + 1) % hull.length]; d = Math.min(d, segDist2(a, b, x, z)); } return -d; }
  let inside = true, d = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length];
    if ((b[0] - a[0]) * (z - a[1]) - (b[1] - a[1]) * (x - a[0]) < 0) inside = false;
    d = Math.min(d, segDist2(a, b, x, z));
  }
  return inside ? d : -d;
}
function segDist2(a, b, x, z) { const dx = b[0] - a[0], dz = b[1] - a[1], u = clamp(((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1), 0, 1); return Math.hypot(x - a[0] - dx * u, z - a[1] - dz * u); }
void length;
