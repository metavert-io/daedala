// The fire volume's detail: noise finer than a few pixels is let go with distance (no aliased speckle on a far fire), kept
// whole up close.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook, getGpu, closeGpu } from '../../src/index.js';
import { tempDir } from './helpers.js';

let reason = null;
try { await getGpu(); } catch (e) { reason = `no WebGPU here: ${e.message}`; }
after(closeGpu);

test('detailKeep: whole when the detail spans several pixels, none below one and a half', { skip: reason ?? false }, async () => {
  const { detailKeep } = await import('../../src/nodes/fire.js');
  // points: x = wavelength (m), y = metres a pixel covers
  const cases = [[0.27, 0.01], [0.27, 0.06], [0.27, 0.1], [0.27, 0.15], [0.27, 0.3], [0.9, 0.15]];
  const { values } = await cook(graph('t', g => {
    const pts = g.generate('pts', { params: { cases }, code: ({ params }) => ({ P: params.cases.map(c => [c[0], c[1], 0]).flat() }) });
    g.kernel('k', pts, { reads: ['P'], writes: { keep: 'f32' }, code: (T, a) => { a.keep.assign(detailKeep(a.P.x, a.P.y)); } });
  }), { cacheDir: tempDir() });
  const k = values.get('k').points.data('keep');
  assert.ok(Math.abs(k[0] - 1) < 1e-5 && Math.abs(k[1] - 1) < 1e-5, `near: kept (${k[0]}, ${k[1]})`);
  assert.ok(k[2] > 0 && k[2] < 1, `fading at under three pixels (${k[2]})`);
  assert.ok(k[3] < k[2] && k[4] === 0, `gone under one and a half (${k[3]}, ${k[4]})`);
  assert.ok(k[5] > k[3], 'a coarser detail kept further off');
});
