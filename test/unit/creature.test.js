// creature: bodies from presets, and the swim node.
// - Every preset makes a body its length long, its spine running from the nose (0) back; a shark's tail is taller above than
//   below; a manta is wider than long; a turtle has four flippers; a jellyfish has arms.
// - Swimming: a fish's tail swings far more than its head; a manta's wingtips rise and fall while its body barely moves; a
//   moray waves its whole body (its middle swings more than half as far as its tail), and has a fin along its back and its belly; a comb jelly its comb
//   rows; gape drops only the lower jaw.
// - The TSL node moves points exactly as swimOffset does on the CPU.
// - Fins know their margins (edge 0 at the root, 1 on the free outline); a clownfish's are rounded (no sharp corner).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook, getGpu, closeGpu } from '../../src/index.js';
import { PRESETS, buildCreature, swimOffset, swimNode } from '../../src/solvers/creature.js';
import { fishShape } from '../../src/solvers/creature-shapes.js';
import { rejectsWith, tempDir } from './helpers.js';
import { Fn, instancedArray, instanceIndex, vec4, float } from 'three/tsl';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

test('every preset: its length, its spine from the nose; sharks, mantas, turtles and jellyfish as they are', async () => {
  const { values } = await cook(graph('t', g => { for (const p of Object.keys(PRESETS)) g.creature(p.replace(/-/g, '_'), { preset: p, length: 2 }); }), { cacheDir: tempDir() });
  for (const p of Object.keys(PRESETS)) {
    const c = values.get(p.replace(/-/g, '_')), d = c.detail.creature;
    if (d.kind === 'fish' || d.kind === 'shark' || d.kind === 'eel') { assert.ok(Math.abs(d.length - 2) < 0.15, `${p} length ${d.length}`); const P = c.P, sp = c.points.data('spine'); let nose = -Infinity, at = 0; for (let i = 0; i < c.pointCount; i++) if (P[i * 3] > nose) { nose = P[i * 3]; at = sp[i]; } assert.ok(at < 0.02, `${p}: the nose is spine 0`); }
    assert.equal(c.points.data('fin').length, c.pointCount);
  }
  const shark = buildCreature({ preset: 'grey-reef-shark' }); let up = 0, down = 0;
  for (let i = 0; i < shark.fin.length; i++) if (shark.fin[i] === 3) { up = Math.max(up, shark.P[i * 3 + 1]); down = Math.min(down, shark.P[i * 3 + 1]); }
  assert.ok(up > -down * 1.4, `heterocercal: ${up} above, ${-down} below`);
  const manta = values.get('manta').detail.creature; assert.ok(manta.width > 1.8 * manta.length * 0.8, JSON.stringify(manta));
  assert.deepEqual(values.get('hawksbill').detail.creature.fins.filter(f => f >= 5), [5, 6]);
  assert.ok(values.get('moon_jelly').detail.creature.fins.includes(7));
  await rejectsWith('setting_type', () => cook(graph('t', g => g.creature('c', { shape: { wings: 3 } })), { cacheDir: tempDir() }));
});

test('swimming: the tail swings more than the head; a manta flaps its wingtips', () => {
  const c = buildCreature({ preset: 'jack' }); let head = 0, tail = 0;
  for (let k = 0; k < 16; k++) for (let i = 0; i < c.spine.length; i++) {
    const o = swimOffset({ spine: c.spine[i], side: c.side[i], fin: c.fin[i], position: [c.P[i * 3], c.P[i * 3 + 1], c.P[i * 3 + 2]] }, { phase: k * 0.4, mode: 'carangiform' });
    if (c.spine[i] < 0.1) head = Math.max(head, Math.abs(o[2])); if (c.spine[i] > 0.85) tail = Math.max(tail, Math.abs(o[2]));
  }
  assert.ok(tail > 4 * head, `tail ${tail}, head ${head}`);
  const m = buildCreature({ preset: 'manta' }); let tip = 0, mid = 0;
  for (let k = 0; k < 16; k++) for (let i = 0; i < m.side.length; i++) { const o = swimOffset({ spine: m.spine[i], side: m.side[i], fin: m.fin[i], position: [0, 0, 0] }, { phase: k * 0.4, mode: 'mobuliform' }); if (Math.abs(m.side[i]) > 0.9) tip = Math.max(tip, Math.abs(o[1])); if (Math.abs(m.side[i]) < 0.05) mid = Math.max(mid, Math.abs(o[1])); }
  assert.ok(tip > 5 * mid, `wingtip ${tip}, middle ${mid}`);
  // the moray: its middle swings more than half as far as its tail (a jack's well under half)
  const sway = (preset, mode) => { const e = buildCreature({ preset }); let midE = 0, tailE = 0; for (let k = 0; k < 16; k++) for (let i = 0; i < e.spine.length; i++) { const o = swimOffset({ spine: e.spine[i], side: e.side[i], fin: e.fin[i], position: [e.P[i * 3], e.P[i * 3 + 1], e.P[i * 3 + 2]] }, { phase: k * 0.4, mode }); if (Math.abs(e.spine[i] - 0.5) < 0.05) midE = Math.max(midE, Math.abs(o[2])); if (e.spine[i] > 0.9) tailE = Math.max(tailE, Math.abs(o[2])); } return midE / tailE; };
  assert.ok(sway('moray', 'anguilliform') > 0.55, `moray middle/tail ${sway('moray', 'anguilliform')}`);
  assert.ok(sway('jack', 'carangiform') < 0.45, `jack middle/tail ${sway('jack', 'carangiform')}`);
  const eel = buildCreature({ preset: 'moray' }); assert.ok(eel.fin.includes(1) && eel.fin.includes(4) && eel.mode === 'anguilliform');
  assert.ok(buildCreature({ preset: 'comb-jelly' }).fin.includes(8));
  // a Linckia: five arms lying flat, 1 across; creeping lifts its tips, not its disc
  const st = buildCreature({ preset: 'linckia' }); let ymax = 0, xmax = 0; const armsSeen = new Set();
  for (let i = 0; i < st.spine.length; i++) { ymax = Math.max(ymax, st.P[i * 3 + 1]); xmax = Math.max(xmax, Math.hypot(st.P[i * 3], st.P[i * 3 + 2])); if (st.fin[i] === 10) armsSeen.add(Math.round(st.side[i] * 5)); }
  assert.ok(armsSeen.size === 5 && ymax < 0.12 * 2 * xmax && Math.abs(xmax - 0.5) < 0.02, `arms ${armsSeen.size}, height ${ymax}, reach ${xmax}`);
  let tipL = 0, discL = 0; for (let k = 0; k < 16; k++) for (let i = 0; i < st.spine.length; i++) { const o = swimOffset({ spine: st.spine[i], side: st.side[i], fin: st.fin[i], position: [0, 0, 0] }, { phase: k * 0.4, mode: 'crawl' }); if (st.spine[i] > 0.9) tipL = Math.max(tipL, Math.abs(o[1])); if (st.fin[i] === 0) discL = Math.max(discL, Math.abs(o[1])); }
  assert.ok(tipL > 0.015 && discL === 0, `tip ${tipL}, disc ${discL}`);
  assert.equal(buildCreature({ preset: 'cushion-star' }).kind, 'star');
  // gape: the lower jaw drops, the upper does not, nothing behind the hinge moves
  const gr = buildCreature({ preset: 'giant-grouper' }); let low = 0, upper = 0, behind = 0;
  for (let i = 0; i < gr.spine.length; i++) { const p = [gr.P[i * 3], gr.P[i * 3 + 1], gr.P[i * 3 + 2]], o = swimOffset({ spine: gr.spine[i], side: gr.side[i], fin: gr.fin[i], position: p }, { phase: 0, mode: 'carangiform', amplitude: 0, gape: 0.05, jaw: gr.jaw }); if (gr.spine[i] < 0.03 && p[1] < 0) low = Math.min(low, o[1]); if (p[1] > 0.001) upper = Math.max(upper, Math.abs(o[1])); if (gr.spine[i] > gr.jaw) behind = Math.max(behind, Math.abs(o[1])); }
  assert.ok(low < -0.03 && upper < 1e-9 && behind < 1e-9, `jaw ${low}, upper ${upper}, behind ${behind}`);
});

gpuTest('the TSL swim node gives swimOffset', async () => {
  for (const [preset, mode, gape, detail] of [['jack', 'carangiform'], ['grey-reef-shark', 'thunniform'], ['manta', 'mobuliform'], ['hawksbill', 'flipper'], ['moon-jelly', 'bell'], ['napoleon', 'labriform'], ['moray', 'anguilliform', 0.04], ['giant-grouper', 'carangiform', 0.05], ['linckia', 'crawl'], ['clownfish', 'labriform', 0, 2], ['jack', 'carangiform', 0, 1]]) {
    const c = buildCreature({ preset, detail }), n = Math.min(600, c.spine.length), at = instancedArray(n * 3, 'vec4'), out = instancedArray(n, 'vec4');
    // (a fish's points from all over it, fins and eyes included, with their edge and ray for the flutter)
    const pick = Array.from({ length: n }, (_, i) => Math.floor(i * c.spine.length / n));
    const data = new Float32Array(n * 12); pick.forEach((j, i) => { data.set([c.spine[j], c.side[j], c.fin[j], c.edge?.[j] ?? 0], i * 12); data.set([c.pivot[j * 3], c.pivot[j * 3 + 1], c.pivot[j * 3 + 2], c.ray?.[j] ?? 0], i * 12 + 4); data.set([c.P[j * 3], c.P[j * 3 + 1], c.P[j * 3 + 2], 0], i * 12 + 8); });
    const buf = instancedArray(data, 'vec4');
    const pass = Fn(() => { const a = buf.element(instanceIndex.mul(3)), pv = buf.element(instanceIndex.mul(3).add(1)), p = buf.element(instanceIndex.mul(3).add(2)).xyz; out.element(instanceIndex).assign(vec4(swimNode({ spine: a.x, side: a.y, fin: a.z, pivot: pv.xyz, position: p, edge: a.w, ray: pv.w }, { phase: float(1.3), speed: float(1.5), turn: float(0.4), mode, ...(gape ? { gape: float(gape), jaw: c.jaw } : {}) }), 0)); })().compute(n);
    gpu.renderer.compute(pass);
    const r = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
    pick.forEach((j, i) => { const o = swimOffset({ spine: c.spine[j], side: c.side[j], fin: c.fin[j], pivot: [c.pivot[j * 3], c.pivot[j * 3 + 1], c.pivot[j * 3 + 2]], position: [c.P[j * 3], c.P[j * 3 + 1], c.P[j * 3 + 2]], edge: c.edge?.[j] ?? 0, ray: c.ray?.[j] ?? 0 }, { phase: 1.3, speed: 1.5, turn: 0.4, mode, gape: gape ?? 0, jaw: c.jaw }); for (let k = 0; k < 3; k++) assert.ok(Math.abs(r[i * 4 + k] - o[k]) < 1e-4, `${preset} point ${j} axis ${k}: ${r[i * 4 + k]} vs ${o[k]}`); });
  }
});

test('fins know their margins (edge 0 on the body, 1 on the free outline) and a clownfish\'s fins are rounded', () => {
  const c = buildCreature({ preset: 'clownfish' }), a = buildCreature({ preset: 'anthias' });
  const finPts = (b, f) => Array.from(b.fin).map((v, i) => [v, i]).filter(([v]) => v === f).map(([, i]) => i);
  // the body's own points are all edge 0; every fin has points on its outline (edge 1) and at its root (edge 0)
  for (const b of [c, a]) {
    for (let i = 0; i < b.fin.length; i++) if (b.fin[i] === 0) assert.equal(b.edge[i], 0);
    for (const f of [1, 2, 3, 4]) { const e = finPts(b, f).map(i => b.edge[i]); assert.ok(e.includes(0) && e.includes(1), `fin ${f}: ${e}`); }
  }
  // rounded: no sharp corner on the clownfish's tail's free outline (each turn between successive outline segments under 60
  // degrees); an anthias' forked tail keeps its lobes' points (a sharp turn at each), its edges between them curved
  const tail = b => finPts(b, 3).filter(i => b.edge[i] === 1).map(i => [b.P[i * 3], b.P[i * 3 + 1]]);
  const turns = pts => { const out = []; for (let i = 1; i + 1 < pts.length; i++) { const u = [pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]], v = [pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]]; out.push(Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1]) / Math.hypot(...u) / Math.hypot(...v))))); } return out; };
  const withEnds = b => { const f = finPts(b, 3); return [[b.P[f[0] * 3], b.P[f[0] * 3 + 1]], ...tail(b), [b.P[f[f.length - 1] * 3], b.P[f[f.length - 1] * 3 + 1]]]; };
  const ct = tail(c), worst = Math.max(...turns(ct)), at = turns(withEnds(a));
  assert.ok(at.filter(t => t > Math.PI / 3).length >= 2 && tail(a).length > 3, `anthias tail: ${at.filter(t => t > Math.PI / 3).length} sharp lobe tips, ${tail(a).length} outline points`);
  assert.ok(worst < Math.PI / 3, `sharpest turn on the tail's outline ${(worst * 180 / Math.PI).toFixed(1)} degrees`);
});

// - A fish's make by detail: a school's stays cheap; near and hero ones are finer, with eyeballs in sockets, a mouth and a gill
//   cover. The clownfish: a rounded head (its tip upright, not a point), deeper above than below at the nape, a mouth whose
//   groove runs between two lips and rises toward the tip, a gill cover standing proud just ahead of its edge, eyeballs that
//   bulge from the head a little (not out on stalks), fins whose rays run from root to margin.
test('a fish by detail: cheap in a school; near and hero ones with eyes in sockets, a mouth with lips, a gill cover', () => {
  const school = buildCreature({ preset: 'clownfish', detail: 0 }), near = buildCreature({ preset: 'clownfish', detail: 1 }), hero = buildCreature({ preset: 'clownfish', detail: 2 });
  const n = b => b.P.length / 3;
  assert.ok(n(school) < 700, `a school's clownfish: ${n(school)} points`);
  assert.ok(n(near) > 3 * n(school) && n(hero) > 1.6 * n(near), `near ${n(near)}, hero ${n(hero)}`);
  assert.ok(!school.fin.includes(9) && near.fin.includes(9) && hero.fin.includes(9), 'eyeballs only near');
  for (const b of [school, near, hero]) assert.equal(b.ray.length, n(b));
  const sh = fishShape({ ...PRESETS.clownfish });
  // a rounded head: a hundredth of the way back it is more than twice as deep as the same fish's would be with a pointed one,
  // and over a sixth as deep as at its deepest
  const pointed = fishShape({ ...PRESETS.clownfish, blunt: 0 }), depthAt = (f, t) => f.up(t) + f.down(t);
  assert.ok(depthAt(sh, 0.01) > 2 * depthAt(pointed, 0.01) && depthAt(sh, 0.01) > depthAt(sh, 0.3) / 6, `clownfish tip ${depthAt(sh, 0.01)}, pointed ${depthAt(pointed, 0.01)}`);
  assert.ok(sh.up(0.2) > 1.08 * sh.down(0.2), `a deeper head: above ${sh.up(0.2)}, below ${sh.down(0.2)}`);
  // the eyes: one each side, each a cap round its centre (pivot), its radius the preset's, bulging past the body by less
  // than half its radius
  const [ex, ey, ez, er] = hero.eye; let left = 0, right = 0, bulge = 0;
  for (let i = 0; i < hero.fin.length; i++) if (hero.fin[i] === 9) {
    const p = [hero.P[i * 3], hero.P[i * 3 + 1], hero.P[i * 3 + 2]], c = [hero.pivot[i * 3], hero.pivot[i * 3 + 1], hero.pivot[i * 3 + 2]], d = Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]);
    assert.ok(d < er * 1.001 && d > er * 0.75, `an eye's point ${d} from its centre (radius ${er})`);
    if (p[2] > 0) right++; else left++; bulge = Math.max(bulge, Math.abs(p[2]) - ez);
  }
  assert.ok(left > 50 && right > 50 && bulge > 0.1 * er && bulge < 0.5 * er, `eyes ${left}/${right}, bulge ${bulge} (radius ${er})`);
  assert.ok(Math.abs(ex - 0.4) < 0.01 && ey > 0, `the eye high on the head: ${hero.eye}`);
  // the mouth: on the rings near the tip, the body's points on the mouth's line lie further in than those on the lips just
  // above and below; the line rises toward the tip
  const ringAt = (b, tt, tol) => Array.from({ length: n(b) }, (_, i) => i).filter(i => b.fin[i] === 0 && Math.abs(b.spine[i] - tt) < tol);
  const [mY, mUp, mL] = PRESETS.clownfish.mouth, D = PRESETS.clownfish.depth, line = tt => mY * D + mUp * (mL - tt);
  for (const tt of [0.012, 0.025]) {
    const pts = ringAt(hero, tt, 0.004).filter(i => hero.P[i * 3 + 2] > 0), rad = i => Math.hypot(hero.P[i * 3 + 1] - sh.cy(hero.spine[i]), hero.P[i * 3 + 2]);
    const near0 = pts.filter(i => Math.abs(hero.P[i * 3 + 1] - line(hero.spine[i])) < 0.004), lips = pts.filter(i => { const d = Math.abs(hero.P[i * 3 + 1] - line(hero.spine[i])); return d > 0.012 && d < 0.02; });
    if (!near0.length || !lips.length) continue;
    const inGroove = Math.min(...near0.map(rad)) / Math.max(...near0.map(i => Math.hypot(...sh.at(hero.spine[i], Math.atan2(hero.P[i * 3 + 1] - sh.cy(hero.spine[i]), 1)).map((v, k) => k ? v : v - sh.cy(hero.spine[i]))))), onLips = Math.max(...lips.map(rad));
    assert.ok(inGroove < 1 && onLips > Math.min(...near0.map(rad)), `the mouth at ${tt}: groove ${inGroove}, lips ${onLips}`);
  }
  assert.ok(line(0) > line(mL), 'upturned: the mouth\'s line rises toward the tip');
  // the gill cover: just ahead of its edge (at mid-height) the body stands out from the shape it would have without it; just
  // behind, it is on it
  const [gT] = hero.gillAt, lift = tt => Math.max(...ringAt(hero, tt, 0.005).filter(i => Math.abs(hero.P[i * 3 + 1] - sh.cy(hero.spine[i])) < 0.015 && hero.P[i * 3 + 2] > 0).map(i => hero.P[i * 3 + 2] / sh.at(hero.spine[i], Math.asin(Math.max(-1, Math.min(1, (hero.P[i * 3 + 1] - sh.cy(hero.spine[i])) / sh.up(hero.spine[i])))))[1]));
  assert.ok(lift(gT - 0.008) > 1.01 && lift(gT + 0.01) < 1.004, `gill cover: ahead ${lift(gT - 0.008)}, behind ${lift(gT + 0.01)}`);
  // fins: rays from 0 at the leading end to the fin's count at the trailing end; the root on the body (edge 0)
  for (const f of [1, 2, 3, 4]) { const r = Array.from(hero.ray).filter((_, i) => hero.fin[i] === f); assert.ok(Math.min(...r) === 0 && Math.max(...r) >= 10, `fin ${f} rays ${Math.min(...r)}..${Math.max(...r)}`); }
  const tailRays = Array.from({ length: n(hero) }, (_, i) => i).filter(i => hero.fin[i] === 3 && hero.edge[i] === 1).map(i => hero.ray[i]);
  for (let i = 1; i < tailRays.length; i++) assert.ok(tailRays[i] > tailRays[i - 1], 'the tail\'s margin in ray order');
});

test('fins flutter: a margin moves more than its root, the pectorals row; without edge and ray, as before', () => {
  const c = buildCreature({ preset: 'clownfish', detail: 1 });
  let root = 0, margin = 0;
  for (let k = 0; k < 24; k++) for (let i = 0; i < c.fin.length; i++) if (c.fin[i] === 1 || c.fin[i] === 2) {
    const at = { spine: c.spine[i], side: c.side[i], fin: c.fin[i], pivot: [c.pivot[i * 3], c.pivot[i * 3 + 1], c.pivot[i * 3 + 2]], position: [c.P[i * 3], c.P[i * 3 + 1], c.P[i * 3 + 2]] };
    const o = swimOffset({ ...at, edge: c.edge[i], ray: c.ray[i] }, { phase: k * 0.3, mode: 'labriform' }), o0 = swimOffset(at, { phase: k * 0.3, mode: 'labriform' });
    const extra = Math.hypot(o[0] - o0[0], o[1] - o0[1], o[2] - o0[2]);
    if (c.edge[i] === 0) root = Math.max(root, extra); if (c.edge[i] === 1) margin = Math.max(margin, extra);
    assert.deepEqual(swimOffset({ ...at, edge: 0, ray: 0 }, { phase: k * 0.3, mode: 'labriform' }), o0);
  }
  assert.ok(root < 1e-9 && margin > 0.005, `flutter at the root ${root}, at the margin ${margin}`);
});

gpuTest('a fish eye\'s catchlight is one small spot over the iris from any side it is seen, and none with the light behind it', async () => {
  const { THREE, renderer } = gpu;
  const { fishEye } = await import('../../src/nodes/fish.js');
  const { positionGeometry, uniform, vec3, vec4 } = await import('three/tsl');
  // an eyeball on the fish's right side (z > 0), its pupil turned toward the viewer as a page turns it; the light from above
  const gaze = uniform(new THREE.Vector3(0, 0, 1)), light = uniform(new THREE.Vector3(0, 1, 0)), W = 128;
  const e = fishEye({ position: positionGeometry, centre: vec3(0, 0, 0), gaze, turn: 0.5, light, glint: 0.01 });
  const m = new THREE.MeshBasicNodeMaterial(); m.colorNode = vec4(e.catchlight, e.iris, 1, 1);
  const scene = new THREE.Scene(); scene.add(new THREE.Mesh(new THREE.SphereGeometry(1, 96, 64), m));
  const rt = new THREE.RenderTarget(W, W), cam = new THREE.OrthographicCamera(-1.1, 1.1, 1.1, -1.1, 0.1, 10);
  const shot = async dir => {
    gaze.value.set(...dir).normalize(); cam.position.copy(gaze.value).multiplyScalar(4); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
    renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null);
    const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, W); let ball = 0, spot = 0, iris = 0;
    for (let i = 0; i < W * W; i++) { if (px[i * 4 + 3] < 128) continue; ball++; if (px[i * 4] > 128) spot++; if (px[i * 4 + 1] > 128) iris++; }
    return { ball, spot: spot / ball, iris: iris / ball };
  };
  // from the side, from in front of the fish (as it turns to the lens), from above and behind: always a spot, a small one
  for (const dir of [[0, 0, 1], [1, 0.1, 0.6], [0.9, 0.3, 0.3], [-0.5, 0.4, 0.8], [0.3, 0.8, 0.5]]) {
    const r = await shot(dir);
    assert.ok(r.spot > 0 && r.spot < 0.03, `seen from ${dir}: the catchlight covers ${(r.spot * 100).toFixed(2)} % of the eyeball`);
    assert.ok(r.iris > 0.05, `seen from ${dir}: the iris shows (${(r.iris * 100).toFixed(1)} %)`);
  }
  // the light behind the eye (below it, the viewer above): no glint
  light.value.set(0, -1, 0); const r = await shot([0, 0.3, 1]); light.value.set(0, 1, 0);
  assert.ok(r.spot === 0, `light behind: ${(r.spot * 100).toFixed(2)} %`);
  rt.dispose();
});
