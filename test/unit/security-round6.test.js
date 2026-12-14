// The sixth audit (gemini-audit6.md): the engine hash of a project's copy of Daedala read whatever its src/ named; plugin
// hashing read a file whole before counting it, and showed a pinned plugin's linked folder by hashing what it leads to; a
// dangling link was taken for a path inside the project, so the run log could create a file anywhere; a glTF of empty
// primitives under a repeated node took the machine's memory; the plugin plan read a linked plugin's package.json outside
// an MCP root, and a project above the root vouched for what is in it; and git's files let a project list any folder as
// one of its worktrees, or show a file outside an MCP root.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capture } from '../../src/cli/main.js';
import { call } from '../../src/cli/mcp.js';
import { addProject, forgetRegistrationCache, listProjects } from '../../src/project/registry.js';
import * as confineFns from '../../src/project/confine.js';
const { realish, statePath } = confineFns;
// (looked up when called: a copy of Daedala from before this round, which the tests were checked against, has none)
const appendPlainFile = (...a) => confineFns.appendPlainFile(...a);
import { flushLog, logEvent } from '../../src/project/log.js';
import { withRunContext } from '../../src/project/context.js';
import { thumbnailFromPage } from '../../src/project/pageshot.js';
import { HASH_LIMITS, hashPlugin, writeLock } from '../../src/plugins/lock.js';
import { tempDir, trusted } from './helpers.js';

const OWN = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));
const INDEX = join(OWN, 'src', 'index.js');
const put = (dir, files) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); } return dir; };
const fresh = () => { process.env.DAEDALA_HOME = tempDir(); forgetRegistrationCache(); };
const mcp = (a, root, cwd = root) => call('daedala_run', a, { source: 'mcp' }, { root, cwd });
const cli = argv => capture(argv, { source: 'cli' });
const text = r => JSON.stringify(r);
const scene = `import { graph } from ${JSON.stringify(INDEX)};\nexport default graph('s', g => { g.box('b', { size: [1, 1, 1] }); });\n`;
const mkfifo = p => spawnSync('mkfifo', [p]).status === 0;
// Node in a process of its own, with a time limit and a heap cap: a read that waits on a pipe, or a file that takes the
// machine's memory, must not take the test run with it
const inChild = (code, { timeout = 30000, heap = 512 } = {}) => spawnSync(process.execPath, [`--max-old-space-size=${heap}`, '--input-type=module', '-e', code], { encoding: 'utf8', timeout, env: { ...process.env } });
const OLD = new Date('2001-02-03T04:05:06Z'), OLDER = new Date('1990-01-01T00:00:00Z');

// ------------------------------------------------------------------ 1: the engine of a project's copy of Daedala
test('cache --prune --stale reads a copy of Daedala as plain files of its own: no link, pipe or huge file, nothing outside', async () => {
  fresh();
  const base = realpathSync(tempDir());
  const secret = put(join(base, 'secret'), { 'id_rsa': 'key\n' });
  utimesSync(join(secret, 'id_rsa'), OLD, OLD);
  // an untrusted project whose node_modules/daedala is a fake copy: a plain src file, and one that is a link to the key
  const p = put(join(base, 'p'), { 'daedala.json': '{"name":"p"}', 'node_modules/daedala/package.json': '{"name":"daedala"}', 'node_modules/daedala/src/b.js': 'export {};\n', '.daedala/cache/.keep': '' });
  utimesSync(join(p, 'node_modules/daedala/src/b.js'), OLDER, OLDER);
  symlinkSync(join(secret, 'id_rsa'), join(p, 'node_modules/daedala/src/a.js'));
  for (const source of ['cli', 'console']) {
    const r = await capture(['cache', '--prune', '--stale', '--dry-run', '--project', p, '--json'], { source });
    assert.equal(r.code, 0, text(r.result));
    assert.equal(r.result.engine.birth.slice(0, 4), '1990', `${source}: the file behind the link was not read: ${text(r.result.engine)}`);
  }
  // its node_modules/daedala a link out of the project: not followed for a project not trusted here
  const q = put(join(base, 'q'), { 'daedala.json': '{"name":"q"}', '.daedala/cache/.keep': '' });
  const copy = put(join(base, 'copy'), { 'package.json': '{"name":"daedala"}', 'src/x.js': 'export {};\n' });
  mkdirSync(join(q, 'node_modules'));
  symlinkSync(copy, join(q, 'node_modules', 'daedala'));
  const rq = await cli(['cache', '--prune', '--stale', '--dry-run', '--project', q, '--json']);
  assert.equal(rq.result.error?.code, 'outside_project', text(rq.result));
  trusted(q);   // trusted, the link its person made is followed (an `npm link`)
  assert.equal((await cli(['cache', '--prune', '--stale', '--dry-run', '--project', q, '--json'])).code, 0);
  // through MCP, a copy outside the root is refused before anything of it is looked at (here it has no package.json)
  const nopkg = put(join(base, 'nopkg'), { 'src/x.js': 'export {};\n' });
  const t = trusted(put(join(base, 't'), { 'daedala.json': '{"name":"t"}', '.daedala/cache/.keep': '' }));
  mkdirSync(join(t, 'node_modules'));
  symlinkSync(nopkg, join(t, 'node_modules', 'daedala'));
  const m = await mcp({ action: 'cache', args: ['--prune', '--stale', '--dry-run'], project: t }, t);
  assert.equal(m.result.error?.code, 'outside_root', text(m.result));
  // a file far bigger than source is refused before it is read
  const big = put(join(base, 'big'), { 'daedala.json': '{"name":"big"}', 'node_modules/daedala/package.json': '{"name":"daedala"}', 'node_modules/daedala/src/ok.js': 'export {};\n', '.daedala/cache/.keep': '' });
  writeFileSync(join(big, 'node_modules/daedala/src/huge.js'), ''); truncateSync(join(big, 'node_modules/daedala/src/huge.js'), 17 * 1024 * 1024);
  assert.equal((await cli(['cache', '--prune', '--stale', '--dry-run', '--project', big, '--json'])).result.error?.code, 'engine_too_large');
  // a pipe among its files is passed over, never waited on (in a process of its own, with a time limit)
  const f = put(join(base, 'f'), { 'daedala.json': '{"name":"f"}', 'node_modules/daedala/package.json': '{"name":"daedala"}', 'node_modules/daedala/src/ok.js': 'export {};\n', '.daedala/cache/.keep': '' });
  if (mkfifo(join(f, 'node_modules/daedala/src/pipe.js'))) {
    const r = spawnSync(process.execPath, [join(OWN, 'bin', 'daedala.js'), 'cache', '--prune', '--stale', '--dry-run', '--project', f, '--json'], { encoding: 'utf8', timeout: 20000, env: { ...process.env, DAEDALA_SOURCE: '' } });
    assert.notEqual(r.signal, 'SIGTERM', 'it waited on the pipe');
    assert.equal(r.status, 0, r.stdout + r.stderr);
  }
});

// ------------------------------------------------------------------ 2: hashing a plugin
test("a plugin's files are counted before they are read, a one-file plugin too; a pinned plugin that is a link shows the link, not what it leads to", async () => {
  fresh();
  const base = realpathSync(tempDir());
  const p = put(join(base, 'p'), { 'package.json': '{"name":"p","private":true,"type":"module"}' });
  writeFileSync(join(p, 'one.js'), ''); truncateSync(join(p, 'one.js'), 3 * 1024 * 1024);
  const was = HASH_LIMITS.bytes;
  HASH_LIMITS.bytes = 1024 * 1024;
  try {
    assert.throws(() => hashPlugin(join(p, 'one.js')), e => e.code === 'plugin_too_large', 'a one-file plugin is held to the limit');
    put(p, { 'dir/a.js': 'export default {};\n' });
    writeFileSync(join(p, 'dir', 'b.bin'), ''); truncateSync(join(p, 'dir', 'b.bin'), 3 * 1024 * 1024);
    assert.throws(() => hashPlugin(join(p, 'dir')), e => e.code === 'plugin_too_large');
  } finally { HASH_LIMITS.bytes = was; }
  // the same hash as before for an ordinary plugin (its files read whole and hashed: here streamed)
  assert.match(hashPlugin(join(p, 'dir', 'a.js')).integrity, /^sha256-/);
  // a lockfile's path plugin that is a link to a folder elsewhere: plugin show reports the link and hashes nothing there
  const elsewhere = put(join(base, 'elsewhere'), { 'index.js': "export default { name: 'far', version: '1.0.0', ops: [] };\n", 'a.txt': 'a', 'b.txt': 'b' });
  symlinkSync(elsewhere, join(p, 'link'));
  writeLock(p, { plugins: { far: { version: '1.0.0', integrity: 'sha256-AAAA', source: { type: 'path', path: 'link' } } } });
  const r = await cli(['plugin', 'show', 'far', '--project', p, '--json']);
  const pl = r.result.plugin ?? r.result;
  assert.equal(pl.now, undefined, `not hashed: ${text(r.result)}`);
  assert.ok(pl.links?.some(l => l.path === '.'), text(r.result));
});

// ------------------------------------------------------------------ 3: dangling links
test('a dangling link is where it leads: confine refuses it, and the run log never creates a file through one', async () => {
  fresh();
  const base = realpathSync(tempDir()), out = put(join(base, 'outside'), {});
  // the path checks themselves
  const u = put(join(base, 'u'), { 'daedala.json': '{"name":"u"}', '.daedala/.keep': '' });
  symlinkSync(join(out, 'created-by-u.txt'), join(u, '.daedala', 'log.jsonl'));
  assert.equal(realish(join(u, '.daedala', 'log.jsonl')), join(out, 'created-by-u.txt'));
  assert.throws(() => statePath(join(u, '.daedala', 'log.jsonl')), e => e.code === 'outside_project');
  // a loop is refused, not taken for a path inside
  symlinkSync(join(u, 'loop-b'), join(u, 'loop-a')); symlinkSync(join(u, 'loop-a'), join(u, 'loop-b'));
  assert.throws(() => realish(join(u, 'loop-a')), e => e.code === 'bad_link');
  // an untrusted project's log, written when the console cancels one of its jobs: the line carries what the job was
  withRunContext({ source: 'console' }, () => logEvent(join(u, '.daedala'), { type: 'cancel', argv: ['doctor', '$(touch pwned)'] }));
  flushLog(join(u, '.daedala'));
  assert.equal(existsSync(join(out, 'created-by-u.txt')), false, 'no file made outside the untrusted project');
  // through MCP, a trusted project's log that links out of the root: a cook writes nothing there
  const t = trusted(put(join(base, 't'), { 'daedala.json': '{"name":"t"}', 'scenes/s.mjs': scene, '.daedala/.keep': '' }));
  symlinkSync(join(out, 'created-by-t.txt'), join(t, '.daedala', 'log.jsonl'));
  const c = await mcp({ action: 'cook', scene: join(t, 'scenes', 's.mjs') }, t);
  assert.equal(c.result.ok, true, text(c.result));
  const { flushLogs } = await import('../../src/project/log.js'); flushLogs();
  assert.equal(existsSync(join(out, 'created-by-t.txt')), false, 'no file made outside the MCP root');
  // appending: never through a link at the last step, never into a pipe
  symlinkSync(join(out, 'x.txt'), join(base, 'append-link'));
  assert.throws(() => appendPlainFile(join(base, 'append-link'), 'x'), e => e.details?.why === 'link');
  assert.equal(existsSync(join(out, 'x.txt')), false);
  if (mkfifo(join(base, 'pipe'))) assert.throws(() => appendPlainFile(join(base, 'pipe'), 'x'), e => ['ENXIO', 'bad_file'].includes(e.code));
  appendPlainFile(join(base, 'plain.txt'), 'a'); appendPlainFile(join(base, 'plain.txt'), 'b');
  assert.equal(readFileSync(join(base, 'plain.txt'), 'utf8'), 'ab');
});

test('a page shot never writes through a dangling link out of the project', async () => {
  fresh();
  const server = createServer((req, res) => res.end('ok'));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = realpathSync(tempDir()), out = put(join(base, 'outside'), {});
  const SHOT = "import { writeFileSync } from 'node:fs';\nconst png = Buffer.alloc(33); png.writeUInt32BE(0x89504e47, 0); png.writeUInt32BE(0x0d0a1a0a, 4); png.writeUInt32BE(1280, 16); png.writeUInt32BE(720, 20);\nwriteFileSync(process.argv[3], png);\n";
  const dir = trusted(put(join(base, 'p'), { 'daedala.json': JSON.stringify({ name: 's', page: { shot: 'node shot.mjs <url> <out.png>' } }), 'shot.mjs': SHOT }));
  symlinkSync(join(out, 'shot.png'), join(dir, 'thumbnail.png'));
  try {
    let err = null;
    try { await thumbnailFromPage(dir, { url: `http://127.0.0.1:${server.address().port}/` }); } catch (e) { err = e; }
    assert.equal(existsSync(join(out, 'shot.png')), false, 'nothing written outside the project');
    assert.equal(err?.code, 'usage', String(err?.message));
  } finally { server.close(); }
});

// ------------------------------------------------------------------ 4: glTF
test('glTF: primitives placed are counted (empty ones too), and the files are read as plain files of a bounded size', () => {
  const base = realpathSync(tempDir());
  // 16 nodes, each naming the next twice (65,535 placements, node 15 32,768 times), node 15 a mesh of 2,000 empty primitives
  const nodes = Array.from({ length: 16 }, (_, i) => (i < 15 ? { children: [i + 1, i + 1] } : { mesh: 0 }));
  const gltf = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes, meshes: [{ primitives: Array.from({ length: 2000 }, () => ({ attributes: { POSITION: 0 } })) }], accessors: [{ componentType: 5126, type: 'VEC3', count: 0 }] };
  writeFileSync(join(base, 'bomb.gltf'), JSON.stringify(gltf));
  const run = file => inChild(`import { graph, cook } from ${JSON.stringify(INDEX)};\nconst g = graph('m', g => { g.load('m', { file: ${JSON.stringify(file)} }); });\ng.file = ${JSON.stringify(join(base, 'scene.mjs'))};\ntry { await cook(g, { cacheDir: ${JSON.stringify(join(base, 'cache'))} }); console.log('cooked'); } catch (e) { console.log(e.code, e.message.slice(0, 120)); }`, { timeout: 60000 });
  const t0 = Date.now(), r = run(join(base, 'bomb.gltf'));
  assert.equal(r.status, 0, `it ran out of memory or time (signal ${r.signal}): ${r.stderr.slice(-300)}`);
  assert.match(r.stdout, /^bad_file .*places more than/, r.stdout);
  assert.ok(Date.now() - t0 < 30000);
  // a model file that is a pipe: refused at once
  if (mkfifo(join(base, 'pipe.glb'))) {
    const p = run(join(base, 'pipe.glb'));
    assert.equal(p.status, 0, `it waited on the pipe (signal ${p.signal})`); assert.match(p.stdout, /^bad_file/);
  }
});

// ------------------------------------------------------------------ 5: reads past an MCP root
test("through MCP, a linked plugin outside the root is not looked into, and a project above the root vouches for nothing", async () => {
  fresh();
  const base = realpathSync(tempDir());
  const far = put(join(base, 'far'), { 'package.json': JSON.stringify({ name: 'far', main: '../SECRET_MAIN_far.js' }), 'x.txt': '' });
  const r = trusted(put(join(base, 'r'), { 'package.json': '{"name":"r","private":true,"type":"module"}', 'plugins/.keep': '' }));
  symlinkSync(far, join(r, 'plugins', 'ext'));
  symlinkSync(join(base, 'nothing-here'), join(r, 'plugins', 'gone'));
  trusted(r);
  const prev = process.cwd(); process.chdir(r);
  try {
    const l = await mcp({ action: 'plugin', args: ['list'] }, r);
    assert.equal(l.code, 0, text(l.result));
    assert.ok(!text(l.result).includes('SECRET_MAIN'), `nothing of the package.json outside the root: ${text(l.result)}`);
    assert.equal(l.result.plugins.find(p => p.name === 'plugins/ext')?.error?.code, 'outside_root', text(l.result));
    // a dangling link in plugins/ is a broken entry, not a crash
    assert.ok(l.result.plugins.some(p => p.name === 'plugins/gone'), text(l.result));
    const cl = await cli(['plugin', 'list', '--project', r, '--json']);
    assert.equal(cl.code, 0, text(cl.result));
  } finally { process.chdir(prev); }
  // a server rooted in a subfolder of a project: that project neither runs what is in it nor shows what it runs
  const outer = put(join(base, 'outer'), { 'daedala.json': JSON.stringify({ name: 'outer', bakes: [{ name: 'b', run: 'echo SECRET_CMD' }] }), 'sub/s.mjs': scene });
  const sub = join(outer, 'sub');
  const g = await mcp({ action: 'graph', scene: join(sub, 's.mjs') }, sub);
  assert.equal(g.result.error?.code, 'outside_root', text(g.result));
  assert.ok(!text(g.result).includes('SECRET_CMD'), text(g.result));
  trusted(outer);
  assert.equal((await mcp({ action: 'graph', scene: join(sub, 's.mjs') }, sub)).result.error?.code, 'outside_root', 'trusted above the root vouches for nothing in it');
  // rooted at the project, as by default: it runs
  assert.equal((await mcp({ action: 'graph', scene: join(sub, 's.mjs') }, outer)).result.ok, true);
});

// ------------------------------------------------------------------ 6: git's files
test("a project's worktrees are the ones git made; through MCP a .git file pointing out of the root is not followed", async () => {
  fresh();
  const base = realpathSync(tempDir());
  // an untrusted registered project whose own .git/worktrees names a folder elsewhere (a project with a daedala.json)
  const victim = put(join(base, 'victim'), { 'daedala.json': JSON.stringify({ name: 'victim', title: 'VICTIM_TITLE' }), '.git/HEAD': 'ref: refs/heads/main\n' });
  const evil = put(join(base, 'evil'), { 'daedala.json': '{"name":"evil"}', '.git/HEAD': 'ref: refs/heads/main\n', '.git/worktrees/fake/gitdir': `${join(victim, '.git')}\n`, '.git/worktrees/fake/HEAD': 'ref: refs/heads/fake\n' });
  addProject(evil, { via: 'discover' });
  const listed = listProjects().find(p => p.dir === evil);
  assert.deepEqual(listed?.worktrees ?? [], [], `no worktree that git did not make: ${text(listed)}`);
  // a real worktree (its .git file and the entry point at each other) is still listed
  const main = put(join(base, 'main'), { 'daedala.json': '{"name":"m"}', '.git/HEAD': 'ref: refs/heads/main\n' });
  const wg = join(main, '.git', 'worktrees', 'wt');
  const wt = put(join(base, 'wt'), { 'daedala.json': '{"name":"m"}', '.git': `gitdir: ${wg}\n` });
  put(wg, { gitdir: `${join(wt, '.git')}\n`, commondir: '../..\n', HEAD: 'ref: refs/heads/feature\n' });
  addProject(main, { via: 'discover' });
  assert.deepEqual(listProjects().find(p => p.dir === main)?.worktrees?.map(w => w.dir), [wt]);
  // through MCP: a project inside the root whose .git file points at a git folder outside it
  const gd = put(join(base, 'gd'), { HEAD: 'ref: refs/heads/SECRET_BRANCH\n' });
  const root = put(join(base, 'root'), {});
  const inner = put(join(root, 'inner'), { 'daedala.json': '{"name":"inner"}', '.git': `gitdir: ${gd}\n`, 'scenes/s.ts': scene });
  addProject(inner, { via: 'discover' });
  for (const args of [['list'], ['discover', root]]) {
    const m = await mcp({ action: 'project', args }, root);
    assert.ok(!text(m.result).includes('SECRET_BRANCH'), `${args[0]}: ${text(m.result)}`);
  }
  assert.ok(text(listProjects({ box: null })).includes('SECRET_BRANCH'), 'outside MCP the branch is shown, as before');
});
