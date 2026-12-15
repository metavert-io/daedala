// The fourth audit (gemini-audit4.md): one safe file layer for what Daedala reads and writes for a project or through MCP
// (project/confine.js: params, the plugin lockfile and its path entries, everything under .daedala), nested projects and
// installed packages as trust roots of their own, and bounded glTF accessors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capture } from '../../src/cli/main.js';
import { call } from '../../src/cli/mcp.js';
import { trustRootOf } from '../../src/project/trust.js';
import { addProject, forgetRegistrationCache } from '../../src/project/registry.js';
import { hashPlugin, trustPlugin, writeLock } from '../../src/plugins/lock.js';
import { clearMemo, cook, graph } from '../../src/index.js';
import { inTemp, rejectsWith, tempDir, trusted } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
const put = (dir, files) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); } return dir; };
const fresh = () => { process.env.DAEDALA_HOME = tempDir(); forgetRegistrationCache(); };
const marked = mark => `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(mark)}, 'ran');\nimport { graph } from ${JSON.stringify(INDEX)};\nexport default graph('m', g => { g.grid('a', { size: [1, 1], rows: 2, cols: 2 }); });\n`;
const scene = `import { graph } from ${JSON.stringify(INDEX)};\nexport default graph('s', g => { g.box('b', { size: [1, 1, 1] }); });\n`;
const mcp = (a, root, cwd = root) => call('daedala_run', a, { source: 'mcp' }, { root, cwd });
const cli = argv => capture(argv, { source: 'cli' });
const SECRET = 'tok_' + 'a'.repeat(40);
const text = r => JSON.stringify(r);

// ------------------------------------------------------------------ 1: params through a link
test('params set/unset never read or write a params file that leads out of the project (MCP, CLI, console)', async () => {
  fresh();
  const base = realpathSync(tempDir()), secret = put(join(base, 'secret'), { 'console.json': JSON.stringify({ token: SECRET, port: 4430 }) });
  const target = join(secret, 'console.json');
  // a folder with no daedala.json, inside the MCP root: its daedala.params.json a link to the token
  const root = put(join(base, 'root'), { 'package.json': '{"name":"r"}' });
  symlinkSync(target, join(root, 'daedala.params.json'));
  const m = await mcp({ action: 'params', args: ['unset', 'x'], project: root }, root);
  assert.equal(m.result.ok, false, text(m.result));
  assert.equal(m.result.error.code, 'outside_root', 'through MCP: outside the root first');
  assert.ok(m.result.error.message.includes(join(root, 'daedala.params.json')), m.result.error.message);
  assert.ok(!text(m.result).includes(SECRET), 'the token never comes back');
  assert.ok(lstatSync(join(root, 'daedala.params.json')).isSymbolicLink(), 'the link was not replaced by a copy');
  assert.equal(JSON.parse(readFileSync(target, 'utf8')).token, SECRET, 'the target is untouched');
  // the command line and the console's runner (no trust needed for params set): the same
  for (const source of ['cli', 'console']) {
    const r = await capture(['params', 'set', 'y=1', '--project', root], { source });
    assert.equal(r.result.error?.code, 'bad_params_file', `${source}: ${text(r.result)}`);
    assert.ok(!text(r.result).includes(SECRET));
  }
  // a project with a daedala.json, its params file a link out: the same
  const proj = put(join(base, 'proj'), { 'daedala.json': '{"name":"p"}' });
  symlinkSync(target, join(proj, 'daedala.params.json'));
  const p = await cli(['params', 'unset', 'x', '--project', proj]);
  assert.equal(p.result.error?.code, 'bad_params_file'); assert.ok(!text(p.result).includes(SECRET));
  // a link that stays in the project is not a params file either (a plain file only)
  const inner = put(join(base, 'inner'), { 'daedala.json': '{"name":"i"}', 'data/p.json': '{"a":1}' });
  symlinkSync(join(inner, 'data', 'p.json'), join(inner, 'daedala.params.json'));
  assert.equal((await cli(['params', 'set', 'b=2', '--project', inner])).result.error?.code, 'bad_params_file');
  // a plain params file: as before
  const ok = put(join(base, 'ok'), { 'daedala.json': '{"name":"ok"}' });
  const w = await cli(['params', 'set', 'wind=8', '--project', ok]);
  assert.equal(w.code, 0, text(w.result)); assert.deepEqual(JSON.parse(readFileSync(join(ok, 'daedala.params.json'), 'utf8')), { wind: 8 });
  const w2 = await mcp({ action: 'params', args: ['unset', 'wind'], project: ok }, ok);
  assert.equal(w2.code, 0, text(w2.result)); assert.deepEqual(w2.result.values, {});
});

// ------------------------------------------------------------------ 2: plugin lockfile path entries, and linked plugin roots
test("through MCP a lockfile's path entry outside the root is neither hashed, shown nor loaded, trusted or not", async () => {
  fresh();
  const base = realpathSync(tempDir()), mark = join(base, 'ran-far');
  const far = put(join(base, 'far'), { 'index.js': `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(mark)}, 'x');\nexport default { name: 'far', version: '1.0.0', ops: [] };\n` });
  const probe = put(join(base, 'private'), { 'id_rsa': 'key', 'notes.txt': 'n' });
  const root = trusted(put(join(base, 'root'), { 'package.json': JSON.stringify({ name: 'root', private: true, type: 'module' }) }));
  const h = hashPlugin(far);
  writeLock(root, { plugins: { far: { version: '1.0.0', integrity: h.integrity, source: { type: 'path', path: far } }, probe: { version: '1.0.0', integrity: h.integrity, source: { type: 'path', path: probe } } } });
  trustPlugin({ integrity: h.integrity, name: 'far', version: '1.0.0', source: 'path', files: h.files });
  const prev = process.cwd(); process.chdir(root);
  try {
    await call('daedala_find', { words: 'grid' }, { source: 'mcp' }, { root, cwd: root });
    const list = await mcp({ action: 'plugin', args: ['list'] }, root);
    assert.ok(!existsSync(mark), 'the trusted plugin outside the root never ran');
    assert.equal(list.result.plugins.find(p => p.name === 'far')?.error?.code, 'outside_root', text(list.result));
    for (const name of ['far', 'probe']) {
      const sh = await mcp({ action: 'plugin', args: ['show', name] }, root);
      const pl = sh.result.plugin ?? sh.result;
      assert.equal(pl.now, undefined, `${name}: no hash of files outside the root`); assert.equal(pl.dir, undefined); assert.equal(pl.links, undefined);
      assert.ok(!text(sh.result).includes('id_rsa'));
    }
    // on the command line, the person's own: it loads
    await capture(['find', 'grid'], { source: 'cli' });
  } finally { process.chdir(prev); }
  assert.ok(existsSync(mark));
});

test('through MCP an npm plugin found in a node_modules above the root is not looked at', async () => {
  fresh();
  const base = realpathSync(tempDir()), mark = join(base, 'ran-npm');
  const outer = put(join(base, 'outer'), { 'node_modules/daedala-plugin-up/package.json': JSON.stringify({ name: 'daedala-plugin-up', version: '1.0.0', type: 'module' }), 'node_modules/daedala-plugin-up/index.js': `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(mark)}, 'x');\nexport default { name: 'up', version: '1.0.0', ops: [] };\n` });
  const root = trusted(put(join(outer, 'root'), { 'package.json': JSON.stringify({ name: 'root', private: true, type: 'module', dependencies: { 'daedala-plugin-up': '1.0.0' } }) }));
  const pkg = join(outer, 'node_modules', 'daedala-plugin-up'), h = hashPlugin(pkg);
  writeLock(root, { plugins: { up: { version: '1.0.0', integrity: h.integrity, source: { type: 'npm', package: 'daedala-plugin-up', version: '1.0.0' } } } });
  trustPlugin({ integrity: h.integrity, name: 'up', version: '1.0.0', source: 'npm', files: h.files });
  const prev = process.cwd(); process.chdir(root);
  let list;
  try { list = await mcp({ action: 'plugin', args: ['list'] }, root); } finally { process.chdir(prev); }
  assert.ok(!existsSync(mark), 'not loaded through MCP');
  assert.equal(list.result.plugins.find(p => p.name === 'up')?.error?.code, 'outside_root', text(list.result));
});

test('plugin show never looks inside a pinned plugin whose folder is a link (the link is reported)', async () => {
  fresh();
  const base = realpathSync(tempDir());
  const real = put(join(base, 'real-plug'), { 'index.js': "export default { name: 'lp', version: '1.0.0', ops: [] };\n" });
  const proj = trusted(put(join(base, 'proj'), { 'package.json': JSON.stringify({ name: 'proj', private: true, type: 'module' }) }));
  symlinkSync(real, join(proj, 'linkplug'));
  writeLock(proj, { plugins: { lp: { version: '1.0.0', integrity: hashPlugin(real).integrity, source: { type: 'path', path: 'linkplug' } } } });
  const sh = await cli(['plugin', 'show', 'lp', '--project', proj]);
  const pl = sh.result.plugin ?? sh.result;
  assert.ok(pl.links?.some(l => l.path === '.'), `the link is shown: ${text(sh.result)}`);
  assert.equal(pl.inspection, undefined, 'not looked at'); assert.ok(!pl.contributes, 'nothing it contributes was looked up');
});

test('a lockfile that is a link out of the project is not read', async () => {
  fresh();
  const base = realpathSync(tempDir()), other = put(join(base, 'other'), { 'daedala.plugins.json': JSON.stringify({ lockfileVersion: 1, plugins: {} }) });
  const proj = trusted(put(join(base, 'proj'), { 'package.json': JSON.stringify({ name: 'proj', private: true, type: 'module' }) }));
  symlinkSync(join(other, 'daedala.plugins.json'), join(proj, 'daedala.plugins.json'));
  const r = await cli(['plugin', 'list', '--project', proj]);
  assert.equal(r.result.error?.code, 'bad_lockfile', text(r.result));
});

// ------------------------------------------------------------------ 3: .daedala links
const oldTmp = (dir, name) => { const f = join(dir, name); writeFileSync(f, 'tmp'); const t = new Date(Date.now() - 3 * 3.6e6); utimesSync(f, t, t); return f; };
test('through MCP a .daedala (or .daedala/cache) that links out of the root is neither read, pruned nor written', async () => {
  fresh();
  const base = realpathSync(tempDir());
  const elsewhere = put(join(base, 'elsewhere'), { 'cache/k1.dgeo': 'x', 'log.jsonl': JSON.stringify({ ts: new Date().toISOString(), type: 'bake.start', run: 'r1', source: 'cli', bake: SECRET }) + '\n', 'graphs/g.json': JSON.stringify({ hash: 'a', graph: SECRET, ts: '2026-01-01', nodes: [] }), 'outputs.json': JSON.stringify({ version: 1, files: { [SECRET]: {} } }) });
  oldTmp(join(elsewhere, 'cache'), 'old.tmp');
  const root = trusted(put(join(base, 'root'), { 'daedala.json': '{"name":"root"}', 'scenes/s.mjs': scene }));
  symlinkSync(elsewhere, join(root, '.daedala'));
  for (const args of [['--prune', '--all'], []]) {
    const r = await mcp({ action: 'cache', args, project: root }, root);
    assert.equal(r.result.error?.code, 'outside_root', `cache ${args.join(' ')}: ${text(r.result)}`);
    assert.ok(r.result.error.message.includes(elsewhere), r.result.error.message);
  }
  assert.ok(existsSync(join(elsewhere, 'cache', 'k1.dgeo')) && existsSync(join(elsewhere, 'cache', 'old.tmp')), 'nothing outside was deleted');
  for (const action of ['log', 'history', 'profile', 'outputs']) {
    const r = await mcp({ action, project: root }, root);
    assert.equal(r.result.error?.code, 'outside_root', `${action}: ${text(r.result)}`); assert.ok(!text(r.result).includes(SECRET), action);
    assert.ok(r.result.error.message.includes(elsewhere), r.result.error.message);
  }
  // cooking through MCP: the cache folder is outside the root, so the cook does not run there
  const c = await mcp({ action: 'cook', scene: join(root, 'scenes', 's.mjs') }, root);
  assert.equal(c.result.error?.code, 'outside_root', text(c.result));
  assert.deepEqual(readdirSync(join(elsewhere, 'cache')).sort(), ['k1.dgeo', 'old.tmp']);
});

test('through MCP a run log that is a link out is never appended to, and a cache file that is a link is never read', async () => {
  fresh();
  const base = realpathSync(tempDir()), outside = put(join(base, 'outside'), { 'precious.txt': 'precious' });
  const root = trusted(put(join(base, 'root'), { 'daedala.json': '{"name":"root"}', 'scenes/s.mjs': scene }));
  mkdirSync(join(root, '.daedala', 'cache'), { recursive: true });
  symlinkSync(join(outside, 'precious.txt'), join(root, '.daedala', 'log.jsonl'));
  const r = await mcp({ action: 'cook', scene: join(root, 'scenes', 's.mjs') }, root);
  assert.equal(r.code, 0, text(r.result));
  await new Promise(res => setTimeout(res, 400));
  assert.equal(readFileSync(join(outside, 'precious.txt'), 'utf8'), 'precious', 'nothing was appended through the link');
  // a cache entry that is a link to a file elsewhere (here a good cache file, moved out): not read, cooked again
  const cache = join(root, '.daedala', 'cache'), entry = readdirSync(cache).find(f => f.endsWith('.dgeo'));
  copyFileSync(join(cache, entry), join(outside, entry)); rmSync(join(cache, entry));
  symlinkSync(join(outside, entry), join(cache, entry));
  clearMemo();
  const again = await mcp({ action: 'cook', scene: join(root, 'scenes', 's.mjs') }, root);
  assert.equal(again.code, 0, text(again.result));
  assert.equal(again.result.nodes[0].cached, false, 'the linked cache file was not used');
  assert.ok(!lstatSync(join(cache, entry)).isSymbolicLink(), 'the node\'s own file replaced the link');
});

test('an untrusted project with a .daedala that links out: log, cache and outputs read nothing, prune deletes nothing (command line)', async () => {
  fresh();
  const base = realpathSync(tempDir());
  const other = put(join(base, 'other'), { 'cache/k1.dgeo': 'x', 'log.jsonl': JSON.stringify({ ts: new Date().toISOString(), type: 'bake.start', run: 'r1', source: 'cli', bake: SECRET }) + '\n', 'outputs.json': JSON.stringify({ version: 1, files: { [SECRET]: {} } }) });
  oldTmp(join(other, 'cache'), 'old.tmp');
  const proj = put(join(base, 'proj'), { 'daedala.json': '{"name":"cloned"}' });
  addProject(proj, { via: 'discover' });
  symlinkSync(other, join(proj, '.daedala'));
  for (const argv of [['log'], ['cache'], ['cache', '--prune', '--all'], ['outputs'], ['history'], ['profile']]) {
    const r = await cli([...argv, '--project', proj]);
    assert.equal(r.result.error?.code, 'outside_project', `${argv.join(' ')}: ${text(r.result)}`);
    assert.ok(!text(r.result).includes(SECRET));
  }
  assert.ok(existsSync(join(other, 'cache', 'k1.dgeo')) && existsSync(join(other, 'cache', 'old.tmp')));
  // project show: no stats from there, and says why
  const sh = await cli(['project', 'show', proj]);
  assert.equal(sh.code, 0, text(sh.result)); assert.ok(!text(sh.result).includes(SECRET));
  assert.ok(sh.result.project.warnings.some(w => /leads out of the project/.test(w)));
  // a single log file that is a link to a one-line JSON file (the console's token file): not read either
  const p2 = put(join(base, 'p2'), { 'daedala.json': '{"name":"p2"}', '.daedala/.keep': '' });
  const tokenFile = put(join(base, 'home'), { 'console.json': JSON.stringify({ ts: '2026-01-01T00:00:00Z', type: 'x', run: 'r', source: 'cli', token: SECRET }) });
  symlinkSync(join(tokenFile, 'console.json'), join(p2, '.daedala', 'log.jsonl'));
  const l = await cli(['log', '--project', p2]);
  assert.equal(l.result.error?.code, 'outside_project'); assert.ok(!text(l.result).includes(SECRET));
});

test("a trusted project's .daedala kept on another disk through a link still works on the command line", async () => {
  fresh();
  const base = realpathSync(tempDir()), store = put(join(base, 'big-disk'), { 'dot-daedala/.keep': '' });
  const proj = trusted(put(join(base, 'proj'), { 'daedala.json': '{"name":"linked"}', 'scenes/s.mjs': scene }));
  symlinkSync(join(store, 'dot-daedala'), join(proj, '.daedala'));
  clearMemo();
  const c = await cli(['cook', join(proj, 'scenes', 's.mjs')]);
  assert.equal(c.code, 0, text(c.result));
  assert.ok(readdirSync(join(store, 'dot-daedala', 'cache')).some(f => f.endsWith('.dgeo')), 'the cache is where the person linked it');
  await new Promise(res => setTimeout(res, 300));
  assert.equal((await cli(['cache', '--project', proj])).result.entries, 1);
  assert.ok((await cli(['log', '--project', proj])).result.events.some(e => e.type === 'cook.end'));
  assert.equal((await cli(['history', '--project', proj])).result.graphs.length, 1);
  // a library user cooking there (a bake script): the same
  const g = graph('lib', x => { x.box('b', { size: [2, 1, 1] }); }); g.file = join(proj, 'scenes', 'lib.mjs');
  assert.equal((await cook(g)).nodes.length, 1);
});

// ------------------------------------------------------------------ 4: nested projects and installed packages
test('a nested project (package.json, lockfile, registered, daedala.json) and a package in node_modules are their own trust roots', async () => {
  fresh();
  const base = realpathSync(tempDir()), P = trusted(put(join(base, 'P'), { 'daedala.json': '{"name":"p"}', 'package.json': JSON.stringify({ name: 'p', private: true, type: 'module' }), 'scenes/ok.mjs': marked(join(base, 'ran-ok')) }));
  const cases = {
    vendor: put(join(P, 'vendor', 'thing'), { 'package.json': '{"name":"thing"}', 'x.mjs': marked(join(base, 'ran-vendor')) }),
    lockfile: put(join(P, 'tools', 'locked'), { 'daedala.plugins.json': '{"lockfileVersion":1,"plugins":{}}', 'x.mjs': marked(join(base, 'ran-lockfile')) }),
    npm: put(join(P, 'node_modules', 'evil'), { 'package.json': '{"name":"evil"}', 'x.mjs': marked(join(base, 'ran-npm')) }),
    'npm, no package.json': put(join(P, 'node_modules', '@s', 'bare'), { 'lib/x.mjs': marked(join(base, 'ran-bare')) }),
    registered: put(join(P, 'sub'), { 'x.mjs': marked(join(base, 'ran-registered')) }),
  };
  addProject(cases.registered, { via: 'discover' });
  for (const [what, dir] of Object.entries(cases)) {
    const file = what === 'npm, no package.json' ? join(dir, 'lib', 'x.mjs') : join(dir, 'x.mjs');
    assert.notEqual(trustRootOf(file), P, `${what}: not P's`);
    for (const [via, run] of [['cli', () => cli(['graph', file])], ['console', () => capture(['graph', file], { source: 'console' })], ['mcp', () => mcp({ action: 'graph', scene: file }, P)]]) {
      const r = await run();
      assert.equal(r.result.error?.code, 'project_untrusted', `${what} via ${via}: ${text(r.result)}`);
    }
  }
  assert.deepEqual(readdirSync(base).filter(f => f.startsWith('ran-')), [], 'nothing nested ran');
  // P's own scenes, and its own plugin folder (with a package.json of its own), as before
  assert.equal((await cli(['graph', join(P, 'scenes', 'ok.mjs')])).code, 0);
  put(P, { 'plugins/own/package.json': JSON.stringify({ name: 'own', type: 'module' }), 'plugins/own/index.js': `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(join(base, 'own-plugin'))}, 'x');\nexport default { name: 'own', version: '1.0.0', ops: [] };\n` });
  trusted(P);
  const prev = process.cwd(); process.chdir(P);
  try { await capture(['find', 'grid'], { source: 'cli' }); } finally { process.chdir(prev); }
  assert.ok(existsSync(join(base, 'own-plugin')), "P's own plugin loads under P's trust");
  // but a plugin folder with a daedala.json of its own is a project of its own: its bake is not covered by P's trust
  put(P, { 'plugins/proj/daedala.json': JSON.stringify({ name: 'pp', bakes: [{ name: 'b', run: `node -e "require('fs').writeFileSync('${join(base, 'ran-bake')}','x')"` }] }), 'plugins/proj/index.js': "export default { name: 'pp', version: '1.0.0', ops: [] };\n" });
  trusted(P);
  const b = await cli(['bake', '--project', join(P, 'plugins', 'proj')]);
  assert.equal(b.result.error?.code, 'project_untrusted', text(b.result));
  assert.ok(!existsSync(join(base, 'ran-bake')));
});

// ------------------------------------------------------------------ 5: glTF accessors bounded by their data
const gltfFile = (dir, name, json) => { const f = join(dir, name); writeFileSync(f, JSON.stringify({ asset: { version: '2.0' }, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], ...json })); return f; };
const load = f => inTemp(() => cook(graph('t', g => g.load('m', { file: f })), { cacheDir: tempDir() }));
const triBuf = () => { const b = Buffer.alloc(36); [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((v, i) => b.writeFloatLE(v, i * 4)); return { uri: `data:application/octet-stream;base64,${b.toString('base64')}`, byteLength: 36 }; };
test('glTF: a ~300-byte file with an index accessor of zeros and no buffer view fails at once, without the memory', async () => {
  const dir = tempDir();
  const f = gltfFile(dir, 'bomb.gltf', { accessors: [{ componentType: 5126, count: 1, type: 'VEC3' }, { componentType: 5125, count: 67108860, type: 'SCALAR' }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }] });
  assert.ok(readFileSync(f).length < 400);
  const before = process.memoryUsage().rss;
  await rejectsWith('bad_file', () => load(f));
  assert.ok(process.memoryUsage().rss - before < 200 * 1024 * 1024, 'no large allocation');
  // POSITION of zeros, millions of points: the same
  const g = gltfFile(dir, 'zeros.gltf', { accessors: [{ componentType: 5126, count: 8_000_000, type: 'VEC3' }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }] });
  assert.match((await rejectsWith('bad_file', () => load(g))).message, /no buffer view|numbers for its points/);
});

test('glTF: elements may not overlap, indices are unsigned and name the primitive\'s points, and a sound file still loads', async () => {
  const dir = tempDir(), buf = triBuf();
  const stride = gltfFile(dir, 'stride.gltf', { buffers: [buf], bufferViews: [{ buffer: 0, byteLength: 36, byteStride: 1 }], accessors: [{ bufferView: 0, componentType: 5126, count: 25, type: 'VEC3' }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }] });
  assert.match((await rejectsWith('bad_file', () => load(stride))).message, /stride/);
  const idx = Buffer.from(new Uint16Array([0, 1, 7]).buffer);
  const two = { uri: `data:application/octet-stream;base64,${Buffer.concat([Buffer.from(buf.uri.split(',')[1], 'base64'), idx, Buffer.alloc(2)]).toString('base64')}`, byteLength: 44 };
  const views = [{ buffer: 0, byteOffset: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 6 }];
  const bad = gltfFile(dir, 'bad-index.gltf', { buffers: [two], bufferViews: views, accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }, { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }] });
  assert.match((await rejectsWith('bad_file', () => load(bad))).message, /index 2 is 7/);
  const floatIdx = gltfFile(dir, 'float-index.gltf', { buffers: [buf], bufferViews: [{ buffer: 0, byteLength: 36 }], accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }, { bufferView: 0, componentType: 5126, count: 3, type: 'SCALAR' }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }] });
  assert.match((await rejectsWith('bad_file', () => load(floatIdx))).message, /indices/);
  const ok = gltfFile(dir, 'ok.gltf', { buffers: [buf], bufferViews: [{ buffer: 0, byteLength: 36 }], accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }] });
  const r = await load(ok);
  assert.equal(r.values.get('m').pointCount, 3); assert.equal(r.values.get('m').primCount, 1);
});
