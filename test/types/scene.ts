// Type-checked by test/unit/types.test.js (tsc -p test/types): a scene that uses 'daedala' as a project would, with the
// mistakes the generated op types catch marked @ts-expect-error (tsc fails if any of them stops being an error).
import { graph, cook, loadGraph, DaedalaError, definePlugin } from 'daedala';
import type { HeightfieldSettings, NodeRef } from 'daedala';

export default graph('typed', g => {
  const ground = g.heightfield('ground', { size: [20, 20], dx: 0.1, layers: { height: '0.6 * exp(-(x * x + z * z) / 20) - 0.15' } });
  const rain = g.shallow('rain', ground, { seconds: 120, rain: 60, manning: 0.03 });
  g.assert('water_kept', rain, { expect: 'approx(detail.shallow.inflow, detail.shallow.volume - detail.shallow.volume0, 1e-3)' });
  const grid = g.grid('grid', { size: [4, 4], rows: 8, cols: 8 });
  const lumps = g.op('noise', 'lumps', grid, { amplitude: 0.2, seed: 3 });
  const rocks = g.copytopoints('rocks', [g.sphere('rock', { radius: 0.2 }), g.scatter('spots', lumps, { count: 10 })], { align: 'none' });
  const wind = g.param('wind', { type: 'number', default: 4, min: 0, max: 30 });
  g.wrangle('sizes', rocks, { writes: { pscale: 'f32' }, params: { wind }, code: ({ n, pscale }: any) => { for (let i = 0; i < n; i++) pscale[i] = 1; } });
  g.op('contours:terrace', 'steps', ground, { step: 0.5 });   // a plugin's op: its settings are checked when the graph is built
  const settings: HeightfieldSettings = { size: [2, 2] };
  g.heightfield('small', settings);
  g.output(rain, 'rocks');

  // @ts-expect-error: heightfield needs its size
  g.heightfield('no_size', { dx: 0.1 });
  // @ts-expect-error: there is no setting 'amplitde' (misspelt)
  g.noise('typo', grid, { amplitde: 0.2 });
  // @ts-expect-error: rows is a number
  g.grid('bad_rows', { rows: '8' });
  // @ts-expect-error: order is 1 or 2
  g.shallow('bad_order', ground, { order: 3 });
  // @ts-expect-error: size is numbers
  g.op('grid', 'bad_size', null, { size: ['1', '2'] });
  // @ts-expect-error: g.op checks a core op's settings too
  g.op('grid', 'bad_setting', null, { colums: 3 });
  // @ts-expect-error: shallow takes an input
  g.shallow('no_input', { seconds: 1 });
});

export async function script(): Promise<void> {
  const g = await loadGraph('scenes/typed.ts');
  const r = await cook(g, { targets: ['rain'], force: false });
  const first: number = r.nodes[0].ms;
  try { await cook(g); } catch (e) { if (e instanceof DaedalaError) console.log(e.code, e.hint, first); }
  const n: NodeRef | undefined = undefined;
  void n;
}

export const plugin = definePlugin({ name: 'contours', version: '0.1.0', ops: [] });
