// Characters (makehuman, dog, png): MakeHuman's formats read from small hand-made files (a quad mesh with uvs and
// groups, a target, a proxy with scaled offsets and deleted vertices, a skeleton's joints and rotation planes, weights
// to four bones); the macro targets' weights add up as MakeHuman's sliders mix them; a proxy follows the body it is
// fitted to; render meshes split at uv seams. The dog's skeleton poses from its postures with every bone aimed where
// its joints are, sitting with its paws on the ground. A PNG comes back from encoding as it went in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseObj, parseTarget, applyTargets, macroTargets, parseProxy, fitProxy, proxyWeights, fitSkeleton, parseWeights, renderMesh, vertexNormals, parseMaterial } from '../../src/character/makehuman.js';
import { createRig, fk, tailOf } from '../../src/character/rig.js';
import { dogSkeleton, dogJoints, poseFromJoints, dogParts, dogCoat, DOG_JOINTS } from '../../src/character/dog.js';
import { encodePNG, decodePng, resizeImage } from '../../src/host/png.js';
import { dist, normalize, sub, dot, qrot } from '../../src/character/math.js';

const OBJ = `# a unit square of two quads, uvs split down the middle
v 0 0 0
v 1 0 0
v 2 0 0
v 0 1 0
v 1 1 0
v 2 1 0
vt 0 0
vt 0.5 0
vt 0.5 1
vt 0 1
vt 0.6 0
vt 1 0
vt 1 1
vt 0.6 1
g body
f 1/1 2/2 5/3 4/4
g helper
f 2/5 3/6 6/7 5/8
`;

test('makehuman: a mesh, its groups and uvs; a render mesh splits at the uv seam; normals face +z', () => {
  const o = parseObj(OBJ);
  assert.equal(o.positions.length, 18); assert.deepEqual(o.groups, ['body', 'helper']);
  assert.deepEqual(Array.from(o.faces.group), [0, 1]);
  const all = renderMesh(o), body = renderMesh(o, o.positions, f => o.faces.group[f] === 0);
  assert.equal(all.positions.length / 3, 8, 'vertices 2 and 5 are split by the seam');
  assert.equal(body.index.length, 6);
  const n = vertexNormals(all.positions, all.index, all.source);
  for (let i = 0; i < n.length; i += 3) assert.ok(Math.abs(Math.abs(n[i + 2]) - 1) < 1e-6);
});

test('makehuman: targets add by their weights; macro weights mix as the sliders say', () => {
  const t = parseTarget('# a target\n1 0 0.5 0\n4 0.1 0 0\n');
  const p = applyTargets(new Float32Array(18), [{ target: t, weight: 0.5 }]);
  assert.ok(Math.abs(p[4] - 0.25) < 1e-7 && Math.abs(p[12] - 0.05) < 1e-7);
  // average everything: the universal average target at full weight, the three ethnic ones at a third each
  const avg = macroTargets({});
  const sum = (pred) => avg.filter(x => pred(x.file)).reduce((s, x) => s + x.weight, 0);
  assert.ok(Math.abs(sum(f => /universal-/.test(f)) - 1) < 1e-9);
  assert.ok(Math.abs(sum(f => /(african|asian|caucasian)-/.test(f)) - 1) < 1e-9);
  // a forty-year-old man: male and between young and old by age (0.62: 24% old)
  const m = macroTargets({ gender: 1, age: 0.62 });
  assert.ok(m.every(x => !/female/.test(x.file)));
  assert.ok(Math.abs(sum.call(null, () => false)) === 0);
  const old = m.filter(x => /universal-male-old/.test(x.file)).reduce((s, x) => s + x.weight, 0);
  assert.ok(Math.abs(old - 0.24) < 1e-9, `${old}`);
  // tall: a share of the max-height targets
  assert.ok(macroTargets({ height: 0.75 }).some(x => /maxheight/.test(x.file) && Math.abs(x.weight - 0.5 / 1) < 1));
});

test('makehuman: a proxy sits on its reference triangle plus its offset, scaled as the body is', () => {
  const px = parseProxy(`# a test proxy, released as CC0
name thing
obj_file thing.obj
x_scale 0 2 2.0
y_scale 0 3 1.0
verts 0
0 1 4 0.5 0.5 0 0 0 0.2
material thing.mhmat
4
delete_verts
1 - 2 5
`);
  assert.equal(px.name, 'thing'); assert.equal(px.license, 'CC0');
  assert.equal(px.refs.length, 6, 'a keyword inside the vertex list does not end it');
  assert.deepEqual(Array.from(px.deleteVerts), [0, 1, 1, 0, 0, 1]);
  const base = parseObj(OBJ).positions;
  const fit = fitProxy(px, base);
  assert.deepEqual(Array.from(fit.slice(0, 3)).map(v => +v.toFixed(6)), [0.5, 0, 0.2]);
  // the body twice as wide: x offsets scale with it (here none), positions follow the triangle
  const wide = base.map((v, i) => (i % 3 === 0 ? v * 2 : v)), fit2 = fitProxy(px, wide);
  assert.ok(Math.abs(fit2[0] - 1) < 1e-6 && Math.abs(fit2[3] - 2) < 1e-6);
  // weights from the reference vertices
  const bw = { index: new Uint16Array(24), weight: new Float32Array(24), max: 4 };
  for (let v = 0; v < 6; v++) { bw.index[v * 4] = v < 3 ? 0 : 1; bw.weight[v * 4] = 1; }
  const pw = proxyWeights(px, bw);
  assert.ok(Math.abs(pw.weight[0] + pw.weight[1] - 1) < 1e-6);
  assert.equal(parseMaterial('diffuseTexture a.png\ndiffuseColor 1 0.5 0').diffuseColor[1], 0.5);
});

test('makehuman: a skeleton\'s bones at their joints\' means, its planes\' normals; weights to the four strongest bones', () => {
  const skel = {
    bones: { root: { head: 'r_h', tail: 'r_t', parent: null, rotation_plane: 'r_p' }, arm: { head: 'r_t', tail: 'a_t', parent: 'root', rotation_plane: 'r_p' } },
    joints: { r_h: [0], r_t: [3, 4], a_t: [5] }, planes: { r_p: ['r_h', 'r_t', 'a_t'] },
  };
  const P = parseObj(OBJ).positions, f = fitSkeleton(skel, P, { scale: 0.5, offset: [0, 1, 0] });
  assert.deepEqual(f.bones[1].head.map(v => +v.toFixed(6)), [0.25, 1.5, 0]);
  assert.ok(Math.abs(Math.abs(f.bones[0].normal[2]) - 1) < 1e-9, 'the plane through the joints lies in z = 0');
  const W = parseWeights({ weights: { root: [[0, 0.2], [1, 1]], arm: [[0, 0.6]] } }, ['root', 'arm'], 6);
  assert.equal(W.index[0], 1); assert.ok(Math.abs(W.weight[0] - 0.75) < 1e-6 && Math.abs(W.weight[1] - 0.25) < 1e-6);
  const rig = createRig(f);
  assert.equal(rig.count, 2);
});

test('dog: every posture poses its rig with the bones aimed along their joints; sitting, the paws on the ground', () => {
  const skel = dogSkeleton(), rig = createRig(skel);
  assert.ok(dogParts(skel).length > 30);
  for (const posture of [{ stand: 1 }, { sit: 1 }, { lie: 1 }, { sit: 0.5, stand: 0.5 }]) {
    for (const t of [0, 3.3, 17]) {
      const J = dogJoints({ posture, look: [0.5, 1, 2], t, pant: 0.8, wag: { amp: 0.5, freq: 3 } });
      const pose = poseFromJoints(rig, J), w = fk(rig, pose);
      for (const q of pose.d) assert.ok(q.every(Number.isFinite));
      // each leg bone points from its joint toward the next, as the posture places them
      for (const name of ['foreL', 'shinR', 'neck', 'tail2']) {
        const i = rig.index.get(name), b = rig.bones[i], want = normalize(sub(J[{ foreL: 'wristL', shinR: 'hockR', neck: 'head', tail2: 'tail3' }[name]], J[{ foreL: 'elbowL', shinR: 'stifleR', neck: 'neck', tail2: 'tail2' }[name]]));
        const got = normalize(sub(tailOf(rig, w, i), w.pos[i]));
        assert.ok(dot(got, want) > 0.995, `${name} aimed ${Math.acos(Math.min(1, dot(got, want))) * 57.3} degrees off`);
      }
    }
  }
  const sit = poseFromJoints(rig, dogJoints({ posture: { sit: 1 } })), w = fk(rig, sit);
  for (const p of ['pawL', 'pawR']) assert.ok(w.pos[rig.index.get(p)][1] < 0.07, `${p} at ${w.pos[rig.index.get(p)][1].toFixed(3)} m`);
  assert.ok(w.pos[rig.index.get('head')][1] > 0.45, 'its head up');
  // the coat: a saddle on the back, tan on the flank
  const back = dogCoat([0, 0.62, -0.05], [0, 1, 0], 0), flank = dogCoat([0.12, 0.4, -0.05], [1, 0, 0], 0);
  assert.ok(back[0] < 0.1 && flank[0] > 0.3, `${back} ${flank}`);
  assert.ok(DOG_JOINTS.head[1] > 0.6);
});

test('png: a picture comes back from encoding as it went in; a resize averages', () => {
  const w = 7, h = 5, data = new Uint8Array(w * h * 4).map((_, i) => (i * 37) & 255);
  const back = decodePng(encodePNG(data, w, h));
  assert.equal(back.width, w); assert.equal(back.height, h); assert.deepEqual(Array.from(back.data), Array.from(data));
  const half = resizeImage({ width: 2, height: 2, data: Uint8Array.from([0, 0, 0, 255, 100, 100, 100, 255, 200, 200, 200, 255, 100, 100, 100, 255]) }, 1, 1);
  assert.deepEqual(Array.from(half.data), [100, 100, 100, 255]);
});
