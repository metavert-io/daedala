// Airfield typologies (buildings.js): hangars by era (timber gable, steel arch, portal) with their doors on the apron side,
// terminals by era (the 1930s tower and cab, the 1950s hall, the 1970s block, the curved-roof hall), piers, control towers
// and multi-storey car parks: each stands inside its lot, as tall as its kind, and the close-up detail takes it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBuildings, detailBuildings, MeshBuilder, pointInPolygon } from '../../src/city/index.js';

const lot = [[0, 0], [140, 0], [140, 90], [0, 90]], front = [[0, 0], [140, 0]], ground = () => 2;
const kinds = [['hangar', { roofKind: 'timber', width: 24, depth: 20 }, [8, 16]], ['hangar', { roofKind: 'arched' }, [14, 22]], ['hangar', { roofKind: 'portal', width: 80, depth: 60 }, [16, 24]],
  ['terminal', { era: '1930' }, [16, 24]], ['terminal', { era: '1955' }, [9, 14]], ['terminal', { era: '1972' }, [14, 20]], ['terminal', { era: '2000' }, [17, 26]],
  ['pier', {}, [7, 11]], ['controltower', { era: '1955' }, [30, 40]], ['controltower', { era: '2000' }, [60, 70]], ['carpark', { storeys: 4 }, [12, 15]]];

test('each stands in its lot, as tall as its kind', () => {
  for (const [type, o, [h0, h1]] of kinds) {
    const mb = new MeshBuilder({ record: true, centredU: true, face: true });
    const r = buildBuildings([{ type, lot, front, born: 1950, ...o }], { ground, mb });
    const top = Math.max(...r.footprints.map(f => f.base + f.height)) - 2;
    assert.ok(top >= h0 && top <= h1, `${type} ${o.era ?? o.roofKind ?? ''} top ${top}`);
    for (const f of r.footprints) for (const p of f.poly) assert.ok(pointInPolygon(p[0], p[1], lot) || Math.min(p[0], p[1], 140 - p[0], 90 - p[1]) > -0.01, `${type} outside its lot`);
    detailBuildings(mb, { signs: 0 });
    assert.ok(mb.arrays().index.length > 0);
  }
});

test('a hangar\'s doors face the apron (the lot\'s front)', () => {
  const r = buildBuildings([{ type: 'hangar', lot, front, born: 1930, roofKind: 'arched' }], { ground, mb: new MeshBuilder() });
  const d = r.marks.find(m => m.kind === 'hangarDoor');
  assert.ok(d && d.a[2] < 10 && d.b[2] < 10, 'the doors along the front edge (z near 0)');
});
