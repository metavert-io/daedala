// kit.hull: a ship's hull from its principal dimensions. Known answers: the block coefficient below the waterline is the
// one asked for (the lines' own sections, and the mesh's volume clipped at the waterline within the faceting); the mesh is
// closed and faces outward, the keel at -draft and the deck at depth - draft amidships, inside length x beam; the deck's
// prism cuts a sunken deck with bulwarks (a boolean that stays closed and manifold); bow and stern shapes do what they say.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stats } from '../../src/index.js';
import { hull, hullLines, hullDeck } from '../../src/geo/kit.js';
import { runOp, mesh } from './shapes.js';

// signed volume of a closed kit mesh, and the part of it below y = 0 (each triangle clipped to y <= 0; the cut's own cap
// lies in the plane through the origin, so it adds nothing to the sum of tetrahedra from the origin)
const tet = (a, b, c) => (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
function volumes(m) {
  let all = 0, below = 0;
  const clip = tri => { const out = []; for (let k = 0; k < 3; k++) { const p = tri[k], q = tri[(k + 1) % 3]; if (p[1] <= 0) out.push(p); if ((p[1] <= 0) !== (q[1] <= 0)) { const t = p[1] / (p[1] - q[1]); out.push([p[0] + (q[0] - p[0]) * t, 0, p[2] + (q[2] - p[2]) * t]); } } return out; };
  for (const f of m.F) for (let k = 1; k + 1 < f.v.length; k++) {
    const tri = [m.P[f.v[0]], m.P[f.v[k]], m.P[f.v[k + 1]]]; all += tet(...tri);
    const c = clip(tri); for (let j = 1; j + 1 < c.length; j++) below += tet(c[0], c[j], c[j + 1]);
  }
  return { all, below };
}
function openEdges(m) {
  const e = new Map();
  for (const f of m.F) for (let k = 0; k < f.v.length; k++) { const a = f.v[k], b = f.v[(k + 1) % f.v.length]; if (a === b) continue; const key = `${b},${a}`; if (e.has(key)) { e.set(key, e.get(key) - 1); if (!e.get(key)) e.delete(key); } else e.set(`${a},${b}`, (e.get(`${a},${b}`) ?? 0) + 1); }
  return e.size;
}
const toGeo = m => { const P = m.P.flat(), polys = m.F.map(f => f.v); return mesh(P, polys); };

const SHIPS = [
  { name: 'cog', length: 20, beam: 6.5, depth: 3.6, draft: 2, cb: 0.48, sheer: [1.6, 1.4], tumblehome: 0.06, bow: { run: 0.16, curve: 0.8 }, stern: { kind: 'pointed', run: 0.1 } },
  { name: 'brig', length: 30, beam: 8, depth: 4.6, draft: 3.2, cb: 0.55, sheer: [1.0, 1.3], bow: { run: 0.12, curve: 1.2 }, stern: { kind: 'round' } },
  { name: 'steamer', length: 80, beam: 11, depth: 7, draft: 5.5, cb: 0.7, sheer: [0.6, 1.2], bow: { run: 0.03 }, stern: { kind: 'round', rise: 0.3 } },
  { name: 'container', length: 180, beam: 28, depth: 15, draft: 9.5, cb: 0.8, sheer: [0, 0.8], deadrise: 0, bow: { run: 0.04 }, stern: { kind: 'transom', rise: 0.15, width: 0.8 } },
];

test('hull: the block coefficient asked for, from the lines and from the mesh clipped at the waterline', () => {
  for (const s of SHIPS) {
    const lines = hullLines(s);
    assert.ok(Math.abs(lines.cb - s.cb) < 0.01, `${s.name}: cb ${lines.cb.toFixed(3)} asked ${s.cb}`);
    const m = hull(s), v = volumes(m);
    assert.ok(Math.abs(v.below / lines.volume - 1) < 0.04, `${s.name}: mesh ${v.below.toFixed(1)} m^3 against the lines' ${lines.volume.toFixed(1)}`);
    assert.ok(Math.abs(lines.displacement - lines.volume * 1.025) < 1e-9);
    assert.ok(lines.waterplane > 0.5 * s.length * s.beam && lines.waterplane < s.length * s.beam, `${s.name}: waterplane ${lines.waterplane}`);
  }
  // from a yacht's to a bulk carrier's fullness on one plain hull
  for (const cb of [0.35, 0.45, 0.55, 0.65, 0.75, 0.8]) { const l = hullLines({ length: 40, beam: 8, draft: 3, depth: 5, cb }); assert.ok(Math.abs(l.cb - cb) < 0.005, `cb ${cb}: ${l.cb}`); }
});

test('hull: closed, outward, keel at -draft, deck at depth - draft amidships, within length and beam', () => {
  for (const s of SHIPS) {
    const m = hull(s), b = m.bbox(), v = volumes(m);
    assert.equal(openEdges(m), 0, `${s.name}: open edges`);
    assert.ok(v.all > 0, `${s.name}: faces outward`);
    assert.ok(Math.abs(b.min[1] + s.draft) < 1e-6, `${s.name}: keel ${b.min[1]}`);
    assert.ok(Math.abs(m.lines.deckAt(0) - (s.depth - s.draft)) < 1e-6, `${s.name}: deck amidships`);
    assert.ok(b.max[1] <= s.depth - s.draft + Math.max(...s.sheer) + 1e-6);
    assert.ok(b.min[0] >= -s.length / 2 - 1e-6 && b.max[0] <= s.length / 2 + 1e-6, `${s.name}: length`);
    assert.ok(b.max[2] <= s.beam / 2 + 1e-6 && b.min[2] >= -s.beam / 2 - 1e-6, `${s.name}: beam ${b.max[2]}`);
    // the deck is its own material, flat across: every deck face's points at the deck's height there
    const deck = m.F.filter(f => f.mat === 'deck'); assert.ok(deck.length > 10);
    for (const f of deck) for (const i of f.v) assert.ok(Math.abs(m.P[i][1] - m.lines.deckAt(m.P[i][0])) < 1e-6);
  }
});

test('hull: bow and stern shapes: a raked stem leans forward, a transom is wide at the stern, a double-ender comes to a point', () => {
  const raked = hullLines({ length: 40, beam: 8, draft: 3, depth: 5, bow: { run: 0.15 } }), plumb = hullLines({ length: 40, beam: 8, draft: 3, depth: 5, bow: { run: 0.02 } });
  // where the keel leaves -draft: far aft of the stem with a rake, at the stem when plumb
  assert.ok(raked.keelAt(20 - 40 * 0.1) > -3 + 0.5 && plumb.keelAt(20 - 40 * 0.1) === -3);
  const tr = hullLines({ length: 40, beam: 8, draft: 3, depth: 5, stern: { kind: 'transom', width: 0.7 } }), pt = hullLines({ length: 40, beam: 8, draft: 3, depth: 5, stern: { kind: 'pointed' } });
  assert.ok(Math.abs(tr.deckHalf(-20) - 4 * 0.7) < 1e-6 && pt.deckHalf(-20) < 0.1);
  // the sheer raises the deck at the ends
  const sh = hullLines({ length: 40, beam: 8, draft: 3, depth: 5, sheer: [2, 1] });
  assert.ok(Math.abs(sh.deckAt(-20) - (2 + 2)) < 1e-6 && Math.abs(sh.deckAt(20) - (2 + 1)) < 1e-6 && Math.abs(sh.deckAt(0) - 2) < 1e-6);
});

test('hull minus its deck prism: a sunken deck inside bulwarks, closed and manifold', async () => {
  const s = SHIPS[1], h = hull(s), well = hullDeck(h.lines, { inset: 0.25, from: -1.0, to: 3 });
  assert.equal(openEdges(well), 0); assert.ok(volumes(well).all > 0);
  const g = await runOp('boolean', [toGeo(h), toGeo(well)], { operation: 'difference' });
  const m = stats(g).mesh; assert.equal(m.openEdges, 0); assert.equal(m.nonManifoldEdges, 0);
  const vh = volumes(h).all, removed = vh - g.detail.boolean.volume;
  // what the well takes: about the deck's area inside the bulwarks times their height (1 m)
  let area = 0; for (let i = 0; i < 200; i++) { const x = -s.length / 2 + (i + 0.5) / 200 * s.length; area += 2 * Math.max(0, h.lines.deckHalf(x) - 0.25) * s.length / 200; }
  assert.ok(Math.abs(removed / area - 1) < 0.05, `removed ${removed.toFixed(1)} m^3 against ${area.toFixed(1)}`);
});
