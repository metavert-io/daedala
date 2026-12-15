// The MCP server's typed tools (daedala_catalog, daedala_inspect, daedala_render, daedala_test): every argument checked for
// its type, range and length before anything runs, from the limits the command line holds to (RENDER_RANGES,
// RENDER_LIMITS, the catalog's kinds); then run as daedala_run runs them, every path held to the root, every node name to
// the graph. daedala_run's own fields are checked the same way.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { call, toolsFor } from '../../src/cli/mcp.js';
import { getGpu, closeGpu } from '../../src/index.js';
import { RENDER_RANGES } from '../../src/render/render.js';
import { RENDER_LIMITS } from '../../src/geo/limits.js';
import { tempDir, trusted } from './helpers.js';

let gpuReason = null;
try { await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
after(closeGpu);

function project() {
  const dir = tempDir();
  mkdirSync(join(dir, 'scenes'), { recursive: true });
  writeFileSync(join(dir, 'daedala.json'), JSON.stringify({ name: 'typed', scenes: ['scenes/*.ts'] }));
  writeFileSync(join(dir, 'scenes', 's.ts'), `import { graph } from 'daedala';
export default graph('s', g => {
  const b = g.box('b', {});
  g.generate('parts', { code: () => ({ P: [0, 0, 0, 1, 0, 0, 1, 1, 0, 3, 0, 0, 4, 0, 0, 4, 1, 0], polys: [[0, 1, 2], [3, 4, 5]], primAttribs: { mat: { type: 'str', data: ['iron', 'oak'] } } }) });
  g.assert('eight', b, { expect: 'points == 8' });
});
`);
  return trusted(dir);
}
const who = { source: 'mcp' };

test('the typed tools list their arguments with the limits the command line holds to', async () => {
  const dir = project();
  // (the schemas, as tools/list sends them)
  const listed = toolsFor(dir);
  const render = listed.find(t => t.name === 'daedala_render').inputSchema;
  assert.equal(render.additionalProperties, false);
  assert.deepEqual(render.required, ['scene', 'node']);
  assert.deepEqual([render.properties.fov.minimum, render.properties.fov.maximum], RENDER_RANGES.fov);
  assert.deepEqual([render.properties.checker.minimum, render.properties.checker.maximum], RENDER_RANGES.checker);
  assert.equal(render.properties.frame.maximum, RENDER_RANGES.frame);
  assert.match(render.properties.frames.pattern, new RegExp(`\\{0,${RENDER_LIMITS.frames - 1}\\}`));
  assert.match(render.properties.node.pattern, new RegExp(`\\{0,${RENDER_LIMITS.nodes - 1}\\}`));
  assert.deepEqual(listed.map(t => t.name), ['daedala_find', 'daedala_describe', 'daedala_catalog', 'daedala_inspect', 'daedala_render', 'daedala_test', 'daedala_run']);
});

test('every typed argument is checked for type, range and length before anything runs', async () => {
  const dir = project(), scene = join(dir, 'scenes', 's.ts'), ctx = { root: dir, cwd: dir };
  const refused = async (tool, a, code = 'usage') => { const r = await call(tool, a, who, ctx); assert.equal(r.code, 2, `${tool} ${JSON.stringify(a).slice(0, 120)}: ${JSON.stringify(r.result).slice(0, 200)}`); assert.equal(r.result.error.code, code, JSON.stringify(r.result.error)); return r.result.error; };
  // types
  await refused('daedala_render', { scene, node: 3 });
  await refused('daedala_render', { scene: ['a'], node: 'b' });
  await refused('daedala_render', { scene, node: 'b', fov: '40' });
  await refused('daedala_render', { scene, node: 'b', wireframe: 'yes' });
  await refused('daedala_render', { scene, node: 'b', frame: 1.5 });
  await refused('daedala_inspect', { scene, node: 'b', set: [1] });
  await refused('daedala_catalog', { kind: 'thing' });
  // ranges, from the command line's own
  await refused('daedala_render', { scene, node: 'b', fov: RENDER_RANGES.fov[1] + 1 });
  await refused('daedala_render', { scene, node: 'b', checker: 0 });
  await refused('daedala_render', { scene, node: 'b', frame: RENDER_RANGES.frame + 1 });
  // lengths and shapes
  await refused('daedala_render', { scene: 'x'.repeat(4097), node: 'b' });
  await refused('daedala_render', { scene, node: 'b'.repeat(300) });
  await refused('daedala_render', { scene, node: 'b;rm' });
  await refused('daedala_render', { scene, node: Array.from({ length: RENDER_LIMITS.nodes + 1 }, () => 'b').join(',') });
  await refused('daedala_render', { scene, node: 'b', frames: Array.from({ length: RENDER_LIMITS.frames + 1 }, (_, i) => i).join(',') });
  await refused('daedala_render', { scene, node: 'b', cam: '1,2,3,--out,x' });
  await refused('daedala_render', { scene, node: 'b', clip: 'y<1 --json' });
  await refused('daedala_render', { scene, node: 'b', size: '960x640x2' });
  await refused('daedala_render', { scene, node: 'b', color: 'not an attribute' });
  await refused('daedala_inspect', { scene, node: 'b', by: '--out' });
  await refused('daedala_catalog', { words: 'w'.repeat(1025) });
  await refused('daedala_inspect', { scene, node: 'b', set: Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`p${i}`, 1])) });
  await refused('daedala_inspect', { scene, node: 'b', set: { '--json': 1 } });
  await refused('daedala_inspect', { scene, node: 'b', set: { big: 'x'.repeat(70000) } });
  // what is needed, what is not an argument here, and what goes together
  await refused('daedala_render', { node: 'b' });
  await refused('daedala_test', { scene, args: ['--allow-loose'] });
  await refused('daedala_render', { scene, node: 'b', auditHit: true, cam: '1,1,1,0,0,0' });
  // the pixels a render would draw in all: over RENDER_LIMITS before anything cooks
  const big = await refused('daedala_render', { scene, node: 'b,parts', size: '4096x4096', frames: '0,1,2' }, 'over_limit');
  assert.match(big.message, /RENDER_LIMITS/);
  await refused('daedala_render', { scene, node: 'b', size: '9000x10' }, 'over_limit');
  // daedala_run's own fields, the same
  const run = async a => (await call('daedala_run', a, who, ctx)).result.error?.code;
  assert.equal(await run({ action: 'render', scene, node: 'b', fov: 1000 }), 'usage');
  assert.equal(await run({ action: 'render', scene, node: 'b', size: 960 }), 'usage');
  assert.equal(await run({ action: 'render', scene, node: 'b', size: '9000x9000' }), 'over_limit');
  assert.equal(await run({ action: 'inspect', scene, node: 'b', args: Array.from({ length: 300 }, () => 'x') }), 'usage');
});

test('the typed tools run as the command line does: catalog with signatures, inspect by a prim attribute, test', async () => {
  const dir = project(), scene = join(dir, 'scenes', 's.ts'), ctx = { root: dir, cwd: dir };
  const cat = await call('daedala_catalog', { words: 'collide' }, who, ctx);
  assert.equal(cat.code, 0, JSON.stringify(cat.result).slice(0, 300));
  const entry = cat.result.entry ?? cat.result.entries.find(e => e.name === 'collide');
  assert.ok(entry.details.signatures.some(s => s.name === 'STEP'), 'every name of collide\'s flags');
  assert.ok(entry.details.signatures.find(s => s.name === 'createCollider').params.includes('leaf'));
  const listed = await call('daedala_catalog', { kind: 'module', category: 'page tools' }, who, ctx);
  assert.equal(listed.code, 0);
  assert.ok(listed.result.entries.every(e => e.kind === 'module'));
  const ins = await call('daedala_inspect', { scene, node: 'parts', by: 'mat' }, who, ctx);
  assert.equal(ins.code, 0, JSON.stringify(ins.result));
  assert.deepEqual(ins.result.stats.groups.items.map(x => x.key).sort(), ['iron', 'oak']);
  const unknown = await call('daedala_inspect', { scene, node: 'bb' }, who, ctx);
  assert.equal(unknown.result.error.code, 'unknown_node', 'a node name is checked against the graph');
  const tst = await call('daedala_test', { scene }, who, ctx);
  assert.equal(tst.code, 0);
  assert.equal(tst.result.passed, 1);
});

test('the typed tools keep every path inside the root', async () => {
  const dir = project(), outside = tempDir(), scene = join(dir, 'scenes', 's.ts'), ctx = { root: dir, cwd: dir };
  writeFileSync(join(outside, 'evil.ts'), "import { graph } from 'daedala'; export default graph('e', g => { g.box('b', {}); });\n");
  for (const [tool, a] of [['daedala_inspect', { scene: join(outside, 'evil.ts'), node: 'b' }], ['daedala_render', { scene: join(outside, 'evil.ts'), node: 'b' }], ['daedala_render', { scene, node: 'b', out: join(outside, 'x.png') }], ['daedala_render', { scene, node: 'b', out: dir }], ['daedala_test', { scene: outside }], ['daedala_catalog', { project: outside }]]) {
    const r = await call(tool, a, who, ctx);
    assert.equal(r.result.ok, false, `${tool} ${JSON.stringify(a)}`);
    assert.equal(r.result.error.code, 'outside_root', `${tool}: ${JSON.stringify(r.result.error)}`);
  }
  assert.equal(existsSync(join(outside, 'x.png')), false);
});

test('daedala_render draws inside the root (several nodes, a clip, axes)', { skip: gpuReason ?? false }, async () => {
  const dir = project(), scene = join(dir, 'scenes', 's.ts'), ctx = { root: dir, cwd: dir };
  const r = await call('daedala_render', { scene, node: 'b,parts', size: '120x80', clip: 'y<0.25', axes: true, wireframe: true, out: join(dir, 'out', 'two.png'), force: true }, who, ctx);
  assert.equal(r.code, 0, JSON.stringify(r.result));
  assert.deepEqual(r.result.nodes, ['b', 'parts']);
  assert.ok(existsSync(join(dir, 'out', 'two.png')));
  assert.deepEqual([r.result.width, r.result.height], [120, 80]);
});
