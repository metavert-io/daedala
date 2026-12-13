// Params: g.param's value from --set, the project's params file or its default, checked; daedala params (list, set,
// unset); a changed value re-cooks what it feeds; a long-lived process builds the scene again when params change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, rejectsWith, trusted } from './helpers.js';
import { graph, loadGraph, setParamOverrides } from '../../src/index.js';
import { capture } from '../../src/cli/main.js';
import { readSnapshot } from '../../src/project/snapshots.js';

const SCENE = `import { graph } from 'daedala';
export default graph('p', g => {
  const h = g.param('height', { type: 'number', default: 2, min: 0.5, max: 10, step: 0.5, doc: 'Box height, m' });
  const look = g.param('look', { type: 'enum', options: ['calm', 'storm'], default: 'calm' });
  const b = g.box('b', { size: [1, h, 1] });
  g.assert('h', b, { expect: 'bbox.size.y > 0', values: ['bbox.size.y'] });
  g.output(b);
});
`;
function project(params) {
  const dir = tempDir();
  mkdirSync(join(dir, 'scenes'));
  writeFileSync(join(dir, 'daedala.json'), JSON.stringify({ name: 'paramtest' }));
  writeFileSync(join(dir, 'scenes', 'p.ts'), SCENE);
  if (params) writeFileSync(join(dir, 'daedala.params.json'), JSON.stringify(params));
  return trusted(dir);
}

test('a param is its default, else the params file, else --set; each checked against its type and range', async () => {
  const d1 = project();
  const g1 = await loadGraph(join(d1, 'scenes', 'p.ts'));
  assert.deepEqual(g1.node('b').settings.size, [1, 2, 1]);
  assert.equal(g1.params.get('height').from, 'default'); assert.equal(g1.params.get('height').step, 0.5);
  const d2 = project({ height: 3.5 });
  const g2 = await loadGraph(join(d2, 'scenes', 'p.ts'));
  assert.deepEqual(g2.node('b').settings.size, [1, 3.5, 1]); assert.equal(g2.params.get('height').from, 'file');
  const r = await capture(['graph', join(d2, 'scenes', 'p.ts'), '--set', 'height=4', '--set', 'look=storm']);
  assert.equal(r.code, 0);
  assert.deepEqual(r.result.nodes[0].settings.size, [1, 4, 1]);
  assert.deepEqual(r.result.params.map(p => [p.name, p.value, p.from]), [['height', 4, 'set'], ['look', 'storm', 'set']]);
  const bad = await capture(['graph', join(d2, 'scenes', 'p.ts'), '--set', 'height=40']);
  assert.equal(bad.result.error.code, 'bad_param'); assert.match(bad.result.error.message, /at most 10/);
  assert.equal((await capture(['graph', join(d2, 'scenes', 'p.ts'), '--set', 'look=windy'])).result.error.code, 'bad_param');
  assert.equal((await capture(['graph', join(d2, 'scenes', 'p.ts'), '--set', 'height'])).code, 2);
});

test('declaring a param wrongly is an error that says how', async () => {
  for (const spec of [{ type: 'number' }, { type: 'colour', default: 1 }, { type: 'enum', default: 'a' }, { default: 1, range: 3 }]) {
    await rejectsWith('bad_param', () => graph('x', g => { g.param('p', spec); g.box('b', {}); }));
  }
  await rejectsWith('bad_param', () => graph('x', g => { g.param('a b', { default: 1 }); }));
  setParamOverrides({ q: 'yes' });
  try { await rejectsWith('bad_param', () => graph('x', g => { g.param('q', { type: 'bool', default: false }); })); } finally { setParamOverrides({}); }
  setParamOverrides({ q: 'true', n: '7', s: 12 });
  try {
    const g = graph('x', gg => { gg.box('b', { size: [gg.param('n', { default: 1 }), 1, 1] }); gg.param('q', { default: false }); gg.param('s', { default: 'x' }); });
    assert.deepEqual([...g.params].map(([k, p]) => [k, p.value]), [['n', 7], ['q', true], ['s', '12']]);
  } finally { setParamOverrides({}); }
});

test('daedala params lists what the scenes declare; set and unset write the file; the cook follows', async () => {
  const dir = project({ stray: 1 });
  const l = (await capture(['params', '--project', dir])).result;
  assert.deepEqual(l.params.map(p => p.name), ['height', 'look']);
  assert.deepEqual(l.params[0].graphs, ['p']); assert.equal(l.params[0].doc, 'Box height, m'); assert.deepEqual(l.undeclared, ['stray']);
  const s = (await capture(['params', 'set', 'height=6', 'look=storm', '--project', dir])).result;
  assert.deepEqual(s.values, { height: 6, look: 'storm', stray: 1 });
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'daedala.params.json'), 'utf8')), { height: 6, look: 'storm', stray: 1 });
  assert.deepEqual((await capture(['params', 'unset', 'stray', '--project', dir])).result.values, { height: 6, look: 'storm' });
  // the same process (as the MCP server and the console are) builds the scene again with the new value, and re-cooks
  const c = (await capture(['cook', join(dir, 'scenes', 'p.ts')])).result;
  assert.equal(c.cooked, 1);
  const t = (await capture(['test', join(dir, 'scenes', 'p.ts')])).result;
  assert.equal(t.results[0].values['bbox.size.y'], 6);
  const snap = readSnapshot(join(dir, '.daedala'), 'p');
  assert.deepEqual(snap.params.map(p => [p.name, p.value, p.from]), [['height', 6, 'file'], ['look', 'storm', 'file']]);
  await capture(['params', 'set', 'height=7', '--project', dir]);
  const c2 = (await capture(['cook', join(dir, 'scenes', 'p.ts')])).result;
  assert.equal(c2.cooked, 1, 'a new value re-cooks the node it feeds');
  const c3 = (await capture(['cook', join(dir, 'scenes', 'p.ts')])).result;
  assert.equal(c3.cooked, 0, 'and the same value again comes from the cache');
  const hist = readSnapshot(join(dir, '.daedala'), 'p').history;
  assert.deepEqual(hist[0].changed.map(x => [x.node, x.why, x.settings]), [['b', 'settings', ['size']], ['h', 'inputs', undefined]]);
  writeFileSync(join(dir, 'daedala.params.json'), '[1, 2]');
  assert.equal((await capture(['cook', join(dir, 'scenes', 'p.ts')])).result.error.code, 'bad_params_file');
});
