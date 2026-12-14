// A camera director for a baked run: it follows the action stage by stage (a chain reaction, a demolition, a race), cuts
// or eases from shot to shot, slows the clock at the moments worth seeing, and ends on a reveal of the whole. Browser-safe
// plain JavaScript (no three.js), deterministic: everything is planned when it is made, and at(r) is a pure function of the
// playback time, so a page can scrub, replay and run backwards and always see the same picture.
//
//   1. The clock: the run's own time (sim time, s) against playback time (real time, r). Each stage may ask for slow motion
//      (`slow`, a speed such as 0.3) over a stretch (`slowAround: [t0, t1]`, sim time; else the stage's t to done). The
//      speed is 1 elsewhere and eases in and out over about `ease` seconds of playback (a smoothstep in sim time), the
//      slowest asked winning where stretches overlap. Real time is the integral of 1 / speed, tabulated finely: simAt(r)
//      and realAt(s) are exact inverses of each other (the same table read both ways), continuous and increasing. An
//      `intro` holds sim time at 0 for the opening shot.
//   2. The shots: an opening on the overview, then one shot per stage that fired (t >= 0), in the order they fired, each
//      from its stage's t - lead until the next one's (so a stage that waits, a fuse slowly heating, keeps the camera until
//      the next stage starts; one that starts while another is still going takes over at its own t - lead), no shot
//      shorter than `minShot` s of playback; after the last stage's done + hold, the reveal: an arc from wherever the last
//      shot was to the overview, then the overview held.
//   3. Where each shot looks: the stage's focus (a point; { part, offset }: a part's place; { points }: their centre,
//      framed to fit) or the part it follows (`follow`), smoothed by averaging the part's place over a window of sim time
//      either side (`smooth`, 9 samples, triangle weights): no lag on steady motion and no stored state.
//   4. Where the eye is: `eye` (a fixed point), `eyeOffset` (from the target), else at `distance` from the target toward
//      `azimuth` (degrees about y; 0: on the +z side) and `elevation`. Kinds: static (the eye stays where the shot began,
//      turning to follow), track (the eye keeps its offset from the moving target), orbit (circles the target at `orbit`
//      deg/s), push (dollies in from `push[0]` to `push[1]` times the distance), crane (rises through `crane` degrees),
//      wide (static, further back and wider).
//   5. Between shots: a cut (cut: true on the first frame of the new shot, a frame being `frame` s long), or with
//      cut: false an ease of `ease` s from the camera the last shot would have had to the new one's.
//   6. Replays (options.replays, none by default): once the run reaches `at` (sim s; default `to`), it waits while a
//      stretch it has already shown, `from` to `to`, plays again at `speed` (0.25) from another angle (`shot`, a stage's
//      shot; `focus` as a stage's), between cuts; then the run goes on from where it stopped. In a replay at(r) gives the
//      earlier sim time (replay: the replay's index), so a page shows that moment again; realAt(s) gives the first time a
//      moment is shown, and simAt(r) is no longer increasing across a replay.
//
// createDirector({ stages: [{ name, t, done, focus, shot: { kind, eye, eyeOffset, distance, azimuth, elevation, fov, hold,
//   lead, slow, slowAround, cut, follow, orbit, push, crane, ease } }], duration (sim s), poseOf(part, simTime) -> { p },
//   overview: { centre, radius, eye, look, azimuth, elevation, fov }, options: { fov (40), aspect (16 / 9), distance (0.5),
//   azimuth (20), elevation (20), lead (0.6), hold (1.5), ease (0.7 s: shot to shot), speedEase (0.4 s: slow motion in and
//   out), minShot (1.2), smooth (0.25 sim s), intro (0), reveal (6), frame (1 / 60), cut (true), step (1 / 480 sim s),
//   replays: [{ from, to, at, speed, shot, focus, name }] } })
// -> { timeline: { simAt(r), realAt(s), speedAt(r), realDuration }, shots: [{ stage, start, end, kind, cut }], realDuration,
//      at(r) -> { eye, look, fov, simTime, speed, shot, stage, active, kind, progress, cut, replay (-1, or the replay shown) } }
// frameShot({ points, fov (vertical, deg), aspect, margin (1.15), direction (the way the camera looks) }) -> { eye, look,
//   centre, radius, distance }: every point inside the view.
// createTimeline({ duration, segments: [{ t0, t1, speed }], ease, intro, step }) -> the clock alone.
const DEG = Math.PI / 180;
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const len = a => Math.hypot(a[0], a[1], a[2]);
const norm = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const lerp = (a, b, t) => a + (b - a) * t;
const lerp3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const clamp01 = x => Math.min(1, Math.max(0, x));
const smooth = u => { const x = clamp01(u); return x * x * (3 - 2 * x); };
// the eye's place relative to its target, by azimuth about y (0: on the +z side) and elevation (degrees)
const around = (az, el, d) => [Math.sin(az * DEG) * Math.cos(el * DEG) * d, Math.sin(el * DEG) * d, Math.cos(az * DEG) * Math.cos(el * DEG) * d];

/** A camera that frames every point: their bounding sphere fitted to the narrower of the two fields of view. */
export function frameShot({ points, fov = 40, aspect = 16 / 9, margin = 1.15, direction = [0, -0.35, -1] }) {
  if (!points?.length) throw new Error('frameShot: no points');
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const p of points) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], p[c]); hi[c] = Math.max(hi[c], p[c]); }
  const centre = mul(add(lo, hi), 0.5);
  let radius = 0; for (const p of points) radius = Math.max(radius, len(sub(p, centre)));
  radius = Math.max(radius, 1e-3);
  const half = Math.min(fov / 2, Math.atan(Math.tan(fov * DEG / 2) * aspect) / DEG) * DEG;
  const distance = radius * margin / Math.sin(half), dir = norm(direction);
  return { eye: sub(centre, mul(dir, distance)), look: centre, centre, radius, distance };
}

// What a timeline may cost, whatever it is given (a page may build one from a machine.json from elsewhere): at most
// TIMELINE_LIMITS.samples samples, and samples x segments at most TIMELINE_LIMITS.work (a long run, or one with many slow
// segments, is sampled more coarsely), and at most TIMELINE_LIMITS.segments segments.
export const TIMELINE_LIMITS = { samples: 1 << 20, segments: 4096, work: 1 << 24 };

/** The playback clock: sim time against real time, slowed over segments, eased in and out. */
export function createTimeline({ duration, segments = [], ease = 0.4, intro = 0, step = 1 / 480 }) {
  if (!Number.isFinite(duration) || !(duration > 0)) throw new Error('createTimeline: duration must be a finite number > 0');
  if (!Number.isFinite(step) || !(step > 0)) throw new Error('createTimeline: step must be a finite number > 0');
  if (!Number.isFinite(intro) || intro < 0 || !Number.isFinite(ease) || ease < 0) throw new Error('createTimeline: intro and ease must be finite numbers >= 0');
  if (!Array.isArray(segments) || segments.length > TIMELINE_LIMITS.segments) throw new Error(`createTimeline: segments must be a list of at most ${TIMELINE_LIMITS.segments}`);
  const segs = segments.filter(g => g && Number.isFinite(g.t0) && Number.isFinite(g.t1) && g.speed > 0 && g.speed < 1 && g.t1 >= g.t0).map(g => ({ ...g, speed: Math.max(g.speed, 0.02), e: Math.max(ease * (1 + g.speed) / 2, step * 4) }));
  const speedOfSim = s => {
    let v = 1;
    for (const g of segs) {
      const w = s < g.t0 ? smooth((s - (g.t0 - g.e)) / g.e) : s > g.t1 ? smooth((g.t1 + g.e - s) / g.e) : 1;
      if (w > 0) v = Math.min(v, 1 - (1 - g.speed) * w);
    }
    return v;
  };
  const n = Math.max(2, Math.min(Math.ceil(duration / step) + 1, TIMELINE_LIMITS.samples, Math.floor(TIMELINE_LIMITS.work / Math.max(1, segs.length)))), h = duration / (n - 1), S = new Float64Array(n), Rt = new Float64Array(n);
  Rt[0] = intro;
  for (let i = 1; i < n; i++) {
    S[i] = i * h;
    // Simpson on 1 / speed over the step
    Rt[i] = Rt[i - 1] + h / 6 * (1 / speedOfSim(S[i - 1]) + 4 / speedOfSim(S[i - 1] + h / 2) + 1 / speedOfSim(S[i]));
  }
  S[n - 1] = duration;
  const find = (A, x) => { let a = 0, b = A.length - 1; while (b - a > 1) { const m = (a + b) >> 1; if (A[m] <= x) a = m; else b = m; } return a; };
  const realEnd = Rt[n - 1];
  const simAt = r => {
    if (r <= intro) return 0;
    if (r >= realEnd) return duration;
    const i = find(Rt, r), u = (r - Rt[i]) / (Rt[i + 1] - Rt[i]);
    return S[i] + (S[i + 1] - S[i]) * u;
  };
  const realAt = s => {
    if (s <= 0) return intro;
    if (s >= duration) return realEnd;
    const i = find(S, s), u = (s - S[i]) / (S[i + 1] - S[i]);
    return Rt[i] + (Rt[i + 1] - Rt[i]) * u;
  };
  // the speed the table plays at (sim s per real s): 0 in the intro and past the end
  const speedAt = r => {
    if (r < intro || r >= realEnd) return 0;
    const i = find(Rt, r);
    return (S[i + 1] - S[i]) / (Rt[i + 1] - Rt[i]);
  };
  return { simAt, realAt, speedAt, speedOfSim, intro, duration, realDuration: realEnd, segments: segs };
}

export function createDirector({ stages = [], duration, poseOf = null, overview = {}, options = {} }) {
  if (!Array.isArray(stages) || stages.length > TIMELINE_LIMITS.segments) throw new Error(`createDirector: stages must be a list of at most ${TIMELINE_LIMITS.segments}`);
  const O = { fov: 40, aspect: 16 / 9, distance: 0.5, azimuth: 20, elevation: 20, lead: 0.6, hold: 1.5, ease: 0.7, speedEase: 0.4, minShot: 1.2, smooth: 0.25, intro: 0, reveal: 6, frame: 1 / 60, cut: true, step: 1 / 480, ...options };
  // the stages that fired, in the order they fired
  const live = stages.filter(s => s && Number.isFinite(s.t) && s.t >= 0).map((s, i) => ({ ...s, shot: s.shot ?? {}, order: i })).sort((a, b) => a.t - b.t || a.order - b.order);
  const endOf = s => (Number.isFinite(s.done) && s.done >= s.t ? s.done : s.t);
  const last = live.length ? live.reduce((a, s) => (endOf(s) + (s.shot.hold ?? O.hold) > endOf(a) + (a.shot.hold ?? O.hold) ? s : a)) : null;
  const D = duration ?? (last ? endOf(last) + (last.shot.hold ?? O.hold) + 2 : 1);

  // ---- the clock
  const segments = live.filter(s => s.shot.slow > 0 && s.shot.slow < 1).map(s => {
    const [t0, t1] = s.shot.slowAround ?? [s.t, endOf(s)];
    return { t0, t1, speed: s.shot.slow, stage: s.name };
  });
  const timeline = createTimeline({ duration: D, segments, ease: O.speedEase, intro: O.intro, step: O.step });
  // (replays: playback stretches inserted where the run reaches each one's `at`, during which the sim time runs again over
  // `from`..`to`; base: the clock without them)
  const replays = (Array.isArray(O.replays) ? O.replays : []).filter(x => x && Number.isFinite(x.from) && Number.isFinite(x.to) && x.to > x.from).slice(0, 64)
    .map((x, i) => { const speed = Math.min(Math.max(x.speed ?? 0.25, 0.02), 4), at = Math.min(Math.max(x.at ?? x.to, 0), D); return { ...x, i, speed, at, base: timeline.realAt(at), length: (x.to - x.from) / speed }; })
    .sort((a, b) => a.base - b.base);
  let shift = 0; for (const x of replays) { x.start = x.base + shift; x.end = x.start + x.length; shift += x.length; }
  const replayAt = r => replays.find(x => r >= x.start && r < x.end) ?? null;
  const toBase = r => { let d = 0; for (const x of replays) { if (r >= x.end) d += x.length; else if (r >= x.start) return x.base; } return r - d; };
  const toReal = b => { let d = 0; for (const x of replays) if (b > x.base) d += x.length; return b + d; };
  const simAt = r => { const x = replayAt(r); return x ? x.from + (r - x.start) * x.speed : timeline.simAt(toBase(r)); };
  const realAt = s => toReal(timeline.realAt(s));
  const speedAtR = r => { const x = replayAt(r); return x ? x.speed : timeline.speedAt(toBase(r)); };

  // ---- the overview
  const C = overview.centre ?? overview.look ?? [0, 0, 0], ovR = overview.radius ?? 1, ovFov = overview.fov ?? O.fov;
  const ovLook = overview.look ?? C;
  const ovEye = overview.eye ?? (() => {
    const half = Math.min(ovFov / 2, Math.atan(Math.tan(ovFov * DEG / 2) * O.aspect) / DEG) * DEG;
    return add(ovLook, around(overview.azimuth ?? 30, overview.elevation ?? 25, ovR * 1.1 / Math.sin(half)));
  })();

  // ---- where a stage looks: its focus or what it follows, smoothed over sim time (pure)
  const W = 9, weights = Array.from({ length: W }, (_, i) => 1 - Math.abs(i - (W - 1) / 2) / ((W + 1) / 2)), wsum = weights.reduce((a, b) => a + b, 0);
  const smoothPose = (part, s) => {
    if (!poseOf) throw new Error(`director: a stage follows '${part}' but no poseOf was given`);
    const p = [0, 0, 0];
    for (let i = 0; i < W; i++) {
      const ts = Math.min(Math.max(s + O.smooth * (2 * i / (W - 1) - 1), 0), D), q = poseOf(part, ts).p;
      p[0] += q[0] * weights[i]; p[1] += q[1] * weights[i]; p[2] += q[2] * weights[i];
    }
    return mul(p, 1 / wsum);
  };
  const pointsCentre = pts => { const f = frameShot({ points: pts, fov: O.fov, aspect: O.aspect }); return f.centre; };
  const focusAt = (st, s) => {
    const f = st.focus;
    if (Array.isArray(f)) return f;
    if (f?.part) return add(smoothPose(f.part, s), f.offset ?? [0, 0, 0]);
    if (f?.points) return pointsCentre(f.points);
    if (st.shot.follow) return smoothPose(st.shot.follow, s);
    return C;
  };
  const lookAt = (st, s) => (st.shot.follow ? add(smoothPose(st.shot.follow, s), st.focus?.offset ?? [0, 0, 0]) : focusAt(st, s));
  const distanceOf = st => {
    if (st.shot.distance) return st.shot.distance;
    if (st.focus?.points) return frameShot({ points: st.focus.points, fov: st.shot.fov ?? O.fov, aspect: O.aspect }).distance;
    return O.distance;
  };

  // ---- the shots
  const shots = [];
  const firstStart = live.length ? Math.max(realAt(Math.max(0, live[0].t - (live[0].shot.lead ?? O.lead))), 0) : 0;
  shots.push({ stage: null, kind: 'overview', start: 0, end: firstStart, cut: false, st: null });
  for (const st of live) {
    const prev = shots[shots.length - 1];
    let start = realAt(Math.max(0, st.t - (st.shot.lead ?? O.lead)));
    if (prev.st) start = Math.max(start, prev.start + O.minShot);
    else start = Math.max(start, prev.start);
    prev.end = start;
    shots.push({ stage: st.name, kind: st.shot.kind ?? 'track', start, end: start, cut: st.shot.cut ?? O.cut, st });
  }
  const lastShot = shots[shots.length - 1];
  const revealStart = last ? Math.max(realAt(Math.min(D, endOf(last) + (last.shot.hold ?? O.hold))), lastShot.start + (lastShot.st ? O.minShot : 0)) : lastShot.start;
  lastShot.end = revealStart;
  const realDuration = Math.max(revealStart + O.reveal, toReal(timeline.realDuration));
  shots.push({ stage: null, kind: 'reveal', start: revealStart, end: realDuration, cut: false, st: null });
  // replay shots: each cuts in at its start and back to the shot that was showing at its end (that shot, split round it)
  for (const x of replays) {
    const k = shots.findIndex(sh => sh.start <= x.start && x.start < sh.end);
    const st = { name: x.name ?? `replay${x.i}`, t: x.from, done: x.to, focus: x.focus, shot: x.shot ?? {}, order: 1e6 + x.i };
    const rs = { stage: st.name, kind: st.shot.kind ?? 'static', start: x.start, end: x.end, cut: true, st, replay: x.i };
    if (k < 0) { shots.push(rs); continue; }
    const host = shots[k], after = { ...host, start: x.end, cut: true };
    host.end = x.start;
    shots.splice(k + 1, 0, rs, after);
  }
  // shots of no length (an opening when the first stage starts at once) are kept in the list but never shown
  const shown = shots.map((s, i) => i).filter(i => shots[i].end > shots[i].start || i === shots.length - 1);
  const shotAt = r => { let k = shown[0]; for (const i of shown) if (shots[i].start <= r) k = i; return k; };

  // ---- one shot's camera at r (pure: its own start, the sim time at r)
  const camOf = (k, r) => {
    const sh = shots[k], s = simAt(r), u = sh.end > sh.start ? clamp01((r - sh.start) / (sh.end - sh.start)) : 1, tau = Math.max(0, r - sh.start);
    if (sh.kind === 'overview') return { eye: add(ovLook, mul(sub(ovEye, ovLook), lerp(1.08, 1, smooth(u)))), look: ovLook, fov: ovFov };
    if (sh.kind === 'reveal') {
      // an arc from the last shot's camera where the reveal began to the overview (round its centre, radius and angles eased)
      const from = k > 0 ? camAt(k - 1, sh.start) : { eye: ovEye, look: ovLook, fov: ovFov }, v = smooth((r - sh.start) / Math.max(O.reveal, 1e-6));
      const a = sub(from.eye, C), b = sub(ovEye, C), ra = len(a), rb = len(b);
      const az = (x) => Math.atan2(x[0], x[2]), el = (x, l) => Math.asin(Math.max(-1, Math.min(1, x[1] / (l || 1))));
      let da = az(b) - az(a); da = Number.isFinite(da) ? da - 2 * Math.PI * Math.round(da / (2 * Math.PI)) : 0;
      const A = az(a) + da * v, E = lerp(el(a, ra), el(b, rb), v), Rr = lerp(ra, rb, v);
      const eye = v >= 1 ? ovEye : add(C, [Math.sin(A) * Math.cos(E) * Rr, Math.sin(E) * Rr, Math.cos(A) * Math.cos(E) * Rr]);
      return { eye, look: v >= 1 ? ovLook : lerp3(from.look, ovLook, v), fov: lerp(from.fov, ovFov, v) };
    }
    const st = sh.st, shot = st.shot, look = lookAt(st, s), fov = shot.fov ?? (sh.kind === 'wide' ? O.fov + 12 : O.fov);
    const d = distanceOf(st), az = shot.azimuth ?? O.azimuth, el = shot.elevation ?? O.elevation;
    const offset = shot.eyeOffset ?? around(az, el, d);
    const s0 = simAt(sh.start);
    let eye;
    if (shot.eye) {
      // a fixed eye; track moves it with the target, push dollies it toward the target
      eye = sh.kind === 'track' ? add(shot.eye, sub(look, lookAt(st, s0))) : sh.kind === 'push' ? add(look, mul(sub(shot.eye, look), lerp(shot.push?.[0] ?? 1, shot.push?.[1] ?? 0.75, smooth(u)))) : shot.eye;
    } else if (sh.kind === 'track') eye = add(look, offset);
    else if (sh.kind === 'orbit') {
      const a = (shot.orbit ?? 10) * tau * DEG, c = Math.cos(a), sn = Math.sin(a);
      eye = add(look, [offset[0] * c + offset[2] * sn, offset[1], -offset[0] * sn + offset[2] * c]);
    } else if (sh.kind === 'push') eye = add(look, mul(offset, lerp(shot.push?.[0] ?? 1.35, shot.push?.[1] ?? 0.8, smooth(u))));
    else if (sh.kind === 'crane') { const c = shot.crane ?? 18; eye = add(look, shot.eyeOffset ? add(offset, [0, d * (Math.sin((el + c * (u - 0.5)) * DEG) - Math.sin(el * DEG)), 0]) : around(az, el + c * (u - 0.5), d)); }
    else if (sh.kind === 'wide') eye = add(lookAt(st, s0), mul(offset, shot.wide ?? 1.8));
    else eye = add(lookAt(st, s0), offset);   // static
    return { eye, look, fov };
  };
  // ... with the ease from the shot before, when this one does not cut
  const camAt = (k, r) => {
    const sh = shots[k], c = camOf(k, r);
    if (k === 0 || sh.cut || sh.kind === 'reveal') return c;
    const e = sh.st?.shot.ease ?? O.ease, u = (r - sh.start) / Math.max(e, 1e-6);
    if (u >= 1) return c;
    let p = k - 1; while (p > 0 && !(shots[p].end > shots[p].start)) p--;
    const from = camAt(p, r), w = smooth(u);
    return { eye: lerp3(from.eye, c.eye, w), look: lerp3(from.look, c.look, w), fov: lerp(from.fov, c.fov, w) };
  };

  // the stage under way at sim time s: the latest that has started
  const activeAt = s => { let a = null; for (const st of live) if (st.t <= s) a = st.name; return a; };

  function at(r) {
    const rr = Math.min(Math.max(r, 0), realDuration), k = shotAt(rr), sh = shots[k], c = camAt(k, rr), s = simAt(rr);
    return {
      eye: c.eye, look: c.look, fov: c.fov, simTime: s, speed: speedAtR(rr), shot: k, stage: sh.stage, active: activeAt(s), kind: sh.kind, replay: sh.replay ?? -1,
      progress: sh.end > sh.start ? clamp01((rr - sh.start) / (sh.end - sh.start)) : 1,
      cut: k > 0 && !!sh.cut && rr >= sh.start && rr < sh.start + O.frame,
    };
  }

  return {
    timeline: { simAt, realAt, speedAt: speedAtR, realDuration, segments: timeline.segments, replays: replays.map(({ i, name, from, to, at, speed, start, end }) => ({ i, name, from, to, at, speed, start, end })) },
    shots: shots.map(({ stage, start, end, kind, cut, replay }) => ({ stage, start, end, kind, cut, ...(replay !== undefined ? { replay } : {}) })),
    realDuration, overview: { eye: ovEye, look: ovLook, fov: ovFov }, at, simAt, realAt,
  };
}
