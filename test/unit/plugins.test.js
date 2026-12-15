// Plugins: definePlugin's checks; a project's plugins/ folder; a git source (a local bare repository: no network); npm
// packages found and added; name collisions; the lockfile, trust and tampering; cache keys across a plugin update; a
// plugin's page module imported the way a page does (Node and the Vite plugin's hooks); commands and presets; scaffolding,
// the example plugin; and the MCP route. Every test works in its own folders, with Daedala's home in a temporary folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, appendFileSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capture } from '../../src/cli/main.js';
import { definePlugin, graph, cook, loadGraph, loadPluginSet, usePlugins, resolvePluginModule, listPlugins, showPlugin, registry } from '../../src/index.js';
import { daedala as vitePlugin } from '../../src/plugins/vite.js';
import { trustFile } from '../../src/plugins/lock.js';
import { tempDir, rejectsWith, trusted } from './helpers.js';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const EXAMPLE = join(REPO, 'examples', 'plugins', 'contours');

// ------------------------------------------------------------------ helpers
const write = (dir, files) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); } return dir; };
const project = (files = {}) => trusted(write(realpathSync(tempDir()), { 'package.json': JSON.stringify({ name: 'proj', private: true, type: 'module' }), ...files }));

// an op that makes n points along x, each at y = height (a constant in its code, to change between versions)
const op = (name, { height = 1, version = 1 } = {}) => `{
    name: '${name}', version: ${version}, category: 'make', summary: 'Points in a row (a test op).',
    settings: { n: { type: 'int', default: 3, min: 1 }, spacing: { type: 'number', default: 1 } },
    example: "g.op('${name}', 'row', null, { n: 3 })",
    cook(ctx, _, s) { const P = new Float32Array(s.n * 3); for (let i = 0; i < s.n; i++) { P[i * 3] = i * s.spacing; P[i * 3 + 1] = ${height}; } return Geometry.fromPositions(P); },
  }`;
const pluginSource = ({ name, version = '1.0.0', ops = [], extra = '' }) => `import { definePlugin, Geometry } from 'daedala';
export default definePlugin({
  name: '${name}', version: '${version}', description: 'a test plugin',
  ops: [${ops.join(', ')}],
  ${extra}
});
`;

const gitc = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
// A plugin's repository, as GitHub would serve it: a working copy and a bare repository cloned from it (file:// URL).
function gitPlugin(files) {
  const base = realpathSync(tempDir()), work = join(base, 'work'), bare = join(base, 'plugin.git');
  write(work, files);
  execFileSync('git', ['init', '-q', '-b', 'main', work]);
  gitc(work, 'add', '-A'); gitc(work, 'commit', '-q', '-m', 'one');
  execFileSync('git', ['clone', '-q', '--bare', work, bare]);
  return {
    url: `file://${bare}`,
    head: () => gitc(bare, 'rev-parse', 'HEAD'),
    commit(more) { write(work, more); gitc(work, 'add', '-A'); gitc(work, 'commit', '-q', '-m', 'more'); gitc(work, 'push', '-q', bare, 'HEAD:main'); return gitc(work, 'rev-parse', 'HEAD'); },
  };
}

const run = (...argv) => capture(argv);
async function inDir(dir, fn) { const prev = process.cwd(); process.chdir(dir); try { return await fn(); } finally { process.chdir(prev); } }

const SCENE = (body) => `import { graph } from 'daedala';
export default graph('s', g => { ${body} });
`;

// ------------------------------------------------------------------ definePlugin
test('definePlugin checks names, versions and every op schema, listing every problem', async () => {
  const good = definePlugin({ name: 'rows', version: '0.2.0', ops: [{ name: 'row', version: 1, category: 'make', summary: 's', settings: { n: { type: 'int', default: 3 } }, cook: () => null }], nodes: { glow: './nodes/glow.js' } });
  assert.equal(good.name, 'rows'); assert.equal(good.ops.length, 1); assert.ok(Object.isFrozen(good));
  assert.equal(definePlugin(good), good, 'defining twice gives the same plugin');
  const e = await rejectsWith('bad_plugin', () => definePlugin({
    name: 'Bad Name', version: '1.0', op: [],
    ops: [
      { name: 'a', version: 0, category: 'make', summary: 's', cook() {} },
      { name: 'b', version: 1, category: 'make', summary: 's', cook() {}, settings: { k: { type: 'colour' }, e: { type: 'enum', values: ['x'], default: 'y' } } },
      { name: 'other:c', version: 1, category: 'make', summary: 's', cook() {} },
      { name: 'd', version: 1, category: 'make', summary: 's' },
    ],
    requires: { daedala: 'not a range' },
  }));
  const paths = e.details.problems.map(p => p.path);
  for (const p of ['op', 'name', 'version', 'ops[0] (a).version', 'ops[1] (b).settings.k.type', 'ops[1] (b).settings.e.default', 'ops[2] (other:c).name', 'ops[3] (d).cook', 'requires.daedala']) assert.ok(paths.includes(p), `${p} in ${paths.join(' | ')}`);
  assert.match(e.details.problems.find(p => p.path === 'op').message, /did you mean ops/);
  assert.match(e.details.problems.find(p => p.path === 'ops[1] (b).settings.k.type').message, /unknown setting type "colour"/);
  await rejectsWith('bad_plugin', () => definePlugin({ name: 'core', version: '1.0.0' }));
  // the core went through the same checks, and every op knows where it comes from
  assert.ok(registry.size > 50);
  const f = await run('describe', 'noise', '--json');
  assert.deepEqual(f.result.op.source, { plugin: 'core', version: JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version });
});

// ------------------------------------------------------------------ a project's plugins/ folder
test("a project's plugins/ folder: its ops in scenes, in find and describe, with their source", async () => {
  const dir = project({
    'plugins/rows/index.js': pluginSource({ name: 'rows', version: '1.2.0', ops: [op('row')] }),
    'plugins/single.js': pluginSource({ name: 'single', ops: [op('single:lone')] }),
    'scenes/a.ts': SCENE(`const r = g.row('r', { n: 4 }); const l = g.op('single:lone', 'l', null, { n: 2 }); g.merge('m', [r, l]); g.assert('six', 'm', { expect: 'points == 6' });`),
  });
  const g = await loadGraph(join(dir, 'scenes', 'a.ts'));
  const j = g.toJSON();
  assert.equal(j.nodes.find(n => n.name === 'r').plugin, 'rows@1.2.0');
  assert.equal(j.nodes.find(n => n.name === 'l').plugin, 'single@1.0.0');
  assert.equal(j.nodes.find(n => n.name === 'm').plugin, undefined, 'core nodes say nothing');
  const t = await run('test', join(dir, 'scenes'), '--json');
  assert.equal(t.code, 0, JSON.stringify(t.result)); assert.equal(t.result.passed, 1);
  await inDir(dir, async () => {
    const f = await run('find', 'row', '--json');
    assert.deepEqual(f.result.ops.find(o => o.name === 'row'), { name: 'row', category: 'make', summary: 'Points in a row (a test op).', source: 'rows@1.2.0' });
    assert.ok((await run('find', 'single', '--json')).result.ops.some(o => o.name === 'single:lone'), 'a namespaced op is found by its namespaced name');
    const d = await run('describe', 'rows:row', '--json');
    assert.deepEqual(d.result.op.source, { plugin: 'rows', version: '1.2.0', kind: 'project', name: 'rows:row' });
    assert.equal((await run('describe', 'lone', '--json')).result.error.code, 'unknown_op', 'a namespaced op has no bare name');
  });
  const l = await run('plugin', 'list', '--project', dir, '--json');
  assert.deepEqual(l.result.plugins.map(p => [p.name, p.kind, p.status]), [['core', 'core', 'ok'], ['rows', 'project', 'ok'], ['single', 'project', 'ok']]);
});

// ------------------------------------------------------------------ collisions
test('name collisions: core names win, two plugins cannot share a bare name, namespaced names never collide', async () => {
  const a = project({ 'plugins/noisy/index.js': pluginSource({ name: 'noisy', ops: [op('noise')] }), 'scenes/s.ts': SCENE(`g.box('b', {});`) });
  const e = await rejectsWith('op_collision', () => loadGraph(join(a, 'scenes', 's.ts')));
  assert.match(e.message, /Daedala's core already has one \(core names win\)/); assert.match(e.hint, /noisy:noise/);
  const l = await listPlugins(a);
  assert.equal(l.plugins.find(p => p.name === 'noisy').status, 'collision');

  const b = project({
    'plugins/one/index.js': pluginSource({ name: 'one', ops: [op('blob')] }),
    'plugins/two/index.js': pluginSource({ name: 'two', ops: [op('blob', { height: 2 })] }),
    'scenes/s.ts': SCENE(`g.box('b', {});`),
  });
  const e2 = await rejectsWith('op_collision', () => loadGraph(join(b, 'scenes', 's.ts')));
  assert.match(e2.message, /plugin 'one' already has one/);
  // (a process loads a plugin's module once, so the namespaced one is a new folder rather than an edit)
  rmSync(join(b, 'plugins', 'two'), { recursive: true });
  write(b, { 'plugins/two-ns/index.js': pluginSource({ name: 'two', ops: [op('two:blob', { height: 2 })] }) });
  trusted(b);   // its list of plugins changed: what the test does to its own project
  const set = await loadPluginSet(b);
  assert.equal(set.get('blob'), set.get('one:blob')); assert.notEqual(set.get('two:blob'), set.get('blob'));

  const c = project({ 'plugins/cmd/index.js': pluginSource({ name: 'cmd', extra: "commands: { test: { summary: 'x', run: () => ({}) } }," }), 'scenes/s.ts': SCENE(`g.box('b', {});`) });
  await inDir(c, async () => { await run('version'); });   // the command line has reserved its names
  await rejectsWith('command_collision', () => loadGraph(join(c, 'scenes', 's.ts')));
  const d = project({ 'plugins/x/index.js': pluginSource({ name: 'same', ops: [] }), 'plugins/y/index.js': pluginSource({ name: 'same', ops: [] }), 'scenes/s.ts': SCENE(`g.box('b', {});`) });
  await rejectsWith('plugin_collision', () => loadGraph(join(d, 'scenes', 's.ts')));
});

// ------------------------------------------------------------------ git sources, trust, tampering
test('a git source: add reviews it, --trust pins the commit and the hash, and scenes use it', async () => {
  const repo = gitPlugin({ 'index.js': pluginSource({ name: 'rows', ops: [op('row')] }), 'README.md': '# rows\n' });
  const dir = project({ 'scenes/a.ts': SCENE(`g.assert('three', g.row('r', {}), { expect: 'points == 3' });`) });
  const r = await run('plugin', 'add', repo.url, '--project', dir, '--json');
  assert.equal(r.code, 0); assert.equal(r.result.added, false); assert.equal(r.result.needs, 'trust');
  assert.deepEqual(r.result.review.contributes.ops.map(o => o.name), ['row'], 'what it contributes, looked at before trusting it');
  assert.equal(existsSync(join(dir, 'daedala.plugins.json')), false, 'nothing written without --trust');
  await rejectsWith('unknown_op', () => loadGraph(join(dir, 'scenes', 'a.ts')));
  const t = await run('plugin', 'add', repo.url, '--project', dir, '--trust', '--json');
  assert.equal(t.result.added, true);
  const lock = JSON.parse(readFileSync(join(dir, 'daedala.plugins.json'), 'utf8')).plugins.rows;
  assert.equal(lock.source.type, 'git'); assert.equal(lock.source.commit, repo.head()); assert.match(lock.source.commit, /^[0-9a-f]{40}$/);
  assert.match(lock.integrity, /^sha256-/); assert.deepEqual(lock.contributes.ops, ['row']);
  assert.ok(JSON.parse(readFileSync(trustFile(), 'utf8')).trusted[lock.integrity], 'trusted on this machine');
  const s = await run('test', join(dir, 'scenes'), '--json');
  assert.equal(s.result.passed, 1, JSON.stringify(s.result));
  // a ref pins the commit it names
  const first = repo.head(), second = repo.commit({ 'CHANGES.md': 'two\n' });
  const p = await run('plugin', 'add', `${repo.url}#${first}`, '--project', dir, '--trust', '--json');
  assert.equal(p.result.replaced, true);
  assert.equal(JSON.parse(readFileSync(join(dir, 'daedala.plugins.json'), 'utf8')).plugins.rows.source.commit, first);
  assert.notEqual(first, second);
});

test('tampering: changed files are refused until trusted again; install fetches a pinned commit again', async () => {
  const repo = gitPlugin({ 'index.js': pluginSource({ name: 'rows', ops: [op('row')] }) });
  const dir = project({ 'scenes/a.ts': SCENE(`g.row('r', {});`) });
  assert.equal((await run('plugin', 'add', repo.url, '--project', dir, '--trust', '--json')).code, 0);
  const scene = join(dir, 'scenes', 'a.ts');
  const lockOf = () => JSON.parse(readFileSync(join(dir, 'daedala.plugins.json'), 'utf8'));
  const set = await loadPluginSet(dir), store = set.plugin('rows').info.root;

  appendFileSync(join(store, 'index.js'), '\n// changed\n');
  const e = await rejectsWith('plugin_changed', () => loadGraph(scene));
  assert.match(e.hint, /plugin install/);
  const sh = await run('plugin', 'show', 'rows', '--project', dir, '--json');
  assert.equal(sh.result.plugin.status, 'changed'); assert.deepEqual(sh.result.plugin.changedSinceTrusted.changed, ['index.js']);
  const doc = await inDir(dir, () => run('doctor', '--json'));
  assert.equal(doc.result.ok, false); assert.equal(doc.result.plugins.find(p => p.name === 'rows').status, 'changed');
  // editing the lockfile to match the changed files does not help: that hash was never trusted here
  const lock = lockOf(); lock.plugins.rows.integrity = sh.result.plugin.now.integrity; writeFileSync(join(dir, 'daedala.plugins.json'), JSON.stringify(lock));
  await rejectsWith('plugin_untrusted', () => loadGraph(scene));
  // a git plugin is never re-trusted as changed: install fetches its pinned commit again
  lock.plugins.rows.integrity = sh.result.plugin.integrity; writeFileSync(join(dir, 'daedala.plugins.json'), JSON.stringify(lock));
  assert.equal((await run('plugin', 'trust', 'rows', '--project', dir, '--json')).result.error.code, 'plugin_changed');
  // a repository on this machine (this test's file:// URL) is fetched from a lockfile only when the user allows it
  assert.equal((await run('plugin', 'install', '--project', dir, '--json')).result.results[0].error.code, 'file_url_refused');
  process.env.DAEDALA_PLUGIN_FILE_URLS = '1';
  try {
  const inst = await run('plugin', 'install', '--project', dir, '--json');
  assert.equal(inst.code, 0); assert.equal(inst.result.results[0].status, 'ok'); assert.equal(inst.result.results[0].refetched, true);
  assert.equal((await listPlugins(dir)).plugins.find(p => p.name === 'rows').status, 'ok');

  // another machine: the store and the trust store are empty
  rmSync(store, { recursive: true }); rmSync(trustFile());
  await rejectsWith('plugin_missing', () => loadGraph(scene));
  const i2 = await run('plugin', 'install', '--project', dir, '--json');
  assert.equal(i2.result.results[0].status, 'untrusted'); assert.deepEqual(i2.result.results[0].review.contributes.ops.map(o => o.name), ['row']);
  await rejectsWith('plugin_untrusted', () => loadGraph(scene));
  assert.equal((await run('plugin', 'install', '--project', dir, '--trust', '--json')).result.results[0].status, 'trusted');
  assert.equal((await listPlugins(dir)).plugins.find(p => p.name === 'rows').status, 'ok');
  } finally { delete process.env.DAEDALA_PLUGIN_FILE_URLS; }

  // a path plugin that changes is re-trusted as it is now
  const elsewhere = write(realpathSync(tempDir()), { 'index.js': pluginSource({ name: 'near', ops: [op('near')] }) });
  assert.equal((await run('plugin', 'add', elsewhere, '--project', dir, '--trust', '--json')).result.added, true);
  assert.equal(lockOf().plugins.near.source.type, 'path');
  writeFileSync(join(elsewhere, 'index.js'), pluginSource({ name: 'near', version: '1.0.1', ops: [op('near', { height: 5 })] }));
  assert.equal((await listPlugins(dir)).plugins.find(p => p.name === 'near').status, 'changed');
  const tr = await run('plugin', 'trust', 'near', '--project', dir, '--yes', '--json');   // (it shows what changed and asks; no terminal here: --yes)
  assert.equal(tr.result.changed, true); assert.deepEqual(tr.result.review.changed.changed, ['index.js']);
  assert.equal(lockOf().plugins.near.version, '1.0.1');
  assert.equal((await listPlugins(dir)).plugins.find(p => p.name === 'near').status, 'ok');
  // remove takes it out of the lockfile
  assert.equal((await run('plugin', 'remove', 'near', '--project', dir, '--json')).result.removed, 'near');
  assert.equal(lockOf().plugins.near, undefined);
});

// ------------------------------------------------------------------ cache keys
test('cache keys: a plugin update re-cooks its nodes and what depends on them, and nothing else', async () => {
  const repo = gitPlugin({ 'index.js': pluginSource({ name: 'rows', version: '1.0.0', ops: [op('row')] }) });
  const dir = project({ 'plugins/other/index.js': pluginSource({ name: 'other', ops: [op('dot')] }) });
  await run('plugin', 'add', repo.url, '--project', dir, '--trust', '--json');
  const build = () => graph('k', g => {
    const ground = g.grid('ground', { size: [2, 2], rows: 2, cols: 2 });
    const r = g.row('r', {});
    g.merge('both', [ground, r]);
    g.dot('d', {});
  });
  const cacheDir = tempDir();
  await usePlugins(dir);
  const k1 = build().keys();
  await cook(build(), { cacheDir, targets: ['both', 'd'] });
  // the same version again: everything from the cache
  const c2 = await cook(build(), { cacheDir, targets: ['both', 'd'] });
  assert.equal(c2.nodes.filter(n => !n.cached).length, 0);
  // a new commit changes the op's code (not its version): add it again, and only its node and what reads it re-cook
  repo.commit({ 'index.js': pluginSource({ name: 'rows', version: '1.0.0', ops: [op('row', { height: 7 })] }) });
  await run('plugin', 'add', repo.url, '--project', dir, '--trust', '--json');
  await usePlugins(dir);
  const k2 = build().keys();
  assert.equal(k2.get('ground'), k1.get('ground'), 'a core node keeps its key');
  assert.equal(k2.get('d'), k1.get('d'), "another plugin's node keeps its key");
  assert.notEqual(k2.get('r'), k1.get('r'), "the updated plugin's node gets a new key");
  assert.notEqual(k2.get('both'), k1.get('both'), 'and so does what reads it');
  const c3 = await cook(build(), { cacheDir, targets: ['both', 'd'] });
  assert.deepEqual(c3.nodes.filter(n => !n.cached).map(n => n.name).sort(), ['both', 'r']);
  assert.equal(c3.values.get('r').P[1], 7, 'cooked by the new code');
  // the key is the op's namespaced name: g.op('rows:row') is the same node as g.row
  const ns = graph('k', g => { g.grid('ground', { size: [2, 2], rows: 2, cols: 2 }); g.op('rows:row', 'r', null, {}); }).keys();
  assert.equal(ns.get('r'), k2.get('r'));
});

// ------------------------------------------------------------------ npm
test('npm: plugin packages installed with npm are found but not loaded until added; add pins the exact version', async () => {
  const dir = project();
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'proj', private: true, type: 'module', dependencies: { 'daedala-plugin-dots': '^2.0.0', leftpad: '1.0.0' } }));
  write(join(dir, 'node_modules', 'daedala-plugin-dots'), { 'package.json': JSON.stringify({ name: 'daedala-plugin-dots', version: '2.1.0', type: 'module', main: 'index.js' }), 'index.js': pluginSource({ name: 'dots', version: '2.1.0', ops: [op('dots')] }) });
  write(join(dir, 'node_modules', 'leftpad'), { 'package.json': JSON.stringify({ name: 'leftpad', version: '1.0.0' }) });
  write(dir, { 'scenes/a.ts': SCENE(`g.dots('d', {});`) });
  const l = await listPlugins(dir);
  assert.deepEqual(l.pending.map(p => p.package), ['daedala-plugin-dots']);
  const e = await rejectsWith('unknown_op', () => loadGraph(join(dir, 'scenes', 'a.ts')));
  assert.match(e.hint, /daedala-plugin-dots/);
  const r = await run('plugin', 'add', 'daedala-plugin-dots', '--project', dir, '--trust', '--json');
  assert.equal(r.code, 0, JSON.stringify(r.result));
  const lock = JSON.parse(readFileSync(join(dir, 'daedala.plugins.json'), 'utf8')).plugins.dots;
  assert.deepEqual(lock.source, { type: 'npm', package: 'daedala-plugin-dots', version: '2.1.0' });
  const g = await loadGraph(join(dir, 'scenes', 'a.ts'));
  assert.equal(g.toJSON().nodes[0].plugin, 'dots@2.1.0');
  // npm updates it: refused until trusted again
  const pkgFile = join(dir, 'node_modules', 'daedala-plugin-dots', 'package.json');
  writeFileSync(pkgFile, JSON.stringify({ name: 'daedala-plugin-dots', version: '2.2.0', type: 'module', main: 'index.js' }));
  assert.equal((await listPlugins(dir)).plugins.find(p => p.name === 'dots').status, 'changed');
  assert.equal((await run('plugin', 'trust', 'dots', '--project', dir, '--yes', '--json')).code, 0);
  assert.equal(JSON.parse(readFileSync(join(dir, 'daedala.plugins.json'), 'utf8')).plugins.dots.source.version, '2.2.0');
});

// ------------------------------------------------------------------ pages
test("a plugin's page modules, imported the way a page does: in Node, and through the Vite plugin", async () => {
  const dir = project();
  cpSync(EXAMPLE, join(dir, 'plugins', 'contours'), { recursive: true });
  trusted(dir);
  const set = await usePlugins(dir);
  const file = resolvePluginModule('daedala:contours/nodes/contour');
  assert.equal(file, join(dir, 'plugins', 'contours', 'nodes', 'contour.js'));
  const m = await import('daedala:contours/nodes/contour');
  assert.equal(typeof m.contourLines, 'function'); assert.equal(m.contourMask(1, 0.5, 0.01), 1);
  assert.ok(m.contourLines({ height: (await import('three/tsl')).float(1.25) }).isNode, 'a TSL node, built with the same three');
  assert.equal(typeof (await import('daedala:core/solvers/swe')).createSWE, 'function', "the core's solvers too");
  await rejectsWith('unknown_module', () => import('daedala:contours/nodes/nope'));
  assert.equal(set.module('contours/nodes/contour').plugin, 'contours');
  // Vite: config lets the dev server read the plugin and dedupes three; resolveId maps the import to the file
  const vp = vitePlugin({ project: dir });
  const cfg = await vp.config({ root: join(dir, 'web') });
  assert.deepEqual(cfg.resolve.dedupe, ['three', 'daedala']); assert.ok(cfg.server.fs.allow.includes(join(dir, 'plugins', 'contours')));
  assert.equal(await vp.resolveId('daedala:contours/nodes/contour'), file);
  assert.equal(await vp.resolveId('three'), null);
  await assert.rejects(() => vp.resolveId('daedala:contours/nodes/nope'), /no page module/);
});

// ------------------------------------------------------------------ commands and presets
test('commands and presets from a plugin', async () => {
  const dir = project({
    'plugins/rows/index.js': pluginSource({ name: 'rows', ops: [op('row')], extra: `commands: { count: { summary: 'count to n', run: async (args, ctx) => ({ n: Number(args._[0] ?? 0), loud: !!args.flags.loud, root: ctx.root, text: 'counted' }) } },
  presets: { long: { op: 'row', settings: { n: 10, spacing: 0.5 }, summary: 'ten close together' }, boxy: { op: 'box', settings: { size: [2, 2, 2] } } },` }),
    'scenes/a.ts': SCENE(`g.assert('ten', g.preset('l', 'long', { spacing: 2 }), { expect: ['points == 10', 'approx(bbox.size.x, 18, 1e-6)'] }); g.assert('box', g.preset('b', 'rows:boxy'), { expect: 'approx(bbox.size.x, 2, 1e-6)' });`),
  });
  await inDir(dir, async () => {
    const c = await run('count', '4', '--loud', '--json');
    assert.equal(c.code, 0); assert.deepEqual([c.result.n, c.result.loud, c.result.plugin, c.result.root], [4, true, 'rows', dir]);
    assert.equal((await run('rows:count', '2', '--json')).result.n, 2);
    const d = await run('describe', 'row', '--json');
    assert.deepEqual(d.result.op.presets.map(p => p.name), ['long']);
  });
  const pr = await run('plugin', 'run', 'rows:count', '7', '--loud', '--project', dir, '--json');
  assert.deepEqual([pr.result.n, pr.result.loud], [7, true], 'the command gets its own options');
  const t = await run('test', join(dir, 'scenes'), '--json');
  assert.equal(t.result.passed, 2, JSON.stringify(t.result));
  await usePlugins(dir);
  await rejectsWith('unknown_preset', () => graph('x', g => g.preset('p', 'lnog')));
});

// ------------------------------------------------------------------ scaffolding and the example
test('plugin new scaffolds a plugin that passes its own checks; the example plugin passes its checks', async () => {
  const dir = join(realpathSync(tempDir()), 'ripples');
  const r = await run('plugin', 'new', 'ripples', '--dir', dir, '--yes', '--json');   // (it trusts the folder it makes: --yes)
  assert.equal(r.code, 0);
  for (const f of ['package.json', 'index.js', 'ops/ripples.js', 'nodes/contour.js', 'checks/ripples.ts', 'test/contour.test.js', 'README.md']) assert.ok(r.result.files.includes(f), f);
  const t = await run('plugin', 'test', '--project', dir, '--json');
  assert.equal(t.code, 0, JSON.stringify(t.result)); assert.equal(t.result.passed, 6);
  // inside a project it goes to plugins/<name> and loads with the project's scenes
  const proj = project();
  await inDir(proj, () => run('plugin', 'new', 'steps', '--yes', '--json'));
  assert.ok(existsSync(join(proj, 'plugins', 'steps', 'index.js')));
  assert.equal((await run('plugin', 'test', 'steps', '--project', proj, '--json')).result.passed, 6);
  // the example in examples/plugins
  const ex = await run('plugin', 'test', '--project', EXAMPLE, '--json');
  assert.equal(ex.code, 0, JSON.stringify(ex.result)); assert.equal(ex.result.passed, 6);
  const sh = await run('plugin', 'show', 'contours', '--project', EXAMPLE, '--json');
  assert.deepEqual(sh.result.plugin.nodes, [{ name: 'contour', import: 'daedala:contours/nodes/contour', file: 'nodes/contour.js' }]);
});

// ------------------------------------------------------------------ MCP
test('MCP: plugin commands go through daedala_run', async () => {
  const dir = project({ 'plugins/rows/index.js': pluginSource({ name: 'rows', ops: [op('row')] }) });
  // the MCP server works inside its root (--root): the project
  const child = spawn(process.execPath, [join(REPO, 'bin', 'daedala.js'), 'mcp', '--root', dir], { stdio: ['pipe', 'pipe', 'ignore'], env: process.env });
  const replies = [];
  let buf = '';
  child.stdout.on('data', d => { buf += d; let k; while ((k = buf.indexOf('\n')) >= 0) { replies.push(JSON.parse(buf.slice(0, k))); buf = buf.slice(k + 1); } });
  const send = m => child.stdin.write(JSON.stringify(m) + '\n');
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'daedala_run', arguments: { action: 'plugin', args: ['list'], project: dir } } });
  send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'daedala_run', arguments: { action: 'cook' } } });
  for (let t = 0; t < 200 && replies.length < 4; t++) await new Promise(r => setTimeout(r, 50));
  child.kill();
  const by = Object.fromEntries(replies.map(r => [r.id, r]));
  assert.ok(by[2].result.tools.find(t => t.name === 'daedala_run').inputSchema.properties.action.enum.includes('plugin'));
  assert.equal(by[2].result.tools.length, 7, 'no tools of its own: a plugin is reached through daedala_run');
  const list = JSON.parse(by[3].result.content[0].text);
  assert.deepEqual(list.plugins.map(p => p.name), ['core', 'rows']);
  assert.equal(by[4].result.isError, true);
});

// ------------------------------------------------------------------ more rules
test("--namespaced takes a colliding plugin in under its own name; daedala.json's list; version needs; a broken lock entry", async () => {
  const dir = project({ 'daedala.json': JSON.stringify({ name: 'proj' }, null, 2) + '\n', 'scenes/a.ts': SCENE(`const a = g.op('noisy:noise', 'a', null, { n: 2 }); const b = g.noise('b', g.box('box', {}), {}); g.assert('two', a, { expect: 'points == 2' }); g.assert('core', b, { expect: 'points == 8' });`) });
  const elsewhere = write(realpathSync(tempDir()), { 'index.js': pluginSource({ name: 'noisy', ops: [op('noise')] }) });
  const r = await run('plugin', 'add', elsewhere, '--project', dir, '--trust', '--json');
  assert.equal(r.result.error.code, 'op_collision'); assert.match(r.result.error.hint, /--namespaced/);
  const n = await run('plugin', 'add', elsewhere, '--project', dir, '--trust', '--namespaced', '--json');
  assert.equal(n.result.added, true, JSON.stringify(n.result));
  assert.equal(JSON.parse(readFileSync(join(dir, 'daedala.plugins.json'), 'utf8')).plugins.noisy.namespaced, true);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'daedala.json'), 'utf8')).plugins, ['noisy'], "added to daedala.json's list");
  const t = await run('test', join(dir, 'scenes'), '--json');
  assert.equal(t.result.passed, 2, JSON.stringify(t.result));
  // daedala.json lists a plugin the project does not have
  writeFileSync(join(dir, 'daedala.json'), JSON.stringify({ name: 'proj', plugins: ['noisy', 'ghost'] }));
  const e = await rejectsWith('plugin_missing', () => loadPluginSet(dir));
  assert.match(e.message, /daedala.json lists plugin 'ghost'/);
  assert.equal((await run('plugin', 'remove', 'noisy', '--project', dir, '--json')).code, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'daedala.json'), 'utf8')).plugins, ['ghost']);
  // a plugin made for another Daedala
  const old = project({ 'plugins/future/index.js': pluginSource({ name: 'future', extra: "requires: { daedala: '>=9.0.0' }," }) });
  await rejectsWith('plugin_incompatible', () => loadPluginSet(old));
  // a lock entry that points out of the store is refused before anything is read
  const bad = project({ 'daedala.plugins.json': JSON.stringify({ lockfileVersion: 1, plugins: { evil: { version: '1.0.0', integrity: 'sha256-AAAA', source: { type: 'git', url: 'https://example.com/x.git', commit: '../../../../etc' } } } }) });
  const be = await rejectsWith('bad_lockfile', () => loadPluginSet(bad));
  assert.match(be.message, /not pinned to a commit/);
  // nothing a spec or a lockfile says can become a git option or another transport
  for (const spec of ['github:o/r#--upload-pack=touch', 'ext::sh -c touch% /tmp/x', 'git+--upload-pack=x']) assert.equal((await run('plugin', 'add', spec, '--project', bad, '--json')).result.error.code, 'bad_source', spec);
  writeFileSync(join(bad, 'daedala.plugins.json'), JSON.stringify({ lockfileVersion: 1, plugins: { evil: { version: '1.0.0', integrity: 'sha256-AAAA', source: { type: 'git', url: '--upload-pack=touch /tmp/x', commit: 'a'.repeat(40) } } } }));
  assert.match((await rejectsWith('bad_lockfile', () => loadPluginSet(bad))).message, /git URL/);
  // install checks every entry's shape before it fetches anything
  assert.equal((await run('plugin', 'install', '--project', bad, '--json')).result.results[0].error.code, 'bad_lockfile');
});

test('a script that builds graphs itself gets the working folder\'s plugins', async () => {
  const dir = project({ 'plugins/rows/index.js': pluginSource({ name: 'rows', ops: [op('row')] }) });
  write(dir, { 'bake.mjs': `import { graph, cook } from ${JSON.stringify(join(REPO, 'src', 'index.js'))};
const g = graph('bake', g => { g.row('r', { n: 5 }); });
const { values } = await cook(g, { cacheDir: ${JSON.stringify(tempDir())} });
console.log(JSON.stringify({ points: values.get('r').pointCount, plugin: g.toJSON().nodes[0].plugin }));
` });
  const out = execFileSync(process.execPath, ['bake.mjs'], { cwd: dir, encoding: 'utf8', env: process.env });
  assert.deepEqual(JSON.parse(out.trim().split('\n').pop()), { points: 5, plugin: 'rows@1.0.0' });
});
