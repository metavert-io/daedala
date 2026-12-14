// Editions keep to themselves. Edition 1 is Daedala 0.1's machine, byte for byte: what edition 2 adds (piece meshes, thin
// sand walls, broken pieces judged where they are, draw in machine.json) waits for edition 2 or a setting that asks. A
// run's interpenetration audit fails every `daedala test` that reads it, cached or not. And each graph's edition is its
// own: fixed when it is built, from its own project (a nested project is never its enclosing one's edition), picked up
// again when daedala.json moves to another, and never set for the whole process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as daedala from '../../src/index.js';
import { graph, cook, clearMemo, loadGraph, getGpu } from '../../src/index.js';
import { editionAt, withEdition } from '../../src/project/edition.js';
import { checkOp } from '../../src/plugins/define.js';
import { capture } from '../../src/cli/main.js';
import { tempDir, trusted } from './helpers.js';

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
