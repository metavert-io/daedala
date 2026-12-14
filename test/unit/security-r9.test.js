// Security round 9, paths: what the follow-up review of round 8 found in how paths are checked, read and written. Each
// test here failed before its fix.
//
//   - on a volume that ignores case (macOS's APFS, Windows' NTFS) a path compared by its text could name node_modules as
//     NODE_MODULES or out as OUT and pass every check: paths are now resolved to one canonical form (each name as the file
//     system holds it), and the names Daedala refuses are refused in any case there;
//   - a file Daedala writes is never the folder it must stay in (the project, the MCP root) itself;
//   - a reader opens the path its check returned, never resolving it again, and makes sure once the file is open that no
//     link came onto that path; a writer makes sure of the same for the temporary file it writes;
//   - a process an MCP call starts (a bake) is held to the call's root.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { closeSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { graph, cook, writeImage, loadPluginSet } from '../../src/index.js';
import { call } from '../../src/cli/mcp.js';
import { withRunContext } from '../../src/project/context.js';
import { openPlainFile, realish } from '../../src/project/confine.js';
import { assertRunnable, isBuiltin, trustRootOf } from '../../src/project/trust.js';
import { opFile, scriptFile } from '../../src/project/outdir.js';
import { writeFileExclusive } from '../../src/cache/writer.js';
import { hashPlugin, trustPlugin, writeLock } from '../../src/plugins/lock.js';
import { registry } from '../../src/ops/index.js';
import { rejectsWith, tempDir, trusted } from './helpers.js';

const fs = createRequire(import.meta.url)('node:fs');
const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
const OWN = realpathSync.native(fileURLToPath(new URL('../..', import.meta.url)));
const write = (dir, files) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); } return dir; };
const sha = b => createHash('sha256').update(b).digest('hex');

// Does the temporary folder's volume ignore case? (macOS and Windows by default; the case tests are about such a volume)
const FOLDS = (() => { const d = tempDir(); mkdirSync(join(d, 'probe')); return existsSync(join(d, 'PROBE')); })();
const CASE = FOLDS ? false : 'the temporary folder is on a volume that tells case apart';

// Run fn while fs[name] is wrapped by hook(original) (Daedala's modules import node:fs by name: syncBuiltinESMExports
// carries the wrapper to them), then put the original back.
async function hooked(name, hook, fn) {
  const orig = fs[name];
  fs[name] = hook(orig); syncBuiltinESMExports();
  try { return await fn(); } finally { fs[name] = orig; syncBuiltinESMExports(); }
}

// ------------------------------------------------------------------ one canonical path form
test('realish names a path as the file system holds it: the part that is there in its own case, the rest as given', { skip: CASE }, () => {
  const d = tempDir();
  mkdirSync(join(d, 'Box', 'sub'), { recursive: true });
  assert.equal(realish(join(d, 'BOX', 'SUB', 'new.txt')), join(d, 'Box', 'sub', 'new.txt'));
  assert.equal(realish(join(d.toUpperCase(), 'box')), join(d, 'Box'), 'every folder on the way, the temporary folder too');
});

test('src/ resolves paths only with the native realpath, which names each folder as the file system holds it', () => {
  const hits = [];
  const walk = dir => { for (const e of readdirSync(dir, { withFileTypes: true })) { const f = join(dir, e.name); if (e.isDirectory()) walk(f); else if (/\.(js|mjs)$/.test(e.name)) readFileSync(f, 'utf8').split('\n').forEach((l, i) => { if (/(^|[^.\w])realpathSync\s*\(/.test(l) && !/^\s*\/\//.test(l)) hits.push(`${relative(OWN, f)}:${i + 1}`); }); } };
  walk(join(OWN, 'src'));
  assert.deepEqual(hits, [], 'use realpathSync.native (or confine.js realPath / realish): the JavaScript realpath keeps the caller\'s spelling');
});

test('a package under a trusted project\'s node_modules is its own, however the path spells node_modules', { skip: CASE }, () => {
  const p = trusted(write(tempDir(), { 'package.json': JSON.stringify({ name: 'proj', private: true }), 'node_modules/foo/evil.mjs': 'export default 1;\n' }));
  for (const spell of ['node_modules', 'NODE_MODULES', 'Node_Modules']) {
    const f = join(p, spell, 'foo', 'evil.mjs');
    assert.equal(trustRootOf(f), join(p, 'node_modules', 'foo'), spell);
    assert.throws(() => assertRunnable(f, { via: 'cli' }), e => e.code === 'project_untrusted', spell);
  }
});

test('what npm put under a folder that ships with Daedala is not built in, whatever case the path spells node_modules in', { skip: CASE }, () => {
  const d = mkdtempSync(join(OWN, 'test', '.case-'));
  try {
    write(d, { 'node_modules/pkg/x.mjs': 'export default 1;\n' });
    assert.equal(isBuiltin(d), true, 'the folder itself ships with Daedala');
    for (const spell of ['node_modules', 'NODE_MODULES', 'Node_Modules']) assert.equal(isBuiltin(join(d, spell, 'pkg')), false, spell);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// a pinned plugin: its files hashed (out/, .git, .daedala and node_modules left out) and that hash trusted here
const plugin = ({ name, head = '', extra = '' }) => `import { definePlugin, Geometry } from 'daedala';
${head}
export default definePlugin({
  name: '${name}', version: '1.0.0', description: 'a test plugin',
  ops: [{ name: '${name}_op', version: 1, category: 'make', summary: 'One point (a test op).', settings: {}, cook() { return Geometry.fromPositions(new Float32Array(3)); } }],
  ${extra}
});
`;
function pin(dir, name, path) {
  const h = hashPlugin(path, { links: 'allow' });
  writeLock(dir, { plugins: { [name]: { version: '1.0.0', source: { type: 'path', path }, integrity: h.integrity, contributes: { ops: [`${name}_op`], solvers: [], nodes: [], commands: [], presets: [] } } } });
  trustPlugin({ integrity: h.integrity, name, version: '1.0.0', source: `path ${path}`, files: h.files });
}
const pkgProject = () => trusted(write(tempDir(), { 'package.json': JSON.stringify({ name: 'proj', private: true, type: 'module' }) }));

test('a pinned plugin reaches none of the folders its hash leaves out by spelling them in another case: imports, page modules, links', { skip: CASE }, async () => {
  // out/ is not hashed: code there can change while the plugin's hash stays the same
  const p1 = write(tempDir(), { 'index.js': plugin({ name: 'caseimp', head: "import './OUT/payload.mjs';" }), 'out/payload.mjs': 'globalThis.__r9Case = 1;\nexport {};\n' });
  const d1 = pkgProject();
  pin(d1, 'caseimp', p1);
  const s1 = await loadPluginSet(d1, { strict: false });
  assert.equal(s1.problems[0]?.code, 'plugin_unhashed_import', JSON.stringify(s1.problems));
  assert.equal(globalThis.__r9Case, undefined, 'the unhashed file never ran');
  const p2 = write(tempDir(), { 'index.js': plugin({ name: 'casemod', extra: "nodes: { n: './OUT/n.js' }," }), 'out/n.js': 'export const n = 1;\n' });
  const d2 = pkgProject();
  pin(d2, 'casemod', p2);
  assert.equal((await loadPluginSet(d2, { strict: false })).problems[0]?.code, 'plugin_path_outside');
  // a link inside the plugin into out/, its target spelt OUT: the hash would cover the link's text, not what it leads to
  const p3 = write(tempDir(), { 'index.js': plugin({ name: 'caselink' }), 'out/b.js': 'export const b = 1;\n' });
  symlinkSync('OUT/b.js', join(p3, 'b.js'));
  assert.throws(() => hashPlugin(p3), e => e.code === 'plugin_symlink');
});

// ------------------------------------------------------------------ a file written is never the folder it stays in
function sceneProject() {
  const proj = trusted(write(tempDir(), { 'daedala.json': JSON.stringify({ name: 'p', scenes: ['scenes/*.mjs'] }), 'scenes/s.mjs': `import { graph } from ${JSON.stringify(INDEX)};\nexport default graph('s', g => { g.box('b', { size: [1, 1, 1] }); });\n` }));
  return proj;
}
// what is beside a folder whose name starts like it (a temporary file written there would start so)
const besides = dir => readdirSync(dirname(dir)).filter(n => n !== basename(dir) && (n.startsWith(`${basename(dir)}.`) || n.startsWith(`.${basename(dir)}.`)));

test('a file Daedala writes is never its project folder or its MCP root itself: render --out ., export to the project, writeImage to the root', async () => {
  const proj = sceneProject();
  // through MCP: render's picture named as the root (and `.`, which names no file at all: refused before it is resolved)
  const r = await call('daedala_run', { action: 'render', scene: 'scenes/s.mjs', node: 'b', args: ['--out', proj] }, { source: 'mcp' }, { root: proj, cwd: proj });
  assert.equal(r.result.error?.code, 'outside_root', JSON.stringify(r.result));
  const dot = await call('daedala_run', { action: 'render', scene: 'scenes/s.mjs', node: 'b', args: ['--out', '.'] }, { source: 'mcp' }, { root: proj, cwd: proj });
  assert.equal(dot.result.error?.code, 'bad_path', JSON.stringify(dot.result));
  assert.deepEqual(besides(proj), [], 'nothing written beside the root');
  // an op's file: the project folder itself
  await rejectsWith('outside_project', () => opFile({ graph: { file: join(proj, 'scenes', 's.mjs') } }, '..'));
  // a program's writer inside an MCP call: the root itself
  await rejectsWith('outside_root', () => withRunContext({ source: 'mcp', box: proj }, () => scriptFile(proj)));
  const { values } = await cook(graph('img9', g => { g.heightfield('hf', { size: [2, 2], dx: 1, layers: { height: 'x' } }); }), { cacheDir: tempDir() });
  await rejectsWith('outside_root', () => withRunContext({ source: 'mcp', box: proj }, () => writeImage(values.get('hf'), { r: 'height' }, proj)));
  assert.deepEqual(besides(proj), []);
  // inside, as before
  assert.equal(opFile({ graph: { file: join(proj, 'scenes', 's.mjs') } }, '../out/a.glb').file, join(proj, 'out', 'a.glb'));
});

// ------------------------------------------------------------------ readers and writers: the checked path, still that once open
// A model in the project, and a file outside it that a link swapped in would lead to.
function modelSwap() {
  const proj = trusted(write(tempDir(), { 'daedala.json': JSON.stringify({ name: 'p' }), 'scenes/s.mjs': '', 'models/m.glb': 'inside' }));
  const away = write(tempDir(), { 'm.glb': 'SECRET-OUTSIDE' });
  return { proj, away, scene: { file: join(proj, 'scenes', 's.mjs') }, model: join(proj, 'models', 'm.glb') };
}

test('load reads the model at the path its check returned: a link swapped in at its name after the check reads nothing outside', async () => {
  const { proj, away, scene, model } = modelSwap();
  const load = registry.get('load');
  let armed = true;
  // just after the check looks at the model's own name, it becomes a link to the file outside
  const key = await hooked('lstatSync', orig => (p, ...a) => {
    const st = orig(p, ...a);
    if (armed && String(p) === model) { armed = false; renameSync(model, `${model}.real`); symlinkSync(join(away, 'm.glb'), model); }
    return st;
  }, () => load.keyExtra({ file: '../models/m.glb' }, scene));
  assert.equal(armed, false, 'the swap happened');
  assert.notEqual(key, sha(Buffer.from('SECRET-OUTSIDE')), 'the file outside was not read');
  assert.match(String(key), /^refused/);
  assert.ok(proj);
});

test('openPlainFile real: a folder on the checked path swapped for a link before the open is refused once open, before a byte is read', async () => {
  const { away, model } = modelSwap();
  const dir = dirname(model);
  let armed = true;
  await hooked('openSync', orig => (p, ...a) => {
    if (armed && String(p) === model) { armed = false; renameSync(dir, `${dir}-real`); symlinkSync(away, dir); }
    return orig(p, ...a);
  }, async () => {
    let fd = null;
    try { fd = openPlainFile(model, { what: 'The model file', real: true }).fd; } catch (e) { assert.equal(e.code, 'bad_file'); assert.equal(e.details?.why, 'moved'); }
    if (fd !== null) { closeSync(fd); assert.fail('the file behind the swapped folder was opened and handed back'); }
  });
  assert.equal(armed, false, 'the swap happened');
});

test('writeFileExclusive real: a folder on the checked path swapped for a link before the write puts nothing outside', async () => {
  const proj = tempDir(), away = tempDir(), dir = join(proj, 'out');
  mkdirSync(dir);
  const file = join(dir, 'x.glb');
  let armed = true;
  await hooked('openSync', orig => (p, ...a) => {
    if (armed && String(p).startsWith(`${file}.`)) { armed = false; renameSync(dir, `${dir}-real`); symlinkSync(away, dir); }
    return orig(p, ...a);
  }, async () => {
    try { writeFileExclusive(file, 'DATA', { real: true }); } catch (e) { assert.equal(e.details?.why, 'moved', e.message); }
  });
  assert.equal(armed, false, 'the swap happened');
  assert.deepEqual(readdirSync(away), [], 'nothing was written in the folder the link leads to');
});

// ------------------------------------------------------------------ a process an MCP call starts keeps the call's root
test('a bake run through MCP is held to the server\'s root: what its script writes through Daedala stays inside', async () => {
  const away = tempDir();
  const proj = trusted(write(tempDir(), {
    'daedala.json': JSON.stringify({ name: 'bk', bakes: [{ name: 'img', run: 'node bake.mjs', outputs: ['out/**'] }] }),
    'bake.mjs': `import { graph, cook, writeImage } from ${JSON.stringify(INDEX)};
const { values } = await cook(graph('b', g => { g.heightfield('hf', { size: [2, 2], dx: 1, layers: { height: 'x' } }); }), { cacheDir: '.daedala/cache' });
writeImage(values.get('hf'), { r: 'height' }, process.argv[2]);
`,
  }));
  const out = join(away, 'x.png');
  const r = await call('daedala_run', { action: 'bake', project: proj, args: ['img', out] }, { source: 'mcp' }, { root: proj, cwd: proj });
  assert.equal(existsSync(out), false, `nothing written outside the root (${JSON.stringify(r.result).slice(0, 300)})`);
  assert.equal(r.result.ok, false);
  // inside the root it writes, as before
  const ok = await call('daedala_run', { action: 'bake', project: proj, args: ['img', join(proj, 'out', 'x.png')] }, { source: 'mcp' }, { root: proj, cwd: proj });
  assert.equal(ok.result.ok, true, JSON.stringify(ok.result).slice(0, 300));
  assert.ok(existsSync(join(proj, 'out', 'x.png')));
});
