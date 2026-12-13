// The sky's light (src/nodes/sky.js): the TSL twin gives the plain-JS numbers on the GPU; the model behaves like a clear
// sky (blue overhead, pale at the horizon, brightest round the sun, dark when it has set, red at sunset toward the sun);
// below the horizon it holds the horizon's colour, so haze toward horizonRadiance meets the dome without a seam.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook, getGpu, closeGpu } from '../../src/index.js';
import { skyRadianceJS, skyRadiance, horizonRadiance, createSkyUniforms } from '../../src/nodes/sky.js';
import { tempDir } from './helpers.js';

let reason = null;
try { await getGpu(); } catch (e) { reason = `no WebGPU here: ${e.message}`; }
after(closeGpu);
const P = { turbidity: 2.2, rayleigh: 1.1, mieCoefficient: 0.004, mieDirectionalG: 0.82 };
const lum = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

test('a clear sky: blue overhead, pale and brighter at the horizon, brightest by the sun, dark at night', () => {
  const sun = [0.3, 0.6, 0.74];
  const zen = skyRadianceJS([0, 1, 0], sun, P), hor = skyRadianceJS([-0.74, 0, 0.3], sun, P), near = skyRadianceJS([0.32, 0.58, 0.75], sun, P);
  assert.ok(zen[2] > zen[0] * 2, `blue overhead (${zen})`);
  assert.ok(lum(hor) > lum(zen) && hor[2] / hor[0] < zen[2] / zen[0], `paler and brighter at the horizon (${hor} vs ${zen})`);
  assert.ok(lum(near) > lum(hor), 'brightest round the sun');
  const night = skyRadianceJS([0, 1, 0], [0.3, -0.4, 0.86], P); assert.ok(lum(night) < 0.05 * lum(zen), `dark at night (${night})`);
  const set = skyRadianceJS([1, 0.02, 0], [1, 0.02, 0.05], P); assert.ok(set[0] > set[2] * 1.5, `red toward a setting sun (${set})`);
  // below the horizon the air is as deep as at the horizon: away from the sun, the same colour
  const a = skyRadianceJS([-0.6, 0, -0.8], sun, P), b = skyRadianceJS([-0.6, -0.05, -0.8], sun, P);
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(a[i] - b[i]) < 0.02 * a[i], `held below the horizon (${a} vs ${b})`);
});

test('the GPU twin gives the same light as the JS model', { skip: reason ?? false }, async () => {
  const sun = [0.35, 0.22, -0.91], U = createSkyUniforms(P); U.sunDir.value.set(...sun);
  const dirs = []; for (let k = 0; k < 9; k++) for (let a = 0; a < 12; a++) { const el = -0.2 + k * 0.2, az = a / 12 * Math.PI * 2; dirs.push(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)); }
  const { values } = await cook(graph('t', g => {
    const pts = g.generate('dirs', { params: { dirs }, code: ({ params }) => ({ P: params.dirs }) });
    g.kernel('sky', pts, { reads: ['P'], writes: { L: 'f32x3', H: 'f32x3' }, code: (T, a) => { a.L.assign(skyRadiance(a.P, U)); a.H.assign(horizonRadiance(a.P, U, 0)); } });
  }), { cacheDir: tempDir() });
  const L = values.get('sky').points.data('L'), H = values.get('sky').points.data('H');
  for (let i = 0; i < dirs.length / 3; i++) {
    // (horizonRadiance with no lift: the sky itself looking down, the horizon's looking up: no seam where the ground ends)
    const d = dirs.slice(i * 3, i * 3 + 3), want = skyRadianceJS(d, sun, P), hz = skyRadianceJS([d[0], Math.min(d[1], 0), d[2]], sun, P);
    for (let c = 0; c < 3; c++) {
      assert.ok(Math.abs(L[i * 3 + c] - want[c]) <= 2e-3 * Math.max(1, want[c]), `dir ${d.map(v => v.toFixed(2))}: gpu ${L[i * 3 + c]} vs js ${want[c]}`);
      assert.ok(Math.abs(H[i * 3 + c] - hz[c]) <= 2e-3 * Math.max(1, hz[c]), `horizon under ${d.map(v => v.toFixed(2))}: gpu ${H[i * 3 + c]} vs js ${hz[c]}`);
    }
  }
});
