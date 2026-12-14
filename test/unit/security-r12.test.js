// Security round 12: what the fourth review of this pull request found was not yet complete. Each test here failed before
// its fix.
//
//   - the MCP root a run keeps is the one it was given, resolved once: not a relative path read again from another working
//     folder, not a link that leads elsewhere later, not a getter or a toString that answers differently the next time;
//   - no writer follows a link at the file's own name: the project's cache index, outputs record, graph snapshots and run
//     log, export's file and the files a program writes through MCP are written at their own names in their real
//     folders (the rename replaces a link there; the log refuses one), and a scan of src/ keeps it so.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { graph, cook, getGpu, writeImage } from '../../src/index.js';
import { call } from '../../src/cli/mcp.js';
import { runBox, withRunContext } from '../../src/project/context.js';
import { scriptFile } from '../../src/project/outdir.js';
import { flushLogs } from '../../src/project/log.js';
import { rejectsWith, tempDir, trusted } from './helpers.js';

const write = (dir, files) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); } return dir; };
const isLink = f => lstatSync(f).isSymbolicLink();

// ------------------------------------------------------------------ the root a run keeps
test('the root a run keeps is the one it was given, resolved once: a relative one, a link retargeted, a getter, a toString', async () => {
  const box = tempDir(), inner = join(box, 'in'), away = tempDir(), prev = process.cwd();
  mkdirSync(inner);
  // a relative root, then another working folder: still the folder it named
  process.chdir(box);
  try {
    await withRunContext({ source: 'mcp', box: '.' }, async () => {
      process.chdir('/');
      assert.equal(runBox(), box);
      await rejectsWith('outside_root', () => scriptFile(join(away, 'a.png')));
    });
  } finally { process.chdir(prev); }
  // a root given as a link, the link then pointed at /: still where it led
  const links = tempDir(), link = join(links, 'box');
  symlinkSync(box, link);
  await withRunContext({ source: 'mcp', box: link }, async () => {
    rmSync(link); symlinkSync('/', link);
    await rejectsWith('outside_root', () => scriptFile(join(away, 'b.png')));
  });
  // inside a root, a getter or a toString that answers inside it once and / the next time
  await withRunContext({ source: 'mcp', box }, async () => {
    let n = 0;
    const getter = { get box() { return n++ === 0 ? '/' : inner; } };
    let got; try { got = withRunContext(getter, () => runBox()); } catch (e) { got = e.code; }
    assert.notEqual(got, '/', 'the getter\'s other answer was not kept');
    let k = 0;
    const named = { toString() { return k++ === 0 ? inner : '/'; } };
    const r = withRunContext({ box: named }, () => { try { scriptFile(join(away, 'c.png')); return 'written'; } catch (e) { return e.code; } });
    assert.equal(r, 'outside_root');
  });
});

// ------------------------------------------------------------------ no writer follows a link at the file's own name
test('a cook writes the cache index, the outputs record, graph snapshots and the run log at their own names, never through a link there', async () => {
  const proj = write(tempDir(), { 'daedala.json': JSON.stringify({ name: 'p' }), '.git/config': 'CONFIG', 'notes.txt': 'NOTES', 'keep/old.json': 'OLD', 'log.txt': 'LOG' });
  mkdirSync(join(proj, '.daedala', 'graphs'), { recursive: true });
  symlinkSync(join(proj, '.git', 'config'), join(proj, '.daedala', 'index.json'));
  symlinkSync(join(proj, 'notes.txt'), join(proj, '.daedala', 'outputs.json'));
  symlinkSync(join(proj, 'log.txt'), join(proj, '.daedala', 'log.jsonl'));
  symlinkSync(join(proj, 'keep'), join(proj, '.daedala', 'graphs', 'g12'));
  const G = graph('g12', g => { g.export('e', g.box('b', { size: [1, 1, 1] }), { file: '../out/a.glb' }); });
  G.file = join(proj, 'scenes', 's.mjs');
  await cook(G);
  flushLogs();
  assert.equal(readFileSync(join(proj, '.git', 'config'), 'utf8'), 'CONFIG', 'the cache index never wrote through its link');
  assert.equal(readFileSync(join(proj, 'notes.txt'), 'utf8'), 'NOTES', 'the outputs record never wrote through its link');
  assert.equal(readFileSync(join(proj, 'log.txt'), 'utf8'), 'LOG', 'the run log never added to the file its link led to');
  assert.deepEqual(readdirSync(join(proj, 'keep')), ['old.json'], 'nothing written in, or pruned from, the folder a graph\'s link led to');
  assert.equal(readFileSync(join(proj, 'keep', 'old.json'), 'utf8'), 'OLD');
  assert.ok(!isLink(join(proj, '.daedala', 'index.json')) && !isLink(join(proj, '.daedala', 'outputs.json')), 'the links were replaced by the files');
});

test('export and a program\'s writer through MCP write at their own names: a link there (inside) is replaced, never written through', async () => {
  const proj = write(tempDir(), { 'daedala.json': JSON.stringify({ name: 'p' }), 'keep.txt': 'KEEP', 'pic.txt': 'PIC' });
  mkdirSync(join(proj, 'out'));
  symlinkSync(join(proj, 'keep.txt'), join(proj, 'out', 'a.glb'));
  const G = graph('x12', g => { g.export('e', g.box('b', { size: [1, 2, 1] }), { file: '../out/a.glb' }); });
  G.file = join(proj, 'scenes', 's.mjs');
  await cook(G, { cacheDir: tempDir() });
  assert.equal(readFileSync(join(proj, 'keep.txt'), 'utf8'), 'KEEP', 'the file the link led to is untouched');
  assert.ok(!isLink(join(proj, 'out', 'a.glb')) && readFileSync(join(proj, 'out', 'a.glb')).readUInt32LE(0) === 0x46546c67, 'the link replaced by the .glb');
  // writeImage inside an MCP call, at a name that is a link to another file in the root
  const { values } = await cook(graph('img12', g => { g.heightfield('hf', { size: [2, 2], dx: 1, layers: { height: 'x' } }); }), { cacheDir: tempDir() });
  symlinkSync(join(proj, 'pic.txt'), join(proj, 'v.png'));
  await withRunContext({ source: 'mcp', box: proj }, () => writeImage(values.get('hf'), { r: 'height' }, join(proj, 'v.png')));
  assert.equal(readFileSync(join(proj, 'pic.txt'), 'utf8'), 'PIC');
  assert.ok(!isLink(join(proj, 'v.png')));
});

test('every file Daedala writes for a project is named in its real folder at its own name (fileIn): a scan of src/', () => {
  const SRC = fileURLToPath(new URL('../../src', import.meta.url)), files = [];
  const walk = d => { for (const e of readdirSync(d, { withFileTypes: true })) { const f = join(d, e.name); if (e.isDirectory()) walk(f); else if (e.name.endsWith('.js')) files.push(f); } };
  walk(SRC);
  // (the path scriptFile returned: fileIn's inside an MCP call; outside one, the program's own path, used as it gave it)
  const ALLOWED = { 'host/image.js': 'scriptFile', 'host/vat.js': 'scriptFile', 'host/impostor.js': 'scriptFile' };
  const bad = [];
  for (const f of files) {
    const rel = relative(SRC, f);
    if (rel === 'cache/writer.js' || rel === 'project/confine.js') continue;   // (the helpers themselves)
    const t = readFileSync(f, 'utf8').split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
    for (const m of t.matchAll(/\b(writeFileExclusive|appendPlainFile)\(\s*/g)) {
      const arg = t.slice(m.index + m[0].length, m.index + m[0].length + 40);
      // (fileIn's own call, or a name this file sets from one: `file = fileIn(...)`)
      const id = /^([A-Za-z_$][\w$]*)\s*[,)]/.exec(arg)?.[1], fromFileIn = id && new RegExp(`\\b${id}\\s*=\\s*fileIn\\(`).test(t);
      if (!arg.startsWith('fileIn(') && !fromFileIn && !ALLOWED[rel]) bad.push(`${rel}: ${m[1]}(${arg}`);
    }
  }
  assert.deepEqual(bad, [], 'name the file with fileIn(realFolder, name), so a link at its name is replaced or refused, never followed');
  assert.equal(existsSync(join(SRC, 'project', 'confine.js')), true);
  // and every fileIn says whether its folder is one a check already resolved (real: true: held to that, never resolved
  // again, so a folder swapped for a link since the check is refused rather than followed), or a folder named here for the
  // first time (real: false), only where listed (round 13)
  const FIRST = { 'plugins/lock.js': 'a project\'s lockfile and daedala.json, in the project\'s folder as its caller named it', 'project/manifest.js': 'a project\'s daedala.json, in the folder as named' };
  const unsaid = [];
  for (const f of files) {
    const rel = relative(SRC, f);
    if (rel === 'project/confine.js') continue;
    const t = readFileSync(f, 'utf8').split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
    for (const m of t.matchAll(/\bfileIn\(/g)) {
      let depth = 0, i = m.index + m[0].length - 1;
      for (; i < t.length; i++) { if (t[i] === '(') depth++; else if (t[i] === ')' && --depth === 0) break; }
      const said = /\breal:\s*(true|false)\b/.exec(t.slice(m.index, i))?.[1];
      if (said !== 'true' && !(said === 'false' && FIRST[rel])) unsaid.push(`${rel}: ${t.slice(m.index, m.index + 70)}`);
    }
  }
  assert.deepEqual(unsaid, [], 'pass fileIn real: true (its folder is the path a check returned), or list the file in FIRST with why the folder is named there for the first time');
});

let gpuless = false;
try { await getGpu(); } catch (e) { gpuless = `no GPU: ${e.message}`; }
test('render through MCP writes its picture at the name --out gives: a link there is replaced, never written through', { skip: gpuless }, async () => {
  const proj = trusted(write(tempDir(), { 'daedala.json': JSON.stringify({ name: 'p', scenes: ['scenes/*.mjs'] }), 'keep.txt': 'KEEP', 'scenes/s.mjs': `import { graph } from ${JSON.stringify(fileURLToPath(new URL('../../src/index.js', import.meta.url)))};\nexport default graph('s', g => { g.box('b', { size: [1, 1, 1] }); });\n` }));
  symlinkSync(join(proj, 'keep.txt'), join(proj, 'pic.png'));
  const r = await call('daedala_run', { action: 'render', scene: 'scenes/s.mjs', node: 'b', size: '64x48', args: ['--out', 'pic.png'] }, { source: 'mcp' }, { root: proj, cwd: proj });
  assert.equal(r.result.ok, true, JSON.stringify(r.result).slice(0, 300));
  assert.equal(readFileSync(join(proj, 'keep.txt'), 'utf8'), 'KEEP', 'the file the link led to is untouched');
  assert.ok(!isLink(join(proj, 'pic.png')) && readFileSync(join(proj, 'pic.png')).readUInt32BE(0) === 0x89504e47, 'the link replaced by the picture');
});
