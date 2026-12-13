// A first-person walker (browser-safe plain JavaScript; it also runs from code or tests with no page): you stand on the ground
// and look round from where you are. Drag to look, scroll or pinch to step forward and back, W A S D or the arrows to walk
// (Shift strides, Q and E sidestep, left and right arrows turn); `drive()` does the same from code. Eyes stay `eye` above
// whatever you stand on. With a collider (daedala/collide) the walker is an upright capsule against real triangles: it steps
// up onto steppable sets (flag STEP) no higher than `stepUp` and slides round everything else that is SOLID.
//
// createWalker(camera, el, {
//   floorAt(x, z)     the plain floor under you: the terrain, a pond's surface, a deck (required)
//   exactFloor(x, z)  true where floorAt is the whole story (a deck or a bridge given as a floor): nothing is stepped onto there
//   canStand(x, z)    where you may stand at all: inside the bounds, not in deep water (default: anywhere)
//   terrainAt(x, z)   the ground for the slope test (default floorAt); maxRise: the most it may rise across 36 cm (0.62 m)
//   collider, stepUp 0.34, radius 0.2, knee 0.12 and height 1.62 (the body's axis, above the floor), skin 0.06 (contacts with
//   things that cannot be stepped onto lower than this are left to the feet), eye 1.55, speed 1.35, run 2.8 (m/s),
//   turn 1.3 (rad/s), look 0.0042 (rad a pixel at a 46 degree lens), blockers [{ x, z, r }] (discs walked round while
//   there is no ready collider), keys (where key presses are heard; default the window), onInput (any touch: stop a tour) })
// -> { update(dt), drive({ forward, side, turn, run }), set(p, target), goTo(p, target, seconds), walkToward(x, z),
//      pose(p, target), release(), setDrift(on), lookTarget(out, dist), canStand, groundAt(x, z, from?), floorAt, depthAt(x, z),
//      position, yaw, pitch, free, moving, speed (walking pace, m/s), underfoot (the set you stand on, '' for the floor), dispose() }
// The camera needs position (x, y, z, clone()) and lookAt(x, y, z): a three.js camera, or a stand-in in tests. Points given to
// set/goTo/pose may be { x, y, z } objects or [x, y, z].
const P3 = v => Array.isArray(v) ? { x: v[0], y: v[1], z: v[2] } : { x: v.x, y: v.y, z: v.z };

export function createWalker(camera, el, {
  floorAt, exactFloor = () => false, canStand = () => true, terrainAt = null, maxRise = 0.62,
  collider = null, stepUp = 0.34, radius = 0.2, knee = 0.12, height = 1.62, skin = 0.06, eye: eyeH = 1.55,
  speed: walkSpeed = 1.35, run = 2.8, turn: turnSpeed = 1.3, look = 0.0042, blockers = [],
  keys: keyTarget = (typeof window !== 'undefined' ? window : null), onInput = () => {},
} = {}) {
  if (typeof floorAt !== 'function') throw new Error('createWalker: floorAt(x, z) is required');
  const terrain = terrainAt ?? floorAt;
  const push = { x: 0, z: 0, depth: 0, count: 0, name: '' }, dh = {};
  const pos = camera.position.clone();
  let yaw = 0, pitch = 0, yawT = 0, pitchT = 0, eye = eyeH, eyeT = eyeH, free = false, underfoot = '';
  const keys = new Set(), driven = { forward: 0, side: 0, turn: 0, run: false };
  let glide = null, walkTo = null, drift = false, idleSince = now(), driftPhase = 0;
  function now() { return typeof performance !== 'undefined' ? performance.now() : Date.now(); }
  const dir = { x: 0, y: 0, z: -1 };

  // what you would stand on: the floor, or the top of something steppable no more than a step above where you stand now
  // (`from`: the floor itself for anyone asking from outside, the surface underfoot as you walk, so stairs of separate pieces
  // are climbed one step at a time). A ray down from a step above that: inside a taller stone it finds nothing above the
  // floor, and the body keeps you out of that stone.
  let lastName = '', stand = -Infinity;
  const groundAt = (x, z, from = -Infinity) => {
    const g = floorAt(x, z); lastName = '';
    if (!collider?.ready || exactFloor(x, z)) return g;
    const top = Math.max(g, from) + stepUp, s = collider.down(x, top, z, top - g + 0.05, { out: dh });
    if (s && s.y > g) { lastName = s.name; return s.y; }
    return g;
  };
  const groundHere = (x, z) => groundAt(x, z, stand);
  // how far a body standing at (x, z) is into something solid
  const depthAt = (x, z) => {
    if (!collider?.ready) return 0;
    const g = groundHere(x, z);
    collider.capsule([x, g + knee, z], radius, height - knee, { stepBelow: g + stepUp, ignoreBelow: g + skin, out: push });
    return Math.hypot(push.x, push.z);
  };
  // (if you somehow stand where you could not have walked, you may always walk out)
  const inSolid = (x, z) => collider?.ready ? depthAt(x, z) > 0.012 : blockers.some(r => (x - r.x) ** 2 + (z - r.z) ** 2 < r.r * r.r);
  const tooSteep = (x, z) => !exactFloor(x, z) && Math.hypot(terrain(x + 0.18, z) - terrain(x - 0.18, z), terrain(x, z + 0.18) - terrain(x, z - 0.18)) > maxRise;
  const canEnter = (x, z) => canStand(x, z) && (!inSolid(x, z) || inSolid(pos.x, pos.z)) && (!tooSteep(x, z) || tooSteep(pos.x, pos.z));
  // slide along whatever blocks the way
  const tryMove = (dx, dz) => {
    if (collider?.ready && !free) {                                     // the body is pushed out of what it touches, which turns a walk into a wall into a walk along it
      let nx = pos.x + dx, nz = pos.z + dz;
      for (let i = 0; i < 3 && depthAt(nx, nz) > 0; i++) { nx += push.x * 1.02; nz += push.z * 1.02; }
      if (Math.hypot(nx - pos.x, nz - pos.z) > 1e-5 && canEnter(nx, nz)) { pos.x = nx; pos.z = nz; return true; }
    }
    if (canEnter(pos.x + dx, pos.z + dz)) { pos.x += dx; pos.z += dz; return true; }
    if (canEnter(pos.x + dx, pos.z)) { pos.x += dx; return true; }
    if (canEnter(pos.x, pos.z + dz)) { pos.z += dz; return true; }
    return false;
  };
  const aim = (from, to) => { const x = to.x - from.x, y = to.y - from.y, z = to.z - from.z; return [Math.atan2(-x, -z), Math.atan2(y, Math.hypot(x, z))]; };
  const touch = () => { idleSince = now(); onInput(); };
  const heightOver = p => p.y - (stand = groundAt(p.x, p.z));

  /** Stand here, looking there (no glide). Above the ground by more than 3 m, or where you cannot stand, you float free. */
  function set(p, target) {
    p = P3(p); target = P3(target);
    pos.x = p.x; pos.y = p.y; pos.z = p.z; [yaw, pitch] = aim(p, target); yawT = yaw; pitchT = pitch; glide = null; walkTo = null;
    free = !canStand(pos.x, pos.z) || heightOver(pos) > 3; eye = eyeT = heightOver(pos);
  }
  /** Glide to a viewpoint: a position and where to look, over `seconds`. */
  function goTo(p, target, seconds = 2.4) {
    p = P3(p); target = P3(target);
    const [y1, p1] = aim(p, target); let dy = y1 - yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    glide = { t: 0, dur: Math.max(seconds, 1e-3), p0: P3(pos), p1: p, y0: yaw, y1: yaw + dy, a0: pitch, a1: p1 }; walkTo = null; touch();
  }
  /** Walk to a spot on the ground (a double-click there, say). False if you cannot stand there. */
  function walkToward(x, z) { if (!canStand(x, z)) return false; walkTo = { x, z }; glide = null; free = false; eyeT = eyeH; touch(); return true; }
  /** Walk from code: forward and side in -1..1, turn in -1..1 (right positive), run true to stride. Stays until changed. */
  function drive({ forward = 0, side = 0, turn = 0, run: r = false } = {}) { driven.forward = forward; driven.side = side; driven.turn = turn; driven.run = r; if (forward || side || turn) touch(); }
  const stepAlong = d => { tryMove(-Math.sin(yaw) * d, -Math.cos(yaw) * d); glide = null; walkTo = null; if (!free) eyeT = Math.max(eyeT, 1.2); touch(); };

  // ---- input (none without an element: a walker driven from code)
  const off = [];
  const on = (t, type, fn, opt) => { if (!t?.addEventListener) return; t.addEventListener(type, fn, opt); off.push(() => t.removeEventListener(type, fn, opt)); };
  let dragging = false, lx = 0, ly = 0, pinch = 0; const pointers = new Map();
  on(el, 'pointerdown', e => { pointers.set(e.pointerId, e); dragging = true; lx = e.clientX; ly = e.clientY; el.setPointerCapture?.(e.pointerId); touch(); });
  on(el, 'pointerup', e => { pointers.delete(e.pointerId); dragging = pointers.size > 0; pinch = 0; });
  on(el, 'pointercancel', e => { pointers.delete(e.pointerId); dragging = false; pinch = 0; });
  on(el, 'pointermove', e => {
    if (!dragging || !pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, e);
    if (pointers.size >= 2) {                                          // pinch: step forward and back
      const [a, b] = [...pointers.values()], d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      if (pinch) stepAlong((d - pinch) * 0.012); pinch = d; return;
    }
    const k = look * ((camera.fov ?? 46) / 46);
    yawT += (e.clientX - lx) * k; pitchT = Math.max(-1.25, Math.min(1.2, pitchT + (e.clientY - ly) * k)); lx = e.clientX; ly = e.clientY; touch();
  });
  on(el, 'wheel', e => { e.preventDefault(); stepAlong(-e.deltaY * 0.0022); }, { passive: false });
  const MOVE = { KeyW: 1, ArrowUp: 1, KeyS: 1, ArrowDown: 1, KeyA: 1, KeyD: 1, ArrowLeft: 1, ArrowRight: 1, KeyQ: 1, KeyE: 1, ShiftLeft: 1, ShiftRight: 1 };
  on(keyTarget, 'keydown', e => { if (e.target?.tagName === 'INPUT' && e.target.type !== 'range') return; if (MOVE[e.code]) { keys.add(e.code); if (e.code.startsWith('Arrow')) e.preventDefault?.(); touch(); } });
  on(keyTarget, 'keyup', e => keys.delete(e.code));
  on(keyTarget, 'blur', () => keys.clear());

  let speed = 0; const prev = { x: pos.x, y: pos.y, z: pos.z };
  function update(dt) {
    prev.x = pos.x; prev.y = pos.y; prev.z = pos.z;
    if (glide) {
      glide.t += dt / glide.dur; const u = Math.min(1, glide.t), k = u * u * (3 - 2 * u);
      pos.x = glide.p0.x + (glide.p1.x - glide.p0.x) * k; pos.y = glide.p0.y + (glide.p1.y - glide.p0.y) * k; pos.z = glide.p0.z + (glide.p1.z - glide.p0.z) * k;
      yaw = yawT = glide.y0 + (glide.y1 - glide.y0) * k; pitch = pitchT = glide.a0 + (glide.a1 - glide.a0) * k;
      if (u >= 1) { free = !canStand(pos.x, pos.z) || heightOver(pos) > 3; eye = eyeT = heightOver(pos); glide = null; }
    } else {
      const clamp = v => Math.max(-1, Math.min(1, v));
      const f = clamp((keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0) + driven.forward);
      const s = clamp((keys.has('KeyD') || keys.has('KeyE') ? 1 : 0) - (keys.has('KeyA') || keys.has('KeyQ') ? 1 : 0) + driven.side);
      const tr = clamp((keys.has('ArrowRight') ? 1 : 0) - (keys.has('ArrowLeft') ? 1 : 0) + driven.turn);
      if (tr) yawT -= tr * dt * turnSpeed;
      if (f || s) {
        if (free) { free = false; stand = groundAt(pos.x, pos.z); pos.y = Math.min(pos.y, stand + 6); }
        const sp = (keys.has('ShiftLeft') || keys.has('ShiftRight') || driven.run ? run : walkSpeed) * dt / Math.hypot(f, s);
        tryMove((-Math.sin(yaw) * f + Math.cos(yaw) * s) * sp, (-Math.cos(yaw) * f - Math.sin(yaw) * s) * sp); walkTo = null; eyeT = eyeH; idleSince = now();
      }
      if (walkTo) {
        const dx = walkTo.x - pos.x, dz = walkTo.z - pos.z, d = Math.hypot(dx, dz), sp = Math.min(d, 2.2 * dt * Math.min(1, 0.35 + d));
        if (d < 0.05 || !tryMove(dx / d * sp, dz / d * sp)) walkTo = null;
      }
      const sm = 1 - Math.exp(-dt * 12); yaw += (yawT - yaw) * sm; pitch += (pitchT - pitch) * sm;
      if (!free) { eye += (eyeT - eye) * (1 - Math.exp(-dt * 3)); stand = groundHere(pos.x, pos.z); underfoot = lastName; pos.y += (stand + eye - pos.y) * (1 - Math.exp(-dt * 9)); }
      // left alone, the gaze wanders slowly from side to side
      if (drift && now() - idleSince > 9000) { driftPhase += dt; yawT += Math.cos(driftPhase * 0.11) * 0.035 * dt; pitchT += (Math.sin(driftPhase * 0.07) * 0.03 - 0.02 - pitchT) * dt * 0.05; } else driftPhase = 0;
    }
    const moved = Math.hypot(pos.x - prev.x, pos.z - prev.z) / Math.max(dt, 1e-3); speed += ((glide ? 0 : moved) - speed) * Math.min(1, dt * 6);      // walking pace, for footsteps
    dir.x = -Math.sin(yaw) * Math.cos(pitch); dir.y = Math.sin(pitch); dir.z = -Math.cos(yaw) * Math.cos(pitch);
    const cp = camera.position; cp.x = pos.x; cp.y = pos.y; cp.z = pos.z;
    camera.lookAt(pos.x + dir.x, pos.y + dir.y, pos.z + dir.z);
  }
  return {
    update, drive, set, goTo, walkToward, canStand, groundAt, floorAt, depthAt,
    get position() { return pos; }, get yaw() { return yaw; }, get pitch() { return pitch; }, get free() { return free; },
    get moving() { return !!glide || !!walkTo || keys.size > 0 || !!(driven.forward || driven.side || driven.turn); }, get speed() { return speed; }, get underfoot() { return underfoot; },
    /** Put the camera exactly here, looking exactly there, this frame (a tour drives it). */
    pose(p, target) { p = P3(p); target = P3(target); pos.x = p.x; pos.y = p.y; pos.z = p.z; [yaw, pitch] = aim(p, target); yawT = yaw; pitchT = pitch; glide = null; walkTo = null; free = true; },
    /** Hand the camera back to walking from wherever it is: down to eye height if that is ground you can stand on. */
    release() { free = !canStand(pos.x, pos.z); if (!free) { eye = Math.max(0.6, heightOver(pos)); eyeT = eyeH; } idleSince = now(); },
    setDrift(v) { drift = v; idleSince = now(); },
    /** The point `dist` ahead along the gaze, written into out (anything with x, y, z). */
    lookTarget(out, dist = 4) { out.x = pos.x + dir.x * dist; out.y = pos.y + dir.y * dist; out.z = pos.z + dir.z * dist; return out; },
    dispose() { for (const f of off) f(); off.length = 0; },
  };
}
