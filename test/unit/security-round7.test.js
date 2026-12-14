// The seventh audit (gemini-audit7.md): a glTF could name one buffer file thousands of times (each read whole), with no
// budget across its files; realish followed a dangling link from a folder it had not resolved, and cut `sym/..` out of a
// link's text, so a path could pass a check and land elsewhere; `daedala test` listed the folder its argument named, not
// the one it checked; assertRunnable took a file not there yet under a link to another project for a path inside the
// MCP root; and cache --prune --stale followed a project's node_modules/daedala/src out of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capture } from '../../src/cli/main.js';
import { call } from '../../src/cli/mcp.js';
import { forgetRegistrationCache } from '../../src/project/registry.js';
import { realish } from '../../src/project/confine.js';
import { assertRunnable } from '../../src/project/trust.js';
import { tempDir, trusted } from './helpers.js';

const OWN = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));
const INDEX = join(OWN, 'src', 'index.js');
const put = (dir, files) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); } return dir; };
const fresh = () => { process.env.DAEDALA_HOME = tempDir(); forgetRegistrationCache(); };
const mcp = (a, root, cwd = root) => call('daedala_run', a, { source: 'mcp' }, { root, cwd });
const cli = argv => capture(argv, { source: 'cli' });
const text = r => JSON.stringify(r);
const scene = `import { graph } from ${JSON.stringify(INDEX)};\nexport default graph('s', g => { g.box('b', { size: [1, 1, 1] }); });\n`;
const inChild = (code, { timeout = 90000 } = {}) => spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout, env: { ...process.env } });
const sparse = (file, bytes) => { writeFileSync(file, ''); truncateSync(file, bytes); };

// ------------------------------------------------------------------ 1: glTF buffers
test("glTF: a model names at most so many buffers, each file is read once, and the model and its buffers share one byte budget", () => {
  const base = realpathSync(tempDir());
  // a triangle whose points are the first 36 bytes of buffer 0 (zeros: a degenerate triangle, but a triangle)
  const gltf = buffers => JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], accessors: [{ bufferView: 0, componentType: 5126, type: 'VEC3', count: 3 }], bufferViews: [{ buffer: 0, byteLength: 36 }], buffers });
  const cookIt = file => inChild(`import { graph, cook } from ${JSON.stringify(INDEX)};\nconst g = graph('m', g => { g.load('m', { file: ${JSON.stringify(file)} }); });\ng.file = ${JSON.stringify(join(base, 'scene.mjs'))};\ntry { await cook(g, { cacheDir: ${JSON.stringify(join(base, 'cache', String(Math.random()).slice(2)))} }); console.log('cooked'); } catch (e) { console.log(e.code, e.message.slice(0, 160)); }`);
  writeFileSync(join(base, 'a.bin'), Buffer.alloc(36));
  // 300 buffers: more than a model may name
  writeFileSync(join(base, 'many.gltf'), gltf(Array.from({ length: 300 }, () => ({ uri: 'a.bin', byteLength: 36 }))));
  const many = cookIt(join(base, 'many.gltf'));
  assert.equal(many.status, 0, many.stderr.slice(-300)); assert.match(many.stdout, /^bad_file .*300 buffers/, many.stdout);
  // two buffer files of 520 MB each (sparse: no disk), more than the model's budget together: refused before the second is read
  sparse(join(base, 'b1.bin'), 520 * 1024 * 1024); sparse(join(base, 'b2.bin'), 520 * 1024 * 1024);
  writeFileSync(join(base, 'two.gltf'), gltf([{ uri: 'b1.bin', byteLength: 520 * 1024 * 1024 }, { uri: 'b2.bin', byteLength: 520 * 1024 * 1024 }]));
  const two = cookIt(join(base, 'two.gltf'));
  assert.equal(two.status, 0, two.stderr.slice(-300)); assert.match(two.stdout, /^bad_file .*past the \d+ bytes/, two.stdout);
  // one 600 MB file named twice: read (and counted) once, so it loads
  sparse(join(base, 'c.bin'), 600 * 1024 * 1024);
  writeFileSync(join(base, 'same.gltf'), gltf([{ uri: 'c.bin', byteLength: 600 * 1024 * 1024 }, { uri: './c.bin', byteLength: 600 * 1024 * 1024 }]));
  const same = cookIt(join(base, 'same.gltf'));
  assert.equal(same.status, 0, same.stderr.slice(-300)); assert.equal(same.stdout.trim(), 'cooked', same.stdout);
});

// ------------------------------------------------------------------ 2: realish, the kernel's way
test("realish follows a path as the kernel does: a dangling link from the folder really reached, and `..` after the link before it", async () => {
  fresh();
  const base = realpathSync(tempDir()), box = join(base, 'box'), proj = join(box, 'proj'), sub = join(base, 'outside', 'sub');
  mkdirSync(join(proj, 'a', 'b'), { recursive: true }); mkdirSync(sub, { recursive: true });
  symlinkSync(proj, join(proj, 'a', 'b', 'here'));
  symlinkSync('../escaped.txt', join(proj, 'out'));
  symlinkSync(sub, join(proj, 'sym'));
  symlinkSync('sym/../escaped2.txt', join(proj, 'out2'));
  assert.equal(realish(join(proj, 'a', 'b', 'here', 'out')), join(box, 'escaped.txt'));
  assert.equal(realish(join(proj, 'out2')), join(base, 'outside', 'escaped2.txt'));
  assert.equal(realish(`${join(proj, 'sym')}/../x`), join(base, 'outside', 'x'), 'a `..` after a link is taken from where the link leads');
  // through MCP, a plugin command's --out that the kernel would follow out of the root is refused, and nothing is written
  trusted(put(proj, { 'package.json': '{"name":"proj","private":true,"type":"module"}', 'plugins/w/index.js': "import { writeFileSync } from 'node:fs';\nexport default { name: 'w', version: '1.0.0', commands: { writeit: { summary: 'write', run: args => { writeFileSync(String(args.flags.out), 'x'); return { ok: true }; } } } };\n" }));
  const prev = process.cwd(); process.chdir(proj);
  try {
    const r = await mcp({ action: 'plugin', args: ['run', 'writeit', '--out', join(proj, 'a', 'b', 'here', 'out')] }, proj);
    assert.equal(existsSync(join(box, 'escaped.txt')), false, `nothing written outside the root: ${text(r.result)}`);
    assert.equal(r.result.error?.code, 'outside_root', text(r.result));
    // inside the root, the command gets the path as checked (where it really is)
    const ok = await mcp({ action: 'plugin', args: ['run', 'writeit', '--out', join(proj, 'a', 'b', 'here', 'inside.txt')] }, proj);
    assert.equal(ok.result.ok, true, text(ok.result)); assert.ok(existsSync(join(proj, 'inside.txt')));
  } finally { process.chdir(prev); }
});

// ------------------------------------------------------------------ 3: daedala test lists what it checked
test('through MCP, daedala test lists only the folder it checked: a `..` after a link never reaches a folder outside the root', async () => {
  fresh();
  const base = realpathSync(tempDir()), outside = put(join(base, 'outside'), { 'leak-name.ts': 'x', 'deep/sub/.keep': '' });
  const root = trusted(put(join(base, 'root'), { 'daedala.json': '{"name":"root"}', 'scenes/s.mjs': scene, 'a/b/c/.keep': '' }));
  symlinkSync(join(outside, 'deep', 'sub'), join(root, 'a', 'b', 'c', 'link'));
  const r = await mcp({ action: 'test', scene: `${join(root, 'a', 'b', 'c', 'link')}/../..` }, root);
  assert.ok(!text(r.result).includes('leak-name'), `nothing of the folder outside: ${text(r.result)}`);
  assert.equal(r.result.error?.code, 'outside_root', text(r.result));
  // on the command line too, the folder listed is the one the path really leads to (and checked there)
  const c = await cli(['test', `${join(root, 'a', 'b', 'c', 'link')}/../..`, '--json']);
  assert.ok(!text(c.result).includes(join(root, 'a', 'leak-name.ts')), text(c.result));
  // an ordinary folder of the project still tests
  assert.equal((await mcp({ action: 'test', scene: join(root, 'scenes') }, root)).result.ok, true);
});

// ------------------------------------------------------------------ 4: assertRunnable on a file not there yet
test('through MCP, a file not there yet under a link to a project outside the root belongs to that project: refused, nothing of it read', () => {
  fresh();
  const base = realpathSync(tempDir());
  const secret = put(join(base, 'outside', 'secret-proj'), { 'package.json': JSON.stringify({ name: 'SECRET_PROJECT_NAME' }), 'plugins/p.js': '' });
  const box = put(join(base, 'box'), { 'daedala.json': '{"name":"box"}' });
  symlinkSync(secret, join(box, 'ext'));
  let err = null;
  try { assertRunnable(join(box, 'ext', 'missing.ts'), { via: 'mcp', box }); } catch (e) { err = e; }
  assert.equal(err?.code, 'outside_root', String(err?.message));
  assert.ok(!text(err?.details ?? {}).includes('SECRET_PROJECT_NAME'), 'the project outside is not reviewed');
  // trusted there, it still does not run here
  trusted(secret);
  assert.throws(() => assertRunnable(join(box, 'ext', 'missing.ts'), { via: 'mcp', box }), e => e.code === 'outside_root');
});

// ------------------------------------------------------------------ 5: cache --prune --stale and a linked src
test("cache --prune --stale: a project's copy of Daedala whose src links out of the project is not followed", async () => {
  fresh();
  const base = realpathSync(tempDir());
  const elsewhere = put(join(base, 'elsewhere'), { 'package.json': '{"name":"daedala"}', 'src/x.js': 'export {};\n' });
  const old = new Date('2001-02-03T04:05:06Z'); utimesSync(join(elsewhere, 'src', 'x.js'), old, old);
  const p = put(join(base, 'p'), { 'daedala.json': '{"name":"p"}', 'node_modules/daedala/package.json': '{"name":"daedala"}', '.daedala/cache/.keep': '' });
  symlinkSync(join(elsewhere, 'src'), join(p, 'node_modules', 'daedala', 'src'));
  const r = await cli(['cache', '--prune', '--stale', '--dry-run', '--project', p, '--json']);
  assert.ok(!text(r.result).includes('2001-02-03'), `the src elsewhere was not read: ${text(r.result)}`);
  assert.equal(r.result.error?.code, 'outside_project', text(r.result));
  // trusted, the link its person made is followed
  trusted(p);
  assert.equal((await cli(['cache', '--prune', '--stale', '--dry-run', '--project', p, '--json'])).code, 0);
  // src must be a folder
  const f = put(join(base, 'f'), { 'daedala.json': '{"name":"f"}', 'node_modules/daedala/package.json': '{"name":"daedala"}', 'node_modules/daedala/src': 'not a folder', '.daedala/cache/.keep': '' });
  assert.equal((await cli(['cache', '--prune', '--stale', '--dry-run', '--project', f, '--json'])).result.error?.code, 'not_found');
});
