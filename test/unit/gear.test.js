// gear: climbing hardware models (src/geo/gear.js), generic and sized like the real things.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gearArrays, gearMesh, chainLinks, GEAR_KINDS } from '../../src/geo/gear.js';
import { graph, cook } from '../../src/index.js';
import { tempDir } from './helpers.js';

const MATS = ['steel', 'steelOld', 'alu', 'aluRed', 'aluBlue', 'aluGold', 'sling', 'slingRed', 'cord', 'cable', 'cane', 'flag', 'hole', 'stone'];
// the size each should come to (the largest extent, m): a bolt's hanger a few cm, a picket 60 cm, a wand 1.75 m...
const SIZE = { bolt: [0.03, 0.06], piton: [0.1, 0.16], screw: [0.15, 0.2], vthread: [0.2, 0.35], picket: [0.55, 0.7], deadman: [0.9, 1.2], wand: [1.6, 1.9], cairn: [0.4, 1.2], quickdraw: [0.22, 0.32], sling: [0.35, 0.5], carabiner: [0.09, 0.11], link: [0.03, 0.04], ring: [0.05, 0.07] };

test('every piece builds as finite triangles in known materials, at its real size, with a clip point', () => {
  for (const kind of GEAR_KINDS) {
    const a = gearArrays(kind, { seed: 1 });
    assert.ok(a.index.length > 30 && a.index.length % 3 === 0, kind);
    assert.ok(a.position.every(Number.isFinite) && a.normal.every(Number.isFinite), `${kind}: finite`);
    assert.equal(a.groups.reduce((s, g) => s + g.count, 0), a.index.length, `${kind}: groups cover every triangle`);
    for (const g of a.groups) assert.ok(MATS.includes(g.mat), `${kind}: material ${g.mat}`);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < a.position.length; i += 3) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], a.position[i + c]); hi[c] = Math.max(hi[c], a.position[i + c]); }
    const size = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    assert.ok(size >= SIZE[kind][0] && size <= SIZE[kind][1], `${kind} is ${size.toFixed(3)} m`);
    assert.equal(a.clip.length, 3);
  }
});

test('pieces in rock and ice go into it: a bolt\'s stud, a piton\'s blade and a screw\'s tube below the surface', () => {
  const below = kind => { const m = gearMesh(kind); return Math.min(...m.P.map(p => p[1])); };
  assert.ok(below('piton') < -0.08, 'a piton\'s blade in the crack');
  assert.ok(below('screw') < -0.12, 'a screw\'s tube in the ice');
  assert.ok(below('picket') < -0.45, 'a picket driven in to 12 cm');
  assert.ok(below('deadman') < -0.4, 'a deadman buried');
});

test('a chain hangs in links between two points, alternate links turned', () => {
  const L = chainLinks([0, 0, 0], [0.3, 0, 0], { sag: 0.03 });
  assert.ok(L.length >= 10);
  assert.ok(Math.min(...L.map(l => l.at[1])) < -0.02, 'it sags');
  assert.notEqual(L[0].twist, L[1].twist);
});

test('kit.gear in generate', async () => {
  const { values } = await cook(graph('t', g => g.generate('b', { code: ({ kit }) => kit.gear('screw') })), { cacheDir: tempDir() });
  assert.ok(values.get('b').primCount > 100);
});
