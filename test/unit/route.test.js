// route: a climbing route over synthetic mountain ground (test/unit/route-terrain.js), and the anchors it needs by rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { tempDir } from './helpers.js';
import { makeGround, planRoute, anchorGround, climbKeys, SURFACE } from '../../src/solvers/route.js';
import * as T from './route-terrain.js';

const plans = new Map();
const plan = name => { if (!plans.has(name)) { const F = T[name](), G = makeGround(F); plans.set(name, { F, G, plan: planRoute(G, { waypoints: F.waypoints }) }); } return plans.get(name); };
const kinds = p => p.sections.map(s => s.kind);

test('headwall: the face is climbed in pitches no longer than 55 m, belays at ledges, on sound rock', () => {
  const { G, plan: p } = plan('headwall');
  assert.ok(p.ok);
  assert.deepEqual(kinds(p), ['hike', 'pitch', 'hike', 'summit']);
  assert.ok(p.pitches.length >= 4, `${p.pitches.length} pitches up 168 m of face`);
  for (const pt of p.pitches) assert.ok(pt.length <= 55 + 1e-6, `pitch ${pt.index} is ${pt.length} m`);
  // the intermediate belays (not the foot or the top) are at the ledges between the face's steps
  const stations = p.anchors.filter(a => a.kind === 'station'), inner = stations.slice(1, -1);
  const atLedge = inner.filter(a => p.samples[a.sample].ledge > 0.3 || p.samples[a.sample].slope < 30).length;
  assert.ok(atLedge >= inner.length - 1, `${atLedge} of ${inner.length} intermediate belays at ledges`);
  // each station: two bolts (or screws where the groove holds ice) on the ground under them
  for (const st of stations) {
    assert.ok(st.parts.length >= 2, 'two points at every station');
    for (const id of st.parts) assert.ok(['bolt', 'screw', 'picket', 'deadman'].includes(p.anchors[id].kind));
  }
  assert.deepEqual(p.report.unsound, [], 'every anchor on ground that holds its kind');
  const rockPieces = p.anchors.filter(a => a.groundKind === 'rock' && a.role !== 'marker' && a.kind !== 'station');
  assert.ok(rockPieces.every(a => ['bolt', 'piton', 'sling'].includes(a.kind)), 'rock takes bolts, pitons and slings');
  assert.ok(p.anchors.filter(a => a.kind === 'sling').every(a => a.groundKind === 'rock' || a.groundKind === 'ice'), 'slings hang from a bolt or a screw');
  assert.ok(p.anchors.some(a => a.kind === 'piton'), 'pitons in the groove\'s cracks');
  assert.ok(p.anchors.some(a => a.kind === 'screw'), 'ice screws where the groove holds ice');
});

test('headwall: a piece before every hard or exposed move, the first clip soon off each belay, gaps by difficulty', () => {
  const { plan: p } = plan('headwall');
  assert.ok(p.moves.length > 0, 'the face has hard moves');
  assert.equal(p.report.unprotectedMoves, 0);
  for (const m of p.moves) {
    const near = p.anchors.filter(a => (a.role === 'protection' || a.kind === 'station') && (a.sWall ?? a.s) <= m.s + 1e-6 && (a.sWall ?? a.s) >= m.s - 3);
    assert.ok(near.length, `move at ${m.s.toFixed(1)} m has a piece within 3 m below it`);
  }
  for (const pt of p.pitches) {
    const pro = pt.protection.map(id => p.anchors[id]).sort((a, b) => a.s - b.s);
    assert.ok(pro.length, `pitch ${pt.index} has protection`);
    // (measured from the station, which on a ledge is in the wall behind the stance)
    assert.ok(pro[0].s - pt.p0 <= 4, `first piece ${(pro[0].s - pt.p0).toFixed(1)} m off the station`);
    // gaps by the rule: the steepest ground between two pieces sets how far apart they may be (8 m under 55 degrees, 6 m to
    // 70, 4 m above), plus the last metre and a half to the belay at the top
    const at = [pt.p0, ...pro.map(a => a.s), pt.s1];
    for (let k = 1; k < at.length; k++) {
      const steep = Math.max(...p.samples.filter(sm => sm.s >= at[k - 1] && sm.s <= at[k] + 2).map(sm => sm.slope));
      const allowed = (steep < 55 ? 8 : steep < 70 ? 6 : 4) + 1.6;
      assert.ok(at[k] - at[k - 1] <= allowed, `gap of ${(at[k] - at[k - 1]).toFixed(1)} m on ${steep.toFixed(0)} degree ground, pitch ${pt.index}`);
    }
  }
});

test('headwall: fixed lines anchored at both ends and every 15 to 30 m, slings at the ledges\' rock edges', () => {
  const { plan: p } = plan('headwall');
  const fixed = p.lines.filter(L => L.kind === 'fixed');
  assert.ok(fixed.length >= 1);
  const covered = fixed.reduce((a, L) => a + L.length, 0), face = p.sections.find(s => s.kind === 'pitch').length;
  assert.ok(covered >= face * 0.95, `fixed lines cover the face: ${covered.toFixed(0)} of ${face.toFixed(0)} m`);
  assert.ok(p.report.fixedSpans.min >= 15 && p.report.fixedSpans.max <= 30, JSON.stringify(p.report.fixedSpans));
  assert.equal(p.report.rockEdgesUnprotected, 0, 'no rope saws over a rock edge');
  // on the face the line runs through the quickdraws between its anchors: it stays on the route in a gale
  const draws = p.anchors.filter(a => a.role === 'protection' && a.draw === 'quickdraw' && fixed.some(L => a.s > p.anchors[L.anchors[0]].s && a.s < p.anchors[L.anchors[L.anchors.length - 1]].s));
  const through = new Set(fixed.flatMap(L => L.through));
  assert.ok(draws.length > 10 && draws.filter(a => through.has(a.id)).length >= draws.length * 0.8, `(those within a metre of an anchor need none) ${through.size} of ${draws.length} quickdraws carry the line`);
  assert.ok(p.anchors.some(a => a.kind === 'sling'), 'slings where the line runs over a ledge\'s lip');
  // ends: each line's first and last anchors are on its ends; every anchor of a line is pinned in its course
  for (const L of fixed) {
    assert.equal(L.pins[0], 0); assert.equal(L.pins[L.pins.length - 1], L.points.length - 1);
    assert.equal(L.pins.length, L.pinIds.length, 'a pin for every anchor and redirect');
    assert.ok(L.anchors.every(id => L.pinIds.includes(id)));
    // the redirects: the quickdraws on the protection between the anchors, which the line runs through
    for (const id of L.through) assert.equal(p.anchors[id].role, 'protection');
    assert.ok(L.length <= 101, `ropes of 100 m at most (${L.length})`);
  }
});

test('glacier: the line weaves round crevasses and crosses only sound snowbridges, wands either side of each', () => {
  const { G, plan: p } = plan('glacier');
  assert.ok(p.ok);
  assert.equal(p.report.onOpenCrevasse, 0, 'never over an open crevasse');
  assert.equal(p.report.onSerac, 0, 'never on a serac');
  // the two full-width bands are crossed on their sound bridges (x 12 and x -30), never on the weak one (x -50)
  const crossings = p.samples.filter(sm => sm.open).map(sm => sm.p);
  assert.ok(crossings.some(q => Math.abs(q[0] - 12) < 3 && Math.abs(q[2] - 140) < 8), 'the sound bridge at x 12');
  assert.ok(crossings.some(q => Math.abs(q[0] + 30) < 3 && Math.abs(q[2] - 180) < 8), 'the sound bridge at x -30');
  assert.ok(!crossings.some(q => Math.abs(q[0] + 50) < 4), 'not the weak bridge');
  // the short bands are walked round: the line passes their ends
  const near60 = p.samples.filter(sm => Math.abs(sm.p[2] - 60 - 6 * Math.sin(sm.p[0] / 40)) < 2);
  assert.ok(near60.every(sm => sm.p[0] > 60), 'round the first band\'s end');
  // wands: each bridge has one within 4 m before and after; never more than 30 m apart along the glacier
  const wands = p.anchors.filter(a => a.kind === 'wand').sort((a, b) => a.s - b.s);
  const runs = []; for (const sm of p.samples) if (sm.open) { const r = runs[runs.length - 1]; if (r && sm.s - r[1] < 1.5) r[1] = sm.s; else runs.push([sm.s, sm.s]); }
  for (const [a, b] of runs) {
    assert.ok(wands.some(w => w.s < a && w.s >= a - 4), `a wand before the bridge at ${a.toFixed(0)} m`);
    assert.ok(wands.some(w => w.s > b && w.s <= b + 4), `a wand after it at ${b.toFixed(0)} m`);
  }
  for (let k = 1; k < wands.length; k++) assert.ok(wands[k].s - wands[k - 1].s <= 30, `wands ${(wands[k].s - wands[k - 1].s).toFixed(1)} m apart`);
  // wands stand beside the track on the glacier, not in a crevasse
  for (const w of wands) { const [i, j] = G.cell(w.at[0], w.at[2]); assert.ok(G.crevasse[j * G.nx + i] < 0.5 || G.bridge[j * G.nx + i] > 0, 'a wand on solid snow'); }
});

test('icefall: the line threads the corridor between serac blocks, keeping off their walls', () => {
  const { plan: p } = plan('glacier');
  assert.ok(kinds(p).includes('icefall'));
  const ice = p.sections.find(s => s.kind === 'icefall'), ss = p.samples.slice(ice.from, ice.to + 1);
  assert.ok(ss.every(sm => !sm.serac), 'never on a block');
  const meanBerth = ss.reduce((a, sm) => a + sm.seracDist, 0) / ss.length;
  assert.ok(meanBerth > 2, `keeps to the middle of the gaps (mean ${meanBerth.toFixed(1)} m from the walls)`);
});

test('bergschrund: crossed on its snow plug, with a handline anchored above and below the gap', () => {
  const { G, F, plan: p } = plan('bergschrund');
  assert.ok(kinds(p).includes('bergschrund'));
  const gap = p.samples.filter(sm => sm.schrund);
  assert.ok(gap.length && gap.every(sm => Math.abs(sm.p[0] - F.plug) < 3.5), 'over the plug');
  const hl = p.lines.filter(L => L.kind === 'handline');
  assert.equal(hl.length, 1);
  const ends = hl[0].anchors.map(id => p.anchors[id]);
  assert.ok(ends[0].at[2] < F.brk - 2 && ends[ends.length - 1].at[2] > F.brk + 2, 'one anchor below the lower lip, one above the upper');
  for (const a of ends) assert.ok(['picket', 'deadman'].includes(a.kind), `${a.kind} in the snow`);
  assert.deepEqual(p.report.unsound, []);
  void G;
});

test('bergschrund: a rock lip between the handline\'s anchors takes a sling, as on the fixed lines', () => {
  const F = T.bergschrund({ rockLip: 1 }), p = planRoute(makeGround(F), { waypoints: F.waypoints });
  const hl = p.lines.filter(L => L.kind === 'handline');
  assert.equal(hl.length, 1);
  const slings = hl[0].anchors.map(id => p.anchors[id]).filter(a => a.kind === 'sling');
  assert.ok(slings.length >= 1 && slings.every(a => a.groundKind === 'rock' && a.at[2] > F.brk + 2 && a.at[2] < F.brk + 9), 'a sling on the rock lip');
  assert.equal(p.report.rockEdgesUnprotected, 0);
  assert.deepEqual(p.report.unsound, []);
});

test('corniced ridge: the line stays on the windward side below the crest, out of the cornice to its fracture line', () => {
  const { plan: p } = plan('ridge');
  assert.ok(kinds(p).includes('ridge'));
  assert.equal(p.report.inCornice, 0);
  assert.ok(p.samples.every(sm => sm.p[0] < -5), 'windward of the fracture line (x < -5) all the way');
  assert.ok(p.samples.filter(sm => sm.p[0] > -14).length > p.samples.length * 0.6, 'and near the crest (within 14 m) most of the way');
  // exposed above the windward slope: fixed lines along it, on snow anchors
  const fixed = p.lines.filter(L => L.kind === 'fixed');
  assert.ok(fixed.length >= 1);
  for (const L of fixed) for (const id of L.anchors) assert.ok(['picket', 'deadman'].includes(p.anchors[id].kind));
  assert.equal(p.anchors.filter(a => a.role !== 'marker').some(a => a.at[0] > -5), false, 'no anchor in the cornice');
});

test('the whole mountain: sections in the guidebook\'s order, graded, with every check clean', () => {
  const { plan: p } = plan('mountain');
  assert.ok(p.ok);
  const order = ['hike', 'glacier', 'icefall', 'bergschrund', 'pitch', 'ridge', 'summit'], ks = kinds(p);
  let at = -1; for (const k of order) { const i = ks.indexOf(k, at + 1); assert.ok(i > at, `${k} after the one before (${ks.join(', ')})`); at = i; }
  assert.equal(ks[0], 'hike'); assert.equal(p.sections[0].name, 'Moraine path');
  for (const s of p.sections) if (s.kind !== 'summit') assert.ok(s.grade, `${s.name} has a grade`);
  const R = p.report;
  assert.equal(R.onOpenCrevasse, 0); assert.equal(R.onSerac, 0); assert.equal(R.inCornice, 0);
  assert.equal(R.unprotectedMoves, 0); assert.deepEqual(R.unsound, []); assert.equal(R.rockEdgesUnprotected, 0);
  assert.ok(R.maxPitch <= 55);
  assert.ok(R.counts.cairn >= 3, 'cairns on the moraine path');
  assert.ok(R.counts.wand >= 15, 'wands across the glacier');
  assert.ok(p.lines.some(L => L.kind === 'handline'), 'a handline at the bergschrund');
  assert.ok(['AD', 'AD+', 'D', 'D+', 'TD'].includes(p.overall), p.overall);
});

test('anchors go only into sound ground', () => {
  const { F } = plan('glacier');
  const L = (v, n = 4) => new Float32Array(n * n).fill(v);
  const ground = (surface, depth, extra = {}) => makeGround({ nx: 4, nz: 4, dx: 1, origin: [0, 0], height: L(0), layers: { surface: L(surface), snowDepth: L(depth), ...extra } });
  assert.equal(anchorGround(ground(SURFACE.rock, 0), 1, 1), 'rock');
  assert.equal(anchorGround(ground(SURFACE.rock, 0.5), 1, 1), null, 'half a metre of snow over rock holds nothing');
  assert.equal(anchorGround(ground(SURFACE.snow, 2), 1, 1), 'soft', 'deep soft snow: a deadman');
  assert.equal(anchorGround(ground(SURFACE.firn, 4), 1, 1), 'snow', 'firn: pickets');
  assert.equal(anchorGround(ground(SURFACE.glacier, 0), 1, 1), 'ice');
  assert.equal(anchorGround(ground(SURFACE.moraine, 0), 1, 1), null, 'loose moraine');
  assert.equal(anchorGround(ground(SURFACE.glacier, 0, { serac: L(1) }), 1, 1), null, 'a serac\'s face');
  void F;
});

test('the guided climb: eye at 1.65 m over walking ground, stops with cards, in order and a few minutes long', () => {
  const { plan: p } = plan('mountain');
  p.step = 1;
  const c = climbKeys(p, { duration: 240 });
  assert.ok(Math.abs(c.duration - 240) < 1, `${c.duration} s`);
  assert.equal(c.cards.length, p.sections.length);
  for (let k = 1; k < c.keys.length; k++) assert.ok(c.keys[k][0] > c.keys[k - 1][0], 'keys strictly in time order');
  const walk = c.keys.filter(k => k[3] === 'hike' || k[3] === 'glacier');
  for (const [, e] of walk.slice(0, 20)) { const h = e[1] - p.samples.reduce((b, sm) => (Math.hypot(sm.p[0] - e[0], sm.p[2] - e[2]) < Math.hypot(b.p[0] - e[0], b.p[2] - e[2]) ? sm : b)).p[1]; assert.ok(Math.abs(h - 1.65) < 0.25, `eye ${h.toFixed(2)} m over the ground`); }
  assert.ok(c.cards.every(x => x.title && x.anchors), 'each card names its section and anchors');
});

test('the guided climb\'s moments: a snowbridge crossed slowly with a look down into the crevasse both ways', () => {
  const { G, plan: p } = plan('mountain');
  p.step = 1;
  const c = climbKeys(p, { duration: 300, ground: G, bridge: {} });
  assert.ok(Math.abs(c.duration - 300) < 1, `${c.duration} s, the slow walk included`);
  for (let k = 1; k < c.keys.length; k++) assert.ok(c.keys[k][0] > c.keys[k - 1][0], 'keys strictly in time order');
  assert.ok(c.bridge && c.bridge.span >= 2, 'a snowbridge on the line');
  const bk = c.keys.filter(k => k[3] === 'bridge'), mid = bk.find(k => k[0] >= c.bridge.t - 1e-6), held = bk.filter(k => Math.hypot(k[1][0] - mid[1][0], k[1][1] - mid[1][1], k[1][2] - mid[1][2]) < 1e-6);
  assert.ok(held[held.length - 1][0] - held[0][0] > 10, 'it pauses in the middle');
  // the looks: down into the crevasse to either side of the line, by way of the front
  const sm = p.samples.reduce((b, q) => (Math.hypot(q.p[0] - mid[1][0], q.p[2] - mid[1][2]) < Math.hypot(b.p[0] - mid[1][0], b.p[2] - mid[1][2]) ? q : b)), left = [sm.heading[1], -sm.heading[0]];
  const sides = held.map(k => ((k[2][0] - k[1][0]) * left[0] + (k[2][2] - k[1][2]) * left[1]) / Math.hypot(k[2][0] - k[1][0], k[2][2] - k[1][2]));
  assert.ok(sides.some(x => x > 0.7) && sides.some(x => x < -0.7), 'left and right');
  assert.ok(held.filter(k => k[1][1] - k[2][1] > 5).length >= 4, 'down into it');
  // slow across: the eye's speed between the near lip and the middle a careful walk
  const before = bk.filter(k => k[0] < c.bridge.t).slice(-4);
  for (let k = 1; k < before.length; k++) { const v = Math.hypot(...[0, 1, 2].map(i => before[k][1][i] - before[k - 1][1][i])) / (before[k][0] - before[k - 1][0]); assert.ok(v < 1.3, `${v.toFixed(2)} m/s on the bridge`); }
  assert.ok(c.cards.some(x => x.kind === 'view' && x.title === 'Snowbridge') && c.captions.some(x => x[1] === 'Snowbridge'), 'a card and a caption');
});

test('the guided climb\'s moments: the cornice framed from below on its windward side, looking along the ridge', () => {
  const { G, F, plan: p } = plan('mountain');
  p.step = 1;
  const z = F.ridgeStart + 120, look = [22, G.heightAt(20, z) - 0.5, z];
  const c = climbKeys(p, { duration: 300, views: [{ look, along: [0, 1], away: [1, 0], dist: [20, 90], hold: 6, title: 'Cornice', rows: [['Overhang', '3 m']] }] });
  const vk = c.keys.filter(k => k[3] === 'view');
  assert.equal(vk.length, 2);
  const e = vk[0][1], d = [look[0] - e[0], look[2] - e[2]], l = Math.hypot(...d);
  assert.ok(l >= 20 && l <= 90, `${l.toFixed(0)} m off`);
  assert.ok(e[0] < 22 && e[1] < look[1] + 2, 'windward and below');
  assert.ok(Math.abs(d[1]) / l > Math.cos(35 * Math.PI / 180), 'looking along the ridge');
  assert.ok(vk[1][0] - vk[0][0] >= 5.9 && vk.every(k => k[2] === look), 'held on it');
  assert.ok(c.cards.some(x => x.kind === 'view' && x.title === 'Cornice' && x.rows.length));
  assert.ok(Math.abs(c.duration - 300) < 1);
});

test('the guided climb\'s moments: at the top a slow full turn, eased, from the way up and a little down to the horizon', () => {
  const { plan: p } = plan('mountain');
  p.step = 1;
  const marks = [{ at: [-30, 0, 250], title: 'The glacier' }, { at: [400, 0, 1490], title: 'East' }, { at: [-400, 0, 1490], title: 'West' }];
  const c = climbKeys(p, { duration: 300, panorama: { seconds: 28, marks, card: { title: 'From the summit', rows: [['The glacier', 'below']] } } });
  assert.ok(Math.abs(c.duration - 300) < 1);
  const pk = c.keys.filter(k => k[3] === 'panorama'), e = pk[0][1];
  assert.ok(pk.every(k => k[1] === e), 'the eye stands still');
  assert.ok(Math.abs(pk[pk.length - 2][0] - pk[0][0] - 28) < 0.05, 'a 28 s turn');
  const yaw = k => Math.atan2(k[2][0] - e[0], -(k[2][2] - e[2])), pitch = k => Math.atan2(e[1] - k[2][1], Math.hypot(k[2][0] - e[0], k[2][2] - e[2])) * 180 / Math.PI;
  let turned = 0; const steps = [];
  for (let k = 1; k < pk.length; k++) { let d = yaw(pk[k]) - yaw(pk[k - 1]); d -= 2 * Math.PI * Math.round(d / (2 * Math.PI)); turned += d; steps.push(d / (pk[k][0] - pk[k - 1][0])); }
  assert.ok(Math.abs(turned - 2 * Math.PI) < 0.02, `turned ${(turned * 180 / Math.PI).toFixed(1)} degrees`);
  assert.ok(steps.every(v => v >= -1e-9), 'one way round');
  assert.ok(steps[0] < 0.1 && steps[steps.length - 2] < 0.1 && Math.max(...steps) < 0.4, 'eased in and out, never fast');
  assert.ok(Math.abs(pitch(pk[0]) - 14) < 0.5 && Math.abs(pitch(pk[pk.length - 1]) - 3) < 0.5, 'down at first, then out');
  // it starts facing back down the way up (the glacier), and names each mark as it comes round to it
  const g = p.samples.filter(sm => sm.glacier), gc = [g.reduce((a, sm) => a + sm.p[0], 0) / g.length, g.reduce((a, sm) => a + sm.p[2], 0) / g.length];
  assert.ok(Math.abs(yaw(pk[0]) - Math.atan2(gc[0] - e[0], -(gc[1] - e[2]))) < 0.01);
  const caps = c.captions.filter(x => marks.some(m => m.title === x[1]));
  assert.equal(caps.length, 3);
  for (const [t, title] of caps) { const m = marks.find(q => q.title === title), k = pk.reduce((b, q) => (Math.abs(q[0] - t) < Math.abs(b[0] - t) ? q : b)); let d = yaw(k) - Math.atan2(m.at[0] - e[0], -(m.at[2] - e[2])); d -= 2 * Math.PI * Math.round(d / (2 * Math.PI)); assert.ok(Math.abs(d) < 0.25, `${title} named facing it (${(d * 180 / Math.PI).toFixed(0)} degrees off)`); }
  assert.ok(c.cards.some(x => x.kind === 'view' && x.title === 'From the summit'));
});

test('the guided climb\'s moments: the turn stood at a stand-point off the route\'s end, on what is underfoot there', () => {
  const { G, plan: p } = plan('mountain');
  p.step = 1;
  const end = p.samples[p.samples.length - 1].p, at = [end[0] + 3, end[2] + 2];
  const c = climbKeys(p, { duration: 300, ground: G, panorama: { at, floor: G.heightAt(at[0], at[1]) + 1.2 } });
  const pk = c.keys.filter(k => k[3] === 'panorama'), e = pk[pk.length - 1][1];
  assert.ok(Math.abs(e[0] - at[0]) < 1e-9 && Math.abs(e[2] - at[1]) < 1e-9 && Math.abs(e[1] - (G.heightAt(at[0], at[1]) + 1.2 + 1.65)) < 1e-6, 'eye high over the floor at the stand-point');
  assert.ok(pk[0][1] === e && pk[0][0] > c.keys.find(k => k[3] === 'panorama')[0] - 1e-9, 'walked there first');
  assert.ok(Math.abs(c.duration - 300) < 1);
});

test('route op: the route, its anchors and its fixed lines as geometry, and the rope op hangs the lines', async () => {
  const { values } = await cook(graph('t', g => {
    // the headwall again, built in a fieldwrangle: an approach, a 70 degree face with a ledge, snow above
    const f = g.heightfield('f', { size: [80, 200], dx: 1, layers: { height: '0' } });
    const w = g.fieldwrangle('wall', f, { writes: ['height', 'surface', 'snowDepth'], code: ({ n, z, height, surface, snowDepth }) => {
      const t = d => Math.tan(d * Math.PI / 180);
      for (let i = 0; i < n; i++) {
        const zz = z[i] + 100;
        let h = zz * t(12);
        if (zz > 80) h = 80 * t(12) + Math.min(zz - 80, 18) * t(72);
        if (zz > 98) h = 80 * t(12) + 18 * t(72) + Math.min(zz - 98, 3) * t(15);
        if (zz > 101) h = 80 * t(12) + 18 * t(72) + 3 * t(15) + Math.min(zz - 101, 16) * t(70);
        if (zz > 117) h = 80 * t(12) + 18 * t(72) + 3 * t(15) + 16 * t(70) + (zz - 117) * t(14);
        height[i] = h; const steep = zz > 80 && zz < 118;
        surface[i] = steep ? 0 : 3; snowDepth[i] = steep ? (zz > 98 && zz < 101 ? 0.1 : 0) : 1.6;
      }
    } });
    const opts = { start: [0, -90], summit: [0, 90] };
    g.route('line', w, { ...opts, output: 'route' });
    g.route('anchors', w, { ...opts, output: 'anchors' });
    const lines = g.route('lines', w, { ...opts, output: 'lines' });
    g.rope('ropes', [lines, w], { seconds: 3, wind: [6, 0, 2], gust: 0.3 });
  }), { cacheDir: tempDir() });
  const line = values.get('line'), anchors = values.get('anchors'), lines = values.get('lines'), ropes = values.get('ropes');
  const R = line.detail.route;
  assert.ok(R.sections.some(s => s.kind === 'pitch'));
  assert.equal(line.primCount, R.sections.length);
  assert.equal(anchors.pointCount, R.anchors.length);
  assert.ok(lines.primCount >= 1 && lines.points.has('pin'));
  assert.equal(ropes.primCount, lines.primCount);
  assert.ok(ropes.detail.rope.peakTension < ropes.detail.rope.limit);
  assert.ok(R.climb.keys.length > 10 && R.climb.cards.length === R.sections.length);
});

test('a crevasse one cell thick running diagonally is never slipped across (no corner cutting, no knight\'s jump)', () => {
  const nx = 120, nz = 120, N = nx * nz, L = v => new Float32Array(N).fill(v);
  const crevasse = L(0), height = L(0), glacier = L(1), surface = L(SURFACE.snow), snowDepth = L(2.5);
  // a diagonal gap, one cell wide, from (10, 30) to (110, 90) with its ends open at 15 cells from the edges
  for (let t = 0; t <= 1; t += 0.002) { const i = Math.round(10 + 100 * t), k = Math.round(30 + 60 * t); crevasse[k * nx + i] = 1; }
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) height[k * nx + i] = k * 0.05;
  const G = makeGround({ nx, nz, dx: 1, origin: [0, 0], height, layers: { surface, glacier, crevasse, snowDepth } });
  const p = planRoute(G, { waypoints: [[60, 10], [60, 110]], margin: 200 });
  assert.ok(p.ok);
  assert.equal(p.report.onOpenCrevasse, 0);
  // the line goes round an end of the gap
  const xs = p.samples.filter(sm => sm.p[2] > 25 && sm.p[2] < 95).map(sm => sm.p[0]);
  assert.ok(Math.min(...xs) < 12 || Math.max(...xs) > 108, 'round an end');
});

test('descentCost: a 70 deg step is climbed down only without it; with it the line takes the long gentle way, and still climbs up the step', () => {
  const F = T.twoWays(), G = makeGround(F);
  const worstDown = p => { let w = 0; for (let k = 1; k < p.samples.length; k++) { const a = p.samples[k - 1], b = p.samples[k], h = Math.hypot(b.p[0] - a.p[0], b.p[2] - a.p[2]); if (h > 0.05) w = Math.max(w, (a.p[1] - b.p[1]) / h); } return Math.atan(w) * 180 / Math.PI; };
  const maxX = p => Math.max(...p.samples.map(q => q.p[0]));
  const plain = planRoute(G, { waypoints: F.waypoints }), careful = planRoute(G, { waypoints: F.waypoints, descentCost: 3 });
  assert.ok(plain.ok && careful.ok);
  assert.ok(worstDown(plain) > 60 && maxX(plain) < 10, `without it, straight down the step (${worstDown(plain).toFixed(0)} deg)`);
  assert.ok(worstDown(careful) < 30 && maxX(careful) > 40, `with it, the gentle way round (${worstDown(careful).toFixed(0)} deg, out to x ${maxX(careful).toFixed(0)})`);
  // (going up, the step is no dearer: the line still climbs it)
  const up = planRoute(G, { waypoints: [...F.waypoints].reverse(), descentCost: 3 });
  assert.ok(up.ok && maxX(up) < 10, 'up the step all the same');
});

