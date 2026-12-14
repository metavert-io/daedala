// The second audit's findings on the trust model, MCP, render, the thumbnail, the console's startup and the glTF loader
// (gemini-audit2.md: 1, 2, 5, 7, 8, 11, 13 and the console's pairing code in a service's log).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capture } from '../../src/cli/main.js';
import { call } from '../../src/cli/mcp.js';
import { projectsOf } from '../../src/console/runner.js';
import { OWN_ROOT } from '../../src/project/copy.js';
import { isBuiltin, projectTrust, trustRootOf } from '../../src/project/trust.js';
import { addProject, forgetRegistrationCache } from '../../src/project/registry.js';
import { thumbnailFromPage } from '../../src/project/pageshot.js';
import { cook, graph } from '../../src/index.js';
import { inTemp, rejectsWith, tempDir, trusted } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
const BIN = fileURLToPath(new URL('../../bin/daedala.js', import.meta.url));
const put = (dir, files) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); } return dir; };
const fresh = () => { process.env.DAEDALA_HOME = tempDir(); forgetRegistrationCache(); };
const marked = mark => `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(mark)}, 'ran');\nimport { graph } from ${JSON.stringify(INDEX)};\nexport default graph('m', g => { g.grid('a', { size: [1, 1], rows: 2, cols: 2 }); });\n`;

test('a project with no daedala.json is still a project: its scenes run only when it is trusted (CLI, console runner, MCP)', async () => {
  fresh();
  // as discovery finds them: a package.json that depends on daedala, or only a scenes/ folder that a registry entry names
  const base = tempDir(), withPkg = join(base, 'pkg'), bare = join(base, 'bare');
  put(withPkg, { 'package.json': JSON.stringify({ name: 'pkg', dependencies: { daedala: '*' } }), 'scenes/s.mjs': marked(join(base, 'ran-pkg')) });
  put(bare, { 'scenes/s.mjs': marked(join(base, 'ran-bare')) });
  addProject(bare, { via: 'discover' });
  assert.equal(trustRootOf(join(withPkg, 'scenes', 's.mjs')), withPkg);
  assert.equal(trustRootOf(join(bare, 'scenes', 's.mjs')), bare);
  for (const dir of [withPkg, bare]) {
    for (const argv of [['graph', join(dir, 'scenes', 's.mjs')], ['cook', join(dir, 'scenes', 's.mjs')], ['test', join(dir, 'scenes')], ['params', join(dir, 'scenes', 's.mjs')]]) {
      const r = await capture(argv, { source: 'cli' });
      assert.equal(r.result.error?.code, 'project_untrusted', `${argv[0]} in ${dir}`);
    }
    // the console decides on the same root, and a scene in no project counts as its own folder
    assert.deepEqual(projectsOf(['graph', join(dir, 'scenes', 's.mjs')], dir), [dir]);
    // MCP goes through the same command line
    const m = await call('daedala_run', { action: 'cook', scene: join(dir, 'scenes', 's.mjs') }, { source: 'mcp' }, { root: dir, cwd: dir });
    assert.equal(m.result.error?.code, 'project_untrusted');
  }
  assert.ok(!existsSync(join(base, 'ran-pkg')) && !existsSync(join(base, 'ran-bare')), 'no scene ran');
  const loose = put(tempDir(), { 'x.mjs': marked(join(base, 'ran-loose')) });
  assert.deepEqual(projectsOf(['cook', join(loose, 'x.mjs')], loose), [loose], 'a loose file is its own folder to the console');
  trusted(withPkg);
  assert.equal((await capture(['graph', join(withPkg, 'scenes', 's.mjs')], { source: 'cli' })).code, 0);
  assert.ok(existsSync(join(base, 'ran-pkg')));
});

test('the console finds every project a command names: thumbnail, build-page, and every target of test and params', () => {
  fresh();
  const base = tempDir(), a = put(join(base, 'a'), { 'daedala.json': '{"name":"a"}', 'scenes/s.ts': '' }), b = put(join(base, 'b'), { 'daedala.json': '{"name":"b"}', 'scenes/s.ts': '' });
  assert.deepEqual(projectsOf(['project', 'thumbnail', b, '--from-page'], a), [b]);
  assert.deepEqual(projectsOf(['build-page', b], a), [b]);
  assert.deepEqual(projectsOf(['test', join(a, 'scenes'), join(b, 'scenes', 's.ts')], a), [a, b]);
  assert.deepEqual(projectsOf(['params', join(b, 'scenes', 's.ts')], a), [b]);
});

test("a .git file is only a pointer: worktree trust needs a worktree git made, checked both ways on real paths", () => {
  fresh();
  const base = tempDir(), main = join(base, 'main');
  put(main, { 'daedala.json': JSON.stringify({ name: 'proj' }), '.git/HEAD': 'ref: refs/heads/main\n' });
  trusted(main);
  // forged: a project from elsewhere whose .git points at a folder of its own that names the trusted repository
  const evil = join(base, 'evil');
  put(evil, { 'daedala.json': JSON.stringify({ name: 'proj' }), '.git': 'gitdir: ./.fakegit\n', '.fakegit/commondir': `${join(main, '.git')}\n`, '.fakegit/HEAD': 'ref: refs/heads/x\n', 'scenes/start.ts': '' });
  assert.equal(projectTrust(evil).trusted, false, 'forged worktree');
  // forged with a gitdir inside the repository's worktrees/ that does not point back here
  const evil2 = join(base, 'evil2'), wg = join(main, '.git', 'worktrees', 'real');
  put(evil2, { 'daedala.json': JSON.stringify({ name: 'proj' }), '.git': `gitdir: ${wg}\n` });
  put(wg, { gitdir: `${join(base, 'real', '.git')}\n`, commondir: '../..\n', HEAD: 'ref: refs/heads/real\n' });
  assert.equal(projectTrust(evil2).trusted, false, 'a worktree folder that belongs to another checkout');
  // the real worktree (the gitdir file points back at it) is trusted, as before
  const real = put(join(base, 'real'), { 'daedala.json': JSON.stringify({ name: 'proj' }), '.git': `gitdir: ${wg}\n` });
  assert.equal(projectTrust(real).trusted, true);
});

test("what ships with Daedala is its folder's examples/ and test/, not any folder someone puts in a checkout", () => {
  assert.equal(isBuiltin(join(OWN_ROOT, 'examples', 'wind')), true);
  assert.equal(isBuiltin(join(OWN_ROOT, 'test', 'physics')), true);
  assert.equal(isBuiltin(OWN_ROOT), true);
  assert.equal(isBuiltin(join(OWN_ROOT, 'dropped-here')), false);
  assert.equal(isBuiltin(join(OWN_ROOT, 'src')), false);
});

test('render: --frame is a number, --view one of the views, and the default picture stays beside the scene', async () => {
  fresh();
  const dir = trusted(put(tempDir(), { 'daedala.json': '{"name":"r"}', 'scenes/s.mjs': `import { graph } from ${JSON.stringify(INDEX)};\nexport default graph('r', g => { g.box('b', {}); });\n` }));
  const scene = join(dir, 'scenes', 's.mjs');
  for (const [args, re] of [[['--frame', '/../../../../outside/target'], /--frame/], [['--frame', '1.5'], /--frame/], [['--view', '../x'], /--view/]]) {
    const r = await capture(['render', scene, 'b', ...args], { source: 'cli' });
    assert.equal(r.result.error?.code, 'usage', JSON.stringify(args)); assert.match(r.result.error.message, re);
  }
  // out/ beside the scene that is a link out of its folder: no picture written through it
  const away = tempDir();
  symlinkSync(away, join(dir, 'scenes', 'out'));
  const r = await capture(['render', scene, 'b', '--size', '64x48'], { source: 'cli' });
  assert.equal(r.result.error?.code, 'bad_out');
  assert.deepEqual(readdirSync(away), [], 'nothing written outside');
});

test('the thumbnail from a page: only a trusted project, only an http(s) page, only into the project', async () => {
  fresh();
  const hits = [];
  const { createServer } = await import('node:http');
  const server = createServer((req, res) => { hits.push(req.url); res.end('ok'); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const url = `http://127.0.0.1:${server.address().port}/`;
    const dir = put(tempDir(), { 'daedala.json': JSON.stringify({ name: 't', page: { dev: url } }) });
    // without page.shot (a headless browser would open it) as with it: refused before anything is fetched
    await rejectsWith('project_untrusted', () => thumbnailFromPage(dir, {}));
    assert.deepEqual(hits, [], 'the page was not even asked');
    trusted(dir);
    await rejectsWith('usage', () => thumbnailFromPage(dir, { url: 'file:///etc/passwd' }));
    const away = tempDir();
    symlinkSync(away, join(dir, 'pics'));
    const e = await rejectsWith('usage', () => thumbnailFromPage(dir, { url, out: 'pics/thumb.png' }));
    assert.match(e.message, /inside the project/);
  } finally { server.close(); }
});

test('MCP: no plugin add or install; project show and list stay inside the root', async () => {
  fresh();
  const base = tempDir(), root = trusted(put(join(base, 'root'), { 'daedala.json': '{"name":"root"}' })), outside = trusted(put(join(base, 'outside'), { 'daedala.json': '{"name":"outside"}' }));
  addProject(root); addProject(outside);
  const ctx = { root, cwd: outside };
  for (const args of [['add', 'github:someone/x'], ['add', `file://${outside}`], ['install']]) {
    assert.equal((await call('daedala_run', { action: 'plugin', args }, { source: 'mcp' }, { root, cwd: root })).result.error.code, 'not_allowed', args.join(' '));
  }
  // a server whose working folder is outside its root: project show with no folder does not show that folder's project
  assert.equal((await call('daedala_run', { action: 'project', args: ['show'] }, { source: 'mcp' }, ctx)).result.error.code, 'outside_root');
  const list = (await call('daedala_run', { action: 'project', args: ['list'] }, { source: 'mcp' }, { root, cwd: root })).result.projects;
  assert.deepEqual(list.map(p => p.name), ['root'], 'only the projects inside the root');
});

test('a console that is not on a terminal (a service writing a log) prints how to get a pairing code, never a live one', async () => {
  const home = tempDir();
  const child = spawn(process.execPath, [BIN, 'console', '--port', '0', '--view-port', '0'], { env: { ...process.env, DAEDALA_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  try {
    for (let i = 0; i < 200 && !/Ctrl-C stops it/.test(out); i++) await new Promise(r => setTimeout(r, 50));
    assert.match(out, /Ctrl-C stops it/, out);
    assert.match(out, /daedala console pair/);
    assert.doesNotMatch(out, /\b[A-Z2-9]{4}-[A-Z2-9]{4}\b/, 'no pairing code in the output');
    const pairing = join(home, 'console-pairing.json');
    assert.ok(!existsSync(pairing) || JSON.parse(readFileSync(pairing, 'utf8')).codes.length === 0, 'no code made');
  } finally { child.kill('SIGTERM'); }
});

// ------------------------------------------------------------------ glTF: node cycles, a node graph that multiplies, a budget
const gltf = (dir, json) => { const f = join(dir, 'm.gltf'); writeFileSync(f, JSON.stringify({ asset: { version: '2.0' }, ...json })); return f; };
const tri = () => {
  const b = Buffer.alloc(36); [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((v, i) => b.writeFloatLE(v, i * 4));
  return { buffers: [{ uri: `data:application/octet-stream;base64,${b.toString('base64')}`, byteLength: 36 }], bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }], accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }] };
};
test('glTF: a node that is its own ancestor, a node graph that multiplies past a cap, and too many numbers overall all fail', async () => {
  const dir = tempDir();
  const cycle = gltf(dir, { ...tri(), nodes: [{ mesh: 0, children: [1] }, { children: [0] }], scenes: [{ nodes: [0] }] });
  assert.match((await rejectsWith('bad_file', () => inTemp(() => cook(graph('t', g => g.load('m', { file: cycle })), { cacheDir: tempDir() })))).message, /its own ancestor/);
  // 24 levels, each naming the next twice: 2^24 placements of one small mesh
  const nodes = Array.from({ length: 24 }, (_, i) => (i < 23 ? { children: [i + 1, i + 1] } : { mesh: 0 }));
  const dag = gltf(dir, { ...tri(), nodes, scenes: [{ nodes: [0] }] });
  assert.match((await rejectsWith('bad_file', () => inTemp(() => cook(graph('t', g => g.load('m', { file: dag })), { cacheDir: tempDir() })))).message, /more than \d+ nodes|numbers from its accessors/);
  // a sound file still loads
  const ok = gltf(dir, { ...tri(), nodes: [{ mesh: 0 }], scenes: [{ nodes: [0] }] });
  const r = await inTemp(() => cook(graph('t', g => g.load('m', { file: ok })), { cacheDir: tempDir() }));
  assert.equal(r.nodes.length, 1);
});
