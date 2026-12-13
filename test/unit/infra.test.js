// Bridges, rail and tunnels: the bridge by span and age, the suspension cable's parabola, rails within their gradient.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bridgeType, cableY, cableLength, addBridge, addTrack, addQuay } from '../../src/city/infra.js';
import { leastCostRoute, profile, bilinear } from '../../src/city/route.js';
import { MeshBuilder } from '../../src/city/mesh.js';

test('bridges by span and age: masonry arches early, then iron arches or suspension, then beams or suspension', () => {
  assert.equal(bridgeType(60, 1300), 'masonry'); assert.equal(bridgeType(120, 1880), 'arch'); assert.equal(bridgeType(400, 1900), 'suspension');
  assert.equal(bridgeType(90, 1990), 'beam'); assert.equal(bridgeType(600, 1990), 'suspension');
});

test('suspension cable: a parabola through both tower tops, sagging exactly at mid-span; its length matches the integral', () => {
  const L = 400, top = 60, sag = 40;
  assert.equal(cableY(0, L, top, sag), top); assert.equal(cableY(L, L, top, sag), top); assert.equal(cableY(L / 2, L, top, sag), top - sag);
  let len = 0; const n = 200000; for (let i = 0; i < n; i++) { const x0 = L * i / n, x1 = L * (i + 1) / n; len += Math.hypot(x1 - x0, cableY(x1, L, top, sag) - cableY(x0, L, top, sag)); }
  assert.ok(Math.abs(cableLength(L, sag) - len) < 1e-4, `${cableLength(L, sag)} vs ${len}`);
});

test('a bridge stands on the river bed: its deck where asked, its piers down to the ground, nothing below the bed', () => {
  for (const [type, span] of [['masonry', 90], ['beam', 120], ['arch', 140], ['suspension', 500]]) {
    const deck = Array.from({ length: 41 }, (_, i) => [i * span / 40, 12, 0]), bed = (x) => -4 - 4 * Math.sin(Math.PI * x / span);
    const mb = new MeshBuilder(), r = addBridge(mb, deck, 10, { type, ground: (x) => bed(x) });
    assert.equal(r.type, type);
    const m = mb.arrays(); let ymin = Infinity, ymax = -Infinity;
    for (let i = 1; i < m.position.length; i += 3) { ymin = Math.min(ymin, m.position[i]); ymax = Math.max(ymax, m.position[i]); }
    assert.ok(ymin >= -8 - 2 - 1e-6, `${type}: ${ymin} m, no deeper than the bed's footing`);
    if (type !== 'arch') assert.ok(r.piers >= 1, `${type}: piers`);
    if (type === 'suspension') assert.ok(ymax > 12 + 30, 'towers stand well above the deck');
  }
});

test('rail: a railway over a hill keeps to 2% and tunnels; the track leaves the tunnel out but for two portals', () => {
  const nx = 120, nz = 40, H = { nx, nz, dx: 25, origin: [0, 0], data: new Float32Array(nx * nz) };
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) H.data[k * nx + i] = Math.max(0, 160 - Math.abs(i * 25 - 1500) * 0.35);
  const res = leastCostRoute(H, [10, 500], [2990, 500], { maxGrade: 0.02, steepCost: 3 });
  assert.ok(res.ok);
  const pts = res.points, pr = profile(pts, (x, z) => bilinear(H, x, z), { maxGrade: 0.02, tunnelDepth: 12 });
  assert.ok(pr.maxGrade <= 0.02 + 1e-9, `grade ${pr.maxGrade}`);
  assert.ok(pr.kind.includes(2), 'a tunnel');
  const mb = new MeshBuilder(), t = addTrack(mb, pts.map((p, i) => [p[0], pr.road[i], p[1]]), pr.kind);
  assert.equal(t.portals, 2 * pr.kind.reduce((n, k, i) => n + (k === 2 && pr.kind[i - 1] !== 2 ? 1 : 0), 0));
  const q = new MeshBuilder(); addQuay(q, [[0, 0], [100, 0], [200, 20]], 2.5, { ground: () => -7 }); assert.ok(q.triangleCount > 4);
});
