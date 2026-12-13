// Canals: a cut's water level along its line as level pounds joined by locks, and the locks themselves (a chamber filled
// and emptied through its sluices, gates, boats worked through in turn). Browser-safe.

// The pounds and locks along a canal's line: pts [[x, z]...] from its low end (where it joins the river or the sea, at
// `start` m) to its high end; ground(x, z) the land. The water keeps about `depth` below the ground (a shallow cut) and
// climbs by locks of at most `maxRise` m, never closer than `minPound` m apart (a flight where the land is steep), and
// never down (a canal climbing to its basin). Returns { level: [m per point], s: [m along per point], pounds: [{ s0, s1,
// level }], locks: [{ i, s, x, z, yaw, rise, lower, upper }], rise, length }.
export function canalProfile(pts, ground, { start = null, depth = 1.6, maxRise = 3, minRise = 1.2, minPound = 45, lockLength = 24 } = {}) {
  const s = [0]; for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const g = pts.map(p => ground(p[0], p[1]));
  // the ground smoothed along the line (a canal does not follow every hummock), less the cut
  const want = g.map((_, i) => { let a = 0, n = 0; for (let k = 0; k < pts.length; k++) if (Math.abs(s[k] - s[i]) < 40) { a += g[k]; n++; } return a / n - depth; });
  let lv = start ?? want[0];
  const level = [], locks = [], pounds = []; let p0 = 0, lastLock = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    // the ground has risen above the pound by a lock's worth: a lock here (once the pound is long enough)
    const need = want[i] - lv;
    if (need >= minRise && s[i] - lastLock >= minPound && s[i] >= lockLength) {
      const rise = Math.min(maxRise, Math.round(need * 2) / 2);
      if (rise >= minRise) {
        pounds.push({ s0: p0, s1: s[i], level: lv });
        const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
        locks.push({ i, s: s[i], x: pts[i][0], z: pts[i][1], yaw: Math.atan2(b[1] - a[1], b[0] - a[0]), rise, lower: lv, upper: lv + rise });
        lv += rise; p0 = s[i]; lastLock = s[i];
      }
    }
    level.push(lv);
  }
  pounds.push({ s0: p0, s1: s[s.length - 1], level: lv });
  return { level, s, pounds, locks, rise: lv - level[0], length: s[s.length - 1] };
}

// A canal lock: a chamber of area A (m^2) between an upper pound at `upper` and a lower at `lower` (m), filled and
// emptied through sluices of area `sluice` (m^2) with discharge coefficient cd: Q = cd a sqrt(2 g dh), A dh/dt = -Q
// (Torricelli), so sqrt(dh) falls linearly: dh(t) = (sqrt(dh0) - cd a sqrt(2g) t / (2 A))^2, equalised at
// T = 2 A sqrt(dh0) / (cd a sqrt(2 g)). Returns the level after t seconds of filling (dir 1) or emptying (-1) from
// `from`, and that time T.
export function lockLevel({ upper, lower, area, sluice = 0.6, cd = 0.6, g = 9.81 }, from, dir, t) {
  const target = dir > 0 ? upper : lower, dh0 = Math.abs(target - from), k = cd * sluice * Math.sqrt(2 * g) / (2 * area);
  const root = Math.max(0, Math.sqrt(dh0) - k * t), dh = root * root;
  return { level: target - Math.sign(target - from) * dh, T: Math.sqrt(dh0) / k };
}

// A lock's working through time: boats arrive going up (+1) or down (-1); the lock turns round for each (fill or empty,
// gates open and shut, the boat moves in and out) in the order they came. step(dt) advances it; the chamber's level,
// the gates (0 shut .. 1 open, lower and upper) and the paddles are read off for drawing; water used counts each
// lockful let down from the upper pound. createLock({ upper, lower, length, width, sluice, cd, gate (s to swing),
// move (s for a boat to come in or go out) }).
export function createLock(o) {
  const area = o.length * o.width, spec = { upper: o.upper, lower: o.lower, area, sluice: o.sluice ?? 0.6, cd: o.cd ?? 0.6 };
  const gateT = o.gate ?? 25, moveT = o.move ?? 40;
  const st = { level: o.lower, lowerGate: 1, upperGate: 0, paddles: 0, phase: 'idle', t: 0, boat: null, from: o.lower, used: 0, passed: 0 };
  const queue = [];
  // the next thing to do for a boat at the chamber's level: fill or empty toward the side it comes in by
  function step(dt) {
    st.t += dt;
    const near = d => Math.abs(st.level - (d > 0 ? o.upper : o.lower)) < 0.01;
    switch (st.phase) {
      case 'idle': {
        if (!queue.length) return;
        st.boat = queue.shift();
        // first the chamber to the boat's side: going up it enters from below
        const side = st.boat.dir > 0 ? -1 : 1;
        st.phase = near(side) ? 'opening-in' : 'closing-for-level'; st.t = 0; st.want = side;
        break;
      }
      case 'closing-for-level': { st.lowerGate = Math.max(0, st.lowerGate - dt / gateT); st.upperGate = Math.max(0, st.upperGate - dt / gateT); if (!st.lowerGate && !st.upperGate) { st.phase = 'levelling-empty'; st.t = 0; st.from = st.level; } break; }
      case 'levelling-empty': { st.paddles = 1; const r = lockLevel(spec, st.from, st.want, st.t); if (st.want > 0) st.used += Math.max(0, r.level - st.level) * area; st.level = r.level; if (st.t >= r.T) { st.level = st.want > 0 ? o.upper : o.lower; st.paddles = 0; st.phase = 'opening-in'; st.t = 0; } break; }
      case 'opening-in': { const k = st.want > 0 ? 'upperGate' : 'lowerGate'; st[k] = Math.min(1, st[k] + dt / gateT); if (st[k] >= 1) { st.phase = 'boat-in'; st.t = 0; } break; }
      case 'boat-in': { st.boat.pos = Math.min(1, st.t / moveT); if (st.t >= moveT) { st.phase = 'closing'; st.t = 0; } break; }
      case 'closing': { const k = st.want > 0 ? 'upperGate' : 'lowerGate'; st[k] = Math.max(0, st[k] - dt / gateT); if (st[k] <= 0) { st.phase = 'levelling'; st.t = 0; st.from = st.level; } break; }
      case 'levelling': { st.paddles = 1; const dir = st.boat.dir; const r = lockLevel(spec, st.from, dir, st.t); if (dir > 0) st.used += Math.max(0, r.level - st.level) * area; st.level = r.level; if (st.t >= r.T) { st.level = dir > 0 ? o.upper : o.lower; st.paddles = 0; st.phase = 'opening-out'; st.t = 0; } break; }
      case 'opening-out': { const k = st.boat.dir > 0 ? 'upperGate' : 'lowerGate'; st[k] = Math.min(1, st[k] + dt / gateT); if (st[k] >= 1) { st.phase = 'boat-out'; st.t = 0; } break; }
      case 'boat-out': { st.boat.pos = 1 + Math.min(1, st.t / moveT); if (st.t >= moveT) { st.passed++; st.boat.done = true; st.boat.onDone?.(); st.boat = null; st.phase = 'idle'; st.t = 0; } break; }
    }
  }
  return { state: st, area, step, arrive(boat) { queue.push(boat); return boat; }, get queue() { return queue; }, fillTime: () => lockLevel(spec, o.lower, 1, 0).T };
}

