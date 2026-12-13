// The char node: nothing before the fire (and no NaN from far-off ignition times), thin wood burned away, thick wood kept,
// its cracks glowing while hot and cooling, char greying over the years.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook, getGpu, closeGpu } from '../../src/index.js';
import { tempDir } from './helpers.js';

let reason = null;
try { await getGpu(); } catch (e) { reason = `no WebGPU here: ${e.message}`; }
after(closeGpu);

test('charShade over time and thickness', { skip: reason ?? false }, async () => {
  const { charShade } = await import('../../src/nodes/char.js');
  // points: x = seconds since it caught, y = radius, z = years after
  const cases = [[-1e9, 0.003, 0], [5, 0.003, 0], [120, 0.003, 0], [600, 0.3, 0], [10, 0.3, 0], [400, 0.3, 0], [1e5, 0.3, 0], [1e5, 0.3, 20]];
  const { values } = await cook(graph('t', g => {
    const pts = g.generate('pts', { params: { cases }, code: ({ params }) => ({ P: params.cases.flat() }) });
    g.kernel('c', pts, { reads: ['P'], writes: { col: 'f32x3', amt: 'f32', glow: 'f32', keep: 'f32' }, code: (T, a) => {
      const c = charShade({ since: a.P.x, radius: a.P.y, position: T.vec3(0.31, 1.7, 0.13), crackScale: T.float(9), scorch: T.float(0), y: T.float(2), years: a.P.z });
      a.col.assign(c.color); a.amt.assign(c.char); a.glow.assign(c.glow.x); a.keep.assign(T.select(c.keep, T.float(1), T.float(0)));
    } });
  }), { cacheDir: tempDir() });
  const r = values.get('c'), amt = r.points.data('amt'), glow = r.points.data('glow'), keep = r.points.data('keep'), col = r.points.data('col');
  for (const v of [...amt, ...glow, ...col]) assert.ok(Number.isFinite(v), 'no NaN');
  assert.equal(amt[0], 0); assert.equal(glow[0], 0); assert.equal(keep[0], 1);
  assert.equal(keep[1], 1, 'a twig 5 s in is still there'); assert.equal(keep[2], 0, 'and gone after two minutes');
  assert.equal(keep[3], 1, 'the bole stands'); assert.ok(amt[3] > 0.9, 'charred');
  assert.ok(glow[5] <= glow[4], `cooling: ${glow[4]} then ${glow[5]}`); assert.ok(glow[6] < 1e-3, `cold long after: ${glow[6]}`);
  assert.ok(col[21] > col[18] * 2, `greyer after 20 years: ${col[21]} vs ${col[18]}`);
});
