// Security round 10: ops that still allocated from their settings or inputs before checking what they would make, or grew
// plain arrays with no check as they went. Each test here failed before its fix (but the cases at the end of each, which
// show real settings work as before).
//
//   - snowcover and drift count the wind's box before anything is made or the GPU is asked for (the wind op's own largest:
//     24 million cells), and the layers the field comes out with against the node's limits;
//   - the streets op's walk holds its ground grid to the node's limits, and its trips and the draws among them (every place
//     to every other, as often as each is heavier than the mean) to the builder's, before any of them is made;
//   - polyps count the polyps round a branch without making their directions, and stop counting as soon as there are more
//     than the node may have;
//   - rope counts its nodes (each span's course over the segment) before any is made;
//   - colonize holds each node it grows to the node's limits and the builder's as it is added;
//   - crag holds the chunks a level finds near the path to a bound, the triangles it keeps and the points they use to the
//     node's limits as each is kept, and every point it makes to the builder's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { graph, cook } from '../../src/index.js';
import { rejectsWith, tempDir } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
// limits far below the settings' maxima: an op that allocates before it checks says "has" or "holds" after the fact; one
// that checks first says "would make"
const TIGHT = { points: 1000, prims: 1000, vertices: 4000, values: 10000, chars: 10000 };
const name = () => `t${Math.random().toString(36).slice(2)}`;
const cookIt = (build, limits) => cook(graph(name(), build), { cacheDir: tempDir(), ...(limits ? { limits } : {}) });
async function refusedBeforeMaking(build, what, limits = TIGHT) {
  const e = await rejectsWith('over_limit', () => cookIt(build, limits));
  assert.match(e.message, /would make/, `${what}: ${e.message}`);
  return e;
}
// in a child with a time limit and a small heap (before the fix each of these filled plain arrays until memory ran out):
// the error's code and message, or 'stopped'
const cookChild = (build, { timeout = 60000, heap = 384 } = {}) => {
  const r = spawnSync(process.execPath, [`--max-old-space-size=${heap}`, '--input-type=module', '-e', `import { graph, cook } from ${JSON.stringify(INDEX)};
let out = { code: 'cooked' };
try { await cook(graph('big', ${build}), { cacheDir: process.argv[1] }); } catch (e) { out = { code: e.code ?? String(e), message: e.message }; }
console.log(JSON.stringify(out));`, tempDir()], { encoding: 'utf8', timeout, env: { ...process.env, DAEDALA_NO_GPU: '1' } });
  if (r.status !== 0) return { code: `stopped (${r.signal ?? r.status})`, message: r.stderr.slice(-200) };
  return JSON.parse(r.stdout.trim().split('\n').pop());
};
// cooked, or the GPU is not here: what an op that runs on the GPU does with settings it takes
const cookedOrNoGpu = async build => { try { await cookIt(build); return 'cooked'; } catch (e) { return e.code; } };

// ------------------------------------------------------------------ snowcover and drift
const field = (g, size = 100) => g.heightfield('h', { size: [size, size], dx: 1 });
test("snowcover and drift count the wind's box before anything is made or the GPU is asked for: a fine windDx over a wide field", async () => {
  // (a 100 m field at a windDx of 0.1 mm: a million cells across, trillions in the box)
  for (const op of ['snowcover', 'drift']) {
    const e = await rejectsWith('too_big', () => cookIt(g => { g[op]('s', field(g), { windDx: 1e-4 }); }));
    assert.match(e.message, /wind's box/, e.message);
  }
  // the layers the field comes out with, held to the node's limits before the GPU is asked for
  await refusedBeforeMaking(g => { g.snowcover('s', field(g, 50), {}); }, 'snowcover');
  await refusedBeforeMaking(g => { g.drift('s', field(g, 50), {}); }, 'drift');
  // a field as scenes give it, the wind's cells chosen for it or given: as before
  for (const settings of [{ hours: 1, windSpeed: 10 }, { hours: 1, windSpeed: 10, windDx: 8 }]) {
    const r = await cookedOrNoGpu(g => { g.snowcover('s', g.heightfield('flat', { size: [64, 64], dx: 4, layers: { height: '20 * clamp(7 - abs(x), 0, 1)' } }), settings); });
    assert.ok(['cooked', 'gpu_unavailable'].includes(r), `${JSON.stringify(settings)}: ${r}`);
  }
});

// ------------------------------------------------------------------ streets (walk)
const places = (P, weights) => `g.generate('places', { code: () => ({ P: ${JSON.stringify(P)}${weights ? `, attribs: { weight: { type: 'f32', data: ${JSON.stringify(weights)} } }` : ''} }) })`;
test("the streets op's walk holds its ground grid to the node's limits before it is made", async () => {
  // (a 200 m box at half a metre: 160,000 cells, some eight numbers each)
  await refusedBeforeMaking(g => { const p = g.generate('p', { code: () => ({ P: [0, 0, 0, 100, 0, 100] }) }); g.streets('w', [p, p], { method: 'walk', box: [0, 0, 200, 200], cell: 0.5, steps: 10 }); }, 'streets walk');
});

test("the walk's trips and the draws among them are counted before they are made: weights that cancel, thousands of places", { timeout: 180000 }, () => {
  // (weights 1 and -1: a mean of 0, and a trip walked without end)
  const cancel = cookChild(`g => { const p = ${places([0, 0, 0, 100, 0, 100], [1, -1])}; g.streets('w', [p, p], { method: 'walk', steps: 10 }); }`);
  assert.equal(cancel.code, 'over_limit', JSON.stringify(cancel));
  assert.match(cancel.message, /trips/);
  // (3,000 places: nine million trips, every place to every other)
  const many = cookChild(`g => { const p = g.generate('places', { code: () => ({ P: Array.from({ length: 9000 }, (_, i) => i % 3 === 1 ? 0 : (i * 7919) % 997) }) }); g.streets('w', [p, p], { method: 'walk', steps: 10 }); }`);
  assert.equal(many.code, 'over_limit', JSON.stringify(many));
  assert.match(many.message, /trips/);
});

test('a walk as scenes give it wears its paths as before', async () => {
  const { values } = await cookIt(g => {
    const land = g.heightfield('land', { size: [2000, 1000], dx: 20, layers: { height: 'max(0, 150 - abs(x) * 0.5)' } });
    const homes = g.generate('homes', { code: () => ({ P: [-100, 0, -100, 100, 0, -100, 0, 0, 80], attribs: { weight: { type: 'f32', data: [1, 3, 1] } } }) });
    g.streets('paths', [land, homes], { method: 'walk', box: [-150, -150, 150, 150], cell: 4, steps: 3000 });
  });
  assert.ok(values.get('paths').primCount > 3);
});

// ------------------------------------------------------------------ polyps
const branch = (len, pscale) => `g.generate('b', { code: () => ({ P: [0, 0, 0, ${len}, 0, 0], polys: [[0, 1]], closed: false, attribs: { pscale: { type: 'f32', data: [${pscale}, ${pscale}] } } }) })`;
test('polyps count the polyps round a branch without making them, and stop as soon as there are too many', { timeout: 120000 }, async () => {
  // (a branch a thousand kilometres thick at a spacing of 0.1 mm: 63 billion polyps round it at one place)
  const r = cookChild(`g => { g.polyps('p', ${branch(1, 1e6)}, { spacing: 1e-4 }); }`);
  assert.equal(r.code, 'over_limit', JSON.stringify(r));
  assert.match(r.message, /would make/);
  // (10,000 places along a thin branch: counting stops at the first polyp past the node's limits)
  const e = await refusedBeforeMaking(g => { g.polyps('p', g.generate('b', { code: () => ({ P: [0, 0, 0, 10, 0, 0], polys: [[0, 1]], closed: false }) }), { spacing: 1e-3 }); }, 'polyps');
  assert.match(e.message, /1001 polyps or more/, e.message);
  // a sea whip's polyps as before
  const { values } = await cookIt(g => { g.polyps('q', g.coral('w', { form: 'whip', size: 0.6, seed: 1 }), { spacing: 0.008 }); });
  assert.ok(values.get('q').pointCount > 1000);
});

// ------------------------------------------------------------------ rope
test('rope counts its nodes before it makes them: a span kilometres long at a fine segment', { timeout: 120000 }, async () => {
  // (a span of 10,000 km at 2 cm: 500 million nodes)
  const r = cookChild("g => { g.rope('r', g.line('l', { points: [[0, 0, 0], [1e7, 0, 0]] }), { segment: 0.02, seconds: 0 }); }");
  assert.equal(r.code, 'over_limit', JSON.stringify(r));
  assert.match(r.message, /would make/);
  await refusedBeforeMaking(g => { g.rope('r', g.line('l', { points: [[0, 0, 0], [100, 0, 0]] }), { segment: 0.02, seconds: 0 }); }, 'rope');
  // ropes as scenes give them: as before
  const { values } = await cookIt(g => {
    const l = g.generate('l', { code: () => ({ P: [0, 10, 0, 7, 9, 1, 15, 12, 0, 30, 5, 2, 31, 20, 0], polys: [[0, 1, 2], [2, 3, 4]], closed: false, attribs: { pin: { type: 'f32', data: [1, 1, 0, 1, 1] } } }) });
    g.rope('r', l, { segment: 0.3, seconds: 1, fps: 30, wind: [10, 0, 2], gust: 0.3, lwc: 0.2, hours: 1, snowfall: 1 });
  });
  assert.equal(values.get('r').pointCount, 162);
});

// ------------------------------------------------------------------ colonize
test('colonize holds each node it grows to the node\'s limits as it is added', async () => {
  // (a hundred tips growing at once toward the points above them: a thousand nodes within ten iterations)
  await refusedBeforeMaking(g => {
    const roots = g.generate('roots', { code: () => ({ P: Array.from({ length: 100 }, (_, i) => [i, 0, 0]).flat(), attribs: { parent: { type: 'i32', data: Array(100).fill(-1) } } }) });
    const air = g.generate('air', { code: () => { const P = []; for (let i = 0; i < 100; i++) for (let k = 0; k < 4; k++) P.push(i + 0.1 * k, 0.5 + 0.3 * k, 0.1 * k); return { P }; } });
    g.colonize('c', [roots, air], { iterations: 30 });
  }, 'colonize');
  // a crown as scenes grow one: as before
  const { values } = await cookIt(g => {
    const t = g.generate('t', { code: () => ({ P: [0, 0, 0, 0, 0.5, 0], attribs: { parent: { type: 'i32', data: [-1, 0] } } }) });
    g.colonize('c', [t, g.scatter('a', g.sphere('s', { radius: 1, center: [0, 1.6, 0], rows: 24, cols: 48 }), { count: 1500, seed: 2 })], { iterations: 110 });
  });
  assert.equal(values.get('c').pointCount, 1109);
});

// ------------------------------------------------------------------ crag
// a face 50 m high rising 2.75 m a metre, and a route 20 m up it (a function of the crag's settings, also sent to a child
// as its source)
const crag = settings => g => {
  const face = g.heightfield('face', { size: [40, 30], dx: 1, center: [0, 10], layers: { height: 'clamp(2.75 * z, 0, 50)' } });
  const vol = g.sdf('vol', face, { dx: 1, box: [[-18, -4, -6], [18, 54, 26]], use: 'height' });
  const route = g.generate('route', { code: () => ({ P: [0, 11, 3.4, 0, 30, 10.3], polys: [[0, 1]], closed: false }) });
  g.crag('crag', [vol, route], { band: [12, 16], flows: { count: 5 }, seed: 2, ...settings });
};
test('crag holds the chunks a level finds near the path to a bound, and its mesh to the node\'s limits as it is made', { timeout: 120000 }, async () => {
  // (cells of 5 cm out to 90 m from the path: tens of millions of chunks)
  const r = cookChild(`(${crag})(${JSON.stringify({ lods: [{ dx: 0.05, reach: 90 }], chunk: 8 })})`);
  assert.equal(r.code, 'over_limit', JSON.stringify(r));
  assert.match(r.message, /chunks/);
  // (the face's volume within these limits, the crag's mesh not)
  await refusedBeforeMaking(crag({ lods: [{ dx: 0.5, reach: 6 }], chunk: 16 }), 'crag', { ...TIGHT, values: 1e5 });
  // levels as scenes give them: as before
  const { values } = await cookIt(crag({ lods: [{ dx: 0.3, reach: 6 }, { dx: 0.8, reach: 14 }], chunk: 16 }));
  const c = values.get('crag');
  assert.deepEqual([c.pointCount, c.primCount], [15431, 26833]);
});
