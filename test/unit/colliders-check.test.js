// `daedala check colliders` (solvers/colliders-check.js, cli/check-colliders.js): a cube dropped on every face of a machine's
// fixed colliders comes to rest on it; bodies that start inside each other are found, by how far; a collider that stands
// off its drawing is found (a lathe's boxes stand up to their 2 mm fit off the turned surface), and one that is the
// primitive itself is marked exact (the drawing is the faceted one); the command line gives all of it as JSON with the
// settings it ran with, and takes the prediction distance to run with.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { capture } from '../../src/cli/main.js';
import { getRapier } from '../../src/host/physics.js';
import { checkMachineColliders, checkBorn, checkDrawn } from '../../src/solvers/colliders-check.js';
import { drawnColliders, drawnPoints, drawnGeometry } from '../../src/solvers/machine-drawn.js';
import { tempDir } from './helpers.js';

const ngon = (n, r) => Array.from({ length: n }, (_, i) => [r * Math.cos(2 * Math.PI * (i + 0.5) / n), r * Math.sin(2 * Math.PI * (i + 0.5) / n)]);
const post = (n, r, h) => { const p = []; for (const y of [-h / 2, h / 2]) for (const [x, z] of ngon(n, r)) p.push(x, y, z); return p; };

test('a cube dropped on every face of an 8-sided post rests on it, flat and tipped, at two cells', async () => {
  const R = await getRapier();
  // (a post 0.4 m across in a world of one unit a metre: Rapier's hull contacts go wrong under about 0.02 units; the
  // machine's lengthUnit, 0.05 m: Rapier lets contacts keep 0.005 of it, 0.25 mm)
  const r = checkMachineColliders(R, { rate: 600, bodies: [{ name: 'post', kind: 'fixed', shapes: [{ hull: post(8, 0.2, 0.4) }] }] }, { cube: 0.08, limit: 0.001 });
  assert.equal(r.faces, 10, 'eight sides and two ends');
  assert.equal(r.drops, 10 * 2 * 2);
  assert.equal(r.settings.lengthUnit, 0.05); assert.ok(r.settings.prediction > 0 && /Rapier's/.test(r.settings.predictionFrom));
  assert.equal(r.over.length, 0, JSON.stringify(r.over.slice(0, 3)));
  assert.ok(r.worst.depth < 0.001, `deepest ${r.worst.depth}`);
  assert.ok(r.worst.hover < 1e-4, `held off at rest ${r.worst.hover}`);
});

test("the drops are on the colliders the run makes: an 8-sided post left uncut (faceCut 'none') is sunk into", async () => {
  // (a post 4 cm across at 100 Rapier units a metre: cut, an 8 mm cube rests on its 8-cornered ends; left uncut, as the
  // run with faceCut 'none' makes it, Rapier's contact takes 4 of their corners and the cube sinks into them)
  const R = await getRapier(), spec = faceCut => ({ rate: 600, scale: 100, ...(faceCut ? { faceCut } : {}), bodies: [{ name: 'post', kind: 'fixed', shapes: [{ hull: post(8, 0.02, 0.04) }] }] });
  const cut = checkMachineColliders(R, spec(), { cube: 0.008 }), uncut = checkMachineColliders(R, spec('none'), { cube: 0.008 });
  assert.equal(cut.settings.faceCut, 'fixed'); assert.equal(uncut.settings.faceCut, 'none');
  assert.equal(cut.over.length, 0, `cut: deepest ${cut.worst.depth}`);
  assert.ok(uncut.over.length > 0 && uncut.worst.depth > 0.005, `uncut: ${uncut.over.length} drops over 1 mm, deepest ${uncut.worst.depth}`);
  assert.ok(uncut.over.every(o => Math.abs(o.face[1]) === 1), `into its 8-cornered ends: ${JSON.stringify(uncut.over.map(o => o.face))}`);
});

test('at 100 units a metre a cube at rest is measured, not counted as still moving', async () => {
  // (Rapier's speeds are in its units: at 100 a metre, 1 cm/s read as 1 m/s would leave a cube creeping at 0.1 mm/s
  // "moving", its gap never measured: 8 of 680 drops on a 32-sided post)
  const R = await getRapier();
  const r = checkMachineColliders(R, { rate: 600, scale: 100, bodies: [{ name: 'post', kind: 'fixed', shapes: [{ hull: post(32, 0.03, 0.02) }] }] }, { cube: 0.008, places: 5 });
  assert.equal(r.drops, 680);
  assert.equal(r.moving, 0, `${r.moving} still moving`);
  assert.equal(r.hovering.length, 0, JSON.stringify(r.hovering.slice(0, 2)));
});

test('bodies that start inside each other are found, by how far; bodies joined are not', () => {
  const box = [0.05, 0.05, 0.05];
  const spec = { bodies: [{ name: 'a', at: [0, 0, 0], shapes: [{ box }] }, { name: 'b', at: [0.095, 0, 0], shapes: [{ box }] }, { name: 'c', at: [0.3, 0, 0], shapes: [{ box }] }] };
  const rows = checkBorn(spec);
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.ok(Math.abs(rows[0].depth - 0.005) < 0.001, `${rows[0].depth}`);
  assert.equal(checkBorn({ ...spec, joined: [['a', 'b']] }).length, 0);
  assert.equal(checkBorn({ ...spec, joined: [{ a: 'b', b: 'a', why: 'a pin in its bracket' }] }).length, 0);
});

test('a collider off its drawing is found; an exact primitive is marked so; a box or a rounded box is on its drawing', () => {
  const tris = pc => { const g = drawnGeometry(pc), P = g.getAttribute('position').array, I = g.index ? g.index.array : null, n = I ? I.length : P.length / 3, T = []; for (let k = 0; k < n; k += 3) T.push([0, 1, 2].map(j => { const i = I ? I[k + j] : k + j; return [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]; })); return T; };
  const cup = [[0, 0], [0.03, 0], [0.04, 0.06], [0.036, 0.06], [0.026, 0.006], [0, 0.006]];
  const rows = checkDrawn({ bodies: [{ name: 'b', draw: [{ box: [0.05, 0.02, 0.03] }, { roundBox: [0.05, 0.02, 0.03, 0.005] }, { lathe: { profile: cup }, segments: 32 }, { sphere: 0.02 }] }] }, { drawnColliders, drawnPoints, drawnTriangles: tris });
  const by = k => rows.find(r => r.piece === k);
  assert.equal(by(0), undefined, 'the box'); assert.equal(by(1), undefined, 'the rounded box, as drawn');
  assert.ok(by(2) && by(2).out > 1e-4 && !by(2).exact, `the lathe's boxes: ${JSON.stringify(by(2))}`);
  assert.ok(by(3) && by(3).exact, 'the sphere: a ball, exact; its drawing faceted');
});

test("without collideAsDrawn a body's own shapes are compared with its drawing: a crate drawn twice the size of its box", async () => {
  // (its draw is only drawn and its shapes collide: the drawing's corners stand 0.0866 m outside the 0.05 m box, the box's
  // faces 0.05 m inside the drawn ones; a lid whose box is its drawing is on it)
  const dir = join(tempDir(), 'proj');
  assert.equal((await capture(['init', dir, '--yes'])).code, 0);
  const scene = join(dir, 'scenes', 'crate.ts');
  writeFileSync(scene, `import { graph } from 'daedala';
export default graph('crate', g => {
  g.machine('run', [], { collideAsDrawn: false, seconds: 0.1, bodies: [
    { name: 'crate', kind: 'fixed', at: [0, 0.1, 0], shapes: [{ box: [0.05, 0.05, 0.05] }], draw: [{ box: [0.1, 0.1, 0.1] }] },
    { name: 'lid', kind: 'fixed', at: [0, 0.5, 0], shapes: [{ box: [0.1, 0.01, 0.1] }], draw: [{ box: [0.1, 0.01, 0.1] }] }] });
});
`);
  const r = await capture(['check', 'colliders', scene, '--json', '--cells', '600x8']);
  const n = r.result.nodes[0];
  assert.equal(n.drawn.length, 1, JSON.stringify(n.drawn));
  const d = n.drawn[0];
  assert.equal(d.body, 'crate'); assert.equal(d.from, 'shapes'); assert.equal(d.colliders, 1);
  assert.ok(Math.abs(d.in - 0.05 * Math.sqrt(3)) < 0.002, `drawn outside its box: ${d.in}`);
  assert.ok(Math.abs(d.out - 0.05) < 0.002, `its box inside the drawing: ${d.out}`);
  assert.equal(r.code, 1);
});

test('the command line: --json with the settings it ran with, --prediction taken, exit 1 on findings', async () => {
  const dir = join(tempDir(), 'proj');
  assert.equal((await capture(['init', dir, '--yes'])).code, 0);
  const scene = join(dir, 'scenes', 'post.ts');
  writeFileSync(scene, `import { graph } from 'daedala';
const oct = Array.from({ length: 8 }, (_, i) => [0.2 * Math.cos(Math.PI * (i + 0.5) / 4), 0.2 * Math.sin(Math.PI * (i + 0.5) / 4)]);
export default graph('post', g => {
  g.machine('run', [], { collideAsDrawn: true, seconds: 0.1, bodies: [
    { name: 'post', kind: 'fixed', at: [0, 0.2, 0], rotate: [90, 0, 0], draw: [{ extrude: { outline: oct, depth: 0.4 } }] },
    { name: 'a', at: [1, 0.1, 0], draw: [{ box: [0.05, 0.05, 0.05] }] }, { name: 'b', at: [1.09, 0.1, 0], draw: [{ box: [0.05, 0.05, 0.05] }] }] });
});
`);
  const r = await capture(['check', 'colliders', scene, '--json', '--prediction', '0.0005', '--cube', '0.08', '--cells', '600x8']);
  assert.equal(r.code, 1, 'a and b start 10 mm inside each other');
  const n = r.result.nodes[0];
  assert.equal(n.node, 'run');
  assert.equal(n.settings.prediction, 0.0005); assert.equal(n.settings.predictionFrom, 'given');
  assert.deepEqual(n.cells, [{ rate: 600, iterations: 8 }]);
  assert.equal(n.faces, 10, "the post's ten faces (fixed bodies only)");
  assert.equal(n.born.length, 1); assert.ok(Math.abs(n.born[0].depth - 0.01) < 0.002, JSON.stringify(n.born));
  assert.equal((await capture(['check', 'nothing', scene])).code, 2);
});

test('the terminal text: the hint follows the whole held-off list; --places takes a whole number from 1 to 5', async () => {
  const { collidersText } = await import('../../src/cli/check-colliders.js');
  const row = k => ({ body: 'post', shape: 0, face: [0, 1, 0], at: [0, k, 0], cube: 0.008, rate: 600, iterations: 4, tipped: false, gap: 0.0005, predicted: true });
  const settings = { rate: 600, iterations: 4, lengthUnit: 0.05, scale: 1, prediction: 0.001, predictionFrom: "Rapier's", cube: 0.008, seconds: 0.3 };
  const text = collidersText({ nodes: [{ node: 'run', ok: false, settings, cells: [{ rate: 600, iterations: 4 }], faces: 30, drops: 120, skipped: 0, moving: 0, worst: { depth: 0, hover: 0.0005 }, over: [], hovering: Array.from({ length: 25 }, (_, k) => row(k)), hint: 'cubes held off a face at rest: try --prediction', drawn: [], born: [] }] }).split('\n');
  const more = text.findIndex(l => /5 more held off/.test(l)), hint = text.findIndex(l => /try --prediction/.test(l)), last = text.map(l => /held 0\.500 mm off/.test(l)).lastIndexOf(true);
  assert.ok(last >= 0 && more === last + 1 && hint === more + 1, text.join('\n'));
  for (const bad of ['2.5', '0', '6']) { const r = await capture(['check', 'colliders', 'scene.ts', '--places', bad]); assert.equal(r.result.error.code, 'usage', `--places ${bad}: ${JSON.stringify(r.result.error)}`); }
});

test("colliders against their drawing: only the surface of their union counts, not the faces they share inside it", () => {
  const tris = pc => { const g = drawnGeometry(pc), P = g.getAttribute('position').array, I = g.index ? g.index.array : null, n = I ? I.length : P.length / 3, T = []; for (let k = 0; k < n; k += 3) T.push([0, 1, 2].map(j => { const i = I ? I[k + j] : k + j; return [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]; })); return T; };
  const fns = { drawnColliders, drawnPoints, drawnTriangles: tris };
  // (a body's own shapes, two boxes filling its drawn box side by side: their shared face is 0.1 m inside the drawing)
  const halves = { bodies: [{ name: 'b', kind: 'fixed', shapes: [{ box: [0.05, 0.1, 0.1], at: [0.05, 0, 0] }, { box: [0.05, 0.1, 0.1], at: [-0.05, 0, 0] }], draw: [{ box: [0.1, 0.1, 0.1] }] }] };
  assert.deepEqual(checkDrawn(halves, fns, { asDrawn: false }), []);
  // (the same for a piece's own colliders: a torus drawn as 24 capsules, each overlapping the next, stands 0.83 mm off its
  // drawing by their chords; counting the capsules' ends inside their neighbours, 4.8 mm)
  const [ring] = checkDrawn({ bodies: [{ name: 'b', kind: 'fixed', draw: [{ torus: [0.05, 0.01] }] }] }, fns);
  assert.ok(ring && ring.out > 5e-4 && ring.out < 1e-3, JSON.stringify(ring));
});

test("without collideAsDrawn a body's one primitive is exact only when it is the drawn one's size, place and turn", () => {
  const tris = pc => { const g = drawnGeometry(pc), P = g.getAttribute('position').array, I = g.index ? g.index.array : null, n = I ? I.length : P.length / 3, T = []; for (let k = 0; k < n; k += 3) T.push([0, 1, 2].map(j => { const i = I ? I[k + j] : k + j; return [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]; })); return T; };
  const fns = { drawnColliders, drawnPoints, drawnTriangles: tris };
  const row = (shape, draw) => checkDrawn({ bodies: [{ name: 'b', kind: 'fixed', shapes: [shape], draw: [draw] }] }, fns, { asDrawn: false })[0];
  // (a ball the size of the drawn one, where it is drawn: exact, the drawing's facets off it)
  assert.equal(row({ sphere: 0.1, at: [0, 0.2, 0] }, { sphere: 0.1, at: [0, 0.2, 0], segments: 16 }).exact, true);
  // (a ball a tenth of the drawn one's size, 0.09 m inside it; one of its size 5 cm off it; a drawn half ball: findings)
  const small = row({ sphere: 0.01 }, { sphere: 0.1, segments: 16 });
  assert.ok(small && !small.exact && small.in > 0.08, JSON.stringify(small));
  const off = row({ sphere: 0.1, at: [0.05, 0, 0] }, { sphere: 0.1, segments: 16 });
  assert.ok(off && !off.exact && off.in > 0.04, JSON.stringify(off));
  const half = row({ sphere: 0.1 }, { sphere: 0.1, theta: [0, Math.PI / 2], segments: 16 });
  assert.ok(half && !half.exact, JSON.stringify(half));
  // (a cylinder turned as drawn is exact; turned another way, not)
  assert.equal(row({ cylinder: [0.1, 0.05], rotate: [90, 0, 0] }, { cylinder: [0.1, 0.05], rotate: [90, 0, 0], segments: 24 })?.exact ?? true, true);
  const turned = row({ cylinder: [0.1, 0.05] }, { cylinder: [0.1, 0.05], rotate: [90, 0, 0], segments: 24 });
  assert.ok(turned && !turned.exact, JSON.stringify(turned));
});

test("an exact primitive turned another way its symmetry cannot show is still exact: a ball, a cylinder end for end, a cone about its axis", () => {
  const tris = pc => { const g = drawnGeometry(pc), P = g.getAttribute('position').array, I = g.index ? g.index.array : null, n = I ? I.length : P.length / 3, T = []; for (let k = 0; k < n; k += 3) T.push([0, 1, 2].map(j => { const i = I ? I[k + j] : k + j; return [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]; })); return T; };
  const fns = { drawnColliders, drawnPoints, drawnTriangles: tris };
  const row = (shape, draw) => checkDrawn({ bodies: [{ name: 'b', kind: 'fixed', shapes: [shape], draw: [draw] }] }, fns, { asDrawn: false })[0];
  // (the drawing's facets stand over 0.1 mm off each: the rows are there, and exact)
  assert.equal(row({ sphere: 0.1 }, { sphere: 0.1, rotate: [0, 45, 0], segments: 16 })?.exact, true, 'a ball turned');
  assert.equal(row({ cylinder: [0.1, 0.05], rotate: [0, 0, 90] }, { cylinder: [0.1, 0.05], rotate: [0, 0, -90], segments: 24 })?.exact, true, 'a cylinder end for end');
  assert.equal(row({ cylinder: [0.1, 0.05] }, { cylinder: [0.1, 0.05], rotate: [0, 15, 0], segments: 24 })?.exact, true, 'a cylinder about its axis');
  assert.equal(row({ capsule: [0.1, 0.03], rotate: [180, 0, 0] }, { capsule: [0.1, 0.03], segments: 16 })?.exact, true, 'a capsule end for end');
  assert.equal(row({ cone: [0.1, 0.05] }, { cone: [0.1, 0.05], rotate: [0, 30, 0], segments: 24 })?.exact, true, 'a cone about its axis');
  // (a cone turned end for end is another solid: measured, not exact)
  const flipped = row({ cone: [0.1, 0.05], rotate: [180, 0, 0] }, { cone: [0.1, 0.05], segments: 24 });
  assert.ok(flipped && !flipped.exact && flipped.in > 0.04, JSON.stringify(flipped));   // (48.5 mm measured)
});

test("colliders against their drawing: faces two colliders share facing the same way are outside the union, and measured", () => {
  const tris = pc => { const g = drawnGeometry(pc), P = g.getAttribute('position').array, I = g.index ? g.index.array : null, n = I ? I.length : P.length / 3, T = []; for (let k = 0; k < n; k += 3) T.push([0, 1, 2].map(j => { const i = I ? I[k + j] : k + j; return [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]; })); return T; };
  const fns = { drawnColliders, drawnPoints, drawnTriangles: tris };
  const out = shapes => checkDrawn({ bodies: [{ name: 'b', kind: 'fixed', shapes, draw: [{ box: [0.05, 0.05, 0.05] }] }] }, fns, { asDrawn: false })[0]?.out ?? 0;
  // (a box of half-extents 0.1 drawn as one of 0.05 stands 0.05 m out of it (its corners 86.6 mm); two such boxes, one on
  // the other, the same)
  const one = out([{ box: [0.1, 0.1, 0.1] }]), two = out([{ box: [0.1, 0.1, 0.1] }, { box: [0.1, 0.1, 0.1] }]);
  assert.ok(one > 0.04, `one ${one}`);
  assert.ok(Math.abs(two - one) < 1e-3, `two ${two} against one ${one}`);
  // (two halves of a box side by side, their tops in one plane, a little apart from the drawn one: the shared face is inside)
  const halves = out([{ box: [0.025, 0.05, 0.05], at: [0.025, 0, 0] }, { box: [0.025, 0.05, 0.05], at: [-0.025, 0, 0] }]);
  assert.ok(halves < 1e-4, `halves ${halves}`);
});
