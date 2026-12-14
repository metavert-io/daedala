// Editions keep to themselves. Edition 1 is Daedala 0.1's machine, byte for byte: what edition 2 adds (piece meshes, thin
// sand walls, broken pieces judged where they are, draw in machine.json) waits for edition 2 or a setting that asks. A
// run's interpenetration audit fails every `daedala test` that reads it, cached or not. And each graph's edition is its
// own: fixed when it is built, from its own project (a nested project is never its enclosing one's edition), picked up
// again when daedala.json moves to another, and never set for the whole process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import * as daedala from '../../src/index.js';
import { graph, cook, clearMemo, loadGraph, getGpu, activeSet, setParamOverrides, usePlugins, LATEST_EDITION } from '../../src/index.js';
import { setActiveSet, getCoreSet, isDefaultActive } from '../../src/plugins/set.js';
import { paramsStamp } from '../../src/project/params.js';
import { editionAt, withEdition } from '../../src/project/edition.js';
import { checkOp } from '../../src/plugins/define.js';
import { capture } from '../../src/cli/main.js';
import { tempDir, trusted, rejectsWith } from './helpers.js';

const hasGpu = await (async () => { if (process.env.DAEDALA_NO_GPU) return false; try { await getGpu(); return true; } catch { return false; } })();
const bench = { name: 'bench', kind: 'fixed', at: [0, -0.05, 0], shapes: [{ box: [0.5, 0.05, 0.3] }] };
async function inDir(dir, fn) { const prev = process.cwd(); process.chdir(dir); try { return await fn(); } finally { process.chdir(prev); } }

// ---------------------------------------------------------------- edition 1 as it was
test('edition 1: a body\'s pieces from an input are its hulls, and machine.json carries no meshes or draw for them', async () => {
  const dir = tempDir();
  await inDir(dir, async () => {
    const g = graph('t', gg => {
      const pieces = gg.fracture('pieces', gg.box('block', { size: [0.06, 0.06, 0.06], center: [0, 0.03, 0] }), { count: 5, seed: 3 });
      gg.machine('run', [pieces], { seconds: 0.1, out: 'e1', bodies: [bench, { name: 'block', piecesFrom: 0, breakable: 2 }, { name: 'ball', at: [0.2, 0.02, 0], shapes: [{ sphere: 0.01 }], draw: [{ sphere: 0.01 }] }] });
    }, { edition: 1 });
    await cook(g, { cacheDir: tempDir() });
    const m = JSON.parse(readFileSync(join(dir, 'e1', 'machine.json'), 'utf8'));
    const block = m.bodies.find(b => b.name === 'block'), ball = m.bodies.find(b => b.name === 'ball');
    assert.equal(block.draw, undefined, 'no piece meshes at edition 1');
    assert.equal(block.shapes.length, 5); assert.ok(block.shapes.every(s => s.hull && /^block\.\d+$/.test(s.name)));
    assert.equal(ball.draw, undefined, 'a draw given at edition 1 is not written (machine.json as Daedala 0.1 wrote it)');
    assert.equal(m.contacts, undefined);
  });
  // (asked for, collideAsDrawn: false: draw is written for the page, and the colliders are still the shapes)
  const dir2 = tempDir();
  await inDir(dir2, async () => {
    const g = graph('t', gg => gg.machine('run', [], { collideAsDrawn: false, seconds: 0.1, out: 'e1', bodies: [bench, { name: 'ball', at: [0.2, 0.02, 0], shapes: [{ sphere: 0.01 }], draw: [{ sphere: 0.01 }] }] }), { edition: 1 });
    await cook(g, { cacheDir: tempDir() });
    const m = JSON.parse(readFileSync(join(dir2, 'e1', 'machine.json'), 'utf8'));
    assert.deepEqual(m.bodies.find(b => b.name === 'ball').draw, [{ sphere: 0.01 }]);
  });
});

test('edition 1: sand meets its walls through the grid alone, as Daedala 0.1 did (thin walls wait for contain or a margin)', { skip: hasGpu ? false : 'needs a GPU' }, async () => {
  // a bucket of plates a third of a cell thick: at edition 1 the sand runs through them, with contain (edition 2) it is held
  const bucket = { name: 'bucket', kind: 'dynamic', at: [0, 0.03, 0], mass: 0.3, canSleep: false, material: 'oak', shapes: [
    { box: [0.04, 0.002, 0.04], at: [0, 0, 0] }, { box: [0.002, 0.03, 0.04], at: [-0.04, 0.03, 0] }, { box: [0.002, 0.03, 0.04], at: [0.04, 0.03, 0] },
    { box: [0.04, 0.03, 0.002], at: [0, 0.03, -0.04] }, { box: [0.04, 0.03, 0.002], at: [0, 0.03, 0.04] }] };
  const settings = extra => ({ seconds: 0.6, rate: 600, fps: 60, ...extra, bodies: [{ name: 'floor', kind: 'fixed', at: [0, -0.01, 0], shapes: [{ box: [0.2, 0.01, 0.2] }] }, bucket],
    rules: [{ name: 'go', when: { at: 0 }, do: [{ start: 'sand' }], once: true }],
    sands: [{ name: 'sand', min: [-0.06, 0, -0.06], max: [0.06, 0.16, 0.06], dx: 0.006, floor: 0, fill: [{ body: 'floor', box: [[-0.025, 0.08, -0.025], [0.025, 0.14, 0.025]] }], walls: ['bucket'], measures: [{ name: 'held', body: 'bucket', box: [[-0.04, 0, -0.04], [0.04, 0.06, 0.04]] }], cache: false }] });
  const held = async extra => (await cook(graph('t', g => g.machine('run', [], settings(extra)), { edition: 1 }), { cacheDir: tempDir() })).values.get('run').detail.machine.measures.held.fraction;
  const e1 = await held({}), contained = await held({ contain: true });
  assert.ok(e1 < 0.6, `edition 1 holds ${e1} of it (the grid's nodes only)`);
  assert.ok(contained > 0.95, `contain holds ${contained} of it`);
});

// ---------------------------------------------------------------- the audit's check, cached or not
test('a run whose audit failed fails every test that reads it, cooked or from the cache', async () => {
  const overlap = { audit: { limit: 0.003 }, seconds: 0.05, bodies: [bench, { name: 'a', kind: 'fixed', at: [0, 0.02, 0], shapes: [{ box: [0.02, 0.02, 0.02] }] }, { name: 'b', kind: 'fixed', at: [0.03, 0.02, 0], shapes: [{ box: [0.02, 0.02, 0.02] }] }] };
  const g = graph('t', gg => gg.machine('run', [], overlap)), cacheDir = tempDir();
  const first = await cook(g, { cacheDir, keepGoing: true });
  assert.equal(first.nodes[0].cached, false);
  assert.ok(first.asserts.some(a => a.node === 'run' && a.ok === false), 'cooked: the audit fails');
  clearMemo();
  const again = await cook(g, { cacheDir, keepGoing: true });
  assert.equal(again.nodes[0].cached, 'disk');
  assert.ok(again.asserts.some(a => a.node === 'run' && a.ok === false), 'from the cache: the audit still fails');
  const fromMemory = await cook(g, { cacheDir, keepGoing: true });
  assert.equal(fromMemory.nodes[0].cached, 'memory');
  assert.ok(fromMemory.asserts.some(a => a.node === 'run' && a.ok === false), 'from memory: the audit still fails');
  // and through `daedala test`, twice: the second run reads the cache
  const dir = tempDir();
  writeFileSync(join(dir, 'daedala.json'), JSON.stringify({ name: 'p', edition: 2, scenes: ['scenes/*.ts'] }));
  mkdirSync(join(dir, 'scenes'));
  writeFileSync(join(dir, 'scenes', 'm.ts'), `import { graph } from 'daedala';\nexport default graph('m', g => { const r = g.machine('run', [], ${JSON.stringify({ ...overlap, joined: [] })}); g.assert('ran', r, { expect: 'detail.machine.seconds > 0' }); });\n`);
  trusted(dir);
  for (const k of [1, 2]) { const r = await capture(['test', join(dir, 'scenes', 'm.ts')]); assert.equal(r.code, 1, `run ${k}: ${JSON.stringify(r.result).slice(0, 300)}`); }
});

// ---------------------------------------------------------------- each graph's own edition
function project(dir, manifest, scene = 'm') {
  mkdirSync(join(dir, 'scenes'), { recursive: true });
  if (manifest) writeFileSync(join(dir, 'daedala.json'), JSON.stringify({ name: 'p', scenes: ['scenes/*.ts'], ...manifest }));
  writeFileSync(join(dir, 'scenes', `${scene}.ts`), `import { graph } from 'daedala';\nexport default graph('${scene}', g => { g.machine('run', [], { seconds: 0.1, bodies: [{ name: 'b', kind: 'fixed', shapes: [{ box: [0.1, 0.1, 0.1] }] }] }); });\n`);
  return dir;
}

test('a project moved to another edition is loaded at it, though its scene did not change', async () => {
  const dir = trusted(project(tempDir(), { edition: 1 })), file = join(dir, 'scenes', 'm.ts');
  const a = await loadGraph(file);
  assert.equal(a.edition, 1); assert.equal(a.nodes.get('run').settings.contain, undefined);
  writeFileSync(join(dir, 'daedala.json'), JSON.stringify({ name: 'p', edition: 2, scenes: ['scenes/*.ts'] }));
  trusted(dir);
  const b = await loadGraph(file);
  assert.equal(b.edition, 2); assert.equal(b.nodes.get('run').settings.contain, true);
});

test('an edition asked for holds for that load only: not exported for scenes, never the whole process\'s', async () => {
  assert.equal('withEdition' in daedala, false, 'the scene-facing module does not export it');
  const dir = trusted(project(tempDir(), { edition: 1 }));
  project(dir, null, 'n'); trusted(dir);
  const [at2, own] = await Promise.all([loadGraph(join(dir, 'scenes', 'm.ts'), { edition: 2 }), loadGraph(join(dir, 'scenes', 'n.ts'))]);
  assert.deepEqual([at2.edition, own.edition], [2, 1]);
  // (a load at another edition that never finishes changes nothing after it)
  withEdition(2, () => new Promise(() => {}));
  assert.equal((await loadGraph(join(dir, 'scenes', 'n.ts'))).edition, 1);
  const box = g => { g.box('b', { size: [1, 1, 1] }); };
  assert.equal(graph('x', box, { edition: 2 }).edition, 2);
  assert.throws(() => graph('x', box, { edition: 9 }), e => e.code === 'bad_graph');
  await assert.rejects(() => loadGraph(join(dir, 'scenes', 'n.ts'), { edition: 0 }), e => e.code === 'bad_edition');
});

test('a nested project is never its enclosing project\'s edition: its own daedala.json, else 1', async () => {
  const outer = project(tempDir(), { edition: 2 });
  const bare = join(outer, 'vendor', 'tool'); mkdirSync(bare, { recursive: true });
  writeFileSync(join(bare, 'package.json'), JSON.stringify({ name: 'tool', private: true }));
  project(bare, null);
  const own = project(join(outer, 'sub'), { edition: 1 });
  trusted(outer); trusted(bare); trusted(own);
  assert.equal(editionAt(join(outer, 'scenes', 'm.ts')).edition, 2);
  assert.deepEqual([editionAt(join(bare, 'scenes', 'm.ts')).edition, editionAt(join(bare, 'scenes', 'm.ts')).from], [1, 'project']);
  assert.equal(editionAt(join(own, 'scenes', 'm.ts')).edition, 1);
  assert.equal((await loadGraph(join(bare, 'scenes', 'm.ts'))).edition, 1);
  assert.equal((await loadGraph(join(outer, 'scenes', 'm.ts'))).edition, 2);
});

test('an op of a plugin may default by edition: editions is a setting field like default, checked as one', () => {
  const op = { name: 'thing', version: 1, category: 'make', summary: 'x', cook: () => null, settings: { on: { type: 'bool', editions: { 2: true } }, bad: { type: 'int', editions: { 2: 'many' } }, far: { type: 'bool', editions: { 9: true } } } };
  const { problems, warnings } = checkOp(op, 'thing');
  assert.equal(warnings.length, 0, JSON.stringify(warnings));
  assert.deepEqual(problems.map(p => p.path).sort(), ['thing.settings.bad.editions.2', 'thing.settings.far.editions']);
  assert.deepEqual(checkOp({ ...op, settings: { on: op.settings.on }, reports: () => [] }, 'thing'), { problems: [], warnings: [] });
});

// ---------------------------------------------------------------- loads at once
// Two loads in flight together (the console, the MCP server, Promise.all, a load never awaited) each build their scene with
// their own file, project, edition, params and plugins, and a graph built in code meanwhile or afterwards gets none of
// them: nothing a load uses is the process's. A scene another one imports is loaded at its own edition too, never as the
// module the importing load built.
const sleepFor = ms => (ms ? `await new Promise(r => setTimeout(r, ${ms}));\n` : '');
const machineBody = "g.machine('run', [], { seconds: 0.1, bodies: [{ name: 'b', kind: 'fixed', shapes: [{ box: [0.1, 0.1, 0.1 * size] }] }] });";
// a project at this edition whose params file sets size, with scenes/s.ts (that waits ms before it builds its graph, when given)
function editionProject(edition, size, { ms = 0, files = {} } = {}) {
  const dir = tempDir();
  mkdirSync(join(dir, 'scenes'), { recursive: true });
  writeFileSync(join(dir, 'daedala.json'), JSON.stringify({ name: `p${edition}`, edition, scenes: ['scenes/*.ts'] }));
  writeFileSync(join(dir, 'daedala.params.json'), JSON.stringify({ size }));
  writeFileSync(join(dir, 'scenes', 's.ts'), `import { graph } from 'daedala';\n${sleepFor(ms)}export default graph('s', g => { const size = g.param('size', { type: 'number', default: 1, min: 1 }); ${machineBody} });\n`);
  for (const [f, t] of Object.entries(files)) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), t); }
  return trusted(dir);
}
const scene = (dir, name = 's') => join(dir, 'scenes', `${name}.ts`);
// what a graph was built with: its edition, the machine's contain (on at edition 2) and its size param
const builtWith = G => ({ edition: G.edition, contain: G.nodes.get('run').settings.contain ?? null, size: G.params.get('size')?.value ?? null });
const own = (edition, size) => ({ edition, contain: edition >= 2 ? true : null, size });
// a graph built in code: the running script's project's (this repository: edition 1, no params file, so size 1)
const inCode = () => graph('in_code', g => { const size = g.param('size', { type: 'number', default: 1, min: 1 }); g.machine('run', [], { seconds: 0.1, bodies: [{ name: 'b', kind: 'fixed', shapes: [{ box: [0.1, 0.1, 0.1 * size] }] }] }); });
const IN_CODE = own(1, 1);

test('two projects loaded at once: each scene is built with its own edition and params, and nothing stays behind', async () => {
  // the later load finishes last (it waits), and the other way round
  for (const slowFirst of [false, true]) {
    const e1 = editionProject(1, 3, { ms: slowFirst ? 60 : 0 }), e2 = editionProject(2, 5, { ms: slowFirst ? 0 : 60 });
    const [a, b] = await Promise.all([loadGraph(scene(e1)), loadGraph(scene(e2))]);
    const [c, d] = await Promise.all([loadGraph(scene(editionProject(2, 7, { ms: slowFirst ? 60 : 0 }))), loadGraph(scene(editionProject(1, 4, { ms: slowFirst ? 0 : 60 })))]);
    assert.deepEqual({ a: builtWith(a), b: builtWith(b), c: builtWith(c), d: builtWith(d), after: builtWith(inCode()) },
      { a: own(1, 3), b: own(2, 5), c: own(2, 7), d: own(1, 4), after: IN_CODE }, slowFirst ? 'the first load waits' : 'the second load waits');
  }
});

test('loads interleaved through Promise.all, each waiting a different time, are each their own project\'s', async () => {
  const want = [[1, 2, 40], [2, 3, 0], [1, 4, 25], [2, 5, 55], [2, 6, 10], [1, 7, 0], [1, 8, 70], [2, 9, 5]];
  const dirs = want.map(([edition, size, ms]) => editionProject(edition, size, { ms }));
  const got = await Promise.all(dirs.map(d => loadGraph(scene(d))));
  assert.deepEqual([...got.map(builtWith), builtWith(inCode())], [...want.map(([edition, size]) => own(edition, size)), IN_CODE]);
});

test('a load never awaited, or still running, lends nothing to a graph built in code meanwhile', async () => {
  const slow = editionProject(2, 5, { ms: 150 });
  const pending = loadGraph(scene(slow));   // (not awaited yet: its scene is being imported)
  await new Promise(r => setTimeout(r, 30));
  const meanwhile = builtWith(inCode());
  // one that never finishes, never awaited
  const stuck = editionProject(2, 6, { files: { 'scenes/stuck.ts': "import { graph } from 'daedala';\nawait new Promise(() => {});\nexport default graph('never', g => { g.box('b', { size: [1, 1, 1] }); });\n" } });
  loadGraph(scene(stuck, 'stuck')).catch(() => {});
  await new Promise(r => setTimeout(r, 30));
  const whileStuck = builtWith(inCode());
  const done = builtWith(await pending);
  assert.deepEqual({ meanwhile, whileStuck, done, after: builtWith(inCode()) }, { meanwhile: IN_CODE, whileStuck: IN_CODE, done: own(2, 5), after: IN_CODE });
});

test('the --set values a load starts with are its scene\'s, whatever the process\'s are by the time it builds', async () => {
  const slow = editionProject(2, 5, { ms: 60 });
  setParamOverrides({ size: 9 });
  let pending;
  try { pending = loadGraph(scene(slow)); } finally { setParamOverrides({}); }
  const again = loadGraph(scene(editionProject(2, 6, { ms: 30 })));
  assert.deepEqual([builtWith(await pending), builtWith(await again)], [own(2, 9), own(2, 6)]);
});

test('a scene another scene imports is loaded at its own edition, not as the module that load built', async () => {
  // a project at edition 2 whose scene imports the builder of a scene in a project at edition 1
  const lib = editionProject(1, 3);
  const user = editionProject(2, 5, { files: { 'scenes/uses.ts': `import { graph } from 'daedala';\nimport other from ${JSON.stringify(scene(lib))};\nexport default graph('uses', g => { const size = g.param('size', { type: 'number', default: 1, min: 1 }); ${machineBody} g.box('n', { size: [other.nodes.size, 1, 1] }); });\n` } });
  const [u, l] = await Promise.all([loadGraph(scene(user, 'uses')), loadGraph(scene(lib))]);
  const later = await loadGraph(scene(lib));
  // and in one project: a load asked for another edition imports a sibling scene, which loaded itself is still its project's
  const one = editionProject(1, 4, { files: { 'scenes/main.ts': `import { graph } from 'daedala';\nimport './s.ts';\nexport default graph('main', g => { const size = g.param('size', { type: 'number', default: 1, min: 1 }); ${machineBody} });\n` } });
  const asked = await loadGraph(scene(one, 'main'), { edition: 2 });
  const sibling = await loadGraph(scene(one));
  // and a long-lived process: a scene first imported by another, after its project moved to edition 2, is loaded at 2
  const moved = editionProject(1, 2, { files: { 'scenes/top.ts': `import { graph } from 'daedala';\nimport './s.ts';\nexport default graph('top', g => { g.box('b', { size: [1, 1, 1] }); });\n` } });
  await loadGraph(scene(moved, 'top'));
  writeFileSync(join(moved, 'daedala.json'), JSON.stringify({ name: 'p1', edition: 2, scenes: ['scenes/*.ts'] }));
  trusted(moved);
  const after = await loadGraph(scene(moved));
  assert.deepEqual({ u: builtWith(u), l: builtWith(l), later: builtWith(later), asked: builtWith(asked), sibling: builtWith(sibling), after: builtWith(after) },
    { u: own(2, 5), l: own(1, 3), later: own(1, 3), asked: own(2, 4), sibling: own(1, 4), after: own(2, 2) });
});

test("two projects' plugins loaded at once: each scene is built against its own project's, the loader's hooks included", async () => {
  // a project with a plugin of its own (an op and a page module its scene imports as daedala:<plugin>/nodes/<name>), loaded
  // together with a project that has none
  const plugin = `import { definePlugin, Geometry } from 'daedala';
export default definePlugin({ name: 'marks', version: '1.0.0', description: 'a test plugin', nodes: { tint: './tint.js' },
  ops: [{ name: 'mark', version: 1, category: 'make', summary: 'A point (a test op).', settings: { y: { type: 'number', default: 1 } }, example: "g.mark('m', {})", cook: (ctx, _, s) => Geometry.fromPositions(new Float32Array([0, s.y, 0])) }] });\n`;
  const withPlugin = editionProject(1, 3, { ms: 20, files: {
    'plugins/marks/index.js': plugin, 'plugins/marks/tint.js': 'export const tint = 0.5;\n',
    'scenes/p.ts': `import { graph } from 'daedala';\nimport { tint } from 'daedala:marks/nodes/tint';\nawait new Promise(r => setTimeout(r, 20));\nexport default graph('p', g => { const size = g.param('size', { type: 'number', default: 1, min: 1 }); ${machineBody} g.mark('m', { y: tint }); });\n`,
  } });
  const without = editionProject(2, 5, { ms: 40 });
  const before = activeSet();
  const [p, q] = await Promise.all([loadGraph(scene(withPlugin, 'p')), loadGraph(scene(without))]);
  assert.deepEqual({ p: builtWith(p), q: builtWith(q) }, { p: own(1, 3), q: own(2, 5) });
  assert.equal(p.toJSON().nodes.find(n => n.name === 'm').plugin, 'marks@1.0.0');
  assert.equal(p.nodes.get('m').settings.y, 0.5, 'its page module, from its own project');
  assert.equal(q.plugins.plugin('marks'), null, 'the other project never sees it');
  assert.equal(activeSet(), before, 'loads leave the plugins a script chose alone');
});

// ---------------------------------------------------------------- what a graph cooks in
// A graph cooks in its own load: its file, edition, plugins and --set values. An op that imports or resolves a
// daedala:<plugin>/... module as it cooks, or builds a graph, gets its graph's, whoever cooks it and whatever plugins the
// script chose meanwhile.
// a plugin 'marks' with a page module (tint) and two ops: one reads the page module as it cooks, the other builds a graph
const cookPlugin = tint => ({
  'plugins/marks/index.js': `import { definePlugin, Geometry, graph, cook as cookGraph, loadGraph, resolvePluginModule, activeSet } from 'daedala';
const point = () => Geometry.fromPositions(new Float32Array([0, 0, 0]));
export default definePlugin({ name: 'marks', version: '1.0.0', description: 'a test plugin', nodes: { tint: './tint.js' }, ops: [
  { name: 'late', version: 1, category: 'make', summary: 'A point; reads its page module as it cooks (a test op).', settings: {}, example: "g.late('l', {})",
    async cook() { const { tint } = await import('daedala:marks/nodes/tint'); globalThis.__late = { tint, file: resolvePluginModule('daedala:marks/nodes/tint') }; return point(); } },
  { name: 'sub', version: 1, category: 'make', summary: 'A point; builds a graph as it cooks (a test op).', settings: {}, example: "g.sub('s', {})",
    cook() { globalThis.__sub = graph('sub', s => { const size = s.param('size', { type: 'number', default: 1, min: 1 }); s.box('b', { size: [size, 1, 1] }); }); return point(); } },
  { name: 'nest', version: 1, category: 'make', summary: 'A point; builds a graph with a sub node and cooks it as it cooks (a test op).', settings: {}, example: "g.nest('n', {})",
    async cook() { await cookGraph(graph('inner', s => { s.sub('s', {}); }), { force: true }); return point(); } },
  { name: 'keyed', version: 1, category: 'make', summary: 'A point whose key holds its page module and its plugin (a test op).', settings: {}, example: "g.keyed('k', {})",
    keyExtra: () => [resolvePluginModule('daedala:marks/nodes/tint'), activeSet().plugin('marks')?.info.codeHash ?? 'none'],
    cook(ctx) { globalThis.__keyed = ctx.key; return point(); } },
  { name: 'peek', version: 1, category: 'make', summary: 'A point; asks another graph for its keys as it cooks (a test op).', settings: {}, example: "g.peek('p', {})",
    cook() { globalThis.__peeked = globalThis.__peekAt.keys().get('k'); return point(); } },
  { name: 'reload', version: 1, category: 'make', summary: 'A point; loads a scene as it cooks (a test op).', settings: { file: { type: 'string', default: '' } }, example: "g.reload('r', { file: 'scenes/s.ts' })",
    async cook(ctx, _, s) { globalThis.__reloaded = await loadGraph(s.file); return point(); } },
] });\n`,
  'plugins/marks/tint.js': `export const tint = ${tint};\n`,
});
const cookScene = body => `import { graph } from 'daedala';\nexport default graph('c', g => { ${body} });\n`;
const tintFile = dir => join(dir, 'plugins', 'marks', 'tint.js');
// the plugins a script chose (process-wide), put back after fn
async function keepingScriptPlugins(fn) { const before = setActiveSet(null); setActiveSet(before); try { return await fn(); } finally { setActiveSet(before); } }

test('a loaded scene cooks in its own load: an op that imports or resolves a daedala: module as it cooks gets its project\'s', async () => {
  const dir = editionProject(2, 5, { files: { ...cookPlugin(0.5), 'scenes/c.ts': cookScene("g.late('l', {});") } });
  const g = await loadGraph(scene(dir, 'c'));
  await cook(g, { force: true });
  assert.deepEqual(globalThis.__late, { tint: 0.5, file: tintFile(dir) });
});

test('a scene cooks against its own project\'s plugins, whatever plugins the script chose with usePlugins', async () => {
  await keepingScriptPlugins(async () => {
    const a = editionProject(1, 3, { files: { ...cookPlugin(0.25), 'scenes/c.ts': cookScene("g.late('l', {});") } });
    const b = editionProject(1, 4, { files: { ...cookPlugin(0.75), 'scenes/c.ts': cookScene("g.late('l', {});") } });
    await usePlugins(a);
    const g = await loadGraph(scene(b, 'c'));
    await cook(g, { force: true });
    assert.deepEqual(globalThis.__late, { tint: 0.75, file: tintFile(b) }, "B's scene, B's module");
    // and the other way round: the script chose B after loading A's scene
    const ga = await loadGraph(scene(a, 'c'));
    await usePlugins(b);
    await cook(ga, { force: true });
    assert.deepEqual(globalThis.__late, { tint: 0.25, file: tintFile(a) }, "A's scene, A's module");
    // a graph built in code cooks against the plugins it was built against
    await usePlugins(a);
    const inCodeGraph = graph('in_code', g => { g.late('l', {}); });
    await usePlugins(b);
    await cook(inCodeGraph, { force: true });
    assert.deepEqual(globalThis.__late, { tint: 0.25, file: tintFile(a) }, 'a graph built in code: its own plugins');
  });
});

test('a graph an op builds as it cooks takes its graph\'s edition, plugins, params file and --set values', async () => {
  const dir = editionProject(2, 5, { files: { ...cookPlugin(0.5), 'scenes/c.ts': cookScene("g.sub('s', {});") } });
  setParamOverrides({ size: 9 });
  let g;
  try { g = await loadGraph(scene(dir, 'c')); } finally { setParamOverrides({}); }
  await cook(g, { force: true });
  const sub = globalThis.__sub, what = h => ({ edition: h.edition, plugins: h.plugins === g.plugins, size: h.params.get('size').value, overrides: h.overrides });
  assert.deepEqual(what(sub), { edition: 2, plugins: true, size: 9, overrides: { size: 9 } }, 'the --set values its load was given');
  // without --set values: its project's params file
  const g2 = await loadGraph(scene(dir, 'c'));
  await cook(g2, { force: true });
  assert.deepEqual({ ...what(globalThis.__sub), plugins: globalThis.__sub.plugins === g2.plugins }, { edition: 2, plugins: true, size: 5, overrides: {} });
  // and a graph built in code after the cook is the script's own again
  assert.deepEqual(builtWith(inCode()), IN_CODE);
});

// ---------------------------------------------------------------- a scene that loads another
test('a scene that loads another project\'s scene lends that project\'s plugins nothing of its own as they load', async () => {
  // B's plugin builds a graph as it loads, and asks which plugins are active: sealed, the core alone and no params
  const b = editionProject(1, 2, { files: {
    'plugins/probe/index.js': `import { definePlugin, Geometry, graph, activeSet } from 'daedala';
globalThis.__probe = { set: activeSet(), g: graph('probe', g => { const size = g.param('size', { type: 'number', default: 1, min: 1 }); ${machineBody} }) };
export default definePlugin({ name: 'probe', version: '1.0.0', description: 'a test plugin', ops: [{ name: 'probed', version: 1, category: 'make', summary: 'A point (a test op).', settings: {}, example: "g.probed('p', {})", cook: () => Geometry.fromPositions(new Float32Array([0, 0, 0])) }] });\n`,
  } });
  const a = editionProject(2, 5, { files: {
    ...cookPlugin(0.5),
    'scenes/outer.ts': `import { graph, loadGraph } from 'daedala';\nglobalThis.__inner = await loadGraph(${JSON.stringify(scene(b))});\nexport default graph('outer', g => { const size = g.param('size', { type: 'number', default: 1, min: 1 }); ${machineBody} });\n`,
  } });
  const outer = await loadGraph(scene(a, 'outer')), inner = globalThis.__inner;
  assert.deepEqual({ outer: builtWith(outer), inner: builtWith(inner), probe: builtWith(globalThis.__probe.g) }, { outer: own(2, 5), inner: own(1, 2), probe: own(LATEST_EDITION, 1) });
  assert.equal(globalThis.__probe.set, getCoreSet(), "B's plugin loaded with the core's plugins, never A's");
  assert.ok(inner.plugins.plugin('probe') && !inner.plugins.plugin('marks'), "B's scene: B's plugins");
  assert.ok(outer.plugins.plugin('marks') && !outer.plugins.plugin('probe'), "A's scene: A's plugins");
});

// ---------------------------------------------------------------- the file a load loads
const SCENE_BOX = "import { graph } from 'daedala';\nexport default graph('b', g => { g.box('b', { size: [1, 1, 1] }); });\n";
test('a scene reached through a link is loaded as the file it is: its own project trusts it and gives its plugins, edition and params', async () => {
  const real = editionProject(1, 3);
  // an untrusted project at edition 2, with params of its own and a plugin, holding a link to the trusted project's scene
  const other = tempDir();
  mkdirSync(join(other, 'scenes')); mkdirSync(join(other, 'plugins', 'stray'), { recursive: true });
  writeFileSync(join(other, 'daedala.json'), JSON.stringify({ name: 'other', edition: 2, scenes: ['scenes/*.ts'] }));
  writeFileSync(join(other, 'daedala.params.json'), JSON.stringify({ size: 7 }));
  writeFileSync(join(other, 'plugins', 'stray', 'index.js'), "globalThis.__strayRan = true;\nexport default { name: 'stray', version: '1.0.0', ops: [] };\n");
  symlinkSync(scene(real), join(other, 'scenes', 'link.ts'));
  const viaLink = await loadGraph(join(other, 'scenes', 'link.ts'));
  assert.deepEqual(builtWith(viaLink), own(1, 3));
  assert.equal(viaLink.file, scene(real));
  assert.equal(viaLink.plugins.plugin('stray'), null);
  assert.equal(globalThis.__strayRan, undefined, "the untrusted project's plugin never ran");
  assert.equal(await loadGraph(scene(real)), viaLink, 'one scene, one module, however its path is spelled');
  // the untrusted project's own scene is refused, as before
  writeFileSync(join(other, 'scenes', 'own.ts'), SCENE_BOX);
  await rejectsWith('project_untrusted', () => loadGraph(join(other, 'scenes', 'own.ts')));
});

// ---------------------------------------------------------------- a load's stamp
test("a scene is built again when its project's plugins change in one process: added, then removed", async () => {
  const dir = editionProject(1, 3);
  const first = await loadGraph(scene(dir));
  assert.equal(first.plugins.plugin('marks'), null);
  for (const [f, t] of Object.entries(cookPlugin(0.5))) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), t); }
  trusted(dir);
  const second = await loadGraph(scene(dir));
  assert.notEqual(second, first, 'built again');
  assert.ok(second.plugins.plugin('marks'), 'against the plugin added');
  rmSync(join(dir, 'plugins'), { recursive: true });
  trusted(dir);
  assert.equal((await loadGraph(scene(dir))).plugins.plugin('marks'), null, 'and without it once it is removed');
});

test('--set values given in another order are the same stamp, and the same graph', async () => {
  const dir = editionProject(1, 3);
  assert.equal(paramsStamp(scene(dir), { size: 4, other: 1 }), paramsStamp(scene(dir), { other: 1, size: 4 }));
  const load = async o => { setParamOverrides(o); try { return await loadGraph(scene(dir)); } finally { setParamOverrides({}); } };
  const g = await load({ size: 4, other: 1 });
  assert.equal(await load({ other: 1, size: 4 }), g);
  assert.equal(g.params.get('size').value, 4);
});

test('a scene whose import failed at one stamp is imported afresh at that stamp, whatever was loaded in between', async () => {
  // a scene that fails while the test asks it to, at the editions it names
  const failing = () => editionProject(1, 3, { files: { 'scenes/f.ts': `import { graph } from 'daedala';
const G = graph('f', g => { const size = g.param('size', { type: 'number', default: 1, min: 1 }); ${machineBody} });
if ((globalThis.__failAt ?? []).includes(G.edition)) throw new Error('asked to fail at edition ' + G.edition);
export default G;\n` } });
  const at = (dir, edition) => loadGraph(scene(dir, 'f'), edition ? { edition } : {});
  try {
    // fail at stamp 1, succeed at stamp 2, back to stamp 1
    const one = failing();
    globalThis.__failAt = [1];
    await rejectsWith('graph_load_failed', () => at(one));
    globalThis.__failAt = [];
    assert.deepEqual(builtWith(await at(one, 2)), own(2, 3));
    assert.deepEqual(builtWith(await at(one)), own(1, 3), 'stamp 1 again: imported afresh');
    // fail at stamp 1, succeed at stamp 1, then stamp 2, then stamp 1: the graph that succeeded
    const two = failing();
    globalThis.__failAt = [1];
    await rejectsWith('graph_load_failed', () => at(two));
    globalThis.__failAt = [];
    const ok = await at(two);
    await at(two, 2);
    assert.equal(await at(two), ok);
    // at once: one stamp fails while another succeeds; neither changes what the other's next load imports
    const three = failing();
    globalThis.__failAt = [1];
    const [bad, good] = await Promise.allSettled([at(three), at(three, 2)]);
    globalThis.__failAt = [];
    assert.equal(bad.status, 'rejected');
    assert.equal(await at(three, 2), good.value, 'the stamp that succeeded: the same graph');
    assert.deepEqual(builtWith(await at(three)), own(1, 3), 'the stamp that failed: imported afresh');
  } finally { delete globalThis.__failAt; }
});

// ---------------------------------------------------------------- the plugins' sealed load
// A project's plugins load in a sealed load of the core alone: their entry modules see the core's plugins and page modules,
// the newest edition and no params, whatever the script chose, wherever it runs and whatever --set values it was given.
// a plugin 'probe' whose entry module notes what it sees as it loads, under globalThis.__probes[key]
const probePlugin = key => ({ 'plugins/probe/index.js': `import { definePlugin, Geometry, graph, activeSet } from 'daedala';
const seen = { set: activeSet() };
try { seen.tint = (await import('daedala:marks/nodes/tint')).tint; } catch (e) { seen.tint = e.code ?? String(e); }
const g = graph('probe', p => { const size = p.param('size', { type: 'number', default: 1, min: 1 }); p.box('b', { size: [size, 1, 1] }); });
Object.assign(seen, { size: g.params.get('size').value, from: g.params.get('size').from, edition: g.edition, plugins: g.plugins });
try { graph('late', p => { p.op('late', 'l', null, {}); }); seen.late = 'built'; } catch (e) { seen.late = e.code ?? String(e); }
(globalThis.__probes ??= {})[${JSON.stringify(key)}] = seen;
export default definePlugin({ name: 'probe', version: '1.0.0', description: 'a test plugin', ops: [{ name: 'probed', version: 1, category: 'make', summary: 'A point (a test op).', settings: {}, example: "g.probed('p', {})", cook: () => Geometry.fromPositions(new Float32Array([0, 0, 0])) }] });\n` });
const probed = key => { const p = globalThis.__probes[key]; return { set: p.set === getCoreSet(), tint: p.tint, size: p.size, from: p.from, edition: p.edition, plugins: p.plugins === getCoreSet(), late: p.late }; };
const SEALED = { set: true, tint: 'unknown_module', size: 1, from: 'default', edition: LATEST_EDITION, plugins: true, late: 'unknown_op' };

test("a project's plugins load sealed: the core alone and no params, whatever the script chose, wherever it runs", async () => {
  await keepingScriptPlugins(async () => {
    // A: plugin 'marks' (with the op late and the page module tint), params size 5
    const a = editionProject(2, 5, { files: cookPlugin(0.5) });
    // after usePlugins(A), with the working folder in A and --set values given, B's plugins load
    const b = editionProject(1, 2, { files: probePlugin('b') });
    await usePlugins(a);
    setParamOverrides({ size: 9 });
    try { await inDir(a, () => loadGraph(scene(b))); } finally { setParamOverrides({}); }
    assert.deepEqual(probed('b'), SEALED);
    // nothing chosen yet, the working folder in A: a graph B's plugin builds with an op of A's does not reach for A's
    // plugins, and the process's stay unchosen
    setActiveSet(null);
    const c = editionProject(1, 2, { files: probePlugin('c') });
    await inDir(a, () => loadGraph(scene(c)));
    assert.deepEqual(probed('c'), SEALED);
    assert.ok(isDefaultActive(), 'no plugins chosen for the process');
    // and from inside a scene's load: as sealed
    const d = editionProject(1, 2, { files: probePlugin('d') });
    const outer = editionProject(2, 5, { files: { ...cookPlugin(0.5), 'scenes/o.ts': `import { graph, loadGraph } from 'daedala';\nawait loadGraph(${JSON.stringify(scene(d))});\nexport default graph('o', g => { g.box('b', { size: [1, 1, 1] }); });\n` } });
    await loadGraph(scene(outer, 'o'));
    assert.deepEqual(probed('d'), SEALED);
  });
});

// ---------------------------------------------------------------- a graph with no g.file of its own
test('a graph an op builds and cooks as it cooks reads its load\'s params file, wherever the process runs', async () => {
  const elsewhere = editionProject(1, 999);   // the working folder: a project with params of its own
  const a = editionProject(2, 5, { files: { ...cookPlugin(0.5), 'scenes/n.ts': cookScene("g.nest('n', {});") } });
  const g = await loadGraph(scene(a, 'n'));
  await inDir(elsewhere, () => cook(g, { force: true }));
  const sub = globalThis.__sub;
  assert.deepEqual({ size: sub.params.get('size').value, edition: sub.edition, plugins: sub.plugins === g.plugins }, { size: 5, edition: 2, plugins: true });
});

test('a graph a scene cooks before it exports it reads its load\'s params file, wherever the process runs', async () => {
  const elsewhere = editionProject(1, 999);
  const a = editionProject(2, 5, { files: { ...cookPlugin(0.5), 'scenes/t.ts': `import { graph, cook } from 'daedala';
const G = graph('t', g => { g.sub('s', {}); });
await cook(G, { force: true });
globalThis.__topSub = globalThis.__sub;
export default G;\n` } });
  const g = await inDir(elsewhere, () => loadGraph(scene(a, 't')));
  const sub = globalThis.__topSub;
  assert.deepEqual({ size: sub.params.get('size').value, edition: sub.edition, plugins: sub.plugins === g.plugins }, { size: 5, edition: 2, plugins: true });
  assert.equal(g.file, scene(a, 't'));
});

// ---------------------------------------------------------------- keys
test("a graph's keys are made in its own load: the same before its cook, during it, and from inside another graph's cook", async () => {
  await keepingScriptPlugins(async () => {
    const a = editionProject(1, 3, { files: { ...cookPlugin(0.25), 'scenes/k.ts': cookScene("g.keyed('k', {});") } });
    const b = editionProject(1, 4, { files: { ...cookPlugin(0.75), 'scenes/p.ts': cookScene("g.peek('p', {});") } });
    await usePlugins(b);   // (the script chose B's plugins: A's graph's keys are still A's)
    const g = await loadGraph(scene(a, 'k'));
    const before = g.keys().get('k');
    await cook(g, { force: true });
    const during = globalThis.__keyed;
    globalThis.__peekAt = g;
    await cook(await loadGraph(scene(b, 'p')), { force: true });
    assert.deepEqual({ before, inAnotherCook: globalThis.__peeked }, { before: during, inAnotherCook: during });
    assert.equal(g.toJSON().nodes.find(n => n.name === 'k').key, during.slice(0, 16), 'toJSON too');
  });
});

// ---------------------------------------------------------------- one run
test('a load started inside another load or a cook takes that load\'s --set values: it belongs to the same run', async () => {
  const inner = editionProject(1, 2);
  const outer = editionProject(2, 5, { files: { ...cookPlugin(0.5), 'scenes/outer.ts': `import { graph, loadGraph } from 'daedala';
globalThis.__atLoad = await loadGraph(${JSON.stringify(scene(inner))});
export default graph('outer', g => { g.reload('r', { file: ${JSON.stringify(scene(inner))} }); });\n` } });
  setParamOverrides({ size: 9 });
  let g;
  try { g = await loadGraph(scene(outer, 'outer')); } finally { setParamOverrides({}); }
  await cook(g, { force: true });   // (the process's --set values are cleared by now)
  assert.deepEqual({ atLoad: builtWith(globalThis.__atLoad), atCook: builtWith(globalThis.__reloaded), onItsOwn: builtWith(await loadGraph(scene(inner))) },
    { atLoad: own(1, 9), atCook: own(1, 9), onItsOwn: own(1, 2) });
  assert.equal(globalThis.__reloaded, globalThis.__atLoad, 'the same load: the same graph');
});
