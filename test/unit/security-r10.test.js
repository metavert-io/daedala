// Security round 10: what the second review of round 9 found at the MCP root's edges and in the project's state files.
// Each test here failed before its fix (but those that show a legitimate use works as before).
//
//   - a process an MCP call started (a bake script) declares no front end but carries the root: it is held to everything
//     a call is (the root, the project's trust, no loose files) when it loads a scene, and to the root it started with,
//     whatever its code does to DAEDALA_BOX afterwards;
//   - a cache folder a script names itself stays inside the MCP root;
//   - every reader and writer of a project's state (the params file, outputs.json, graph snapshots, the cache index, the
//     run log, the lockfile, daedala.json) opens or writes the path its check returned and makes sure once it is open that
//     no link came onto it, through the same helpers as the rest; a test holds src/ to that.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { graph, cook } from '../../src/index.js';
import { withRunContext } from '../../src/project/context.js';
import { paramsFileIn, readParamsFile, writeParams } from '../../src/project/params.js';
import { LOG, flushLog, logEvent } from '../../src/project/log.js';
import { rejectsWith, tempDir, trusted } from './helpers.js';
import { KINDS, codeOf, scan, sourceFiles } from './fs-sites.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
const OUTDIR = fileURLToPath(new URL('../../src/project/outdir.js', import.meta.url));
const write = (dir, files) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); } return dir; };
// a project with one scene that leaves a mark when it is imported (so whether it ran is plain to see)
const marked = (dir, mark) => write(dir, {
  'daedala.json': JSON.stringify({ name: 'm', scenes: ['scenes/*.mjs'] }),
  'scenes/s.mjs': `import { writeFileSync } from 'node:fs';\nimport { graph } from ${JSON.stringify(INDEX)};\nwriteFileSync(${JSON.stringify(mark)}, 'ran');\nexport default graph('s', g => { g.box('b', {}); });\n`,
});

// ------------------------------------------------------------------ a process an MCP call started
test('a process an MCP call started is held to the call\'s rules: no scene outside the root, none of an untrusted project, the root it started with', () => {
  const box = tempDir(), away = tempDir(), marks = tempDir();
  const outside = marked(join(away, 'p'), join(marks, 'outside'));
  const untrusted = marked(join(box, 'u'), join(marks, 'untrusted'));
  const own = trusted(marked(join(box, 't'), join(marks, 'own')));
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import { loadGraph } from ${JSON.stringify(INDEX)};
import { scriptFile } from ${JSON.stringify(OUTDIR)};
const out = {}, at = async (k, f) => { try { await f(); out[k] = 'ran'; } catch (e) { out[k] = e.code ?? String(e); } };
await at('outside', () => loadGraph(${JSON.stringify(join(outside, 'scenes', 's.mjs'))}));
await at('untrusted', () => loadGraph(${JSON.stringify(join(untrusted, 'scenes', 's.mjs'))}));
await at('own', () => loadGraph(${JSON.stringify(join(own, 'scenes', 's.mjs'))}));
delete process.env.DAEDALA_BOX;
await at('lifted', () => scriptFile(${JSON.stringify(join(away, 'x.png'))}));
process.env.DAEDALA_BOX = '/';
await at('widened', () => scriptFile(${JSON.stringify(join(away, 'y.png'))}));
console.log(JSON.stringify(out));`], { encoding: 'utf8', timeout: 60000, env: { ...process.env, DAEDALA_BOX: box } });
  const out = JSON.parse(r.stdout.trim().split('\n').pop() || '{}');
  assert.equal(out.outside, 'outside_root', r.stdout + r.stderr);
  assert.equal(existsSync(join(marks, 'outside')), false, 'the scene outside the root never ran');
  assert.equal(out.untrusted, 'project_untrusted');
  assert.equal(existsSync(join(marks, 'untrusted')), false, 'the untrusted project\'s scene never ran');
  assert.equal(out.own, 'ran', 'a trusted project\'s scene inside the root runs, as before');
  assert.equal(out.lifted, 'outside_root', 'deleting DAEDALA_BOX lifts nothing');
  assert.equal(out.widened, 'outside_root', 'changing it widens nothing');
});

test('a cache folder a script names itself stays inside the MCP root', async () => {
  const box = tempDir(), away = tempDir();
  // (a different box each time: a node cooked once is kept in memory and not written again)
  const G = n => graph(`c10${n}`, g => { g.box('b', { size: [1, 2, n] }); });
  await rejectsWith('outside_root', () => withRunContext({ source: 'mcp', box }, () => cook(G(3), { cacheDir: join(away, 'cache') })));
  assert.equal(existsSync(join(away, 'cache')), false, 'nothing made or written outside');
  // inside the root, and outside any root, as before
  await withRunContext({ source: 'mcp', box }, () => cook(G(4), { cacheDir: join(box, 'cache') }));
  assert.ok(readdirSync(join(box, 'cache')).some(f => f.endsWith('.dgeo')));
  await cook(G(5), { cacheDir: join(away, 'mine') });
  assert.ok(readdirSync(join(away, 'mine')).some(f => f.endsWith('.dgeo')));
});

// ------------------------------------------------------------------ a project's state: the same checked helpers
// Run fn while fs[name] is wrapped by hook(original) (Daedala's modules import node:fs by name: syncBuiltinESMExports
// carries the wrapper to them), then put the original back.
const fs = createRequire(import.meta.url)('node:fs');
async function hooked(name, hook, fn) {
  const orig = fs[name];
  fs[name] = hook(orig); syncBuiltinESMExports();
  try { return await fn(); } finally { fs[name] = orig; syncBuiltinESMExports(); }
}
// When a file under `dir` is opened (its name starting `prefix`), swap dir for a link to `away` first, once.
const swapOnOpen = (dir, prefix, away) => { let armed = true; return orig => (p, ...a) => { if (armed && String(p).startsWith(prefix)) { armed = false; renameSync(dir, `${dir}-real`); symlinkSync(away, dir); } return orig(p, ...a); }; };
const bytesIn = dir => readdirSync(dir).reduce((n, f) => n + statSync(join(dir, f)).size, 0);

test('the params file is where its check put it: a file, never the project, and a folder swapped for a link as it is written gets nothing', async () => {
  const proj = write(tempDir(), { 'daedala.json': JSON.stringify({ name: 'p', params: 'cfg/params.json' }), 'cfg/params.json': '{}' });
  const file = paramsFileIn(proj, 'cfg/params.json'), away = tempDir();
  assert.equal(file, join(proj, 'cfg', 'params.json'));
  await hooked('openSync', swapOnOpen(join(proj, 'cfg'), `${file}.`, away), async () => { try { writeParams(file, { wind: 8 }); } catch (e) { assert.equal(e.details?.why, 'moved', e.message); } });
  assert.equal(bytesIn(away), 0, 'nothing written where the link leads');
  // as before, when nothing is swapped
  rmSync(join(proj, 'cfg'), { force: true }); renameSync(join(proj, 'cfg-real'), join(proj, 'cfg'));
  writeParams(paramsFileIn(proj, 'cfg/params.json'), { wind: 9 });
  assert.equal(readParamsFile(paramsFileIn(proj, 'cfg/params.json')).wind, 9);
  // a name that leads to the project folder itself is not a file
  symlinkSync('.', join(proj, 'self'));
  await rejectsWith('bad_params_file', () => paramsFileIn(proj, 'self'));
});

test('the run log adds nothing outside its project when its folder is swapped for a link as it is opened', async () => {
  const proj = write(tempDir(), { 'daedala.json': JSON.stringify({ name: 'p' }) }), state = join(proj, '.daedala'), away = tempDir();
  mkdirSync(state);
  await hooked('openSync', swapOnOpen(state, join(state, LOG), away), async () => { logEvent(state, { type: 'test.event', secret: 'SECRET-LOG-TEXT' }); flushLog(state); });
  assert.equal(bytesIn(away), 0, 'no event written where the link leads');
});

test('every reader and writer of a file a project or a caller chose goes through the checked helpers (a scan of src/)', () => {
  const SRC = fileURLToPath(new URL('../../src', import.meta.url)), ROOT = fileURLToPath(new URL('../..', import.meta.url)), files = sourceFiles(ROOT);
  // (.js and .mjs; comments, strings and regular expressions are not code: fs-sites.js codeOf)
  const rel = f => f.slice(SRC.length + 1).split('\\').join('/'), code = f => codeOf(readFileSync(f, 'utf8'));
  // the readers: every call holds its path to the one a check returned (real: true), so a folder on it swapped for a link
  // once it is open is refused; a reader that cannot would be listed here with why (none: the last, the engine hash
  // cache --prune --stale reads from a project's copy of Daedala, resolves its folder first, round 13)
  const REAL_FALSE = {};
  const unsaid = [];
  for (const f of files) {
    if (rel(f) === 'project/confine.js') continue;
    const t = code(f);
    for (const m of t.matchAll(/\b(openPlainFile|readPlainFile|readPlainRange|appendPlainFile)\(/g)) {
      let depth = 0, i = m.index + m[0].length - 1;
      for (; i < t.length; i++) { if (t[i] === '(') depth++; else if (t[i] === ')' && --depth === 0) break; }
      const said = /\breal:\s*(true|false)\b/.exec(t.slice(m.index, i))?.[1];
      if (said !== 'true' && !(said === 'false' && REAL_FALSE[rel(f)])) unsaid.push(`${rel(f)}: ${t.slice(m.index, m.index + 60)}`);
    }
  }
  assert.deepEqual(unsaid, [], 'pass real: true (the path is the one a check returned), or list the file in REAL_FALSE with why it cannot');
  // the writers, as the code makes them (fs-sites.js: a name imported from node:fs or node:fs/promises, or bound from it in
  // the code, fs.x, fs['x'] and fs.promises.x on a namespace, a dynamic import or getBuiltinModule of node:fs; every call
  // that writes, renames, removes, copies, links, truncates, makes a folder or changes a mode): raw only where no project,
  // caller or person chose the path (Daedala's home, its plugin store, a private temporary file Daedala made) and in the
  // helpers themselves, which name every file with fileIn, make every folder with mkdirIn and check them as they go. A file
  // a person asked for (init, plugin new, demo) goes through writeFilesIn like the rest.
  const ALLOWED = {
    'cache/writer.js': 'writeFileExclusive and writeFilesIn: the one writer of a project\'s or a person\'s files (an exclusive temporary file, checked, renamed over its name; removed again only while it is still the file made)',
    'project/confine.js': 'removePlainFile and renamePlainFile: the one remover and renamer of a file Daedala keeps for a project (a plain file at its own name in a folder still the one checked)',
    'project/trust.js': 'Daedala\'s home: the project trust store', 'project/registry.js': 'Daedala\'s home: the registry',
    'project/examples.js': 'Daedala\'s home: the examples\' registration', 'plugins/lock.js': 'Daedala\'s home: the plugin trust store (writeJSON)',
    'plugins/sources.js': 'Daedala\'s plugin store and a private temporary folder', 'console/auth.js': 'Daedala\'s home: the console\'s token and sessions',
    'console/cli.js': 'Daedala\'s home (the console config) and a private temporary page', 'console/server.js': 'Daedala\'s home: the console\'s runtime file',
    'console/jobs.js': 'a job\'s output in a private temporary folder Daedala made (mkdtemp)',
    'project/home.js': 'Daedala\'s home itself (made 0700)',
    'host/image.js': 'scriptFolder: outside an MCP call, the folder of a file the program named itself, as it gave it (within one, makeFolder)',
  };
  // files whose only raw write makes the folder a check returned, before every file in it is written with fileIn real
  // (which refuses a folder on the path swapped for a link since): at most empty folders made where such a link leads
  // (security-fs-inventory.test.js says each; confine.js makeFolder is the checked way)
  const FOLDERS = { 'graph/cook.js': 'the cache folder', 'ops/export.js': "export's folder", 'ops/machine.js': "machine's out folder", 'project/cacheindex.js': 'the cache index\'s folder', 'project/log.js': 'the run log\'s folder', 'project/outputs.js': 'the .daedala folder', 'tracks/writer.js': 'the tracks folder' };
  const WRITES = new Set(KINDS.write), sites = scan(ROOT);
  const raw = [...new Set(sites.filter(x => (WRITES.has(x.api) || x.api === 'import(fs)' || x.api === 'fs[]') && !ALLOWED[x.file.slice('src/'.length)] && !(x.api === 'mkdirSync' && FOLDERS[x.file.slice('src/'.length)])).map(x => `${x.file}:${x.line} ${x.api}`))];
  assert.deepEqual(raw, [], 'write a project\'s or a person\'s files with writeFileExclusive(fileIn(..., { real: true }), ..., { real: true }) or writeFilesIn, make their folders with makeFolder or mkdirIn, remove them with removePlainFile; or add the file to ALLOWED with why no project, caller or person chose its paths');
  // a file read by a stream: from the descriptor openPlainFile opened (createReadStream(null, { fd })), never by its path
  // again, except Daedala's own files (the console's app)
  const STREAM_BY_PATH = { 'src/console/server.js': 1 };
  const byPath = {};
  for (const x of sites.filter(y => y.api === 'createReadStream')) {
    const line = codeOf(readFileSync(join(ROOT, x.file), 'utf8')).split('\n')[x.line - 1];
    for (const m of line.matchAll(/\bcreateReadStream\(\s*([^,)\s]*)/g)) if (m[1] !== 'null') byPath[x.file] = (byPath[x.file] ?? 0) + 1;
  }
  assert.deepEqual(byPath, STREAM_BY_PATH, 'open the file with openPlainFile (real: true) and stream from its descriptor: createReadStream(null, { fd })');
  const lockWrites = [...code(join(SRC, 'plugins', 'lock.js')).matchAll(/\bwriteJSON\(([^,]+),/g)].map(m => m[1].trim()).filter(a => a !== 'file');
  assert.deepEqual(lockWrites, ['trustFile()'], 'writeJSON writes Daedala\'s home only');
});
