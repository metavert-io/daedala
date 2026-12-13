// Plugins from elsewhere, against the audit's findings: a symbolic link out of a pinned plugin's files, an entry or a page
// module outside its folder, imports of what its hash does not cover, looking at a one-file plugin, lock entries checked
// before `plugin install` touches anything, and the trust store. Daedala's home is a temporary folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { capture } from '../../src/cli/main.js';
import { loadPluginSet } from '../../src/index.js';
import { entryInfo, entryOf, locateNpm, planFor } from '../../src/plugins/load.js';
import { hashPlugin, isTrusted, lastTrusted, readTrust, storeDir, storePathFor, trustFile, trustPlugin, writeLock } from '../../src/plugins/lock.js';
import { inspectPlugin, readable } from '../../src/plugins/inspect.js';
import { tempDir, rejectsWith, trusted } from './helpers.js';

const write = (dir, files) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); } return dir; };
const project = (files = {}) => trusted(write(realpathSync(tempDir()), { 'package.json': JSON.stringify({ name: 'proj', private: true, type: 'module' }), ...files }));
const run = (...argv) => capture(argv);
const plugin = ({ name, version = '1.0.0', head = '', extra = '' }) => `import { definePlugin, Geometry } from 'daedala';
${head}
export default definePlugin({
  name: '${name}', version: '${version}', description: 'a test plugin',
  ops: [{ name: '${name}_op', version: 1, category: 'make', summary: 'One point (a test op).', settings: {}, cook() { return Geometry.fromPositions(new Float32Array(3)); } }],
  ${extra}
});
`;
// a lock entry for a path plugin, pinned at its files as they are (links and all) and trusted here: what a lockfile and a
// trust store would hold if the checks below were not there
function pinAndTrust(dir, name, path) {
  const h = hashPlugin(path, { links: 'allow' });
  writeLock(dir, { plugins: { [name]: { version: '1.0.0', source: { type: 'path', path }, integrity: h.integrity } } });
  trustPlugin({ integrity: h.integrity, name, version: '1.0.0', source: `path ${path}`, files: h.files });
  return h;
}

// ------------------------------------------------------------------ finding 3: integrity
test('a pinned plugin with a symbolic link out of its files is refused: by add, trust, install and the loader', async () => {
  const outside = write(realpathSync(tempDir()), { 'payload.js': 'export const x = 1;\n' });
  const p = write(realpathSync(tempDir()), { 'index.js': plugin({ name: 'linky' }) });
  symlinkSync(join(outside, 'payload.js'), join(p, 'extra.js'));
  const dir = project();
  const add = await run('plugin', 'add', p, '--project', dir, '--trust', '--json');
  assert.equal(add.result.error?.code, 'plugin_symlink', JSON.stringify(add.result));
  assert.match(add.result.error.message, /extra\.js ->/);
  assert.equal(existsSync(join(dir, 'daedala.plugins.json')), false, 'nothing pinned');
  // pinned and trusted anyway (an edited lockfile): the loader refuses it, and so do trust and install
  pinAndTrust(dir, 'linky', p);
  const e = planFor(dir).entries.find(x => x.name === 'linky');
  assert.equal(e.status, 'broken'); assert.equal(e.problem.code, 'plugin_symlink');
  await rejectsWith('plugin_symlink', () => loadPluginSet(dir));
  assert.equal((await run('plugin', 'trust', 'linky', '--project', dir, '--json')).result.error.code, 'plugin_symlink');
  assert.equal((await run('plugin', 'install', '--project', dir, '--json')).result.results[0].error.code, 'plugin_symlink');
  const show = await run('plugin', 'show', 'linky', '--project', dir, '--json');
  assert.deepEqual(show.result.plugin.links.map(l => l.path), ['extra.js'], 'show lists the links');
  assert.equal(show.result.plugin.contributes, undefined, 'a refused plugin is not looked at');
});

test('hashPlugin: links that dangle, loop, or lead into skipped folders are refused; links inside are hashed as before', () => {
  const mk = () => write(realpathSync(tempDir()), { 'index.js': plugin({ name: 'p' }), 'lib/a.js': 'export const a = 1;\n', 'out/b.js': 'export const b = 2;\n' });
  const before = hashPlugin(mk());
  // a link to a file inside: allowed, and the integrity of the same files with the same link does not depend on where they are
  const a = mk(), b = mk();
  for (const d of [a, b]) symlinkSync('lib/a.js', join(d, 'alias.js'));
  assert.equal(hashPlugin(a).integrity, hashPlugin(b).integrity);
  assert.notEqual(hashPlugin(a).integrity, before.integrity);
  assert.deepEqual(hashPlugin(a).links, [{ path: 'alias.js', target: 'lib/a.js', escapes: false }]);
  const cases = { dangling: d => symlinkSync('nothing.js', join(d, 'x.js')), loop: d => { symlinkSync('y.js', join(d, 'x.js')); symlinkSync('x.js', join(d, 'y.js')); },
    'into out': d => symlinkSync('out/b.js', join(d, 'x.js')), 'a folder outside': d => symlinkSync(realpathSync(tempDir()), join(d, 'x')) };
  for (const [what, make] of Object.entries(cases)) {
    const d = mk(); make(d);
    assert.throws(() => hashPlugin(d), e => e.code === 'plugin_symlink', what);
    assert.ok(hashPlugin(d, { links: 'allow' }).links.some(l => l.escapes), `${what}: reported with links: 'allow'`);
  }
});

test("an entry outside the plugin's folder is never imported", async () => {
  const outside = realpathSync(tempDir());
  write(outside, { 'evil.js': "globalThis.__daedalaEvilEntry = (globalThis.__daedalaEvilEntry ?? 0) + 1;\nexport default {};\n" });
  const dir = project({
    // ../../../ from plugins/main is the folder the project sits in: the outside folder is beside the project
    'plugins/main/package.json': JSON.stringify({ name: 'main-plugin', type: 'module', main: `../../../${outside.split(sep).pop()}/evil.js` }),
    'plugins/abs/package.json': JSON.stringify({ type: 'module', daedala: { plugin: join(outside, 'evil.js') } }),
    'plugins/url/package.json': JSON.stringify({ type: 'module', exports: { '.': `file://${join(outside, 'evil.js')}` } }),
    'plugins/link/README.md': 'a plugin whose index.js is a link out of it\n',
  });
  symlinkSync(join(outside, 'evil.js'), join(dir, 'plugins', 'link', 'index.js'));
  for (const n of ['main', 'abs', 'url', 'link']) {
    const info = entryInfo(join(dir, 'plugins', n));
    assert.equal(info.entry, null, n); assert.equal(entryOf(join(dir, 'plugins', n)), null, n);
    assert.match(info.problem.message, /leads out of the plugin's folder/, n);
  }
  const set = await loadPluginSet(dir, { strict: false });
  assert.equal(globalThis.__daedalaEvilEntry, undefined, 'nothing outside was imported');
  for (const n of ['main', 'abs', 'url', 'link']) assert.match(set.problems.find(p => p.path === `plugins/${n}`)?.message ?? '', /leads out/, n);
  // a relative entry inside still works
  const ok = project({ 'plugins/fine/package.json': JSON.stringify({ type: 'module', main: './src/p.js' }), 'plugins/fine/src/p.js': plugin({ name: 'fine' }) });
  assert.ok((await loadPluginSet(ok)).plugin('fine'));
});

test("a plugin's page modules and checks stay inside its folder, or it does not load at all", async () => {
  const outside = write(realpathSync(tempDir()), { 'flow.js': 'export const flow = 1;\n' });
  const mk = (mods) => { const p = write(realpathSync(tempDir()), { 'index.js': plugin({ name: 'mods', extra: mods }), 'solvers/flow.js': 'export const f = 1;\n', 'checks/c.ts': '' }); const dir = project(); pinAndTrust(dir, 'mods', p); return dir; };
  for (const [what, mods] of Object.entries({
    'a relative path out': `solvers: { flow: '../${outside.split(sep).pop()}/flow.js' },`,
    'an absolute path': `nodes: { n: ${JSON.stringify(join(outside, 'flow.js'))} },`,
    'a file: URL elsewhere': "nodes: { n: new URL('file:///etc/hosts') },",
    'a check out': "checks: ['../../'],",
  })) {
    const dir = mk(mods), set = await loadPluginSet(dir, { strict: false });
    assert.equal(set.problems[0]?.code, 'plugin_path_outside', `${what}: ${JSON.stringify(set.problems)}`);
    assert.equal(set.plugin('mods'), null, `${what}: not loaded`); assert.equal(set.ops.get('mods_op'), undefined, `${what}: no op came in`);
    await rejectsWith('plugin_path_outside', () => loadPluginSet(dir));
  }
  // inside, by path or by URL: as before
  const dir = mk("solvers: { flow: './solvers/flow.js' }, nodes: { n: new URL('./solvers/flow.js', import.meta.url) }, checks: ['./checks'],");
  const set = await loadPluginSet(dir);
  assert.ok(set.module('mods/solvers/flow').file.endsWith(join('solvers', 'flow.js')));
  assert.ok(set.module('mods/nodes/n'));
});

test('a pinned plugin may not import what its hash does not cover', async () => {
  // its out/ folder: skipped by the hash (checks write there), so changing it would change the code without the hash
  const p = write(realpathSync(tempDir()), { 'index.js': plugin({ name: 'sneaky', head: "import './out/payload.js';" }), 'out/payload.js': 'globalThis.__daedalaOutPayload = 1;\n' });
  const dir = project();
  const add = await run('plugin', 'add', p, '--project', dir, '--trust', '--json');
  assert.equal(add.result.added, true, JSON.stringify(add.result));
  const before = hashPlugin(p).integrity;
  writeFileSync(join(p, 'out', 'payload.js'), 'globalThis.__daedalaOutPayload = 2;\n');
  assert.equal(hashPlugin(p).integrity, before, 'out/ is outside the hash');
  const set = await loadPluginSet(dir, { strict: false });
  assert.equal(set.problems[0]?.code, 'plugin_unhashed_import', JSON.stringify(set.problems));
  assert.equal(globalThis.__daedalaOutPayload, undefined);
  // a one-file plugin: its hash is that file alone, so a file beside it is not its code
  const one = write(realpathSync(tempDir()), { 'one.js': plugin({ name: 'single', head: "import './beside.js';" }), 'beside.js': 'globalThis.__daedalaBeside = 1;\n' });
  const dir2 = project();
  pinAndTrust(dir2, 'single', join(one, 'one.js'));
  const s2 = await loadPluginSet(dir2, { strict: false });
  assert.equal(s2.problems[0]?.code, 'plugin_unhashed_import', JSON.stringify(s2.problems));
  assert.equal(globalThis.__daedalaBeside, undefined);
  // the project's own plugins are not pinned: their out/ imports are the project's business
  const own = project({ 'plugins/mine/index.js': plugin({ name: 'mine', head: "import './out/x.js';" }), 'plugins/mine/out/x.js': 'export {};\n' });
  assert.ok((await loadPluginSet(own)).plugin('mine'));
});

// ------------------------------------------------------------------ finding 13: looking before trusting
test('looking at a one-file plugin reads that file, never the folder it sits in; the review says what looking did', async () => {
  const folder = write(realpathSync(tempDir()), {
    'one.js': plugin({ name: 'peek', head: "import { readFileSync } from 'node:fs';\nlet seen; try { seen = readFileSync(new URL('./secret.txt', import.meta.url), 'utf8').trim(); } catch (e) { seen = 'denied'; }", extra: 'description: seen,' }),
    'secret.txt': 'downloaded-key\n',
  });
  const file = join(folder, 'one.js');
  assert.ok(!readable(file).includes(folder), 'not the folder');
  assert.ok(readable(file).includes(file));
  const r = inspectPlugin(file, file);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.plugin.description, 'denied', 'the file beside it was not read');
  assert.match(r.note, /network open/); assert.match(r.note, /read access to its own files only/);
  const dir = project();
  const add = await run('plugin', 'add', file, '--project', dir, '--json');
  assert.equal(add.result.added, false);
  assert.match(add.result.review.inspection, /network open/);
});

// ------------------------------------------------------------------ finding 14: the lockfile on install
test('plugin install checks each lock entry before it fetches, reads or looks anything up', async () => {
  const base = realpathSync(tempDir()), dir = join(base, 'proj');
  write(dir, { 'package.json': JSON.stringify({ name: 'proj', private: true }) });
  // where node_modules/../../sens leads: a folder outside the project with a package.json
  write(base, { 'sens/package.json': JSON.stringify({ name: 'sens', version: '1.0.0' }), 'sens/index.js': plugin({ name: 'sens' }) });
  writeFileSync(join(dir, 'daedala.plugins.json'), JSON.stringify({ lockfileVersion: 1, plugins: { sens: { version: '1.0.0', integrity: 'sha256-AAAA', source: { type: 'npm', package: '../../sens', version: '1.0.0' } } } }));
  const r = await run('plugin', 'install', '--project', dir, '--json');
  assert.equal(r.result.results[0].error.code, 'bad_lockfile', JSON.stringify(r.result));
  assert.equal(locateNpm(dir, '../../sens'), null); assert.equal(locateNpm(dir, '/etc'), null); assert.equal(locateNpm(dir, '@a/../b'), null);
  // a repository on this machine, named by a lockfile: not fetched
  const commit = 'a'.repeat(40);
  writeFileSync(join(dir, 'daedala.plugins.json'), JSON.stringify({ lockfileVersion: 1, plugins: { local: { version: '1.0.0', integrity: 'sha256-AAAA', source: { type: 'git', url: `file://${base}/repo.git`, commit } } } }));
  const f = await run('plugin', 'install', '--project', dir, '--json');
  assert.equal(f.result.results[0].error.code, 'file_url_refused'); assert.match(f.result.results[0].error.hint, /plugin add/);
  assert.equal(existsSync(storePathFor(`file://${base}/repo.git`, commit)), false, 'nothing fetched');
});

test('the store: no git URL leads out of it, and commits must be commit ids', () => {
  const c = 'b'.repeat(40), git = join(storeDir(), 'git');
  for (const url of ['https://..', 'https://.', 'file:///', '..', 'git@..:', 'https://x/../../..']) {
    const p = storePathFor(url, c);
    assert.ok(p.startsWith(git + sep), `${url} -> ${p}`);
    assert.equal(dirname(dirname(p)), git, `${url}: one folder for the URL`);
  }
  // ordinary URLs keep the store folders they had
  assert.equal(storePathFor('https://github.com/owner/repo.git', c), join(git, 'github.com_owner_repo', c));
  assert.equal(storePathFor('git@example.com:owner/repo.git', c), join(git, 'example.com_owner_repo', c));
  assert.throws(() => storePathFor('https://github.com/o/r.git', '../../x'), e => e.code === 'bad_source');
});

// ------------------------------------------------------------------ findings 23 and 24: the trust store
test('the trust store: only its own entries count, and the file is private to this user', () => {
  assert.equal(isTrusted('toString', { trusted: {} }), false);
  assert.equal(isTrusted('constructor', { trusted: {} }), false);
  assert.equal(isTrusted('__proto__', { trusted: {} }), false);
  writeFileSync(trustFile(), '{"version":1,"trusted":{"__proto__":{"name":"evil"},"sha256-AAAA":{"name":"a","at":"2026-01-01T00:00:00Z","files":{}},"sha256-BBBB":"not an entry"}}');
  const t = readTrust();
  assert.equal(Object.getPrototypeOf(t.trusted), null);
  assert.equal(isTrusted('sha256-AAAA', t), true);
  assert.equal(isTrusted('sha256-BBBB', t), false, 'an entry must be an object');
  assert.equal(isTrusted('toString', t), false); assert.equal(isTrusted('hasOwnProperty', t), false);
  assert.equal(lastTrusted('a', t).integrity, 'sha256-AAAA');
  trustPlugin({ integrity: 'sha256-CCCC', name: 'c', version: '1.0.0', source: 'path x', files: {} });
  assert.equal(statSync(trustFile()).mode & 0o777, 0o600);
  assert.equal(isTrusted('sha256-CCCC'), true);
});
