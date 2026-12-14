// Every raw file read, write, delete, folder made, mode changed, folder listing, dynamic import and child process in src/,
// held against the list below, file by file and call by call (fs-sites.js finds them by reading the code). The audits kept finding a read or an
// exec of a file a project chose that went around Daedala's two choke points:
//
//   - project/confine.js for files: confine/statePath (where a path really is, inside its project and an MCP root), then
//     readPlainFile/openPlainFile/readPlainRange (no link at the last step, never a pipe or a device, a size cap), or
//     readFileIn/readJsonIn, which do both (a project's daedala.json, a package's package.json);
//   - project/trust.js assertRunnable for anything that runs (a scene, a project's own plugin, a bake, a page build or shot).
//
// So a new raw call anywhere in src/ fails this test until someone has looked at it: route it through those, or, when
// the path is not one a project or a caller chose (Daedala's own files, its home, a temporary file it made), add it here
// with why. The counts are exact, so a call removed is taken off the list too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KINDS, codeOf, scan, sitesIn } from './fs-sites.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

const OWN = "Daedala's own files (its package.json, docs, src), never a project's";
const HOME = "Daedala's home (~/.daedala: registry, trust stores, console config and sessions): its own files, 0600";
const WORKER = "Daedala's own worker modules (a fixed URL next to the code)";
// a folder made with mkdirSync({ recursive: true }) at the real path a check returned for a project's or an op's files
// (statePath, confine, opFile, opOutDir), before the files are written in it, each named with fileIn real and written with
// writeFileExclusive real (or appendPlainFile real), which refuse a folder on the path swapped for a link since the check:
// such a swap gets at most empty folders made where the link leads (confine.js makeFolder, which makes each folder in its
// real parent with mkdirIn, is the checked way; demo, init, plugin new, render, the cache writer, graph snapshots and the
// writers a program calls within an MCP call use it)
const FOLDER = what => `${what}: its folder made where the check put it (mkdirSync recursive); every file in it written with fileIn real, so a link swapped onto the path since gets at most empty folders made where it leads, never a file`;

// file -> { why, <api>: count }
const ALLOWED = {
  // ------------------------------------------------------------------ the choke points themselves
  'src/project/confine.js': { why: 'the safe file layer: openPlainFile (O_NOFOLLOW | O_NONBLOCK, a plain file) and readPlainFile, which every other reader uses; appendPlainFile (O_CREAT | O_APPEND | O_NOFOLLOW | O_NONBLOCK, a plain file, written through the descriptor it opened and checked), which state files are added to with; removePlainFile and renamePlainFile, which remove or rename a file Daedala keeps only when it is a plain file at its own name in a folder still the one checked, looked at just before; mkdirIn, which makes a folder only in a folder still the one checked and refuses a link (or anything not a plain folder) at its name, and makeFolder, which makes each missing folder through it; realish reads a dangling link\'s target text to follow it to where it leads', openSync: 2, readFileSync: 1, readlinkSync: 1, renameSync: 1, unlinkSync: 1, mkdirSync: 1, writeSync: 1 },
  'src/index.js': { why: 'loadGraph imports a scene only after assertRunnable on its real path', 'import()': 1 },
  'src/plugins/load.js': { why: "a plugin's entry: a project's own only after assertRunnable (and the plan's real-path checks), a pinned one only when its files hash to what is pinned and trusted; plugins/ listed where it really is (confine, inside the project); its own package.json", 'import()': 1, 'require()': 1, readdirSync: 1, readFileSync: 1 },
  'src/project/bake.js': { why: "a bake runs only after assertRunnable on the project", spawn: 1 },
  'src/project/page.js': { why: 'a page build runs only after assertRunnable; its sources are walked where they really are (confine), through real folders only', readdirSync: 1, spawn: 1 },
  'src/project/pageshot.js': { why: "a page shot runs only after assertRunnable/requireTrusted; the browser is looked for in Playwright's own cache", readdirSync: 2, spawn: 1 },
  'src/console/jobs.js': { why: "a job runs only after the console's trust check (runsProjectCode, trustedOr409); its output goes to a private temporary file (in a folder mkdtemp made, 'wx')", mkdtempSync: 1, openSync: 1, readFileSync: 1, rmSync: 1, spawn: 1 },
  'src/plugins/inspect.js': { why: "the inspection process (Node's permission model): a pinned plugin's review, or a project's own plugin after assertRunnable (report.js)", spawnSync: 1 },
  'src/plugins/inspect-child.js': { why: 'inside the inspection process, which may read only the plugin\'s own files', 'import()': 1 },
  'src/host/loader-hooks.js': { why: 'the module Node is loading, read for its types to be stripped: the import was decided before (assertRunnable, the plugin plan)', readFile: 1 },

  // ------------------------------------------------------------------ a project's state, checked through confine.js first
  'src/project/snapshots.js': { why: 'graph snapshots: every path named from the state folder and resolved once (statePath), folders listed and files read where checked (readPlainFile real); the graphs folder and a graph\'s versions folder plain folders, never links; old versions removed with removePlainFile; written by writeFileExclusive real', readdirSync: 6 },
  'src/project/cacheindex.js': { why: `the cache folder and index where statePath put them; only plain files in it are listed, and pruned with removePlainFile; the index written by writeFileExclusive real; ${FOLDER('the index')}`, readdirSync: 1, mkdirSync: 1 },
  'src/project/log.js': { why: `the run log where statePath put it (a dangling link followed to where it leads, and checked), read with readPlainFile/readPlainRange and added to with appendPlainFile real; rotated with removePlainFile and renamePlainFile, plain files only; ${FOLDER('the log')}`, mkdirSync: 1 },
  'src/project/outputs.js': { why: FOLDER('the outputs record, in the .daedala folder statePath put'), mkdirSync: 1 },
  'src/graph/cook.js': { why: FOLDER('a cache file, in the cache folder statePath or realish put'), mkdirSync: 1 },
  'src/project/show.js': { why: 'the cache folder where statePath put it, its plain files only', readdirSync: 1 },
  'src/console/preview.js': { why: 'the cache folder where statePath put it, its plain files only (read with readPlainFile, at most PREVIEW_MAX)', readdirSync: 1 },
  'src/project/glob.js': { why: "a project's globs: real folders under its root only (lstat), never through a link, node_modules, .git or .daedala", readdirSync: 1 },

  // ------------------------------------------------------------------ Daedala's own files and its home
  'src/project/home.js': { why: "Daedala's home itself: made 0700, and put back to 0700 when it is the user's own and an older version left it readable by others", mkdirSync: 1, chmodSync: 1 },
  'src/project/trust.js': { why: `${HOME} (written with writeFileExclusive, 0600); a project's own files go through readFileIn/readJsonIn, its plugins/ through confine`, readFileSync: 2, readdirSync: 1 },
  'src/project/registry.js': { why: `${HOME} (written with writeFileExclusive, 0600); discovery walks the roots it was given (links only inside them), a scenes folder where confine puts it, files through readPlainRange/readJsonIn; a repository's worktrees list`, readFileSync: 1, readdirSync: 3 },
  'src/project/examples.js': { why: `${OWN} (its examples) and ${HOME} (written with writeFileExclusive, 0600)`, readFileSync: 1, readdirSync: 1 },
  'src/project/copy.js': { why: OWN, readFileSync: 1 },
  'src/plugins/lock.js': { why: `hashPlugin opens each of a plugin's plain files with openPlainFile, counted against HASH_LIMITS from its size before a byte of it is read; a link inside the plugin is read as a link (its target text), never followed; the plugin itself, when it is a link, is followed only for a project's own plugin (links: 'allow'), which the loader has checked where it really is; ${HOME} (the plugin trust store, written with writeFileExclusive, 0600); the lockfile written by writeFileExclusive`, readFileSync: 1, readdirSync: 1, readlinkSync: 4 },
  'src/plugins/report.js': { why: "plugin show reads the target text of a pinned plugin whose own folder is a link, to show it: nothing behind the link is read or hashed", readlinkSync: 1 },
  'src/plugins/sources.js': { why: 'plugin add and install (never through MCP): git and npm with fixed arguments into Daedala\'s store (its folders made there) or a private temporary folder (mkdtemp)', execFileSync: 3, mkdirSync: 2, mkdtempSync: 2, renameSync: 1, rmSync: 4 },
  'src/plugins/cli.js': { why: "plugin new: the folder the person named, or a project's plugins/<name> where confine puts it (inside the project), checked empty, then scaffolded with writeFilesIn", readdirSync: 1 },
  'src/console/auth.js': { why: `${HOME} (written with writeFileExclusive, 0600; the config's mode put back to 0600 when something widened it)`, readFileSync: 3, chmodSync: 1 },
  'src/console/urls.js': { why: HOME, readFileSync: 3 },
  'src/console/cli.js': { why: `${HOME} (the config written with writeFileExclusive, 0600); the TLS files the person named; a private temporary page to open the browser with (in a folder mkdtemp made, 'wx')`, mkdtempSync: 1, readFileSync: 3, rmSync: 2, spawn: 1, writeFileSync: 1 },
  'src/console/server.js': { why: `${OWN} (the app, the guide) and ${HOME} (the runtime file, written with writeFileExclusive and removed by this process only while it is its own); a thumbnail opened with openPlainFile; benchmarks of Daedala or a trusted project's copy`, createReadStream: 2, readFileSync: 2, readdirSync: 1, rmSync: 1 },
  'src/console/view.js': { why: "a trusted project's built page: real paths inside dist (or its public folder), no dot files, checked, opened with openPlainFile real and sent from that descriptor (createReadStream(null, { fd }))", createReadStream: 1 },
  'src/console/views.js': { why: "the cache folder where statePath put it, its plain files only; benchmark budgets of Daedala or a trusted project's copy", readFileSync: 1, readdirSync: 2 },
  'src/cli/main.js': { why: `${OWN}; init and demo write where the person said, with writeFilesIn (no link at a file's name followed; demo's folder never a link); render's picture goes into its folder as resolved once (the default one checked inside the scene's folder; through MCP strictly inside the server's root) by writeFileExclusive; test resolves each path it is given once (realish, the kernel's way), checks that path (assertRunnable) and lists only it: its plain files, each checked again`, readFileSync: 2, readdirSync: 2 },
  'src/cli/mcp.js': { why: OWN, readFileSync: 1 },
  'src/cli/catalog.js': { why: OWN, readFileSync: 3 },
  'src/graph/graph.js': { why: `the engine hash of Daedala's own src, or for cache --prune --stale a project's copy where confine put it (through MCP inside the root, checked before any read): its real folders and plain .js files only, each opened with openPlainFile and counted against ENGINE_LIMITS before it is read`, readdirSync: 1 },
  'src/ops/index.js': { why: OWN, readFileSync: 1 },
  'src/geo/manifold.js': { why: "Daedala's own dependency's package.json", readFileSync: 1 },

  // ------------------------------------------------------------------ what a trusted scene's ops do
  // (export's .glb and load's model go through project/outdir.js opFile (confine: inside the scene's project and an MCP
  // root, links followed), the .glb written with writeFileExclusive and the model read with openPlainFile; the writers a
  // program calls itself (host/image.js, host/vat.js, host/impostor.js) use writeFileExclusive, inside an MCP root when
  // called in one (scriptFile): none of them makes a raw call of its own any more)
  'src/cache/writer.js': { why: "a cache folder confine put inside the caller's root (createCacheWriter requires one; the ops name their scene's project through project/outdir.js) and, through MCP, the server's root, made with makeFolder: only the cache's own plain files in it are listed and removed (never a folder, never recursively); every file is written by an exclusive temporary file (opened 'wx' at a random name, its mode set on the descriptor, and for a confined path checked once made, after the data, before and after the rename: its folder still the one checked, its one name; else emptied through the descriptor and refused) and a rename (writeFileExclusive, which the cook's disk cache, tracks/writer.js, ops/machine.js, ops/export.js, the CLI's render, the image, VAT and impostor writers and Daedala's home use), never through a link, a pipe or a device; a temporary file that is refused or not renamed is removed while it is still the file made (its inode) in the folder checked; the cache's own old files removed with removePlainFile; writeFilesIn (init, plugin new, demo) makes its folders with mkdirIn, names every file it writes with fileIn and writes it with writeFileExclusive", openSync: 1, readdirSync: 1, renameSync: 1, unlinkSync: 1, writeFileSync: 1, ftruncateSync: 1, fchmodSync: 1 },
  'src/tracks/writer.js': { why: FOLDER('the tracks, in the folder confine put inside its root'), mkdirSync: 1 },
  'src/ops/export.js': { why: FOLDER("export's .glb, at the path opFile returned"), mkdirSync: 1 },
  'src/ops/machine.js': { why: FOLDER("machine's out folder, where opOutDir put it"), mkdirSync: 1 },
  'src/host/image.js': { why: "scriptFolder: outside an MCP call, the folder of the file a program named itself (a bake script's own choice), as it gave it; within one, the real path scriptFile checked inside the root, made with makeFolder", mkdirSync: 1 },
  'src/collide/index.js': { why: WORKER, Worker: 1 },
  'src/ops/occlusion.js': { why: WORKER, Worker: 1 },
  'src/ops/weather.js': { why: WORKER, Worker: 1 },
  'src/project/profile.js': { why: 'a worker made from a fixed string (measuring memory), no file', Worker: 1 },
};

test('every raw file read, write, listing, dynamic import and child process in src/ is one this list knows', () => {
  const sites = scan(ROOT), by = new Map();
  for (const s of sites) { const m = by.get(s.file) ?? new Map(); m.set(s.api, [...(m.get(s.api) ?? []), s.line]); by.set(s.file, m); }
  const problems = [];
  for (const [file, apis] of by) {
    const allowed = ALLOWED[file];
    for (const [api, lines] of apis) {
      const want = allowed?.[api] ?? 0;
      if (lines.length > want) problems.push(`${file}:${lines.join(',')}: ${lines.length} ${api} call${lines.length > 1 ? 's' : ''}, ${want} known. Route it through src/project/confine.js (readFileIn, readJsonIn, readPlainFile; confine or statePath first) or assertRunnable, or, for a path no project or caller chose, add it to ALLOWED with why.`);
      if (lines.length < want) problems.push(`${file}: ${lines.length} ${api} call${lines.length === 1 ? '' : 's'}, ${want} listed: take the one gone off ALLOWED.`);
    }
  }
  for (const [file, allowed] of Object.entries(ALLOWED)) {
    assert.ok(typeof allowed.why === 'string' && allowed.why.length > 10, `${file}: say why`);
    for (const [api, n] of Object.entries(allowed)) if (api !== 'why' && !by.get(file)?.has(api) && n > 0) problems.push(`${file}: no ${api} call any more, ${n} listed: take it off ALLOWED.`);
    assert.ok(existsSync(join(ROOT, file)), `${file} is listed but not there`);
  }
  assert.deepEqual(problems, [], `\n${problems.join('\n')}`);
});

test('the scan reads code, not words: comments, strings and regular expressions are skipped; calls in template code are not', () => {
  const src = [
    "import { readFileSync as rf, statSync } from 'node:fs';",
    "import * as fs from 'node:fs';",
    "import { spawn } from 'node:child_process';",
    "// readFileSync(x) in a comment, rf(x) too",
    "/* rf(a) */ const msg = 'rf(b)', re = /rf\\(c\\)/;",
    "const t = `rf(d) ${rf(e)}`;",
    "rf(f); statSync(g); fs.readdirSync(h); spawn('x'); const spawnLike = () => 0; spawnLike();",
    "await import(name); await import('./fixed.js');",
    // (node:fs's promises through the namespace, or imported by name; and node:fs imported at run time)
    "await fs.promises.writeFile(i, 'x'); const fsp = await import('node:fs/promises'); const cp = await import('child_process');",
  ].join('\n') + "\nimport { promises as P } from 'node:fs';\nawait P.rm(j); await P.readFile(k);";
  const got = sitesIn('x.js', src).map(s => `${s.line}:${s.api}`).sort();
  assert.deepEqual(got, ['11:rm', '11:readFile', '6:readFileSync', '7:readFileSync', '7:readdirSync', '7:spawn', '8:import()', '9:import(fs)', '9:import(fs)', '9:writeFile'].sort());
  assert.equal(codeOf("a('x // y'); b()").includes('b()'), true);
  // every kind is one scan knows
  for (const k of Object.values(KINDS).flat()) assert.equal(typeof k, 'string');
});
