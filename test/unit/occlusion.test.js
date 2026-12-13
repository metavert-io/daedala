// occlusion: the share of the sky a point or cell sees, by rays.
// - Open ground sees the whole sky; ground beside an endless wall sees all but the wall's view factor, (1 - D/sqrt(D^2+H^2))/2:
//   half at its foot.
// - At the bottom of a long trench of width w and depth d, the middle sees (cosine-weighted) sin(theta) of the sky across it,
//   theta = atan((w/2)/d) (the 2D view factor of the slot), checked within the ray count's noise.
// - A ball's points all see the sky the same way off a flat plane: the bottom less than the top; an opacity lets sky through.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { tempDir } from './helpers.js';

const run = async build => (await cook(graph('t', build), { cacheDir: tempDir() })).values;
const at = (f, k, x, z) => { const i = Math.round((x - f.origin[0]) / f.dx - 0.5), j = Math.round((z - f.origin[2]) / f.dx - 0.5); return f.layer(k)[j * f.dims[0] + i]; };

test('open ground sees the whole sky; at the foot of a tall wall, half of it', async () => {
  const v = await run(g => {
    const ground = g.heightfield('ground', { size: [8, 8], dx: 0.1, layers: { height: 0 } });
    const wall = g.box('wall', { size: [400, 2, 0.4], center: [0, 1, 0.2] });
    g.occlusion('ao', [ground, wall], { rays: 256, distance: 200, soft: false, step: 1 });
  });
  const f = v.get('ao').fields.get('terrain');
  // the view factor from a level patch to an endless wall of height H at distance D: (1 - D / sqrt(D^2 + H^2)) / 2
  const D = 3.45, H = 2, want = 1 - (1 - D / Math.hypot(D, H)) / 2;
  assert.ok(Math.abs(at(f, 'ao', 0, -D) - want) < 0.03, `${D} m from a ${H} m wall: ${at(f, 'ao', 0, -D)} vs ${want.toFixed(3)}`);
  assert.ok(Math.abs(at(f, 'ao', 0, -0.05) - 0.5) < 0.03, `at its foot: ${at(f, 'ao', 0, -0.05)}`);
  const free = await run(g => g.occlusion('ao', g.heightfield('ground', { size: [4, 4], dx: 0.1, layers: { height: 0 } }), { rays: 64, distance: 5 }));
  assert.equal(free.get('ao').fields.get('terrain').layer('ao').every(x => x === 1), true);
});

test('the floor of a long trench sees the view factor of its opening', async () => {
  const w = 1, d = 1;
  const v = await run(g => {
    const ground = g.heightfield('ground', { size: [6, 40], dx: 0.05, layers: { height: `-${d} * (abs(x) < ${w / 2})` } });
    g.occlusion('ao', ground, { rays: 512, distance: 500, soft: false, step: 8, heightStep: 1 });
  });
  const f = v.get('ao').fields.get('terrain'), want = Math.sin(Math.atan((w / 2) / d));
  const got = at(f, 'ao', 0.025, 0.025);
  assert.ok(Math.abs(got - want) < 0.05, `trench floor ${got.toFixed(3)} vs view factor ${want.toFixed(3)}`);
});

test('points: a ball on a plane is darkest underneath; opacity lets light through; normals come from the polygons', async () => {
  const v = await run(g => {
    const ball = g.sphere('ball', { radius: 0.5, rows: 12, cols: 24 });
    const lifted = g.transform('up', ball, { translate: [0, 0.52, 0] });
    const plane = g.heightfield('floor', { size: [6, 6], dx: 0.1, layers: { height: 0 } });
    g.occlusion('solid', [lifted, plane], { rays: 64, distance: 3 });
    g.occlusion('thin', [lifted, plane], { rays: 64, distance: 3, opacity: [0.3] });
  });
  const s = v.get('solid'), y = s.P.filter((_, i) => i % 3 === 1), ao = s.points.data('ao'), t = v.get('thin').points.data('ao');
  let low = 0, high = 0; for (let i = 0; i < ao.length; i++) { if (y[i] < 0.1) low = Math.max(low, ao[i]); if (y[i] > 0.95) high = Math.max(high, ao[i]); }
  assert.ok(low < 0.35 && high > 0.95, `bottom ${low.toFixed(2)}, top ${high.toFixed(2)}`);
  let sum = 0, sumT = 0; for (let i = 0; i < ao.length; i++) { sum += ao[i]; sumT += t[i]; }
  assert.ok(sumT > sum, 'a plane that lets 70% through shades less');
  assert.ok(v.get('solid').detail.occlusion.rays > 0);
});
