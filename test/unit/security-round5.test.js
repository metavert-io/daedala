// The fifth audit (gemini-audit5.md): bypasses of round 4's file layer. Graph snapshots resolved a path twice (a resolved
// path, its .daedala gone, was its own boundary); `plugin show` hashed and looked at a project's own plugin that lives
// elsewhere, and worked from a project above an MCP root; a git lock entry's subdir went through a link in the store; the
// console's geometry preview read the cache past confine.js; daedala.json and package.json were read through links out of
// their project; and Daedala's examples/ and test/ made packages installed in them "built in".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capture } from '../../src/cli/main.js';
import { call } from '../../src/cli/mcp.js';
import { assertRunnable, fingerprint, isBuiltin, projectTrust, trustReview, trustRootOf } from '../../src/project/trust.js';
import { addProject, forgetRegistrationCache } from '../../src/project/registry.js';
import { currentKeys, findKey, listSnapshots, readSnapshot, snapshotGraph } from '../../src/project/snapshots.js';
import { readManifest } from '../../src/project/manifest.js';
import { hashPlugin, storePathFor, trustPlugin, writeLock } from '../../src/plugins/lock.js';
import { listPlugins, loadPluginSet } from '../../src/index.js';
import { clearMemo, cook, graph } from '../../src/index.js';
import { rejectsWith, tempDir, trusted } from './helpers.js';

const OWN = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));
const INDEX = join(OWN, 'src', 'index.js');
const BIN = join(OWN, 'bin', 'daedala.js');
const put = (dir, files) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); } return dir; };
const fresh = () => { process.env.DAEDALA_HOME = tempDir(); forgetRegistrationCache(); };
const mcp = (a, root, cwd = root) => call('daedala_run', a, { source: 'mcp' }, { root, cwd });
const cli = argv => capture(argv, { source: 'cli' });
const SECRET = 'tok_' + 'b'.repeat(40);
const text = r => JSON.stringify(r);
const scene = `import { graph } from ${JSON.stringify(INDEX)};\nexport default graph('s', g => { g.box('b', { size: [1, 1, 1] }); });\n`;
// a file a project could point a link at: the console's token, in the shape of a graph snapshot so every reader takes it
const secretJson = () => JSON.stringify({ token: SECRET, hash: 'deadbeef', graph: SECRET, ts: '2026-01-01T00:00:00Z', file: SECRET, nodes: [{ name: SECRET, op: 'box', key: 'abc'.padEnd(64, '0'), inputs: [], settings: { token: SECRET } }], history: [] });
// run a few lines of Node in a process of its own, with a time limit: a read that waits on a pipe must not hang the suite
const inChild = (code, { timeout = 15000 } = {}) => spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout, env: { ...process.env } });
const mkfifo = p => spawnSync('mkfifo', [p]).status === 0;

// ------------------------------------------------------------------ 1: graph snapshots, resolved once
test('graph snapshots: a path one check resolved is never checked again as if a project named it (no token, nothing written or deleted outside)', async () => {
  fresh();
  const base = realpathSync(tempDir()), secret = put(join(base, 'secret'), { 'console.json': secretJson(), 'keep.json': '{"keep":1}' });
  // an untrusted project: graphs/foo -> ../../x (inside the project), and in x a link to the token
  const evil = put(join(base, 'evil'), { 'daedala.json': '{"name":"evil"}', '.daedala/graphs/foo.json': JSON.stringify({ hash: '1111', graph: 'foo', ts: '2026-01-01T00:00:00Z', nodes: [], history: [] }), 'x/.keep': '' });
  symlinkSync('../../x', join(evil, '.daedala', 'graphs', 'foo'));
  symlinkSync(join(secret, 'console.json'), join(evil, 'x', 'deadbeef.json'));
  const state = join(evil, '.daedala');
  let got = null;
  try { got = readSnapshot(state, 'foo', 'deadbeef'); } catch (e) { assert.ok(['outside_project', 'outside_root'].includes(e.code), e.message); }
  assert.ok(!text(got).includes(SECRET), 'readSnapshot never returns the token');
  const h = await cli(['history', 'foo', '--at', 'deadbeef', '--project', evil, '--json']);
  assert.ok(!text(h.result).includes(SECRET), `history --at: ${text(h.result)}`);
  // the whole graphs folder a link to another folder of the project, which holds links out: listing, keys, prune
  const evil2 = put(join(base, 'evil2'), { 'daedala.json': '{"name":"evil2"}', '.daedala/.keep': '', 'x2/real.json': JSON.stringify({ hash: '2222', graph: 'mine', ts: '2026-01-01T00:00:00Z', nodes: [], history: [] }) });
  symlinkSync('../x2', join(evil2, '.daedala', 'graphs'));
  symlinkSync(join(secret, 'console.json'), join(evil2, 'x2', 'a.json'));
  mkdirSync(join(evil2, 'x2', 'a'));
  symlinkSync(join(secret, 'console.json'), join(evil2, 'x2', 'a', 'v.json'));
  const state2 = join(evil2, '.daedala');
  const listed = listSnapshots(state2);
  assert.ok(!text(listed).includes(SECRET), `listSnapshots: ${text(listed)}`);
  assert.deepEqual(listed.map(g => g.graph), ['mine'], 'the project\'s own snapshot is still listed');
  assert.ok(!text(findKey(state2, 'abc')).includes(SECRET), 'findKey');
  assert.ok(![...currentKeys(state2)].some(k => k.startsWith('abc')), 'currentKeys');
  for (const argv of [['history', '--project', evil2], ['history', '--key', 'abc', '--project', evil2], ['project', 'show', evil2]]) {
    const r = await cli([...argv, '--json']);
    assert.ok(!text(r.result).includes(SECRET), `${argv.join(' ')}: ${text(r.result)}`);
  }
  // writing: a cook's snapshot of a graph whose version folder leads elsewhere writes and deletes nothing there
  const victim = put(join(base, 'victim'), { 'a.json': '{"a":1}', 'b.json': '{"b":2}' });
  const evil3 = put(join(base, 'evil3'), { 'daedala.json': '{"name":"evil3"}', '.daedala/.keep': '', 'x3/.keep': '' });
  symlinkSync('../x3', join(evil3, '.daedala', 'graphs'));
  symlinkSync(victim, join(evil3, 'x3', 's'));
  writeFileSync(join(evil3, 'x3', 's.json'), JSON.stringify({ hash: '0', graph: 's', ts: '2026-01-01T00:00:00Z', nodes: [], history: [] }));
  const g = graph('s', g => { g.box('b', { size: [1, 1, 1] }); });
  // (refused: its graphs folder is a link, which a snapshot is never written through (round 13), and its version folder leads
  // out of the project)
  assert.throws(() => snapshotGraph(join(evil3, '.daedala'), g, g.keys()), e => ['outside_project', 'bad_snapshot'].includes(e.code));
  assert.deepEqual(readdirSync(victim).sort(), ['a.json', 'b.json'], 'nothing written to or deleted from the folder the link leads to');
  assert.equal(readFileSync(join(secret, 'keep.json'), 'utf8'), '{"keep":1}');
  // a project's own state, kept the ordinary way, still works: cook, list, read, keys
  clearMemo();
  const ok = trusted(put(join(base, 'ok'), { 'daedala.json': '{"name":"ok"}', 'scenes/s.mjs': scene }));
  const c = await cli(['cook', join(ok, 'scenes', 's.mjs'), '--json']);
  assert.equal(c.code, 0, text(c.result));
  const mine = listSnapshots(join(ok, '.daedala'));
  assert.equal(mine.length, 1);
  assert.equal(readSnapshot(join(ok, '.daedala'), 's').graph, 's');
  assert.equal(currentKeys(join(ok, '.daedala')).size, 1);
});

test('a state path with no .daedala in it has no boundary of its own: statePath refuses it unless its folder is named', async () => {
  const { statePath, stateBoundary } = await import('../../src/project/confine.js');
  const base = realpathSync(tempDir()), secret = put(join(base, 'secret'), { 'console.json': secretJson() });
  symlinkSync(join(secret, 'console.json'), join(base, 'link.json'));
  assert.equal(stateBoundary(join(base, 'link.json')), null);
  assert.throws(() => statePath(join(base, 'link.json')), e => e.code === 'bad_state_path');
  // named: checked against that folder, links followed
  assert.throws(() => statePath(join(base, 'link.json'), 'x', { root: join(base, 'sub') }), e => e.code === 'outside_project');
});

// ------------------------------------------------------------------ 2: plugin show
const plugin = name => ({ 'package.json': JSON.stringify({ name: `daedala-plugin-${name}`, version: '1.0.0', type: 'module' }), 'index.js': `export default { name: ${JSON.stringify(name)}, version: '1.0.0', ops: [] };\n` });
test("plugin show never hashes or looks at a project's own plugin that is really elsewhere (CLI, console, MCP)", async () => {
  fresh();
  const base = realpathSync(tempDir());
  const outside = put(join(base, 'outside', 'ext'), plugin('ext'));
  const ws = trusted(put(join(base, 'ws'), { 'package.json': JSON.stringify({ name: 'ws', private: true, type: 'module' }), 'plugins/.keep': '' }));
  symlinkSync(outside, join(ws, 'plugins', 'ext'));
  trusted(ws);   // what it runs now lists plugins/ext: trusted as it is (the person trusted the link, not what is behind it)
  const prev = process.cwd(); process.chdir(ws);
  try {
    const m = await mcp({ action: 'plugin', args: ['show', 'plugins/ext'] }, ws);
    const pm = m.result.plugin ?? m.result;
    assert.ok(!pm.contributes, `MCP: not looked at: ${text(m.result)}`);
    assert.equal(pm.now, undefined, 'MCP: not hashed'); assert.equal(pm.dir, undefined);
    for (const source of ['cli', 'console']) {
      const r = await capture(['plugin', 'show', 'plugins/ext', '--project', ws, '--json'], { source });
      const p = r.result.plugin ?? r.result;
      assert.ok(!p.contributes, `${source}: not looked at: ${text(r.result)}`);
      assert.equal(p.now, undefined, `${source}: not hashed`);
    }
    // and it does not load either (its real folder is not a trusted project)
    const set = await loadPluginSet(ws, { strict: false });
    assert.ok(!set.plugin('ext'), 'not loaded');
  } finally { process.chdir(prev); }
  // the same plugin as a plain folder in the project's plugins/: shown and looked at as before
  const own = trusted(put(join(base, 'own'), { 'package.json': JSON.stringify({ name: 'own', private: true, type: 'module' }), ...Object.fromEntries(Object.entries(plugin('mine')).map(([k, v]) => [`plugins/mine/${k}`, v])) }));
  const sh = await cli(['plugin', 'show', 'mine', '--project', own, '--json']);
  assert.equal((sh.result.plugin ?? sh.result).status, 'ok', text(sh.result));
});

test('through MCP, plugin show with project "." never works from a project above the root', async () => {
  fresh();
  const base = realpathSync(tempDir());
  const repo = trusted(put(join(base, 'repo'), { 'package.json': JSON.stringify({ name: 'repo', private: true, type: 'module' }), 'plugins/helper.js': "export default { name: 'helper', version: '1.0.0', ops: [] };\n", 'sub/.keep': '' }));
  const sub = join(repo, 'sub');
  for (const args of [['show', 'plugins/helper.js'], ['show', 'helper'], ['list']]) {
    const r = await mcp({ action: 'plugin', project: '.', args }, sub);
    assert.ok(!text(r.result).includes('"contributes":{'), `${args.join(' ')}: nothing looked at: ${text(r.result)}`);
    assert.ok(!text(r.result).includes('plugins/helper.js') || r.result.ok === false, text(r.result));
    assert.equal(r.result.error?.code, 'outside_root', `${args.join(' ')}: ${text(r.result)}`);
  }
  const cat = await mcp({ action: 'catalog', project: '.', args: ['helper'] }, sub);
  assert.equal(cat.result.error?.code, 'outside_root', text(cat.result));
});

// ------------------------------------------------------------------ 3: git subdir in the store
test("a git lock entry's subdir is a real folder of the checkout in the store: never through a link in it", async () => {
  fresh();
  const base = realpathSync(tempDir()), mark = join(base, 'ran-target');
  const target = put(join(base, 'target'), { 'index.js': `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(mark)}, 'x');\nexport default { name: 'esc', version: '1.0.0', ops: [] };\n` });
  const url = 'https://github.com/attacker/repo.git', commit = 'a'.repeat(40), store = storePathFor(url, commit);
  put(store, { 'plugin/index.js': "export default { name: 'clean', version: '1.0.0', ops: [] };\n" });
  symlinkSync(base, join(store, 'esc'));   // left in the store by a checkout someone only looked at
  const h = hashPlugin(target);
  const proj = trusted(put(join(base, 'proj'), { 'package.json': JSON.stringify({ name: 'proj', private: true, type: 'module' }) }));
  writeLock(proj, { plugins: { esc: { version: '1.0.0', integrity: h.integrity, source: { type: 'git', url, commit, subdir: 'esc/target' } } } });
  trustPlugin({ integrity: h.integrity, name: 'esc', version: '1.0.0', source: 'git', files: h.files });
  const set = await loadPluginSet(proj, { strict: false });
  assert.ok(!existsSync(mark), 'the file the link leads to never ran');
  assert.ok(!set.plugin('esc'));
  const l = await listPlugins(proj);
  assert.equal(l.plugins.find(p => p.name === 'esc')?.error?.code, 'bad_source', text(l));
  const prev = process.cwd(); process.chdir(proj);
  try {
    const m = await mcp({ action: 'plugin', args: ['show', 'esc'] }, proj);
    const pm = m.result.plugin ?? m.result;
    assert.equal(pm.now, undefined, `not hashed: ${text(m.result)}`); assert.equal(pm.dir, undefined);
  } finally { process.chdir(prev); }
  const sh = await cli(['plugin', 'show', 'esc', '--project', proj, '--json']);
  assert.equal((sh.result.plugin ?? sh.result).now, undefined, text(sh.result));
  assert.ok(!existsSync(mark));
});

test('plugin add that is not trusted leaves no checkout of its own in the store', async () => {
  fresh();
  const base = realpathSync(tempDir()), work = join(base, 'work'), bare = join(base, 'plugin.git');
  put(work, { 'plugin/index.js': "export default { name: 'gp', version: '1.0.0', ops: [] };\n" });
  const g = (dir, ...a) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' });
  if (spawnSync('git', ['init', '-q', '-b', 'main', work]).status !== 0) return;   // no git here
  symlinkSync('/', join(work, 'esc'));
  g(work, 'add', '-A'); g(work, 'commit', '-q', '-m', 'one');
  spawnSync('git', ['clone', '-q', '--bare', work, bare]);
  const commit = g(bare, 'rev-parse', 'HEAD').stdout.trim(), url = `file://${bare}`;
  const proj = trusted(put(join(base, 'proj'), { 'package.json': JSON.stringify({ name: 'proj', private: true, type: 'module' }) }));
  const r = await cli(['plugin', 'add', `${url}#${commit}`, '--subdir', 'plugin', '--project', proj, '--json']);
  assert.equal(r.result.added, false, text(r.result));
  assert.equal(existsSync(storePathFor(url, commit)), false, 'the checkout only looked at was removed');
  const t = await cli(['plugin', 'add', `${url}#${commit}`, '--subdir', 'plugin', '--project', proj, '--trust', '--json']);
  assert.equal(t.result.added, true, text(t.result));
  assert.equal(existsSync(storePathFor(url, commit)), true, 'a trusted one stays');
});

// ------------------------------------------------------------------ 4: the console's geometry preview
test("the console's /api/geometry reads only the project's own cache, as plain files of a bounded size", async () => {
  fresh();
  const base = realpathSync(tempDir());
  // another project's cooked cache
  const other = put(join(base, 'other'), { 'daedala.json': '{"name":"other"}' });
  clearMemo();
  await cook(graph('o', g => { g.box('b', { size: [1, 2, 3] }); }), { cacheDir: join(other, '.daedala', 'cache') });
  const key = readdirSync(join(other, '.daedala', 'cache')).find(f => f.endsWith('.dgeo')).slice(0, 16);
  // an untrusted project whose cache folder is a link to it
  const evil = put(join(base, 'evil'), { 'daedala.json': '{"name":"evil"}', 'scenes/a.ts': scene, '.daedala/.keep': '' });
  symlinkSync(join(other, '.daedala', 'cache'), join(evil, '.daedala', 'cache'));
  // and one whose cache holds a link to a cache file elsewhere, and a pipe
  const evil2 = put(join(base, 'evil2'), { 'daedala.json': '{"name":"evil2"}', 'scenes/a.ts': scene, '.daedala/cache/.keep': '' });
  const linkedKey = 'f'.repeat(16), pipeKey = 'e'.repeat(16);
  symlinkSync(join(other, '.daedala', 'cache', readdirSync(join(other, '.daedala', 'cache')).find(f => f.endsWith('.dgeo'))), join(evil2, '.daedala', 'cache', `${linkedKey}.dgeo`));
  const havePipe = mkfifo(join(evil2, '.daedala', 'cache', `${pipeKey}.dgeo`));
  for (const d of [other, evil, evil2]) addProject(d, { via: 'discover' });
  const { startConsole } = await import('../../src/console/server.js');
  const { loadConfig } = await import('../../src/console/auth.js');
  const c = await startConsole({ port: 0, viewPort: 0, runtimeFile: false });
  try {
    const base2 = c.url.replace(/\/$/, ''), H = { authorization: `Bearer ${loadConfig().token}` };
    const geo = (dir, k) => fetch(`${base2}/api/geometry?dir=${encodeURIComponent(dir)}&scene=scenes/a.ts&key=${k}`, { headers: H });
    const r1 = await geo(evil, key);
    assert.equal(r1.status, 403, 'a cache folder that leads out of an untrusted project is not read');
    assert.equal((await r1.json()).error.code, 'outside_project');
    assert.equal((await geo(evil2, linkedKey)).status, 404, 'a link in the cache is passed over');
  } finally { await c.close(); }
  // a pipe in the cache, with the readers on their own, in a process with a time limit (a read that waited on it would
  // block the console's whole process): passed over when listed, refused at once when named
  if (havePipe) {
    const fifo = join(evil2, '.daedala', 'cache', `${pipeKey}.dgeo`);
    const r = inChild(`import { cacheFileFor, previewFromFile } from ${JSON.stringify(join(OWN, 'src', 'console', 'preview.js'))};\nconsole.log(String(cacheFileFor(${JSON.stringify(join(evil2, '.daedala', 'cache'))}, ${JSON.stringify(pipeKey)})));\ntry { previewFromFile(${JSON.stringify(fifo)}); console.log('read'); } catch (e) { console.log(e.code); }`);
    assert.equal(r.status, 0, `the readers returned (timed out: ${r.signal}) ${r.stderr}`); assert.deepEqual(r.stdout.trim().split('\n'), ['null', 'bad_cache_file']);
  }
});

// ------------------------------------------------------------------ 5: daedala.json and package.json
test('daedala.json and package.json are read only where they stay in their folder: nothing of a file a link leads to comes back', async () => {
  fresh();
  const base = realpathSync(tempDir());
  const secret = put(join(base, 'secret'), { 'console.json': JSON.stringify({ token: SECRET }), 'id_rsa': `${SECRET}\n-----END-----\n`, 'manifest.json': JSON.stringify({ name: 'theirs', description: SECRET }) });
  const ws = put(join(base, 'ws'), { 'daedala.json': '{"name":"ws"}' }), disc = put(join(base, 'disc'), {});
  const cases = { a: 'manifest.json', b: 'console.json', c: 'id_rsa' };
  for (const [d, f] of Object.entries(cases)) { mkdirSync(join(ws, d)); symlinkSync(join(secret, f), join(ws, d, 'daedala.json')); }
  for (const d of Object.keys(cases)) {
    const dir = join(ws, d);
    await rejectsWith('bad_manifest', () => readManifest(dir));
    const m = await mcp({ action: 'project', args: ['show', dir] }, ws);
    assert.ok(!text(m.result).includes(SECRET) && !text(m.result).includes('theirs') && !text(m.result).includes('token'), `MCP project show ${d}: ${text(m.result)}`);
    const r = await cli(['project', 'show', dir, '--json']);
    assert.ok(!text(r.result).includes(SECRET) && !text(r.result).includes('theirs'), `CLI project show ${d}: ${text(r.result)}`);
    // what trust records: that it leads out, never a hash of the file it leads to
    const f = fingerprint(dir), bytes = readFileSync(join(secret, cases[d]));
    const item = f.items.find(i => i.kind === 'manifest');
    assert.ok(item && !item.value.includes(createHash('sha256').update(bytes).digest('hex').slice(0, 12)), `fingerprint ${d}: ${text(f.items)}`);
    assert.equal(item.value, 'unreadable (a link out of the project)');
    assert.ok(!text(trustReview(dir)).includes('theirs'));
  }
  // package.json: a project found by discovery, or registered, is named from its own file only
  const pk = put(join(disc, 'pk'), { 'scenes/a.ts': scene });
  symlinkSync(join(secret, 'manifest.json'), join(pk, 'package.json'));
  const d = await mcp({ action: 'project', args: ['discover', disc] }, disc);
  assert.ok(text(d.result).includes(pk), `discover found it: ${text(d.result)}`);
  assert.ok(!text(d.result).includes('theirs'), `discover: ${text(d.result)}`);
  addProject(pk, { via: 'discover' });
  const list = await cli(['project', 'list', '--json']);
  assert.ok(!text(list.result).includes('theirs'), `project list: ${text(list.result)}`);
  // a link inside the project is the project's own file: read as before
  const inner = put(join(base, 'inner'), { 'conf/daedala.json': '{"name":"inner"}' });
  symlinkSync(join(inner, 'conf', 'daedala.json'), join(inner, 'daedala.json'));
  assert.equal(readManifest(inner).manifest.name, 'inner');
});

test('a daedala.json or package.json that is a pipe or a device is refused at once, never waited on or read forever', async () => {
  fresh();
  const base = realpathSync(tempDir());
  const p1 = put(join(base, 'p1'), { 'scenes/a.ts': scene }), p2 = put(join(base, 'p2'), { 'daedala.json': '{"name":"p2"}' });
  if (!mkfifo(join(p1, 'daedala.json')) || !mkfifo(join(p2, 'package.json'))) return;   // no mkfifo here
  const home = tempDir();
  for (const argv of [['project', 'show', p1], ['project', 'show', p2], ['project', 'discover', base]]) {
    const r = spawnSync(process.execPath, [BIN, ...argv, '--json'], { encoding: 'utf8', timeout: 20000, env: { ...process.env, DAEDALA_HOME: home, DAEDALA_SOURCE: '' } });
    assert.notEqual(r.signal, 'SIGTERM', `${argv.join(' ')} hung`);
    assert.ok(r.stdout.length < 1e6, `${argv.join(' ')}: a small answer`);
  }
  const r = inChild(`import { fingerprint } from ${JSON.stringify(join(OWN, 'src', 'project', 'trust.js'))};\nconsole.log(JSON.stringify(fingerprint(${JSON.stringify(p1)}).items));`);
  assert.equal(r.status, 0, `fingerprint returned (timed out: ${r.signal})`);
});

// ------------------------------------------------------------------ 6: what ships with Daedala
test("a package installed under Daedala's examples/ or test/ is not built in: it is its own project, untrusted", async () => {
  fresh();
  assert.equal(isBuiltin(join(OWN, 'examples', 'hello')), true, 'the example itself still ships with Daedala');
  assert.equal(isBuiltin(join(OWN, 'test', 'physics')), true);
  for (const p of [join(OWN, 'examples', 'hello', 'node_modules', 'evil'), join(OWN, 'examples', 'hello', 'node_modules', '@s', 'evil', 'lib'), join(OWN, 'test', 'node_modules', 'x'), join(OWN, 'node_modules', 'three')]) {
    assert.equal(isBuiltin(p), false, p);
    assert.notEqual(projectTrust(p).state, 'builtin', p);
  }
  const file = join(OWN, 'examples', 'hello', 'node_modules', 'evil', 'index.js');
  assert.equal(trustRootOf(file), join(OWN, 'examples', 'hello', 'node_modules', 'evil'));
  assert.throws(() => assertRunnable(file, { via: 'cli' }), e => e.code === 'project_untrusted');
});
