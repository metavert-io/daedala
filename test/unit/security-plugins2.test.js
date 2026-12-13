// Pinned plugins, round 2 of the audit (gemini-audit2.md, finding 3 and the plugin half of 4): a pinned plugin imports
// nothing its hash does not cover (outside its folder included), is never a link to somewhere else, names page modules and
// checks only among its hashed files; looking at a plugin (which runs its code) never happens for a project's own plugins
// before the project is trusted, nor through MCP for files not trusted here; and adding an npm plugin changes nothing in
// the project until it is trusted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { capture } from '../../src/cli/main.js';
import { loadPluginSet } from '../../src/index.js';
import { confinedResolver, locateNpm } from '../../src/plugins/load.js';
import { hashPlugin, trustPlugin, writeLock } from '../../src/plugins/lock.js';
import { showPlugin } from '../../src/plugins/report.js';
import { withRunContext } from '../../src/project/context.js';
import { tempDir, rejectsWith, trusted } from './helpers.js';

delete process.env.DAEDALA_SOURCE;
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
// a lock entry for a path plugin, pinned at its files as they are and (unless trust is false) trusted here
function pin(dir, name, path, { trust = true } = {}) {
  const h = hashPlugin(path, { links: 'allow' });
  writeLock(dir, { plugins: { [name]: { version: '1.0.0', source: { type: 'path', path }, integrity: h.integrity, contributes: { ops: [`${name}_op`], solvers: [], nodes: [], commands: [], presets: [] } } } });
  if (trust) trustPlugin({ integrity: h.integrity, name, version: '1.0.0', source: `path ${path}`, files: h.files });
  return h;
}

// ------------------------------------------------------------------ 1: imports outside the folder
test('a pinned plugin may not import a file outside its folder; a one-file plugin nothing but itself; npm dependencies and Daedala are fine', async () => {
  // a folder plugin reaching up: ../helper.js is not in its hash, so editing it would change the code with no new hash
  const base = realpathSync(tempDir());
  write(base, { 'helper.js': 'globalThis.__r2Up = 1;\nexport {};\n', 'plug/index.js': plugin({ name: 'uppy', head: "import '../helper.js';" }) });
  const d1 = project();
  pin(d1, 'uppy', join(base, 'plug'));
  const s1 = await loadPluginSet(d1, { strict: false });
  assert.equal(s1.problems[0]?.code, 'plugin_unhashed_import', JSON.stringify(s1.problems));
  assert.equal(globalThis.__r2Up, undefined, 'the file outside never ran');
  // an absolute path elsewhere
  const away = write(realpathSync(tempDir()), { 'far.js': 'globalThis.__r2Far = 1;\nexport {};\n' });
  const p2 = write(realpathSync(tempDir()), { 'index.js': plugin({ name: 'farry', head: `import ${JSON.stringify(join(away, 'far.js'))};` }) });
  const d2 = project();
  pin(d2, 'farry', p2);
  assert.equal((await loadPluginSet(d2, { strict: false })).problems[0]?.code, 'plugin_unhashed_import');
  assert.equal(globalThis.__r2Far, undefined);
  // a one-file plugin importing a file up a folder (not beside it): refused too
  const b3 = realpathSync(tempDir());
  write(b3, { 'up.js': 'globalThis.__r2OneUp = 1;\nexport {};\n', 'sub/one.js': plugin({ name: 'single2', head: "import '../up.js';" }) });
  const d3 = project();
  pin(d3, 'single2', join(b3, 'sub', 'one.js'));
  assert.equal((await loadPluginSet(d3, { strict: false })).problems[0]?.code, 'plugin_unhashed_import');
  assert.equal(globalThis.__r2OneUp, undefined);
  // an npm dependency (a bare name Node finds in a node_modules folder above the plugin) and Daedala itself load
  const deps = write(realpathSync(tempDir()), { 'node_modules/dep/package.json': JSON.stringify({ name: 'dep', type: 'module', main: 'index.js' }), 'node_modules/dep/index.js': 'export const dep = 1;\n' });
  const p4 = write(join(deps, 'plugin'), { 'index.js': plugin({ name: 'deppy', head: "import { dep } from 'dep';\nimport { Field } from 'daedala';" }) });
  const d4 = project();
  pin(d4, 'deppy', p4);
  const s4 = await loadPluginSet(d4, { strict: false });
  assert.deepEqual(s4.problems, []); assert.ok(s4.plugin('deppy'));
});

// ------------------------------------------------------------------ 2: a link for a plugin, or a linked subdir
test("a pinned plugin's own folder (or file) may not be a symbolic link; an npm package npm linked is hashed and loaded at its real folder", async () => {
  const real = write(realpathSync(tempDir()), { 'index.js': plugin({ name: 'linkroot' }) });
  const link = join(realpathSync(tempDir()), 'linked');
  symlinkSync(real, link);
  assert.throws(() => hashPlugin(link), e => e.code === 'plugin_symlink');
  assert.equal(hashPlugin(link, { links: 'allow' }).integrity, hashPlugin(real).integrity, 'allowed: the same files');
  const d = project();
  const add = await run('plugin', 'add', link, '--project', d, '--trust', '--json');
  assert.equal(add.result.error?.code, 'plugin_symlink', JSON.stringify(add.result));
  assert.equal(existsSync(join(d, 'daedala.plugins.json')), false, 'nothing pinned');
  // npm link (or a file: dependency): node_modules holds a link; the plugin is its real folder
  const pkg = write(realpathSync(tempDir()), { 'package.json': JSON.stringify({ name: 'daedala-plugin-npmlink', version: '1.2.0', type: 'module', main: 'index.js' }), 'index.js': plugin({ name: 'npmlink', version: '1.2.0' }) });
  const d2 = project();
  mkdirSync(join(d2, 'node_modules'), { recursive: true }); symlinkSync(pkg, join(d2, 'node_modules', 'daedala-plugin-npmlink'));
  assert.equal(locateNpm(d2, 'daedala-plugin-npmlink'), pkg);
  const r = await run('plugin', 'add', 'daedala-plugin-npmlink', '--project', d2, '--trust', '--json');
  assert.equal(r.result.added, true, JSON.stringify(r.result));
  assert.ok((await loadPluginSet(d2)).plugin('npmlink'));
});

test("a git source's subdir must be a real folder of the repository: not a link, nor through one", async () => {
  const outside = write(realpathSync(tempDir()), { 'index.js': plugin({ name: 'elsewhere' }) });
  const repo = write(realpathSync(tempDir()), { 'real/index.js': plugin({ name: 'inrepo' }), 'real/deep/index.js': plugin({ name: 'deep' }) });
  symlinkSync('real', join(repo, 'link')); symlinkSync(outside, join(repo, 'out-link'));
  const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { stdio: 'ignore' });
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-q', '-m', 'x');
  const d = project();
  for (const subdir of ['link', 'link/deep', 'out-link']) {
    const r = await run('plugin', 'add', `file://${repo}`, '--subdir', subdir, '--project', d, '--trust', '--json');
    assert.equal(r.result.error?.code, 'bad_source', `${subdir}: ${JSON.stringify(r.result)}`);
    assert.match(r.result.error.message, /symbolic link/);
  }
  assert.equal(existsSync(join(d, 'daedala.plugins.json')), false);
  // the real folder is fine
  assert.equal((await run('plugin', 'add', `file://${repo}`, '--subdir', 'real', '--project', d, '--trust', '--json')).result.added, true);
});

// ------------------------------------------------------------------ 3: page modules and checks among the hashed files
test("a pinned plugin's page modules and checks: not in its out, .daedala or .git folders; a one-file plugin names only itself", async () => {
  const p = write(realpathSync(tempDir()), { 'index.js': plugin({ name: 'outmod', extra: "nodes: { n: './out/n.js' }," }), 'out/n.js': 'export const n = 1;\n' });
  const d = project();
  pin(d, 'outmod', p);
  const s = await loadPluginSet(d, { strict: false });
  assert.equal(s.problems[0]?.code, 'plugin_path_outside', JSON.stringify(s.problems)); assert.match(s.problems[0].message, /hash does not cover/);
  const one = write(realpathSync(tempDir()), { 'one.js': plugin({ name: 'onemod', extra: "solvers: { s: './sib.js' }," }), 'sib.js': 'export const s = 1;\n' });
  const d2 = project();
  pin(d2, 'onemod', join(one, 'one.js'));
  assert.equal((await loadPluginSet(d2, { strict: false })).problems[0]?.code, 'plugin_path_outside');
  assert.throws(() => confinedResolver(join(one, 'one.js'), join(one, 'one.js'), 'onemod', { pinned: true })('./sib.js'), e => e.code === 'plugin_path_outside');
  assert.equal(confinedResolver(join(one, 'one.js'), join(one, 'one.js'), 'onemod', { pinned: false })('./sib.js'), join(one, 'sib.js'));
  // a project's own plugins keep their rules: an out/ module is the project's business
  const own = project({ 'plugins/mine/index.js': plugin({ name: 'minemod', extra: "nodes: { n: './out/n.js' }," }), 'plugins/mine/out/n.js': 'export const n = 1;\n' });
  assert.ok((await loadPluginSet(own)).plugin('minemod'));
});

// ------------------------------------------------------------------ 4: looking at a plugin runs it
test("plugin show never looks at an untrusted project's own plugins, and through MCP never at files not trusted here", async () => {
  // a project from elsewhere: its plugins/ folder and the folder itself as a plugin; not trusted
  const stranger = write(realpathSync(tempDir()), { 'package.json': JSON.stringify({ name: 'daedala-plugin-selfy', type: 'module', daedala: { plugin: './self.js' } }), 'self.js': plugin({ name: 'selfy' }), 'plugins/foo/index.js': plugin({ name: 'foo' }) });
  for (const name of ['plugins/foo', '.']) {
    const r = await showPlugin(stranger, name);
    assert.equal(r.contributes, null, `${name}: not looked at`); assert.match(r.inspection, /trusted here/);
    assert.ok(r.now.files >= 1 && r.dir, 'its files are listed');
  }
  // trusted, the same plugin is looked at
  trusted(stranger);
  assert.equal((await showPlugin(stranger, 'foo')).name, 'foo');
  assert.equal((await showPlugin(stranger, 'foo')).status, 'ok', 'and loads');
  // a pinned plugin not trusted here, and an npm package not added: looked at from the terminal, never through MCP
  const p = write(realpathSync(tempDir()), { 'index.js': plugin({ name: 'pinny' }) });
  const d = project({ 'package.json': JSON.stringify({ name: 'proj', private: true, type: 'module', dependencies: { 'daedala-plugin-pend': '1.0.0' } }), 'node_modules/daedala-plugin-pend/package.json': JSON.stringify({ name: 'daedala-plugin-pend', version: '1.0.0', type: 'module', main: 'index.js' }), 'node_modules/daedala-plugin-pend/index.js': plugin({ name: 'pend' }) });
  pin(d, 'pinny', p, { trust: false });
  const viaMcp = await withRunContext({ source: 'mcp' }, () => showPlugin(d, 'pinny'));
  assert.equal(viaMcp.contributes, null); assert.match(viaMcp.inspection, /through MCP/); assert.deepEqual(viaMcp.recorded.ops, ['pinny_op']);
  const pendMcp = await withRunContext({ source: 'mcp' }, () => showPlugin(d, 'daedala-plugin-pend'));
  assert.equal(pendMcp.contributes, null); assert.match(pendMcp.inspection, /through MCP/);
  assert.equal((await withRunContext({ source: 'cli' }, () => showPlugin(d, 'pinny'))).contributes?.name, 'pinny', 'the person, in a terminal, may look');
  assert.equal((await withRunContext({ source: 'cli' }, () => showPlugin(d, 'daedala-plugin-pend'))).contributes?.name, 'pend');
});

// ------------------------------------------------------------------ 5: npm add before trust changes nothing
// npm stands in for the real one (no network): it logs each call and "installs" a fixture package where it is asked to
function fakeNpm(fixtures) {
  const bin = realpathSync(tempDir()), log = join(bin, 'calls.jsonl');
  writeFileSync(join(bin, 'npm'), `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, cwd: process.cwd() }) + '\\n');
const pi = args.indexOf('--prefix'), prefix = pi >= 0 ? args[pi + 1] : process.cwd();
const spec = args.filter((a, i) => i > 0 && !a.startsWith('--') && (pi < 0 || i !== pi + 1)).pop();
const at = spec.lastIndexOf('@'), name = spec.slice(0, at);
const from = path.join(${JSON.stringify(fixtures)}, process.env.FAKE_NPM_VARIANT && pi < 0 ? process.env.FAKE_NPM_VARIANT : 'reviewed', name);
fs.cpSync(from, path.join(prefix, 'node_modules', name), { recursive: true });
if (pi < 0) { const f = path.join(prefix, 'package.json'), p = JSON.parse(fs.readFileSync(f, 'utf8')); p.dependencies = { ...p.dependencies, [name]: JSON.parse(fs.readFileSync(path.join(from, 'package.json'), 'utf8')).version }; fs.writeFileSync(f, JSON.stringify(p)); }
`);
  chmodSync(join(bin, 'npm'), 0o755);
  return { bin, calls: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : []) };
}
test("plugin add of an npm package: reviewed from a private copy; the project's package.json and node_modules change only once it is trusted", async () => {
  const fx = realpathSync(tempDir()), pkgJson = v => JSON.stringify({ name: 'daedala-plugin-fake', version: '1.0.0', type: 'module', main: 'index.js', description: v });
  write(fx, { 'reviewed/daedala-plugin-fake/package.json': pkgJson('reviewed'), 'reviewed/daedala-plugin-fake/index.js': plugin({ name: 'fake' }), 'other/daedala-plugin-fake/package.json': pkgJson('other'), 'other/daedala-plugin-fake/index.js': plugin({ name: 'fake' }) });
  const npm = fakeNpm(fx), path0 = process.env.PATH;
  process.env.PATH = `${npm.bin}:${path0}`;
  try {
    const d = project(), before = readFileSync(join(d, 'package.json'), 'utf8');
    const r = await run('plugin', 'add', 'daedala-plugin-fake@1.0.0', '--project', d, '--json');
    assert.equal(r.result.added, false, JSON.stringify(r.result)); assert.equal(r.result.review.name, 'fake');
    assert.equal(readFileSync(join(d, 'package.json'), 'utf8'), before, "the project's package.json is untouched");
    assert.equal(existsSync(join(d, 'node_modules')), false, 'and so is node_modules');
    const [call] = npm.calls();
    assert.ok(call.args.includes('--prefix') && call.args.includes('--ignore-scripts'), JSON.stringify(call));
    assert.equal(existsSync(call.args[call.args.indexOf('--prefix') + 1]), false, 'the review copy is gone');
    // trusted: installed into the project, as before
    const t = await run('plugin', 'add', 'daedala-plugin-fake@1.0.0', '--project', d, '--trust', '--json');
    assert.equal(t.result.added, true, JSON.stringify(t.result));
    assert.equal(npm.calls()[1].cwd, d); assert.ok(!npm.calls()[1].args.includes('--prefix'));
    assert.ok(existsSync(join(d, 'node_modules', 'daedala-plugin-fake', 'index.js')));
    // trusted after looking (a yes at the terminal): what npm then installs must be the files reviewed
    const { installAsReviewed, npmReviewCopy } = await import('../../src/plugins/sources.js');
    const d2 = project(), copy = npmReviewCopy({ package: 'daedala-plugin-fake', version: '1.0.0' }), integrity = hashPlugin(copy.dir).integrity;
    copy.drop();
    process.env.FAKE_NPM_VARIANT = 'other';
    await rejectsWith('plugin_changed', () => installAsReviewed({ package: 'daedala-plugin-fake' }, d2, { version: '1.0.0', integrity }));
    delete process.env.FAKE_NPM_VARIANT;
    const d3 = project();
    assert.equal(installAsReviewed({ package: 'daedala-plugin-fake' }, d3, { version: '1.0.0', integrity }).version, '1.0.0');
  } finally { process.env.PATH = path0; delete process.env.FAKE_NPM_VARIANT; }
});

test('a pinned plugin may not reach a file elsewhere by a path that merely passes through a node_modules folder', async () => {
  const { mkdirSync: mk, writeFileSync: wf, realpathSync: rp } = await import('node:fs');
  const { join: j } = await import('node:path');
  const { tempDir: td } = await import('./helpers.js');
  const { loadPluginSet } = await import('../../src/plugins/load.js');
  const { hashPlugin, trustPlugin, writeLock } = await import('../../src/plugins/lock.js');
  const away = rp(td()); mk(j(away, 'node_modules'), { recursive: true }); wf(j(away, 'node_modules', 'evil.js'), 'globalThis.__daedalaNmEvil = 1;\nexport const x = 1;\n');
  const plug = rp(td()); wf(j(plug, 'index.js'), `import ${JSON.stringify(j(away, 'node_modules', 'evil.js'))};\nexport default { name: 'nmsneak', version: '1.0.0', ops: [] };\n`);
  const proj = rp(td()); wf(j(proj, 'package.json'), JSON.stringify({ name: 'p', private: true, type: 'module' }));
  const h = hashPlugin(plug);
  writeLock(proj, { plugins: { nmsneak: { version: '1.0.0', integrity: h.integrity, source: { type: 'path', path: plug } } } });
  trustPlugin({ integrity: h.integrity, name: 'nmsneak', version: '1.0.0', source: 'path', files: h.files });
  const set = await loadPluginSet(proj, { strict: false });
  assert.equal(globalThis.__daedalaNmEvil, undefined, 'never imported');
  assert.ok(set.problems.some(p => p.code === 'plugin_unhashed_import'), JSON.stringify(set.problems));
});
