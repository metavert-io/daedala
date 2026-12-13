// The desert's loose stones, for the page to scatter round the temple: eight shapes from the stone op (pebbles, boulders,
// flat and blocky stones, each a metre across, chipped and weathered), thinned with reduce to a couple of hundred
// triangles each, since the page draws hundreds of them.
//
//   daedala test scenes/field.ts
//   daedala render scenes/field.ts field_stones --view persp
import { graph } from 'daedala';

export const FIELD_KINDS = [4, 4, 4, 0, 0, 2, 2, 5];   // pebble, boulder, flat, block (the stone op's kinds)

export function buildFieldStones(g: any) {
  return g.once('field', () => {
    const plan = g.points('field_plan', { positions: FIELD_KINDS.map((_, i) => [i * 2, 0, 0]), attribs: { kind: FIELD_KINDS, size: FIELD_KINDS.map(() => 1), seed: FIELD_KINDS.map((_, i) => 11 + i * 7), squash: FIELD_KINDS.map((k, i) => (k === 2 ? 0.7 : 0.8 + 0.05 * (i % 3))) } });
    const rocks = g.stone('field_rocks', plan, { density: 600, chips: 12, splits: 4 });
    const stones = g.reduce('field_stones', rocks, { triangles: 240 * FIELD_KINDS.length });
    return { stones };
  });
}

export default graph('field', g => {
  const { stones } = buildFieldStones(g);
  g.assert('field_light', stones, { expect: [`prims < ${300 * FIELD_KINDS.length}`, 'bbox.size.y < 1.2', `bbox.size.x > ${2 * (FIELD_KINDS.length - 1)}`], values: ['prims', 'points', 'bbox.size'] });
  g.output(stones);
});
