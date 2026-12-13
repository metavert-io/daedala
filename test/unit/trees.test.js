// generate, colonize, treeskeleton, and the curl, spline and quat helpers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { codeHelpers } from '../../src/ops/code.js';
import { rejectsWith, tempDir } from './helpers.js';

const run = (build, targets) => cook(graph('t', build), { cacheDir: tempDir(), ...(targets ? { targets } : {}) });
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b}`);

test('generate makes points, attributes and polygons, and checks them', async () => {
  const { values } = await run(g => g.generate('ring', { params: { n: 6 }, code: ({ params }) => {
    const P = [], id = [];
    for (let i = 0; i < params.n; i++) { const a = i / params.n * 2 * Math.PI; P.push(Math.cos(a), 0, Math.sin(a)); id.push(i); }
    return { P, attribs: { id: { type: 'i32', data: id }, w: id.map(i => i / 10) }, polys: [[0, 1, 2, 3, 4, 5]] };
  } }));
  const r = values.get('ring');
  assert.equal(r.pointCount, 6); assert.equal(r.primCount, 1); assert.deepEqual([...r.points.data('id')], [0, 1, 2, 3, 4, 5]);
  await rejectsWith('bad_output', () => run(g => g.generate('x', { code: () => ({ P: [0, 0] }) })));
  await rejectsWith('nan_written', () => run(g => g.generate('x', { code: () => ({ P: [0, NaN, 0] }) })));
  await rejectsWith('attribute_length', () => run(g => g.generate('x', { code: () => ({ P: [0, 0, 0], attribs: { a: [1, 2] } }) })));
  await rejectsWith('bad_output', () => run(g => g.generate('x', { code: () => ({ P: [0, 0, 0], polys: [[0, 1]] }) })));
});

test('colonize grows toward the attraction points and uses them up', async () => {
  const { values } = await run(g => {
    const seed = g.generate('trunk', { code: () => ({ P: [0, 0, 0, 0, 0.1, 0, 0, 0.2, 0], attribs: { parent: { type: 'i32', data: [-1, 0, 1] } } }) });
    const crown = g.generate('crown', { code: ({ randf }) => { const P = []; for (let i = 0; i < 400; i++) P.push((randf(i) - 0.5) * 1.2, 1 + randf(i + 0.5) * 0.6, (randf(i + 0.25) - 0.5) * 1.2); return { P }; } });
    g.colonize('grown', [seed, crown], { step: 0.05, influence: 1.5, reach: 0.1, iterations: 80, wander: 0 });
  });
  const g2 = values.get('grown'), d = g2.detail.colonize, P = g2.P, par = g2.points.data('parent');
  assert.ok(d.attractorsLeft < 40, `most points used: ${d.attractorsLeft} left`);
  assert.ok(Math.max(...Array.from({ length: g2.pointCount }, (_, i) => P[i * 3 + 1])) > 1.3, 'grew up into the crown');
  for (let i = 3; i < g2.pointCount; i++) { assert.ok(par[i] >= 0 && par[i] < i, 'parents come first'); near(Math.hypot(P[i * 3] - P[par[i] * 3], P[i * 3 + 1] - P[par[i] * 3 + 1], P[i * 3 + 2] - P[par[i] * 3 + 2]), 0.05, 1e-5, 'one step per segment'); }
  await rejectsWith('setting_range', () => run(g => g.colonize('c', [g.generate('s', { code: () => ({ P: [0, 0, 0, 0, 1, 0], attribs: { parent: { type: 'i32', data: [1, -1] } } }) }), g.points('a', { positions: [[0, 2, 0]] })], {})));
});

test('treeskeleton: the pipe model gives the root its radius and thins toward the tips', async () => {
  // a Y: a trunk of 10 nodes, then two branches of 10
  const Y = () => { const P = [], par = []; for (let i = 0; i < 10; i++) { P.push(0, i * 0.1, 0); par.push(i - 1); }
    for (const s of [-1, 1]) for (let i = 0; i < 10; i++) { P.push(s * (i + 1) * 0.07, 0.9 + (i + 1) * 0.07, 0); par.push(i === 0 ? 9 : P.length / 3 - 2); }
    return { P, attribs: { parent: { type: 'i32', data: par } } }; };
  const { values } = await run(g => {
    const y = g.generate('y', { code: Y });
    g.treeskeleton('nodes', y, { output: 'graph', baseRadius: 0.05, rootFlare: 0, smoothIterations: 0 });
    g.treeskeleton('curves', y, { output: 'curves', baseRadius: 0.05, rootFlare: 0, smoothIterations: 0, minBranchRadius: 0 });
  });
  const nd = values.get('nodes'), r = nd.points.data('pscale'), order = nd.points.data('order');
  near(r[0], 0.05, 1e-6, 'root radius');
  assert.ok(r[9] < r[0] && r[19] < r[10], 'thinner up the trunk and along each branch');
  assert.equal(Math.max(...order), 1, 'one side branch off the main line');
  assert.equal(values.get('curves').primCount, 2, 'a branch curve for the main line and one for the side branch');
});

test('helpers: curl is divergence-free, spline spaces evenly through its points, quat turns vectors', () => {
  const { curl, spline, quat } = codeHelpers(4), e = 1e-3;
  for (const [x, y, z] of [[0.3, 1.7, 2.2], [5.1, -0.4, 0.9]]) {
    const div = (curl(x + e, y, z)[0] - curl(x - e, y, z)[0] + curl(x, y + e, z)[1] - curl(x, y - e, z)[1] + curl(x, y, z + e)[2] - curl(x, y, z - e)[2]) / (2 * e);
    assert.ok(Math.abs(div) < 1e-3, `divergence ${div}`);
  }
  const pts = spline([[0, 0, 0], [1, 0, 0], [2, 0, 0]], 0.25);
  assert.equal(pts.length, 9); near(pts[4][0], 1, 1e-6); near(pts[8][0], 2, 1e-6);
  const q = quat.fromUp(1, 0, 0), v = quat.rotate(q, [0, 1, 0]);
  near(v[0], 1, 1e-9); near(v[1], 0, 1e-9);
  const r = quat.rotate(quat.mul(quat.axis(0, 1, 0, Math.PI / 2), quat.axis(0, 0, 1, Math.PI / 2)), [1, 0, 0]);
  near(r[1], 1, 1e-9, 'z turn first, then y');
});

test('cables: pins, frames and errors', async () => {
  const { values } = await run(g => {
    g.cables('hang', g.line('l', { from: [0, 1, 0], to: [1, 1, 0] }), { segments: 10, slack: 0.1, seconds: 0.5, bakeFps: 10 });
    g.cables('free', g.line('m', { from: [0, 1, 0], to: [1, 1, 0] }), { segments: 4, pinEnds: 'none', seconds: 0.5, damping: 0 });
  });
  const h = values.get('hang');
  assert.equal(h.pointCount, 11); assert.equal(h.frames.times.length, 6);
  assert.deepEqual([h.P[0], h.P[1], h.P[30], h.P[31]], [0, 1, 1, 1], 'the pinned ends stay put');
  near(values.get('free').points.data('v')[1], -9.81 * 0.5, 1e-6, 'unpinned: free fall');
  await rejectsWith('missing_geometry', () => run(g => g.cables('c', g.points('p', { positions: [[0, 0, 0]] }), {})));
  await rejectsWith('setting_range', () => run(g => g.cables('c', g.line('l', {}), { fps: 60, bakeFps: 7 })));
});

test('shallow: rain needs no water layer; drains and rain layers are checked', async () => {
  const field = (g, layers) => g.heightfield('f', { size: [2, 2], dx: 0.1, layers });
  const { values } = await run(g => g.shallow('w', field(g, { height: 0 }), { seconds: 0, rain: 36 }));
  near(values.get('w').detail.shallow.rainInflow, 36 / 1000 / 3600 * 4, 1e-9, '36 mm/h on 4 m^2');
  await rejectsWith('missing_layer', () => run(g => g.shallow('w', field(g, { height: 0 }), { seconds: 0, drain: { layer: 'grates' } })));
  await rejectsWith('missing_layer', () => run(g => g.shallow('w', field(g, { height: 0 }), { seconds: 0, rain: 10, rainLayer: 'roofs' })));
  await rejectsWith('setting_type', () => graph('t', g => g.shallow('w', field(g, { height: 0 }), { drain: { level: 0 } })));
});

test('cables solver: drag scales per node (a heavy bob leans less in the wind)', async () => {
  const { createCables } = await import('../../src/solvers/cables.js');
  const lean = scale => { const sim = createCables({ P: new Float32Array([0, 2, 0, 0, 1, 0]), invMass: new Float32Array([0, 1]), links: new Int32Array([0, 1]), rest: new Float32Array([1]), drag: 2, damping: 1, dragScale: scale ? new Float32Array([1, scale]) : undefined }); for (let k = 0; k < 900; k++) sim.step(1 / 60, 20, [3, 0, 0]); return Math.atan2(sim.P[3], 2 - sim.P[4]); };
  near(lean(null), Math.atan(6 / 9.81), 1e-4, 'full drag');
  near(lean(0.5), Math.atan(3 / 9.81), 1e-4, 'half the drag, half the push');
});
