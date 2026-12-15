// Security round 14: the writers of the files a person asks for and of Daedala's home, and the scans that hold src/ to
// them. Each test here failed before its fix (those that show a legitimate use still works say so).
//
//   - writeFilesIn (demo, init, plugin new) follows no link below the working folder into the folder it makes or fills (a
//     parent that is a link, or a link named with a trailing slash), takes every key's folders as plain names (no \ or
//     NUL), and makes each folder only in a folder still the one checked; plugin new keeps a project's plugins/ inside it;
//   - writeFileExclusive holds its temporary file to the folder checked up to the rename and, on POSIX, makes sure after
//     the rename that the file it wrote has one name, at its own name in that folder: else the data is taken back; it
//     removes its temporary file only while its folder is still the one checked;
//   - a graph's versions folder is made only in the graphs folder as checked;
//   - Daedala's home files are written by an exclusive temporary file at a name no one can guess, never through a link;
//   - the scans of src/ see node:fs reached through getBuiltinModule, a template import, destructuring, brackets and an
//     inline require, every kind of write (folders, modes, links, descriptors), .mjs files, and a fileIn only where it
//     names the file written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { graph, cook } from '../../src/index.js';
import { capture } from '../../src/cli/main.js';
import { fileIn } from '../../src/project/confine.js';
import * as writer from '../../src/cache/writer.js';
import { addProject, registryFile } from '../../src/project/registry.js';
import { projectTrustFile, trustProject } from '../../src/project/trust.js';
import { seedExamples, seedFile } from '../../src/project/examples.js';
import { configFile, createPairingCode, devicesFile, loadConfig, pairingFile, Devices } from '../../src/console/auth.js';
import { trustFile, trustPlugin } from '../../src/plugins/lock.js';
import { runFile } from '../../src/console/urls.js';
import { startConsole } from '../../src/console/server.js';
import * as sites from './fs-sites.js';
import { tempDir, trusted } from './helpers.js';

const write = (dir, files) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); } return dir; };
const isLink = f => { try { return lstatSync(f).isSymbolicLink(); } catch { return false; } };
const text = r => JSON.stringify(r);
async function inDir(dir, fn) { const prev = process.cwd(); process.chdir(dir); try { return await fn(); } finally { process.chdir(prev); } }
// Run fn while fs[name] is wrapped by hook(original) (Daedala's modules import node:fs by name: syncBuiltinESMExports carries
// the wrapper to them), then put the original back.
const fs = createRequire(import.meta.url)('node:fs');
async function hooked(name, hook, fn) {
  const orig = fs[name];
  fs[name] = hook(orig); syncBuiltinESMExports();
  try { return await fn(); } finally { fs[name] = orig; syncBuiltinESMExports(); }
}
const throwsCode = (fn, code, msg) => assert.throws(fn, e => { assert.equal(e.code, code, `${msg ?? ''}: ${e.message}`); return true; }, msg);

// ------------------------------------------------------------------ writeFilesIn: no link below the working folder
test('writeFilesIn follows no link below the working folder: a parent that is a link, or a link named with a trailing slash, is refused', async () => {
  const repo = tempDir(), victim = tempDir();
  symlinkSync(victim, join(repo, 'out'));
  symlinkSync(victim, join(repo, 'link'));
  await inDir(repo, async () => {
    throwsCode(() => writer.writeFilesIn(join(repo, 'out', 'daedala-demo'), { 'index.html': 'DEMO' }, { what: 'The demo folder' }), 'bad_out', 'a parent that is a link');
    throwsCode(() => writer.writeFilesIn('out/daedala-demo', { 'index.html': 'DEMO' }, { what: 'The demo folder' }), 'bad_out', 'the same, named relative');
    throwsCode(() => writer.writeFilesIn(`${join(repo, 'link')}/`, { 'index.html': 'DEMO' }, { what: 'The demo folder' }), 'bad_out', 'a trailing slash');
    // daedala demo itself: refused before anything cooks
    for (const at of ['out/daedala-demo', 'link/', 'out/x/y']) {
      const r = await capture(['demo', at], { source: 'cli' });
      assert.equal(r.result.error?.code, 'bad_out', `${at}: ${text(r.result)}`);
    }
  });
  assert.deepEqual(readdirSync(victim), [], 'nothing made or written where the links lead');
  // as before: a new folder in the working folder, folders in it, and a folder elsewhere named by its own path
  await inDir(repo, () => writer.writeFilesIn('fresh/demo', { 'index.html': 'DEMO', 'a/b/c.txt': 'C' }, { what: 'The demo folder' }));
  assert.equal(readFileSync(join(repo, 'fresh', 'demo', 'a', 'b', 'c.txt'), 'utf8'), 'C');
  const elsewhere = tempDir();
  await inDir(repo, () => writer.writeFilesIn(join(elsewhere, 'demo'), { 'index.html': 'DEMO' }, { what: 'The demo folder' }));
  assert.equal(readFileSync(join(elsewhere, 'demo', 'index.html'), 'utf8'), 'DEMO');
  // a folder the person named that is a link (init, plugin new --dir: followLink) is still followed to where it leads
  const mine = tempDir();
  symlinkSync(mine, join(repo, 'mine'));
  await inDir(repo, () => writer.writeFilesIn('mine', { 'a.txt': 'A' }, { what: 'The new project', followLink: true }));
  assert.equal(readFileSync(join(mine, 'a.txt'), 'utf8'), 'A');
});

test("writeFilesIn takes each key's folders as plain names: a backslash or a NUL in one is refused before anything is made", () => {
  const dir = tempDir();
  for (const k of ['a\\..\\..\\x/f.txt', 'a/b\\c/f.txt', 'a\0b/f.txt', 'ok.txt\0']) {
    throwsCode(() => writer.writeFilesIn(dir, { 'first.txt': 'F', [k]: 'X' }, { what: 'The new plugin' }), 'bad_out', JSON.stringify(k));
  }
  assert.deepEqual(readdirSync(dir), [], 'nothing made');
});

test('writeFilesIn makes each folder only in a folder still the one checked: the folder swapped for a link as it writes gets nothing made where the link leads', async () => {
  const top = join(tempDir(), 'demo'), victim = tempDir();
  mkdirSync(top);
  // (once the first file is written and closed: the folder swapped before the next one's folder is made)
  let armed = true;
  await hooked('closeSync', orig => (...a) => {
    const res = orig(...a);
    if (armed && existsSync(join(top, 'a.txt'))) { armed = false; fs.renameSync(top, `${top}-real`); symlinkSync(victim, top); }
    return res;
  }, async () => {
    assert.throws(() => writer.writeFilesIn(top, { 'a.txt': 'A', 'scenes/b.txt': 'B' }, { what: 'The demo folder' }), e => e.details?.why === 'moved', 'refused');
  });
  assert.equal(armed, false, 'the swap happened');
  assert.deepEqual(readdirSync(victim), [], 'no folder made where the link leads');
});

// ------------------------------------------------------------------ plugin new: plugins/ stays in the project
test("plugin new keeps a project's plugins/ inside the project: plugins/ or plugins/<name> a link out of it is refused", async () => {
  const proj = trusted(write(tempDir(), { 'package.json': JSON.stringify({ name: 'proj', private: true, type: 'module' }) })), away = tempDir(), away2 = tempDir();
  symlinkSync(away, join(proj, 'plugins'));
  const r = await inDir(proj, () => capture(['plugin', 'new', 'steps']));
  assert.equal(r.result.error?.code, 'outside_project', text(r.result));
  assert.deepEqual(readdirSync(away), [], 'nothing written where plugins/ leads');
  rmSync(join(proj, 'plugins')); mkdirSync(join(proj, 'plugins'));
  symlinkSync(away2, join(proj, 'plugins', 'steps'));
  const r2 = await inDir(proj, () => capture(['plugin', 'new', 'steps']));
  assert.equal(r2.result.error?.code, 'outside_project', text(r2.result));
  assert.deepEqual(readdirSync(away2), [], 'nothing written where plugins/steps leads');
  // as before: a plain plugins/ folder, the plugin in the project
  rmSync(join(proj, 'plugins', 'steps'));
  const ok = await inDir(proj, () => capture(['plugin', 'new', 'steps', '--yes']));   // (it trusts the project again with it: --yes, round 15)
  assert.equal(ok.result.ok, true, text(ok.result));
  assert.equal(ok.result.inProject, true);
  assert.ok(existsSync(join(proj, 'plugins', 'steps', 'index.js')));
  // --dir that leads out of plugins/ through a link is the person's own folder, not the project's plugin
  const ext = tempDir();
  symlinkSync(ext, join(proj, 'plugins', 'ext'));
  const own = await inDir(proj, () => capture(['plugin', 'new', 'ext', '--dir', 'plugins/ext', '--yes']));
  assert.equal(own.result.ok, true, text(own.result));
  assert.equal(own.result.inProject, false, 'not called a plugin of the project');
  assert.ok(existsSync(join(ext, 'index.js')));
});

// ------------------------------------------------------------------ writeFileExclusive: up to and past the rename
test('writeFileExclusive real: a hard link made to the temporary file just before the rename gets none of the data', async () => {
  const dir = tempDir(), away = tempDir(), file = fileIn(dir, 'x.bin', { real: true });
  await hooked('renameSync', orig => (a, b, ...r) => { if (String(a).startsWith(`${file}.`) && !existsSync(join(away, 'late'))) linkSync(String(a), join(away, 'late')); return orig(a, b, ...r); }, async () => {
    let err = null;
    try { writer.writeFileExclusive(file, 'SECRET-DATA', { real: true }); } catch (e) { err = e; }
    if (process.platform !== 'win32') assert.equal(err?.details?.why, 'moved', String(err?.message));
  });
  if (process.platform !== 'win32') assert.equal(readFileSync(join(away, 'late'), 'utf8'), '', 'the other name holds nothing');
  assert.deepEqual(readdirSync(dir).filter(f => f.endsWith('.tmp')), [], 'no temporary file left');
});

test('writeFileExclusive real: the folder swapped for a link (the temporary file moved along) just before the rename gets none of the data', { skip: process.platform === 'win32' && 'the check after the rename needs the descriptor kept open (POSIX)' }, async () => {
  const d = join(tempDir(), 'out'), victim = write(tempDir(), { 'y.bin': 'VICTIM' });
  mkdirSync(d);
  const file = fileIn(d, 'y.bin', { real: true });
  let armed = true;
  await hooked('renameSync', orig => (a, b, ...r) => {
    if (armed && String(a).startsWith(`${file}.`)) { armed = false; orig(d, `${d}-real`); symlinkSync(victim, d); orig(join(`${d}-real`, basename(String(a))), join(victim, basename(String(a)))); }
    return orig(a, b, ...r);
  }, async () => {
    let err = null;
    try { writer.writeFileExclusive(file, 'SECRET-DATA', { real: true }); } catch (e) { err = e; }
    assert.equal(err?.details?.why, 'moved', String(err?.message));
  });
  assert.equal(armed, false, 'the swap happened');
  assert.ok(!readFileSync(join(victim, 'y.bin'), 'utf8').includes('SECRET-DATA'), 'none of the data where the link leads');
  // swapped before the last look: refused before the rename, the file where the link leads untouched
  const d2 = join(tempDir(), 'out'), v2 = write(tempDir(), { 'z.bin': 'VICTIM' });
  mkdirSync(d2);
  const f2 = fileIn(d2, 'z.bin', { real: true });
  let wrote = false;
  await hooked('writeFileSync', orig => (fd, data, ...r) => {
    const res = orig(fd, data, ...r);
    if (!wrote && typeof fd === 'number') { wrote = true; const t = readdirSync(d2).find(f => f.endsWith('.tmp')); fs.renameSync(d2, `${d2}-real`); symlinkSync(v2, d2); fs.renameSync(join(`${d2}-real`, t), join(v2, t)); }
    return res;
  }, async () => {
    let err = null;
    try { writer.writeFileExclusive(f2, 'SECRET-DATA', { real: true }); } catch (e) { err = e; }
    assert.equal(err?.details?.why, 'moved', String(err?.message));
  });
  assert.equal(readFileSync(join(v2, 'z.bin'), 'utf8'), 'VICTIM');
  for (const t of readdirSync(v2).filter(f => f.endsWith('.tmp'))) assert.equal(readFileSync(join(v2, t), 'utf8'), '', 'the data taken back from the temporary file moved there');
});

test('writeFileExclusive real: a failed rename removes the temporary file only while its folder is still the one checked, never through a link', { skip: process.platform === 'win32' && 'POSIX' }, async () => {
  const d = join(tempDir(), 'out'), victim = tempDir();
  mkdirSync(d);
  const file = fileIn(d, 'y.bin', { real: true });
  let moved = null;
  await hooked('renameSync', orig => (a, b, ...r) => {
    if (!moved && String(a).startsWith(`${file}.`)) {
      moved = join(victim, basename(String(a)));
      orig(d, `${d}-real`); symlinkSync(victim, d); orig(join(`${d}-real`, basename(String(a))), moved); mkdirSync(join(victim, 'y.bin'));
    }
    return orig(a, b, ...r);
  }, async () => { assert.throws(() => writer.writeFileExclusive(file, 'SECRET-DATA', { real: true })); });
  assert.ok(moved && existsSync(moved), 'nothing removed through the link');
  assert.equal(readFileSync(moved, 'utf8'), '', 'and the data taken back');
});

// ------------------------------------------------------------------ graph snapshots: the versions folder
test("a graph's versions folder is made only in the graphs folder as checked: swapped for a link as the last snapshot is read, nothing is made where it leads", async () => {
  const proj = write(tempDir(), { 'daedala.json': JSON.stringify({ name: 'p' }) }), victim = tempDir();
  const G = n => { const g = graph('snap14', gr => { gr.box('b', { size: [1, 1, n] }); }); g.file = join(proj, 'scenes', 's.mjs'); return g; };
  await cook(G(1), { cacheDir: tempDir() });
  const gdir = join(proj, '.daedala', 'graphs');
  assert.ok(existsSync(join(gdir, 'snap14.json')));
  rmSync(join(gdir, 'snap14'), { recursive: true, force: true });
  let armed = true;
  await hooked('openSync', orig => (p, ...a) => { if (armed && String(p) === join(gdir, 'snap14.json')) { armed = false; fs.renameSync(gdir, `${gdir}-real`); symlinkSync(victim, gdir); } return orig(p, ...a); }, () => cook(G(2), { cacheDir: tempDir() }));
  assert.equal(armed, false, 'the swap happened');
  assert.deepEqual(readdirSync(victim), [], 'no versions folder made where the link leads');
});

// ------------------------------------------------------------------ Daedala's home
test("Daedala's home files are written by an exclusive temporary file: a link at the old fixed temporary name is never written through", async () => {
  const home = tempDir(), prev = process.env.DAEDALA_HOME, prevEx = process.env.DAEDALA_EXAMPLES;
  process.env.DAEDALA_HOME = home;
  try {
    const victim = write(tempDir(), { 'v.txt': 'VICTIM' }), v = join(victim, 'v.txt');
    const plant = f => { mkdirSync(dirname(f), { recursive: true }); rmSync(`${f}.${process.pid}.tmp`, { force: true }); symlinkSync(v, `${f}.${process.pid}.tmp`); };
    const proj = write(tempDir(), { 'daedala.json': JSON.stringify({ name: 'p' }) });
    const steps = [
      [projectTrustFile(), () => trustProject(proj, { via: 'test' })],
      [registryFile(), () => addProject(proj)],
      [configFile(), () => loadConfig()],
      [devicesFile(), () => new Devices().create({ name: 'test', ip: '127.0.0.1', via: 'pair' })],
      [pairingFile(), () => createPairingCode()],
      [configFile(), () => capture(['console', 'allow', 'box.example'], { source: 'cli' })],
      [trustFile(), () => trustPlugin({ integrity: 'sha256-x', name: 'x', version: '1.0.0', source: 'path:x', files: {} })],
      [seedFile(), () => seedExamples(() => ({ added: true }), { root: fileURLToPath(new URL('../../examples', import.meta.url)), env: { DAEDALA_EXAMPLES: '1' } })],
    ];
    for (const [file, step] of steps) {
      plant(file);
      await step();
      assert.equal(readFileSync(v, 'utf8'), 'VICTIM', `${basename(file)}: nothing written through the link`);
      assert.ok(existsSync(file) && !isLink(file), `${basename(file)}: written, a plain file`);
      if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600, `${basename(file)}: private`);
    }
    // the console's runtime file: never written through a link at its own name
    symlinkSync(v, runFile());
    const c = await startConsole({ port: 0, viewPort: null });
    try {
      assert.equal(readFileSync(v, 'utf8'), 'VICTIM', 'console-run.json: nothing written through the link');
      assert.ok(!isLink(runFile()) && JSON.parse(readFileSync(runFile(), 'utf8')).pid === process.pid, 'the link replaced by the runtime file');
      if (process.platform !== 'win32') assert.equal(statSync(runFile()).mode & 0o777, 0o600);
    } finally { await c.close(); }
    if (process.platform !== 'win32') assert.equal(statSync(home).mode & 0o777, 0o700, 'the home 0700');
  } finally {
    if (prev === undefined) delete process.env.DAEDALA_HOME; else process.env.DAEDALA_HOME = prev;
    if (prevEx === undefined) delete process.env.DAEDALA_EXAMPLES; else process.env.DAEDALA_EXAMPLES = prevEx;
  }
});

// ------------------------------------------------------------------ the scans
test('the scan counts every kind of write: folders, modes, links, descriptors', () => {
  for (const k of ['mkdirSync', 'mkdir', 'mkdtempSync', 'mkdtemp', 'link', 'linkSync', 'chmodSync', 'chmod', 'fchmodSync', 'fchmod', 'writeSync', 'write', 'ftruncateSync', 'ftruncate']) assert.ok(sites.KINDS.write.includes(k), k);
});

test('the scan sees node:fs reached through getBuiltinModule, a template import, destructuring, brackets and an inline require', () => {
  const src = [
    "const fs = process.getBuiltinModule('node:fs');",
    'fs.writeFileSync(a, b); fs.mkdirSync?.(c);',
    'const m = await import(`node:fs`);',
    'const { writeFileSync: w, rmSync } = m, { spawn } = process.getBuiltinModule(`child_process`);',
    "w(a, b); rmSync(c); spawn('x');",
    "fs['unlinkSync'](d); fs[k](e); fs[`linkSync`](f, g);",
    "createRequire(import.meta.url)('node:fs').chmodSync(h, 0o600);",
    'await import(`node:${x}`); await import(`./fixed.js`);',
    "import * as nfs from 'node:fs';",
    'const { promises: P } = nfs, { ftruncateSync } = nfs; const g2 = nfs;',
    'await P.rm(i); ftruncateSync(j, 0); g2.renameSync(k, l); const rq = createRequire(import.meta.url), cp = rq(`child_process`); cp.execSync(m);',
    "export { writeFileSync } from 'node:fs';",
  ].join('\n');
  const got = sites.sitesIn('x.js', src).map(s => `${s.line}:${s.api}`).sort();
  assert.deepEqual(got, [
    '1:import(fs)', '2:writeFileSync', '2:mkdirSync', '3:import(fs)', '4:import(fs)', '5:writeFileSync', '5:rmSync', '5:spawn',
    '6:unlinkSync', '6:fs[]', '6:linkSync', '7:require()', '7:chmodSync', '8:import()',
    '11:rm', '11:ftruncateSync', '11:renameSync', '11:require()', '11:execSync', '12:import(fs)',
  ].sort());
});

test('the scan for writes names every file with fileIn where it is written: .mjs too, comments skipped, fileIn in the same function', () => {
  const root = tempDir();
  write(root, { 'src/a.mjs': "writeFileExclusive(file, 'x', { real: true });\n", 'src/b.js': '' });
  assert.ok(sites.sourceFiles(root).some(f => f.endsWith('a.mjs')), '.mjs files are read');
  const bad = src => sites.fileInWrites('x.js', src);
  // a fileIn only in a comment
  assert.equal(bad("const file = elsewhere(); /* file = fileIn(d, 'n', { real: true }) */\nwriteFileExclusive(file, 'd', { real: true });").length, 1);
  // a fileIn in another function
  assert.equal(bad("function a(d) { const file = fileIn(d, 'n', { real: true }); return file; }\nfunction b(file) { writeFileExclusive(file, 'd', { real: true }); }").length, 1);
  // the name set from fileIn and then from something else
  assert.equal(bad("function a(d, other) { let file = fileIn(d, 'n', { real: true }); file = other; writeFileExclusive(file, 'd', { real: true }); }").length, 1);
  // a call in a comment is no call
  assert.equal(bad("/* writeFileExclusive(file, 'd') */ const x = 1;").length, 0);
  // fileIn inline, or the name set from it in the same function (in a block of it), as the code does
  assert.equal(bad("const w = (d, n, t) => writeFileExclusive(fileIn(d, n, { real: true }), t, { real: true });").length, 0);
  assert.equal(bad("function f(d) { let file; try { file = fileIn(d, 'n', { real: true }); } catch { return; }\n if (d) { appendPlainFile(file, 't', { real: true }); } }").length, 0);
});
