// Security round 13: what the later reviews of the last security pull request found in older code paths. Each test here
// failed before its fix (those that show a legitimate use still works say so).
//
//   - the MCP server and a plugin's command read `plugin run`'s command line one way (argv.js readCommandArgs): a --json
//     between an option and its value, or a value that starts with --, no longer pairs one way for the check and another
//     for the command; and every checked path goes back at the word it came from, never found again by its text;
//   - a plugin command's --out that is a link is refused (the command could write through it); render's --out that ends
//     in no file's name (`/`, `.`, `..`) is refused, never followed to where a link at the name leads;
//   - `daedala demo` writes its files at their own names (never through a link there) in a folder that is not a link;
//   - a graph snapshot is written only in a plain .daedala/graphs folder, never through a link at it;
//   - the run's context is read as its own properties: an own '__proto__' key or Object.prototype.box never lifts or
//     widens the MCP root; the MCP server's process and a bake's preload hold the root from the start;
//   - the command line in a process an MCP call started is held to what the call may run (no --allow-loose, no trusting,
//     no look at a plugin's code the person has not trusted);
//   - /view sends the file it checked and opened, from its descriptor;
//   - writeFileExclusive refuses a temporary file with another name (a hard link), and removes only its own;
//   - the run log rotates plain files only; the engine hash reads only the folder it resolved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { graph, cook, getGpu } from '../../src/index.js';
import { capture } from '../../src/cli/main.js';
import { call } from '../../src/cli/mcp.js';
import { fileIn } from '../../src/project/confine.js';
import * as writer from '../../src/cache/writer.js';
import { LOG, flushLog, logEvent } from '../../src/project/log.js';
import { engineOf } from '../../src/graph/graph.js';
import { addProject } from '../../src/project/registry.js';
import { projectTrust } from '../../src/project/trust.js';
import { viewHandler } from '../../src/console/view.js';
import { rejectsWith, tempDir, trusted } from './helpers.js';

const OWN = fileURLToPath(new URL('../..', import.meta.url));
const INDEX = join(OWN, 'src', 'index.js'), BIN = join(OWN, 'bin', 'daedala.js'), CONTEXT = join(OWN, 'src', 'project', 'context.js'), OUTDIR = join(OWN, 'src', 'project', 'outdir.js');
const write = (dir, files) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); } return dir; };
const isLink = f => { try { return lstatSync(f).isSymbolicLink(); } catch { return false; } };
const text = r => JSON.stringify(r);
const mcp = (a, root, cwd = root) => call('daedala_run', a, { source: 'mcp' }, { root, cwd });
const child = (code, env = {}) => spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 60000, env: { ...process.env, ...env } });
const lastJson = r => { try { return JSON.parse(r.stdout.trim().split('\n').pop()); } catch { return { stdout: r.stdout, stderr: r.stderr.slice(-400) }; } };
// Run fn while fs[name] is wrapped by hook(original) (Daedala's modules import node:fs by name: syncBuiltinESMExports carries
// the wrapper to them), then put the original back.
const fs = createRequire(import.meta.url)('node:fs');
async function hooked(name, hook, fn) {
  const orig = fs[name];
  fs[name] = hook(orig); syncBuiltinESMExports();
  try { return await fn(); } finally { fs[name] = orig; syncBuiltinESMExports(); }
}

let gpuless = false;
try { await getGpu(); } catch (e) { gpuless = `no GPU: ${e.message}`; }

// ------------------------------------------------------------------ plugin run: one reading of its command line
// a trusted project inside the root whose plugin's commands write, with node:fs itself, where --out, --dir and --daedala say
const writers = proj => trusted(write(proj, {
  'package.json': JSON.stringify({ name: 'proj', private: true, type: 'module' }),
  'plugins/w/index.js': `import { writeFileSync } from 'node:fs';\nimport { join } from 'node:path';\nexport default { name: 'w', version: '1.0.0', commands: {
  writeit: { summary: 'out', run: a => { writeFileSync(String(a.flags.out), 'WRITTEN'); return { ok: true, out: a.flags.out }; } },
  writedir: { summary: 'dir', run: a => { writeFileSync(join(String(a.flags.dir), 'd.txt'), 'WRITTEN'); return { ok: true }; } },
  writeda: { summary: 'daedala', run: a => { writeFileSync(join(String(a.flags.daedala), 'e.txt'), 'WRITTEN'); return { ok: true }; } },
} };\n`,
}));

test('plugin run through MCP: --json between an option and its value, or a value that starts with --, never takes a path past the check', async () => {
  const base = tempDir(), proj = writers(join(base, 'proj')), away = join(base, 'away');
  mkdirSync(away);
  const prev = process.cwd(); process.chdir(proj);
  try {
    const calls = [
      ['run', 'writeit', '--out', '--json', join(away, 'a.txt')],
      ['run', 'writeit', '--out=--/../../away/b.txt'],
      ['run', 'writedir', '--dir', '--json', away],
      ['run', 'writedir', '--dir=--/../../away'],
      ['run', 'writeda', '--daedala', '--json', away],
      ['run', 'writeda', '--daedala=--/../../away'],
      ['run', '--json', 'writeit', '--out', '--json', join(away, 'c.txt')],
    ];
    for (const args of calls) {
      const r = await mcp({ action: 'plugin', args }, proj);
      assert.deepEqual(readdirSync(away), [], `nothing written outside the root: ${args.join(' ')} -> ${text(r.result)}`);
      assert.notEqual(r.result.ok, true, `${args.join(' ')} refused: ${text(r.result)}`);
    }
    // inside the root, as before: the command gets the path as checked (where it really is)
    const ok = await mcp({ action: 'plugin', args: ['run', 'writeit', '--out', 'inside.txt', '--json'] }, proj);
    assert.equal(ok.result.ok, true, text(ok.result)); assert.equal(readFileSync(join(proj, 'inside.txt'), 'utf8'), 'WRITTEN');
    const inl = await mcp({ action: 'plugin', args: ['run', 'writeit', '--out=sub/inl.txt'] }, proj);
    assert.equal(inl.result.ok, false, 'sub/ is not there: the command fails, inside the root'); mkdirSync(join(proj, 'sub'));
    assert.equal((await mcp({ action: 'plugin', args: ['run', 'writeit', '--out=sub/inl.txt'] }, proj)).result.ok, true);
    assert.equal(readFileSync(join(proj, 'sub', 'inl.txt'), 'utf8'), 'WRITTEN');
  } finally { process.chdir(prev); }
});

test("plugin run through MCP: an --out that is a link (to a file inside the root) is refused, never handed to the command", async () => {
  const proj = writers(tempDir());
  write(proj, { '.git/config': 'CONFIG' });
  symlinkSync(join(proj, '.git', 'config'), join(proj, 'out.txt'));
  const prev = process.cwd(); process.chdir(proj);
  try {
    const r = await mcp({ action: 'plugin', args: ['run', 'writeit', '--out', 'out.txt'] }, proj);
    assert.equal(r.result.error?.code, 'bad_out', text(r.result));
    assert.equal(readFileSync(join(proj, '.git', 'config'), 'utf8'), 'CONFIG', 'the file the link leads to is untouched');
  } finally { process.chdir(prev); }
});

// ------------------------------------------------------------------ render --out: a file's name, at the word it came from
const sceneProject = () => trusted(write(tempDir(), { 'daedala.json': JSON.stringify({ name: 'p', scenes: ['scenes/*.mjs'] }), '.git/config': 'CONFIG', 'scenes/s.mjs': `import { graph } from ${JSON.stringify(INDEX)};\nexport default graph('s', g => { g.box('b', { size: [1, 1, 1] }); });\n` }));

test("render through MCP: an --out that ends in no file's name is refused, never followed through a link at the name", async () => {
  const proj = sceneProject();
  symlinkSync(join(proj, '.git', 'config'), join(proj, 'pic.png'));
  for (const out of ['pic.png/', 'pic.png/.', 'pic.png/..']) {
    const r = await mcp({ action: 'render', scene: 'scenes/s.mjs', node: 'b', size: '64x48', args: ['--out', out] }, proj);
    assert.equal(r.result.error?.code, 'bad_path', `${out}: ${text(r.result)}`);
    assert.equal(readFileSync(join(proj, '.git', 'config'), 'utf8'), 'CONFIG', `${out}: the file the link leads to is untouched`);
  }
  // an option's value that is another option is no path
  const r = await mcp({ action: 'render', scene: 'scenes/s.mjs', node: 'b', args: ['--out'] }, proj);
  assert.equal(r.result.error?.code, 'usage', text(r.result));
});

test('render through MCP: --out and another path option with the same text each get their own checked path', { skip: gpuless }, async () => {
  const proj = sceneProject();
  symlinkSync(join(proj, '.git', 'config'), join(proj, 'pic.png'));
  // --daedala (taken by the parser, unused by render) follows pic.png to .git/config: render's --out must still be pic.png
  const r = await mcp({ action: 'render', scene: 'scenes/s.mjs', node: 'b', size: '64x48', args: ['--out', 'pic.png', '--daedala', 'pic.png'] }, proj);
  assert.equal(r.result.ok, true, text(r.result).slice(0, 300));
  assert.equal(readFileSync(join(proj, '.git', 'config'), 'utf8'), 'CONFIG', 'the file the link leads to is untouched');
  assert.ok(!isLink(join(proj, 'pic.png')) && readFileSync(join(proj, 'pic.png')).readUInt32BE(0) === 0x89504e47, 'the link replaced by the picture');
});

// ------------------------------------------------------------------ daedala demo
test('daedala demo: a demo folder that is a link is refused before anything cooks; files are written at their own names', async () => {
  const repo = tempDir(), mine = write(tempDir(), { 'index.html': 'MY SITE' });
  symlinkSync(mine, join(repo, 'daedala-demo'));
  const r = await capture(['demo', join(repo, 'daedala-demo')], { source: 'cli' });
  assert.equal(r.result.error?.code, 'bad_out', text(r.result));
  assert.equal(readFileSync(join(mine, 'index.html'), 'utf8'), 'MY SITE');
  // what demo, init and plugin new write with: a link at a file's name is replaced, never written through
  const dir = tempDir(), victim = write(tempDir(), { 'v.txt': 'VICTIM' });
  symlinkSync(join(victim, 'v.txt'), join(dir, 'index.html'));
  writer.writeFilesIn(dir, { 'index.html': 'DEMO', 'scenes/a.txt': 'A' }, { what: 'The demo folder' });
  assert.equal(readFileSync(join(victim, 'v.txt'), 'utf8'), 'VICTIM');
  assert.equal(readFileSync(join(dir, 'index.html'), 'utf8'), 'DEMO'); assert.ok(!isLink(join(dir, 'index.html')));
  // and a folder in it that is a link is refused
  symlinkSync(victim, join(dir, 'sub'));
  assert.throws(() => writer.writeFilesIn(dir, { 'sub/x.txt': 'X' }, { what: 'The demo folder' }), e => e.code === 'bad_out');
  assert.equal(existsSync(join(victim, 'x.txt')), false);
});

test('daedala demo in a repository that ships daedala-demo/index.html as a link: the link is replaced, the file it leads to untouched', { skip: gpuless }, async () => {
  const repo = tempDir(), victim = write(tempDir(), { 'bashrc': 'MY SHELL', 'pic': 'MY PIC' });
  mkdirSync(join(repo, 'daedala-demo'));
  symlinkSync(join(victim, 'bashrc'), join(repo, 'daedala-demo', 'index.html'));
  symlinkSync(join(victim, 'pic'), join(repo, 'daedala-demo', 'scene-persp.png'));
  const r = await capture(['demo', join(repo, 'daedala-demo')], { source: 'cli' });
  assert.equal(r.result.ok, true, text(r.result).slice(0, 300));
  assert.equal(readFileSync(join(victim, 'bashrc'), 'utf8'), 'MY SHELL');
  assert.equal(readFileSync(join(victim, 'pic'), 'utf8'), 'MY PIC');
  assert.ok(!isLink(join(repo, 'daedala-demo', 'index.html')) && readFileSync(join(repo, 'daedala-demo', 'index.html'), 'utf8').includes('Daedala demo'));
});

// ------------------------------------------------------------------ graph snapshots
test('graph snapshots are written only in a plain .daedala/graphs folder: never through a link there, into the project itself', async () => {
  const proj = write(tempDir(), { 'daedala.json': JSON.stringify({ name: 'p' }), 'keep/old.json': 'OLD' });
  mkdirSync(join(proj, '.daedala'));
  symlinkSync('..', join(proj, '.daedala', 'graphs'));
  for (const name of ['daedala', 'keep']) {
    const G = graph(name, g => { g.box('b', { size: [1, 1, name.length] }); });
    G.file = join(proj, 'scenes', 's.mjs');
    await cook(G, { cacheDir: tempDir() });
  }
  assert.equal(readFileSync(join(proj, 'daedala.json'), 'utf8'), JSON.stringify({ name: 'p' }), 'the manifest is untouched');
  assert.equal(existsSync(join(proj, 'daedala')), false, 'no version folder made in the project');
  assert.deepEqual(readdirSync(join(proj, 'keep')), ['old.json'], 'nothing written in, or pruned from, a folder of the project');
  assert.equal(existsSync(join(proj, 'keep.json')), false);
  // a trusted project whose .daedala its person linked to another disk still keeps its snapshots there
  const own = trusted(write(tempDir(), { 'daedala.json': JSON.stringify({ name: 'own' }) })), disk = tempDir();
  symlinkSync(disk, join(own, '.daedala'));
  const G = graph('kept13', g => { g.box('b', { size: [2, 1, 1] }); });
  G.file = join(own, 'scenes', 's.mjs');
  await cook(G, { cacheDir: tempDir() });
  assert.ok(existsSync(join(disk, 'graphs', 'kept13.json')), 'the snapshot is where the link its person made leads');
});

// ------------------------------------------------------------------ the run's root: its own property, from the start
test("the run's root is read as its own: an own '__proto__' key or Object.prototype.box never lifts or widens it", () => {
  const box = tempDir(), away = tempDir();
  const r = child(`import { runBox, withRunContext } from ${JSON.stringify(CONTEXT)};
import { scriptFile } from ${JSON.stringify(OUTDIR)};
const out = {}, at = k => { try { scriptFile(${JSON.stringify(away)} + '/' + k + '.png'); out[k] = 'unchecked'; } catch (e) { out[k] = e.code ?? String(e); } out[k + 'Box'] = runBox(); };
const proto = v => Object.defineProperty({}, '__proto__', { enumerable: true, value: { get box() { return v; }, set box(_) {} } });
withRunContext(proto(''), () => at('lifted'));
withRunContext(proto('/'), () => at('widened'));
Object.prototype.box = '';
at('polluted'); withRunContext({ source: 'script' }, () => at('pollutedInner'));
Object.prototype.box = '/';
at('pollutedWide');
delete Object.prototype.box;
console.log(JSON.stringify(out));`, { DAEDALA_BOX: box });
  const out = lastJson(r);
  for (const k of ['lifted', 'widened', 'polluted', 'pollutedInner', 'pollutedWide']) {
    assert.equal(out[k], 'outside_root', `${k}: ${text(out)}`);
    assert.equal(out[`${k}Box`], box, `${k}: the root is still the one the process started with`);
  }
});

test("an MCP server's own process holds the root from the start, outside any call's context", () => {
  const box = tempDir(), inner = join(box, 'in'), away = tempDir();
  mkdirSync(inner);
  // the server's process: outside any call's context, still the root (lockBox); never one above it
  const r = child(`import { lockBox, runBox } from ${JSON.stringify(CONTEXT)};
import { scriptFile } from ${JSON.stringify(OUTDIR)};
const out = {};
lockBox(${JSON.stringify(inner)}); out.box = runBox();
try { scriptFile(${JSON.stringify(join(away, 'x.png'))}); out.write = 'unchecked'; } catch (e) { out.write = e.code; }
try { lockBox(${JSON.stringify(box)}); out.wider = 'taken'; } catch (e) { out.wider = e.code; }
console.log(JSON.stringify(out));`, { DAEDALA_BOX: box });
  assert.deepEqual(lastJson(r), { box: inner, write: 'outside_root', wider: 'outside_root' }, r.stderr.slice(-300));
});

test("a bake script started with Daedala's preload holds the root from the start: its code removing DAEDALA_BOX first changes nothing", () => {
  const box = tempDir(), away = tempDir();
  const script = join(tempDir(), 'bake.mjs');
  writeFileSync(script, `delete process.env.DAEDALA_BOX;\nconst { scriptFile } = await import(${JSON.stringify(OUTDIR)});\ntry { scriptFile(${JSON.stringify(join(away, 'y.png'))}); console.log('unchecked'); } catch (e) { console.log(e.code); }\n`);
  const b = spawnSync(process.execPath, [`--import=${new URL('../../src/host/loader-import.js', import.meta.url).href}`, script], { encoding: 'utf8', timeout: 60000, env: { ...process.env, DAEDALA_BOX: box } });
  assert.equal(b.stdout.trim(), 'outside_root', b.stderr.slice(-300));
});

// ------------------------------------------------------------------ the command line inside an MCP root
test('the command line in a process an MCP call started does only what the call may: no --allow-loose, no trusting, no look at untrusted plugins', () => {
  const box = tempDir(), marks = tempDir();
  const loose = join(box, 'loose', 'l.mjs');
  write(box, { 'loose/l.mjs': `import { writeFileSync } from 'node:fs';\nimport { graph } from ${JSON.stringify(INDEX)};\nwriteFileSync(${JSON.stringify(join(marks, 'loose'))}, 'ran');\nexport default graph('l', g => { g.box('b', {}); });\n` });
  const stranger = write(join(box, 'stranger'), { 'daedala.json': JSON.stringify({ name: 'stranger' }) });
  const d = write(join(box, 'd'), { 'package.json': JSON.stringify({ name: 'd', private: true, type: 'module', dependencies: { 'daedala-plugin-pend': '1.0.0' } }), 'node_modules/daedala-plugin-pend/package.json': JSON.stringify({ name: 'daedala-plugin-pend', version: '1.0.0', type: 'module', main: 'index.js' }), 'node_modules/daedala-plugin-pend/index.js': "export default { name: 'pend', version: '1.0.0' };\n" });
  const env = { ...process.env, DAEDALA_EXAMPLES: '0', DAEDALA_BOX: box };   // (the test's own throwaway home: trusted() records there)
  const cli = (args, cwd = box) => { const r = spawnSync(process.execPath, [BIN, ...args, '--json'], { encoding: 'utf8', timeout: 60000, cwd, env }); return { code: r.status, json: lastJson(r) }; };
  const l = cli(['cook', loose, '--allow-loose']);
  assert.equal(l.json.error?.code, 'not_allowed', text(l.json));
  assert.equal(existsSync(join(marks, 'loose')), false, 'the loose file never ran');
  for (const args of [['project', 'trust', stranger], ['project', 'add', stranger], ['init', join(box, 'new')], ['plugin', 'trust', 'x'], ['console']]) {
    const r = cli(args);
    assert.equal(r.json.error?.code, 'not_allowed', `${args.join(' ')}: ${text(r.json)}`);
  }
  assert.equal(existsSync(join(box, 'new')), false);
  const show = cli(['plugin', 'show', 'daedala-plugin-pend'], d);
  assert.equal(show.code, 0, text(show.json));
  assert.equal(show.json.plugin?.contributes, null, `not looked at: ${text(show.json)}`);
  assert.match(show.json.plugin?.inspection ?? '', /Not looked at/);
  assert.equal(projectTrust(stranger).trusted, false, 'the project was not trusted');
  // what the call may run, it runs: a trusted project's scene inside the root
  const own = trusted(write(join(box, 'own'), { 'daedala.json': JSON.stringify({ name: 'own', scenes: ['s.mjs'] }), 's.mjs': `import { graph } from ${JSON.stringify(INDEX)};\nexport default graph('s', g => { g.box('b', {}); });\n` }));
  const c = cli(['cook', join(own, 's.mjs')]);
  assert.equal(c.code, 0, text(c.json));
});

// ------------------------------------------------------------------ /view: the file checked and opened is the one sent
test('/view sends the page file it checked and opened: one swapped for a link after the check is never what is sent', async () => {
  const home = tempDir(), prevHome = process.env.DAEDALA_HOME;
  process.env.DAEDALA_HOME = home;
  const secret = write(tempDir(), { 'console.json': 'SECRET-TOKEN-TEXT' });
  const proj = trusted(write(tempDir(), { 'daedala.json': JSON.stringify({ name: 'pagey', page: { dist: 'web/dist', entry: 'index.html' } }), 'web/dist/index.html': '<h1>page</h1>', 'web/dist/data.txt': 'page-data-17bytes' }));   // (as long as the secret: a response that sent the secret reads whole)
  addProject(proj);
  const TOKEN = 'view-test-token';
  let port = 0;
  const server = http.createServer(viewHandler({ viewPort: () => port, consolePort: () => 0, names: () => ['localhost', '127.0.0.1'], allowed: () => [], devices: { refresh() {}, list: [] }, token: () => TOKEN, builds: null, tickets: null, client: () => ({}), consoleOriginFor: () => null }));
  await new Promise(res => server.listen(0, '127.0.0.1', res));
  port = server.address().port;
  const get = path => new Promise((res, rej) => http.get({ host: '127.0.0.1', port, path, headers: { host: `localhost:${port}`, authorization: `Bearer ${TOKEN}` } }, r => { let b = ''; r.on('data', c => { b += c; }); r.on('end', () => res({ status: r.statusCode, body: b })); }).on('error', rej));
  try {
    const data = join(proj, 'web', 'dist', 'data.txt');
    assert.equal((await get('/view/pagey/data.txt')).body, 'page-data-17bytes', 'served as before');
    // the file swapped for a link to a secret the moment it is opened (by whatever opens it)
    let armed = true;
    const swap = orig => (p, ...a) => { if (armed && String(p) === data) { armed = false; renameSync(data, `${data}-real`); symlinkSync(join(secret, 'console.json'), data); } return orig(p, ...a); };
    const r = await hooked('openSync', swap, () => hooked('createReadStream', swap, () => get('/view/pagey/data.txt')));
    assert.equal(armed, false, 'the swap happened');
    assert.ok(!r.body.includes('SECRET-TOKEN-TEXT'), `the secret was not sent: ${r.status} ${r.body.slice(0, 80)}`);
  } finally {
    await new Promise(res => server.close(res));
    if (prevHome === undefined) delete process.env.DAEDALA_HOME; else process.env.DAEDALA_HOME = prevHome;
  }
});

// ------------------------------------------------------------------ writeFileExclusive: its own file, and only that
test('writeFileExclusive real: a hard link made to the temporary file gets none of the data, and only its own temporary file is removed', async () => {
  const dir = tempDir(), away = tempDir(), file = fileIn(dir, 'x.bin', { real: true });
  // a second name made for the temporary file as soon as it is made
  await hooked('openSync', orig => (p, ...a) => { const fd = orig(p, ...a); if (String(p).startsWith(`${file}.`) && String(p).endsWith('.tmp')) linkSync(String(p), join(away, 'early')); return fd; }, async () => {
    let err = null;
    try { writer.writeFileExclusive(file, 'SECRET-DATA', { real: true }); } catch (e) { err = e; }
    assert.equal(err?.details?.why, 'moved', String(err?.message));
  });
  assert.equal(readFileSync(join(away, 'early'), 'utf8'), '', 'the other name holds nothing');
  // one made while the data goes in: the file is emptied, the write refused
  await hooked('writeFileSync', orig => (fd, data, ...a) => { const r = orig(fd, data, ...a); const t = readdirSync(dir).find(f => f.endsWith('.tmp')); if (t && typeof fd === 'number') linkSync(join(dir, t), join(away, 'late')); return r; }, async () => {
    let err = null;
    try { writer.writeFileExclusive(file, 'SECRET-DATA', { real: true }); } catch (e) { err = e; }
    assert.equal(err?.details?.why, 'moved', String(err?.message));
  });
  assert.equal(readFileSync(join(away, 'late'), 'utf8'), '', 'the data was taken back');
  assert.deepEqual(readdirSync(dir).filter(f => f.endsWith('.tmp')), [], 'no temporary file left');
  // the rename fails once the folder is swapped for a link: what stands at the temporary file's name there is not removed
  const d2 = join(tempDir(), 'out'), victim = tempDir();
  mkdirSync(d2);
  const f2 = fileIn(d2, 'y.bin', { real: true });
  await hooked('renameSync', orig => (a, b, ...r) => {
    if (String(a).startsWith(`${f2}.`)) { renameSync(d2, `${d2}-real`); symlinkSync(victim, d2); writeFileSync(join(victim, basename(String(a))), 'VICTIM'); mkdirSync(join(victim, 'y.bin')); }
    return orig(a, b, ...r);
  }, async () => { assert.throws(() => writer.writeFileExclusive(f2, 'DATA', { real: true })); });
  const left = readdirSync(victim).filter(f => f.endsWith('.tmp'));
  assert.equal(left.length, 1, 'the file at that name where the link leads is still there');
  assert.equal(readFileSync(join(victim, left[0]), 'utf8'), 'VICTIM');
});

// ------------------------------------------------------------------ the run log rotates its own plain files only
test('the run log rotates only its own plain files: a log.jsonl that is a link is never measured or rotated, a link among them stops it', async () => {
  const prev = process.env.DAEDALA_LOG_MAX;
  process.env.DAEDALA_LOG_MAX = '200';
  try {
    const proj = write(tempDir(), { 'daedala.json': JSON.stringify({ name: 'p' }), 'big.txt': 'B'.repeat(5000), '.daedala/log.3.jsonl': 'KEEP3\n' }), state = join(proj, '.daedala');
    symlinkSync(join(proj, 'big.txt'), join(state, LOG));
    logEvent(state, { type: 'test.event', n: 1 }); flushLog(state);
    assert.equal(readFileSync(join(state, 'log.3.jsonl'), 'utf8'), 'KEEP3\n', 'nothing rotated away');
    assert.ok(isLink(join(state, LOG)), 'the link stays where it is');
    assert.equal(readFileSync(join(proj, 'big.txt'), 'utf8').length, 5000, 'and nothing was added to the file it leads to');
    // a plain log, with a link at log.2.jsonl: nothing is moved onto or through it, and log.3.jsonl stays
    const p2 = write(tempDir(), { 'daedala.json': JSON.stringify({ name: 'p2' }), 'other.txt': 'OTHER', '.daedala/log.jsonl': `${'{"x":1}\n'.repeat(40)}`, '.daedala/log.1.jsonl': 'ONE\n', '.daedala/log.3.jsonl': 'KEEP3\n' }), s2 = join(p2, '.daedala');
    symlinkSync(join(p2, 'other.txt'), join(s2, 'log.2.jsonl'));
    logEvent(s2, { type: 'test.event', n: 2 }); flushLog(s2);
    assert.equal(readFileSync(join(s2, 'log.3.jsonl'), 'utf8'), 'KEEP3\n');
    assert.equal(readFileSync(join(p2, 'other.txt'), 'utf8'), 'OTHER');
    assert.equal(readFileSync(join(s2, 'log.1.jsonl'), 'utf8'), 'ONE\n');
    // a plain log rotates as before
    const p3 = write(tempDir(), { 'daedala.json': JSON.stringify({ name: 'p3' }), '.daedala/log.jsonl': `${'{"x":1}\n'.repeat(40)}` }), s3 = join(p3, '.daedala');
    logEvent(s3, { type: 'test.event', n: 3 }); flushLog(s3);
    assert.ok(existsSync(join(s3, 'log.1.jsonl')) && statSync(join(s3, LOG)).size < 200, 'rotated');
  } finally { if (prev === undefined) delete process.env.DAEDALA_LOG_MAX; else process.env.DAEDALA_LOG_MAX = prev; }
});

// ------------------------------------------------------------------ the engine hash reads the folder it resolved
test("cache --prune --stale's engine hash reads only the folder it resolved: one of its folders swapped for a link as it reads is refused", async () => {
  const src = write(tempDir(), { 'a/x.js': 'export const x = 1;\n', 'b.js': 'export {};\n' }), outside = write(tempDir(), { 'x.js': 'SECRET-SOURCE\n' });
  const plain = engineOf(src).hash;
  let armed = true;
  const r = await hooked('openSync', orig => (p, ...a) => { if (armed && String(p).endsWith(join('a', 'x.js'))) { armed = false; renameSync(join(src, 'a'), join(src, 'a-real')); symlinkSync(outside, join(src, 'a')); } return orig(p, ...a); }, async () => { try { return engineOf(src).hash; } catch (e) { return e; } });
  assert.equal(armed, false, 'the swap happened');
  assert.ok(r instanceof Error && r.details?.why === 'moved', `refused: ${r?.message ?? r}`);
  assert.notEqual(r, plain);
});

// ------------------------------------------------------------------ the checked helpers say what they hold to
test('fileIn real: a folder a check resolved is held to that, never resolved again', async () => {
  const dir = tempDir(), away = tempDir(), real = join(dir, 'out');
  mkdirSync(real);
  assert.equal(fileIn(real, 'a.txt', { real: true }), join(real, 'a.txt'));
  renameSync(real, `${real}-real`); symlinkSync(away, real);
  await rejectsWith('bad_file', () => fileIn(real, 'a.txt', { real: true }));
  // named for the first time (real: false), it is resolved, as before
  assert.equal(fileIn(real, 'a.txt', { real: false }), join(away, 'a.txt'));
});
