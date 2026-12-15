// Security round 16 (remesh): isotropic remeshing counted its passes by the input's area alone. A point at NaN or an
// infinity made that area NaN, which the checks did not take for a count (the triangles' plan was skipped, the work and
// what the passes hold counted as the input's own); a sliver (long sides, next to no area) counted as a few triangles. The
// splitting then ran on until the node's point limit, gigabytes of plain arrays nothing had counted. Now a point that is
// not finite is refused before anything is made; an estimate that is not a count fits nothing; the estimate is at least
// what the triangles' sides make when cut to the edge length; and the passes count their work (WORK_LIMITS.remesh) and what
// they hold (the node's account) as they go, so a mesh whose splitting outruns any estimate stops at its budgets. Each
// test here failed before its fix (in a child with a small heap: out of memory within seconds), but the cases that show
// real uses work as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { graph, cook } from '../../src/index.js';
import { isotropic } from '../../src/geo/remesh.js';
import { nodeMemory, workCounter } from '../../src/geo/limits.js';
import { tempDir } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
const SHAPES = fileURLToPath(new URL('./shapes.js', import.meta.url));
const name = () => `r${Math.random().toString(36).slice(2)}`;
const cookIt = (build, limits) => cook(graph(name(), build), { cacheDir: tempDir(), ...(limits ? { limits } : {}) });
// a tenth of every budget: real uses take less than that
const TENTH = { work: 0.1 };

// in a child with a time limit, a small heap and no GPU: the error's code and message and how long it took, or 'stopped'
const inChild = (body, { timeout = 30000, heap = 512 } = {}) => {
  const t = performance.now();
  const r = spawnSync(process.execPath, [`--max-old-space-size=${heap}`, '--input-type=module', '-e', `let out = { code: 'cooked' };
try { ${body} } catch (e) { out = { code: e.code ?? String(e), message: e.message }; }
console.log(JSON.stringify(out));
process.exit(0);`, tempDir()], { encoding: 'utf8', timeout, env: { ...process.env, DAEDALA_NO_GPU: '1' } });
  const ms = performance.now() - t;
  if (r.status !== 0) return { code: `stopped (${r.signal ?? r.status})`, message: r.stderr.slice(-300), ms };
  return { ...JSON.parse(r.stdout.trim().split('\n').pop()), ms };
};
const cookChild = (build, limits) => inChild(`const { graph, cook } = await import(${JSON.stringify(INDEX)});
await cook(graph('big', ${build}), { cacheDir: process.argv[1]${limits ? `, limits: ${JSON.stringify(limits)}` : ''} });`);
const refused = (r, code, pattern) => {
  assert.equal(r.code, code, JSON.stringify(r));
  assert.match(r.message, pattern, r.message);
  assert.ok(r.ms < 15000, `took ${r.ms} ms`);
};
// a triangle 1,000 m long and a tenth of a micrometre high, n of them two metres apart
const slivers = n => `g.generate('m', { params: { n: ${n} }, code: ({ params }) => { const P = [], polys = []; for (let k = 0; k < params.n; k++) { const b = P.length / 3; P.push(0, 0, 2 * k, 1000, 0, 2 * k, 0, 1e-7, 2 * k); polys.push([b, b + 1, b + 2]); } return { P, polys }; } })`;

// ------------------------------------------------------------------ points that are not finite
test('remesh refuses a point at NaN or an infinity before anything is made', { timeout: 120000 }, () => {
  // (a 100 m square of two triangles and a third with a NaN corner, split toward 1 cm: the area came to NaN, so nothing
  // was counted, and the square was split until the heap ran out)
  const nan = inChild(`const { runOp, mesh } = await import(${JSON.stringify(SHAPES)});
await runOp('remesh', [mesh([0, 0, 0, 100, 0, 0, 100, 100, 0, 0, 100, 0, NaN, 0, 0, 0, 0, 0, 0, 0, 0], [[0, 1, 2], [0, 2, 3], [4, 5, 6]])], { mode: 'isotropic', edgeLength: 0.01, iterations: 20 });`);
  refused(nan, 'bad_input', /Point 4 is at \(NaN, 0, 0\): remesh needs finite coordinates/);
  // (the same square beside a box scaled past what a float holds, its corners at infinities, in a graph)
  const inf = cookChild(`g => { const far = g.transform('far', g.box('b', { size: [1, 1, 1] }), { scale: 1e39 }); g.remesh('r', g.merge('m', [g.grid('q', { size: [100, 100], rows: 2, cols: 2 }), far]), { edgeLength: 0.01, iterations: 20 }); }`);
  refused(inf, 'bad_input', /is at \((-?Infinity, ){2}-?Infinity\): remesh needs finite coordinates/);
  // (voxel mode too: the volume's box came from the points' bounds)
  const vox = cookChild(`g => { g.remesh('r', g.transform('far', g.box('b', { size: [1, 1, 1] }), { scale: 1e39 }), { mode: 'voxel' }); }`);
  refused(vox, 'bad_input', /remesh needs finite coordinates/);
});

// ------------------------------------------------------------------ the estimate
test("remesh's estimate counts a sliver's sides, not only its area, and an estimate that is not a count fits nothing", { timeout: 120000 }, async () => {
  // (a thousand slivers split toward 1 cm: 0.05 m^2 in all, about 1,150 triangles by their area; their sides, 2,000 km,
  // cut into pieces of at most 1.33 cm, make 50 million or more)
  refused(cookChild(`g => { g.remesh('r', ${slivers(1000)}, { mode: 'isotropic', edgeLength: 0.01, iterations: 20 }); }`), 'over_limit', /remesh \(about 5\d{7} triangles at edges of 0\.01 m\) would make/);
  // (a triangle with its corners on one line, no area at all, at an edge too short to square: nought over nought)
  refused(cookChild(`g => { g.remesh('r', g.generate('m', { code: () => ({ P: [0, 0, 0, 1, 0, 0, 2, 0, 0], polys: [[0, 1, 2]] }) }), { edgeLength: 1e-170 }); }`), 'over_limit', /remesh cannot count the triangles edges of 1e-170 m would make/);
  // a box, a ball and a long thin bar as scenes give them: as before, within a tenth of the budget
  const r = (await cookIt(g => {
    g.output(g.remesh('box', g.box('b', { size: [1, 1, 1] }), { edgeLength: 0.05, measure: false }));
    g.output(g.remesh('ball', g.sphere('s', { radius: 1, rows: 32, cols: 64 }), { edgeLength: 0.08 }));
    g.output(g.remesh('bar', g.box('long', { size: [20, 0.02, 0.02] }), { edgeLength: 0.05, featureAngle: 40, measure: false }));
  }, TENTH)).values;
  assert.ok(r.get('box').primCount > 4000 && r.get('ball').primCount > 2000 && r.get('bar').primCount > 1000, [...r.values()].map(g => g.primCount).join(' '));
});

// ------------------------------------------------------------------ counted as they go
test("remesh's passes count their work and what they hold as they go: a sliver that outruns its estimate stops at its budgets", { timeout: 120000 }, () => {
  // (one sliver: about 50,000 triangles by its sides, which fit; its splitting makes millions. Before, it ran on to the
  // node's 16.7 million triangles; now each budget stops it: the work at a twentieth of WORK_LIMITS.remesh, and the
  // node's account at a little more than the passes were given before they started)
  refused(cookChild(`g => { g.remesh('r', ${slivers(1)}, { edgeLength: 0.01, iterations: 20 }); }`, { work: 0.05 }), 'over_limit', /remesh has taken more than the 2\.00e\+6 triangle passes it may \(WORK_LIMITS\.remesh x 0\.05\)/);
  refused(cookChild(`g => { g.remesh('r', ${slivers(1)}, { edgeLength: 0.01, iterations: 20 }); }`, { values: 1.25e6 }), 'over_limit', /would hold .* values while it cooks \(remesh's passes, splitting toward edges of 0\.01 m: what \d+ more triangles hold/);
});

test('isotropic counts its splits on the work counter and account it is given, and works as before with neither (a page)', () => {
  const sliver = { P: Float64Array.from([0, 0, 0, 1000, 0, 0, 0, 1e-7, 0]), T: Int32Array.from([0, 1, 2]) }, lim = { points: 2e5, prims: 2e5 };
  // (before, both ran on to the 200,000 triangles these limits allow, and said so)
  assert.throws(() => isotropic(sliver.P, sliver.T, { L: 0.01, iterations: 20, featureAngle: 40, limits: lim, work: workCounter({ work: 1e-3 }, 'remesh', { where: 'remesh', product: 'triangle passes' }) }), e => e.code === 'over_limit' && /remesh has taken more than the 40000 triangle passes/.test(e.message));
  assert.throws(() => isotropic(sliver.P, sliver.T, { L: 0.01, iterations: 20, featureAngle: 40, limits: lim, mem: nodeMemory({ values: 1e5 }, 'remesh'), held: 1 }), e => e.code === 'over_limit' && /would hold .* \(remesh's passes, splitting toward edges of 0\.01 m: what \d+ more triangles hold/.test(e.message));
  // a box's twelve triangles toward 10 cm edges: the same mesh counted or not
  const P = Float64Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]);
  const T = Int32Array.from([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]);
  const plain = isotropic(P, T, { L: 0.1, iterations: 5, featureAngle: 40 });
  const work = workCounter(null, 'remesh'), mem = nodeMemory(null, 'remesh');
  const counted = isotropic(P, T, { L: 0.1, iterations: 5, featureAngle: 40, work, mem, held: 12 });
  assert.ok(plain.T.length / 3 > 1000, `${plain.T.length / 3} triangles`);
  assert.deepEqual([Array.from(counted.P), Array.from(counted.T), counted.stats], [Array.from(plain.P), Array.from(plain.T), plain.stats]);
  assert.ok(work.total > 8 * (plain.T.length / 3 - 12) && mem.used > 70 * plain.T.length / 3, `${work.total} passes, ${mem.used} values held`);
});
