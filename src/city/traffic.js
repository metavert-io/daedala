// Traffic on a network: each car follows the one ahead by the Intelligent Driver Model (Treiber, Hennecke & Helbing 2000):
//   dv/dt = a [1 - (v / v0)^delta - (s*(v, dv) / s)^2],  s* = s0 + v T + v dv / (2 sqrt(a b))
// with s the gap to the leader (bumper to bumper) and dv the closing speed. In a steady stream every car keeps the
// equilibrium gap s_e(v) = (s0 + v T) / sqrt(1 - (v / v0)^delta), which gives the fundamental diagram: density
// 1 / (s_e + length), flow density x v.
// Cars drive on the right of each street, one lane each way, and obey the junctions (junctions.js: give way, stop,
// all-way stop, signals, roundabouts; no two conflicting movements in a junction's box at once), pedestrian crossings and
// emergency vehicles; routed vehicles (buses, trams, freight, fire engines) follow their routes and stop at their stops.
// Browser-safe.
import { rng } from '../rand.js';
import { junctionTable, signalState } from './junctions.js';

export const IDM = { v0: 13.9, T: 1.4, s0: 2, a: 1.2, b: 2.0, delta: 4, length: 4.5 };
// in town: shorter headways and brisker starts (a queue leaves a signal at about 1,850 vehicles an hour)
export const IDM_URBAN = { ...IDM, T: 1.0, a: 1.5 };

export function idmAccel(v, gap, dv, p = IDM) {
  const ss = p.s0 + Math.max(0, v * p.T + v * dv / (2 * Math.sqrt(p.a * p.b)));
  return p.a * (1 - (v / p.v0) ** p.delta - (ss / Math.max(gap, 0.01)) ** 2);
}
export const equilibriumGap = (v, p = IDM) => (p.s0 + v * p.T) / Math.sqrt(1 - (v / p.v0) ** p.delta);
// the steady speed at a gap (bisection on s_e(v) = gap)
export function equilibriumSpeed(gap, p = IDM) {
  if (gap <= p.s0) return 0;
  let lo = 0, hi = p.v0 * (1 - 1e-12);
  for (let i = 0; i < 100; i++) { const m = (lo + hi) / 2; if (equilibriumGap(m, p) < gap) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
// flow (vehicles per second) at a density (vehicles per metre) in the steady state
export const fundamentalFlow = (rho, p = IDM) => rho * equilibriumSpeed(1 / rho - p.length, p);

// Cars on a ring road of length L (for tests): returns { step(dt), cars: [{ x, v }] }
export function ringRoad(n, L, p = IDM, { perturb = 0 } = {}) {
  const cars = Array.from({ length: n }, (_, i) => ({ x: (i * L) / n + (i === 0 ? perturb : 0), v: equilibriumSpeed(L / n - p.length, p) }));
  return {
    cars,
    step(dt) {
      const acc = cars.map((c, i) => { const lead = cars[(i + 1) % n]; let gap = lead.x - c.x - p.length; if (gap < -p.length) gap += L; return idmAccel(c.v, gap, c.v - lead.v, p); });
      cars.forEach((c, i) => { const v1 = Math.max(0, c.v + acc[i] * dt); c.x = (c.x + (c.v + v1) / 2 * dt) % L; c.v = v1; });
    },
  };
}

// What traffic holds on the heap, in 4-byte words: a car (its record, its driver's parameters, its path planned up to 64
// edges ahead, its last edges, its place in its lane), and a junction's table: a byte for every pair of movements (arms^4)
// and every turn (arms^2), and its arms
export const TRAFFIC_WORDS = Object.freeze({ car: 1024, arm: 32 });
export const tableWords = arms => arms ** 4 / 4 + arms * arms / 4 + TRAFFIC_WORDS.arm * arms;

// Traffic on a Network. Each car follows the one ahead by the IDM and obeys the junctions:
//   - a junction (a node of three or more streets, or one given a control) has a box of `radius` round the node; a car
//     stops at the line before it unless it holds a reservation for its movement (the arm it comes in by -> the arm it
//     leaves by). A reservation is made only when no movement that conflicts with it is reserved (junctions.js: paths
//     that cross or merge), there is room on the exit (the box is kept clear), and the control allows it; it is released
//     when the car's rear has left the box. So no two conflicting movements are ever in a box together.
//   - streets are often chains of short edges: each car plans its path some way ahead (forced through bends, chosen at
//     junctions: its route, or at random with busier streets more likely) and looks along it for the car ahead, the next
//     junction's line, its stops and pedestrian crossings.
//   - controls (o.control(node) -> { control, major, phases, cycle, offset } or null):
//       none      first come, first served;
//       giveway   the major road's arms (major: edges) go first; a minor car goes when every car on a higher-priority
//                 arm whose movement conflicts with its own is at least the critical gap away (time to the box), and
//                 the last car from its arm went at least the follow-up time before;
//       stop      as give way, and the minor car must first come to a stop at the line;
//       allstop   every car stops; they go in the order they stopped (non-conflicting ones together);
//       signal    phases of green, amber and all-red over a cycle with an offset (junctions.js signalState); on green a
//                 turning car gives way to conflicting traffic going straight on (permissive turns); on amber a car goes
//                 only if it cannot stop comfortably, or if it was waiting at the line to turn across; a car let through
//                 earlier that has not reached the line gives its reservation back when it can still stop and would
//                 not reach the line before the red (held up behind a slow car, say), and stops;
//     among arms of the same priority, a turning movement gives way to a straighter one, and equal ones go first come,
//     first served. A roundabout is a ring of one-way edges whose entries give way (junctions.js makeRoundabout).
//   - priority 2 (an emergency vehicle): signals turn green for its arm, conflicting traffic waits for it, cars ahead on
//     its path pull over, and it treats red and stop as give way (slowing to cross).
//   - pedestrian crossings (o.crossings: [{ edge, node, s (m from that node), kind 'zebra' | 'signal', rate (people/s) }])
//     with people arriving at random: on a zebra they step out when the cars can stop, at signals when the arm they cross
//     is red; cars stop before an occupied crossing.
//   - cars with a route (an edge list) follow it and arrive (onArrive), optionally looping; transit vehicles stop at their
//     stops for a dwell (onStop).
// Options: cars (count of random cars), seed, limit (attr) => m/s, weight (attr), idm, lane (m from the centreline, or
// (attr) => m), where ((x, z) => bool), control, junctionRadius (node) => m, crossings, criticalGap (s, default 6.5:
// crossing a major road from a stop, as the HCM has it), followUp (s, 3), look (m: how far ahead a car looks), onArrive,
// onStop, time (s: the clock to start at), mem (an account, { reserve(words, what) }: a node's, geo/limits.js nodeMemory)
// each car is counted against before it is kept and each junction's table before it is made, TRAFFIC_WORDS (none: nothing
// is counted).
// Returns { cars, step(dt), counts, params, add(spec), remove(car), setControl(node, spec), signalOf(node, edge),
//   junction(node), crossings, pointAt(car, back), now() }; each car: { e, from, s (front, m along), v, x, z, yaw (its
//   middle), len, kind, priority, route, next (the edge after this one), ahead ([edge, from] planned), ... }.
export function createTraffic(net, o = {}) {
  const r = rng(o.seed ?? 3), base = { ...IDM, ...(o.idm ?? {}) };
  const limit = o.limit ?? (a => [8, 11, 14, 25, 0, 0][a.kind ?? 1] ?? 11), weight = o.weight ?? (a => [0.2, 1, 3, 6, 0, 0][a.kind ?? 1] ?? 1);
  const laneW = o.lane ?? 1.8, TC = o.criticalGap ?? 6.5, TF = o.followUp ?? 3, LOOK = o.look ?? 150;
  const usable = e => !!net.live[e] && limit(net.attr[e]) > 0 && (!o.where || o.where(net.x[net.a[e]], net.z[net.a[e]]));
  const canGo = (e, n) => usable(e) && (!net.attr[e].oneway || net.a[e] === n);
  const laneOff = typeof laneW === 'function' ? (e => (net.attr[e].oneway ? 0 : laneW(net.attr[e]))) : (e => (net.attr[e].oneway ? 0 : laneW));
  let counts = new Float32Array(net.a.length);
  let clock = o.time ?? 0;   // (start the clock where another one left off: signals keep their phase across a remake)
  const cars = [];
  const lanes = new Map(), laneOf = (e, from) => { const k = e * 2 + (net.a[e] === from ? 0 : 1); let l = lanes.get(k); if (!l) lanes.set(k, (l = [])); return l; };
  const peekLane = (e, from) => lanes.get(e * 2 + (net.a[e] === from ? 0 : 1));
  const to = c => net.other(c.e, c.from);
  const lenOf = e => net.length(e) || 1e-6;

  // ---------------------------------------------------------------- junctions
  const J = new Map(), specs = new Map();
  const radiusOf = n => {
    if (o.junctionRadius) return o.junctionRadius(n);
    let w = 0; for (const e of net.adj[n]) w = Math.max(w, (net.attr[e].width ?? 7) / 2);
    return Math.max(3.5, Math.min(14, w + 1));
  };
  // the length of the street from node n along edge e to the next junction or end (bends followed)
  function armLength(n, e, cap = 60) {
    let L = 0, cur = n, ed = e;
    for (let g = 0; g < 40 && L < cap; g++) {
      L += lenOf(ed); const m = net.other(ed, cur), adj = net.adj[m].filter(usable);
      if (adj.length !== 2 || specs.has(m) || (o.control && o.control(m))) break;
      const nx = adj[0] === ed ? adj[1] : adj[0]; cur = m; ed = nx;
    }
    return L;
  }
  function junction(n) {
    let j = J.get(n); if (j !== undefined) return j;
    const spec = specs.has(n) ? specs.get(n) : (o.control ? o.control(n) : null);
    const deg = net.adj[n].filter(usable).length;
    if (deg < 3 && !spec) { J.set(n, null); return null; }
    let rad = radiusOf(n); for (const e of net.adj[n]) rad = Math.min(rad, armLength(n, e) * 0.45);
    rad = Math.max(1, rad);
    o.mem?.reserve(tableWords(net.adj[n].length), "the junctions' tables (a byte for every pair of movements, arms^4)");
    j = { n, radius: rad, table: junctionTable(net, n, { radius: rad, lane: typeof laneW === 'function' ? 1.8 : laneW }), kind: spec?.control ?? 'none', major: new Set(spec?.major ?? []),
      plan: spec?.phases ? { phases: spec.phases, cycle: spec.cycle, offset: spec.offset ?? 0 } : null, res: new Map(), lastIn: new Map(), waiting: new Map(), stopped: new Map(), preempt: null };
    if (j.kind === 'roundabout') j.kind = 'giveway';
    J.set(n, j); return j;
  }
  const isJunction = n => !!junction(n);
  // the radius at a node for drawing corners: the junction's, or a little for a bend
  const curveR = n => { const j = junction(n); return j ? j.radius : 3; };
  const rEff = (n, eA, eB) => Math.max(0.5, Math.min(curveR(n), lenOf(eA) * 0.45, lenOf(eB) * 0.45));
  function release(c, n) { const j = J.get(n); if (j) { j.res.delete(c); j.waiting.delete(c); j.stopped.delete(c); } }
  function setControl(n, spec) {
    const old = J.get(n); specs.set(n, spec); J.delete(n);
    const j = junction(n); if (j && old) { for (const [c, m] of old.res) j.res.set(c, m); }
  }
  function signalOf(n, e) {
    const j = junction(n); if (!j || !j.plan) return null;
    if (j.preempt && j.preempt.until > clock) return j.preempt.edge === e ? ['green', 1] : ['red', 1];
    return signalState(j.plan, e, clock);
  }

  // ---------------------------------------------------------------- paths
  const choose = (c, e, n) => {
    if (c.route) { const k = c.rk + 1; c.rk = k; if (k < c.route.length) return c.route[k]; if (c.loop) { c.rk = 0; return c.route[0]; } return -1; }
    const opts = net.adj[n].filter(f => f !== e && canGo(f, n));
    if (!opts.length) return canGo(e, n) ? e : -1;   // a dead end: turn round
    if (opts.length === 1 && !junction(n)) return opts[0];
    let w = opts.reduce((a, f) => a + weight(net.attr[f]), 0), t = r() * w;
    for (const f of opts) { t -= weight(net.attr[f]); if (t <= 0) return f; }
    return opts[opts.length - 1];
  };
  // plan the path at least LOOK metres ahead (and through the next junction)
  function plan(c) {
    let [e, f] = c.ahead.length ? c.ahead[c.ahead.length - 1] : [c.e, c.from], d = lenOf(c.e) - c.s;
    for (const [e2] of c.ahead) d += lenOf(e2);
    for (let g = 0; g < 64 && (d < LOOK + 40 || !c.ahead.length); g++) {
      if (c.ahead.length && c.ahead[c.ahead.length - 1][0] === -1) break;
      const n = net.other(e, f), x = choose(c, e, n);
      if (x < 0) { c.ahead.push([-1, n]); break; }
      c.ahead.push([x, n]); e = x; f = n; d += lenOf(x);
    }
    c.next = c.ahead.length ? c.ahead[0][0] : -1;
  }
  // walk a car's path: fn(edge, from, offset of the edge's start from the car's front) until it returns true or LOOK
  function walk(c, fn) {
    let off = -c.s;
    if (fn(c.e, c.from, off)) return;
    off += lenOf(c.e);
    for (const [e, f] of c.ahead) { if (e < 0 || off > LOOK) return; if (fn(e, f, off)) return; off += lenOf(e); }
  }
  // the next junction on a car's path: { n, j, d (front to node), inE, outE } or null
  function nextJunction(c) {
    let d = lenOf(c.e) - c.s, prev = c.e, f = c.from;
    let n = net.other(prev, f);
    for (let k = 0; k <= c.ahead.length; k++) {
      const j = junction(n);
      if (j) { const out = c.ahead[k]?.[0] ?? -1; return out < 0 ? null : { n, j, d, inE: prev, outE: out }; }
      const nx = c.ahead[k]; if (!nx || nx[0] < 0 || d > LOOK) return null;
      prev = nx[0]; f = nx[1]; d += lenOf(prev); n = net.other(prev, f);
    }
    return null;
  }
  // a car's planned exit at node n (if it plans to come through it): the edge after
  const exitAt = (q, n) => { if (net.other(q.e, q.from) === n) return q.ahead[0]?.[0] ?? -1; for (let k = 0; k < q.ahead.length; k++) if (q.ahead[k][0] >= 0 && net.other(q.ahead[k][0], q.ahead[k][1]) === n) return q.ahead[k + 1]?.[0] ?? -1; return -2; };
  // cars coming into node n along the arm `arm` (bends followed back), nearest first: [car, front's distance to the node]
  function* approaching(n, arm, maxD) {
    let e = arm, cur = n, acc = 0;
    for (let g = 0; g < 40 && acc < maxD; g++) {
      const far = net.other(e, cur), l = peekLane(e, far), L = lenOf(e);
      if (l) for (let i = l.length - 1; i >= 0; i--) { const q = l[i], d = acc + L - q.s; if (d > maxD) break; yield [q, d]; }
      acc += L;
      const adj = net.adj[far].filter(usable); if (adj.length !== 2 || junction(far)) return;
      const nx = adj[0] === e ? adj[1] : adj[0]; cur = far; e = nx;
    }
  }
  // free road on the exit from node n along edge out (bends followed), beyond the box
  function exitRoom(j, out, c) {
    let need = c.len + 1; for (const [q, m] of j.res) if (q !== c && m[1] === out && q.passed !== j.n) need += q.len + 2;
    let e = out, cur = j.n, acc = 0;
    for (let g = 0; g < 20; g++) {
      const l = peekLane(e, cur), L = lenOf(e);
      if (l && l.length) { const q = l[0]; return acc + q.s - q.len - j.radius + Math.min(q.v, 8) * 2 > need; }
      acc += L; if (acc - j.radius > need) return true;
      const m = net.other(e, cur), adj = net.adj[m].filter(f => f !== e && canGo(f, m)); if (adj.length !== 1 || junction(m)) return acc - j.radius > Math.min(need, 8);
      cur = m; e = adj[0];
    }
    return true;
  }
  // does an emergency vehicle come into this junction on a movement conflicting with (inE -> outE)?
  function emergencyNear(j, c, inE, outE) {
    for (const a of j.table.arms) {
      if (!a.into || a.e === inE) continue;
      for (const [q] of approaching(j.n, a.e, 150)) { if (q.priority < 2) continue; const x = exitAt(q, j.n); if (x === -2 || x < 0 || j.table.conflicts(inE, outE, a.e, x)) return true; }
    }
    return false;
  }
  // every conflicting car on the arms `higher` picks is at least the critical gap away
  function gapsOK(j, c, inE, outE, higher, tc) {
    for (const a of j.table.arms) {
      if (!a.into || a.e === inE || !higher(a.e)) continue;
      const vlim = limit(net.attr[a.e]);
      for (const [q, d] of approaching(j.n, a.e, vlim * tc + j.radius + 30)) {
        if (q.grant === j.n) continue;
        const x = exitAt(q, j.n); if (x >= 0 && !j.table.conflicts(inE, outE, a.e, x)) continue;
        const toBox = Math.max(0, d - j.radius), eta = toBox / Math.max(q.v, 0.1);
        if (q.v < 0.5 && toBox < 4) return false;   // standing at its line, it goes as soon as it may
        if (eta < tc) return false;
      }
    }
    return true;
  }
  // arms of the same priority: a turning movement gives way to a straighter one (the critical gap), equal turns go first
  // come, first served (the earlier waiting car, if it has room, goes first)
  function sameLevelOK(j, c, inE, outE, level, since, turn) {
    for (const a of j.table.arms) {
      if (!a.into || a.e === inE || !level(a.e)) continue;
      for (const [q, d] of approaching(j.n, a.e, 160)) {
        if (q.grant === j.n) continue;
        const x = exitAt(q, j.n); if (x < 0 || !j.table.conflicts(inE, outE, a.e, x)) continue;
        const tq = j.table.turn(a.e, x);
        if (tq < turn) { const toBox = Math.max(0, d - j.radius); if ((q.v < 0.5 && toBox < 4) || toBox / Math.max(q.v, 0.1) < TC - 0.5) return false; }
        else if (tq === turn) { const w = j.waiting.get(q); if (w && (w.t < since || (w.t === since && q.id < c.id)) && exitRoom(j, x, q)) return false; }
      }
    }
    return true;
  }
  // may car c (the first before the line) enter junction j on (inE -> outE) now?
  function mayEnter(c, j, inE, outE, dStop) {
    for (const [q, m] of j.res) if (q !== c && j.table.conflicts(inE, outE, m[0], m[1])) return false;
    if (outE !== inE && !exitRoom(j, outE, c)) return false;
    const since = j.waiting.get(c)?.t ?? clock, kind = j.kind;
    if (c.priority >= 2) {
      // an emergency vehicle slows to cross against a red light or a stop sign
      const mustSlow = kind === 'stop' || kind === 'allstop' || (kind === 'signal' && signalOf(j.n, inE)?.[0] !== 'green');
      return !mustSlow || (c.v < 4.5 && dStop < 10);
    }
    if (emergencyNear(j, c, inE, outE)) return false;
    const turn = j.table.turn(inE, outE), sameLevel = level => sameLevelOK(j, c, inE, outE, level, since, turn);
    if (kind === 'none') return sameLevel(() => true);
    if (kind === 'giveway' || kind === 'stop') {
      if (j.major.has(inE)) return sameLevel(e => j.major.has(e));
      if (kind === 'stop' && !j.stopped.has(c)) return false;
      if (clock - (j.lastIn.get(inE) ?? -1e9) < TF) return false;
      return gapsOK(j, c, inE, outE, e => j.major.has(e), TC + (turn === 2 ? 0.5 : 0)) && sameLevel(e => !j.major.has(e));
    }
    if (kind === 'allstop') {
      const t = j.stopped.get(c); if (t === undefined) return false;
      for (const [q, tq] of j.stopped) {
        if (q === c || q.grant === j.n) continue;
        const w = j.waiting.get(q); if (!w || w.inE === inE) continue;
        if (tq > t || (tq === t && q.id > c.id)) continue;
        if (j.table.conflicts(inE, outE, w.inE, w.outE) && exitRoom(j, w.outE, q)) return false;
      }
      return true;
    }
    if (kind === 'signal') {
      const st = signalOf(j.n, inE); if (!st) return sameLevel(() => true);
      if (st[0] === 'red') return false;
      const green = e => { const s2 = signalOf(j.n, e); return !!s2 && s2[0] !== 'red'; };
      // on amber: go only if too close to stop; or, waiting at the line to turn across, go now the others are stopping
      if (st[0] === 'amber') return (dStop < c.v * c.v / (2 * 3.5) && c.v > 2) || (turn !== 0 && dStop < 3 && clock - since > 1.5 && st[1] > 1 && sameLevel(green));
      return sameLevel(green);
    }
    return true;
  }

  // ---------------------------------------------------------------- pedestrian crossings
  const crossings = (o.crossings ?? []).filter(x => net.live[x.edge]).map(x => ({ ...x, peds: [], wait: [0, 0], next: [0, 0], width: x.width ?? Math.max(5, (net.attr[x.edge].width ?? 8) - 2) }));
  const crossingsOn = new Map(); for (const x of crossings) { if (!crossingsOn.has(x.edge)) crossingsOn.set(x.edge, []); crossingsOn.get(x.edge).push(x); }
  const expo = rate => -Math.log(1 - r() * 0.999999) / Math.max(rate, 1e-9);
  for (const x of crossings) x.next = [expo(x.rate ?? 0.05), expo(x.rate ?? 0.05)];
  // where crossing x lies along its edge for a car leaving node `from`
  const crossAt = (x, from) => { const L = lenOf(x.edge), sA = x.node === net.a[x.edge] ? x.s : L - x.s; return from === net.a[x.edge] ? sA : L - sA; };
  function stepCrossings(dt) {
    for (const x of crossings) {
      for (const side of [0, 1]) { x.next[side] -= dt; if (x.next[side] <= 0) { x.wait[side]++; x.next[side] = expo(x.rate ?? 0.05); } }
      let go = false;
      if (x.kind === 'signal') { const st = signalOf(x.node, x.edge); go = !!st && st[0] === 'red' && st[1] > x.width / 1.3; }
      else {
        // a zebra: step out when no car on either lane is about to reach it fast
        go = true;
        for (const from of [net.a[x.edge], net.b[x.edge]]) {
          const at = crossAt(x, from);
          // cars on this edge and the ones coming onto it
          for (const [q, d0] of approaching(net.other(x.edge, from), x.edge, 80)) { const d = d0 - (lenOf(x.edge) - at); if (d < -1 || d > 60) continue; if (d / Math.max(q.v, 0.1) < 2.2 && q.v > 1.5 && d < q.v * q.v / (2 * 3) + 2) { go = false; break; } }
          if (!go) break;
        }
      }
      if (go) for (const side of [0, 1]) while (x.wait[side] > 0) { x.wait[side]--; x.peds.push({ side, u: 0, speed: 1.2 + r() * 0.3, lane: r() }); }
      for (const p of x.peds) p.u += p.speed * dt / x.width;
      x.peds = x.peds.filter(p => p.u < 1);
    }
  }
  const crossingBlocks = x => x.peds.length > 0 || (x.kind !== 'signal' && (x.wait[0] > 0 || x.wait[1] > 0));

  // ---------------------------------------------------------------- cars
  let nextId = 1;
  function make(spec) {
    const c = { id: nextId++, e: spec.e, from: spec.from, s: spec.s ?? 0, v: spec.v ?? 0, x: 0, z: 0, yaw: 0, len: spec.len ?? base.length, seed: spec.seed ?? r(), next: -1, ahead: [],
      p: { ...base, ...(spec.idm ?? {}) }, kind: spec.kind ?? 'car', priority: spec.priority ?? 0, route: spec.route ?? null, rk: 0, loop: !!spec.loop, endS: spec.endS,
      stops: spec.stops ?? null, si: 0, dwellUntil: 0, onArrive: spec.onArrive, onStop: spec.onStop, tag: spec.tag, grant: -1, boxes: [], hist: [], yieldUntil: 0, pull: 0 };
    if (c.route) { const k = c.route.indexOf(c.e, spec.ri ?? 0); c.rk = k >= 0 ? k : 0; }
    return c;
  }
  function add(spec) {
    if (!net.live[spec.e]) return null;
    const c = make(spec), l = laneOf(c.e, c.from);
    if (!spec.force && l.some(q => c.s > q.s - q.len - 1 && c.s - c.len < q.s + 1)) return null;
    plan(c);
    // (a car ahead whose rear still reaches back to here)
    if (!spec.force) { let hit = false; walk(c, (e2, f2, off) => { if (off <= 0) return false; const l2 = peekLane(e2, f2); if (l2) for (const q of l2) if (off + q.s - q.len < 1.5) hit = true; return hit || off > 30; }); if (hit) return null; }
    o.mem?.reserve(TRAFFIC_WORDS.car, 'the cars');
    l.push(c); l.sort((a, b) => a.s - b.s); cars.push(c);
    place(c);
    return c;
  }
  function remove(c) {
    const l = laneOf(c.e, c.from), i = l.indexOf(c); if (i >= 0) l.splice(i, 1);
    const k = cars.indexOf(c); if (k >= 0) cars.splice(k, 1);
    for (const b of c.boxes) release(c, b.n);
    if (c.grant >= 0) release(c, c.grant);
    for (const j of J.values()) if (j) { j.waiting.delete(c); j.stopped.delete(c); j.res.delete(c); }
    c.removed = true;
  }

  // ---------------------------------------------------------------- where a car is: along its path, round the corners
  const lanePt = (e, from, s, out) => {
    const a = from, b = net.other(e, from), L = lenOf(e), ux = (net.x[b] - net.x[a]) / L, uz = (net.z[b] - net.z[a]) / L, off = laneOff(e);
    out[0] = net.x[a] + ux * s - uz * off; out[1] = net.z[a] + uz * s + ux * off; out[2] = ux; out[3] = uz; return out;
  };
  const A4 = [0, 0, 0, 0], B4 = [0, 0, 0, 0];
  // a point on the curve from edge eA (leaving fromA) through node n onto eB, t in 0..1 over the 2r band round the node
  function corner(eA, fromA, eB, n, t, out) {
    const rr = rEff(n, eA, eB); lanePt(eA, fromA, lenOf(eA) - rr, A4); lanePt(eB, n, rr, B4);
    const h = Math.max(rr * 0.6, Math.hypot(B4[0] - A4[0], B4[1] - A4[1]) * 0.4);
    const p1x = A4[0] + A4[2] * h, p1z = A4[1] + A4[3] * h, p2x = B4[0] - B4[2] * h, p2z = B4[1] - B4[3] * h, u = 1 - t;
    out[0] = u * u * u * A4[0] + 3 * u * u * t * p1x + 3 * u * t * t * p2x + t * t * t * B4[0];
    out[1] = u * u * u * A4[1] + 3 * u * u * t * p1z + 3 * u * t * t * p2z + t * t * t * B4[1];
    return out;
  }
  // the point `back` metres behind the car's front along its path (its last few edges), [x, z]
  function pointAt(c, back, out = [0, 0]) {
    let s = c.s - back, e = c.e, from = c.from, k = c.hist.length, nextE = c.next, prevE = k ? c.hist[k - 1][0] : -1, prevFrom = k ? c.hist[k - 1][1] : -1;
    while (s < 0 && k > 0) { k--; nextE = e; e = c.hist[k][0]; from = c.hist[k][1]; s += lenOf(e); prevE = k ? c.hist[k - 1][0] : -1; prevFrom = k ? c.hist[k - 1][1] : -1; }
    const L = lenOf(e), n = net.other(e, from);
    if (nextE >= 0 && net.live[nextE]) { const rr = rEff(n, e, nextE); if (s > L - rr) return corner(e, from, nextE, n, Math.min(0.5, (s - (L - rr)) / (2 * rr)), out); }
    if (prevE >= 0 && net.live[prevE]) { const rr = rEff(from, prevE, e); if (s < rr) return corner(prevE, prevFrom, e, from, 0.5 + Math.max(0, s) / (2 * rr), out); }
    lanePt(e, from, Math.max(0, Math.min(L, s)), A4); out[0] = A4[0]; out[1] = A4[1]; return out;
  }
  const F2 = [0, 0], R2 = [0, 0];
  function place(c) {
    const f = Math.min(0.3, c.len * 0.1);
    pointAt(c, f, F2); pointAt(c, c.len - f, R2);
    c.x = (F2[0] + R2[0]) / 2; c.z = (F2[1] + R2[1]) / 2; c.yaw = Math.atan2(F2[1] - R2[1], F2[0] - R2[0]);
    if (c.pull) { const s2 = Math.sin(c.yaw), c2 = Math.cos(c.yaw); c.x += -s2 * c.pull; c.z += c2 * c.pull; }
  }

  // ---------------------------------------------------------------- a step
  // level of detail (step(dt, { lod }) or o.lod: { x, z, near = 250, far = 600 }): cars more than `near` metres from (x, z)
  // step every second call and those beyond `far` every fourth (staggered by id), each by the time since its own last
  // step; emergency vehicles always step. Far cars cost a quarter as much and move in steps of a few frames, too far off
  // to see it.
  let calls = 0, lastMoves = 0;
  const rateOf = (c, lod) => { if (!lod || c.priority >= 2) return 1; const d = Math.hypot(c.x - lod.x, c.z - lod.z); return d < (lod.near ?? 250) ? 1 : d < (lod.far ?? 600) ? 2 : 4; };
  function step(dt, so = {}) {
    clock += dt; calls++;
    const lod = so.lod ?? o.lod ?? null;
    if (crossings.length) stepCrossings(dt);
    // emergency vehicles: signals ahead turn for them, cars ahead on their path pull over
    for (const c of cars) {
      if (c.priority < 2) continue;
      const nj = nextJunction(c);
      if (nj && nj.j.plan && nj.d < 160) nj.j.preempt = { edge: nj.inE, until: clock + 2 };
      walk(c, (e, f, off) => { const l = peekLane(e, f); if (l) for (const q of l) { const d = off + q.s; if (q !== c && d > 0 && d < 90) q.yieldUntil = clock + 2.5; } return off > 90; });
    }
    const moves = [];
    for (const l of lanes.values()) for (let i = 0; i < l.length; i++) {
      const c = l[i], e = c.e, L = lenOf(e), every = rateOf(c, lod);
      if (every > 1 && (calls + c.id) % every) continue;
      const cdt = Math.min(0.4, clock - (c.lastStep ?? clock - dt)); c.lastStep = clock;
      let vmax = Math.min(limit(net.attr[e]), c.p.v0 ?? Infinity);
      // the car ahead along the path (an emergency vehicle passes cars pulled over)
      let gap = Infinity, dv = 0, lead = null, leadD = Infinity;
      const skip = q => c.priority >= 2 && q.yieldUntil > clock;
      let k = i + 1; while (k < l.length && skip(l[k])) k++;
      if (k < l.length) { lead = l[k]; leadD = l[k].s - l[k].len - c.s; }
      else walk(c, (e2, f2, off) => { if (e2 === c.e && f2 === c.from && off <= 0) return false; const l2 = peekLane(e2, f2); if (l2) for (const q of l2) { if (q === c || skip(q)) continue; lead = q; leadD = off + q.s - q.len; return true; } return false; });
      if (lead) { gap = leadD; dv = c.v - lead.v; }
      const ob = (d) => { if (d < gap) { gap = d; dv = c.v; } };
      // the end of the path: a dead end to turn at, or the route's end
      if (c.route && c.ahead.length && c.ahead[c.ahead.length - 1][0] === -1) {
        let off = lenOf(c.e) - c.s; for (const [e2] of c.ahead) { if (e2 < 0) break; off += lenOf(e2); }
        const lastE = c.ahead.length > 1 ? c.ahead[c.ahead.length - 2][0] : c.e, end = c.endS ?? lenOf(lastE);
        ob(off - lenOf(lastE) + end + c.p.s0);
      }
      // the junction ahead
      const nj = nextJunction(c);
      // a signal's grant is given back (the dilemma zone, decided again each step) when the car has not reached the line, can
      // still stop at it, and will not reach it before the red: on the amber at its present speed, or once it is red (a car
      // let through on the last of the green and held up behind a slow one would otherwise go in on red)
      if (nj && c.grant === nj.n && nj.j.kind === 'signal' && c.priority < 2) {
        const st = signalOf(nj.n, nj.inE), dStop = nj.d - nj.j.radius - 0.5;
        if (st && st[0] !== 'green' && dStop > 0.5 && dStop > c.v * c.v / (2 * 3.5) && (st[0] === 'red' || dStop / Math.max(c.v, 0.1) > st[1])) { nj.j.res.delete(c); c.grant = -1; }
      }
      if (nj && c.grant !== nj.n) {
        const { n, j, d, inE, outE } = nj, dStop = d - j.radius - 0.5;
        // (a car turning back at a short dead end still in this junction's box from its last pass waits to leave it: one
        // reservation a car at a junction, and the last one is released when its rear leaves the box)
        const still = c.boxes.some(b => b.n === n);
        const head = !lead || lead.grant === n || lead.passed === n || leadD > dStop + 2;
        if (head && dStop < LOOK) {
          if (!j.waiting.has(c)) j.waiting.set(c, { t: clock, inE, outE });
          // a car that must stop rolls the last bit at walking pace and stops dead (not the IDM's slow creep to the line)
          if (dStop < 1.2 && c.v < 1.0 && !j.stopped.has(c)) { c.v = 0; j.stopped.set(c, clock); }
          else if (dStop < 2.5 && c.v < 0.25 && !j.stopped.has(c)) j.stopped.set(c, clock);
          const ok = dStop < 60 && !still && mayEnter(c, j, inE, outE, dStop);
          if (ok && dStop < c.v * c.v / (2 * c.p.b) + 8) {
            c.grant = n; j.res.set(c, [inE, outE]); j.waiting.delete(c); j.stopped.delete(c); j.lastIn.set(inE, clock);
          } else if (!ok) ob(dStop + c.p.s0 - 0.2);
        } else if (head) ob(dStop + c.p.s0 - 0.2);
        // turning slows a car near the node
        const turn = j.table.turn(inE, outE);
        if (turn === 1 || turn === 2) vmax = Math.min(vmax, (turn === 1 ? 4.5 : 5.5) + 0.3 * Math.max(0, d - j.radius));
      } else if (nj) { const turn = nj.j.table.turn(nj.inE, nj.outE); if (turn === 1 || turn === 2) vmax = Math.min(vmax, (turn === 1 ? 4.5 : 5.5) + 0.3 * Math.max(0, nj.d - nj.j.radius)); }
      for (const b of c.boxes) if (b.turn) vmax = Math.min(vmax, (b.turn === 1 ? 4.5 : 5.5) + 0.3 * b.d);
      // transit stops and crossings along the path
      if (c.stops && c.si < c.stops.length) {
        const st = c.stops[c.si];
        if (st.e === e && (st.from === undefined || st.from === c.from) && c.s > st.s + 2) c.si++;
        else if (c.dwellUntil > 0) { ob(c.p.s0); if (clock >= c.dwellUntil) { c.dwellUntil = 0; c.si++; } }
        else walk(c, (e2, f2, off) => {
          if (e2 !== st.e || (st.from !== undefined && st.from !== f2)) return false;
          const d = off + st.s;
          if (Math.abs(d) < 1.2 && c.v < 0.4) { c.dwellUntil = clock + (typeof st.dwell === 'function' ? st.dwell(c, st) : st.dwell ?? 20); ob(c.p.s0); (o.onStop ?? c.onStop)?.(c, st); }
          else if (d > -1.2) ob(d + c.p.s0);
          return true;
        });
      }
      if (crossings.length) walk(c, (e2, f2, off) => { const xs = crossingsOn.get(e2); if (xs) for (const x of xs) { const d = off + crossAt(x, f2); if (d > -0.5 && d < 60 && (x.peds.length || (off <= 0 && crossingBlocks(x)))) ob(d - 2); } return off > 60; });
      // pulled over for an emergency vehicle
      if (c.yieldUntil > clock && c.priority < 2) { vmax = Math.min(vmax, 1.5); c.pull = Math.min(1.4, c.pull + cdt * 0.8); } else if (c.pull) c.pull = Math.max(0, c.pull - cdt * 0.6);
      const pp = c.p; pp.v0 = Math.max(0.1, vmax);
      moves.push([c, Math.max(0, c.v + idmAccel(c.v, gap, dv, pp) * cdt), cdt]);
    }
    const arrived = []; lastMoves = moves.length;
    for (const [c, v1, cdt] of moves) {
      let ds = (c.v + v1) / 2 * cdt; c.v = v1;
      let L = lenOf(c.e);
      // the end of a route on this edge
      if (c.route && c.ahead[0]?.[0] === -1) { const end = c.endS ?? L; if (c.s + ds >= end - 0.3 || (c.s >= end - 1.5 && c.v < 0.2)) { arrived.push(c); continue; } }
      for (const b of c.boxes) b.d += ds;
      while (c.s + ds > L) {
        const n = to(c), nx = c.ahead[0];
        if (!nx || nx[0] < 0) { c.s = L; c.v = 0; ds = 0; break; }
        const j = junction(n);
        if (j && c.grant !== n) { c.s = Math.min(L - 0.01, c.s + ds); c.v = 0; ds = 0; break; }
        ds -= L - c.s;
        const old = laneOf(c.e, c.from); old.splice(old.indexOf(c), 1);
        c.hist.push([c.e, c.from]); if (c.hist.length > 4) c.hist.shift();
        if (j) { c.boxes.push({ n, d: ds, turn: j.table.turn(c.e, nx[0]) }); c.passed = n; c.grant = -1; }
        c.ahead.shift(); c.from = n; c.e = nx[0]; c.s = 0; if (c.e < counts.length) counts[c.e]++;
        laneOf(c.e, c.from).unshift(c);
        plan(c); L = lenOf(c.e);
      }
      c.s += ds;
      if (c.next !== (c.ahead[0]?.[0] ?? -1)) c.next = c.ahead[0]?.[0] ?? -1;
      // reservations released when the rear has left the box
      if (c.boxes.length) c.boxes = c.boxes.filter(b => { const j = J.get(b.n); if (!j || b.d - c.len > j.radius + 1.5) { release(c, b.n); return false; } return true; });   // (a margin: round a corner the rear is nearer the node than the path says)
    }
    for (const c of arrived) { remove(c); (o.onArrive ?? c.onArrive)?.(c); }
    for (const l of lanes.values()) l.sort((a, b) => a.s - b.s);
    if (moves.length === cars.length + arrived.length) for (const c of cars) place(c);
    else for (const [c] of moves) if (!c.removed) place(c);
  }
  // random cars, as before
  const edges0 = net.edges().filter(usable), totalLen = edges0.reduce((a, e) => a + lenOf(e) * weight(net.attr[e]), 0);
  for (let i = 0; i < (o.cars ?? 0) && edges0.length; i++) {
    let t = r() * totalLen, e = edges0[0];
    for (const f of edges0) { t -= lenOf(f) * weight(net.attr[f]); if (t <= 0) { e = f; break; } }
    const from = net.attr[e].oneway ? net.a[e] : r() < 0.5 ? net.a[e] : net.b[e], L = lenOf(e);
    // (clear of the junctions' boxes at both ends: a car placed in one would hold no reservation there)
    const jA = junction(from), jB = junction(net.other(e, from)), lo = base.length + (jA ? jA.radius + 1.5 : 0), hi = L - (jB ? jB.radius + 1 : 0);
    if (hi <= lo + 0.5) continue;
    const s = lo + r() * (hi - lo);
    add({ e, from, s, v: limit(net.attr[e]) * 0.5 });
  }
  for (const c of cars) place(c);
  return {
    cars, step, add, remove, setControl, signalOf, pointAt, crossings, params: base,
    // cars stepped by the last call (all of them without a level of detail)
    get stepped() { return lastMoves; },
    get counts() { return counts; },
    junction: n => junction(n),
    now: () => clock,
    // grow the counts when the network grew (a roundabout made after the traffic)
    resize() { if (counts.length < net.a.length) { const c2 = new Float32Array(net.a.length); c2.set(counts); counts = c2; } J.clear(); },
  };
}
