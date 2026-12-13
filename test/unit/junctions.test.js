// Junctions: which movements conflict, signal timing (Webster), saturation flow and capacity at a signal, no
// conflicting movements in a junction's box under every control, stop-sign gap acceptance against Siegloch's capacity
// formula, green waves, roundabouts, emergency vehicles, pedestrian crossings and transit stops.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Network } from '../../src/city/network.js';
import { createTraffic, idmAccel, IDM, IDM_URBAN } from '../../src/city/traffic.js';
import { junctionTable, websterTiming, signalPlan, signalState, greenWaveOffsets, controlByVolume, makeRoundabout, arms, turnOf } from '../../src/city/junctions.js';
import { rng } from '../../src/rand.js';

// a crossroads at the origin with arms of length L to the east, south, west and north (x east, z south)
function crossroads(L = 300, attr = { kind: 2, width: 12 }, arms4 = ['E', 'S', 'W', 'N']) {
  const net = new Network({ snap: 0.5 }), D = { E: [L, 0], S: [0, L], W: [-L, 0], N: [0, -L] };
  for (const k of arms4) net.addSegment(0, 0, D[k][0], D[k][1], attr);
  const c = net.nearestNode(0, 0, 1), arm = {};
  for (const k of arms4) arm[k] = net.adj[c].find(e => { const o = net.other(e, c); return Math.hypot(net.x[o] - D[k][0], net.z[o] - D[k][1]) < 1; });
  const far = k => net.other(arm[k], c);
  return { net, c, arm, far };
}
const OPP = { E: 'W', W: 'E', N: 'S', S: 'N' };

test('junction table: which movements conflict at a crossroads (traffic on the right)', () => {
  const { net, c, arm } = crossroads();
  const t = junctionTable(net, c, { radius: 8 });
  const m = (a, b) => [arm[a], arm[b]], cf = (p, q) => t.conflicts(...p, ...q);
  // coming from the west (heading east), straight on to the east arm; from the east straight on to the west
  assert.equal(cf(m('W', 'E'), m('E', 'W')), false, 'opposing straight movements pass each other');
  assert.equal(cf(m('W', 'E'), m('S', 'N')), true, 'crossing straight movements conflict');
  // heading east from the west arm, a right turn goes south; a left turn goes north
  assert.equal(t.turn(arm.W, arm.S), 1, 'right turn'); assert.equal(t.turn(arm.W, arm.N), 2, 'left turn'); assert.equal(t.turn(arm.W, arm.E), 0, 'straight');
  assert.equal(cf(m('W', 'N'), m('E', 'W')), true, 'a left turn crosses the opposing straight movement');
  assert.equal(cf(m('W', 'S'), m('E', 'W')), false, 'a right turn stays clear of the opposing straight movement');
  assert.equal(cf(m('W', 'S'), m('E', 'S')), true, 'a right turn and the opposing left turn merge into the same arm');
  assert.equal(cf(m('W', 'S'), m('N', 'S')), true, 'merging with straight traffic into the same arm');
  assert.equal(cf(m('W', 'S'), m('S', 'E')), false, 'right turns from neighbouring arms do not meet');
  assert.equal(cf(m('W', 'E'), m('W', 'N')), false, 'movements from the same arm queue, they do not conflict');
  // symmetric
  for (const a of ['E', 'S', 'W', 'N']) for (const b of ['E', 'S', 'W', 'N']) for (const p of ['E', 'S', 'W', 'N']) for (const q of ['E', 'S', 'W', 'N'])
    assert.equal(cf(m(a, b), m(p, q)), cf(m(p, q), m(a, b)));
  assert.equal(turnOf([1, 0], [1, 0]), 3, 'back the way it came');
});

test('Webster: the textbook cycle C0 = (1.5 L + 5) / (1 - Y) and greens in proportion to the flow ratios', () => {
  const t = websterTiming([0.3, 0.25], { lost: 4, minGreen: 1 });
  assert.ok(Math.abs(t.cycle - 17 / 0.45) < 1e-9, `cycle ${t.cycle}`);
  assert.ok(Math.abs(t.greens[0] - (t.cycle - 8) * 0.3 / 0.55) < 1e-9 && Math.abs(t.greens[1] - (t.cycle - 8) * 0.25 / 0.55) < 1e-9);
  // over capacity: the longest cycle
  assert.equal(websterTiming([0.6, 0.5], { maxCycle: 120 }).cycle, 120);
  // a plan: opposite arms together, the arterial first, phases in order green, amber, all-red
  const { net, c, arm } = crossroads();
  const p = signalPlan(net, c, { first: arm.E });
  assert.equal(p.phases.length, 2); assert.deepEqual(new Set(p.phases[0].edges), new Set([arm.E, arm.W]));
  assert.equal(signalState(p, arm.E, 0.5)[0], 'green'); assert.equal(signalState(p, arm.N, 0.5)[0], 'red');
  const g = p.phases[0].green;
  assert.equal(signalState(p, arm.E, g + 1)[0], 'amber'); assert.equal(signalState(p, arm.E, g + p.phases[0].amber + 0.5)[0], 'red');
  assert.equal(signalState(p, arm.N, g + p.phases[0].amber + p.phases[0].allRed + 0.5)[0], 'green');
  // a green wave's offsets: travel time mod cycle
  assert.deepEqual(greenWaveOffsets([0, 300, 720], { speed: 12, cycle: 60 }), [0, 25, 0]);
});

// feed a junction: cars arrive at random on the given arms and go to random other arms
function feed(tr, net, c, arm, far, rate, r, keys, { turnTo = null, len = IDM.length } = {}) {
  const pending = Object.fromEntries(keys.map(k => [k, 0]));
  const f = dt => {
    for (const k of keys) {
      if (r() < rate[k] * dt) { pending[k]++; f.offered++; }
      if (!pending[k]) continue;
      const outs = Object.keys(arm).filter(o => o !== k), to = turnTo ? turnTo(k, r) : outs[Math.floor(r() * outs.length)];
      const car = tr.add({ e: arm[k], from: far(k), s: len + 0.5, v: 10, len, route: [arm[k], arm[to]], endS: net.length(arm[to]) - 5 });
      if (car) pending[k]--;
    }
  };
  f.offered = 0;
  return f;
}
// cars in the box of node c and their movements
function inBox(tr, net, c, rad) {
  const out = [];
  for (const q of tr.cars) {
    const L = net.length(q.e);
    if (net.other(q.e, q.from) === c && q.s > L - rad && q.next >= 0) out.push([q, q.e, q.next]);
    else if (q.from === c && q.s - q.len < rad && q.hist.length) out.push([q, q.hist[q.hist.length - 1][0], q.e]);
  }
  return out;
}

test('no two conflicting movements are ever in a junction at once, under every control, and traffic keeps moving', () => {
  for (const control of ['none', 'giveway', 'stop', 'allstop', 'signal']) {
    const { net, c, arm, far } = crossroads(250);
    const spec = control === 'signal' ? { control, ...signalPlan(net, c, { first: arm.E }) } : { control, major: [arm.E, arm.W] };
    const tr = createTraffic(net, { seed: 5, idm: IDM_URBAN, control: n => (n === c ? spec : null) });
    const j = tr.junction(c), t = junctionTable(net, c, { radius: j.radius });
    // demand each control can carry (an all-way stop takes about one car in four seconds; a give-way's minor arms only
    // the gaps the major road leaves)
    const r = rng(9), rate = { none: { E: 0.08, W: 0.08, N: 0.05, S: 0.05 }, giveway: { E: 0.1, W: 0.1, N: 0.03, S: 0.03 }, stop: { E: 0.1, W: 0.1, N: 0.03, S: 0.03 }, allstop: { E: 0.05, W: 0.05, N: 0.05, S: 0.05 }, signal: { E: 0.09, W: 0.09, N: 0.05, S: 0.05 } }[control];
    const tick = feed(tr, net, c, arm, far, rate, r, ['E', 'S', 'W', 'N']);
    let bad = 0, through = 0, redRuns = 0;
    const seen = new Set();
    for (let s = 0; s < 6000; s++) {
      tick(0.1); tr.step(0.1);
      const box = inBox(tr, net, c, j.radius);
      for (let a = 0; a < box.length; a++) for (let b = a + 1; b < box.length; b++) if (t.conflicts(box[a][1], box[a][2], box[b][1], box[b][2])) bad++;
      for (const [q, e] of box) { if (!seen.has(q.id)) { seen.add(q.id); through++; if (control === 'signal' && e !== q.e) { const st = tr.signalOf(c, e); if (st[0] === 'red' && st[1] < spec.cycle - 3) redRuns++; } } }
    }
    assert.equal(bad, 0, `${control}: conflicting movements together in the box`);
    assert.equal(redRuns, 0, `${control}: entered on red`);
    assert.ok(through > 0.85 * tick.offered && through > 100, `${control}: ${through} of ${tick.offered} cars through in 10 min`);
  }
});

// the headway a standing queue leaves at on an open road (the IDM's own discharge), for comparison
function queueDischarge(p) {
  const n = 30, x = [], v = []; for (let i = 0; i < n; i++) { x.push(-i * (p.length + p.s0)); v.push(0); }
  const cross = []; for (let t = 0, dt = 0.02; t < 120; t += dt) {
    const acc = x.map((xi, i) => (i === 0 ? idmAccel(v[i], 1e9, 0, p) : idmAccel(v[i], x[i - 1] - p.length - xi, v[i] - v[i - 1], p)));
    for (let i = 0; i < n; i++) { const v1 = Math.max(0, v[i] + acc[i] * dt), x0 = x[i]; x[i] += (v[i] + v1) / 2 * dt; v[i] = v1; if (x0 < 7 && x[i] >= 7) cross.push(t); }
  }
  return (cross[20] - cross[4]) / 16;
}

test('saturation flow at a signal: a standing queue leaves at about 1,850 vehicles an hour of green (the IDM\'s own discharge), and capacity is s g / C', () => {
  const { net, c, arm, far } = crossroads(600);
  const plan = signalPlan(net, c, { first: arm.W, offset: 0 });
  const tr = createTraffic(net, { seed: 2, idm: IDM_URBAN, control: n => (n === c ? { control: 'signal', ...plan } : null) });
  const j = tr.junction(c), line = net.length(arm.W) - j.radius - 0.5;
  // a queue of 70 cars standing on the west arm, all going straight on to the east; the arm's green starts at t = 0
  for (let k = 0; k < 70; k++) assert.ok(tr.add({ e: arm.W, from: far('W'), s: line - 0.3 - k * (IDM.length + IDM.s0 + 0.1), v: 0, route: [arm.W, arm.E], endS: net.length(arm.E) - 5 }));
  let t = 0; const cross = [], prev = new Map();
  while (t < plan.cycle * 5) { tr.step(0.05); t += 0.05; for (const q of tr.cars) { const s0 = prev.get(q.id); if (q.e === arm.W && s0 !== undefined && s0 <= line && q.s > line) cross.push(t); prev.set(q.id, q.e === arm.W ? q.s : Infinity); } }
  const G = plan.phases[0].green + plan.phases[0].amber, g0 = cross.filter(x => x < G);
  assert.ok(g0.length >= 6, `${g0.length} crossed in the first green`);
  const h = (g0[g0.length - 1] - g0[3]) / (g0.length - 4), s = 3600 / h, hIDM = queueDischarge(IDM_URBAN);
  assert.ok(s > 1600 && s < 2100, `saturation flow ${s.toFixed(0)} veh/h (headway ${h.toFixed(2)} s)`);
  assert.ok(Math.abs(h - hIDM) / hIDM < 0.12, `the junction adds no delay of its own: ${h.toFixed(2)} s vs ${hIDM.toFixed(2)} s on an open road`);
  // capacity: in every cycle the queue sends s x (effective green) cars, the effective green being the green and amber
  // less the start-up lost time (the first cars' extra headway)
  const lost = g0[3] - 4 * h, want = (G - lost) / h;
  for (let k = 1; k < 4; k++) { const n = cross.filter(x => x >= k * plan.cycle && x < (k + 1) * plan.cycle).length; assert.ok(Math.abs(n - want) <= Math.max(1.5, want * 0.15), `cycle ${k}: ${n} cars vs s g / C = ${want.toFixed(1)}`); }
});

test('stop sign: minor cars all stop, take only gaps of the critical gap, and their capacity follows Siegloch, c = (1 / tf) exp(-q (tc - tf / 2))', () => {
  const capacity = (q, seed) => {
    const { net, c, arm, far } = crossroads(500);
    const tr = createTraffic(net, { seed, idm: IDM_URBAN, control: n => (n === c ? { control: 'stop', major: [arm.E, arm.W] } : null), criticalGap: 6.5, followUp: 3 });
    const j = tr.junction(c), r = rng(seed + 11), line = net.length(arm.S) - j.radius - 0.5;
    const pend = { E: 0, W: 0 }; let served = 0, notStopped = 0, minLag = Infinity;
    const minorIn = new Map(), seenMinor = new Set(), granted = new Set();
    let t = 0;
    for (let s = 0; s < 36000; s++) {
      const dt = 0.1; t += dt;
      for (const k of ['E', 'W']) { if (r() < q / 2 * dt) pend[k]++; if (pend[k] && tr.add({ e: arm[k], from: far(k), s: 5, v: 13, route: [arm[k], arm[OPP[k]]], endS: net.length(arm[OPP[k]]) - 5, tag: 'major' })) pend[k]--; }
      // the minor arm always has a queue
      // the minor arm always has a standing queue: a car joins behind the last one
      const ml = tr.cars.filter(x => x.e === arm.S && x.tag === 'minor');
      if (ml.length < 6) { const tail = Math.min(line, ...ml.map(x => x.s - x.len)); tr.add({ e: arm.S, from: far('S'), s: tail - IDM.s0 - 0.5, v: 0, route: [arm.S, arm.N], endS: net.length(arm.N) - 5, tag: 'minor' }); }
      tr.step(dt);
      for (const x of tr.cars) {
        if (x.tag !== 'minor') continue;
        if (x.e === arm.S && x.s > line - 3 && x.s <= line + 0.2) minorIn.set(x.id, Math.min(minorIn.get(x.id) ?? Infinity, x.v));
        // the lag it took when it was let go: the nearest major car's time to the box
        if (x.e === arm.S && x.grant === c && !granted.has(x.id)) {
          granted.add(x.id);
          for (const k of ['E', 'W']) for (const y of tr.cars) if (y.e === arm[k] && y.from === far(k) && y.tag === 'major') { const d = net.length(arm[k]) - j.radius - y.s; if (d > 0) minLag = Math.min(minLag, d / Math.max(0.1, y.v)); }
        }
        if (x.e === arm.S && x.s > line + 0.2 && !seenMinor.has(x.id)) {
          seenMinor.add(x.id); if (t > 60) served++;
          if ((minorIn.get(x.id) ?? Infinity) > 0.3) notStopped++;
        }
      }
    }
    return { cap: served / (t - 60), notStopped, minLag };
  };
  const z = capacity(0, 3), tf = 1 / z.cap;
  assert.equal(z.notStopped, 0, 'every minor car stopped at the line');
  assert.ok(tf > 3 && tf < 7, `follow-up time ${tf.toFixed(2)} s with no major traffic`);
  // the gap is counted to the box, so between two major cars a minor car needs the critical gap plus the time the first
  // takes to cross the box (two radii and its length at the limit)
  const tbox = (2 * 7 + IDM.length) / IDM_URBAN.v0;
  for (const qh of [300, 600]) {
    const q = qh / 3600, m = capacity(q, 3 + qh), want = (1 / tf) * Math.exp(-q * (6.5 + tbox - tf / 2));
    assert.equal(m.notStopped, 0);
    assert.ok(m.minLag > 6.5 - 0.2, `a minor car went with a major car ${m.minLag.toFixed(2)} s away`);
    assert.ok(Math.abs(m.cap - want) / want < 0.2, `q ${qh}/h: capacity ${(m.cap * 3600).toFixed(0)}/h vs Siegloch ${(want * 3600).toFixed(0)}/h`);
  }
});

test('a green wave: offsets by travel time let a platoon through every signal; random offsets stop it', () => {
  const run = offsets => {
    const net = new Network({ snap: 0.5 }), n = 6, D = 400;
    for (let k = 0; k <= n; k++) net.addSegment(k * D, 0, (k + 1) * D, 0, { kind: 2, width: 12 });
    const nodes = [];
    for (let k = 1; k <= n; k++) { net.addSegment(k * D, -150, k * D, 0, { kind: 1, width: 9 }); net.addSegment(k * D, 0, k * D, 150, { kind: 1, width: 9 }); nodes.push(net.nearestNode(k * D, 0, 1)); }
    const along = [], specs = new Map();
    for (let k = 0; k <= n; k++) along.push(net.edgeBetween(net.nearestNode(k * D, 0, 1), net.nearestNode((k + 1) * D, 0, 1)));
    nodes.forEach((nd, k) => specs.set(nd, { control: 'signal', ...signalPlan(net, nd, { first: along[k], offset: -offsets[k] }) }));
    // equal splits on a 60 s cycle
    nodes.forEach((nd, k) => { const s = specs.get(nd); s.phases.forEach(p => { p.green = 25; p.amber = 3; p.allRed = 2; }); s.cycle = 60; s.offset = ((-offsets[k] % 60) + 60) % 60; });
    const tr = createTraffic(net, { seed: 1, control: nd => specs.get(nd) ?? null, limit: a => (a.kind === 2 ? 12 : 9) });
    let stops = 0, cars = 0; const stopped = new Set();
    for (let s = 0, t = 0; s < 6000; s++, t += 0.1) {
      // a car every 4 s during the first 20 s of each cycle at the start of the arterial
      if (Math.abs((t % 60) - 0) < 0.05 || (t % 60 > 0 && t % 60 < 20 && Math.abs(t % 4) < 0.05)) { if (tr.add({ e: along[0], from: net.nearestNode(0, 0, 1), s: 5, v: 12, route: along, endS: D - 5 })) cars++; }
      tr.step(0.1);
      for (const q of tr.cars) if (q.v < 1 && q.e !== along[0] && q.e !== along[n]) stopped.add(q.id);
    }
    stops = stopped.size;
    return stops / cars;
  };
  const travel = greenWaveOffsets([1, 2, 3, 4, 5, 6].map(k => k * 400), { speed: 12, cycle: 60 });
  const r = rng(4), random = [0, 0, 0, 0, 0, 0].map(() => r() * 60);
  const good = run(travel), bad = run(random);
  assert.ok(good < 0.15, `coordinated: ${good.toFixed(2)} of cars stopped`);
  assert.ok(bad > 0.6, `random offsets: ${bad.toFixed(2)} of cars stopped`);
});

test('a roundabout: a one-way ring round the island (on the drivers\' left), entries give way, nobody collides', () => {
  const { net, c, arm, far } = crossroads(250, { kind: 1, width: 10 });
  const farOf = Object.fromEntries(Object.keys(arm).map(k => [k, far(k)]));
  const ra = makeRoundabout(net, c, { radius: 14 });
  assert.ok(ra && ra.ringEdges.length >= 4);
  for (const e of ra.ringEdges) {
    const a = net.a[e], b = net.b[e], m = [(net.x[a] + net.x[b]) / 2 - ra.centre[0], (net.z[a] + net.z[b]) / 2 - ra.centre[1]], d = [net.x[b] - net.x[a], net.z[b] - net.z[a]];
    // left of the direction of travel is (dz, -dx): the centre (-m) lies there
    assert.ok(-m[0] * d[1] + m[1] * d[0] > 0, 'the island is on the left');
    assert.equal(net.attr[e].oneway, 1);
  }
  const armE = Object.fromEntries(ra.arms.map(a => { const k = Object.keys(farOf).find(kk => net.a[a.edge] === farOf[kk] || net.b[a.edge] === farOf[kk]); return [k, a.edge]; }));
  const tr = createTraffic(net, { seed: 3, control: n => ra.controls.get(n) ?? null });
  const r = rng(7); let done = 0, minGap = Infinity, wrongWay = 0;
  const pend = { E: 0, S: 0, W: 0, N: 0 };
  // routes: in by one arm, round the ring, out by another (the quickest way round, which is the only way)
  const route = (k, o) => {
    const ringStart = ra.arms.find(a => a.edge === armE[k]).node, target = ra.arms.find(a => a.edge === armE[o]).node, out = [armE[k]];
    let n = ringStart; for (let g = 0; g < 20 && n !== target; g++) { const e = net.adj[n].find(f => net.attr[f].oneway && net.a[f] === n); out.push(e); n = net.b[e]; }
    out.push(armE[o]); return out;
  };
  for (let s = 0; s < 6000; s++) {
    for (const k of Object.keys(pend)) {
      if (r() < 0.1 * 0.1) pend[k]++;
      if (!pend[k]) continue;
      const outs = Object.keys(pend).filter(o => o !== k), o = outs[Math.floor(r() * 3)];
      if (tr.add({ e: armE[k], from: farOf[k], s: 5, v: 9, route: route(k, o), endS: net.length(armE[o]) - 5, onArrive: () => done++ })) pend[k]--;
    }
    tr.step(0.1);
    for (const e of ra.ringEdges) { const l = tr.cars.filter(q => q.e === e).sort((p, q) => p.s - q.s); for (let i = 1; i < l.length; i++) minGap = Math.min(minGap, l[i].s - l[i].len - l[i - 1].s); for (const q of l) if (q.from !== net.a[e]) wrongWay++; }
  }
  assert.equal(wrongWay, 0);
  assert.ok(minGap > 0, `closest on the ring ${minGap}`);
  assert.ok(done > 150, `${done} cars through`);
});

test('a car let through on the last of the green but held up behind a slow car gives its grant back in the amber and stops: it does not go in on red', () => {
  const { net, c, arm, far } = crossroads(400);
  const plan0 = signalPlan(net, c, { first: arm.W }), g = plan0.phases[0].green;
  // the west arm's green ends 1 s in
  const plan = { ...plan0, offset: g - 1 };
  const tr = createTraffic(net, { seed: 3, idm: IDM_URBAN, control: n => (n === c ? { control: 'signal', ...plan } : null) });
  const j = tr.junction(c), line = net.length(arm.W) - j.radius - 0.5;
  // a car turning right just before the line (slow round the corner), one at 13 m/s behind it, near enough to be let through
  const slow = tr.add({ e: arm.W, from: far('W'), s: line - 6, v: 4.5, route: [arm.W, arm.S], endS: 200 });
  const fast = tr.add({ e: arm.W, from: far('W'), s: line - 38, v: 13, route: [arm.W, arm.E], endS: 300 });
  assert.ok(slow && fast);
  let granted = false, redIn = 0, stopped = false;
  for (let s = 0; s < 900; s++) {
    const before = fast.e === arm.W ? fast.s : Infinity;
    tr.step(0.1);
    if (fast.grant === c && tr.signalOf(c, arm.W)[0] === 'green') granted = true;
    if (before <= line && (fast.e !== arm.W || fast.s > line) && tr.signalOf(c, arm.W)[0] === 'red') redIn++;
    if (fast.e === arm.W && fast.v < 0.1 && fast.s < line + 0.5) stopped = true;
  }
  assert.ok(granted, 'the fast car was let through while the light was green');
  assert.ok(stopped, 'it stopped at the line');
  assert.equal(redIn, 0, 'it did not cross the line on red');
  assert.ok(fast.e !== arm.W || !tr.cars.includes(fast), 'it went through on the next green');
});

test('an emergency vehicle: the signal turns green for it and the queue lets it through', () => {
  const { net, c, arm, far } = crossroads(400);
  const plan = signalPlan(net, c, { first: arm.N });
  const tr = createTraffic(net, { seed: 2, control: n => (n === c ? { control: 'signal', ...plan } : null) });
  // a queue on the west arm (red at t = 0: the north-south phase runs first)
  const line = net.length(arm.W) - tr.junction(c).radius - 0.5;
  for (let k = 0; k < 6; k++) tr.add({ e: arm.W, from: far('W'), s: line - 1 - k * 7, v: 0, route: [arm.W, arm.E], endS: 380 });
  let arrived = -1, t = 0;
  tr.step(0.1);
  const engine = tr.add({ e: arm.W, from: far('W'), s: 120, v: 12, len: 8, priority: 2, kind: 'engine', route: [arm.W, arm.E], endS: 200, onArrive: () => { arrived = t; } });
  assert.ok(engine);
  let sawGreen = false;
  for (let s = 0; s < 600 && arrived < 0; s++) { tr.step(0.1); t += 0.1; if (tr.signalOf(c, arm.W)[0] === 'green' && t < 20) sawGreen = true; }
  assert.ok(sawGreen, 'pre-empted to green');
  // 280 m to the junction and 200 m beyond at up to 14 m/s: about 35 s even with the queue
  assert.ok(arrived > 0 && arrived < 60, `the engine took ${arrived.toFixed(1)} s`);
});

test('pedestrian crossings: no car passes a crossing while someone is on it', () => {
  const net = new Network({ snap: 0.5 }); net.addSegment(0, 0, 400, 0, { kind: 1, width: 10 }); net.addSegment(400, 0, 800, 0, { kind: 1, width: 10 });
  const e = net.edges()[0], n0 = net.a[e];
  const tr = createTraffic(net, { cars: 14, seed: 4, crossings: [{ edge: e, node: n0, s: 200, kind: 'zebra', rate: 0.08 }] });
  const x = tr.crossings[0]; let viol = 0, crossed = 0, peds = 0; const prev = new Map();
  for (let s = 0; s < 6000; s++) {
    const busy = x.peds.length > 0; tr.step(0.1); peds = Math.max(peds, x.peds.length);
    for (const q of tr.cars) { if (q.e === e) { const at = q.from === n0 ? 200 : net.length(e) - 200, p = prev.get(q.id); if (p !== undefined && p < at && q.s >= at) { crossed++; if (busy && x.peds.length) viol++; } prev.set(q.id, q.s); } else prev.delete(q.id); }
  }
  assert.ok(peds > 0, 'people crossed'); assert.ok(crossed > 30, `${crossed} car passages`);
  assert.equal(viol, 0);
});

test('a bus stops at its stops for its dwell, then goes on; routes end where they say', () => {
  const net = new Network({ snap: 0.5 }); for (let k = 0; k < 4; k++) net.addSegment(k * 200, 0, (k + 1) * 200, 0, { kind: 2, width: 12 });
  const route = []; let n = net.nearestNode(0, 0, 1); for (let k = 0; k < 4; k++) { const e = net.adj[n].find(f => !route.includes(f)); route.push(e); n = net.other(e, n); }
  const stopsAt = []; let arrived = false;
  const tr = createTraffic(net, { seed: 1, onStop: (car, st) => stopsAt.push([st.name, car.s, car.v]) });
  tr.add({ e: route[0], from: net.nearestNode(0, 0, 1), s: 12, v: 8, len: 11, kind: 'bus', route, endS: 150, stops: [{ e: route[1], s: 100, dwell: 15, name: 'a' }, { e: route[2], s: 60, dwell: 15, name: 'b' }], onArrive: () => { arrived = true; } });
  let t = 0; for (let s = 0; s < 1500 && !arrived; s++) { tr.step(0.1); t += 0.1; }
  assert.deepEqual(stopsAt.map(x => x[0]), ['a', 'b']);
  for (const [, s, v] of stopsAt) assert.ok(v < 0.4 && s > 0);
  assert.ok(arrived && t > 30 + 600 / 14, `arrived after ${t.toFixed(1)} s (two 15 s dwells)`);
});

test('control by volume: none when quiet or before the rules of the road, give way or stop for a minor road, signals when busy', () => {
  const { net, c, arm } = crossroads();
  const v = m => e => m[Object.keys(arm).find(k => arm[k] === e)];
  assert.equal(controlByVolume(net, c, v({ E: 20, W: 20, N: 10, S: 10 }), { kindOf: () => 1 }).control, 'none');
  assert.equal(controlByVolume(net, c, v({ E: 600, W: 600, N: 300, S: 300 }), { year: 1600 }).control, 'none');
  assert.equal(controlByVolume(net, c, v({ E: 100, W: 100, N: 30, S: 30 })).control, 'giveway');
  assert.equal(controlByVolume(net, c, v({ E: 250, W: 250, N: 40, S: 40 })).control, 'stop');
  assert.equal(controlByVolume(net, c, v({ E: 150, W: 150, N: 120, S: 120 })).control, 'allstop');
  const busy = controlByVolume(net, c, v({ E: 700, W: 700, N: 200, S: 200 }));
  assert.equal(busy.control, 'signal'); assert.deepEqual(new Set(busy.major), new Set([arm.E, arm.W]));
  assert.equal(controlByVolume(net, c, v({ E: 700, W: 700, N: 200, S: 200 }), { year: 1900 }).control, 'stop', 'no signals before 1920');
  assert.equal(controlByVolume(net, c, v({ E: 700, W: 700, N: 200, S: 200 }), { year: 2000, pick: 0.1 }).control, 'roundabout');
  assert.equal(arms(net, c).length, 4);
});

test('streets made of many short edges: cars see the junction and the car ahead along their path, stop at the line, never collide', () => {
  // a crossroads whose arms bend gently and are cut every 6 m (as traced streets are)
  const net = new Network({ snap: 0.5 }), L = 240, arms4 = { E: 0, S: Math.PI / 2, W: Math.PI, N: -Math.PI / 2 };
  for (const [k, a0] of Object.entries(arms4)) { let p = [0, 0]; for (let s = 6; s <= L; s += 6) { const a = a0 + 0.12 * Math.sin(s / 60), q = [p[0] + Math.cos(a) * 6, p[1] + Math.sin(a) * 6]; net.addSegment(p[0], p[1], q[0], q[1], { kind: 2, width: 12 }); p = q; } arms4[k] = p; }
  const c = net.nearestNode(0, 0, 1), armE = {}, far = {};
  for (const k of Object.keys(arms4)) { far[k] = net.nearestNode(arms4[k][0], arms4[k][1], 1); armE[k] = net.adj[c].find(e => { let n = c, f = e; for (let g = 0; g < 200; g++) { const m = net.other(f, n); if (m === far[k]) return true; const nx = net.adj[m].find(h => h !== f); if (nx === undefined) return false; n = m; f = nx; } return false; }); }
  const route = (k, o) => { const out = []; let n = far[k], f = net.adj[n][0]; for (let g = 0; g < 400; g++) { out.push(f); const m = net.other(f, n); if (m === c) break; f = net.adj[m].find(h => h !== f); n = m; } out.push(armE[o]); n = net.other(armE[o], c); f = armE[o]; while (n !== far[o]) { const nx = net.adj[n].find(h => h !== f); out.push(nx); f = nx; n = net.other(nx, n); } return out; };
  const spec = { control: 'signal', ...signalPlan(net, c, { first: armE.E }) };
  const tr = createTraffic(net, { seed: 3, idm: IDM_URBAN, control: n => (n === c ? spec : null) });
  const j = tr.junction(c), t = junctionTable(net, c, { radius: j.radius });
  assert.ok(j.radius > 5, `the box spans several short edges (${j.radius.toFixed(1)} m)`);
  const r = rng(5), pend = { E: 0, S: 0, W: 0, N: 0 }; let done = 0, bad = 0, close = 0, stoppedAt = [];
  for (let s = 0; s < 6000; s++) {
    for (const k of Object.keys(pend)) { if (r() < 0.07 * 0.1) pend[k]++; if (!pend[k]) continue; const outs = Object.keys(pend).filter(o => o !== k), o = outs[Math.floor(r() * 3)], rt = route(k, o); if (tr.add({ e: rt[0], from: far[k], s: 5, v: 10, route: rt, endS: 3, onArrive: () => done++ })) pend[k]--; }
    tr.step(0.1);
    // cars standing first in line: where they stand from the node
    for (const q of tr.cars) if (q.v < 0.05 && tr.junction(c).waiting.has(q)) { const d = Math.hypot(q.x - net.x[c], q.z - net.z[c]); stoppedAt.push(d); }
    // the movements in the box, from each car's last junction crossing or its next one
    // every car with any part within the box, and its movement through it
    const inside = [];
    for (const q of tr.cars) {
      const fr = [0, 1].map(k => tr.pointAt(q, k * q.len)); if (!fr.some(p => Math.hypot(p[0] - net.x[c], p[1] - net.z[c]) < j.radius)) continue;
      const k = q.hist.findIndex(h => net.other(h[0], h[1]) === c);
      if (k >= 0) inside.push([q.hist[k][0], q.hist[k + 1]?.[0] ?? q.e]);
      else { const m = tr.junction(c).res.get(q); if (m) inside.push(m); else inside.push(['?', q.id]); }
    }
    for (const m of inside) if (m[0] === '?') bad++;
    for (let a = 0; a < inside.length; a++) for (let b = a + 1; b < inside.length; b++) if (inside[a][0] !== '?' && inside[b][0] !== '?' && inside[a][0] !== inside[b][0] && t.conflicts(inside[a][0], inside[a][1], inside[b][0], inside[b][1])) bad++;
    for (let a = 0; a < tr.cars.length; a++) for (let b = a + 1; b < tr.cars.length; b++) { const p = tr.cars[a], q = tr.cars[b]; if (Math.hypot(p.x - net.x[c], p.z - net.z[c]) < j.radius + 2) continue; if (Math.hypot(p.x - q.x, p.z - q.z) < 2.0) { close++; } }
  }
  assert.equal(bad, 0, 'conflicting movements together'); assert.equal(close, 0, 'cars on top of each other');
  assert.ok(done > 120, `${done} cars through`);
  const med = stoppedAt.sort((a, b) => a - b)[Math.floor(stoppedAt.length / 2)];
  assert.ok(stoppedAt.length > 50 && Math.abs(med - (j.radius + 0.5 + IDM.length / 2)) < 2.5, `cars at the line stand ${med?.toFixed(1)} m from the node (line ${(j.radius + 0.5).toFixed(1)} m)`);
});

test('a car turning back at a short dead end comes through the same junction again only once it has left its box: every car in a junction box holds its reservation', () => {
  // a long street across, and two 14 m stubs off it that end (cars turn round at their ends and come straight back)
  const net = new Network({ snap: 0.5 });
  for (const [a, b] of [[[-200, 0], [0, 0]], [[0, 0], [200, 0]], [[0, 0], [0, 14]], [[0, 0], [0, -14]]]) net.addSegment(a[0], a[1], b[0], b[1], { kind: 2, width: 18 });
  const c = net.nearestNode(0, 0, 1);
  for (const control of ['stop', 'none', 'allstop']) {
    const tr = createTraffic(net, { cars: 14, seed: 11, idm: IDM_URBAN, control: n => (n === c ? { control, major: net.adj[c].filter(e => Math.abs(net.z[net.other(e, c)]) < 1) } : null) });
    const j = tr.junction(c); let without = 0, inBox = 0;
    const P0 = [0, 0], P1 = [0, 0];
    for (let s = 0; s < 6000; s++) {
      tr.step(0.05);
      for (const q of tr.cars) { tr.pointAt(q, 0, P0); tr.pointAt(q, q.len, P1); if (Math.hypot(P0[0], P0[1]) > j.radius && Math.hypot(P1[0], P1[1]) > j.radius) continue; inBox++; if (!j.res.has(q)) without++; }
    }
    assert.ok(inBox > 1000, `${control}: cars came through (${inBox} car-steps in the box)`);
    assert.equal(without, 0, `${control}: car-steps in the box without a reservation`);
  }
});
