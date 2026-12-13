// Junctions on a network: who may go when. The geometry of a junction (its arms in angular order, each movement from an
// arm in to an arm out as a path across the junction's box, which movements conflict), the controls a junction can have
// (none, give way, stop, all-way stop, signals, roundabout), signal timing by Webster's method, offsets for a green wave
// along an arterial, a control chosen from the volumes on its arms, and the roundabout as a ring of one-way edges.
// Traffic (traffic.js) obeys what this describes. Vehicles drive on the right (the lane is to the right of the
// centreline: for a direction (dx, dz) on the ground, right is (-dz, dx)).
// Browser-safe.

export const CONTROLS = ['none', 'giveway', 'stop', 'allstop', 'signal', 'roundabout'];

// the arms of node n: its edges (those `use` keeps, all by default) sorted by the angle they leave at, with their outward
// unit vector
export function arms(net, n, use = null) {
  return net.adj[n].filter(e => !use || use(e)).map(e => {
    const m = net.other(e, n), L = net.length(e) || 1, u = [(net.x[m] - net.x[n]) / L, (net.z[m] - net.z[n]) / L];
    return { e, u, angle: Math.atan2(u[1], u[0]), oneway: !!net.attr[e].oneway, into: !net.attr[e].oneway || net.b[e] === n, out: !net.attr[e].oneway || net.a[e] === n };
  }).sort((p, q) => p.angle - q.angle);
}

// how a movement turns: 0 straight on, 1 right, 2 left, 3 back (a U-turn); from the direction in (toward the node along
// the in-arm) and the direction out (along the out-arm)
export function turnOf(uIn, uOut) {
  const d1 = [-uIn[0], -uIn[1]], cross = d1[0] * uOut[1] - d1[1] * uOut[0], dot = d1[0] * uOut[0] + d1[1] * uOut[1];
  if (dot < -0.95) return 3;
  if (dot > 0.82) return 0;
  return cross > 0 ? 1 : 2;
}

const segCross = (a, b, c, d) => {
  const r = [b[0] - a[0], b[1] - a[1]], s = [d[0] - c[0], d[1] - c[1]], den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-12) return false;
  const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den, u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den;
  return t > 1e-6 && t < 1 - 1e-6 && u > 1e-6 && u < 1 - 1e-6;
};

// A junction's table: arms, and for every pair of movements whether they conflict. A movement (i -> j) runs from the
// in-lane of arm i (right of the way in) to the out-lane of arm j (right of the way out), both on a circle of the box's
// radius. Two movements conflict when they end on the same arm (they merge) or their paths cross; movements from the
// same arm never conflict (they queue in one lane). One-way arms have their lane on the centreline.
export function junctionTable(net, n, { radius = 8, lane = 1.8 } = {}) {
  const A = arms(net, n), k = A.length, idx = new Map(A.map((a, i) => [a.e, i]));
  const pin = A.map(a => { const off = a.oneway ? 0 : lane, d = [-a.u[0], -a.u[1]]; return [a.u[0] * radius + -d[1] * off, a.u[1] * radius + d[0] * off]; });
  const pout = A.map(a => { const off = a.oneway ? 0 : lane; return [a.u[0] * radius + -a.u[1] * off, a.u[1] * radius + a.u[0] * off]; });
  const conflict = new Uint8Array(k * k * k * k), turn = new Int8Array(k * k);
  for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) turn[i * k + j] = i === j ? 3 : turnOf(A[i].u, A[j].u);
  for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) for (let p = 0; p < k; p++) for (let q = 0; q < k; q++) {
    let c = 0;
    if (i !== p) c = j === q ? 1 : (i === j || p === q) ? 0 : segCross(pin[i], pout[j], pin[p], pout[q]) ? 1 : 0;
    conflict[((i * k + j) * k + p) * k + q] = c;
  }
  return {
    node: n, arms: A, idx, radius,
    conflicts(inA, outA, inB, outB) { const i = idx.get(inA), j = idx.get(outA), p = idx.get(inB), q = idx.get(outB); if (i === undefined || j === undefined || p === undefined || q === undefined) return true; return conflict[((i * k + j) * k + p) * k + q] === 1; },
    turn(inE, outE) { const i = idx.get(inE), j = idx.get(outE); return i === undefined || j === undefined ? 0 : turn[i * k + j]; },
  };
}

// Webster (1958): the cycle that least delays traffic, C0 = (1.5 L + 5) / (1 - Y), with L the lost time (s) and Y the sum
// of the phases' critical flow ratios y = q / s; the effective green shared out in proportion to y. Returns { cycle,
// greens (effective, s), Y, L }; a junction over capacity (Y >= 0.95) gets the longest cycle allowed.
export function websterTiming(y, { lost = 4, minGreen = 7, minCycle = 30, maxCycle = 120 } = {}) {
  const Y = y.reduce((a, b) => a + b, 0), L = lost * y.length;
  let C = Y >= 0.95 ? maxCycle : (1.5 * L + 5) / (1 - Y);
  C = Math.max(minCycle, Math.min(maxCycle, C));
  const g = y.map(v => Math.max(minGreen, (C - L) * (Y > 0 ? v / Y : 1 / y.length)));
  const used = g.reduce((a, b) => a + b, 0) + L;
  return { cycle: Math.max(C, used), greens: g, Y, L };
}

// A green wave: each signal's offset so a platoon leaving the first at the start of green at `speed` meets green at the
// next, offset_k = (d_k / speed) mod cycle, with d_k the distance along the arterial from the first signal.
export function greenWaveOffsets(dists, { speed = 12, cycle = 60 } = {}) {
  return dists.map(d => ((d / speed) % cycle + cycle) % cycle);
}

// A signal plan for node n: arms paired with the arm most nearly opposite (they run together), one phase per pair or
// lone arm, timed by Webster from each arm's flow (veh/s, default equal) at a saturation flow per lane `sat` (veh/s).
// The arm of `first` (an edge, the arterial) runs first in the cycle. Returns { phases: [{ edges, green, amber, allRed }],
// cycle, offset }.
export function signalPlan(net, n, { flow = null, sat = 0.5, amber = 3, allRed = 2, first = -1, offset = 0, minGreen = 8, maxCycle = 90, use = null } = {}) {
  const A = arms(net, n, use).filter(a => a.into), used = new Set(), groups = [];
  const order = A.slice().sort((p, q) => (q.e === first) - (p.e === first));
  for (const a of order) {
    if (used.has(a.e)) continue; used.add(a.e);
    let best = null, bd = -0.6;
    for (const b of A) { if (used.has(b.e)) continue; const d = a.u[0] * b.u[0] + a.u[1] * b.u[1]; if (d < bd) { bd = d; best = b; } }
    if (best) used.add(best.e);
    groups.push(best ? [a.e, best.e] : [a.e]);
  }
  const y = groups.map(g => Math.min(0.45, Math.max(0.05, Math.max(...g.map(e => (flow ? flow(e) : 0.12))) / sat)));
  const t = websterTiming(y, { lost: amber + allRed, minGreen, maxCycle });
  const phases = groups.map((edges, i) => ({ edges, green: t.greens[i], amber, allRed }));
  const cycle = phases.reduce((s, p) => s + p.green + p.amber + p.allRed, 0);
  return { phases, cycle, offset: ((offset % cycle) + cycle) % cycle };
}

// The state of an arm under a signal plan at time t: 'green' | 'amber' | 'red', and the seconds left in that state.
export function signalState(plan, edge, t) {
  const C = plan.cycle; let tc = ((t + (plan.offset ?? 0)) % C + C) % C, acc = 0;
  for (const p of plan.phases) {
    const g0 = acc, a0 = acc + p.green, r0 = a0 + p.amber, end = r0 + p.allRed; acc = end;
    if (!p.edges.includes(edge)) continue;
    if (tc >= g0 && tc < a0) return ['green', a0 - tc];
    if (tc >= a0 && tc < r0) return ['amber', r0 - tc];
  }
  // red until this arm's next green
  let next = Infinity; acc = 0;
  for (const p of plan.phases) { if (p.edges.includes(edge)) { const d = ((acc - tc) % C + C) % C; next = Math.min(next, d); } acc += p.green + p.amber + p.allRed; }
  return ['red', next];
}

// The control a junction warrants from the volumes on its arms (veh/h entering, by edge) and the year: in the spirit of
// the signal warrants (a busy major road with enough crossing traffic gets signals; balanced moderate volumes an all-way
// stop; a minor road meeting a major one gives way or stops), with no control at all before `since` (no rules of the
// road), and roundabouts for a share of the signal and all-way junctions after `roundabouts` (by `pick`, 0..1, a stable
// hash of the node). major: the edges of the priority road (the two busiest arms, if they are roughly opposite). use: which
// of the node's edges count (those standing in a year, say).
export function controlByVolume(net, n, volume, { year = 2020, since = 1700, signals = 1920, roundabouts = 1975, pick = 0.5, roundaboutShare = 0.25, kindOf = e => net.attr[e].kind ?? 1, warrants = {}, use = null } = {}) {
  const W = { quiet: 120, signal: 900, signalMinor: 150, allstop: 380, balance: 0.55, stopMajor: 300, ...warrants };
  const A = arms(net, n, use).filter(a => a.into);
  if (A.length < 3 || year < since) return { control: 'none', major: [] };
  const vol = A.map(a => volume(a.e) || 0), tot = vol.reduce((a, b) => a + b, 0);
  // the priority road: the busiest arm and the one most nearly opposite it (by class first, then volume)
  const rank = A.map((a, i) => [kindOf(a.e) * 1e6 + vol[i], i]).sort((p, q) => q[0] - p[0]);
  const m0 = rank[0][1]; let m1 = -1, bd = -0.5;
  for (let i = 0; i < A.length; i++) { if (i === m0) continue; const d = A[m0].u[0] * A[i].u[0] + A[m0].u[1] * A[i].u[1]; if (d < bd) { bd = d; m1 = i; } }
  const major = [A[m0].e, ...(m1 >= 0 ? [A[m1].e] : [])];
  const vMaj = vol[m0] + (m1 >= 0 ? vol[m1] : 0), vMin = tot - vMaj, sameClass = A.every(a => kindOf(a.e) === kindOf(A[0].e));
  let control;
  if (tot < W.quiet && sameClass) control = 'none';
  else if (year >= signals && vMaj >= W.signal * 0.6 && vMin >= W.signalMinor && tot >= W.signal) control = 'signal';
  else if (vMin / Math.max(1, vMaj) >= W.balance && tot >= W.allstop) control = 'allstop';
  else control = vMaj >= W.stopMajor ? 'stop' : 'giveway';
  if (year >= roundabouts && (control === 'signal' || control === 'allstop') && pick < roundaboutShare) control = 'roundabout';
  return { control, major, volume: tot, minor: vMin };
}

// A roundabout in place of node n: a ring of one-way edges round a central island of `radius`, driven with the island on
// the left (traffic on the right), each arm cut back (through any bends) to meet the ring; entering traffic gives way to the ring. Changes
// the network (low-level, keeping it planar). Returns { centre, radius, ring: [nodes], ringEdges: [edges], arms:
// [{ edge, node }], controls: Map(ringNode -> { control: 'giveway', major: [ring edges at it] }) }.
export function makeRoundabout(net, n, { radius = 14 } = {}) {
  const cx = net.x[n], cz = net.z[n], A = arms(net, n);
  if (A.length < 3) return null;
  // each arm followed out (through bends) to where it crosses the circle
  const cuts = [];
  for (const a of A) {
    let cur = n, e = a.e, gone = [];
    for (let g = 0; g < 50; g++) {
      const m = net.other(e, cur);
      if (Math.hypot(net.x[m] - cx, net.z[m] - cz) >= radius + 0.5) { cuts.push({ a, e, inner: cur, outer: m, gone }); break; }
      if (net.adj[m].length !== 2) return null;   // another junction inside the circle
      gone.push(m); const nx = net.adj[m][0] === e ? net.adj[m][1] : net.adj[m][0]; cur = m; e = nx;
      if (g === 49) return null;
    }
  }
  const nodes = [], out = [];
  for (const { a, e, inner, outer, gone } of cuts) {
    const attr = { ...net.attr[e] };
    // where the edge (inner -> outer) meets the circle
    const px = net.x[inner] - cx, pz = net.z[inner] - cz, dx = net.x[outer] - net.x[inner], dz = net.z[outer] - net.z[inner];
    const qa = dx * dx + dz * dz, qb = 2 * (px * dx + pz * dz), qc = px * px + pz * pz - radius * radius, t = (-qb + Math.sqrt(Math.max(0, qb * qb - 4 * qa * qc))) / (2 * qa);
    const rx = net.x[inner] + dx * t, rz = net.z[inner] + dz * t;
    // take out the arm inside the circle
    let cur = n, f = a.e; for (let g = 0; g <= gone.length; g++) { const m = net.other(f, cur), nx = g < gone.length ? (net.adj[m][0] === f ? net.adj[m][1] : net.adj[m][0]) : -1; net.removeEdge(f); cur = m; f = nx; }
    for (const m of gone) net.removeNode(m);
    const rn = net._newNode(rx, rz, { ring: n }), ne = net._newEdge(outer, rn, attr);
    nodes.push({ rn, angle: Math.atan2(rz - cz, rx - cx) }); out.push({ edge: ne, node: rn });
  }
  // the ring, from each node to the next one clockwise in angle (decreasing atan2): the centre stays on the left
  nodes.sort((p, q) => q.angle - p.angle);
  const ringEdges = [];
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i].rn, b = nodes[(i + 1) % nodes.length].rn, attr = { kind: 1, width: 7, oneway: 1, ring: n };
    // long arcs (wide gaps between arms) in two pieces so the chord stays near the circle
    const a0 = Math.atan2(net.z[a] - cz, net.x[a] - cx); let a1 = Math.atan2(net.z[b] - cz, net.x[b] - cx); while (a1 >= a0) a1 -= Math.PI * 2;
    const steps = Math.max(1, Math.ceil((a0 - a1) / (Math.PI / 3)));
    let prev = a;
    for (let s = 1; s <= steps; s++) {
      const nxt = s === steps ? b : net._newNode(cx + Math.cos(a0 + (a1 - a0) * s / steps) * radius, cz + Math.sin(a0 + (a1 - a0) * s / steps) * radius, { ring: n });
      ringEdges.push(net._newEdge(prev, nxt, attr)); prev = nxt;
    }
  }
  net.removeNode(n);
  const controls = new Map();
  for (const { node } of out) controls.set(node, { control: 'giveway', major: net.adj[node].filter(e => net.attr[e].ring === n) });
  return { centre: [cx, cz], radius, ring: nodes.map(o => o.rn), ringEdges, arms: out, controls };
}
