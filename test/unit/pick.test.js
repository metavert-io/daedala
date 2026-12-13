// Ray picking (daedala/pick): of several sources the nearest answers; the grid of balls gives what testing every ball gives;
// a height field is found to a millimetre with its slope's normal; a plane only inside its outline and only from above.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCollider, RAY, SOLID } from '../../src/collide/index.js';
import { createPicker, colliderSource, heightSource, planeSource, pointsSource, sphereSource, customSource } from '../../src/pick/index.js';

const rng = seed => { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; };
const quad = (a, b, c, d) => [...a, ...b, ...c, ...a, ...c, ...d];
const boxTris = (x0, y0, z0, x1, y1, z1) => { const p = (x, y, z) => [x ? x1 : x0, y ? y1 : y0, z ? z1 : z0];
  return [...quad(p(0, 0, 0), p(1, 0, 0), p(1, 1, 0), p(0, 1, 0)), ...quad(p(0, 0, 1), p(0, 1, 1), p(1, 1, 1), p(1, 0, 1)), ...quad(p(0, 0, 0), p(0, 1, 0), p(0, 1, 1), p(0, 0, 1)),
    ...quad(p(1, 0, 0), p(1, 0, 1), p(1, 1, 1), p(1, 1, 0)), ...quad(p(0, 1, 0), p(1, 1, 0), p(1, 1, 1), p(0, 1, 1)), ...quad(p(0, 0, 0), p(0, 0, 1), p(1, 0, 1), p(1, 0, 0))]; };
const unit = (x, y, z) => { const l = Math.hypot(x, y, z); return [x / l, y / l, z / l]; };

// a garden in miniature: ground rising gently to the east with a mound of pebbles, a pond to the west, a lantern (a box), a
// twig (rays only), a bell, leaf sprays as balls, and a heron answered by a custom function
function scene() {
  const c = createCollider();
  c.add('lantern', boxTris(1.8, 0, -0.2, 2.2, 0.9, 0.2));
  c.add('twig:maple', boxTris(-0.5, 1.5, -0.01, 0.5, 1.52, 0.01), null, { flags: RAY });
  c.buildNow();
  const ground = (x, z) => 0.05 * x + (Math.hypot(x - 4, z) < 0.5 ? 0.05 * (1 - Math.hypot(x - 4, z) / 0.5) : 0) - (Math.hypot(x + 4, z) < 2 ? 0.6 * (1 - Math.hypot(x + 4, z) / 2) : 0);
  const plain = (x, z) => 0.05 * x - (Math.hypot(x + 4, z) < 2 ? 0.6 * (1 - Math.hypot(x + 4, z) / 2) : 0);
  const p = createPicker();
  p.add(colliderSource(c, { mask: RAY }));
  p.add(heightSource({ heightAt: ground, top: 2, classify: (x, z) => ground(x, z) > plain(x, z) + 0.004 ? { kind: 'pebble', name: 'pebble' } : null }));
  p.add(planeSource({ y: -0.2, inside: (x, z) => Math.hypot(x + 4, z) < 1.6, kind: 'pond' }));
  const leaves = [], names = [];
  for (let i = 0; i < 40; i++) { leaves.push(-1 + (i % 8) * 0.25, 2.2 + Math.floor(i / 8) * 0.2, -0.5 + (i % 3) * 0.4); names.push(i < 20 ? 'maple' : 'cherry'); }
  let cherryOn = true;
  p.add(pointsSource({ positions: leaves, radii: 0.12, names, kind: 'leaves', active: n => n !== 'cherry' || cherryOn }));
  p.add(sphereSource({ center: () => [0, 1.0, 2], r: 0.11, kind: 'bell', name: 'wind bell' }));
  p.add(customSource({ kind: 'heron', ray: (o, d, tMax) => { const t = (3 - o.z) / d.z; return d.z > 0 && t > 0 && t < tMax && Math.abs(o.x + d.x * t - 1) < 0.2 && o.y + d.y * t < 1.2 ? { t, index: 7 } : null; } }));
  return { p, c, ground, setCherry: v => { cherryOn = v; } };
}

test('the nearest of several kinds of thing answers', () => {
  const { p, setCherry } = scene();
  const at = (o, t) => p.pick(o, unit(t[0] - o[0], t[1] - o[1], t[2] - o[2]));
  assert.equal(at([0, 1.6, 4], [2, 0.5, 0]).name, 'lantern');
  assert.equal(at([0, 1.6, 4], [2, 0.5, 0]).kind, 'solid');
  assert.equal(at([0, 1.6, 4], [0.5, 0, 2]).kind, 'ground');
  assert.equal(at([4, 1.6, 3], [4, 0, 0]).kind, 'pebble', 'the mound of pebbles on the ground');
  assert.equal(at([-1, 1.6, 3], [-4, 0, 0]).kind, 'pond', 'the pond (above the bed under it)');
  assert.equal(at([-1, 1.6, 3], [-4, 0, 1.8]).kind, 'ground', 'outside the pond outline: the bed');
  assert.equal(at([0, 1.51, 4], [0, 1.51, -1]).name, 'twig:maple', 'a twig before the leaves behind it');
  const leaf = at([0, 2.2, 4], [0, 2.2, 0]);
  assert.ok(leaf.kind === 'leaves' && leaf.name === 'maple' && leaf.index >= 0, JSON.stringify(leaf.name));
  assert.equal(at([0, 1.0, 4], [0, 1.0, 0]).name, 'wind bell');
  assert.ok(Math.abs(at([0, 1.0, 4], [0, 1.0, 0]).t - (2 - 0.11)) < 1e-9 && at([0, 1.0, 4], [0, 1.0, 0]).normal[2] > 0.999, 'the bell at its surface, facing back');
  const h = at([1, 0.8, 1], [1, 0.8, 5]); assert.ok(h.kind === 'heron' && h.index === 7, 'a custom source, with what it adds');
  assert.equal(at([0, 1.6, 4], [0, 30, -2]), null, 'the sky: nothing');
  // cherry leaves only count while the cherry has them
  const o = [0, 3.0, 4], d = unit(0, 0, -1);
  assert.equal(p.pick(o, d).name, 'cherry'); setCherry(false); assert.equal(p.pick(o, d), null);
  // a limit: nothing beyond it
  assert.equal(p.pick([0, 1.6, 4], unit(2, -1.1, -4), 2), null);
});

test('the grid of balls gives the same nearest ball as testing every one', () => {
  const r = rng(3), n = 3000, P = new Float32Array(n * 3), R = new Float32Array(n);
  for (let i = 0; i < n; i++) { P[3 * i] = (r() - 0.5) * 16; P[3 * i + 1] = r() * 6; P[3 * i + 2] = (r() - 0.5) * 16; R[i] = 0.05 + r() * 0.25; }
  const src = pointsSource({ positions: P, radii: R, cell: 0.5 });
  let hits = 0;
  for (let k = 0; k < 2000; k++) {
    const o = { x: (r() - 0.5) * 20, y: r() * 8 - 1, z: (r() - 0.5) * 20 }, [dx, dy, dz] = unit(r() - 0.5, r() - 0.5, r() - 0.5), d = { x: dx, y: dy, z: dz }, tMax = 4 + r() * 20;
    let best = Infinity;
    for (let i = 0; i < n; i++) {
      const ax = P[3 * i] - o.x, ay = P[3 * i + 1] - o.y, az = P[3 * i + 2] - o.z, along = ax * dx + ay * dy + az * dz; if (along < 0) continue;
      const off2 = ax * ax + ay * ay + az * az - along * along; if (off2 > R[i] * R[i]) continue;
      best = Math.min(best, Math.max(along - Math.sqrt(R[i] * R[i] - off2), 0));
    }
    const got = src.ray(o, d, tMax), want = best <= tMax ? best : null;
    if (want == null) { assert.equal(got, null, `ray ${k}`); continue; }
    hits++;
    assert.ok(got && Math.abs(got.t - want) < 1e-9, `ray ${k}: ${got?.t} vs ${want}`);
  }
  assert.ok(hits > 300, `${hits} hits`);
});

test('a height field is found to a millimetre, with its slope as the normal', () => {
  const ground = (x, z) => 0.3 * x - 0.2 * z + 1;                       // a tilted plane: the answer is known
  const src = heightSource({ heightAt: ground }), r = rng(9);
  for (let k = 0; k < 200; k++) {
    const o = { x: (r() - 0.5) * 10, y: 6 + r() * 3, z: (r() - 0.5) * 10 }, [dx, dy, dz] = unit(r() - 0.5, -0.4 - r(), r() - 0.5), d = { x: dx, y: dy, z: dz };
    const t = (ground(o.x, o.z) - o.y) / (dy - 0.3 * dx + 0.2 * dz), h = src.ray(o, d, 100);
    assert.ok(h && Math.abs(h.t - t) < 1e-3, `ray ${k}: ${h?.t} vs ${t}`);
    const n = unit(-0.3, 1, 0.2); h.normal.forEach((v, i) => assert.ok(Math.abs(v - n[i]) < 1e-6));
  }
  assert.equal(src.ray({ x: 0, y: 10, z: 0 }, { x: 0, y: -1, z: 0 }, 5), null, 'not within the limit');
  // the plane source: only seen from above, only inside its outline
  const pond = planeSource({ y: 0, inside: (x, z) => x * x + z * z < 1 });
  assert.ok(Math.abs(pond.ray({ x: 0, y: 1, z: 0 }, { x: 0, y: -1, z: 0 }, 5).t - 1) < 1e-12);
  assert.equal(pond.ray({ x: 0, y: -1, z: 0 }, { x: 0, y: 1, z: 0 }, 5), null, 'from below');
  assert.equal(pond.ray({ x: 3, y: 1, z: 0 }, { x: 0, y: -1, z: 0 }, 5), null, 'outside');
  const c = createCollider(); c.add('a', boxTris(0, 0, 0, 1, 1, 1), null, { flags: SOLID }); c.buildNow();
  assert.equal(colliderSource(c).ray({ x: 0.5, y: 5, z: 0.5 }, { x: 0, y: -1, z: 0 }, 10), null, 'a ray-picker leaves out sets rays do not hit');
});
