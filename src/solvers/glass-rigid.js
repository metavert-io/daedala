// Glass shards as rigid bodies that collide (Rapier, WebAssembly): with each other, the stands and the floor, and the
// targets either side along the line, so that they pile, slide, settle and ring rather than pass through what stands in
// their way. Each piece is the convex hull of its prism's corners (the polygon on each face, the glass's thickness between),
// shrunk by a hair so neighbours that met along a crack do not start out pressed into each other (its mass the piece's own,
// not the shrunk hull's); it stays fixed in the
// pane until its release time (or for ever, held by a clamp), then flies with the velocity and spin the impact gave it
// (glass-shards.js's launchAnnealed / launchTempered: the ball's momentum, unchanged). Fast pieces use continuous collision
// detection. Contacts are glass on concrete or steel: restitution 0.25, friction 0.4 (chosen, as in glass-shards.js).
//
// A strike hard enough snaps a shard: the largest change of velocity at any of its corners over the step (Rapier's contact
// force, and the piece's own turn);
// the strike's bending stress E' v / (2 c) (Vandenberghe et al. 2013), concentrated 3x at the corner it lands on (chosen),
// against annealed glass's characteristic strength 45 MPa (EN 16612), on a shard more than six thicknesses long, as in
// glass-shards.js; it breaks across its long axis a quarter to three fifths along.
//
// Gates: a target either side (a pane, a plate) is a fixed box until the ball goes through it, and from then on a frame
// of boxes round the hole the ball made (a square of half-width `hole.r` round where it crossed), so a shard flung at it
// strikes it, bounces or breaks, or goes through the hole once it is there.
//
// createShardWorld(R, { pieces: [{ front, back, t, v, w, held }] (as createShards), frame: { origin, U, V, N },
//   thickness, rho, gravity, statics: [{ min, max }] (fixed boxes, world), floor (y of the floor, a box under it),
//   gates: [{ min, max, hole: { at: [x, y, z], r, t } }], dt (s a step, 1/2000), gap (m the hulls are shrunk by),
//   lazy (a piece is a body only once let go), studio: { min, max } (a piece leaving it is gone), lengthUnit (0.25),
//   settle (true: a piece at rest is fixed where it lies),
//   record: { fast, fastFor, mid, midFor, slow } (frames kept a second: 1000 for the first 0.1 s, 240 to 0.3 s, 120 after),
//   maxGen, seed, strength, concentration, hitEvery (s between a piece's hit events, 0.015) })
//   -> { step(dt), time, pose(i, p, q), pieces (with children appended), events (since the last step), allEvents (with
//        record), momentum(), injected (the momentum the launches put in), skipped (what the launches of pieces broken
//        up or gone before them would have: injected + skipped is what launchAnnealed gave), gateHits (strikes by gate),
//        tracks (with record: per piece its kept frames), frameTimes, awake(), world }
// createShardWorldJob(R, o, batch) yields every `batch` pieces made (a page builds the world over frames); its return
//   value is the world.
// shardTracks(pieces, tracks, frameTimes) -> { pose(i, t, p, q), poseIf(i, t, p, q) } plays a recorded run back
//   (interpolated between consecutive kept frames; held between a piece's records when it did not move).
import { polyCentroid, polyArea, glassRandom, SODA_LIME } from './glass-cracks.js';
import { fromBasis, qmul, qrot, splitPoly } from './glass-shards.js';

const G0 = 9.81;

export function createShardWorld(R, o) {
  const it = createShardWorldJob(R, o, Infinity); let r = it.next(); while (!r.done) r = it.next(); return r.value;
}

export function* createShardWorldJob(R, o, batch = 200) {
  const F = o.frame, h = o.thickness, rho = o.rho ?? SODA_LIME.rho, g = o.gravity ?? G0, dt = o.dt ?? 1 / 2000;
  const e = o.restitution ?? 0.25, mu = o.friction ?? 0.4, gap = o.gap ?? 0.0003, maxGen = o.maxGen ?? 3;
  const Ep = SODA_LIME.E / (1 - SODA_LIME.nu ** 2), cPlate = Math.sqrt(Ep / rho), fk = o.strength ?? 45e6, kc = o.concentration ?? 3;
  const rnd = glassRandom(o.seed ?? 13), hitEvery = o.hitEvery ?? 0.015;
  const world = new R.World({ x: 0, y: -g, z: 0 });
  world.timestep = dt;
  // (Rapier caps a body's speed at about 400 lengthUnits a second: 0.25 lets the chips the ball drives out fly at their 60
  // m/s and more, and keeps its tolerances a fraction of a millimetre)
  world.lengthUnit = o.lengthUnit ?? 0.25;
  const queue = new R.EventQueue(true);
  const q0 = fromBasis(F.U, F.V, F.N);
  const W = (u, v, z = 0) => [F.origin[0] + F.U[0] * u + F.V[0] * v + F.N[0] * z, F.origin[1] + F.U[1] * u + F.V[1] * v + F.N[1] * z, F.origin[2] + F.U[2] * u + F.V[2] * v + F.N[2] * z];
  const fixedBox = (min, max) => {
    const c = [0, 1, 2].map(k => (min[k] + max[k]) / 2), hs = [0, 1, 2].map(k => Math.max((max[k] - min[k]) / 2, 1e-4));
    const b = world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(c[0], c[1], c[2]));
    world.createCollider(R.ColliderDesc.cuboid(hs[0], hs[1], hs[2]).setFriction(mu).setRestitution(e), b);
    return b;
  };
  // the floor and the fixed things round the station
  const floorY = o.floor ?? 0;
  fixedBox([-50, floorY - 1, -50], [50, floorY, 50]);
  for (const b of o.statics ?? []) fixedBox(b.min, b.max);
  // the targets either side: whole until the ball goes through, then a frame round its hole
  const gateOf = new Map(), gateHits = {};
  const gateBox = (gt, min, max) => { const b = fixedBox(min, max), col = b.collider(0); col.setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS); col.setContactForceEventThreshold(1e-3); gateOf.set(col.handle, gt); return b; };
  const gates = (o.gates ?? []).map(gt => { const g2 = { ...gt, open: false }; g2.body = gateBox(g2, gt.min, gt.max); return g2; });
  const openGate = gt => {
    world.removeRigidBody(gt.body); gt.open = true;
    const { at, r } = gt.hole, lo = gt.min, hi = gt.max;
    // the pane lies across x: the frame of boxes round the hole in y and z
    const y0 = at[1] - r, y1 = at[1] + r, z0 = at[2] - r, z1 = at[2] + r;
    gt.frame = [];
    if (y0 > lo[1]) gt.frame.push(gateBox(gt, [lo[0], lo[1], lo[2]], [hi[0], y0, hi[2]]));
    if (y1 < hi[1]) gt.frame.push(gateBox(gt, [lo[0], y1, lo[2]], [hi[0], hi[1], hi[2]]));
    if (z0 > lo[2]) gt.frame.push(gateBox(gt, [lo[0], Math.max(y0, lo[1]), lo[2]], [hi[0], Math.min(y1, hi[1]), z0]));
    if (z1 < hi[2]) gt.frame.push(gateBox(gt, [lo[0], Math.max(y0, lo[1]), z1], [hi[0], Math.min(y1, hi[1]), hi[2]]));
  };

  const pieces = [], bodyOf = [], pieceOfCollider = new Map();
  let time = 0, asked = 0, events = [];
  const allEvents = [], rec = o.record ?? null;
  const tracks = [], frameTimes = [];
  const emit = ev => { events.push(ev); if (rec) allEvents.push(ev); };
  // a piece's corners about its centroid (pane axes), the hull shrunk by the gap toward its middle
  const cornersOf = (fr, bk) => {
    const pts = [];
    for (let k = 0; k < fr.length; k += 2) for (const [P, z] of [[fr, -h / 2], [bk, h / 2]]) {
      const x = P[k], y = P[k + 1], l = Math.hypot(x, y), s = l > gap * 2 ? (l - gap) / l : 0.5;
      pts.push(x * s, y * s, z * (1 - gap / h));
    }
    return Float32Array.from(pts);
  };
  const addBody = (pc, p, q, dynamic, v, w) => {
    const hull = cornersOf(pc.front, pc.back);
    let desc = R.ColliderDesc.convexHull(hull);
    if (!desc) desc = R.ColliderDesc.cuboid(Math.max(pc.rb * 0.5, 1e-3), Math.max(pc.rb * 0.5, 1e-3), h / 2);
    desc.setMass(pc.mass).setFriction(mu).setRestitution(e).setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(pc.mass * 400);
    // dynamic: flying; 'pane': in the pane, not yet let go (dynamic, asleep, without gravity until its time: a moving
    // neighbour that strikes it pushes it with its own mass); fixed: held by a clamp
    const bd = (dynamic ? R.RigidBodyDesc.dynamic() : R.RigidBodyDesc.fixed()).setTranslation(p[0], p[1], p[2]).setRotation({ x: q[0], y: q[1], z: q[2], w: q[3] });
    if (dynamic === 'pane') bd.setGravityScale(0).setSleeping(!!o.paneAsleep);
    else if (dynamic) { bd.setLinvel(v[0], v[1], v[2]).setAngvel({ x: w[0], y: w[1], z: w[2] }).setCcdEnabled(!o.noCcd && (Math.hypot(...v) > 2 || Math.hypot(...w) * pc.rb > 2)); }
    const body = world.createRigidBody(bd), col = world.createCollider(desc, body);
    bodyOf[pc.id] = body; pieceOfCollider.set(col.handle, pc.id);
    return body;
  };
  const props = (front, back, extra) => {
    const mean = front.map((x, k) => (x + back[k]) / 2), c = polyCentroid(mean);
    const fr = front.map((x, k) => x - c[k & 1]), bk = back.map((x, k) => x - c[k & 1]);
    // (its area the mean of its two faces', as the launch weighs it: a cone's wedge is wider on the back face)
    const A = (Math.abs(polyArea(fr)) + Math.abs(polyArea(bk))) / 2, m = rho * A * h;
    let rb = 0; for (let k = 0; k < fr.length; k += 2) rb = Math.max(rb, Math.hypot(fr[k], fr[k + 1], h / 2), Math.hypot(bk[k], bk[k + 1], h / 2));
    let ax = [1, 0], best = 0; for (let k = 0; k < fr.length; k += 2) { const d = Math.hypot(fr[k], fr[k + 1]); if (d > best) { best = d; ax = [fr[k] / d, fr[k + 1] / d]; } }
    return { front: fr, back: bk, c, area: A, mass: m, rb, axis: ax, gen: 0, parent: -1, born: 0, died: Infinity, lastHit: -1, ...extra };
  };
  const keepPose = (i, k) => {
    const b = bodyOf[i]; if (!b) return;
    const t = b.translation(), r = b.rotation(), tr = tracks[i] ?? (tracks[i] = { f: [], p: [] }), last = tr.p.length - 7;
    const pose = [t.x, t.y, t.z, r.x, r.y, r.z, r.w];
    if (last >= 0 && tr.f[tr.f.length - 1] !== k) {
      const L = tr.p; let moved = Math.hypot(pose[0] - L[last], pose[1] - L[last + 1], pose[2] - L[last + 2]);
      moved += (1 - Math.abs(pose[3] * L[last + 3] + pose[4] * L[last + 4] + pose[5] * L[last + 5] + pose[6] * L[last + 6])) * pc_rb(i);
      if (moved < 2e-5) return;
      // (still until the frame before: kept there too, so playback moves it from there, not from its last record)
      const lf = tr.f[tr.f.length - 1];
      if (lf < k - 1) { tr.f.push(k - 1); for (let j = 0; j < 7; j++) tr.p.push(L[last + j]); }
    }
    tr.f.push(k); for (const x of pose) tr.p.push(x);
  };
  const pc_rb = i => pieces[i].rb;

  // the pieces in the pane where they lie until they are let go (lazy: a piece becomes a body only when it is let go: for a
  // tempered pane's ten thousand fragments, which do not push one another out of the pane but fall from it)
  const lazy = !!o.lazy;
  let made = 0;
  for (const src of o.pieces) {
    const pc = props(src.front, src.back, { id: pieces.length, held: !!src.held, release: src.t ?? 0, times: src.times, launch: { v: src.v ?? [0, 0, 0], w: src.w ?? [0, 0, 0] } });
    pieces.push(pc);
    if (!lazy || pc.held) addBody(pc, W(pc.c[0], pc.c[1]), q0, pc.held ? false : 'pane');
    else bodyOf[pc.id] = null, pc.rest = W(pc.c[0], pc.c[1]);
    if (++made % batch === 0) yield made;
  }
  // the pane still standing (lazy: its fragments are not bodies): slabs a few fragments across, each there while every
  // fragment in it stands and gone when the first is let go, so falling fragments land on what stands and slide down its
  // faces instead of passing through it (o.standing: the slab's width, m; default 4 fragments' when lazy)
  const tileOf = new Int32Array(pieces.length).fill(-1), tiles = [], tileBodies = new Set();
  const standing = lazy ? (o.standing ?? 4 * Math.sqrt(pieces.reduce((a, pc) => a + pc.area, 0) / Math.max(pieces.length, 1))) : 0;
  if (standing > 0) {
    const key = new Map();
    for (const pc of pieces) {
      if (pc.held) continue;
      const iu = Math.floor(pc.c[0] / standing), iv = Math.floor(pc.c[1] / standing), k = iu + ',' + iv;
      let t = key.get(k); if (t === undefined) { t = tiles.length; key.set(k, t); tiles.push({ iu, iv, body: null }); }
      tileOf[pc.id] = t;
    }
    for (const tl of tiles) {
      const c = W((tl.iu + 0.5) * standing, (tl.iv + 0.5) * standing);
      const b = world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(c[0], c[1], c[2]).setRotation({ x: q0[0], y: q0[1], z: q0[2], w: q0[3] }));
      world.createCollider(R.ColliderDesc.cuboid(standing / 2 - gap, standing / 2 - gap, h / 2).setFriction(mu).setRestitution(e), b);
      tl.body = b; tileBodies.add(b.handle);
    }
  }
  const unstand = i => { const t = tileOf[i]; if (t < 0 || !tiles[t].body) return; world.removeRigidBody(tiles[t].body); tiles[t].body = null; };
  const pending = pieces.filter(pc => !pc.held && Number.isFinite(pc.release)).sort((a, b) => a.release - b.release).map(pc => pc.id);
  let next = 0, frameK = 0, nextKeep = 0, sweep = 0;
  const keepRate = t => (t < (rec?.fastFor ?? 0.1) ? rec?.fast ?? 1000 : t < (rec?.midFor ?? 0.3) ? rec?.mid ?? 240 : rec?.slow ?? 120);
  if (rec) {
    frameTimes.push(0);
    for (let i = 0; i < pieces.length; i++) { if (bodyOf[i]) keepPose(i, 0); else { const r = pieces[i].rest; tracks[i] = { f: [0], p: [r[0], r[1], r[2], q0[0], q0[1], q0[2], q0[3]] }; } }
    frameK = 1; nextKeep = 1 / keepRate(0);
  }

  // a piece let go: with its launch velocity and spin, or (struck free by a moving neighbour before its time) at rest, to
  // be pushed by what struck it; its cracks are open from then
  // its time: the impact's velocity, on top of any push it has had. A piece driven out through the pane (faster than
  // 5 m/s along its normal) goes straight out first and takes the rest of what the impact gave it (its spread off the
  // ball's face, its spin) once it has cleared the pane, one and a half thicknesses on, as the ball's face deflects it
  const kicks = [], injected = [0, 0, 0], skipped = [0, 0, 0];
  const launch = i => {
    const pc0 = pieces[i];
    if (lazy && !bodyOf[i] && !pc0.held && !pc0.launched && Number.isFinite(pc0.release)) { unstand(i); addBody(pc0, pc0.rest, q0, 'pane'); }
    const pc = pieces[i], b = bodyOf[i];
    // (one broken up or gone before its launch never takes it: kept apart, so what the launches carried stays counted)
    if (!b && !pc.held && !pc.launched && pc.launch) { pc.launched = true; for (let k = 0; k < 3; k++) skipped[k] += pc.mass * pc.launch.v[k]; return; }
    if (!b || pc.held || pc.launched) return;
    if (!pc.free) release(i, false);
    pc.launched = true;
    const v = pc.launch.v, w = pc.launch.w, vn = v[0] * F.N[0] + v[1] * F.N[1] + v[2] * F.N[2], lv = b.linvel(), av = b.angvel();
    let now = v, later = null;
    if (Math.abs(vn) > 5) { now = F.N.map(x => x * vn); later = { v: v.map((x, k) => x - now[k]), w }; }
    b.setLinvel({ x: lv.x + now[0], y: lv.y + now[1], z: lv.z + now[2] }, true);
    for (let k = 0; k < 3; k++) injected[k] += b.mass() * now[k];
    if (!later) b.setAngvel({ x: av.x + w[0], y: av.y + w[1], z: av.z + w[2] }, true);
    else { kicks.push({ i, at: time + 1.5 * h / Math.abs(vn), ...later }); kicks.sort((a, c) => c.at - a.at); }
    if (Math.hypot(...v) > 2 || Math.hypot(...w) * pc.rb > 2) b.enableCcd(!o.noCcd);
  };
  const release = (i, launched) => {
    const pc = pieces[i], b = bodyOf[i]; if (!b || pc.free || pc.held) return;
    // (free: gravity on; struck free by a moving neighbour before its time, it still takes its own launch at its time)
    pc.free = true; pc.freedAt = time;
    b.setGravityScale(1, true); b.enableCcd(!o.noCcd);
  };
  const snap = (i, dv) => {
    // a strike hard enough to snap it (see the header): across its long axis, a quarter to three fifths along
    const pc = pieces[i], body = bodyOf[i];
    if (pc.gen >= maxGen) return false;
    const vin = dv / (1 + e);
    if (Ep * vin / (2 * cPlate) * kc <= fk) return false;
    const mean = pc.front.map((x, k) => (x + pc.back[k]) / 2), ax = pc.axis;
    const prj = []; for (let k = 0; k < mean.length; k += 2) prj.push(mean[k] * ax[0] + mean[k + 1] * ax[1]);
    const lo = Math.min(...prj), hi = Math.max(...prj); if (hi - lo <= 6 * h) return false;
    const along = lo + (hi - lo) * (rnd() < 0.5 ? 0.25 + 0.35 * rnd() : 0.75 - 0.35 * rnd()), ang = (rnd() - 0.5) * 1.2;
    const dx = -ax[1] * Math.cos(ang) - ax[0] * Math.sin(ang), dy = ax[0] * Math.cos(ang) - ax[1] * Math.sin(ang);
    const [A, B] = splitPoly(mean, ax[0] * along, ax[1] * along, dx, dy);
    if (A.length < 6 || B.length < 6 || Math.abs(polyArea(A)) < pc.area * 0.06 || Math.abs(polyArea(B)) < pc.area * 0.06) return false;
    const t = body.translation(), r = body.rotation(), lv = body.linvel(), av = body.angvel(), q = [r.x, r.y, r.z, r.w], w = [av.x, av.y, av.z];
    world.removeRigidBody(body); bodyOf[i] = null; pc.died = time;
    for (const poly of [A, B]) {
      const ch = props(poly, poly, { id: pieces.length, gen: pc.gen + 1, parent: i, born: time, held: false, free: true, launched: true, release: time, times: new Array(poly.length / 2).fill(time) });
      pieces.push(ch);
      const off = qrot(q, [ch.c[0], ch.c[1], 0]), p = [t.x + off[0], t.y + off[1], t.z + off[2]];
      const v = [lv.x + w[1] * off[2] - w[2] * off[1], lv.y + w[2] * off[0] - w[0] * off[2], lv.z + w[0] * off[1] - w[1] * off[0]];
      // (its polygon is about its own centroid now, its turn the parent's)
      ch.front = ch.front; addBody(ch, p, q, true, v, w.map(x => x * 0.9));
      if (rec) keepPose(ch.id, frameK - 1 < 0 ? 0 : frameK - 1);
    }
    emit({ t: time, kind: 'split', p: [t.x, t.y, t.z], speed: vin, energy: 0.5 * pc.mass * vin * vin, mass: pc.mass, size: hi - lo, piece: i, count: 2, material: 'glass' });
    return true;
  };

  // what a piece at rest lies on (what it touches from above, but for what never moves), and where each of those was; what
  // only stands beside it holds nothing up (in a tempered pane's pile it would let pieces go again and again)
  const lyingOn = (i, b) => {
    const on = [], col = b.collider(0);
    world.contactPairsWith(col, c2 => {
      const j = pieceOfCollider.get(c2.handle), b2 = c2.parent(), gt = gateOf.get(c2.handle);
      if (!b2 || (j === undefined ? !gt && !tileBodies.has(b2.handle) : pieces[j].held)) return;
      let touch = false; world.contactPair(col, c2, (m, flip) => { if (m.numContacts() > 0 && (flip ? 1 : -1) * m.normal().y > 0.3) touch = true; });
      if (touch) { const p = b2.translation(); on.push({ j, b: b2, h: b2.handle, p: [p.x, p.y, p.z], since: j === undefined ? 0 : pieces[j].settled }); }
    });
    return on;
  };
  // has it gone, or moved by more than 2 mm? (one still settled since then has not)
  const gone = s => {
    if (s.j === undefined) return !world.bodies.contains(s.h);
    if (bodyOf[s.j]?.handle !== s.h) return true;
    if (pieces[s.j].settled && pieces[s.j].settled === s.since) return false;
    const p = bodyOf[s.j].translation(); return Math.hypot(p.x - s.p[0], p.y - s.p[1], p.z - s.p[2]) > 0.002;
  };

  function step(dtWant) {
    events = [];
    // (whole inner steps, up to one ahead of the time asked for so far: what one call goes over, the next ones take less)
    asked += dtWant;
    while (time < asked - 1e-12) {
      const t1 = time + dt;
      // let go the pieces whose time has come, with what the impact gave them
      while (next < pending.length && pieces[pending[next]].release <= t1) launch(pending[next++]);
      while (kicks.length && kicks[kicks.length - 1].at <= t1) {
        const k = kicks.pop(), b = bodyOf[k.i]; if (!b) { for (let j = 0; j < 3; j++) skipped[j] += pieces[k.i].mass * k.v[j]; continue; }
        const lv = b.linvel(), av = b.angvel();
        b.setLinvel({ x: lv.x + k.v[0], y: lv.y + k.v[1], z: lv.z + k.v[2] }, true); for (let j = 0; j < 3; j++) injected[j] += b.mass() * k.v[j]; b.setAngvel({ x: av.x + k.w[0], y: av.y + k.w[1], z: av.z + k.w[2] }, true);
      }
      for (const gt of gates) if (!gt.open && t1 >= gt.hole.t) openGate(gt);
      // (the velocities before the step of the pieces that may still snap: a strike is judged by the change at the corner
      // that takes it, which for a long shard landing on its end is far more than its centre's)
      if (maxGen > 0) for (let i = 0; i < pieces.length; i++) { const b = bodyOf[i], pc = pieces[i]; if (!b || !pc.free || pc.gen >= maxGen || b.isSleeping() || b.isFixed()) continue; const v = b.linvel(), w = b.angvel(); pc.pre = [v.x, v.y, v.z, w.x, w.y, w.z]; pc.preAt = time; }
      world.step(queue);
      time = t1;
      // strikes: each piece's change of velocity over the step from the contact force
      queue.drainContactForceEvents(ev => {
        const i1 = pieceOfCollider.get(ev.collider1()), i2 = pieceOfCollider.get(ev.collider2());
        // (a piece striking another target: counted, by target)
        const gt = gateOf.get(ev.collider1()) ?? gateOf.get(ev.collider2()), ip = i1 ?? i2;
        if (gt && ip !== undefined && time - (pieces[ip].lastGate ?? -1) > hitEvery) { pieces[ip].lastGate = time; gateHits[gt.id ?? 'gate'] = (gateHits[gt.id ?? 'gate'] ?? 0) + 1; }
        // a moving piece pressing on one still in the pane frees it (it is cracked all round: it goes when pushed)
        for (const [a, b2] of [[i1, i2], [i2, i1]]) if (a !== undefined && b2 !== undefined && pieces[a].free && !pieces[b2].held && !pieces[b2].free) release(b2);
        for (const hnd of [ev.collider1(), ev.collider2()]) {
          const i = pieceOfCollider.get(hnd); if (i === undefined) continue;
          const pc = pieces[i], b = bodyOf[i]; if (!b || !pc.free) continue;
          let dv = ev.totalForceMagnitude() * dt / pc.mass;
          if (dv < 0.3 || time - pc.lastHit < hitEvery) continue;
          pc.lastHit = time;
          const t = b.translation();
          if (pc.pre && pc.preAt === time - dt) {
            // the largest change of velocity at any corner over the step
            const v = b.linvel(), w = b.angvel(), r = b.rotation(), q = [r.x, r.y, r.z, r.w], P = pc.pre;
            const dl = [v.x - P[0], v.y - P[1], v.z - P[2]], dw = [w.x - P[3], w.y - P[4], w.z - P[5]];
            for (let k = 0; k < pc.front.length; k += 2) for (const z of [-h / 2, h / 2]) {
              const c = qrot(q, [pc.front[k], pc.front[k + 1], z]), d = [dl[0] + dw[1] * c[2] - dw[2] * c[1], dl[1] + dw[2] * c[0] - dw[0] * c[2], dl[2] + dw[0] * c[1] - dw[1] * c[0]];
              dv = Math.max(dv, Math.hypot(...d));
            }
          }
          if (snap(i, dv)) continue;
          emit({ t: time, kind: 'hit', p: [t.x, t.y, t.z], speed: dv / (1 + e), energy: 0.5 * pc.mass * (dv / (1 + e)) ** 2, mass: pc.mass, size: pc.rb * 2, piece: i, material: 'glass' });
        }
      });
      // every 32 steps: a piece that has left the studio (past its walls, or off its floor) is gone from the shot; one that
      // has come to rest (slower than 5 cm/s and 1 rad/s for a tenth of a second) is settled: fixed where it lies, still
      // there for what lands on it, no longer stepped (the pile of a tempered pane's fragments jitters and never sleeps),
      // until something it lies on is taken away or moves off: then it is let go again
      if ((++sweep & 31) === 0) for (let i = 0; i < pieces.length; i++) {
        const b = bodyOf[i], pc = pieces[i]; if (!b || !pc.free) continue;
        if (pc.settled) { if (!pc.on.some(gone)) continue; b.setBodyType(R.RigidBodyType.Dynamic, true); pc.settled = undefined; pc.slowSince = -1; }
        const t = b.translation(), Z = o.studio;
        if (Z && (t.x < Z.min[0] || t.x > Z.max[0] || t.z < Z.min[2] || t.z > Z.max[2] || t.y < Z.min[1])) { world.removeRigidBody(b); bodyOf[i] = null; pc.died = time; continue; }
        if (o.settle === false) continue;
        const v = b.linvel(), w = b.angvel(), slow = Math.hypot(v.x, v.y, v.z) < 0.05 && Math.hypot(w.x, w.y, w.z) < 1;
        if (!slow) { pc.slowSince = -1; continue; }
        if (pc.slowSince < 0 || pc.slowSince === undefined) { pc.slowSince = time; continue; }
        if (time - pc.slowSince > 0.1) { pc.on = lyingOn(i, b); b.setLinvel({ x: 0, y: 0, z: 0 }, false); b.setAngvel({ x: 0, y: 0, z: 0 }, false); b.setBodyType(R.RigidBodyType.Fixed, false); pc.settled = time; pc.lastPose = true; }
      }
      if (rec && time >= nextKeep - 1e-12) {
        frameTimes.push(time);
        for (let i = 0; i < pieces.length; i++) if (bodyOf[i] && (pieces[i].lastPose || (!bodyOf[i].isFixed() && !bodyOf[i].isSleeping()))) { pieces[i].lastPose = false; keepPose(i, frameK); }   // (a piece in the pane that has not moved is asleep; one just settled is kept where it lies)
        frameK++; nextKeep = time + 1 / keepRate(time);
      }
    }
  }
  function pose(i, p, q) {
    const b = bodyOf[i];
    if (!b && pieces[i].rest && !Number.isFinite(pieces[i].died)) { const r = pieces[i].rest; p[0] = r[0]; p[1] = r[1]; p[2] = r[2]; q[0] = q0[0]; q[1] = q0[1]; q[2] = q0[2]; q[3] = q0[3]; return true; }
    if (!b) { p[0] = p[1] = p[2] = 0; q[0] = q[1] = q[2] = 0; q[3] = 1; return false; }
    const t = b.translation(), r = b.rotation(); p[0] = t.x; p[1] = t.y; p[2] = t.z; q[0] = r.x; q[1] = r.y; q[2] = r.z; q[3] = r.w;
    return true;
  }
  function momentum() {
    const M = [0, 0, 0];
    for (let i = 0; i < pieces.length; i++) { const b = bodyOf[i]; if (!b || !b.isDynamic()) continue; const v = b.linvel(), m = b.mass(); M[0] += m * v.x; M[1] += m * v.y; M[2] += m * v.z; }   // (every piece not held: those in the pane at rest add nothing)
    return M;
  }
  const awake = () => { let n = 0; for (const b of bodyOf) if (b && b.isDynamic() && !b.isSleeping()) n++; return n; };
  return { step, pose, momentum, awake, injected, skipped, gateHits, pieces, allEvents, tracks, frameTimes, world, gates, get events() { return events; }, get time() { return time; }, bodyOf };
}

// a recorded run's tracks -> pose at any time (interpolated where a piece was kept in consecutive frames, held between)
export function shardTracks(pieces, tracks, frameTimes) {
  const last = new Int32Array(pieces.length).fill(-2);
  const find = (tr, t) => {   // the last record at or before t (by its frame's time)
    const f = tr.f; let lo = 0, hi = f.length - 1;
    if (frameTimes[f[0]] > t) return -1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (frameTimes[f[m]] <= t) lo = m; else hi = m - 1; }
    return lo;
  };
  const poseAt = (i, k, t, p, q) => {
    const tr = tracks[i], P = tr.p, a = k * 7;
    const nx = k + 1 < tr.f.length && tr.f[k + 1] === tr.f[k] + 1 ? k + 1 : -1;
    if (nx < 0) { for (let j = 0; j < 3; j++) p[j] = P[a + j]; for (let j = 0; j < 4; j++) q[j] = P[a + 3 + j]; return; }
    const t0 = frameTimes[tr.f[k]], t1 = frameTimes[tr.f[nx]], s = t1 > t0 ? Math.min(Math.max((t - t0) / (t1 - t0), 0), 1) : 0, b = nx * 7;
    for (let j = 0; j < 3; j++) p[j] = P[a + j] + (P[b + j] - P[a + j]) * s;
    let d = 0; for (let j = 0; j < 4; j++) d += P[a + 3 + j] * P[b + 3 + j];
    const sg = d < 0 ? -1 : 1; let l = 0;
    for (let j = 0; j < 4; j++) { q[j] = P[a + 3 + j] * (1 - s) + sg * P[b + 3 + j] * s; l += q[j] * q[j]; }
    l = Math.sqrt(l) || 1; for (let j = 0; j < 4; j++) q[j] /= l;
  };
  return {
    pose(i, t, p, q) {
      const pc = pieces[i]; if (t < pc.born || t >= pc.died) return false;
      const tr = tracks[i]; if (!tr || !tr.f.length) return false;
      const k = Math.max(find(tr, t), 0); poseAt(i, k, t, p, q); return true;
    },
    poseIf(i, t, p, q) {
      const pc = pieces[i];
      if (t < pc.born || t >= pc.died || !tracks[i] || !tracks[i].f.length) { if (last[i] === -1) return 2; last[i] = -1; return 0; }
      const tr = tracks[i], k = Math.max(find(tr, t), 0);
      const still = !(k + 1 < tr.f.length && tr.f[k + 1] === tr.f[k] + 1);   // (held at this record until the next)
      if (still && last[i] === k) return 2;
      last[i] = k; poseAt(i, k, t, p, q); return 1;
    },
  };
}
