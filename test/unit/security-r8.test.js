// Security round 8: what an op reads or writes by a path its scene names, and what a cook, a cache file and a setting may
// make it hold. Each test here failed before its fix.
//
//   - export and load stay inside the scene's project (and, through MCP, inside the server's root): an absolute path, a
//     .. that climbs out, a link to a folder outside, a link at the file's own name, and an agent's `set` routed into the
//     path by a param are all refused before a byte is read or written; inside the project they work as before.
//   - the writers a program calls itself (writeImage, writeVat, writeImpostor) stay inside an MCP root when called in one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { graph, cook, writeImage } from '../../src/index.js';
import { call } from '../../src/cli/mcp.js';
import { withRunContext } from '../../src/project/context.js';
import { rejectsWith, tempDir, trusted } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));

// a project with a scene file (the graph is built here; its file names the project it belongs to)
function project() {
  const proj = tempDir();
  writeFileSync(join(proj, 'daedala.json'), JSON.stringify({ name: 'p', scenes: ['scenes/*.mjs'] }));
  mkdirSync(join(proj, 'scenes'));
  return proj;
}
let n = 0;
const cookIn = (proj, build) => { const G = graph(`t${++n}`, build); G.file = join(proj, 'scenes', 's.mjs'); return cook(G, { cacheDir: join(proj, '.daedala', 'cache') }); };
const exportTo = (proj, file) => cookIn(proj, g => { g.export('e', g.box(`b${++n}`, { size: [1, 1, 1] }), { file }); });
const loadFrom = (proj, file) => cookIn(proj, g => { g.load(`m${++n}`, { file }); });
// a small model to load, written by export inside a project of its own
async function model(dir, name = 'm.glb') {
  const p = project();
  await exportTo(p, join(p, name));
  const bytes = readFileSync(join(p, name));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), bytes);
  return join(dir, name);
}

test('export writes nothing outside its project: an absolute path, .., a linked folder, a link at its name', async () => {
  const proj = project(), away = tempDir();
  await rejectsWith('outside_project', () => exportTo(proj, join(away, 'abs.glb')));
  await rejectsWith('outside_project', () => exportTo(proj, '../../escape.glb'));
  await rejectsWith('outside_project', () => exportTo(proj, '../../' + away.split('/').pop() + '/dots.glb'));
  // a folder in the project that is a link out of it
  symlinkSync(away, join(proj, 'linked'));
  await rejectsWith('outside_project', () => exportTo(proj, '../linked/x.glb'));
  await rejectsWith('outside_project', () => exportTo(proj, '../linked/deep/x.glb'));
  // a link at the file's own name, to a file outside
  writeFileSync(join(away, 'victim.glb'), 'keep');
  mkdirSync(join(proj, 'out'));
  symlinkSync(join(away, 'victim.glb'), join(proj, 'out', 'v.glb'));
  await rejectsWith('outside_project', () => exportTo(proj, '../out/v.glb'));
  assert.equal(readFileSync(join(away, 'victim.glb'), 'utf8'), 'keep', 'the file the link led to is untouched');
  assert.deepEqual(readdirSync(away), ['victim.glb'], 'nothing was written outside');
  assert.equal(existsSync(join(proj, '..', 'escape.glb')), false);
});

test('export inside its project works as before: relative and absolute paths, a folder linked inside it; a plain file each time', async () => {
  const proj = project();
  const r = await exportTo(proj, '../out/a.glb');   // from scenes/: the project's out/
  assert.ok(lstatSync(join(proj, 'out', 'a.glb')).isFile());
  assert.equal(r.values.get('e').detail.export.file, '../out/a.glb');
  await exportTo(proj, join(proj, 'out', 'b.glb'));
  assert.ok(lstatSync(join(proj, 'out', 'b.glb')).isFile());
  mkdirSync(join(proj, 'real'));
  symlinkSync(join(proj, 'real'), join(proj, 'alias'));
  await exportTo(proj, '../alias/c.glb');
  assert.ok(lstatSync(join(proj, 'real', 'c.glb')).isFile(), 'written where the link inside the project leads');
  assert.equal(readFileSync(join(proj, 'real', 'c.glb')).readUInt32LE(0), 0x46546c67, 'a .glb');
});

test('load reads nothing outside its project: an absolute path, .., a linked folder, a link at its name; inside it, links within it are read', async () => {
  const proj = project(), away = tempDir();
  const outside = await model(away);
  await rejectsWith('outside_project', () => loadFrom(proj, outside));
  await rejectsWith('outside_project', () => loadFrom(proj, `../../${away.split('/').pop()}/m.glb`));
  symlinkSync(away, join(proj, 'linked'));
  await rejectsWith('outside_project', () => loadFrom(proj, '../linked/m.glb'));
  mkdirSync(join(proj, 'models'));
  symlinkSync(outside, join(proj, 'models', 'link.glb'));
  await rejectsWith('outside_project', () => loadFrom(proj, '../models/link.glb'));
  // inside the project: a file, and a link to a file inside it
  const inside = await model(join(proj, 'models'), 'in.glb');
  symlinkSync(inside, join(proj, 'models', 'alias.glb'));
  for (const f of ['../models/in.glb', inside, '../models/alias.glb']) {
    const { values } = await loadFrom(proj, f);
    assert.equal([...values.values()][0].primCount, 12, f);
  }
});

test('the cache key of a load refuses a path outside the project without reading it', async () => {
  const proj = project(), away = tempDir();
  const outside = await model(away);
  const { registry } = await import('../../src/ops/index.js');
  const key = registry.get('load').keyExtra({ file: outside }, { file: join(proj, 'scenes', 's.mjs') });
  assert.match(key, /^refused:outside_project:/);
});

// an MCP fixture: a trusted project as the server's root, a scene whose paths come from params, and a folder outside
function mcpFixture() {
  const base = tempDir(), root = join(base, 'proj'), away = join(base, 'away');
  mkdirSync(join(root, 'scenes'), { recursive: true }); mkdirSync(away);
  writeFileSync(join(root, 'daedala.json'), JSON.stringify({ name: 'proj', scenes: ['scenes/*.mjs'] }));
  writeFileSync(join(root, 'scenes', 'out.mjs'), `import { graph } from ${JSON.stringify(INDEX)};\nexport default graph('out', g => { const file = g.param('out', { type: 'string', default: '../out/a.glb' }); g.export('e', g.box('b', { size: [1, 1, 1] }), { file }); });\n`);
  writeFileSync(join(root, 'scenes', 'in.mjs'), `import { graph } from ${JSON.stringify(INDEX)};\nexport default graph('in', g => { const file = g.param('model', { type: 'string', default: '../out/a.glb' }); g.load('m', { file }); });\n`);
  trusted(root);
  return { base, root, away, ctx: { root, cwd: root } };
}
const run = (a, ctx) => call('daedala_run', a, { source: 'mcp' }, ctx);

test("through MCP an agent's set cannot point export or load outside the root: absolute, .., or a link inside the root", async () => {
  const { root, away, ctx } = mcpFixture();
  // inside the root it works as before
  const ok = await run({ action: 'cook', scene: join(root, 'scenes', 'out.mjs') }, ctx);
  assert.equal(ok.code, 0, JSON.stringify(ok.result.error));
  assert.ok(lstatSync(join(root, 'out', 'a.glb')).isFile());
  const back = await run({ action: 'cook', scene: join(root, 'scenes', 'in.mjs') }, ctx);
  assert.equal(back.code, 0, JSON.stringify(back.result.error));
  // an agent's set, routed into the path by the scene's param
  writeFileSync(join(away, 'victim.glb'), 'keep');
  symlinkSync(away, join(root, 'linked'));
  for (const out of [join(away, 'x.glb'), '../../away/x.glb', '../linked/x.glb', join(away, 'victim.glb')]) {
    const r = await run({ action: 'cook', scene: join(root, 'scenes', 'out.mjs'), set: { out } }, ctx);
    assert.equal(r.result.error?.code, 'outside_root', `export to ${out}: ${JSON.stringify(r.result)}`);
  }
  assert.equal(existsSync(join(away, 'x.glb')), false, 'nothing written outside the root');
  assert.equal(readFileSync(join(away, 'victim.glb'), 'utf8'), 'keep');
  // and a model outside is not read
  const outside = await model(join(away, 'models'));
  for (const model of [outside, '../../away/models/m.glb', '../linked/models/m.glb']) {
    const r = await run({ action: 'cook', scene: join(root, 'scenes', 'in.mjs'), set: { model } }, ctx);
    assert.equal(r.result.error?.code, 'outside_root', `load from ${model}: ${JSON.stringify(r.result)}`);
  }
});

test('writeImage (and writeVat and writeImpostor, through the same check) stays inside the MCP root when called in one; outside one, the path is the program\'s', async () => {
  const box = tempDir(), away = tempDir();
  const { values } = await cook(graph('img', g => { g.heightfield('hf', { size: [2, 2], dx: 1, layers: { height: 'x' } }); }), { cacheDir: tempDir() });
  const hf = values.get('hf');
  await rejectsWith('outside_root', () => withRunContext({ source: 'mcp', box }, () => writeImage(hf, { r: 'height' }, join(away, 'x.png'))));
  assert.equal(existsSync(join(away, 'x.png')), false);
  withRunContext({ source: 'mcp', box }, () => writeImage(hf, { r: 'height' }, join(box, 'in', 'x.png')));
  assert.ok(lstatSync(join(box, 'in', 'x.png')).isFile());
  // a program of its own writes where it says, a link at the name replaced rather than written through
  writeFileSync(join(away, 'victim.png'), 'keep');
  symlinkSync(join(away, 'victim.png'), join(box, 'v.png'));
  writeImage(hf, { r: 'height' }, join(box, 'v.png'));
  assert.equal(readFileSync(join(away, 'victim.png'), 'utf8'), 'keep');
  assert.ok(lstatSync(join(box, 'v.png')).isFile());
  writeImage(hf, { r: 'height' }, join(away, 'mine.png'));
  assert.ok(existsSync(join(away, 'mine.png')));
});

