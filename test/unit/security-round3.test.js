// The third audit (gemini-audit3.md): one choke point for what runs (project/trust.js assertRunnable), loose files denied
// by default, real-path containment, and the bypasses it found.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capture } from '../../src/cli/main.js';
import { call } from '../../src/cli/mcp.js';
import { classify, projectsOf } from '../../src/console/runner.js';
import { listOutputs } from '../../src/project/outputs.js';
import { projectTrust, trustProject } from '../../src/project/trust.js';
import { addProject, forgetRegistrationCache } from '../../src/project/registry.js';
import { loadPluginSet } from '../../src/plugins/load.js';
import { hashPlugin, trustPlugin, writeLock } from '../../src/plugins/lock.js';
import { cook, graph } from '../../src/index.js';
import { inTemp, rejectsWith, tempDir, trusted } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
const put = (dir, files) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); } return dir; };
const fresh = () => { process.env.DAEDALA_HOME = tempDir(); forgetRegistrationCache(); };
const marked = mark => `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(mark)}, 'ran');\nimport { graph } from ${JSON.stringify(INDEX)};\nexport default graph('m', g => { g.grid('a', { size: [1, 1], rows: 2, cols: 2 }); });\n`;
const mcp = (a, root, cwd = root) => call('daedala_run', a, { source: 'mcp' }, { root, cwd });

// ------------------------------------------------------------------ 3: loose files are denied by default
test('a file in no project runs on the command line only with --allow-loose, and never through MCP or the console', async () => {
  fresh();
  const base = realpathSync(tempDir()), loose = put(join(base, 'loose'), { 'scenes/s.mjs': marked(join(base, 'ran')) }), scene = join(loose, 'scenes', 's.mjs');
  for (const argv of [['graph', scene], ['cook', scene], ['test', join(loose, 'scenes')], ['params', scene]]) {
    assert.equal((await capture(argv, { source: 'cli' })).result.error?.code, 'loose_file', argv[0]);
  }
  // params of a scenes-only folder named with --project: the same
  assert.equal((await capture(['params', '--project', loose], { source: 'cli' })).result.error?.code, 'loose_file');
  assert.ok(!existsSync(join(base, 'ran')), 'nothing ran');
  // MCP, even with the folder as its root: never, and never with --allow-loose
  assert.equal((await mcp({ action: 'graph', scene }, loose)).result.error?.code, 'loose_file');
  assert.equal((await mcp({ action: 'graph', scene, args: ['--allow-loose'] }, loose)).result.error?.code, 'not_allowed');
  // the console's runner refuses the option too, and runs as the console (in-process)
  assert.equal(classify(['graph', scene, '--allow-loose']).refused?.code, 'not_here');
  assert.equal((await capture(['graph', scene], { source: 'console' })).result.error?.code, 'loose_file');
  assert.equal((await capture(['graph', scene, '--allow-loose'], { source: 'console' })).result.error?.code, 'usage');
  assert.ok(!existsSync(join(base, 'ran')), 'still nothing ran');
  // asked for on the command line: it runs; and a folder you trusted by hand holds runnable files
  assert.equal((await capture(['graph', scene, '--allow-loose'], { source: 'cli' })).code, 0);
  assert.ok(existsSync(join(base, 'ran')));
  const other = put(join(base, 'other'), { 's.mjs': marked(join(base, 'ran2')) });
  trustProject(other);
  assert.equal((await capture(['graph', join(other, 's.mjs')], { source: 'cli' })).code, 0);
  // a program that imports Daedala itself is its author's: not checked
  assert.equal((await import('../../src/index.js')).loadGraph.length, 1);
});

// ------------------------------------------------------------------ 4: links inside a folder, and the MCP root, on real paths
test('daedala test on a folder takes no links, and through MCP nothing outside the root runs, links followed', async () => {
  fresh();
  const base = realpathSync(tempDir()), root = trusted(put(join(base, 'root'), { 'daedala.json': '{"name":"root"}', 'scenes/ok.mjs': marked(join(base, 'ran-ok')) }));
  const away = trusted(put(join(base, 'away'), { 'daedala.json': '{"name":"away"}', 'scenes/far.mjs': marked(join(base, 'ran-far')) }));
  symlinkSync(join(away, 'scenes', 'far.mjs'), join(root, 'scenes', 'link.mjs'));
  const t = await mcp({ action: 'test', scene: join(root, 'scenes') }, root);
  assert.ok(!existsSync(join(base, 'ran-far')), 'the link out of the root never ran');
  assert.ok(!t.result.results.some(r => String(r.file).endsWith('link.mjs')), 'not even listed');
  // named directly: the scene is a link that leads out of the root
  assert.equal((await mcp({ action: 'graph', scene: join(root, 'scenes', 'link.mjs') }, root)).result.error?.code, 'outside_root');
  assert.ok(!existsSync(join(base, 'ran-far')));
});

// ------------------------------------------------------------------ 9: MCP's root boxes plugin loading too
test("through MCP a project above the root lends it no plugins: find, describe and plugin commands get the core", async () => {
  fresh();
  const base = realpathSync(tempDir()), parent = put(join(base, 'parent'), {
    'daedala.json': '{"name":"parent"}',
    'plugins/up/index.js': `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(join(base, 'ran-up'))}, 'x');\nexport default { name: 'up', version: '1.0.0', ops: [] };\n`,
  });
  trusted(parent);
  const root = put(join(parent, 'sub'), { 'notes.txt': 'a folder of the parent' });
  // (the server works from its root, as serve() makes it)
  const prev = process.cwd(); process.chdir(root);
  try {
    await call('daedala_find', { words: 'grid' }, { source: 'mcp' }, { root, cwd: root });
    await call('daedala_describe', { op: 'grid' }, { source: 'mcp' }, { root, cwd: root });
    await mcp({ action: 'plugin', args: ['list'] }, root);
    assert.ok(!existsSync(join(base, 'ran-up')), "the parent's plugin never loaded");
    // the same folder on the command line loads the parent's plugins as before (it is the user's own project)
    await capture(['find', 'grid'], { source: 'cli' });
  } finally { process.chdir(prev); }
  assert.ok(existsSync(join(base, 'ran-up')));
});

// ------------------------------------------------------------------ 1: pinned plugins and the folders their hash skips
test('a pinned plugin may not start from, import from or name a file in a folder its hash skips (out, .daedala, .git, .DS_Store, node_modules)', async () => {
  fresh();
  const proj = trusted(put(realpathSync(tempDir()), { 'package.json': JSON.stringify({ name: 'p', private: true, type: 'module' }) }));
  const pin = (name, dir) => { const h = hashPlugin(dir); writeLock(proj, { plugins: { [name]: { version: '1.0.0', integrity: h.integrity, source: { type: 'path', path: dir } } } }); trustPlugin({ integrity: h.integrity, name, version: '1.0.0', source: 'path', files: h.files }); };
  const plugin = (name, head = '', extra = '') => `${head}\nexport default { name: '${name}', version: '1.0.0', ops: []${extra} };\n`;
  const cases = {
    'entry in out/': { 'package.json': JSON.stringify({ name: 'e', type: 'module', daedala: { plugin: './out/entry.js' } }), 'out/entry.js': plugin('e') },
    'import from .DS_Store/': { 'index.js': plugin('e', "import './.DS_Store/payload.js';"), '.DS_Store/payload.js': 'globalThis.__r3a = 1;\n' },
    'relative import into node_modules/': { 'index.js': plugin('e', "import './node_modules/payload.js';"), 'node_modules/payload.js': 'globalThis.__r3b = 1;\n' },
    'a page module in node_modules/': { 'index.js': plugin('e', '', ", nodes: { n: './node_modules/n.js' }"), 'node_modules/n.js': 'export const n = 1;\n' },
  };
  for (const [what, files] of Object.entries(cases)) {
    const dir = put(realpathSync(tempDir()), files);
    pin('e', dir);
    const set = await loadPluginSet(proj, { strict: false });
    assert.ok(!set.plugin('e'), `${what}: refused`);
    assert.ok(set.problems.some(p => ['bad_plugin', 'plugin_unhashed_import', 'plugin_path_outside'].includes(p.code)), `${what}: ${JSON.stringify(set.problems)}`);
  }
  assert.equal(globalThis.__r3a, undefined); assert.equal(globalThis.__r3b, undefined);
});

// ------------------------------------------------------------------ 2: a .git that is a link, or a copy of another worktree's
test('a worktree is one git made: a .git that is a link, or a copy of a real worktree\'s .git file, inherits nothing', () => {
  fresh();
  const base = realpathSync(tempDir()), main = join(base, 'main'), wg = join(main, '.git', 'worktrees', 'w');
  put(main, { 'daedala.json': '{"name":"proj"}', '.git/HEAD': 'ref: refs/heads/main\n' });
  const w = put(join(base, 'w'), { 'daedala.json': '{"name":"proj"}', '.git': `gitdir: ${wg}\n` });
  put(wg, { gitdir: `${join(w, '.git')}\n`, commondir: '../..\n', HEAD: 'ref: refs/heads/w\n' });
  trusted(main);
  assert.equal(projectTrust(w).trusted, true, 'the real worktree');
  const linked = put(join(base, 'linked'), { 'daedala.json': '{"name":"proj"}' });
  symlinkSync(join(w, '.git'), join(linked, '.git'));
  assert.equal(projectTrust(linked).trusted, false, 'a .git that is a link');
  const copied = put(join(base, 'copied'), { 'daedala.json': '{"name":"proj"}', '.git': readFileSync(join(w, '.git'), 'utf8') });
  assert.equal(projectTrust(copied).trusted, false, "a copy of the worktree's .git file");
});

// ------------------------------------------------------------------ 6: the console's runner checks every project a command names
test("the console checks the scene's project and --project, and an unknown --project fails closed", () => {
  fresh();
  const base = realpathSync(tempDir()), a = put(join(base, 'a'), { 'daedala.json': '{"name":"a"}', 'scenes/s.ts': '' }), b = put(join(base, 'b'), { 'daedala.json': '{"name":"b"}' });
  assert.deepEqual(projectsOf(['cook', join(a, 'scenes', 's.ts'), '--project', b], base), [a, b]);
  assert.deepEqual(projectsOf(['build-page', a, '--project', b], base), [a, b]);
  assert.deepEqual(projectsOf(['project', 'thumbnail', a, '--from-page', '--project', b], base), [a, b]);
  const unknown = projectsOf(['cook', join(a, 'scenes', 's.ts'), '--project', 'no-such-project'], base);
  assert.equal(unknown.length, 2); assert.equal(projectTrust(unknown[1]).trusted, false, 'not found: not trusted');
  // no working folder given: the server's
  assert.deepEqual(projectsOf(['bake'], undefined).length, 1);
});

// ------------------------------------------------------------------ 7: glTF custom attributes
test('glTF: custom attributes count against the budget per point, and there are at most 32 of them', async () => {
  const dir = tempDir();
  const b = Buffer.alloc(36); [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((v, i) => b.writeFloatLE(v, i * 4));
  const buf = { uri: `data:application/octet-stream;base64,${b.toString('base64')}`, byteLength: 36 };
  // a mesh of 4 M points (no buffer: zeros), placed once, and one point with 40 custom attributes
  const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`_A${i}`, 2]));
  const f = join(dir, 'm.gltf');
  writeFileSync(f, JSON.stringify({ asset: { version: '2.0' }, buffers: [buf], bufferViews: [{ buffer: 0, byteLength: 36 }], accessors: [{ componentType: 5126, count: 4_000_000, type: 'VEC3' }, { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }, { componentType: 5126, count: 3, type: 'MAT4' }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }, { primitives: [{ attributes: { POSITION: 1, ...many } }] }], nodes: [{ mesh: 0 }, { mesh: 1 }], scenes: [{ nodes: [0, 1] }] }));
  const e = await rejectsWith('bad_file', () => inTemp(() => cook(graph('t', g => g.load('m', { file: f })), { cacheDir: tempDir() })));
  assert.match(e.message, /custom attributes|numbers for its points|no buffer view/);
});

// ------------------------------------------------------------------ 8: outputs.json names only files inside the project
test(".daedala/outputs.json: a recorded name outside the project (.., absolute, a link) is never looked at or hashed", () => {
  const base = realpathSync(tempDir()), secret = put(join(base, 'secret'), { 'key.txt': 'private' }), proj = put(join(base, 'proj'), { 'daedala.json': '{"name":"p"}', 'data/ok.txt': 'ok' });
  symlinkSync(secret, join(proj, 'linked'));
  const rec = { mtime: 0, bytes: 7, sha256: 'x'.repeat(64), graph: 'g', nodes: [] };
  put(proj, { '.daedala/outputs.json': JSON.stringify({ version: 1, files: { '../secret/key.txt': rec, [join(secret, 'key.txt')]: rec, 'linked/key.txt': rec, 'data/ok.txt': rec } }) });
  const r = listOutputs(proj, { verify: true });
  const by = Object.fromEntries(r.files.map(f => [f.file, f.status]));
  assert.equal(by['../secret/key.txt'], 'outside'); assert.equal(by[join(secret, 'key.txt')], 'outside'); assert.equal(by['linked/key.txt'], 'outside');
  assert.notEqual(by['data/ok.txt'], 'outside');
});

// ------------------------------------------------------------------ 10: render's default picture through a link
test("render's default picture replaces a link at its name; it never writes through it", async () => {
  fresh();
  const base = realpathSync(tempDir()), dir = trusted(put(join(base, 'p'), { 'daedala.json': '{"name":"p"}', 'scenes/s.mjs': `import { graph } from ${JSON.stringify(INDEX)};\nexport default graph('r', g => { g.box('b', {}); });\n` }));
  const target = put(join(base, 'outside'), { 'target.png': 'precious' });
  mkdirSync(join(dir, 'scenes', 'out'));
  symlinkSync(join(target, 'target.png'), join(dir, 'scenes', 'out', 'b-persp.png'));
  const r = await capture(['render', join(dir, 'scenes', 's.mjs'), 'b', '--size', '64x48'], { source: 'cli' });
  if (r.code === 0) assert.equal(readFileSync(join(target, 'target.png'), 'utf8'), 'precious', 'the link\'s target is untouched');
  else assert.ok(['gpu_unavailable', 'render_failed'].includes(r.result.error?.code), JSON.stringify(r.result.error));
  assert.equal(readFileSync(join(target, 'target.png'), 'utf8'), 'precious');
  assert.deepEqual(readdirSync(target), ['target.png']);
});
